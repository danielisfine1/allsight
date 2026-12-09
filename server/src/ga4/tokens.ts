// Access tokens for a Google grant (05 §1.2). The refresh token stays in the
// vault; an access token is minted from it when needed, kept in this
// process's memory only (never in Postgres, job data or a log line) until a
// minute before it expires. invalid_grant (revoked, unused for six months, a
// password change) marks the grant and every connection reading with it
// reauth_required, and nothing retries it: someone has to connect again.

import { inTenant, type Tx } from "../tenant.ts";
import { readGrantSecret, type Secret } from "../vault.ts";
import { GA4_SCOPE, GoogleError, refreshAccessToken } from "./google.ts";

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

const cache = new Map<string, { token: Secret<{ token: string }>; expiresAt: number }>();

/** Keeps an access token Google just gave (the OAuth callback's), so the next call needn't mint one. */
export function rememberAccessToken(grantId: string, token: Secret<{ token: string }>, expiresAt: Date) {
  cache.set(grantId, { token, expiresAt: expiresAt.getTime() });
}

/** Forgets a cached access token (Google refused it). */
export function forgetAccessToken(grantId: string) {
  cache.delete(grantId);
}

/** Marks a grant and the connections it serves as needing someone to connect again. */
export async function markGrantBroken(tx: Tx, clientId: string, grantId: string, status: "reauth_required" | "insufficient_scope", note: string): Promise<void> {
  await tx.query("update core.google_grants set status = $3, status_note = $4, updated_at = now() where client_id = $1 and grant_id = $2 and revoked_at is null", [
    clientId,
    grantId,
    status,
    note,
  ]);
  await tx.query(
    `update core.connections c set status = $3, status_note = $4, updated_at = now()
       from core.ga4_connections g
      where g.client_id = c.client_id and g.connection_id = c.connection_id
        and c.client_id = $1 and g.grant_id = $2 and c.disconnected_at is null`,
    [clientId, grantId, status, note],
  );
}

/** A live access token for the grant: from memory, or minted from its refresh token (outside any transaction). */
export async function accessToken(clientId: string, grantId: string, now = new Date()): Promise<string> {
  const cached = cache.get(grantId);
  if (cached && cached.expiresAt > now.getTime() + 60_000) return cached.token.reveal().token;

  const grant = await inTenant(scopeOf(clientId), async (tx) => {
    const { rows } = await tx.query<{ status: string; email: string | null }>(
      "select status, email from core.google_grants where client_id = $1 and grant_id = $2 and revoked_at is null",
      [clientId, grantId],
    );
    if (!rows[0]) return null;
    return { ...rows[0], secret: await readGrantSecret(tx, clientId, grantId) };
  });
  if (!grant || !grant.secret) throw new GoogleError("invalid_grant", null, "The Google account's access was removed: connect Google Analytics again.");
  if (grant.status === "reauth_required") throw new GoogleError("invalid_grant", null, "Google no longer accepts AllSight's access for this account: connect Google Analytics again.");

  let minted: Awaited<ReturnType<typeof refreshAccessToken>>;
  try {
    minted = await refreshAccessToken(grant.secret.reveal().refreshToken, now);
  } catch (err) {
    if (err instanceof GoogleError && err.kind === "invalid_grant") {
      const who = grant.email ? ` (${grant.email})` : "";
      await inTenant(scopeOf(clientId), (tx) =>
        markGrantBroken(tx, clientId, grantId, "reauth_required", `Google no longer accepts AllSight's access to this Google account${who}: it was revoked, unused for six months, or its password changed. Connect again.`),
      );
    }
    throw err;
  }
  // Granular consent: the scope may have been unticked, or later removed.
  if (minted.scopes.length && !minted.scopes.includes(GA4_SCOPE)) {
    await inTenant(scopeOf(clientId), (tx) =>
      markGrantBroken(tx, clientId, grantId, "insufficient_scope", "The Google account didn't give AllSight read access to Google Analytics. Connect again and tick \"See your Google Analytics data\"."),
    );
    throw new GoogleError("permission", null, "The Google account didn't grant analytics.readonly.");
  }
  await inTenant(scopeOf(clientId), (tx) =>
    tx.query(
      `update core.google_grants set refreshed_at = $3, updated_at = now(),
              scopes = case when cardinality($4::text[]) > 0 then $4::text[] else scopes end
        where client_id = $1 and grant_id = $2`,
      [clientId, grantId, now, minted.scopes],
    ),
  );
  cache.set(grantId, { token: minted.accessToken, expiresAt: minted.expiresAt.getTime() });
  return minted.accessToken.reveal().token;
}
