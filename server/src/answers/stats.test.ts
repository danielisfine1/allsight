import assert from "node:assert/strict";
import { test } from "node:test";
import { wilson } from "../api/stats.ts";
import { pooled } from "./stats.ts";

test("one prompt is one cell: its Wilson interval", () => {
  assert.deepEqual(pooled([{ k: 7, n: 10 }]), { k: 7, n: 10, ...wilson(7, 10), method: "wilson", prompts: 1 });
  assert.deepEqual(pooled([{ k: 3, n: 10 }, { k: 0, n: 0 }]).method, "wilson");
});

test("prompts that differ widen the interval beyond a binomial on all runs; the same data gives the same interval", () => {
  // 10 prompts × 30 runs: half always name the brand, half never. 150 of 300.
  const split = Array.from({ length: 10 }, (_, i) => ({ k: i % 2 ? 30 : 0, n: 30 }));
  const a = pooled(split);
  assert.deepEqual([a.k, a.n, a.method, a.prompts], [150, 300, "cluster_bootstrap", 10]);
  const naive = wilson(150, 300);
  assert.ok(a.hi - a.lo > 2 * (naive.hi - naive.lo), `${a.lo}–${a.hi} vs ${naive.lo}–${naive.hi}`);
  assert.ok(a.lo < 0.5 && a.hi > 0.5);
  assert.deepEqual(pooled(split), a);
  // Prompts alike: close to the binomial's width.
  const alike = pooled(Array.from({ length: 10 }, () => ({ k: 15, n: 30 })));
  assert.ok(alike.hi - alike.lo < 1.5 * (naive.hi - naive.lo));
});
