-- traffic ga4
--
-- W5-D: the Traffic section and the GA4 connector (D5, D20; backend 01 §4,
-- 03 §3.3, 04 §5, 05 §1.2; uiux 04 C13, 05 §4.3; contract C5, C13).
--
--   core.connections           gains source 'ga4' and credential kind google_oauth
--   core.google_grants         one Google account's consent per client: the
--                              refresh token is minted once per (Google
--                              account, client) and shared by every property
--                              that account connects (05 §1.2: Google's
--                              100-tokens-per-account cap)
--   vault.google_grant_secrets the refresh token, encrypted (secrets_rw only)
--   vault.oauth_states         an OAuth round trip in flight: the state's hash
--                              and the PKCE verifier, encrypted, 10 minutes
--   core.ga4_connections       the property a GA4 connection reads, its
--                              timezone and the quota it last reported
--   core.site_primary_sources  the source a site's numbers come from per
--                              metric family, when a user picked one (C5)
--   facts.ga4_rows             typed rows from the Data API's stored answers:
--                              AI-referred sessions per date × landing page ×
--                              source / medium / channel, all sessions per
--                              date, key events per AI source × event name
--   rollup.referral_page_day   AI-referred visits per site × day × landing page
--                              × platform × source: logs (landings, measured),
--                              ga4 (sessions, reported), later tag
--   rollup.traffic_total_day   every visit per day and source: the share's
--                              denominator (GA4)
--   rollup.referral_event_day  key events in AI-referred sessions per event name
--
-- Days: logs (and the tag) in the site's timezone; GA4 in the property's,
-- as GA4 reports them (03 §4; sources[].tz says which). None of these
-- tables is partitioned: AI-referred rows are few per site and day.

alter table core.connections drop constraint connections_source_check;
alter table core.connections add constraint connections_source_check check (source in ('cloudflare', 'logs', 'ga4'));
alter table core.connections drop constraint connections_credential_kind_check;
alter table core.connections add constraint connections_credential_kind_check check (credential_kind in ('api_token', 'ftp_password', 'google_oauth'));
alter table core.connections drop constraint connections_external_id_check;
alter table core.connections add constraint connections_external_id_check check (
  case source
    when 'cloudflare' then external_id ~ '^[0-9a-f]{32}$'
    when 'ga4' then external_id ~ '^properties/[0-9]{1,20}$'
    else char_length(external_id) <= 400
  end
);
comment on column core.connections.external_id is 'The account picked: a Cloudflare zone id; for a cPanel archive, ftp://user@host:port/directory; for GA4, properties/<id>. Null while the user hasn''t picked one (status connecting).';
comment on column core.connections.credential_kind is 'api_token: a client-created token, pasted (D19 fallback for S1). ftp_password: an FTP account''s password (cPanel archive). google_oauth: a Google account''s consent (core.google_grants), its refresh token in the vault.';

-- Google consent -------------------------------------------------------------

create table core.google_grants (
  client_id uuid not null references core.clients,
  grant_id uuid primary key default uuidv7(),
  google_sub text not null check (google_sub ~ '^[0-9A-Za-z_-]{1,255}$'),
  email text check (char_length(email) <= 320),
  scopes text[] not null,
  status text not null check (status in ('healthy', 'reauth_required', 'insufficient_scope', 'revoked')),
  status_note text check (char_length(status_note) <= 500),
  created_by uuid references auth."user" (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  refreshed_at timestamptz,
  revoked_at timestamptz,
  unique (client_id, grant_id),
  check ((status = 'revoked') = (revoked_at is not null))
);
-- 05 §1.2: one refresh token per (Google account, client), reused for every property it connects.
create unique index google_grants_live on core.google_grants (client_id, google_sub) where revoked_at is null;
comment on table core.google_grants is 'A Google account''s consent to AllSight (analytics.readonly), one per account and client: every GA4 property that account connects for the client shares it. The refresh token is in vault.google_grant_secrets.';
comment on column core.google_grants.google_sub is 'The Google account''s stable id (the ID token''s sub).';
comment on column core.google_grants.email is 'The Google account''s email, to tell accounts apart in the UI.';
comment on column core.google_grants.scopes is 'The scopes Google says were granted (granular consent can leave some out).';
comment on column core.google_grants.status is 'reauth_required: Google answered invalid_grant (revoked, expired after 6 months unused, or a password change); every connection using it stops until someone connects again.';
comment on column core.google_grants.refreshed_at is 'When an access token was last minted from it: tokens unused for 6 months expire, so the sync uses each one at least daily.';

alter table core.google_grants enable row level security, force row level security;
create policy tenant on core.google_grants to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table vault.google_grant_secrets (
  client_id uuid not null,
  grant_id uuid not null,
  kek_version int not null check (kek_version >= 1),
  wrapped_dek bytea not null check (octet_length(wrapped_dek) = 60),
  ciphertext bytea not null check (octet_length(ciphertext) between 29 and 8192),
  created_at timestamptz not null default now(),
  primary key (client_id, grant_id),
  foreign key (client_id, grant_id) references core.google_grants (client_id, grant_id) on delete cascade
);
comment on table vault.google_grant_secrets is 'A Google grant''s refresh token, encrypted like connection secrets (server/src/vault.ts; AAD client_id ‖ grant_id ‖ google ‖ kek_version). Deleted when the grant is revoked.';

revoke all on vault.google_grant_secrets from app_rw;
grant select, insert, update, delete on vault.google_grant_secrets to secrets_rw;
alter table vault.google_grant_secrets enable row level security, force row level security;
create policy tenant on vault.google_grant_secrets to secrets_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table vault.oauth_states (
  client_id uuid not null,
  state_hash bytea primary key check (octet_length(state_hash) = 32),
  site_id uuid not null,
  user_id uuid not null references auth."user" (id) on delete cascade,
  provider text not null check (provider in ('google')),
  kek_version int not null check (kek_version >= 1),
  wrapped_dek bytea not null check (octet_length(wrapped_dek) = 60),
  ciphertext bytea not null check (octet_length(ciphertext) between 29 and 4096),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  foreign key (client_id, site_id) references core.sites (client_id, site_id) on delete cascade,
  check (expires_at > created_at)
);
create index oauth_states_site on vault.oauth_states (client_id, site_id, created_at desc);
comment on table vault.oauth_states is 'An OAuth round trip in flight: the SHA-256 of its state parameter, who started it for which site, and its PKCE verifier, encrypted (AAD client_id ‖ state hash ‖ oauth_state ‖ kek_version). Single use, 10 minutes.';

revoke all on vault.oauth_states from app_rw;
grant select, insert, update, delete on vault.oauth_states to secrets_rw;
alter table vault.oauth_states enable row level security, force row level security;
create policy tenant on vault.oauth_states to secrets_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Disconnecting the last connection a grant serves revokes the token at
-- Google only when no other client holds a grant for the same Google
-- account: revoking ends the account's consent to AllSight as a whole.
-- Yes or no, nothing about whose grant it is.
create function core.google_account_shared(p_sub text, p_grant uuid)
  returns boolean
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select exists (select 1 from core.google_grants g
                    where g.google_sub = p_sub and g.grant_id <> p_grant and g.revoked_at is null)
  $$;
comment on function core.google_account_shared(text, uuid) is 'Whether another live grant (any client) uses this Google account: yes or no, nothing about which.';
revoke all on function core.google_account_shared(text, uuid) from public;
grant execute on function core.google_account_shared(text, uuid) to app_rw;

-- GA4 connections ------------------------------------------------------------

create table core.ga4_connections (
  client_id uuid not null,
  connection_id uuid not null,
  grant_id uuid not null,
  property_id text not null check (property_id ~ '^properties/[0-9]{1,20}$'),
  property_name text not null check (char_length(property_name) <= 300),
  account_name text check (char_length(account_name) <= 300),
  time_zone text not null check (char_length(time_zone) <= 100),
  currency text check (char_length(currency) <= 10),
  service_level text check (service_level in ('standard', '360')),
  property_created_at timestamptz,
  ai_channel_seen boolean,
  quota_hour_remaining int,
  quota_day_remaining int,
  quota_checked_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (client_id, connection_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id) on delete cascade,
  foreign key (client_id, grant_id) references core.google_grants (client_id, grant_id)
);
comment on table core.ga4_connections is 'The GA4 property a ga4 connection reads, 1:1 with core.connections, and the Google grant it reads it with.';
comment on column core.ga4_connections.time_zone is 'The property''s reporting timezone: GA4''s dates (and so the rollup''s days) are in it.';
comment on column core.ga4_connections.property_created_at is 'When the property was created: the backfill goes no further back.';
comment on column core.ga4_connections.ai_channel_seen is 'Whether the Data API has returned the "AI Assistant" default channel for this property (spike S11): null before the first pull.';
comment on column core.ga4_connections.quota_hour_remaining is 'tokensPerProjectPerHour.remaining from the last response: the binding limit, shared by every client of AllSight''s Google Cloud project.';

alter table core.ga4_connections enable row level security, force row level security;
create policy tenant on core.ga4_connections to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The primary source per metric family (C5) -------------------------------------

create table core.site_primary_sources (
  client_id uuid not null,
  site_id uuid not null,
  family text not null check (family in ('traffic')),
  source text not null references ref.sources,
  chosen_by uuid references auth."user" (id) on delete set null,
  chosen_at timestamptz not null default now(),
  primary key (client_id, site_id, family),
  foreign key (client_id, site_id) references core.sites (client_id, site_id) on delete cascade
);
comment on table core.site_primary_sources is 'The source a site''s numbers come from for one metric family, when a user picked it (contract C5). Without a row the server picks: the measured source with data first.';

alter table core.site_primary_sources enable row level security, force row level security;
create policy tenant on core.site_primary_sources to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Facts ------------------------------------------------------------------------

create table facts.ga4_rows (
  client_id uuid not null,
  site_id uuid not null,
  connection_id uuid not null,
  report text not null check (report in ('ai_landings', 'totals', 'ai_key_events')),
  day date not null,
  row_key bytea not null check (octet_length(row_key) = 16),
  page_id bigint,
  landing_page text check (char_length(landing_page) <= 4096),
  session_source text check (char_length(session_source) <= 500),
  session_medium text check (char_length(session_medium) <= 500),
  channel text check (char_length(channel) <= 200),
  event_name text check (char_length(event_name) <= 200),
  platform_id text references ref.platforms,
  method text check (method in ('ai_channel', 'referrer')),
  sessions bigint check (sessions >= 0),
  engaged_sessions bigint check (engaged_sessions >= 0),
  key_events numeric check (key_events >= 0),
  thresholded boolean not null,
  sampled boolean not null,
  restated boolean not null default false,
  pull_id bigint not null,
  deriver_version text not null,
  primary key (client_id, connection_id, report, day, row_key),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  foreign key (client_id, pull_id) references raw.connector_pulls (client_id, pull_id),
  check ((report = 'totals') = (method is null))
);
create index ga4_rows_site_day on facts.ga4_rows (client_id, site_id, day);
comment on table facts.ga4_rows is 'Typed rows from GA4 Data API answers (raw.connector_pulls), by ga4_rows@1: reported. Replaced per pulled date range; a value that differs from the previous pull''s is flagged restated (GA4 revises recent days).';
comment on column facts.ga4_rows.report is 'ai_landings: AI-referred sessions per date × landing page × session source / medium / default channel. totals: every session per date. ai_key_events: key events in AI-referred sessions per date × source × event name.';
comment on column facts.ga4_rows.day is 'GA4''s date, in the property''s timezone (core.ga4_connections.time_zone).';
comment on column facts.ga4_rows.row_key is 'First 16 bytes of SHA-256 of the row''s dimension values: its identity within its report and date.';
comment on column facts.ga4_rows.page_id is 'The landing page through url_norm@1 on the site''s primary host; null for "(not set)" or a path url_norm refuses.';
comment on column facts.ga4_rows.platform_id is 'The AI platform the session source names (AllSight''s referrer list); null for an AI Assistant channel row whose source isn''t on it.';
comment on column facts.ga4_rows.method is 'ai_channel: GA4 put the session in its AI Assistant default channel. referrer: only AllSight''s referrer list names the source (history before the channel, ChatGPT''s utm_source).';
comment on column facts.ga4_rows.thresholded is 'The answer said subjectToThresholding.';
comment on column facts.ga4_rows.sampled is 'The answer carried samplingMetadatas, or lost rows to "(other)".';

alter table facts.ga4_rows enable row level security, force row level security;
create policy tenant on facts.ga4_rows to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Rollups ----------------------------------------------------------------------

create table rollup.referral_page_day (
  client_id uuid not null,
  site_id uuid not null,
  source text not null check (source in ('logs', 'ga4', 'tag')),
  day date not null,
  page_id bigint,
  platform_id text,
  visits bigint not null check (visits >= 0),
  ai_channel_visits bigint check (ai_channel_visits >= 0 and ai_channel_visits <= visits),
  engaged bigint check (engaged >= 0),
  key_events numeric check (key_events >= 0),
  thresholded boolean not null default false,
  sampled boolean not null default false,
  restated boolean not null default false,
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  unique nulls not distinct (client_id, site_id, source, day, page_id, platform_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id)
);
create index referral_page_day_page on rollup.referral_page_day (client_id, site_id, page_id, day);
comment on table rollup.referral_page_day is 'AI-referred visits per site × day × landing page × platform × source: the Traffic screen, the Overview''s Referred, the Page profile and the portfolio read this, never facts. Sources are never added up (C5).';
comment on column rollup.referral_page_day.day is 'logs, tag: a day in the site''s timezone. ga4: GA4''s date, in the property''s timezone.';
comment on column rollup.referral_page_day.visits is 'logs: AI-referred landings (requests whose Referer or utm_source names an AI platform). ga4: sessions.';
comment on column rollup.referral_page_day.page_id is 'Null when the landing page is unknown (GA4 "(not set)").';
comment on column rollup.referral_page_day.platform_id is 'Null for GA4 AI Assistant sessions from a source AllSight''s referrer list doesn''t name: in totals, never a platform of their own.';
comment on column rollup.referral_page_day.ai_channel_visits is 'GA4: of these sessions, the ones in its AI Assistant default channel (the rest only AllSight''s referrer list names). Null for logs.';
comment on column rollup.referral_page_day.engaged is 'GA4 engaged sessions; null for logs.';
comment on column rollup.referral_page_day.key_events is 'GA4 key events in these sessions; null for logs.';

alter table rollup.referral_page_day enable row level security, force row level security;
create policy tenant on rollup.referral_page_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table rollup.traffic_total_day (
  client_id uuid not null,
  site_id uuid not null,
  source text not null check (source in ('ga4', 'tag')),
  day date not null,
  sessions bigint not null check (sessions >= 0),
  key_events numeric check (key_events >= 0),
  thresholded boolean not null default false,
  sampled boolean not null default false,
  restated boolean not null default false,
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, source, day),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table rollup.traffic_total_day is 'Every visit per site, day and source, AI-referred or not: the denominator of the AI share, from the same source as its numerator. Logs keep no human visits, so they have none.';

alter table rollup.traffic_total_day enable row level security, force row level security;
create policy tenant on rollup.traffic_total_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table rollup.referral_event_day (
  client_id uuid not null,
  site_id uuid not null,
  source text not null check (source in ('ga4', 'tag')),
  day date not null,
  platform_id text,
  event_name text not null,
  key_events numeric not null check (key_events >= 0),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  unique nulls not distinct (client_id, site_id, source, day, platform_id, event_name),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table rollup.referral_event_day is 'Key events in AI-referred sessions per site × day × platform × event name: which conversions AI visits lead to.';

alter table rollup.referral_event_day enable row level security, force row level security;
create policy tenant on rollup.referral_event_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Reference ----------------------------------------------------------------------
--
-- Server logs count AI-referred landings under the same metric as GA4's
-- sessions, with their own definition (one row per metric × source).

insert into ref.metric_definitions (metric_id, version, source_id, provenance, unit, default_qualifiers, definition, formula) values
  ('ai_referral_sessions', 1, 'logs', 'measured', 'count', array[]::text[], 'AI-referred landings: requests whose Referer or utm_source names an AI platform, from the site''s own server logs. Each is the first page of a visit an AI assistant sent; logs can''t join a visit''s later pages, so these are arrivals, not sessions.', null);

-- Existing data ------------------------------------------------------------------
--
-- AI-referral facts are already stored: mark every day they touch dirty, so
-- the next rollup.window for the site's logs (ingest.close queues one every
-- hour for sites with a live key) builds rollup.referral_page_day for them.

insert into ops.dirty_windows as d (client_id, site_id, source, day)
select distinct f.client_id, f.site_id, 'logs', (f.ts at time zone s.timezone)::date
  from facts.log_requests f
  join core.sites s on s.client_id = f.client_id and s.site_id = f.site_id
 where f.kind = 'ai_referral'
on conflict (client_id, site_id, source, day) do update set generation = d.generation + 1, dirtied_at = now();
