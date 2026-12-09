// Traffic's sources (W5-D; contract C5, C13; uiux 05 §4.3): where a site's
// AI-referred visits come from, which one its numbers use, and the reads
// over their rollups that the query API, the Traffic screen, the Page
// profile and the portfolio share.
//
//   logs   the site's own server logs (collector events, the cPanel
//          archive): AI-referred landings, measured. No denominator (human
//          visits are never kept) and no key events.
//   ga4    Google Analytics 4: AI-referred sessions (the AI Assistant
//          channel or a source on AllSight's referrer list), every session
//          (the share's denominator) and key events, reported, on GA4's
//          dates, revised for up to 14 days.
//   tag    AllSight's tracking tag (W5-H): AI-referred visits and the key
//          events marked on the site, measured, in the site's days, from its
//          own rollups through its seam (tag/traffic.ts); no share yet.
//
// A source is one entry in TRAFFIC_SOURCES: its unit, method, metrics, its
// status in sourceStatuses() and a reader over its rollups (days by
// platform, landing pages, key events by name). Its coverage is in
// rollup.source_coverage_day under its own source id.
//
// Never added up (C5): each series, total and tile is one source. The
// primary source is the one a user picked for the site (core.
// site_primary_sources, family traffic), else the first registered source,
// measured ones first, whose coverage holds a day; else the first one
// connected; else GA4 (so the empty state says what to connect).

import { tagKeyEvents, tagLandingPages, tagTrafficDays } from "../tag/traffic.ts";
import type { Tx } from "../tenant.ts";
import type { Filter, GapReason, IsoDate, MetricId, Qualifier, SourceStatus } from "./contract.ts";
import { addDays, todayIn } from "./dates.ts";
import type { SiteInfo, Statuses } from "./sources.ts";

export type TrafficSourceId = "logs" | "ga4" | "tag";

export type TrafficSourceSpec = {
  id: TrafficSourceId;
  /** What one visit is in this source. */
  unit: { one: string; many: string };
  /** How it decides a visit is AI-referred (the provenance popover). */
  method: string;
  /** The traffic metrics it can give. */
  metrics: MetricId[];
  /** Days from today its key events can still be revised (drawn partial). */
  restatementDays: number;
  /** Its status among the site's sources. */
  status: (statuses: Statuses) => SourceStatus | undefined;
  /** Reads its rollups. */
  reader: TrafficReader;
};

/** What a read is narrowed to: one landing page, and platform / folder filters. */
export type TrafficScope = { pageId?: string; filters: Filter[] };

export type TrafficDayRow = { day: IsoDate; platform: string | null; visits: number; keyEvents: number | null; sampled: boolean; thresholded: boolean; restated: boolean };
export type TrafficPageRow = { pageId: string | null; path: string | null; platform: string | null; visits: number; aiChannel: number | null; engaged: number | null; keyEvents: number | null };
export type TrafficEventRow = { platform: string | null; name: string; keyEvents: number };

export type TrafficReader = {
  /** AI-referred visits (and key events) per day and platform. */
  days(tx: Tx, site: SiteInfo, range: { from: IsoDate; to: IsoDate }, scope: TrafficScope): Promise<TrafficDayRow[]>;
  /** Per landing page and platform, over the range. */
  pages(tx: Tx, site: SiteInfo, range: { from: IsoDate; to: IsoDate }, scope: TrafficScope): Promise<TrafficPageRow[]>;
  /** Key events by name and platform, over the range (platform filters only). */
  events(tx: Tx, site: SiteInfo, range: { from: IsoDate; to: IsoDate }, filters: Filter[]): Promise<TrafficEventRow[]>;
};

/** The platform filter on a row; rows without a platform count as "unattributed" (never named, never dropped by not_in). */
function platformSql(filters: Filter[], params: unknown[], column: string): string {
  return filters
    .filter((f) => f.dim === "platform")
    .map((f) => {
      params.push(f.values);
      const c = `coalesce(${column}, '${UNATTRIBUTED}')`;
      return f.op === "in" ? `and ${c} = any($${params.length}::text[])` : `and not (${c} = any($${params.length}::text[]))`;
    })
    .join(" ");
}

/** logs and GA4: rollup.referral_page_day and rollup.referral_event_day under the source's id. */
function referralReader(source: "logs" | "ga4"): TrafficReader {
  const pagesJoin = "left join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id";
  const where = (site: SiteInfo, range: { from: IsoDate; to: IsoDate }, scope: TrafficScope, params: unknown[]) => {
    params.push(site.clientId, site.siteId, source, range.from, range.to);
    let sql = `r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day between $4 and $5 ${platformSql(scope.filters, params, "r.platform_id")} ${folderSql(scope.filters, params)}`;
    if (scope.pageId) {
      params.push(scope.pageId);
      sql += ` and r.page_id = $${params.length}`;
    }
    return sql;
  };
  return {
    async days(tx, site, range, scope) {
      const params: unknown[] = [];
      const { rows } = await tx.query<{ day: string; platform: string | null; visits: string; key_events: string | null; sampled: boolean; thresholded: boolean; restated: boolean }>(
        `select r.day::text as day, r.platform_id as platform, sum(r.visits)::text as visits, sum(r.key_events)::text as key_events,
                bool_or(r.sampled) as sampled, bool_or(r.thresholded) as thresholded, bool_or(r.restated) as restated
           from rollup.referral_page_day r ${pagesJoin} where ${where(site, range, scope, params)} group by 1, 2`,
        params,
      );
      return rows.map((r) => ({ ...r, visits: Number(r.visits), keyEvents: r.key_events === null ? null : Number(r.key_events) }));
    },
    async pages(tx, site, range, scope) {
      const params: unknown[] = [];
      const { rows } = await tx.query<{ page_id: string | null; path: string | null; platform: string | null; visits: string; ai_channel: string | null; engaged: string | null; key_events: string | null }>(
        `select r.page_id::text as page_id, p.path, r.platform_id as platform, sum(r.visits)::text as visits, sum(r.ai_channel_visits)::text as ai_channel,
                sum(r.engaged)::text as engaged, sum(r.key_events)::text as key_events
           from rollup.referral_page_day r ${pagesJoin} where ${where(site, range, scope, params)} group by 1, 2, 3`,
        params,
      );
      const n = (v: string | null) => (v === null ? null : Number(v));
      return rows.map((r) => ({ pageId: r.page_id, path: r.path, platform: r.platform, visits: Number(r.visits), aiChannel: n(r.ai_channel), engaged: n(r.engaged), keyEvents: n(r.key_events) }));
    },
    async events(tx, site, range, filters) {
      const params: unknown[] = [site.clientId, site.siteId, source, range.from, range.to];
      const { rows } = await tx.query<{ platform: string | null; name: string; key_events: string }>(
        `select r.platform_id as platform, r.event_name as name, sum(r.key_events)::text as key_events from rollup.referral_event_day r
          where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day between $4 and $5 ${platformSql(filters, params, "r.platform_id")}
          group by 1, 2`,
        params,
      );
      return rows.map((r) => ({ platform: r.platform, name: r.name, keyEvents: Number(r.key_events) }));
    },
  };
}

/**
 * The tag (W5-H) through its seam (tag/traffic.ts). Its scope takes
 * platforms and folders to keep; "not in" platform filters are applied here,
 * on the rows; "not in" folder filters it can't apply to days.
 */
const tagReader: TrafficReader = {
  async days(tx, site, range, scope) {
    const rows = await tagTrafficDays(tx, site, range.from, range.to, tagScope(scope));
    return rows
      .filter((r) => keepPlatform(scope.filters, r.platform))
      .map((r) => ({ day: r.day, platform: r.platform, visits: r.sessions, keyEvents: r.keyEvents, sampled: false, thresholded: false, restated: false }));
  },
  async pages(tx, site, range, scope) {
    const rows = await tagLandingPages(tx, site, range.from, range.to, tagScope(scope), 5000);
    return rows
      .filter((r) => keepPlatform(scope.filters, r.platform) && keepFolder(scope.filters, r.path))
      .map((r) => ({ pageId: r.pageId, path: r.path, platform: r.platform, visits: r.sessions, aiChannel: null, engaged: null, keyEvents: r.keyEvents }));
  },
  async events(tx, site, range, filters) {
    const totals = new Map<string, TrafficEventRow>();
    for (const r of await tagKeyEvents(tx, site, range.from, range.to, { platforms: inValues(filters, "platform") })) {
      if (!keepPlatform(filters, r.platform)) continue;
      const key = `${r.platform}|${r.name}`;
      const row = totals.get(key) ?? { platform: r.platform, name: r.name, keyEvents: 0 };
      row.keyEvents += r.events;
      totals.set(key, row);
    }
    return [...totals.values()];
  },
};

const inValues = (filters: Filter[], dim: "platform" | "folder") => {
  const values = filters.filter((f) => f.dim === dim && f.op === "in").flatMap((f) => f.values);
  return values.length ? values : undefined;
};
const tagScope = (scope: TrafficScope) => ({
  ...(scope.pageId ? { pageId: scope.pageId } : {}),
  ...(inValues(scope.filters, "platform") ? { platforms: inValues(scope.filters, "platform") } : {}),
  ...(inValues(scope.filters, "folder") ? { folders: inValues(scope.filters, "folder") } : {}),
});
const keepPlatform = (filters: Filter[], platform: string | null) =>
  filters.filter((f) => f.dim === "platform").every((f) => (f.op === "in" ? f.values.includes(platform ?? UNATTRIBUTED) : !f.values.includes(platform ?? UNATTRIBUTED)));
const keepFolder = (filters: Filter[], path: string | null) =>
  filters
    .filter((f) => f.dim === "folder" && f.op === "not_in")
    .every((f) => !f.values.some((v) => v === "/" || `${path ?? ""}/`.startsWith(v.replace(/\/?$/, "/"))));

/** In the order the default picks from: measured sources first. A new source is one entry here (plus its rollup). */
export const TRAFFIC_SOURCES: TrafficSourceSpec[] = [
  {
    id: "tag",
    unit: { one: "visit", many: "visits" },
    method:
      "Visits AllSight's tracking tag counted whose referrer or utm_source names an AI platform: cookieless, on every page that carries the snippet, with the key events you mark. It misses visitors who block scripts.",
    metrics: ["ai_referral_sessions", "ai_conversions"],
    restatementDays: 0,
    status: (s) => s.tag,
    reader: tagReader,
  },
  {
    id: "logs",
    unit: { one: "landing", many: "landings" },
    method:
      "Requests to the site whose Referer or utm_source names an AI platform, from the site's own server logs: each is the first page of a visit an AI assistant sent. Logs can't join a visit's later pages, so these are arrivals, not sessions.",
    metrics: ["ai_referral_sessions"],
    restatementDays: 0,
    status: (s) => s.logs,
    reader: referralReader("logs"),
  },
  {
    id: "ga4",
    unit: { one: "session", many: "sessions" },
    method:
      "GA4 sessions in its AI Assistant default channel, or whose session source is on AllSight's AI referrer list (which also catches ChatGPT's utm_source=chatgpt.com and history from before the channel existed). Each session counted once.",
    metrics: ["ai_referral_sessions", "ai_referral_share", "ai_conversions"],
    restatementDays: 14,
    status: (s) => s.ga4,
    reader: referralReader("ga4"),
  },
];

export const trafficSpec = (id: TrafficSourceId): TrafficSourceSpec | undefined => TRAFFIC_SOURCES.find((s) => s.id === id);

export const isTrafficSource = (value: unknown): value is TrafficSourceId => typeof value === "string" && TRAFFIC_SOURCES.some((s) => s.id === value);

/** The status that explains a traffic source's numbers. */
export function trafficStatus(statuses: Statuses, id: TrafficSourceId, tz: string): SourceStatus {
  return trafficSpec(id)?.status(statuses) ?? { source: id, status: "not_connected", label: id, tz };
}

/** Each registered source: where its coverage starts (a non-gap day), or null. */
export async function trafficHistory(tx: Tx, site: { clientId: string; siteId: string }): Promise<Map<TrafficSourceId, IsoDate>> {
  const { rows } = await tx.query<{ source: TrafficSourceId; history_from: string }>(
    `select source, min(day)::text as history_from from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source = any($3) and state <> 'gap' group by 1`,
    [site.clientId, site.siteId, TRAFFIC_SOURCES.map((s) => s.id)],
  );
  return new Map(rows.map((r) => [r.source, r.history_from]));
}

export type TrafficChoice = { primary: TrafficSourceId; chosen: boolean };

/** The site's primary traffic source (C5), and whether a user picked it. */
export async function trafficSource(tx: Tx, site: { clientId: string; siteId: string }, statuses?: Statuses): Promise<TrafficChoice> {
  const { rows } = await tx.query<{ source: string }>(
    "select source from core.site_primary_sources where client_id = $1 and site_id = $2 and family = 'traffic'",
    [site.clientId, site.siteId],
  );
  const picked = rows[0]?.source;
  if (isTrafficSource(picked) && trafficSpec(picked)) return { primary: picked, chosen: true };
  const history = await trafficHistory(tx, site);
  const withData = TRAFFIC_SOURCES.find((s) => history.has(s.id));
  if (withData) return { primary: withData.id, chosen: false };
  const connected = statuses && TRAFFIC_SOURCES.find((s) => (s.status(statuses)?.status ?? "not_connected") !== "not_connected");
  return { primary: connected ? connected.id : "ga4", chosen: false };
}

/** Sets (or, with null, clears) the site's primary traffic source. */
export async function setTrafficSource(tx: Tx, site: { clientId: string; siteId: string }, source: TrafficSourceId | null, userId: string): Promise<void> {
  if (source === null) {
    await tx.query("delete from core.site_primary_sources where client_id = $1 and site_id = $2 and family = 'traffic'", [site.clientId, site.siteId]);
    return;
  }
  await tx.query(
    `insert into core.site_primary_sources (client_id, site_id, family, source, chosen_by) values ($1, $2, 'traffic', $3, $4)
     on conflict (client_id, site_id, family) do update set source = excluded.source, chosen_by = excluded.chosen_by, chosen_at = now()`,
    [site.clientId, site.siteId, source, userId],
  );
}

/** A platform key for rows without one (GA4 AI Assistant sessions from an unlisted source): in totals, never a series of its own. */
export const UNATTRIBUTED = "unattributed";

export type TrafficParts = { count: number; k: number; n: number; sampled: boolean };

export type TrafficData = {
  coverage: Map<IsoDate, { state: "final" | "partial" | "gap"; reason: GapReason | null }>;
  historyFrom: IsoDate | null;
  qualifiers: Set<Qualifier>;
};

/** SQL for a folder filter on core.pages p (as query.ts folderClause), pushed onto params. */
function folderSql(filters: Filter[], params: unknown[]): string {
  return filters
    .filter((f) => f.dim === "folder")
    .map((f) => {
      const patterns = f.values.map((v) => (v === "/" ? "%" : `${v.replace(/[\\%_]/g, "\\$&").replace(/\/?$/, "/")}%`));
      params.push(patterns);
      return f.op === "in" ? `and (p.path || '/') like any($${params.length}::text[])` : `and not ((p.path || '/') like any($${params.length}::text[]))`;
    })
    .join(" ");
}

/**
 * One traffic metric from one source, as parts per day and platform, handed
 * to `add` (query.ts keeps them): ai_referral_sessions counts visits;
 * ai_conversions counts key events; ai_referral_share is AI visits (k) over
 * every visit (n, the day's total on every platform key, so a key subset's
 * share keeps the whole denominator). Also each day's coverage (the source's
 * own; key events inside the restatement window drawn partial), where its
 * history starts, and the qualifiers its rows carry.
 */
export async function loadTraffic(
  tx: Tx,
  site: SiteInfo,
  metric: MetricId,
  range: { from: IsoDate; to: IsoDate },
  filters: Filter[],
  source: TrafficSourceId,
  scope: { pageId?: string },
  add: (day: IsoDate, key: string, parts: TrafficParts) => void,
): Promise<TrafficData> {
  const qualifiers = new Set<Qualifier>();
  const reader = trafficSpec(source)?.reader;
  // The share is AI visits over every visit: folder filters don't apply to it.
  const rows = reader ? await reader.days(tx, site, range, { ...(scope.pageId ? { pageId: scope.pageId } : {}), filters: metric === "ai_referral_share" ? [] : filters }) : [];
  const keys = new Set<string>();
  for (const r of rows) {
    const key = r.platform ?? UNATTRIBUTED;
    keys.add(key);
    if (r.thresholded) qualifiers.add("thresholded");
    if (r.restated) qualifiers.add("restated");
    const visits = r.visits;
    if (metric === "ai_referral_sessions") add(r.day, key, { count: visits, k: 0, n: 0, sampled: r.sampled });
    if (metric === "ai_conversions") add(r.day, key, { count: r.keyEvents ?? 0, k: 0, n: 0, sampled: r.sampled });
    if (metric === "ai_referral_share") add(r.day, key, { count: 0, k: visits, n: 0, sampled: r.sampled });
  }
  if (metric === "ai_referral_share") {
    const { rows: totals } = await tx.query<{ day: string; sessions: string; sampled: boolean; thresholded: boolean; restated: boolean }>(
      `select day::text as day, sessions::text as sessions, sampled, thresholded, restated from rollup.traffic_total_day
        where client_id = $1 and site_id = $2 and source = $3 and day between $4 and $5`,
      [site.clientId, site.siteId, source, range.from, range.to],
    );
    // No AI visit in the range at all: still a share (0 %) over the days' visits.
    if (!keys.size && totals.length) keys.add(UNATTRIBUTED);
    for (const t of totals) {
      if (t.thresholded) qualifiers.add("thresholded");
      if (t.restated) qualifiers.add("restated");
      for (const key of keys) add(t.day, key, { count: 0, k: 0, n: Number(t.sessions), sampled: t.sampled });
    }
  }

  const { rows: coverage } = await tx.query<{ day: string; state: "final" | "partial" | "gap"; reason: GapReason | null }>(
    `select day::text as day, state, reason from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source = $3 and day between $4 and $5`,
    [site.clientId, site.siteId, source, range.from, range.to],
  );
  const map = new Map(coverage.map((c) => [c.day, { state: c.state, reason: c.reason }]));
  const spec = trafficSpec(source);
  if (metric === "ai_conversions" && spec?.restatementDays) {
    // Key-event attribution moves for up to 12 days: those days aren't final yet.
    const since = addDays(todayIn(await sourceTimezone(tx, site, source), new Date()), -spec.restatementDays);
    for (const [day, c] of map) if (day >= since && c.state === "final") map.set(day, { state: "partial", reason: null });
  }
  const { rows: history } = await tx.query<{ day: string | null }>(
    "select min(day)::text as day from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3 and state <> 'gap'",
    [site.clientId, site.siteId, source],
  );
  return { coverage: map, historyFrom: history[0]?.day ?? null, qualifiers };
}

/** The timezone a source's days are in: GA4's property's, else the site's. */
export async function sourceTimezone(tx: Tx, site: SiteInfo, source: TrafficSourceId): Promise<string> {
  if (source !== "ga4") return site.timezone;
  const { rows } = await tx.query<{ time_zone: string }>(
    `select g.time_zone from core.connections c join core.ga4_connections g on g.client_id = c.client_id and g.connection_id = c.connection_id
      where c.client_id = $1 and c.site_id = $2 and c.source = 'ga4' order by (c.disconnected_at is null) desc, c.created_at desc limit 1`,
    [site.clientId, site.siteId],
  );
  return rows[0]?.time_zone ?? site.timezone;
}
