// One attempt against any provider, as an immutable envelope (02 §7): the
// exact request (without the credential), the response as received, the
// clocks, usage, cost and outcome. Each provider supplies how it
// authenticates, how its body parses and how its errors read; the rest is
// the same for every engine. Never throws for provider or network failures:
// they are in the outcome.

import { keptHeaders, retryAfterMs, sha256 } from "./http.ts";
import { estimateCost, findPrice } from "./prices.ts";
import type { EngineSpec, ExecuteOptions, Outcome, ParsedAnswer, ProviderRequest, RunEnvelope, RunInput } from "./types.ts";

export type ProviderAdapter = {
  /** Headers that carry the key: added to the call, never to the stored request. */
  auth(apiKey: string): Record<string, string>;
  /** The provider's request id header. */
  requestIdHeader: string;
  parse(bodyText: string): ParsedAnswer;
  /** The outcome of an HTTP answer; `parsed` is null when the body didn't parse (or the status isn't 2xx). */
  outcome(status: number, bodyText: string, parsed: ParsedAnswer | null, retryAfter: number | null): Outcome;
};

export async function callProvider(spec: EngineSpec, request: ProviderRequest, input: RunInput, options: ExecuteOptions, adapter: ProviderAdapter): Promise<RunEnvelope> {
  const now = options.now ?? (() => new Date());
  const monotonic = options.monotonic ?? (() => performance.now());
  const doFetch = options.fetch ?? fetch;

  const startedAt = now();
  const t0 = monotonic();
  let res: Response | undefined;
  let bodyText: string | null = null;
  let failure: Outcome | null = null;
  try {
    res = await doFetch(request.url, {
      method: request.method,
      headers: { ...request.headers, ...adapter.auth(options.apiKey) },
      body: request.bodyText,
      signal: AbortSignal.timeout(options.timeoutMs ?? 180_000),
    });
    bodyText = await res.text();
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    failure = {
      status: "failed",
      retryable: true,
      errorCode: timeout ? "timeout" : "network_error",
      errorMessage: err instanceof Error ? err.message : String(err),
      retryAfterMs: null,
    };
  }
  const completedAt = now();
  const latencyMs = Math.round(monotonic() - t0);

  let parsed: ParsedAnswer | null = null;
  if (res?.ok && bodyText !== null) {
    try {
      parsed = adapter.parse(bodyText);
    } catch {
      parsed = null;
    }
  }
  const outcome: Outcome =
    failure ??
    (res
      ? adapter.outcome(res.status, bodyText ?? "", parsed, retryAfterMs(res.headers.get("retry-after"), completedAt))
      : { status: "failed", retryable: true, errorCode: "network_error", errorMessage: "No response.", retryAfterMs: null });
  const price = findPrice(spec.provider, spec.model);

  return {
    envelopeVersion: 1,
    runId: input.runId,
    attempt: input.attempt,
    engineId: spec.id,
    engineVersion: spec.version,
    provider: spec.provider,
    runSurface: spec.runSurface,
    market: input.market,
    modelRequested: spec.model,
    request: { ...request, bodySha256: sha256(request.bodyText) },
    response: {
      httpStatus: res?.status ?? null,
      headers: res ? keptHeaders(res.headers) : {},
      bodyText,
      bodySha256: bodyText === null ? null : sha256(bodyText),
    },
    providerRequestId: res?.headers.get(adapter.requestIdHeader) ?? null,
    providerResponseId: parsed?.providerResponseId ?? null,
    modelReported: parsed?.modelReported ?? null,
    timing: { startedAt: startedAt.toISOString(), completedAt: completedAt.toISOString(), latencyMs },
    usage: parsed?.usage ?? null,
    cost: parsed?.usage && price ? estimateCost(price, parsed.usage) : null,
    outcome,
    codeVersion: options.codeVersion ?? null,
    provenance: { timing: "measured", usage: "measured", cost: "estimated" },
  };
}

/** The error object of a JSON error body ({ error: { … } }), or {} when there is none. */
export function errorObject(bodyText: string): Record<string, unknown> {
  try {
    const error = (JSON.parse(bodyText) as { error?: unknown }).error;
    return error && typeof error === "object" && !Array.isArray(error) ? (error as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const succeeded = (): Outcome => ({ status: "succeeded", retryable: false, errorCode: null, errorMessage: null, retryAfterMs: null });
