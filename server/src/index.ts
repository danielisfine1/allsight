// The server: an HTTP service on SERVER_HOST:SERVER_PORT (127.0.0.1 by
// default), running on its own, apart from Next.js. Not public; the web app
// calls it through lib/server.ts. Endpoints (routed in app.ts, written in
// routes/):
//
//   GET  /health                   is the database reachable?
//   POST /internal/whoami          { userId } → that user, from the database
//   POST /internal/orgs/create     { userId, name, slug, timezone?, managesClients? }
//                                  → the organization, owned by userId, and for a
//                                    direct business (managesClients false) its hidden client
//   POST /internal/orgs/list       { userId } → the organizations, clients and sites userId can see
//   POST /internal/clients/create  { userId, organizationId, name, slug } → the client
//   POST /internal/sites/create    { userId, clientId, primaryHost, name?, timezone?, hosts?,
//                                    mergeWww?, lowercasePaths?, keepTrailingSlash? } → the site
//   POST /internal/sites/get       { userId, siteId } or { userId, host } → the site
//   POST /internal/pages/upsert    { userId, siteId, url, source? } → the URL's page, created if new
//   POST /internal/pages/list      { userId, siteId, limit?, after?, pathPrefix? } → { pages, next }
//
// Connections, prompts and decisions (owner and admin connect; specialists edit):
//   POST /internal/connections/cloudflare/create       { userId, siteId, token } → { connection, zones, suggestedZoneId }
//   POST /internal/connections/cloudflare/attach-zone  { userId, connectionId, zoneId } → { connection }, backfill queued
//   POST /internal/connections/check                   { userId, connectionId } → { connection }, token verified again
//   POST /internal/connections/list                    { userId, siteId } → { connections } with backfill progress
//   POST /internal/sites/profile                       { userId, siteId } → { profile } (brands, competitors)
//   POST /internal/sites/profile/save                  { userId, siteId, brands, competitors } → { profile }, a new version
//   POST /internal/prompts/create | list | archive     { userId, siteId, text | promptId, … } → { prompt } | { prompts }
//   POST /internal/prompts/run-now                     { userId, siteId, promptIds?, engineIds?, samples?, country? } → { batch }
//   POST /internal/runs/batch                          { userId, siteId, runBatchId } → { runs, done }
//   POST /internal/decisions/create                    { userId, siteId, title, category, occurredAt?, urls?, platforms?, … }
//                                                      → { decision, assessment }
//   POST /internal/decisions/get                       { userId, siteId, decisionId } → { decision, assessment }
//
// Server-side logs (D20, D23): site ingest keys for the collector, and the BD cPanel archive:
//   POST /internal/ingest/keys/create   { userId, siteId, label? } → { key, secret } (the key, shown this once)
//   POST /internal/ingest/keys/list     { userId, siteId } → { keys }
//   POST /internal/ingest/keys/revoke   { userId, keyId } → { key }
//   POST /internal/ingest/status        { userId, siteId } → { collector: receiving / silent / never seen, keys, last24h, archive }
//   POST /internal/ingest/verify        { userId, siteId, keyId?, collector?, widget?, waitMs? }
//                                       → BD: the widget's status and whether its test event arrived;
//                                         @allsight/next: the last test event seen
//   POST /internal/connections/bd-archive/create  { userId, siteId, host, user, password, port?, tls?, directory? }
//                                       → { connection, files, otherArchives }, first pull queued
//   POST /internal/connections/bd-archive/check   { userId, connectionId } → { connection }, signed in again, pull queued
//   POST /internal/connections/bd-archive/get     { userId, siteId } → { connection | null } (never the password)
//   POST /internal/connections/bd-archive/disconnect  { userId, siteId, connectionId } → { disconnected }, history kept
//
// Reads behind lib/data (one per function; JSON in its lib/data/types.ts shape, lib/api-data.ts):
//   POST /internal/scope                 { userId } → Scope                                      getScope
//   POST /internal/sites/capabilities    { userId, siteId } → SiteCapabilities                   getCapabilities
//   POST /internal/analytics/query       { userId, ...AnalyticsQuery } → AnalyticsResponse      query
//   POST /internal/analytics/facets      { userId, siteId, dim, from, to } → FacetValue[]        getFacets
//   POST /internal/annotations           { userId, siteId, from, to, types? } → Annotation[]     getAnnotations
//   POST /internal/rows/decision         { userId, siteId, limit } → DecisionRow[]               getDecisions
//   POST /internal/overview/attention    { userId, siteId } → AttentionItem[]                    getAttention
//   POST /internal/overview/changes      { userId, siteId, filters } → ChangeItem[]              getChanges
//   POST /internal/overview/movers       { userId, siteId, filters, range?, compare? } → PageMove[]  getPageMovers
//
// The section screens (lib/data/crawlers.ts, pages.ts, answers.ts, decisions.ts; same rule):
//   POST /internal/crawlers              { userId, siteId, range, compare, filters } → CrawlersReport       getCrawlers
//   POST /internal/pages/query           { userId, ...PagesQuery } → PagesResult                            getPages
//   POST /internal/pages/profile         { userId, siteId, pageId, range, compare, filters } → PageProfile   getPage
//   POST /internal/pages/find            { userId, siteId, url } → { pageId | null }                        findPageId
//   POST /internal/prompts/report        { userId, siteId, range, compare, platforms } → PromptList         getPrompts
//   POST /internal/runs/get              { userId, siteId, runId } → Run                                    getRun
//   POST /internal/prompts/add           { userId, siteId, prompt: PromptInput, runNow } → Prompt           createPrompt
//   POST /internal/prompts/edit          { userId, siteId, promptId, prompt } → Prompt                      updatePrompt
//   POST /internal/prompts/status        { userId, siteId, promptIds, status } → { changed }                setPromptStatus
//   POST /internal/prompts/estimate-run  { userId, siteId, promptIds } → CostEstimate                       estimateRunNow
//   POST /internal/prompts/estimate-schedule { userId, siteId, prompt: { engineIds, schedule } } → CostEstimate  estimateSchedule
//   POST /internal/prompts/run           { userId, siteId, promptIds } → { runs }                           runPromptsNow
//   POST /internal/decisions/list        { userId, siteId } → DecisionList                                  getDecisionList
//   POST /internal/decisions/detail      { userId, siteId, decisionId } → DecisionDetail                    getDecision
//   POST /internal/decisions/add         { userId, siteId, decision: DecisionInput } → Decision             createDecision
//   POST /internal/decisions/update      { userId, siteId, decisionId, decision } → Decision                updateDecision
//   POST /internal/decisions/delete      { userId, siteId, decisionId } → Decision (as it was, for Undo)    deleteDecision
//   POST /internal/decisions/restore     { userId, siteId, decisionId } → { restored }                      restoreDecision
//   POST /internal/detected-changes/get | review  { userId, siteId, id, status? } → DetectedChange (robots.txt changes, W5-E)
//
// Setup and onboarding (lib/data/setup.ts; owner and admin connect and manage keys, specialists verify):
//   POST /internal/setup/connections        { userId, siteId, base } → Connection[]                        getConnections
//   POST /internal/setup/checklist          { userId, siteId, base } → Checklist                           getChecklist
//   POST /internal/setup/cloudflare/check   { userId, siteId, token } → CloudflareTokenCheck (nothing stored)  checkCloudflareToken
//   POST /internal/setup/cloudflare/connect { userId, siteId, token, zoneId } → { replaced }, backfill queued  connectCloudflare
//   POST /internal/setup/slug-available     { userId, slug } → { available }                              isSlugAvailable
//   POST /internal/setup/host-available     { userId, host } → { available }                              isHostAvailable
//   POST /internal/setup/sites/create       { userId, orgSlug, primaryHost, hosts?, timezone?, clientName? } → Site  createSite
//   POST /internal/setup/brand              { userId, siteId, brands, competitors } → { saved }            saveBrand
//   POST /internal/setup/logs               { userId, siteId } → LogCollection (keys, collector health)    getLogCollection
//   POST /internal/setup/logs/verify        { userId, siteId, collector? } → VerifyResult                  verifyInstallation
//
// The portfolio and alerts (W5-B; any role; alerts.evaluate records the alerts every 10 minutes):
//   POST /internal/portfolio             { userId, organizationId } → Portfolio                            getPortfolio
//   POST /internal/alerts/list           { userId, organizationId, state?, siteId?, unreadOnly?, limit? } → AlertInbox  getAlerts
//   POST /internal/alerts/read           { userId, organizationId, alertIds | all } → { marked }           markAlertsRead
//
// AI Readiness and page structure scores (D21, W5-E; lib/data/readiness.ts; owners, admins and specialists check now and pick pages):
//   POST /internal/readiness/report     { userId, siteId } → ReadinessReport                  getReadiness
//   POST /internal/readiness/check-now  { userId, siteId } → { queued, note }                 checkReadinessNow
//   POST /internal/readiness/page       { userId, siteId, pageId } → PageScore                getPageScore
//   POST /internal/readiness/watch      { userId, siteId, pageId | url, watched } → PageScore  watchPage
//
// W5-C: AI answers (lib/data/answers.ts; same rule; the scheduler is the worker's answers.schedule, hourly):
//   POST /internal/answers/citations     { userId, siteId, range, compare, platforms } → CitationsReport   getCitations
//   POST /internal/answers/competitors   { userId, siteId, range, platforms } → CompetitorsReport          getCompetitors
//   POST /internal/prompts/detail        { userId, siteId, promptId, range, compare, platforms } → PromptDetail  getPromptDetail
//
// W5-D: Traffic and the GA4 connector (lib/data/traffic.ts; owners and admins connect GA4, specialists also sync now and pick
// the primary traffic source; the worker's ga4.backfill / ga4.pull / ga4.sync read GA4, every 3 hours the last 15 days):
//   POST /internal/traffic                 { userId, siteId, range, compare, filters, grain? } → TrafficReport          getTraffic
//   POST /internal/traffic/primary         { userId, siteId, source | null } → { primary, chosen }                     setPrimaryTrafficSource
//   POST /internal/ga4/setup               { userId, siteId, base } → Ga4Setup                                          getGa4Setup
//   POST /internal/ga4/oauth/start         { userId, siteId } → { url } (Google's consent screen, PKCE)                startGa4Connect
//   POST /internal/ga4/oauth/callback      { userId, state, code? | error? } → Ga4CallbackResult                      finishGa4Connect
//   POST /internal/ga4/properties          { userId, siteId, grantId } → Ga4PropertyList                              getGa4Properties
//   POST /internal/ga4/connect             { userId, siteId, grantId, propertyId } → { connectionId, replaced }, history import queued
//   POST /internal/ga4/disconnect          { userId, siteId } → { disconnected } (history kept; an unused grant deleted and revoked)
//   POST /internal/ga4/sync-now            { userId, siteId } → { queued }
//
// W5-F: the Explorer (lib/data/explorer.ts; any role reads; owners, admins and specialists save views):
//   POST /internal/explorer/query          { userId, ...ExplorerQuery } → ExplorerResponse                 explore
//   POST /internal/explorer/values         { userId, siteId, dim, from, to, crawlerSource? } → FacetValue[]  getExplorerValues
//   POST /internal/explorer/rows           { userId, ...ExplorerRowsQuery } → ExplorerRows                 getExplorerRows
//   POST /internal/explorer/views/list     { userId, siteId } → SavedViewList                               listViews
//   POST /internal/explorer/views/save     { userId, siteId, view: SavedViewInput } → SavedView            saveView
//   POST /internal/explorer/views/delete   { userId, siteId, viewId } → { deleted }                        deleteView

// W5-H: the tracking tag (beta; lib/data/tag.ts; owners and admins create it and change its mode; the collector
// serves the script at GET /v1/tag.js and takes its events at POST /v1/tag, src/tag/):
//   POST /internal/tag/get        { userId, siteId } → TagSetup                                      getTagSetup
//   POST /internal/tag/create     { userId, siteId, mode? } → TagSetup                               createTag
//   POST /internal/tag/settings   { userId, siteId, mode?, enabled? } → TagSetup                     updateTag
//   POST /internal/tag/verify     { userId, siteId, code } → TagVerify (the test hit from "Verify")  verifyTag

// W5-G: Cloudflare actions, allow / block AI crawlers (D15; lib/data/actions.ts; everyone reads and requests,
// owners and admins turn it on, preview, apply, undo and dismiss; actions.verify / reconcile / sync in the worker):
//   POST /internal/actions/edge          { userId, siteId, path? } → SiteEdge (each crawler's state at the edge)  getSiteEdge
//   POST /internal/actions/enable        { userId, siteId } → SiteEdge (opt in; dry-run check of Zone WAF Edit)  enableEdgeActions
//   POST /internal/actions/disable       { userId, siteId } → SiteEdge                                 disableEdgeActions
//   POST /internal/actions/refresh       { userId, siteId } → SiteEdge (the zone's rules read again)   refreshEdge
//   POST /internal/actions/preview       { userId, siteId, change } → ActionPreview (nothing written)  previewEdgeChange
//   POST /internal/actions/apply         { userId, siteId, change, hash, idempotencyKey, note?, requestId? } → IntegrationAction  applyEdgeChange
//   POST /internal/actions/verify        { userId, siteId, actionId } → IntegrationAction (read back now)  verifyEdgeAction
//   POST /internal/actions/request       { userId, siteId, change, note? } → IntegrationAction         requestEdgeChange
//   POST /internal/actions/dismiss       { userId, siteId, actionId } → IntegrationAction              dismissEdgeRequest
//   POST /internal/actions/list          { userId, siteId } → ActionList                               getEdgeActions
//   POST /internal/actions/get           { userId, siteId, actionId | decisionId } → IntegrationAction getEdgeAction
//   (change: { crawlerId, effect: allow | block, scope: { kind: site | folder | page, path? } }, or { revertsActionId } to undo)

// The MCP server for AI assistants (D24, src/mcp/), and the tokens it takes:
//   POST /mcp                                  MCP over Streamable HTTP; Authorization: Bearer <personal access token>
//   POST /internal/access-tokens/create        { userId, name, readOnly?, expiresInDays? } → { token (shown once), accessToken }
//   POST /internal/access-tokens/list          { userId } → { accessTokens }
//   POST /internal/access-tokens/revoke        { userId, tokenId } → { accessToken }
//
// Organization and site administration (W5-A; staff read, owners and admins change, specialists edit a site's
// brand, markets and page groups; invitations are emailed by the worker's mail.invite when SMTP_URL is set):
//   POST /internal/org/settings | settings/save       { userId, organizationId, name?, defaultTimezone?, managesClients? } → OrgSettings
//   POST /internal/members/list                       { userId, organizationId } → MemberList
//   POST /internal/members/update                     { userId, organizationId, memberUserId, role, clientIds? } → Member
//   POST /internal/members/remove                     { userId, organizationId, memberUserId } → { removed }
//   POST /internal/invitations/create                 { userId, organizationId, email, role, clientIds? } → InvitationCreated (the link, once)
//   POST /internal/invitations/revoke                 { userId, organizationId, invitationId } → Invitation
//   POST /internal/invitations/lookup                 { token } → InvitationPreview (no user: the link is the credential)
//   POST /internal/invitations/accept                 { userId, token } → { organizationSlug }
//   POST /internal/clients/list                       { userId, organizationId } → ClientsAdmin
//   POST /internal/clients/add | rename               { userId, organizationId, name } | { userId, clientId, name } → { client }
//   POST /internal/clients/archive | restore          { userId, clientId } → { archived } | { restored }
//   POST /internal/clients/access                     { userId, organizationId, clientId, memberUserId, grant } → { changed }
//   POST /internal/sites/move                         { userId, siteId, clientId } → { moved } (a site with no data yet)
//   POST /internal/usage                              { userId, organizationId, month? } → UsageReport
//   POST /internal/usage/cap                          { userId, clientId, capUsd | null } → { capUsd, monthlyCapUsd }
//   POST /internal/site-settings                      { userId, siteId } → SiteSettings
//   POST /internal/site-settings/general              { userId, siteId, name?, timezone? } → SiteSettings (a new timezone rebuilds the daily rollups)
//   POST /internal/site-settings/hosts/add | archive  { userId, siteId, host, mergeIntoPrimary? } → SiteSettings
//   POST /internal/site-settings/hosts/primary        { userId, siteId, host } → { settings, rekeyed, previousHost } (pages re-keyed as url_norm@1)
//   POST /internal/site-settings/markets              { userId, siteId, markets } → SiteSettings
//   POST /internal/site-settings/page-groups/save | archive  { userId, siteId, pageGroup | pageGroupId } → SiteSettings
//
// Background work (Cloudflare pulls, prompt runs, rollups, collector batches,
// archive pulls, site fetches) is the worker's: a separate process, src/worker.ts. Client
// sites send events to the collector, a third process (src/collector.ts).
//
// Everything under /internal needs the x-internal-token header to equal
// SERVER_INTERNAL_TOKEN. The web app checks who's signed in before calling,
// so /internal trusts the userId it's given. Tenant data is read and written
// only through tenant.ts, which checks what that user may see.

import { createServer } from "node:http";
import { handle } from "./app.ts";
import { httpServer } from "./config.ts";
import { closeDb } from "./db.ts";

const { host, port } = httpServer();

const server = createServer(handle);

server.listen(port, host, () => console.log(`server listening on http://${host}:${port}`));

async function shutdown(signal: string) {
  console.log(`${signal}: shutting down`);
  server.close();
  await closeDb();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
