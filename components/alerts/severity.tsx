import { CircleAlert, OctagonAlert, TriangleAlert } from "lucide-react";
import type { AttentionItem } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// An alert's severity as icon + label, never colour alone (09 §3): the same
// marks as the Overview's Needs attention.

export const SEVERITY = {
  critical: { icon: OctagonAlert, label: "Critical", className: "text-status-critical" },
  serious: { icon: CircleAlert, label: "Serious", className: "text-status-serious" },
  warning: { icon: TriangleAlert, label: "Warning", className: "text-status-warning" },
} as const;

export function SeverityIcon({ severity, className }: { severity: AttentionItem["severity"]; className?: string }) {
  const s = SEVERITY[severity];
  return <s.icon role="img" aria-label={s.label} className={cn("size-4 shrink-0", s.className, className)} strokeWidth={2} />;
}
