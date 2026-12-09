// Deletes everything tests and the smoke script made, as the owner role
// (which RLS doesn't apply to): every row of the organizations' clients in
// every tenant table, their queued jobs, then the clients and organizations,
// and the clients' objects in object storage.
// Foreign keys are switched off for the transaction (session_replication_role,
// a superuser setting the dev container's owner has), so the order of tables
// doesn't matter and append-only tables can be cleared.

import type pg from "pg";
import { blobs } from "../blobs.ts";

/** Every table with a client_id that isn't a partition, schema-qualified. */
export async function tenantTableNames(owner: pg.Client): Promise<string[]> {
  const { rows } = await owner.query<{ name: string }>(
    `select format('%I.%I', n.nspname, c.relname) as name
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and not c.relispartition
        and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
        and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'client_id' and not a.attisdropped)
      order by 1`,
  );
  return rows.map((r) => r.name);
}

export async function deleteOrganizations(owner: pg.Client, organizationIds: string[]): Promise<void> {
  if (!organizationIds.length) return;
  await owner.query("begin");
  try {
    await owner.query("set local session_replication_role = replica");
    const clients = await owner.query<{ client_id: string }>("select client_id from core.clients where organization_id = any($1)", [
      organizationIds,
    ]);
    const clientIds = clients.rows.map((r) => r.client_id);
    for (const table of await tenantTableNames(owner)) {
      if (table === "core.clients") continue;
      await owner.query(`delete from ${table} where client_id = any($1)`, [clientIds]);
    }
    await owner.query("delete from pgboss.job where data ->> 'clientId' = any($1)", [clientIds]);
    await owner.query("delete from core.clients where client_id = any($1)", [clientIds]);
    await owner.query("delete from core.org_memberships where organization_id = any($1)", [organizationIds]);
    await owner.query("delete from core.invitations where organization_id = any($1)", [organizationIds]);
    await owner.query("delete from core.organizations where organization_id = any($1)", [organizationIds]);
    await owner.query("commit");
    for (const clientId of clientIds) await blobs().deleteClient(clientId);
  } catch (err) {
    await owner.query("rollback");
    throw err;
  }
}
