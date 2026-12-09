// Cloudflare connections by pasted API token (D19: the S1 fallback, and the
// skeleton's path; OAuth adds the same calls later). 03 §3.1 step 1:
//
//   create       verify the token, list its zones, store it encrypted:
//                status connecting, no zone yet
//   attach zone  check the token reads that zone's analytics and the zone
//                serves the site, then start the 31-day backfill (enqueued in
//                the same transaction)
//   check        verify the token again now: the connection's health
//
// The setup screens (api/setup.ts) take the shorter path the UI shows:
//
//   inspect      what a pasted token can do and which zones it sees, stored
//                nowhere: the connect form's "Verify"
//   connect      token + zone in one step: a new connection with its
//                backfill, or, for the zone already connected, the token
//                replaced in place (no new backfill). Any other live
//                Cloudflare connection of the site (a zone picked before, a
//                token never given a zone) is disconnected, its secret deleted.
//
// The token is decrypted only in the server, used for the call, and never
// returned, logged or put in job data; the UI sees its last four characters.
// Provider calls happen outside database transactions (DDIA L4537).

import { CloudflareError } from "../cloudflare/client.ts";
import { adaptiveLimits, inspectToken, tokenKind, type TokenInspection, type Zone } from "../cloudflare/token.ts";
import { enqueue } from "../jobs/boss.ts";
import { RequestError } from "../http.ts";
import { cloudflareClient } from "../providers.ts";
import { MANAGE, READ, withTenant, type Tx } from "../tenant.ts";
import { deleteSecret, readSecret, storeSecret, type SecretContext } from "../vault.ts";

export type CloudflareSecret = { token: string };

type ConnectionRow = {
  connection_id: string;
  client_id: string;
  site_id: string;
  source: string;
  status: string;
  status_note: string | null;
  external_id: string | null;
  external_name: string | null;
  account_name: string | null;
  plan: string | null;
  token_kind: string | null;
  token_last4: string | null;
  token_expires_at: Date | null;
  zone_read: boolean | null;
  analytics_read: boolean | null;
  history_seconds: number | null;
  created_at: Date;
  checked_at: Date | null;
  last_sync_at: Date | null;
  disconnected_at: Date | null;
  run_status: string | null;
  windows_total: number | null;
  windows_done: number | null;
  windows_failed: number | null;
};

const COLUMNS = `c.connection_id, c.client_id, c.site_id, c.source, c.status, c.status_note, c.external_id, c.external_name,
  c.account_name, c.plan, c.token_kind, c.token_last4, c.token_expires_at, c.zone_read, c.analytics_read, c.history_seconds,
  c.created_at, c.checked_at, c.last_sync_at, c.disconnected_at,
  r.status as run_status, r.windows_total, r.windows_done, r.windows_failed`;

// The connection with its latest backfill.
const FROM = `core.connections c
  left join lateral (
    select status, windows_total, windows_done, windows_failed from ops.sync_runs s
     where s.client_id = c.client_id and s.connection_id = c.connection_id and s.kind = 'backfill'
     order by s.started_at desc limit 1
  ) r on true`;

/** What the UI sees of a connection. Never the token. */
export function toConnection(row: ConnectionRow) {
  return {
    id: row.connection_id,
    siteId: row.site_id,
    source: row.source,
    status: row.status,
    statusNote: row.status_note,
    zone: row.source === "cloudflare" && row.external_id ? { id: row.external_id, name: row.external_name! } : null,
    accountName: row.account_name,
    plan: row.plan,
    tokenKind: row.token_kind,
    tokenLast4: row.token_last4,
    tokenExpiresAt: row.token_expires_at,
    permissions: { zoneRead: row.zone_read, analyticsRead: row.analytics_read },
    historyDays: row.history_seconds === null ? null : Math.floor(row.history_seconds / 86_400),
    backfill:
      row.windows_total === null
        ? null
        : {
            status: row.run_status!,
            windowsTotal: row.windows_total,
            windowsDone: row.windows_done!,
            windowsFailed: row.windows_failed!,
            percent: row.windows_total ? Math.round((100 * (row.windows_done! + row.windows_failed!)) / row.windows_total) : 100,
          },
    createdAt: row.created_at,
    checkedAt: row.checked_at,
    lastSyncAt: row.last_sync_at,
    disconnectedAt: row.disconnected_at,
  };
}

export type Connection = ReturnType<typeof toConnection>;

export async function readConnection(tx: Tx, clientId: string, connectionId: string): Promise<ConnectionRow | undefined> {
  const { rows } = await tx.query<ConnectionRow>(`select ${COLUMNS} from ${FROM} where c.client_id = $1 and c.connection_id = $2`, [
    clientId,
    connectionId,
  ]);
  return rows[0];
}

/** A Cloudflare failure as the error the caller sees. */
export function providerError(err: unknown): unknown {
  if (!(err instanceof CloudflareError)) return err;
  const said = err.message;
  switch (err.kind) {
    case "auth":
      return new RequestError(400, "token_rejected", `Cloudflare rejected this token: ${said}`);
    case "permission":
      return new RequestError(400, "insufficient_scope", `The token can't do this (it needs Zone Read and Analytics Read): ${said}`);
    case "rate_limited":
      return new RequestError(429, "rate_limited", `Cloudflare is rate-limiting this token; try again in a few minutes. ${said}`);
    case "network":
    case "unavailable":
      return new RequestError(502, "provider_unavailable", `Cloudflare didn't answer properly; try again. ${said}`);
    default:
      return new RequestError(400, "provider_error", said);
  }
}

async function inspect(token: string, options: { zoneId?: string; accountId?: string } = {}): Promise<TokenInspection> {
  try {
    return await inspectToken(cloudflareClient(token), token, options);
  } catch (err) {
    throw providerError(err);
  }
}

function checkToken(value: unknown): string {
  if (typeof value !== "string" || !/^\S{20,200}$/.test(value.trim())) {
    throw new RequestError(400, "invalid_input", "token must be a Cloudflare API token (20–200 characters, no spaces).");
  }
  return value.trim();
}

/** A zone that serves the site: one of the site's hosts is the zone or under it. */
function servesSite(zone: Zone, hosts: string[]): boolean {
  return hosts.some((host) => host === zone.name || host.endsWith(`.${zone.name}`));
}

async function siteHosts(tx: Tx, clientId: string, siteId: string): Promise<string[]> {
  const { rows } = await tx.query<{ host: string }>(
    "select host from core.site_hosts where client_id = $1 and site_id = $2 and archived_at is null",
    [clientId, siteId],
  );
  return rows.map((r) => r.host);
}

/** Verifies a pasted token, lists its zones, and stores it encrypted on a new connection (no zone yet). */
export async function createConnection(input: { userId: string; siteId: string; token: unknown }) {
  const token = checkToken(input.token);
  // Who may connect this site comes first: nobody else gets to make us call Cloudflare.
  const hosts = await withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, (tx, { clientId }) => siteHosts(tx, clientId!, input.siteId));
  const inspection = await inspect(token);
  if (inspection.token && inspection.token.status !== "active") {
    throw new RequestError(400, "token_rejected", `This token is ${inspection.token.status} in Cloudflare.`);
  }
  if (!inspection.permissions.zoneRead) {
    throw new RequestError(400, "insufficient_scope", "The token can't list zones: give it Zone → Zone → Read.");
  }

  return withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ connection_id: string }>(
      `insert into core.connections
         (client_id, site_id, source, status, status_note, credential_kind, token_kind, token_last4, token_expires_at, zone_read,
          connected_by, checked_at)
       values ($1, $2, 'cloudflare', 'connecting', 'Pick the zone that serves this site.', 'api_token', $3, $4, $5, $6, $7, now())
       returning connection_id`,
      [clientId, input.siteId, inspection.token?.kind ?? null, token.slice(-4), inspection.token?.expiresOn ?? null, true, input.userId],
    );
    const connectionId = rows[0]!.connection_id;
    await storeSecret(tx, { clientId: clientId!, connectionId, provider: "cloudflare" }, { token });
    const zones = inspection.zones.map((z) => ({ ...z, servesSite: servesSite(z, hosts) }));
    return {
      connection: toConnection((await readConnection(tx, clientId!, connectionId))!),
      zones,
      suggestedZoneId: zones.find((z) => z.servesSite && z.status === "active")?.id ?? null,
    };
  });
}

async function loadWithToken(userId: string, connectionId: string, roles: typeof MANAGE) {
  return withTenant(userId, { all: true }, async (tx, { access }) => {
    const clientIds = [...access.clients.keys()];
    const { rows } = await tx.query<{ client_id: string; site_id: string }>(
      "select client_id, site_id from core.connections where client_id = any($1) and connection_id = $2 and source = 'cloudflare' and disconnected_at is null",
      [clientIds, connectionId],
    );
    const found = rows[0];
    if (!found) throw new RequestError(404, "not_found", "No such connection, or you don't have access to it.");
    const role = access.clients.get(found.client_id)!.role;
    if (!roles.includes(role)) throw new RequestError(403, "forbidden", `The ${role} role can't do this.`);
    const ctx: SecretContext = { clientId: found.client_id, connectionId, provider: "cloudflare" };
    const secret = await readSecret<CloudflareSecret>(tx, ctx);
    if (!secret) throw new RequestError(409, "no_credentials", "This connection has no stored token; add the connection again.");
    return { clientId: found.client_id, siteId: found.site_id, secret, hosts: await siteHosts(tx, found.client_id, found.site_id) };
  });
}

/** Points a connection at a zone and starts its backfill. */
export async function attachZone(input: { userId: string; connectionId: string; zoneId: string }) {
  const { clientId, siteId, secret, hosts } = await loadWithToken(input.userId, input.connectionId, MANAGE);
  const inspection = await inspect(secret.reveal().token, { zoneId: input.zoneId });
  const zone = inspection.zones.find((z) => z.id === input.zoneId);
  if (!zone) throw new RequestError(404, "not_found", "This token can't see that zone.");
  if (!servesSite(zone, hosts)) {
    throw new RequestError(400, "zone_mismatch", `${zone.name} doesn't serve this site (${hosts.join(", ")}).`);
  }
  const limits = inspection.zone?.limits;
  if (!limits) {
    throw new RequestError(400, "insufficient_scope", `The token can't read ${zone.name}'s analytics: give it Zone → Analytics → Read. ${inspection.zone?.error ?? ""}`.trim());
  }
  if (!limits.enabled) throw new RequestError(400, "provider_error", `Cloudflare's request analytics aren't available for ${zone.name}.`);

  return withTenant(input.userId, { siteId, roles: MANAGE }, async (tx) => {
    try {
      await tx.query(
        `update core.connections
            set external_id = $3, external_name = $4, account_id = $5, account_name = $6, plan = $7,
                analytics_read = true, history_seconds = $8, max_window_seconds = $9, page_size = $10,
                status = 'backfilling', status_note = null, checked_at = now(), updated_at = now()
          where client_id = $1 and connection_id = $2`,
        [clientId, input.connectionId, zone.id, zone.name, zone.accountId, zone.accountName, zone.plan,
          limits.notOlderThanSeconds, limits.maxDurationSeconds, limits.maxPageSize],
      );
    } catch (err) {
      if ((err as { constraint?: string }).constraint === "connections_live_external") {
        throw new RequestError(409, "already_connected", `${zone.name} is already connected to this site.`);
      }
      throw err;
    }
    await enqueue(tx, "cf.backfill", { clientId, connectionId: input.connectionId });
    return { connection: toConnection((await readConnection(tx, clientId, input.connectionId))!) };
  });
}

/** Verifies the stored token again and records the result: the connection's health. */
export async function checkConnection(input: { userId: string; connectionId: string }) {
  const { clientId, siteId, secret } = await loadWithToken(input.userId, input.connectionId, MANAGE);
  const current = await withTenant(input.userId, { siteId, roles: READ }, (tx) => readConnection(tx, clientId, input.connectionId));
  let status = current!.status;
  let note: string | null = current!.status_note;
  let analyticsRead = current!.analytics_read;
  try {
    const inspection = await inspectToken(cloudflareClient(secret.reveal().token), secret.reveal().token, { zoneId: current!.external_id ?? undefined });
    analyticsRead = inspection.permissions.analyticsRead ?? analyticsRead;
    if (inspection.token && inspection.token.status !== "active") {
      status = "token_expired";
      note = `The token is ${inspection.token.status} in Cloudflare. Create a new one and add the connection again.`;
    } else if (current!.external_id && inspection.permissions.analyticsRead === false) {
      status = "insufficient_scope";
      note = "The token can no longer read this zone's analytics (Zone → Analytics → Read).";
    } else if (["token_expired", "insufficient_scope", "rate_limited", "provider_error"].includes(status)) {
      status = current!.external_id ? "healthy" : "connecting";
      note = null;
    }
  } catch (err) {
    if (!(err instanceof CloudflareError)) throw err;
    if (err.kind === "auth") {
      status = "token_expired";
      note = "Cloudflare rejected the token. Create a new one and add the connection again.";
    } else {
      throw providerError(err);
    }
  }
  return withTenant(input.userId, { siteId, roles: MANAGE }, async (tx) => {
    await tx.query(
      `update core.connections set status = $3, status_note = $4, analytics_read = $5, checked_at = now(), updated_at = now()
        where client_id = $1 and connection_id = $2`,
      [clientId, input.connectionId, status, note, analyticsRead],
    );
    return { connection: toConnection((await readConnection(tx, clientId, input.connectionId))!) };
  });
}

/** A site's connections, newest first, with backfill progress. */
export async function listConnections(input: { userId: string; siteId: string }) {
  return withTenant(input.userId, { siteId: input.siteId, roles: READ }, async (tx, { clientId, access }) => {
    const { rows } = await tx.query<ConnectionRow>(
      `select ${COLUMNS} from ${FROM} where c.client_id = $1 and c.site_id = $2 order by c.created_at desc`,
      [clientId, input.siteId],
    );
    // A client's own users see no credentials (D12), not even which token.
    const viewer = access.clients.get(clientId!)?.role === "client_viewer";
    return { connections: rows.map(toConnection).map((c) => (viewer ? { ...c, tokenKind: null, tokenLast4: null } : c)) };
  });
}

// The setup screens' path -------------------------------------------------------

/** The connect form's token check (lib/data CloudflareTokenCheck): ok with permissions and zones, or why not. */
export type PastedTokenCheck =
  | {
      ok: true;
      kind: "account" | "user";
      last4: string;
      permissions: { zoneRead: boolean; analyticsRead: boolean | null; logsEdit: boolean | null };
      zones: { id: string; name: string; plan: string; matches: boolean }[];
    }
  | { ok: false; reason: "auth" | "permission" | "unavailable"; message: string };

function refusal(err: unknown): PastedTokenCheck {
  if (!(err instanceof CloudflareError)) throw err;
  if (err.kind === "auth") {
    return { ok: false, reason: "auth", message: "Cloudflare rejected this token: it may have been rolled, deleted or mistyped. Create a new one and paste it here." };
  }
  if (err.kind === "permission") return { ok: false, reason: "permission", message: `The token can't do what AllSight needs: ${err.message}` };
  if (err.kind === "rate_limited") return { ok: false, reason: "unavailable", message: "Cloudflare is rate-limiting this token. Try again in a few minutes." };
  return { ok: false, reason: "unavailable", message: "Cloudflare didn't answer properly. Try again in a minute." };
}

/**
 * What a pasted token can do, stored nowhere: whether it is active, whether
 * it lists zones (Zone Read), the zones it sees with the one serving the site
 * marked, and whether it reads that zone's analytics (Analytics Read; null
 * when no zone serves the site, checked again on connect). AllSight doesn't
 * create Logpush jobs yet, so Logs Edit isn't asked for: null.
 */
export async function inspectPastedToken(input: { userId: string; siteId: string; token: unknown }): Promise<PastedTokenCheck> {
  const token = checkToken(input.token);
  // Who may connect this site comes first: nobody else gets to make us call Cloudflare.
  const hosts = await withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, (tx, { clientId }) => siteHosts(tx, clientId!, input.siteId));
  const client = cloudflareClient(token);
  let inspection: TokenInspection;
  try {
    inspection = await inspectToken(client, token);
  } catch (err) {
    return refusal(err);
  }
  if (inspection.token && inspection.token.status !== "active") {
    return { ok: false, reason: "auth", message: `This token is ${inspection.token.status} in Cloudflare. Create a new one and paste it here.` };
  }
  const zones = inspection.zones
    .map((z) => ({ id: z.id, name: z.name, plan: z.plan ?? "unknown", matches: servesSite(z, hosts) && z.status === "active" }))
    .sort((a, b) => Number(b.matches) - Number(a.matches) || a.name.localeCompare(b.name));
  let analyticsRead: boolean | null = null;
  const match = zones.find((z) => z.matches);
  if (match) {
    try {
      await adaptiveLimits(client, match.id);
      analyticsRead = true;
    } catch (err) {
      if (!(err instanceof CloudflareError)) throw err;
      if (err.kind !== "permission" && err.kind !== "auth") return refusal(err);
      analyticsRead = false;
    }
  }
  return {
    ok: true,
    kind: tokenKind(token),
    last4: token.slice(-4),
    permissions: { zoneRead: inspection.permissions.zoneRead, analyticsRead, logsEdit: null },
    zones,
  };
}

/** Connects a site to a zone with a pasted token, or replaces the token of the zone already connected. */
export async function connectZone(input: { userId: string; siteId: string; token: unknown; zoneId: string }) {
  const token = checkToken(input.token);
  const hosts = await withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, (tx, { clientId }) => siteHosts(tx, clientId!, input.siteId));
  const inspection = await inspect(token, { zoneId: input.zoneId });
  if (inspection.token && inspection.token.status !== "active") {
    throw new RequestError(400, "token_rejected", `This token is ${inspection.token.status} in Cloudflare.`);
  }
  const zone = inspection.zones.find((z) => z.id === input.zoneId);
  if (!zone) throw new RequestError(404, "not_found", "This token can't see that zone. Pick one from the list.");
  if (!servesSite(zone, hosts)) throw new RequestError(400, "zone_mismatch", `${zone.name} doesn't serve this site (${hosts.join(", ")}).`);
  const limits = inspection.zone?.limits;
  if (!limits) {
    throw new RequestError(400, "insufficient_scope", "This token can't read the zone's analytics. Add Zone · Analytics · Read to it in Cloudflare, then paste it again.");
  }
  if (!limits.enabled) throw new RequestError(400, "provider_error", `Cloudflare's request analytics aren't available for ${zone.name}.`);

  return withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const { rows: live } = await tx.query<{ connection_id: string; external_id: string | null }>(
      "select connection_id, external_id from core.connections where client_id = $1 and site_id = $2 and source = 'cloudflare' and disconnected_at is null",
      [clientId, input.siteId],
    );
    const same = live.find((c) => c.external_id === zone.id);
    const token_ = [inspection.token?.kind ?? tokenKind(token), token.slice(-4), inspection.token?.expiresOn ?? null];
    if (same) {
      // The zone already connected: new credentials, the history stays.
      await tx.query(
        `update core.connections
            set token_kind = $3, token_last4 = $4, token_expires_at = $5, zone_read = true, analytics_read = true,
                plan = $6, history_seconds = $7, max_window_seconds = $8, page_size = $9, checked_at = now(), updated_at = now(),
                status = case when status in ('token_expired', 'reauth_required', 'insufficient_scope') then 'healthy' else status end,
                status_note = case when status in ('token_expired', 'reauth_required', 'insufficient_scope') then null else status_note end
          where client_id = $1 and connection_id = $2`,
        [clientId, same.connection_id, ...token_, zone.plan, limits.notOlderThanSeconds, limits.maxDurationSeconds, limits.maxPageSize],
      );
      await storeSecret(tx, { clientId: clientId!, connectionId: same.connection_id, provider: "cloudflare" }, { token });
      return { connection: toConnection((await readConnection(tx, clientId!, same.connection_id))!), replaced: true };
    }
    for (const other of live) {
      await tx.query("update core.connections set disconnected_at = now(), updated_at = now() where client_id = $1 and connection_id = $2", [
        clientId,
        other.connection_id,
      ]);
      await deleteSecret(tx, { clientId: clientId!, connectionId: other.connection_id });
    }
    const { rows } = await tx.query<{ connection_id: string }>(
      `insert into core.connections
         (client_id, site_id, source, status, credential_kind, token_kind, token_last4, token_expires_at, zone_read, analytics_read,
          external_id, external_name, account_id, account_name, plan, history_seconds, max_window_seconds, page_size, connected_by, checked_at)
       values ($1, $2, 'cloudflare', 'backfilling', 'api_token', $3, $4, $5, true, true, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
       returning connection_id`,
      [clientId, input.siteId, ...token_, zone.id, zone.name, zone.accountId, zone.accountName, zone.plan,
        limits.notOlderThanSeconds, limits.maxDurationSeconds, limits.maxPageSize, input.userId],
    );
    const connectionId = rows[0]!.connection_id;
    await storeSecret(tx, { clientId: clientId!, connectionId, provider: "cloudflare" }, { token });
    await enqueue(tx, "cf.backfill", { clientId: clientId!, connectionId });
    return { connection: toConnection((await readConnection(tx, clientId!, connectionId))!), replaced: false };
  });
}
