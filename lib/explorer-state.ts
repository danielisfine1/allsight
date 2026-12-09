// The Explorer's own part of the URL (W5-F; uiux 03 §6.3, 05 §2.2): which
// metrics, broken down by what, the Explorer's filters, the crawler source,
// how many series, indexed or not, lines or small multiples.
// The range, compare, grain and the site's filters (platform, folder) are the
// control bar's (lib/url-state.ts), shared with every section. Defaults are
// left out, so links stay short; a saved view is this query string as is.
//
//   metrics=crawler_requests,mention_rate     up to four
//   by=crawler,status_class                   up to two
//   where=crawler_purpose:search_index,user_fetch   one per dimension; "!" negates: where=status_class:!refused
//   src=cloudflare  top=12  index=1  layout=multiples

import type { ExplorerDimension, ExplorerFilter, ExplorerMetricId, FilterDimension } from "./data/types";

export const EXPLORER_METRICS: ExplorerMetricId[] = [
  "crawler_requests", "crawler_urls_unique", "crawler_blocked", "crawler_verified_share",
  "runs", "runs_failed", "mention_rate", "citation_rate", "citations", "visibility_score",
  "cited_urls_unique", "cited_domains_unique", "citation_share", "competitor_mention_rate", "avg_position",
  "ai_landing_requests", "ai_referral_sessions", "ai_referral_share", "ai_conversions",
  "readiness_checks", "page_score",
];

export const EXPLORER_DIMENSIONS: ExplorerDimension[] = [
  "platform", "crawler", "crawler_purpose", "verification", "status_class", "page", "folder",
  "engine", "prompt", "market", "entity", "cited_domain", "citation_owner", "check", "check_area", "check_status",
];

/** Filters the control bar owns (lib/url-state.ts); the Explorer's `where` never repeats them. */
export const CONTROL_BAR_DIMS: FilterDimension[] = ["platform", "folder", "country", "device"];

export const MAX_METRICS = 4;
export const TOP_OPTIONS = [5, 7, 10, 12] as const;

export type ExplorerState = {
  metrics: ExplorerMetricId[];
  by: ExplorerDimension[];
  where: ExplorerFilter[];
  src: "logs" | "cloudflare" | null;
  top: number;
  index: boolean;
  layout: "lines" | "multiples";
};

export const DEFAULT_EXPLORER: ExplorerState = {
  metrics: ["crawler_requests"],
  by: [],
  where: [],
  src: null,
  top: 7,
  index: false,
  layout: "lines",
};

export const EXPLORER_KEYS = ["metrics", "by", "where", "src", "top", "index", "layout"];

type Input = URLSearchParams | Record<string, string | string[] | undefined>;

function all(input: Input, key: string): string[] {
  if (input instanceof URLSearchParams) return input.getAll(key);
  const v = input[key];
  return v === undefined ? [] : [v].flat();
}

const list = (value: string | undefined) => (value ?? "").split(",").map((v) => v.trim()).filter(Boolean);

export function parseExplorerState(input: Input): ExplorerState {
  const state: ExplorerState = { ...DEFAULT_EXPLORER, where: [] };
  const metrics = [...new Set(list(all(input, "metrics")[0]))].filter((m): m is ExplorerMetricId => (EXPLORER_METRICS as string[]).includes(m)).slice(0, MAX_METRICS);
  if (metrics.length) state.metrics = metrics;
  state.by = [...new Set(list(all(input, "by")[0]))].filter((d): d is ExplorerDimension => (EXPLORER_DIMENSIONS as string[]).includes(d)).slice(0, 2);
  const seen = new Set<string>();
  for (const raw of all(input, "where")) {
    const at = raw.indexOf(":");
    if (at < 1) continue;
    const dim = raw.slice(0, at) as ExplorerDimension;
    if (!(EXPLORER_DIMENSIONS as string[]).includes(dim) || (CONTROL_BAR_DIMS as string[]).includes(dim) || seen.has(dim)) continue;
    let rest = raw.slice(at + 1);
    const negated = rest.startsWith("!");
    if (negated) rest = rest.slice(1);
    const values = [...new Set(list(rest).map((v) => decodeURIComponent(v)))].filter((v) => v.length <= 500).slice(0, 200);
    if (!values.length) continue;
    seen.add(dim);
    state.where.push({ dim, op: negated ? "not_in" : "in", values });
  }
  const src = all(input, "src")[0];
  if (src === "logs" || src === "cloudflare") state.src = src;
  const top = Number(all(input, "top")[0]);
  if (Number.isInteger(top) && top >= 1 && top <= 12) state.top = top;
  state.index = all(input, "index")[0] === "1";
  if (all(input, "layout")[0] === "multiples") state.layout = "multiples";
  return state;
}

/** The Explorer's query-string pairs for a state, leaving out every default. */
export function explorerParams(state: ExplorerState): [string, string][] {
  const out: [string, string][] = [];
  if (state.metrics.join(",") !== DEFAULT_EXPLORER.metrics.join(",")) out.push(["metrics", state.metrics.join(",")]);
  if (state.by.length) out.push(["by", state.by.join(",")]);
  for (const f of state.where) out.push(["where", `${f.dim}:${f.op === "not_in" ? "!" : ""}${f.values.map((v) => encodeURIComponent(v)).join(",")}`]);
  if (state.src) out.push(["src", state.src]);
  if (state.top !== DEFAULT_EXPLORER.top) out.push(["top", String(state.top)]);
  if (state.index) out.push(["index", "1"]);
  if (state.layout !== "lines") out.push(["layout", state.layout]);
  return out;
}

/** The href for the Explorer with part of its state changed; the control bar's params (and any others) are kept. */
export function explorerHref(pathname: string, current: URLSearchParams, patch: Partial<ExplorerState>): string {
  const next = new URLSearchParams();
  for (const [key, value] of current) if (!EXPLORER_KEYS.includes(key)) next.append(key, value);
  for (const [key, value] of explorerParams({ ...parseExplorerState(current), ...patch })) next.append(key, value);
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}
