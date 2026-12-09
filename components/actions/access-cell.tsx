import { AccessBadge } from "@/components/crawlers/access-badge";
import type { Crawler, EdgeScope, RobotsAccess, SiteEdge } from "@/lib/data/types";
import { EdgeActionButton } from "./action-dialog";
import { EdgeBadge } from "./edge-badge";

// One access display (W5-G with W5-E's robots.txt verdict): what robots.txt
// says, what Cloudflare does at the edge when the site is connected, and the
// action next to that evidence: Block… / Allow… for owners and admins once
// allow / block is on, "Ask to…" for everyone else.

type Props = {
  robots: RobotsAccess;
  crawler: Pick<Crawler, "id" | "token" | "robots" | "tokenOnly">;
  edge: SiteEdge | null;
  siteRef: { org: string; host: string };
  siteBase: string;
  /** The page this is for (Page profile); none: the whole site. */
  path?: string;
  /** Where the action may apply, most specific first on a page. */
  scopes?: EdgeScope[];
  compact?: boolean;
};

export function AccessCell({ robots, crawler, edge, siteRef, siteBase, path, scopes, compact }: Props) {
  const e = edge?.crawlers.find((c) => c.crawlerId === crawler.id);
  const shown = edge && edge.status !== "not_connected" && e;
  const acting = shown && e.access.actionable && e.access.state !== "unknown" && !edge.inFlight;
  const mode = edge?.can === "apply" ? (edge.status === "ready" ? "apply" : null) : edge?.can === "request" ? "request" : null;
  // The action is the way out of the current state: blocked (even partly) → allow, else block.
  const effect = e?.access.state === "blocked" || e?.access.state === "partial" ? "allow" : "block";
  return (
    <div className={compact ? "inline-flex items-center gap-1.5" : "flex flex-col gap-1"}>
      <span className="inline-flex items-center gap-1.5">
        {!compact && <span className="w-16 text-xs text-muted-foreground">robots.txt</span>}
        <AccessBadge access={robots} crawler={crawler} path={path} compact={compact} />
      </span>
      {shown && (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          {!compact && <span className="w-16 text-xs text-muted-foreground">Cloudflare</span>}
          <EdgeBadge access={e.access} token={crawler.token} path={path} readAt={edge.readAt} host={siteRef.host} compact={compact} />
          {acting && mode && !compact && (
            <EdgeActionButton siteRef={siteRef} siteBase={siteBase} host={siteRef.host} crawler={{ id: crawler.id, token: crawler.token }} effect={effect} mode={mode} scopes={scopes} variant="ghost" />
          )}
        </span>
      )}
    </div>
  );
}
