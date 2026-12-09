// The ref tables still hold what the TypeScript registries say. A registry
// change (a crawler, an engine, a price, a metric definition) fails here
// until a new migration brings the database along (npm run ref:sql -w server
// prints the rows). Needs the workspace's Postgres, migrated.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import { ownerDatabase } from "./config.ts";
import { CRAWLERS, REGISTRY_VERSION } from "./crawlers/registry.ts";
import { PRICE_TABLE_VERSION, PRICES } from "./engine/prices.ts";
import { DECISION_CATEGORIES, ENGINE_ROWS, METRIC_DEFINITIONS, PLATFORMS, SOURCES } from "./reference.ts";

const owner = new pg.Client(ownerDatabase());
before(() => owner.connect());
after(() => owner.end());

const sorted = <T>(rows: T[]) => [...rows].map((r) => JSON.stringify(r)).sort();

test("platforms and sources", async () => {
  const platforms = await owner.query("select platform_id as id, name from ref.platforms");
  assert.deepEqual(sorted(platforms.rows), sorted(PLATFORMS));
  const sources = await owner.query("select source_id as id, label, provenance from ref.sources");
  assert.deepEqual(sorted(sources.rows), sorted(SOURCES));
});

test("the crawler registry, with its user-agent tokens", async () => {
  const crawlers = await owner.query(
    `select c.crawler_id as id, c.platform_id as platform, c.token, c.purpose, c.robots, c.doc_url as "docUrl", c.notes,
            c.registry_version as version,
            coalesce((select array_agg(t.ua_token order by t.ua_token) from ref.crawler_ua_tokens t where t.crawler_id = c.crawler_id), '{}') as tokens
       from ref.crawlers c`,
  );
  const expected = CRAWLERS.map((c) => ({
    id: c.id,
    platform: c.platform,
    token: c.token,
    purpose: c.purpose,
    robots: c.robots,
    docUrl: c.docUrl,
    notes: c.notes ?? null,
    version: REGISTRY_VERSION,
    tokens: [...c.uaTokens].sort(),
  }));
  assert.deepEqual(sorted(crawlers.rows), sorted(expected));
});

test("engines, prices and decision categories", async () => {
  const engines = await owner.query(
    "select engine_id as id, platform_id as platform, label, status, note, version, provider, model, tool from ref.engines",
  );
  assert.deepEqual(sorted(engines.rows), sorted(ENGINE_ROWS));
  const prices = await owner.query<{ provider: string; model: string; input: string; output: string; search: string; version: string }>(
    `select provider, model, input_per_1m::float8 as input, output_per_1m::float8 as output, search_per_1k::float8 as search,
            price_table_version as version from ref.llm_prices where price_table_version = $1`,
    // Earlier price tables stay: runs keep the version they were costed with.
    [PRICE_TABLE_VERSION],
  );
  assert.deepEqual(
    sorted(prices.rows),
    sorted(PRICES.map((p) => ({ provider: p.provider, model: p.model, input: p.input, output: p.output, search: p.searchPer1k, version: PRICE_TABLE_VERSION }))),
  );
  const categories = await owner.query("select category_id as id, label, default_metric_id as \"defaultMetric\" from ref.decision_categories");
  assert.deepEqual(sorted(categories.rows), sorted(DECISION_CATEGORIES));
});

test("the metric catalog: definition and provenance per metric and source", async () => {
  const { rows } = await owner.query(
    `select metric_id as metric, version, source_id as source, provenance, unit, default_qualifiers as qualifiers, definition, formula
       from ref.metric_definitions`,
  );
  assert.deepEqual(sorted(rows), sorted(METRIC_DEFINITIONS));
});
