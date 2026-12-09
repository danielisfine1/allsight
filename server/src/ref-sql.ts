// Prints the INSERTs that seed the ref tables from the TypeScript registries
// (reference.ts, crawlers/registry.ts, engine/prices.ts). The reference
// migration holds this output; when a registry changes, put its new rows in a
// new migration (reference.test.ts fails until the database matches).
//   npm run ref:sql -w server

import { CRAWLERS, REGISTRY_VERSION } from "./crawlers/registry.ts";
import { PRICE_TABLE_VERSION, PRICES } from "./engine/prices.ts";
import { DECISION_CATEGORIES, ENGINE_ROWS, METRIC_DEFINITIONS, PLATFORMS, SOURCES } from "./reference.ts";

/** A SQL literal: null, a number, a quoted string, or a text[] for a string array. */
function literal(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `array[${value.map(literal).join(", ")}]::text[]`;
  return `'${String(value).replaceAll("'", "''")}'`;
}

function insert(table: string, columns: string[], rows: unknown[][]): string {
  const values = rows.map((row) => `  (${row.map(literal).join(", ")})`).join(",\n");
  return `insert into ${table} (${columns.join(", ")}) values\n${values};\n`;
}

function referenceSql(): string {
  return [
    insert("ref.platforms", ["platform_id", "name"], PLATFORMS.map((p) => [p.id, p.name])),
    insert("ref.sources", ["source_id", "label", "provenance"], SOURCES.map((s) => [s.id, s.label, s.provenance])),
    insert(
      "ref.crawlers",
      ["crawler_id", "platform_id", "token", "purpose", "robots", "doc_url", "notes", "registry_version"],
      CRAWLERS.map((c) => [c.id, c.platform, c.token, c.purpose, c.robots, c.docUrl, c.notes ?? null, REGISTRY_VERSION]),
    ),
    insert(
      "ref.crawler_ua_tokens",
      ["crawler_id", "ua_token"],
      CRAWLERS.flatMap((c) => c.uaTokens.map((token) => [c.id, token])),
    ),
    insert(
      "ref.engines",
      ["engine_id", "platform_id", "label", "status", "note", "version", "provider", "model", "tool"],
      ENGINE_ROWS.map((e) => [e.id, e.platform, e.label, e.status, e.note, e.version, e.provider, e.model, e.tool]),
    ),
    insert(
      "ref.llm_prices",
      [
        "price_table_version", "provider", "model", "input_per_1m", "cached_input_per_1m", "cache_write_per_1m", "output_per_1m",
        "search_per_1k", "long_context_above_input_tokens", "long_context_input_multiplier", "long_context_output_multiplier",
        "source_url", "checked_on",
      ],
      PRICES.map((p) => [
        PRICE_TABLE_VERSION, p.provider, p.model, p.input, p.cachedInput, p.cacheWrite, p.output, p.searchPer1k,
        p.longContext?.aboveInputTokens ?? null, p.longContext?.inputMultiplier ?? null, p.longContext?.outputMultiplier ?? null,
        p.sourceUrl, p.checkedOn,
      ]),
    ),
    insert(
      "ref.decision_categories",
      ["category_id", "label", "default_metric_id"],
      DECISION_CATEGORIES.map((c) => [c.id, c.label, c.defaultMetric]),
    ),
    insert(
      "ref.metric_definitions",
      ["metric_id", "version", "source_id", "provenance", "unit", "default_qualifiers", "definition", "formula"],
      METRIC_DEFINITIONS.map((d) => [d.metric, d.version, d.source, d.provenance, d.unit, d.qualifiers, d.definition, d.formula]),
    ),
  ].join("\n");
}

process.stdout.write(referenceSql());
