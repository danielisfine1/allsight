"use client";

import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { METRICS } from "@/lib/data/catalog";
import type { MetricId } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// ⓘ next to a metric label: the one-sentence definition, at the point of doubt (09 §5).

export function MetricInfo({ metric, extra, className }: { metric: MetricId; extra?: React.ReactNode; className?: string }) {
  const info = METRICS[metric];
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`What "${info.label}" means`}
        className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground", className)}
      >
        <Info className="size-3.5" strokeWidth={1.75} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 text-sm">
        <p className="font-medium">{info.label}</p>
        <p className="text-muted-foreground">{info.definition}</p>
        {extra}
        <p className="font-mono text-xs text-muted-foreground">{metric}@1</p>
      </PopoverContent>
    </Popover>
  );
}
