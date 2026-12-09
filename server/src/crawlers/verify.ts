// Verifying a crawler claim (contract C8: verified / unverified / failed).
//
//   verified    the IP is in the operator's published ranges, or passes
//               reverse DNS + forward confirmation;
//   failed      the UA claims the crawler but the IP is outside its ranges
//               (or reverse DNS says no);
//   unverified  the operator publishes no way to check, or nothing was loaded.
//
// IP ranges are implemented. Reverse DNS is a hook: the caller passes a
// checker (with its own cache) when it has one; until then crawlers that
// publish only reverse DNS stay unverified. Stale range files (Bing's dates
// from 2024) are why reverse DNS, when available, decides before "failed".

import type { Verification } from "./classify.ts";
import type { IpRangeSet } from "./ip-ranges.ts";
import type { Crawler } from "./registry.ts";

export type VerificationResult = { verification: Verification; method: "ip_ranges" | "reverse_dns" | null };

/** The loaded range set for a file URL, valid on the request's day; undefined when not loaded. */
export type RangeLookup = (url: string) => IpRangeSet | undefined;

/** Reverse DNS + forward confirm: true / false, or null when it couldn't tell (timeout, no PTR). */
export type ReverseDnsCheck = (ip: string, domains: string[]) => Promise<boolean | null>;

export function verifyByIpRanges(crawler: Crawler, ip: string, ranges: RangeLookup): VerificationResult {
  const sets = crawler.verification.ipRanges.map(ranges).filter((set): set is IpRangeSet => set !== undefined);
  if (sets.length === 0) return { verification: "unverified", method: null };
  return sets.some((set) => set.contains(ip))
    ? { verification: "verified", method: "ip_ranges" }
    : { verification: "failed", method: "ip_ranges" };
}

export async function verifyCrawler(
  crawler: Crawler,
  ip: string | null | undefined,
  options: { ranges?: RangeLookup; reverseDns?: ReverseDnsCheck } = {},
): Promise<VerificationResult> {
  if (!ip) return { verification: "unverified", method: null };
  const byRanges = options.ranges ? verifyByIpRanges(crawler, ip, options.ranges) : { verification: "unverified" as const, method: null };
  if (byRanges.verification === "verified") return byRanges;
  const domains = crawler.verification.reverseDns;
  if (options.reverseDns && domains.length > 0) {
    const ok = await options.reverseDns(ip, domains);
    if (ok === true) return { verification: "verified", method: "reverse_dns" };
    if (ok === false) return { verification: "failed", method: "reverse_dns" };
  }
  return byRanges;
}
