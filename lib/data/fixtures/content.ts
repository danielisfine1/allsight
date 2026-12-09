// The Overview's rule-based blocks (05 §2.1 ②③⑥) and facet values. Dates
// are offsets from the site's today, like the series in generate.ts. The
// timeline (decisions, detected changes, events, gaps) is in decisions.ts.

import { addDays, diffDays, type IsoDate } from "@/lib/dates";
import { PLATFORMS } from "../catalog";
import type { Annotation, AttentionItem, ChangeItem, DecisionRow, FacetValue, Filter, FilterDimension, PageMove, PlatformId } from "../types";
import { type Ctx } from "./common";
import { decisionRow, decisionsOf, detectedOf, timelineOf } from "./decisions";
import { runQuery } from "./generate";
import { inSegment, pageTable } from "./pages";

export function decisionsFor(ctx: Ctx): DecisionRow[] {
  return decisionsOf(ctx)
    .filter((d) => d.status !== "planned")
    .map((d) => decisionRow(ctx, d));
}

export function annotationsFor(ctx: Ctx, from: IsoDate, to: IsoDate): Annotation[] {
  return timelineOf(ctx).filter((a) => a.at.slice(0, 10) <= to && (a.endAt ?? a.at).slice(0, 10) >= from);
}

export function attentionFor(ctx: Ctx): AttentionItem[] {
  switch (ctx.profile.site.id) {
    case "s_bakery":
      return [
        {
          id: "att_perplexity_blocked",
          severity: "critical",
          title: "PerplexityBot is blocked on all pages",
          evidence: `robots.txt line 14 disallows it, since ${formatShort(addDays(ctx.today, -78))}. Perplexity can still answer about you, but can't read your pages.`,
          provenance: "measured",
          actions: [
            { label: "Review robots.txt", section: `crawlers?platform=perplexity` },
            { label: "Which pages?", section: `pages?seg=blocked` },
          ],
        },
        errorsItem(ctx),
        {
          id: "att_ga4_expiry",
          severity: "serious",
          title: "GA4 access expires in 3 days",
          evidence: "After that, AI-referred visits stop updating until someone reconnects.",
          provenance: "measured",
          actions: [{ label: "Reconnect", section: `setup/sources` }],
        },
      ];
    case "s_florist":
      return [
        {
          id: "att_logs_stopped",
          severity: "critical",
          title: "The log feed stopped 3 days ago",
          evidence: "No new log lines since then (usually every 15 min). Crawler numbers for those days are missing, not zero.",
          provenance: "measured",
          actions: [{ label: "Check the connection", section: `setup/sources/cloudflare` }],
        },
      ];
    case "s_newclient":
      return [];
    default:
      return [];
  }
}

/** "9 pages return 404 to AI crawlers", counted from the last 7 days of page data. */
function errorsItem(ctx: Ctx): AttentionItem {
  const range = { from: addDays(ctx.today, -7), to: addDays(ctx.today, -1) };
  const errors = pageTable(ctx, range, null, []).metrics.filter((m) => inSegment(m, "errors", ctx, range));
  const requests = errors.reduce((s, m) => s + m.status["4xx"] + m.status["5xx"], 0);
  return {
    id: "att_404s",
    severity: "warning",
    title: `${errors.length} page${errors.length === 1 ? "" : "s"} return 404 to AI crawlers`,
    evidence: `${requests.toLocaleString("en-GB")} crawler requests in the last 7 days, mostly GPTBot on old /blog/ links.`,
    provenance: "measured",
    actions: [{ label: "See pages", section: `pages?seg=errors` }],
  };
}

function formatShort(date: IsoDate): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
}

/** Filters scope the rule-based blocks too: items about another platform or folder drop out. */
function keeps(filters: Filter[], platform?: PlatformId, path?: string): boolean {
  return filters.every((f) => {
    const value = f.dim === "platform" ? platform : f.dim === "folder" ? path : undefined;
    if (value === undefined) return true;
    const hit = f.values.some((v) => (f.dim === "folder" ? `${value}/`.startsWith(v) : value === v));
    return f.op === "in" ? hit : !hit;
  });
}

export function changesFor(ctx: Ctx, filters: Filter[]): ChangeItem[] {
  return changeList(ctx).filter((c) => keeps(filters, "chart" in c.target ? c.target.platform ?? c.platform : undefined));
}

function changeList(ctx: Ctx): ChangeItem[] {
  switch (ctx.profile.site.id) {
    case "s_bakery":
      return [
        {
          id: "chg_chatgpt_cakes",
          direction: "up",
          text: "ChatGPT names you more often for “best bakery for custom birthday cakes”: 4 → 7 of 10 runs",
          provenance: "sampled",
          significant: true,
          metric: "mention_rate",
          platform: "openai",
          target: { chart: "mention_rate" },
        },
        {
          id: "chg_claudebot",
          direction: "up",
          text: "ClaudeBot fetches 2.6× as many pages since it was allowed in robots.txt",
          provenance: "measured",
          metric: "crawler_requests",
          target: { chart: "crawler_requests", platform: "anthropic" },
        },
        {
          id: "chg_bytespider",
          direction: "down",
          text: "Bytespider requests fell 92 % after robots.txt disallowed it",
          provenance: "measured",
          metric: "crawler_requests",
          target: { chart: "crawler_requests", platform: "bytedance" },
        },
        decisionsLine(ctx),
      ];
    case "s_florist":
      return [
        {
          id: "chg_florist_perplexity",
          direction: "up",
          text: "Perplexity cites your pages more often: 2 → 4 of 10 runs on “wedding flowers london”",
          provenance: "sampled",
          significant: false,
          metric: "citation_rate",
          platform: "perplexity",
          target: { chart: "citation_rate" },
        },
      ];
    default:
      return [];
  }
}

function decisionsLine(ctx: Ctx): ChangeItem {
  const since = addDays(ctx.today, -28);
  const logged = decisionsOf(ctx).filter((d) => d.status !== "planned" && d.occurredAt.slice(0, 10) >= since).length;
  const review = detectedOf(ctx).filter((c) => c.status === "to_review").length;
  return {
    id: "chg_decisions",
    direction: "decision",
    text: `${logged} change${logged === 1 ? "" : "s"} logged${review ? ` · ${review} detected change${review === 1 ? "" : "s"} to review` : ""}`,
    target: { section: "decisions" },
  };
}

/** The pages whose crawler requests or AI-referred visits changed most vs the comparison period (⑥). */
export function moversFor(ctx: Ctx, filters: Filter[], range: { from: IsoDate; to: IsoDate }, compare: { from: IsoDate; to: IsoDate } | null): PageMove[] {
  const days = diffDays(range.from, range.to) + 1;
  const before = compare ?? { from: addDays(range.from, -days), to: addDays(range.from, -1) };
  const table = pageTable(ctx, range, before, filters);
  const scoped = table.metrics.filter((m) => keeps(filters, undefined, m.page.path));
  const crawl: PageMove[] = table.logs
    ? scoped
        .filter((m) => m.prev !== null && (m.requests >= 20 || (m.prev ?? 0) >= 20))
        .map((m): PageMove => ({
          pageId: m.page.id,
          path: m.page.path,
          metric: "crawler_requests",
          provenance: "measured",
          value: m.requests,
          delta: { abs: m.requests - (m.prev ?? 0), pct: m.prev ? (m.requests - m.prev) / m.prev : null },
          ...(m.page.status === 404 ? { note: { text: "404s to AI crawlers", severity: "warning" as const } } : {}),
        }))
    : [];
  const visits: PageMove[] = table.ga4
    ? scoped
        .filter((m) => m.visitsPrev !== null && m.visits + (m.visitsPrev ?? 0) >= 10)
        .map((m): PageMove => ({
          pageId: m.page.id,
          path: m.page.path,
          metric: "ai_referral_sessions",
          provenance: "reported",
          value: m.visits,
          delta: { abs: m.visits - (m.visitsPrev ?? 0), pct: m.visitsPrev ? (m.visits - m.visitsPrev) / m.visitsPrev : null },
        }))
    : [];
  const size = (m: PageMove) => Math.abs(m.delta.abs) * (m.delta.pct === null ? 1.5 : 1);
  const top = [...crawl.sort((a, b) => size(b) - size(a)).slice(0, 4), ...visits.sort((a, b) => size(b) - size(a)).slice(0, 1)];
  return top.filter((m, i) => top.findIndex((x) => x.pageId === m.pageId) === i).slice(0, 5);
}

/** Facet values with counts for one dimension (contract-for-backend §5): never offers a value that returns nothing. */
export function facetsFor(ctx: Ctx, dim: FilterDimension, from: IsoDate, to: IsoDate): FacetValue[] {
  if (dim === "platform") {
    const counts = new Map<PlatformId, number>();
    for (const metric of ["crawler_requests", "ai_referral_sessions", "mention_rate"] as const) {
      const res = runQuery(ctx, {
        scope: { siteIds: [ctx.profile.site.id] },
        metrics: [metric],
        breakdown: ["platform"],
        filters: [],
        range: { from, to, tz: "site" },
        compare: { mode: "none" },
        grain: "day",
      });
      for (const s of res.series) {
        if (!("platform" in s.key) || !s.key.platform) continue;
        const rows = s.total.n ?? s.total.v;
        counts.set(s.key.platform, (counts.get(s.key.platform) ?? 0) + rows);
      }
    }
    return [...counts]
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([value, count]) => ({ value, label: PLATFORMS[value].name, count }));
  }
  const table = dim === "folder" ? ctx.profile.folders : dim === "country" ? ctx.profile.countries : ctx.profile.devices;
  const scale = Object.values(ctx.profile.crawlers).reduce((sum, c) => sum + (c?.base ?? 0), 0) * 28;
  const labels: Record<string, string> = {
    es: "Spain", us: "United States", gb: "United Kingdom", fr: "France", de: "Germany", mx: "Mexico", it: "Italy",
    nl: "Netherlands", ie: "Ireland", ca: "Canada", desktop: "Desktop", mobile: "Mobile", tablet: "Tablet",
  };
  return Object.entries(table)
    .map(([value, share]) => ({ value, label: labels[value] ?? value, count: Math.round(share * scale) }))
    .filter((v) => v.count > 0)
    .sort((a, b) => b.count - a.count);
}
