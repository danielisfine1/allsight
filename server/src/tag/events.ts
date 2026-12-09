// The tag's jobs (the worker):
//
//   tag.events  one request's queued events (tests, AI-referred sessions), in
//               one transaction: raw as received (a retried job stores
//               nothing twice: same received_at and id), the touched
//               sessions rebuilt (derive.ts), their days marked dirty
//               (source tag), the last test and the last AI event on the install
//   tag.counts  a site's counts for the last minute: ops.tag_counters, the
//               last hit, other hostnames; today's coverage (and days left as
//               a silent gap that a hit now proves alive) marked dirty
//   tag.close   hourly: each tagged site's yesterday dirty until final, so a
//               day closes even when nothing arrives after it
//
// Each is idempotent but for tag.counts, which adds: a retried counts job
// can count a minute twice (counts only, like ops.ingest_counters). Every tag
// job takes its locks in one order (sessions' advisory locks, then the dirty
// windows, then the install row), so concurrent jobs wait, never deadlock.

import { db } from "../db.ts";
import { ensurePartitions } from "../partitions.ts";
import { siteRules } from "../pages.ts";
import { markDirty } from "../rollups/dirty.ts";
import { inTenant, type Tx } from "../tenant.ts";
import type { TagCountsJob, TagEventsJob } from "./collector.ts";
import { aroundReceipt, deriveSessions } from "./derive.ts";

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

async function timezoneOf(tx: Tx, clientId: string, siteId: string): Promise<string | undefined> {
  const { rows } = await tx.query<{ timezone: string }>("select timezone from core.sites where client_id = $1 and site_id = $2", [clientId, siteId]);
  return rows[0]?.timezone;
}

export async function processTagEvents(data: TagEventsJob): Promise<void> {
  await ensurePartitions([data.receivedAt]);
  await inTenant(scopeOf(data.clientId), async (tx) => {
    const site = await siteRules(tx, data.siteId);
    // An archived site's events are dropped (its tag is no longer found).
    if (!site) return;
    const timezone = (await timezoneOf(tx, data.clientId, data.siteId))!;
    const e = data.events;
    await tx.query(
      `insert into raw.tag_events
         (client_id, site_id, received_at, mode, consent, tag_version,
          event_id, type, session_id, event_time, clock_suspect, entry, platform_id, host, path, referrer_origin, utm_source, event_name, test_code, device)
       select $1, $2, $3, $4, $5, $6, u.*
         from unnest($7::uuid[], $8::text[], $9::uuid[], $10::timestamptz[], $11::boolean[], $12::boolean[], $13::text[], $14::text[], $15::text[],
                     $16::text[], $17::text[], $18::text[], $19::text[], $20::text[]) as u
       on conflict do nothing`,
      [
        data.clientId, data.siteId, data.receivedAt, data.mode, data.consent, data.tagVersion,
        e.map((x) => x.id), e.map((x) => x.type), e.map((x) => x.sessionId), e.map((x) => x.at), e.map((x) => x.clockSuspect), e.map((x) => x.entry),
        e.map((x) => x.platform), e.map((x) => x.host), e.map((x) => x.path), e.map((x) => x.ref), e.map((x) => x.utm), e.map((x) => x.name),
        e.map((x) => x.code), e.map((x) => x.device),
      ],
    );

    const sessions = e.map((x) => x.sessionId).filter((id): id is string => id !== null);
    const days = await deriveSessions(tx, site, timezone, sessions, aroundReceipt(new Date(data.receivedAt)));
    await markDirty(tx, { clientId: data.clientId, siteId: data.siteId, source: "tag" }, days);

    const test = e.filter((x) => x.type === "test").at(-1);
    await tx.query(
      `update core.tag_installs
          set last_ai_at = case when $3::timestamptz is null then last_ai_at else greatest(last_ai_at, $3::timestamptz) end,
              tag_version = $4,
              last_test_at = case when $5::text is null then last_test_at else $6::timestamptz end,
              last_test_code = coalesce($5, last_test_code),
              last_test_host = case when $5::text is null then last_test_host else $7 end,
              last_test_path = case when $5::text is null then last_test_path else $8 end,
              last_test_consent = case when $5::text is null then last_test_consent else $9 end
        where client_id = $1 and site_id = $2`,
      [data.clientId, data.siteId, sessions.length ? data.receivedAt : null, data.tagVersion, test?.code ?? null, data.receivedAt,
        test?.host ?? null, test?.path.slice(0, 300) ?? null, data.consent],
    );
  });
}

type Rejected = { host: string; count: number; lastSeenAt: string };

/** The install's rejected hostnames with this minute's: counts added, the 5 seen last kept. */
export function mergeRejected(current: Rejected[], fresh: Rejected[]): Rejected[] {
  const byHost = new Map(current.map((r) => [r.host, { ...r }]));
  for (const r of fresh) {
    const had = byHost.get(r.host);
    byHost.set(r.host, had ? { host: r.host, count: had.count + r.count, lastSeenAt: had.lastSeenAt > r.lastSeenAt ? had.lastSeenAt : r.lastSeenAt } : { ...r });
  }
  return [...byHost.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)).slice(0, 5);
}

export async function recordTagCounts(data: TagCountsJob, now = new Date()): Promise<void> {
  await inTenant(scopeOf(data.clientId), async (tx) => {
    const timezone = await timezoneOf(tx, data.clientId, data.siteId);
    if (!timezone) return;
    const hours = Object.entries(data.hours);
    const col = (k: keyof TagCountsJob["hours"][string]) => hours.map(([, c]) => c[k]);
    if (hours.length) {
      await tx.query(
        `insert into ops.tag_counters as c (client_id, site_id, hour, views, landings, ai_events, tests, bots, other_host, no_consent, late, limited)
         select $1, $2, u.* from unnest($3::timestamptz[], $4::int[], $5::int[], $6::int[], $7::int[], $8::int[], $9::int[], $10::int[], $11::int[], $12::int[]) as u
         on conflict (client_id, site_id, hour) do update
           set views = c.views + excluded.views, landings = c.landings + excluded.landings, ai_events = c.ai_events + excluded.ai_events,
               tests = c.tests + excluded.tests, bots = c.bots + excluded.bots, other_host = c.other_host + excluded.other_host,
               no_consent = c.no_consent + excluded.no_consent, late = c.late + excluded.late, limited = c.limited + excluded.limited`,
        [data.clientId, data.siteId, hours.map(([h]) => h), col("views"), col("landings"), col("aiEvents"), col("tests"), col("bots"),
          col("otherHost"), col("noConsent"), col("late"), col("limited")],
      );
    }
    // Today gets its partial coverage on the first counts of the day; a past day left as a silent gap is alive after all.
    const { rows: due } = await tx.query<{ day: string }>(
      `select (($3::timestamptz) at time zone $4)::date::text as day
        where not exists (select 1 from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'tag'
                            and day = (($3::timestamptz) at time zone $4)::date)
       union
       select day::text from rollup.source_coverage_day
        where client_id = $1 and site_id = $2 and source = 'tag' and state = 'gap' and reason = 'collector_outage'
          and day >= (($3::timestamptz) at time zone $4)::date - 7`,
      [data.clientId, data.siteId, now, timezone],
    );
    await markDirty(tx, { clientId: data.clientId, siteId: data.siteId, source: "tag" }, due.map((r) => r.day));
    // The install row last, as tag.events takes it: dirty windows, then the install (no deadlock between them).
    const { rows } = await tx.query<{ rejected_hosts: Rejected[] }>(
      "select rejected_hosts from core.tag_installs where client_id = $1 and site_id = $2 for update",
      [data.clientId, data.siteId],
    );
    if (!rows[0]) return;
    await tx.query(
      `update core.tag_installs
          set last_hit_host = case when $3::timestamptz is not null and (last_hit_at is null or $3::timestamptz >= last_hit_at) then $4 else last_hit_host end,
              last_hit_path = case when $3::timestamptz is not null and (last_hit_at is null or $3::timestamptz >= last_hit_at) then $5 else last_hit_path end,
              last_hit_at = case when $3::timestamptz is null then last_hit_at else greatest(last_hit_at, $3::timestamptz) end,
              tag_version = coalesce($6, tag_version),
              rejected_hosts = $7::jsonb
        where client_id = $1 and site_id = $2`,
      [data.clientId, data.siteId, data.lastHit?.at ?? null, data.lastHit?.host ?? null, data.lastHit?.path ?? null, data.tagVersion,
        JSON.stringify(mergeRejected(rows[0].rejected_hosts, data.rejected))],
    );
  });
}

/** tag.close (hourly): every tagged site's yesterday (its time) dirty until its coverage is final. */
export async function closeTagDays(now = new Date(), only?: string[]): Promise<number> {
  const { rows: live } = await db().query<{ client_id: string; site_id: string }>("select client_id, site_id from ops.live_tag_sites()");
  const rows = only ? live.filter((r) => only.includes(r.site_id)) : live;
  let marked = 0;
  for (const row of rows) {
    await inTenant(scopeOf(row.client_id), async (tx) => {
      const { rows: open } = await tx.query<{ day: string }>(
        `select ((($3::timestamptz) at time zone s.timezone)::date - 1)::text as day
           from core.sites s
          where s.client_id = $1 and s.site_id = $2
            and not exists (select 1 from rollup.source_coverage_day c
                             where c.client_id = s.client_id and c.site_id = s.site_id and c.source = 'tag'
                               and c.day = (($3::timestamptz) at time zone s.timezone)::date - 1 and c.state = 'final')`,
        [row.client_id, row.site_id, now],
      );
      if (!open.length) return;
      await markDirty(tx, { clientId: row.client_id, siteId: row.site_id, source: "tag" }, [open[0]!.day]);
      marked++;
    });
  }
  return marked;
}
