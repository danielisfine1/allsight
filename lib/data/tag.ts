import "server-only";
import { callServer } from "@/lib/server";
import { isDemoSite } from "./demo";
import type { TagMode, TagSetup, TagVerify } from "./types";

// The tracking tag (beta; D5, W5-H): the site's public tag id and mode, its
// health (last hit, the last day's counts, 14 days of hits), hostnames that
// aren't the site's, what it has measured, and "Verify" (did the test hit
// arrive?). Owners and admins create it, change its mode and switch it off.
// Demo sites have none.
//
//   getTagSetup   POST /internal/tag/get       { siteId } → TagSetup
//   createTag     POST /internal/tag/create    { siteId, mode? } → TagSetup
//   updateTag     POST /internal/tag/settings  { siteId, mode?, enabled? } → TagSetup
//   verifyTag     POST /internal/tag/verify    { siteId, code } → TagVerify

export async function getTagSetup(userId: string, siteId: string): Promise<TagSetup | null> {
  if (isDemoSite(siteId)) return null;
  return callServer<TagSetup>("/internal/tag/get", { userId, siteId });
}

export async function createTag(userId: string, siteId: string, mode: TagMode): Promise<TagSetup> {
  return callServer<TagSetup>("/internal/tag/create", { userId, siteId, mode });
}

export async function updateTag(userId: string, siteId: string, change: { mode?: TagMode; enabled?: boolean }): Promise<TagSetup> {
  return callServer<TagSetup>("/internal/tag/settings", { userId, siteId, ...change });
}

export async function verifyTag(userId: string, siteId: string, code: string): Promise<TagVerify> {
  return callServer<TagVerify>("/internal/tag/verify", { userId, siteId, code });
}
