// Answers the universal analytics query (contract-for-backend §3) from the
// fixture profiles, in the real response envelope (contract-for-ui §2).
// Values are generated per day and platform from a seeded PRNG, then bucketed,
// so every number agrees with every other: tiles, matrix, chart and table.

import { addDays, bucketsOf, diffDays, nextBucket, type IsoDate } from "@/lib/dates";
import { SOURCE_DIMENSIONS } from "../catalog";
import { proportionsDiffer, seeded, wilson } from "../stats";
import type {
  AnalyticsQuery,
  AnalyticsResponse,
  Delta,
  Filter,
  FilterDimension,
  Gap,
  GapReason,
  MetricId,
  PlatformId,
  Point,
  Provenance,
  Qualifier,
  Series,
  SeriesKey,
  SourceId,
  SourceStatus,
  Unit,
} from "../types";
import type { SiteProfile } from "./sites";
import { available, age, dayFraction, poisson, binomial, steps, weekday, WEEKDAY, type Ctx } from "./common";
import { CRAWLER_SPLIT } from "./crawler-catalog";
import { promptsOf } from "./prompts";
import { runsOn } from "./runs";

export type { Ctx } from "./common";

type MetricDef = { source: SourceId; provenance: Provenance; unit: Unit; kind: "count" | "unique" | "rate" | "score" | "share" };

const DEFS: Record<MetricId, MetricDef> = {
  crawler_requests: { source: "logs", provenance: "measured", unit: "count", kind: "count" },
  crawler_urls_unique: { source: "logs", provenance: "measured", unit: "count", kind: "unique" },
  crawler_blocked: { source: "logs", provenance: "measured", unit: "count", kind: "count" },
  runs: { source: "prompt_runs", provenance: "measured", unit: "count", kind: "count" },
  mention_rate: { source: "prompt_runs", provenance: "sampled", unit: "ratio", kind: "rate" },
  citation_rate: { source: "prompt_runs", provenance: "sampled", unit: "ratio", kind: "rate" },
  citations: { source: "prompt_runs", provenance: "sampled", unit: "count", kind: "count" },
  visibility_score: { source: "prompt_runs", provenance: "estimated", unit: "score", kind: "score" },
  ai_referral_sessions: { source: "ga4", provenance: "reported", unit: "count", kind: "count" },
  ai_referral_share: { source: "ga4", provenance: "reported", unit: "ratio", kind: "share" },
  ai_conversions: { source: "ga4", provenance: "reported", unit: "count", kind: "count" },
};

const SOURCE_LABELS: Record<SourceId, string> = {
  logs: "Cloudflare logs",
  cloudflare: "Cloudflare analytics",
  cloudflare_config: "Cloudflare settings",
  prompt_runs: "API answers",
  site_fetch: "robots.txt fetch",
  ga4: "Google Analytics 4",
  tag: "Tracking tag",
  gsc: "Search Console",
  bing: "Bing Webmaster Tools",
};

// ---- per-day values ----

export function crawlerDay(ctx: Ctx, platform: PlatformId, date: IsoDate): number {
  const c = ctx.profile.crawlers[platform];
  if (!c || c.zero) return 0;
  const rnd = seeded(`${ctx.profile.seed}|crawl|${platform}|${date}`);
  const trend = Math.max(0.2, 1 - (c.growth ?? 0) * age(ctx, date));
  const mean = c.base * WEEKDAY[weekday(date)] * trend * steps(ctx, c.steps, date) * (0.78 + rnd() * 0.44);
  return poisson(rnd, date === ctx.today ? mean * dayFraction(ctx) : mean);
}

export function blockedDay(ctx: Ctx, platform: PlatformId, date: IsoDate): number {
  // A few crawler requests are refused; most of Bytespider's, which robots.txt disallows.
  const rnd = seeded(`${ctx.profile.seed}|blocked|${platform}|${date}`);
  return binomial(rnd, Math.min(crawlerDay(ctx, platform, date), 400), platform === "bytedance" ? 0.6 : 0.03);
}

function runsDay(ctx: Ctx, platform: PlatformId, date: IsoDate): { n: number; mentioned: number; cited: number } | null {
  const a = ctx.profile.answers[platform];
  if (!a || (a.since !== undefined && age(ctx, date) > a.since)) return null;
  // Failed runs and runs still in progress aren't counted (contract §6A runs vs runs_failed).
  const runs = runsOn(ctx, platform, date).filter((r) => r.status === "succeeded");
  return { n: runs.length, mentioned: runs.filter((r) => r.mentioned).length, cited: runs.filter((r) => r.cited).length };
}

function activePrompts(ctx: Ctx): number {
  return promptsOf(ctx).filter((p) => p.status === "active").length;
}

export function referralDay(ctx: Ctx, platform: PlatformId, date: IsoDate): { sessions: number; conversions: number } | null {
  const r = ctx.profile.referrals[platform];
  if (!r) return null;
  const rnd = seeded(`${ctx.profile.seed}|ref|${platform}|${date}`);
  const trend = Math.max(0.2, 1 - (r.growth ?? 0) * age(ctx, date));
  const sessions = poisson(rnd, r.base * WEEKDAY[weekday(date)] * trend);
  return { sessions, conversions: binomial(rnd, sessions, r.conversion) };
}

export function sessionsTotalDay(ctx: Ctx, date: IsoDate): number {
  const rnd = seeded(`${ctx.profile.seed}|sessions|${date}`);
  return poisson(rnd, ctx.profile.sessionsPerDay * WEEKDAY[weekday(date)] * (0.9 + rnd() * 0.2));
}

// ---- filters ----

const TABLES: Record<Exclude<FilterDimension, "platform">, keyof Pick<SiteProfile, "folders" | "countries" | "devices">> = {
  folder: "folders",
  country: "countries",
  device: "devices",
};

function share(table: Record<string, number>, filter: Filter): number {
  const picked = filter.values.reduce((sum, v) => sum + (table[v] ?? 0), 0);
  return filter.op === "in" ? picked : Math.max(0, 1 - picked);
}

/** The scaling the non-platform filters apply, and the ones this metric's source can't apply. */
export function filterEffect(ctx: Ctx, metric: MetricId, filters: Filter[]): { factor: number; unsupported: FilterDimension[] } {
  const source = DEFS[metric].source;
  let factor = 1;
  const unsupported: FilterDimension[] = [];
  for (const f of filters) {
    if (f.dim === "platform") continue;
    // A page filter applies to what's cited, not to whether the brand is named.
    const pageless = f.dim === "folder" && (metric === "mention_rate" || metric === "visibility_score");
    if (!SOURCE_DIMENSIONS[source].includes(f.dim) || pageless) unsupported.push(f.dim);
    else factor *= share(ctx.profile[TABLES[f.dim]], f);
  }
  return { factor, unsupported };
}

function platformsWithData(ctx: Ctx, metric: MetricId): PlatformId[] {
  const p = ctx.profile;
  const source = DEFS[metric].source;
  const keys = source === "logs" ? Object.keys(p.crawlers) : source === "prompt_runs" ? Object.keys(p.answers) : Object.keys(p.referrals);
  return keys as PlatformId[];
}

function platformFilter(filters: Filter[]): (p: PlatformId) => boolean {
  const f = filters.find((x) => x.dim === "platform");
  if (!f) return () => true;
  return (p) => (f.op === "in" ? f.values.includes(p) : !f.values.includes(p));
}

// ---- accumulation: per day, then per bucket ----

/** a, b, c mean different things per metric kind; see valueOf. */
type Acc = { a: number; b: number; c: number };

function dayAcc(ctx: Ctx, metric: MetricId, platforms: PlatformId[], date: IsoDate, factor: number): Acc | null {
  const acc: Acc = { a: 0, b: 0, c: 0 };
  let any = false;
  for (const platform of platforms) {
    switch (metric) {
      case "crawler_requests":
      case "crawler_urls_unique":
        acc.a += crawlerDay(ctx, platform, date) * factor;
        any = true;
        break;
      case "crawler_blocked":
        acc.a += blockedDay(ctx, platform, date) * factor;
        any = true;
        break;
      case "runs":
      case "mention_rate":
      case "citation_rate":
      case "citations":
      case "visibility_score": {
        const r = runsDay(ctx, platform, date);
        if (!r) break;
        any = true;
        const cited = Math.round(r.cited * factor);
        if (metric === "runs") acc.a += r.n;
        else if (metric === "citations") acc.a += Math.round(cited * 1.6);
        else {
          acc.a += metric === "citation_rate" ? cited : r.mentioned;
          acc.b += r.n;
          if (metric === "visibility_score") acc.c += r.cited;
        }
        break;
      }
      case "ai_referral_sessions":
      case "ai_conversions":
      case "ai_referral_share": {
        const r = referralDay(ctx, platform, date);
        if (!r) break;
        any = true;
        acc.a += (metric === "ai_conversions" ? r.conversions : r.sessions) * factor;
        break;
      }
    }
  }
  if (metric === "ai_referral_share") acc.b = sessionsTotalDay(ctx, date) * factor;
  if (!any) return null;
  return { a: Math.round(acc.a), b: acc.b, c: acc.c };
}

function add(x: Acc, y: Acc): Acc {
  return { a: x.a + y.a, b: x.b + y.b, c: x.c + y.c };
}

function valueOf(ctx: Ctx, metric: MetricId, acc: Acc): number | null {
  switch (DEFS[metric].kind) {
    case "count":
      return acc.a;
    case "unique": {
      // Coverage model: unique URLs grow slower than requests, so they never add up.
      const pages = ctx.profile.pages;
      return Math.round(pages * (1 - Math.exp(-acc.a / (pages * 5))));
    }
    case "rate":
      return acc.b > 0 ? acc.a / acc.b : null;
    case "score":
      return acc.b > 0 ? Math.round(100 * (0.6 * (acc.a / acc.b) + 0.4 * (acc.c / acc.b))) : null;
    case "share":
      return acc.b > 0 ? acc.a / acc.b : null;
  }
}

type Built = { points: Point[]; gaps: Gap[]; buckets: (Acc | null)[]; partial: boolean[]; total: Acc };

function build(ctx: Ctx, metric: MetricId, platforms: PlatformId[], range: { from: IsoDate; to: IsoDate }, grain: AnalyticsQuery["grain"], factor: number): Built {
  const src = ctx.profile.sources[DEFS[metric].source];
  const points: Point[] = [];
  const gapDays: { date: IsoDate; reason: GapReason }[] = [];
  const buckets: (Acc | null)[] = [];
  const partial: boolean[] = [];
  let total: Acc = { a: 0, b: 0, c: 0 };

  for (const bucket of bucketsOf(range.from, range.to, grain)) {
    let acc: Acc | null = null;
    // A bucket the range clips (a short first or last week) isn't a complete observation.
    let incomplete = bucket.from !== bucket.start || bucket.to !== addDays(nextBucket(bucket.start, grain), -1);
    for (let d = bucket.from; d <= bucket.to; d = addDays(d, 1)) {
      const av = available(ctx, src, d);
      const day = av.ok ? dayAcc(ctx, metric, platforms, d, factor) : null;
      if (!av.ok || !day) {
        gapDays.push({ date: d, reason: av.ok ? "before_history" : av.reason });
        if (acc) incomplete = true;
        continue;
      }
      if (av.partial) incomplete = true;
      acc = acc ? add(acc, day) : day;
    }
    if (acc && gapDays.some((g) => g.date >= bucket.from && g.date <= bucket.to)) incomplete = true;
    buckets.push(acc);
    partial.push(incomplete);
    if (!acc) continue;
    total = add(total, acc);
    const v = valueOf(ctx, metric, acc);
    if (v === null) continue;
    const point: Point = { t: bucket.from, v };
    if (DEFS[metric].kind === "rate") Object.assign(point, { k: acc.a, n: acc.b }, wilson(acc.a, acc.b));
    if (incomplete) point.partial = true;
    points.push(point);
  }

  return { points, gaps: mergeGaps(gapDays), buckets, partial, total };
}

function mergeGaps(days: { date: IsoDate; reason: GapReason }[]): Gap[] {
  const gaps: Gap[] = [];
  for (const { date, reason } of days) {
    const last = gaps.at(-1);
    if (last && last.reason === reason && addDays(last.to, 1) === date) last.to = date;
    else gaps.push({ from: date, to: date, reason });
  }
  return gaps;
}

function totalOf(ctx: Ctx, metric: MetricId, acc: Acc): Series["total"] {
  const v = valueOf(ctx, metric, acc) ?? 0;
  if (DEFS[metric].kind !== "rate") return { v };
  return { v, k: acc.a, n: acc.b, ...wilson(acc.a, acc.b), method: "wilson" };
}

/** Change vs the comparison, over the buckets both periods have complete (partial ones excluded, contract §2.3). */
function deltaOf(ctx: Ctx, metric: MetricId, current: Built, previous: Built): Delta | undefined {
  let cur: Acc = { a: 0, b: 0, c: 0 };
  let prev: Acc = { a: 0, b: 0, c: 0 };
  let used = 0;
  current.buckets.forEach((acc, i) => {
    const before = previous.buckets[i];
    if (!acc || !before || current.partial[i]) return;
    cur = add(cur, acc);
    prev = add(prev, before);
    used++;
  });
  if (!used) return undefined;
  const now = valueOf(ctx, metric, cur);
  const then = valueOf(ctx, metric, prev);
  if (now === null || then === null) return undefined;
  const abs = now - then;
  const delta: Delta = { abs, pct: then === 0 ? null : abs / then };
  if (DEFS[metric].kind === "rate") {
    delta.significant = proportionsDiffer(cur.a, cur.b, prev.a, prev.b);
    delta.method = "two_proportion";
  }
  return delta;
}

function compareRange(query: AnalyticsQuery): { from: IsoDate; to: IsoDate } | null {
  const c = query.compare;
  const days = diffDays(query.range.from, query.range.to) + 1;
  if (c.mode === "none") return null;
  if (c.mode === "previous_period") return { from: addDays(query.range.from, -days), to: addDays(query.range.from, -1) };
  if (c.mode === "previous_year") return { from: addDays(query.range.from, -364), to: addDays(query.range.to, -364) };
  return { from: c.from, to: c.to };
}

function qualifiersOf(metric: MetricId, total: Series["total"]): Qualifier[] {
  const q: Qualifier[] = [];
  if (DEFS[metric].source === "ga4") q.push("delayed_source", "restated");
  if (DEFS[metric].kind === "rate" && total.n !== undefined && total.n < 10) q.push("low_n");
  return q;
}

function seriesFor(ctx: Ctx, query: AnalyticsQuery, metric: MetricId, platforms: PlatformId[], key: SeriesKey, share = 1): Series {
  const def = DEFS[metric];
  const effect = filterEffect(ctx, metric, query.filters);
  const factor = effect.factor * share;
  const unsupported = effect.unsupported;
  const current = build(ctx, metric, platforms, query.range, query.grain, factor);
  const total = totalOf(ctx, metric, current.total);
  const series: Series = {
    metric,
    key,
    source: def.source,
    provenance: def.provenance,
    qualifiers: qualifiersOf(metric, total),
    unit: def.unit,
    definitionVersion: `${metric}@1`,
    points: current.points,
    total,
    unsupportedFilters: unsupported,
    gaps: current.gaps,
  };
  const cmp = compareRange(query);
  if (cmp) {
    const previous = build(ctx, metric, platforms, cmp, query.grain, factor);
    series.compare = { range: cmp, alignment: query.compare.mode === "previous_year" ? "weekday" : "index", points: previous.points };
    series.delta = deltaOf(ctx, metric, current, previous);
  }
  if (metric === "visibility_score") {
    const engines = ctx.profile.engines.filter((e) => e.status === "active" && platforms.includes(e.platform));
    const earliest = cmp?.from ?? query.range.from;
    const comparable = platforms.every((p) => {
      const since = ctx.profile.answers[p]?.since;
      return since === undefined || addDays(ctx.today, -since) <= earliest;
    });
    series.meta = { formulaVersion: "visibility_score@1", engines: engines.map((e) => e.label), promptCount: activePrompts(ctx), comparable };
  }
  return series;
}

export function sourceStatus(ctx: Ctx, source: SourceId): SourceStatus {
  const src = ctx.profile.sources[source];
  const tz = ctx.profile.site.timezone;
  const label = source === "logs" && ctx.profile.logsVia === "upload" ? "Server logs" : SOURCE_LABELS[source];
  if (!src) return { source, status: "not_connected", label, tz };
  const status: SourceStatus = { source, status: src.status, label, tz, note: src.note };
  if (src.lastDataMinutes !== undefined) {
    status.lastDataAt = new Date(ctx.now.getTime() - src.lastDataMinutes * 60_000).toISOString();
    status.lastSyncAt = status.lastDataAt;
  }
  if (src.historyFrom !== undefined && src.status !== "not_connected") status.historyFrom = addDays(ctx.today, -src.historyFrom);
  if (src.status !== "not_connected" && src.status !== "awaiting_first_data") {
    const outage = src.gaps?.find((g) => g.to === 0);
    status.dataThrough = addDays(ctx.today, -(outage ? outage.from + 1 : Math.max(1, src.dataThroughLag ?? 1)));
  }
  return status;
}

export function runQuery(ctx: Ctx, query: AnalyticsQuery): AnalyticsResponse {
  const series: Series[] = [];
  const sources = new Set<SourceId>();
  const included = platformFilter(query.filters);

  for (const metric of query.metrics) {
    const source = DEFS[metric].source;
    sources.add(source);
    const status = ctx.profile.sources[source]?.status ?? "not_connected";
    // Nothing to return yet: the UI explains why from `sources`.
    if (status === "not_connected" || status === "awaiting_first_data") continue;
    const platforms = platformsWithData(ctx, metric).filter(included);
    // Filtered to nothing: no series at all (a zero would be a different answer).
    if (!platforms.length) continue;

    if (!query.breakdown.length) {
      series.push(seriesFor(ctx, query, metric, platforms, {}));
      continue;
    }

    // By crawler (log metrics only): each platform's requests split across its crawlers.
    const byCrawler = query.breakdown.includes("crawler") && source === "logs";
    const each = byCrawler
      ? platforms.flatMap((p) => (CRAWLER_SPLIT[p] ?? []).map(({ crawler, share }) => seriesFor(ctx, query, metric, [p], { crawler, platform: p }, share)))
      : platforms.map((p) => seriesFor(ctx, query, metric, [p], { platform: p }));
    const order = (s: Series) => s.total.n ?? s.total.v;
    each.sort((x, y) => order(y) - order(x));
    const limit = query.limit ?? each.length;
    const named = each.slice(0, limit);
    const rest = each.slice(limit);
    series.push(...named);
    if (query.rest && rest.length) {
      const members = [...new Set(rest.map((s) => ("platform" in s.key ? s.key.platform! : null)).filter((p): p is PlatformId => !!p))];
      if (!byCrawler) series.push(seriesFor(ctx, query, metric, members, { __rest__: true, count: members.length, members }));
      // By crawler, "All others" is the rest of one platform's crawlers (the chart breaks down one platform at a time).
      else if (members.length === 1) {
        const share = rest.reduce((sum, s) => sum + (CRAWLER_SPLIT[members[0]]?.find((c) => "crawler" in s.key && c.crawler === s.key.crawler)?.share ?? 0), 0);
        series.push(seriesFor(ctx, query, metric, members, { __rest__: true, count: rest.length, members }, share));
      }
    }
  }

  return {
    series,
    sources: [...sources].map((s) => sourceStatus(ctx, s)),
    query: { grainUsed: query.grain, cached: false, ms: 0 },
  };
}
