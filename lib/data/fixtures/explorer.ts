import type { Ctx } from "./common";
import { facetsFor } from "./content";
import { runQuery, sourceStatus } from "./generate";
import type {
  AnalyticsQuery,
  ExplorerDimension,
  ExplorerMetricId,
  ExplorerMetricInfo,
  ExplorerQuery,
  ExplorerResponse,
  ExplorerSeries,
  FacetValue,
  Filter,
  FilterDimension,
  MetricId,
} from "../types";

// The Explorer on a demo site (DEMO_DATA=1): the fixtures answer the
// universal query, so the Explorer offers what it can answer (the crawler and
// answer metrics, by platform, crawler metrics also by crawler) and says the
// rest isn't in the demo data. Never reached for a real site.

const DEMO_METRICS: Partial<Record<ExplorerMetricId, ExplorerDimension[]>> = {
  crawler_requests: ["platform", "crawler"],
  crawler_urls_unique: ["platform", "crawler"],
  crawler_blocked: ["platform", "crawler"],
  runs: ["platform"],
  mention_rate: ["platform"],
  citation_rate: ["platform"],
  citations: ["platform"],
  visibility_score: ["platform"],
};

const ALL: ExplorerMetricId[] = [
  "crawler_requests", "crawler_urls_unique", "crawler_blocked", "crawler_verified_share", "runs", "runs_failed", "mention_rate", "citation_rate",
  "citations", "visibility_score", "cited_urls_unique", "cited_domains_unique", "citation_share", "competitor_mention_rate", "avg_position",
  "ai_landing_requests", "ai_referral_sessions", "ai_referral_share", "ai_conversions", "readiness_checks", "page_score",
];

const CONTROL_BAR: FilterDimension[] = ["platform", "folder"];

export function demoExplore(ctx: Ctx, query: ExplorerQuery): ExplorerResponse {
  const catalog: ExplorerMetricInfo[] = ALL.map((id) => {
    const dims = DEMO_METRICS[id];
    const crawl = id.startsWith("crawler");
    return dims
      ? { id, available: true, source: crawl ? "logs" : "prompt_runs", provenance: id === "runs" || crawl ? "measured" : id === "visibility_score" ? "estimated" : "sampled", unit: id.endsWith("rate") ? "ratio" : id === "visibility_score" ? "score" : "count", dimensions: dims, rows: null }
      : { id, available: false, reason: "Not in the demo data.", source: null, provenance: "measured", unit: "count", dimensions: [], rows: null };
  });
  const metrics = query.metrics.filter((m): m is MetricId => m in DEMO_METRICS);
  const by = query.breakdown[0];
  const ok = query.breakdown.length <= 1 && (!by || metrics.every((m) => DEMO_METRICS[m]!.includes(by)));
  const sources = [sourceStatus(ctx, "logs"), sourceStatus(ctx, "prompt_runs")];
  const empty: ExplorerResponse = { series: [], truncated: [], catalog, sources, crawlerSources: [{ source: "logs", primary: true, historyFrom: null }], crawlerSource: "logs", ms: 0 };
  if (!metrics.length || !ok) return empty;
  const filters = query.filters.filter((f): f is Filter => (CONTROL_BAR as string[]).includes(f.dim));
  const unsupported = [...new Set(query.filters.filter((f) => !(CONTROL_BAR as string[]).includes(f.dim)).map((f) => f.dim))];
  const universal: AnalyticsQuery = {
    scope: { siteIds: [query.siteId] },
    metrics,
    breakdown: by ? [by as "platform" | "crawler"] : [],
    filters,
    range: { ...query.range, tz: "site" },
    compare: query.compare ? { mode: "custom", from: query.compare.from, to: query.compare.to } : { mode: "none" },
    grain: query.grain,
    limit: query.top ?? 7,
    rest: true,
    unsupported: "ignore_and_flag",
  };
  const res = runQuery(ctx, universal);
  const series: ExplorerSeries[] = res.series.map((s) => {
    const rest = "__rest__" in s.key;
    const key = rest ? {} : "crawler" in s.key ? { crawler: s.key.crawler } : "platform" in s.key && s.key.platform ? { platform: s.key.platform } : {};
    return {
      id: `${s.metric}:${rest ? "rest" : Object.entries(key).map(([d, v]) => `${d}=${v}`).join("&")}`,
      metric: s.metric,
      key,
      labels: {},
      ...(rest && "count" in s.key ? { rest: { count: s.key.count } } : {}),
      charted: true,
      source: s.source,
      provenance: s.provenance,
      qualifiers: s.qualifiers,
      unit: s.unit,
      definitionVersion: s.definitionVersion,
      points: s.points,
      ...(s.compare ? { compare: s.compare } : {}),
      total: s.total,
      ...(s.delta ? { delta: s.delta } : {}),
      unsupportedFilters: [...s.unsupportedFilters, ...unsupported],
      gaps: s.gaps,
    };
  });
  return { ...empty, series, sources: res.sources };
}

export function demoExplorerValues(ctx: Ctx, dim: ExplorerDimension, from: string, to: string): FacetValue[] {
  return dim === "platform" || dim === "folder" ? facetsFor(ctx, dim, from, to) : [];
}
