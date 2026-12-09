// The home page's prices and its "where your $99 goes" breakdown (lib/plans.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { agencyMonthlyUsd, openBooks, runsPerMonth, SITE_PLANS, sitePlan } from "./plans";

test("a Starter month splits into AI runs, servers, card fees and what AllSight keeps", () => {
  assert.deepEqual(openBooks(sitePlan("starter")), { aiRunsUsd: 17.28, serversUsd: 1, cardFeesUsd: 4.21, keepsUsd: 76.51 });
});

test("every plan's parts add up to its price", () => {
  for (const plan of SITE_PLANS) {
    const b = openBooks(plan);
    const sum = Math.round((b.aiRunsUsd + b.serversUsd + b.cardFeesUsd + b.keepsUsd) * 100);
    assert.equal(sum, Math.round(plan.priceUsd * 100), plan.id);
  }
});

test("the free plan has no card fee", () => {
  assert.equal(openBooks(sitePlan("free")).cardFeesUsd, 0);
});

test("a slot is 60 runs a month", () => {
  assert.equal(runsPerMonth(sitePlan("starter").slots), 720);
  assert.equal(runsPerMonth(sitePlan("scale").slots), 6000);
});

test("an agency pays the workspace plus $69 a client", () => {
  assert.equal(agencyMonthlyUsd(1), 218);
  assert.equal(agencyMonthlyUsd(5), 494);
  assert.equal(agencyMonthlyUsd(20), 1529);
});
