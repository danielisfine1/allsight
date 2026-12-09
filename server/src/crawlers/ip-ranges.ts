// Operators' published IP-range files, in Googlebot's format:
//   { "creationTime": "...", "prefixes": [{ "ipv4Prefix": "a.b.c.d/n" }, { "ipv6Prefix": "x::/n" }] }
// Seen on 2026-10-19: extra fields (Common Crawl's synctoken, notes), mixed
// timestamp styles (no zone, "Z", "+00:00"), a leading blank line (Perplexity),
// and in Amazon's lists, prefixes without "/n" and an "ip_prefix" key. All of
// those parse. Ranges change, so the next wave keeps each file's history and
// checks a request against the ranges valid on its day (01 §2.1).

import { createHash } from "node:crypto";
import { BlockList, isIP } from "node:net";

export type IpRangeFile = {
  url: string;
  /** The file's own creationTime, as written. */
  creationTime: string | null;
  /** creationTime as an ISO instant; a time without a zone is read as UTC. */
  createdAt: string | null;
  /** CIDR prefixes, each with its length ("1.2.3.4/32" when the file gave a bare address). */
  prefixes: string[];
};

export type FetchedIpRangeFile = IpRangeFile & { fetchedAt: string; sha256: string };

function isoInstant(value: string): string | null {
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`;
  // Date.parse wants at most milliseconds.
  const at = Date.parse(zoned.replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

function prefixOf(entry: unknown): string | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const raw = record.ipv4Prefix ?? record.ipv6Prefix ?? record.ip_prefix ?? record.ipv6_prefix;
  if (typeof raw !== "string") return null;
  const [address = "", length] = raw.trim().split("/");
  const family = isIP(address);
  if (!family) return null;
  const max = family === 4 ? 32 : 128;
  const bits = length === undefined ? max : Number(length);
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  return `${address}/${bits}`;
}

/** Parses one file. Throws when it has no prefixes list; skips entries that aren't valid prefixes. */
export function parseIpRangeFile(url: string, json: unknown): IpRangeFile {
  const body = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  if (!Array.isArray(body.prefixes)) throw new Error(`${url}: no "prefixes" list.`);
  const creationTime = typeof body.creationTime === "string" ? body.creationTime : null;
  const prefixes = body.prefixes.map(prefixOf).filter((p): p is string => p !== null);
  return { url, creationTime, createdAt: creationTime ? isoInstant(creationTime) : null, prefixes };
}

export async function fetchIpRangeFile(url: string, doFetch: typeof fetch = fetch, now = new Date()): Promise<FetchedIpRangeFile> {
  const res = await doFetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}.`);
  const text = await res.text();
  return {
    ...parseIpRangeFile(url, JSON.parse(text)),
    fetchedAt: now.toISOString(),
    sha256: createHash("sha256").update(text, "utf8").digest("hex"),
  };
}

export type IpRangeSet = { contains(ip: string): boolean; size: number };

/** An in-memory set of prefixes. IPv4-mapped IPv6 addresses (::ffff:1.2.3.4) are checked as IPv4. */
export function ipRangeSet(prefixes: string[]): IpRangeSet {
  const list = new BlockList();
  for (const prefix of prefixes) {
    const [address = "", length = ""] = prefix.split("/");
    const family = isIP(address);
    if (family) list.addSubnet(address, Number(length), family === 4 ? "ipv4" : "ipv6");
  }
  return {
    size: prefixes.length,
    contains(ip: string) {
      const address = ip.trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
      const family = isIP(address);
      return family !== 0 && list.check(address, family === 4 ? "ipv4" : "ipv6");
    },
  };
}
