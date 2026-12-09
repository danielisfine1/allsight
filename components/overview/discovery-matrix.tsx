import Link from "next/link";
import { Ban, Import } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { MetricInfo } from "@/components/metrics/metric-info";
import { PlatformBadge } from "@/components/metrics/platform-badge";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { RunStrip } from "@/components/metrics/run-strip";
import { Sparkline } from "@/components/metrics/sparkline";
import { METRICS, PLATFORMS } from "@/lib/data/catalog";
import { MATRIX_METRICS, type OverviewData } from "@/lib/data/overview";
import type { Engine, Filter, MetricId, PlatformId, Series } from "@/lib/data/types";
import { formatCount, formatPercent } from "@/lib/format";
import { EmptyState } from "@/components/empty-state";
import { describeFilters, platformOf, Section, sourceName } from "./shared";

// ④ Discovery by platform (05 §2.1, §4.6): each platform's crawl → answer →
// referral in one row. A table, not a chart. Rows follow the fixed colour-slot
// order; platforms without a slot fold into "All others". Cells that can't
// have a number say why instead of showing an empty chart.

const SECTION: Partial<Record<MetricId, string>> = {
  crawler_requests: "crawlers",
  mention_rate: "answers",
  citation_rate: "answers",
  ai_referral_sessions: "traffic",
  ai_conversions: "traffic",
};

export function DiscoveryMatrix({ data, siteBase, filters }: { data: OverviewData; siteBase: string; filters: Filter[] }) {
  const byMetric = new Map<MetricId, Map<PlatformId | "rest", Series>>();
  for (const s of data.matrix) {
    const platform = platformOf(s);
    if (!platform) continue;
    if (!byMetric.has(s.metric)) byMetric.set(s.metric, new Map());
    byMetric.get(s.metric)!.set(platform, s);
  }
  const engines = new Map(data.capabilities.engines.map((e) => [e.platform, e]));
  const platformFilter = filters.find((f) => f.dim === "platform");
  const included = (p: PlatformId) => !platformFilter || (platformFilter.op === "in" ? platformFilter.values.includes(p) : !platformFilter.values.includes(p));

  const seen = new Set<PlatformId>();
  for (const m of byMetric.values()) for (const p of m.keys()) if (p !== "rest") seen.add(p);
  for (const e of engines.values()) if (included(e.platform)) seen.add(e.platform);
  const slotted = [...seen].filter((p) => PLATFORMS[p].slot !== "context").sort((a, b) => (PLATFORMS[a].slot as number) - (PLATFORMS[b].slot as number));
  const rest = [...seen].filter((p) => PLATFORMS[p].slot === "context");

  const status = (source: string) => data.sources.find((s) => s.source === source)?.status;
  // Referrals come from the site's primary traffic source (server logs or GA4, W5-D): the series says which.
  const traffic = status(data.matrix.find((s) => s.metric === "ai_referral_sessions")?.source ?? "ga4");
  const logs = status("logs");
  const runs = status("prompt_runs");
  const header = (metric: MetricId) => data.matrix.find((s) => s.metric === metric);
  const compareLabel = data.compare?.mode === "previous_year" ? "vs same period last year" : "vs previous period";
  const href = (metric: MetricId, platform: PlatformId) => `${siteBase}/${SECTION[metric]}?platform=${platform}`;

  if (!slotted.length && !rest.length) {
    return (
      <Section title="Discovery by platform" description="Each platform's crawl, answers and referrals in one row">
        {filters.length ? (
          <EmptyState variant="filtered" size="sm">
            No platform matches {describeFilters(filters)} in this range.
          </EmptyState>
        ) : (
          <p className="text-sm text-muted-foreground">No platform data yet. Rows appear as crawler hits, prompt runs and visits arrive.</p>
        )}
      </Section>
    );
  }

  return (
    <Section title="Discovery by platform" description="Each platform's crawl, answers and referrals in one row. Select a number to see its section, filtered to that platform.">
      <div tabIndex={0} role="region" aria-label="Discovery by platform table" className="relative -mx-4 overflow-x-auto px-4">
        <table className="w-full min-w-[760px] border-collapse text-sm">
          <caption className="sr-only">Discovery by platform: crawler requests, how often answers mention and cite the site, AI-referred visits and key events, per platform</caption>
          <thead>
            <tr className="border-b border-border-strong text-left align-bottom">
              <th scope="col" className="pr-3 pb-2 font-medium text-muted-foreground">
                Platform
              </th>
              {MATRIX_METRICS.map((metric) => {
                const s = header(metric);
                const source = metric === "crawler_requests" ? logs : metric === "ai_referral_sessions" || metric === "ai_conversions" ? traffic : runs;
                return (
                  <th key={metric} scope="col" className="px-3 pb-2 font-medium">
                    <span className="flex items-center gap-0.5">
                      {METRICS[metric].label}
                      <MetricInfo metric={metric} />
                    </span>
                    <span className="flex font-normal">
                      {s ? (
                        <ProvenanceBadge provenance={s.provenance} source={sourceName(s.source)} qualifiers={s.qualifiers} />
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {source === "not_connected" ? (
                            <Link href={`${siteBase}/setup/sources`} className="underline underline-offset-4">
                              Not connected
                            </Link>
                          ) : source === "awaiting_first_data" ? (
                            "Waiting for data"
                          ) : (
                            "No data"
                          )}
                        </span>
                      )}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {slotted.map((platform) => (
              <tr key={platform} className="border-b last:border-0">
                <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                  <PlatformBadge platform={platform} />
                </th>
                <CountCell
                  series={byMetric.get("crawler_requests")?.get(platform)}
                  metric="crawler_requests"
                  href={href("crawler_requests", platform)}
                  blocked={data.capabilities.blocked.find((b) => b.platform === platform)?.rule}
                  connected={logs === "healthy" || logs === "stale"}
                  compareLabel={compareLabel}
                />
                <AnswerCells
                  waiting={runs === "awaiting_first_data"}
                  engine={engines.get(platform)}
                  mention={byMetric.get("mention_rate")?.get(platform)}
                  citation={byMetric.get("citation_rate")?.get(platform)}
                  href={href("mention_rate", platform)}
                  compareLabel={compareLabel}
                />
                <CountCell
                  series={byMetric.get("ai_referral_sessions")?.get(platform)}
                  metric="ai_referral_sessions"
                  href={href("ai_referral_sessions", platform)}
                  connected={traffic === "healthy" || traffic === "stale"}
                  compareLabel={compareLabel}
                />
                <CountCell
                  series={byMetric.get("ai_conversions")?.get(platform)}
                  metric="ai_conversions"
                  href={href("ai_conversions", platform)}
                  connected={traffic === "healthy" || traffic === "stale"}
                  compareLabel={compareLabel}
                  noSparkline
                />
              </tr>
            ))}
            {rest.length > 0 && (
              <tr>
                <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                  <PlatformBadge platform="rest" members={rest.length} />
                  <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{rest.map((p) => PLATFORMS[p].name).join(", ")}</span>
                </th>
                <RestCell series={rest.map((p) => byMetric.get("crawler_requests")?.get(p))} />
                <td colSpan={2} className="px-3 py-2.5 text-xs text-muted-foreground">
                  Not tested
                </td>
                <RestCell series={rest.map((p) => byMetric.get("ai_referral_sessions")?.get(p))} />
                <RestCell series={rest.map((p) => byMetric.get("ai_conversions")?.get(p))} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function CountCell({
  series,
  metric,
  href,
  blocked,
  connected,
  compareLabel,
  noSparkline,
}: {
  series?: Series;
  metric: MetricId;
  href: string;
  blocked?: string;
  connected: boolean;
  compareLabel: string;
  noSparkline?: boolean;
}) {
  if (!connected) return <td className="px-3 py-2.5 text-muted-foreground">{"—"}</td>;
  const value = series?.total.v ?? 0;
  return (
    <td className="px-3 py-2.5 align-middle">
      <div className="flex items-center gap-2">
        <div className="flex min-w-14 flex-col">
          <Link href={href} className="font-medium tabular-nums hover:underline hover:underline-offset-4">
            {formatCount(value, { compact: true })}
          </Link>
          {blocked ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Ban aria-hidden className="size-3 text-status-critical" />
              Blocked ({blocked})
            </span>
          ) : (
            <DeltaPill delta={series?.delta} unit="count" polarity={METRICS[metric].polarity} compareLabel={compareLabel} />
          )}
        </div>
        {!noSparkline && series && value > 0 && <Sparkline points={series.points} label={`${METRICS[metric].label}`} width={64} height={20} />}
      </div>
    </td>
  );
}

function AnswerCells({
  waiting,
  engine,
  mention,
  citation,
  href,
  compareLabel,
}: {
  waiting: boolean;
  engine?: Engine;
  mention?: Series;
  citation?: Series;
  href: string;
  compareLabel: string;
}) {
  if (!engine || (engine.status === "active" && !mention)) {
    return (
      <td colSpan={2} className="px-3 py-2.5 text-xs text-muted-foreground">
        {!engine ? "Not tested" : waiting ? "Waiting for the first runs" : "No runs in this range"}
      </td>
    );
  }
  if (engine.status !== "active") {
    const Icon = engine.status === "provider_terms" ? Ban : Import;
    return (
      <td colSpan={2} className="px-3 py-2.5 text-xs">
        <Popover>
          <PopoverTrigger className="inline-flex items-center gap-1.5 rounded-sm text-left text-muted-foreground hover:text-foreground">
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {engine.status === "provider_terms" ? `${engine.label.split(" ")[0]}: not available (provider terms)` : `${engine.label}: no API · import later`}
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 text-sm">
            <p>{engine.note}</p>
          </PopoverContent>
        </Popover>
      </td>
    );
  }
  return (
    <>
      <RateCell series={mention!} href={href} compareLabel={compareLabel} />
      {citation ? <RateCell series={citation} href={href} compareLabel={compareLabel} /> : <td />}
    </>
  );
}

function RateCell({ series, href, compareLabel }: { series: Series; href: string; compareLabel: string }) {
  const { k = 0, n = 0, v } = series.total;
  return (
    <td className="px-3 py-2.5">
      <div className="flex flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <Link href={href} className="font-medium tabular-nums hover:underline hover:underline-offset-4">
            {formatCount(k)} of {formatCount(n)}
          </Link>
          <span className="text-xs text-muted-foreground tabular-nums">{n >= 5 ? formatPercent(v, { sampled: true }) : "few runs"}</span>
        </span>
        <span className="flex items-center gap-2">
          <RunStrip k={k} n={n} />
          <DeltaPill delta={series.delta} unit="ratio" polarity="up_good" sampled compareLabel={compareLabel} />
        </span>
      </div>
    </td>
  );
}

function RestCell({ series }: { series: (Series | undefined)[] }) {
  const present = series.filter((s): s is Series => !!s);
  if (!present.length) return <td className="px-3 py-2.5 text-muted-foreground">{"—"}</td>;
  // Same metric and source, so the remainder can be added up (never across sources, C5).
  const total = present.reduce((sum, s) => sum + s.total.v, 0);
  return <td className="px-3 py-2.5 font-medium tabular-nums">{formatCount(total, { compact: true })}</td>;
}
