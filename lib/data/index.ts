import "server-only";
import { cache } from "react";
import { addDays, type IsoDate } from "@/lib/dates";
import { callServer } from "@/lib/server";
import { demo, demoOrganizations, isDemoSite } from "./demo";
import { annotationsFor, attentionFor, changesFor, decisionsFor, facetsFor, moversFor } from "./fixtures/content";
import { runQuery, sourceStatus } from "./fixtures/generate";
import { promptsOf } from "./fixtures/prompts";
import { runsBetween } from "./fixtures/runs";
import { checklist } from "./fixtures/setup";
import type {
  AnalyticsQuery,
  AnalyticsResponse,
  Annotation,
  AnnotationType,
  AttentionItem,
  ChangeItem,
  Client,
  DecisionRow,
  FacetValue,
  Filter,
  FilterDimension,
  Organization,
  PageMove,
  PlatformId,
  Scope,
  Site,
  SiteCapabilities,
  SourceId,
} from "./types";

// The web app's data interface. Every function takes the signed-in user's id
// and returns the contract's shapes (./types.ts), answered by the server's
// /internal endpoints (server/src/index.ts lists them; server/src/api/
// contract.ts is the server's copy of the types). With DEMO_DATA=1 the
// fixture tenants appear too, and a demo site's reads come from the fixtures
// (./demo.ts). Call these from server code only, after getSession(); a
// ServerError with status 404 means the user can't see what they asked for.
//
//   getScope           POST /internal/scope                  memberships: orgs → clients → sites (contract-for-backend §2)
//   getCapabilities    POST /internal/sites/capabilities     per-site sources, engines, setup progress (§2)
//   query              POST /internal/analytics/query        (§3)
//   getFacets          POST /internal/analytics/facets       (§5)
//   getAnnotations     POST /internal/annotations            (§9)
//   getDecisions       POST /internal/rows/decision          (§7)
//   getAttention, getChanges, getPageMovers: the Overview's rule-based blocks (05 §2.1 ②③⑥),
//                      POST /internal/overview/attention | changes | movers
//
// The section screens' reads and writes are in ./crawlers.ts, ./pages.ts,
// ./answers.ts, ./decisions.ts and ./setup.ts, in the same style.

export { identify, isDemoSite, NotFoundError } from "./demo";

/** Everything the user may see, once per request (the layouts and the page all ask). Real organizations first. */
export const getScope = cache(async (userId: string): Promise<Scope> => {
  const scope = await callServer<Scope>("/internal/scope", { userId });
  return { organizations: [...scope.organizations, ...demoOrganizations(userId)] };
});

/** The org, client and site a URL names, if this user may see them (03 §4.1: /[org]/[site host]). */
export function findSite(scope: Scope, orgSlug: string, host: string): { org: Organization; client: Client; site: Site } | null {
  const org = scope.organizations.find((o) => o.slug === orgSlug);
  for (const client of org?.clients ?? []) {
    const site = client.sites.find((s) => s.primaryHost === host);
    if (org && site) return { org, client, site };
  }
  return null;
}

/** The site a signed-in user lands on (03 §4: "/ → last org / site"; last-used isn't stored yet): their first real site. */
export function defaultSitePath(scope: Scope): string | null {
  for (const org of scope.organizations) {
    const site = org.clients.flatMap((c) => c.sites)[0];
    if (site) return `/${org.slug}/${site.primaryHost}`;
  }
  return null;
}

export async function getCapabilities(userId: string, siteId: string): Promise<SiteCapabilities> {
  if (!isDemoSite(siteId)) return callServer<SiteCapabilities>("/internal/sites/capabilities", { userId, siteId });
  const ctx = demo(siteId);
  const sources: SourceId[] = ["logs", "prompt_runs", "ga4", "site_fetch"];
  const active = promptsOf(ctx).filter((p) => p.status === "active");
  const { counts } = checklist(ctx, "");
  const today = runsBetween(ctx, ctx.today, ctx.today);
  const runsToday = { done: today.filter((r) => r.status === "succeeded" || r.status === "failed").length, total: today.length };
  return {
    siteId,
    sources: sources.map((s) => sourceStatus(ctx, s)),
    engines: ctx.profile.engines,
    setup: { done: counts.required.done + counts.recommended.done, total: counts.required.total + counts.recommended.total, required: counts.required.total, requiredDone: counts.required.done },
    prompts: { active: active.length, runsToday: ctx.profile.pendingRuns ?? runsToday },
    blocked: Object.entries(ctx.profile.crawlers)
      .filter(([, c]) => c?.zero)
      .map(([platform]) => ({ platform: platform as PlatformId, rule: "robots.txt line 14", since: addDays(ctx.today, -78) })),
  };
}

export async function query(userId: string, request: AnalyticsQuery): Promise<AnalyticsResponse> {
  const [siteId] = request.scope.siteIds;
  if (!isDemoSite(siteId)) return callServer<AnalyticsResponse>("/internal/analytics/query", { userId, ...request });
  return runQuery(demo(siteId), request);
}

export async function getFacets(userId: string, request: { siteId: string; dim: FilterDimension; from: IsoDate; to: IsoDate }): Promise<FacetValue[]> {
  if (!isDemoSite(request.siteId)) return callServer<FacetValue[]>("/internal/analytics/facets", { userId, ...request });
  return facetsFor(demo(request.siteId), request.dim, request.from, request.to);
}

export async function getAnnotations(userId: string, request: { siteId: string; from: IsoDate; to: IsoDate; types?: AnnotationType[] }): Promise<Annotation[]> {
  if (!isDemoSite(request.siteId)) return callServer<Annotation[]>("/internal/annotations", { userId, ...request });
  const all = annotationsFor(demo(request.siteId), request.from, request.to);
  return request.types ? all.filter((a) => request.types!.includes(a.type)) : all;
}

export async function getDecisions(userId: string, request: { siteId: string; limit: number }): Promise<DecisionRow[]> {
  if (!isDemoSite(request.siteId)) return callServer<DecisionRow[]>("/internal/rows/decision", { userId, ...request });
  return decisionsFor(demo(request.siteId)).slice(0, request.limit);
}

export async function getAttention(userId: string, siteId: string): Promise<AttentionItem[]> {
  if (!isDemoSite(siteId)) return callServer<AttentionItem[]>("/internal/overview/attention", { userId, siteId });
  return attentionFor(demo(siteId));
}

export async function getChanges(userId: string, siteId: string, filters: Filter[]): Promise<ChangeItem[]> {
  if (!isDemoSite(siteId)) return callServer<ChangeItem[]>("/internal/overview/changes", { userId, siteId, filters });
  return changesFor(demo(siteId), filters);
}

export async function getPageMovers(
  userId: string,
  request: { siteId: string; filters: Filter[]; range: { from: IsoDate; to: IsoDate }; compare: { from: IsoDate; to: IsoDate } | null },
): Promise<PageMove[]> {
  if (!isDemoSite(request.siteId)) return callServer<PageMove[]>("/internal/overview/movers", { userId, ...request });
  return moversFor(demo(request.siteId), request.filters, request.range, request.compare);
}
