// The AI-referral rollups (W5-D), one day at a time, whole, from facts:
//
//   logs   rollup.referral_page_day from facts.log_requests (kind
//          ai_referral): landings per page × platform, from the same origin
//          the crawler rollup reads that day (the cPanel archive for days its
//          files cover whole, else the collector: contract C13), in the
//          site's timezone. Coverage is the logs source's own (logs.ts).
//   ga4    rollup.referral_page_day (sessions, engaged sessions, key events
//          per landing page × platform), rollup.traffic_total_day (every
//          session: the share's denominator), rollup.referral_event_day (key
//          events per event name) and the ga4 coverage, from facts.ga4_rows
//          of the site's current GA4 connection (the live one, else the last
//          one), on GA4's dates (the property's timezone).
//
// GA4 coverage per date: final once a pull taken 48 hours after the date's
// end covered it (GA4 has stopped filling it in; key events can still move
// for 14 days, which the query API draws as partial); partial when only
// earlier pulls did; a gap with why otherwise.

import type { Tx } from "../tenant.ts";
import type { Coverage } from "./crawl.ts";

export const REFERRAL_ROLLUP_VERSION = "referral_page_day@1";

type Site = { clientId: string; siteId: string; timezone: string };

/** One local day of the logs' AI-referred landings, from the origin the day's crawler rollup used. */
export async function recomputeLogsReferrals(tx: Tx, site: Site, day: string, bounds: { start: Date; end: Date }, fromArchive: boolean): Promise<void> {
  await tx.query("delete from rollup.referral_page_day where client_id = $1 and site_id = $2 and source = 'logs' and day = $3", [site.clientId, site.siteId, day]);
  await tx.query(
    `insert into rollup.referral_page_day (client_id, site_id, source, day, page_id, platform_id, visits, deriver_version)
     select f.client_id, f.site_id, 'logs', $3::date, f.page_id, f.referrer_platform, count(*), $7
       from facts.log_requests f
      where f.client_id = $1 and f.site_id = $2 and f.ts >= $4 and f.ts < $5 and f.kind = 'ai_referral' and f.origin = $6
      group by 1, 2, 5, 6`,
    [site.clientId, site.siteId, day, bounds.start, bounds.end, fromArchive ? "archive" : "collector", REFERRAL_ROLLUP_VERSION],
  );
}

/** The site's GA4 connection whose rows count: the live one, else the most recent. */
export async function currentGa4Connection(tx: Tx, site: { clientId: string; siteId: string }): Promise<{ connectionId: string; timeZone: string; status: string; live: boolean; createdAt: Date | null } | null> {
  const { rows } = await tx.query<{ connection_id: string; time_zone: string; status: string; live: boolean; property_created_at: Date | null }>(
    `select c.connection_id, g.time_zone, c.status, c.disconnected_at is null as live, g.property_created_at
       from core.connections c join core.ga4_connections g on g.client_id = c.client_id and g.connection_id = c.connection_id
      where c.client_id = $1 and c.site_id = $2 and c.source = 'ga4'
      order by (c.disconnected_at is null) desc, c.created_at desc limit 1`,
    [site.clientId, site.siteId],
  );
  const r = rows[0];
  return r ? { connectionId: r.connection_id, timeZone: r.time_zone, status: r.status, live: r.live, createdAt: r.property_created_at } : null;
}

const BROKEN: Record<string, string> = {
  token_expired: "token_expired",
  reauth_required: "token_expired",
  insufficient_scope: "token_expired",
  paused_by_user: "paused",
  rate_limited: "quota_exceeded",
};

/** One GA4 date's coverage from the windows pulled over it (keyed by UTC midnights, sync.ts). */
async function ga4Coverage(tx: Tx, site: Site, connection: { connectionId: string; timeZone: string; status: string; live: boolean; createdAt: Date | null }, day: string, now: Date): Promise<Coverage> {
  const { rows } = await tx.query<{ done: Date | null; failed: boolean; pending: boolean; settled_after: Date; day_start: Date }>(
    `select max(w.updated_at) filter (where w.status = 'done') as done,
            bool_or(w.status = 'failed') as failed,
            bool_or(w.status = 'pending') as pending,
            (($3::date + 1)::timestamp at time zone $4) + interval '48 hours' as settled_after,
            ($3::date)::timestamp at time zone $4 as day_start
       from ops.sync_windows w
      where w.client_id = $1 and w.connection_id = $2 and w.window_from <= ($3::date)::timestamp at time zone 'UTC'
        and w.window_to > ($3::date)::timestamp at time zone 'UTC'`,
    [site.clientId, connection.connectionId, day, connection.timeZone],
  );
  const r = rows[0]!;
  if (r.done) return { state: r.done >= r.settled_after ? "final" : "partial", reason: null };
  if (r.day_start > now) return { state: "gap", reason: "source_delay" };
  if (connection.createdAt && r.day_start < new Date(connection.createdAt.getTime() - 86_400_000)) return { state: "gap", reason: "before_history" };
  if (!connection.live) return { state: "gap", reason: "not_connected" };
  const broken = BROKEN[connection.status];
  if (broken) return { state: "gap", reason: broken };
  if (r.failed && !r.pending) return { state: "gap", reason: "sync_failed" };
  return { state: "gap", reason: "source_delay" };
}

/** One GA4 date of the site: its referral, total and key-event rollups and its coverage. */
export async function recomputeGa4Day(tx: Tx, site: Site, day: string, now = new Date()): Promise<void> {
  for (const table of ["rollup.referral_page_day", "rollup.traffic_total_day", "rollup.referral_event_day"]) {
    await tx.query(`delete from ${table} where client_id = $1 and site_id = $2 and source = 'ga4' and day = $3`, [site.clientId, site.siteId, day]);
  }
  const connection = await currentGa4Connection(tx, site);
  if (!connection) {
    await tx.query("delete from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'ga4' and day = $3", [site.clientId, site.siteId, day]);
    return;
  }
  const params = [site.clientId, site.siteId, day, connection.connectionId, REFERRAL_ROLLUP_VERSION];
  await tx.query(
    `insert into rollup.referral_page_day
       (client_id, site_id, source, day, page_id, platform_id, visits, ai_channel_visits, engaged, key_events, thresholded, sampled, restated, deriver_version)
     select f.client_id, f.site_id, 'ga4', f.day, f.page_id, f.platform_id, sum(f.sessions), coalesce(sum(f.sessions) filter (where f.method = 'ai_channel'), 0),
            sum(f.engaged_sessions), sum(f.key_events),
            bool_or(f.thresholded), bool_or(f.sampled), bool_or(f.restated), $5
       from facts.ga4_rows f
      where f.client_id = $1 and f.site_id = $2 and f.day = $3 and f.connection_id = $4 and f.report = 'ai_landings'
      group by 1, 2, 4, 5, 6`,
    params,
  );
  await tx.query(
    `insert into rollup.traffic_total_day (client_id, site_id, source, day, sessions, key_events, thresholded, sampled, restated, deriver_version)
     select f.client_id, f.site_id, 'ga4', f.day, sum(f.sessions), sum(f.key_events), bool_or(f.thresholded), bool_or(f.sampled), bool_or(f.restated), $5
       from facts.ga4_rows f
      where f.client_id = $1 and f.site_id = $2 and f.day = $3 and f.connection_id = $4 and f.report = 'totals'
      group by 1, 2, 4`,
    params,
  );
  await tx.query(
    `insert into rollup.referral_event_day (client_id, site_id, source, day, platform_id, event_name, key_events, deriver_version)
     select f.client_id, f.site_id, 'ga4', f.day, f.platform_id, coalesce(f.event_name, '(not set)'), sum(f.key_events), $5
       from facts.ga4_rows f
      where f.client_id = $1 and f.site_id = $2 and f.day = $3 and f.connection_id = $4 and f.report = 'ai_key_events'
      group by 1, 2, 4, 5, 6`,
    params,
  );
  const coverage = await ga4Coverage(tx, site, connection, day, now);
  await tx.query(
    `insert into rollup.source_coverage_day (client_id, site_id, source, day, state, reason, deriver_version)
     values ($1, $2, 'ga4', $3, $4, $5, $6)
     on conflict (client_id, site_id, source, day) do update
       set state = excluded.state, reason = excluded.reason, deriver_version = excluded.deriver_version, computed_at = now()`,
    [site.clientId, site.siteId, day, coverage.state, coverage.reason, REFERRAL_ROLLUP_VERSION],
  );
}
