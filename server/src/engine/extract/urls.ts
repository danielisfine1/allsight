// URLs in answers: the site-independent url_norm@1 key for cited and retrieved
// URLs. There is one url_norm@1, in ../../url-norm.ts; this adapts its result
// to what extraction needs, so a cited URL's key is the key of its Page. The
// per-site options (kept parameters, trailing slash, case, www merging into the
// primary host) apply when a URL is matched to a Page.
//
// The raw URL is always stored as given; this only derives a key from it.

import type { AnalysisProfile } from "./profile.ts";
import { normalizeUrl as urlNorm, UrlNormError, URL_NORM_VERSION } from "../../url-norm.ts";

export { URL_NORM_VERSION };

export type NormalizedUrl = {
  /** host + path: the comparison key. */
  key: string;
  scheme: string;
  host: string;
  path: string;
  /** Tracking parameters found (utm_source=chatgpt.com and the like). */
  tracking: Record<string, string>;
  citedPassage: string | null;
};

export function normalizeUrl(raw: string): NormalizedUrl | null {
  try {
    const url = urlNorm(raw);
    const tracking: Record<string, string> = {};
    for (const [name, value] of url.tracking) tracking[name.toLowerCase()] = value;
    return { key: url.key, scheme: url.scheme, host: url.host, path: url.path, tracking, citedPassage: url.textFragment };
  } catch (error) {
    if (error instanceof UrlNormError) return null;
    throw error;
  }
}

export type Owner = { owner: "own" | "competitor" | "third_party"; competitorId: string | null };

const bare = (host: string) => host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");

/** own: one of the site's hosts (www = apex); competitor: a competitor domain or its subdomain. */
export function classifyOwner(host: string, profile: AnalysisProfile): Owner {
  const target = bare(host.replace(/:\d+$/, ""));
  if (profile.siteHosts.some((siteHost) => bare(siteHost) === target)) return { owner: "own", competitorId: null };
  for (const competitor of profile.competitors) {
    for (const domain of competitor.domains) {
      const d = bare(domain);
      if (d && (target === d || target.endsWith(`.${d}`))) return { owner: "competitor", competitorId: competitor.id };
    }
  }
  return { owner: "third_party", competitorId: null };
}
