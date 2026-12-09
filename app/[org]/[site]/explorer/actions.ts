"use server";

import { refresh } from "next/cache";
import { attempt, siteAccess, type ActionResult, type SiteRef } from "@/app/actions/access";
import { deleteView, getExplorerRows, getExplorerValues, saveView } from "@/lib/data/explorer";
import type { ExplorerDimension, ExplorerRows, ExplorerRowsQuery, FacetValue, SavedView, SavedViewInput } from "@/lib/data/types";
import { ServerError } from "@/lib/server";

// The Explorer's calls from the browser (W5-F): a filter's values and the
// rows behind a point, read for anyone who can see the site; saving and
// deleting views for owners, admins and specialists (the server checks the
// role too, and who owns the view).

/** What the server refused (a view that isn't yours, a bad cursor) as a message. */
async function refused<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status < 500 && error.status !== 401) return { ok: false, error: error.message };
    throw error;
  }
}

export async function loadValues(
  ref: SiteRef,
  request: { dim: ExplorerDimension; from: string; to: string; crawlerSource?: "logs" | "cloudflare" },
): Promise<ActionResult<{ values: FacetValue[] }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref, false);
    return refused(async () => ({ ok: true as const, values: await getExplorerValues(userId, { siteId: site.id, ...request }) }));
  });
}

export async function loadRows(ref: SiteRef, request: Omit<ExplorerRowsQuery, "siteId">): Promise<ActionResult<{ rows: ExplorerRows }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref, false);
    return refused(async () => ({ ok: true as const, rows: await getExplorerRows(userId, { ...request, siteId: site.id }) }));
  });
}

export async function saveExplorerView(ref: SiteRef, view: SavedViewInput): Promise<ActionResult<{ view: SavedView }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    if (!view.name.trim() || view.name.length > 100) return { ok: false, error: "Give the view a name (up to 100 characters)." };
    return refused(async () => {
      const saved = await saveView(userId, { siteId: site.id, view });
      refresh();
      return { ok: true as const, view: saved };
    });
  });
}

export async function deleteExplorerView(ref: SiteRef, viewId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      await deleteView(userId, { siteId: site.id, viewId });
      refresh();
      return { ok: true as const };
    });
  });
}
