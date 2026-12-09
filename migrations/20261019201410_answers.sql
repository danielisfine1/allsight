-- answers
--
-- The AI testing engine's data (02, 04 §19.2): what to ask (prompts and
-- their immutable versions), what to score answers against (analysis
-- profiles), the command (run batches and runs, with the run id allocated
-- before the provider is called), every provider call as made (raw
-- attempts; the request and response bodies are in object storage), the
-- facts extracted from a stored answer (responses, citations, mentions), the
-- day rollups the dashboards read, and each client's monthly budget.
--
-- Runs and everything under them are partitioned by month on scheduled_for,
-- which children copy as part of their composite key (04 §6, §11.2, §18 X4).

-- What answers are scored against ------------------------------------------

create table core.analysis_profiles (
  client_id uuid not null,
  site_id uuid not null,
  analysis_profile_id uuid primary key default uuidv7(),
  version int not null check (version >= 1),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_by uuid references auth."user" (id),
  created_at timestamptz not null default now(),
  unique (client_id, analysis_profile_id),
  unique (client_id, site_id, version),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table core.analysis_profiles is 'An immutable, versioned snapshot of a site''s brands, aliases, competitors and domains, as answers are scored against it (04 §18 X3). The newest version is current.';
comment on column core.analysis_profiles.snapshot is 'server/src/engine/extract/profile.ts AnalysisProfile: siteHosts, brands, competitors. Until the editable brand and competitor tables exist, this is also where they are kept.';
comment on column core.analysis_profiles.created_by is 'Who saved it; null for the default the server derives from the site.';
revoke update, delete on core.analysis_profiles from app_rw;

alter table core.analysis_profiles enable row level security, force row level security;
create policy tenant on core.analysis_profiles to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Prompts ------------------------------------------------------------------

create table core.prompts (
  client_id uuid not null,
  site_id uuid not null,
  prompt_id uuid primary key default uuidv7(),
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  importance text not null default 'core' check (importance in ('core', 'extended')),
  branded boolean not null default false,
  origin text not null default 'user' check (origin in ('user', 'ai_generated')),
  market_country char(2) not null default 'US' check (market_country ~ '^[A-Z]{2}$'),
  created_by uuid references auth."user" (id),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (client_id, prompt_id),
  unique (client_id, site_id, prompt_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  check ((status = 'archived') = (archived_at is not null))
);
create index prompts_site on core.prompts (client_id, site_id, status);
comment on table core.prompts is 'A question a client tracks for a site. Its wording lives in core.prompt_versions; prompts are archived, never deleted, once run.';
comment on column core.prompts.importance is 'core: sampled 3 times a day; extended: once (D7). Sets the default schedule.';
comment on column core.prompts.branded is 'The prompt names the brand. Branded prompts are left out of the visibility score (02 §5.6).';
comment on column core.prompts.market_country is 'ISO 3166-1 alpha-2 country the prompt asks from by default (the run''s search location).';
comment on column core.prompts.created_by is 'Who added it; null if they were deleted.';
comment on column core.prompts.archived_at is 'Null unless archived.';

alter table core.prompts enable row level security, force row level security;
create policy tenant on core.prompts to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table core.prompt_versions (
  client_id uuid not null,
  prompt_id uuid not null,
  prompt_version_id uuid primary key default uuidv7(),
  text text not null check (char_length(text) between 1 and 2000),
  created_by uuid references auth."user" (id),
  created_at timestamptz not null default now(),
  unique (client_id, prompt_version_id),
  unique (client_id, prompt_id, prompt_version_id),
  foreign key (client_id, prompt_id) references core.prompts (client_id, prompt_id)
);
comment on table core.prompt_versions is 'The exact text of a prompt from one edit to the next, sent verbatim to the engine. Immutable (04 BR5). The newest is current.';
revoke update, delete on core.prompt_versions from app_rw;

alter table core.prompt_versions enable row level security, force row level security;
create policy tenant on core.prompt_versions to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Budget (04 BR9, D8) ------------------------------------------------------

create table core.client_budgets (
  client_id uuid not null references core.clients,
  month date not null check (month = date_trunc('month', month)::date),
  cap_usd numeric(14, 6) not null check (cap_usd >= 0),
  reserved_usd numeric(14, 6) not null default 0 check (reserved_usd >= 0),
  spent_usd numeric(14, 6) not null default 0 check (spent_usd >= 0),
  updated_at timestamptz not null default now(),
  primary key (client_id, month)
);
comment on table core.client_budgets is 'A client''s LLM spending cap for one calendar month (UTC), and what is reserved (calls in flight) and spent. Reservations are one conditional UPDATE, never read-modify-write.';
comment on column core.client_budgets.spent_usd is 'Estimated cost of the calls made (usage × list price, 02 §8); reconciled with invoices later.';

alter table core.client_budgets enable row level security, force row level security;
create policy tenant on core.client_budgets to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Runs ---------------------------------------------------------------------

create table core.run_batches (
  client_id uuid not null,
  site_id uuid not null,
  run_batch_id uuid primary key default uuidv7(),
  kind text not null check (kind in ('run_now', 'schedule')),
  scheduled_for timestamptz not null,
  requested_by uuid references auth."user" (id),
  created_at timestamptz not null default now(),
  unique (client_id, run_batch_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table core.run_batches is 'All runs fired for one schedule slot or one "run now".';
comment on column core.run_batches.requested_by is 'Who pressed "run now"; null for scheduled batches.';

alter table core.run_batches enable row level security, force row level security;
create policy tenant on core.run_batches to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table core.runs (
  client_id uuid not null,
  site_id uuid not null,
  run_id uuid not null default uuidv7(),
  scheduled_for timestamptz not null,
  run_batch_id uuid not null,
  prompt_id uuid not null,
  prompt_version_id uuid not null,
  engine_id text not null references ref.engines,
  engine_version int not null check (engine_version >= 1),
  market_country char(2) not null check (market_country ~ '^[A-Z]{2}$'),
  sample_index int not null check (sample_index between 1 and 10),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'incomplete', 'failed')),
  attempts int not null default 0 check (attempts between 0 and 10),
  started_at timestamptz,
  completed_at timestamptz,
  error_code text,
  error_message text check (char_length(error_message) <= 2000),
  reserved_usd numeric(14, 6) check (reserved_usd >= 0),
  cost_usd numeric(14, 6) check (cost_usd >= 0),
  primary key (client_id, run_id, scheduled_for),
  -- The natural key: a re-fired batch can't create a second run (04 §6).
  unique (client_id, run_batch_id, prompt_version_id, engine_id, market_country, sample_index, scheduled_for),
  foreign key (client_id, run_batch_id) references core.run_batches (client_id, run_batch_id),
  foreign key (client_id, site_id, prompt_id) references core.prompts (client_id, site_id, prompt_id),
  foreign key (client_id, prompt_id, prompt_version_id) references core.prompt_versions (client_id, prompt_id, prompt_version_id),
  check (completed_at is null or (started_at is not null and completed_at >= started_at)),
  check ((status in ('succeeded', 'incomplete', 'failed')) = (completed_at is not null)),
  check ((status = 'failed') = (error_code is not null))
) partition by range (scheduled_for);
create index runs_prompt on core.runs (client_id, site_id, prompt_id, engine_id, scheduled_for desc);
create index runs_completed on core.runs (client_id, site_id, completed_at);
create index runs_pending on core.runs (status, scheduled_for) where status in ('queued', 'running');
create index runs_batch on core.runs (client_id, run_batch_id);
comment on table core.runs is 'One execution of one prompt version on one engine in one market: the command. Its id exists before the provider is called, so a retry is the same run (03 §5.2).';
comment on column core.runs.status is 'incomplete: the provider stopped early (e.g. its output cap) but there is an answer; failed runs are left out of denominators.';
comment on column core.runs.attempts is 'Provider calls made so far (raw.run_attempts); up to 4 within the slot''s day (02 §3.4).';
comment on column core.runs.started_at is 'First attempt''s start; null while queued.';
comment on column core.runs.completed_at is 'When the run reached its final status: the event time its numbers are dated by (03 §4).';
comment on column core.runs.error_code is 'Why it failed (budget_exhausted, no_api_key, the provider''s code); null unless failed.';
comment on column core.runs.reserved_usd is 'Budget reserved for the call in flight; null when none is.';
comment on column core.runs.cost_usd is 'Estimated cost of every attempt made, summed; null before the first.';

alter table core.runs enable row level security, force row level security;
create policy tenant on core.runs to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table raw.run_attempts (
  client_id uuid not null,
  run_id uuid not null,
  scheduled_for timestamptz not null,
  attempt int not null check (attempt between 1 and 10),
  envelope_key text not null,
  envelope_sha256 bytea not null check (octet_length(envelope_sha256) = 32),
  request_sha256 bytea not null check (octet_length(request_sha256) = 32),
  response_sha256 bytea check (octet_length(response_sha256) = 32),
  http_status int,
  provider_request_id text,
  provider_response_id text,
  model_requested text not null,
  model_reported text,
  outcome text not null check (outcome in ('succeeded', 'incomplete', 'failed')),
  retryable boolean not null,
  error_code text,
  error_message text,
  started_at timestamptz not null,
  completed_at timestamptz not null,
  latency_ms int not null check (latency_ms >= 0),
  input_tokens int,
  cached_input_tokens int,
  cache_write_tokens int,
  output_tokens int,
  reasoning_tokens int,
  total_tokens int,
  search_calls int,
  cost_usd numeric(14, 6),
  price_table_version text,
  code_version text,
  recorded_at timestamptz not null default now(),
  primary key (client_id, run_id, scheduled_for, attempt),
  foreign key (client_id, run_id, scheduled_for) references core.runs (client_id, run_id, scheduled_for),
  check (completed_at >= started_at),
  check ((input_tokens is null) = (total_tokens is null))
) partition by range (scheduled_for);
comment on table raw.run_attempts is 'Every provider call made for a run, as it happened (02 §7 reproducibility record). The whole envelope, request and response bodies included, is in object storage under envelope_key. Append-only.';
comment on column raw.run_attempts.envelope_key is 'Object-storage key of the gzipped RunEnvelope JSON: clients/<client_id>/run-attempts/….';
comment on column raw.run_attempts.response_sha256 is 'SHA-256 of the response body as received; null when no response arrived (network error, timeout).';
comment on column raw.run_attempts.http_status is 'Null when no HTTP response arrived.';
comment on column raw.run_attempts.model_reported is 'The model the provider says answered; null when it didn''t say (a failed call).';
comment on column raw.run_attempts.retryable is 'The failure was worth another attempt (429, 5xx, timeouts).';
comment on column raw.run_attempts.latency_ms is 'From the monotonic clock (DDIA L5568).';
comment on column raw.run_attempts.input_tokens is 'Usage as the provider reported it; the usage columns are null together when it reported none.';
comment on column raw.run_attempts.cost_usd is 'Usage × list price (estimated); null without usage or a price.';
comment on column raw.run_attempts.code_version is 'The Gatekeeper commit that made the call, when known.';
revoke update, delete on raw.run_attempts from app_rw;

alter table raw.run_attempts enable row level security, force row level security;
create policy tenant on raw.run_attempts to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Facts (02 §4.5) ------------------------------------------------------------

create table facts.responses (
  client_id uuid not null,
  site_id uuid not null,
  run_id uuid not null,
  scheduled_for timestamptz not null,
  attempt int not null,
  analysis_profile_id uuid not null,
  deriver_version text not null,
  text text not null,
  answer_chars int not null check (answer_chars >= 0),
  refusal text,
  searched boolean not null,
  search_count int not null check (search_count >= 0),
  tool_calls int not null check (tool_calls >= 0),
  search_queries text[] not null,
  model_reported text,
  provider_status text,
  incomplete_reason text,
  primary key (client_id, run_id, scheduled_for),
  foreign key (client_id, run_id, scheduled_for, attempt) references raw.run_attempts (client_id, run_id, scheduled_for, attempt),
  foreign key (client_id, analysis_profile_id) references core.analysis_profiles (client_id, analysis_profile_id)
) partition by range (scheduled_for);
comment on table facts.responses is 'The answer of a run''s successful attempt (sampled, run_surface api), derived from the stored envelope by response@1.';
comment on column facts.responses.refusal is 'The model''s refusal text, when it refused instead of answering; null otherwise.';
comment on column facts.responses.search_queries is 'The queries the engine issued, in order, when the provider returned them (02 §6).';
comment on column facts.responses.model_reported is 'The model the provider says answered; null when it didn''t say.';
comment on column facts.responses.provider_status is 'The provider''s own status string; null when absent.';
comment on column facts.responses.incomplete_reason is 'Why the provider stopped early; null for a complete answer.';

alter table facts.responses enable row level security, force row level security;
create policy tenant on facts.responses to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table facts.citations (
  client_id uuid not null,
  site_id uuid not null,
  run_id uuid not null,
  scheduled_for timestamptz not null,
  kind text not null check (kind in ('cited', 'retrieved')),
  rank int not null check (rank >= 1),
  url text not null,
  normalized_url text,
  host text,
  title text,
  owner text not null check (owner in ('own', 'competitor', 'third_party')),
  competitor_id text,
  page_id bigint,
  cited_passage text,
  occurrences int not null check (occurrences >= 1),
  also_cited boolean,
  analysis_profile_id uuid not null,
  deriver_version text not null,
  primary key (client_id, run_id, scheduled_for, kind, rank),
  foreign key (client_id, run_id, scheduled_for) references facts.responses (client_id, run_id, scheduled_for),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id),
  foreign key (client_id, analysis_profile_id) references core.analysis_profiles (client_id, analysis_profile_id),
  -- BR4, one way: only an own citation points at a page. An own URL that
  -- url_norm can't make a page (over 2 KB) keeps no page.
  check (page_id is null or owner = 'own'),
  check ((owner = 'competitor') = (competitor_id is not null)),
  check ((kind = 'retrieved') = (also_cited is not null))
) partition by range (scheduled_for);
create index citations_page on facts.citations (client_id, site_id, page_id, scheduled_for) where page_id is not null;
comment on table facts.citations is 'Each URL an answer cites (kind cited) or the engine consulted without citing (retrieved), as the provider gave it (citations@1).';
comment on column facts.citations.normalized_url is 'url_norm@1 key (host + path); null when the URL isn''t http(s).';
comment on column facts.citations.host is 'Null when the URL doesn''t parse.';
comment on column facts.citations.title is 'The title the provider gave; null when none.';
comment on column facts.citations.competitor_id is 'The analysis profile''s competitor id when owner is competitor; null otherwise.';
comment on column facts.citations.page_id is 'The site''s page for an own URL (url_norm@1 with the site''s rules); null for other owners.';
comment on column facts.citations.cited_passage is 'The text-fragment passage (#:~:text=…) the citation points at; null when none.';
comment on column facts.citations.also_cited is 'Retrieved only: the answer also cites this URL. Null for cited rows.';

alter table facts.citations enable row level security, force row level security;
create policy tenant on facts.citations to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table facts.mentions (
  client_id uuid not null,
  site_id uuid not null,
  run_id uuid not null,
  scheduled_for timestamptz not null,
  entity_kind text not null check (entity_kind in ('brand', 'competitor')),
  entity_id text not null,
  status text not null check (status in ('mentioned', 'unverified')),
  occurrences int not null check (occurrences >= 1),
  first_start int not null check (first_start >= 0),
  text_rank int check (text_rank >= 1),
  list_rank int check (list_rank >= 1),
  method text not null default 'rule' check (method in ('rule', 'judge')),
  analysis_profile_id uuid not null,
  deriver_version text not null,
  primary key (client_id, run_id, scheduled_for, entity_kind, entity_id),
  foreign key (client_id, run_id, scheduled_for) references facts.responses (client_id, run_id, scheduled_for),
  foreign key (client_id, analysis_profile_id) references core.analysis_profiles (client_id, analysis_profile_id),
  check ((status = 'mentioned') = (text_rank is not null))
) partition by range (scheduled_for);
comment on table facts.mentions is 'Each brand or competitor an answer names (mentions@1, rule-based): one row per entity per run.';
comment on column facts.mentions.status is 'unverified: matched only an ambiguous alias; waits for the judge and doesn''t count as a mention.';
comment on column facts.mentions.text_rank is 'Order of first appearance among the mentioned entities; null when unverified.';
comment on column facts.mentions.list_rank is 'The list item number of the first mention, when it sits in a top-level list; null otherwise.';

alter table facts.mentions enable row level security, force row level security;
create policy tenant on facts.mentions to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table facts.mention_occurrences (
  client_id uuid not null,
  site_id uuid not null,
  run_id uuid not null,
  scheduled_for timestamptz not null,
  span_start int not null check (span_start >= 0),
  span_end int not null,
  entity_kind text not null,
  entity_id text not null,
  matched text not null,
  via text not null check (via in ('alias', 'domain')),
  verified boolean not null,
  list_number int check (list_number >= 0),
  list_index int check (list_index >= 1),
  deriver_version text not null,
  primary key (client_id, run_id, scheduled_for, span_start),
  foreign key (client_id, run_id, scheduled_for, entity_kind, entity_id)
    references facts.mentions (client_id, run_id, scheduled_for, entity_kind, entity_id),
  check (span_end > span_start),
  check ((list_number is null) = (list_index is null))
) partition by range (scheduled_for);
comment on table facts.mention_occurrences is 'Each place in the answer a tracked entity was named: [span_start, span_end) in UTF-16 offsets of the answer text.';
comment on column facts.mention_occurrences.matched is 'The alias or domain from the profile that matched.';
comment on column facts.mention_occurrences.list_number is 'Which markdown list the occurrence sits in (0-based); null when not in a list.';
comment on column facts.mention_occurrences.list_index is 'Its 1-based item number in that list; null when not in a list.';

alter table facts.mention_occurrences enable row level security, force row level security;
create policy tenant on facts.mention_occurrences to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Rollups ------------------------------------------------------------------

create table rollup.answer_day (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  prompt_id uuid not null,
  prompt_version_id uuid not null,
  engine_id text not null,
  platform_id text not null,
  market_country char(2) not null,
  branded boolean not null,
  runs int not null check (runs >= 0),
  runs_failed int not null check (runs_failed >= 0),
  runs_budget int not null check (runs_budget >= 0 and runs_budget <= runs_failed),
  mentioned int not null check (mentioned between 0 and runs),
  cited int not null check (cited between 0 and runs),
  own_citations int not null check (own_citations >= 0),
  searched int not null check (searched between 0 and runs),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, prompt_version_id, engine_id, market_country),
  foreign key (client_id, site_id, prompt_id) references core.prompts (client_id, site_id, prompt_id)
);
comment on table rollup.answer_day is 'Numerators and denominators per site × local day × prompt version × engine × market (02 §5): rates are computed at read time with their intervals.';
comment on column rollup.answer_day.day is 'The run''s completed_at in the site''s timezone.';
comment on column rollup.answer_day.runs is 'Completed runs (succeeded or incomplete): every rate''s n.';
comment on column rollup.answer_day.runs_budget is 'Failed runs that never called the provider because the budget was reached.';
comment on column rollup.answer_day.mentioned is 'Runs whose answer mentions the brand (status mentioned).';
comment on column rollup.answer_day.cited is 'Runs with at least one cited URL on the site''s hosts.';
comment on column rollup.answer_day.own_citations is 'Cited entries on the site''s hosts (the citations metric).';

alter table rollup.answer_day enable row level security, force row level security;
create policy tenant on rollup.answer_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table rollup.citation_page_day (
  client_id uuid not null,
  site_id uuid not null,
  day date not null,
  page_id bigint not null,
  prompt_id uuid not null,
  engine_id text not null,
  platform_id text not null,
  citations int not null check (citations >= 1),
  runs int not null check (runs >= 1 and runs <= citations),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, day, page_id, prompt_id, engine_id),
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id)
) partition by range (day);
create index citation_page_day_page on rollup.citation_page_day (client_id, site_id, page_id, day);
comment on table rollup.citation_page_day is 'Per site × local day × page × prompt × engine: how often answers cited the page (is this page cited, and for which prompts).';
comment on column rollup.citation_page_day.citations is 'Cited entries pointing at the page.';
comment on column rollup.citation_page_day.runs is 'Runs citing the page at least once.';

alter table rollup.citation_page_day enable row level security, force row level security;
create policy tenant on rollup.citation_page_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Default partitions and the monthly ones -----------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'core.runs', 'raw.run_attempts', 'facts.responses', 'facts.citations', 'facts.mentions',
    'facts.mention_occurrences', 'rollup.citation_page_day'
  ] loop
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
