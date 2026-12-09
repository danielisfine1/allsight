// What every MCP answer is made of: a number with its provenance (contract-for-ui
// §2), the words the UI uses for provenance, qualifiers, gaps and evidence
// (a copy of lib/data/catalog.ts's, which the server can't import), and the
// zod schemas the tools declare as their output.
//
// A Measure is one number as the UI shows it: its value, its class
// (measured / reported / sampled / estimated / ai_generated) and qualifiers,
// k of n with a 95% interval when sampled, the change against the compare
// period, and the gaps in it. A number we don't have is available: false
// with the reason, never a zero.

import * as z from "zod";
import { addDays, diffDays } from "../api/dates.ts";
import { wilson } from "../api/stats.ts";
import type { Gap as ContractGap, GapReason, MetricId, Provenance as ProvenanceId, Qualifier, Series, SourceStatus } from "../api/contract.ts";
import { metricDefinition, SOURCES, type SourceId } from "../reference.ts";

// ---- Words (lib/data/catalog.ts, contract-for-ui §8) ------------------------

export const PROVENANCE_WORDS: Record<ProvenanceId, string> = {
  measured: "Measured: observed directly by AllSight (server logs, our tag, or our fetch of the site).",
  reported: "Reported: from {source}, under its own definitions, sampling and delays, shown as received.",
  sampled: "Sampled: from a limited number of test runs through the provider's API (via API, not the consumer app); answers vary from run to run, so it comes as k of n with a 95% interval.",
  estimated: "Estimated: calculated or modelled from other numbers; see the formula.",
  ai_generated: "AI-generated: written or classified by an AI model; it can be wrong.",
};

export const QUALIFIER_WORDS: Record<Qualifier, string> = {
  ai_classified: "AI-classified",
  thresholded: "thresholded by GA4",
  provider_sampled: "sampled by the provider",
  delayed_source: "delayed source",
  unverified_bots_included: "includes unverified bots (identified by user agent only)",
  restated: "revised by the source",
  low_n: "few runs (under 10)",
};

export const GAP_WORDS: Record<GapReason, string> = {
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

/** The evidence ladder's badges, verbatim (06 §8). */
export const EVIDENCE_BADGES: Record<string, string> = {
  insufficient_data: "Not enough data",
  no_detectable_change: "No detectable change",
  change_confounded: "Changed, with other changes in play",
  correlated: "Changed after this decision",
  supported_by_control: "Changed more than comparable pages/prompts",
  randomized: "Shown by a controlled test",
};

export const METRIC_LABELS: Record<MetricId, string> = {
  crawler_requests: "AI crawler requests",
  crawler_urls_unique: "Pages crawled",
  crawler_blocked: "Refused crawler requests",
  runs: "Runs",
  mention_rate: "Mention rate",
  citation_rate: "Citation rate",
  citations: "Citations",
  visibility_score: "Visibility score",
  ai_referral_sessions: "AI-referred visits",
  ai_referral_share: "AI share of visits",
  ai_conversions: "Key events from AI visits",
};

export const API_SURFACE_NOTE =
  "Answers were obtained through the provider's API (via API). They are not what a person sees in the consumer app (ChatGPT, Claude, Perplexity), and the same prompt can be answered differently each time.";

export const sourceLabel = (source: string) => SOURCES.find((s) => s.id === source)?.label ?? source;

const count = (n: number) => new Intl.NumberFormat("en-US").format(Math.round(n));
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function provenanceNote(provenance: ProvenanceId, source: string, qualifiers: readonly string[] = []): string {
  const base = PROVENANCE_WORDS[provenance].replace("{source}", sourceLabel(source));
  const extra = qualifiers.map((q) => QUALIFIER_WORDS[q as Qualifier] ?? q);
  return extra.length ? `${base} Also: ${extra.join("; ")}.` : base;
}

/** "12 of 30 runs (40%; 95% interval 25–57%)"; under 5 runs, no percentage (contract-for-ui §12.5). */
export function kOfN(k: number, n: number, lo: number, hi: number, unit = "runs"): string {
  if (n < 5) return `${k} of ${n} ${unit} (too few for a percentage)`;
  return `${k} of ${n} ${unit} (${pct(k / n)}; 95% interval ${pct(lo)}–${pct(hi)})`;
}

// ---- Schemas ------------------------------------------------------------------

export const Provenance = z.enum(["measured", "reported", "sampled", "estimated", "ai_generated"]);
export const IsoDay = z.string().describe("A date, YYYY-MM-DD, in the site's timezone.");
export const Range = z.object({ from: IsoDay, to: IsoDay, days: z.number() });

export const Interval = z.object({ lo: z.number(), hi: z.number(), level: z.literal(0.95), method: z.string() });

/** k of n runs with its 95% Wilson interval: how every sampled rate goes out. */
export const Rate = z.object({
  k: z.number(),
  n: z.number().describe("Completed runs: the denominator."),
  interval: Interval.nullable(),
  display: z.string(),
});

export function rateOf(k: number, n: number): z.infer<typeof Rate> {
  if (!n) return { k, n, interval: null, display: "No completed runs in this range" };
  const w = wilson(k, n);
  return { k, n, interval: { ...w, level: 0.95, method: "wilson" }, display: kOfN(k, n, w.lo, w.hi) };
}

export const Gap = z.object({ from: IsoDay, to: IsoDay, reason: z.string(), label: z.string() });
export type GapOut = z.infer<typeof Gap>;

export const toGap = (g: ContractGap): GapOut => ({ from: g.from, to: g.to, reason: g.reason, label: GAP_WORDS[g.reason] ?? g.reason });

export const Measure = z.object({
  metric: z.string(),
  label: z.string(),
  available: z.boolean().describe("false: we don't have this number (see reason); it is not a zero."),
  value: z.number().nullable().describe("Counts as counts, rates as 0–1, the score as 0–100."),
  display: z.string(),
  unit: z.enum(["count", "ratio", "score"]),
  provenance: Provenance,
  provenanceNote: z.string(),
  qualifiers: z.array(z.string()),
  source: z.string(),
  definitionVersion: z.string().nullable(),
  reason: z.string().optional(),
  k: z.number().optional(),
  n: z.number().optional(),
  interval: Interval.optional(),
  change: z
    .object({
      abs: z.number(),
      pct: z.number().nullable(),
      significant: z.boolean().optional().describe("Only for sampled rates (two-proportion test); absent means not tested."),
      method: z.string().optional(),
      versus: z.object({ from: IsoDay, to: IsoDay }),
      days: z.number().describe("The days compared: those both periods have complete, day for day. Can be fewer than the range."),
      display: z.string(),
    })
    .optional()
    .describe("Against the compare period, over only the days both periods have complete (days), so it isn't the change in the total."),
  gaps: z.array(Gap),
  scoreMeta: z.object({ formulaVersion: z.string(), engines: z.array(z.string()), promptCount: z.number(), comparable: z.boolean() }).optional(),
});
export type MeasureOut = z.infer<typeof Measure>;

export const SourceOut = z.object({
  source: z.string(),
  label: z.string(),
  status: z.string(),
  note: z.string().optional(),
  dataThrough: z.string().optional(),
  historyFrom: z.string().optional(),
  lastSyncAt: z.string().optional(),
});

export const toSource = (s: SourceStatus): z.infer<typeof SourceOut> => ({
  source: s.source,
  label: s.label,
  status: s.status,
  ...(s.note ? { note: s.note } : {}),
  ...(s.dataThrough ? { dataThrough: s.dataThrough } : {}),
  ...(s.historyFrom ? { historyFrom: s.historyFrom } : {}),
  ...(s.lastSyncAt ? { lastSyncAt: s.lastSyncAt } : {}),
});

export const SiteRef = z.object({ id: z.string(), host: z.string(), timezone: z.string() });

// ---- Builders ------------------------------------------------------------------

/**
 * The query API's delta, with the number of days it compares: day i of the
 * range against day i of the compare period, when both have a complete point
 * (api/query.ts deltaOf, at day grain).
 */
function changeOf(series: Series, from: string): MeasureOut["change"] {
  const d = series.delta;
  if (!d || !series.compare) return undefined;
  const complete = (points: Series["points"]) => new Set(points.filter((p) => !p.partial).map((p) => p.t));
  const now = complete(series.points);
  const then = complete(series.compare.points);
  const span = diffDays(series.compare.range.from, series.compare.range.to) + 1;
  let days = 0;
  for (let i = 0; i < span; i++) if (now.has(addDays(from, i)) && then.has(addDays(series.compare.range.from, i))) days++;
  let display: string;
  const sign = (x: number) => (x >= 0 ? "+" : "−");
  if (series.unit === "ratio") {
    display = `${sign(d.abs)}${Math.abs(Math.round(d.abs * 100))} percentage points`;
    display += d.significant === undefined ? "" : d.significant ? " (significant at 95%)" : " (not significant at 95%: within normal variation)";
  } else if (series.unit === "score") {
    display = `${sign(d.abs)}${Math.abs(d.abs).toFixed(1)} points`;
  } else {
    display = d.pct === null ? `${sign(d.abs)}${count(Math.abs(d.abs))} (from zero)` : `${sign(d.pct)}${Math.abs(Math.round(d.pct * 100))}% (${sign(d.abs)}${count(Math.abs(d.abs))})`;
  }
  return {
    abs: d.abs,
    pct: d.pct,
    ...(d.significant === undefined ? {} : { significant: d.significant }),
    ...(d.method ? { method: d.method } : {}),
    versus: series.compare.range,
    days,
    display: `${display}, over the ${days === 1 ? "1 day" : `${days} days`} both periods have complete`,
  };
}

/** One metric from a query answer (whose range starts on from), or why it has no number. */
export function measureOf(metric: MetricId, series: Series | undefined, status: SourceStatus, from: string): MeasureOut {
  const source = (series?.source ?? status.source) as SourceId;
  if (!series) {
    const definition = metricDefinition(metric, source);
    return {
      metric,
      label: METRIC_LABELS[metric],
      available: false,
      value: null,
      display: "Not available",
      unit: definition.unit,
      provenance: definition.provenance,
      provenanceNote: provenanceNote(definition.provenance, source, definition.qualifiers),
      qualifiers: definition.qualifiers,
      source,
      definitionVersion: `${metric}@${definition.version}`,
      reason: unavailable(metric, status),
      gaps: [],
    };
  }
  const t = series.total;
  let display = series.unit === "score" ? `${t.v.toFixed(1)} of 100` : count(t.v);
  if (series.unit === "ratio" && t.k !== undefined && t.n !== undefined) display = kOfN(t.k, t.n, t.lo ?? 0, t.hi ?? 1);
  const change = changeOf(series, from);
  return {
    metric,
    label: METRIC_LABELS[metric],
    available: true,
    value: t.v,
    display,
    unit: series.unit,
    provenance: series.provenance,
    provenanceNote: provenanceNote(series.provenance, series.source, series.qualifiers),
    qualifiers: series.qualifiers,
    source: series.source,
    definitionVersion: series.definitionVersion,
    ...(t.k !== undefined && t.n !== undefined ? { k: t.k, n: t.n } : {}),
    ...(t.lo !== undefined && t.hi !== undefined ? { interval: { lo: t.lo, hi: t.hi, level: 0.95 as const, method: t.method ?? "wilson" } } : {}),
    ...(change ? { change } : {}),
    gaps: series.gaps.map(toGap),
    ...(series.meta ? { scoreMeta: series.meta } : {}),
  };
}

function unavailable(metric: MetricId, status: SourceStatus): string {
  if (status.status === "not_connected") {
    if (status.source === "ga4") return "Google Analytics 4 isn't connected, so AI-referred visits aren't counted yet.";
    return `${status.label} isn't connected.`;
  }
  if (metric === "visibility_score") return "Not enough runs: the score needs a prompt run at least 5 times on one engine in the range.";
  return `No data from ${status.label} in this range.${status.note ? ` ${status.note}` : ""}`;
}
