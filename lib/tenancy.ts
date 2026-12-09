import "server-only";
import { callServer } from "./server";

// Organizations, clients and sites, from the server (server/src/routes/orgs.ts
// and sites.ts). Server code only, after checking the session: pass the
// signed-in user's id, and the server answers with what that user may see.
// Errors are ServerErrors (lib/server.ts): 404 not_found for anything the user
// can't see, 403 forbidden when their role isn't enough, 409 slug_taken or
// host_taken, 400 invalid_input (or a url_norm code such as invalid_url).

export type OrgRole = "owner" | "admin" | "specialist" | "viewer";
export type Role = OrgRole | "client_viewer";

export type Organization = {
  id: string;
  slug: string;
  name: string;
  defaultTimezone: string;
  /** false: a direct business, whose one client is hidden. */
  managesClients: boolean;
  createdAt: string;
  role: OrgRole;
};

export type Client = {
  id: string;
  organizationId: string;
  slug: string;
  name: string;
  /** The hidden client of a direct business. */
  isDefault: boolean;
  createdAt: string;
  role: Role;
};

export type SiteSummary = {
  id: string;
  clientId: string;
  organizationId: string;
  name: string;
  /** The site's URL segment in the app: /[org]/[primaryHost]. */
  primaryHost: string;
  timezone: string;
};

export type SiteHost = { host: string; isPrimary: boolean; mergeIntoPrimary: boolean };

export type Site = SiteSummary & {
  hosts: SiteHost[];
  lowercasePaths: boolean;
  keepTrailingSlash: boolean;
  createdAt: string;
  role: Role;
};

/** Creates an organization owned by userId; a direct business (managesClients false, the default) also gets its hidden client. */
export function createOrganization(
  userId: string,
  input: { name: string; slug: string; timezone?: string; managesClients?: boolean },
) {
  return callServer<{ organization: Organization; client: Client | null }>("/internal/orgs/create", { userId, ...input });
}

/** Every organization, client and live site the user can see, as flat lists that point at their parents. */
export function listOrganizations(userId: string) {
  return callServer<{ organizations: Organization[]; clients: Client[]; sites: SiteSummary[] }>("/internal/orgs/list", {
    userId,
  });
}

/** Adds a client to an organization (owner or admin). */
export function createClient(userId: string, input: { organizationId: string; name: string; slug: string }) {
  return callServer<{ client: Client }>("/internal/clients/create", { userId, ...input });
}

/**
 * Adds a site to a client (owner or admin). Its www twin merges into the
 * primary host unless mergeWww is false; extra hosts stay separate unless
 * they say mergeIntoPrimary. The timezone defaults to the organization's.
 */
export function createSite(
  userId: string,
  input: {
    clientId: string;
    primaryHost: string;
    name?: string;
    timezone?: string;
    hosts?: (string | { host: string; mergeIntoPrimary?: boolean })[];
    mergeWww?: boolean;
    lowercasePaths?: boolean;
    keepTrailingSlash?: boolean;
  },
) {
  return callServer<{ site: Site }>("/internal/sites/create", { userId, ...input });
}

/** A live site, by id or by any of its hosts (so /[org]/[host] can find it). */
export function getSite(userId: string, by: { siteId: string } | { host: string }) {
  return callServer<{ site: Site }>("/internal/sites/get", { userId, ...by });
}
