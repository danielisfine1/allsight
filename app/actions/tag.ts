"use server";

import { refresh } from "next/cache";
import { createTag, updateTag, verifyTag } from "@/lib/data/tag";
import type { TagMode, TagVerify } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { attempt, siteAccess, type ActionResult, type SiteRef } from "./access";

// The tracking tag (beta; W5-H): create it, choose its mode, switch it off or
// on (owners and admins: the server says so for other roles), and "Verify"
// (anyone who can see the site: it only reads whether the test hit arrived).

const MODES: readonly TagMode[] = ["cookieless", "consent"];

/** What the server refused (a role that can't, a tag that doesn't exist yet), as the page's message. */
async function refused<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status < 500 && error.status !== 401) return { ok: false, error: error.message };
    throw error;
  }
}

export async function createSiteTag(ref: SiteRef, mode: TagMode): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    if (!MODES.includes(mode)) return { ok: false as const, error: "Choose cookieless or consent mode." };
    return refused(async () => {
      await createTag(userId, site.id, mode);
      refresh();
      return { ok: true as const };
    });
  });
}

export async function changeSiteTag(ref: SiteRef, change: { mode?: TagMode; enabled?: boolean }): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    if (change.mode !== undefined && !MODES.includes(change.mode)) return { ok: false as const, error: "Choose cookieless or consent mode." };
    if (change.enabled !== undefined && typeof change.enabled !== "boolean") return { ok: false as const, error: "Switch the tag on or off." };
    return refused(async () => {
      await updateTag(userId, site.id, { mode: change.mode, enabled: change.enabled });
      refresh();
      return { ok: true as const };
    });
  });
}

export async function checkSiteTag(ref: SiteRef, code: string): Promise<ActionResult<{ result: TagVerify }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref, false);
    if (!/^[0-9A-Za-z]{6,32}$/.test(code)) return { ok: false as const, error: "Start the check again." };
    return refused(async () => ({ ok: true as const, result: await verifyTag(userId, site.id, code) }));
  });
}
