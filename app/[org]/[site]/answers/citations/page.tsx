import type { Metadata } from "next";
import { AnswersTabs, ApiNotice } from "@/components/answers/answers-tabs";
import { CitationsView } from "@/components/answers/citations-view";
import { ControlBar } from "@/components/controls/control-bar";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { getFacets, isDemoSite } from "@/lib/data";
import { getCitations } from "@/lib/data/answers";
import type { FilterDimension } from "@/lib/data/types";
import { loadSitePage } from "@/lib/site-page";
import { answerPlatforms, PROVIDERS } from "@/components/answers/platforms";

// Answers → Citations (04 C11): which of the site's pages answers cite, on
// which engines, over time; who else gets cited; cited vs retrieved.

const FILTERS: FilterDimension[] = ["platform"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/answers/citations">): Promise<Metadata> {
  return { title: `Citations · ${decodeURIComponent((await params).site)}` };
}

export default async function CitationsPage({ params, searchParams }: PageProps<"/[org]/[site]/answers/citations">) {
  const p = await loadSitePage(params, searchParams);
  const { tested, platforms } = answerPlatforms(p);
  const [report, facetList] = await Promise.all([
    getCitations(p.userId, { siteId: p.site.id, range: p.range, compare: p.compare ? { from: p.compare.from, to: p.compare.to } : null, platforms }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
  ]);
  return (
    <PendingProvider>
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={Object.fromEntries(facetList)} sources={[report.source]} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <AnswersTabs siteBase={p.siteBase} active="citations" carried={p.carried} />
        <SectionHeader title="Citations" purpose="Which of your pages AI answers cite, on which engines, and who else they cite instead.">
          <ApiNotice providers={tested.map((x) => PROVIDERS[x] ?? x)} />
        </SectionHeader>
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
        <CitationsView report={report} range={{ from: p.range.from, to: p.range.to }} grain={p.grain} siteBase={p.siteBase} timezone={p.site.timezone} />
      </PendingRegion>
    </PendingProvider>
  );
}
