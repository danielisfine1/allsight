import assert from "node:assert/strict";
import { test } from "node:test";
import { CRAWLER_UAS, OTHER_UAS, humanRequest, request } from "../test/helpers.js";
import { detect, isSkippedPath, matchReferrer, matchUserAgent, matchUtmSource } from "./filter.js";

test("every AI crawler's real user agent matches, named by its registry token", () => {
  for (const [token, ua] of Object.entries(CRAWLER_UAS)) assert.equal(matchUserAgent(ua), token, ua);
});

test("people and bots AllSight doesn't count don't match", () => {
  for (const ua of Object.values(OTHER_UAS)) assert.equal(matchUserAgent(ua), null, ua);
  assert.equal(matchUserAgent(""), null);
  assert.equal(matchUserAgent(null), null);
});

test("tokens match in any case, as whole tokens only", () => {
  assert.equal(matchUserAgent("mozilla/5.0 (compatible; gptbot/1.2)"), "GPTBot");
  assert.equal(matchUserAgent("Googlebot-Image/1.0"), null);
  assert.equal(matchUserAgent("NotClaudeBot/1.0"), null);
  assert.equal(matchUserAgent("Claude-User-Agent-Test"), null);
  // Google-NotebookLM is the former name of Google-GeminiNotebook; both count.
  assert.equal(matchUserAgent("Mozilla/5.0 (compatible; Google-NotebookLM)"), "Google-NotebookLM");
});

test("AI assistant referrers match by host, subdomains and app referrers included", () => {
  assert.equal(matchReferrer("https://chatgpt.com/"), "chatgpt.com");
  assert.equal(matchReferrer("https://www.perplexity.ai/search/how-to-x"), "perplexity.ai");
  assert.equal(matchReferrer("https://gemini.google.com/app/abc"), "gemini.google.com");
  assert.equal(matchReferrer("https://copilot.microsoft.com/chats/xyz"), "copilot.microsoft.com");
  assert.equal(matchReferrer("https://CLAUDE.AI:443/chat"), "claude.ai");
  assert.equal(matchReferrer("android-app://com.openai.chatgpt/"), "com.openai.chatgpt");
  assert.equal(matchReferrer("https://chat.mistral.ai?x=1"), "chat.mistral.ai");
});

test("other referrers don't match, lookalike hosts included", () => {
  for (const referer of [
    "https://www.google.com/",
    "https://example.com/blog",
    "https://notchatgpt.com/",
    "https://chatgpt.com.evil.example/",
    "https://bing.com/search?q=chatgpt.com",
    "chatgpt.com",
    "",
  ]) {
    assert.equal(matchReferrer(referer), null, referer);
  }
  assert.equal(matchReferrer(null), null);
});

test("utm_source matches AI assistants as a whole value, in any case", () => {
  assert.equal(matchUtmSource("https://example.com/?utm_source=chatgpt.com"), "chatgpt.com");
  assert.equal(matchUtmSource("https://example.com/p?a=1&utm_source=ChatGPT.com&utm_medium=referral"), "chatgpt.com");
  assert.equal(matchUtmSource("https://example.com/?utm_source=perplexity#top"), "perplexity");
  assert.equal(matchUtmSource("https://example.com/?utm_source=chatgpt%2Ecom"), "chatgpt.com");
  assert.equal(matchUtmSource("https://example.com/?utm_source=%E0%A4%A"), null);
  assert.equal(matchUtmSource("https://example.com/?utm_source=newsletter"), null);
  assert.equal(matchUtmSource("https://example.com/?xutm_source=chatgpt.com"), null);
  assert.equal(matchUtmSource("https://example.com/?ref=chatgpt.com"), null);
  assert.equal(matchUtmSource("https://example.com/?utm_source=chatgpt.com.evil"), null);
});

test("detect: a crawler by user agent, else a visit from an AI assistant", () => {
  assert.deepEqual(detect(request("https://example.com/", { "user-agent": CRAWLER_UAS.ClaudeBot }), true), { kind: "crawler", rule: "ua:ClaudeBot" });
  assert.deepEqual(detect(humanRequest("https://example.com/", { referer: "https://chatgpt.com/" }), true), { kind: "ai_referral", rule: "ref:chatgpt.com" });
  assert.deepEqual(detect(humanRequest("https://example.com/?utm_source=chatgpt.com"), true), { kind: "ai_referral", rule: "utm:chatgpt.com" });
  assert.equal(detect(humanRequest(), true), null);
  assert.equal(detect(humanRequest("https://example.com/", { referer: "https://example.com/other" }), true), null);
});

test("detect: human visits are skipped when sendHumanReferrals is off", () => {
  assert.equal(detect(humanRequest("https://example.com/?utm_source=chatgpt.com"), false), null);
  assert.equal(detect(humanRequest("https://example.com/", { referer: "https://chatgpt.com/" }), false), null);
  assert.deepEqual(detect(request("https://example.com/", { "user-agent": CRAWLER_UAS.GPTBot }), false), { kind: "crawler", rule: "ua:GPTBot" });
});

test("detect: only the page itself counts as a visit, not its fetches or prefetches", () => {
  const url = "https://example.com/?utm_source=chatgpt.com";
  assert.notEqual(detect(humanRequest(url, { "sec-fetch-dest": "document" }), true), null);
  assert.equal(detect(humanRequest(url, { "sec-fetch-dest": "empty" }), true), null);
  assert.equal(detect(humanRequest(url, { "sec-fetch-dest": "image" }), true), null);
  assert.equal(detect(humanRequest(url, { "sec-purpose": "prefetch;prerender" }), true), null);
  assert.equal(detect(humanRequest(url, { purpose: "prefetch" }), true), null);
  assert.equal(detect(humanRequest(url, { "next-router-prefetch": "1" }), true), null);
});

test("Next's build output and images are skipped, robots.txt, sitemap.xml and llms.txt are not", () => {
  for (const path of ["/_next/static/chunks/main.js", "/_next/image", "/logo.png", "/a/b/photo.JPG", "/favicon.ico", "/fonts/x.woff2"]) {
    assert.equal(isSkippedPath(path), true, path);
  }
  for (const path of ["/", "/robots.txt", "/sitemap.xml", "/llms.txt", "/blog/post", "/api/data", "/_next/data/build/page.json", "/png"]) {
    assert.equal(isSkippedPath(path), false, path);
  }
});
