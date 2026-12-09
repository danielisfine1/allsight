// Request handling: GET /health, /mcp (and its OAuth resource metadata) and the /internal endpoints (listed in
// index.ts). index.ts listens; the tests call handle() on their own server.

import type { IncomingMessage, ServerResponse } from "node:http";
import { alertRoutes } from "./alerts/inbox.ts";
import { actionRoutes } from "./api/actions.ts";
import { getProfile, saveProfile } from "./answers/profile.ts";
import { archivePrompt, createPrompt, getBatch, listPrompts, runNow } from "./answers/prompts.ts";
import { answerRoutes } from "./api/answers.ts";
import { clientRoutes } from "./api/clients.ts";
import { providerKeyRoutes } from "./api/provider-keys.ts";
import { getAnnotations } from "./api/annotations.ts";
import { crawlerRoutes } from "./api/crawlers.ts";
import { decisionRoutes } from "./api/decisions.ts";
import { explorerRoutes } from "./api/explorer.ts";
import { getFacets } from "./api/facets.ts";
import { memberRoutes } from "./api/members.ts";
import { invitationRoutes } from "./api/members-invitations.ts";
import { orgRoutes } from "./api/org.ts";
import { usageRoutes } from "./api/org-usage.ts";
import { getAttention, getChanges, getPageMovers } from "./api/overview.ts";
import { pageRoutes } from "./api/pages.ts";
import { portfolioRoutes } from "./api/portfolio.ts";
import { analyticsQuery } from "./api/query.ts";
import { readinessRoutes } from "./api/readiness.ts";
import { getCapabilities, getScope } from "./api/scope.ts";
import { setupRoutes } from "./api/setup.ts";
import { trafficRoutes } from "./api/traffic.ts";
import { ga4Routes } from "./connections/ga4.ts";
import { siteSettingsRoutes } from "./api/site-settings.ts";
import { tagRoutes } from "./tag/api.ts";
import { db } from "./db.ts";
import { createDecision, getDecision, listDecisionRows } from "./decisions/decisions.ts";
import { checkToken, error, json, readJson, RequestError, type Body } from "./http.ts";
import { log } from "./log.ts";
import { handleMcp } from "./mcp/endpoint.ts";
import { tokenRoutes } from "./mcp/tokens.ts";
import { metadata, oauthRoutes } from "./mcp/oauth.ts";
import * as connections from "./routes/connections.ts";
import * as ingest from "./routes/ingest.ts";
import { createClient, createOrganization, listOrganizations } from "./routes/orgs.ts";
import { listSitePages, upsertPage } from "./routes/pages.ts";
import { createSite, getSite } from "./routes/sites.ts";
import { whoami } from "./routes/whoami.ts";
import { UrlNormError } from "./url-norm.ts";

const internal = new Map<string, (body: Body) => Promise<unknown>>([
  ["/internal/whoami", whoami],
  ["/internal/orgs/create", createOrganization],
  ["/internal/orgs/list", listOrganizations],
  ["/internal/clients/create", createClient],
  ["/internal/sites/create", createSite],
  ["/internal/sites/get", getSite],
  ["/internal/pages/upsert", upsertPage],
  ["/internal/pages/list", listSitePages],
  // Writes: connections, the analysis profile, prompts and runs, decisions.
  ["/internal/connections/cloudflare/create", connections.createCloudflare],
  ["/internal/connections/cloudflare/attach-zone", connections.attachCloudflareZone],
  ["/internal/connections/check", connections.check],
  ["/internal/connections/list", connections.list],
  ["/internal/connections/bd-archive/create", ingest.createArchive],
  ["/internal/connections/bd-archive/check", ingest.checkArchive],
  ["/internal/connections/bd-archive/get", ingest.getArchive],
  ["/internal/connections/bd-archive/disconnect", ingest.disconnectArchive],
  // Log collection: site ingest keys, the collector's health, verify installation.
  ["/internal/ingest/keys/create", ingest.createIngestKey],
  ["/internal/ingest/keys/list", ingest.listIngestKeys],
  ["/internal/ingest/keys/revoke", ingest.revokeIngestKey],
  ["/internal/ingest/status", ingest.status],
  ["/internal/ingest/verify", ingest.verify],
  ["/internal/sites/profile", getProfile],
  ["/internal/sites/profile/save", saveProfile],
  ["/internal/prompts/create", createPrompt],
  ["/internal/prompts/list", listPrompts],
  ["/internal/prompts/archive", archivePrompt],
  ["/internal/prompts/run-now", runNow],
  ["/internal/runs/batch", getBatch],
  ["/internal/decisions/create", createDecision],
  ["/internal/decisions/get", getDecision],
  // Reads behind lib/data (one per function, JSON in its lib/data/types.ts shape).
  ["/internal/scope", getScope],
  ["/internal/sites/capabilities", getCapabilities],
  ["/internal/analytics/query", analyticsQuery],
  ["/internal/analytics/facets", getFacets],
  ["/internal/annotations", getAnnotations],
  ["/internal/rows/decision", listDecisionRows],
  ["/internal/overview/attention", getAttention],
  ["/internal/overview/changes", getChanges],
  ["/internal/overview/movers", getPageMovers],
  // The section screens: Crawlers, Pages and the Page profile, AI answers, Decisions, Setup.
  ...crawlerRoutes,
  ...pageRoutes,
  ...answerRoutes,
  ...decisionRoutes,
  ...setupRoutes,
  ...tokenRoutes,
  ...oauthRoutes,
  // Organization and site administration (W5-A): settings, members and invitations, clients, usage.
  ...orgRoutes,
  ...memberRoutes,
  ...invitationRoutes,
  ...clientRoutes,
  ...providerKeyRoutes,
  ...usageRoutes,
  ...siteSettingsRoutes,
  // W5-B: the portfolio and the alerts inbox.
  ...portfolioRoutes,
  ...alertRoutes,
  // W5-E: AI Readiness and page structure scores.
  ...readinessRoutes,
  // W5-D: Traffic and the GA4 connector.
  ...trafficRoutes,
  ...ga4Routes,
  // W5-H: the tracking tag.
  ...tagRoutes,
  // W5-G: Cloudflare actions (allow / block AI crawlers).
  ...actionRoutes,
  // W5-F: the Explorer and saved views.
  ...explorerRoutes,
]);

export async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://server");
  try {
    if (url.pathname.startsWith("/internal/")) {
      checkToken(req);
      if (req.method !== "POST") throw new RequestError(405, "method_not_allowed", "/internal endpoints take POST.");
      const route = internal.get(url.pathname);
      if (!route) throw new RequestError(404, "not_found", "no such endpoint");
      return json(res, 200, await route(await readJson(req)));
    }
    if (url.pathname === "/mcp") return await handleMcp(req, res);
    // /mcp's protected resource metadata, for local development where /mcp
    // is this server itself; in production the web app serves it (oauth.ts).
    if ((url.pathname === "/.well-known/oauth-protected-resource/mcp" || url.pathname === "/.well-known/oauth-protected-resource") && req.method === "GET") {
      res.setHeader("access-control-allow-origin", "*");
      return json(res, 200, metadata().protectedResource);
    }
    if (url.pathname === "/health" && req.method === "GET") {
      try {
        await db().query("select 1");
        return json(res, 200, { ok: true });
      } catch {
        return json(res, 503, { ok: false, error: { code: "database_unreachable", message: "database unreachable" } });
      }
    }
    error(res, 404, "not_found", "no such endpoint");
  } catch (err) {
    if (err instanceof RequestError) return error(res, err.status, err.code, err.message);
    if (err instanceof UrlNormError) return error(res, 400, err.reason, err.message);
    log.error(`${req.method} ${url.pathname} failed:`, err);
    error(res, 500, "server_error", "Something went wrong on the server.");
  }
}
