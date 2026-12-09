// Ingest event v1 (docs/design/ingest-event-v1.md) as the collector
// reads it, and the small parts around it: what a person's event keeps,
// key format, rate limits, the AI-referrer list. No database.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { aiReferrer, refererPlatform, utmPlatform } from "../crawlers/referrers.ts";
import { humanQuery, humanReferer, truncateIp } from "../ingest/privacy.ts";
import { onArrival } from "./app.ts";
import { ContractError, parseBatch } from "./contract.ts";
import { bearerKey, generateKey, hashKey } from "./keys.ts";
import { RateLimiter } from "./limits.ts";

const event = (overrides: Record<string, unknown> = {}) => ({
  id: "0f8fad5b-d9cb-469f-a165-70867728950e",
  ts: "2026-10-19T08:00:00.123Z",
  kind: "crawler",
  method: "GET",
  scheme: "https",
  host: "www.example.com",
  path: "/listing/acme",
  ip: "20.171.207.12",
  ua: "Mozilla/5.0; compatible; GPTBot/1.4",
  ...overrides,
});
const body = (events: unknown[] = [event()], collector: unknown = { name: "bd-widget", version: "1.0.0", platform: "BD LiteSpeed PHP 8.2" }) => ({
  v: 1,
  collector,
  events,
});

const refused = (b: unknown, field: RegExp) =>
  assert.throws(() => parseBatch(b), (err: unknown) => err instanceof ContractError && field.test(err.message), `expected ${field}`);

describe("ingest event v1", () => {
  test("a valid batch parses, with every optional field", () => {
    const full = event({
      query: "?a=1",
      status: 200,
      duration_ms: 87,
      bytes: 5120,
      referer: "https://chatgpt.com/",
      headers: { Accept: "text/html", "signature-input": 'sig1=("@authority");keyid="k"', cookie: "session=secret", authorization: "Bearer x" },
      cache: "hit",
      match: "ua:GPTBot",
    });
    const batch = parseBatch(body([full, event({ id: "01JAX7Z8Q9R0S1T2V3W4X5Y6Z7", kind: "ai_referral", ip: null })]));
    assert.equal(batch.collector.name, "bd-widget");
    const [e, f] = batch.events;
    assert.equal(e!.query, "a=1");
    assert.deepEqual(e!.headers, { accept: "text/html", "signature-input": 'sig1=("@authority");keyid="k"' }, "allowlist only: no cookie, no authorization");
    assert.equal(e!.status, 200);
    assert.equal(f!.id, "01JAX7Z8Q9R0S1T2V3W4X5Y6Z7");
    assert.equal(f!.ip, null);
  });

  test("ids, methods and times are normalized; unknown fields are ignored", () => {
    const [e] = parseBatch(body([event({ id: "0F8FAD5B-D9CB-469F-A165-70867728950E", method: "head", ts: "2026-10-19T08:00:00+00:00", extra: 1 })])).events;
    assert.equal(e!.id, "0f8fad5b-d9cb-469f-a165-70867728950e");
    assert.equal(e!.method, "HEAD");
    assert.equal(e!.ts, "2026-10-19T08:00:00.000Z");
    // The Next library sends no status: null, not an error.
    assert.equal(parseBatch(body([event({ status: undefined })])).events[0]!.status, null);
  });

  test("a batch that breaks the contract is refused, naming the field", () => {
    refused([], /body/);
    refused({ ...body(), v: 2 }, /^v /);
    refused(body([event()], { name: "bd-widget" }), /collector\.version/);
    refused(body([event()], { name: "BD Widget", version: "1.0.0" }), /collector\.name/);
    refused(body([event()], { name: "bd-widget", version: "1.0" }), /collector\.version/);
    refused(body([]), /events/);
    refused(body(Array.from({ length: 51 }, () => event())), /events/);
    refused(body([event({ id: "not-an-id" })]), /events\[0\]\.id/);
    refused(body([event({ ts: "2026-10-19 08:00:00" })]), /events\[0\]\.ts/);
    refused(body([event({ ts: "2026-10-19T08:00:00+02:00" })]), /events\[0\]\.ts/);
    refused(body([event({ kind: "human" })]), /kind/);
    refused(body([event({ method: "GET /" })]), /method/);
    refused(body([event({ scheme: "ftp" })]), /scheme/);
    refused(body([event({ host: "WWW.EXAMPLE.COM" })]), /host/);
    refused(body([event({ path: "listing" })]), /path/);
    refused(body([event({ ip: undefined })]), /ip.*crawler/);
    refused(body([event({ ip: "300.1.1.1" })]), /ip/);
    refused(body([event({ ua: "x".repeat(1025) })]), /ua/);
    refused(body([event({ ua: "" })]), /ua/);
    refused(body([event({ status: 99 })]), /status/);
    refused(body([event({ status: "200" })]), /status/);
    refused(body([event({ cache: "stale" })]), /cache/);
    refused(body([event({ headers: ["accept"] })]), /headers/);
    refused(body([event({ referer: "x".repeat(2049) })]), /referer/);
    refused(body([event(), event({ path: "" })]), /events\[1\]\.path/);
  });

  test("a person's event keeps a truncated IP, utm_* only and the referrer's origin", () => {
    const [e] = parseBatch(
      body([event({ kind: "ai_referral", ip: "198.51.100.77", query: "utm_source=chatgpt.com&email=a%40b.c&utm_medium=x", referer: "https://chatgpt.com/c/abc?x=1" })]),
    ).events;
    const kept = onArrival(e!);
    assert.equal(kept.ip, "198.51.100.0");
    assert.equal(kept.query, "utm_source=chatgpt.com&utm_medium=x");
    assert.equal(kept.referer, "https://chatgpt.com/");
    // A crawler's event is kept as sent, for verification.
    const crawler = parseBatch(body()).events[0]!;
    assert.deepEqual(onArrival(crawler), crawler);
  });
});

describe("privacy", () => {
  test("IPs truncate to /24 and /48", () => {
    assert.equal(truncateIp("203.0.113.77"), "203.0.113.0");
    assert.equal(truncateIp("::ffff:203.0.113.77"), "203.0.113.0");
    assert.equal(truncateIp("2001:db8:abcd:12:1:2:3:4"), "2001:db8:abcd::");
    assert.equal(truncateIp("2001:db8::1"), "2001:db8:0::");
    assert.equal(truncateIp("not an ip"), null);
    assert.equal(truncateIp(null), null);
  });

  test("queries keep utm_* only; referrers keep their origin", () => {
    assert.equal(humanQuery("utm_source=chatgpt.com&token=abc"), "utm_source=chatgpt.com");
    assert.equal(humanQuery("token=abc"), null);
    assert.equal(humanReferer("https://perplexity.ai/search/abc?q=my+name"), "https://perplexity.ai/");
    assert.equal(humanReferer("android-app://com.openai.chatgpt/"), null);
  });
});

describe("keys", () => {
  test("a key is as_live_ and 32 base62 characters; its prefix finds it", () => {
    const keys = Array.from({ length: 200 }, generateKey);
    for (const k of keys) {
      assert.match(k.key, /^as_live_[0-9A-Za-z]{32}$/);
      assert.equal(k.prefix, k.key.slice(8, 16));
      assert.equal(k.last4, k.key.slice(-4));
      assert.deepEqual(k.hash, hashKey(k.key));
    }
    assert.equal(new Set(keys.map((k) => k.key)).size, keys.length);
    assert.deepEqual(bearerKey(`Bearer ${keys[0]!.key}`), { key: keys[0]!.key, prefix: keys[0]!.prefix });
  });

  test("anything but a Bearer key of the right shape is no key", () => {
    for (const header of [undefined, "", "Basic abc", "Bearer", "Bearer as_live_short", `Bearer as_test_${"a".repeat(32)}`, `Bearer as_live_${"a".repeat(31)}!`]) {
      assert.equal(bearerKey(header), null, String(header));
    }
  });
});

describe("rate limits", () => {
  test("a bucket allows its burst, then refills at its rate", () => {
    const limiter = new RateLimiter(10, 5);
    for (let i = 0; i < 5; i++) assert.equal(limiter.take("ip", 0).ok, true);
    const refused = limiter.take("ip", 0);
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.retryAfter, 1);
    assert.equal(limiter.take("other", 0).ok, true, "per key");
    assert.equal(limiter.take("ip", 100).ok, true, "one token back after 100 ms at 10/s");
  });

  test("idle buckets are swept, and the map can't grow past its cap", () => {
    const limiter = new RateLimiter(10, 5, 100);
    for (let i = 0; i < 1000; i++) limiter.take(`ip${i}`, 0);
    assert.ok(limiter.size <= 100);
    limiter.sweep(10_000);
    assert.equal(limiter.size, 0);
  });
});

describe("AI referrers", () => {
  test("by Referer host or subdomain, then by utm_source", () => {
    assert.equal(refererPlatform("https://chatgpt.com/")?.platform, "openai");
    assert.equal(refererPlatform("https://www.perplexity.ai/search")?.platform, "perplexity");
    assert.equal(refererPlatform("https://gemini.google.com/app")?.platform, "google");
    assert.equal(refererPlatform("https://www.google.com/"), null, "AI Overviews can't be told from search");
    assert.equal(refererPlatform("https://notchatgpt.com/"), null);
    assert.equal(utmPlatform("utm_source=chatgpt.com")?.platform, "openai");
    assert.equal(utmPlatform("a=1&utm_source=Perplexity")?.platform, "perplexity");
    assert.equal(utmPlatform("utm_source=newsletter"), null);
    assert.deepEqual(aiReferrer(null, "utm_source=chatgpt.com"), { platform: "openai", via: "utm", value: "chatgpt.com" });
  });
});
