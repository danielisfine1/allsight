import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RunInput } from "../types.ts";
import { buildOpenAiRequest, executeOpenAi, openaiLunaSearchSpec as spec, RESPONSES_URL } from "./engine.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const input: RunInput = {
  runId: "0199f0a0-0000-7000-8000-000000000001",
  attempt: 1,
  promptText: "What are the best project management tools for small agencies?",
  market: { country: "us" },
};

test("the request: verbatim prompt, forced web search, the market as location, caps, store false", () => {
  const request = buildOpenAiRequest(spec, { ...input, market: { country: "DE", city: "Berlin", timezone: "Europe/Berlin", language: "de" } });
  assert.equal(request.url, RESPONSES_URL);
  assert.deepEqual(request.headers, { "content-type": "application/json", "x-client-request-id": `${input.runId}:1` });
  assert.deepEqual(JSON.parse(request.bodyText), {
    model: "gpt-6-luna",
    input: [{ role: "user", content: input.promptText }],
    tools: [{ type: "web_search", user_location: { type: "approximate", country: "DE", city: "Berlin", timezone: "Europe/Berlin" } }],
    tool_choice: "required",
    include: ["web_search_call.action.sources"],
    max_tool_calls: 5,
    max_output_tokens: 8000,
    store: false,
  });
});

type Call = { url: string; init: RequestInit };

function fakeFetch(status: number, body: string, headers: Record<string, string> = {}) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  return { fn, calls };
}

const clocks = () => {
  let wall = Date.parse("2026-10-19T12:00:00.000Z");
  let mono = 1000;
  return {
    now: () => {
      const date = new Date(wall);
      wall += 9_250;
      return date;
    },
    monotonic: () => {
      const value = mono;
      mono += 9_250.4;
      return value;
    },
  };
};

test("a successful attempt: the immutable envelope", async () => {
  const body = fixture("response-search.json");
  const { fn, calls } = fakeFetch(200, body, {
    "x-request-id": "req_abc123",
    "x-ratelimit-remaining-requests": "4999",
    "openai-processing-ms": "9102",
    "set-cookie": "__cf_bm=secret",
  });
  const envelope = await executeOpenAi(spec, input, { apiKey: "sk-test", fetch: fn, codeVersion: "d1bc4ea", ...clocks() });
  assert.equal(envelope.codeVersion, "d1bc4ea");

  // The key is sent, never stored.
  assert.equal(new Headers(calls[0]!.init.headers).get("authorization"), "Bearer sk-test");
  assert.ok(!JSON.stringify(envelope).includes("sk-test"));

  assert.equal(envelope.request.bodyText, calls[0]!.init.body);
  assert.equal(envelope.request.bodySha256, createHash("sha256").update(envelope.request.bodyText).digest("hex"));
  assert.equal(envelope.response.bodyText, body);
  assert.equal(envelope.response.bodySha256, createHash("sha256").update(body).digest("hex"));
  assert.deepEqual(envelope.response.headers, {
    "content-type": "application/json",
    "openai-processing-ms": "9102",
    "x-ratelimit-remaining-requests": "4999",
    "x-request-id": "req_abc123",
  });
  assert.equal(envelope.response.httpStatus, 200);
  assert.equal(envelope.providerRequestId, "req_abc123");
  assert.equal(envelope.providerResponseId, "resp_0a1b2c3d4e5f60718293a4b5c6d7e8f9");
  assert.equal(envelope.modelRequested, "gpt-6-luna");
  assert.equal(envelope.modelReported, "gpt-6-luna");
  assert.deepEqual(envelope.timing, { startedAt: "2026-10-19T12:00:00.000Z", completedAt: "2026-10-19T12:00:09.250Z", latencyMs: 9250 });
  assert.deepEqual(envelope.outcome, { status: "succeeded", retryable: false, errorCode: null, errorMessage: null, retryAfterMs: null });
  assert.equal(envelope.usage?.searchCalls, 2);
  // 10,412 in × $0.10/M + 1,186 out × $0.50/M + 2 searches × $10/1k
  assert.deepEqual(envelope.cost, {
    usd: 0.021634,
    priceTableVersion: "llm_prices@2026-10-20",
    components: { input: 0.001041, cachedInput: 0, cacheWrite: 0, output: 0.000593, search: 0.02 },
    provenance: "estimated",
  });
  assert.deepEqual(envelope.provenance, { timing: "measured", usage: "measured", cost: "estimated" });
  assert.equal(envelope.engineId, "openai.luna.search");
  assert.equal(envelope.runSurface, "api");
});

test("an incomplete answer is recorded as incomplete, with its usage", async () => {
  const { fn } = fakeFetch(200, fixture("response-incomplete.json"));
  const envelope = await executeOpenAi(spec, input, { apiKey: "k", fetch: fn });
  assert.equal(envelope.outcome.status, "incomplete");
  assert.equal(envelope.outcome.errorCode, "max_output_tokens");
  assert.equal(envelope.outcome.retryable, false);
  assert.equal(envelope.usage?.outputTokens, 8000);
});

test("failures: rate limit retries, quota doesn't, 5xx retries, network errors retry", async () => {
  const rate = await executeOpenAi(spec, input, { apiKey: "k", fetch: fakeFetch(429, fixture("error-rate-limit.json"), { "retry-after": "2" }).fn });
  assert.deepEqual(
    { ...rate.outcome, errorMessage: null },
    { status: "failed", retryable: true, errorCode: "rate_limit_exceeded", errorMessage: null, retryAfterMs: 2000 },
  );
  assert.equal(rate.usage, null);
  assert.equal(rate.cost, null);

  const quota = await executeOpenAi(spec, input, { apiKey: "k", fetch: fakeFetch(429, fixture("error-quota.json")).fn });
  assert.equal(quota.outcome.retryable, false);
  assert.equal(quota.outcome.errorCode, "insufficient_quota");

  const server = await executeOpenAi(spec, input, { apiKey: "k", fetch: fakeFetch(502, "<html>bad gateway</html>").fn });
  assert.equal(server.outcome.retryable, true);
  assert.equal(server.outcome.errorCode, "http_502");
  assert.equal(server.response.bodyText, "<html>bad gateway</html>");

  // A real answer to a wrong key (recorded 2026-10-19), served as text/plain.
  const badKey = await executeOpenAi(spec, input, { apiKey: "k", fetch: fakeFetch(401, fixture("error-invalid-key.json"), { "content-type": "text/plain" }).fn });
  assert.deepEqual([badKey.outcome.status, badKey.outcome.retryable, badKey.outcome.errorCode], ["failed", false, "invalid_api_key"]);

  const invalid = await executeOpenAi(spec, input, { apiKey: "k", fetch: fakeFetch(400, JSON.stringify({ error: { message: "Bad", type: "invalid_request_error", code: null } })).fn });
  assert.equal(invalid.outcome.retryable, false);
  assert.equal(invalid.outcome.errorCode, "invalid_request_error");

  const offline = await executeOpenAi(spec, input, {
    apiKey: "k",
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  assert.equal(offline.response.httpStatus, null);
  assert.equal(offline.response.bodyText, null);
  assert.equal(offline.outcome.errorCode, "network_error");
  assert.equal(offline.outcome.retryable, true);
});

test("a 200 whose body says failed", async () => {
  const body = JSON.stringify({ id: "resp_f", status: "failed", model: "gpt-6-luna", output: [], error: { code: "server_error", message: "Oops" } });
  const envelope = await executeOpenAi(spec, input, { apiKey: "k", fetch: fakeFetch(200, body).fn });
  assert.deepEqual(envelope.outcome, { status: "failed", retryable: true, errorCode: "server_error", errorMessage: "Oops", retryAfterMs: null });
});
