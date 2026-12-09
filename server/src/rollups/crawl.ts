// The crawler rollup (rollup.crawl_page_day) and the source's coverage
// (rollup.source_coverage_day), recomputed one local day at a time, whole,
// from facts.cloudflare_rows and ops.sync_windows. Deterministic: the same
// facts give the same rows, whether a day is recomputed after each pull or
// rebuilt from scratch (rollups.test.ts).
//
// Day boundaries are the site's timezone (contract-for-ui §6). Cloudflare
// rows are UTC hours: an hour belongs to the local day its start falls in, so
// in a half-hour zone (India) a day's edges are off by thirty minutes.
//
// A zone connected twice (disconnected, then connected again) has rows
// under both connections; for each hour and row the newest connection's
// counts win, so nothing is counted twice.

import type { Tx } from "../tenant.ts";

export const CRAWL_ROLLUP_VERSION = "crawl_page_day@1";

type Window = { from: Date; to: Date; status: "pending" | "done" | "failed"; complete: boolean | null; pulledAt: Date };

export type Coverage = { state: "final" | "partial" | "gap"; reason: string | null };


/** [start, end) of a local day as instants. */
export async function dayBounds(tx: Tx, day: string, timezone: string): Promise<{ start: Date; end: Date }> {
  const { rows } = await tx.query<{ start: Date; end: Date }>(
    `select ($1::date)::timestamp at time zone $2 as start, ($1::date + 1)::timestamp at time zone $2 as end`,
    [day, timezone],
  );
  return rows[0]!;
}

/**
 * A local day's coverage from the windows pulled over it: final when done
 * windows cover all of it, every one complete and pulled at least an hour
 * after it closed (Cloudflare's late rows); partial while the day is open or
 * only partly pulled; otherwise a gap with why.
 */
export function coverageOf(day: { start: Date; end: Date }, windows: Window[], now: Date, connectionBroken: string | null): Coverage {
  const done = windows.filter((w) => w.status === "done").sort((a, b) => a.from.getTime() - b.from.getTime());
  let reached = day.start.getTime();
  for (const w of done) {
    if (w.from.getTime() > reached) break;
    reached = Math.max(reached, w.to.getTime());
  }
  const covered = reached >= day.end.getTime();
  const any = done.some((w) => w.from < day.end && w.to > day.start);
  if (covered) {
    const settled = done.every((w) => w.complete && w.pulledAt.getTime() >= w.to.getTime() + 3_600_000);
    return { state: settled && day.end <= now ? "final" : "partial", reason: null };
  }
  if (any) return { state: "partial", reason: null };
  if (day.start > now) return { state: "gap", reason: "source_delay" };
  if (connectionBroken) return { state: "gap", reason: connectionBroken };
  if (windows.some((w) => w.status === "failed")) return { state: "gap", reason: "sync_failed" };
  return { state: "gap", reason: "source_delay" };
}

const BROKEN: Record<string, string> = {
  token_expired: "token_expired",
  reauth_required: "token_expired",
  insufficient_scope: "token_expired",
  rate_limited: "quota_exceeded",
  paused_by_user: "paused",
};

/** Recomputes one site-local day of Cloudflare crawler rollups and coverage. */
export async function recomputeCrawlDay(tx: Tx, site: { clientId: string; siteId: string; timezone: string }, day: string, now = new Date()) {
  const bounds = await dayBounds(tx, day, site.timezone);
  await tx.query("delete from rollup.crawl_page_day where client_id = $1 and site_id = $2 and day = $3 and source = 'cloudflare'", [
    site.clientId,
    site.siteId,
    day,
  ]);
  await tx.query(
    `insert into rollup.crawl_page_day
       (client_id, site_id, day, page_id, crawler_id, platform_id, source, verification, status_class, blocked, requests, sampled, deriver_version)
     select f.client_id, f.site_id, $3::date, f.page_id, f.crawler_id, c.platform_id, 'cloudflare', 'unverified',
            case when f.status between 100 and 199 then '1xx' when f.status between 200 and 299 then '2xx'
                 when f.status between 300 and 399 then '3xx' when f.status between 400 and 499 then '4xx'
                 when f.status between 500 and 599 then '5xx' else 'unidentified' end,
            f.status in (401, 402, 403, 429),
            sum(f.requests), bool_or(f.sample_interval is distinct from 1), $6
       from (select distinct on (k.external_id, r.hour, r.row_key) r.*
               from facts.cloudflare_rows r
               join core.connections k on k.client_id = r.client_id and k.connection_id = r.connection_id
              where r.client_id = $1 and r.site_id = $2 and r.hour >= $4 and r.hour < $5
              order by k.external_id, r.hour, r.row_key, k.created_at desc) f
       join ref.crawlers c on c.crawler_id = f.crawler_id
      group by 1, 2, 3, 4, 5, 6, 9, 10`,
    [site.clientId, site.siteId, day, bounds.start, bounds.end, CRAWL_ROLLUP_VERSION],
  );

  const { rows: windows } = await tx.query<Window & { connection_status: string; disconnected: boolean }>(
    `select w.window_from as "from", w.window_to as "to", w.status, w.complete, w.updated_at as "pulledAt",
            k.status as connection_status, k.disconnected_at is not null as disconnected
       from ops.sync_windows w
       join core.connections k on k.client_id = w.client_id and k.connection_id = w.connection_id
      where w.client_id = $1 and k.site_id = $2 and k.source = 'cloudflare' and w.window_from < $4 and w.window_to > $3`,
    [site.clientId, site.siteId, bounds.start, bounds.end],
  );
  const live = windows.filter((w) => !w.disconnected);
  const broken = live.map((w) => BROKEN[w.connection_status]).find(Boolean) ?? null;
  const coverage = coverageOf(bounds, windows, now, broken);
  await tx.query(
    `insert into rollup.source_coverage_day (client_id, site_id, source, day, state, reason, deriver_version)
     values ($1, $2, 'cloudflare', $3, $4, $5, $6)
     on conflict (client_id, site_id, source, day) do update
       set state = excluded.state, reason = excluded.reason, deriver_version = excluded.deriver_version, computed_at = now()`,
    [site.clientId, site.siteId, day, coverage.state, coverage.reason, CRAWL_ROLLUP_VERSION],
  );
}

/** The local days an instant range touches, in the site's timezone. */
export async function localDays(tx: Tx, from: Date, to: Date, timezone: string): Promise<string[]> {
  const { rows } = await tx.query<{ day: string }>(
    `select d::date::text as day
       from generate_series(($1::timestamptz at time zone $3)::date, (($2::timestamptz - interval '1 microsecond') at time zone $3)::date, interval '1 day') d`,
    [from, to, timezone],
  );
  return rows.map((r) => r.day);
}
