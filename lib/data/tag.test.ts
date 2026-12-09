// lib/data/tag.ts reads the server (DEMO_DATA off): each function calls its
// /internal/tag endpoint with the user's id and passes the answer through;
// a refusal comes back as the server's error. Demo sites have no tag.
//   npm run test:web

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startFakeServer } from "@/lib/testing/fake-server";
import type { TagSetup, TagVerify } from "./types";

const USER = "0199f0a0-0000-7000-8000-00000000000a";
const SITE = "0199f0a0-0000-7000-8000-000000000001";

const setup: TagSetup = {
  install: { tagId: "as_tag_AbCdEfGh12345678", mode: "cookieless", enabled: true, createdAt: "2026-10-20T10:00:00.000Z", tagVersion: "1.0.0" },
  scriptUrl: "https://allsight.io/v1/tag.js",
  endpoint: "https://allsight.io/v1/tag",
  hosts: ["agency.example", "www.agency.example"],
  state: "receiving",
  label: "Receiving",
  lastHit: { at: "2026-10-20T11:00:00.000Z", host: "www.agency.example", path: "/pricing" },
  lastAiAt: "2026-10-20T11:00:00.000Z",
  last24h: { views: 40, landings: 12, aiEvents: 3, tests: 1, bots: 2, otherHost: 0, noConsent: 0, late: 0, limited: 0 },
  daily: [{ day: "2026-10-20", views: 40, aiSessions: 1 }],
  rejectedHosts: [],
  measured: {
    from: "2026-09-23",
    to: "2026-10-20",
    provenance: "measured",
    sessions: 1,
    pageviews: 2,
    keyEvents: 1,
    convertedSessions: 1,
    byPlatform: [{ platform: "openai", name: "OpenAI", sessions: 1 }],
    topPages: [{ pageId: "42", path: "/pricing", sessions: 1, keyEvents: 1 }],
    events: [{ name: "book_demo", events: 1, sessions: 1 }],
  },
  canManage: true,
};
const verified: TagVerify = { seen: true, at: "2026-10-20T11:00:00.000Z", host: "www.agency.example", path: "/", consent: "none", lastHitAt: null, rejectedHost: null };

let fake: Awaited<ReturnType<typeof startFakeServer>>;
let data: typeof import("./tag");

before(async () => {
  delete process.env.DEMO_DATA;
  fake = await startFakeServer({
    "/internal/tag/get": () => [200, setup],
    "/internal/tag/create": (body) => [200, { ...setup, install: { ...setup.install!, mode: body.mode } }],
    "/internal/tag/settings": () => [403, { error: { code: "forbidden", message: "Your role can't do that here." } }],
    "/internal/tag/verify": () => [200, verified],
  });
  data = await import("./tag");
});

after(() => fake.close());

test("reads and changes go to the server with the user's id", async () => {
  assert.deepEqual(await data.getTagSetup(USER, SITE), setup);
  assert.deepEqual(fake.calls.find((c) => c.path === "/internal/tag/get")!.body, { userId: USER, siteId: SITE });
  assert.equal((await data.createTag(USER, SITE, "consent")).install?.mode, "consent");
  assert.deepEqual(fake.calls.at(-1)!.body, { userId: USER, siteId: SITE, mode: "consent" });
  assert.deepEqual(await data.verifyTag(USER, SITE, "Abc12345"), verified);
  assert.deepEqual(fake.calls.at(-1)!.body, { userId: USER, siteId: SITE, code: "Abc12345" });
  await assert.rejects(() => data.updateTag(USER, SITE, { enabled: false }), (err: Error & { status?: number }) => err.status === 403);
  assert.deepEqual(fake.calls.at(-1)!.body, { userId: USER, siteId: SITE, enabled: false });
});
