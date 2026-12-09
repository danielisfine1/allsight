// Site ingest keys (ingest-event-v1 §Transport): "as_live_" and 32 base62
// characters, about 190 random bits. The first 8 are the key's prefix, which
// finds its row; the whole key's SHA-256 is then compared in constant time.
// A fast hash is enough for random keys this long (nothing to brute-force);
// slow password hashing would only make every request expensive.
//
// The collector looks keys up through core.ingest_key_lookup() (it doesn't
// know the tenant yet) and caches the answer, found or not, for a minute:
// unknown keys can't hammer Postgres, and a revoked key stops working within
// a minute.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "../db.ts";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const KEY = /^as_live_([0-9A-Za-z]{8})[0-9A-Za-z]{24}$/;

export const hashKey = (key: string) => createHash("sha256").update(key, "utf8").digest();

/** A new key: the string shown once, and what is stored. */
export function generateKey(): { key: string; prefix: string; last4: string; hash: Buffer } {
  let random = "";
  while (random.length < 32) {
    // Rejection sampling: 248 = 62 × 4, so every character is equally likely.
    for (const byte of randomBytes(48)) if (byte < 248 && random.length < 32) random += ALPHABET[byte % 62];
  }
  const key = `as_live_${random}`;
  return { key, prefix: random.slice(0, 8), last4: random.slice(-4), hash: hashKey(key) };
}

/** The key in an Authorization: Bearer header, or null when the header isn't one. */
export function bearerKey(header: string | string[] | undefined): { key: string; prefix: string } | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  const key = match?.[1];
  const prefix = key ? KEY.exec(key)?.[1] : undefined;
  return key && prefix ? { key, prefix } : null;
}

export type KeyOwner = { clientId: string; siteId: string; keyId: string };

type Row = { client_id: string; site_id: string; key_id: string; key_hash: Buffer; revoked: boolean };

type Entry = { row: Row | null; expires: number };

const TTL_MS = 60_000;
const MAX_ENTRIES = 10_000;

const cache = new Map<string, Entry>();

/** Forgets cached lookups (tests, after revoking a key). */
export function clearKeyCache() {
  cache.clear();
}

async function lookup(prefix: string, now: number): Promise<Row | null> {
  const hit = cache.get(prefix);
  if (hit && hit.expires > now) return hit.row;
  const { rows } = await db().query<Row>("select client_id, site_id, key_id, key_hash, revoked from core.ingest_key_lookup($1)", [prefix]);
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.delete(prefix);
  cache.set(prefix, { row: rows[0] ?? null, expires: now + TTL_MS });
  return rows[0] ?? null;
}

/** The site a key belongs to, or null for an unknown or revoked key. Throws only when Postgres can't be reached. */
export async function authenticate(key: { key: string; prefix: string }, now = Date.now()): Promise<KeyOwner | null> {
  const row = await lookup(key.prefix, now);
  if (!row || row.revoked) return null;
  if (!timingSafeEqual(row.key_hash, hashKey(key.key))) return null;
  return { clientId: row.client_id, siteId: row.site_id, keyId: row.key_id };
}
