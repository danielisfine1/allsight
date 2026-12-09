"use client";

import { CircleCheck, CircleDashed, CircleSlash2, ShieldBan } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { EdgeAccess, EdgeScope } from "@/lib/data/types";
import { formatAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

// What Cloudflare does with one AI crawler, next to what robots.txt says
// (one access display, uiux 04 C2 / C5): Allowed / Partly blocked / Blocked
// at the edge, and on click the rule that decides it, other rules that name
// it, and when AllSight last read the zone's rules (measured config state).

const STATES = {
  allowed: { icon: CircleCheck, label: "Allowed", className: "text-status-good" },
  partial: { icon: CircleSlash2, label: "Partly blocked", className: "text-status-warning" },
  blocked: { icon: ShieldBan, label: "Blocked", className: "text-status-critical" },
  unknown: { icon: CircleDashed, label: "Not read", className: "text-muted-foreground" },
} as const;

export const scopeText = (s: EdgeScope, host: string) => (s.kind === "site" ? host : s.path);

export function EdgeBadge({ access, token, path, readAt, host, compact }: { access: EdgeAccess; token: string; path?: string; readAt: string | null; host: string; compact?: boolean }) {
  const s = STATES[access.state];
  const where = path ? ` on ${path}` : "";
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${token}: ${access.state === "unknown" ? "Cloudflare's rules not read yet" : `${s.label} by Cloudflare${where}`}. Why`}
        className="inline-flex min-h-6 items-center gap-1 rounded-sm text-sm hover:underline hover:underline-offset-4"
      >
        <s.icon aria-hidden className={cn("size-3.5 shrink-0", s.className)} strokeWidth={2} />
        <span className={compact ? "sr-only" : undefined}>{s.label}</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-2 text-sm">
        <p className="font-medium">
          {access.state === "unknown" ? `${token}: Cloudflare's rules not read yet` : `${token}: ${s.label.toLowerCase()} by Cloudflare${where}`}
        </p>
        {access.state === "unknown" ? (
          <p className="text-muted-foreground">AllSight hasn&apos;t read this zone&apos;s WAF rules yet, or the token can&apos;t read them (it needs Zone WAF Read). Status codes show what the crawler actually got.</p>
        ) : access.by.kind === "none" ? (
          <p className="text-muted-foreground">No WAF custom rule in the zone names {token} or its bot category, so Cloudflare lets it through to robots.txt and your server.</p>
        ) : (
          <p className="text-muted-foreground">
            Decided by{" "}
            {access.by.kind === "allsight" ? (
              <>AllSight&apos;s own rule (managed from AllSight)</>
            ) : access.by.kind === "ai_crawl_control" ? (
              <>Cloudflare&apos;s AI Crawl Control rule</>
            ) : access.by.kind === "bot_settings" ? (
              <>Cloudflare&apos;s &ldquo;Block AI bots&rdquo; setting</>
            ) : (
              <>the WAF rule &ldquo;{access.by.name}&rdquo;</>
            )}
            {access.by.ruleId && <span className="font-mono text-xs"> · {access.by.ruleId.slice(0, 8)}…</span>}.
          </p>
        )}
        {access.exceptions.length > 0 && (
          <p className="text-muted-foreground">
            AllSight&apos;s rules treat these differently:{" "}
            {access.exceptions.map((e) => `${e.effect === "block" ? "blocked" : "allowed"} on ${scopeText(e.scope, host)}`).join(", ")}.
          </p>
        )}
        {access.others.length > 0 && access.by.kind === "allsight" && (
          <p className="text-muted-foreground">Also named by: {access.others.map((o) => `“${o.description}” (${o.action})`).join(", ")}.</p>
        )}
        {readAt && (
          <p className="text-xs text-muted-foreground" suppressHydrationWarning>
            From the zone&apos;s WAF rules as AllSight read them {formatAgo(readAt)}. A rule naming a crawler is read as blocking it; Cloudflare&apos;s own bot scores aren&apos;t visible here.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
