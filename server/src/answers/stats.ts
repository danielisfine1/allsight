// Pooled rates across prompts (02 §3.3, contract-for-ui §12.5): a rate over
// a prompt group or a whole site is not a binomial with n = all runs,
// because prompts differ greatly in their base rate. Its interval comes from
// a prompt-cluster bootstrap: resample the prompts with replacement, then the
// runs within each resampled prompt (a binomial draw at that prompt's own
// rate), and take the 2.5th and 97.5th percentiles of the pooled k ÷ n. One
// prompt is one cell: its Wilson interval.
//
// Deterministic: the generator is seeded from the clusters, so the same data
// gives the same interval every time it is read.

import type { PooledRate } from "../api/contract.ts";
import { seeded, wilson } from "../api/stats.ts";

export type Cluster = { k: number; n: number };

/** A binomial draw of n trials at p (n is small: runs of one prompt in a range). */
function binomial(n: number, p: number, random: () => number): number {
  if (p <= 0) return 0;
  if (p >= 1) return n;
  let k = 0;
  for (let i = 0; i < n; i++) if (random() < p) k++;
  return k;
}

export function pooled(clusters: Cluster[], resamples = 1000): PooledRate {
  const used = clusters.filter((c) => c.n > 0);
  const k = used.reduce((s, c) => s + c.k, 0);
  const n = used.reduce((s, c) => s + c.n, 0);
  if (used.length < 2) return { k, n, ...wilson(k, n), method: "wilson", prompts: used.length };
  const random = seeded(used.map((c) => `${c.k}/${c.n}`).join(","));
  const ratios: number[] = [];
  for (let i = 0; i < resamples; i++) {
    let rk = 0;
    let rn = 0;
    for (let j = 0; j < used.length; j++) {
      const c = used[Math.floor(random() * used.length)]!;
      rk += binomial(c.n, c.k / c.n, random);
      rn += c.n;
    }
    ratios.push(rk / rn);
  }
  ratios.sort((a, b) => a - b);
  const at = (q: number) => ratios[Math.min(ratios.length - 1, Math.max(0, Math.floor(q * ratios.length)))]!;
  return { k, n, lo: at(0.025), hi: at(0.975), method: "cluster_bootstrap", prompts: used.length };
}
