-- ingest
--
-- The public collector (D16 condition 1, D20, D23): client sites send their
-- AI crawler and AI-referred requests as ingest events v1
-- (docs/planning/design/ingest-event-v1.md), authenticated by a per-site
-- ingest key. The collector only validates and queues; the worker stores
-- each event as received (raw), derives typed rows (facts) and marks the
-- days it touched dirty for the rollups, source 'logs' (measured).
--
--   core.ingest_keys        per-site write-only keys, stored as a hash
--   vault.ingest_key_secrets the key itself, encrypted: AllSight calls the BD
--                           widget's status and test actions with it
--   raw.ingest_events       every accepted event, as received (human IPs
--                           already truncated by the collector), by event time
--   facts.log_requests      AI crawler and AI-referral requests from the
--                           collector and from the cPanel archive (next
--                           migration), classified and verified
--   ops.ingest_counters     accepted / duplicate / dropped events per site and hour

-- Keys --------------------------------------------------------------------

create table core.ingest_keys (
  client_id uuid not null,
  site_id uuid not null,
  key_id uuid primary key default uuidv7(),
  prefix text not null check (prefix ~ '^[0-9A-Za-z]{8}$'),
  key_hash bytea not null check (octet_length(key_hash) = 32),
  last4 text not null check (last4 ~ '^[0-9A-Za-z]{4}$'),
  label text check (char_length(label) between 1 and 100),
  created_by uuid references auth."user" (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  last_collector text check (char_length(last_collector) <= 100),
  last_collector_version text check (char_length(last_collector_version) <= 50),
  last_collector_platform text check (char_length(last_collector_platform) <= 200),
  last_test_at timestamptz,
  last_test_event_id text,
  revoked_at timestamptz,
  revoked_by uuid references auth."user" (id) on delete set null,
  unique (client_id, key_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  check ((revoked_at is null) or (revoked_at >= created_at))
);
create unique index ingest_keys_prefix on core.ingest_keys (prefix);
create index ingest_keys_site on core.ingest_keys (client_id, site_id);
comment on table core.ingest_keys is 'Write-only keys a site''s collector (BD widget, @allsight/next) sends events with: as_live_<prefix><24 more base62 characters>. Only the SHA-256 is kept here.';
comment on column core.ingest_keys.prefix is 'The first 8 characters after as_live_: how the collector finds the key before comparing hashes in constant time. Not secret on its own.';
comment on column core.ingest_keys.key_hash is 'SHA-256 of the whole key string.';
comment on column core.ingest_keys.last4 is 'The key''s last four characters, to tell keys apart in the UI.';
comment on column core.ingest_keys.last_used_at is 'When an event batch sent with this key was last processed (updated at most once a minute).';
comment on column core.ingest_keys.last_collector is 'The collector.name of the last batch: bd-widget, allsight-next, …';
comment on column core.ingest_keys.last_test_at is 'When the last kind = test event arrived ("Verify installation").';
comment on column core.ingest_keys.revoked_at is 'Null while the key works. The collector refuses a revoked key within a minute (its cache).';

alter table core.ingest_keys enable row level security, force row level security;
create policy tenant on core.ingest_keys to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The collector finds a key before it knows the tenant: this returns exactly
-- the one row a prefix names, and nothing else.
create function core.ingest_key_lookup(p_prefix text)
  returns table (client_id uuid, site_id uuid, key_id uuid, key_hash bytea, revoked boolean)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select k.client_id, k.site_id, k.key_id, k.key_hash, k.revoked_at is not null
      from core.ingest_keys k
      join core.sites s on s.client_id = k.client_id and s.site_id = k.site_id
     where k.prefix = p_prefix and s.archived_at is null
  $$;
comment on function core.ingest_key_lookup(text) is 'The collector''s key lookup by prefix: ids, the hash to compare and whether it is revoked. Archived sites'' keys are not found.';
revoke all on function core.ingest_key_lookup(text) from public;
grant execute on function core.ingest_key_lookup(text) to app_rw;

-- The daily close of the day looks for sites with a live key across tenants.
create function ops.live_ingest_sites()
  returns table (client_id uuid, site_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select distinct k.client_id, k.site_id
      from core.ingest_keys k
      join core.sites s on s.client_id = k.client_id and s.site_id = k.site_id
     where k.revoked_at is null and s.archived_at is null
     order by 1, 2
  $$;
comment on function ops.live_ingest_sites() is 'Sites with at least one unrevoked ingest key: ids only.';
revoke all on function ops.live_ingest_sites() from public;
grant execute on function ops.live_ingest_sites() to app_rw;

create table vault.ingest_key_secrets (
  client_id uuid not null,
  key_id uuid not null,
  kek_version int not null check (kek_version >= 1),
  wrapped_dek bytea not null check (octet_length(wrapped_dek) = 60),
  ciphertext bytea not null check (octet_length(ciphertext) between 29 and 4096),
  created_at timestamptz not null default now(),
  primary key (client_id, key_id),
  foreign key (client_id, key_id) references core.ingest_keys (client_id, key_id) on delete cascade
);
comment on table vault.ingest_key_secrets is 'An ingest key, encrypted like connection secrets (server/src/vault.ts; AAD client_id ‖ key_id ‖ ingest_key ‖ kek_version), so AllSight can call the BD widget''s status action. Deleted when the key is revoked.';

revoke all on vault.ingest_key_secrets from app_rw;
grant select, insert, update, delete on vault.ingest_key_secrets to secrets_rw;
alter table vault.ingest_key_secrets enable row level security, force row level security;
create policy tenant on vault.ingest_key_secrets to secrets_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Raw events ----------------------------------------------------------------
--
-- Partitioned by event time: the collector only accepts events from the last
-- 7 days (and 10 minutes ahead), so a client's clock can't land rows in
-- arbitrary months. A retransmitted event (same site, id and time) is one
-- row; the deriver also folds repeated ids (04 §11.4).

create table raw.ingest_events (
  client_id uuid not null,
  site_id uuid not null,
  ts timestamptz not null,
  event_id text not null check (event_id ~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9A-HJKMNP-TV-Z]{26})$'),
  key_id uuid not null,
  received_at timestamptz not null,
  kind text not null check (kind in ('crawler', 'ai_referral', 'test')),
  collector text not null check (char_length(collector) <= 100),
  collector_version text not null check (char_length(collector_version) <= 50),
  collector_platform text check (char_length(collector_platform) <= 200),
  method text not null check (method ~ '^[A-Z]{1,16}$'),
  scheme text not null check (scheme in ('http', 'https')),
  host text not null check (char_length(host) <= 253),
  path text not null check (char_length(path) <= 4096),
  query text check (char_length(query) <= 4096),
  status int check (status between 100 and 599),
  duration_ms int check (duration_ms >= 0),
  bytes bigint check (bytes >= 0),
  ip inet,
  ua text not null check (char_length(ua) <= 1024),
  referer text check (char_length(referer) <= 2048),
  headers jsonb,
  cache text check (cache in ('hit', 'miss', 'bypass')),
  match text check (char_length(match) <= 200),
  primary key (client_id, site_id, ts, event_id),
  foreign key (client_id, key_id) references core.ingest_keys (client_id, key_id)
) partition by range (ts);
create index ingest_events_tests on raw.ingest_events (client_id, site_id, received_at desc) where kind = 'test';
comment on table raw.ingest_events is 'Every event a collector sent and AllSight accepted (ingest event v1), as received: measured. Append-only. Human (ai_referral) IPs are truncated and their query and referrer trimmed before anything is stored; cookies and bodies never arrive.';
comment on column raw.ingest_events.ts is 'When the request reached the site (event time, the collector''s clock).';
comment on column raw.ingest_events.received_at is 'When the collector accepted the batch (server clock).';
comment on column raw.ingest_events.ip is 'crawler: the IP the site saw, kept for verification. ai_referral: truncated to /24 (IPv6 /48) on arrival, or null.';
comment on column raw.ingest_events.headers is 'The contract''s header allowlist only (Web Bot Auth signature headers among them, kept for later verification).';
revoke update, delete on raw.ingest_events from app_rw;

alter table raw.ingest_events enable row level security, force row level security;
create policy tenant on raw.ingest_events to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table raw.ingest_events_default partition of raw.ingest_events default;
alter table raw.ingest_events_default enable row level security, force row level security;
create policy tenant on raw.ingest_events_default to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
revoke all on raw.ingest_events_default from app_rw;

-- Facts -----------------------------------------------------------------------
--
-- One row per AI request, from either origin: the collector (one per event
-- id) or the site's cPanel archive (one per kept log line). Crawler rows
-- carry the registry crawler and its verification; the full IP only when
-- verified (05 §4.3), else /24 or /48. AI-referral rows (people) carry the
-- referring platform and no IP at all.

create table facts.log_requests (
  client_id uuid not null,
  site_id uuid not null,
  origin text not null check (origin in ('collector', 'archive')),
  ts timestamptz not null,
  request_key text not null check (char_length(request_key) <= 64),
  kind text not null check (kind in ('crawler', 'ai_referral')),
  page_id bigint not null,
  crawler_id text references ref.crawlers,
  verification text check (verification in ('verified', 'unverified', 'failed')),
  verification_method text check (verification_method in ('ip_ranges', 'reverse_dns')),
  signed boolean not null default false,
  referrer_platform text references ref.platforms,
  method text not null,
  status int check (status between 100 and 599),
  bytes bigint check (bytes >= 0),
  duration_ms int check (duration_ms >= 0),
  cache text check (cache in ('hit', 'miss', 'bypass')),
  ip inet,
  user_agent text not null,
  collector text,
  key_id uuid,
  pull_id bigint,
  deriver_version text not null,
  primary key (client_id, site_id, origin, ts, request_key),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id),
  check ((kind = 'crawler') = (crawler_id is not null and verification is not null)),
  check ((kind = 'ai_referral') = (referrer_platform is not null)),
  check (kind = 'crawler' or ip is null),
  check ((origin = 'collector') = (key_id is not null and pull_id is null))
) partition by range (ts);
create index log_requests_site_ts on facts.log_requests (client_id, site_id, ts);
comment on table facts.log_requests is 'AI crawler and AI-referral requests from server-side logs (collector events and cPanel archive lines), classified and verified by log_requests@1. Replaced per window by its deriver; rollups read the archive for days it covers whole and the collector otherwise (contract C13).';
comment on column facts.log_requests.request_key is 'collector: the event id. archive: the first 16 bytes of the SHA-256 of the kept line, hex, then :n for the nth identical line of the file.';
comment on column facts.log_requests.signed is 'The request carried Web Bot Auth headers (signature-input). Not yet checked.';
comment on column facts.log_requests.status is 'Final status; null when the collector can''t know it (@allsight/next runs before rendering).';
comment on column facts.log_requests.ip is 'Crawlers only: the full IP when verified (company infrastructure), else truncated to /24 or /48.';
comment on column facts.log_requests.pull_id is 'archive: the raw.archive_pulls record the line came from.';

alter table facts.log_requests enable row level security, force row level security;
create policy tenant on facts.log_requests to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table facts.log_requests_default partition of facts.log_requests default;
alter table facts.log_requests_default enable row level security, force row level security;
create policy tenant on facts.log_requests_default to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
revoke all on facts.log_requests_default from app_rw;

insert into ops.partitioned_tables (schema_name, table_name) values ('raw', 'ingest_events'), ('facts', 'log_requests');
select ops.ensure_partitions(date '2026-08-01', date '2027-03-31');

-- Counters (03 §8) ------------------------------------------------------------

create table ops.ingest_counters (
  client_id uuid not null,
  site_id uuid not null,
  hour timestamptz not null check (date_trunc('hour', hour) = hour),
  accepted int not null default 0 check (accepted >= 0),
  duplicates int not null default 0 check (duplicates >= 0),
  tests int not null default 0 check (tests >= 0),
  off_site int not null default 0 check (off_site >= 0),
  not_ai int not null default 0 check (not_ai >= 0),
  out_of_range int not null default 0 check (out_of_range >= 0),
  primary key (client_id, site_id, hour),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table ops.ingest_counters is 'What happened to collector events per site and UTC hour of arrival: accepted (stored), duplicates folded, test events, and events dropped because their host isn''t the site''s, no AI crawler or referrer matched, or their time was out of range.';

alter table ops.ingest_counters enable row level security, force row level security;
create policy tenant on ops.ingest_counters to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Reference ---------------------------------------------------------------------
--
-- The logs source is every request log AllSight classifies itself (the
-- collector, cPanel archives, later Logpush), not only Cloudflare's.

update ref.sources set label = 'Server logs' where source_id = 'logs';
