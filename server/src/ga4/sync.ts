// GA4 Data API → raw → facts (03 §3.3, §6 one code path), as jobs:
//
//   ga4.backfill  plans a connection's history as one window per calendar
//                 month, from the property's creation (at most 26 months
//                 back) to the start of the restatement window, in a sync
//                 run, newest first, and queues the recent window too
//   ga4.pull      one window [from, to] of GA4 dates (the property's
//                 timezone): the three reports (reports.ts), paged, every
//                 answer kept as received (object storage +
//                 raw.connector_pulls), typed rows derived from those stored
//                 bodies (ga4_rows@1, never the live answer) replacing the
//                 window's facts, and the touched days marked dirty for the
//                 rollup, in one transaction
//   ga4.sync      every three hours: the last 15 days again for every live
//                 connection (yesterday and today's intraday numbers, and the
//                 14-day restatement window, in one window). It also keeps
//                 each refresh token in use, so none expires unused
//
// Restatement: a value that differs from the one a pull at least two days
// after its day had reported is flagged restated (the qualifier); changes
// before that are GA4 still filling the day in.
//
// Quotas (01 §4): 14,000 tokens per hour per property for AllSight's whole
// Google Cloud project (every client shares it), 200,000 per property per
// day. Each answer reports what is left (returnPropertyQuota); below a floor
// the pull stops and the window waits for the next hour. 429s and 5xx are
// retried here after Google's wait or a backoff (jobs/retry.ts); anything
// else marks the window failed with why.

import { createHash } from "node:crypto";
import { blobs } from "../blobs.ts";
import { db } from "../db.ts";
import { addDays, todayIn } from "../api/dates.ts";
import { enqueue, type JobData } from "../jobs/boss.ts";
import { retryDelayMs } from "../jobs/retry.ts";
import { log } from "../log.ts";
import { ensurePage, siteRules } from "../pages.ts";
import { markDirty } from "../rollups/dirty.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { UrlNormError } from "../url-norm.ts";
import { GoogleError, runReport, type GoogleResponse, type ReportResponse } from "./google.ts";
import { AI_CHANNEL, deriveRows, GA4_ROWS_VERSION, PAGE_SIZE, quotaOf, REPORT_KINDS, reportBody, reportOf, type Ga4Row, type ReportKind } from "./reports.ts";
import { accessToken, forgetAccessToken, markGrantBroken } from "./tokens.ts";

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

/** Days the sync re-pulls: GA4 revises key-event attribution for up to 12 days (01 §4). */
export const RESTATEMENT_DAYS = 14;
/** How far back a backfill goes, at most (the query API reads up to 800 days). */
export const HISTORY_DAYS = 790;
/** A day's sessions settle within 48 hours of its end (01 §4): after that, a change is a restatement. */
export const SETTLE_MS = 48 * 3_600_000;
/** Below this many tokens left in the hour, wait for the next one (a report page costs ~10–50). */
const QUOTA_FLOOR = 300;
const MAX_ATTEMPTS = 6;
const MAX_PAGES = 50;

type Live = {
  site_id: string;
  property_id: string;
  grant_id: string;
  time_zone: string;
  status: string;
  property_created_at: Date | null;
};

async function liveConnection(tx: Tx, clientId: string, connectionId: string): Promise<Live | undefined> {
  const { rows } = await tx.query<Live & { disconnected_at: Date | null }>(
    `select c.site_id, g.property_id, g.grant_id, g.time_zone, c.status, g.property_created_at, c.disconnected_at
       from core.connections c join core.ga4_connections g on g.client_id = c.client_id and g.connection_id = c.connection_id
      where c.client_id = $1 and c.connection_id = $2 and c.source = 'ga4'`,
    [clientId, connectionId],
  );
  const row = rows[0];
  return row && !row.disconnected_at ? row : undefined;
}

/** A GA4 date as the instant ops.sync_windows keys it by: UTC midnight (a convention, not the property's midnight). */
const at = (day: string) => new Date(`${day}T00:00:00Z`);

/** Calendar months from `oldest` to `newest`, newest first, clipped to both ends. */
export function monthWindows(oldest: string, newest: string): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  if (oldest > newest) return out;
  let end = newest;
  while (end >= oldest) {
    const monthStart = `${end.slice(0, 7)}-01`;
    const from = monthStart < oldest ? oldest : monthStart;
    out.push({ from, to: end });
    end = addDays(monthStart, -1);
  }
  return out;
}

async function upsertWindow(tx: Tx, clientId: string, connectionId: string, w: { from: string; to: string; syncRunId: string | null; today: string }) {
  await tx.query(
    `insert into ops.sync_windows (client_id, connection_id, window_from, window_to, status, partial_day, sync_run_id)
     values ($1, $2, $3, $4, 'pending', $5, $6)
     on conflict (client_id, connection_id, window_from) do update
       set window_to = excluded.window_to, partial_day = excluded.partial_day, status = 'pending', complete = null, error = null, attempts = 0,
           sync_run_id = coalesce(excluded.sync_run_id, ops.sync_windows.sync_run_id), updated_at = now()`,
    [clientId, connectionId, at(w.from), at(addDays(w.to, 1)), w.to >= addDays(w.today, -1), w.syncRunId],
  );
}

/** The window the sync pulls: the restatement window through today, in the property's timezone. */
export function recentWindow(timeZone: string, now: Date): { from: string; to: string; today: string } {
  const today = todayIn(timeZone, now);
  return { from: addDays(today, -RESTATEMENT_DAYS), to: today, today };
}

/** ga4.backfill: the property's history as month windows in a sync run, and the recent window. */
export async function backfill(data: JobData["ga4.backfill"], now = new Date()): Promise<void> {
  await inTenant(scopeOf(data.clientId), async (tx) => {
    const c = await liveConnection(tx, data.clientId, data.connectionId);
    if (!c) return;
    const recent = recentWindow(c.time_zone, now);
    const created = c.property_created_at ? todayIn(c.time_zone, c.property_created_at) : null;
    const floor = addDays(recent.today, -HISTORY_DAYS);
    const oldest = created && created > floor ? created : floor;
    const windows = [{ from: recent.from, to: recent.to }, ...monthWindows(oldest, addDays(recent.from, -1))];
    const { rows } = await tx.query<{ sync_run_id: string }>(
      `insert into ops.sync_runs (client_id, connection_id, kind, window_from, window_to, windows_total)
       values ($1, $2, 'backfill', $3, $4, $5) returning sync_run_id`,
      [data.clientId, data.connectionId, at(oldest), at(addDays(recent.today, 1)), windows.length],
    );
    const syncRunId = rows[0]!.sync_run_id;
    await tx.query("update core.connections set status = 'backfilling', status_note = null, updated_at = now() where client_id = $1 and connection_id = $2", [
      data.clientId,
      data.connectionId,
    ]);
    for (const [i, w] of windows.entries()) {
      await upsertWindow(tx, data.clientId, data.connectionId, { ...w, syncRunId, today: recent.today });
      // Newest first: the Traffic screen fills from today backwards.
      await enqueue(tx, "ga4.pull", { clientId: data.clientId, connectionId: data.connectionId, syncRunId, from: w.from, to: w.to }, { priority: windows.length - i });
    }
  });
}

/**
 * Queues the recent window of one connection (the sync, "Sync now",
 * connecting again). At most one per connection every 10 minutes; null when
 * one is already queued.
 */
export async function queueRecentWindow(tx: Tx, clientId: string, connectionId: string, timeZone: string, now = new Date()): Promise<string | null> {
  const recent = recentWindow(timeZone, now);
  await upsertWindow(tx, clientId, connectionId, { ...recent, syncRunId: null });
  return enqueue(
    tx,
    "ga4.pull",
    { clientId, connectionId, syncRunId: null, from: recent.from, to: recent.to },
    { singletonKey: `ga4.recent:${connectionId}`, singletonSeconds: 600 },
  );
}

/** ga4.sync: the recent window again for every live connection. */
export async function syncAll(now = new Date()): Promise<number> {
  const { rows } = await db().query<{ client_id: string; connection_id: string }>("select client_id, connection_id from ops.live_connections('ga4')");
  for (const row of rows) {
    await inTenant(scopeOf(row.client_id), async (tx) => {
      const c = await liveConnection(tx, row.client_id, row.connection_id);
      if (c) await queueRecentWindow(tx, row.client_id, row.connection_id, c.time_zone, now);
    });
  }
  return rows.length;
}

/** Every page of every report for the window; the answers in the order they came. Stops early when the hour's quota runs low. */
async function fetchReports(
  token: string,
  propertyId: string,
  range: { from: string; to: string },
  keep: (r: GoogleResponse) => void,
): Promise<{ complete: boolean; quota: { hourRemaining: number | null; dayRemaining: number | null } }> {
  let quota: { hourRemaining: number | null; dayRemaining: number | null } = { hourRemaining: null, dayRemaining: null };
  for (const kind of REPORT_KINDS) {
    for (let page = 0, offset = 0; page < MAX_PAGES; page++) {
      if (quota.hourRemaining !== null && quota.hourRemaining < QUOTA_FLOOR) return { complete: false, quota };
      const body: ReportResponse = await runReport(token, propertyId, reportBody(kind, range, offset), keep);
      quota = quotaOf(body);
      const got = body.rows?.length ?? 0;
      offset += got;
      if (!got || got < PAGE_SIZE || offset >= (body.rowCount ?? 0)) break;
    }
  }
  return { complete: true, quota };
}

type StoredPull = { pullId: string; kind: ReportKind; bodyText: string };

async function storeResponses(tx: Tx, data: JobData["ga4.pull"], responses: GoogleResponse[]): Promise<StoredPull[]> {
  const kept: StoredPull[] = [];
  for (const r of responses) {
    const blob = await blobs().put(data.clientId, "connector-pulls", r.bodyText, "json");
    const requestSha = createHash("sha256").update(`${r.url}\n${r.requestBody ?? ""}`).digest();
    const inserted = await tx.query<{ pull_id: string }>(
      `insert into raw.connector_pulls
         (client_id, connection_id, sync_run_id, window_from, window_to, request_url, request_body, request_sha256,
          http_status, body_key, body_sha256, body_bytes, received_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       on conflict (client_id, connection_id, request_sha256, body_sha256) do nothing
       returning pull_id`,
      [data.clientId, data.connectionId, data.syncRunId, at(data.from), at(addDays(data.to, 1)), r.url, r.requestBody, requestSha,
        r.status, blob.key, blob.sha256, blob.bytes, r.receivedAt],
    );
    const pullId =
      inserted.rows[0]?.pull_id ??
      (
        await tx.query<{ pull_id: string }>(
          "select pull_id from raw.connector_pulls where client_id = $1 and connection_id = $2 and request_sha256 = $3 and body_sha256 = $4",
          [data.clientId, data.connectionId, requestSha, blob.sha256],
        )
      ).rows[0]!.pull_id;
    const kind = reportOf(r.requestBody);
    if (kind && r.status >= 200 && r.status < 300) kept.push({ pullId, kind, bodyText: r.bodyText });
  }
  return kept;
}

/** The stored report bodies → rows, each with the pull it came from; the same row on two pages is kept once. */
export function rowsFrom(pulls: StoredPull[]): Array<Ga4Row & { pullId: string }> {
  const out: Array<Ga4Row & { pullId: string }> = [];
  const seen = new Set<string>();
  for (const pull of pulls) {
    for (const row of deriveRows(pull.kind, JSON.parse(pull.bodyText) as ReportResponse)) {
      const id = `${row.report}|${row.day}|${row.rowKey.toString("hex")}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ ...row, pullId: pull.pullId });
    }
  }
  return out;
}

/** Replaces the window's facts with the derived rows, flagging restated values. Returns how many rows were written. */
async function writeFacts(tx: Tx, data: JobData["ga4.pull"], c: Live, rows: Array<Ga4Row & { pullId: string }>): Promise<number> {
  // What the earlier pulls said, and whether they were taken after the day had settled.
  const { rows: before } = await tx.query<{ report: string; day: string; row_key: Buffer; sessions: string | null; engaged_sessions: string | null; key_events: string | null; restated: boolean; settled: boolean }>(
    `select f.report, f.day::text as day, f.row_key, f.sessions::text, f.engaged_sessions::text, f.key_events::text, f.restated,
            p.received_at >= ((f.day + 1)::timestamp at time zone $5) + make_interval(secs => $6) as settled
       from facts.ga4_rows f join raw.connector_pulls p on p.client_id = f.client_id and p.pull_id = f.pull_id
      where f.client_id = $1 and f.connection_id = $2 and f.day between $3 and $4`,
    [data.clientId, data.connectionId, data.from, data.to, c.time_zone, SETTLE_MS / 1000],
  );
  const old = new Map(before.map((r) => [`${r.report}|${r.day}|${r.row_key.toString("hex")}`, r]));
  await tx.query("delete from facts.ga4_rows where client_id = $1 and connection_id = $2 and day between $3 and $4", [data.clientId, data.connectionId, data.from, data.to]);

  const site = await siteRules(tx, c.site_id);
  if (!site) return 0;
  // One ensurePage per landing path, on the site's primary host (GA4 gives the path only), dated by its first day.
  const pages = new Map<string, string | null>();
  const firstDay = new Map<string, string>();
  for (const r of rows) {
    if (r.report !== "ai_landings" || !r.landingPage || !r.landingPage.startsWith("/")) continue;
    const first = firstDay.get(r.landingPage);
    if (!first || r.day < first) firstDay.set(r.landingPage, r.day);
  }
  for (const [path, day] of firstDay) {
    try {
      const { page } = await ensurePage(tx, site, `https://${site.primaryHost}${path}`, "ga4", at(day));
      pages.set(path, page.id);
    } catch (err) {
      if (!(err instanceof UrlNormError)) throw err;
      pages.set(path, null);
    }
  }

  const columns: unknown[][] = Array.from({ length: 18 }, () => []);
  for (const r of rows) {
    const prior = old.get(`${r.report}|${r.day}|${r.rowKey.toString("hex")}`);
    const changed =
      !!prior &&
      (Number(prior.sessions ?? 0) !== (r.sessions ?? 0) || Number(prior.engaged_sessions ?? 0) !== (r.engaged ?? 0) || Number(prior.key_events ?? 0) !== (r.keyEvents ?? 0));
    const restated = !!prior && (prior.restated || (changed && prior.settled));
    const values = [r.report, r.day, r.rowKey, r.landingPage ? (pages.get(r.landingPage) ?? null) : null, r.landingPage, r.source, r.medium, r.channel, r.eventName,
      r.platform, r.method, r.sessions, r.engaged, r.keyEvents, r.thresholded, r.sampled, restated, r.pullId];
    values.forEach((v, i) => columns[i]!.push(v));
  }
  if (columns[0]!.length) {
    await tx.query(
      `insert into facts.ga4_rows
         (client_id, site_id, connection_id, report, day, row_key, page_id, landing_page, session_source, session_medium, channel, event_name,
          platform_id, method, sessions, engaged_sessions, key_events, thresholded, sampled, restated, pull_id, deriver_version)
       select $1, $2, $3, u.*, $22
         from unnest($4::text[], $5::date[], $6::bytea[], $7::bigint[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[],
                     $13::text[], $14::text[], $15::bigint[], $16::bigint[], $17::numeric[], $18::boolean[], $19::boolean[], $20::boolean[], $21::bigint[]) as u`,
      [data.clientId, c.site_id, data.connectionId, ...columns, GA4_ROWS_VERSION],
    );
  }
  return columns[0]!.length;
}

/** Recounts a sync run from its windows, closes it when every window is settled, and ends the connection's backfilling. */
async function settleRun(tx: Tx, clientId: string, syncRunId: string | null): Promise<void> {
  if (!syncRunId) return;
  await tx.query(
    `with counts as (
       select count(*) filter (where status = 'done') as done, count(*) filter (where status = 'failed') as failed,
              coalesce(sum(rows) filter (where status = 'done'), 0) as rows, max(error) filter (where status = 'failed') as error
         from ops.sync_windows where client_id = $1 and sync_run_id = $2)
     update ops.sync_runs r
        set windows_done = c.done, windows_failed = c.failed, rows = c.rows, error = c.error,
            status = case when c.done + c.failed < r.windows_total then 'running'
                          when c.failed = 0 then 'succeeded' when c.done = 0 then 'failed' else 'partial' end,
            finished_at = case when c.done + c.failed < r.windows_total then null else coalesce(r.finished_at, now()) end
       from counts c
      where r.client_id = $1 and r.sync_run_id = $2`,
    [clientId, syncRunId],
  );
  await tx.query(
    `update core.connections k
        set status = case when r.status = 'failed' then 'provider_error' else 'healthy' end,
            status_note = case when r.status = 'failed' then 'The history import failed: ' || coalesce(r.error, 'unknown error')
                               when r.status = 'partial' then r.windows_failed || ' of ' || r.windows_total || ' months couldn''t be imported.'
                               else null end,
            updated_at = now()
       from ops.sync_runs r
      where r.client_id = $1 and r.sync_run_id = $2 and r.status <> 'running' and r.kind = 'backfill'
        and k.client_id = r.client_id and k.connection_id = r.connection_id and k.status = 'backfilling'`,
    [clientId, syncRunId],
  );
}

const STOPPED = ["token_expired", "reauth_required", "insufficient_scope", "paused_by_user"];

/** The next hour's start, in seconds from now (when GA4's hourly quota refills), plus a few minutes. */
const nextHourSeconds = (now: Date) => Math.ceil((3_600_000 - (now.getTime() % 3_600_000)) / 1000) + 120;

/** ga4.pull: one window, end to end. */
export async function pull(data: JobData["ga4.pull"], now = new Date()): Promise<void> {
  const prepared = await inTenant(scopeOf(data.clientId), async (tx) => {
    const c = await liveConnection(tx, data.clientId, data.connectionId);
    if (!c || STOPPED.includes(c.status)) return null;
    const { rows } = await tx.query<{ attempts: number }>(
      `update ops.sync_windows set attempts = attempts + 1, updated_at = now()
        where client_id = $1 and connection_id = $2 and window_from = $3 returning attempts`,
      [data.clientId, data.connectionId, at(data.from)],
    );
    return { c, attempts: rows[0]?.attempts ?? 1 };
  });
  if (!prepared) return;
  const { c, attempts } = prepared;

  const responses: GoogleResponse[] = [];
  let result: Awaited<ReturnType<typeof fetchReports>> | null = null;
  let failure: GoogleError | null = null;
  try {
    let token = await accessToken(data.clientId, c.grant_id, now);
    try {
      result = await fetchReports(token, c.property_id, data, (r) => responses.push(r));
    } catch (err) {
      // An access token Google stopped accepting early: mint another, once.
      if (!(err instanceof GoogleError) || err.kind !== "auth") throw err;
      forgetAccessToken(c.grant_id);
      token = await accessToken(data.clientId, c.grant_id, now);
      responses.length = 0;
      result = await fetchReports(token, c.property_id, data, (r) => responses.push(r));
    }
  } catch (err) {
    if (!(err instanceof GoogleError)) throw err;
    failure = err;
  }

  const transient = failure && ["quota", "unavailable", "network"].includes(failure.kind) && attempts < MAX_ATTEMPTS;
  const retry = transient
    ? failure!.kind === "quota" && failure!.retryAfterMs === null
      ? nextHourSeconds(now) * 1000
      : retryDelayMs(attempts, failure!.retryAfterMs)
    : result && !result.complete
      ? nextHourSeconds(now) * 1000
      : null;

  await inTenant(scopeOf(data.clientId), async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`ga4.pull:${data.connectionId}:${data.from}`]);
    const pulls = await storeResponses(tx, data, responses);
    const days: string[] = [];
    for (let d = data.from; d <= data.to; d = addDays(d, 1)) days.push(d);

    if (result?.complete) {
      const rows = rowsFrom(pulls);
      const written = await writeFacts(tx, data, c, rows);
      await tx.query(
        `update ops.sync_windows set status = 'done', complete = true, rows = $4, error = null, attempts = 0, updated_at = now()
          where client_id = $1 and connection_id = $2 and window_from = $3`,
        [data.clientId, data.connectionId, at(data.from), written],
      );
      const channelSeen = rows.some((r) => r.channel?.toLowerCase() === AI_CHANNEL.toLowerCase());
      await tx.query(
        `update core.ga4_connections
            set ai_channel_seen = case when $3 then true else coalesce(ai_channel_seen, false) end,
                quota_hour_remaining = coalesce($4, quota_hour_remaining), quota_day_remaining = coalesce($5, quota_day_remaining),
                quota_checked_at = case when $4::int is null and $5::int is null then quota_checked_at else now() end
          where client_id = $1 and connection_id = $2`,
        [data.clientId, data.connectionId, channelSeen, result.quota.hourRemaining, result.quota.dayRemaining],
      );
      await tx.query(
        `update core.connections
            set last_sync_at = now(), checked_at = now(), updated_at = now(),
                status = case when status in ('rate_limited', 'provider_error', 'stale') then 'healthy' else status end,
                status_note = case when status in ('rate_limited', 'provider_error', 'stale') then null else status_note end
          where client_id = $1 and connection_id = $2`,
        [data.clientId, data.connectionId],
      );
    } else if (result && !result.complete) {
      await tx.query(
        `update core.connections set status = case when status = 'backfilling' then status else 'rate_limited' end,
                status_note = 'GA4''s hourly quota for this property is nearly spent; AllSight continues next hour.', updated_at = now()
          where client_id = $1 and connection_id = $2`,
        [data.clientId, data.connectionId],
      );
    } else if (failure && retry === null) {
      await tx.query(
        `update ops.sync_windows set status = 'failed', complete = null, error = $4, updated_at = now()
          where client_id = $1 and connection_id = $2 and window_from = $3`,
        [data.clientId, data.connectionId, at(data.from), `${failure.kind}: ${failure.message}`.slice(0, 1000)],
      );
      if (failure.kind === "permission" || failure.kind === "not_found") {
        await tx.query("update core.connections set status = 'insufficient_scope', status_note = $3, updated_at = now() where client_id = $1 and connection_id = $2", [
          data.clientId,
          data.connectionId,
          "The Google account that connected GA4 can no longer read this property. Give it Viewer access in GA4 (Admin → Property access management), or connect with an account that has it.",
        ]);
      } else if (failure.kind === "invalid_grant") {
        await markGrantBroken(tx, data.clientId, c.grant_id, "reauth_required", failure.message);
      } else if (failure.kind !== "quota") {
        await tx.query("update core.connections set status = 'provider_error', status_note = $3, updated_at = now() where client_id = $1 and connection_id = $2 and status <> 'backfilling'", [
          data.clientId,
          data.connectionId,
          `GA4 didn't answer properly: ${failure.message}`.slice(0, 500),
        ]);
      }
    }
    await settleRun(tx, data.clientId, data.syncRunId);
    if (retry !== null) await enqueue(tx, "ga4.pull", data, { startAfter: Math.ceil(retry / 1000) });
    // A failed or deferred window still recomputes: its days' coverage says why they are missing.
    await markDirty(tx, { clientId: data.clientId, siteId: c.site_id, source: "ga4" }, days);
  });
  if (failure) log.warn(`ga4.pull ${data.connectionId} ${data.from}..${data.to}: ${failure.kind}${retry !== null ? `, retrying in ${Math.round(retry / 1000)} s` : ", gave up"}: ${failure.message}`);
}

