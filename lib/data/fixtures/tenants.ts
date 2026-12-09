// Finds a site's profile, whether it's a demo tenant (./sites.ts) or a site
// added through onboarding (the store). An onboarded site's state follows the
// clock: Cloudflare's 31 days of history import over about twenty seconds,
// and the first prompt runs land within a minute of creating the prompts.

import { diffDays, todayIn } from "@/lib/dates";
import type { Organization } from "../types";
import type { Ctx } from "./common";
import { ORGANIZATIONS, demoProfileOf, type SiteProfile } from "./sites";
import { store, type CreatedSite } from "./store";

/** How long the fixture takes to "import" Cloudflare's history. */
export const IMPORT_MS = 20_000;
/** Cloudflare GraphQL keeps at least 31 days on every plan (contract §10). */
export const HISTORY_DAYS = 31;
/** The first runs start 3 s after the prompts are made and take 6 s (runs.ts). */
const FIRST_RUN_MS = 9_000;

export function profileOf(siteId: string, now: Date = new Date()): SiteProfile | undefined {
  const demo = demoProfileOf(siteId);
  if (demo) return demo;
  const created = store.sites.get(siteId);
  return created ? derive(created, now) : undefined;
}

export function contextFor(siteId: string, now: Date = new Date()): Ctx | null {
  const profile = profileOf(siteId, now);
  return profile ? { profile, today: todayIn(profile.site.timezone, now), now } : null;
}

/** Importing history: progress 0–1, or null when done or not connected. */
export function importProgress(created: CreatedSite, now: Date): number | null {
  if (!created.cloudflare) return null;
  const elapsed = now.getTime() - created.cloudflare.connectedAt;
  return elapsed >= IMPORT_MS ? null : Math.max(0.02, elapsed / IMPORT_MS);
}

function derive(created: CreatedSite, now: Date): SiteProfile {
  const base = created.profile;
  const tz = base.site.timezone;
  const today = todayIn(tz, now);
  const daysSince = (ms: number) => diffDays(todayIn(tz, new Date(ms)), today);
  const minutesSince = (ms: number) => Math.max(1, Math.round((now.getTime() - ms) / 60_000));
  const sources: SiteProfile["sources"] = { ga4: { status: "not_connected" } };

  const cf = created.cloudflare;
  if (!cf) sources.logs = { status: "not_connected" };
  else {
    const progress = importProgress(created, now);
    sources.logs =
      progress !== null
        ? { status: "awaiting_first_data", historyFrom: 0, note: `Importing ${HISTORY_DAYS} days of history from Cloudflare… ${Math.round(progress * 100)} %` }
        : { status: "healthy", historyFrom: HISTORY_DAYS + daysSince(cf.connectedAt), lastDataMinutes: Math.min(minutesSince(cf.connectedAt), 3) };
  }

  const prompts = store.prompts.get(base.site.id) ?? [];
  const first = prompts.length ? Math.min(...prompts.map((p) => Date.parse(p.createdAt))) : null;
  if (first === null) sources.prompt_runs = { status: "not_connected" };
  else if (now.getTime() < first + FIRST_RUN_MS) {
    sources.prompt_runs = { status: "awaiting_first_data", historyFrom: daysSince(first), note: "Your first answers are being collected." };
  } else sources.prompt_runs = { status: "healthy", historyFrom: daysSince(first), lastDataMinutes: minutesSince(first + FIRST_RUN_MS) % 1440 };

  sources.site_fetch = { status: "healthy", historyFrom: daysSince(created.createdAt), lastDataMinutes: Math.min(minutesSince(created.createdAt), 600) };

  const since = first === null ? 0 : daysSince(first);
  return {
    ...base,
    sources,
    answers:
      first === null
        ? {}
        : {
            openai: { mention: 0.38, citation: 0.14, since },
            anthropic: { mention: 0.33, citation: 0.12, since },
            perplexity: { mention: 0.28, citation: 0.18, since },
          },
  };
}

/** The organizations a user may see: theirs first, then the demo tenants every fixture user sees. */
export function organizationsFor(userId: string): Organization[] {
  const own = store.orgs.filter((o) => o.ownerId === userId).map((o) => o.org);
  return [...own, ...ORGANIZATIONS].map((org) => ({
    ...org,
    clients: org.clients.map((client) => ({
      ...client,
      sites: client.sites.length ? client.sites : [...store.sites.values()].filter((s) => s.profile.site.clientId === client.id).map((s) => s.profile.site),
    })),
  }));
}

/** An organization the user made (only those take new sites while the answers are fixtures). */
export function ownOrganization(userId: string, slug: string): Organization | undefined {
  return store.orgs.find((o) => o.ownerId === userId && o.org.slug === slug)?.org;
}

export function ownsAnOrganization(userId: string): boolean {
  return store.orgs.some((o) => o.ownerId === userId);
}

export function orgTimezone(orgId: string): string | undefined {
  return store.orgs.find((o) => o.org.id === orgId)?.timezone;
}

export function takenSlugs(): string[] {
  return [...ORGANIZATIONS.map((o) => o.slug), ...store.orgs.map((o) => o.org.slug)];
}

export function takenHosts(): string[] {
  const demo = ORGANIZATIONS.flatMap((o) => o.clients.flatMap((c) => c.sites.flatMap((s) => s.hosts)));
  return [...demo, ...[...store.sites.values()].flatMap((s) => s.profile.site.hosts)];
}
