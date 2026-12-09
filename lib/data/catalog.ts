// Labels, definitions and fixed assignments the UI needs before any data
// arrives: the metric catalog (contract-for-ui §6), platform colour slots
// (06-design-system §3.3), source names (§3), and the words in 03 §9.

import type {
  CrawlerPurpose,
  DecisionCategory,
  EvidenceCode,
  FilterDimension,
  GapReason,
  MetricId,
  PlatformId,
  Provenance,
  Qualifier,
  SourceId,
  StatusClass,
  Unit,
} from "./types";

export type MetricInfo = {
  label: string;
  /** The one-sentence definition shown in the ⓘ popover. */
  definition: string;
  unit: Unit;
  /** Whether more is good for a site that wants AI visibility; drives delta colour. */
  polarity: "up_good" | "down_good" | "neutral";
  family: "crawl" | "answers" | "traffic";
};

export const METRICS: Record<MetricId, MetricInfo> = {
  runs: {
    label: "Runs",
    definition: "Prompt runs completed through the providers' APIs.",
    unit: "count",
    polarity: "neutral",
    family: "answers",
  },
  mention_rate: {
    label: "Mentioned",
    definition: "Share of runs whose answer names the brand or one of its aliases (rule-based match).",
    unit: "ratio",
    polarity: "up_good",
    family: "answers",
  },
  citation_rate: {
    label: "Cited",
    definition: "Share of runs that cite at least one URL on the site's hosts. Retrieved-but-not-cited URLs don't count.",
    unit: "ratio",
    polarity: "up_good",
    family: "answers",
  },
  citations: {
    label: "Citations",
    definition: "Citation entries pointing at the site's URLs.",
    unit: "count",
    polarity: "up_good",
    family: "answers",
  },
  visibility_score: {
    label: "Visibility score",
    definition: "A composite from 0 to 100: 0.6 × mention rate + 0.4 × citation rate (formula v1). Comparable only across the same engines and prompts.",
    unit: "score",
    polarity: "up_good",
    family: "answers",
  },
  crawler_requests: {
    label: "Crawler requests",
    definition: "Requests by known AI crawlers and agents. Verified and unverified crawlers are counted separately.",
    unit: "count",
    polarity: "up_good",
    family: "crawl",
  },
  crawler_urls_unique: {
    label: "Pages crawled",
    definition: "Distinct URLs AI crawlers fetched in the range. Not the sum of the daily counts.",
    unit: "count",
    polarity: "up_good",
    family: "crawl",
  },
  crawler_blocked: {
    label: "Blocked requests",
    definition: "Crawler requests refused with 401, 402, 403 or 429, or blocked at the edge.",
    unit: "count",
    polarity: "down_good",
    family: "crawl",
  },
  ai_referral_sessions: {
    label: "AI-referred visits",
    definition: "Sessions whose entry referrer or UTM source is an AI platform.",
    unit: "count",
    polarity: "up_good",
    family: "traffic",
  },
  ai_referral_share: {
    label: "Share of all visits",
    definition: "AI-referred visits divided by all visits, both from the same source.",
    unit: "ratio",
    polarity: "up_good",
    family: "traffic",
  },
  ai_conversions: {
    label: "Key events",
    definition: "Key events (GA4) in AI-referred sessions.",
    unit: "count",
    polarity: "up_good",
    family: "traffic",
  },
};

export type PlatformInfo = {
  name: string;
  /** Categorical slot 1–8, or "context" for everything folded into All others. */
  slot: number | "context";
  monogram: string;
};

// Colour follows the entity, never its rank (06 §3.3).
export const PLATFORMS: Record<PlatformId, PlatformInfo> = {
  openai: { name: "OpenAI", slot: 1, monogram: "O" },
  google: { name: "Google", slot: 2, monogram: "G" },
  anthropic: { name: "Anthropic", slot: 3, monogram: "A" },
  perplexity: { name: "Perplexity", slot: 4, monogram: "P" },
  microsoft: { name: "Microsoft", slot: 5, monogram: "M" },
  meta: { name: "Meta", slot: 6, monogram: "Me" },
  apple: { name: "Apple", slot: 7, monogram: "Ap" },
  bytedance: { name: "ByteDance", slot: 8, monogram: "B" },
  amazon: { name: "Amazon", slot: "context", monogram: "Am" },
  xai: { name: "xAI", slot: "context", monogram: "x" },
  mistral: { name: "Mistral", slot: "context", monogram: "Mi" },
  deepseek: { name: "DeepSeek", slot: "context", monogram: "D" },
  common_crawl: { name: "Common Crawl", slot: "context", monogram: "CC" },
};

export const PLATFORM_IDS = Object.keys(PLATFORMS) as PlatformId[];

export const ALL_OTHERS = "All others";

/** The CSS colour for a platform's series: its slot, or the context grey. */
export function platformColor(platform: PlatformId | "rest"): string {
  if (platform === "rest") return "var(--chart-context)";
  const slot = PLATFORMS[platform].slot;
  return slot === "context" ? "var(--chart-context)" : `var(--chart-${slot})`;
}

export const SOURCES: Record<SourceId, { label: string; owner?: string }> = {
  logs: { label: "Server logs" },
  cloudflare: { label: "Cloudflare analytics", owner: "Cloudflare" },
  cloudflare_config: { label: "Cloudflare settings" },
  prompt_runs: { label: "API answers" },
  site_fetch: { label: "robots.txt fetch" },
  ga4: { label: "Google Analytics 4", owner: "GA4" },
  tag: { label: "Tracking tag" },
  gsc: { label: "Search Console", owner: "Search Console" },
  bing: { label: "Bing Webmaster Tools", owner: "Bing" },
};

export const PROVENANCE: Record<Provenance, { label: string; explanation: string }> = {
  measured: {
    label: "Measured",
    explanation: "Observed directly by AllSight: your server logs, our tag, or our fetch of your site.",
  },
  reported: {
    label: "Reported",
    explanation: "Reported by {source} under its own definitions, sampling and delays. AllSight shows it as received.",
  },
  sampled: {
    label: "Sampled",
    explanation:
      "From a limited number of test runs through the provider's API. Answers vary from run to run; the shaded band shows the likely range.",
  },
  estimated: {
    label: "Estimated",
    explanation: "Calculated or modelled from other numbers. See how it's calculated.",
  },
  ai_generated: {
    label: "AI-generated",
    explanation: "Written or classified by an AI model. It can be wrong. Check the evidence linked below.",
  },
};

export const QUALIFIERS: Record<Qualifier, string> = {
  ai_classified: "AI-classified",
  thresholded: "Thresholded by GA4",
  provider_sampled: "Sampled by provider",
  delayed_source: "Delayed source",
  unverified_bots_included: "Includes unverified bots",
  restated: "Revised by source",
  low_n: "Few runs",
};

export const GAP_REASONS: Record<GapReason, string> = {
  not_connected: "Not connected",
  before_history: "Before history",
  sync_failed: "Sync failed",
  token_expired: "Access expired",
  quota_exceeded: "Provider quota reached",
  collector_outage: "Collector stopped",
  source_delay: "Not yet reported by the source",
  paused: "Paused",
  budget_exhausted: "Budget reached",
};

// Evidence ladder labels, verbatim (contract-for-ui §8, uiux 07 §5.1).
export const EVIDENCE: Record<EvidenceCode, { label: string; strength: 0 | 1 | 2 | 3 }> = {
  insufficient_data: { label: "Not enough data", strength: 0 },
  no_detectable_change: { label: "No detectable change", strength: 0 },
  change_confounded: { label: "Changed, with other changes in play", strength: 1 },
  correlated: { label: "Changed after this decision", strength: 2 },
  supported_by_control: { label: "Changed more than comparable pages", strength: 3 },
  randomized: { label: "Shown by a controlled test", strength: 3 },
};

export const DECISION_CATEGORIES: Record<DecisionCategory, string> = {
  crawler_access: "Crawler access / robots.txt",
  edge_permissions: "AI crawler permissions at the edge",
  structured_data: "Structured data",
  new_content: "New content",
  content_update: "Content update",
  technical_seo: "Technical SEO",
  internal_linking: "Internal linking",
  sitemap: "Sitemap / llms.txt",
  migration: "Site migration or redesign",
  off_site: "Off-site / PR",
  other: "Other",
};

export const FILTER_DIMENSIONS: Record<FilterDimension, { label: string; plural: string }> = {
  platform: { label: "Platform", plural: "platforms" },
  folder: { label: "Folder", plural: "folders" },
  country: { label: "Country", plural: "countries" },
  device: { label: "Device", plural: "devices" },
};

/** Which filters each source can apply (contract-for-ui §7). */
export const SOURCE_DIMENSIONS: Record<SourceId, FilterDimension[]> = {
  logs: ["platform", "folder", "country", "device"],
  cloudflare: ["platform", "folder", "country", "device"],
  cloudflare_config: [],
  prompt_runs: ["platform", "folder"],
  site_fetch: ["folder"],
  ga4: ["platform", "folder", "country", "device"],
  tag: ["platform", "folder", "country", "device"],
  gsc: ["folder", "country", "device"],
  bing: ["folder"],
};

// Crawler purpose (contract C4) and status classes (contract §6B), as the UI names them (03 §9).
export const CRAWLER_PURPOSES: Record<CrawlerPurpose, { label: string; explanation: string }> = {
  training: { label: "Training", explanation: "Collects pages to train AI models." },
  search_index: { label: "Search index", explanation: "Builds the index an AI assistant searches when it answers." },
  user_fetch: { label: "User fetch", explanation: "Fetches a page when a person asks the assistant about it. Often ignores robots.txt by its operator's own rules." },
  agent: { label: "Agent", explanation: "Browses and acts on a page for a person." },
};

export const STATUS_CLASSES: Record<StatusClass, { label: string; tone: "good" | "neutral" | "warning" | "serious" | "critical" }> = {
  "2xx": { label: "2xx OK", tone: "good" },
  "3xx": { label: "3xx Redirect", tone: "neutral" },
  // The server's rollups keep a status class and whether it was a refusal, so every 401, 402, 403 and 429 counts here and "429" stays 0 until exact codes are kept.
  "403": { label: "Refused (401–403, 429)", tone: "serious" },
  "429": { label: "429 Rate-limited", tone: "warning" },
  "4xx": { label: "Other 4xx", tone: "warning" },
  "5xx": { label: "5xx Server error", tone: "critical" },
};

export const STATUS_ORDER: StatusClass[] = ["2xx", "3xx", "403", "429", "4xx", "5xx"];
