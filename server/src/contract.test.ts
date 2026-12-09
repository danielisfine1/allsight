// Every /internal endpoint behind a lib/data function answers with JSON that
// type-checks against lib/data/types.ts, the UI's own types: lib/data passes
// the server's answers through as those types.
//
// The test runs the walking skeleton on fixtures, makes the calls the Site
// Overview makes (lib/data/overview.ts) and compiles each JSON answer as a
// literal of its lib/data type (testing/contract.ts). The section screens'
// endpoints are checked the same way in their own tests (api/*.test.ts).

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { addDays, todayIn } from "./api/dates.ts";
import { closeDb } from "./db.ts";
import { stopJobs } from "./jobs/boss.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "./testing/contract.ts";
import { fixtureEnvironment, startHarness, walkingSkeleton, type Harness, type Skeleton } from "./testing/harness.ts";

fixtureEnvironment();
let h: Harness;
let user = "";
let sk: Skeleton;

before(async () => {
  h = await startHarness();
  user = await h.newUser("contract");
  sk = await walkingSkeleton(h, user, `tallyboard-${h.run}.test`);
});

// Whatever failed before, close everything, or the process never exits.
after(async () => {
  try {
    if (h && sk) await deleteOrganizations(h.owner, [sk.organizationId]);
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

/** lib/data function → the endpoint it calls and the type its JSON must be. */
export const LIB_DATA_ENDPOINTS = {
  getScope: { path: "/internal/scope", type: "Scope" },
  getCapabilities: { path: "/internal/sites/capabilities", type: "SiteCapabilities" },
  query: { path: "/internal/analytics/query", type: "AnalyticsResponse" },
  getFacets: { path: "/internal/analytics/facets", type: "FacetValue[]" },
  getAnnotations: { path: "/internal/annotations", type: "Annotation[]" },
  getDecisions: { path: "/internal/rows/decision", type: "DecisionRow[]" },
  getAttention: { path: "/internal/overview/attention", type: "AttentionItem[]" },
  getChanges: { path: "/internal/overview/changes", type: "ChangeItem[]" },
  getPageMovers: { path: "/internal/overview/movers", type: "PageMove[]" },
} as const;

type Case = { name: string; fn: keyof typeof LIB_DATA_ENDPOINTS; request?: Record<string, unknown>; requestType?: string; body: Record<string, unknown> };

test("every lib/data endpoint's JSON type-checks against lib/data/types.ts", async () => {
  const today = todayIn("Europe/Madrid");
  const range = { from: addDays(today, -27), to: today, tz: "site" };
  const site = { siteIds: [sk.siteId] };
  const base = { scope: site, filters: [], range, compare: { mode: "previous_period" }, grain: "day", unsupported: "ignore_and_flag" };
  // The Overview's three queries (lib/data/overview.ts), plus filters, weeks and a custom compare.
  const queries: Array<[string, Record<string, unknown>]> = [
    ["path", { ...base, metrics: ["crawler_urls_unique", "crawler_requests", "mention_rate", "citation_rate", "visibility_score", "ai_referral_sessions", "ai_referral_share", "ai_conversions"], breakdown: [] }],
    ["matrix", { ...base, metrics: ["crawler_requests", "mention_rate", "citation_rate", "ai_referral_sessions", "ai_conversions"], breakdown: ["platform"] }],
    ["trend", { ...base, metrics: ["crawler_requests"], breakdown: ["platform"], limit: 1, rest: true }],
    ["filtered", { ...base, metrics: ["crawler_requests", "citations", "mention_rate"], breakdown: [], filters: [{ dim: "folder", op: "in", values: ["/agencies/"] }, { dim: "country", op: "in", values: ["es"] }] }],
    ["weeks", { ...base, metrics: ["crawler_blocked", "runs"], breakdown: [], grain: "week", compare: { mode: "custom", from: addDays(today, -60), to: addDays(today, -33) } }],
  ];
  const cases: Case[] = [
    { name: "scope", fn: "getScope", body: { userId: user } },
    { name: "capabilities", fn: "getCapabilities", body: { userId: user, siteId: sk.siteId } },
    ...queries.map(([name, q]): Case => ({ name: `query_${name}`, fn: "query", request: q, requestType: "AnalyticsQuery", body: { userId: user, ...q } })),
    ...["platform", "folder", "country", "device"].map((dim): Case => ({ name: `facets_${dim}`, fn: "getFacets", body: { userId: user, siteId: sk.siteId, dim, from: range.from, to: range.to } })),
    { name: "annotations", fn: "getAnnotations", body: { userId: user, siteId: sk.siteId, from: addDays(today, -60), to: today } },
    { name: "annotations_typed", fn: "getAnnotations", body: { userId: user, siteId: sk.siteId, from: range.from, to: today, types: ["decision", "data_gap"] } },
    { name: "decisions", fn: "getDecisions", body: { userId: user, siteId: sk.siteId, limit: 5 } },
    { name: "attention", fn: "getAttention", body: { userId: user, siteId: sk.siteId } },
    { name: "changes", fn: "getChanges", body: { userId: user, siteId: sk.siteId, filters: [] } },
    { name: "changes_filtered", fn: "getChanges", body: { userId: user, siteId: sk.siteId, filters: [{ dim: "platform", op: "not_in", values: ["google"] }] } },
    { name: "movers", fn: "getPageMovers", body: { userId: user, siteId: sk.siteId, filters: [] } },
  ];

  const answers: Answer[] = [];
  const seen = new Set<string>();
  for (const c of cases) {
    const answer = await h.ok(LIB_DATA_ENDPOINTS[c.fn].path, c.body);
    seen.add(c.fn);
    answers.push({ name: c.name, type: LIB_DATA_ENDPOINTS[c.fn].type, value: answer });
    if (c.request) answers.push({ name: `${c.name}_request`, type: c.requestType!, value: c.request });
  }
  assert.deepEqual([...seen].sort(), Object.keys(LIB_DATA_ENDPOINTS).sort(), "every lib/data function is called");

  const { file, diagnostics } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], `JSON that doesn't fit lib/data/types.ts (${file})`);
});
