"use client";

import { CircleAlert, CircleCheck, Hourglass, Plug, TriangleAlert, type LucideIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SourceState, SourceStatus } from "@/lib/data/types";
import { formatAgo, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

// "updated 14 min ago": the oldest lastDataAt among the sources on the page,
// with every source's state in the popover (09 §3). A source in a bad state
// turns it into a warning.

const STATES: Partial<Record<SourceState, { icon: LucideIcon; label: string; className?: string }>> = {
  healthy: { icon: CircleCheck, label: "Healthy", className: "text-status-good" },
  stale: { icon: TriangleAlert, label: "Delayed", className: "text-status-warning" },
  not_connected: { icon: Plug, label: "Not connected" },
  awaiting_first_data: { icon: Hourglass, label: "Waiting for data" },
  token_expired: { icon: CircleAlert, label: "Reconnect needed", className: "text-status-serious" },
};

export function SourceStateLabel({ status }: { status: SourceState }) {
  const s = STATES[status] ?? { icon: CircleAlert, label: status.replace(/_/g, " ") };
  return (
    <span className="inline-flex items-center gap-1">
      <s.icon aria-hidden className={cn("size-3.5", s.className)} strokeWidth={2} />
      {s.label}
    </span>
  );
}

export function Freshness({ sources }: { sources: SourceStatus[] }) {
  const live = sources.filter((s) => s.lastDataAt && s.status !== "not_connected");
  const oldest = live.map((s) => s.lastDataAt!).sort()[0];
  const bad = sources.filter((s) => s.status === "stale" || s.status === "token_expired" || s.status === "provider_error");

  return (
    <Popover>
      <PopoverTrigger className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
        {bad.length ? (
          <>
            <TriangleAlert aria-hidden className="size-3.5 text-status-warning" />
            {bad.length} source{bad.length === 1 ? "" : "s"} delayed
          </>
        ) : oldest ? (
          <span suppressHydrationWarning>updated {formatAgo(oldest)}</span>
        ) : (
          <>
            <Hourglass aria-hidden className="size-3.5" />
            waiting for data
          </>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-3">
        <p className="font-medium">Data sources on this page</p>
        <ul className="flex flex-col gap-2.5">
          {sources.map((s) => (
            <li key={s.source} className="flex flex-col gap-0.5 text-xs">
              <span className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{s.label}</span>
                <span className="text-muted-foreground">
                  <SourceStateLabel status={s.status} />
                </span>
              </span>
              <span className="text-muted-foreground" suppressHydrationWarning>
                {[
                  s.lastDataAt && `updated ${formatAgo(s.lastDataAt)}`,
                  s.dataThrough && `data through ${formatDate(s.dataThrough)}`,
                  s.status !== "not_connected" && `days in ${s.tz.replace("_", " ")}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {s.note && <span className="text-muted-foreground">{s.note}</span>}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
