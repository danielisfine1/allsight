import type { Metadata } from "next";
import { ControlBar } from "@/components/controls/control-bar";
import { Explorer } from "@/components/explorer/explorer";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { getAnnotations, getFacets, isDemoSite } from "@/lib/data";
import { explore, listViews } from "@/lib/data/explorer";
import type { ExplorerQuery, ExplorerResponse, FilterDimension } from "@/lib/data/types";
import { parseExplorerState } from "@/lib/explorer-state";
import { ServerError } from "@/lib/server";
import { loadSitePage } from "@/lib/site-page";

// Explorer (W3, uiux 05 §2.2): any metric by up to two dimensions over time.
// The control bar holds the range, the comparison and the site's filters;
// the query panel holds the Explorer's own state (lib/explorer-state.ts),
// all in the URL, so a link or a saved view reopens the same view. One
// server read answers the chart and the table; the rows behind a point are
// read when asked for.

const FILTERS: FilterDimension[] = ["platform", "folder"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/explorer">): Promise<Metadata> {
  return { title: `Explorer · ${decodeURIComponent((await params).site)}` };
}

export default async function ExplorerPage({ params, searchParams }: PageProps<"/[org]/[site]/explorer">) {
  const p = await loadSitePage(params, searchParams);
  const x = parseExplorerState(p.search);
  const query: ExplorerQuery = {
    siteId: p.site.id,
    metrics: x.metrics,
    breakdown: x.by,
    filters: [...p.state.filters, ...x.where],
    range: { from: p.range.from, to: p.range.to },
    compare: p.compare,
    grain: p.grain,
    ...(x.src ? { crawlerSource: x.src } : {}),
    top: x.top,
  };

  // A hand-edited link can ask for what no source records (mention rate by crawler): say so, keep the panel to fix it.
  const reading = explore(p.userId, query).then(
    (result): { result: ExplorerResponse | null; problem: string | null } => ({ result, problem: null }),
    (err: unknown) => {
      if (err instanceof ServerError && err.status === 400) return { result: null, problem: err.message };
      throw err;
    },
  );
  const [{ result, problem }, views, annotations, facetList] = await Promise.all([
    reading,
    listViews(p.userId, { siteId: p.site.id }),
    getAnnotations(p.userId, { siteId: p.site.id, from: p.range.from, to: p.range.to }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
  ]);
  // Without an answer (a refused query), the catalog still comes from a plain one.
  const fallback = result ?? (await explore(p.userId, { ...query, metrics: ["crawler_requests"], breakdown: [], filters: p.state.filters }));

  return (
    <PendingProvider>
      <ControlBar
        state={p.state}
        resolved={p.range}
        today={p.today}
        timezone={p.site.timezone}
        dims={FILTERS}
        facets={Object.fromEntries(facetList)}
        sources={(result ?? fallback).sources}
      />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <SectionHeader title="Explorer" purpose="Any metric by up to two dimensions over time, down to the rows behind each point." />
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
        <Explorer
          state={x}
          query={query}
          result={result}
          catalog={fallback.catalog}
          crawlerSources={fallback.crawlerSources}
          problem={problem}
          views={views}
          annotations={annotations}
          engines={p.capabilities.engines}
          site={{ ref: p.ref, base: p.siteBase, host: p.site.primaryHost, timezone: p.site.timezone }}
          range={p.range}
          grainParam={p.state.grain}
          today={p.today}
        />
      </PendingRegion>
    </PendingProvider>
  );
}
