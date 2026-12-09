import type { EdgeScope, PageProfile, SiteEdge } from "@/lib/data/types";
import { formatCount, formatDate } from "@/lib/format";
import { AccessCell } from "./access-cell";

// The Page profile's access strip when the site is on Cloudflare (W5-G):
// robots.txt and Cloudflare's rules for this path side by side, one row per
// crawler that is blocked here (by either) or fetched the page, each with
// the allow / block action for this page, its folder or the whole site;
// every other crawler as a compact chip.

/** Where an action from a page may apply: the page, its folder, the site. */
export function pageScopes(path: string): EdgeScope[] {
  const clean = path.split("?")[0]!;
  const folder = clean.endsWith("/") ? clean : clean.slice(0, clean.lastIndexOf("/") + 1);
  const scopes: EdgeScope[] = [];
  if (clean !== "/" && !clean.endsWith("/")) scopes.push({ kind: "page", path: clean });
  if (folder && folder !== "/") scopes.push({ kind: "folder", path: folder });
  scopes.push({ kind: "site" });
  return scopes;
}

export const edgeBlocked = (edge: SiteEdge | null, crawlerId: string) => {
  const state = edge?.crawlers.find((c) => c.crawlerId === crawlerId)?.access.state;
  return state === "blocked" || state === "partial";
};

export function PageAccess({ profile, edge, path, siteRef, siteBase }: { profile: PageProfile; edge: SiteEdge; path: string; siteRef: { org: string; host: string }; siteBase: string }) {
  const fetched = new Set(profile.lastFetch.map((f) => f.crawler.id));
  // Crawlers Cloudflare blocks here that the profile doesn't list (never fetched it, not named by robots.txt).
  const known = new Set(profile.access.map((a) => a.crawler.id));
  const extra = edge.crawlers
    .filter((c) => !known.has(c.crawlerId) && edgeBlocked(edge, c.crawlerId))
    .map((c) => ({ crawler: { id: c.crawlerId, token: c.token, robots: "unstated" as const }, robots: { state: "unknown" as const }, refused: null }));
  const live = [...profile.access.filter((a) => !a.crawler.tokenOnly), ...extra];
  const rows = live.filter((a) => a.robots.state === "disallowed" || edgeBlocked(edge, a.crawler.id) || fetched.has(a.crawler.id) || a.refused);
  const chips = live.filter((a) => !rows.includes(a));
  const scopes = pageScopes(path);
  return (
    <div className="flex flex-col gap-3">
      {rows.length > 0 && (
        <ul className="flex flex-col divide-y">
          {rows.map((a) => (
            <li key={a.crawler.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2 text-sm">
              <span className="w-40 pt-0.5 font-medium">{a.crawler.token}</span>
              <AccessCell robots={a.robots} crawler={a.crawler} edge={edge} siteRef={siteRef} siteBase={siteBase} path={path} scopes={scopes} />
              <span className="min-w-0 flex-1 pt-0.5 text-xs text-muted-foreground">
                {a.robots.state === "disallowed" && a.robots.line !== undefined && `robots.txt line ${a.robots.line}${a.robots.since ? `, since ${formatDate(a.robots.since, { year: true })}` : ""}`}
                {a.refused && `${a.robots.state === "disallowed" ? " · " : ""}${formatCount(a.refused.requests)} requests got ${a.refused.status} since ${formatDate(a.refused.since, { year: true })}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {chips.length > 0 && (
        <ul aria-label="Other AI crawlers" className="flex flex-wrap gap-x-4 gap-y-1.5">
          {chips.map((a) => (
            <li key={a.crawler.id} className="inline-flex items-center gap-1.5 text-sm">
              <span>{a.crawler.token}</span>
              <AccessCell robots={a.robots} crawler={a.crawler} edge={edge} siteRef={siteRef} siteBase={siteBase} path={path} compact />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
