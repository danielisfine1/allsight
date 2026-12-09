// How long to wait before another attempt at a provider call (03 §7):
// exponential backoff with jitter, and never sooner than the provider asked
// (Retry-After, or the engine's and Cloudflare client's retryAfterMs).

const BASE_MS = 15_000;
const CAP_MS = 30 * 60_000;

/** Delay before attempt `attempt + 1`, given the attempt that just failed (1-based). */
export function retryDelayMs(attempt: number, retryAfterMs: number | null, random: () => number = Math.random): number {
  const backoff = Math.min(CAP_MS, BASE_MS * 2 ** Math.max(0, attempt - 1));
  // Up to 25% jitter, so jobs that failed together don't retry together.
  const jittered = Math.round(backoff * (1 + 0.25 * random()));
  return Math.min(CAP_MS, Math.max(jittered, retryAfterMs ?? 0));
}
