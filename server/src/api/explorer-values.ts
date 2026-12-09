// The values an Explorer filter can take (W5-F): POST /internal/explorer/values
// { userId, siteId, dim, from, to, crawlerSource? } → FacetValue[], the server
// half of lib/data getExplorerValues. Like the control bar's facets
// (facets.ts), read from the same rollups the series come from, counted over
// the range, the 200 largest first, and never a value that would return
// nothing:
//
//   crawler dimensions   AI crawler requests from the crawler source (failed
//                        verifications counted under verification only)
//   page, folder         crawler requests, else citations of the page
//   engine, prompt, market    completed runs
//   entity               runs naming the brand or the competitor
//   cited_domain, citation_owner   runs citing them
//   check, check_area, check_status   readiness checks on the days checked

import { CRAWLERS } from "../crawlers/registry.ts";
import { invalid, uuid, type Body } from "../http.ts";
import { ENGINE_ROWS, PLATFORMS } from "../reference.ts";
import { READ, withTenant } from "../tenant.ts";
import type { ExplorerDimension, FacetValue } from "./contract.ts";
import { isIsoDate } from "./dates.ts";
import { AREAS, CHECK_TITLES, FAMILIES } from "./explorer-metrics.ts";
import { crawlerSource } from "./sources.ts";

const LIMIT = 200;

export async function explorerValues(body: Body): Promise<FacetValue[]> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const dim = body.dim as ExplorerDimension;
  const known = Object.values(FAMILIES).some((f) => dim in f.dims);
  if (typeof dim !== "string" || !known) throw invalid("dim is an Explorer dimension.");
  if (!isIsoDate(body.from) || !isIsoDate(body.to) || body.from > body.to) throw invalid("from and to must be dates, from first.");
  if (body.crawlerSource !== undefined && body.crawlerSource !== "logs" && body.crawlerSource !== "cloudflare") throw invalid("crawlerSource is logs or cloudflare.");
  const [from, to] = [body.from, body.to];

  return withTenant(
    userId,
    { siteId, roles: READ },
    async (tx, { clientId }) => {
      const crawl = (body.crawlerSource as "logs" | "cloudflare" | undefined) ?? (await crawlerSource(tx, { clientId: clientId!, siteId }));
      const params = [clientId, siteId, from, to, crawl];
      const crawlSql = (expr: string, join = "") =>
        `select ${expr} as value, sum(r.requests) as n from rollup.crawl_page_day r ${join}
          where r.client_id = $1 and r.site_id = $2 and r.day between $3 and $4 and r.source = $5
            ${dim === "verification" ? "" : "and r.verification <> 'failed'"} group by 1`;
      const pageJoin = FAMILIES.crawl.joins.p!;
      let sql: string;
      switch (dim) {
        case "platform":
          sql = `select value, sum(n) as n from (${crawlSql("r.platform_id")}
                   union all select platform_id, sum(runs) from rollup.answer_day where client_id = $1 and site_id = $2 and day between $3 and $4 group by 1) x group by 1`;
          break;
        case "crawler":
        case "verification":
          sql = crawlSql(FAMILIES.crawl.dims[dim]!);
          break;
        case "status_class":
          sql = crawlSql(FAMILIES.crawl.dims.status_class!);
          break;
        case "crawler_purpose":
          sql = crawlSql("c.purpose", FAMILIES.crawl.joins.c!);
          break;
        case "page":
        case "folder": {
          const expr = FAMILIES.crawl.dims[dim]!;
          const citedExpr = FAMILIES.cited_pages.dims[dim]!;
          sql = `select value, sum(crawled) as n, sum(cited) as cited from (
                   select ${expr} as value, sum(r.requests) as crawled, 0 as cited from rollup.crawl_page_day r ${pageJoin}
                    where r.client_id = $1 and r.site_id = $2 and r.day between $3 and $4 and r.source = $5 and r.verification <> 'failed' group by 1
                   union all
                   select ${citedExpr}, 0, sum(cp.citations) from rollup.citation_page_day cp ${FAMILIES.cited_pages.joins.p}
                    where cp.client_id = $1 and cp.site_id = $2 and cp.day between $3 and $4 group by 1
                 ) x group by 1`;
          break;
        }
        case "engine":
        case "prompt":
        case "market":
          sql = `select ${FAMILIES.answers.dims[dim]} as value, sum(a.runs) as n from rollup.answer_day a
                  where a.client_id = $1 and a.site_id = $2 and a.day between $3 and $4 and $5::text is not null group by 1`;
          break;
        case "entity":
          sql = `select m.entity_key as value, sum(m.runs) as n, (array_agg(m.entity_name order by m.day desc))[1] as label from rollup.mention_day m
                  where m.client_id = $1 and m.site_id = $2 and m.day between $3 and $4 and $5::text is not null group by 1`;
          break;
        case "cited_domain":
        case "citation_owner":
          sql = `select ${FAMILIES.urls.dims[dim]} as value, sum(u.cited_runs) as n from rollup.citation_url_day u
                  where u.client_id = $1 and u.site_id = $2 and u.day between $3 and $4 and u.cited_runs > 0 and $5::text is not null group by 1`;
          break;
        default:
          sql = `select ${FAMILIES.readiness.dims[dim]} as value, count(*) as n from facts.readiness_checks k
                  where k.client_id = $1 and k.site_id = $2 and k.day between $3 and $4 and $5::text is not null group by 1`;
      }
      const { rows } = await tx.query<{ value: string | null; n: string; cited?: string; label?: string }>(sql, params);
      const counted = rows
        .map((r) => ({ value: r.value ?? "unidentified", count: Number(r.n) || Number(r.cited ?? 0), label: r.label }))
        .filter((r) => r.count > 0)
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
        .slice(0, LIMIT);

      const labels = new Map<string, string>();
      if (dim === "page" && counted.length) {
        const { rows: pages } = await tx.query<{ id: string; path: string }>(
          "select page_id::text as id, path from core.pages where client_id = $1 and site_id = $2 and page_id = any($3::bigint[])",
          [clientId, siteId, counted.map((c) => c.value)],
        );
        for (const p of pages) labels.set(p.id, p.path);
      }
      if (dim === "prompt" && counted.length) {
        const { rows: prompts } = await tx.query<{ id: string; text: string }>(
          `select distinct on (v.prompt_id) v.prompt_id::text as id, v.text from core.prompt_versions v
            where v.client_id = $1 and v.prompt_id = any($2::uuid[]) order by v.prompt_id, v.created_at desc`,
          [clientId, counted.map((c) => c.value)],
        );
        for (const p of prompts) labels.set(p.id, p.text);
      }
      return counted.map((c): FacetValue => {
        const name =
          c.label ??
          labels.get(c.value) ??
          (dim === "platform"
            ? PLATFORMS.find((p) => p.id === c.value)?.name
            : dim === "crawler"
              ? CRAWLERS.find((x) => x.id === c.value)?.token
              : dim === "engine"
                ? ENGINE_ROWS.find((e) => e.id === c.value)?.label
                : dim === "check"
                  ? CHECK_TITLES.get(c.value)
                  : dim === "check_area"
                    ? AREAS[c.value as keyof typeof AREAS]
                    : undefined);
        return { value: c.value, label: name ?? c.value, count: c.count };
      });
    },
    { snapshot: true },
  );
}
