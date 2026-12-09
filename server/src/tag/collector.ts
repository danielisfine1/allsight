// The collector's tag routes (tag-event-v1, 05 §3, §4.2):
//
//   GET  /v1/tag.js   the tag script (tag/dist/tag.js), cached by browsers for an hour
//   POST /v1/tag      events from the tag, by public tag id → 202
//
// For POST /v1/tag, cheapest refusals first: the per-IP limit, the declared
// size, the body (16 KB) and the contract, the tag id (cached lookup), the
// per-tag limit. Then, in memory, per event: the site's hostnames (and the
// request's Origin), bots and automated browsers, consent (a consent-mode
// tag's events need "granted"), the browser's clock (03 §4), the per-visitor
// limit, and the visitor's AI-referred session (sessions.ts). Only tests and
// AI-referred sessions' events are queued, as one tag.events job: 202 once
// durable. Everything else becomes counts per site and hour, flushed as a
// tag.counts job once a minute (a site's first hit at once, so "Verify" sees
// it within seconds). The IP and user agent are used for the visitor key and
// the device class, and never stored, queued or logged; nor is a body.

import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { ContractError } from "../collector/contract.ts";
import { RateLimiter } from "../collector/limits.ts";
import { REPO_ROOT, tagLimits } from "../config.ts";
import { matchCrawler } from "../crawlers/classify.ts";
import { aiReferrer } from "../crawlers/referrers.ts";
import { enqueue } from "../jobs/boss.ts";
import { log } from "../log.ts";
import { MAX_TAG_BODY_BYTES, parseTagBatch, type TagConsent, type TagMode } from "./contract.ts";
import { lookupTag, type TagSite } from "./ids.ts";
import { VisitorSessions } from "./sessions.ts";

/** Events older than this (by the browser's corrected clock) are late: dropped and counted. */
export const MAX_TAG_AGE_MS = 24 * 3_600_000;
/** A browser clock further off than this is suspect: the receive time is used. */
export const MAX_CLOCK_OFFSET_MS = 24 * 3_600_000;
/** How often a site's counts reach the worker, at most. */
export const FLUSH_EVERY_MS = 60_000;

export type Device = "desktop" | "mobile" | "tablet";

export type QueuedTagEvent = {
  id: string;
  type: "pageview" | "event" | "test";
  sessionId: string | null;
  /** Event time (ISO), the browser's clock corrected by its offset. */
  at: string;
  clockSuspect: boolean;
  entry: boolean;
  platform: string | null;
  host: string;
  path: string;
  ref: string | null;
  utm: string | null;
  name: string | null;
  code: string | null;
  device: Device | null;
};

export type TagEventsJob = {
  clientId: string;
  siteId: string;
  receivedAt: string;
  tagVersion: string;
  mode: TagMode;
  consent: TagConsent;
  events: QueuedTagEvent[];
};

export type TagCounts = {
  views: number;
  landings: number;
  aiEvents: number;
  tests: number;
  bots: number;
  otherHost: number;
  noConsent: number;
  late: number;
  limited: number;
};

export type TagCountsJob = {
  clientId: string;
  siteId: string;
  /** Counts per UTC hour of arrival (ISO hour → counts). */
  hours: Record<string, TagCounts>;
  lastHit: { at: string; host: string; path: string } | null;
  rejected: Array<{ host: string; count: number; lastSeenAt: string }>;
  tagVersion: string | null;
};

const zero = (): TagCounts => ({ views: 0, landings: 0, aiEvents: 0, tests: 0, bots: 0, otherHost: 0, noConsent: 0, late: 0, limited: 0 });

const BOT_UA = /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|pagespeed|phantomjs|puppeteer|playwright|selenium|python-|curl\/|wget|httpclient|okhttp|go-http|java\//i;

/** An automated client by its user agent: a registry crawler, a generic bot, or a headless browser. */
export function isBotAgent(ua: string): boolean {
  return !ua || BOT_UA.test(ua) || matchCrawler(ua) !== null;
}

export function deviceOf(ua: string): Device {
  if (/iPad|Tablet|PlayBook|Silk|Kindle|Android(?!.*Mobile)/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Windows Phone|Opera Mini/i.test(ua)) return "mobile";
  return "desktop";
}

function hostOf(origin: string | null): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// The script ---------------------------------------------------------------------

type Script = { body: Buffer; gzip: Buffer; etag: string };

let script: Script | undefined;

/** tag/dist/tag.js, read once per process (node tag/build.mjs writes it from tag/src/tag.js). */
export function tagScript(): Script {
  if (script) return script;
  const body = readFileSync(`${REPO_ROOT}tag/dist/tag.js`);
  script = { body, gzip: gzipSync(body, { level: 9 }), etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 16)}"` };
  return script;
}

export function serveScript(req: IncomingMessage, res: ServerResponse): number {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain" }).end("GET the script.");
    return 405;
  }
  const s = tagScript();
  const headers: Record<string, string> = {
    "content-type": "application/javascript; charset=utf-8",
    // Every site loads the same file: an hour in the browser, a day stale while it refreshes.
    "cache-control": "public, max-age=3600, stale-while-revalidate=86400",
    etag: s.etag,
    vary: "accept-encoding",
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
    "x-content-type-options": "nosniff",
  };
  if (req.headers["if-none-match"] === s.etag) {
    res.writeHead(304, headers).end();
    return 304;
  }
  const gzip = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  const body = gzip ? s.gzip : s.body;
  res.writeHead(200, { ...headers, ...(gzip ? { "content-encoding": "gzip" } : {}), "content-length": String(body.length) });
  res.end(req.method === "HEAD" ? undefined : body);
  return 200;
}

// Events ---------------------------------------------------------------------------

export type TagReply = { status: number; error?: string; detail?: string; retryAfter?: number };

type Pending = {
  clientId: string;
  siteId: string;
  hours: Map<string, TagCounts>;
  lastHit: TagCountsJob["lastHit"];
  rejected: Map<string, { count: number; lastSeenAt: string }>;
  tagVersion: string | null;
};

export type TagEndpointOptions = {
  limits?: Partial<ReturnType<typeof tagLimits>>;
  now?: () => Date;
  /** The visitor's IP, as the collector's per-IP limit reads it. */
  clientIp: (req: IncomingMessage) => string;
};

export function tagEndpoint(options: TagEndpointOptions) {
  const limits = { ...tagLimits(), ...options.limits };
  const now = options.now ?? (() => new Date());
  const perIp = new RateLimiter(limits.perIp, limits.burstPerIp);
  const perTag = new RateLimiter(limits.perTag, limits.burstPerTag);
  const perVisitor = new RateLimiter(limits.perVisitor, limits.burstPerVisitor);
  const sessions = new VisitorSessions();
  const pending = new Map<string, Pending>();
  const flushedAt = new Map<string, number>();
  const flushing = new Set<Promise<void>>();

  function pendingFor(site: TagSite): Pending {
    let p = pending.get(site.siteId);
    if (!p) pending.set(site.siteId, (p = { clientId: site.clientId, siteId: site.siteId, hours: new Map(), lastHit: null, rejected: new Map(), tagVersion: null }));
    return p;
  }

  function countsAt(p: Pending, at: Date): TagCounts {
    const hour = `${at.toISOString().slice(0, 13)}:00:00.000Z`;
    let c = p.hours.get(hour);
    if (!c) p.hours.set(hour, (c = zero()));
    return c;
  }

  async function flushSite(siteId: string, at: number) {
    const p = pending.get(siteId);
    if (!p) return;
    pending.delete(siteId);
    flushedAt.set(siteId, at);
    const job: TagCountsJob = {
      clientId: p.clientId,
      siteId: p.siteId,
      hours: Object.fromEntries(p.hours),
      lastHit: p.lastHit,
      rejected: [...p.rejected].map(([host, r]) => ({ host, ...r })).sort((a, b) => b.count - a.count).slice(0, 5),
      tagVersion: p.tagVersion,
    };
    try {
      await enqueue(null, "tag.counts", job);
    } catch (err) {
      // Counts only: lost if Postgres is down for the minute. Never the events themselves.
      log.error("tag counts not queued:", err instanceof Error ? err.message : String(err));
    }
  }

  function flushLater(siteId: string, at: number) {
    const done = flushSite(siteId, at).finally(() => flushing.delete(done));
    flushing.add(done);
  }

  /** Queues every site's counts whose last flush is a minute old (all of them when `all`). */
  async function flush(all = false) {
    const at = now().getTime();
    for (const siteId of [...pending.keys()]) {
      if (all || at - (flushedAt.get(siteId) ?? 0) >= FLUSH_EVERY_MS) flushLater(siteId, at);
    }
    await Promise.all([...flushing]);
  }

  const timer = setInterval(() => {
    void flush();
    const at = now().getTime();
    sessions.sweep(at);
    perIp.sweep();
    perTag.sweep();
    perVisitor.sweep();
  }, 5_000);
  timer.unref();

  async function events(req: IncomingMessage): Promise<TagReply> {
    const ip = options.clientIp(req);
    const byIp = perIp.take(ip);
    if (!byIp.ok) return { status: 429, error: "rate_limited", detail: "Too many requests from this address.", retryAfter: byIp.retryAfter };
    const declared = Number(req.headers["content-length"] ?? NaN);
    if (declared > MAX_TAG_BODY_BYTES) return { status: 413, error: "too_large", detail: `The body is over ${MAX_TAG_BODY_BYTES} bytes.` };
    const type = String(req.headers["content-type"] ?? "");
    if (!/^(text\/plain|application\/json)\s*(;|$)/i.test(type)) return { status: 400, error: "invalid_body", detail: "Content-Type must be text/plain or application/json." };

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_TAG_BODY_BYTES) return { status: 413, error: "too_large", detail: `The body is over ${MAX_TAG_BODY_BYTES} bytes.` };
      chunks.push(chunk as Buffer);
    }
    let batch;
    try {
      batch = parseTagBatch(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch (err) {
      if (err instanceof SyntaxError) return { status: 400, error: "invalid_body", detail: "The body isn't JSON." };
      if (err instanceof ContractError) return { status: 400, error: "invalid_body", detail: err.message };
      throw err;
    }

    const site = await lookupTag(batch.tag);
    // Unknown and disabled tags are dropped without a word (05 §3 control 5).
    if (!site || site.disabled) return { status: 202 };
    const byTag = perTag.take(site.siteId);
    if (!byTag.ok) return { status: 429, error: "rate_limited", detail: "Too many requests for this tag.", retryAfter: byTag.retryAfter };

    const received = now();
    const rt = received.getTime();
    const p = pendingFor(site);
    p.tagVersion = batch.tv;
    const counts = countsAt(p, received);
    const hosts = new Set(site.hosts);
    const reject = (host: string) => {
      counts.otherHost++;
      const r = p.rejected.get(host) ?? { count: 0, lastSeenAt: received.toISOString() };
      r.count++;
      r.lastSeenAt = received.toISOString();
      p.rejected.set(host, r);
    };
    const origin = req.headers.origin;
    const originHost = typeof origin === "string" && origin !== "null" ? hostOf(origin) : null;
    const ua = String(req.headers["user-agent"] ?? "").slice(0, 1024);
    const bot = batch.wd || isBotAgent(ua);
    const gpc = req.headers["sec-gpc"] === "1";
    const device = deviceOf(ua);
    const offset = rt - batch.sent;
    const clockSuspect = Math.abs(offset) > MAX_CLOCK_OFFSET_MS;
    const visitor = sessions.visitor(site.siteId, ip, ua, rt);

    const queued: QueuedTagEvent[] = [];
    for (const e of batch.events) {
      if (originHost && !hosts.has(originHost)) {
        reject(originHost);
        continue;
      }
      if (!hosts.has(e.host)) {
        reject(e.host);
        continue;
      }
      const eventTime = clockSuspect ? rt : Math.min(rt, e.at + offset);
      const base = { id: e.id, at: new Date(eventTime).toISOString(), clockSuspect, host: e.host, path: e.path, device };
      if (e.type === "test") {
        // "Verify": the site owner's own visit, whatever the consent (the tag sends one only for ?allsight_verify=).
        counts.tests++;
        queued.push({ ...base, type: "test", sessionId: null, entry: false, platform: null, ref: null, utm: null, name: null, code: e.code });
        continue;
      }
      if (bot) {
        counts.bots++;
        continue;
      }
      if ((site.mode === "consent" && batch.consent !== "granted") || gpc) {
        counts.noConsent++;
        continue;
      }
      if (rt - eventTime > MAX_TAG_AGE_MS) {
        counts.late++;
        continue;
      }
      if (!perVisitor.take(`${site.siteId}:${visitor}`).ok) {
        counts.limited++;
        continue;
      }

      let live = sessions.live(visitor, eventTime);
      if (e.type === "pageview") {
        counts.views++;
        if (!p.lastHit || p.lastHit.at <= base.at) p.lastHit = { at: base.at, host: e.host, path: e.path.slice(0, 300) };
        const refHost = hostOf(e.ref);
        const internal = refHost !== null && hosts.has(refHost);
        if (!internal) counts.landings++;
        const platform = internal ? null : (aiReferrer(e.ref, e.utm ? `utm_source=${encodeURIComponent(e.utm)}` : null)?.platform ?? null);
        if (platform) {
          // A reload or a second click from the same assistant stays one visit.
          if (!live || live.platform !== platform) live = sessions.start(visitor, platform, eventTime);
        } else if (refHost !== null && !internal) {
          // Arrived from somewhere else: a new visit, not an AI-referred one.
          sessions.end(visitor);
          live = null;
        }
        if (!live) continue;
        sessions.touch(live, eventTime);
        counts.aiEvents++;
        queued.push({ ...base, type: "pageview", sessionId: live.id, entry: !internal, platform: platform && !internal ? platform : null, ref: e.ref, utm: e.utm, name: null, code: null });
      } else {
        if (!live) continue;
        sessions.touch(live, eventTime);
        counts.aiEvents++;
        queued.push({ ...base, type: "event", sessionId: live.id, entry: false, platform: null, ref: null, utm: null, name: e.name, code: null });
      }
    }

    // A site quiet for a minute has its counts sent at once: its first hit shows in "Verify" within seconds.
    if (rt - (flushedAt.get(site.siteId) ?? 0) >= FLUSH_EVERY_MS) flushLater(site.siteId, rt);
    if (!queued.length) return { status: 202 };
    const job: TagEventsJob = {
      clientId: site.clientId,
      siteId: site.siteId,
      receivedAt: received.toISOString(),
      tagVersion: batch.tv,
      mode: batch.mode,
      consent: batch.consent,
      events: queued,
    };
    await enqueue(null, "tag.events", job);
    return { status: 202 };
  }

  return {
    events,
    flush,
    async close() {
      clearInterval(timer);
      await flush(true);
    },
    /** For tests: how many visits are open in memory. */
    get openSessions() {
      return sessions.size;
    },
  };
}
