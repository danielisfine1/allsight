// lib/data getFacets (uiux contract-for-backend §5): the values a filter can
// take in a range, with counts, from rollups. Never offers a value that
// would return nothing.
//
//   platform  AI crawler requests (the site's crawler source: server logs or
//             Cloudflare, sources.ts crawlerSource) plus completed runs, per
//             platform the UI can name
//   folder    the first path segment ("/blog/") of pages crawled or cited,
//             counted by crawler requests, else by citations
//   country, device   none: no connected source records them yet

import { invalid, uuid, type Body } from "../http.ts";
import { PLATFORMS } from "../reference.ts";
import { READ, withTenant } from "../tenant.ts";
import type { FacetValue, FilterDimension } from "./contract.ts";
import { isIsoDate } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import { crawlerSource } from "./sources.ts";

const FOLDER = `case when p.path = '/' then '/' else '/' || split_part(p.path, '/', 2) || '/' end`;

/** POST /internal/analytics/facets { userId, siteId, dim, from, to } → FacetValue[]. */
export async function getFacets(body: Body): Promise<FacetValue[]> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const dim = body.dim as FilterDimension;
  if (!["platform", "folder", "country", "device"].includes(dim)) throw invalid("dim is platform, folder, country or device.");
  if (!isIsoDate(body.from) || !isIsoDate(body.to) || body.from > body.to) throw invalid("from and to must be dates, from first.");
  const [from, to] = [body.from, body.to];

  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const crawl = await crawlerSource(tx, { clientId: clientId!, siteId });
    if (dim === "platform") {
      const { rows } = await tx.query<{ platform_id: string; n: string }>(
        `select platform_id, sum(n) as n from (
           select platform_id, sum(requests) as n from rollup.crawl_page_day
            where client_id = $1 and site_id = $2 and source = $5 and verification <> 'failed' and day between $3 and $4 group by 1
           union all
           select platform_id, sum(runs) from rollup.answer_day
            where client_id = $1 and site_id = $2 and day between $3 and $4 group by 1
         ) x group by 1 having sum(n) > 0 order by 2 desc, 1`,
        [clientId, siteId, from, to, crawl],
      );
      return rows
        .filter((r) => isUiPlatform(r.platform_id))
        .map((r) => ({ value: r.platform_id, label: PLATFORMS.find((p) => p.id === r.platform_id)?.name ?? r.platform_id, count: Number(r.n) }));
    }
    if (dim === "folder") {
      const { rows } = await tx.query<{ folder: string; crawled: string; cited: string }>(
        `select folder, sum(crawled) as crawled, sum(cited) as cited from (
           select ${FOLDER} as folder, sum(r.requests) as crawled, 0 as cited
             from rollup.crawl_page_day r join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
            where r.client_id = $1 and r.site_id = $2 and r.source = $5 and r.verification <> 'failed' and r.day between $3 and $4 group by 1
           union all
           select ${FOLDER}, 0, sum(c.citations)
             from rollup.citation_page_day c join core.pages p on p.client_id = c.client_id and p.site_id = c.site_id and p.page_id = c.page_id
            where c.client_id = $1 and c.site_id = $2 and c.day between $3 and $4 group by 1
         ) x group by 1`,
        [clientId, siteId, from, to, crawl],
      );
      return rows
        .map((r) => ({ value: r.folder, label: r.folder, count: Number(r.crawled) || Number(r.cited) }))
        .filter((f) => f.count > 0)
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    }
    return [];
  }, { snapshot: true });
}
