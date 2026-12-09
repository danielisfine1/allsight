-- reference
--
-- Global reference data (04 §5.1): platforms, sources, the AI crawler
-- registry, engines, LLM prices, decision categories and the metric catalog
-- with each metric's provenance per source (04 §12). No tenant, no RLS;
-- read-only for the app (every table revokes insert, update, delete from
-- app_rw). The rows below were printed by `npm run ref:sql -w server` from
-- server/src/reference.ts, crawlers/registry.ts and engine/prices.ts;
-- server/src/reference.test.ts checks the database still matches them. A
-- registry change is a new migration.

create table ref.platforms (
  platform_id text primary key check (platform_id ~ '^[a-z][a-z0-9_]*$'),
  name text not null
);
comment on table ref.platforms is 'The companies that operate AI systems: one dimension across crawlers, referrers and engines (contract C4).';

create table ref.sources (
  source_id text primary key,
  label text not null,
  provenance text not null check (provenance in ('measured', 'reported', 'sampled', 'estimated', 'ai_generated'))
);
comment on table ref.sources is 'Data sources (contract-for-ui §3) and their default provenance class.';

create table ref.crawlers (
  crawler_id text primary key,
  platform_id text not null references ref.platforms,
  token text not null,
  purpose text not null check (purpose in ('training', 'search_index', 'user_fetch', 'agent')),
  robots text not null check (robots in ('honours', 'may_ignore', 'unstated')),
  doc_url text,
  notes text,
  registry_version text not null
);
comment on table ref.crawlers is 'Known AI crawlers, fetchers and agents (server/src/crawlers/registry.ts).';
comment on column ref.crawlers.token is 'The robots.txt token, as the operator writes it.';
comment on column ref.crawlers.robots is 'What the operator says about robots.txt: honours, may_ignore (user-triggered fetchers), unstated.';
comment on column ref.crawlers.doc_url is 'The operator''s documentation; null when it publishes none.';
comment on column ref.crawlers.registry_version is 'The registry version the row came from (REGISTRY_VERSION).';

create table ref.crawler_ua_tokens (
  crawler_id text not null references ref.crawlers,
  ua_token text not null,
  primary key (crawler_id, ua_token)
);
comment on table ref.crawler_ua_tokens is 'Tokens that identify a crawler in a User-Agent header. A crawler with none is a robots.txt token only.';

create table ref.engines (
  engine_id text primary key,
  platform_id text not null references ref.platforms,
  label text not null,
  status text not null check (status in ('active', 'provider_terms', 'no_api', 'retired')),
  note text,
  version int check (version >= 1),
  provider text,
  model text,
  tool text,
  check ((status in ('active', 'retired')) = (version is not null and provider is not null and model is not null))
);
comment on table ref.engines is 'Answer engines: provider + model + grounding (02 §1), and the surfaces we can''t run, with why (D3).';
comment on column ref.engines.note is 'Why an engine isn''t available; null for engines we run.';
comment on column ref.engines.version is 'Bumped on any change to the request a run sends; null for engines we can''t run.';

create table ref.llm_prices (
  price_table_version text not null,
  provider text not null,
  model text not null,
  input_per_1m numeric(12, 6) not null,
  cached_input_per_1m numeric(12, 6) not null,
  cache_write_per_1m numeric(12, 6) not null,
  output_per_1m numeric(12, 6) not null,
  search_per_1k numeric(12, 6) not null,
  long_context_above_input_tokens int,
  long_context_input_multiplier numeric(6, 3),
  long_context_output_multiplier numeric(6, 3),
  source_url text not null,
  checked_on date not null,
  primary key (price_table_version, provider, model)
);
comment on table ref.llm_prices is 'Dated list prices runs are costed with (02 §8). A price change is a new price_table_version.';
comment on column ref.llm_prices.long_context_above_input_tokens is 'Above this many input tokens the request is billed at the multipliers; null when the model has no long-context price.';

create table ref.decision_categories (
  category_id text primary key,
  label text not null,
  default_metric_id text not null
);
comment on table ref.decision_categories is 'Default decision categories (04 §13).';
comment on column ref.decision_categories.default_metric_id is 'The metric a decision''s before/after uses when it names no expected outcome (06 §1).';

create table ref.metric_definitions (
  metric_id text not null,
  version int not null check (version >= 1),
  source_id text not null references ref.sources,
  provenance text not null check (provenance in ('measured', 'reported', 'sampled', 'estimated', 'ai_generated')),
  unit text not null check (unit in ('count', 'ratio', 'score')),
  default_qualifiers text[] not null,
  definition text not null,
  formula text,
  primary key (metric_id, version, source_id)
);
comment on table ref.metric_definitions is 'The metric catalog in data (04 §12): definition, unit and provenance class per metric × source. The API returns these.';
comment on column ref.metric_definitions.default_qualifiers is 'Qualifiers every series of this metric and source carries; data-dependent ones (low_n, provider_sampled) are added per series.';
comment on column ref.metric_definitions.formula is 'How a ratio or score is computed from stored parts; null for plain counts.';

revoke insert, update, delete on
  ref.platforms, ref.sources, ref.crawlers, ref.crawler_ua_tokens, ref.engines, ref.llm_prices,
  ref.decision_categories, ref.metric_definitions
  from app_rw;

-- Seed (npm run ref:sql -w server) ---------------------------------------

insert into ref.platforms (platform_id, name) values
  ('openai', 'OpenAI'),
  ('anthropic', 'Anthropic'),
  ('perplexity', 'Perplexity'),
  ('google', 'Google'),
  ('microsoft', 'Microsoft'),
  ('apple', 'Apple'),
  ('meta', 'Meta'),
  ('amazon', 'Amazon'),
  ('bytedance', 'ByteDance'),
  ('mistral', 'Mistral'),
  ('duckduckgo', 'DuckDuckGo'),
  ('you', 'You.com'),
  ('common_crawl', 'Common Crawl'),
  ('xai', 'xAI'),
  ('deepseek', 'DeepSeek');

insert into ref.sources (source_id, label, provenance) values
  ('logs', 'Cloudflare logs', 'measured'),
  ('cloudflare', 'Cloudflare analytics', 'reported'),
  ('cloudflare_config', 'Cloudflare settings', 'measured'),
  ('prompt_runs', 'API answers', 'sampled'),
  ('site_fetch', 'robots.txt fetch', 'measured'),
  ('ga4', 'Google Analytics 4', 'reported'),
  ('tag', 'Tracking tag', 'measured'),
  ('gsc', 'Search Console', 'reported'),
  ('bing', 'Bing Webmaster Tools', 'reported'),
  ('gsc_genai_import', 'Search Console AI import', 'reported'),
  ('bing_ai_import', 'Bing AI Performance import', 'reported');

insert into ref.crawlers (crawler_id, platform_id, token, purpose, robots, doc_url, notes, registry_version) values
  ('openai.gptbot', 'openai', 'GPTBot', 'training', 'honours', 'https://developers.openai.com/api/docs/bots', null, 'crawlers@2026-10-19'),
  ('openai.oai-searchbot', 'openai', 'OAI-SearchBot', 'search_index', 'honours', 'https://developers.openai.com/api/docs/bots', null, 'crawlers@2026-10-19'),
  ('openai.chatgpt-user', 'openai', 'ChatGPT-User', 'user_fetch', 'may_ignore', 'https://developers.openai.com/api/docs/bots', null, 'crawlers@2026-10-19'),
  ('anthropic.claudebot', 'anthropic', 'ClaudeBot', 'training', 'honours', 'https://support.claude.com/en/articles/8896518', null, 'crawlers@2026-10-19'),
  ('anthropic.claude-searchbot', 'anthropic', 'Claude-SearchBot', 'search_index', 'honours', 'https://support.claude.com/en/articles/8896518', null, 'crawlers@2026-10-19'),
  ('anthropic.claude-user', 'anthropic', 'Claude-User', 'user_fetch', 'honours', 'https://support.claude.com/en/articles/8896518', null, 'crawlers@2026-10-19'),
  ('perplexity.perplexitybot', 'perplexity', 'PerplexityBot', 'search_index', 'honours', 'https://docs.perplexity.ai/docs/resources/perplexity-crawlers', null, 'crawlers@2026-10-19'),
  ('perplexity.perplexity-user', 'perplexity', 'Perplexity-User', 'user_fetch', 'may_ignore', 'https://docs.perplexity.ai/docs/resources/perplexity-crawlers', null, 'crawlers@2026-10-19'),
  ('google.googlebot', 'google', 'Googlebot', 'search_index', 'honours', 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers', 'Also the crawler behind AI Overviews and AI Mode, which follow Googlebot''s rules, not Google-Extended.', 'crawlers@2026-10-19'),
  ('google.google-cloudvertexbot', 'google', 'Google-CloudVertexBot', 'search_index', 'honours', 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers', 'Crawls a site at its owner''s request to build Vertex AI agents.', 'crawlers@2026-10-19'),
  ('google.google-extended', 'google', 'Google-Extended', 'training', 'honours', 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers', 'robots.txt control token only (Gemini training and grounding); it has no user agent.', 'crawlers@2026-10-19'),
  ('google.google-agent', 'google', 'Google-Agent', 'agent', 'may_ignore', 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers', null, 'crawlers@2026-10-19'),
  ('google.google-gemininotebook', 'google', 'Google-GeminiNotebook', 'user_fetch', 'may_ignore', 'https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers', 'Google-NotebookLM is the former token, supported until August 2026.', 'crawlers@2026-10-19'),
  ('microsoft.bingbot', 'microsoft', 'bingbot', 'search_index', 'honours', 'https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0', 'The range file was last updated 2024-01-03; reverse DNS is the reliable check.', 'crawlers@2026-10-19'),
  ('apple.applebot', 'apple', 'Applebot', 'search_index', 'honours', 'https://support.apple.com/en-us/119829', 'Apple says the data may also help train its models; Applebot-Extended is the opt-out.', 'crawlers@2026-10-19'),
  ('apple.applebot-extended', 'apple', 'Applebot-Extended', 'training', 'honours', 'https://support.apple.com/en-us/119829', 'robots.txt control token only; it has no user agent.', 'crawlers@2026-10-19'),
  ('meta.meta-externalagent', 'meta', 'meta-externalagent', 'training', 'unstated', 'https://developers.facebook.com/docs/sharing/webmasters/web-crawlers', null, 'crawlers@2026-10-19'),
  ('meta.meta-webindexer', 'meta', 'meta-webindexer', 'search_index', 'unstated', 'https://developers.facebook.com/docs/sharing/webmasters/web-crawlers', null, 'crawlers@2026-10-19'),
  ('meta.meta-externalfetcher', 'meta', 'meta-externalfetcher', 'user_fetch', 'may_ignore', 'https://developers.facebook.com/docs/sharing/webmasters/web-crawlers', null, 'crawlers@2026-10-19'),
  ('amazon.amazonbot', 'amazon', 'Amazonbot', 'training', 'honours', 'https://developer.amazon.com/amazonbot', null, 'crawlers@2026-10-19'),
  ('amazon.amzn-searchbot', 'amazon', 'Amzn-SearchBot', 'search_index', 'honours', 'https://developer.amazon.com/amazonbot', null, 'crawlers@2026-10-19'),
  ('amazon.amzn-user', 'amazon', 'Amzn-User', 'user_fetch', 'may_ignore', 'https://developer.amazon.com/amazonbot', null, 'crawlers@2026-10-19'),
  ('bytedance.bytespider', 'bytedance', 'Bytespider', 'training', 'unstated', null, 'No operator documentation: a claim we can never verify.', 'crawlers@2026-10-19'),
  ('mistral.mistralai-user', 'mistral', 'MistralAI-User', 'user_fetch', 'unstated', 'https://docs.mistral.ai/robots', null, 'crawlers@2026-10-19'),
  ('mistral.mistralai-index', 'mistral', 'MistralAI-Index', 'search_index', 'unstated', 'https://docs.mistral.ai/robots', null, 'crawlers@2026-10-19'),
  ('mistral.mistralai-training', 'mistral', 'MistralAI-Training', 'training', 'unstated', 'https://docs.mistral.ai/robots', null, 'crawlers@2026-10-19'),
  ('duckduckgo.duckassistbot', 'duckduckgo', 'DuckAssistBot', 'user_fetch', 'honours', 'https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot', null, 'crawlers@2026-10-19'),
  ('you.youbot', 'you', 'YouBot', 'search_index', 'honours', 'https://you.com/docs/youbot.md', null, 'crawlers@2026-10-19'),
  ('common_crawl.ccbot', 'common_crawl', 'CCBot', 'training', 'honours', 'https://commoncrawl.org/ccbot', null, 'crawlers@2026-10-19');

insert into ref.crawler_ua_tokens (crawler_id, ua_token) values
  ('openai.gptbot', 'GPTBot'),
  ('openai.oai-searchbot', 'OAI-SearchBot'),
  ('openai.chatgpt-user', 'ChatGPT-User'),
  ('anthropic.claudebot', 'ClaudeBot'),
  ('anthropic.claude-searchbot', 'Claude-SearchBot'),
  ('anthropic.claude-user', 'Claude-User'),
  ('perplexity.perplexitybot', 'PerplexityBot'),
  ('perplexity.perplexity-user', 'Perplexity-User'),
  ('google.googlebot', 'Googlebot'),
  ('google.google-cloudvertexbot', 'Google-CloudVertexBot'),
  ('google.google-agent', 'Google-Agent'),
  ('google.google-gemininotebook', 'Google-GeminiNotebook'),
  ('google.google-gemininotebook', 'Google-NotebookLM'),
  ('microsoft.bingbot', 'bingbot'),
  ('apple.applebot', 'Applebot'),
  ('meta.meta-externalagent', 'meta-externalagent'),
  ('meta.meta-webindexer', 'meta-webindexer'),
  ('meta.meta-externalfetcher', 'meta-externalfetcher'),
  ('amazon.amazonbot', 'Amazonbot'),
  ('amazon.amzn-searchbot', 'Amzn-SearchBot'),
  ('amazon.amzn-user', 'Amzn-User'),
  ('bytedance.bytespider', 'Bytespider'),
  ('mistral.mistralai-user', 'MistralAI-User'),
  ('mistral.mistralai-index', 'MistralAI-Index'),
  ('mistral.mistralai-training', 'MistralAI-Training'),
  ('duckduckgo.duckassistbot', 'DuckAssistBot'),
  ('you.youbot', 'YouBot'),
  ('common_crawl.ccbot', 'CCBot');

insert into ref.engines (engine_id, platform_id, label, status, note, version, provider, model, tool) values
  ('openai.luna.search', 'openai', 'ChatGPT · GPT-6 Luna · web search', 'active', null, 1, 'openai', 'gpt-6-luna', 'web_search'),
  ('google.gemini.search', 'google', 'Gemini with Google Search', 'provider_terms', 'Gemini: not available. Google''s terms don''t allow storing or analysing answers grounded in Google Search.', null, null, null, null),
  ('microsoft.copilot', 'microsoft', 'Copilot', 'no_api', 'Copilot: no API. Bing''s AI Performance report can be imported as a CSV in a later release.', null, null, null, null);

insert into ref.llm_prices (price_table_version, provider, model, input_per_1m, cached_input_per_1m, cache_write_per_1m, output_per_1m, search_per_1k, long_context_above_input_tokens, long_context_input_multiplier, long_context_output_multiplier, source_url, checked_on) values
  ('llm_prices@2026-10-19', 'openai', 'gpt-6-luna', 0.1, 0.01, 0.125, 0.5, 10, 272000, 2, 1.5, 'https://developers.openai.com/api/docs/models/gpt-6-luna ; https://developers.openai.com/api/docs/pricing', '2026-10-19');

insert into ref.decision_categories (category_id, label, default_metric_id) values
  ('crawler_access', 'Crawler access / robots.txt', 'crawler_requests'),
  ('edge_permissions', 'AI crawler permissions at the edge', 'crawler_requests'),
  ('structured_data', 'Structured data', 'citation_rate'),
  ('new_content', 'New content', 'crawler_requests'),
  ('content_update', 'Content update', 'citation_rate'),
  ('technical_seo', 'Technical SEO', 'crawler_requests'),
  ('internal_linking', 'Internal linking', 'crawler_requests'),
  ('sitemap', 'Sitemap / llms.txt', 'crawler_requests'),
  ('migration', 'Site migration or redesign', 'crawler_requests'),
  ('off_site', 'Off-site / PR', 'mention_rate'),
  ('other', 'Other', 'mention_rate');

insert into ref.metric_definitions (metric_id, version, source_id, provenance, unit, default_qualifiers, definition, formula) values
  ('crawler_requests', 1, 'cloudflare', 'reported', 'count', array['unverified_bots_included']::text[], 'Requests by known AI crawlers and agents. Verified and unverified crawlers are counted separately.', null),
  ('crawler_requests', 1, 'logs', 'measured', 'count', array[]::text[], 'Requests by known AI crawlers and agents. Verified and unverified crawlers are counted separately.', null),
  ('crawler_urls_unique', 1, 'cloudflare', 'reported', 'count', array['unverified_bots_included']::text[], 'Distinct URLs AI crawlers fetched in the range. Not the sum of the daily counts.', null),
  ('crawler_urls_unique', 1, 'logs', 'measured', 'count', array[]::text[], 'Distinct URLs AI crawlers fetched in the range. Not the sum of the daily counts.', null),
  ('crawler_blocked', 1, 'cloudflare', 'reported', 'count', array['unverified_bots_included']::text[], 'Crawler requests refused with 401, 402, 403 or 429, or blocked at the edge.', null),
  ('crawler_blocked', 1, 'logs', 'measured', 'count', array[]::text[], 'Crawler requests refused with 401, 402, 403 or 429, or blocked at the edge.', null),
  ('runs', 1, 'prompt_runs', 'measured', 'count', array[]::text[], 'Prompt runs completed through the providers'' APIs.', null),
  ('mention_rate', 1, 'prompt_runs', 'sampled', 'ratio', array[]::text[], 'Share of runs whose answer names the brand or one of its aliases (rule-based match).', 'runs mentioning the brand ÷ completed runs'),
  ('citation_rate', 1, 'prompt_runs', 'sampled', 'ratio', array[]::text[], 'Share of runs that cite at least one URL on the site''s hosts. Retrieved-but-not-cited URLs don''t count.', 'runs with ≥1 cited own URL ÷ completed runs'),
  ('citations', 1, 'prompt_runs', 'sampled', 'count', array[]::text[], 'Citation entries pointing at the site''s URLs.', null),
  ('visibility_score', 1, 'prompt_runs', 'estimated', 'score', array[]::text[], 'A composite from 0 to 100: 0.6 × mention rate + 0.4 × citation rate (formula v1). Comparable only across the same engines and prompts.', '100 × mean over unbranded prompt × engine × market cells with ≥ 5 runs of (0.6 × mention_rate + 0.4 × citation_rate)'),
  ('ai_referral_sessions', 1, 'ga4', 'reported', 'count', array['delayed_source']::text[], 'Sessions whose entry referrer or UTM source is an AI platform.', null),
  ('ai_referral_sessions', 1, 'tag', 'measured', 'count', array[]::text[], 'Sessions whose entry referrer or UTM source is an AI platform.', null),
  ('ai_referral_share', 1, 'ga4', 'reported', 'ratio', array['delayed_source']::text[], 'AI-referred visits divided by all visits, both from the same source.', null),
  ('ai_referral_share', 1, 'tag', 'measured', 'ratio', array[]::text[], 'AI-referred visits divided by all visits, both from the same source.', null),
  ('ai_conversions', 1, 'ga4', 'reported', 'count', array['delayed_source']::text[], 'Key events (GA4) in AI-referred sessions.', null),
  ('ai_conversions', 1, 'tag', 'measured', 'count', array[]::text[], 'Key events (GA4) in AI-referred sessions.', null);
