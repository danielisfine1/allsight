-- org_admin
--
-- Organization and site administration (W5-A): invitations, a client's own
-- monthly AI cap, a site's markets and page groups, and moving a site that
-- holds no data yet to another client of its organization
-- (docs/planning/backend/04 §5.2, 05 §2.3 and §6; DECISIONS.md D2, D12).

-- Invitations ---------------------------------------------------------------
--
-- An owner or admin invites someone by email to the organization (a staff
-- role, on all its clients or listed ones) or to listed clients (client_viewer,
-- D12). The link's token is never stored: only its SHA-256 (04 §6, "no
-- secrets in keys"). Organization-level, like org_memberships: the policy
-- reads app.organization_ids. Invitations are revoked or accepted, never
-- deleted while their organization exists, so who invited whom stays known.

create table core.invitations (
  organization_id uuid not null references core.organizations on delete cascade,
  invitation_id uuid primary key default uuidv7(),
  email text not null check (email = lower(email) and char_length(email) between 3 and 320 and email like '%_@_%'),
  role text not null,
  role_scope text not null check (role_scope in ('organization', 'client')),
  client_scope text not null default 'all' check (client_scope in ('all', 'listed')),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  invited_by uuid references auth."user" (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  emailed_at timestamptz,
  accepted_at timestamptz,
  accepted_by uuid references auth."user" (id) on delete set null,
  revoked_at timestamptz,
  revoked_by uuid references auth."user" (id) on delete set null,
  unique (organization_id, invitation_id),
  foreign key (role, role_scope) references ref.roles (role, scope),
  check (role not in ('owner', 'admin') or client_scope = 'all'),
  check (role_scope = 'organization' or client_scope = 'listed'),
  check (expires_at > created_at),
  check (accepted_at is null or revoked_at is null)
);
-- One pending invitation per address: a new one revokes the last (resend).
create unique index invitations_one_pending on core.invitations (organization_id, email)
  where accepted_at is null and revoked_at is null;
comment on table core.invitations is 'An invitation by email to an organization (staff role) or to listed clients (client_viewer). Pending until accepted, revoked or past expires_at.';
comment on column core.invitations.token_hash is 'SHA-256 of the invitation link''s token. The token itself is shown once and emailed, never stored.';
comment on column core.invitations.client_scope is 'all: every client of the organization (staff only). listed: the clients in core.invitation_clients (always, for client_viewer).';
comment on column core.invitations.emailed_at is 'When the mailer sent the link; null when no mailer is configured (the link was shown to copy) or not yet sent.';

create table core.invitation_clients (
  client_id uuid not null,
  invitation_id uuid not null,
  organization_id uuid not null,
  primary key (client_id, invitation_id),
  foreign key (organization_id, client_id) references core.clients (organization_id, client_id),
  foreign key (organization_id, invitation_id) references core.invitations (organization_id, invitation_id) on delete cascade
);
create index invitation_clients_invitation on core.invitation_clients (invitation_id);
comment on table core.invitation_clients is 'The clients a listed-scope invitation covers. organization_id makes both foreign keys point into the same organization.';

alter table core.invitations enable row level security, force row level security;
create policy tenant on core.invitations to app_rw
  using (organization_id = any ((select core.current_organization_ids())::uuid[]));

alter table core.invitation_clients enable row level security, force row level security;
create policy tenant on core.invitation_clients to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Whoever opens an invitation link isn't a member yet, so no tenant context
-- can exist: this finds the invitation a token hash names and returns its ids
-- only. The server then reads and accepts it inside exactly that scope
-- (inTenant), as it does when an organization is created.
create function core.invitation_by_token(p_token_hash bytea)
  returns table (organization_id uuid, invitation_id uuid, client_ids uuid[])
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select i.organization_id, i.invitation_id,
           array(select c.client_id from core.invitation_clients c
                  where c.organization_id = i.organization_id and c.invitation_id = i.invitation_id
                  order by c.client_id)
      from core.invitations i
     where i.token_hash = p_token_hash
  $$;
revoke all on function core.invitation_by_token(bytea) from public;
grant execute on function core.invitation_by_token(bytea) to app_rw;

-- A client's monthly AI cap -------------------------------------------------

alter table core.clients add column monthly_cap_usd numeric(14, 6) check (monthly_cap_usd >= 0);
comment on column core.clients.monthly_cap_usd is 'The client''s monthly LLM spending cap, set by an owner or admin; null: CLIENT_MONTHLY_BUDGET_USD. Each month''s core.client_budgets row starts with it.';

-- Markets -------------------------------------------------------------------

create table core.site_markets (
  client_id uuid not null,
  site_id uuid not null,
  country char(2) not null check (country ~ '^[A-Z]{2}$'),
  language text not null check (language ~ '^[a-z]{2,3}$'),
  position smallint not null check (position >= 0),
  created_at timestamptz not null default now(),
  primary key (client_id, site_id, country, language),
  unique (client_id, site_id, position),
  foreign key (client_id, site_id) references core.sites (client_id, site_id) on update cascade on delete cascade
);
comment on table core.site_markets is 'Countries (ISO 3166-1 alpha-2) and languages (ISO 639) a site serves; the first is the default market for its prompts.';

alter table core.site_markets enable row level security, force row level security;
create policy tenant on core.site_markets to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Page groups -----------------------------------------------------------------

create table core.page_groups (
  client_id uuid not null,
  site_id uuid not null,
  page_group_id uuid primary key default uuidv7(),
  name text not null check (char_length(name) between 1 and 100),
  created_by uuid references auth."user" (id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (client_id, page_group_id),
  unique (client_id, site_id, page_group_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id) on update cascade
);
create unique index page_groups_live_name on core.page_groups (client_id, site_id, lower(name)) where archived_at is null;
comment on table core.page_groups is 'A named set of a site''s pages, defined by path rules (filters and decisions use them). Archived, not deleted, once made.';

create table core.page_group_rules (
  client_id uuid not null,
  site_id uuid not null,
  page_group_id uuid not null,
  kind text not null check (kind in ('prefix')),
  value text not null check (value like '/%' and octet_length(value) <= 2048),
  primary key (client_id, page_group_id, kind, value),
  foreign key (client_id, site_id, page_group_id) references core.page_groups (client_id, site_id, page_group_id)
    on update cascade on delete cascade
);
comment on table core.page_group_rules is 'The rules of a page group: a page belongs when its path starts with a prefix (url_norm form, so /blog matches /blog and /blog/…).';

alter table core.page_groups enable row level security, force row level security;
create policy tenant on core.page_groups to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

alter table core.page_group_rules enable row level security, force row level security;
create policy tenant on core.page_group_rules to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Moving a site to another client -----------------------------------------------
--
-- Every row of a site carries its client_id, so moving a site with data is a
-- rebuild (03 §2: a background job, later). A site with no data yet (only its
-- settings: hosts, brand profile, markets, page groups) moves with one update
-- of core.sites.client_id: its settings follow it through ON UPDATE CASCADE,
-- and every table of collected data keeps its NO ACTION key, so a site with
-- any data refuses the move. The server checks for data first and says so.

alter table core.site_hosts drop constraint site_hosts_client_id_site_id_fkey,
  add constraint site_hosts_client_id_site_id_fkey foreign key (client_id, site_id)
    references core.sites (client_id, site_id) on update cascade on delete cascade;

alter table core.analysis_profiles drop constraint analysis_profiles_client_id_site_id_fkey,
  add constraint analysis_profiles_client_id_site_id_fkey foreign key (client_id, site_id)
    references core.sites (client_id, site_id) on update cascade;
