// Options and where they come from: what the caller passes, else the
// environment (ALLSIGHT_KEY, ALLSIGHT_ENDPOINT, ALLSIGHT_DISABLED,
// ALLSIGHT_VERIFY), read once per instance. No key or no endpoint means the
// library does nothing, and so does an endpoint that isn't https.

import type { Destination } from "./transport.js";

export const VERSION = "0.1.0";

export type AllSightOptions = {
  /** The site's ingest key (as_live_…). Default: ALLSIGHT_KEY. */
  key?: string;
  /** AllSight's address, e.g. https://allsight.example.com (/v1/events is added). Default: ALLSIGHT_ENDPOINT. */
  endpoint?: string;
  /** Turns the library off. Default: ALLSIGHT_DISABLED=1. */
  disabled?: boolean;
  /** Also send human visits that came from an AI assistant (referrer or utm_source). Default: true. */
  sendHumanReferrals?: boolean;
  /** Send those visitors' IP addresses too. Crawlers' IPs are always sent (AllSight verifies crawlers by IP). Default: false. */
  forwardIp?: boolean;
  /** Send one `test` event on the first request this instance sees, and log the answer. Default: ALLSIGHT_VERIFY=1. */
  verify?: boolean;
};

declare const process: { env: Record<string, string | undefined> };

type Env = { key?: string; endpoint?: string; disabled?: string; verify?: string; runtime?: string };

let env: Env | null = null;
let last: { key: string; endpoint: string; destination: Destination | null } | null = null;
const urls = new Map<string, string | null>();
let verifyDone = false;

/** Where to send, or null when the library is off. */
export function resolve(options: AllSightOptions | undefined): Destination | null {
  const fromEnv = readEnv();
  if (options?.disabled ?? isOn(fromEnv.disabled)) return null;
  const key = options?.key ?? fromEnv.key;
  const endpoint = options?.endpoint ?? fromEnv.endpoint;
  if (!key || !endpoint) return null;
  // The same key and endpoint on every request: no work after the first.
  if (last && last.key === key && last.endpoint === endpoint) return last.destination;
  const url = eventsUrl(endpoint);
  const destination = url
    ? { url, key, collector: { name: "allsight-next" as const, version: VERSION, platform: `next ${fromEnv.runtime || "unknown"}` } }
    : null;
  last = { key, endpoint, destination };
  return destination;
}

/** True once per instance when verify is on: the first request sends the test event. */
export function takeVerify(options: AllSightOptions | undefined): boolean {
  if (verifyDone || !(options?.verify ?? isOn(readEnv().verify))) return false;
  verifyDone = true;
  return true;
}

// Static `process.env.NAME` reads: platforms that bind environment variables
// at build time (Vercel's edge) only see names written out like this.
function readEnv(): Env {
  if (env) return env;
  try {
    env = {
      key: process.env.ALLSIGHT_KEY,
      endpoint: process.env.ALLSIGHT_ENDPOINT,
      disabled: process.env.ALLSIGHT_DISABLED,
      verify: process.env.ALLSIGHT_VERIFY,
      runtime: process.env.NEXT_RUNTIME,
    };
  } catch {
    // No `process` at all: options only.
    env = {};
  }
  return env;
}

function isOn(value: string | undefined): boolean {
  return value === "1" || value === "true";
}

/** The endpoint's /v1/events URL; null unless it is https (plain http only to this machine, for development). */
export function eventsUrl(endpoint: string): string | null {
  const cached = urls.get(endpoint);
  if (cached !== undefined) return cached;
  let result: string | null = null;
  try {
    const url = new URL(endpoint);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.protocol === "https:" || (url.protocol === "http:" && local)) {
      const path = url.pathname.replace(/\/+$/, "");
      url.pathname = path.endsWith("/v1/events") ? path : `${path}/v1/events`;
      url.search = "";
      url.hash = "";
      result = url.href;
    }
  } catch {
    result = null;
  }
  if (urls.size < 16) urls.set(endpoint, result);
  return result;
}

/** Forgets the environment read and the verify flag. Tests only. */
export function resetConfig(): void {
  env = null;
  last = null;
  urls.clear();
  verifyDone = false;
}
