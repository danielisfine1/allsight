import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { analyzeEnvelope } from "../analyze.ts";
import { tallyboardProfile as profile } from "../fixtures/profile.ts";
import type { RunInput } from "../types.ts";
import { anthropicHaikuSearchSpec as haiku, anthropicSonnetSearchSpec as sonnet, buildAnthropicRequest, executeAnthropic, MESSAGES_URL } from "./engine.ts";
import { parseAnthropicResponse } from "./parse.ts";

// Fixtures follow the documented response shape (checked 2026-10-20); the
// smoke script (src/engine/smoke.ts --engine=anthropic.haiku.search --record=…)
// replaces them with a recorded answer once a key is set.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const input: RunInput = {
  runId: "0199f0a0-0000-7000-8000-000000000011",
  attempt: 1,
  promptText: "What are the best project management tools for small agencies?",
  market: { country: "us" },
};

function fakeFetch(status: number, body: string, headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  return { fn, calls };
}

test("the request: verbatim prompt, the basic web search tool forced, the market as location, caps", () => {
  const request = buildAnthropicRequest(haiku, { ...input, market: { country: "de", city: "Berlin", timezone: "Europe/Berlin", language: "de" } });
  assert.equal(request.url, MESSAGES_URL);
  assert.deepEqual(request.headers, { "content-type": "application/json", "anthropic-version": "2023-06-01" });
  assert.deepEqual(JSON.parse(request.bodyText), {
    model: "claude-haiku-5-5",
    max_tokens: 8000,
    messages: [{ role: "user", content: input.promptText }],
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3, user_location: { type: "approximate", country: "DE", city: "Berlin", timezone: "Europe/Berlin" } }],
    tool_choice: { type: "tool", name: "web_search" },
  });
});

test("Sonnet, the add-on: the same tool, never forced (Sonnet 5.5 refuses forcing)", () => {
  const body = JSON.parse(buildAnthropicRequest(sonnet, input).bodyText);
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.equal(body.tool_choice, undefined);
  assert.equal(sonnet.forcedSearch, false);
  assert.equal(sonnet.addOn, true);
  assert.equal(haiku.addOn, false);
});

test("parse: the answer from its text blocks, cited blocks as prose spans with the cited passage, every result retrieved", () => {
  const parsed = parseAnthropicResponse(fixture("response-search.json"));
  assert.equal(parsed.provider, "anthropic");
  assert.equal(parsed.providerStatus, "end_turn");
  assert.equal(parsed.modelReported, "claude-haiku-5-5");
  assert.ok(parsed.text.startsWith("For a small agency"));
  assert.ok(!parsed.text.includes("\n\n\n"));
  // Four citations on three text blocks; each span is the block it is attached to.
  assert.deepEqual(
    parsed.cited.map((c) => [c.url, parsed.text.slice(c.start!, c.end!)]),
    [
      ["https://asana.com/uses/agency-project-management", "flexible task and portfolio views, with client-facing timelines"],
      ["https://www.tallyboard.com/agencies/", "built for agencies, with retainers and time tracking in one place"],
      ["https://zapier.com/blog/best-project-management-software/", "visual boards and automations, popular with creative teams"],
      ["https://www.g2.com/categories/project-management", "visual boards and automations, popular with creative teams"],
    ],
  );
  assert.ok(parsed.cited.every((c) => c.prose === true));
  assert.equal(parsed.cited[1]!.passage, "Track retainers, time and projects in one place, built for agencies of 5 to 50 people.");
  // Six results over two searches (one URL twice): nothing beyond what the provider sent.
  assert.equal(parsed.retrieved.length, 6);
  assert.deepEqual(parsed.search, { searched: true, searchCount: 2, toolCalls: 2, queries: ["best project management tools for small agencies", "Tallyboard vs Asana agencies"] });
  assert.deepEqual(parsed.usage, { inputTokens: 18214, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 412, reasoningTokens: 0, totalTokens: 18626, searchCalls: 2 });
  assert.deepEqual(parsed.searchErrors, []);
});

test("analysis: citations deduplicated by URL with Anthropic's passage, mentions found inside cited prose", () => {
  const envelope = {
    envelopeVersion: 1 as const,
    runId: input.runId,
    attempt: 1,
    engineId: haiku.id,
    engineVersion: 1,
    provider: "anthropic" as const,
    runSurface: "api" as const,
    market: { country: "US" },
    modelRequested: haiku.model,
    request: { ...buildAnthropicRequest(haiku, input), bodySha256: "" },
    response: { httpStatus: 200, headers: {}, bodyText: fixture("response-search.json"), bodySha256: "" },
    providerRequestId: null,
    providerResponseId: null,
    modelReported: null,
    timing: { startedAt: "", completedAt: "", latencyMs: 0 },
    usage: null,
    cost: null,
    outcome: { status: "succeeded" as const, retryable: false, errorCode: null, errorMessage: null, retryAfterMs: null },
    codeVersion: null,
    provenance: { timing: "measured" as const, usage: "measured" as const, cost: "estimated" as const },
  };
  const facts = analyzeEnvelope(envelope, profile);
  assert.deepEqual(
    facts.citations.cited.map((c) => [c.rank, c.owner, c.host]),
    [
      [1, "competitor", "asana.com"],
      [2, "own", "www.tallyboard.com"],
      [3, "third_party", "zapier.com"],
      [4, "third_party", "www.g2.com"],
    ],
  );
  assert.equal(facts.citations.cited[1]!.citedPassage, "Track retainers, time and projects in one place, built for agencies of 5 to 50 people.");
  // The retrieved URL cited too is marked so; the duplicate result counts twice.
  const own = facts.citations.retrieved.find((c) => c.owner === "own")!;
  assert.deepEqual([own.alsoCited, own.occurrences], [true, 2]);
  // Teamwork.com is named by its domain; "Notion" is ambiguous and waits for the judge.
  const named = facts.mentions.entities.filter((m) => m.status === "mentioned").map((m) => m.entityId);
  assert.deepEqual(named, ["comp-asana", "brand-tallyboard", "comp-monday", "comp-teamwork"]);
});

test("a successful attempt: the envelope, the key sent in x-api-key and never stored, the cost from list prices", async () => {
  const body = fixture("response-search.json");
  const { fn, calls } = fakeFetch(200, body, { "request-id": "req_011CU5abc", "anthropic-ratelimit-requests-remaining": "999", "set-cookie": "x=1" });
  const envelope = await executeAnthropic(haiku, input, { apiKey: "sk-ant-test", fetch: fn });
  assert.equal(new Headers(calls[0]!.init.headers).get("x-api-key"), "sk-ant-test");
  assert.ok(!JSON.stringify(envelope).includes("sk-ant-test"));
  assert.equal(envelope.request.bodySha256, createHash("sha256").update(envelope.request.bodyText).digest("hex"));
  assert.equal(envelope.providerRequestId, "req_011CU5abc");
  assert.deepEqual(envelope.response.headers, { "anthropic-ratelimit-requests-remaining": "999", "content-type": "application/json", "request-id": "req_011CU5abc" });
  assert.equal(envelope.providerResponseId, "msg_01H7tKq3vXb8rN2pW5yZc4Ds");
  assert.equal(envelope.modelReported, "claude-haiku-5-5");
  assert.deepEqual(envelope.outcome, { status: "succeeded", retryable: false, errorCode: null, errorMessage: null, retryAfterMs: null });
  // 18,214 in × $0.10/M + 412 out × $0.50/M + 2 searches × $10/1k
  assert.deepEqual(envelope.cost, {
    usd: 0.022027,
    priceTableVersion: "llm_prices@2026-10-20",
    components: { input: 0.001821, cachedInput: 0, cacheWrite: 0, output: 0.000206, search: 0.02 },
    provenance: "estimated",
  });
});

test("a prompt over 100,000 tokens is priced at Haiku's long-context rates", async () => {
  const body = JSON.parse(fixture("response-search.json"));
  body.usage = { input_tokens: 90_000, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 0, output_tokens: 1000, server_tool_use: { web_search_requests: 3 } };
  const envelope = await executeAnthropic(haiku, input, { apiKey: "k", fetch: fakeFetch(200, JSON.stringify(body)).fn });
  // 90k × $0.50/M + 20k × $0.05/M + 1k × $2.50/M + 3 × $0.01
  assert.deepEqual(envelope.cost?.components, { input: 0.045, cachedInput: 0.001, cacheWrite: 0, output: 0.0025, search: 0.03 });
});

test("failures: overloaded and rate limits retry, a low credit balance doesn't, an in-band search error retries", async () => {
  const overloaded = await executeAnthropic(haiku, input, { apiKey: "k", fetch: fakeFetch(529, fixture("error-overloaded.json"), { "retry-after": "3" }).fn });
  assert.deepEqual({ ...overloaded.outcome }, { status: "failed", retryable: true, errorCode: "overloaded_error", errorMessage: "Overloaded", retryAfterMs: 3000 });

  const credit = await executeAnthropic(haiku, input, { apiKey: "k", fetch: fakeFetch(400, fixture("error-credit.json")).fn });
  assert.deepEqual([credit.outcome.status, credit.outcome.retryable, credit.outcome.errorCode], ["failed", false, "invalid_request_error"]);

  const rate = await executeAnthropic(haiku, input, { apiKey: "k", fetch: fakeFetch(429, JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow down" } })).fn });
  assert.equal(rate.outcome.retryable, true);

  // HTTP 200, but the forced search failed: the answer without search isn't the measurement.
  const searchError = await executeAnthropic(haiku, input, { apiKey: "k", fetch: fakeFetch(200, fixture("response-search-error.json")).fn });
  assert.deepEqual([searchError.outcome.status, searchError.outcome.retryable, searchError.outcome.errorCode], ["failed", true, "search_too_many_requests"]);
  // Failed searches aren't billed.
  assert.equal(searchError.usage?.searchCalls, 0);

  const cut = JSON.parse(fixture("response-search.json"));
  cut.stop_reason = "max_tokens";
  const incomplete = await executeAnthropic(haiku, input, { apiKey: "k", fetch: fakeFetch(200, JSON.stringify(cut)).fn });
  assert.deepEqual([incomplete.outcome.status, incomplete.outcome.errorCode], ["incomplete", "max_tokens"]);

  const offline = await executeAnthropic(haiku, input, {
    apiKey: "k",
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  assert.deepEqual([offline.response.httpStatus, offline.outcome.errorCode, offline.outcome.retryable], [null, "network_error", true]);
});

test("did it search? Sonnet answering from memory is a run that didn't search, not a failure", async () => {
  const envelope = await executeAnthropic(sonnet, input, { apiKey: "k", fetch: fakeFetch(200, fixture("response-sonnet-no-search.json")).fn });
  assert.equal(envelope.outcome.status, "succeeded");
  const parsed = parseAnthropicResponse(fixture("response-sonnet-no-search.json"));
  assert.deepEqual(parsed.search, { searched: false, searchCount: 0, toolCalls: 0, queries: [] });
  assert.deepEqual([parsed.cited, parsed.retrieved], [[], []]);
  // 2,104 in × $2/M + 61 out × $10/M, no search
  assert.equal(envelope.cost?.usd, 0.004818);
});
