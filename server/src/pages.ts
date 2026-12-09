// Pages: one normalized URL on a site (url-norm.ts). A page is created the
// first time any source sees its URL, by whatever code saw it: a deriver
// parsing logs, the citation matcher, a URL typed into a decision. All of
// them call ensurePage() inside a tenant transaction (tenant.ts).

import type { Tx } from "./tenant.ts";
import { normalizeUrl, URL_NORM_VERSION, type NormalizedUrl, type PageKind, type SiteHost, type UrlRules } from "./url-norm.ts";

/** Who saw a URL first: a source id (contract-for-ui §3), a decision, or a user adding it by hand. */
export type PageSource =
  | "logs" | "cloudflare" | "cloudflare_config" | "prompt_runs" | "site_fetch" | "ga4" | "tag"
  | "gsc" | "bing" | "gsc_genai_import" | "bing_ai_import" | "decision" | "user";

export type Page = {
  id: string;
  siteId: string;
  url: string;
  host: string;
  path: string;
  kind: PageKind;
  firstSeenAt: Date;
  firstSeenSource: PageSource;
  normVersion: string;
};

/** A site's url_norm settings, with the ids its pages are written under. */
export type SiteRules = UrlRules & { clientId: string; siteId: string; hosts: SiteHost[]; primaryHost: string };

type PageRow = {
  page_id: string;
  site_id: string;
  url_key: string;
  host: string;
  path: string;
  kind: PageKind;
  first_seen_at: Date;
  first_seen_source: PageSource;
  norm_version: string;
};

const PAGE_COLUMNS = "page_id, site_id, url_key, host, path, kind, first_seen_at, first_seen_source, norm_version";

function toPage(row: PageRow): Page {
  return {
    id: row.page_id, // bigint, sent as a string
    siteId: row.site_id,
    url: row.url_key,
    host: row.host,
    path: row.path,
    kind: row.kind,
    firstSeenAt: row.first_seen_at,
    firstSeenSource: row.first_seen_source,
    normVersion: row.norm_version,
  };
}

/** A live site's url_norm settings, or undefined when it isn't in the transaction's scope. */
export async function siteRules(tx: Tx, siteId: string): Promise<SiteRules | undefined> {
  const { rows } = await tx.query<{
    client_id: string;
    lowercase_paths: boolean;
    keep_trailing_slash: boolean;
    host: string;
    is_primary: boolean;
    merge_into_primary: boolean;
  }>(
    `select s.client_id, s.lowercase_paths, s.keep_trailing_slash, h.host, h.is_primary, h.merge_into_primary
       from core.sites s
       join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.archived_at is null
      where s.site_id = $1 and s.archived_at is null`,
    [siteId],
  );
  const first = rows[0];
  if (!first) return undefined;
  const hosts = rows.map((r) => ({ host: r.host, isPrimary: r.is_primary, mergeIntoPrimary: r.merge_into_primary }));
  return {
    clientId: first.client_id,
    siteId,
    hosts,
    primaryHost: hosts.find((h) => h.isPrimary)?.host ?? first.host,
    lowercasePaths: first.lowercase_paths,
    keepTrailingSlash: first.keep_trailing_slash,
    // Content parameters per site come with core.site_kept_params (a later wave).
    keptParams: [],
  };
}

/**
 * The page for a URL on the site, created if no source has seen it before.
 * Records the URL as seen in page_variants. When the URL was seen earlier
 * than the page's first sighting (a backfill), the page's first_seen_* move
 * back to it. Throws UrlNormError for a URL that isn't on the site.
 */
export async function ensurePage(
  tx: Tx,
  site: SiteRules,
  url: string | NormalizedUrl,
  source: PageSource,
  seenAt: Date = new Date(),
): Promise<{ page: Page; created: boolean; normalized: NormalizedUrl }> {
  const normalized = typeof url === "string" ? normalizeUrl(url, site) : url;

  const inserted = await tx.query<PageRow & { created: boolean }>(
    `insert into core.pages as p
       (client_id, site_id, url_key, url_hash, host, path, kind, first_seen_at, first_seen_source, norm_version)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (client_id, site_id, url_hash) do update
       set first_seen_at = excluded.first_seen_at, first_seen_source = excluded.first_seen_source
       where p.first_seen_at > excluded.first_seen_at
     returning ${PAGE_COLUMNS}, (xmax = 0) as created`,
    [
      site.clientId,
      site.siteId,
      normalized.key,
      normalized.hash,
      normalized.host,
      normalized.path,
      normalized.kind,
      seenAt,
      source,
      URL_NORM_VERSION,
    ],
  );
  // No row back: it already existed, first seen no later than this.
  const row =
    inserted.rows[0] ??
    (
      await tx.query<PageRow & { created: boolean }>(
        `select ${PAGE_COLUMNS}, false as created from core.pages
          where client_id = $1 and site_id = $2 and url_hash = $3`,
        [site.clientId, site.siteId, normalized.hash],
      )
    ).rows[0]!;

  await tx.query(
    `insert into core.page_variants as v
       (client_id, site_id, page_id, raw_url, raw_url_hash, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, $5, $6, $6)
     on conflict (client_id, page_id, raw_url_hash) do update
       set first_seen_at = least(v.first_seen_at, excluded.first_seen_at),
           last_seen_at = greatest(v.last_seen_at, excluded.last_seen_at),
           seen_count = v.seen_count + 1`,
    [site.clientId, site.siteId, row.page_id, normalized.raw, normalized.rawHash, seenAt],
  );

  return { page: toPage(row), created: row.created, normalized };
}

/** A site's pages in id order, after the given id (keyset pagination). */
export async function listPages(
  tx: Tx,
  site: { clientId: string; siteId: string },
  options: { limit: number; after?: string; pathPrefix?: string },
): Promise<{ pages: Page[]; next: string | null }> {
  // like-escape the prefix so % and _ in a path match themselves.
  const prefix = options.pathPrefix?.replace(/[\\%_]/g, "\\$&");
  const { rows } = await tx.query<PageRow>(
    `select ${PAGE_COLUMNS} from core.pages
      where client_id = $1 and site_id = $2
        and ($3::bigint is null or page_id > $3::bigint)
        and ($4::text is null or path like $4 || '%')
      order by page_id
      limit $5`,
    [site.clientId, site.siteId, options.after ?? null, prefix ?? null, options.limit + 1],
  );
  const more = rows.length > options.limit;
  const pages = rows.slice(0, options.limit).map(toPage);
  return { pages, next: more ? pages[pages.length - 1]!.id : null };
}
