import "server-only";
import { todayIn, type IsoDate } from "@/lib/dates";
import { resolveCompare, resolveGrain, resolveRange, type ResolvedRange, type ViewState } from "@/lib/url-state";
import { getAnnotations, getAttention, getCapabilities, getChanges, getDecisions, getPageMovers, query } from ".";
import type {
  AnalyticsQuery,
  Annotation,
  AttentionItem,
  ChangeItem,
  DecisionRow,
  MetricId,
  PageMove,
  Series,
  Site,
  SiteCapabilities,
  SourceStatus,
} from "./types";

// The Site Overview's reads (05 §2.1, contract-for-backend §6 "Site overview"):
// the discovery path, the platform matrix, the trend, and the rule-based
// blocks, all for one range so their numbers agree.

export type OverviewData = {
  today: IsoDate;
  range: ResolvedRange;
  compare: { from: IsoDate; to: IsoDate; mode: string } | null;
  grain: "day" | "week" | "month";
  capabilities: SiteCapabilities;
  sources: SourceStatus[];
  path: Partial<Record<MetricId, Series>>;
  matrix: Series[];
  trend: { series: Series[]; sources: SourceStatus[] };
  annotations: Annotation[];
  attention: AttentionItem[];
  changes: ChangeItem[];
  movers: PageMove[];
  decisions: DecisionRow[];
};

const PATH_METRICS: MetricId[] = [
  "crawler_urls_unique",
  "crawler_requests",
  "mention_rate",
  "citation_rate",
  "visibility_score",
  "ai_referral_sessions",
  "ai_referral_share",
  "ai_conversions",
];

export const MATRIX_METRICS: MetricId[] = ["crawler_requests", "mention_rate", "citation_rate", "ai_referral_sessions", "ai_conversions"];

export async function getOverview(userId: string, site: Site, state: ViewState): Promise<OverviewData> {
  const today = todayIn(site.timezone);
  const capabilities = await getCapabilities(userId, site.id);
  const earliest = capabilities.sources.map((s) => s.historyFrom).filter((d): d is IsoDate => !!d).sort()[0];
  const range = resolveRange(state, today, earliest);
  const compare = resolveCompare(state.cmp, range);
  const grain = resolveGrain(state.grain, range);

  const base: Omit<AnalyticsQuery, "metrics" | "breakdown"> = {
    scope: { siteIds: [site.id] },
    filters: state.filters,
    range: { from: range.from, to: range.to, tz: "site" },
    compare: compare ? (compare.mode === "custom" ? { mode: "custom", from: compare.from, to: compare.to } : { mode: compare.mode }) : { mode: "none" },
    grain,
    unsupported: "ignore_and_flag",
  };

  const [path, matrix, trend, annotations, attention, changes, movers, decisions] = await Promise.all([
    query(userId, { ...base, metrics: PATH_METRICS, breakdown: [] }),
    query(userId, { ...base, metrics: MATRIX_METRICS, breakdown: ["platform"] }),
    // Charts cap at 7 series: 6 named platforms + All others (06 §3.3).
    query(userId, { ...base, metrics: [state.m], breakdown: ["platform"], limit: 6, rest: true }),
    getAnnotations(userId, { siteId: site.id, from: range.from, to: range.to }),
    getAttention(userId, site.id),
    getChanges(userId, site.id, state.filters),
    getPageMovers(userId, { siteId: site.id, filters: state.filters, range: { from: range.from, to: range.to }, compare: compare ? { from: compare.from, to: compare.to } : null }),
    getDecisions(userId, { siteId: site.id, limit: 5 }),
  ]);

  return {
    today,
    range,
    compare,
    grain,
    capabilities,
    sources: capabilities.sources,
    path: Object.fromEntries(path.series.map((s) => [s.metric, s])),
    matrix: matrix.series,
    trend: { series: trend.series, sources: trend.sources },
    annotations,
    attention,
    changes,
    movers,
    decisions,
  };
}
