// Tenant data access. Every read and write of tenant data (the core schema)
// goes through here, so row-level security always has its context
// (docs/planning/backend/05 §2):
//
//   1. loadAccess(userId): what the user may see, from core.member_access().
//   2. a check that the user may act on the organization, client or site
//      asked for, with one of the roles the endpoint needs.
//   3. a transaction with app.organization_ids and app.client_ids set
//      transaction-locally (set_config(..., true)), so a pooled connection
//      never carries one request's tenants into the next.
//   4. the caller's queries, on that transaction.
//
// Endpoints acting for a user call withTenant(). Code with no user (jobs) and
// the two calls that create a tenant (organization, client) call inTenant()
// directly with the ids they may touch. RLS is the second layer, not the
// first: queries still filter by client_id explicitly.

import type pg from "pg";
import { db } from "./db.ts";
import { RequestError } from "./http.ts";

export type OrgRole = "owner" | "admin" | "specialist" | "viewer";
export type Role = OrgRole | "client_viewer";

/** Roles allowed to manage clients, sites and members. */
export const MANAGE: readonly Role[] = ["owner", "admin"];
/** Roles allowed to change data: prompts, decisions, pages. */
export const EDIT: readonly Role[] = ["owner", "admin", "specialist"];
/** Every role. */
export const READ: readonly Role[] = ["owner", "admin", "specialist", "viewer", "client_viewer"];

// Most powerful first, so a user with two routes to one client gets the stronger role.
const RANK: readonly Role[] = ["owner", "admin", "specialist", "viewer", "client_viewer"];

export type Access = {
  userId: string;
  /** Organizations the user is staff in, and their role there. */
  organizations: Map<string, OrgRole>;
  /** Every client the user can see, its organization and the user's role on it. */
  clients: Map<string, { organizationId: string; role: Role }>;
};

/** The ids a transaction may touch. Empty means none. */
export type Scope = { organizationIds: string[]; clientIds: string[] };

/** A tenant transaction: run queries on it, nothing else. */
export type Tx = Pick<pg.PoolClient, "query">;

export type TenantContext = {
  access: Access;
  /** Set when the call targets one organization, client or site. */
  organizationId?: string;
  clientId?: string;
};

export type Target =
  | { all: true }
  | { organizationId: string; roles: readonly Role[] }
  | { clientId: string; roles: readonly Role[] }
  | { siteId: string; roles: readonly Role[] };

/**
 * The server's operators (PLATFORM_ADMIN_USER_IDS, comma-separated user ids):
 * they read every organization and client as a viewer, in the app and through
 * the MCP server; their own memberships keep a stronger role.
 */
export function isPlatformAdmin(userId: string): boolean {
  return (process.env.PLATFORM_ADMIN_USER_IDS ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .includes(userId.toLowerCase());
}

export async function loadAccess(userId: string): Promise<Access> {
  const { rows } = await db().query<{ organization_id: string; client_id: string | null; role: Role }>(
    isPlatformAdmin(userId)
      ? `select organization_id, client_id, role from core.member_access($1)
         union all select organization_id, client_id, 'viewer' from core.all_tenants()`
      : "select organization_id, client_id, role from core.member_access($1)",
    [userId],
  );
  const access: Access = { userId, organizations: new Map(), clients: new Map() };
  for (const row of rows) {
    if (row.client_id === null) {
      const seen = access.organizations.get(row.organization_id);
      if (!seen || RANK.indexOf(row.role) < RANK.indexOf(seen)) access.organizations.set(row.organization_id, row.role as OrgRole);
      continue;
    }
    const seen = access.clients.get(row.client_id);
    if (!seen || RANK.indexOf(row.role) < RANK.indexOf(seen.role)) {
      access.clients.set(row.client_id, { organizationId: row.organization_id, role: row.role });
    }
  }
  return access;
}

/**
 * snapshot: one read-only REPEATABLE READ snapshot, so every number a
 * response computes comes from the same moment (03 §3.7).
 */
export type TxOptions = { snapshot?: boolean };

/** Runs fn in a transaction that can see and write exactly the scope's rows. */
export async function inTenant<T>(scope: Scope, fn: (tx: Tx) => Promise<T>, options: TxOptions = {}): Promise<T> {
  const client = await db().connect();
  try {
    await client.query(options.snapshot ? "begin isolation level repeatable read read only" : "begin");
    await client.query(
      `select set_config('app.organization_ids', $1::uuid[]::text, true),
              set_config('app.client_ids', $2::uuid[]::text, true)`,
      [scope.organizationIds, scope.clientIds],
    );
    const result = await fn(client);
    await client.query("commit");
    client.release();
    return result;
  } catch (err) {
    // If even the rollback fails, the connection is broken: release(error)
    // closes it instead of returning it to the pool.
    const broken = await client.query("rollback").then(
      () => undefined,
      (rollbackError: Error) => rollbackError,
    );
    client.release(broken);
    throw err;
  }
}

/**
 * Checks userId may act on the target with one of its roles, then runs fn in
 * a tenant transaction scoped to it:
 *   { all: true }               everything the user can see (lists)
 *   { organizationId, roles }   the organization and its clients the user sees
 *   { clientId, roles }         one client (and its organization, for staff)
 *   { siteId, roles }           the client that owns the site
 * Something the user can't see is a 404, as if it didn't exist; a role
 * that isn't enough is a 403.
 */
export async function withTenant<T>(
  userId: string,
  target: Target,
  fn: (tx: Tx, ctx: TenantContext) => Promise<T>,
  options: TxOptions = {},
): Promise<T> {
  const access = await loadAccess(userId);

  if ("all" in target) {
    const scope = { organizationIds: [...access.organizations.keys()], clientIds: [...access.clients.keys()] };
    return inTenant(scope, (tx) => fn(tx, { access }), options);
  }

  if ("organizationId" in target) {
    const { organizationId } = target;
    requireOrganization(access, organizationId, target.roles);
    const clientIds = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
    return inTenant({ organizationIds: [organizationId], clientIds }, (tx) => fn(tx, { access, organizationId }), options);
  }

  const clientId = "siteId" in target ? await siteClient(access, target.siteId) : target.clientId;
  if (!clientId) throw notFound("site");
  const { organizationId } = requireClient(access, clientId, target.roles);
  const organizationIds = access.organizations.has(organizationId) ? [organizationId] : [];
  return inTenant({ organizationIds, clientIds: [clientId] }, (tx) => fn(tx, { access, organizationId, clientId }), options);
}

/** The user's role in an organization they are staff in; 404 or 403 otherwise. */
export function requireOrganization(access: Access, organizationId: string, roles: readonly Role[]): OrgRole {
  const role = access.organizations.get(organizationId);
  if (!role) throw notFound("organization");
  allow(role, roles);
  return role;
}

/** The user's role on a client they can see; 404 or 403 otherwise. */
export function requireClient(access: Access, clientId: string, roles: readonly Role[]) {
  const client = access.clients.get(clientId);
  if (!client) throw notFound("client");
  allow(client.role, roles);
  return client;
}

/** The client that owns a live site, if the user can see it. */
async function siteClient(access: Access, siteId: string): Promise<string | undefined> {
  const clientIds = [...access.clients.keys()];
  if (!clientIds.length) return undefined;
  return inTenant({ organizationIds: [], clientIds }, async (tx) => {
    const { rows } = await tx.query<{ client_id: string }>(
      "select client_id from core.sites where client_id = any($1) and site_id = $2 and archived_at is null",
      [clientIds, siteId],
    );
    return rows[0]?.client_id;
  });
}

function allow(role: Role, roles: readonly Role[]) {
  if (!roles.includes(role)) throw new RequestError(403, "forbidden", `The ${role} role can't do this.`);
}

function notFound(what: string): RequestError {
  return new RequestError(404, "not_found", `No such ${what}, or you don't have access to it.`);
}

/** A new time-ordered id from Postgres, for rows that must be in a scope before they exist. */
export async function newIds(count: number): Promise<string[]> {
  const { rows } = await db().query<{ id: string }>("select uuidv7() as id from generate_series(1, $1)", [count]);
  return rows.map((row) => row.id);
}
