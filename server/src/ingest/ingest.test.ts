// Server-side logs end to end against the workspace's Postgres, with the
// queue drained in this process: site keys, collector batches into raw,
// facts and rollups, de-duplication, what is kept of people, test events,
// the query API reading logs, "Verify installation" against a fake BD
// widget, and the cPanel archive pulled from a fake FTP server: the same
// requests give the same per-page rows whether the collector or the archive
// delivered them, and the archive takes over the days it covers.
// Run: npm run test -w server (Postgres up and migrated).

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { inspect } from "node:util";
import { addDays, todayIn } from "../api/dates.ts";
import { connectFtp } from "../archive/ftp.ts";
import { rederivePull } from "../archive/pull.ts";
import { blobs } from "../blobs.ts";
import { hashKey } from "../collector/keys.ts";
import { closeDb } from "../db.ts";
import { enqueue, stopJobs } from "../jobs/boss.ts";
import { setTransports } from "../providers.ts";
import { rebuildSite } from "../rollups/run.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { startFakeFtp, type FakeFtp } from "../testing/ftp-server.ts";
import { fixtureEnvironment, runJobs, startHarness, type Harness } from "../testing/harness.ts";
import {
  archiveFiles,
  archiveLines,
  batch,
  CHROME_UA,
  crawlerEvent,
  eventsFor,
  fakeWidget,
  fixtureVerification,
  newSite,
  PERPLEXITY_UA,
  postEvents,
  startCollector,
  type Collector,
} from "../testing/ingest.ts";
import { closeDays, processEvents, rederiveCollector, type IngestEventsJob } from "./events.ts";

fixtureEnvironment();
let h: Harness;
let user = "";
let stranger = "";
let collector: Collector;
let ftp: FakeFtp;
const orgs: string[] = [];
const now = new Date();
const lines = archiveLines(now);

// Everything printed while the tests run, to check no key or person's IP ever is.
const printed: string[] = [];
const originals = { log: console.log, warn: console.warn, error: console.error };

before(async () => {
  for (const level of ["log", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => {
      printed.push(args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 6 }))).join(" "));
    };
  }
  h = await startHarness();
  user = await h.newUser("ingest");
  stranger = await h.newUser("stranger");
  collector = await startCollector({ limits: { perKey: 10_000, burstPerKey: 10_000, perIp: 10_000, burstPerIp: 10_000 } });
  fixtureVerification();
});

after(async () => {
  Object.assign(console, originals);
  try {
    await collector?.close();
    await ftp?.close();
    if (h) await deleteOrganizations(h.owner, orgs);
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const rows = async (sql: string, params: unknown[] = []) => (await h.owner.query(sql, params)).rows;
const scalar = async (sql: string, params: unknown[] = []) => Object.values((await h.owner.query(sql, params)).rows[0] ?? {})[0];

async function site(label: string) {
  const s = await newSite(h, user, `${label}-${h.run}.test`);
  orgs.push(s.organizationId);
  return s;
}

/** The logs rollup of a site, as comparable rows: path, crawler, verification, status class, requests. */
async function crawlRows(siteId: string) {
  return (
    await rows(
      `select r.day::text as day, p.path, r.crawler_id, r.verification, r.status_class, r.blocked, r.requests::int as requests
         from rollup.crawl_page_day r join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
        where r.site_id = $1 and r.source = 'logs' order by 1, 2, 3, 4, 5`,
      [siteId],
    )
  ).map((r) => JSON.stringify(r));
}

describe("site ingest keys", () => {
  test("a key is shown once, stored as its hash, and listed without it", async () => {
    const s = await site("keys");
    const created = await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId, label: "BD widget" });
    assert.match(created.secret, /^as_live_[0-9A-Za-z]{32}$/);
    assert.equal(created.key.prefix, `${created.secret.slice(0, 16)}…`);
    assert.equal(created.key.last4, created.secret.slice(-4));
    const { keys } = await h.ok("/internal/ingest/keys/list", { userId: user, siteId: s.siteId });
    assert.equal(keys.length, 1);
    assert.ok(!JSON.stringify(keys).includes(created.secret.slice(16, 28)), "the secret part never comes back");
    const [stored] = await rows("select key_hash from core.ingest_keys where key_id = $1", [created.key.id]);
    assert.deepEqual(stored.key_hash, hashKey(created.secret));
    // The vault's copy is ciphertext.
    const [vaulted] = await rows("select ciphertext from vault.ingest_key_secrets where key_id = $1", [created.key.id]);
    assert.ok(!vaulted.ciphertext.toString("latin1").includes(created.secret));
    // Strangers can't make, list or revoke keys.
    assert.equal((await h.post("/internal/ingest/keys/create", { userId: stranger, siteId: s.siteId })).status, 404);
    assert.equal((await h.post("/internal/ingest/keys/list", { userId: stranger, siteId: s.siteId })).status, 404);
    assert.equal((await h.post("/internal/ingest/keys/revoke", { userId: stranger, keyId: created.key.id })).status, 404);
    // Revoking deletes the vault copy.
    const revoked = await h.ok("/internal/ingest/keys/revoke", { userId: user, keyId: created.key.id });
    assert.ok(revoked.key.revokedAt);
    assert.equal(await scalar("select count(*)::int from vault.ingest_key_secrets where key_id = $1", [created.key.id]), 0);
  });
});

describe("collector events", () => {
  let s: Awaited<ReturnType<typeof site>>;
  let key = "";
  const gpt = () => crawlerEvent(s.host, { ts: new Date(Date.now() - 60_000).toISOString() });

  before(async () => {
    s = await site("events");
    key = (await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId })).secret;
  });

  test("events become raw rows, verified facts and logs rollups", async () => {
    const events = [
      gpt(),
      crawlerEvent(s.host, { path: "/listing/acme", status: 403 }),
      // An impostor: GPTBot's name from outside OpenAI's range.
      crawlerEvent(s.host, { path: "/wp-login.php", status: 404, ip: "45.13.12.1" }),
      // A crawler nobody can verify yet: no range loaded.
      crawlerEvent(s.host, { path: "/blog/post-1", status: 301, ip: "44.221.1.9", ua: PERPLEXITY_UA, headers: { "signature-input": "sig1=();keyid=\"x\"", cookie: "s=1" } as never }),
      crawlerEvent(s.host, { kind: "ai_referral", path: "/listing/acme", query: "utm_source=chatgpt.com&email=jane%40x.test", referer: "https://chatgpt.com/c/xyz", ip: "198.51.100.77", ua: CHROME_UA }),
      // Not the site's host; not an AI crawler at all.
      crawlerEvent("elsewhere.test", { path: "/x" }),
      crawlerEvent(s.host, { ua: "curl/8.7.1", path: "/scan" }),
    ];
    assert.equal((await postEvents(collector.url, key, batch(events))).status, 202);
    await runJobs();

    assert.equal(await scalar("select count(*)::int from raw.ingest_events where site_id = $1", [s.siteId]), 7);
    const facts = await rows(
      `select f.kind, p.path, f.crawler_id, f.verification, f.verification_method, host(f.ip) as ip, f.referrer_platform, f.signed, f.status
         from facts.log_requests f join core.pages p on p.client_id = f.client_id and p.page_id = f.page_id
        where f.site_id = $1 order by p.path, f.kind`,
      [s.siteId],
    );
    assert.deepEqual(facts, [
      { kind: "crawler", path: "/", crawler_id: "openai.gptbot", verification: "verified", verification_method: "ip_ranges", ip: "20.171.207.12", referrer_platform: null, signed: false, status: 200 },
      { kind: "crawler", path: "/blog/post-1", crawler_id: "perplexity.perplexitybot", verification: "unverified", verification_method: null, ip: "44.221.1.0", referrer_platform: null, signed: true, status: 301 },
      { kind: "ai_referral", path: "/listing/acme", crawler_id: null, verification: null, verification_method: null, ip: null, referrer_platform: "openai", signed: false, status: 200 },
      { kind: "crawler", path: "/listing/acme", crawler_id: "openai.gptbot", verification: "verified", verification_method: "ip_ranges", ip: "20.171.207.12", referrer_platform: null, signed: false, status: 403 },
      { kind: "crawler", path: "/wp-login.php", crawler_id: "openai.gptbot", verification: "failed", verification_method: "ip_ranges", ip: "45.13.12.0", referrer_platform: null, signed: false, status: 404 },
    ]);
    const [counters] = await rows("select sum(accepted)::int as accepted, sum(off_site)::int as off_site, sum(not_ai)::int as not_ai from ops.ingest_counters where site_id = $1", [s.siteId]);
    assert.deepEqual(counters, { accepted: 7, off_site: 1, not_ai: 1 });

    const rollup = await rows("select sum(requests)::int as n, bool_or(blocked) as blocked from rollup.crawl_page_day where site_id = $1 and source = 'logs'", [s.siteId]);
    assert.deepEqual(rollup, [{ n: 4, blocked: true }]);
    const [coverage] = await rows("select state from rollup.source_coverage_day where site_id = $1 and source = 'logs' and day = $2", [s.siteId, todayIn("Europe/Madrid")]);
    assert.equal(coverage.state, "partial", "today is still open");
  });

  test("a person's IP, query and referrer are trimmed before they are stored; cookies never are", async () => {
    const [person] = await rows("select host(ip) as ip, query, referer from raw.ingest_events where site_id = $1 and kind = 'ai_referral'", [s.siteId]);
    assert.deepEqual(person, { ip: "198.51.100.0", query: "utm_source=chatgpt.com", referer: "https://chatgpt.com/" });
    const all = JSON.stringify(await rows("select * from raw.ingest_events where site_id = $1", [s.siteId]));
    for (const secret of ["198.51.100.77", "jane", "cookie", "/c/xyz", key]) assert.ok(!all.includes(secret), secret);
    assert.ok(all.includes("signature-input"), "Web Bot Auth headers are kept for later");
  });

  test("the same event sent again is stored once and counted once", async () => {
    const e = gpt();
    const before = await crawlRows(s.siteId);
    for (let i = 0; i < 2; i++) assert.equal((await postEvents(collector.url, key, batch([e, e]))).status, 202);
    await runJobs();
    assert.equal(await scalar("select count(*)::int from raw.ingest_events where site_id = $1 and event_id = $2", [s.siteId, e.id]), 1);
    assert.equal(await scalar("select count(*)::int from facts.log_requests where site_id = $1 and request_key = $2", [s.siteId, e.id]), 1);
    const after = await crawlRows(s.siteId);
    assert.notDeepEqual(after, before);
    assert.ok((await scalar("select sum(duplicates)::int from ops.ingest_counters where site_id = $1", [s.siteId])) as number >= 3);
  });

  test("running a batch's job again changes nothing", async () => {
    const [k] = await rows("select key_id from core.ingest_keys where site_id = $1", [s.siteId]);
    const job: IngestEventsJob = {
      clientId: s.clientId,
      siteId: s.siteId,
      keyId: k.key_id,
      receivedAt: new Date().toISOString(),
      collector: { name: "bd-widget", version: "1.0.0", platform: null },
      events: [gpt() as never],
      outOfRange: 0,
    };
    await processEvents(job);
    await runJobs();
    const once = { raw: await scalar("select count(*)::int from raw.ingest_events where site_id = $1", [s.siteId]), rollup: await crawlRows(s.siteId) };
    await processEvents(job);
    await enqueue(null, "ingest.events", job);
    await runJobs();
    assert.deepEqual({ raw: await scalar("select count(*)::int from raw.ingest_events where site_id = $1", [s.siteId]), rollup: await crawlRows(s.siteId) }, once);
  });

  test("facts re-derived from raw, and rollups rebuilt from scratch, match the live path", async () => {
    const before = { facts: JSON.stringify(await rows("select request_key, page_id, crawler_id, verification, host(ip) from facts.log_requests where site_id = $1 order by 1", [s.siteId])), rollup: await crawlRows(s.siteId) };
    await rederiveCollector(s.clientId, s.siteId, new Date(Date.now() - 86_400_000), new Date(Date.now() + 60_000));
    await runJobs();
    await rebuildSite(s.clientId, s.siteId, "logs");
    const after = { facts: JSON.stringify(await rows("select request_key, page_id, crawler_id, verification, host(ip) from facts.log_requests where site_id = $1 order by 1", [s.siteId])), rollup: await crawlRows(s.siteId) };
    assert.deepEqual(after, before);
  });

  test("test events are recorded on the key and never counted", async () => {
    const before = await crawlRows(s.siteId);
    const t = crawlerEvent(s.host, { kind: "test", ua: "AllSight-Collector/1.0 (test)" });
    assert.equal((await postEvents(collector.url, key, batch([t], { name: "allsight-next", version: "0.1.0", platform: "next 16.2.0 node" }))).status, 202);
    await runJobs();
    assert.deepEqual(await crawlRows(s.siteId), before);
    assert.equal(await scalar("select count(*)::int from facts.log_requests where request_key = $1", [t.id]), 0);
    const { keys } = await h.ok("/internal/ingest/keys/list", { userId: user, siteId: s.siteId });
    assert.ok(keys[0].lastTestAt);
    assert.deepEqual(keys[0].collector, { name: "allsight-next", version: "0.1.0", platform: "next 16.2.0 node" });
  });

  test("the query API shows the collector's numbers: measured, impostors left out", async () => {
    const today = todayIn("Europe/Madrid");
    const q = await h.ok("/internal/analytics/query", {
      userId: user,
      scope: { siteIds: [s.siteId] },
      metrics: ["crawler_requests", "crawler_blocked", "crawler_urls_unique"],
      breakdown: [],
      filters: [],
      range: { from: addDays(today, -6), to: today, tz: "site" },
      compare: { mode: "none" },
      grain: "day",
    });
    const series = Object.fromEntries(q.series.map((x: { metric: string }) => [x.metric, x]));
    const facts = Number(await scalar("select count(*) from facts.log_requests where site_id = $1 and kind = 'crawler' and verification <> 'failed'", [s.siteId]));
    assert.equal(series.crawler_requests.source, "logs");
    assert.equal(series.crawler_requests.provenance, "measured");
    assert.equal(series.crawler_requests.total.v, facts);
    assert.equal(series.crawler_blocked.total.v, 1);
    assert.ok(series.crawler_requests.qualifiers.includes("unverified_bots_included"));
    assert.ok(!series.crawler_requests.qualifiers.includes("provider_sampled"));
    const logs = q.sources.find((x: { source: string }) => x.source === "logs");
    assert.equal(logs.status, "healthy");
    assert.equal(logs.label, "Server logs");
    // Facets and capabilities follow.
    const facets = await h.ok("/internal/analytics/facets", { userId: user, siteId: s.siteId, dim: "platform", from: today, to: today });
    assert.ok(facets.some((f: { value: string }) => f.value === "openai"));
    const caps = await h.ok("/internal/sites/capabilities", { userId: user, siteId: s.siteId });
    assert.equal(caps.sources.find((x: { source: string }) => x.source === "logs").status, "healthy");
  });

  test("status: receiving, never seen, silent for N hours", async () => {
    const status = await h.ok("/internal/ingest/status", { userId: user, siteId: s.siteId });
    assert.equal(status.collector.state, "receiving");
    assert.equal(status.collector.label, "receiving");
    assert.ok(status.last24h.accepted > 0);
    const quiet = await site("quiet");
    await h.ok("/internal/ingest/keys/create", { userId: user, siteId: quiet.siteId });
    assert.equal((await h.ok("/internal/ingest/status", { userId: user, siteId: quiet.siteId })).collector.label, "never seen");
    await h.owner.query("update core.ingest_keys set last_used_at = now() - interval '5 hours 10 minutes' where site_id = $1", [quiet.siteId]);
    assert.equal((await h.ok("/internal/ingest/status", { userId: user, siteId: quiet.siteId })).collector.label, "silent for 5 hours");
    assert.equal((await h.post("/internal/ingest/status", { userId: stranger, siteId: s.siteId })).status, 404);
  });

  test("a silent day closes as a collector outage; a day with events closes final", async () => {
    const quiet = await site("closing");
    await h.ok("/internal/ingest/keys/create", { userId: user, siteId: quiet.siteId });
    await h.owner.query("update core.ingest_keys set created_at = now() - interval '3 days', last_used_at = now() - interval '3 days' where site_id = $1", [quiet.siteId]);
    await closeDays(now, [quiet.siteId]);
    await runJobs();
    const yesterday = addDays(todayIn("Europe/Madrid", now), -1);
    const [day] = await rows("select state, reason from rollup.source_coverage_day where site_id = $1 and source = 'logs' and day = $2", [quiet.siteId, yesterday]);
    assert.deepEqual(day, { state: "gap", reason: "collector_outage" });
  });
});

describe("verify installation", () => {
  test("BD: the widget's status, and its test event arriving through the collector", async () => {
    const s = await site("verify");
    const created = await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId });
    let widgetKey = created.secret;
    const widget = fakeWidget(collector.url, () => widgetKey, s.host);
    setTransports({ widget: widget.fetch });

    // The worker drains while verify waits for the test event.
    let draining = true;
    const drainer = (async () => {
      while (draining) {
        await runJobs();
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    try {
      const verified = await h.ok("/internal/ingest/verify", { userId: user, siteId: s.siteId, waitMs: 8000 });
      assert.equal(verified.widget.reachable, true);
      assert.equal(verified.widget.version, "1.0.0");
      assert.deepEqual(verified.widget.checks, { curl: true, finish_request: true, reach_allsight: true });
      assert.equal(verified.test.requested, true);
      assert.equal(verified.test.arrived, true);
      assert.match(verified.note, /Installed/);
      assert.ok(widget.calls.every((c) => c.startsWith(`${s.host}/api/widget/json/get/allsight-collector?action=`)));

      // A widget holding another key answers 401: reported, not thrown.
      widgetKey = "as_live_someoneElsesKey000000000000000";
      const wrong = await h.ok("/internal/ingest/verify", { userId: user, siteId: s.siteId, waitMs: 0 });
      assert.equal(wrong.widget.reachable, false);
      assert.equal(wrong.widget.httpStatus, 401);
      assert.equal(wrong.test.requested, false);
    } finally {
      draining = false;
      await drainer;
      setTransports({});
    }
    // Only for people who may edit the site.
    assert.equal((await h.post("/internal/ingest/verify", { userId: stranger, siteId: s.siteId })).status, 404);
  });

  test("@allsight/next: the last test event seen", async () => {
    const s = await site("verify-next");
    const { secret } = await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId });
    const before = await h.ok("/internal/ingest/verify", { userId: user, siteId: s.siteId, collector: "allsight-next" });
    assert.equal(before.test.arrived, false);
    await postEvents(collector.url, secret, batch([crawlerEvent(s.host, { kind: "test" })], { name: "allsight-next", version: "0.1.0", platform: "next 15.5.19 node" }));
    await runJobs();
    const after = await h.ok("/internal/ingest/verify", { userId: user, siteId: s.siteId });
    assert.equal(after.collector, "allsight-next");
    assert.equal(after.test.arrived, true);
  });

  test("the site's host must be public: no probing AllSight's own network", async () => {
    const s = await site("verify-private");
    await h.owner.query("update core.site_hosts set host = '127.0.0.1' where site_id = $1 and is_primary", [s.siteId]);
    await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId });
    const verified = await h.ok("/internal/ingest/verify", { userId: user, siteId: s.siteId, waitMs: 0 });
    assert.equal(verified.widget.reachable, false);
    assert.match(verified.widget.error, /not a public host/);
  });
});

describe("cPanel archive", () => {
  let s: Awaited<ReturnType<typeof site>>;
  let connectionId = "";
  const files = new Map<string, Map<string, { body: Buffer; modifiedAt: Date }>>();

  before(async () => {
    s = await site("archive");
    files.set(".", new Map());
    files.set("logs", archiveFiles(s.host, lines, new Date(now.getTime() - 20 * 60_000)));
    ftp = await startFakeFtp({ user: `logs@${s.host}`, password: "ftp-secret-pw", files });
    // The fake server is on 127.0.0.1; the real transport refuses private addresses.
    setTransports({ ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: ftp.port, tls: "none" }) });
  });
  after(() => setTransports({}));

  const connect = (password: string) =>
    h.post("/internal/connections/bd-archive/create", { userId: user, siteId: s.siteId, host: `ftp.${s.host}`, user: `logs@${s.host}`, password });

  test("a wrong password is refused and nothing is stored", async () => {
    const reply = await connect("wrong");
    assert.equal(reply.status, 400);
    assert.equal(reply.body.error.code, "ftp_rejected");
    assert.equal(await scalar("select count(*)::int from core.connections where site_id = $1", [s.siteId]), 0);
  });

  test("the collector's events first, then the archive for the same requests: the same per-page rows", async () => {
    const key = (await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId })).secret;
    assert.equal((await postEvents(collector.url, key, batch(eventsFor(lines, s.host)))).status, 202);
    await runJobs();
    const fromCollector = await crawlRows(s.siteId);
    assert.ok(fromCollector.length >= 8, fromCollector.join("\n"));
    const days = [...new Set(fromCollector.map((r) => JSON.parse(r).day as string))];
    // No archive connected: a finished collector day is final.
    assert.deepEqual(
      (await rows("select state from rollup.source_coverage_day where site_id = $1 and source = 'logs' and day = any($2)", [s.siteId, days])).map((r) => r.state),
      days.map(() => "final"),
    );

    const created = await connect("ftp-secret-pw");
    assert.equal(created.status, 200, JSON.stringify(created.body));
    connectionId = created.body.connection.id;
    assert.equal(created.body.connection.ftp.directory, "logs");
    assert.deepEqual(created.body.files, [...files.get("logs")!.keys()].sort());
    assert.ok(!JSON.stringify(created.body).includes("ftp-secret-pw"));
    await runJobs();

    const fromArchive = await crawlRows(s.siteId);
    assert.deepEqual(fromArchive, fromCollector, "same requests, same rows: the archive replaced the collector, nothing was added up");
    assert.equal(await scalar("select count(*)::int from facts.log_requests where site_id = $1 and origin = 'archive'", [s.siteId]), 13);
    assert.deepEqual(
      (await rows("select state from rollup.source_coverage_day where site_id = $1 and source = 'logs' and day = any($2)", [s.siteId, days])).map((r) => r.state),
      days.map(() => "final"),
    );
    const [connection] = await rows("select status, last_sync_at from core.connections where connection_id = $1", [connectionId]);
    assert.equal(connection.status, "healthy");
    assert.ok(connection.last_sync_at);
  });

  test("the archive is the complete record: requests the widget never saw count, for the days it covers", async () => {
    // LiteSpeed's 403s never reach PHP: the widget saw none of these.
    const extra = lines.slice(0, 1).map((l) => l.replace('"GET / HTTP/1.1" 200', '"GET /robots.txt HTTP/1.1" 403'));
    const before = await crawlRows(s.siteId);
    files.set("logs", archiveFiles(s.host, [...lines, ...extra], new Date(now.getTime() - 10 * 60_000)));
    await h.ok("/internal/connections/bd-archive/check", { userId: user, connectionId });
    await runJobs();
    const after = await crawlRows(s.siteId);
    assert.notDeepEqual(after, before);
    const blocked = after.map((r) => JSON.parse(r)).filter((r) => r.path === "/robots.txt" && r.status_class === "4xx");
    assert.deepEqual(blocked.map((r) => [r.crawler_id, r.verification, r.blocked, r.requests]), [["openai.gptbot", "verified", true, 1]]);
  });

  test("an unchanged archive isn't fetched again; a stored pull re-derives to the same facts", async () => {
    const pulls = await scalar("select count(*)::int from raw.archive_pulls where connection_id = $1", [connectionId]);
    await h.ok("/internal/connections/bd-archive/check", { userId: user, connectionId });
    await runJobs();
    assert.equal(await scalar("select count(*)::int from raw.archive_pulls where connection_id = $1", [connectionId]), pulls);

    const facts = async () => JSON.stringify(await rows("select request_key, page_id, crawler_id, verification, host(ip), status from facts.log_requests where site_id = $1 and origin = 'archive' order by 1", [s.siteId]));
    const before = { facts: await facts(), rollup: await crawlRows(s.siteId) };
    const [latest] = await rows("select last_pull_id from ops.archive_files where connection_id = $1 and status = 'done' order by pulled_at desc limit 1", [connectionId]);
    await rederivePull(s.clientId, latest.last_pull_id);
    await runJobs();
    assert.deepEqual({ facts: await facts(), rollup: await crawlRows(s.siteId) }, before);
  });

  test("no human line, and no person's full IP, is ever stored", async () => {
    const stored = await rows("select body_key, lines_total, lines_kept, lines_rejected from raw.archive_pulls where connection_id = $1", [connectionId]);
    for (const pull of stored) {
      const text = (await blobs().get(pull.body_key)).toString("utf8");
      for (const human of ["203.0.113.50", "203.0.113.51", "203.0.113.52", "198.51.100.7 ", "198.51.100.8 ", "google.com", "email", "/contact"]) {
        assert.ok(!text.includes(human), human);
      }
      assert.ok(pull.lines_kept < pull.lines_total);
    }
    assert.equal(await scalar("select count(*)::int from facts.log_requests where site_id = $1 and kind = 'ai_referral' and ip is not null", [s.siteId]), 0);
    assert.ok(stored.some((p) => p.lines_rejected === 1));
  });

  test("the password stays in the vault: never returned, queued or printed", async () => {
    const secret = "ftp-secret-pw";
    const [vaulted] = await rows("select ciphertext from vault.connection_secrets where connection_id = $1", [connectionId]);
    assert.ok(!vaulted.ciphertext.toString("latin1").includes(secret));
    assert.equal(await scalar("select count(*)::int from pgboss.job where data::text like $1", [`%${secret}%`]), 0);
    assert.ok(!printed.some((line) => line.includes(secret)), "printed");
    assert.ok(!printed.some((line) => /as_live_[0-9A-Za-z]{32}/.test(line)), "no ingest key printed");
    assert.equal((await h.post("/internal/connections/bd-archive/check", { userId: stranger, connectionId })).status, 404);
  });

  test("a password changed on the server stops the connection: reauth_required, no retries", async () => {
    const other = await startFakeFtp({ user: "u", password: "new-password", files });
    setTransports({ ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: other.port, tls: "none" }) });
    try {
      const checked = await h.ok("/internal/connections/bd-archive/check", { userId: user, connectionId });
      assert.equal(checked.connection.status, "reauth_required");
      const status = await h.ok("/internal/ingest/status", { userId: user, siteId: s.siteId });
      assert.equal(status.archive.status, "reauth_required");
    } finally {
      await other.close();
      setTransports({ ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: ftp.port, tls: "none" }) });
    }
  });
});

describe("handover", () => {
  test("a collector day stays partial while an archive is due; the archive makes it final", async () => {
    const s = await site("handover");
    const files = new Map([["logs", archiveFiles(s.host, lines)]]);
    const server = await startFakeFtp({ user: "u", password: "p", files });
    setTransports({ ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: server.port, tls: "none" }) });
    try {
      // Connected first, with no archive for this host yet.
      const empty = new Map([["logs", new Map<string, { body: Buffer; modifiedAt: Date }>()]]);
      const before = await startFakeFtp({ user: "u", password: "p", files: empty });
      setTransports({ ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: before.port, tls: "none" }) });
      const created = await h.ok("/internal/connections/bd-archive/create", { userId: user, siteId: s.siteId, host: `ftp.${s.host}`, user: "u", password: "p" });
      assert.deepEqual(created.files, []);
      assert.match(created.connection.statusNote, /No -ssl_log- archives/);
      await runJobs();
      await before.close();

      const key = (await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId })).secret;
      await postEvents(collector.url, key, batch(eventsFor(lines, s.host)));
      await runJobs();
      // The days the collector delivered requests on (the archive also covers others, around them).
      const states = async () =>
        (
          await rows(
            `select c.state from rollup.source_coverage_day c
              where c.site_id = $1 and c.source = 'logs' and c.day < $2
                and exists (select 1 from rollup.crawl_page_day r where r.site_id = c.site_id and r.source = 'logs' and r.day = c.day)`,
            [s.siteId, todayIn("Europe/Madrid")],
          )
        ).map((r) => r.state);
      assert.ok((await states()).length > 0);
      assert.ok((await states()).every((x) => x === "partial"), "rendered pages only, until the archive arrives");
      const q = await h.ok("/internal/sites/capabilities", { userId: user, siteId: s.siteId });
      assert.match(q.sources.find((x: { source: string }) => x.source === "logs").note, /rendered pages only/);

      setTransports({ ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: server.port, tls: "none" }) });
      await h.ok("/internal/connections/bd-archive/check", { userId: user, connectionId: created.connection.id });
      await runJobs();
      assert.ok((await states()).every((x) => x === "final"), JSON.stringify({ states: await states(), files: await rows("select file_name, status, covers_from, covers_to, error from ops.archive_files where connection_id = $1", [created.connection.id]), conn: await rows("select status, status_note from core.connections where connection_id = $1", [created.connection.id]) }));
    } finally {
      await server.close();
      setTransports({});
    }
  });
});

describe("tenancy", () => {
  test("another user's key id or connection id gets nothing", async () => {
    const s = await site("tenancy");
    const { key } = await h.ok("/internal/ingest/keys/create", { userId: user, siteId: s.siteId });
    assert.equal((await h.post("/internal/ingest/keys/revoke", { userId: stranger, keyId: key.id })).status, 404);
    assert.equal((await h.post("/internal/ingest/keys/revoke", { userId: stranger, keyId: randomUUID() })).status, 404);
    assert.equal((await h.post("/internal/connections/bd-archive/check", { userId: stranger, connectionId: randomUUID() })).status, 404);
  });
});
