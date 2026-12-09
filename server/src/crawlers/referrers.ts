// The AI-referrer list: hosts of AI assistants whose links send people to a
// site, and the utm_source values they tag those links with (contract C4: a
// referral is attributed to a platform). Used to classify ai_referral events
// and cPanel archive lines; the collectors ship the same list so they can drop
// everything else before any network work (ingest-event-v1 §What a collector
// sends). A change here is a new REFERRERS_VERSION.
//
// Since October 2026 most ChatGPT clicks carry only utm_source=chatgpt.com
// (01 §3), so the UTM matters as much as the Referer. Google's AI Overviews
// and AI Mode send google.com like ordinary search, so they can't be told
// apart here; Grok inside x.com neither.

export const REFERRERS_VERSION = "referrers@2026-10-19";

export type AiReferrer = { platform: string; hosts: string[]; utmSources: string[] };

export const AI_REFERRERS: AiReferrer[] = [
  { platform: "openai", hosts: ["chatgpt.com", "chat.openai.com"], utmSources: ["chatgpt.com", "chatgpt", "openai"] },
  { platform: "perplexity", hosts: ["perplexity.ai", "perplexity.com"], utmSources: ["perplexity", "perplexity.ai"] },
  { platform: "anthropic", hosts: ["claude.ai"], utmSources: ["claude.ai", "claude"] },
  { platform: "google", hosts: ["gemini.google.com", "bard.google.com", "notebooklm.google.com", "aistudio.google.com"], utmSources: ["gemini", "gemini.google.com"] },
  { platform: "microsoft", hosts: ["copilot.microsoft.com", "copilot.cloud.microsoft", "edgeservices.bing.com"], utmSources: ["copilot", "copilot.microsoft.com"] },
  { platform: "meta", hosts: ["meta.ai"], utmSources: ["meta.ai"] },
  { platform: "mistral", hosts: ["chat.mistral.ai"], utmSources: ["mistral", "chat.mistral.ai"] },
  { platform: "deepseek", hosts: ["chat.deepseek.com"], utmSources: ["deepseek", "chat.deepseek.com"] },
  { platform: "xai", hosts: ["grok.com"], utmSources: ["grok", "grok.com"] },
  { platform: "you", hosts: ["you.com"], utmSources: ["you.com"] },
  { platform: "duckduckgo", hosts: ["duck.ai"], utmSources: ["duck.ai"] },
];

export type ReferrerMatch = { platform: string; via: "referer" | "utm"; value: string };

function hostOf(referer: string): string | null {
  try {
    return new URL(referer).hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    return null;
  }
}

/** The AI platform a Referer host belongs to: the host itself or a subdomain of a listed one. */
export function refererPlatform(referer: string | null | undefined): ReferrerMatch | null {
  const host = referer ? hostOf(referer) : null;
  if (!host) return null;
  for (const r of AI_REFERRERS) {
    if (r.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return { platform: r.platform, via: "referer", value: host };
  }
  return null;
}

/** The AI platform a utm_source value names, from a raw query string (no "?"). */
export function utmPlatform(query: string | null | undefined): ReferrerMatch | null {
  if (!query || !/utm_source=/i.test(query)) return null;
  let value: string | null = null;
  try {
    value = new URLSearchParams(query).get("utm_source");
  } catch {
    return null;
  }
  const source = value?.trim().toLowerCase();
  if (!source) return null;
  const found = AI_REFERRERS.find((r) => r.utmSources.includes(source));
  return found ? { platform: found.platform, via: "utm", value: source } : null;
}

/** Referer first, then utm_source: the AI platform that sent this visitor, or null. */
export function aiReferrer(referer: string | null | undefined, query: string | null | undefined): ReferrerMatch | null {
  return refererPlatform(referer) ?? utmPlatform(query);
}
