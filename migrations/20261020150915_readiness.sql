-- readiness
--
-- AI Readiness and page structure scores (D21; 03 §3.5 site fetches; 04 §5,
-- §13). AllSight's own fetcher (an honest user agent, rate-limited per host,
-- never an AI crawler's name) reads each site's robots.txt, llms.txt,
-- sitemaps and chosen pages once a day. What AI crawlers actually got back
-- comes from the logs, not from this fetcher.
--
--   raw.site_fetches         every request the fetcher made: what it asked,
--                            what came back, the body in object storage.
--                            Append-only.
--   facts.robots_snapshots   each version of a host's robots.txt (a run of
--                            fetches with the same content), first seen to
--                            replaced, derived from the fetches (robots@1)
--   facts.robots_lines       every line of each version, parsed, with its
--                            line number: the rule that decides an access
--   facts.readiness_checks   each readiness check's result per site and
--                            local day (readiness@1): the report's history
--   facts.page_scores        each watched page's structure score per local
--                            day (page_score@1)
--   core.detected_changes    a robots.txt that changed between two fetches,
--                            suggested as a decision (07 §2.3)
--   core.watched_pages       the pages a client picked for structure scores
--   ops.site_fetch_state     each site's fetch job: queued, running, done

-- Fetches -------------------------------------------------------------------

create table raw.site_fetches (
  client_id uuid not null,
  site_id uuid not null,
  fetch_id bigint generated always as identity primary key,
  kind text not null check (kind in ('robots_txt', 'llms_txt', 'sitemap', 'page', 'page_rendered', 'llms_link', 'sitemap_url')),
  url text not null check (octet_length(url) <= 4096),
  host text not null check (char_length(host) <= 253),
  page_id bigint,
  user_agent text not null check (char_length(user_agent) <= 300),
  requested_at timestamptz not null,
  duration_ms int check (duration_ms >= 0),
  status int check (status between 100 and 599),
  error text check (char_length(error) <= 500),
  final_url text check (octet_length(final_url) <= 4096),
  redirects jsonb not null default '[]',
  headers jsonb not null default '{}',
  not_modified boolean not null default false,
  body_key text,
  body_sha256 bytea check (octet_length(body_sha256) = 32),
  body_bytes int check (body_bytes >= 0),
  truncated boolean not null default false,
  fetcher_version text not null,
  recorded_at timestamptz not null default now(),
  unique (client_id, fetch_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id),
  check (status is not null or error is not null),
  check ((body_key is null) = (body_sha256 is null) and (body_key is null) = (body_bytes is null))
);
create index site_fetches_site on raw.site_fetches (client_id, site_id, kind, host, requested_at desc);
create index site_fetches_page on raw.site_fetches (client_id, site_id, page_id, requested_at desc) where page_id is not null;
comment on table raw.site_fetches is 'Every request AllSight''s own fetcher made to a client''s site (robots.txt, llms.txt, sitemaps, pages, and a headless browser''s render of watched pages): measured. Append-only.';
comment on column raw.site_fetches.kind is 'robots_txt, llms_txt, sitemap; page: one page''s HTML as the server sends it; page_rendered: the same page after a headless browser ran its JavaScript; llms_link, sitemap_url: a link from llms.txt or a sampled sitemap URL, checked for its status.';
comment on column raw.site_fetches.page_id is 'The page fetched (page and page_rendered kinds); null for files and checked links.';
comment on column raw.site_fetches.body_bytes is 'Bytes kept, at most the kind''s limit (robots.txt 512 KiB, sitemaps 10 MiB, pages 5 MiB, checked links 128 KiB).';
comment on column raw.site_fetches.user_agent is 'The user agent sent: always AllSight''s own (AllSightBot), never an AI crawler''s.';
comment on column raw.site_fetches.status is 'The final response''s status after redirects; null when no response came (error says why).';
comment on column raw.site_fetches.error is 'Why there was no usable response: a timeout, a refused address, too many redirects; null when it answered.';
comment on column raw.site_fetches.redirects is 'Each redirect followed, in order: [{url, status}].';
comment on column raw.site_fetches.headers is 'Response headers from an allowlist (content-type, etag, last-modified, x-robots-tag, cache-control, …); never cookies.';
comment on column raw.site_fetches.not_modified is 'A conditional request answered 304: the body is the previous fetch''s.';
comment on column raw.site_fetches.body_key is 'Object-storage key of the body as received (gzipped): clients/<client_id>/site-fetches/…; null without a body.';
comment on column raw.site_fetches.truncated is 'The body was cut at the fetcher''s size limit for its kind.';
comment on column raw.site_fetches.fetcher_version is 'The fetcher that made it (sitefetch@1).';
revoke update, delete on raw.site_fetches from app_rw;

alter table raw.site_fetches enable row level security, force row level security;
create policy tenant on raw.site_fetches to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- robots.txt versions ---------------------------------------------------------

create table facts.robots_snapshots (
  client_id uuid not null,
  site_id uuid not null,
  host text not null,
  snapshot_fetch_id bigint not null,
  state text not null check (state in ('file', 'none')),
  http_status int not null check (http_status between 100 and 599),
  body_sha256 bytea check (octet_length(body_sha256) = 32),
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  replaced_at timestamptz,
  replaced_by_fetch_id bigint,
  line_count int not null check (line_count >= 0),
  errors int not null check (errors >= 0),
  warnings int not null check (warnings >= 0),
  parser_version text not null,
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, host, snapshot_fetch_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, snapshot_fetch_id) references raw.site_fetches (client_id, fetch_id),
  foreign key (client_id, replaced_by_fetch_id) references raw.site_fetches (client_id, fetch_id),
  check ((state = 'file') = (body_sha256 is not null)),
  check ((replaced_at is null) = (replaced_by_fetch_id is null)),
  check (last_seen_at >= first_seen_at)
);
create unique index robots_snapshots_current on facts.robots_snapshots (client_id, site_id, host) where replaced_at is null;
comment on table facts.robots_snapshots is 'Each version of a host''s robots.txt: a run of fetches with the same content (or the same absence), from its first fetch to the fetch that saw it replaced. Derived from raw.site_fetches by robots@1 and replaced per host.';
comment on column facts.robots_snapshots.snapshot_fetch_id is 'The first fetch that saw this version: its stable id (raw fetches never change).';
comment on column facts.robots_snapshots.state is 'file: a robots.txt was served (200); none: 404 or 410, so every crawler may fetch everything (RFC 9309 §2.3.1.3). Fetches that failed (5xx, refused, timeouts) don''t make versions.';
comment on column facts.robots_snapshots.replaced_at is 'When a fetch first saw a different version; null for the version in force.';

alter table facts.robots_snapshots enable row level security, force row level security;
create policy tenant on facts.robots_snapshots to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table facts.robots_lines (
  client_id uuid not null,
  site_id uuid not null,
  host text not null,
  snapshot_fetch_id bigint not null,
  line int not null check (line >= 1),
  text text not null check (octet_length(text) <= 8192),
  kind text not null check (kind in (
    'user_agent', 'allow', 'disallow', 'sitemap', 'crawl_delay', 'content_signal', 'other', 'comment', 'blank', 'invalid'
  )),
  group_no int check (group_no >= 1),
  value text,
  severity text check (severity in ('error', 'warning')),
  issue text check (char_length(issue) <= 500),
  primary key (client_id, site_id, host, snapshot_fetch_id, line),
  foreign key (client_id, site_id, host, snapshot_fetch_id) references facts.robots_snapshots (client_id, site_id, host, snapshot_fetch_id) on delete cascade,
  check ((severity is null) = (issue is null))
);
comment on table facts.robots_lines is 'Every line of each robots.txt version, as parsed by robots@1 (RFC 9309): its directive, the user-agent group it belongs to, and any problem with it. The rule and line that decide a crawler''s access come from here.';
comment on column facts.robots_lines.group_no is 'The user-agent group (1, 2, …) the line belongs to, in file order; null outside any group (Sitemap, comments, stray rules).';
comment on column facts.robots_lines.kind is 'other: a known non-standard field (Host, Clean-param, Request-rate); invalid: a line crawlers can''t read (no field, an unknown field, server configuration).';

alter table facts.robots_lines enable row level security, force row level security;
create policy tenant on facts.robots_lines to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Detected changes ------------------------------------------------------------

create table core.detected_changes (
  client_id uuid not null,
  site_id uuid not null,
  change_id uuid primary key default uuidv7(),
  kind text not null check (kind in ('robots_txt_changed')),
  host text not null,
  from_fetch_id bigint,
  to_fetch_id bigint not null,
  previous_seen_at timestamptz,
  detected_at timestamptz not null,
  details jsonb not null,
  status text not null default 'to_review' check (status in ('to_review', 'logged', 'dismissed')),
  decision_id uuid,
  reviewed_by uuid references auth."user" (id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (client_id, change_id),
  -- One change per version boundary: deriving again finds the same one.
  unique (client_id, site_id, kind, host, to_fetch_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, from_fetch_id) references raw.site_fetches (client_id, fetch_id),
  foreign key (client_id, to_fetch_id) references raw.site_fetches (client_id, fetch_id),
  foreign key (client_id, decision_id) references core.decisions (client_id, decision_id),
  check ((status = 'logged') = (decision_id is not null)),
  check (previous_seen_at is null or previous_seen_at <= detected_at)
);
create index detected_changes_site on core.detected_changes (client_id, site_id, detected_at desc);
comment on table core.detected_changes is 'A change AllSight saw on a client''s site (R1: robots.txt), offered as a decision candidate until logged or dismissed (04 §13).';
comment on column core.detected_changes.previous_seen_at is 'The last fetch that still saw the old version: the change happened between then and detected_at.';
comment on column core.detected_changes.detected_at is 'The first fetch that saw the new version.';
comment on column core.detected_changes.details is 'What changed: {diff: [{op, line, text}], access: [{crawler, before, after}], summary}.';
comment on column core.detected_changes.decision_id is 'The decision it was logged as; null until then.';

alter table core.detected_changes enable row level security, force row level security;
create policy tenant on core.detected_changes to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Watched pages and their scores ------------------------------------------------

create table core.watched_pages (
  client_id uuid not null,
  site_id uuid not null,
  page_id bigint not null,
  added_by uuid references auth."user" (id) on delete set null,
  added_at timestamptz not null default now(),
  check_requested_at timestamptz,
  primary key (client_id, site_id, page_id),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id) on delete cascade
);
comment on table core.watched_pages is 'The pages a client picked for page structure scores (D21): fetched and scored daily.';
comment on column core.watched_pages.check_requested_at is 'When someone asked to check it now; the fetch job clears nothing, it compares this with the last score.';

alter table core.watched_pages enable row level security, force row level security;
create policy tenant on core.watched_pages to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table facts.page_scores (
  client_id uuid not null,
  site_id uuid not null,
  page_id bigint not null,
  day date not null,
  score_version text not null check (score_version ~ '^page_score@[1-9][0-9]*$'),
  score int check (score between 0 and 100),
  page_type text check (char_length(page_type) <= 100),
  rendered_method text not null check (rendered_method in ('headless_browser', 'raw_html_heuristic')),
  raw_fetch_id bigint,
  rendered_fetch_id bigint,
  checks jsonb not null,
  error text check (char_length(error) <= 500),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, page_id, day),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id) on delete cascade,
  foreign key (client_id, raw_fetch_id) references raw.site_fetches (client_id, fetch_id),
  foreign key (client_id, rendered_fetch_id) references raw.site_fetches (client_id, fetch_id),
  check (score is not null or error is not null)
);
comment on table facts.page_scores is 'A watched page''s structure score for one local day: the documented, versioned checklist (page_score@1), each check''s result, and the fetches it was computed from. Measured; never a prediction of citations.';
comment on column facts.page_scores.score is 'Points earned of the checks that apply, 0–100; null when the page couldn''t be fetched (error says why).';
comment on column facts.page_scores.rendered_method is 'How "readable without JavaScript" was judged: headless_browser (raw HTML compared with the rendered page) or raw_html_heuristic (no renderer configured).';
comment on column facts.page_scores.checks is 'Each check: {id, status, earned, weight, summary, evidence}.';

alter table facts.page_scores enable row level security, force row level security;
create policy tenant on facts.page_scores to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Readiness results -------------------------------------------------------------

create table facts.readiness_checks (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  check_id text not null check (check_id ~ '^[a-z_]+\.[a-z_]+$'),
  status text not null check (status in ('pass', 'warn', 'fail', 'info', 'unknown')),
  summary text not null check (char_length(summary) <= 1000),
  details jsonb not null default '{}',
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, check_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table facts.readiness_checks is 'Each AI Readiness check''s result for a site on one local day (readiness@1), from the day''s fetches and the logs'' rollups. Recomputed whole for the day; the history is one row per day.';
comment on column facts.readiness_checks.status is 'pass, warn, fail; info: a choice or an optional extra, not scored; unknown: AllSight couldn''t check it (not fetched, no logs).';
comment on column facts.readiness_checks.details is 'The evidence behind it: lines, URLs, crawlers and counts.';

alter table facts.readiness_checks enable row level security, force row level security;
create policy tenant on facts.readiness_checks to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The fetch job's state ---------------------------------------------------------

create table ops.site_fetch_state (
  client_id uuid not null,
  site_id uuid not null,
  status text not null check (status in ('queued', 'running', 'done', 'failed')),
  requested_at timestamptz not null,
  requested_by uuid references auth."user" (id) on delete set null,
  started_at timestamptz,
  finished_at timestamptz,
  fetches int not null default 0 check (fetches >= 0),
  error text check (char_length(error) <= 500),
  primary key (client_id, site_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table ops.site_fetch_state is 'Each site''s latest fetch job: when it was asked for (daily, or "Check now"), when it ran, how many requests it made, and why it failed.';
comment on column ops.site_fetch_state.requested_by is 'Who asked with "Check now"; null for the daily run.';

alter table ops.site_fetch_state enable row level security, force row level security;
create policy tenant on ops.site_fetch_state to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The daily fetch looks for every live site across tenants: ids only.
create function ops.live_sites()
  returns table (client_id uuid, site_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select s.client_id, s.site_id
      from core.sites s
      join core.clients c on c.client_id = s.client_id
     where s.archived_at is null and c.archived_at is null
     order by 1, 2
  $$;
comment on function ops.live_sites() is 'Every live site (not archived, its client not archived): ids only, for the daily site fetch.';
revoke all on function ops.live_sites() from public;
grant execute on function ops.live_sites() to app_rw;
