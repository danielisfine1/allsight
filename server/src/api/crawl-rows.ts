// What the Crawlers and Pages endpoints share when they read
// rollup.crawl_page_day: the registry's crawlers in the UI's shape, the
// status classes the UI shows, the days a crawler source covers, the day
// pairs a change is computed over, and the platform filter.
//
// Status classes: the rollup keeps each request's class (2xx … 5xx) and
// whether it was refused (401, 402, 403 or 429, `blocked`), not the exact
// code. Refusals are all shown as "403" (refused), so "429" stays 0 until the
// rollup keeps exact codes; 1xx and requests whose status the collector
// couldn't see (@allsight/next runs before rendering) are left out of status
// counts, not guessed.

import { CRAWLERS } from "../crawlers/registry.ts";
import { metricDefinition } from "../reference.ts";
import type { Tx } from "../tenant.ts";
import type { Crawler, Filter, IsoDate, PlatformId, Qualifier, StatusClass } from "./contract.ts";
import { addDays, diffDays } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import type { CrawlerSource } from "./sources.ts";

/** A registry crawler as the UI describes it; null for one whose platform the UI can't name yet. */
export function uiCrawler(id: string): Crawler | null {
  const c = CRAWLERS.find((x) => x.id === id);
  if (!c || !isUiPlatform(c.platform)) return null;
  return {
    id: c.id,
    platform: c.platform as PlatformId,
    token: c.token,
    purpose: c.purpose,
    robots: c.robots,
    verificationMethod: c.verification.ipRanges.length ? "ip_ranges" : c.verification.reverseDns.length ? "reverse_dns" : "none",
    ...(c.uaTokens.length ? {} : { tokenOnly: true }),
    docUrl: c.docUrl,
  };
}

export const emptyStatus = (): Record<StatusClass, number> => ({ "2xx": 0, "3xx": 0, "403": 0, "429": 0, "4xx": 0, "5xx": 0 });

/** The UI's status class for a rollup row, or null when its status isn't known (see the header). */
export function statusClassOf(statusClass: string, blocked: boolean): StatusClass | null {
  if (blocked) return "403";
  if (statusClass === "2xx" || statusClass === "3xx" || statusClass === "4xx" || statusClass === "5xx") return statusClass;
  return null;
}

/** Days from..to the crawler source covers (coverage not a gap), today partial, with whether each is partial. */
export async function knownDays(tx: Tx, site: { clientId: string; siteId: string; today: IsoDate }, source: CrawlerSource, from: IsoDate, to: IsoDate) {
  const { rows } = await tx.query<{ day: string; state: "final" | "partial" }>(
    `select day::text as day, state from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source = $3 and day between $4 and $5 and state <> 'gap'`,
    [site.clientId, site.siteId, source, from, to],
  );
  const known = new Map<IsoDate, boolean>();
  for (const r of rows) if (r.day <= site.today) known.set(r.day, r.state === "partial" || r.day === site.today);
  return known;
}

/**
 * The days a change compares, as the query API's day-grain delta does: day i
 * of the range against day i of the compare period, when both are known and
 * complete. Empty when there are none (no change is shown).
 */
export function alignedDays(range: { from: IsoDate; to: IsoDate }, compare: { from: IsoDate; to: IsoDate }, now: Map<IsoDate, boolean>, then: Map<IsoDate, boolean>) {
  const pairs = { now: [] as IsoDate[], then: [] as IsoDate[] };
  const span = Math.min(diffDays(range.from, range.to), diffDays(compare.from, compare.to)) + 1;
  for (let i = 0; i < span; i++) {
    const a = addDays(range.from, i);
    const b = addDays(compare.from, i);
    if (now.get(a) === false && then.get(b) === false) {
      pairs.now.push(a);
      pairs.then.push(b);
    }
  }
  return pairs;
}

/** SQL for the platform filters on a column, pushing their values onto params. */
export function platformClause(filters: Filter[], params: unknown[], column = "r.platform_id"): string {
  return filters
    .filter((f) => f.dim === "platform")
    .map((f) => {
      params.push(f.values);
      return f.op === "in" ? `and ${column} = any($${params.length}::text[])` : `and not (${column} = any($${params.length}::text[]))`;
    })
    .join(" ");
}

/** The provenance of a crawler source's numbers (contract §2): its definition's class and qualifiers, plus what these rows add. */
export function crawlQualifiers(source: CrawlerSource, flags: { sampled: boolean; unverified: boolean }) {
  const definition = metricDefinition("crawler_requests", source);
  const qualifiers = new Set<Qualifier>(definition.qualifiers as Qualifier[]);
  if (flags.sampled) qualifiers.add("provider_sampled");
  if (flags.unverified) qualifiers.add("unverified_bots_included");
  return { provenance: definition.provenance, qualifiers: [...qualifiers] };
}
