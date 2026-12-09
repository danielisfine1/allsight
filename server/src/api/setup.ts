// Setup and onboarding (09 §2–§3, 02 F1–F5): connections, the checklist,
// organizations and sites: lib/data/setup.ts. Each endpoint answers in the
// UI's types (contract.ts):
//
//   POST /internal/setup/connections        { userId, siteId, base } → Connection[]
//   POST /internal/setup/checklist          { userId, siteId, base } → Checklist
//   POST /internal/setup/cloudflare/check   { userId, siteId, token } → CloudflareTokenCheck (nothing stored)
//   POST /internal/setup/cloudflare/connect { userId, siteId, token, zoneId } → { replaced }, the backfill queued
//   POST /internal/setup/slug-available     { userId, slug } → { available }
//   POST /internal/setup/host-available     { userId, host } → { available }
//   POST /internal/setup/sites/create       { userId, orgSlug, primaryHost, hosts?, timezone?, clientName? } → Site
//   POST /internal/setup/brand              { userId, siteId, brands, competitors } → { saved }
//   POST /internal/setup/logs               { userId, siteId } → LogCollection
//   POST /internal/setup/logs/verify        { userId, siteId, collector? } → VerifyResult
//
// `base` is the site's path in the web app ("/[org]/[host]"), for the links
// in checklist items and problems. Ingest keys are made and revoked through
// /internal/ingest/keys/create and /revoke, whose answers are IngestKeys.
// An organization's slug and a site's host are unique across tenants, so
// their live checks ask two SECURITY DEFINER functions that answer yes or no
// and nothing about whose they are (migrations/…_availability.sql).

import { saveProfile } from "../answers/profile.ts";
import { collectorEndpoint } from "../config.ts";
import { connectZone, inspectPastedToken } from "../connections/cloudflare.ts";
import { invalid, optionalText, pgCode, pgConstraint, RequestError, slug, text, timezone, uuid, type Body, type Route } from "../http.ts";
import { ingestStatus, verifyInstallation } from "../ingest/status.ts";
import { RESERVED_SLUGS } from "../routes/orgs.ts";
import { hostTaken, insertSite, siteHosts } from "../routes/sites.ts";
import { EDIT, inTenant, loadAccess, MANAGE, newIds, READ, requireOrganization, withTenant } from "../tenant.ts";
import { normalizeHost } from "../url-norm.ts";
import { buildChecklist } from "./checklist.ts";
import { connectionsFor } from "./connections.ts";
import type { Checklist, CloudflareTokenCheck, Connection, LogCollection, Site, SourceState, VerifyResult } from "./contract.ts";
import { scopeSite } from "./scope.ts";
import { siteInfo, sourceStatuses } from "./sources.ts";
import { requireEntitled } from "../entitlements.ts";

/** The site's path in the web app, for links: "/acme/bakery.com" ("" when the caller has none). */
function basePath(body: Body): string {
  const value = body.base ?? "";
  if (typeof value !== "string" || value.length > 300 || (value && !/^\/[^\s?#]*$/.test(value))) throw invalid('base must be the site\'s path, such as "/acme/bakery.com".');
  return value.replace(/\/+$/, "");
}

async function connections(body: Body): Promise<Connection[]> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const base = basePath(body);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId, access }) => {
    const site = await siteInfo(tx, clientId!, siteId);
    const masked = access.clients.get(clientId!)?.role === "client_viewer";
    return connectionsFor(tx, site, await sourceStatuses(tx, site), masked, base);
  }, { snapshot: true });
}

async function checklist(body: Body): Promise<Checklist> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const base = basePath(body);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const site = await siteInfo(tx, clientId!, siteId);
    return buildChecklist(tx, site, await sourceStatuses(tx, site), base);
  }, { snapshot: true });
}

const cloudflareCheck = (body: Body): Promise<CloudflareTokenCheck> =>
  inspectPastedToken({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId"), token: body.token });

async function cloudflareConnect(body: Body) {
  const zoneId = body.zoneId;
  if (typeof zoneId !== "string" || !/^[0-9a-f]{32}$/.test(zoneId)) throw invalid("zoneId must be a Cloudflare zone id (32 hex characters).");
  const { replaced } = await connectZone({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId"), token: body.token, zoneId });
  return { replaced };
}

// Onboarding ---------------------------------------------------------------------

async function slugAvailable(body: Body) {
  uuid(body, "userId");
  const value = slug(body, "slug");
  if (RESERVED_SLUGS.has(value)) return { available: false };
  const taken = await inTenant({ organizationIds: [], clientIds: [] }, async (tx) => {
    const { rows } = await tx.query<{ taken: boolean }>("select core.organization_slug_taken($1) as taken", [value]);
    return rows[0]!.taken;
  });
  return { available: !taken };
}

/** The hosts, of those given, that a live site already has. */
async function takenHosts(hosts: string[]): Promise<string[]> {
  return inTenant({ organizationIds: [], clientIds: [] }, async (tx) => {
    const { rows } = await tx.query<{ host: string }>("select h as host from unnest($1::text[]) h where core.site_host_taken(h)", [hosts]);
    return rows.map((r) => r.host);
  });
}

async function hostAvailable(body: Body) {
  uuid(body, "userId");
  // A site takes its www twin too (routes/sites.ts siteHosts), so both must be free.
  const host = normalizeHost(text(body, "host", 300));
  const twin = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  return { available: !(await takenHosts([host, twin])).length };
}

/** A client's URL slug from its name: "Bakery & Co." → "bakery-and-co". */
export function slugify(name: string): string {
  const value = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44)
    .replace(/-+$/, "");
  return value || "client";
}

/**
 * Adds a site to an organization the user owns or administers, by its slug
 * (the URL the add-site wizard is on). A direct business's site goes to its
 * hidden client; an agency names the client: an existing one by name, or a
 * new one, made in the same transaction as the site.
 */
async function createSite(body: Body): Promise<Site> {
  const userId = uuid(body, "userId");
  const orgSlug = slug(body, "orgSlug");
  const primaryHost = normalizeHost(text(body, "primaryHost", 300));
  const siteTimezone = body.timezone == null ? undefined : timezone(body, "timezone");
  const hosts = siteHosts(primaryHost, body.hosts, true);
  const clientName = optionalText(body, "clientName", 100);

  const access = await loadAccess(userId);
  const staff = [...access.organizations.keys()];
  const org = staff.length
    ? await inTenant({ organizationIds: staff, clientIds: [] }, async (tx) => {
        const { rows } = await tx.query<{ organization_id: string; manages_clients: boolean }>(
          "select organization_id, manages_clients from core.organizations where organization_id = any($1) and slug = $2 and archived_at is null",
          [staff, orgSlug],
        );
        return rows[0];
      })
    : undefined;
  if (!org) throw new RequestError(404, "not_found", "No such organization, or you don't have access to it.");
  const organizationId = org.organization_id;
  requireOrganization(access, organizationId, MANAGE);

  const taken = await takenHosts(hosts.map((h) => h.host));
  if (taken.length) throw new RequestError(409, "host_taken", `${taken[0]} is already monitored in AllSight.`);

  const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
  const clients = await inTenant({ organizationIds: [organizationId], clientIds: visible }, async (tx) => {
    const { rows } = await tx.query<{ client_id: string; slug: string; name: string; is_default: boolean }>(
      "select client_id, slug, name, is_default from core.clients where organization_id = $1 and client_id = any($2) and archived_at is null",
      [organizationId, visible],
    );
    return rows;
  });
  let clientId: string;
  let newClient: { slug: string; name: string } | null = null;
  if (!org.manages_clients) {
    const own = clients.find((c) => c.is_default);
    if (!own) throw new RequestError(409, "no_client", "This organization has no client to add the site to.");
    clientId = own.client_id;
  } else {
    if (!clientName) throw invalid("clientName is required: an agency names the client a website belongs to.");
    const existing = clients.find((c) => !c.is_default && c.name.toLowerCase() === clientName.toLowerCase());
    if (existing) clientId = existing.client_id;
    else {
      [clientId] = (await newIds(1)) as [string];
      const base = slugify(clientName);
      const used = new Set(clients.map((c) => c.slug));
      let candidate = base;
      for (let n = 2; used.has(candidate); n++) candidate = `${base}-${n}`;
      newClient = { slug: candidate, name: clientName };
    }
  }

  const ordered = [...hosts].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.host.localeCompare(b.host)).map((h) => h.host);
  try {
    return await inTenant({ organizationIds: [organizationId], clientIds: [clientId] }, async (tx) => {
      if (newClient) {
        await requireEntitled(tx, "client", { clientId });
        await tx.query("insert into core.clients (client_id, organization_id, slug, name) values ($1, $2, $3, $4)", [
          clientId,
          organizationId,
          newClient.slug,
          newClient.name,
        ]);
      }
      const siteId = await insertSite(tx, { clientId, organizationId, name: primaryHost, timezone: siteTimezone, hosts });
      return scopeSite(tx, clientId, siteId, ordered);
    });
  } catch (err) {
    // A client the user can't see (listed access) already has that slug.
    if (pgCode(err) === "23505" && pgConstraint(err) === "clients_organization_id_slug_key") {
      throw new RequestError(409, "slug_taken", `A client named like "${clientName}" already exists in this organization: use its exact name.`);
    }
    throw hostTaken(err);
  }
}

const apex = (host: string) => host.replace(/^www\./, "");

function names(body: Body, field: string, max: number): string[] {
  const value = body[field];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== "string" || !v.trim() || v.trim().length > 100)) {
    throw invalid(`${field} must be a list of up to ${max} names of 1–100 characters.`);
  }
  return [...new Set((value as string[]).map((v) => v.trim()))];
}

/**
 * The brand step (02 F2 step 3): the names answers are matched against, as
 * one brand (its first name, the others as aliases, the site's domain) and
 * the competitors to watch, by name and domain: a new version of the site's
 * analysis profile (answers/profile.ts).
 */
async function saveBrand(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const brands = names(body, "brands", 10);
  if (!brands.length) throw invalid("brands needs at least one name.");
  const competitors = body.competitors ?? [];
  if (!Array.isArray(competitors) || competitors.length > 30) throw invalid("competitors must be a list of up to 30 { name, domain }.");
  const primary = await withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => (await siteInfo(tx, clientId!, siteId)).primaryHost);
  await saveProfile({
    userId,
    siteId,
    brands: [{ name: brands[0], aliases: brands.slice(1), domains: [apex(primary)] }],
    competitors: (competitors as Array<{ name?: unknown; domain?: unknown }>).map((c) => ({ name: c?.name, domains: [c?.domain] })),
  });
  return { saved: true };
}

// Server logs ------------------------------------------------------------------

async function logs(body: Body): Promise<LogCollection> {
  const status = await ingestStatus({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId") });
  const a = status.archive;
  // Dates become ISO strings on the wire, which is what the UI's types say.
  return JSON.parse(
    JSON.stringify({
      collector: status.collector,
      keys: status.keys,
      last24h: status.last24h as LogCollection["last24h"],
      archive: a ? { status: a.status as SourceState, note: a.statusNote, host: a.host, lastPullAt: a.lastPullAt, files: a.files } : null,
      endpoint: collectorEndpoint(),
      canManage: MANAGE.includes(status.role),
      canVerify: EDIT.includes(status.role),
    }),
  ) as LogCollection;
}

async function verify(body: Body): Promise<VerifyResult> {
  const collector = body.collector ?? undefined;
  if (collector !== undefined && collector !== "bd-widget" && collector !== "allsight-next") throw invalid('collector is "bd-widget" or "allsight-next".');
  // Under the web app's 15-second call limit: the widget's two calls, then a few seconds for the test event.
  const r = await verifyInstallation({ userId: uuid(body, "userId"), siteId: uuid(body, "siteId"), collector, waitMs: 5_000 });
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  return {
    collector: r.collector,
    widget: r.widget
      ? { reachable: r.widget.reachable, httpStatus: r.widget.httpStatus, name: r.widget.name, version: r.widget.version, checks: r.widget.checks, error: r.widget.error }
      : null,
    test: { requested: r.test.requested, arrived: r.test.arrived, arrivedAt: iso(r.test.arrivedAt), error: ("error" in r.test ? r.test.error : null) ?? null },
    ok: r.test.arrived,
    note: r.note,
  };
}

export const setupRoutes: Route[] = [
  ["/internal/setup/connections", connections],
  ["/internal/setup/checklist", checklist],
  ["/internal/setup/cloudflare/check", cloudflareCheck],
  ["/internal/setup/cloudflare/connect", cloudflareConnect],
  ["/internal/setup/slug-available", slugAvailable],
  ["/internal/setup/host-available", hostAvailable],
  ["/internal/setup/sites/create", createSite],
  ["/internal/setup/brand", saveBrand],
  ["/internal/setup/logs", logs],
  ["/internal/setup/logs/verify", verify],
];
