// ingest.events: one batch the collector accepted, end to end (D20, D23,
// ingest-event-v1 §What AllSight does on arrival). In one transaction:
//
//   raw      every event as received (the collector has already truncated
//            human IPs and trimmed their query and referrer); a retransmitted
//            event (same site, id and time) is stored once
//   facts    the newly stored crawler and AI-referral events, through
//            log_requests@1 (derive.ts): crawler verified, URL → page
//   rollups  the local days touched, marked dirty (source logs)
//   key      last used, which collector and version, the last test event
//   counters accepted, duplicates, tests and drops for the hour
//
// Test events ("Verify installation") are stored in raw and on the key, and
// never become facts. Verification lookups (range files, reverse DNS) happen
// before the transaction. Running the job twice changes nothing: the raw
// insert skips what is there, and only newly stored events are derived.

import type { Collector, IngestEvent } from "../collector/contract.ts";
import { db } from "../db.ts";
import { ensurePartitions } from "../partitions.ts";
import { siteRules } from "../pages.ts";
import { markDirty } from "../rollups/dirty.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { claimsOf, daysOf, writeFacts, type LogRecord } from "./derive.ts";
import { verifyMany } from "./verification.ts";

export type IngestEventsJob = {
  clientId: string;
  siteId: string;
  keyId: string;
  /** When the collector accepted the batch (ISO). */
  receivedAt: string;
  collector: Collector;
  events: IngestEvent[];
  /** Events the collector dropped for a time outside the accepted window. */
  outOfRange: number;
};

type RawRow = {
  event_id: string;
  ts: Date;
  kind: "crawler" | "ai_referral" | "test";
  method: string;
  scheme: "http" | "https";
  host: string;
  path: string;
  query: string | null;
  status: number | null;
  duration_ms: number | null;
  bytes: string | null;
  ip: string | null;
  ua: string;
  referer: string | null;
  headers: Record<string, string> | null;
  cache: string | null;
  collector: string;
  key_id: string;
};

const RAW_COLUMNS = `event_id, ts, kind, method, scheme, host, path, query, status, duration_ms, bytes, host(ip) as ip, ua, referer,
  headers, cache, collector, key_id`;

/** A stored raw event as the deriver's input. */
export function recordOf(row: RawRow): LogRecord | null {
  if (row.kind === "test") return null;
  return {
    origin: "collector",
    requestKey: row.event_id,
    ts: row.ts,
    kind: row.kind,
    method: row.method,
    scheme: row.scheme,
    host: row.host,
    path: row.path,
    query: row.query,
    status: row.status,
    bytes: row.bytes === null ? null : Number(row.bytes),
    durationMs: row.duration_ms,
    cache: row.cache,
    ip: row.ip,
    ua: row.ua,
    referer: row.referer,
    signed: Boolean(row.headers?.["signature-input"]),
    collector: row.collector,
    keyId: row.key_id,
    pullId: null,
  };
}

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

async function storeRaw(tx: Tx, data: IngestEventsJob): Promise<RawRow[]> {
  const e = data.events;
  const { rows } = await tx.query<RawRow>(
    `insert into raw.ingest_events
       (client_id, site_id, key_id, received_at, collector, collector_version, collector_platform,
        event_id, ts, kind, method, scheme, host, path, query, status, duration_ms, bytes, ip, ua, referer, headers, cache, match)
     select $1, $2, $3, $4, $5, $6, $7, u.*
       from unnest($8::text[], $9::timestamptz[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::text[],
                   $16::int[], $17::int[], $18::bigint[], $19::inet[], $20::text[], $21::text[], $22::jsonb[], $23::text[], $24::text[]) as u
     on conflict do nothing
     returning ${RAW_COLUMNS}`,
    [
      data.clientId, data.siteId, data.keyId, data.receivedAt, data.collector.name, data.collector.version, data.collector.platform,
      e.map((x) => x.id), e.map((x) => x.ts), e.map((x) => x.kind), e.map((x) => x.method), e.map((x) => x.scheme), e.map((x) => x.host),
      e.map((x) => x.path), e.map((x) => x.query), e.map((x) => x.status), e.map((x) => x.duration_ms), e.map((x) => x.bytes),
      e.map((x) => x.ip), e.map((x) => x.ua), e.map((x) => x.referer), e.map((x) => (x.headers ? JSON.stringify(x.headers) : null)),
      e.map((x) => x.cache), e.map((x) => x.match),
    ],
  );
  return rows;
}

export async function processEvents(data: IngestEventsJob): Promise<void> {
  await ensurePartitions(data.events.map((e) => e.ts));
  // Network lookups first, outside the transaction. Every event's claim is
  // checked, though only the newly stored ones are derived: a retry is rare.
  const records = data.events.map((e) => recordOf({ ...e, event_id: e.id, ts: new Date(e.ts), bytes: e.bytes === null ? null : String(e.bytes), collector: data.collector.name, key_id: data.keyId }));
  const verdicts = await verifyMany(claimsOf(records.filter((r): r is LogRecord => r !== null)));

  await inTenant(scopeOf(data.clientId), async (tx) => {
    const site = await siteRules(tx, data.siteId);
    // An archived site's events are dropped (its key no longer authenticates).
    if (!site) return;
    const { rows: tz } = await tx.query<{ timezone: string }>("select timezone from core.sites where client_id = $1 and site_id = $2", [
      data.clientId,
      data.siteId,
    ]);
    const stored = await storeRaw(tx, data);
    const tests = stored.filter((r) => r.kind === "test");
    const derived = await writeFacts(tx, site, stored.map(recordOf).filter((r): r is LogRecord => r !== null), verdicts);
    await markDirty(tx, { clientId: data.clientId, siteId: data.siteId, source: "logs" }, await daysOf(tx, derived.times, tz[0]!.timezone));

    const lastTest = tests.sort((a, b) => b.ts.getTime() - a.ts.getTime())[0];
    // At most one write a minute per key, unless something worth recording changed.
    await tx.query(
      `update core.ingest_keys
          set last_used_at = greatest(last_used_at, $3::timestamptz),
              last_collector = $4, last_collector_version = $5, last_collector_platform = $6,
              last_test_at = case when $7::timestamptz is null then last_test_at else greatest(last_test_at, $7::timestamptz) end,
              last_test_event_id = case when $7::timestamptz is not null and (last_test_at is null or $7::timestamptz >= last_test_at)
                                        then $8 else last_test_event_id end
        where client_id = $1 and key_id = $2
          and (last_used_at is null or last_used_at < $3::timestamptz - interval '1 minute' or $7::timestamptz is not null
               or last_collector is distinct from $4 or last_collector_version is distinct from $5
               or last_collector_platform is distinct from $6)`,
      [data.clientId, data.keyId, data.receivedAt, data.collector.name, data.collector.version, data.collector.platform,
        lastTest ? data.receivedAt : null, lastTest?.event_id ?? null],
    );
    await tx.query(
      `insert into ops.ingest_counters as c (client_id, site_id, hour, accepted, duplicates, tests, off_site, not_ai, out_of_range)
       values ($1, $2, date_trunc('hour', $3::timestamptz), $4, $5, $6, $7, $8, $9)
       on conflict (client_id, site_id, hour) do update
         set accepted = c.accepted + excluded.accepted, duplicates = c.duplicates + excluded.duplicates, tests = c.tests + excluded.tests,
             off_site = c.off_site + excluded.off_site, not_ai = c.not_ai + excluded.not_ai, out_of_range = c.out_of_range + excluded.out_of_range`,
      [data.clientId, data.siteId, data.receivedAt, stored.length - tests.length, data.events.length - stored.length, tests.length,
        derived.offSite, derived.notAi, data.outOfRange],
    );
  });
}

/**
 * Re-derives a site's collector facts over [from, to) from raw, replacing
 * them: what a deriver change runs window by window, and what the tests
 * compare the live path with. A repeated event id in the window counts once.
 */
export async function rederiveCollector(clientId: string, siteId: string, from: Date, to: Date): Promise<number> {
  const rows = await inTenant(scopeOf(clientId), async (tx) =>
    (
      await tx.query<RawRow>(
        `select distinct on (event_id) ${RAW_COLUMNS} from raw.ingest_events
          where client_id = $1 and site_id = $2 and ts >= $3 and ts < $4 and kind <> 'test'
          order by event_id, ts`,
        [clientId, siteId, from, to],
      )
    ).rows,
  );
  const records = rows.map(recordOf).filter((r): r is LogRecord => r !== null);
  const verdicts = await verifyMany(claimsOf(records));
  return inTenant(scopeOf(clientId), async (tx) => {
    const site = (await siteRules(tx, siteId))!;
    const { rows: tz } = await tx.query<{ timezone: string }>("select timezone from core.sites where client_id = $1 and site_id = $2", [clientId, siteId]);
    const { rows: before } = await tx.query<{ ts: Date }>(
      `delete from facts.log_requests where client_id = $1 and site_id = $2 and origin = 'collector' and ts >= $3 and ts < $4 returning ts`,
      [clientId, siteId, from, to],
    );
    const derived = await writeFacts(tx, site, records, verdicts);
    await markDirty(tx, { clientId, siteId, source: "logs" }, await daysOf(tx, [...before.map((r) => r.ts), ...derived.times], tz[0]!.timezone));
    return derived.written;
  });
}

/**
 * ingest.close (hourly): for every site with a live key, yesterday in the
 * site's time is marked dirty until its coverage is final, so a day closes
 * (final, or a collector_outage gap) even when nothing arrived after it.
 */
export async function closeDays(now = new Date(), only?: string[]): Promise<number> {
  const { rows: live } = await db().query<{ client_id: string; site_id: string }>("select client_id, site_id from ops.live_ingest_sites()");
  // Tests close their own sites only.
  const rows = only ? live.filter((r) => only.includes(r.site_id)) : live;
  let marked = 0;
  for (const row of rows) {
    await inTenant(scopeOf(row.client_id), async (tx) => {
      const { rows: open } = await tx.query<{ day: string }>(
        `select ((($3::timestamptz) at time zone s.timezone)::date - 1)::text as day
           from core.sites s
          where s.client_id = $1 and s.site_id = $2
            and not exists (select 1 from rollup.source_coverage_day c
                             where c.client_id = s.client_id and c.site_id = s.site_id and c.source = 'logs'
                               and c.day = (($3::timestamptz) at time zone s.timezone)::date - 1 and c.state = 'final')`,
        [row.client_id, row.site_id, now],
      );
      if (!open.length) return;
      await markDirty(tx, { clientId: row.client_id, siteId: row.site_id, source: "logs" }, [open[0]!.day]);
      marked++;
    });
  }
  return marked;
}
