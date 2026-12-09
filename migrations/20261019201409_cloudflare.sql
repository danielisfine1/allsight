-- cloudflare
--
-- AI-crawler requests from Cloudflare GraphQL (03 §3.1 step 2): every API
-- call as received (raw), typed rows per hour × path × user agent × status
-- (facts), and per page × crawler × status class × local day (rollup).
-- Provenance: reported, with provider_sampled where Cloudflare sampled
-- (contract-for-ui §3). Crawler identity is the user agent only, so every
-- row is unverified.

create table raw.connector_pulls (
  client_id uuid not null,
  pull_id bigint generated always as identity primary key,
  connection_id uuid not null,
  sync_run_id uuid,
  window_from timestamptz,
  window_to timestamptz,
  request_url text not null,
  request_body text check (octet_length(request_body) <= 65536),
  request_sha256 bytea not null check (octet_length(request_sha256) = 32),
  http_status int not null,
  body_key text not null,
  body_sha256 bytea not null check (octet_length(body_sha256) = 32),
  body_bytes int not null check (body_bytes >= 0),
  received_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  unique (client_id, pull_id),
  -- The same answer to the same request, received again, is one record.
  unique (client_id, connection_id, request_sha256, body_sha256),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  foreign key (client_id, sync_run_id) references ops.sync_runs (client_id, sync_run_id),
  check ((window_from is null) = (window_to is null))
);
comment on table raw.connector_pulls is 'Every connector API call, as received: the request, the status, and the body''s object-storage key and SHA-256. Append-only.';
comment on column raw.connector_pulls.sync_run_id is 'The sync run that made the call; null for calls outside one (a connection check).';
comment on column raw.connector_pulls.window_from is 'The time window the call asked for; null for calls without one.';
comment on column raw.connector_pulls.request_body is 'The request body sent (a GraphQL query and variables); null for a GET. Never holds a credential.';
comment on column raw.connector_pulls.body_key is 'Object-storage key of the gzipped body: clients/<client_id>/connector-pulls/….';
comment on column raw.connector_pulls.body_sha256 is 'SHA-256 of the body as received (before gzip).';
comment on column raw.connector_pulls.received_at is 'When the response arrived (server clock).';
create index connector_pulls_connection on raw.connector_pulls (client_id, connection_id, received_at desc);
revoke update, delete on raw.connector_pulls from app_rw;

alter table raw.connector_pulls enable row level security, force row level security;
create policy tenant on raw.connector_pulls to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table facts.cloudflare_rows (
  client_id uuid not null,
  site_id uuid not null,
  connection_id uuid not null,
  hour timestamptz not null check (date_trunc('hour', hour) = hour),
  row_key bytea not null check (octet_length(row_key) = 16),
  page_id bigint not null,
  host text not null,
  path text not null,
  user_agent text not null,
  status int not null,
  crawler_id text not null references ref.crawlers,
  requests bigint not null check (requests >= 0),
  sample_interval numeric check (sample_interval > 0),
  ci_lower numeric,
  ci_upper numeric,
  ci_sample_size bigint,
  pull_id bigint not null,
  deriver_version text not null,
  primary key (client_id, connection_id, hour, row_key),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  foreign key (client_id, pull_id) references raw.connector_pulls (client_id, pull_id),
  check ((ci_lower is null) = (ci_upper is null) and (ci_lower is null) = (ci_sample_size is null))
);
create index cloudflare_rows_site_hour on facts.cloudflare_rows (client_id, site_id, hour);
comment on table facts.cloudflare_rows is 'One Cloudflare row: a user agent''s requests to one path in one UTC hour, with one status. Replaced per pulled window by its deriver (cloudflare_rows@1).';
comment on column facts.cloudflare_rows.hour is 'Start of the UTC hour (event time).';
comment on column facts.cloudflare_rows.row_key is 'First 16 bytes of SHA-256 of host, path, user agent and status: the row''s identity within its hour.';
comment on column facts.cloudflare_rows.page_id is 'The page the path normalizes to (url_norm@1). Several paths can share one page.';
comment on column facts.cloudflare_rows.path is 'clientRequestPath as Cloudflare reported it (no query string).';
comment on column facts.cloudflare_rows.requests is 'Cloudflare''s estimated request count.';
comment on column facts.cloudflare_rows.sample_interval is 'avg(sampleInterval): 1 = every request counted, 10 = one in ten. Null when Cloudflare didn''t say.';
comment on column facts.cloudflare_rows.ci_lower is '95% interval of the estimate, when the API returned one; null otherwise.';
comment on column facts.cloudflare_rows.pull_id is 'The raw pull the row came from (lineage).';

alter table facts.cloudflare_rows enable row level security, force row level security;
create policy tenant on facts.cloudflare_rows to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Rollup -----------------------------------------------------------------

create table rollup.crawl_page_day (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  page_id bigint not null,
  crawler_id text not null,
  platform_id text not null,
  source text not null check (source in ('cloudflare', 'logs')),
  verification text not null check (verification in ('verified', 'unverified', 'failed')),
  status_class text not null check (status_class in ('1xx', '2xx', '3xx', '4xx', '5xx', 'unidentified')),
  blocked boolean not null,
  requests bigint not null check (requests >= 0),
  sampled boolean not null,
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, page_id, crawler_id, source, verification, status_class, blocked),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id)
) partition by range (day);
create index crawl_page_day_page on rollup.crawl_page_day (client_id, site_id, page_id, day);
comment on table rollup.crawl_page_day is 'AI-crawler requests per site × local day × page × crawler × source × verification × status class: the crawler charts, pages and facets read this, never facts.';
comment on column rollup.crawl_page_day.day is 'A day in the site''s timezone.';
comment on column rollup.crawl_page_day.platform_id is 'The crawler''s platform, copied for grouping (analytical zone, 04 §18 X1).';
comment on column rollup.crawl_page_day.blocked is 'Refused: 401, 402, 403 or 429.';
comment on column rollup.crawl_page_day.sampled is 'At least one underlying row was sampled by the provider (sample interval other than 1, or unknown).';

alter table rollup.crawl_page_day enable row level security, force row level security;
create policy tenant on rollup.crawl_page_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table rollup.crawl_page_day_default partition of rollup.crawl_page_day default;
alter table rollup.crawl_page_day_default enable row level security, force row level security;
create policy tenant on rollup.crawl_page_day_default to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
revoke all on rollup.crawl_page_day_default from app_rw;

insert into ops.partitioned_tables (schema_name, table_name) values ('rollup', 'crawl_page_day');
select ops.ensure_partitions(date '2026-08-01', date '2027-03-31');
