// Traffic and the GA4 connector read and write through the server (W5-D):
// each function calls its /internal endpoint with the user's id and passes
// the answer through; nothing here ever holds a Google token (the callback
// hands Google's code to the server). A demo site never reaches the server.
// Against a stand-in server.
//   npm run test:web

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startFakeServer } from "@/lib/testing/fake-server";
import type { Ga4CallbackResult, Ga4PropertyList, TrafficReport } from "./types";

const USER = "0199f0a0-0000-7000-8000-00000000000a";
const SITE = "0199f0a0-0000-7000-8000-000000000001";
const GRANT = "0199f0a0-0000-7000-8000-0000000000b1";

const report: TrafficReport = {
  primary: "logs",
  chosen: false,
  canChoose: true,
  sources: [],
  trend: [],
  handover: null,
  landingPages: [],
  landingPagesTotal: 0,
  keyEvents: null,
};
const properties: Ga4PropertyList = {
  account: { grantId: GRANT, email: "analytics@example.com", status: "healthy", addedBy: "Ana", addedAt: "2026-10-20T14:00:00.000Z" },
  properties: [{ propertyId: "properties/312345678", name: "Example website", accountName: "Example", suggested: true }],
};
const callback: Ga4CallbackResult = { siteId: SITE, grantId: GRANT, retryUrl: null, error: null };

let fake: Awaited<ReturnType<typeof startFakeServer>>;
let traffic: typeof import("./traffic");

before(async () => {
  delete process.env.DEMO_DATA;
  fake = await startFakeServer({
    "/internal/traffic": () => [200, report],
    "/internal/traffic/primary": (body) => [200, { primary: body.source ?? "logs", chosen: body.source !== null }],
    "/internal/ga4/oauth/start": () => [200, { url: "https://accounts.google.com/o/oauth2/v2/auth?state=x" }],
    "/internal/ga4/oauth/callback": () => [200, callback],
    "/internal/ga4/properties": () => [200, properties],
    "/internal/ga4/connect": () => [200, { connectionId: "0199f0a0-0000-7000-8000-0000000000c1", replaced: false }],
    "/internal/ga4/disconnect": () => [200, { disconnected: true }],
    "/internal/ga4/sync-now": () => [200, { queued: true }],
  });
  traffic = await import("./traffic");
});

after(() => fake.close());

const last = (path: string) => fake.calls.filter((c) => c.path === path).at(-1)!;

test("the Traffic report and the primary source are the server's, asked for with the user's id", async () => {
  const request = { siteId: SITE, range: { from: "2026-09-22", to: "2026-10-19" }, compare: null, filters: [], grain: "day" as const };
  assert.deepEqual(await traffic.getTraffic(USER, request), report);
  assert.deepEqual(last("/internal/traffic").body, { userId: USER, ...request });
  assert.deepEqual(await traffic.setPrimaryTrafficSource(USER, { siteId: SITE, source: "ga4" }), { primary: "ga4", chosen: true });
  assert.deepEqual(last("/internal/traffic/primary").body, { userId: USER, siteId: SITE, source: "ga4" });
});

test("connecting GA4: the consent URL, Google's code to the server, a property, sync and disconnect", async () => {
  assert.match((await traffic.startGa4Connect(USER, { siteId: SITE })).url, /^https:\/\/accounts\.google\.com\//);
  assert.deepEqual(await traffic.finishGa4Connect(USER, { state: `${SITE}.abc`, code: "4/0Ab-code" }), callback);
  assert.deepEqual(last("/internal/ga4/oauth/callback").body, { userId: USER, state: `${SITE}.abc`, code: "4/0Ab-code" });
  assert.deepEqual(await traffic.getGa4Properties(USER, { siteId: SITE, grantId: GRANT }), properties);
  await traffic.connectGa4Property(USER, { siteId: SITE, grantId: GRANT, propertyId: "properties/312345678" });
  assert.deepEqual(last("/internal/ga4/connect").body, { userId: USER, siteId: SITE, grantId: GRANT, propertyId: "properties/312345678" });
  assert.deepEqual(await traffic.syncGa4Now(USER, { siteId: SITE }), { queued: true });
  assert.deepEqual(await traffic.disconnectGa4(USER, { siteId: SITE }), { disconnected: true });
  // Nothing sent to the server carries a token of Google's.
  assert.ok(fake.calls.every((c) => !JSON.stringify(c.body).includes("ya29.")));
});

test("a fixture site's id with demo mode off still goes to the server (never a fixture)", async () => {
  await traffic.getTraffic(USER, { siteId: "s_bakery", range: { from: "2026-09-22", to: "2026-10-19" }, compare: null, filters: [], grain: "week" });
  assert.equal(last("/internal/traffic").body.siteId, "s_bakery");
});
