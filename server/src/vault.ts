// The credentials vault (docs/planning/backend/05 §1): envelope encryption in
// the server, before anything reaches Postgres.
//
//   - Each write makes a fresh 256-bit data key (DEK) and encrypts the secret
//     with it, AES-256-GCM, random 96-bit IV.
//   - The DEK is encrypted the same way with the key-encryption key (KEK),
//     read from CREDENTIALS_KEK_FILE, never from .env.
//   - Both layers authenticate client_id ‖ connection_id ‖ provider ‖
//     kek_version (AAD), so a ciphertext copied to another row, tenant or key
//     version fails to open.
//   - Plaintext comes back wrapped in a Secret, which prints as [secret]
//     wherever it is logged or serialised, and is registered with the logger
//     so its value is scrubbed from any log line that slips through.
//
// The KEK file holds one key per line, "<version> <base64 of 32 bytes>"
// (lines starting with # are comments); the highest version encrypts, any
// listed version decrypts. `npm run keygen -w server` writes the first one.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { kekFile } from "./config.ts";
import { pgCode } from "./http.ts";
import { registerSecret } from "./log.ts";
import type { Tx } from "./tenant.ts";

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/** A value that refuses to show itself: reveal() it where it's used, nowhere else. */
export class Secret<T> {
  #value: T;
  constructor(value: T) {
    this.#value = value;
  }
  reveal(): T {
    return this.#value;
  }
  toString() {
    return "[secret]";
  }
  toJSON() {
    return "[secret]";
  }
  [Symbol.for("nodejs.util.inspect.custom")]() {
    return "[secret]";
  }
}

export type Keyring = { current: { version: number; key: Buffer }; get(version: number): Buffer | undefined };

export function parseKeyring(text: string): Keyring {
  const keys = new Map<number, Buffer>();
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(\d+)\s+([A-Za-z0-9+/]+={0,2})$/.exec(line);
    const key = match ? Buffer.from(match[2]!, "base64") : null;
    if (!match || !key || key.length !== KEY_BYTES || Number(match[1]) < 1) {
      throw new Error(`Key file line ${i + 1}: expected "<version> <base64 of 32 bytes>".`);
    }
    keys.set(Number(match[1]), key);
  }
  if (!keys.size) throw new Error("The key file has no keys.");
  const version = Math.max(...keys.keys());
  return { current: { version, key: keys.get(version)! }, get: (v) => keys.get(v) };
}

let cached: Keyring | undefined;

/** The KEKs from CREDENTIALS_KEK_FILE, read once per process. */
export function keyring(): Keyring {
  if (cached) return cached;
  const file = kekFile();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`No key-encryption key at ${file}. Run npm run keygen -w server (README, Credentials).`);
  }
  // 05 §1.1: readable by the server's OS user only.
  if ((statSync(file).mode & 0o077) !== 0) console.warn(`${file} is readable by other users: chmod 600 it.`);
  cached = parseKeyring(text);
  return cached;
}

export type SecretContext = { clientId: string; connectionId: string; provider: string };

export type Sealed = { kekVersion: number; wrappedDek: Buffer; ciphertext: Buffer };

function aad(ctx: SecretContext, kekVersion: number): Buffer {
  return Buffer.from(JSON.stringify([ctx.clientId, ctx.connectionId, ctx.provider, kekVersion]), "utf8");
}

/** iv ‖ tag ‖ ciphertext */
function seal(key: Buffer, plaintext: Buffer, additional: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(additional);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(key: Buffer, sealed: Buffer, additional: Buffer): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, IV_BYTES));
  decipher.setAAD(additional);
  decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}

export function encryptSecret(ctx: SecretContext, value: Record<string, string>, ring: Keyring = keyring()): Sealed {
  const { version, key } = ring.current;
  const dek = randomBytes(KEY_BYTES);
  const additional = aad(ctx, version);
  const sealed = {
    kekVersion: version,
    wrappedDek: seal(key, dek, additional),
    ciphertext: seal(dek, Buffer.from(JSON.stringify(value), "utf8"), additional),
  };
  dek.fill(0);
  return sealed;
}

export function decryptSecret<T extends Record<string, string>>(ctx: SecretContext, sealed: Sealed, ring: Keyring = keyring()): Secret<T> {
  const kek = ring.get(sealed.kekVersion);
  if (!kek) throw new Error(`Key version ${sealed.kekVersion} isn't in the key file.`);
  const additional = aad(ctx, sealed.kekVersion);
  let plaintext: Buffer;
  try {
    const dek = open(kek, sealed.wrappedDek, additional);
    plaintext = open(dek, sealed.ciphertext, additional);
    dek.fill(0);
  } catch {
    throw new Error(`The secret of connection ${ctx.connectionId} doesn't decrypt (wrong key, or it belongs to another row).`);
  }
  const value = JSON.parse(plaintext.toString("utf8")) as T;
  plaintext.fill(0);
  for (const v of Object.values(value)) registerSecret(v);
  return new Secret(value);
}

// Storage ----------------------------------------------------------------

function vaultError(err: unknown): unknown {
  if (pgCode(err) === "42501") {
    return new Error("The server's database role can't use the credentials vault: set DB_SERVER_USER in .env and run npm run roles -w server (README, Database).");
  }
  return err;
}

/** Encrypts and stores a connection's secret, replacing any earlier one (with a fresh data key). */
export async function storeSecret(tx: Tx, ctx: SecretContext, value: Record<string, string>): Promise<void> {
  const sealed = encryptSecret(ctx, value);
  try {
    await tx.query(
      `insert into vault.connection_secrets (client_id, connection_id, provider, kek_version, wrapped_dek, ciphertext)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (client_id, connection_id) do update
         set provider = excluded.provider, kek_version = excluded.kek_version,
             wrapped_dek = excluded.wrapped_dek, ciphertext = excluded.ciphertext, created_at = now()`,
      [ctx.clientId, ctx.connectionId, ctx.provider, sealed.kekVersion, sealed.wrappedDek, sealed.ciphertext],
    );
  } catch (err) {
    throw vaultError(err);
  }
}

/** A connection's secret, decrypted; undefined when it has none. */
export async function readSecret<T extends Record<string, string>>(tx: Tx, ctx: SecretContext): Promise<Secret<T> | undefined> {
  let rows: Array<{ kek_version: number; wrapped_dek: Buffer; ciphertext: Buffer; provider: string }>;
  try {
    ({ rows } = await tx.query(
      `select kek_version, wrapped_dek, ciphertext, provider from vault.connection_secrets
        where client_id = $1 and connection_id = $2`,
      [ctx.clientId, ctx.connectionId],
    ));
  } catch (err) {
    throw vaultError(err);
  }
  const row = rows[0];
  if (!row) return undefined;
  return decryptSecret<T>(ctx, { kekVersion: row.kek_version, wrappedDek: row.wrapped_dek, ciphertext: row.ciphertext });
}

export async function deleteSecret(tx: Tx, ctx: Pick<SecretContext, "clientId" | "connectionId">): Promise<void> {
  try {
    await tx.query("delete from vault.connection_secrets where client_id = $1 and connection_id = $2", [ctx.clientId, ctx.connectionId]);
  } catch (err) {
    throw vaultError(err);
  }
}

// Ingest keys ---------------------------------------------------------------
//
// A site's ingest key is checked by its hash (core.ingest_keys), but AllSight
// also keeps it here, encrypted the same way, because "Verify installation"
// calls the BD widget's status action with it (ingest-event-v1 §Status).
// The AAD binds it to its client and key id.

const keyContext = (clientId: string, keyId: string): SecretContext => ({ clientId, connectionId: keyId, provider: "ingest_key" });

export async function storeIngestKey(tx: Tx, clientId: string, keyId: string, key: string): Promise<void> {
  const sealed = encryptSecret(keyContext(clientId, keyId), { key });
  try {
    await tx.query(
      `insert into vault.ingest_key_secrets (client_id, key_id, kek_version, wrapped_dek, ciphertext) values ($1, $2, $3, $4, $5)`,
      [clientId, keyId, sealed.kekVersion, sealed.wrappedDek, sealed.ciphertext],
    );
  } catch (err) {
    throw vaultError(err);
  }
}

/** A site's ingest key, decrypted; undefined once revoked (the copy is deleted). */
export async function readIngestKey(tx: Tx, clientId: string, keyId: string): Promise<Secret<{ key: string }> | undefined> {
  let rows: Array<{ kek_version: number; wrapped_dek: Buffer; ciphertext: Buffer }>;
  try {
    ({ rows } = await tx.query("select kek_version, wrapped_dek, ciphertext from vault.ingest_key_secrets where client_id = $1 and key_id = $2", [
      clientId,
      keyId,
    ]));
  } catch (err) {
    throw vaultError(err);
  }
  const row = rows[0];
  if (!row) return undefined;
  return decryptSecret<{ key: string }>(keyContext(clientId, keyId), { kekVersion: row.kek_version, wrappedDek: row.wrapped_dek, ciphertext: row.ciphertext });
}

export async function deleteIngestKey(tx: Tx, clientId: string, keyId: string): Promise<void> {
  try {
    await tx.query("delete from vault.ingest_key_secrets where client_id = $1 and key_id = $2", [clientId, keyId]);
  } catch (err) {
    throw vaultError(err);
  }
}

// Client provider keys -----------------------------------------------------
//
// A client's own answer engine key (OpenAI, Anthropic, Perplexity), used for
// its prompt runs instead of the server's. One per client and provider, in
// vault.client_provider_keys; AAD client_id ‖ provider ‖ provider_key ‖ kek_version.

const providerKeyContext = (clientId: string, provider: string): SecretContext => ({ clientId, connectionId: provider, provider: "provider_key" });

/** Encrypts and stores a client's key for a provider, replacing any earlier one. */
export async function storeProviderKey(tx: Tx, clientId: string, provider: string, key: string, userId: string | null): Promise<void> {
  const sealed = encryptSecret(providerKeyContext(clientId, provider), { key });
  try {
    await tx.query(
      `insert into vault.client_provider_keys (client_id, provider, last4, kek_version, wrapped_dek, ciphertext, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (client_id, provider) do update
         set last4 = excluded.last4, kek_version = excluded.kek_version, wrapped_dek = excluded.wrapped_dek,
             ciphertext = excluded.ciphertext, created_by = excluded.created_by, created_at = now()`,
      [clientId, provider, key.slice(-4), sealed.kekVersion, sealed.wrappedDek, sealed.ciphertext, userId],
    );
  } catch (err) {
    throw vaultError(err);
  }
}

/** A client's key for a provider, decrypted; undefined when the client has none. */
export async function readProviderKey(tx: Tx, clientId: string, provider: string): Promise<Secret<{ key: string }> | undefined> {
  let rows: Array<{ kek_version: number; wrapped_dek: Buffer; ciphertext: Buffer }>;
  try {
    ({ rows } = await tx.query("select kek_version, wrapped_dek, ciphertext from vault.client_provider_keys where client_id = $1 and provider = $2", [
      clientId,
      provider,
    ]));
  } catch (err) {
    throw vaultError(err);
  }
  const row = rows[0];
  if (!row) return undefined;
  return decryptSecret<{ key: string }>(providerKeyContext(clientId, provider), { kekVersion: row.kek_version, wrappedDek: row.wrapped_dek, ciphertext: row.ciphertext });
}

/** Which providers a client has its own key for, with each key's last four characters: never the key. */
export async function listProviderKeys(tx: Tx, clientId: string): Promise<Array<{ provider: string; last4: string; createdAt: Date }>> {
  try {
    const { rows } = await tx.query<{ provider: string; last4: string; created_at: Date }>(
      "select provider, last4, created_at from vault.client_provider_keys where client_id = $1 order by provider",
      [clientId],
    );
    return rows.map((r) => ({ provider: r.provider, last4: r.last4, createdAt: r.created_at }));
  } catch (err) {
    throw vaultError(err);
  }
}

/** Removes a client's key for a provider; true when there was one. */
export async function deleteProviderKey(tx: Tx, clientId: string, provider: string): Promise<boolean> {
  try {
    const { rowCount } = await tx.query("delete from vault.client_provider_keys where client_id = $1 and provider = $2", [clientId, provider]);
    return (rowCount ?? 0) > 0;
  } catch (err) {
    throw vaultError(err);
  }
}

// ---- W5-D: Google grants and OAuth round trips ----------------------------
//
// A Google account's refresh token, one per account and client, shared by
// every GA4 property it connects (05 §1.2), in vault.google_grant_secrets;
// AAD client_id ‖ grant_id ‖ google ‖ kek_version. An OAuth round trip's
// PKCE verifier waits in vault.oauth_states under the SHA-256 of its state
// parameter (AAD client_id ‖ that hash ‖ oauth_state ‖ kek_version), for ten
// minutes and one use.

const grantContext = (clientId: string, grantId: string): SecretContext => ({ clientId, connectionId: grantId, provider: "google" });

export async function storeGrantSecret(tx: Tx, clientId: string, grantId: string, refreshToken: string): Promise<void> {
  const sealed = encryptSecret(grantContext(clientId, grantId), { refreshToken });
  try {
    await tx.query(
      `insert into vault.google_grant_secrets (client_id, grant_id, kek_version, wrapped_dek, ciphertext) values ($1, $2, $3, $4, $5)
       on conflict (client_id, grant_id) do update
         set kek_version = excluded.kek_version, wrapped_dek = excluded.wrapped_dek, ciphertext = excluded.ciphertext, created_at = now()`,
      [clientId, grantId, sealed.kekVersion, sealed.wrappedDek, sealed.ciphertext],
    );
  } catch (err) {
    throw vaultError(err);
  }
}

/** A grant's refresh token, decrypted; undefined once the grant is revoked (the copy is deleted). */
export async function readGrantSecret(tx: Tx, clientId: string, grantId: string): Promise<Secret<{ refreshToken: string }> | undefined> {
  let rows: Array<{ kek_version: number; wrapped_dek: Buffer; ciphertext: Buffer }>;
  try {
    ({ rows } = await tx.query("select kek_version, wrapped_dek, ciphertext from vault.google_grant_secrets where client_id = $1 and grant_id = $2", [
      clientId,
      grantId,
    ]));
  } catch (err) {
    throw vaultError(err);
  }
  const row = rows[0];
  if (!row) return undefined;
  return decryptSecret<{ refreshToken: string }>(grantContext(clientId, grantId), { kekVersion: row.kek_version, wrappedDek: row.wrapped_dek, ciphertext: row.ciphertext });
}

export async function deleteGrantSecret(tx: Tx, clientId: string, grantId: string): Promise<void> {
  try {
    await tx.query("delete from vault.google_grant_secrets where client_id = $1 and grant_id = $2", [clientId, grantId]);
  } catch (err) {
    throw vaultError(err);
  }
}

const stateContext = (clientId: string, stateHash: Buffer): SecretContext => ({ clientId, connectionId: stateHash.toString("hex"), provider: "oauth_state" });

export type OAuthState = { clientId: string; siteId: string; userId: string; stateHash: Buffer; verifier: string; expiresAt: Date };

/** Keeps an OAuth round trip's verifier until its callback. */
export async function storeOAuthState(tx: Tx, state: OAuthState): Promise<void> {
  const sealed = encryptSecret(stateContext(state.clientId, state.stateHash), { verifier: state.verifier });
  try {
    await tx.query(
      `insert into vault.oauth_states (client_id, state_hash, site_id, user_id, provider, kek_version, wrapped_dek, ciphertext, expires_at)
       values ($1, $2, $3, $4, 'google', $5, $6, $7, $8)`,
      [state.clientId, state.stateHash, state.siteId, state.userId, sealed.kekVersion, sealed.wrappedDek, sealed.ciphertext, state.expiresAt],
    );
  } catch (err) {
    throw vaultError(err);
  }
}

/**
 * Takes a round trip's verifier, once: the state must be this user's, for
 * this site, unused and unexpired. Undefined otherwise. Used and expired
 * states older than a day are cleared on the way.
 */
export async function takeOAuthState(tx: Tx, input: { clientId: string; siteId: string; userId: string; stateHash: Buffer }): Promise<string | undefined> {
  let rows: Array<{ kek_version: number; wrapped_dek: Buffer; ciphertext: Buffer }>;
  try {
    await tx.query("delete from vault.oauth_states where client_id = $1 and expires_at < now() - interval '1 day'", [input.clientId]);
    ({ rows } = await tx.query(
      `update vault.oauth_states set used_at = now()
        where client_id = $1 and state_hash = $2 and site_id = $3 and user_id = $4 and used_at is null and expires_at > now()
        returning kek_version, wrapped_dek, ciphertext`,
      [input.clientId, input.stateHash, input.siteId, input.userId],
    ));
  } catch (err) {
    throw vaultError(err);
  }
  const row = rows[0];
  if (!row) return undefined;
  return decryptSecret<{ verifier: string }>(stateContext(input.clientId, input.stateHash), {
    kekVersion: row.kek_version,
    wrappedDek: row.wrapped_dek,
    ciphertext: row.ciphertext,
  }).reveal().verifier;
}
