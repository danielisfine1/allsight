-- platform admins
--
-- The operators of an AllSight server (PLATFORM_ADMIN_USER_IDS in .env) can
-- read every organization and client, in the app and through the MCP server.
-- server/src/tenant.ts loadAccess() gives them the viewer role on each one
-- (their own memberships keep a stronger role), so every query still runs
-- in a tenant transaction under row-level security, scoped to these ids.
--
-- This function only lists the ids; it is the tenant list that member_access()
-- gives a member, for everyone. Like member_access(), it ignores archiving.

create function core.all_tenants()
  returns table (organization_id uuid, client_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select o.organization_id, null::uuid from core.organizations o
    union all
    select c.organization_id, c.client_id from core.clients c
  $$;
revoke all on function core.all_tenants() from public;
grant execute on function core.all_tenants() to app_rw;
