// Entitlements (entitlements.ts): unlimited by default; a plugged-in
// implementation refuses a new site, client or prompt with 402 and its own
// words, sees the tenant transaction, and changes nothing when it refuses.
// Run: npm run test -w server (needs Postgres up and migrated).

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { closeDb } from "./db.ts";
import { entitlements, setEntitlements, UNLIMITED, type Entitlements, type Limited } from "./entitlements.ts";
import { stopJobs } from "./jobs/boss.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { fixtureEnvironment, startHarness, type Harness } from "./testing/harness.ts";
import { newSite } from "./testing/ingest.ts";

fixtureEnvironment();
let h: Harness;
let user = "";
let site: { organizationId: string; siteId: string };
let orgSlug = "";
const orgs: string[] = [];

const refusing = (what: Limited[]): Entitlements & { asked: string[] } => {
  const asked: string[] = [];
  return {
    name: "test-plan",
    asked,
    async check(tx, limit, input) {
      // It runs in the caller's tenant transaction: the client is readable.
      const { rows } = await tx.query("select 1 from core.clients where client_id = $1", [input.clientId]);
      asked.push(`${limit}:${rows.length}`);
      return what.includes(limit) ? { ok: false, code: `plan_${limit}s`, message: `Your plan has no room for another ${limit}.` } : { ok: true };
    },
    recordUsage: async () => {},
  };
};

const prompt = (text: string) => ({
  text,
  groupId: null,
  tags: [],
  engineIds: ["openai.luna.search"],
  market: { country: "US", language: "en" },
  schedule: { cadence: "daily", samplesPerSlot: 1 },
});

before(async () => {
  h = await startHarness();
  user = await h.newUser("entitlements");
  site = await newSite(h, user, `entitlements-${h.run}.test`);
  orgs.push(site.organizationId);
  orgSlug = (await h.owner.query<{ slug: string }>("select slug from core.organizations where organization_id = $1", [site.organizationId])).rows[0]!.slug;
});

beforeEach(() => setEntitlements(null));

after(async () => {
  setEntitlements(null);
  try {
    if (h) await deleteOrganizations(h.owner, orgs);
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("loading", () => {
  test("no ALLSIGHT_ENTITLEMENTS: unlimited", async () => {
    delete process.env.ALLSIGHT_ENTITLEMENTS;
    assert.equal((await entitlements()).name, "unlimited");
    assert.deepEqual(await UNLIMITED.check(null as never, "site", { clientId: "x" }), { ok: true });
  });

  test("a module path: its default export", async () => {
    const dir = mkdtempSync(join(tmpdir(), "entitlements-"));
    const file = join(dir, "plan.mjs");
    writeFileSync(file, `export default { name: "from-file", check: async () => ({ ok: true }), recordUsage: async () => {} };\n`);
    process.env.ALLSIGHT_ENTITLEMENTS = file;
    try {
      assert.equal((await entitlements()).name, "from-file");
    } finally {
      delete process.env.ALLSIGHT_ENTITLEMENTS;
    }
  });

  test("a relative path or a module without check/recordUsage stops the process instead of turning billing off", async () => {
    process.env.ALLSIGHT_ENTITLEMENTS = "plan.mjs";
    await assert.rejects(entitlements(), /absolute path/);
    setEntitlements(null);
    const file = join(mkdtempSync(join(tmpdir(), "entitlements-")), "empty.mjs");
    writeFileSync(file, "export default {};\n");
    process.env.ALLSIGHT_ENTITLEMENTS = file;
    try {
      await assert.rejects(entitlements(), /must export default/);
    } finally {
      delete process.env.ALLSIGHT_ENTITLEMENTS;
    }
  });
});

describe("checks", () => {
  test("a plan with no room for sites refuses a new site with 402 and makes nothing", async () => {
    const plan = refusing(["site"]);
    setEntitlements(plan);
    const host = `refused-${h.run}.test`;
    const reply = await h.post("/internal/setup/sites/create", { userId: user, orgSlug, primaryHost: host });
    assert.equal(reply.status, 402, JSON.stringify(reply.body));
    assert.equal(reply.body.error.code, "plan_sites");
    assert.match(reply.body.error.message, /no room for another site/);
    assert.deepEqual(plan.asked, ["site:1"]);
    const { rows } = await h.owner.query("select 1 from core.site_hosts where host = $1", [host]);
    assert.equal(rows.length, 0);
  });

  test("a plan with no room for prompts refuses adding one; unlimited lets it through", async () => {
    setEntitlements(refusing(["prompt"]));
    const refused = await h.post("/internal/prompts/add", { userId: user, siteId: site.siteId, runNow: false, prompt: prompt("refused prompt") });
    assert.equal(refused.status, 402, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, "plan_prompts");
    const { rows } = await h.owner.query("select 1 from core.prompts where site_id = $1", [site.siteId]);
    assert.equal(rows.length, 0);

    setEntitlements(null);
    const added = await h.ok("/internal/prompts/add", { userId: user, siteId: site.siteId, runNow: false, prompt: prompt("allowed prompt") });
    assert.equal(added.text, "allowed prompt");
  });

  test("resuming paused prompts asks for as many slots as come back", async () => {
    const added = await h.ok("/internal/prompts/add", { userId: user, siteId: site.siteId, runNow: false, prompt: prompt("to pause") });
    await h.ok("/internal/prompts/status", { userId: user, siteId: site.siteId, promptIds: [added.id], status: "paused" });
    const counts: number[] = [];
    setEntitlements({
      name: "counting",
      check: async (_tx, _what, input) => (counts.push(input.count ?? 1), { ok: false, code: "plan_prompts", message: "No room." }),
      recordUsage: async () => {},
    });
    const reply = await h.post("/internal/prompts/status", { userId: user, siteId: site.siteId, promptIds: [added.id], status: "active" });
    assert.equal(reply.status, 402);
    assert.deepEqual(counts, [1]);
  });
});
