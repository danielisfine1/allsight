import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseOpenAiResponse } from "./parse.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("a web-search response: answer text, cited spans, consulted sources, searches", () => {
  const parsed = parseOpenAiResponse(fixture("response-search.json"));
  assert.equal(parsed.providerStatus, "completed");
  assert.equal(parsed.modelReported, "gpt-6-luna");
  assert.equal(parsed.providerResponseId, "resp_0a1b2c3d4e5f60718293a4b5c6d7e8f9");
  assert.ok(parsed.text.startsWith("For a small agency"));

  assert.equal(parsed.cited.length, 4);
  for (const ref of parsed.cited) {
    // Every span is the citation marker the model wrote, around the URL it cites.
    const marker = parsed.text.slice(ref.start!, ref.end!);
    assert.ok(marker.startsWith("([") && marker.includes(ref.url), marker);
  }
  assert.deepEqual(
    parsed.cited.map((c) => c.title),
    [
      "Project management for agencies | Asana",
      "Tallyboard for agencies: retainers, time and projects",
      "The best project management software in 2026 | Zapier",
      "Best Project Management Software | G2",
    ],
  );

  // Seven URL sources over two searches; the feed entry without a URL is skipped.
  assert.equal(parsed.retrieved.length, 7);
  assert.deepEqual(parsed.search, {
    searched: true,
    searchCount: 2,
    toolCalls: 3,
    queries: ["best project management tools for small agencies", "agency project management software 2026", "Tallyboard vs Asana retainer tracking"],
  });
  assert.deepEqual(parsed.usage, {
    inputTokens: 10412,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1186,
    reasoningTokens: 704,
    totalTokens: 11598,
    searchCalls: 2,
  });
});

test("an incomplete response: no answer, the reason, and the search it made", () => {
  const parsed = parseOpenAiResponse(fixture("response-incomplete.json"));
  assert.equal(parsed.providerStatus, "incomplete");
  assert.equal(parsed.incompleteReason, "max_output_tokens");
  assert.equal(parsed.text, "");
  assert.equal(parsed.search.searched, true);
  assert.deepEqual(parsed.search.queries, []);
});

const body = (output: unknown[]) => JSON.stringify({ id: "resp_x", status: "completed", model: "gpt-6-luna", output });
const message = (text: string, annotations: unknown[]) => ({
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text, annotations }],
});

test("no web_search_call means it did not search; a call without an action is a search", () => {
  assert.deepEqual(parseOpenAiResponse(body([message("From memory.", [])])).search, { searched: false, searchCount: 0, toolCalls: 0, queries: [] });
  const bare = parseOpenAiResponse(body([{ type: "web_search_call", id: "ws_1", status: "completed" }, message("x", [])]));
  assert.deepEqual(bare.search, { searched: true, searchCount: 1, toolCalls: 1, queries: [] });
  const failed = parseOpenAiResponse(body([{ type: "web_search_call", id: "ws_1", status: "failed", action: { type: "search", query: "q" } }]));
  assert.equal(failed.search.searched, false);
  assert.equal(failed.search.searchCount, 1);
});

test("annotation offsets in code points are converted after an emoji", () => {
  const text = "🚀 Launch fast ([acme.com](https://acme.com/))";
  const start = Array.from(text).indexOf("(");
  const end = Array.from(text).length;
  const parsed = parseOpenAiResponse(body([message(text, [{ type: "url_citation", start_index: start, end_index: end, url: "https://acme.com/", title: "Acme" }])]));
  const ref = parsed.cited[0]!;
  assert.equal(parsed.text.slice(ref.start!, ref.end!), "([acme.com](https://acme.com/))");
});

test("blocks are joined and offsets follow their block; bad spans keep the URL without a position", () => {
  const parsed = parseOpenAiResponse(
    body([
      message("First.", []),
      message("See [a](https://a.com/).", [
        { type: "url_citation", start_index: 4, end_index: 23, url: "https://a.com/", title: "A" },
        { type: "url_citation", start_index: 40, end_index: 90, url: "https://b.com/", title: "B" },
      ]),
      { type: "message", role: "assistant", content: [{ type: "refusal", refusal: "I can't help with that." }] },
    ]),
  );
  assert.equal(parsed.text, "First.\n\nSee [a](https://a.com/).");
  assert.deepEqual(parsed.cited, [
    { url: "https://a.com/", title: "A", start: 12, end: 31 },
    { url: "https://b.com/", title: "B", start: null, end: null },
  ]);
  assert.equal(parsed.refusal, "I can't help with that.");
});

test("a body that isn't a JSON object throws", () => {
  assert.throws(() => parseOpenAiResponse("[]"));
  assert.throws(() => parseOpenAiResponse("<html>"));
});
