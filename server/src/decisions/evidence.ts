// Before / after for one decision and one metric (06), reduced to what this
// wave needs: the windows, the data on each side, the observed change with
// its interval, overlapping decisions as confounders, and the evidence
// label, "Not enough data" whenever there is too little to say anything.
// Versioned before_after@1: 06's impact_method@1 without the placebo check
// and controls, which come with the decision page.
//
//   windows   whole days in the site's timezone: L = 28 each side, settling
//             gaps of 3 days (crawlers) or 7 (answers) around the change and
//             its rollout, which belong to neither window (06 §2)
//   minimum   counts: 14 days with data in each window and a mean of at
//             least 5 a day on one side (a block can take the other to 0);
//             rates: 30 runs in each window (06 §7.2)
//   change    counts: daily mean, moving-block bootstrap interval; rates:
//             percentage points, Newcombe interval (06 §4)
//   label     interval includes 0 → no_detectable_change; another decision
//             overlapping the windows, or under 90% coverage →
//             change_confounded; otherwise correlated. Never "caused".
//   scope     crawler metrics: the decision's pages and platforms; answer
//             metrics: its platforms and prompts (a page's citations per
//             run aren't counted per page yet). Deleted decisions are
//             neither assessed nor confounders.
//
// Reads rollups only.

import type { MetricId } from "../reference.ts";
import { DECISION_CATEGORIES } from "../reference.ts";
import type { Tx } from "../tenant.ts";
import { addDays } from "../api/dates.ts";
import { crawlerSource } from "../api/sources.ts";
import { blockBootstrap, newcombe } from "../api/stats.ts";

export const EVIDENCE_METHOD = "before_after@1";

export type EvidenceCode = "insufficient_data" | "no_detectable_change" | "change_confounded" | "correlated" | "supported_by_control" | "randomized";

const LABELS: Record<MetricId, string> = {
  crawler_requests: "AI crawler requests",
  crawler_urls_unique: "Pages crawled",
  crawler_blocked: "Blocked crawler requests",
  runs: "Runs",
  mention_rate: "Mention rate",
  citation_rate: "Citation rate",
  citations: "Citations",
  visibility_score: "Visibility score",
  ai_referral_sessions: "AI-referred visits",
  ai_referral_share: "AI share of visits",
  ai_conversions: "Key events from AI visits",
};

export const COUNT_METRICS: MetricId[] = ["crawler_requests", "crawler_urls_unique", "crawler_blocked", "citations", "runs"];
export const RATE_METRICS: MetricId[] = ["mention_rate", "citation_rate"];

export type DecisionForEvidence = {
  id: string;
  siteId: string;
  occurredAt: Date;
  endedAt: Date | null;
  categoryId: string;
  expectedMetricId: string | null;
  pageIds: string[];
  platforms: string[];
  /** Prompts it is about: answer metrics count only their runs. None: every prompt. */
  promptIds?: string[];
};

type Window = { from: string; to: string };

export type Assessment = {
  decisionId: string;
  metric: MetricId;
  scope: { pages: number; platforms: string[] };
  windows: { before: Window; after: Window; settleDays: number };
  before: { v: number | null; n?: number; days: number };
  after: { v: number | null; n?: number; days: number };
  observedChange: { abs: number; pct: number | null } | null;
  estimatedEffect: { abs: number; pct: number | null; lo: number; hi: number; method: string } | null;
  /** at: when the other decision happened, or where the data gap's window starts (ISO). */
  confounders: Array<{ type: "concurrent_decision" | "data_gap"; ref: string; note: string; at: string }>;
  evidence: EvidenceCode;
  evidenceText: string;
  methodVersion: string;
  computedAt: string;
};

export function evidenceMetric(decision: Pick<DecisionForEvidence, "categoryId" | "expectedMetricId">): MetricId {
  const expected = decision.expectedMetricId as MetricId | null;
  if (expected && LABELS[expected]) return expected;
  return DECISION_CATEGORIES.find((c) => c.id === decision.categoryId)?.defaultMetric ?? "mention_rate";
}

/** The metrics each category of decision is usually about (07 §3.3): "relevant on this chart" and the decision page's tabs. */
const RELEVANT_BY_CATEGORY: Record<string, MetricId[]> = {
  crawler_access: ["crawler_requests", "crawler_urls_unique"],
  edge_permissions: ["crawler_requests", "crawler_blocked"],
  structured_data: ["citation_rate", "mention_rate", "crawler_requests"],
  new_content: ["crawler_requests", "citation_rate", "ai_referral_sessions"],
  content_update: ["citation_rate", "crawler_requests"],
  technical_seo: ["crawler_requests", "crawler_urls_unique"],
  internal_linking: ["crawler_requests", "citation_rate"],
  sitemap: ["crawler_requests", "crawler_urls_unique"],
  migration: ["crawler_requests", "citation_rate", "ai_referral_sessions"],
  off_site: ["mention_rate", "citation_rate"],
  other: [],
};

/** The metrics a decision is about: its evidence metric first, then its category's. */
export function relevantMetrics(decision: Pick<DecisionForEvidence, "categoryId" | "expectedMetricId">): MetricId[] {
  return [...new Set([evidenceMetric(decision), ...(RELEVANT_BY_CATEGORY[decision.categoryId] ?? [])])];
}

/** Metrics the decision page adds as tabs after the evidence metric: the ones with a before / after that reads plainly. */
const TABS: MetricId[] = ["crawler_requests", "crawler_blocked", "citation_rate", "mention_rate"];

/** The metrics the decision page assesses, at most three: the evidence metric first (it is the decision's label everywhere), then relevant ones it can assess. */
export function assessedMetrics(decision: Pick<DecisionForEvidence, "categoryId" | "expectedMetricId">): MetricId[] {
  const [first, ...rest] = relevantMetrics(decision);
  return [...new Set([first!, ...[...rest, "crawler_requests" as MetricId].filter((m) => TABS.includes(m))])].slice(0, 3);
}

const localDay = async (tx: Tx, at: Date, tz: string) =>
  (await tx.query<{ day: string }>("select ($1::timestamptz at time zone $2)::date::text as day", [at, tz])).rows[0]!.day;

const signed = (value: number, digits: number) => `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(digits)}`;

/** The decision's before / after on one metric (by default its evidence metric). */
export async function assess(
  tx: Tx,
  clientId: string,
  timezone: string,
  decision: DecisionForEvidence,
  today: string,
  now = new Date(),
  metric: MetricId = evidenceMetric(decision),
): Promise<Assessment> {
  const answers = !metric.startsWith("crawler_");
  const settle = answers ? 7 : 3;
  const L = 28;
  const d0 = await localDay(tx, decision.occurredAt, timezone);
  const d1 = decision.endedAt ? await localDay(tx, decision.endedAt, timezone) : d0;
  const before = { from: addDays(d0, -settle - L), to: addDays(d0, -settle - 1) };
  const after = { from: addDays(d1, settle + 1), to: addDays(d1, settle + L) };
  const base: Omit<Assessment, "before" | "after" | "observedChange" | "estimatedEffect" | "confounders" | "evidence" | "evidenceText"> = {
    decisionId: decision.id,
    metric,
    scope: { pages: decision.pageIds.length, platforms: decision.platforms },
    windows: { before, after, settleDays: settle },
    methodVersion: EVIDENCE_METHOD,
    computedAt: now.toISOString(),
  };
  const insufficient = (minimum: string, have: [string, string], b: Assessment["before"], a: Assessment["after"]): Assessment => ({
    ...base,
    before: b,
    after: a,
    observedChange: null,
    estimatedEffect: null,
    confounders: [],
    evidence: "insufficient_data",
    evidenceText: `There isn't enough data yet to assess this. We need at least ${minimum} of comparable data before and after; we have ${have[0]} before and ${have[1]} after.`,
  });

  // The visibility score's before/after needs the prompt-cluster bootstrap, and traffic needs GA4: later.
  if (!COUNT_METRICS.includes(metric) && !RATE_METRICS.includes(metric)) {
    return insufficient("28 days", ["no data", "no data"], { v: null, days: 0 }, { v: null, days: 0 });
  }

  // Only days that are over count; the post window may still be running.
  const lastDay = addDays(today, -1);
  const afterSoFar = { from: after.from, to: after.to < lastDay ? after.to : lastDay };
  const daily = await dailyValues(tx, clientId, decision, metric, before.from, after.to);
  const pick = (w: Window) => [...daily.entries()].filter(([day]) => day >= w.from && day <= w.to);
  const beforeDays = pick(before);
  const afterDays = afterSoFar.to >= afterSoFar.from ? pick(afterSoFar) : [];

  const confounders: Assessment["confounders"] = [];
  const overlapping = await tx.query<{ decision_id: string; title: string; occurred_at: Date }>(
    `select decision_id, title, occurred_at from core.decisions
      where client_id = $1 and site_id = $2 and decision_id <> $3 and status <> 'planned' and deleted_at is null
        and (occurred_at at time zone $6)::date <= $5::date
        and (coalesce(ended_at, occurred_at) at time zone $6)::date >= $4::date`,
    [clientId, decision.siteId, decision.id, before.from, after.to, timezone],
  );
  for (const row of overlapping.rows) confounders.push({ type: "concurrent_decision", ref: row.decision_id, note: row.title, at: row.occurred_at.toISOString() });

  if (RATE_METRICS.includes(metric)) {
    const sum = (days: typeof beforeDays) => days.reduce((s, [, v]) => ({ k: s.k + v.k, n: s.n + v.n }), { k: 0, n: 0 });
    const b = sum(beforeDays);
    const a = sum(afterDays);
    const side = (s: { k: number; n: number }, days: number) => ({ v: s.n ? s.k / s.n : null, n: s.n, days });
    if (b.n < 30 || a.n < 30) return insufficient("30 runs", [`${b.n} runs`, `${a.n} runs`], side(b, beforeDays.length), side(a, afterDays.length));
    const interval = newcombe(b.k, b.n, a.k, a.n);
    const pB = b.k / b.n;
    return label({
      ...base,
      before: side(b, beforeDays.length),
      after: side(a, afterDays.length),
      observedChange: { abs: interval.diff, pct: pB ? interval.diff / pB : null },
      estimatedEffect: { abs: interval.diff, pct: pB ? interval.diff / pB : null, lo: interval.lo, hi: interval.hi, method: "newcombe" },
      confounders,
    }, interval.diff, (x) => `${signed(x * 100, 0)} pp`);
  }

  const values = (days: typeof beforeDays) => days.map(([, v]) => v.k);
  const b = values(beforeDays);
  const a = values(afterDays);
  const meanOf = (list: number[]) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
  const side = (list: number[]) => ({ v: meanOf(list), days: list.length });
  const enoughVolume = Math.max(meanOf(b) ?? 0, meanOf(a) ?? 0) >= 5;
  if (b.length < 14 || a.length < 14 || !enoughVolume) {
    return insufficient("14 days and 5 a day", [`${b.length} days`, `${a.length} days`], side(b), side(a));
  }
  const coverage = Math.min(b.length, a.length) / L;
  if (coverage < 0.9) {
    confounders.push({ type: "data_gap", ref: metric, note: `Data on ${b.length} of ${L} days before and ${a.length} after.`, at: `${before.from}T00:00:00Z` });
  }
  const mB = meanOf(b)!;
  const mA = meanOf(a)!;
  const boot = blockBootstrap(b, a, `${decision.id}|${metric}`);
  const relative = boot.ratio;
  return label({
    ...base,
    before: side(b),
    after: side(a),
    observedChange: { abs: mA - mB, pct: mB ? (mA - mB) / mB : null },
    estimatedEffect: relative
      ? { abs: mA - mB, pct: (mA - mB) / mB, lo: relative.lo, hi: relative.hi, method: "moving_block_bootstrap" }
      : { abs: mA - mB, pct: null, lo: boot.diff.lo, hi: boot.diff.hi, method: "moving_block_bootstrap" },
    confounders,
  }, relative ? (mA - mB) / mB : mA - mB, (x) => (relative ? `${signed(x * 100, 0)}%` : `${signed(x, 1)} a day`));
}

/** The label and its sentence (06 §8). headline: the change in the unit the sentence uses (pp for rates, % for counts). */
function label(a: Omit<Assessment, "evidence" | "evidenceText">, headline: number, format: (x: number) => string): Assessment {
  const effect = a.estimatedEffect!;
  const name = LABELS[a.metric];
  const change = format(headline);
  const range = `${format(effect.lo)} to ${format(effect.hi)}`;
  const method = `Method: ${effect.method === "newcombe" ? "difference in proportions, Newcombe interval" : "difference in daily means, moving-block bootstrap"}, windows ${a.windows.before.from}–${a.windows.before.to} vs ${a.windows.after.from}–${a.windows.after.to}.`;
  if (effect.lo <= 0 && effect.hi >= 0) {
    return { ...a, evidence: "no_detectable_change", evidenceText: `${name} moved ${change} after this decision, which is within its normal variation (${range}). ${method}` };
  }
  if (a.confounders.length) {
    const list = a.confounders.map((c) => c.note).join("; ");
    return {
      ...a,
      evidence: "change_confounded",
      evidenceText: `${name} changed ${change} after this decision, beyond normal variation, but ${a.confounders.length} other change(s) overlap the same period (${list}). We can't separate their effects. ${method}`,
    };
  }
  return {
    ...a,
    evidence: "correlated",
    evidenceText: `${name} changed ${change} (${range}) after this decision, beyond normal variation, and nothing else we know of changed at the same time. This is a correlation: it does not show the decision caused it. ${method}`,
  };
}

/**
 * Per local day: k (the count, or the rate's numerator) and n (runs, for
 * rates). Days without data are absent: for crawler metrics, the days the
 * crawler source isn't final for; for answer metrics, days nothing ran.
 */
export async function dailyValues(tx: Tx, clientId: string, d: DecisionForEvidence, metric: MetricId, from: string, to: string) {
  const out = new Map<string, { k: number; n: number }>();
  const platforms = d.platforms.length ? d.platforms : null;
  const pages = d.pageIds.length ? d.pageIds : null;
  if (metric.startsWith("crawler_")) {
    const value =
      metric === "crawler_urls_unique" ? "count(distinct r.page_id)" : metric === "crawler_blocked" ? "coalesce(sum(r.requests) filter (where r.blocked), 0)" : "coalesce(sum(r.requests), 0)";
    // Only days the site's crawler source (server logs, else Cloudflare) is final for; a day with no rows there is a true zero.
    const crawl = await crawlerSource(tx, { clientId, siteId: d.siteId });
    const { rows } = await tx.query<{ day: string; v: string }>(
      `select c.day::text as day, ${value}::float8 as v
         from rollup.source_coverage_day c
         left join rollup.crawl_page_day r
           on r.client_id = c.client_id and r.site_id = c.site_id and r.day = c.day and r.source = c.source and r.verification <> 'failed'
          and ($5::text[] is null or r.platform_id = any($5)) and ($6::bigint[] is null or r.page_id = any($6))
        where c.client_id = $1 and c.site_id = $2 and c.source = $7 and c.state = 'final' and c.day between $3 and $4
        group by c.day`,
      [clientId, d.siteId, from, to, platforms, pages, crawl],
    );
    for (const r of rows) out.set(r.day, { k: Number(r.v), n: 0 });
    return out;
  }
  const prompts = d.promptIds?.length ? d.promptIds : null;
  const { rows } = await tx.query<{ day: string; runs: string; mentioned: string; cited: string; citations: string }>(
    `select day::text as day, sum(runs) as runs, sum(mentioned) as mentioned, sum(cited) as cited, sum(own_citations) as citations
       from rollup.answer_day
      where client_id = $1 and site_id = $2 and day between $3 and $4 and ($5::text[] is null or platform_id = any($5))
        and ($6::uuid[] is null or prompt_id = any($6))
      group by day having sum(runs) > 0`,
    [clientId, d.siteId, from, to, platforms, prompts],
  );
  for (const r of rows) {
    const k = metric === "mention_rate" ? r.mentioned : metric === "citation_rate" ? r.cited : metric === "citations" ? r.citations : r.runs;
    out.set(r.day, { k: Number(k), n: Number(r.runs) });
  }
  return out;
}
