// The Crawlers, Pages explorer and Page profile endpoints, the query API's
// crawler breakdown and the MCP crawler tools' source, against the
// workspace's own Postgres (npm run db:up, npm run db:migrate). A's walking
// skeleton is a Cloudflare site with a prompt run and a decision; A's second
// site has server logs (collector events and a cPanel archive), so its
// crawler numbers come from the logs. B owns a site of their own and reaches
// none of A's. Every answer type-checks against lib/data/types.ts.
// Run: npm run test -w server

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import pg from "pg";
import { handle } from "../app.ts";
import { ownerDatabase } from "../config.ts";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { fixtureEnvironment, runJobs, walkingSkeleton, type Harness, type Reply, type Skeleton } from "../testing/harness.ts";
import { batch, crawlerEvent, ingestSkeleton, newSite, postEvents, startCollector } from "../testing/ingest.ts";
import { addDays, todayIn } from "./dates.ts";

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
    `Crawl test ${label}`,
    `crawl-${label}-${run}@test.invalid`,
  ]);
  return rows[0]!.id;
}

const a = { user: "" };
const b = { user: "", org: "", site: "" };
let cf: Skeleton;
let logs: { organizationId: string; siteId: string; host: string };
let empty: { organizationId: string; siteId: string };
let you: { organizationId: string; siteId: string; host: string };
let today = "";
let range = { from: "", to: "" };
let compare = { from: "", to: "" };
const answers: Answer[] = [];

/** Records an answer for the contract check at the end. */
function typed<T>(name: string, type: string, value: T): T {
  answers.push({ name, type, value });
  return value;
}

before(async () => {
  await owner.connect();
  server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  a.user = await newUser("a");
  b.user = await newUser("b");
  const harness: Harness = { owner, post, ok, run, newUser, close: async () => {} };
  cf = await walkingSkeleton(harness, a.user, `crawl-cf-${run}.test`);
  logs = await newSite(harness, a.user, `crawl-logs-${run}.test`);
  await ingestSkeleton(harness, a.user, logs);
  empty = await newSite(harness, a.user, `crawl-empty-${run}.test`);
  // A site YouBot crawled: You.com is in the crawler registry, not in the UI's platforms.
  you = await newSite(harness, a.user, `crawl-you-${run}.test`);
  const collector = await startCollector();
  try {
    const { secret } = await ok("/internal/ingest/keys/create", { userId: a.user, siteId: you.siteId, label: "Fixture" });
    const youbot = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; YouBot/1.0; +https://you.com/docs/youbot.md)";
    const sent = await postEvents(
      collector.url,
      secret,
      batch([crawlerEvent(you.host, { path: "/listing/you" }), crawlerEvent(you.host, { path: "/listing/you", ua: youbot, ip: "203.0.113.9", match: "ua:YouBot" })]),
    );
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    await runJobs();
  } finally {
    await collector.close();
  }
  const bs = await newSite(harness, b.user, `crawl-b-${run}.test`);
  b.org = bs.organizationId;
  b.site = bs.siteId;
  today = todayIn("Europe/Madrid");
  range = { from: addDays(today, -27), to: today };
  compare = { from: addDays(today, -55), to: addDays(today, -28) };
});

after(async () => {
  try {
    await deleteOrganizations(owner, [cf?.organizationId, logs?.organizationId, empty?.organizationId, you?.organizationId, b.org].filter((id): id is string => Boolean(id)));
    await owner.query(`delete from auth."user" where email like $1`, [`crawl-%-${run}@test.invalid`]);
  } finally {
    await owner.end();
    server.close();
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const query = (siteId: string, extra: Record<string, unknown>) => ({
  userId: a.user,
  scope: { siteIds: [siteId] },
  metrics: ["crawler_requests"],
  breakdown: [],
  filters: [],
  range: { ...range, tz: "site" },
  compare: { mode: "none" },
  grain: "day",
  ...extra,
});

const pagesQuery = (siteId: string, extra: Record<string, unknown> = {}) => ({
  userId: a.user,
  siteId,
  range,
  compare: null,
  filters: [],
  segment: "all",
  kind: "all",
  group: "none",
  sort: { by: "crawler_requests", dir: "desc" },
  offset: 0,
  limit: 50,
  ...extra,
});

describe("query API: the crawler breakdown", () => {
  test("series per crawler add up to their platform's, keyed { crawler, platform }", async () => {
    const byCrawler = typed("query_crawler", "AnalyticsResponse", await ok("/internal/analytics/query", query(cf.siteId, { breakdown: ["crawler"] })));
    const byPlatform = await ok("/internal/analytics/query", query(cf.siteId, { breakdown: ["platform"] }));
    assert.ok(byCrawler.series.length > 1);
    for (const s of byCrawler.series) {
      assert.ok("crawler" in s.key && "platform" in s.key, JSON.stringify(s.key));
      assert.equal(s.key.crawler.split(".")[0], s.key.platform);
      assert.equal(s.provenance, "reported");
    }
    for (const p of byPlatform.series) {
      const sum = byCrawler.series.filter((s: { key: { platform: string } }) => s.key.platform === p.key.platform).reduce((t: number, s: { total: { v: number } }) => t + s.total.v, 0);
      assert.equal(sum, p.total.v, p.key.platform);
    }
  });

  test("a platform filter keeps that platform's crawlers; limit and rest fold the others with their platforms", async () => {
    const openai = await ok("/internal/analytics/query", query(cf.siteId, { breakdown: ["crawler"], filters: [{ dim: "platform", op: "in", values: ["openai"] }] }));
    assert.ok(openai.series.length >= 1);
    assert.ok(openai.series.every((s: { key: { platform: string } }) => s.key.platform === "openai"));
    const top = typed("query_crawler_rest", "AnalyticsResponse", await ok("/internal/analytics/query", query(cf.siteId, { breakdown: ["crawler"], limit: 1, rest: true, compare: { mode: "previous_period" } })));
    assert.equal(top.series.length, 2);
    const rest = top.series[1].key;
    assert.equal(rest.__rest__, true);
    assert.equal(new Set(rest.members).size, rest.members.length, "members are platforms, once each");
  });

  test("the crawler breakdown is for crawler metrics only", async () => {
    const reply = await post("/internal/analytics/query", query(cf.siteId, { metrics: ["crawler_requests", "mention_rate"], breakdown: ["crawler"] }));
    assert.equal(reply.status, 400);
  });

  test("a logs site's breakdown is measured, from its logs", async () => {
    const result = await ok("/internal/analytics/query", query(logs.siteId, { breakdown: ["crawler"] }));
    assert.ok(result.series.some((s: { key: { crawler: string } }) => s.key.crawler === "openai.gptbot"));
    assert.ok(result.series.every((s: { source: string; provenance: string }) => s.source === "logs" && s.provenance === "measured"));
  });
});

describe("crawlers", () => {
  test("a logs site: one row per crawler, measured, impostors apart, refusals as 403, robots.txt unknown", async () => {
    const report = typed("crawlers_logs", "CrawlersReport", await ok("/internal/crawlers", { userId: a.user, siteId: logs.siteId, range, compare, filters: [] }));
    assert.equal(report.robots, null);
    assert.equal(report.sources[0].source, "logs");
    assert.equal(report.sources[1].source, "site_fetch");
    const gptbot = report.rows.find((r: { crawler: { id: string } }) => r.crawler.id === "openai.gptbot");
    assert.ok(gptbot, JSON.stringify(report.rows.map((r: { crawler: { id: string } }) => r.crawler.id)));
    assert.equal(gptbot.source, "logs");
    assert.equal(gptbot.provenance, "measured");
    assert.equal(gptbot.crawler.token, "GPTBot");
    assert.equal(gptbot.crawler.verificationMethod, "ip_ranges");
    assert.ok(gptbot.verification.verified >= 3);
    assert.ok(gptbot.verification.failed >= 1, "the impostor's request is counted as failed");
    assert.equal(gptbot.requests.total, gptbot.verification.verified + gptbot.verification.unverified, "impostors aren't counted");
    assert.ok(gptbot.status["403"] >= 1);
    assert.equal(gptbot.status["429"], 0);
    assert.deepEqual(gptbot.access, { state: "unknown" });
    assert.match(gptbot.lastSeenAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(gptbot.pages >= 2);
    // The rows add up to the query API's total.
    const total = (await ok("/internal/analytics/query", query(logs.siteId, {}))).series[0].total.v;
    assert.equal(report.rows.reduce((s: number, r: { requests: { total: number } }) => s + r.requests.total, 0), total);
  });

  test("a Cloudflare site's rows are reported, with daily points that add up to their totals", async () => {
    const report = typed("crawlers_cf", "CrawlersReport", await ok("/internal/crawlers", { userId: a.user, siteId: cf.siteId, range, compare: null, filters: [{ dim: "platform", op: "in", values: ["openai", "anthropic"] }] }));
    assert.ok(report.rows.length);
    for (const row of report.rows) {
      assert.ok(["openai", "anthropic"].includes(row.crawler.platform));
      assert.equal(row.provenance, "reported");
      assert.ok(row.qualifiers.includes("unverified_bots_included"));
      assert.ok(row.requests.points.length >= 28);
      assert.equal(row.requests.points.reduce((s: number, p: { v: number }) => s + p.v, 0), row.requests.total);
    }
  });

  test("no crawler source: no rows, and the source says not connected", async () => {
    const report = typed("crawlers_empty", "CrawlersReport", await ok("/internal/crawlers", { userId: a.user, siteId: empty.siteId, range, compare: null, filters: [] }));
    assert.deepEqual(report.rows, []);
    assert.equal(report.sources[0].status, "not_connected");
  });
});

describe("pages", () => {
  test("the explorer: crawler columns from the logs, segments, a refused page under blocked", async () => {
    const result = typed("pages_logs", "PagesResult", await ok("/internal/pages/query", pagesQuery(logs.siteId)));
    assert.equal(result.sources[0].source, "logs");
    assert.equal(result.sources[3].source, "site_fetch");
    const acme = result.rows.find((r: { path: string }) => r.path === "/listing/acme");
    assert.ok(acme, JSON.stringify(result.rows.map((r: { path: string }) => r.path)));
    assert.ok(acme.crawlerRequests.v >= 3);
    assert.ok(acme.status["403"] >= 1);
    assert.equal(acme.cited, null, "no prompts on this site: unknown, not zero");
    assert.equal(acme.aiVisits, null);
    assert.deepEqual(acme.blockedCrawlers, []);
    assert.equal(result.segments.all, result.total);
    assert.ok(result.segments.blocked >= 1);
    assert.equal(result.segments.cited, 0);
    const blocked = await ok("/internal/pages/query", pagesQuery(logs.siteId, { segment: "blocked" }));
    assert.ok(blocked.rows.some((r: { path: string }) => r.path === "/listing/acme"));
    const docs = await ok("/internal/pages/query", pagesQuery(logs.siteId, { kind: "documents" }));
    assert.ok(!docs.rows.some((r: { path: string }) => r.path === "/robots.txt"));
    const searched = await ok("/internal/pages/query", pagesQuery(logs.siteId, { search: "acme" }));
    assert.deepEqual(searched.rows.map((r: { path: string }) => r.path), ["/listing/acme"]);
  });

  test("a platform the UI can't name counts in the page's requests and gets no slice of the bar", async () => {
    const result = typed("pages_you", "PagesResult", await ok("/internal/pages/query", pagesQuery(you.siteId)));
    const page = result.rows.find((r: { path: string }) => r.path === "/listing/you");
    assert.ok(page, JSON.stringify(result.rows.map((r: { path: string }) => r.path)));
    assert.equal(page.crawlerRequests.v, 2);
    assert.deepEqual(page.byPlatform, { openai: 1 });
  });

  test("folders roll their pages up; paging and sorting", async () => {
    const grouped = typed("pages_folders", "PagesResult", await ok("/internal/pages/query", pagesQuery(cf.siteId, { group: "folder", compare, sort: { by: "path", dir: "asc" } })));
    for (const f of grouped.folders) {
      assert.match(f.folder, /^\/[^/]+\/$/);
      assert.ok(f.top.length <= 5 && f.top.length <= f.pageCount);
      assert.ok(f.top.every((r: { path: string }) => r.path.startsWith(f.folder.slice(0, -1))));
    }
    const sorted = await ok("/internal/pages/query", pagesQuery(cf.siteId, { sort: { by: "path", dir: "asc" }, limit: 2 }));
    assert.equal(sorted.rows.length, Math.min(2, sorted.total));
    if (sorted.rows.length === 2) assert.ok(sorted.rows[0].path.localeCompare(sorted.rows[1].path) <= 0);
    const answered = typed("pages_cf", "PagesResult", await ok("/internal/pages/query", pagesQuery(cf.siteId, { compare })));
    assert.ok(answered.rows.every((r: { cited: { n: number } | null }) => r.cited && r.cited.n >= 1), "the skeleton ran a prompt");
  });

  test("the profile: activity by platform, access unknown, the decision that named the page", async () => {
    const pageId = (await ok("/internal/pages/find", { userId: a.user, siteId: cf.siteId, url: "/agencies" })).pageId;
    assert.ok(pageId);
    const profile = typed("profile_cf", "PageProfile", await ok("/internal/pages/profile", { userId: a.user, siteId: cf.siteId, pageId, range, compare, filters: [] }));
    assert.equal(profile.page.path, "/agencies");
    assert.equal(profile.page.url, `https://crawl-cf-${run}.test/agencies`);
    assert.equal(profile.visits, null);
    assert.ok(profile.decisions.some((d: { id: string }) => d.id === cf.decisionId), "the skeleton's decision names /agencies");
    assert.ok(profile.citations && profile.citations.total.n >= 1);
    for (const a of profile.access) assert.equal(a.robots.state, "unknown");
    if (profile.crawl) {
      const sum = profile.activity.reduce((s: number, x: { total: { v: number } }) => s + x.total.v, 0);
      assert.equal(sum, profile.crawl.requests);
    }
  });

  test("a logs page's profile: refusals per crawler, last fetch as a day", async () => {
    const pageId = (await ok("/internal/pages/find", { userId: a.user, siteId: logs.siteId, url: `https://www.crawl-logs-${run}.test/listing/acme?utm_source=x` })).pageId;
    assert.ok(pageId);
    const profile = typed("profile_logs", "PageProfile", await ok("/internal/pages/profile", { userId: a.user, siteId: logs.siteId, pageId, range, compare: null, filters: [] }));
    const gptbot = profile.access.find((x: { crawler: { id: string } }) => x.crawler.id === "openai.gptbot");
    assert.equal(gptbot.refused.status, 403);
    assert.ok(gptbot.refused.requests >= 1);
    assert.match(profile.lastFetch[0].at, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(profile.activity[0].source, "logs");
    assert.equal(profile.citations, null);
  });

  test("find: unknown and off-site URLs are null, never created; a page of another site is a 404", async () => {
    assert.equal((await ok("/internal/pages/find", { userId: a.user, siteId: logs.siteId, url: "/never-seen" })).pageId, null);
    assert.equal((await ok("/internal/pages/find", { userId: a.user, siteId: logs.siteId, url: "https://elsewhere.example/x" })).pageId, null);
    const { rows } = await owner.query("select 1 from core.pages where site_id = $1 and path = '/never-seen'", [logs.siteId]);
    assert.equal(rows.length, 0);
    const other = (await ok("/internal/pages/find", { userId: a.user, siteId: cf.siteId, url: "/agencies" })).pageId;
    assert.equal((await post("/internal/pages/profile", { userId: a.user, siteId: logs.siteId, pageId: other, range, compare: null, filters: [] })).status, 404);
  });
});

describe("MCP crawler tools", () => {
  test("get_crawler_activity reads a logs site's logs, and agrees with the query API", async () => {
    const { token } = await ok("/internal/access-tokens/create", { userId: a.user, name: `crawl ${run}` });
    const client = new Client({ name: "crawl-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    try {
      const result = (await client.callTool({ name: "get_crawler_activity", arguments: { site: logs.host, range: `${range.from}..${range.to}` } })) as {
        isError?: boolean;
        structuredContent?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
        content?: Array<{ text?: string }>;
      };
      assert.ok(!result.isError, result.content?.[0]?.text);
      const out = result.structuredContent;
      assert.equal(out.source.id, "logs");
      assert.equal(out.source.provenance, "measured");
      const total = (await ok("/internal/analytics/query", query(logs.siteId, {}))).series[0].total.v;
      assert.equal(out.totals.requests, total);
    } finally {
      await client.close();
    }
  });
});

describe("tenancy", () => {
  test("B reaches none of A's crawlers or pages through any endpoint", async () => {
    const pageId = (await ok("/internal/pages/find", { userId: a.user, siteId: logs.siteId, url: "/listing/acme" })).pageId;
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["/internal/crawlers", { siteId: logs.siteId, range, compare: null, filters: [] }],
      ["/internal/pages/query", { ...pagesQuery(logs.siteId), userId: b.user }],
      ["/internal/pages/profile", { siteId: logs.siteId, pageId, range, compare: null, filters: [] }],
      ["/internal/pages/find", { siteId: logs.siteId, url: "/listing/acme" }],
      ["/internal/analytics/query", { ...query(logs.siteId, { breakdown: ["crawler"] }), userId: b.user }],
    ];
    for (const [path, body] of attempts) {
      const reply = await post(path, { userId: b.user, ...body, ...(body.userId ? { userId: b.user } : {}) });
      assert.equal(reply.status, 404, `${path}: ${JSON.stringify(reply.body)}`);
    }
    // A's page id under B's own site is no page of B's.
    assert.equal((await post("/internal/pages/profile", { userId: b.user, siteId: b.site, pageId, range, compare: null, filters: [] })).status, 404);
  });
});

describe("contract", () => {
  test("every answer type-checks against lib/data/types.ts", () => {
    assert.ok(answers.length >= 9);
    const { file, diagnostics } = compileAgainstUi(answers);
    assert.deepEqual(diagnostics, [], `JSON that doesn't fit lib/data/types.ts (${file})`);
  });
});
