// Public tag ids (tag-event-v1): "as_tag_" and 16 base62 characters, one per
// site. Public by design, like an analytics write key (05 §3): what binds an
// id to its site is the site's hostnames, checked on every event.
//
// The collector looks ids up through core.tag_lookup() (it doesn't know the
// tenant yet) and caches the answer, found or not, for a minute: unknown ids
// can't hammer Postgres, and a disabled tag or a changed mode or host list
// takes effect within a minute.

import { randomBytes } from "node:crypto";
import { db } from "../db.ts";
import type { TagMode } from "./contract.ts";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function generateTagId(): string {
  let random = "";
  while (random.length < 16) {
    // Rejection sampling: 248 = 62 × 4, so every character is equally likely.
    for (const byte of randomBytes(24)) if (byte < 248 && random.length < 16) random += ALPHABET[byte % 62];
  }
  return `as_tag_${random}`;
}

export type TagSite = { clientId: string; siteId: string; mode: TagMode; disabled: boolean; hosts: string[] };

type Row = { client_id: string; site_id: string; mode: TagMode; disabled: boolean; hosts: string[] };
type Entry = { site: TagSite | null; expires: number };

const TTL_MS = 60_000;
const MAX_ENTRIES = 10_000;
const cache = new Map<string, Entry>();

/** Forgets cached lookups (tests, after changing a tag). */
export function clearTagCache() {
  cache.clear();
}

/** The site a tag id belongs to, or null. Throws only when Postgres can't be reached. */
export async function lookupTag(tagId: string, now = Date.now()): Promise<TagSite | null> {
  const hit = cache.get(tagId);
  if (hit && hit.expires > now) return hit.site;
  const { rows } = await db().query<Row>("select client_id, site_id, mode, disabled, hosts from core.tag_lookup($1)", [tagId]);
  const row = rows[0];
  const site = row ? { clientId: row.client_id, siteId: row.site_id, mode: row.mode, disabled: row.disabled, hosts: row.hosts } : null;
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.delete(tagId);
  cache.set(tagId, { site, expires: now + TTL_MS });
  return site;
}
