// A client's own answer engine keys: owners and admins set them, nobody reads
// them back (listings show the last four characters), they're stored
// encrypted, and the client's prompt runs call the provider with its own key
// instead of the server's. Against the workspace's Postgres, on the walking
// skeleton (the engines answer from fixtures).
// Run: npm run test -w server (Postgres up and migrated).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { currentTransports, setTransports } from "../providers.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { fakeOpenAi } from "../testing/fixtures.ts";
import { fixtureEnvironment, runJobs, startHarness, walkingSkeleton, type Harness, type Skeleton } from "../testing/harness.ts";

fixtureEnvironment();
let h: Harness;
let sk: Skeleton;
let owner = "";
let viewer = "";
let stranger = "";
const KEY = "sk-proj-clientOwnKey0123456789abcdefWXYZ";

before(async () => {
  h = await startHarness();
  owner = await h.newUser("pk-owner");
  viewer = await h.newUser("pk-viewer");
  stranger = await h.newUser("pk-stranger");
  sk = await walkingSkeleton(h, owner, `provider-keys-${h.run}.test`);
  await h.owner.query("insert into core.org_memberships (organization_id, user_id, role, client_scope) values ($1, $2, 'viewer', 'all')", [sk.organizationId, viewer]);
});

after(async () => {
  if (h) await deleteOrganizations(h.owner, [sk?.organizationId].filter((id): id is string => Boolean(id)));
  await h?.close();
  await stopJobs({ timeout: 5000 });
  await closeDb();
});

describe("a client's provider keys", () => {
  test("only owners and admins set or list them; the answer never carries the key", async () => {
    for (const userId of [viewer, stranger]) {
      const set = await h.post("/internal/clients/provider-keys/set", { userId, clientId: sk.clientId, provider: "openai", key: KEY });
      assert.ok([403, 404].includes(set.status), `set as ${userId === viewer ? "viewer" : "stranger"}: ${set.status}`);
      const list = await h.post("/internal/clients/provider-keys/list", { userId, clientId: sk.clientId });
      assert.ok([403, 404].includes(list.status));
    }
    const bad = await h.post("/internal/clients/provider-keys/set", { userId: owner, clientId: sk.clientId, provider: "gemini", key: KEY });
    assert.equal(bad.status, 400);

    const set = await h.ok("/internal/clients/provider-keys/set", { userId: owner, clientId: sk.clientId, provider: "openai", key: KEY });
    assert.equal(set.key.provider, "openai");
    assert.equal(set.key.last4, "WXYZ");
    assert.ok(!JSON.stringify(set).includes(KEY));
    const { keys } = await h.ok("/internal/clients/provider-keys/list", { userId: owner, clientId: sk.clientId });
    assert.deepEqual(keys.map((k: { provider: string; last4: string }) => [k.provider, k.last4]), [["openai", "WXYZ"]]);
    assert.ok(!JSON.stringify(keys).includes(KEY));
  });

  test("it is stored encrypted, and only the vault role can read the table", async () => {
    const { rows } = await h.owner.query<{ ciphertext: Buffer }>("select ciphertext from vault.client_provider_keys where client_id = $1", [sk.clientId]);
    assert.equal(rows.length, 1);
    assert.ok(!rows[0]!.ciphertext.toString("latin1").includes(KEY));
    const { rows: grants } = await h.owner.query<{ ok: boolean }>("select has_table_privilege('app_rw', 'vault.client_provider_keys', 'SELECT') as ok");
    assert.equal(grants[0]!.ok, false);
  });

  test("the client's runs call the provider with the client's key, not the server's", async () => {
    const seen: string[] = [];
    const before = currentTransports();
    const fake = fakeOpenAi(sk.host);
    setTransports({
      ...before,
      openai: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization") ?? "");
        return fake(input, init);
      }) as typeof fetch,
    });
    try {
      await h.ok("/internal/prompts/run-now", { userId: owner, siteId: sk.siteId, engineIds: ["openai.luna.search"], samples: 1 });
      await runJobs();
    } finally {
      setTransports(before);
    }
    assert.ok(seen.length >= 1, "OpenAI was called");
    assert.ok(seen.every((a) => a === `Bearer ${KEY}`), "with the client's key");
  });

  test("removed, the runs fall back to the server's key", async () => {
    const removed = await h.ok("/internal/clients/provider-keys/remove", { userId: owner, clientId: sk.clientId, provider: "openai" });
    assert.equal(removed.removed, true);
    const seen: string[] = [];
    const before = currentTransports();
    const fake = fakeOpenAi(sk.host);
    setTransports({
      ...before,
      openai: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization") ?? "");
        return fake(input, init);
      }) as typeof fetch,
    });
    try {
      await h.ok("/internal/prompts/run-now", { userId: owner, siteId: sk.siteId, engineIds: ["openai.luna.search"], samples: 1 });
      await runJobs();
    } finally {
      setTransports(before);
    }
    assert.ok(seen.length >= 1);
    assert.ok(seen.every((a) => a === `Bearer ${process.env.OPENAI_API_KEY}`));
  });
});
