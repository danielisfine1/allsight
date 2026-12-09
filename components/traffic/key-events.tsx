"use client";

import { useMemo } from "react";
import { ChartFrame } from "@/components/charts/chart-frame";
import type { ChartModel } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { PlatformBar } from "@/components/pages/platform-bar";
import { sourceName, toChartSeries } from "@/components/overview/shared";
import type { SourceStatus, TrafficReport } from "@/lib/data/types";
import { formatCount, formatDate, formatRange } from "@/lib/format";
import type { ResolvedRange } from "@/lib/url-state";

// Key events from AI-referred visits (05 §4.3): their count over time in its
// own panel (no dual axis), and which events they were, from the source that
// has them (GA4). GA4 revises key-event attribution for up to 14 days, so
// recent days are drawn as incomplete.

export function KeyEvents({
  data,
  status,
  range,
  grain,
  siteBase,
  timezone,
}: {
  data: NonNullable<TrafficReport["keyEvents"]>;
  status: SourceStatus;
  range: ResolvedRange;
  grain: "day" | "week" | "month";
  siteBase: string;
  timezone: string;
}) {
  const series = data.series;
  const model: ChartModel | null = useMemo(
    () =>
      series
        ? {
            series: toChartSeries([series]).map((s) => ({ ...s, label: "Key events", color: "var(--chart-1)" })),
            unit: "count",
            grain,
            range: { from: range.from, to: range.to },
            annotations: [],
            metricLabel: "Key events from AI-referred visits",
          }
        : null,
    [series, grain, range.from, range.to],
  );
  const max = Math.max(1, ...data.rows.map((r) => r.keyEvents));
  return (
    <div className="flex flex-col gap-3">
      <ChartFrame
        id="traffic-key-events"
        title={series ? `${formatCount(series.total.v)} key events from AI-referred visits` : "Key events from AI-referred visits"}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>{formatRange(range.from, range.to)}</span>
            {series && <ProvenanceBadge provenance={series.provenance} source={sourceName(series.source)} qualifiers={series.qualifiers} dataThrough={status.dataThrough} />}
          </span>
        }
        model={model}
        height={160}
        empty={!series ? <EmptyState variant="zero">No key events from AI-referred visits in {formatRange(range.from, range.to)}.</EmptyState> : null}
        timezone={timezone}
        hrefFor={(a) => (a.type === "decision" ? `${siteBase}/decisions/${a.id}` : null)}
        status={
          <p>
            Source: {status.label}
            {status.dataThrough ? ` · final through ${formatDate(status.dataThrough)}` : ""} · GA4 revises key events for up to 14 days: the last two weeks may still move.
          </p>
        }
      />
      {data.rows.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="Key events by name">
          {data.rows.map((r) => (
            <li key={r.name} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 text-sm">
              <span className="flex min-w-0 flex-col gap-1">
                <code className="truncate font-mono text-xs">{r.name}</code>
                <span aria-hidden className="h-1 rounded-full bg-accent-brand/40" style={{ width: `${Math.max(2, (r.keyEvents / max) * 100)}%` }} />
              </span>
              <PlatformBar byPlatform={r.byPlatform} width={56} />
              <span className="w-14 text-right tabular-nums">{formatCount(r.keyEvents)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
