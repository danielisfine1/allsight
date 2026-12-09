// The Site Overview's rule-based blocks (uiux 05 §2.1 ② ③ ⑥): lib/data
// getAttention, getChanges and getPageMovers. Plain rules over connections,
// sync runs and rollups, each item saying what it rests on. Only complete
// days count: windows end yesterday, in the site's timezone.
//
//   attention   credentials that stopped working, history that couldn't be
//               pulled, prompts that can't run or ran out of budget, and AI
//               crawlers refused (401/402/403/429) or getting errors in the
//               last 7 days; plus the logs and budget rules in alerts/rules.ts
//   changes     per platform, last 7 days against the 7 before: crawler
//               requests that moved by 30% or more (on 20 or more), and
//               mention or citation rates that differ significantly
//               (two-proportion test; at least 10 runs each side); plus
//               decisions logged in the week. Through the analytics query, so
//               the numbers are the charts' numbers.
//   movers      pages whose AI-crawler requests or citations moved most over
//               the screen's range against its compare period (by default
//               the last 28 complete days against the 28 before)

import { systemAttention } from "../alerts/rules.ts";
import { budgetNow } from "../answers/budget.ts";
import { invalid, uuid, type Body } from "../http.ts";
import { PLATFORMS } from "../reference.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import type { AttentionItem, ChangeItem, Filter, PageMove, PlatformId, Series } from "./contract.ts";
import { addDays, diffDays, isIsoDate } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import { folderClause, runQuery } from "./query.ts";
import { crawlerProvenance, crawlerSource, siteInfo, sourceStatuses, type SiteInfo } from "./sources.ts";
import { proportionsDiffer } from "./stats.ts";

const platformName = (id: string) => PLATFORMS.find((p) => p.id === id)?.name ?? id;
const count = (n: number) => new Intl.NumberFormat("en-US").format(Math.round(n));
const percent = (x: number) => `${Math.round(Math.abs(x) * 100)}%`;

function filtersOf(body: Body): Filter[] {
  const filters = body.filters ?? [];
  if (!Array.isArray(filters)) throw invalid("filters must be a list of { dim, op, values }.");
  for (const f of filters as Filter[]) {
    if (!f || !["platform", "folder", "country", "device"].includes(f.dim) || (f.op !== "in" && f.op !== "not_in") || !Array.isArray(f.values)) {
      throw invalid("Each filter is { dim, op: in | not_in, values: [...] }.");
    }
  }
  return filters as Filter[];
}

/** Does an item about this platform (and path) survive the filters? Unknowns pass. */
function keeps(filters: Filter[], platform?: string, path?: string): boolean {
  return filters.every((f) => {
    const value = f.dim === "platform" ? platform : f.dim === "folder" ? path : undefined;
    if (value === undefined) return true;
    const hit = f.values.some((v) => (f.dim === "folder" ? `${value}/`.startsWith(v.replace(/\/?$/, "/")) || v === "/" : value === v));
    return f.op === "in" ? hit : !hit;
  });
}

// ② Needs attention ---------------------------------------------------------

/** A site's attention items, worst first: the Overview's ② and what alerts.evaluate records (alerts/evaluate.ts). */
export async function attention(tx: Tx, site: SiteInfo): Promise<AttentionItem[]> {
  const items: AttentionItem[] = [];
  const statuses = await sourceStatuses(tx, site);
  const cf = statuses.cloudflare;
  if (["token_expired", "reauth_required", "insufficient_scope"].includes(cf.status)) {
    items.push({
      id: "att_cloudflare_access",
      severity: "critical",
      title: "Cloudflare access stopped working",
      evidence: `${cf.note ?? "Cloudflare refused the stored token."} Crawler numbers stop updating until it is fixed; the missing days show as gaps, not zeros.`,
      provenance: "measured",
      actions: [{ label: "Reconnect Cloudflare", section: "setup/sources" }],
    });
  }
  const { rows: runs } = await tx.query<{ windows_failed: number; windows_total: number; error: string | null }>(
    `select r.windows_failed, r.windows_total, r.error from ops.sync_runs r
       join core.connections c on c.client_id = r.client_id and c.connection_id = r.connection_id
      where r.client_id = $1 and c.site_id = $2 and c.source = 'cloudflare' and c.disconnected_at is null and r.kind = 'backfill' and r.status <> 'running'
      order by r.started_at desc limit 1`,
    [site.clientId, site.siteId],
  );
  if (runs[0]?.windows_failed) {
    items.push({
      id: "att_cloudflare_backfill",
      severity: "serious",
      title: `${runs[0].windows_failed} of ${runs[0].windows_total} days of Cloudflare history couldn't be pulled`,
      evidence: `Those days show as gaps on the crawler charts. Last error: ${runs[0].error ?? "unknown"}.`,
      provenance: "measured",
      actions: [{ label: "View the connection", section: "setup/sources" }],
    });
  }
  // W5-D: GA4 stopped reading (the Google account's access ended, or it lost the property).
  const ga4 = statuses.ga4;
  if (["token_expired", "reauth_required", "insufficient_scope"].includes(ga4.status)) {
    items.push({
      id: "att_ga4_access",
      severity: "serious",
      title: "Google Analytics access stopped working",
      evidence: `${ga4.note ?? "Google refused AllSight's access."} AI-referred sessions and key events from GA4 stop updating until someone connects again; the missing days are pulled then.`,
      provenance: "measured",
      actions: [{ label: "Connect GA4 again", section: "setup/sources/ga4" }],
    });
  }
  const answers = statuses.prompt_runs;
  if (answers.status === "provider_error") {
    items.push({ id: "att_runs_provider", severity: "serious", title: "Prompts can't run", evidence: answers.note ?? "The AI provider isn't reachable.", provenance: "measured", actions: [{ label: "See prompts", section: "prompts" }] });
  }
  if (answers.status === "budget_exhausted") {
    const budget = await budgetNow(tx, site.clientId);
    items.push({
      id: "att_runs_budget",
      severity: "serious",
      title: "This month's AI budget is used up",
      evidence: `$${budget.spentUsd.toFixed(2)} spent of $${budget.capUsd.toFixed(2)}. Prompts don't run until next month or a higher cap; those days show as gaps.`,
      provenance: "estimated",
      actions: [{ label: "See prompts", section: "prompts" }],
    });
  }

  // Crawlers refused or erroring, last 7 complete days, from the site's crawler source.
  const from = addDays(site.today, -7);
  const to = addDays(site.today, -1);
  const crawl = await crawlerSource(tx, site);
  const { rows: refused } = await tx.query<{ platform_id: string; blocked: string; total: string; path: string }>(
    `select r.platform_id, sum(r.requests) filter (where r.blocked) as blocked, sum(r.requests) as total,
            (array_agg(p.path order by r.requests desc) filter (where r.blocked))[1] as path
       from rollup.crawl_page_day r join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
      where r.client_id = $1 and r.site_id = $2 and r.source = $5 and r.verification <> 'failed' and r.day between $3 and $4
      group by r.platform_id having sum(r.requests) filter (where r.blocked) > 0
      order by 2 desc limit 2`,
    [site.clientId, site.siteId, from, to, crawl],
  );
  for (const r of refused) {
    if (!isUiPlatform(r.platform_id)) continue;
    const share = Number(r.blocked) / Number(r.total);
    items.push({
      id: `att_refused_${r.platform_id}`,
      severity: share >= 0.5 ? "serious" : "warning",
      title: `${platformName(r.platform_id)}'s crawlers were refused ${count(Number(r.blocked))} times`,
      evidence: `${count(Number(r.blocked))} of ${count(Number(r.total))} requests in the last 7 days got 401, 402, 403 or 429, most often on ${r.path}. If that isn't on purpose, ${platformName(r.platform_id)} can't read those pages.`,
      provenance: crawlerProvenance(crawl),
      actions: [
        { label: "See crawlers", section: `crawlers?platform=${r.platform_id}` },
        { label: "Which pages?", section: "pages?seg=blocked" },
      ],
    });
  }
  const { rows: errors } = await tx.query<{ status_class: string; pages: number; requests: string; path: string; crawler_id: string }>(
    `select r.status_class, count(distinct r.page_id)::int as pages, sum(r.requests) as requests,
            (array_agg(p.path order by r.requests desc))[1] as path, (array_agg(r.crawler_id order by r.requests desc))[1] as crawler_id
       from rollup.crawl_page_day r join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
      where r.client_id = $1 and r.site_id = $2 and r.source = $5 and r.verification <> 'failed' and r.day between $3 and $4
        and not r.blocked and r.status_class in ('4xx', '5xx')
      group by r.status_class order by r.status_class desc`,
    [site.clientId, site.siteId, from, to, crawl],
  );
  for (const e of errors) {
    items.push({
      id: `att_errors_${e.status_class}`,
      severity: e.status_class === "5xx" ? "serious" : "warning",
      title: `${e.pages} ${e.pages === 1 ? "page returns" : "pages return"} ${e.status_class === "5xx" ? "server errors" : "errors"} to AI crawlers`,
      evidence: `${count(Number(e.requests))} crawler requests in the last 7 days got a ${e.status_class}, most often ${e.crawler_id.split(".")[1]} on ${e.path}.`,
      provenance: crawlerProvenance(crawl),
      actions: [{ label: "See pages", section: "pages?seg=errors" }],
    });
  }
  const unseen = await aiCrawlersUnseen(tx, site);
  if (unseen) items.push(unseen);
  items.push(...(await systemAttention(tx, site.clientId, statuses)));
  const rank = { critical: 0, serious: 1, warning: 2 };
  return items.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

// An in-site collector that clearly works (it sees search engines and people
// from AI assistants) but has never seen an AI crawler: something before the
// page is turning them away. On Brilliant Directories that is the hosting's
// AI-crawler rate limit, which answers 403 before PHP runs, where the widget
// can't see it (bd-agentic-dev-kit CRAWLER_THROTTLE_403.md). An inference, so
// `estimated`; once the cPanel archive is in, the refused-crawlers rule above
// says it with measured numbers instead.
const BD_GRACE_HOURS = 6;
/** Sooner on BD when the evidence is already plain: this many other visits in this many hours. */
const BD_EARLY_VISITS = 5;
const BD_EARLY_HOURS = 2;
const OTHER_GRACE_HOURS = 72;

export type UnseenFacts = { first_seen: Date | null; other: number; ai: number; bd: boolean; archive: boolean };

async function aiCrawlersUnseen(tx: Tx, site: SiteInfo): Promise<AttentionItem | null> {
  const { rows } = await tx.query<UnseenFacts>(
    `select min(e.received_at) as first_seen,
            count(*) filter (where e.kind <> 'test')::int as other,
            (select count(*)::int from facts.log_requests f join ref.crawlers c on c.crawler_id = f.crawler_id
              where f.client_id = $1 and f.site_id = $2 and f.kind = 'crawler' and f.verification <> 'failed'
                and f.ts > now() - interval '7 days'
                and not (c.platform_id in ('google', 'microsoft') and c.purpose = 'search_index')) as ai,
            coalesce(bool_or(e.collector = 'bd-widget'), false) as bd,
            exists (select 1 from core.connections k where k.client_id = $1 and k.site_id = $2 and k.source = 'logs' and k.credential_kind = 'ftp_password' and k.disconnected_at is null) as archive
       from raw.ingest_events e
      where e.client_id = $1 and e.site_id = $2 and e.received_at > now() - interval '7 days'`,
    [site.clientId, site.siteId],
  );
  return rows[0] ? unseenNotice(rows[0]) : null;
}

/** The notice for a working collector that has seen no AI crawler, or null. */
export function unseenNotice(r: UnseenFacts, now = new Date()): AttentionItem | null {
  if (!r.first_seen || r.other === 0 || r.ai > 0) return null;
  const hours = (now.getTime() - r.first_seen.getTime()) / 3_600_000;
  const early = r.bd && hours >= BD_EARLY_HOURS && r.other >= BD_EARLY_VISITS;
  if (!early && hours < (r.bd ? BD_GRACE_HOURS : OTHER_GRACE_HOURS)) return null;
  const since = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(r.first_seen);
  const seen = `it has seen ${count(r.other)} other ${r.other === 1 ? "visit" : "visits"} since ${since}, from search engines and people arriving from AI assistants`;
  if (r.bd) {
    return {
      id: "att_ai_crawlers_unseen",
      severity: "serious",
      title: "Your website may be blocking AI crawlers",
      evidence: `AllSight's widget is working: ${seen}. But it hasn't seen a single request from ChatGPT, Claude, Perplexity or another AI crawler. Brilliant Directories' standard hosting rate-limits AI crawlers and answers many of their requests with 403 before the page loads, where the widget can't see them; BD's Enhanced Hosting add-on lifts the limit.${r.archive ? "" : " Connect the site's server log archive to measure how many are refused."}`,
      provenance: "estimated",
      actions: r.archive
        ? [{ label: "See crawlers", section: "crawlers" }]
        : [
            { label: "Connect the log archive", section: "setup/sources/logs" },
            { label: "See crawlers", section: "crawlers" },
          ],
    };
  }
  return {
    id: "att_ai_crawlers_unseen",
    severity: "warning",
    title: "No AI crawler has reached your site yet",
    evidence: `The collector is working: ${seen}. But it hasn't seen ChatGPT, Claude, Perplexity or another AI crawler in ${Math.floor(hours / 24)} days. Something in front of the site (a firewall, bot protection, a CDN rule, robots.txt) may be turning them away, or they haven't visited yet.`,
    provenance: "estimated",
    actions: [{ label: "See crawlers", section: "crawlers" }],
  };
}

export async function getAttention(body: Body): Promise<AttentionItem[]> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => attention(tx, await siteInfo(tx, clientId!, siteId)), { snapshot: true });
}

// ③ What changed --------------------------------------------------------------

function sumPoints(points: Series["points"]) {
  return points.filter((p) => !p.partial).reduce((s, p) => ({ v: s.v + p.v, k: s.k + (p.k ?? 0), n: s.n + (p.n ?? 0) }), { v: 0, k: 0, n: 0 });
}

export async function getChanges(body: Body): Promise<ChangeItem[]> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const filters = filtersOf(body);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const site = await siteInfo(tx, clientId!, siteId);
    const result = await runQuery(tx, site, {
      scope: { siteIds: [siteId] },
      metrics: ["crawler_requests", "mention_rate", "citation_rate"],
      breakdown: ["platform"],
      filters,
      range: { from: addDays(site.today, -7), to: addDays(site.today, -1), tz: "site" },
      compare: { mode: "previous_period" },
      grain: "day",
      unsupported: "ignore_and_flag",
    });
    const items: ChangeItem[] = [];
    for (const s of result.series) {
      if (!("platform" in s.key) || !s.key.platform || !s.compare) continue;
      const platform = s.key.platform as PlatformId;
      const name = platformName(platform);
      const now = sumPoints(s.points);
      const then = sumPoints(s.compare.points);
      if (s.metric === "crawler_requests") {
        if (Math.max(now.v, then.v) < 20 || then.v === 0 || Math.abs(now.v - then.v) / then.v < 0.3) continue;
        const up = now.v > then.v;
        items.push({
          id: `chg_crawl_${platform}`,
          direction: up ? "up" : "down",
          text: `${name}'s crawlers made ${percent((now.v - then.v) / then.v)} ${up ? "more" : "fewer"} requests: ${count(then.v)} → ${count(now.v)} in the last 7 days`,
          provenance: s.provenance,
          metric: "crawler_requests",
          platform,
          target: { chart: "crawler_requests", platform },
        });
      } else {
        if (now.n < 10 || then.n < 10 || !proportionsDiffer(now.k, now.n, then.k, then.n)) continue;
        const up = now.k / now.n > then.k / then.n;
        const what = s.metric === "mention_rate" ? "names you" : "cites your pages";
        items.push({
          id: `chg_${s.metric}_${platform}`,
          direction: up ? "up" : "down",
          text: `${name} ${what} ${up ? "more" : "less"} often: ${then.k} of ${then.n} → ${now.k} of ${now.n} runs in the last 7 days`,
          provenance: "sampled",
          significant: true,
          metric: s.metric,
          platform,
          target: { chart: s.metric },
        });
      }
    }
    const { rows } = await tx.query<{ n: number }>(
      "select count(*)::int as n from core.decisions where client_id = $1 and site_id = $2 and deleted_at is null and occurred_at >= now() - interval '7 days'",
      [clientId, siteId],
    );
    if (rows[0]!.n) {
      items.push({ id: "chg_decisions", direction: "decision", text: `${rows[0]!.n} ${rows[0]!.n === 1 ? "change" : "changes"} logged in the last 7 days`, target: { section: "decisions" } });
    }
    return items.filter((i) => keeps(filters, i.platform));
  }, { snapshot: true });
}

// ⑥ Pages that moved -----------------------------------------------------------

type Window = { from: string; to: string };

function windowOf(value: unknown, field: string): Window | null {
  if (value === undefined || value === null) return null;
  const w = value as { from?: unknown; to?: unknown };
  if (!isIsoDate(w.from) || !isIsoDate(w.to) || w.from > w.to) throw invalid(`${field} must be { from, to } dates, from first.`);
  return { from: w.from, to: w.to };
}

/**
 * The windows pages are compared over: the screen's range (default the last
 * 28 days) and its compare period (default the same length just before),
 * complete days only. When today is cut from the range, the compare period
 * loses as many days at its end, so both sides have the same length.
 */
export function moverWindows(today: string, range: Window | null, compare: Window | null): { cur: Window; prev: Window } | null {
  const yesterday = addDays(today, -1);
  const asked = range ?? { from: addDays(today, -28), to: yesterday };
  const cut = asked.to > yesterday ? diffDays(yesterday, asked.to) : 0;
  const cur = { from: asked.from, to: addDays(asked.to, -cut) };
  if (cur.to < cur.from) return null;
  const days = diffDays(cur.from, cur.to) + 1;
  const prev = compare ? { from: compare.from, to: addDays(compare.to, -cut) } : { from: addDays(cur.from, -days), to: addDays(cur.from, -1) };
  return prev.to < prev.from ? null : { cur, prev };
}

/** POST /internal/overview/movers { userId, siteId, filters, range?, compare? } → PageMove[]. */
export async function getPageMovers(body: Body): Promise<PageMove[]> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const filters = filtersOf(body);
  const range = windowOf(body.range, "range");
  const compare = windowOf(body.compare, "compare");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const site = await siteInfo(tx, clientId!, siteId);
    const windows = moverWindows(site.today, range, compare);
    if (!windows) return [];
    const { cur, prev } = windows;
    const platformIn = filters.filter((f) => f.dim === "platform" && f.op === "in").flatMap((f) => f.values);
    const platformOut = filters.filter((f) => f.dim === "platform" && f.op === "not_in").flatMap((f) => f.values);
    const moves: PageMove[] = [];

    // Crawler requests: only when the crawler source covered most of both windows, or "moved" would mean "we weren't looking".
    const crawl = await crawlerSource(tx, site);
    const { rows: coverage } = await tx.query<{ cur: number; prev: number }>(
      `select count(*) filter (where day between $3 and $4)::int as cur, count(*) filter (where day between $5 and $6)::int as prev
         from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $7 and state <> 'gap'`,
      [clientId, siteId, cur.from, cur.to, prev.from, prev.to, crawl],
    );
    const half = (w: Window) => Math.max(1, Math.ceil((diffDays(w.from, w.to) + 1) / 2));
    if ((coverage[0]?.cur ?? 0) >= half(cur) && (coverage[0]?.prev ?? 0) >= half(prev)) {
      const params: unknown[] = [clientId, siteId, cur.from, cur.to, prev.from, prev.to, platformIn.length ? platformIn : null, platformOut.length ? platformOut : null, crawl];
      const folder = folderClause(filters, params);
      const { rows } = await tx.query<{ page_id: string; path: string; host: string; cur: string; prev: string; errors: string }>(
        `select r.page_id::text, p.path, p.host,
                coalesce(sum(r.requests) filter (where r.day between $3 and $4), 0) as cur,
                coalesce(sum(r.requests) filter (where r.day between $5 and $6), 0) as prev,
                coalesce(sum(r.requests) filter (where r.day between $3 and $4 and r.status_class in ('4xx', '5xx')), 0) as errors
           from rollup.crawl_page_day r join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
          where r.client_id = $1 and r.site_id = $2 and r.source = $9 and r.verification <> 'failed'
            and (r.day between $3 and $4 or r.day between $5 and $6)
            and ($7::text[] is null or r.platform_id = any($7)) and ($8::text[] is null or not r.platform_id = any($8)) ${folder}
          group by 1, 2, 3
          order by abs(coalesce(sum(r.requests) filter (where r.day between $3 and $4), 0) - coalesce(sum(r.requests) filter (where r.day between $5 and $6), 0)) desc
          limit 4`,
        params,
      );
      for (const r of rows) {
        const now = Number(r.cur);
        const then = Number(r.prev);
        if (Math.abs(now - then) < 5) continue;
        moves.push({
          pageId: r.page_id,
          path: r.host === site.primaryHost ? r.path : `${r.host}${r.path}`,
          metric: "crawler_requests",
          provenance: crawlerProvenance(crawl),
          value: now,
          delta: { abs: now - then, pct: then ? (now - then) / then : null },
          ...(Number(r.errors) > now / 2 && now > 0 ? { note: { text: "errors to AI crawlers", severity: "warning" as const } } : {}),
        });
      }
    }

    const params: unknown[] = [clientId, siteId, cur.from, cur.to, prev.from, prev.to, platformIn.length ? platformIn : null, platformOut.length ? platformOut : null];
    const folder = folderClause(filters, params);
    const { rows: cited } = await tx.query<{ page_id: string; path: string; host: string; cur: string; prev: string }>(
      `select c.page_id::text, p.path, p.host,
              coalesce(sum(c.citations) filter (where c.day between $3 and $4), 0) as cur, coalesce(sum(c.citations) filter (where c.day between $5 and $6), 0) as prev
         from rollup.citation_page_day c join core.pages p on p.client_id = c.client_id and p.site_id = c.site_id and p.page_id = c.page_id
        where c.client_id = $1 and c.site_id = $2 and (c.day between $3 and $4 or c.day between $5 and $6)
          and ($7::text[] is null or c.platform_id = any($7)) and ($8::text[] is null or not c.platform_id = any($8)) ${folder}
        group by 1, 2, 3
        order by abs(coalesce(sum(c.citations) filter (where c.day between $3 and $4), 0) - coalesce(sum(c.citations) filter (where c.day between $5 and $6), 0)) desc
        limit 2`,
      params,
    );
    for (const r of cited) {
      const now = Number(r.cur);
      const then = Number(r.prev);
      if (Math.abs(now - then) < 2) continue;
      moves.push({
        pageId: r.page_id,
        path: r.host === site.primaryHost ? r.path : `${r.host}${r.path}`,
        metric: "citations",
        provenance: "sampled",
        value: now,
        delta: { abs: now - then, pct: then ? (now - then) / then : null },
      });
    }
    return moves;
  }, { snapshot: true });
}
