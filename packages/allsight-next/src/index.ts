// @allsight/next: sends a Next.js app's AI crawler and AI-referred requests to
// AllSight, from proxy.ts (Next 16) or middleware.ts (Next 14 and 15).
// The "never hurt" contract (D20): only a cheap user-agent / referrer check in
// the request; the send happens after the response, inside event.waitUntil;
// nothing ever throws; the request and response are never touched; cookies
// and bodies are never read; no key, no endpoint, or ALLSIGHT_DISABLED=1
// means it does nothing at all.

import { resolve, takeVerify, type AllSightOptions } from "./config.js";
import { buildEvent, buildTestEvent } from "./event.js";
import { detect } from "./filter.js";
import { clock, enqueue, sendNow, stats, type Destination } from "./transport.js";
import type { EventLike, RequestLike } from "./types.js";

export { VERSION, type AllSightOptions } from "./config.js";
export type { EventLike, IngestBatch, IngestEvent, RequestLike } from "./types.js";

/**
 * The paths a proxy needs for AllSight: everything except Next's build output
 * and images, so robots.txt, sitemap.xml and llms.txt are in. Next reads
 * `config.matcher` without running your code, so copy this string into your
 * config as a literal; importing it doesn't work there.
 */
export const matcher = "/((?!_next/static|_next/image|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot)$).*)";

/**
 * Call it first thing in your proxy / middleware: `allsight(request, event)`.
 * Returns nothing, never throws, and never changes the request or response.
 */
export function allsight(request: RequestLike, event?: EventLike | null, options?: AllSightOptions): void {
  try {
    const destination = resolve(options);
    if (!destination) return;
    const now = clock.now();
    if (takeVerify(options)) keepAlive(event, verify(destination, request, now));
    const match = detect(request, options?.sendHumanReferrals ?? true);
    if (!match) return;
    const ingestEvent = buildEvent(request, match, options?.forwardIp ?? false, now);
    if (!ingestEvent) {
      stats.dropped++;
      return;
    }
    keepAlive(event, enqueue(destination, ingestEvent));
  } catch {
    stats.errors++;
  }
}

/**
 * Wraps an existing proxy / middleware: AllSight looks at the request, then
 * your handler runs with the same request and event, and its result is
 * returned as is (a value, a promise or a thrown error).
 */
export function withAllSight<Req extends RequestLike, Ev extends EventLike, Result>(
  handler: (request: Req, event: Ev) => Result,
  options?: AllSightOptions,
): (request: Req, event: Ev) => Result {
  return (request: Req, event: Ev) => {
    allsight(request, event, options);
    return handler(request, event);
  };
}

function keepAlive(event: EventLike | null | undefined, promise: Promise<unknown>): void {
  try {
    event?.waitUntil(promise);
  } catch {
    stats.errors++;
  }
}

async function verify(destination: Destination, request: RequestLike, now: number): Promise<void> {
  try {
    const status = await sendNow(destination, buildTestEvent(request, now));
    const where = new URL(destination.url).host;
    if (status !== null && status >= 200 && status < 300) {
      console.info(`[allsight] verify: test event accepted by ${where} (${status}). Installed; unset ALLSIGHT_VERIFY.`);
    } else {
      console.warn(`[allsight] verify: test event not accepted by ${where} (${status ?? "no answer"}). ${hint(status)}`);
    }
  } catch {
    stats.errors++;
  }
}

function hint(status: number | null): string {
  if (status === 401) return "The key is wrong or revoked: check ALLSIGHT_KEY.";
  if (status === null) return "No answer within 1 s: check ALLSIGHT_ENDPOINT.";
  return "Check ALLSIGHT_ENDPOINT and ALLSIGHT_KEY.";
}
