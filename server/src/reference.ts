// Global reference data (04 §5.1), the source of the ref tables' rows. The
// reference migration was written from this file (npm run ref:sql prints the
// SQL), and reference.test.ts checks the database still matches it, so a
// change here needs a new migration. The crawler registry and the price
// table have their own files (crawlers/registry.ts, engine/prices.ts).

import { PLATFORMS as CRAWLER_PLATFORMS, type Platform } from "./crawlers/registry.ts";
import { ENGINES } from "./engine/engines.ts";

/** Every platform (contract C4): the crawler registry's, plus operators with an engine or referrer but no documented crawler. */
export const PLATFORMS: Platform[] = [...CRAWLER_PLATFORMS, { id: "xai", name: "xAI" }, { id: "deepseek", name: "DeepSeek" }];

export type SourceId =
  | "logs" | "cloudflare" | "cloudflare_config" | "prompt_runs" | "site_fetch" | "ga4" | "tag" | "gsc" | "bing"
  | "gsc_genai_import" | "bing_ai_import";

export type ProvenanceClass = "measured" | "reported" | "sampled" | "estimated" | "ai_generated";

/** Data sources (contract-for-ui §3) and the class their data has by default. */
export const SOURCES: Array<{ id: SourceId; label: string; provenance: ProvenanceClass }> = [
  { id: "logs", label: "Server logs", provenance: "measured" },
  { id: "cloudflare", label: "Cloudflare analytics", provenance: "reported" },
  { id: "cloudflare_config", label: "Cloudflare settings", provenance: "measured" },
  { id: "prompt_runs", label: "API answers", provenance: "sampled" },
  { id: "site_fetch", label: "robots.txt fetch", provenance: "measured" },
  { id: "ga4", label: "Google Analytics 4", provenance: "reported" },
  { id: "tag", label: "Tracking tag", provenance: "measured" },
  { id: "gsc", label: "Search Console", provenance: "reported" },
  { id: "bing", label: "Bing Webmaster Tools", provenance: "reported" },
  { id: "gsc_genai_import", label: "Search Console AI import", provenance: "reported" },
  { id: "bing_ai_import", label: "Bing AI Performance import", provenance: "reported" },
];

export type EngineStatus = "active" | "provider_terms" | "no_api" | "retired";

export type EngineRow = {
  id: string;
  platform: string;
  label: string;
  status: EngineStatus;
  note: string | null;
  /** null for an engine we can't run (provider terms, no API). */
  version: number | null;
  provider: string | null;
  model: string | null;
  tool: string | null;
};

/** The engines (02 §1, D3, D6): the ones engine/engines.ts can run, and the surfaces we can't, with why. */
export const ENGINE_ROWS: EngineRow[] = [
  ...Object.values(ENGINES).map(({ spec }) => ({
    id: spec.id,
    platform: spec.platform,
    label: spec.label,
    status: "active" as const,
    note: null,
    version: spec.version,
    provider: spec.provider,
    model: spec.model,
    tool: spec.tool,
  })),
  {
    id: "microsoft.copilot",
    platform: "microsoft",
    label: "Copilot",
    status: "no_api",
    note: "Copilot: no API. Bing's AI Performance report can be imported as a CSV in a later release.",
    version: null,
    provider: null,
    model: null,
    tool: null,
  },
];

export type MetricId =
  | "runs" | "mention_rate" | "citation_rate" | "citations" | "visibility_score"
  | "crawler_requests" | "crawler_urls_unique" | "crawler_blocked"
  | "ai_referral_sessions" | "ai_referral_share" | "ai_conversions";

/** Decision categories (04 §13) and the metric a decision's evidence uses when it names none (06 §1). */
export const DECISION_CATEGORIES: Array<{ id: string; label: string; defaultMetric: MetricId }> = [
  { id: "crawler_access", label: "Crawler access / robots.txt", defaultMetric: "crawler_requests" },
  { id: "edge_permissions", label: "AI crawler permissions at the edge", defaultMetric: "crawler_requests" },
  { id: "structured_data", label: "Structured data", defaultMetric: "citation_rate" },
  { id: "new_content", label: "New content", defaultMetric: "crawler_requests" },
  { id: "content_update", label: "Content update", defaultMetric: "citation_rate" },
  { id: "technical_seo", label: "Technical SEO", defaultMetric: "crawler_requests" },
  { id: "internal_linking", label: "Internal linking", defaultMetric: "crawler_requests" },
  { id: "sitemap", label: "Sitemap / llms.txt", defaultMetric: "crawler_requests" },
  { id: "migration", label: "Site migration or redesign", defaultMetric: "crawler_requests" },
  { id: "off_site", label: "Off-site / PR", defaultMetric: "mention_rate" },
  { id: "other", label: "Other", defaultMetric: "mention_rate" },
];

export type Qualifier = "ai_classified" | "thresholded" | "provider_sampled" | "delayed_source" | "unverified_bots_included" | "restated" | "low_n";

export type MetricDefinition = {
  metric: MetricId;
  version: number;
  source: SourceId;
  provenance: ProvenanceClass;
  unit: "count" | "ratio" | "score";
  /** Qualifiers every series of this metric × source carries. Data-dependent ones (low_n, provider_sampled) are added per series. */
  qualifiers: Qualifier[];
  definition: string;
  formula: string | null;
};

const CRAWL = {
  crawler_requests: "Requests by known AI crawlers and agents. Verified and unverified crawlers are counted separately.",
  crawler_urls_unique: "Distinct URLs AI crawlers fetched in the range. Not the sum of the daily counts.",
  crawler_blocked: "Crawler requests refused with 401, 402, 403 or 429, or blocked at the edge.",
};

const TRAFFIC = {
  ai_referral_sessions: "Sessions whose entry referrer or UTM source is an AI platform.",
  ai_referral_share: "AI-referred visits divided by all visits, both from the same source.",
  ai_conversions: "Key events (GA4) in AI-referred sessions.",
};

/** The metric catalog in data (contract-for-ui §6, 04 §12): one row per metric × source. */
export const METRIC_DEFINITIONS: MetricDefinition[] = [
  ...(Object.keys(CRAWL) as Array<keyof typeof CRAWL>).flatMap((metric): MetricDefinition[] => [
    // Cloudflare GraphQL identifies crawlers by user agent only: every row is unverified.
    { metric, version: 1, source: "cloudflare", provenance: "reported", unit: "count", qualifiers: ["unverified_bots_included"], definition: CRAWL[metric], formula: null },
    { metric, version: 1, source: "logs", provenance: "measured", unit: "count", qualifiers: [], definition: CRAWL[metric], formula: null },
  ]),
  { metric: "runs", version: 1, source: "prompt_runs", provenance: "measured", unit: "count", qualifiers: [], definition: "Prompt runs completed through the providers' APIs.", formula: null },
  {
    metric: "mention_rate",
    version: 1,
    source: "prompt_runs",
    provenance: "sampled",
    unit: "ratio",
    qualifiers: [],
    definition: "Share of runs whose answer names the brand or one of its aliases (rule-based match).",
    formula: "runs mentioning the brand ÷ completed runs",
  },
  {
    metric: "citation_rate",
    version: 1,
    source: "prompt_runs",
    provenance: "sampled",
    unit: "ratio",
    qualifiers: [],
    definition: "Share of runs that cite at least one URL on the site's hosts. Retrieved-but-not-cited URLs don't count.",
    formula: "runs with ≥1 cited own URL ÷ completed runs",
  },
  {
    metric: "citations",
    version: 1,
    source: "prompt_runs",
    provenance: "sampled",
    unit: "count",
    qualifiers: [],
    definition: "Citation entries pointing at the site's URLs.",
    formula: null,
  },
  {
    metric: "visibility_score",
    version: 1,
    source: "prompt_runs",
    provenance: "estimated",
    unit: "score",
    qualifiers: [],
    definition: "A composite from 0 to 100: 0.6 × mention rate + 0.4 × citation rate (formula v1). Comparable only across the same engines and prompts.",
    formula: "100 × mean over unbranded prompt × engine × market cells with ≥ 5 runs of (0.6 × mention_rate + 0.4 × citation_rate)",
  },
  ...(Object.keys(TRAFFIC) as Array<keyof typeof TRAFFIC>).flatMap((metric): MetricDefinition[] => [
    { metric, version: 1, source: "ga4", provenance: "reported", unit: metric === "ai_referral_share" ? "ratio" : "count", qualifiers: ["delayed_source"], definition: TRAFFIC[metric], formula: null },
    { metric, version: 1, source: "tag", provenance: "measured", unit: metric === "ai_referral_share" ? "ratio" : "count", qualifiers: [], definition: TRAFFIC[metric], formula: null },
  ]),
  // W5-D: server logs count AI-referred landings under the same metric; no share or key events (no human visits are kept).
  {
    metric: "ai_referral_sessions",
    version: 1,
    source: "logs",
    provenance: "measured",
    unit: "count",
    qualifiers: [],
    definition:
      "AI-referred landings: requests whose Referer or utm_source names an AI platform, from the site's own server logs. Each is the first page of a visit an AI assistant sent; logs can't join a visit's later pages, so these are arrivals, not sessions.",
    formula: null,
  },
];

export function metricDefinition(metric: MetricId, source: SourceId): MetricDefinition {
  const found = METRIC_DEFINITIONS.find((d) => d.metric === metric && d.source === source);
  if (!found) throw new Error(`No definition for ${metric} from ${source}.`);
  return found;
}
