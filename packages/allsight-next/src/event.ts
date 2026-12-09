// Builds the v1 event for a matched request (ingest-event-v1.md, Event). Only
// called after a match. Reads the URL and a fixed allowlist of headers: never
// cookies, authorization or the body. No status, duration or bytes: Proxy runs
// before the page is rendered, so it can't know them.

import { isSkippedPath } from "./filter.js";
import type { IngestEvent, Match, RequestLike } from "./types.js";

/** The contract's header allowlist, with the ones that carry the client IP apart: a human's are sent only with forwardIp. */
const HEADERS = ["accept", "accept-language", "from", "signature-agent", "signature", "signature-input", "cf-ipcountry"];
const IP_HEADERS = ["x-forwarded-for", "cf-connecting-ip", "x-real-ip"];

const MAX_UA = 1024;
const MAX_REFERER = 2048;

export const VERIFY_USER_AGENT = "AllSight-Verify (allsight-next)";

/** The event for a matched request, or null when it shouldn't be sent (a skipped path, or a crawler with no IP). */
export function buildEvent(request: RequestLike, match: Match, forwardIp: boolean, now: number): IngestEvent | null {
  const url = splitUrl(request.url);
  if (isSkippedPath(url.path)) return null;
  const withIp = match.kind === "crawler" || forwardIp;
  const ip = withIp ? clientIp(request) : null;
  // The contract requires an IP for a crawler; an event without one would fail the whole batch.
  if (match.kind === "crawler" && !ip) return null;

  const headers: Record<string, string> = {};
  for (const name of withIp ? [...HEADERS, ...IP_HEADERS] : HEADERS) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  const referer = request.headers.get("referer");

  const event: IngestEvent = {
    id: newId(),
    ts: new Date(now).toISOString(),
    kind: match.kind,
    method: request.method.toUpperCase(),
    scheme: scheme(request, url.scheme),
    host: host(request, url.host),
    path: url.path,
    ua: (request.headers.get("user-agent") ?? "").slice(0, MAX_UA),
    match: match.rule,
  };
  if (url.query) event.query = url.query;
  if (ip) event.ip = ip;
  if (referer) event.referer = referer.slice(0, MAX_REFERER);
  if (Object.keys(headers).length > 0) event.headers = headers;
  return event;
}

/** The `test` event "Verify installation" looks for; never counted. Names the site's host, nothing about the visitor. */
export function buildTestEvent(request: RequestLike, now: number): IngestEvent {
  const url = splitUrl(request.url);
  return {
    id: newId(),
    ts: new Date(now).toISOString(),
    kind: "test",
    method: "GET",
    scheme: scheme(request, url.scheme),
    host: host(request, url.host),
    path: "/",
    ua: VERIFY_USER_AGENT,
    match: "verify",
  };
}

/** Scheme, host, path and raw query of a URL, without decoding or normalizing anything. */
export function splitUrl(url: string): { scheme: string; host: string; path: string; query: string } {
  const schemeEnd = url.indexOf("://");
  const scheme = schemeEnd > 0 ? url.slice(0, schemeEnd).toLowerCase() : "";
  const hostStart = schemeEnd > 0 ? schemeEnd + 3 : 0;
  let pathStart = url.length;
  for (let i = hostStart; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c === 47 || c === 63 || c === 35) {
      pathStart = i;
      break;
    }
  }
  const host = url.slice(hostStart, pathStart);
  let rest = url.slice(pathStart);
  const hash = rest.indexOf("#");
  if (hash >= 0) rest = rest.slice(0, hash);
  const q = rest.indexOf("?");
  const path = q < 0 ? rest : rest.slice(0, q);
  return { scheme, host, path: path.startsWith("/") ? path : `/${path}`, query: q < 0 ? "" : rest.slice(q + 1) };
}

/** The client IP as the site sees it: the platform's own value, then the usual proxy headers. */
export function clientIp(request: RequestLike): string | null {
  if (typeof request.ip === "string" && request.ip) return request.ip;
  const direct = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-real-ip");
  if (direct?.trim()) return direct.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first || null;
}

function scheme(request: RequestLike, fromUrl: string): "https" | "http" {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded === "https" || forwarded === "http") return forwarded;
  return fromUrl === "http" ? "http" : "https";
}

function host(request: RequestLike, fromUrl: string): string {
  return (request.headers.get("host") || fromUrl).toLowerCase();
}

/** A UUID v4. crypto.randomUUID is in Node 19+ and the edge runtime; the fallback covers older Node. */
export function newId(): string {
  const webCrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (webCrypto && typeof webCrypto.randomUUID === "function") return webCrypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (webCrypto && typeof webCrypto.getRandomValues === "function") webCrypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
