// The engines AllSight can run (seeds ref.engines): the Release 1 trio (D6)
// and the two paid add-ons, off by default. Each provider has its own
// request builder and parser; extraction doesn't care which answered.

import { anthropicHaikuSearch, anthropicSonnetSearch } from "./anthropic/engine.ts";
import { openaiChatLatestSearch, openaiLunaSearch } from "./openai/engine.ts";
import { perplexitySonarSearch } from "./perplexity/engine.ts";
import type { Engine } from "./types.ts";

export const ENGINES: Record<string, Engine> = Object.fromEntries(
  [openaiLunaSearch, anthropicHaikuSearch, perplexitySonarSearch, openaiChatLatestSearch, anthropicSonnetSearch].map((engine) => [engine.spec.id, engine]),
);

/** What a new prompt runs on unless someone picks otherwise (D6): every engine that isn't an add-on. */
export const DEFAULT_ENGINE_IDS = Object.values(ENGINES)
  .filter((engine) => !engine.spec.addOn)
  .map((engine) => engine.spec.id);

export function getEngine(id: string): Engine {
  const engine = ENGINES[id];
  if (!engine) throw new Error(`Unknown engine "${id}". Known: ${Object.keys(ENGINES).join(", ")}.`);
  return engine;
}
