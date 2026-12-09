// Analysis profiles (04 §5.2, §18 X3): what an answer is scored against, as
// an immutable, versioned snapshot of the site's hosts, its brands and the
// tracked competitors (engine/extract/profile.ts). A save writes a new
// version; a run is scored against the version current when it is analysed
// (BR12), and its facts say which.
//
// Until the editable brand and competitor tables exist (a later wave), the
// snapshot is where they are kept: /internal/sites/profile saves one. A site
// nobody has set up gets a default: the brand is the site's name (or its
// host's first label) and its primary domain.

import type { AnalysisProfile, Alias, TrackedEntity } from "../engine/extract/profile.ts";
import { invalid, RequestError, uuid, type Body } from "../http.ts";
import { EDIT, READ, withTenant, type Tx } from "../tenant.ts";

export type StoredProfile = { id: string; version: number; profile: AnalysisProfile; createdAt: Date; isDefault: boolean };

type SiteFacts = { name: string; hosts: string[]; primaryHost: string };

async function siteFacts(tx: Tx, clientId: string, siteId: string): Promise<SiteFacts> {
  const { rows } = await tx.query<{ name: string; host: string; is_primary: boolean }>(
    `select s.name, h.host, h.is_primary from core.sites s
       join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.archived_at is null
      where s.client_id = $1 and s.site_id = $2`,
    [clientId, siteId],
  );
  if (!rows[0]) throw new RequestError(404, "not_found", "No such site, or you don't have access to it.");
  return { name: rows[0].name, hosts: rows.map((r) => r.host), primaryHost: rows.find((r) => r.is_primary)?.host ?? rows[0].host };
}

const apex = (host: string) => host.replace(/^www\./, "");

/** The profile a site gets before anyone sets one up. */
export function defaultProfile(site: SiteFacts): Omit<AnalysisProfile, "id"> {
  const domain = apex(site.primaryHost);
  const label = domain.split(".")[0] ?? domain;
  const name = site.name && site.name !== site.primaryHost && site.name !== domain ? site.name : label.charAt(0).toUpperCase() + label.slice(1);
  return { siteHosts: site.hosts, brands: [{ id: "brand", name, aliases: [], domains: [domain] }], competitors: [] };
}

function stored(row: { analysis_profile_id: string; version: number; snapshot: Omit<AnalysisProfile, "id">; created_by: string | null; created_at: Date }): StoredProfile {
  return {
    id: row.analysis_profile_id,
    version: row.version,
    profile: { ...row.snapshot, id: row.analysis_profile_id },
    createdAt: row.created_at,
    isDefault: row.created_by === null,
  };
}

/** The site's current profile, creating the default the first time one is needed. */
export async function currentProfile(tx: Tx, clientId: string, siteId: string): Promise<StoredProfile> {
  const found = await tx.query(
    `select analysis_profile_id, version, snapshot, created_by, created_at from core.analysis_profiles
      where client_id = $1 and site_id = $2 order by version desc limit 1`,
    [clientId, siteId],
  );
  if (found.rows[0]) return stored(found.rows[0]);
  const snapshot = defaultProfile(await siteFacts(tx, clientId, siteId));
  const { rows } = await tx.query(
    `insert into core.analysis_profiles (client_id, site_id, version, snapshot)
     values ($1, $2, 1, $3)
     on conflict (client_id, site_id, version) do nothing
     returning analysis_profile_id, version, snapshot, created_by, created_at`,
    [clientId, siteId, snapshot],
  );
  // A concurrent first use made it: read theirs.
  return rows[0] ? stored(rows[0]) : currentProfile(tx, clientId, siteId);
}

// Input --------------------------------------------------------------------

function list(value: unknown, field: string, max: number): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) throw invalid(`${field} must be a list of at most ${max}.`);
  return value;
}

function words(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 100) throw invalid(`${field} must be 1–100 characters.`);
  return value.trim();
}

function entity(value: unknown, field: string, id: string): TrackedEntity {
  if (!value || typeof value !== "object") throw invalid(`${field} must be an object: { name, aliases?, domains? }.`);
  const v = value as Record<string, unknown>;
  const aliases = list(v.aliases, `${field}.aliases`, 20).map((a, i): Alias => {
    if (typeof a === "string") return { text: words(a, `${field}.aliases[${i}]`) };
    const o = (a ?? {}) as Record<string, unknown>;
    return {
      text: words(o.text, `${field}.aliases[${i}].text`),
      ...(o.exactCase === true ? { exactCase: true } : {}),
      ...(o.ambiguous === true ? { ambiguous: true } : {}),
      ...(o.allowPlural === true ? { allowPlural: true } : {}),
    };
  });
  const domains = list(v.domains, `${field}.domains`, 10).map((d, i) => {
    const domain = words(d, `${field}.domains[${i}]`).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw invalid(`${field}.domains[${i}] must be a domain, such as acme.com.`);
    return apex(domain);
  });
  return { id, name: words(v.name, `${field}.name`), aliases, domains };
}

/** Saves a new version of a site's profile: { brands: [{ name, aliases, domains }], competitors: [...] }. */
export async function saveProfile(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const brands = list(body.brands, "brands", 10).map((b, i) => entity(b, `brands[${i}]`, `brand-${i + 1}`));
  const competitors = list(body.competitors, "competitors", 30).map((c, i) => entity(c, `competitors[${i}]`, `competitor-${i + 1}`));
  if (!brands.length) throw invalid("brands needs at least one brand.");

  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const site = await siteFacts(tx, clientId!, siteId);
    // BR8: a competitor's domain isn't one of the site's own.
    const own = new Set(site.hosts.map(apex));
    for (const c of competitors) {
      const clash = c.domains.find((d) => own.has(d));
      if (clash) throw invalid(`${clash} is this site's own domain, not a competitor's.`);
    }
    const snapshot = { siteHosts: site.hosts, brands, competitors };
    const { rows } = await tx.query(
      `insert into core.analysis_profiles (client_id, site_id, version, snapshot, created_by)
       select $1, $2, coalesce(max(version), 0) + 1, $3, $4 from core.analysis_profiles where client_id = $1 and site_id = $2
       returning analysis_profile_id, version, snapshot, created_by, created_at`,
      [clientId, siteId, snapshot, userId],
    );
    return { profile: stored(rows[0]) };
  });
}

export async function getProfile(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const found = await tx.query(
      `select analysis_profile_id, version, snapshot, created_by, created_at from core.analysis_profiles
        where client_id = $1 and site_id = $2 order by version desc limit 1`,
      [clientId, siteId],
    );
    if (found.rows[0]) return { profile: stored(found.rows[0]) };
    // Not stored until a run needs it (reads stay reads).
    const snapshot = defaultProfile(await siteFacts(tx, clientId!, siteId));
    return { profile: { id: null, version: 0, profile: { ...snapshot, id: null }, createdAt: null, isDefault: true } };
  });
}
