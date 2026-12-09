// What the robots.txt fetch adds to the screens that were built before it
// (D21): the site_fetch source's state, the crawlers robots.txt disallows on
// a page, the platforms it blocks site-wide (the Overview), and robots.txt
// changes as detected changes (the Decisions page, the rail, the sidebar's
// badge). One place, so every screen says the same.
//
// Detected changes go out as "ac_<uuid>" (the decision page opens those as a
// review) with a title, the diff and the crawlers whose access moved, and a
// suggested decision. A logged change is the decision's from then on: it
// leaves the rail and the review list.

import { CRAWLERS } from "../crawlers/registry.ts";
import { uiCrawler } from "../api/crawl-rows.ts";
import { addDays } from "../api/dates.ts";
import { isUiPlatform } from "../api/platforms.ts";
import type { SiteInfo } from "../api/sources.ts";
import type { Annotation, DetectedChange, PlatformId, RobotsAccess, SiteCapabilities, SourceStatus } from "../api/contract.ts";
import type { Tx } from "../tenant.ts";
import type { ChangeDetails, RobotsView } from "../sitefetch/snapshots.ts";

/** The crawlers a Page profile always lists, fetched or not: the AI platforms clients ask about. */
export const HEADLINE = [
  "openai.gptbot", "openai.oai-searchbot", "openai.chatgpt-user", "anthropic.claudebot", "anthropic.claude-searchbot", "anthropic.claude-user",
  "perplexity.perplexitybot", "perplexity.perplexity-user", "google.googlebot", "google.google-extended", "microsoft.bingbot", "apple.applebot-extended",
];

const STALE_MS = 36 * 3_600_000;
const UI_CRAWLERS = CRAWLERS.filter((c) => uiCrawler(c.id));
const UI_TOKENS = UI_CRAWLERS.map((c) => c.token);

/** The site_fetch source: AllSight's own daily fetch, which needs nothing connected. */
export async function siteFetchStatus(tx: Tx, site: SiteInfo, now = new Date()): Promise<SourceStatus> {
  const { rows } = await tx.query<{ status: string | null; error: string | null; started_at: Date | null; last: Date | null; first: Date | null; failed: boolean | null }>(
    `select s.status, s.error, s.started_at,
            (select max(requested_at) from raw.site_fetches f where f.client_id = $1 and f.site_id = $2 and f.kind = 'robots_txt') as last,
            (select min(requested_at) from raw.site_fetches f where f.client_id = $1 and f.site_id = $2 and f.kind = 'robots_txt') as first,
            (select f.status is null or f.status >= 500 from raw.site_fetches f
              where f.client_id = $1 and f.site_id = $2 and f.kind = 'robots_txt' and f.host = $3 order by f.requested_at desc limit 1) as failed
       from (select 1) one
       left join ops.site_fetch_state s on s.client_id = $1 and s.site_id = $2`,
    [site.clientId, site.siteId, site.primaryHost],
  );
  const r = rows[0]!;
  const base: SourceStatus = { source: "site_fetch", status: "healthy", label: "robots.txt fetch", tz: site.timezone };
  if (!r.last) {
    if (r.status === "failed") return { ...base, status: "provider_error", note: r.error ?? "The first fetch failed: AllSight tries again tomorrow." };
    return { ...base, status: "awaiting_first_data", note: r.status === "running" || r.status === "queued" ? "Reading robots.txt now." : "AllSight reads robots.txt, llms.txt and sitemaps once a day; the first read is queued." };
  }
  const freshness = { lastDataAt: r.last.toISOString(), lastSyncAt: r.last.toISOString(), historyFrom: r.first!.toISOString().slice(0, 10), dataThrough: addDays(site.today, -1) };
  if (r.failed) return { ...base, status: "provider_error", ...freshness, note: "robots.txt didn't answer at the last fetch: the readiness report says what happened." };
  if (now.getTime() - r.last.getTime() > STALE_MS) return { ...base, status: "stale", ...freshness, note: `Last read ${Math.round((now.getTime() - r.last.getTime()) / 3_600_000)} hours ago.` };
  return { ...base, ...freshness };
}

/** The UI crawlers robots.txt disallows at a path. */
export function blockedAt(view: RobotsView, host: string, path: string): string[] {
  if (!view.hosts.size) return [];
  const no = view.disallowed(UI_TOKENS, host, path);
  return UI_CRAWLERS.filter((c) => no.has(c.token)).map((c) => c.id);
}

/** Platforms whose every crawler with a user agent robots.txt disallows on every page: the Overview's "Blocked". */
export function blockedPlatforms(view: RobotsView): SiteCapabilities["blocked"] {
  if (!view.hosts.size) return [];
  const out: SiteCapabilities["blocked"] = [];
  for (const platform of new Set(CRAWLERS.map((c) => c.platform))) {
    if (!isUiPlatform(platform)) continue;
    const fetching = CRAWLERS.filter((c) => c.platform === platform && c.uaTokens.length);
    const access = fetching.map((c) => view.site(c.token));
    if (!access.length || !access.every((a) => a.state === "disallowed")) continue;
    const first = access.reduce((a, b) => ((a.line ?? 1e9) <= (b.line ?? 1e9) ? a : b));
    const since = access.map((a) => a.since).filter((d): d is string => Boolean(d)).sort().at(-1)!;
    out.push({ platform: platform as PlatformId, rule: `robots.txt line ${first.line}`, since });
  }
  return out;
}

// ---- detected changes --------------------------------------------------------------

type ChangeRow = { change_id: string; host: string; detected_at: Date; details: ChangeDetails; status: DetectedChange["status"] };

const WORDS: Record<RobotsAccess["state"], string> = { allowed: "allowed", partial: "partly blocked", disallowed: "disallowed", unknown: "unknown" };

function titleOf(row: ChangeRow, primaryHost: string): string {
  const d = row.details;
  const where = row.host === primaryHost ? "robots.txt" : `robots.txt on ${row.host}`;
  const moved = d.access.filter((a) => uiCrawler(a.crawler));
  const what = moved.length
    ? `: ${moved.slice(0, 3).map((a) => `${a.token} ${WORDS[a.after]}`).join(", ")}${moved.length > 3 ? ` and ${moved.length - 3} more` : ""}`
    : "";
  if (d.before === "none" && d.after === "file") return `${where} added${what}`;
  if (d.before === "file" && d.after === "none") return `${where} removed: every crawler may fetch everything`;
  return `${where} changed${what || ` (${d.diff.length} line${d.diff.length === 1 ? "" : "s"})`}`;
}

function suggestedOf(row: ChangeRow): DetectedChange["suggested"] {
  const d = row.details;
  const moved = d.access.filter((a) => uiCrawler(a.crawler));
  const blocked = moved.filter((a) => a.after === "disallowed").map((a) => a.token);
  const allowed = moved.filter((a) => a.after !== "disallowed").map((a) => a.token);
  const names = (list: string[]) => (list.length > 2 ? `${list.slice(0, 2).join(", ")} and ${list.length - 2} more` : list.join(" and "));
  let title = "Edited robots.txt";
  if (d.before === "none") title = "Added robots.txt";
  else if (d.after === "none") title = "Removed robots.txt";
  else if (blocked.length && !allowed.length) title = `Disallowed ${names(blocked)} in robots.txt`;
  else if (allowed.length && !blocked.length) title = `Allowed ${names(allowed)} in robots.txt`;
  else if (moved.length) title = "Changed AI crawler rules in robots.txt";
  return { title: title.slice(0, 200), category: "crawler_access" };
}

export const changeId = (uuid: string) => `ac_${uuid}`;
/** The uuid of an "ac_…" id, or null for anything else. */
export function changeUuid(id: string): string | null {
  const m = /^ac_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(id);
  return m ? m[1]!.toLowerCase() : null;
}

function toDetected(row: ChangeRow, primaryHost: string): DetectedChange {
  const platforms = [...new Set(row.details.access.map((a) => a.platform))].filter(isUiPlatform) as PlatformId[];
  return {
    id: changeId(row.change_id),
    kind: "robots_txt",
    at: row.detected_at.toISOString(),
    title: titleOf(row, primaryHost),
    diff: row.details.diff.slice(0, 200),
    affects: { urls: [], prompts: [], platforms },
    suggested: suggestedOf(row),
    status: row.status,
  };
}

/** A site's detected changes, newest first: those to review, or one by id. */
export async function detectedChanges(tx: Tx, site: { clientId: string; siteId: string; primaryHost: string }, filter: { status?: DetectedChange["status"]; id?: string; from?: Date; to?: Date } = {}): Promise<DetectedChange[]> {
  const uuid = filter.id === undefined ? null : changeUuid(filter.id);
  if (filter.id !== undefined && !uuid) return [];
  const { rows } = await tx.query<ChangeRow>(
    `select change_id::text, host, detected_at, details, status from core.detected_changes
      where client_id = $1 and site_id = $2 and ($3::text is null or status = $3) and ($4::uuid is null or change_id = $4)
        and ($5::timestamptz is null or detected_at >= $5) and ($6::timestamptz is null or detected_at < $6)
      order by detected_at desc, change_id desc limit 100`,
    [site.clientId, site.siteId, filter.status ?? null, uuid, filter.from ?? null, filter.to ?? null],
  );
  return rows.map((r) => toDetected(r, site.primaryHost));
}

export async function toReviewCount(tx: Tx, site: { clientId: string; siteId: string }): Promise<number> {
  const { rows } = await tx.query<{ n: number }>("select count(*)::int as n from core.detected_changes where client_id = $1 and site_id = $2 and status = 'to_review'", [
    site.clientId,
    site.siteId,
  ]);
  return rows[0]!.n;
}

/** Detected changes on the rail (logged ones are their decision there). */
export async function changeAnnotations(tx: Tx, site: SiteInfo, start: Date, end: Date): Promise<Annotation[]> {
  const changes = await detectedChanges(tx, site, { from: start, to: end });
  return changes
    .filter((c) => c.status !== "logged")
    .map((c) => ({
      id: c.id,
      type: "auto_change" as const,
      at: c.at,
      title: c.title,
      category: c.suggested.category,
      ...(c.status === "to_review" ? { status: "to_review" as const } : {}),
      affects: c.affects,
      relevantMetrics: ["crawler_requests", "crawler_blocked"],
      source: "auto_detected" as const,
    }));
}

/** Marks a detected change as logged by a decision (the decision then carries it). */
export async function markLogged(tx: Tx, site: { clientId: string; siteId: string }, id: string, decisionId: string, userId: string): Promise<boolean> {
  const uuid = changeUuid(id);
  if (!uuid) return false;
  const { rowCount } = await tx.query(
    `update core.detected_changes set status = 'logged', decision_id = $4, reviewed_by = $5, reviewed_at = now()
      where client_id = $1 and site_id = $2 and change_id = $3 and status <> 'logged'`,
    [site.clientId, site.siteId, uuid, decisionId, userId],
  );
  return (rowCount ?? 0) > 0;
}

/** Dismisses a change, or puts a dismissed one back to review; null when there's no such change. */
export async function reviewChange(tx: Tx, site: { clientId: string; siteId: string; primaryHost: string }, id: string, status: "dismissed" | "to_review", userId: string): Promise<DetectedChange | null> {
  const uuid = changeUuid(id);
  if (!uuid) return null;
  await tx.query(
    `update core.detected_changes set status = $4, reviewed_by = $5, reviewed_at = now()
      where client_id = $1 and site_id = $2 and change_id = $3 and status <> 'logged'`,
    [site.clientId, site.siteId, uuid, status, userId],
  );
  return (await detectedChanges(tx, site, { id }))[0] ?? null;
}
