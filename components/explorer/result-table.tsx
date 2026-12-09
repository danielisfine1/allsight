"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChartTable } from "@/components/charts/chart-table";
import type { ChartModel } from "@/components/charts/model";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { provenanceLabel, ProvenanceGlyph, QualifierTag } from "@/components/metrics/provenance";
import type { ExplorerQuery, ExplorerResponse, ExplorerSeries, Total } from "@/lib/data/types";
import { formatCount, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { METRIC_INFO, polarityOf, seriesColor, seriesLabel, sourceLabel } from "./catalog";

// The Explorer's table (05 §2.2, §3 "Table view"): one row per series with
// its total over the range (non-additive totals recomputed by the server,
// never summed here), the change against the comparison, and where the
// number comes from; every series the answer holds, the ones the chart folds
// into All others too. Sortable; each row opens the rows behind it. "By
// bucket" is the chart's own data, one row per day / week / month.

type Sort = { by: "series" | "total" | "change"; dir: "asc" | "desc" } | null;

/** A total as people read it: "64 % · 192 of 300 runs (58–69 %)", "41 of 50 requests (82 %)", "2.3 over 7 runs". */
export function describeTotal(s: Pick<ExplorerSeries, "metric" | "unit" | "provenance">, total: Total): string {
  const noun = METRIC_INFO[s.metric].noun ?? "runs";
  if (s.unit === "ratio") {
    const pct = formatPercent(total.v, { sampled: s.provenance === "sampled" });
    if (total.n === undefined) return pct;
    const share = `${formatCount(total.k ?? 0)} of ${formatCount(total.n)} ${noun}`;
    if (total.lo === undefined || total.hi === undefined) return `${pct} · ${share}`;
    return `${pct} · ${share} (likely ${formatPercent(total.lo, { sampled: true })}–${formatPercent(total.hi, { sampled: true })})`;
  }
  if (s.unit === "rank") return `${total.v.toFixed(1)} over ${formatCount(total.n ?? 0)} runs`;
  if (s.unit === "score") return String(Math.round(total.v));
  return formatCount(total.v);
}

const changeOf = (s: ExplorerSeries) => (s.delta ? (s.unit === "count" ? (s.delta.pct ?? Number.POSITIVE_INFINITY) : s.delta.abs) : Number.NEGATIVE_INFINITY);

export function ResultTable({
  result,
  query,
  models,
  hidden,
  caption,
  onRows,
}: {
  result: ExplorerResponse;
  query: ExplorerQuery;
  models: ChartModel[];
  hidden: Set<string>;
  caption: string;
  onRows: ((s: ExplorerSeries) => void) | null;
}) {
  const [mode, setMode] = useState<"totals" | "buckets">("totals");
  const [sort, setSort] = useState<Sort>(null);
  const multi = query.metrics.length > 1;
  const comparing = !!query.compare;
  const slots = useMemo(() => {
    const out = new Map<string, number>();
    for (const m of query.metrics) result.series.filter((s) => s.metric === m).forEach((s, i) => out.set(s.id, query.breakdown.length ? i : query.metrics.indexOf(m)));
    return out;
  }, [result.series, query.metrics, query.breakdown.length]);
  const rows = useMemo(() => {
    const list = [...result.series];
    if (!sort) return list;
    const sign = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => {
      if (sort.by === "series") return sign * seriesLabel(a, multi).localeCompare(seriesLabel(b, multi));
      if (a.metric !== b.metric) return query.metrics.indexOf(a.metric) - query.metrics.indexOf(b.metric);
      return sign * (sort.by === "total" ? a.total.v - b.total.v : changeOf(a) - changeOf(b));
    });
  }, [result.series, sort, multi, query.metrics]);

  const header = (by: NonNullable<Sort>["by"], label: string, align: "left" | "right") => {
    const active = sort?.by === by;
    const next: Sort = active && sort?.dir === "desc" ? { by, dir: "asc" } : active ? null : { by, dir: "desc" };
    return (
      <th scope="col" aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"} className={cn("px-3 py-2 font-medium", align === "right" ? "text-right" : "text-left")}>
        <button type="button" onClick={() => setSort(next)} className="inline-flex items-center gap-1 rounded-sm hover:text-foreground">
          {label}
          {active && (sort!.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
        </button>
      </th>
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <ToggleGroup value={[mode]} onValueChange={(v: string[]) => v[0] && setMode(v[0] as "totals" | "buckets")} variant="outline" size="sm" spacing={0} aria-label="Table rows">
        <ToggleGroupItem value="totals">One row per series</ToggleGroupItem>
        <ToggleGroupItem value="buckets">By {query.grain}</ToggleGroupItem>
      </ToggleGroup>
      {mode === "buckets" ? (
        models.map((m) => <ChartTable key={m.metricLabel} model={m} hidden={hidden} caption={multi ? `${caption}: ${m.metricLabel}` : caption} />)
      ) : (
        <div tabIndex={0} role="region" aria-label={`${caption}: table`} className="relative max-h-[28rem] overflow-auto rounded-md border">
          <table className="w-full border-collapse text-sm tabular-nums" aria-rowcount={rows.length + 1}>
            <caption className="sr-only">{caption}, one row per series</caption>
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="border-b border-border-strong text-muted-foreground">
                {header("series", "Series", "left")}
                {header("total", "Total in range", "right")}
                {comparing && header("change", "Change", "right")}
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  Source
                </th>
                {onRows && (
                  <th scope="col" className="px-3 py-2">
                    <span className="sr-only">Rows</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((s, i) => (
                <tr key={s.id} aria-rowindex={i + 2} className={cn("border-b last:border-0", !s.charted && "text-ink-secondary")}>
                  <th scope="row" className="max-w-md px-3 py-1.5 text-left font-normal">
                    <span className="flex items-center gap-2">
                      <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: s.charted ? seriesColor(s, slots.get(s.id) ?? 0) : "var(--border)" }} />
                      <span className="truncate" title={seriesLabel(s, multi)}>
                        {seriesLabel(s, multi)}
                      </span>
                      {!s.charted && <span className="shrink-0 text-xs text-muted-foreground">table only</span>}
                    </span>
                  </th>
                  <td className="px-3 py-1.5 text-right whitespace-nowrap">
                    {describeTotal(s, s.total)}
                    {(s.metric === "readiness_checks" || s.metric === "page_score") && <span className="text-muted-foreground"> · last checked day</span>}
                  </td>
                  {comparing && (
                    <td className="px-3 py-1.5 text-right">
                      {s.delta && (s.unit === "count" || s.unit === "ratio" || s.unit === "score") ? (
                        <DeltaPill delta={s.delta} unit={s.unit} polarity={polarityOf(s.metric)} sampled={s.provenance === "sampled"} />
                      ) : s.delta ? (
                        <span className="text-xs text-muted-foreground">{`${s.delta.abs > 0 ? "+" : s.delta.abs < 0 ? "−" : "±"}${Math.abs(s.delta.abs).toFixed(1)}`}</span>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                  <td className="px-3 py-1.5">
                    <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                      <ProvenanceGlyph provenance={s.provenance} className="size-3" />
                      {provenanceLabel({ provenance: s.provenance, source: sourceLabel(s.source) })}
                      {s.qualifiers.filter((q) => q !== "low_n").map((q) => (
                        <QualifierTag key={q} qualifier={q} />
                      ))}
                    </span>
                  </td>
                  {onRows && (
                    <td className="px-2 py-1 text-right">
                      <Button variant="ghost" size="sm" onClick={() => onRows(s)} aria-label={`The rows behind ${seriesLabel(s, true)}`}>
                        <Rows3 />
                        Rows
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
