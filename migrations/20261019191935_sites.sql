-- sites
--
-- A monitored website and the hostnames it is served at (04 §5.2, §8;
-- contract-for-ui §4a). Tenant tables: client_id leads every key, and RLS
-- limits them to app.client_ids (see the tenancy migration).
--
-- The primary host is the site_hosts row with is_primary, not a column on
-- sites, so it is stored once and the global uniqueness of hosts (BR7)
-- covers it too.

create table core.sites (
  client_id uuid not null references core.clients,
  site_id uuid primary key default uuidv7(),
  name text not null check (char_length(name) between 1 and 200),
  timezone text not null,
  lowercase_paths boolean not null default false,
  keep_trailing_slash boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (client_id, site_id)
);
comment on table core.sites is 'A monitored website.';
comment on column core.sites.timezone is 'IANA zone that sets the site''s day boundary for every daily number. Checked by the server (Intl). Changing it rebuilds daily rollups (BR14).';
comment on column core.sites.lowercase_paths is 'url_norm: lowercase paths, for case-insensitive servers (IIS).';
comment on column core.sites.keep_trailing_slash is 'url_norm: keep a trailing slash, for sites where /a and /a/ differ.';
comment on column core.sites.archived_at is 'Null while active. Sites with data are archived; hard deletion is a deletion request (04 §15).';

create table core.site_hosts (
  client_id uuid not null,
  site_id uuid not null,
  host text not null check (
    char_length(host) <= 253
    and host ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$'
  ),
  is_primary boolean not null default false,
  merge_into_primary boolean not null default false,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  primary key (client_id, site_id, host),
  foreign key (client_id, site_id) references core.sites (client_id, site_id) on delete cascade,
  check (not (is_primary and merge_into_primary))
);
-- BR7: a host belongs to at most one live site, across all clients.
create unique index site_hosts_live_host on core.site_hosts (host) where archived_at is null;
create unique index site_hosts_one_primary on core.site_hosts (site_id) where is_primary and archived_at is null;
comment on table core.site_hosts is 'The hostnames a site is served at. Every live site has exactly one primary host (the server writes it with the site).';
comment on column core.site_hosts.host is 'Lower case, punycode, no trailing dot, no port (url_norm).';
comment on column core.site_hosts.merge_into_primary is 'true: pages on this host are the primary host''s pages (www and the apex, by default). false: its pages stay distinct (subdomains).';
comment on column core.site_hosts.archived_at is 'Set with the site''s archived_at, which frees the host for another site.';

alter table core.sites enable row level security, force row level security;
create policy tenant on core.sites to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

alter table core.site_hosts enable row level security, force row level security;
create policy tenant on core.site_hosts to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
