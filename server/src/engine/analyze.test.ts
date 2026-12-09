// The whole pipeline on a recorded response: one attempt's envelope →
// response facts, citations and mentions, each with its provenance class.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { analyzeEnvelope } from "./analyze.ts";
import { tallyboardProfile as profile } from "./fixtures/profile.ts";
import { executeOpenAi, openaiLunaSearchSpec } from "./openai/engine.ts";

const recorded = readFileSync(new URL("./openai/fixtures/response-search.json", import.meta.url), "utf8");
const replay = (async () => new Response(recorded, { status: 200, headers: { "x-request-id": "req_1" } })) as typeof fetch;

const envelope = await executeOpenAi(
  openaiLunaSearchSpec,
  { runId: "0199f0a0-0000-7000-8000-000000000002", attempt: 1, promptText: "What are the best project management tools for small agencies?", market: { country: "US" } },
  { apiKey: "k", fetch: replay },
);
const facts = analyzeEnvelope(envelope, profile);

test("response facts: searched, queries, the model, sampled via the API", () => {
  const { text, ...response } = facts.response;
  assert.ok(text.startsWith("For a small agency"));
  assert.deepEqual(response, {
    deriverVersion: "response@1",
    provenance: "sampled",
    runSurface: "api",
    answerChars: text.length,
    refusal: null,
    searched: true,
    searchCount: 2,
    toolCalls: 3,
    searchQueries: ["best project management tools for small agencies", "agency project management software 2026", "Tallyboard vs Asana retainer tracking"],
    modelReported: "gpt-6-luna",
    providerStatus: "completed",
    incompleteReason: null,
  });
  assert.equal(facts.engineId, "openai.luna.search");
});

test("citations: cited in answer order with owner, title and passage; retrieved with alsoCited", () => {
  assert.equal(facts.citations.deriverVersion, "citations@1");
  assert.deepEqual(
    facts.citations.cited.map((c) => ({ rank: c.rank, normalizedUrl: c.normalizedUrl, owner: c.owner, competitorId: c.competitorId, provenance: c.provenance })),
    [
      { rank: 1, normalizedUrl: "asana.com/uses/agency-project-management", owner: "competitor", competitorId: "comp-asana", provenance: "sampled" },
      { rank: 2, normalizedUrl: "www.tallyboard.com/agencies", owner: "own", competitorId: null, provenance: "sampled" },
      { rank: 3, normalizedUrl: "zapier.com/blog/best-project-management-software", owner: "third_party", competitorId: null, provenance: "sampled" },
      { rank: 4, normalizedUrl: "www.g2.com/categories/project-management", owner: "third_party", competitorId: null, provenance: "sampled" },
    ],
  );
  const own = facts.citations.cited[1]!;
  assert.equal(own.url, "https://www.tallyboard.com/agencies/?utm_source=chatgpt.com");
  assert.equal(own.title, "Tallyboard for agencies: retainers, time and projects");
  assert.deepEqual(own.tracking, { utm_source: "chatgpt.com" });
  assert.equal(facts.citations.cited[3]!.citedPassage, "retainer tracking");
  // Every cited URL is one the response carried, verbatim.
  for (const c of facts.citations.cited) assert.ok(recorded.includes(JSON.stringify(c.url)));

  assert.deepEqual(
    facts.citations.retrieved.map((c) => [c.rank, c.host, c.occurrences, c.alsoCited]),
    [
      [1, "asana.com", 2, true],
      [2, "zapier.com", 1, true],
      [3, "www.capterra.com", 1, false],
      [4, "monday.com", 1, false],
      [5, "www.tallyboard.com", 1, true],
      [6, "www.g2.com", 1, true],
    ],
  );
  assert.equal(facts.citations.retrieved.find((c) => c.host === "monday.com")?.owner, "competitor");
});

test("mentions: brand and competitors with rank and list position; citation markers don't count", () => {
  assert.equal(facts.mentions.deriverVersion, "mentions@1");
  assert.equal(facts.mentions.provenance, "sampled");
  assert.equal(facts.mentions.analysisProfileId, "profile-tallyboard-v1");
  assert.deepEqual(
    facts.mentions.entities.map((e) => [e.entityKind, e.entityId, e.status, e.textRank, e.listRank, e.occurrences]),
    [
      ["competitor", "comp-asana", "mentioned", 1, 1, 2],
      ["brand", "brand-tallyboard", "mentioned", 2, 2, 2],
      ["competitor", "comp-monday", "mentioned", 3, 3, 1],
      ["competitor", "comp-teamwork", "mentioned", 4, null, 1],
      ["competitor", "comp-notion", "unverified", null, null, 1],
    ],
  );
  // "[asana.com]" and "[tallyboard.com]" inside the citation markers are not mentions.
  assert.ok(facts.mentions.occurrences.every((o) => !o.text.includes(".com") || o.text === "Monday.com" || o.text === "Teamwork.com"));
  for (const o of facts.mentions.occurrences) assert.equal(facts.response.text.slice(o.start, o.end), o.text);
});

test("an attempt without an answer has no facts", async () => {
  const failed = await executeOpenAi(
    openaiLunaSearchSpec,
    { runId: "r", attempt: 2, promptText: "x", market: { country: "US" } },
    { apiKey: "k", fetch: (async () => new Response("{}", { status: 503 })) as typeof fetch },
  );
  assert.throws(() => analyzeEnvelope(failed, profile), /no answer/);
});
