// The engine interface (02 §1). An engine is one provider + model + search
// configuration, versioned: changing any of it makes a new engine version.
// Every engine turns a run into one provider request, executes it as one
// attempt, and parses the stored response into the same shape, so extraction
// doesn't care which provider answered: OpenAI (openai/), Anthropic
// (anthropic/) and Perplexity (perplexity/) each implement it.

import type { CitedRef, RetrievedRef } from "./extract/citations.ts";

export type Provider = "openai" | "anthropic" | "perplexity";

export type EngineSpec = {
  /** e.g. "openai.luna.search" (ref.engines). */
  id: string;
  /** What the UI calls it (ref.engines.label): "ChatGPT · GPT-6 Luna · web search". */
  label: string;
  /** Bumped on any change to the request a run sends. */
  version: number;
  /** The operator, as a shared dimension (contract C4). */
  platform: string;
  provider: Provider;
  /** The model id we request. The provider reports the model it used per run. */
  model: string;
  /** The grounding tool, e.g. "web_search". */
  tool: string;
  /** Everything else in the request that the engine fixes (caps, include, store, …). */
  config: Record<string, unknown>;
  /** The request forces a search; when false, `searched` is an outcome to report (02 §6). */
  forcedSearch: boolean;
  /** At most this many billed searches per call (the request's cap): the worst case a run reserves (02 §8). */
  maxSearches: number;
  /** The request's output cap, reasoning included. */
  maxOutputTokens: number;
  /** A paid add-on (D6): offered, never selected by default. */
  addOn: boolean;
  runSurface: "api";
};

/** Where a run asks from (02 §1.3: the schedule's market goes into the search location). */
export type Market = {
  /** ISO 3166-1 alpha-2. */
  country: string;
  region?: string;
  city?: string;
  /** IANA, e.g. "Europe/Berlin". */
  timezone?: string;
  /** BCP 47. Not sent to OpenAI: the language follows the prompt text. */
  language?: string;
};

export type RunInput = {
  /** Allocated before the provider is called (03 §5.2), so a retry is the same run. */
  runId: string;
  /** 1-based attempt number for this run. */
  attempt: number;
  /** Sent verbatim as the user message. */
  promptText: string;
  market: Market;
};

/** The exact request, minus the credential. */
export type ProviderRequest = {
  method: "POST";
  url: string;
  headers: Record<string, string>;
  /** The JSON text sent, byte for byte. */
  bodyText: string;
};

export type Usage = {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  /** Search calls billed per call (counted from the response; OpenAI has no counter). */
  searchCalls: number;
};

export type Cost = {
  usd: number;
  /** Which dated price table it was computed with (ref.llm_prices). */
  priceTableVersion: string;
  components: { input: number; cachedInput: number; cacheWrite: number; output: number; search: number };
  /** Usage × list price; reconciled against invoices later (02 §8). */
  provenance: "estimated";
};

export type Outcome = {
  /** succeeded: a complete answer; incomplete: the provider stopped early (e.g. max_output_tokens). */
  status: "succeeded" | "incomplete" | "failed";
  /** Worth another attempt within the slot (429/5xx/timeouts, 02 §3.4). */
  retryable: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  /** From Retry-After, when the provider sent it. */
  retryAfterMs: number | null;
};

/**
 * The immutable record of one attempt: what we sent, what came back, when, and
 * what it cost. Stored as is (raw.run_attempts + the bodies in object storage);
 * every fact is derived from it later, never from a live call.
 */
export type RunEnvelope = {
  envelopeVersion: 1;
  runId: string;
  attempt: number;
  engineId: string;
  engineVersion: number;
  provider: Provider;
  runSurface: "api";
  market: Market;
  modelRequested: string;
  request: ProviderRequest & { bodySha256: string };
  response: {
    /** null when no HTTP response arrived (network error, timeout). */
    httpStatus: number | null;
    /** Request id, rate-limit and timing headers only. */
    headers: Record<string, string>;
    /** The body exactly as received. */
    bodyText: string | null;
    bodySha256: string | null;
  };
  providerRequestId: string | null;
  providerResponseId: string | null;
  /** The model the provider says answered (model-change detection, 02 §7). */
  modelReported: string | null;
  /** Wall clock (UTC) for start and end; latency from the monotonic clock. */
  timing: { startedAt: string; completedAt: string; latencyMs: number };
  usage: Usage | null;
  cost: Cost | null;
  outcome: Outcome;
  /** The Gatekeeper code that made the call (02 §7), when the caller says. */
  codeVersion: string | null;
  /** Provenance of the envelope's parts (02 §10). */
  provenance: { timing: "measured"; usage: "measured"; cost: "estimated" };
};

export type SearchInfo = {
  /** At least one search completed. */
  searched: boolean;
  /** Search calls made (what the provider bills per call). */
  searchCount: number;
  /** All tool calls of the grounding tool, including page opens and finds. */
  toolCalls: number;
  /** The queries the engine issued, in order, when the provider returns them. */
  queries: string[];
};

/** A provider response, parsed: the common input to extraction. */
export type ParsedAnswer = {
  provider: Provider;
  providerResponseId: string | null;
  modelReported: string | null;
  /** The provider's own status string. */
  providerStatus: string | null;
  incompleteReason: string | null;
  /** The answer text: the output text blocks in order, joined by a blank line. */
  text: string;
  /** Set when the model refused instead of answering. */
  refusal: string | null;
  cited: CitedRef[];
  retrieved: RetrievedRef[];
  search: SearchInfo;
  usage: Usage | null;
};

export type ExecuteOptions = {
  apiKey: string;
  fetch?: typeof fetch;
  /** Wall clock; defaults to new Date(). */
  now?: () => Date;
  /** Monotonic milliseconds; defaults to performance.now(). */
  monotonic?: () => number;
  timeoutMs?: number;
  /** Stored on the envelope, e.g. the git commit the worker runs. */
  codeVersion?: string;
};

export type Engine = {
  spec: EngineSpec;
  /** Pure: the exact request for this run. */
  buildRequest(input: RunInput): ProviderRequest;
  /** One attempt. Never throws for provider or network failures: they are in the outcome. */
  execute(input: RunInput, options: ExecuteOptions): Promise<RunEnvelope>;
  /** Pure: a stored response body → the common parsed shape. Throws on a body that isn't JSON. */
  parse(bodyText: string): ParsedAnswer;
};
