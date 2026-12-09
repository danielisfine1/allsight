"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChartFrame } from "@/components/charts/chart-frame";
import type { ChartModel } from "@/components/charts/model";
import { EmptyState } from "@/components/empty-state";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { SimpleSelect } from "@/components/forms/simple-select";
import { platformColor } from "@/lib/data/catalog";
import type { CitationOwner, CitationsReport, Engine } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate, formatPercent, formatRange } from "@/lib/format";
import { RateText } from "./rate";
import { sampledGrain, toWeeks } from "./series";

// Answers → Citations (04 C11, 05 §4.1): which of the site's pages answers
// cite, by engine, over time; who else gets cited; cited vs retrieved (an
// engine that consulted a page and didn't cite it is a signal too). Rates
// are k of n runs with their likely range; only cited entries count.

const OWNER: Record<CitationOwner, { label: string; color: string }> = {
  own: { label: "Your site", color: "var(--foreground)" },
  competitor: { label: "Competitors", color: "var(--chart-2)" },
  third_party: { label: "Third parties", color: "var(--chart-context)" },
};

export const shortName = (engines: Engine[], id: string) => engines.find((e) => e.id === id)?.label.split(" · ")[0] ?? id;

export function CitationsView({
  report,
  range,
  grain,
  siteBase,
  timezone,
}: {
  report: CitationsReport;
  range: { from: string; to: string };
  grain: "day" | "week" | "month";
  siteBase: string;
  timezone: string;
}) {
  const [owner, setOwner] = useState<"all" | CitationOwner>("all");
  const name = (id: string) => shortName(report.engines, id);
  const source = report.source;

  const rateGrain = sampledGrain(report.rateByEngine.map((s) => s.points));
  const rateModel: ChartModel | null = useMemo(
    () =>
      report.rateByEngine.length
        ? {
            series: report.rateByEngine.map((s) => {
              const engine = report.engines.find((e) => e.id === s.engineId);
              return {
                id: s.engineId,
                label: name(s.engineId),
                color: engine ? platformColor(engine.platform) : "var(--foreground)",
                provenance: "sampled" as const,
                source: source.label,
                qualifiers: [],
                points: rateGrain === "week" ? toWeeks(s.points, range) : s.points,
                gaps: [],
              };
            }),
            unit: "ratio",
            grain: rateGrain,
            range,
            annotations: [],
            metricLabel: "Runs citing your site, by engine",
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the report is the input
    [report, rateGrain, range.from, range.to],
  );

  const ownerModel: ChartModel | null = useMemo(
    () =>
      report.byDay.length
        ? {
            series: (["own", "competitor", "third_party"] as CitationOwner[]).map((o) => ({
              id: o,
              label: OWNER[o].label,
              color: OWNER[o].color,
              provenance: "sampled" as const,
              source: source.label,
              qualifiers: [],
              points: report.byDay.map((d) => ({ t: d.t, v: o === "own" ? d.own : o === "competitor" ? d.competitor : d.thirdParty })),
              gaps: [],
            })),
            unit: "count",
            grain: "day",
            range,
            annotations: [],
            metricLabel: "Cited URLs by owner",
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the report is the input
    [report, range.from, range.to],
  );
  void grain;

  if (!report.runs) {
    return (
      <div className="rounded-lg border border-dashed bg-card p-6">
        <EmptyState variant={source.status === "not_connected" ? "not_connected" : "awaiting"} size="sm">
          {source.status === "not_connected"
            ? "No prompts run on this site yet. Add prompts under Prompts: their answers' citations show here."
            : `No answers in ${formatRange(range.from, range.to)}${source.note ? `. ${source.note}` : "."} Citations show as soon as runs land; nothing here is a placeholder.`}
        </EmptyState>
      </div>
    );
  }

  const domains = report.domains.filter((d) => owner === "all" || d.owner === owner);
  const neverCited = report.pages.filter((p) => !p.citedRuns && p.retrievedRuns);

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Citations at a glance" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile title="Runs citing your site">
          <RateText rate={report.citationRate.all} />
          {report.citationRate.delta && <DeltaPill delta={report.citationRate.delta} unit="ratio" polarity="up_good" sampled />}
        </Tile>
        <Tile title="Your share of citations">
          <RateText rate={report.ownShare} unit="citations" />
        </Tile>
        <Tile title="Cited URLs">
          <span className="tabular-nums">
            {formatCount(report.totals.citedUrls)} URLs on {formatCount(report.totals.citedDomains)} domains
          </span>
          <span className="text-xs text-muted-foreground">{formatCount(report.totals.citations)} citations in {formatCount(report.runs)} runs</span>
        </Tile>
        <Tile title="Retrieved">
          <span className="tabular-nums">{formatCount(report.totals.retrievedUrls)} URLs consulted</span>
          <span className="text-xs text-muted-foreground">by the engines&apos; searches, cited or not; not counted as citations</span>
        </Tile>
      </section>

      <ul aria-label="By engine" className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {report.citationRate.byEngine.map((r) => (
          <li key={r.engineId} className="flex items-center gap-2">
            <span className="font-medium">{name(r.engineId)}</span>
            <RateText rate={r} />
          </li>
        ))}
      </ul>

      <ChartFrame
        id="citation-rate"
        title="How often answers cite your site, by engine"
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2">
            <span>
              Share of runs citing at least one of your URLs · {formatRange(range.from, range.to)} · {rateGrain === "week" ? "weekly (too few runs a day to read daily)" : "daily"}, with the likely range
            </span>
            <ProvenanceBadge provenance="sampled" source={source.label} />
          </span>
        }
        model={rateModel}
        timezone={timezone}
        hrefFor={() => null}
        height={220}
        status={<StatusLine source={source} />}
      />

      <ChartFrame
        id="citation-owners"
        title="Who gets cited"
        subtitle={<span>Cited URLs per day by owner: your site, tracked competitors, everyone else</span>}
        model={ownerModel}
        timezone={timezone}
        hrefFor={() => null}
        height={200}
        status={<StatusLine source={source} />}
      />

      <section aria-labelledby="own-pages" className="flex flex-col gap-2">
        <h2 id="own-pages" className="text-base font-semibold">
          Your pages in answers
        </h2>
        {report.pages.length ? (
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full min-w-[760px] text-sm">
              <caption className="sr-only">Your site&apos;s URLs that answers cited or retrieved, with the engines and prompts</caption>
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Page</th>
                  <th scope="col" className="px-3 py-2 font-medium">Cited in</th>
                  <th scope="col" className="px-3 py-2 font-medium">Retrieved in</th>
                  <th scope="col" className="px-3 py-2 font-medium">Engines</th>
                  <th scope="col" className="px-3 py-2 font-medium">Prompts</th>
                  <th scope="col" className="px-3 py-2 font-medium">Last cited</th>
                </tr>
              </thead>
              <tbody>
                {report.pages.map((p) => (
                  <tr key={p.url} className="border-b last:border-b-0 align-top">
                    <th scope="row" className="max-w-72 px-3 py-2 text-left font-normal">
                      {p.pageId ? (
                        <Link href={`${siteBase}/pages/${p.pageId}`} className="font-mono text-xs break-all underline-offset-4 hover:underline">
                          {p.path}
                        </Link>
                      ) : (
                        <span className="font-mono text-xs break-all">{p.path}</span>
                      )}
                    </th>
                    <td className="px-3 py-2 tabular-nums">
                      <Link href={`${siteBase}/answers/runs/${p.latestRunId}`} className="underline-offset-4 hover:underline">
                        {p.citedRuns} run{p.citedRuns === 1 ? "" : "s"}
                      </Link>
                    </td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">{p.retrievedRuns} runs</td>
                    <td className="px-3 py-2 text-xs">
                      {p.byEngine.map((e) => (
                        <span key={e.engineId} className="mr-2 inline-block whitespace-nowrap">
                          {name(e.engineId)} {e.citedRuns}
                          <span className="text-muted-foreground">/{e.retrievedRuns}</span>
                        </span>
                      ))}
                    </td>
                    <td className="max-w-64 px-3 py-2 text-xs">
                      {p.prompts.slice(0, 3).map((pr) => (
                        <Link key={pr.id} href={`${siteBase}/answers/prompts/${pr.id}`} className="block truncate underline-offset-4 hover:underline">
                          “{pr.text}” <span className="text-muted-foreground">· {pr.citedRuns}</span>
                        </Link>
                      ))}
                      {p.prompts.length > 3 && <span className="text-muted-foreground">+{p.prompts.length - 3} more</span>}
                      {!p.prompts.length && <span className="text-muted-foreground">retrieved, never cited</span>}
                    </td>
                    <td className="px-3 py-2 text-xs whitespace-nowrap text-muted-foreground" suppressHydrationWarning>
                      {p.lastCitedAt ? formatAgo(p.lastCitedAt) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState variant="zero" size="sm">
            No answer cited or retrieved any of your pages in {formatRange(range.from, range.to)}, across {formatCount(report.runs)} runs. That&apos;s a measured zero for these prompts.
          </EmptyState>
        )}
        <p className="text-xs text-muted-foreground">
          Engines column: cited / retrieved runs per engine. {neverCited.length > 0 && `${neverCited.length} of your pages were consulted but never cited: their content is found, not quoted.`}
        </p>
      </section>

      <section aria-labelledby="domains" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="domains" className="text-base font-semibold">
            Cited domains
          </h2>
          <SimpleSelect
            value={owner}
            options={[
              { value: "all", label: "Every owner" },
              { value: "own", label: "Your site" },
              { value: "competitor", label: "Competitors" },
              { value: "third_party", label: "Third parties" },
            ]}
            onChange={(o) => setOwner(o as typeof owner)}
            label="Owner"
            size="sm"
          />
        </div>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[640px] text-sm">
            <caption className="sr-only">Domains cited or retrieved in answers, with their owner</caption>
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Domain</th>
                <th scope="col" className="px-3 py-2 font-medium">Owner</th>
                <th scope="col" className="px-3 py-2 font-medium">Cited in</th>
                <th scope="col" className="px-3 py-2 font-medium">Share of runs</th>
                <th scope="col" className="px-3 py-2 font-medium">Retrieved in</th>
                <th scope="col" className="px-3 py-2 font-medium">URLs cited</th>
              </tr>
            </thead>
            <tbody>
              {domains.slice(0, 50).map((d) => (
                <tr key={d.domain} className="border-b last:border-b-0">
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    <Link href={`${siteBase}/answers/runs/${d.latestRunId}`} className="font-mono text-xs underline-offset-4 hover:underline">
                      {d.domain}
                    </Link>
                  </th>
                  <td className="px-3 py-2 text-xs">{d.owner === "own" ? "★ You" : d.owner === "competitor" ? `Competitor · ${d.competitor}` : "Third party"}</td>
                  <td className="px-3 py-2 tabular-nums">{d.citedRuns} runs</td>
                  <td className="px-3 py-2 tabular-nums text-muted-foreground">{report.runs >= 5 ? formatPercent(d.citedRuns / report.runs, { sampled: true }) : `${d.citedRuns} of ${report.runs}`}</td>
                  <td className="px-3 py-2 tabular-nums text-muted-foreground">{d.retrievedRuns} runs</td>
                  <td className="px-3 py-2 tabular-nums">{d.urls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {domains.length > 50 && <p className="text-xs text-muted-foreground">The 50 most cited of {domains.length} domains.</p>}
      </section>
    </div>
  );
}

function Tile({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm">
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {title}
        <ProvenanceBadge provenance="sampled" source="API answers" />
      </span>
      {children}
    </div>
  );
}

export function StatusLine({ source }: { source: CitationsReport["source"] }) {
  return (
    <p className="flex flex-wrap items-center gap-x-1.5" suppressHydrationWarning>
      <span>Source: {source.label}</span>
      {source.lastDataAt && <span>· last answer {formatAgo(source.lastDataAt)}</span>}
      {source.dataThrough && <span>· days through {formatDate(source.dataThrough)} are complete</span>}
    </p>
  );
}
