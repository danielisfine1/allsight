import { DeltaPill } from "@/components/metrics/delta-pill";
import { EvidenceBadge } from "@/components/metrics/evidence-badge";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { METRICS } from "@/lib/data/catalog";
import type { Annotation, ExpectedOutcome, ImpactAssessment } from "@/lib/data/types";
import { formatChange, formatCount, formatDate, formatPercent } from "@/lib/format";
import { ImpactChart } from "./impact-chart";

// One metric's evidence for a decision (07 §4.2, §5): the badge and the
// backend's sentence first, as returned, then the method, the before / after
// chart, the numbers, and what else could explain it.

export const CORRELATION_CAPTION = "AllSight shows what changed after a decision. Unless a controlled test was run, this is correlation, not proof of cause.";

const CONFOUNDER_LABEL: Record<string, string> = {
  concurrent_decision: "Another change",
  external_event: "External event",
  data_gap: "Data gap",
  prompt_edit: "Prompt edit",
  engine_model_change: "Engine model change",
  definition_change: "Definition change",
};

function value(v: { v: number; k?: number; n?: number } | null, rate: boolean, days: number): string {
  if (!v) return "—";
  if (rate) return `${formatCount(v.k ?? 0)} of ${formatCount(v.n ?? 0)} runs (${formatPercent(v.v, { sampled: true })})`;
  return `${formatCount(v.v)} in ${days} d`;
}

export function directionNote(a: ImpactAssessment, expected?: ExpectedOutcome): string | null {
  if (!a.observedChange || !expected || expected.metric !== a.metric || expected.direction === "none") return null;
  const up = a.observedChange.abs > 0;
  return up === (expected.direction === "up") ? "as expected" : "opposite to expected";
}

export function Assessment({
  assessment: a,
  annotations,
  expected,
  siteBase,
  timezone,
  compact,
}: {
  assessment: ImpactAssessment;
  annotations: Annotation[];
  expected?: ExpectedOutcome;
  siteBase: string;
  timezone: string;
  compact?: boolean;
}) {
  const info = METRICS[a.metric];
  const rate = info.unit === "ratio";
  // A window's length in days (the after window may still be running).
  const span = (w: { from: string; to: string }) => Math.round((Date.parse(w.to) - Date.parse(w.from)) / 86_400_000) + 1;
  const beforeDays = span(a.windows.before);
  const days = span(a.windows.after);
  const change = a.observedChange;
  const note = directionNote(a, expected);
  const title =
    a.before && a.after
      ? rate
        ? `${info.label} for ${a.scope}: ${formatPercent(a.before.v, { sampled: true })} before, ${formatPercent(a.after.v, { sampled: true })} after`
        : `${info.label} for ${a.scope}: ${formatCount(a.before.v)} in ${beforeDays} days before, ${formatCount(a.after.v)} in ${days} days after`
      : `${info.label} for ${a.scope}`;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <EvidenceBadge evidence={a.evidence} className="text-sm font-medium text-foreground" />
          {change && (
            <span className="inline-flex items-center gap-1.5 text-xs">
              <DeltaPill delta={{ abs: change.abs, pct: rate ? null : change.pct, significant: a.evidence !== "no_detectable_change" }} unit={info.unit} polarity={info.polarity} sampled={rate} compareLabel="after vs before" />
              {note && <span className="text-muted-foreground">· {note}</span>}
            </span>
          )}
          <ProvenanceBadge provenance={a.provenance} source={a.provenance === "reported" ? "GA4" : undefined} k={a.after?.k} n={a.after?.n} />
        </div>
        <blockquote className="border-l-2 pl-3 text-sm leading-relaxed text-ink-secondary">“{a.evidenceText}”</blockquote>
        <p className="text-xs text-muted-foreground">
          Method: {a.method} · computed {formatDate(a.computedAt.slice(0, 10))}
        </p>
      </div>
      {!compact && <ImpactChart assessment={a} annotations={annotations} title={title} siteBase={siteBase} timezone={timezone} />}
      {a.before && a.after && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <caption className="sr-only">Before and after for {info.label}</caption>
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  <span className="sr-only">Scope</span>
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  Before ({formatDate(a.windows.before.from)} – {formatDate(a.windows.before.to)})
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  After ({formatDate(a.windows.after.from)} – {formatDate(a.windows.after.to)})
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">Observed change</th>
                <th scope="col" className="py-1.5 font-medium">Normal variation</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t">
                <th scope="row" className="py-1.5 pr-3 text-left font-medium">
                  {a.scope}
                </th>
                <td className="py-1.5 pr-3 tabular-nums">{value(a.before, rate, beforeDays)}</td>
                <td className="py-1.5 pr-3 tabular-nums">{value(a.after, rate, days)}</td>
                <td className="py-1.5 pr-3 tabular-nums">{change ? (rate ? formatChange(change.abs, "pp") : change.pct !== null ? formatChange(change.pct, "pct") : "from 0") : "—"}</td>
                <td className="py-1.5 tabular-nums text-muted-foreground">{a.interval ? `${formatChange(a.interval.lo, rate ? "pp" : "pct")} to ${formatChange(a.interval.hi, rate ? "pp" : "pct")}` : "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <div className="text-sm">
        <h4 className="text-xs font-medium text-muted-foreground">Things that could also explain this</h4>
        {a.confounders.length ? (
          <ul className="mt-1 flex flex-col gap-0.5">
            {a.confounders.map((c) => (
              <li key={`${c.type}-${c.ref ?? c.title}`} className="text-sm">
                <span className="text-muted-foreground">{CONFOUNDER_LABEL[c.type]} · </span>
                {c.title} <span className="text-muted-foreground">({formatDate(c.at.slice(0, 10))})</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">None found. AllSight only knows about changes that are logged, detected, or in the external-events registry.</p>
        )}
      </div>
    </div>
  );
}
