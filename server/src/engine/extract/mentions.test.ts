import assert from "node:assert/strict";
import { test } from "node:test";
import { tallyboardProfile as profile } from "../fixtures/profile.ts";
import { linkTargets, matchMentions } from "./mentions.ts";
import type { AnalysisProfile } from "./profile.ts";

const ids = (text: string, p: AnalysisProfile = profile) =>
  matchMentions(text, p).entities.map((e) => `${e.entityId}:${e.status}:${e.textRank}`);

test("names match on word boundaries, case-insensitively", () => {
  assert.deepEqual(ids("Try tallyboard or ASANA."), ["brand-tallyboard:mentioned:1", "comp-asana:mentioned:2"]);
  assert.deepEqual(ids("Tallyboarding and Asanas are not names."), []);
  assert.deepEqual(ids("Tallyboard's retainers"), ["brand-tallyboard:mentioned:1"]);
  assert.deepEqual(ids("Tally  Board, again"), ["brand-tallyboard:mentioned:1"]);
});

test("domains in text count, with subdomains, but not inside a longer host", () => {
  const result = matchMentions("See blog.tallyboard.com/pricing and notasana.com.", profile);
  assert.deepEqual(
    result.occurrences.map((o) => [o.entityId, o.via, o.text]),
    [["brand-tallyboard", "domain", "blog.tallyboard.com"]],
  );
});

test("overlapping matches keep the longest", () => {
  const result = matchMentions("Monday.com is popular.", profile);
  assert.equal(result.occurrences.length, 1);
  assert.equal(result.occurrences[0]?.text, "Monday.com");
  assert.equal(result.occurrences[0]?.verified, true);
});

test("ambiguous aliases stay unverified and take no rank", () => {
  const result = matchMentions("Notion is fine. Asana too. Start on a monday.", profile);
  assert.deepEqual(
    result.entities.map((e) => [e.entityId, e.status, e.textRank]),
    [
      ["comp-notion", "unverified", null],
      ["comp-asana", "mentioned", 1],
      ["comp-monday", "unverified", null],
    ],
  );
});

test("list rank comes from the first mention's list item", () => {
  const text = "Top picks:\n\n1. Asana\n2. Tallyboard\n\nTallyboard suits retainers.";
  const brand = matchMentions(text, profile).entities.find((e) => e.entityId === "brand-tallyboard");
  assert.equal(brand?.textRank, 2);
  assert.equal(brand?.listRank, 2);
  assert.equal(brand?.occurrences, 2);
});

test("link targets and excluded ranges are not prose", () => {
  const text = "Read [the review](https://tallyboard.com/blog/asana-vs-us) and (cited) here.";
  assert.deepEqual(ids(text), []);
  assert.deepEqual(linkTargets(text).map((s) => text.slice(s.start, s.end)), ["(https://tallyboard.com/blog/asana-vs-us)"]);
  const marker = "Asana ([tallyboard.com](https://tallyboard.com/x))";
  const start = marker.indexOf("(");
  assert.deepEqual(matchMentions(marker, profile, { exclude: [{ start, end: marker.length }] }).entities.map((e) => e.entityId), ["comp-asana"]);
});

test("alias options: exact case, plural, no possessive", () => {
  const p: AnalysisProfile = {
    ...profile,
    brands: [
      {
        id: "b",
        name: "GATE",
        aliases: [
          { text: "GATE", exactCase: true, allowPossessive: false },
          { text: "Widget", allowPlural: true },
        ],
        domains: [],
      },
    ],
    competitors: [],
  };
  assert.deepEqual(ids("the gate", p), []);
  assert.deepEqual(ids("GATE is here", p), ["b:mentioned:1"]);
  assert.deepEqual(ids("GATE's plan", p), []);
  assert.deepEqual(ids("two widgets", p), ["b:mentioned:1"]);
});

test("spans point into the original text after normalisation", () => {
  const text = "ﬁrst: Ａsana";
  const occurrence = matchMentions(text, profile).occurrences[0];
  assert.equal(occurrence?.text, "Ａsana");
  assert.equal(text.slice(occurrence!.start, occurrence!.end), "Ａsana");
});
