import { provenanceLabel, ProvenanceGlyph } from "@/components/metrics/provenance";
import { GAP_REASONS } from "@/lib/data/catalog";
import { bucketLabel, bucketsFor, describePoint, formatValue, gapAt, type ChartModel } from "./model";

// The chart's table twin (09 §6.2): the same data as a real table, one row per
// bucket, provenance once per column header (each column is single-class).

export function ChartTable({ model, hidden, caption }: { model: ChartModel; hidden: Set<string>; caption: string }) {
  const series = model.series.filter((s) => !hidden.has(s.id));
  const buckets = bucketsFor(model);
  const withCompare = series.some((s) => s.compare);

  return (
    <div tabIndex={0} role="region" aria-label={`${caption}: table`} className="relative max-h-96 overflow-auto rounded-md border">
      <table className="w-full border-collapse text-sm tabular-nums">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-card">
          <tr className="border-b border-border-strong">
            <th scope="col" className="px-3 py-2 text-left font-medium text-muted-foreground">
              {model.grain === "day" ? "Day" : model.grain === "week" ? "Week" : "Month"}
            </th>
            {series.map((s) => (
              <th key={s.id} scope="col" colSpan={withCompare ? 2 : 1} className="px-3 py-2 text-right font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: s.color }} />
                  {s.label}
                </span>
                <span className="flex items-center justify-end gap-1 text-xs font-normal text-muted-foreground">
                  <ProvenanceGlyph provenance={s.provenance} className="size-3" />
                  {provenanceLabel({ provenance: s.provenance, source: s.source })}
                </span>
              </th>
            ))}
          </tr>
          {withCompare && (
            <tr className="border-b">
              <td />
              {series.map((s) => [
                <th key={`${s.id}-now`} scope="col" className="px-3 pb-1 text-right text-xs font-normal text-muted-foreground">
                  This period
                </th>,
                <th key={`${s.id}-before`} scope="col" className="px-3 pb-1 text-right text-xs font-normal text-muted-foreground">
                  Previous
                </th>,
              ])}
            </tr>
          )}
        </thead>
        <tbody>
          {buckets.map((b, i) => (
            <tr key={b.from} className="border-b last:border-0">
              <th scope="row" className="px-3 py-1.5 text-left font-normal whitespace-nowrap">
                {bucketLabel(b, model.grain)}
              </th>
              {series.map((s) => {
                const point = s.points.find((p) => p.t === b.from);
                const gap = gapAt(s, b.from);
                const before = s.compare?.[i];
                return [
                  <td key={`${s.id}-now`} className="px-3 py-1.5 text-right whitespace-nowrap">
                    {point ? (
                      <>
                        {point.n !== undefined ? describePoint(point, model.unit) : formatValue(point.v, model.unit)}
                        {point.partial && <span className="text-muted-foreground"> · incomplete</span>}
                      </>
                    ) : (
                      <span className="text-muted-foreground">{gap ? `No data: ${GAP_REASONS[gap.reason].toLowerCase()}` : "—"}</span>
                    )}
                  </td>,
                  withCompare && (
                    <td key={`${s.id}-before`} className="px-3 py-1.5 text-right whitespace-nowrap text-muted-foreground">
                      {before ? formatValue(before.v, model.unit, { sampled: before.n !== undefined }) : "—"}
                    </td>
                  ),
                ];
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
