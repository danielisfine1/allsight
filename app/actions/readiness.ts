"use server";

import { refresh } from "next/cache";
import { checkReadinessNow, watchPage } from "@/lib/data/readiness";
import type { PageScore } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { attempt, siteAccess, type ActionResult, type SiteRef } from "./access";

// AI Readiness (D21): "Check now" and the pages picked for structure scores.
// Owners, admins and specialists only (the server checks the role too).

/** What the server refused (a URL off the site, the watch limit) as the form's message. */
async function refused<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status < 500 && error.status !== 401) return { ok: false, error: error.message };
    throw error;
  }
}

export async function checkNow(ref: SiteRef): Promise<ActionResult<{ queued: boolean; note: string }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      const result = await checkReadinessNow(userId, { siteId: site.id });
      refresh();
      return { ok: true as const, ...result };
    });
  });
}

export async function setWatched(ref: SiteRef, target: { pageId: string } | { url: string }, watched: boolean): Promise<ActionResult<{ score: PageScore }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    if ("url" in target && (!target.url.trim() || target.url.length > 2000)) return { ok: false, error: "Type a path such as /pricing, or a full URL on this site." };
    return refused(async () => {
      const score = await watchPage(userId, { siteId: site.id, watched, ...target });
      refresh();
      return { ok: true as const, score };
    });
  });
}
