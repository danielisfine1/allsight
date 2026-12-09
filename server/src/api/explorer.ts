// The Explorer (W5-F; uiux 05 §2.2, §5, §7, 10 W3; backend 03 §3.7):
// POST /internal/explorer/query, the server half of lib/data explore(). Any
// metric by up to two dimensions over time, with a comparison period, from
// one read-only snapshot, reading rollups (and the readiness facts the
// Readiness screen reads) only. The metrics and the dimensions each source
// records are in explorer-metrics.ts.
//
//   series       per metric, one per combination of the breakdown's values,
//                ordered by total; the top N (7 by default, at most 12) are
//                charted and the rest fold into one "All others" series,
//                aggregated from their rows (C7), so non-additive metrics
//                (distinct pages, rates, the score) are recomputed, never
//                summed. Up to 100 series per metric are returned for the
//                table; `truncated` says when there were more. A competitor's
//                mention rate is always per entity, and has no "All others"
//                (one run can name several competitors).
//   sources      crawler metrics read one crawler source, the site's primary
//                (logs once they hold a day, else Cloudflare) or the one
//                asked for, never both added up (C5). Prompt-run metrics read
//                the answer rollups, readiness metrics AllSight's site fetch.
//   filters      a filter on a dimension a metric's source doesn't record is
//                ignored for that metric and named in its unsupportedFilters
//                (ignore_and_flag). A breakdown a metric can't use is a 400:
//                the UI offers only the ones every chosen metric records.
//                Crawler requests that failed verification (spoofed user
//                agents) are left out unless a verification filter asks for
//                them, as everywhere else.
//   days         crawler days are known when the source covered them (no gap:
//                then no rows is a true zero); prompt-run days when runs
//                completed for the series' platform, engine, prompt and
//                market; readiness days when the checks ran. Unknown days are
//                gaps with a reason, or simply days nothing ran.
//   rates        k of n with a Wilson interval per point; a range's sampled
//                total pooled over prompts with the prompt-cluster bootstrap
//                (answers/stats.ts). n is the completed runs in
//                rollup.answer_day for the series' platform, engine, prompt
//                and market, whatever else it is keyed by.
//   states       readiness checks and page scores are states, not flows: a
//                bucket's value is its last checked day's.

import { performance } from "node:perf_hooks";
import { CRAWLERS } from "../crawlers/registry.ts";
import { invalid, uuid, type Body, type Route } from "../http.ts";
import { pooled } from "../answers/stats.ts";
import { ENGINE_ROWS, PLATFORMS } from "../reference.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import type {
  Delta,
  ExplorerDimension,
  ExplorerFilter,
  ExplorerFilterDimension,
  ExplorerMetricId,
  ExplorerMetricInfo,
  ExplorerQuery,
  ExplorerResponse,
  ExplorerSeries,
  ExplorerSeriesKey,
  Filter,
  Gap,
  GapReason,
  IsoDate,
  Point,
  Qualifier,
  SourceStatus,
  Total,
} from "./contract.ts";
import { addDays, bucketsOf, diffDays, isIsoDate, nextBucket } from "./dates.ts";
import {
  AREAS,
  CHECK_TITLES,
  FAMILIES,
  METRIC_IDS,
  METRICS,
  RUN_DIMS,
  dimensionsOf,
  familyOf,
  metricSpec,
  provenanceOf,
  sourceOf,
  supports,
  type Family,
  type MetricSpec,
} from "./explorer-metrics.ts";
import { explorerRows } from "./explorer-rows.ts";
import { deleteView, listViews, saveView } from "./explorer-views.ts";
import { explorerValues } from "./explorer-values.ts";
import { folderClause } from "./query.ts";
import { crawlerSource, crawlerStatus, siteInfo, sourceStatuses, type SiteInfo, type Statuses } from "./sources.ts";
import { proportionsDiffer, wilson } from "./stats.ts";

export const DIMENSIONS: ExplorerDimension[] = [
  "platform", "crawler", "crawler_purpose", "verification", "status_class", "page", "folder",
  "engine", "prompt", "market", "entity", "cited_domain", "citation_owner", "check", "check_area", "check_status",
];
export const FILTER_DIMENSIONS: ExplorerFilterDimension[] = [...DIMENSIONS, "country", "device"];

const MAX_DAYS = 800;
const MAX_METRICS = 4;
/** Series per metric in an answer: the table's rows. */
const MAX_SERIES = 100;
/** More rows than this from one metric's read: ask for a narrower query. */
const MAX_ROWS = 250_000;

// ---- input ----------------------------------------------------------------

export function parseFilters(value: unknown): ExplorerFilter[] {
  const filters = value ?? [];
  if (!Array.isArray(filters) || filters.length > 16) throw invalid("filters must be a list of { dim, op, values }.");
  for (const f of filters as ExplorerFilter[]) {
    if (!f || !FILTER_DIMENSIONS.includes(f.dim) || (f.op !== "in" && f.op !== "not_in") || !Array.isArray(f.values) || !f.values.length || f.values.length > 200) {
      throw invalid(`Each filter is { dim, op: in | not_in, values: [...] }, dim one of ${FILTER_DIMENSIONS.join(", ")}.`);
    }
    if (f.values.some((v) => typeof v !== "string" || !v || v.length > 500)) throw invalid("Filter values are strings.");
    if (f.dim === "folder" && f.values.some((v) => !v.startsWith("/"))) throw invalid('Folder filters are paths, such as "/blog/".');
    if (f.dim === "page" && f.values.some((v) => !/^\d+$/.test(v))) throw invalid("Page filters are page ids.");
    if (f.dim === "prompt" && f.values.some((v) => !/^[0-9a-f-]{36}$/i.test(v))) throw invalid("Prompt filters are prompt ids.");
  }
  return filters as ExplorerFilter[];
}

export function parseExplorerQuery(body: Body): ExplorerQuery {
  const siteId = uuid(body, "siteId");
  const metrics = body.metrics;
  if (!Array.isArray(metrics) || !metrics.length || metrics.length > MAX_METRICS || new Set(metrics).size !== metrics.length) {
    throw invalid(`metrics must list 1–${MAX_METRICS} different metric ids.`);
  }
  if (metrics.some((m) => typeof m !== "string" || !METRIC_IDS.includes(m as ExplorerMetricId))) throw invalid(`metrics are ids: ${METRIC_IDS.join(", ")}.`);
  const breakdown = body.breakdown ?? [];
  if (!Array.isArray(breakdown) || breakdown.length > 2 || new Set(breakdown).size !== breakdown.length || breakdown.some((d) => !DIMENSIONS.includes(d as ExplorerDimension))) {
    throw invalid(`breakdown lists up to two different dimensions: ${DIMENSIONS.join(", ")}.`);
  }
  const filters = parseFilters(body.filters);
  const range = body.range as { from?: unknown; to?: unknown } | undefined;
  if (!range || !isIsoDate(range.from) || !isIsoDate(range.to) || range.from > range.to) throw invalid("range must be { from, to } dates, from first.");
  if (diffDays(range.from, range.to) >= MAX_DAYS) throw invalid(`range is limited to ${MAX_DAYS} days.`);
  const c = body.compare as { from?: unknown; to?: unknown; mode?: unknown } | null | undefined;
  let compare: ExplorerQuery["compare"] = null;
  if (c) {
    if (!isIsoDate(c.from) || !isIsoDate(c.to) || c.from > c.to || !["previous_period", "previous_year", "custom"].includes(c.mode as string)) {
      throw invalid("compare is null or { from, to, mode: previous_period | previous_year | custom }.");
    }
    if (diffDays(c.from, c.to) >= MAX_DAYS) throw invalid(`compare is limited to ${MAX_DAYS} days.`);
    compare = { from: c.from, to: c.to, mode: c.mode as "previous_period" | "previous_year" | "custom" };
  }
  const grain = body.grain ?? "day";
  if (grain !== "day" && grain !== "week" && grain !== "month") throw invalid("grain is day, week or month.");
  const source = body.crawlerSource;
  if (source !== undefined && source !== "logs" && source !== "cloudflare") throw invalid("crawlerSource is logs or cloudflare.");
  const top = body.top ?? 7;
  if (typeof top !== "number" || !Number.isInteger(top) || top < 1 || top > 12) throw invalid("top is 1–12.");

  const query: ExplorerQuery = {
    siteId,
    metrics: metrics as ExplorerMetricId[],
    breakdown: breakdown as ExplorerDimension[],
    filters,
    range: { from: range.from, to: range.to },
    compare,
    grain,
    ...(source ? { crawlerSource: source } : {}),
    top,
  };
  for (const id of query.metrics) {
    const spec = metricSpec(id);
    if (spec.unavailable) continue;
    const dims = dimsOf(spec, query.breakdown);
    const family = familyOf(spec, new Set([...dims, ...filters.map((f) => f.dim)]));
    for (const dim of query.breakdown) {
      if (!supports(spec, family, dim)) throw invalid(`${id} can't be broken down by ${dim}: its source doesn't record it.`);
    }
    if (dims.length > 2) throw invalid(`${id} is always per ${spec.implicit}: break it down by one more dimension at most.`);
  }
  return query;
}

/** The dimensions a metric's series are keyed by: its implicit one first, then the breakdown. */
function dimsOf(spec: MetricSpec, breakdown: ExplorerDimension[]): ExplorerDimension[] {
  return spec.implicit && !breakdown.includes(spec.implicit) ? [spec.implicit, ...breakdown] : breakdown;
}

// ---- reading ----------------------------------------------------------------

/** One grouped row: a day, the key's values, and what the metric adds up. */
type Row = { day: IsoDate; key: string; prompt: string | null; item: string | null; v: number; k: number; n: number; sampled: boolean; unverified: boolean };

type Den = { runs: number; failed: number; budget: number; byPrompt: Map<string, number> };

type Read = {
  family: Family;
  dims: ExplorerDimension[];
  /** key → day → rows. */
  rows: Map<string, Map<IsoDate, Row[]>>;
  /** key → its values. */
  keys: Map<string, ExplorerSeriesKey>;
  /** Prompt-run families: day → denominator key → runs. */
  den: Map<IsoDate, Map<string, Den>> | null;
  /** The dimensions denominators are keyed by. */
  denDims: ExplorerDimension[];
  /** Crawl: each day's coverage; readiness and scores: the days checked. */
  coverage: Map<IsoDate, { state: "final" | "partial" | "gap"; reason: GapReason | null }> | null;
  checked: Set<IsoDate> | null;
  historyFrom: IsoDate | null;
};

const keyString = (values: string[]) => JSON.stringify(values);

/** SQL for one filter on an expression. */
function filterSql(f: ExplorerFilter, expr: string, params: unknown[]): string {
  params.push(f.values);
  return f.op === "in" ? `and ${expr} = any($${params.length}::text[])` : `and not (${expr} = any($${params.length}::text[]))`;
}

/** Joins the expressions need, by the aliases they use. */
function joinsFor(family: Family, exprs: string[]): string {
  const spec = FAMILIES[family];
  return Object.entries(spec.joins)
    .filter(([alias]) => exprs.some((e) => e.includes(`${alias}.`)))
    .map(([, join]) => join)
    .join(" ");
}

/** The filters a metric read from a family applies; the rest are flagged. */
function applicable(spec: MetricSpec, family: Family, filters: ExplorerFilter[]) {
  const applied = filters.filter((f) => supports(spec, family, f.dim));
  const unsupported = [...new Set(filters.filter((f) => !applied.includes(f)).map((f) => f.dim))];
  return { applied, unsupported };
}

const failedIncluded = (filters: ExplorerFilter[]) => filters.some((f) => f.dim === "verification" && f.op === "in" && f.values.includes("failed"));

async function readRows(
  tx: Tx,
  site: SiteInfo,
  spec: MetricSpec,
  family: Family,
  dims: ExplorerDimension[],
  filters: ExplorerFilter[],
  range: { from: IsoDate; to: IsoDate },
  crawl: "logs" | "cloudflare",
): Promise<Pick<Read, "rows" | "keys">> {
  const fam = FAMILIES[family];
  const params: unknown[] = [site.clientId, site.siteId, range.from, range.to];
  const alias = fam.from.split(" ")[1]!;
  const keyExprs = dims.map((d) => fam.dims[d]!);
  const conditions: string[] = [];
  const used = [...keyExprs];
  for (const f of filters) {
    if (f.dim === "folder") {
      conditions.push(folderClause([f as Filter], params));
      used.push("p.path");
    } else {
      const expr = fam.dims[f.dim as ExplorerDimension]!;
      conditions.push(filterSql(f, expr, params));
      used.push(expr);
    }
  }
  if (family === "crawl") {
    params.push(crawl);
    conditions.push(`and r.source = $${params.length}`);
    if (!spec.includesFailed && !failedIncluded(filters)) conditions.push("and r.verification <> 'failed'");
  }
  if (spec.where) conditions.push(`and ${spec.where}`);
  if (spec.narrow && !dims.includes(spec.narrow.dim) && !filters.some((f) => f.dim === spec.narrow!.dim)) conditions.push(`and ${spec.narrow.where}`);
  const sum = (sql: string | undefined) => (sql ? `coalesce(sum(${sql}), 0)::float8` : "0::float8");
  const v = spec.kind === "state" ? (spec.mean ? sum(spec.v) : "count(*)::float8") : sum(spec.v);
  const n = spec.kind === "state" && spec.mean ? "count(*)::float8" : sum(spec.n);
  const prompt = fam.prompt ?? "null::text";
  const item = spec.item ?? "null::text";
  const flags = family === "crawl" ? "bool_or(r.sampled) as sampled, bool_or(r.verification = 'unverified') as unverified" : "false as sampled, false as unverified";
  const { rows } = await tx.query<{ day: string; key: string[]; prompt: string | null; item: string | null; v: number; k: number; n: number; sampled: boolean; unverified: boolean }>(
    `select ${fam.day}::text as day, array[${keyExprs.map((e) => `(${e})::text`).join(", ")}]::text[] as key, ${prompt} as prompt, ${item} as item,
            ${v} as v, ${sum(spec.k)} as k, ${n} as n, ${flags}
       from ${fam.from} ${joinsFor(family, used)}
      where ${alias}.client_id = $1 and ${alias}.site_id = $2 and ${fam.day} between $3 and $4 ${conditions.join(" ")}
      group by 1, 2, 3, 4
      limit ${MAX_ROWS + 1}`,
    params,
  );
  if (rows.length > MAX_ROWS) throw invalid("This query reads too many rows: narrow the range, add a filter or break it down by fewer values.");
  const byKey = new Map<string, Map<IsoDate, Row[]>>();
  const keys = new Map<string, ExplorerSeriesKey>();
  for (const r of rows) {
    const values = r.key.map((x) => x ?? "unidentified");
    const key = keyString(values);
    if (!keys.has(key)) keys.set(key, Object.fromEntries(dims.map((d, i) => [d, values[i]])) as ExplorerSeriesKey);
    let days = byKey.get(key);
    if (!days) byKey.set(key, (days = new Map()));
    const list = days.get(r.day) ?? [];
    list.push({ day: r.day, key, prompt: r.prompt, item: r.item, v: r.v, k: r.k, n: r.n, sampled: r.sampled, unverified: r.unverified });
    days.set(r.day, list);
  }
  return { rows: byKey, keys };
}

/** Completed and failed runs per day, keyed by the run dimensions a series has: the n of a rate, and which days are known. */
async function readDenominators(tx: Tx, site: SiteInfo, denDims: ExplorerDimension[], filters: ExplorerFilter[], range: { from: IsoDate; to: IsoDate }) {
  const fam = FAMILIES.answers;
  const params: unknown[] = [site.clientId, site.siteId, range.from, range.to];
  const conditions = filters.filter((f) => RUN_DIMS.includes(f.dim as ExplorerDimension)).map((f) => filterSql(f, fam.dims[f.dim as ExplorerDimension]!, params));
  const { rows } = await tx.query<{ day: string; key: string[]; prompt: string; runs: number; failed: number; budget: number }>(
    `select a.day::text as day, array[${denDims.map((d) => `(${fam.dims[d]})::text`).join(", ")}]::text[] as key, a.prompt_id::text as prompt,
            sum(a.runs)::int as runs, sum(a.runs_failed)::int as failed, sum(a.runs_budget)::int as budget
       from rollup.answer_day a
      where a.client_id = $1 and a.site_id = $2 and a.day between $3 and $4 ${conditions.join(" ")}
      group by 1, 2, 3`,
    params,
  );
  const den = new Map<IsoDate, Map<string, Den>>();
  for (const r of rows) {
    let byKey = den.get(r.day);
    if (!byKey) den.set(r.day, (byKey = new Map()));
    const key = keyString(r.key);
    const d = byKey.get(key) ?? { runs: 0, failed: 0, budget: 0, byPrompt: new Map() };
    d.runs += r.runs;
    d.failed += r.failed;
    d.budget += r.budget;
    d.byPrompt.set(r.prompt, (d.byPrompt.get(r.prompt) ?? 0) + r.runs);
    byKey.set(key, d);
  }
  return den;
}

async function readCoverage(tx: Tx, site: SiteInfo, crawl: "logs" | "cloudflare", range: { from: IsoDate; to: IsoDate }) {
  const { rows } = await tx.query<{ day: string; state: "final" | "partial" | "gap"; reason: GapReason | null }>(
    `select day::text as day, state, reason from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source = $5 and day between $3 and $4`,
    [site.clientId, site.siteId, range.from, range.to, crawl],
  );
  return new Map(rows.map((c) => [c.day, { state: c.state, reason: c.reason }]));
}

async function historyFrom(tx: Tx, site: SiteInfo, family: Family, crawl: "logs" | "cloudflare"): Promise<IsoDate | null> {
  const params: unknown[] = [site.clientId, site.siteId];
  let sql = "select min(day)::text as day from rollup.answer_day where client_id = $1 and site_id = $2 and (runs > 0 or runs_failed > 0)";
  if (family === "crawl") {
    sql = "select min(day)::text as day from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3 and state <> 'gap'";
    params.push(crawl);
  }
  if (family === "readiness") sql = "select min(day)::text as day from facts.readiness_checks where client_id = $1 and site_id = $2";
  if (family === "scores") sql = "select min(day)::text as day from facts.page_scores where client_id = $1 and site_id = $2";
  const { rows } = await tx.query<{ day: string | null }>(sql, params);
  return rows[0]?.day ?? null;
}

async function readChecked(tx: Tx, site: SiteInfo, family: Family, range: { from: IsoDate; to: IsoDate }) {
  const table = family === "readiness" ? "facts.readiness_checks" : "facts.page_scores";
  const { rows } = await tx.query<{ day: string }>(`select distinct day::text as day from ${table} where client_id = $1 and site_id = $2 and day between $3 and $4`, [
    site.clientId,
    site.siteId,
    range.from,
    range.to,
  ]);
  return new Set(rows.map((r) => r.day));
}

async function read(
  tx: Tx,
  site: SiteInfo,
  spec: MetricSpec,
  family: Family,
  dims: ExplorerDimension[],
  filters: ExplorerFilter[],
  range: { from: IsoDate; to: IsoDate },
  crawl: "logs" | "cloudflare",
  history: IsoDate | null,
): Promise<Read> {
  const { rows, keys } = await readRows(tx, site, spec, family, dims, filters, range, crawl);
  const runs = FAMILIES[family].runs;
  const denDims = runs ? dims.filter((d) => RUN_DIMS.includes(d) && d in FAMILIES[family].dims) : [];
  return {
    family,
    dims,
    rows,
    keys,
    den: runs ? await readDenominators(tx, site, denDims, filters.filter((f) => f.dim in FAMILIES[family].dims), range) : null,
    denDims,
    coverage: family === "crawl" ? await readCoverage(tx, site, crawl, range) : null,
    checked: family === "readiness" || family === "scores" ? await readChecked(tx, site, family, range) : null,
    historyFrom: history,
  };
}

// ---- aggregation ------------------------------------------------------------

type Acc = {
  v: number;
  k: number;
  n: number;
  items: Set<string>;
  cells: Map<string, { runs: number; mentioned: number; cited: number }>;
  /** Per prompt k of n, for a pooled interval. */
  prompts: Map<string, { k: number; n: number }>;
  failed: number;
  budget: number;
  sampled: boolean;
  unverified: boolean;
  /** state metrics: the last day with data. */
  day: IsoDate | null;
};

const emptyAcc = (): Acc => ({ v: 0, k: 0, n: 0, items: new Set(), cells: new Map(), prompts: new Map(), failed: 0, budget: 0, sampled: false, unverified: false, day: null });

/** A series is one key, or "All others": several keys of one metric. */
type Members = { keys: string[]; den: string[] };

function denOf(read: Read, day: IsoDate, members: Members): Den {
  const total: Den = { runs: 0, failed: 0, budget: 0, byPrompt: new Map() };
  const byKey = read.den?.get(day);
  if (!byKey) return total;
  for (const key of members.den) {
    const d = byKey.get(key);
    if (!d) continue;
    total.runs += d.runs;
    total.failed += d.failed;
    total.budget += d.budget;
    for (const [p, n] of d.byPrompt) total.byPrompt.set(p, (total.byPrompt.get(p) ?? 0) + n);
  }
  return total;
}

function known(read: Read, day: IsoDate, members: Members): boolean {
  if (read.coverage) return (read.coverage.get(day)?.state ?? "gap") !== "gap";
  if (read.checked) return read.checked.has(day);
  const d = denOf(read, day, members);
  return d.runs + d.failed > 0;
}

function aggregate(spec: MetricSpec, read: Read, days: IsoDate[], members: Members): Acc {
  const acc = emptyAcc();
  if (spec.kind === "state") {
    // A state: the last checked day of the set.
    const day = [...days].sort().at(-1);
    if (!day) return acc;
    acc.day = day;
    for (const key of members.keys) {
      for (const r of read.rows.get(key)?.get(day) ?? []) {
        acc.v += r.v;
        acc.n += r.n;
      }
    }
    return acc;
  }
  const denRates = spec.kind === "rate" && !spec.n;
  for (const day of days) {
    if (read.den) {
      const d = denOf(read, day, members);
      acc.failed += d.failed;
      acc.budget += d.budget;
      if (denRates) {
        acc.n += d.runs;
        for (const [p, n] of d.byPrompt) {
          const c = acc.prompts.get(p) ?? { k: 0, n: 0 };
          c.n += n;
          acc.prompts.set(p, c);
        }
      }
    }
    for (const key of members.keys) {
      for (const r of read.rows.get(key)?.get(day) ?? []) {
        acc.v += r.v;
        acc.k += r.k;
        if (!denRates) acc.n += r.n;
        if (r.item !== null && spec.kind === "unique") acc.items.add(r.item);
        if (r.item !== null && spec.kind === "score") {
          const cell = acc.cells.get(r.item) ?? { runs: 0, mentioned: 0, cited: 0 };
          cell.runs += r.n;
          cell.mentioned += r.k;
          cell.cited += r.v;
          acc.cells.set(r.item, cell);
        }
        if (r.prompt !== null) {
          const c = acc.prompts.get(r.prompt) ?? { k: 0, n: 0 };
          c.k += r.k;
          if (!denRates) c.n += r.n;
          acc.prompts.set(r.prompt, c);
        }
        acc.sampled ||= r.sampled;
        acc.unverified ||= r.unverified;
      }
    }
  }
  return acc;
}

/** Cells with at least 5 runs count towards the score (02 §5.6), as in the universal query. */
const scoredCells = (acc: Acc) => [...acc.cells.values()].filter((c) => c.runs >= 5);

function valueOf(spec: MetricSpec, acc: Acc): number | null {
  switch (spec.kind) {
    case "count":
      return acc.v;
    case "unique":
      return acc.items.size;
    case "ratio":
    case "rate":
      return acc.n > 0 ? acc.k / acc.n : null;
    case "mean":
      return acc.n > 0 ? acc.v / acc.n : null;
    case "score": {
      const cells = scoredCells(acc);
      if (!cells.length) return null;
      return (100 * cells.reduce((s, c) => s + 0.6 * (c.mentioned / c.runs) + 0.4 * (c.cited / c.runs), 0)) / cells.length;
    }
    case "state":
      if (!acc.day) return null;
      return spec.mean ? (acc.n > 0 ? acc.v / acc.n : null) : acc.v;
  }
}

const sampledRate = (spec: MetricSpec) => (spec.kind === "rate" || spec.kind === "ratio") && spec.provenance === "sampled";

function pointOf(spec: MetricSpec, t: IsoDate, v: number, acc: Acc): Point {
  const point: Point = { t, v };
  if (spec.kind === "rate" || spec.kind === "ratio") {
    Object.assign(point, { k: acc.k, n: acc.n });
    if (sampledRate(spec)) Object.assign(point, wilson(acc.k, acc.n));
  }
  if (spec.kind === "mean") point.n = acc.n;
  return point;
}

function totalOf(spec: MetricSpec, acc: Acc): Total {
  const v = valueOf(spec, acc) ?? 0;
  if (spec.kind === "mean") return { v, n: acc.n };
  if (spec.kind !== "rate" && spec.kind !== "ratio") return { v };
  if (!sampledRate(spec)) return { v, k: acc.k, n: acc.n };
  // Pooled over prompts: prompts aren't independent coin flips (02 §3.3).
  const rate = pooled([...acc.prompts.values()]);
  return { v, k: acc.k, n: acc.n, lo: rate.lo, hi: rate.hi, method: rate.method };
}

// ---- series -----------------------------------------------------------------

type Built = { points: Point[]; gaps: Gap[]; buckets: Array<{ days: IsoDate[]; partial: boolean; point: boolean }>; total: Acc; known: IsoDate[] };

function gapReason(read: Read, day: IsoDate, members: Members): GapReason | null {
  if (read.coverage) {
    const c = read.coverage.get(day);
    if (c?.state === "gap") return c.reason;
    if (!read.historyFrom || day < read.historyFrom) return "before_history";
    return "source_delay";
  }
  if (!read.historyFrom || day < read.historyFrom) return "before_history";
  if (read.den) {
    // A day whose only runs never reached the provider: the budget ran out.
    const d = denOf(read, day, members);
    if (d.runs === 0 && d.budget > 0) return "budget_exhausted";
  }
  return null;
}

function mergeGaps(days: Array<{ day: IsoDate; reason: GapReason }>): Gap[] {
  const gaps: Gap[] = [];
  for (const { day, reason } of days) {
    const last = gaps.at(-1);
    if (last && last.reason === reason && addDays(last.to, 1) === day) last.to = day;
    else gaps.push({ from: day, to: day, reason });
  }
  return gaps;
}

function build(spec: MetricSpec, read: Read, members: Members, range: { from: IsoDate; to: IsoDate }, grain: ExplorerQuery["grain"], today: IsoDate): Built {
  const points: Point[] = [];
  const gapDays: Array<{ day: IsoDate; reason: GapReason }> = [];
  const buckets: Built["buckets"] = [];
  const knownDays: IsoDate[] = [];
  for (const bucket of bucketsOf(range.from, range.to, grain)) {
    let partial = bucket.from !== bucket.start || bucket.to !== addDays(nextBucket(bucket.start, grain), -1);
    const days: IsoDate[] = [];
    for (let day = bucket.from; day <= bucket.to; day = addDays(day, 1)) {
      if (day > today) {
        partial = true;
        continue;
      }
      if (known(read, day, members)) {
        days.push(day);
        if (day === today || read.coverage?.get(day)?.state === "partial") partial = true;
        continue;
      }
      const reason = gapReason(read, day, members);
      if (reason) {
        gapDays.push({ day, reason });
        partial = true;
      }
    }
    knownDays.push(...days);
    const acc = aggregate(spec, read, days, members);
    if (read.den) {
      const runs = days.reduce((s, day) => {
        const d = denOf(read, day, members);
        return s + d.runs + d.failed;
      }, 0);
      if (runs > 0 && acc.failed / runs > 0.2) partial = true;
    }
    const v = days.length ? valueOf(spec, acc) : null;
    buckets.push({ days, partial, point: v !== null });
    if (v === null) continue;
    const point = pointOf(spec, bucket.from, v, acc);
    if (partial) point.partial = true;
    points.push(point);
  }
  return { points, gaps: mergeGaps(gapDays), buckets, total: aggregate(spec, read, knownDays, members), known: knownDays };
}

/** Over the buckets both periods have, complete (contract §2 item 3): partial buckets are left out. */
function deltaOf(spec: MetricSpec, read: Read, previous: Read, members: Members, now: Built, then: Built): Delta | undefined {
  const curDays: IsoDate[] = [];
  const prevDays: IsoDate[] = [];
  now.buckets.forEach((bucket, i) => {
    const before = then.buckets[i];
    if (!before || bucket.partial || before.partial || !bucket.point || !before.point) return;
    curDays.push(...bucket.days);
    prevDays.push(...before.days);
  });
  if (!curDays.length) return undefined;
  const cur = aggregate(spec, read, curDays, members);
  const prev = aggregate(spec, previous, prevDays, members);
  const a = valueOf(spec, cur);
  const b = valueOf(spec, prev);
  if (a === null || b === null) return undefined;
  const delta: Delta = { abs: a - b, pct: b === 0 ? null : (a - b) / b };
  if (sampledRate(spec)) {
    delta.significant = proportionsDiffer(cur.k, cur.n, prev.k, prev.n);
    delta.method = "two_proportion";
  }
  return delta;
}

/** What orders a metric's series: its total, or for rates and means the runs behind them. */
function weight(spec: MetricSpec, total: Total): number {
  if (spec.kind === "rate" || spec.kind === "ratio" || spec.kind === "mean") return total.n ?? 0;
  return total.v;
}

function membersOf(read: Read, keys: string[]): Members {
  const den = new Set<string>();
  for (const key of keys) {
    const values = read.keys.get(key)!;
    den.add(keyString(read.denDims.map((d) => values[d] ?? "")));
  }
  // A series with no rows (an empty "no breakdown" series) still has the site's denominators.
  if (!keys.length) den.add(keyString(read.denDims.map(() => "")));
  return { keys, den: [...den] };
}

type MetricResult = { series: ExplorerSeries[]; total: number };

async function metricSeries(tx: Tx, site: SiteInfo, query: ExplorerQuery, spec: MetricSpec, crawl: "logs" | "cloudflare"): Promise<MetricResult> {
  const dims = dimsOf(spec, query.breakdown);
  const family = familyOf(spec, new Set([...dims, ...query.filters.map((f) => f.dim)]));
  const { applied, unsupported } = applicable(spec, family, query.filters);
  const source = sourceOf(family, crawl);
  const { provenance, qualifiers: baseQualifiers } = provenanceOf(spec, source);
  const history = await historyFrom(tx, site, family, crawl);
  const current = await read(tx, site, spec, family, dims, applied, query.range, crawl, history);
  const previous = query.compare ? await read(tx, site, spec, family, dims, applied, query.compare, crawl, history) : null;

  const seriesOf = (id: string, key: ExplorerSeriesKey, keys: string[], extra: Partial<ExplorerSeries>): ExplorerSeries | null => {
    const members = membersOf(current, keys);
    const now = build(spec, current, members, query.range, query.grain, site.today);
    // Nothing known in the range, or no value: no series, since a total of 0 would read as a true zero.
    if (!now.known.length || valueOf(spec, now.total) === null) return null;
    const total = totalOf(spec, now.total);
    const qualifiers = new Set<Qualifier>(baseQualifiers);
    if (now.total.sampled) qualifiers.add("provider_sampled");
    if (now.total.unverified) qualifiers.add("unverified_bots_included");
    if ((spec.kind === "rate" || (spec.kind === "ratio" && sampledRate(spec))) && (total.n ?? 0) < 10) qualifiers.add("low_n");
    const series: ExplorerSeries = {
      id,
      metric: spec.id,
      key,
      labels: {},
      charted: false,
      source,
      provenance,
      qualifiers: [...qualifiers],
      unit: spec.unit,
      definitionVersion: `${spec.id}@${spec.version}`,
      points: now.points,
      total,
      unsupportedFilters: unsupported,
      gaps: now.gaps,
      ...extra,
    };
    if (previous && query.compare) {
      const prevMembers = membersOf(previous, keys.filter((k) => previous.keys.has(k)));
      // A key the comparison period never saw still has the period's denominators.
      prevMembers.den = [...new Set([...prevMembers.den, ...members.den])];
      const then = build(spec, previous, prevMembers, query.compare, query.grain, site.today);
      series.compare = { range: { from: query.compare.from, to: query.compare.to }, alignment: query.compare.mode === "previous_year" ? "weekday" : "index", points: then.points };
      const delta = deltaOf(spec, current, previous, members, now, then);
      if (delta) series.delta = delta;
    }
    return series;
  };

  const idOf = (key: ExplorerSeriesKey) => `${spec.id}:${dims.map((d) => `${d}=${key[d]}`).join("&")}`;
  if (!dims.length) {
    const only = seriesOf(`${spec.id}:`, {}, [...current.keys.keys()], { charted: true });
    return { series: only ? [only] : [], total: only ? 1 : 0 };
  }

  const each = [...current.keys.entries()]
    .map(([k, key]) => ({ k, s: seriesOf(idOf(key), key, [k], {}) }))
    .filter((x): x is { k: string; s: ExplorerSeries } => x.s !== null)
    .sort((x, y) => weight(spec, y.s.total) - weight(spec, x.s.total) || x.k.localeCompare(y.k));
  const top = query.top ?? 7;
  const charted = each.slice(0, top);
  for (const x of charted) x.s.charted = true;
  const out = each.slice(0, MAX_SERIES).map((x) => x.s);
  const restKeys = each.slice(top).map((x) => x.k);
  // One run can name several competitors: their runs can't be folded into one rate.
  if (restKeys.length && !dims.includes("entity")) {
    const rest = seriesOf(`${spec.id}:rest`, {}, restKeys, { rest: { count: restKeys.length }, charted: true });
    if (rest) out.splice(charted.length, 0, rest);
  }
  return { series: out, total: each.length };
}

// ---- labels -------------------------------------------------------------------

async function label(tx: Tx, site: SiteInfo, series: ExplorerSeries[]) {
  const values = (dim: ExplorerDimension) => [...new Set(series.map((s) => s.key[dim]).filter((v): v is string => v !== undefined))];
  const pages = values("page");
  const prompts = values("prompt");
  const entities = values("entity");
  const pagePaths = new Map<string, string>();
  if (pages.length) {
    const { rows } = await tx.query<{ id: string; path: string }>(
      "select page_id::text as id, path from core.pages where client_id = $1 and site_id = $2 and page_id = any($3::bigint[])",
      [site.clientId, site.siteId, pages],
    );
    for (const r of rows) pagePaths.set(r.id, r.path);
  }
  const promptTexts = new Map<string, string>();
  if (prompts.length) {
    const { rows } = await tx.query<{ id: string; text: string }>(
      `select distinct on (v.prompt_id) v.prompt_id::text as id, v.text from core.prompt_versions v
         join core.prompts p on p.client_id = v.client_id and p.prompt_id = v.prompt_id
        where v.client_id = $1 and p.site_id = $2 and v.prompt_id = any($3::uuid[])
        order by v.prompt_id, v.created_at desc`,
      [site.clientId, site.siteId, prompts],
    );
    for (const r of rows) promptTexts.set(r.id, r.text);
  }
  const entityNames = new Map<string, string>();
  if (entities.length) {
    const { rows } = await tx.query<{ key: string; name: string }>(
      `select entity_key as key, (array_agg(entity_name order by day desc))[1] as name from rollup.mention_day
        where client_id = $1 and site_id = $2 and entity_key = any($3::text[]) group by 1`,
      [site.clientId, site.siteId, entities],
    );
    for (const r of rows) entityNames.set(r.key, r.name);
  }
  for (const s of series) {
    for (const [dim, value] of Object.entries(s.key) as [ExplorerDimension, string][]) {
      const name =
        dim === "platform"
          ? PLATFORMS.find((p) => p.id === value)?.name
          : dim === "crawler"
            ? CRAWLERS.find((c) => c.id === value)?.token
            : dim === "engine"
              ? ENGINE_ROWS.find((e) => e.id === value)?.label
              : dim === "page"
                ? pagePaths.get(value)
                : dim === "prompt"
                  ? promptTexts.get(value)
                  : dim === "entity"
                    ? entityNames.get(value)
                    : dim === "check"
                      ? CHECK_TITLES.get(value)
                      : dim === "check_area"
                        ? AREAS[value as keyof typeof AREAS]
                        : undefined;
      if (name) s.labels[dim] = name;
    }
  }
}

// ---- the catalog ---------------------------------------------------------------

function catalog(statuses: Statuses, crawl: "logs" | "cloudflare"): ExplorerMetricInfo[] {
  return METRICS.map((spec) => {
    const source = spec.unavailable ? null : sourceOf(spec.family, crawl);
    const { provenance } = provenanceOf(spec, source ?? "prompt_runs");
    let reason = spec.unavailable;
    if (!reason && spec.family === "crawl" && crawlerStatus(statuses, crawl).status === "not_connected") {
      reason = "Install the AllSight collector or connect Cloudflare to see AI crawlers.";
    }
    if (!reason && FAMILIES[spec.family].runs && statuses.prompt_runs.status === "not_connected") reason = "Add a prompt to see how AI answers mention and cite the site.";
    const info: ExplorerMetricInfo = {
      id: spec.id,
      available: !reason,
      source,
      provenance,
      unit: spec.unit,
      dimensions: spec.unavailable ? [] : dimensionsOf(spec),
      rows: spec.rows,
    };
    if (reason) info.reason = reason;
    if (spec.implicit) info.implicit = spec.implicit;
    return info;
  });
}

export async function runExplorer(tx: Tx, site: SiteInfo, query: ExplorerQuery, now = new Date()): Promise<ExplorerResponse> {
  const started = performance.now();
  const statuses = await sourceStatuses(tx, site, now);
  const primary = await crawlerSource(tx, site);
  const crawl = query.crawlerSource ?? primary;
  const { rows: held } = await tx.query<{ source: "logs" | "cloudflare"; history_from: string | null }>(
    `select source, min(day) filter (where state <> 'gap')::text as history_from from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source in ('logs', 'cloudflare') group by 1`,
    [site.clientId, site.siteId],
  );
  const crawlerSources = held
    .filter((h) => h.history_from)
    .map((h) => ({ source: h.source, primary: h.source === primary, historyFrom: h.history_from }))
    .sort((a, b) => Number(b.primary) - Number(a.primary));

  const series: ExplorerSeries[] = [];
  const truncated: ExplorerResponse["truncated"] = [];
  const sources = new Map<string, SourceStatus>();
  for (const id of query.metrics) {
    const spec = metricSpec(id);
    if (spec.unavailable) continue;
    const family = spec.family;
    // A crawler source asked for by name explains itself; the primary one as the Overview says it.
    const status = family === "crawl" ? (query.crawlerSource ? statuses[crawl] : crawlerStatus(statuses, crawl)) : FAMILIES[family].runs ? statuses.prompt_runs : statuses.site_fetch;
    sources.set(status.source, status);
    // Nothing to read yet: the UI explains why from sources[].
    if (status.status === "not_connected" && family !== "readiness" && family !== "scores") continue;
    const result = await metricSeries(tx, site, query, spec, crawl);
    series.push(...result.series);
    if (result.total > MAX_SERIES) truncated.push({ metric: id, total: result.total });
  }
  await label(tx, site, series);
  return {
    series,
    truncated,
    catalog: catalog(statuses, crawl),
    sources: [...sources.values()],
    crawlerSources,
    crawlerSource: crawl,
    ms: Math.round(performance.now() - started),
  };
}

/** POST /internal/explorer/query { userId, ...ExplorerQuery } → ExplorerResponse. */
export async function explorerQuery(body: Body): Promise<ExplorerResponse> {
  const userId = uuid(body, "userId");
  const query = parseExplorerQuery(body);
  return withTenant(userId, { siteId: query.siteId, roles: READ }, async (tx, { clientId }) => runExplorer(tx, await siteInfo(tx, clientId!, query.siteId), query), {
    snapshot: true,
  });
}

export const explorerRoutes: Route[] = [
  ["/internal/explorer/query", explorerQuery],
  ["/internal/explorer/values", explorerValues],
  ["/internal/explorer/rows", explorerRows],
  ["/internal/explorer/views/list", listViews],
  ["/internal/explorer/views/save", saveView],
  ["/internal/explorer/views/delete", deleteView],
];
