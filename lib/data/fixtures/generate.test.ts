import assert from "node:assert/strict";
import { test } from "node:test";
import type { AnalyticsQuery } from "../types";
import { runQuery, type Ctx } from "./generate";
import { profileOf } from "./tenants";

const NOW = new Date("2026-10-19T12:16:00Z");

function ctx(siteId: string): Ctx {
  return { profile: profileOf(siteId)!, today: "2026-10-19", now: NOW };
}

function q(partial: Partial<AnalyticsQuery>): AnalyticsQuery {
  return {
    scope: { siteIds: ["s_bakery"] },
    metrics: ["crawler_requests"],
    breakdown: [],
    filters: [],
    range: { from: "2026-09-21", to: "2026-10-18", tz: "site" },
    compare: { mode: "previous_period" },
    grain: "day",
    ...partial,
  };
}

test("fixtures are deterministic", () => {
  assert.deepEqual(runQuery(ctx("s_bakery"), q({})), runQuery(ctx("s_bakery"), q({})));
});

test("unique URLs are never the sum of their buckets", () => {
  const [series] = runQuery(ctx("s_bakery"), q({ metrics: ["crawler_urls_unique"] })).series;
  const sum = series.points.reduce((s, p) => s + p.v, 0);
  assert.ok(series.total.v < sum, `${series.total.v} < ${sum}`);
  assert.ok(series.total.v <= profileOf("s_bakery")!.pages);
});

test("every sampled point and total has k of n and an interval around the value", () => {
  const [series] = runQuery(ctx("s_bakery"), q({ metrics: ["mention_rate"] })).series;
  assert.equal(series.provenance, "sampled");
  for (const p of [...series.points, series.total]) {
    assert.ok(p.k !== undefined && p.n !== undefined && p.lo !== undefined && p.hi !== undefined);
    assert.ok(p.lo! <= p.v && p.v <= p.hi!);
  }
  assert.equal(typeof series.delta?.significant, "boolean");
});

test("measured deltas omit significance instead of saying false", () => {
  const [series] = runQuery(ctx("s_bakery"), q({})).series;
  assert.ok(series.delta);
  assert.equal("significant" in series.delta!, false);
});

test("a gap is missing data, not zero; GA4's delay and restatement show as a gap and partial points", () => {
  const [series] = runQuery(ctx("s_bakery"), q({ metrics: ["ai_referral_sessions"] })).series;
  assert.deepEqual(
    series.gaps.map((g) => g.reason),
    ["token_expired", "source_delay"],
  );
  assert.equal(series.points.some((p) => p.t >= "2026-10-03" && p.t <= "2026-10-05"), false);
  assert.ok(series.points.some((p) => p.partial));
  assert.equal(series.provenance, "reported");
});

test("a blocked crawler is a true zero: the series exists and its total is 0", () => {
  const res = runQuery(ctx("s_bakery"), q({ breakdown: ["platform"] }));
  const perplexity = res.series.find((s) => "platform" in s.key && s.key.platform === "perplexity");
  assert.ok(perplexity);
  assert.equal(perplexity!.total.v, 0);
});

test("a filter that matches nothing returns no series", () => {
  const res = runQuery(ctx("s_bakery"), q({ filters: [{ dim: "platform", op: "in", values: ["xai"] }] }));
  assert.equal(res.series.length, 0);
});

test("a filter the source can't apply is flagged, not silently ignored", () => {
  const [series] = runQuery(ctx("s_bakery"), q({ metrics: ["mention_rate"], filters: [{ dim: "device", op: "in", values: ["mobile"] }] })).series;
  assert.deepEqual(series.unsupportedFilters, ["device"]);
});

test("top-N with an All others bucket", () => {
  const res = runQuery(ctx("s_bakery"), q({ breakdown: ["platform"], limit: 3, rest: true }));
  assert.equal(res.series.length, 4);
  const rest = res.series[3].key;
  assert.ok("__rest__" in rest && rest.count === 6);
});

test("a source that isn't connected returns no series, and says so in sources", () => {
  const res = runQuery(ctx("s_florist"), q({ metrics: ["ai_referral_sessions"] }));
  assert.equal(res.series.length, 0);
  assert.equal(res.sources[0].status, "not_connected");
});

test("week grain clips the range's edges and marks them incomplete", () => {
  const [series] = runQuery(ctx("s_bakery"), q({ range: { from: "2026-09-24", to: "2026-10-18", tz: "site" }, grain: "week" })).series;
  assert.equal(series.points[0].t, "2026-09-24");
  assert.equal(series.points[0].partial, true);
  assert.equal(series.points.at(-1)!.partial, undefined);
});

test("a visibility score across a changed engine set isn't comparable", () => {
  const range = { from: "2026-09-21", to: "2026-10-18", tz: "site" as const };
  const [series] = runQuery(ctx("s_northwind"), q({ metrics: ["visibility_score"], range })).series;
  assert.equal(series.meta?.comparable, false);
});
