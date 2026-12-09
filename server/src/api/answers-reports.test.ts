// W5-C: Answers → Citations, Competitors and the prompt detail, against the
// workspace's Postgres on the walking skeleton, with the skeleton's prompt
// run on all three engines (each answer, from its fixture, names Asana, then
// the brand, then Monday.com and Teamwork.com, and cites the site's
// /agencies/ page). Each answer type-checks against lib/data/types.ts;
// another organization's user gets 404; a viewer reads.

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
const answers: Answer[] = [];

const today = () => todayIn("Europe/Madrid");
const range = () => ({ from: addDays(today(), -27), to: today() });
const body = (extra: Record<string, unknown> = {}) => ({ userId: user, siteId: sk.siteId, range: range(), compare: null, platforms: null, ...extra });

before(async () => {
  h = await startHarness();
  user = await h.newUser("reports");
  sk = await walkingSkeleton(h, user, `reports-${h.run}.test`);
  viewer = await h.newUser("reports-viewer");
  await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [sk.organizationId, viewer]);
  stranger = await h.newUser("reports-stranger");
  const created = await h.ok("/internal/orgs/create", { userId: stranger, name: "Stranger", slug: `reports-b-${h.run}` });
  strangerOrg = created.organization.id;
  strangerSite = (await h.ok("/internal/sites/create", { userId: stranger, clientId: created.client.id, primaryHost: `rb-${h.run}.test` })).site.id;
  promptId = (await h.ok("/internal/runs/batch", { userId: user, siteId: sk.siteId, runBatchId: sk.runBatchId })).runs[0].promptId;
  // The skeleton ran OpenAI once; now each of the default trio once more.
  await h.ok("/internal/prompts/run", { userId: user, siteId: sk.siteId, promptIds: [promptId] });
  await runJobs();
  // A change worth a line in the history.
  const [row] = (await h.ok("/internal/prompts/report", body())).prompts;
  await h.ok("/internal/prompts/edit", {
    userId: user,
    siteId: sk.siteId,
    promptId,
    prompt: { text: row.text, groupId: null, tags: [], engineIds: ["openai.luna.search", "anthropic.haiku.search"], market: row.market, schedule: { cadence: "weekly", samplesPerSlot: 2, weekday: 5 } },
  });
  await h.ok("/internal/prompts/status", { userId: user, siteId: sk.siteId, promptIds: [promptId], status: "paused" });
  await h.ok("/internal/prompts/status", { userId: user, siteId: sk.siteId, promptIds: [promptId], status: "active" });
});

after(async () => {
  try {
    if (h) await deleteOrganizations(h.owner, [sk?.organizationId, strangerOrg].filter((id): id is string => Boolean(id)));
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("citations", () => {
  test("the site's page cited by every engine, other domains by owner, cited vs retrieved, k of n with intervals", async () => {
    const report = await h.ok("/internal/answers/citations", body({ compare: { from: addDays(today(), -55), to: addDays(today(), -28) } }));
    answers.push({ name: "citations", type: "CitationsReport", value: report });
    assert.equal(report.runs, 4);
    assert.equal(report.prompts, 1);
    // Every answer cites the site: 4 of 4, one prompt (Wilson).
    assert.deepEqual([report.citationRate.all.k, report.citationRate.all.n, report.citationRate.all.method], [4, 4, "wilson"]);
    assert.ok(report.citationRate.all.lo > 0.5 && report.citationRate.all.hi > 0.999, "a Wilson interval, not a bare rate");
    assert.deepEqual(
      report.citationRate.byEngine.map((r: { engineId: string; k: number; n: number }) => [r.engineId, r.k, r.n]),
      [["openai.luna.search", 2, 2], ["anthropic.haiku.search", 1, 1], ["perplexity.sonar.search", 1, 1]],
    );
    assert.equal(report.citationRate.delta, undefined, "nothing in the compare period");
    const page = report.pages.find((p: { path: string }) => p.path === "/agencies/");
    assert.ok(page, JSON.stringify(report.pages.map((p: { path: string }) => p.path)));
    assert.equal(page.citedRuns, 4);
    assert.ok(page.pageId);
    assert.deepEqual(page.byEngine.map((e: { engineId: string }) => e.engineId).sort(), ["anthropic.haiku.search", "openai.luna.search", "perplexity.sonar.search"]);
    assert.ok(page.retrievedRuns >= 3, "consulted by every engine too");
    assert.equal(page.prompts[0].id, promptId);
    const asana = report.domains.find((d: { domain: string }) => d.domain === "asana.com");
    assert.deepEqual([asana.owner, asana.competitor], ["competitor", "Asana"]);
    const zapier = report.domains.find((d: { domain: string }) => d.domain === "zapier.com");
    assert.equal(zapier.owner, "third_party");
    // A domain only retrieved, never cited (Capterra in OpenAI's and Perplexity's search results).
    assert.ok(report.domains.some((d: { citedRuns: number; retrievedRuns: number }) => d.citedRuns === 0 && d.retrievedRuns > 0));
    assert.equal(report.totals.citations, report.totals.own + report.totals.competitor + report.totals.thirdParty);
    assert.ok(report.ownShare.k > 0 && report.ownShare.k < report.ownShare.n);
    assert.equal(report.byDay.reduce((s: number, d: { own: number }) => s + d.own, 0), report.totals.own);
    assert.equal(report.rateByEngine.length, 3);
  });

  test("a platform filter keeps that platform's engines", async () => {
    const report = await h.ok("/internal/answers/citations", body({ platforms: ["anthropic"] }));
    assert.equal(report.runs, 1);
    assert.deepEqual(report.citationRate.byEngine.map((r: { engineId: string }) => r.engineId), ["anthropic.haiku.search"]);
  });
});

describe("competitors", () => {
  test("the brand first, competitors by mention rate per engine, share of voice, scored against the profile version", async () => {
    const report = await h.ok("/internal/answers/competitors", body());
    answers.push({ name: "competitors", type: "CompetitorsReport", value: report });
    assert.equal(report.runs, 4);
    assert.equal(report.profileVersion, 1);
    const [brand, ...others] = report.entities;
    assert.deepEqual([brand.key, brand.kind, brand.name, brand.mention.k, brand.mention.n], ["brand", "brand", "Tallyboard", 4, 4]);
    assert.deepEqual(brand.avgPosition, { mean: 2, n: 4 });
    assert.equal(brand.citedRuns, 4);
    const asana = others.find((e: { key: string }) => e.key === "asana");
    assert.deepEqual([asana.name, asana.mention.k, asana.mention.n], ["Asana", 4, 4]);
    assert.deepEqual(asana.byEngine.map((r: { engineId: string; k: number; n: number }) => [r.engineId, r.k, r.n]), [
      ["openai.luna.search", 2, 2],
      ["anthropic.haiku.search", 1, 1],
      ["perplexity.sonar.search", 1, 1],
    ]);
    // Presence-based: the brand in 4 runs, of every tracked entity's presences.
    const presences = report.entities.reduce((s: number, e: { mention: { k: number } }) => s + e.mention.k, 0);
    assert.deepEqual([report.shareOfVoice.all.k, report.shareOfVoice.all.n], [4, presences]);
    assert.deepEqual(report.headToHead, [], "the brand is named wherever a competitor is");
  });

  test("head to head: a competitor named where the brand isn't", async () => {
    // The brand's own name changes: the answers no longer name it (a new profile version), once rescored.
    await h.ok("/internal/sites/profile/save", {
      userId: user,
      siteId: sk.siteId,
      brands: [{ name: "Nobody Mentions Us", domains: [sk.host] }],
      competitors: [{ name: "Asana", domains: ["asana.com"] }],
    });
    const { rows } = await h.owner.query("select run_id::text, scheduled_for from core.runs where site_id = $1 and status = 'succeeded'", [sk.siteId]);
    const { enqueue } = await import("../jobs/boss.ts");
    for (const r of rows) await enqueue(null, "answers.analyze", { clientId: sk.clientId, runId: r.run_id, scheduledFor: r.scheduled_for.toISOString() });
    await runJobs();
    const report = await h.ok("/internal/answers/competitors", body());
    assert.equal(report.profileVersion, 2);
    assert.equal(report.entities[0].mention.k, 0);
    assert.ok(report.headToHead.some((g: { competitor: string; promptId: string; brandRuns: number }) => g.competitor === "Asana" && g.promptId === promptId && g.brandRuns === 0));
    answers.push({ name: "competitors_gap", type: "CompetitorsReport", value: report });
  });
});

describe("the prompt detail", () => {
  test("its row, rates per engine per day, strips, every run, who else is named, what's cited, and its history", async () => {
    const detail = await h.ok("/internal/prompts/detail", body({ promptId }));
    answers.push({ name: "detail", type: "PromptDetail", value: detail });
    assert.equal(detail.prompt.id, promptId);
    assert.deepEqual(detail.prompt.schedule, { cadence: "weekly", samplesPerSlot: 2, weekday: 5, importance: "core" });
    assert.equal(detail.series.length, 3);
    const openai = detail.series.find((s: { engineId: string }) => s.engineId === "openai.luna.search");
    assert.equal(openai.citation.at(-1).n, 2);
    assert.equal(detail.runs.length, 4);
    assert.ok(detail.runs.every((r: { status: string; searched: boolean; cited: boolean }) => r.status === "succeeded" && r.searched && r.cited));
    assert.ok(detail.runs.every((r: { competitors: string[] }) => r.competitors.includes("Asana")));
    assert.equal(detail.runsTruncated, false);
    assert.equal(detail.strips.reduce((s: number, e: { days: { dots: unknown[] }[] }) => s + e.days.reduce((t, d) => t + d.dots.length, 0), 0), 4);
    assert.ok(detail.competitors.some((c: { name: string; kind: string }) => c.name === "Asana" && c.kind === "competitor"));
    assert.ok(detail.citations.some((c: { owner: string; pageId?: string; citedRuns: number }) => c.owner === "own" && c.pageId && c.citedRuns >= 1));
    const what = detail.history.map((e: { what: string }) => e.what);
    assert.ok(what.includes("Created"));
    assert.ok(what.includes("First wording"));
    assert.ok(what.includes("Removed Perplexity"));
    assert.ok(what.some((w: string) => w.startsWith("Schedule: daily, 3 runs → weekly on Friday, 2 runs")), what.join(" | "));
    assert.ok(what.includes("Paused") && what.includes("Resumed"));
  });

  test("a prompt that isn't this site's is not found", async () => {
    assert.equal((await h.post("/internal/prompts/detail", body({ promptId: strangerSite }))).status, 404);
  });
});

describe("access", () => {
  test("another organization's user gets 404; a viewer reads", async () => {
    for (const [path, extra] of [
      ["/internal/answers/citations", {}],
      ["/internal/answers/competitors", {}],
      ["/internal/prompts/detail", { promptId }],
    ] as const) {
      assert.equal((await h.post(path, body({ userId: stranger, ...extra }))).status, 404, path);
      assert.equal((await h.post(path, body({ userId: viewer, ...extra }))).status, 200, path);
    }
    // B, asking about A's prompt under its own site, finds nothing.
    assert.equal((await h.post("/internal/prompts/detail", { ...body({ userId: stranger, promptId }), siteId: strangerSite })).status, 404);
  });
});

test("every answer type-checks against lib/data/types.ts", () => {
  assert.ok(answers.length >= 4);
  const { file, diagnostics } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], `JSON that doesn't fit lib/data/types.ts (${file})`);
});
