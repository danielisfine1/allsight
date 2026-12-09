// AI Readiness (D21): lib/data/readiness.ts.
//
//   POST /internal/readiness/report     { userId, siteId } → ReadinessReport          getReadiness
//   POST /internal/readiness/check-now  { userId, siteId } → { queued, note }         checkReadinessNow
//   POST /internal/readiness/page       { userId, siteId, pageId } → PageScore        getPageScore
//   POST /internal/readiness/watch      { userId, siteId, pageId | url, watched }     watchPage
//                                       → PageScore
//
// The report: the latest day's result of every check (readiness/checks.ts,
// evaluate.ts) with its 30-day history and since when it has had its status,
// the robots.txt in force with each crawler's access and its versions (with
// the lines each change touched), the last fetch of each file, and the
// watched pages' scores. Every role reads it (a client's own users too);
// owners, admins and specialists check now and pick pages (D21: read-only for
// client_viewer). "Check now" is refused within 5 minutes of the last run, so
// a client's site isn't fetched over and over.
//
// A page's score card (the Page profile): its latest page_score@1 result with
// each check's weight and points, 30 days of scores, and whether it's
// watched. Watching a page (at most WATCH_LIMIT a site) queues a fetch, so its
// first score arrives within minutes.

import { invalid, RequestError, uuid, type Body, type Route } from "../http.ts";
import { enqueue } from "../jobs/boss.ts";
import { ensurePage, siteRules } from "../pages.ts";
import { siteRenderer } from "../providers.ts";
import { checkDef, CHECK_IDS } from "../readiness/checks.ts";
import { FORMULA, PAGE_CHECKS, SCORE_VERSION, type PageCheck } from "../readiness/score.ts";
import { absolute } from "../routes/pages.ts";
import { userAgent } from "../sitefetch/fetch.ts";
import { groupNote } from "../sitefetch/robots.ts";
import { robotsView } from "../sitefetch/snapshots.ts";
import { CRAWLERS } from "../crawlers/registry.ts";
import { EDIT, READ, withTenant, type Tx } from "../tenant.ts";
import { UrlNormError } from "../url-norm.ts";
import type {
  CheckEvidence,
  CheckStatus,
  CrawlerPolicy,
  DecisionCategory,
  IsoDate,
  PageScore,
  PlatformId,
  ReadinessCheck,
  ReadinessFile,
  ReadinessReport,
  RobotsVersion,
  WatchedPage,
} from "./contract.ts";
import { uiCrawler } from "./crawl-rows.ts";
import { addDays, daysOf } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import { crawlerSource, siteInfo, sourceStatuses, type SiteInfo } from "./sources.ts";

export const WATCH_LIMIT = 25;
const HISTORY_DAYS = 30;
const CHECK_NOW_GAP_MS = 5 * 60_000;
const STATUSES: CheckStatus[] = ["pass", "warn", "fail", "info", "unknown"];

const canEdit = (role: string | undefined) => (EDIT as readonly string[]).includes(role ?? "");

const roleOn = (access: { clients: Map<string, { role: string }> }, clientId: string) => access.clients.get(clientId)?.role;

type StoredCheck = { day: string; check_id: string; status: CheckStatus; summary: string; details: { evidence?: CheckEvidence[]; fix?: string; platforms?: string[]; urls?: string[] } };

/** A URL the check names, as a decision can take it: a path on the primary host, a URL on another site host, nothing elsewhere. */
function decisionUrl(url: string, site: SiteInfo, hosts: string[]): string | null {
  if (url.startsWith("/")) return url;
  try {
    const u = new URL(url);
    if (u.hostname === site.primaryHost) return `${u.pathname}${u.search}`;
    return hosts.includes(u.hostname) ? url : null;
  } catch {
    return null;
  }
}

async function checksOf(tx: Tx, site: SiteInfo, logsSource: "logs" | "cloudflare"): Promise<ReadinessCheck[]> {
  const from = addDays(site.today, -(HISTORY_DAYS - 1));
  const { rows } = await tx.query<StoredCheck>(
    `select day::text as day, check_id, status, summary, details from facts.readiness_checks
      where client_id = $1 and site_id = $2 and day between $3 and $4 order by day`,
    [site.clientId, site.siteId, from, site.today],
  );
  if (!rows.length) return [];
  const latest = rows.at(-1)!.day;
  const hosts = (await tx.query<{ host: string }>("select host from core.site_hosts where client_id = $1 and site_id = $2 and archived_at is null", [site.clientId, site.siteId])).rows.map((h) => h.host);
  const days = daysOf(from, site.today);
  const byCheck = new Map<string, Map<string, StoredCheck>>();
  for (const r of rows) byCheck.set(r.check_id, (byCheck.get(r.check_id) ?? new Map()).set(r.day, r));
  const out: ReadinessCheck[] = [];
  for (const r of rows.filter((x) => x.day === latest)) {
    const def = checkDef(r.check_id);
    if (!def) continue;
    const history = days.map((day) => ({ day, status: byCheck.get(r.check_id)?.get(day)?.status ?? ("unknown" as const) }));
    // Since: back from the latest day while the status holds (days without a result don't break the run).
    let since: IsoDate = latest;
    for (let i = days.indexOf(latest); i >= 0; i--) {
      const s = byCheck.get(r.check_id)?.get(days[i]!)?.status;
      if (s === undefined) continue;
      if (s !== r.status) break;
      since = days[i]!;
    }
    const judged = r.status === "fail" || r.status === "warn";
    const platforms = (r.details.platforms ?? []).filter(isUiPlatform) as PlatformId[];
    const urls = (r.details.urls ?? []).map((u) => decisionUrl(u, site, hosts)).filter((u): u is string => Boolean(u)).slice(0, 20);
    out.push({
      id: r.check_id,
      area: def.area,
      title: def.title,
      status: r.status,
      summary: r.summary,
      why: def.why,
      fix: r.status === "pass" || r.status === "unknown" ? null : (r.details.fix ?? def.fix),
      evidence: r.details.evidence ?? [],
      provenance: def.source === "Cloudflare" || (def.source === "Server logs" && logsSource === "cloudflare") ? "reported" : "measured",
      source: def.source === "Server logs" && logsSource === "cloudflare" ? "Cloudflare" : def.source,
      optional: Boolean(def.optional),
      since,
      history,
      decision: judged ? { title: `${def.title}: fixed`.slice(0, 200), category: def.category as DecisionCategory, platforms, urls } : null,
    });
  }
  return out.sort((a, b) => CHECK_IDS.indexOf(a.id) - CHECK_IDS.indexOf(b.id));
}

/** The report for a site, as the screen and the MCP tool read it; role decides canEdit. */
export async function readinessReport(tx: Tx, site: SiteInfo, role: string | undefined): Promise<ReadinessReport> {
  const statuses = await sourceStatuses(tx, site);
  const source = await crawlerSource(tx, site);
  const checks = await checksOf(tx, site, source);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, checks.filter((c) => c.status === s).length])) as Record<CheckStatus, number>;

  const { rows: state } = await tx.query<{ status: ReadinessReport["state"]; finished_at: Date | null; error: string | null; requested_at: Date }>(
    "select status, finished_at, error, requested_at from ops.site_fetch_state where client_id = $1 and site_id = $2",
    [site.clientId, site.siteId],
  );
  const s = state[0];

  const view = await robotsView(tx, site);
  const primary = view.hosts.get(site.primaryHost);
  const policies: CrawlerPolicy[] = CRAWLERS.map((c) => uiCrawler(c.id))
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .map((crawler) => ({
      crawler,
      access: view.site(crawler.token),
      group: primary?.state === "file" ? groupNote(primary.parsed, crawler.token) : primary ? "No robots.txt: every crawler may fetch everything." : "robots.txt isn't read yet.",
    }));

  const { rows: changes } = await tx.query<{ change_id: string; to_fetch_id: string; diff: RobotsVersion["diff"] | null }>(
    "select change_id::text, to_fetch_id::text, details -> 'diff' as diff from core.detected_changes where client_id = $1 and site_id = $2",
    [site.clientId, site.siteId],
  );
  const versions: RobotsVersion[] = [...view.hosts.values()]
    .flatMap((h) =>
      h.versions.map((v) => {
        const change = changes.find((c) => c.to_fetch_id === v.fetchId);
        return {
          id: v.fetchId,
          host: h.host,
          from: v.firstSeenAt.toISOString(),
          until: v.replacedAt?.toISOString() ?? null,
          state: v.state,
          lines: v.lines.length,
          changeId: change ? `ac_${change.change_id}` : null,
          diff: (change?.diff ?? []).slice(0, 60),
        };
      }),
    )
    .sort((a, b) => b.from.localeCompare(a.from))
    .slice(0, 12);

  // The last fetch of each file: robots.txt per host, llms.txt, and the sitemaps of the last run.
  const { rows: files } = await tx.query<{ kind: ReadinessFile["kind"]; url: string; status: number | null; error: string | null; requested_at: Date; body_bytes: number | null; redirects: unknown[] }>(
    `select distinct on (kind, url) kind, url, status, error, requested_at, body_bytes, redirects from raw.site_fetches
      where client_id = $1 and site_id = $2 and kind in ('robots_txt', 'llms_txt', 'sitemap')
        and requested_at >= coalesce((select started_at from ops.site_fetch_state where client_id = $1 and site_id = $2), '-infinity')
      order by kind, url, requested_at desc, fetch_id desc`,
    [site.clientId, site.siteId],
  );
  const order: ReadinessFile["kind"][] = ["robots_txt", "llms_txt", "sitemap"];

  // Watched pages and their latest score.
  const { rows: watched } = await tx.query<{ page_id: string; host: string; path: string; url_key: string }>(
    `select w.page_id::text, p.host, p.path, p.url_key from core.watched_pages w
       join core.pages p on p.client_id = w.client_id and p.site_id = w.site_id and p.page_id = w.page_id
      where w.client_id = $1 and w.site_id = $2 order by w.added_at`,
    [site.clientId, site.siteId],
  );
  const { rows: scores } = await tx.query<{ page_id: string; day: string; score: number | null; error: string | null; checks: PageCheck[] }>(
    `select page_id::text, day::text as day, score, error, checks from facts.page_scores
      where client_id = $1 and site_id = $2 and day between $3 and $4 order by day`,
    [site.clientId, site.siteId, addDays(site.today, -(HISTORY_DAYS - 1)), site.today],
  );
  const pages: WatchedPage[] = watched.map((w) => {
    const own = scores.filter((x) => x.page_id === w.page_id);
    const last = own.at(-1);
    const first = own.find((x) => x.score !== null);
    return {
      pageId: w.page_id,
      path: w.host === site.primaryHost ? w.path : w.url_key,
      score: last?.score ?? null,
      delta: last?.score != null && first?.score != null && first !== last ? last.score - first.score : null,
      checkedAt: last?.day ?? null,
      error: last?.error ?? null,
      failing: (last?.checks ?? []).filter((c) => c.status === "fail").map((c) => PAGE_CHECKS[c.id]?.title ?? c.id),
    };
  });

  return {
    checkedAt: s?.finished_at?.toISOString() ?? null,
    state: s?.status ?? "never",
    stateNote: s?.status === "failed" ? (s.error ?? "The last fetch failed.") : null,
    counts,
    checks,
    robots: { file: view.file(), policies, versions },
    files: files
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.url.localeCompare(b.url))
      .map((f) => ({ kind: f.kind, url: f.url, status: f.status, error: f.error, fetchedAt: f.requested_at.toISOString(), bytes: f.body_bytes, redirects: f.redirects.length })),
    pages: { watched: pages, limit: WATCH_LIMIT, renderer: siteRenderer() !== null, scoreVersion: SCORE_VERSION },
    userAgent: userAgent(),
    sources: [statuses.site_fetch, source === "logs" ? statuses.logs : statuses.cloudflare.status !== "not_connected" ? statuses.cloudflare : statuses.logs],
    canEdit: canEdit(role),
  };
}

async function getReport(body: Body): Promise<ReadinessReport> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId, access }) => readinessReport(tx, await siteInfo(tx, clientId!, siteId), roleOn(access, clientId!)), {
    snapshot: true,
  });
}

/** Queues a fetch of the site now, unless one ran in the last 5 minutes or one is running. */
async function checkNow(body: Body): Promise<{ queued: boolean; note: string }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ status: string; started_at: Date | null; finished_at: Date | null }>(
      "select status, started_at, finished_at from ops.site_fetch_state where client_id = $1 and site_id = $2 for update",
      [clientId, siteId],
    );
    const s = rows[0];
    const now = Date.now();
    if (s?.status === "running" && s.started_at && now - s.started_at.getTime() < 30 * 60_000) return { queued: false, note: "A check is running now." };
    if (s?.status === "queued") return { queued: false, note: "A check is already queued." };
    if (s?.finished_at && now - s.finished_at.getTime() < CHECK_NOW_GAP_MS) {
      return { queued: false, note: `Checked ${Math.max(1, Math.round((now - s.finished_at.getTime()) / 60_000))} minutes ago: try again in a few minutes, so the site isn't fetched over and over.` };
    }
    await tx.query(
      `insert into ops.site_fetch_state (client_id, site_id, status, requested_at, requested_by) values ($1, $2, 'queued', now(), $3)
       on conflict (client_id, site_id) do update set status = 'queued', requested_at = now(), requested_by = $3`,
      [clientId, siteId, userId],
    );
    await enqueue(tx, "sitefetch.site", { clientId: clientId!, siteId, force: true }, { singletonKey: siteId });
    return { queued: true, note: "Checking now: robots.txt, llms.txt, sitemaps and your watched pages, a few seconds apart. It takes a minute or two." };
  });
}

// ---- page scores -------------------------------------------------------------------

async function pageScore(tx: Tx, site: SiteInfo, pageId: string, role: string | undefined): Promise<PageScore> {
  const { rows: pages } = await tx.query<{ host: string; path: string; url_key: string; watched: boolean; requested: Date | null }>(
    `select p.host, p.path, p.url_key, w.page_id is not null as watched, w.check_requested_at as requested
       from core.pages p
       left join core.watched_pages w on w.client_id = p.client_id and w.site_id = p.site_id and w.page_id = p.page_id
      where p.client_id = $1 and p.site_id = $2 and p.page_id = $3`,
    [site.clientId, site.siteId, pageId],
  );
  const page = pages[0];
  if (!page) throw new RequestError(404, "not_found", "No such page on this site.");
  const { rows: count } = await tx.query<{ n: number }>("select count(*)::int as n from core.watched_pages where client_id = $1 and site_id = $2", [site.clientId, site.siteId]);
  const { rows: scores } = await tx.query<{ day: string; score: number | null; score_version: string; page_type: string | null; rendered_method: PageScore["method"]; checks: PageCheck[]; error: string | null; computed_at: Date }>(
    `select day::text as day, score, score_version, page_type, rendered_method, checks, error, computed_at from facts.page_scores
      where client_id = $1 and site_id = $2 and page_id = $3 and day between $4 and $5 order by day`,
    [site.clientId, site.siteId, pageId, addDays(site.today, -(HISTORY_DAYS - 1)), site.today],
  );
  const last = scores.at(-1);
  return {
    pageId,
    path: page.host === site.primaryHost ? page.path : page.url_key,
    watched: page.watched,
    canEdit: canEdit(role),
    limitReached: !page.watched && count[0]!.n >= WATCH_LIMIT,
    limit: WATCH_LIMIT,
    score: last?.score ?? null,
    version: last?.score_version ?? SCORE_VERSION,
    formula: FORMULA,
    checkedAt: last?.day ?? null,
    pageType: last?.page_type ?? null,
    method: last?.rendered_method ?? null,
    checks: (last?.checks ?? []).map((c) => ({
      id: c.id,
      title: PAGE_CHECKS[c.id]?.title ?? c.id,
      status: c.status,
      weight: c.weight,
      earned: c.earned,
      summary: c.summary,
      why: PAGE_CHECKS[c.id]?.why ?? "",
      fix: c.status === "pass" || c.status === "info" ? null : (PAGE_CHECKS[c.id]?.fix ?? null),
      evidence: c.evidence,
    })),
    history: scores.map((x) => ({ day: x.day, score: x.score })),
    error: last?.error ?? null,
    checking: page.watched && (!last || (page.requested !== null && page.requested > last.computed_at)),
  };
}

function pageIdOf(body: Body): string {
  const pageId = body.pageId;
  if (typeof pageId !== "string" || !/^[0-9]{1,18}$/.test(pageId)) throw new RequestError(404, "not_found", "No such page on this site.");
  return pageId;
}

async function getPageScore(body: Body): Promise<PageScore> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const pageId = pageIdOf(body);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId, access }) => pageScore(tx, await siteInfo(tx, clientId!, siteId), pageId, roleOn(access, clientId!)), {
    snapshot: true,
  });
}

/** { pageId | url, watched }: watching queues a fetch; unwatching keeps the page's past scores. */
async function watch(body: Body): Promise<PageScore> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  if (typeof body.watched !== "boolean") throw invalid("watched must be true or false.");
  const watched = body.watched;
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId, access }) => {
    const site = await siteInfo(tx, clientId!, siteId);
    let pageId: string;
    if (body.url !== undefined) {
      if (typeof body.url !== "string" || !body.url.trim() || body.url.length > 8000) throw invalid("url must be a path or a URL on the site.");
      const rules = (await siteRules(tx, siteId))!;
      try {
        pageId = (await ensurePage(tx, rules, absolute(body.url, rules.primaryHost), "user")).page.id;
      } catch (err) {
        if (err instanceof UrlNormError) throw invalid(err.message);
        throw err;
      }
    } else {
      pageId = pageIdOf(body);
      const { rows } = await tx.query("select 1 from core.pages where client_id = $1 and site_id = $2 and page_id = $3", [clientId, siteId, pageId]);
      if (!rows.length) throw new RequestError(404, "not_found", "No such page on this site.");
    }
    if (watched) {
      const { rows } = await tx.query<{ n: number; already: boolean }>(
        `select count(*)::int as n, bool_or(page_id = $3) as already from core.watched_pages where client_id = $1 and site_id = $2`,
        [clientId, siteId, pageId],
      );
      if (!rows[0]!.already && rows[0]!.n >= WATCH_LIMIT) throw new RequestError(409, "limit_reached", `A site can watch ${WATCH_LIMIT} pages: stop watching one first.`);
      await tx.query(
        `insert into core.watched_pages (client_id, site_id, page_id, added_by, check_requested_at) values ($1, $2, $3, $4, now())
         on conflict (client_id, site_id, page_id) do update set check_requested_at = now()`,
        [clientId, siteId, pageId, userId],
      );
      await tx.query(
        `insert into ops.site_fetch_state (client_id, site_id, status, requested_at, requested_by) values ($1, $2, 'queued', now(), $3)
         on conflict (client_id, site_id) do update set status = case when ops.site_fetch_state.status = 'running' then 'running' else 'queued' end, requested_at = now(), requested_by = $3`,
        [clientId, siteId, userId],
      );
      await enqueue(tx, "sitefetch.site", { clientId: clientId!, siteId, force: true }, { singletonKey: siteId });
    } else {
      await tx.query("delete from core.watched_pages where client_id = $1 and site_id = $2 and page_id = $3", [clientId, siteId, pageId]);
    }
    return pageScore(tx, site, pageId, roleOn(access, clientId!));
  });
}

export const readinessRoutes: Route[] = [
  ["/internal/readiness/report", getReport],
  ["/internal/readiness/check-now", checkNow],
  ["/internal/readiness/page", getPageScore],
  ["/internal/readiness/watch", watch],
];
