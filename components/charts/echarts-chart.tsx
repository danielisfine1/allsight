"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LineChart, ScatterChart } from "echarts/charts";
import { AxisPointerComponent, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { GAP_REASONS } from "@/lib/data/catalog";
import type { Annotation, Point } from "@/lib/data/types";
import type { IsoDate } from "@/lib/dates";
import { formatChange, formatCount, formatDate } from "@/lib/format";
import { DecisionRail } from "./decision-rail";
import { resolveColor, useChartTheme, useMediaFlags, withAlpha, type ChartTheme } from "./echarts-theme";
import {
  bucketLabel,
  bucketsFor,
  describePoint,
  domainOf,
  formatValue,
  gapAt,
  gapSpan,
  keys,
  plotGaps,
  rowsFor,
  timeToX,
  type Bucket,
  type ChartModel,
  type ChartSeries,
} from "./model";

// The dense-data engine behind the chart wrapper (D14, 05 §6.2–§6.3): Apache
// ECharts 6, tree-shaken to the line and scatter series it draws, loaded only
// where a chart asks for it (the Explorer: dense-chart.tsx loads this file on
// demand). Same line grammar as the Recharts engine (06 §5): solid observed,
// the same hue at 45 % for the comparison, dashed incomplete buckets with a
// hollow end, a 12 % band for a sampled value's likely range, hollow markers
// where too few runs make a rate, shaded gaps. Stacked panels share one time
// axis and one crosshair (05 §5.3: never a second y-axis); small multiples
// give each series its own panel on a shared y scale. Dragging across the
// plot selects a range (05 §5.1), a double click zooms out, and a click opens
// the point menu (05 §3). Canvas has no keyboard model of its own: the table
// view and the rail carry the same data and actions for keyboards.

// The brush needs the toolbox registered; it stays hidden (the frame has its own zoom buttons).
echarts.use([LineChart, ScatterChart, GridComponent, TooltipComponent, AxisPointerComponent, BrushComponent, ToolboxComponent, MarkAreaComponent, MarkLineComponent, CanvasRenderer]);

const DAY = 86_400_000;
const LEFT = 56;
const RIGHT = 16;
const LABEL = 22;
const GAP = 14;
const AXIS = 26;

export type PointTarget = { panel: number; series: ChartSeries; model: ChartModel; bucket: Bucket; point: Point | null };
export type PointAction = { label: string; onSelect: () => void };

export type DenseChartProps = {
  /** Stacked panels on one time axis; each one unit. */
  panels: ChartModel[];
  hidden: Set<string>;
  /** Each panel's plot height (small multiples: each cell's). */
  panelHeight?: number;
  timezone: string;
  hrefFor: (a: Annotation) => string | null;
  /** One panel per series of the first model, sharing its y scale. */
  multiples?: boolean;
  /** What the point menu offers for a clicked bucket of a series. */
  pointMenu?: (target: PointTarget) => PointAction[];
  /** A dragged range, or a double click (twice the range around its middle). */
  onZoom?: (range: { from: IsoDate; to: IsoDate }) => void;
};

type Cell = { model: ChartModel; panel: number; series: ChartSeries[]; label: string; title?: ChartSeries; left: number; top: number; width: number; height: number; xLabels: boolean };

const dateOf = (ms: number): IsoDate => new Date(ms).toISOString().slice(0, 10);

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function yFormat(unit: ChartModel["unit"]) {
  return (v: number) =>
    unit === "ratio" ? `${Math.round(v * 100)}%` : unit === "rank" ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : unit === "score" || unit === "index" ? String(Math.round(v)) : formatCount(v, { compact: true });
}

function layout(panels: ChartModel[], hidden: Set<string>, width: number, panelHeight: number, multiples: boolean): { cells: Cell[]; height: number } {
  if (!multiples) {
    const cells = panels.map((model, i) => ({
      model,
      panel: i,
      series: model.series.filter((s) => !hidden.has(s.id)),
      label: model.metricLabel,
      left: LEFT,
      top: LABEL + i * (panelHeight + LABEL + GAP),
      width: Math.max(40, width - LEFT - RIGHT),
      height: panelHeight,
      xLabels: i === panels.length - 1,
    }));
    return { cells, height: LABEL + panels.length * panelHeight + (panels.length - 1) * (LABEL + GAP) + AXIS };
  }
  const model = panels[0]!;
  const series = model.series.filter((s) => !hidden.has(s.id));
  const cols = width >= 960 ? 3 : width >= 560 ? 2 : 1;
  const cellWidth = width / cols;
  const rowHeight = LABEL + panelHeight + AXIS;
  const cells = series.map((s, i) => ({
    model,
    panel: 0,
    series: [s],
    label: s.label,
    title: s,
    left: (i % cols) * cellWidth + 44,
    top: Math.floor(i / cols) * rowHeight + LABEL,
    width: Math.max(40, cellWidth - 44 - RIGHT),
    height: panelHeight,
    xLabels: true,
  }));
  return { cells, height: Math.ceil(series.length / cols) * rowHeight };
}

function colorOf(s: ChartSeries, forced: boolean) {
  return forced ? resolveColor("CanvasText") : resolveColor(s.color);
}

const DASHES = ["solid", "dashed", "dotted"] as const;

/** A round number at or above v (1, 2, 5 × a power of ten), for a shared axis maximum. */
function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((m) => m * power >= v) ?? 10) * power;
}

function optionFor(cells: Cell[], theme: ChartTheme, flags: { forcedColors: boolean; reducedMotion: boolean }, active: Annotation | null, brush: boolean, animate: boolean) {
  const model0 = cells[0]!.model;
  const domain = domainOf(model0);
  const grid: object[] = [];
  const xAxis: object[] = [];
  const yAxis: object[] = [];
  const series: object[] = [];
  // Small multiples share one y scale.
  const sharedMax = cells.length > 1 && cells.every((c) => c.title) ? niceCeil(Math.max(0, ...cells.flatMap((c) => c.series.flatMap((s) => s.points.map((p) => p.hi ?? p.v))))) : undefined;

  cells.forEach((cell, i) => {
    const { model } = cell;
    const rows = rowsFor({ ...model, series: cell.series });
    grid.push({ left: cell.left, top: cell.top, width: cell.width, height: cell.height });
    xAxis.push({
      type: "time",
      gridIndex: i,
      min: domain[0],
      max: domain[1],
      splitNumber: 6,
      axisLine: { lineStyle: { color: theme.axis } },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: cell.xLabels, color: theme.muted, fontSize: 11, hideOverlap: true, formatter: (v: number) => formatDate(dateOf(v)) },
      axisPointer: { snap: true, label: { show: false }, lineStyle: { color: theme.axis } },
    });
    yAxis.push({
      type: "value",
      gridIndex: i,
      inverse: model.unit === "rank",
      min: model.unit === "rank" ? 1 : model.unit === "index" ? undefined : 0,
      max: model.unit === "ratio" ? 1 : sharedMax,
      scale: model.unit === "index" || model.unit === "rank",
      splitNumber: cell.height < 140 ? 2 : 4,
      axisLabel: { color: theme.muted, fontSize: 11, formatter: yFormat(model.unit) },
      splitLine: { lineStyle: { color: theme.grid } },
      axisLine: { show: false },
      axisTick: { show: false },
      minInterval: model.unit === "count" ? 1 : undefined,
    });

    // Gaps (hatched in the SVG engine; a shaded area here); before history, a blank area labelled at its right edge; the focused annotation.
    const gaps = plotGaps({ ...model, series: cell.series });
    const before = gaps.filter((g) => g.reason === "before_history");
    series.push({
      type: "line",
      xAxisIndex: i,
      yAxisIndex: i,
      data: [],
      silent: true,
      tooltip: { show: false },
      markArea: {
        silent: true,
        data: [
          ...gaps.filter((g) => g.reason !== "before_history").map((g) => gapSpan(g).map((x) => ({ xAxis: x, itemStyle: { color: withAlpha(theme.context, 0.16) } }))),
          ...before.map((g) => [
            { xAxis: gapSpan(g)[0], itemStyle: { color: "transparent" }, label: { show: i === 0, formatter: `Data from ${formatDate(dateOf(gapSpan(g)[1]))}`, position: "insideTopRight", color: theme.muted, fontSize: 11 } },
            { xAxis: gapSpan(g)[1] },
          ]),
        ],
      },
      markLine: {
        silent: true,
        symbol: "none",
        animation: false,
        label: { show: false },
        data: [
          ...before.map((g) => ({ xAxis: gapSpan(g)[1], lineStyle: { color: theme.axis, type: "solid", width: 1 } })),
          ...(active && active.type !== "data_gap" ? [{ xAxis: timeToX(active.at), lineStyle: { color: theme.accent, type: "solid", width: 1 } }] : []),
        ],
      },
    });

    cell.series.forEach((s, j) => {
      const color = colorOf(s, flags.forcedColors);
      const dash = flags.forcedColors ? DASHES[j % DASHES.length] : "solid";
      const at = (key: string) => rows.map((r) => [r.x, r[key] ?? null]);
      const base = { xAxisIndex: i, yAxisIndex: i, animation: animate && !flags.reducedMotion, animationDuration: 300 };
      if (s.points.some((p) => p.lo !== undefined)) {
        const stack = `band-${i}-${s.id}`;
        const band = rows.map((r) => r[keys.band(s.id)] as [number, number] | null);
        series.push({ ...base, type: "line", stack, data: rows.map((r, k) => [r.x, band[k]?.[0] ?? null]), lineStyle: { opacity: 0 }, showSymbol: false, silent: true, tooltip: { show: false } });
        series.push({
          ...base,
          type: "line",
          stack,
          data: rows.map((r, k) => [r.x, band[k] ? band[k]![1] - band[k]![0] : null]),
          lineStyle: { opacity: 0 },
          areaStyle: { color: withAlpha(color, 0.12) },
          showSymbol: false,
          silent: true,
          tooltip: { show: false },
        });
      }
      if (s.compare) {
        series.push({ ...base, type: "line", data: at(keys.compare(s.id)), lineStyle: { color: withAlpha(color, 0.45), width: 1.5, type: dash }, itemStyle: { color }, showSymbol: false, silent: true, connectNulls: false, sampling: "lttb" });
      }
      series.push({
        ...base,
        id: `${i}:${s.id}`,
        name: s.label,
        type: "line",
        data: at(keys.line(s.id)),
        lineStyle: { color, width: 2, type: dash },
        itemStyle: { color },
        showSymbol: false,
        symbolSize: 7,
        emphasis: { disabled: true },
        connectNulls: false,
        sampling: "lttb",
        large: rows.length > 2000,
      });
      series.push({
        ...base,
        type: "line",
        data: rows.map((r, k) => {
          const v = r[keys.partial(s.id)] as number | null;
          const point = r[`${s.id}~point`] as Point | null;
          const next = rows[k + 1]?.[`${s.id}~point`] as Point | null | undefined;
          // The hollow marker goes on the last point of each incomplete run.
          return point?.partial && !next?.partial && v !== null ? { value: [r.x, v], symbol: "emptyCircle", symbolSize: 7 } : [r.x, v];
        }),
        lineStyle: { color, width: 2, type: "dashed" },
        itemStyle: { color, borderColor: color, borderWidth: 2 },
        showSymbol: true,
        symbol: "none",
        silent: true,
        connectNulls: false,
      });
      const low = rows.filter((r) => r[keys.low(s.id)] !== null && r[keys.low(s.id)] !== undefined).map((r) => [r.x, r[keys.low(s.id)]]);
      if (low.length) {
        series.push({ ...base, type: "scatter", data: low, symbol: "emptyCircle", symbolSize: 7, itemStyle: { color, borderColor: color, borderWidth: 2 }, silent: true, large: low.length > 2000 });
      }
    });
  });

  return {
    animation: animate && !flags.reducedMotion,
    grid,
    xAxis,
    yAxis,
    series,
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    tooltip: { trigger: "axis", show: true, confine: true, transitionDuration: 0, backgroundColor: "transparent", borderWidth: 0, padding: 0, extraCssText: "box-shadow: none;" },
    ...(brush
      ? {
          toolbox: { show: false },
          brush: {
            xAxisIndex: "all",
            brushLink: "all",
            brushType: "lineX",
            brushMode: "single",
            transformable: false,
            removeOnClick: true,
            throttleType: "debounce",
            throttleDelay: 100,
            brushStyle: { color: withAlpha(theme.accent, 0.12), borderColor: withAlpha(theme.accent, 0.6), borderWidth: 1 },
            outOfBrush: { colorAlpha: 1 },
          },
        }
      : {}),
  };
}

/** One tooltip listing every series at the hovered bucket (05 §3), HTML for ECharts' tooltip box. */
function tooltipHtml(cells: Cell[], bucketIndex: number): string {
  const model0 = cells[0]!.model;
  const bucket = bucketsFor(model0)[bucketIndex];
  if (!bucket) return "";
  const lines: string[] = [];
  let incomplete = false;
  for (const cell of cells) {
    const multiPanel = cells.length > 1 && !cell.title;
    if (multiPanel && cell.series.length) lines.push(`<p class="mt-1 text-muted-foreground">${escapeHtml(cell.label)}</p>`);
    const rows = cell.series
      .map((s) => ({ s, point: s.points.find((p) => p.t === bucket.from) ?? null, before: s.compare?.[bucketIndex] ?? null }))
      .sort((p, q) => (q.point?.v ?? -1) - (p.point?.v ?? -1));
    for (const { s, point, before } of rows) {
      incomplete ||= !!point?.partial;
      const gap = gapAt(s, bucket.from);
      const unit = cell.model.unit;
      const value = point ? formatValue(point.v, unit, { sampled: point.lo !== undefined }) : gap ? "No data" : "—";
      const change =
        point && before && unit === "count" && before.v > 0
          ? formatChange((point.v - before.v) / before.v, "pct")
          : point && before && unit === "ratio"
            ? formatChange(point.v - before.v, "pp")
            : null;
      const detail = point && point.n !== undefined ? describePoint(point, unit) : !point && gap ? GAP_REASONS[gap.reason] : "";
      lines.push(
        `<div class="grid grid-cols-[auto_1fr] items-start gap-x-2"><span class="mt-1.5 h-0.5 w-3 rounded-full" style="background:${colorOf(s, false)}"></span>` +
          `<div class="flex flex-col"><div class="flex items-baseline justify-between gap-3"><span class="text-muted-foreground">${escapeHtml(s.label)}</span>` +
          `<span class="font-medium tabular-nums">${escapeHtml(value)}</span></div>` +
          (detail ? `<span class="text-muted-foreground">${escapeHtml(detail)}</span>` : "") +
          (before ? `<span class="text-muted-foreground tabular-nums">Previous: ${escapeHtml(formatValue(before.v, unit, { sampled: before.lo !== undefined }))}${change ? ` (${escapeHtml(change)})` : ""}</span>` : "") +
          `</div></div>`,
      );
    }
  }
  return (
    `<div class="grid max-w-sm min-w-56 gap-1.5 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">` +
    `<p class="font-medium">${escapeHtml(bucketLabel(bucket, model0.grain))}${incomplete ? `<span class="font-normal text-muted-foreground"> · incomplete</span>` : ""}</p>` +
    lines.join("") +
    `<p class="text-muted-foreground">Click for the rows behind it · drag to zoom</p></div>`
  );
}

export default function EChartsChart({ panels, hidden, panelHeight = 200, timezone, hrefFor, multiples = false, pointMenu, onZoom }: DenseChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [width, setWidth] = useState(0);
  const [rail, setRail] = useState<{ a: number; b: number } | null>(null);
  const [active, setActive] = useState<Annotation | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; target: PointTarget } | null>(null);
  const animated = useRef(false);
  const theme = useChartTheme();
  const flags = useMediaFlags();
  const model0 = panels[0]!;
  const domain = domainOf(model0);
  const { cells, height } = useMemo(() => layout(panels, hidden, width || 640, panelHeight, multiples), [panels, hidden, width, panelHeight, multiples]);
  const buckets = useMemo(() => bucketsFor(model0), [model0]);

  // Latest values for the event handlers, which are bound once.
  const live = useRef({ cells, buckets, pointMenu, onZoom, domain });
  useEffect(() => {
    live.current = { cells, buckets, pointMenu, onZoom, domain };
  });

  useEffect(() => {
    const el = host.current!;
    const chart = echarts.init(el, null, { renderer: "canvas" });
    chartRef.current = chart;
    const observer = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      chart.resize();
    });
    observer.observe(el);
    setWidth(el.clientWidth);

    const nearestBucket = (x: number) => {
      const { buckets } = live.current;
      let best = 0;
      buckets.forEach((b, i) => {
        if (Math.abs(b.x - x) < Math.abs(buckets[best]!.x - x)) best = i;
      });
      return best;
    };

    chart.getZr().on("click", (event) => {
      const { cells, buckets, pointMenu } = live.current;
      if (!pointMenu) return;
      const at = [event.offsetX, event.offsetY];
      const index = cells.findIndex((_, i) => chart.containPixel({ gridIndex: i }, at));
      if (index < 0) return;
      const cell = cells[index]!;
      const [x] = chart.convertFromPixel({ gridIndex: index }, at) as number[];
      const b = nearestBucket(x!);
      const bucket = buckets[b]!;
      // The series whose value at this bucket is drawn nearest the click.
      let pick: { s: ChartSeries; point: Point | null; d: number } | null = null;
      for (const s of cell.series) {
        const point = s.points.find((p) => p.t === bucket.from) ?? null;
        const y = point ? (chart.convertToPixel({ gridIndex: index }, [bucket.x, point.v]) as number[])[1]! : Number.POSITIVE_INFINITY;
        const d = Math.abs(y - event.offsetY);
        if (!pick || d < pick.d) pick = { s, point, d };
      }
      if (!pick) return;
      setMenu({ x: event.offsetX, y: event.offsetY, target: { panel: cell.panel, series: pick.s, model: cell.model, bucket, point: pick.point } });
    });

    chart.getZr().on("dblclick", () => {
      const { onZoom, domain } = live.current;
      if (!onZoom) return;
      const span = domain[1] - domain[0];
      onZoom({ from: dateOf(domain[0] - span / 2), to: dateOf(domain[1] + span / 2 - DAY) });
    });

    chart.on("brushEnd", (params) => {
      const { onZoom } = live.current;
      const area = (params as { areas?: { coordRange?: number[] }[] }).areas?.[0];
      const range = area?.coordRange;
      chart.dispatchAction({ type: "brush", areas: [] });
      if (!onZoom || !range || range.length < 2) return;
      const [a, b] = [Math.min(range[0]!, range[1]!), Math.max(range[0]!, range[1]!)];
      if (b - a < DAY / 2) return;
      const from = dateOf(a);
      const to = dateOf(b - 1);
      onZoom({ from, to: to < from ? from : to });
    });

    chart.on("finished", () => {
      const { cells, domain } = live.current;
      const last = cells.length - 1;
      if (last < 0) return;
      const a = chart.convertToPixel({ xAxisIndex: last }, domain[0]) as unknown as number;
      const b = chart.convertToPixel({ xAxisIndex: last }, domain[1]) as unknown as number;
      if (Number.isFinite(a) && Number.isFinite(b)) setRail((r) => (r && r.a === a && r.b === b ? r : { a, b }));
    });

    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !theme || !width) return;
    const option = optionFor(cells, theme, flags, active, !!onZoom, !animated.current);
    (option.tooltip as Record<string, unknown>).formatter = (params: unknown) => {
      const list = Array.isArray(params) ? params : [params];
      const x = (list[0] as { axisValue?: number } | undefined)?.axisValue;
      if (x === undefined) return "";
      let best = 0;
      buckets.forEach((b, i) => {
        if (Math.abs(b.x - x) < Math.abs(buckets[best]!.x - x)) best = i;
      });
      return tooltipHtml(cells, best);
    };
    chart.resize({ height });
    chart.setOption(option, { notMerge: true });
    animated.current = true;
    if (onZoom) chart.dispatchAction({ type: "takeGlobalCursor", key: "brush", brushOption: { brushType: "lineX", brushMode: "single" } });
  }, [cells, theme, flags, active, onZoom, height, width, buckets]);

  // The point menu replaces the tooltip while it is open.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (menu) chart.dispatchAction({ type: "hideTip" });
    chart.setOption({ tooltip: { show: !menu } });
  }, [menu]);

  const xOf = rail
    ? (at: string) => {
        const t = Math.min(domain[1], Math.max(domain[0], timeToX(at)));
        return rail.a + ((t - domain[0]) / (domain[1] - domain[0])) * (rail.b - rail.a);
      }
    : null;
  const dateAt = useCallback(
    (x: number) => {
      if (!rail) return model0.range.to;
      const t = domain[0] + ((Math.min(rail.b, Math.max(rail.a, x)) - rail.a) / (rail.b - rail.a)) * (domain[1] - domain[0]);
      return dateOf(Math.min(t, domain[1] - 1));
    },
    [rail, domain, model0.range.to],
  );
  const actions = menu && pointMenu ? pointMenu(menu.target) : [];

  return (
    <div className="flex flex-col">
      <div className="relative">
        {cells.map((cell, i) => (
          <div
            key={`${cell.panel}-${cell.title?.id ?? i}`}
            aria-hidden
            className="pointer-events-none absolute flex items-center gap-1.5 truncate text-xs text-muted-foreground"
            style={{ left: cell.title ? cell.left - 40 : 0, top: cell.top - LABEL + 2, width: cell.width + (cell.title ? 40 : LEFT) }}
          >
            {cell.title && <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: cell.title.color }} />}
            <span className="truncate font-medium text-foreground">{cell.label}</span>
            {cell.title ? <ProvenanceGlyph provenance={cell.title.provenance} className="size-3 shrink-0" /> : cell.series[0] && <ProvenanceGlyph provenance={cell.series[0].provenance} className="size-3 shrink-0" />}
          </div>
        ))}
        <div ref={host} role="presentation" className="w-full" style={{ height }} />
        {menu && actions.length > 0 && (
          <DropdownMenu open onOpenChange={(open) => !open && setMenu(null)}>
            <DropdownMenuTrigger
              nativeButton={false}
              render={<span aria-hidden className="pointer-events-none absolute size-px" style={{ left: menu.x, top: menu.y }} />}
            />
            <DropdownMenuContent className="w-60">
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  {menu.target.series.label} · {bucketLabel(menu.target.bucket, menu.target.model.grain)}
                  {menu.target.point ? `: ${formatValue(menu.target.point.v, menu.target.model.unit, { sampled: menu.target.point.lo !== undefined })}` : ""}
                </DropdownMenuLabel>
                {actions.map((a) => (
                  <DropdownMenuItem
                    key={a.label}
                    onClick={() => {
                      setMenu(null);
                      a.onSelect();
                    }}
                  >
                    {a.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {!multiples && (
        <DecisionRail annotations={model0.annotations} xOf={xOf} dateAt={rail ? dateAt : null} timezone={timezone} hrefFor={hrefFor} onActive={setActive} />
      )}
    </div>
  );
}
