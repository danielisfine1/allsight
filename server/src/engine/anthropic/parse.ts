// Parses a stored Anthropic Messages API body (web_search tool) into the
// common ParsedAnswer. Deterministic, and it never invents a URL: cited URLs
// come from web_search_result_location citations on text blocks, retrieved
// URLs from the web_search_tool_result blocks.
//
// Shapes, from https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
// (checked 2026-10-20):
//   content[]: { type: "text", text, citations?: [{ type: "web_search_result_location",
//                url, title, encrypted_index, cited_text }] }
//              { type: "server_tool_use", id, name: "web_search", input: { query } }
//              { type: "web_search_tool_result", tool_use_id,
//                content: [{ type: "web_search_result", url, title, encrypted_content, page_age }]
//                       | { type: "web_search_tool_result_error", error_code } }
//              { type: "thinking" | "redacted_thinking", … } (ignored)
//   stop_reason: end_turn | max_tokens | stop_sequence | pause_turn | refusal | tool_use
//   usage: { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens,
//            server_tool_use: { web_search_requests } }
// A search error comes back in-band with HTTP 200 (too_many_requests,
// unavailable, max_uses_exceeded, …): the errors are kept for the outcome.
//
// Anthropic has no character offsets: a citation belongs to the text block
// that carries it, so its span is that block's range in the answer, marked
// as prose (the cited sentence, not a marker). The answer is the text blocks
// in order; text separated by a search starts a new paragraph.

import type { CitedRef, RetrievedRef } from "../extract/citations.ts";
import type { ParsedAnswer, SearchInfo, Usage } from "../types.ts";

type Json = Record<string, unknown>;

const obj = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Text before and after a search is joined as two paragraphs. */
export const SEARCH_SEPARATOR = "\n\n";

export type AnthropicParsed = ParsedAnswer & {
  /** In-band search errors (error_code of each web_search_tool_result_error), in order. */
  searchErrors: string[];
};

export function parseAnthropicResponse(bodyText: string): AnthropicParsed {
  const body = obj(JSON.parse(bodyText));
  if (!body) throw new Error("The Anthropic response body is not a JSON object.");

  let text = "";
  let afterTool = false;
  const cited: CitedRef[] = [];
  const retrieved: RetrievedRef[] = [];
  const search: SearchInfo = { searched: false, searchCount: 0, toolCalls: 0, queries: [] };
  const searchErrors: string[] = [];
  let successfulSearches = 0;

  for (const entry of arr(body.content)) {
    const block = obj(entry);
    if (!block) continue;
    if (block.type === "text") {
      const blockText = str(block.text) ?? "";
      if (afterTool && text && blockText) text += SEARCH_SEPARATOR;
      if (blockText) afterTool = false;
      const start = text.length;
      text += blockText;
      for (const citation of arr(block.citations)) {
        const c = obj(citation);
        const url = str(c?.url);
        if (c?.type !== "web_search_result_location" || !url) continue;
        cited.push({
          url,
          title: str(c.title),
          start: blockText ? start : null,
          end: blockText ? text.length : null,
          prose: true,
          passage: str(c.cited_text)?.trim() || null,
        });
      }
    } else if (block.type === "server_tool_use" && block.name === "web_search") {
      afterTool = true;
      search.toolCalls += 1;
      const q = str(obj(block.input)?.query)?.trim();
      if (q && !search.queries.includes(q)) search.queries.push(q);
    } else if (block.type === "web_search_tool_result") {
      afterTool = true;
      const content = block.content;
      if (Array.isArray(content)) {
        // A search that ran, even with no results, is a search.
        successfulSearches += 1;
        search.searched = true;
        for (const result of content) {
          const r = obj(result);
          const url = str(r?.url);
          if (r?.type === "web_search_result" && url) retrieved.push({ url, title: str(r.title) });
        }
      } else {
        const code = str(obj(content)?.error_code);
        if (code) searchErrors.push(code);
      }
    }
  }

  const usage = obj(body.usage);
  const billed = obj(usage?.server_tool_use)?.web_search_requests;
  search.searchCount = typeof billed === "number" ? billed : successfulSearches;

  const stop = str(body.stop_reason);
  return {
    provider: "anthropic",
    providerResponseId: str(body.id),
    modelReported: str(body.model),
    providerStatus: stop,
    incompleteReason: stop === "max_tokens" || stop === "pause_turn" ? stop : null,
    text,
    refusal: stop === "refusal" ? text || "The model declined to answer." : null,
    cited,
    retrieved,
    search,
    usage: usage ? usageFrom(usage, search.searchCount) : null,
    searchErrors,
  };
}

/** Anthropic's input_tokens leave out cache reads and writes; ours include them (prices.ts). */
function usageFrom(usage: Json, searchCalls: number): Usage {
  const uncached = count(usage.input_tokens);
  const cachedInputTokens = count(usage.cache_read_input_tokens);
  const cacheWriteTokens = count(usage.cache_creation_input_tokens);
  const inputTokens = uncached + cachedInputTokens + cacheWriteTokens;
  const outputTokens = count(usage.output_tokens);
  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens,
    // Thinking tokens are billed as output and not reported apart.
    reasoningTokens: 0,
    totalTokens: inputTokens + outputTokens,
    searchCalls,
  };
}
