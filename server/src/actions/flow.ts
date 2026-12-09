// Allow / block an AI crawler through Cloudflare (D15), the fixed flow of
// 03 §3.6:
//
//   preview    read the zone's rules now; compute the entries after the change,
//              the rules they compile to, conflicts and the rule quota. Writes
//              nothing. Its hash is the zone as previewed.
//   apply      tx1: the action, status applying, with the before-config (the
//              unique "one applying per site" index refuses a second at once)
//              → the provider calls, outside any transaction → read back
//              → tx2: status applied, after-config, rule ids, the decision
//              (source integration_action), the audit row, the verify job.
//              A provider failure undoes the half that went through, and the
//              action ends failed, with Cloudflare's message.
//   verify     read the rules back (as applied, changed since, gone), and look
//              in Cloudflare's data for the crawler's first request with the
//              new answer (403 for a block, 2xx/3xx for an allow): verified.
//              The job looks again every 6 hours for 72 hours; after that it
//              is a note, not a failure.
//   reconcile  actions left in applying for 10 minutes (the process died
//              between the call and tx2): if the zone has the change, tx2 is
//              completed and marked repaired; if not, the action failed.
//   undo       a new action that puts the crawler's entry for that scope back
//              to what it was before; the first decision becomes reverted and
//              a second decision records the undo.
//
// Owners and admins act (D15: admin only by default); everyone else can ask
// (a request, which an admin applies or dismisses). Nothing is written to a
// zone until an owner or admin turns allow / block on for the connection,
// and the token needs Zone WAF Edit for it: requested separately from the
// read connection, by name.

import { createHash } from "node:crypto";
import { CloudflareError, type CloudflareClient } from "../cloudflare/client.ts";
import {
  actionable,
  compile,
  drift,
  entryKey,
  MAX_EXPRESSION,
  otherRules,
  planChange,
  planRestore,
  ruleLines,
  sameRule,
  scopeLabel,
  type Compiled,
  type Effect,
  type Entry,
  type Plan,
  type Scope,
  type ZoneRules,
} from "../cloudflare/crawler-rules.ts";
import { addRule, createCustomRules, CUSTOM_RULE_QUOTA, deleteRule, probeRuleWrite, updateRule, type RuleInput } from "../cloudflare/rulesets.ts";
import { CRAWLERS, type Crawler } from "../crawlers/registry.ts";
import { db } from "../db.ts";
import { insertDecision, recordEvent } from "../decisions/decisions.ts";
import { RequestError } from "../http.ts";
import { enqueue } from "../jobs/boss.ts";
import { log } from "../log.ts";
import { cloudflareClient } from "../providers.ts";
import { PLATFORMS } from "../reference.ts";
import { robotsView } from "../sitefetch/snapshots.ts";
import { siteInfo } from "../api/sources.ts";
import { EDIT, inTenant, MANAGE, READ, withTenant, type Role, type Tx } from "../tenant.ts";
import { audit, prepareAudit } from "./audit.ts";
import {
  connectionToken,
  edgeConnection,
  inForce,
  readZone,
  saveSnapshot,
  siteHosts,
  storedConfig,
  type EdgeConnection,
  type InForce,
  type SiteHosts,
  type StoredConfig,
  type ZoneRead,
} from "./zone.ts";

/** The permission the pasted token needs, as Cloudflare's token editor names it. */
export const WAF_EDIT = "Zone → Zone WAF → Edit";

const VERIFY_FIRST_S = 3600;
const VERIFY_AGAIN_S = 6 * 3600;
const VERIFY_FOR_MS = 72 * 3_600_000;

export const crawlerOf = (id: string): Crawler | undefined => CRAWLERS.find((c) => c.id === id);
const platformName = (c: Crawler) => PLATFORMS.find((p) => p.id === c.platform)?.name ?? c.platform;

// ---- Loading ------------------------------------------------------------------

type Site = { clientId: string; siteId: string; role: Role; conn: EdgeConnection; hosts: SiteHosts; force: InForce; token: string };

/** The site, its connection and token, for one of these roles. 409 when Cloudflare isn't connected. */
async function load(userId: string, siteId: string, roles: readonly Role[]): Promise<Site> {
  return withTenant(userId, { siteId, roles }, async (tx, { clientId, access }) => {
    const conn = await edgeConnection(tx, clientId!, siteId);
    if (!conn) throw new RequestError(409, "not_connected", "This site has no Cloudflare connection. Connect Cloudflare first (Setup → Sources → Cloudflare).");
    const secret = await connectionToken(tx, clientId!, conn.connectionId);
    if (!secret) throw new RequestError(409, "no_credentials", "This connection has no stored token: paste it again on Setup → Sources → Cloudflare.");
    return {
      clientId: clientId!,
      siteId,
      role: access.clients.get(clientId!)!.role,
      conn,
      hosts: await siteHosts(tx, clientId!, siteId),
      force: await inForce(tx, clientId!, siteId),
      token: secret.reveal().token,
    };
  });
}

/** Reads the zone, as a request error the user can act on when Cloudflare refuses or isn't answering. */
async function read(site: Site, knownIds = site.force.ruleIds): Promise<ZoneRead> {
  try {
    return await readZone(site.token, site.conn.zoneId, site.siteId, knownIds);
  } catch (err) {
    throw providerRefusal(err);
  }
}

function providerRefusal(err: unknown): unknown {
  if (!(err instanceof CloudflareError)) return err;
  if (err.kind === "rate_limited") return new RequestError(429, "rate_limited", "Cloudflare is rate-limiting this token. Try again in a few minutes.");
  if (err.kind === "network" || err.kind === "unavailable") return new RequestError(502, "provider_unavailable", `Cloudflare didn't answer properly; try again. ${err.message}`);
  if (err.kind === "permission" || err.kind === "auth") {
    return new RequestError(400, "missing_permission", `Cloudflare refused: the token needs ${WAF_EDIT} for this zone. ${err.message}`);
  }
  return new RequestError(400, "provider_error", `Cloudflare refused the change: ${err.message}`);
}

// ---- Turning it on and off, reading again -----------------------------------------------

export async function enableActions(userId: string, siteId: string): Promise<void> {
  const site = await load(userId, siteId, MANAGE);
  const zone = await read(site);
  let probe: "granted" | "missing" | "unchecked" = "unchecked";
  if (zone.canRead) {
    try {
      probe = await probeRuleWrite(cloudflareClient(site.token), site.conn.zoneId, zone.zone.rulesetId);
    } catch (err) {
      throw providerRefusal(err);
    }
  } else probe = "missing";
  await prepareAudit();
  await withTenant(userId, { siteId, roles: MANAGE }, async (tx) => {
    await tx.query(
      `update core.connections
          set actions_enabled_at = coalesce(actions_enabled_at, now()), actions_enabled_by = coalesce(actions_enabled_by, $3),
              waf_edit = $4, waf_checked_at = now(), updated_at = now()
        where client_id = $1 and connection_id = $2`,
      [site.clientId, site.conn.connectionId, userId, probe],
    );
    await saveSnapshot(tx, site.clientId, siteId, site.conn.connectionId, zone);
    await audit(tx, {
      clientId: site.clientId,
      siteId,
      actorUserId: userId,
      event: "cloudflare.actions.enable",
      target: site.conn.connectionId,
      outcome: "ok",
      details: { zone: site.conn.zoneName, wafEdit: probe, canRead: zone.canRead },
    });
  });
}

/** Stops AllSight acting on the zone. The rules it already wrote stay (undo them first to remove them). */
export async function disableActions(userId: string, siteId: string): Promise<void> {
  await prepareAudit();
  await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const conn = await edgeConnection(tx, clientId!, siteId);
    if (!conn) throw new RequestError(409, "not_connected", "This site has no Cloudflare connection.");
    await tx.query("update core.connections set actions_enabled_at = null, actions_enabled_by = null, updated_at = now() where client_id = $1 and connection_id = $2", [
      clientId,
      conn.connectionId,
    ]);
    await audit(tx, { clientId: clientId!, siteId, actorUserId: userId, event: "cloudflare.actions.disable", target: conn.connectionId, outcome: "ok", details: { zone: conn.zoneName } });
  });
}

/** Reads the zone's rules again now. */
export async function refreshRules(userId: string, siteId: string): Promise<void> {
  const site = await load(userId, siteId, EDIT);
  const zone = await read(site);
  await withTenant(userId, { siteId, roles: EDIT }, (tx) => saveSnapshot(tx, site.clientId, siteId, site.conn.connectionId, zone));
}

// ---- Changes ---------------------------------------------------------------------

export type ChangeInput = { crawlerId: string; effect: Effect; scope: Scope } | { revertsActionId: string };

type ActionRow = {
  action_id: string;
  site_id: string;
  connection_id: string | null;
  status: string;
  crawler_id: string;
  effect: Effect | "default";
  scope_kind: Scope["kind"];
  scope_path: string | null;
  note: string | null;
  requested_by: string;
  before_config: StoredConfig | null;
  requested_config: (StoredConfig & { compiled: Compiled }) | null;
  after_config: StoredConfig | null;
  decision_id: string | null;
  reverts_action_id: string | null;
  request_id: string | null;
  applied_at: Date | null;
  verification: Verification;
};

type Verification = { config?: "confirmed" | "changed" | "missing"; checkedAt?: string; evidence?: string; note?: string };

export const scopeOf = (row: Pick<ActionRow, "scope_kind" | "scope_path">): Scope => (row.scope_kind === "site" ? { kind: "site" } : { kind: row.scope_kind, path: row.scope_path! });

export async function actionRow(tx: Tx, clientId: string, actionId: string): Promise<ActionRow | undefined> {
  const { rows } = await tx.query<ActionRow>("select * from core.integration_actions where client_id = $1 and action_id = $2", [clientId, actionId]);
  return rows[0];
}

/** What a change means here: the crawler, scope and effect, and the entries after it. */
type Resolved = { crawler: Crawler; scope: Scope; effect: Effect | "default"; plan: Plan; reverts: ActionRow | null };

async function resolve(site: Site, change: ChangeInput, zone: ZoneRead): Promise<Resolved> {
  if ("revertsActionId" in change) {
    const row = await inTenant({ organizationIds: [], clientIds: [site.clientId] }, (tx) => actionRow(tx, site.clientId, change.revertsActionId));
    if (!row || row.site_id !== site.siteId || !["applied", "verified"].includes(row.status) || !row.before_config) {
      throw new RequestError(404, "not_found", "No applied action to undo with that id on this site.");
    }
    const crawler = crawlerOf(row.crawler_id)!;
    const scope = scopeOf(row);
    const key = entryKey(crawler.id, scope);
    const was = row.before_config.entries.find((e) => entryKey(e.crawlerId, e.scope) === key)?.effect ?? null;
    const madeIt = row.after_config?.entries.find((e) => entryKey(e.crawlerId, e.scope) === key)?.effect ?? null;
    const now = site.force.entries.find((e) => entryKey(e.crawlerId, e.scope) === key)?.effect ?? null;
    if (now !== madeIt) {
      return { crawler, scope, effect: was ?? "default", reverts: row, plan: { change: false, reason: `${crawler.token}'s rule on ${scopeLabel(scope, site.hosts.primaryHost)} has changed since this action: undo the later one first.` } };
    }
    return { crawler, scope, effect: was ?? "default", reverts: row, plan: planRestore(site.force.entries, crawler.id, scope, was) };
  }
  const crawler = crawlerOf(change.crawlerId);
  if (!crawler) throw new RequestError(400, "invalid_input", "crawlerId must be a crawler from AllSight's registry, such as openai.gptbot.");
  if (!actionable(crawler)) return { crawler, scope: change.scope, effect: change.effect, reverts: null, plan: { change: false, reason: `${crawler.token} is a robots.txt token with no user agent of its own: a WAF rule can't match it. Use robots.txt.` } };
  return { crawler, scope: change.scope, effect: change.effect, reverts: null, plan: planChange(site.force.entries, zone.zone, zone.bot, crawler, change.scope, change.effect) };
}

type Refusal = { ok: false; code: "no_change" | "not_ready" | "changed_outside" | "quota" | "too_long" | "not_actionable" | "in_flight"; reason: string };

/** Why the site can't act right now, or null. */
function notReady(site: Site, zone: ZoneRead): Refusal | null {
  if (!site.conn.enabledAt) return { ok: false, code: "not_ready", reason: "Allow / block isn't turned on for this site: an owner or admin turns it on under Setup → Sources → Cloudflare." };
  if (!zone.canRead) return { ok: false, code: "not_ready", reason: zone.error ?? `The token can't read the zone's rules: it needs ${WAF_EDIT}.` };
  if (site.conn.wafEdit === "missing") return { ok: false, code: "not_ready", reason: `The token can't write WAF rules yet: add ${WAF_EDIT} to it in Cloudflare (the token itself doesn't change), then Check again.` };
  const changed = drift(zone.zone, compile(site.force.entries, site.hosts));
  if (changed.length) return { ok: false, code: "changed_outside", reason: `${changed.join("; ")}. AllSight changes nothing until the rule is back as AllSight left it (or removed): fix it in Cloudflare, then Refresh.` };
  return null;
}

/** Everything a preview and an apply share. */
type Computed = { resolved: Resolved; next: Entry[]; want: Compiled; quota: { used: number; after: number; limit: number | null }; hash: string };

function compute(site: Site, zone: ZoneRead, resolved: Resolved): Computed | Refusal {
  const blocked = notReady(site, zone);
  if (blocked) return blocked;
  const { plan } = resolved;
  if (!plan.change) return { ok: false, code: "no_change", reason: plan.reason };
  const want = compile(plan.next, site.hosts);
  for (const rule of [want.allow, want.block]) {
    if (rule && rule.expression.length > MAX_EXPRESSION) {
      return { ok: false, code: "too_long", reason: `AllSight's ${rule.action === "skip" ? "allow" : "block"} rule would be longer than Cloudflare's ${MAX_EXPRESSION}-character limit: fewer folders or pages, or one rule for the whole site.` };
    }
  }
  const used = zone.zone.rules.length;
  const count = (c: { allow: unknown; block: unknown }) => Number(Boolean(c.allow)) + Number(Boolean(c.block));
  const after = used - count(zone.zone) + count(want);
  const limit = CUSTOM_RULE_QUOTA[site.conn.plan ?? ""] ?? null;
  if (limit !== null && after > limit && after > used) {
    return { ok: false, code: "quota", reason: `The zone has ${used} of the ${limit} WAF custom rules its ${site.conn.plan} plan allows; this change needs one more. Remove a rule in Cloudflare, or change an existing AllSight rule instead.` };
  }
  const others = otherRules(zone.zone, resolved.crawler).blocks.map((o) => o.id).sort();
  const hash = createHash("sha256")
    .update(JSON.stringify({ allow: zone.zone.allow, block: zone.zone.block, others, entries: site.force.entries, next: plan.next }))
    .digest("hex")
    .slice(0, 32);
  return { resolved, next: plan.next, want, quota: { used, after, limit }, hash };
}

/** The words of a change: "Block GPTBot on example.com", "Undo: …". */
export function changeTitle(effect: Effect | "default", crawler: Crawler, scope: Scope, host: string, reverting = false): string {
  const where = scopeLabel(scope, host);
  const verb = effect === "block" ? "Block" : effect === "allow" ? "Allow" : "Remove AllSight's rule for";
  return `${reverting ? "Undo: " : ""}${verb} ${crawler.token} on ${where}`;
}

const pastTitle = (title: string) =>
  title.replace(/^(Undo: )?Block /, "$1Blocked ").replace(/^(Undo: )?Allow /, "$1Allowed ").replace(/^(Undo: )?Remove AllSight's rule for /, "$1Removed AllSight's rule for ");

const SEARCH_ENGINES = new Set(["google.googlebot", "microsoft.bingbot", "apple.applebot"]);

function consequences(effect: Effect | "default", crawler: Crawler, where: string): string[] {
  const platform = platformName(crawler);
  const out: string[] = [];
  if (effect === "block") {
    out.push(`${crawler.token} will get 403 Forbidden from Cloudflare on ${where}, before your server sees the request.`);
    if (SEARCH_ENGINES.has(crawler.id)) out.push(`${crawler.token} is also ${platform}'s web search crawler: blocking it takes these pages out of ${platform} Search, not only out of AI answers.`);
    else if (crawler.purpose === "training") out.push(`It collects pages to train ${platform}'s models. Blocking it doesn't take you out of ${platform}'s AI search or answers, which use other crawlers.`);
    else if (crawler.purpose === "search_index") out.push(`${platform}'s AI search uses it to find and refresh pages: new or changed pages on ${where} will stop reaching those results.`);
    else if (crawler.purpose === "user_fetch") out.push(`It fetches a page when someone asks ${platform} about it: those requests will fail, so answers can't read ${where}.`);
    else out.push(`AI agents acting for people won't be able to open ${where}.`);
  } else if (effect === "allow") {
    out.push(`Requests Cloudflare verifies as ${crawler.token} skip the zone's other WAF custom rules on ${where}. Someone faking its user agent doesn't.`);
    out.push(`Allowing it doesn't make it fetch more pages, and doesn't make ${platform} cite them.`);
  } else {
    out.push(`AllSight's rule for ${crawler.token} on ${where} is removed: the zone's other rules decide again.`);
  }
  return out;
}

function conflicts(zone: ZoneRead, crawler: Crawler, effect: Effect | "default"): string[] {
  const out: string[] = [];
  for (const o of otherRules(zone.zone, crawler).blocks) {
    const name = o.kind === "ai_crawl_control" ? "Cloudflare's AI Crawl Control rule" : `The rule "${o.description}"`;
    const how = o.how === "names_it" ? `names ${crawler.token}` : `matches ${crawler.token}'s bot category`;
    out.push(effect === "block" ? `${name} (${o.action}) ${how} too: ${crawler.token} stays blocked by it whatever AllSight does.` : `${name} (${o.action}) ${how}: AllSight's allow rule runs first and skips it for verified ${crawler.token} requests.`);
  }
  if (effect === "allow" && zone.bot?.fightMode) out.push(`Bot Fight Mode is on: it can still challenge ${crawler.token}, and WAF custom rules can't exempt crawlers from it.`);
  if (effect === "block" && otherRules(zone.zone, crawler).allows.length) out.push(`Another rule skips the rest of the custom rules for ${crawler.token}; AllSight's rule is placed first, so it applies before that one.`);
  return out;
}

async function robotsSentence(clientId: string, siteId: string, crawler: Crawler, scope: Scope): Promise<string | null> {
  return inTenant({ organizationIds: [], clientIds: [clientId] }, async (tx) => {
    const site = await siteInfo(tx, clientId, siteId);
    const view = await robotsView(tx, site);
    const access = scope.kind === "site" ? view.site(crawler.token) : view.path(crawler.token, site.primaryHost, scope.path);
    if (access.state === "unknown") return null;
    const rule = access.rule ? ` (${access.rule}${access.line !== undefined ? `, line ${access.line}` : ""})` : "";
    if (access.state === "allowed") return `robots.txt allows ${crawler.token} here${rule}.`;
    const said = access.state === "partial" ? `disallows ${crawler.token} on some paths here` : `disallows ${crawler.token} here`;
    return `robots.txt ${said}${rule}: crawlers that honour robots.txt keep away whatever Cloudflare allows. AllSight doesn't change robots.txt.`;
  });
}

const text = (c: Compiled | { allow: { action: string; expression: string } | null; block: { action: string; expression: string } | null }) => ({
  allow: ruleLines(c.allow),
  block: ruleLines(c.block),
});

// ---- Preview ---------------------------------------------------------------------

export type PreviewResult =
  | { ok: true; title: string; sentence: string; consequences: string[]; robots: string | null; before: { allow: string[]; block: string[] }; after: { allow: string[]; block: string[] }; conflicts: string[]; quota: { used: number; after: number; limit: number | null }; hash: string }
  | Refusal;

export async function previewChange(userId: string, siteId: string, change: ChangeInput): Promise<PreviewResult> {
  const site = await load(userId, siteId, MANAGE);
  const zone = await read(site);
  await withTenant(userId, { siteId, roles: MANAGE }, (tx) => saveSnapshot(tx, site.clientId, siteId, site.conn.connectionId, zone));
  const resolved = await resolve(site, change, zone);
  const computed = compute(site, zone, resolved);
  if ("ok" in computed) return computed;
  const { crawler, scope, effect } = resolved;
  const where = scopeLabel(scope, site.hosts.primaryHost);
  const title = changeTitle(effect, crawler, scope, site.hosts.primaryHost, Boolean(resolved.reverts));
  const verdictNow = site.force.entries.find((e) => entryKey(e.crawlerId, e.scope) === entryKey(crawler.id, scope))?.effect;
  const beforeWords = verdictNow ? `AllSight's rule ${verdictNow === "block" ? "blocks" : "allows"} ${crawler.token} on ${where}` : `AllSight has no rule for ${crawler.token} on ${where}`;
  const plan = resolved.plan as Extract<Plan, { change: true }>;
  const afterWords = plan.to ? `AllSight's rule ${plan.to === "block" ? "blocks" : "allows"} it` : "AllSight has no rule for it";
  return {
    ok: true,
    title,
    sentence: `Before: ${beforeWords}. After: ${afterWords}.`,
    consequences: consequences(effect, crawler, where),
    robots: await robotsSentence(site.clientId, siteId, crawler, scope),
    before: text(zone.zone),
    after: text(computed.want),
    conflicts: conflicts(zone, crawler, effect),
    quota: computed.quota,
    hash: computed.hash,
  };
}

// ---- Apply --------------------------------------------------------------------------

export type ApplyInput = { change: ChangeInput; hash: string; idempotencyKey: string; note: string | null; requestId: string | null };

/** Makes the zone's AllSight rules what `want` says, one call per rule that differs; returns the rule ids written. */
async function writeRules(client: CloudflareClient, zoneId: string, zone: ZoneRules, want: Compiled): Promise<{ allow: string | null; block: string | null }> {
  const ids = { allow: zone.allow?.id ?? null, block: zone.block?.id ?? null };
  if (!zone.rulesetId) {
    const list = [want.allow, want.block].filter((r): r is RuleInput => Boolean(r));
    if (!list.length) return { allow: null, block: null };
    const made = await createCustomRules(client, zoneId, list);
    return { allow: made.rules.find((r) => r.ref === want.allow?.ref)?.id ?? null, block: made.rules.find((r) => r.ref === want.block?.ref)?.id ?? null };
  }
  // The block rule first, then the allow rule, each put at the top: the allow rule ends up first.
  for (const kind of ["block", "allow"] as const) {
    const live = zone[kind];
    const rule = want[kind];
    if (sameRule(live, rule)) continue;
    if (rule && !live) {
      const res = await addRule(client, zoneId, zone.rulesetId, rule, { index: 1 });
      ids[kind] = (res.rules.find((r) => r.ref === rule.ref) ?? res.rules[0])?.id ?? null;
    } else if (rule && live) {
      await updateRule(client, zoneId, zone.rulesetId, live.id, rule);
    } else if (live) {
      await deleteRule(client, zoneId, zone.rulesetId, live.id);
      ids[kind] = null;
    }
  }
  return ids;
}

export async function applyChange(userId: string, siteId: string, input: ApplyInput): Promise<{ actionId: string }> {
  await prepareAudit();
  // A retried apply (same key) is the same action.
  const existing = await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ action_id: string }>("select action_id from core.integration_actions where client_id = $1 and idempotency_key = $2", [clientId, input.idempotencyKey]);
    return rows[0]?.action_id;
  });
  if (existing) return { actionId: existing };

  const site = await load(userId, siteId, MANAGE);
  const zone = await read(site);
  const resolved = await resolve(site, input.change, zone);
  const computed = compute(site, zone, resolved);
  if ("ok" in computed) throw new RequestError(409, computed.code, computed.reason);
  if (computed.hash !== input.hash) {
    throw new RequestError(409, "changed_since_preview", "The zone's rules changed since the preview (or another change was applied): preview again.");
  }
  const { crawler, scope, effect, reverts } = resolved;
  const before = storedConfig(site.force.entries, zone.zone);
  const requested = { ...storedConfig(computed.next, zone.zone), compiled: computed.want };

  // tx1: the intent, with the before-config.
  let actionId: string;
  try {
    actionId = await withTenant(userId, { siteId, roles: MANAGE }, async (tx) => {
      if (input.requestId) {
        const req = await actionRow(tx, site.clientId, input.requestId);
        if (!req || req.site_id !== siteId || req.status !== "requested") throw new RequestError(404, "not_found", "No open request with that id on this site.");
      }
      const { rows } = await tx.query<{ action_id: string }>(
        `insert into core.integration_actions
           (client_id, site_id, connection_id, status, crawler_id, effect, scope_kind, scope_path, note, requested_by, idempotency_key,
            before_config, requested_config, reverts_action_id, request_id)
         values ($1, $2, $3, 'applying', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning action_id`,
        [site.clientId, siteId, site.conn.connectionId, crawler.id, effect, scope.kind, scope.kind === "site" ? null : scope.path, input.note, userId,
          input.idempotencyKey, JSON.stringify(before), JSON.stringify(requested), reverts?.action_id ?? null, input.requestId],
      );
      return rows[0]!.action_id;
    });
  } catch (err) {
    const constraint = (err as { constraint?: string }).constraint;
    if (constraint === "integration_actions_one_applying") throw new RequestError(409, "in_flight", "Another change to this site's Cloudflare rules is being applied. Try again in a minute.");
    if (constraint === "integration_actions_client_id_idempotency_key_key") {
      const again = await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) =>
        (await tx.query<{ action_id: string }>("select action_id from core.integration_actions where client_id = $1 and idempotency_key = $2", [clientId, input.idempotencyKey])).rows[0]?.action_id);
      if (again) return { actionId: again };
    }
    throw err;
  }

  // The provider calls, outside any transaction.
  const client = cloudflareClient(site.token);
  let ids: { allow: string | null; block: string | null };
  try {
    ids = await writeRules(client, site.conn.zoneId, zone.zone, computed.want);
  } catch (err) {
    await fail(site, actionId, userId, err);
    throw providerRefusal(err);
  }
  let after: ZoneRead;
  try {
    after = await readZone(site.token, site.conn.zoneId, siteId, ids);
  } catch (err) {
    // Cloudflare took the change and didn't answer the read: reconcile completes it.
    log.error(`action ${actionId}: read-back failed; reconcile will complete it:`, err);
    return { actionId };
  }
  const off = drift(after.zone, computed.want);
  if (off.length) {
    await fail(site, actionId, userId, new Error(`Cloudflare's rules don't match what AllSight sent: ${off.join("; ")}`));
    throw new RequestError(502, "provider_mismatch", `Cloudflare's rules don't match what AllSight sent (${off.join("; ")}). Nothing was recorded as a decision; Refresh to see the zone.`);
  }
  // tx2: the result, the decision, the audit row, the verify job.
  await inTenant({ organizationIds: [], clientIds: [site.clientId] }, async (tx) => {
    const row = (await actionRow(tx, site.clientId, actionId))!;
    await complete(tx, site, row, after, computed.next, userId, false);
  });
  return { actionId };
}

/** Marks an action failed. When part of it went through, puts the zone's AllSight rules back as they were first. */
async function fail(site: Site, actionId: string, userId: string | null, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  let undone = "";
  try {
    const now = await readZone(site.token, site.conn.zoneId, site.siteId, site.force.ruleIds);
    const before = compile(site.force.entries, site.hosts);
    if (drift(now.zone, before).length) {
      await writeRules(cloudflareClient(site.token), site.conn.zoneId, now.zone, before);
      undone = " The part Cloudflare had taken was undone.";
    }
    await inTenant({ organizationIds: [], clientIds: [site.clientId] }, (tx) => saveSnapshot(tx, site.clientId, site.siteId, site.conn.connectionId, now));
  } catch (undoErr) {
    log.error(`action ${actionId}: couldn't put the zone back:`, undoErr);
    undone = " AllSight couldn't put back the part Cloudflare had taken: Refresh, and check the zone's custom rules.";
  }
  const permission = err instanceof CloudflareError && (err.kind === "permission" || err.kind === "auth");
  await inTenant({ organizationIds: [], clientIds: [site.clientId] }, async (tx) => {
    await tx.query(
      `update core.integration_actions set status = 'failed', error = $3, finished_at = now(), updated_at = now()
        where client_id = $1 and action_id = $2 and status = 'applying'`,
      [site.clientId, actionId, `${message}${undone}`.slice(0, 2000)],
    );
    if (permission) {
      await tx.query("update core.connections set waf_edit = 'missing', waf_checked_at = now() where client_id = $1 and connection_id = $2", [site.clientId, site.conn.connectionId]);
    }
    await audit(tx, { clientId: site.clientId, siteId: site.siteId, actorUserId: userId, event: "cloudflare.action.apply", target: actionId, outcome: "failed", details: { error: message.slice(0, 500), undone: Boolean(undone) } });
  });
}

/** tx2: applied, with the after-config and rule ids; the decision; the audit row; the verify job. */
async function complete(tx: Tx, site: Pick<Site, "clientId" | "siteId" | "conn" | "hosts">, row: ActionRow, after: ZoneRead, entries: Entry[], actorUserId: string, repaired: boolean): Promise<void> {
  const crawler = crawlerOf(row.crawler_id)!;
  const scope = scopeOf(row);
  const reverting = Boolean(row.reverts_action_id);
  const title = pastTitle(changeTitle(row.effect, crawler, scope, site.hosts.primaryHost, reverting)).slice(0, 200);
  const ruleIds = [after.zone.allow?.id ? `allow:${after.zone.allow.id}` : null, after.zone.block?.id ? `block:${after.zone.block.id}` : null].filter(Boolean).join(" ");
  const decisionId = await insertDecision(tx, site.clientId, site.siteId, actorUserId, {
    title,
    category: "edge_permissions",
    occurredAt: new Date(),
    endedAt: null,
    status: "done",
    description: `Applied through Cloudflare: AllSight's WAF custom rules on ${site.conn.zoneName}${ruleIds ? ` (${ruleIds})` : ""}.`,
    notes: row.note,
    urls: scope.kind === "site" ? [] : [scope.path],
    platforms: PLATFORMS.some((p) => p.id === crawler.platform) ? [crawler.platform] : [],
    prompts: [],
    responsibleUserId: null,
    expected: null,
  });
  await tx.query("update core.decisions set source = 'integration_action' where client_id = $1 and decision_id = $2", [site.clientId, decisionId]);
  await recordEvent(tx, site.clientId, decisionId, actorUserId, repaired ? "Applied through Cloudflare (record completed by AllSight's reconcile job)" : "Applied through Cloudflare");
  await tx.query(
    `update core.integration_actions
        set status = 'applied', after_config = $3, provider_ref = $4, decision_id = $5, applied_at = now(), finished_at = now(), repaired = $6,
            verification = $7, updated_at = now()
      where client_id = $1 and action_id = $2`,
    [site.clientId, row.action_id, JSON.stringify(storedConfig(entries, after.zone)), ruleIds || null, decisionId, repaired,
      JSON.stringify({ config: "confirmed", checkedAt: after.readAt.toISOString() } satisfies Verification)],
  );
  await saveSnapshot(tx, site.clientId, site.siteId, site.conn.connectionId, after);
  await tx.query("update core.connections set waf_edit = 'granted', waf_checked_at = now() where client_id = $1 and connection_id = $2", [site.clientId, site.conn.connectionId]);
  if (row.reverts_action_id) {
    const original = (await actionRow(tx, site.clientId, row.reverts_action_id))!;
    await tx.query("update core.integration_actions set status = 'reverted', updated_at = now() where client_id = $1 and action_id = $2", [site.clientId, original.action_id]);
    if (original.decision_id) {
      await tx.query("update core.decisions set status = 'reverted' where client_id = $1 and decision_id = $2", [site.clientId, original.decision_id]);
      await recordEvent(tx, site.clientId, original.decision_id, actorUserId, "Reverted through Cloudflare");
    }
  }
  if (row.request_id) {
    await tx.query("update core.integration_actions set status = 'fulfilled', updated_at = now() where client_id = $1 and action_id = $2 and status = 'requested'", [site.clientId, row.request_id]);
  }
  await audit(tx, {
    clientId: site.clientId,
    siteId: site.siteId,
    actorUserId,
    event: reverting ? "cloudflare.action.undo" : "cloudflare.action.apply",
    target: row.action_id,
    outcome: "ok",
    details: { crawler: crawler.id, effect: row.effect, scope, ruleIds, decisionId, repaired, reverts: row.reverts_action_id },
  });
  await enqueue(tx, "actions.verify", { clientId: site.clientId, actionId: row.action_id }, { startAfter: VERIFY_FIRST_S });
}

// ---- Requests ------------------------------------------------------------------------

/** Someone who can't apply asks for a change; an owner or admin applies or dismisses it. */
export async function requestChange(userId: string, siteId: string, change: { crawlerId: string; effect: Effect; scope: Scope }, note: string | null): Promise<{ actionId: string }> {
  const crawler = crawlerOf(change.crawlerId);
  if (!crawler) throw new RequestError(400, "invalid_input", "crawlerId must be a crawler from AllSight's registry, such as openai.gptbot.");
  if (!actionable(crawler)) throw new RequestError(400, "not_actionable", `${crawler.token} is a robots.txt token with no user agent: a WAF rule can't match it.`);
  await prepareAudit();
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const conn = await edgeConnection(tx, clientId!, siteId);
    const scopePath = change.scope.kind === "site" ? null : change.scope.path;
    const { rows: open } = await tx.query<{ action_id: string }>(
      `select action_id from core.integration_actions
        where client_id = $1 and site_id = $2 and status = 'requested' and crawler_id = $3 and effect = $4 and scope_kind = $5 and scope_path is not distinct from $6`,
      [clientId, siteId, crawler.id, change.effect, change.scope.kind, scopePath],
    );
    if (open[0]) return { actionId: open[0].action_id };
    const { rows } = await tx.query<{ action_id: string }>(
      `insert into core.integration_actions (client_id, site_id, connection_id, status, crawler_id, effect, scope_kind, scope_path, note, requested_by)
       values ($1, $2, $3, 'requested', $4, $5, $6, $7, $8, $9) returning action_id`,
      [clientId, siteId, conn?.connectionId ?? null, crawler.id, change.effect, change.scope.kind, scopePath, note, userId],
    );
    await audit(tx, { clientId: clientId!, siteId, actorUserId: userId, event: "cloudflare.action.request", target: rows[0]!.action_id, outcome: "ok", details: { crawler: crawler.id, effect: change.effect, scope: change.scope } });
    return { actionId: rows[0]!.action_id };
  });
}

export async function dismissRequest(userId: string, siteId: string, actionId: string): Promise<void> {
  await prepareAudit();
  await withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const { rowCount } = await tx.query(
      "update core.integration_actions set status = 'dismissed', updated_at = now() where client_id = $1 and site_id = $2 and action_id = $3 and status = 'requested'",
      [clientId, siteId, actionId],
    );
    if (!rowCount) throw new RequestError(404, "not_found", "No open request with that id on this site.");
    await audit(tx, { clientId: clientId!, siteId, actorUserId: userId, event: "cloudflare.action.dismiss", target: actionId, outcome: "ok" });
  });
}

// ---- Verify ------------------------------------------------------------------------------

/** Reads the rules back and looks for the crawler's first request with the new answer. Jobs schedule the next look. */
export async function verifyAction(clientId: string, actionId: string, options: { userId?: string; now?: Date } = {}): Promise<void> {
  const now = options.now ?? new Date();
  const loaded = await inTenant({ organizationIds: [], clientIds: [clientId] }, async (tx) => {
    const row = await actionRow(tx, clientId, actionId);
    if (!row || !["applied", "verified"].includes(row.status) || !row.after_config || !row.connection_id) return null;
    const conn = await edgeConnection(tx, clientId, row.site_id);
    if (!conn || conn.connectionId !== row.connection_id) return { row, conn: null, token: null, hosts: null, force: null };
    const secret = await connectionToken(tx, clientId, conn.connectionId);
    return { row, conn, token: secret?.reveal().token ?? null, hosts: await siteHosts(tx, clientId, row.site_id), force: await inForce(tx, clientId, row.site_id) };
  });
  if (!loaded) return;
  const { row } = loaded;
  const after = row.after_config!;
  const verification: Verification = { ...row.verification, checkedAt: now.toISOString() };
  let zone: ZoneRead | null = null;
  if (!loaded.conn || !loaded.token) {
    verification.note = "The Cloudflare connection this was applied through is gone: AllSight can't read the rule back.";
  } else {
    try {
      zone = await readZone(loaded.token, loaded.conn.zoneId, row.site_id, loaded.force!.ruleIds);
      if (!zone.canRead) verification.note = zone.error ?? "The token can't read the zone's rules.";
      else {
        // The zone as AllSight left it, and this action's entry still the one in force (a later action may have changed it).
        const off = drift(zone.zone, compile(loaded.force!.entries, loaded.hosts!));
        const key = entryKey(row.crawler_id, scopeOf(row));
        const entryOf = (entries: Entry[]) => entries.find((e) => entryKey(e.crawlerId, e.scope) === key)?.effect ?? null;
        if (off.length) verification.config = off.every((o) => o.includes("missing")) ? "missing" : "changed";
        else if (entryOf(loaded.force!.entries) !== entryOf(after.entries)) {
          verification.config = "changed";
          verification.note = "A later action changed this crawler's rule here.";
        } else verification.config = "confirmed";
      }
    } catch (err) {
      if (!(err instanceof CloudflareError)) throw err;
      verification.note = `Cloudflare didn't answer the read-back: ${err.message}`;
    }
  }
  const crawler = crawlerOf(row.crawler_id)!;
  const scope = scopeOf(row);
  await inTenant({ organizationIds: [], clientIds: [clientId] }, async (tx) => {
    let verifiedAt: Date | null = null;
    if (row.status === "applied" && row.effect !== "default" && row.applied_at && loaded.hosts) {
      const evidence = await firstAnswer(tx, clientId, row.site_id, crawler.id, scope, row.effect, row.applied_at, loaded.hosts.hosts);
      if (evidence) {
        verifiedAt = evidence.hour;
        verification.evidence = `${crawler.token} got ${evidence.status} on ${evidence.path} in the hour from ${evidence.hour.toISOString().slice(0, 16).replace("T", " ")} UTC (Cloudflare's analytics, sampled).`;
        delete verification.note;
      } else if (now.getTime() - row.applied_at.getTime() >= VERIFY_FOR_MS) {
        verification.note = `Not yet verified: no ${crawler.token} request through Cloudflare with the new answer in 72 hours. That's a note, not a failure: it may not have visited.`;
      } else if (!options.userId) {
        await enqueue(tx, "actions.verify", { clientId, actionId }, { startAfter: VERIFY_AGAIN_S });
      }
    } else if (row.effect === "default" && !verification.note) {
      verification.note = "Nothing to watch for: AllSight's rule was removed, so the zone's other rules decide.";
    }
    await tx.query(
      `update core.integration_actions set verification = $3, status = case when $4::timestamptz is not null then 'verified' else status end,
              verified_at = coalesce(verified_at, $4), updated_at = now()
        where client_id = $1 and action_id = $2`,
      [clientId, actionId, JSON.stringify(verification), verifiedAt],
    );
    if (zone && loaded.conn) await saveSnapshot(tx, clientId, row.site_id, loaded.conn.connectionId, zone);
    if (verifiedAt && row.decision_id) await recordEvent(tx, clientId, row.decision_id, row.requested_by, `Verified: ${verification.evidence}`);
  });
}

/** The crawler's first Cloudflare row after the change with the answer it should now get. */
async function firstAnswer(tx: Tx, clientId: string, siteId: string, crawlerId: string, scope: Scope, effect: Effect, since: Date, hosts: string[]) {
  const path = scope.kind === "site" ? "" : scope.kind === "folder" ? "and starts_with(path, $6)" : "and path = $6";
  const status = effect === "block" ? "status = 403" : "status < 400";
  const { rows } = await tx.query<{ hour: Date; path: string; status: number }>(
    `select hour, path, status from facts.cloudflare_rows
      where client_id = $1 and site_id = $2 and crawler_id = $3 and hour >= date_trunc('hour', $4::timestamptz) + interval '1 hour'
        and host = any($5) and ${status} ${path}
      order by hour limit 1`,
    [clientId, siteId, crawlerId, since, hosts, ...(scope.kind === "site" ? [] : [scope.path])],
  );
  return rows[0] ?? null;
}

/** Verify now, for a person: the same checks, no next look scheduled. */
export async function verifyNow(userId: string, siteId: string, actionId: string): Promise<void> {
  const clientId = await withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const row = await actionRow(tx, clientId!, actionId);
    if (!row || row.site_id !== siteId) throw new RequestError(404, "not_found", "No such action on this site.");
    return clientId!;
  });
  await verifyAction(clientId, actionId, { userId });
}

// ---- Reconcile ----------------------------------------------------------------------------

/** actions.reconcile: every action stuck in applying is completed (the zone has it) or failed (it doesn't). */
export async function reconcileStuck(olderThan = "10 minutes"): Promise<number> {
  const { rows } = await db().query<{ client_id: string; action_id: string }>("select client_id, action_id from ops.stuck_actions($1::interval)", [olderThan]);
  for (const r of rows) {
    try {
      await reconcileAction(r.client_id, r.action_id);
    } catch (err) {
      log.error(`reconcile ${r.action_id} failed:`, err);
    }
  }
  return rows.length;
}

async function reconcileAction(clientId: string, actionId: string): Promise<void> {
  await prepareAudit();
  const loaded = await inTenant({ organizationIds: [], clientIds: [clientId] }, async (tx) => {
    const row = await actionRow(tx, clientId, actionId);
    if (!row || row.status !== "applying") return null;
    const conn = await edgeConnection(tx, clientId, row.site_id);
    const secret = conn && conn.connectionId === row.connection_id ? await connectionToken(tx, clientId, conn.connectionId) : undefined;
    return { row, conn, token: secret?.reveal().token ?? null, hosts: await siteHosts(tx, clientId, row.site_id), force: await inForce(tx, clientId, row.site_id) };
  });
  if (!loaded) return;
  const { row } = loaded;
  const failWith = (error: string) =>
    inTenant({ organizationIds: [], clientIds: [clientId] }, async (tx) => {
      await tx.query("update core.integration_actions set status = 'failed', error = $3, finished_at = now(), updated_at = now() where client_id = $1 and action_id = $2 and status = 'applying'", [
        clientId,
        actionId,
        error,
      ]);
      await audit(tx, { clientId, siteId: row.site_id, actorUserId: null, event: "cloudflare.action.reconcile", target: actionId, outcome: "failed", details: { error } });
    });
  if (!loaded.conn || !loaded.token || !row.requested_config) return void (await failWith("The Cloudflare connection is gone: AllSight can't tell whether the change went through."));
  const zone = await readZone(loaded.token, loaded.conn.zoneId, row.site_id, loaded.force.ruleIds);
  if (!zone.canRead) return void (await failWith(zone.error ?? "The token can't read the zone's rules."));
  const want = compile(row.requested_config.entries, loaded.hosts);
  if (drift(zone.zone, want).length) {
    return void (await failWith("The change didn't reach Cloudflare (AllSight stopped before recording an answer): the zone doesn't have it. Nothing was recorded as a decision."));
  }
  const site = { clientId, siteId: row.site_id, conn: loaded.conn, hosts: loaded.hosts };
  await inTenant({ organizationIds: [], clientIds: [clientId] }, async (tx) => {
    const fresh = await actionRow(tx, clientId, actionId);
    if (fresh?.status !== "applying") return;
    await complete(tx, site, fresh, zone, row.requested_config!.entries, row.requested_by, true);
  });
}

// ---- The daily read ------------------------------------------------------------------------

/** actions.sync: every live Cloudflare connection's rules read again, for the access display and readiness. */
export async function syncRules(): Promise<number> {
  const { rows } = await db().query<{ client_id: string; site_id: string; connection_id: string }>("select client_id, site_id, connection_id from ops.live_connections('cloudflare')");
  let read = 0;
  for (const r of rows) {
    try {
      const loaded = await inTenant({ organizationIds: [], clientIds: [r.client_id] }, async (tx) => {
        const conn = await edgeConnection(tx, r.client_id, r.site_id);
        if (!conn || conn.connectionId !== r.connection_id) return null;
        const secret = await connectionToken(tx, r.client_id, conn.connectionId);
        return secret ? { conn, token: secret.reveal().token, force: await inForce(tx, r.client_id, r.site_id) } : null;
      });
      if (!loaded) continue;
      const zone = await readZone(loaded.token, loaded.conn.zoneId, r.site_id, loaded.force.ruleIds);
      await inTenant({ organizationIds: [], clientIds: [r.client_id] }, (tx) => saveSnapshot(tx, r.client_id, r.site_id, r.connection_id, zone));
      read++;
    } catch (err) {
      log.error(`rules read for connection ${r.connection_id} failed:`, err);
    }
  }
  return read;
}
