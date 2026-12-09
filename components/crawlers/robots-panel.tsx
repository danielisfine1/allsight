import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { RobotsFile } from "@/lib/data/types";
import { formatAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

// The robots.txt in force, with line numbers, so "line 14" in an access
// popover can be read in place (04 C2 robots.txt panel).

export function RobotsPanel({ file }: { file: RobotsFile }) {
  return (
    <Collapsible className="rounded-lg border bg-card">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-4 py-3 text-left">
        <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
        <span className="font-medium">robots.txt</span>
        <span className="text-xs text-muted-foreground" suppressHydrationWarning>
          {file.lines.length} lines · fetched {formatAgo(file.fetchedAt)} · Measured by AllSight&apos;s daily fetch
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">
        <ol className="overflow-x-auto py-2 font-mono text-xs leading-5">
          {file.lines.map((line, i) => (
            <li key={i} className={cn("flex gap-4 px-4", /^disallow:\s*\S/i.test(line) && "bg-status-critical/8")}>
              <span aria-hidden className="w-6 shrink-0 text-right text-muted-foreground select-none">
                {i + 1}
              </span>
              <span className="whitespace-pre">
                <span className="sr-only">Line {i + 1}: </span>
                {line || " "}
              </span>
            </li>
          ))}
        </ol>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">
          <a href={file.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            Open the live file
          </a>{" "}
          · Changes show up as detected changes on the Decisions page.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}
