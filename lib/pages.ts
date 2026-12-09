import "server-only";
import { callServer } from "./server";

// A site's pages, from the server (server/src/routes/pages.ts). A page is one
// normalized URL on a site (url_norm@1). Server code only, after checking the
// session; errors are ServerErrors (lib/server.ts), as in lib/tenancy.ts.

export type PageKind = "document" | "asset" | "feed" | "robots" | "sitemap" | "llms_txt" | "api";

export type Page = {
  /** A bigint, as a string. */
  id: string;
  siteId: string;
  /** The normalized URL: host + path, no scheme. */
  url: string;
  host: string;
  path: string;
  kind: PageKind;
  firstSeenAt: string;
  /** Which source saw it first: logs, cloudflare, tag, …, decision or user. */
  firstSeenSource: string;
  normVersion: string;
};

/**
 * The page for a URL a user typed, created if no source has seen it yet.
 * The URL may be "/path" (on the primary host), "host/path" or a full URL;
 * one that isn't on the site fails with code not_on_site.
 */
export function upsertPage(userId: string, input: { siteId: string; url: string; source?: "user" | "decision" }) {
  return callServer<{ page: Page; created: boolean; variant: string }>("/internal/pages/upsert", { userId, ...input });
}

/** A site's pages in id order. Pass next back as after for the following page; null means the end. */
export function listPages(
  userId: string,
  input: { siteId: string; limit?: number; after?: string; pathPrefix?: string },
) {
  return callServer<{ pages: Page[]; next: string | null }>("/internal/pages/list", { userId, ...input });
}
