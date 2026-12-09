"use client";

import { useMemo } from "react";
import { ChartFrame } from "@/components/charts/chart-frame";
import type { ChartModel } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { toChartSeries } from "@/components/overview/shared";
import type { Annotation, Series, SourceStatus } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate, formatRange } from "@/lib/format";
import type { ResolvedRange } from "@/lib/url-state";

// A page's crawler activity by platform (05 §8.2), with the decision rail:
// decisions that name this page (or its folder) at full strength, the rest faint.

export function PageActivity({
  path,
  series,
  annotations,
  touching,
  range,
  grain,
  source,
  siteBase,
  timezone,
}: {
  path: string;
  series: Series[];
  annotations: Annotation[];
  /** Decision ids that name this page or its folder. */
  touching: string[];
  range: ResolvedRange;
  grain: "day" | "week" | "month";
  source: SourceStatus;
  siteBase: string;
  timezone: string;
}) {
  const model: ChartModel | null = useMemo(() => {
    if (!series.length) return null;
    return {
      series: toChartSeries(series),
      unit: "count",
      grain,
      range: { from: range.from, to: range.to },
      annotations: annotations
        .filter((a) => a.type !== "prompt_edit" && (a.type !== "data_gap" || a.relevantMetrics.includes("crawler_requests")))
        .map((a) => ({ ...a, relevant: a.type === "data_gap" || touching.includes(a.id) || a.affects.urls.includes("All pages") })),
      metricLabel: `Crawler requests to ${path} by platform`,
    };
  }, [series, annotations, touching, grain, range.from, range.to, path]);
  const total = series.reduce((s, x) => s + x.total.v, 0);

  return (
    <ChartFrame
      id="page-activity"
      title={total ? `AI crawlers fetched ${path} ${formatCount(total)} times` : `No AI crawler fetched ${path} in this range`}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>
            Crawler requests by platform · {formatRange(range.from, range.to)} · {grain === "day" ? "daily" : grain === "week" ? "weekly" : "monthly"}
          </span>
          <ProvenanceBadge provenance="measured" source={source.label} dataThrough={source.dataThrough} />
        </span>
      }
      model={model}
      empty={
        series.length ? null : (
          <EmptyState variant="zero">No AI crawler fetched this page in {formatRange(range.from, range.to)}. Logs are connected, so that&apos;s a true zero.</EmptyState>
        )
      }
      timezone={timezone}
      height={200}
      hrefFor={(a) => (a.type === "decision" || a.type === "auto_change" ? `${siteBase}/decisions/${a.id}` : null)}
      status={
        <p className="flex flex-wrap items-center gap-x-1.5" suppressHydrationWarning>
          <span>Source: {source.label}</span>
          {source.lastDataAt && <span>· updated {formatAgo(source.lastDataAt)}</span>}
          {source.dataThrough && <span>· data through {formatDate(source.dataThrough)}</span>}
        </p>
      }
    />
  );
}
