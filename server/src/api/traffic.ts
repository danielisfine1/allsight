// The Traffic section (W5-D; uiux 04 C13, 05 §4.3): lib/data/traffic.ts.
//
//   POST /internal/traffic          { userId, siteId, range, compare, filters, grain? } → TrafficReport
//   POST /internal/traffic/primary  { userId, siteId, source | null } → { primary, chosen }
//
// "How many people do AI platforms send, where do they land, do they
// convert?" From every traffic source the site has (traffic-sources.ts:
// server logs' AI-referred landings, measured; GA4's sessions, share and key
// events, reported), each on its own, never added up (C5). The site's
// primary source draws the chart by platform and the landing pages; every
// source gets its own numbers beside it, with its unit and provenance, and
// the user can make another primary. Where the primary starts later than
// another source, that source's total is drawn beside it up to a week past
// the start, never joined (C13 handover). Key events come from the source
// that has them (GA4), labelled as such.
//
// Series go through the query API (runQuery), so they match the Overview's
// numbers exactly; landing pages and key events read the rollups directly.
// Also here: the Page profile's AI-referred visitors (pageVisits) and the
// portfolio's Referred column (referredForSites), from the same rollup.

import { invalid, RequestError, uuid, type Body, type Route } from "../http.ts";
import { EDIT, READ, withTenant, type Tx } from "../tenant.ts";
import type {
  AnalyticsQuery,
  Delta,
  Filter,
  IsoDate,
  KeyEventRow,
  LandingPageRow,
  PageProfile,
  PlatformId,
  PortfolioSite,
  Series,
  TrafficReport,
  TrafficSourceSummary,
} from "./contract.ts";
import { filtersOf, rangeOf, type Range } from "./crawlers.ts";
import { addDays, diffDays } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import { runQuery } from "./query.ts";
import { siteInfo, sourceStatuses, type SiteInfo, type Statuses } from "./sources.ts";
import { metricDefinition } from "../reference.ts";
import {
  isTrafficSource,
  setTrafficSource,
  trafficHistory,
  trafficSource,
  trafficSpec,
  trafficStatus,
  TRAFFIC_SOURCES,
  type TrafficSourceId,
} from "./traffic-sources.ts";

const LANDING_PAGES = 50;

/** A source can be the primary once it holds a day, or while it is connected and working (not before its first data). */
const canBePrimary = (status: string, hasHistory: boolean) => hasHistory || ["healthy", "stale", "backfilling"].includes(status);
/** C13: the earlier source is drawn this many days past the primary's first day (the overlap). */
const OVERLAP_DAYS = 7;


function deltaOf(now: number, then: number | null): Delta | undefined {
  if (then === null) return undefined;
  return { abs: now - then, pct: then === 0 ? null : (now - then) / then };
}

type Ctx = { site: SiteInfo; statuses: Statuses; range: Range; compare: Range | null; filters: Filter[]; grain: AnalyticsQuery["grain"]; now: Date };

function baseQuery(ctx: Ctx, metrics: AnalyticsQuery["metrics"], range: Range = ctx.range): AnalyticsQuery {
  return {
    scope: { siteIds: [ctx.site.siteId] },
    metrics,
    breakdown: [],
    filters: ctx.filters,
    range: { from: range.from, to: range.to, tz: "site" },
    compare: ctx.compare ? { mode: "custom", from: ctx.compare.from, to: ctx.compare.to } : { mode: "none" },
    grain: ctx.grain,
    unsupported: "ignore_and_flag",
  };
}

async function summaryOf(tx: Tx, ctx: Ctx, source: TrafficSourceId, primary: boolean, history: Map<TrafficSourceId, IsoDate>): Promise<TrafficSourceSummary> {
  const spec = trafficSpec(source)!;
  const status = trafficStatus(ctx.statuses, source, ctx.site.timezone);
  const answer = await runQuery(tx, ctx.site, baseQuery(ctx, spec.metrics), ctx.now, { trafficSource: source });
  const by = Object.fromEntries(answer.series.map((s) => [s.metric, s])) as Partial<Record<string, Series>>;
  const visits = by.ai_referral_sessions;
  const definition = metricDefinition("ai_referral_sessions", source);
  let methods: TrafficSourceSummary["methods"] = null;
  if (source === "ga4" && visits) {
    const pages = await spec.reader.pages(tx, ctx.site, ctx.range, { filters: ctx.filters });
    const all = pages.reduce((n, r) => n + r.visits, 0);
    const channel = pages.reduce((n, r) => n + (r.aiChannel ?? 0), 0);
    methods = { aiChannel: channel, referrer: all - channel };
  }
  return {
    source,
    label: status.label,
    provenance: visits?.provenance ?? definition.provenance,
    qualifiers: visits?.qualifiers ?? (definition.qualifiers as TrafficSourceSummary["qualifiers"]),
    unit: spec.unit,
    method: spec.method,
    status,
    visits: visits ? { v: visits.total.v, ...(visits.delta ? { delta: visits.delta } : {}), points: visits.points } : null,
    share: by.ai_referral_share ? { v: by.ai_referral_share.total.v, ...(by.ai_referral_share.delta ? { delta: by.ai_referral_share.delta } : {}) } : null,
    keyEvents: by.ai_conversions ? { v: by.ai_conversions.total.v, ...(by.ai_conversions.delta ? { delta: by.ai_conversions.delta } : {}) } : null,
    methods,
    primary,
    selectable: canBePrimary(status.status, history.has(source)),
  };
}

async function landingPages(tx: Tx, ctx: Ctx, source: TrafficSourceId): Promise<{ rows: LandingPageRow[]; total: number }> {
  const reader = trafficSpec(source)!.reader;
  const pages = new Map<string, LandingPageRow>();
  for (const r of await reader.pages(tx, ctx.site, ctx.range, { filters: ctx.filters })) {
    const id = r.pageId ?? "";
    let row = pages.get(id);
    if (!row) {
      row = { pageId: r.pageId, path: r.path ?? "(not set)", visits: 0, byPlatform: {}, engaged: r.engaged === null ? null : 0, keyEvents: r.keyEvents === null ? null : 0 };
      pages.set(id, row);
    }
    row.visits += r.visits;
    if (r.engaged !== null) row.engaged = (row.engaged ?? 0) + r.engaged;
    if (r.keyEvents !== null) row.keyEvents = (row.keyEvents ?? 0) + r.keyEvents;
    if (r.platform && isUiPlatform(r.platform)) row.byPlatform[r.platform] = (row.byPlatform[r.platform] ?? 0) + r.visits;
  }
  const sorted = [...pages.values()].filter((p) => p.visits > 0).sort((a, b) => b.visits - a.visits || a.path.localeCompare(b.path));
  const top = sorted.slice(0, LANDING_PAGES);
  if (ctx.compare && top.length) {
    // Only when the source covered the comparison period at all: otherwise "before" is unknown, not zero.
    const { rows: covered } = await tx.query<{ n: number }>(
      "select count(*)::int as n from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3 and day between $4 and $5 and state <> 'gap'",
      [ctx.site.clientId, ctx.site.siteId, source, ctx.compare.from, ctx.compare.to],
    );
    if (covered[0]!.n > 0) {
      const then = new Map<string, number>();
      for (const r of await reader.pages(tx, ctx.site, ctx.compare, { filters: ctx.filters })) {
        if (r.pageId) then.set(r.pageId, (then.get(r.pageId) ?? 0) + r.visits);
      }
      for (const row of top) {
        if (!row.pageId) continue;
        const delta = deltaOf(row.visits, then.get(row.pageId) ?? 0);
        if (delta) row.delta = delta;
      }
    }
  }
  return { rows: top, total: sorted.length };
}

async function keyEvents(tx: Tx, ctx: Ctx, primary: TrafficSourceId, history: Map<TrafficSourceId, IsoDate>): Promise<TrafficReport["keyEvents"]> {
  const candidates = [primary, ...TRAFFIC_SOURCES.map((s) => s.id).filter((id) => id !== primary)];
  const source = candidates.find(
    (id) => trafficSpec(id)?.metrics.includes("ai_conversions") && (history.has(id) || trafficStatus(ctx.statuses, id, ctx.site.timezone).status !== "not_connected"),
  );
  if (!source) return null;
  const answer = await runQuery(tx, ctx.site, baseQuery(ctx, ["ai_conversions"]), ctx.now, { trafficSource: source });
  const byName = new Map<string, KeyEventRow>();
  for (const r of await trafficSpec(source)!.reader.events(tx, ctx.site, ctx.range, ctx.filters)) {
    const row = byName.get(r.name) ?? { name: r.name, keyEvents: 0, byPlatform: {} };
    row.keyEvents += r.keyEvents;
    if (r.platform && isUiPlatform(r.platform)) row.byPlatform[r.platform] = (row.byPlatform[r.platform] ?? 0) + r.keyEvents;
    byName.set(r.name, row);
  }
  return {
    source,
    series: answer.series[0] ?? null,
    rows: [...byName.values()].filter((r) => r.keyEvents > 0).sort((a, b) => b.keyEvents - a.keyEvents || a.name.localeCompare(b.name)),
  };
}

/** C13: the source with the earliest history, when it starts before the primary and the range reaches back past the primary's start. */
async function handoverOf(tx: Tx, ctx: Ctx, primary: TrafficSourceId, history: Map<TrafficSourceId, IsoDate>): Promise<TrafficReport["handover"]> {
  const at = history.get(primary);
  if (!at || at <= ctx.range.from) return null;
  const earlier = [...history].filter(([id, from]) => id !== primary && from < at).sort((a, b) => a[1].localeCompare(b[1]))[0];
  if (!earlier) return null;
  const until = addDays(at, OVERLAP_DAYS - 1) < ctx.range.to ? addDays(at, OVERLAP_DAYS - 1) : ctx.range.to;
  const query = { ...baseQuery(ctx, ["ai_referral_sessions"], { from: ctx.range.from, to: until }), compare: { mode: "none" as const } };
  const series = (await runQuery(tx, ctx.site, query, ctx.now, { trafficSource: earlier[0] })).series[0];
  if (!series) return null;
  const overlapping = series.points.some((p) => p.t >= at);
  return { from: earlier[0], to: primary, at, overlap: overlapping ? { from: at, to: until } : null, series };
}

export async function trafficReport(tx: Tx, site: SiteInfo, input: { range: Range; compare: Range | null; filters: Filter[]; grain: AnalyticsQuery["grain"]; canChoose: boolean }, now = new Date()): Promise<TrafficReport> {
  const statuses = await sourceStatuses(tx, site, now);
  const choice = await trafficSource(tx, site, statuses);
  const history = await trafficHistory(tx, site);
  const ctx: Ctx = { site, statuses, range: input.range, compare: input.compare, filters: input.filters, grain: input.grain, now };
  const order = [choice.primary, ...TRAFFIC_SOURCES.map((s) => s.id).filter((id) => id !== choice.primary)];
  const sources: TrafficSourceSummary[] = [];
  for (const id of order) sources.push(await summaryOf(tx, ctx, id, id === choice.primary, history));
  const trend = await runQuery(tx, site, { ...baseQuery(ctx, ["ai_referral_sessions"]), breakdown: ["platform"], limit: 6, rest: true }, now, { trafficSource: choice.primary });
  const pages = await landingPages(tx, ctx, choice.primary);
  return {
    primary: choice.primary,
    chosen: choice.chosen,
    canChoose: input.canChoose,
    sources,
    trend: trend.series,
    handover: await handoverOf(tx, ctx, choice.primary, history),
    landingPages: pages.rows,
    landingPagesTotal: pages.total,
    keyEvents: await keyEvents(tx, ctx, choice.primary, history),
  };
}

/** POST /internal/traffic */
async function getTraffic(body: Body): Promise<TrafficReport> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const range = rangeOf(body.range, "range");
  if (diffDays(range.from, range.to) >= 800) throw invalid("range is limited to 800 days.");
  const compare = body.compare == null ? null : rangeOf(body.compare, "compare");
  const filters = filtersOf(body);
  const grain = body.grain ?? "day";
  if (grain !== "day" && grain !== "week" && grain !== "month") throw invalid("grain is day, week or month.");
  return withTenant(
    userId,
    { siteId, roles: READ },
    async (tx, { clientId, access }) =>
      trafficReport(tx, await siteInfo(tx, clientId!, siteId), { range, compare, filters, grain, canChoose: EDIT.includes(access.clients.get(clientId!)!.role) }),
    { snapshot: true },
  );
}

/** POST /internal/traffic/primary: owners, admins and specialists pick the site's primary traffic source; null goes back to the default. */
async function setPrimary(body: Body): Promise<{ primary: TrafficSourceId; chosen: boolean }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const source = body.source ?? null;
  if (source !== null && !isTrafficSource(source)) throw invalid(`source is one of ${TRAFFIC_SOURCES.map((s) => s.id).join(", ")}, or null for the default.`);
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const site = await siteInfo(tx, clientId!, siteId);
    if (source !== null) {
      const statuses = await sourceStatuses(tx, site);
      const history = await trafficHistory(tx, site);
      const status = trafficStatus(statuses, source, site.timezone);
      if (!canBePrimary(status.status, history.has(source))) {
        throw new RequestError(409, "not_connected", `${status.label} has no data for this site yet: connect it, or wait for its first data.`);
      }
    }
    await setTrafficSource(tx, site, source, userId);
    return trafficSource(tx, site);
  });
}

export const trafficRoutes: Route[] = [
  ["/internal/traffic", getTraffic],
  ["/internal/traffic/primary", setPrimary],
];

// ---- Shared with the Page profile and the portfolio ----

/** The Page profile's AI-referred visitors (PageProfile.visits), from the site's primary traffic source; null when it has nothing to say. */
export async function pageVisits(tx: Tx, site: SiteInfo, pageId: string, range: Range, compare: Range | null, filters: Filter[]): Promise<PageProfile["visits"]> {
  const { primary } = await trafficSource(tx, site);
  const history = await trafficHistory(tx, site);
  if (!history.has(primary)) return null;
  const reader = trafficSpec(primary)!.reader;
  const read = (r: Range) => reader.days(tx, site, r, { pageId, filters: filters.filter((f) => f.dim === "platform") });
  const rows = await read(range);
  const v = rows.reduce((n, r) => n + r.visits, 0);
  const platforms = new Map<PlatformId, number>();
  for (const r of rows) if (r.platform && isUiPlatform(r.platform)) platforms.set(r.platform, (platforms.get(r.platform) ?? 0) + r.visits);
  const byPlatform = [...platforms].map(([platform, n]) => ({ platform, v: n })).sort((x, y) => y.v - x.v);
  const keyEvents = rows.reduce((n, r) => n + (r.keyEvents ?? 0), 0);
  let delta: Delta | undefined;
  if (compare && (history.get(primary) ?? "9999") <= compare.from) {
    delta = deltaOf(v, (await read(compare)).reduce((n, r) => n + r.visits, 0));
  }
  return { v, ...(delta ? { delta } : {}), byPlatform, keyEvents };
}

/** The portfolio's Referred column: each site's AI-referred visits over its window from its primary traffic source, one query for all. */
export async function referredForSites(
  tx: Tx,
  clientIds: string[],
  windows: Array<{ siteId: string; from: IsoDate; to: IsoDate }>,
): Promise<Map<string, PortfolioSite["referred"]>> {
  const out = new Map<string, PortfolioSite["referred"]>();
  if (!windows.length) return out;
  const { rows: picked } = await tx.query<{ site_id: string; source: string }>(
    "select site_id, source from core.site_primary_sources where client_id = any($1) and family = 'traffic' and site_id = any($2)",
    [clientIds, windows.map((w) => w.siteId)],
  );
  const { rows: history } = await tx.query<{ site_id: string; source: TrafficSourceId }>(
    `select distinct site_id, source from rollup.source_coverage_day
      where client_id = any($1) and site_id = any($2) and source = any($3) and state <> 'gap'`,
    [clientIds, windows.map((w) => w.siteId), TRAFFIC_SOURCES.map((s) => s.id)],
  );
  const pickedBy = new Map(picked.filter((p) => isTrafficSource(p.source)).map((p) => [p.site_id, p.source as TrafficSourceId]));
  const has = new Set(history.map((h) => `${h.site_id}|${h.source}`));
  const sourceOf = new Map<string, TrafficSourceId>();
  for (const w of windows) {
    const source = pickedBy.get(w.siteId) ?? TRAFFIC_SOURCES.find((s) => has.has(`${w.siteId}|${s.id}`))?.id;
    if (source && has.has(`${w.siteId}|${source}`)) sourceOf.set(w.siteId, source);
    else out.set(w.siteId, { available: false, reason: "No traffic source holds AI-referred visits for this site yet: connect GA4 or install the collector." });
  }
  const live = windows.filter((w) => sourceOf.has(w.siteId));
  if (!live.length) return out;
  // One query across the sites: logs and GA4 in the referral rollup, the tag in its own (W5-H's rollup.tag_page_day).
  const { rows } = await tx.query<{ site_id: string; visits: string }>(
    `select w.site_id,
            coalesce((select sum(r.visits) from rollup.referral_page_day r
                       where r.client_id = any($1) and r.site_id = w.site_id and r.source = w.source and r.day between w.cf and w.ct), 0)
          + coalesce((select sum(t.sessions) from rollup.tag_page_day t
                       where w.source = 'tag' and t.client_id = any($1) and t.site_id = w.site_id and t.day between w.cf and w.ct), 0) as visits
       from unnest($2::uuid[], $3::text[], $4::date[], $5::date[]) as w(site_id, source, cf, ct)`,
    [clientIds, live.map((w) => w.siteId), live.map((w) => sourceOf.get(w.siteId)!), live.map((w) => w.from), live.map((w) => w.to)],
  );
  const visitsBy = new Map(rows.map((r) => [r.site_id, Number(r.visits)]));
  for (const w of live) {
    const source = sourceOf.get(w.siteId)!;
    out.set(w.siteId, { visits: visitsBy.get(w.siteId) ?? 0, provenance: metricDefinition("ai_referral_sessions", source).provenance });
  }
  return out;
}
