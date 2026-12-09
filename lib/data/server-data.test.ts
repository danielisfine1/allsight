// lib/data reads the server: with DEMO_DATA off (the default), every function
// calls its /internal endpoint with the user's id and the internal token and
// passes the answer through; no fixture is ever read, a fixture's site id
// included. Against a stand-in server (lib/testing/fake-server.ts).
//   npm run test:web

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startFakeServer } from "@/lib/testing/fake-server";
import type { AnalyticsQuery, Scope, SiteCapabilities } from "./types";

const USER = "0199f0a0-0000-7000-8000-00000000000a";
const SITE = "0199f0a0-0000-7000-8000-000000000001";

const scope: Scope = {
  organizations: [
    {
      id: "0199f0a0-0000-7000-8000-0000000000aa",
      slug: "example-agency",
      name: "Example Agency",
      role: "owner",
      clients: [
        {
          id: "0199f0a0-0000-7000-8000-0000000000cc",
          organizationId: "0199f0a0-0000-7000-8000-0000000000aa",
          slug: "agency",
          name: "Example Agency",
          implicit: false,
          sites: [
            {
              id: SITE,
              clientId: "0199f0a0-0000-7000-8000-0000000000cc",
              primaryHost: "agency.example",
              hosts: ["agency.example", "www.agency.example"],
              timezone: "America/Costa_Rica",
              health: "warning",
              healthNote: "Add prompts to test how AI assistants answer about you.",
              onboarding: { done: 1, total: 4 },
              decisionsToReview: 0,
            },
          ],
        },
      ],
    },
  ],
};

const capabilities: SiteCapabilities = {
  siteId: SITE,
  sources: [{ source: "logs", status: "healthy", label: "Server logs", tz: "America/Costa_Rica" }],
  engines: [],
  setup: { done: 1, total: 4, required: 2, requiredDone: 1 },
  prompts: { active: 0, runsToday: { done: 0, total: 0 } },
  blocked: [],
};

const notFound = [404, { error: { code: "not_found", message: "No such site, or you don't have access to it." } }] as [number, unknown];

let fake: Awaited<ReturnType<typeof startFakeServer>>;
let data: typeof import("./index");

before(async () => {
  delete process.env.DEMO_DATA;
  fake = await startFakeServer({
    "/internal/scope": () => [200, scope],
    "/internal/sites/capabilities": (body) => (body.siteId === SITE ? [200, capabilities] : notFound),
    "/internal/analytics/query": () => [200, { series: [], sources: [], query: { grainUsed: "day", cached: false, ms: 1 } }],
    "/internal/overview/movers": () => [200, []],
  });
  data = await import("./index");
});

after(() => fake.close());

test("the scope is the server's: the user's own organizations and nothing else", async () => {
  const answer = await data.getScope(USER);
  assert.deepEqual(answer, scope);
  const call = fake.calls.find((c) => c.path === "/internal/scope")!;
  assert.deepEqual(call.body, { userId: USER });
  assert.equal(call.token, "web-test-token");
});

test("a signed-in user lands on their first real site", () => {
  assert.equal(data.defaultSitePath(scope), "/example-agency/agency.example");
  assert.equal(data.defaultSitePath({ organizations: [] }), null);
  assert.equal(data.findSite(scope, "example-agency", "agency.example")?.site.id, SITE);
  assert.equal(data.findSite(scope, "acme", "bakery.com"), null);
});

test("reads go to the server with the user's id, and its answers pass through", async () => {
  assert.deepEqual(await data.getCapabilities(USER, SITE), capabilities);
  const request: AnalyticsQuery = {
    scope: { siteIds: [SITE] },
    metrics: ["crawler_requests"],
    breakdown: ["crawler"],
    filters: [],
    range: { from: "2026-09-22", to: "2026-10-19", tz: "site" },
    compare: { mode: "previous_period" },
    grain: "day",
  };
  await data.query(USER, request);
  assert.deepEqual(fake.calls.find((c) => c.path === "/internal/analytics/query")!.body, { userId: USER, ...request });
  await data.getPageMovers(USER, { siteId: SITE, filters: [], range: { from: "2026-09-22", to: "2026-10-19" }, compare: null });
  assert.deepEqual(fake.calls.find((c) => c.path === "/internal/overview/movers")!.body, {
    userId: USER,
    siteId: SITE,
    filters: [],
    range: { from: "2026-09-22", to: "2026-10-19" },
    compare: null,
  });
});

test("with demo data off, a fixture's site id is just a site the server doesn't know", async () => {
  assert.equal(data.isDemoSite("s_bakery"), false);
  await assert.rejects(() => data.getCapabilities(USER, "s_bakery"), (err: Error & { status?: number }) => err.status === 404);
});
