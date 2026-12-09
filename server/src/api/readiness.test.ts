// AI Readiness end to end on a fake site (testing/readiness.ts), against the
// workspace's own Postgres: the daily fetch job, robots.txt versions and the
// detected change between them, every readiness check, the page score of a
// watched page, and what the older screens now read from them (the Crawlers
// section's robots.txt, the Pages explorer's blocked segment, the Page
// profile's access strip, the Overview's blocked platforms, the decision
// rail and the review list). B reaches none of it; a client's own user reads
// but can't check or pick pages. Every answer type-checks against
// lib/data/types.ts. Run: npm run test -w server

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { fixtureEnvironment, startHarness, type Harness } from "../testing/harness.ts";
import { newSite } from "../testing/ingest.ts";
import { fakeSite, page, ROBOTS_V2, siteFiles, pointAtFakeSite, type FakeSite } from "../testing/readiness.ts";
import { fetchSite } from "../sitefetch/run.ts";
import { addDays, todayIn } from "./dates.ts";

fixtureEnvironment();

let h: Harness;
const a = { user: "", org: "", client: "", site: "", host: "" };
const b = { user: "", org: "", site: "" };
let viewer = "";
let fake: FakeSite;
let restore: () => void = () => {};
const answers: Answer[] = [];
const typed = <T>(name: string, type: string, value: T): T => {
  answers.push({ name, type, value });
  return value;
};

before(async () => {
  h = await startHarness();
  a.user = await h.newUser("ready-a");
  b.user = await h.newUser("ready-b");
  viewer = await h.newUser("ready-viewer");
  const as = await newSite(h, a.user, `ready-a-${h.run}.example.com`);
  Object.assign(a, { org: as.organizationId, client: as.clientId, site: as.siteId, host: as.host });
  const bs = await newSite(h, b.user, `ready-b-${h.run}.example.com`);
  Object.assign(b, { org: bs.organizationId, site: bs.siteId });
  await h.owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [a.client, viewer]);
  fake = fakeSite(siteFiles(a.host), { [`https://${a.host}/pricing`]: page(a.host, "Pricing", "More words only the browser shows.") });
  restore = pointAtFakeSite(fake);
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

const report = (userId = a.user, siteId = a.site) => h.ok("/internal/readiness/report", { userId, siteId });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const check = (r: { checks: any[] }, id: string) => {
  const c = r.checks.find((x) => x.id === id);
  assert.ok(c, `no ${id} in ${r.checks.map((x: { id: string }) => x.id).join(", ")}`);
  return c;
};

describe("before the first fetch", () => {
  test("the report is empty and says so; the source is awaiting its first read", async () => {
    const r = typed("never", "ReadinessReport", await report());
    assert.equal(r.state, "never");
    assert.deepEqual(r.checks, []);
    assert.equal(r.robots.file, null);
    assert.equal(r.sources[0].source, "site_fetch");
    assert.equal(r.sources[0].status, "awaiting_first_data");
    assert.match(r.userAgent, /AllSightBot\/1\.0/);
    assert.ok(r.robots.policies.every((p: { access: { state: string } }) => p.access.state === "unknown"));
  });
});

describe("the first fetch", () => {
  let pageId = "";
  test("watching a page queues a fetch; the job reads the site with AllSight's own user agent", async () => {
    const watched = typed("watched", "PageScore", await h.ok("/internal/readiness/watch", { userId: a.user, siteId: a.site, url: "/pricing", watched: true }));
    pageId = watched.pageId;
    assert.equal(watched.watched, true);
    assert.equal(watched.checking, true);
    assert.equal(watched.score, null);
    await fetchSite({ clientId: a.client, siteId: a.site, force: true });
    const urls = fake.requests.map((r) => r.url);
    for (const path of ["/robots.txt", "/llms.txt", "/sitemap.xml", "/", "/pricing"]) assert.ok(urls.includes(`https://${a.host}${path}`), `fetched ${path}`);
    assert.ok(fake.requests.every((r) => /AllSightBot/.test(r.headers["user-agent"]!) && !/GPTBot|ClaudeBot/.test(r.headers["user-agent"]!)));
  });

  test("robots.txt: the policy per crawler, parse errors with their line, purposes", async () => {
    const r = typed("first", "ReadinessReport", await report());
    assert.equal(r.state, "done");
    assert.equal(r.robots.file.lines.length, 6);
    const gpt = r.robots.policies.find((p: { crawler: { id: string } }) => p.crawler.id === "openai.gptbot");
    assert.equal(gpt.access.state, "disallowed");
    assert.equal(gpt.access.line, 2);
    assert.equal(gpt.access.since, todayIn("Europe/Madrid"));
    assert.equal(r.robots.policies.find((p: { crawler: { id: string } }) => p.crawler.id === "anthropic.claudebot").access.state, "partial");
    assert.equal(check(r, "robots.reachable").status, "pass");
    const parses = check(r, "robots.parses");
    assert.equal(parses.status, "fail");
    assert.ok(parses.evidence.some((e: { line?: number; detail?: string }) => e.line === 5 && /Disallow/.test(e.detail!)));
    assert.equal(check(r, "robots.server_config").status, "pass");
    assert.equal(check(r, "robots.ai_search").status, "pass");
    const training = check(r, "robots.ai_training");
    assert.equal(training.status, "info");
    assert.match(training.summary, /blocks GPTBot but allows OAI-SearchBot/);
    assert.equal(check(r, "robots.sitemap_line").status, "warn");
    assert.equal(check(r, "robots.content_signals").status, "info");
    // A failing check offers to log its fix as a decision.
    assert.equal(parses.decision.category, "crawler_access");
  });

  test("llms.txt (optional), sitemaps and their sampled URLs, page-level controls", async () => {
    const r = await report();
    const llms = check(r, "llms.exists");
    assert.equal(llms.status, "pass");
    assert.equal(llms.optional, true);
    assert.equal(check(r, "llms.format").status, "pass");
    const links = check(r, "llms.links");
    assert.equal(links.status, "warn");
    assert.match(links.summary, /1 link of the 2 checked/);
    assert.equal(check(r, "sitemap.reachable").status, "pass");
    assert.equal(check(r, "sitemap.valid").status, "pass");
    assert.equal(check(r, "sitemap.urls_ok").status, "warn", "a sampled URL redirects");
    assert.equal(check(r, "controls.noindex").status, "pass");
    // No logs and no Cloudflare: those checks can't be made, and say so.
    assert.equal(check(r, "actual.refusals").status, "unknown");
    assert.equal(check(r, "cloudflare.blocks").status, "unknown");
    assert.equal(r.counts.unknown, r.checks.filter((c: { status: string }) => c.status === "unknown").length);
    assert.ok(r.files.some((f: { kind: string; status: number }) => f.kind === "robots_txt" && f.status === 200));
  });

  test("the watched page's score: a versioned checklist with the rendered comparison", async () => {
    const s = typed("score", "PageScore", await h.ok("/internal/readiness/page", { userId: a.user, siteId: a.site, pageId }));
    assert.equal(s.version, "page_score@1");
    assert.equal(s.method, "headless_browser");
    assert.ok(s.score > 50 && s.score <= 100, `score ${s.score}`);
    assert.equal(s.checking, false);
    assert.equal(s.checks.reduce((n: number, c: { weight: number }) => n + c.weight, 0), 100);
    assert.equal(s.checks.find((c: { id: string }) => c.id === "schema_present").status, "pass");
    assert.equal(s.checks.find((c: { id: string }) => c.id === "visible_date").status, "info", "not scored for a pricing page");
    const js = s.checks.find((c: { id: string }) => c.id === "js_readable");
    assert.ok(["pass", "warn"].includes(js.status));
    const r = await report();
    assert.equal(r.pages.watched[0].pageId, pageId);
    assert.equal(r.pages.watched[0].score, s.score);
  });

  test("running the job again the same day changes nothing", async () => {
    const before = (await h.owner.query("select count(*)::int as n from raw.site_fetches where site_id = $1", [a.site])).rows[0].n;
    const checks = (await h.owner.query("select check_id, status, summary from facts.readiness_checks where site_id = $1 order by 1", [a.site])).rows;
    await fetchSite({ clientId: a.client, siteId: a.site });
    assert.equal((await h.owner.query("select count(*)::int as n from raw.site_fetches where site_id = $1", [a.site])).rows[0].n, before, "fresh: not fetched again");
    assert.deepEqual((await h.owner.query("select check_id, status, summary from facts.readiness_checks where site_id = $1 order by 1", [a.site])).rows, checks);
  });
});

describe("robots.txt changes", () => {
  test("a new version is a detected change, on the review list and the rail", async () => {
    fake.files.set(`https://${a.host}/robots.txt`, { body: ROBOTS_V2(a.host), headers: { "content-type": "text/plain", etag: '"v2"' } });
    await fetchSite({ clientId: a.client, siteId: a.site, force: true });
    // The conditional request went out with the last ETag.
    assert.ok(fake.requests.some((r) => r.url.endsWith("/robots.txt") && r.headers["if-none-match"] === '"v1"'));
    const list = await h.ok("/internal/decisions/list", { userId: a.user, siteId: a.site });
    assert.equal(list.toReview.length, 1);
    const change = typed("change", "DetectedChange", list.toReview[0]);
    assert.match(change.id, /^ac_/);
    assert.match(change.title, /PerplexityBot disallowed/);
    assert.match(change.title, /GPTBot partly blocked/);
    assert.ok(change.diff.some((d: { op: string; text: string }) => d.op === "-" && d.text === "User-agent: GPTBot"));
    assert.deepEqual(change.affects.platforms.sort(), ["openai", "perplexity"]);
    assert.equal(change.suggested.category, "crawler_access");
    const today = todayIn("Europe/Madrid");
    const rail = typed("rail", "Annotation[]", await h.ok("/internal/annotations", { userId: a.user, siteId: a.site, from: addDays(today, -7), to: today }));
    assert.ok(rail.some((x: { type: string; id: string; status?: string }) => x.type === "auto_change" && x.id === change.id && x.status === "to_review"));
    const scope = await h.ok("/internal/scope", { userId: a.user });
    const site = scope.organizations.flatMap((o: any) => o.clients.flatMap((c: any) => c.sites)).find((s: { id: string }) => s.id === a.site); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.equal(site.decisionsToReview, 1);
    // A second derive finds the same change, not a new one.
    await fetchSite({ clientId: a.client, siteId: a.site });
    assert.equal((await h.ok("/internal/decisions/list", { userId: a.user, siteId: a.site })).toReview.length, 1);
  });

  test("the versions, with the lines that changed; the Overview's blocked platforms", async () => {
    const r = await report();
    assert.equal(r.robots.versions.length, 2);
    assert.ok(r.robots.versions[0].changeId);
    assert.equal(r.robots.versions[1].changeId, null);
    assert.equal(check(r, "robots.sitemap_line").status, "pass");
    assert.equal(check(r, "robots.ai_search").status, "fail");
    assert.equal(check(r, "robots.ai_user").status, "fail");
    const caps = typed("caps", "SiteCapabilities", await h.ok("/internal/sites/capabilities", { userId: a.user, siteId: a.site }));
    assert.deepEqual(caps.blocked.map((x: { platform: string }) => x.platform), ["perplexity"]);
    assert.equal(caps.blocked[0].rule, "robots.txt line 3");
  });

  test("dismiss, back to review, then log it as a decision", async () => {
    const [change] = (await h.ok("/internal/decisions/list", { userId: a.user, siteId: a.site })).toReview;
    const dismissed = await h.ok("/internal/detected-changes/review", { userId: a.user, siteId: a.site, id: change.id, status: "dismissed" });
    assert.equal(dismissed.status, "dismissed");
    assert.equal((await h.ok("/internal/decisions/list", { userId: a.user, siteId: a.site })).toReview.length, 0);
    await h.ok("/internal/detected-changes/review", { userId: a.user, siteId: a.site, id: change.id, status: "to_review" });
    const decision = await h.ok("/internal/decisions/add", {
      userId: a.user,
      siteId: a.site,
      decision: { title: change.suggested.title, occurredAt: change.at, category: "crawler_access", status: "done", affects: change.affects, detectedChangeId: change.id },
    });
    assert.equal(decision.source, "auto_detected");
    const got = await h.ok("/internal/detected-changes/get", { userId: a.user, siteId: a.site, id: change.id });
    assert.equal(got.status, "logged");
    assert.equal((await h.post("/internal/detected-changes/get", { userId: a.user, siteId: a.site, id: "ac_00000000-0000-0000-0000-000000000000" })).status, 404);
    assert.equal((await h.post("/internal/detected-changes/get", { userId: a.user, siteId: a.site, id: "ac_robots_0929" })).status, 404);
  });
});

describe("the older screens read robots.txt now", () => {
  test("Crawlers: the file in force; Pages: blocked by robots.txt; the Page profile's access strip", async () => {
    const today = todayIn("Europe/Madrid");
    const range = { from: addDays(today, -27), to: today };
    const crawlers = typed("crawlers", "CrawlersReport", await h.ok("/internal/crawlers", { userId: a.user, siteId: a.site, range, compare: null, filters: [] }));
    assert.equal(crawlers.robots.lines[0], "User-agent: PerplexityBot");
    const pricing = await h.ok("/internal/pages/find", { userId: a.user, siteId: a.site, url: "/pricing" });
    const pages = typed("pages", "PagesResult", await h.ok("/internal/pages/query", {
      userId: a.user, siteId: a.site, range, compare: null, filters: [], segment: "blocked", kind: "all", group: "none", sort: { by: "path", dir: "asc" }, offset: 0, limit: 50,
    }));
    const row = pages.rows.find((r: { pageId: string }) => r.pageId === pricing.pageId);
    assert.ok(row, "the page robots.txt blocks PerplexityBot on is in the blocked segment");
    assert.deepEqual(row.blockedCrawlers.sort(), ["perplexity.perplexity-user", "perplexity.perplexitybot"]);
    const profile = typed("profile", "PageProfile", await h.ok("/internal/pages/profile", { userId: a.user, siteId: a.site, pageId: pricing.pageId, range, compare: null, filters: [] }));
    const perplexity = profile.access.find((x: { crawler: { id: string } }) => x.crawler.id === "perplexity.perplexitybot");
    assert.equal(perplexity.robots.state, "disallowed");
    assert.equal(perplexity.robots.line, 3);
    assert.equal(profile.access.find((x: { crawler: { id: string } }) => x.crawler.id === "openai.gptbot").robots.state, "allowed");
    assert.equal(profile.sources[1].status, "healthy");
  });

  test("the setup page's robots.txt fetch is live", async () => {
    const connections = typed("connections", "Connection[]", await h.ok("/internal/setup/connections", { userId: a.user, siteId: a.site, base: `/o/${a.host}` }));
    const fetch = connections.find((c: { provider: string }) => c.provider === "site_fetch");
    assert.equal(fetch.status, "healthy");
  });
});

describe("declared vs actual, from the logs", () => {
  test("refusals robots.txt allows, robots.txt refused, the redirect share, disallowed pages fetched, llms.txt requested", async () => {
    // Server logs for the site: a key that has sent, final coverage, and crawler rollups of the last days.
    const { key } = await h.ok("/internal/ingest/keys/create", { userId: a.user, siteId: a.site });
    await h.owner.query("update core.ingest_keys set last_used_at = now(), last_collector = 'allsight-next' where key_id = $1", [key.id]);
    const today = todayIn("Europe/Madrid");
    const day = addDays(today, -1);
    await h.owner.query(
      "insert into rollup.source_coverage_day (client_id, site_id, source, day, state, deriver_version) values ($1, $2, 'logs', $3, 'final', 'test') on conflict do nothing",
      [a.client, a.site, day],
    );
    const pageOf = async (path: string) => (await h.ok("/internal/pages/upsert", { userId: a.user, siteId: a.site, url: `https://${a.host}${path}` })).page.id;
    const rows: Array<[string, string, string, string, string, boolean, number]> = [
      // path, crawler, platform, verification, status class, refused, requests
      ["/", "anthropic.claudebot", "anthropic", "verified", "2xx", false, 40],
      ["/", "anthropic.claudebot", "anthropic", "verified", "4xx", true, 60],
      ["/robots.txt", "anthropic.claudebot", "anthropic", "verified", "4xx", true, 5],
      ["/llms.txt", "anthropic.claudebot", "anthropic", "verified", "2xx", false, 2],
      ["/pricing", "openai.gptbot", "openai", "verified", "2xx", false, 20],
      ["/old", "openai.gptbot", "openai", "verified", "3xx", false, 80],
      ["/pricing", "perplexity.perplexitybot", "perplexity", "verified", "2xx", false, 7],
    ];
    for (const [path, crawler, platform, verification, statusClass, blocked, requests] of rows) {
      await h.owner.query(
        `insert into rollup.crawl_page_day (client_id, site_id, day, page_id, crawler_id, platform_id, source, verification, status_class, blocked, requests, sampled, deriver_version)
         values ($1, $2, $3, $4, $5, $6, 'logs', $7, $8, $9, $10, false, 'test')`,
        [a.client, a.site, day, await pageOf(path), crawler, platform, verification, statusClass, blocked, requests],
      );
    }
    // The robots.txt that disallows PerplexityBot has been in force for three days.
    await h.owner.query("update raw.site_fetches set requested_at = requested_at - interval '3 days' where site_id = $1 and kind = 'robots_txt'", [a.site]);
    await fetchSite({ clientId: a.client, siteId: a.site });
    const r = typed("logs", "ReadinessReport", await report());
    const refusals = check(r, "actual.refusals");
    assert.equal(refusals.status, "fail");
    assert.match(refusals.summary, /ClaudeBot: 65 of 107 requests refused \(61%\)/);
    assert.deepEqual(refusals.decision.platforms, ["anthropic"]);
    assert.equal(refusals.provenance, "measured");
    assert.equal(check(r, "actual.robots_fetch").status, "fail");
    const redirects = check(r, "actual.redirects");
    assert.equal(redirects.status, "warn");
    assert.ok(redirects.decision.urls.includes("/old"));
    const disallowed = check(r, "actual.disallowed_fetched");
    assert.equal(disallowed.status, "warn");
    assert.match(disallowed.summary, /PerplexityBot/);
    assert.match(check(r, "llms.requested").summary, /ClaudeBot/);
    // On BD, the refusals come with BD's own fix.
    await h.owner.query("update core.ingest_keys set last_collector = 'bd-widget' where key_id = $1", [key.id]);
    await fetchSite({ clientId: a.client, siteId: a.site });
    assert.match(check(await report(), "actual.refusals").fix, /Enhanced Hosting/);
    await h.owner.query("update core.ingest_keys set last_collector = 'allsight-next' where key_id = $1", [key.id]);
  });
});

describe("check now, watch limits, roles", () => {
  test("check now is refused right after a run, so the site isn't fetched over and over", async () => {
    const reply = await h.ok("/internal/readiness/check-now", { userId: a.user, siteId: a.site });
    assert.equal(reply.queued, false);
    assert.match(reply.note, /minutes ago/);
    await h.owner.query("update ops.site_fetch_state set finished_at = now() - interval '1 hour' where site_id = $1", [a.site]);
    assert.equal((await h.ok("/internal/readiness/check-now", { userId: a.user, siteId: a.site })).queued, true);
    assert.equal((await h.ok("/internal/readiness/check-now", { userId: a.user, siteId: a.site })).queued, false, "already queued");
    assert.equal((await report()).state, "queued");
  });

  test("a URL that isn't on the site can't be watched; unwatching keeps past scores", async () => {
    assert.equal((await h.post("/internal/readiness/watch", { userId: a.user, siteId: a.site, url: "https://elsewhere.example.org/", watched: true })).status, 400);
    const pricing = await h.ok("/internal/pages/find", { userId: a.user, siteId: a.site, url: "/pricing" });
    const off = await h.ok("/internal/readiness/watch", { userId: a.user, siteId: a.site, pageId: pricing.pageId, watched: false });
    assert.equal(off.watched, false);
    assert.ok(off.score !== null);
    assert.equal((await report()).pages.watched.length, 0);
  });

  test("a client's own user reads the report but can't check now or pick pages", async () => {
    const r = await report(viewer);
    assert.equal(r.canEdit, false);
    assert.ok(r.checks.length > 10);
    assert.equal((await h.post("/internal/readiness/check-now", { userId: viewer, siteId: a.site })).status, 403);
    assert.equal((await h.post("/internal/readiness/watch", { userId: viewer, siteId: a.site, url: "/", watched: true })).status, 403);
  });

  test("B reaches none of A's readiness", async () => {
    const pricing = await h.ok("/internal/pages/find", { userId: a.user, siteId: a.site, url: "/pricing" });
    for (const [path, extra] of [
      ["/internal/readiness/report", {}],
      ["/internal/readiness/check-now", {}],
      ["/internal/readiness/page", { pageId: pricing.pageId }],
      ["/internal/readiness/watch", { pageId: pricing.pageId, watched: true }],
    ] as const) {
      assert.equal((await h.post(path, { userId: b.user, siteId: a.site, ...extra })).status, 404, path);
    }
    // B's own site: A's page id isn't B's page.
    assert.equal((await h.post("/internal/readiness/page", { userId: b.user, siteId: b.site, pageId: pricing.pageId })).status, 404);
    const own = await report(b.user, b.site);
    assert.deepEqual(own.checks, []);
  });
});

test("every answer type-checks against lib/data/types.ts", () => {
  const { diagnostics, file } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], file);
});
