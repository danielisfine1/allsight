// Clients (uiux 04 B2; D2, D12): an agency's clients with their sites and
// who can see each one, and the changes owners and admins make to them.
//
//   POST /internal/clients/list     { userId, organizationId } → ClientsAdmin
//   POST /internal/clients/add      { userId, organizationId, name } → { client: ClientRef } (the slug is made from the name)
//   POST /internal/clients/rename   { userId, clientId, name } → { client: ClientRef }
//   POST /internal/clients/archive  { userId, clientId } → { archived }
//   POST /internal/clients/restore  { userId, clientId } → { restored }
//   POST /internal/clients/access   { userId, organizationId, clientId, memberUserId, grant } → { changed }
//   POST /internal/sites/move       { userId, siteId, clientId } → { moved }
//
// "Who can see what": staff on all clients see every one; listed staff and
// client viewers (read only, D12) see the clients they're given here. A
// client with live sites can't be archived (its data stays reachable until
// its sites move); the hidden client of a direct business never is.
// Moving a site rewrites the client_id on every row it has, so only a site
// with no data yet moves (its settings follow, migrations/*_org_admin.sql);
// a site with data is a rebuild that comes later (03 §2).

import { invalid, pgCode, pgConstraint, RequestError, text, uuid, type Body, type Route } from "../http.ts";
import { inTenant, loadAccess, MANAGE, newIds, requireClient, requireOrganization, withTenant, type Role, type Tx } from "../tenant.ts";
import type { ClientAdmin, ClientRef, ClientsAdmin } from "./contract.ts";
import { STAFF } from "./members.ts";
import { slugify } from "./setup.ts";
import { requireEntitled } from "../entitlements.ts";

/** Whether each site holds collected data (pages, connections, keys, prompts, decisions), which pins it to its client. */
export async function sitesWithData(tx: Tx, clientIds: string[]): Promise<Set<string>> {
  const { rows } = await tx.query<{ site_id: string }>(
    `select site_id from core.pages where client_id = any($1)
     union select site_id from core.connections where client_id = any($1)
     union select site_id from core.ingest_keys where client_id = any($1)
     union select site_id from core.prompts where client_id = any($1)
     union select site_id from core.decisions where client_id = any($1)
     union select site_id from ops.ingest_counters where client_id = any($1)`,
    [clientIds],
  );
  return new Set(rows.map((r) => r.site_id));
}

/** POST /internal/clients/list { userId, organizationId } → ClientsAdmin. */
export async function listClients(body: Body): Promise<ClientsAdmin> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  return withTenant(userId, { organizationId, roles: STAFF }, async (tx, { access }) => {
    const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
    const org = await tx.query<{ manages_clients: boolean }>("select manages_clients from core.organizations where organization_id = $1", [organizationId]);
    const clients = await tx.query<{ client_id: string; slug: string; name: string; is_default: boolean; created_at: Date; archived_at: Date | null; monthly_cap_usd: string | null }>(
      `select client_id, slug, name, is_default, created_at, archived_at, monthly_cap_usd from core.clients
        where organization_id = $1 and client_id = any($2)
        order by archived_at nulls first, is_default desc, name`,
      [organizationId, visible],
    );
    const sites = await tx.query<{ client_id: string; site_id: string; name: string; host: string }>(
      `select s.client_id, s.site_id, s.name, h.host from core.sites s
         join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.is_primary and h.archived_at is null
        where s.client_id = any($1) and s.archived_at is null
        order by h.host`,
      [visible],
    );
    const withData = await sitesWithData(tx, visible);
    const staff = await tx.query<{ user_id: string; name: string; email: string; role: Role; client_scope: "all" | "listed"; client_ids: string[] }>(
      `select m.user_id, u.name, u.email, m.role, m.client_scope,
              coalesce(array_agg(l.client_id) filter (where l.client_id is not null), '{}') as client_ids
         from core.org_memberships m
         join auth."user" u on u.id = m.user_id
         left join core.org_membership_clients l on l.organization_id = m.organization_id and l.org_membership_id = m.org_membership_id
        where m.organization_id = $1
        group by m.user_id, u.name, u.email, m.role, m.client_scope
        order by u.name`,
      [organizationId],
    );
    const viewers = await tx.query<{ user_id: string; name: string; email: string; client_ids: string[] }>(
      `select cm.user_id, u.name, u.email, array_agg(cm.client_id) as client_ids
         from core.client_memberships cm join auth."user" u on u.id = cm.user_id
        where cm.client_id = any($1)
        group by cm.user_id, u.name, u.email
        order by u.name`,
      [visible],
    );
    const role = access.organizations.get(organizationId)!;
    return {
      clients: clients.rows.map((c): ClientAdmin => ({
        id: c.client_id,
        slug: c.slug,
        name: c.name,
        implicit: c.is_default,
        createdAt: c.created_at.toISOString(),
        archivedAt: c.archived_at?.toISOString() ?? null,
        monthlyCapUsd: c.monthly_cap_usd === null ? null : Number(c.monthly_cap_usd),
        sites: sites.rows
          .filter((s) => s.client_id === c.client_id)
          .map((s) => ({ id: s.site_id, primaryHost: s.host, name: s.name, hasData: withData.has(s.site_id) })),
        access: [
          ...staff.rows
            .filter((m) => m.client_scope === "all" || m.client_ids.includes(c.client_id))
            .map((m) => ({ userId: m.user_id, name: m.name, email: m.email, role: m.role, via: m.client_scope === "all" ? ("all_clients" as const) : ("listed" as const) })),
          ...viewers.rows
            .filter((v) => v.client_ids.includes(c.client_id))
            .map((v) => ({ userId: v.user_id, name: v.name, email: v.email, role: "client_viewer" as const, via: "client_viewer" as const })),
        ],
      })),
      members: [
        ...staff.rows.map((m) => ({ userId: m.user_id, name: m.name, email: m.email, role: m.role, clientScope: m.client_scope })),
        ...viewers.rows
          .filter((v) => !staff.rows.some((m) => m.user_id === v.user_id))
          .map((v) => ({ userId: v.user_id, name: v.name, email: v.email, role: "client_viewer" as const, clientScope: null })),
      ],
      managesClients: org.rows[0]?.manages_clients ?? false,
      canManage: MANAGE.includes(role),
    };
  });
}

function clientName(body: Body): string {
  return text(body, "name", 200);
}

/** POST /internal/clients/add { userId, organizationId, name } → the client, its slug made from its name. */
export async function addClient(body: Body): Promise<{ client: ClientRef }> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const name = clientName(body);
  const access = await loadAccess(userId);
  requireOrganization(access, organizationId, MANAGE);
  const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
  const [clientId] = (await newIds(1)) as [string];
  try {
    return await inTenant({ organizationIds: [organizationId], clientIds: [...visible, clientId] }, async (tx) => {
      const org = await tx.query<{ manages_clients: boolean }>("select manages_clients from core.organizations where organization_id = $1", [organizationId]);
      if (!org.rows[0]?.manages_clients) {
        throw new RequestError(409, "no_client_layer", "This organization doesn't manage clients. Turn that on in Settings first.");
      }
      const used = new Set((await tx.query<{ slug: string }>("select slug from core.clients where organization_id = $1", [organizationId])).rows.map((r) => r.slug));
      const base = slugify(name);
      let slug = base;
      for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
      await requireEntitled(tx, "client", { clientId });
      await tx.query("insert into core.clients (client_id, organization_id, slug, name) values ($1, $2, $3, $4)", [clientId, organizationId, slug, name]);
      return { client: { id: clientId, name } };
    });
  } catch (err) {
    if (pgCode(err) === "23505" && pgConstraint(err) === "clients_organization_id_slug_key") {
      throw new RequestError(409, "slug_taken", "A client with a name like that was added at the same moment. Try again.");
    }
    throw err;
  }
}

/** POST /internal/clients/rename { userId, clientId, name } → the client. */
export async function renameClient(body: Body): Promise<{ client: ClientRef }> {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  const name = clientName(body);
  return withTenant(userId, { clientId, roles: MANAGE }, async (tx) => {
    await tx.query("update core.clients set name = $2 where client_id = $1", [clientId, name]);
    return { client: { id: clientId, name } };
  });
}

/** POST /internal/clients/archive { userId, clientId } → { archived }. */
export async function archiveClient(body: Body): Promise<{ archived: boolean }> {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  return withTenant(userId, { clientId, roles: MANAGE }, async (tx) => {
    const { rows } = await tx.query<{ is_default: boolean; manages_clients: boolean; sites: number }>(
      `select c.is_default, o.manages_clients,
              (select count(*)::int from core.sites s where s.client_id = c.client_id and s.archived_at is null) as sites
         from core.clients c join core.organizations o on o.organization_id = c.organization_id
        where c.client_id = $1 for update of c`,
      [clientId],
    );
    const c = rows[0]!;
    if (c.is_default && !c.manages_clients) throw new RequestError(409, "default_client", "A direct business's own client can't be archived.");
    if (c.sites) {
      throw new RequestError(409, "has_sites", `This client still has ${c.sites === 1 ? "a website" : `${c.sites} websites`}. Move ${c.sites === 1 ? "it" : "them"} to another client first.`);
    }
    await tx.query("update core.clients set archived_at = coalesce(archived_at, now()) where client_id = $1", [clientId]);
    return { archived: true };
  });
}

/** POST /internal/clients/restore { userId, clientId } → { restored }. */
export async function restoreClient(body: Body): Promise<{ restored: boolean }> {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  return withTenant(userId, { clientId, roles: MANAGE }, async (tx) => {
    await tx.query("update core.clients set archived_at = null where client_id = $1", [clientId]);
    return { restored: true };
  });
}

/**
 * POST /internal/clients/access { userId, organizationId, clientId, memberUserId, grant } → { changed }.
 * Gives a listed staff member or a client viewer (D12) access to one more client, or takes it away.
 */
export async function setClientAccess(body: Body): Promise<{ changed: boolean }> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const clientId = uuid(body, "clientId");
  const memberUserId = uuid(body, "memberUserId");
  if (typeof body.grant !== "boolean") throw invalid("grant must be true or false.");
  const grant = body.grant;
  return withTenant(userId, { organizationId, roles: MANAGE }, async (tx, { access }) => {
    const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
    if (!visible.includes(clientId)) throw new RequestError(404, "not_found", "No such client, or you don't have access to it.");
    if (grant) {
      const live = await tx.query("select 1 from core.clients where client_id = $1 and archived_at is null", [clientId]);
      if (!live.rowCount) throw new RequestError(409, "archived", "This client is archived. Restore it first.");
    }
    const staff = await tx.query<{ org_membership_id: string; role: Role; client_scope: string }>(
      "select org_membership_id, role, client_scope from core.org_memberships where organization_id = $1 and user_id = $2",
      [organizationId, memberUserId],
    );
    const member = staff.rows[0];
    if (member) {
      if (member.client_scope === "all") {
        throw new RequestError(409, "sees_all_clients", "They see every client. To limit them to some, change their access on Members.");
      }
      const changed = grant
        ? await tx.query(
            "insert into core.org_membership_clients (client_id, org_membership_id, organization_id) values ($1, $2, $3) on conflict do nothing",
            [clientId, member.org_membership_id, organizationId],
          )
        : await tx.query("delete from core.org_membership_clients where client_id = $1 and org_membership_id = $2", [clientId, member.org_membership_id]);
      return { changed: (changed.rowCount ?? 0) > 0 };
    }
    const viewer = await tx.query("select 1 from core.client_memberships where client_id = any($1) and user_id = $2", [visible, memberUserId]);
    if (!viewer.rowCount) throw new RequestError(404, "not_found", "No such member of this organization. Invite them from Members.");
    const changed = grant
      ? await tx.query("insert into core.client_memberships (client_id, user_id) values ($1, $2) on conflict do nothing", [clientId, memberUserId])
      : await tx.query("delete from core.client_memberships where client_id = $1 and user_id = $2", [clientId, memberUserId]);
    return { changed: (changed.rowCount ?? 0) > 0 };
  });
}

/** POST /internal/sites/move { userId, siteId, clientId } → { moved }: a site with no data yet, to another client of its organization. */
export async function moveSite(body: Body): Promise<{ moved: boolean }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const to = uuid(body, "clientId");
  const access = await loadAccess(userId);
  const sees = [...access.clients.keys()];
  const from = await inTenant({ organizationIds: [], clientIds: sees }, async (tx) => {
    const { rows } = await tx.query<{ client_id: string }>("select client_id from core.sites where client_id = any($1) and site_id = $2 and archived_at is null", [sees, siteId]);
    return rows[0]?.client_id;
  });
  if (!from) throw new RequestError(404, "not_found", "No such site, or you don't have access to it.");
  const { organizationId } = requireClient(access, from, MANAGE);
  const target = requireClient(access, to, MANAGE);
  if (target.organizationId !== organizationId) throw new RequestError(404, "not_found", "No such client in this organization.");
  if (to === from) return { moved: false };

  return inTenant({ organizationIds: [organizationId], clientIds: [from, to] }, async (tx) => {
    const live = await tx.query("select 1 from core.clients where client_id = $1 and archived_at is null", [to]);
    if (!live.rowCount) throw new RequestError(409, "archived", "That client is archived. Restore it first.");
    if ((await sitesWithData(tx, [from])).has(siteId)) throw siteHasData();
    try {
      await tx.query("update core.sites set client_id = $3 where client_id = $1 and site_id = $2", [from, siteId, to]);
    } catch (err) {
      // Collected data anywhere keeps its key to the site: the move can't happen.
      if (pgCode(err) === "23503") throw siteHasData();
      throw err;
    }
    return { moved: true };
  });
}

const siteHasData = () =>
  new RequestError(409, "site_has_data", "This website already has data, and moving it to another client isn't possible yet. Only a website with no data can move.");

export const clientRoutes: Route[] = [
  ["/internal/clients/list", listClients],
  ["/internal/clients/add", addClient],
  ["/internal/clients/rename", renameClient],
  ["/internal/clients/archive", archiveClient],
  ["/internal/clients/restore", restoreClient],
  ["/internal/clients/access", setClientAccess],
  ["/internal/sites/move", moveSite],
];
