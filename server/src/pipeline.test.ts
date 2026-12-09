// The walking skeleton end to end against the workspace's Postgres, on the
// recorded fixtures (testing/fixtures.ts), with the queue drained in this
// process: a Cloudflare connection and its backfill, a prompt run, rollups
// by dirty window, the query API, and decisions with their evidence. Checks
// what must hold whatever the data: idempotent jobs, rollups that match a
// rebuild, a token that never leaves the vault, honest gaps and labels.
// Run: npm run test -w server (Postgres up and migrated).

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { inspect } from "node:util";
import { after, before, describe, test } from "node:test";
import { addDays, todayIn } from "./api/dates.ts";
import { closeDb } from "./db.ts";
import { assess } from "./decisions/evidence.ts";
import { enqueue, stopJobs } from "./jobs/boss.ts";
import { setTransports } from "./providers.ts";
import { rebuildSite } from "./rollups/run.ts";
import { inTenant } from "./tenant.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { FIXTURE_TOKEN, FIXTURE_ZONE_ID, fakeCloudflare, fakeOpenAi } from "./testing/fixtures.ts";
import { fixtureEnvironment, runJobs, startHarness, walkingSkeleton, type Harness, type Skeleton } from "./testing/harness.ts";

const dir = fixtureEnvironment();
let h: Harness;
let user = "";
let sk: Skeleton;
const orgs: string[] = [];

// Everything printed while the tests run, to check the token never is.
const printed: string[] = [];
const originals = { log: console.log, warn: console.warn, error: console.error };

before(async () => {
  for (const level of ["log", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => {
      printed.push(args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 6 }))).join(" "));
    };
  }
  h = await startHarness();
  user = await h.newUser("pipeline");
  sk = await walkingSkeleton(h, user, `tallyboard-${h.run}.test`, { samples: 2 });
  orgs.push(sk.organizationId);
});

// Whatever failed before, close everything, or the process never exits.
after(async () => {
  Object.assign(console, originals);
  try {
    if (h) await deleteOrganizations(h.owner, orgs);
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const scope = () => ({ organizationIds: [], clientIds: [sk.clientId] });
const rows = async (sql: string, params: unknown[] = []) => (await h.owner.query(sql, params)).rows;
const scalar = async (sql: string, params: unknown[] = []) => Object.values((await h.owner.query(sql, params)).rows[0] ?? {})[0];

describe("Cloudflare connection", () => {
  test("a wrong token is refused and nothing is stored", async () => {
    const reply = await h.post("/internal/connections/cloudflare/create", { userId: user, siteId: sk.siteId, token: "cfut_this_token_is_not_the_fixture_one" });
    assert.equal(reply.status, 400);
    assert.equal(reply.body.error.code, "token_rejected");
    assert.equal(await scalar("select count(*)::int from core.connections where site_id = $1", [sk.siteId]), 1);
  });

  test("the zone must serve the site, and the token must read its analytics", async () => {
    setTransports({ cloudflare: fakeCloudflare("someone-else.test"), openai: fakeOpenAi(sk.host) });
    try {
      const created = await h.ok("/internal/connections/cloudflare/create", { userId: user, siteId: sk.siteId, token: FIXTURE_TOKEN });
      assert.equal(created.suggestedZoneId, null);
      const mismatch = await h.post("/internal/connections/cloudflare/attach-zone", { userId: user, connectionId: created.connection.id, zoneId: FIXTURE_ZONE_ID });
      assert.equal(mismatch.status, 400);
      assert.equal(mismatch.body.error.code, "zone_mismatch");
      setTransports({ cloudflare: fakeCloudflare(sk.host, { analyticsRead: false }), openai: fakeOpenAi(sk.host) });
      const noAnalytics = await h.post("/internal/connections/cloudflare/attach-zone", { userId: user, connectionId: created.connection.id, zoneId: FIXTURE_ZONE_ID });
      assert.equal(noAnalytics.status, 400);
      assert.equal(noAnalytics.body.error.code, "insufficient_scope");
      // The same zone can't be live twice on one site.
      setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host) });
      const twice = await h.post("/internal/connections/cloudflare/attach-zone", { userId: user, connectionId: created.connection.id, zoneId: FIXTURE_ZONE_ID });
      assert.equal(twice.status, 409);
      await h.owner.query("update core.connections set disconnected_at = now() where connection_id = $1", [created.connection.id]);
    } finally {
      setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host) });
    }
  });

  test("the backfill pulled every day of the plan's history, and the connection is healthy", async () => {
    const { connections } = await h.ok("/internal/connections/list", { userId: user, siteId: sk.siteId });
    const live = connections.find((c: { id: string }) => c.id === sk.connectionId);
    assert.equal(live.status, "healthy");
    // One window per UTC day the history touches: 32, or 31 when its start
    // (the next whole hour, 31 days back) lands on a UTC midnight, which it does
    // when the backfill runs between 22:30 and 23:30 UTC.
    const total = live.backfill.windowsTotal;
    assert.ok(total === 31 || total === 32, `windowsTotal ${total}`);
    assert.deepEqual({ ...live.backfill }, { status: "succeeded", windowsTotal: total, windowsDone: total, windowsFailed: 0, percent: 100 });
    assert.equal(live.tokenLast4, FIXTURE_TOKEN.slice(-4));
    assert.equal(await scalar("select count(*)::int from ops.sync_windows where connection_id = $1 and status = 'done'", [sk.connectionId]), total);
    // 5 classified fixture rows a day; the "MyGPTBotClone" row isn't a known crawler.
    // 31 days of history from a whole hour is 30 whole UTC days plus two partial
    // ones, whose share of rows depends on the hour the test runs: 30 days is the floor.
    assert.ok(Number(await scalar("select count(*) from facts.cloudflare_rows where connection_id = $1", [sk.connectionId])) >= 30 * 5);
    assert.equal(await scalar("select count(*)::int from facts.cloudflare_rows where connection_id = $1 and user_agent like 'MyGPTBotClone%'", [sk.connectionId]), 0);
    // Pages, as url_norm@1 made them: www merged into the apex, the trailing slash dropped.
    const pages = (await rows("select path from core.pages where site_id = $1 and first_seen_source = 'cloudflare' order by path", [sk.siteId])).map((r) => r.path);
    assert.deepEqual(pages, ["/", "/agencies", "/pricing"]);
  });

  test("the token is only in the vault: never printed, returned, queued or stored in the clear", async () => {
    const everywhere = [
      printed.join("\n"),
      JSON.stringify(await rows("select * from core.connections where site_id = $1", [sk.siteId])),
      JSON.stringify(await rows("select data from pgboss.job where data ->> 'clientId' = $1", [sk.clientId])),
      JSON.stringify(await rows("select request_url, request_body from raw.connector_pulls where client_id = $1", [sk.clientId])),
      JSON.stringify(await h.ok("/internal/connections/list", { userId: user, siteId: sk.siteId })),
    ];
    for (const text of everywhere) assert.ok(!text.includes(FIXTURE_TOKEN));
    const secret = await rows("select ciphertext, wrapped_dek from vault.connection_secrets where connection_id = $1", [sk.connectionId]);
    assert.equal(secret.length, 1);
    assert.ok(!Buffer.from(secret[0].ciphertext).toString("latin1").includes(FIXTURE_TOKEN));
    // Nor in object storage (raw responses never carry the request's headers).
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    for (const file of walk(join(dir, "blobs"))) assert.ok(!gunzipSync(readFileSync(file)).toString("utf8").includes(FIXTURE_TOKEN), file);
  });

  test("pulling a window again changes nothing: no duplicate facts, raw records or rollups", async () => {
    const counts = () =>
      Promise.all([
        scalar("select count(*)::int from facts.cloudflare_rows where client_id = $1", [sk.clientId]),
        // The oldest and newest windows move with the clock (history starts 31 days ago, today ends now): leave them out.
        scalar(
          `select count(*)::int from raw.connector_pulls where client_id = $1
            and window_from > (select min(window_from) from ops.sync_windows where connection_id = $2)
            and window_from < (select max(window_from) from ops.sync_windows where connection_id = $2)`,
          [sk.clientId, sk.connectionId],
        ),
        scalar("select coalesce(sum(requests), 0)::int from rollup.crawl_page_day where client_id = $1", [sk.clientId]),
        scalar("select count(*)::int from rollup.crawl_page_day where client_id = $1", [sk.clientId]),
      ]);
    const beforeCounts = await counts();
    const window = (await rows("select window_from, window_to from ops.sync_windows where connection_id = $1 order by window_from desc offset 3 limit 2", [sk.connectionId]));
    await inTenant(scope(), async (tx) => {
      for (const w of window) {
        await enqueue(tx, "cf.pull", { clientId: sk.clientId, connectionId: sk.connectionId, syncRunId: null, from: w.window_from.toISOString(), to: w.window_to.toISOString() });
      }
      // and the whole backfill once more
      await enqueue(tx, "cf.backfill", { clientId: sk.clientId, connectionId: sk.connectionId });
    });
    await runJobs();
    assert.deepEqual(await counts(), beforeCounts);
  });
});

describe("rollups", () => {
  const snapshot = async (table: string) =>
    (await rows(`select * from ${table} where client_id = $1`, [sk.clientId]))
      .map((r) => JSON.stringify({ ...r, computed_at: undefined }))
      .sort();

  test("dirty-window recomputes match a from-scratch rebuild", async () => {
    const tables = ["rollup.crawl_page_day", "rollup.source_coverage_day", "rollup.answer_day", "rollup.citation_page_day"];
    const incremental = await Promise.all(tables.map(snapshot));
    await rebuildSite(sk.clientId, sk.siteId, "cloudflare");
    await rebuildSite(sk.clientId, sk.siteId, "prompt_runs");
    const rebuilt = await Promise.all(tables.map(snapshot));
    tables.forEach((t, i) => assert.deepEqual(rebuilt[i], incremental[i], t));
    assert.equal(await scalar("select count(*)::int from ops.dirty_windows where client_id = $1", [sk.clientId]), 0);
  });

  test("the crawler rollup adds up to the facts, per local day", async () => {
    const fromFacts = await rows(
      `select (f.hour at time zone 'Europe/Madrid')::date::text as day, sum(f.requests)::int as n
         from facts.cloudflare_rows f where f.client_id = $1 group by 1 order by 1`,
      [sk.clientId],
    );
    const fromRollup = await rows("select day::text, sum(requests)::int as n from rollup.crawl_page_day where client_id = $1 group by 1 order by 1", [sk.clientId]);
    assert.deepEqual(fromRollup, fromFacts);
  });

  test("days Cloudflare covered are final and today's is partial", async () => {
    const all = await rows("select day::text, state from rollup.source_coverage_day where client_id = $1 order by day", [sk.clientId]);
    // Right after local midnight today has no pulled hour yet (a gap or no row),
    // and yesterday stays partial until an hour after it closed (Cloudflare's
    // late rows). So the newest day with data is today, or yesterday in that
    // first hour; it's partial either way.
    const coverage = all.filter((c) => c.state !== "gap");
    const today = todayIn("Europe/Madrid");
    const newest = coverage.at(-1);
    assert.ok([today, addDays(today, -1)].includes(newest.day), `newest covered day ${newest.day}, today ${today}`);
    assert.equal(newest.state, "partial");
    // The oldest day is partial unless history happens to start at local midnight.
    assert.ok(["partial", "final"].includes(coverage[0].state));
    // Every day in between is final, except yesterday while it settles.
    const between = coverage.slice(1, -1).filter((c) => !(c.day === addDays(today, -1) && c.state === "partial"));
    assert.ok(between.every((c) => c.state === "final"), JSON.stringify(coverage.slice(1, -1).filter((c) => c.state !== "final")));
    assert.ok(coverage.length >= 31);
  });
});

describe("prompt runs", () => {
  test("a run stores its envelope, attempt and facts; own citations become pages", async () => {
    const runs = await rows("select run_id, status, attempts, cost_usd from core.runs where run_batch_id = $1", [sk.runBatchId]);
    assert.equal(runs.length, 2);
    for (const r of runs) {
      assert.equal(r.status, "succeeded");
      assert.equal(r.attempts, 1);
      assert.ok(Number(r.cost_usd) > 0);
    }
    const attempts = await rows("select * from raw.run_attempts where client_id = $1", [sk.clientId]);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].model_reported, "gpt-6-luna");
    assert.equal(attempts[0].search_calls, 2);
    const own = await rows(
      `select c.kind, p.path from facts.citations c join core.pages p on p.page_id = c.page_id
        where c.client_id = $1 and c.run_id = $2 order by c.kind`,
      [sk.clientId, runs[0].run_id],
    );
    assert.ok(own.some((c) => c.kind === "cited" && c.path === "/agencies"), JSON.stringify(own));
    const mentions = await rows("select entity_kind, entity_id, status from facts.mentions where client_id = $1 and run_id = $2", [sk.clientId, runs[0].run_id]);
    assert.ok(mentions.some((m) => m.entity_kind === "brand" && m.status === "mentioned"));
    assert.ok(mentions.some((m) => m.entity_kind === "competitor" && m.entity_id === "competitor-1"));
    const day = await rows("select runs, mentioned, cited, own_citations, searched from rollup.answer_day where client_id = $1", [sk.clientId]);
    assert.deepEqual(day, [{ runs: 2, mentioned: 2, cited: 2, own_citations: Number(day[0].own_citations), searched: 2 }]);
    assert.ok(day[0]!.own_citations >= 2);
    // The budget was charged what the attempts cost.
    const budget = await rows("select spent_usd, reserved_usd from core.client_budgets where client_id = $1", [sk.clientId]);
    assert.equal(Number(budget[0].reserved_usd), 0);
    assert.ok(Math.abs(Number(budget[0].spent_usd) - runs.reduce((s, r) => s + Number(r.cost_usd), 0)) < 1e-6);
  });

  test("running a finished run's jobs again calls nobody and duplicates nothing", async () => {
    const calls: string[] = [];
    setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host, { calls }) });
    const counts = () =>
      Promise.all(
        ["raw.run_attempts", "facts.responses", "facts.citations", "facts.mentions", "facts.mention_occurrences"].map((t) =>
          scalar(`select count(*)::int from ${t} where client_id = $1`, [sk.clientId]),
        ),
      );
    const beforeCounts = await counts();
    const runs = await rows("select run_id, scheduled_for from core.runs where run_batch_id = $1", [sk.runBatchId]);
    await inTenant(scope(), async (tx) => {
      for (const r of runs) {
        const data = { clientId: sk.clientId, runId: r.run_id, scheduledFor: r.scheduled_for.toISOString() };
        await enqueue(tx, "runs.execute", data);
        await enqueue(tx, "answers.analyze", data);
      }
    });
    await runJobs();
    assert.deepEqual(calls, []);
    assert.deepEqual(await counts(), beforeCounts);
  });

  test("a 429 is retried after its wait, as the same run, and counted once", async () => {
    const calls: string[] = [];
    setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host, { failFirst: 1, calls }) });
    const { prompts } = await h.ok("/internal/prompts/list", { userId: user, siteId: sk.siteId });
    const { batch } = await h.ok("/internal/prompts/run-now", { userId: user, siteId: sk.siteId, promptIds: [prompts[0].id] });
    await runJobs();
    const [run] = await rows("select run_id, status, attempts from core.runs where run_batch_id = $1", [batch.id]);
    assert.deepEqual({ status: run.status, attempts: run.attempts }, { status: "queued", attempts: 1 });
    // The retry waits at least Retry-After; let it be due now.
    const waiting = await scalar("select count(*)::int from pgboss.job where data ->> 'runId' = $1 and start_after > now()", [run.run_id]);
    assert.equal(waiting, 1);
    await h.owner.query("update pgboss.job set start_after = now() where data ->> 'runId' = $1 and state in ('created', 'retry')", [run.run_id]);
    await runJobs();
    const [done] = await rows("select status, attempts from core.runs where run_id = $1", [run.run_id]);
    assert.deepEqual({ ...done }, { status: "succeeded", attempts: 2 });
    const attempts = await rows("select attempt, outcome, http_status, retryable from raw.run_attempts where run_id = $1 order by attempt", [run.run_id]);
    assert.deepEqual(attempts.map((a) => [a.attempt, a.outcome, a.http_status, a.retryable]), [[1, "failed", 429, true], [2, "succeeded", 200, false]]);
    assert.equal(calls.length, 2);
    assert.equal(await scalar("select count(*)::int from facts.responses where run_id = $1", [run.run_id]), 1);
  });

  test("past the monthly cap a run fails as budget_exhausted without calling the provider", async () => {
    const calls: string[] = [];
    setTransports({ cloudflare: fakeCloudflare(sk.host), openai: fakeOpenAi(sk.host, { calls }) });
    await h.owner.query("update core.client_budgets set cap_usd = spent_usd where client_id = $1", [sk.clientId]);
    try {
      const { batch } = await h.ok("/internal/prompts/run-now", { userId: user, siteId: sk.siteId });
      await runJobs();
      const [run] = await rows("select status, error_code from core.runs where run_batch_id = $1", [batch.id]);
      assert.deepEqual({ ...run }, { status: "failed", error_code: "budget_exhausted" });
      assert.deepEqual(calls, []);
      const caps = await h.ok("/internal/sites/capabilities", { userId: user, siteId: sk.siteId });
      assert.equal(caps.sources.find((s: { source: string }) => s.source === "prompt_runs").status, "budget_exhausted");
      // Failed runs stay out of the denominator.
      const [day] = await rows("select sum(runs)::int as runs, sum(runs_budget)::int as budget from rollup.answer_day where client_id = $1", [sk.clientId]);
      assert.deepEqual({ ...day }, { runs: 3, budget: 1 });
    } finally {
      await h.owner.query("update core.client_budgets set cap_usd = 25 where client_id = $1", [sk.clientId]);
    }
  });
});

describe("the query API", () => {
  const range = () => {
    const today = todayIn("Europe/Madrid");
    return { from: addDays(today, -27), to: today, tz: "site" };
  };
  const query = (extra: Record<string, unknown>) =>
    h.ok("/internal/analytics/query", {
      userId: user,
      scope: { siteIds: [sk.siteId] },
      breakdown: [],
      filters: [],
      range: range(),
      compare: { mode: "none" },
      grain: "day",
      ...extra,
    });

  test("crawler series: Cloudflare's reported numbers, with their qualifiers, matching the rollup", async () => {
    const { series, sources } = await query({ metrics: ["crawler_requests", "crawler_urls_unique", "crawler_blocked"] });
    const byMetric = Object.fromEntries(series.map((s: { metric: string }) => [s.metric, s]));
    for (const s of series) {
      assert.equal(s.source, "cloudflare");
      assert.equal(s.provenance, "reported");
      assert.ok(s.qualifiers.includes("unverified_bots_included"));
      assert.deepEqual(s.gaps, []);
      assert.equal(s.points.at(-1).partial, true, "today is still open");
    }
    // Googlebot's row in the fixture was sampled 1 in 10; the refused ClaudeBot requests weren't.
    assert.ok(byMetric.crawler_requests.qualifiers.includes("provider_sampled"));
    assert.ok(!byMetric.crawler_blocked.qualifiers.includes("provider_sampled"));
    const r = range();
    assert.equal(
      byMetric.crawler_requests.total.v,
      Number(await scalar("select sum(requests) from rollup.crawl_page_day where client_id = $1 and day between $2 and $3", [sk.clientId, r.from, r.to])),
    );
    // Pages crawled is distinct over the range, not the sum of the days.
    assert.equal(byMetric.crawler_urls_unique.total.v, 3);
    assert.ok(byMetric.crawler_urls_unique.points.reduce((s: number, p: { v: number }) => s + p.v, 0) > 3);
    assert.ok(byMetric.crawler_blocked.total.v > 0);
    assert.deepEqual(sources.map((s: { source: string }) => s.source), ["cloudflare", "logs"]);
  });

  test("a folder filter applies to crawlers; a device filter is flagged, or the series left out on request", async () => {
    const all = (await query({ metrics: ["crawler_requests"] })).series[0];
    const pricing = (await query({ metrics: ["crawler_requests"], filters: [{ dim: "folder", op: "in", values: ["/pricing/"] }] })).series[0];
    assert.ok(pricing.total.v > 0 && pricing.total.v < all.total.v);
    const notPricing = (await query({ metrics: ["crawler_requests"], filters: [{ dim: "folder", op: "not_in", values: ["/pricing/"] }] })).series[0];
    assert.equal(pricing.total.v + notPricing.total.v, all.total.v);
    const device = await query({ metrics: ["crawler_requests", "mention_rate"], filters: [{ dim: "device", op: "in", values: ["mobile"] }] });
    for (const s of device.series) assert.deepEqual(s.unsupportedFilters, ["device"]);
    assert.equal(device.series[0].total.v, all.total.v);
    const omitted = await query({ metrics: ["crawler_requests"], filters: [{ dim: "device", op: "in", values: ["mobile"] }], unsupported: "omit" });
    assert.deepEqual(omitted.series, []);
  });

  test("breakdown by platform, top N plus All others, and a platform filter", async () => {
    const { series } = await query({ metrics: ["crawler_requests"], breakdown: ["platform"], limit: 1, rest: true });
    assert.equal(series.length, 2);
    assert.equal(series[0].key.platform, "google");
    assert.deepEqual(series[1].key, { __rest__: true, count: 2, members: ["anthropic", "openai"] });
    const total = (await query({ metrics: ["crawler_requests"] })).series[0].total.v;
    assert.equal(series[0].total.v + series[1].total.v, total);
    const openai = await query({ metrics: ["crawler_requests"], breakdown: ["platform"], filters: [{ dim: "platform", op: "in", values: ["openai"] }] });
    assert.deepEqual(openai.series.map((s: { key: { platform: string } }) => s.key.platform), ["openai"]);
    const nothing = await query({ metrics: ["crawler_requests"], filters: [{ dim: "platform", op: "in", values: ["xai"] }] });
    assert.deepEqual(nothing.series, [], "filtered to nothing is no series, not a zero");
  });

  test("rates carry k of n and an interval; traffic metrics need GA4 and return no series", async () => {
    const { series, sources } = await query({ metrics: ["mention_rate", "citation_rate", "runs", "ai_referral_sessions"], compare: { mode: "previous_period" } });
    const mention = series.find((s: { metric: string }) => s.metric === "mention_rate");
    assert.equal(mention.provenance, "sampled");
    assert.deepEqual([mention.total.k, mention.total.n, mention.total.method], [3, 3, "wilson"]);
    assert.ok(mention.total.lo < 1 && mention.total.hi === 1);
    assert.ok(mention.qualifiers.includes("low_n"));
    assert.equal(series.find((s: { metric: string }) => s.metric === "runs").provenance, "measured");
    assert.ok(!series.some((s: { metric: string }) => s.metric === "ai_referral_sessions"));
    assert.equal(sources.find((s: { source: string }) => s.source === "ga4").status, "not_connected");
  });

  test("a range before the source's history has no series, rather than zeros", async () => {
    const { series } = await query({ metrics: ["crawler_requests", "mention_rate"], range: { from: "2025-01-01", to: "2025-01-31", tz: "site" } });
    assert.deepEqual(series, []);
  });
});

describe("decisions and their evidence", () => {
  test("a decision lists with its pages, platforms and label; too little data says so", async () => {
    const list = await h.ok("/internal/rows/decision", { userId: user, siteId: sk.siteId, limit: 10 });
    assert.equal(list[0].id, sk.decisionId);
    assert.deepEqual(list[0].affects, ["/agencies"]);
    assert.equal(list[0].evidence, "insufficient_data");
    assert.equal(list[0].evidenceMetric, "citation_rate");
    const { assessment } = await h.ok("/internal/decisions/get", { userId: user, siteId: sk.siteId, decisionId: sk.decisionId });
    assert.match(assessment.evidenceText, /^There isn't enough data yet to assess this\. We need at least 30 runs/);
  });

  test("on enough data: a step change is correlated, an overlapping decision confounds it, a flat series shows no change", async () => {
    // A second site whose rollups are written directly: 70 days of crawler requests with a step at day -30.
    const { site } = await h.ok("/internal/sites/create", { userId: user, clientId: sk.clientId, primaryHost: `evidence-${h.run}.test` });
    const page = (await h.ok("/internal/pages/upsert", { userId: user, siteId: site.id, url: "/" })).page.id;
    const today = todayIn("Europe/Madrid");
    const write = async (level: (age: number) => number) => {
      await h.owner.query("delete from rollup.crawl_page_day where site_id = $1", [site.id]);
      await h.owner.query("delete from rollup.source_coverage_day where site_id = $1", [site.id]);
      for (let age = 70; age >= 1; age--) {
        const day = addDays(today, -age);
        await h.owner.query(
          `insert into rollup.crawl_page_day (client_id, site_id, day, page_id, crawler_id, platform_id, source, verification, status_class, blocked, requests, sampled, deriver_version)
           values ($1, $2, $3, $4, 'openai.gptbot', 'openai', 'cloudflare', 'unverified', '2xx', false, $5, false, 'test')`,
          [sk.clientId, site.id, day, page, level(age)],
        );
        await h.owner.query(
          "insert into rollup.source_coverage_day (client_id, site_id, source, day, state, deriver_version) values ($1, $2, 'cloudflare', $3, 'final', 'test')",
          [sk.clientId, site.id, day],
        );
      }
    };
    const decision = {
      id: "00000000-0000-7000-8000-000000000001",
      siteId: site.id,
      occurredAt: new Date(`${addDays(today, -32)}T10:00:00Z`),
      endedAt: null,
      categoryId: "crawler_access",
      expectedMetricId: null,
      pageIds: [],
      platforms: [],
    };
    const label = () => inTenant(scope(), (tx) => assess(tx, sk.clientId, "Europe/Madrid", decision, today));
    // Weekday-ish wiggle so the bootstrap has variance.
    const wiggle = (age: number) => [0, 3, -2, 4, -3, 1, -1][age % 7]!;
    await write((age) => (age > 30 ? 40 : 80) + wiggle(age));
    const step = await label();
    assert.equal(step.evidence, "correlated");
    assert.ok(step.observedChange!.pct! > 0.8 && step.estimatedEffect!.lo > 0);
    assert.match(step.evidenceText, /does not show the decision caused it/);
    assert.ok(!/caused it\b(?! )|drove|because of|resulted in|led to/.test(step.evidenceText.replace("does not show the decision caused it", "")));

    await write((age) => 40 + wiggle(age));
    assert.equal((await label()).evidence, "no_detectable_change");

    await write((age) => (age > 30 ? 40 : 80) + wiggle(age));
    await h.ok("/internal/decisions/create", {
      userId: user,
      siteId: site.id,
      title: "Moved to a new CDN",
      category: "technical_seo",
      occurredAt: new Date(`${addDays(today, -40)}T09:00:00Z`).toISOString(),
    });
    const confounded = await label();
    assert.equal(confounded.evidence, "change_confounded");
    assert.deepEqual(confounded.confounders.map((c) => c.note), ["Moved to a new CDN"]);
  });
});
