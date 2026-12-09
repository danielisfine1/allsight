import { ChevronRight, EyeOff } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

// "What we can't see" (05 §2.3, 09 §5): the known gaps of a section's
// sources, said plainly so nobody reads a missing number as zero.

export function CantSee({ items }: { items: React.ReactNode[] }) {
  return (
    <Collapsible className="rounded-lg border border-dashed">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-4 py-3 text-left text-sm">
        <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
        <EyeOff aria-hidden className="size-4 text-muted-foreground" />
        <span className="font-medium">What we can&apos;t see</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="flex list-disc flex-col gap-1.5 px-4 pb-4 pl-12 text-sm text-ink-secondary">
          {items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
