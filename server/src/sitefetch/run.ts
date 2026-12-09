// The site fetch job (sitefetch.site, daily per site and on "Check now"):
// AllSight's fetcher reads the site, then the readiness results are derived
// from what it stored.
//
//   1. robots.txt on the primary host and each host that keeps its own pages
//      (not merged into the primary), conditional on the last ETag
//   2. llms.txt on the primary host, and up to 5 of its links
//   3. sitemaps: the ones robots.txt names (up to 3), else /sitemap.xml,
//      /sitemap_index.xml and, on BD, /filedata/cache/xml-sitemaps/sitemap.xml;
//      for an index, its first 2 sitemaps; then 5 URLs sampled for the day
//   4. the home page and every watched page as the server sends them, and
//      the watched pages rendered by the headless browser (when configured)
//   5. in one transaction: robots.txt versions and detected changes, the
//      day's readiness checks, the watched pages' scores
//
// About 20 requests for a site with 5 watched pages, spaced
// SITE_FETCH_INTERVAL_MS apart per host (a minute at 3 s). Requests happen
// outside transactions; each is recorded when it returns.
//
// Idempotent: a site fetched in the last 20 hours isn't fetched again
// unless asked (force, "Check now"); step 5 always runs and replaces the
// day's derived rows, so running the job twice changes nothing.

import { createHash } from "node:crypto";
import { currentProfile } from "../answers/profile.ts";
import { siteInfo } from "../api/sources.ts";
import { webUrl } from "../config.ts";
import { db } from "../db.ts";
import { enqueue } from "../jobs/boss.ts";
import { log } from "../log.ts";
import { ensurePage, siteRules } from "../pages.ts";
import { siteRenderer } from "../providers.ts";
import { evaluateReadiness, saveReadiness } from "../readiness/evaluate.ts";
import { scoreWatchedPages } from "../readiness/score.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { hostTurn, recordFetch, siteGet, fetchBody, userAgent, type FetchResult } from "./fetch.ts";
import { parseLlms } from "./llms.ts";
import { parseRobots } from "./robots.ts";
import { parseSitemap, type ParsedSitemap } from "./sitemap.ts";
import { deriveRobots } from "./snapshots.ts";

export type SiteFetchJob = { clientId: string; siteId: string; force?: boolean };

const FRESH_MS = 20 * 3_600_000;
const SAMPLE_URLS = 5;
const LLMS_LINKS = 5;
const SITEMAPS_DECLARED = 3;
const SITEMAP_CHILDREN = 2;

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

type Plan = {
  primaryHost: string;
  hosts: string[];
  homePageId: string;
  watched: { pageId: string; url: string }[];
  bd: boolean;
  /** The last good robots.txt fetch per host: its validators and body, for a conditional request. */
  robots: Map<string, { etag: string | null; lastModified: string | null; bodyKey: string | null }>;
  fresh: boolean;
  lastStartedAt: Date | null;
};

async function planFetch(tx: Tx, data: SiteFetchJob, now: Date): Promise<Plan | null> {
  const rules = await siteRules(tx, data.siteId);
  if (!rules) return null;
  const hosts = [rules.primaryHost, ...rules.hosts.filter((h) => !h.isPrimary && !h.mergeIntoPrimary).map((h) => h.host)];
  const { page } = await ensurePage(tx, rules, `https://${rules.primaryHost}/`, "site_fetch", now);
  const { rows: watched } = await tx.query<{ page_id: string; url_key: string }>(
    `select w.page_id::text, p.url_key from core.watched_pages w
       join core.pages p on p.client_id = w.client_id and p.site_id = w.site_id and p.page_id = w.page_id
      where w.client_id = $1 and w.site_id = $2 order by w.added_at`,
    [data.clientId, data.siteId],
  );
  const { rows: flags } = await tx.query<{ bd: boolean }>(
    `select exists (select 1 from core.ingest_keys where client_id = $1 and site_id = $2 and last_collector = 'bd-widget')
         or exists (select 1 from core.connections where client_id = $1 and site_id = $2 and source = 'logs' and disconnected_at is null) as bd`,
    [data.clientId, data.siteId],
  );
  const { rows: robots } = await tx.query<{ host: string; headers: Record<string, string>; body_key: string | null }>(
    `select distinct on (host) host, headers, body_key from raw.site_fetches
      where client_id = $1 and site_id = $2 and kind = 'robots_txt' and status = 200 and body_key is not null
      order by host, requested_at desc, fetch_id desc`,
    [data.clientId, data.siteId],
  );
  const { rows: state } = await tx.query<{ status: string; started_at: Date | null; finished_at: Date | null }>(
    "select status, started_at, finished_at from ops.site_fetch_state where client_id = $1 and site_id = $2",
    [data.clientId, data.siteId],
  );
  const s = state[0];
  return {
    primaryHost: rules.primaryHost,
    hosts,
    homePageId: page.id,
    watched: watched.map((w) => ({ pageId: w.page_id, url: `https://${w.url_key}` })),
    bd: flags[0]!.bd,
    robots: new Map(robots.map((r) => [r.host, { etag: r.headers.etag ?? null, lastModified: r.headers["last-modified"] ?? null, bodyKey: r.body_key }])),
    fresh: Boolean(s && s.status === "done" && s.finished_at && now.getTime() - s.finished_at.getTime() < FRESH_MS),
    lastStartedAt: s?.started_at ?? null,
  };
}

/** The sitemap's URLs to check today: the same day always picks the same ones. */
function sample(sitemap: ParsedSitemap, host: string, day: string): string[] {
  const own = sitemap.entries.filter((e) => {
    try {
      return new URL(e.loc).hostname === host;
    } catch {
      return false;
    }
  });
  const rank = (loc: string) => createHash("sha256").update(`${day}:${loc}`).digest("hex");
  return own
    .map((e) => ({ loc: e.loc, rank: rank(e.loc) }))
    .sort((a, b) => a.rank.localeCompare(b.rank))
    .slice(0, SAMPLE_URLS)
    .map((e) => e.loc);
}

/** The fetches, then the derived rows. */
export async function fetchSite(data: SiteFetchJob): Promise<void> {
  const scope = scopeOf(data.clientId);
  const now = new Date();
  const plan = await inTenant(scope, (tx) => planFetch(tx, data, now));
  if (!plan) return; // archived since it was queued
  const site = { clientId: data.clientId, siteId: data.siteId };

  let since = plan.lastStartedAt;
  const fetching = !plan.fresh || Boolean(data.force);
  if (fetching) {
    const started = new Date();
    since = started;
    await inTenant(scope, (tx) =>
      tx.query(
        `insert into ops.site_fetch_state (client_id, site_id, status, requested_at, started_at)
         values ($1, $2, 'running', $3, $3)
         on conflict (client_id, site_id) do update set status = 'running', started_at = $3, finished_at = null, fetches = 0, error = null`,
        [data.clientId, data.siteId, started],
      ),
    );
    let count = 0;
    const store = async (result: FetchResult, pageId: string | null = null) => {
      count++;
      await inTenant(scope, (tx) => recordFetch(tx, site, result, pageId));
      return result;
    };
    try {
      await fetchEverything(plan, store, started);
    } catch (err) {
      await inTenant(scope, (tx) =>
        tx.query("update ops.site_fetch_state set status = 'failed', finished_at = now(), fetches = $3, error = $4 where client_id = $1 and site_id = $2", [
          data.clientId,
          data.siteId,
          count,
          (err instanceof Error ? err.message : String(err)).slice(0, 500),
        ]),
      );
      throw err;
    }
    await inTenant(scope, (tx) => tx.query("update ops.site_fetch_state set fetches = $3 where client_id = $1 and site_id = $2", [data.clientId, data.siteId, count]));
  }

  await inTenant(scope, async (tx) => {
    await deriveSite(tx, site, plan, since);
    // A re-derive of a fresh run keeps that run's finish time; someone's "Check now" queued meanwhile stays queued.
    if (fetching) {
      await tx.query("update ops.site_fetch_state set status = 'done', finished_at = now() where client_id = $1 and site_id = $2", [data.clientId, data.siteId]);
    }
  });
}

async function fetchEverything(plan: Plan, store: (r: FetchResult, pageId?: string | null) => Promise<FetchResult>, started: Date) {
  const primary = plan.primaryHost;
  let primaryRobots: string | null = null;
  for (const host of plan.hosts) {
    const previous = plan.robots.get(host);
    const r = await store(await siteGet(`https://${host}/robots.txt`, "robots_txt", previous ?? {}));
    if (host !== primary) continue;
    if (r.status === 200 && r.body) primaryRobots = r.body.toString("utf8");
    else if (r.notModified && previous?.bodyKey) primaryRobots = await fetchBody(previous.bodyKey);
  }

  const llms = await store(await siteGet(`https://${primary}/llms.txt`, "llms_txt"));
  if (llms.status === 200 && llms.body && !/text\/html/i.test(llms.headers["content-type"] ?? "")) {
    const parsed = parseLlms(llms.body.toString("utf8"), llms.finalUrl ?? llms.url);
    const links = [...parsed.links].sort((a, b) => Number(new URL(b.url).hostname === primary) - Number(new URL(a.url).hostname === primary));
    for (const link of links.slice(0, LLMS_LINKS)) await store(await siteGet(link.url, "llms_link"));
  }

  const declared = primaryRobots ? parseRobots(primaryRobots).sitemaps.map((s) => s.url) : [];
  const candidates = declared.length
    ? declared.slice(0, SITEMAPS_DECLARED)
    : ["/sitemap.xml", "/sitemap_index.xml", ...(plan.bd ? ["/filedata/cache/xml-sitemaps/sitemap.xml"] : [])].map((p) => `https://${primary}${p}`);
  let urlset: ParsedSitemap | null = null;
  for (const url of candidates) {
    const r = await store(await siteGet(url, "sitemap"));
    if (r.status !== 200 || !r.body) continue;
    const parsed = parseSitemap(r.body.toString("utf8"), r.finalUrl ?? url);
    if (parsed.kind === "unknown") continue;
    if (parsed.kind === "sitemapindex") {
      for (const child of parsed.entries.slice(0, SITEMAP_CHILDREN)) {
        const c = await store(await siteGet(child.loc, "sitemap"));
        if (c.status !== 200 || !c.body) continue;
        const p = parseSitemap(c.body.toString("utf8"), c.finalUrl ?? child.loc);
        if (p.kind === "urlset" || p.kind === "text") urlset ??= p;
      }
    } else {
      urlset ??= parsed;
    }
    // Probing for a sitemap stops at the first that works; the declared ones are all read.
    if (!declared.length) break;
  }
  if (urlset) {
    for (const loc of sample(urlset, primary, started.toISOString().slice(0, 10))) await store(await siteGet(loc, "sitemap_url"));
  }

  await store(await siteGet(`https://${primary}/`, "page"), plan.homePageId);
  const renderer = siteRenderer();
  for (const w of plan.watched) {
    if (w.pageId !== plan.homePageId) await store(await siteGet(w.url, "page"), w.pageId);
    if (!renderer) continue;
    const host = new URL(w.url).hostname;
    await hostTurn(host);
    const requestedAt = new Date();
    const r = await renderer.render(w.url, { userAgent: userAgent() });
    await store(
      {
        kind: "page_rendered",
        url: w.url,
        host,
        requestedAt,
        durationMs: r.durationMs,
        status: r.status,
        error: r.error ?? (r.status === null ? "The renderer saw no response for the page." : null),
        finalUrl: r.finalUrl,
        redirects: [],
        headers: {},
        notModified: false,
        body: r.html ? Buffer.from(r.html, "utf8") : null,
        truncated: false,
      },
      w.pageId,
    );
  }
}

/** Step 5: robots.txt versions, the day's checks, the watched pages' scores. since: when the run whose fetches count started. */
export async function deriveSite(tx: Tx, site: { clientId: string; siteId: string }, plan: { hosts: string[]; homePageId: string }, since: Date | null): Promise<void> {
  const { rows: hosts } = await tx.query<{ host: string }>(
    "select distinct host from raw.site_fetches where client_id = $1 and site_id = $2 and kind = 'robots_txt'",
    [site.clientId, site.siteId],
  );
  for (const host of new Set([...plan.hosts, ...hosts.map((h) => h.host)])) await deriveRobots(tx, site, host);
  const info = await siteInfo(tx, site.clientId, site.siteId);
  await saveReadiness(tx, site, info.today, await evaluateReadiness(tx, info, since));
  if (since) {
    const { profile } = await currentProfile(tx, site.clientId, site.siteId);
    const brands = profile.brands.flatMap((b) => [b.name, ...b.aliases.map((a) => a.text)]).filter(Boolean);
    await scoreWatchedPages(tx, site, info.today, since, brands, plan.homePageId);
  }
}

/** Whether the user agent's link (BETTER_AUTH_URL/docs/bot) is a page a site owner could open. */
export const publicIdentity = () => !/^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(webUrl());

/**
 * Daily: a fetch for every live site, spread over an hour so the worker
 * isn't hit at once. Skipped on a machine whose BETTER_AUTH_URL is local (a
 * developer's, with real hosts seeded): its user agent would link to a page
 * nobody can open. "Check now" still fetches, when someone asks.
 */
export async function syncSites(): Promise<number> {
  if (!publicIdentity()) {
    log.info("sitefetch.sync: skipped, BETTER_AUTH_URL is local (the fetcher's user agent would link to a page site owners can't open)");
    return 0;
  }
  const { rows } = await db().query<{ client_id: string; site_id: string }>("select client_id, site_id from ops.live_sites()");
  for (const [i, row] of rows.entries()) {
    await enqueue(null, "sitefetch.site", { clientId: row.client_id, siteId: row.site_id }, { singletonKey: row.site_id, startAfter: Math.min(3_600, i * 30) });
  }
  log.info(`sitefetch.sync: ${rows.length} sites queued`);
  return rows.length;
}
