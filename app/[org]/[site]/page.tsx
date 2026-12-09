import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Hourglass } from "lucide-react";
import { ControlBar } from "@/components/controls/control-bar";
import { DiscoveryMatrix } from "@/components/overview/discovery-matrix";
import { DiscoveryPath } from "@/components/overview/discovery-path";
import { NeedsAttention, PagesThatMoved, RecentDecisions, WhatChanged } from "@/components/overview/lists";
import { Trend } from "@/components/overview/trend";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { DemoDataNote } from "@/components/section-header";
import { getSession } from "@/lib/auth";
import { findSite, getCapabilities, getFacets, getScope, isDemoSite } from "@/lib/data";
import { getOverview } from "@/lib/data/overview";
import type { FilterDimension } from "@/lib/data/types";
import { formatRange, formatTime } from "@/lib/format";
import { todayIn } from "@/lib/dates";
import { carriedQuery, parseViewState, withAutoToday } from "@/lib/url-state";

// The Site Overview (05 §2.1, W2): built for the business owner, useful to
// everyone. It reads top to bottom like the discovery path. All of its state
// is in the URL; this first render reads it on the server.

// Filters the Overview offers (03 §6.2).
const FILTERS: FilterDimension[] = ["platform", "folder", "country", "device"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]">): Promise<Metadata> {
  return { title: `Overview · ${decodeURIComponent((await params).site)}` };
}

export default async function OverviewPage({ params, searchParams }: PageProps<"/[org]/[site]">) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org, site: host } = await params;
  const found = findSite(await getScope(session.user.id), org, decodeURIComponent(host));
  if (!found) notFound();
  const { site, client } = found;

  const raw = await searchParams;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) for (const v of [value ?? []].flat()) search.append(key, v);
  const capabilities = await getCapabilities(session.user.id, site.id);
  const earliest = capabilities.sources.map((s) => s.historyFrom).filter((d): d is string => !!d).sort()[0];
  const state = withAutoToday(parseViewState(search), todayIn(site.timezone), earliest);
  const data = await getOverview(session.user.id, site, state);
  const facets = Object.fromEntries(
    await Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(session.user.id, { siteId: site.id, dim, from: data.range.from, to: data.range.to })] as const)),
  );
  const siteBase = `/${org}/${site.primaryHost}`;
  const carried = carriedQuery(search);
  const runs = data.sources.find((s) => s.source === "prompt_runs");
  const trendSource = data.trend.sources.length ? data.trend.sources : data.sources.filter((s) => s.source === "logs");

  return (
    <PendingProvider>
      <ControlBar
        state={state}
        resolved={data.range}
        today={data.today}
        timezone={site.timezone}
        dims={FILTERS}
        facets={facets}
        sources={data.sources.filter((s) => s.source !== "site_fetch")}
      />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <h1 className="sr-only">
          Overview of {site.primaryHost}
          {client.implicit ? "" : `, ${client.name}`}, {formatRange(data.range.from, data.range.to)}
        </h1>

        {isDemoSite(site.id) && <DemoDataNote host={site.primaryHost} />}

        {runs?.status === "awaiting_first_data" && (
          <div className="flex items-start gap-3 rounded-lg border border-dashed bg-card p-4 text-sm">
            <Hourglass aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
            <p>
              <span className="font-medium">
                Your first answers are being collected ({data.capabilities.prompts.runsToday.done} of {data.capabilities.prompts.runsToday.total} runs done).
              </span>{" "}
              <span className="text-muted-foreground">Blocks fill in as data lands; nothing here is a placeholder number. Press ⌘K to jump anywhere.</span>
            </p>
          </div>
        )}

        <DiscoveryPath data={data} siteBase={siteBase} query={carried} filters={state.filters} />

        <div className="grid gap-4 lg:grid-cols-2">
          <NeedsAttention items={data.attention} siteBase={siteBase} checkedAt={`today at ${formatTime(new Date().toISOString(), site.timezone)}`} />
          <WhatChanged
            items={data.changes}
            siteBase={siteBase}
            search={search.toString()}
            compareRange={data.compare ? formatRange(data.compare.from, data.compare.to) : null}
          />
        </div>

        <DiscoveryMatrix data={data} siteBase={siteBase} filters={state.filters} />

        <Trend
          metric={state.m}
          series={data.trend.series}
          headline={data.path[state.m]}
          sources={trendSource}
          grain={data.grain}
          grainParam={state.grain}
          range={data.range}
          compare={data.compare}
          annotations={data.annotations}
          ann={state.ann}
          filters={state.filters}
          siteBase={siteBase}
          siteHost={site.primaryHost}
          timezone={site.timezone}
        />

        <div className="grid gap-4 lg:grid-cols-2">
          <PagesThatMoved items={data.movers} siteBase={siteBase} query={carried} />
          <RecentDecisions items={data.decisions} siteBase={siteBase} timezone={site.timezone} />
        </div>
      </PendingRegion>
    </PendingProvider>
  );
}
