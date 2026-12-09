// A small Cloudflare API client for a client-created API token (D19: the
// skeleton's auth path; OAuth comes later with the same calls). REST for
// tokens and zones, GraphQL Analytics for traffic. Plain fetch.
//
// Limits (https://developers.cloudflare.com/analytics/graphql-api/limits/,
// checked 2026-10-19): GraphQL allows 300 queries per 5 minutes per token, so
// every GraphQL call takes a slot from a sliding-window limiter first. Errors
// come back as CloudflareError with a kind the caller can act on; a GraphQL
// error inside an HTTP 200 is an error too. "Try again later" answers are
// retried twice with backoff; anything else is thrown for the job queue.
//
// Every response is offered to onResponse (URL, request body, status, exact
// body, SHA-256), so the caller can keep the raw record (raw.connector_pulls).

import { createHash } from "node:crypto";

export const API_BASE = "https://api.cloudflare.com/client/v4";

export type ErrorKind = "auth" | "permission" | "rate_limited" | "plan_limit" | "bad_request" | "not_found" | "unavailable" | "network";

export class CloudflareError extends Error {
  kind: ErrorKind;
  status: number | null;
  retryAfterMs: number | null;
  constructor(kind: ErrorKind, status: number | null, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = "CloudflareError";
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export type RawResponse = { url: string; requestBody: string | null; status: number; bodyText: string; sha256: string; receivedAt: string };

export type RateLimiter = { acquire(): Promise<void> };

/** At most `limit` calls in any `windowMs`. One per token: Cloudflare counts per token. */
export function slidingWindowLimiter(
  limit = 300,
  windowMs = 5 * 60_000,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> } = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
): RateLimiter {
  const calls: number[] = [];
  return {
    async acquire() {
      for (;;) {
        const now = clock.now();
        while (calls.length && calls[0]! <= now - windowMs) calls.shift();
        if (calls.length < limit) {
          calls.push(now);
          return;
        }
        await clock.sleep(calls[0]! + windowMs - now);
      }
    },
  };
}

export type CloudflareClientOptions = {
  token: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  /** GraphQL limiter; defaults to 300 per 5 minutes. Share one per token. */
  limiter?: RateLimiter;
  sleep?: (ms: number) => Promise<void>;
  onResponse?: (response: RawResponse) => void;
  timeoutMs?: number;
};

export type RestPage<T> = { result: T; resultInfo: { page: number; perPage: number; totalPages: number; count: number; totalCount: number } | null };

export type CloudflareClient = {
  rest<T>(path: string, query?: Record<string, string | number>): Promise<RestPage<T>>;
  /** POST / PUT / PATCH / DELETE on the REST API (the Rulesets API's writes); never retried here. */
  write<T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, query?: Record<string, string | number>): Promise<RestPage<T>>;
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
};

const PLAN_LIMIT = /cannot request data older than|query time range is too large|limit must be|number of fields can't be more than/i;
const RATE_LIMITED = /rate limiter budget depleted|exceeded its rate limit|too many nodes|consumed excessive resources/i;
const TRY_LATER = /try again later/i;
const NOT_AUTHORIZED = /not authorized|does not have access|unauthorized/i;

// A malformed token gets HTTP 400 (6003/6111 on REST, 9106 on GraphQL); a
// well-formed wrong one 401 (1000 on REST, 10000 on GraphQL). Seen 2026-10-19.
const TOKEN_REJECTED = new Set([1000, 6003, 6111, 9106]);

type ApiError = { code?: number; message?: string; error_chain?: ApiError[] };

const codesOf = (errors: ApiError[]): number[] =>
  errors.flatMap((e) => [...(typeof e.code === "number" ? [e.code] : []), ...codesOf(e.error_chain ?? [])]);

function graphqlErrorKind(status: number, message: string, codes: number[]): ErrorKind {
  if (status === 401 || codes.some((code) => TOKEN_REJECTED.has(code))) return "auth";
  if (status === 403 || NOT_AUTHORIZED.test(message)) return "permission";
  if (status === 429 || RATE_LIMITED.test(message)) return "rate_limited";
  if (status === 503 || status >= 500 || TRY_LATER.test(message)) return "unavailable";
  if (PLAN_LIMIT.test(message)) return "plan_limit";
  return "bad_request";
}

function restErrorKind(status: number, codes: number[]): ErrorKind {
  if (status === 401 || codes.some((code) => TOKEN_REJECTED.has(code))) return "auth";
  if (status === 403) return "permission";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "unavailable";
  return "bad_request";
}

const FIVE_MINUTES = 5 * 60_000;

export function createCloudflareClient(options: CloudflareClientOptions): CloudflareClient {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? API_BASE).replace(/\/+$/, "");
  const limiter = options.limiter ?? slidingWindowLimiter();
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  async function send(url: string, init: RequestInit): Promise<{ status: number; headers: Headers; bodyText: string }> {
    let res: Response;
    let bodyText: string;
    try {
      res = await doFetch(url, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${options.token}` },
        signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
      });
      bodyText = await res.text();
    } catch (err) {
      throw new CloudflareError("network", null, `Cloudflare didn't answer: ${err instanceof Error ? err.message : String(err)}`);
    }
    options.onResponse?.({
      url,
      requestBody: typeof init.body === "string" ? init.body : null,
      status: res.status,
      bodyText,
      sha256: createHash("sha256").update(bodyText, "utf8").digest("hex"),
      receivedAt: new Date().toISOString(),
    });
    return { status: res.status, headers: res.headers, bodyText };
  }

  const parse = (bodyText: string): Record<string, unknown> | null => {
    try {
      const json: unknown = JSON.parse(bodyText);
      return json && typeof json === "object" ? (json as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const retryAfter = (headers: Headers): number | null => {
    const seconds = Number(headers.get("retry-after"));
    return headers.get("retry-after") && Number.isFinite(seconds) ? seconds * 1000 : null;
  };

  async function call<T>(method: string, path: string, query: Record<string, string | number>, payload?: unknown): Promise<RestPage<T>> {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const init: RequestInit = payload === undefined ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
    const { status, headers, bodyText } = await send(url.toString(), init);
    const body = parse(bodyText);
    const errors = Array.isArray(body?.errors) ? (body.errors as ApiError[]) : [];
    if (status < 200 || status >= 300 || body?.success !== true) {
      const message = errors.map((e) => `${e.message ?? "error"}${e.code ? ` (${e.code})` : ""}`).join("; ") || `HTTP ${status}`;
      const kind = status >= 400 ? restErrorKind(status, codesOf(errors)) : "bad_request";
      throw new CloudflareError(kind, status, `${method} ${path}: ${message}`, retryAfter(headers));
    }
    const info = body.result_info as Record<string, number> | undefined;
    return {
      result: body.result as T,
      resultInfo: info
        ? { page: info.page ?? 1, perPage: info.per_page ?? 0, totalPages: info.total_pages ?? 1, count: info.count ?? 0, totalCount: info.total_count ?? 0 }
        : null,
    };
  }

  const rest = <T>(path: string, query: Record<string, string | number> = {}) => call<T>("GET", path, query);
  const write = <T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, payload?: unknown, query: Record<string, string | number> = {}) =>
    call<T>(method, path, query, payload);

  async function graphqlOnce<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    await limiter.acquire();
    const requestBody = JSON.stringify({ query, variables });
    const { status, headers, bodyText } = await send(`${base}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: requestBody,
    });
    const body = parse(bodyText);
    // GraphQL errors, or a REST-style envelope when the token is rejected.
    const errors = Array.isArray(body?.errors) ? (body.errors as ApiError[]) : [];
    if (status !== 200 || errors.length > 0 || !body?.data) {
      const message = errors.map((e) => e.message ?? "error").join("; ") || `HTTP ${status}`;
      const kind = graphqlErrorKind(status, message, codesOf(errors));
      const wait = retryAfter(headers) ?? (kind === "rate_limited" ? FIVE_MINUTES : null);
      throw new CloudflareError(kind, status, `GraphQL: ${message}`, wait);
    }
    return body.data as T;
  }

  async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await graphqlOnce<T>(query, variables);
      } catch (err) {
        const transient = err instanceof CloudflareError && (err.kind === "unavailable" || err.kind === "network");
        if (!transient || attempt >= 2) throw err;
        await sleep(1000 * 4 ** attempt);
      }
    }
  }

  return { rest, write, graphql };
}
