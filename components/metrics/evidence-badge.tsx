import { Hourglass, Minus } from "lucide-react";
import { EVIDENCE } from "@/lib/data/catalog";
import type { EvidenceCode } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// Evidence is neutral ink, never good/bad colour: a strong "changed after"
// can be bad news (07 §5.2). Three pips show strength only where a change was
// found; "not enough data" and "no detectable change" get their own glyph.

export function EvidenceBadge({ evidence, className }: { evidence: EvidenceCode; className?: string }) {
  const { label, strength } = EVIDENCE[evidence];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs text-ink-secondary", className)}>
      {evidence === "insufficient_data" ? (
        <Hourglass aria-hidden className="size-3" strokeWidth={1.75} />
      ) : evidence === "no_detectable_change" ? (
        <Minus aria-hidden className="size-3" strokeWidth={1.75} />
      ) : (
        <span aria-hidden className="inline-flex gap-[2px]">
          {[1, 2, 3].map((i) => (
            <span key={i} className={cn("h-2.5 w-1.5 rounded-[1px] border border-foreground/60", i <= strength && "bg-foreground/70")} />
          ))}
        </span>
      )}
      {label}
    </span>
  );
}
