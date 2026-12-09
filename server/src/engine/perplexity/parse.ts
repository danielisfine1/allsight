// Parses a stored Perplexity Agent API body (perplexity/sonar with the
// web_search tool) into the common ParsedAnswer. Deterministic, and it never
// invents a URL: a cited URL is a url_citation annotation's, or the URL of
// the search result an inline marker names ("[3]", "[web:3]" → the result
// whose id is 3); a marker naming no result is left out. Every search result
// is a retrieved URL.
//
// Shapes, from https://docs.perplexity.ai/api-reference/agent-post and
// …/docs/agent-api/tools/web-search (checked 2026-10-20):
//   status: completed | incomplete | failed | in_progress | queued | cancelled
//   output[]: { type: "search_results", queries: [string], results: [{ id, url, title,
//               snippet, date, last_updated, source }] }
//             { type: "message", role: "assistant", status, content: [{ type: "output_text",
//               text, annotations: [{ type: "url_citation", start_index, end_index, url, title }] }] }
//             { type: "fetch_url_results", … } (not requested; ignored)
//   usage: { input_tokens, output_tokens, total_tokens,
//            input_tokens_details: { cache_creation_input_tokens, cache_read_input_tokens },
//            output_tokens_details?: { reasoning_tokens },
//            tool_calls_details: { search_web: { invocation } }, cost: { … } }
// The docs: "treat the id and url fields of each search_results entry as the
// source of truth for citations"; markers appear when the instructions ask
// for them, which the engine does.

import type { CitedRef, RetrievedRef } from "../extract/citations.ts";
import type { ParsedAnswer, SearchInfo, Usage } from "../types.ts";

type Json = Record<string, unknown>;

const obj = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Text parts are joined with a blank line; annotation offsets move with their part. */
export const PART_SEPARATOR = "\n\n";

/** "[3]" or "[web:3]", not a markdown link's text ("[3](…)"). */
const MARKER = /\[(?:web:)?(\d{1,3})\](?!\()/g;

export function parsePerplexityResponse(bodyText: string): ParsedAnswer {
  const body = obj(JSON.parse(bodyText));
  if (!body) throw new Error("The Perplexity response body is not a JSON object.");

  const results = new Map<number, { url: string; title: string | null }>();
  const retrieved: RetrievedRef[] = [];
  const search: SearchInfo = { searched: false, searchCount: 0, toolCalls: 0, queries: [] };
  let text = "";
  const annotated: CitedRef[] = [];

  for (const entry of arr(body.output)) {
    const item = obj(entry);
    if (item?.type === "search_results") {
      search.toolCalls += 1;
      search.searched = true;
      for (const query of arr(item.queries)) {
        const q = str(query)?.trim();
        if (q && !search.queries.includes(q)) search.queries.push(q);
      }
      for (const result of arr(item.results)) {
        const r = obj(result);
        const url = str(r?.url);
        if (!url) continue;
        retrieved.push({ url, title: str(r?.title) });
        const id = r?.id;
        // Ids are the result's stable index; the first result with an id keeps it.
        if (typeof id === "number" && Number.isInteger(id) && !results.has(id)) results.set(id, { url, title: str(r?.title) });
      }
    } else if (item?.type === "message") {
      for (const contentPart of arr(item.content)) {
        const part = obj(contentPart);
        if (part?.type !== "output_text") continue;
        const partText = str(part.text) ?? "";
        if (text) text += PART_SEPARATOR;
        const base = text.length;
        text += partText;
        for (const annotation of arr(part.annotations)) {
          const a = obj(annotation);
          const url = str(a?.url);
          if (a?.type !== "url_citation" || !url) continue;
          const s = a.start_index;
          const e = a.end_index;
          const fits = Number.isInteger(s) && Number.isInteger(e) && (s as number) >= 0 && (e as number) >= (s as number) && (e as number) <= partText.length;
          annotated.push({ url, title: str(a.title), start: fits ? base + (s as number) : null, end: fits ? base + (e as number) : null });
        }
      }
    }
  }

  // Inline markers, in answer order, each to the result it names.
  const marked: CitedRef[] = [];
  for (const match of text.matchAll(MARKER)) {
    const result = results.get(Number(match[1]));
    if (!result) continue;
    marked.push({ url: result.url, title: result.title, start: match.index, end: match.index + match[0].length });
  }

  const usage = obj(body.usage);
  const invocations = obj(obj(usage?.tool_calls_details)?.search_web)?.invocation;
  search.searchCount = typeof invocations === "number" ? invocations : search.toolCalls;
  if (search.searchCount > 0) search.searched = true;

  return {
    provider: "perplexity",
    providerResponseId: str(body.id),
    modelReported: str(body.model),
    providerStatus: str(body.status),
    incompleteReason: str(obj(body.incomplete_details)?.reason),
    text,
    refusal: null,
    cited: [...annotated, ...marked],
    retrieved,
    search,
    usage: usage ? usageFrom(usage, search.searchCount) : null,
  };
}

function usageFrom(usage: Json, searchCalls: number): Usage {
  const inputDetails = obj(usage.input_tokens_details);
  return {
    inputTokens: count(usage.input_tokens),
    cachedInputTokens: count(inputDetails?.cache_read_input_tokens),
    cacheWriteTokens: count(inputDetails?.cache_creation_input_tokens),
    outputTokens: count(usage.output_tokens),
    reasoningTokens: count(obj(usage.output_tokens_details)?.reasoning_tokens),
    totalTokens: count(usage.total_tokens),
    searchCalls,
  };
}
