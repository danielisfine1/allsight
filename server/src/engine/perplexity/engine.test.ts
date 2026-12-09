import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { analyzeAnswer } from "../analyze.ts";
import { tallyboardProfile as profile } from "../fixtures/profile.ts";
import type { RunInput } from "../types.ts";
import { AGENT_URL, buildPerplexityRequest, executePerplexity, perplexitySonarSearchSpec as spec } from "./engine.ts";
import { parsePerplexityResponse } from "./parse.ts";

// Fixtures follow the documented response shape (checked 2026-10-20); the
// smoke script (src/engine/smoke.ts --engine=perplexity.sonar.search --record=…)
// replaces them with a recorded answer once a key is set.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const input: RunInput = {
  runId: "0199f0a0-0000-7000-8000-000000000021",
  attempt: 1,
  promptText: "What are the best project management tools for small agencies?",
  market: { country: "us", language: "en" },
};

function fakeFetch(status: number, body: string, headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  return { fn, calls };
}

test("the request: the pinned model, the citation instruction, forced standard web search, one step, the market", () => {
  const request = buildPerplexityRequest(spec, input);
  assert.equal(request.url, AGENT_URL);
  assert.deepEqual(request.headers, { "content-type": "application/json" });
  assert.deepEqual(JSON.parse(request.bodyText), {
    model: "perplexity/sonar",
    input: input.promptText,
    tools: [{ type: "web_search", search_type: "web", user_location: { country: "US" } }],
    instructions: "Cite your sources inline using bracketed markers, one source per bracket, like [1][2].",
    tool_choice: "required",
    max_steps: 1,
    max_output_tokens: 4000,
    store: false,
    language_preference: "en",
  });
});

test("parse: markers become citations of the results they name; a marker naming no result is dropped, never invented", () => {
  const parsed = parsePerplexityResponse(fixture("response-search.json"));
  assert.equal(parsed.provider, "perplexity");
  assert.equal(parsed.providerStatus, "completed");
  assert.equal(parsed.modelReported, "perplexity/sonar");
  // [3][1] [2][web:4] [1] [5]; [9] names no result.
  assert.deepEqual(
    parsed.cited.map((c) => [parsed.text.slice(c.start!, c.end!), c.url]),
    [
      ["[3]", "https://asana.com/uses/agency-project-management"],
      ["[1]", "https://zapier.com/blog/best-project-management-software/"],
      ["[2]", "https://www.tallyboard.com/agencies/"],
      ["[web:4]", "https://www.reddit.com/r/agency/comments/1abcde/what_pm_tool_do_you_use/"],
      ["[1]", "https://zapier.com/blog/best-project-management-software/"],
      ["[5]", "https://www.capterra.com/project-management-software/"],
    ],
  );
  assert.ok(parsed.text.includes("[9]"));
  assert.equal(parsed.retrieved.length, 5);
  assert.deepEqual(parsed.search, {
    searched: true,
    searchCount: 1,
    toolCalls: 1,
    queries: ["best project management tools for small agencies", "agency project management software 2026"],
  });
  assert.deepEqual(parsed.usage, { inputTokens: 5120, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 188, reasoningTokens: 0, totalTokens: 5308, searchCalls: 1 });
});

test("url_citation annotations count too, with their offsets", () => {
  const body = JSON.parse(fixture("response-search.json"));
  body.output[1].content[0].annotations = [{ type: "url_citation", start_index: 0, end_index: 5, url: "https://monday.com/agencies", title: "monday.com" }];
  const parsed = parsePerplexityResponse(JSON.stringify(body));
  assert.deepEqual(parsed.cited[0], { url: "https://monday.com/agencies", title: "monday.com", start: 0, end: 5 });
  assert.equal(parsed.cited.length, 7);
});

test("analysis: markers aren't prose, so a mention needs the name in the text", () => {
  const facts = analyzeAnswer(parsePerplexityResponse(fixture("response-search.json")), profile);
  assert.deepEqual(
    facts.citations.cited.map((c) => [c.rank, c.owner, c.occurrences]),
    [
      [1, "competitor", 1],
      [2, "third_party", 2],
      [3, "own", 1],
      [4, "third_party", 1],
      [5, "third_party", 1],
    ],
  );
  assert.deepEqual(
    facts.mentions.entities.filter((m) => m.status === "mentioned").map((m) => m.entityId),
    ["comp-asana", "brand-tallyboard", "comp-monday", "comp-teamwork"],
  );
  assert.equal(facts.response.searched, true);
});

test("a successful attempt: bearer key never stored, cost from list prices", async () => {
  const { fn, calls } = fakeFetch(200, fixture("response-search.json"), { "x-request-id": "pplx-req-1" });
  const envelope = await executePerplexity(spec, input, { apiKey: "pplx-test", fetch: fn });
  assert.equal(new Headers(calls[0]!.init.headers).get("authorization"), "Bearer pplx-test");
  assert.ok(!JSON.stringify(envelope).includes("pplx-test"));
  assert.equal(envelope.providerRequestId, "pplx-req-1");
  assert.equal(envelope.outcome.status, "succeeded");
  // 5,120 in × $0.25/M + 188 out × $2.50/M + 1 search × $2.50/1k
  assert.deepEqual(envelope.cost, {
    usd: 0.00425,
    priceTableVersion: "llm_prices@2026-10-20",
    components: { input: 0.00128, cachedInput: 0, cacheWrite: 0, output: 0.00047, search: 0.0025 },
    provenance: "estimated",
  });
});

test("failures: rate limit retries, no credit doesn't, a failed response retries, incomplete keeps its answer", async () => {
  const rate = await executePerplexity(spec, input, { apiKey: "k", fetch: fakeFetch(429, fixture("error-rate-limit.json"), { "retry-after": "1" }).fn });
  assert.deepEqual([rate.outcome.retryable, rate.outcome.errorCode, rate.outcome.retryAfterMs], [true, "rate_limit_exceeded", 1000]);

  const credit = await executePerplexity(spec, input, { apiKey: "k", fetch: fakeFetch(402, fixture("error-no-credit.json")).fn });
  assert.deepEqual([credit.outcome.retryable, credit.outcome.errorCode], [false, "insufficient_quota"]);

  const failed = await executePerplexity(spec, input, {
    apiKey: "k",
    fetch: fakeFetch(200, JSON.stringify({ id: "x", status: "failed", model: "perplexity/sonar", output: [], error: { code: "internal_error", message: "boom" } })).fn,
  });
  assert.deepEqual([failed.outcome.status, failed.outcome.retryable, failed.outcome.errorCode], ["failed", true, "internal_error"]);

  const body = JSON.parse(fixture("response-search.json"));
  body.status = "incomplete";
  body.incomplete_details = { reason: "max_output_tokens" };
  const incomplete = await executePerplexity(spec, input, { apiKey: "k", fetch: fakeFetch(200, JSON.stringify(body)).fn });
  assert.deepEqual([incomplete.outcome.status, incomplete.outcome.errorCode], ["incomplete", "max_output_tokens"]);
});
