// anthropic.haiku.search: Claude Haiku 5.5 on the Messages API with the
// basic web_search tool, search forced (02 §1.1, §1.3; D6). Plain fetch, no SDK.
// anthropic.sonnet.search, the optional add-on, is the same request on Claude
// Sonnet 5.5 without the forcing, which Sonnet refuses with a 400: each of its
// runs records whether it searched (02 §6).
//
// Request (https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool,
// …/define-tools "Forcing tool use", checked 2026-10-20):
//   - the prompt verbatim as the only user message; no system prompt;
//   - web_search_20250305, the basic tool: plain citations, no dynamic
//     filtering (no code execution), eligible for zero data retention;
//   - the market as user_location (approximate; country, region, city, timezone);
//   - max_uses caps the billed searches (02 §8);
//   - tool_choice { type: "tool", name: "web_search" } forces the first
//     step to search; Haiku 5.5 accepts it (it skips thinking for that call);
//   - max_tokens caps the output, thinking included;
//   - provider defaults for everything else (thinking, temperature).
// A paused turn (stop_reason pause_turn) is not continued: one request is one
// attempt, and its answer is recorded as incomplete.

import { callProvider, errorObject, succeeded, type ProviderAdapter } from "../call.ts";
import type { Engine, EngineSpec, ExecuteOptions, Market, Outcome, ParsedAnswer, ProviderRequest, RunEnvelope, RunInput } from "../types.ts";
import { parseAnthropicResponse, type AnthropicParsed } from "./parse.ts";

export const MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";
export const WEB_SEARCH_TOOL = "web_search_20250305";

export const anthropicHaikuSearchSpec: EngineSpec = {
  id: "anthropic.haiku.search",
  label: "Claude · Haiku 5.5 · web search",
  version: 1,
  platform: "anthropic",
  provider: "anthropic",
  model: "claude-haiku-5-5",
  tool: WEB_SEARCH_TOOL,
  config: {
    max_tokens: 8000,
    max_uses: 3,
    tool_choice: { type: "tool", name: "web_search" },
  },
  forcedSearch: true,
  maxSearches: 3,
  maxOutputTokens: 8000,
  addOn: false,
  runSurface: "api",
};

export const anthropicSonnetSearchSpec: EngineSpec = {
  ...anthropicHaikuSearchSpec,
  id: "anthropic.sonnet.search",
  label: "Claude (Sonnet) · Sonnet 5.5 · web search",
  model: "claude-sonnet-5-5",
  config: { max_tokens: 8000, max_uses: 3 },
  forcedSearch: false,
  addOn: true,
};

function userLocation(market: Market): Record<string, string> {
  const location: Record<string, string> = { type: "approximate", country: market.country.toUpperCase() };
  if (market.region) location.region = market.region;
  if (market.city) location.city = market.city;
  if (market.timezone) location.timezone = market.timezone;
  return location;
}

export function buildAnthropicRequest(spec: EngineSpec, input: RunInput): ProviderRequest {
  const { max_tokens, max_uses, ...rest } = spec.config;
  const body = {
    model: spec.model,
    max_tokens,
    messages: [{ role: "user", content: input.promptText }],
    tools: [{ type: spec.tool, name: "web_search", max_uses, user_location: userLocation(input.market) }],
    ...rest,
  };
  return {
    method: "POST",
    url: MESSAGES_URL,
    headers: { "content-type": "application/json", "anthropic-version": ANTHROPIC_VERSION },
    bodyText: JSON.stringify(body),
  };
}

/** Searches that failed in-band (HTTP 200) for a reason another attempt can fix. */
const RETRYABLE_SEARCH_ERRORS = new Set(["too_many_requests", "unavailable"]);

function outcomeOf(status: number, bodyText: string, parsed: ParsedAnswer | null, retryAfter: number | null): Outcome {
  if (status < 200 || status >= 300) {
    // { type: "error", error: { type: "rate_limit_error" | "overloaded_error" | …, message } }
    const error = errorObject(bodyText);
    const code = typeof error.type === "string" ? error.type : `http_${status}`;
    // 529 is overloaded_error; 429 rate_limit_error; 5xx api_error. A 400 for a low credit balance doesn't go away by retrying.
    const retryable = status === 429 || status === 408 || status >= 500;
    return { status: "failed", retryable, errorCode: code, errorMessage: typeof error.message === "string" ? error.message : null, retryAfterMs: retryAfter };
  }
  if (!parsed) return { status: "failed", retryable: true, errorCode: "invalid_response", errorMessage: "The body is not a JSON object.", retryAfterMs: null };
  const searchErrors = (parsed as AnthropicParsed).searchErrors ?? [];
  // A forced search that failed in-band leaves an answer without search: a measurement of something else.
  const blocking = searchErrors.find((code) => RETRYABLE_SEARCH_ERRORS.has(code));
  if (blocking && !parsed.search.searched) {
    return { status: "failed", retryable: true, errorCode: `search_${blocking}`, errorMessage: "The web search failed in the provider; the answer wasn't kept.", retryAfterMs: retryAfter };
  }
  switch (parsed.providerStatus) {
    case "end_turn":
    case "stop_sequence":
    case "refusal":
      return succeeded();
    case "max_tokens":
    case "pause_turn":
      return { status: "incomplete", retryable: false, errorCode: parsed.providerStatus, errorMessage: null, retryAfterMs: null };
    default:
      return { status: "failed", retryable: false, errorCode: `stop_${parsed.providerStatus ?? "missing"}`, errorMessage: null, retryAfterMs: null };
  }
}

const adapter: ProviderAdapter = {
  auth: (apiKey) => ({ "x-api-key": apiKey }),
  requestIdHeader: "request-id",
  parse: parseAnthropicResponse,
  outcome: outcomeOf,
};

export function executeAnthropic(spec: EngineSpec, input: RunInput, options: ExecuteOptions): Promise<RunEnvelope> {
  return callProvider(spec, buildAnthropicRequest(spec, input), input, options, adapter);
}

const anthropicEngine = (spec: EngineSpec): Engine => ({
  spec,
  buildRequest: (input) => buildAnthropicRequest(spec, input),
  execute: (input, options) => executeAnthropic(spec, input, options),
  parse: parseAnthropicResponse,
});

export const anthropicHaikuSearch = anthropicEngine(anthropicHaikuSearchSpec);
export const anthropicSonnetSearch = anthropicEngine(anthropicSonnetSearchSpec);
