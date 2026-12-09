import "server-only";
import { callServer, ServerError } from "@/lib/server";
import { isDemoSite } from "./demo";
import type { ActionList, ActionPreview, EdgeChange, EdgeEffect, EdgeScope, IntegrationAction, SiteEdge } from "./types";

// Cloudflare actions, allow / block AI crawlers (D15; server/src/api/actions.ts).
// A demo site has no Cloudflare connection: its edge reads "not connected"
// and every change is refused.
//
//   getSiteEdge         POST /internal/actions/edge      (path: the states on that page)
//   enableEdgeActions   POST /internal/actions/enable
//   disableEdgeActions  POST /internal/actions/disable
//   refreshEdge         POST /internal/actions/refresh
//   previewEdgeChange   POST /internal/actions/preview
//   applyEdgeChange     POST /internal/actions/apply
//   verifyEdgeAction    POST /internal/actions/verify
//   requestEdgeChange   POST /internal/actions/request
//   dismissEdgeRequest  POST /internal/actions/dismiss
//   getEdgeActions      POST /internal/actions/list
//   getEdgeAction       POST /internal/actions/get       (by action id, or the decision it recorded; null when none)

const DEMO_EDGE: Omit<SiteEdge, "path"> = {
  status: "not_connected",
  zone: null,
  tokenLast4: null,
  readAt: null,
  canRead: false,
  readError: null,
  permission: { wafEdit: null, checkedAt: null, needed: "Zone → Zone WAF → Edit" },
  enabled: null,
  quota: { used: 0, limit: null },
  botSettings: null,
  drift: [],
  crawlers: [],
  can: "view",
  inFlight: null,
  pendingRequests: 0,
};

const demoRefusal = () => new ServerError(409, "demo", "Demo data: a demo site isn't connected to Cloudflare.");

export async function getSiteEdge(userId: string, request: { siteId: string; path?: string }): Promise<SiteEdge> {
  if (isDemoSite(request.siteId)) return { ...DEMO_EDGE, path: request.path ?? null };
  return callServer<SiteEdge>("/internal/actions/edge", { userId, ...request });
}

export async function enableEdgeActions(userId: string, request: { siteId: string }): Promise<SiteEdge> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<SiteEdge>("/internal/actions/enable", { userId, ...request }, { timeoutMs: 30_000 });
}

export async function disableEdgeActions(userId: string, request: { siteId: string }): Promise<SiteEdge> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<SiteEdge>("/internal/actions/disable", { userId, ...request });
}

export async function refreshEdge(userId: string, request: { siteId: string }): Promise<SiteEdge> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<SiteEdge>("/internal/actions/refresh", { userId, ...request }, { timeoutMs: 30_000 });
}

export async function previewEdgeChange(userId: string, request: { siteId: string; change: EdgeChange }): Promise<ActionPreview> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<ActionPreview>("/internal/actions/preview", { userId, ...request }, { timeoutMs: 30_000 });
}

export async function applyEdgeChange(
  userId: string,
  request: { siteId: string; change: EdgeChange; hash: string; idempotencyKey: string; note?: string; requestId?: string },
): Promise<IntegrationAction> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<IntegrationAction>("/internal/actions/apply", { userId, ...request }, { timeoutMs: 60_000 });
}

export async function verifyEdgeAction(userId: string, request: { siteId: string; actionId: string }): Promise<IntegrationAction> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<IntegrationAction>("/internal/actions/verify", { userId, ...request }, { timeoutMs: 30_000 });
}

export async function requestEdgeChange(userId: string, request: { siteId: string; change: { crawlerId: string; effect: EdgeEffect; scope: EdgeScope }; note?: string }): Promise<IntegrationAction> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<IntegrationAction>("/internal/actions/request", { userId, ...request });
}

export async function dismissEdgeRequest(userId: string, request: { siteId: string; actionId: string }): Promise<IntegrationAction> {
  if (isDemoSite(request.siteId)) throw demoRefusal();
  return callServer<IntegrationAction>("/internal/actions/dismiss", { userId, ...request });
}

export async function getEdgeActions(userId: string, request: { siteId: string }): Promise<ActionList> {
  if (isDemoSite(request.siteId)) return { actions: [], requests: [] };
  return callServer<ActionList>("/internal/actions/list", { userId, ...request });
}

export async function getEdgeAction(userId: string, request: { siteId: string } & ({ actionId: string } | { decisionId: string })): Promise<IntegrationAction | null> {
  if (isDemoSite(request.siteId)) return null;
  try {
    return await callServer<IntegrationAction>("/internal/actions/get", { userId, ...request });
  } catch (err) {
    if (err instanceof ServerError && err.status === 404) return null;
    throw err;
  }
}
