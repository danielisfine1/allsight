// User-agent classification (01 §2.1). Matches the registry's UA tokens as
// whole tokens, case-insensitively: "Googlebot" in "Googlebot/2.1" but not in
// "Googlebot-Image/1.0". When two tokens match, the longer one wins. A UA alone
// proves nothing, so every classification starts `unverified`; verify.ts
// upgrades it with the operator's IP ranges or reverse DNS.

import { CRAWLERS, REGISTRY_VERSION, type Crawler, type Purpose } from "./registry.ts";

export type Verification = "verified" | "unverified" | "failed";

export type Classification = {
  crawlerId: string;
  platform: string;
  token: string;
  purpose: Purpose;
  verification: Verification;
  registryVersion: string;
};

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

const MATCHERS = CRAWLERS.flatMap((crawler) =>
  crawler.uaTokens.map((token) => ({
    crawler,
    token,
    regex: new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(token)}(?![A-Za-z0-9_-])`, "i"),
  })),
).sort((a, b) => b.token.length - a.token.length);

/** The registry crawler a user agent claims to be, or null (not a known crawler). */
export function matchCrawler(userAgent: string | null | undefined): Crawler | null {
  if (!userAgent) return null;
  return MATCHERS.find((m) => m.regex.test(userAgent))?.crawler ?? null;
}

export function classifyUserAgent(userAgent: string | null | undefined): Classification | null {
  const crawler = matchCrawler(userAgent);
  if (!crawler) return null;
  return {
    crawlerId: crawler.id,
    platform: crawler.platform,
    token: crawler.token,
    purpose: crawler.purpose,
    verification: "unverified",
    registryVersion: REGISTRY_VERSION,
  };
}

/** Every UA token in the registry, e.g. to filter a provider's query to AI crawlers. */
export function userAgentTokens(): string[] {
  return CRAWLERS.flatMap((crawler) => crawler.uaTokens);
}
