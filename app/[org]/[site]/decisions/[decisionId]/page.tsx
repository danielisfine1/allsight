import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ActionRecord } from "@/components/actions/action-record";
import { Assessment, CORRELATION_CAPTION } from "@/components/decisions/assessment";
import { DecisionActions, ReviewActions } from "@/components/decisions/decision-actions";
import { DecisionMeta, DiffView, Dumbbell, ScopeChips, expectedSentence } from "@/components/decisions/decision-view";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { Section } from "@/components/overview/shared";
import { DemoDataNote } from "@/components/section-header";
import { CrumbLabel } from "@/components/shell/crumb-label";
import { isDemoSite } from "@/lib/data";
import { getPrompts } from "@/lib/data/answers";
import { METRICS, PLATFORMS } from "@/lib/data/catalog";
import { getEdgeAction } from "@/lib/data/actions";
import { getDecision, getDetectedChange } from "@/lib/data/decisions";
import { formatDate, formatTime } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// Decision detail (W6, 07 §4.2) in three labelled parts: what we changed
// (output), what moved afterwards (outcome: the evidence per metric, in the
// backend's words), what it meant for the business (impact). Detected
// changes (ids "ac_…") open their review here instead.

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/decisions/[decisionId]">): Promise<Metadata> {
  return { title: `Decision · ${decodeURIComponent((await params).site)}` };
}

export default async function DecisionPage({ params, searchParams }: PageProps<"/[org]/[site]/decisions/[decisionId]">) {
  const p = await loadSitePage(params, searchParams);
  const { decisionId } = await params;
  const href = `${p.siteBase}/decisions/${decisionId}`;
  const back = (
    <Link href={`${p.siteBase}/decisions`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="size-3.5" />
      All decisions
    </Link>
  );

  if (decisionId.startsWith("ac_")) {
    const change = await getDetectedChange(p.userId, { siteId: p.site.id, id: decisionId });
    if (!change) notFound();
    return (
      <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
        <CrumbLabel href={href} label={change.title} />
        {back}
        <DetectedChangeView change={change} siteRef={p.ref} timezone={p.site.timezone} />
      </main>
    );
  }

  const today = p.today;
  const [detail, prompts] = await Promise.all([
    getDecision(p.userId, { siteId: p.site.id, decisionId }),
    getPrompts(p.userId, { siteId: p.site.id, range: { from: today, to: today }, compare: null, platforms: [] }),
  ]);
  if (!detail) notFound();
  const d = detail.decision;
  // Applied through Cloudflare (W5-G): the action behind it, with its rules before / after, verification and Revert.
  const action = d.source === "integration_action" ? await getEdgeAction(p.userId, { siteId: p.site.id, decisionId: d.id }) : null;
  const promptText = (id: string) => prompts.prompts.find((x) => x.id === id)?.text ?? id;
  const expected = expectedSentence(d);
  const planned = d.status === "planned" && d.occurredAt > new Date().toISOString();

  return (
    <main className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <CrumbLabel href={href} label={d.title} />
      {back}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <DecisionMeta decision={d} timezone={p.site.timezone} />
          <h1 className="text-xl font-semibold tracking-tight text-balance">{d.title}</h1>
        </div>
        <DecisionActions siteRef={p.ref} decision={d} listHref={`${p.siteBase}/decisions`} />
      </header>
      {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}

      <Section title="1 · What we changed" description="The output: the change itself">
        <div className="flex flex-col gap-3 text-sm">
          {d.description && <p className="max-w-[72ch] whitespace-pre-line">{d.description}</p>}
          {action && <ActionRecord action={action} siteRef={p.ref} siteBase={p.siteBase} />}
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Affects</span>
            <ScopeChips decision={d} siteBase={p.siteBase} promptText={promptText} />
          </div>
          {expected && (
            <p>
              <span className="text-xs font-medium text-muted-foreground">Expected · </span>
              {expected}
            </p>
          )}
          {d.notes && (
            <p className="max-w-[72ch] whitespace-pre-line text-ink-secondary">
              <span className="text-xs font-medium text-muted-foreground">Notes · </span>
              {d.notes}
            </p>
          )}
          <Collapsible>
            <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground">
              <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
              History ({d.history.length} {d.history.length === 1 ? "entry" : "entries"})
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="mt-1.5 flex flex-col gap-0.5 text-xs text-muted-foreground">
                {d.history.map((h) => (
                  <li key={h.at + h.what}>
                    {formatDate(h.at.slice(0, 10), { year: true })} {formatTime(h.at, p.site.timezone)} · {h.by} · {h.what}
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </Section>

      <Section title="2 · What moved afterwards" description="The outcome: each metric before and after, with the evidence in AllSight's fixed words">
        {planned ? (
          <EmptyState variant="awaiting" size="sm">
            Planned for {formatDate(d.occurredAt.slice(0, 10), { year: true })}. Evidence starts once it&apos;s done and there are 14 days of data after it.
          </EmptyState>
        ) : detail.assessments.length ? (
          <Tabs defaultValue={detail.assessments[0].metric}>
            <TabsList aria-label="Metrics">
              {detail.assessments.map((a) => (
                <TabsTrigger key={a.metric} value={a.metric}>
                  <ProvenanceGlyph provenance={a.provenance} className="size-3" />
                  {METRICS[a.metric].label}
                </TabsTrigger>
              ))}
            </TabsList>
            {detail.assessments.map((a) => (
              <TabsContent key={a.metric} value={a.metric} className="pt-3">
                <Assessment assessment={a} annotations={detail.annotations} expected={d.expected} siteBase={p.siteBase} timezone={p.site.timezone} />
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          <EmptyState variant="blank" size="sm">
            Nothing to assess: pick an expected outcome when you edit it.
          </EmptyState>
        )}
        <p className="border-t pt-2 text-xs text-muted-foreground">{CORRELATION_CAPTION}</p>
      </Section>

      {detail.affectedPages.length > 1 && (
        <Section title="Affected pages" description="Crawler requests per page, same windows as the assessment">
          <Dumbbell pages={detail.affectedPages} siteBase={p.siteBase} />
        </Section>
      )}

      <Section title="3 · What it meant for the business" description="The impact: AI-referred visits to what it affects">
        {detail.business ? (
          <Assessment assessment={detail.business} annotations={detail.annotations} expected={d.expected} siteBase={p.siteBase} timezone={p.site.timezone} compact />
        ) : (
          <EmptyState variant="not_connected" size="sm">
            Google Analytics 4 isn&apos;t connected, so AI-referred visits before and after are unknown. The GA4 connector arrives in the next release.
          </EmptyState>
        )}
      </Section>
      {d.affects.platforms.length > 0 && <p className="text-xs text-muted-foreground">Scoped to {d.affects.platforms.map((x) => PLATFORMS[x].name).join(", ")}: metrics are counted for those platforms only.</p>}
    </main>
  );
}

function DetectedChangeView({ change, siteRef, timezone }: { change: import("@/lib/data/types").DetectedChange; siteRef: { org: string; host: string }; timezone: string }) {
  return (
    <section aria-labelledby="change-title" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <p className="text-xs text-muted-foreground">Detected change · {change.status === "to_review" ? "To review" : change.status === "dismissed" ? "Dismissed" : "Logged"}</p>
      <h1 id="change-title" className="text-xl font-semibold tracking-tight">
        {change.title}
      </h1>
      <p className="text-sm text-muted-foreground">
        {formatDate(change.at.slice(0, 10), { year: true })} {formatTime(change.at, timezone)} · detected at AllSight&apos;s daily robots.txt fetch · affects{" "}
        {change.affects.platforms.map((x) => PLATFORMS[x].name).join(", ") || "all crawlers"} on all pages
      </p>
      <DiffView change={change} />
      {change.status !== "logged" && <ReviewActions siteRef={siteRef} change={change} />}
      <p className="text-xs text-muted-foreground">Logging it pre-fills the category, time and scope, and puts it on every chart as a decision you can assess.</p>
    </section>
  );
}
