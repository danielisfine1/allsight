// The GA4 reports AllSight asks for, and ga4_rows@1: the deriver from their
// stored answers to typed rows (facts.ga4_rows). Never a live call.
//
//   ai_landings     AI-referred sessions per date × landing page × session
//                   source / medium / default channel: sessions, engaged
//                   sessions, key events
//   totals          every session per date (the AI share's denominator), and
//                   every key event
//   ai_key_events   key events in AI-referred sessions per date × source ×
//                   channel × event name
//
// "AI-referred" is one of two methods, never both counted (a row is one
// session tuple): GA4's own "AI Assistant" default channel (since May 2026,
// referrer-based, not retroactive, misses ChatGPT's referrer-less clicks), or
// a session source on AllSight's AI referrer list (crawlers/referrers.ts:
// the hosts and the utm_source values, so ChatGPT's utm_source=chatgpt.com
// and history before the channel count too). One dimension filter asks for
// both. A source the list names gives the platform; an AI Assistant row from
// a source it doesn't name has no platform (in totals, never its own).
// Google's AI Overviews and AI Mode look like organic search and are in
// neither (01 §3).

import { createHash } from "node:crypto";
import { AI_REFERRERS } from "../crawlers/referrers.ts";
import type { ReportResponse } from "./google.ts";

export const GA4_ROWS_VERSION = "ga4_rows@1";

export type ReportKind = "ai_landings" | "totals" | "ai_key_events";
export const REPORT_KINDS: ReportKind[] = ["ai_landings", "totals", "ai_key_events"];

/** GA4's name for its native AI channel (sessionDefaultChannelGroup). */
export const AI_CHANNEL = "AI Assistant";

/** Rows per page; GA4 allows up to 250,000. */
export const PAGE_SIZE = 10_000;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** RE2, whole-value match, case-insensitive: a listed host (or a subdomain of one), or a listed utm_source value. */
export function aiSourcePattern(): string {
  const hosts = [...new Set(AI_REFERRERS.flatMap((r) => r.hosts))].map(escape);
  const utm = [...new Set(AI_REFERRERS.flatMap((r) => r.utmSources))].filter((v) => !AI_REFERRERS.some((r) => r.hosts.includes(v))).map(escape);
  return `([a-z0-9-]+\\.)*(${hosts.join("|")})|${utm.join("|")}`;
}

const AI_FILTER = () => ({
  orGroup: {
    expressions: [
      { filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { matchType: "EXACT", value: AI_CHANNEL, caseSensitive: false } } },
      { filter: { fieldName: "sessionSource", stringFilter: { matchType: "FULL_REGEXP", value: aiSourcePattern(), caseSensitive: false } } },
    ],
  },
});

const dims = (...names: string[]) => names.map((name) => ({ name }));

/** The runReport body for a report over [from, to] (GA4 dates, the property's timezone), one page. */
export function reportBody(kind: ReportKind, range: { from: string; to: string }, offset = 0): Record<string, unknown> {
  const base = { dateRanges: [{ startDate: range.from, endDate: range.to }], limit: PAGE_SIZE, offset, returnPropertyQuota: true, keepEmptyRows: false };
  switch (kind) {
    case "ai_landings":
      return {
        ...base,
        dimensions: dims("date", "landingPage", "sessionSource", "sessionMedium", "sessionDefaultChannelGroup"),
        metrics: dims("sessions", "engagedSessions", "keyEvents"),
        dimensionFilter: AI_FILTER(),
        orderBys: [{ dimension: { dimensionName: "date" } }, { metric: { metricName: "sessions" }, desc: true }],
      };
    case "totals":
      return { ...base, dimensions: dims("date"), metrics: dims("sessions", "keyEvents"), orderBys: [{ dimension: { dimensionName: "date" } }] };
    case "ai_key_events":
      return {
        ...base,
        dimensions: dims("date", "sessionSource", "sessionDefaultChannelGroup", "eventName"),
        metrics: dims("keyEvents"),
        dimensionFilter: AI_FILTER(),
        metricFilter: { filter: { fieldName: "keyEvents", numericFilter: { operation: "GREATER_THAN", value: { doubleValue: 0 } } } },
        orderBys: [{ dimension: { dimensionName: "date" } }],
      };
  }
}

/** Which report a stored request body asked for. */
export function reportOf(requestBody: string | null): ReportKind | null {
  if (!requestBody) return null;
  let body: { dimensions?: Array<{ name?: string }> };
  try {
    body = JSON.parse(requestBody);
  } catch {
    return null;
  }
  const names = (body.dimensions ?? []).map((d) => d.name).join(",");
  if (names === "date,landingPage,sessionSource,sessionMedium,sessionDefaultChannelGroup") return "ai_landings";
  if (names === "date") return "totals";
  if (names === "date,sessionSource,sessionDefaultChannelGroup,eventName") return "ai_key_events";
  return null;
}

/** The AI platform a GA4 session source names: a listed host (www. and subdomains too), or a listed utm_source value. */
export function sourcePlatform(source: string | null | undefined): string | null {
  const s = (source ?? "").trim().toLowerCase().replace(/\.+$/, "");
  if (!s || s === "(direct)" || s === "(not set)") return null;
  for (const r of AI_REFERRERS) {
    if (r.hosts.some((h) => s === h || s.endsWith(`.${h}`))) return r.platform;
  }
  return AI_REFERRERS.find((r) => r.utmSources.includes(s))?.platform ?? null;
}

/** "20261019" → "2026-10-19". */
export function isoDate(gaDate: string): string | null {
  return /^\d{8}$/.test(gaDate) ? `${gaDate.slice(0, 4)}-${gaDate.slice(4, 6)}-${gaDate.slice(6, 8)}` : null;
}

export type Ga4Row = {
  report: ReportKind;
  day: string;
  rowKey: Buffer;
  landingPage: string | null;
  source: string | null;
  medium: string | null;
  channel: string | null;
  eventName: string | null;
  platform: string | null;
  method: "ai_channel" | "referrer" | null;
  sessions: number | null;
  engaged: number | null;
  keyEvents: number | null;
  thresholded: boolean;
  sampled: boolean;
};

/** What a response's metadata says about its numbers. */
export function responseFlags(body: ReportResponse): { thresholded: boolean; sampled: boolean } {
  const m = body.metadata ?? {};
  return { thresholded: m.subjectToThresholding === true, sampled: (m.samplingMetadatas?.length ?? 0) > 0 || m.dataLossFromOtherRow === true };
}

const num = (v: string | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

/** The stored answer of one report page → typed rows. Rows outside the AI methods (a filter GA4 applied loosely) are dropped. */
export function deriveRows(kind: ReportKind, body: ReportResponse): Ga4Row[] {
  const flags = responseFlags(body);
  const dimNames = (body.dimensionHeaders ?? []).map((h) => h.name);
  const metricNames = (body.metricHeaders ?? []).map((h) => h.name);
  const out: Ga4Row[] = [];
  for (const row of body.rows ?? []) {
    const d = (name: string) => row.dimensionValues?.[dimNames.indexOf(name)]?.value ?? null;
    const m = (name: string) => (metricNames.includes(name) ? num(row.metricValues?.[metricNames.indexOf(name)]?.value) : null);
    const day = isoDate(d("date") ?? "");
    if (!day) continue;
    const source = d("sessionSource");
    const channel = d("sessionDefaultChannelGroup");
    const platform = kind === "totals" ? null : sourcePlatform(source);
    const method = kind === "totals" ? null : channel?.toLowerCase() === AI_CHANNEL.toLowerCase() ? "ai_channel" : platform ? "referrer" : null;
    if (kind !== "totals" && !method) continue;
    const landingPage = kind === "ai_landings" ? d("landingPage") : null;
    const medium = kind === "ai_landings" ? d("sessionMedium") : null;
    const eventName = kind === "ai_key_events" ? d("eventName") : null;
    const identity = JSON.stringify([landingPage, source, medium, channel, eventName]);
    out.push({
      report: kind,
      day,
      rowKey: createHash("sha256").update(identity).digest().subarray(0, 16),
      landingPage,
      source,
      medium,
      channel,
      eventName,
      platform,
      method,
      sessions: kind === "ai_key_events" ? null : m("sessions"),
      engaged: kind === "ai_landings" ? m("engagedSessions") : null,
      keyEvents: m("keyEvents"),
      ...flags,
    });
  }
  return out;
}

/** The binding quota numbers a response reported (03 §3.3: 14k tokens per project per property per hour). */
export function quotaOf(body: ReportResponse): { hourRemaining: number | null; dayRemaining: number | null } {
  const q = body.propertyQuota ?? {};
  const hour = [q.tokensPerProjectPerHour?.remaining, q.tokensPerHour?.remaining].filter((v): v is number => typeof v === "number");
  return { hourRemaining: hour.length ? Math.min(...hour) : null, dayRemaining: typeof q.tokensPerDay?.remaining === "number" ? q.tokensPerDay.remaining : null };
}
