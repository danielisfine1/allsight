import { CircleCheck, Hourglass, OctagonAlert, TriangleAlert } from "lucide-react";
import type { SiteHealth } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// Health is an icon + label, never a coloured dot alone (09 §3).

const HEALTH = {
  healthy: { icon: CircleCheck, label: "Healthy", className: "text-status-good" },
  warning: { icon: TriangleAlert, label: "Needs attention", className: "text-status-warning" },
  critical: { icon: OctagonAlert, label: "Broken", className: "text-status-critical" },
  setup: { icon: Hourglass, label: "Setting up", className: "text-muted-foreground" },
} as const;

export function HealthIcon({ health, className }: { health: SiteHealth; className?: string }) {
  const { icon: Icon, label, className: tone } = HEALTH[health];
  return <Icon aria-label={label} role="img" className={cn("size-3.5 shrink-0", tone, className)} strokeWidth={2} />;
}

export function healthLabel(health: SiteHealth): string {
  return HEALTH[health].label;
}
