// Token buckets for the collector (05 §3 control 4): one per IP and one per
// key, refilled continuously. In memory, per process: the collector is one
// process in R1, and Cloudflare's rate-limiting rule in front is the first
// line. Idle buckets are swept so a flood of addresses can't grow the map
// without bound.

export type Bucket = { tokens: number; at: number };

export class RateLimiter {
  readonly perSecond: number;
  readonly burst: number;
  #buckets = new Map<string, Bucket>();
  #maxKeys: number;

  constructor(perSecond: number, burst: number, maxKeys = 100_000) {
    this.perSecond = perSecond;
    this.burst = burst;
    this.#maxKeys = maxKeys;
  }

  /** Takes one token for `key`: ok, or how many seconds until one is free. */
  take(key: string, now = performance.now()): { ok: true } | { ok: false; retryAfter: number } {
    let bucket = this.#buckets.get(key);
    if (!bucket) {
      if (this.#buckets.size >= this.#maxKeys) this.sweep(now);
      bucket = { tokens: this.burst, at: now };
      this.#buckets.set(key, bucket);
    } else {
      bucket.tokens = Math.min(this.burst, bucket.tokens + ((now - bucket.at) / 1000) * this.perSecond);
      bucket.at = now;
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfter: Math.max(1, Math.ceil((1 - bucket.tokens) / this.perSecond)) };
  }

  /** Drops full buckets (idle long enough to have refilled); if that frees nothing, the oldest half. */
  sweep(now = performance.now()) {
    for (const [key, b] of this.#buckets) {
      if (b.tokens + ((now - b.at) / 1000) * this.perSecond >= this.burst) this.#buckets.delete(key);
    }
    if (this.#buckets.size < this.#maxKeys) return;
    let drop = Math.floor(this.#buckets.size / 2);
    for (const key of this.#buckets.keys()) {
      if (drop-- <= 0) break;
      this.#buckets.delete(key);
    }
  }

  get size() {
    return this.#buckets.size;
  }
}
