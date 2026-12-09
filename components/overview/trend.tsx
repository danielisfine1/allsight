"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import { ChevronDown, Layers } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChartFrame, ChartToolbarSegments } from "@/components/charts/chart-frame";
import type { ChartModel } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { usePending } from "@/components/pending";
import { SourceStateLabel } from "@/components/controls/freshness";
import { FILTER_DIMENSIONS, METRICS } from "@/lib/data/catalog";
import type { Annotation, AnnotationType, Filter, Series, SourceStatus } from "@/lib/data/types";
import { formatAgo, formatChange, formatCount, formatDate, formatPercent, formatRange } from "@/lib/format";
import { hrefWith, TREND_METRICS, type AnnotationLayer, type GrainParam, type ResolvedRange, type TrendMetric } from "@/lib/url-state";
import { describeFilters, toChartSeries, UnsupportedNote } from "./shared";

// ⑤ The one main chart (05 §2.1): a metric switch, platforms as series, the
// comparison period, and the decision rail underneath. Its options live in
// the URL like the control bar's.

const METRIC_LABELS: Record<TrendMetric, string> = {
  crawler_requests: "Crawler requests",
  mention_rate: "Mentioned",
  citation_rate: "Cited",
  ai_referral_sessions: "AI visits",
};

const LAYERS: { layer: AnnotationLayer; type: AnnotationType; label: string }[] = [
  { layer: "d", type: "decision", label: "Decisions" },
  { layer: "a", type: "auto_change", label: "Detected changes" },
  { layer: "x", type: "external", label: "External events" },
  { layer: "p", type: "prompt_edit", label: "Prompt edits" },
];

const ANSWER_METRICS: TrendMetric[] = ["mention_rate", "citation_rate"];

export function Trend({
  metric,
  series,
  headline,
  sources,
  grain,
  grainParam,
  range,
  compare,
  annotations,
  ann,
  filters,
  siteBase,
  siteHost,
  timezone,
}: {
  metric: TrendMetric;
  series: Series[];
  /** The same metric without a breakdown: its total and delta make the title. */
  headline?: Series;
  sources: SourceStatus[];
  grain: "day" | "week" | "month";
  grainParam: GrainParam;
  range: ResolvedRange;
  compare: { from: string; to: string } | null;
  annotations: Annotation[];
  ann: AnnotationLayer[];
  filters: Filter[];
  siteBase: string;
  siteHost: string;
  timezone: string;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { navigate } = usePending();
  const href = (patch: Parameters<typeof hrefWith>[2]) => hrefWith(pathname, new URLSearchParams(search), patch);
  const info = METRICS[metric];
  const source = sources[0];
  const answers = ANSWER_METRICS.includes(metric);
  const platformFilter = filters.find((f) => f.dim === "platform");

  const model: ChartModel | null = useMemo(() => {
    if (!series.length) return null;
    const visible = annotations
      .filter((a) => a.type === "data_gap" || ann.includes(LAYERS.find((l) => l.type === a.type)!.layer))
      .filter((a) => a.type !== "prompt_edit" || answers)
      .filter((a) => a.type !== "data_gap" || a.relevantMetrics.includes(metric))
      .map((a) => {
        const aboutMetric = !a.relevantMetrics.length || a.relevantMetrics.includes(metric);
        const aboutPlatform =
          !a.affects.platforms.length || !platformFilter || a.affects.platforms.some((p) => (platformFilter.op === "in") === platformFilter.values.includes(p));
        return { ...a, relevant: aboutMetric && aboutPlatform };
      });
    return {
      series: toChartSeries(series),
      unit: info.unit,
      grain,
      range: { from: range.from, to: range.to },
      compareRange: compare ?? undefined,
      annotations: visible,
      metricLabel: `${info.label} by platform`,
    };
  }, [series, annotations, ann, answers, metric, platformFilter, info, grain, range.from, range.to, compare]);

  const counts = Object.fromEntries(LAYERS.map((l) => [l.layer, annotations.filter((a) => a.type === l.type).length]));
  const zero = series.length > 0 && series.every((s) => s.total.v === 0);
  const lowN = series.some((s) => s.points.some((p) => p.n !== undefined && p.n < 5));

  const controls = (
    <>
      <ChartToolbarSegments
        label="Metric"
        value={metric}
        options={TREND_METRICS.map((m) => ({ value: m, label: METRIC_LABELS[m] }))}
        onChange={(m) => navigate(href({ m }))}
      />
      <ChartToolbarSegments
        label="Grain"
        value={grainParam === "auto" ? grain : grainParam}
        options={[
          { value: "day", label: "Day", disabled: range.days > 400 },
          { value: "week", label: "Week" },
          { value: "month", label: "Month", disabled: range.days < 60 },
        ]}
        onChange={(g) => navigate(href({ grain: g }))}
      />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Toolbar.Button render={<Button variant="ghost" size="sm" />} />}>
          <Layers />
          Annotations
          <span className="text-muted-foreground tabular-nums">{annotations.filter((a) => a.type !== "data_gap").length}</span>
          <ChevronDown className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Show on the chart</DropdownMenuLabel>
            {LAYERS.filter((l) => l.layer !== "p" || answers).map((l) => (
              <DropdownMenuCheckboxItem
                key={l.layer}
                checked={ann.includes(l.layer)}
                onCheckedChange={(checked) => navigate(href({ ann: checked ? [...ann, l.layer] : ann.filter((x) => x !== l.layer) }))}
              >
                {l.label}
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">{counts[l.layer]}</span>
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuCheckboxItem checked disabled>
              Data gaps (always shown)
            </DropdownMenuCheckboxItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  const empty = !series.length ? (
    !source || source.status === "not_connected" ? (
      <EmptyState
        variant="not_connected"
        actions={
          <Link href={`${siteBase}/setup/sources`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Connect {source?.label ?? "a source"}
          </Link>
        }
      >
        {info.family === "traffic"
          ? "Connect Google Analytics 4 to see AI-referred visits by platform, with history."
          : "Connect Cloudflare or server logs to see which AI crawlers visit and when."}
      </EmptyState>
    ) : source.status === "awaiting_first_data" ? (
      <EmptyState variant="awaiting">{source.note ?? "First data in about an hour. We'll fill this in automatically."}</EmptyState>
    ) : (
      <EmptyState
        variant="filtered"
        actions={
          <>
            {filters.map((f) => (
              <Button key={f.dim} variant="outline" size="sm" onClick={() => navigate(href({ filters: filters.filter((x) => x.dim !== f.dim) }))}>
                Remove {FILTER_DIMENSIONS[f.dim].label.toLowerCase()}
              </Button>
            ))}
            {range.days < 90 && (
              <Button variant="ghost" size="sm" onClick={() => navigate(href({ range: { preset: "90d" } }))}>
                Widen to 90 days
              </Button>
            )}
          </>
        }
      >
        {filters.length
          ? `No ${info.label.toLowerCase()} match ${describeFilters(filters)} in ${formatRange(range.from, range.to)}.`
          : `No ${info.label.toLowerCase()} in ${formatRange(range.from, range.to)}.`}
        {answers && platformFilter && " Only ChatGPT, Claude and Perplexity are tested."}
      </EmptyState>
    )
  ) : null;

  return (
    <ChartFrame
      id="trend"
      title={takeaway(metric, headline, siteHost, Boolean(compare))}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>
            {info.label} by platform · {formatRange(range.from, range.to)} · {grain === "day" ? "daily" : grain === "week" ? "weekly" : "monthly"}
          </span>
          {series[0] && (
            <ProvenanceBadge
              provenance={series[0].provenance}
              source={series[0].source === "ga4" ? "GA4" : source?.label}
              qualifiers={series[0].qualifiers}
              dataThrough={source?.dataThrough}
            />
          )}
        </span>
      }
      controls={controls}
      model={model}
      empty={empty}
      timezone={timezone}
      hrefFor={(a) => (a.type === "decision" || a.type === "auto_change" ? `${siteBase}/decisions/${a.id}` : null)}
      status={
        <>
          {source && (
            <p className="flex flex-wrap items-center gap-x-1.5" suppressHydrationWarning>
              <span>Source: {source.label}</span>
              <span aria-hidden>·</span>
              <SourceStateLabel status={source.status} />
              {source.lastDataAt && <span>· updated {formatAgo(source.lastDataAt)}</span>}
              {source.dataThrough && <span>· data through {formatDate(source.dataThrough)}</span>}
            </p>
          )}
          {series[0] && <UnsupportedNote dims={series[0].unsupportedFilters} />}
          {zero && <p>Zero in this range: AllSight received data, and none of it was {info.label.toLowerCase()}. That&apos;s a true zero, not missing data.</p>}
          {lowN && <p>Hollow markers: fewer than 5 runs in that bucket, too few for a rate.</p>}
        </>
      }
    />
  );
}

/** The chart's title states its takeaway (05 §1.2), in neutral words: no causal claims. */
function takeaway(metric: TrendMetric, headline: Series | undefined, host: string, comparing: boolean): string {
  if (!headline) return `${METRICS[metric].label} by platform`;
  const { total, delta } = headline;
  const sampled = headline.provenance === "sampled";
  let change = "";
  if (comparing && delta) {
    if (sampled) change = delta.significant ? `, ${formatChange(delta.abs, "pp")} vs the previous period` : ", about the same as the previous period";
    else if (delta.pct !== null && Math.abs(delta.pct) >= 0.01) change = `, ${formatChange(Math.abs(delta.pct), "pct").replace("+", "")} ${delta.pct > 0 ? "more" : "fewer"} than the previous period`;
  }
  switch (metric) {
    case "crawler_requests":
      return `AI crawlers made ${formatCount(total.v)} requests to ${host}${change}`;
    case "mention_rate":
      return `Answers mentioned ${host} in ${formatPercent(total.v, { sampled: true })} of runs${change}`;
    case "citation_rate":
      return `Answers cited ${host} in ${formatPercent(total.v, { sampled: true })} of runs${change}`;
    case "ai_referral_sessions":
      return `AI platforms sent ${formatCount(total.v)} visits to ${host}${change}`;
  }
}
