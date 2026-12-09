// The first engine, openai.luna.search: GPT-6 Luna on the Responses API with
// the web_search tool, search forced (02 §1.1, §1.3). Plain fetch, no SDK.
//
// Request (https://developers.openai.com/api/docs/guides/tools-web-search,
// checked 2026-10-19):
//   - the prompt verbatim as the only user message; no system prompt;
//   - web_search as the only tool, with the market as user_location (left out,
//     OpenAI would default to the United States);
//   - tool_choice "required", which forces a search;
//   - include web_search_call.action.sources, so we see every URL consulted;
//   - caps: max_tool_calls, max_output_tokens (it includes reasoning tokens);
//   - store false: we keep our own copy;
//   - provider defaults for everything else (reasoning effort, temperature).
// The run id and attempt go in X-Client-Request-Id, so OpenAI's logs and ours
// can be matched.

import { callProvider, type ProviderAdapter } from "../call.ts";
import type { Engine, EngineSpec, ExecuteOptions, Market, Outcome, ParsedAnswer, ProviderRequest, RunEnvelope, RunInput } from "../types.ts";
import { parseOpenAiResponse } from "./parse.ts";

export const RESPONSES_URL = "https://api.openai.com/v1/responses";

export const openaiLunaSearchSpec: EngineSpec = {
  id: "openai.luna.search",
  label: "ChatGPT · GPT-6 Luna · web search",
  version: 1,
  platform: "openai",
  provider: "openai",
  model: "gpt-6-luna",
  tool: "web_search",
  config: {
    tool_choice: "required",
    include: ["web_search_call.action.sources"],
    // Bounds the per-call search fee (02 §8). Counts page opens and finds too.
    max_tool_calls: 5,
    max_output_tokens: 8000,
    store: false,
  },
  forcedSearch: true,
  maxSearches: 5,
  maxOutputTokens: 8000,
  addOn: false,
  runSurface: "api",
};

/**
 * The optional add-on (D6): chat-latest, "the latest Instant model used in
 * ChatGPT", the closest the API gets to consumer ChatGPT. A moving alias: the
 * model behind it changes when OpenAI updates ChatGPT, which the runs'
 * model_reported shows. The same request as Luna's (checked 2026-10-20:
 * web_search supported, Batch not; https://developers.openai.com/api/docs/models/chat-latest).
 */
export const openaiChatLatestSearchSpec: EngineSpec = {
  ...openaiLunaSearchSpec,
  id: "openai.chatlatest.search",
  label: "ChatGPT (latest) · chat-latest · web search",
  model: "chat-latest",
  config: { ...openaiLunaSearchSpec.config },
  addOn: true,
};

function userLocation(market: Market): Record<string, string> {
  const location: Record<string, string> = { type: "approximate", country: market.country.toUpperCase() };
  if (market.region) location.region = market.region;
  if (market.city) location.city = market.city;
  if (market.timezone) location.timezone = market.timezone;
  return location;
}

export function buildOpenAiRequest(spec: EngineSpec, input: RunInput): ProviderRequest {
  const body = {
    model: spec.model,
    input: [{ role: "user", content: input.promptText }],
    tools: [{ type: spec.tool, user_location: userLocation(input.market) }],
    ...spec.config,
  };
  const headers: Record<string, string> = { "content-type": "application/json" };
  const clientRequestId = `${input.runId}:${input.attempt}`;
  // ASCII only, at most 512 characters, or OpenAI answers 400.
  if (/^[\x20-\x7e]{1,512}$/.test(clientRequestId)) headers["x-client-request-id"] = clientRequestId;
  return { method: "POST", url: RESPONSES_URL, headers, bodyText: JSON.stringify(body) };
}

// Billing and quota errors don't go away by retrying.
const NOT_RETRYABLE = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);

function outcomeOf(status: number, bodyText: string, parsed: ParsedAnswer | null, retryAfter: number | null): Outcome {
  if (status < 200 || status >= 300) {
    let error: Record<string, unknown> = {};
    try {
      error = (JSON.parse(bodyText) as { error?: Record<string, unknown> }).error ?? {};
    } catch {
      // not JSON: keep the status alone
    }
    const code = typeof error.code === "string" ? error.code : typeof error.type === "string" ? error.type : `http_${status}`;
    const retryable = (status === 429 && !NOT_RETRYABLE.has(code) && error.type !== "insufficient_quota") || status === 408 || status >= 500;
    return { status: "failed", retryable, errorCode: code, errorMessage: typeof error.message === "string" ? error.message : null, retryAfterMs: retryAfter };
  }
  if (!parsed) return { status: "failed", retryable: true, errorCode: "invalid_response", errorMessage: "The body is not a JSON object.", retryAfterMs: null };
  if (parsed.providerStatus === "completed") return { status: "succeeded", retryable: false, errorCode: null, errorMessage: null, retryAfterMs: null };
  if (parsed.providerStatus === "incomplete") {
    return { status: "incomplete", retryable: false, errorCode: parsed.incompleteReason ?? "incomplete", errorMessage: null, retryAfterMs: null };
  }
  let code = `status_${parsed.providerStatus ?? "missing"}`;
  let message: string | null = null;
  try {
    const error = (JSON.parse(bodyText) as { error?: { code?: unknown; message?: unknown } }).error;
    if (typeof error?.code === "string") code = error.code;
    if (typeof error?.message === "string") message = error.message;
  } catch {
    // parsed already succeeded, so this can't happen
  }
  const retryable = code === "server_error" || code === "rate_limit_exceeded";
  return { status: "failed", retryable, errorCode: code, errorMessage: message, retryAfterMs: null };
}

const adapter: ProviderAdapter = {
  auth: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
  requestIdHeader: "x-request-id",
  parse: parseOpenAiResponse,
  outcome: outcomeOf,
};

export function executeOpenAi(spec: EngineSpec, input: RunInput, options: ExecuteOptions): Promise<RunEnvelope> {
  return callProvider(spec, buildOpenAiRequest(spec, input), input, options, adapter);
}

const openAiEngine = (spec: EngineSpec): Engine => ({
  spec,
  buildRequest: (input) => buildOpenAiRequest(spec, input),
  execute: (input, options) => executeOpenAi(spec, input, options),
  parse: parseOpenAiResponse,
});

export const openaiLunaSearch = openAiEngine(openaiLunaSearchSpec);
export const openaiChatLatestSearch = openAiEngine(openaiChatLatestSearchSpec);
