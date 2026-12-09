// Cloudflare's Rulesets API for a zone's WAF custom rules: the calls behind
// allow / block an AI crawler (D15). Checked 2026-10-20:
//
//   GET    /zones/{zone}/rulesets/phases/http_request_firewall_custom/entrypoint   the zone's custom rules (404: none yet)
//   PUT    /zones/{zone}/rulesets/phases/http_request_firewall_custom/entrypoint   creates it, with its rules
//   POST   /zones/{zone}/rulesets/{ruleset}/rules[?dry_run=true]                    adds a rule (dry_run: validates, persists nothing)
//   PATCH  /zones/{zone}/rulesets/{ruleset}/rules/{rule}                            replaces one rule
//   DELETE /zones/{zone}/rulesets/{ruleset}/rules/{rule}                            removes one rule
//   GET    /zones/{zone}/bot_management                                             the zone's bot settings ("Block AI bots")
//
// https://developers.cloudflare.com/waf/custom-rules/create-api/ ,
// https://developers.cloudflare.com/api/resources/rulesets/subresources/rules/methods/create/ ,
// https://developers.cloudflare.com/ai-crawl-control/configuration/ai-crawl-control-with-waf/
//
// Reading needs Zone WAF Read; writing needs Zone WAF Edit ("Zone WAF Write"
// in the API reference). Every write answers with the whole ruleset as it is
// now, so the caller always has the after-config. Cloudflare has no endpoint
// that lists a scoped token's own permissions (token.ts), so write access is
// checked with a dry run, which persists nothing.

import { CloudflareError, type CloudflareClient } from "./client.ts";

export const CUSTOM_PHASE = "http_request_firewall_custom";

/** WAF custom rules per zone by plan (https://developers.cloudflare.com/waf/custom-rules/, 2026-10-20). */
export const CUSTOM_RULE_QUOTA: Record<string, number> = { free: 5, pro: 20, business: 100, enterprise: 1000 };

/** A rule as Cloudflare returns it. */
export type Rule = {
  id: string;
  ref?: string;
  version?: string;
  action: string;
  expression: string;
  description?: string;
  enabled?: boolean;
  action_parameters?: Record<string, unknown>;
  logging?: { enabled: boolean };
  last_updated?: string;
};

/** A rule as AllSight sends it. */
export type RuleInput = Omit<Rule, "id" | "version" | "last_updated">;

export type Ruleset = { id: string; version: string; last_updated?: string; rules: Rule[] };

export type Position = { index: number } | { before: string } | { after: string };

type RulesetResult = { id: string; version?: string; last_updated?: string; rules?: Rule[] };

const entrypoint = (zoneId: string) => `/zones/${zoneId}/rulesets/phases/${CUSTOM_PHASE}/entrypoint`;
const rules = (zoneId: string, rulesetId: string) => `/zones/${zoneId}/rulesets/${rulesetId}/rules`;

const toRuleset = (r: RulesetResult): Ruleset => ({ id: r.id, version: String(r.version ?? ""), last_updated: r.last_updated, rules: r.rules ?? [] });

/** The zone's custom rules; null when the zone has none yet (the entrypoint doesn't exist). */
export async function readCustomRules(client: CloudflareClient, zoneId: string): Promise<Ruleset | null> {
  try {
    return toRuleset((await client.rest<RulesetResult>(entrypoint(zoneId))).result);
  } catch (err) {
    if (err instanceof CloudflareError && err.kind === "not_found") return null;
    throw err;
  }
}

/** Creates the zone's custom-rules entrypoint with these rules (only when it doesn't exist: PUT replaces every rule). */
export async function createCustomRules(client: CloudflareClient, zoneId: string, list: RuleInput[]): Promise<Ruleset> {
  const { result } = await client.write<RulesetResult>("PUT", entrypoint(zoneId), { rules: list });
  return toRuleset(result);
}

export async function addRule(client: CloudflareClient, zoneId: string, rulesetId: string, rule: RuleInput, position?: Position): Promise<Ruleset> {
  const { result } = await client.write<RulesetResult>("POST", rules(zoneId, rulesetId), position ? { ...rule, position } : rule);
  return toRuleset(result);
}

export async function updateRule(client: CloudflareClient, zoneId: string, rulesetId: string, ruleId: string, rule: RuleInput): Promise<Ruleset> {
  const { result } = await client.write<RulesetResult>("PATCH", `${rules(zoneId, rulesetId)}/${ruleId}`, rule);
  return toRuleset(result);
}

export async function deleteRule(client: CloudflareClient, zoneId: string, rulesetId: string, ruleId: string): Promise<Ruleset> {
  const { result } = await client.write<RulesetResult>("DELETE", `${rules(zoneId, rulesetId)}/${ruleId}`);
  return toRuleset(result);
}

/**
 * Whether the token may write custom rules, without writing: a dry-run add of
 * a disabled rule that would match nothing. "missing" when Cloudflare refuses the
 * permission; "unchecked" when the zone has no custom rules yet (a dry run
 * needs a ruleset to add to: the first apply creates it, and its answer says).
 */
export async function probeRuleWrite(client: CloudflareClient, zoneId: string, rulesetId: string | null): Promise<"granted" | "missing" | "unchecked"> {
  if (!rulesetId) return "unchecked";
  try {
    await client.write("POST", rules(zoneId, rulesetId), PROBE_RULE, { dry_run: "true" });
    return "granted";
  } catch (err) {
    if (err instanceof CloudflareError && (err.kind === "permission" || err.kind === "auth")) return "missing";
    // Refused for something other than permission: it says nothing either way.
    if (err instanceof CloudflareError && err.kind === "bad_request") return "unchecked";
    throw err;
  }
}

const PROBE_RULE: RuleInput = {
  description: "AllSight: permission check (dry run, never saved)",
  action: "block",
  expression: 'http.request.uri.path eq "/.allsight-permission-check"',
  enabled: false,
};

/** The bot settings that matter here; null when the token can't read them (Bot Management Read). */
export type BotSettings = {
  /** "Block AI bots": block / only_on_ad_pages / disabled. */
  aiBotsProtection: string | null;
  /** AI Labyrinth. */
  crawlerProtection: string | null;
  /** Cloudflare serves a managed robots.txt. */
  robotsTxtManaged: boolean | null;
  fightMode: boolean | null;
};

export async function readBotSettings(client: CloudflareClient, zoneId: string): Promise<BotSettings | null> {
  try {
    const { result } = await client.rest<Record<string, unknown>>(`/zones/${zoneId}/bot_management`);
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
    return {
      aiBotsProtection: str(result.ai_bots_protection),
      crawlerProtection: str(result.crawler_protection),
      robotsTxtManaged: bool(result.is_robots_txt_managed),
      fightMode: bool(result.fight_mode),
    };
  } catch (err) {
    if (err instanceof CloudflareError && (err.kind === "permission" || err.kind === "not_found")) return null;
    throw err;
  }
}
