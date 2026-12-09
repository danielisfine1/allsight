import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

// The wizard's numbered steps (02 F2), each with a one-line why. Done steps
// are ticked; the current one is marked for assistive tech.

export type Step = { id: string; label: string; done: boolean };

export function Stepper({ steps, current }: { steps: Step[]; current: string }) {
  return (
    <ol aria-label="Add a website" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      {steps.map((s, i) => {
        const active = s.id === current;
        return (
          <li key={s.id} aria-current={active ? "step" : undefined} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden className="h-px w-6 bg-border" />}
            <span
              aria-hidden
              className={cn(
                "flex size-6 items-center justify-center rounded-full border text-xs tabular-nums",
                s.done && "border-transparent bg-status-good text-white",
                active && !s.done && "border-accent-brand text-accent-brand",
              )}
            >
              {s.done ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cn(active ? "font-medium" : "text-muted-foreground")}>
              {s.label}
              <span className="sr-only">{s.done ? " (done)" : active ? " (current step)" : ""}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
