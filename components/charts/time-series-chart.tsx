"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine, Tooltip, XAxis, YAxis, useXAxisScale } from "recharts";
import type { DotItemDotProps, TooltipContentProps } from "recharts";
import { ChartContainer } from "@/components/ui/chart";
import { useLogDecision } from "@/components/decisions/log-decision";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { GAP_REASONS } from "@/lib/data/catalog";
import type { Annotation, Point } from "@/lib/data/types";
import { toMs } from "@/lib/dates";
import { formatChange, formatCount, formatDate } from "@/lib/format";
import { DecisionRail } from "./decision-rail";
import {
  bucketLabel,
  describePoint,
  domainOf,
  formatValue,
  gapAt,
  gapSpan,
  keys,
  plotGaps,
  rowsFor,
  ticksFor,
  timeToX,
  type ChartModel,
  type Row,
} from "./model";

// The Recharts engine behind the chart wrapper. Line grammar (06 §5): solid
// 2 px observed, same hue at 45 % for the comparison, dashed only for
// incomplete buckets, a 12 % band for a sampled value's likely range, hatching
// for data gaps. One tooltip lists every series at the hovered bucket; the
// arrow keys move it (Recharts' accessibility layer).

const DAY = 86_400_000;

export function TimeSeriesChart({
  model,
  hidden,
  height = 240,
  timezone,
  hrefFor,
}: {
  model: ChartModel;
  hidden: Set<string>;
  height?: number;
  timezone: string;
  hrefFor: (a: Annotation) => string | null;
}) {
  const hatchId = `hatch-${useId().replace(/:/g, "")}`;
  const rows = useMemo(() => rowsFor(model), [model]);
  const domain = domainOf(model);
  const ticks = ticksFor(model);
  const gaps = plotGaps(model);
  const visible = model.series.filter((s) => !hidden.has(s.id));
  const [layout, setLayout] = useState<{ a: number; b: number } | null>(null);
  const [active, setActive] = useState<Annotation | null>(null);
  // Animate once on first render, never on refetch (06 §7).
  const [animate, setAnimate] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setAnimate(false), 400);
    return () => clearTimeout(timer);
  }, []);

  const yDomain: [number, number | "auto"] = model.unit === "ratio" ? [0, 1] : model.unit === "score" ? [0, 100] : [0, "auto"];
  const yFormat = (v: number) => (model.unit === "ratio" ? `${Math.round(v * 100)}%` : model.unit === "score" ? String(v) : formatCount(v, { compact: true }));

  const xOf = layout
    ? (at: string) => {
        const t = Math.min(domain[1], Math.max(domain[0], timeToX(at)));
        return layout.a + ((t - domain[0]) / (domain[1] - domain[0])) * (layout.b - layout.a);
      }
    : null;

  const onLayout = useCallback((next: { a: number; b: number }) => setLayout(next), []);
  const log = useLogDecision();
  // The date under a pixel x, for the rail's ghost "+".
  const dateAt = layout
    ? (x: number) => {
        const t = domain[0] + ((Math.min(layout.b, Math.max(layout.a, x)) - layout.a) / (layout.b - layout.a)) * (domain[1] - domain[0]);
        return new Date(Math.min(t, domain[1] - 1)).toISOString().slice(0, 10);
      }
    : null;

  return (
    <div className="flex flex-col">
      <svg aria-hidden width="0" height="0" className="absolute">
        <defs>
          <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--chart-context)" strokeWidth="1.5" strokeOpacity="0.55" />
          </pattern>
        </defs>
      </svg>
      <ChartContainer config={{}} className="aspect-auto w-full" style={{ height }} initialDimension={{ width: 640, height }}>
        <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis
            dataKey="x"
            type="number"
            domain={domain}
            ticks={ticks}
            tickFormatter={(x: number) => formatDate(new Date(x).toISOString().slice(0, 10))}
            tickLine={false}
            axisLine={{ stroke: "var(--chart-axis)" }}
            tickMargin={6}
            className="tabular-nums"
          />
          <YAxis
            width={48}
            domain={yDomain}
            tickCount={5}
            tickFormatter={yFormat}
            tickLine={false}
            axisLine={false}
            allowDecimals={model.unit === "ratio"}
            className="tabular-nums"
          />
          {gaps.map((g) => {
            const [x1, x2] = gapSpan(g);
            return g.reason === "before_history" ? (
              <ReferenceLine
                key={`${g.from}-${g.reason}`}
                x={x2}
                stroke="var(--chart-axis)"
                ifOverflow="hidden"
                label={{ value: `Data from ${formatDate(new Date(x2).toISOString().slice(0, 10))}`, position: "insideTopLeft", fill: "var(--muted-foreground)", fontSize: 11 }}
              />
            ) : (
              <ReferenceArea key={`${g.from}-${g.reason}`} x1={x1} x2={x2} fill={`url(#${hatchId})`} fillOpacity={1} ifOverflow="hidden" />
            );
          })}
          {model.windows && (
            <>
              <ReferenceArea x1={toMs(model.windows.before.from)} x2={toMs(model.windows.before.to) + DAY} fill="var(--muted-foreground)" fillOpacity={0.07} ifOverflow="hidden" />
              {model.windows.settling && (
                <ReferenceArea x1={toMs(model.windows.settling.from)} x2={toMs(model.windows.settling.to) + DAY} fill={`url(#${hatchId})`} fillOpacity={1} ifOverflow="hidden" />
              )}
              <ReferenceArea x1={toMs(model.windows.after.from)} x2={toMs(model.windows.after.to) + DAY} fill="var(--accent-brand)" fillOpacity={0.08} ifOverflow="hidden" />
            </>
          )}
          <Tooltip
            cursor={{ stroke: "var(--chart-axis)", strokeWidth: 1 }}
            isAnimationActive={false}
            content={(props: TooltipContentProps) => <ChartTooltip {...props} model={model} hidden={hidden} />}
          />
          {visible.map((s) => [
            s.points.some((p) => p.lo !== undefined) && (
              <Area
                key={`${s.id}-band`}
                dataKey={keys.band(s.id)}
                fill={s.color}
                fillOpacity={0.12}
                stroke="none"
                isAnimationActive={false}
                activeDot={false}
                tooltipType="none"
                connectNulls={false}
              />
            ),
            s.compare && (
              <Line
                key={`${s.id}-cmp`}
                dataKey={keys.compare(s.id)}
                stroke={s.color}
                strokeOpacity={0.45}
                strokeWidth={1.5}
                dot={false}
                activeDot={false}
                isAnimationActive={animate}
                animationDuration={300}
                tooltipType="none"
              />
            ),
            <Line
              key={s.id}
              dataKey={keys.line(s.id)}
              name={s.label}
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)", fill: s.color }}
              isAnimationActive={animate}
              animationDuration={300}
              connectNulls={false}
            />,
            <Line
              key={`${s.id}-partial`}
              dataKey={keys.partial(s.id)}
              stroke={s.color}
              strokeWidth={2}
              strokeDasharray="4 2"
              dot={(p: DotItemDotProps) => <HollowDot key={`${s.id}-pd-${p.index}`} {...p} color={s.color} only={() => endsIncompleteRun(rows, s.id, p.index)} />}
              activeDot={false}
              isAnimationActive={false}
              tooltipType="none"
              connectNulls={false}
            />,
            <Line
              key={`${s.id}-low`}
              dataKey={keys.low(s.id)}
              stroke="none"
              dot={(p: DotItemDotProps) => <HollowDot key={`${s.id}-ld-${p.index}`} {...p} color={s.color} />}
              activeDot={false}
              isAnimationActive={false}
              tooltipType="none"
            />,
          ])}
          {active && active.type !== "data_gap" && <ReferenceLine x={timeToX(active.at)} stroke="var(--accent-brand)" strokeWidth={1} ifOverflow="hidden" />}
          <ScaleReporter domain={domain} onLayout={onLayout} />
        </ComposedChart>
      </ChartContainer>
      {(model.annotations.length > 0 || log) && height >= 120 && (
        <DecisionRail annotations={model.annotations} xOf={xOf} dateAt={dateAt} timezone={timezone} hrefFor={hrefFor} onActive={setActive} />
      )}
    </div>
  );
}

/** Reports where the engine puts the domain's ends, so the rail can use the same scale (05 §6.3). */
function ScaleReporter({ domain, onLayout }: { domain: [number, number]; onLayout: (layout: { a: number; b: number }) => void }) {
  const scale = useXAxisScale();
  const a = scale?.(domain[0]);
  const b = scale?.(domain[1]);
  useEffect(() => {
    if (a !== undefined && b !== undefined && Number.isFinite(a) && Number.isFinite(b)) onLayout({ a, b });
  }, [a, b, onLayout]);
  return null;
}

/** The hollow marker goes on the last point of each incomplete run (06 §5). */
function endsIncompleteRun(rows: Row[], id: string, index: number): boolean {
  const point = rows[index]?.[`${id}~point`] as Point | null;
  const next = rows[index + 1]?.[`${id}~point`] as Point | null | undefined;
  return !!point?.partial && !next?.partial;
}

function HollowDot({ cx, cy, payload, color, only }: DotItemDotProps & { color: string; only?: (row: Row) => boolean }) {
  if (cx === undefined || cy === undefined || !Number.isFinite(cy) || (only && !only(payload as Row))) return <g />;
  return <circle cx={cx} cy={cy} r={3.5} fill="var(--card)" stroke={color} strokeWidth={2} />;
}

function ChartTooltip({ active, payload, model, hidden }: TooltipContentProps & { model: ChartModel; hidden: Set<string> }) {
  const row = payload?.[0]?.payload as Row | undefined;
  if (!active || !row) return null;
  const lines = model.series
    .filter((s) => !hidden.has(s.id))
    .map((s) => ({ s, point: row[`${s.id}~point`] as Point | null, before: row[`${s.id}~cmppoint`] as Point | null }))
    .sort((p, q) => (q.point?.v ?? -1) - (p.point?.v ?? -1));
  const incomplete = lines.some((l) => l.point?.partial);

  return (
    <div className="grid max-w-sm min-w-56 gap-1.5 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium">
        {bucketLabel(row.bucket, model.grain)}
        {incomplete && <span className="font-normal text-muted-foreground"> · incomplete</span>}
      </p>
      {lines.map(({ s, point, before }) => {
        const gap = gapAt(s, row.bucket.from);
        const change =
          point && before && model.unit === "count" && before.v > 0
            ? formatChange((point.v - before.v) / before.v, "pct")
            : point && before && model.unit !== "count"
              ? model.unit === "ratio"
                ? formatChange(point.v - before.v, "pp")
                : `${point.v - before.v >= 0 ? "+" : "−"}${Math.abs(Math.round(point.v - before.v))} pts`
              : null;
        return (
          <div key={s.id} className="grid grid-cols-[auto_1fr] items-start gap-x-2">
            <span aria-hidden className="mt-1.5 h-0.5 w-3 rounded-full" style={{ background: s.color }} />
            <div className="flex flex-col">
              <div className="flex items-baseline justify-between gap-3">
                <span className="flex items-center gap-1 text-muted-foreground">
                  {s.label}
                  <ProvenanceGlyph provenance={s.provenance} className="size-3" />
                </span>
                <span className="font-medium tabular-nums">
                  {point ? formatValue(point.v, model.unit, { sampled: point.n !== undefined }) : gap ? "No data" : "—"}
                </span>
              </div>
              {point?.n !== undefined && <span className="text-muted-foreground">{describePoint(point, model.unit)}</span>}
              {!point && gap && <span className="text-muted-foreground">{GAP_REASONS[gap.reason]}</span>}
              {before && (
                <span className="text-muted-foreground tabular-nums">
                  Previous: {formatValue(before.v, model.unit, { sampled: before.n !== undefined })}
                  {change && ` (${change})`}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
