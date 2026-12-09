import "server-only";
import { checklist } from "./fixtures/setup";
import { detectedOf } from "./fixtures/decisions";
import type { Ctx } from "./fixtures/common";
import { demoProfileOf } from "./fixtures/sites";
import { contextFor, organizationsFor } from "./fixtures/tenants";
import type { Organization, Site } from "./types";

// Demo mode (DEMO_DATA=1 in .env, off by default): the fixture tenants
// (./fixtures) appear next to the user's real organizations, every page of
// theirs labelled "Demo data" (09 §2.2). Their sites have ids that aren't
// uuids ("s_bakery"), so each lib/data function sends a demo site's request
// here and everything else to the server. Changes made on a demo site live in
// this process's memory (./fixtures/store.ts) and reset on restart.

export const DEMO_DATA = process.env.DEMO_DATA === "1";

/** A fixture site, when demo mode is on. */
export function isDemoSite(siteId: string): boolean {
  return DEMO_DATA && demoProfileOf(siteId) !== undefined;
}

export class NotFoundError extends Error {}

/** A demo site's fixture context (the server's tenant check, for fixtures: every signed-in user sees the demo tenants). */
export function demo(siteId: string): Ctx {
  const ctx = isDemoSite(siteId) ? contextFor(siteId) : null;
  if (!ctx) throw new NotFoundError(`No demo site ${siteId}.`);
  return ctx;
}

const names = new Map<string, string>();

/** The fixtures learn who a userId is from the session, for "logged by" on demo decisions and prompts. */
export function identify(userId: string, name: string): void {
  if (DEMO_DATA) names.set(userId, name);
}

export function nameOf(userId: string): string {
  return names.get(userId) ?? "You";
}

/** Setup progress and changes to review, for the sidebar's badges on a demo site. */
function withProgress(site: Site): Site {
  const ctx = contextFor(site.id);
  if (!ctx) return site;
  const { counts } = checklist(ctx, "");
  const done = counts.required.done + counts.recommended.done;
  const total = counts.required.total + counts.recommended.total;
  return {
    ...site,
    onboarding: { done, total },
    decisionsToReview: detectedOf(ctx).filter((c) => c.status === "to_review").length,
    healthNote: site.health === "setup" ? `Setup ${done} of ${total}` : site.healthNote,
  };
}

/** The demo organizations, named as demo data in the switcher; none when demo mode is off. */
export function demoOrganizations(userId: string): Organization[] {
  if (!DEMO_DATA) return [];
  return organizationsFor(userId)
    .filter((org) => org.clients.some((c) => c.sites.some((s) => isDemoSite(s.id))))
    .map((org) => ({
      ...org,
      name: `${org.name} (demo data)`,
      clients: org.clients.map((client) => ({ ...client, sites: client.sites.filter((s) => isDemoSite(s.id)).map(withProgress) })),
    }));
}
