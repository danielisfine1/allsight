import { STATUS_CLASSES, STATUS_ORDER } from "@/lib/data/catalog";
import type { StatusClass } from "@/lib/data/types";
import { formatCount, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

// Status codes as a 100 % stacked bar in status order. This series means good
// or bad, so it wears the status tokens (05 §4.2), with a text twin.

const TONE: Record<string, string> = {
  good: "bg-status-good",
  neutral: "bg-chart-context",
  warning: "bg-status-warning",
  serious: "bg-status-serious",
  critical: "bg-status-critical",
};

export function StatusBar({ status, className, legend }: { status: Record<StatusClass, number>; className?: string; legend?: boolean }) {
  const total = STATUS_ORDER.reduce((s, k) => s + status[k], 0);
  if (!total) return <span className="text-xs text-muted-foreground">—</span>;
  const parts = STATUS_ORDER.filter((k) => status[k] > 0);
  const text = parts.map((k) => `${STATUS_CLASSES[k].label} ${formatPercent(status[k] / total)}`).join(", ");
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div role="img" aria-label={`Status codes: ${text}`} className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
        {parts.map((k) => (
          <span key={k} className={TONE[STATUS_CLASSES[k].tone]} style={{ width: `${(status[k] / total) * 100}%` }} />
        ))}
      </div>
      {legend && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {parts.map((k) => (
            <li key={k} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={cn("size-2 rounded-[2px]", TONE[STATUS_CLASSES[k].tone])} />
              {STATUS_CLASSES[k].label}
              <span className="text-foreground tabular-nums">{formatCount(status[k])}</span>
              <span className="tabular-nums">({formatPercent(status[k] / total)})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "97 %" of requests answered 2xx or 3xx. */
export function successShare(status: Record<StatusClass, number>): number | null {
  const total = STATUS_ORDER.reduce((s, k) => s + status[k], 0);
  return total ? (status["2xx"] + status["3xx"]) / total : null;
}
