// The Overview's "Pages that moved" windows (overview.ts moverWindows): the
// screen's range and compare period, complete days only, both sides the same
// length. No database.

import assert from "node:assert/strict";
import { test } from "node:test";
import { moverWindows } from "./overview.ts";

const today = "2026-10-20";

test("by default, the last 28 complete days against the 28 before", () => {
  assert.deepEqual(moverWindows(today, null, null), {
    cur: { from: "2026-09-22", to: "2026-10-19" },
    prev: { from: "2026-08-25", to: "2026-09-21" },
  });
});

test("a range that holds today loses today, and its compare period loses its last day", () => {
  assert.deepEqual(moverWindows(today, { from: "2026-10-14", to: "2026-10-20" }, { from: "2025-10-15", to: "2025-10-21" }), {
    cur: { from: "2026-10-14", to: "2026-10-19" },
    prev: { from: "2025-10-15", to: "2025-10-20" },
  });
  assert.deepEqual(moverWindows(today, { from: "2026-10-14", to: "2026-10-20" }, null), {
    cur: { from: "2026-10-14", to: "2026-10-19" },
    prev: { from: "2026-10-08", to: "2026-10-13" },
  });
});

test("today alone has no complete day to compare", () => {
  assert.equal(moverWindows(today, { from: today, to: today }, null), null);
});

// "Your website may be blocking AI crawlers" (overview.ts unseenNotice).
import { unseenNotice } from "./overview.ts";

const now = new Date("2026-10-20T14:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

test("a BD widget that sees other visits but no AI crawler for 6 hours raises the blocking notice", () => {
  const item = unseenNotice({ first_seen: hoursAgo(7), other: 11, ai: 0, bd: true, archive: false }, now);
  assert.equal(item?.title, "Your website may be blocking AI crawlers");
  assert.equal(item?.severity, "serious");
  assert.equal(item?.provenance, "estimated");
  assert.deepEqual(item?.actions.map((a) => a.section), ["setup/sources/logs", "crawlers"]);
});

test("no notice once an AI crawler got through, before the grace period, or with nothing seen", () => {
  assert.equal(unseenNotice({ first_seen: hoursAgo(7), other: 11, ai: 1, bd: true, archive: false }, now), null);
  assert.equal(unseenNotice({ first_seen: hoursAgo(1), other: 11, ai: 0, bd: true, archive: false }, now), null);
  assert.equal(unseenNotice({ first_seen: hoursAgo(3), other: 2, ai: 0, bd: true, archive: false }, now), null);
  assert.equal(unseenNotice({ first_seen: hoursAgo(7), other: 0, ai: 0, bd: true, archive: false }, now), null);
  assert.equal(unseenNotice({ first_seen: null, other: 0, ai: 0, bd: false, archive: false }, now), null);
});

test("on BD, 5 other visits in 2 hours with no AI crawler is enough", () => {
  assert.equal(unseenNotice({ first_seen: hoursAgo(2.5), other: 11, ai: 0, bd: true, archive: false }, now)?.id, "att_ai_crawlers_unseen");
});

test("with the archive connected, the notice doesn't ask to connect it", () => {
  const item = unseenNotice({ first_seen: hoursAgo(7), other: 3, ai: 0, bd: true, archive: true }, now);
  assert.deepEqual(item?.actions.map((a) => a.section), ["crawlers"]);
  assert.ok(!item?.evidence.includes("Connect the site's server log archive"));
});

test("other collectors get a gentler notice, after 3 days", () => {
  assert.equal(unseenNotice({ first_seen: hoursAgo(48), other: 5, ai: 0, bd: false, archive: false }, now), null);
  const item = unseenNotice({ first_seen: hoursAgo(80), other: 5, ai: 0, bd: false, archive: false }, now);
  assert.equal(item?.title, "No AI crawler has reached your site yet");
  assert.equal(item?.severity, "warning");
});
