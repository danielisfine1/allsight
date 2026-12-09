import "server-only";
import type { IsoDate } from "@/lib/dates";
import { callServer, ServerError } from "@/lib/server";
import { demo, isDemoSite } from "./demo";
import { decisionRow, decisionsOf, isSiteWide, touchesPath } from "./fixtures/decisions";
import { sourceStatus } from "./fixtures/generate";
import { pageByIdOrPath, pageProfile, queryPages } from "./fixtures/pages";
import type { Filter, PageProfile, PagesQuery, PagesResult } from "./types";

// Pages (product principle 3): the explorer's rows and one page's AI profile
// (server/src/api/pages.ts).
//
//   getPages     POST /internal/pages/query     (contract-for-backend §6A.1)
//   getPage      POST /internal/pages/profile   (§6A.2; null when the page isn't the site's)
//   findPageId   POST /internal/pages/find      (03 §4.1: a typed path redirects to the id)

export async function getPages(userId: string, request: PagesQuery): Promise<PagesResult> {
  if (!isDemoSite(request.siteId)) return callServer<PagesResult>("/internal/pages/query", { userId, ...request });
  const ctx = demo(request.siteId);
  const decisions = decisionsOf(ctx).filter((d) => d.status !== "planned");
  const { rows, folders, total, segments } = queryPages(ctx, request, (path) => touchesPath(decisions, path).length);
  return {
    rows,
    folders,
    total,
    segments,
    sources: [sourceStatus(ctx, "logs"), sourceStatus(ctx, "prompt_runs"), sourceStatus(ctx, "ga4"), sourceStatus(ctx, "site_fetch")],
  };
}

export async function getPage(
  userId: string,
  request: { siteId: string; pageId: string; range: { from: IsoDate; to: IsoDate }; compare: { from: IsoDate; to: IsoDate } | null; filters: Filter[] },
): Promise<PageProfile | null> {
  if (!isDemoSite(request.siteId)) {
    try {
      return await callServer<PageProfile>("/internal/pages/profile", { userId, ...request });
    } catch (err) {
      if (err instanceof ServerError && err.status === 404) return null;
      throw err;
    }
  }
  const ctx = demo(request.siteId);
  const profile = pageProfile(ctx, request.pageId, request.range, request.compare, request.filters);
  if (!profile) return null;
  // Decisions that name the page or its folder, then site-wide ones (they touch every page).
  const decisions = decisionsOf(ctx).filter((d) => d.status !== "planned");
  const named = touchesPath(decisions, profile.page.path);
  const siteWide = decisions.filter((d) => isSiteWide(d) && !named.includes(d));
  return {
    ...profile,
    decisions: [...named, ...siteWide].map((d) => decisionRow(ctx, d)),
    sources: [sourceStatus(ctx, "logs"), sourceStatus(ctx, "site_fetch"), sourceStatus(ctx, "prompt_runs"), sourceStatus(ctx, "ga4")],
  };
}

export async function findPageId(userId: string, request: { siteId: string; url: string }): Promise<string | null> {
  if (!isDemoSite(request.siteId)) return (await callServer<{ pageId: string | null }>("/internal/pages/find", { userId, ...request })).pageId;
  const ctx = demo(request.siteId);
  let path = request.url.trim();
  try {
    if (/^https?:\/\//.test(path)) path = new URL(path).pathname;
  } catch {
    return null;
  }
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return pageByIdOrPath(ctx, path)?.id ?? null;
}
