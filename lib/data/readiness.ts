import "server-only";
import { callServer, ServerError } from "@/lib/server";
import { demo, isDemoSite } from "./demo";
import { demoPageScore, demoReadiness } from "./fixtures/readiness";
import type { PageScore, ReadinessReport } from "./types";

// AI Readiness (D21): the site's report, a page's structure score, and the
// two things a user can ask for: check now, and watch a page
// (server/src/api/readiness.ts). A demo site's answers come from the
// fixtures (./demo.ts); asking a demo site to check or watch changes nothing.
//
//   getReadiness        POST /internal/readiness/report
//   getPageScore        POST /internal/readiness/page      (null when the page isn't the site's)
//   checkReadinessNow   POST /internal/readiness/check-now
//   watchPage           POST /internal/readiness/watch     (by page id, or a path or URL on the site)

export async function getReadiness(userId: string, request: { siteId: string }): Promise<ReadinessReport> {
  if (!isDemoSite(request.siteId)) return callServer<ReadinessReport>("/internal/readiness/report", { userId, ...request });
  return demoReadiness(demo(request.siteId));
}

export async function getPageScore(userId: string, request: { siteId: string; pageId: string }): Promise<PageScore | null> {
  if (!isDemoSite(request.siteId)) {
    try {
      return await callServer<PageScore>("/internal/readiness/page", { userId, ...request });
    } catch (err) {
      if (err instanceof ServerError && err.status === 404) return null;
      throw err;
    }
  }
  return demoPageScore(demo(request.siteId), request.pageId);
}

export async function checkReadinessNow(userId: string, request: { siteId: string }): Promise<{ queued: boolean; note: string }> {
  if (!isDemoSite(request.siteId)) return callServer<{ queued: boolean; note: string }>("/internal/readiness/check-now", { userId, ...request });
  return { queued: false, note: "Demo data: a demo site isn't fetched." };
}

export async function watchPage(userId: string, request: { siteId: string; watched: boolean } & ({ pageId: string } | { url: string })): Promise<PageScore> {
  if (!isDemoSite(request.siteId)) return callServer<PageScore>("/internal/readiness/watch", { userId, ...request });
  const ctx = demo(request.siteId);
  const score = demoPageScore(ctx, "pageId" in request ? request.pageId : "p_home");
  if (!score) throw new ServerError(404, "not_found", "No such page on this demo site.");
  return score;
}
