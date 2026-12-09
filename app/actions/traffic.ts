"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { connectGa4Property, disconnectGa4, setPrimaryTrafficSource, startGa4Connect, syncGa4Now } from "@/lib/data/traffic";
import type { TrafficSourceId } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { attempt, siteAccess, type ActionResult, type SiteRef } from "./access";

// Traffic (W5-D): the site's primary traffic source, and the GA4 connection
// (Google OAuth: the browser goes to Google with the URL the server made;
// the code comes back through app/api/oauth/google/callback). Tokens never
// pass through here.

/** What the server refused (a role that can't, a source with nothing), as the form's message. */
async function refused<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status < 500 && error.status !== 401) return { ok: false, error: error.message };
    if (error instanceof ServerError && (error.code === "timeout" || error.code === "provider_unavailable")) return { ok: false, error: `${error.message} Try again in a minute.` };
    throw error;
  }
}

export async function chooseTrafficSource(ref: SiteRef, source: TrafficSourceId | null): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      await setPrimaryTrafficSource(userId, { siteId: site.id, source });
      refresh();
      return { ok: true as const };
    });
  });
}

/** Sends the browser to Google's consent screen; on a refusal, says why. */
export async function connectGa4(ref: SiteRef): Promise<ActionResult> {
  const result = await attempt(async (): Promise<ActionResult<{ url: string }>> => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => ({ ok: true as const, url: (await startGa4Connect(userId, { siteId: site.id })).url }));
  });
  if (!result.ok) return result;
  redirect(result.url);
}

export async function pickGa4Property(ref: SiteRef, grantId: string, propertyId: string): Promise<ActionResult> {
  const result = await attempt(async (): Promise<ActionResult<{ base: string }>> => {
    const { userId, site, base } = await siteAccess(ref);
    if (!/^properties\/\d{1,20}$/.test(propertyId)) return { ok: false, error: "Pick a property from the list." };
    return refused(async () => {
      await connectGa4Property(userId, { siteId: site.id, grantId, propertyId });
      return { ok: true as const, base };
    });
  });
  if (!result.ok) return result;
  redirect(`${result.base}/setup/sources/ga4`);
}

export async function disconnectGa4Action(ref: SiteRef): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      await disconnectGa4(userId, { siteId: site.id });
      refresh();
      return { ok: true as const };
    });
  });
}

export async function syncGa4(ref: SiteRef): Promise<ActionResult<{ queued: boolean }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      const { queued } = await syncGa4Now(userId, { siteId: site.id });
      refresh();
      return { ok: true as const, queued };
    });
  });
}
