import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { batchProblems } from "../test/contract.js";
import { KEY, crawlerRequest } from "../test/helpers.js";
import { startStub, type Stub } from "../test/stub.js";
import { buildEvent } from "./event.js";
import { BREAKER_FAILURES, MAX_BATCH, MAX_BUFFERED, QUIET_MS, bufferedCount, clock, enqueue, resetTransport, stats, type Destination } from "./transport.js";
import type { IngestEvent } from "./types.js";

let stub: Stub;
let destination: Destination;
let now = Date.now();

before(async () => {
  stub = await startStub();
  destination = { url: `${stub.url}/v1/events`, key: KEY, collector: { name: "allsight-next", version: "0.1.0", platform: "next test" } };
  clock.now = () => now;
});

after(() => stub.close());

beforeEach(() => {
  resetTransport();
  stub.received.length = 0;
  stub.mode = { kind: "ok" };
  now = Date.now();
});

function event(extra: Record<string, string> = {}): IngestEvent {
  const built = buildEvent(crawlerRequest("/page", "GPTBot", extra), { kind: "crawler", rule: "ua:GPTBot" }, false, Date.now());
  assert.ok(built);
  return built;
}

function fill(count: number, extra: Record<string, string> = {}): Promise<void>[] {
  return Array.from({ length: count }, () => enqueue(destination, event(extra)));
}

test("a full batch of 20 goes at once, as one valid v1 POST with the key", async () => {
  const done = fill(MAX_BATCH);
  await Promise.all(done);
  assert.equal(stub.received.length, 1);
  const [post] = stub.received;
  assert.equal(post.path, "/v1/events");
  assert.equal(post.authorization, `Bearer ${KEY}`);
  assert.equal(post.contentType, "application/json");
  assert.deepEqual(batchProblems(post.raw), []);
  assert.equal((post.body as { events: unknown[] }).events.length, MAX_BATCH);
  assert.equal(stats.sent, MAX_BATCH);
  assert.equal(bufferedCount(), 0);
});

test("a smaller batch goes after 2 s", async () => {
  const started = Date.now();
  const done = fill(3);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(stub.received.length, 0, "nothing sent before the 2 s window");
  await Promise.all(done);
  const waited = Date.now() - started;
  assert.ok(waited >= 1900 && waited < 3000, `sent after ${waited} ms`);
  assert.equal(stub.received.length, 1);
  assert.equal((stub.received[0].body as { events: unknown[] }).events.length, 3);
});

test("a batch over the body limit is split, and every event still arrives", async () => {
  const big = { "user-agent": `GPTBot/1.2 ${"u".repeat(1000)}`, referer: `https://example.com/${"r".repeat(2000)}`, "accept-language": "l".repeat(1500) };
  await Promise.all(fill(MAX_BATCH, big));
  assert.ok(stub.received.length >= 2, `${stub.received.length} POSTs`);
  let total = 0;
  for (const post of stub.received) {
    assert.deepEqual(batchProblems(post.raw), []);
    total += (post.body as { events: unknown[] }).events.length;
  }
  assert.equal(total, MAX_BATCH);
});

test("5 failures in a row open the breaker for 10 minutes; one failure reopens it; a success closes it", async () => {
  stub.mode = { kind: "status", status: 500 };
  for (let i = 0; i < BREAKER_FAILURES; i++) await Promise.all(fill(MAX_BATCH));
  assert.equal(stub.received.length, BREAKER_FAILURES, "no retries: one POST per batch");

  await Promise.all(fill(MAX_BATCH));
  assert.equal(stub.received.length, BREAKER_FAILURES, "quiet: dropped without a POST");
  assert.equal(stats.dropped, MAX_BATCH);

  now += QUIET_MS + 1;
  await Promise.all(fill(MAX_BATCH));
  assert.equal(stub.received.length, BREAKER_FAILURES + 1, "after 10 minutes, one try");
  await Promise.all(fill(MAX_BATCH));
  assert.equal(stub.received.length, BREAKER_FAILURES + 1, "that try failed: quiet again");

  now += QUIET_MS + 1;
  stub.mode = { kind: "ok" };
  await Promise.all(fill(MAX_BATCH));
  stub.mode = { kind: "status", status: 500 };
  await Promise.all(fill(MAX_BATCH));
  await Promise.all(fill(MAX_BATCH));
  assert.equal(stub.received.length, BREAKER_FAILURES + 4, "after a success it takes 5 failures again");
});

test("a 429 is honoured: quiet for Retry-After seconds, no retry", async () => {
  stub.mode = { kind: "status", status: 429, headers: { "retry-after": "30" } };
  await Promise.all(fill(MAX_BATCH));
  stub.mode = { kind: "ok" };
  await Promise.all(fill(MAX_BATCH));
  assert.equal(stub.received.length, 1);
  now += 31_000;
  await Promise.all(fill(MAX_BATCH));
  assert.equal(stub.received.length, 2);
});

test("at most 200 events are held; the rest are dropped", async () => {
  stub.mode = { kind: "slow", ms: 5000 };
  const done = fill(500);
  assert.ok(bufferedCount() <= MAX_BUFFERED, `${bufferedCount()} held`);
  assert.equal(stats.queued, MAX_BUFFERED);
  assert.equal(stats.dropped, 500 - MAX_BUFFERED);
  await Promise.all(done);
  assert.equal(bufferedCount(), 0);
  assert.equal(stats.failed, MAX_BUFFERED, "every slow POST timed out");
});
