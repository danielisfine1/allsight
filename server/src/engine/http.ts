// Small helpers every provider's execute() shares: hashing the exact bytes,
// keeping only the response headers worth storing, reading Retry-After.

import { createHash } from "node:crypto";

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Request ids, rate limits and timing; never cookies or anything credential-like. */
const KEEP = /^(x-request-id|request-id|retry-after|date|content-type|x-ratelimit-.+|anthropic-ratelimit-.+|openai-processing-ms|openai-version)$/i;

export function keptHeaders(headers: Headers): Record<string, string> {
  const kept: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (KEEP.test(name)) kept[name.toLowerCase()] = value;
  });
  return kept;
}

/** Retry-After in milliseconds: seconds or an HTTP date. */
export function retryAfterMs(value: string | null | undefined, now: Date): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now.getTime());
}
