// Parses a stored OpenAI Responses API body (web_search tool) into the common
// ParsedAnswer. Deterministic, and it never invents a URL: cited URLs come from
// url_citation annotations, retrieved URLs from web_search_call.action.sources
// (present because the request asks for them in `include`).
//
// Shapes, from https://developers.openai.com/api/reference/resources/responses
// (checked 2026-10-19):
//   output[]: { type: "web_search_call", status, action?: { type: "search",
//               query?, queries?, sources?: [{ type: "url", url }] }
//               | { type: "open_page", url } | { type: "find_in_page", … } }
//             { type: "message", content: [{ type: "output_text", text,
//               annotations: [{ type: "url_citation", start_index, end_index, url, title }] }
//               | { type: "refusal", refusal }] }
//   usage: { input_tokens, input_tokens_details: { cached_tokens, cache_write_tokens },
//            output_tokens, output_tokens_details: { reasoning_tokens }, total_tokens }
// A call without an action counts as a search (the reference's own example has
// none). Only search actions are billed per call; page opens and finds aren't.

import type { CitedRef, RetrievedRef } from "../extract/citations.ts";
import type { ParsedAnswer, SearchInfo, Usage } from "../types.ts";

type Json = Record<string, unknown>;

const obj = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Text blocks are joined with a blank line; annotation offsets move with their block. */
export const BLOCK_SEPARATOR = "\n\n";

export function parseOpenAiResponse(bodyText: string): ParsedAnswer {
  const body = obj(JSON.parse(bodyText));
  if (!body) throw new Error("The OpenAI response body is not a JSON object.");

  let text = "";
  let refusal: string | null = null;
  const cited: CitedRef[] = [];
  const retrieved: RetrievedRef[] = [];
  const search: SearchInfo = { searched: false, searchCount: 0, toolCalls: 0, queries: [] };

  for (const entry of arr(body.output)) {
    const item = obj(entry);
    if (item?.type === "web_search_call") {
      search.toolCalls += 1;
      const action = obj(item.action);
      if ((str(action?.type) ?? "search") !== "search") continue;
      search.searchCount += 1;
      if (item.status === "completed") search.searched = true;
      for (const query of [...arr(action?.queries), action?.query]) {
        const q = str(query)?.trim();
        if (q && !search.queries.includes(q)) search.queries.push(q);
      }
      for (const source of arr(action?.sources)) {
        // Sources may include feeds (oai-sports, …) without a URL: those are skipped.
        const url = str(obj(source)?.url);
        if (url) retrieved.push({ url, title: str(obj(source)?.title) });
      }
    } else if (item?.type === "message") {
      for (const contentPart of arr(item.content)) {
        const part = obj(contentPart);
        if (part?.type === "output_text") {
          const partText = str(part.text) ?? "";
          if (text) text += BLOCK_SEPARATOR;
          const base = text.length;
          text += partText;
          for (const annotation of arr(part.annotations)) {
            const a = obj(annotation);
            const url = str(a?.url);
            if (a?.type !== "url_citation" || !url) continue;
            const span = annotationSpan(partText, a.start_index, a.end_index, url);
            cited.push({ url, title: str(a.title), start: span ? base + span.start : null, end: span ? base + span.end : null });
          }
        } else if (part?.type === "refusal") {
          refusal = [refusal, str(part.refusal)].filter(Boolean).join("\n") || null;
        }
      }
    }
  }

  const usage = obj(body.usage);
  return {
    provider: "openai",
    providerResponseId: str(body.id),
    modelReported: str(body.model),
    providerStatus: str(body.status),
    incompleteReason: str(obj(body.incomplete_details)?.reason),
    text,
    refusal,
    cited,
    retrieved,
    search,
    usage: usage ? usageFrom(usage, search.searchCount) : null,
  };
}

function usageFrom(usage: Json, searchCalls: number): Usage {
  const inputDetails = obj(usage.input_tokens_details);
  return {
    inputTokens: count(usage.input_tokens),
    cachedInputTokens: count(inputDetails?.cached_tokens),
    cacheWriteTokens: count(inputDetails?.cache_write_tokens),
    outputTokens: count(usage.output_tokens),
    reasoningTokens: count(obj(usage.output_tokens_details)?.reasoning_tokens),
    totalTokens: count(usage.total_tokens),
    searchCalls,
  };
}

type Span = { start: number; end: number };

/**
 * The annotation's span in UTF-16 offsets. The docs call them character
 * offsets without saying which kind; the two differ only after an astral
 * character (an emoji). Then each reading is scored on what the span should
 * be, a citation marker like "([host](url))": it contains the URL (or at
 * least the host) and starts with "(" or "[" and ends with ")" or "]". The
 * better reading wins; a tie keeps UTF-16. A span that doesn't fit the text is
 * dropped: the citation stays, without a position.
 */
function annotationSpan(text: string, start: unknown, end: unknown, url: string): Span | null {
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  const s = start as number;
  const e = end as number;
  if (s < 0 || e < s) return null;
  const units = e <= text.length ? { start: s, end: e } : null;
  if (!/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text)) return units;

  const codePoints = Array.from(text);
  const points = e <= codePoints.length ? { start: codePoints.slice(0, s).join("").length, end: codePoints.slice(0, e).join("").length } : null;
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    // no host to check against
  }
  const score = (span: Span | null) => {
    if (!span) return -1;
    const slice = text.slice(span.start, span.end);
    const has = slice.includes(url) ? 2 : host && slice.toLowerCase().includes(host) ? 1 : 0;
    return has + Number(/^[([]/.test(slice)) + Number(/[)\]]$/.test(slice));
  };
  return score(points) > score(units) ? points : (units ?? points);
}
