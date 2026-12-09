// The crawler registry (04 §5.1 ref.platforms, ref.crawlers): every AI crawler,
// fetcher and agent we recognise, plus the search crawlers whose index feeds AI
// answers (Googlebot for AI Overviews, bingbot for Copilot, Applebot). Seeded
// from each operator's own documentation, re-read on 2026-10-19; the docUrl on
// each entry is the page it came from. A change to this data is a new
// REGISTRY_VERSION, so classifications can say which list they used.
//
// Purpose (contract C4): training, search_index, user_fetch (fetched when a
// person asks), agent (acts in a browser for a person).
// robots: what the operator says about robots.txt. User-triggered fetchers
// often ignore it by their own docs, so a disallowed hit by them is not
// misbehaviour (01 §2.1). "unstated" = the docs imply but don't say.
//
// Left out on purpose: ad and preview bots (OAI-AdsBot, adidxbot,
// MicrosoftPreview, facebookexternalhit, meta-externalads, AdsBot-Google),
// GoogleOther (internal R&D), and agents that present a plain Chrome user agent
// (ChatGPT agent, Comet): those need Web Bot Auth signatures, not a UA match.
// xAI, DeepSeek and Cohere publish no crawler docs at all.

export const REGISTRY_VERSION = "crawlers@2026-10-19";

export type Purpose = "training" | "search_index" | "user_fetch" | "agent";

export type Platform = { id: string; name: string };

export type Crawler = {
  /** Stable id: "<platform>.<token in lower case>". */
  id: string;
  platform: string;
  /** The robots.txt token, as the operator writes it. */
  token: string;
  /** Tokens that identify it in a User-Agent header. Empty: a robots.txt token only, never seen in logs. */
  uaTokens: string[];
  purpose: Purpose;
  robots: "honours" | "may_ignore" | "unstated";
  verification: {
    /** Published IP-range files (Googlebot-style JSON). */
    ipRanges: string[];
    /** Hostname suffixes for reverse DNS + forward confirmation. */
    reverseDns: string[];
  };
  /** The operator's page; null when the operator publishes none. */
  docUrl: string | null;
  notes?: string;
};

export const PLATFORMS: Platform[] = [
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
  { id: "perplexity", name: "Perplexity" },
  { id: "google", name: "Google" },
  { id: "microsoft", name: "Microsoft" },
  { id: "apple", name: "Apple" },
  { id: "meta", name: "Meta" },
  { id: "amazon", name: "Amazon" },
  { id: "bytedance", name: "ByteDance" },
  { id: "mistral", name: "Mistral" },
  { id: "duckduckgo", name: "DuckDuckGo" },
  { id: "you", name: "You.com" },
  { id: "common_crawl", name: "Common Crawl" },
];

const OPENAI_DOC = "https://developers.openai.com/api/docs/bots";
const ANTHROPIC_DOC = "https://support.claude.com/en/articles/8896518";
const ANTHROPIC_RANGES = ["https://claude.com/crawling/bots.json"];
const PERPLEXITY_DOC = "https://docs.perplexity.ai/docs/resources/perplexity-crawlers";
const GOOGLE_DOCS = "https://developers.google.com/crawling/docs/crawlers-fetchers/";
const GOOGLE_RANGES = "https://developers.google.com/static/crawling/ipranges/";
const META_DOC = "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers";
const AMAZON_DOC = "https://developer.amazon.com/amazonbot";
const MISTRAL_DOC = "https://docs.mistral.ai/robots";

const none = { ipRanges: [], reverseDns: [] };

export const CRAWLERS: Crawler[] = [
  // OpenAI. One range file per bot; no reverse DNS.
  {
    id: "openai.gptbot",
    platform: "openai",
    token: "GPTBot",
    uaTokens: ["GPTBot"],
    purpose: "training",
    robots: "honours",
    verification: { ipRanges: ["https://openai.com/gptbot.json"], reverseDns: [] },
    docUrl: OPENAI_DOC,
  },
  {
    id: "openai.oai-searchbot",
    platform: "openai",
    token: "OAI-SearchBot",
    uaTokens: ["OAI-SearchBot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: ["https://openai.com/searchbot.json"], reverseDns: [] },
    docUrl: OPENAI_DOC,
  },
  {
    id: "openai.chatgpt-user",
    platform: "openai",
    token: "ChatGPT-User",
    uaTokens: ["ChatGPT-User"],
    purpose: "user_fetch",
    robots: "may_ignore",
    verification: { ipRanges: ["https://openai.com/chatgpt-user.json"], reverseDns: [] },
    docUrl: OPENAI_DOC,
  },

  // Anthropic. One range file for all its bots; it publishes no full UA strings.
  {
    id: "anthropic.claudebot",
    platform: "anthropic",
    token: "ClaudeBot",
    uaTokens: ["ClaudeBot"],
    purpose: "training",
    robots: "honours",
    verification: { ipRanges: ANTHROPIC_RANGES, reverseDns: [] },
    docUrl: ANTHROPIC_DOC,
  },
  {
    id: "anthropic.claude-searchbot",
    platform: "anthropic",
    token: "Claude-SearchBot",
    uaTokens: ["Claude-SearchBot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: ANTHROPIC_RANGES, reverseDns: [] },
    docUrl: ANTHROPIC_DOC,
  },
  {
    id: "anthropic.claude-user",
    platform: "anthropic",
    token: "Claude-User",
    uaTokens: ["Claude-User"],
    purpose: "user_fetch",
    robots: "honours",
    verification: { ipRanges: ANTHROPIC_RANGES, reverseDns: [] },
    docUrl: ANTHROPIC_DOC,
  },

  // Perplexity. The bot list was last updated 2025-02-07.
  {
    id: "perplexity.perplexitybot",
    platform: "perplexity",
    token: "PerplexityBot",
    uaTokens: ["PerplexityBot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: ["https://www.perplexity.com/perplexitybot.json"], reverseDns: [] },
    docUrl: PERPLEXITY_DOC,
  },
  {
    id: "perplexity.perplexity-user",
    platform: "perplexity",
    token: "Perplexity-User",
    uaTokens: ["Perplexity-User"],
    purpose: "user_fetch",
    robots: "may_ignore",
    verification: { ipRanges: ["https://www.perplexity.com/perplexity-user.json"], reverseDns: [] },
    docUrl: PERPLEXITY_DOC,
  },

  // Google. Range files moved to /static/crawling/ipranges/ in 2026.
  {
    id: "google.googlebot",
    platform: "google",
    token: "Googlebot",
    uaTokens: ["Googlebot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: [`${GOOGLE_RANGES}common-crawlers.json`], reverseDns: ["googlebot.com", "google.com"] },
    docUrl: `${GOOGLE_DOCS}google-common-crawlers`,
    notes: "Also the crawler behind AI Overviews and AI Mode, which follow Googlebot's rules, not Google-Extended.",
  },
  {
    id: "google.google-cloudvertexbot",
    platform: "google",
    token: "Google-CloudVertexBot",
    uaTokens: ["Google-CloudVertexBot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: [`${GOOGLE_RANGES}common-crawlers.json`], reverseDns: ["googlebot.com", "google.com"] },
    docUrl: `${GOOGLE_DOCS}google-common-crawlers`,
    notes: "Crawls a site at its owner's request to build Vertex AI agents.",
  },
  {
    id: "google.google-extended",
    platform: "google",
    token: "Google-Extended",
    uaTokens: [],
    purpose: "training",
    robots: "honours",
    verification: none,
    docUrl: `${GOOGLE_DOCS}google-common-crawlers`,
    notes: "robots.txt control token only (Gemini training and grounding); it has no user agent.",
  },
  {
    id: "google.google-agent",
    platform: "google",
    token: "Google-Agent",
    uaTokens: ["Google-Agent"],
    purpose: "agent",
    robots: "may_ignore",
    verification: { ipRanges: [`${GOOGLE_RANGES}user-triggered-agents.json`], reverseDns: ["gae.googleusercontent.com", "google.com"] },
    docUrl: `${GOOGLE_DOCS}google-user-triggered-fetchers`,
  },
  {
    id: "google.google-gemininotebook",
    platform: "google",
    token: "Google-GeminiNotebook",
    uaTokens: ["Google-GeminiNotebook", "Google-NotebookLM"],
    purpose: "user_fetch",
    robots: "may_ignore",
    verification: {
      ipRanges: [`${GOOGLE_RANGES}user-triggered-fetchers-google.json`, `${GOOGLE_RANGES}user-triggered-fetchers.json`],
      reverseDns: ["gae.googleusercontent.com", "google.com"],
    },
    docUrl: `${GOOGLE_DOCS}google-user-triggered-fetchers`,
    notes: "Google-NotebookLM is the former token, supported until August 2026.",
  },

  // Microsoft. Copilot has no crawler of its own; Bing's index grounds it.
  {
    id: "microsoft.bingbot",
    platform: "microsoft",
    token: "bingbot",
    uaTokens: ["bingbot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: ["https://www.bing.com/toolbox/bingbot.json"], reverseDns: ["search.msn.com"] },
    docUrl: "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0",
    notes: "The range file was last updated 2024-01-03; reverse DNS is the reliable check.",
  },

  // Apple.
  {
    id: "apple.applebot",
    platform: "apple",
    token: "Applebot",
    uaTokens: ["Applebot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: ["https://search.developer.apple.com/applebot.json"], reverseDns: ["applebot.apple.com"] },
    docUrl: "https://support.apple.com/en-us/119829",
    notes: "Apple says the data may also help train its models; Applebot-Extended is the opt-out.",
  },
  {
    id: "apple.applebot-extended",
    platform: "apple",
    token: "Applebot-Extended",
    uaTokens: [],
    purpose: "training",
    robots: "honours",
    verification: none,
    docUrl: "https://support.apple.com/en-us/119829",
    notes: "robots.txt control token only; it has no user agent.",
  },

  // Meta publishes no IP ranges and no reverse DNS: claims can't be verified.
  {
    id: "meta.meta-externalagent",
    platform: "meta",
    token: "meta-externalagent",
    uaTokens: ["meta-externalagent"],
    purpose: "training",
    robots: "unstated",
    verification: none,
    docUrl: META_DOC,
  },
  {
    id: "meta.meta-webindexer",
    platform: "meta",
    token: "meta-webindexer",
    uaTokens: ["meta-webindexer"],
    purpose: "search_index",
    robots: "unstated",
    verification: none,
    docUrl: META_DOC,
  },
  {
    id: "meta.meta-externalfetcher",
    platform: "meta",
    token: "meta-externalfetcher",
    uaTokens: ["meta-externalfetcher"],
    purpose: "user_fetch",
    robots: "may_ignore",
    verification: none,
    docUrl: META_DOC,
  },

  // Amazon publishes its IP lists as HTML pages, not JSON files, so they aren't loaded here.
  {
    id: "amazon.amazonbot",
    platform: "amazon",
    token: "Amazonbot",
    uaTokens: ["Amazonbot"],
    purpose: "training",
    robots: "honours",
    verification: none,
    docUrl: AMAZON_DOC,
  },
  {
    id: "amazon.amzn-searchbot",
    platform: "amazon",
    token: "Amzn-SearchBot",
    uaTokens: ["Amzn-SearchBot"],
    purpose: "search_index",
    robots: "honours",
    verification: none,
    docUrl: AMAZON_DOC,
  },
  {
    id: "amazon.amzn-user",
    platform: "amazon",
    token: "Amzn-User",
    uaTokens: ["Amzn-User"],
    purpose: "user_fetch",
    robots: "may_ignore",
    verification: none,
    docUrl: AMAZON_DOC,
  },

  // ByteDance publishes nothing; the token is from public observation.
  {
    id: "bytedance.bytespider",
    platform: "bytedance",
    token: "Bytespider",
    uaTokens: ["Bytespider"],
    purpose: "training",
    robots: "unstated",
    verification: none,
    docUrl: null,
    notes: "No operator documentation: a claim we can never verify.",
  },

  // Mistral. robots.txt compliance is implied by the docs, not stated.
  {
    id: "mistral.mistralai-user",
    platform: "mistral",
    token: "MistralAI-User",
    uaTokens: ["MistralAI-User"],
    purpose: "user_fetch",
    robots: "unstated",
    verification: { ipRanges: ["https://mistral.ai/mistralai-user-ips.json"], reverseDns: [] },
    docUrl: MISTRAL_DOC,
  },
  {
    id: "mistral.mistralai-index",
    platform: "mistral",
    token: "MistralAI-Index",
    uaTokens: ["MistralAI-Index"],
    purpose: "search_index",
    robots: "unstated",
    verification: { ipRanges: ["https://mistral.ai/mistralai-index-ips.json"], reverseDns: [] },
    docUrl: MISTRAL_DOC,
  },
  {
    id: "mistral.mistralai-training",
    platform: "mistral",
    token: "MistralAI-Training",
    uaTokens: ["MistralAI-Training"],
    purpose: "training",
    robots: "unstated",
    verification: none,
    docUrl: MISTRAL_DOC,
  },

  // DuckDuckGo fetches pages while composing AI-assisted answers; not for training.
  {
    id: "duckduckgo.duckassistbot",
    platform: "duckduckgo",
    token: "DuckAssistBot",
    uaTokens: ["DuckAssistBot"],
    purpose: "user_fetch",
    robots: "honours",
    verification: { ipRanges: ["https://duckduckgo.com/duckassistbot.json"], reverseDns: [] },
    docUrl: "https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot",
  },

  // You.com signs its requests (Web Bot Auth); its one range is published as text.
  {
    id: "you.youbot",
    platform: "you",
    token: "YouBot",
    uaTokens: ["YouBot"],
    purpose: "search_index",
    robots: "honours",
    verification: { ipRanges: [], reverseDns: ["search.you.com"] },
    docUrl: "https://you.com/docs/youbot.md",
  },

  // Common Crawl's corpus is a common source of training data.
  {
    id: "common_crawl.ccbot",
    platform: "common_crawl",
    token: "CCBot",
    uaTokens: ["CCBot"],
    purpose: "training",
    robots: "honours",
    verification: { ipRanges: ["https://index.commoncrawl.org/ccbot.json"], reverseDns: ["crawl.commoncrawl.org"] },
    docUrl: "https://commoncrawl.org/ccbot",
  },
];

export function getCrawler(id: string): Crawler | undefined {
  return CRAWLERS.find((crawler) => crawler.id === id);
}
