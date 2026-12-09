import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays } from "@/lib/dates";
import type { AnalyticsQuery } from "../types";
import { answerOf, promptList } from "./answers";
import type { Ctx } from "./common";
import { assess, decisionsOf } from "./decisions";
import { runQuery } from "./generate";
import { inSegment, pageTable } from "./pages";
import { runsBetween, runsOn } from "./runs";
import { checklist } from "./setup";
import { profileOf } from "./tenants";

const NOW = new Date("2026-10-19T12:16:00Z");
const TODAY = "2026-10-19";
const RANGE = { from: "2026-09-21", to: "2026-10-18" };

function ctx(siteId: string): Ctx {
  return { profile: profileOf(siteId, NOW)!, today: TODAY, now: NOW };
}

function q(partial: Partial<AnalyticsQuery>): AnalyticsQuery {
  return { scope: { siteIds: ["s_bakery"] }, metrics: ["mention_rate"], breakdown: [], filters: [], range: { ...RANGE, tz: "site" }, compare: { mode: "none" }, grain: "day", ...partial };
}

test("site-level answer rates are the sums of the individual runs", () => {
  const c = ctx("s_bakery");
  const [series] = runQuery(c, q({ filters: [{ dim: "platform", op: "in", values: ["openai"] }] })).series;
  const runs = runsBetween(c, RANGE.from, RANGE.to, { platforms: ["openai"] }).filter((r) => r.status === "succeeded");
  assert.equal(series.total.n, runs.length);
  assert.equal(series.total.k, runs.filter((r) => r.mentioned).length);
});

test("failed runs aren't counted, and a paused prompt stops running when it's paused", () => {
  const c = ctx("s_bakery");
  const all = runsBetween(c, RANGE.from, RANGE.to);
  assert.ok(all.some((r) => r.status === "failed"));
  assert.ok(all.filter((r) => r.status === "failed").every((r) => !r.mentioned && !r.cited));
  const paused = all.filter((r) => r.promptId === "p_cafe");
  assert.ok(paused.length > 0);
  assert.ok(paused.every((r) => r.date <= addDays(TODAY, -12)), "no runs after the pause 12 days ago");
  assert.equal(runsOn(c, "openai", addDays(TODAY, -40)).some((r) => r.promptId === "p_bagels"), true, "archived 30 days ago, so it ran 40 days ago");
});

test("pages roll up to the site's crawler totals, and every page is crawled or not", () => {
  const c = ctx("s_bakery");
  const [site] = runQuery(c, q({ metrics: ["crawler_requests"] })).series;
  const table = pageTable(c, RANGE, null, []);
  const sum = table.metrics.reduce((s, m) => s + m.requests, 0);
  assert.ok(Math.abs(sum - site.total.v) / site.total.v < 0.03, `${sum} ≈ ${site.total.v}`);
  const crawled = table.metrics.filter((m) => m.requests > 0).length;
  const never = table.metrics.filter((m) => inSegment(m, "never_crawled", c, RANGE)).length;
  assert.equal(crawled + never, table.metrics.length);
  assert.equal(table.metrics.filter((m) => inSegment(m, "errors", c, RANGE)).length, 9, "the nine old /blog/ URLs that 404");
});

test("evidence sentences use the ladder's words and never claim cause", () => {
  const c = ctx("s_bakery");
  for (const d of decisionsOf(c).filter((x) => x.status !== "planned")) {
    for (const metric of ["crawler_requests", "citation_rate", "mention_rate"] as const) {
      const a = assess(c, d, metric);
      assert.doesNotMatch(a.evidenceText, /\b(caused|drove|because of|resulted in|led to)\b/i, a.evidenceText);
      const starts: Record<string, RegExp> = {
        insufficient_data: /^There isn't enough data yet to assess this\./,
        no_detectable_change: /moved .+ after this decision, which is within its normal variation/,
        change_confounded: /beyond normal variation, but \d+ other changes? overlaps? the same period/,
        correlated: /This is a correlation: it does not show the decision caused it\.$/,
      };
      assert.match(a.evidenceText, starts[a.evidence], `${d.id} ${metric}: ${a.evidenceText}`);
    }
  }
  const recent = decisionsOf(c).find((d) => d.id === "d_9c55")!;
  assert.equal(assess(c, recent, "citation_rate").evidence, "insufficient_data");
});

test("an answer names the brand exactly when the run says it mentioned it, at the spans it reports", () => {
  const c = ctx("s_bakery");
  const runs = runsBetween(c, "2026-10-10", "2026-10-18").filter((r) => r.status === "succeeded");
  for (const run of runs) {
    const answer = answerOf(c, run);
    for (const m of answer.mentions) assert.ok(c.profile.brand.names.concat(c.profile.competitors.map((x) => x.name)).includes(answer.text.slice(m.span[0], m.span[1])));
    assert.equal(answer.mentions.some((m) => m.kind === "brand"), run.mentioned, run.id);
    assert.equal(answer.citations.some((x) => x.kind === "cited" && x.owner === "own"), run.cited, run.id);
  }
});

test("the prompt list's run strips hold at most ten runs, and k never exceeds n", () => {
  const list = promptList(ctx("s_bakery"), RANGE, null, null);
  for (const p of list.prompts) {
    for (const r of p.results) {
      assert.ok(r.recent.length <= 10);
      assert.ok(r.mention.k <= r.mention.n && r.citation.k <= r.citation.n);
      assert.ok(r.mention.lo <= r.mention.hi);
    }
  }
  assert.equal(list.engines.find((e) => e.platform === "google"), undefined, "Gemini is not offered as an answer engine");
});

test("the checklist counts required and recommended steps; optional ones don't count", () => {
  const { counts, items } = checklist(ctx("s_florist"), "/acme/florist.io");
  assert.equal(counts.required.total + counts.recommended.total, 7);
  assert.equal(items.find((i) => i.id === "ga4")?.state, "todo");
  assert.ok(items.filter((i) => i.level === "optional").length >= 2);
});
