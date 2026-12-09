// User-agent strings as each operator publishes them (docs re-read
// 2026-10-19). Google and Bing write "Chrome/W.X.Y.Z" for the changing Chrome
// version; a real version is filled in. Anthropic publishes no full strings:
// its two are as observed in logs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyUserAgent, matchCrawler, userAgentTokens } from "./classify.ts";
import { CRAWLERS, PLATFORMS, REGISTRY_VERSION } from "./registry.ts";

const published: Array<[string, string, string]> = [
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot", "openai.gptbot", "training"],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot",
    "openai.oai-searchbot",
    "search_index",
  ],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; robots.txt; +https://openai.com/searchbot",
    "openai.oai-searchbot",
    "search_index",
  ],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot", "openai.chatgpt-user", "user_fetch"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)", "anthropic.claudebot", "training"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)", "anthropic.claude-user", "user_fetch"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)", "perplexity.perplexitybot", "search_index"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)", "perplexity.perplexity-user", "user_fetch"],
  [
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.122 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "google.googlebot",
    "search_index",
  ],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/141.0.7390.122 Safari/537.36", "google.googlebot", "search_index"],
  ["Googlebot/2.1 (+http://www.google.com/bot.html)", "google.googlebot", "search_index"],
  [
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.122 Mobile Safari/537.36 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)",
    "google.google-agent",
    "agent",
  ],
  [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36 (compatible; Google-GeminiNotebook; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-gemininotebook)",
    "google.google-gemininotebook",
    "user_fetch",
  ],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/141.0.7390.122 Safari/537.36", "microsoft.bingbot", "search_index"],
  ["Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)", "microsoft.bingbot", "search_index"],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)",
    "apple.applebot",
    "search_index",
  ],
  ["meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)", "meta.meta-externalagent", "training"],
  ["meta-externalfetcher/1.1", "meta.meta-externalfetcher", "user_fetch"],
  ["meta-webindexer/1.1", "meta.meta-webindexer", "search_index"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1) Chrome/141.0.7390.122 Safari/537.36", "amazon.amazonbot", "training"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amzn-SearchBot/0.1) Chrome/141.0.7390.122 Safari/537.36", "amazon.amzn-searchbot", "search_index"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amzn-User/0.1) Chrome/141.0.7390.122 Safari/537.36", "amazon.amzn-user", "user_fetch"],
  ["CCBot/2.0 (https://commoncrawl.org/faq/)", "common_crawl.ccbot", "training"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-User/1.0; +https://docs.mistral.ai/robots)", "mistral.mistralai-user", "user_fetch"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-Index/1.0; +https://docs.mistral.ai/robots)", "mistral.mistralai-index", "search_index"],
  ["DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)", "duckduckgo.duckassistbot", "user_fetch"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; YouBot/1.0; +https://docs.you.com/youbot; env:prod) Chrome/141.0.7390.122 Safari/537.36", "you.youbot", "search_index"],
];

test("published user agents classify to their crawler and purpose, unverified", () => {
  for (const [ua, crawlerId, purpose] of published) {
    const c = classifyUserAgent(ua);
    assert.equal(c?.crawlerId, crawlerId, ua);
    assert.equal(c?.purpose, purpose, ua);
    assert.equal(c?.verification, "unverified");
    assert.equal(c?.registryVersion, REGISTRY_VERSION);
  }
});

test("not crawlers we track: people, ad and preview bots, other Google crawlers", () => {
  for (const ua of [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-AdsBot/1.0; +https://openai.com/adsbot",
    "Googlebot-Image/1.0",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GoogleOther) Chrome/141.0.7390.122 Safari/537.36",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "MyGPTBotClone/1.0",
    "",
  ]) {
    assert.equal(classifyUserAgent(ua), null, ua);
  }
  assert.equal(classifyUserAgent(null), null);
});

test("matching is case-insensitive on whole tokens", () => {
  assert.equal(matchCrawler("mozilla/5.0 (compatible; gptbot/1.2)")?.id, "openai.gptbot");
  assert.equal(matchCrawler("Mozilla/5.0 (compatible; Google-NotebookLM)")?.id, "google.google-gemininotebook");
});

test("the registry is consistent", () => {
  const ids = new Set<string>();
  const platformIds = new Set(PLATFORMS.map((p) => p.id));
  for (const crawler of CRAWLERS) {
    assert.ok(!ids.has(crawler.id), `duplicate ${crawler.id}`);
    ids.add(crawler.id);
    assert.equal(crawler.id, `${crawler.platform}.${crawler.token.toLowerCase()}`);
    assert.ok(platformIds.has(crawler.platform), crawler.id);
    for (const url of [...crawler.verification.ipRanges, crawler.docUrl ?? "https://"]) assert.match(url, /^https:\/\//);
    // robots.txt-only tokens have nothing to verify.
    if (crawler.uaTokens.length === 0) assert.deepEqual(crawler.verification, { ipRanges: [], reverseDns: [] });
    // Every token classifies to its own crawler: none shadows another.
    for (const token of crawler.uaTokens) assert.equal(matchCrawler(`Mozilla/5.0 (compatible; ${token}/1.0)`)?.id, crawler.id, token);
  }
  assert.ok(userAgentTokens().includes("GPTBot"));
  assert.ok(!userAgentTokens().includes("Google-Extended"));
});
