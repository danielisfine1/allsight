// log_requests@1: the deriver from server-side log records (collector events
// and cPanel archive lines) to facts.log_requests. Both origins go through
// this one function, so the same request gives the same fact whichever way
// it arrived (archive.test.ts checks it):
//
//   crawler       the registry crawler its user agent names (crawlers/
//                 classify.ts), verified by IP ranges or reverse DNS
//                 (verification.ts, looked up before the transaction); the
//                 full IP only when verified, else /24 or /48
//   ai_referral   the AI platform its Referer or utm_source names
//                 (crawlers/referrers.ts); no IP at all
//   page          url_norm@1 through ensurePage, on the site's hosts; a host
//                 that isn't the site's is dropped and counted
//
// A record that names no known crawler or AI referrer is dropped and counted
// too: the collectors' filters are generous on purpose.

import type { VerificationResult } from "../crawlers/verify.ts";
import { matchCrawler } from "../crawlers/classify.ts";
import type { Crawler } from "../crawlers/registry.ts";
import { aiReferrer } from "../crawlers/referrers.ts";
import { ensurePage, type SiteRules } from "../pages.ts";
import type { Tx } from "../tenant.ts";
import { UrlNormError } from "../url-norm.ts";
import { truncateIp } from "./privacy.ts";
import { verdictFor } from "./verification.ts";

export const LOG_REQUESTS_VERSION = "log_requests@1";

export type LogRecord = {
  origin: "collector" | "archive";
  requestKey: string;
  ts: Date;
  kind: "crawler" | "ai_referral";
  method: string;
  scheme: "http" | "https";
  host: string;
  path: string;
  query: string | null;
  status: number | null;
  bytes: number | null;
  durationMs: number | null;
  cache: string | null;
  ip: string | null;
  ua: string;
  referer: string | null;
  signed: boolean;
  collector: string | null;
  keyId: string | null;
  pullId: string | null;
};

/** The crawler claims to verify before the transaction. */
export function claimsOf(records: LogRecord[]): Array<{ crawler: Crawler; ip: string }> {
  const claims: Array<{ crawler: Crawler; ip: string }> = [];
  for (const r of records) {
    if (r.kind !== "crawler" || !r.ip) continue;
    const crawler = matchCrawler(r.ua);
    if (crawler) claims.push({ crawler, ip: r.ip });
  }
  return claims;
}

export type Derived = { written: number; offSite: number; notAi: number; times: Date[] };

const urlOf = (r: LogRecord) => `${r.scheme}://${r.host}${r.path}${r.query ? `?${r.query}` : ""}`;

/** Derives and inserts the records' facts (an existing fact is left alone). */
export async function writeFacts(tx: Tx, site: SiteRules, records: LogRecord[], verdicts: Map<string, VerificationResult>): Promise<Derived> {
  const out: Derived = { written: 0, offSite: 0, notAi: 0, times: [] };
  type Row = { r: LogRecord; crawler: Crawler | null; platform: string | null; verdict: VerificationResult | null };
  const kept: Row[] = [];
  for (const r of records) {
    if (r.kind === "crawler") {
      const crawler = matchCrawler(r.ua);
      if (!crawler) out.notAi++;
      else kept.push({ r, crawler, platform: null, verdict: verdictFor(verdicts, crawler.id, r.ip) });
    } else {
      const referrer = aiReferrer(r.referer, r.query);
      if (!referrer) out.notAi++;
      else kept.push({ r, crawler: null, platform: referrer.platform, verdict: null });
    }
  }

  // One ensurePage per distinct URL, dated by its earliest request.
  const first = new Map<string, Date>();
  for (const { r } of kept) {
    const url = urlOf(r);
    const seen = first.get(url);
    if (!seen || r.ts < seen) first.set(url, r.ts);
  }
  const pages = new Map<string, string | null>();
  for (const [url, at] of first) {
    try {
      pages.set(url, (await ensurePage(tx, site, url, "logs", at)).page.id);
    } catch (err) {
      if (!(err instanceof UrlNormError)) throw err;
      pages.set(url, null);
    }
  }

  const columns: unknown[][] = Array.from({ length: 21 }, () => []);
  for (const { r, crawler, platform, verdict } of kept) {
    const pageId = pages.get(urlOf(r));
    if (!pageId) {
      out.offSite++;
      continue;
    }
    const ip = crawler && r.ip ? (verdict?.verification === "verified" ? r.ip : truncateIp(r.ip)) : null;
    const values = [
      r.origin, r.ts, r.requestKey, r.kind, pageId, crawler?.id ?? null, verdict?.verification ?? null, verdict?.method ?? null,
      r.signed, platform, r.method, r.status, r.bytes, r.durationMs, r.cache, ip, r.ua, r.collector, r.keyId, r.pullId,
      LOG_REQUESTS_VERSION,
    ];
    values.forEach((v, i) => columns[i]!.push(v));
    out.times.push(r.ts);
  }
  if (!columns[0]!.length) return out;
  const { rowCount } = await tx.query(
    `insert into facts.log_requests
       (client_id, site_id, origin, ts, request_key, kind, page_id, crawler_id, verification, verification_method, signed,
        referrer_platform, method, status, bytes, duration_ms, cache, ip, user_agent, collector, key_id, pull_id, deriver_version)
     select $1, $2, u.*
       from unnest($3::text[], $4::timestamptz[], $5::text[], $6::text[], $7::bigint[], $8::text[], $9::text[], $10::text[],
                   $11::boolean[], $12::text[], $13::text[], $14::int[], $15::bigint[], $16::int[], $17::text[], $18::inet[],
                   $19::text[], $20::text[], $21::uuid[], $22::bigint[], $23::text[]) as u
     on conflict do nothing`,
    [site.clientId, site.siteId, ...columns],
  );
  out.written = rowCount ?? 0;
  return out;
}

/** The local days (site timezone) a set of instants falls on. */
export async function daysOf(tx: Tx, times: Date[], timezone: string): Promise<string[]> {
  if (!times.length) return [];
  const { rows } = await tx.query<{ day: string }>(
    "select distinct (t at time zone $2)::date::text as day from unnest($1::timestamptz[]) t order by 1",
    [times, timezone],
  );
  return rows.map((r) => r.day);
}
