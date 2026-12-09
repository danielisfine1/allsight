import assert from "node:assert/strict";
import { test } from "node:test";
import { promptList } from "./answers";
import { citationsReport, competitorsReport, promptDetail } from "./answer-reports";
import type { Ctx } from "./common";
import { runsBetween } from "./runs";
import { profileOf } from "./tenants";

// The demo site's Citations, Competitors and prompt detail agree with the
// prompt list and the runs they come from.

const NOW = new Date("2026-10-19T12:16:00Z");
const RANGE = { from: "2026-09-21", to: "2026-10-18" };
const ctx = (siteId: string): Ctx => ({ profile: profileOf(siteId, NOW)!, today: "2026-10-19", now: NOW });

test("citations: runs citing the site are the runs' own flags, per engine and pooled", () => {
  const c = ctx("s_bakery");
  const report = citationsReport(c, RANGE, null);
  const runs = runsBetween(c, RANGE.from, RANGE.to).filter((r) => r.status === "succeeded");
  assert.equal(report.runs, runs.length);
  assert.equal(report.citationRate.all.k, runs.filter((r) => r.cited).length);
  assert.equal(report.citationRate.all.method, "cluster_bootstrap");
  assert.ok(report.citationRate.all.lo <= report.citationRate.all.k / report.citationRate.all.n + 1e-9);
  assert.equal(report.citationRate.byEngine.reduce((s, r) => s + r.n, 0), runs.length);
  assert.ok(report.pages.length > 0 && report.domains.length > 0);
  assert.equal(report.totals.citations, report.totals.own + report.totals.competitor + report.totals.thirdParty);
});

test("competitors: the brand first, its rate the runs' mentioned flags; share of voice is presence-based", () => {
  const c = ctx("s_bakery");
  const report = competitorsReport(c, RANGE, ["openai"]);
  const runs = runsBetween(c, RANGE.from, RANGE.to, { platforms: ["openai"] }).filter((r) => r.status === "succeeded");
  assert.equal(report.entities[0].kind, "brand");
  assert.equal(report.entities[0].mention.k, runs.filter((r) => r.mentioned).length);
  assert.equal(report.shareOfVoice.all.n, runs.reduce((s, r) => s + r.competitors.length + (r.mentioned ? 1 : 0), 0));
});

test("prompt detail: the list's row, its runs, and null for another site's prompt", () => {
  const c = ctx("s_bakery");
  const row = promptList(c, RANGE, null, null).prompts[0];
  const detail = promptDetail(c, row.id, RANGE, null, null)!;
  assert.equal(detail.prompt.id, row.id);
  assert.equal(detail.series.length, row.results.length);
  assert.ok(detail.runs.length > 0 && detail.history.some((h) => h.what === "Created"));
  assert.equal(promptDetail(c, "p_nope", RANGE, null, null), null);
});
