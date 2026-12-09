// The platforms the UI can name (lib/data/types.ts PlatformId, with a colour
// slot each in lib/data/catalog.ts). The crawler registry knows two more,
// duckduckgo and you, which the UI has no entry for yet: a breakdown folds
// them into "All others" when the request asks for it, and names them
// nowhere else, until PlatformId gains them (the handoff asks for that).

import type { PlatformId } from "./contract.ts";

export const UI_PLATFORMS = [
  "openai", "google", "anthropic", "perplexity", "microsoft", "meta", "apple", "bytedance", "amazon", "xai", "mistral", "deepseek", "common_crawl",
] as const satisfies readonly PlatformId[];

// Every PlatformId is listed (a compile error here means the UI added one).
type Missing = Exclude<PlatformId, (typeof UI_PLATFORMS)[number]>;
export const allListed: Missing extends never ? true : never = true;

const SET = new Set<string>(UI_PLATFORMS);

export const isUiPlatform = (platform: string): platform is PlatformId => SET.has(platform);
