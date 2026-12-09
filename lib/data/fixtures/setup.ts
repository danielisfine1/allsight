// Setup: each source's connection and health (09 §3), the checklist that
// completes itself from system state (09 §2.1), the Cloudflare token check
// (the server's inspectToken in server/src/cloudflare/token.ts, simulated),
// and what onboarding creates.

import { addDays } from "@/lib/dates";
import type {
  BrandInput,
  Checklist,
  ChecklistItem,
  CloudflareTokenCheck,
  Connection,
  Organization,
  OrganizationInput,
  Site,
  SiteInput,
} from "../types";
import { formatDate } from "@/lib/format";
import { localDate, type Ctx } from "./common";
import { decisionsOf } from "./decisions";
import { ENGINES } from "./engines";
import { promptsOf } from "./prompts";
import { sourceStatus } from "./generate";
import type { SiteProfile } from "./sites";
import { changed, newId, store } from "./store";
import { HISTORY_DAYS, IMPORT_MS, importProgress } from "./tenants";

const OWNER_EMAIL: Record<string, string> = { s_bakery: "riley@acme.agency", s_florist: "riley@acme.agency", s_lawfirm: "sam@acme.agency", s_newclient: "riley@acme.agency", s_northwind: "ops@northwindcoffee.com" };

function last4Of(siteId: string): string {
  let h = 0;
  for (const c of siteId) h = (h * 33 + c.charCodeAt(0)) >>> 0;
  return h.toString(16).slice(-4);
}

export function connections(ctx: Ctx, base: string): Connection[] {
  const p = ctx.profile;
  const id = p.site.id;
  const created = store.sites.get(id);
  const logs = sourceStatus(ctx, "logs");
  const ga4 = sourceStatus(ctx, "ga4");
  const fetch = sourceStatus(ctx, "site_fetch");
  const replaced = store.tokens.get(id);
  const list: Connection[] = [];

  // Cloudflare: Logpush from the connect date, its GraphQL analytics for the 31 days before.
  const viaCloudflare = p.logsVia === "cloudflare" || !!created?.cloudflare;
  const cfAdds = "Every AI crawler request, which pages they fetch and the status codes they get, with no install. Full logs from the day you connect; Cloudflare's own analytics for the 31 days before.";
  if (!viaCloudflare) {
    list.push({ provider: "cloudflare", label: "Cloudflare", sources: ["logs", "cloudflare"], status: "not_connected", adds: cfAdds });
  } else {
    const connectedAt = created?.cloudflare ? new Date(created.cloudflare.connectedAt).toISOString() : new Date(Date.parse(`${addDays(ctx.today, -(p.sources.logs?.historyFrom ?? 0))}T09:00:00Z`)).toISOString();
    const progress = created ? importProgress(created, ctx.now) : null;
    const cred = created?.cloudflare ?? replaced;
    const conn: Connection = {
      provider: "cloudflare",
      label: "Cloudflare",
      sources: ["logs", "cloudflare"],
      status: progress !== null ? "backfilling" : logs.status,
      adds: cfAdds,
      externalProperty: created?.cloudflare?.zone ?? p.site.primaryHost,
      lastSyncAt: logs.lastSyncAt,
      dataThrough: logs.dataThrough,
      historyFrom: logs.historyFrom,
      credentials: {
        kind: cred?.kind === "account" ? "Account API token" : "User API token",
        last4: cred?.last4 ?? last4Of(id),
        scopes: ["Zone · Zone · Read", "Zone · Analytics · Read", ...(created?.cloudflare && !created.cloudflare.logsEdit ? [] : ["Zone · Logs · Edit"])],
        addedBy: cred?.addedBy ?? OWNER_EMAIL[id] ?? "riley@acme.agency",
        addedAt: replaced ? new Date(replaced.addedAt).toISOString() : connectedAt,
      },
      note: `Full crawler logs (Logpush) from ${formatDate(localDate(ctx, connectedAt), { year: true })}; the ${HISTORY_DAYS} days before come from Cloudflare's own analytics, which are sampled.`,
    };
    if (progress !== null && created?.cloudflare) {
      const total = 3_100 + (id.length * 311) % 2_000;
      conn.backfill = { progress, rows: Math.round(total * progress), etaSeconds: Math.max(1, Math.round(((1 - progress) * IMPORT_MS) / 1000)), days: HISTORY_DAYS };
    }
    if (logs.status === "stale") {
      conn.problem = {
        title: "No new log lines for 3 days",
        fix: "Cloudflare stopped delivering the log feed: the Logpush job was paused or its destination changed. Check the job under Analytics & Logs → Logpush in Cloudflare, or replace the token so AllSight can recreate it. The missing days stay marked as a gap, not zero.",
        action: { label: "Replace the token", href: `${base}/setup/sources/cloudflare` },
      };
    }
    if (logs.status === "awaiting_first_data" && progress === null) conn.note = "Connected. Waiting for the first Logpush batch (usually within an hour).";
    if (created?.cloudflare && !created.cloudflare.logsEdit) {
      conn.problem = {
        title: "Only analytics history: no full logs",
        fix: "The token can read analytics but can't create the log feed. Add Zone · Logs · Edit to the token in Cloudflare and replace it here to get every request from now on.",
        action: { label: "Replace the token", href: `${base}/setup/sources/cloudflare` },
      };
    }
    list.push(conn);
  }

  const logsAdds = "Every AI crawler request from your own server logs (combined log format, uploaded or pushed). Only needed when the site isn't on Cloudflare.";
  if (p.logsVia === "upload") {
    list.push({
      provider: "logs",
      label: "Server logs",
      sources: ["logs"],
      status: logs.status,
      adds: logsAdds,
      externalProperty: "Upload adapter · combined log format",
      lastSyncAt: logs.lastSyncAt,
      dataThrough: logs.dataThrough,
      historyFrom: logs.historyFrom,
    });
  } else {
    list.push({ provider: "logs", label: "Server logs", sources: ["logs"], status: "not_connected", adds: logsAdds, note: viaCloudflare ? "Not needed: Cloudflare sends this site's logs." : undefined });
  }

  const ga4Adds = "AI-referred visits from ChatGPT, Perplexity, Claude and others, the pages they land on and the key events they lead to, with history from day one.";
  const ga4Conn: Connection = {
    provider: "ga4",
    label: "Google Analytics 4",
    sources: ["ga4"],
    status: ga4.status,
    adds: ga4Adds,
    externalProperty: p.ga4Property,
    lastSyncAt: ga4.lastSyncAt,
    dataThrough: ga4.dataThrough,
    historyFrom: ga4.historyFrom,
  };
  if (ga4.status === "not_connected") ga4Conn.note = "The GA4 connector arrives in the next release.";
  else ga4Conn.note = "GA4 reports about two days behind and revises recent days for up to 14 days.";
  if (p.sources.ga4?.note?.includes("expires")) {
    ga4Conn.problem = {
      title: "Access expires in 3 days",
      fix: "After that, AI-referred visits stop updating. Reconnect with the Google account that owns the property; the gap fills in automatically. (Reconnecting arrives with the GA4 connector.)",
    };
  }
  list.push(ga4Conn);

  list.push({
    provider: "site_fetch",
    label: "robots.txt fetch",
    sources: ["site_fetch"],
    status: fetch.status,
    adds: "Which AI crawlers your robots.txt allows, checked every day; changes show up as detected changes.",
    externalProperty: `https://${p.site.primaryHost}/robots.txt`,
    lastSyncAt: fetch.lastSyncAt,
    dataThrough: fetch.dataThrough,
    historyFrom: fetch.historyFrom,
    note: "AllSight fetches it daily at 06:00 (site time).",
  });

  list.push({
    provider: "tag",
    label: "Tracking tag",
    sources: ["tag"],
    status: "not_connected",
    adds: "AI-referred visits measured by AllSight itself, cookieless, on every page. It can't see crawlers: they don't run JavaScript.",
    note: "Arrives as a beta at the end of Release 1.",
    beta: true,
  });
  return list;
}

export function checklist(ctx: Ctx, base: string): Checklist {
  const p = ctx.profile;
  const created = store.sites.get(p.site.id);
  const prompts = promptsOf(ctx).filter((x) => x.status === "active");
  const logs = p.sources.logs;
  const runs = p.sources.prompt_runs;
  const ga4 = p.sources.ga4;
  const brandDone = !created || created.brandSaved === true;
  const wizard = (step: string) => (created ? `/${orgSlugOf(created.profile.site.clientId) ?? ""}/new-site?site=${p.site.primaryHost}&step=${step}` : `${base}/setup`);
  const items: ChecklistItem[] = [
    {
      id: "website",
      label: "Add the website",
      level: "required",
      state: "done",
      detail: `${p.site.primaryHost}${p.site.hosts.length > 1 ? ` and ${p.site.hosts.length - 1} more hostname${p.site.hosts.length > 2 ? "s" : ""}` : ""} · days start at midnight ${p.site.timezone.replace("_", " ")}`,
      unlocks: "Everything else: data is kept per site.",
    },
    {
      id: "brand",
      label: "Name your brand",
      level: "required",
      state: brandDone && p.brand.names.length ? "done" : "todo",
      detail: p.brand.names.length ? `Answers are matched against ${p.brand.names.slice(0, 3).join(", ")}` : "Add the names people use for the business.",
      unlocks: "Mentions: whether AI answers name you.",
      action: brandDone && p.brand.names.length ? undefined : { label: "Add brand names", href: wizard("brand") },
    },
    {
      id: "prompts",
      label: "Add prompts to test",
      level: "required",
      state: !prompts.length ? "todo" : runs?.status === "awaiting_first_data" ? "waiting" : "done",
      detail: prompts.length
        ? `${prompts.length} prompt${prompts.length === 1 ? "" : "s"} · ChatGPT, Claude, Perplexity${runs?.status === "awaiting_first_data" ? " · first answers being collected" : ""}`
        : "Add the questions your customers ask AI assistants.",
      unlocks: "Mentioned and cited rates, and the full answers behind them.",
      action: { label: prompts.length ? "Open prompts" : "Add prompts", href: `${base}/answers/prompts` },
    },
    {
      id: "decisions",
      label: "Log your recent changes",
      level: "recommended",
      state: decisionsOf(ctx).length ? "done" : "todo",
      detail: decisionsOf(ctx).length ? `${decisionsOf(ctx).length} logged` : "Changes to robots.txt, content or schema in the last few months.",
      unlocks: "Markers on every chart, and before / after evidence for each change.",
      action: { label: decisionsOf(ctx).length ? "Open decisions" : "Log a change", href: `${base}/decisions` },
    },
    {
      id: "competitors",
      label: "Add competitors",
      level: "recommended",
      state: p.competitors.length ? "done" : "todo",
      detail: p.competitors.length ? p.competitors.map((c) => c.name).join(", ") : "The businesses AI answers recommend instead of you.",
      unlocks: "Who else is named in each answer, highlighted in the response inspector.",
      action: p.competitors.length ? undefined : { label: "Add competitors", href: wizard("brand") },
    },
    {
      id: "cloudflare",
      label: p.logsVia === "upload" ? "Send server logs" : "Connect Cloudflare",
      level: "recommended",
      state: !logs || logs.status === "not_connected" ? "todo" : logs.status === "awaiting_first_data" ? "waiting" : "done",
      detail:
        !logs || logs.status === "not_connected"
          ? "Paste a read-only API token; no install."
          : logs.status === "awaiting_first_data"
            ? (logs.note ?? "Waiting for the first Logpush batch.")
            : logs.status === "stale"
              ? "Connected, but no new log lines for 3 days: see Sources."
              : p.logsVia === "upload"
                ? "Upload adapter · combined log format"
                : `Zone ${p.site.primaryHost} · full logs and ${HISTORY_DAYS} days of history`,
      unlocks: "Every AI crawler request, which pages they fetch, and their status codes.",
      action: { label: !logs || logs.status === "not_connected" ? "Connect" : "View", href: `${base}/setup/sources/cloudflare` },
    },
    {
      id: "ga4",
      label: "Connect Google Analytics 4",
      level: "recommended",
      state: !ga4 || ga4.status === "not_connected" ? "todo" : "done",
      detail: !ga4 || ga4.status === "not_connected" ? "Arrives in the next release." : (ga4.note ?? `Property ${p.ga4Property ?? ""}`),
      unlocks: "AI-referred visits, landing pages and key events, with history from day one.",
      action: { label: "See sources", href: `${base}/setup/sources` },
    },
    {
      id: "logs",
      label: "Server logs",
      level: "optional",
      state: p.logsVia === "upload" ? "done" : "todo",
      detail: p.logsVia === "cloudflare" || created?.cloudflare ? "Not needed: Cloudflare sends this site's logs." : "Only if the site isn't on Cloudflare: upload or push access logs.",
      unlocks: "AI crawler requests for sites that aren't on Cloudflare.",
    },
    {
      id: "tag",
      label: "Tracking tag (beta)",
      level: "optional",
      state: "todo",
      detail: "Arrives as a beta at the end of Release 1.",
      unlocks: "AI-referred visits measured by AllSight itself, cookieless.",
    },
  ];
  const counts = { required: { done: 0, total: 0 }, recommended: { done: 0, total: 0 }, optional: { done: 0, total: 0 } };
  for (const item of items) {
    counts[item.level].total++;
    if (item.state !== "todo") counts[item.level].done++;
  }
  return { items, counts };
}

function orgSlugOf(clientId: string): string | undefined {
  return store.orgs.find((o) => o.org.clients.some((c) => c.id === clientId))?.org.slug;
}

// ---- Cloudflare token check (simulated inspectToken) ----

/**
 * Fixture behaviour, so every path can be tried: a token containing "bad" is
 * rejected, "noanalytics" lacks Analytics Read, "nologs" lacks Logs Edit,
 * "nozone" sees no zone for this site. Anything else works.
 */
export function checkCloudflareToken(ctx: Ctx, token: string): CloudflareTokenCheck {
  const t = token.trim();
  if (/bad|revoked/i.test(t)) {
    return { ok: false, reason: "auth", message: "Cloudflare rejected this token: it may have been rolled, deleted or mistyped. Create a new one and paste it here." };
  }
  const host = ctx.profile.site.primaryHost;
  const name = host.split(".")[0];
  const zones = [
    ...(/nozone/i.test(t) ? [] : [{ id: `z_${name}`, name: host, plan: ctx.profile.zonePlan ?? "pro", matches: true }]),
    { id: `z_${name}_staging`, name: `${name}-staging.dev`, plan: "free", matches: false },
    { id: "z_parked", name: "parked-domains.net", plan: "free", matches: false },
  ];
  return {
    ok: true,
    kind: t.startsWith("cfat_") ? "account" : "user",
    last4: t.slice(-4),
    permissions: { zoneRead: true, analyticsRead: !/noanalytics/i.test(t), logsEdit: !/nologs/i.test(t) },
    zones,
  };
}

export function connectCloudflare(ctx: Ctx, check: Extract<CloudflareTokenCheck, { ok: true }>, zoneId: string, by: string): boolean {
  const zone = check.zones.find((z) => z.id === zoneId);
  if (!zone || !check.permissions.analyticsRead) return false;
  const created = store.sites.get(ctx.profile.site.id);
  if (created) {
    created.cloudflare = { connectedAt: Date.now(), zone: zone.name, plan: zone.plan, last4: check.last4, kind: check.kind, logsEdit: !!check.permissions.logsEdit, addedBy: by };
    created.profile.logsVia = "cloudflare";
    created.profile.zonePlan = zone.plan as SiteProfile["zonePlan"];
  } else {
    store.tokens.set(ctx.profile.site.id, { last4: check.last4, kind: check.kind, addedAt: Date.now(), addedBy: by });
  }
  changed();
  return true;
}

// ---- onboarding ----

export const RESERVED_SLUGS = ["new", "account", "sign-in", "sign-up", "dashboard", "help", "api", "admin", "setup-link", "invite", "verify", "reset", "settings"];

export function createOrganization(userId: string, input: OrganizationInput): Organization {
  const orgId = newId("o");
  const org: Organization = {
    id: orgId,
    slug: input.slug,
    name: input.name,
    role: "owner",
    // A direct business gets one implicit client, hidden in the UI (D2).
    clients: input.agency ? [] : [{ id: newId("c"), organizationId: orgId, slug: input.slug, name: input.name, implicit: true, sites: [] }],
  };
  store.orgs.push({ ownerId: userId, org, timezone: input.timezone });
  changed();
  return org;
}

const DEFAULT_CRAWLERS: SiteProfile["crawlers"] = {
  openai: { base: 38, growth: 0.002 },
  google: { base: 16 },
  anthropic: { base: 9 },
  perplexity: { base: 4 },
  microsoft: { base: 6 },
  meta: { base: 5 },
  amazon: { base: 2 },
};

export function createSite(userId: string, org: Organization, input: SiteInput): Site {
  let client = org.clients.find((c) => c.implicit);
  if (!client) {
    const name = input.clientName?.trim() || input.primaryHost;
    client = { id: newId("c"), organizationId: org.id, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), name, implicit: false, sites: [] };
    org.clients.push(client);
  }
  const host = input.primaryHost;
  const site: Site = {
    id: newId("s"),
    clientId: client.id,
    primaryHost: host,
    hosts: [...new Set([host, `www.${host}`, ...input.hosts])],
    timezone: input.timezone,
    health: "setup",
    healthNote: "Setting up",
    onboarding: { done: 0, total: 0 },
    decisionsToReview: 0,
  };
  const profile: SiteProfile = {
    site,
    seed: host,
    pages: 64,
    sources: {},
    crawlers: DEFAULT_CRAWLERS,
    engines: ENGINES,
    answers: {},
    referrals: {},
    sessionsPerDay: 0,
    folders: {},
    countries: {},
    devices: {},
    brand: { names: [], blurb: `the business behind ${host}` },
    competitors: [],
    robots: { lines: ["User-agent: *", "Disallow:"], since: { 1: 0 } },
    verified: false,
    logsVia: null,
    budgetUsd: 25,
    addedDaysAgo: 0,
  };
  store.sites.set(site.id, { ownerId: userId, profile, createdAt: Date.now() });
  changed();
  return site;
}

export function saveBrand(siteId: string, input: BrandInput): void {
  const created = store.sites.get(siteId);
  if (!created) return;
  created.profile.brand = { names: input.brands, blurb: created.profile.brand.blurb };
  created.profile.competitors = input.competitors.map((c) => ({ ...c, blurb: `a competitor at ${c.domain}` }));
  created.brandSaved = true;
  changed();
}
