-- answer rollups
--
-- W5-C: what the Citations and Competitors tabs and the prompt detail read
-- (dashboards read rollups, never facts: 04 §3). Both are recomputed whole
-- per site-local day with rollup.answer_day (rollups/answers.ts), from the
-- answer facts of runs that were analysed.
--
--   rollup.citation_url_day  per URL × prompt × engine: runs citing it, its
--                            cited entries, runs retrieving it; owner and
--                            domain as scored, the page for an own URL, and
--                            the latest run (the inspector's link)
--   rollup.mention_day       per tracked entity × prompt × engine: runs
--                            naming it (the brand's aliases as one entity,
--                            "brand"; a competitor by its name, so a new
--                            competitor-set version keeps its series), the
--                            sum of its positions, and runs citing its
--                            domains
--
-- Days that already have prompt runs are marked dirty here: the next rollup
-- job for the site (any new run) fills them in.

create table rollup.citation_url_day (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  prompt_id uuid not null,
  engine_id text not null,
  platform_id text not null,
  url text not null,
  normalized_url text,
  domain text not null,
  owner text not null check (owner in ('own', 'competitor', 'third_party')),
  competitor_name text,
  page_id bigint,
  cited_runs int not null check (cited_runs >= 0),
  citations int not null check (citations >= cited_runs),
  retrieved_runs int not null check (retrieved_runs >= 0),
  last_run_id uuid not null,
  last_at timestamptz not null,
  first_cited_at timestamptz,
  last_cited_at timestamptz,
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, prompt_id, engine_id, url),
  foreign key (client_id, site_id, prompt_id) references core.prompts (client_id, site_id, prompt_id),
  check (cited_runs + retrieved_runs >= 1),
  check ((owner = 'competitor') = (competitor_name is not null)),
  check (page_id is null or owner = 'own')
) partition by range (day);
create index citation_url_day_domain on rollup.citation_url_day (client_id, site_id, domain, day);
comment on table rollup.citation_url_day is 'Per site × local day × prompt × engine × URL (as the provider gave it): how answers cited or retrieved it (citations@1 facts).';
comment on column rollup.citation_url_day.normalized_url is 'url_norm@1 key (host + path); null when the URL isn''t http(s).';
comment on column rollup.citation_url_day.domain is 'The host without www (the URL itself when it doesn''t parse).';
comment on column rollup.citation_url_day.competitor_name is 'The competitor''s name in the profile the answer was scored against, when owner is competitor; null otherwise.';
comment on column rollup.citation_url_day.page_id is 'The site''s page for an own URL; null for other owners or a URL that makes no page.';
comment on column rollup.citation_url_day.cited_runs is 'Runs whose answer cites the URL (kind cited).';
comment on column rollup.citation_url_day.citations is 'Cited entries of the URL in those runs (occurrences).';
comment on column rollup.citation_url_day.retrieved_runs is 'Runs whose engine retrieved (consulted) the URL, cited or not.';
comment on column rollup.citation_url_day.last_run_id is 'The latest run that cited or retrieved the URL that day.';
comment on column rollup.citation_url_day.first_cited_at is 'When the first run citing it that day completed; null when only retrieved.';
comment on column rollup.citation_url_day.last_cited_at is 'When the last run citing it that day completed; null when only retrieved.';

alter table rollup.citation_url_day enable row level security, force row level security;
create policy tenant on rollup.citation_url_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table rollup.mention_day (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  prompt_id uuid not null,
  engine_id text not null,
  platform_id text not null,
  entity_kind text not null check (entity_kind in ('brand', 'competitor')),
  entity_key text not null,
  entity_name text not null,
  runs int not null check (runs >= 1),
  position_sum int not null check (position_sum >= runs),
  cited_runs int not null check (cited_runs >= 0),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, prompt_id, engine_id, entity_key),
  foreign key (client_id, site_id, prompt_id) references core.prompts (client_id, site_id, prompt_id),
  check ((entity_kind = 'brand') = (entity_key = 'brand'))
) partition by range (day);
comment on table rollup.mention_day is 'Per site × local day × prompt × engine × tracked entity: runs whose answer names it (mentions@1, status mentioned). The runs of the day are rollup.answer_day''s.';
comment on column rollup.mention_day.entity_key is '"brand" for the site''s brand (any of its names), else the competitor''s name lower-cased.';
comment on column rollup.mention_day.entity_name is 'The name as the latest profile of the day spells it.';
comment on column rollup.mention_day.position_sum is 'Sum of its text_rank over those runs (1 = named first among tracked entities): the mean position is position_sum ÷ runs.';
comment on column rollup.mention_day.cited_runs is 'Runs citing one of its URLs (own for the brand, competitor for a competitor).';

alter table rollup.mention_day enable row level security, force row level security;
create policy tenant on rollup.mention_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

do $$
declare
  t text;
begin
  foreach t in array array['rollup.citation_url_day', 'rollup.mention_day'] loop
    execute format('create table %s_default partition of %s default', t, t);
    execute format('alter table %s_default enable row level security, force row level security', t);
    execute format(
      'create policy tenant on %s_default to app_rw using (client_id = any ((select core.current_client_ids())::uuid[]))', t
    );
    execute format('revoke all on %s_default from app_rw', t);
    insert into ops.partitioned_tables (schema_name, table_name) values (split_part(t, '.', 1), split_part(t, '.', 2));
  end loop;
end
$$;

select ops.ensure_partitions(date '2026-08-01', date '2027-03-31');

insert into ops.dirty_windows (client_id, site_id, source, day)
select distinct r.client_id, r.site_id, 'prompt_runs', (r.completed_at at time zone s.timezone)::date
  from core.runs r
  join core.sites s on s.client_id = r.client_id and s.site_id = r.site_id
 where r.completed_at is not null
on conflict (client_id, site_id, source, day) do update set generation = ops.dirty_windows.generation + 1, dirtied_at = now();
