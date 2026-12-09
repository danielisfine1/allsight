-- pages
--
-- A Page is one normalized URL on a site (url_norm@1, contract-for-ui §4a;
-- 04 §14): the join point for crawls, citations, landings and decisions.
-- Pages are created lazily, the first time any source sees the URL
-- (server/src/pages.ts). Tenant tables under RLS, like sites.
--
-- page_id is a bigint because the largest fact tables will reference it
-- (04 §6). Children reference (client_id, site_id, page_id), so a row can
-- only point at a page of its own site and client.

create table core.pages (
  client_id uuid not null,
  site_id uuid not null,
  page_id bigint generated always as identity primary key,
  url_key text not null check (octet_length(url_key) <= 4096),
  url_hash bytea not null check (octet_length(url_hash) = 16),
  host text not null check (
    char_length(host) <= 253
    and host ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$'
  ),
  path text not null check (path like '/%' and octet_length(path) <= 2048),
  kind text not null check (kind in ('document', 'asset', 'feed', 'robots', 'sitemap', 'llms_txt', 'api')),
  first_seen_at timestamptz not null default now(),
  first_seen_source text not null check (first_seen_source in (
    'logs', 'cloudflare', 'cloudflare_config', 'prompt_runs', 'site_fetch', 'ga4', 'tag',
    'gsc', 'bing', 'gsc_genai_import', 'bing_ai_import', 'decision', 'user'
  )),
  norm_version text not null check (norm_version ~ '^url_norm@[1-9][0-9]*$'),
  unique (client_id, site_id, url_hash),
  unique (client_id, site_id, page_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
-- Prefix search and folder roll-ups: path like '/blog/%'.
create index pages_path on core.pages (client_id, site_id, path text_pattern_ops);
comment on table core.pages is 'A normalized URL on a site. Deleted only by the deletion job: facts reference it.';
comment on column core.pages.url_key is 'host + path [+ ? kept query], no scheme. Shown to users.';
comment on column core.pages.url_hash is 'First 16 bytes of SHA-256 of url_key (UTF-8): fixed-width uniqueness.';
comment on column core.pages.host is 'The host after merging (www and the apex fold into the primary host).';
comment on column core.pages.first_seen_source is 'Which source saw the URL first: a source id (contract-for-ui §3), decision (typed into a decision) or user (added by hand).';
comment on column core.pages.norm_version is 'The url_norm version that produced url_key. A new version is an explicit rebuild, never a silent change.';

create table core.page_variants (
  client_id uuid not null,
  site_id uuid not null,
  page_id bigint not null,
  raw_url text not null check (octet_length(raw_url) <= 4096),
  raw_url_hash bytea not null check (octet_length(raw_url_hash) = 16),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  seen_count bigint not null default 1 check (seen_count >= 1),
  primary key (client_id, page_id, raw_url_hash),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id) on delete cascade,
  check (last_seen_at >= first_seen_at)
);
comment on table core.page_variants is 'The distinct URLs, as seen, that were folded into a page.';
comment on column core.page_variants.raw_url is 'The URL as parsed, before normalization. Query values are kept only for the site''s content parameters; other parameters keep their name only, since values can carry emails or session tokens (05 §4.3).';
comment on column core.page_variants.seen_count is 'Times this variant was recorded. High-volume derivers add their window''s count in one write.';

alter table core.pages enable row level security, force row level security;
create policy tenant on core.pages to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

alter table core.page_variants enable row level security, force row level security;
create policy tenant on core.page_variants to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
