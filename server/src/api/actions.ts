// Cloudflare actions, allow / block AI crawlers (D15, W5-G): lib/data/actions.ts.
//
//   POST /internal/actions/edge     { userId, siteId, path? } → SiteEdge                 getSiteEdge
//   POST /internal/actions/enable   { userId, siteId } → SiteEdge (opt in; checks write access)  enableEdgeActions
//   POST /internal/actions/disable  { userId, siteId } → SiteEdge                        disableEdgeActions
//   POST /internal/actions/refresh  { userId, siteId } → SiteEdge (reads the zone again)  refreshEdge
//   POST /internal/actions/preview  { userId, siteId, change } → ActionPreview            previewEdgeChange
//   POST /internal/actions/apply    { userId, siteId, change, hash, idempotencyKey, note?, requestId? }
//                                   → IntegrationAction (and its decision)                applyEdgeChange
//   POST /internal/actions/verify   { userId, siteId, actionId } → IntegrationAction      verifyEdgeAction
//   POST /internal/actions/request  { userId, siteId, change, note? } → IntegrationAction requestEdgeChange
//   POST /internal/actions/dismiss  { userId, siteId, actionId } → IntegrationAction      dismissEdgeRequest
//   POST /internal/actions/list     { userId, siteId } → ActionList                      getEdgeActions
//   POST /internal/actions/get      { userId, siteId, actionId | decisionId } → IntegrationAction  getEdgeAction
//
// The access display reads what AllSight last read of the zone (core.cloudflare_rules:
// on every preview, apply, verify, refresh, and daily), never Cloudflare in the
// request. Everyone with access to the site reads; owners and admins turn
// actions on, preview, apply, undo and dismiss; everyone else requests (D15,
// uiux/12 Q8: client_viewer can only request); owners, admins and specialists
// refresh and verify (reads of the zone, no change). An undo is a change:
// { revertsActionId }.

import { randomUUID } from "node:crypto";
import { applyChange, crawlerOf, disableActions, dismissRequest, enableActions, previewChange, refreshRules, requestChange, scopeOf, verifyNow, WAF_EDIT, changeTitle, type ChangeInput } from "../actions/flow.ts";
import { edgeConnection, inForce, loadSnapshot, siteHosts } from "../actions/zone.ts";
import { actionable, checkScope, compile, drift, ruleLines, verdict, type Effect, type Scope } from "../cloudflare/crawler-rules.ts";
import { CUSTOM_RULE_QUOTA } from "../cloudflare/rulesets.ts";
import { CRAWLERS } from "../crawlers/registry.ts";
import { invalid, optionalText, RequestError, uuid, type Body, type Route } from "../http.ts";
import { MANAGE, READ, withTenant, type Role, type Tx } from "../tenant.ts";
import type { ActionList, ActionPreview, EdgeScope, IntegrationAction, PlatformId, RuleText, SiteEdge } from "./contract.ts";
import { isUiPlatform } from "./platforms.ts";

const roleOn = (access: { clients: Map<string, { role: Role }> }, clientId: string): Role => access.clients.get(clientId)!.role;
const canApply = (role: Role) => (MANAGE as readonly Role[]).includes(role);

/** A site's Cloudflare allow / block state, from the last read of its zone. */
export async function siteEdge(tx: Tx, clientId: string, siteId: string, role: Role, path: string | null): Promise<SiteEdge> {
  const can = canApply(role) ? "apply" : "request";
  const conn = await edgeConnection(tx, clientId, siteId);
  const { rows: counts } = await tx.query<{ in_flight: string | null; pending: number }>(
    `select (select action_id::text from core.integration_actions where client_id = $1 and site_id = $2 and status = 'applying' limit 1) as in_flight,
            (select count(*)::int from core.integration_actions where client_id = $1 and site_id = $2 and status = 'requested') as pending`,
    [clientId, siteId],
  );
  const base = {
    path,
    can,
    inFlight: counts[0]?.in_flight ?? null,
    pendingRequests: counts[0]?.pending ?? 0,
    permission: { wafEdit: conn?.wafEdit ?? null, checkedAt: conn?.wafCheckedAt?.toISOString() ?? null, needed: WAF_EDIT },
  } as const;
  if (!conn) {
    return { ...base, status: "not_connected", zone: null, tokenLast4: null, readAt: null, canRead: false, readError: null, enabled: null, quota: { used: 0, limit: null }, botSettings: null, drift: [], crawlers: [] };
  }
  const force = await inForce(tx, clientId, siteId);
  const hosts = await siteHosts(tx, clientId, siteId);
  const snap = await loadSnapshot(tx, clientId, siteId, conn.connectionId, force.ruleIds);
  const readable = Boolean(snap?.canRead);
  const changed = snap && readable ? drift(snap.zone, compile(force.entries, hosts)) : [];
  const scope: Scope = path ? { kind: "page", path } : { kind: "site" };
  const crawlers = CRAWLERS.filter((c) => isUiPlatform(c.platform)).map((c) => {
    const v = snap && readable ? verdict(force.entries, snap.zone, snap.bot, c, scope) : null;
    return {
      crawlerId: c.id,
      token: c.token,
      platform: c.platform as PlatformId,
      access: v
        ? {
            state: v.state,
            by: v.by,
            exceptions: v.exceptions.map((e) => ({ scope: e.scope as EdgeScope, effect: e.effect })),
            others: v.others.map((o) => ({ id: o.id, description: o.description, action: o.action, how: o.how })),
            actionable: actionable(c),
          }
        : { state: "unknown" as const, by: { kind: "none" as const, name: "Not read yet", ruleId: null }, exceptions: [], others: [], actionable: actionable(c) },
    };
  });
  const status: SiteEdge["status"] = !conn.enabledAt
    ? "read_only"
    : conn.wafEdit === "missing" || (snap && !readable)
      ? "missing_permission"
      : changed.length
        ? "changed_outside"
        : "ready";
  return {
    ...base,
    status,
    zone: { id: conn.zoneId, name: conn.zoneName, plan: conn.plan },
    tokenLast4: role === "client_viewer" ? null : conn.tokenLast4,
    readAt: snap?.readAt.toISOString() ?? null,
    canRead: readable,
    readError: snap?.error ?? null,
    enabled: conn.enabledAt ? { at: conn.enabledAt.toISOString(), by: conn.enabledBy ?? "someone" } : null,
    quota: { used: snap?.zone.rules.length ?? 0, limit: CUSTOM_RULE_QUOTA[conn.plan ?? ""] ?? null },
    botSettings: snap?.bot ? { aiBotsProtection: snap.bot.aiBotsProtection, fightMode: snap.bot.fightMode } : null,
    drift: changed,
    crawlers,
  };
}

type Row = {
  action_id: string;
  site_id: string;
  status: IntegrationAction["status"];
  crawler_id: string;
  effect: IntegrationAction["effect"];
  scope_kind: Scope["kind"];
  scope_path: string | null;
  note: string | null;
  requested_by_name: string | null;
  created_at: Date;
  applied_at: Date | null;
  decision_id: string | null;
  reverts_action_id: string | null;
  reverted_by: string | null;
  before_config: { rules: { allow: { action: string; expression: string } | null; block: { action: string; expression: string } | null } } | null;
  after_config: { rules: { allow: { action: string; expression: string; id: string } | null; block: { action: string; expression: string; id: string } | null } } | null;
  verification: { config?: "confirmed" | "changed" | "missing"; checkedAt?: string; evidence?: string; note?: string };
  verified_at: Date | null;
  error: string | null;
  repaired: boolean;
  primary_host: string;
};

const SELECT = `
  select a.action_id, a.site_id, a.status, a.crawler_id, a.effect, a.scope_kind, a.scope_path, a.note, u.name as requested_by_name, a.created_at,
         a.applied_at, a.decision_id, a.reverts_action_id,
         (select r.action_id::text from core.integration_actions r where r.client_id = a.client_id and r.reverts_action_id = a.action_id
            and r.status in ('applied', 'verified', 'reverted') limit 1) as reverted_by,
         a.before_config, a.after_config, a.verification, a.verified_at, a.error, a.repaired, h.host as primary_host
    from core.integration_actions a
    left join auth."user" u on u.id = a.requested_by
    join core.site_hosts h on h.client_id = a.client_id and h.site_id = a.site_id and h.is_primary and h.archived_at is null`;

const rulesText = (c: Row["before_config"]): RuleText | null => (c ? { allow: ruleLines(c.rules.allow), block: ruleLines(c.rules.block) } : null);

function toAction(row: Row, role: Role): IntegrationAction {
  const crawler = crawlerOf(row.crawler_id)!;
  const scope = scopeOf(row) as EdgeScope;
  const reverting = Boolean(row.reverts_action_id);
  return {
    id: row.action_id,
    status: row.status,
    crawler: { id: crawler.id, token: crawler.token, platform: crawler.platform as PlatformId },
    effect: row.effect,
    scope,
    title: changeTitle(row.effect, crawler, scope, row.primary_host, reverting),
    note: row.note,
    requestedBy: row.requested_by_name ?? "A former member",
    createdAt: row.created_at.toISOString(),
    appliedAt: row.applied_at?.toISOString() ?? null,
    decisionId: row.decision_id,
    revertsActionId: row.reverts_action_id,
    revertedByActionId: row.reverted_by,
    before: rulesText(row.before_config),
    after: rulesText(row.after_config),
    ruleIds: [row.after_config?.rules.allow?.id, row.after_config?.rules.block?.id].filter((id): id is string => Boolean(id)),
    verification: {
      config: row.verification.config ?? null,
      checkedAt: row.verification.checkedAt ?? null,
      evidence: row.verification.evidence ?? null,
      verifiedAt: row.verified_at?.toISOString() ?? null,
      note: row.verification.note ?? null,
    },
    error: row.error,
    repaired: row.repaired,
    // An undo restores what this action changed; a later change to the same crawler and scope is undone first (the preview says so).
    canUndo: canApply(role) && (row.status === "applied" || row.status === "verified") && !row.reverted_by,
  };
}

async function readActions(tx: Tx, clientId: string, siteId: string, where: string, params: unknown[], limit = 50): Promise<Row[]> {
  const { rows } = await tx.query<Row>(`${SELECT} where a.client_id = $1 and a.site_id = $2 and ${where} order by a.created_at desc, a.action_id desc limit ${limit}`, [
    clientId,
    siteId,
    ...params,
  ]);
  return rows;
}

async function oneAction(tx: Tx, clientId: string, siteId: string, role: Role, actionId: string): Promise<IntegrationAction> {
  const [row] = await readActions(tx, clientId, siteId, "a.action_id = $3", [actionId], 1);
  if (!row) throw new RequestError(404, "not_found", "No such action on this site.");
  return toAction(row, role);
}

// ---- Input ----------------------------------------------------------------------

function scopeField(body: Body, field: string): Scope {
  const scope = checkScope(body[field]);
  if (typeof scope === "string") throw invalid(scope);
  return scope;
}

function effectField(value: unknown): Effect {
  if (value !== "allow" && value !== "block") throw invalid('change.effect must be "allow" or "block".');
  return value;
}

/** { crawlerId, effect, scope } or { revertsActionId }. */
function changeField(body: Body, options: { revert: boolean }): ChangeInput {
  const change = body.change as Body | undefined;
  if (!change || typeof change !== "object") throw invalid("change is required: { crawlerId, effect, scope } or { revertsActionId }.");
  if (change.revertsActionId !== undefined) {
    if (!options.revert) throw invalid("change.revertsActionId isn't taken here.");
    return { revertsActionId: uuid(change, "revertsActionId") };
  }
  if (typeof change.crawlerId !== "string" || !crawlerOf(change.crawlerId)) throw invalid("change.crawlerId must be a crawler id from AllSight's registry, such as openai.gptbot.");
  return { crawlerId: change.crawlerId, effect: effectField(change.effect), scope: scopeField(change, "scope") };
}

function pathField(body: Body): string | null {
  if (body.path === undefined || body.path === null) return null;
  const scope = checkScope({ kind: "page", path: body.path });
  if (typeof scope === "string") throw invalid("path must be a path on the site, such as /pricing.");
  return (scope as { path: string }).path;
}

const IDEMPOTENCY = /^[A-Za-z0-9_-]{8,100}$/;

// ---- Endpoints ------------------------------------------------------------------------

async function edgeFor(userId: string, siteId: string, path: string | null = null): Promise<SiteEdge> {
  return withTenant(userId, { siteId, roles: READ }, (tx, { clientId, access }) => siteEdge(tx, clientId!, siteId, roleOn(access, clientId!), path), { snapshot: true });
}

async function actionFor(userId: string, siteId: string, actionId: string): Promise<IntegrationAction> {
  return withTenant(userId, { siteId, roles: READ }, (tx, { clientId, access }) => oneAction(tx, clientId!, siteId, roleOn(access, clientId!), actionId));
}

export async function getSiteEdge(body: Body): Promise<SiteEdge> {
  return edgeFor(uuid(body, "userId"), uuid(body, "siteId"), pathField(body));
}

export async function enableEdgeActions(body: Body): Promise<SiteEdge> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  await enableActions(userId, siteId);
  return edgeFor(userId, siteId);
}

export async function disableEdgeActions(body: Body): Promise<SiteEdge> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  await disableActions(userId, siteId);
  return edgeFor(userId, siteId);
}

export async function refreshEdge(body: Body): Promise<SiteEdge> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  await refreshRules(userId, siteId);
  return edgeFor(userId, siteId);
}

export async function previewEdgeChange(body: Body): Promise<ActionPreview> {
  return previewChange(uuid(body, "userId"), uuid(body, "siteId"), changeField(body, { revert: true }));
}

export async function applyEdgeChange(body: Body): Promise<IntegrationAction> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const change = changeField(body, { revert: true });
  if (typeof body.hash !== "string" || !/^[0-9a-f]{32}$/.test(body.hash)) throw invalid("hash must be the preview's hash: preview first.");
  const key = body.idempotencyKey ?? randomUUID();
  if (typeof key !== "string" || !IDEMPOTENCY.test(key)) throw invalid("idempotencyKey must be 8–100 letters, digits, - or _.");
  const requestId = body.requestId == null ? null : uuid(body, "requestId");
  const { actionId } = await applyChange(userId, siteId, { change, hash: body.hash, idempotencyKey: key, note: optionalText(body, "note", 1000) ?? null, requestId });
  return actionFor(userId, siteId, actionId);
}

export async function verifyEdgeAction(body: Body): Promise<IntegrationAction> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const actionId = uuid(body, "actionId");
  await verifyNow(userId, siteId, actionId);
  return actionFor(userId, siteId, actionId);
}

export async function requestEdgeChange(body: Body): Promise<IntegrationAction> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const change = changeField(body, { revert: false }) as { crawlerId: string; effect: Effect; scope: Scope };
  const { actionId } = await requestChange(userId, siteId, change, optionalText(body, "note", 1000) ?? null);
  return actionFor(userId, siteId, actionId);
}

export async function dismissEdgeRequest(body: Body): Promise<IntegrationAction> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const actionId = uuid(body, "actionId");
  await dismissRequest(userId, siteId, actionId);
  return actionFor(userId, siteId, actionId);
}

export async function getEdgeActions(body: Body): Promise<ActionList> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId, access }) => {
    const role = roleOn(access, clientId!);
    const actions = await readActions(tx, clientId!, siteId, "a.status not in ('requested', 'dismissed', 'fulfilled')", []);
    const requests = await readActions(tx, clientId!, siteId, "(a.status = 'requested' or (a.status in ('dismissed', 'fulfilled') and a.updated_at > now() - interval '30 days'))", [], 30);
    return { actions: actions.map((r) => toAction(r, role)), requests: requests.map((r) => toAction(r, role)) };
  }, { snapshot: true });
}

export async function getEdgeAction(body: Body): Promise<IntegrationAction> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  if (body.decisionId != null) {
    const decisionId = uuid(body, "decisionId");
    return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId, access }) => {
      const [row] = await readActions(tx, clientId!, siteId, "a.decision_id = $3", [decisionId], 1);
      if (!row) throw new RequestError(404, "not_found", "No Cloudflare action recorded this decision.");
      return toAction(row, roleOn(access, clientId!));
    });
  }
  return actionFor(userId, siteId, uuid(body, "actionId"));
}

export const actionRoutes: Route[] = [
  ["/internal/actions/edge", getSiteEdge],
  ["/internal/actions/enable", enableEdgeActions],
  ["/internal/actions/disable", disableEdgeActions],
  ["/internal/actions/refresh", refreshEdge],
  ["/internal/actions/preview", previewEdgeChange],
  ["/internal/actions/apply", applyEdgeChange],
  ["/internal/actions/verify", verifyEdgeAction],
  ["/internal/actions/request", requestEdgeChange],
  ["/internal/actions/dismiss", dismissEdgeRequest],
  ["/internal/actions/list", getEdgeActions],
  ["/internal/actions/get", getEdgeAction],
];
