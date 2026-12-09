import "server-only";
import { callServer, ServerError } from "@/lib/server";
import { query } from ".";
import { demo, isDemoSite } from "./demo";
import * as fx from "./fixtures/setup";
import type { IsoDate } from "@/lib/dates";
import type { AnalyticsQuery, Filter, Ga4CallbackResult, Ga4PropertyList, Ga4Setup, SourceStatus, TrafficReport, TrafficSourceId, TrafficSourceSummary } from "./types";

// Traffic (W5-D, uiux 04 C13) and the GA4 connector (04 D2): the section's
// report, the site's primary traffic source, and connecting GA4 with Google
// OAuth (server/src/api/traffic.ts, server/src/connections/ga4.ts). Tokens
// never reach the web app: it sends the browser to the URL the server makes
// and hands the code Google returns back to the server. A demo site's report
// comes from the fixtures' GA4 numbers; it can't be connected.
//
//   getTraffic               POST /internal/traffic
//   setPrimaryTrafficSource  POST /internal/traffic/primary       (null: back to the default)
//   getGa4Setup              POST /internal/ga4/setup
//   startGa4Connect          POST /internal/ga4/oauth/start       (the consent URL)
//   finishGa4Connect         POST /internal/ga4/oauth/callback    (Google's code or error)
//   getGa4Properties         POST /internal/ga4/properties
//   connectGa4Property       POST /internal/ga4/connect           (history import starts)
//   disconnectGa4            POST /internal/ga4/disconnect        (history kept)
//   syncGa4Now               POST /internal/ga4/sync-now

export type TrafficRequest = { siteId: string; range: { from: IsoDate; to: IsoDate }; compare: { from: IsoDate; to: IsoDate } | null; filters: Filter[]; grain: AnalyticsQuery["grain"] };

export async function getTraffic(userId: string, request: TrafficRequest): Promise<TrafficReport> {
  if (!isDemoSite(request.siteId)) return callServer<TrafficReport>("/internal/traffic", { userId, ...request });
  return demoTraffic(userId, request);
}

/** A demo site: GA4 is its traffic source (the fixtures' numbers through query()); no landing pages or event names. */
async function demoTraffic(userId: string, request: TrafficRequest): Promise<TrafficReport> {
  const base: Omit<AnalyticsQuery, "metrics" | "breakdown"> = {
    scope: { siteIds: [request.siteId] },
    filters: request.filters,
    range: { ...request.range, tz: "site" },
    compare: request.compare ? { mode: "custom", ...request.compare } : { mode: "none" },
    grain: request.grain,
  };
  const [totals, trend] = await Promise.all([
    query(userId, { ...base, metrics: ["ai_referral_sessions", "ai_referral_share", "ai_conversions"], breakdown: [] }),
    query(userId, { ...base, metrics: ["ai_referral_sessions"], breakdown: ["platform"], limit: 6, rest: true }),
  ]);
  const by = Object.fromEntries(totals.series.map((s) => [s.metric, s]));
  const status: SourceStatus = totals.sources.find((s) => s.source === "ga4") ?? { source: "ga4", status: "not_connected", label: "Google Analytics 4", tz: "UTC" };
  const ga4: TrafficSourceSummary = {
    source: "ga4",
    label: status.label,
    provenance: "reported",
    qualifiers: by.ai_referral_sessions?.qualifiers ?? ["delayed_source"],
    unit: { one: "session", many: "sessions" },
    method: "GA4 sessions in its AI Assistant default channel, or whose session source is on AllSight's AI referrer list.",
    status,
    visits: by.ai_referral_sessions ? { v: by.ai_referral_sessions.total.v, ...(by.ai_referral_sessions.delta ? { delta: by.ai_referral_sessions.delta } : {}), points: by.ai_referral_sessions.points } : null,
    share: by.ai_referral_share ? { v: by.ai_referral_share.total.v } : null,
    keyEvents: by.ai_conversions ? { v: by.ai_conversions.total.v } : null,
    methods: null,
    primary: true,
    selectable: true,
  };
  demo(request.siteId);
  return {
    primary: "ga4",
    chosen: false,
    canChoose: false,
    sources: [ga4],
    trend: trend.series,
    handover: null,
    landingPages: [],
    landingPagesTotal: 0,
    keyEvents: by.ai_conversions ? { source: "ga4", series: by.ai_conversions, rows: [] } : null,
  };
}

export async function setPrimaryTrafficSource(userId: string, request: { siteId: string; source: TrafficSourceId | null }): Promise<{ primary: TrafficSourceId; chosen: boolean }> {
  if (isDemoSite(request.siteId)) throw new ServerError(409, "demo", "A demo site's sources can't be changed.");
  return callServer("/internal/traffic/primary", { userId, ...request });
}

export async function getGa4Setup(userId: string, request: { siteId: string; base: string }): Promise<Ga4Setup> {
  if (!isDemoSite(request.siteId)) return callServer<Ga4Setup>("/internal/ga4/setup", { userId, ...request });
  const connection = fx.connections(demo(request.siteId), request.base).find((c) => c.provider === "ga4")!;
  return { configured: false, canManage: false, canSync: false, connection, property: null, account: null, quota: null, accounts: [], siteTimezone: "UTC" };
}

export async function startGa4Connect(userId: string, request: { siteId: string }): Promise<{ url: string }> {
  return callServer<{ url: string }>("/internal/ga4/oauth/start", { userId, ...request });
}

export async function finishGa4Connect(userId: string, request: { state: string; code?: string; error?: string }): Promise<Ga4CallbackResult> {
  // One exchange with Google, then the vault: a little longer than a read.
  return callServer<Ga4CallbackResult>("/internal/ga4/oauth/callback", { userId, ...request }, { timeoutMs: 30_000 });
}

export async function getGa4Properties(userId: string, request: { siteId: string; grantId: string }): Promise<Ga4PropertyList> {
  return callServer<Ga4PropertyList>("/internal/ga4/properties", { userId, ...request }, { timeoutMs: 30_000 });
}

export async function connectGa4Property(userId: string, request: { siteId: string; grantId: string; propertyId: string }): Promise<{ connectionId: string; replaced: boolean }> {
  return callServer("/internal/ga4/connect", { userId, ...request }, { timeoutMs: 45_000 });
}

export async function disconnectGa4(userId: string, request: { siteId: string }): Promise<{ disconnected: boolean }> {
  return callServer("/internal/ga4/disconnect", { userId, ...request });
}

export async function syncGa4Now(userId: string, request: { siteId: string }): Promise<{ queued: boolean }> {
  return callServer("/internal/ga4/sync-now", { userId, ...request });
}
