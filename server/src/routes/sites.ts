// Sites and their hosts: /internal/sites/create, /internal/sites/get

import {
  invalid,
  optionalBoolean,
  optionalText,
  pgCode,
  pgConstraint,
  RequestError,
  text,
  timezone,
  uuid,
  type Body,
} from "../http.ts";
import { MANAGE, withTenant, type Access, type Tx } from "../tenant.ts";
import { normalizeHost, type SiteHost } from "../url-norm.ts";
import { requireEntitled } from "../entitlements.ts";

const MAX_HOSTS = 20;

/** An owner or admin adds a site to a client: its primary host, other hosts, timezone and url_norm options. */
export async function createSite(body: Body) {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  const primaryHost = normalizeHost(text(body, "primaryHost", 300));
  const name = optionalText(body, "name") ?? primaryHost;
  const siteTimezone = body.timezone == null ? undefined : timezone(body, "timezone");
  const hosts = siteHosts(primaryHost, body.hosts, optionalBoolean(body, "mergeWww") ?? true);
  const lowercasePaths = optionalBoolean(body, "lowercasePaths") ?? false;
  const keepTrailingSlash = optionalBoolean(body, "keepTrailingSlash") ?? false;

  try {
    return await withTenant(userId, { clientId, roles: MANAGE }, async (tx, { access, organizationId }) => {
      const siteId = await insertSite(tx, { clientId, organizationId: organizationId!, name, timezone: siteTimezone, hosts, lowercasePaths, keepTrailingSlash });
      return { site: (await readSite(tx, siteId, access))! };
    });
  } catch (err) {
    throw hostTaken(err);
  }
}

/** A site's insert and its hosts', in the caller's tenant transaction. Days start at midnight in the organization's zone unless the site says otherwise. */
export async function insertSite(
  tx: Tx,
  site: { clientId: string; organizationId: string; name: string; timezone?: string; hosts: SiteHost[]; lowercasePaths?: boolean; keepTrailingSlash?: boolean },
): Promise<string> {
  const tz =
    site.timezone ??
    (await tx.query<{ default_timezone: string }>("select default_timezone from core.organizations where organization_id = $1", [site.organizationId])).rows[0]
      ?.default_timezone ??
    "UTC";
  await requireEntitled(tx, "site", { clientId: site.clientId });
  const { rows } = await tx.query<{ site_id: string }>(
    `insert into core.sites (client_id, name, timezone, lowercase_paths, keep_trailing_slash)
     values ($1, $2, $3, $4, $5)
     returning site_id`,
    [site.clientId, site.name, tz, site.lowercasePaths ?? false, site.keepTrailingSlash ?? false],
  );
  const siteId = rows[0]!.site_id;
  await tx.query(
    `insert into core.site_hosts (client_id, site_id, host, is_primary, merge_into_primary)
     select $1, $2, h.host, h.is_primary, h.merge_into_primary
       from unnest($3::text[], $4::boolean[], $5::boolean[]) as h(host, is_primary, merge_into_primary)`,
    [site.clientId, siteId, site.hosts.map((h) => h.host), site.hosts.map((h) => h.isPrimary), site.hosts.map((h) => h.mergeIntoPrimary)],
  );
  return siteId;
}

/** A host another live site has (BR7) as a 409 host_taken, naming only the host. */
export function hostTaken(err: unknown): unknown {
  if (pgCode(err) === "23505" && pgConstraint(err) === "site_hosts_live_host") {
    const detail = (err as { detail?: string }).detail ?? "";
    const host = /\(host\)=\(([^)]+)\)/.exec(detail)?.[1];
    return new RequestError(409, "host_taken", `${host ?? "One of these hosts"} already belongs to a site.`);
  }
  return err;
}

/**
 * The primary host, its www twin (merged into it unless mergeWww is false:
 * example.com ↔ www.example.com), and the extra hosts given, which stay
 * separate unless they say mergeIntoPrimary.
 */
export function siteHosts(primary: string, input: unknown, mergeWww: boolean): SiteHost[] {
  const hosts = new Map<string, SiteHost>([[primary, { host: primary, isPrimary: true, mergeIntoPrimary: false }]]);
  const twin = primary.startsWith("www.") ? primary.slice(4) : `www.${primary}`;
  if (mergeWww && twin.includes(".")) hosts.set(twin, { host: twin, isPrimary: false, mergeIntoPrimary: true });

  if (input === undefined || input === null) return [...hosts.values()];
  if (!Array.isArray(input) || input.length > MAX_HOSTS) {
    throw invalid(`hosts must be a list of up to ${MAX_HOSTS} hosts: "blog.example.com" or { host, mergeIntoPrimary }.`);
  }
  for (const item of input as unknown[]) {
    const entry: { host?: unknown; mergeIntoPrimary?: unknown } =
      typeof item === "string" ? { host: item } : typeof item === "object" && item !== null ? item : {};
    if (typeof entry.host !== "string") throw invalid("Each of hosts needs a host.");
    if (entry.mergeIntoPrimary !== undefined && typeof entry.mergeIntoPrimary !== "boolean") {
      throw invalid("mergeIntoPrimary must be true or false.");
    }
    const host = normalizeHost(entry.host);
    if (host === primary) continue;
    hosts.set(host, { host, isPrimary: false, mergeIntoPrimary: entry.mergeIntoPrimary ?? false });
  }
  return [...hosts.values()];
}

/** A live site the user can see, by id or by any of its hosts. */
export async function getSite(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = body.siteId == null ? undefined : uuid(body, "siteId");
  const host = body.host == null ? undefined : normalizeHost(text(body, "host", 300));
  if (!siteId === !host) throw invalid("Give either siteId or host.");

  return withTenant(userId, { all: true }, async (tx, { access }) => {
    const clientIds = [...access.clients.keys()];
    const { rows } = await tx.query<{ site_id: string }>(
      siteId
        ? "select site_id from core.sites where client_id = any($1) and site_id = $2 and archived_at is null"
        : "select site_id from core.site_hosts where client_id = any($1) and host = $2 and archived_at is null",
      [clientIds, siteId ?? host],
    );
    const site = rows[0] && (await readSite(tx, rows[0].site_id, access));
    if (!site) throw new RequestError(404, "not_found", "No such site, or you don't have access to it.");
    return { site };
  });
}

async function readSite(tx: Tx, siteId: string, access: Access) {
  const { rows } = await tx.query<{
    client_id: string;
    name: string;
    timezone: string;
    lowercase_paths: boolean;
    keep_trailing_slash: boolean;
    created_at: Date;
    host: string;
    is_primary: boolean;
    merge_into_primary: boolean;
  }>(
    `select s.client_id, s.name, s.timezone, s.lowercase_paths, s.keep_trailing_slash, s.created_at,
            h.host, h.is_primary, h.merge_into_primary
       from core.sites s
       join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.archived_at is null
      where s.site_id = $1 and s.archived_at is null
      order by h.is_primary desc, h.host`,
    [siteId],
  );
  const first = rows[0];
  const client = first && access.clients.get(first.client_id);
  if (!first || !client) return undefined;
  return {
    id: siteId,
    clientId: first.client_id,
    organizationId: client.organizationId,
    name: first.name,
    primaryHost: rows.find((r) => r.is_primary)?.host ?? first.host,
    hosts: rows.map((r) => ({ host: r.host, isPrimary: r.is_primary, mergeIntoPrimary: r.merge_into_primary })),
    timezone: first.timezone,
    lowercasePaths: first.lowercase_paths,
    keepTrailingSlash: first.keep_trailing_slash,
    createdAt: first.created_at,
    role: client.role,
  };
}
