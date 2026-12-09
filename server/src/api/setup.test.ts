// The setup screens' endpoints (api/setup.ts): connections, the checklist
// and its counts, the Cloudflare token check (nothing stored) and connect
// (new, replaced, leftovers disconnected), slug and host availability, adding
// a site to a direct business and to an agency's client, the brand step, the
// server logs page and verify installation; each answer compiled against the
// UI's types, and B, a viewer and a client's own user kept out.
// Run: npm run test -w server (needs Postgres up and migrated).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { currentTransports, setTransports } from "../providers.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { FIXTURE_TOKEN, FIXTURE_ZONE_ID, fakeCloudflare } from "../testing/fixtures.ts";
import { fixtureEnvironment, startHarness, walkingSkeleton, type Harness, type Skeleton } from "../testing/harness.ts";
import { ingestSkeleton, newSite } from "../testing/ingest.ts";

fixtureEnvironment();
let h: Harness;
let a = "";
let b = "";
let viewer = "";
let clientUser = "";
let sk: Skeleton;
let bSite: { organizationId: string; siteId: string };
const orgs: string[] = [];
const answers: Answer[] = [];
const base = () => `/t/${sk.host}`;

before(async () => {
  h = await startHarness();
  a = await h.newUser("setup-a");
  b = await h.newUser("setup-b");
  viewer = await h.newUser("setup-viewer");
  clientUser = await h.newUser("setup-client");
  sk = await walkingSkeleton(h, a, `setup-${h.run}.test`);
  orgs.push(sk.organizationId);
  await ingestSkeleton(h, a, { siteId: sk.siteId, host: sk.host });
  bSite = await newSite(h, b, `setup-b-${h.run}.test`);
  orgs.push(bSite.organizationId);
  await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [sk.organizationId, viewer]);
  await h.owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [sk.clientId, clientUser]);
});

// Whatever failed before, close everything, or the process never exits.
after(async () => {
  try {
    if (h) await deleteOrganizations(h.owner, orgs);
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("reads", () => {
  test("connections: server logs first, Cloudflare with its token's last four, AllSight's own fetch waiting, the rest not connected", async () => {
    const list = await h.ok("/internal/setup/connections", { userId: a, siteId: sk.siteId, base: base() });
    answers.push({ name: "connections", type: "Connection[]", value: list });
    assert.deepEqual(list.map((c: { provider: string }) => c.provider), ["logs", "cloudflare", "ga4", "site_fetch", "tag"]);
    const [logs, cloudflare, ...later] = list;
    assert.notEqual(logs.status, "not_connected");
    assert.match(logs.externalProperty, /BD widget/);
    assert.notEqual(cloudflare.status, "not_connected");
    assert.equal(cloudflare.credentials.last4, FIXTURE_TOKEN.slice(-4));
    assert.deepEqual(cloudflare.credentials.scopes, ["Zone · Zone · Read", "Zone · Analytics · Read"]);
    // The robots.txt fetch needs nothing connected: it waits for its first daily read.
    assert.equal(later.find((c: { provider: string }) => c.provider === "site_fetch").status, "awaiting_first_data");
    assert.ok(later.filter((c: { provider: string }) => c.provider !== "site_fetch").every((c: { status: string }) => c.status === "not_connected"));
    // A client's own users see no credentials (D12).
    const theirs = await h.ok("/internal/setup/connections", { userId: clientUser, siteId: sk.siteId, base: base() });
    assert.equal(theirs[1].credentials, undefined);
  });

  test("checklist: done from real state, and the counts are the sidebar's and the capabilities'", async () => {
    const list = await h.ok("/internal/setup/checklist", { userId: a, siteId: sk.siteId, base: base() });
    answers.push({ name: "checklist", type: "Checklist", value: list });
    const state = Object.fromEntries(list.items.map((i: { id: string; state: string }) => [i.id, i.state]));
    assert.deepEqual(
      { website: state.website, brand: state.brand, prompts: state.prompts, logs: state.logs, decisions: state.decisions, competitors: state.competitors },
      { website: "done", brand: "done", prompts: "done", logs: "done", decisions: "done", competitors: "done" },
    );
    assert.equal(list.items.find((i: { id: string }) => i.id === "prompts").action.href, `${base()}/answers/prompts`);
    assert.match(list.items.find((i: { id: string }) => i.id === "brand").detail, /^Answers are matched against Tallyboard/);
    const caps = await h.ok("/internal/sites/capabilities", { userId: a, siteId: sk.siteId });
    assert.equal(caps.setup.done, list.counts.required.done + list.counts.recommended.done);
    assert.equal(caps.setup.total, list.counts.required.total + list.counts.recommended.total);
    assert.equal(caps.setup.requiredDone, list.counts.required.done);
    const scope = await h.ok("/internal/scope", { userId: a });
    const site = scope.organizations.flatMap((o: any) => o.clients).flatMap((c: any) => c.sites).find((s: any) => s.id === sk.siteId); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.deepEqual(site.onboarding, { done: caps.setup.done, total: caps.setup.total });
  });

  test("a deleted decision no longer counts", async () => {
    await h.owner.query("update core.decisions set deleted_at = now(), deleted_by = $3 where client_id = $1 and decision_id = $2", [sk.clientId, sk.decisionId, a]);
    try {
      const list = await h.ok("/internal/setup/checklist", { userId: a, siteId: sk.siteId, base: base() });
      assert.equal(list.items.find((i: { id: string }) => i.id === "decisions").state, "todo");
    } finally {
      await h.owner.query("update core.decisions set deleted_at = null, deleted_by = null where client_id = $1 and decision_id = $2", [sk.clientId, sk.decisionId]);
    }
  });

  test("server logs: keys, the collector's health, the archive, the endpoint and who may do what", async () => {
    const logs = await h.ok("/internal/setup/logs", { userId: a, siteId: sk.siteId });
    answers.push({ name: "logs", type: "LogCollection", value: logs });
    assert.equal(logs.collector.state, "receiving");
    assert.equal(logs.keys.length, 1);
    assert.match(logs.keys[0].prefix, /^as_live_/);
    assert.match(logs.endpoint, /\/v1\/events$/);
    assert.ok(logs.archive);
    assert.ok(logs.last24h.accepted > 0);
    assert.deepEqual([logs.canManage, logs.canVerify], [true, true]);
    const seen = await h.ok("/internal/setup/logs", { userId: viewer, siteId: sk.siteId });
    assert.deepEqual([seen.canManage, seen.canVerify], [false, false]);
    const theirs = await h.ok("/internal/setup/logs", { userId: clientUser, siteId: sk.siteId });
    assert.equal(theirs.keys[0].prefix, null);
  });
});

describe("Cloudflare", () => {
  let site: { id: string; primaryHost: string };
  let restore: ReturnType<typeof currentTransports>;

  before(async () => {
    const { organization, client } = await h.ok("/internal/orgs/create", { userId: a, name: "Setup CF", slug: `setup-cf-${h.run}`, timezone: "Europe/Madrid" });
    orgs.push(organization.id);
    site = (await h.ok("/internal/sites/create", { userId: a, clientId: client.id, primaryHost: `cf-${h.run}.test` })).site;
    restore = currentTransports();
    setTransports({ ...restore, cloudflare: fakeCloudflare(site.primaryHost) });
  });
  after(() => setTransports(restore));

  const live = async () =>
    (await h.owner.query<{ connection_id: string; status: string; external_id: string | null }>(
      "select connection_id, status, external_id from core.connections where site_id = $1 and source = 'cloudflare' and disconnected_at is null",
      [site.id],
    )).rows;

  test("check: permissions and zones, the site's zone marked, nothing stored", async () => {
    const check = await h.ok("/internal/setup/cloudflare/check", { userId: a, siteId: site.id, token: FIXTURE_TOKEN });
    answers.push({ name: "cf_check", type: "CloudflareTokenCheck", value: check });
    assert.equal(check.ok, true);
    assert.equal(check.last4, FIXTURE_TOKEN.slice(-4));
    assert.deepEqual(check.permissions, { zoneRead: true, analyticsRead: true, logsEdit: null });
    assert.deepEqual(check.zones.filter((z: { matches: boolean }) => z.matches).map((z: { id: string }) => z.id), [FIXTURE_ZONE_ID]);
    const refused = await h.ok("/internal/setup/cloudflare/check", { userId: a, siteId: site.id, token: "cfut_not_the_right_token_0123456789abcdef" });
    answers.push({ name: "cf_check_refused", type: "CloudflareTokenCheck", value: refused });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "auth");
    assert.deepEqual(await live(), []);
    const noAnalytics = fakeCloudflare(site.primaryHost, { analyticsRead: false });
    setTransports({ ...restore, cloudflare: noAnalytics });
    try {
      const partial = await h.ok("/internal/setup/cloudflare/check", { userId: a, siteId: site.id, token: FIXTURE_TOKEN });
      assert.equal(partial.permissions.analyticsRead, false);
      const refusedConnect = await h.post("/internal/setup/cloudflare/connect", { userId: a, siteId: site.id, token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID });
      assert.equal(refusedConnect.status, 400);
      assert.equal(refusedConnect.body.error.code, "insufficient_scope");
    } finally {
      setTransports({ ...restore, cloudflare: fakeCloudflare(site.primaryHost) });
    }
  });

  test("connect: a token checked without a zone is replaced by the real connection; the same zone again replaces the token", async () => {
    // An earlier token that was never given a zone (the two-step endpoints).
    await h.ok("/internal/connections/cloudflare/create", { userId: a, siteId: site.id, token: FIXTURE_TOKEN });
    assert.equal((await live()).length, 1);
    const first = await h.ok("/internal/setup/cloudflare/connect", { userId: a, siteId: site.id, token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID });
    assert.deepEqual(first, { replaced: false });
    const [connection, ...others] = await live();
    assert.deepEqual(others, []);
    assert.deepEqual([connection!.status, connection!.external_id], ["backfilling", FIXTURE_ZONE_ID]);
    const { rows: secrets } = await h.owner.query("select connection_id from vault.connection_secrets where connection_id in (select connection_id from core.connections where site_id = $1)", [site.id]);
    assert.deepEqual(secrets.map((s) => s.connection_id), [connection!.connection_id], "the leftover's secret is deleted");
    const again = await h.ok("/internal/setup/cloudflare/connect", { userId: a, siteId: site.id, token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID });
    assert.deepEqual(again, { replaced: true });
    assert.deepEqual((await live()).map((c) => c.connection_id), [connection!.connection_id]);
    const list = await h.ok("/internal/setup/connections", { userId: a, siteId: site.id, base: "/x/y" });
    assert.equal(list[1].status, "backfilling");
    assert.ok(list[1].backfill === undefined || list[1].backfill.days > 0);
  });

  test("connect refuses a zone the token can't see", async () => {
    const reply = await h.post("/internal/setup/cloudflare/connect", { userId: a, siteId: site.id, token: FIXTURE_TOKEN, zoneId: "0".repeat(32) });
    assert.equal(reply.status, 404);
  });
});

describe("onboarding", () => {
  test("slug and host availability say yes or no, nothing more", async () => {
    const { rows } = await h.owner.query<{ slug: string }>("select slug from core.organizations where organization_id = $1", [sk.organizationId]);
    const slug = (s: string) => h.ok("/internal/setup/slug-available", { userId: b, slug: s });
    assert.deepEqual(await slug(rows[0]!.slug), { available: false });
    assert.deepEqual(await slug("settings"), { available: false });
    assert.deepEqual(await slug(`free-${h.run}`), { available: true });
    assert.equal((await h.post("/internal/setup/slug-available", { userId: b, slug: "Not A Slug" })).status, 400);
    const host = (x: string) => h.ok("/internal/setup/host-available", { userId: b, host: x });
    assert.deepEqual(await host(sk.host), { available: false });
    assert.deepEqual(await host(`www.${sk.host}`), { available: false });
    assert.deepEqual(await host(`https://${sk.host}/`), { available: false });
    assert.equal((await h.post("/internal/setup/host-available", { userId: b, host: `${sk.host}/path` })).status, 400);
    assert.deepEqual(await host(`free-${h.run}.test`), { available: true });
  });

  test("a direct business's site goes to its hidden client and starts in setup", async () => {
    const { organization, client } = await h.ok("/internal/orgs/create", { userId: a, name: "Direct", slug: `setup-direct-${h.run}`, timezone: "Europe/Madrid" });
    orgs.push(organization.id);
    const site = await h.ok("/internal/setup/sites/create", { userId: a, orgSlug: organization.slug, primaryHost: `https://www.Direct-${h.run}.test/`, hosts: ["blog.direct.test"], timezone: "America/Costa_Rica" });
    answers.push({ name: "site", type: "Site", value: site });
    assert.equal(site.clientId, client.id);
    assert.equal(site.primaryHost, `www.direct-${h.run}.test`);
    assert.deepEqual(site.hosts, [`www.direct-${h.run}.test`, "blog.direct.test", `direct-${h.run}.test`]);
    assert.equal(site.timezone, "America/Costa_Rica");
    assert.equal(site.health, "setup");
    assert.deepEqual(site.onboarding, { done: 1, total: 6 });
    const taken = await h.post("/internal/setup/sites/create", { userId: a, orgSlug: organization.slug, primaryHost: `direct-${h.run}.test`, timezone: "UTC" });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error.code, "host_taken");
    const list = await h.ok("/internal/setup/checklist", { userId: a, siteId: site.id, base: "/x/y" });
    assert.deepEqual(list.counts, { required: { done: 1, total: 4 }, recommended: { done: 0, total: 2 }, optional: { done: 0, total: 3 } });
  });

  test("an agency names the client: a new one, then the same one again", async () => {
    const { organization } = await h.ok("/internal/orgs/create", { userId: a, name: "Agency", slug: `setup-agency-${h.run}`, managesClients: true });
    orgs.push(organization.id);
    const missing = await h.post("/internal/setup/sites/create", { userId: a, orgSlug: organization.slug, primaryHost: `one-${h.run}.test` });
    assert.equal(missing.status, 400);
    const one = await h.ok("/internal/setup/sites/create", { userId: a, orgSlug: organization.slug, primaryHost: `one-${h.run}.test`, clientName: "Bakery & Co." });
    const two = await h.ok("/internal/setup/sites/create", { userId: a, orgSlug: organization.slug, primaryHost: `two-${h.run}.test`, clientName: "bakery & co." });
    assert.equal(one.clientId, two.clientId);
    const { rows } = await h.owner.query<{ slug: string; name: string }>("select slug, name from core.clients where client_id = $1", [one.clientId]);
    assert.deepEqual(rows[0], { slug: "bakery-and-co", name: "Bakery & Co." });
    const scope = await h.ok("/internal/scope", { userId: a });
    const org = scope.organizations.find((o: { id: string }) => o.id === organization.id);
    assert.deepEqual(org.clients.map((c: { sites: unknown[] }) => c.sites.length), [2]);
  });

  test("the brand step saves one brand with its other names, the site's domain, and the competitors", async () => {
    const saved = await h.ok("/internal/setup/brand", {
      userId: a,
      siteId: sk.siteId,
      brands: ["Tallyboard", "Tally Board"],
      competitors: [{ name: "Asana", domain: "asana.com" }],
    });
    assert.deepEqual(saved, { saved: true });
    const { profile } = await h.ok("/internal/sites/profile", { userId: a, siteId: sk.siteId });
    assert.deepEqual(profile.profile.brands.map((x: { name: string; aliases: Array<{ text: string }>; domains: string[] }) => [x.name, x.aliases.map((y) => y.text), x.domains]), [
      ["Tallyboard", ["Tally Board"], [sk.host]],
    ]);
    assert.deepEqual(profile.profile.competitors.map((c: { name: string; domains: string[] }) => [c.name, c.domains]), [["Asana", ["asana.com"]]]);
    const list = await h.ok("/internal/setup/checklist", { userId: a, siteId: sk.siteId, base: base() });
    assert.equal(list.items.find((i: { id: string }) => i.id === "brand").detail, "Answers are matched against Tallyboard, Tally Board");
    const own = await h.post("/internal/setup/brand", { userId: a, siteId: sk.siteId, brands: ["X"], competitors: [{ name: "Me", domain: sk.host }] });
    assert.equal(own.status, 400);
  });
});

describe("verify installation", () => {
  test("@allsight/next: the last test event the library sent", async () => {
    const result = await h.ok("/internal/setup/logs/verify", { userId: a, siteId: sk.siteId, collector: "allsight-next" });
    answers.push({ name: "verify_next", type: "VerifyResult", value: result });
    assert.equal(result.widget, null);
    assert.equal(result.test.arrived, true);
    assert.equal(result.ok, true);
  });

  test("BD widget: a widget that refuses the key is reported, not thrown", async () => {
    const restore = currentTransports();
    setTransports({ ...restore, widget: (async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })) as typeof fetch });
    try {
      const result = await h.ok("/internal/setup/logs/verify", { userId: a, siteId: sk.siteId, collector: "bd-widget" });
      answers.push({ name: "verify_bd", type: "VerifyResult", value: result });
      assert.equal(result.ok, false);
      assert.deepEqual([result.widget.reachable, result.widget.httpStatus], [false, 401]);
      assert.equal(result.test.requested, false);
    } finally {
      setTransports(restore);
    }
  });
});

describe("access", () => {
  test("B reaches none of A's setup through any endpoint", async () => {
    const { rows } = await h.owner.query<{ slug: string }>("select slug from core.organizations where organization_id = $1", [sk.organizationId]);
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["/internal/setup/connections", { siteId: sk.siteId, base: "/x/y" }],
      ["/internal/setup/checklist", { siteId: sk.siteId, base: "/x/y" }],
      ["/internal/setup/cloudflare/check", { siteId: sk.siteId, token: FIXTURE_TOKEN }],
      ["/internal/setup/cloudflare/connect", { siteId: sk.siteId, token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID }],
      ["/internal/setup/sites/create", { orgSlug: rows[0]!.slug, primaryHost: `sneaky-${h.run}.test` }],
      ["/internal/setup/brand", { siteId: sk.siteId, brands: ["Mine now"], competitors: [] }],
      ["/internal/setup/logs", { siteId: sk.siteId }],
      ["/internal/setup/logs/verify", { siteId: sk.siteId, collector: "allsight-next" }],
    ];
    for (const [path, body] of attempts) {
      const reply = await h.post(path, { userId: b, ...body });
      assert.equal(reply.status, 404, `${path}: ${JSON.stringify(reply.body)}`);
    }
  });

  test("a viewer reads but can't connect, add sites, save the brand or verify", async () => {
    const { rows } = await h.owner.query<{ slug: string }>("select slug from core.organizations where organization_id = $1", [sk.organizationId]);
    await h.ok("/internal/setup/connections", { userId: viewer, siteId: sk.siteId, base: "/x/y" });
    await h.ok("/internal/setup/checklist", { userId: viewer, siteId: sk.siteId, base: "/x/y" });
    for (const [path, body] of [
      ["/internal/setup/cloudflare/check", { siteId: sk.siteId, token: FIXTURE_TOKEN }],
      ["/internal/setup/cloudflare/connect", { siteId: sk.siteId, token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID }],
      ["/internal/setup/sites/create", { orgSlug: rows[0]!.slug, primaryHost: `viewer-${h.run}.test` }],
      ["/internal/setup/brand", { siteId: sk.siteId, brands: ["Viewer"], competitors: [] }],
      ["/internal/setup/logs/verify", { siteId: sk.siteId, collector: "allsight-next" }],
    ] as const) {
      assert.equal((await h.post(path, { userId: viewer, ...body })).status, 403, path);
    }
  });

  test("bad input is a 400 naming the field", async () => {
    assert.equal((await h.post("/internal/setup/connections", { userId: a, siteId: sk.siteId, base: "not a path" })).status, 400);
    assert.equal((await h.post("/internal/setup/cloudflare/connect", { userId: a, siteId: sk.siteId, token: FIXTURE_TOKEN, zoneId: "zone" })).status, 400);
    assert.equal((await h.post("/internal/setup/logs/verify", { userId: a, siteId: sk.siteId, collector: "wordpress" })).status, 400);
  });
});

test("every answer type-checks against lib/data/types.ts", () => {
  assert.ok(answers.length >= 8, `${answers.length} answers collected`);
  const { file, diagnostics } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], `JSON that doesn't fit lib/data/types.ts (${file})`);
});
