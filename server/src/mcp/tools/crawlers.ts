// get_crawler_activity: which AI crawlers fetched the site in a range, how
// often, and what they got back, by platform, crawler and status, with the
// daily trend. Reads rollup.crawl_page_day and the coverage of the site's
// crawler source (server logs once they hold a day, else Cloudflare:
// crawl.ts) in one snapshot; a platform or crawler filter is applied in the
// query, and named back in the answer.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { crawlerSource, crawlerStatus, siteInfo, sourceStatuses } from "../../api/sources.ts";
import { CRAWLERS } from "../../crawlers/registry.ts";
import { invalid } from "../../http.ts";
import { PLATFORMS } from "../../reference.ts";
import { READ, withTenant } from "../../tenant.ts";
import { parseRange, rangeArg, resolveSite, siteArg } from "../args.ts";
import { addStatus, crawlCoverage, crawlProvenance, emptyStatuses, type Statuses } from "../crawl.ts";
import { Gap, IsoDay, Provenance, Range, SiteRef, sourceLabel } from "../shapes.ts";
import type { Principal } from "../tokens.ts";
import { addTool } from "../tool.ts";

export const StatusesOut = z
  .object({
    ok_2xx: z.number(),
    redirect_3xx: z.number(),
    refused: z.number().describe("401, 402, 403 or 429: the crawler was turned away."),
    client_error_4xx: z.number().describe("Other 4xx, mostly 404 (exact codes aren't kept per page yet)."),
    server_error_5xx: z.number(),
    other: z.number(),
  })
  .describe("Requests by response status.");

const Counts = { requests: z.number(), refused: z.number(), pages: z.number().describe("Distinct pages fetched (not a sum of days).") };

const Output = z.object({
  site: SiteRef,
  range: Range,
  filters: z.object({ platform: z.string().nullable(), crawler: z.string().nullable(), unsupported: z.array(z.string()) }),
  source: z.object({
    id: z.string(),
    label: z.string(),
    status: z.string(),
    note: z.string().optional(),
    provenance: Provenance,
    qualifiers: z.array(z.string()),
    provenanceNote: z.string(),
  }),
  totals: z.object({ ...Counts, statuses: StatusesOut }).nullable().describe("null when no crawler source is connected or none has sent data yet (not a zero)."),
  byPlatform: z.array(z.object({ platform: z.string(), name: z.string(), ...Counts })),
  byCrawler: z.array(
    z.object({
      crawler: z.string(),
      name: z.string(),
      platform: z.string(),
      purpose: z.string().describe("training, search_index, user_fetch or agent."),
      ...Counts,
      statuses: StatusesOut,
      lastSeen: IsoDay,
    }),
  ),
  daily: z.array(z.object({ day: IsoDay, requests: z.number(), partial: z.boolean() })).describe("Known days only; the others are in gaps."),
  gaps: z.array(Gap),
  notes: z.array(z.string()),
});

/** A platform by id or name ("openai", "OpenAI"). */
function platformOf(input: string): string {
  const value = input.trim().toLowerCase();
  const found = PLATFORMS.find((p) => p.id === value || p.name.toLowerCase() === value);
  if (!found) throw invalid(`Unknown platform "${input}". Platforms: ${PLATFORMS.map((p) => p.id).join(", ")}.`);
  return found.id;
}

/** A crawler by registry id or robots.txt token ("openai.gptbot", "GPTBot"). */
function crawlerOf(input: string) {
  const value = input.trim().toLowerCase();
  const found = CRAWLERS.find((c) => c.id === value || c.token.toLowerCase() === value);
  if (!found) throw invalid(`Unknown crawler "${input}". Use a crawler's robots.txt token (GPTBot, ClaudeBot, PerplexityBot, …) or its id (openai.gptbot).`);
  return found;
}

export function registerCrawlerTools(server: McpServer, { userId }: Principal) {
  addTool(
    server,
    "get_crawler_activity",
    {
      title: "Crawler activity",
      description:
        "Which AI crawlers fetched a site in a range of days, how often, how many distinct pages, and what they got back (2xx, refused, 404s and other errors), by platform and by crawler, with the daily trend. Optionally for one platform (openai, anthropic, …) or one crawler (GPTBot, ClaudeBot, …).",
      input: z.strictObject({
        site: siteArg,
        range: rangeArg,
        platform: z.string().max(50).optional().describe("Only this platform: openai, google, anthropic, perplexity, microsoft, meta, apple, …"),
        crawler: z.string().max(100).optional().describe("Only this crawler: its robots.txt token (GPTBot) or id (openai.gptbot)."),
      }),
      output: Output,
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      const range = parseRange(args.range, site.today);
      const platform = args.platform ? platformOf(args.platform) : null;
      const crawler = args.crawler ? crawlerOf(args.crawler) : null;
      if (platform && crawler && crawler.platform !== platform) throw invalid(`${crawler.token} is ${crawler.platform}'s crawler, not ${platform}'s.`);

      return withTenant(userId, { siteId: site.id, roles: READ }, async (tx, { clientId }) => {
        const info = await siteInfo(tx, clientId!, site.id);
        const source = await crawlerSource(tx, info);
        const status = crawlerStatus(await sourceStatuses(tx, info), source);
        const params = [clientId, site.id, source, range.from, range.to, platform, crawler?.id ?? null];
        // Known days only (crawl.ts), like the query API's totals; failed verifications aren't the crawler.
        const where = `r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day between $4 and $5 and r.verification <> 'failed'
                       and ($6::text is null or r.platform_id = $6) and ($7::text is null or r.crawler_id = $7)
                       and exists (select 1 from rollup.source_coverage_day c
                                    where c.client_id = r.client_id and c.site_id = r.site_id and c.source = r.source
                                      and c.day = r.day and c.state <> 'gap')`;
        const { rows: groups } = await tx.query<{ platform_id: string; crawler_id: string; status_class: string; blocked: boolean; requests: number; sampled: boolean; unverified: boolean; last_day: string }>(
          `select r.platform_id, r.crawler_id, r.status_class, r.blocked, sum(r.requests)::float8 as requests,
                  bool_or(r.sampled) as sampled, bool_or(r.verification = 'unverified') as unverified, max(r.day)::text as last_day
             from rollup.crawl_page_day r where ${where} group by 1, 2, 3, 4`,
          params,
        );
        // Distinct pages per crawler, per platform and overall: never summed from smaller sets.
        const { rows: pages } = await tx.query<{ platform_id: string | null; crawler_id: string | null; pages: number }>(
          `select r.platform_id, r.crawler_id, count(distinct r.page_id)::int as pages
             from rollup.crawl_page_day r where ${where}
            group by grouping sets ((r.platform_id, r.crawler_id), (r.platform_id), ())`,
          params,
        );
        const { rows: daily } = await tx.query<{ day: string; requests: number }>(
          `select r.day::text as day, sum(r.requests)::float8 as requests from rollup.crawl_page_day r where ${where} group by 1`,
          params,
        );
        const coverage = await crawlCoverage(tx, clientId!, site.id, source, range.from, range.to, site.today);
        const pagesOf = (platformId: string | null, crawlerId: string | null) =>
          pages.find((p) => p.platform_id === platformId && p.crawler_id === crawlerId)?.pages ?? 0;

        const totals = emptyStatuses();
        const byPlatform = new Map<string, { requests: number; refused: number }>();
        const byCrawler = new Map<string, { platform: string; requests: number; refused: number; statuses: Statuses; lastSeen: string }>();
        for (const g of groups) {
          addStatus(totals, g.status_class, g.blocked, g.requests);
          const p = byPlatform.get(g.platform_id) ?? { requests: 0, refused: 0 };
          p.requests += g.requests;
          if (g.blocked) p.refused += g.requests;
          byPlatform.set(g.platform_id, p);
          const c = byCrawler.get(g.crawler_id) ?? { platform: g.platform_id, requests: 0, refused: 0, statuses: emptyStatuses(), lastSeen: g.last_day };
          c.requests += g.requests;
          if (g.blocked) c.refused += g.requests;
          addStatus(c.statuses, g.status_class, g.blocked, g.requests);
          if (g.last_day > c.lastSeen) c.lastSeen = g.last_day;
          byCrawler.set(g.crawler_id, c);
        }
        const requests = groups.reduce((s, g) => s + g.requests, 0);
        const connected = status.status !== "not_connected" && (status.status !== "awaiting_first_data" || coverage.known.size > 0);
        const notes: string[] = [];
        if (status.status === "not_connected") notes.push("No crawler source is connected for this site, so there are no crawler numbers (this is not a zero).");
        else if (!connected) notes.push(`The site's crawler source hasn't sent any data yet, so there are no crawler numbers (this is not a zero).${status.note ? ` ${status.note}` : ""}`);
        if (coverage.gaps.length) notes.push("Days in gaps have no data; they are left out of every total.");

        return {
          site: { id: site.id, host: site.host, timezone: site.timezone },
          range,
          filters: { platform, crawler: crawler?.id ?? null, unsupported: [] },
          source: {
            id: source,
            label: sourceLabel(source),
            status: status.status,
            ...(status.note ? { note: status.note } : {}),
            ...crawlProvenance(source, { sampled: groups.some((g) => g.sampled), unverified: groups.some((g) => g.unverified) }),
          },
          totals: connected ? { requests, refused: totals.refused, pages: pagesOf(null, null), statuses: totals } : null,
          byPlatform: [...byPlatform]
            .map(([id, p]) => ({ platform: id, name: PLATFORMS.find((x) => x.id === id)?.name ?? id, ...p, pages: pagesOf(id, null) }))
            .sort((a, b) => b.requests - a.requests || a.platform.localeCompare(b.platform)),
          byCrawler: [...byCrawler]
            .map(([id, c]) => {
              const known = CRAWLERS.find((x) => x.id === id);
              return { crawler: id, name: known?.token ?? id, platform: c.platform, purpose: known?.purpose ?? "unidentified", requests: c.requests, refused: c.refused, pages: pagesOf(c.platform, id), statuses: c.statuses, lastSeen: c.lastSeen };
            })
            .sort((a, b) => b.requests - a.requests || a.crawler.localeCompare(b.crawler)),
          daily: connected
            ? [...coverage.known].map(([day, state]) => ({ day, requests: daily.find((d) => d.day === day)?.requests ?? 0, partial: state === "partial" }))
            : [],
          gaps: connected ? coverage.gaps : [],
          notes,
        };
      }, { snapshot: true });
    },
  );
}
