// Personal access tokens (D24): what an AI assistant sends to /mcp as its
// bearer token. A user makes one (the token is shown once, then only its last
// four characters), lists theirs and revokes them through the /internal
// endpoints below; the MCP endpoint resolves a token to its user on every
// request. Only the SHA-256 is stored, in access.tokens, which only the
// server's role can read (migrations/*_access_tokens.sql).
//
//   POST /internal/access-tokens/create  { userId, name, readOnly?, expiresInDays? } → { token, accessToken }
//   POST /internal/access-tokens/list    { userId } → { accessTokens }
//   POST /internal/access-tokens/revoke  { userId, tokenId } → { accessToken }
//
// A token is "allsight_pat_" and 43 base64url characters (32 random bytes):
// the prefix lets people and secret scanners recognise one. A user has at
// most 25 live tokens. A read-only token can't log decisions, whatever its
// user's role. Tokens aren't tenant data: what a token can see is decided per
// call by tenant.ts, from its user's access at that moment.

import { createHash, randomBytes } from "node:crypto";
import { db } from "../db.ts";
import { invalid, optionalBoolean, pgCode, RequestError, text, uuid, type Body } from "../http.ts";
import { ACCESS_PREFIX, resolveOAuthToken } from "./oauth.ts";

export const TOKEN_PREFIX = "allsight_pat_";
const TOKEN = /^allsight_pat_[A-Za-z0-9_-]{43}$/;
const MAX_LIVE = 25;

/** Who a token acts for. tokenId is an OAuth token's grant id. */
export type Principal = { tokenId: string; userId: string; readOnly: boolean };

export type Resolved = { ok: true; principal: Principal } | { ok: false; reason: "invalid" | "revoked" | "expired" };

type TokenRow = {
  token_id: string;
  name: string;
  last4: string;
  read_only: boolean;
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
  revoked_at: Date | null;
};

const COLUMNS = "token_id, name, last4, read_only, created_at, expires_at, last_used_at, revoked_at";

function toToken(row: TokenRow, now = new Date()) {
  return {
    id: row.token_id,
    name: row.name,
    last4: row.last4,
    readOnly: row.read_only,
    status: row.revoked_at ? "revoked" : row.expires_at && row.expires_at <= now ? "expired" : "active",
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

const hash = (token: string) => createHash("sha256").update(token, "utf8").digest();

/** Runs a query on access.tokens, saying what to do when the server's role can't (README, Database). */
async function query<T extends object>(sql: string, params: unknown[]): Promise<T[]> {
  try {
    return (await db().query<T>(sql, params)).rows;
  } catch (err) {
    if (pgCode(err) === "42501") {
      throw new RequestError(503, "unavailable", "The server's database role can't use access tokens: set DB_SERVER_USER in .env and run npm run roles -w server (README, Database).");
    }
    throw err;
  }
}

/** Makes a token for the user. The token is in this answer only. */
export async function createToken(body: Body) {
  const userId = uuid(body, "userId");
  const name = text(body, "name", 100);
  const readOnly = optionalBoolean(body, "readOnly") ?? false;
  const days = body.expiresInDays;
  if (days != null && (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 366)) {
    throw invalid("expiresInDays must be a whole number of days from 1 to 366, or left out for a token that doesn't expire.");
  }
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  let rows: TokenRow[];
  try {
    // The cap is checked in the same statement; two creates racing past it is harmless.
    rows = await query<TokenRow>(
      `insert into access.tokens (user_id, name, token_hash, last4, read_only, expires_at)
       select $1, $2, $3, $4, $5, now() + make_interval(days => $6::int)
        where (select count(*) from access.tokens
                where user_id = $1 and revoked_at is null and (expires_at is null or expires_at > now())) < $7
       returning ${COLUMNS}`,
      [userId, name, hash(token), token.slice(-4), readOnly, days ?? null, MAX_LIVE],
    );
  } catch (err) {
    if (pgCode(err) === "23503") throw new RequestError(404, "not_found", "No such user.");
    throw err;
  }
  if (!rows[0]) throw new RequestError(409, "limit_reached", `A user can have ${MAX_LIVE} live access tokens; revoke one first.`);
  return { token, accessToken: toToken(rows[0]) };
}

/** The user's tokens, newest first, revoked and expired ones included. Never the token itself. */
export async function listTokens(body: Body) {
  const userId = uuid(body, "userId");
  const rows = await query<TokenRow>(`select ${COLUMNS} from access.tokens where user_id = $1 order by created_at desc limit 200`, [userId]);
  return { accessTokens: rows.map((row) => toToken(row)) };
}

/** Revokes one of the user's tokens. Revoking it again changes nothing. */
export async function revokeToken(body: Body) {
  const userId = uuid(body, "userId");
  const tokenId = uuid(body, "tokenId");
  const rows = await query<TokenRow>(
    `update access.tokens set revoked_at = coalesce(revoked_at, now())
      where user_id = $1 and token_id = $2
     returning ${COLUMNS}`,
    [userId, tokenId],
  );
  if (!rows[0]) throw new RequestError(404, "not_found", "No such access token.");
  return { accessToken: toToken(rows[0]) };
}

/** The user a bearer token acts for, or why it can't be used. Notes the use, at most once a minute. */
export async function resolveToken(token: string): Promise<Resolved> {
  // An OAuth app's access token (oauth.ts) resolves the same way, to its grant and user.
  if (token.startsWith(ACCESS_PREFIX)) return resolveOAuthToken(token);
  if (!TOKEN.test(token)) return { ok: false, reason: "invalid" };
  const rows = await query<{ token_id: string; user_id: string; read_only: boolean; revoked: boolean; expired: boolean }>(
    `with t as (
       select token_id, user_id, read_only, last_used_at,
              revoked_at is not null as revoked, coalesce(expires_at <= now(), false) as expired
         from access.tokens where token_hash = $1
     ), used as (
       update access.tokens a set last_used_at = now() from t
        where a.token_id = t.token_id and not t.revoked and not t.expired
          and (t.last_used_at is null or t.last_used_at < now() - interval '1 minute')
     )
     select token_id, user_id, read_only, revoked, expired from t`,
    [hash(token)],
  );
  const row = rows[0];
  if (!row) return { ok: false, reason: "invalid" };
  if (row.revoked) return { ok: false, reason: "revoked" };
  if (row.expired) return { ok: false, reason: "expired" };
  return { ok: true, principal: { tokenId: row.token_id, userId: row.user_id, readOnly: row.read_only } };
}

/** The /internal endpoints, for app.ts. */
export const tokenRoutes: Array<[string, (body: Body) => Promise<unknown>]> = [
  ["/internal/access-tokens/create", createToken],
  ["/internal/access-tokens/list", listTokens],
  ["/internal/access-tokens/revoke", revokeToken],
];
