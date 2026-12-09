-- tenancy
--
-- Organization → Client → Site (DECISIONS.md D2; docs/planning/backend/04 §4,
-- 05 §2). The Client is the tenant: every tenant row carries client_id, and
-- row-level security limits each transaction to the clients the server put
-- in the app.client_ids setting. Organization-level rows (organizations,
-- org_memberships) are limited the same way by app.organization_ids.
--
-- The server sets both with set_config(..., true), which lasts until the end
-- of the transaction (server/src/tenant.ts). With no setting a query sees no
-- rows and can write none: it fails closed. Never COALESCE the setting to a
-- default.
--
-- Two schemas:
--   ref   global reference data, no tenant. Read-only for the app: every ref
--         table revokes insert, update and delete from app_rw.
--   core  operational data. Every table has RLS enabled and forced.

create schema ref;
create schema core;
grant usage on schema ref to app_rw;
grant usage on schema core to app_rw;

-- The tenant context, read by every policy. Unset gives null; so does '',
-- which is what a setting reads as on a pooled connection after the
-- transaction that set it has ended. `x = any(null)` is never true.
create function core.current_client_ids() returns uuid[]
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.client_ids', true), '')::uuid[] $$;

create function core.current_organization_ids() returns uuid[]
  language sql stable parallel safe
  as $$ select nullif(current_setting('app.organization_ids', true), '')::uuid[] $$;

-- Roles ------------------------------------------------------------------

create table ref.roles (
  role text primary key,
  scope text not null check (scope in ('organization', 'client')),
  description text not null,
  unique (role, scope)
);
comment on table ref.roles is 'Membership roles and the level they are granted at (contract-for-ui §5).';
comment on column ref.roles.scope is 'organization: held through core.org_memberships; client: through core.client_memberships.';

insert into ref.roles (role, scope, description) values
  ('owner', 'organization', 'Everything, including billing'),
  ('admin', 'organization', 'Everything except billing'),
  ('specialist', 'organization', 'Data, prompts, decisions, views and exports, on all or listed clients'),
  ('viewer', 'organization', 'Read only, on all or listed clients'),
  ('client_viewer', 'client', 'Read only, on one client; no credentials, adapters or cost');

revoke insert, update, delete on ref.roles from app_rw;

-- Organizations and clients ---------------------------------------------

create table core.organizations (
  organization_id uuid primary key default uuidv7(),
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$'),
  name text not null check (char_length(name) between 1 and 200),
  default_timezone text not null default 'UTC',
  manages_clients boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
comment on table core.organizations is 'An agency or business that holds an account and employs staff. Not a tenant: no data row carries organization_id.';
comment on column core.organizations.slug is 'URL segment (/[org]); unique across all organizations.';
comment on column core.organizations.default_timezone is 'IANA zone new sites start with. Checked by the server (Intl), not here.';
comment on column core.organizations.manages_clients is 'true: an agency, the client layer is shown. false: a direct business with one hidden default client.';
comment on column core.organizations.archived_at is 'Null while active. Organizations are archived, never deleted while they have clients.';

create table core.clients (
  client_id uuid primary key default uuidv7(),
  organization_id uuid not null references core.organizations,
  slug text not null check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$'),
  name text not null check (char_length(name) between 1 and 200),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (organization_id, slug),
  -- Target of composite foreign keys, so a row can't pair one organization
  -- with another's client.
  unique (organization_id, client_id)
);
create unique index clients_one_default on core.clients (organization_id) where is_default;
comment on table core.clients is 'A client business: the tenant. Every data row carries client_id. Moving a client to another organization changes only organization_id here.';
comment on column core.clients.is_default is 'The hidden client of a direct business (at most one per organization).';
comment on column core.clients.archived_at is 'Null while active. Clients with history are archived; hard deletion is a deletion request (04 §15).';

-- Memberships -----------------------------------------------------------
--
-- role_scope is a constant that, with the composite foreign key to
-- ref.roles, keeps organization roles on org memberships and client_viewer
-- on client memberships (BR6).

create table core.org_memberships (
  org_membership_id uuid primary key default uuidv7(),
  organization_id uuid not null references core.organizations on delete cascade,
  user_id uuid not null references auth."user" (id) on delete cascade,
  role text not null,
  role_scope text not null default 'organization' check (role_scope = 'organization'),
  client_scope text not null default 'all' check (client_scope in ('all', 'listed')),
  created_at timestamptz not null default now(),
  unique (organization_id, user_id),
  unique (organization_id, org_membership_id),
  foreign key (role, role_scope) references ref.roles (role, scope),
  check (role not in ('owner', 'admin') or client_scope = 'all')
);
create index org_memberships_user on core.org_memberships (user_id);
comment on table core.org_memberships is 'A user''s staff role in an organization.';
comment on column core.org_memberships.client_scope is 'all: every client of the organization. listed: only the clients in core.org_membership_clients. Owners and admins are always all.';

create table core.org_membership_clients (
  client_id uuid not null,
  org_membership_id uuid not null,
  organization_id uuid not null,
  primary key (client_id, org_membership_id),
  foreign key (organization_id, client_id) references core.clients (organization_id, client_id),
  foreign key (organization_id, org_membership_id)
    references core.org_memberships (organization_id, org_membership_id) on delete cascade
);
create index org_membership_clients_membership on core.org_membership_clients (org_membership_id);
comment on table core.org_membership_clients is 'The clients a listed-scope staff membership covers. organization_id makes both foreign keys point into the same organization.';

create table core.client_memberships (
  client_id uuid not null references core.clients,
  client_membership_id uuid primary key default uuidv7(),
  user_id uuid not null references auth."user" (id) on delete cascade,
  role text not null default 'client_viewer',
  role_scope text not null default 'client' check (role_scope = 'client'),
  created_at timestamptz not null default now(),
  unique (client_id, user_id),
  foreign key (role, role_scope) references ref.roles (role, scope)
);
create index client_memberships_user on core.client_memberships (user_id);
comment on table core.client_memberships is 'A client-side user''s role on one client.';

-- Row-level security ----------------------------------------------------
--
-- One policy per table, for every command, scoped to app_rw. A policy with
-- only USING applies it to new rows too (WITH CHECK defaults to it). The
-- setting is read in a sub-select so it is evaluated once per statement.

alter table core.organizations enable row level security, force row level security;
create policy tenant on core.organizations to app_rw
  using (organization_id = any ((select core.current_organization_ids())::uuid[]));

alter table core.org_memberships enable row level security, force row level security;
create policy tenant on core.org_memberships to app_rw
  using (organization_id = any ((select core.current_organization_ids())::uuid[]));

alter table core.clients enable row level security, force row level security;
create policy tenant on core.clients to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

alter table core.org_membership_clients enable row level security, force row level security;
create policy tenant on core.org_membership_clients to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

alter table core.client_memberships enable row level security, force row level security;
create policy tenant on core.client_memberships to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Access ------------------------------------------------------------------
--
-- What a user may see, before any tenant context exists: one row per
-- organization membership (client_id null) and one per client the user can
-- see, with the role that grants it. The server builds app.client_ids and
-- app.organization_ids from it on every /internal call (05 §2.3). It is the
-- one place authorization reads memberships, so it runs as the owner
-- (SECURITY DEFINER, which bypasses RLS), with a pinned search_path, and
-- only app_rw may call it.

create function core.member_access(p_user_id uuid)
  returns table (organization_id uuid, client_id uuid, role text)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select m.organization_id, null::uuid, m.role
      from core.org_memberships m
     where m.user_id = p_user_id
    union all
    select c.organization_id, c.client_id, m.role
      from core.org_memberships m
      join core.clients c on c.organization_id = m.organization_id
     where m.user_id = p_user_id and m.client_scope = 'all'
    union all
    select l.organization_id, l.client_id, m.role
      from core.org_memberships m
      join core.org_membership_clients l on l.org_membership_id = m.org_membership_id
     where m.user_id = p_user_id and m.client_scope = 'listed'
    union all
    select c.organization_id, cm.client_id, cm.role
      from core.client_memberships cm
      join core.clients c on c.client_id = cm.client_id
     where cm.user_id = p_user_id
  $$;

revoke all on function core.member_access(uuid) from public;
grant execute on function core.member_access(uuid) to app_rw;
