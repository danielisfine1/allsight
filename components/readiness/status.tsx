import { CircleCheck, CircleDashed, CircleX, Info, TriangleAlert } from "lucide-react";
import type { CheckStatus } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

// A readiness check's status as icon + label, never colour alone (06 §3.7),
// and its last 30 days as a strip of days (each one labelled for screen
// readers as a whole: how many days of each).

export const CHECK_STATUS: Record<CheckStatus, { icon: typeof CircleCheck; label: string; className: string; cell: string }> = {
  pass: { icon: CircleCheck, label: "Pass", className: "text-status-good", cell: "bg-status-good" },
  warn: { icon: TriangleAlert, label: "Warning", className: "text-status-warning", cell: "bg-status-warning" },
  fail: { icon: CircleX, label: "Fail", className: "text-status-critical", cell: "bg-status-critical" },
  info: { icon: Info, label: "Info", className: "text-muted-foreground", cell: "bg-muted-foreground/40" },
  unknown: { icon: CircleDashed, label: "Not checked", className: "text-muted-foreground", cell: "border border-dashed border-muted-foreground/50" },
};

export function CheckStatusBadge({ status, compact, className }: { status: CheckStatus; compact?: boolean; className?: string }) {
  const s = CHECK_STATUS[status];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-sm", className)}>
      <s.icon aria-hidden className={cn("size-4 shrink-0", s.className)} strokeWidth={2} />
      <span className={compact ? "sr-only" : "font-medium"}>{s.label}</span>
    </span>
  );
}

export function HistoryStrip({ days, label }: { days: { day: string; status: CheckStatus }[]; label: string }) {
  const counts = (Object.keys(CHECK_STATUS) as CheckStatus[])
    .map((s) => [s, days.filter((d) => d.status === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${CHECK_STATUS[s].label.toLowerCase()}`);
  return (
    <div role="img" aria-label={`${label}, last ${days.length} days: ${counts.join(", ")}`} className="flex items-center gap-[2px]">
      {days.map((d) => (
        <span key={d.day} title={`${formatDate(d.day)}: ${CHECK_STATUS[d.status].label}`} className={cn("h-3 w-1.5 rounded-[1px]", CHECK_STATUS[d.status].cell)} />
      ))}
    </div>
  );
}
