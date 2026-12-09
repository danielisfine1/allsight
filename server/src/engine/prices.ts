// The dated list-price table runs are costed with (02 §8, 07 §2). Seeds
// ref.llm_prices later. A price change is a new table version; a run keeps the
// version it was costed with.

import type { Cost, Usage } from "./types.ts";

export const PRICE_TABLE_VERSION = "llm_prices@2026-10-20";

export type Price = {
  provider: string;
  model: string;
  /** USD per 1M tokens. */
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  /** USD per 1,000 search calls. */
  searchPer1k: number;
  /** Above this many input tokens the whole request is billed at the multipliers. */
  longContext: { aboveInputTokens: number; inputMultiplier: number; outputMultiplier: number } | null;
  sourceUrl: string;
  checkedOn: string;
};

export const PRICES: Price[] = [
  {
    provider: "openai",
    model: "gpt-6-luna",
    input: 0.1,
    cachedInput: 0.01,
    cacheWrite: 0.125,
    output: 0.5,
    // "$10.00 / 1k calls + Search content tokens billed at model rates."
    searchPer1k: 10,
    longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 },
    sourceUrl: "https://developers.openai.com/api/docs/models/gpt-6-luna ; https://developers.openai.com/api/docs/pricing",
    checkedOn: "2026-10-20",
  },
  {
    provider: "openai",
    model: "chat-latest",
    input: 5,
    cachedInput: 0.5,
    // No cache-write price listed: written tokens are billed as input.
    cacheWrite: 5,
    output: 30,
    // Non-reasoning model, the non-preview web_search tool: $10 / 1k calls, search content at model rates.
    searchPer1k: 10,
    longContext: null,
    sourceUrl: "https://developers.openai.com/api/docs/models/chat-latest ; https://developers.openai.com/api/docs/pricing",
    checkedOn: "2026-10-20",
  },
  {
    provider: "anthropic",
    model: "claude-haiku-5-5",
    input: 0.1,
    cachedInput: 0.01,
    // 5-minute cache writes.
    cacheWrite: 0.125,
    output: 0.5,
    // "$10 per 1,000 searches", plus search results as input tokens; failed searches aren't billed.
    searchPer1k: 10,
    // A prompt over 100,000 tokens (cache reads and writes included) pays $0.50 / $2.50: 5× both.
    longContext: { aboveInputTokens: 100_000, inputMultiplier: 5, outputMultiplier: 5 },
    sourceUrl: "https://platform.claude.com/docs/en/about-claude/pricing ; https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool",
    checkedOn: "2026-10-20",
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    input: 2,
    cachedInput: 0.1,
    cacheWrite: 2.5,
    output: 10,
    searchPer1k: 10,
    // The full 1M context at standard prices.
    longContext: null,
    sourceUrl: "https://platform.claude.com/docs/en/about-claude/pricing ; https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool",
    checkedOn: "2026-10-20",
  },
  {
    provider: "perplexity",
    model: "perplexity/sonar",
    input: 0.25,
    cachedInput: 0.0625,
    // No cache-write price listed: written tokens are billed as input.
    cacheWrite: 0.25,
    output: 2.5,
    // web_search with search_type "web": "$2.50 per 1,000 invocations".
    searchPer1k: 2.5,
    longContext: null,
    sourceUrl: "https://docs.perplexity.ai/docs/agent-api/models ; https://docs.perplexity.ai/docs/getting-started/pricing",
    checkedOn: "2026-10-20",
  },
];

export function findPrice(provider: string, model: string): Price | undefined {
  return PRICES.find((price) => price.provider === provider && price.model === model);
}

const usd = (value: number) => Math.round(value * 1e6) / 1e6;

/** Usage × list price. Cached and cache-write tokens are part of the input count. */
export function estimateCost(price: Price, usage: Usage): Cost {
  const long = price.longContext && usage.inputTokens > price.longContext.aboveInputTokens ? price.longContext : null;
  const inMul = long?.inputMultiplier ?? 1;
  const outMul = long?.outputMultiplier ?? 1;
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens);
  const components = {
    input: usd((uncached * price.input * inMul) / 1e6),
    cachedInput: usd((usage.cachedInputTokens * price.cachedInput * inMul) / 1e6),
    cacheWrite: usd((usage.cacheWriteTokens * price.cacheWrite * inMul) / 1e6),
    output: usd((usage.outputTokens * price.output * outMul) / 1e6),
    search: usd((usage.searchCalls * price.searchPer1k) / 1000),
  };
  const total = components.input + components.cachedInput + components.cacheWrite + components.output + components.search;
  return { usd: usd(total), priceTableVersion: PRICE_TABLE_VERSION, components, provenance: "estimated" };
}
