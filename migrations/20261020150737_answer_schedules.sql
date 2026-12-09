-- answer schedules
--
-- W5-C: the AI testing engine, complete (02 §1, §3; D6, D7, D8).
--
-- Engines 2 and 3 (Claude Haiku 5.5 and Perplexity Sonar, both with web
-- search) and the two paid add-ons (chat-latest, Claude Sonnet 5.5), with a
-- new dated price table that covers all five (engine/prices.ts; the rows
-- come from npm run ref:sql -w server). Earlier price tables stay: a run
-- keeps the version it was costed with.
--
-- Schedules: a weekly prompt's day, and when its current active spell began
-- (a schedule only runs samples due after it, so a prompt created or resumed
-- at 15:00 starts with that afternoon's samples). A scheduled run batch is
-- one site's slot, one site-local day: unique, so the scheduler running twice
-- for a slot finds the batch it made (04 §6).

insert into ref.engines (engine_id, platform_id, label, status, note, version, provider, model, tool) values
  ('anthropic.haiku.search', 'anthropic', 'Claude · Haiku 5.5 · web search', 'active', null, 1, 'anthropic', 'claude-haiku-5-5', 'web_search_20250305'),
  ('perplexity.sonar.search', 'perplexity', 'Perplexity · Sonar · web search', 'active', null, 1, 'perplexity', 'perplexity/sonar', 'web_search'),
  ('openai.chatlatest.search', 'openai', 'ChatGPT (latest) · chat-latest · web search', 'active', null, 1, 'openai', 'chat-latest', 'web_search'),
  ('anthropic.sonnet.search', 'anthropic', 'Claude (Sonnet) · Sonnet 5.5 · web search', 'active', null, 1, 'anthropic', 'claude-sonnet-5-5', 'web_search_20250305');

insert into ref.llm_prices (price_table_version, provider, model, input_per_1m, cached_input_per_1m, cache_write_per_1m, output_per_1m, search_per_1k, long_context_above_input_tokens, long_context_input_multiplier, long_context_output_multiplier, source_url, checked_on) values
  ('llm_prices@2026-10-20', 'openai', 'gpt-6-luna', 0.1, 0.01, 0.125, 0.5, 10, 272000, 2, 1.5, 'https://developers.openai.com/api/docs/models/gpt-6-luna ; https://developers.openai.com/api/docs/pricing', '2026-10-20'),
  ('llm_prices@2026-10-20', 'openai', 'chat-latest', 5, 0.5, 5, 30, 10, null, null, null, 'https://developers.openai.com/api/docs/models/chat-latest ; https://developers.openai.com/api/docs/pricing', '2026-10-20'),
  ('llm_prices@2026-10-20', 'anthropic', 'claude-haiku-5-5', 0.1, 0.01, 0.125, 0.5, 10, 100000, 5, 5, 'https://platform.claude.com/docs/en/about-claude/pricing ; https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool', '2026-10-20'),
  ('llm_prices@2026-10-20', 'anthropic', 'claude-sonnet-5-5', 2, 0.1, 2.5, 10, 10, null, null, null, 'https://platform.claude.com/docs/en/about-claude/pricing ; https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool', '2026-10-20'),
  ('llm_prices@2026-10-20', 'perplexity', 'perplexity/sonar', 0.25, 0.0625, 0.25, 2.5, 2.5, null, null, null, 'https://docs.perplexity.ai/docs/agent-api/models ; https://docs.perplexity.ai/docs/getting-started/pricing', '2026-10-20');

alter table core.prompts
  add column weekday smallint not null default 1 check (weekday between 1 and 7),
  add column active_since timestamptz not null default now();
comment on column core.prompts.weekday is 'The ISO weekday (1 Monday … 7 Sunday, site time) a weekly prompt runs on; ignored for daily ones.';
comment on column core.prompts.active_since is 'When the prompt last became active (created or resumed): its schedule runs only samples due after this.';

alter table core.run_batches
  add column slot_day date,
  add constraint run_batches_slot check ((kind = 'schedule') = (slot_day is not null));
create unique index run_batches_slot_unique on core.run_batches (client_id, site_id, slot_day) where kind = 'schedule';
comment on column core.run_batches.slot_day is 'A scheduled batch''s slot: the site-local day its runs are spread across. Null for "run now".';

-- The hourly scheduler looks for sites with something to schedule across
-- tenants: ids only.
create function ops.scheduled_prompt_sites()
  returns table (client_id uuid, site_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select distinct p.client_id, p.site_id
      from core.prompts p
      join core.sites s on s.client_id = p.client_id and s.site_id = p.site_id
     where p.status = 'active' and s.archived_at is null
     order by 1, 2
  $$;
comment on function ops.scheduled_prompt_sites() is 'Sites (not archived) with at least one active prompt: ids only.';
revoke all on function ops.scheduled_prompt_sites() from public;
grant execute on function ops.scheduled_prompt_sites() to app_rw;
