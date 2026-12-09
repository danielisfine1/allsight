// Invitations (uiux 04 A3, B6; backend 04 §5.2, 05 §5): an owner or admin
// invites someone by email, with a role and, for a specialist, a viewer or a
// client viewer (D12), the clients they see. The link carries a token; only
// its SHA-256 is stored. With a mailer (SMTP_URL) the worker emails the link
// (mail.invite); without one the inviter copies it from the answer, which is
// the only place it appears.
//
//   POST /internal/invitations/create  { userId, organizationId, email, role, clientIds? } → InvitationCreated
//   POST /internal/invitations/revoke  { userId, organizationId, invitationId } → Invitation
//   POST /internal/invitations/lookup  { token } → InvitationPreview (no user yet: the link is the credential)
//   POST /internal/invitations/accept  { userId, token } → { organizationSlug }, the membership made
//
// A new invitation to an address revokes its pending one (a resend). It
// expires after 7 days. Accepting needs the account whose email it was sent
// to; sign-up, when closed (AUTH_DISABLE_SIGNUP), opens only for a pending
// invitation's address (lib/invite-gate.ts asks lookup).
//
// The token is an HMAC of the invitation's id under SERVER_INTERNAL_TOKEN, so
// the mail job can rebuild the link without the token ever being stored or
// put in job data.

import { createHash, createHmac } from "node:crypto";
import { db } from "../db.ts";
import { internalToken, webUrl } from "../config.ts";
import { invalid, optionalUuidList, pgCode, pgConstraint, RequestError, text, uuid, type Body, type Route } from "../http.ts";
import { enqueue } from "../jobs/boss.ts";
import { log } from "../log.ts";
import { mailer } from "../mailer.ts";
import { inTenant, MANAGE, newIds, withTenant, type Role, type Tx } from "../tenant.ts";
import type { ClientRef, Invitation, InvitationCreated, InvitationPreview, InvitationStatus } from "./contract.ts";
import { liveClients, orgClients } from "./members.ts";

const TOKEN = /^allsight_inv_[A-Za-z0-9_-]{43}$/;
const EXPIRY_DAYS = 7;
const ROLES: readonly Role[] = ["owner", "admin", "specialist", "viewer", "client_viewer"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  specialist: "Specialist",
  viewer: "Viewer",
  client_viewer: "Client viewer",
};

/** The link's token for an invitation id: "allsight_inv_" and 43 base64url characters. */
export function invitationToken(invitationId: string): string {
  const secret = internalToken();
  if (!secret) throw new RequestError(503, "unavailable", "SERVER_INTERNAL_TOKEN is empty in .env.");
  return `allsight_inv_${createHmac("sha256", secret).update(`allsight invitation v1:${invitationId}`).digest("base64url")}`;
}

const tokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest();

export const invitationLink = (token: string) => `${webUrl()}/invite/${token}`;

type InvitationRow = {
  invitation_id: string;
  email: string;
  role: Role;
  client_scope: "all" | "listed";
  invited_by_name: string | null;
  created_at: Date;
  expires_at: Date;
  emailed_at: Date | null;
  accepted_at: Date | null;
  revoked_at: Date | null;
  client_ids: string[];
};

const SELECT = `
  select i.invitation_id, i.email, i.role, i.client_scope, u.name as invited_by_name,
         i.created_at, i.expires_at, i.emailed_at, i.accepted_at, i.revoked_at,
         coalesce(array_agg(c.client_id order by c.client_id) filter (where c.client_id is not null), '{}') as client_ids
    from core.invitations i
    left join auth."user" u on u.id = i.invited_by
    left join core.invitation_clients c on c.organization_id = i.organization_id and c.invitation_id = i.invitation_id`;
const GROUP = "group by i.invitation_id, u.name";

function statusOf(row: Pick<InvitationRow, "accepted_at" | "revoked_at" | "expires_at">, now = new Date()): InvitationStatus {
  if (row.revoked_at) return "revoked";
  if (row.accepted_at) return "accepted";
  return row.expires_at <= now ? "expired" : "pending";
}

function toInvitation(row: InvitationRow, refs: (ids: string[]) => ClientRef[]): Invitation {
  return {
    id: row.invitation_id,
    email: row.email,
    role: row.role,
    clientScope: row.client_scope,
    clients: refs(row.client_ids),
    invitedBy: row.invited_by_name,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    emailedAt: row.emailed_at?.toISOString() ?? null,
    status: statusOf(row),
  };
}

/** Pending invitations first, then the last 30 days' others, newest first. */
export async function invitationList(tx: Tx, organizationId: string, refs: (ids: string[]) => ClientRef[]): Promise<Invitation[]> {
  const { rows } = await tx.query<InvitationRow>(
    `${SELECT}
      where i.organization_id = $1 and (i.accepted_at is null and i.revoked_at is null or i.created_at > now() - interval '30 days')
      ${GROUP}
      order by i.created_at desc`,
    [organizationId],
  );
  const order: InvitationStatus[] = ["pending", "expired", "accepted", "revoked"];
  return rows.map((r) => toInvitation(r, refs)).sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
}

/** POST /internal/invitations/create → the invitation and its link (this answer only). */
export async function createInvitation(body: Body): Promise<InvitationCreated> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const email = text(body, "email", 320).toLowerCase();
  if (!EMAIL.test(email)) throw invalid("email must be an email address, such as ana@example.com.");
  const role = body.role as Role;
  if (!ROLES.includes(role)) throw invalid(`role must be one of ${ROLES.join(", ")}.`);
  const clientIds = optionalUuidList(body, "clientIds") ?? [];
  if ((role === "owner" || role === "admin") && clientIds.length) throw invalid("Owners and admins see every client: leave clientIds out.");
  if (role === "client_viewer" && !clientIds.length) throw invalid("A client viewer needs the clients they may see: clientIds.");

  const [invitationId] = (await newIds(1)) as [string];
  const token = invitationToken(invitationId);
  return withTenant(userId, { organizationId, roles: MANAGE }, async (tx, { access }) => {
    if (role === "owner" && access.organizations.get(organizationId) !== "owner") {
      throw new RequestError(403, "forbidden", "Only an owner can invite another owner.");
    }
    const scoped = clientIds.length ? await liveClients(tx, organizationId, clientIds) : [];
    await refuseMembers(tx, organizationId, email, role, scoped);
    // A resend: the last pending invitation to this address stops working.
    await tx.query(
      `update core.invitations set revoked_at = now(), revoked_by = $3
        where organization_id = $1 and email = $2 and accepted_at is null and revoked_at is null`,
      [organizationId, email, userId],
    );
    try {
      await tx.query(
        `insert into core.invitations
           (organization_id, invitation_id, email, role, role_scope, client_scope, token_hash, invited_by, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(days => $9))`,
        [organizationId, invitationId, email, role, role === "client_viewer" ? "client" : "organization", scoped.length ? "listed" : "all", tokenHash(token), userId, EXPIRY_DAYS],
      );
    } catch (err) {
      if (pgCode(err) === "23505" && pgConstraint(err) === "invitations_one_pending") {
        throw new RequestError(409, "conflict", "Someone invited this address at the same moment. Reload to see it.");
      }
      throw err;
    }
    if (scoped.length) {
      await tx.query(
        "insert into core.invitation_clients (client_id, invitation_id, organization_id) select unnest($3::uuid[]), $2, $1",
        [organizationId, invitationId, scoped],
      );
    }
    const emailed = mailer().configured;
    if (emailed) await enqueue(tx, "mail.invite", { organizationId, invitationId });
    const clients = await orgClients(tx, organizationId, scoped);
    const { rows } = await tx.query<InvitationRow>(`${SELECT} where i.organization_id = $1 and i.invitation_id = $2 ${GROUP}`, [organizationId, invitationId]);
    return { invitation: toInvitation(rows[0]!, clients.refs), link: invitationLink(token), emailed };
  });
}

/** 409 already_member when the address already has what the invitation would give. */
async function refuseMembers(tx: Tx, organizationId: string, email: string, role: Role, clientIds: string[]) {
  const { rows } = await tx.query<{ staff: boolean; viewer_of: string[] }>(
    `select exists (select 1 from core.org_memberships m where m.organization_id = $1 and m.user_id = u.id) as staff,
            array(select cm.client_id from core.client_memberships cm where cm.user_id = u.id and cm.client_id = any($3)) as viewer_of
       from auth."user" u where lower(u.email) = $2`,
    [organizationId, email, clientIds],
  );
  const found = rows[0];
  if (!found) return;
  if (found.staff) throw new RequestError(409, "already_member", `${email} is already a member of this organization. Change their role on Members instead.`);
  if (role === "client_viewer" && clientIds.every((id) => found.viewer_of.includes(id))) {
    throw new RequestError(409, "already_member", `${email} can already see ${clientIds.length > 1 ? "these clients" : "this client"}.`);
  }
}

/** POST /internal/invitations/revoke { userId, organizationId, invitationId } → Invitation. */
export async function revokeInvitation(body: Body): Promise<Invitation> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const invitationId = uuid(body, "invitationId");
  return withTenant(userId, { organizationId, roles: MANAGE }, async (tx, { access }) => {
    await tx.query(
      `update core.invitations set revoked_at = now(), revoked_by = $3
        where organization_id = $1 and invitation_id = $2 and accepted_at is null and revoked_at is null`,
      [organizationId, invitationId, userId],
    );
    const { rows } = await tx.query<InvitationRow>(`${SELECT} where i.organization_id = $1 and i.invitation_id = $2 ${GROUP}`, [organizationId, invitationId]);
    if (!rows[0]) throw new RequestError(404, "not_found", "No such invitation.");
    const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
    return toInvitation(rows[0], (await orgClients(tx, organizationId, visible)).refs);
  });
}

/** The invitation a token names, its ids only (core.invitation_by_token), or a 404. */
async function byToken(token: unknown): Promise<{ organizationId: string; invitationId: string; clientIds: string[] }> {
  if (typeof token !== "string" || !TOKEN.test(token)) throw notFound();
  const { rows } = await db().query<{ organization_id: string; invitation_id: string; client_ids: string[] }>(
    "select organization_id, invitation_id, client_ids from core.invitation_by_token($1)",
    [tokenHash(token)],
  );
  if (!rows[0]) throw notFound();
  return { organizationId: rows[0].organization_id, invitationId: rows[0].invitation_id, clientIds: rows[0].client_ids };
}

const notFound = () => new RequestError(404, "not_found", "This invitation link isn't valid. Ask for a new one.");

type Details = InvitationRow & { organization_name: string; organization_slug: string; client_names: { id: string; name: string }[] };

async function details(tx: Tx, organizationId: string, invitationId: string, forUpdate = false): Promise<Details> {
  if (forUpdate) {
    await tx.query("select 1 from core.invitations where organization_id = $1 and invitation_id = $2 for update", [organizationId, invitationId]);
  }
  const { rows } = await tx.query<Details>(
    `select x.*, o.name as organization_name, o.slug as organization_slug,
            coalesce((select json_agg(json_build_object('id', c.client_id, 'name', c.name) order by c.name)
                        from core.clients c where c.client_id = any(x.client_ids)), '[]') as client_names
       from (${SELECT} where i.organization_id = $1 and i.invitation_id = $2 ${GROUP}) x
       join core.organizations o on o.organization_id = $1`,
    [organizationId, invitationId],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** POST /internal/invitations/lookup { token } → InvitationPreview: what the link shows, before anyone signs in. */
export async function lookupInvitation(body: Body): Promise<InvitationPreview> {
  const found = await byToken(body.token);
  return inTenant({ organizationIds: [found.organizationId], clientIds: found.clientIds }, async (tx) => {
    const row = await details(tx, found.organizationId, found.invitationId);
    const account = await tx.query('select 1 from auth."user" where lower(email) = $1', [row.email]);
    return {
      status: statusOf(row),
      email: row.email,
      organization: { name: row.organization_name, slug: row.organization_slug },
      role: row.role,
      clientScope: row.client_scope,
      clients: row.client_names,
      invitedBy: row.invited_by_name,
      expiresAt: row.expires_at.toISOString(),
      accountExists: (account.rowCount ?? 0) > 0,
    };
  });
}

/** POST /internal/invitations/accept { userId, token } → { organizationSlug }: the signed-in user joins. */
export async function acceptInvitation(body: Body): Promise<{ organizationSlug: string }> {
  const userId = uuid(body, "userId");
  const found = await byToken(body.token);
  return inTenant({ organizationIds: [found.organizationId], clientIds: found.clientIds }, async (tx) => {
    const row = await details(tx, found.organizationId, found.invitationId, true);
    const status = statusOf(row);
    if (status === "accepted") throw new RequestError(409, "invitation_used", "This invitation has already been used.");
    if (status === "revoked") throw new RequestError(409, "invitation_revoked", "This invitation was withdrawn. Ask for a new one.");
    if (status === "expired") throw new RequestError(409, "invitation_expired", "This invitation has expired. Ask for a new one.");
    const user = await tx.query<{ email: string }>('select email from auth."user" where id = $1', [userId]);
    if (!user.rows[0]) throw new RequestError(404, "not_found", `No user with id ${userId}.`);
    if (user.rows[0].email.toLowerCase() !== row.email) {
      throw new RequestError(403, "wrong_account", `This invitation is for ${row.email}. Sign in with that address to accept it.`);
    }

    if (row.role === "client_viewer") {
      await tx.query(
        "insert into core.client_memberships (client_id, user_id) select unnest($1::uuid[]), $2 on conflict (client_id, user_id) do nothing",
        [found.clientIds, userId],
      );
    } else {
      // Someone who is staff already keeps the role they have: changing it is Members' job.
      const { rows } = await tx.query<{ org_membership_id: string }>(
        `insert into core.org_memberships (organization_id, user_id, role, client_scope) values ($1, $2, $3, $4)
         on conflict (organization_id, user_id) do nothing
         returning org_membership_id`,
        [found.organizationId, userId, row.role, row.client_scope],
      );
      if (rows[0] && row.client_scope === "listed") {
        await tx.query(
          "insert into core.org_membership_clients (client_id, org_membership_id, organization_id) select unnest($3::uuid[]), $2, $1",
          [found.organizationId, rows[0].org_membership_id, found.clientIds],
        );
      }
    }
    await tx.query("update core.invitations set accepted_at = now(), accepted_by = $3 where organization_id = $1 and invitation_id = $2", [
      found.organizationId,
      found.invitationId,
      userId,
    ]);
    return { organizationSlug: row.organization_slug };
  });
}

/**
 * The mail.invite job: emails a pending invitation's link once. The read and
 * the mark are separate transactions with the send between them, outside any
 * transaction; a sent invitation (emailed_at) is never sent again.
 */
export async function sendInvitation(data: { organizationId: string; invitationId: string }): Promise<void> {
  const m = mailer();
  if (!m.configured) return;
  const token = invitationToken(data.invitationId);
  const found = await byToken(token).catch(() => null);
  if (!found) return;
  const scope = { organizationIds: [found.organizationId], clientIds: found.clientIds };
  const row = await inTenant(scope, (tx) => details(tx, found.organizationId, found.invitationId));
  if (row.emailed_at || statusOf(row) !== "pending") return;

  const what =
    row.role === "client_viewer"
      ? `see ${row.client_names.map((c) => c.name).join(", ")} in AllSight (read only)`
      : `join ${row.organization_name} in AllSight as ${ROLE_LABELS[row.role].toLowerCase()}`;
  const by = row.invited_by_name ?? "Someone";
  const link = invitationLink(token);
  await m.send({
    to: row.email,
    subject: `${by} invited you to ${row.organization_name} on AllSight`,
    text: [
      `${by} invited you to ${what}.`,
      "",
      `Accept the invitation: ${link}`,
      "",
      `The link works until ${row.expires_at.toUTCString()}. If you weren't expecting it, ignore this email.`,
    ].join("\n"),
  });
  await inTenant(scope, (tx) =>
    tx.query("update core.invitations set emailed_at = now() where organization_id = $1 and invitation_id = $2 and emailed_at is null", [
      found.organizationId,
      found.invitationId,
    ]),
  );
  log.info(`invitation ${found.invitationId} emailed`);
}

export const invitationRoutes: Route[] = [
  ["/internal/invitations/create", createInvitation],
  ["/internal/invitations/revoke", revokeInvitation],
  ["/internal/invitations/lookup", lookupInvitation],
  ["/internal/invitations/accept", acceptInvitation],
];
