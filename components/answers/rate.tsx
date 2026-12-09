import { formatPercent } from "@/lib/format";
import type { PooledRate, Rate } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// A sampled rate as the UI always says it (08 §6, contract §12.5): "k of n",
// with the percentage and its likely range only from 5 runs, and "few runs"
// under 10. A pooled rate names what it pools and its method.

export function RateText({ rate, unit = "runs", className, pooledNote = true }: { rate: Rate | PooledRate; unit?: string; className?: string; pooledNote?: boolean }) {
  const { k, n } = rate;
  if (!n) return <span className={cn("text-muted-foreground", className)}>no {unit} yet</span>;
  const pooled = "method" in rate ? rate : null;
  return (
    <span className={cn("tabular-nums", className)}>
      {k} of {n} {unit}
      {n >= 5 && (
        <span className="text-muted-foreground">
          {" "}
          ({formatPercent(k / n, { sampled: true })}, likely {formatPercent(rate.lo, { sampled: true })}–{formatPercent(rate.hi, { sampled: true })})
        </span>
      )}
      {n < 10 && <span className="text-muted-foreground"> · few {unit}</span>}
      {pooled && pooledNote && pooled.method === "cluster_bootstrap" && <span className="text-muted-foreground"> · across {pooled.prompts} prompts</span>}
    </span>
  );
}

/** A compact bar for a rate with its interval: the bar is k/n, the whisker the likely range. */
export function RateBar({ rate, color = "var(--foreground)", label }: { rate: Rate; color?: string; label: string }) {
  if (!rate.n) return null;
  const p = rate.k / rate.n;
  return (
    <span role="img" aria-label={label} className="relative inline-block h-2 w-24 rounded-full bg-muted align-middle">
      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${p * 100}%`, background: color, opacity: rate.n < 5 ? 0.35 : 0.85 }} />
      {rate.n >= 5 && <span className="absolute top-1/2 h-px -translate-y-1/2 bg-foreground/60" style={{ left: `${rate.lo * 100}%`, width: `${(rate.hi - rate.lo) * 100}%` }} />}
    </span>
  );
}
