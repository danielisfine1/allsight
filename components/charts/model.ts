// The chart layer's data contract (05 §6.3), engine-agnostic: series as the
// backend returns them, turned into rows a chart engine can draw, a text
// summary, and a CSV. Nothing here imports a chart library.

import { addDays, bucketsOf, toMs, type Grain, type IsoDate } from "@/lib/dates";
import { GAP_REASONS, PROVENANCE } from "@/lib/data/catalog";
import type { Annotation, Gap, Point, Provenance, Qualifier, Unit } from "@/lib/data/types";
import { formatChange, formatCount, formatDate, formatPercent, formatRange } from "@/lib/format";

export type ChartSeries = {
  id: string;
  label: string;
  /** A CSS colour: a palette slot, the context grey, or ink. */
  color: string;
  provenance: Provenance;
  /** "Cloudflare logs", "GA4", "API answers". */
  source: string;
  qualifiers: Qualifier[];
  points: Point[];
  compare?: Point[];
  gaps: Gap[];
};

/** rank: a position, 1 = first, drawn on an inverted axis; index: a series ÷ its first value × 100 (05 §5.3). */
export type ChartUnit = Unit | "rank" | "index";

export type ChartModel = {
  series: ChartSeries[];
  unit: ChartUnit;
  grain: Grain;
  range: { from: IsoDate; to: IsoDate };
  compareRange?: { from: IsoDate; to: IsoDate };
  annotations: (Annotation & { relevant: boolean })[];
  metricLabel: string;
  /** A decision's assessment windows, shaded on the plot (07 §4.2): before, settling (excluded), after. */
  windows?: { before: { from: IsoDate; to: IsoDate }; settling: { from: IsoDate; to: IsoDate } | null; after: { from: IsoDate; to: IsoDate } };
};

const DAY_MS = 86_400_000;

/** Sampled points with fewer runs than this get no line, only a hollow marker (contract §12.5). */
export const MIN_N_FOR_LINE = 5;

export type Bucket = { from: IsoDate; to: IsoDate; x: number };

/** Buckets on a continuous time axis: each point sits at its bucket's middle. */
export function bucketsFor(model: Pick<ChartModel, "range" | "grain">): Bucket[] {
  return bucketsOf(model.range.from, model.range.to, model.grain).map((b) => ({
    from: b.from,
    to: b.to,
    x: (toMs(b.from) + toMs(b.to) + DAY_MS) / 2,
  }));
}

export function domainOf(model: Pick<ChartModel, "range">): [number, number] {
  return [toMs(model.range.from), toMs(model.range.to) + DAY_MS];
}

export function timeToX(at: string): number {
  return Date.parse(at.length === 10 ? `${at}T00:00:00Z` : at);
}

export type Row = { x: number; bucket: Bucket; [key: string]: unknown };

export const keys = {
  line: (id: string) => id,
  partial: (id: string) => `${id}~partial`,
  band: (id: string) => `${id}~band`,
  low: (id: string) => `${id}~low`,
  compare: (id: string) => `${id}~cmp`,
};

/**
 * One row per bucket. A series' complete points go on its solid line, its
 * incomplete ones on a dashed line joined to their neighbours, and its
 * few-runs points on a marker-only key; gaps stay null so the line breaks.
 */
export function rowsFor(model: ChartModel): Row[] {
  const buckets = bucketsFor(model);
  const rows: Row[] = buckets.map((bucket) => ({ x: bucket.x, bucket }));
  for (const s of model.series) {
    const byDate = new Map(s.points.map((p) => [p.t, p]));
    const points = buckets.map((b) => byDate.get(b.from) ?? null);
    points.forEach((p, i) => {
      const row = rows[i];
      row[`${s.id}~point`] = p;
      const lowN = fewRuns(p);
      row[keys.line(s.id)] = p && !p.partial && !lowN ? p.v : null;
      row[keys.low(s.id)] = p && lowN ? p.v : null;
      row[keys.band(s.id)] = p && p.lo !== undefined && p.hi !== undefined && !lowN ? [p.lo, p.hi] : null;
      const cmp = s.compare?.[i];
      row[keys.compare(s.id)] = cmp ? cmp.v : null;
      row[`${s.id}~cmppoint`] = cmp ?? null;
      row[keys.partial(s.id)] = null;
    });
    points.forEach((p, i) => {
      if (!p?.partial) return;
      for (const j of [i - 1, i, i + 1]) {
        const q = points[j];
        if (q && !fewRuns(q)) rows[j][keys.partial(s.id)] = q.v;
      }
    });
  }
  return rows;
}

/** Ticks at bucket middles, at most about six; daily charts tick on Mondays, a week apart or more. */
export function ticksFor(model: Pick<ChartModel, "range" | "grain">): number[] {
  const buckets = bucketsFor(model);
  if (model.grain === "day" && buckets.length > 14) {
    const step = 7 * Math.ceil(buckets.length / 7 / 6);
    const start = Math.max(0, buckets.findIndex((b) => new Date(toMs(b.from)).getUTCDay() === 1));
    return buckets.filter((_, i) => i >= start && (i - start) % step === 0).map((b) => b.x);
  }
  const step = Math.max(1, Math.ceil(buckets.length / 6));
  return buckets.filter((_, i) => i % step === 0).map((b) => b.x);
}

export function formatValue(v: number, unit: ChartUnit, options: { sampled?: boolean; compact?: boolean } = {}): string {
  if (unit === "ratio") return formatPercent(v, { sampled: options.sampled });
  if (unit === "score" || unit === "index") return String(Math.round(v));
  if (unit === "rank") return v.toFixed(1);
  return formatCount(v, { compact: options.compact });
}

export function bucketLabel(bucket: Bucket, grain: Grain): string {
  if (grain === "day") return formatDate(bucket.from, { weekday: true });
  if (grain === "week") return bucket.from === bucket.to ? formatDate(bucket.from) : formatRange(bucket.from, bucket.to);
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${bucket.from}T12:00:00Z`));
}

/**
 * "7 of 10 runs (70 %, likely 40–89 %)" for sampled points, "41 of 50 (82 %)"
 * for a measured share, "2.3 over 7 runs" for a mean, the plain value otherwise.
 */
export function describePoint(p: Point, unit: ChartUnit, noun = "runs"): string {
  const value = formatValue(p.v, unit, { sampled: p.lo !== undefined });
  if (p.n === undefined) return value;
  if (p.k === undefined) return `${value} over ${formatCount(p.n)} ${noun}`;
  const share = `${formatCount(p.k)} of ${formatCount(p.n)} ${noun}`;
  if (p.lo === undefined || p.hi === undefined) return `${share} (${value})`;
  if (p.n < MIN_N_FOR_LINE) return `${share} (too few runs for a rate)`;
  return `${share} (${value}, likely ${formatPercent(p.lo, { sampled: true })}–${formatPercent(p.hi, { sampled: true })})`;
}

/** Too few runs behind a sampled rate or a mean to draw a line through it (contract §12.5). */
export const fewRuns = (p: Point | null | undefined) => !!p && p.n !== undefined && p.n < MIN_N_FOR_LINE && (p.lo !== undefined || p.k === undefined);

export function gapAt(s: ChartSeries, date: IsoDate): Gap | undefined {
  return s.gaps.find((g) => g.from <= date && date <= g.to);
}

/** Gaps drawn on the plot: the same gap on several series is drawn once. */
export function plotGaps(model: ChartModel): Gap[] {
  const seen = new Map<string, Gap>();
  for (const s of model.series) for (const g of s.gaps) seen.set(`${g.from}|${g.to}|${g.reason}`, g);
  return [...seen.values()].sort((a, b) => a.from.localeCompare(b.from));
}

export function gapSpan(g: Gap): [number, number] {
  return [toMs(g.from), toMs(addDays(g.to, 1))];
}

function sumOrRate(points: Point[], unit: ChartUnit): number | null {
  if (!points.length) return null;
  if (unit === "count") return points.reduce((s, p) => s + p.v, 0);
  if (points.every((p) => p.n !== undefined)) {
    const n = points.reduce((s, p) => s + (p.n ?? 0), 0);
    return n ? points.reduce((s, p) => s + (p.k ?? 0), 0) / n : null;
  }
  return points.reduce((s, p) => s + p.v, 0) / points.length;
}

/**
 * The visible text summary under every chart (09 §6.2): range, series, high,
 * low and latest values, change vs the comparison, annotations and gaps.
 */
export function summaryOf(model: ChartModel, hidden: Set<string>): string {
  const visible = model.series.filter((s) => !hidden.has(s.id));
  const parts: string[] = [`${model.metricLabel}, ${formatRange(model.range.from, model.range.to)}, by ${model.grain}.`];
  if (!visible.length) return `${parts[0]} No series to show.`;
  const sampled = (s: ChartSeries) => s.provenance === "sampled";
  for (const s of visible) {
    const real = s.points.filter((p) => !fewRuns(p));
    if (!real.length) {
      parts.push(`${s.label}: no data in this range.`);
      continue;
    }
    const high = real.reduce((a, b) => (b.v > a.v ? b : a));
    const low = real.reduce((a, b) => (b.v < a.v ? b : a));
    const last = s.points.at(-1)!;
    const total = sumOrRate(real, model.unit);
    const before = s.compare ? sumOrRate(s.compare, model.unit) : null;
    let line = `${s.label} (${PROVENANCE[s.provenance].label.toLowerCase()}, ${s.source})`;
    if (total !== null) line += `: ${model.unit === "count" ? "total" : "overall"} ${formatValue(total, model.unit, { sampled: sampled(s) })}`;
    line += `; highest ${formatValue(high.v, model.unit, { sampled: sampled(s) })} on ${formatDate(high.t)}, lowest ${formatValue(low.v, model.unit, { sampled: sampled(s) })} on ${formatDate(low.t)}`;
    line += `; latest ${formatValue(last.v, model.unit, { sampled: sampled(s) })} on ${formatDate(last.t)}${last.partial ? " (incomplete)" : ""}`;
    if (total !== null && before !== null && before !== 0) {
      line += model.unit === "count" ? `; ${formatChange((total - before) / before, "pct")} vs the comparison period` : `; ${formatChange(total - before, "pp")} vs the comparison period`;
    }
    parts.push(`${line}.`);
  }
  const gaps = plotGaps(model).filter((g) => g.reason !== "before_history");
  for (const g of gaps) parts.push(`No data ${formatRange(g.from, g.to)}: ${GAP_REASONS[g.reason].toLowerCase()}.`);
  const marks = model.annotations.filter((a) => a.type !== "data_gap");
  if (marks.length) {
    parts.push(
      `${marks.length} annotation${marks.length === 1 ? "" : "s"} in range: ${marks
        .map((a) => `${a.title} (${formatDate(a.at.slice(0, 10))})`)
        .join("; ")}.`,
    );
  }
  return parts.join(" ");
}

/** The chart's data as CSV, with provenance, source and k / n columns (contract-for-backend §15). */
export function csvOf(model: ChartModel): string {
  const header = ["date_from", "date_to", "series", "value", "k", "n", "lo", "hi", "partial", "provenance", "source", "compare_value"];
  const lines = [header.join(",")];
  const buckets = bucketsFor(model);
  for (const s of model.series) {
    const byDate = new Map(s.points.map((p) => [p.t, p]));
    buckets.forEach((b, i) => {
      const p = byDate.get(b.from);
      const gap = gapAt(s, b.from);
      const cells = [b.from, b.to, s.label, p?.v ?? "", p?.k ?? "", p?.n ?? "", p?.lo ?? "", p?.hi ?? "", p?.partial ? "true" : gap ? `gap:${gap.reason}` : "false", s.provenance, s.source, s.compare?.[i]?.v ?? ""];
      lines.push(cells.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c))).join(","));
    });
  }
  return lines.join("\n");
}
