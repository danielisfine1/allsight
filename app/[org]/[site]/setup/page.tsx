import type { Metadata } from "next";
import Link from "next/link";
import { Check, Circle, Loader2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { isDemoSite } from "@/lib/data";
import { getChecklist } from "@/lib/data/setup";
import type { ChecklistItem } from "@/lib/data/types";
import { loadSitePage } from "@/lib/site-page";
import { cn } from "@/lib/utils";

// The setup checklist (09 §2.1): required and recommended steps count
// towards "3 left" in the sidebar, optional ones are listed without making
// the bar look unfinished. Items complete themselves from system state.

const LEVEL: Record<ChecklistItem["level"], string> = { required: "Required", recommended: "Recommended", optional: "Optional" };

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/setup">): Promise<Metadata> {
  return { title: `Setup · ${decodeURIComponent((await params).site)}` };
}

export default async function SetupPage({ params }: PageProps<"/[org]/[site]/setup">) {
  const p = await loadSitePage(params);
  const { items, counts } = await getChecklist(p.userId, { siteId: p.site.id, base: p.siteBase });
  const done = counts.required.done + counts.recommended.done;
  const total = counts.required.total + counts.recommended.total;

  return (
    <main className="flex max-w-4xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader
        title={`Set up ${p.site.primaryHost}`}
        purpose="What's done, what AllSight is still working on, and what each remaining step unlocks."
        actions={
          <Link href={`${p.siteBase}/setup/sources`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Sources and connections
          </Link>
        }
      />
      {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
      <div className="flex flex-col gap-2 rounded-lg border bg-card p-4">
        <p className="text-sm">
          <span className="font-medium">
            {done} of {total} done
          </span>
          <span className="text-muted-foreground">
            {" "}
            · Required {counts.required.done} of {counts.required.total} · Recommended {counts.recommended.done} of {counts.recommended.total} · Optional {counts.optional.done} of {counts.optional.total}
          </span>
        </p>
        <Progress value={Math.round((done / Math.max(1, total)) * 100)} aria-label="Setup progress" className="gap-0" />
      </div>
      <ol className="flex flex-col divide-y rounded-lg border bg-card">
        {items.map((item) => (
          <li key={`${item.id}-${item.label}`} className="flex flex-wrap items-start gap-3 p-4">
            <span
              aria-hidden
              className={cn(
                "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border",
                item.state === "done" && "border-transparent bg-status-good text-white",
                item.state === "waiting" && "border-accent-brand text-accent-brand",
              )}
            >
              {item.state === "done" ? <Check className="size-3" strokeWidth={3} /> : item.state === "waiting" ? <Loader2 className="size-3 animate-spin" /> : <Circle className="size-2 opacity-0" />}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{item.label}</span>
                <span className="sr-only">: {item.state === "done" ? "done" : item.state === "waiting" ? "in progress" : "to do"}</span>
                <span className="rounded border px-1.5 text-xs text-muted-foreground">{LEVEL[item.level]}</span>
              </p>
              <p className="text-sm text-ink-secondary">{item.detail}</p>
              <p className="text-xs text-muted-foreground">Unlocks: {item.unlocks}</p>
            </div>
            {item.action && (
              <Link href={item.action.href} className={buttonVariants({ variant: item.state === "todo" ? "default" : "outline", size: "sm" })}>
                {item.action.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </main>
  );
}
