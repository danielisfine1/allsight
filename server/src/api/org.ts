// Organization settings · General (uiux 04 B6): the name, the timezone new
// sites start with, and whether the organization manages clients (D2: a
// direct business has one hidden client).
//
//   POST /internal/org/settings       { userId, organizationId } → OrgSettings
//   POST /internal/org/settings/save  { userId, organizationId, name?, defaultTimezone?, managesClients? } → OrgSettings
//
// Every staff role reads them; owners and admins change them. Turning the
// client layer on names the hidden client (it becomes an ordinary one);
// turning it off needs at most one live client, which becomes the hidden one
// (or one is made, named after the organization, when there is none).

import { optionalBoolean, optionalText, RequestError, timezone, uuid, type Body, type Route } from "../http.ts";
import { inTenant, loadAccess, MANAGE, newIds, requireOrganization, withTenant, type Tx } from "../tenant.ts";
import type { OrgSettings } from "./contract.ts";
import { STAFF } from "./members.ts";

async function readSettings(tx: Tx, organizationId: string, role: OrgSettings["role"]): Promise<OrgSettings> {
  const { rows } = await tx.query<{ slug: string; name: string; default_timezone: string; manages_clients: boolean; clients: number }>(
    `select o.slug, o.name, o.default_timezone, o.manages_clients,
            (select count(*)::int from core.clients c where c.organization_id = o.organization_id and c.archived_at is null) as clients
       from core.organizations o where o.organization_id = $1`,
    [organizationId],
  );
  const o = rows[0];
  if (!o) throw new RequestError(404, "not_found", "No such organization, or you don't have access to it.");
  return {
    id: organizationId,
    slug: o.slug,
    name: o.name,
    defaultTimezone: o.default_timezone,
    managesClients: o.manages_clients,
    clientCount: o.clients,
    role,
    canEdit: MANAGE.includes(role),
  };
}

/** POST /internal/org/settings { userId, organizationId } → OrgSettings. */
export async function getOrgSettings(body: Body): Promise<OrgSettings> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  return withTenant(userId, { organizationId, roles: STAFF }, (tx, { access }) => readSettings(tx, organizationId, access.organizations.get(organizationId)!));
}

/** POST /internal/org/settings/save { userId, organizationId, name?, defaultTimezone?, managesClients? } → OrgSettings. */
export async function saveOrgSettings(body: Body): Promise<OrgSettings> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const name = optionalText(body, "name");
  const defaultTimezone = body.defaultTimezone == null ? undefined : timezone(body, "defaultTimezone");
  const managesClients = optionalBoolean(body, "managesClients");

  // Owners and admins see every client of their organization, so the scope
  // is all of them, plus a hidden client made here when there is none.
  const access = await loadAccess(userId);
  const role = requireOrganization(access, organizationId, MANAGE);
  const clientIds = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
  const [madeId] = (await newIds(1)) as [string];
  return inTenant({ organizationIds: [organizationId], clientIds: [...clientIds, madeId] }, async (tx) => {
    const { rows } = await tx.query<{ name: string; manages_clients: boolean }>(
      "select name, manages_clients from core.organizations where organization_id = $1 for update",
      [organizationId],
    );
    if (!rows[0]) throw new RequestError(404, "not_found", "No such organization, or you don't have access to it.");
    await tx.query(
      `update core.organizations
          set name = coalesce($2, name), default_timezone = coalesce($3, default_timezone), manages_clients = coalesce($4, manages_clients)
        where organization_id = $1`,
      [organizationId, name ?? null, defaultTimezone ?? null, managesClients ?? null],
    );
    if (managesClients === true && !rows[0].manages_clients) {
      // The hidden client is shown from now on, under its name.
      await tx.query("update core.clients set is_default = false where organization_id = $1 and is_default", [organizationId]);
    }
    if (managesClients === false && rows[0].manages_clients) {
      const live = await tx.query<{ client_id: string }>(
        "select client_id from core.clients where organization_id = $1 and archived_at is null for update",
        [organizationId],
      );
      if (live.rows.length > 1) {
        throw new RequestError(409, "has_clients", `This organization has ${live.rows.length} clients. Archive or merge them down to one before hiding clients.`);
      }
      // Whatever was hidden before and is archived now can't keep the one hidden slot.
      await tx.query("update core.clients set is_default = false where organization_id = $1 and is_default and archived_at is not null", [organizationId]);
      if (live.rows[0]) {
        await tx.query("update core.clients set is_default = true where client_id = $1", [live.rows[0].client_id]);
      } else {
        await tx.query(
          `insert into core.clients (client_id, organization_id, slug, name, is_default)
           values ($1, $2, case when exists (select 1 from core.clients where organization_id = $2 and slug = 'default') then 'default-' || substr(md5($1::text), 1, 6) else 'default' end, $3, true)`,
          [madeId, organizationId, name ?? rows[0].name],
        );
      }
    }
    return readSettings(tx, organizationId, role);
  });
}

export const orgRoutes: Route[] = [
  ["/internal/org/settings", getOrgSettings],
  ["/internal/org/settings/save", saveOrgSettings],
];
