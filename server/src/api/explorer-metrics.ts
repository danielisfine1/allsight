// The Explorer's metrics and dimensions (W5-F; contract-for-ui §6 the metric
// catalog, §7 the dimension × source matrix): which table each metric reads,
// how its rows add up, which dimensions its source records, and which rows
// sit behind its points. explorer.ts runs the queries; explorer-rows.ts reads
// the rows.
//
// Every metric reads one table group ("family"), all of them rollups except
// the readiness ones, which are facts small enough per site and day that the
// Readiness screen reads them directly too (README, Data):
//
//   crawl        rollup.crawl_page_day, from the site's crawler source (logs
//                or Cloudflare, never both: C5)
//   answers      rollup.answer_day: runs, mentions, citations of the site,
//                the visibility score
//   cited_pages  rollup.citation_page_day: citations of the site's own pages
//                (citations by page or folder)
//   urls         rollup.citation_url_day: every cited URL and domain, by owner
//   mentions     rollup.mention_day: runs naming the brand or a competitor
//   readiness    facts.readiness_checks: each day's checks
//   scores       facts.page_scores: each watched page's structure score
//
// Families built from prompt runs share their denominators: a rate's n is the
// completed runs in rollup.answer_day for the series' platform, engine,
// prompt and market, whatever else the series is keyed by (a competitor, a
// cited domain), and a day is known when runs completed on it.

import { AREAS, CHECKS } from "../readiness/checks.ts";
import type { ExplorerDimension, ExplorerMetricId, ExplorerRowKind, ExplorerUnit, Provenance, Qualifier, SourceId } from "./contract.ts";

export type Family = "crawl" | "answers" | "cited_pages" | "urls" | "mentions" | "readiness" | "scores";

/**
 * How a metric's rows add up over a bucket or a range:
 *   count   the sum of `v`
 *   unique  distinct `item`s (non-additive: never summed from smaller buckets)
 *   ratio   k ÷ n, both from the metric's own rows
 *   rate    k ÷ n, k from the metric's rows, n the completed runs (the denominators)
 *   score   the visibility score over prompt × engine × market cells
 *   mean    sum ÷ n (a mean position)
 *   state   a per-day state: the bucket's last day with data (a count of rows, or their mean)
 */
export type Kind = "count" | "unique" | "ratio" | "rate" | "score" | "mean" | "state";

export type MetricSpec = {
  id: ExplorerMetricId;
  family: Family;
  kind: Kind;
  unit: ExplorerUnit;
  /** Per source where it differs (crawl: logs measured, Cloudflare reported). */
  provenance: Provenance;
  qualifiers?: Qualifier[];
  version: number;
  /** SQL per output column over the family's tables (see FAMILIES): v, k, n, item. */
  v?: string;
  k?: string;
  n?: string;
  item?: string;
  /** Extra SQL conditions on its rows. */
  where?: string;
  /** Without this dimension in the key or a filter, only the rows `where` matches (a mean position is the brand's unless asked per entity). */
  narrow?: { dim: ExplorerDimension; where: string };
  /** state metrics: the day's mean of v, not its count of rows. */
  mean?: boolean;
  /** Dimensions it can't use though its family records them. */
  without?: ExplorerDimension[];
  /** A dimension every series carries (a competitor's mention rate is per competitor). */
  implicit?: ExplorerDimension;
  /** Counts requests that failed verification (spoofed user agents) too; every other crawler metric leaves them out. */
  includesFailed?: boolean;
  rows: ExplorerRowKind | null;
  /** No rollup for it yet: listed, never charted. */
  unavailable?: string;
};

const FOLDER = `case when p.path = '/' then '/' else '/' || split_part(p.path, '/', 2) || '/' end`;
const AREA = `case ${CHECKS.map((c) => `when k.check_id = '${c.id}' then '${c.area}'`).join(" ")} else split_part(k.check_id, '.', 1) end`;

export type FamilySpec = {
  /** The table, aliased; `joins` are added when a dimension or filter needs them. */
  from: string;
  day: string;
  dims: Partial<Record<ExplorerDimension, string>>;
  /** Joins by the alias a dimension's SQL uses. */
  joins: Record<string, string>;
  /** The column holding the prompt (pooled intervals cluster by prompt). */
  prompt?: string;
  /** Built from prompt runs: denominators and known days come from rollup.answer_day. */
  runs: boolean;
};

export const FAMILIES: Record<Family, FamilySpec> = {
  crawl: {
    from: "rollup.crawl_page_day r",
    day: "r.day",
    dims: {
      platform: "r.platform_id",
      crawler: "r.crawler_id",
      crawler_purpose: "c.purpose",
      verification: "r.verification",
      status_class: "case when r.blocked then 'refused' else r.status_class end",
      page: "r.page_id::text",
      folder: FOLDER,
    },
    joins: {
      c: "join ref.crawlers c on c.crawler_id = r.crawler_id",
      p: "join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id",
    },
    runs: false,
  },
  answers: {
    from: "rollup.answer_day a",
    day: "a.day",
    dims: { platform: "a.platform_id", engine: "a.engine_id", prompt: "a.prompt_id::text", market: "a.market_country" },
    joins: {},
    prompt: "a.prompt_id::text",
    runs: true,
  },
  cited_pages: {
    from: "rollup.citation_page_day cp",
    day: "cp.day",
    dims: { platform: "cp.platform_id", engine: "cp.engine_id", prompt: "cp.prompt_id::text", page: "cp.page_id::text", folder: FOLDER },
    joins: { p: "join core.pages p on p.client_id = cp.client_id and p.site_id = cp.site_id and p.page_id = cp.page_id" },
    prompt: "cp.prompt_id::text",
    runs: true,
  },
  urls: {
    from: "rollup.citation_url_day u",
    day: "u.day",
    dims: { platform: "u.platform_id", engine: "u.engine_id", prompt: "u.prompt_id::text", citation_owner: "u.owner", cited_domain: "u.domain" },
    joins: {},
    prompt: "u.prompt_id::text",
    runs: true,
  },
  mentions: {
    from: "rollup.mention_day m",
    day: "m.day",
    dims: { platform: "m.platform_id", engine: "m.engine_id", prompt: "m.prompt_id::text", entity: "m.entity_key" },
    joins: {},
    prompt: "m.prompt_id::text",
    runs: true,
  },
  readiness: {
    from: "facts.readiness_checks k",
    day: "k.day",
    dims: { check: "k.check_id", check_area: AREA, check_status: "k.status" },
    joins: {},
    runs: false,
  },
  scores: {
    from: "facts.page_scores s",
    day: "s.day",
    dims: { page: "s.page_id::text" },
    joins: {},
    runs: false,
  },
};

/** The dimensions rollup.answer_day records: a rate's denominator is keyed by these. */
export const RUN_DIMS: ExplorerDimension[] = ["platform", "engine", "prompt", "market"];

export const METRICS: MetricSpec[] = [
  { id: "crawler_requests", family: "crawl", kind: "count", unit: "count", provenance: "measured", version: 1, v: "r.requests", rows: "crawler_hit" },
  {
    id: "crawler_urls_unique",
    family: "crawl",
    kind: "unique",
    unit: "count",
    provenance: "measured",
    version: 1,
    item: "r.page_id::text",
    where: "r.requests > 0",
    // One page's distinct pages is always 1.
    without: ["page"],
    rows: "crawler_hit",
  },
  { id: "crawler_blocked", family: "crawl", kind: "count", unit: "count", provenance: "measured", version: 1, v: "r.requests", where: "r.blocked", rows: "crawler_hit" },
  {
    id: "crawler_verified_share",
    family: "crawl",
    kind: "ratio",
    unit: "ratio",
    provenance: "measured",
    version: 1,
    k: "case when r.verification = 'verified' then r.requests else 0 end",
    n: "r.requests",
    without: ["verification"],
    includesFailed: true,
    rows: "crawler_hit",
  },
  { id: "runs", family: "answers", kind: "count", unit: "count", provenance: "measured", version: 1, v: "a.runs", rows: "run" },
  { id: "runs_failed", family: "answers", kind: "count", unit: "count", provenance: "measured", version: 1, v: "a.runs_failed", rows: "run" },
  { id: "mention_rate", family: "answers", kind: "rate", unit: "ratio", provenance: "sampled", version: 1, k: "a.mentioned", n: "a.runs", rows: "run" },
  { id: "citation_rate", family: "answers", kind: "rate", unit: "ratio", provenance: "sampled", version: 1, k: "a.cited", n: "a.runs", rows: "run" },
  // By page or folder, citations read rollup.citation_page_day (familyOf).
  { id: "citations", family: "answers", kind: "count", unit: "count", provenance: "sampled", version: 1, v: "a.own_citations", rows: "citation" },
  {
    id: "visibility_score",
    family: "answers",
    kind: "score",
    unit: "score",
    provenance: "estimated",
    version: 1,
    k: "a.mentioned",
    n: "a.runs",
    v: "a.cited",
    item: "a.prompt_id::text || '|' || a.engine_id || '|' || a.market_country",
    where: "not a.branded",
    rows: "run",
  },
  {
    id: "cited_urls_unique",
    family: "urls",
    kind: "unique",
    unit: "count",
    provenance: "sampled",
    version: 1,
    item: "u.url",
    where: "u.cited_runs > 0",
    rows: "citation",
  },
  {
    id: "cited_domains_unique",
    family: "urls",
    kind: "unique",
    unit: "count",
    provenance: "sampled",
    version: 1,
    item: "u.domain",
    where: "u.cited_runs > 0",
    without: ["cited_domain"],
    rows: "citation",
  },
  {
    id: "citation_share",
    family: "urls",
    kind: "ratio",
    unit: "ratio",
    provenance: "sampled",
    version: 1,
    k: "case when u.owner = 'own' then u.citations else 0 end",
    n: "u.citations",
    where: "u.citations > 0",
    without: ["citation_owner", "cited_domain"],
    rows: "citation",
  },
  {
    id: "competitor_mention_rate",
    family: "mentions",
    kind: "rate",
    unit: "ratio",
    provenance: "sampled",
    version: 1,
    k: "m.runs",
    implicit: "entity",
    rows: "mention",
  },
  {
    id: "avg_position",
    family: "mentions",
    kind: "mean",
    unit: "rank",
    provenance: "sampled",
    version: 1,
    v: "m.position_sum",
    n: "m.runs",
    narrow: { dim: "entity", where: "m.entity_key = 'brand'" },
    rows: "mention",
  },
  {
    id: "ai_landing_requests",
    family: "crawl",
    kind: "count",
    unit: "count",
    provenance: "measured",
    version: 1,
    rows: "referral",
    unavailable: "AI-referred page requests from the logs get their rollup with the Traffic section; the rows are already kept.",
  },
  { id: "ai_referral_sessions", family: "answers", kind: "count", unit: "count", provenance: "reported", version: 1, rows: null, unavailable: "AI-referred visits need GA4 or the tracking tag; neither is read here yet." },
  { id: "ai_referral_share", family: "answers", kind: "ratio", unit: "ratio", provenance: "reported", version: 1, rows: null, unavailable: "The share of AI-referred visits needs GA4 or the tracking tag; neither is read here yet." },
  { id: "ai_conversions", family: "answers", kind: "count", unit: "count", provenance: "reported", version: 1, rows: null, unavailable: "Key events need GA4; it isn't read here yet." },
  { id: "readiness_checks", family: "readiness", kind: "state", unit: "count", provenance: "measured", version: 1, rows: "check" },
  {
    id: "page_score",
    family: "scores",
    kind: "state",
    unit: "score",
    provenance: "measured",
    version: 1,
    v: "s.score",
    where: "s.score is not null",
    mean: true,
    rows: "page_score",
  },
];

export const METRIC_IDS = METRICS.map((m) => m.id);

export function metricSpec(id: ExplorerMetricId): MetricSpec {
  return METRICS.find((m) => m.id === id)!;
}

/** The family a metric reads for a query: citations by page or folder read the cited-pages rollup. */
export function familyOf(spec: MetricSpec, dims: Set<string>): Family {
  if (spec.id === "citations" && (dims.has("page") || dims.has("folder"))) return "cited_pages";
  return spec.family;
}

/** The dimensions a metric can break down and filter by. */
export function dimensionsOf(spec: MetricSpec): ExplorerDimension[] {
  const own = Object.keys(FAMILIES[spec.family].dims) as ExplorerDimension[];
  // Citations can also go by page and folder (from the cited-pages rollup), and then not by market.
  const extra: ExplorerDimension[] = spec.id === "citations" ? ["page", "folder"] : [];
  return [...own, ...extra].filter((d) => !spec.without?.includes(d));
}

/** Can this metric, read from this family, use this dimension? */
export function supports(spec: MetricSpec, family: Family, dim: string): boolean {
  if (spec.without?.includes(dim as ExplorerDimension)) return false;
  return dim in FAMILIES[family].dims;
}

/** The source a family's numbers come from. */
export function sourceOf(family: Family, crawl: "logs" | "cloudflare"): SourceId {
  if (family === "crawl") return crawl;
  if (family === "readiness" || family === "scores") return "site_fetch";
  return "prompt_runs";
}

/** Its provenance from a source: Cloudflare's crawler numbers are reported, by user agent only. */
export function provenanceOf(spec: MetricSpec, source: SourceId): { provenance: Provenance; qualifiers: Qualifier[] } {
  if (spec.family === "crawl" && source === "cloudflare") return { provenance: "reported", qualifiers: ["unverified_bots_included"] };
  return { provenance: spec.provenance, qualifiers: spec.qualifiers ?? [] };
}

/** Readiness check titles and areas, for labels and rows. */
export const CHECK_TITLES = new Map(CHECKS.map((c) => [c.id, c.title]));
export const CHECK_AREAS = new Map(CHECKS.map((c) => [c.id, c.area]));
export { AREAS };
