// The public API: options and environment, the kill switches, verify, and
// the matcher literal the README tells people to copy.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { batchProblems } from "../test/contract.js";
import { KEY, crawlerRequest, fetchEvent, humanRequest } from "../test/helpers.js";
import { startStub, type Stub } from "../test/stub.js";
import { eventsUrl, resetConfig } from "./config.js";
import { allsight, matcher, VERSION } from "./index.js";
import { resetTransport, stats } from "./transport.js";
import type { IngestBatch } from "./types.js";

let stub: Stub;
const ENV = ["ALLSIGHT_KEY", "ALLSIGHT_ENDPOINT", "ALLSIGHT_DISABLED", "ALLSIGHT_VERIFY"];

before(async () => {
  stub = await startStub();
});

after(() => stub.close());

beforeEach(() => {
  for (const name of ENV) delete process.env[name];
  resetTransport();
  resetConfig();
  stub.received.length = 0;
  stub.mode = { kind: "ok" };
});

function events(): IngestBatch["events"] {
  return stub.received.flatMap((post) => (post.body as IngestBatch).events);
}

test("reads ALLSIGHT_KEY and ALLSIGHT_ENDPOINT by default and sends a valid v1 batch", async () => {
  process.env.ALLSIGHT_KEY = KEY;
  process.env.ALLSIGHT_ENDPOINT = `${stub.url}/`;
  const event = fetchEvent();
  allsight(crawlerRequest("/robots.txt", "ClaudeBot"), event);
  assert.equal(event.promises.length, 1, "the send is handed to waitUntil");
  await event.settled();
  assert.equal(stub.received.length, 1);
  assert.equal(stub.received[0].path, "/v1/events");
  assert.equal(stub.received[0].authorization, `Bearer ${KEY}`);
  assert.deepEqual(batchProblems(stub.received[0].raw), []);
  const batch = stub.received[0].body as IngestBatch;
  assert.deepEqual(batch.collector, { name: "allsight-next", version: VERSION, platform: "next unknown" });
  assert.equal(batch.events[0].path, "/robots.txt");
  assert.equal(batch.events[0].match, "ua:ClaudeBot");
});

test("options win over the environment", async () => {
  process.env.ALLSIGHT_KEY = "as_live_from_env";
  process.env.ALLSIGHT_ENDPOINT = "https://unused.example";
  const event = fetchEvent();
  allsight(crawlerRequest(), event, { key: KEY, endpoint: stub.url });
  await event.settled();
  assert.equal(stub.received[0].authorization, `Bearer ${KEY}`);
});

test("off means off: no key, no endpoint, a non-https endpoint, or the disable switch", async () => {
  const cases: Array<[string, () => void, Parameters<typeof allsight>[2]]> = [
    ["no key", () => {}, { endpoint: stub.url }],
    ["no endpoint", () => {}, { key: KEY }],
    ["plain http to another host", () => {}, { key: KEY, endpoint: "http://allsight.example" }],
    ["a malformed endpoint", () => {}, { key: KEY, endpoint: "not a url" }],
    ["disabled option", () => {}, { key: KEY, endpoint: stub.url, disabled: true }],
    ["ALLSIGHT_DISABLED=1", () => (process.env.ALLSIGHT_DISABLED = "1"), { key: KEY, endpoint: stub.url }],
  ];
  for (const [name, setup, options] of cases) {
    resetConfig();
    setup();
    const event = fetchEvent();
    allsight(crawlerRequest(), event, { ...options, verify: true });
    assert.equal(event.promises.length, 0, `${name}: nothing handed to waitUntil`);
    delete process.env.ALLSIGHT_DISABLED;
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(stub.received.length, 0);
  assert.equal(stats.queued, 0);
});

test("the endpoint becomes its /v1/events URL", () => {
  assert.equal(eventsUrl("https://allsight.example"), "https://allsight.example/v1/events");
  assert.equal(eventsUrl("https://allsight.example/"), "https://allsight.example/v1/events");
  assert.equal(eventsUrl("https://allsight.example/v1/events"), "https://allsight.example/v1/events");
  assert.equal(eventsUrl("https://example.com/ingest/?x=1#y"), "https://example.com/ingest/v1/events");
  assert.equal(eventsUrl("http://localhost:4060"), "http://localhost:4060/v1/events");
  assert.equal(eventsUrl("http://127.0.0.1:4060"), "http://127.0.0.1:4060/v1/events");
  assert.equal(eventsUrl("http://allsight.example"), null);
  assert.equal(eventsUrl("ftp://allsight.example"), null);
  assert.equal(eventsUrl(""), null);
});

test("people from AI assistants are sent, without IP unless forwardIp; sendHumanReferrals: false skips them", async () => {
  const options = { key: KEY, endpoint: stub.url };
  const event = fetchEvent();
  allsight(humanRequest("https://example.com/?utm_source=chatgpt.com"), event, options);
  allsight(humanRequest("https://example.com/a", { referer: "https://www.perplexity.ai/" }), event, { ...options, forwardIp: true });
  allsight(humanRequest("https://example.com/b", { referer: "https://chatgpt.com/" }), event, { ...options, sendHumanReferrals: false });
  allsight(humanRequest("https://example.com/c"), event, options);
  await event.settled();
  const sent = events();
  assert.deepEqual(sent.map((e) => [e.kind, e.path, e.match, e.ip]), [
    ["ai_referral", "/", "utm:chatgpt.com", undefined],
    ["ai_referral", "/a", "ref:perplexity.ai", "203.0.113.9"],
  ]);
});

test("verify sends one test event at once on the first request, logs the answer, and never logs the key", async (t) => {
  const info = t.mock.method(console, "info", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  process.env.ALLSIGHT_VERIFY = "1";
  const options = { key: KEY, endpoint: stub.url };
  const event = fetchEvent();
  allsight(humanRequest("https://shop.example.com/cart"), event, options);
  allsight(humanRequest("https://shop.example.com/cart"), event, options);
  await event.settled();
  assert.equal(stub.received.length, 1, "one test event, sent on its own");
  const [test] = events();
  assert.equal(test.kind, "test");
  assert.equal(test.host, "shop.example.com");
  assert.equal(info.mock.callCount(), 1);
  assert.match(String(info.mock.calls[0].arguments[0]), /accepted by 127\.0\.0\.1:\d+ \(202\)/);
  assert.equal(warn.mock.callCount(), 0);

  resetConfig();
  stub.mode = { kind: "status", status: 401 };
  const second = fetchEvent();
  allsight(humanRequest(), second, options);
  await second.settled();
  assert.equal(warn.mock.callCount(), 1);
  const line = String(warn.mock.calls[0].arguments[0]);
  assert.match(line, /401/);
  assert.match(line, /ALLSIGHT_KEY/);
  for (const call of [...info.mock.calls, ...warn.mock.calls]) assert.equal(String(call.arguments[0]).includes(KEY), false);
});

test("the README's matcher literals are the exported matcher", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const literals = [...readme.matchAll(/matcher: \[("(?:[^"\\]|\\.)*")\]/g)].map((found) => JSON.parse(found[1]) as string);
  assert.equal(literals.length, 2, "proxy.ts and middleware.ts");
  for (const literal of literals) assert.equal(literal, matcher);
});

test("the matcher takes pages, robots.txt, sitemap.xml and llms.txt, and leaves out build output and images", () => {
  // Next compiles the matcher with path-to-regexp; for this pattern that is the regex itself, anchored.
  const regex = new RegExp(`^${matcher}$`);
  for (const path of ["/", "/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt", "/blog/post-1", "/api/search", "/feed.xml"]) {
    assert.ok(regex.test(path), path);
  }
  for (const path of ["/_next/static/chunks/main.js", "/_next/image", "/logo.png", "/img/a.jpeg", "/favicon.ico", "/fonts/inter.woff2"]) {
    assert.equal(regex.test(path), false, path);
  }
});

test("VERSION is the package's version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(VERSION, pkg.version);
});
