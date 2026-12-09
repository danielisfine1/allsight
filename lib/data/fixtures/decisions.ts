// Decisions, detected changes and everything else on the time axis (07 §1),
// plus the before / after assessment of a decision (contract §8): windows,
// observed change, normal variation, confounders, and the evidence sentence
// in the ladder's exact words. The fixture stands in for the backend here,
// so it writes evidenceText; the UI renders it as is.

import { addDays, diffDays, type IsoDate } from "@/lib/dates";
import { formatChange, formatDate } from "@/lib/format";
import { DECISION_CATEGORIES, GAP_REASONS, PLATFORMS } from "../catalog";
import { wilson } from "../stats";
import type {
  Annotation,
  Confounder,
  Decision,
  DecisionCategory,
  DecisionInput,
  DecisionRow,
  DetectedChange,
  EvidenceCode,
  ImpactAssessment,
  MetricId,
  PlatformId,
  Point,
  Series,
  SourceId,
} from "../types";
import { at, available, localDate, type Ctx } from "./common";
import { PLATFORM_ENGINES } from "./engines";
import { crawlerDay, referralDay } from "./generate";
import { promptsOf } from "./prompts";
import { runsOn } from "./runs";
import { folderOf, sitePages } from "./sitepages";
import { changed, newId, store } from "./store";

type Seed = Omit<Decision, "occurredAt" | "createdAt" | "history" | "source" | "createdBy"> & {
  days: number;
  time: string;
  relevant?: MetricId[];
  source?: Decision["source"];
};

const OWNER = "Sam Ortiz";

const SEEDS: Record<string, Seed[]> = {
  s_bakery: [
    {
      id: "d_41c2",
      days: 60,
      time: "09:00",
      title: "Published llms.txt",
      category: "sitemap",
      status: "done",
      affects: { urls: ["/llms.txt"], prompts: [], platforms: [] },
      description: "Added /llms.txt listing the menu, ordering and wholesale pages with a one-line summary each.",
      expected: { metric: "crawler_requests", direction: "up", horizonDays: 28 },
      relevant: ["crawler_requests"],
    },
    {
      id: "d_7a10",
      days: 25,
      time: "10:30",
      title: "Added FAQ schema to /order",
      category: "structured_data",
      status: "done",
      affects: { urls: ["/order"], prompts: [], platforms: [] },
      description: "FAQPage markup with eight questions: pickup times, delivery areas, allergens, custom-cake notice.",
      expected: { metric: "citation_rate", direction: "up", horizonDays: 28 },
      notes: "Ticket WEB-212. Tested with Google's Rich Results Test before release.",
      relevant: ["citation_rate", "mention_rate"],
    },
    {
      id: "d_8b3e",
      days: 17,
      time: "09:14",
      title: "Allowed ClaudeBot in robots.txt",
      category: "crawler_access",
      status: "done",
      affects: { urls: [], prompts: [], platforms: ["anthropic"] },
      description: "Moved ClaudeBot and Claude-SearchBot into the allowed group (robots.txt lines 8–9).",
      expected: { metric: "crawler_requests", direction: "up", horizonDays: 14 },
      relevant: ["crawler_requests", "crawler_urls_unique"],
    },
    {
      id: "d_9c55",
      days: 5,
      time: "11:00",
      title: "Published the sourdough starter guide",
      category: "new_content",
      status: "done",
      affects: { urls: ["/blog/sourdough-starter-guide"], prompts: ["p_starter"], platforms: [] },
      description: "A long-form guide with photos for each day of the starter.",
      expected: { metric: "citation_rate", direction: "up", horizonDays: 28 },
      relevant: ["crawler_requests", "citation_rate", "ai_referral_sessions"],
    },
    {
      id: "d_9c61",
      days: 5,
      time: "16:20",
      title: "Updated the wholesale price list",
      category: "content_update",
      status: "done",
      affects: { urls: ["/wholesale/price-list"], prompts: [], platforms: [] },
      relevant: [],
    },
    {
      id: "d_a201",
      days: -7,
      time: "10:00",
      title: "Allow PerplexityBot in robots.txt",
      category: "crawler_access",
      status: "planned",
      affects: { urls: [], prompts: [], platforms: ["perplexity"] },
      description: "Remove the PerplexityBot block (line 14) once the client has signed off on Perplexity's terms.",
      expected: { metric: "crawler_requests", direction: "up", horizonDays: 28 },
      relevant: ["crawler_requests", "citation_rate"],
    },
  ],
  s_florist: [
    {
      id: "d_f201",
      days: 12,
      time: "15:00",
      title: "Rewrote the wedding bouquets page",
      category: "content_update",
      status: "done",
      affects: { urls: ["/weddings"], prompts: ["f_wedding"], platforms: [] },
      expected: { metric: "citation_rate", direction: "up", horizonDays: 28 },
      relevant: ["citation_rate", "mention_rate"],
    },
  ],
  s_lawfirm: [
    {
      id: "d_l118",
      days: 40,
      time: "12:00",
      title: "Added attorney profiles with Person schema",
      category: "structured_data",
      status: "done",
      affects: { urls: ["/team/"], prompts: [], platforms: [] },
      expected: { metric: "mention_rate", direction: "up", horizonDays: 28 },
      relevant: ["mention_rate", "citation_rate"],
    },
  ],
  s_newclient: [],
  s_northwind: [
    {
      id: "d_n310",
      days: 20,
      time: "10:00",
      title: "Added Perplexity to the tested engines",
      category: "other",
      status: "done",
      affects: { urls: [], prompts: [], platforms: ["perplexity"] },
      relevant: ["mention_rate", "citation_rate"],
    },
  ],
};

export function decisionsOf(ctx: Ctx): Decision[] {
  const id = ctx.profile.site.id;
  let list = store.decisions.get(id);
  if (!list) {
    list = (SEEDS[id] ?? []).map(({ days, time, relevant, source, ...seed }) => {
      void relevant;
      const occurredAt = at(ctx, days, time);
      return { ...seed, occurredAt, source: source ?? "user", createdBy: OWNER, createdAt: occurredAt, history: [{ at: occurredAt, by: OWNER, what: "Logged" }] };
    });
    store.decisions.set(id, list);
  }
  return [...list].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

export function detectedOf(ctx: Ctx): DetectedChange[] {
  const id = ctx.profile.site.id;
  let list = store.detected.get(id);
  if (!list) {
    list =
      id === "s_bakery"
        ? [
            {
              id: "ac_robots_0929",
              kind: "robots_txt",
              at: at(ctx, 13, "03:12"),
              title: "robots.txt changed: Bytespider disallowed",
              diff: [
                { op: "+", line: 15, text: "" },
                { op: "+", line: 16, text: "User-agent: Bytespider" },
                { op: "+", line: 17, text: "Disallow: /" },
              ],
              affects: { urls: [], prompts: [], platforms: ["bytedance"] },
              suggested: { title: "Disallowed Bytespider in robots.txt", category: "crawler_access" },
              status: "to_review",
            },
          ]
        : [];
    store.detected.set(id, list);
  }
  return list;
}

const RELEVANT_BY_CATEGORY: Record<DecisionCategory, MetricId[]> = {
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

/** The metrics a decision is about: drives "relevant on this chart" (07 §3.3) and the assessment tabs. */
export function relevantMetrics(d: Decision): MetricId[] {
  const seeded = Object.values(SEEDS)
    .flat()
    .find((s) => s.id === d.id)?.relevant;
  const base = seeded ?? RELEVANT_BY_CATEGORY[d.category];
  return d.expected && !base.includes(d.expected.metric) ? [d.expected.metric, ...base] : base;
}

const ASSESSED: MetricId[] = ["crawler_requests", "citation_rate", "mention_rate"];

/** The metrics to assess, the expected one first (07 §4.2). */
export function assessedMetrics(d: Decision): MetricId[] {
  const list = [d.expected?.metric, ...relevantMetrics(d), "crawler_requests" as MetricId].filter((m): m is MetricId => !!m && ASSESSED.includes(m));
  return [...new Set(list)].slice(0, 3);
}

// ---- the timeline ----

function externalEvents(ctx: Ctx): Annotation[] {
  return [
    {
      id: "x_google_core",
      type: "external",
      at: at(ctx, 33, "20:00"),
      endAt: at(ctx, 19, "20:00"),
      title: "Google core update (rollout)",
      affects: { urls: [], platforms: ["google"], prompts: [] },
      relevantMetrics: ["crawler_requests", "ai_referral_sessions"],
      source: "registry",
    },
    {
      id: "x_openai_search",
      type: "external",
      at: at(ctx, 11, "18:00"),
      title: "OpenAI updated its web search model",
      affects: { urls: [], platforms: ["openai"], prompts: [] },
      relevantMetrics: ["mention_rate", "citation_rate", "crawler_requests"],
      source: "registry",
    },
  ];
}

export function decisionAnnotation(ctx: Ctx, d: Decision, withImpact = true): Annotation {
  const evidence = d.status === "planned" || !withImpact ? null : primaryEvidence(ctx, d);
  return {
    id: d.id,
    type: "decision",
    at: d.occurredAt,
    endAt: d.endAt,
    title: d.title,
    category: d.category,
    status: d.status,
    affects: { urls: d.affects.urls.length ? d.affects.urls : ["All pages"], platforms: d.affects.platforms, prompts: d.affects.prompts },
    relevantMetrics: relevantMetrics(d),
    impact: evidence ? { evidence: evidence.evidence, metric: evidence.metric } : undefined,
    createdBy: d.createdBy,
    source: d.source === "integration_action" ? "user" : d.source === "auto_detected" ? "auto_detected" : "user",
  };
}

/** Everything that can sit on a time axis for this site, in time order. */
export function timelineOf(ctx: Ctx, options: { withImpact?: boolean } = {}): Annotation[] {
  const list: Annotation[] = decisionsOf(ctx)
    .filter((d) => d.status !== "planned")
    .map((d) => decisionAnnotation(ctx, d, options.withImpact !== false));
  for (const c of detectedOf(ctx)) {
    if (c.status === "logged") continue;
    list.push({
      id: c.id,
      type: "auto_change",
      at: c.at,
      title: c.title,
      category: c.suggested.category,
      status: c.status === "to_review" ? "to_review" : undefined,
      affects: { urls: c.affects.urls.length ? c.affects.urls : ["All pages"], platforms: c.affects.platforms, prompts: c.affects.prompts },
      relevantMetrics: ["crawler_requests", "crawler_blocked"],
      source: "auto_detected",
    });
  }
  list.push(...externalEvents(ctx));
  for (const p of promptsOf(ctx)) {
    for (const v of p.versions.slice(1)) {
      list.push({
        id: `pe_${p.id}_v${v.version}`,
        type: "prompt_edit",
        at: v.at,
        title: `Prompt edited: “${v.text}” (v${v.version})`,
        affects: { urls: [], platforms: [], prompts: [p.id] },
        relevantMetrics: ["mention_rate", "citation_rate"],
        createdBy: v.by,
        source: "user",
      });
    }
  }
  // Data gaps come from the sources, so the rail and the chart always agree.
  for (const [source, src] of Object.entries(ctx.profile.sources)) {
    for (const gap of src?.gaps ?? []) {
      list.push({
        id: `gap_${source}_${gap.from}`,
        type: "data_gap",
        at: `${addDays(ctx.today, -gap.from)}T00:00:00Z`,
        endAt: `${addDays(ctx.today, -gap.to)}T23:59:59Z`,
        title: `No data: ${GAP_REASONS[gap.reason].toLowerCase()}`,
        affects: { urls: [], platforms: [], prompts: [] },
        relevantMetrics:
          source === "ga4"
            ? ["ai_referral_sessions", "ai_referral_share", "ai_conversions"]
            : source === "logs"
              ? ["crawler_requests", "crawler_urls_unique", "crawler_blocked"]
              : ["mention_rate", "citation_rate", "visibility_score"],
        source: "system",
        gap: { source: source as SourceId, reason: gap.reason },
      });
    }
  }
  return list.sort((a, b) => a.at.localeCompare(b.at));
}

// ---- assessment ----

const MIN_DAYS = 14;
const MAX_DAYS = 28;
const SETTLING = 3;
const MIN_RUNS = 20;
/** Counts this small can't show a change either way. */
const MIN_COUNT = 30;

const NOUNS: Partial<Record<MetricId, string>> = {
  crawler_requests: "Crawler requests",
  crawler_urls_unique: "Pages crawled",
  citation_rate: "Citation rate",
  mention_rate: "Mention rate",
  ai_referral_sessions: "AI-referred visits",
};

const RATE: MetricId[] = ["citation_rate", "mention_rate"];

function sourceOf(metric: MetricId): "logs" | "prompt_runs" | "ga4" {
  return RATE.includes(metric) ? "prompt_runs" : metric === "ai_referral_sessions" ? "ga4" : "logs";
}

/** Specific pages a decision names (not "All pages"), as paths or folders. */
function namedUrls(d: Pick<Decision, "affects">): string[] {
  return d.affects.urls.filter((u) => u.startsWith("/"));
}

/** Share of the site's crawler (or landing) activity that the named pages and folders get. */
function urlShare(ctx: Ctx, urls: string[], kind: "crawl" | "landing"): number {
  if (!urls.length) return 1;
  const pages = sitePages(ctx.profile);
  const weightOf = (path: string) => pages.find((p) => p.path === path)?.[kind] ?? 0;
  const folders = ctx.profile.folders;
  let share = 0;
  for (const url of urls) {
    if (url.endsWith("/") && url.length > 1) {
      share += kind === "crawl" ? (folders[url] ?? 0.02) : pages.filter((p) => p.path.startsWith(url)).reduce((s, p) => s + p.landing, 0) / Math.max(1, pages.reduce((s, p) => s + p.landing, 0));
      continue;
    }
    const folder = folderOf(url);
    const inFolder = pages.filter((p) => folderOf(p.path) === folder);
    const total = inFolder.reduce((s, p) => s + p[kind], 0);
    const folderShare = kind === "crawl" ? (folder ? (folders[folder] ?? 0.02) : 0.04) : 1;
    share += total ? (weightOf(url) / total) * folderShare : 0;
  }
  return Math.min(1, share);
}

type Day = { t: IsoDate; ok: boolean; partial: boolean; v: number; k?: number; n?: number };

function daily(ctx: Ctx, d: Decision, metric: MetricId, from: IsoDate, to: IsoDate): Day[] {
  const src = sourceOf(metric);
  const platforms = (d.affects.platforms.length ? d.affects.platforms : null) as PlatformId[] | null;
  const urls = namedUrls(d);
  const days: Day[] = [];
  for (let t = from; t <= to; t = addDays(t, 1)) {
    const av = available(ctx, ctx.profile.sources[src], t);
    if (!av.ok) {
      days.push({ t, ok: false, partial: false, v: 0 });
      continue;
    }
    if (src === "logs") {
      const share = urlShare(ctx, urls, "crawl");
      const list = (platforms ?? (Object.keys(ctx.profile.crawlers) as PlatformId[])).filter((p) => p in ctx.profile.crawlers);
      days.push({ t, ok: true, partial: av.partial, v: list.reduce((s, p) => s + crawlerDay(ctx, p, t), 0) * share });
    } else if (src === "ga4") {
      const share = urlShare(ctx, urls, "landing");
      const list = (platforms ?? (Object.keys(ctx.profile.referrals) as PlatformId[])).filter((p) => p in ctx.profile.referrals);
      days.push({ t, ok: true, partial: av.partial, v: list.reduce((s, p) => s + (referralDay(ctx, p, t)?.sessions ?? 0), 0) * share });
    } else {
      const list = (platforms ?? (Object.keys(PLATFORM_ENGINES) as PlatformId[])).filter((p) => p in ctx.profile.answers);
      let runs = list.flatMap((p) => runsOn(ctx, p, t)).filter((r) => r.status === "succeeded");
      if (d.affects.prompts.length && !urls.length) runs = runs.filter((r) => d.affects.prompts.includes(r.promptId));
      const k =
        metric === "mention_rate"
          ? runs.filter((r) => r.mentioned).length
          : urls.length
            ? runs.filter((r) => r.citedPages.some((p) => urls.some((u) => p === u || (u.endsWith("/") && p.startsWith(u))))).length
            : runs.filter((r) => r.cited).length;
      days.push({ t, ok: true, partial: av.partial, v: runs.length ? k / runs.length : 0, k, n: runs.length });
    }
  }
  return days;
}

function scopeLabel(d: Decision, metric: MetricId): string {
  const urls = namedUrls(d);
  if (urls.length && metric !== "mention_rate") return urls.join(", ");
  if (d.affects.platforms.length) return d.affects.platforms.map((p) => PLATFORMS[p].name).join(", ");
  if (d.affects.prompts.length && RATE.includes(metric)) return `${d.affects.prompts.length} prompt${d.affects.prompts.length === 1 ? "" : "s"}`;
  return RATE.includes(metric) ? "All prompts" : "All pages";
}

function intersects(a: Annotation, d: Decision): boolean {
  const pa = a.affects.platforms;
  const pd = d.affects.platforms;
  if (pa.length && pd.length && !pa.some((p) => pd.includes(p))) return false;
  const ua = a.affects.urls.filter((u) => u.startsWith("/"));
  const ud = namedUrls(d);
  if (ua.length && ud.length && !ua.some((u) => ud.some((v) => u === v || u.startsWith(v) || v.startsWith(u)))) return false;
  if (a.type === "prompt_edit" && d.affects.prompts.length && !a.affects.prompts.some((p) => d.affects.prompts.includes(p))) return false;
  return true;
}

const CONFOUNDER_TYPE: Record<Annotation["type"], Confounder["type"]> = {
  decision: "concurrent_decision",
  auto_change: "concurrent_decision",
  external: "external_event",
  data_gap: "data_gap",
  prompt_edit: "prompt_edit",
};

function confoundersOf(ctx: Ctx, d: Decision, metric: MetricId, from: IsoDate, to: IsoDate): Confounder[] {
  return timelineOf(ctx, { withImpact: false })
    .filter((a) => a.id !== d.id && a.id !== d.detectedChangeId)
    .filter((a) => {
      const start = localDate(ctx, a.at);
      const end = a.endAt ? localDate(ctx, a.endAt) : start;
      return end >= from && start <= to;
    })
    .filter((a) => (a.relevantMetrics.length === 0 || a.relevantMetrics.includes(metric)) && intersects(a, d))
    .filter((a) => a.type !== "data_gap" || a.gap?.source === sourceOf(metric))
    .map((a) => ({ type: CONFOUNDER_TYPE[a.type], title: a.title, at: a.at, ref: a.id }));
}

function signed(value: number, rate: boolean): string {
  return rate ? formatChange(value, "pp") : formatChange(value, "pct");
}

/** One metric's before / after for a decision (06-impact-analysis, impact@1). */
export function assess(ctx: Ctx, d: Decision, metric: MetricId): ImpactAssessment {
  const rate = RATE.includes(metric);
  const day = localDate(ctx, d.occurredAt);
  const yesterday = addDays(ctx.today, -1);
  const settlingFrom = day;
  const settlingTo = addDays(day, SETTLING - 1);
  const afterFrom = addDays(day, SETTLING);
  const count = (list: Day[]) => list.filter((x) => x.ok).length;
  const lookBefore = daily(ctx, d, metric, addDays(day, -MAX_DAYS), addDays(day, -1));
  const lookAfter = afterFrom <= yesterday ? daily(ctx, d, metric, afterFrom, addDays(afterFrom, MAX_DAYS - 1) < yesterday ? addDays(afterFrom, MAX_DAYS - 1) : yesterday) : [];
  const length = Math.min(MAX_DAYS, lookAfter.length, count(lookBefore));
  const beforeDays = lookBefore.slice(lookBefore.length - Math.max(length, 0));
  const afterDays = lookAfter.slice(0, Math.max(length, 0));
  const windows = {
    before: { from: addDays(day, -Math.max(length, MIN_DAYS)), to: addDays(day, -1) },
    after: { from: afterFrom, to: addDays(afterFrom, Math.max(length, MIN_DAYS) - 1) },
    settling: { from: settlingFrom, to: settlingTo },
  };
  const noun = NOUNS[metric] ?? metric;
  const scope = scopeLabel(d, metric);
  const subject = scope === "All pages" || scope === "All prompts" ? noun : `${noun} for ${scope}`;
  const confounders = confoundersOf(ctx, d, metric, windows.before.to, windows.after.to);
  const base = {
    decisionId: d.id,
    metric,
    provenance: rate ? ("sampled" as const) : sourceOf(metric) === "ga4" ? ("reported" as const) : ("measured" as const),
    scope,
    windows,
    confounders,
    methodVersion: "impact@1",
    computedAt: at(ctx, 0, "06:10"),
    method: `before/after (impact@1), windows ${Math.max(length, MIN_DAYS)} d vs ${Math.max(length, MIN_DAYS)} d, ${SETTLING} d settling excluded`,
    series: seriesFor(ctx, d, metric, windows.before.from, windows.after.to),
  };

  const sum = (list: Day[], f: (x: Day) => number) => list.filter((x) => x.ok).reduce((s, x) => s + f(x), 0);
  const k1 = sum(beforeDays, (x) => x.k ?? 0);
  const n1 = sum(beforeDays, (x) => x.n ?? 0);
  const k2 = sum(afterDays, (x) => x.k ?? 0);
  const n2 = sum(afterDays, (x) => x.n ?? 0);
  const tooFew = length < MIN_DAYS || (rate && (n1 < MIN_RUNS || n2 < MIN_RUNS));
  if (tooFew) {
    const afterHave = Math.max(0, diffDays(afterFrom, yesterday) + 1);
    return {
      ...base,
      before: null,
      after: null,
      observedChange: null,
      interval: null,
      evidence: "insufficient_data",
      evidenceText: `There isn't enough data yet to assess this. We need at least ${MIN_DAYS} days of comparable data before and after; we have ${count(lookBefore)} days before and ${afterHave} day${afterHave === 1 ? "" : "s"} after.`,
    };
  }

  let before: ImpactAssessment["before"];
  let after: ImpactAssessment["after"];
  let change: number;
  let lo: number;
  let hi: number;
  if (rate) {
    const p1 = k1 / n1;
    const p2 = k2 / n2;
    change = p2 - p1;
    const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
    lo = change - 1.96 * se;
    hi = change + 1.96 * se;
    before = { v: p1, k: k1, n: n1 };
    after = { v: p2, k: k2, n: n2 };
  } else {
    const xs = beforeDays.filter((x) => x.ok).map((x) => x.v);
    const ys = afterDays.filter((x) => x.ok).map((x) => x.v);
    const sumX = Math.round(xs.reduce((s, v) => s + v, 0));
    const sumY = Math.round(ys.reduce((s, v) => s + v, 0));
    if (sumX + sumY < MIN_COUNT) {
      const unit = metric === "ai_referral_sessions" ? "visits" : "requests";
      return {
        ...base,
        before: { v: sumX },
        after: { v: sumY },
        observedChange: null,
        interval: null,
        evidence: "insufficient_data",
        evidenceText: `There isn't enough data yet to assess this. We need at least ${MIN_COUNT} ${unit} of comparable data before and after; we have ${sumX} before and ${sumY} after.`,
      };
    }
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    const sd = (a: number[]) => Math.sqrt(a.reduce((s, v) => s + (v - mean(a)) ** 2, 0) / Math.max(1, a.length - 1));
    const m1 = mean(xs);
    const m2 = mean(ys);
    change = m1 ? (m2 - m1) / m1 : 0;
    const se = Math.sqrt(sd(xs) ** 2 / xs.length + sd(ys) ** 2 / ys.length) / (m1 || 1);
    // A count can't fall by more than all of it.
    lo = Math.max(-1, change - 1.96 * se);
    hi = change + 1.96 * se;
    before = { v: sumX };
    after = { v: sumY };
  }
  const significant = lo > 0 || hi < 0;
  const relevantConfounders = confounders;
  let evidence: EvidenceCode;
  let evidenceText: string;
  const fmt = (v: number) => signed(v, rate);
  if (!significant) {
    evidence = "no_detectable_change";
    evidenceText = `${subject} moved ${fmt(change)} after this decision, which is within its normal variation (${fmt(lo)} to ${fmt(hi)}).`;
  } else if (relevantConfounders.length) {
    evidence = "change_confounded";
    const list = relevantConfounders.map((c) => `${c.title}, ${formatDate(localDate(ctx, c.at))}`).join("; ");
    evidenceText = `${subject} changed ${fmt(change)} after this decision, beyond normal variation, but ${relevantConfounders.length} other change${relevantConfounders.length === 1 ? "" : "s"} overlap the same period (${list}). We can't separate their effects.`;
  } else {
    evidence = "correlated";
    evidenceText = `${subject} changed ${fmt(change)} (${fmt(lo)} to ${fmt(hi)}) after this decision, beyond normal variation, and nothing else we know of changed at the same time. This is a correlation: it does not show the decision caused it.`;
  }
  return {
    ...base,
    before,
    after,
    observedChange: rate ? { abs: change, pct: before.v ? change / before.v : null } : { abs: after.v - before.v, pct: change },
    interval: { lo, hi },
    evidence,
    evidenceText,
  };
}

/** The metric's daily series across both windows, in the contract's envelope. */
function seriesFor(ctx: Ctx, d: Decision, metric: MetricId, from: IsoDate, to: IsoDate): Series | null {
  const to2 = to < ctx.today ? to : addDays(ctx.today, -1);
  if (from > to2) return null;
  const rate = RATE.includes(metric);
  const days = daily(ctx, d, metric, from, to2);
  const points: Point[] = days
    .filter((x) => x.ok && (!rate || (x.n ?? 0) > 0))
    .map((x) => (rate ? { t: x.t, v: x.v, k: x.k, n: x.n, ...wilson(x.k ?? 0, x.n ?? 0) } : { t: x.t, v: Math.round(x.v) }));
  if (!points.length) return null;
  const gaps = days.filter((x) => !x.ok).map((x) => ({ from: x.t, to: x.t, reason: "before_history" as const }));
  const total = rate
    ? (() => {
        const k = days.reduce((s, x) => s + (x.k ?? 0), 0);
        const n = days.reduce((s, x) => s + (x.n ?? 0), 0);
        return { v: n ? k / n : 0, k, n, ...wilson(k, n), method: "wilson" };
      })()
    : { v: points.reduce((s, p) => s + p.v, 0) };
  return {
    metric,
    key: {},
    source: sourceOf(metric),
    provenance: rate ? "sampled" : sourceOf(metric) === "ga4" ? "reported" : "measured",
    qualifiers: [],
    unit: rate ? "ratio" : "count",
    definitionVersion: `${metric}@1`,
    points,
    total,
    unsupportedFilters: [],
    gaps: mergeGaps(gaps),
  };
}

function mergeGaps(gaps: { from: IsoDate; to: IsoDate; reason: "before_history" }[]) {
  const out: typeof gaps = [];
  for (const g of gaps) {
    const last = out.at(-1);
    if (last && addDays(last.to, 1) === g.from) last.to = g.to;
    else out.push({ ...g });
  }
  return out;
}

/** One page's crawler requests in a decision's windows, by the same method as its assessment (the affected-pages dumbbell). */
export function windowTotals(ctx: Ctx, d: Decision, path: string, windows: ImpactAssessment["windows"]): { before: number; after: number } {
  const scoped: Decision = { ...d, affects: { ...d.affects, urls: [path] } };
  const sum = (w: { from: IsoDate; to: IsoDate }) => Math.round(daily(ctx, scoped, "crawler_requests", w.from, w.to).filter((x) => x.ok).reduce((s, x) => s + x.v, 0));
  return { before: sum(windows.before), after: sum(windows.after) };
}

const memo = new Map<string, ImpactAssessment>();

export function assessCached(ctx: Ctx, d: Decision, metric: MetricId): ImpactAssessment {
  const key = `${ctx.profile.site.id}|${d.id}|${metric}|${ctx.today}|${store.version}|${d.occurredAt}`;
  let hit = memo.get(key);
  if (!hit) {
    hit = assess(ctx, d, metric);
    if (memo.size > 2_000) memo.clear();
    memo.set(key, hit);
  }
  return hit;
}

export function primaryEvidence(ctx: Ctx, d: Decision): { evidence: EvidenceCode; metric: MetricId } | null {
  if (d.status === "planned" && d.occurredAt > ctx.now.toISOString()) return null;
  const metric = assessedMetrics(d)[0];
  if (!metric) return null;
  return { evidence: assessCached(ctx, d, metric).evidence, metric };
}

export function decisionRow(ctx: Ctx, d: Decision): DecisionRow {
  const ev = primaryEvidence(ctx, d);
  return {
    id: d.id,
    at: d.occurredAt,
    title: d.title,
    category: d.category,
    status: d.status,
    source: d.source,
    affects: [...d.affects.urls, ...d.affects.platforms.map((p) => PLATFORMS[p].name), ...d.affects.prompts.map((id) => promptsOf(ctx).find((p) => p.id === id)?.text ?? id)].slice(0, 6),
    evidence: ev?.evidence,
    evidenceMetric: ev?.metric,
  };
}

/** Decisions that name a page or its folder (site-wide ones aren't counted per page). */
export function touchesPath(decisions: Decision[], path: string): Decision[] {
  return decisions.filter((d) => namedUrls(d).some((u) => u === path || (u.endsWith("/") && (path.startsWith(u) || `${path}/` === u))));
}

export function isSiteWide(d: Decision): boolean {
  return !namedUrls(d).length && !d.affects.prompts.length;
}

// ---- changes ----

export function createDecision(ctx: Ctx, input: DecisionInput, by: string): Decision {
  const decision: Decision = {
    ...input,
    id: newId("d"),
    source: input.detectedChangeId ? "auto_detected" : "user",
    createdBy: by,
    createdAt: ctx.now.toISOString(),
    history: [{ at: ctx.now.toISOString(), by, what: input.detectedChangeId ? "Logged from a detected change" : "Logged" }],
  };
  decisionsOf(ctx);
  store.decisions.get(ctx.profile.site.id)!.push(decision);
  if (input.detectedChangeId) {
    const change = detectedOf(ctx).find((c) => c.id === input.detectedChangeId);
    if (change) change.status = "logged";
  }
  changed();
  return decision;
}

export function updateDecision(ctx: Ctx, id: string, input: DecisionInput, by: string): Decision | null {
  decisionsOf(ctx);
  const list = store.decisions.get(ctx.profile.site.id)!;
  const i = list.findIndex((d) => d.id === id);
  if (i < 0) return null;
  const what = describeEdit(list[i], input);
  list[i] = { ...list[i], ...input, history: [...list[i].history, { at: ctx.now.toISOString(), by, what }] };
  changed();
  return list[i];
}

function describeEdit(before: Decision, after: DecisionInput): string {
  const parts: string[] = [];
  if (before.title !== after.title) parts.push("title");
  if (before.occurredAt !== after.occurredAt) parts.push("date");
  if (before.category !== after.category) parts.push(`category to ${DECISION_CATEGORIES[after.category]}`);
  if (before.status !== after.status) parts.push(`status to ${after.status}`);
  if (JSON.stringify(before.affects) !== JSON.stringify(after.affects)) parts.push("scope");
  if (JSON.stringify(before.expected) !== JSON.stringify(after.expected)) parts.push("expected outcome");
  if ((before.description ?? "") !== (after.description ?? "") || (before.notes ?? "") !== (after.notes ?? "")) parts.push("notes");
  return parts.length ? `Changed ${parts.join(", ")}` : "Saved without changes";
}

export function deleteDecision(ctx: Ctx, id: string): Decision | null {
  decisionsOf(ctx);
  const list = store.decisions.get(ctx.profile.site.id)!;
  const i = list.findIndex((d) => d.id === id);
  if (i < 0) return null;
  const [removed] = list.splice(i, 1);
  if (removed.detectedChangeId) {
    const change = detectedOf(ctx).find((c) => c.id === removed.detectedChangeId);
    if (change) change.status = "to_review";
  }
  changed();
  return removed;
}

export function restoreDecision(ctx: Ctx, decision: Decision): void {
  decisionsOf(ctx);
  store.decisions.get(ctx.profile.site.id)!.push(decision);
  changed();
}

export function reviewDetected(ctx: Ctx, id: string, status: "dismissed" | "to_review"): DetectedChange | null {
  const change = detectedOf(ctx).find((c) => c.id === id);
  if (!change) return null;
  change.status = status;
  changed();
  return change;
}
