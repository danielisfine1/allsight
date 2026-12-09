import assert from "node:assert/strict";
import { test } from "node:test";
import { listItemAt, normalizeAnswer, originalRange } from "./normalize.ts";

test("NFKC text maps back to the original offsets", () => {
  // "ﬁ" (one char) becomes "fi" (two); the fullwidth Ａ becomes A.
  const answer = normalizeAnswer("Proﬁt at Ａcme");
  assert.equal(answer.text, "Profit at Acme");
  const at = answer.text.indexOf("Acme");
  assert.deepEqual(originalRange(answer, at, at + 4), { start: 9, end: 13 });
  assert.equal(answer.original.slice(9, 13), "Ａcme");
  // A span ending inside the expanded ligature still covers the whole original character.
  assert.deepEqual(originalRange(answer, 3, 4), { start: 3, end: 4 });
});

test("combining marks compose and keep their offsets", () => {
  const answer = normalizeAnswer("Café Acme");
  assert.equal(answer.text, "Café Acme");
  const at = answer.text.indexOf("Acme");
  assert.deepEqual(originalRange(answer, at, at + 4), { start: 6, end: 10 });
});

test("top-level list items are recorded with their ranges", () => {
  const text = [
    "Some options:",
    "",
    "1. **Acme** – good",
    "   - nested detail about Beta",
    "2. **Beta**",
    "",
    "3. Gamma",
    "Closing paragraph.",
    "- another list",
  ].join("\n");
  const answer = normalizeAnswer(text);
  assert.deepEqual(
    answer.lists.map(({ list, index, ordered }) => ({ list, index, ordered })),
    [
      { list: 0, index: 1, ordered: true },
      { list: 0, index: 2, ordered: true },
      { list: 0, index: 3, ordered: true },
      { list: 1, index: 1, ordered: false },
    ],
  );
  // The nested bullet belongs to item 1.
  assert.equal(listItemAt(answer, text.indexOf("Beta"))?.index, 1);
  assert.equal(listItemAt(answer, text.indexOf("**Beta**"))?.index, 2);
  assert.equal(listItemAt(answer, text.indexOf("Closing")), undefined);
});
