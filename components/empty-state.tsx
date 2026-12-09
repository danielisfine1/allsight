import { Ban, FilterX, Hourglass, Import, Minus, OctagonAlert, Plug, Sprout, type LucideIcon } from "lucide-react";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

// Unknown is not zero (09 §1): each state looks and reads differently, keeps
// the widget's frame, and offers a next step.
//   not_connected   a source this widget needs isn't connected
//   awaiting        connected, still waiting for the first data
//   filtered        the filters match nothing (echoes them, offers a way out)
//   zero            a true zero: it's an answer, not a missing value
//   provider_terms / no_api   can't be measured here, and why
//   blank           nothing created yet
//   error           we couldn't load it

export type EmptyVariant = "not_connected" | "awaiting" | "filtered" | "zero" | "provider_terms" | "no_api" | "blank" | "error";

const ICONS: Record<EmptyVariant, LucideIcon> = {
  not_connected: Plug,
  awaiting: Hourglass,
  filtered: FilterX,
  zero: Minus,
  provider_terms: Ban,
  no_api: Import,
  blank: Sprout,
  error: OctagonAlert,
};

const TITLES: Record<EmptyVariant, string> = {
  not_connected: "Not connected",
  awaiting: "Waiting for data",
  filtered: "Nothing matches these filters",
  zero: "Zero in this range",
  provider_terms: "Not available",
  no_api: "Import only",
  blank: "Nothing here yet",
  error: "Couldn't load this",
};

export function EmptyState({
  variant,
  title,
  children,
  actions,
  size = "md",
  className,
}: {
  variant: EmptyVariant;
  title?: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
  size?: "sm" | "md";
  className?: string;
}) {
  const Icon = ICONS[variant];
  if (size === "sm") {
    return (
      <div data-empty={variant} className={cn("flex items-start gap-2 text-sm text-muted-foreground", className)}>
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
        <div className="flex min-w-0 flex-col gap-1">
          <span>
            <span className="font-medium text-foreground">{title ?? TITLES[variant]}</span>
            {children ? <> · {children}</> : null}
          </span>
          {actions && <div className="flex flex-wrap gap-x-3 gap-y-1">{actions}</div>}
        </div>
      </div>
    );
  }
  return (
    <Empty data-empty={variant} className={cn("gap-3 p-4", className)}>
      <EmptyHeader className="gap-1.5">
        <EmptyMedia variant="icon">
          <Icon strokeWidth={1.75} />
        </EmptyMedia>
        <EmptyTitle className="text-base">{title ?? TITLES[variant]}</EmptyTitle>
        {children && <EmptyDescription className="text-sm">{children}</EmptyDescription>}
      </EmptyHeader>
      {actions && <EmptyContent className="flex-row flex-wrap justify-center">{actions}</EmptyContent>}
    </Empty>
  );
}
