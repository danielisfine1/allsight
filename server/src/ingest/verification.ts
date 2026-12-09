// Verifying the crawlers in server-side logs (contract C8, 01 §2.1): the
// operator's published IP ranges first, then reverse DNS with forward
// confirmation for crawlers that document it. Both are network lookups, so
// they run before the job's transaction (verifyMany), never inside it, and
// their answers are cached in the process:
//
//   range files   fetched on first use, kept 12 hours (10 minutes after a
//                 failed fetch, during which those crawlers stay unverified)
//   reverse DNS   per IP and domain list, 24 hours when it answered, 1 hour
//                 when it couldn't tell; at most 50 new lookups per call, the
//                 rest stay unverified until a later batch
//
// The range files' history (checking a request against the ranges valid on
// its day) comes with the ref.crawler_ip_ranges table in a later wave.
// Tests replace both lookups with setVerification().

import { Resolver } from "node:dns/promises";
import { fetchIpRangeFile, ipRangeSet, type IpRangeSet } from "../crawlers/ip-ranges.ts";
import type { Crawler } from "../crawlers/registry.ts";
import { verifyCrawler, type RangeLookup, type ReverseDnsCheck, type VerificationResult } from "../crawlers/verify.ts";
import { log } from "../log.ts";

const RANGES_TTL_MS = 12 * 3_600_000;
const RANGES_RETRY_MS = 10 * 60_000;
const DNS_TTL_MS = 24 * 3_600_000;
const DNS_UNKNOWN_TTL_MS = 3_600_000;
const MAX_DNS_PER_CALL = 50;
const MAX_DNS_ENTRIES = 50_000;

type Lookups = { ranges: RangeLookup; reverseDns: ReverseDnsCheck; load?: (urls: string[]) => Promise<void> };

const rangeCache = new Map<string, { set: IpRangeSet | undefined; expires: number }>();
const dnsCache = new Map<string, { ok: boolean | null; expires: number }>();

async function loadRanges(urls: string[], now = Date.now()) {
  const stale = [...new Set(urls)].filter((url) => (rangeCache.get(url)?.expires ?? 0) <= now);
  await Promise.all(
    stale.map(async (url) => {
      try {
        const file = await fetchIpRangeFile(url);
        rangeCache.set(url, { set: ipRangeSet(file.prefixes), expires: now + RANGES_TTL_MS });
      } catch (err) {
        log.warn(`IP ranges ${url}: ${err instanceof Error ? err.message : String(err)}; its crawlers stay unverified for now.`);
        rangeCache.set(url, { set: rangeCache.get(url)?.set, expires: now + RANGES_RETRY_MS });
      }
    }),
  );
}

const resolver = new Resolver({ timeout: 2000, tries: 1 });

/** Reverse DNS, then forward confirmation: the PTR name is under one of the domains and resolves back to the IP. */
async function reverseDns(ip: string, domains: string[]): Promise<boolean | null> {
  let names: string[];
  try {
    names = await resolver.reverse(ip);
  } catch (err) {
    // No PTR record is a "no"; a timeout or a server failure can't tell.
    return (err as { code?: string }).code === "ENOTFOUND" ? false : null;
  }
  const name = names.find((n) => domains.some((d) => n === d || n.endsWith(`.${d}`)));
  if (!name) return false;
  try {
    const addresses = ip.includes(":") ? await resolver.resolve6(name) : await resolver.resolve4(name);
    return addresses.includes(ip);
  } catch {
    return null;
  }
}

const network: Lookups = {
  ranges: (url) => rangeCache.get(url)?.set,
  reverseDns,
  load: (urls) => loadRanges(urls),
};

let lookups: Lookups = network;

/** Replaces the lookups (tests); with no argument, back to the network. */
export function setVerification(next?: { ranges?: RangeLookup; reverseDns?: ReverseDnsCheck }) {
  lookups = next ? { ranges: next.ranges ?? (() => undefined), reverseDns: next.reverseDns ?? (async () => null) } : network;
  dnsCache.clear();
}

const keyOf = (crawlerId: string, ip: string) => `${crawlerId}|${ip}`;

/** Verifies each distinct (crawler, IP) once; the answers keyed by keyOf(). */
export async function verifyMany(claims: Array<{ crawler: Crawler; ip: string }>, now = Date.now()): Promise<Map<string, VerificationResult>> {
  const distinct = new Map<string, { crawler: Crawler; ip: string }>();
  for (const c of claims) distinct.set(keyOf(c.crawler.id, c.ip), c);
  await lookups.load?.([...distinct.values()].flatMap((c) => c.crawler.verification.ipRanges));

  let budget = MAX_DNS_PER_CALL;
  const cachedDns: ReverseDnsCheck = async (ip, domains) => {
    const key = `${ip}|${domains.join(",")}`;
    const hit = dnsCache.get(key);
    if (hit && hit.expires > now) return hit.ok;
    if (budget <= 0) return null;
    budget--;
    const ok = await lookups.reverseDns(ip, domains);
    if (dnsCache.size >= MAX_DNS_ENTRIES) dnsCache.clear();
    dnsCache.set(key, { ok, expires: now + (ok === null ? DNS_UNKNOWN_TTL_MS : DNS_TTL_MS) });
    return ok;
  };

  const results = new Map<string, VerificationResult>();
  for (const [key, { crawler, ip }] of distinct) {
    results.set(key, await verifyCrawler(crawler, ip, { ranges: lookups.ranges, reverseDns: cachedDns }));
  }
  return results;
}

export function verdictFor(results: Map<string, VerificationResult>, crawlerId: string, ip: string | null): VerificationResult {
  return (ip && results.get(keyOf(crawlerId, ip))) || { verification: "unverified", method: null };
}
