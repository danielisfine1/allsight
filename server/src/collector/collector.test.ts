// The public collector over HTTP, against the workspace's Postgres: the
// contract's answers (202, 400, 401, 413, 429), that it serves nothing but
// /v1/events and /health, that it answers 202 fast, and a burst of a
// thousand requests that must all get a quick 202.
// Run: npm run test -w server (Postgres up and migrated).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { fixtureEnvironment, runJobs, startHarness, type Harness } from "../testing/harness.ts";
import { batch, crawlerEvent, newSite, postEvents, startCollector, type Collector } from "../testing/ingest.ts";
import { clearKeyCache } from "./keys.ts";

fixtureEnvironment();
let h: Harness;
let user = "";
let site: Awaited<ReturnType<typeof newSite>>;
let key = "";
let keyId = "";
let collector: Collector;
// Generous limits: the burst below must not trip them.
const limits = { perKey: 10_000, burstPerKey: 10_000, perIp: 10_000, burstPerIp: 10_000 };

before(async () => {
  h = await startHarness();
  user = await h.newUser("collector");
  site = await newSite(h, user, `collector-${h.run}.test`);
  const created = await h.ok("/internal/ingest/keys/create", { userId: user, siteId: site.siteId, label: "Test widget" });
  key = created.secret;
  keyId = created.key.id;
  collector = await startCollector({ limits });
});

after(async () => {
  try {
    await collector?.close();
    if (h) await deleteOrganizations(h.owner, [site?.organizationId].filter((id): id is string => Boolean(id)));
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const count = async (sql: string, params: unknown[]) => Number(Object.values((await h.owner.query(sql, params)).rows[0] ?? {})[0] ?? 0);

describe("POST /v1/events", () => {
  test("a valid batch is accepted with 202 and no body, and stored by the worker", async () => {
    const sent = await postEvents(collector.url, key, batch([crawlerEvent(site.host), crawlerEvent(site.host, { path: "/about" })]));
    assert.equal(sent.status, 202);
    assert.equal(sent.body, null);
    assert.equal(sent.headers.get("cache-control"), "no-store");
    await runJobs();
    assert.equal(await count("select count(*) from raw.ingest_events where site_id = $1", [site.siteId]), 2);
  });

  test("no key, a malformed key, an unknown key or a revoked one: 401", async () => {
    const body = batch([crawlerEvent(site.host)]);
    for (const k of [null, "not-a-key", `as_live_${"a".repeat(32)}`]) {
      const sent = await postEvents(collector.url, k, body);
      assert.equal(sent.status, 401, String(k));
      assert.equal(sent.body.error, "unauthorized");
    }
    // Basic, not Bearer
    assert.equal((await postEvents(collector.url, null, body, { authorization: `Basic ${key}` })).status, 401);

    const other = await h.ok("/internal/ingest/keys/create", { userId: user, siteId: site.siteId });
    assert.equal((await postEvents(collector.url, other.secret, body)).status, 202);
    await h.ok("/internal/ingest/keys/revoke", { userId: user, keyId: other.key.id });
    // The collector's cache keeps a key a minute; a minute later it's refused.
    clearKeyCache();
    assert.equal((await postEvents(collector.url, other.secret, body)).status, 401);
    // A key that differs only after its prefix is someone guessing.
    const forged = `${other.secret.slice(0, 16)}${"Z".repeat(24)}`;
    assert.equal((await postEvents(collector.url, forged, body)).status, 401);
  });

  test("a body that breaks the contract: 400 { error, detail } naming the field", async () => {
    const cases: Array<[unknown, RegExp]> = [
      ["{not json", /JSON/],
      [{ v: 1 }, /collector/],
      [batch([]), /events/],
      [batch([crawlerEvent(site.host, { ts: "yesterday" })]), /events\[0\]\.ts/],
      [batch([crawlerEvent(site.host), crawlerEvent(site.host, { kind: "bot" as never })]), /events\[1\]\.kind/],
    ];
    for (const [body, detail] of cases) {
      const sent = await postEvents(collector.url, key, body);
      assert.equal(sent.status, 400, JSON.stringify(body));
      assert.equal(sent.body.error, "invalid_body");
      assert.match(sent.body.detail, detail);
    }
    const plain = await postEvents(collector.url, key, JSON.stringify(batch([crawlerEvent(site.host)])), { "content-type": "text/plain" });
    assert.equal(plain.status, 400);
    assert.match(plain.body.detail, /Content-Type/);
  });

  test("over 64 KB: 413", async () => {
    const big = batch(Array.from({ length: 50 }, () => crawlerEvent(site.host, { ua: `GPTBot/1.4 ${"x".repeat(1000)}`, referer: `https://x.test/${"y".repeat(400)}` })));
    assert.ok(JSON.stringify(big).length > 64 * 1024);
    const sent = await postEvents(collector.url, key, big);
    assert.equal(sent.status, 413);
    assert.equal(sent.body.error, "too_large");
  });

  test("events outside the time window are dropped and counted, the rest accepted", async () => {
    const old = crawlerEvent(site.host, { ts: new Date(Date.now() - 8 * 86_400_000).toISOString() });
    const future = crawlerEvent(site.host, { ts: new Date(Date.now() + 3_600_000).toISOString() });
    const fresh = crawlerEvent(site.host, { path: "/fresh" });
    assert.equal((await postEvents(collector.url, key, batch([old, future, fresh]))).status, 202);
    await runJobs();
    assert.equal(await count("select count(*) from raw.ingest_events where site_id = $1 and event_id = any($2)", [site.siteId, [old.id, future.id]]), 0);
    assert.equal(await count("select count(*) from raw.ingest_events where site_id = $1 and event_id = $2", [site.siteId, fresh.id]), 1);
    assert.ok((await count("select sum(out_of_range) from ops.ingest_counters where site_id = $1", [site.siteId])) >= 2);
  });

  test("rate limits: per key and per IP, 429 with Retry-After", async () => {
    const tight = await startCollector({ limits: { perKey: 1, burstPerKey: 2, perIp: 1000, burstPerIp: 1000 } });
    try {
      const body = batch([crawlerEvent(site.host)]);
      const answers = [];
      for (let i = 0; i < 3; i++) answers.push(await postEvents(tight.url, key, body));
      assert.deepEqual(answers.map((a) => a.status), [202, 202, 429]);
      assert.equal(answers[2]!.headers.get("retry-after"), "1");
      assert.equal(answers[2]!.body.error, "rate_limited");
    } finally {
      await tight.close();
    }
    const byIp = await startCollector({ limits: { perKey: 1000, burstPerKey: 1000, perIp: 1, burstPerIp: 1 } });
    try {
      assert.equal((await postEvents(byIp.url, null, {})).status, 401);
      // The IP's one token is spent even on a refused request: the second gets 429 before any key lookup.
      const second = await postEvents(byIp.url, key, batch([crawlerEvent(site.host)]));
      assert.equal(second.status, 429);
      assert.ok(Number(second.headers.get("retry-after")) >= 1);
    } finally {
      await byIp.close();
    }
  });

  test("behind a proxy, the client IP is the X-Forwarded-For entry the hops point at", async () => {
    const proxied = await startCollector({ limits: { perKey: 1000, burstPerKey: 1000, perIp: 1, burstPerIp: 1, proxyHops: 1 } });
    try {
      const body = batch([crawlerEvent(site.host)]);
      assert.equal((await postEvents(proxied.url, key, body, { "x-forwarded-for": "198.51.100.1" })).status, 202);
      assert.equal((await postEvents(proxied.url, key, body, { "x-forwarded-for": "198.51.100.2" })).status, 202);
      assert.equal((await postEvents(proxied.url, key, body, { "x-forwarded-for": "203.0.113.9, 198.51.100.1" })).status, 429);
    } finally {
      await proxied.close();
    }
  });

  test("202 comes back fast: the collector only validates and queues", async () => {
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      const sent = await postEvents(collector.url, key, batch([crawlerEvent(site.host)]));
      assert.equal(sent.status, 202);
      times.push(sent.ms);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    assert.ok(median < 50, `median ${median.toFixed(1)} ms`);
    assert.ok(times.at(-1)! < 500, `slowest ${times.at(-1)!.toFixed(1)} ms`);
  });
});

describe("the collector serves nothing else", () => {
  test("no /internal route, wrong methods refused, /health answers", async () => {
    const internal = await fetch(`${collector.url}/internal/whoami`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": process.env.SERVER_INTERNAL_TOKEN! },
      body: JSON.stringify({ userId: user }),
    });
    assert.equal(internal.status, 404);
    assert.equal((await fetch(`${collector.url}/v1/events`)).status, 405);
    assert.equal((await fetch(`${collector.url}/`)).status, 404);
    const health = await fetch(`${collector.url}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
  });
});

describe("load", () => {
  test("a burst of 1,000 single-event requests, 50 at a time: every one 202, quickly", async () => {
    const total = 1000;
    const concurrency = 50;
    const times: number[] = [];
    const statuses = new Map<number, number>();
    let next = 0;
    const started = performance.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (next < total) {
          next++;
          const sent = await postEvents(collector.url, key, batch([crawlerEvent(site.host, { path: `/load/${next % 40}` })]));
          statuses.set(sent.status, (statuses.get(sent.status) ?? 0) + 1);
          times.push(sent.ms);
        }
      }),
    );
    const seconds = (performance.now() - started) / 1000;
    times.sort((a, b) => a - b);
    const p = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))]!;
    console.log(`collector burst: ${total} requests in ${seconds.toFixed(2)} s (${Math.round(total / seconds)}/s), p50 ${p(0.5).toFixed(1)} ms, p95 ${p(0.95).toFixed(1)} ms, p99 ${p(0.99).toFixed(1)} ms`);
    assert.deepEqual([...statuses], [[202, total]]);
    assert.ok(p(0.99) < 1000, `p99 ${p(0.99).toFixed(1)} ms`);
    assert.ok(p(0.5) < 200, `p50 ${p(0.5).toFixed(1)} ms`);
    // and the worker takes them all in
    await runJobs();
    assert.ok((await count("select count(*) from raw.ingest_events where site_id = $1 and path like '/load/%'", [site.siteId])) === total);
    assert.equal(await count("select count(*) from core.ingest_keys where key_id = $1 and last_used_at is not null", [keyId]), 1);
  });
});
