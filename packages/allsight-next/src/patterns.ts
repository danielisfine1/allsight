// What the library looks for. The user-agent tokens are every uaTokens entry
// in AllSight's crawler registry (server/src/crawlers/registry.ts, version
// crawlers@2026-10-19); patterns.test.ts fails when they drift. AllSight
// re-classifies and verifies every event on arrival, so this list only has to
// be generous enough not to miss anything the server would count.
//
// The referrer hosts and utm_source values are the AI assistants that send
// visitors (backend/01 §3): ChatGPT now mostly sends only utm_source, Gemini
// and Copilot send a referrer, Claude's apps send neither. The server has no
// AI-referrer registry yet; when it gets one, this list follows it.

export const REGISTRY_VERSION = "crawlers@2026-10-19";

export const AI_USER_AGENT_TOKENS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
  "Googlebot",
  "Google-CloudVertexBot",
  "Google-Agent",
  "Google-GeminiNotebook",
  "Google-NotebookLM",
  "bingbot",
  "Applebot",
  "meta-externalagent",
  "meta-webindexer",
  "meta-externalfetcher",
  "Amazonbot",
  "Amzn-SearchBot",
  "Amzn-User",
  "Bytespider",
  "MistralAI-User",
  "MistralAI-Index",
  "MistralAI-Training",
  "DuckAssistBot",
  "YouBot",
  "CCBot",
];

/** Referrer hosts of AI assistants; a subdomain matches too (www.perplexity.ai). Android apps send android-app://<package>. */
export const AI_REFERRER_HOSTS = [
  "chatgpt.com",
  "chat.openai.com",
  "com.openai.chatgpt",
  "perplexity.ai",
  "ai.perplexity.app.android",
  "gemini.google.com",
  "bard.google.com",
  "notebooklm.google.com",
  "com.google.android.apps.bard",
  "copilot.microsoft.com",
  "copilot.cloud.microsoft",
  "claude.ai",
  "chat.mistral.ai",
  "meta.ai",
  "duck.ai",
  "you.com",
  "grok.com",
  "chat.deepseek.com",
];

/** utm_source values (compared in lower case) that mark a visit from an AI assistant. */
export const AI_UTM_SOURCES = [
  ...AI_REFERRER_HOSTS,
  "chatgpt",
  "openai",
  "perplexity",
  "gemini",
  "copilot",
  "claude",
  "mistral",
  "grok",
  "deepseek",
];
