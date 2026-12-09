// Google as the GA4 tests see it: OAuth's token and revoke endpoints, the
// Admin API's account summaries and property, and the Data API's runReport
// answering from the recorded reports in ga4/fixtures/ (filtered to the
// asked date range and paged by limit / offset, as GA4 does). Every request
// is remembered. Nothing reaches the network.
//
// ga4Skeleton() connects a site's GA4 through the real endpoints on it, for
// the GA4 tests and the leak suite: a Google account, the property, its
// history imported, a primary traffic source picked, and one OAuth round
// trip left open.

import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { ADMIN_API, DATA_API, REVOKE_URL, TOKEN_URL } from "../ga4/google.ts";
import { currentTransports, setTransports } from "../providers.ts";
import type { Harness } from "./harness.ts";
import { runJobs } from "./harness.ts";

export const FIXTURE_PROPERTY = "properties/312345678";
export const FIXTURE_CLIENT_ID = "123456789012-fixture.apps.googleusercontent.com";

type Report = { dimensionHeaders: Array<{ name: string }>; rows: Array<{ dimensionValues: Array<{ value: string }>; metricValues: Array<{ value: string }> }>; [k: string]: unknown };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../ga4/fixtures/${name}`, import.meta.url), "utf8"));

export type FakeGoogle = {
  fetch: typeof fetch;
  calls: Array<{ method: string; url: string; body: string | null }>;
  /** Mutable: what the next answers look like. */
  options: {
    sub: string;
    email: string;
    /** Send a refresh token with the code exchange (Google does on first consent, or with prompt=consent). */
    sendRefresh: boolean;
    scopes: string[];
    /** The refresh token is dead: invalid_grant. */
    invalidGrant: boolean;
    /** Multiply the AI sessions on these GA4 dates (yyyymmdd): GA4 revising a day. */
    revise: Record<string, number>;
    thresholded: boolean;
    /** tokensPerProjectPerHour.remaining in every answer. */
    quotaRemaining: number;
    /** Answer the next n runReports with 429 RESOURCE_EXHAUSTED. */
    rateLimited: number;
    /** Properties this account can't read (403). */
    forbidden: string[];
  };
};

function jwt(claims: Record<string, unknown>): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ alg: "RS256", kid: "fixture" })}.${part(claims)}.c2lnbmF0dXJl`;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function fakeGoogle(overrides: Partial<FakeGoogle["options"]> = {}): FakeGoogle {
  const fake: FakeGoogle = {
    calls: [],
    options: {
      // A Google account of its own per fake: another test's (or a local run's) grant never shares it.
      sub: `1${String(randomInt(1e9)).padStart(9, "0")}${String(randomInt(1e9)).padStart(9, "0")}`,
      email: "analytics@tallyboard.example",
      sendRefresh: true,
      scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/analytics.readonly"],
      invalidGrant: false,
      revise: {},
      thresholded: false,
      quotaRemaining: 13979,
      rateLimited: 0,
      forbidden: [],
      ...overrides,
    },
    fetch: async () => json(500, {}),
  };
  let minted = 0;
  fake.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : null;
    fake.calls.push({ method, url, body });
    const o = fake.options;
    const auth = new Headers(init?.headers).get("authorization") ?? "";

    if (url === TOKEN_URL) {
      const form = new URLSearchParams(body ?? "");
      const access = `ya29.fixture-access-${++minted}-0123456789abcdef`;
      if (form.get("grant_type") === "authorization_code") {
        if (form.get("code") === "bad-code") return json(400, { error: "invalid_grant", error_description: "Malformed auth code." });
        return json(200, {
          access_token: access,
          expires_in: 3599,
          scope: o.scopes.join(" "),
          token_type: "Bearer",
          id_token: jwt({ iss: "https://accounts.google.com", aud: process.env.GOOGLE_OAUTH_CLIENT_ID, sub: o.sub, email: o.email, email_verified: true }),
          ...(o.sendRefresh ? { refresh_token: `1//fixture-refresh-${o.sub}-0123456789abcdefghij` } : {}),
        });
      }
      if (o.invalidGrant) return json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
      return json(200, { access_token: access, expires_in: 3599, scope: o.scopes.join(" "), token_type: "Bearer" });
    }
    if (url === REVOKE_URL) return json(200, {});
    if (!auth.startsWith("Bearer ya29.fixture-access-")) return json(401, { error: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" } });

    if (url.startsWith(`${ADMIN_API}/accountSummaries`)) return json(200, fixture("account-summaries.json"));
    if (url.startsWith(`${ADMIN_API}/properties/`)) {
      const id = url.slice(ADMIN_API.length + 1);
      if (o.forbidden.includes(id)) return json(403, { error: { code: 403, message: "User does not have sufficient permissions for this property.", status: "PERMISSION_DENIED" } });
      return json(200, { ...fixture("property.json"), name: id });
    }
    const report = /\/(properties\/\d+):runReport$/.exec(url);
    if (url.startsWith(DATA_API) && report) {
      if (o.forbidden.includes(report[1]!)) return json(403, { error: { code: 403, message: "User does not have sufficient permissions for this property.", status: "PERMISSION_DENIED" } });
      if (o.rateLimited > 0) {
        o.rateLimited--;
        return json(429, { error: { code: 429, message: "Exhausted property tokens per project per hour.", status: "RESOURCE_EXHAUSTED" } });
      }
      const request = JSON.parse(body ?? "{}") as { dimensions?: Array<{ name: string }>; dateRanges: Array<{ startDate: string; endDate: string }>; limit?: number; offset?: number };
      const names = (request.dimensions ?? []).map((d) => d.name).join(",");
      const quota = { tokensPerDay: { consumed: 21, remaining: 199470 }, tokensPerHour: { consumed: 21, remaining: 39950 }, tokensPerProjectPerHour: { consumed: 21, remaining: o.quotaRemaining } };
      if (!names) return json(200, { metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }], rows: [{ metricValues: [{ value: "431" }] }], rowCount: 1, metadata: { currencyCode: "USD", timeZone: "America/New_York" }, propertyQuota: quota });
      const file = names === "date" ? "report-totals.json" : names.includes("eventName") ? "report-ai-key-events.json" : "report-ai-landings.json";
      const recorded = fixture(file) as Report;
      const from = request.dateRanges[0]!.startDate.replace(/-/g, "");
      const to = request.dateRanges[0]!.endDate.replace(/-/g, "");
      const rows = recorded.rows
        .filter((r) => r.dimensionValues[0]!.value >= from && r.dimensionValues[0]!.value <= to)
        .map((r) => {
          const factor = file === "report-ai-landings.json" ? o.revise[r.dimensionValues[0]!.value] : undefined;
          return factor ? { ...r, metricValues: r.metricValues.map((m, i) => (i === 0 ? { value: String(Number(m.value) * factor) } : m)) } : r;
        });
      const offset = request.offset ?? 0;
      const page = rows.slice(offset, offset + (request.limit ?? 10_000));
      return json(200, {
        ...recorded,
        rows: page.length ? page : undefined,
        rowCount: rows.length,
        metadata: { ...(recorded.metadata as object), ...(o.thresholded ? { subjectToThresholding: true } : {}) },
        propertyQuota: quota,
      });
    }
    return json(404, { error: { code: 404, message: `fake Google has no ${method} ${url}`, status: "NOT_FOUND" } });
  }) as typeof fetch;
  return fake;
}

/** Points the Google transport at a fake, with a fixture OAuth client; returns a function that puts things back. */
export function pointAtFakeGoogle(fake: FakeGoogle): () => void {
  const before = currentTransports();
  const env = { id: process.env.GOOGLE_OAUTH_CLIENT_ID, secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET };
  process.env.GOOGLE_OAUTH_CLIENT_ID = FIXTURE_CLIENT_ID;
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "GOCSPX-fixture-client-secret-0123";
  setTransports({ ...before, google: fake.fetch });
  return () => {
    setTransports(before);
    if (env.id === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    else process.env.GOOGLE_OAUTH_CLIENT_ID = env.id;
    if (env.secret === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    else process.env.GOOGLE_OAUTH_CLIENT_SECRET = env.secret;
  };
}

/** The state parameter of a consent URL. */
export const stateOf = (url: string) => new URL(url).searchParams.get("state")!;

/** Consent through the real endpoints: start, then the callback with Google's code. Returns the grant. */
export async function consent(h: Pick<Harness, "ok">, userId: string, siteId: string): Promise<string> {
  const { url } = await h.ok("/internal/ga4/oauth/start", { userId, siteId });
  const result = await h.ok("/internal/ga4/oauth/callback", { userId, state: stateOf(url), code: "fixture-code" });
  if (!result.grantId) throw new Error(`consent: ${JSON.stringify(result)}`);
  return result.grantId;
}

export type Ga4Skeleton = { grantId: string; connectionId: string; fake: FakeGoogle; restore: () => void };

/** A site's GA4 connected on fixtures and its history imported. Leaves the fake in place until restore(). */
export async function ga4Skeleton(h: Pick<Harness, "ok">, userId: string, site: { siteId: string }, fake = fakeGoogle()): Promise<Ga4Skeleton> {
  const restore = pointAtFakeGoogle(fake);
  const grantId = await consent(h, userId, site.siteId);
  const { connectionId } = await h.ok("/internal/ga4/connect", { userId, siteId: site.siteId, grantId, propertyId: FIXTURE_PROPERTY });
  await runJobs();
  await h.ok("/internal/traffic/primary", { userId, siteId: site.siteId, source: "ga4" });
  // A round trip started and never finished.
  await h.ok("/internal/ga4/oauth/start", { userId, siteId: site.siteId });
  return { grantId, connectionId, fake, restore };
}
