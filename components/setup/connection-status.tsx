import { Ban, CircleAlert, CircleCheck, Hourglass, Import, Info, Loader2, OctagonAlert, Pause, Plug, TriangleAlert, type LucideIcon } from "lucide-react";
import type { SourceState } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// A connection's health as icon + label, never a coloured dot alone (09 §3).

const STATES: Record<SourceState, { icon: LucideIcon; label: string; className?: string; spin?: boolean }> = {
  not_connected: { icon: Plug, label: "Not connected", className: "text-muted-foreground" },
  connecting: { icon: Loader2, label: "Connecting", spin: true },
  backfilling: { icon: Loader2, label: "Importing history", className: "text-accent-brand", spin: true },
  no_backfill: { icon: Info, label: "Full logs from today" },
  provider_terms: { icon: Ban, label: "Not available" },
  no_api: { icon: Import, label: "Import only" },
  awaiting_first_data: { icon: Hourglass, label: "Waiting for data" },
  healthy: { icon: CircleCheck, label: "Healthy", className: "text-status-good" },
  stale: { icon: TriangleAlert, label: "Delayed", className: "text-status-warning" },
  token_expired: { icon: CircleAlert, label: "Reconnect needed", className: "text-status-serious" },
  reauth_required: { icon: CircleAlert, label: "Reconnect needed", className: "text-status-serious" },
  insufficient_scope: { icon: CircleAlert, label: "Missing permission", className: "text-status-serious" },
  quota_exceeded: { icon: TriangleAlert, label: "Paused by provider", className: "text-status-warning" },
  rate_limited: { icon: TriangleAlert, label: "Paused by provider", className: "text-status-warning" },
  provider_error: { icon: OctagonAlert, label: "Provider error", className: "text-status-critical" },
  paused_by_user: { icon: Pause, label: "Paused" },
  budget_exhausted: { icon: CircleAlert, label: "Budget reached", className: "text-status-serious" },
};

export function ConnectionStatus({ status, className }: { status: SourceState; className?: string }) {
  const s = STATES[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm", className)}>
      <s.icon aria-hidden className={cn("size-4 shrink-0", s.className, s.spin && "animate-spin")} strokeWidth={2} />
      {s.label}
    </span>
  );
}
