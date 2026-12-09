// AllSight's own fetcher (03 §3.5, D21): one GET at a time per host, spaced
// SITE_FETCH_INTERVAL_MS apart (BD sites drop bursts:
// CRAWLER_THROTTLE_403.md), with a user agent that says who it is and links
// to what it does. It never sends an AI crawler's user agent: what AI
// crawlers experience comes from the logs.
//
// Redirects are followed by hand (up to 5), each hop to public addresses only
// (providers.ts siteFetch → outbound.ts), and recorded: a robots.txt behind
// two redirects costs every crawler two requests. Conditional requests
// (If-None-Match / If-Modified-Since) when the last fetch of the URL gave an
// ETag or Last-Modified. Bodies are cut at a size per kind, and a gzipped
// sitemap is unpacked. No cookies are sent or kept; only an allowlist of
// response headers is stored.
//
// recordFetch() keeps what happened in raw.site_fetches, the body in object
// storage under clients/<client_id>/site-fetches/. The request happens
// outside any database transaction; the record is written after it.

import { gunzipSync } from "node:zlib";
import { blobs } from "../blobs.ts";
import { siteFetchIntervalMs, webUrl } from "../config.ts";
import { OutboundError } from "../outbound.ts";
import { siteFetch } from "../providers.ts";
import type { Tx } from "../tenant.ts";

export const FETCHER_VERSION = "sitefetch@1";

export type FetchKind = "robots_txt" | "llms_txt" | "sitemap" | "page" | "page_rendered" | "llms_link" | "sitemap_url";

/** AllSight's user agent, with the page that explains the fetcher. */
export const userAgent = () => `Mozilla/5.0 (compatible; AllSightBot/1.0; +${webUrl()}/docs/bot)`;

const MAX_BYTES: Record<FetchKind, number> = {
  robots_txt: 512 * 1024,
  llms_txt: 1024 * 1024,
  sitemap: 10 * 1024 * 1024,
  page: 5 * 1024 * 1024,
  page_rendered: 5 * 1024 * 1024,
  // Enough for a page's head (meta robots) and to tell HTML from an error page.
  llms_link: 128 * 1024,
  sitemap_url: 128 * 1024,
};

const ACCEPT: Record<FetchKind, string> = {
  robots_txt: "text/plain, */*;q=0.1",
  llms_txt: "text/markdown, text/plain;q=0.9, */*;q=0.1",
  sitemap: "application/xml, text/xml;q=0.9, */*;q=0.1",
  page: "text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
  page_rendered: "text/html",
  llms_link: "text/markdown, text/html;q=0.9, */*;q=0.8",
  sitemap_url: "text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
};

const KEPT_HEADERS = [
  "content-type", "content-length", "content-encoding", "content-language", "etag", "last-modified", "cache-control", "expires", "age",
  "x-robots-tag", "server", "x-litespeed-cache", "x-bd-cacheable", "cf-cache-status", "retry-after", "link",
];

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;

export type FetchResult = {
  kind: FetchKind;
  url: string;
  host: string;
  requestedAt: Date;
  durationMs: number;
  status: number | null;
  error: string | null;
  finalUrl: string | null;
  redirects: { url: string; status: number }[];
  headers: Record<string, string>;
  notModified: boolean;
  body: Buffer | null;
  truncated: boolean;
};

// The next moment each host may be asked, reserved synchronously so
// concurrent jobs in this process queue up instead of bursting.
const nextAt = new Map<string, number>();

/** Waits for the host's next turn (the renderer takes one before a page's requests start). */
export async function hostTurn(host: string): Promise<void> {
  const interval = siteFetchIntervalMs();
  const now = Date.now();
  const at = Math.max(now, nextAt.get(host) ?? 0);
  nextAt.set(host, at + interval);
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
}

async function readCapped(res: Response, max: number): Promise<{ body: Buffer; truncated: boolean }> {
  if (!res.body) return { body: Buffer.alloc(0), truncated: false };
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    size += value.byteLength;
    if (size >= max) {
      truncated = size > max;
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  const body = Buffer.concat(chunks);
  return { body: body.length > max ? body.subarray(0, max) : body, truncated };
}

/** A gzip file served as is (sitemap.xml.gz): unpacked, within the kind's limit. */
function gunzipped(body: Buffer, max: number): { body: Buffer; truncated: boolean } {
  if (body.length < 2 || body[0] !== 0x1f || body[1] !== 0x8b) return { body, truncated: false };
  try {
    return { body: gunzipSync(body, { maxOutputLength: max }), truncated: false };
  } catch {
    return { body: Buffer.alloc(0), truncated: true };
  }
}

/** One GET, following redirects by hand. Never throws for the site's answer: status and error say what happened. */
export async function siteGet(
  url: string,
  kind: FetchKind,
  options: { etag?: string | null; lastModified?: string | null; bodyLimit?: number } = {},
): Promise<FetchResult> {
  const requestedAt = new Date();
  const started = performance.now();
  const first = new URL(url);
  const result: FetchResult = {
    kind,
    url,
    host: first.hostname,
    requestedAt,
    durationMs: 0,
    status: null,
    error: null,
    finalUrl: null,
    redirects: [],
    headers: {},
    notModified: false,
    body: null,
    truncated: false,
  };
  const max = options.bodyLimit ?? MAX_BYTES[kind];
  let current = first;
  try {
    for (let hop = 0; ; hop++) {
      await hostTurn(current.hostname);
      const headers: Record<string, string> = { "user-agent": userAgent(), accept: ACCEPT[kind] };
      // Only for the URL asked for: a redirect target is another resource.
      if (hop === 0 && options.etag) headers["if-none-match"] = options.etag;
      if (hop === 0 && options.lastModified) headers["if-modified-since"] = options.lastModified;
      const res = await siteFetch()(current.toString(), { method: "GET", headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && res.status !== 304 && location) {
        await res.body?.cancel().catch(() => undefined);
        result.redirects.push({ url: current.toString(), status: res.status });
        if (hop >= MAX_REDIRECTS) {
          result.error = `More than ${MAX_REDIRECTS} redirects.`;
          break;
        }
        const next = new URL(location, current);
        if (!/^https?:$/.test(next.protocol)) {
          result.error = `Redirects to ${next.protocol} instead of a web address.`;
          break;
        }
        current = next;
        continue;
      }
      result.status = res.status;
      result.finalUrl = current.toString();
      for (const name of KEPT_HEADERS) {
        const value = res.headers.get(name);
        if (value !== null) result.headers[name] = value.slice(0, 1000);
      }
      if (res.status === 304) {
        result.notModified = true;
        await res.body?.cancel().catch(() => undefined);
        break;
      }
      const read = await readCapped(res, max);
      const unpacked = gunzipped(read.body, max);
      result.body = unpacked.body;
      result.truncated = read.truncated || unpacked.truncated;
      break;
    }
  } catch (err) {
    result.error =
      err instanceof OutboundError
        ? err.message
        : err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
          ? `No answer within ${TIMEOUT_MS / 1000} seconds.`
          : `Couldn't connect: ${(err instanceof Error && (err.cause as Error | undefined)?.message) || (err instanceof Error ? err.message : "network error")}.`.slice(0, 300);
  }
  result.durationMs = Math.round(performance.now() - started);
  return result;
}

export type StoredFetch = { fetchId: string; requestedAt: Date };

const EXTENSION: Record<FetchKind, string> = { robots_txt: "txt", llms_txt: "txt", sitemap: "xml", page: "html", page_rendered: "html", llms_link: "bin", sitemap_url: "html" };

/** Stores a fetch: the body in object storage, the record in raw.site_fetches. */
export async function recordFetch(tx: Tx, site: { clientId: string; siteId: string }, result: FetchResult, pageId: string | null = null): Promise<StoredFetch> {
  const blob = result.body ? await blobs().put(site.clientId, "site-fetches", result.body, EXTENSION[result.kind]) : null;
  const { rows } = await tx.query<{ fetch_id: string }>(
    `insert into raw.site_fetches
       (client_id, site_id, kind, url, host, page_id, user_agent, requested_at, duration_ms, status, error, final_url, redirects, headers,
        not_modified, body_key, body_sha256, body_bytes, truncated, fetcher_version)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
     returning fetch_id::text`,
    [
      site.clientId, site.siteId, result.kind, result.url.slice(0, 4000), result.host, pageId, userAgent(), result.requestedAt, result.durationMs,
      result.status, result.status === null ? (result.error ?? "No answer.") : result.error, result.finalUrl?.slice(0, 4000) ?? null,
      JSON.stringify(result.redirects), JSON.stringify(result.headers), result.notModified, blob?.key ?? null, blob?.sha256 ?? null,
      blob?.bytes ?? null, result.truncated, FETCHER_VERSION,
    ],
  );
  return { fetchId: rows[0]!.fetch_id, requestedAt: result.requestedAt };
}

/** A stored fetch's body as text (UTF-8), or null when it had none. */
export async function fetchBody(bodyKey: string | null): Promise<string | null> {
  if (!bodyKey) return null;
  return (await blobs().get(bodyKey)).toString("utf8");
}
