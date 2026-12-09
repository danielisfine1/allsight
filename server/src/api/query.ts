// The universal analytics query (contract-for-ui §2, §9; uiux
// contract-for-backend §3): POST /internal/analytics/query, the server half of
// lib/data query(). One read-only snapshot per request (03 §3.7), rollups
// only, never facts or raw.
//
// Every metric is read as parts per local day and platform: a count, a set
// of pages, k of n runs, or visibility-score cells. A bucket, a total and a
// delta are each one aggregation over a set of days, so non-additive metrics
// (pages crawled, rates, the score) are recomputed over the whole set, never
// summed from smaller ones (contract §2 item 4).
//
//   source       crawler_* from the site's own server logs once they hold a
//                day (measured: collector events, and the cPanel archive for
//                the days it covers; crawlers that failed verification left
//                out), else from Cloudflare GraphQL (reported, provider_sampled
//                where Cloudflare sampled, unverified bots: UA only). One
//                source per site, never added up (contract C5); runs,
//                rates, citations and the score from prompt_runs; traffic
//                metrics from the site's primary traffic source (W5-D,
//                traffic-sources.ts: the one a user picked, else the measured
//                one with data first: server logs' AI-referred landings, GA4's
//                sessions, share and key events), never added up
//   days         Cloudflare: a day is known when its coverage isn't a gap, and
//                then no rows is a true zero. Prompt runs: a day is known when
//                it has completed runs. Unknown days are gaps with a reason,
//                or, for prompt runs, simply days nothing ran.
//   partial      a bucket the range clips, one holding today, a day only
//                partly pulled or with a gap, or (runs) more than 20% failed
//   filters      platform: every source. folder: Cloudflare, and citations.
//                Anything else is returned unfiltered and named in
//                unsupportedFilters, or the series is left out when the
//                request says unsupported: "omit".
//   breakdown    by platform, or (crawler metrics only) by crawler, keyed
//                { crawler, platform }; top `limit` by total, the rest folded
//                into "All others" when `rest` (C7), whose members are the
//                folded series' platforms. A crawler breakdown with any other
//                metric is a 400: prompt runs and visits have no crawler.
//   page         runQuery can be scoped to one page (the Page profile's
//                activity, api/pages.ts): the crawler metrics then count that
//                page's requests only.

import { performance } from "node:perf_hooks";
import { invalid, uuid, type Body } from "../http.ts";
import { metricDefinition } from "../reference.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import type {
  AnalyticsQuery,
  AnalyticsResponse,
  Delta,
  Filter,
  FilterDimension,
  Gap,
  GapReason,
  IsoDate,
  MetricId,
  PlatformId,
  Point,
  Qualifier,
  Series,
  SeriesKey,
  SourceId,
  SourceStatus,
  Total,
} from "./contract.ts";
import { addDays, bucketsOf, diffDays, isIsoDate, nextBucket } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import { crawlerSource, crawlerStatus, siteInfo, sourceStatuses, type CrawlerSource, type SiteInfo, type Statuses } from "./sources.ts";
import { proportionsDiffer, wilson } from "./stats.ts";
import { loadTraffic, trafficSource, trafficSpec, trafficStatus, TRAFFIC_SOURCES, type TrafficSourceId } from "./traffic-sources.ts";

/** ratio: k of n that isn't sampled (GA4's AI share): no interval, no significance test. */
type Kind = "count" | "unique" | "rate" | "score" | "ratio";
/** crawler: the site's crawler source, logs or cloudflare (crawlerSource). traffic: its primary traffic source (trafficSource). */
type Source = "crawler" | "prompt_runs" | "traffic";

const METRICS: Record<MetricId, { source: Source; kind: Kind }> = {
  crawler_requests: { source: "crawler", kind: "count" },
  crawler_urls_unique: { source: "crawler", kind: "unique" },
  crawler_blocked: { source: "crawler", kind: "count" },
  runs: { source: "prompt_runs", kind: "count" },
  mention_rate: { source: "prompt_runs", kind: "rate" },
  citation_rate: { source: "prompt_runs", kind: "rate" },
  citations: { source: "prompt_runs", kind: "count" },
  visibility_score: { source: "prompt_runs", kind: "score" },
  ai_referral_sessions: { source: "traffic", kind: "count" },
  ai_referral_share: { source: "traffic", kind: "ratio" },
  ai_conversions: { source: "traffic", kind: "count" },
};

const DIMENSIONS: FilterDimension[] = ["platform", "folder", "country", "device"];
const MAX_DAYS = 800;

/** Can this metric's source apply a filter on this dimension? */
function supports(metric: MetricId, dim: FilterDimension): boolean {
  if (dim === "platform") return true;
  if (dim === "folder") return METRICS[metric].source === "crawler" || metric === "citations" || metric === "ai_referral_sessions" || metric === "ai_conversions";
  return false;
}

// ---- input ----------------------------------------------------------------

export function parseQuery(body: Body): AnalyticsQuery {
  const siteIds = (body.scope as { siteIds?: unknown } | undefined)?.siteIds;
  if (!Array.isArray(siteIds) || siteIds.length !== 1) throw invalid("scope.siteIds must hold one site id (portfolio queries come later).");
  uuid({ siteId: siteIds[0] }, "siteId");
  const metrics = body.metrics;
  if (!Array.isArray(metrics) || !metrics.length || metrics.length > 20 || metrics.some((m) => typeof m !== "string" || !(m in METRICS))) {
    throw invalid(`metrics must list metric ids: ${Object.keys(METRICS).join(", ")}.`);
  }
  const breakdown = body.breakdown ?? [];
  if (!Array.isArray(breakdown) || breakdown.length > 1 || breakdown.some((b) => b !== "platform" && b !== "crawler")) throw invalid('breakdown must be [], ["platform"] or ["crawler"].');
  if (breakdown[0] === "crawler" && (metrics as MetricId[]).some((m) => METRICS[m].source !== "crawler")) {
    throw invalid("The crawler breakdown applies to crawler metrics only (crawler_requests, crawler_urls_unique, crawler_blocked).");
  }
  const filters = body.filters ?? [];
  if (!Array.isArray(filters) || filters.length > 10) throw invalid("filters must be a list of { dim, op, values }.");
  for (const f of filters as Filter[]) {
    if (!f || !DIMENSIONS.includes(f.dim) || (f.op !== "in" && f.op !== "not_in") || !Array.isArray(f.values) || !f.values.length) {
      throw invalid("Each filter is { dim: platform | folder | country | device, op: in | not_in, values: [...] }.");
    }
    if (f.values.some((v) => typeof v !== "string" || v.length > 500)) throw invalid("Filter values are strings.");
    if (f.dim === "folder" && f.values.some((v) => !v.startsWith("/"))) throw invalid('Folder filters are paths, such as "/blog/".');
  }
  const range = body.range as { from?: unknown; to?: unknown } | undefined;
  if (!range || !isIsoDate(range.from) || !isIsoDate(range.to) || range.from > range.to) throw invalid("range must be { from, to } dates, from first.");
  if (diffDays(range.from, range.to) >= MAX_DAYS) throw invalid(`range is limited to ${MAX_DAYS} days.`);
  const compare = (body.compare ?? { mode: "none" }) as AnalyticsQuery["compare"];
  if (!["none", "previous_period", "previous_year", "custom"].includes(compare.mode)) throw invalid("compare.mode is none, previous_period, previous_year or custom.");
  if (compare.mode === "custom" && (!isIsoDate(compare.from) || !isIsoDate(compare.to) || compare.from > compare.to)) {
    throw invalid("A custom compare needs { from, to } dates.");
  }
  const grain = body.grain ?? "day";
  if (grain !== "day" && grain !== "week" && grain !== "month") throw invalid("grain is day, week or month.");
  const limit = body.limit;
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50)) throw invalid("limit is 1–50.");
  const unsupported = body.unsupported ?? "ignore_and_flag";
  if (unsupported !== "ignore_and_flag" && unsupported !== "omit") throw invalid('unsupported is "ignore_and_flag" or "omit".');
  return {
    scope: { siteIds: [siteIds[0] as string] },
    metrics: metrics as MetricId[],
    breakdown: breakdown as ("platform" | "crawler")[],
    filters: filters as Filter[],
    range: { from: range.from, to: range.to, tz: "site" },
    compare,
    grain,
    ...(limit !== undefined ? { limit } : {}),
    ...(body.rest === true ? { rest: true } : {}),
    unsupported,
  };
}

export function compareRange(query: AnalyticsQuery): { from: IsoDate; to: IsoDate } | null {
  const c = query.compare;
  const days = diffDays(query.range.from, query.range.to) + 1;
  if (c.mode === "none") return null;
  if (c.mode === "previous_period") return { from: addDays(query.range.from, -days), to: addDays(query.range.from, -1) };
  // 52 weeks back, so weekdays line up (alignment "weekday").
  if (c.mode === "previous_year") return { from: addDays(query.range.from, -364), to: addDays(query.range.to, -364) };
  return { from: c.from, to: c.to };
}

// ---- day parts --------------------------------------------------------------

type Cell = { runs: number; mentioned: number; cited: number; engine: string; prompt: string };

type Parts = {
  count: number;
  pages: Set<string>;
  k: number;
  n: number;
  failed: number;
  budget: number;
  cells: Map<string, Cell>;
  sampled: boolean;
  /** Logs: some requests came from crawlers that can't be verified. */
  unverified: boolean;
};

const emptyParts = (): Parts => ({ count: 0, pages: new Set(), k: 0, n: 0, failed: 0, budget: 0, cells: new Map(), sampled: false, unverified: false });

/** day → key (a platform, or a crawler id for the crawler breakdown) → parts, plus which days are known and why the others aren't. */
type MetricData = {
  source: SourceId;
  byDay: Map<IsoDate, Map<string, Parts>>;
  /** Each key's platform (a platform key is its own). */
  platformOf: Map<string, string>;
  /** Cloudflare: per day, its coverage. Prompt runs: undefined (known = has runs). */
  coverage?: Map<IsoDate, { state: "final" | "partial" | "gap"; reason: GapReason | null }>;
  historyFrom: IsoDate | null;
  /** Visibility-score engine labels. */
  engineLabels: Map<string, string>;
  /** Qualifiers the source's rows in the range carry (traffic: thresholded, restated). */
  qualifiers?: Set<Qualifier>;
};

function partsAt(data: MetricData, day: IsoDate, key: string, platform = key): Parts {
  data.platformOf.set(key, platform);
  let byKey = data.byDay.get(day);
  if (!byKey) data.byDay.set(day, (byKey = new Map()));
  let parts = byKey.get(key);
  if (!parts) byKey.set(key, (parts = emptyParts()));
  return parts;
}

type Dimension = "platform" | "crawler";

/** What a read is scoped to beyond the query: one page, and a traffic source other than the site's primary (the Traffic screen's other sources). */
export type QueryScope = { pageId?: string; trafficSource?: TrafficSourceId };

/** SQL for a folder filter on core.pages p: (path || '/') like any(patterns). */
export function folderClause(filters: Filter[], params: unknown[]): string {
  return filters
    .filter((f) => f.dim === "folder")
    .map((f) => {
      const patterns = f.values.map((v) => (v === "/" ? "%" : `${v.replace(/[\\%_]/g, "\\$&").replace(/\/?$/, "/")}%`));
      params.push(patterns);
      return f.op === "in" ? `and (p.path || '/') like any($${params.length}::text[])` : `and not ((p.path || '/') like any($${params.length}::text[]))`;
    })
    .join(" ");
}

async function loadMetric(
  tx: Tx,
  site: SiteInfo,
  metric: MetricId,
  from: IsoDate,
  to: IsoDate,
  filters: Filter[],
  crawl: CrawlerSource,
  by: Dimension = "platform",
  scope: QueryScope = {},
  traffic: TrafficSourceId = "ga4",
): Promise<MetricData> {
  const source: SourceId = METRICS[metric].source === "crawler" ? crawl : METRICS[metric].source === "prompt_runs" ? "prompt_runs" : traffic;
  const data: MetricData = { source, byDay: new Map(), platformOf: new Map(), historyFrom: null, engineLabels: new Map() };
  const folders = filters.filter((f) => f.dim === "folder" && supports(metric, "folder"));

  if (METRICS[metric].source === "traffic") {
    const loaded = await loadTraffic(tx, site, metric, { from, to }, folders, traffic, scope, (day, key, v) => {
      const parts = partsAt(data, day, key);
      parts.count += v.count;
      parts.k += v.k;
      parts.n += v.n;
      parts.sampled ||= v.sampled;
    });
    data.coverage = loaded.coverage;
    data.historyFrom = loaded.historyFrom;
    data.qualifiers = loaded.qualifiers;
    return data;
  }

  if (METRICS[metric].source === "crawler") {
    // A crawler that failed verification is someone else using its name: not counted.
    const params: unknown[] = [site.clientId, site.siteId, from, to, crawl];
    const folder = folderClause(folders, params);
    const join = folder ? "join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id" : "";
    if (scope.pageId) params.push(scope.pageId);
    const page = scope.pageId ? `and r.page_id = $${params.length}` : "";
    const key = by === "crawler" ? "r.crawler_id" : "r.platform_id";
    if (metric === "crawler_urls_unique") {
      const { rows } = await tx.query<{ day: string; key: string; platform_id: string; page_id: string; sampled: boolean; unverified: boolean }>(
        `select r.day::text as day, ${key} as key, r.platform_id, r.page_id::text as page_id, bool_or(r.sampled) as sampled,
                bool_or(r.verification = 'unverified') as unverified
           from rollup.crawl_page_day r ${join}
          where r.client_id = $1 and r.site_id = $2 and r.source = $5 and r.verification <> 'failed'
            and r.day between $3 and $4 and r.requests > 0 ${folder} ${page}
          group by 1, 2, 3, 4`,
        params,
      );
      for (const r of rows) {
        const parts = partsAt(data, r.day, r.key, r.platform_id);
        parts.pages.add(r.page_id);
        parts.sampled ||= r.sampled;
        parts.unverified ||= r.unverified;
      }
    } else {
      const { rows } = await tx.query<{ day: string; key: string; platform_id: string; v: string; sampled: boolean; unverified: boolean }>(
        `select r.day::text as day, ${key} as key, r.platform_id, sum(r.requests) as v, bool_or(r.sampled) as sampled,
                bool_or(r.verification = 'unverified') as unverified
           from rollup.crawl_page_day r ${join}
          where r.client_id = $1 and r.site_id = $2 and r.source = $5 and r.verification <> 'failed' and r.day between $3 and $4
            ${metric === "crawler_blocked" ? "and r.blocked" : ""} ${folder} ${page}
          group by 1, 2, 3`,
        params,
      );
      for (const r of rows) {
        const parts = partsAt(data, r.day, r.key, r.platform_id);
        parts.count += Number(r.v);
        parts.sampled ||= r.sampled;
        parts.unverified ||= r.unverified;
      }
    }
    const { rows: coverage } = await tx.query<{ day: string; state: "final" | "partial" | "gap"; reason: GapReason | null }>(
      `select day::text as day, state, reason from rollup.source_coverage_day
        where client_id = $1 and site_id = $2 and source = $5 and day between $3 and $4`,
      [site.clientId, site.siteId, from, to, crawl],
    );
    data.coverage = new Map(coverage.map((c) => [c.day, { state: c.state, reason: c.reason }]));
    const { rows: history } = await tx.query<{ day: string | null }>(
      "select min(day)::text as day from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3 and state <> 'gap'",
      [site.clientId, site.siteId, crawl],
    );
    data.historyFrom = history[0]?.day ?? null;
    return data;
  }

  // prompt_runs
  if (metric === "citations" && folders.length) {
    const params: unknown[] = [site.clientId, site.siteId, from, to];
    const folder = folderClause(folders, params);
    const { rows } = await tx.query<{ day: string; platform_id: string; v: string }>(
      `select c.day::text as day, c.platform_id, sum(c.citations) as v
         from rollup.citation_page_day c join core.pages p on p.client_id = c.client_id and p.site_id = c.site_id and p.page_id = c.page_id
        where c.client_id = $1 and c.site_id = $2 and c.day between $3 and $4 ${folder}
        group by 1, 2`,
      params,
    );
    for (const r of rows) partsAt(data, r.day, r.platform_id).count += Number(r.v);
  }
  const { rows } = await tx.query<{
    day: string;
    platform_id: string;
    prompt_id: string;
    engine_id: string;
    engine_label: string;
    market_country: string;
    branded: boolean;
    runs: number;
    runs_failed: number;
    runs_budget: number;
    mentioned: number;
    cited: number;
    own_citations: number;
  }>(
    `select a.day::text as day, a.platform_id, a.prompt_id, a.engine_id, e.label as engine_label, a.market_country, a.branded,
            sum(a.runs)::int as runs, sum(a.runs_failed)::int as runs_failed, sum(a.runs_budget)::int as runs_budget,
            sum(a.mentioned)::int as mentioned, sum(a.cited)::int as cited, sum(a.own_citations)::int as own_citations
       from rollup.answer_day a join ref.engines e on e.engine_id = a.engine_id
      where a.client_id = $1 and a.site_id = $2 and a.day between $3 and $4
      group by 1, 2, 3, 4, 5, 6, 7`,
    [site.clientId, site.siteId, from, to],
  );
  for (const r of rows) {
    const parts = partsAt(data, r.day, r.platform_id);
    parts.n += r.runs;
    parts.failed += r.runs_failed;
    parts.budget += r.runs_budget;
    if (metric === "mention_rate") parts.k += r.mentioned;
    if (metric === "citation_rate") parts.k += r.cited;
    if (metric === "runs") parts.count += r.runs;
    if (metric === "citations" && !folders.length) parts.count += r.own_citations;
    if (metric === "visibility_score" && !r.branded) {
      const key = `${r.prompt_id}|${r.engine_id}|${r.market_country}`;
      const cell = parts.cells.get(key) ?? { runs: 0, mentioned: 0, cited: 0, engine: r.engine_id, prompt: r.prompt_id };
      cell.runs += r.runs;
      cell.mentioned += r.mentioned;
      cell.cited += r.cited;
      parts.cells.set(key, cell);
      data.engineLabels.set(r.engine_id, r.engine_label);
    }
  }
  const { rows: history } = await tx.query<{ day: string | null }>(
    "select min(day)::text as day from rollup.answer_day where client_id = $1 and site_id = $2 and runs > 0",
    [site.clientId, site.siteId],
  );
  data.historyFrom = history[0]?.day ?? null;
  return data;
}

// ---- aggregation ------------------------------------------------------------

type Acc = {
  kind: Kind;
  count: number;
  pages: Set<string>;
  k: number;
  n: number;
  failed: number;
  cells: Map<string, Cell>;
  sampled: boolean;
  unverified: boolean;
};

function aggregate(kind: Kind, data: MetricData, days: Iterable<IsoDate>, keys: Set<string>): Acc {
  const acc: Acc = { kind, count: 0, pages: new Set(), k: 0, n: 0, failed: 0, cells: new Map(), sampled: false, unverified: false };
  for (const day of days) {
    // A ratio's denominator is the day's whole, on every key: counted once.
    let dayN = 0;
    for (const [key, parts] of data.byDay.get(day) ?? []) {
      if (!keys.has(key)) continue;
      acc.count += parts.count;
      for (const page of parts.pages) acc.pages.add(page);
      acc.k += parts.k;
      if (kind === "ratio") dayN = Math.max(dayN, parts.n);
      else acc.n += parts.n;
      acc.failed += parts.failed;
      acc.sampled ||= parts.sampled;
      acc.unverified ||= parts.unverified;
      for (const [key, cell] of parts.cells) {
        const into = acc.cells.get(key) ?? { ...cell, runs: 0, mentioned: 0, cited: 0 };
        into.runs += cell.runs;
        into.mentioned += cell.mentioned;
        into.cited += cell.cited;
        acc.cells.set(key, into);
      }
    }
    acc.n += dayN;
  }
  return acc;
}

/** Cells with at least 5 runs count towards the score (02 §5.6). */
const scored = (acc: Acc) => [...acc.cells.values()].filter((c) => c.runs >= 5);

function valueOf(acc: Acc): number | null {
  switch (acc.kind) {
    case "count":
      return acc.count;
    case "unique":
      return acc.pages.size;
    case "rate":
    case "ratio":
      return acc.n > 0 ? acc.k / acc.n : null;
    case "score": {
      const cells = scored(acc);
      if (!cells.length) return null;
      return (100 * cells.reduce((s, c) => s + 0.6 * (c.mentioned / c.runs) + 0.4 * (c.cited / c.runs), 0)) / cells.length;
    }
  }
}

// ---- series -----------------------------------------------------------------

type Built = { points: Point[]; gaps: Gap[]; buckets: Array<{ days: IsoDate[]; partial: boolean; point: boolean }>; total: Acc; known: IsoDate[] };

function dayKnown(data: MetricData, day: IsoDate, platforms: Set<string>): boolean {
  // Cloudflare: covered days. Prompt runs: days with completed runs on these platforms.
  if (data.coverage) return (data.coverage.get(day)?.state ?? "gap") !== "gap";
  return aggregate("rate", data, [day], platforms).n > 0;
}

function gapReason(data: MetricData, day: IsoDate, platforms: Set<string>): GapReason | null {
  if (data.coverage) {
    const c = data.coverage.get(day);
    if (c?.state === "gap") return c.reason;
    if (!data.historyFrom || day < data.historyFrom) return "before_history";
    return "source_delay";
  }
  if (!data.historyFrom || day < data.historyFrom) return "before_history";
  // A day where the only runs never reached the provider: the budget ran out.
  const parts = [...(data.byDay.get(day) ?? [])].filter(([p]) => platforms.has(p)).map(([, v]) => v);
  if (parts.length && parts.every((p) => p.n === 0) && parts.some((p) => p.budget > 0)) return "budget_exhausted";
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

function build(data: MetricData, metric: MetricId, range: { from: IsoDate; to: IsoDate }, grain: AnalyticsQuery["grain"], platforms: Set<string>, today: IsoDate): Built {
  const kind = METRICS[metric].kind;
  const points: Point[] = [];
  const gapDays: Array<{ day: IsoDate; reason: GapReason }> = [];
  const buckets: Built["buckets"] = [];
  const known: IsoDate[] = [];

  for (const bucket of bucketsOf(range.from, range.to, grain)) {
    let partial = bucket.from !== bucket.start || bucket.to !== addDays(nextBucket(bucket.start, grain), -1);
    const days: IsoDate[] = [];
    for (let day = bucket.from; day <= bucket.to; day = addDays(day, 1)) {
      if (day > today) {
        partial = true;
        continue;
      }
      if (dayKnown(data, day, platforms)) {
        days.push(day);
        if (day === today || data.coverage?.get(day)?.state === "partial") partial = true;
        continue;
      }
      const reason = gapReason(data, day, platforms);
      if (reason) {
        gapDays.push({ day, reason });
        partial = true;
      }
    }
    known.push(...days);
    const acc = aggregate(kind, data, days, platforms);
    if (kind === "rate" || kind === "score") {
      const runs = acc.n + acc.failed;
      if (runs > 0 && acc.failed / runs > 0.2) partial = true;
    }
    const v = days.length ? valueOf(acc) : null;
    buckets.push({ days, partial, point: v !== null });
    if (v === null) continue;
    const point: Point = { t: bucket.from, v };
    if (kind === "rate") Object.assign(point, { k: acc.k, n: acc.n }, wilson(acc.k, acc.n));
    if (partial) point.partial = true;
    points.push(point);
  }
  return { points, gaps: mergeGaps(gapDays), buckets, total: aggregate(kind, data, known, platforms), known };
}

function totalOf(acc: Acc): Total {
  const v = valueOf(acc) ?? 0;
  if (acc.kind !== "rate") return { v };
  return { v, k: acc.k, n: acc.n, ...wilson(acc.k, acc.n), method: "wilson" };
}

/** Over the buckets both periods have, complete (contract §2 item 3): partial buckets are left out. */
function deltaOf(data: MetricData, metric: MetricId, current: Built, previous: Built, platforms: Set<string>): Delta | undefined {
  const kind = METRICS[metric].kind;
  const curDays: IsoDate[] = [];
  const prevDays: IsoDate[] = [];
  current.buckets.forEach((bucket, i) => {
    const before = previous.buckets[i];
    if (!before || bucket.partial || before.partial || !bucket.point || !before.point) return;
    curDays.push(...bucket.days);
    prevDays.push(...before.days);
  });
  if (!curDays.length) return undefined;
  const cur = aggregate(kind, data, curDays, platforms);
  const prev = aggregate(kind, data, prevDays, platforms);
  const now = valueOf(cur);
  const then = valueOf(prev);
  if (now === null || then === null) return undefined;
  const delta: Delta = { abs: now - then, pct: then === 0 ? null : (now - then) / then };
  if (kind === "rate") {
    delta.significant = proportionsDiffer(cur.k, cur.n, prev.k, prev.n);
    delta.method = "two_proportion";
  }
  return delta;
}

const keyLabel = (key: SeriesKey) => ("crawler" in key ? key.crawler : "platform" in key && key.platform ? key.platform : "__rest__" in key ? "rest" : "all");

function seriesFor(
  site: SiteInfo,
  query: AnalyticsQuery,
  metric: MetricId,
  data: MetricData,
  compareData: MetricData | null,
  platforms: Set<string>,
  key: SeriesKey,
  unsupported: FilterDimension[],
): Series | null {
  const source = data.source;
  const definition = metricDefinition(metric, source);
  const current = build(data, metric, query.range, query.grain, platforms, site.today);
  // Nothing known in the range, or no value (a score with no cell of 5 runs): no series, since a total of 0 would read as a true zero.
  if (!current.known.length || valueOf(current.total) === null) return null;
  const total = totalOf(current.total);
  const qualifiers = new Set<Qualifier>(definition.qualifiers as Qualifier[]);
  if (current.total.sampled) qualifiers.add("provider_sampled");
  if (current.total.unverified) qualifiers.add("unverified_bots_included");
  for (const q of data.qualifiers ?? []) qualifiers.add(q);
  if (METRICS[metric].kind === "rate" && (total.n ?? 0) < 10) qualifiers.add("low_n");
  const series: Series = {
    metric,
    key,
    source,
    provenance: definition.provenance,
    qualifiers: [...qualifiers],
    unit: definition.unit,
    definitionVersion: `${metric}@${definition.version}`,
    points: current.points,
    total,
    unsupportedFilters: unsupported,
    gaps: current.gaps,
  };
  const cmp = compareRange(query);
  if (cmp && compareData) {
    const previous = build(compareData, metric, cmp, query.grain, platforms, site.today);
    series.compare = { range: cmp, alignment: query.compare.mode === "previous_year" ? "weekday" : "index", points: previous.points };
    const delta = deltaOf(mergeData(data, compareData), metric, current, previous, platforms);
    if (delta) series.delta = delta;
  }
  if (metric === "visibility_score") {
    const cells = scored(current.total);
    const engines = [...new Set(cells.map((c) => c.engine))].sort();
    const prompts = new Set(cells.map((c) => c.prompt));
    let comparable = true;
    if (cmp && compareData) {
      const before = scored(build(compareData, metric, cmp, query.grain, platforms, site.today).total);
      const sameEngines = JSON.stringify([...new Set(before.map((c) => c.engine))].sort()) === JSON.stringify(engines);
      const samePrompts = JSON.stringify([...new Set(before.map((c) => c.prompt))].sort()) === JSON.stringify([...prompts].sort());
      comparable = sameEngines && samePrompts;
    }
    series.meta = { formulaVersion: "visibility_score@1", engines: engines.map((e) => data.engineLabels.get(e) ?? e), promptCount: prompts.size, comparable };
  }
  return series;
}

/** The compare range's data read alongside the current range's (one read covers both when they're adjacent). */
function mergeData(a: MetricData, b: MetricData): MetricData {
  if (a === b) return a;
  const byDay = new Map([...b.byDay, ...a.byDay]);
  const coverage = a.coverage && b.coverage ? new Map([...b.coverage, ...a.coverage]) : a.coverage;
  return {
    source: a.source,
    byDay,
    platformOf: new Map([...b.platformOf, ...a.platformOf]),
    coverage,
    historyFrom: a.historyFrom,
    engineLabels: new Map([...b.engineLabels, ...a.engineLabels]),
    ...(a.qualifiers ? { qualifiers: a.qualifiers } : {}),
  };
}

function platformFilter(filters: Filter[]): (platform: string) => boolean {
  const fs = filters.filter((f) => f.dim === "platform");
  return (platform) => fs.every((f) => (f.op === "in" ? f.values.includes(platform) : !f.values.includes(platform)));
}

/** The sources whose state explains a metric's series (or its absence); for crawler metrics, the one its numbers come from first. */
function statusesFor(metric: MetricId, statuses: Statuses, crawl: CrawlerSource, traffic: TrafficSourceId): SourceStatus[] {
  const source = METRICS[metric].source;
  if (source === "crawler") {
    const first = crawlerStatus(statuses, crawl);
    return [first, first === statuses.logs ? statuses.cloudflare : statuses.logs];
  }
  if (source === "traffic") {
    const first = trafficStatus(statuses, traffic, statuses.logs.tz);
    return [first, ...TRAFFIC_SOURCES.filter((s) => s.id !== traffic).map((s) => trafficStatus(statuses, s.id, statuses.logs.tz))];
  }
  return [statuses.prompt_runs];
}

export async function runQuery(tx: Tx, site: SiteInfo, query: AnalyticsQuery, now = new Date(), scope: QueryScope = {}): Promise<AnalyticsResponse> {
  const started = performance.now();
  const statuses = await sourceStatuses(tx, site, now);
  const crawl = await crawlerSource(tx, site);
  const traffic = scope.trafficSource ?? (query.metrics.some((m) => METRICS[m].source === "traffic") ? (await trafficSource(tx, site, statuses)).primary : "ga4");
  const series: Series[] = [];
  const sources = new Map<SourceId, SourceStatus>();
  const included = platformFilter(query.filters);
  const cmp = compareRange(query);

  for (const metric of query.metrics) {
    for (const s of statusesFor(metric, statuses, crawl, traffic)) sources.set(s.source, s);
    const source = METRICS[metric].source;
    const status = source === "crawler" ? statuses[crawl] : source === "prompt_runs" ? statuses.prompt_runs : trafficStatus(statuses, traffic, site.timezone);
    // Nothing to read yet: the UI explains why from sources[]. A disconnected traffic source still has its history.
    if (status.status === "not_connected" && !(source === "traffic" && status.historyFrom)) continue;
    // A metric the traffic source can't give (logs have no share or key events): no series, never another source's.
    if (source === "traffic" && !trafficSpec(traffic)?.metrics.includes(metric)) continue;

    const unsupported = [...new Set(query.filters.map((f) => f.dim).filter((dim) => !supports(metric, dim)))];
    if (unsupported.length && query.unsupported === "omit") continue;

    const by: Dimension = query.breakdown[0] === "crawler" ? "crawler" : "platform";
    const data = await loadMetric(tx, site, metric, query.range.from, query.range.to, query.filters, crawl, by, scope, traffic);
    const compareData = cmp ? await loadMetric(tx, site, metric, cmp.from, cmp.to, query.filters, crawl, by, scope, traffic) : null;
    const platformOf = new Map([...(compareData?.platformOf ?? []), ...data.platformOf]);
    const platformOfKey = (key: string) => platformOf.get(key) ?? key;
    // Keys are platforms, or crawler ids for the crawler breakdown; filters apply to their platform.
    const keys = [...platformOf.keys()].filter((key) => included(platformOfKey(key))).sort();
    // Filtered to nothing: no series at all (a zero would be a different answer).
    const platformFiltered = query.filters.some((f) => f.dim === "platform");
    if (!keys.length && (platformFiltered || query.breakdown.length)) continue;

    if (!query.breakdown.length) {
      // No platform has rows: on known Cloudflare days that is a true zero.
      const s = seriesFor(site, query, metric, data, compareData, new Set(keys), {}, unsupported);
      if (s) series.push(s);
      continue;
    }

    const keyOf = (key: string): SeriesKey => (by === "crawler" ? { crawler: key, platform: platformOfKey(key) as PlatformId } : { platform: key as PlatformId });
    const each = keys
      .filter((key) => isUiPlatform(platformOfKey(key)))
      .map((key) => seriesFor(site, query, metric, data, compareData, new Set([key]), keyOf(key), unsupported))
      .filter((s): s is Series => s !== null);
    const order = (s: Series) => s.total.n ?? s.total.v;
    each.sort((x, y) => order(y) - order(x) || keyLabel(x.key).localeCompare(keyLabel(y.key)));
    const limit = query.limit ?? each.length;
    const named = each.slice(0, limit);
    series.push(...named);
    if (query.rest) {
      const namedKeys = new Set(named.map((s) => keyLabel(s.key)));
      const members = keys.filter((key) => !namedKeys.has(key));
      if (members.length) {
        const rest = seriesFor(site, query, metric, data, compareData, new Set(members), {
          __rest__: true,
          count: members.length,
          members: [...new Set(members.map(platformOfKey))].filter(isUiPlatform),
        }, unsupported);
        if (rest) series.push(rest);
      }
    }
  }

  return { series, sources: [...sources.values()], query: { grainUsed: query.grain, cached: false, ms: Math.round(performance.now() - started) } };
}

/** POST /internal/analytics/query { userId, ...AnalyticsQuery } → AnalyticsResponse. */
export async function analyticsQuery(body: Body): Promise<AnalyticsResponse> {
  const userId = uuid(body, "userId");
  const query = parseQuery(body);
  return withTenant(
    userId,
    { siteId: query.scope.siteIds[0]!, roles: READ },
    async (tx, { clientId }) => runQuery(tx, await siteInfo(tx, clientId!, query.scope.siteIds[0]!), query),
    { snapshot: true },
  );
}
