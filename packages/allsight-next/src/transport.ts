// Sending to AllSight, always after the response (inside event.waitUntil).
// Events from one warm instance are batched: a batch goes when it has 20
// events or is 2 s old. Everything is bounded: at most 200 events held in
// memory (more are dropped), 1 s per POST, no retries, and a circuit breaker
// per destination: 5 failures in a row and it stays quiet for 10 minutes, then
// one failure reopens it. A 429's Retry-After is honoured the same way. The
// promise a request waits on never rejects.

import type { IngestBatch, IngestEvent } from "./types.js";

export const MAX_BATCH = 20;
export const FLUSH_MS = 2_000;
export const MAX_BUFFERED = 200;
export const TIMEOUT_MS = 1_000;
export const BREAKER_FAILURES = 5;
export const QUIET_MS = 10 * 60_000;
/** The endpoint takes 64 KB; bigger batches are split. */
export const MAX_BODY_BYTES = 60_000;
const MAX_DESTINATIONS = 16;

export type Destination = { url: string; key: string; collector: IngestBatch["collector"] };

type Timer = ReturnType<typeof setTimeout>;

type Batch = { events: IngestEvent[]; done: Promise<void>; settle: () => void; timer: Timer | undefined };

type State = { batch: Batch | null; failures: number; quietUntil: number };

/** Counts, for tests and debugging. Every swallowed error lands in `errors`. */
export const stats = { queued: 0, sent: 0, dropped: 0, failed: 0, errors: 0, posts: 0 };

/** The clock, replaceable in tests. */
export const clock = { now: () => Date.now() };

const RESOLVED: Promise<void> = Promise.resolve();
const states = new Map<string, State>();
let buffered = 0;

function stateFor(destination: Destination): State | null {
  const id = `${destination.url} ${destination.key}`;
  let state = states.get(id);
  if (!state) {
    if (states.size >= MAX_DESTINATIONS) return null;
    state = { batch: null, failures: 0, quietUntil: 0 };
    states.set(id, state);
  }
  return state;
}

/** Queues an event; the promise settles when its batch has been sent or given up on. */
export function enqueue(destination: Destination, event: IngestEvent): Promise<void> {
  const state = stateFor(destination);
  if (!state || clock.now() < state.quietUntil || buffered >= MAX_BUFFERED) {
    stats.dropped++;
    return RESOLVED;
  }
  let batch = state.batch;
  if (!batch) {
    const created = newBatch();
    created.timer = later(FLUSH_MS, () => {
      if (state.batch === created) state.batch = null;
      void send(destination, state, created);
    });
    batch = state.batch = created;
  }
  batch.events.push(event);
  buffered++;
  stats.queued++;
  if (batch.events.length >= MAX_BATCH) {
    clearTimeout(batch.timer);
    state.batch = null;
    const full = batch;
    // Off the request's own turn: the response goes first.
    later(0, () => void send(destination, state, full));
  }
  return batch.done;
}

/** Sends one event on its own, now; resolves to the HTTP status, or null when it never got one. */
export async function sendNow(destination: Destination, event: IngestEvent): Promise<number | null> {
  const state = stateFor(destination);
  if (!state || clock.now() < state.quietUntil) return null;
  return post(destination, state, body(destination, [event]));
}

function newBatch(): Batch {
  let settle = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { events: [], done, settle, timer: undefined };
}

async function send(destination: Destination, state: State, batch: Batch): Promise<void> {
  try {
    for (const chunk of chunks(destination, batch.events)) {
      if (clock.now() < state.quietUntil) {
        stats.dropped += chunk.count;
        continue;
      }
      const status = await post(destination, state, chunk.body);
      if (status !== null && status >= 200 && status < 300) stats.sent += chunk.count;
      else stats.failed += chunk.count;
    }
  } catch {
    stats.errors++;
  } finally {
    buffered = Math.max(0, buffered - batch.events.length);
    batch.settle();
  }
}

/** One POST, bounded by TIMEOUT_MS. Updates the breaker; never throws. */
async function post(destination: Destination, state: State, payload: string): Promise<number | null> {
  stats.posts++;
  let status: number | null = null;
  let retryAfter = 0;
  try {
    const response = await withTimeout(
      fetch(destination.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${destination.key}` },
        body: payload,
        signal: timeoutSignal(TIMEOUT_MS),
      }),
      TIMEOUT_MS + 100,
    );
    status = response.status;
    if (status === 429) retryAfter = Number(response.headers.get("retry-after")) || 0;
    // The answer's body isn't needed; let the connection go.
    response.body?.cancel().catch(() => {});
  } catch {
    // Down, slow, refused, or not HTTP at all: a failure like any other.
  }
  if (status !== null && status >= 200 && status < 300) {
    state.failures = 0;
  } else {
    state.failures++;
    if (state.failures >= BREAKER_FAILURES) state.quietUntil = clock.now() + QUIET_MS;
    if (retryAfter > 0) state.quietUntil = Math.max(state.quietUntil, clock.now() + Math.min(retryAfter * 1000, QUIET_MS));
  }
  return status;
}

function body(destination: Destination, events: IngestEvent[]): string {
  const batch: IngestBatch = { v: 1, collector: destination.collector, events };
  return JSON.stringify(batch);
}

/** The batch as one or more bodies under MAX_BODY_BYTES (an event too big on its own is dropped). */
function chunks(destination: Destination, events: IngestEvent[]): Array<{ body: string; count: number }> {
  const whole = body(destination, events);
  if (byteLength(whole) <= MAX_BODY_BYTES) return [{ body: whole, count: events.length }];
  const envelope = byteLength(body(destination, []));
  const out: Array<{ body: string; count: number }> = [];
  let current: IngestEvent[] = [];
  let size = envelope;
  for (const event of events) {
    const bytes = byteLength(JSON.stringify(event)) + 1;
    if (envelope + bytes > MAX_BODY_BYTES) {
      stats.dropped++;
      continue;
    }
    if (size + bytes > MAX_BODY_BYTES && current.length > 0) {
      out.push({ body: body(destination, current), count: current.length });
      current = [];
      size = envelope;
    }
    current.push(event);
    size += bytes;
  }
  if (current.length > 0) out.push({ body: body(destination, current), count: current.length });
  return out;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** AbortSignal.timeout where the runtime has it, else a plain AbortController. */
function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  if (typeof AbortController === "undefined") return undefined;
  const controller = new AbortController();
  later(ms, () => controller.abort());
  return controller.signal;
}

/** Rejects after `ms` even if the runtime ignores the abort signal, so a batch always settles. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = later(ms, () => reject(new Error("timeout")));
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** setTimeout that doesn't keep a Node process alive (edge timers have no unref). */
function later(ms: number, fn: () => void): Timer {
  const timer = setTimeout(fn, ms);
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/** Forgets every queue, breaker and count. Tests only. */
export function resetTransport(): void {
  for (const state of states.values()) {
    if (state.batch) {
      clearTimeout(state.batch.timer);
      state.batch.settle();
    }
  }
  states.clear();
  buffered = 0;
  for (const name of Object.keys(stats) as Array<keyof typeof stats>) stats[name] = 0;
}

export function bufferedCount(): number {
  return buffered;
}
