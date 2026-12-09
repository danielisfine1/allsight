// The Crawlers section's table (04 C2): one row per crawler with its
// requests, pages, status codes, verification and robots.txt access. Each
// platform's daily requests (generate.ts) split across its crawlers, so the
// rows add up to the Overview's crawler numbers.

import { addDays, type IsoDate } from "@/lib/dates";
import { seeded } from "../stats";
import type { CrawlerRow, Delta, Filter, PlatformId, Point, RobotsFile, StatusClass, Verification } from "../types";
import { at, available, distribute, localInstant, type Ctx } from "./common";
import { CRAWLERS, CRAWLER_SPLIT } from "./crawler-catalog";
import { blockedDay, crawlerDay, filterEffect, sourceStatus } from "./generate";
import { accessForSite, parseRobots } from "./robots";

export function robotsGroups(ctx: Ctx) {
  return parseRobots(ctx.profile.robots.lines);
}

/** "Since" for a robots.txt line, as a date. */
export function robotsSince(ctx: Ctx): (line: number) => IsoDate | undefined {
  return (line) => {
    const days = ctx.profile.robots.since[line];
    return days === undefined ? undefined : addDays(ctx.today, -days);
  };
}

export function robotsFile(ctx: Ctx): RobotsFile | null {
  const fetch = sourceStatus(ctx, "site_fetch");
  if (fetch.status === "not_connected") return null;
  return { url: `https://${ctx.profile.site.primaryHost}/robots.txt`, fetchedAt: fetch.lastDataAt ?? at(ctx, 0, "06:00"), lines: ctx.profile.robots.lines };
}

function included(filters: Filter[]): (p: PlatformId) => boolean {
  const f = filters.find((x) => x.dim === "platform");
  if (!f) return () => true;
  return (p) => (f.op === "in" ? f.values.includes(p) : !f.values.includes(p));
}

/** One crawler's requests per day: its share of the platform's day, split so the parts add up. */
export function crawlerParts(ctx: Ctx, platform: PlatformId, date: IsoDate, kind: "requests" | "blocked" = "requests"): Map<string, number> {
  const split = CRAWLER_SPLIT[platform] ?? [];
  const total = kind === "requests" ? crawlerDay(ctx, platform, date) : blockedDay(ctx, platform, date);
  const parts = distribute(total, split.map((s) => s.share));
  return new Map(split.map((s, i) => [s.crawler, parts[i]]));
}

const STATUS_WEIGHTS: Record<Exclude<StatusClass, "403">, number> = { "2xx": 0.962, "3xx": 0.03, "429": 0.002, "4xx": 0.003, "5xx": 0.003 };

export function crawlerRows(ctx: Ctx, range: { from: IsoDate; to: IsoDate }, compare: { from: IsoDate; to: IsoDate } | null, filters: Filter[]): CrawlerRow[] {
  const p = ctx.profile;
  const logs = p.sources.logs;
  const keep = included(filters);
  const factor = filterEffect(ctx, "crawler_requests", filters).factor;
  const groups = robotsGroups(ctx);
  const since = robotsSince(ctx);
  const named = new Set(groups.flatMap((g) => g.agents));
  const rows: CrawlerRow[] = [];

  for (const crawler of CRAWLERS) {
    const seen = crawler.platform in p.crawlers && !crawler.tokenOnly;
    if (!keep(crawler.platform) || (!seen && !named.has(crawler.token.toLowerCase()))) continue;
    const points: Point[] = [];
    let total = 0;
    let blocked = 0;
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      const av = available(ctx, logs, d);
      if (!av.ok || !seen) continue;
      const v = Math.round((crawlerParts(ctx, crawler.platform, d).get(crawler.id) ?? 0) * factor);
      total += v;
      blocked += Math.round((crawlerParts(ctx, crawler.platform, d, "blocked").get(crawler.id) ?? 0) * factor);
      points.push({ t: d, v, ...(av.partial ? { partial: true } : {}) });
    }
    let delta: Delta | undefined;
    if (compare && seen) {
      let before = 0;
      for (let d = compare.from; d <= compare.to; d = addDays(d, 1)) {
        if (available(ctx, logs, d).ok) before += Math.round((crawlerParts(ctx, crawler.platform, d).get(crawler.id) ?? 0) * factor);
      }
      delta = { abs: total - before, pct: before ? (total - before) / before : null };
    }

    const rnd = seeded(`${p.seed}|crawler|${crawler.id}|${range.from}|${range.to}`);
    // Old /blog/ URLs that now 404 are mostly fetched by GPTBot (the Overview's attention item).
    const errorShare = p.site.id === "s_bakery" ? (crawler.id === "openai.gptbot" ? 0.07 : 0.012) : 0.004;
    blocked = Math.min(blocked, total);
    const rest = total - blocked;
    const [ok, redirect, limited, other, server] = distribute(rest, [
      STATUS_WEIGHTS["2xx"] - errorShare,
      STATUS_WEIGHTS["3xx"],
      STATUS_WEIGHTS["429"],
      STATUS_WEIGHTS["4xx"] + errorShare,
      STATUS_WEIGHTS["5xx"],
    ]);
    const failRate = crawler.verificationMethod === "none" ? 0 : crawler.id === "microsoft.bingbot" ? 0.03 : crawler.id === "google.googlebot" ? 0.02 : 0.012;
    const failed = Math.round(total * failRate);
    const verification: Record<Verification, number> =
      crawler.verificationMethod === "none" ? { verified: 0, unverified: total, failed: 0 } : { verified: total - failed, unverified: 0, failed };

    rows.push({
      crawler,
      source: "logs",
      provenance: "measured",
      qualifiers: [],
      requests: { total, delta, points },
      pages: Math.round(p.pages * (1 - Math.exp(-total / (p.pages * 5)))),
      status: { "2xx": ok, "3xx": redirect, "403": blocked, "429": limited, "4xx": other, "5xx": server },
      verification,
      lastSeenAt: seen ? lastSeen(ctx, crawler.platform, crawler.id, rnd) : null,
      access: accessForSite(groups, crawler.token, since),
    });
  }
  return rows.sort((a, b) => b.requests.total - a.requests.total || a.crawler.token.localeCompare(b.crawler.token));
}

/** The last request: minutes ago when it fetched today, late afternoon of the last day it did otherwise. */
function lastSeen(ctx: Ctx, platform: PlatformId, id: string, rnd: () => number): string | null {
  for (let back = 0; back <= 60; back++) {
    const d = addDays(ctx.today, -back);
    if (!available(ctx, ctx.profile.sources.logs, d).ok) continue;
    if ((crawlerParts(ctx, platform, d).get(id) ?? 0) === 0) continue;
    if (back === 0) return new Date(ctx.now.getTime() - (3 + Math.floor(rnd() * 50)) * 60_000).toISOString();
    return localInstant(ctx, d, 17 * 60 + Math.floor(rnd() * 300)).toISOString();
  }
  return null;
}
