// Organizations and their clients:
//   /internal/orgs/create, /internal/orgs/list, /internal/clients/create

import {
  optionalBoolean,
  pgCode,
  pgConstraint,
  RequestError,
  slug,
  text,
  timezone,
  uuid,
  type Body,
} from "../http.ts";
import { inTenant, loadAccess, MANAGE, newIds, requireOrganization, withTenant, type Role } from "../tenant.ts";
import { requireEntitled } from "../entitlements.ts";

// The web app's top-level routes (docs/planning/uiux/03 §4), which an
// organization's URL segment (/[org]) must not shadow.
export const RESERVED_SLUGS = new Set([
  "account", "admin", "api", "app", "assets", "dashboard", "docs", "help", "invite", "login", "logout",
  "new", "reset", "settings", "setup-link", "sign-in", "sign-out", "sign-up", "static", "verify", "www",
]);

type OrganizationRow = {
  organization_id: string;
  slug: string;
  name: string;
  default_timezone: string;
  manages_clients: boolean;
  created_at: Date;
};

type ClientRow = {
  client_id: string;
  organization_id: string;
  slug: string;
  name: string;
  is_default: boolean;
  created_at: Date;
};

const ORGANIZATION_COLUMNS = "organization_id, slug, name, default_timezone, manages_clients, created_at";
const CLIENT_COLUMNS = "client_id, organization_id, slug, name, is_default, created_at";

function toOrganization(row: OrganizationRow, role: Role) {
  return {
    id: row.organization_id,
    slug: row.slug,
    name: row.name,
    defaultTimezone: row.default_timezone,
    managesClients: row.manages_clients,
    createdAt: row.created_at,
    role,
  };
}

function toClient(row: ClientRow, role: Role) {
  return {
    id: row.client_id,
    organizationId: row.organization_id,
    slug: row.slug,
    name: row.name,
    isDefault: row.is_default,
    createdAt: row.created_at,
    role,
  };
}

function slugTaken(value: string) {
  return new RequestError(409, "slug_taken", `The slug "${value}" is taken.`);
}

/** The signed-in user creates an organization and becomes its owner. A direct business also gets its hidden client. */
export async function createOrganization(body: Body) {
  const userId = uuid(body, "userId");
  const name = text(body, "name");
  const orgSlug = slug(body, "slug");
  if (RESERVED_SLUGS.has(orgSlug)) throw slugTaken(orgSlug);
  const defaultTimezone = body.timezone == null ? "UTC" : timezone(body, "timezone");
  const managesClients = optionalBoolean(body, "managesClients") ?? false;

  // The new rows have to be in the transaction's scope before they exist.
  const [organizationId, clientId] = (await newIds(2)) as [string, string];
  const scope = { organizationIds: [organizationId], clientIds: managesClients ? [] : [clientId] };
  try {
    return await inTenant(scope, async (tx) => {
      const { rows } = await tx.query<OrganizationRow>(
        `insert into core.organizations (organization_id, slug, name, default_timezone, manages_clients)
         values ($1, $2, $3, $4, $5)
         returning ${ORGANIZATION_COLUMNS}`,
        [organizationId, orgSlug, name, defaultTimezone, managesClients],
      );
      await tx.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [
        organizationId,
        userId,
      ]);
      let client = null;
      if (!managesClients) {
        const created = await tx.query<ClientRow>(
          `insert into core.clients (client_id, organization_id, slug, name, is_default)
           values ($1, $2, 'default', $3, true)
           returning ${CLIENT_COLUMNS}`,
          [clientId, organizationId, name],
        );
        client = toClient(created.rows[0]!, "owner");
      }
      return { organization: toOrganization(rows[0]!, "owner"), client };
    });
  } catch (err) {
    if (pgCode(err) === "23505" && pgConstraint(err) === "organizations_slug_key") throw slugTaken(orgSlug);
    if (pgCode(err) === "23503" && pgConstraint(err) === "org_memberships_user_id_fkey") {
      throw new RequestError(404, "not_found", `No user with id ${userId}.`);
    }
    throw err;
  }
}

/** Everything the user can see, flat: organizations, clients and live sites, each pointing at its parent. */
export async function listOrganizations(body: Body) {
  const userId = uuid(body, "userId");
  return withTenant(userId, { all: true }, async (tx, { access }) => {
    const organizationIds = [...access.organizations.keys()];
    const clientIds = [...access.clients.keys()];
    const organizations = await tx.query<OrganizationRow>(
      `select ${ORGANIZATION_COLUMNS} from core.organizations
        where organization_id = any($1) and archived_at is null
        order by name, slug`,
      [organizationIds],
    );
    const clients = await tx.query<ClientRow>(
      `select ${CLIENT_COLUMNS} from core.clients
        where client_id = any($1) and archived_at is null
        order by organization_id, is_default desc, name`,
      [clientIds],
    );
    const sites = await tx.query<{ site_id: string; client_id: string; name: string; timezone: string; host: string }>(
      `select s.site_id, s.client_id, s.name, s.timezone, h.host
         from core.sites s
         join core.site_hosts h
           on h.client_id = s.client_id and h.site_id = s.site_id and h.is_primary and h.archived_at is null
        where s.client_id = any($1) and s.archived_at is null
        order by h.host`,
      [clientIds],
    );
    return {
      organizations: organizations.rows.map((row) => toOrganization(row, access.organizations.get(row.organization_id)!)),
      clients: clients.rows.map((row) => toClient(row, access.clients.get(row.client_id)!.role)),
      sites: sites.rows.map((row) => ({
        id: row.site_id,
        clientId: row.client_id,
        organizationId: access.clients.get(row.client_id)!.organizationId,
        name: row.name,
        primaryHost: row.host,
        timezone: row.timezone,
      })),
    };
  });
}

/** An owner or admin adds a client to their organization. */
export async function createClient(body: Body) {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const name = text(body, "name");
  const clientSlug = slug(body, "slug");

  const role = requireOrganization(await loadAccess(userId), organizationId, MANAGE);
  const [clientId] = (await newIds(1)) as [string];
  try {
    return await inTenant({ organizationIds: [organizationId], clientIds: [clientId] }, async (tx) => {
      await requireEntitled(tx, "client", { clientId });
      const { rows } = await tx.query<ClientRow>(
        `insert into core.clients (client_id, organization_id, slug, name)
         values ($1, $2, $3, $4)
         returning ${CLIENT_COLUMNS}`,
        [clientId, organizationId, clientSlug, name],
      );
      return { client: toClient(rows[0]!, role) };
    });
  } catch (err) {
    if (pgCode(err) === "23505" && pgConstraint(err) === "clients_organization_id_slug_key") throw slugTaken(clientSlug);
    throw err;
  }
}
