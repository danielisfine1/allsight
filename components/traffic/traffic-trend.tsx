"use client";

import { useMemo } from "react";
import { ChartFrame } from "@/components/charts/chart-frame";
import type { ChartModel, ChartSeries } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { sourceName, toChartSeries } from "@/components/overview/shared";
import type { Annotation, Series, SourceStatus, TrafficReport } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate, formatRange } from "@/lib/format";
import type { ResolvedRange } from "@/lib/url-state";

// Traffic's main chart (05 §4.3): the primary source's AI-referred visits per
// platform, with the decision rail. Where another source's history starts
// earlier (contract C13), its total is drawn beside the primary's lines, in
// the context grey, up to a week past the primary's first day, never joined
// to them; the tooltip names each point's source.

export function TrafficTrend({
  trend,
  handover,
  filtered,
  unit,
  source,
  handoverLabel,
  annotations,
  range,
  compare,
  grain,
  siteBase,
  host,
  timezone,
}: {
  trend: Series[];
  handover: TrafficReport["handover"];
  /** Filters are applied: no series means nothing matched them, not a true zero. */
  filtered: boolean;
  /** What one visit is in the primary source: "sessions", "landings". */
  unit: string;
  source: SourceStatus;
  handoverLabel: string | null;
  annotations: Annotation[];
  range: ResolvedRange;
  compare: { from: string; to: string } | null;
  grain: "day" | "week" | "month";
  siteBase: string;
  host: string;
  timezone: string;
}) {
  const model: ChartModel | null = useMemo(() => {
    if (!trend.length) return null;
    const series: ChartSeries[] = toChartSeries(trend);
    if (handover) {
      series.push({
        id: `handover-${handover.from}`,
        label: `${handoverLabel ?? sourceName(handover.from)} total, before ${formatDate(handover.at)}`,
        color: "var(--chart-context)",
        provenance: handover.series.provenance,
        source: sourceName(handover.series.source),
        qualifiers: handover.series.qualifiers,
        points: handover.series.points,
        gaps: [],
      });
    }
    const relevant = annotations
      .filter((a) => a.type !== "prompt_edit")
      .filter((a) => a.type !== "data_gap" || a.relevantMetrics.includes("ai_referral_sessions"))
      .map((a) => ({ ...a, relevant: !a.relevantMetrics.length || a.relevantMetrics.includes("ai_referral_sessions") }));
    return {
      series,
      unit: "count",
      grain,
      range: { from: range.from, to: range.to },
      compareRange: compare ?? undefined,
      annotations: relevant,
      metricLabel: `AI-referred ${unit} by platform`,
    };
  }, [trend, handover, handoverLabel, annotations, grain, range.from, range.to, compare, unit]);

  const total = trend.reduce((s, x) => s + x.total.v, 0);
  return (
    <ChartFrame
      id="traffic-trend"
      title={`AI platforms sent ${formatCount(total)} ${unit} to ${host}`}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>
            By platform · {formatRange(range.from, range.to)} · {grain === "day" ? "daily" : grain === "week" ? "weekly" : "monthly"}
          </span>
          {trend[0] && <ProvenanceBadge provenance={trend[0].provenance} source={sourceName(trend[0].source)} qualifiers={trend[0].qualifiers} dataThrough={trend[0].provenance === "reported" ? source.dataThrough : undefined} />}
        </span>
      }
      model={model}
      empty={
        !trend.length ? (
          filtered ? (
            <EmptyState variant="filtered">No AI-referred {unit} match these filters in {formatRange(range.from, range.to)}.</EmptyState>
          ) : (
            <EmptyState variant="zero">
              No AI platform sent {unit} to {host} in {formatRange(range.from, range.to)} while {source.label} was reporting. That&apos;s an answer, not missing data.
            </EmptyState>
          )
        ) : null
      }
      timezone={timezone}
      hrefFor={(a) => (a.type === "decision" || a.type === "auto_change" ? `${siteBase}/decisions/${a.id}` : null)}
      status={
        <p className="flex flex-wrap items-center gap-x-1.5" suppressHydrationWarning>
          <span>Source: {source.label}</span>
          {source.lastDataAt && <span>· updated {formatAgo(source.lastDataAt)}</span>}
          {source.dataThrough && <span>· final through {formatDate(source.dataThrough)}</span>}
          {handover && <span>· the grey line is {handoverLabel ?? sourceName(handover.from)}&apos;s own total, never added to these</span>}
        </p>
      }
    />
  );
}
