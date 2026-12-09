-- saved views
--
-- The Explorer's saved views (W5-F; uiux 05 §2.2, 03 §6.3; contract-for-ui
-- §4 "Saved View"): a named Explorer query a person keeps for themselves or
-- shares with everyone who can see the site. The view is stored as the
-- Explorer's query string (metric and dimension ids, never labels) with a
-- version, so it keeps working when wording changes and can be migrated when
-- the format does.
--
--   core.saved_views   one row per view: its site, owner, name, whether it is
--                      shared, and the state it restores

create table core.saved_views (
  client_id uuid not null,
  site_id uuid not null,
  view_id uuid not null default uuidv7(),
  owner_user_id uuid not null references auth."user" (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  shared boolean not null default false,
  state_version int not null default 1 check (state_version >= 1),
  state text not null check (char_length(state) <= 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (client_id, view_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id) on update cascade on delete cascade,
  check (updated_at >= created_at)
);
create index saved_views_site on core.saved_views (client_id, site_id, updated_at desc);
comment on table core.saved_views is 'Explorer views people saved: private to their owner, or shared with everyone who can see the site.';
comment on column core.saved_views.state is 'The Explorer''s query string (metrics, breakdowns, filters, range, grain), in format state_version.';
comment on column core.saved_views.shared is 'Shared with everyone who can see the site (the organization''s staff on its client, and the client''s own users).';

alter table core.saved_views enable row level security, force row level security;
create policy tenant on core.saved_views to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
