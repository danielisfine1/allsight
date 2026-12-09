import Link from "next/link";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

// Answers' tabs (03 §4, 10 W4): Prompts, Citations, Competitors, keeping the
// control bar's query. Every Answers screen says where its numbers come from
// (08 rule 1).

const TABS = [
  { id: "prompts", label: "Prompts" },
  { id: "citations", label: "Citations" },
  { id: "competitors", label: "Competitors" },
] as const;

export function AnswersTabs({ siteBase, active, carried }: { siteBase: string; active: (typeof TABS)[number]["id"]; carried: string }) {
  return (
    <nav aria-label="Answers" className="flex flex-wrap items-end justify-between gap-2 border-b">
      <ul className="-mb-px flex gap-1">
        {TABS.map((t) => (
          <li key={t.id}>
            <Link
              href={`${siteBase}/answers/${t.id}${carried}`}
              aria-current={t.id === active ? "page" : undefined}
              className={cn(
                "inline-flex h-9 items-center border-b-2 px-3 text-sm text-muted-foreground hover:text-foreground",
                t.id === active ? "border-foreground font-medium text-foreground" : "border-transparent",
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** "Answers obtained through the providers' APIs": on every screen that shows runs (C11). */
export function ApiNotice({ providers }: { providers: string[] }) {
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      Answers obtained through the providers&apos; APIs ({providers.join(", ")}, with web search). The consumer apps can answer differently.
    </p>
  );
}
