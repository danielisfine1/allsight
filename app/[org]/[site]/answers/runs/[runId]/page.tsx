import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Inspector } from "@/components/answers/inspector";
import { DemoDataNote } from "@/components/section-header";
import { CrumbLabel } from "@/components/shell/crumb-label";
import { isDemoSite } from "@/lib/data";
import { getRun } from "@/lib/data/answers";
import { getChecklist } from "@/lib/data/setup";
import { loadSitePage } from "@/lib/site-page";

// The response inspector as a full page (a shared link or a reload, 03 §4.1).

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/answers/runs/[runId]">): Promise<Metadata> {
  return { title: `Response · ${decodeURIComponent((await params).site)}` };
}

export default async function RunPage({ params }: PageProps<"/[org]/[site]/answers/runs/[runId]">) {
  const p = await loadSitePage(params);
  const { runId } = await params;
  const run = await getRun(p.userId, { siteId: p.site.id, runId });
  if (!run) notFound();
  const brand = (await getChecklist(p.userId, { siteId: p.site.id, base: p.siteBase })).items.find((i) => i.id === "brand")?.detail.replace(/^Answers are matched against /, "").split(", ")[0] ?? p.site.primaryHost;
  return (
    <main className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <CrumbLabel href={`${p.siteBase}/answers/runs/${runId}`} label={`${run.engine.label.split(" · ")[0]} · “${run.promptText.slice(0, 40)}${run.promptText.length > 40 ? "…" : ""}”`} />
      <Link href={`${p.siteBase}/answers/prompts`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />
        All prompts
      </Link>
      <h1 className="text-xl font-semibold tracking-tight text-balance">“{run.promptText}”</h1>
      {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
      <Inspector run={run} siteBase={p.siteBase} timezone={p.site.timezone} brand={brand} />
    </main>
  );
}
