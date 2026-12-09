// GA4 connections by Google OAuth (D5; 03 §3.3, 05 §1.2). The web app never
// sees a token: it sends the browser to the URL this module makes, and hands
// back the code Google returns; the server exchanges it, keeps the refresh
// token encrypted, and reads GA4 with it.
//
//   oauth/start     (owners and admins) a state bound to the user and site,
//                   its PKCE verifier kept encrypted for 10 minutes, and the
//                   consent URL (select_account: an agency picks the right
//                   Google account)
//   oauth/callback  the state taken once; the code exchanged; the scopes
//                   Google says were granted checked (granular consent); the
//                   Google account (the ID token's sub) found or added as the
//                   client's grant. One refresh token per Google account and
//                   client (Google revokes the oldest beyond 100 per
//                   account): a grant that exists keeps its token when Google
//                   sends none; with neither, one more round trip with
//                   prompt=consent mints one
//   properties      the GA4 properties a grant's account can read (Admin API)
//   connect         a property for the site: checked through the Admin and
//                   Data APIs, then a connection (status backfilling) and its
//                   history import queued in the same transaction. The same
//                   property again just refreshes the grant it reads with;
//                   another property replaces the old connection, whose
//                   history stays
//   disconnect      stop reading: history stays. A grant no live connection
//                   uses any more is deleted from the vault, and revoked at
//                   Google unless another client holds the same Google
//                   account (revoking ends that account's whole consent)
//   sync-now        the recent window again, now
//   setup           what the GA4 page shows: the connection, the property,
//                   the client's Google accounts, the quota left
//
// Provider calls happen outside database transactions.

import { createHash, randomBytes } from "node:crypto";
import { googleOAuth } from "../config.ts";
import { RequestError, text, uuid, type Body, type Route } from "../http.ts";
import { enqueue } from "../jobs/boss.ts";
import { log } from "../log.ts";
import { EDIT, MANAGE, READ, withTenant, type Tx } from "../tenant.ts";
import { deleteGrantSecret, readGrantSecret, storeGrantSecret, storeOAuthState, takeOAuthState } from "../vault.ts";
import { siteInfo } from "../api/sources.ts";
import type { Ga4Account, Ga4CallbackResult, Ga4PropertyList, Ga4Setup } from "../api/contract.ts";
import { connectionsFor } from "../api/connections.ts";
import { sourceStatuses } from "../api/sources.ts";
import { authorizationUrl, exchangeCode, GA4_SCOPE, getProperty, GoogleError, listProperties, oauthClient, pkce, revokeToken, runReport } from "../ga4/google.ts";
import { queueRecentWindow, recentWindow } from "../ga4/sync.ts";
import { accessToken, forgetAccessToken, rememberAccessToken } from "../ga4/tokens.ts";

const STATE_TTL_MS = 10 * 60_000;

/** A Google failure as the error the caller sees. */
export function googleRequestError(err: unknown): unknown {
  if (!(err instanceof GoogleError)) return err;
  switch (err.kind) {
    case "not_configured":
      return new RequestError(503, "not_configured", err.message);
    case "invalid_grant":
      return new RequestError(409, "reauth_required", `${err.message} Connect Google Analytics again.`);
    case "auth":
    case "permission":
      return new RequestError(403, "insufficient_scope", err.message);
    case "not_found":
      return new RequestError(404, "not_found", "Google says that property doesn't exist, or this account can't see it.");
    case "quota":
      return new RequestError(429, "rate_limited", `${err.message} Try again in a few minutes.`);
    case "network":
    case "unavailable":
      return new RequestError(502, "provider_unavailable", `Google didn't answer properly; try again. ${err.message}`);
    default:
      return new RequestError(400, "provider_error", err.message);
  }
}

async function google<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw googleRequestError(err);
  }
}

const stateHash = (state: string) => createHash("sha256").update(state).digest();

async function newRoundTrip(tx: Tx, input: { clientId: string; siteId: string; userId: string }, prompt: "select_account" | "consent", loginHint?: string): Promise<string> {
  const state = `${input.siteId}.${randomBytes(24).toString("base64url")}`;
  const { verifier, challenge } = pkce();
  await storeOAuthState(tx, { ...input, stateHash: stateHash(state), verifier, expiresAt: new Date(Date.now() + STATE_TTL_MS) });
  return authorizationUrl({ state, challenge, prompt, ...(loginHint ? { loginHint } : {}) });
}

/** POST /internal/ga4/oauth/start { userId, siteId } → { url }: where to send the browser. */
async function oauthStart(body: Body): Promise<{ url: string }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  // Who may connect comes first; then whether this server can.
  return withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    await google(async () => oauthClient());
    return { url: await newRoundTrip(tx, { clientId: clientId!, siteId, userId }, "select_account") };
  });
}

const DENIED: Record<string, string> = {
  access_denied: "Google sign-in was cancelled, so nothing was connected.",
};

/**
 * POST /internal/ga4/oauth/callback { userId, state, code?, error? } →
 * Ga4CallbackResult: the grant to pick a property with, a second consent URL
 * when Google sent no refresh token and none is stored, or why it failed.
 */
async function oauthCallback(body: Body): Promise<Ga4CallbackResult> {
  const userId = uuid(body, "userId");
  const state = text(body, "state", 200);
  const siteId = state.split(".")[0] ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) throw new RequestError(400, "invalid_state", "This sign-in link isn't one AllSight made: start again from the site's GA4 page.");
  const code = typeof body.code === "string" && body.code ? body.code.slice(0, 2000) : null;
  const denied = typeof body.error === "string" ? body.error.slice(0, 100) : null;

  const taken = await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => ({
    clientId: clientId!,
    verifier: await takeOAuthState(tx, { clientId: clientId!, siteId, userId, stateHash: stateHash(state) }),
  }));
  if (!taken.verifier) throw new RequestError(400, "invalid_state", "This sign-in link expired or was already used: start again from the site's GA4 page.");
  const result = (error: string): Ga4CallbackResult => ({ siteId, grantId: null, retryUrl: null, error });
  if (denied || !code) return result(DENIED[denied ?? ""] ?? `Google didn't finish the sign-in (${denied ?? "no code"}).`);

  let tokens;
  try {
    tokens = await exchangeCode(code, taken.verifier);
  } catch (err) {
    if (err instanceof GoogleError && (err.kind === "bad_request" || err.kind === "invalid_grant")) return result(`Google refused the sign-in: ${err.message} Start again.`);
    throw googleRequestError(err);
  }
  if (!tokens.scopes.includes(GA4_SCOPE)) {
    return result('Google Analytics access wasn\'t granted. Connect again and tick "See and download your Google Analytics data" on Google\'s consent screen.');
  }
  if (!tokens.account) return result("Google didn't say which account signed in. Connect again.");
  const account = tokens.account;

  return withTenant(userId, { siteId, roles: MANAGE }, async (tx) => {
    const { rows } = await tx.query<{ grant_id: string }>(
      "select grant_id from core.google_grants where client_id = $1 and google_sub = $2 and revoked_at is null",
      [taken.clientId, account.sub],
    );
    let grantId = rows[0]?.grant_id ?? null;
    const stored = grantId ? await readGrantSecret(tx, taken.clientId, grantId) : undefined;
    if (!tokens.refreshToken && !stored) {
      // Google sends a refresh token only on first consent: ask once more, for this account, with the consent screen.
      return { siteId, grantId: null, retryUrl: await newRoundTrip(tx, { clientId: taken.clientId, siteId, userId }, "consent", account.email ?? undefined), error: null };
    }
    if (!grantId) {
      const inserted = await tx.query<{ grant_id: string }>(
        `insert into core.google_grants (client_id, google_sub, email, scopes, status, created_by)
         values ($1, $2, $3, $4, 'healthy', $5) returning grant_id`,
        [taken.clientId, account.sub, account.email, tokens.scopes, userId],
      );
      grantId = inserted.rows[0]!.grant_id;
    } else {
      await tx.query(
        `update core.google_grants set email = coalesce($3, email), scopes = $4, status = 'healthy', status_note = null, updated_at = now()
          where client_id = $1 and grant_id = $2`,
        [taken.clientId, grantId, account.email, tokens.scopes],
      );
    }
    if (tokens.refreshToken) await storeGrantSecret(tx, taken.clientId, grantId, tokens.refreshToken.reveal().token);
    // Connections that stopped because this account's access broke start again.
    const { rows: revived } = await tx.query<{ connection_id: string }>(
      `update core.connections c set status = 'healthy', status_note = null, updated_at = now()
         from core.ga4_connections g
        where g.client_id = c.client_id and g.connection_id = c.connection_id and c.client_id = $1 and g.grant_id = $2
          and c.disconnected_at is null and c.status in ('reauth_required', 'insufficient_scope', 'token_expired')
        returning c.connection_id`,
      [taken.clientId, grantId],
    );
    for (const r of revived) await queueRecent(tx, taken.clientId, r.connection_id);
    forgetAccessToken(grantId);
    rememberAccessToken(grantId, tokens.accessToken, tokens.expiresAt);
    return { siteId, grantId, retryUrl: null, error: null };
  });
}

async function queueRecent(tx: Tx, clientId: string, connectionId: string): Promise<boolean> {
  const { rows } = await tx.query<{ time_zone: string }>("select time_zone from core.ga4_connections where client_id = $1 and connection_id = $2", [clientId, connectionId]);
  return rows[0] ? (await queueRecentWindow(tx, clientId, connectionId, rows[0].time_zone)) !== null : false;
}

type GrantRow = { grant_id: string; email: string | null; status: string; created_at: Date; added_by: string | null; google_sub: string };

async function grantsOf(tx: Tx, clientId: string): Promise<GrantRow[]> {
  const { rows } = await tx.query<GrantRow>(
    `select g.grant_id, g.email, g.status, g.created_at, coalesce(u.name, u.email) as added_by, g.google_sub
       from core.google_grants g left join auth."user" u on u.id = g.created_by
      where g.client_id = $1 and g.revoked_at is null order by g.created_at`,
    [clientId],
  );
  return rows;
}

const toAccount = (g: GrantRow): Ga4Account => ({
  grantId: g.grant_id,
  email: g.email,
  status: g.status === "healthy" ? "healthy" : g.status === "insufficient_scope" ? "insufficient_scope" : "reauth_required",
  addedBy: g.added_by ?? "a former member",
  addedAt: g.created_at.toISOString(),
});

async function liveGrant(tx: Tx, clientId: string, grantId: string): Promise<GrantRow> {
  const grant = (await grantsOf(tx, clientId)).find((g) => g.grant_id === grantId);
  if (!grant) throw new RequestError(404, "not_found", "No such Google account on this client: connect Google Analytics again.");
  if (grant.status !== "healthy") throw new RequestError(409, "reauth_required", "Google no longer accepts AllSight's access for this account: connect Google Analytics again.");
  return grant;
}

/** A property whose name looks like the site's (its host's first label), to suggest first. */
function looksLike(name: string, host: string): boolean {
  const label = host.replace(/^www\./, "").split(".")[0] ?? "";
  return label.length >= 3 && name.toLowerCase().replace(/[^a-z0-9]/g, "").includes(label.replace(/[^a-z0-9]/g, ""));
}

/** POST /internal/ga4/properties { userId, siteId, grantId } → Ga4PropertyList */
async function properties(body: Body): Promise<Ga4PropertyList> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const grantId = uuid(body, "grantId");
  const { clientId, grant, host } = await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => ({
    clientId: clientId!,
    grant: await liveGrant(tx, clientId!, grantId),
    host: (await siteInfo(tx, clientId!, siteId)).primaryHost,
  }));
  const list = await google(async () => listProperties(await accessToken(clientId, grantId)));
  const options = list
    .map((p) => ({ propertyId: p.propertyId, name: p.name, accountName: p.accountName, suggested: looksLike(p.name, host) }))
    .sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.accountName.localeCompare(b.accountName) || a.name.localeCompare(b.name));
  return { account: toAccount(grant), properties: options };
}

/** POST /internal/ga4/connect { userId, siteId, grantId, propertyId } → { connectionId, replaced } */
async function connect(body: Body): Promise<{ connectionId: string; replaced: boolean }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const grantId = uuid(body, "grantId");
  const propertyId = text(body, "propertyId", 40);
  if (!/^properties\/[0-9]{1,20}$/.test(propertyId)) throw new RequestError(400, "invalid_input", "propertyId is properties/<number>.");
  const { clientId } = await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    await liveGrant(tx, clientId!, grantId);
    return { clientId: clientId! };
  });

  // The property's settings (Admin API), then one tiny report (Data API): both APIs answer for this account.
  const { details, accountName } = await google(async () => {
    const token = await accessToken(clientId, grantId);
    const details = await getProperty(token, propertyId);
    const yesterday = recentWindow(details.timeZone, new Date()).today;
    await runReport(token, propertyId, { dateRanges: [{ startDate: yesterday, endDate: yesterday }], metrics: [{ name: "sessions" }], limit: 1 });
    const summary = (await listProperties(token)).find((p) => p.propertyId === propertyId);
    return { details, accountName: summary?.accountName ?? null };
  });

  return withTenant(userId, { siteId, roles: MANAGE }, async (tx) => {
    const { rows: live } = await tx.query<{ connection_id: string; external_id: string }>(
      "select connection_id, external_id from core.connections where client_id = $1 and site_id = $2 and source = 'ga4' and disconnected_at is null",
      [clientId, siteId],
    );
    const same = live.find((c) => c.external_id === propertyId);
    for (const other of live.filter((c) => c !== same)) {
      await tx.query("update core.connections set disconnected_at = now(), updated_at = now() where client_id = $1 and connection_id = $2", [clientId, other.connection_id]);
    }
    if (same) {
      await tx.query(
        "update core.connections set status = case when status = 'backfilling' then status else 'healthy' end, status_note = null, checked_at = now(), updated_at = now() where client_id = $1 and connection_id = $2",
        [clientId, same.connection_id],
      );
      await tx.query(
        `update core.ga4_connections set grant_id = $3, property_name = $4, account_name = coalesce($5, account_name), time_zone = $6, currency = $7, service_level = $8
          where client_id = $1 and connection_id = $2`,
        [clientId, same.connection_id, grantId, details.name, accountName, details.timeZone, details.currency, details.serviceLevel],
      );
      await queueRecent(tx, clientId, same.connection_id);
      return { connectionId: same.connection_id, replaced: true };
    }
    const { rows } = await tx.query<{ connection_id: string }>(
      `insert into core.connections (client_id, site_id, source, status, credential_kind, external_id, external_name, account_name, connected_by, checked_at)
       values ($1, $2, 'ga4', 'backfilling', 'google_oauth', $3, $4, $5, $6, now()) returning connection_id`,
      [clientId, siteId, propertyId, details.name, accountName, userId],
    );
    const connectionId = rows[0]!.connection_id;
    await tx.query(
      `insert into core.ga4_connections (client_id, connection_id, grant_id, property_id, property_name, account_name, time_zone, currency, service_level, property_created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [clientId, connectionId, grantId, propertyId, details.name, accountName, details.timeZone, details.currency, details.serviceLevel, details.createdAt],
    );
    await enqueue(tx, "ga4.backfill", { clientId, connectionId });
    return { connectionId, replaced: false };
  });
}

/** POST /internal/ga4/disconnect { userId, siteId } → { disconnected } (history kept) */
async function disconnect(body: Body): Promise<{ disconnected: boolean }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const revoke = await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ connection_id: string; grant_id: string }>(
      `update core.connections c set disconnected_at = now(), updated_at = now()
         from core.ga4_connections g
        where g.client_id = c.client_id and g.connection_id = c.connection_id and c.client_id = $1 and c.site_id = $2
          and c.source = 'ga4' and c.disconnected_at is null
        returning c.connection_id, g.grant_id`,
      [clientId, siteId],
    );
    if (!rows.length) return { disconnected: false, token: null as string | null };
    const tokens: string[] = [];
    for (const grantId of new Set(rows.map((r) => r.grant_id))) {
      const { rows: using } = await tx.query(
        `select 1 from core.ga4_connections g join core.connections c on c.client_id = g.client_id and c.connection_id = g.connection_id
          where g.client_id = $1 and g.grant_id = $2 and c.disconnected_at is null limit 1`,
        [clientId, grantId],
      );
      if (using.length) continue;
      // Nothing reads with this account any more: delete its token.
      const secret = await readGrantSecret(tx, clientId!, grantId);
      const { rows: grant } = await tx.query<{ google_sub: string }>(
        "update core.google_grants set status = 'revoked', revoked_at = now(), updated_at = now() where client_id = $1 and grant_id = $2 returning google_sub",
        [clientId, grantId],
      );
      await deleteGrantSecret(tx, clientId!, grantId);
      forgetAccessToken(grantId);
      const { rows: shared } = await tx.query<{ shared: boolean }>("select core.google_account_shared($1, $2) as shared", [grant[0]!.google_sub, grantId]);
      if (secret && !shared[0]!.shared) tokens.push(secret.reveal().refreshToken);
    }
    return { disconnected: true, token: tokens[0] ?? null };
  });
  if (revoke.token) {
    // After the commit: the token is already gone from the vault; Google's revoke is best effort.
    await revokeToken(revoke.token).catch((err) => log.warn(`ga4 disconnect: Google's revoke failed (the token is deleted here anyway): ${err instanceof Error ? err.message : err}`));
  }
  return { disconnected: revoke.disconnected };
}

/** POST /internal/ga4/sync-now { userId, siteId } → { queued } */
async function syncNow(body: Body): Promise<{ queued: boolean }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ connection_id: string; status: string }>(
      "select connection_id, status from core.connections where client_id = $1 and site_id = $2 and source = 'ga4' and disconnected_at is null",
      [clientId, siteId],
    );
    const c = rows[0];
    if (!c) throw new RequestError(404, "not_found", "Google Analytics isn't connected to this site.");
    if (["reauth_required", "insufficient_scope", "token_expired"].includes(c.status)) {
      throw new RequestError(409, "reauth_required", "AllSight can't read this property until Google Analytics is connected again.");
    }
    return { queued: await queueRecent(tx, clientId!, c.connection_id) };
  });
}

/** POST /internal/ga4/setup { userId, siteId, base } → Ga4Setup */
async function setup(body: Body): Promise<Ga4Setup> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const base = typeof body.base === "string" && body.base.startsWith("/") ? body.base.slice(0, 300) : "";
  return withTenant(
    userId,
    { siteId, roles: READ },
    async (tx, { clientId, access }) => {
      const role = access.clients.get(clientId!)!.role;
      const site = await siteInfo(tx, clientId!, siteId);
      const statuses = await sourceStatuses(tx, site);
      const masked = role === "client_viewer";
      const card = (await connectionsFor(tx, site, statuses, masked, base)).find((c) => c.provider === "ga4")!;
      const { rows } = await tx.query<{
        property_id: string;
        property_name: string;
        account_name: string | null;
        time_zone: string;
        currency: string | null;
        service_level: "standard" | "360" | null;
        ai_channel_seen: boolean | null;
        quota_hour_remaining: number | null;
        quota_day_remaining: number | null;
        quota_checked_at: Date | null;
        grant_id: string;
      }>(
        `select g.property_id, g.property_name, g.account_name, g.time_zone, g.currency, g.service_level, g.ai_channel_seen,
                g.quota_hour_remaining, g.quota_day_remaining, g.quota_checked_at, g.grant_id
           from core.connections c join core.ga4_connections g on g.client_id = c.client_id and g.connection_id = c.connection_id
          where c.client_id = $1 and c.site_id = $2 and c.source = 'ga4' and c.disconnected_at is null
          order by c.created_at desc limit 1`,
        [clientId, siteId],
      );
      const p = rows[0];
      const grants = await grantsOf(tx, clientId!);
      const client = googleOAuth();
      return {
        configured: Boolean(client.clientId && client.clientSecret),
        canManage: MANAGE.includes(role),
        canSync: EDIT.includes(role),
        connection: card,
        property: p
          ? { id: p.property_id, name: p.property_name, accountName: p.account_name, timeZone: p.time_zone, currency: p.currency, serviceLevel: p.service_level, aiChannelSeen: p.ai_channel_seen }
          : null,
        account: p && !masked ? (grants.find((g) => g.grant_id === p.grant_id) ? toAccount(grants.find((g) => g.grant_id === p.grant_id)!) : null) : null,
        quota:
          p?.quota_checked_at && !masked
            ? { hourRemaining: p.quota_hour_remaining, dayRemaining: p.quota_day_remaining, checkedAt: p.quota_checked_at.toISOString() }
            : null,
        accounts: masked ? [] : grants.map(toAccount),
        siteTimezone: site.timezone,
      };
    },
    { snapshot: true },
  );
}

export const ga4Routes: Route[] = [
  ["/internal/ga4/oauth/start", oauthStart],
  ["/internal/ga4/oauth/callback", oauthCallback],
  ["/internal/ga4/properties", properties],
  ["/internal/ga4/connect", connect],
  ["/internal/ga4/disconnect", disconnect],
  ["/internal/ga4/sync-now", syncNow],
  ["/internal/ga4/setup", setup],
];
