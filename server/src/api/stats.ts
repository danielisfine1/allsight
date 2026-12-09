// Intervals and tests (contract-for-ui §2, 06 §4), the textbook methods the
// response names in `method`: Wilson 95% for a proportion, a pooled
// two-proportion z-test, Newcombe's hybrid score interval for a difference of
// proportions, and a moving-block bootstrap over days for counts.

const Z = 1.959964;

export function wilson(k: number, n: number): { lo: number; hi: number } {
  if (n === 0) return { lo: 0, hi: 1 };
  const p = k / n;
  const denom = 1 + (Z * Z) / n;
  const centre = (p + (Z * Z) / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / denom;
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

/** Is k1/n1 different from k2/n2 at the 95% level (pooled two-proportion z-test)? */
export function proportionsDiffer(k1: number, n1: number, k2: number, n2: number): boolean {
  if (n1 === 0 || n2 === 0) return false;
  const pooled = (k1 + k2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (se === 0) return false;
  return Math.abs(k1 / n1 - k2 / n2) / se > Z;
}

/** Newcombe's hybrid score interval (method 10) for p_after − p_before. */
export function newcombe(kBefore: number, nBefore: number, kAfter: number, nAfter: number): { diff: number; lo: number; hi: number } {
  const p1 = kAfter / nAfter;
  const p2 = kBefore / nBefore;
  const w1 = wilson(kAfter, nAfter);
  const w2 = wilson(kBefore, nBefore);
  const diff = p1 - p2;
  return {
    diff,
    lo: diff - Math.sqrt((p1 - w1.lo) ** 2 + (w2.hi - p2) ** 2),
    hi: diff + Math.sqrt((w1.hi - p1) ** 2 + (p2 - w2.lo) ** 2),
  };
}

/** A small deterministic PRNG (mulberry32), so an assessment is the same every time it is computed. */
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

/** One moving-block bootstrap resample of a daily series (blocks keep the weekday cycle and autocorrelation). */
function resample(values: number[], block: number, random: () => number): number[] {
  const out: number[] = [];
  const starts = Math.max(1, values.length - block + 1);
  while (out.length < values.length) {
    const start = Math.floor(random() * starts);
    for (let i = start; i < start + block && out.length < values.length; i++) out.push(values[i % values.length]!);
  }
  return out;
}

const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length;

/**
 * 06 §4: the change in daily mean (after − before) and the relative change,
 * with 95% percentile intervals from a moving-block bootstrap (7-day
 * blocks, 2,000 resamples) of each window.
 */
export function blockBootstrap(before: number[], after: number[], seed: string, resamples = 2000, block = 7) {
  const random = seeded(seed);
  const diffs: number[] = [];
  const ratios: number[] = [];
  for (let i = 0; i < resamples; i++) {
    const b = mean(resample(before, block, random));
    const a = mean(resample(after, block, random));
    diffs.push(a - b);
    if (b > 0) ratios.push(a / b - 1);
  }
  const pct = (list: number[], q: number) => {
    const sorted = [...list].sort((x, y) => x - y);
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))]!;
  };
  return {
    diff: { lo: pct(diffs, 0.025), hi: pct(diffs, 0.975) },
    ratio: ratios.length === resamples ? { lo: pct(ratios, 0.025), hi: pct(ratios, 0.975) } : null,
  };
}
