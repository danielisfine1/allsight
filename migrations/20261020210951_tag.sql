-- tag
--
-- AllSight's JavaScript tag (D5 beta, W5-H; docs/planning/design/tag-event-v1.md):
-- one <script> line on a client's site records people arriving from AI
-- assistants, their page views and the key events the site marks. The tag
-- stores nothing on the device; the collector hashes each visitor with a
-- daily salt kept only in its memory, queues only AI-referred sessions'
-- events (everyone else becomes counts) and stores no IP and no user agent.
-- It can't see crawlers: they don't run JavaScript.
--
--   core.tag_installs     one per site: its public tag id, mode (cookieless or
--                         consent), the last hit and the last verification test
--   core.tag_lookup()     the collector's lookup of a tag id, before it knows the tenant
--   ops.live_tag_sites()  sites with an enabled tag (the hourly close of the day)
--   raw.tag_events        every queued event as received, by receive time
--   facts.tag_sessions    AI-referred visits rebuilt from raw (tag_sessions@1)
--   rollup.tag_page_day   sessions per day × landing page × platform × device
--   rollup.tag_event_day  key events per day × platform × name
--   ops.tag_counters      every hit the collector saw, as counts per hour

-- Installs ------------------------------------------------------------------

create table core.tag_installs (
  client_id uuid not null,
  site_id uuid not null,
  tag_id text not null check (tag_id ~ '^as_tag_[0-9A-Za-z]{16}$'),
  mode text not null default 'cookieless' check (mode in ('cookieless', 'consent')),
  created_by uuid references auth."user" (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  disabled_at timestamptz,
  last_hit_at timestamptz,
  last_hit_host text check (char_length(last_hit_host) <= 253),
  last_hit_path text check (char_length(last_hit_path) <= 300),
  last_ai_at timestamptz,
  tag_version text check (char_length(tag_version) <= 40),
  last_test_at timestamptz,
  last_test_code text check (last_test_code ~ '^[0-9A-Za-z]{6,32}$'),
  last_test_host text check (char_length(last_test_host) <= 253),
  last_test_path text check (char_length(last_test_path) <= 300),
  last_test_consent text check (last_test_consent in ('none', 'granted', 'pending', 'denied')),
  rejected_hosts jsonb not null default '[]' check (jsonb_typeof(rejected_hosts) = 'array'),
  primary key (client_id, site_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
create unique index tag_installs_tag_id on core.tag_installs (tag_id);
comment on table core.tag_installs is 'A site''s tracking tag (beta): its public tag id (in the snippet, works only on the site''s hosts), its mode, and what the collector last saw.';
comment on column core.tag_installs.tag_id is 'as_tag_ and 16 base62 characters. Public by design, like an analytics write key (05 §3): the site''s hostnames are what bind it.';
comment on column core.tag_installs.mode is 'cookieless: sends at once, stores nothing on the device. consent: sends only after the site''s consent manager grants it; events without consent are dropped.';
comment on column core.tag_installs.last_hit_at is 'The last page view the collector counted for the site, AI-referred or not (updated at most once a minute).';
comment on column core.tag_installs.last_hit_path is 'The path (no query) of that page view: "First hit from /pricing".';
comment on column core.tag_installs.last_ai_at is 'The last event of an AI-referred session.';
comment on column core.tag_installs.rejected_hosts is 'The last hostnames hits came from that aren''t the site''s: [{host, count, lastSeenAt}], at most 5.';

alter table core.tag_installs enable row level security, force row level security;
create policy tenant on core.tag_installs to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The collector finds a tag before it knows the tenant: exactly the one row
-- a tag id names, with the hosts it may send from, and nothing else.
create function core.tag_lookup(p_tag_id text)
  returns table (client_id uuid, site_id uuid, mode text, disabled boolean, hosts text[])
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select t.client_id, t.site_id, t.mode, t.disabled_at is not null,
           coalesce((select pg_catalog.array_agg(h.host order by h.host) from core.site_hosts h
                      where h.client_id = t.client_id and h.site_id = t.site_id and h.archived_at is null), '{}')
      from core.tag_installs t
      join core.sites s on s.client_id = t.client_id and s.site_id = t.site_id
     where t.tag_id = p_tag_id and s.archived_at is null
  $$;
comment on function core.tag_lookup(text) is 'The collector''s lookup of a public tag id: ids, mode, whether it is disabled, and the site''s live hostnames. Archived sites'' tags are not found.';
revoke all on function core.tag_lookup(text) from public;
grant execute on function core.tag_lookup(text) to app_rw;

create function ops.live_tag_sites()
  returns table (client_id uuid, site_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select t.client_id, t.site_id
      from core.tag_installs t
      join core.sites s on s.client_id = t.client_id and s.site_id = t.site_id
     where s.archived_at is null
     order by 1, 2
  $$;
comment on function ops.live_tag_sites() is 'Sites with a tracking tag (disabled ones too: their days close as paused): ids only.';
revoke all on function ops.live_tag_sites() from public;
grant execute on function ops.live_tag_sites() to app_rw;

-- Raw events ----------------------------------------------------------------
--
-- Only what the collector queued: verification tests, and the page views and
-- key events of AI-referred sessions. No IP, no user agent, no visitor hash.
-- Partitioned by receive time (the server's clock: a browser's clock can't
-- land rows in arbitrary months, 04 §8). A retried beacon is a second row; the
-- deriver folds repeated ids (04 §11.4).

create table raw.tag_events (
  client_id uuid not null,
  site_id uuid not null,
  received_at timestamptz not null,
  event_id uuid not null,
  type text not null check (type in ('pageview', 'event', 'test')),
  session_id uuid,
  event_time timestamptz not null,
  clock_suspect boolean not null default false,
  entry boolean not null default false,
  platform_id text references ref.platforms,
  host text not null check (char_length(host) <= 253),
  path text not null check (char_length(path) <= 1024),
  referrer_origin text check (char_length(referrer_origin) <= 300),
  utm_source text check (char_length(utm_source) <= 100),
  event_name text check (event_name ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$'),
  test_code text check (test_code ~ '^[0-9A-Za-z]{6,32}$'),
  device text check (device in ('desktop', 'mobile', 'tablet')),
  mode text not null check (mode in ('cookieless', 'consent')),
  consent text not null check (consent in ('none', 'granted', 'pending', 'denied')),
  tag_version text not null check (char_length(tag_version) <= 40),
  primary key (client_id, site_id, received_at, event_id),
  check ((type = 'test') = (session_id is null)),
  check ((type = 'event') = (event_name is not null)),
  check ((type = 'test') = (test_code is not null)),
  check (platform_id is null or entry)
) partition by range (received_at);
create index tag_events_session on raw.tag_events (client_id, site_id, session_id, received_at) where session_id is not null;
create index tag_events_tests on raw.tag_events (client_id, site_id, received_at desc) where type = 'test';
comment on table raw.tag_events is 'Events the tracking tag sent and the collector queued (tag event v1): tests, and AI-referred sessions'' page views and key events, as received: measured, from a public endpoint (spoofable, 05 §3). Append-only.';
comment on column raw.tag_events.session_id is 'Random, made by the collector when an AI assistant referred the visitor; the visitor''s later events in the visit share it. Null for tests.';
comment on column raw.tag_events.event_time is 'at + (received_at − sent): the browser''s time corrected by its clock offset; received_at when that offset was over 24 hours (clock_suspect).';
comment on column raw.tag_events.entry is 'A page view that arrived from outside the site (an external referrer, or none): a landing.';
comment on column raw.tag_events.platform_id is 'The AI platform the collector attributed the landing to, by referrer or utm_source (referrers.ts at the time).';
comment on column raw.tag_events.referrer_origin is 'The referrer''s origin only (the tag never sends its path).';
revoke update, delete on raw.tag_events from app_rw;

alter table raw.tag_events enable row level security, force row level security;
create policy tenant on raw.tag_events to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table raw.tag_events_default partition of raw.tag_events default;
alter table raw.tag_events_default enable row level security, force row level security;
create policy tenant on raw.tag_events_default to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
revoke all on raw.tag_events_default from app_rw;

insert into ops.partitioned_tables (schema_name, table_name) values ('raw', 'tag_events');
select ops.ensure_partitions(date '2026-08-01', date '2027-03-31');

-- Facts -----------------------------------------------------------------------
--
-- One row per AI-referred visit, rebuilt from its raw events whenever one of
-- them arrives (tag_sessions@1). Not partitioned: AI-referred sessions only,
-- a few hundred a day on a busy site (04 §8 planned months; this table stays
-- small until the tag sees all traffic).

create table facts.tag_sessions (
  client_id uuid not null,
  site_id uuid not null,
  session_id uuid not null,
  day date not null,
  started_at timestamptz not null,
  last_at timestamptz not null,
  landing_page_id bigint not null,
  platform_id text not null references ref.platforms,
  device text check (device in ('desktop', 'mobile', 'tablet')),
  pageviews int not null check (pageviews >= 1),
  key_events jsonb not null default '{}' check (jsonb_typeof(key_events) = 'object'),
  clock_suspect boolean not null default false,
  deriver_version text not null,
  primary key (client_id, site_id, session_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, site_id, landing_page_id) references core.pages (client_id, site_id, page_id),
  check (last_at >= started_at)
);
create index tag_sessions_day on facts.tag_sessions (client_id, site_id, day);
comment on table facts.tag_sessions is 'AI-referred visits measured by the tracking tag: landing page (url_norm), the AI platform that sent the visitor, device class, page views and key events by name. Derived from raw.tag_events by tag_sessions@1.';
comment on column facts.tag_sessions.day is 'The day the visit started, in the site''s timezone.';
comment on column facts.tag_sessions.key_events is 'Key events the site marked during the visit: {name: count}.';

alter table facts.tag_sessions enable row level security, force row level security;
create policy tenant on facts.tag_sessions to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Rollups ---------------------------------------------------------------------

create table rollup.tag_page_day (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  page_id bigint not null,
  platform_id text not null references ref.platforms,
  device text not null check (device in ('desktop', 'mobile', 'tablet', 'unknown')),
  sessions int not null check (sessions >= 0),
  pageviews int not null check (pageviews >= 0),
  key_events int not null check (key_events >= 0),
  converted_sessions int not null check (converted_sessions >= 0 and converted_sessions <= sessions),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, page_id, platform_id, device),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id)
);
comment on table rollup.tag_page_day is 'Tracking tag (measured): AI-referred visits per site-local day, landing page, AI platform and device, with their page views and key events. Recomputed whole per day from facts.tag_sessions.';
comment on column rollup.tag_page_day.converted_sessions is 'Visits with at least one key event.';

alter table rollup.tag_page_day enable row level security, force row level security;
create policy tenant on rollup.tag_page_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table rollup.tag_event_day (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  platform_id text not null references ref.platforms,
  event_name text not null,
  events int not null check (events >= 0),
  sessions int not null check (sessions >= 0),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, platform_id, event_name),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table rollup.tag_event_day is 'Tracking tag (measured): key events in AI-referred visits per site-local day (of the visit''s start), platform and event name.';

alter table rollup.tag_event_day enable row level security, force row level security;
create policy tenant on rollup.tag_event_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Counters (03 §8) ------------------------------------------------------------

create table ops.tag_counters (
  client_id uuid not null,
  site_id uuid not null,
  hour timestamptz not null check (date_trunc('hour', hour) = hour),
  views int not null default 0 check (views >= 0),
  landings int not null default 0 check (landings >= 0),
  ai_events int not null default 0 check (ai_events >= 0),
  tests int not null default 0 check (tests >= 0),
  bots int not null default 0 check (bots >= 0),
  other_host int not null default 0 check (other_host >= 0),
  no_consent int not null default 0 check (no_consent >= 0),
  late int not null default 0 check (late >= 0),
  limited int not null default 0 check (limited >= 0),
  primary key (client_id, site_id, hour),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table ops.tag_counters is 'Every hit the tag sent per site and UTC hour of arrival, as counts only: page views (AI-referred or not), landings (from outside the site), events queued for AI-referred visits, tests, and drops: bots, other hostnames, no consent, late, over the per-visitor limit.';

alter table ops.tag_counters enable row level security, force row level security;
create policy tenant on ops.tag_counters to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
