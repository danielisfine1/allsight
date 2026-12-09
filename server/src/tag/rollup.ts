// The tag's rollups and coverage (source tag, measured), one site-local day
// at a time, whole, from facts.tag_sessions (04 §11.5):
//
//   rollup.tag_page_day    sessions, page views, key events and converted
//                          sessions per landing page × platform × device
//   rollup.tag_event_day   key events and the sessions with them, per platform × name
//
// Coverage per day (rollup.source_coverage_day, source tag):
//   partial  the day isn't over
//   final    the tag was alive: hits counted that day, or any hit after it
//            (a day with no AI-referred visit is then a true zero)
//   gap      before_history: no tag yet; paused: disabled before the day;
//            collector_outage: nothing from the tag during or after the day
//            (removed from the site, or every page view blocked)

import type { Tx } from "../tenant.ts";
import { dayBounds, type Coverage } from "../rollups/crawl.ts";

export const TAG_ROLLUP_VERSION = "tag_page_day@1";

type Site = { clientId: string; siteId: string; timezone: string };

export async function recomputeTagDay(tx: Tx, site: Site, day: string, now = new Date()): Promise<void> {
  const params = [site.clientId, site.siteId, day, TAG_ROLLUP_VERSION];
  await tx.query("delete from rollup.tag_page_day where client_id = $1 and site_id = $2 and day = $3", params.slice(0, 3));
  await tx.query(
    `insert into rollup.tag_page_day
       (client_id, site_id, day, page_id, platform_id, device, sessions, pageviews, key_events, converted_sessions, deriver_version)
     select s.client_id, s.site_id, s.day, s.landing_page_id, s.platform_id, coalesce(s.device, 'unknown'),
            count(*), sum(s.pageviews), sum(k.n), count(*) filter (where k.n > 0), $4
       from facts.tag_sessions s
       cross join lateral (select coalesce(sum(value::int), 0)::int as n from jsonb_each_text(s.key_events)) k
      where s.client_id = $1 and s.site_id = $2 and s.day = $3
      group by 1, 2, 3, 4, 5, 6`,
    params,
  );
  await tx.query("delete from rollup.tag_event_day where client_id = $1 and site_id = $2 and day = $3", params.slice(0, 3));
  await tx.query(
    `insert into rollup.tag_event_day (client_id, site_id, day, platform_id, event_name, events, sessions, deriver_version)
     select s.client_id, s.site_id, s.day, s.platform_id, e.key, sum(e.value::int), count(*), $4
       from facts.tag_sessions s cross join lateral jsonb_each_text(s.key_events) e
      where s.client_id = $1 and s.site_id = $2 and s.day = $3
      group by 1, 2, 3, 4, 5`,
    params,
  );

  const coverage = await tagCoverage(tx, site, await dayBounds(tx, day, site.timezone), now);
  await tx.query(
    `insert into rollup.source_coverage_day (client_id, site_id, source, day, state, reason, deriver_version)
     values ($1, $2, 'tag', $3, $4, $5, $6)
     on conflict (client_id, site_id, source, day) do update
       set state = excluded.state, reason = excluded.reason, deriver_version = excluded.deriver_version, computed_at = now()`,
    [site.clientId, site.siteId, day, coverage.state, coverage.reason, TAG_ROLLUP_VERSION],
  );
}

async function tagCoverage(tx: Tx, site: Site, bounds: { start: Date; end: Date }, now: Date): Promise<Coverage> {
  const { rows } = await tx.query<{ created_at: Date | null; disabled_at: Date | null; alive_after: boolean; hits: boolean }>(
    `select t.created_at, t.disabled_at, coalesce(t.last_hit_at >= $4 or t.last_ai_at >= $4, false) as alive_after,
            exists (select 1 from ops.tag_counters c
                     where c.client_id = $1 and c.site_id = $2 and c.hour >= date_trunc('hour', $3::timestamptz) and c.hour < $4
                       and c.views + c.ai_events + c.tests + c.bots + c.no_consent > 0) as hits
       from (select 1) one left join core.tag_installs t on t.client_id = $1 and t.site_id = $2`,
    [site.clientId, site.siteId, bounds.start, bounds.end],
  );
  const r = rows[0]!;
  if (!r.created_at || r.created_at >= bounds.end) return { state: "gap", reason: "before_history" };
  if (r.disabled_at && r.disabled_at <= bounds.start) return { state: "gap", reason: "paused" };
  if (bounds.end > now) return { state: "partial", reason: null };
  if (r.hits || r.alive_after) return { state: "final", reason: null };
  return { state: "gap", reason: "collector_outage" };
}
