// The Crawlers section (04 C2): lib/data/crawlers.ts getCrawlers.
//
//   POST /internal/crawlers  { userId, siteId, range, compare, filters } → CrawlersReport
//
// One row per registry crawler that fetched the site in the range, from
// rollup.crawl_page_day for the site's crawler source (server logs once they
// hold a day, else Cloudflare: sources.ts crawlerSource), on the days that
// source covers. Requests, pages and status leave out failed verifications
// (someone else using a crawler's name), which the verification counts show
// apart. The change is over the days both periods have complete, day for day,
// like the query API's. Status classes: crawl-rows.ts.
//
// Access is the robots.txt in force on the primary host (AllSight's daily
// fetch, readiness/access.ts): "unknown" until it is first read, and robots
// is that file. Crawlers robots.txt names by token get a row even without a
// request in the range (with zeros), so a block shows up next to the traffic
// it stops. With no crawler source connected there are no rows, and
// sources[0] says why (not a zero).

import { invalid, uuid, type Body, type Route } from "../http.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import type { CrawlerRow, CrawlersReport, Delta, Filter, IsoDate, Point, Verification } from "./contract.ts";
import { alignedDays, crawlQualifiers, emptyStatus, knownDays, platformClause, statusClassOf, uiCrawler } from "./crawl-rows.ts";
import { isIsoDate } from "./dates.ts";
import { folderClause } from "./query.ts";
import { crawlerSource, crawlerStatus, siteInfo, sourceStatuses, type SiteInfo } from "./sources.ts";
import { CRAWLERS } from "../crawlers/registry.ts";
import { productToken } from "../sitefetch/robots.ts";
import { robotsView } from "../sitefetch/snapshots.ts";

export type Range = { from: IsoDate; to: IsoDate };

/** { from, to } dates, from first. */
export function rangeOf(value: unknown, field: string): Range {
  const r = value as { from?: unknown; to?: unknown } | null | undefined;
  if (!r || !isIsoDate(r.from) || !isIsoDate(r.to) || r.from > r.to) throw invalid(`${field} must be { from, to } dates, from first.`);
  return { from: r.from, to: r.to };
}

/** Platform and folder filters (the dimensions crawler rows have); others are ignored, as the screens don't send them. */
export function filtersOf(body: Body): Filter[] {
  const filters = body.filters ?? [];
  if (!Array.isArray(filters) || filters.length > 10) throw invalid("filters must be a list of { dim, op, values }.");
  for (const f of filters as Filter[]) {
    if (!f || !["platform", "folder", "country", "device"].includes(f.dim) || (f.op !== "in" && f.op !== "not_in") || !Array.isArray(f.values) || !f.values.length) {
      throw invalid("Each filter is { dim: platform | folder | country | device, op: in | not_in, values: [...] }.");
    }
    if (f.values.some((v) => typeof v !== "string" || v.length > 500)) throw invalid("Filter values are strings.");
    if (f.dim === "folder" && f.values.some((v) => !v.startsWith("/"))) throw invalid('Folder filters are paths, such as "/blog/".');
  }
  return (filters as Filter[]).filter((f) => f.dim === "platform" || f.dim === "folder");
}

type Group = { crawler_id: string; day: string; verification: Verification; status_class: string; blocked: boolean; requests: number; sampled: boolean };

export async function crawlersReport(tx: Tx, site: SiteInfo, range: Range, compare: Range | null, filters: Filter[]): Promise<CrawlersReport> {
  const statuses = await sourceStatuses(tx, site);
  const source = await crawlerSource(tx, site);
  const status = crawlerStatus(statuses, source);
  const sources = [status, statuses.site_fetch];
  if (status.status === "not_connected") return { rows: [], robots: (await robotsView(tx, site)).file(), sources };

  const known = await knownDays(tx, site, source, range.from, range.to);
  const params: unknown[] = [site.clientId, site.siteId, source, range.from, range.to];
  const where = `r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day between $4 and $5
                 ${platformClause(filters, params)} ${folderClause(filters, params)}`;
  const join = "join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id";
  const { rows: groups } = await tx.query<Group>(
    `select r.crawler_id, r.day::text as day, r.verification, r.status_class, r.blocked, sum(r.requests)::float8 as requests, bool_or(r.sampled) as sampled
       from rollup.crawl_page_day r ${join} where ${where} group by 1, 2, 3, 4, 5`,
    params,
  );
  const { rows: pages } = await tx.query<{ crawler_id: string; pages: number }>(
    `select r.crawler_id, count(distinct r.page_id)::int as pages
       from rollup.crawl_page_day r ${join}
      where ${where} and r.verification <> 'failed' and r.requests > 0 and r.day = any($${params.length + 1}::date[])
      group by 1`,
    [...params, [...known.keys()]],
  );
  // The last day each crawler fetched anything, in or before the range.
  const lastParams: unknown[] = [site.clientId, site.siteId, source, range.to];
  const { rows: last } = await tx.query<{ crawler_id: string; day: string }>(
    `select r.crawler_id, max(r.day)::text as day from rollup.crawl_page_day r ${join}
      where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day <= $4 and r.verification <> 'failed' and r.requests > 0
        ${platformClause(filters, lastParams)} ${folderClause(filters, lastParams)}
      group by 1`,
    lastParams,
  );

  // The compare period's requests per crawler and day, on its known days.
  let before: { known: Map<IsoDate, boolean>; byCrawler: Map<string, Map<IsoDate, number>> } | null = null;
  if (compare) {
    const cmpParams: unknown[] = [site.clientId, site.siteId, source, compare.from, compare.to];
    const { rows } = await tx.query<{ crawler_id: string; day: string; requests: number }>(
      `select r.crawler_id, r.day::text as day, sum(r.requests)::float8 as requests from rollup.crawl_page_day r ${join}
        where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day between $4 and $5 and r.verification <> 'failed'
          ${platformClause(filters, cmpParams)} ${folderClause(filters, cmpParams)}
        group by 1, 2`,
      cmpParams,
    );
    const byCrawler = new Map<string, Map<IsoDate, number>>();
    for (const r of rows) byCrawler.set(r.crawler_id, (byCrawler.get(r.crawler_id) ?? new Map()).set(r.day, r.requests));
    before = { known: await knownDays(tx, site, source, compare.from, compare.to), byCrawler };
  }
  const pairs = compare && before ? alignedDays(range, compare, known, before.known) : null;
  const view = await robotsView(tx, site);

  const byCrawler = new Map<string, Group[]>();
  for (const g of groups) if (known.has(g.day)) byCrawler.set(g.crawler_id, [...(byCrawler.get(g.crawler_id) ?? []), g]);

  const rows: CrawlerRow[] = [];
  for (const [id, list] of byCrawler) {
    const crawler = uiCrawler(id);
    if (!crawler) continue;
    const counted = list.filter((g) => g.verification !== "failed");
    const daily = new Map<IsoDate, number>();
    for (const g of counted) daily.set(g.day, (daily.get(g.day) ?? 0) + g.requests);
    const points: Point[] = [...known].sort(([a], [b]) => a.localeCompare(b)).map(([t, partial]) => ({ t, v: daily.get(t) ?? 0, ...(partial ? { partial: true } : {}) }));
    const total = counted.reduce((s, g) => s + g.requests, 0);
    let delta: Delta | undefined;
    if (pairs?.now.length && before) {
      const now = pairs.now.reduce((s, d) => s + (daily.get(d) ?? 0), 0);
      const then = pairs.then.reduce((s, d) => s + (before.byCrawler.get(id)?.get(d) ?? 0), 0);
      delta = { abs: now - then, pct: then ? (now - then) / then : null };
    }
    const status = emptyStatus();
    for (const g of counted) {
      const k = statusClassOf(g.status_class, g.blocked);
      if (k) status[k] += g.requests;
    }
    const verification: Record<Verification, number> = { verified: 0, unverified: 0, failed: 0 };
    for (const g of list) verification[g.verification] += g.requests;
    rows.push({
      crawler,
      source,
      ...crawlQualifiers(source, { sampled: counted.some((g) => g.sampled), unverified: verification.unverified > 0 }),
      requests: { total, ...(delta ? { delta } : {}), points },
      pages: pages.find((p) => p.crawler_id === id)?.pages ?? 0,
      status,
      verification,
      lastSeenAt: last.find((l) => l.crawler_id === id)?.day ?? null,
      access: view.site(crawler.token),
    });
  }
  // Crawlers robots.txt names, with no request in the range.
  const primary = view.hosts.get(site.primaryHost);
  const named = new Set(primary?.state === "file" ? primary.parsed.groups.flatMap((g) => g.agents.map((a) => a.token)) : []);
  for (const c of CRAWLERS) {
    const crawler = uiCrawler(c.id);
    if (!crawler || byCrawler.has(c.id) || !named.has(productToken(c.token))) continue;
    if (filters.some((f) => f.dim === "platform" && (f.op === "in") !== f.values.includes(c.platform))) continue;
    rows.push({
      crawler,
      source,
      ...crawlQualifiers(source, { sampled: false, unverified: false }),
      requests: { total: 0, points: [...known].sort(([a], [b]) => a.localeCompare(b)).map(([t, partial]) => ({ t, v: 0, ...(partial ? { partial: true } : {}) })) },
      pages: 0,
      status: emptyStatus(),
      verification: { verified: 0, unverified: 0, failed: 0 },
      lastSeenAt: last.find((l) => l.crawler_id === c.id)?.day ?? null,
      access: view.site(crawler.token),
    });
  }
  rows.sort((a, b) => b.requests.total - a.requests.total || a.crawler.token.localeCompare(b.crawler.token));
  return { rows, robots: view.file(), sources };
}

async function getCrawlers(body: Body): Promise<CrawlersReport> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const range = rangeOf(body.range, "range");
  const compare = body.compare == null ? null : rangeOf(body.compare, "compare");
  const filters = filtersOf(body);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => crawlersReport(tx, await siteInfo(tx, clientId!, siteId), range, compare, filters), {
    snapshot: true,
  });
}

export const crawlerRoutes: Route[] = [["/internal/crawlers", getCrawlers]];
