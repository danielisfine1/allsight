// The Explorer's endpoints (W5-F): the query, filter values, the rows behind
// a point and saved views, against the workspace's own Postgres (npm run
// db:up, npm run db:migrate). A's site has everything: Cloudflare backfilled,
// a prompt run with citations and competitors, server logs (collector events
// and a cPanel archive, so the logs are its crawler source) and two readiness
// fetches. B owns a site of their own and reaches none of A's. Every answer
// type-checks against lib/data/types.ts.
// Run: npm run test -w server

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { handle } from "../app.ts";
import { ownerDatabase } from "../config.ts";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { fixtureEnvironment, walkingSkeleton, type Harness, type Reply, type Skeleton } from "../testing/harness.ts";
import { ingestSkeleton, newSite } from "../testing/ingest.ts";
import { readinessSkeleton } from "../testing/readiness.ts";
import { addDays, todayIn } from "./dates.ts";
import type { ExplorerResponse, ExplorerRows, ExplorerSeries } from "./contract.ts";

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
    `Explorer test ${label}`,
    `explorer-${label}-${run}@test.invalid`,
  ]);
  return rows[0]!.id;
}

const a = { user: "", viewer: "", specialist: "" };
const b = { user: "", org: "", site: "" };
let site: Skeleton;
let empty: { organizationId: string; siteId: string };
let today = "";
let range = { from: "", to: "" };
let compare = { from: "", to: "", mode: "previous_period" };
const answers: Answer[] = [];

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
  a.viewer = await newUser("viewer");
  a.specialist = await newUser("specialist");
  b.user = await newUser("b");
  const harness: Harness = { owner, post, ok, run, newUser, close: async () => {} };
  site = await walkingSkeleton(harness, a.user, `explore-${run}.test`);
  await ingestSkeleton(harness, a.user, { siteId: site.siteId, host: site.host });
  await readinessSkeleton(harness, a.user, { clientId: site.clientId, siteId: site.siteId, host: site.host });
  for (const [user, role] of [[a.viewer, "viewer"], [a.specialist, "specialist"]] as const) {
    await owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, $3)", [site.organizationId, user, role]);
  }
  empty = await newSite(harness, a.user, `explore-empty-${run}.test`);
  const bs = await newSite(harness, b.user, `explore-b-${run}.test`);
  b.org = bs.organizationId;
  b.site = bs.siteId;
  today = todayIn("Europe/Madrid");
  range = { from: addDays(today, -27), to: today };
  compare = { from: addDays(today, -55), to: addDays(today, -28), mode: "previous_period" };
});

after(async () => {
  try {
    await deleteOrganizations(owner, [site?.organizationId, empty?.organizationId, b.org].filter((id): id is string => Boolean(id)));
    await owner.query(`delete from auth."user" where email like $1`, [`explorer-%-${run}@test.invalid`]);
  } finally {
    await owner.end();
    server.close();
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const explore = (extra: Record<string, unknown>, siteId = site.siteId, userId = a.user) => ({
  userId,
  siteId,
  metrics: ["crawler_requests"],
  breakdown: [],
  filters: [],
  range,
  compare: null,
  grain: "day",
  ...extra,
});

const sum = (s: ExplorerSeries) => s.points.reduce((t, p) => t + p.v, 0);

describe("the query", () => {
  test("crawler requests by crawler: the logs' numbers, labelled, and the universal query's totals", async () => {
    const res = typed<ExplorerResponse>("byCrawler", "ExplorerResponse", await ok("/internal/explorer/query", explore({ breakdown: ["crawler"] })));
    assert.equal(res.crawlerSource, "logs");
    assert.ok(res.crawlerSources.some((s) => s.source === "logs" && s.primary));
    assert.ok(res.crawlerSources.some((s) => s.source === "cloudflare" && !s.primary), "Cloudflare also holds history");
    const series = res.series.filter((s) => !s.rest);
    assert.ok(series.length >= 2, JSON.stringify(res.series.map((s) => s.key)));
    for (const s of series) {
      assert.equal(s.source, "logs");
      assert.equal(s.provenance, "measured");
      assert.ok(s.key.crawler && s.labels.crawler, "each series names its crawler");
      assert.equal(s.total.v, sum(s), "a count's total is the sum of its points");
    }
    const universal = await ok("/internal/analytics/query", {
      userId: a.user,
      scope: { siteIds: [site.siteId] },
      metrics: ["crawler_requests"],
      breakdown: ["crawler"],
      filters: [],
      range: { ...range, tz: "site" },
      compare: { mode: "none" },
      grain: "day",
    });
    const theirs = new Map(universal.series.map((s: { key: { crawler: string }; total: { v: number } }) => [s.key.crawler, s.total.v]));
    for (const s of series) assert.equal(theirs.get(s.key.crawler!), s.total.v, `${s.key.crawler}: same as the universal query`);
    // The impostor (a GPTBot user agent from outside OpenAI's ranges) isn't counted…
    const gptbot = series.find((s) => s.key.crawler === "openai.gptbot");
    assert.ok(gptbot);
    // …unless a verification filter asks for failed verifications.
    const failed = typed<ExplorerResponse>(
      "failedOnly",
      "ExplorerResponse",
      await ok("/internal/explorer/query", explore({ breakdown: ["crawler"], filters: [{ dim: "verification", op: "in", values: ["failed"] }] })),
    );
    assert.ok(failed.series.some((s) => s.key.crawler === "openai.gptbot" && s.total.v >= 1), "the spoofed GPTBot request shows under failed");
  });

  test("two dimensions, compare, grain: series by platform × status class, aligned compare points", async () => {
    const res = typed<ExplorerResponse>(
      "twoDims",
      "ExplorerResponse",
      await ok("/internal/explorer/query", explore({ breakdown: ["platform", "status_class"], compare, grain: "week", crawlerSource: "cloudflare" })),
    );
    assert.equal(res.crawlerSource, "cloudflare");
    const named = res.series.filter((s) => !s.rest);
    assert.ok(named.length >= 1);
    for (const s of named) {
      assert.ok(s.key.platform && s.key.status_class, JSON.stringify(s.key));
      assert.equal(s.source, "cloudflare");
      assert.equal(s.provenance, "reported");
      assert.ok(s.qualifiers.includes("unverified_bots_included"));
      assert.ok(s.compare, "a compare series");
      assert.equal(s.compare!.alignment, "index");
    }
  });

  test("top N and All others: the rest is aggregated from its rows, so the totals add up for a count", async () => {
    const all = await ok("/internal/explorer/query", explore({ breakdown: ["crawler"] }));
    const whole = await ok("/internal/explorer/query", explore({}));
    const res = typed<ExplorerResponse>("topOne", "ExplorerResponse", await ok("/internal/explorer/query", explore({ breakdown: ["crawler"], top: 1 })));
    const charted = res.series.filter((s) => s.charted);
    assert.equal(charted.length, 2, "one series and All others");
    const rest = charted.find((s) => s.rest)!;
    assert.equal(rest.rest!.count, all.series.length - 1);
    assert.equal(charted.reduce((t, s) => t + s.total.v, 0), whole.series[0].total.v);
    assert.equal(res.series.filter((s) => !s.charted).length, all.series.length - 1, "the others are in the table");
    // Distinct pages aren't additive: All others is recomputed, not summed.
    const pages = await ok("/internal/explorer/query", explore({ metrics: ["crawler_urls_unique"], breakdown: ["crawler"], top: 1 }));
    const wholePages = await ok("/internal/explorer/query", explore({ metrics: ["crawler_urls_unique"] }));
    for (const s of pages.series) assert.ok(s.total.v <= wholePages.series[0].total.v);
  });

  test("a filter a source can't apply is flagged, never silently dropped; a breakdown it can't use is a 400", async () => {
    const res = typed<ExplorerResponse>(
      "flagged",
      "ExplorerResponse",
      await ok(
        "/internal/explorer/query",
        explore({
          metrics: ["crawler_requests", "mention_rate"],
          filters: [
            { dim: "folder", op: "in", values: ["/listing/"] },
            { dim: "engine", op: "in", values: ["openai.luna.search"] },
          ],
        }),
      ),
    );
    const crawl = res.series.find((s) => s.metric === "crawler_requests")!;
    const mention = res.series.find((s) => s.metric === "mention_rate")!;
    assert.deepEqual(crawl.unsupportedFilters, ["engine"]);
    assert.deepEqual(mention.unsupportedFilters, ["folder"]);
    const bad = await post("/internal/explorer/query", explore({ metrics: ["crawler_requests", "mention_rate"], breakdown: ["engine"] }));
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message, /crawler_requests can't be broken down by engine/);
    assert.equal((await post("/internal/explorer/query", explore({ metrics: ["nope"] }))).status, 400);
    assert.equal((await post("/internal/explorer/query", explore({ breakdown: ["platform", "crawler", "page"] }))).status, 400);
  });

  test("answers: rates with k of n and intervals, a competitor's mention rate per entity, citations by owner", async () => {
    const res = typed<ExplorerResponse>(
      "answers",
      "ExplorerResponse",
      await ok("/internal/explorer/query", explore({ metrics: ["mention_rate", "competitor_mention_rate", "citation_share", "cited_domains_unique"], breakdown: ["engine"] })),
    );
    const mention = res.series.filter((s) => s.metric === "mention_rate");
    assert.ok(mention.length >= 1);
    for (const s of mention) {
      assert.equal(s.provenance, "sampled");
      assert.ok(s.total.n! >= 1 && s.total.lo !== undefined && s.total.hi !== undefined && s.total.method, JSON.stringify(s.total));
      for (const p of s.points) assert.ok(p.k !== undefined && p.n !== undefined && p.lo !== undefined && p.hi !== undefined);
    }
    const competitors = res.series.filter((s) => s.metric === "competitor_mention_rate");
    assert.ok(competitors.length >= 1);
    for (const s of competitors) assert.ok(s.key.entity && s.key.engine, "always per entity, then the breakdown");
    assert.ok(!competitors.some((s) => s.rest), "no All others across competitors");
    const brand = competitors.find((s) => s.key.entity === "brand");
    if (brand) assert.equal(brand.total.v, mention.find((m) => m.key.engine === brand.key.engine)!.total.v, "the brand's own mention rate");
    for (const s of res.series.filter((s) => s.metric === "citation_share")) assert.ok(s.total.k! <= s.total.n!);
    const owners = await ok("/internal/explorer/query", explore({ metrics: ["cited_urls_unique"], breakdown: ["citation_owner"] }));
    assert.ok(owners.series.every((s: ExplorerSeries) => ["own", "competitor", "third_party"].includes(s.key.citation_owner!)));
  });

  test("readiness checks and page scores are states: a bucket is its last checked day", async () => {
    const res = typed<ExplorerResponse>(
      "readiness",
      "ExplorerResponse",
      await ok("/internal/explorer/query", explore({ metrics: ["readiness_checks"], breakdown: ["check_status"], grain: "week" })),
    );
    assert.ok(res.series.length >= 2);
    for (const s of res.series) {
      assert.equal(s.source, "site_fetch");
      assert.equal(s.provenance, "measured");
    }
    const total = await ok("/internal/explorer/query", explore({ metrics: ["readiness_checks"] }));
    const { rows } = await owner.query<{ n: number }>(
      "select count(*)::int as n from facts.readiness_checks where client_id = $1 and site_id = $2 and day = (select max(day) from facts.readiness_checks where client_id = $1 and site_id = $2)",
      [site.clientId, site.siteId],
    );
    assert.equal(total.series[0].total.v, rows[0]!.n, "the last day's checks, not the sum of the days");
    const scores = typed<ExplorerResponse>("scores", "ExplorerResponse", await ok("/internal/explorer/query", explore({ metrics: ["page_score"], breakdown: ["page"] })));
    assert.ok(scores.series.length >= 1);
    assert.equal(scores.series[0]!.labels.page, "/pricing");
    assert.equal(scores.series[0]!.unit, "score");
  });

  test("the catalog says what a site can chart and why not; a site with no data has no series", async () => {
    const res = typed<ExplorerResponse>("empty", "ExplorerResponse", await ok("/internal/explorer/query", explore({ metrics: ["crawler_requests", "mention_rate"] }, empty.siteId)));
    assert.deepEqual(res.series, []);
    const info = new Map(res.catalog.map((m) => [m.id, m]));
    assert.equal(info.get("crawler_requests")!.available, false);
    assert.match(info.get("crawler_requests")!.reason!, /collector|Cloudflare/);
    assert.equal(info.get("mention_rate")!.available, false);
    assert.equal(info.get("ai_referral_sessions")!.available, false);
    const full = await ok("/internal/explorer/query", explore({}));
    const fullInfo = new Map(full.catalog.map((m: { id: string }) => [m.id, m]));
    assert.equal((fullInfo.get("crawler_requests") as { available: boolean }).available, true);
    assert.deepEqual((fullInfo.get("mention_rate") as { dimensions: string[] }).dimensions, ["platform", "engine", "prompt", "market"]);
    assert.equal((fullInfo.get("competitor_mention_rate") as { implicit: string }).implicit, "entity");
  });
});

describe("filter values", () => {
  test("crawlers, prompts and pages with counts and names", async () => {
    const crawlers = typed("crawlerValues", "FacetValue[]", await ok("/internal/explorer/values", { userId: a.user, siteId: site.siteId, dim: "crawler", ...range }));
    assert.ok(crawlers.some((c: { value: string; label: string }) => c.value === "anthropic.claudebot" && c.label === "ClaudeBot"));
    const prompts = typed("promptValues", "FacetValue[]", await ok("/internal/explorer/values", { userId: a.user, siteId: site.siteId, dim: "prompt", ...range }));
    assert.equal(prompts.length, 1);
    assert.match(prompts[0].label, /project management/);
    const pages = await ok("/internal/explorer/values", { userId: a.user, siteId: site.siteId, dim: "page", ...range });
    assert.ok(pages.some((p: { label: string }) => p.label === "/listing/acme"));
    assert.equal((await post("/internal/explorer/values", { userId: a.user, siteId: site.siteId, dim: "nope", ...range })).status, 400);
  });
});

describe("the rows behind a point", () => {
  test("crawler hits for a day: as many as the point counts, paged by cursor, never an IP", async () => {
    const res: ExplorerResponse = await ok("/internal/explorer/query", explore({ breakdown: ["crawler"] }));
    const claude = res.series.find((s) => s.key.crawler === "anthropic.claudebot")!;
    const point = claude.points.reduce((x, y) => (y.v > x.v ? y : x));
    assert.ok(point.v >= 2, "a day with two ClaudeBot requests, to page through");
    const query = { userId: a.user, siteId: site.siteId, metric: "crawler_requests", key: claude.key, filters: [], from: point.t, to: point.t };
    const first = typed<ExplorerRows>("hits", "ExplorerRows", await ok("/internal/explorer/rows", { ...query, limit: 1 }));
    assert.equal(first.kind, "crawler_hit");
    assert.equal(first.total, point.v);
    assert.equal(first.rows.length, 1);
    assert.equal(first.provenance, "measured");
    assert.ok(!JSON.stringify(first).includes("160.79.104"), "no IP address in the rows");
    assert.ok(first.next);
    const second: ExplorerRows = await ok("/internal/explorer/rows", { ...query, limit: 1, cursor: first.next });
    const id = (rows: ExplorerRows) => (rows.rows as { id: string }[])[0]!.id;
    assert.notEqual(id(second), id(first));
    const all: ExplorerRows = await ok("/internal/explorer/rows", query);
    assert.equal(all.rows.length, point.v);
    assert.equal(all.next, null);
    // All others: every crawler but the excluded ones.
    const others: ExplorerRows = await ok("/internal/explorer/rows", { ...query, key: {}, exclude: [claude.key] });
    assert.ok(others.rows.every((r) => (r as { crawlerId: string }).crawlerId !== "anthropic.claudebot"));
    assert.equal((await post("/internal/explorer/rows", { ...query, cursor: "garbage" })).status, 400);
  });

  test("Cloudflare's hourly rows, runs, citations, mentions, referrals and the day's checks", async () => {
    const cf: ExplorerResponse = await ok("/internal/explorer/query", explore({ crawlerSource: "cloudflare" }));
    const day = cf.series[0]!.points.find((p) => p.v > 0)!;
    const cfRows = typed<ExplorerRows>(
      "cfRows",
      "ExplorerRows",
      await ok("/internal/explorer/rows", { userId: a.user, siteId: site.siteId, metric: "crawler_requests", key: {}, filters: [], from: day.t, to: day.t, crawlerSource: "cloudflare" }),
    );
    assert.equal(cfRows.provenance, "reported");
    assert.equal(cfRows.rows.reduce((t, r) => t + (r as { requests: number }).requests, 0) > 0, true);

    const bucket = { userId: a.user, siteId: site.siteId, key: {}, filters: [], from: range.from, to: range.to };
    const runs = typed<ExplorerRows>("runRows", "ExplorerRows", await ok("/internal/explorer/rows", { ...bucket, metric: "mention_rate" }));
    const rate: ExplorerResponse = await ok("/internal/explorer/query", explore({ metrics: ["mention_rate"] }));
    assert.equal(runs.kind, "run");
    assert.equal(runs.total, rate.series[0]!.total.n, "the n behind the rate");
    assert.equal(runs.rows.filter((r) => (r as { mentioned: boolean }).mentioned).length, rate.series[0]!.total.k);
    const cited = typed<ExplorerRows>("citationRows", "ExplorerRows", await ok("/internal/explorer/rows", { ...bucket, metric: "cited_urls_unique" }));
    assert.equal(cited.kind, "citation");
    assert.ok(cited.total >= 1);
    const named = typed<ExplorerRows>("mentionRows", "ExplorerRows", await ok("/internal/explorer/rows", { ...bucket, metric: "competitor_mention_rate" }));
    assert.equal(named.kind, "mention");
    const referrals = typed<ExplorerRows>("referralRows", "ExplorerRows", await ok("/internal/explorer/rows", { ...bucket, metric: "ai_landing_requests" }));
    assert.equal(referrals.kind, "referral");
    assert.ok(referrals.rows.some((r) => (r as { platform: string }).platform === "openai"), "the person ChatGPT sent");
    assert.ok(!JSON.stringify(referrals).includes("email"), "a person's query isn't kept");
    const checks = typed<ExplorerRows>(
      "checkRows",
      "ExplorerRows",
      await ok("/internal/explorer/rows", { ...bucket, metric: "readiness_checks", key: { check_status: "pass" } }),
    );
    assert.equal(checks.kind, "check");
    assert.ok(checks.day);
    assert.ok(checks.rows.every((r) => (r as { status: string }).status === "pass"));
    // A key the rows can't apply is a 400; a filter they can't apply is flagged.
    assert.equal((await post("/internal/explorer/rows", { ...bucket, metric: "mention_rate", key: { crawler: "openai.gptbot" } })).status, 400);
    const flagged: ExplorerRows = await ok("/internal/explorer/rows", { ...bucket, metric: "mention_rate", filters: [{ dim: "folder", op: "in", values: ["/blog/"] }] });
    assert.deepEqual(flagged.unsupportedFilters, ["folder"]);
  });
});

describe("saved views", () => {
  test("save, share, list, edit, delete, by role", async () => {
    const mine = typed("savedView", "SavedView", await ok("/internal/explorer/views/save", { userId: a.specialist, siteId: site.siteId, view: { name: "GPTBot on /docs", state: "metrics=crawler_requests&by=crawler", shared: false } }));
    assert.equal(mine.owner.isYou, true);
    assert.equal(mine.canEdit, true);
    const list = typed("views", "SavedViewList", await ok("/internal/explorer/views/list", { userId: a.specialist, siteId: site.siteId }));
    assert.equal(list.canSave, true);
    assert.equal(list.views.length, 1);
    // Private: the owner of the organization doesn't see it; shared: everyone does.
    assert.equal((await ok("/internal/explorer/views/list", { userId: a.user, siteId: site.siteId })).views.length, 0);
    await ok("/internal/explorer/views/save", { userId: a.specialist, siteId: site.siteId, view: { id: mine.id, name: "GPTBot on /docs", state: mine.state, shared: true } });
    const seen = await ok("/internal/explorer/views/list", { userId: a.viewer, siteId: site.siteId });
    assert.equal(seen.views.length, 1);
    assert.equal(seen.canSave, false);
    assert.equal(seen.views[0].canEdit, false);
    assert.equal(seen.views[0].owner.isYou, false);
    // Viewers save nothing; only the owner edits; an org owner may delete a shared view.
    assert.equal((await post("/internal/explorer/views/save", { userId: a.viewer, siteId: site.siteId, view: { name: "x", state: "", shared: false } })).status, 403);
    assert.equal((await post("/internal/explorer/views/save", { userId: a.user, siteId: site.siteId, view: { id: mine.id, name: "Mine now", state: "", shared: true } })).status, 403);
    assert.equal((await post("/internal/explorer/views/save", { userId: a.specialist, siteId: site.siteId, view: { name: "x", state: "?metrics=runs", shared: false } })).status, 400);
    assert.equal((await post("/internal/explorer/views/delete", { userId: a.viewer, siteId: site.siteId, viewId: mine.id })).status, 403);
    assert.deepEqual(await ok("/internal/explorer/views/delete", { userId: a.user, siteId: site.siteId, viewId: mine.id }), { deleted: true });
    assert.equal((await ok("/internal/explorer/views/list", { userId: a.specialist, siteId: site.siteId })).views.length, 0);
    // One left for the leak checks below.
    await ok("/internal/explorer/views/save", { userId: a.user, siteId: site.siteId, view: { name: "Kept", state: "metrics=runs", shared: true } });
  });
});

describe("tenancy", () => {
  test("B reaches none of A's explorer data or views", async () => {
    const { views } = await ok("/internal/explorer/views/list", { userId: a.user, siteId: site.siteId });
    const viewId = views[0]?.id ?? randomUUID();
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["/internal/explorer/query", explore({}, site.siteId, b.user)],
      ["/internal/explorer/values", { userId: b.user, siteId: site.siteId, dim: "crawler", ...range }],
      ["/internal/explorer/rows", { userId: b.user, siteId: site.siteId, metric: "crawler_requests", key: {}, filters: [], ...range }],
      ["/internal/explorer/views/list", { userId: b.user, siteId: site.siteId }],
      ["/internal/explorer/views/save", { userId: b.user, siteId: site.siteId, view: { name: "x", state: "", shared: true } }],
      ["/internal/explorer/views/save", { userId: b.user, siteId: b.site, view: { id: viewId, name: "x", state: "", shared: true } }],
      ["/internal/explorer/views/delete", { userId: b.user, siteId: site.siteId, viewId }],
      ["/internal/explorer/views/delete", { userId: b.user, siteId: b.site, viewId }],
    ];
    for (const [path, body] of attempts) {
      const reply = await post(path, body);
      assert.equal(reply.status, 404, `${path}: ${JSON.stringify(reply.body).slice(0, 200)}`);
    }
    // B's own site answers, with none of A's rows.
    const own: ExplorerResponse = await ok("/internal/explorer/query", explore({}, b.site, b.user));
    assert.deepEqual(own.series, []);
    assert.equal((await ok("/internal/explorer/views/list", { userId: b.user, siteId: b.site })).views.length, 0);
    const { rows } = await owner.query("select 1 from core.saved_views where client_id = $1", [site.clientId]);
    assert.equal(rows.length, 1, "A's view is still there");
  });
});

describe("contract", () => {
  test("every answer compiles against lib/data/types.ts", () => {
    const { diagnostics } = compileAgainstUi(answers);
    assert.deepEqual(diagnostics, []);
  });
});
