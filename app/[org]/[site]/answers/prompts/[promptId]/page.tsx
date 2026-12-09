import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ApiNotice } from "@/components/answers/answers-tabs";
import { answerPlatforms, PROVIDERS } from "@/components/answers/platforms";
import { PromptDetailView } from "@/components/answers/prompt-detail";
import { ControlBar } from "@/components/controls/control-bar";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { DemoDataNote } from "@/components/section-header";
import { CrumbLabel } from "@/components/shell/crumb-label";
import { getFacets, isDemoSite } from "@/lib/data";
import { getPromptDetail } from "@/lib/data/answers";
import type { FilterDimension } from "@/lib/data/types";
import { loadSitePage } from "@/lib/site-page";

// The prompt detail page (08 §7, 04 C7): one prompt's results per engine,
// every run, who else is named, what's cited, and its history.

const FILTERS: FilterDimension[] = ["platform"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/answers/prompts/[promptId]">): Promise<Metadata> {
  return { title: `Prompt · ${decodeURIComponent((await params).site)}` };
}

export default async function PromptPage({ params, searchParams }: PageProps<"/[org]/[site]/answers/prompts/[promptId]">) {
  const p = await loadSitePage(params, searchParams);
  const { promptId } = await params;
  const { tested, platforms } = answerPlatforms(p);
  const [detail, facetList] = await Promise.all([
    getPromptDetail(p.userId, { siteId: p.site.id, promptId, range: p.range, compare: p.compare ? { from: p.compare.from, to: p.compare.to } : null, platforms }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
  ]);
  if (!detail) notFound();
  const text = detail.prompt.text;
  return (
    <PendingProvider>
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={Object.fromEntries(facetList)} sources={[detail.source]} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <CrumbLabel href={`${p.siteBase}/answers/prompts/${promptId}`} label={`“${text.slice(0, 40)}${text.length > 40 ? "…" : ""}”`} />
        <Link href={`${p.siteBase}/answers/prompts${p.carried}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden className="size-3.5" />
          All prompts
        </Link>
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
        <PromptDetailView detail={detail} range={{ from: p.range.from, to: p.range.to }} siteRef={p.ref} siteBase={p.siteBase} timezone={p.site.timezone} />
        <ApiNotice providers={tested.map((x) => PROVIDERS[x] ?? x)} />
      </PendingRegion>
    </PendingProvider>
  );
}
