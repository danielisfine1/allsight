"use client";

import Link from "next/link";
import { useMemo } from "react";
import { ChartFrame } from "@/components/charts/chart-frame";
import type { ChartModel } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import type { CompetitorsReport } from "@/lib/data/types";
import { formatPercent, formatRange } from "@/lib/format";
import { shortName, StatusLine } from "./citations-view";
import { RateBar, RateText } from "./rate";
import { sampledGrain, toWeeks } from "./series";

// Answers → Competitors (04 C12, 05 §4.1): how often answers name you and
// each competitor, per engine (k of n with the likely range; never averaged
// across engines by default), share of voice over time as an emphasis chart
// (you in ink, competitors in the context grey), and head-to-head gaps:
// prompts where an engine names a competitor and never you.

export function CompetitorsView({ report, range, siteBase, timezone }: { report: CompetitorsReport; range: { from: string; to: string }; siteBase: string; timezone: string }) {
  const name = (id: string) => shortName(report.engines, id);
  const engineIds = [...new Set(report.entities.flatMap((e) => e.byEngine.map((r) => r.engineId)))];
  const [brand, ...competitors] = report.entities;

  const grain = sampledGrain(report.entities.slice(0, 1).map((e) => e.points));
  const model: ChartModel | null = useMemo(
    () =>
      report.runs
        ? {
            series: report.entities.slice(0, 8).map((e) => ({
              id: e.key,
              label: e.kind === "brand" ? `${e.name} (you)` : e.name,
              color: e.kind === "brand" ? "var(--foreground)" : "var(--chart-context)",
              provenance: "sampled" as const,
              source: report.source.label,
              qualifiers: [],
              points: grain === "week" ? toWeeks(e.points, range) : e.points,
              gaps: [],
            })),
            unit: "ratio",
            grain,
            range,
            annotations: [],
            metricLabel: "Mention rate: you and your competitors",
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the report is the input
    [report, grain, range.from, range.to],
  );

  if (!report.runs) {
    return (
      <div className="rounded-lg border border-dashed bg-card p-6">
        <EmptyState variant={report.source.status === "not_connected" ? "not_connected" : "awaiting"} size="sm">
          {report.source.status === "not_connected"
            ? "No prompts run on this site yet. Add prompts under Prompts, and your competitors in Site settings."
            : `No answers in ${formatRange(range.from, range.to)}. Competitors show as soon as runs land.`}
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Share of voice" className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Share of voice
            <ProvenanceBadge provenance="sampled" source={report.source.label} details={["Runs naming you ÷ every tracked brand's presence in the same runs (each counted once per run)."]} />
          </span>
          <RateText rate={report.shareOfVoice.all} unit="presences" />
          <span className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
            {report.shareOfVoice.byEngine.map((r) => (
              <span key={r.engineId}>
                {name(r.engineId)} {r.k}/{r.n}
              </span>
            ))}
          </span>
        </div>
        <div className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm">
          <span className="text-xs text-muted-foreground">Named in answers</span>
          <RateText rate={brand!.mention} />
          <span className="text-xs text-muted-foreground">
            {report.runs} runs of {report.prompts} prompts{report.profileVersion ? ` · scored against competitor set v${report.profileVersion}` : ""}
          </span>
        </div>
      </section>

      <ChartFrame
        id="competitor-mentions"
        title={`How often answers name ${brand!.name} and its competitors`}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2">
            <span>
              Share of runs naming each, every engine together · {formatRange(range.from, range.to)} · {grain === "week" ? "weekly (too few runs a day to read daily)" : "daily"}
            </span>
            <ProvenanceBadge provenance="sampled" source={report.source.label} />
          </span>
        }
        model={model}
        timezone={timezone}
        hrefFor={() => null}
        height={220}
        status={<StatusLine source={report.source} />}
      />

      <section aria-labelledby="by-engine" className="flex flex-col gap-2">
        <h2 id="by-engine" className="text-base font-semibold">
          Mention rate by engine
        </h2>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[720px] text-sm">
            <caption className="sr-only">How often each engine names you and each competitor: k of n runs with the likely range</caption>
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Brand</th>
                <th scope="col" className="px-3 py-2 font-medium">All engines</th>
                {engineIds.map((id) => (
                  <th key={id} scope="col" className="px-3 py-2 font-medium">
                    {name(id)}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2 font-medium">Avg. position</th>
                <th scope="col" className="px-3 py-2 font-medium">Cited in</th>
              </tr>
            </thead>
            <tbody>
              {[brand!, ...competitors].map((e) => (
                <tr key={e.key} className="border-b last:border-b-0 align-top">
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    <span className={e.kind === "brand" ? "font-semibold" : ""}>{e.name}</span>
                    {e.kind === "brand" && <span className="ml-1.5 rounded border px-1 text-[11px]">You</span>}
                  </th>
                  <td className="px-3 py-2 text-xs">
                    <RateText rate={e.mention} />
                  </td>
                  {engineIds.map((id) => {
                    const r = e.byEngine.find((x) => x.engineId === id);
                    return (
                      <td key={id} className="px-3 py-2 text-xs">
                        {r && r.n ? (
                          <span className="flex flex-col gap-1">
                            <RateBar rate={r} color={e.kind === "brand" ? "var(--foreground)" : "var(--chart-context)"} label={`${e.name} on ${name(id)}: ${r.k} of ${r.n} runs`} />
                            <span className="tabular-nums">
                              {r.k}/{r.n}
                              {r.n >= 5 && <span className="text-muted-foreground"> · {formatPercent(r.k / r.n, { sampled: true })}</span>}
                            </span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2 text-xs tabular-nums">{e.avgPosition ? `${e.avgPosition.mean.toFixed(1)} over ${e.avgPosition.n} runs` : "—"}</td>
                  <td className="px-3 py-2 text-xs tabular-nums">{e.citedRuns} runs</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!competitors.length && (
          <p className="text-xs text-muted-foreground">
            No competitor named in these answers. Add the competitors you track in{" "}
            <Link href={`${siteBase}/settings`} className="underline underline-offset-4">
              Site settings
            </Link>
            ; new answers are scored against them.
          </p>
        )}
        <p className="text-xs text-muted-foreground">Position: 1 = named first among the brands you track (rule-based), only over runs that name the brand. It moves more than presence does.</p>
      </section>

      <section aria-labelledby="gaps" className="flex flex-col gap-2">
        <h2 id="gaps" className="text-base font-semibold">
          Named instead of you
        </h2>
        {report.headToHead.length ? (
          <ul className="flex flex-col divide-y rounded-lg border bg-card text-sm">
            {report.headToHead.map((g) => (
              <li key={`${g.promptId}|${g.engineId}|${g.competitor}`} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                <Link href={`${siteBase}/answers/prompts/${g.promptId}`} className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">
                  “{g.text}”
                </Link>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {name(g.engineId)} named {g.competitor} in {g.competitorRuns} of {g.runs} runs, you in none
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No prompt where an engine names a competitor and never you, in this range.</p>
        )}
      </section>
    </div>
  );
}
