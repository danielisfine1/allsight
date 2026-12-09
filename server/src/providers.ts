// How the server reaches providers: the HTTP transport per provider (fetch,
// or recorded fixtures in tests and the keyless smoke run), the transports to
// a client's own site (the BD widget's status action, the cPanel FTP server,
// AllSight's own fetcher and the headless browser for readiness: public hosts
// only, outbound.ts), and the Cloudflare
// GraphQL rate limiter, one per token across every job in the process
// (Cloudflare counts 300 queries per 5 minutes per token).
//
// One worker process in R1, so in-process limiters are enough; with several,
// the limiter moves to Postgres.

import { createHash } from "node:crypto";
import { connectFtp, type FtpClient, type FtpOptions } from "./archive/ftp.ts";
import { createCloudflareClient, slidingWindowLimiter, type CloudflareClient, type RateLimiter, type RawResponse } from "./cloudflare/client.ts";
import { assertPublicHost, publicFetch } from "./outbound.ts";
import { rendererUrl } from "./config.ts";
import { cdpRenderer, type Renderer } from "./sitefetch/render.ts";

export type FtpConnect = (options: FtpOptions) => Promise<FtpClient>;

export type Transports = {
  cloudflare?: typeof fetch;
  openai?: typeof fetch;
  anthropic?: typeof fetch;
  perplexity?: typeof fetch;
  widget?: typeof fetch;
  ftp?: FtpConnect;
  /** AllSight's own fetcher (robots.txt, llms.txt, sitemaps, pages: sitefetch/). */
  site?: typeof fetch;
  /** The headless browser for watched pages; null: none. */
  renderer?: Renderer | null;
  /** Google's OAuth and GA4 APIs (W5-D). */
  google?: typeof fetch;
};

let transports: Transports = {};

/** Replaces the providers' transports (fixtures); {} restores fetch. */
export function setTransports(next: Transports) {
  transports = next;
}

/** The transports in use, to put back after a test swaps one. */
export const currentTransports = (): Transports => ({ ...transports });

export const openaiFetch = (): typeof fetch => transports.openai ?? fetch;

/** The HTTP transport for an answer engine's provider. */
export const engineFetch = (provider: "openai" | "anthropic" | "perplexity"): typeof fetch => transports[provider] ?? fetch;

/** fetch() to a client's site (Verify installation): public addresses only, redirects not followed. */
export const widgetFetch = (): typeof fetch => transports.widget ?? publicFetch;

/** fetch() to a client's site for AllSight's own fetcher: public addresses only, redirects not followed. */
export const siteFetch = (): typeof fetch => transports.site ?? publicFetch;

/** The headless browser at RENDERER_URL, or null without one. */
export const siteRenderer = (): Renderer | null => (transports.renderer !== undefined ? transports.renderer : rendererUrl() ? cdpRenderer(rendererUrl()) : null);

/** Connects to a client's FTP server: public addresses only. */
export const ftpConnect = (): FtpConnect =>
  transports.ftp ??
  (async (options) => {
    await assertPublicHost(options.host);
    return connectFtp(options);
  });

const limiters = new Map<string, RateLimiter>();

/** The process's limiter for a token, keyed by its hash (the token itself isn't kept). */
function limiterFor(token: string): RateLimiter {
  const key = createHash("sha256").update(token).digest("hex");
  let limiter = limiters.get(key);
  if (!limiter) {
    limiter = slidingWindowLimiter();
    limiters.set(key, limiter);
  }
  return limiter;
}

export function cloudflareClient(token: string, onResponse?: (response: RawResponse) => void): CloudflareClient {
  return createCloudflareClient({ token, fetch: transports.cloudflare ?? fetch, limiter: limiterFor(token), onResponse });
}

/** fetch() to Google (OAuth, the GA4 Admin and Data APIs), or the recorded answers in tests. */
export const googleFetch = (): typeof fetch => transports.google ?? fetch;
