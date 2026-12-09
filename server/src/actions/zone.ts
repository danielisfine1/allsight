// A site's Cloudflare zone, as the actions see it: the live connection (and
// its opt-in), the zone's WAF custom rules read from Cloudflare (outside any
// transaction) and kept per site (core.cloudflare_rules), and the entries
// AllSight's own rules stand for: those of the last applied action.

import { CloudflareError } from "../cloudflare/client.ts";
import { zoneRules, type Entry, type RuleView, type ZoneRules } from "../cloudflare/crawler-rules.ts";
import { readBotSettings, readCustomRules, type BotSettings } from "../cloudflare/rulesets.ts";
import { cloudflareClient } from "../providers.ts";
import type { Tx } from "../tenant.ts";
import { readSecret, type Secret } from "../vault.ts";

export type EdgeConnection = {
  connectionId: string;
  zoneId: string;
  zoneName: string;
  plan: string | null;
  tokenLast4: string | null;
  enabledAt: Date | null;
  enabledBy: string | null;
  wafEdit: "granted" | "missing" | "unchecked" | null;
  wafCheckedAt: Date | null;
};

/** The site's live Cloudflare connection with a zone; undefined when there is none. */
export async function edgeConnection(tx: Tx, clientId: string, siteId: string): Promise<EdgeConnection | undefined> {
  const { rows } = await tx.query<{
    connection_id: string;
    external_id: string;
    external_name: string;
    plan: string | null;
    token_last4: string | null;
    actions_enabled_at: Date | null;
    enabled_by: string | null;
    waf_edit: EdgeConnection["wafEdit"];
    waf_checked_at: Date | null;
  }>(
    `select c.connection_id, c.external_id, c.external_name, c.plan, c.token_last4, c.actions_enabled_at, u.name as enabled_by,
            c.waf_edit, c.waf_checked_at
       from core.connections c left join auth."user" u on u.id = c.actions_enabled_by
      where c.client_id = $1 and c.site_id = $2 and c.source = 'cloudflare' and c.disconnected_at is null and c.external_id is not null
      order by c.created_at desc limit 1`,
    [clientId, siteId],
  );
  const r = rows[0];
  if (!r) return undefined;
  return {
    connectionId: r.connection_id,
    zoneId: r.external_id,
    zoneName: r.external_name,
    plan: r.plan,
    tokenLast4: r.token_last4,
    enabledAt: r.actions_enabled_at,
    enabledBy: r.enabled_by,
    wafEdit: r.waf_edit,
    wafCheckedAt: r.waf_checked_at,
  };
}

export async function connectionToken(tx: Tx, clientId: string, connectionId: string): Promise<Secret<{ token: string }> | undefined> {
  return readSecret<{ token: string }>(tx, { clientId, connectionId, provider: "cloudflare" });
}

export type SiteHosts = { siteId: string; primaryHost: string; hosts: string[] };

export async function siteHosts(tx: Tx, clientId: string, siteId: string): Promise<SiteHosts> {
  const { rows } = await tx.query<{ host: string; is_primary: boolean }>(
    "select host, is_primary from core.site_hosts where client_id = $1 and site_id = $2 and archived_at is null order by is_primary desc, host",
    [clientId, siteId],
  );
  return { siteId, primaryHost: rows.find((r) => r.is_primary)?.host ?? rows[0]!.host, hosts: rows.map((r) => r.host) };
}

/** The zone's rules and bot settings, read now. canRead false (with why) when the token can't read the rules. */
export type ZoneRead = { zone: ZoneRules; bot: BotSettings | null; canRead: boolean; error: string | null; readAt: Date };

export async function readZone(token: string, zoneId: string, siteId: string, knownIds: { allow?: string | null; block?: string | null } = {}): Promise<ZoneRead> {
  const client = cloudflareClient(token);
  try {
    const ruleset = await readCustomRules(client, zoneId);
    const bot = await readBotSettings(client, zoneId);
    return { zone: zoneRules(ruleset, siteId, knownIds), bot, canRead: true, error: null, readAt: new Date() };
  } catch (err) {
    if (err instanceof CloudflareError && (err.kind === "permission" || err.kind === "auth")) {
      const why = err.kind === "auth" ? "Cloudflare rejected the token: it may have been rolled or deleted. Paste a new one under Setup → Sources → Cloudflare." : "The token can't read the zone's WAF rules: it needs Zone → Zone WAF → Read (Edit includes it).";
      return { zone: zoneRules(null, siteId), bot: null, canRead: false, error: why, readAt: new Date() };
    }
    throw err;
  }
}

export async function saveSnapshot(tx: Tx, clientId: string, siteId: string, connectionId: string, read: ZoneRead): Promise<void> {
  await tx.query(
    `insert into core.cloudflare_rules (client_id, site_id, connection_id, read_at, can_read, ruleset_id, ruleset_version, rules, bot_settings, error)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (client_id, site_id) do update
       set connection_id = excluded.connection_id, read_at = excluded.read_at, can_read = excluded.can_read, ruleset_id = excluded.ruleset_id,
           ruleset_version = excluded.ruleset_version, rules = excluded.rules, bot_settings = excluded.bot_settings, error = excluded.error
     where core.cloudflare_rules.read_at <= excluded.read_at`,
    [clientId, siteId, connectionId, read.readAt, read.canRead, read.zone.rulesetId, read.zone.version, JSON.stringify(read.zone.rules),
      read.bot ? JSON.stringify(read.bot) : null, read.error],
  );
}

/** The last read of the site's zone, for the access display; undefined when it was never read (or for another connection). */
export async function loadSnapshot(tx: Tx, clientId: string, siteId: string, connectionId: string, knownIds: { allow?: string | null; block?: string | null } = {}): Promise<ZoneRead | undefined> {
  const { rows } = await tx.query<{ read_at: Date; can_read: boolean; ruleset_id: string | null; ruleset_version: string | null; rules: RuleView[]; bot_settings: BotSettings | null; error: string | null }>(
    `select read_at, can_read, ruleset_id, ruleset_version, rules, bot_settings, error from core.cloudflare_rules
      where client_id = $1 and site_id = $2 and connection_id = $3`,
    [clientId, siteId, connectionId],
  );
  const r = rows[0];
  if (!r) return undefined;
  const ruleset = r.ruleset_id
    ? {
        id: r.ruleset_id,
        version: r.ruleset_version ?? "",
        rules: r.rules.map((v) => ({ id: v.id, ref: v.ref ?? undefined, description: v.description, action: v.action, expression: v.expression, enabled: v.enabled, action_parameters: v.actionParameters ?? undefined })),
      }
    : null;
  return { zone: zoneRules(ruleset, siteId, knownIds), bot: r.bot_settings, canRead: r.can_read, error: r.error, readAt: r.read_at };
}

/** What AllSight's rules in the zone stand for: the entries of the last applied action, and the rule ids it recorded. */
export type InForce = { entries: Entry[]; ruleIds: { allow: string | null; block: string | null }; actionId: string | null };

export type StoredConfig = {
  entries: Entry[];
  rules: { allow: RuleView | null; block: RuleView | null };
  rulesetId: string | null;
  version: string | null;
};

export async function inForce(tx: Tx, clientId: string, siteId: string): Promise<InForce> {
  const { rows } = await tx.query<{ action_id: string; after_config: StoredConfig }>(
    `select action_id, after_config from core.integration_actions
      where client_id = $1 and site_id = $2 and status in ('applied', 'verified', 'reverted') and after_config is not null
      order by applied_at desc nulls last, action_id desc limit 1`,
    [clientId, siteId],
  );
  const after = rows[0]?.after_config;
  return {
    entries: after?.entries ?? [],
    ruleIds: { allow: after?.rules.allow?.id ?? null, block: after?.rules.block?.id ?? null },
    actionId: rows[0]?.action_id ?? null,
  };
}

/** The config to store on an action: the entries and the site's AllSight rules as the zone has them. */
export const storedConfig = (entries: Entry[], zone: ZoneRules): StoredConfig => ({
  entries,
  rules: { allow: zone.allow, block: zone.block },
  rulesetId: zone.rulesetId,
  version: zone.version,
});
