// What the crawler tools share: the source a site's crawler numbers come
// from, and which days of it are known. Like the query API (api/query.ts),
// a site's crawler numbers come from its own server logs once they hold a
// day (measured), else from Cloudflare (reported): api/sources.ts
// crawlerSource(), so the tools' numbers agree with the Overview's. A day is
// known when that source's coverage for it isn't a gap, and then no rows is a
// true zero; the other days are gaps, with the same reasons as the charts.
// Requests from crawlers that failed verification (someone else using a
// crawler's name) are left out, as everywhere.

import type { GapReason, Qualifier } from "../api/contract.ts";
import { addDays } from "../api/dates.ts";
import type { CrawlerSource } from "../api/sources.ts";
import { metricDefinition } from "../reference.ts";
import type { Tx } from "../tenant.ts";
import { provenanceNote, toGap, type GapOut } from "./shapes.ts";

export type Coverage = { known: Map<string, "final" | "partial">; gaps: GapOut[] };

/** Which days from..to the site's crawler source covers, and the gaps in the rest. */
export async function crawlCoverage(tx: Tx, clientId: string, siteId: string, source: CrawlerSource, from: string, to: string, today: string): Promise<Coverage> {
  const { rows } = await tx.query<{ day: string; state: "final" | "partial" | "gap"; reason: GapReason | null }>(
    `select day::text as day, state, reason from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source = $3 and day between $4 and $5`,
    [clientId, siteId, source, from, to],
  );
  const { rows: history } = await tx.query<{ day: string | null }>(
    "select min(day)::text as day from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3 and state <> 'gap'",
    [clientId, siteId, source],
  );
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const historyFrom = history[0]?.day ?? null;
  const known = new Map<string, "final" | "partial">();
  const gaps: Array<{ from: string; to: string; reason: GapReason }> = [];
  for (let day = from; day <= to && day <= today; day = addDays(day, 1)) {
    const c = byDay.get(day);
    if (c && c.state !== "gap") {
      known.set(day, day === today ? "partial" : c.state);
      continue;
    }
    const reason: GapReason = c?.state === "gap" && c.reason ? c.reason : !historyFrom || day < historyFrom ? "before_history" : "source_delay";
    const last = gaps.at(-1);
    if (last && last.reason === reason && addDays(last.to, 1) === day) last.to = day;
    else gaps.push({ from: day, to: day, reason });
  }
  return { known, gaps: gaps.map(toGap) };
}

/** The class and qualifiers of a crawler source's numbers, plus provider_sampled (Cloudflare) and unverified_bots_included when they apply. */
export function crawlProvenance(source: CrawlerSource, flags: { sampled?: boolean; unverified?: boolean } = {}) {
  const definition = metricDefinition("crawler_requests", source);
  const qualifiers = [...new Set<Qualifier>([
    ...(definition.qualifiers as Qualifier[]),
    ...(flags.sampled ? (["provider_sampled"] as const) : []),
    ...(flags.unverified ? (["unverified_bots_included"] as const) : []),
  ])];
  return { provenance: definition.provenance, qualifiers, provenanceNote: provenanceNote(definition.provenance, source, qualifiers) };
}

/** Requests by status, from rollup rows' status class and refused flag (401, 402, 403, 429). */
export type Statuses = { ok_2xx: number; redirect_3xx: number; refused: number; client_error_4xx: number; server_error_5xx: number; other: number };

export const emptyStatuses = (): Statuses => ({ ok_2xx: 0, redirect_3xx: 0, refused: 0, client_error_4xx: 0, server_error_5xx: 0, other: 0 });

export function addStatus(into: Statuses, statusClass: string, blocked: boolean, requests: number) {
  if (blocked) into.refused += requests;
  else if (statusClass === "2xx") into.ok_2xx += requests;
  else if (statusClass === "3xx") into.redirect_3xx += requests;
  else if (statusClass === "4xx") into.client_error_4xx += requests;
  else if (statusClass === "5xx") into.server_error_5xx += requests;
  else into.other += requests;
}
