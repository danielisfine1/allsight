// The zone's WAF rules in AI Readiness's Cloudflare check (actions/readiness.ts),
// with no database: a crawler robots.txt allows but the rules block fails the
// check; one robots.txt disallows too is no contradiction; no conflict is a pass.
// Run: npm run test -w server

import assert from "node:assert/strict";
import { test } from "node:test";
import { CRAWLERS } from "../crawlers/registry.ts";
import type { RobotsView } from "../sitefetch/snapshots.ts";
import { withEdgeRules, type EdgeRules } from "./readiness.ts";

const crawler = (id: string) => CRAWLERS.find((c) => c.id === id)!;
const view = (disallowed: string[]): RobotsView =>
  ({ hosts: new Map([["example.com", {}]]), site: (token: string) => ({ state: disallowed.includes(token) ? "disallowed" : "allowed" }) }) as unknown as RobotsView;
type Check = { id: string; status: "pass" | "warn" | "fail" | "info" | "unknown"; summary: string; evidence: { label: string; detail?: string; status?: Check["status"] }[]; platforms?: string[] };
const result: Check = { id: "cloudflare.blocks", status: "info", summary: "No AI crawler requests in Cloudflare's logs in the last 28 days.", evidence: [] };
const edge = (blocks: EdgeRules["blocks"]): EdgeRules => ({ readAt: new Date("2026-10-20T08:00:00Z"), blocks });
const ui = () => true;

test("a crawler robots.txt allows but Cloudflare's AI Crawl Control rule blocks: fail, named, with its platform", () => {
  const r = withEdgeRules(result, edge([{ crawler: crawler("anthropic.claudebot"), by: "Cloudflare's AI Crawl Control rule", partial: false }]), view([]), ui);
  assert.equal(r.status, "fail");
  assert.match(r.summary, /ClaudeBot is blocked by Cloudflare's AI Crawl Control rule although robots.txt allows it/);
  assert.deepEqual(r.platforms, ["anthropic"]);
  assert.match(r.evidence[0]!.detail!, /rules read 2026-10-20/);
});

test("blocked on some paths only: warn", () => {
  assert.equal(withEdgeRules(result, edge([{ crawler: crawler("openai.gptbot"), by: "AllSight's block rule", partial: true }]), view([]), ui).status, "warn");
});

test("robots.txt disallows it too: no contradiction, a pass from the rules", () => {
  const r = withEdgeRules(result, edge([{ crawler: crawler("openai.gptbot"), by: "AllSight's block rule", partial: false }]), view(["GPTBot"]), ui);
  assert.equal(r.status, "pass");
  assert.equal(r.evidence.at(-1)!.status, "pass");
});

test("without the zone's rules, or without robots.txt, the check is as it was", () => {
  assert.deepEqual(withEdgeRules(result, null, view([]), ui), result);
  const none = { hosts: new Map(), site: () => ({ state: "unknown" }) } as unknown as RobotsView;
  assert.deepEqual(withEdgeRules(result, edge([{ crawler: crawler("openai.gptbot"), by: "x", partial: false }]), none, ui), result);
});
