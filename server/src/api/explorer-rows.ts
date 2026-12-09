// The rows behind an Explorer point (W5-F; uiux 05 §3 "Show rows", 10 W3
// the rows drawer; contract-for-ui §9): POST /internal/explorer/rows, the
// server half of lib/data getExplorerRows. One bucket of one series, read
// from the facts the rollups were built from, newest first, keyset-paged on
// (time, id), the total exact up to 100,000.
//
//   crawler_hit  logs: facts.log_requests, from the origin the rollup read
//                for each day (the cPanel archive for the days it covers
//                whole, else the collector: C13); Cloudflare: its hourly rows
//                (the same de-duplication across reconnections). Requests
//                that failed verification only when the metric or a filter
//                asks for them. Never an IP address.
//   run          core.runs completed in the bucket, with whether each answer
//                named the brand and cited the site
//   citation     cited URLs (facts.citations, kind cited) of those runs
//   mention      runs naming the brand or a competitor, with its position
//   referral     people who arrived from an AI assistant (facts.log_requests,
//                kind ai_referral; the person's IP and query are never kept)
//   check, page_score   a state's bucket is its last checked day: that day's
//                readiness checks or page scores
//
// The series' key and the query's filters apply as they do to the series,
// mapped onto the facts; a filter the rows can't apply is ignored and named
// in unsupportedFilters. "All others" is { key: {}, exclude: the charted keys }.

import { invalid, uuid, type Body } from "../http.ts";
import { dayBounds } from "../rollups/crawl.ts";
import { archiveCovers } from "../rollups/logs.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import type {
  CheckStatus,
  CitationOwner,
  CrawlerHitRow,
  ExplorerCheckRow,
  ExplorerCitationRow,
  ExplorerDimension,
  ExplorerFilter,
  ExplorerMentionRow,
  ExplorerMetricId,
  ExplorerRowKind,
  ExplorerRows,
  ExplorerRowsQuery,
  ExplorerRunRow,
  ExplorerScoreRow,
  ExplorerSeriesKey,
  Filter,
  IsoDate,
  PlatformId,
  ReadinessArea,
  ReferralRow,
  Run,
  Verification,
} from "./contract.ts";
import { addDays, diffDays, isIsoDate } from "./dates.ts";
import { CHECK_AREAS, CHECK_TITLES, FAMILIES, METRIC_IDS, metricSpec, provenanceOf, sourceOf, type MetricSpec } from "./explorer-metrics.ts";
import { folderClause } from "./query.ts";
import { isUiPlatform } from "./platforms.ts";
import { crawlerSource, siteInfo, type SiteInfo } from "./sources.ts";

const CAP = 100_000;
const MAX_DAYS = 400;

const STATUS_CLASS = (col: string) =>
  `case when ${col} in (401, 402, 403, 429) then 'refused' when ${col} between 100 and 199 then '1xx' when ${col} between 200 and 299 then '2xx'
        when ${col} between 300 and 399 then '3xx' when ${col} between 400 and 499 then '4xx' when ${col} between 500 and 599 then '5xx' else 'unidentified' end`;
const FOLDER = FAMILIES.crawl.dims.folder!;
const PAGE_JOIN = (alias: string, col = "page_id") => `join core.pages p on p.client_id = ${alias}.client_id and p.site_id = ${alias}.site_id and p.page_id = ${alias}.${col}`;
const DOMAIN = `coalesce(regexp_replace(lower(c.host), '^www\\.', ''), c.url)`;
const RUN_DIMS_SQL: Partial<Record<ExplorerDimension, string>> = { platform: "e.platform_id", engine: "r.engine_id", prompt: "r.prompt_id::text", market: "r.market_country" };

/** Per row kind: SQL for each dimension it can apply. */
const DIMS: Record<ExplorerRowKind, Partial<Record<ExplorerDimension, string>>> = {
  crawler_hit: {
    platform: "c.platform_id",
    crawler: "f.crawler_id",
    crawler_purpose: "c.purpose",
    verification: "f.verification",
    status_class: STATUS_CLASS("f.status"),
    page: "f.page_id::text",
    folder: FOLDER,
  },
  run: RUN_DIMS_SQL,
  citation: { ...RUN_DIMS_SQL, market: undefined, citation_owner: "c.owner", cited_domain: DOMAIN, page: "c.page_id::text", folder: FOLDER },
  mention: { platform: "e.platform_id", engine: "r.engine_id", prompt: "r.prompt_id::text", entity: "x.entity_key" },
  referral: { platform: "f.referrer_platform", page: "f.page_id::text", folder: FOLDER },
  check: { check: "k.check_id", check_area: FAMILIES.readiness.dims.check_area!, check_status: "k.status" },
  page_score: { page: "s.page_id::text" },
};

const CLOUDFLARE_DIMS: Partial<Record<ExplorerDimension, string>> = { ...DIMS.crawler_hit, verification: "'unverified'::text" };

type Cursor = string[];

const encode = (parts: string[]) => Buffer.from(JSON.stringify(parts)).toString("base64url");
function decode(cursor: unknown, size: number): Cursor | null {
  if (cursor === undefined || cursor === null) return null;
  try {
    const parts = JSON.parse(Buffer.from(String(cursor), "base64url").toString());
    if (Array.isArray(parts) && parts.length === size && parts.every((p) => typeof p === "string")) return parts;
  } catch {
    // fall through
  }
  throw invalid("cursor is the previous page's next.");
}

function parse(body: Body): ExplorerRowsQuery & { userId: string } {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  if (typeof body.metric !== "string" || !METRIC_IDS.includes(body.metric as ExplorerMetricId)) throw invalid("metric is an Explorer metric id.");
  const isKey = (k: unknown): k is ExplorerSeriesKey =>
    !!k && typeof k === "object" && !Array.isArray(k) && Object.entries(k).every(([d, v]) => typeof v === "string" && Object.values(DIMS).some((x) => d in x));
  const key = body.key ?? {};
  if (!isKey(key)) throw invalid("key maps dimensions to values.");
  const exclude = body.exclude ?? [];
  if (!Array.isArray(exclude) || exclude.length > 50 || !exclude.every(isKey)) throw invalid("exclude is a list of keys.");
  if (!isIsoDate(body.from) || !isIsoDate(body.to) || body.from > body.to) throw invalid("from and to must be dates, from first.");
  if (diffDays(body.from, body.to) >= MAX_DAYS) throw invalid(`A bucket is at most ${MAX_DAYS} days.`);
  const filters = (body.filters ?? []) as ExplorerFilter[];
  if (!Array.isArray(filters) || filters.length > 16 || filters.some((f) => !f || (f.op !== "in" && f.op !== "not_in") || !Array.isArray(f.values) || f.values.some((v) => typeof v !== "string"))) {
    throw invalid("filters must be a list of { dim, op, values }.");
  }
  if (body.crawlerSource !== undefined && body.crawlerSource !== "logs" && body.crawlerSource !== "cloudflare") throw invalid("crawlerSource is logs or cloudflare.");
  const limit = body.limit ?? 50;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid("limit is 1–100.");
  return {
    userId,
    siteId,
    metric: body.metric as ExplorerMetricId,
    key,
    exclude,
    filters,
    from: body.from,
    to: body.to,
    ...(body.crawlerSource ? { crawlerSource: body.crawlerSource as "logs" | "cloudflare" } : {}),
    cursor: (body.cursor as string | null | undefined) ?? null,
    limit,
  };
}

/** The key, the exclusions and the filters as SQL over a kind's dimensions; the filters it can't apply. */
function conditions(dims: Partial<Record<ExplorerDimension, string>>, q: ExplorerRowsQuery, params: unknown[]) {
  const where: string[] = [];
  const unsupported = new Set<string>();
  for (const [dim, value] of Object.entries(q.key) as [ExplorerDimension, string][]) {
    const expr = dims[dim];
    if (!expr) throw invalid(`These rows can't be narrowed by ${dim}.`);
    params.push(value);
    where.push(`and (${expr})::text = $${params.length}`);
  }
  for (const key of q.exclude ?? []) {
    const parts = (Object.entries(key) as [ExplorerDimension, string][]).filter(([d]) => dims[d]);
    if (!parts.length) continue;
    where.push(`and not (${parts.map(([d, v]) => (params.push(v), `(${dims[d]})::text = $${params.length}`)).join(" and ")})`);
  }
  for (const f of q.filters) {
    if (f.dim === "folder" && dims.folder) {
      where.push(folderClause([f as Filter], params));
      continue;
    }
    const expr = dims[f.dim as ExplorerDimension];
    if (!expr) {
      unsupported.add(f.dim);
      continue;
    }
    params.push(f.values);
    where.push(f.op === "in" ? `and (${expr})::text = any($${params.length}::text[])` : `and not ((${expr})::text = any($${params.length}::text[]))`);
  }
  return { sql: where.join(" "), unsupported: [...unsupported] };
}

async function bucketBounds(tx: Tx, site: SiteInfo, from: IsoDate, to: IsoDate) {
  const start = (await dayBounds(tx, from, site.timezone)).start;
  const end = (await dayBounds(tx, to, site.timezone)).end;
  return { start, end };
}

/** The bucket's days as runs of one origin each: the cPanel archive where it covers a day whole, else the collector. */
async function origins(tx: Tx, site: SiteInfo, from: IsoDate, to: IsoDate, params: unknown[]): Promise<string> {
  const spans: Array<{ origin: string; start: Date; end: Date }> = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const bounds = await dayBounds(tx, day, site.timezone);
    const origin = (await archiveCovers(tx, site, bounds)) ? "archive" : "collector";
    const last = spans.at(-1);
    if (last && last.origin === origin && last.end.getTime() === bounds.start.getTime()) last.end = bounds.end;
    else spans.push({ origin, ...bounds });
  }
  return `and (${spans
    .map((s) => {
      params.push(s.origin, s.start, s.end);
      const n = params.length;
      return `(f.origin = $${n - 2} and f.ts >= $${n - 1} and f.ts < $${n})`;
    })
    .join(" or ")})`;
}

/** count(*) up to the cap, and one page after the cursor. */
async function paged<R>(tx: Tx, base: { from: string; where: string; params: unknown[] }, select: string, order: string[], cursor: Cursor | null, limit: number) {
  const { rows: count } = await tx.query<{ n: number }>(`select count(*)::int as n from (select 1 from ${base.from} where ${base.where} limit ${CAP + 1}) x`, base.params);
  const params = [...base.params];
  let after = "";
  if (cursor) {
    const placeholders = cursor.map((c) => (params.push(c), `$${params.length}`));
    after = `and (${order.map((o) => `(${o})::text`).join(", ")}) < (${placeholders.join(", ")})`;
  }
  // Text order matches the keyset only for fixed-width keys: timestamps are cast to ISO text, ids are fixed width.
  const { rows } = await tx.query<R & { cursor: string[] }>(
    `select ${select}, array[${order.map((o) => `(${o})::text`).join(", ")}] as cursor from ${base.from} where ${base.where} ${after}
      order by ${order.map((o) => `(${o})::text desc`).join(", ")} limit ${limit + 1}`,
    params,
  );
  const n = count[0]!.n;
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return { rows: page, total: Math.min(n, CAP), capped: n > CAP, next: more ? encode(page.at(-1)!.cursor) : null };
}

/** Timestamps as fixed-width UTC text, so text order is time order. */
const TS = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`;

async function crawlerHits(tx: Tx, site: SiteInfo, spec: MetricSpec, q: ExplorerRowsQuery, crawl: "logs" | "cloudflare", cursor: Cursor | null, limit: number) {
  const params: unknown[] = [site.clientId, site.siteId];
  const failed = spec.includesFailed || q.filters.some((f) => f.dim === "verification" && f.op === "in" && f.values.includes("failed"));
  if (crawl === "logs") {
    const { sql, unsupported } = conditions(DIMS.crawler_hit, q, params);
    const where = `f.client_id = $1 and f.site_id = $2 and f.kind = 'crawler' ${await origins(tx, site, q.from, q.to, params)} ${sql}
                   ${failed ? "" : "and f.verification <> 'failed'"} ${spec.id === "crawler_blocked" ? "and f.status in (401, 402, 403, 429)" : ""}`;
    const result = await paged<{ ts: Date; request_key: string; origin: "collector" | "archive"; crawler_id: string; token: string; platform_id: string; verification: Verification; method: string; path: string; page_id: string; status: number | null; bytes: string | null; user_agent: string }>(
      tx,
      { from: `facts.log_requests f join ref.crawlers c on c.crawler_id = f.crawler_id ${PAGE_JOIN("f")}`, where, params },
      "f.ts, f.request_key, f.origin, f.crawler_id, c.token, c.platform_id, f.verification, f.method, p.path, f.page_id::text, f.status, f.bytes::text, f.user_agent",
      [TS("f.ts"), "f.origin", "f.request_key"],
      cursor,
      limit,
    );
    const rows: CrawlerHitRow[] = result.rows.map((r) => ({
      id: `${r.origin}:${r.ts.toISOString()}:${r.request_key}`,
      at: r.ts.toISOString(),
      crawlerId: r.crawler_id,
      token: r.token,
      platform: isUiPlatform(r.platform_id) ? (r.platform_id as PlatformId) : null,
      verification: r.verification,
      method: r.method,
      path: r.path,
      pageId: r.page_id,
      status: r.status,
      bytes: r.bytes === null ? null : Number(r.bytes),
      requests: 1,
      userAgent: r.user_agent,
      origin: r.origin,
    }));
    return { kind: "crawler_hit" as const, ...result, rows, unsupported };
  }
  // Cloudflare: one row per hour × path × user agent × status, the latest connection's for each zone (as the rollup reads them).
  const bounds = await bucketBounds(tx, site, q.from, q.to);
  params.push(bounds.start, bounds.end);
  const { sql, unsupported } = conditions(CLOUDFLARE_DIMS, q, params);
  const from = `(select distinct on (k.external_id, x.hour, x.row_key) x.*
                   from facts.cloudflare_rows x
                   join core.connections k on k.client_id = x.client_id and k.connection_id = x.connection_id
                  where x.client_id = $1 and x.site_id = $2 and x.hour >= $3 and x.hour < $4
                  order by k.external_id, x.hour, x.row_key, k.created_at desc) f
                join ref.crawlers c on c.crawler_id = f.crawler_id ${PAGE_JOIN("f")}`;
  const where = `true ${sql} ${spec.id === "crawler_blocked" ? "and f.status in (401, 402, 403, 429)" : ""}`;
  const result = await paged<{ hour: Date; row_key: string; crawler_id: string; token: string; platform_id: string; path: string; page_id: string; status: number; requests: string; user_agent: string }>(
    tx,
    { from, where, params },
    "f.hour, encode(f.row_key, 'hex') as row_key, f.crawler_id, c.token, c.platform_id, p.path, f.page_id::text, f.status, f.requests::text, f.user_agent",
    [TS("f.hour"), "encode(f.row_key, 'hex')"],
    cursor,
    limit,
  );
  const rows: CrawlerHitRow[] = result.rows.map((r) => ({
    id: `cloudflare:${r.hour.toISOString()}:${r.row_key}`,
    at: r.hour.toISOString(),
    crawlerId: r.crawler_id,
    token: r.token,
    platform: isUiPlatform(r.platform_id) ? (r.platform_id as PlatformId) : null,
    verification: "unverified",
    method: null,
    path: r.path,
    pageId: r.page_id,
    status: r.status,
    bytes: null,
    requests: Number(r.requests),
    userAgent: r.user_agent,
    origin: "cloudflare",
  }));
  return { kind: "crawler_hit" as const, ...result, rows, unsupported };
}

/** The prompt's wording when the run ran. */
const RUN_FROM = `core.runs r join ref.engines e on e.engine_id = r.engine_id
                  join core.prompt_versions v on v.client_id = r.client_id and v.prompt_version_id = r.prompt_version_id`;

async function runs(tx: Tx, site: SiteInfo, spec: MetricSpec, q: ExplorerRowsQuery, cursor: Cursor | null, limit: number) {
  const bounds = await bucketBounds(tx, site, q.from, q.to);
  const params: unknown[] = [site.clientId, site.siteId, bounds.start, bounds.end];
  const { sql, unsupported } = conditions(DIMS.run, q, params);
  // A run counts once its answer is analysed (rollup.answer_day); failed runs only behind runs_failed.
  const which =
    spec.id === "runs_failed"
      ? "and r.status = 'failed'"
      : `and r.status in ('succeeded', 'incomplete') and exists (select 1 from facts.responses f where f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for)
         ${spec.id === "visibility_score" ? "and not exists (select 1 from core.prompts p where p.client_id = r.client_id and p.prompt_id = r.prompt_id and p.branded)" : ""}`;
  const result = await paged<{ run_id: string; at: Date; engine_id: string; prompt_id: string; text: string; market: string; status: string; error_code: string | null; mentioned: boolean; cited: boolean }>(
    tx,
    { from: RUN_FROM, where: `r.client_id = $1 and r.site_id = $2 and r.completed_at >= $3 and r.completed_at < $4 ${which} ${sql}`, params },
    `r.run_id::text, r.completed_at as at, r.engine_id, r.prompt_id::text, v.text, r.market_country as market, r.status, r.error_code,
     exists (select 1 from facts.mentions m where m.client_id = r.client_id and m.run_id = r.run_id and m.scheduled_for = r.scheduled_for
                                            and m.entity_kind = 'brand' and m.status = 'mentioned') as mentioned,
     exists (select 1 from facts.citations c where c.client_id = r.client_id and c.run_id = r.run_id and c.scheduled_for = r.scheduled_for
                                             and c.kind = 'cited' and c.owner = 'own') as cited`,
    [TS("r.completed_at"), "r.run_id"],
    cursor,
    limit,
  );
  const rows: ExplorerRunRow[] = result.rows.map((r) => ({
    runId: r.run_id,
    at: r.at.toISOString(),
    engineId: r.engine_id,
    promptId: r.prompt_id,
    promptText: r.text,
    market: r.market,
    status: (r.status === "failed" ? "failed" : "succeeded") as Run["status"],
    error: r.error_code,
    mentioned: r.status !== "failed" && r.mentioned,
    cited: r.status !== "failed" && r.cited,
  }));
  return { kind: "run" as const, ...result, rows, unsupported };
}

async function citations(tx: Tx, site: SiteInfo, spec: MetricSpec, q: ExplorerRowsQuery, cursor: Cursor | null, limit: number) {
  const bounds = await bucketBounds(tx, site, q.from, q.to);
  const params: unknown[] = [site.clientId, site.siteId, bounds.start, bounds.end];
  const { sql, unsupported } = conditions(DIMS.citation, q, params);
  const from = `facts.citations c join ${RUN_FROM} on r.client_id = c.client_id and r.run_id = c.run_id and r.scheduled_for = c.scheduled_for
                left join core.pages p on p.client_id = c.client_id and p.site_id = c.site_id and p.page_id = c.page_id
                left join core.analysis_profiles a on a.client_id = c.client_id and a.analysis_profile_id = c.analysis_profile_id`;
  const where = `c.client_id = $1 and c.site_id = $2 and r.completed_at >= $3 and r.completed_at < $4 and r.status in ('succeeded', 'incomplete')
                 and c.kind = 'cited' ${spec.id === "citations" ? "and c.owner = 'own'" : ""} ${sql}`;
  const result = await paged<{ run_id: string; rank: number; at: Date; engine_id: string; text: string; url: string; domain: string; owner: CitationOwner; competitor: string | null; page_id: string | null }>(
    tx,
    { from, where, params },
    `c.run_id::text, c.rank, r.completed_at as at, r.engine_id, v.text, c.url, ${DOMAIN} as domain, c.owner,
     case when c.owner = 'competitor' then coalesce((select ent ->> 'name' from jsonb_array_elements(coalesce(a.snapshot -> 'competitors', '[]')) ent
                                                       where ent ->> 'id' = c.competitor_id limit 1), c.competitor_id) end as competitor,
     c.page_id::text`,
    [TS("r.completed_at"), "c.run_id", "lpad(c.rank::text, 6, '0')"],
    cursor,
    limit,
  );
  const rows: ExplorerCitationRow[] = result.rows.map((r) => ({
    id: `${r.run_id}:${r.rank}`,
    runId: r.run_id,
    at: r.at.toISOString(),
    engineId: r.engine_id,
    promptText: r.text,
    url: r.url,
    domain: r.domain,
    owner: r.owner,
    competitor: r.competitor,
    rank: r.rank,
    pageId: r.page_id,
  }));
  return { kind: "citation" as const, ...result, rows, unsupported };
}

async function mentions(tx: Tx, site: SiteInfo, spec: MetricSpec, q: ExplorerRowsQuery, cursor: Cursor | null, limit: number) {
  const bounds = await bucketBounds(tx, site, q.from, q.to);
  const params: unknown[] = [site.clientId, site.siteId, bounds.start, bounds.end];
  const { sql, unsupported } = conditions(DIMS.mention, q, params);
  // One row per run and entity, as rollup.mention_day counts them: the brand's names are one entity.
  const from = `(select m.client_id, m.run_id, m.scheduled_for, m.entity_kind,
                        case when m.entity_kind = 'brand' then 'brand' else lower(coalesce(n.name, m.entity_id)) end as entity_key,
                        min(coalesce(n.name, m.entity_id)) as entity_name, min(m.text_rank) as position
                   from facts.mentions m
                   join core.analysis_profiles a on a.client_id = m.client_id and a.analysis_profile_id = m.analysis_profile_id
                   left join lateral (select ent ->> 'name' as name
                                        from jsonb_array_elements(coalesce(a.snapshot -> (case when m.entity_kind = 'brand' then 'brands' else 'competitors' end), '[]')) ent
                                       where ent ->> 'id' = m.entity_id limit 1) n on true
                  where m.client_id = $1 and m.site_id = $2 and m.status = 'mentioned' and m.scheduled_for >= $3::timestamptz - interval '7 days' and m.scheduled_for < $4
                  group by 1, 2, 3, 4, 5) x
                join ${RUN_FROM} on r.client_id = x.client_id and r.run_id = x.run_id and r.scheduled_for = x.scheduled_for`;
  const brandOnly = spec.narrow && !(spec.narrow.dim in q.key) && !q.filters.some((f) => f.dim === spec.narrow!.dim);
  const where = `r.completed_at >= $3 and r.completed_at < $4 and r.status in ('succeeded', 'incomplete') ${brandOnly ? "and x.entity_key = 'brand'" : ""} ${sql}`;
  const result = await paged<{ run_id: string; at: Date; engine_id: string; text: string; entity_key: string; entity_name: string; entity_kind: "brand" | "competitor"; position: number }>(
    tx,
    { from, where, params },
    "x.run_id::text, r.completed_at as at, r.engine_id, v.text, x.entity_key, x.entity_name, x.entity_kind, x.position",
    [TS("r.completed_at"), "x.run_id", "x.entity_key"],
    cursor,
    limit,
  );
  const rows: ExplorerMentionRow[] = result.rows.map((r) => ({
    id: `${r.run_id}:${r.entity_key}`,
    runId: r.run_id,
    at: r.at.toISOString(),
    engineId: r.engine_id,
    promptText: r.text,
    entity: r.entity_name,
    kind: r.entity_kind,
    position: r.position,
  }));
  return { kind: "mention" as const, ...result, rows, unsupported };
}

async function referrals(tx: Tx, site: SiteInfo, q: ExplorerRowsQuery, cursor: Cursor | null, limit: number) {
  const params: unknown[] = [site.clientId, site.siteId];
  const { sql, unsupported } = conditions(DIMS.referral, q, params);
  const where = `f.client_id = $1 and f.site_id = $2 and f.kind = 'ai_referral' ${await origins(tx, site, q.from, q.to, params)} ${sql}`;
  const result = await paged<{ ts: Date; request_key: string; origin: "collector" | "archive"; referrer_platform: string; path: string; page_id: string; status: number | null }>(
    tx,
    { from: `facts.log_requests f ${PAGE_JOIN("f")}`, where, params },
    "f.ts, f.request_key, f.origin, f.referrer_platform, p.path, f.page_id::text, f.status",
    [TS("f.ts"), "f.origin", "f.request_key"],
    cursor,
    limit,
  );
  const rows: ReferralRow[] = result.rows.map((r) => ({
    id: `${r.origin}:${r.ts.toISOString()}:${r.request_key}`,
    at: r.ts.toISOString(),
    platform: isUiPlatform(r.referrer_platform) ? r.referrer_platform : null,
    path: r.path,
    pageId: r.page_id,
    status: r.status,
    origin: r.origin,
  }));
  return { kind: "referral" as const, ...result, rows, unsupported };
}

/** A state's bucket is its last checked day: that day's checks. */
async function checks(tx: Tx, site: SiteInfo, q: ExplorerRowsQuery, cursor: Cursor | null, limit: number) {
  const { rows: last } = await tx.query<{ day: string | null }>(
    "select max(day)::text as day from facts.readiness_checks where client_id = $1 and site_id = $2 and day between $3 and $4",
    [site.clientId, site.siteId, q.from, q.to],
  );
  const day = last[0]?.day ?? q.to;
  const params: unknown[] = [site.clientId, site.siteId, day];
  const { sql, unsupported } = conditions(DIMS.check, q, params);
  const result = await paged<{ check_id: string; status: CheckStatus; summary: string }>(
    tx,
    { from: "facts.readiness_checks k", where: `k.client_id = $1 and k.site_id = $2 and k.day = $3 ${sql}`, params },
    "k.check_id, k.status, k.summary",
    ["k.check_id"],
    cursor,
    limit,
  );
  const rows: ExplorerCheckRow[] = result.rows.map((r) => ({
    day,
    checkId: r.check_id,
    title: CHECK_TITLES.get(r.check_id) ?? r.check_id,
    area: (CHECK_AREAS.get(r.check_id) ?? r.check_id.split(".")[0]) as ReadinessArea,
    status: r.status,
    summary: r.summary,
  }));
  return { kind: "check" as const, ...result, rows, unsupported, day };
}

async function scores(tx: Tx, site: SiteInfo, q: ExplorerRowsQuery, cursor: Cursor | null, limit: number) {
  const { rows: last } = await tx.query<{ day: string | null }>(
    "select max(day)::text as day from facts.page_scores where client_id = $1 and site_id = $2 and day between $3 and $4",
    [site.clientId, site.siteId, q.from, q.to],
  );
  const day = last[0]?.day ?? q.to;
  const params: unknown[] = [site.clientId, site.siteId, day];
  const { sql, unsupported } = conditions(DIMS.page_score, q, params);
  const result = await paged<{ page_id: string; path: string; score: number | null; error: string | null }>(
    tx,
    { from: `facts.page_scores s ${PAGE_JOIN("s")}`, where: `s.client_id = $1 and s.site_id = $2 and s.day = $3 ${sql}`, params },
    "s.page_id::text, p.path, s.score, s.error",
    ["lpad(s.page_id::text, 20, '0')"],
    cursor,
    limit,
  );
  const rows: ExplorerScoreRow[] = result.rows.map((r) => ({ day, pageId: r.page_id, path: r.path, score: r.score, error: r.error }));
  return { kind: "page_score" as const, ...result, rows, unsupported, day };
}

const CURSOR_SIZE: Record<ExplorerRowKind, number> = { crawler_hit: 3, run: 2, citation: 3, mention: 3, referral: 3, check: 1, page_score: 1 };

/** POST /internal/explorer/rows { userId, ...ExplorerRowsQuery } → ExplorerRows. */
export async function explorerRows(body: Body): Promise<ExplorerRows> {
  const q = parse(body);
  const spec = metricSpec(q.metric);
  const kind = spec.rows;
  if (!kind) throw invalid(`${q.metric} has no rows in AllSight yet.`);
  return withTenant(
    q.userId,
    { siteId: q.siteId, roles: READ },
    async (tx, { clientId }) => {
      const site = await siteInfo(tx, clientId!, q.siteId);
      const crawl = q.crawlerSource ?? (await crawlerSource(tx, site));
      const limit = q.limit ?? 50;
      // Cloudflare's rows are keyed by hour and row: two parts.
      const size = kind === "crawler_hit" && crawl === "cloudflare" ? 2 : CURSOR_SIZE[kind];
      const cursor = decode(q.cursor, size);
      const result =
        kind === "crawler_hit"
          ? await crawlerHits(tx, site, spec, q, crawl, cursor, limit)
          : kind === "run"
            ? await runs(tx, site, spec, q, cursor, limit)
            : kind === "citation"
              ? await citations(tx, site, spec, q, cursor, limit)
              : kind === "mention"
                ? await mentions(tx, site, spec, q, cursor, limit)
                : kind === "referral"
                  ? await referrals(tx, site, q, cursor, limit)
                  : kind === "check"
                    ? await checks(tx, site, q, cursor, limit)
                    : await scores(tx, site, q, cursor, limit);
      const source = kind === "referral" ? "logs" : sourceOf(spec.family, crawl);
      const { unsupported, ...rows } = result;
      return { ...rows, source, provenance: provenanceOf(spec, source).provenance, unsupportedFilters: unsupported as ExplorerRows["unsupportedFilters"] } as ExplorerRows;
    },
    { snapshot: true },
  );
}
