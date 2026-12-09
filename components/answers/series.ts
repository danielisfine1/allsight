import { bucketsOf, type IsoDate } from "@/lib/dates";
import { wilson } from "@/lib/data/stats";
import type { Point } from "@/lib/data/types";

// Sampled rates per day read as points only from 5 runs (contract §12.5):
// a prompt run 1–3 times a day per engine would draw hollow markers and no
// line. Such series are summed into weeks instead, k of n per week with its
// Wilson interval, so the chart says something without overstating it.

/** "week" when most days of these series hold fewer than 5 runs. */
export function sampledGrain(series: Point[][]): "day" | "week" {
  const ns = series.flat().map((p) => p.n ?? 0).sort((a, b) => a - b);
  if (!ns.length) return "day";
  return ns[Math.floor(ns.length / 2)]! < 5 ? "week" : "day";
}

/** Daily k of n summed into the range's week buckets (a point is dated by its bucket's first day). */
export function toWeeks(points: Point[], range: { from: IsoDate; to: IsoDate }): Point[] {
  return bucketsOf(range.from, range.to, "week")
    .map((b) => {
      const mine = points.filter((p) => p.t >= b.from && p.t <= b.to);
      const k = mine.reduce((s, p) => s + (p.k ?? 0), 0);
      const n = mine.reduce((s, p) => s + (p.n ?? 0), 0);
      return { t: b.from, v: n ? k / n : 0, k, n, ...wilson(k, n) };
    })
    .filter((p) => p.n > 0);
}
