// lib/data/readiness.ts reads the server (DEMO_DATA off): each function calls
// its /internal/readiness endpoint with the user's id and passes the answer
// through; a page the server doesn't know is null. And the demo fixture
// (DEMO_DATA=1 only) is consistent: its counts are its checks', every
// crawler has an access, its score is its checks' arithmetic.
//   npm run test:web

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startFakeServer } from "@/lib/testing/fake-server";
import { demoPageScore, demoReadiness } from "./fixtures/readiness";
import { contextFor } from "./fixtures/tenants";
import type { ReadinessReport } from "./types";

const USER = "0199f0a0-0000-7000-8000-00000000000a";
const SITE = "0199f0a0-0000-7000-8000-000000000001";

const empty: ReadinessReport = {
  checkedAt: null,
  state: "never",
  stateNote: null,
  counts: { pass: 0, warn: 0, fail: 0, info: 0, unknown: 0 },
  checks: [],
  robots: { file: null, policies: [], versions: [] },
  files: [],
  pages: { watched: [], limit: 25, renderer: false, scoreVersion: "page_score@1" },
  userAgent: "Mozilla/5.0 (compatible; AllSightBot/1.0; +http://localhost:3050/docs/bot)",
  sources: [],
  canEdit: true,
};

let fake: Awaited<ReturnType<typeof startFakeServer>>;
let data: typeof import("./readiness");

before(async () => {
  delete process.env.DEMO_DATA;
  fake = await startFakeServer({
    "/internal/readiness/report": () => [200, empty],
    "/internal/readiness/page": () => [404, { error: { code: "not_found", message: "No such page on this site." } }],
    "/internal/readiness/check-now": () => [200, { queued: true, note: "Checking now." }],
    "/internal/readiness/watch": (body) => [400, { error: { code: "invalid_input", message: `${String(body.url)} is not one of the site's hosts.` } }],
  });
  data = await import("./readiness");
});

after(() => fake.close());

test("reads and asks go to the server with the user's id", async () => {
  assert.deepEqual(await data.getReadiness(USER, { siteId: SITE }), empty);
  assert.deepEqual(fake.calls.find((c) => c.path === "/internal/readiness/report")!.body, { userId: USER, siteId: SITE });
  assert.equal(await data.getPageScore(USER, { siteId: SITE, pageId: "42" }), null);
  assert.deepEqual(await data.checkReadinessNow(USER, { siteId: SITE }), { queued: true, note: "Checking now." });
  await assert.rejects(() => data.watchPage(USER, { siteId: SITE, url: "https://elsewhere.example/", watched: true }), (err: Error & { status?: number }) => err.status === 400);
  assert.deepEqual(fake.calls.at(-1)!.body, { userId: USER, siteId: SITE, url: "https://elsewhere.example/", watched: true });
});

test("the demo fixture is consistent with itself", () => {
  const ctx = contextFor("s_bakery", new Date("2026-10-19T12:00:00Z"))!;
  const report = demoReadiness(ctx);
  for (const status of ["pass", "warn", "fail", "info", "unknown"] as const) {
    assert.equal(report.counts[status], report.checks.filter((c) => c.status === status).length, status);
  }
  assert.ok(report.robots.policies.length > 10);
  if (report.robots.file) assert.ok(report.robots.policies.every((p) => p.access.state !== "unknown"));
  const score = demoPageScore(ctx, "p_home")!;
  const applicable = score.checks.filter((c) => c.status !== "info");
  const points = applicable.reduce((s, c) => s + c.earned, 0) / applicable.reduce((s, c) => s + c.weight, 0);
  assert.equal(score.score, Math.round(points * 100));
  assert.equal(score.checks.reduce((s, c) => s + c.weight, 0), 100);
});
