"use client";

import { EqualApproximately, FlaskConical, Import, ScanEye, Sparkles, type LucideIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PROVENANCE, QUALIFIERS } from "@/lib/data/catalog";
import type { Provenance, Qualifier } from "@/lib/data/types";
import { formatCount, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

// Where a number comes from, as glyph + label, never colour alone; the
// explanation opens on click or focus, not only on hover (06 §3.7).

export const PROVENANCE_ICONS: Record<Provenance, LucideIcon> = {
  measured: ScanEye,
  reported: Import,
  sampled: FlaskConical,
  estimated: EqualApproximately,
  ai_generated: Sparkles,
};

export type ProvenanceProps = {
  provenance: Provenance;
  /** Who reported it ("GA4"), or what measured it ("Cloudflare logs"). */
  source?: string;
  /** Sampled values: k of n runs. */
  k?: number;
  n?: number;
  qualifiers?: Qualifier[];
  /** The last complete day, for delayed sources. */
  dataThrough?: string;
  /** Extra lines for the popover (e.g. a formula). */
  details?: string[];
  size?: "xs" | "sm";
  /** Glyph only: allowed only in a column header that already names the class. */
  glyphOnly?: boolean;
  className?: string;
};

export function provenanceLabel({ provenance, source, k, n }: Pick<ProvenanceProps, "provenance" | "source" | "k" | "n">): string {
  const base = PROVENANCE[provenance].label;
  if (provenance === "reported" && source) return `Reported by ${source}`;
  if (provenance === "sampled" && n !== undefined) return `${base} · ${k !== undefined ? `${formatCount(k)} of ` : ""}${formatCount(n)} runs`;
  if (provenance === "measured" && source) return `${base} · ${source}`;
  return base;
}

export function ProvenanceGlyph({ provenance, className }: { provenance: Provenance; className?: string }) {
  const Icon = PROVENANCE_ICONS[provenance];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} strokeWidth={1.75} />;
}

export function ProvenanceBadge(props: ProvenanceProps) {
  const { provenance, source, qualifiers = [], dataThrough, details = [], size = "xs", glyphOnly, className } = props;
  const label = provenanceLabel(props);
  const explanation = PROVENANCE[provenance].explanation.replace("{source}", source ?? "the provider");

  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          "inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground",
          size === "xs" ? "text-xs" : "text-sm",
          glyphOnly && "min-h-6 min-w-6 justify-center",
          className,
        )}
        aria-label={`${label}. How this number is made`}
      >
        <ProvenanceGlyph provenance={provenance} className={size === "xs" ? "size-3" : "size-3.5"} />
        {!glyphOnly && <span className="truncate">{label}</span>}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-2 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <ProvenanceGlyph provenance={provenance} />
          {label}
        </p>
        <p className="text-muted-foreground">{explanation}</p>
        {provenance === "sampled" && (
          <p className="text-muted-foreground">Answers obtained through the provider&apos;s API, which can differ from the consumer app.</p>
        )}
        {details.map((line) => (
          <p key={line} className="text-muted-foreground">
            {line}
          </p>
        ))}
        {dataThrough && <p className="text-muted-foreground">Data through {formatDate(dataThrough, { year: true })}.</p>}
        {qualifiers.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {qualifiers.map((q) => (
              <QualifierTag key={q} qualifier={q} />
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Partial, thresholded, few runs…: a muted text tag, never a colour (06 §3.7). */
export function QualifierTag({ qualifier, children }: { qualifier?: Qualifier; children?: React.ReactNode }) {
  return (
    <span className="inline-flex h-5 items-center rounded-sm border px-1.5 text-xs text-muted-foreground">
      {children ?? (qualifier ? QUALIFIERS[qualifier] : null)}
    </span>
  );
}
