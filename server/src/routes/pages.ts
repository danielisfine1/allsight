// A site's pages: /internal/pages/upsert, /internal/pages/list

import { invalid, optionalLimit, optionalText, RequestError, text, uuid, type Body } from "../http.ts";
import { ensurePage, listPages, siteRules } from "../pages.ts";
import { EDIT, READ, withTenant } from "../tenant.ts";

/** The page for a URL a user typed (by hand or in a decision), created the first time it's seen. */
export async function upsertPage(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const url = text(body, "url", 8000);
  const source = body.source ?? "user";
  if (source !== "user" && source !== "decision") throw invalid('source must be "user" or "decision".');

  return withTenant(userId, { siteId, roles: EDIT }, async (tx) => {
    const site = await siteRules(tx, siteId);
    if (!site) throw new RequestError(404, "not_found", "No such site, or you don't have access to it.");
    const { page, created, normalized } = await ensurePage(tx, site, absolute(url, site.primaryHost), source);
    return { page, created, variant: normalized.raw };
  });
}

/**
 * What people type: "/blog/post" is on the site's primary host,
 * "example.com/blog/post" is https; a full URL is taken as it is.
 */
export function absolute(input: string, primaryHost: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("/")) return `https://${primaryHost}${trimmed}`;
  // A scheme (https:, mailto:) but not a port (example.com:8080).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^[a-z]+:(?!\d)/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/** A site's pages in id order: { pages, next }; pass next back as after for the following page. */
export async function listSitePages(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const limit = optionalLimit(body, "limit", 100, 500);
  const after = body.after == null ? undefined : String(body.after);
  if (after !== undefined && !/^[0-9]{1,18}$/.test(after)) throw invalid("after must be a page id from next.");
  const pathPrefix = optionalText(body, "pathPrefix", 2048);
  if (pathPrefix !== undefined && !pathPrefix.startsWith("/")) throw invalid("pathPrefix must start with /.");

  return withTenant(userId, { siteId, roles: READ }, (tx, { clientId }) =>
    listPages(tx, { clientId: clientId!, siteId }, { limit, after, pathPrefix }),
  );
}
