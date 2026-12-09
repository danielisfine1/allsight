// Site settings (uiux 04 D5): the site's name, hosts and timezone (owners and
// admins), its brand profile, markets and page groups (specialists too). The
// brand profile is saved through /internal/sites/profile/save (a new
// version, answers/profile.ts); hosts are site-settings-hosts.ts.
//
//   POST /internal/site-settings                    { userId, siteId } → SiteSettings
//   POST /internal/site-settings/general            { userId, siteId, name?, timezone? } → SiteSettings
//   POST /internal/site-settings/hosts/add          { userId, siteId, host, mergeIntoPrimary? } → SiteSettings
//   POST /internal/site-settings/hosts/archive      { userId, siteId, host } → SiteSettings
//   POST /internal/site-settings/hosts/primary      { userId, siteId, host } → { settings, rekeyed, previousHost }
//   POST /internal/site-settings/markets            { userId, siteId, markets: [{ country, language }] } → SiteSettings
//   POST /internal/site-settings/page-groups/save   { userId, siteId, pageGroup: { id?, name, prefixes } } → SiteSettings
//   POST /internal/site-settings/page-groups/archive { userId, siteId, pageGroupId } → SiteSettings
//
// Changing the timezone moves every day boundary, so every daily rollup of
// the site is recomputed (BR14): each source's days are marked dirty, from
// the day before its first to the day after its last.

import { defaultProfile } from "../answers/profile.ts";
import type { TrackedEntity } from "../engine/extract/profile.ts";
import { invalid, optionalBoolean, optionalText, pgCode, pgConstraint, RequestError, text, timezone, uuid, type Body, type Route } from "../http.ts";
import { markDirty, type RollupSource } from "../rollups/dirty.ts";
import { EDIT, MANAGE, READ, withTenant, type Tx } from "../tenant.ts";
import type { PageGroup, SiteMarket, SiteSettings, TrackedEntityInput } from "./contract.ts";
import { addHost, archiveHost, makePrimary } from "./site-settings-hosts.ts";

const MAX_MARKETS = 20;
const MAX_PREFIXES = 20;

function entity(e: TrackedEntity): TrackedEntityInput {
  return {
    name: e.name,
    aliases: e.aliases.map((a) => ({
      text: a.text,
      ...(a.exactCase ? { exactCase: true } : {}),
      ...(a.ambiguous ? { ambiguous: true } : {}),
      ...(a.allowPlural ? { allowPlural: true } : {}),
    })),
    domains: e.domains,
  };
}

async function readSettings(tx: Tx, clientId: string, siteId: string, role: string): Promise<SiteSettings> {
  const { rows } = await tx.query<{ name: string; timezone: string; host: string; is_primary: boolean; merge_into_primary: boolean }>(
    `select s.name, s.timezone, h.host, h.is_primary, h.merge_into_primary
       from core.sites s
       join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.archived_at is null
      where s.client_id = $1 and s.site_id = $2 and s.archived_at is null
      order by h.is_primary desc, h.merge_into_primary desc, h.host`,
    [clientId, siteId],
  );
  if (!rows[0]) throw new RequestError(404, "not_found", "No such site, or you don't have access to it.");
  const hosts = rows.map((r) => ({ host: r.host, isPrimary: r.is_primary, mergeIntoPrimary: r.merge_into_primary }));

  const stored = await tx.query<{ version: number; snapshot: { brands: TrackedEntity[]; competitors: TrackedEntity[] }; created_by: string | null; created_at: Date }>(
    "select version, snapshot, created_by, created_at from core.analysis_profiles where client_id = $1 and site_id = $2 order by version desc limit 1",
    [clientId, siteId],
  );
  const profile = stored.rows[0];
  const fallback = profile ? null : defaultProfile({ name: rows[0].name, hosts: hosts.map((h) => h.host), primaryHost: hosts.find((h) => h.isPrimary)?.host ?? hosts[0]!.host });
  const markets = await tx.query<SiteMarket>(
    "select country, language from core.site_markets where client_id = $1 and site_id = $2 order by position",
    [clientId, siteId],
  );
  const groups = await tx.query<{ page_group_id: string; name: string; created_at: Date; prefixes: string[]; pages: number }>(
    `select g.page_group_id, g.name, g.created_at,
            coalesce(array_agg(r.value order by r.value) filter (where r.value is not null), '{}') as prefixes,
            (select count(*)::int from core.pages p
              where p.client_id = g.client_id and p.site_id = g.site_id
                and exists (select 1 from core.page_group_rules x
                             where x.client_id = g.client_id and x.page_group_id = g.page_group_id
                               and (p.path = x.value or p.path like replace(replace(replace(rtrim(x.value, '/'), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '/%'))) as pages
       from core.page_groups g
       left join core.page_group_rules r on r.client_id = g.client_id and r.page_group_id = g.page_group_id
      where g.client_id = $1 and g.site_id = $2 and g.archived_at is null
      group by g.page_group_id
      order by lower(g.name)`,
    [clientId, siteId],
  );
  return {
    id: siteId,
    name: rows[0].name,
    timezone: rows[0].timezone,
    clientId,
    hosts,
    brand: profile
      ? {
          version: profile.version,
          isDefault: profile.created_by === null,
          savedAt: profile.created_by === null ? null : profile.created_at.toISOString(),
          brands: profile.snapshot.brands.map(entity),
          competitors: profile.snapshot.competitors.map(entity),
        }
      : { version: 0, isDefault: true, savedAt: null, brands: fallback!.brands.map(entity), competitors: [] },
    markets: markets.rows,
    pageGroups: groups.rows.map((g): PageGroup => ({ id: g.page_group_id, name: g.name, prefixes: g.prefixes, pageCount: g.pages, createdAt: g.created_at.toISOString() })),
    canManage: MANAGE.includes(role as never),
    canEdit: EDIT.includes(role as never),
  };
}

/** Runs fn on the site with one of roles, then answers the settings as they are now. */
function onSite(body: Body, roles: typeof READ, fn: (tx: Tx, site: { clientId: string; siteId: string; userId: string }) => Promise<unknown>) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles }, async (tx, { clientId, access }) => {
    await fn(tx, { clientId: clientId!, siteId, userId });
    return readSettings(tx, clientId!, siteId, access.clients.get(clientId!)!.role);
  });
}

/** POST /internal/site-settings { userId, siteId } → SiteSettings. */
export const getSiteSettings = (body: Body) => onSite(body, READ, async () => {});

/** Every daily rollup of the site, recomputed: its days moved (BR14). */
async function rebuildDays(tx: Tx, clientId: string, siteId: string) {
  const { rows } = await tx.query<{ source: RollupSource; days: string[] }>(
    `select source, array(select d::date::text from generate_series(min(day) - 1, max(day) + 1, interval '1 day') d) as days
       from rollup.source_coverage_day
      where client_id = $1 and site_id = $2 and source in ('cloudflare', 'prompt_runs', 'logs')
      group by source`,
    [clientId, siteId],
  );
  for (const row of rows) await markDirty(tx, { clientId, siteId, source: row.source }, row.days);
}

/** POST /internal/site-settings/general { userId, siteId, name?, timezone? } → SiteSettings. */
export function saveSiteGeneral(body: Body) {
  const name = optionalText(body, "name");
  const tz = body.timezone == null ? undefined : timezone(body, "timezone");
  return onSite(body, MANAGE, async (tx, { clientId, siteId }) => {
    const { rows } = await tx.query<{ timezone: string }>("select timezone from core.sites where client_id = $1 and site_id = $2 for update", [clientId, siteId]);
    await tx.query("update core.sites set name = coalesce($3, name), timezone = coalesce($4, timezone) where client_id = $1 and site_id = $2", [
      clientId,
      siteId,
      name ?? null,
      tz ?? null,
    ]);
    if (tz && tz !== rows[0]?.timezone) await rebuildDays(tx, clientId, siteId);
  });
}

/** POST /internal/site-settings/hosts/add { userId, siteId, host, mergeIntoPrimary? } → SiteSettings. */
export function addSiteHost(body: Body) {
  const host = text(body, "host", 300);
  const mergeIntoPrimary = optionalBoolean(body, "mergeIntoPrimary") ?? false;
  return onSite(body, MANAGE, (tx, site) => addHost(tx, site, { host, mergeIntoPrimary, userId: site.userId }));
}

/** POST /internal/site-settings/hosts/archive { userId, siteId, host } → SiteSettings. */
export function archiveSiteHost(body: Body) {
  const host = text(body, "host", 300);
  return onSite(body, MANAGE, (tx, site) => archiveHost(tx, site, { host, userId: site.userId }));
}

/** POST /internal/site-settings/hosts/primary { userId, siteId, host } → { settings, rekeyed, previousHost }. */
export async function setPrimaryHost(body: Body): Promise<{ settings: SiteSettings; rekeyed: number; previousHost: string }> {
  const host = text(body, "host", 300);
  let result = { rekeyed: 0, previousHost: "" };
  const settings = await onSite(body, MANAGE, async (tx, site) => {
    result = await makePrimary(tx, site, { host, userId: site.userId });
  });
  return { settings, ...result };
}

/** POST /internal/site-settings/markets { userId, siteId, markets: [{ country, language }] } → SiteSettings; the first is the default. */
export function saveMarkets(body: Body) {
  const input = body.markets;
  if (!Array.isArray(input) || input.length > MAX_MARKETS) throw invalid(`markets must be a list of up to ${MAX_MARKETS} { country, language }.`);
  const markets: SiteMarket[] = [];
  for (const [i, item] of (input as unknown[]).entries()) {
    const m = (item ?? {}) as Record<string, unknown>;
    const country = typeof m.country === "string" ? m.country.trim().toUpperCase() : "";
    const language = typeof m.language === "string" ? m.language.trim().toLowerCase() : "";
    if (!/^[A-Z]{2}$/.test(country)) throw invalid(`markets[${i}].country must be a two-letter country code, such as ES.`);
    if (!/^[a-z]{2,3}$/.test(language)) throw invalid(`markets[${i}].language must be a language code, such as es.`);
    if (!markets.some((x) => x.country === country && x.language === language)) markets.push({ country, language });
  }
  return onSite(body, EDIT, async (tx, { clientId, siteId }) => {
    await tx.query("delete from core.site_markets where client_id = $1 and site_id = $2", [clientId, siteId]);
    if (!markets.length) return;
    await tx.query(
      `insert into core.site_markets (client_id, site_id, country, language, position)
       select $1, $2, m.country, m.language, m.position - 1
         from unnest($3::text[], $4::text[]) with ordinality as m(country, language, position)`,
      [clientId, siteId, markets.map((m) => m.country), markets.map((m) => m.language)],
    );
  });
}

/** A path prefix as the site's pages store paths (url_norm@1): /blog, never /blog/ unless the site keeps trailing slashes. */
function prefix(value: unknown, i: number, site: { lowercase: boolean; keepSlash: boolean }): string {
  if (typeof value !== "string") throw invalid(`prefixes[${i}] must be a path, such as /blog.`);
  let path = value.trim();
  if (!path.startsWith("/")) path = `/${path}`;
  if (/[?#\s]/.test(path) || path.length > 300) throw invalid(`prefixes[${i}] must be a path without a query, such as /blog.`);
  if (site.lowercase) path = path.toLowerCase();
  if (!site.keepSlash) path = path.replace(/\/+$/, "") || "/";
  return path;
}

/** POST /internal/site-settings/page-groups/save { userId, siteId, pageGroup: { id?, name, prefixes } } → SiteSettings. */
export function savePageGroup(body: Body) {
  const group = (body.pageGroup ?? {}) as Record<string, unknown>;
  const id = group.id == null ? undefined : uuid(group, "id");
  const name = text(group, "name", 100);
  const raw = group.prefixes;
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PREFIXES) throw invalid(`pageGroup.prefixes must list 1 to ${MAX_PREFIXES} paths.`);
  return onSite(body, EDIT, async (tx, { clientId, siteId, userId }) => {
    const options = await tx.query<{ lowercase_paths: boolean; keep_trailing_slash: boolean }>(
      "select lowercase_paths, keep_trailing_slash from core.sites where client_id = $1 and site_id = $2",
      [clientId, siteId],
    );
    const site = { lowercase: options.rows[0]!.lowercase_paths, keepSlash: options.rows[0]!.keep_trailing_slash };
    const prefixes = [...new Set((raw as unknown[]).map((v, i) => prefix(v, i, site)))];
    let groupId = id;
    try {
      if (groupId) {
        const updated = await tx.query("update core.page_groups set name = $4 where client_id = $1 and site_id = $2 and page_group_id = $3 and archived_at is null", [
          clientId,
          siteId,
          groupId,
          name,
        ]);
        if (!updated.rowCount) throw new RequestError(404, "not_found", "No such page group.");
        await tx.query("delete from core.page_group_rules where client_id = $1 and page_group_id = $2", [clientId, groupId]);
      } else {
        const { rows } = await tx.query<{ page_group_id: string }>(
          "insert into core.page_groups (client_id, site_id, name, created_by) values ($1, $2, $3, $4) returning page_group_id",
          [clientId, siteId, name, userId],
        );
        groupId = rows[0]!.page_group_id;
      }
    } catch (err) {
      if (pgCode(err) === "23505" && pgConstraint(err) === "page_groups_live_name") throw new RequestError(409, "name_taken", `There is already a page group called “${name}”.`);
      throw err;
    }
    await tx.query(
      "insert into core.page_group_rules (client_id, site_id, page_group_id, kind, value) select $1, $2, $3, 'prefix', unnest($4::text[])",
      [clientId, siteId, groupId, prefixes],
    );
  });
}

/** POST /internal/site-settings/page-groups/archive { userId, siteId, pageGroupId } → SiteSettings. */
export function archivePageGroup(body: Body) {
  const pageGroupId = uuid(body, "pageGroupId");
  return onSite(body, EDIT, async (tx, { clientId, siteId }) => {
    const { rowCount } = await tx.query(
      "update core.page_groups set archived_at = now() where client_id = $1 and site_id = $2 and page_group_id = $3 and archived_at is null",
      [clientId, siteId, pageGroupId],
    );
    if (!rowCount) throw new RequestError(404, "not_found", "No such page group.");
  });
}

export const siteSettingsRoutes: Route[] = [
  ["/internal/site-settings", getSiteSettings],
  ["/internal/site-settings/general", saveSiteGeneral],
  ["/internal/site-settings/hosts/add", addSiteHost],
  ["/internal/site-settings/hosts/archive", archiveSiteHost],
  ["/internal/site-settings/hosts/primary", setPrimaryHost],
  ["/internal/site-settings/markets", saveMarkets],
  ["/internal/site-settings/page-groups/save", savePageGroup],
  ["/internal/site-settings/page-groups/archive", archivePageGroup],
];
