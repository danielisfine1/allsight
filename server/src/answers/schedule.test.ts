// Schedules (02 §3.2, §3.4): the slot's samples spread across the site's
// day, deterministically; the scheduler idempotent per slot; a paused prompt's
// queued runs dropped before they call anyone; a spent budget recorded as a
// budget_exhausted gap, not a provider call. Against the workspace's
// Postgres, on the walking skeleton (all three engines answer from fixtures).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { setTransports } from "../providers.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { fakeAnthropic, fakeCloudflare, fakeOpenAi, fakePerplexity } from "../testing/fixtures.ts";
import { fixtureEnvironment, runJobs, startHarness, walkingSkeleton, type Harness, type Skeleton } from "../testing/harness.ts";
import { hasSlot, isoWeekday, scheduleAll, scheduleSite, slotSamples, type Scheduled } from "./schedule.ts";

const prompt = (extra: Partial<Scheduled> = {}): Scheduled => ({
  promptId: "0199f0a0-0000-7000-8000-0000000000aa",
  versionId: "0199f0a0-0000-7000-8000-0000000000ab",
  cadence: "daily",
  weekday: 1,
  engineIds: ["openai.luna.search", "anthropic.haiku.search", "perplexity.sonar.search"],
  samples: 3,
  market: "US",
  activeSince: new Date(0),
  ...extra,
});

describe("the slot's samples", () => {
  const day = "2026-10-21";
  const bounds = { start: new Date("2026-10-20T22:00:00Z"), end: new Date("2026-10-21T22:00:00Z") };

  test("n samples per engine, each inside its n-th of the site's day, the same every time", () => {
    const samples = slotSamples(prompt(), day, bounds);
    assert.equal(samples.length, 9);
    const eighth = 8 * 3_600_000;
    for (const s of samples) {
      const offset = s.at.getTime() - bounds.start.getTime();
      // Sample i sits within the middle half of the i-th third: ≈ 8 hours apart.
      assert.ok(offset >= (s.sampleIndex - 1) * eighth + eighth / 4 && offset <= s.sampleIndex * eighth - eighth / 4, `${s.engineId} #${s.sampleIndex} at +${offset / 3.6e6} h`);
    }
    assert.deepEqual(slotSamples(prompt(), day, bounds), samples);
    // Engines get their own jitter, so three providers aren't called in the same second.
    const firsts = samples.filter((s) => s.sampleIndex === 1).map((s) => s.at.getTime());
    assert.equal(new Set(firsts).size, 3);
  });

  test("engines this server can't run get no samples; a weekly prompt has a slot on its weekday only", () => {
    assert.equal(slotSamples(prompt({ engineIds: ["google.gemini.search", "openai.luna.search"], samples: 1 }), day, bounds).length, 1);
    assert.equal(isoWeekday("2026-10-21"), 3);
    assert.equal(isoWeekday("2026-10-25"), 7);
    assert.ok(hasSlot(prompt({ cadence: "weekly", weekday: 3 }), day));
    assert.ok(!hasSlot(prompt({ cadence: "weekly", weekday: 1 }), day));
    assert.deepEqual(slotSamples(prompt({ cadence: "weekly", weekday: 1 }), day, bounds), []);
  });

  test("a 25-hour day (clocks going back) spreads over 25 hours", () => {
    const long = { start: new Date("2026-10-24T22:00:00Z"), end: new Date("2026-10-25T23:00:00Z") };
    const last = slotSamples(prompt({ engineIds: ["openai.luna.search"] }), "2026-10-25", long).at(-1)!;
    assert.ok(last.at.getTime() - long.start.getTime() > (25 * 2 * 3_600_000) / 3 + (25 * 3_600_000) / 12 - 1000);
  });
});

fixtureEnvironment();
let h: Harness;
let user = "";
let sk: Skeleton;
let promptId = "";
let weekly = "";

const runsOf = async (id: string) =>
  (
    await h.owner.query<{ engine_id: string; sample_index: number; status: string; error_code: string | null; kind: string; slot_day: string | null; scheduled_for: Date }>(
      `select r.engine_id, r.sample_index, r.status, r.error_code, b.kind, b.slot_day::text, r.scheduled_for
         from core.runs r join core.run_batches b on b.client_id = r.client_id and b.run_batch_id = r.run_batch_id
        where r.prompt_id = $1 and b.kind = 'schedule' order by r.scheduled_for`,
      [id],
    )
  ).rows;

/** The site's day as the scheduler sees it, and a moment late in it (every sample due). */
async function siteDay(offsetDays = 0): Promise<{ day: string; late: Date }> {
  const { rows } = await h.owner.query<{ day: string; late: Date }>(
    `select (((now() at time zone 'Europe/Madrid')::date + $1::int))::text as day,
            (((now() at time zone 'Europe/Madrid')::date + $1::int + 1)::timestamp - interval '1 minute') at time zone 'Europe/Madrid' as late`,
    [offsetDays],
  );
  return rows[0]!;
}

before(async () => {
  h = await startHarness();
  user = await h.newUser("schedule");
  sk = await walkingSkeleton(h, user, `schedule-${h.run}.test`);
  setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host), anthropic: fakeAnthropic(sk.host), perplexity: fakePerplexity(sk.host) });
  promptId = (await h.ok("/internal/runs/batch", { userId: user, siteId: sk.siteId, runBatchId: sk.runBatchId })).runs[0].promptId;
  const added = await h.ok("/internal/prompts/add", {
    userId: user,
    siteId: sk.siteId,
    prompt: {
      text: "Which project tools handle agency retainers?",
      groupId: null,
      tags: [],
      engineIds: ["perplexity.sonar.search"],
      market: { country: "GB", language: "en" },
      schedule: { cadence: "weekly", samplesPerSlot: 1, weekday: isoWeekday((await siteDay(1)).day) },
    },
  });
  weekly = added.id;
  // As if both had been active since the start of the week: every sample of today's slot counts.
  await h.owner.query("update core.prompts set active_since = now() - interval '7 days' where site_id = $1", [sk.siteId]);
});

after(async () => {
  try {
    if (h) await deleteOrganizations(h.owner, [sk?.organizationId].filter((id): id is string => Boolean(id)));
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("the scheduler", () => {
  test("today's slot: one batch, the daily prompt's samples on its three engines; the weekly one waits for its day", async () => {
    const { day, late } = await siteDay();
    const created = await scheduleSite(sk.clientId, sk.siteId, late);
    assert.equal(created, 9, "3 engines × 3 samples (core)");
    const runs = await runsOf(promptId);
    assert.equal(runs.length, 9);
    assert.ok(runs.every((r) => r.slot_day === day && r.status === "queued"));
    assert.deepEqual((await runsOf(weekly)).length, 0);
    // Running it again for the slot creates nothing (natural keys, 04 §6).
    assert.equal(await scheduleSite(sk.clientId, sk.siteId, late), 0);
    assert.equal(await scheduleAll(late, [sk.siteId]), 0);
    const { rows } = await h.owner.query("select count(*)::int as n from core.run_batches where site_id = $1 and kind = 'schedule'", [sk.siteId]);
    assert.equal(rows[0].n, 1);
  });

  test("samples due before the prompt became active aren't run", async () => {
    const { day, late } = await siteDay(1);
    const { rows } = await h.owner.query<{ start: Date; end: Date }>(
      `select ($1::date)::timestamp at time zone 'Europe/Madrid' as start, ($1::date + 1)::timestamp at time zone 'Europe/Madrid' as end`,
      [day],
    );
    const midday = new Date((rows[0]!.start.getTime() + rows[0]!.end.getTime()) / 2);
    await h.owner.query("update core.prompts set active_since = $2 where prompt_id = $1", [promptId, midday]);
    // Scheduled as if late in that day, so every job is due now (runJobs below runs them).
    const created = await scheduleSite(sk.clientId, sk.siteId, late, day);
    const tomorrow = (await runsOf(promptId)).filter((r) => r.slot_day === day);
    assert.ok(tomorrow.every((r) => r.scheduled_for >= midday));
    // Tomorrow is the weekly prompt's day: its one sample is there too.
    assert.equal((await runsOf(weekly)).filter((r) => r.slot_day === day).length, 1);
    assert.equal(created, tomorrow.length + 1);
    assert.ok(tomorrow.length >= 3 && tomorrow.length < 9, "the morning's samples are skipped");
  });

  test("a paused prompt's queued runs are dropped before they call anyone; the rest run on all three engines", async () => {
    const calls: string[] = [];
    setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host, { calls }), anthropic: fakeAnthropic(sk.host, { calls }), perplexity: fakePerplexity(sk.host, { calls }) });
    await h.ok("/internal/prompts/status", { userId: user, siteId: sk.siteId, promptIds: [weekly], status: "paused" });
    await runJobs();
    const { day } = await siteDay();
    const today = (await runsOf(promptId)).filter((r) => r.slot_day === day);
    assert.deepEqual(new Set(today.map((r) => r.status)), new Set(["succeeded"]));
    // Today's and tomorrow's daily samples ran, one call each; the paused prompt's Perplexity run never called.
    const ran = (await runsOf(promptId)).filter((r) => r.status === "succeeded");
    for (const [provider, engine] of [["openai", "openai.luna.search"], ["anthropic", "anthropic.haiku.search"], ["perplexity", "perplexity.sonar.search"]]) {
      assert.equal(calls.filter((c) => c.includes(provider!)).length, ran.filter((r) => r.engine_id === engine).length, provider);
    }
    assert.ok(ran.length >= 9 + 3);
    assert.equal((await runsOf(weekly)).length, 0, "dropped, not failed");
    const list = await h.ok("/internal/prompts/report", { userId: user, siteId: sk.siteId, range: { from: day, to: day }, compare: null, platforms: null });
    const row = list.prompts.find((p: { id: string }) => p.id === promptId);
    assert.ok(row.results.every((r: { mention: { n: number } }) => r.mention.n >= 3));
    assert.equal(list.prompts.find((p: { id: string }) => p.id === weekly).nextRunAt, null, "paused: no next run");
    assert.ok(row.nextRunAt, "the active prompt's next run");
  });

  test("past the budget, scheduled runs fail as budget_exhausted without a provider call, and the day records it", async () => {
    await h.owner.query("update core.prompts set active_since = now() - interval '7 days' where prompt_id = $1", [promptId]);
    const { rows } = await h.owner.query<{ cap: string }>("select cap_usd::text as cap from core.client_budgets where client_id = $1", [sk.clientId]);
    await h.owner.query("update core.client_budgets set cap_usd = 0 where client_id = $1", [sk.clientId]);
    const calls: string[] = [];
    setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host, { calls }), anthropic: fakeAnthropic(sk.host, { calls }), perplexity: fakePerplexity(sk.host, { calls }) });
    const { day, late } = await siteDay(2);
    assert.equal(await scheduleSite(sk.clientId, sk.siteId, late), 9);
    await runJobs();
    assert.deepEqual(calls, []);
    const spent = (await runsOf(promptId)).filter((r) => r.slot_day === day);
    assert.ok(spent.length === 9 && spent.every((r) => r.status === "failed" && r.error_code === "budget_exhausted"));
    const { rows: rolled } = await h.owner.query<{ failed: number; budget: number }>(
      "select sum(runs_failed)::int as failed, sum(runs_budget)::int as budget from rollup.answer_day where site_id = $1 and prompt_id = $2",
      [sk.siteId, promptId],
    );
    assert.deepEqual(rolled[0], { failed: 9, budget: 9 });
    await h.owner.query("update core.client_budgets set cap_usd = $2 where client_id = $1", [sk.clientId, rows[0]!.cap]);
  });
});
