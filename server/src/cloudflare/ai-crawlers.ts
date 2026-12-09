// AI-crawler requests from Cloudflare GraphQL (03 §3.1 step 2): the 31 days of
// history a zone has when it connects, by day (or hour) × host × path × user
// agent × status, from httpRequestsAdaptiveGroups, the dataset behind AI Crawl
// Control (https://developers.cloudflare.com/ai-crawl-control/reference/graphql-api/,
// checked 2026-10-19).
//
//   - Filtered to real visitors (requestSource "eyeball") whose user agent
//     contains a registry token (an OR of userAgent_like filters).
//   - Windows: one per UTC day, clipped to what the plan lets us read
//     (settings: notOlderThan, maxDuration), so no query asks for too much.
//   - Paging: the API has no cursors. Rows are ordered by every dimension and
//     each next page filters past the last row (keyset paging), at the plan's
//     maxPageSize. A window that still has rows after maxPagesPerWindow is
//     marked incomplete rather than silently cut.
//   - Each row is Cloudflare's estimate (`reported`), with the sample interval
//     it was estimated at and a 95% interval where the API gives one;
//     `provider_sampled` when the interval says it was sampled. Crawler
//     identity is the user agent only: `unverified`.

import { CloudflareError, type CloudflareClient } from "./client.ts";
import { adaptiveLimits, type AdaptiveLimits } from "./token.ts";
import { classifyUserAgent, userAgentTokens } from "../crawlers/classify.ts";
import { REGISTRY_VERSION, type Purpose } from "../crawlers/registry.ts";

export const CLOUDFLARE_ROWS_VERSION = "cloudflare_rows@1";

export type Grain = "day" | "hour";

export type Confidence = { level: number; estimate: number; lower: number; upper: number; sampleSize: number };

/** One row of facts.cloudflare_rows: a user-agent string's requests to one path, in one bucket, with one status. */
export type CrawlerRequestRow = {
  source: "cloudflare";
  provenance: "reported";
  qualifiers: Array<"provider_sampled">;
  zoneId: string;
  /** UTC day. */
  date: string;
  /** Start of the UTC hour (ISO) when the grain is hour; null for day rows. */
  hour: string | null;
  host: string;
  path: string;
  userAgent: string;
  status: number;
  /** Cloudflare's estimated request count. */
  requests: number;
  /** avg(sampleInterval): 1 = every request counted, 10 = one in ten, … */
  sampleInterval: number | null;
  confidence: Confidence | null;
  crawlerId: string;
  platform: string;
  token: string;
  purpose: Purpose;
  verification: "unverified";
  registryVersion: string;
  deriverVersion: typeof CLOUDFLARE_ROWS_VERSION;
};

export type PullWindow = {
  from: string;
  to: string;
  /** The window covers less than its whole UTC day (the oldest reachable day, today). */
  partialDay: boolean;
  pages: number;
  groups: number;
  /** False when maxPagesPerWindow stopped the paging: Cloudflare had more rows. */
  complete: boolean;
};

export type CrawlerPull = {
  zoneId: string;
  grain: Grain;
  from: string;
  to: string;
  rows: CrawlerRequestRow[];
  windows: PullWindow[];
  /** Matched a token filter but not the classifier (e.g. "MyGPTBotClone"): counted, not kept as rows. */
  unclassified: Array<{ userAgent: string; requests: number }>;
  limits: AdaptiveLimits;
  queries: number;
  /** False when the API refused confidence() and the pull ran without intervals. */
  confidence: boolean;
};

export type PullOptions = {
  zoneId: string;
  /** Defaults to the oldest moment the plan allows (≈ 31 days back). */
  from?: Date;
  /** Defaults to now. */
  to?: Date;
  now?: Date;
  grain?: Grain;
  /** UA substrings to filter on; defaults to every registry UA token. */
  tokens?: string[];
  /** Skip the settings query when the limits are already known. */
  limits?: AdaptiveLimits;
  maxPagesPerWindow?: number;
  confidence?: boolean;
};

const DAY = 86_400_000;
// Stay clear of the oldest allowed instant: the query's start must still be inside it when it runs.
const LOOKBACK_MARGIN = 10 * 60_000;

/** [from, to) split at UTC midnights, each piece no longer than maxDuration. */
export function planWindows(from: Date, to: Date, maxDurationSeconds: number): Array<{ from: Date; to: Date; partialDay: boolean }> {
  const step = Math.min(DAY, Math.max(60_000, maxDurationSeconds * 1000));
  const windows: Array<{ from: Date; to: Date; partialDay: boolean }> = [];
  let start = from.getTime();
  while (start < to.getTime()) {
    const nextMidnight = Math.floor(start / DAY) * DAY + DAY;
    const end = Math.min(nextMidnight, start + step, to.getTime());
    windows.push({ from: new Date(start), to: new Date(end), partialDay: start % DAY !== 0 || end % DAY !== 0 });
    start = end;
  }
  return windows;
}

/** A JS value as a GraphQL literal (object keys unquoted), so the filter needs no input type name. */
export function gqlLiteral(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(gqlLiteral).join(", ")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .map(([key, v]) => `${key}: ${gqlLiteral(v)}`)
      .join(", ")}}`;
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  throw new Error(`No GraphQL literal for ${String(value)}.`);
}

type Dimensions = {
  date?: string;
  datetimeHour?: string;
  clientRequestHTTPHost: string;
  clientRequestPath: string;
  userAgent: string;
  edgeResponseStatus: number;
};

type Group = {
  count: number;
  avg?: { sampleInterval?: number | null } | null;
  confidence?: { count?: { estimate: number; lower: number; upper: number; sampleSize: number } | null } | null;
  dimensions: Dimensions;
};

type GroupsData = { viewer: { zones: Array<{ httpRequestsAdaptiveGroups: Group[] }> } };

const CONFIDENCE_LEVEL = 0.95;

/** The keys rows are ordered and paged by, in order. */
function keyFields(grain: Grain) {
  return [grain === "day" ? "date" : "datetimeHour", "clientRequestHTTPHost", "clientRequestPath", "userAgent", "edgeResponseStatus"] as const;
}

/** Rows strictly after `last` in the (bucket, host, path, UA, status) order. */
function after(grain: Grain, last: Dimensions): Record<string, unknown> {
  const fields = keyFields(grain);
  return {
    OR: fields.map((field, i) => {
      const clause: Record<string, unknown> = {};
      for (const equal of fields.slice(0, i)) clause[equal] = last[equal];
      clause[`${field}_gt`] = last[field];
      return clause;
    }),
  };
}

export function buildCrawlerQuery(options: {
  grain: Grain;
  from: Date;
  to: Date;
  tokens: string[];
  limit: number;
  after: Dimensions | null;
  confidence: boolean;
}): string {
  const fields = keyFields(options.grain);
  const filter = {
    AND: [
      { datetime_geq: options.from.toISOString().replace(".000Z", "Z"), datetime_lt: options.to.toISOString().replace(".000Z", "Z"), requestSource: "eyeball" },
      { OR: options.tokens.map((token) => ({ userAgent_like: `%${token}%` })) },
      ...(options.after ? [after(options.grain, options.after)] : []),
    ],
  };
  return `query AiCrawlerRequests($zoneTag: string) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      httpRequestsAdaptiveGroups(
        filter: ${gqlLiteral(filter)}
        limit: ${options.limit}
        orderBy: [${fields.map((f) => `${f}_ASC`).join(", ")}]
      ) {
        count
        avg { sampleInterval }${options.confidence ? `\n        confidence(level: ${CONFIDENCE_LEVEL}) { count { estimate lower upper sampleSize } }` : ""}
        dimensions { ${fields.join(" ")} }
      }
    }
  }
}`;
}

/** A group from the API → a row, or null when the classifier doesn't recognise the user agent. */
export function toRow(zoneId: string, grain: Grain, group: Group): CrawlerRequestRow | null {
  const d = group.dimensions;
  const classification = classifyUserAgent(d.userAgent);
  if (!classification) return null;
  const sampleInterval = typeof group.avg?.sampleInterval === "number" ? group.avg.sampleInterval : null;
  const c = group.confidence?.count;
  const hour = grain === "hour" && d.datetimeHour ? new Date(d.datetimeHour).toISOString() : null;
  return {
    source: "cloudflare",
    provenance: "reported",
    // Unknown sampling is treated as sampled.
    qualifiers: sampleInterval === 1 ? [] : ["provider_sampled"],
    zoneId,
    date: hour ? hour.slice(0, 10) : (d.date ?? ""),
    hour,
    host: d.clientRequestHTTPHost,
    path: d.clientRequestPath,
    userAgent: d.userAgent,
    status: d.edgeResponseStatus,
    requests: group.count,
    sampleInterval,
    confidence: c ? { level: CONFIDENCE_LEVEL, estimate: c.estimate, lower: c.lower, upper: c.upper, sampleSize: c.sampleSize } : null,
    crawlerId: classification.crawlerId,
    platform: classification.platform,
    token: classification.token,
    purpose: classification.purpose,
    verification: "unverified",
    registryVersion: REGISTRY_VERSION,
    deriverVersion: CLOUDFLARE_ROWS_VERSION,
  };
}

export async function pullAiCrawlerRequests(client: CloudflareClient, options: PullOptions): Promise<CrawlerPull> {
  const grain = options.grain ?? "day";
  const now = options.now ?? new Date();
  const limits = options.limits ?? (await adaptiveLimits(client, options.zoneId));
  if (!limits.enabled) throw new CloudflareError("plan_limit", null, `httpRequestsAdaptiveGroups is not enabled for zone ${options.zoneId}.`);

  const oldest = now.getTime() - limits.notOlderThanSeconds * 1000 + LOOKBACK_MARGIN;
  const from = new Date(Math.max(options.from?.getTime() ?? oldest, oldest));
  const to = new Date(Math.min(options.to?.getTime() ?? now.getTime(), now.getTime()));
  const tokens = options.tokens ?? userAgentTokens();
  const limit = limits.maxPageSize;
  const maxPages = options.maxPagesPerWindow ?? 20;
  let confidence = options.confidence ?? true;

  const rows: CrawlerRequestRow[] = [];
  const windows: PullWindow[] = [];
  const unclassified = new Map<string, number>();
  let queries = 0;

  for (const window of planWindows(from, to, limits.maxDurationSeconds)) {
    let last: Dimensions | null = null;
    let pages = 0;
    let groups = 0;
    let complete = false;
    while (pages < maxPages) {
      let data: GroupsData;
      try {
        queries += 1;
        data = await client.graphql<GroupsData>(buildCrawlerQuery({ grain, from: window.from, to: window.to, tokens, limit, after: last, confidence }), {
          zoneTag: options.zoneId,
        });
      } catch (err) {
        // Some plans may refuse confidence(): carry on without intervals.
        if (confidence && err instanceof CloudflareError && err.kind === "bad_request" && /confidence/i.test(err.message)) {
          confidence = false;
          continue;
        }
        throw err;
      }
      const page = data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? [];
      pages += 1;
      groups += page.length;
      for (const group of page) {
        const row = toRow(options.zoneId, grain, group);
        if (row) rows.push(row);
        else unclassified.set(group.dimensions.userAgent, (unclassified.get(group.dimensions.userAgent) ?? 0) + group.count);
      }
      if (page.length < limit) {
        complete = true;
        break;
      }
      const next = page[page.length - 1]!.dimensions;
      // A page that ends where the last one did would loop forever: stop, incomplete.
      if (last && JSON.stringify(next) === JSON.stringify(last)) break;
      last = next;
    }
    windows.push({ from: window.from.toISOString(), to: window.to.toISOString(), partialDay: window.partialDay, pages, groups, complete });
  }

  return {
    zoneId: options.zoneId,
    grain,
    from: from.toISOString(),
    to: to.toISOString(),
    rows,
    windows,
    unclassified: [...unclassified].map(([userAgent, requests]) => ({ userAgent, requests })),
    limits,
    queries,
    confidence,
  };
}

/** Per-crawler daily rows: path × crawler × status × day, summed over user-agent strings. */
export type CrawlerDayRow = {
  source: "cloudflare";
  provenance: "reported";
  qualifiers: Array<"provider_sampled">;
  zoneId: string;
  date: string;
  host: string;
  path: string;
  crawlerId: string;
  platform: string;
  purpose: Purpose;
  status: number;
  requests: number;
  /** The coarsest sample interval among the rows summed. */
  sampleInterval: number | null;
  /**
   * Summed estimates with the half-widths combined in quadrature (independent
   * estimates); null when any part had no interval.
   */
  confidence: Confidence | null;
  verification: "unverified";
  deriverVersion: typeof CLOUDFLARE_ROWS_VERSION;
};

export function crawlerDailyRows(rows: CrawlerRequestRow[]): CrawlerDayRow[] {
  const groups = new Map<string, CrawlerRequestRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.zoneId, row.date, row.host, row.path, row.crawlerId, row.status]);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].map((parts) => {
    const first = parts[0]!;
    const intervals = parts.map((p) => p.sampleInterval);
    const withConfidence = parts.every((p) => p.confidence) ? parts.map((p) => p.confidence!) : null;
    const estimate = parts.reduce((sum, p) => sum + p.requests, 0);
    return {
      source: "cloudflare",
      provenance: "reported",
      qualifiers: parts.some((p) => p.qualifiers.length) ? ["provider_sampled"] : [],
      zoneId: first.zoneId,
      date: first.date,
      host: first.host,
      path: first.path,
      crawlerId: first.crawlerId,
      platform: first.platform,
      purpose: first.purpose,
      status: first.status,
      requests: estimate,
      sampleInterval: intervals.includes(null) ? null : Math.max(...(intervals as number[])),
      confidence: withConfidence
        ? {
            level: CONFIDENCE_LEVEL,
            estimate: withConfidence.reduce((s, c) => s + c.estimate, 0),
            lower: estimate - Math.sqrt(withConfidence.reduce((s, c) => s + (c.estimate - c.lower) ** 2, 0)),
            upper: estimate + Math.sqrt(withConfidence.reduce((s, c) => s + (c.upper - c.estimate) ** 2, 0)),
            sampleSize: withConfidence.reduce((s, c) => s + c.sampleSize, 0),
          }
        : null,
      verification: "unverified",
      deriverVersion: CLOUDFLARE_ROWS_VERSION,
    };
  });
}
