// The Pages explorer and the Page profile (W10, W11; contract-for-backend
// §6A): lib/data/pages.ts getPages, getPage and findPageId.
//
//   POST /internal/pages/query    { userId, ...PagesQuery } → PagesResult
//   POST /internal/pages/profile  { userId, siteId, pageId, range, compare, filters } → PageProfile
//   POST /internal/pages/find     { userId, siteId, url } → { pageId } (null when AllSight has no such page)
//
// A page is a row of core.pages: every URL any source or person has named.
// Its columns, each from one source, null when that source isn't connected
// (unknown, not zero):
//
//   crawler      rollup.crawl_page_day for the site's crawler source (server
//                logs once they hold a day, else Cloudflare), on the days it
//                covers, failed verifications left out; a crawler filter
//                counts that crawler only. The change is over the days both
//                periods have complete, day for day. Status classes and the
//                last crawled day as in crawl-rows.ts (the rollup keeps days).
//   cited        runs in the range that cite the page (rollup.citation_page_day)
//                out of every completed run (rollup.answer_day): k of n.
//   aiVisits     null: AI-referred visits per row come later (the Page profile has them, W5-D).
//   decisions    decisions logged on the page, not planned, not deleted.
//   robots.txt   the crawlers the robots.txt in force disallows on the page's
//                path (AllSight's daily fetch, readiness/access.ts); none
//                before it is first read, and sources[] says why.
//
// Segments: all; crawled_not_cited; cited; blocked (robots.txt disallows an
// AI crawler there, or one was refused there: 401, 402, 403 or 429);
// errors (one request in ten or more got a 4xx or 5xx); never_crawled (no
// AI crawler request in the range); new (first seen in the range). Segments
// that need the crawler source or the answers are empty until they report.
//
// A page belongs to a folder ("/blog/") when its path is under it, or is the
// folder's own index (/blog) and other pages are under it. Folder rows add
// their pages up.
//
// The Page profile's prompt list names the last run that cited the page for
// each prompt and engine, read from facts.citations (one page's citations,
// like the response inspector's one run); everything else is rollups.

import { assess, type DecisionForEvidence } from "../decisions/evidence.ts";
import { invalid, optionalText, RequestError, text, uuid, type Body, type Route } from "../http.ts";
import { siteRules } from "../pages.ts";
import { absolute } from "../routes/pages.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import { normalizeUrl, UrlNormError } from "../url-norm.ts";
import type {
  Crawler,
  Delta,
  DecisionCategory,
  DecisionRow,
  Filter,
  FolderRow,
  IsoDate,
  PageKind,
  PageProfile,
  PageRow,
  PageSegment,
  PageSort,
  PagesQuery,
  PagesResult,
  PageSummary,
  PlatformId,
  Point,
  StatusClass,
} from "./contract.ts";
import { alignedDays, emptyStatus, knownDays, platformClause, statusClassOf, uiCrawler } from "./crawl-rows.ts";
import { filtersOf, rangeOf, type Range } from "./crawlers.ts";
import { pageVisits } from "./traffic.ts";
import { trafficSource, trafficStatus } from "./traffic-sources.ts";
import { isUiPlatform } from "./platforms.ts";
import { folderClause, runQuery } from "./query.ts";
import { crawlerSource, crawlerStatus, siteInfo, sourceStatuses, type SiteInfo } from "./sources.ts";
import { CRAWLERS } from "../crawlers/registry.ts";
import { blockedAt, HEADLINE } from "../readiness/access.ts";
import { productToken } from "../sitefetch/robots.ts";
import { robotsView } from "../sitefetch/snapshots.ts";
import { wilson } from "./stats.ts";

const SEGMENTS: PageSegment[] = ["all", "crawled_not_cited", "cited", "blocked", "errors", "never_crawled", "new"];
const SORTS: PageSort[] = ["path", "crawler_requests", "last_crawled", "status", "cited", "ai_visits", "decisions"];
const ON = (status: string) => status !== "not_connected" && status !== "awaiting_first_data";
const SOURCE_IDS = new Set(["logs", "cloudflare", "cloudflare_config", "prompt_runs", "site_fetch", "ga4", "tag", "gsc", "bing", "decision", "user"]);

type PageDb = { page_id: string; host: string; path: string; url_key: string; kind: PageKind; first_seen_at: Date; first_seen_source: string; first_day: string };

function summaryOf(p: PageDb, site: SiteInfo): PageSummary {
  const via = p.first_seen_source === "gsc_genai_import" ? "gsc" : p.first_seen_source === "bing_ai_import" ? "bing" : p.first_seen_source;
  return {
    pageId: p.page_id,
    path: p.host === site.primaryHost ? p.path : `${p.host}${p.path}`,
    title: null,
    kind: p.kind,
    firstSeenAt: p.first_day,
    firstSeenVia: (SOURCE_IDS.has(via) ? via : "user") as PageSummary["firstSeenVia"],
  };
}

const PAGE_COLUMNS = `p.page_id::text as page_id, p.host, p.path, p.url_key, p.kind, p.first_seen_at, p.first_seen_source,
                      (p.first_seen_at at time zone $3)::date::text as first_day`;

// ---- the explorer -----------------------------------------------------------

type Metrics = {
  page: PageDb;
  folder: string | null;
  requests: number;
  byPlatform: Partial<Record<PlatformId, number>>;
  daily: Map<IsoDate, number>;
  /** Aligned-day sums for the change: null when there is nothing to compare. */
  now: number;
  then: number | null;
  status: Record<StatusClass, number>;
  lastDay: IsoDate | null;
  cited: number;
  decisions: number;
  /** Crawler ids robots.txt disallows on the page. */
  blocked: string[];
};

function parsePagesQuery(body: Body): PagesQuery {
  const siteId = uuid(body, "siteId");
  const segment = (body.segment ?? "all") as PageSegment;
  if (!SEGMENTS.includes(segment)) throw invalid(`segment is one of ${SEGMENTS.join(", ")}.`);
  const sort = (body.sort ?? { by: "crawler_requests", dir: "desc" }) as PagesQuery["sort"];
  if (!sort || !SORTS.includes(sort.by) || (sort.dir !== "asc" && sort.dir !== "desc")) throw invalid(`sort is { by: ${SORTS.join(" | ")}, dir: asc | desc }.`);
  const kind = body.kind ?? "documents";
  if (kind !== "documents" && kind !== "all") throw invalid('kind is "documents" or "all".');
  const group = body.group ?? "none";
  if (group !== "none" && group !== "folder") throw invalid('group is "none" or "folder".');
  const offset = body.offset ?? 0;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) throw invalid("offset is a whole number from 0.");
  const limit = body.limit ?? 50;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 200) throw invalid("limit is 1–200.");
  const crawler = body.crawler == null || body.crawler === "" ? undefined : text(body, "crawler", 100);
  // An id the registry doesn't know simply matches no request.
  if (crawler && !/^[a-z0-9_.-]+$/.test(crawler)) throw invalid('crawler is a crawler id, such as "openai.gptbot".');
  const search = optionalText(body, "search", 200);
  return {
    siteId,
    range: rangeOf(body.range, "range"),
    compare: body.compare == null ? null : rangeOf(body.compare, "compare"),
    filters: filtersOf(body),
    ...(crawler ? { crawler } : {}),
    segment,
    ...(search ? { search } : {}),
    kind,
    group,
    sort,
    offset,
    limit,
  };
}

/** The folder each page is in (see the header), for pages listed together. */
function foldersOf(paths: string[]): Map<string, string | null> {
  const under = new Set<string>();
  for (const path of paths) {
    const first = path.split("/")[1];
    if (first && !first.includes(".") && path.startsWith(`/${first}/`)) under.add(first);
  }
  return new Map(
    paths.map((path) => {
      const first = path.split("/")[1];
      return [path, first && under.has(first) && (path === `/${first}` || path.startsWith(`/${first}/`)) ? `/${first}/` : null];
    }),
  );
}

function inSegment(m: Metrics, segment: PageSegment, range: Range, crawlOn: boolean, citedOn: boolean): boolean {
  const errors = m.status["4xx"] + m.status["5xx"];
  switch (segment) {
    case "all":
      return true;
    case "crawled_not_cited":
      return crawlOn && m.requests > 0 && m.cited === 0;
    case "cited":
      return citedOn && m.cited > 0;
    case "blocked":
      return m.blocked.length > 0 || (crawlOn && m.status["403"] > 0);
    case "errors":
      return crawlOn && m.requests > 0 && errors / m.requests >= 0.1;
    case "never_crawled":
      return crawlOn && m.requests === 0;
    case "new":
      return m.page.first_day >= range.from && m.page.first_day <= range.to;
  }
}

const SORT_KEYS: Record<PageSort, (m: Metrics) => number | string> = {
  path: (m) => m.page.path,
  crawler_requests: (m) => m.requests,
  last_crawled: (m) => m.lastDay ?? "",
  status: (m) => (m.requests ? m.status["2xx"] / m.requests : 2),
  cited: (m) => m.cited,
  ai_visits: () => 0,
  decisions: (m) => m.decisions,
};

const deltaOf = (now: number, then: number | null): Delta | undefined => (then === null ? undefined : { abs: now - then, pct: then ? (now - then) / then : null });

export async function pagesResult(tx: Tx, site: SiteInfo, q: PagesQuery): Promise<PagesResult> {
  const statuses = await sourceStatuses(tx, site);
  const source = await crawlerSource(tx, site);
  const crawlStatus = crawlerStatus(statuses, source);
  const crawlOn = ON(crawlStatus.status);
  const citedOn = ON(statuses.prompt_runs.status);
  const sources = [crawlStatus, statuses.prompt_runs, statuses.ga4, statuses.site_fetch];

  const params: unknown[] = [site.clientId, site.siteId, site.timezone, q.range.to];
  let where = "p.client_id = $1 and p.site_id = $2 and (p.first_seen_at at time zone $3)::date <= $4";
  if (q.kind === "documents") where += " and p.kind = 'document'";
  if (q.search) {
    params.push(`%${q.search.replace(/[\\%_]/g, "\\$&")}%`);
    where += ` and p.path ilike $${params.length}`;
  }
  where += ` ${folderClause(q.filters, params)}`;
  const { rows: pages } = await tx.query<PageDb>(`select ${PAGE_COLUMNS} from core.pages p where ${where}`, params);

  const known = crawlOn ? await knownDays(tx, site, source, q.range.from, q.range.to) : new Map<IsoDate, boolean>();
  const days = [...known.keys()].sort();
  const crawlFilter = (into: unknown[]) => `${platformClause(q.filters, into)}${q.crawler ? ` and r.crawler_id = $${into.push(q.crawler)}` : ""}`;
  const crawlRows = async (dayList: IsoDate[]) => {
    const p: unknown[] = [site.clientId, site.siteId, source, dayList];
    return (
      await tx.query<{ page_id: string; day: string; platform_id: string; status_class: string; blocked: boolean; requests: number }>(
        `select r.page_id::text as page_id, r.day::text as day, r.platform_id, r.status_class, r.blocked, sum(r.requests)::float8 as requests
           from rollup.crawl_page_day r
          where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day = any($4::date[]) and r.verification <> 'failed' ${crawlFilter(p)}
          group by 1, 2, 3, 4, 5`,
        p,
      )
    ).rows;
  };
  const current = crawlOn && days.length ? await crawlRows(days) : [];
  let pairs: { now: IsoDate[]; then: IsoDate[] } | null = null;
  const before = new Map<string, number>();
  if (crawlOn && q.compare) {
    pairs = alignedDays(q.range, q.compare, known, await knownDays(tx, site, source, q.compare.from, q.compare.to));
    if (pairs.then.length) for (const r of await crawlRows(pairs.then)) before.set(r.page_id, (before.get(r.page_id) ?? 0) + r.requests);
  }

  const cited = new Map<string, number>();
  let runs = 0;
  if (citedOn) {
    const cp: unknown[] = [site.clientId, site.siteId, q.range.from, q.range.to];
    const platform = platformClause(q.filters, cp, "c.platform_id");
    const { rows } = await tx.query<{ page_id: string; runs: number }>(
      `select c.page_id::text as page_id, sum(c.runs)::int as runs from rollup.citation_page_day c
        where c.client_id = $1 and c.site_id = $2 and c.day between $3 and $4 ${platform} group by 1`,
      cp,
    );
    for (const r of rows) cited.set(r.page_id, r.runs);
    const ap: unknown[] = [site.clientId, site.siteId, q.range.from, q.range.to];
    const { rows: total } = await tx.query<{ runs: number }>(
      `select coalesce(sum(a.runs), 0)::int as runs from rollup.answer_day a
        where a.client_id = $1 and a.site_id = $2 and a.day between $3 and $4 ${platformClause(q.filters, ap, "a.platform_id")}`,
      ap,
    );
    runs = total[0]!.runs;
  }

  const { rows: decided } = await tx.query<{ page_id: string; n: number }>(
    `select dp.page_id::text as page_id, count(*)::int as n from core.decision_pages dp
       join core.decisions d on d.client_id = dp.client_id and d.decision_id = dp.decision_id
      where dp.client_id = $1 and dp.site_id = $2 and d.status <> 'planned' and d.deleted_at is null
      group by 1`,
    [site.clientId, site.siteId],
  );
  const decisions = new Map(decided.map((d) => [d.page_id, d.n]));

  const view = await robotsView(tx, site);
  const byPage = new Map<string, typeof current>();
  for (const r of current) byPage.set(r.page_id, [...(byPage.get(r.page_id) ?? []), r]);
  const folders = foldersOf(pages.map((p) => p.path));
  const metrics: Metrics[] = pages.map((page) => {
    const list = byPage.get(page.page_id) ?? [];
    const status = emptyStatus();
    const byPlatform: Partial<Record<PlatformId, number>> = {};
    const daily = new Map<IsoDate, number>();
    let lastDay: IsoDate | null = null;
    for (const r of list) {
      const k = statusClassOf(r.status_class, r.blocked);
      if (k) status[k] += r.requests;
      // Only platforms the UI can name (platforms.ts): You.com and DuckDuckGo
      // count in the page's requests but get no slice of the bar.
      if (isUiPlatform(r.platform_id)) byPlatform[r.platform_id] = (byPlatform[r.platform_id] ?? 0) + r.requests;
      daily.set(r.day, (daily.get(r.day) ?? 0) + r.requests);
      if (r.requests > 0 && (!lastDay || r.day > lastDay)) lastDay = r.day;
    }
    const requests = list.reduce((s, r) => s + r.requests, 0);
    return {
      page,
      folder: folders.get(page.path) ?? null,
      requests,
      byPlatform,
      daily,
      now: pairs ? pairs.now.reduce((s, d) => s + (daily.get(d) ?? 0), 0) : 0,
      then: pairs?.now.length ? (before.get(page.page_id) ?? 0) : null,
      status,
      lastDay,
      cited: cited.get(page.page_id) ?? 0,
      decisions: decisions.get(page.page_id) ?? 0,
      blocked: blockedAt(view, page.host, page.path),
    };
  });

  const segments = Object.fromEntries(SEGMENTS.map((s) => [s, metrics.filter((m) => inSegment(m, s, q.range, crawlOn, citedOn)).length])) as Record<PageSegment, number>;
  const key = SORT_KEYS[q.sort.by];
  const compareBy = (x: number | string, y: number | string) => (typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number));
  const sorted = metrics
    .filter((m) => inSegment(m, q.segment, q.range, crawlOn, citedOn))
    .sort((a, b) => (q.sort.dir === "asc" ? 1 : -1) * compareBy(key(a), key(b)) || a.page.path.localeCompare(b.page.path));

  const pointsOf = (daily: Map<IsoDate, number>): Point[] => days.map((t) => ({ t, v: daily.get(t) ?? 0, ...(known.get(t) ? { partial: true } : {}) }));
  const row = (m: Metrics): PageRow => ({
    ...summaryOf(m.page, site),
    crawlerRequests: crawlOn ? { v: m.requests, ...(deltaOf(m.now, m.then) ? { delta: deltaOf(m.now, m.then) } : {}), points: pointsOf(m.daily) } : null,
    byPlatform: m.byPlatform,
    lastCrawledAt: m.lastDay,
    status: crawlOn ? m.status : null,
    blockedCrawlers: m.blocked,
    cited: citedOn ? { k: m.cited, n: runs } : null,
    aiVisits: null,
    decisions: m.decisions,
  });

  if (q.group === "folder") {
    const grouped = new Map<string, Metrics[]>();
    const root: Metrics[] = [];
    for (const m of sorted) {
      if (m.folder) grouped.set(m.folder, [...(grouped.get(m.folder) ?? []), m]);
      else root.push(m);
    }
    const folderRows = [...grouped].map(([folder, list]): FolderRow => {
      const sum = (f: (m: Metrics) => number) => list.reduce((s, m) => s + f(m), 0);
      const daily = new Map<IsoDate, number>();
      const status = emptyStatus();
      const byPlatform: Partial<Record<PlatformId, number>> = {};
      for (const m of list) {
        for (const [d, v] of m.daily) daily.set(d, (daily.get(d) ?? 0) + v);
        for (const k of Object.keys(status) as StatusClass[]) status[k] += m.status[k];
        for (const [p, v] of Object.entries(m.byPlatform) as [PlatformId, number][]) byPlatform[p] = (byPlatform[p] ?? 0) + v;
      }
      const requests = sum((m) => m.requests);
      const then = list.every((m) => m.then === null) ? null : sum((m) => m.then ?? 0);
      const delta = deltaOf(sum((m) => m.now), then);
      return {
        folder,
        pageCount: list.length,
        crawlerRequests: crawlOn ? { v: requests, ...(delta ? { delta } : {}), points: pointsOf(daily) } : null,
        byPlatform,
        lastCrawledAt: list.map((m) => m.lastDay).filter((d): d is string => !!d).sort().at(-1) ?? null,
        status: crawlOn ? status : null,
        blockedCrawlers: blockedAt(view, site.primaryHost, folder),
        // A run that cites two pages of a folder counts for each.
        cited: citedOn ? { k: sum((m) => m.cited), n: runs } : null,
        aiVisits: null,
        decisions: list.reduce((s, m) => Math.max(s, m.decisions), 0),
        top: list.slice(0, 5).map(row),
      };
    });
    const folderKey = (f: FolderRow): number | string =>
      q.sort.by === "path" ? f.folder : q.sort.by === "cited" ? (f.cited?.k ?? 0) : q.sort.by === "decisions" ? f.decisions : (f.crawlerRequests?.v ?? 0);
    folderRows.sort((a, b) => (q.sort.dir === "asc" ? 1 : -1) * compareBy(folderKey(a), folderKey(b)) || a.folder.localeCompare(b.folder));
    return { rows: root.slice(q.offset, q.offset + q.limit).map(row), folders: folderRows, total: root.length, segments, sources };
  }
  return { rows: sorted.slice(q.offset, q.offset + q.limit).map(row), folders: [], total: sorted.length, segments, sources };
}

async function getPages(body: Body): Promise<PagesResult> {
  const userId = uuid(body, "userId");
  const q = parsePagesQuery(body);
  return withTenant(userId, { siteId: q.siteId, roles: READ }, async (tx, { clientId }) => pagesResult(tx, await siteInfo(tx, clientId!, q.siteId), q), { snapshot: true });
}

// ---- the profile --------------------------------------------------------------

type DecisionDb = {
  decision_id: string;
  occurred_at: Date;
  ended_at: Date | null;
  title: string;
  category_id: string;
  status: "planned" | "done" | "reverted";
  source: DecisionRow["source"];
  expected_metric_id: string | null;
  page_ids: string[];
  paths: string[];
  platforms: string[];
  named: boolean;
};

/** Decisions that name the page, then site-wide ones (no page, no prompt), newest first; none planned or deleted. */
async function decisionsOf(tx: Tx, site: SiteInfo, pageId: string): Promise<DecisionRow[]> {
  const { rows } = await tx.query<DecisionDb>(
    `select d.decision_id::text as decision_id, d.occurred_at, d.ended_at, d.title, d.category_id, d.status, d.source, d.expected_metric_id,
            coalesce(pg.page_ids, '{}') as page_ids, coalesce(pg.paths, '{}') as paths, coalesce(pl.platforms, '{}') as platforms,
            $3::bigint = any(coalesce(pg.page_ids, '{}')::bigint[]) as named
       from core.decisions d
       left join lateral (
         select array_agg(p.page_id::text order by p.url_key) as page_ids,
                array_agg(case when p.host = $4 then p.path else p.url_key end order by p.url_key) as paths
           from core.decision_pages dp join core.pages p on p.client_id = dp.client_id and p.page_id = dp.page_id
          where dp.client_id = d.client_id and dp.decision_id = d.decision_id) pg on true
       left join lateral (
         select array_agg(platform_id order by platform_id) as platforms from core.decision_platforms x
          where x.client_id = d.client_id and x.decision_id = d.decision_id) pl on true
      where d.client_id = $1 and d.site_id = $2 and d.status <> 'planned' and d.deleted_at is null
        and ($3::bigint = any(coalesce(pg.page_ids, '{}')::bigint[])
             or (pg.page_ids is null and not exists (select 1 from core.decision_prompts x where x.client_id = d.client_id and x.decision_id = d.decision_id)))
      order by 12 desc, d.occurred_at desc, d.decision_id desc
      limit 50`,
    [site.clientId, site.siteId, pageId, site.primaryHost],
  );
  const out: DecisionRow[] = [];
  for (const r of rows) {
    const decision: DecisionForEvidence = {
      id: r.decision_id,
      siteId: site.siteId,
      occurredAt: r.occurred_at,
      endedAt: r.ended_at,
      categoryId: r.category_id,
      expectedMetricId: r.expected_metric_id,
      pageIds: r.page_ids,
      platforms: r.platforms,
    };
    const assessment = await assess(tx, site.clientId, site.timezone, decision, site.today);
    out.push({
      id: r.decision_id,
      at: r.occurred_at.toISOString(),
      title: r.title,
      category: r.category_id as DecisionCategory,
      status: r.status as DecisionRow["status"],
      source: r.source,
      affects: r.paths,
      evidence: assessment.evidence,
      evidenceMetric: assessment.metric,
    });
  }
  return out;
}

export async function pageProfile(tx: Tx, site: SiteInfo, pageId: string, range: Range, compare: Range | null, filters: Filter[]): Promise<PageProfile> {
  const { rows: found } = await tx.query<PageDb>(
    `select ${PAGE_COLUMNS} from core.pages p where p.client_id = $1 and p.site_id = $2 and p.page_id = $4`,
    [site.clientId, site.siteId, site.timezone, pageId],
  );
  const page = found[0];
  if (!page) throw new RequestError(404, "not_found", "No such page on this site.");
  const { rows: variants } = await tx.query<{ raw_url: string; seen_count: string; last_seen_at: Date }>(
    `select raw_url, seen_count::text, last_seen_at from core.page_variants
      where client_id = $1 and site_id = $2 and page_id = $3 order by seen_count desc, raw_url limit 20`,
    [site.clientId, site.siteId, pageId],
  );

  const statuses = await sourceStatuses(tx, site);
  const source = await crawlerSource(tx, site);
  const crawlStatus = crawlerStatus(statuses, source);
  const crawlOn = ON(crawlStatus.status);
  const platformFilters = filters.filter((f) => f.dim === "platform");

  let activity: PageProfile["activity"] = [];
  let crawl: PageProfile["crawl"] = null;
  const access: PageProfile["access"] = [];
  const lastFetch: PageProfile["lastFetch"] = [];
  const fetched = new Map<string, { crawler: Crawler; last: IsoDate; refused: number; since: IsoDate | null }>();
  if (crawlOn) {
    const base = {
      scope: { siteIds: [site.siteId] },
      metrics: ["crawler_requests" as const],
      filters: platformFilters,
      range: { ...range, tz: "site" as const },
      compare: compare ? { mode: "custom" as const, ...compare } : { mode: "none" as const },
      grain: "day" as const,
      unsupported: "ignore_and_flag" as const,
    };
    const [byPlatform, all] = [await runQuery(tx, site, { ...base, breakdown: ["platform"] }, undefined, { pageId }), await runQuery(tx, site, { ...base, breakdown: [] }, undefined, { pageId })];
    activity = byPlatform.series;
    const total = all.series[0];

    const known = await knownDays(tx, site, source, range.from, range.to);
    const params: unknown[] = [site.clientId, site.siteId, source, pageId, range.to];
    const platform = platformClause(platformFilters, params);
    const { rows } = await tx.query<{ crawler_id: string; day: string; status_class: string; blocked: boolean; requests: number }>(
      `select r.crawler_id, r.day::text as day, r.status_class, r.blocked, sum(r.requests)::float8 as requests
         from rollup.crawl_page_day r
        where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.page_id = $4 and r.day <= $5
          and r.verification <> 'failed' and r.requests > 0 ${platform}
        group by 1, 2, 3, 4`,
      params,
    );
    const inRange = rows.filter((r) => r.day >= range.from && known.has(r.day));
    const status = emptyStatus();
    for (const r of inRange) {
      const k = statusClassOf(r.status_class, r.blocked);
      if (k) status[k] += r.requests;
    }
    crawl = { requests: total?.total.v ?? 0, ...(total?.delta ? { delta: total.delta } : {}), status };

    // Every crawler that has fetched the page, and the refusals seen in the range.
    for (const r of rows) {
      const crawler = uiCrawler(r.crawler_id);
      if (!crawler) continue;
      const c = fetched.get(r.crawler_id) ?? { crawler, last: r.day, refused: 0, since: null };
      if (r.day > c.last) c.last = r.day;
      if (r.blocked && r.day >= range.from && known.has(r.day)) {
        c.refused += r.requests;
        if (!c.since || r.day < c.since) c.since = r.day;
      }
      fetched.set(r.crawler_id, c);
    }
    const list = [...fetched.values()].sort((a, b) => b.last.localeCompare(a.last) || a.crawler.token.localeCompare(b.crawler.token));
    for (const c of list) lastFetch.push({ crawler: c.crawler, at: c.last, status: null });
  }

  // Access: the crawlers that fetched it, and once robots.txt is read, the AI platforms' main ones and any it names or disallows here.
  const view = await robotsView(tx, site);
  const primary = view.hosts.get(page.host) ?? view.hosts.get(site.primaryHost);
  const named = new Set(primary?.state === "file" ? primary.parsed.groups.flatMap((g) => g.agents.map((a) => a.token)) : []);
  const disallowed = new Set(blockedAt(view, page.host, page.path));
  const listed = [
    ...[...fetched.values()].sort((a, b) => b.last.localeCompare(a.last) || a.crawler.token.localeCompare(b.crawler.token)).map((c) => c.crawler.id),
    ...CRAWLERS.filter((c) => view.hosts.size && (HEADLINE.includes(c.id) || named.has(productToken(c.token)) || disallowed.has(c.id)))
      .map((c) => c.id)
      .sort((a, b) => HEADLINE.indexOf(a) - HEADLINE.indexOf(b)),
  ];
  for (const id of new Set(listed)) {
    const crawler = uiCrawler(id);
    if (!crawler) continue;
    const c = fetched.get(id);
    access.push({ crawler, robots: view.path(crawler.token, page.host, page.path), refused: c?.refused && c.since ? { status: 403, requests: c.refused, since: c.since } : null });
  }

  let citations: PageProfile["citations"] = null;
  if (ON(statuses.prompt_runs.status)) {
    const p: unknown[] = [site.clientId, site.siteId, range.from, range.to];
    const answerPlatform = platformClause(platformFilters, p, "a.platform_id");
    const { rows: runs } = await tx.query<{ prompt_id: string; engine_id: string; runs: number }>(
      `select a.prompt_id::text as prompt_id, a.engine_id, sum(a.runs)::int as runs from rollup.answer_day a
        where a.client_id = $1 and a.site_id = $2 and a.day between $3 and $4 ${answerPlatform} group by 1, 2`,
      p,
    );
    const cp: unknown[] = [site.clientId, site.siteId, range.from, range.to, pageId];
    const citePlatform = platformClause(platformFilters, cp, "c.platform_id");
    const { rows: cited } = await tx.query<{ prompt_id: string; engine_id: string; runs: number; text: string }>(
      `select c.prompt_id::text as prompt_id, c.engine_id, sum(c.runs)::int as runs, v.text
         from rollup.citation_page_day c
         join lateral (select text from core.prompt_versions pv where pv.client_id = c.client_id and pv.prompt_id = c.prompt_id
                        order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
        where c.client_id = $1 and c.site_id = $2 and c.day between $3 and $4 and c.page_id = $5 ${citePlatform}
        group by 1, 2, 4`,
      cp,
    );
    const { rows: last } = await tx.query<{ prompt_id: string; engine_id: string; run_id: string; completed_at: Date }>(
      `select distinct on (r.prompt_id, r.engine_id) r.prompt_id::text as prompt_id, r.engine_id, r.run_id::text as run_id, r.completed_at
         from facts.citations c
         join core.runs r on r.client_id = c.client_id and r.run_id = c.run_id and r.scheduled_for = c.scheduled_for
        where c.client_id = $1 and c.site_id = $2 and c.page_id = $5 and c.kind = 'cited' and r.completed_at is not null
          and (r.completed_at at time zone $6)::date between $3 and $4
        order by r.prompt_id, r.engine_id, r.completed_at desc`,
      [site.clientId, site.siteId, range.from, range.to, pageId, site.timezone],
    );
    const { rows: retrieved } = await tx.query<{ n: number }>(
      `select count(distinct c.run_id)::int as n
         from facts.citations c
         join core.runs r on r.client_id = c.client_id and r.run_id = c.run_id and r.scheduled_for = c.scheduled_for
        where c.client_id = $1 and c.site_id = $2 and c.page_id = $5 and c.kind = 'retrieved' and not c.also_cited and r.completed_at is not null
          and (r.completed_at at time zone $6)::date between $3 and $4`,
      [site.clientId, site.siteId, range.from, range.to, pageId, site.timezone],
    );
    const k = cited.reduce((s, c) => s + c.runs, 0);
    const n = runs.reduce((s, r) => s + r.runs, 0);
    const engines = [...new Set(runs.map((r) => r.engine_id))].sort();
    citations = {
      total: { k, n, ...wilson(k, n) },
      byEngine: engines.map((engineId) => ({
        engineId,
        k: cited.filter((c) => c.engine_id === engineId).reduce((s, c) => s + c.runs, 0),
        n: runs.filter((r) => r.engine_id === engineId).reduce((s, r) => s + r.runs, 0),
      })),
      prompts: cited
        .map((c) => {
          const latest = last.find((l) => l.prompt_id === c.prompt_id && l.engine_id === c.engine_id);
          return latest
            ? {
                promptId: c.prompt_id,
                text: c.text,
                engineId: c.engine_id,
                k: c.runs,
                n: runs.find((r) => r.prompt_id === c.prompt_id && r.engine_id === c.engine_id)?.runs ?? c.runs,
                lastCitedAt: latest.completed_at.toISOString(),
                runId: latest.run_id,
              }
            : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.k - a.k || a.text.localeCompare(b.text)),
      retrieved: retrieved[0]?.n ?? 0,
    };
  }

  return {
    page: {
      ...summaryOf(page, site),
      url: `https://${page.url_key}`,
      host: page.host,
      variants: variants.map((v) => ({ url: v.raw_url, requests: Number(v.seen_count), lastSeenAt: v.last_seen_at.toISOString() })),
    },
    access,
    lastFetch,
    activity,
    crawl,
    citations,
    visits: await pageVisits(tx, site, pageId, range, compare, platformFilters),
    decisions: await decisionsOf(tx, site, pageId),
    sources: [crawlStatus, statuses.site_fetch, statuses.prompt_runs, trafficStatus(statuses, (await trafficSource(tx, site, statuses)).primary, site.timezone)],
  };
}

async function getPage(body: Body): Promise<PageProfile> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const pageId = body.pageId;
  if (typeof pageId !== "string" || !/^[0-9]{1,18}$/.test(pageId)) throw new RequestError(404, "not_found", "No such page on this site.");
  const range = rangeOf(body.range, "range");
  const compare = body.compare == null ? null : rangeOf(body.compare, "compare");
  const filters = filtersOf(body);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => pageProfile(tx, await siteInfo(tx, clientId!, siteId), pageId, range, compare, filters), {
    snapshot: true,
  });
}

/** The page a typed URL or path names, read through url_norm with the site's rules; never creates one. */
async function findPage(body: Body): Promise<{ pageId: string | null }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const url = text(body, "url", 8000);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const rules = await siteRules(tx, siteId);
    if (!rules) throw new RequestError(404, "not_found", "No such site, or you don't have access to it.");
    let hash: Buffer;
    try {
      hash = normalizeUrl(absolute(url, rules.primaryHost), rules).hash;
    } catch (err) {
      if (err instanceof UrlNormError) return { pageId: null };
      throw err;
    }
    const { rows } = await tx.query<{ page_id: string }>("select page_id::text as page_id from core.pages where client_id = $1 and site_id = $2 and url_hash = $3", [
      clientId,
      siteId,
      hash,
    ]);
    return { pageId: rows[0]?.page_id ?? null };
  }, { snapshot: true });
}

export const pageRoutes: Route[] = [
  ["/internal/pages/query", getPages],
  ["/internal/pages/profile", getPage],
  ["/internal/pages/find", findPage],
];
