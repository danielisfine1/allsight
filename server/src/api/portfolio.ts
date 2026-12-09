// The portfolio (uiux 05 §2.4, 04 B1): every site of an organization at a
// glance, sorted by what needs attention first. POST /internal/portfolio
// { userId, organizationId } → Portfolio.
//
// Built to stay fast for a few hundred sites: one query per metric across
// all the organization's sites the user can see, never one per site. Each
// site's numbers cover its own window, in its own timezone (the last 28
// complete days, or through today while its data is under 7 days old, D27),
// passed to the queries as arrays and joined with unnest.
//
//   crawled    pages and requests from the site's crawler source (its logs
//              once they hold a day, else Cloudflare: sources.ts
//              crawlerSource), verified and unverified crawlers, the 28 days
//              before when the source covered at least half of them
//   answers    prompt runs that mention the brand / cite the site, k of n
//   referred   AI-referred visits from the site's primary traffic source
//              (W5-D, api/traffic.ts referredForSites: logs' landings,
//              measured, or GA4's sessions, reported), over its window
//   collector  receiving / silent / never seen (ingest/status.ts
//              collectorHealth), and the last 24 hours' accepted events
//   alerts     what alerts.evaluate recorded: open, unread by this user, the
//              worst one (alerts/evaluate.ts runs the Overview's rules)

import { RequestError, uuid, type Body, type Route } from "../http.ts";
import { collectorHealth } from "../ingest/status.ts";
import { withTenant, type Access, type Tx } from "../tenant.ts";
import type { AttentionItem, IsoDate, Portfolio, PortfolioSite, SourceState } from "./contract.ts";
import { addDays, todayIn } from "./dates.ts";
import { crawlerProvenance, type CrawlerSource } from "./sources.ts";
import { referredForSites } from "./traffic.ts";

/** Under this many days of history, the window runs through today (D27, lib/url-state.ts AUTO_TODAY_DAYS). */
const AUTO_TODAY_DAYS = 7;
const WINDOW_DAYS = 28;
const RANK: Record<AttentionItem["severity"], number> = { critical: 0, serious: 1, warning: 2 };

type SiteRow = { client_id: string; site_id: string; timezone: string; host: string };
type Window = { siteId: string; source: CrawlerSource; from: IsoDate; to: IsoDate; prevFrom: IsoDate; prevTo: IsoDate; includesToday: boolean };

/** A site's window and the 28 days before it. */
export function portfolioWindow(today: IsoDate, earliest: IsoDate | null): Omit<Window, "siteId" | "source"> {
  const young = !earliest || (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${earliest}T00:00:00Z`)) / 86_400_000 < AUTO_TODAY_DAYS;
  const to = young ? today : addDays(today, -1);
  const from = addDays(to, -(WINDOW_DAYS - 1));
  return { from, to, prevFrom: addDays(from, -WINDOW_DAYS), prevTo: addDays(from, -1), includesToday: young };
}

/** Worst open alert first, then the biggest crawler drop, then by name. */
export function attentionOrder(a: PortfolioSite, b: PortfolioSite): number {
  const rank = (s: PortfolioSite) => (s.alerts.top ? RANK[s.alerts.top.severity] : 3);
  const drop = (s: PortfolioSite) => (s.crawled && s.crawled.previousRequests !== null ? s.crawled.requests - s.crawled.previousRequests : 0);
  return rank(a) - rank(b) || drop(a) - drop(b) || a.primaryHost.localeCompare(b.primaryHost);
}

/** The clients of the organization the user can see (staff or a client's own user); 404 when none, as for an organization they can't see. */
export function organizationClients(access: Pick<Access, "organizations" | "clients">, organizationId: string): string[] {
  const ids = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
  // Staff of an agency with no clients yet see an empty portfolio.
  if (!ids.length && !access.organizations.has(organizationId)) throw new RequestError(404, "not_found", "No such organization, or you don't have access to it.");
  return ids;
}

async function build(tx: Tx, userId: string, clientIds: string[], now: Date): Promise<Portfolio> {
  const { rows: sites } = await tx.query<SiteRow>(
    `select s.client_id, s.site_id, s.timezone, h.host
       from core.sites s
       join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.is_primary and h.archived_at is null
      where s.client_id = any($1) and s.archived_at is null`,
    [clientIds],
  );
  if (!sites.length) return { sites: [], checkedAt: null };

  // Where each site's history starts, per source: picks the crawler source and the window.
  const { rows: history } = await tx.query<{ site_id: string; source: string; history_from: string }>(
    `select site_id, source, min(day)::text as history_from from rollup.source_coverage_day
      where client_id = any($1) and source in ('logs', 'cloudflare') and state <> 'gap' group by 1, 2
     union all
     select site_id, 'prompt_runs', min(day)::text from rollup.answer_day where client_id = any($1) and runs > 0 group by 1`,
    [clientIds],
  );
  const historyOf = new Map<string, Map<string, IsoDate>>();
  for (const h of history) {
    if (!historyOf.has(h.site_id)) historyOf.set(h.site_id, new Map());
    historyOf.get(h.site_id)!.set(h.source, h.history_from);
  }
  const windows: Window[] = sites.map((s) => {
    const h = historyOf.get(s.site_id) ?? new Map<string, IsoDate>();
    const earliest = [...h.values()].sort()[0] ?? null;
    return { siteId: s.site_id, source: h.has("logs") ? "logs" : "cloudflare", ...portfolioWindow(todayIn(s.timezone, now), earliest) };
  });
  const w = [
    clientIds,
    windows.map((x) => x.siteId),
    windows.map((x) => x.source),
    windows.map((x) => x.from),
    windows.map((x) => x.to),
    windows.map((x) => x.prevFrom),
    windows.map((x) => x.prevTo),
  ];
  const W = "unnest($2::uuid[], $3::text[], $4::date[], $5::date[], $6::date[], $7::date[]) as w(site_id, source, cf, ct, pf, pt)";

  const [crawl, coverage, answers, keys, events, archives, alerts, decisions, checks] = await Promise.all([
    tx.query<{ site_id: string; requests: string; pages: number; prev: string }>(
      `select w.site_id,
              coalesce(sum(r.requests) filter (where r.day between w.cf and w.ct), 0) as requests,
              (count(distinct r.page_id) filter (where r.day between w.cf and w.ct and r.requests > 0))::int as pages,
              coalesce(sum(r.requests) filter (where r.day between w.pf and w.pt), 0) as prev
         from ${W}
         join rollup.crawl_page_day r on r.client_id = any($1) and r.site_id = w.site_id and r.source = w.source
                                      and r.verification <> 'failed' and r.day between w.pf and w.ct
        group by 1`,
      w,
    ),
    tx.query<{ site_id: string; cur: number; prev: number }>(
      `select w.site_id, (count(*) filter (where c.day between w.cf and w.ct))::int as cur, (count(*) filter (where c.day between w.pf and w.pt))::int as prev
         from ${W}
         join rollup.source_coverage_day c on c.client_id = any($1) and c.site_id = w.site_id and c.source = w.source
                                           and c.state <> 'gap' and c.day between w.pf and w.ct
        group by 1`,
      w,
    ),
    tx.query<{ site_id: string; runs: number; mentioned: number; cited: number; prev_runs: number; prev_mentioned: number }>(
      `select w.site_id,
              coalesce(sum(a.runs) filter (where a.day between w.cf and w.ct), 0)::int as runs,
              coalesce(sum(a.mentioned) filter (where a.day between w.cf and w.ct), 0)::int as mentioned,
              coalesce(sum(a.cited) filter (where a.day between w.cf and w.ct), 0)::int as cited,
              coalesce(sum(a.runs) filter (where a.day between w.pf and w.pt), 0)::int as prev_runs,
              coalesce(sum(a.mentioned) filter (where a.day between w.pf and w.pt), 0)::int as prev_mentioned
         from ${W}
         join rollup.answer_day a on a.client_id = any($1) and a.site_id = w.site_id and a.day between w.pf and w.ct
        group by 1`,
      w,
    ),
    tx.query<{
      site_id: string;
      last_used_at: Date | null;
      last_test_at: Date | null;
      revoked_at: Date | null;
      last_collector: string | null;
      last_collector_version: string | null;
      last_collector_platform: string | null;
    }>(
      `select site_id, last_used_at, last_test_at, revoked_at, last_collector, last_collector_version, last_collector_platform
         from core.ingest_keys where client_id = any($1)`,
      [clientIds],
    ),
    tx.query<{ site_id: string; accepted: number }>(
      "select site_id, sum(accepted)::int as accepted from ops.ingest_counters where client_id = any($1) and hour >= $2::timestamptz - interval '24 hours' group by 1",
      [clientIds, now],
    ),
    tx.query<{ site_id: string; status: SourceState; last_sync_at: Date | null }>(
      `select distinct on (site_id) site_id, status, last_sync_at from core.connections
        where client_id = any($1) and source = 'logs' and credential_kind = 'ftp_password' and disconnected_at is null
        order by site_id, created_at desc`,
      [clientIds],
    ),
    tx.query<{
      site_id: string;
      open: number;
      unread: number;
      alert_id: string;
      severity: AttentionItem["severity"];
      title: string;
      evidence: string;
      actions: AttentionItem["actions"];
      first_seen_at: Date;
    }>(
      `select distinct on (a.site_id) a.site_id,
              (count(*) over (partition by a.site_id))::int as open,
              (count(*) filter (where r.alert_id is null) over (partition by a.site_id))::int as unread,
              a.alert_id, a.severity, a.title, a.evidence, a.actions, a.first_seen_at
         from core.alerts a
         left join core.alert_reads r on r.client_id = a.client_id and r.alert_id = a.alert_id and r.user_id = $2
        where a.client_id = any($1) and a.resolved_at is null
        order by a.site_id, array_position(array['critical', 'serious', 'warning'], a.severity), a.first_seen_at desc`,
      [clientIds, userId],
    ),
    tx.query<{ site_id: string; title: string; occurred_at: Date }>(
      `select distinct on (site_id) site_id, title, occurred_at from core.decisions
        where client_id = any($1) and deleted_at is null order by site_id, occurred_at desc`,
      [clientIds],
    ),
    tx.query<{ checked_at: Date | null; sites: number }>("select min(checked_at) as checked_at, count(*)::int as sites from ops.alert_checks where client_id = any($1)", [
      clientIds,
    ]),
  ]);

  const referred = await referredForSites(tx, clientIds, windows);
  const by = <T extends { site_id: string }>(rows: T[]) => new Map(rows.map((r) => [r.site_id, r]));
  const crawlBy = by(crawl.rows);
  const coverageBy = by(coverage.rows);
  const answersBy = by(answers.rows);
  const eventsBy = by(events.rows);
  const archiveBy = by(archives.rows);
  const alertsBy = by(alerts.rows);
  const decisionBy = by(decisions.rows);
  const keysBy = new Map<string, typeof keys.rows>();
  for (const k of keys.rows) keysBy.set(k.site_id, [...(keysBy.get(k.site_id) ?? []), k]);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);

  const result = sites.map((s, i): PortfolioSite => {
    const win = windows[i]!;
    const c = crawlBy.get(s.site_id);
    const cov = coverageBy.get(s.site_id);
    const hasSource = historyOf.get(s.site_id)?.has(win.source) ?? false;
    const a = answersBy.get(s.site_id);
    const health = collectorHealth(
      (keysBy.get(s.site_id) ?? []).map((k) => ({
        lastUsedAt: k.last_used_at,
        lastTestAt: k.last_test_at,
        revokedAt: k.revoked_at,
        collector: k.last_collector ? { name: k.last_collector, version: k.last_collector_version, platform: k.last_collector_platform } : null,
      })),
      now,
    );
    const archive = archiveBy.get(s.site_id);
    const alert = alertsBy.get(s.site_id);
    const decision = decisionBy.get(s.site_id);
    return {
      siteId: s.site_id,
      clientId: s.client_id,
      primaryHost: s.host,
      window: { from: win.from, to: win.to, includesToday: win.includesToday },
      crawled: hasSource
        ? {
            pages: c?.pages ?? 0,
            requests: Number(c?.requests ?? 0),
            // "Moved" only when the source was looking for most of the 28 days before.
            previousRequests: (cov?.prev ?? 0) >= WINDOW_DAYS / 2 ? Number(c?.prev ?? 0) : null,
            source: win.source,
            provenance: crawlerProvenance(win.source),
          }
        : null,
      answers: a && a.runs > 0 ? { mentioned: a.mentioned, cited: a.cited, runs: a.runs, previous: a.prev_runs > 0 ? { mentioned: a.prev_mentioned, runs: a.prev_runs } : null } : null,
      referred: referred.get(s.site_id) ?? { available: false, reason: "No traffic source holds AI-referred visits for this site yet." },
      collector: { state: health.state, label: health.label, lastEventAt: iso(health.lastEventAt), eventsLast24h: eventsBy.get(s.site_id)?.accepted ?? 0 },
      archive: archive ? { status: archive.status, lastPullAt: iso(archive.last_sync_at) } : null,
      alerts: {
        open: alert?.open ?? 0,
        unread: alert?.unread ?? 0,
        top: alert
          ? { id: alert.alert_id, severity: alert.severity, title: alert.title, evidence: alert.evidence, actions: alert.actions, firstSeenAt: alert.first_seen_at.toISOString() }
          : null,
      },
      lastDecision: decision ? { title: decision.title, occurredAt: decision.occurred_at.toISOString() } : null,
    };
  });
  const checked = checks.rows[0];
  return { sites: result.sort(attentionOrder), checkedAt: checked?.sites ? iso(checked.checked_at) : null };
}

/** POST /internal/portfolio { userId, organizationId } → Portfolio */
export async function getPortfolio(body: Body, now = new Date()): Promise<Portfolio> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  return withTenant(
    userId,
    { all: true },
    async (tx, { access }) => {
      return build(tx, userId, organizationClients(access, organizationId), now);
    },
    { snapshot: true },
  );
}

export const portfolioRoutes: Route[] = [["/internal/portfolio", (body) => getPortfolio(body)]];
