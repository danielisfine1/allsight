// The public collector's request handling (D16 condition 1, 05 §3): only
//
//   POST /v1/events   ingest events v1 (docs/design/ingest-event-v1.md)
//   POST /v1/tag      tag events v1 from AllSight's tracking tag (tag/collector.ts)
//   GET  /v1/tag.js   the tracking tag's script
//   GET  /health      is the database reachable?
//
// and none of the /internal routes. For POST /v1/events, cheapest refusals
// first: the per-IP limit, the key's shape, the body's declared size, the key
// (cached lookup, constant-time hash compare), the per-key limit, then the
// body itself (64 KB at most) and the contract. Then, still before any heavy
// work, it truncates human IPs (05 §4.3), drops events whose time is outside
// the window, and queues the batch as one ingest.events job: 202 once the job
// is durable. Postgres unreachable or too many requests in flight: 503 with
// Retry-After (collectors drop the batch; the cPanel archive fills the gap).
//
// Never logs a key, a body or an event: only counts, once a minute.

import type { IncomingMessage, ServerResponse } from "node:http";
import { collectorLimits, type tagLimits } from "../config.ts";
import { db } from "../db.ts";
import { enqueue } from "../jobs/boss.ts";
import { humanQuery, humanReferer, truncateIp } from "../ingest/privacy.ts";
import type { IngestEventsJob } from "../ingest/events.ts";
import { log } from "../log.ts";
import { ContractError, parseBatch, type IngestEvent } from "./contract.ts";
import { authenticate, bearerKey } from "./keys.ts";
import { RateLimiter } from "./limits.ts";
import { serveScript, tagEndpoint } from "../tag/collector.ts";

export const MAX_BODY_BYTES = 64 * 1024;
/** Events older than this, or further ahead than the skew, are dropped and counted. */
export const MAX_AGE_MS = 7 * 86_400_000;
export const MAX_SKEW_MS = 10 * 60_000;
const MAX_IN_FLIGHT = 256;

type Reply = { status: number; error?: string; detail?: string; retryAfter?: number };

/** What a person's event keeps: IP truncated, query and referrer trimmed (05 §4.3). */
export function onArrival(event: IngestEvent): IngestEvent {
  if (event.kind !== "ai_referral") return event;
  return { ...event, ip: truncateIp(event.ip), query: humanQuery(event.query), referer: humanReferer(event.referer) };
}

export type CollectorOptions = {
  limits?: Partial<ReturnType<typeof collectorLimits>>;
  tagLimits?: Partial<ReturnType<typeof tagLimits>>;
  now?: () => Date;
};

export function collectorHandler(options: CollectorOptions = {}) {
  const limits = { ...collectorLimits(), ...options.limits };
  const now = options.now ?? (() => new Date());
  const perIp = new RateLimiter(limits.perIp, limits.burstPerIp);
  const perKey = new RateLimiter(limits.perKey, limits.burstPerKey);
  const counts = new Map<number, number>();
  let inFlight = 0;

  const timer = setInterval(() => {
    if (!counts.size) return;
    log.info(`collector, last minute: ${[...counts].map(([status, n]) => `${status}×${n}`).join(", ")}`);
    counts.clear();
    perIp.sweep();
    perKey.sweep();
  }, 60_000);
  timer.unref();

  function clientIp(req: IncomingMessage): string {
    const socket = req.socket.remoteAddress ?? "unknown";
    if (!limits.proxyHops) return socket;
    const forwarded = String(req.headers["x-forwarded-for"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return forwarded[forwarded.length - limits.proxyHops] ?? socket;
  }

  const tag = tagEndpoint({ limits: options.tagLimits, now, clientIp });

  async function events(req: IncomingMessage): Promise<Reply> {
    const ip = clientIp(req);
    const byIp = perIp.take(ip);
    if (!byIp.ok) return { status: 429, error: "rate_limited", detail: "Too many requests from this address.", retryAfter: byIp.retryAfter };

    const key = bearerKey(req.headers.authorization);
    if (!key) return { status: 401, error: "unauthorized", detail: "Send Authorization: Bearer <site ingest key>." };
    const declared = Number(req.headers["content-length"] ?? NaN);
    if (declared > MAX_BODY_BYTES) return { status: 413, error: "too_large", detail: `The body is over ${MAX_BODY_BYTES} bytes.` };
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] ?? ""))) {
      return { status: 400, error: "invalid_body", detail: "Content-Type must be application/json." };
    }

    const owner = await authenticate(key);
    if (!owner) return { status: 401, error: "unauthorized", detail: "Unknown or revoked key." };
    const byKey = perKey.take(owner.keyId);
    if (!byKey.ok) return { status: 429, error: "rate_limited", detail: "Too many requests for this key.", retryAfter: byKey.retryAfter };

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) return { status: 413, error: "too_large", detail: `The body is over ${MAX_BODY_BYTES} bytes.` };
      chunks.push(chunk as Buffer);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return { status: 400, error: "invalid_body", detail: "The body isn't JSON." };
    }
    let batch;
    try {
      batch = parseBatch(body);
    } catch (err) {
      if (err instanceof ContractError) return { status: 400, error: "invalid_body", detail: err.message };
      throw err;
    }

    const received = now();
    const oldest = received.getTime() - MAX_AGE_MS;
    const newest = received.getTime() + MAX_SKEW_MS;
    const inRange = batch.events.filter((e) => {
      const t = Date.parse(e.ts);
      return t >= oldest && t <= newest;
    });
    const job: IngestEventsJob = {
      clientId: owner.clientId,
      siteId: owner.siteId,
      keyId: owner.keyId,
      receivedAt: received.toISOString(),
      collector: batch.collector,
      events: inRange.map(onArrival),
      outOfRange: batch.events.length - inRange.length,
    };
    if (job.events.length) await enqueue(null, "ingest.events", job);
    return { status: 202 };
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? "/").split("?")[0];
    let reply: Reply;
    if (path === "/v1/tag.js") {
      const status = serveScript(req, res);
      counts.set(status, (counts.get(status) ?? 0) + 1);
      return;
    }
    try {
      if (path === "/v1/tag") {
        if (req.method !== "POST") {
          reply = { status: 405, error: "method_not_allowed", detail: "POST tag events here." };
        } else if (inFlight >= MAX_IN_FLIGHT) {
          reply = { status: 503, error: "busy", detail: "Too many requests in flight.", retryAfter: 5 };
        } else {
          inFlight++;
          try {
            reply = await tag.events(req);
          } finally {
            inFlight--;
          }
        }
      } else if (path === "/v1/events") {
        if (req.method !== "POST") {
          reply = { status: 405, error: "method_not_allowed", detail: "POST events here." };
        } else if (inFlight >= MAX_IN_FLIGHT) {
          reply = { status: 503, error: "busy", detail: "Too many requests in flight.", retryAfter: 5 };
        } else {
          inFlight++;
          try {
            reply = await events(req);
          } finally {
            inFlight--;
          }
        }
      } else if (path === "/health" && req.method === "GET") {
        try {
          await db().query("select 1");
          reply = { status: 200 };
        } catch {
          reply = { status: 503, error: "database_unreachable", detail: "database unreachable" };
        }
      } else {
        reply = { status: 404, error: "not_found", detail: "no such endpoint" };
      }
    } catch (err) {
      // Postgres down (the key lookup or the enqueue): nothing was accepted.
      log.error(`collector ${req.method} ${path} failed:`, err instanceof Error ? err.message : String(err));
      reply = { status: 503, error: "unavailable", detail: "Try again later.", retryAfter: 30 };
    }
    counts.set(reply.status, (counts.get(reply.status) ?? 0) + 1);
    const headers: Record<string, string> = { "cache-control": "no-store" };
    // The tag posts from every client site's pages; it never reads the answer, but a page testing it by hand can.
    if (path === "/v1/tag") headers["access-control-allow-origin"] = "*";
    if (reply.retryAfter) headers["retry-after"] = String(reply.retryAfter);
    // An early refusal leaves the body unread: close the connection rather than drain it.
    if (reply.status >= 400 && !req.readableEnded) headers.connection = "close";
    if (reply.status === 202) return void res.writeHead(202, headers).end();
    if (path === "/health" && reply.status === 200) {
      return void res.writeHead(200, { ...headers, "content-type": "application/json" }).end('{"ok":true}');
    }
    res.writeHead(reply.status, { ...headers, "content-type": "application/json; charset=utf-8" }).end(
      JSON.stringify({ error: reply.error, detail: reply.detail }),
    );
  }

  // close(): the tag's pending counts reach the queue before the process stops.
  return Object.assign(handle, { close: () => tag.close(), flushTag: () => tag.flush(true) });
}
