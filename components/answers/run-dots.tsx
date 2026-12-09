"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { RunDot } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// The run strip (08 §6) as links: one dot per run in time order, filled =
// mentioned (or cited), hollow = not, ✕ = failed (not counted), a pulse while
// running. 8 px dots in 24 px targets (WCAG 2.5.8); one tab stop, arrows move.

export function RunDots({ dots, siteBase, label, by = "mentioned", timezone }: { dots: RunDot[]; siteBase: string; label: string; by?: "mentioned" | "cited"; timezone: string }) {
  const [focus, setFocus] = useState(dots.length - 1);
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  if (!dots.length) return null;
  const when = (at: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(new Date(at));

  function move(to: number) {
    const next = Math.max(0, Math.min(dots.length - 1, to));
    setFocus(next);
    refs.current[next]?.focus();
  }

  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex items-center"
      onKeyDown={(e) => {
        const keys: Record<string, number> = { ArrowRight: focus + 1, ArrowLeft: focus - 1, Home: 0, End: dots.length - 1 };
        if (e.key in keys) {
          e.preventDefault();
          move(keys[e.key]);
        }
      }}
    >
      {dots.map((d, i) => {
        const hit = by === "mentioned" ? d.mentioned : d.cited;
        const outcome = d.status === "failed" ? "failed, not counted" : d.status === "running" ? "running" : d.status === "queued" ? "queued" : hit ? (by === "mentioned" ? "mentioned you" : "cited your site") : by === "mentioned" ? "didn't mention you" : "didn't cite your site";
        return (
          <Link
            key={d.runId}
            ref={(el) => {
              refs.current[i] = el;
            }}
            href={`${siteBase}/answers/runs/${d.runId}`}
            scroll={false}
            tabIndex={i === focus ? 0 : -1}
            onFocus={() => setFocus(i)}
            aria-label={`Run ${i + 1} of ${dots.length}, ${when(d.at)}: ${outcome}`}
            title={`${when(d.at)}: ${outcome}`}
            className="flex size-[18px] items-center justify-center rounded-sm hover:bg-muted"
          >
            {d.status === "failed" ? (
              <span aria-hidden className="text-[10px] leading-none text-muted-foreground">
                ✕
              </span>
            ) : (
              <span
                aria-hidden
                className={cn(
                  "size-2 rounded-full border border-foreground/70",
                  hit && d.status === "succeeded" && "bg-foreground/80",
                  (d.status === "running" || d.status === "queued") && "animate-pulse border-dashed border-muted-foreground",
                )}
              />
            )}
          </Link>
        );
      })}
    </div>
  );
}
