// The Decisions screens' endpoints (api/decisions.ts), against the
// workspace's Postgres: the list and the decision page from the walking
// skeleton's decision, logging, editing, deleting and restoring from the UI's
// DecisionInput with the history each leaves, a deleted decision gone from
// every read, an assessment on enough data with its chart series and affected
// pages from the same rollups, no detected changes on a site never fetched
// (they're tested with the site fetch, api/readiness.test.ts), every answer
// compiled against lib/data/types.ts, and other tenants answered 404 (a
// viewer 403 on writes).
// Run: node --env-file-if-exists=../.env --test src/api/decisions.test.ts

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { fixtureEnvironment, startHarness, walkingSkeleton, type Harness, type Skeleton } from "../testing/harness.ts";
import { addDays, todayIn } from "./dates.ts";

fixtureEnvironment();
let h: Harness;
let a = "";
let b = "";
let viewer = "";
let sk: Skeleton;
const other = { org: "", site: "" };
let promptId = "";
/** Answers to compile against the UI's types in the last test. */
const answers: Answer[] = [];

before(async () => {
  h = await startHarness();
  a = await h.newUser("decisions-a");
  b = await h.newUser("decisions-b");
  viewer = await h.newUser("decisions-viewer");
  sk = await walkingSkeleton(h, a, `decisions-${h.run}.test`);
  const created = await h.ok("/internal/orgs/create", { userId: b, name: "Org B", slug: `decisions-b-${h.run}` });
  other.org = created.organization.id;
  other.site = (await h.ok("/internal/sites/create", { userId: b, clientId: created.client.id, primaryHost: `decisions-b-${h.run}.test` })).site.id;
  await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [sk.organizationId, viewer]);
  promptId = (await h.owner.query<{ id: string }>("select prompt_id::text as id from core.prompts where site_id = $1", [sk.siteId])).rows[0]!.id;
});

// Whatever failed before, close everything, or the process never exits.
after(async () => {
  try {
    if (h) await deleteOrganizations(h.owner, [sk?.organizationId, other.org].filter((id): id is string => Boolean(id)));
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const list = async (userId = a, siteId = sk.siteId) => (await h.ok("/internal/decisions/list", { userId, siteId })).decisions as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

const loggedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();

function input(overrides: Record<string, unknown> = {}) {
  return {
    title: "Rewrote the pricing page",
    occurredAt: loggedAt,
    category: "content_update",
    status: "done",
    affects: { urls: ["/pricing"], prompts: [promptId], platforms: ["anthropic"] },
    description: "Plainer tiers, an FAQ at the end.",
    expected: { metric: "mention_rate", direction: "down", horizonDays: 14 },
    notes: "Ticket WEB-1.",
    ...overrides,
  };
}

describe("the list and the decision page", () => {
  test("the skeleton's decision lists with its label, scope, owner and expected outcome", async () => {
    const answer = await h.ok("/internal/decisions/list", { userId: a, siteId: sk.siteId });
    answers.push({ name: "list", type: "DecisionList", value: answer });
    assert.deepEqual(answer.toReview, []);
    const row = answer.decisions.find((d: { id: string }) => d.id === sk.decisionId);
    assert.equal(row.evidence, "insufficient_data");
    assert.equal(row.evidenceMetric, "citation_rate");
    assert.equal(row.observed, null);
    assert.deepEqual(row.expected, { metric: "citation_rate", direction: "up", horizonDays: 28 });
    assert.equal(row.createdBy, "Test decisions-a");
    assert.deepEqual(row.affectsPlatforms, ["openai"]);
    assert.ok(row.affects.includes("/agencies") && row.affects.includes("OpenAI"));
    assert.ok(row.affects.some((x: string) => /project management/.test(x)), "the prompt it's about, by its text");
  });

  test("the decision page: the decision, its history, its assessments (the evidence metric first) and the rail around it", async () => {
    const detail = await h.ok("/internal/decisions/detail", { userId: a, siteId: sk.siteId, decisionId: sk.decisionId });
    answers.push({ name: "detail", type: "DecisionDetail", value: detail });
    assert.equal(detail.decision.id, sk.decisionId);
    assert.deepEqual(detail.decision.affects, { urls: ["/agencies"], prompts: [promptId], platforms: ["openai"] });
    assert.deepEqual(detail.decision.history.map((e: { what: string; by: string }) => [e.what, e.by]), [["Logged", "Test decisions-a"]]);
    assert.deepEqual(detail.assessments.map((x: { metric: string }) => x.metric), ["citation_rate", "mention_rate", "crawler_requests"]);
    const [first] = detail.assessments;
    assert.equal(first.evidence, "insufficient_data");
    assert.match(first.evidenceText, /^There isn't enough data yet to assess this/);
    assert.equal(first.provenance, "sampled");
    assert.equal(first.scope, "1 prompt · OpenAI");
    assert.equal(detail.assessments[2].scope, "/agencies · OpenAI");
    assert.equal(detail.business, null);
    assert.ok(detail.annotations.some((x: { id: string; type: string }) => x.id === sk.decisionId && x.type === "decision"));
  });

  test("a URL segment that isn't a decision of this site is not found", async () => {
    assert.equal((await h.post("/internal/decisions/detail", { userId: a, siteId: sk.siteId, decisionId: "00000000-0000-7000-8000-000000000000" })).status, 404);
  });
});

describe("logging, editing, deleting and restoring", () => {
  test("each change is kept in the history, and a deleted decision is gone from every read until restored", async () => {
    const logged = await h.ok("/internal/decisions/add", { userId: a, siteId: sk.siteId, decision: input() });
    answers.push({ name: "added", type: "Decision", value: logged });
    assert.equal(logged.title, "Rewrote the pricing page");
    assert.deepEqual(logged.affects, { urls: ["/pricing"], prompts: [promptId], platforms: ["anthropic"] });
    assert.deepEqual(logged.expected, { metric: "mention_rate", direction: "down", horizonDays: 14 });
    assert.equal(logged.source, "user");
    assert.deepEqual(logged.history.map((e: { what: string }) => e.what), ["Logged"]);

    const edited = await h.ok("/internal/decisions/update", {
      userId: a,
      siteId: sk.siteId,
      decisionId: logged.id,
      decision: input({ title: "Rewrote the pricing and FAQ pages", category: "structured_data", affects: { urls: ["/pricing", "/faq"], prompts: [], platforms: [] } }),
    });
    answers.push({ name: "edited", type: "Decision", value: edited });
    assert.deepEqual(edited.affects, { urls: ["/faq", "/pricing"], prompts: [], platforms: [] });
    assert.equal(edited.history.at(-1).what, "Changed title, category to Structured data, scope");

    const day = todayIn("Europe/Madrid");
    const visible = async () => ({
      list: (await list()).some((d) => d.id === logged.id),
      rows: (await h.ok("/internal/rows/decision", { userId: a, siteId: sk.siteId, limit: 50 })).some((d: { id: string }) => d.id === logged.id),
      rail: (await h.ok("/internal/annotations", { userId: a, siteId: sk.siteId, from: addDays(day, -10), to: day })).some((x: { id: string }) => x.id === logged.id),
      detail: (await h.post("/internal/decisions/detail", { userId: a, siteId: sk.siteId, decisionId: logged.id })).status,
    });
    assert.deepEqual(await visible(), { list: true, rows: true, rail: true, detail: 200 });

    const deleted = await h.ok("/internal/decisions/delete", { userId: a, siteId: sk.siteId, decisionId: logged.id });
    answers.push({ name: "deleted", type: "Decision", value: deleted });
    assert.equal(deleted.title, "Rewrote the pricing and FAQ pages", "the decision as it was, for Undo");
    assert.deepEqual(await visible(), { list: false, rows: false, rail: false, detail: 404 });
    assert.equal((await h.post("/internal/decisions/delete", { userId: a, siteId: sk.siteId, decisionId: logged.id })).status, 404);
    assert.equal((await h.post("/internal/decisions/update", { userId: a, siteId: sk.siteId, decisionId: logged.id, decision: input() })).status, 404);

    assert.deepEqual(await h.ok("/internal/decisions/restore", { userId: a, siteId: sk.siteId, decisionId: logged.id }), { restored: true });
    assert.deepEqual(await visible(), { list: true, rows: true, rail: true, detail: 200 });
    const detail = await h.ok("/internal/decisions/detail", { userId: a, siteId: sk.siteId, decisionId: logged.id });
    assert.deepEqual(detail.decision.history.map((e: { what: string }) => e.what), ["Logged", "Changed title, category to Structured data, scope", "Deleted", "Restored"]);
    // Restoring a live decision changes nothing.
    await h.ok("/internal/decisions/restore", { userId: a, siteId: sk.siteId, decisionId: logged.id });
    const again = await h.ok("/internal/decisions/detail", { userId: a, siteId: sk.siteId, decisionId: logged.id });
    assert.equal(again.decision.history.length, 4);
    await h.ok("/internal/decisions/delete", { userId: a, siteId: sk.siteId, decisionId: logged.id });
  });

  test("a planned change has nothing to assess yet", async () => {
    const planned = await h.ok("/internal/decisions/add", {
      userId: a,
      siteId: sk.siteId,
      decision: input({ title: "Allow PerplexityBot", status: "planned", occurredAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), expected: undefined }),
    });
    const detail = await h.ok("/internal/decisions/detail", { userId: a, siteId: sk.siteId, decisionId: planned.id });
    assert.deepEqual(detail.assessments, []);
    assert.equal(detail.decision.status, "planned");
    assert.equal(detail.decision.expected, undefined);
    const row = (await list()).find((d) => d.id === planned.id)!;
    assert.equal(row.evidence, undefined);
    await h.ok("/internal/decisions/delete", { userId: a, siteId: sk.siteId, decisionId: planned.id });
  });

  test("what doesn't fit is refused with the field: another site's prompt, a direction, a rollout ending first", async () => {
    const otherPrompt = (await h.ok("/internal/prompts/create", { userId: b, siteId: other.site, text: "Who makes the best widgets?" })).prompt.id;
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ affects: { urls: [], prompts: [otherPrompt], platforms: [] } }, /prompts of this site/],
      [{ expected: { metric: "mention_rate", direction: "sideways", horizonDays: 28 } }, /direction/],
      [{ endAt: new Date(Date.now() - 5 * 86_400_000).toISOString() }, /endedAt must be after occurredAt/],
      [{ category: "astrology" }, /category/],
    ];
    for (const [overrides, message] of cases) {
      const reply = await h.post("/internal/decisions/add", { userId: a, siteId: sk.siteId, decision: input(overrides) });
      assert.equal(reply.status, 400, JSON.stringify(overrides));
      assert.match(reply.body.error.message, message);
    }
  });
});

describe("evidence on enough data", () => {
  test("the assessment, its chart series and the affected pages come from the same rollups", async () => {
    const { site } = await h.ok("/internal/sites/create", { userId: a, clientId: sk.clientId, primaryHost: `evidence-${h.run}.test` });
    const home = (await h.ok("/internal/pages/upsert", { userId: a, siteId: site.id, url: "/" })).page.id;
    const pricing = (await h.ok("/internal/pages/upsert", { userId: a, siteId: site.id, url: "/pricing" })).page.id;
    const today = todayIn("Europe/Madrid");
    const wiggle = (age: number) => [0, 3, -2, 4, -3, 1, -1][age % 7]!;
    for (let age = 70; age >= 1; age--) {
      const day = addDays(today, -age);
      // Day -50 has no data: a gap in the series, not a zero.
      if (age === 50) continue;
      for (const [page, base] of [[home, 30], [pricing, 10]] as const) {
        await h.owner.query(
          `insert into rollup.crawl_page_day (client_id, site_id, day, page_id, crawler_id, platform_id, source, verification, status_class, blocked, requests, sampled, deriver_version)
           values ($1, $2, $3, $4, 'openai.gptbot', 'openai', 'cloudflare', 'unverified', '2xx', false, $5, false, 'test')`,
          [sk.clientId, site.id, day, page, (age > 30 ? base : base * 2) + wiggle(age)],
        );
      }
      await h.owner.query(
        "insert into rollup.source_coverage_day (client_id, site_id, source, day, state, deriver_version) values ($1, $2, 'cloudflare', $3, 'final', 'test')",
        [sk.clientId, site.id, day],
      );
    }
    const decision = await h.ok("/internal/decisions/add", {
      userId: a,
      siteId: site.id,
      decision: {
        title: "Allowed GPTBot in robots.txt",
        occurredAt: new Date(`${addDays(today, -32)}T10:00:00Z`).toISOString(),
        category: "crawler_access",
        status: "done",
        affects: { urls: ["/", "/pricing"], prompts: [], platforms: [] },
        expected: { metric: "crawler_requests", direction: "up", horizonDays: 28 },
      },
    });
    const detail = await h.ok("/internal/decisions/detail", { userId: a, siteId: site.id, decisionId: decision.id });
    answers.push({ name: "assessed", type: "DecisionDetail", value: detail });
    const [crawl] = detail.assessments;
    assert.equal(crawl.metric, "crawler_requests");
    assert.equal(crawl.evidence, "correlated");
    assert.match(crawl.evidenceText, /does not show the decision caused it/);
    assert.equal(crawl.provenance, "reported");
    assert.equal(crawl.scope, "/, /pricing");
    assert.ok(crawl.observedChange.pct > 0.8 && crawl.interval.lo > 0);
    assert.deepEqual(crawl.windows.settling, { from: addDays(today, -35), to: addDays(today, -29) });
    // The series: one point per day with data in both windows, the missing day a gap; its days are the assessment's.
    const points = new Map<string, number>(crawl.series.points.map((p: { t: string; v: number }) => [p.t, p.v]));
    assert.equal(points.has(addDays(today, -50)), false);
    assert.ok(crawl.series.gaps.some((g: { from: string; to: string }) => g.from === addDays(today, -50) && g.to === addDays(today, -50)));
    const sum = (from: string, to: string) => [...points].filter(([t]) => t >= from && t <= to).reduce((s, [, v]) => s + v, 0);
    assert.equal(crawl.before.v, sum(crawl.windows.before.from, crawl.windows.before.to));
    assert.equal(crawl.after.v, sum(crawl.windows.after.from, crawl.windows.after.to));
    assert.equal(crawl.series.provenance, "reported");
    assert.deepEqual(crawl.series.qualifiers, ["unverified_bots_included"]);
    // The affected pages split the same totals.
    assert.deepEqual(detail.affectedPages.map((p: { path: string }) => p.path), ["/", "/pricing"]);
    assert.equal(detail.affectedPages.reduce((s: number, p: { before: number }) => s + p.before, 0), crawl.before.v);
    assert.equal(detail.affectedPages.reduce((s: number, p: { after: number }) => s + p.after, 0), crawl.after.v);
    const row = (await list(a, site.id)).find((d) => d.id === decision.id)!;
    assert.equal(row.evidence, "correlated");
    assert.equal(row.observed.rate, false);
  });
});

describe("detected changes", () => {
  // Changes themselves are detected by the site fetch: api/readiness.test.ts.
  test("a site whose robots.txt never changed has none: an unknown id is 404", async () => {
    assert.equal((await h.post("/internal/detected-changes/get", { userId: a, siteId: sk.siteId, id: "ac_robots_0929" })).status, 404);
    assert.equal((await h.post("/internal/detected-changes/review", { userId: a, siteId: sk.siteId, id: "ac_robots_0929", status: "dismissed" })).status, 404);
    assert.equal((await h.post("/internal/detected-changes/review", { userId: a, siteId: sk.siteId, id: "ac_x", status: "gone" })).status, 400);
    const listed = await h.ok("/internal/decisions/list", { userId: a, siteId: sk.siteId });
    assert.deepEqual(listed.toReview, []);
    answers.push({ name: "reviewed", type: "DecisionList", value: listed });
  });
});

describe("tenancy", () => {
  test("B reaches none of A's decisions, through A's site or B's own; a viewer reads but can't change them", async () => {
    const id = sk.decisionId;
    const decision = input();
    const endpoints: Array<[string, Record<string, unknown>]> = [
      ["/internal/decisions/list", {}],
      ["/internal/decisions/detail", { decisionId: id }],
      ["/internal/decisions/add", { decision }],
      ["/internal/decisions/update", { decisionId: id, decision }],
      ["/internal/decisions/delete", { decisionId: id }],
      ["/internal/decisions/restore", { decisionId: id }],
      ["/internal/detected-changes/get", { id: "ac_x" }],
      ["/internal/detected-changes/review", { id: "ac_x", status: "dismissed" }],
    ];
    for (const [path, body] of endpoints) {
      const reply = await h.post(path, { userId: b, siteId: sk.siteId, ...body });
      assert.equal(reply.status, 404, `${path}: ${JSON.stringify(reply.body)}`);
    }
    for (const path of ["/internal/decisions/detail", "/internal/decisions/update", "/internal/decisions/delete", "/internal/decisions/restore"]) {
      const reply = await h.post(path, { userId: b, siteId: other.site, decisionId: id, decision });
      assert.equal(reply.status, 404, `${path} under B's site`);
    }
    assert.deepEqual(await list(b, other.site), []);

    await h.ok("/internal/decisions/list", { userId: viewer, siteId: sk.siteId });
    await h.ok("/internal/decisions/detail", { userId: viewer, siteId: sk.siteId, decisionId: id });
    for (const [path, body] of endpoints.filter(([p]) => !p.endsWith("/list") && !p.endsWith("/detail") && !p.endsWith("/get"))) {
      assert.equal((await h.post(path, { userId: viewer, siteId: sk.siteId, ...body })).status, 403, path);
    }
    const { rows } = await h.owner.query("select deleted_at from core.decisions where decision_id = $1", [id]);
    assert.equal(rows[0].deleted_at, null);
  });
});

test("every answer type-checks against lib/data/types.ts", () => {
  assert.ok(answers.length >= 7, "the tests above collected the answers");
  const { file, diagnostics } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], `JSON that doesn't fit lib/data/types.ts (${file})`);
});
