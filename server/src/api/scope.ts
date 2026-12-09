// lib/data getScope and getCapabilities: what the signed-in user may see
// (organizations → clients → sites, for the switcher) and what one site can
// show right now (sources, engines, setup progress, prompts).
//
// Site health, from its sources: setup until a source or a prompt exists;
// critical when a connection's credentials stopped working; warning while
// backfilling, stale, or out of AI budget; healthy otherwise.
//
// Setup progress is the checklist's (checklist.ts): required and recommended
// steps done, so the sidebar badge and the setup page always agree.

import { RequestError, uuid, type Body } from "../http.ts";
import { ENGINES } from "../engine/engines.ts";
import { ENGINE_ROWS } from "../reference.ts";
import { inTenant, READ, withTenant, type Tx } from "../tenant.ts";
import { buildChecklist, setupCounts } from "./checklist.ts";
import type { Engine, Organization, PlatformId, Role, Scope, Site, SiteCapabilities, SiteHealth } from "./contract.ts";
import { isUiPlatform } from "./platforms.ts";
import { siteInfo, sourceStatuses, type Statuses } from "./sources.ts";
import { blockedPlatforms, toReviewCount } from "../readiness/access.ts";
import { robotsView } from "../sitefetch/snapshots.ts";

function healthOf(statuses: Statuses): { health: SiteHealth; note: string } {
  const cf = statuses.cloudflare;
  const runs = statuses.prompt_runs;
  const logs = statuses.logs;
  if (cf.status === "not_connected" && logs.status === "not_connected" && runs.status === "not_connected") {
    return { health: "setup", note: "Connect your server logs or Cloudflare, and add prompts, to start." };
  }
  // Server logs, when connected, are the site's crawler source (api/sources.ts crawlerSource).
  if (["reauth_required", "token_expired"].includes(logs.status)) return { health: "critical", note: logs.note ?? "The cPanel archive pull stopped working." };
  if (logs.status === "stale" || logs.status === "provider_error") return { health: "warning", note: logs.note ?? "Server logs are late." };
  if (logs.status === "awaiting_first_data" && cf.status === "not_connected") return { health: "warning", note: logs.note ?? "Waiting for the collector's first event." };
  if (["token_expired", "reauth_required", "insufficient_scope"].includes(cf.status)) {
    return { health: "critical", note: cf.note ?? "Cloudflare access stopped working: reconnect it." };
  }
  if (runs.status === "provider_error") return { health: "critical", note: runs.note ?? "Prompts can't run." };
  if (cf.status === "backfilling" || cf.status === "connecting") return { health: "warning", note: cf.note ?? "Cloudflare is still connecting." };
  if (cf.status === "stale" || cf.status === "provider_error" || cf.status === "rate_limited") return { health: "warning", note: cf.note ?? "Cloudflare data is late." };
  if (runs.status === "budget_exhausted") return { health: "warning", note: runs.note ?? "The AI budget is used up." };
  if (cf.status === "not_connected" && logs.status === "not_connected") {
    return { health: "warning", note: "Connect your server logs or Cloudflare to see which pages AI crawlers fetch." };
  }
  if (runs.status === "not_connected") return { health: "warning", note: "Add prompts to test how AI assistants answer about you." };
  return { health: "healthy", note: "All connected sources are up to date." };
}

/** One site as the switcher shows it: its hosts (primary first), health and setup progress. */
export async function scopeSite(tx: Tx, clientId: string, siteId: string, hosts: string[], now = new Date()): Promise<Site> {
  const info = await siteInfo(tx, clientId, siteId, now);
  const statuses = await sourceStatuses(tx, info, now);
  const setup = setupCounts(await buildChecklist(tx, info, statuses, ""));
  const { health, note } = healthOf(statuses);
  return {
    id: siteId,
    clientId,
    primaryHost: info.primaryHost,
    hosts,
    timezone: info.timezone,
    health,
    healthNote: note,
    onboarding: { done: setup.done, total: setup.total },
    // robots.txt changes AllSight detected, waiting for a yes or no.
    decisionsToReview: await toReviewCount(tx, info),
  };
}

/** POST /internal/scope { userId } → Scope. */
export async function getScope(body: Body): Promise<Scope> {
  const userId = uuid(body, "userId");
  const now = new Date();
  return withTenant(userId, { all: true }, async (tx, { access }) => {
    const clientIds = [...access.clients.keys()];
    const { rows: clients } = await tx.query<{ client_id: string; organization_id: string; slug: string; name: string; is_default: boolean }>(
      `select client_id, organization_id, slug, name, is_default from core.clients
        where client_id = any($1) and archived_at is null order by is_default desc, name`,
      [clientIds],
    );
    const { rows: sites } = await tx.query<{ site_id: string; client_id: string; hosts: string[]; primary_host: string }>(
      `select s.site_id, s.client_id,
              array_agg(h.host order by h.is_primary desc, h.host) as hosts,
              (array_agg(h.host) filter (where h.is_primary))[1] as primary_host
         from core.sites s
         join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.archived_at is null
        where s.client_id = any($1) and s.archived_at is null
        group by s.site_id, s.client_id
        order by primary_host`,
      [clientIds],
    );
    const bySite = new Map<string, Site>();
    for (const s of sites) bySite.set(s.site_id, await scopeSite(tx, s.client_id, s.site_id, s.hosts, now));

    // Staff see their organizations; a client's own users (client_viewer) see
    // the organization only as the home of their client: its name and slug.
    const organizationIds = [...new Set(clients.map((c) => c.organization_id))];
    const staff = organizationIds.filter((id) => access.organizations.has(id));
    const outside = organizationIds.filter((id) => !access.organizations.has(id));
    const readOrgs = (tx2: Tx, ids: string[]) =>
      tx2.query<{ organization_id: string; slug: string; name: string }>(
        "select organization_id, slug, name from core.organizations where organization_id = any($1) and archived_at is null order by name",
        [ids],
      );
    const orgRows = [...(await readOrgs(tx, staff)).rows];
    if (outside.length) orgRows.push(...(await inTenant({ organizationIds: outside, clientIds: [] }, (tx2) => readOrgs(tx2, outside))).rows);
    // Staff of an organization with no clients yet still see it.
    for (const id of access.organizations.keys()) {
      if (!orgRows.some((o) => o.organization_id === id)) orgRows.push(...(await readOrgs(tx, [id])).rows);
    }

    const organizations: Organization[] = orgRows.map((o) => ({
      id: o.organization_id,
      slug: o.slug,
      name: o.name,
      role: (access.organizations.get(o.organization_id) ?? "client_viewer") as Role,
      clients: clients
        .filter((c) => c.organization_id === o.organization_id)
        .map((c) => ({
          id: c.client_id,
          organizationId: c.organization_id,
          slug: c.slug,
          name: c.name,
          implicit: c.is_default,
          sites: sites.filter((s) => s.client_id === c.client_id).map((s) => bySite.get(s.site_id)!),
        })),
    }));
    organizations.sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
    return { organizations };
  }, { snapshot: true });
}

/** The engines a site can show: the ones we run, and the ones we can't, with why (D3). */
function engines(): Engine[] {
  return ENGINE_ROWS.filter((e) => e.status !== "retired" && (e.status !== "active" || ENGINES[e.id]) && isUiPlatform(e.platform)).map((e) => ({
    id: e.id,
    platform: e.platform as PlatformId,
    label: e.label,
    status: e.status as Engine["status"],
    ...(e.note ? { note: e.note } : {}),
    ...(ENGINES[e.id]?.spec.addOn ? { addOn: true } : {}),
  }));
}

/** POST /internal/sites/capabilities { userId, siteId } → SiteCapabilities. */
export async function getCapabilities(body: Body): Promise<SiteCapabilities> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const now = new Date();
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    if (!clientId) throw new RequestError(404, "not_found", "No such site.");
    const site = await siteInfo(tx, clientId, siteId, now);
    const statuses = await sourceStatuses(tx, site, now);
    const { rows } = await tx.query<{ active: number; done: number; total: number }>(
      `select (select count(*)::int from core.prompts where client_id = $1 and site_id = $2 and status = 'active') as active,
              count(*) filter (where r.status in ('succeeded', 'incomplete', 'failed'))::int as done,
              count(*)::int as total
         from core.runs r
        where r.client_id = $1 and r.site_id = $2 and (r.scheduled_for at time zone $3)::date = $4::date`,
      [clientId, siteId, site.timezone, site.today],
    );
    return {
      siteId,
      sources: [statuses.cloudflare, statuses.logs, statuses.prompt_runs, statuses.ga4, statuses.site_fetch],
      engines: engines(),
      setup: setupCounts(await buildChecklist(tx, site, statuses, "")),
      prompts: { active: rows[0]!.active, runsToday: { done: rows[0]!.done, total: rows[0]!.total } },
      // Platforms the robots.txt in force blocks on every page.
      blocked: blockedPlatforms(await robotsView(tx, site)),
    };
  }, { snapshot: true });
}
