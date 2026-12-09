"use client";

import { useId, useRef, useState } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import { ChevronRight, Download, FlagTriangleRight, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useLogDecision } from "@/components/decisions/log-decision";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { usePending } from "@/components/pending";
import type { Annotation } from "@/lib/data/types";
import { cn } from "@/lib/utils";
import { ChartTable } from "./chart-table";
import { DenseChart, type PointAction, type PointTarget } from "./dense-chart";
import { csvOf, summaryOf, type ChartModel } from "./model";
import { TimeSeriesChart } from "./time-series-chart";

// Every chart sits in this frame (06 §9.4, 09 §6.2): a <figure> whose title
// states the takeaway, a toolbar (APG toolbar: arrow keys move between
// controls), a legend that toggles series, the table twin (`t`), a visible
// text summary, CSV export, a status line, and the empty / loading states.
// Two engines behind it (D14, 05 §6.3): Recharts by default; ECharts, loaded
// on demand, where a page asks for density (the Explorer), which can also
// stack several panels on one time axis.

export function ChartFrame({
  id,
  title,
  subtitle,
  controls,
  model,
  empty,
  status,
  timezone,
  hrefFor,
  height = 240,
  panels,
  engine = "recharts",
  multiples,
  pointMenu,
  onZoom,
  table: tableView,
  csv,
}: {
  id: string;
  title: string;
  subtitle: React.ReactNode;
  /** Chart-specific controls (metric switch, grain, layers): built from the ChartToolbar* parts below. */
  controls?: React.ReactNode;
  model: ChartModel | null;
  /** Shown instead of the plot when there's nothing to draw; the frame and title stay. */
  empty?: React.ReactNode;
  status: React.ReactNode;
  timezone: string;
  hrefFor: (a: Annotation) => string | null;
  height?: number;
  /** Stacked panels on one time axis, one unit each (05 §5.3); `model` is the first. ECharts only. */
  panels?: ChartModel[];
  /** "echarts": the dense-data engine, loaded only when drawn (D14: the Explorer). */
  engine?: "recharts" | "echarts";
  /** ECharts: one small panel per series of the first model, on a shared scale. */
  multiples?: boolean;
  /** ECharts: the point menu for a clicked bucket of a series (05 §3). */
  pointMenu?: (target: PointTarget) => PointAction[];
  /** ECharts: a dragged range or a double click becomes the page's range (05 §5.1). */
  onZoom?: (range: { from: string; to: string }) => void;
  /** The page's own table twin and CSV, when it has richer ones (the Explorer's). */
  table?: (hidden: Set<string>) => React.ReactNode;
  csv?: () => string;
}) {
  const uid = useId();
  const titleId = `${uid}-title`;
  const summaryId = `${uid}-summary`;
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [table, setTable] = useState(false);
  const { pending } = usePending();
  const log = useLogDecision();
  const figure = useRef<HTMLElement>(null);
  const drawable = model && !empty;
  const all = panels?.length ? panels : model ? [model] : [];
  const allSeries = all.flatMap((m) => m.series);

  function toggle(seriesId: string, only: boolean) {
    if (!model) return;
    setHidden((current) => {
      if (only) return new Set(allSeries.map((s) => s.id).filter((s) => s !== seriesId));
      const next = new Set(current);
      if (next.has(seriesId)) next.delete(seriesId);
      else if (next.size < allSeries.length - 1) next.add(seriesId);
      return next;
    });
  }

  function download() {
    if (!model) return;
    const url = URL.createObjectURL(new Blob([csv ? csv() : all.map(csvOf).join("\n")], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${id}-${model.range.from}-${model.range.to}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.key !== "t" || event.metaKey || event.ctrlKey || event.altKey || target.closest("input, textarea, [role=combobox]")) return;
    if (!drawable) return;
    setTable((t) => !t);
    // The focused chart or table is about to unmount: keep focus in the figure so `t` works again.
    figure.current?.focus();
  }

  return (
    <figure
      ref={figure}
      tabIndex={-1}
      id={id}
      role="group"
      aria-labelledby={titleId}
      aria-describedby={drawable ? summaryId : undefined}
      onKeyDown={onKeyDown}
      className="flex scroll-mt-32 flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={titleId} className="text-md font-medium text-balance">
            {title}
          </h2>
          <div className="text-xs text-muted-foreground">{subtitle}</div>
        </div>
        <Toolbar.Root aria-label="Chart options" className="flex flex-wrap items-center gap-1.5">
          {controls}
          {controls && <Toolbar.Separator className="mx-1 h-5 w-px bg-border" />}
          <Toolbar.Button
            disabled={!drawable}
            render={<Toggle size="sm" variant="outline" pressed={table} onPressedChange={setTable} className="data-[disabled]:opacity-50" />}
            aria-keyshortcuts="t"
          >
            <Table2 />
            Table
          </Toolbar.Button>
          <Toolbar.Button disabled={!drawable} render={<Button variant="ghost" size="sm" onClick={download} className="data-[disabled]:opacity-50" />}>
            <Download />
            CSV
          </Toolbar.Button>
          {log && drawable && (
            <Toolbar.Button
              render={<Button variant="ghost" size="sm" onClick={() => log.open({ date: model.range.to })} />}
              aria-label="Log a change on this chart"
              aria-keyshortcuts="d"
              title="Log a change (d). Or hover the line under the chart and click +."
            >
              <FlagTriangleRight />
              <span className="sr-only sm:not-sr-only">Log a change</span>
            </Toolbar.Button>
          )}
        </Toolbar.Root>
      </div>

      {drawable && <Legend model={{ ...model, series: allSeries }} hidden={hidden} onToggle={toggle} />}

      <div className={cn("transition-opacity duration-150", pending && "opacity-60")} style={{ minHeight: height + (drawable && !table ? 28 : 0) }}>
        {!drawable ? (
          <div className="flex h-full items-center justify-center" style={{ minHeight: height }}>
            {empty}
          </div>
        ) : table ? (
          tableView ? (
            tableView(hidden)
          ) : (
            all.map((m) => <ChartTable key={m.metricLabel} model={m} hidden={hidden} caption={all.length > 1 ? `${title}: ${m.metricLabel}` : title} />)
          )
        ) : engine === "echarts" ? (
          <DenseChart panels={all} hidden={hidden} panelHeight={height} timezone={timezone} hrefFor={hrefFor} multiples={multiples} pointMenu={pointMenu} onZoom={onZoom} />
        ) : (
          <TimeSeriesChart model={model} hidden={hidden} height={height} timezone={timezone} hrefFor={hrefFor} />
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-t pt-2.5 text-xs text-muted-foreground">
        {status}
        {drawable && (
          <Collapsible>
            <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm font-medium text-foreground">
              <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
              Summary
            </CollapsibleTrigger>
            <CollapsibleContent keepMounted className="data-[closed]:hidden">
              <p id={summaryId} className="mt-1 max-w-[72ch] text-sm leading-relaxed text-ink-secondary">
                {all.map((m) => summaryOf(m, hidden)).join(" ")}
              </p>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </figure>
  );
}

function Legend({ model, hidden, onToggle }: { model: ChartModel; hidden: Set<string>; onToggle: (id: string, only: boolean) => void }) {
  const sampled = model.series.some((s) => s.points.some((p) => p.lo !== undefined));
  const partial = model.series.some((s) => s.points.some((p) => p.partial));
  const gaps = model.series.some((s) => s.gaps.some((g) => g.reason !== "before_history"));
  const compare = model.series.some((s) => s.compare);
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs">
      <ul aria-label="Series (Alt-click shows only one)" className="flex flex-wrap items-center gap-x-1 gap-y-1">
        {model.series.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              aria-pressed={!hidden.has(s.id)}
              onClick={(e) => onToggle(s.id, e.altKey)}
              className="inline-flex min-h-6 items-center gap-1.5 rounded-sm px-1.5 hover:bg-muted aria-[pressed=false]:text-muted-foreground"
            >
              <span aria-hidden className={cn("h-0.5 w-3.5 rounded-full", hidden.has(s.id) && "opacity-30")} style={{ background: s.color }} />
              {s.label}
              <ProvenanceGlyph provenance={s.provenance} className="size-3 text-muted-foreground" />
            </button>
          </li>
        ))}
      </ul>
      <span aria-hidden className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
        {compare && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[1.5px] w-3.5 bg-foreground/45" />
            previous period
          </span>
        )}
        {sampled && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-3.5 rounded-[2px] bg-foreground/12" />
            likely range
          </span>
        )}
        {partial && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 border-t-2 border-dashed border-foreground/60" />
            incomplete
          </span>
        )}
        {gaps && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-3.5 rounded-[2px] bg-[repeating-linear-gradient(135deg,var(--chart-context)_0_1.5px,transparent_1.5px_4px)]" />
            no data
          </span>
        )}
      </span>
    </div>
  );
}

/** A single-choice segmented control inside a chart toolbar (metric switch, grain). */
export function ChartToolbarSegments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={(next: string[]) => {
        const picked = next[0] as T | undefined;
        if (picked && picked !== value) onChange(picked);
      }}
      variant="outline"
      size="sm"
      spacing={0}
    >
      {options.map((o) => (
        <Toolbar.Button
          key={o.value}
          disabled={o.disabled}
          render={<ToggleGroupItem value={o.value} className="text-muted-foreground data-[pressed]:bg-muted data-[pressed]:font-medium data-[pressed]:text-foreground" />}
        >
          {o.label}
        </Toolbar.Button>
      ))}
    </ToggleGroup>
  );
}
