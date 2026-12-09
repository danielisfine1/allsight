// The engines a site is tested on (D3, D6; 08 §1.1): three that run, and the
// two shown greyed with their reason. Cost per run is an estimate from the
// providers' list prices (search call + tokens), like run_cost (contract §6A).

import type { Engine, PlatformId } from "../types";

export const ENGINES: Engine[] = [
  { id: "openai.luna.search", platform: "openai", label: "ChatGPT · GPT-6 Luna · web search", status: "active" },
  { id: "anthropic.haiku.search", platform: "anthropic", label: "Claude · Haiku 5.5 · web search", status: "active" },
  { id: "perplexity.sonar.search", platform: "perplexity", label: "Perplexity · Sonar", status: "active" },
  {
    id: "microsoft.copilot",
    platform: "microsoft",
    label: "Copilot",
    status: "no_api",
    note: "Copilot: no API. Bing's AI Performance report can be imported as a CSV in a later release.",
  },
];

/** The engine each tested platform runs on. */
export const PLATFORM_ENGINES: Partial<Record<PlatformId, string>> = {
  openai: "openai.luna.search",
  anthropic: "anthropic.haiku.search",
  perplexity: "perplexity.sonar.search",
};

export const ENGINE_DETAILS: Record<string, { short: string; provider: string; model: string; modelReported: string; costUsd: number }> = {
  "openai.luna.search": { short: "ChatGPT", provider: "OpenAI", model: "GPT-6 Luna, web search tool", modelReported: "gpt-6-luna-2026-09-12", costUsd: 0.014 },
  "anthropic.haiku.search": { short: "Claude", provider: "Anthropic", model: "Claude Haiku 5.5, web search tool", modelReported: "claude-haiku-5-5-20260901", costUsd: 0.019 },
  "perplexity.sonar.search": { short: "Perplexity", provider: "Perplexity", model: "Sonar (Agent API)", modelReported: "sonar", costUsd: 0.008 },
};

export function engineOf(id: string): Engine | undefined {
  return ENGINES.find((e) => e.id === id);
}

export function platformOfEngine(id: string): PlatformId | undefined {
  return ENGINES.find((e) => e.id === id)?.platform;
}
