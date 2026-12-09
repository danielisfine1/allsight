// The tracking tag end to end (W5-H), against the workspace's Postgres: the
// collector's GET /v1/tag.js and POST /v1/tag (contract, hostnames, bots,
// consent, limits, the visitor's AI-referred session), what is stored (no IP,
// no user agent, nobody else's page views), sessions and rollups, idempotent
// jobs and the rebuild, the /internal/tag endpoints with their roles and
// tenant isolation, and the Traffic readers.
// Run: npm run test -w server (Postgres up and migrated).

import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { rebuildSite } from "../rollups/run.ts";
import { inTenant } from "../tenant.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { fixtureEnvironment, runJobs, startHarness, type Harness } from "../testing/harness.ts";
import { newSite } from "../testing/ingest.ts";
import { EDGE_UA, FIREFOX_UA, keyEvent, pageview, postTag, SAFARI_UA, startTagCollector, tagBatch, testHit, type TagCollector } from "../testing/tag.ts";
import { ContractError } from "../collector/contract.ts";
import { parseTagBatch } from "./contract.ts";
import { closeTagDays, mergeRejected, processTagEvents, recordTagCounts } from "./events.ts";
import { clearTagCache, generateTagId } from "./ids.ts";
import { isBotAgent, deviceOf, type TagEventsJob } from "./collector.ts";
import { VisitorSessions, SESSION_IDLE_MS } from "./sessions.ts";
import { tagCoverage, tagKeyEvents, tagLandingPages, tagTrafficDays } from "./traffic.ts";
import { sessionOf } from "./derive.ts";
import { compileAgainstUi } from "../testing/contract.ts";

fixtureEnvironment();
let h: Harness;
let user = "";
let other = "";
let site: Awaited<ReturnType<typeof newSite>>;
let otherSite: Awaited<ReturnType<typeof newSite>>;
let tagId = "";
let collector: TagCollector;
const origin = () => ({ origin: `https://${site.host}` });

before(async () => {
  h = await startHarness();
  user = await h.newUser("tag");
  other = await h.newUser("tag-other");
  site = await newSite(h, user, `tag-${h.run}.test`);
  otherSite = await newSite(h, other, `tag-other-${h.run}.test`);
  collector = await startTagCollector({ tagLimits: { perIp: 1000, burstPerIp: 1000, perTag: 1000, burstPerTag: 1000, perVisitor: 100, burstPerVisitor: 100 } });
});

after(async () => {
  try {
    await collector?.close();
    if (h) await deleteOrganizations(h.owner, [site?.organizationId, otherSite?.organizationId].filter((id): id is string => Boolean(id)));
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const count = async (sql: string, params: unknown[]) => Number(Object.values((await h.owner.query(sql, params)).rows[0] ?? {})[0] ?? 0);

describe("pieces", () => {
  test("tag ids: as_tag_ and 16 base62 characters, all different", () => {
    const ids = new Set(Array.from({ length: 200 }, generateTagId));
    assert.equal(ids.size, 200);
    for (const id of ids) assert.match(id, /^as_tag_[0-9A-Za-z]{16}$/);
  });

  test("the contract names the first bad field", () => {
    const ok = tagBatch(generateTagId(), [pageview("a.test")]);
    assert.equal(parseTagBatch(ok).events.length, 1);
    const bad = (body: unknown, field: string) => assert.throws(() => parseTagBatch(body), (e: Error) => e instanceof ContractError && e.message.startsWith(field));
    bad({ ...ok, v: 2 }, "v");
    bad({ ...ok, tag: "as_live_x" }, "tag");
    bad({ ...ok, events: [] }, "events");
    bad({ ...ok, events: Array.from({ length: 26 }, () => pageview("a.test")) }, "events");
    bad({ ...ok, events: [pageview("a.test", { path: "/x?email=a@b.c" })] }, "events[0].path");
    bad({ ...ok, events: [pageview("a.test", { ref: "https://chatgpt.com/c/123" })] }, "events[0].ref");
    bad({ ...ok, events: [keyEvent("a.test", "has space")] }, "events[0].name");
    bad({ ...ok, events: [testHit("a.test", "x")] }, "events[0].code");
    bad({ ...ok, mode: "sneaky" }, "body.mode");
  });

  test("bots and devices by user agent", () => {
    assert.equal(isBotAgent(FIREFOX_UA), false);
    assert.equal(isBotAgent("Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)"), true);
    assert.equal(isBotAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36"), true);
    assert.equal(isBotAgent(""), true);
    assert.equal(deviceOf(SAFARI_UA), "mobile");
    assert.equal(deviceOf("Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X)"), "tablet");
    assert.equal(deviceOf(EDGE_UA), "desktop");
  });

  test("visitor sessions: same visitor same key today, idle sessions end, a new day forgets everyone", () => {
    const s = new VisitorSessions();
    const t0 = Date.parse("2026-10-20T10:00:00Z");
    const v = s.visitor("site", "203.0.113.9", FIREFOX_UA, t0);
    assert.equal(s.visitor("site", "203.0.113.9", FIREFOX_UA, t0 + 1000), v);
    assert.notEqual(s.visitor("other-site", "203.0.113.9", FIREFOX_UA, t0), v);
    const started = s.start(v, "openai", t0);
    assert.equal(s.live(v, t0 + SESSION_IDLE_MS - 1)?.id, started.id);
    assert.equal(s.live(v, t0 + SESSION_IDLE_MS + 1), null);
    s.start(v, "openai", t0);
    const tomorrow = Date.parse("2026-10-21T00:00:01Z");
    assert.notEqual(s.visitor("site", "203.0.113.9", FIREFOX_UA, tomorrow), v, "the salt changes with the UTC day");
    assert.equal(s.size, 0);
  });

  test("rejected hostnames: counts add up, the five seen last are kept", () => {
    const merged = mergeRejected(
      [{ host: "a.test", count: 2, lastSeenAt: "2026-10-20T10:00:00Z" }],
      [
        { host: "a.test", count: 1, lastSeenAt: "2026-10-20T11:00:00Z" },
        ...["b", "c", "d", "e", "f"].map((x, i) => ({ host: `${x}.test`, count: 1, lastSeenAt: `2026-10-20T0${i}:00:00Z` })),
      ],
    );
    assert.equal(merged.length, 5);
    assert.deepEqual(merged[0], { host: "a.test", count: 3, lastSeenAt: "2026-10-20T11:00:00Z" });
  });

  test("a session folds repeated events and starts at its AI-referred landing", () => {
    const at = (s: number) => new Date(Date.parse("2026-10-20T10:00:00Z") + s * 1000);
    const base = { session_id: "s", clock_suspect: false, host: "a.test", event_name: null, device: "mobile" };
    const s = sessionOf([
      { ...base, event_id: "2", type: "pageview", event_time: at(30), entry: false, platform_id: null, path: "/b" },
      { ...base, event_id: "1", type: "pageview", event_time: at(0), entry: true, platform_id: "openai", path: "/a" },
      { ...base, event_id: "2", type: "pageview", event_time: at(30), entry: false, platform_id: null, path: "/b" },
      { ...base, event_id: "3", type: "event", event_time: at(40), entry: false, platform_id: null, path: "/b", event_name: "signup" },
    ]);
    assert.deepEqual(
      { path: s?.landing.path, platform: s?.platform, pageviews: s?.pageviews, keys: s?.keyEvents, last: s?.lastAt.toISOString() },
      { path: "/a", platform: "openai", pageviews: 2, keys: { signup: 1 }, last: at(40).toISOString() },
    );
  });
});

describe("GET /v1/tag.js", () => {
  test("the built script, gzipped when asked, cacheable, 304 on its ETag", async () => {
    const plain = await fetch(`${collector.url}/v1/tag.js`, { headers: { "accept-encoding": "identity" } });
    assert.equal(plain.status, 200);
    assert.match(plain.headers.get("content-type") ?? "", /javascript/);
    assert.match(plain.headers.get("cache-control") ?? "", /public, max-age=3600/);
    const body = await plain.text();
    assert.match(body, /^\/\*! AllSight tag/);
    assert.ok(body.length < 8 * 1024, `the tag is ${body.length} bytes`);
    const etag = plain.headers.get("etag")!;
    const again = await fetch(`${collector.url}/v1/tag.js`, { headers: { "if-none-match": etag } });
    assert.equal(again.status, 304);
    const raw = await new Promise<Buffer>((resolve, reject) => {
      // fetch decodes gzip itself: ask with node:http to see the bytes.
      import("node:http").then(({ get }) =>
        get(`${collector.url}/v1/tag.js`, { headers: { "accept-encoding": "gzip" } }, (res) => {
          assert.equal(res.headers["content-encoding"], "gzip");
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks)));
        }).on("error", reject),
      );
    });
    assert.equal(gunzipSync(raw).toString("utf8"), body);
    assert.equal((await fetch(`${collector.url}/v1/tag.js`, { method: "POST" })).status, 405);
  });
});

describe("POST /v1/tag", () => {
  before(async () => {
    const setup = await h.ok("/internal/tag/create", { userId: user, siteId: site.siteId });
    tagId = setup.install.tagId;
    clearTagCache();
  });

  test("a bad body is a 400 naming the field; unknown tags are dropped silently with 202", async () => {
    const bad = await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "nope" })]));
    assert.equal(bad.status, 400);
    assert.match(bad.body.detail, /^events\[0\]\.path/);
    assert.equal((await postTag(collector.url, "{")).status, 400);
    assert.equal((await postTag(collector.url, tagBatch(generateTagId(), [pageview(site.host)]))).status, 202);
    const typed = await fetch(`${collector.url}/v1/tag`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "a=b" });
    assert.equal(typed.status, 400);
    const big = await postTag(collector.url, "x".repeat(17 * 1024));
    assert.equal(big.status, 413);
    assert.equal((await fetch(`${collector.url}/v1/tag`)).status, 405);
  });

  test("a visit from ChatGPT is stored with its next page and key event; someone else's views are only counted", async () => {
    // ChatGPT sends this visitor (Safari on an iPhone) to /pricing, then they open /contact and book a demo.
    const ai = { ...origin(), "user-agent": SAFARI_UA };
    const first = await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/pricing", ref: "https://chatgpt.com", utm: "chatgpt.com" })]), ai);
    assert.equal(first.status, 202);
    assert.equal(first.headers.get("access-control-allow-origin"), "*");
    const repeat = pageview(site.host, { path: "/contact", ref: `https://${site.host}` });
    await postTag(collector.url, tagBatch(tagId, [repeat, keyEvent(site.host, "book_demo", { path: "/contact" })]), ai);
    // The beacon retried: the same event again.
    await postTag(collector.url, tagBatch(tagId, [repeat]), ai);
    // Someone from Google, then their next page: no AI session, counts only.
    const human = { ...origin(), "user-agent": EDGE_UA };
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/blog/secret-token-123", ref: "https://www.google.com" })]), human);
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/about", ref: `https://${site.host}` }), keyEvent(site.host, "signup")]), human);
    // Typed the address (no referrer), no AI session: a landing, counted.
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/" })]), { ...origin(), "user-agent": FIREFOX_UA });
    await collector.flush();
    await runJobs();

    assert.equal(await count("select count(*) from raw.tag_events where site_id = $1 and type = 'pageview'", [site.siteId]), 3, "the AI visit's views, the retry kept in raw");
    assert.equal(await count("select count(*) from raw.tag_events where site_id = $1 and path like '/blog%'", [site.siteId]), 0, "nobody else's pages are stored");
    const columns = (await h.owner.query("select column_name from information_schema.columns where table_schema = 'raw' and table_name = 'tag_events'")).rows.map((r) => r.column_name);
    for (const forbidden of ["ip", "ua", "user_agent", "visitor", "visitor_hash"]) assert.ok(!columns.includes(forbidden), `raw.tag_events has no ${forbidden}`);

    const { rows: sessions } = await h.owner.query(
      `select s.platform_id, s.device, s.pageviews, s.key_events, p.path from facts.tag_sessions s
         join core.pages p on p.client_id = s.client_id and p.site_id = s.site_id and p.page_id = s.landing_page_id where s.site_id = $1`,
      [site.siteId],
    );
    assert.deepEqual(sessions, [{ platform_id: "openai", device: "mobile", pageviews: 2, key_events: { book_demo: 1 }, path: "/pricing" }]);
    const { rows: rollup } = await h.owner.query("select sessions, pageviews, key_events, converted_sessions from rollup.tag_page_day where site_id = $1", [site.siteId]);
    assert.deepEqual(rollup, [{ sessions: 1, pageviews: 2, key_events: 1, converted_sessions: 1 }]);
    assert.equal(await count("select events from rollup.tag_event_day where site_id = $1 and event_name = 'book_demo'", [site.siteId]), 1);
    assert.equal(await count("select count(*) from rollup.source_coverage_day where site_id = $1 and source = 'tag' and state = 'partial'", [site.siteId]), 1, "today is partial");

    const { rows: counters } = await h.owner.query(
      "select sum(views)::int as views, sum(landings)::int as landings, sum(ai_events)::int as ai from ops.tag_counters where site_id = $1",
      [site.siteId],
    );
    assert.deepEqual(counters[0], { views: 6, landings: 3, ai: 4 });
    const install = (await h.owner.query("select last_hit_at, last_hit_path, last_ai_at from core.tag_installs where site_id = $1", [site.siteId])).rows[0];
    assert.ok(install.last_hit_at && install.last_ai_at);
  });

  test("other hostnames, bots, automated browsers and Global Privacy Control are dropped and counted", async () => {
    const before = await h.owner.query("select coalesce(sum(other_host), 0)::int as o, coalesce(sum(bots), 0)::int as b, coalesce(sum(no_consent), 0)::int as n from ops.tag_counters where site_id = $1", [site.siteId]);
    await postTag(collector.url, tagBatch(tagId, [pageview("copycat.example", { ref: "https://chatgpt.com" })]), { origin: "https://copycat.example" });
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { ref: "https://chatgpt.com" })]), { origin: "https://copycat.example" });
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { ref: "https://chatgpt.com" })]), { ...origin(), "user-agent": "Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)" });
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { ref: "https://chatgpt.com" })], { wd: true }), origin());
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { ref: "https://chatgpt.com" })]), { ...origin(), "sec-gpc": "1" });
    await collector.flush();
    await runJobs();
    const after = (await h.owner.query("select sum(other_host)::int as o, sum(bots)::int as b, sum(no_consent)::int as n from ops.tag_counters where site_id = $1", [site.siteId])).rows[0];
    assert.deepEqual({ o: after.o - before.rows[0].o, b: after.b - before.rows[0].b, n: after.n - before.rows[0].n }, { o: 2, b: 2, n: 1 });
    assert.equal(await count("select count(*) from facts.tag_sessions where site_id = $1", [site.siteId]), 1, "no new visit from any of them");
    const setup = await h.ok("/internal/tag/get", { userId: user, siteId: site.siteId });
    assert.equal(setup.rejectedHosts[0].host, "copycat.example");
    assert.equal(setup.rejectedHosts[0].count, 2);
  });

  test("the browser's clock is corrected by its offset; a clock a day off is suspect; events a day old are late", async () => {
    const skew = 3 * 3_600_000;
    const ua = { ...origin(), "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15" };
    const ev = pageview(site.host, { path: "/clock", ref: "https://perplexity.ai", at: Date.now() - skew - 5_000 });
    await postTag(collector.url, tagBatch(tagId, [ev], { sent: Date.now() - skew }), ua);
    const suspect = pageview(site.host, { path: "/suspect", ref: "https://claude.ai", at: Date.now() - 3 * 86_400_000 });
    await postTag(collector.url, tagBatch(tagId, [suspect], { sent: Date.now() - 3 * 86_400_000 }), { ...ua, "user-agent": `${ua["user-agent"]} x` });
    const late = pageview(site.host, { path: "/late", ref: "https://claude.ai", at: Date.now() - 2 * 86_400_000 });
    await postTag(collector.url, tagBatch(tagId, [late]), { ...ua, "user-agent": `${ua["user-agent"]} y` });
    await collector.flush();
    await runJobs();
    const { rows } = await h.owner.query("select event_id::text as id, event_time, received_at, clock_suspect from raw.tag_events where site_id = $1 and path in ('/clock', '/suspect', '/late')", [site.siteId]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const corrected = byId.get(ev.id as string)!;
    assert.ok(Math.abs(corrected.received_at.getTime() - 5_000 - corrected.event_time.getTime()) < 2_000, "five seconds before it was received");
    assert.equal(byId.get(suspect.id as string)!.clock_suspect, true);
    assert.equal(byId.has(late.id as string), false);
  });

  test("a consent-mode tag drops events without consent, keeps granted ones, and verification tests always arrive", async () => {
    await h.ok("/internal/tag/settings", { userId: user, siteId: site.siteId, mode: "consent" });
    clearTagCache();
    const ua = { ...origin(), "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0" };
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/pending", ref: "https://chatgpt.com" })], { mode: "consent", consent: "pending" }), ua);
    await postTag(collector.url, tagBatch(tagId, [testHit(site.host, "Verify123", { path: "/welcome" })], { mode: "consent", consent: "pending" }), ua);
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/granted", ref: "https://chatgpt.com" })], { mode: "consent", consent: "granted" }), ua);
    await collector.flush();
    await runJobs();
    assert.equal(await count("select count(*) from raw.tag_events where site_id = $1 and path = '/pending'", [site.siteId]), 0);
    assert.equal(await count("select count(*) from raw.tag_events where site_id = $1 and path = '/granted'", [site.siteId]), 1);
    const verify = await h.ok("/internal/tag/verify", { userId: user, siteId: site.siteId, code: "Verify123" });
    assert.deepEqual({ seen: verify.seen, host: verify.host, path: verify.path, consent: verify.consent }, { seen: true, host: site.host, path: "/welcome", consent: "pending" });
    assert.equal((await h.ok("/internal/tag/verify", { userId: user, siteId: site.siteId, code: "Other12345" })).seen, false);
    assert.equal(await count("select count(*) from facts.tag_sessions where site_id = $1 and session_id in (select session_id from raw.tag_events where type = 'test')", [site.siteId]), 0, "tests are never counted");
    await h.ok("/internal/tag/settings", { userId: user, siteId: site.siteId, mode: "cookieless" });
    clearTagCache();
  });

  test("a disabled tag is ignored", async () => {
    await h.ok("/internal/tag/settings", { userId: user, siteId: site.siteId, enabled: false });
    clearTagCache();
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/off", ref: "https://chatgpt.com" })]), { ...origin(), "user-agent": "Off/1 Gecko Firefox/1" });
    await runJobs();
    assert.equal(await count("select count(*) from raw.tag_events where site_id = $1 and path = '/off'", [site.siteId]), 0);
    const setup = await h.ok("/internal/tag/settings", { userId: user, siteId: site.siteId, enabled: true });
    assert.equal(setup.install.enabled, true);
    clearTagCache();
  });

  test("the per-visitor limit counts what it drops", async () => {
    const strict = await startTagCollector({ tagLimits: { perIp: 1000, burstPerIp: 1000, perTag: 1000, burstPerTag: 1000, perVisitor: 1, burstPerVisitor: 2 } });
    try {
      for (let i = 0; i < 5; i++) await postTag(strict.url, tagBatch(tagId, [pageview(site.host, { path: `/burst-${i}` })]), { ...origin(), "user-agent": "Burst/1 Gecko Firefox/1" });
      await strict.flush();
      await runJobs();
    } finally {
      await strict.close();
    }
    assert.ok((await count("select sum(limited) from ops.tag_counters where site_id = $1", [site.siteId])) >= 3);
  });
});

describe("jobs and rollups", () => {
  test("running a tag.events job again changes nothing, and a rebuild from scratch matches", async () => {
    const snapshot = async () => ({
      sessions: (await h.owner.query("select session_id, day, pageviews, key_events from facts.tag_sessions where site_id = $1 order by 1", [site.siteId])).rows,
      pages: (await h.owner.query("select day, page_id, platform_id, device, sessions, pageviews, key_events from rollup.tag_page_day where site_id = $1 order by 1, 2, 3, 4", [site.siteId])).rows,
      events: (await h.owner.query("select day, platform_id, event_name, events, sessions from rollup.tag_event_day where site_id = $1 order by 1, 2, 3", [site.siteId])).rows,
    });
    const before = await snapshot();
    const { rows } = await h.owner.query("select * from raw.tag_events where site_id = $1 and type = 'pageview' order by received_at limit 1", [site.siteId]);
    const r = rows[0];
    const job: TagEventsJob = {
      clientId: site.clientId, siteId: site.siteId, receivedAt: r.received_at.toISOString(), tagVersion: r.tag_version, mode: r.mode, consent: r.consent,
      events: [{ id: r.event_id, type: r.type, sessionId: r.session_id, at: r.event_time.toISOString(), clockSuspect: r.clock_suspect, entry: r.entry, platform: r.platform_id,
        host: r.host, path: r.path, ref: r.referrer_origin, utm: r.utm_source, name: r.event_name, code: r.test_code, device: r.device }],
    };
    await processTagEvents(job);
    await runJobs();
    assert.deepEqual(await snapshot(), before);
    await rebuildSite(site.clientId, site.siteId, "tag");
    assert.deepEqual(await snapshot(), before);
  });

  test("tag.events and tag.counts for one site at once wait for each other, never deadlock", async () => {
    const { rows } = await h.owner.query("select session_id::text as id from facts.tag_sessions where site_id = $1 and platform_id = 'perplexity' limit 1", [site.siteId]);
    const sessionId = rows[0].id as string;
    const now = new Date();
    const events = (i: number): TagEventsJob => ({
      clientId: site.clientId, siteId: site.siteId, receivedAt: new Date(now.getTime() + i).toISOString(), tagVersion: "1.0.0", mode: "cookieless", consent: "none",
      events: [{ id: crypto.randomUUID(), type: "event", sessionId, at: now.toISOString(), clockSuspect: false, entry: false, platform: null, host: site.host, path: "/", ref: null, utm: null,
        name: "concurrent", code: null, device: "desktop" }],
    });
    const counts = { clientId: site.clientId, siteId: site.siteId, hours: {}, lastHit: { at: now.toISOString(), host: site.host, path: "/" }, rejected: [], tagVersion: "1.0.0" };
    // As on a site's first day: no coverage row for today yet, so every counts job marks today dirty too.
    await h.owner.query("delete from rollup.source_coverage_day where site_id = $1 and source = 'tag'", [site.siteId]);
    await Promise.all(Array.from({ length: 8 }, (_, i) => [processTagEvents(events(i)), recordTagCounts(counts)]).flat());
    const after = (await h.owner.query("select key_events from facts.tag_sessions where session_id = $1", [sessionId])).rows[0];
    assert.equal(after.key_events.concurrent, 8, "every concurrent event is in the session");
    await runJobs();
  });

  test("tag.close marks yesterday dirty until final", async () => {
    assert.equal(await closeTagDays(new Date(), [site.siteId]), 1);
    await runJobs();
    const { rows } = await h.owner.query(
      "select state, reason from rollup.source_coverage_day where site_id = $1 and source = 'tag' and day = (now() at time zone 'Europe/Madrid')::date - 1",
      [site.siteId],
    );
    // The tag was created today: yesterday is before its history.
    assert.deepEqual(rows, [{ state: "gap", reason: "before_history" }]);
  });

  test("the Traffic readers: days by platform, landing pages, key events, coverage", async () => {
    const today = (await h.owner.query("select (now() at time zone 'Europe/Madrid')::date::text as d")).rows[0].d;
    await inTenant({ organizationIds: [], clientIds: [site.clientId] }, async (tx) => {
      const days = await tagTrafficDays(tx, site, today, today);
      const openai = days.find((d) => d.platform === "openai")!;
      assert.equal(openai.convertedSessions, 1);
      assert.ok(openai.sessions >= 2);
      assert.ok(days.some((d) => d.platform === "perplexity"));
      assert.deepEqual(await tagTrafficDays(tx, site, today, today, { platforms: ["anthropic"] }), days.filter((d) => d.platform === "anthropic"));
      const pages = await tagLandingPages(tx, site, today, today, { folders: ["/pricing"] });
      assert.deepEqual(pages.map((p) => [p.path, p.platform, p.sessions]), [["/pricing", "openai", 1]]);
      assert.deepEqual((await tagKeyEvents(tx, site, today, today, { platforms: ["openai"] })).map((e) => [e.name, e.events]), [["book_demo", 1]]);
      const coverage = await tagCoverage(tx, site, today, today);
      assert.equal(coverage.days.get(today)?.state, "partial");
      assert.equal(coverage.historyFrom, today);
    });
  });
});

describe("/internal/tag", () => {
  test("the setup page's answer: install, health, counts, 14 days, what it measured", async () => {
    const setup = await h.ok("/internal/tag/get", { userId: user, siteId: site.siteId });
    assert.equal(setup.install.tagId, tagId);
    assert.equal(setup.state, "receiving");
    assert.match(setup.scriptUrl, /\/v1\/tag\.js$/);
    assert.match(setup.endpoint, /\/v1\/tag$/);
    assert.ok(setup.hosts.includes(site.host));
    assert.equal(setup.daily.length, 14);
    assert.ok(setup.daily.at(-1).views >= 6);
    assert.ok(setup.last24h.views >= 6);
    assert.equal(setup.measured.provenance, "measured");
    assert.ok(setup.measured.topPages.some((p: { path: string; keyEvents: number }) => p.path === "/pricing" && p.keyEvents === 1));
    assert.equal(setup.canManage, true);
    const sources = await h.ok("/internal/setup/connections", { userId: user, siteId: site.siteId, base: "/o/s" });
    const tag = sources.find((c: { provider: string }) => c.provider === "tag");
    assert.equal(tag.status, "healthy");
    assert.match(tag.externalProperty, /^as_tag_/);
    const checklist = await h.ok("/internal/setup/checklist", { userId: user, siteId: site.siteId, base: "/o/s" });
    assert.equal(checklist.items.find((i: { id: string }) => i.id === "tag").state, "done");
  });

  test("the answers compile against lib/data/types.ts", async () => {
    const setup = await h.ok("/internal/tag/get", { userId: user, siteId: site.siteId });
    const empty = await h.ok("/internal/tag/get", { userId: other, siteId: otherSite.siteId });
    const verified = await h.ok("/internal/tag/verify", { userId: user, siteId: site.siteId, code: "Verify123" });
    const missed = await h.ok("/internal/tag/verify", { userId: user, siteId: site.siteId, code: "Nothing123" });
    const { file, diagnostics } = compileAgainstUi([
      { name: "setup", type: "TagSetup", value: setup },
      { name: "empty", type: "TagSetup", value: empty },
      { name: "verified", type: "TagVerify", value: verified },
      { name: "missed", type: "TagVerify", value: missed },
    ]);
    assert.deepEqual(diagnostics, [], file);
  });

  test("creating twice keeps one tag; a site without one says not installed", async () => {
    assert.equal((await h.ok("/internal/tag/create", { userId: user, siteId: site.siteId })).install.tagId, tagId);
    const fresh = await h.ok("/internal/tag/get", { userId: other, siteId: otherSite.siteId });
    assert.equal(fresh.install, null);
    assert.equal(fresh.state, "not_installed");
    assert.equal((await h.post("/internal/tag/settings", { userId: other, siteId: otherSite.siteId, mode: "consent" })).status, 404);
    assert.equal((await h.post("/internal/tag/create", { userId: user, siteId: site.siteId, mode: "always" })).status, 400);
  });

  test("another tenant sees none of it; a viewer reads but can't change it", async () => {
    for (const [path, body] of [
      ["/internal/tag/get", {}],
      ["/internal/tag/create", {}],
      ["/internal/tag/settings", { mode: "consent" }],
      ["/internal/tag/verify", { code: "Verify123" }],
    ] as const) {
      const reply = await h.post(path, { userId: other, siteId: site.siteId, ...body });
      assert.equal(reply.status, 404, `${path} must not reveal another tenant's site`);
    }
    const viewer = await h.newUser("tag-viewer");
    await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [site.organizationId, viewer]);
    const read = await h.ok("/internal/tag/get", { userId: viewer, siteId: site.siteId });
    assert.equal(read.canManage, false);
    assert.equal((await h.post("/internal/tag/settings", { userId: viewer, siteId: site.siteId, enabled: false })).status, 403);
    assert.equal((await h.post("/internal/tag/create", { userId: viewer, siteId: site.siteId })).status, 403);
  });
});
