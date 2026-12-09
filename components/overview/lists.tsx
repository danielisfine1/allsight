import Link from "next/link";
import { CircleAlert, Flag, OctagonAlert, TriangleAlert } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { EvidenceBadge } from "@/components/metrics/evidence-badge";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { DECISION_CATEGORIES, METRICS, PROVENANCE } from "@/lib/data/catalog";
import type { AttentionItem, ChangeItem, DecisionRow, PageMove } from "@/lib/data/types";
import { formatCount, formatDate, formatPercent } from "@/lib/format";
import { hrefWith, parseViewState, TREND_METRICS, type TrendMetric, type ViewState } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { PageLink, Section } from "./shared";

// ② Needs attention, ③ What changed, ⑥ Pages that moved, ⑦ Recent decisions
// (05 §2.1). Each line leads to its evidence or to the thing to do about it.

const SEVERITY = {
  critical: { icon: OctagonAlert, label: "Critical", className: "text-status-critical" },
  serious: { icon: CircleAlert, label: "Serious", className: "text-status-serious" },
  warning: { icon: TriangleAlert, label: "Warning", className: "text-status-warning" },
} as const;

export function NeedsAttention({ items, siteBase, checkedAt }: { items: AttentionItem[]; siteBase: string; checkedAt: string }) {
  return (
    <Section title="Needs attention" description="Problems found by AllSight's checks, most urgent first">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing needs attention. Last checked {checkedAt}.</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {items.map((item) => {
            const s = SEVERITY[item.severity];
            return (
              <li key={item.id} className="flex gap-2.5 py-2.5 first:pt-0 last:pb-0">
                <s.icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", s.className)} strokeWidth={2} />
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="text-sm">
                    <span className="sr-only">{s.label}: </span>
                    <span className="font-medium">{item.title}</span>
                  </p>
                  <p className="flex gap-1.5 text-sm text-muted-foreground">
                    <ProvenanceGlyph provenance={item.provenance} className="mt-[3px] size-3" />
                    <span className="sr-only">{PROVENANCE[item.provenance].label}: </span>
                    {item.evidence}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {item.actions.map((a) => (
                      <Link key={a.label} href={`${siteBase}/${a.section}`} className={buttonVariants({ variant: "outline", size: "xs" })}>
                        {a.label}
                      </Link>
                    ))}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

export function WhatChanged({
  items,
  siteBase,
  search,
  compareRange,
}: {
  items: ChangeItem[];
  siteBase: string;
  search: string;
  compareRange: string | null;
}) {
  return (
    <Section title="What changed" description={compareRange ? `Compared with ${compareRange}` : "Turn on a comparison to see what moved"}>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No notable changes in this range.</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {items.map((item) => {
            const href = changeHref(item, siteBase, search);
            return (
              <li key={item.id} className="py-2.5 first:pt-0 last:pb-0">
                <Link href={href} className="group flex gap-2.5 text-sm">
                  <span
                    aria-hidden
                    className={cn("mt-px w-4 shrink-0 text-center text-xs", item.direction === "decision" ? "text-accent-brand" : "text-muted-foreground")}
                  >
                    {item.direction === "up" ? "▲" : item.direction === "down" ? "▼" : <Flag className="mt-0.5 size-3.5" />}
                  </span>
                  <span className="min-w-0 group-hover:underline group-hover:underline-offset-4">
                    {item.text}
                    {item.significant && (
                      <span title="Significant change" className="ml-1 text-xs">
                        <span aria-hidden>{"◆"}</span>
                        <span className="sr-only">(a significant change)</span>
                      </span>
                    )}
                    {item.provenance && (
                      <span className="ml-1.5 inline-flex translate-y-[2px] text-muted-foreground">
                        <ProvenanceGlyph provenance={item.provenance} className="size-3" />
                        <span className="sr-only">({PROVENANCE[item.provenance].label})</span>
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/** A change links to the Overview chart in the state that shows it, or to its section. */
function changeHref(item: ChangeItem, siteBase: string, search: string): string {
  if ("section" in item.target) return `${siteBase}/${item.target.section}`;
  const patch: Partial<ViewState> = {};
  const chart = item.target.chart;
  if ((TREND_METRICS as readonly string[]).includes(chart)) patch.m = chart as TrendMetric;
  const params = new URLSearchParams(search);
  if (item.target.platform) {
    const others = parseViewState(params).filters.filter((f) => f.dim !== "platform");
    patch.filters = [...others, { dim: "platform", op: "in", values: [item.target.platform] }];
  }
  return `${hrefWith(siteBase, params, patch)}#trend`;
}

export function PagesThatMoved({ items, siteBase, query }: { items: PageMove[]; siteBase: string; query: string }) {
  return (
    <Section title="Pages that moved" description="Largest changes vs the comparison period" action={{ label: "All pages", href: `${siteBase}/pages${query}` }}>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No page data in this range yet.</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {items.map((p) => {
            const info = METRICS[p.metric];
            return (
              <li key={p.pageId} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 py-2 text-sm first:pt-0 last:pb-0">
                <PageLink path={p.path} href={`${siteBase}/pages/${p.pageId}`} />
                <span className="flex items-center gap-1.5 justify-self-end">
                  <span className="text-muted-foreground tabular-nums">
                    {info.unit === "ratio" ? formatPercent(p.value, { sampled: p.provenance === "sampled" }) : formatCount(p.value)}
                  </span>
                  <DeltaPill delta={p.delta} unit={info.unit} polarity={info.polarity} sampled={p.provenance === "sampled"} />
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <ProvenanceGlyph provenance={p.provenance} className="size-3" />
                  {info.label}
                  <span className="sr-only">({PROVENANCE[p.provenance].label})</span>
                  {p.note && (
                    <span className="inline-flex items-center gap-1 text-foreground">
                      · <TriangleAlert aria-hidden className="size-3 text-status-warning" /> {p.note.text}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

export function RecentDecisions({ items, siteBase, timezone }: { items: DecisionRow[]; siteBase: string; timezone: string }) {
  return (
    <Section title="Recent decisions" description="Changes you logged, and what moved after them" action={{ label: "All decisions", href: `${siteBase}/decisions` }}>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No changes logged yet. Log one when you change robots.txt, content or schema, and it appears on every chart.</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {items.map((d) => {
            const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(d.at));
            return (
              <li key={d.id} className="flex gap-2.5 py-2 first:pt-0 last:pb-0">
                <span aria-hidden className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-accent-brand text-card">
                  <Flag className="size-2.5" strokeWidth={2.25} />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Link href={`${siteBase}/decisions/${d.id}`} className="truncate text-sm font-medium hover:underline hover:underline-offset-4">
                    {d.title}
                  </Link>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="tabular-nums">{formatDate(day)}</span>
                    <span>{DECISION_CATEGORIES[d.category]}</span>
                    {d.evidence && (
                      <>
                        <span aria-hidden>·</span>
                        <EvidenceBadge evidence={d.evidence} />
                        {d.evidenceMetric && <span>({METRICS[d.evidenceMetric].label.toLowerCase()})</span>}
                      </>
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
