// Demo mode (DEMO_DATA=1): the fixture tenants appear after the user's real
// organizations, named as demo data, and only their sites read fixtures; the
// user still lands on their real site. Against a stand-in server
// (lib/testing/fake-server.ts).
//   npm run test:web

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startFakeServer } from "@/lib/testing/fake-server";
import type { Scope } from "./types";

const USER = "0199f0a0-0000-7000-8000-00000000000a";
const SITE = "0199f0a0-0000-7000-8000-000000000001";

const real: Scope = {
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
          slug: "events",
          name: "Event Kit",
          implicit: false,
          sites: [
            {
              id: SITE,
              clientId: "0199f0a0-0000-7000-8000-0000000000cc",
              primaryHost: "events.example",
              hosts: ["events.example"],
              timezone: "America/Costa_Rica",
              health: "setup",
              healthNote: "Connect your server logs or Cloudflare, and add prompts, to start.",
              onboarding: { done: 0, total: 4 },
              decisionsToReview: 0,
            },
          ],
        },
      ],
    },
  ],
};

let fake: Awaited<ReturnType<typeof startFakeServer>>;
let data: typeof import("./index");

before(async () => {
  process.env.DEMO_DATA = "1";
  fake = await startFakeServer({ "/internal/scope": () => [200, real] });
  data = await import("./index");
});

after(() => fake.close());

test("demo tenants follow the real organizations, labelled as demo data", async () => {
  const scope = await data.getScope(USER);
  assert.equal(scope.organizations[0]!.slug, "example-agency");
  const demo = scope.organizations.slice(1);
  assert.ok(demo.length > 0);
  for (const org of demo) {
    assert.match(org.name, /\(demo data\)$/);
    for (const site of org.clients.flatMap((c) => c.sites)) assert.ok(data.isDemoSite(site.id), site.id);
  }
  assert.equal(data.defaultSitePath(scope), "/example-agency/events.example");
});

test("a demo site reads the fixtures without calling the server; a real one still calls it", async () => {
  const before = fake.calls.length;
  const capabilities = await data.getCapabilities(USER, "s_bakery");
  assert.equal(capabilities.siteId, "s_bakery");
  assert.equal(fake.calls.length, before);
  assert.equal(data.isDemoSite(SITE), false);
  await assert.rejects(() => data.getCapabilities(USER, SITE), (err: Error & { status?: number }) => err.status === 404);
  assert.equal(fake.calls.at(-1)!.path, "/internal/sites/capabilities");
});
