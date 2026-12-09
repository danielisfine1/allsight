import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_EXPLORER, explorerHref, explorerParams, parseExplorerState } from "./explorer-state";

test("defaults stay out of the URL", () => {
  assert.deepEqual(parseExplorerState(new URLSearchParams()), DEFAULT_EXPLORER);
  assert.deepEqual(explorerParams(DEFAULT_EXPLORER), []);
});

test("a state survives the URL: metrics, breakdowns, filters with commas, negation, options", () => {
  const state = {
    ...DEFAULT_EXPLORER,
    metrics: ["crawler_requests", "mention_rate"] as const,
    by: ["crawler", "status_class"] as const,
    where: [
      { dim: "status_class" as const, op: "not_in" as const, values: ["refused"] },
      { dim: "entity" as const, op: "in" as const, values: ["acme, inc.", "brand"] },
    ],
    src: "cloudflare" as const,
    top: 12,
    index: true,
    layout: "multiples" as const,
  };
  const search = new URLSearchParams(explorerParams({ ...state, metrics: [...state.metrics], by: [...state.by] }));
  assert.deepEqual(parseExplorerState(search), { ...state, metrics: [...state.metrics], by: [...state.by] });
});

test("unknown ids, the control bar's dimensions, and extras are dropped", () => {
  const search = new URLSearchParams("metrics=nope,runs,runs,mention_rate,citations,citation_rate,page_score&by=engine,nope,prompt,market&where=platform:openai&where=nope:x&where=engine:a&where=engine:b&top=99");
  const state = parseExplorerState(search);
  assert.deepEqual(state.metrics, ["runs", "mention_rate", "citations", "citation_rate"]);
  assert.deepEqual(state.by, ["engine", "prompt"]);
  assert.deepEqual(state.where, [{ dim: "engine", op: "in", values: ["a"] }]);
  assert.equal(state.top, 7);
});

test("explorerHref keeps the control bar's params and changes only the Explorer's", () => {
  const current = new URLSearchParams("range=90d&platform=openai&metrics=runs&by=engine");
  assert.equal(explorerHref("/o/s/explorer", current, { by: [] }), "/o/s/explorer?range=90d&platform=openai&metrics=runs");
  assert.equal(explorerHref("/o/s/explorer", new URLSearchParams(), {}), "/o/s/explorer");
});
