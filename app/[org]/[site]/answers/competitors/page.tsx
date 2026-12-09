import type { Metadata } from "next";
import { AnswersTabs, ApiNotice } from "@/components/answers/answers-tabs";
import { CompetitorsView } from "@/components/answers/competitors-view";
import { ControlBar } from "@/components/controls/control-bar";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { getFacets, isDemoSite } from "@/lib/data";
import { getCompetitors } from "@/lib/data/answers";
import type { FilterDimension } from "@/lib/data/types";
import { loadSitePage } from "@/lib/site-page";
import { answerPlatforms, PROVIDERS } from "@/components/answers/platforms";

// Answers → Competitors (04 C12): share of voice, mention rates by
// competitor and engine with their likely range, head-to-head gaps.

const FILTERS: FilterDimension[] = ["platform"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/answers/competitors">): Promise<Metadata> {
  return { title: `Competitors · ${decodeURIComponent((await params).site)}` };
}

export default async function CompetitorsPage({ params, searchParams }: PageProps<"/[org]/[site]/answers/competitors">) {
  const p = await loadSitePage(params, searchParams);
  const { tested, platforms } = answerPlatforms(p);
  const [report, facetList] = await Promise.all([
    getCompetitors(p.userId, { siteId: p.site.id, range: p.range, platforms }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
  ]);
  return (
    <PendingProvider>
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={Object.fromEntries(facetList)} sources={[report.source]} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <AnswersTabs siteBase={p.siteBase} active="competitors" carried={p.carried} />
        <SectionHeader title="Competitors" purpose="How often AI answers name you and the competitors you track, on each engine, and where they name them instead of you.">
          <ApiNotice providers={tested.map((x) => PROVIDERS[x] ?? x)} />
        </SectionHeader>
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
        <CompetitorsView report={report} range={{ from: p.range.from, to: p.range.to }} siteBase={p.siteBase} timezone={p.site.timezone} />
      </PendingRegion>
    </PendingProvider>
  );
}
