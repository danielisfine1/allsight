// AI answers behind lib/data/answers.ts: the prompt list, one run for the
// response inspector, and prompt changes, against the workspace's Postgres on
// the walking skeleton (one prompt run on the recorded OpenAI answer, which
// names Asana, then the brand, then Monday.com, and cites the site).
// Each answer type-checks against lib/data/types.ts; another organization's
// user gets 404 from every endpoint, and a viewer can read but not change.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { fixtureEnvironment, runJobs, startHarness, walkingSkeleton, type Harness, type Skeleton } from "../testing/harness.ts";
import { addDays, todayIn } from "./dates.ts";

fixtureEnvironment();
let h: Harness;
let user = "";
let viewer = "";
let stranger = "";
let strangerOrg = "";
let strangerSite = "";
let sk: Skeleton;
let promptId = "";
let runId = "";
const answers: Answer[] = [];

const today = () => todayIn("Europe/Madrid");
const range = () => ({ from: addDays(today(), -27), to: today() });
const input = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  groupId: null,
  tags: ["pricing"],
  engineIds: ["openai.luna.search"],
  market: { country: "GB", language: "en" },
  schedule: { cadence: "weekly", samplesPerSlot: 2 },
  ...extra,
});
const report = (userId = user, extra: Record<string, unknown> = {}) =>
  h.ok("/internal/prompts/report", { userId, siteId: sk.siteId, range: range(), compare: null, platforms: null, ...extra });

before(async () => {
  h = await startHarness();
  user = await h.newUser("answers");
  sk = await walkingSkeleton(h, user, `tallyboard-${h.run}.test`);
  viewer = await h.newUser("answers-viewer");
  await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [sk.organizationId, viewer]);
  stranger = await h.newUser("answers-stranger");
  const created = await h.ok("/internal/orgs/create", { userId: stranger, name: "Stranger", slug: `answers-b-${h.run}` });
  strangerOrg = created.organization.id;
  strangerSite = (await h.ok("/internal/sites/create", { userId: stranger, clientId: created.client.id, primaryHost: `b-${h.run}.test` })).site.id;
  const batch = await h.ok("/internal/runs/batch", { userId: user, siteId: sk.siteId, runBatchId: sk.runBatchId });
  runId = batch.runs[0].id;
  promptId = batch.runs[0].promptId;
});

// Whatever failed before, close everything, or the process never exits.
after(async () => {
  try {
    if (h) await deleteOrganizations(h.owner, [sk?.organizationId, strangerOrg].filter((id): id is string => Boolean(id)));
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("the prompt list", () => {
  test("the skeleton's prompt, with its run as k of n and a run strip", async () => {
    const list = await report();
    answers.push({ name: "report", type: "PromptList", value: list });
    assert.equal(list.prompts.length, 1);
    const row = list.prompts[0];
    assert.equal(row.id, promptId);
    assert.equal(row.version, 1);
    assert.equal(row.versions.length, 1);
    assert.equal(row.versions[0].by, "Test answers");
    assert.equal(row.groupId, null);
    // No engines stored: the default trio (D6). Only OpenAI has run it so far.
    assert.deepEqual(row.engineIds, ["openai.luna.search", "anthropic.haiku.search", "perplexity.sonar.search"]);
    // No samples stored: a core prompt runs 3 times a slot (D7).
    assert.deepEqual(row.schedule, { cadence: "daily", samplesPerSlot: 3, weekday: 1, importance: "core" });
    assert.equal(row.results.length, 1);
    const r = row.results[0];
    assert.equal(r.engineId, "openai.luna.search");
    assert.deepEqual([r.mention.k, r.mention.n, r.citation.k, r.citation.n], [1, 1, 1, 1]);
    assert.ok(r.mention.lo < 1 && r.mention.hi === 1, "a Wilson interval, not a bare rate");
    assert.equal(r.recent.length, 1);
    assert.deepEqual([r.recent[0].runId, r.recent[0].status, r.recent[0].mentioned, r.recent[0].cited], [runId, "succeeded", true, true]);
    assert.equal(r.points.length, 1);
    assert.ok(r.lastRunAt);
    assert.equal(row.pending, null);
    // Today's slot hasn't been scheduled in the test: the next run is the first sample of tomorrow's.
    assert.ok(row.nextRunAt && Date.parse(row.nextRunAt) > Date.now(), "the schedule's next run");
    assert.equal(list.nextRunAt, row.nextRunAt);
    assert.deepEqual(list.groups, []);
    assert.deepEqual(list.limit, { active: 1, max: 100 });
    assert.ok(list.engines.some((e: { id: string; status: string }) => e.id === "openai.luna.search" && e.status === "active"));
    assert.ok(!list.engines.some((e: { id: string }) => e.id === "google.gemini.search"), "Gemini is not offered");
    assert.ok(list.engines.some((e: { status: string; note?: string }) => e.status === "no_api" && e.note));
    for (const id of ["anthropic.haiku.search", "perplexity.sonar.search"]) {
      assert.ok(list.engines.some((e: { id: string; status: string; addOn?: boolean }) => e.id === id && e.status === "active" && !e.addOn), id);
    }
    for (const id of ["openai.chatlatest.search", "anthropic.sonnet.search"]) {
      assert.ok(list.engines.some((e: { id: string; addOn?: boolean }) => e.id === id && e.addOn), `${id} is an add-on`);
    }
    assert.equal(list.source.source, "prompt_runs");
    assert.ok(list.budget.capUsd > 0 && list.budget.spentUsd >= 0);
  });

  test("a platform filter keeps only that platform's engines; a compare range gives a tested delta", async () => {
    const google = await report(user, { platforms: ["google"] });
    assert.deepEqual(google.prompts[0].results, []);
    const compared = await report(user, { compare: { from: addDays(today(), -55), to: addDays(today(), -28) } });
    answers.push({ name: "report_compared", type: "PromptList", value: compared });
    assert.equal(compared.prompts[0].results[0].delta, undefined, "nothing ran in the compare period: no change to show");
  });
});

describe("the response inspector", () => {
  test("the run as stored: the answer, mentions at their spans, citations, the strip and the raw body", async () => {
    const run = await h.ok("/internal/runs/get", { userId: user, siteId: sk.siteId, runId });
    answers.push({ name: "run", type: "Run", value: run });
    assert.equal(run.status, "succeeded");
    assert.equal(run.runSurface, "api");
    assert.equal(run.promptVersion, 1);
    assert.equal(run.engine.id, "openai.luna.search");
    assert.ok(run.text.includes("Tallyboard"));
    const brand = run.mentions.filter((m: { kind: string }) => m.kind === "brand");
    assert.ok(brand.length >= 1);
    for (const m of run.mentions) assert.ok(m.span[0] < m.span[1] && m.span[1] <= run.text.length && m.position >= 1);
    assert.equal(run.text.slice(brand[0].span[0], brand[0].span[1]), "Tallyboard");
    assert.deepEqual(run.position, { rank: 2, of: 3 });
    assert.equal(run.mentioned, true);
    assert.equal(run.cited, true);
    const own = run.citations.find((c: { owner: string; kind: string }) => c.owner === "own" && c.kind === "cited");
    assert.ok(own?.pageId, "an own citation links to the site's page");
    assert.ok(run.citations.some((c: { owner: string; competitor?: string }) => c.owner === "competitor" && c.competitor === "Asana"));
    assert.ok(run.siblings.some((s: { runId: string }) => s.runId === runId));
    assert.ok(run.raw.includes('"output"'), "the provider's body, for an owner");
    assert.equal(typeof run.costUsd, "number");
  });

  test("a viewer reads the run without the raw body; another site's run is not found", async () => {
    const run = await h.ok("/internal/runs/get", { userId: viewer, siteId: sk.siteId, runId });
    assert.equal(run.raw, "");
    assert.equal((await h.post("/internal/runs/get", { userId: stranger, siteId: strangerSite, runId })).status, 404);
  });
});

describe("changing prompts", () => {
  let added = "";

  test("add one with its engines, schedule, tags and market, and run it now", async () => {
    const prompt = await h.ok("/internal/prompts/add", { userId: user, siteId: sk.siteId, prompt: input("Which project tools handle agency retainers?"), runNow: true });
    answers.push({ name: "added", type: "Prompt", value: prompt });
    added = prompt.id;
    assert.deepEqual(prompt.schedule, { cadence: "weekly", samplesPerSlot: 2, weekday: 1, importance: "core" });
    assert.deepEqual(prompt.market, { country: "GB", language: "en" });
    assert.deepEqual(prompt.tags, ["pricing"]);
    const queued = (await report()).prompts.find((p: { id: string }) => p.id === added);
    assert.deepEqual(queued.pending, { done: 0, total: 2 }, "its first slot: 2 runs on 1 engine");
    await runJobs();
    const done = (await report()).prompts.find((p: { id: string }) => p.id === added);
    assert.equal(done.pending, null);
    assert.equal(done.results[0].mention.n, 2);
  });

  test("engines AllSight can't run, groups and bad fields are refused by name", async () => {
    const gemini = await h.post("/internal/prompts/add", { userId: user, siteId: sk.siteId, prompt: input("x".repeat(20), { engineIds: ["openai.luna.search", "google.gemini.search"] }) });
    assert.equal(gemini.status, 400);
    assert.match(gemini.body.error.message, /google\.gemini\.search/);
    const weekday = await h.post("/internal/prompts/add", { userId: user, siteId: sk.siteId, prompt: input("x".repeat(20), { schedule: { cadence: "weekly", samplesPerSlot: 1, weekday: 8 } }) });
    assert.equal(weekday.status, 400);
    const grouped = await h.post("/internal/prompts/add", { userId: user, siteId: sk.siteId, prompt: input("x".repeat(20), { groupId: "g_cakes" }) });
    assert.equal(grouped.status, 400);
    const samples = await h.post("/internal/prompts/add", { userId: user, siteId: sk.siteId, prompt: input("x".repeat(20), { schedule: { cadence: "daily", samplesPerSlot: 11 } }) });
    assert.equal(samples.status, 400);
  });

  test("a new wording is a new version; other fields change in place", async () => {
    const edited = await h.ok("/internal/prompts/edit", { userId: user, siteId: sk.siteId, promptId: added, prompt: input("Which project tools handle retainers for agencies?", { tags: [] }) });
    answers.push({ name: "edited", type: "Prompt", value: edited });
    assert.equal(edited.version, 2);
    assert.deepEqual(edited.versions.map((v: { text: string }) => v.text), ["Which project tools handle agency retainers?", "Which project tools handle retainers for agencies?"]);
    assert.deepEqual(edited.tags, []);
    const same = await h.ok("/internal/prompts/edit", { userId: user, siteId: sk.siteId, promptId: added, prompt: input("Which project tools handle retainers for agencies?", { schedule: { cadence: "daily", samplesPerSlot: 1 } }) });
    assert.equal(same.version, 2);
    assert.deepEqual(same.schedule, { cadence: "daily", samplesPerSlot: 1, weekday: 1, importance: "extended" });
    const missing = await h.post("/internal/prompts/edit", { userId: user, siteId: sk.siteId, promptId: strangerSite, prompt: input("Some other wording here") });
    assert.equal(missing.status, 404);
  });

  test("pause, resume, archive and restore, several at once", async () => {
    const paused = await h.ok("/internal/prompts/status", { userId: user, siteId: sk.siteId, promptIds: [added, promptId], status: "paused" });
    assert.deepEqual(paused, { changed: 2 });
    let rows = (await report()).prompts;
    assert.ok(rows.every((p: { status: string; statusSince?: string }) => p.status === "paused" && p.statusSince));
    assert.deepEqual(await h.ok("/internal/prompts/status", { userId: user, siteId: sk.siteId, promptIds: [added], status: "paused" }), { changed: 0 });
    await h.ok("/internal/prompts/status", { userId: user, siteId: sk.siteId, promptIds: [added], status: "archived" });
    await h.ok("/internal/prompts/status", { userId: user, siteId: sk.siteId, promptIds: [added, promptId], status: "active" });
    rows = (await report()).prompts;
    assert.ok(rows.every((p: { status: string; statusSince?: string }) => p.status === "active" && p.statusSince === undefined));
  });

  test("what running costs, before it runs; a schedule's month and precision", async () => {
    const run = await h.ok("/internal/prompts/estimate-run", { userId: user, siteId: sk.siteId, promptIds: [added, promptId] });
    answers.push({ name: "estimate_run", type: "CostEstimate", value: run });
    assert.equal(run.runs, 4, "each prompt once on each of its engines: 1 + 3");
    assert.ok(run.usd > 0 && run.budgetLeftUsd > 0);
    const plan = await h.ok("/internal/prompts/estimate-schedule", {
      userId: user,
      siteId: sk.siteId,
      prompt: { engineIds: ["openai.luna.search", "anthropic.haiku.search"], schedule: { cadence: "daily", samplesPerSlot: 3 } },
    });
    answers.push({ name: "estimate_schedule", type: "CostEstimate", value: plan });
    assert.equal(plan.runs, 6, "3 runs a slot on each engine");
    assert.equal(plan.monthly.runs, 180);
    assert.equal(plan.precisionPts, 11);
  });

  test("run now: each prompt on its engines, refused over the budget left", async () => {
    assert.deepEqual(await h.ok("/internal/prompts/run", { userId: user, siteId: sk.siteId, promptIds: [promptId] }), { runs: 3 });
    await runJobs();
    const row = (await report()).prompts.find((p: { id: string }) => p.id === promptId);
    assert.equal(row.results[0].mention.n, 2);
    // Claude and Perplexity answered from their fixtures: named and cited, each once.
    assert.deepEqual(
      row.results.map((r: { engineId: string; mention: { k: number; n: number }; citation: { k: number; n: number } }) => [r.engineId, r.mention.k, r.mention.n, r.citation.k, r.citation.n]),
      [
        ["openai.luna.search", 2, 2, 2, 2],
        ["anthropic.haiku.search", 1, 1, 1, 1],
        ["perplexity.sonar.search", 1, 1, 1, 1],
      ],
    );
    assert.equal(row.results[0].recent.length, 2);
    // The run strip around the newer run holds both, oldest first.
    const newest = row.results[0].recent[1].runId;
    const run = await h.ok("/internal/runs/get", { userId: user, siteId: sk.siteId, runId: newest });
    assert.deepEqual(run.siblings.map((s: { runId: string }) => s.runId), [runId, newest]);

    const { rows } = await h.owner.query("update core.client_budgets b set cap_usd = 0 from core.client_budgets old where b.client_id = $1 and old.client_id = b.client_id and old.month = b.month returning old.cap_usd", [sk.clientId]);
    const over = await h.post("/internal/prompts/run", { userId: user, siteId: sk.siteId, promptIds: [promptId] });
    assert.equal(over.status, 409);
    assert.equal(over.body.error.code, "over_budget");
    await h.owner.query("update core.client_budgets set cap_usd = $2 where client_id = $1", [sk.clientId, rows[0].cap_usd]);
  });
});

describe("access", () => {
  test("another organization's user gets 404 from every endpoint", async () => {
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["/internal/prompts/report", { siteId: sk.siteId, range: range(), compare: null, platforms: null }],
      ["/internal/runs/get", { siteId: sk.siteId, runId }],
      ["/internal/prompts/add", { siteId: sk.siteId, prompt: input("A sneaky prompt from B") }],
      ["/internal/prompts/edit", { siteId: sk.siteId, promptId, prompt: input("A sneaky prompt from B") }],
      ["/internal/prompts/status", { siteId: sk.siteId, promptIds: [promptId], status: "paused" }],
      ["/internal/prompts/estimate-run", { siteId: sk.siteId, promptIds: [promptId] }],
      ["/internal/prompts/estimate-schedule", { siteId: sk.siteId, prompt: { engineIds: ["openai.luna.search"], schedule: { cadence: "daily", samplesPerSlot: 1 } } }],
      ["/internal/prompts/run", { siteId: sk.siteId, promptIds: [promptId] }],
    ];
    for (const [path, body] of attempts) {
      const reply = await h.post(path, { userId: stranger, ...body });
      assert.equal(reply.status, 404, `${path}: ${JSON.stringify(reply.body)}`);
    }
    // A's prompt, named under B's own site, changes nothing.
    assert.equal((await h.post("/internal/prompts/edit", { userId: stranger, siteId: strangerSite, promptId, prompt: input("A sneaky prompt from B") })).status, 404);
    assert.deepEqual(await h.ok("/internal/prompts/status", { userId: stranger, siteId: strangerSite, promptIds: [promptId], status: "paused" }), { changed: 0 });
    assert.equal((await report()).prompts.find((p: { id: string }) => p.id === promptId).status, "active");
  });

  test("a viewer reads the list and the estimates but can't change prompts or run them", async () => {
    await report(viewer);
    await h.ok("/internal/prompts/estimate-run", { userId: viewer, siteId: sk.siteId, promptIds: [promptId] });
    for (const [path, body] of [
      ["/internal/prompts/add", { siteId: sk.siteId, prompt: input("A viewer's prompt here") }],
      ["/internal/prompts/edit", { siteId: sk.siteId, promptId, prompt: input("A viewer's prompt here") }],
      ["/internal/prompts/status", { siteId: sk.siteId, promptIds: [promptId], status: "paused" }],
      ["/internal/prompts/run", { siteId: sk.siteId, promptIds: [promptId] }],
    ] as const) {
      assert.equal((await h.post(path, { userId: viewer, ...body })).status, 403, path);
    }
  });
});

test("every answer type-checks against lib/data/types.ts", () => {
  assert.ok(answers.length >= 7);
  const { file, diagnostics } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], `JSON that doesn't fit lib/data/types.ts (${file})`);
});
