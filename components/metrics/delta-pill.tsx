import type { MetricInfo } from "@/lib/data/catalog";
import type { Delta } from "@/lib/data/types";
import { formatChange, formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";

// A signed change vs the comparison period: always a sign and an arrow, and
// colour only when it means something (06 §3.6). Sampled deltas are coloured
// only when the backend says the change is significant.

export function DeltaPill({
  delta,
  unit,
  polarity,
  sampled = false,
  compareLabel = "vs previous period",
  className,
}: {
  delta?: Delta;
  unit: MetricInfo["unit"];
  polarity: MetricInfo["polarity"];
  sampled?: boolean;
  compareLabel?: string;
  className?: string;
}) {
  if (!delta) return null;
  const up = delta.abs > 0;
  const flat = delta.abs === 0;
  let text: string;
  if (flat) text = "no change";
  else if (unit === "ratio") text = formatChange(delta.abs, "pp");
  else if (unit === "score") text = `${up ? "+" : "−"}${Math.abs(Math.round(delta.abs))} pts`;
  else if (delta.pct === null) text = `+${formatCount(delta.abs)} (from 0)`;
  else text = formatChange(delta.pct, "pct");

  const meaningful = !flat && polarity !== "neutral" && (!sampled || delta.significant === true);
  const good = up === (polarity === "up_good");
  const arrow = flat ? "▸" : up ? "▲" : "▼";
  const significance = sampled ? (delta.significant ? ", a significant change" : ", within normal variation") : "";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 text-xs font-medium whitespace-nowrap tabular-nums",
        meaningful ? (good ? "text-delta-good" : "text-delta-bad") : "text-muted-foreground",
        className,
      )}
    >
      <span aria-hidden className="text-[0.625rem]">
        {arrow}
      </span>
      <span aria-hidden>{text}</span>
      {sampled && delta.significant && (
        <span aria-hidden title="Significant change" className="ml-0.5 text-[0.625rem]">
          {"◆"}
        </span>
      )}
      <span className="sr-only">
        {flat ? "No change" : `${up ? "Up" : "Down"} ${text.replace("−", "")}`} {compareLabel}
        {significance}
      </span>
    </span>
  );
}
