// The MCP server end to end, against the workspace's own Postgres (npm run
// db:up, npm run db:migrate): personal access tokens, the /mcp endpoint's
// checks, real MCP client sessions (the 2026-07-28 era and the 2025
// initialize handshake), every tool's answer on the walking skeleton, and
// a cross-tenant pass like the leak suite: B's token reaches none of A's
// sites, pages, runs or decisions through any tool.
// Run: npm run test -w server
//
// It makes its own users, organizations and sites and deletes them
// afterwards, as the owner role.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import pg from "pg";
import { addDays, todayIn } from "../api/dates.ts";
import { handle } from "../app.ts";
import { appDatabase, ownerDatabase } from "../config.ts";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { fixtureEnvironment, walkingSkeleton, type Harness, type Reply, type Skeleton } from "../testing/harness.ts";
import { resetRateLimits } from "./endpoint.ts";

fixtureEnvironment();

const run = randomUUID().slice(0, 8);
const owner = new pg.Client(ownerDatabase());
let server: Server;
let base = "";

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
  const { rows } = await owner.query<{ id: string }>(`insert into auth."user" (name, email) values ($1, $2) returning id`, [
    `MCP test ${label}`,
    `mcp-${label}-${run}@test.invalid`,
  ]);
  return rows[0]!.id;
}

const token = async (userId: string, extra: Record<string, unknown> = {}) =>
  (await ok("/internal/access-tokens/create", { userId, name: `test ${run}`, ...extra })).token as string;

type Session = { client: Client; close(): Promise<void> };

/** An MCP client session: modern (2026-07-28, server/discover) or legacy (the 2025 initialize handshake). */
async function connect(bearer: string, era: "modern" | "legacy" = "modern"): Promise<Session> {
  const client = new Client({ name: "allsight-test", version: "1.0.0" }, era === "modern" ? { versionNegotiation: { mode: "auto" } } : {});
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${bearer}` } } });
  await client.connect(transport);
  return { client, close: () => client.close() };
}

type Result = { isError?: boolean; structuredContent?: unknown; content?: Array<{ type: string; text?: string }> };

/** A tool's structured answer; fails the test on a tool error. */
async function call(s: Session, name: string, args: Record<string, unknown> = {}): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const result = (await s.client.callTool({ name, arguments: args })) as Result;
  assert.ok(!result.isError, `${name}: ${result.content?.[0]?.text}`);
  // The text block is the same answer, for clients that only read text.
  assert.deepEqual(JSON.parse(result.content![0]!.text!), result.structuredContent);
  return result.structuredContent;
}

/** A tool call that must fail: its message, whether it came back as a tool error or a protocol error. */
async function refused(s: Session, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const result = (await s.client.callTool({ name, arguments: args })) as Result;
    assert.ok(result.isError, `${name} should have failed: ${JSON.stringify(result.structuredContent)}`);
    return result.content?.[0]?.text ?? "";
  } catch (err) {
    return (err as Error).message;
  }
}

const a = { user: "", token: "", readOnly: "" };
const b = { user: "", token: "", org: "", site: "", host: `mcp-b-${run}.example.com` };
let viewer = { user: "", token: "" };
let pipe: Skeleton;
let today = "";
let range = "";
let runId = "";

before(async () => {
  await owner.connect();
  server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  a.user = await newUser("a");
  b.user = await newUser("b");
  viewer.user = await newUser("viewer");
  const harness: Harness = { owner, post, ok, run, newUser, close: async () => {} };
  pipe = await walkingSkeleton(harness, a.user, `mcp-a-${run}.example.com`);
  const created = await ok("/internal/orgs/create", { userId: b.user, name: "MCP B", slug: `mcp-b-${run}` });
  b.org = created.organization.id;
  b.site = (await ok("/internal/sites/create", { userId: b.user, clientId: created.client.id, primaryHost: b.host })).site.id;
  await owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [pipe.organizationId, viewer.user]);

  a.token = await token(a.user);
  a.readOnly = await token(a.user, { readOnly: true });
  b.token = await token(b.user);
  viewer = { ...viewer, token: await token(viewer.user) };
  // The skeleton's prompt ran today: ranges here end today, in the site's timezone.
  today = todayIn("Europe/Madrid");
  range = `${addDays(today, -27)}..${today}`;
  runId = (await ok("/internal/runs/batch", { userId: a.user, siteId: pipe.siteId, runBatchId: pipe.runBatchId })).runs[0].id;
});

after(async () => {
  try {
    await deleteOrganizations(owner, [pipe?.organizationId, b.org].filter((id): id is string => Boolean(id)));
    // Their tokens go with them (on delete cascade).
    await owner.query(`delete from auth."user" where email like $1`, [`mcp-%-${run}@test.invalid`]);
  } finally {
    await owner.end();
    server.close();
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("access tokens", () => {
  test("a token is shown once; the list has its last four characters, never the token", async () => {
    const created = await ok("/internal/access-tokens/create", { userId: a.user, name: "Claude Desktop", expiresInDays: 30 });
    assert.match(created.token, /^allsight_pat_[A-Za-z0-9_-]{43}$/);
    assert.equal(created.accessToken.last4, created.token.slice(-4));
    assert.equal(created.accessToken.status, "active");
    assert.ok(created.accessToken.expiresAt);
    const { accessTokens } = await ok("/internal/access-tokens/list", { userId: a.user });
    assert.ok(accessTokens.some((t: { id: string }) => t.id === created.accessToken.id));
    assert.ok(!JSON.stringify(accessTokens).includes(created.token));
    assert.ok(!JSON.stringify(accessTokens).includes(created.token.slice(13)));
    // B's list has none of A's.
    const others = await ok("/internal/access-tokens/list", { userId: b.user });
    assert.ok(!others.accessTokens.some((t: { id: string }) => t.id === created.accessToken.id));
  });

  test("only its owner can revoke a token; revoking twice changes nothing", async () => {
    const created = await ok("/internal/access-tokens/create", { userId: a.user, name: "to revoke" });
    assert.equal((await post("/internal/access-tokens/revoke", { userId: b.user, tokenId: created.accessToken.id })).status, 404);
    const revoked = await ok("/internal/access-tokens/revoke", { userId: a.user, tokenId: created.accessToken.id });
    assert.equal(revoked.accessToken.status, "revoked");
    const again = await ok("/internal/access-tokens/revoke", { userId: a.user, tokenId: created.accessToken.id });
    assert.equal(again.accessToken.revokedAt, revoked.accessToken.revokedAt);
  });

  test("bad input is refused", async () => {
    assert.equal((await post("/internal/access-tokens/create", { userId: a.user })).status, 400);
    assert.equal((await post("/internal/access-tokens/create", { userId: a.user, name: "x", expiresInDays: 0 })).status, 400);
    assert.equal((await post("/internal/access-tokens/create", { userId: a.user, name: "x", readOnly: "yes" })).status, 400);
    assert.equal((await post("/internal/access-tokens/create", { userId: randomUUID(), name: "x" })).status, 404);
  });

  test("the hashes are the server's alone: the web app's role can't read them", async () => {
    const { rows } = await owner.query<{ hash: Buffer }>("select token_hash as hash from access.tokens where user_id = $1 limit 1", [a.user]);
    assert.equal(rows[0]!.hash.length, 32);
    const app = new pg.Client(appDatabase());
    await app.connect();
    try {
      await assert.rejects(app.query("select count(*) from access.tokens"), (err: { code?: string }) => err.code === "42501");
    } finally {
      await app.end();
    }
  });
});

describe("the /mcp endpoint", () => {
  const raw = (headers: Record<string, string>, method = "POST") =>
    fetch(`${base}/mcp`, {
      method,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      ...(method === "POST" ? { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) } : {}),
    });

  test("no token, a malformed one, an unknown one: 401 with a Bearer challenge", async () => {
    const attempts: Array<Record<string, string>> = [{}, { authorization: "Bearer nope" }, { authorization: `Bearer allsight_pat_${"x".repeat(43)}` }, { authorization: `Basic ${a.token}` }];
    for (const headers of attempts) {
      const res = await raw(headers);
      assert.equal(res.status, 401, JSON.stringify(headers));
      assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer realm="AllSight"/);
    }
  });

  test("a revoked or expired token: 401, saying which", async () => {
    const message = async (res: Response) => ((await res.json()) as { error: { message: string } }).error.message;
    const revoked = await ok("/internal/access-tokens/create", { userId: a.user, name: "revoked" });
    await ok("/internal/access-tokens/revoke", { userId: a.user, tokenId: revoked.accessToken.id });
    let res = await raw({ authorization: `Bearer ${revoked.token}` });
    assert.equal(res.status, 401);
    assert.match(await message(res), /revoked/);

    const expired = await ok("/internal/access-tokens/create", { userId: a.user, name: "expired", expiresInDays: 1 });
    await owner.query("update access.tokens set created_at = now() - interval '3 days', expires_at = now() - interval '1 day' where token_id = $1", [
      expired.accessToken.id,
    ]);
    res = await raw({ authorization: `Bearer ${expired.token}` });
    assert.equal(res.status, 401);
    assert.match(await message(res), /expired/);
    await assert.rejects(connect(expired.token));
  });

  test("a browser request from another origin is refused; the web app's own origin isn't", async () => {
    assert.equal((await raw({ authorization: `Bearer ${a.token}`, origin: "https://evil.example" })).status, 403);
    const own = new URL(process.env.BETTER_AUTH_URL || "http://localhost:3050").origin;
    assert.notEqual((await raw({ authorization: `Bearer ${a.token}`, origin: own })).status, 403);
  });

  test("no sessions: GET and DELETE answer 405", async () => {
    assert.equal((await raw({ authorization: `Bearer ${a.token}` }, "GET")).status, 405);
    assert.equal((await raw({ authorization: `Bearer ${a.token}` }, "DELETE")).status, 405);
  });

  test("a token's use is noted", async () => {
    const { rows } = await owner.query("select last_used_at from access.tokens where token_hash = sha256($1::text::bytea)", [a.token]);
    assert.ok(rows[0].last_used_at);
  });

  test("more than 120 requests a minute from one token: 429 with Retry-After", async () => {
    resetRateLimits();
    const busy = await token(a.user);
    const statuses: number[] = [];
    for (let i = 0; i < 121; i++) statuses.push((await raw({ authorization: `Bearer ${busy}` }, "GET")).status);
    assert.ok(statuses.slice(0, 120).every((s) => s === 405));
    const res = await raw({ authorization: `Bearer ${busy}` }, "GET");
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) > 0);
    // Other tokens aren't affected.
    assert.equal((await raw({ authorization: `Bearer ${a.token}` }, "GET")).status, 405);
    resetRateLimits();
  });
});

const READ_TOOLS = [
  "get_answer",
  "get_crawler_activity",
  "get_decision",
  "get_page_profile",
  "get_prompt_results",
  "get_readiness",
  "get_site_overview",
  "list_decisions",
  "list_pages",
  "list_sites",
];

describe("an MCP session", () => {
  let s: Session;
  before(async () => {
    s = await connect(a.token);
  });
  after(async () => {
    await s.close();
  });

  test("lists the tools: read-only ones annotated so, log_decision the one write, each with an output schema", async () => {
    const { tools } = await s.client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...READ_TOOLS, "log_decision"].sort());
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, tool.name !== "log_decision", tool.name);
      assert.equal(tool.annotations?.openWorldHint, false, tool.name);
      assert.equal(tool.outputSchema?.type, "object", tool.name);
      assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} takes no unknown arguments`);
    }
    assert.equal(tools.find((t) => t.name === "log_decision")!.annotations?.destructiveHint, false);
    assert.equal(s.client.getProtocolEra(), "modern");
    assert.equal(s.client.getNegotiatedProtocolVersion(), "2026-07-28");
    assert.match(s.client.getInstructions() ?? "", /k of n/);
  });

  test("a read-only token gets no log_decision", async () => {
    const ro = await connect(a.readOnly);
    try {
      const { tools } = await ro.client.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), READ_TOOLS);
      assert.match(await refused(ro, "log_decision", { site: pipe.host, title: "x", category: "other" }), /log_decision/);
    } finally {
      await ro.close();
    }
  });

  test("a 2025-era client (initialize handshake) works too", async () => {
    const legacy = await connect(a.token, "legacy");
    try {
      assert.equal(legacy.client.getProtocolEra(), "legacy");
      const { tools } = await legacy.client.listTools();
      assert.equal(tools.length, READ_TOOLS.length + 1);
      const sites = await call(legacy, "list_sites");
      assert.ok(sites.organizations.length >= 1);
    } finally {
      await legacy.close();
    }
  });

  test("list_sites: the user's organizations, clients and sites", async () => {
    const out = await call(s, "list_sites");
    const org = out.organizations.find((o: { id: string }) => o.id === pipe.organizationId);
    assert.equal(org.role, "owner");
    const site = org.clients[0].sites[0];
    assert.equal(site.id, pipe.siteId);
    assert.equal(site.host, pipe.host);
    assert.equal(site.timezone, "Europe/Madrid");
    assert.ok(!JSON.stringify(out).includes(b.site));
  });

  test("get_site_overview: the discovery path with provenance, k of n, and the query API's numbers", async () => {
    const out = await call(s, "get_site_overview", { site: pipe.host, range });
    assert.equal(out.site.id, pipe.siteId);
    assert.deepEqual([out.range.from, out.range.to, out.range.days], [addDays(today, -27), today, 28]);
    assert.equal(out.compare.mode, "previous_period");

    const [requests, pages, refusedRequests] = out.discoveryPath.crawled;
    assert.equal(requests.metric, "crawler_requests");
    assert.equal(requests.available, true);
    assert.equal(requests.provenance, "reported");
    assert.ok(requests.qualifiers.includes("unverified_bots_included"));
    assert.match(requests.provenanceNote, /Cloudflare/);
    assert.ok(requests.value > 0);
    assert.equal(pages.metric, "crawler_urls_unique");
    assert.equal(refusedRequests.metric, "crawler_blocked");
    // The 31-day backfill reaches only a few days into the previous period: the change compares just
    // those (none, just after midnight, when the last of them isn't final yet), and says so.
    if (requests.change) {
      assert.ok(requests.change.days >= 1 && requests.change.days < 28, JSON.stringify(requests.change));
      assert.match(requests.change.display, /over the \d+ days? both periods have complete$/);
    }

    const [mentions, citations] = out.discoveryPath.mentionedAndCited;
    assert.equal(mentions.metric, "mention_rate");
    assert.equal(mentions.provenance, "sampled");
    assert.equal(mentions.n, 1);
    assert.ok(mentions.k === 0 || mentions.k === 1);
    assert.equal(mentions.interval.level, 0.95);
    assert.equal(mentions.interval.method, "wilson");
    assert.match(mentions.display, /of 1 runs \(too few for a percentage\)/);
    assert.ok(mentions.qualifiers.includes("low_n"));
    assert.equal(citations.metric, "citation_rate");

    const [referred] = out.discoveryPath.referred;
    assert.equal(referred.available, false);
    assert.equal(referred.value, null);
    assert.match(referred.reason, /Google Analytics 4 isn't connected/);
    // One run is too few for the score: said so, not a zero.
    assert.equal(out.visibilityScore.available, false);
    assert.match(out.visibilityScore.reason, /at least 5 times/);
    assert.ok(out.notes.some((n: string) => /via API/.test(n)));
    assert.ok(out.sources.some((x: { source: string }) => x.source === "cloudflare"));

    // The same numbers the web app's query API gives.
    const query = await ok("/internal/analytics/query", {
      userId: a.user,
      scope: { siteIds: [pipe.siteId] },
      metrics: ["crawler_requests", "mention_rate"],
      breakdown: [],
      filters: [],
      range: { from: out.range.from, to: out.range.to, tz: "site" },
      compare: { mode: "previous_period" },
      grain: "day",
    });
    assert.equal(requests.value, query.series.find((x: { metric: string }) => x.metric === "crawler_requests").total.v);
    assert.equal(mentions.k, query.series.find((x: { metric: string }) => x.metric === "mention_rate").total.k);
  });

  test("get_crawler_activity: by platform, crawler and status, filtered when asked", async () => {
    const all = await call(s, "get_crawler_activity", { site: pipe.siteId, range });
    assert.equal(all.source.id, "cloudflare");
    assert.equal(all.source.provenance, "reported");
    assert.ok(all.totals.requests > 0);
    const statusSum = Object.values(all.totals.statuses as Record<string, number>).reduce((x, y) => x + y, 0);
    assert.equal(statusSum, all.totals.requests);
    assert.equal(all.byPlatform.reduce((x: number, p: { requests: number }) => x + p.requests, 0), all.totals.requests);
    assert.ok(all.byCrawler.length > 1);
    assert.ok(all.daily.length > 0);
    assert.deepEqual(all.filters, { platform: null, crawler: null, unsupported: [] });

    const top = all.byCrawler[0];
    const one = await call(s, "get_crawler_activity", { site: pipe.host, range, crawler: top.name });
    assert.equal(one.filters.crawler, top.crawler);
    assert.equal(one.totals.requests, top.requests);
    assert.deepEqual(one.byCrawler.map((c: { crawler: string }) => c.crawler), [top.crawler]);

    const platform = await call(s, "get_crawler_activity", { site: pipe.host, range, platform: top.platform });
    assert.ok(platform.byPlatform.every((p: { platform: string }) => p.platform === top.platform));

    assert.match(await refused(s, "get_crawler_activity", { site: pipe.host, platform: "nobody" }), /Unknown platform/);
    // A filter the tool doesn't have is refused, not ignored.
    assert.match(await refused(s, "get_crawler_activity", { site: pipe.host, country: "US" }), /country|Unrecognized|additional/i);
  });

  test("get_readiness: a site AllSight hasn't fetched says so, with every crawler's access unknown", async () => {
    const out = await call(s, "get_readiness", { site: pipe.host });
    assert.equal(out.checkedAt, null);
    assert.deepEqual(out.checks, []);
    assert.match(out.notes[0], /hasn't fetched this site yet/);
    assert.ok(out.crawlerAccess.length > 10);
    assert.ok(out.crawlerAccess.every((c: { access: string }) => c.access === "unknown"));
  });

  test("get_page_profile: a crawled page's crawlers and the decision that names it; an unseen URL is said to be unseen", async () => {
    const out = await call(s, "get_page_profile", { site: pipe.host, url: "/agencies", range });
    assert.equal(out.found, true);
    assert.equal(out.url, `${pipe.host}/agencies`);
    assert.ok(out.decisions.some((d: { id: string }) => d.id === pipe.decisionId));
    const decision = out.decisions.find((d: { id: string }) => d.id === pipe.decisionId);
    assert.equal(decision.evidence.metric, "citation_rate");
    assert.ok(decision.evidence.badge);
    assert.equal(out.aiVisitors.available, false);
    assert.equal(out.citations.surface, "api");
    assert.equal(out.citations.provenance, "sampled");

    const pages = await call(s, "list_pages", { site: pipe.host, range, segment: "crawled", limit: 1 });
    const crawled = await call(s, "get_page_profile", { site: pipe.host, url: `https://${pages.pages[0].url}`, range });
    assert.ok(crawled.crawlers.requests > 0);
    assert.equal(crawled.crawlers.requests, pages.pages[0].crawler.requests);

    const unseen = await call(s, "get_page_profile", { site: pipe.host, url: "/never-seen-anywhere" });
    assert.equal(unseen.found, false);
    assert.equal(unseen.page, null);
    // Reading never creates a page.
    const { rows } = await owner.query("select 1 from core.pages where client_id = $1 and path = '/never-seen-anywhere'", [pipe.clientId]);
    assert.equal(rows.length, 0);
    assert.match(await refused(s, "get_page_profile", { site: pipe.host, url: `https://${b.host}/x` }), /not one of the site's hosts/);
  });

  test("list_pages: segments and sorts", async () => {
    const all = await call(s, "list_pages", { site: pipe.host, range });
    assert.ok(all.total >= all.pages.length && all.pages.length > 0);
    assert.equal(all.provenance.crawler.provenance, "reported");
    assert.equal(all.provenance.citations.provenance, "sampled");
    const requests = all.pages.map((p: { crawler: { requests: number } }) => p.crawler.requests);
    assert.deepEqual(requests, [...requests].sort((x, y) => y - x));
    const notCited = await call(s, "list_pages", { site: pipe.host, range, segment: "crawled_not_cited", limit: 100 });
    assert.ok(notCited.pages.every((p: { crawler: { requests: number }; citations: { citations: number } }) => p.crawler.requests > 0 && p.citations.citations === 0));
    const byPath = await call(s, "list_pages", { site: pipe.host, range, sort: "path", limit: 5 });
    const paths = byPath.pages.map((p: { path: string }) => p.path);
    assert.deepEqual(paths, [...paths].sort());
    for (const segment of ["cited", "refused", "client_errors", "server_errors"]) await call(s, "list_pages", { site: pipe.host, range, segment });
  });

  test("get_prompt_results and get_answer: k of n per engine, the answer with its citations, via API", async () => {
    const out = await call(s, "get_prompt_results", { site: pipe.host, range });
    assert.equal(out.surface, "api");
    assert.equal(out.prompts.length, 1);
    const [result] = out.prompts[0].results;
    assert.equal(result.engine, "openai.luna.search");
    assert.equal(result.runs, 1);
    assert.equal(result.mentioned.n, 1);
    assert.ok(result.mentioned.interval);
    assert.equal(out.prompts[0].recentRuns[0].runId, runId);
    const filtered = await call(s, "get_prompt_results", { site: pipe.host, range, prompt: "project management" });
    assert.equal(filtered.prompts.length, 1);
    assert.match(await refused(s, "get_prompt_results", { site: pipe.host, prompt: "nothing like this" }), /No prompt/);

    const answer = await call(s, "get_answer", { run: runId });
    assert.equal(answer.run.siteId, pipe.siteId);
    assert.equal(answer.surface, "api");
    assert.equal(answer.provenance, "sampled");
    assert.ok(answer.answer.text.length > 0);
    assert.ok(answer.citations.length > 0);
    assert.ok(answer.citations.every((c: { owner: string }) => ["own", "competitor", "third_party"].includes(c.owner)));
    assert.ok(answer.mentions.some((m: { name: string }) => m.name === "Tallyboard" || m.name === "Asana"));
  });

  test("decisions: the evidence label verbatim, never a cause; log_decision writes one", async () => {
    const list = await call(s, "list_decisions", { site: pipe.host });
    const row = list.decisions.find((d: { id: string }) => d.id === pipe.decisionId);
    assert.equal(row.title, "Added FAQ schema to /agencies");
    assert.equal(row.evidence.code, "insufficient_data");
    assert.equal(row.evidence.badge, "Not enough data");

    const one = await call(s, "get_decision", { id: pipe.decisionId });
    assert.equal(one.decision.siteId, pipe.siteId);
    assert.equal(one.evidence.badge, "Not enough data");
    assert.match(one.evidence.text, /^There isn't enough data yet to assess this\./);
    assert.equal(one.evidence.provenance, "estimated");
    assert.doesNotMatch(JSON.stringify({ ...one, notes: [] }), /\b(caused|drove|because of|resulted in|led to)\b/i);

    const logged = await call(s, "log_decision", {
      site: pipe.host,
      title: "Allowed GPTBot in robots.txt",
      category: "crawler_access",
      affected_urls: ["/robots.txt"],
      expected_outcome: { metric: "crawler_requests", direction: "increase" },
      notes: "Logged from an MCP test",
      occurred_at: new Date(Date.now() - 86_400_000).toISOString(),
    });
    assert.equal(logged.decision.status, "done");
    assert.equal(logged.decision.categoryLabel, "Crawler access / robots.txt");
    assert.deepEqual(logged.decision.affects.urls, ["/robots.txt"]);
    assert.equal(logged.evidence.metric, "crawler_requests");
    const after = await call(s, "list_decisions", { site: pipe.host });
    assert.equal(after.decisions[0].id, logged.decision.id);
    assert.match(await refused(s, "log_decision", { site: pipe.host, title: "x", category: "not_a_category" }), /category|Invalid/i);
  });

  test("a viewer reads everything but can't log a decision", async () => {
    const v = await connect(viewer.token);
    try {
      const out = await call(v, "list_decisions", { site: pipe.host });
      assert.ok(out.decisions.length >= 1);
      assert.match(await refused(v, "log_decision", { site: pipe.host, title: "x", category: "other" }), /viewer role can't/);
    } finally {
      await v.close();
    }
  });
});

describe("cross-tenant: B's token reaches none of A's data through any tool", () => {
  let s: Session;
  before(async () => {
    s = await connect(b.token);
  });
  after(async () => {
    await s.close();
  });

  test("list_sites shows B's own site only", async () => {
    const out = await call(s, "list_sites");
    assert.deepEqual(out.organizations.map((o: { id: string }) => o.id), [b.org]);
    assert.ok(!JSON.stringify(out).includes(pipe.siteId));
  });

  test("every tool, given A's site, run or decision, answers as if it didn't exist", async () => {
    const attempts: Array<[string, Record<string, unknown>]> = [];
    for (const site of [pipe.host, pipe.siteId, `https://www.${pipe.host}/agencies`]) {
      attempts.push(
        ["get_site_overview", { site }],
        ["get_crawler_activity", { site }],
        ["get_page_profile", { site, url: "/agencies" }],
        ["list_pages", { site }],
        ["get_prompt_results", { site }],
        ["list_decisions", { site }],
        ["get_readiness", { site }],
        ["log_decision", { site, title: "sneaky", category: "other" }],
      );
    }
    attempts.push(["get_answer", { run: runId }], ["get_decision", { id: pipe.decisionId }]);
    for (const [name, args] of attempts) {
      const message = await refused(s, name, args);
      assert.match(message, /No such (site|run|decision), or you don't have access to it\./, `${name} ${JSON.stringify(args)}: ${message}`);
    }
    // A's URL asked of B's own site isn't B's page either.
    assert.match(await refused(s, "get_page_profile", { site: b.host, url: `https://${pipe.host}/agencies` }), /not one of the site's hosts/);
    // Nothing was written under A.
    const { rows } = await owner.query("select 1 from core.decisions where client_id = $1 and title = 'sneaky'", [pipe.clientId]);
    assert.equal(rows.length, 0);
  });

  test("B's own site answers, with nothing connected said so", async () => {
    const out = await call(s, "get_site_overview", { site: b.host });
    assert.ok(out.discoveryPath.crawled.every((m: { available: boolean }) => !m.available));
    assert.ok(out.discoveryPath.crawled.every((m: { reason: string }) => /isn't connected/.test(m.reason)));
    const crawl = await call(s, "get_crawler_activity", { site: b.host });
    assert.equal(crawl.totals, null);
    const pages = await call(s, "list_pages", { site: b.host });
    assert.equal(pages.total, 0);
  });
});
