// Site ingest keys, for the /internal endpoints: create (the key is shown
// once), list, revoke. Owners and admins manage keys; everyone who can see
// the site can list them, though a client's own users (client_viewer) don't
// see a key's prefix or last characters (D12, like connection tokens).
// The hash is what the collector checks; an encrypted copy in the vault is
// what "Verify installation" calls the BD widget with (vault.ts).

import { generateKey } from "../collector/keys.ts";
import { pgConstraint, RequestError } from "../http.ts";
import { MANAGE, READ, withTenant, type Tx } from "../tenant.ts";
import { deleteIngestKey, storeIngestKey } from "../vault.ts";

type KeyRow = {
  key_id: string;
  site_id: string;
  prefix: string;
  last4: string;
  label: string | null;
  created_at: Date;
  last_used_at: Date | null;
  last_collector: string | null;
  last_collector_version: string | null;
  last_collector_platform: string | null;
  last_test_at: Date | null;
  revoked_at: Date | null;
};

const COLUMNS = `key_id, site_id, prefix, last4, label, created_at, last_used_at, last_collector, last_collector_version,
  last_collector_platform, last_test_at, revoked_at`;

export function toKey(row: KeyRow, masked = false) {
  return {
    id: row.key_id,
    siteId: row.site_id,
    label: row.label,
    /** "as_live_AbCd1234…" and the last four: enough to tell keys apart, never enough to use one. */
    prefix: masked ? null : `as_live_${row.prefix}…`,
    last4: masked ? null : row.last4,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    collector: row.last_collector
      ? { name: row.last_collector, version: row.last_collector_version, platform: row.last_collector_platform }
      : null,
    lastTestAt: row.last_test_at,
    revokedAt: row.revoked_at,
  };
}

export type IngestKey = ReturnType<typeof toKey>;

export async function readKeys(tx: Tx, clientId: string, siteId: string): Promise<KeyRow[]> {
  const { rows } = await tx.query<KeyRow>(
    `select ${COLUMNS} from core.ingest_keys where client_id = $1 and site_id = $2 order by revoked_at is not null, created_at desc`,
    [clientId, siteId],
  );
  return rows;
}

/** A new key for the site. The answer holds the key itself: the only time it is shown. */
export async function createKey(input: { userId: string; siteId: string; label?: string }) {
  return withTenant(input.userId, { siteId: input.siteId, roles: MANAGE }, async (tx, { clientId }) => {
    for (let attempt = 0; ; attempt++) {
      const key = generateKey();
      try {
        await tx.query("savepoint new_key");
        const { rows } = await tx.query<KeyRow>(
          `insert into core.ingest_keys (client_id, site_id, prefix, key_hash, last4, label, created_by)
           values ($1, $2, $3, $4, $5, $6, $7) returning ${COLUMNS}`,
          [clientId, input.siteId, key.prefix, key.hash, key.last4, input.label ?? null, input.userId],
        );
        await tx.query("release savepoint new_key");
        await storeIngestKey(tx, clientId!, rows[0]!.key_id, key.key);
        return { key: toKey(rows[0]!), secret: key.key };
      } catch (err) {
        // Two keys sharing a random 8-character prefix: draw again.
        if (pgConstraint(err) !== "ingest_keys_prefix" || attempt >= 3) throw err;
        await tx.query("rollback to savepoint new_key");
      }
    }
  });
}

export async function listKeys(input: { userId: string; siteId: string }) {
  return withTenant(input.userId, { siteId: input.siteId, roles: READ }, async (tx, { clientId, access }) => {
    const masked = access.clients.get(clientId!)?.role === "client_viewer";
    return { keys: (await readKeys(tx, clientId!, input.siteId)).map((row) => toKey(row, masked)) };
  });
}

/** Revokes a key: the collector refuses it within a minute, and its vault copy is deleted. */
export async function revokeKey(input: { userId: string; keyId: string }) {
  const found = await withTenant(input.userId, { all: true }, async (tx, { access }) => {
    const { rows } = await tx.query<{ site_id: string }>("select site_id from core.ingest_keys where client_id = any($1) and key_id = $2", [
      [...access.clients.keys()],
      input.keyId,
    ]);
    return rows[0];
  });
  if (!found) throw new RequestError(404, "not_found", "No such key, or you don't have access to it.");
  return withTenant(input.userId, { siteId: found.site_id, roles: MANAGE }, async (tx, { clientId }) => {
    const { rows } = await tx.query<KeyRow>(
      `update core.ingest_keys set revoked_at = coalesce(revoked_at, now()), revoked_by = coalesce(revoked_by, $3)
        where client_id = $1 and key_id = $2 returning ${COLUMNS}`,
      [clientId, input.keyId, input.userId],
    );
    await deleteIngestKey(tx, clientId!, input.keyId);
    return { key: toKey(rows[0]!) };
  });
}
