import assert from "node:assert/strict";
import { test } from "node:test";
import { eventProblems } from "../test/contract.js";
import { CRAWLER_UAS, crawlerRequest, humanRequest, request } from "../test/helpers.js";
import { buildEvent, buildTestEvent, clientIp, newId, splitUrl, VERIFY_USER_AGENT } from "./event.js";
import type { RequestLike } from "./types.js";

const NOW = Date.parse("2026-10-19T08:30:00.123Z");
const crawler = { kind: "crawler", rule: "ua:GPTBot" } as const;
const referral = { kind: "ai_referral", rule: "ref:chatgpt.com" } as const;

test("a crawler event has every field the contract requires, and nothing it doesn't allow", () => {
  const req = request("https://Example.com/blog/a%20b?utm_source=x&p=1#frag", {
    "user-agent": CRAWLER_UAS.GPTBot,
    host: "Example.com",
    "x-forwarded-for": "20.171.207.130, 10.0.0.1",
    "x-forwarded-proto": "https",
    accept: "text/html",
    "accept-language": "en",
    "signature-agent": '"https://chatgpt.com"',
    cookie: "session=secret",
    authorization: "Bearer secret",
    "x-custom": "nope",
    referer: "https://www.google.com/",
  });
  const event = buildEvent(req, crawler, false, NOW);
  assert.ok(event);
  assert.deepEqual(eventProblems(event), []);
  assert.equal(event.kind, "crawler");
  assert.equal(event.ts, "2026-10-19T08:30:00.123Z");
  assert.equal(event.method, "GET");
  assert.equal(event.scheme, "https");
  assert.equal(event.host, "example.com");
  assert.equal(event.path, "/blog/a%20b");
  assert.equal(event.query, "utm_source=x&p=1");
  assert.equal(event.ip, "20.171.207.130");
  assert.equal(event.ua, CRAWLER_UAS.GPTBot);
  assert.equal(event.referer, "https://www.google.com/");
  assert.equal(event.match, "ua:GPTBot");
  assert.deepEqual(event.headers, {
    accept: "text/html",
    "accept-language": "en",
    "signature-agent": '"https://chatgpt.com"',
    "x-forwarded-for": "20.171.207.130, 10.0.0.1",
  });
  assert.equal("status" in event, false, "Proxy runs before rendering: no status");
});

test("a visitor from an AI assistant is sent without IP unless forwardIp is on", () => {
  const req = humanRequest("https://example.com/", { referer: "https://chatgpt.com/", "cf-connecting-ip": "198.51.100.7", "cf-ipcountry": "CR" });
  const plain = buildEvent(req, referral, false, NOW);
  assert.ok(plain);
  assert.deepEqual(eventProblems(plain), []);
  assert.equal(plain.ip, undefined);
  assert.deepEqual(plain.headers, { "cf-ipcountry": "CR" });
  const withIp = buildEvent(req, referral, true, NOW);
  assert.equal(withIp?.ip, "198.51.100.7");
  assert.equal(withIp?.headers?.["cf-connecting-ip"], "198.51.100.7");
  assert.equal(withIp?.headers?.["x-forwarded-for"], "203.0.113.9");
});

test("a crawler with no IP at all isn't sent (it would fail the contract)", () => {
  assert.equal(buildEvent(request("https://example.com/", { "user-agent": CRAWLER_UAS.GPTBot }), crawler, false, NOW), null);
});

test("skipped paths aren't sent even when the app's matcher lets them through", () => {
  assert.equal(buildEvent(crawlerRequest("/_next/static/chunks/a.js"), crawler, false, NOW), null);
  assert.equal(buildEvent(crawlerRequest("/hero.webp"), crawler, false, NOW), null);
  assert.ok(buildEvent(crawlerRequest("/robots.txt"), crawler, false, NOW));
});

test("long user agents and referrers are cut to the contract's limits", () => {
  const req = crawlerRequest("/", "GPTBot", { "user-agent": `${CRAWLER_UAS.GPTBot} ${"x".repeat(3000)}`, referer: `https://example.com/${"y".repeat(5000)}` });
  const event = buildEvent(req, crawler, false, NOW);
  assert.equal(event?.ua.length, 1024);
  assert.equal(event?.referer?.length, 2048);
  assert.deepEqual(eventProblems(event as unknown as Record<string, unknown>), []);
});

test("the IP comes from the platform first, then the proxy headers", () => {
  const withHeaders = (headers: Record<string, string>, ip?: string): RequestLike => {
    const req = request("https://example.com/", headers);
    return { url: req.url, method: req.method, headers: req.headers, ip };
  };
  assert.equal(clientIp(withHeaders({ "x-forwarded-for": "1.1.1.1" }, "9.9.9.9")), "9.9.9.9");
  assert.equal(clientIp(withHeaders({ "cf-connecting-ip": "2.2.2.2", "x-real-ip": "3.3.3.3", "x-forwarded-for": "1.1.1.1" })), "2.2.2.2");
  assert.equal(clientIp(withHeaders({ "x-real-ip": "3.3.3.3", "x-forwarded-for": "1.1.1.1" })), "3.3.3.3");
  assert.equal(clientIp(withHeaders({ "x-forwarded-for": " 2001:db8::1 , 10.0.0.1" })), "2001:db8::1");
  assert.equal(clientIp(withHeaders({})), null);
});

test("the scheme follows x-forwarded-proto, else the URL", () => {
  const ua = { "user-agent": CRAWLER_UAS.GPTBot, "x-forwarded-for": "1.1.1.1" };
  assert.equal(buildEvent(request("http://example.com/", ua), crawler, false, NOW)?.scheme, "http");
  assert.equal(buildEvent(request("http://example.com/", { ...ua, "x-forwarded-proto": "https,http" }), crawler, false, NOW)?.scheme, "https");
});

test("splitUrl keeps the path and query exactly as received", () => {
  assert.deepEqual(splitUrl("https://example.com"), { scheme: "https", host: "example.com", path: "/", query: "" });
  assert.deepEqual(splitUrl("http://localhost:3000/a/../b/%7Euser?x=%20&y#h"), { scheme: "http", host: "localhost:3000", path: "/a/../b/%7Euser", query: "x=%20&y" });
  assert.deepEqual(splitUrl("https://example.com?q=1"), { scheme: "https", host: "example.com", path: "/", query: "q=1" });
});

test("the test event names the site and nothing about the visitor", () => {
  const event = buildTestEvent(humanRequest("https://shop.example.com/account?token=secret"), NOW);
  assert.deepEqual(eventProblems(event), []);
  assert.equal(event.kind, "test");
  assert.equal(event.host, "shop.example.com");
  assert.equal(event.path, "/");
  assert.equal(event.query, undefined);
  assert.equal(event.ip, undefined);
  assert.equal(event.ua, VERIFY_USER_AGENT);
});

test("ids are UUID v4 and unique", () => {
  const ids = new Set(Array.from({ length: 1000 }, newId));
  assert.equal(ids.size, 1000);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
