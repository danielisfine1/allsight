// perplexity.sonar.search: Perplexity's own grounded model, perplexity/sonar,
// on the Agent API with the web_search tool (02 §1.1, §1.3; D6). Pinned to
// the model, not a preset: presets change by design. Plain fetch, no SDK.
// (The Sonar Chat Completions API ended on 2026-09-27.)
//
// Request (https://docs.perplexity.ai/api-reference/agent-post,
// …/docs/agent-api/tools/web-search, checked 2026-10-20):
//   - the prompt verbatim as `input`;
//   - one line of `instructions`, the exception to "no system prompt" (02 §1.3):
//     ask for inline [n] markers, which Perplexity says are prompt-dependent;
//     it is part of the engine version;
//   - web_search with search_type "web" (standard, $2.50 / 1k; "fast" is a
//     different search path) and the market as user_location (country);
//   - tool_choice "required" forces a search (EXPERIMENT for this model, E6:
//     each run still records whether it searched);
//   - max_steps 1 bounds the research loop, max_output_tokens the answer;
//   - language_preference: the market's language;
//   - store false: we keep our own copy.

import { callProvider, errorObject, succeeded, type ProviderAdapter } from "../call.ts";
import type { Engine, EngineSpec, ExecuteOptions, Outcome, ParsedAnswer, ProviderRequest, RunEnvelope, RunInput } from "../types.ts";
import { parsePerplexityResponse } from "./parse.ts";

export const AGENT_URL = "https://api.perplexity.ai/v1/agent";

export const CITATION_INSTRUCTION = "Cite your sources inline using bracketed markers, one source per bracket, like [1][2].";

export const perplexitySonarSearchSpec: EngineSpec = {
  id: "perplexity.sonar.search",
  label: "Perplexity · Sonar · web search",
  version: 1,
  platform: "perplexity",
  provider: "perplexity",
  model: "perplexity/sonar",
  tool: "web_search",
  config: {
    instructions: CITATION_INSTRUCTION,
    search_type: "web",
    tool_choice: "required",
    max_steps: 1,
    max_output_tokens: 4000,
    store: false,
  },
  forcedSearch: true,
  maxSearches: 1,
  maxOutputTokens: 4000,
  addOn: false,
  runSurface: "api",
};

export function buildPerplexityRequest(spec: EngineSpec, input: RunInput): ProviderRequest {
  const { search_type, ...rest } = spec.config;
  const body: Record<string, unknown> = {
    model: spec.model,
    input: input.promptText,
    tools: [{ type: spec.tool, search_type, user_location: { country: input.market.country.toUpperCase(), ...(input.market.region ? { region: input.market.region } : {}), ...(input.market.city ? { city: input.market.city } : {}) } }],
    ...rest,
  };
  if (input.market.language) body.language_preference = input.market.language;
  return { method: "POST", url: AGENT_URL, headers: { "content-type": "application/json" }, bodyText: JSON.stringify(body) };
}

function outcomeOf(status: number, bodyText: string, parsed: ParsedAnswer | null, retryAfter: number | null): Outcome {
  if (status < 200 || status >= 300) {
    // { error: { code, message, type } }
    const error = errorObject(bodyText);
    const code = typeof error.code === "string" ? error.code : typeof error.type === "string" ? error.type : `http_${status}`;
    // 402 / 401: no credit or a bad key, which retrying doesn't fix.
    const retryable = status === 429 || status === 408 || status >= 500;
    return { status: "failed", retryable, errorCode: code, errorMessage: typeof error.message === "string" ? error.message : null, retryAfterMs: retryAfter };
  }
  if (!parsed) return { status: "failed", retryable: true, errorCode: "invalid_response", errorMessage: "The body is not a JSON object.", retryAfterMs: null };
  if (parsed.providerStatus === "completed") return succeeded();
  if (parsed.providerStatus === "incomplete") {
    return { status: "incomplete", retryable: false, errorCode: parsed.incompleteReason ?? "incomplete", errorMessage: null, retryAfterMs: null };
  }
  const error = errorObject(bodyText);
  const code = typeof error.code === "string" ? error.code : `status_${parsed.providerStatus ?? "missing"}`;
  return { status: "failed", retryable: parsed.providerStatus === "failed", errorCode: code, errorMessage: typeof error.message === "string" ? error.message : null, retryAfterMs: null };
}

const adapter: ProviderAdapter = {
  auth: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
  requestIdHeader: "x-request-id",
  parse: parsePerplexityResponse,
  outcome: outcomeOf,
};

export function executePerplexity(spec: EngineSpec, input: RunInput, options: ExecuteOptions): Promise<RunEnvelope> {
  return callProvider(spec, buildPerplexityRequest(spec, input), input, options, adapter);
}

export const perplexitySonarSearch: Engine = {
  spec: perplexitySonarSearchSpec,
  buildRequest: (input) => buildPerplexityRequest(perplexitySonarSearchSpec, input),
  execute: (input, options) => executePerplexity(perplexitySonarSearchSpec, input, options),
  parse: parsePerplexityResponse,
};
