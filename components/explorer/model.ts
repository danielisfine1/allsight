import type { ChartModel, ChartSeries } from "@/components/charts/model";
import { bucketsOf } from "@/lib/dates";
import type { Annotation, ExplorerDimension, ExplorerMetricId, ExplorerQuery, ExplorerResponse, ExplorerSeries, Point } from "@/lib/data/types";
import { DIMENSION_INFO, METRIC_INFO, seriesColor, seriesLabel, sourceLabel } from "./catalog";

// The Explorer's answer as the chart wrapper's models (05 §6.3): one panel per
// metric on one time axis (never a second y-axis, 05 §5.3), or one indexed
// panel ("Index to 100": each series ÷ its first value), the charted series
// only (the top N and All others), comparison points aligned to the current
// buckets by position.

/** Comparison points by bucket position, as the chart reads them (a hole where the comparison has no value). */
export function alignedCompare(s: ExplorerSeries, query: ExplorerQuery): Point[] | undefined {
  if (!s.compare?.points.length || !query.compare) return undefined;
  const byDate = new Map(s.compare.points.map((p) => [p.t, p]));
  const out: Point[] = [];
  bucketsOf(query.compare.from, query.compare.to, query.grain).forEach((b, i) => {
    const p = byDate.get(b.from);
    if (p) out[i] = p;
  });
  return out;
}

/** Each value ÷ the series' first value × 100; intervals scale with it. Null when the first value is 0 (nothing to index to). */
function indexed(points: Point[]): Point[] | null {
  const base = points.find((p) => p.v !== 0)?.v;
  if (!base) return null;
  const scale = (v: number | undefined) => (v === undefined ? undefined : (v / base) * 100);
  return points.map((p) => ({ ...p, v: scale(p.v)!, lo: scale(p.lo), hi: scale(p.hi) }));
}

export function byLabel(breakdown: ExplorerDimension[]): string {
  return breakdown.length ? ` by ${breakdown.map((d) => DIMENSION_INFO[d].label.toLowerCase()).join(" and ")}` : "";
}

export function chartModels(result: ExplorerResponse, query: ExplorerQuery, options: { index: boolean; annotations: Annotation[] }): ChartModel[] {
  const withMetric = query.metrics.length > 1;
  const answers = query.metrics.some((m) => METRIC_INFO[m].family === "answers");
  const annotations = options.annotations
    .filter((a) => a.type !== "data_gap" && (a.type !== "prompt_edit" || answers))
    .map((a) => ({ ...a, relevant: !a.relevantMetrics.length || a.relevantMetrics.some((m) => query.metrics.includes(m as ExplorerMetricId)) }));
  const base = {
    grain: query.grain,
    range: query.range,
    compareRange: query.compare ? { from: query.compare.from, to: query.compare.to } : undefined,
    annotations,
  };
  const toChart = (s: ExplorerSeries, slot: number): ChartSeries | null => {
    const compare = alignedCompare(s, query);
    let points = s.points;
    let before = compare;
    if (options.index) {
      const i = indexed(points);
      if (!i) return null;
      points = i;
      before = compare ? alignedIndexed(compare) : undefined;
    }
    return {
      id: s.id,
      label: seriesLabel(s, withMetric),
      color: seriesColor(s, slot),
      provenance: s.provenance,
      source: sourceLabel(s.source),
      qualifiers: s.qualifiers,
      points,
      compare: before,
      gaps: s.gaps,
    };
  };

  const charted = result.series.filter((s) => s.charted);
  if (options.index) {
    let slot = 0;
    const series = query.metrics.flatMap((m) => charted.filter((s) => s.metric === m).map((s) => toChart(s, slot++))).filter((s): s is ChartSeries => s !== null);
    return series.length ? [{ ...base, series, unit: "index", metricLabel: `Index, first value = 100${byLabel(query.breakdown)}` }] : [];
  }
  return query.metrics
    .map((m): ChartModel | null => {
      const mine = charted.filter((s) => s.metric === m);
      if (!mine.length) return null;
      return {
        ...base,
        // Without a breakdown, each metric's one series takes its own slot.
        series: mine.map((s, i) => toChart(s, query.breakdown.length ? i : query.metrics.indexOf(m))!),
        unit: mine[0]!.unit,
        metricLabel: `${METRIC_INFO[m].label}${byLabel(query.breakdown)}`,
      };
    })
    .filter((m): m is ChartModel => m !== null);
}

/** A sparse comparison array indexed to its own first value, positions kept. */
function alignedIndexed(points: Point[]): Point[] | undefined {
  const base = points.find((p) => p && p.v !== 0)?.v;
  if (!base) return undefined;
  const out: Point[] = [];
  points.forEach((p, i) => {
    if (p) out[i] = { ...p, v: (p.v / base) * 100, lo: p.lo === undefined ? undefined : (p.lo / base) * 100, hi: p.hi === undefined ? undefined : (p.hi / base) * 100 };
  });
  return out;
}
