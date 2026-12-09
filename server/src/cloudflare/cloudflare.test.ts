// Fixtures are built from the response shapes in Cloudflare's docs (checked
// 2026-10-19); no real zone was available. The smoke script runs against one.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildCrawlerQuery, crawlerDailyRows, gqlLiteral, planWindows, pullAiCrawlerRequests } from "./ai-crawlers.ts";
import { CloudflareError, createCloudflareClient, slidingWindowLimiter, type RawResponse } from "./client.ts";
import { inspectToken, listZones } from "./token.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const ZONE = "023e105f4ecef8ad9ca31a8372d0c353";

type Seen = { url: string; body: string | null; auth: string | null };
type Route = (url: URL, body: string | null) => { status?: number; body: string; headers?: Record<string, string> } | undefined;

/** A fetch that answers from fixtures and records what was asked. */
function fakeCloudflare(route: Route) {
  const seen: Seen[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? init.body : null;
    seen.push({ url: url.toString(), body, auth: new Headers(init?.headers).get("authorization") });
    const answer = route(url, body) ?? { status: 404, body: JSON.stringify({ success: false, errors: [{ code: 7003, message: "No route" }] }) };
    return new Response(answer.body, { status: answer.status ?? 200, headers: { "content-type": "application/json", ...answer.headers } });
  }) as typeof fetch;
  return { fn, seen };
}

const noLimit = { acquire: async () => {} };
const client = (route: Route, extra: { onResponse?: (r: RawResponse) => void; sleep?: (ms: number) => Promise<void> } = {}) => {
  const fake = fakeCloudflare(route);
  return { ...fake, client: createCloudflareClient({ token: "cfut_test", fetch: fake.fn, limiter: noLimit, ...extra }) };
};

const query = (body: string | null) => (body ? (JSON.parse(body) as { query: string }).query : "");

test("zones: every page, mapped to what we keep", async () => {
  const { client: cf, seen } = client((url) => (url.pathname.endsWith("/zones") ? { body: fixture(`zones-page-${url.searchParams.get("page")}.json`) } : undefined));
  const zones = await listZones(cf);
  assert.deepEqual(zones, [
    { id: ZONE, name: "tallyboard.com", status: "active", paused: false, accountId: "01a7362d577a6c3019a474fd6f485823", accountName: "Tallyboard Ltd", plan: "free" },
    { id: "353c0d2a8372a13c9daf8ecef4f501e3", name: "tallyboard.io", status: "pending", paused: true, accountId: "01a7362d577a6c3019a474fd6f485823", accountName: "Tallyboard Ltd", plan: "pro" },
  ]);
  assert.deepEqual(seen.map((s) => new URL(s.url).search), ["?page=1&per_page=50", "?page=2&per_page=50"]);
  assert.equal(seen[0]?.auth, "Bearer cfut_test");
});

const tokenRoutes = (graphql: () => { status?: number; body: string }): Route => (url) => {
  if (url.pathname.endsWith("/zones")) return { body: fixture(`zones-page-${url.searchParams.get("page")}.json`) };
  if (url.pathname.endsWith("/tokens/verify")) return { body: fixture("token-verify.json") };
  if (url.pathname.endsWith("/graphql")) return graphql();
  return undefined;
};

test("inspecting a token: verified, Zone Read and Analytics Read, with the plan's limits", async () => {
  const { client: cf, seen } = client(tokenRoutes(() => ({ body: fixture("settings.json") })));
  const result = await inspectToken(cf, "cfut_test", { zoneId: ZONE });
  assert.deepEqual(result.token, { id: "f267e341f3dd4697bd3b9f71dd96247f", status: "active", expiresOn: "2027-10-01T00:00:00Z", notBefore: "2026-10-01T00:00:00Z", kind: "user" });
  assert.deepEqual(result.permissions, { zoneRead: true, analyticsRead: true });
  assert.equal(result.zones.length, 2);
  assert.deepEqual({ ...result.zone?.limits, availableFields: [] }, {
    enabled: true,
    notOlderThanSeconds: 2678400,
    maxDurationSeconds: 2592000,
    maxPageSize: 10000,
    maxNumberOfFields: 30,
    availableFields: [],
  });
  assert.ok(seen.some((s) => s.url.endsWith("/user/tokens/verify")));
});

test("an account token is verified under its account; missing Analytics Read is reported, not thrown", async () => {
  const { client: cf, seen } = client(tokenRoutes(() => ({ status: 403, body: fixture("error-not-authorized.json") })));
  const result = await inspectToken(cf, "cfat_test", { zoneId: ZONE });
  assert.ok(seen.some((s) => s.url.endsWith("/accounts/01a7362d577a6c3019a474fd6f485823/tokens/verify")));
  assert.equal(result.token?.kind, "account");
  assert.deepEqual(result.permissions, { zoneRead: true, analyticsRead: false });
  assert.match(result.zone?.error ?? "", /not authorized/);
});

test("a rejected token throws an auth error, wrong (401) or malformed (400)", async () => {
  // rest-unauthorized, rest-malformed-token and graphql-*-token are real answers, recorded 2026-10-19.
  const { client: cf } = client(() => ({ status: 401, body: fixture("rest-unauthorized.json") }));
  await assert.rejects(inspectToken(cf, "cfut_bad"), (err: unknown) => err instanceof CloudflareError && err.kind === "auth" && /Invalid API Token \(1000\)/.test(err.message));
  const { client: malformed } = client(() => ({ status: 400, body: fixture("rest-malformed-token.json") }));
  await assert.rejects(listZones(malformed), (err: unknown) => err instanceof CloudflareError && err.kind === "auth");
  for (const [status, file] of [[400, "graphql-malformed-token.json"], [401, "graphql-invalid-token.json"]] as const) {
    const { client: gql } = client(() => ({ status, body: fixture(file) }));
    await assert.rejects(gql.graphql("{ x }"), (err: unknown) => err instanceof CloudflareError && err.kind === "auth", file);
  }
});

test("windows: split at UTC midnight, clipped to the plan's history", () => {
  const now = new Date("2026-10-19T06:30:00Z");
  const oldest = new Date(now.getTime() - 2678400 * 1000 + 10 * 60_000);
  const windows = planWindows(oldest, now, 2592000);
  assert.equal(windows.length, 32);
  assert.deepEqual(oldest, new Date("2026-09-18T06:40:00Z"));
  assert.deepEqual(windows[0], { from: oldest, to: new Date("2026-09-19T00:00:00Z"), partialDay: true });
  assert.deepEqual(windows[1], { from: new Date("2026-09-19T00:00:00Z"), to: new Date("2026-09-20T00:00:00Z"), partialDay: false });
  assert.deepEqual(windows.at(-1), { from: new Date("2026-10-19T00:00:00Z"), to: now, partialDay: true });
  // A plan whose window is shorter than a day gets shorter pieces.
  assert.equal(planWindows(new Date("2026-10-18T00:00:00Z"), new Date("2026-10-19T00:00:00Z"), 6 * 3600).length, 4);
});

test("the query: eyeball traffic, an OR of UA tokens, ordered by every key, keyset cursor", () => {
  const q = buildCrawlerQuery({
    grain: "day",
    from: new Date("2026-10-18T00:00:00Z"),
    to: new Date("2026-10-19T00:00:00Z"),
    tokens: ["GPTBot", "ClaudeBot"],
    limit: 10000,
    after: { date: "2026-10-18", clientRequestHTTPHost: "a.com", clientRequestPath: '/say-"hi"', userAgent: "GPTBot", edgeResponseStatus: 200 },
    confidence: true,
  });
  assert.match(q, /datetime_geq: "2026-10-18T00:00:00Z", datetime_lt: "2026-10-19T00:00:00Z", requestSource: "eyeball"/);
  assert.match(q, /\{OR: \[\{userAgent_like: "%GPTBot%"\}, \{userAgent_like: "%ClaudeBot%"\}\]\}/);
  assert.match(q, /orderBy: \[date_ASC, clientRequestHTTPHost_ASC, clientRequestPath_ASC, userAgent_ASC, edgeResponseStatus_ASC\]/);
  assert.match(q, /\{date: "2026-10-18", clientRequestHTTPHost: "a.com", clientRequestPath: "\/say-\\"hi\\"", userAgent: "GPTBot", edgeResponseStatus_gt: 200\}/);
  assert.match(q, /\{date_gt: "2026-10-18"\}/);
  assert.match(q, /confidence\(level: 0\.95\) \{ count \{ estimate lower upper sampleSize \} \}/);
  assert.equal(gqlLiteral({ a: [1, "x", true] }), '{a: [1, "x", true]}');
});

/** Answers the crawler queries of a two-window pull at page size 3. */
const pullRoutes = (pageSize: number, onQuery: (q: string) => void = () => {}): Route => (url, body) => {
  if (!url.pathname.endsWith("/graphql")) return undefined;
  const q = query(body);
  onQuery(q);
  if (q.includes("settings")) {
    const settings = JSON.parse(fixture("settings.json"));
    settings.data.viewer.zones[0].settings.httpRequestsAdaptiveGroups.maxPageSize = pageSize;
    return { body: JSON.stringify(settings) };
  }
  if (q.includes('datetime_geq: "2026-10-19T00:00:00Z"')) return { body: fixture("crawlers-2026-10-19.json") };
  if (q.includes("clientRequestPath_gt")) return { body: fixture("crawlers-2026-10-18-page-2.json") };
  return { body: fixture("crawlers-2026-10-18-page-1.json") };
};

test("a pull: pages through each day and returns reported rows per path, user agent and status", async () => {
  const queries: string[] = [];
  const raw: RawResponse[] = [];
  const { client: cf } = client(pullRoutes(3, (q) => queries.push(q)), { onResponse: (r) => raw.push(r) });
  const pull = await pullAiCrawlerRequests(cf, { zoneId: ZONE, from: new Date("2026-10-18T00:00:00Z"), now: new Date("2026-10-19T06:30:00Z") });

  assert.equal(pull.queries, 3);
  assert.equal(raw.length, 4);
  assert.ok(raw.every((r) => r.sha256.length === 64 && r.status === 200));
  // The second page starts after the last row of the first.
  assert.match(queries[2]!, /clientRequestHTTPHost: "tallyboard.com", clientRequestPath_gt: "\/agencies\/"/);
  assert.deepEqual(pull.windows, [
    { from: "2026-10-18T00:00:00.000Z", to: "2026-10-19T00:00:00.000Z", partialDay: false, pages: 2, groups: 5, complete: true },
    { from: "2026-10-19T00:00:00.000Z", to: "2026-10-19T06:30:00.000Z", partialDay: true, pages: 1, groups: 1, complete: true },
  ]);
  assert.deepEqual(pull.unclassified, [{ userAgent: "MyGPTBotClone/0.1", requests: 4 }]);

  assert.deepEqual(
    pull.rows.map((r) => [r.date, r.host, r.path, r.crawlerId, r.purpose, r.status, r.requests, r.sampleInterval, r.qualifiers.join(",")]),
    [
      ["2026-10-18", "tallyboard.com", "/", "google.googlebot", "search_index", 200, 412, 1, ""],
      ["2026-10-18", "tallyboard.com", "/", "google.googlebot", "search_index", 200, 230, 10, "provider_sampled"],
      ["2026-10-18", "tallyboard.com", "/agencies/", "openai.gptbot", "training", 200, 57, 1, ""],
      ["2026-10-18", "tallyboard.com", "/pricing", "anthropic.claudebot", "training", 403, 9, 1, ""],
      ["2026-10-19", "www.tallyboard.com", "/agencies/", "openai.chatgpt-user", "user_fetch", 200, 3, 1, ""],
    ],
  );
  const sampled = pull.rows[1]!;
  assert.equal(sampled.source, "cloudflare");
  assert.equal(sampled.provenance, "reported");
  assert.equal(sampled.verification, "unverified");
  assert.deepEqual(sampled.confidence, { level: 0.95, estimate: 230, lower: 152.4, upper: 307.6, sampleSize: 23 });
  assert.equal(sampled.hour, null);
});

test("per-crawler daily rows sum the user-agent variants", async () => {
  const { client: cf } = client(pullRoutes(3));
  const pull = await pullAiCrawlerRequests(cf, { zoneId: ZONE, from: new Date("2026-10-18T00:00:00Z"), now: new Date("2026-10-19T06:30:00Z") });
  const days = crawlerDailyRows(pull.rows);
  assert.equal(days.length, 4);
  const googlebot = days[0]!;
  assert.deepEqual(
    { path: googlebot.path, crawlerId: googlebot.crawlerId, requests: googlebot.requests, sampleInterval: googlebot.sampleInterval, qualifiers: googlebot.qualifiers, provenance: googlebot.provenance },
    { path: "/", crawlerId: "google.googlebot", requests: 642, sampleInterval: 10, qualifiers: ["provider_sampled"], provenance: "reported" },
  );
  assert.equal(googlebot.confidence?.estimate, 642);
  assert.ok(Math.abs(googlebot.confidence!.lower - (642 - 77.6)) < 1e-9);
  assert.equal(googlebot.confidence?.sampleSize, 435);
});

test("paging stops at maxPagesPerWindow and says the window is incomplete", async () => {
  const { client: cf } = client(pullRoutes(3));
  const pull = await pullAiCrawlerRequests(cf, { zoneId: ZONE, from: new Date("2026-10-18T00:00:00Z"), to: new Date("2026-10-19T00:00:00Z"), now: new Date("2026-10-19T06:30:00Z"), maxPagesPerWindow: 1 });
  assert.deepEqual(pull.windows.map((w) => [w.pages, w.complete]), [[1, false]]);
});

test("a plan that refuses confidence() is pulled without intervals", async () => {
  let refused = 0;
  const route: Route = (url, body) => {
    const q = query(body);
    if (q.includes("confidence(")) {
      refused += 1;
      return { status: 400, body: JSON.stringify({ data: null, errors: [{ message: "unknown field \"confidence\"" }] }) };
    }
    return pullRoutes(10)(url, body);
  };
  const { client: cf } = client(route);
  const pull = await pullAiCrawlerRequests(cf, { zoneId: ZONE, from: new Date("2026-10-19T00:00:00Z"), now: new Date("2026-10-19T06:30:00Z") });
  assert.equal(refused, 1);
  assert.equal(pull.confidence, false);
  assert.equal(pull.rows.length, 1);
});

test("GraphQL errors map to kinds; transient ones are retried", async () => {
  const fail = (status: number, file: string) => client(() => ({ status, body: fixture(file) })).client;
  await assert.rejects(fail(400, "error-too-old.json").graphql("{ viewer { zones { x } } }"), (e: unknown) => e instanceof CloudflareError && e.kind === "plan_limit");
  await assert.rejects(fail(200, "error-too-old.json").graphql("{ x }"), (e: unknown) => e instanceof CloudflareError && e.kind === "plan_limit");
  await assert.rejects(fail(429, "error-rate-limited.json").graphql("{ x }"), (e: unknown) => e instanceof CloudflareError && e.kind === "rate_limited" && e.retryAfterMs === 300_000);
  await assert.rejects(fail(403, "error-not-authorized.json").graphql("{ x }"), (e: unknown) => e instanceof CloudflareError && e.kind === "permission");

  let calls = 0;
  const waits: number[] = [];
  const { client: flaky } = client(
    () => (++calls < 3 ? { status: 503, body: JSON.stringify({ data: null, errors: [{ message: "too many queries in progress, please try again later" }] }) } : { body: fixture("settings.json") }),
    { sleep: async (ms) => void waits.push(ms) },
  );
  await flaky.graphql("{ x }");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1000, 4000]);
});

test("the limiter allows N calls per window, then waits for the oldest to age out", async () => {
  let now = 0;
  const slept: number[] = [];
  const limiter = slidingWindowLimiter(2, 1000, { now: () => now, sleep: async (ms) => void (slept.push(ms), (now += ms)) });
  await limiter.acquire();
  now = 100;
  await limiter.acquire();
  now = 200;
  await limiter.acquire();
  assert.deepEqual(slept, [800]);
  assert.equal(now, 1000);
});
