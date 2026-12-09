// rollup.window: recomputes a site's dirty windows for one source, a batch
// of days per transaction, until none are left (04 §11.5). Also the
// from-scratch rebuild the tests compare it with.

import type { JobData } from "../jobs/boss.ts";
import { ensurePartitions } from "../partitions.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { recomputeAnswerDay } from "./answers.ts";
import { recomputeCrawlDay } from "./crawl.ts";
import { claimDirty, clearDirty, type RollupSource } from "./dirty.ts";
import { recomputeLogsDay } from "./logs.ts";
import { recomputeGa4Day } from "./referrals.ts";
import { recomputeTagDay } from "../tag/rollup.ts";

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

type Site = { clientId: string; siteId: string; timezone: string };

async function siteOf(tx: Tx, clientId: string, siteId: string): Promise<Site | undefined> {
  const { rows } = await tx.query<{ timezone: string }>("select timezone from core.sites where client_id = $1 and site_id = $2", [
    clientId,
    siteId,
  ]);
  return rows[0] && { clientId, siteId, timezone: rows[0].timezone };
}

export function recomputeDay(tx: Tx, site: Site, source: RollupSource, day: string, now = new Date()) {
  if (source === "cloudflare") return recomputeCrawlDay(tx, site, day, now);
  if (source === "logs") return recomputeLogsDay(tx, site, day, now);
  if (source === "ga4") return recomputeGa4Day(tx, site, day, now);
  if (source === "tag") return recomputeTagDay(tx, site, day, now);
  return recomputeAnswerDay(tx, site, day);
}

export async function rollupWindows(data: JobData["rollup.window"], now = new Date()): Promise<number> {
  let done = 0;
  for (;;) {
    // Partitions first, outside the transaction that writes into them.
    const pending = await inTenant(scopeOf(data.clientId), async (tx) => {
      const { rows } = await tx.query<{ day: string }>(
        "select day::text as day from ops.dirty_windows where client_id = $1 and site_id = $2 and source = $3 order by day limit 31",
        [data.clientId, data.siteId, data.source],
      );
      return rows.map((r) => r.day);
    });
    if (!pending.length) return done;
    await ensurePartitions(pending);

    const claimed = await inTenant(scopeOf(data.clientId), async (tx) => {
      const site = await siteOf(tx, data.clientId, data.siteId);
      const windows = await claimDirty(tx, data);
      if (!site) {
        await clearDirty(tx, data, windows);
        return windows.length;
      }
      for (const w of windows) await recomputeDay(tx, site, data.source, w.day, now);
      await clearDirty(tx, data, windows);
      return windows.length;
    });
    // Everything left is locked by another worker, which will finish it.
    if (!claimed) return done;
    done += claimed;
  }
}

/**
 * Recomputes every day a source has facts or coverage for, ignoring the dirty
 * markers: the reference a dirty-window recompute must match.
 */
export async function rebuildSite(clientId: string, siteId: string, source: RollupSource, now = new Date()): Promise<string[]> {
  return inTenant(scopeOf(clientId), async (tx) => {
    const site = (await siteOf(tx, clientId, siteId))!;
    const query =
      source === "cloudflare"
        ? `select distinct (f.hour at time zone $3)::date::text as day from facts.cloudflare_rows f where f.client_id = $1 and f.site_id = $2
           union select day::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'cloudflare'`
        : source === "logs"
          ? `select distinct (f.ts at time zone $3)::date::text as day from facts.log_requests f where f.client_id = $1 and f.site_id = $2
             union select day::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'logs'`
          : source === "ga4"
            ? `select distinct f.day::text as day from facts.ga4_rows f where f.client_id = $1 and f.site_id = $2 and $3::text is not null
               union select day::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'ga4'`
            : source === "tag"
              ? `select distinct day::text as day from facts.tag_sessions where client_id = $1 and site_id = $2 and $3::text is not null
                 union select day::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'tag'`
              : `select distinct (r.completed_at at time zone $3)::date::text as day from core.runs r
                  where r.client_id = $1 and r.site_id = $2 and r.completed_at is not null`;
    const { rows } = await tx.query<{ day: string }>(query, [clientId, siteId, site.timezone]);
    const days = rows.map((r) => r.day).sort();
    if (source === "tag") {
      for (const table of ["rollup.tag_page_day", "rollup.tag_event_day"]) await tx.query(`delete from ${table} where client_id = $1 and site_id = $2`, [clientId, siteId]);
      await tx.query("delete from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'tag'", [clientId, siteId]);
    } else if (source === "cloudflare" || source === "logs") {
      await tx.query("delete from rollup.crawl_page_day where client_id = $1 and site_id = $2 and source = $3", [clientId, siteId, source]);
      await tx.query("delete from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3", [clientId, siteId, source]);
      if (source === "logs") await tx.query("delete from rollup.referral_page_day where client_id = $1 and site_id = $2 and source = 'logs'", [clientId, siteId]);
    } else if (source === "ga4") {
      for (const table of ["rollup.referral_page_day", "rollup.traffic_total_day", "rollup.referral_event_day", "rollup.source_coverage_day"]) {
        await tx.query(`delete from ${table} where client_id = $1 and site_id = $2 and source = 'ga4'`, [clientId, siteId]);
      }
    } else {
      await tx.query("delete from rollup.answer_day where client_id = $1 and site_id = $2", [clientId, siteId]);
      await tx.query("delete from rollup.citation_page_day where client_id = $1 and site_id = $2", [clientId, siteId]);
    }
    for (const day of days) await recomputeDay(tx, site, source, day, now);
    return days;
  });
}
