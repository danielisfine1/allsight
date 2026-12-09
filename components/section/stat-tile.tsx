import { DeltaPill } from "@/components/metrics/delta-pill";
import { MetricInfo } from "@/components/metrics/metric-info";
import { ProvenanceBadge, type ProvenanceProps } from "@/components/metrics/provenance";
import { Sparkline } from "@/components/metrics/sparkline";
import { METRICS } from "@/lib/data/catalog";
import type { Delta, MetricId, Point } from "@/lib/data/types";

// A section's KPI (05 §2.3): value, change, a sparkline and where the number
// comes from. `missing` replaces the number when there's none to show, and
// says why (09 §4: unknown is not zero).

export function StatTile({
  label,
  metric,
  value,
  delta,
  points,
  provenance,
  sub,
  missing,
  sampled,
}: {
  label: string;
  metric?: MetricId;
  value: React.ReactNode;
  delta?: Delta;
  points?: Point[];
  provenance?: ProvenanceProps;
  sub?: React.ReactNode;
  missing?: React.ReactNode;
  sampled?: boolean;
}) {
  const info = metric ? METRICS[metric] : null;
  return (
    <div className="flex min-h-32 flex-col gap-1.5 rounded-lg border bg-card p-4">
      <h2 className="flex items-center gap-0.5 text-sm font-medium text-ink-secondary">
        {label}
        {metric && <MetricInfo metric={metric} />}
      </h2>
      {missing ? (
        <div className="flex flex-1 items-center">{missing}</div>
      ) : (
        <>
          <div className="flex items-end justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
              {info && delta && <DeltaPill delta={delta} unit={info.unit} polarity={info.polarity} sampled={sampled} />}
            </div>
            {points && points.length > 1 && <Sparkline points={points} label={label} />}
          </div>
          {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
          {provenance && (
            <div className="mt-auto pt-1">
              <ProvenanceBadge {...provenance} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
