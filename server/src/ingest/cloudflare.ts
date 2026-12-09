// Cloudflare GraphQL → raw → facts (03 §3.1 step 2, §6 one code path).
//
//   cf.backfill  plans a connection's history (≈31 days, what the zone's plan
//                allows) as one window per UTC day, records them in a sync
//                run, and enqueues a cf.pull for each.
//   cf.pull      pulls one window at hour grain with the Wave 1 client, keeps
//                every response as received (object storage +
//                raw.connector_pulls), derives typed rows from those stored
//                bodies (never from the live call), and replaces the window's
//                facts, all in one transaction that also marks the touched
//                local days dirty for the rollup.
//   cf.sync      hourly: yesterday and today again for every live
//                connection, since nothing else feeds a zone until Logpush.
//
// Re-running a pull replaces its window: no duplicate facts, and identical
// responses collapse to one raw record (rollups.test.ts, the smoke run).
// Failures Cloudflare explains are handled here, honouring its waits
// (jobs/retry.ts); anything else throws and pg-boss retries with backoff.

import { createHash } from "node:crypto";
import { blobs } from "../blobs.ts";
import { CLOUDFLARE_ROWS_VERSION, planWindows, pullAiCrawlerRequests, toRow, type CrawlerRequestRow } from "../cloudflare/ai-crawlers.ts";
import { CloudflareError, type RawResponse } from "../cloudflare/client.ts";
import type { AdaptiveLimits } from "../cloudflare/token.ts";
import { db } from "../db.ts";
import { enqueue, type JobData } from "../jobs/boss.ts";
import { retryDelayMs } from "../jobs/retry.ts";
import { log } from "../log.ts";
import { ensurePage, siteRules } from "../pages.ts";
import { cloudflareClient } from "../providers.ts";
import { localDays } from "../rollups/crawl.ts";
import { markDirty } from "../rollups/dirty.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { UrlNormError } from "../url-norm.ts";
import { readSecret } from "../vault.ts";
import type { CloudflareSecret } from "../connections/cloudflare.ts";

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

/** Attempts per window before it is marked failed (the client already retries transient errors twice). */
const MAX_WINDOW_ATTEMPTS = 6;

type LiveConnection = {
  site_id: string;
  external_id: string;
  status: string;
  disconnected_at: Date | null;
  history_seconds: number;
  max_window_seconds: number;
  page_size: number;
  timezone: string;
};

async function liveConnection(tx: Tx, clientId: string, connectionId: string): Promise<LiveConnection | undefined> {
  const { rows } = await tx.query<LiveConnection>(
    `select c.site_id, c.external_id, c.status, c.disconnected_at, c.history_seconds, c.max_window_seconds, c.page_size, s.timezone
       from core.connections c join core.sites s on s.client_id = c.client_id and s.site_id = c.site_id
      where c.client_id = $1 and c.connection_id = $2 and c.external_id is not null`,
    [clientId, connectionId],
  );
  const row = rows[0];
  return row && !row.disconnected_at ? row : undefined;
}

const limitsOf = (c: LiveConnection): AdaptiveLimits => ({
  enabled: true,
  notOlderThanSeconds: c.history_seconds,
  maxDurationSeconds: c.max_window_seconds,
  maxPageSize: c.page_size,
  maxNumberOfFields: 30,
  availableFields: [],
});

// Stay clear of the oldest instant the plan allows: the query must still be inside it when it runs.
const LOOKBACK_MARGIN_MS = 30 * 60_000;

/** cf.backfill: one window per UTC day over the plan's history, as a sync run. */
export async function backfill(data: JobData["cf.backfill"], now = new Date()): Promise<void> {
  await inTenant(scopeOf(data.clientId), async (tx) => {
    const connection = await liveConnection(tx, data.clientId, data.connectionId);
    if (!connection) return;
    // From the next whole hour, so a backfill planned again within the hour asks for the same windows.
    const oldest = new Date(Math.ceil((now.getTime() - connection.history_seconds * 1000 + LOOKBACK_MARGIN_MS) / 3_600_000) * 3_600_000);
    const windows = planWindows(oldest, now, connection.max_window_seconds);
    const { rows } = await tx.query<{ sync_run_id: string }>(
      `insert into ops.sync_runs (client_id, connection_id, kind, window_from, window_to, windows_total)
       values ($1, $2, 'backfill', $3, $4, $5) returning sync_run_id`,
      [data.clientId, data.connectionId, oldest, now, windows.length],
    );
    const syncRunId = rows[0]!.sync_run_id;
    for (const w of windows) {
      await upsertWindow(tx, data.clientId, data.connectionId, { from: w.from, to: w.to, partialDay: w.partialDay, syncRunId });
      // Newest first, so the Overview fills from today backwards.
      await enqueue(
        tx,
        "cf.pull",
        { clientId: data.clientId, connectionId: data.connectionId, syncRunId, from: w.from.toISOString(), to: w.to.toISOString() },
        { priority: Math.floor(w.from.getTime() / 86_400_000) },
      );
    }
  });
}

async function upsertWindow(tx: Tx, clientId: string, connectionId: string, w: { from: Date; to: Date; partialDay: boolean; syncRunId: string | null }) {
  await tx.query(
    `insert into ops.sync_windows (client_id, connection_id, window_from, window_to, status, partial_day, sync_run_id)
     values ($1, $2, $3, $4, 'pending', $5, $6)
     on conflict (client_id, connection_id, window_from) do update
       set window_to = excluded.window_to, partial_day = excluded.partial_day,
           sync_run_id = coalesce(excluded.sync_run_id, ops.sync_windows.sync_run_id), updated_at = now()
       where ops.sync_windows.status <> 'done' or excluded.window_to > ops.sync_windows.window_to`,
    [clientId, connectionId, w.from, w.to, w.partialDay, w.syncRunId],
  );
}

/** cf.sync: yesterday and today (UTC) for every live connection. */
export async function syncAll(now = new Date()): Promise<number> {
  const { rows } = await db().query<{ client_id: string; connection_id: string }>(
    "select client_id, connection_id from ops.live_connections('cloudflare')",
  );
  const today = new Date(Math.floor(now.getTime() / 86_400_000) * 86_400_000);
  const yesterday = new Date(today.getTime() - 86_400_000);
  for (const row of rows) {
    await inTenant(scopeOf(row.client_id), async (tx) => {
      const connection = await liveConnection(tx, row.client_id, row.connection_id);
      if (!connection || connection.status === "backfilling") return;
      for (const [from, to] of [[yesterday, today], [today, now]] as const) {
        await upsertWindow(tx, row.client_id, row.connection_id, { from, to, partialDay: to === now, syncRunId: null });
        await enqueue(tx, "cf.pull", { clientId: row.client_id, connectionId: row.connection_id, syncRunId: null, from: from.toISOString(), to: to.toISOString() });
      }
    });
  }
  return rows.length;
}

/** What Cloudflare said, kept: object storage + raw.connector_pulls. Returns each crawler-query response with its pull id. */
async function storeResponses(
  tx: Tx,
  data: JobData["cf.pull"],
  responses: RawResponse[],
): Promise<Array<{ pullId: string; bodyText: string }>> {
  const kept: Array<{ pullId: string; bodyText: string }> = [];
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
      [data.clientId, data.connectionId, data.syncRunId, data.from, data.to, r.url, r.requestBody, requestSha,
        r.status, blob.key, blob.sha256, blob.bytes, r.receivedAt],
    );
    const pullId =
      inserted.rows[0]?.pull_id ??
      (
        await tx.query<{ pull_id: string }>(
          `select pull_id from raw.connector_pulls
            where client_id = $1 and connection_id = $2 and request_sha256 = $3 and body_sha256 = $4`,
          [data.clientId, data.connectionId, requestSha, blob.sha256],
        )
      ).rows[0]!.pull_id;
    if (r.requestBody?.includes("AiCrawlerRequests")) kept.push({ pullId, bodyText: r.bodyText });
  }
  return kept;
}

type Group = Parameters<typeof toRow>[2];

/** The stored crawler-query bodies → rows, each with the pull it came from. */
export function deriveRows(zoneId: string, pulls: Array<{ pullId: string; bodyText: string }>): Array<CrawlerRequestRow & { pullId: string }> {
  const rows: Array<CrawlerRequestRow & { pullId: string }> = [];
  for (const pull of pulls) {
    const body = JSON.parse(pull.bodyText) as { data?: { viewer?: { zones?: Array<{ httpRequestsAdaptiveGroups?: Group[] }> } } };
    for (const group of body.data?.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups ?? []) {
      const row = toRow(zoneId, "hour", group);
      if (row) rows.push({ ...row, pullId: pull.pullId });
    }
  }
  return rows;
}

const rowKey = (r: CrawlerRequestRow) => createHash("sha256").update(JSON.stringify([r.host, r.path, r.userAgent, r.status])).digest().subarray(0, 16);

/** Replaces the window's facts with the derived rows; returns how many were written and how many weren't the site's. */
async function writeFacts(
  tx: Tx,
  data: JobData["cf.pull"],
  siteId: string,
  rows: Array<CrawlerRequestRow & { pullId: string }>,
): Promise<{ written: number; offSite: number }> {
  await tx.query("delete from facts.cloudflare_rows where client_id = $1 and connection_id = $2 and hour >= $3 and hour < $4", [
    data.clientId,
    data.connectionId,
    data.from,
    data.to,
  ]);
  const site = await siteRules(tx, siteId);
  if (!site) return { written: 0, offSite: rows.length };

  // One ensurePage per distinct URL, dated by its earliest hour.
  const pages = new Map<string, { pageId: string } | null>();
  const urls = new Map<string, string>();
  for (const r of rows) {
    const url = `https://${r.host}${r.path}`;
    const first = urls.get(url);
    if (!first || r.hour! < first) urls.set(url, r.hour!);
  }
  for (const [url, hour] of urls) {
    try {
      const { page } = await ensurePage(tx, site, url, "cloudflare", new Date(hour));
      pages.set(url, { pageId: page.id });
    } catch (err) {
      // A host the zone serves that isn't one of the site's (another subdomain), or a path url_norm refuses.
      if (!(err instanceof UrlNormError)) throw err;
      pages.set(url, null);
    }
  }

  let offSite = 0;
  const columns: unknown[][] = Array.from({ length: 14 }, () => []);
  const seen = new Set<string>();
  for (const r of rows) {
    const page = pages.get(`https://${r.host}${r.path}`);
    if (!page) {
      offSite++;
      continue;
    }
    const key = rowKey(r);
    // Keyset paging returns each row once; a repeat would be the same row.
    if (seen.has(`${r.hour}|${key.toString("hex")}`)) continue;
    seen.add(`${r.hour}|${key.toString("hex")}`);
    const values = [r.hour, key, page.pageId, r.host, r.path, r.userAgent, r.status, r.crawlerId, Math.round(r.requests), r.sampleInterval,
      r.confidence?.lower ?? null, r.confidence?.upper ?? null, r.confidence?.sampleSize ?? null, r.pullId];
    values.forEach((v, i) => columns[i]!.push(v));
  }
  if (columns[0]!.length) {
    await tx.query(
      `insert into facts.cloudflare_rows
         (client_id, site_id, connection_id, hour, row_key, page_id, host, path, user_agent, status, crawler_id, requests,
          sample_interval, ci_lower, ci_upper, ci_sample_size, pull_id, deriver_version)
       select $1, $2, $3, u.* , $18
         from unnest($4::timestamptz[], $5::bytea[], $6::bigint[], $7::text[], $8::text[], $9::text[], $10::int[], $11::text[],
                     $12::bigint[], $13::numeric[], $14::numeric[], $15::numeric[], $16::bigint[], $17::bigint[]) as u`,
      [data.clientId, siteId, data.connectionId, ...columns, CLOUDFLARE_ROWS_VERSION],
    );
  }
  return { written: columns[0]!.length, offSite };
}

/** Recounts a sync run from its windows and closes it when every window is settled. */
async function settleRun(tx: Tx, clientId: string, syncRunId: string | null): Promise<void> {
  if (!syncRunId) return;
  await tx.query(
    `with counts as (
       select count(*) filter (where status = 'done') as done, count(*) filter (where status = 'failed') as failed,
              coalesce(sum(rows) filter (where status = 'done'), 0) as rows,
              max(error) filter (where status = 'failed') as error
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
  // A finished backfill makes the connection healthy (or says what went wrong).
  await tx.query(
    `update core.connections k
        set status = case when r.status = 'failed' then 'provider_error' else 'healthy' end,
            status_note = case when r.status = 'failed' then 'The backfill failed: ' || coalesce(r.error, 'unknown error')
                               when r.status = 'partial' then r.windows_failed || ' of ' || r.windows_total || ' days couldn''t be pulled.'
                               else null end,
            updated_at = now()
       from ops.sync_runs r
      where r.client_id = $1 and r.sync_run_id = $2 and r.status <> 'running' and r.kind = 'backfill'
        and k.client_id = r.client_id and k.connection_id = r.connection_id and k.status = 'backfilling'`,
    [clientId, syncRunId],
  );
}

const BROKEN_KIND: Partial<Record<CloudflareError["kind"], { status: string; note: string }>> = {
  auth: { status: "token_expired", note: "Cloudflare rejected the token. Create a new one and add the connection again." },
  permission: { status: "insufficient_scope", note: "The token can no longer read this zone's analytics (Zone → Analytics → Read)." },
};

/** cf.pull: one window, end to end. */
export async function pull(data: JobData["cf.pull"]): Promise<void> {
  const prepared = await inTenant(scopeOf(data.clientId), async (tx) => {
    const connection = await liveConnection(tx, data.clientId, data.connectionId);
    if (!connection || ["token_expired", "reauth_required", "insufficient_scope", "paused_by_user"].includes(connection.status)) return null;
    const secret = await readSecret<CloudflareSecret>(tx, { clientId: data.clientId, connectionId: data.connectionId, provider: "cloudflare" });
    if (!secret) return null;
    const { rows } = await tx.query<{ attempts: number }>(
      `update ops.sync_windows set attempts = attempts + 1, updated_at = now()
        where client_id = $1 and connection_id = $2 and window_from = $3 returning attempts`,
      [data.clientId, data.connectionId, data.from],
    );
    return { connection, secret, attempts: rows[0]?.attempts ?? 1 };
  });
  if (!prepared) return;
  const { connection, secret, attempts } = prepared;

  const responses: RawResponse[] = [];
  let result: Awaited<ReturnType<typeof pullAiCrawlerRequests>> | null = null;
  let failure: CloudflareError | null = null;
  try {
    result = await pullAiCrawlerRequests(cloudflareClient(secret.reveal().token, (r) => responses.push(r)), {
      zoneId: connection.external_id,
      from: new Date(data.from),
      to: new Date(data.to),
      grain: "hour",
      limits: limitsOf(connection),
    });
  } catch (err) {
    if (!(err instanceof CloudflareError)) throw err;
    failure = err;
  }

  const retry =
    failure && ["rate_limited", "unavailable", "network"].includes(failure.kind) && attempts < MAX_WINDOW_ATTEMPTS
      ? retryDelayMs(attempts, failure.retryAfterMs)
      : null;

  await inTenant(scopeOf(data.clientId), async (tx) => {
    // One writer per window at a time: a backfill and the hourly sync can overlap.
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`cf.pull:${data.connectionId}:${data.from}`]);
    const pulls = await storeResponses(tx, data, responses);
    const days = await localDays(tx, new Date(data.from), new Date(data.to), connection.timezone);

    if (result) {
      const { written, offSite } = await writeFacts(tx, data, connection.site_id, deriveRows(connection.external_id, pulls));
      const window = result.windows[0];
      await tx.query(
        `update ops.sync_windows
            set status = 'done', complete = $4, rows = $5, error = $6, window_to = $7, updated_at = now()
          where client_id = $1 and connection_id = $2 and window_from = $3`,
        [data.clientId, data.connectionId, data.from, result.windows.every((w) => w.complete), written,
          offSite ? `${offSite} rows were for hosts that aren't this site's.` : null, window?.to ?? data.to],
      );
      await tx.query(
        `update core.connections
            set last_sync_at = now(), updated_at = now(),
                status = case when status in ('rate_limited', 'provider_error', 'stale') then 'healthy' else status end,
                status_note = case when status in ('rate_limited', 'provider_error', 'stale') then null else status_note end
          where client_id = $1 and connection_id = $2`,
        [data.clientId, data.connectionId],
      );
    } else if (failure && retry === null) {
      await tx.query(
        `update ops.sync_windows set status = 'failed', complete = null, error = $4, updated_at = now()
          where client_id = $1 and connection_id = $2 and window_from = $3`,
        [data.clientId, data.connectionId, data.from, `${failure.kind}: ${failure.message}`.slice(0, 1000)],
      );
      const broken = BROKEN_KIND[failure.kind];
      if (broken) {
        await tx.query(
          "update core.connections set status = $3, status_note = $4, updated_at = now() where client_id = $1 and connection_id = $2",
          [data.clientId, data.connectionId, broken.status, broken.note],
        );
      }
    }
    await settleRun(tx, data.clientId, data.syncRunId);
    if (retry !== null) {
      await enqueue(tx, "cf.pull", data, { startAfter: Math.ceil(retry / 1000) });
    } else {
      await markDirty(tx, { clientId: data.clientId, siteId: connection.site_id, source: "cloudflare" }, days);
    }
  });
  if (failure) log.warn(`cf.pull ${data.connectionId} ${data.from}: ${failure.kind}${retry !== null ? `, retrying in ${Math.round(retry / 1000)} s` : ", gave up"}: ${failure.message}`);
}
