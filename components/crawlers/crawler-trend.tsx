"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { ChartFrame, ChartToolbarSegments } from "@/components/charts/chart-frame";
import type { ChartModel, ChartSeries } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { usePending } from "@/components/pending";
import { SimpleSelect } from "@/components/forms/simple-select";
import { sourceName } from "@/components/overview/shared";
import { METRICS, PLATFORMS, platformColor } from "@/lib/data/catalog";
import type { Annotation, PlatformId, Series, SourceStatus } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate, formatRange } from "@/lib/format";
import type { ResolvedRange } from "@/lib/url-state";

// The Crawlers chart (05 §4.2): requests (or refused requests) per platform,
// or per crawler within one platform (small sets keep a fixed colour per
// crawler), with the decision rail. Its options are in the URL: by, of, metric.

export type CrawlerTrendProps = {
  series: Series[];
  metric: "crawler_requests" | "crawler_blocked";
  by: "platform" | "crawler";
  of: PlatformId | null;
  platforms: PlatformId[];
  names: Record<string, string>;
  annotations: Annotation[];
  range: ResolvedRange;
  compare: { from: string; to: string } | null;
  grain: "day" | "week" | "month";
  source: SourceStatus;
  siteBase: string;
  host: string;
  timezone: string;
};

export function CrawlerTrend(props: CrawlerTrendProps) {
  const { series, metric, by, of, platforms, names, annotations, range, compare, grain, source, siteBase, host, timezone } = props;
  const pathname = usePathname();
  const search = useSearchParams();
  const { navigate } = usePending();
  const info = METRICS[metric];

  function href(patch: Record<string, string | null>) {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const q = next.toString();
    return q ? `${pathname}?${q}` : pathname;
  }

  const model: ChartModel | null = useMemo(() => {
    if (!series.length) return null;
    const crawlerSlots = new Map<string, number>();
    const chart: ChartSeries[] = series.map((s) => {
      const rest = "__rest__" in s.key;
      const crawler = "crawler" in s.key ? s.key.crawler : null;
      const platform = "platform" in s.key && s.key.platform ? s.key.platform : null;
      let color = "var(--chart-context)";
      if (crawler) {
        if (!crawlerSlots.has(crawler)) crawlerSlots.set(crawler, crawlerSlots.size + 1);
        color = `var(--chart-${crawlerSlots.get(crawler)})`;
      } else if (platform) color = platformColor(platform);
      return {
        id: crawler ?? (rest ? "rest" : (platform ?? s.metric)),
        label: crawler ? (names[crawler] ?? crawler) : rest ? `All others (${"count" in s.key ? s.key.count : 0})` : platform ? PLATFORMS[platform].name : info.label,
        color,
        provenance: s.provenance,
        source: sourceName(s.source),
        qualifiers: s.qualifiers,
        points: s.points,
        compare: s.compare?.points.length ? s.compare.points : undefined,
        gaps: s.gaps,
      };
    });
    const relevant = annotations
      .filter((a) => a.type !== "prompt_edit")
      .filter((a) => a.type !== "data_gap" || a.relevantMetrics.includes(metric))
      .map((a) => ({
        ...a,
        relevant: (!a.relevantMetrics.length || a.relevantMetrics.includes(metric) || a.relevantMetrics.includes("crawler_requests")) && (!of || !a.affects.platforms.length || a.affects.platforms.includes(of)),
      }));
    return { series: chart, unit: "count", grain, range: { from: range.from, to: range.to }, compareRange: compare ?? undefined, annotations: relevant, metricLabel: `${info.label} by ${by}` };
  }, [series, annotations, metric, by, of, names, grain, range.from, range.to, compare, info.label]);

  const total = series.reduce((s, x) => s + x.total.v, 0);
  const title =
    metric === "crawler_requests"
      ? `AI crawlers made ${formatCount(total)} requests to ${host}${by === "crawler" && of ? ` from ${PLATFORMS[of].name}` : ""}`
      : `${formatCount(total)} AI crawler requests were refused${by === "crawler" && of ? ` from ${PLATFORMS[of].name}` : ""}`;

  return (
    <ChartFrame
      id="crawler-trend"
      title={title}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>
            {info.label} by {by === "crawler" ? "crawler" : "platform"} · {formatRange(range.from, range.to)} · {grain === "day" ? "daily" : grain === "week" ? "weekly" : "monthly"}
          </span>
          {series[0] && <ProvenanceBadge provenance={series[0].provenance} source={source.label} qualifiers={series[0].qualifiers} />}
        </span>
      }
      controls={
        <>
          <ChartToolbarSegments
            label="Metric"
            value={metric}
            options={[
              { value: "crawler_requests", label: "Requests" },
              { value: "crawler_blocked", label: "Refused" },
            ]}
            onChange={(m) => navigate(href({ metric: m === "crawler_requests" ? null : "blocked" }))}
          />
          <ChartToolbarSegments
            label="Break down by"
            value={by}
            options={[
              { value: "platform", label: "Platform" },
              { value: "crawler", label: "Crawler" },
            ]}
            onChange={(b) => navigate(href({ by: b === "platform" ? null : "crawler", of: b === "crawler" ? (of ?? platforms[0] ?? null) : null }))}
          />
          {by === "crawler" && (
            <SimpleSelect<PlatformId>
              value={of ?? ""}
              options={platforms.map((p) => ({ value: p, label: PLATFORMS[p].name }))}
              onChange={(p) => navigate(href({ of: p }))}
              label="Platform"
              size="sm"
              className="min-w-32"
            />
          )}
        </>
      }
      model={model}
      empty={
        !series.length ? (
          <EmptyState variant="filtered">No {info.label.toLowerCase()} match these filters in {formatRange(range.from, range.to)}.</EmptyState>
        ) : null
      }
      timezone={timezone}
      hrefFor={(a) => (a.type === "decision" || a.type === "auto_change" ? `${siteBase}/decisions/${a.id}` : null)}
      status={
        <p className="flex flex-wrap items-center gap-x-1.5" suppressHydrationWarning>
          <span>Source: {source.label}</span>
          {source.lastDataAt && <span>· updated {formatAgo(source.lastDataAt)}</span>}
          {source.dataThrough && <span>· data through {formatDate(source.dataThrough)}</span>}
          <span>· Verified and unverified requests are both counted; the table splits them.</span>
        </p>
      }
    />
  );
}
