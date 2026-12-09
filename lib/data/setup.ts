import "server-only";
import { callServer, ServerError } from "@/lib/server";
import { getScope, getCapabilities } from ".";
import { demo, isDemoSite, nameOf } from "./demo";
import * as fx from "./fixtures/setup";
import type {
  BrandInput,
  Checklist,
  CloudflareTokenCheck,
  Connection,
  Engine,
  IngestKey,
  LogCollection,
  Organization,
  OrganizationInput,
  Site,
  SiteInput,
  VerifyResult,
} from "./types";

// Setup and onboarding (02 F1–F5, 09 §2–§3): connections and their health,
// the checklist, connecting Cloudflare with a pasted API token (D19), the
// site's server logs (D20, D23: ingest keys, the collector's health, verify
// installation), and creating an organization and a site. Tokens and keys go
// to the server, which checks them and keeps them encrypted; a key comes back
// once, when it is made, and a token only as its last four characters.
// Demo sites (DEMO_DATA=1) answer from the fixtures; organizations and sites
// are always made on the server.
//
//   getConnections         POST /internal/setup/connections             (contract-for-backend §8 Connection)
//   getChecklist           POST /internal/setup/checklist               (09 §2.1)
//   checkCloudflareToken   POST /internal/setup/cloudflare/check        (token → permissions, zones; nothing stored)
//   connectCloudflare      POST /internal/setup/cloudflare/connect      (token + zone → connection; history import starts)
//   isSlugAvailable        POST /internal/setup/slug-available          (F1 live check)
//   createOrganization     POST /internal/orgs/create
//   isHostAvailable        POST /internal/setup/host-available
//   createSite             POST /internal/setup/sites/create
//   saveBrand              POST /internal/setup/brand                   (brand names and competitors)
//   getLogCollection       POST /internal/setup/logs                    (keys, the collector's health, the cPanel archive)
//   createIngestKey        POST /internal/ingest/keys/create            (the key, shown this once)
//   revokeIngestKey        POST /internal/ingest/keys/revoke
//   verifyInstallation     POST /internal/setup/logs/verify             (BD widget or @allsight/next)

export async function getConnections(userId: string, request: { siteId: string; base: string }): Promise<Connection[]> {
  if (!isDemoSite(request.siteId)) return callServer<Connection[]>("/internal/setup/connections", { userId, ...request });
  return fx.connections(demo(request.siteId), request.base);
}

export async function getChecklist(userId: string, request: { siteId: string; base: string }): Promise<Checklist> {
  if (!isDemoSite(request.siteId)) return callServer<Checklist>("/internal/setup/checklist", { userId, ...request });
  return fx.checklist(demo(request.siteId), request.base);
}

export async function checkCloudflareToken(userId: string, request: { siteId: string; token: string }): Promise<CloudflareTokenCheck> {
  if (isDemoSite(request.siteId)) return fx.checkCloudflareToken(demo(request.siteId), request.token);
  try {
    return await callServer<CloudflareTokenCheck>("/internal/setup/cloudflare/check", { userId, ...request });
  } catch (err) {
    if (err instanceof ServerError && err.status === 400) return { ok: false, reason: "auth", message: err.message };
    throw err;
  }
}

export async function connectCloudflare(
  userId: string,
  request: { siteId: string; token: string; zoneId: string },
): Promise<{ ok: true; replaced?: boolean } | { ok: false; message: string }> {
  if (isDemoSite(request.siteId)) {
    const ctx = demo(request.siteId);
    const check = fx.checkCloudflareToken(ctx, request.token);
    if (!check.ok) return { ok: false, message: check.message };
    if (!check.permissions.analyticsRead) return { ok: false, message: "This token can't read analytics. Add Zone · Analytics · Read to it in Cloudflare, then paste it again." };
    return fx.connectCloudflare(ctx, check, request.zoneId, nameOf(userId)) ? { ok: true } : { ok: false, message: "That zone isn't one this token can see. Pick one from the list." };
  }
  try {
    const { replaced } = await callServer<{ replaced: boolean }>("/internal/setup/cloudflare/connect", { userId, ...request });
    return { ok: true, replaced };
  } catch (err) {
    // What Cloudflare or the checks said (a missing permission, the wrong zone, a rejected token), for the form.
    if (err instanceof ServerError && err.status !== 401 && err.status < 500) return { ok: false, message: err.message };
    throw err;
  }
}

export async function isSlugAvailable(userId: string, slug: string): Promise<boolean> {
  try {
    return (await callServer<{ available: boolean }>("/internal/setup/slug-available", { userId, slug })).available;
  } catch (err) {
    // A slug the server's rules refuse isn't available.
    if (err instanceof ServerError && err.status === 400) return false;
    throw err;
  }
}

/** A new organization owned by the user; a direct business gets its hidden client (D2). */
export async function createOrganization(userId: string, input: OrganizationInput): Promise<Organization> {
  const { organization, client } = await callServer<{
    organization: { id: string; slug: string; name: string };
    client: { id: string; organizationId: string; slug: string; name: string } | null;
  }>("/internal/orgs/create", { userId, name: input.name, slug: input.slug, timezone: input.timezone, managesClients: input.agency });
  return {
    id: organization.id,
    slug: organization.slug,
    name: organization.name,
    role: "owner",
    clients: client ? [{ id: client.id, organizationId: client.organizationId, slug: client.slug, name: client.name, implicit: true, sites: [] }] : [],
  };
}

export async function isHostAvailable(userId: string, host: string): Promise<boolean> {
  try {
    return (await callServer<{ available: boolean }>("/internal/setup/host-available", { userId, host })).available;
  } catch (err) {
    if (err instanceof ServerError && err.status === 400) return false;
    throw err;
  }
}

/** Adds a site to an organization the user owns or administers; null when they can't. Other refusals (a host taken meanwhile) are ServerErrors. */
export async function createSite(userId: string, request: { orgSlug: string; site: SiteInput }): Promise<Site | null> {
  try {
    return await callServer<Site>("/internal/setup/sites/create", {
      userId,
      orgSlug: request.orgSlug,
      primaryHost: request.site.primaryHost,
      hosts: request.site.hosts,
      timezone: request.site.timezone,
      ...(request.site.clientName ? { clientName: request.site.clientName } : {}),
    });
  } catch (err) {
    if (err instanceof ServerError && (err.status === 403 || err.status === 404)) return null;
    throw err;
  }
}

export async function saveBrand(userId: string, request: { siteId: string; brand: BrandInput }): Promise<void> {
  if (isDemoSite(request.siteId)) {
    demo(request.siteId);
    return fx.saveBrand(request.siteId, request.brand);
  }
  await callServer("/internal/setup/brand", { userId, siteId: request.siteId, brands: request.brand.brands, competitors: request.brand.competitors });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether this user may add sites to an organization: its owner or an admin. Demo organizations take none. */
export async function canAddSite(userId: string, orgSlug: string): Promise<boolean> {
  const org = (await getScope(userId)).organizations.find((o) => o.slug === orgSlug && UUID.test(o.id));
  return !!org && (org.role === "owner" || org.role === "admin");
}

/** True when the user belongs to no real organization yet, so "/" starts onboarding (02 F1). Demo tenants don't count. */
export async function needsOnboarding(userId: string): Promise<boolean> {
  return !(await getScope(userId)).organizations.some((o) => UUID.test(o.id));
}

/** The default timezone a new site inherits from its organization. */
export async function organizationTimezone(userId: string, orgId: string): Promise<string | null> {
  if (!UUID.test(orgId)) return null;
  const { organizations } = await callServer<{ organizations: { id: string; defaultTimezone: string }[] }>("/internal/orgs/list", { userId });
  return organizations.find((o) => o.id === orgId)?.defaultTimezone ?? null;
}

/** The engines a site's prompts run on by default (active ones, not the paid add-ons; Gemini and the rest are shown greyed, D3). */
export async function runnableEngines(userId: string, siteId: string): Promise<Engine[]> {
  return (await getCapabilities(userId, siteId)).engines.filter((e) => e.status === "active" && !e.addOn);
}

// ---- Server logs (D20, D23) ----

/** The site's collector: its keys, health, last day's events and the cPanel archive. Null for a demo site, which has none. */
export async function getLogCollection(userId: string, siteId: string): Promise<LogCollection | null> {
  if (isDemoSite(siteId)) return null;
  return callServer<LogCollection>("/internal/setup/logs", { userId, siteId });
}

/** A new ingest key for the site: `secret` is the key itself, shown this once and never again. */
export async function createIngestKey(userId: string, request: { siteId: string; label?: string }): Promise<{ key: IngestKey; secret: string }> {
  return callServer<{ key: IngestKey; secret: string }>("/internal/ingest/keys/create", { userId, siteId: request.siteId, ...(request.label ? { label: request.label } : {}) });
}

/** Revokes a key: the collector refuses it within a minute. */
export async function revokeIngestKey(userId: string, request: { keyId: string }): Promise<IngestKey> {
  return (await callServer<{ key: IngestKey }>("/internal/ingest/keys/revoke", { userId, keyId: request.keyId })).key;
}

/** "Verify installation": the BD widget's status and test event, or @allsight/next's last test event. */
export async function verifyInstallation(userId: string, request: { siteId: string; collector: "bd-widget" | "allsight-next" }): Promise<VerifyResult> {
  // Two calls to the site's widget (up to 8 s each) and a wait for the test event: longer than a read.
  return callServer<VerifyResult>("/internal/setup/logs/verify", { userId, ...request }, { timeoutMs: 45_000 });
}
