// Cross-tenant leak suite, against the workspace's own Postgres (npm run
// db:up, npm run db:migrate). Users A and B each own an organization; nothing
// either does through an endpoint or the tenant helper reaches the other's
// rows, and with no tenant setting every tenant table reads as empty.
// Run: npm run test -w server
//
// It makes its own users, organizations and sites (random hosts) and deletes
// them afterwards, as the owner role, which RLS doesn't apply to. One of A's
// organizations runs the whole walking skeleton on fixtures (Cloudflare
// backfill, a prompt run, a decision), so every tenant table holds rows of
// A's for B to fail to see; a test checks that it does.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { evaluateAlerts } from "./alerts/evaluate.ts";
import { handle } from "./app.ts";
import { appDatabase, ownerDatabase, serverDatabase } from "./config.ts";
import { closeDb } from "./db.ts";
import { ensurePage, siteRules } from "./pages.ts";
import { stopJobs } from "./jobs/boss.ts";
import { inTenant } from "./tenant.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { FIXTURE_TOKEN, FIXTURE_ZONE_ID } from "./testing/fixtures.ts";
import { fixtureEnvironment, walkingSkeleton, type Skeleton } from "./testing/harness.ts";
import { ingestSkeleton } from "./testing/ingest.ts";
import { tagSkeleton } from "./testing/tag.ts";
import { readinessSkeleton } from "./testing/readiness.ts";
import { ga4Skeleton, type Ga4Skeleton } from "./testing/ga4.ts";
import { actionsSkeleton } from "./testing/actions.ts";

fixtureEnvironment();

const run = randomUUID().slice(0, 8);
const owner = new pg.Client(ownerDatabase());
let server: Server;
let base = "";

type Reply = { status: number; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function post(path: string, body: Record<string, unknown>): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-token": process.env.SERVER_INTERNAL_TOKEN! },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function ok(path: string, body: Record<string, unknown>) {
  const reply = await post(path, body);
  assert.equal(reply.status, 200, `${path}: ${JSON.stringify(reply.body)}`);
  return reply.body;
}

async function newUser(label: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into auth."user" (name, email) values ($1, $2) returning id`,
    [`Leak test ${label}`, `leak-${label}-${run}@test.invalid`],
  );
  return rows[0]!.id;
}

// What each side made, filled in by before().
const a = { user: "", org: "", client: "", site: "", host: `a-${run}.example.com`, page: "" };
const b = { user: "", org: "", client: "", site: "", host: `b-${run}.example.com` };
let viewer = "";
let listed = "";
let clientUser = "";
const agency = { org: "", one: "", two: "", invitation: "" };
// A's organization that has run the whole skeleton.
let pipe: Skeleton;
let logs: { keyId: string; connectionId: string };
// A's readiness: a watched page and a detected robots.txt change.
let ready: { pageId: string; changeId: string | null };
// A's GA4 (W5-D): a Google account, the property's history, a primary traffic source.
let ga4: Ga4Skeleton | undefined;
// A's Cloudflare actions (W5-G): a block applied with its decision, a request.
let acted: { actionId: string; requestId: string; decisionId: string };
// A's saved Explorer view (W5-F).
let savedViewId = "";

before(async () => {
  await owner.connect();
  server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  a.user = await newUser("a");
  b.user = await newUser("b");
  viewer = await newUser("viewer");
  listed = await newUser("listed");

  for (const [side, label] of [[a, "a"], [b, "b"]] as const) {
    const created = await ok("/internal/orgs/create", { userId: side.user, name: `Org ${label}`, slug: `leak-${label}-${run}` });
    side.org = created.organization.id;
    side.client = created.client.id;
    const { site } = await ok("/internal/sites/create", { userId: side.user, clientId: side.client, primaryHost: side.host });
    side.site = site.id;
  }
  a.page = (await ok("/internal/pages/upsert", { userId: a.user, siteId: a.site, url: `https://${a.host}/secret` })).page.id;

  // An agency (A) with two clients, a viewer on all of them, and a
  // specialist listed on one.
  const created = await ok("/internal/orgs/create", {
    userId: a.user,
    name: "Agency A",
    slug: `leak-agency-${run}`,
    managesClients: true,
  });
  agency.org = created.organization.id;
  agency.one = (await ok("/internal/clients/create", { userId: a.user, organizationId: agency.org, name: "One", slug: "one" })).client.id;
  agency.two = (await ok("/internal/clients/create", { userId: a.user, organizationId: agency.org, name: "Two", slug: "two" })).client.id;
  await ok("/internal/sites/create", { userId: a.user, clientId: agency.two, primaryHost: `two-${run}.example.com` });
  await owner.query(`insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')`, [
    agency.org,
    viewer,
  ]);
  const membership = await owner.query<{ id: string }>(
    `insert into core.org_memberships (organization_id, user_id, role, client_scope)
     values ($1, $2, 'specialist', 'listed') returning org_membership_id as id`,
    [agency.org, listed],
  );
  await owner.query(
    `insert into core.org_membership_clients (client_id, org_membership_id, organization_id) values ($1, $2, $3)`,
    [agency.one, membership.rows[0]!.id, agency.org],
  );

  const harness = {
    owner,
    post,
    ok,
    run,
    newUser,
    close: async () => {},
  };
  pipe = await walkingSkeleton(harness, a.user, `pipe-${run}.example.com`);
  // Server-side logs: a key, collector events, a cPanel archive pull.
  logs = await ingestSkeleton(harness, a.user, { siteId: pipe.siteId, host: pipe.host });
  // AI Readiness: two site fetches (robots.txt versions, a detected change, checks, a page score).
  ready = await readinessSkeleton(harness, a.user, { clientId: pipe.clientId, siteId: pipe.siteId, host: pipe.host });
  // W5-H: the tracking tag (an AI-referred visit, a key event, a test, counts, rollups).
  await tagSkeleton(harness, a.user, { siteId: pipe.siteId, host: pipe.host });
  // Cloudflare actions (W5-G): allow / block on, GPTBot blocked, a request; the zone's rules read, audit rows.
  acted = await actionsSkeleton(harness, a.user, { siteId: pipe.siteId, host: pipe.host });
  // The client's own user, and a dirty window (the rollup job clears them as it goes).
  clientUser = await newUser("client");
  await owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [pipe.clientId, clientUser]);
  await owner.query("insert into ops.dirty_windows (client_id, site_id, source, day) values ($1, $2, 'cloudflare', current_date)", [
    pipe.clientId,
    pipe.siteId,
  ]);
  // Organization and site administration (W5-A): an invitation listing a client, markets, a page group.
  agency.invitation = (
    await ok("/internal/invitations/create", { userId: a.user, organizationId: agency.org, email: `leak-invitee-${run}@test.invalid`, role: "client_viewer", clientIds: [agency.one] })
  ).invitation.id;
  await ok("/internal/site-settings/markets", { userId: a.user, siteId: pipe.siteId, markets: [{ country: "GB", language: "en" }] });
  // A client's own provider key (vault.client_provider_keys).
  await ok("/internal/clients/provider-keys/set", { userId: a.user, clientId: pipe.clientId, provider: "anthropic", key: "sk-ant-leak-test-key-0123456789" });
  await ok("/internal/site-settings/page-groups/save", { userId: a.user, siteId: pipe.siteId, pageGroup: { name: "Agencies", prefixes: ["/agencies"] } });
  // Alerts: the rules once (ops.alert_checks), and an alert of A's that A has read.
  await evaluateAlerts(new Date(), [pipe.siteId]);
  const alert = await owner.query<{ alert_id: string }>(
    `insert into core.alerts (client_id, site_id, rule, severity, title, evidence, provenance, first_seen_at, last_seen_at)
     values ($1, $2, 'att_leak_test', 'warning', 'Leak test', 'Seeded by the leak suite.', 'measured', now(), now()) returning alert_id`,
    [pipe.clientId, pipe.siteId],
  );
  await owner.query("insert into core.alert_reads (client_id, alert_id, user_id) values ($1, $2, $3)", [pipe.clientId, alert.rows[0]!.alert_id, a.user]);
  // W5-D: GA4 on fixtures, through the real endpoints and jobs.
  ga4 = await ga4Skeleton(harness, a.user, { siteId: pipe.siteId });
  // W5-F: a saved Explorer view, shared.
  savedViewId = (await ok("/internal/explorer/views/save", { userId: a.user, siteId: pipe.siteId, view: { name: "Leak test", state: "metrics=crawler_requests", shared: true } })).id;
});

// Whatever failed before, close everything, or the process never exits.
after(async () => {
  try {
    ga4?.restore();
    await deleteOrganizations(owner, [a.org, b.org, agency.org, pipe?.organizationId].filter((id): id is string => Boolean(id)));
    await owner.query(`delete from auth."user" where email like $1`, [`leak-%-${run}@test.invalid`]);
  } finally {
    await owner.end();
    server.close();
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("endpoints", () => {
  test("each user lists only what they can see", async () => {
    const listA = await ok("/internal/orgs/list", { userId: a.user });
    const listB = await ok("/internal/orgs/list", { userId: b.user });
    assert.deepEqual(listB.organizations.map((o: { id: string }) => o.id), [b.org]);
    assert.deepEqual(listB.clients.map((c: { id: string }) => c.id), [b.client]);
    assert.deepEqual(listB.sites.map((s: { id: string }) => s.id), [b.site]);
    assert.ok(listA.organizations.some((o: { id: string }) => o.id === a.org));
    assert.ok(!listA.organizations.some((o: { id: string }) => o.id === b.org));
    assert.ok(!listA.sites.some((s: { id: string }) => s.id === b.site));
    const stranger = await ok("/internal/orgs/list", { userId: randomUUID() });
    assert.deepEqual(stranger, { organizations: [], clients: [], sites: [] });
  });

  test("B can't read A's site, by id or by host", async () => {
    assert.equal((await post("/internal/sites/get", { userId: b.user, siteId: a.site })).status, 404);
    assert.equal((await post("/internal/sites/get", { userId: b.user, host: a.host })).status, 404);
    assert.equal((await post("/internal/sites/get", { userId: b.user, host: `www.${a.host}` })).status, 404);
    const own = await ok("/internal/sites/get", { userId: a.user, host: `www.${a.host}` });
    assert.equal(own.site.id, a.site);
    assert.equal(own.site.primaryHost, a.host);
  });

  test("B can't list or add pages on A's site", async () => {
    assert.equal((await post("/internal/pages/list", { userId: b.user, siteId: a.site })).status, 404);
    const upsert = await post("/internal/pages/upsert", { userId: b.user, siteId: a.site, url: `https://${a.host}/x` });
    assert.equal(upsert.status, 404);
    // and a URL on A's host, sent to B's own site, is not B's page
    const foreign = await post("/internal/pages/upsert", { userId: b.user, siteId: b.site, url: `https://${a.host}/secret` });
    assert.equal(foreign.status, 400);
    assert.equal(foreign.body.error.code, "not_on_site");
    const { pages } = await ok("/internal/pages/list", { userId: a.user, siteId: a.site });
    assert.deepEqual(pages.map((p: { url: string }) => p.url), [`${a.host}/secret`]);
  });

  test("B can't add clients or sites under A", async () => {
    const client = await post("/internal/clients/create", { userId: b.user, organizationId: a.org, name: "X", slug: "x" });
    assert.equal(client.status, 404);
    const site = await post("/internal/sites/create", { userId: b.user, clientId: a.client, primaryHost: `x-${run}.example.com` });
    assert.equal(site.status, 404);
  });

  test("a host belongs to one live site: B can't claim A's", async () => {
    const taken = await post("/internal/sites/create", { userId: b.user, clientId: b.client, primaryHost: `www.${a.host}` });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error.code, "host_taken");
  });

  test("an org viewer sees every client but can't manage or edit", async () => {
    const list = await ok("/internal/orgs/list", { userId: viewer });
    assert.deepEqual(list.organizations.map((o: { id: string; role: string }) => [o.id, o.role]), [[agency.org, "viewer"]]);
    assert.deepEqual(list.clients.map((c: { id: string }) => c.id).sort(), [agency.one, agency.two].sort());
    const site = list.sites[0];
    assert.equal((await ok("/internal/sites/get", { userId: viewer, siteId: site.id })).site.role, "viewer");
    assert.equal((await post("/internal/sites/create", { userId: viewer, clientId: agency.one, primaryHost: `v-${run}.example.com` })).status, 403);
    assert.equal((await post("/internal/clients/create", { userId: viewer, organizationId: agency.org, name: "V", slug: "v" })).status, 403);
    assert.equal((await post("/internal/pages/upsert", { userId: viewer, siteId: site.id, url: "/x" })).status, 403);
    // and nothing outside the agency
    assert.equal((await post("/internal/sites/get", { userId: viewer, siteId: a.site })).status, 404);
  });

  test("B reaches none of A's connections, prompts, runs, decisions or data through any endpoint", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const q = { scope: { siteIds: [pipe.siteId] }, metrics: ["crawler_requests"], breakdown: [], filters: [], range: { from: today, to: today, tz: "site" }, compare: { mode: "none" }, grain: "day" };
    const { connections } = await ok("/internal/connections/list", { userId: a.user, siteId: pipe.siteId });
    const cloudflareId = connections.find((c: { source: string }) => c.source === "cloudflare").id;
    const decision = (await ok("/internal/rows/decision", { userId: a.user, siteId: pipe.siteId, limit: 1 }))[0];
    const { runs } = await ok("/internal/runs/batch", { userId: a.user, siteId: pipe.siteId, runBatchId: pipe.runBatchId });
    const { prompts } = await ok("/internal/prompts/list", { userId: a.user, siteId: pipe.siteId });
    const { pages } = await ok("/internal/pages/list", { userId: a.user, siteId: pipe.siteId, limit: 1 });
    const range = { from: today, to: today };
    const promptInput = { text: "sneaky", groupId: null, tags: [], engineIds: ["openai.luna.search"], market: { country: "GB", language: "en" }, schedule: { cadence: "weekly", samplesPerSlot: 1 } };
    const decisionInput = { title: "x", occurredAt: new Date().toISOString(), category: "other", status: "done", affects: { urls: [], prompts: [], platforms: [] } };
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["/internal/connections/list", { siteId: pipe.siteId }],
      ["/internal/connections/check", { connectionId: cloudflareId }],
      ["/internal/connections/cloudflare/attach-zone", { connectionId: cloudflareId, zoneId: FIXTURE_ZONE_ID }],
      ["/internal/connections/cloudflare/create", { siteId: pipe.siteId, token: "cfut_some_token_long_enough_to_pass" }],
      ["/internal/sites/profile", { siteId: pipe.siteId }],
      ["/internal/sites/profile/save", { siteId: pipe.siteId, brands: [{ name: "Mine now" }] }],
      ["/internal/prompts/list", { siteId: pipe.siteId }],
      ["/internal/prompts/create", { siteId: pipe.siteId, text: "sneaky" }],
      ["/internal/prompts/run-now", { siteId: pipe.siteId }],
      ["/internal/runs/batch", { siteId: pipe.siteId, runBatchId: pipe.runBatchId }],
      ["/internal/decisions/create", { siteId: pipe.siteId, title: "x", category: "other" }],
      ["/internal/decisions/get", { siteId: pipe.siteId, decisionId: decision.id }],
      ["/internal/sites/capabilities", { siteId: pipe.siteId }],
      ["/internal/analytics/query", q],
      ["/internal/analytics/facets", { siteId: pipe.siteId, dim: "platform", from: today, to: today }],
      ["/internal/annotations", { siteId: pipe.siteId, from: today, to: today }],
      ["/internal/rows/decision", { siteId: pipe.siteId, limit: 5 }],
      ["/internal/overview/attention", { siteId: pipe.siteId }],
      ["/internal/overview/changes", { siteId: pipe.siteId, filters: [] }],
      ["/internal/overview/movers", { siteId: pipe.siteId, filters: [] }],
      ["/internal/ingest/keys/create", { siteId: pipe.siteId }],
      ["/internal/ingest/keys/list", { siteId: pipe.siteId }],
      ["/internal/clients/provider-keys/list", { clientId: pipe.clientId }],
      ["/internal/clients/provider-keys/set", { clientId: pipe.clientId, provider: "openai", key: "sk-proj-sneaky-key-0123456789" }],
      ["/internal/clients/provider-keys/remove", { clientId: pipe.clientId, provider: "anthropic" }],
      ["/internal/ingest/keys/revoke", { keyId: logs.keyId }],
      ["/internal/ingest/status", { siteId: pipe.siteId }],
      ["/internal/ingest/verify", { siteId: pipe.siteId, waitMs: 0 }],
      ["/internal/connections/bd-archive/create", { siteId: pipe.siteId, host: "ftp.example.com", user: "x", password: "y" }],
      ["/internal/connections/bd-archive/check", { connectionId: logs.connectionId }],
      // The section screens (api/crawlers, pages, answers, decisions, setup).
      ["/internal/analytics/query", { ...q, metrics: ["crawler_requests"], breakdown: ["crawler"] }],
      ["/internal/crawlers", { siteId: pipe.siteId, range, compare: null, filters: [] }],
      ["/internal/pages/query", { siteId: pipe.siteId, range, compare: null, filters: [], segment: "all", kind: "all", group: "none", sort: { by: "crawler_requests", dir: "desc" }, offset: 0, limit: 50 }],
      ["/internal/pages/profile", { siteId: pipe.siteId, pageId: pages[0].id, range, compare: null, filters: [] }],
      ["/internal/pages/find", { siteId: pipe.siteId, url: "/agencies" }],
      ["/internal/prompts/report", { siteId: pipe.siteId, range, compare: null, platforms: null }],
      ["/internal/runs/get", { siteId: pipe.siteId, runId: runs[0].id }],
      // W5-C: Answers → Citations, Competitors, the prompt detail.
      ["/internal/answers/citations", { siteId: pipe.siteId, range, compare: null, platforms: null }],
      ["/internal/answers/competitors", { siteId: pipe.siteId, range, platforms: null }],
      ["/internal/prompts/detail", { siteId: pipe.siteId, promptId: prompts[0].id, range, compare: null, platforms: null }],
      ["/internal/prompts/add", { siteId: pipe.siteId, prompt: promptInput, runNow: false }],
      ["/internal/prompts/edit", { siteId: pipe.siteId, promptId: prompts[0].id, prompt: promptInput }],
      ["/internal/prompts/status", { siteId: pipe.siteId, promptIds: [prompts[0].id], status: "paused" }],
      ["/internal/prompts/estimate-run", { siteId: pipe.siteId, promptIds: [prompts[0].id] }],
      ["/internal/prompts/estimate-schedule", { siteId: pipe.siteId, prompt: { engineIds: ["openai.luna.search"], schedule: { cadence: "daily", samplesPerSlot: 1 } } }],
      ["/internal/prompts/run", { siteId: pipe.siteId, promptIds: [prompts[0].id] }],
      ["/internal/decisions/list", { siteId: pipe.siteId }],
      ["/internal/decisions/detail", { siteId: pipe.siteId, decisionId: decision.id }],
      ["/internal/decisions/add", { siteId: pipe.siteId, decision: decisionInput }],
      ["/internal/decisions/update", { siteId: pipe.siteId, decisionId: decision.id, decision: decisionInput }],
      ["/internal/decisions/delete", { siteId: pipe.siteId, decisionId: decision.id }],
      ["/internal/decisions/restore", { siteId: pipe.siteId, decisionId: decision.id }],
      ["/internal/detected-changes/get", { siteId: pipe.siteId, id: "ac_x" }],
      ["/internal/detected-changes/review", { siteId: pipe.siteId, id: "ac_x", status: "dismissed" }],
      ["/internal/setup/connections", { siteId: pipe.siteId, base: "/x/y" }],
      ["/internal/setup/checklist", { siteId: pipe.siteId, base: "/x/y" }],
      ["/internal/setup/cloudflare/check", { siteId: pipe.siteId, token: FIXTURE_TOKEN }],
      ["/internal/setup/cloudflare/connect", { siteId: pipe.siteId, token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID }],
      ["/internal/setup/sites/create", { orgSlug: `leak-a-${run}`, primaryHost: `sneaky-${run}.example.com` }],
      ["/internal/setup/brand", { siteId: pipe.siteId, brands: ["Mine now"], competitors: [] }],
      ["/internal/setup/logs", { siteId: pipe.siteId }],
      ["/internal/setup/logs/verify", { siteId: pipe.siteId, collector: "allsight-next" }],
      // Organization and site administration (W5-A).
      ["/internal/org/settings", { organizationId: pipe.organizationId }],
      ["/internal/org/settings/save", { organizationId: pipe.organizationId, name: "Mine now" }],
      ["/internal/members/list", { organizationId: agency.org }],
      ["/internal/members/update", { organizationId: agency.org, memberUserId: viewer, role: "admin" }],
      ["/internal/members/remove", { organizationId: agency.org, memberUserId: viewer }],
      ["/internal/invitations/create", { organizationId: agency.org, email: `sneaky-${run}@test.invalid`, role: "owner" }],
      ["/internal/invitations/revoke", { organizationId: agency.org, invitationId: agency.invitation }],
      ["/internal/clients/list", { organizationId: agency.org }],
      ["/internal/clients/add", { organizationId: agency.org, name: "Sneaky" }],
      ["/internal/clients/rename", { clientId: agency.one, name: "Mine now" }],
      ["/internal/clients/archive", { clientId: agency.two }],
      ["/internal/clients/restore", { clientId: agency.two }],
      ["/internal/clients/access", { organizationId: agency.org, clientId: agency.one, memberUserId: listed, grant: false }],
      ["/internal/sites/move", { siteId: pipe.siteId, clientId: b.client }],
      ["/internal/usage", { organizationId: pipe.organizationId }],
      ["/internal/usage/cap", { clientId: pipe.clientId, capUsd: 100000 }],
      ["/internal/site-settings", { siteId: pipe.siteId }],
      ["/internal/site-settings/general", { siteId: pipe.siteId, timezone: "UTC" }],
      ["/internal/site-settings/hosts/add", { siteId: pipe.siteId, host: `sneaky-${run}.example.com` }],
      ["/internal/site-settings/hosts/archive", { siteId: pipe.siteId, host: `www.${pipe.host}` }],
      ["/internal/site-settings/hosts/primary", { siteId: pipe.siteId, host: `www.${pipe.host}` }],
      ["/internal/site-settings/markets", { siteId: pipe.siteId, markets: [] }],
      ["/internal/site-settings/page-groups/save", { siteId: pipe.siteId, pageGroup: { name: "Sneaky", prefixes: ["/"] } }],
      ["/internal/connections/bd-archive/get", { siteId: pipe.siteId }],
      ["/internal/connections/bd-archive/disconnect", { siteId: pipe.siteId, connectionId: logs.connectionId }],
      ["/internal/portfolio", { organizationId: pipe.organizationId }],
      ["/internal/alerts/list", { organizationId: pipe.organizationId, state: "all" }],
      ["/internal/alerts/read", { organizationId: pipe.organizationId, all: true }],
      // AI Readiness (W5-E).
      ["/internal/readiness/report", { siteId: pipe.siteId }],
      ["/internal/readiness/check-now", { siteId: pipe.siteId }],
      ["/internal/readiness/page", { siteId: pipe.siteId, pageId: ready.pageId }],
      ["/internal/readiness/watch", { siteId: pipe.siteId, pageId: ready.pageId, watched: false }],
      ["/internal/detected-changes/get", { siteId: pipe.siteId, id: ready.changeId }],
      ["/internal/detected-changes/review", { siteId: pipe.siteId, id: ready.changeId, status: "dismissed" }],
      // The tracking tag (W5-H).
      ["/internal/tag/get", { siteId: pipe.siteId }],
      ["/internal/tag/create", { siteId: pipe.siteId }],
      ["/internal/tag/settings", { siteId: pipe.siteId, enabled: false }],
      ["/internal/tag/verify", { siteId: pipe.siteId, code: "LeakTest01" }],
      // Cloudflare actions (W5-G).
      ["/internal/actions/edge", { siteId: pipe.siteId }],
      ["/internal/actions/enable", { siteId: pipe.siteId }],
      ["/internal/actions/disable", { siteId: pipe.siteId }],
      ["/internal/actions/refresh", { siteId: pipe.siteId }],
      ["/internal/actions/preview", { siteId: pipe.siteId, change: { revertsActionId: acted.actionId } }],
      ["/internal/actions/apply", { siteId: pipe.siteId, change: { revertsActionId: acted.actionId }, hash: "0".repeat(32), idempotencyKey: "leak-test-key" }],
      ["/internal/actions/verify", { siteId: pipe.siteId, actionId: acted.actionId }],
      ["/internal/actions/request", { siteId: pipe.siteId, change: { crawlerId: "openai.gptbot", effect: "allow", scope: { kind: "site" } } }],
      ["/internal/actions/dismiss", { siteId: pipe.siteId, actionId: acted.requestId }],
      ["/internal/actions/list", { siteId: pipe.siteId }],
      ["/internal/actions/get", { siteId: pipe.siteId, actionId: acted.actionId }],
      ["/internal/actions/get", { siteId: pipe.siteId, decisionId: acted.decisionId }],
      // The Explorer and saved views (W5-F).
      ["/internal/explorer/query", { siteId: pipe.siteId, metrics: ["crawler_requests", "mention_rate"], breakdown: [], filters: [], range, compare: null, grain: "day" }],
      ["/internal/explorer/values", { siteId: pipe.siteId, dim: "crawler", ...range }],
      ["/internal/explorer/rows", { siteId: pipe.siteId, metric: "crawler_requests", key: {}, filters: [], ...range }],
      ["/internal/explorer/rows", { siteId: pipe.siteId, metric: "mention_rate", key: {}, filters: [], ...range }],
      ["/internal/explorer/views/list", { siteId: pipe.siteId }],
      ["/internal/explorer/views/save", { siteId: pipe.siteId, view: { id: savedViewId, name: "Mine now", state: "", shared: true } }],
      ["/internal/explorer/views/delete", { siteId: pipe.siteId, viewId: savedViewId }],
    ];
    for (const [path, body] of attempts) {
      const reply = await post(path, { userId: b.user, ...body });
      assert.equal(reply.status, 404, `${path}: ${JSON.stringify(reply.body)}`);
    }
    // A decision id of A's, asked for under B's own site, is not found either.
    assert.equal((await post("/internal/decisions/get", { userId: b.user, siteId: b.site, decisionId: decision.id })).status, 404);
    assert.equal((await post("/internal/decisions/detail", { userId: b.user, siteId: b.site, decisionId: decision.id })).status, 404);
    assert.equal((await post("/internal/decisions/delete", { userId: b.user, siteId: b.site, decisionId: decision.id })).status, 404);
    assert.equal((await post("/internal/runs/get", { userId: b.user, siteId: b.site, runId: runs[0].id })).status, 404);
    assert.equal((await post("/internal/pages/profile", { userId: b.user, siteId: b.site, pageId: pages[0].id, range, compare: null, filters: [] })).status, 404);
    // A's watched page and detected change, asked for under B's own site.
    assert.equal((await post("/internal/readiness/page", { userId: b.user, siteId: b.site, pageId: ready.pageId })).status, 404);
    assert.equal((await post("/internal/detected-changes/get", { userId: b.user, siteId: b.site, id: ready.changeId })).status, 404);
    assert.deepEqual((await ok("/internal/readiness/report", { userId: b.user, siteId: b.site })).checks, []);
    // A's saved view, asked for under B's own site.
    assert.equal((await post("/internal/explorer/views/delete", { userId: b.user, siteId: b.site, viewId: savedViewId })).status, 404);
    assert.equal((await post("/internal/explorer/views/save", { userId: b.user, siteId: b.site, view: { id: savedViewId, name: "x", state: "", shared: true } })).status, 404);
    const scope = await ok("/internal/scope", { userId: b.user });
    assert.deepEqual(scope.organizations.map((o: { id: string }) => o.id), [b.org]);
  });

  test("a client's own user reads its data but can't change it or see the credentials", async () => {
    const scope = await ok("/internal/scope", { userId: clientUser });
    assert.deepEqual(scope.organizations.map((o: { id: string; role: string }) => [o.id, o.role]), [[pipe.organizationId, "client_viewer"]]);
    assert.deepEqual(scope.organizations[0].clients[0].sites.map((s: { id: string }) => s.id), [pipe.siteId]);
    const { connections } = await ok("/internal/connections/list", { userId: clientUser, siteId: pipe.siteId });
    const cloudflare = connections.find((c: { source: string }) => c.source === "cloudflare");
    assert.equal(cloudflare.tokenLast4, null);
    const { keys } = await ok("/internal/ingest/keys/list", { userId: clientUser, siteId: pipe.siteId });
    assert.ok(keys.length && keys.every((k: { prefix: string | null; last4: string | null }) => k.prefix === null && k.last4 === null));
    for (const [path, body] of [
      ["/internal/prompts/create", { siteId: pipe.siteId, text: "x" }],
      ["/internal/decisions/create", { siteId: pipe.siteId, title: "x", category: "other" }],
      ["/internal/prompts/add", { siteId: pipe.siteId, prompt: { text: "x", groupId: null, tags: [], engineIds: ["openai.luna.search"], market: { country: "US", language: "en" }, schedule: { cadence: "daily", samplesPerSlot: 1 } }, runNow: false }],
      ["/internal/prompts/run", { siteId: pipe.siteId, promptIds: [(await ok("/internal/prompts/list", { userId: a.user, siteId: pipe.siteId })).prompts[0].id] }],
      ["/internal/decisions/add", { siteId: pipe.siteId, decision: { title: "x", occurredAt: new Date().toISOString(), category: "other", status: "done", affects: { urls: [], prompts: [], platforms: [] } } }],
      ["/internal/setup/cloudflare/connect", { siteId: pipe.siteId, token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID }],
      ["/internal/setup/brand", { siteId: pipe.siteId, brands: ["Mine now"], competitors: [] }],
      ["/internal/connections/check", { connectionId: cloudflare.id }],
      ["/internal/ingest/keys/create", { siteId: pipe.siteId }],
      ["/internal/ingest/keys/revoke", { keyId: logs.keyId }],
      ["/internal/ingest/verify", { siteId: pipe.siteId, waitMs: 0 }],
      ["/internal/connections/bd-archive/check", { connectionId: logs.connectionId }],
    ] as const) {
      assert.equal((await post(path, { userId: clientUser, ...body })).status, 403, path);
    }
  });

  test("a listed specialist sees only the listed client", async () => {
    const list = await ok("/internal/orgs/list", { userId: listed });
    assert.deepEqual(list.clients.map((c: { id: string; role: string }) => [c.id, c.role]), [[agency.one, "specialist"]]);
    assert.deepEqual(list.sites, []); // the agency's only site is on client two
    const two = (await ok("/internal/orgs/list", { userId: viewer })).sites[0];
    assert.equal((await post("/internal/sites/get", { userId: listed, siteId: two.id })).status, 404);
    assert.equal((await post("/internal/pages/list", { userId: listed, siteId: two.id })).status, 404);
  });
});

describe("traffic and GA4 (W5-D)", () => {
  test("B reaches none of A's traffic, GA4 connection or Google account", async () => {
    const range = { from: "2026-09-01", to: "2026-10-31" };
    for (const [path, body] of [
      ["/internal/traffic", { siteId: pipe.siteId, range, compare: null, filters: [] }],
      ["/internal/traffic/primary", { siteId: pipe.siteId, source: null }],
      ["/internal/ga4/setup", { siteId: pipe.siteId, base: "" }],
      ["/internal/ga4/oauth/start", { siteId: pipe.siteId }],
      ["/internal/ga4/properties", { siteId: pipe.siteId, grantId: ga4!.grantId }],
      ["/internal/ga4/connect", { siteId: pipe.siteId, grantId: ga4!.grantId, propertyId: "properties/312345678" }],
      ["/internal/ga4/sync-now", { siteId: pipe.siteId }],
      ["/internal/ga4/disconnect", { siteId: pipe.siteId }],
    ] as const) {
      assert.equal((await post(path, { userId: b.user, ...body })).status, 404, path);
    }
    // A's Google account can't be used for B's own site.
    assert.equal((await post("/internal/ga4/properties", { userId: b.user, siteId: b.site, grantId: ga4!.grantId })).status, 404);
    const b4 = await ok("/internal/ga4/setup", { userId: b.user, siteId: b.site, base: "" });
    assert.deepEqual(b4.accounts, []);
    assert.equal(b4.property, null);
  });
});

describe("pages", () => {
  test("a page is created the first time its URL is seen, then found again", async () => {
    const first = await ok("/internal/pages/upsert", {
      userId: a.user,
      siteId: a.site,
      url: `http://www.${a.host}/Blog/?utm_source=chatgpt.com`,
    });
    assert.equal(first.created, true);
    assert.equal(first.page.url, `${a.host}/Blog`);
    assert.equal(first.page.firstSeenSource, "user");
    assert.equal(first.variant, `http://www.${a.host}/Blog/?utm_source`);
    const again = await ok("/internal/pages/upsert", { userId: a.user, siteId: a.site, url: "/Blog", source: "decision" });
    assert.equal(again.created, false);
    assert.equal(again.page.id, first.page.id);
    assert.equal(again.page.firstSeenSource, "user");
    const variants = await owner.query(`select raw_url from core.page_variants where page_id = $1`, [first.page.id]);
    assert.deepEqual(variants.rows.map((r) => r.raw_url).sort(), [`http://www.${a.host}/Blog/?utm_source`, `https://${a.host}/Blog`]);
  });

  test("an earlier sighting from a backfill moves first seen back", async () => {
    const backfilled = new Date("2026-01-02T03:04:05Z");
    const result = await inTenant({ organizationIds: [], clientIds: [a.client] }, async (tx) => {
      const site = (await siteRules(tx, a.site))!;
      return ensurePage(tx, site, `https://${a.host}/secret`, "cloudflare", backfilled);
    });
    assert.equal(result.created, false);
    assert.equal(result.page.id, a.page);
    assert.equal(result.page.firstSeenSource, "cloudflare");
    assert.equal(result.page.firstSeenAt.toISOString(), backfilled.toISOString());
  });

  test("pages list pages through with next, and filters by path prefix", async () => {
    const one = await ok("/internal/pages/list", { userId: a.user, siteId: a.site, limit: 1 });
    assert.equal(one.pages.length, 1);
    assert.ok(one.next);
    const rest = await ok("/internal/pages/list", { userId: a.user, siteId: a.site, after: one.next });
    assert.ok(rest.pages.every((p: { id: string }) => BigInt(p.id) > BigInt(one.next)));
    const blog = await ok("/internal/pages/list", { userId: a.user, siteId: a.site, pathPrefix: "/Blog" });
    assert.deepEqual(blog.pages.map((p: { path: string }) => p.path), ["/Blog"]);
  });
});

describe("row-level security", () => {
  // Tenant data lives in these schemas; partitions are reached through their parents.
  const TENANT_SCHEMAS = ["core", "raw", "facts", "rollup", "ops", "vault"];
  const serverRole = process.env.DB_SERVER_USER || process.env.DB_APP_USER!;

  type TableInfo = { table: string; schema: string; name: string; hasClient: boolean; canUpdate: boolean; canDelete: boolean };
  const tenantTables = async () =>
    (
      await owner.query<TableInfo>(
        `select format('%I.%I', n.nspname, c.relname) as table, n.nspname as schema, c.relname as name,
                exists (select 1 from pg_attribute a
                         where a.attrelid = c.oid and a.attname = 'client_id' and not a.attisdropped) as "hasClient",
                has_table_privilege($1, c.oid, 'UPDATE') as "canUpdate",
                has_table_privilege($1, c.oid, 'DELETE') as "canDelete"
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = any($2) and c.relkind in ('r', 'p') and not c.relispartition
            and (n.nspname = 'core'
                 or exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'client_id' and not a.attisdropped))
          order by 1`,
        [serverRole, TENANT_SCHEMAS],
      )
    ).rows;

  test("A's rows are in every tenant table, so what B can't see is real", async () => {
    const clients = [a.client, agency.one, agency.two, pipe.clientId];
    const empty: string[] = [];
    for (const t of await tenantTables()) {
      const column = t.hasClient ? "client_id" : "organization_id";
      const ids = t.hasClient ? clients : [a.org, agency.org, pipe.organizationId];
      const { rows } = await owner.query(`select count(*)::int as n from ${t.table} where ${column} = any($1)`, [ids]);
      if (!rows[0].n) empty.push(t.table);
    }
    assert.deepEqual(empty, [], "seed these in before()");
  });

  test("every table with a client_id, in any schema, has RLS enabled and forced, with a policy", async () => {
    const { rows } = await owner.query<{ table: string; enabled: boolean; forced: boolean; policies: number }>(
      `select c.oid::regclass::text as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p')
          and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'client_id' and not a.attisdropped)`,
    );
    assert.ok(rows.length >= 30);
    for (const row of rows) {
      assert.ok(row.enabled && row.forced && row.policies > 0, `${row.table}: RLS enabled ${row.enabled}, forced ${row.forced}, ${row.policies} policies`);
    }
  });

  test("every table in a tenant schema is keyed to a tenant (client_id) or an organization, and forces RLS", async () => {
    const { rows } = await owner.query<{ table: string; schema: string; name: string; forced: boolean; client: boolean }>(
      `select format('%I.%I', n.nspname, c.relname) as table, n.nspname as schema, c.relname as name,
              c.relforcerowsecurity as forced,
              exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'client_id' and not a.attisdropped) as client
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1) and c.relkind in ('r', 'p')`,
      [TENANT_SCHEMAS],
    );
    // Not tenant data: which tables ops.ensure_partitions() maintains.
    const global = ["ops.partitioned_tables"];
    const organizationLevel = ["core.organizations", "core.org_memberships", "core.invitations"];
    for (const row of rows) {
      if (global.includes(row.table)) continue;
      assert.ok(row.client || organizationLevel.includes(row.table), `${row.table} has no client_id`);
      assert.ok(row.forced, `${row.table} doesn't force RLS`);
    }
  });

  test("partitions are reachable only through their parent table", async () => {
    const { rows } = await owner.query<{ table: string; direct: boolean }>(
      `select c.oid::regclass::text as table, has_table_privilege('app_rw', c.oid, 'SELECT') as direct
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relispartition and c.relkind = 'r' and n.nspname = any($1)`,
      [TENANT_SCHEMAS],
    );
    assert.ok(rows.length >= 8);
    for (const row of rows) assert.equal(row.direct, false, `app_rw can read ${row.table} directly`);
    const app = new pg.Client(appDatabase());
    await app.connect();
    try {
      await assert.rejects(app.query("select count(*) from core.runs_default"), (err: { code?: string }) => err.code === "42501");
    } finally {
      await app.end();
    }
  });

  test("raw rows, prompt versions, analysis profiles and the audit log can't be changed or deleted", async () => {
    const appendOnly = (await tenantTables()).filter(
      (t) => t.schema === "raw" || t.table === "core.prompt_versions" || t.table === "core.analysis_profiles" || t.table === "ops.audit_log",
    );
    assert.ok(appendOnly.some((t) => t.table === "ops.audit_log"));
    assert.ok(appendOnly.length >= 4);
    for (const t of appendOnly) assert.ok(!t.canUpdate && !t.canDelete, `${t.table}: update ${t.canUpdate}, delete ${t.canDelete}`);
  });

  test("the web app's role can't reach the credentials vault; the server's can", async () => {
    const appUser = process.env.DB_APP_USER!;
    const { rows } = await owner.query<{ app: boolean; server: boolean }>(
      "select has_schema_privilege($1, 'vault', 'USAGE') as app, has_schema_privilege($2, 'vault', 'USAGE') as server",
      [appUser, serverRole],
    );
    assert.equal(rows[0]!.app, false);
    if (process.env.DB_SERVER_USER) assert.equal(rows[0]!.server, true);
    const app = new pg.Client(appDatabase());
    await app.connect();
    try {
      await assert.rejects(app.query("select count(*) from vault.connection_secrets"), (err: { code?: string }) => err.code === "42501");
    } finally {
      await app.end();
    }
  });

  test("with no tenant setting, every tenant table reads as empty, even right after a tenant transaction", async () => {
    // The server's role: the app role's rows plus the vault, so every table is readable.
    const app = new pg.Client(serverDatabase());
    await app.connect();
    try {
      const tables = (await tenantTables()).map((t) => t.table);
      for (const table of tables) {
        const { rows } = await app.query(`select count(*)::int as n from ${table}`);
        assert.equal(rows[0].n, 0, `${table} without a setting`);
      }
      // A transaction-local setting reads as '' afterwards on the same connection.
      await app.query("begin");
      await app.query("select set_config('app.client_ids', $1::uuid[]::text, true)", [[a.client]]);
      assert.ok((await app.query("select count(*)::int as n from core.sites")).rows[0].n > 0);
      await app.query("commit");
      assert.equal((await app.query("select current_setting('app.client_ids', true) as s")).rows[0].s, "");
      for (const table of tables) {
        const { rows } = await app.query(`select count(*)::int as n from ${table}`);
        assert.equal(rows[0].n, 0, `${table} after a tenant transaction`);
      }
      // and an empty scope is empty too
      await app.query("begin");
      await app.query("select set_config('app.client_ids', '{}', true), set_config('app.organization_ids', '{}', true)");
      for (const table of tables) {
        const { rows } = await app.query(`select count(*)::int as n from ${table}`);
        assert.equal(rows[0].n, 0, `${table} with an empty scope`);
      }
      await app.query("commit");
    } finally {
      await app.end();
    }
  });

  test("in B's scope, A's rows can't be read, changed, deleted or added to", async () => {
    const scope = { organizationIds: [b.org], clientIds: [b.client] };
    const tables = await tenantTables();
    await inTenant(scope, async (tx) => {
      for (const { table, hasClient, canUpdate, canDelete } of tables) {
        const column = hasClient ? "client_id" : "organization_id";
        const targets = hasClient ? [a.client, pipe.clientId] : [a.org, pipe.organizationId];
        const read = await tx.query(`select count(*)::int as n from ${table} where ${column} = any($1)`, [targets]);
        assert.equal(read.rows[0].n, 0, `read ${table}`);
        // And nothing at all of anyone else's.
        const any = await tx.query(`select count(*)::int as n from ${table} where ${column} <> all($1)`, [hasClient ? [b.client] : [b.org]]);
        assert.equal(any.rows[0].n, 0, `read ${table} beyond B`);
        if (canUpdate) {
          const changed = await tx.query(`update ${table} set ${column} = ${column} where ${column} = any($1)`, [targets]);
          assert.equal(changed.rowCount, 0, `update ${table}`);
        }
        if (canDelete) {
          const deleted = await tx.query(`delete from ${table} where ${column} = any($1)`, [targets]);
          assert.equal(deleted.rowCount, 0, `delete ${table}`);
        }
      }
    });
    // Writing a row that belongs to A fails the policy's check.
    const attempts: [string, unknown[]][] = [
      ["insert into core.sites (client_id, name, timezone) values ($1, 'x', 'UTC')", [a.client]],
      ["insert into core.clients (organization_id, slug, name) values ($1, 'sneaky', 'x')", [a.org]],
      ["insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [a.org, b.user]],
      ["insert into core.client_memberships (client_id, user_id) values ($1, $2)", [a.client, b.user]],
      [
        `insert into core.pages (client_id, site_id, url_key, url_hash, host, path, kind, first_seen_source, norm_version)
         values ($1, $2, 'k', '\\x00112233445566778899aabbccddeeff', $3, '/k', 'document', 'user', 'url_norm@1')`,
        [a.client, a.site, a.host],
      ],
      ["insert into core.prompts (client_id, site_id) values ($1, $2)", [a.client, a.site]],
      [
        `insert into core.decisions (client_id, site_id, occurred_at, title, category_id, responsible_user_id, created_by)
         values ($1, $2, now(), 'x', 'other', $3, $3)`,
        [a.client, a.site, b.user],
      ],
      [
        `insert into core.connections (client_id, site_id, source, status, credential_kind)
         values ($1, $2, 'cloudflare', 'connecting', 'api_token')`,
        [a.client, a.site],
      ],
      ["insert into ops.dirty_windows (client_id, site_id, source, day) values ($1, $2, 'cloudflare', current_date)", [a.client, a.site]],
      ["insert into core.client_budgets (client_id, month, cap_usd) values ($1, date_trunc('month', now()), 1000)", [a.client]],
      [
        `insert into core.invitations (organization_id, email, role, role_scope, token_hash, expires_at)
         values ($1, 'x@example.com', 'owner', 'organization', sha256('x'), now() + interval '1 day')`,
        [a.org],
      ],
      ["insert into core.site_markets (client_id, site_id, country, language, position) values ($1, $2, 'GB', 'en', 9)", [a.client, a.site]],
      ["insert into core.page_groups (client_id, site_id, name) values ($1, $2, 'x')", [a.client, a.site]],
    ];
    for (const [sql, params] of attempts) {
      await assert.rejects(
        inTenant(scope, (tx) => tx.query(sql, params)),
        (err: { code?: string }) => err.code === "42501",
        sql,
      );
    }
    // Moving B's own site to A's client fails the same check.
    await assert.rejects(
      inTenant(scope, (tx) => tx.query("update core.sites set client_id = $1 where site_id = $2", [a.client, b.site])),
      (err: { code?: string }) => err.code === "42501",
    );
  });

  test("a failed tenant transaction rolls back and leaves the pool clean", async () => {
    await assert.rejects(
      inTenant({ organizationIds: [], clientIds: [a.client] }, async (tx) => {
        await tx.query("update core.sites set name = 'changed' where site_id = $1", [a.site]);
        throw new Error("boom");
      }),
      /boom/,
    );
    const { rows } = await owner.query("select name from core.sites where site_id = $1", [a.site]);
    assert.equal(rows[0].name, a.host);
  });
});
