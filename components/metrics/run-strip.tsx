import { formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";

// "7 of 10 runs" as ten dots: filled = mentioned or cited, hollow = not (08 §6).
// Over more than ten runs each dot stands for a tenth of them. Always paired
// with the text; the dots alone are decoration.

export function RunStrip({ k, n, className }: { k: number; n: number; className?: string }) {
  if (n === 0) return null;
  const dots = Math.min(n, 10);
  const filled = Math.round((k / n) * dots);
  return (
    <span aria-hidden className={cn("inline-flex items-center gap-[3px]", className)} title={`${formatCount(k)} of ${formatCount(n)} runs`}>
      {Array.from({ length: dots }, (_, i) => (
        <span
          key={i}
          className={cn("size-[7px] rounded-full border border-foreground/70", i < filled ? "bg-foreground/80" : "bg-transparent")}
        />
      ))}
    </span>
  );
}
