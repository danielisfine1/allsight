import Link from "next/link";
import type { PageSegment } from "@/lib/data/types";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";

// Segments as tabs with counts, each a question (05 §8.1, contract-for-backend §6A.1).

export const SEGMENTS: { id: PageSegment; label: string; question: string }[] = [
  { id: "all", label: "All", question: "Every page" },
  { id: "crawled_not_cited", label: "Crawled, never cited", question: "What do AI crawlers fetch that never gets cited?" },
  { id: "cited", label: "Cited", question: "Which pages do AI answers cite?" },
  { id: "blocked", label: "Blocked for an AI crawler", question: "Which pages turn at least one AI crawler away (refused, or closed by robots.txt)?" },
  { id: "errors", label: "Errors to AI crawlers", question: "Which pages answer AI crawlers with 4xx or 5xx?" },
  { id: "never_crawled", label: "Never crawled", question: "Which pages has no AI crawler fetched in the range?" },
  { id: "new", label: "New", question: "Which pages were first seen in the range?" },
];

export function SegmentTabs({ current, counts, hrefFor }: { current: PageSegment; counts: Record<PageSegment, number>; hrefFor: (s: PageSegment) => string }) {
  return (
    <nav aria-label="Segments" className="-mx-1 overflow-x-auto">
      <ul className="flex min-w-max gap-1 border-b px-1">
        {SEGMENTS.map((s) => {
          const active = s.id === current;
          return (
            <li key={s.id}>
              <Link
                href={hrefFor(s.id)}
                scroll={false}
                aria-current={active ? "page" : undefined}
                title={s.question}
                className={cn(
                  "-mb-px inline-flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm whitespace-nowrap",
                  active ? "border-accent-brand font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {s.label}
                <span className="text-xs text-muted-foreground tabular-nums">{formatCount(counts[s.id])}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
