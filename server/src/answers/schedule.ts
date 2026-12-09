// Schedules (02 §3.2, §3.4; uiux 08 §5): answers.schedule, hourly, turns
// each active prompt's schedule into runs.
//
// A slot is one site-local day. A daily prompt has a slot every day, a
// weekly one on its weekday. A slot's samples (1–10 per engine) are spread
// across the day at deterministic times, the day cut into equal parts with
// the sample near the middle of its part, plus a fixed jitter per prompt,
// engine, sample and day: never one moment of a live index measured three
// times, and provider load smoothed.
//
// For each site with active prompts, in one transaction: the slot's run
// batch (unique per site and day, 04 §6), locked, then a run for every
// sample not already in it (prompt × engine × sample: a version or market
// change mid-day doesn't repeat a sample that already ran), each enqueued
// to start at its time. Running the scheduler again for a slot creates
// nothing. Only samples due after the prompt became active run (created or
// resumed at 15:00: the afternoon's samples).
//
// The budget (D8, BR9) is reserved atomically before each provider call
// (runs.execute); a run past the cap fails as budget_exhausted without
// calling anyone, so a spent month shows as a gap with its reason. Before a
// scheduled run calls, runs.execute also drops it if its prompt was paused,
// edited or rescheduled since: the next pass schedules what is wanted now.

import { createHash } from "node:crypto";
import { db } from "../db.ts";
import { DEFAULT_ENGINE_IDS, ENGINES } from "../engine/engines.ts";
import { enqueue } from "../jobs/boss.ts";
import { log } from "../log.ts";
import { ensurePartitions } from "../partitions.ts";
import { dayBounds } from "../rollups/crawl.ts";
import { inTenant, type Tx } from "../tenant.ts";

/** A prompt as its schedule sees it. */
export type Scheduled = {
  promptId: string;
  versionId: string;
  cadence: "daily" | "weekly";
  /** ISO weekday, 1 Monday … 7 Sunday. */
  weekday: number;
  engineIds: string[];
  samples: number;
  market: string;
  activeSince: Date;
};

export type Sample = { engineId: string; sampleIndex: number; at: Date };

/** A number in [0, 1) from the sample's identity: the same every time it is computed. */
function unit(...parts: string[]): number {
  return createHash("sha256").update(parts.join("|")).digest().readUInt32BE(0) / 2 ** 32;
}

/** ISO weekday of a YYYY-MM-DD date. */
export function isoWeekday(day: string): number {
  const d = new Date(`${day}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Whether a prompt has a slot on this site-local day. */
export const hasSlot = (prompt: Pick<Scheduled, "cadence" | "weekday">, day: string) => prompt.cadence === "daily" || isoWeekday(day) === prompt.weekday;

/**
 * The slot's samples for one prompt: per engine this server can run, sample i
 * of n at the middle of the i-th n-th of the day, moved by up to a quarter
 * of a part either way. The bounds are the day's in the site's timezone
 * (23 or 25 hours on a clock change).
 */
export function slotSamples(prompt: Scheduled, day: string, bounds: { start: Date; end: Date }): Sample[] {
  if (!hasSlot(prompt, day)) return [];
  const span = bounds.end.getTime() - bounds.start.getTime();
  const part = span / prompt.samples;
  const samples: Sample[] = [];
  for (const engineId of prompt.engineIds.filter((e) => ENGINES[e])) {
    for (let i = 1; i <= prompt.samples; i++) {
      const jitter = (unit(prompt.promptId, engineId, String(i), day) - 0.5) * 0.5 * part;
      const at = bounds.start.getTime() + (i - 0.5) * part + jitter;
      samples.push({ engineId, sampleIndex: i, at: new Date(Math.round(at / 1000) * 1000) });
    }
  }
  return samples;
}

type PromptRow = {
  prompt_id: string;
  prompt_version_id: string;
  cadence: "daily" | "weekly";
  weekday: number;
  engine_ids: string[] | null;
  samples_per_slot: number | null;
  importance: string;
  market_country: string;
  active_since: Date;
};

/** The site's active prompts with their schedules (or some of them). */
export async function scheduledPrompts(tx: Tx, clientId: string, siteId: string, promptIds: string[] | null = null): Promise<Scheduled[]> {
  const { rows } = await tx.query<PromptRow>(
    `select p.prompt_id::text, v.prompt_version_id::text, p.cadence, p.weekday, p.engine_ids, p.samples_per_slot, p.importance, p.market_country, p.active_since
       from core.prompts p
       join lateral (select prompt_version_id from core.prompt_versions pv where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                      order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
      where p.client_id = $1 and p.site_id = $2 and p.status = 'active' and ($3::uuid[] is null or p.prompt_id = any($3))
      order by p.created_at, p.prompt_id`,
    [clientId, siteId, promptIds],
  );
  return rows.map((r) => ({
    promptId: r.prompt_id,
    versionId: r.prompt_version_id,
    cadence: r.cadence,
    weekday: r.weekday,
    engineIds: r.engine_ids ?? DEFAULT_ENGINE_IDS,
    samples: r.samples_per_slot ?? (r.importance === "core" ? 3 : 1),
    market: r.market_country,
    activeSince: r.active_since,
  }));
}

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

/**
 * One site's slot for `day` (default: today, site time): the batch and the
 * runs it doesn't have yet. Returns the runs created.
 */
export async function scheduleSite(clientId: string, siteId: string, now = new Date(), day?: string): Promise<number> {
  await ensurePartitions([now, new Date(now.getTime() + 2 * 86_400_000)]);
  return inTenant(scopeOf(clientId), async (tx) => {
    const { rows: sites } = await tx.query<{ timezone: string; today: string }>(
      `select timezone, ((($3::timestamptz) at time zone timezone)::date)::text as today from core.sites
        where client_id = $1 and site_id = $2 and archived_at is null`,
      [clientId, siteId, now],
    );
    const site = sites[0];
    if (!site) return 0;
    const slotDay = day ?? site.today;
    const prompts = (await scheduledPrompts(tx, clientId, siteId)).filter((p) => hasSlot(p, slotDay));
    if (!prompts.length) return 0;
    const bounds = await dayBounds(tx, slotDay, site.timezone);

    await tx.query(
      `insert into core.run_batches (client_id, site_id, kind, scheduled_for, slot_day) values ($1, $2, 'schedule', $3, $4)
       on conflict (client_id, site_id, slot_day) where kind = 'schedule' do nothing`,
      [clientId, siteId, bounds.start, slotDay],
    );
    // The lock makes two passes over one slot take turns: the second sees the first's runs.
    const { rows: batches } = await tx.query<{ run_batch_id: string }>(
      "select run_batch_id::text from core.run_batches where client_id = $1 and site_id = $2 and kind = 'schedule' and slot_day = $3 for update",
      [clientId, siteId, slotDay],
    );
    const runBatchId = batches[0]!.run_batch_id;
    const { rows: existing } = await tx.query<{ prompt_id: string; engine_id: string; sample_index: number }>(
      "select prompt_id::text, engine_id, sample_index from core.runs where client_id = $1 and run_batch_id = $2",
      [clientId, runBatchId],
    );
    const have = new Set(existing.map((r) => `${r.prompt_id}|${r.engine_id}|${r.sample_index}`));

    let created = 0;
    for (const prompt of prompts) {
      for (const sample of slotSamples(prompt, slotDay, bounds)) {
        if (sample.at < prompt.activeSince || have.has(`${prompt.promptId}|${sample.engineId}|${sample.sampleIndex}`)) continue;
        const { rows } = await tx.query<{ run_id: string }>(
          `insert into core.runs (client_id, site_id, scheduled_for, run_batch_id, prompt_id, prompt_version_id, engine_id, engine_version,
                                  market_country, sample_index)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           on conflict do nothing returning run_id`,
          [clientId, siteId, sample.at, runBatchId, prompt.promptId, prompt.versionId, sample.engineId, ENGINES[sample.engineId]!.spec.version, prompt.market, sample.sampleIndex],
        );
        if (!rows[0]) continue;
        const wait = Math.max(0, Math.ceil((sample.at.getTime() - now.getTime()) / 1000));
        await enqueue(tx, "runs.execute", { clientId, runId: rows[0].run_id, scheduledFor: sample.at.toISOString() }, wait ? { startAfter: wait } : {});
        created++;
      }
    }
    return created;
  });
}

/** answers.schedule: today's slot for every site with active prompts. `only` limits it to some sites (tests). */
export async function scheduleAll(now = new Date(), only?: string[]): Promise<number> {
  const { rows } = await db().query<{ client_id: string; site_id: string }>("select client_id, site_id from ops.scheduled_prompt_sites()");
  let created = 0;
  for (const row of rows.filter((r) => !only || only.includes(r.site_id))) {
    try {
      created += await scheduleSite(row.client_id, row.site_id, now);
    } catch (err) {
      // One site's trouble doesn't hold up the others; the next hour tries again.
      log.error(`schedule site ${row.site_id}:`, err);
    }
  }
  return created;
}

/**
 * When each prompt runs next: its earliest queued scheduled run still ahead,
 * else the first sample of its next slot after today (site time). Null for
 * prompts that don't run (paused, archived, no engine this server runs).
 */
export async function nextRuns(tx: Tx, clientId: string, siteId: string, timezone: string, now = new Date()): Promise<Map<string, string>> {
  const next = new Map<string, string>();
  const { rows: queued } = await tx.query<{ prompt_id: string; at: Date }>(
    `select r.prompt_id::text, min(r.scheduled_for) as at
       from core.runs r
       join core.run_batches b on b.client_id = r.client_id and b.run_batch_id = r.run_batch_id
       join core.prompts p on p.client_id = r.client_id and p.prompt_id = r.prompt_id and p.status = 'active'
      where r.client_id = $1 and r.site_id = $2 and r.status = 'queued' and b.kind = 'schedule' and r.scheduled_for > $3
      group by r.prompt_id`,
    [clientId, siteId, now],
  );
  for (const q of queued) next.set(q.prompt_id, q.at.toISOString());
  const prompts = (await scheduledPrompts(tx, clientId, siteId)).filter((p) => !next.has(p.promptId) && p.engineIds.some((e) => ENGINES[e]));
  if (!prompts.length) return next;
  const { rows: days } = await tx.query<{ day: string }>(
    `select (((($1::timestamptz) at time zone $2)::date + n))::text as day from generate_series(1, 7) n order by n`,
    [now, timezone],
  );
  for (const prompt of prompts) {
    const day = days.find((d) => hasSlot(prompt, d.day))?.day;
    if (!day) continue;
    const samples = slotSamples(prompt, day, await dayBounds(tx, day, timezone));
    const first = samples.map((s) => s.at.getTime()).sort((a, b) => a - b)[0];
    if (first !== undefined) next.set(prompt.promptId, new Date(first).toISOString());
  }
  return next;
}
