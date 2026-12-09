// The "never hurt" contract (D20), proved: whatever AllSight or the library
// does, the app's response is the very same object, nothing throws, the
// promise handed to waitUntil always settles (and never rejects), cookies and
// bodies are never read, the request is never changed, and the synchronous
// time added per request stays tiny.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { KEY, crawlerRequest, fetchEvent, humanRequest } from "../test/helpers.js";
import { deadUrl, startStub, type Stub, type StubMode } from "../test/stub.js";
import { resetConfig } from "./config.js";
import { allsight, withAllSight } from "./index.js";
import { FLUSH_MS, MAX_BUFFERED, TIMEOUT_MS, bufferedCount, resetTransport, stats } from "./transport.js";
import type { EventLike, RequestLike } from "./types.js";

let stub: Stub;
let options: { key: string; endpoint: string };

const RESPONSE = new Response("<html>the page</html>", { status: 200, headers: { "x-app": "kept" } });
const handler = (request: RequestLike) => (request.method === "GET" ? RESPONSE : null);

before(async () => {
  stub = await startStub();
  options = { key: KEY, endpoint: stub.url };
});

after(() => stub.close());

beforeEach(() => {
  resetTransport();
  resetConfig();
  stub.received.length = 0;
  stub.mode = { kind: "ok" };
});

/** Runs requests through the wrapped handler; checks each response and that waitUntil settles in bounded time. */
async function runThrough(endpoint: string, count: number): Promise<number> {
  const wrapped = withAllSight(handler, { key: KEY, endpoint });
  const event = fetchEvent();
  for (let i = 0; i < count; i++) {
    const response = wrapped(crawlerRequest(`/p${i}`), event);
    assert.equal(response, RESPONSE, "the handler's response, untouched");
  }
  const started = Date.now();
  const results = await event.settled();
  assert.ok(results.every((result) => result === undefined), "waitUntil promises resolve, never reject");
  return Date.now() - started;
}

const failures: Array<[string, StubMode]> = [
  ["answers 500", { kind: "status", status: 500 }],
  ["answers 401 (revoked key)", { kind: "status", status: 401 }],
  ["is slow (5 s)", { kind: "slow", ms: 5000 }],
  ["answers garbage that isn't HTTP", { kind: "broken" }],
];

for (const [name, mode] of failures) {
  test(`AllSight ${name}: same response, nothing thrown, settles within ${FLUSH_MS + TIMEOUT_MS} ms, failure counted, no retry`, async () => {
    stub.mode = mode;
    const waited = await runThrough(stub.url, 3);
    assert.ok(waited <= FLUSH_MS + TIMEOUT_MS + 300, `settled after ${waited} ms`);
    assert.equal(stub.received.length, 1, "one POST, no retry");
    assert.equal(stats.failed, 3);
    assert.equal(stats.errors, 0);
  });
}

test("AllSight is down (connection refused): same response, nothing thrown, failure counted", async () => {
  await runThrough(await deadUrl(), 3);
  assert.equal(stats.failed, 3);
});

test("AllSight answers 200 with a garbage body: it's not read, so it counts as sent", async () => {
  stub.mode = { kind: "garbage" };
  await runThrough(stub.url, 3);
  assert.equal(stats.sent, 3);
});

test("an endpoint that never answers and ignores the abort still settles", async (t) => {
  t.mock.method(globalThis, "fetch", () => new Promise(() => {}));
  const waited = await runThrough(stub.url, 20);
  assert.ok(waited <= TIMEOUT_MS + 500, `settled after ${waited} ms`);
  assert.equal(stats.failed, 20);
});

test("errors thrown inside the library are swallowed and counted", async (t) => {
  const event = fetchEvent();
  const exploding = (part: string): RequestLike =>
    new Proxy(crawlerRequest(), {
      get(target, property) {
        if (property === part) throw new Error(`boom: ${part}`);
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as RequestLike;

  assert.doesNotThrow(() => allsight(exploding("headers"), event, options));
  assert.doesNotThrow(() => allsight(exploding("url"), event, options));
  assert.doesNotThrow(() => allsight(exploding("method"), event, options));
  const badHeaders = { url: "https://example.com/", method: "GET", headers: { get: () => { throw new Error("boom"); } } };
  assert.doesNotThrow(() => allsight(badHeaders, event, options));
  const badEvent = { waitUntil: () => { throw new Error("boom"); } };
  assert.doesNotThrow(() => allsight(crawlerRequest(), badEvent, options));
  assert.doesNotThrow(() => allsight(crawlerRequest(), null, options));
  assert.doesNotThrow(() => allsight(null as unknown as RequestLike, event, options));
  assert.ok(stats.errors >= 5, `${stats.errors} errors counted`);

  t.mock.method(globalThis.crypto, "randomUUID", () => {
    throw new Error("boom");
  });
  assert.doesNotThrow(() => allsight(crawlerRequest(), event, options));
  t.mock.restoreAll();

  t.mock.method(globalThis, "fetch", () => {
    throw new Error("sync boom");
  });
  const wrapped = withAllSight(handler, options);
  const second = fetchEvent();
  for (let i = 0; i < 20; i++) assert.equal(wrapped(crawlerRequest(), second), RESPONSE);
  await second.settled();
  await event.settled();
  assert.equal(stats.failed, stats.queued, "every queued event failed, quietly");
});

test("works without AbortSignal.timeout (older runtimes)", async () => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
  Object.defineProperty(AbortSignal, "timeout", { value: undefined, configurable: true });
  try {
    stub.mode = { kind: "slow", ms: 5000 };
    const waited = await runThrough(stub.url, 20);
    assert.ok(waited <= TIMEOUT_MS + 500, `settled after ${waited} ms`);
    assert.equal(stats.failed, 20);
  } finally {
    if (original) Object.defineProperty(AbortSignal, "timeout", original);
  }
});

test("a full queue drops events, and requests are as fast and as untouched as ever", async () => {
  stub.mode = { kind: "slow", ms: 5000 };
  const wrapped = withAllSight(handler, options);
  const event = fetchEvent();
  for (let i = 0; i < 1000; i++) assert.equal(wrapped(crawlerRequest(`/p${i}`), event), RESPONSE);
  assert.ok(bufferedCount() <= MAX_BUFFERED);
  assert.equal(stats.dropped, 1000 - MAX_BUFFERED);
  await event.settled();
  assert.equal(bufferedCount(), 0);
});

test("the wrapped handler gets the same request and event, and its result as is: values, promises and errors", async () => {
  const event = fetchEvent();
  const seen: unknown[] = [];
  const echo = withAllSight((request: RequestLike, ev: EventLike) => {
    seen.push(request, ev);
    return Promise.resolve(RESPONSE);
  }, options);
  const request = crawlerRequest();
  assert.equal(await echo(request, event), RESPONSE);
  assert.deepEqual(seen, [request, event]);

  const failure = new Error("the app's own error");
  const throwing = withAllSight(() => {
    throw failure;
  }, options);
  assert.throws(() => throwing(crawlerRequest(), event), (error) => error === failure);
  const nothing = withAllSight(() => undefined, options);
  assert.equal(nothing(crawlerRequest(), event), undefined);
  await event.settled();
});

test("never reads cookies or bodies, never changes the request", async () => {
  const touched = new Set<string>();
  const headerReads = new Set<string>();
  const spy = (inner: Request): RequestLike =>
    new Proxy(inner, {
      get(target, property) {
        touched.add(String(property));
        if (property === "headers") {
          return new Proxy(target.headers, {
            get(headers, name) {
              if (name !== "get") touched.add(`headers.${String(name)}`);
              const value = Reflect.get(headers, name, headers) as unknown;
              if (name === "get") {
                return (header: string) => {
                  headerReads.add(header.toLowerCase());
                  return headers.get(header);
                };
              }
              return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(headers) : value;
            },
          });
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as RequestLike;

  const event = fetchEvent();
  const secrets = { cookie: "session=secret", authorization: "Bearer secret" };
  allsight(spy(crawlerRequest("/", "GPTBot", secrets)), event, { ...options, verify: true });
  allsight(spy(humanRequest("https://example.com/?utm_source=chatgpt.com", secrets)), event, { ...options, forwardIp: true });
  allsight(spy(humanRequest("https://example.com/", secrets)), event, options);
  await event.settled();

  for (const forbidden of ["cookies", "body", "bodyUsed", "json", "text", "arrayBuffer", "formData", "blob", "clone", "signal"]) {
    assert.equal(touched.has(forbidden), false, `read request.${forbidden}`);
  }
  for (const mutation of ["headers.set", "headers.append", "headers.delete"]) assert.equal(touched.has(mutation), false, mutation);
  assert.equal(headerReads.has("cookie"), false);
  assert.equal(headerReads.has("authorization"), false);
  const sent = stub.received.map((post) => post.raw).join("\n");
  assert.equal(sent.includes("secret"), false, "no cookie or authorization value ever sent");
});

/** Nanoseconds per call of `fn`, best of a few runs. */
function timePerCall(count: number, fn: (i: number) => void): number {
  let best = Infinity;
  for (let run = 0; run < 5; run++) {
    const started = process.hrtime.bigint();
    for (let i = 0; i < count; i++) fn(i);
    best = Math.min(best, Number(process.hrtime.bigint() - started) / count);
  }
  return best;
}

test("benchmark: the synchronous time added per request is tiny", async (t) => {
  const wrapped = withAllSight(handler, options);
  const event = { waitUntil() {} };
  const humans = Array.from({ length: 2000 }, (_, i) => humanRequest(`https://example.com/p${i}?q=${i}`, { referer: "https://example.com/" }));
  const crawlers = Array.from({ length: 100 }, (_, i) => crawlerRequest(`/p${i}`));
  for (const request of [...humans, ...crawlers]) request.headers.get("user-agent"); // warm the header lists

  const bare = timePerCall(humans.length, (i) => handler(humans[i]));
  const human = timePerCall(humans.length, (i) => wrapped(humans[i], event)) - bare;

  // Matched requests do the most work (build the event, queue it). Measured in
  // rounds that stay under the queue's bound, so nothing is dropped.
  let crawler = 0;
  for (let round = 0; round < 20; round++) {
    const settled = fetchEvent();
    const started = process.hrtime.bigint();
    for (const request of crawlers) wrapped(request, settled);
    crawler += Number(process.hrtime.bigint() - started);
    await settled.settled();
  }
  crawler = crawler / (20 * crawlers.length) - bare;
  assert.equal(stats.dropped, 0);

  t.diagnostic(`added per request: human ${(human / 1000).toFixed(2)} µs, AI crawler ${(crawler / 1000).toFixed(2)} µs`);
  assert.ok(human < 20_000, `human request: ${human} ns added`);
  assert.ok(crawler < 100_000, `crawler request: ${crawler} ns added`);
});
