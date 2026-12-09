import Link from "next/link";
import { Flag } from "lucide-react";
import { EvidenceBadge } from "@/components/metrics/evidence-badge";
import { DECISION_CATEGORIES, METRICS } from "@/lib/data/catalog";
import type { DecisionRow } from "@/lib/data/types";
import { formatDate } from "@/lib/format";

// Decisions as a short list with their evidence (Page profile, 05 §8.2).
// Links open the decision sheet over the page.

export function DecisionItems({ items, siteBase, timezone, note }: { items: DecisionRow[]; siteBase: string; timezone: string; note?: (d: DecisionRow) => string | null }) {
  return (
    <ul className="flex flex-col divide-y">
      {items.map((d) => {
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(d.at));
        const extra = note?.(d);
        return (
          <li key={d.id} className="flex gap-2.5 py-2 first:pt-0 last:pb-0">
            <span aria-hidden className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-accent-brand text-card">
              <Flag className="size-2.5" strokeWidth={2.25} />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <Link href={`${siteBase}/decisions/${d.id}`} className="text-sm font-medium hover:underline hover:underline-offset-4">
                {d.title}
              </Link>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span className="tabular-nums">{formatDate(day)}</span>
                <span>{DECISION_CATEGORIES[d.category]}</span>
                {extra && <span>· {extra}</span>}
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
  );
}
