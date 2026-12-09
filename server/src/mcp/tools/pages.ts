// get_page_profile and list_pages: the Page profile (contract-for-ui §6E) and
// the Pages explorer's segments, from rollups. A URL is matched through
// url_norm with the site's rules, read-only: a URL nobody has seen yet is
// answered as unseen, never created.
//
//   crawlers   rollup.crawl_page_day, the known days of the site's crawler
//              source: server logs once they hold a day, else Cloudflare
//              (crawl.ts); failed verifications left out
//   citations  rollup.citation_page_day: runs citing the page (k) of the
//              runs in the range (n, rollup.answer_day), per prompt × engine
//   visitors   GA4 isn't connected in R1: said so
//   decisions  the decisions that list the page, with their evidence labels

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { crawlerSource, crawlerStatus, siteInfo, sourceStatuses } from "../../api/sources.ts";
import { CRAWLERS } from "../../crawlers/registry.ts";
import { ENGINE_ROWS } from "../../reference.ts";
import { siteRules } from "../../pages.ts";
import { absolute } from "../../routes/pages.ts";
import { READ, withTenant, type Tx } from "../../tenant.ts";
import { normalizeUrl } from "../../url-norm.ts";
import { robotsView } from "../../sitefetch/snapshots.ts";
import { parseRange, rangeArg, resolveSite, siteArg } from "../args.ts";
import { addStatus, crawlCoverage, crawlProvenance, emptyStatuses, type Statuses } from "../crawl.ts";
import { API_SURFACE_NOTE, Gap, IsoDay, Provenance, provenanceNote, Range, Rate, rateOf, SiteRef } from "../shapes.ts";
import type { Principal } from "../tokens.ts";
import { addTool } from "../tool.ts";
import { StatusesOut } from "./crawlers.ts";
import { DecisionBrief, decisionsOfPage } from "./decisions.ts";

const KNOWN_DAY = `exists (select 1 from rollup.source_coverage_day c
                    where c.client_id = r.client_id and c.site_id = r.site_id and c.source = r.source and c.day = r.day and c.state <> 'gap')`;

const ProvenanceOut = z.object({ provenance: Provenance, qualifiers: z.array(z.string()), provenanceNote: z.string() });

const CitedRate = Rate.describe("Runs that cited the page (k) of the completed runs in the range (n).");

const engineLabel = (id: string) => ENGINE_ROWS.find((e) => e.id === id)?.label ?? id;

const citationProvenance = () => ({ provenance: "sampled" as const, qualifiers: [], provenanceNote: provenanceNote("sampled", "prompt_runs") });

/** Completed runs in the range, per prompt × engine and overall: every citation rate's n. */
async function runsIn(tx: Tx, clientId: string, siteId: string, from: string, to: string) {
  const { rows } = await tx.query<{ prompt_id: string; engine_id: string; runs: number }>(
    `select prompt_id::text, engine_id, sum(runs)::int as runs from rollup.answer_day
      where client_id = $1 and site_id = $2 and day between $3 and $4 group by 1, 2`,
    [clientId, siteId, from, to],
  );
  return { cells: rows, total: rows.reduce((s, r) => s + r.runs, 0) };
}

const ProfileOutput = z.object({
  site: SiteRef,
  range: Range,
  url: z.string().describe("The URL as AllSight keys pages (url_norm@1: host and path, no query or fragment)."),
  found: z.boolean().describe("false: AllSight has no record of this URL yet."),
  page: z.object({ id: z.string(), url: z.string(), path: z.string(), kind: z.string(), firstSeenAt: z.string(), firstSeenSource: z.string() }).nullable(),
  crawlers: z
    .object({
      source: z.string(),
      ...ProvenanceOut.shape,
      requests: z.number(),
      refused: z.number(),
      statuses: StatusesOut,
      byCrawler: z.array(
        z.object({ crawler: z.string(), name: z.string(), platform: z.string(), purpose: z.string(), requests: z.number(), refused: z.number(), statuses: StatusesOut, firstSeen: IsoDay, lastSeen: IsoDay }),
      ),
      lastCrawledEver: IsoDay.nullable().describe("The latest day any AI crawler fetched it, in or before the range."),
      gaps: z.array(Gap),
    })
    .nullable(),
  citations: z
    .object({
      ...ProvenanceOut.shape,
      surface: z.literal("api"),
      citations: z.number().describe("Cited entries pointing at the page."),
      rate: CitedRate,
      byPrompt: z.array(z.object({ promptId: z.string(), prompt: z.string(), engine: z.string(), engineLabel: z.string(), citations: z.number(), rate: CitedRate })),
    })
    .nullable(),
  aiVisitors: z.object({ available: z.boolean(), reason: z.string() }),
  decisions: z.array(DecisionBrief),
  notes: z.array(z.string()),
});

const SEGMENTS = ["all", "crawled", "cited", "crawled_not_cited", "refused", "client_errors", "server_errors"] as const;
const SORTS = ["requests", "citations", "refused", "errors", "last_crawled", "path"] as const;

const SEGMENT_SQL: Record<(typeof SEGMENTS)[number], string> = {
  all: "true",
  crawled: "cr.page_id is not null",
  cited: "ci.page_id is not null",
  crawled_not_cited: "cr.page_id is not null and ci.page_id is null",
  refused: "cr.refused > 0",
  client_errors: "cr.client_errors > 0",
  server_errors: "cr.server_errors > 0",
};

const SORT_SQL: Record<(typeof SORTS)[number], string> = {
  requests: "coalesce(cr.requests, 0) desc",
  citations: "coalesce(ci.citations, 0) desc",
  refused: "coalesce(cr.refused, 0) desc",
  errors: "coalesce(cr.client_errors, 0) + coalesce(cr.server_errors, 0) desc",
  last_crawled: "cr.last_crawled desc nulls last",
  path: "p.path",
};

const ListOutput = z.object({
  site: SiteRef,
  range: Range,
  segment: z.enum(SEGMENTS),
  sort: z.enum(SORTS),
  total: z.number().describe("Pages in the segment; pages holds the first `limit` of them."),
  pages: z.array(
    z.object({
      url: z.string(),
      path: z.string(),
      kind: z.string(),
      crawler: z.object({
        requests: z.number(),
        refused: z.number(),
        clientErrors: z.number().describe("4xx other than refusals: mostly 404."),
        serverErrors: z.number(),
        crawlers: z.number().describe("Distinct AI crawlers that fetched it."),
        lastCrawled: IsoDay.nullable(),
      }),
      citations: z.object({ citations: z.number(), rate: CitedRate }),
    }),
  ),
  provenance: z.object({ crawler: ProvenanceOut, citations: ProvenanceOut }),
  notes: z.array(z.string()),
});

export function registerPageTools(server: McpServer, { userId }: Principal) {
  addTool(
    server,
    "get_page_profile",
    {
      title: "Page profile",
      description:
        "One page's AI profile for a range of days: which AI crawlers fetched it and what they got back, whether AI answers cited it and for which prompts (k of n runs, via API), AI-referred visitors, and the decisions that touched it with their evidence labels.",
      input: z.strictObject({
        site: siteArg,
        url: z.string().min(1).max(8000).describe('The page: a full URL, or a path on the site such as "/pricing".'),
        range: rangeArg,
      }),
      output: ProfileOutput,
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      const range = parseRange(args.range, site.today);
      return withTenant(userId, { siteId: site.id, roles: READ }, async (tx, { clientId }) => {
        const rules = (await siteRules(tx, site.id))!;
        const normalized = normalizeUrl(absolute(args.url, rules.primaryHost), rules);
        const { rows: found } = await tx.query<{ page_id: string; url_key: string; path: string; kind: string; first_seen_at: Date; first_seen_source: string }>(
          `select page_id::text, url_key, path, kind, first_seen_at, first_seen_source from core.pages
            where client_id = $1 and site_id = $2 and url_hash = $3`,
          [clientId, site.id, normalized.hash],
        );
        const statuses = await sourceStatuses(tx, await siteInfo(tx, clientId!, site.id));
        const source = await crawlerSource(tx, { clientId: clientId!, siteId: site.id });
        const aiVisitors = {
          available: false,
          reason: statuses.ga4.status === "not_connected" ? "AI-referred visitors need Google Analytics 4 or the AllSight tag; neither is connected yet." : (statuses.ga4.note ?? "Not available yet."),
        };
        const base = { site: { id: site.id, host: site.host, timezone: site.timezone }, range, url: normalized.key, aiVisitors };
        const page = found[0];
        if (!page) {
          return {
            ...base,
            found: false,
            page: null,
            crawlers: null,
            citations: null,
            decisions: [],
            notes: [
              `AllSight has no record of this URL: no crawler data, citation or decision names it yet.${source === "cloudflare" ? " Cloudflare reports only the most-requested paths, so a page it never listed may still have been crawled a little." : ""}`,
            ],
          };
        }

        const { rows: crawl } = await tx.query<{ crawler_id: string; platform_id: string; status_class: string; blocked: boolean; requests: number; sampled: boolean; unverified: boolean; first_day: string; last_day: string }>(
          `select r.crawler_id, r.platform_id, r.status_class, r.blocked, sum(r.requests)::float8 as requests, bool_or(r.sampled) as sampled,
                  bool_or(r.verification = 'unverified') as unverified, min(r.day)::text as first_day, max(r.day)::text as last_day
             from rollup.crawl_page_day r
            where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.page_id = $4 and r.day between $5 and $6
              and r.verification <> 'failed' and ${KNOWN_DAY}
            group by 1, 2, 3, 4`,
          [clientId, site.id, source, page.page_id, range.from, range.to],
        );
        const { rows: ever } = await tx.query<{ day: string | null }>(
          `select max(day)::text as day from rollup.crawl_page_day
            where client_id = $1 and site_id = $2 and source = $3 and page_id = $4 and day <= $5 and verification <> 'failed' and requests > 0`,
          [clientId, site.id, source, page.page_id, range.to],
        );
        const totals = emptyStatuses();
        const byCrawler = new Map<string, { platform: string; requests: number; refused: number; statuses: Statuses; firstSeen: string; lastSeen: string }>();
        for (const r of crawl) {
          addStatus(totals, r.status_class, r.blocked, r.requests);
          const c = byCrawler.get(r.crawler_id) ?? { platform: r.platform_id, requests: 0, refused: 0, statuses: emptyStatuses(), firstSeen: r.first_day, lastSeen: r.last_day };
          c.requests += r.requests;
          if (r.blocked) c.refused += r.requests;
          addStatus(c.statuses, r.status_class, r.blocked, r.requests);
          if (r.first_day < c.firstSeen) c.firstSeen = r.first_day;
          if (r.last_day > c.lastSeen) c.lastSeen = r.last_day;
          byCrawler.set(r.crawler_id, c);
        }
        const coverage = await crawlCoverage(tx, clientId!, site.id, source, range.from, range.to, site.today);
        const crawlConnected = crawlerStatus(statuses, source).status !== "not_connected";

        const { rows: cited } = await tx.query<{ prompt_id: string; engine_id: string; citations: number; runs: number; text: string }>(
          `select c.prompt_id::text, c.engine_id, sum(c.citations)::int as citations, sum(c.runs)::int as runs, v.text
             from rollup.citation_page_day c
             join lateral (select text from core.prompt_versions pv where pv.client_id = c.client_id and pv.prompt_id = c.prompt_id
                            order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
            where c.client_id = $1 and c.site_id = $2 and c.page_id = $3 and c.day between $4 and $5
            group by 1, 2, 5 order by 3 desc, 1, 2`,
          [clientId, site.id, page.page_id, range.from, range.to],
        );
        const runs = await runsIn(tx, clientId!, site.id, range.from, range.to);
        const answered = statuses.prompt_runs.status !== "not_connected";
        const decisions = await decisionsOfPage(tx, clientId!, site.id, site.timezone, site.today, page.page_id);

        const notes: string[] = [];
        if (answered) notes.push(API_SURFACE_NOTE);
        // robots.txt in force, from AllSight's daily fetch (AI Readiness, get_readiness).
        const robots = await robotsView(tx, { clientId: clientId!, siteId: site.id, primaryHost: rules.primaryHost, timezone: site.timezone });
        if (!robots.hosts.size) notes.push("Whether robots.txt allows each crawler here isn't known yet: AllSight reads robots.txt once a day.");
        else {
          const host = page.url_key.slice(0, page.url_key.indexOf("/"));
          const blocked = CRAWLERS.map((c) => ({ c, access: robots.path(c.token, host, page.path) })).filter((x) => x.access.state === "disallowed");
          notes.push(
            blocked.length
              ? `robots.txt disallows ${blocked.map((x) => `${x.c.token} (“${x.access.rule}”, line ${x.access.line})`).join(", ")} on this page (measured, AllSight's robots.txt fetch).`
              : "robots.txt allows every AI crawler on this page (measured, AllSight's robots.txt fetch).",
          );
        }
        return {
          ...base,
          found: true,
          page: { id: page.page_id, url: page.url_key, path: page.path, kind: page.kind, firstSeenAt: page.first_seen_at.toISOString(), firstSeenSource: page.first_seen_source },
          crawlers: crawlConnected
            ? {
                source,
                ...crawlProvenance(source, { sampled: crawl.some((r) => r.sampled), unverified: crawl.some((r) => r.unverified) }),
                requests: crawl.reduce((s, r) => s + r.requests, 0),
                refused: totals.refused,
                statuses: totals,
                byCrawler: [...byCrawler]
                  .map(([id, c]) => {
                    const known = CRAWLERS.find((x) => x.id === id);
                    return { crawler: id, name: known?.token ?? id, purpose: known?.purpose ?? "unidentified", ...c };
                  })
                  .sort((a, b) => b.requests - a.requests || a.crawler.localeCompare(b.crawler)),
                lastCrawledEver: ever[0]?.day ?? null,
                gaps: coverage.gaps,
              }
            : null,
          citations: answered
            ? {
                ...citationProvenance(),
                surface: "api" as const,
                citations: cited.reduce((s, c) => s + c.citations, 0),
                rate: rateOf(cited.reduce((s, c) => s + c.runs, 0), runs.total),
                byPrompt: cited.map((c) => ({
                  promptId: c.prompt_id,
                  prompt: c.text,
                  engine: c.engine_id,
                  engineLabel: engineLabel(c.engine_id),
                  citations: c.citations,
                  rate: rateOf(c.runs, runs.cells.find((r) => r.prompt_id === c.prompt_id && r.engine_id === c.engine_id)?.runs ?? 0),
                })),
              }
            : null,
          decisions,
          notes,
        };
      }, { snapshot: true });
    },
  );

  addTool(
    server,
    "list_pages",
    {
      title: "List pages",
      description:
        'A site\'s pages in a segment for a range of days, with AI crawler requests and citations: "crawled_not_cited" (crawled but never cited), "cited", "refused" (crawlers turned away with 401/402/403/429), "client_errors" (other 4xx to AI crawlers, mostly 404s), "server_errors" (5xx), "crawled" or "all".',
      input: z.strictObject({
        site: siteArg,
        segment: z.enum(SEGMENTS).optional().describe('Which pages (default "all": crawled or cited in the range).'),
        sort: z.enum(SORTS).optional().describe('Order (default "requests", most first).'),
        limit: z.number().int().min(1).max(100).optional().describe("How many pages to return (default 25)."),
        range: rangeArg,
      }),
      output: ListOutput,
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      const range = parseRange(args.range, site.today);
      const segment = args.segment ?? "all";
      const sort = args.sort ?? "requests";
      return withTenant(userId, { siteId: site.id, roles: READ }, async (tx, { clientId }) => {
        const source = await crawlerSource(tx, { clientId: clientId!, siteId: site.id });
        const { rows } = await tx.query<{
          url_key: string;
          path: string;
          kind: string;
          requests: number | null;
          refused: number | null;
          client_errors: number | null;
          server_errors: number | null;
          crawlers: number | null;
          last_crawled: string | null;
          sampled: boolean | null;
          unverified: boolean | null;
          citations: number | null;
          citing_runs: number | null;
          total: number;
        }>(
          `with cr as (
             select r.page_id, sum(r.requests)::float8 as requests,
                    coalesce(sum(r.requests) filter (where r.blocked), 0)::float8 as refused,
                    coalesce(sum(r.requests) filter (where not r.blocked and r.status_class = '4xx'), 0)::float8 as client_errors,
                    coalesce(sum(r.requests) filter (where r.status_class = '5xx'), 0)::float8 as server_errors,
                    count(distinct r.crawler_id)::int as crawlers, max(r.day)::text as last_crawled, bool_or(r.sampled) as sampled,
                    bool_or(r.verification = 'unverified') as unverified
               from rollup.crawl_page_day r
              where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day between $4 and $5
                and r.verification <> 'failed' and ${KNOWN_DAY}
              group by r.page_id
           ), ci as (
             select c.page_id, sum(c.citations)::int as citations, sum(c.runs)::int as citing_runs
               from rollup.citation_page_day c
              where c.client_id = $1 and c.site_id = $2 and c.day between $4 and $5
              group by c.page_id
           )
           select p.url_key, p.path, p.kind, cr.requests, cr.refused, cr.client_errors, cr.server_errors, cr.crawlers, cr.last_crawled, cr.sampled,
                  cr.unverified, ci.citations, ci.citing_runs, count(*) over ()::int as total
             from core.pages p
             left join cr on cr.page_id = p.page_id
             left join ci on ci.page_id = p.page_id
            where p.client_id = $1 and p.site_id = $2 and (cr.page_id is not null or ci.page_id is not null) and ${SEGMENT_SQL[segment]}
            order by ${SORT_SQL[sort]}, p.page_id
            limit $6`,
          [clientId, site.id, source, range.from, range.to, args.limit ?? 25],
        );
        const runs = await runsIn(tx, clientId!, site.id, range.from, range.to);
        const notes: string[] = [];
        if ((segment === "crawled_not_cited" || segment === "cited") && runs.total === 0) {
          notes.push("No prompt runs completed in this range, so no page could have been cited: run prompts before reading 'not cited' as a finding.");
        }
        if (segment === "client_errors") notes.push("Exact status codes aren't kept per page yet: client_errors is every 4xx other than 401/402/403/429, mostly 404s.");
        if (runs.total) notes.push(API_SURFACE_NOTE);
        return {
          site: { id: site.id, host: site.host, timezone: site.timezone },
          range,
          segment,
          sort,
          total: rows[0]?.total ?? 0,
          pages: rows.map((r) => ({
            url: r.url_key,
            path: r.path,
            kind: r.kind,
            crawler: {
              requests: r.requests ?? 0,
              refused: r.refused ?? 0,
              clientErrors: r.client_errors ?? 0,
              serverErrors: r.server_errors ?? 0,
              crawlers: r.crawlers ?? 0,
              lastCrawled: r.last_crawled,
            },
            citations: { citations: r.citations ?? 0, rate: rateOf(r.citing_runs ?? 0, runs.total) },
          })),
          provenance: {
            crawler: crawlProvenance(source, { sampled: rows.some((r) => r.sampled), unverified: rows.some((r) => r.unverified) }),
            citations: citationProvenance(),
          },
          notes,
        };
      }, { snapshot: true });
    },
  );
}
