// OAuth 2.1 for the MCP server: how claude.ai, Claude Desktop's connectors
// and ChatGPT connect to /mcp. The person adds AllSight's /mcp URL in their
// assistant, signs in to AllSight, approves the app, and the assistant gets
// a token that acts as them, exactly like a personal access token
// (tokens.ts): every tool still checks that user's access through tenant.ts.
//
// It follows the MCP authorization spec:
//   - discovery: protected resource metadata (RFC 9728) on the server and
//     the web app, authorization server metadata (RFC 8414) on the web app,
//     whose origin is the issuer (BETTER_AUTH_URL);
//   - dynamic client registration (RFC 7591), public clients with PKCE or
//     confidential ones with a client secret;
//   - the authorization code grant with PKCE S256 only, the resource
//     parameter (RFC 8707) checked against /mcp, and `iss` in the redirect
//     (RFC 9207);
//   - access tokens for 1 hour, refresh tokens for 90 days, rotated on every
//     use; a code or refresh token used twice revokes the grant (RFC 9700);
//   - revocation (RFC 7009).
//
// The consent screen is the web app's (app/oauth/authorize), behind its
// session check; the web app's /oauth/token, /oauth/register, /oauth/revoke
// and /.well-known routes forward here as they are, so the reverse proxy
// needs nothing new. Only hashes of codes and tokens are stored, in access.*,
// which only the server's role can read (migrations/*_oauth.sql).
//
//   POST /internal/oauth/metadata   {} → { authorizationServer, protectedResource }
//   POST /internal/oauth/register   { metadata } → { oauth: reply }
//   POST /internal/oauth/check      { clientId, redirectUri?, resource? } → { client, redirectUri }
//   POST /internal/oauth/approve    { userId, clientId, redirectUri, codeChallenge, readOnly } → { code, iss }
//   POST /internal/oauth/token      { form, authorization? } → { oauth: reply }
//   POST /internal/oauth/revoke     { form, authorization? } → { oauth: reply }
//   POST /internal/oauth/grants/list    { userId } → { grants }
//   POST /internal/oauth/grants/revoke  { userId, grantId } → { grant }
//
// A reply is { status, body }: the HTTP answer the web app's route sends on.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { mcpResourceUrl, webUrl } from "../config.ts";
import { db } from "../db.ts";
import { invalid, optionalBoolean, pgCode, RequestError, text, uuid, type Body } from "../http.ts";
import type { Resolved } from "./tokens.ts";

export const ACCESS_PREFIX = "allsight_oat_";
export const REFRESH_PREFIX = "allsight_ort_";
const ACCESS = /^allsight_oat_[A-Za-z0-9_-]{43}$/;
const REFRESH = /^allsight_ort_[A-Za-z0-9_-]{43}$/;
const CODE = /^allsight_code_[A-Za-z0-9_-]{43}$/;
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_DAYS = 90;
const CODE_TTL_S = 300;
/** A refresh token used again this soon after its exchange is a client's retry, refused but not treated as theft. */
const RETRY_GRACE_S = 60;
const SCOPES = ["read", "write"];

export type OAuthReply = { oauth: { status: number; body: unknown } };

const hash = (value: string) => createHash("sha256").update(value, "utf8").digest();
const random = () => randomBytes(32).toString("base64url");
const reply = (status: number, body: unknown): OAuthReply => ({ oauth: { status, body } });
const oauthError = (status: number, error: string, description: string) => reply(status, { error, error_description: description });

// ---- discovery ----

export function metadata() {
  const issuer = webUrl();
  return {
    authorizationServer: {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      scopes_supported: SCOPES,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${issuer}/docs`,
    },
    protectedResource: {
      resource: mcpResourceUrl(),
      resource_name: "AllSight",
      authorization_servers: [issuer],
      scopes_supported: SCOPES,
      bearer_methods_supported: ["header"],
    },
  };
}

/** The resource parameter names /mcp (or the site, which some clients send). */
function isOurResource(value: string): boolean {
  const trim = (v: string) => v.replace(/\/+$/, "");
  const wanted = trim(mcpResourceUrl());
  return trim(value) === wanted || trim(value) === new URL(wanted).origin;
}

// ---- storage ----

function denied(err: unknown): never {
  if (pgCode(err) === "42501") {
    throw new RequestError(503, "unavailable", "The server's database role can't use OAuth: set DB_SERVER_USER in .env and run npm run roles -w server (README, Database).");
  }
  throw err;
}

async function query<T extends object>(sql: string, params: unknown[]): Promise<T[]> {
  try {
    return (await db().query<T>(sql, params)).rows;
  } catch (err) {
    denied(err);
  }
}

async function transaction<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    denied(err);
  } finally {
    c.release();
  }
}

type ClientRow = { app_id: string; client_name: string; client_uri: string | null; redirect_uris: string[]; secret_hash: Buffer | null };

async function findClient(clientId: string): Promise<ClientRow | undefined> {
  if (!/^allsight_client_[A-Za-z0-9_-]{22}$/.test(clientId)) return undefined;
  const rows = await query<ClientRow>(`select app_id, client_name, client_uri, redirect_uris, secret_hash from access.oauth_clients where app_id = $1`, [clientId]);
  return rows[0];
}

// ---- registration (RFC 7591) ----

const BAD_SCHEMES = new Set(["javascript", "data", "file", "vbscript", "blob", "about", "ftp", "ws", "wss"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A redirect URI an app may register: https, http on loopback (RFC 8252), or an app's own scheme; never a fragment. */
export function redirectAllowed(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || value.includes("#")) return false;
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === "https") return Boolean(url.hostname);
  if (scheme === "http") return LOOPBACK.has(url.hostname);
  return !BAD_SCHEMES.has(scheme);
}

let registrations = { start: 0, count: 0 };
const REGISTRATIONS_PER_HOUR = 300;

export async function register(body: Body): Promise<OAuthReply> {
  const m = body.metadata;
  if (!m || typeof m !== "object" || Array.isArray(m)) return oauthError(400, "invalid_client_metadata", "Send the client's metadata as a JSON object.");
  const meta = m as Record<string, unknown>;

  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10) return oauthError(400, "invalid_redirect_uri", "redirect_uris must list 1 to 10 URIs.");
  for (const u of uris) {
    if (!redirectAllowed(u)) return oauthError(400, "invalid_redirect_uri", `${String(u).slice(0, 200)} can't be a redirect URI: use https, http on localhost, or an app's own scheme, with no fragment.`);
  }
  const method = meta.token_endpoint_auth_method ?? "none";
  if (method !== "none" && method !== "client_secret_post" && method !== "client_secret_basic") {
    return oauthError(400, "invalid_client_metadata", "token_endpoint_auth_method must be none, client_secret_post or client_secret_basic.");
  }
  const grants = meta.grant_types ?? ["authorization_code", "refresh_token"];
  if (!Array.isArray(grants) || grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
    return oauthError(400, "invalid_client_metadata", "grant_types may be authorization_code and refresh_token only.");
  }
  const responses = meta.response_types ?? ["code"];
  if (!Array.isArray(responses) || responses.some((r) => r !== "code")) return oauthError(400, "invalid_client_metadata", "response_types may be code only.");
  const name = typeof meta.client_name === "string" && meta.client_name.trim() ? meta.client_name.trim().slice(0, 200) : "An unnamed app";
  const clientUri = typeof meta.client_uri === "string" && /^https:\/\//.test(meta.client_uri) && meta.client_uri.length <= 2000 ? meta.client_uri : null;

  const now = Date.now();
  if (now - registrations.start > 3_600_000) registrations = { start: now, count: 0 };
  if (++registrations.count > REGISTRATIONS_PER_HOUR) return oauthError(429, "temporarily_unavailable", "Too many app registrations this hour. Try again later.");

  const clientId = `allsight_client_${randomBytes(16).toString("base64url")}`;
  const secret = method === "none" ? null : `allsight_secret_${random()}`;
  await transaction(async (c) => {
    // Registrations nobody approved within 30 days are dropped.
    await c.query(
      `delete from access.oauth_clients c where created_at < now() - interval '30 days'
        and not exists (select from access.oauth_grants g where g.app_id = c.app_id)`,
    );
    await c.query(`insert into access.oauth_clients (app_id, client_name, client_uri, redirect_uris, secret_hash) values ($1, $2, $3, $4, $5)`, [
      clientId,
      name,
      clientUri,
      uris,
      secret ? hash(secret) : null,
    ]);
  });
  return reply(201, {
    client_id: clientId,
    client_id_issued_at: Math.floor(now / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_name: name,
    ...(clientUri ? { client_uri: clientUri } : {}),
    redirect_uris: uris,
    grant_types: grants,
    response_types: ["code"],
    token_endpoint_auth_method: method,
  });
}

// ---- authorization (the consent screen calls these) ----

/**
 * Whether an authorization request names a registered app and one of its
 * redirect URIs: until both hold, the consent screen shows an error and
 * redirects nowhere (RFC 6749 §4.1.2.1).
 */
export async function checkAuthorization(body: Body) {
  const clientId = typeof body.clientId === "string" ? body.clientId : "";
  const client = await findClient(clientId);
  if (!client) throw new RequestError(400, "invalid_client", "This app isn't registered with AllSight. Remove the connector in your assistant and add it again.");
  let redirectUri = typeof body.redirectUri === "string" && body.redirectUri ? body.redirectUri : undefined;
  if (!redirectUri && client.redirect_uris.length === 1) redirectUri = client.redirect_uris[0];
  if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
    throw new RequestError(400, "invalid_redirect_uri", "This app asked to return to an address it didn't register, so AllSight won't send it there.");
  }
  const resource = typeof body.resource === "string" && body.resource ? body.resource : undefined;
  return {
    client: { name: client.client_name, uri: client.client_uri },
    redirectUri,
    redirectHost: new URL(redirectUri).host || redirectUri,
    resourceOk: !resource || isOurResource(resource),
    issuer: webUrl(),
  };
}

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/** The user approved: a single-use code for the app's redirect. */
export async function approve(body: Body) {
  const userId = uuid(body, "userId");
  const { redirectUri } = await checkAuthorization(body);
  const challenge = text(body, "codeChallenge", 128);
  if (!CHALLENGE.test(challenge)) throw invalid("codeChallenge must be an S256 PKCE challenge.");
  const readOnly = optionalBoolean(body, "readOnly") ?? false;
  const code = `allsight_code_${random()}`;
  try {
    await transaction(async (c) => {
      await c.query(`delete from access.oauth_codes where expires_at < now() - interval '1 day'`);
      await c.query(
        `insert into access.oauth_codes (code_hash, app_id, user_id, redirect_uri, code_challenge, read_only, expires_at)
         values ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))`,
        [hash(code), body.clientId, userId, redirectUri, challenge, readOnly, CODE_TTL_S],
      );
    });
  } catch (err) {
    if (pgCode(err) === "23503") throw new RequestError(404, "not_found", "No such user.");
    throw err;
  }
  return { code, iss: webUrl() };
}

// ---- the token endpoint ----

type ClientAuth = { ok: true; client: ClientRow } | { ok: false; reply: OAuthReply };

/** The calling app, from client_secret_basic, client_secret_post or (public apps) client_id alone. */
async function authenticateClient(form: URLSearchParams, authorization: string): Promise<ClientAuth> {
  let id = form.get("client_id") ?? undefined;
  let secret = form.get("client_secret") ?? undefined;
  const basic = /^Basic\s+(\S+)$/i.exec(authorization)?.[1];
  if (basic) {
    const decoded = Buffer.from(basic, "base64").toString("utf8");
    const at = decoded.indexOf(":");
    if (at < 0) return { ok: false, reply: oauthError(401, "invalid_client", "Malformed Basic credentials.") };
    id = decodeURIComponent(decoded.slice(0, at).replace(/\+/g, " "));
    secret = decodeURIComponent(decoded.slice(at + 1).replace(/\+/g, " "));
  }
  const client = id ? await findClient(id) : undefined;
  if (!client) return { ok: false, reply: oauthError(401, "invalid_client", "Unknown client_id. Remove the connector in your assistant and add it again.") };
  if (client.secret_hash) {
    if (!secret || !timingSafeEqual(hash(secret), client.secret_hash)) return { ok: false, reply: oauthError(401, "invalid_client", "Wrong or missing client_secret.") };
  }
  return { ok: true, client };
}

async function issueTokens(c: pg.PoolClient, grantId: string, readOnly: boolean) {
  const access = ACCESS_PREFIX + random();
  const refresh = REFRESH_PREFIX + random();
  await c.query(
    `insert into access.oauth_tokens (token_hash, grant_id, kind, expires_at) values
       ($1, $3, 'access', now() + make_interval(secs => $4)),
       ($2, $3, 'refresh', now() + make_interval(days => $5))`,
    [hash(access), hash(refresh), grantId, ACCESS_TTL_S, REFRESH_TTL_DAYS],
  );
  return reply(200, {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_S,
    refresh_token: refresh,
    scope: readOnly ? "read" : "read write",
  });
}

const verifierOk = (v: string | null): v is string => v !== null && /^[A-Za-z0-9._~-]{43,128}$/.test(v);
const s256 = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url");

export async function token(body: Body): Promise<OAuthReply> {
  const form = new URLSearchParams(typeof body.form === "string" ? body.form : "");
  const auth = await authenticateClient(form, typeof body.authorization === "string" ? body.authorization : "");
  if (!auth.ok) return auth.reply;
  const client = auth.client;
  const resource = form.get("resource");
  if (resource && !isOurResource(resource)) return oauthError(400, "invalid_target", `AllSight issues tokens for ${mcpResourceUrl()} only.`);

  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") {
    const code = form.get("code") ?? "";
    const verifier = form.get("code_verifier");
    if (!CODE.test(code)) return oauthError(400, "invalid_grant", "Unknown authorization code.");
    if (!verifierOk(verifier)) return oauthError(400, "invalid_request", "code_verifier is required (PKCE).");
    return transaction(async (c) => {
      const { rows } = await c.query<{ app_id: string; user_id: string; redirect_uri: string; code_challenge: string; read_only: boolean; expired: boolean; used_at: Date | null; grant_id: string | null }>(
        `select app_id, user_id, redirect_uri, code_challenge, read_only, expires_at <= now() as expired, used_at, grant_id
           from access.oauth_codes where code_hash = $1 for update`,
        [hash(code)],
      );
      const row = rows[0];
      if (!row || row.app_id !== client.app_id) return oauthError(400, "invalid_grant", "Unknown authorization code.");
      if (row.used_at) {
        // A code replayed: whoever holds it may hold the tokens too.
        if (row.grant_id) await c.query(`update access.oauth_grants set revoked_at = coalesce(revoked_at, now()) where grant_id = $1`, [row.grant_id]);
        return oauthError(400, "invalid_grant", "This authorization code was already used.");
      }
      if (row.expired) return oauthError(400, "invalid_grant", "This authorization code expired. Connect again.");
      const redirect = form.get("redirect_uri");
      if (redirect !== null && redirect !== row.redirect_uri) return oauthError(400, "invalid_grant", "redirect_uri doesn't match the authorization request.");
      if (s256(verifier) !== row.code_challenge) return oauthError(400, "invalid_grant", "code_verifier doesn't match the code challenge.");
      const grant = await c.query<{ grant_id: string }>(
        `insert into access.oauth_grants (app_id, user_id, read_only) values ($1, $2, $3) returning grant_id`,
        [client.app_id, row.user_id, row.read_only],
      );
      const grantId = grant.rows[0]!.grant_id;
      await c.query(`update access.oauth_codes set used_at = now(), grant_id = $2 where code_hash = $1`, [hash(code), grantId]);
      await c.query(`delete from access.oauth_tokens where expires_at < now() - interval '1 day'`);
      return issueTokens(c, grantId, row.read_only);
    });
  }

  if (grantType === "refresh_token") {
    const refresh = form.get("refresh_token") ?? "";
    if (!REFRESH.test(refresh)) return oauthError(400, "invalid_grant", "Unknown refresh token.");
    return transaction(async (c) => {
      const { rows } = await c.query<{ grant_id: string; app_id: string; read_only: boolean; revoked: boolean; expired: boolean; reused_after: number | null }>(
        `select g.grant_id, g.app_id, g.read_only, g.revoked_at is not null as revoked, t.expires_at <= now() as expired,
                extract(epoch from now() - t.used_at)::float8 as reused_after
           from access.oauth_tokens t join access.oauth_grants g using (grant_id)
          where t.token_hash = $1 and t.kind = 'refresh' for update of t`,
        [hash(refresh)],
      );
      const row = rows[0];
      if (!row || row.app_id !== client.app_id) return oauthError(400, "invalid_grant", "Unknown refresh token.");
      if (row.revoked) return oauthError(400, "invalid_grant", "Access was revoked in AllSight. Connect again.");
      if (row.reused_after !== null) {
        if (row.reused_after > RETRY_GRACE_S) await c.query(`update access.oauth_grants set revoked_at = now() where grant_id = $1`, [row.grant_id]);
        return oauthError(400, "invalid_grant", "This refresh token was already used.");
      }
      if (row.expired) return oauthError(400, "invalid_grant", "This refresh token expired. Connect again.");
      await c.query(`update access.oauth_tokens set used_at = now() where token_hash = $1`, [hash(refresh)]);
      return issueTokens(c, row.grant_id, row.read_only);
    });
  }

  return oauthError(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token.");
}

/** RFC 7009: revoking a refresh token ends the grant; an access token ends alone. Always 200. */
export async function revoke(body: Body): Promise<OAuthReply> {
  const form = new URLSearchParams(typeof body.form === "string" ? body.form : "");
  const auth = await authenticateClient(form, typeof body.authorization === "string" ? body.authorization : "");
  if (!auth.ok) return auth.reply;
  const value = form.get("token") ?? "";
  if (REFRESH.test(value)) {
    await query(
      `update access.oauth_grants g set revoked_at = coalesce(g.revoked_at, now())
         from access.oauth_tokens t where t.token_hash = $1 and t.grant_id = g.grant_id and g.app_id = $2`,
      [hash(value), auth.client.app_id],
    );
  } else if (ACCESS.test(value)) {
    await query(
      `delete from access.oauth_tokens t using access.oauth_grants g
        where t.token_hash = $1 and t.grant_id = g.grant_id and g.app_id = $2`,
      [hash(value), auth.client.app_id],
    );
  }
  return reply(200, {});
}

// ---- the /mcp endpoint ----

/** The user an OAuth access token acts for. Notes the grant's use, at most once a minute. */
export async function resolveOAuthToken(value: string): Promise<Resolved> {
  if (!ACCESS.test(value)) return { ok: false, reason: "invalid" };
  const rows = await query<{ grant_id: string; user_id: string; read_only: boolean; revoked: boolean; expired: boolean }>(
    `with t as (
       select g.grant_id, g.user_id, g.read_only, g.last_used_at,
              g.revoked_at is not null as revoked, k.expires_at <= now() as expired
         from access.oauth_tokens k join access.oauth_grants g using (grant_id)
        where k.token_hash = $1 and k.kind = 'access'
     ), used as (
       update access.oauth_grants a set last_used_at = now() from t
        where a.grant_id = t.grant_id and not t.revoked and not t.expired
          and (t.last_used_at is null or t.last_used_at < now() - interval '1 minute')
     )
     select grant_id, user_id, read_only, revoked, expired from t`,
    [hash(value)],
  );
  const row = rows[0];
  if (!row) return { ok: false, reason: "invalid" };
  if (row.revoked) return { ok: false, reason: "revoked" };
  if (row.expired) return { ok: false, reason: "expired" };
  return { ok: true, principal: { tokenId: row.grant_id, userId: row.user_id, readOnly: row.read_only } };
}

// ---- connected apps (the account page) ----

type GrantRow = { grant_id: string; client_name: string; client_uri: string | null; read_only: boolean; created_at: Date; last_used_at: Date | null };

const toGrant = (row: GrantRow) => ({
  id: row.grant_id,
  appName: row.client_name,
  appUri: row.client_uri,
  readOnly: row.read_only,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
});

/** The apps the user has connected and not revoked, newest first. */
export async function listGrants(body: Body) {
  const userId = uuid(body, "userId");
  const rows = await query<GrantRow>(
    `select g.grant_id, c.client_name, c.client_uri, g.read_only, g.created_at, g.last_used_at
       from access.oauth_grants g join access.oauth_clients c using (app_id)
      where g.user_id = $1 and g.revoked_at is null
        and exists (select from access.oauth_tokens t where t.grant_id = g.grant_id and t.expires_at > now() and t.used_at is null)
      order by g.created_at desc limit 200`,
    [userId],
  );
  return { grants: rows.map(toGrant) };
}

/** Disconnects an app: its tokens stop working at once. Revoking again changes nothing. */
export async function revokeGrant(body: Body) {
  const userId = uuid(body, "userId");
  const grantId = uuid(body, "grantId");
  const rows = await query<GrantRow>(
    `update access.oauth_grants g set revoked_at = coalesce(g.revoked_at, now())
       from access.oauth_clients c
      where g.user_id = $1 and g.grant_id = $2 and c.app_id = g.app_id
     returning g.grant_id, c.client_name, c.client_uri, g.read_only, g.created_at, g.last_used_at`,
    [userId, grantId],
  );
  if (!rows[0]) throw new RequestError(404, "not_found", "No such connected app.");
  return { grant: toGrant(rows[0]) };
}

/** The /internal endpoints, for app.ts. */
export const oauthRoutes: Array<[string, (body: Body) => Promise<unknown>]> = [
  ["/internal/oauth/metadata", async () => metadata()],
  ["/internal/oauth/register", register],
  ["/internal/oauth/check", checkAuthorization],
  ["/internal/oauth/approve", approve],
  ["/internal/oauth/token", token],
  ["/internal/oauth/revoke", revoke],
  ["/internal/oauth/grants/list", listGrants],
  ["/internal/oauth/grants/revoke", revokeGrant],
];
