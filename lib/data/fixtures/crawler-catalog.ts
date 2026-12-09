// The crawlers the fixtures see, as the server's registry describes them
// (server/src/crawlers/registry.ts, crawlers@2026-10-19), and how each
// platform's requests split across its crawlers.

import type { Crawler, PlatformId } from "../types";

const c = (
  id: string,
  token: string,
  purpose: Crawler["purpose"],
  robots: Crawler["robots"],
  verificationMethod: Crawler["verificationMethod"],
  docUrl: string | null,
  tokenOnly?: boolean,
): Crawler => ({ id, platform: id.split(".")[0] as PlatformId, token, purpose, robots, verificationMethod, docUrl, ...(tokenOnly ? { tokenOnly } : {}) });

const OPENAI = "https://developers.openai.com/api/docs/bots";
const ANTHROPIC = "https://support.claude.com/en/articles/8896518";
const PERPLEXITY = "https://docs.perplexity.ai/docs/resources/perplexity-crawlers";
const GOOGLE = "https://developers.google.com/crawling/docs/crawlers-fetchers/";

export const CRAWLERS: Crawler[] = [
  c("openai.gptbot", "GPTBot", "training", "honours", "ip_ranges", OPENAI),
  c("openai.oai-searchbot", "OAI-SearchBot", "search_index", "honours", "ip_ranges", OPENAI),
  c("openai.chatgpt-user", "ChatGPT-User", "user_fetch", "may_ignore", "ip_ranges", OPENAI),
  c("google.googlebot", "Googlebot", "search_index", "honours", "reverse_dns", GOOGLE),
  c("google.google-cloudvertexbot", "Google-CloudVertexBot", "search_index", "honours", "reverse_dns", GOOGLE),
  c("google.google-agent", "Google-Agent", "agent", "may_ignore", "reverse_dns", GOOGLE),
  c("google.google-extended", "Google-Extended", "training", "honours", "none", GOOGLE, true),
  c("anthropic.claudebot", "ClaudeBot", "training", "honours", "ip_ranges", ANTHROPIC),
  c("anthropic.claude-searchbot", "Claude-SearchBot", "search_index", "honours", "ip_ranges", ANTHROPIC),
  c("anthropic.claude-user", "Claude-User", "user_fetch", "honours", "ip_ranges", ANTHROPIC),
  c("perplexity.perplexitybot", "PerplexityBot", "search_index", "honours", "ip_ranges", PERPLEXITY),
  c("perplexity.perplexity-user", "Perplexity-User", "user_fetch", "may_ignore", "ip_ranges", PERPLEXITY),
  c("microsoft.bingbot", "bingbot", "search_index", "honours", "reverse_dns", "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0"),
  c("meta.meta-externalagent", "meta-externalagent", "training", "unstated", "none", "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers"),
  c("meta.meta-externalfetcher", "meta-externalfetcher", "user_fetch", "may_ignore", "none", "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers"),
  c("apple.applebot", "Applebot", "search_index", "honours", "reverse_dns", "https://support.apple.com/en-us/119829"),
  c("apple.applebot-extended", "Applebot-Extended", "training", "honours", "none", "https://support.apple.com/en-us/119829", true),
  c("bytedance.bytespider", "Bytespider", "training", "unstated", "none", null),
  c("amazon.amazonbot", "Amazonbot", "training", "honours", "reverse_dns", "https://developer.amazon.com/amazonbot"),
  c("amazon.amzn-searchbot", "Amzn-SearchBot", "search_index", "honours", "reverse_dns", "https://developer.amazon.com/amazonbot"),
  c("common_crawl.ccbot", "CCBot", "training", "honours", "ip_ranges", "https://commoncrawl.org/ccbot"),
];

/** Each platform's crawler requests, split across its crawlers (fixed shares). */
export const CRAWLER_SPLIT: Partial<Record<PlatformId, { crawler: string; share: number }[]>> = {
  openai: [
    { crawler: "openai.gptbot", share: 0.52 },
    { crawler: "openai.oai-searchbot", share: 0.33 },
    { crawler: "openai.chatgpt-user", share: 0.15 },
  ],
  google: [
    { crawler: "google.googlebot", share: 0.8 },
    { crawler: "google.google-cloudvertexbot", share: 0.12 },
    { crawler: "google.google-agent", share: 0.08 },
  ],
  anthropic: [
    { crawler: "anthropic.claudebot", share: 0.62 },
    { crawler: "anthropic.claude-searchbot", share: 0.26 },
    { crawler: "anthropic.claude-user", share: 0.12 },
  ],
  perplexity: [
    { crawler: "perplexity.perplexitybot", share: 0.8 },
    { crawler: "perplexity.perplexity-user", share: 0.2 },
  ],
  microsoft: [{ crawler: "microsoft.bingbot", share: 1 }],
  meta: [
    { crawler: "meta.meta-externalagent", share: 0.85 },
    { crawler: "meta.meta-externalfetcher", share: 0.15 },
  ],
  apple: [{ crawler: "apple.applebot", share: 1 }],
  bytedance: [{ crawler: "bytedance.bytespider", share: 1 }],
  amazon: [
    { crawler: "amazon.amazonbot", share: 0.8 },
    { crawler: "amazon.amzn-searchbot", share: 0.2 },
  ],
  common_crawl: [{ crawler: "common_crawl.ccbot", share: 1 }],
};

export function crawlerOf(id: string): Crawler | undefined {
  return CRAWLERS.find((x) => x.id === id);
}

export function shareOf(id: string): number {
  const crawler = crawlerOf(id);
  return CRAWLER_SPLIT[crawler?.platform as PlatformId]?.find((s) => s.crawler === id)?.share ?? 0;
}
