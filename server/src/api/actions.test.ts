// Cloudflare actions end to end (D15, W5-G), against the workspace's own
// Postgres and an in-memory zone built from recorded Rulesets API answers
// (testing/cloudflare-rules.ts): turning allow / block on (and the write
// permission it needs), each crawler's state at the edge, preview (nothing
// written), apply (the rule in the zone, the action, its decision, the audit
// row, the verify job), idempotent retries, verify (read back, then the
// crawler's 403 in Cloudflare's data), undo, failures (Cloudflare refusing,
// a write failing half way, the rules edited in Cloudflare), reconcile, and
// requests from a client's own user. B reaches none of it. Every answer
// type-checks against lib/data/types.ts. Run: npm run test -w server

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { reconcileStuck, verifyAction } from "../actions/flow.ts";
import { ruleRefs } from "../cloudflare/crawler-rules.ts";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { connectCloudflare, pointAtFakeZone } from "../testing/actions.ts";
import type { FakeRules } from "../testing/cloudflare-rules.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { fixtureEnvironment, runJobs, startHarness, type Harness } from "../testing/harness.ts";
import { newSite } from "../testing/ingest.ts";

fixtureEnvironment();

let h: Harness;
const a = { user: "", org: "", client: "", site: "", host: "", connection: "" };
const b = { user: "", org: "", site: "" };
let viewer = "";
let zone: FakeRules;
let restore: () => void = () => {};
const answers: Answer[] = [];
const typed = <T>(name: string, type: string, value: T): T => {
  answers.push({ name, type, value });
  return value;
};

const GPT_SITE = { crawlerId: "openai.gptbot", effect: "block", scope: { kind: "site" } };
const key = () => `test-${randomBytes(6).toString("hex")}`;

before(async () => {
  h = await startHarness();
  a.user = await h.newUser("act-a");
  b.user = await h.newUser("act-b");
  viewer = await h.newUser("act-viewer");
  const as = await newSite(h, a.user, `act-a-${h.run}.example.com`);
  Object.assign(a, { org: as.organizationId, client: as.clientId, site: as.siteId, host: as.host });
  const bs = await newSite(h, b.user, `act-b-${h.run}.example.com`);
  Object.assign(b, { org: bs.organizationId, site: bs.siteId });
  await h.owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [a.client, viewer]);
  ({ zone, restore } = pointAtFakeZone(a.host));
  a.connection = await connectCloudflare(h, a.user, a.site);
  // The backfill: Cloudflare's rows for the site, so verify has data to look in.
  await runJobs();
});

after(async () => {
  try {
    restore();
    await deleteOrganizations(h.owner, [a.org, b.org].filter(Boolean));
  } finally {
    await h.close();
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const edge = (userId = a.user, extra: Record<string, unknown> = {}) => h.ok("/internal/actions/edge", { userId, siteId: a.site, ...extra });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const crawler = (e: { crawlers: any[] }, id: string) => e.crawlers.find((c) => c.crawlerId === id);
const preview = (change: Record<string, unknown>, userId = a.user) => h.ok("/internal/actions/preview", { userId, siteId: a.site, change });
async function apply(change: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const p = await preview(change);
  assert.equal(p.ok, true, JSON.stringify(p));
  return h.ok("/internal/actions/apply", { userId: a.user, siteId: a.site, change, hash: p.hash, idempotencyKey: key(), ...extra });
}
const ours = () => zone.zone()!.rules.filter((r) => r.ref?.startsWith("allsight_"));
const audits = async (event: string) =>
  (await h.owner.query<{ outcome: string }>("select outcome from ops.audit_log where client_id = $1 and event = $2 order by at", [a.client, event])).rows.map((r) => r.outcome);

describe("before allow / block is on", () => {
  test("a site without Cloudflare: not connected, no crawler states", async () => {
    const e = typed("notConnected", "SiteEdge", await h.ok("/internal/actions/edge", { userId: b.user, siteId: b.site }));
    assert.equal(e.status, "not_connected");
    assert.deepEqual(e.crawlers, []);
    assert.equal((await h.post("/internal/actions/preview", { userId: b.user, siteId: b.site, change: GPT_SITE })).status, 409);
  });

  test("read only until an admin turns it on; the zone's rules are unknown until read, then ClaudeBot is blocked by AI Crawl Control", async () => {
    let e = await edge();
    assert.equal(e.status, "read_only");
    assert.equal(e.can, "apply");
    assert.equal(crawler(e, "anthropic.claudebot").access.state, "unknown");
    e = typed("readOnly", "SiteEdge", await h.ok("/internal/actions/refresh", { userId: a.user, siteId: a.site }));
    assert.equal(e.status, "read_only");
    assert.equal(e.canRead, true);
    assert.deepEqual(e.quota, { used: 2, limit: 5 });
    assert.equal(crawler(e, "anthropic.claudebot").access.state, "blocked");
    assert.equal(crawler(e, "anthropic.claudebot").access.by.kind, "ai_crawl_control");
    assert.equal(crawler(e, "openai.gptbot").access.state, "allowed");
    assert.equal(crawler(e, "google.google-extended").access.actionable, false);
    const p = await preview(GPT_SITE);
    assert.equal(p.ok, false);
    assert.equal(p.code, "not_ready");
  });

  test("a client's own user reads, can't turn it on or preview, and can ask", async () => {
    const e = await edge(viewer);
    assert.equal(e.can, "request");
    assert.equal(e.tokenLast4, null);
    assert.equal((await h.post("/internal/actions/enable", { userId: viewer, siteId: a.site })).status, 403);
    assert.equal((await h.post("/internal/actions/preview", { userId: viewer, siteId: a.site, change: GPT_SITE })).status, 403);
    const asked = typed("requested", "IntegrationAction", await h.ok("/internal/actions/request", { userId: viewer, siteId: a.site, change: GPT_SITE, note: "Please stop GPTBot" }));
    assert.equal(asked.status, "requested");
    assert.equal(asked.title, `Block GPTBot on ${a.host}`);
    assert.equal(asked.canUndo, false);
    const again = await h.ok("/internal/actions/request", { userId: viewer, siteId: a.site, change: GPT_SITE });
    assert.equal(again.id, asked.id, "the same open request");
    assert.equal((await edge()).pendingRequests, 1);
    assert.deepEqual(await audits("cloudflare.action.request"), ["ok"]);
  });

  test("turning it on with a token that can't write rules says which permission to add", async () => {
    restore();
    ({ zone, restore } = pointAtFakeZone(a.host, { wafEdit: false }));
    const e = typed("missing", "SiteEdge", await h.ok("/internal/actions/enable", { userId: a.user, siteId: a.site }));
    assert.equal(e.status, "missing_permission");
    assert.equal(e.permission.wafEdit, "missing");
    assert.equal(e.permission.needed, "Zone → Zone WAF → Edit");
    assert.equal((await preview(GPT_SITE)).code, "not_ready");
    restore();
    const calls: string[] = [];
    ({ zone, restore } = pointAtFakeZone(a.host, { calls }));
    const ready = await h.ok("/internal/actions/enable", { userId: a.user, siteId: a.site });
    assert.equal(ready.status, "ready");
    assert.equal(ready.permission.wafEdit, "granted");
    assert.ok(ready.enabled);
    assert.ok(calls.some((c) => c.startsWith("POST ") && c.includes("dry_run=true")), "checked with a dry run");
    assert.ok(!calls.some((c) => /^(PUT|PATCH|DELETE) /.test(c) || (c.startsWith("POST ") && !c.includes("dry_run"))), "and nothing written");
    assert.deepEqual(await audits("cloudflare.actions.enable"), ["ok", "ok"]);
  });
});

describe("applying", () => {
  let first: { id: string; decisionId: string };

  test("preview shows the change and writes nothing", async () => {
    const before = JSON.stringify(zone.zone());
    const p = typed("preview", "ActionPreview", await preview(GPT_SITE));
    assert.equal(p.ok, true);
    assert.equal(p.title, `Block GPTBot on ${a.host}`);
    assert.deepEqual(p.before, { allow: [], block: [] });
    assert.match(p.after.block.join("\n"), /http\.user_agent contains "GPTBot"/);
    assert.match(p.consequences[0], /403 Forbidden/);
    assert.deepEqual(p.quota, { used: 2, after: 3, limit: 5 });
    assert.equal(JSON.stringify(zone.zone()), before);
  });

  test("a stale preview is refused", async () => {
    const reply = await h.post("/internal/actions/apply", { userId: a.user, siteId: a.site, change: GPT_SITE, hash: "0".repeat(32), idempotencyKey: key() });
    assert.equal(reply.status, 409);
    assert.equal(reply.body.error.code, "changed_since_preview");
  });

  test("apply: AllSight's rule first in the zone, the action applied, its decision, the audit row, a verify job", async () => {
    const p = await preview(GPT_SITE);
    const idem = key();
    const action = typed("applied", "IntegrationAction", await h.ok("/internal/actions/apply", { userId: a.user, siteId: a.site, change: GPT_SITE, hash: p.hash, idempotencyKey: idem, note: "Testing" }));
    first = action;
    assert.equal(action.status, "applied");
    assert.equal(action.verification.config, "confirmed");
    assert.equal(action.ruleIds.length, 1);
    assert.equal(action.canUndo, true);
    const rules = zone.zone()!.rules;
    assert.equal(rules[0]!.ref, ruleRefs(a.site).block);
    assert.equal(rules[0]!.id, action.ruleIds[0]);
    assert.equal(rules.length, 3);

    const detail = await h.ok("/internal/decisions/detail", { userId: a.user, siteId: a.site, decisionId: action.decisionId });
    assert.equal(detail.decision.source, "integration_action");
    assert.equal(detail.decision.category, "edge_permissions");
    assert.equal(detail.decision.title, `Blocked GPTBot on ${a.host}`);
    assert.deepEqual(detail.decision.affects.platforms, ["openai"]);
    assert.equal(detail.decision.notes, "Testing");
    assert.deepEqual(await audits("cloudflare.action.apply"), ["ok"]);
    const jobs = await h.owner.query("select 1 from pgboss.job where name like '%actions.verify' and data ->> 'actionId' = $1", [action.id]);
    assert.equal(jobs.rowCount, 1);

    // The same key again: the same action, nothing written.
    const writes = zone.zone()!.version;
    const again = await h.ok("/internal/actions/apply", { userId: a.user, siteId: a.site, change: GPT_SITE, hash: p.hash, idempotencyKey: idem });
    assert.equal(again.id, action.id);
    assert.equal(zone.zone()!.version, writes);
  });

  test("the edge now says AllSight blocks GPTBot; blocking it again is no change", async () => {
    const e = await edge();
    assert.equal(crawler(e, "openai.gptbot").access.state, "blocked");
    assert.equal(crawler(e, "openai.gptbot").access.by.kind, "allsight");
    const p = await preview(GPT_SITE);
    assert.equal(p.ok, false);
    assert.equal(p.code, "no_change");
  });

  test("allowing a folder carves it out of the block; the site view is partial and a page in it is allowed", async () => {
    const action = await apply({ crawlerId: "openai.gptbot", effect: "allow", scope: { kind: "folder", path: "/blog" } });
    assert.equal(action.scope.path, "/blog/");
    assert.equal(ours().length, 2);
    assert.equal(zone.zone()!.rules[0]!.ref, ruleRefs(a.site).allow);
    const e = await edge();
    assert.equal(crawler(e, "openai.gptbot").access.state, "partial");
    assert.deepEqual(crawler(e, "openai.gptbot").access.exceptions, [{ scope: { kind: "folder", path: "/blog/" }, effect: "allow" }]);
    const onPage = typed("onPage", "SiteEdge", await edge(a.user, { path: "/blog/post" }));
    assert.equal(crawler(onPage, "openai.gptbot").access.state, "allowed");
  });

  test("allowing ClaudeBot, which Cloudflare's AI Crawl Control blocks, adds a verified-bot allow and says so", async () => {
    const p = await preview({ crawlerId: "anthropic.claudebot", effect: "allow", scope: { kind: "site" } });
    assert.equal(p.ok, true);
    assert.match(p.conflicts.join(" "), /AI Crawl Control/);
    await apply({ crawlerId: "anthropic.claudebot", effect: "allow", scope: { kind: "site" } });
    assert.equal(crawler(await edge(), "anthropic.claudebot").access.state, "allowed");
    // The request a viewer made is still open: an admin applies it from the request.
    const list = typed("list", "ActionList", await h.ok("/internal/actions/list", { userId: a.user, siteId: a.site }));
    assert.equal(list.actions.length, 3);
    assert.equal(list.requests.length, 1);
  });

  test("nothing to allow when nothing blocks it", async () => {
    const p = await preview({ crawlerId: "perplexity.perplexitybot", effect: "allow", scope: { kind: "site" } });
    assert.equal(p.ok, false);
    assert.equal(p.code, "no_change");
  });

  test("verify: read back, then the crawler's first 403 in Cloudflare's data", async () => {
    let action = typed("verified0", "IntegrationAction", await h.ok("/internal/actions/verify", { userId: a.user, siteId: a.site, actionId: first.id }));
    assert.equal(action.status, "applied");
    assert.equal(action.verification.config, "confirmed");
    assert.equal(action.verification.evidence, null);
    // A later Cloudflare pull: GPTBot got 403 on /pricing an hour after the change.
    const { rows } = await h.owner.query<{ pull_id: string; page_id: string }>(
      `select (select pull_id from raw.connector_pulls where client_id = $1 and connection_id = $2 limit 1) as pull_id,
              (select page_id from core.pages where client_id = $1 and site_id = $3 limit 1) as page_id`,
      [a.client, a.connection, a.site],
    );
    await h.owner.query(
      `insert into facts.cloudflare_rows (client_id, site_id, connection_id, hour, row_key, page_id, host, path, user_agent, status, crawler_id, requests, pull_id, deriver_version)
       values ($1, $2, $3, date_trunc('hour', now()) + interval '2 hours', $4, $5, $6, '/pricing', 'Mozilla/5.0 (compatible; GPTBot/1.3)', 403, 'openai.gptbot', 3, $7, 'test')`,
      [a.client, a.site, a.connection, randomBytes(16), rows[0]!.page_id, a.host, rows[0]!.pull_id],
    );
    action = typed("verified", "IntegrationAction", await h.ok("/internal/actions/verify", { userId: a.user, siteId: a.site, actionId: first.id }));
    assert.equal(action.status, "verified");
    assert.match(action.verification.evidence, /GPTBot got 403 on \/pricing/);
    assert.ok(action.verification.verifiedAt);
  });

  test("the verify job looks again later until 72 hours have passed, then leaves a note", async () => {
    const action = await apply({ crawlerId: "openai.oai-searchbot", effect: "block", scope: { kind: "page", path: "/private" } });
    await h.owner.query("delete from pgboss.job where name like '%actions.verify' and data ->> 'actionId' = $1", [action.id]);
    await verifyAction(a.client, action.id);
    assert.equal((await h.owner.query("select 1 from pgboss.job where name like '%actions.verify' and data ->> 'actionId' = $1", [action.id])).rowCount, 1);
    await verifyAction(a.client, action.id, { now: new Date(Date.now() + 73 * 3_600_000) });
    const after = await h.ok("/internal/actions/get", { userId: a.user, siteId: a.site, actionId: action.id });
    assert.match(after.verification.note, /Not yet verified/);
    assert.equal(after.status, "applied");
  });
});

describe("undo", () => {
  test("undo puts the site-wide block back to no rule: a second decision, the first reverted", async () => {
    const list = await h.ok("/internal/actions/list", { userId: a.user, siteId: a.site });
    const block = list.actions.find((x: { crawler: { id: string }; scope: { kind: string }; effect: string }) => x.crawler.id === "openai.gptbot" && x.scope.kind === "site");
    const p = typed("undoPreview", "ActionPreview", await preview({ revertsActionId: block.id }));
    assert.equal(p.ok, true);
    assert.match(p.title, /^Undo: /);
    const undo = await h.ok("/internal/actions/apply", { userId: a.user, siteId: a.site, change: { revertsActionId: block.id }, hash: p.hash, idempotencyKey: key() });
    assert.equal(undo.effect, "default");
    assert.equal(undo.revertsActionId, block.id);
    const original = await h.ok("/internal/actions/get", { userId: a.user, siteId: a.site, actionId: block.id });
    assert.equal(original.status, "reverted");
    assert.equal(original.revertedByActionId, undo.id);
    assert.equal(original.canUndo, false);
    const decision = await h.ok("/internal/decisions/detail", { userId: a.user, siteId: a.site, decisionId: block.decisionId });
    assert.equal(decision.decision.status, "reverted");
    const byDecision = await h.ok("/internal/actions/get", { userId: a.user, siteId: a.site, decisionId: undo.decisionId });
    assert.equal(byDecision.id, undo.id);
    assert.equal(crawler(await edge(a.user, { path: "/pricing" }), "openai.gptbot").access.state, "allowed");
    assert.equal((await h.post("/internal/actions/preview", { userId: a.user, siteId: a.site, change: { revertsActionId: block.id } })).status, 404);
    assert.deepEqual(await audits("cloudflare.action.undo"), ["ok"]);
  });
});

describe("when things go wrong", () => {
  test("Cloudflare refuses the write: the action fails with the permission to add; no decision", async () => {
    swapZone({ wafEdit: false });
    const p = await preview({ crawlerId: "meta.meta-externalagent", effect: "block", scope: { kind: "site" } });
    assert.equal(p.ok, true, "the preview reads; only writes are refused");
    const reply = await h.post("/internal/actions/apply", { userId: a.user, siteId: a.site, change: { crawlerId: "meta.meta-externalagent", effect: "block", scope: { kind: "site" } }, hash: p.hash, idempotencyKey: key() });
    assert.equal(reply.status, 400);
    assert.equal(reply.body.error.code, "missing_permission");
    assert.match(reply.body.error.message, /Zone WAF → Edit/);
    const failed = (await h.ok("/internal/actions/list", { userId: a.user, siteId: a.site })).actions[0];
    assert.equal(failed.status, "failed");
    assert.equal(failed.decisionId, null);
    assert.equal((await edge()).status, "missing_permission");
    assert.ok((await audits("cloudflare.action.apply")).includes("failed"));
  });

  test("a write failing half way: the half that went through is undone, the action fails", async () => {
    const rules = currentRules();
    swapZone({ failWrite: 2 });
    await h.ok("/internal/actions/enable", { userId: a.user, siteId: a.site });
    // Blocking the whole site for ClaudeBot rewrites the allow rule and adds a block rule: two writes.
    const change = { crawlerId: "anthropic.claudebot", effect: "block", scope: { kind: "site" } };
    const p = await preview(change);
    const reply = await h.post("/internal/actions/apply", { userId: a.user, siteId: a.site, change, hash: p.hash, idempotencyKey: key() });
    assert.equal(reply.status, 502);
    assert.deepEqual(
      zone.zone()!.rules.map((r) => [r.ref, r.expression]),
      rules.map((r) => [r.ref, r.expression]),
      "the zone is as it was",
    );
    const failed = (await h.ok("/internal/actions/list", { userId: a.user, siteId: a.site })).actions[0];
    assert.equal(failed.status, "failed");
    assert.match(failed.error, /undone/);
  });

  test("AllSight's rule edited in Cloudflare: changed outside, and nothing is changed until it's back", async () => {
    const rules = currentRules();
    zone.set(rules.map((r) => (r.ref === ruleRefs(a.site).block ? { ...r, expression: `${r.expression} or (http.user_agent contains "Evil")` } : r)));
    const e = typed("drift", "SiteEdge", await h.ok("/internal/actions/refresh", { userId: a.user, siteId: a.site }));
    assert.equal(e.status, "changed_outside");
    assert.match(e.drift[0], /changed in Cloudflare/);
    assert.equal((await preview({ crawlerId: "bytedance.bytespider", effect: "block", scope: { kind: "site" } })).code, "changed_outside");
    zone.set(rules);
    assert.equal((await h.ok("/internal/actions/refresh", { userId: a.user, siteId: a.site })).status, "ready");
  });

  test("reconcile: a stuck action the zone has is completed (repaired); one it hasn't is failed", async () => {
    const change = { crawlerId: "amazon.amazonbot", effect: "block", scope: { kind: "site" } };
    const p = await preview(change);
    assert.equal(p.ok, true);
    // As if the process died after Cloudflare took the change: the action is left applying.
    const stuck = await insertApplying(change, p);
    const live = currentRules();
    const want = await compiledFor(stuck);
    zone.set([...live.filter((r) => r.ref !== ruleRefs(a.site).block), { id: "f".repeat(32), ref: ruleRefs(a.site).block, ...want.block }]);
    await h.owner.query("update core.integration_actions set updated_at = now() - interval '11 minutes' where action_id = $1", [stuck]);
    assert.ok((await reconcileStuck()) >= 1);
    const done = await h.ok("/internal/actions/get", { userId: a.user, siteId: a.site, actionId: stuck });
    assert.equal(done.status, "applied");
    assert.equal(done.repaired, true);
    assert.ok(done.decisionId);

    const lost = await insertApplying({ crawlerId: "apple.applebot", effect: "block", scope: { kind: "site" } }, await preview({ crawlerId: "apple.applebot", effect: "block", scope: { kind: "site" } }));
    await h.owner.query("update core.integration_actions set updated_at = now() - interval '11 minutes' where action_id = $1", [lost]);
    await reconcileStuck();
    const failed = await h.ok("/internal/actions/get", { userId: a.user, siteId: a.site, actionId: lost });
    assert.equal(failed.status, "failed");
    assert.match(failed.error, /didn't reach Cloudflare/);
  });
});

describe("requests", () => {
  test("an admin dismisses a request; a viewer can't", async () => {
    const list = await h.ok("/internal/actions/list", { userId: viewer, siteId: a.site });
    const request = list.requests.find((r: { status: string }) => r.status === "requested");
    assert.ok(list.actions.every((x: { canUndo: boolean }) => !x.canUndo), "a viewer can't undo");
    assert.equal((await h.post("/internal/actions/dismiss", { userId: viewer, siteId: a.site, actionId: request.id })).status, 403);
    const dismissed = await h.ok("/internal/actions/dismiss", { userId: a.user, siteId: a.site, actionId: request.id });
    assert.equal(dismissed.status, "dismissed");
    assert.equal((await edge()).pendingRequests, 0);
  });

  test("turning it off stops previews; the rules stay in the zone", async () => {
    const before = ours().length;
    const e = await h.ok("/internal/actions/disable", { userId: a.user, siteId: a.site });
    assert.equal(e.status, "read_only");
    assert.equal(ours().length, before);
    assert.equal((await preview(GPT_SITE)).code, "not_ready");
    await h.ok("/internal/actions/enable", { userId: a.user, siteId: a.site });
  });
});

describe("tenancy", () => {
  test("B reaches none of A's actions, state or requests", async () => {
    const { actions } = await h.ok("/internal/actions/list", { userId: a.user, siteId: a.site });
    const id = actions[0].id;
    for (const [path, body] of [
      ["/internal/actions/edge", { siteId: a.site }],
      ["/internal/actions/enable", { siteId: a.site }],
      ["/internal/actions/disable", { siteId: a.site }],
      ["/internal/actions/refresh", { siteId: a.site }],
      ["/internal/actions/preview", { siteId: a.site, change: GPT_SITE }],
      ["/internal/actions/apply", { siteId: a.site, change: GPT_SITE, hash: "0".repeat(32), idempotencyKey: key() }],
      ["/internal/actions/verify", { siteId: a.site, actionId: id }],
      ["/internal/actions/request", { siteId: a.site, change: GPT_SITE }],
      ["/internal/actions/dismiss", { siteId: a.site, actionId: id }],
      ["/internal/actions/list", { siteId: a.site }],
      ["/internal/actions/get", { siteId: a.site, actionId: id }],
    ] as const) {
      const reply = await h.post(path, { userId: b.user, ...body });
      assert.equal(reply.status, 404, `${path}: ${JSON.stringify(reply.body)}`);
    }
    // A's action id under B's own site.
    assert.equal((await h.post("/internal/actions/get", { userId: b.user, siteId: b.site, actionId: id })).status, 404);
    assert.equal((await h.post("/internal/actions/verify", { userId: b.user, siteId: b.site, actionId: id })).status, 404);
    assert.equal((await h.post("/internal/actions/dismiss", { userId: b.user, siteId: b.site, actionId: id })).status, 404);
    assert.deepEqual((await h.ok("/internal/actions/list", { userId: b.user, siteId: b.site })).actions, []);
  });

  test("bad input is refused by name", async () => {
    for (const change of [{ crawlerId: "nobody", effect: "block", scope: { kind: "site" } }, { crawlerId: "openai.gptbot", effect: "maybe", scope: { kind: "site" } }, { crawlerId: "openai.gptbot", effect: "block", scope: { kind: "page", path: '/x"' } }]) {
      const reply = await h.post("/internal/actions/preview", { userId: a.user, siteId: a.site, change });
      assert.equal(reply.status, 400, JSON.stringify(change));
    }
    assert.equal((await h.post("/internal/actions/request", { userId: viewer, siteId: a.site, change: { revertsActionId: a.site } })).status, 400);
  });
});

test("every answer fits lib/data/types.ts", () => {
  const { diagnostics, file } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], file);
});

// ---- helpers ----

const currentRules = () => structuredClone(zone.zone()!.rules);

/** A new fake zone with these options, holding the rules the zone has now. */
function swapZone(options: Parameters<typeof pointAtFakeZone>[1]) {
  const rules = currentRules();
  restore();
  ({ zone, restore } = pointAtFakeZone(a.host, options));
  zone.set(rules);
}

/** An action left in applying, with the requested config apply would have stored. */
async function insertApplying(change: Record<string, unknown>, p: { hash: string }): Promise<string> {
  // Apply against a zone whose first write answers 500: the intent is recorded, then failed;
  // turn it back into applying, as if the process had died between the call and tx2.
  swapZone({ failWrite: 1 });
  await h.post("/internal/actions/apply", { userId: a.user, siteId: a.site, change, hash: p.hash, idempotencyKey: key() });
  const { rows } = await h.owner.query<{ action_id: string }>(
    "select action_id from core.integration_actions where client_id = $1 and status = 'failed' order by created_at desc limit 1",
    [a.client],
  );
  await h.owner.query("update core.integration_actions set status = 'applying', error = null, finished_at = null where action_id = $1", [rows[0]!.action_id]);
  swapZone({});
  return rows[0]!.action_id;
}

async function compiledFor(actionId: string) {
  const { rows } = await h.owner.query<{ requested_config: { compiled: { block: { action: string; expression: string; description: string; enabled: boolean } } } }>(
    "select requested_config from core.integration_actions where action_id = $1",
    [actionId],
  );
  return rows[0]!.requested_config.compiled;
}
