"use client";

import { Ban, CircleCheck, CircleDashed, CircleSlash2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Crawler, RobotsAccess } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

// Allowed / partly allowed / blocked by robots.txt, as icon + label, with the
// rule and line that decide it on click or focus (05 §4.2 robots_access);
// "Not checked" until AllSight has first read the site's robots.txt (daily).
// Cloudflare's side and the allow / block action sit next to it
// (components/actions/access-cell.tsx, W5-G).

const STATES = {
  allowed: { icon: CircleCheck, label: "Allowed", className: "text-status-good" },
  partial: { icon: CircleSlash2, label: "Partly blocked", className: "text-status-warning" },
  disallowed: { icon: Ban, label: "Blocked", className: "text-status-critical" },
  unknown: { icon: CircleDashed, label: "Not checked", className: "text-muted-foreground" },
} as const;

export function AccessBadge({ access, crawler, path, compact }: { access: RobotsAccess; crawler: Pick<Crawler, "token" | "robots" | "tokenOnly">; path?: string; compact?: boolean }) {
  const s = STATES[access.state];
  return (
    <Popover>
      <PopoverTrigger
        aria-label={access.state === "unknown" ? `${crawler.token}: robots.txt not checked yet. Why` : `${crawler.token}: ${s.label} by robots.txt${path ? ` on ${path}` : ""}. Why`}
        className="inline-flex min-h-6 items-center gap-1 rounded-sm text-sm hover:underline hover:underline-offset-4"
      >
        <s.icon aria-hidden className={cn("size-3.5 shrink-0", s.className)} strokeWidth={2} />
        <span className={compact ? "sr-only" : undefined}>{s.label}</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-2 text-sm">
        <p className="font-medium">
          {access.state === "unknown" ? `${crawler.token}: robots.txt not checked yet` : `${crawler.token}: ${s.label.toLowerCase()} ${path ? `on ${path}` : "by robots.txt"}`}
        </p>
        {access.state === "unknown" ? (
          <p className="text-muted-foreground">
            AllSight hasn&apos;t read this site&apos;s robots.txt yet (it does once a day), so it can&apos;t say whether {crawler.token} is allowed{path ? " here" : ""}. What the crawler actually got back is in the status codes.
          </p>
        ) : access.rule ? (
          <p className="text-muted-foreground">
            {access.state === "partial" ? "Disallowed paths: " : "Decided by "}
            <code className="rounded bg-muted px-1 font-mono text-xs text-foreground">{access.rule}</code>
            {access.line !== undefined && <> on line {access.line}</>}
            {access.since && <>, since {formatDate(access.since, { year: true })}</>}.
          </p>
        ) : (
          <p className="text-muted-foreground">No rule in robots.txt applies to it, so it may fetch every page.</p>
        )}
        {crawler.tokenOnly && <p className="text-muted-foreground">A robots.txt token only: it has no user agent of its own, so it never appears in logs. It controls use for AI training, not fetching.</p>}
        {crawler.robots === "may_ignore" && access.state !== "allowed" && access.state !== "unknown" && (
          <p className="text-muted-foreground">Its operator says it may ignore robots.txt when a person asks for a page, so blocked requests can still appear.</p>
        )}
        {access.state !== "unknown" && <p className="text-xs text-muted-foreground">Read from AllSight&apos;s daily fetch of robots.txt. AllSight never changes robots.txt; on a Cloudflare site it can block or allow a crawler at the edge.</p>}
      </PopoverContent>
    </Popover>
  );
}
