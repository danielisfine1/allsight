// The crawler rollup and coverage for server-side logs (source logs,
// measured), one local day at a time, whole, from facts.log_requests. Two
// origins can hold the same requests, and they are never added up (contract
// C5, C13, D23):
//
//   archive    a site's cPanel archive: the complete record. Used for every
//              day its files cover whole (ops.archive_files).
//   collector  the BD widget or @allsight/next, as events arrive. Used for
//              the days the archive doesn't cover (yet): the BD widget sees
//              rendered pages only (not LiteSpeed's 403s, static files or
//              .htaccess redirects), so those days stay partial while an
//              archive is expected to replace them.
//
// Coverage per day:
//   final    the archive covers it; or it is over, the collector was alive
//            (events that day, or after it), and no archive is coming
//   partial  still open, or collector-only while an archive pull is due
//   gap      collector_outage: a key existed but nothing arrived during or
//            after the day; before_history: no key or archive yet
// Failed crawler verifications (a spoofed user agent) are kept in the
// rollup under verification failed; the query API leaves them out.

import type { Tx } from "../tenant.ts";
import { CRAWL_ROLLUP_VERSION, dayBounds, type Coverage } from "./crawl.ts";
import { recomputeLogsReferrals } from "./referrals.ts";

type Site = { clientId: string; siteId: string; timezone: string };

/** Does the union of the site's archive files cover [start, end) whole? */
export async function archiveCovers(tx: Tx, site: Site, bounds: { start: Date; end: Date }): Promise<boolean> {
  const { rows } = await tx.query<{ covers_from: Date; covers_to: Date }>(
    `select f.covers_from, f.covers_to from ops.archive_files f
       join core.connections c on c.client_id = f.client_id and c.connection_id = f.connection_id
      where f.client_id = $1 and c.site_id = $2 and f.status = 'done' and f.covers_from < $4 and f.covers_to >= $3
      order by f.covers_from`,
    [site.clientId, site.siteId, bounds.start, bounds.end],
  );
  let reached = bounds.start.getTime();
  for (const r of rows) {
    if (r.covers_from.getTime() > reached) break;
    reached = Math.max(reached, r.covers_to.getTime());
  }
  return reached >= bounds.end.getTime();
}

/** Recomputes one site-local day of the logs crawler rollup and its coverage. */
export async function recomputeLogsDay(tx: Tx, site: Site, day: string, now = new Date()): Promise<void> {
  const bounds = await dayBounds(tx, day, site.timezone);
  const fromArchive = await archiveCovers(tx, site, bounds);
  await tx.query("delete from rollup.crawl_page_day where client_id = $1 and site_id = $2 and day = $3 and source = 'logs'", [
    site.clientId,
    site.siteId,
    day,
  ]);
  await tx.query(
    `insert into rollup.crawl_page_day
       (client_id, site_id, day, page_id, crawler_id, platform_id, source, verification, status_class, blocked, requests, sampled, deriver_version)
     select f.client_id, f.site_id, $3::date, f.page_id, f.crawler_id, c.platform_id, 'logs', f.verification,
            case when f.status between 100 and 199 then '1xx' when f.status between 200 and 299 then '2xx'
                 when f.status between 300 and 399 then '3xx' when f.status between 400 and 499 then '4xx'
                 when f.status between 500 and 599 then '5xx' else 'unidentified' end,
            coalesce(f.status in (401, 402, 403, 429), false),
            count(*), false, $7
       from facts.log_requests f
       join ref.crawlers c on c.crawler_id = f.crawler_id
      where f.client_id = $1 and f.site_id = $2 and f.ts >= $4 and f.ts < $5 and f.kind = 'crawler' and f.origin = $6
      group by 1, 2, 3, 4, 5, 6, 8, 9, 10`,
    [site.clientId, site.siteId, day, bounds.start, bounds.end, fromArchive ? "archive" : "collector", CRAWL_ROLLUP_VERSION],
  );
  // AI-referred landings, from the same origin (W5-D).
  await recomputeLogsReferrals(tx, site, day, bounds, fromArchive);

  const coverage = fromArchive ? ({ state: "final", reason: null } as Coverage) : await collectorCoverage(tx, site, bounds, now);
  await tx.query(
    `insert into rollup.source_coverage_day (client_id, site_id, source, day, state, reason, deriver_version)
     values ($1, $2, 'logs', $3, $4, $5, $6)
     on conflict (client_id, site_id, source, day) do update
       set state = excluded.state, reason = excluded.reason, deriver_version = excluded.deriver_version, computed_at = now()`,
    [site.clientId, site.siteId, day, coverage.state, coverage.reason, CRAWL_ROLLUP_VERSION],
  );
}

async function collectorCoverage(tx: Tx, site: Site, bounds: { start: Date; end: Date }, now: Date): Promise<Coverage> {
  const { rows } = await tx.query<{ events: boolean; keys: boolean; alive_after: boolean; archive: boolean; archive_due: boolean }>(
    `select exists (select 1 from facts.log_requests f
                     where f.client_id = $1 and f.site_id = $2 and f.origin = 'collector' and f.ts >= $3 and f.ts < $4) as events,
            exists (select 1 from core.ingest_keys k
                     where k.client_id = $1 and k.site_id = $2 and k.created_at < $4) as keys,
            exists (select 1 from core.ingest_keys k
                     where k.client_id = $1 and k.site_id = $2 and k.created_at < $4 and k.last_used_at >= $4) as alive_after,
            exists (select 1 from core.connections c
                     where c.client_id = $1 and c.site_id = $2 and c.source = 'logs' and c.disconnected_at is null) as archive,
            -- A live archive connection pulls this month and last: a day in that reach will be replaced.
            $3 >= date_trunc('month', $5::timestamptz - interval '1 month') as archive_due`,
    [site.clientId, site.siteId, bounds.start, bounds.end, now],
  );
  const r = rows[0]!;
  // Archive only: a day it doesn't cover yet is waiting for the next pull.
  if (!r.keys && !r.events) return { state: "gap", reason: r.archive ? "source_delay" : "before_history" };
  if (bounds.end > now) return { state: "partial", reason: null };
  if (!r.events && !r.alive_after) return { state: "gap", reason: "collector_outage" };
  return { state: r.archive && r.archive_due ? "partial" : "final", reason: null };
}
