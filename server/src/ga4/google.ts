// Google's side of the GA4 connector, plain fetch (providers.ts googleFetch):
//
//   OAuth 2.0   the consent URL (PKCE S256 even as a confidential client,
//               RFC 9700; offline access for a refresh token), the code
//               exchange, refreshing an access token, revoking. Scopes:
//               openid and email (to know which Google account consented:
//               one refresh token per account and client, 05 §1.2) and
//               analytics.readonly. Granular consent can leave a scope out,
//               so the granted list is read back, never assumed.
//   Admin API   v1beta accountSummaries (the property picker) and properties
//               (timezone, currency, creation date)
//   Data API    v1beta runReport, with returnPropertyQuota
//
// Errors come back as GoogleError with a kind the caller can act on:
// invalid_grant (the refresh token is dead: reauth_required), auth (an access
// token refused), permission, quota (429 RESOURCE_EXHAUSTED: the property's
// or AllSight's project's tokens are spent), bad_request, not_found,
// unavailable (5xx), network, not_configured (no OAuth client on this server).
//
// Every API answer is offered to onResponse (URL, request body, status, exact
// body), so the caller can keep the raw record (raw.connector_pulls). Tokens
// never go into the URL or the request body that is kept: they travel in the
// Authorization header, or in the form posted to the token endpoint, which is
// never recorded.

import { createHash, randomBytes } from "node:crypto";
import { googleOAuth } from "../config.ts";
import { registerSecret } from "../log.ts";
import { googleFetch } from "../providers.ts";
import { Secret } from "../vault.ts";

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const ADMIN_API = "https://analyticsadmin.googleapis.com/v1beta";
export const DATA_API = "https://analyticsdata.googleapis.com/v1beta";

export const GA4_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
export const SCOPES = ["openid", "email", GA4_SCOPE];

const TIMEOUT_MS = 30_000;

export type GoogleErrorKind = "invalid_grant" | "auth" | "permission" | "quota" | "bad_request" | "not_found" | "unavailable" | "network" | "not_configured";

export class GoogleError extends Error {
  kind: GoogleErrorKind;
  status: number | null;
  retryAfterMs: number | null;
  constructor(kind: GoogleErrorKind, status: number | null, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = "GoogleError";
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export type GoogleResponse = { url: string; requestBody: string | null; status: number; bodyText: string; receivedAt: string };

/** The OAuth client from .env, or a not_configured error that says what to set. */
export function oauthClient() {
  const client = googleOAuth();
  if (!client.clientId || !client.clientSecret) {
    throw new GoogleError("not_configured", null, "Google Analytics isn't set up on this server: GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are empty (README, Google Analytics 4).");
  }
  registerSecret(client.clientSecret);
  return client;
}

// ---- OAuth -----------------------------------------------------------------

/** A PKCE pair: the verifier is kept (encrypted) until the callback, the challenge goes to Google. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/**
 * Where the browser goes to consent. select_account lets an agency pick the
 * right Google account; consent forces a fresh refresh token, asked for only
 * when Google didn't send one and none is stored for the account (each one
 * counts against Google's 100 per account and client).
 */
export function authorizationUrl(input: { state: string; challenge: string; prompt: "select_account" | "consent"; loginHint?: string }): string {
  const client = oauthClient();
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: input.prompt,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
  });
  if (input.loginHint) params.set("login_hint", input.loginHint);
  return `${AUTH_URL}?${params}`;
}

export type GoogleAccount = { sub: string; email: string | null };

export type TokenSet = {
  accessToken: Secret<{ token: string }>;
  /** Present the first time an account consents (or with prompt=consent); null otherwise. */
  refreshToken: Secret<{ token: string }> | null;
  expiresAt: Date;
  scopes: string[];
  /** From the ID token, when openid was granted. */
  account: GoogleAccount | null;
};

async function call(url: string, init: RequestInit): Promise<{ status: number; bodyText: string; headers: Headers }> {
  let res: Response;
  try {
    res = await googleFetch()(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new GoogleError("network", null, `Google didn't answer: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { status: res.status, bodyText: await res.text(), headers: res.headers };
}

function retryAfter(headers: Headers): number | null {
  const value = headers.get("retry-after");
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

/** The token endpoint's answer, or the error it means. */
async function tokenCall(form: Record<string, string>): Promise<Record<string, unknown>> {
  const { status, bodyText, headers } = await call(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    // An HTML error page: the status says enough.
  }
  if (status >= 200 && status < 300) return body;
  const code = typeof body.error === "string" ? body.error : "";
  const said = typeof body.error_description === "string" ? body.error_description : code || `HTTP ${status}`;
  if (code === "invalid_grant") throw new GoogleError("invalid_grant", status, `Google no longer accepts AllSight's access: ${said}`);
  if (code === "invalid_client" || code === "unauthorized_client") throw new GoogleError("not_configured", status, `Google refused AllSight's OAuth client: ${said}`);
  if (status === 429) throw new GoogleError("quota", status, `Google is rate-limiting sign-ins: ${said}`, retryAfter(headers));
  if (status >= 500) throw new GoogleError("unavailable", status, `Google's sign-in service failed: ${said}`, retryAfter(headers));
  throw new GoogleError("bad_request", status, `Google refused the request: ${said}`);
}

/** The ID token's claims. It came straight from Google's token endpoint over TLS, so its signature needn't be checked (OIDC Core §3.1.3.7). */
export function idTokenAccount(idToken: unknown, clientId: string): GoogleAccount | null {
  if (typeof idToken !== "string") return null;
  const part = idToken.split(".")[1];
  if (!part) return null;
  let claims: { sub?: unknown; email?: unknown; aud?: unknown; iss?: unknown };
  try {
    claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const iss = String(claims.iss ?? "");
  if (claims.aud !== clientId || (iss !== "https://accounts.google.com" && iss !== "accounts.google.com")) return null;
  if (typeof claims.sub !== "string" || !/^[0-9A-Za-z_-]{1,255}$/.test(claims.sub)) return null;
  return { sub: claims.sub, email: typeof claims.email === "string" ? claims.email.slice(0, 320) : null };
}

function tokenSet(body: Record<string, unknown>, clientId: string, now: Date): TokenSet {
  if (typeof body.access_token !== "string") throw new GoogleError("bad_request", 200, "Google's token answer had no access token.");
  registerSecret(body.access_token);
  const refresh = typeof body.refresh_token === "string" ? body.refresh_token : null;
  if (refresh) registerSecret(refresh);
  return {
    accessToken: new Secret({ token: body.access_token }),
    refreshToken: refresh ? new Secret({ token: refresh }) : null,
    expiresAt: new Date(now.getTime() + Math.max(60, Number(body.expires_in) || 3600) * 1000),
    scopes: typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : [],
    account: idTokenAccount(body.id_token, clientId),
  };
}

/** The authorization code → tokens (with the PKCE verifier). */
export async function exchangeCode(code: string, verifier: string, now = new Date()): Promise<TokenSet> {
  const client = oauthClient();
  const body = await tokenCall({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: client.redirectUri,
  });
  return tokenSet(body, client.clientId, now);
}

/** A fresh access token from a stored refresh token. invalid_grant: the grant is dead. */
export async function refreshAccessToken(refreshToken: string, now = new Date()): Promise<TokenSet> {
  const client = oauthClient();
  const body = await tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: client.clientId, client_secret: client.clientSecret });
  return tokenSet(body, client.clientId, now);
}

/** Ends the Google account's consent to AllSight (every token of it). An already dead token is fine. */
export async function revokeToken(token: string): Promise<void> {
  const { status } = await call(REVOKE_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
  });
  if (status >= 500) throw new GoogleError("unavailable", status, `Google's revoke endpoint failed (HTTP ${status}).`);
}

// ---- APIs --------------------------------------------------------------------

type ApiError = { error?: { code?: number; message?: string; status?: string } };

/** One API call with a bearer token: JSON back, or the GoogleError it means. */
async function api<T>(
  accessToken: string,
  url: string,
  init: { method: "GET" | "POST"; body?: unknown },
  onResponse?: (r: GoogleResponse) => void,
): Promise<T> {
  const requestBody = init.body === undefined ? null : JSON.stringify(init.body);
  const { status, bodyText, headers } = await call(url, {
    method: init.method,
    headers: { authorization: `Bearer ${accessToken}`, ...(requestBody ? { "content-type": "application/json" } : {}) },
    ...(requestBody ? { body: requestBody } : {}),
  });
  onResponse?.({ url, requestBody, status, bodyText, receivedAt: new Date().toISOString() });
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    body = null;
  }
  if (status >= 200 && status < 300 && body) return body as T;
  const e = (body as ApiError | null)?.error;
  const said = e?.message ?? `HTTP ${status}`;
  const wait = retryAfter(headers);
  if (status === 401) throw new GoogleError("auth", status, `Google refused the access token: ${said}`);
  if (status === 403) throw new GoogleError("permission", status, `No access: ${said}`);
  if (status === 404) throw new GoogleError("not_found", status, said);
  if (status === 429 || e?.status === "RESOURCE_EXHAUSTED") throw new GoogleError("quota", status, `GA4 quota spent: ${said}`, wait);
  if (status >= 500) throw new GoogleError("unavailable", status, `Google's API failed: ${said}`, wait);
  throw new GoogleError("bad_request", status, said);
}

export type PropertySummary = { propertyId: string; name: string; accountId: string; accountName: string; type: string };

/** Every GA4 property the account can read, by account (the property picker). */
export async function listProperties(accessToken: string): Promise<PropertySummary[]> {
  type Page = {
    accountSummaries?: Array<{ account?: string; displayName?: string; propertySummaries?: Array<{ property?: string; displayName?: string; propertyType?: string }> }>;
    nextPageToken?: string;
  };
  const out: PropertySummary[] = [];
  let pageToken = "";
  for (let i = 0; i < 20; i++) {
    const page = await api<Page>(accessToken, `${ADMIN_API}/accountSummaries?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`, { method: "GET" });
    for (const account of page.accountSummaries ?? []) {
      for (const p of account.propertySummaries ?? []) {
        if (!p.property || !/^properties\/[0-9]{1,20}$/.test(p.property)) continue;
        out.push({
          propertyId: p.property,
          name: p.displayName ?? p.property,
          accountId: account.account ?? "",
          accountName: account.displayName ?? "",
          type: p.propertyType ?? "PROPERTY_TYPE_ORDINARY",
        });
      }
    }
    if (!page.nextPageToken) break;
    pageToken = page.nextPageToken;
  }
  return out;
}

export type PropertyDetails = {
  propertyId: string;
  name: string;
  timeZone: string;
  currency: string | null;
  serviceLevel: "standard" | "360" | null;
  createdAt: Date | null;
};

export async function getProperty(accessToken: string, propertyId: string): Promise<PropertyDetails> {
  const p = await api<{ name?: string; displayName?: string; timeZone?: string; currencyCode?: string; serviceLevel?: string; createTime?: string }>(
    accessToken,
    `${ADMIN_API}/${propertyId}`,
    { method: "GET" },
  );
  const created = p.createTime ? new Date(p.createTime) : null;
  return {
    propertyId,
    name: (p.displayName ?? propertyId).slice(0, 300),
    timeZone: p.timeZone || "America/Los_Angeles",
    currency: p.currencyCode ?? null,
    serviceLevel: p.serviceLevel === "GOOGLE_ANALYTICS_360" ? "360" : p.serviceLevel === "GOOGLE_ANALYTICS_STANDARD" ? "standard" : null,
    createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
  };
}

export type ReportResponse = {
  dimensionHeaders?: Array<{ name: string }>;
  metricHeaders?: Array<{ name: string; type?: string }>;
  rows?: Array<{ dimensionValues?: Array<{ value?: string }>; metricValues?: Array<{ value?: string }> }>;
  rowCount?: number;
  metadata?: {
    subjectToThresholding?: boolean;
    samplingMetadatas?: unknown[];
    dataLossFromOtherRow?: boolean;
    timeZone?: string;
    currencyCode?: string;
    emptyReason?: string;
  };
  propertyQuota?: Record<string, { consumed?: number; remaining?: number } | undefined>;
};

/** One page of a report. */
export function runReport(accessToken: string, propertyId: string, body: Record<string, unknown>, onResponse?: (r: GoogleResponse) => void): Promise<ReportResponse> {
  return api<ReportResponse>(accessToken, `${DATA_API}/${propertyId}:runReport`, { method: "POST", body }, onResponse);
}
