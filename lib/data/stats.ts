// The interval and significance maths the fixtures use for sampled rates.
// The real backend names its method on every total (contract-for-ui §2, §12.5);
// these are the same textbook methods: Wilson 95 % and a two-proportion test.

const Z = 1.96;

/** Wilson score interval for k successes in n runs. */
export function wilson(k: number, n: number): { lo: number; hi: number } {
  if (n === 0) return { lo: 0, hi: 1 };
  const p = k / n;
  const denom = 1 + (Z * Z) / n;
  const centre = (p + (Z * Z) / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / denom;
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

/** Is k1/n1 different from k2/n2 at the 95 % level (pooled two-proportion z-test)? */
export function proportionsDiffer(k1: number, n1: number, k2: number, n2: number): boolean {
  if (n1 === 0 || n2 === 0) return false;
  const pooled = (k1 + k2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (se === 0) return false;
  return Math.abs(k1 / n1 - k2 / n2) / se > Z;
}

/** A small deterministic PRNG (mulberry32) seeded from a string, so fixtures never change between renders. */
export function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A rate pooled over prompts with its prompt-cluster bootstrap interval (backend 02 §3.3):
 * resample prompts, then runs within each; one prompt is its Wilson interval.
 * The server's is server/src/answers/stats.ts; this one serves the demo fixtures.
 */
export function pooledRate(clusters: { k: number; n: number }[], resamples = 400) {
  const used = clusters.filter((c) => c.n > 0);
  const k = used.reduce((s, c) => s + c.k, 0);
  const n = used.reduce((s, c) => s + c.n, 0);
  if (used.length < 2) return { k, n, ...wilson(k, n), method: "wilson" as const, prompts: used.length };
  const random = seeded(used.map((c) => `${c.k}/${c.n}`).join(","));
  const ratios: number[] = [];
  for (let i = 0; i < resamples; i++) {
    let rk = 0;
    let rn = 0;
    for (let j = 0; j < used.length; j++) {
      const c = used[Math.floor(random() * used.length)];
      for (let r = 0; r < c.n; r++) if (random() < c.k / c.n) rk++;
      rn += c.n;
    }
    ratios.push(rk / rn);
  }
  ratios.sort((a, b) => a - b);
  const at = (q: number) => ratios[Math.min(ratios.length - 1, Math.floor(q * ratios.length))];
  return { k, n, lo: at(0.025), hi: at(0.975), method: "cluster_bootstrap" as const, prompts: used.length };
}
