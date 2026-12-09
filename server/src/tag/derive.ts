// tag_sessions@1: AI-referred visits from the tag's raw events
// (facts.tag_sessions). A session is every event the collector queued under
// one session id; its row is rebuilt whole from raw whenever one of its
// events arrives, so a retried job or a late page view gives the same row:
//
//   started_at   its earliest event (the browser's corrected clock); day is
//                that instant's date in the site's timezone
//   landing      its first page view from outside the site, through url_norm
//                (ensurePage, first seen by "tag")
//   platform     the AI platform the collector attributed that landing to
//   device       the landing's device class
//   pageviews    page views (a repeated event id counts once, 04 §11.4)
//   key_events   {name: count}
//
// Two jobs can carry events of one session at once: each takes the session's
// advisory lock before reading raw, so the later one sees both and its row wins.

import { ensurePage, type SiteRules } from "../pages.ts";
import type { Tx } from "../tenant.ts";
import { UrlNormError } from "../url-norm.ts";

export const TAG_SESSIONS_VERSION = "tag_sessions@1";

const DAY_MS = 86_400_000;

type RawRow = {
  event_id: string;
  type: "pageview" | "event";
  session_id: string;
  event_time: Date;
  clock_suspect: boolean;
  entry: boolean;
  platform_id: string | null;
  host: string;
  path: string;
  event_name: string | null;
  device: string | null;
};

export type SessionFact = {
  sessionId: string;
  startedAt: Date;
  lastAt: Date;
  landing: { host: string; path: string };
  platform: string;
  device: string | null;
  pageviews: number;
  keyEvents: Record<string, number>;
  clockSuspect: boolean;
};

/** One session's fact from its raw events (any order, repeats folded); null when no AI-referred landing is among them. */
export function sessionOf(events: RawRow[]): SessionFact | null {
  const seen = new Set<string>();
  const sorted = [...events]
    .filter((e) => (seen.has(e.event_id) ? false : (seen.add(e.event_id), true)))
    .sort((a, b) => a.event_time.getTime() - b.event_time.getTime() || a.event_id.localeCompare(b.event_id));
  const landing = sorted.find((e) => e.type === "pageview" && e.entry && e.platform_id);
  if (!landing) return null;
  const keyEvents: Record<string, number> = {};
  for (const e of sorted) if (e.type === "event" && e.event_name) keyEvents[e.event_name] = (keyEvents[e.event_name] ?? 0) + 1;
  return {
    sessionId: landing.session_id,
    startedAt: sorted[0]!.event_time,
    lastAt: sorted.at(-1)!.event_time,
    landing: { host: landing.host, path: landing.path },
    platform: landing.platform_id!,
    device: landing.device,
    pageviews: Math.max(1, sorted.filter((e) => e.type === "pageview").length),
    keyEvents,
    clockSuspect: sorted.some((e) => e.clock_suspect),
  };
}

/**
 * Rebuilds the sessions' facts from raw (events received within `around`),
 * replacing their rows. Returns the local days whose rollups changed: the
 * days the sessions start on, before and after.
 */
export async function deriveSessions(tx: Tx, site: SiteRules, timezone: string, sessionIds: string[], around: { from: Date; to: Date }): Promise<string[]> {
  const ids = [...new Set(sessionIds)].sort();
  if (!ids.length) return [];
  await tx.query("select pg_advisory_xact_lock(hashtextextended(id, 0)) from unnest($1::text[]) id order by id", [ids]);
  const { rows } = await tx.query<RawRow>(
    `select distinct on (event_id) event_id::text, type, session_id::text, event_time, clock_suspect, entry, platform_id, host, path, event_name, device
       from raw.tag_events
      where client_id = $1 and site_id = $2 and session_id = any($3::uuid[]) and received_at >= $4 and received_at < $5 and type <> 'test'
      order by event_id, received_at`,
    [site.clientId, site.siteId, ids, around.from, around.to],
  );
  const bySession = new Map<string, RawRow[]>();
  for (const r of rows) bySession.set(r.session_id, [...(bySession.get(r.session_id) ?? []), r]);

  const facts: Array<SessionFact & { pageId: string }> = [];
  for (const events of bySession.values()) {
    const s = sessionOf(events);
    if (!s) continue;
    try {
      const { page } = await ensurePage(tx, site, `https://${s.landing.host}${s.landing.path}`, "tag", s.startedAt);
      facts.push({ ...s, pageId: page.id });
    } catch (err) {
      // A host that is no longer the site's, or a path url_norm refuses: no page, no session.
      if (!(err instanceof UrlNormError)) throw err;
    }
  }

  const { rows: before } = await tx.query<{ day: string }>(
    "delete from facts.tag_sessions where client_id = $1 and site_id = $2 and session_id = any($3::uuid[]) returning day::text",
    [site.clientId, site.siteId, ids],
  );
  let after: Array<{ day: string }> = [];
  if (facts.length) {
    ({ rows: after } = await tx.query<{ day: string }>(
      `insert into facts.tag_sessions
         (client_id, site_id, session_id, day, started_at, last_at, landing_page_id, platform_id, device, pageviews, key_events, clock_suspect, deriver_version)
       select $1, $2, u.session_id, (u.started_at at time zone $3)::date, u.started_at, u.last_at, u.page_id, u.platform_id, u.device,
              u.pageviews, u.key_events, u.clock_suspect, $4
         from unnest($5::uuid[], $6::timestamptz[], $7::timestamptz[], $8::bigint[], $9::text[], $10::text[], $11::int[], $12::jsonb[], $13::boolean[])
              as u(session_id, started_at, last_at, page_id, platform_id, device, pageviews, key_events, clock_suspect)
       returning day::text`,
      [
        site.clientId, site.siteId, timezone, TAG_SESSIONS_VERSION,
        facts.map((f) => f.sessionId), facts.map((f) => f.startedAt), facts.map((f) => f.lastAt), facts.map((f) => f.pageId),
        facts.map((f) => f.platform), facts.map((f) => f.device), facts.map((f) => f.pageviews), facts.map((f) => JSON.stringify(f.keyEvents)),
        facts.map((f) => f.clockSuspect),
      ],
    ));
  }
  return [...new Set([...before, ...after].map((r) => r.day))].sort();
}

/** The receive-time window that holds a session's events: sessions end with the UTC day, retries come within hours. */
export const aroundReceipt = (from: Date, to: Date = from) => ({ from: new Date(from.getTime() - 2 * DAY_MS), to: new Date(to.getTime() + 2 * DAY_MS) });

/**
 * Re-derives every session that starts on a local day, from raw: what a
 * deriver change runs day by day, and what the tests compare the live path
 * with. Returns the days whose rollups changed.
 */
export async function rederiveTagDay(tx: Tx, site: SiteRules, timezone: string, bounds: { start: Date; end: Date }, day: string): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `select distinct session_id::text as id from raw.tag_events
      where client_id = $1 and site_id = $2 and session_id is not null and entry and event_time >= $3 and event_time < $4
        and received_at >= $5 and received_at < $6
     union
     select session_id::text from facts.tag_sessions where client_id = $1 and site_id = $2 and day = $7`,
    [site.clientId, site.siteId, bounds.start, bounds.end, aroundReceipt(bounds.start).from, aroundReceipt(bounds.end).to, day],
  );
  return deriveSessions(tx, site, timezone, rows.map((r) => r.id), aroundReceipt(bounds.start, bounds.end));
}
