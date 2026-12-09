import { notFound } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Assessment, CORRELATION_CAPTION } from "@/components/decisions/assessment";
import { DecisionActions, ReviewActions } from "@/components/decisions/decision-actions";
import { DecisionMeta, DiffView, ScopeChips, expectedSentence } from "@/components/decisions/decision-view";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { EvidenceBadge } from "@/components/metrics/evidence-badge";
import { RouteSheet } from "@/components/route-sheet";
import { getPrompts } from "@/lib/data/answers";
import { METRICS, PLATFORMS } from "@/lib/data/catalog";
import { getDecision, getDetectedChange } from "@/lib/data/decisions";
import { formatDate, formatTime } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// The decision sheet (07 §4.1): opened from a rail marker or a list, over the
// page you were on, which stays as it was. Back or Esc closes it; "Open full
// analysis" loads the whole page.

export default async function DecisionSheet({ params }: PageProps<"/[org]/[site]/decisions/[decisionId]">) {
  const p = await loadSitePage(params);
  const { decisionId } = await params;
  const full = `${p.siteBase}/decisions/${decisionId}`;

  if (decisionId.startsWith("ac_")) {
    const change = await getDetectedChange(p.userId, { siteId: p.site.id, id: decisionId });
    if (!change) notFound();
    return (
      <RouteSheet title={change.title} description={`Detected change · ${formatDate(change.at.slice(0, 10), { year: true })} ${formatTime(change.at, p.site.timezone)} · ${change.status === "to_review" ? "to review" : change.status}`}>
        <p className="text-sm text-muted-foreground">
          AllSight&apos;s daily robots.txt fetch saw this change. It affects {change.affects.platforms.map((x) => PLATFORMS[x].name).join(", ") || "all crawlers"} on all pages.
        </p>
        <DiffView change={change} />
        {change.status !== "logged" && <ReviewActions siteRef={p.ref} change={change} />}
      </RouteSheet>
    );
  }

  const today = p.today;
  const [detail, prompts] = await Promise.all([
    getDecision(p.userId, { siteId: p.site.id, decisionId }),
    getPrompts(p.userId, { siteId: p.site.id, range: { from: today, to: today }, compare: null, platforms: [] }),
  ]);
  if (!detail) notFound();
  const d = detail.decision;
  const [primary, ...others] = detail.assessments;
  const expected = expectedSentence(d);

  return (
    <RouteSheet title={d.title} description={<DecisionMeta decision={d} timezone={p.site.timezone} />}>
      <div className="flex flex-col gap-1.5 text-sm">
        <ScopeChips decision={d} siteBase={p.siteBase} promptText={(id) => prompts.prompts.find((x) => x.id === id)?.text ?? id} />
        {expected && <p className="text-muted-foreground">{expected}</p>}
      </div>
      {primary && d.status !== "planned" ? (
        <div className="flex flex-col gap-3 border-t pt-3">
          <h3 className="text-sm font-medium">{METRICS[primary.metric].label}</h3>
          <Assessment assessment={primary} annotations={detail.annotations} expected={d.expected} siteBase={p.siteBase} timezone={p.site.timezone} compact />
        </div>
      ) : (
        <p className="border-t pt-3 text-sm text-muted-foreground">Planned. Evidence starts once it&apos;s done and there are 14 days of data after it.</p>
      )}
      {others.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t pt-3">
          <h3 className="text-sm font-medium">Also moved after this date</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {others.map((a) => {
              const info = METRICS[a.metric];
              return (
                <li key={a.metric} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>{info.label}</span>
                  {a.observedChange && (
                    <DeltaPill
                      delta={{ abs: a.observedChange.abs, pct: info.unit === "ratio" ? null : a.observedChange.pct, significant: a.evidence !== "no_detectable_change" }}
                      unit={info.unit}
                      polarity={info.polarity}
                      sampled={info.unit === "ratio"}
                      compareLabel="after vs before"
                    />
                  )}
                  <EvidenceBadge evidence={a.evidence} />
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{CORRELATION_CAPTION}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <DecisionActions siteRef={p.ref} decision={d} listHref={`${p.siteBase}/decisions`} />
        {/* A plain link: the full page loads instead of the sheet again. */}
        <a href={full} className={buttonVariants({ size: "sm" })}>
          Open full analysis
          <ArrowRight />
        </a>
      </div>
    </RouteSheet>
  );
}
