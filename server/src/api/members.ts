// Members (uiux 04 B6; backend 05 §2.3, §6): who is in an organization and
// with which role, and the clients each one sees. Staff hold an organization
// role (core.org_memberships) on all its clients or listed ones; a client's
// own users are client viewers (core.client_memberships, D12). Invitations
// are in members-invitations.ts.
//
//   POST /internal/members/list    { userId, organizationId } → MemberList
//   POST /internal/members/update  { userId, organizationId, memberUserId, role, clientIds? } → Member
//   POST /internal/members/remove  { userId, organizationId, memberUserId } → { removed }
//
// Every staff role reads the list; owners and admins change it. Only an
// owner grants, changes or removes the owner role, and an organization always
// keeps one owner (the check locks the owners' rows, so two owners can't
// demote each other at once).

import { invalid, optionalUuidList, RequestError, uuid, type Body, type Route } from "../http.ts";
import { mailer } from "../mailer.ts";
import { MANAGE, withTenant, type OrgRole, type Tx } from "../tenant.ts";
import type { ClientRef, ClientViewer, Member, MemberList } from "./contract.ts";
import { invitationList } from "./members-invitations.ts";

export const STAFF: readonly OrgRole[] = ["owner", "admin", "specialist", "viewer"];
const RANK: Record<string, number> = { owner: 0, admin: 1, specialist: 2, viewer: 3, client_viewer: 4 };

export function orgRole(body: Body, field: string): OrgRole {
  const value = body[field];
  if (typeof value !== "string" || !STAFF.includes(value as OrgRole)) throw invalid(`${field} must be one of ${STAFF.join(", ")}.`);
  return value as OrgRole;
}

/** The organization's clients, archived ones too, by id: names for scopes, and which are live. */
export async function orgClients(tx: Tx, organizationId: string, clientIds: string[]) {
  const { rows } = await tx.query<{ client_id: string; name: string; is_default: boolean; archived_at: Date | null }>(
    `select client_id, name, is_default, archived_at from core.clients
      where organization_id = $1 and client_id = any($2)
      order by is_default desc, name`,
    [organizationId, clientIds],
  );
  const byId = new Map(rows.map((r) => [r.client_id, r]));
  const ref = (id: string): ClientRef[] => {
    const c = byId.get(id);
    return c ? [{ id, name: c.name }] : [];
  };
  return { rows, live: rows.filter((r) => !r.archived_at), refs: (ids: string[]) => ids.flatMap(ref) };
}

async function managesClients(tx: Tx, organizationId: string): Promise<boolean> {
  const { rows } = await tx.query<{ manages_clients: boolean }>("select manages_clients from core.organizations where organization_id = $1", [organizationId]);
  return rows[0]?.manages_clients ?? false;
}

type MemberRow = { user_id: string; name: string; email: string; role: OrgRole; client_scope: "all" | "listed"; created_at: Date; client_ids: string[] };

async function memberRows(tx: Tx, organizationId: string, memberUserId?: string): Promise<MemberRow[]> {
  const { rows } = await tx.query<MemberRow>(
    `select m.user_id, u.name, u.email, m.role, m.client_scope, m.created_at,
            coalesce(array_agg(l.client_id order by l.client_id) filter (where l.client_id is not null), '{}') as client_ids
       from core.org_memberships m
       join auth."user" u on u.id = m.user_id
       left join core.org_membership_clients l on l.organization_id = m.organization_id and l.org_membership_id = m.org_membership_id
      where m.organization_id = $1 and ($2::uuid is null or m.user_id = $2)
      group by m.user_id, u.name, u.email, m.role, m.client_scope, m.created_at`,
    [organizationId, memberUserId ?? null],
  );
  return rows.sort((a, b) => RANK[a.role]! - RANK[b.role]! || a.name.localeCompare(b.name));
}

function toMember(row: MemberRow, you: string, refs: (ids: string[]) => ClientRef[]): Member {
  return {
    userId: row.user_id,
    name: row.name,
    email: row.email,
    role: row.role,
    clientScope: row.client_scope,
    clients: row.client_scope === "listed" ? refs(row.client_ids) : [],
    joinedAt: row.created_at.toISOString(),
    isYou: row.user_id === you,
  };
}

/** POST /internal/members/list { userId, organizationId } → MemberList. */
export async function listMembers(body: Body): Promise<MemberList> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  return withTenant(userId, { organizationId, roles: STAFF }, async (tx, { access }) => {
    const role = access.organizations.get(organizationId)!;
    const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
    const clients = await orgClients(tx, organizationId, visible);
    const members = (await memberRows(tx, organizationId)).map((row) => toMember(row, userId, clients.refs));
    const viewers = await tx.query<{ user_id: string; name: string; email: string; client_ids: string[] }>(
      `select cm.user_id, u.name, u.email, array_agg(cm.client_id order by cm.client_id) as client_ids
         from core.client_memberships cm
         join auth."user" u on u.id = cm.user_id
        where cm.client_id = any($1)
        group by cm.user_id, u.name, u.email
        order by u.name`,
      [visible],
    );
    const clientViewers: ClientViewer[] = viewers.rows.map((r) => ({
      userId: r.user_id,
      name: r.name,
      email: r.email,
      clients: clients.refs(r.client_ids),
      isYou: r.user_id === userId,
    }));
    return {
      members,
      clientViewers,
      invitations: await invitationList(tx, organizationId, clients.refs),
      clients: clients.live.map((c) => ({ id: c.client_id, name: c.name })),
      managesClients: await managesClients(tx, organizationId),
      canManage: MANAGE.includes(role),
      canManageOwners: role === "owner",
      mailer: mailer().configured,
    };
  });
}

/** Refuses to leave an organization without an owner. Locks the owners' rows until the transaction ends. */
async function keepAnOwner(tx: Tx, organizationId: string, leaving: string) {
  const { rows } = await tx.query<{ user_id: string }>(
    "select user_id from core.org_memberships where organization_id = $1 and role = 'owner' for update",
    [organizationId],
  );
  if (!rows.some((r) => r.user_id !== leaving)) {
    throw new RequestError(409, "last_owner", "An organization needs at least one owner. Make someone else an owner first.");
  }
}

/** The live clients of the organization among ids, or a 400 naming the first that isn't. */
export async function liveClients(tx: Tx, organizationId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  const { rows } = await tx.query<{ client_id: string }>(
    "select client_id from core.clients where organization_id = $1 and client_id = any($2) and archived_at is null",
    [organizationId, unique],
  );
  const found = new Set(rows.map((r) => r.client_id));
  const missing = unique.find((id) => !found.has(id));
  if (missing) throw invalid(`${missing} isn't a live client of this organization.`);
  return unique;
}

/** POST /internal/members/update { userId, organizationId, memberUserId, role, clientIds? } → Member. */
export async function updateMember(body: Body): Promise<Member> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const memberUserId = uuid(body, "memberUserId");
  const role = orgRole(body, "role");
  const clientIds = optionalUuidList(body, "clientIds") ?? [];
  if ((role === "owner" || role === "admin") && clientIds.length) throw invalid("Owners and admins see every client: leave clientIds out.");

  return withTenant(userId, { organizationId, roles: MANAGE }, async (tx, { access }) => {
    const actor = access.organizations.get(organizationId)!;
    const [current] = await memberRows(tx, organizationId, memberUserId);
    if (!current) throw new RequestError(404, "not_found", "No such member of this organization.");
    if ((role === "owner" || current.role === "owner") && actor !== "owner") {
      throw new RequestError(403, "forbidden", "Only an owner can grant or change the owner role.");
    }
    if (current.role === "owner" && role !== "owner") await keepAnOwner(tx, organizationId, memberUserId);
    const listed = clientIds.length > 0 && (await managesClients(tx, organizationId));
    const scoped = listed ? await liveClients(tx, organizationId, clientIds) : [];
    const { rows } = await tx.query<{ org_membership_id: string }>(
      `update core.org_memberships set role = $3, client_scope = $4
        where organization_id = $1 and user_id = $2
        returning org_membership_id`,
      [organizationId, memberUserId, role, listed ? "listed" : "all"],
    );
    const membershipId = rows[0]!.org_membership_id;
    await tx.query("delete from core.org_membership_clients where organization_id = $1 and org_membership_id = $2", [organizationId, membershipId]);
    if (scoped.length) {
      await tx.query(
        `insert into core.org_membership_clients (client_id, org_membership_id, organization_id)
         select unnest($3::uuid[]), $2, $1`,
        [organizationId, membershipId, scoped],
      );
    }
    const clients = await orgClients(tx, organizationId, scoped);
    return toMember((await memberRows(tx, organizationId, memberUserId))[0]!, userId, clients.refs);
  });
}

/**
 * POST /internal/members/remove { userId, organizationId, memberUserId } → { removed }.
 * Takes away the staff role and every client viewer membership the person has on the organization's clients.
 */
export async function removeMember(body: Body): Promise<{ removed: boolean }> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const memberUserId = uuid(body, "memberUserId");
  return withTenant(userId, { organizationId, roles: MANAGE }, async (tx, { access }) => {
    const actor = access.organizations.get(organizationId)!;
    const [current] = await memberRows(tx, organizationId, memberUserId);
    if (current?.role === "owner") {
      if (actor !== "owner") throw new RequestError(403, "forbidden", "Only an owner can remove an owner.");
      await keepAnOwner(tx, organizationId, memberUserId);
    }
    const staff = await tx.query("delete from core.org_memberships where organization_id = $1 and user_id = $2", [organizationId, memberUserId]);
    const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
    const viewer = await tx.query("delete from core.client_memberships where client_id = any($1) and user_id = $2", [visible, memberUserId]);
    if (!staff.rowCount && !viewer.rowCount) throw new RequestError(404, "not_found", "No such member of this organization.");
    return { removed: true };
  });
}

export const memberRoutes: Route[] = [
  ["/internal/members/list", listMembers],
  ["/internal/members/update", updateMember],
  ["/internal/members/remove", removeMember],
];
