// Per-page AI profiles (contract §6E): each platform's crawler requests for a
// range are allocated to pages (folder shares, then each page's pull), so
// pages roll up to the site's totals; citations are counted from the runs;
// AI-referred landings are GA4's total spread over landing pages.

import { addDays, diffDays, type IsoDate } from "@/lib/dates";
import { seeded, wilson } from "../stats";
import type {
  Delta,
  Filter,
  FolderRow,
  PageProfile,
  PageRow,
  PageSegment,
  PagesQuery,
  PlatformId,
  Point,
  Series,
  StatusClass,
} from "../types";
import { age, available, distribute, localInstant, type Ctx } from "./common";
import { CRAWLERS, CRAWLER_SPLIT, crawlerOf } from "./crawler-catalog";
import { crawlerParts, robotsGroups, robotsSince } from "./crawlers";
import { PLATFORM_ENGINES } from "./engines";
import { blockedDay, crawlerDay, filterEffect, runQuery } from "./generate";
import { promptsOf } from "./prompts";
import { accessForPath } from "./robots";
import { runsBetween, type RunRecord } from "./runs";
import { folderOf, sitePages, type SitePage } from "./sitepages";
import { store } from "./store";

type Range = { from: IsoDate; to: IsoDate };

export type PageMetrics = {
  page: SitePage;
  folder: string | null;
  requests: number;
  byPlatform: Partial<Record<PlatformId, number>>;
  prev: number | null;
  status: Record<StatusClass, number>;
  lastCrawledAt: string | null;
  blocked: string[];
  cited: number;
  retrieved: number;
  visits: number;
  visitsPrev: number | null;
};

export type PageTable = {
  metrics: PageMetrics[];
  /** Succeeded runs in the range: the denominator of "cited in k of n runs". */
  runs: number;
  logs: boolean;
  answers: boolean;
  ga4: boolean;
};

function platformFilter(filters: Filter[]): (p: PlatformId) => boolean {
  const f = filters.find((x) => x.dim === "platform");
  if (!f) return () => true;
  return (p) => (f.op === "in" ? f.values.includes(p) : !f.values.includes(p));
}

/** Country and device scale crawler counts; folder is a row filter here, not a scale. */
function scale(ctx: Ctx, filters: Filter[]): number {
  return filterEffect(ctx, "crawler_requests", filters.filter((f) => f.dim !== "folder")).factor;
}

function crawlerPlatforms(ctx: Ctx, filters: Filter[], crawler?: string): PlatformId[] {
  const keep = platformFilter(filters);
  const only = crawler ? crawlerOf(crawler)?.platform : undefined;
  return (Object.keys(ctx.profile.crawlers) as PlatformId[]).filter((p) => keep(p) && (!only || p === only));
}

/** Each platform's requests in a range (with a crawler: only its share). */
function totals(ctx: Ctx, range: Range, platforms: PlatformId[], factor: number, crawler?: string): Map<PlatformId, number> {
  const out = new Map<PlatformId, number>();
  for (const p of platforms) {
    let sum = 0;
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      if (!available(ctx, ctx.profile.sources.logs, d).ok) continue;
      sum += crawler ? (crawlerParts(ctx, p, d).get(crawler) ?? 0) : crawlerDay(ctx, p, d);
    }
    out.set(p, Math.round(sum * factor));
  }
  return out;
}

/** Splits each platform's requests over the pages crawled in the range. */
function allocate(ctx: Ctx, range: Range, platforms: PlatformId[], factor: number, crawler?: string): Map<string, Partial<Record<PlatformId, number>>> {
  const pages = sitePages(ctx.profile);
  const byPlatform = totals(ctx, range, platforms, factor, crawler);
  const total = [...byPlatform.values()].reduce((s, v) => s + v, 0);
  const out = new Map<string, Partial<Record<PlatformId, number>>>();
  if (!total) return out;
  const endAge = age(ctx, range.to);
  const days = diffDays(range.from, range.to) + 1;
  const rnd = seeded(`${ctx.profile.seed}|alloc|${range.from}`);
  const live = pages
    .filter((pg) => pg.firstSeenDaysAgo >= endAge)
    .map((pg) => {
      // A page first seen inside the range only had part of it.
      const lived = Math.min(1, (pg.firstSeenDaysAgo - endAge + 1) / days);
      return { pg, w: pg.crawl * lived * (0.7 + rnd() * 0.6) };
    })
    .sort((a, b) => b.w - a.w);
  // Distinct pages crawled: the same coverage model as crawler_urls_unique.
  const n = Math.min(live.length, Math.max(1, Math.round(live.length * (1 - Math.exp(-total / (live.length * 5))))));
  const crawled = live.slice(0, n);
  // Folder shares over the folders that were crawled; pages in no listed folder share the rest.
  const shares = ctx.profile.folders;
  const groupOf = (pg: SitePage) => {
    const f = folderOf(pg.path);
    return f && f in shares ? f : "";
  };
  const groups = new Map<string, typeof crawled>();
  for (const item of crawled) groups.set(groupOf(item.pg), [...(groups.get(groupOf(item.pg)) ?? []), item]);
  const listed = Object.values(shares).reduce((s, v) => s + v, 0);
  // Folders drift a little from period to period, so their changes differ from the site's.
  const drift = (g: string) => 0.88 + seeded(`${ctx.profile.seed}|folder|${g}|${range.from}`)() * 0.24;
  const weightOf = (g: string) => (g ? shares[g] : Math.max(0.02, 1 - listed)) * drift(g);
  for (const [p, t] of byPlatform) {
    const perGroup = distribute(t, [...groups.keys()].map(weightOf));
    [...groups.values()].forEach((items, gi) => {
      const jitter = seeded(`${ctx.profile.seed}|alloc|${p}|${range.from}`);
      const parts = distribute(perGroup[gi], items.map((it) => it.w * (0.6 + jitter() * 0.8)));
      items.forEach((it, i) => {
        if (!parts[i]) return;
        const row = out.get(it.pg.id) ?? {};
        row[p] = parts[i];
        out.set(it.pg.id, row);
      });
    });
  }
  // Every crawled page had at least one request.
  for (const it of crawled) if (!out.has(it.pg.id)) out.set(it.pg.id, { [platforms[0]]: 1 });
  return out;
}

const STATUS_SPLIT = [0.965, 0.03, 0.002, 0.003];

/** Each platform's share of requests refused at the origin in a range (Bytespider's most of all). */
function refusalRates(ctx: Ctx, range: Range, platforms: PlatformId[]): Map<PlatformId, number> {
  const out = new Map<PlatformId, number>();
  for (const p of platforms) {
    let req = 0;
    let blocked = 0;
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      req += crawlerDay(ctx, p, d);
      blocked += blockedDay(ctx, p, d);
    }
    out.set(p, req ? blocked / req : 0);
  }
  return out;
}

function statusOf(pg: SitePage, byPlatform: Partial<Record<PlatformId, number>>, refusals: Map<PlatformId, number>): Record<StatusClass, number> {
  const status: Record<StatusClass, number> = { "2xx": 0, "3xx": 0, "403": 0, "429": 0, "4xx": 0, "5xx": 0 };
  for (const [p, v] of Object.entries(byPlatform) as [PlatformId, number][]) {
    if (pg.status === 404) {
      status["4xx"] += v;
      continue;
    }
    const refused = Math.min(v, Math.round(v * (refusals.get(p) ?? 0)));
    status["403"] += refused;
    const [ok, redirect, limited, server] = distribute(v - refused, STATUS_SPLIT);
    status["2xx"] += ok;
    status["3xx"] += redirect;
    status["429"] += limited;
    status["5xx"] += server;
  }
  return status;
}

const blockedCache = new Map<string, Map<string, string[]>>();

/** Crawler ids robots.txt disallows on each path (the robots.txt in force today). */
function blockedOn(ctx: Ctx, path: string): string[] {
  const key = `${ctx.profile.site.id}|${ctx.profile.robots.lines.join("\n")}`;
  let cache = blockedCache.get(key);
  if (!cache) blockedCache.set(key, (cache = new Map()));
  let hit = cache.get(path);
  if (!hit) {
    const groups = robotsGroups(ctx);
    const since = robotsSince(ctx);
    const relevant = CRAWLERS.filter((c) => !c.tokenOnly && (c.platform in ctx.profile.crawlers || groups.some((g) => g.agents.includes(c.token.toLowerCase()))));
    hit = relevant.filter((c) => accessForPath(groups, c.token, path, since).state === "disallowed").map((c) => c.id);
    cache.set(path, hit);
  }
  return hit;
}

function lastCrawled(ctx: Ctx, range: Range, requests: number, id: string): string | null {
  if (!requests) return null;
  const rnd = seeded(`${ctx.profile.seed}|last|${id}|${range.to}`);
  // The last fetch is a fact about the page (crawl_recency): measured up to now unless the range ends in the past.
  const end = range.to >= addDays(ctx.today, -1) ? ctx.now.getTime() : localInstant(ctx, range.to, 23 * 60).getTime();
  const spanMinutes = (diffDays(range.from, range.to) + 1) * 1440;
  const gap = Math.max(3, (spanMinutes / (requests + 1)) * (0.2 + rnd() * 0.8));
  return new Date(end - gap * 60_000).toISOString();
}

function successRuns(ctx: Ctx, range: Range, filters: Filter[]): RunRecord[] {
  const keep = platformFilter(filters);
  const platforms = (Object.keys(PLATFORM_ENGINES) as PlatformId[]).filter(keep);
  return runsBetween(ctx, range.from, range.to, { platforms }).filter((r) => r.status === "succeeded");
}

function ga4Total(ctx: Ctx, range: Range, filters: Filter[], metric: "ai_referral_sessions" | "ai_conversions" = "ai_referral_sessions"): number | null {
  const res = runQuery(ctx, {
    scope: { siteIds: [ctx.profile.site.id] },
    metrics: [metric],
    breakdown: [],
    filters: filters.filter((f) => f.dim !== "folder"),
    range: { ...range, tz: "site" },
    compare: { mode: "none" },
    grain: "day",
  });
  return res.series[0]?.total.v ?? null;
}

function spreadVisits(ctx: Ctx, range: Range, total: number): Map<string, number> {
  const pages = sitePages(ctx.profile).filter((pg) => pg.landing > 0 && pg.firstSeenDaysAgo >= age(ctx, range.to));
  const rnd = seeded(`${ctx.profile.seed}|visits|${range.from}`);
  const parts = distribute(total, pages.map((pg) => pg.landing * (0.6 + rnd() * 0.8)));
  return new Map(pages.map((pg, i) => [pg.id, parts[i]]));
}

const tableCache = new Map<string, PageTable>();

/** Every page's metrics for a range, before segments, search and paging. */
export function pageTable(ctx: Ctx, range: Range, compare: Range | null, filters: Filter[], crawler?: string): PageTable {
  const key = JSON.stringify([ctx.profile.site.id, range, compare, filters, crawler, store.version, ctx.today, range.to >= ctx.today ? Math.floor(ctx.now.getTime() / 60_000) : 0]);
  const hit = tableCache.get(key);
  if (hit) return hit;
  const p = ctx.profile;
  const logs = !!p.sources.logs && !["not_connected", "awaiting_first_data"].includes(p.sources.logs.status);
  const answers = !!p.sources.prompt_runs && !["not_connected", "awaiting_first_data"].includes(p.sources.prompt_runs.status);
  const ga4 = !!p.sources.ga4 && p.sources.ga4.status !== "not_connected" && p.sources.ga4.status !== "awaiting_first_data";
  const factor = scale(ctx, filters);
  const platforms = crawlerPlatforms(ctx, filters, crawler);
  const now = logs ? allocate(ctx, range, platforms, factor, crawler) : new Map();
  const before = logs && compare ? allocate(ctx, compare, platforms, factor, crawler) : null;
  const runs = answers ? successRuns(ctx, range, filters) : [];
  const cited = new Map<string, number>();
  const retrieved = new Map<string, number>();
  for (const r of runs) {
    for (const path of r.citedPages) cited.set(path, (cited.get(path) ?? 0) + 1);
    for (const path of r.retrievedPages) retrieved.set(path, (retrieved.get(path) ?? 0) + 1);
  }
  const refusals = refusalRates(ctx, range, platforms);
  const visitsNow = ga4 ? spreadVisits(ctx, range, ga4Total(ctx, range, filters) ?? 0) : null;
  const visitsBefore = ga4 && compare ? spreadVisits(ctx, compare, ga4Total(ctx, compare, filters) ?? 0) : null;
  const sum = (row?: Partial<Record<PlatformId, number>>) => Object.values(row ?? {}).reduce((s, v) => s + (v ?? 0), 0);

  const metrics = sitePages(p)
    .filter((pg) => pg.firstSeenDaysAgo >= age(ctx, range.to))
    .map((pg): PageMetrics => {
      const byPlatform = now.get(pg.id) ?? {};
      const requests = sum(byPlatform);
      return {
        page: pg,
        folder: folderOf(pg.path),
        requests,
        byPlatform,
        prev: before ? (pg.firstSeenDaysAgo < age(ctx, compare!.to) ? 0 : sum(before.get(pg.id))) : null,
        status: statusOf(pg, byPlatform, refusals),
        lastCrawledAt: lastCrawled(ctx, range, requests, pg.id),
        blocked: blockedOn(ctx, pg.path),
        cited: cited.get(pg.path) ?? 0,
        retrieved: retrieved.get(pg.path) ?? 0,
        visits: visitsNow?.get(pg.id) ?? 0,
        visitsPrev: visitsBefore ? (visitsBefore.get(pg.id) ?? 0) : null,
      };
    });
  const table = { metrics, runs: runs.length, logs, answers, ga4 };
  if (tableCache.size > 200) tableCache.clear();
  tableCache.set(key, table);
  return table;
}

export function inSegment(m: PageMetrics, segment: PageSegment, ctx: Ctx, range: Range): boolean {
  const errors = m.status["4xx"] + m.status["5xx"];
  switch (segment) {
    case "all":
      return true;
    case "crawled_not_cited":
      return m.requests > 0 && m.cited === 0;
    case "cited":
      return m.cited > 0;
    case "blocked":
      return m.blocked.length > 0;
    case "errors":
      return m.requests > 0 && errors / m.requests >= 0.1;
    case "never_crawled":
      return m.requests === 0;
    case "new":
      return m.page.firstSeenDaysAgo <= age(ctx, range.from);
  }
}

function folderMatch(filters: Filter[], path: string): boolean {
  const f = filters.find((x) => x.dim === "folder");
  if (!f) return true;
  const hit = f.values.some((v) => `${path}/`.startsWith(v));
  return f.op === "in" ? hit : !hit;
}

function delta(now: number, before: number | null): Delta | undefined {
  if (before === null) return undefined;
  return { abs: now - before, pct: before ? (now - before) / before : null };
}

/** A page's daily requests: its share of each platform's days, split so they add up to its total. */
function dailyOf(ctx: Ctx, m: PageMetrics, range: Range, platformTotals: Map<PlatformId, number>, crawler?: string): Point[] {
  const dates: IsoDate[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) dates.push(d);
  const values = dates.map(() => 0);
  for (const [p, v] of Object.entries(m.byPlatform) as [PlatformId, number][]) {
    if (!platformTotals.get(p)) continue;
    const weights = dates.map((d) => {
      if (!available(ctx, ctx.profile.sources.logs, d).ok || age(ctx, d) > m.page.firstSeenDaysAgo) return 0;
      return crawler ? (crawlerParts(ctx, p, d).get(crawler) ?? 0) : crawlerDay(ctx, p, d);
    });
    distribute(v, weights).forEach((x, i) => (values[i] += x));
  }
  return dates
    .map((t, i) => ({ t, v: values[i], ok: available(ctx, ctx.profile.sources.logs, t) }))
    .filter((x) => x.ok.ok)
    .map((x) => ({ t: x.t, v: x.v, ...(x.ok.ok && x.ok.partial ? { partial: true } : {}) }));
}

export function toRow(ctx: Ctx, table: PageTable, m: PageMetrics, range: Range, platformTotals: Map<PlatformId, number>, decisions: number, crawler?: string): PageRow {
  return {
    pageId: m.page.id,
    path: m.page.path,
    title: m.page.title,
    kind: m.page.kind,
    firstSeenAt: addDays(ctx.today, -m.page.firstSeenDaysAgo),
    firstSeenVia: m.page.firstSeenVia,
    crawlerRequests: table.logs ? { v: m.requests, delta: delta(m.requests, m.prev), points: dailyOf(ctx, m, range, platformTotals, crawler) } : null,
    byPlatform: m.byPlatform,
    lastCrawledAt: m.lastCrawledAt,
    status: table.logs ? m.status : null,
    blockedCrawlers: m.blocked,
    cited: table.answers ? { k: m.cited, n: table.runs } : null,
    aiVisits: table.ga4 ? { v: m.visits, delta: delta(m.visits, m.visitsPrev) } : null,
    decisions,
  };
}

const SORTS: Record<PagesQuery["sort"]["by"], (m: PageMetrics, decisions: number) => number | string> = {
  path: (m) => m.page.path,
  crawler_requests: (m) => m.requests,
  last_crawled: (m) => (m.lastCrawledAt ? Date.parse(m.lastCrawledAt) : 0),
  status: (m) => (m.requests ? m.status["2xx"] / m.requests : 2),
  cited: (m) => m.cited,
  ai_visits: (m) => m.visits,
  decisions: (_m, d) => d,
};

export function queryPages(ctx: Ctx, q: PagesQuery, touches: (path: string) => number) {
  const table = pageTable(ctx, q.range, q.compare, q.filters, q.crawler);
  const platformTotals = totals(ctx, q.range, crawlerPlatforms(ctx, q.filters, q.crawler), scale(ctx, q.filters), q.crawler);
  const search = q.search?.trim().toLowerCase();
  const scoped = table.metrics.filter(
    (m) => folderMatch(q.filters, m.page.path) && (q.kind === "all" || m.page.kind === "document") && (!search || m.page.path.toLowerCase().includes(search)),
  );
  const segments = Object.fromEntries(
    (["all", "crawled_not_cited", "cited", "blocked", "errors", "never_crawled", "new"] as PageSegment[]).map((s) => [s, scoped.filter((m) => inSegment(m, s, ctx, q.range)).length]),
  ) as Record<PageSegment, number>;
  const inSeg = scoped.filter((m) => inSegment(m, q.segment, ctx, q.range));
  const key = SORTS[q.sort.by];
  const sorted = [...inSeg].sort((a, b) => {
    const x = key(a, touches(a.page.path));
    const y = key(b, touches(b.page.path));
    const c = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
    return (q.sort.dir === "asc" ? c : -c) || a.page.path.localeCompare(b.page.path);
  });
  const row = (m: PageMetrics) => toRow(ctx, table, m, q.range, platformTotals, touches(m.page.path), q.crawler);

  let folders: FolderRow[] = [];
  let rows: PageRow[];
  if (q.group === "folder") {
    const byFolder = new Map<string, PageMetrics[]>();
    const root: PageMetrics[] = [];
    for (const m of sorted) {
      if (m.folder) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m]);
      else root.push(m);
    }
    folders = [...byFolder].map(([folder, list]) => folderRow(ctx, table, folder, list, q, platformTotals, touches, row));
    const fkey = (f: FolderRow) => (q.sort.by === "path" ? f.folder : q.sort.by === "cited" ? (f.cited?.k ?? 0) : q.sort.by === "ai_visits" ? (f.aiVisits?.v ?? 0) : (f.crawlerRequests?.v ?? 0));
    folders.sort((a, b) => {
      const x = fkey(a);
      const y = fkey(b);
      const c = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
      return q.sort.dir === "asc" ? c : -c;
    });
    rows = root.slice(q.offset, q.offset + q.limit).map(row);
  } else {
    rows = sorted.slice(q.offset, q.offset + q.limit).map(row);
  }
  return { rows, folders, total: q.group === "folder" ? sorted.filter((m) => !m.folder).length : sorted.length, segments, table };
}

function folderRow(
  ctx: Ctx,
  table: PageTable,
  folder: string,
  list: PageMetrics[],
  q: PagesQuery,
  platformTotals: Map<PlatformId, number>,
  touches: (path: string) => number,
  row: (m: PageMetrics) => PageRow,
): FolderRow {
  const sum = (f: (m: PageMetrics) => number) => list.reduce((s, m) => s + f(m), 0);
  const requests = sum((m) => m.requests);
  const prev = list.every((m) => m.prev === null) ? null : sum((m) => m.prev ?? 0);
  const byPlatform: Partial<Record<PlatformId, number>> = {};
  const status: Record<StatusClass, number> = { "2xx": 0, "3xx": 0, "403": 0, "429": 0, "4xx": 0, "5xx": 0 };
  for (const m of list) {
    for (const [p, v] of Object.entries(m.byPlatform) as [PlatformId, number][]) byPlatform[p] = (byPlatform[p] ?? 0) + v;
    for (const k of Object.keys(status) as StatusClass[]) status[k] += m.status[k];
  }
  const points = new Map<IsoDate, Point>();
  for (const m of list.filter((x) => x.requests > 0)) {
    for (const pt of dailyOf(ctx, m, q.range, platformTotals, q.crawler)) {
      const cur = points.get(pt.t);
      points.set(pt.t, { ...pt, v: (cur?.v ?? 0) + pt.v });
    }
  }
  const last = list.map((m) => m.lastCrawledAt).filter((x): x is string => !!x).sort().at(-1) ?? null;
  const visits = sum((m) => m.visits);
  const visitsPrev = list.every((m) => m.visitsPrev === null) ? null : sum((m) => m.visitsPrev ?? 0);
  return {
    folder,
    pageCount: list.length,
    crawlerRequests: table.logs ? { v: requests, delta: delta(requests, prev), points: [...points.values()].sort((a, b) => a.t.localeCompare(b.t)) } : null,
    byPlatform,
    lastCrawledAt: last,
    status: table.logs ? status : null,
    blockedCrawlers: [...new Set(list.flatMap((m) => m.blocked))],
    // Citing runs can cite two pages in one folder: count runs once per page here, labelled as citations.
    cited: table.answers ? { k: sum((m) => m.cited), n: table.runs } : null,
    aiVisits: table.ga4 ? { v: visits, delta: delta(visits, visitsPrev) } : null,
    decisions: list.reduce((s, m) => Math.max(s, touches(m.page.path)), 0),
    top: list.slice(0, 5).map(row),
  };
}

/** The Page profile's blocks (contract-for-backend §6A.2), except decisions, which the caller adds. */
export function pageProfile(ctx: Ctx, pageId: string, range: Range, compare: Range | null, filters: Filter[]): Omit<PageProfile, "decisions" | "sources"> | null {
  const p = ctx.profile;
  const pg = sitePages(p).find((x) => x.id === pageId);
  if (!pg) return null;
  const table = pageTable(ctx, range, compare, filters);
  const m = table.metrics.find((x) => x.page.id === pageId);
  const platforms = crawlerPlatforms(ctx, filters);
  const platformTotals = totals(ctx, range, platforms, scale(ctx, filters));
  const groups = robotsGroups(ctx);
  const since = robotsSince(ctx);
  const rnd = seeded(`${p.seed}|profile|${pageId}`);

  const visible = CRAWLERS.filter((c) => c.platform in p.crawlers || groups.some((g) => g.agents.includes(c.token.toLowerCase())));
  const access = visible.map((crawler) => {
    const robots = accessForPath(groups, crawler.token, pg.path, since);
    const share = CRAWLER_SPLIT[crawler.platform]?.find((s) => s.crawler === crawler.id)?.share ?? 0;
    const refusedCount = m ? Math.round(m.status["403"] * (crawler.platform === "bytedance" ? share : 0)) : 0;
    return {
      crawler,
      robots,
      refused: refusedCount ? { status: 403, requests: refusedCount, since: robots.since ?? addDays(ctx.today, -13) } : null,
    };
  });

  // The page's busiest crawler fetched it last; the others some hours before, in proportion to how often they come.
  const lastFetch = visible
    .filter((c) => !c.tokenOnly)
    .map((crawler) => {
      const share = CRAWLER_SPLIT[crawler.platform]?.find((s) => s.crawler === crawler.id)?.share ?? 0;
      const requests = Math.round((m?.byPlatform[crawler.platform] ?? 0) * share);
      return { crawler, requests };
    })
    .sort((a, b) => b.requests - a.requests)
    .map(({ crawler, requests }, i) => {
      if (!requests || !m?.lastCrawledAt) return { crawler, at: null, status: null };
      const hoursBefore = i === 0 ? 0 : (2 + rnd() * 20) * Math.max(1, (m.requests / requests) ** 0.5);
      const status = pg.status ?? (crawler.platform === "bytedance" && rnd() < 0.6 ? 403 : rnd() < 0.08 ? 304 : 200);
      return { crawler, at: new Date(Date.parse(m.lastCrawledAt) - hoursBefore * 3_600_000).toISOString(), status };
    });

  let activity: Series[] = [];
  if (table.logs && m) {
    activity = (Object.entries(m.byPlatform) as [PlatformId, number][])
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([platform, v]) => {
        const points = dailyOf(ctx, { ...m, byPlatform: { [platform]: v } }, range, platformTotals);
        return {
          metric: "crawler_requests",
          key: { platform },
          source: "logs",
          provenance: "measured",
          qualifiers: [],
          unit: "count",
          definitionVersion: "crawler_requests@1",
          points,
          total: { v },
          unsupportedFilters: [],
          gaps: [],
        } satisfies Series;
      });
  }

  let citations: PageProfile["citations"] = null;
  if (table.answers) {
    const runs = successRuns(ctx, range, filters);
    const citing = runs.filter((r) => r.citedPages.includes(pg.path));
    const engines = [...new Set(runs.map((r) => r.engineId))];
    const prompts = promptsOf(ctx);
    const pairs = new Map<string, RunRecord[]>();
    for (const r of citing) pairs.set(`${r.promptId}|${r.engineId}`, [...(pairs.get(`${r.promptId}|${r.engineId}`) ?? []), r]);
    citations = {
      total: { k: citing.length, n: runs.length, ...wilson(citing.length, runs.length) },
      byEngine: engines.map((engineId) => ({ engineId, k: citing.filter((r) => r.engineId === engineId).length, n: runs.filter((r) => r.engineId === engineId).length })),
      prompts: [...pairs.values()]
        .map((list) => {
          const last = list.at(-1)!;
          return {
            promptId: last.promptId,
            text: prompts.find((x) => x.id === last.promptId)?.text ?? last.text,
            engineId: last.engineId,
            k: list.length,
            n: runs.filter((r) => r.promptId === last.promptId && r.engineId === last.engineId).length,
            lastCitedAt: last.completedAt ?? last.at,
            runId: last.id,
          };
        })
        .sort((a, b) => b.k - a.k),
      retrieved: runs.filter((r) => r.retrievedPages.includes(pg.path)).length,
    };
  }

  let visits: PageProfile["visits"] = null;
  if (table.ga4 && m) {
    const shares = runQuery(ctx, {
      scope: { siteIds: [p.site.id] },
      metrics: ["ai_referral_sessions"],
      breakdown: ["platform"],
      filters: filters.filter((f) => f.dim !== "folder"),
      range: { ...range, tz: "site" },
      compare: { mode: "none" },
      grain: "day",
    }).series;
    const parts = distribute(m.visits, shares.map((s) => s.total.v));
    const conversions = ga4Total(ctx, range, filters, "ai_conversions") ?? 0;
    const all = ga4Total(ctx, range, filters) ?? 0;
    visits = {
      v: m.visits,
      delta: delta(m.visits, m.visitsPrev),
      byPlatform: shares.map((s, i) => ({ platform: ("platform" in s.key ? s.key.platform : "openai") as PlatformId, v: parts[i] })).filter((x) => x.v > 0),
      keyEvents: all ? Math.round((conversions * m.visits) / all) : 0,
    };
  }

  return {
    page: {
      pageId: pg.id,
      path: pg.path,
      title: pg.title,
      kind: pg.kind,
      firstSeenAt: addDays(ctx.today, -pg.firstSeenDaysAgo),
      firstSeenVia: pg.firstSeenVia,
      url: `https://${p.site.primaryHost}${pg.path}`,
      host: p.site.primaryHost,
      variants: variantsOf(ctx, pg, m?.requests ?? 0),
    },
    access,
    lastFetch,
    activity,
    crawl: table.logs && m ? { requests: m.requests, delta: delta(m.requests, m.prev), status: m.status } : null,
    citations,
    visits,
  };
}

/** Raw URLs folded into the page by url_norm@1: tracking parameters, www, a trailing slash. */
function variantsOf(ctx: Ctx, pg: SitePage, requests: number): PageProfile["page"]["variants"] {
  if (!requests || pg.kind !== "document") return [];
  const host = ctx.profile.site.primaryHost;
  const raw = [
    `https://${host}${pg.path}`,
    `https://www.${host}${pg.path}`,
    ...(pg.path !== "/" ? [`https://${host}${pg.path}/`] : []),
    `https://${host}${pg.path}?utm_source=chatgpt.com`,
  ];
  const parts = distribute(requests, [0.82, 0.09, 0.05, 0.04].slice(0, raw.length));
  return raw
    .map((url, i) => ({ url, requests: parts[i], lastSeenAt: new Date(ctx.now.getTime() - (i + 1) * 5_400_000).toISOString() }))
    .filter((v) => v.requests > 0);
}

export function pageByIdOrPath(ctx: Ctx, idOrPath: string): SitePage | undefined {
  return sitePages(ctx.profile).find((pg) => pg.id === idOrPath || pg.path === idOrPath);
}
