import { notFound } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Inspector } from "@/components/answers/inspector";
import { RouteSheet } from "@/components/route-sheet";
import { getRun } from "@/lib/data/answers";
import { getChecklist } from "@/lib/data/setup";
import { loadSitePage } from "@/lib/site-page";

// The response inspector as a sheet over the prompt list (08 §8): ← → step
// through sibling runs, Esc or Back closes it, "Open as a page" loads it alone.

export default async function RunSheet({ params }: PageProps<"/[org]/[site]/answers/runs/[runId]">) {
  const p = await loadSitePage(params);
  const { runId } = await params;
  const run = await getRun(p.userId, { siteId: p.site.id, runId });
  if (!run) notFound();
  const brand = (await getChecklist(p.userId, { siteId: p.site.id, base: p.siteBase })).items.find((i) => i.id === "brand")?.detail.replace(/^Answers are matched against /, "").split(", ")[0] ?? p.site.primaryHost;
  return (
    <RouteSheet title={`“${run.promptText}”`} className="data-[side=right]:sm:max-w-5xl">
      <Inspector run={run} siteBase={p.siteBase} timezone={p.site.timezone} brand={brand} />
      <a href={`${p.siteBase}/answers/runs/${runId}`} className="inline-flex items-center gap-1 self-end text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">
        Open as a page
        <ArrowRight aria-hidden className="size-3.5" />
      </a>
    </RouteSheet>
  );
}
