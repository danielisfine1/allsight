// The tag as a Traffic source (W5-H for W5-D's Traffic, contract C5: never
// summed with GA4 or the logs' AI referrals; each source its own series).
// Rollups only (rollup.tag_page_day, rollup.tag_event_day,
// rollup.source_coverage_day source tag), in the site's days, provenance
// measured (from a public endpoint: spoofable, 05 §3). Call inside a tenant
// transaction (withTenant), like the query API's other readers:
//
//   tagTrafficDays   day × platform: AI-referred visits (ai_referral_sessions),
//                    page views, key events (ai_conversions), converted visits
//   tagLandingPages  landing page × platform totals over the range
//   tagKeyEvents     day × platform × event name
//   tagCoverage      which days are known: final / partial / gap with a reason,
//                    and where the tag's history starts
//   tagSourceStatus  (status.ts) the source's SourceStatus for sources[]
//
// A day with coverage final and no rows is a true zero; a day with no
// coverage row is before the tag's history.

import type { GapReason, IsoDate } from "../api/contract.ts";
import type { Tx } from "../tenant.ts";

export { tagSourceStatus } from "./status.ts";

export const TAG_PROVENANCE = "measured" as const;

type Site = { clientId: string; siteId: string };

export type TagScope = {
  /** Only visits that landed on this page. */
  pageId?: string;
  /** Only these AI platforms (platform ids). */
  platforms?: string[];
  /** Only landing pages under these folders ("/blog/"). */
  folders?: string[];
};

function scopeSql(scope: TagScope, params: unknown[], alias = "r"): string {
  let sql = "";
  if (scope.pageId) {
    params.push(scope.pageId);
    sql += ` and ${alias}.page_id = $${params.length}`;
  }
  if (scope.platforms?.length) {
    params.push(scope.platforms);
    sql += ` and ${alias}.platform_id = any($${params.length}::text[])`;
  }
  if (scope.folders?.length) {
    params.push(scope.folders.map((f) => (f === "/" ? "%" : `${f.replace(/[\\%_]/g, "\\$&").replace(/\/?$/, "/")}%`)));
    sql += ` and exists (select 1 from core.pages p where p.client_id = ${alias}.client_id and p.site_id = ${alias}.site_id
                           and p.page_id = ${alias}.page_id and (p.path || '/') like any($${params.length}::text[]))`;
  }
  return sql;
}

export type TagDayRow = { day: IsoDate; platform: string; sessions: number; pageviews: number; keyEvents: number; convertedSessions: number };

export async function tagTrafficDays(tx: Tx, site: Site, from: IsoDate, to: IsoDate, scope: TagScope = {}): Promise<TagDayRow[]> {
  const params: unknown[] = [site.clientId, site.siteId, from, to];
  const where = scopeSql(scope, params);
  const { rows } = await tx.query<TagDayRow>(
    `select r.day::text as day, r.platform_id as platform, sum(r.sessions)::int as sessions, sum(r.pageviews)::int as pageviews,
            sum(r.key_events)::int as "keyEvents", sum(r.converted_sessions)::int as "convertedSessions"
       from rollup.tag_page_day r
      where r.client_id = $1 and r.site_id = $2 and r.day between $3 and $4 ${where}
      group by 1, 2 order by 1, 2`,
    params,
  );
  return rows;
}

export type TagPageRow = { pageId: string; path: string; platform: string; sessions: number; pageviews: number; keyEvents: number; convertedSessions: number };

export async function tagLandingPages(tx: Tx, site: Site, from: IsoDate, to: IsoDate, scope: TagScope = {}, limit = 50): Promise<TagPageRow[]> {
  const params: unknown[] = [site.clientId, site.siteId, from, to];
  const where = scopeSql(scope, params);
  params.push(limit);
  const { rows } = await tx.query<TagPageRow>(
    `select r.page_id::text as "pageId", p.path, r.platform_id as platform, sum(r.sessions)::int as sessions, sum(r.pageviews)::int as pageviews,
            sum(r.key_events)::int as "keyEvents", sum(r.converted_sessions)::int as "convertedSessions"
       from rollup.tag_page_day r join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
      where r.client_id = $1 and r.site_id = $2 and r.day between $3 and $4 ${where}
      group by 1, 2, 3 order by 4 desc, 2, 3 limit $${params.length}`,
    params,
  );
  return rows;
}

export type TagEventRow = { day: IsoDate; platform: string; name: string; events: number; sessions: number };

export async function tagKeyEvents(tx: Tx, site: Site, from: IsoDate, to: IsoDate, scope: Pick<TagScope, "platforms"> = {}): Promise<TagEventRow[]> {
  const params: unknown[] = [site.clientId, site.siteId, from, to];
  const where = scopeSql({ platforms: scope.platforms }, params);
  const { rows } = await tx.query<TagEventRow>(
    `select r.day::text as day, r.platform_id as platform, r.event_name as name, r.events, r.sessions
       from rollup.tag_event_day r
      where r.client_id = $1 and r.site_id = $2 and r.day between $3 and $4 ${where}
      order by 1, 2, 3`,
    params,
  );
  return rows;
}

export type TagCoverage = {
  days: Map<IsoDate, { state: "final" | "partial" | "gap"; reason: GapReason | null }>;
  historyFrom: IsoDate | null;
};

export async function tagCoverage(tx: Tx, site: Site, from: IsoDate, to: IsoDate): Promise<TagCoverage> {
  const { rows } = await tx.query<{ day: string; state: "final" | "partial" | "gap"; reason: GapReason | null }>(
    `select day::text as day, state, reason from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source = 'tag' and day between $3 and $4`,
    [site.clientId, site.siteId, from, to],
  );
  const { rows: history } = await tx.query<{ day: string | null }>(
    "select min(day)::text as day from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'tag' and state <> 'gap'",
    [site.clientId, site.siteId],
  );
  return { days: new Map(rows.map((r) => [r.day, { state: r.state, reason: r.reason }])), historyFrom: history[0]?.day ?? null };
}
