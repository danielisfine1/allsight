import assert from "node:assert/strict";
import { test } from "node:test";
import {
  carriedQuery,
  DEFAULT_STATE,
  hrefWith,
  parseViewState,
  resolveCompare,
  resolveGrain,
  resolveRange,
  toSearchParams,
  withAutoToday,
} from "./url-state";

test("an empty query is the default state, and the default state is an empty query", () => {
  assert.deepEqual(parseViewState(new URLSearchParams()), DEFAULT_STATE);
  assert.equal(toSearchParams(DEFAULT_STATE).toString(), "");
});

test("a full state survives a round trip through the URL", () => {
  const query = "range=2026-09-01..2026-09-30&cmp=yoy&today=1&platform=openai,perplexity&folder=/Blog/&device=!mobile&m=mention_rate&grain=week&ann=d,g";
  const state = parseViewState(new URLSearchParams(query));
  assert.deepEqual(state.range, { from: "2026-09-01", to: "2026-09-30" });
  assert.equal(state.cmp, "yoy");
  assert.equal(state.today, true);
  assert.deepEqual(state.filters, [
    { dim: "platform", op: "in", values: ["openai", "perplexity"] },
    { dim: "folder", op: "in", values: ["/Blog/"] },
    { dim: "device", op: "not_in", values: ["mobile"] },
  ]);
  assert.equal(state.m, "mention_rate");
  assert.deepEqual(parseViewState(toSearchParams(state)), state);
});

test("unknown values are dropped, never guessed", () => {
  const state = parseViewState(new URLSearchParams("range=3w&cmp=lastweek&platform=foo,openai&grain=hour&m=bogus"));
  assert.deepEqual(state.range, DEFAULT_STATE.range);
  assert.equal(state.cmp, "prev");
  assert.deepEqual(state.filters, [{ dim: "platform", op: "in", values: ["openai"] }]);
  assert.equal(state.grain, "auto");
  assert.equal(state.m, "crawler_requests");
  assert.deepEqual(parseViewState(new URLSearchParams("range=2026-10-02..2026-10-01")).range, DEFAULT_STATE.range);
});

test("folders keep their case and gain a trailing slash", () => {
  const state = parseViewState({ folder: "/Docs" });
  assert.deepEqual(state.filters[0].values, ["/Docs/"]);
});

test("data gaps can't be hidden", () => {
  assert.deepEqual(parseViewState(new URLSearchParams("ann=d")).ann, ["d", "g"]);
});

test("Last 28 days means 28 complete days, or 28 days ending today when today is included", () => {
  const today = "2026-10-19";
  assert.deepEqual(resolveRange({ range: { preset: "28d" }, today: false }, today), {
    from: "2026-09-21",
    to: "2026-10-18",
    includesToday: false,
    days: 28,
  });
  const withToday = resolveRange({ range: { preset: "28d" }, today: true }, today);
  assert.equal(withToday.from, "2026-09-22");
  assert.equal(withToday.to, today);
  assert.equal(withToday.includesToday, true);
});

test("calendar presets", () => {
  assert.deepEqual(resolveRange({ range: { preset: "lm" }, today: false }, "2026-10-19").from, "2026-09-01");
  assert.deepEqual(resolveRange({ range: { preset: "lm" }, today: false }, "2026-10-19").to, "2026-09-30");
  // Month to date on the 1st has no complete day yet: today, partial.
  const mtd = resolveRange({ range: { preset: "mtd" }, today: false }, "2026-11-01");
  assert.equal(mtd.from, "2026-11-01");
  assert.equal(mtd.includesToday, true);
  assert.equal(resolveRange({ range: { preset: "all" }, today: false }, "2026-10-19", "2026-08-03").from, "2026-08-03");
});

test("compare periods", () => {
  const range = resolveRange({ range: { preset: "28d" }, today: false }, "2026-10-19");
  assert.deepEqual(resolveCompare("prev", range), { from: "2026-08-24", to: "2026-09-20", mode: "previous_period" });
  // Same period last year is weekday-aligned: 52 weeks back.
  assert.deepEqual(resolveCompare("yoy", range), { from: "2025-09-22", to: "2025-10-19", mode: "previous_year" });
  assert.equal(resolveCompare("off", range), null);
});

test("auto grain follows the range length", () => {
  const days = (n: number) => ({ from: "2026-01-01", to: "2026-01-01", includesToday: false, days: n });
  assert.equal(resolveGrain("auto", days(28)), "day");
  assert.equal(resolveGrain("auto", days(180)), "week");
  assert.equal(resolveGrain("auto", days(700)), "month");
  assert.equal(resolveGrain("week", days(28)), "week");
});

test("links carry the site context; another site drops its page filters", () => {
  const current = new URLSearchParams("range=90d&platform=openai&folder=/blog/&m=citation_rate");
  assert.equal(carriedQuery(current), "?range=90d&platform=openai&folder=%2Fblog%2F");
  assert.equal(carriedQuery(current, { otherSite: true }), "?range=90d&platform=openai");
});

test("hrefWith changes one thing and keeps params it doesn't own", () => {
  const current = new URLSearchParams("range=7d&rows=crawler_event");
  assert.equal(hrefWith("/acme/bakery.com", current, { cmp: "off" }), "/acme/bakery.com?range=7d&cmp=off&rows=crawler_event");
  assert.equal(hrefWith("/acme/bakery.com", new URLSearchParams("range=7d"), { range: { preset: "28d" } }), "/acme/bakery.com");
});

test("D27: a site with under a week of data includes today unless the URL says otherwise", () => {
  const today = "2026-10-20";
  assert.equal(withAutoToday(parseViewState(new URLSearchParams("")), today, "2026-10-19").today, true);
  assert.equal(withAutoToday(parseViewState(new URLSearchParams("")), today, undefined).today, true);
  assert.equal(withAutoToday(parseViewState(new URLSearchParams("")), today, "2026-09-01").today, false);
  assert.equal(withAutoToday(parseViewState(new URLSearchParams("today=0")), today, "2026-10-19").today, false);
  assert.equal(withAutoToday(parseViewState(new URLSearchParams("today=1")), today, "2026-09-01").today, true);
  assert.equal(toSearchParams({ ...parseViewState(new URLSearchParams("")), today: false, todayExplicit: true }).get("today"), "0");
});
