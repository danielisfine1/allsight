import { CRAWLER_PURPOSES, PLATFORMS, SOURCES, platformColor } from "@/lib/data/catalog";
import type { ExplorerDimension, ExplorerFilterDimension, ExplorerMetricId, ExplorerSeries, PlatformId, SourceId } from "@/lib/data/types";

// The Explorer's words: what each metric means (the popover sentence,
// contract §6), how each dimension and its values are named, and how a
// series is labelled and coloured. Which metric can use which dimension is
// the server's (the catalog in every answer), never decided here.

export type MetricFamily = "crawlers" | "answers" | "traffic" | "readiness";

export const FAMILY_LABELS: Record<MetricFamily, string> = {
  crawlers: "AI crawlers",
  answers: "AI answers",
  traffic: "AI-referred visitors",
  readiness: "AI Readiness",
};

export const METRIC_INFO: Record<ExplorerMetricId, { label: string; family: MetricFamily; definition: string; noun?: string }> = {
  crawler_requests: { label: "Crawler requests", family: "crawlers", definition: "Requests by known AI crawlers and agents. Requests that failed verification (someone else using a crawler's name) aren't counted." },
  crawler_urls_unique: { label: "Pages crawled", family: "crawlers", definition: "Distinct pages AI crawlers fetched: over a week or the range, not the sum of the days." },
  crawler_blocked: { label: "Refused requests", family: "crawlers", definition: "Crawler requests your server or CDN answered 401, 402, 403 or 429." },
  crawler_verified_share: { label: "Verified share", family: "crawlers", definition: "Share of requests claiming an AI crawler's user agent that came from its operator's published IP ranges or reverse DNS.", noun: "requests" },
  runs: { label: "Runs", family: "answers", definition: "Prompt runs answered through the providers' APIs." },
  runs_failed: { label: "Failed runs", family: "answers", definition: "Prompt runs that failed: a provider error, a timeout, or the month's budget used up." },
  mention_rate: { label: "Mentioned", family: "answers", definition: "Share of runs whose answer names the brand or one of its aliases (rule-based match)." },
  citation_rate: { label: "Cited", family: "answers", definition: "Share of runs that cite at least one URL on the site. URLs an engine consulted without citing don't count." },
  citations: { label: "Citations", family: "answers", definition: "Citation entries pointing at the site's URLs." },
  visibility_score: { label: "Visibility score", family: "answers", definition: "0–100: 0.6 × mention rate + 0.4 × citation rate over unbranded prompts (formula v1). Comparable only across the same engines and prompts." },
  cited_urls_unique: { label: "Cited URLs", family: "answers", definition: "Distinct URLs answers cited, anyone's: break it down by owner to see yours, competitors' and others'." },
  cited_domains_unique: { label: "Cited domains", family: "answers", definition: "Distinct domains answers cited." },
  citation_share: { label: "Share of citations", family: "answers", definition: "Citations of the site's URLs ÷ every citation in the same answers.", noun: "citations" },
  competitor_mention_rate: { label: "Competitor mention rate", family: "answers", definition: "Share of runs naming each tracked brand: yours and each competitor's." },
  avg_position: { label: "Average position", family: "answers", definition: "Mean rank of the brand among the tracked brands an answer names (1 = named first), over the runs that name it." },
  ai_landing_requests: { label: "AI-referred page requests", family: "traffic", definition: "Page requests in the server logs whose Referer or utm_source is an AI assistant." },
  ai_referral_sessions: { label: "AI-referred visits", family: "traffic", definition: "Sessions whose entry referrer or UTM source is an AI platform." },
  ai_referral_share: { label: "Share of all visits", family: "traffic", definition: "AI-referred visits divided by all visits, both from the same source." },
  ai_conversions: { label: "Key events", family: "traffic", definition: "Key events (GA4) in AI-referred sessions." },
  readiness_checks: { label: "Readiness checks", family: "readiness", definition: "AI Readiness checks on the day they ran; break it down by result. A week shows its last checked day." },
  page_score: { label: "Page structure score", family: "readiness", definition: "Watched pages' structure scores (page_score@1, a documented checklist; never a prediction of citations). A week shows its last checked day." },
};

/** Whether more is good for a site that wants AI visibility: colours a change only when it means something (06 §3.6). */
export function polarityOf(metric: ExplorerMetricId): "up_good" | "down_good" | "neutral" {
  if (metric === "crawler_blocked" || metric === "runs_failed" || metric === "avg_position") return "down_good";
  if (metric === "readiness_checks" || metric === "runs" || metric === "cited_domains_unique" || metric === "cited_urls_unique") return "neutral";
  return "up_good";
}

export const DIMENSION_INFO: Record<ExplorerFilterDimension, { label: string; plural: string }> = {
  platform: { label: "Platform", plural: "platforms" },
  crawler: { label: "Crawler", plural: "crawlers" },
  crawler_purpose: { label: "Crawler purpose", plural: "purposes" },
  verification: { label: "Verification", plural: "results" },
  status_class: { label: "Status", plural: "statuses" },
  page: { label: "Page", plural: "pages" },
  folder: { label: "Folder", plural: "folders" },
  engine: { label: "Engine", plural: "engines" },
  prompt: { label: "Prompt", plural: "prompts" },
  market: { label: "Market", plural: "markets" },
  entity: { label: "Brand or competitor", plural: "brands" },
  cited_domain: { label: "Cited domain", plural: "domains" },
  citation_owner: { label: "Cited site", plural: "owners" },
  check: { label: "Readiness check", plural: "checks" },
  check_area: { label: "Readiness area", plural: "areas" },
  check_status: { label: "Check result", plural: "results" },
  country: { label: "Country", plural: "countries" },
  device: { label: "Device", plural: "devices" },
};

const VALUE_LABELS: Partial<Record<ExplorerDimension, Record<string, string>>> = {
  verification: { verified: "Verified", unverified: "Unverified", failed: "Failed verification" },
  status_class: { "2xx": "2xx OK", "3xx": "3xx Redirect", refused: "Refused (401–403, 429)", "4xx": "Other 4xx", "5xx": "5xx Server error", "1xx": "1xx", unidentified: "Status not seen" },
  citation_owner: { own: "Your site", competitor: "Competitors", third_party: "Everyone else" },
  check_status: { pass: "Pass", warn: "Warning", fail: "Fail", info: "Info", unknown: "Unknown" },
  entity: { brand: "You (brand)" },
};

/** A key value as people read it: the server's label when it sent one, then the UI's words, then the value. */
export function valueLabel(dim: ExplorerDimension, value: string, serverLabel?: string): string {
  if (dim === "entity" && value === "brand") return serverLabel ? `${serverLabel} (you)` : "You (brand)";
  // "ChatGPT · GPT-6 Luna · web search": the product and model are enough (every R1 engine searches).
  if (dim === "engine" && serverLabel) return serverLabel.split(" · ").slice(0, 2).join(" · ");
  if (serverLabel) return serverLabel;
  if (dim === "platform" && value in PLATFORMS) return PLATFORMS[value as PlatformId].name;
  if (dim === "crawler_purpose" && value in CRAWLER_PURPOSES) return CRAWLER_PURPOSES[value as keyof typeof CRAWLER_PURPOSES].label;
  if (dim === "market") return value.toUpperCase();
  return VALUE_LABELS[dim]?.[value] ?? value;
}

/** "GPTBot · 2xx OK"; "All others (12)"; the metric's name without a breakdown. */
export function seriesLabel(s: ExplorerSeries, withMetric: boolean): string {
  const metric = METRIC_INFO[s.metric].label;
  const key = s.rest
    ? `All others (${s.rest.count})`
    : (Object.entries(s.key) as [ExplorerDimension, string][]).map(([d, v]) => valueLabel(d, v, s.labels[d])).join(" · ");
  if (!key) return metric;
  return withMetric ? `${metric} · ${key}` : key;
}

/** Platforms keep their fixed colour (06 §3.3); other keys take the palette slots in order; All others is the context grey. */
export function seriesColor(s: ExplorerSeries, slot: number): string {
  if (s.rest) return "var(--chart-context)";
  const keys = Object.keys(s.key);
  if (keys.length === 1 && s.key.platform && s.key.platform in PLATFORMS) return platformColor(s.key.platform as PlatformId);
  return `var(--chart-${(slot % 8) + 1})`;
}

/** How a source is named next to a number. */
export function sourceLabel(source: SourceId): string {
  return SOURCES[source].owner ?? SOURCES[source].label;
}
