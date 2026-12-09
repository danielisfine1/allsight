import { billingConfigured } from "@/lib/billing";
import type { Metadata } from "next";
import { AnswersTabs, ApiNotice } from "@/components/answers/answers-tabs";
import { answerPlatforms, PROVIDERS } from "@/components/answers/platforms";
import { PromptListView } from "@/components/answers/prompt-list";
import { ControlBar } from "@/components/controls/control-bar";
import { EmptyState } from "@/components/empty-state";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { getFacets, isDemoSite } from "@/lib/data";
import { getPrompts } from "@/lib/data/answers";
import type { FilterDimension, PromptRow } from "@/lib/data/types";
import { loadSitePage, param } from "@/lib/site-page";

// Answers → Prompts (W4, 08 §2): the prompts, how each engine answers them,
// and every run one click away in the response inspector.

const FILTERS: FilterDimension[] = ["platform"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/answers/prompts">): Promise<Metadata> {
  return { title: `Prompts · ${decodeURIComponent((await params).site)}` };
}

/** Largest change first (08 §2: blended defaults beat a pure sort); prompts without a change keep their order. */
function changeSize(row: PromptRow): number {
  return Math.max(-1, ...row.results.map((r) => (r.delta ? Math.abs(r.delta.abs) + (r.delta.significant ? 1 : 0) : -1)));
}

export default async function PromptsPage({ params, searchParams }: PageProps<"/[org]/[site]/answers/prompts">) {
  const p = await loadSitePage(params, searchParams);
  // The platforms answers can come from: the engines this site can run.
  const { tested, platforms } = answerPlatforms(p);
  const [list, facetList] = await Promise.all([
    getPrompts(p.userId, { siteId: p.site.id, range: p.range, compare: p.compare ? { from: p.compare.from, to: p.compare.to } : null, platforms }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
  ]);

  const group = param(p.raw, "group");
  const status = param(p.raw, "status");
  const origin = param(p.raw, "origin");
  const q = param(p.raw, "q")?.toLowerCase();
  const only = param(p.raw, "prompt");
  const rows = list.prompts
    .filter((r) => (status === "archived" ? r.status === "archived" : r.status !== "archived" && (!status || r.status === status)))
    .filter((r) => !group || (group === "none" ? !r.groupId : r.groupId === group))
    .filter((r) => !origin || r.origin === origin)
    .filter((r) => !q || r.text.toLowerCase().includes(q))
    .filter((r) => !only || r.id === only)
    .sort((a, b) => changeSize(b) - changeSize(a));
  const { prompts, ...rest } = list;
  const counts = {
    all: prompts.filter((r) => r.status !== "archived").length,
    archived: prompts.filter((r) => r.status === "archived").length,
    ungrouped: prompts.filter((r) => r.status !== "archived" && !r.groupId).length,
  };
  const defaultMarket = prompts[0]?.market ?? { country: "US", language: "en" };

  return (
    <PendingProvider>
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={Object.fromEntries(facetList)} sources={[list.source]} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <AnswersTabs siteBase={p.siteBase} active="prompts" carried={p.carried} />
        <SectionHeader title="Prompts" purpose="The questions you track, how each engine answers them, and whether the answers name and cite you.">
          <ApiNotice providers={tested.map((x) => PROVIDERS[x] ?? x)} />
        </SectionHeader>
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
        {list.source.status === "awaiting_first_data" && (
          <div className="rounded-lg border border-dashed bg-card p-4">
            <EmptyState variant="awaiting" size="sm">
              {list.source.note ?? "Your first answers are being collected."} Rows fill in as runs land; nothing here is a placeholder number.
            </EmptyState>
          </div>
        )}
        <PromptListView list={rest} rows={rows} siteRef={p.ref} siteBase={p.siteBase} timezone={p.site.timezone} defaultMarket={defaultMarket} counts={counts} planManaged={billingConfigured()} />
      </PendingRegion>
    </PendingProvider>
  );
}
