// Cloudflare's Rulesets API for one zone, in memory, for the actions' tests
// and the keyless smoke run: the zone's custom rules start as the recorded
// entrypoint (Cloudflare's "AI Crawl Control" rule naming ClaudeBot and
// Bytespider, and a client's own rule), and every write answers in
// Cloudflare's envelope with the whole ruleset, as the real API does.
// Refusals are the recorded ones (403 "Authentication error" without Zone
// WAF Edit; 404 when the zone has no custom rules yet). Every other call goes
// to fakeCloudflare (token, zones, analytics).

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Rule, Ruleset } from "../cloudflare/rulesets.ts";
import { FIXTURE_TOKEN, fakeCloudflare } from "./fixtures.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

export const RECORDED_ENTRYPOINT = (JSON.parse(read("../cloudflare/fixtures/rules-entrypoint.json")) as { result: Ruleset }).result;

export type FakeRulesOptions = {
  /** The token may write rules (Zone WAF Edit). Default true. */
  wafEdit?: boolean;
  /** The token may read rules (Zone WAF Read). Default true. */
  wafRead?: boolean;
  /** Start with no custom rules at all (the entrypoint 404s). */
  empty?: boolean;
  /** Cloudflare ignores the ref AllSight sends (each rule's ref is its id). */
  ignoreRef?: boolean;
  /** Bot settings ("Block AI bots"…); null answers 403 (no Bot Management Read). */
  bot?: Record<string, unknown> | null;
  /** The nth write (1-based) answers 500. */
  failWrite?: number;
  calls?: string[];
};

export type FakeRules = { fetch: typeof fetch; zone(): Ruleset | null; set(rules: Rule[]): void };

const envelope = (result: unknown, status = 200) =>
  new Response(JSON.stringify({ result, success: status < 300, errors: [], messages: [] }), { status, headers: { "content-type": "application/json" } });
const recorded = (file: string, status: number) => new Response(read(`../cloudflare/fixtures/${file}`), { status, headers: { "content-type": "application/json" } });

const id = () => randomBytes(16).toString("hex");

export function fakeCloudflareRules(host: string, options: FakeRulesOptions = {}): FakeRules {
  const base = fakeCloudflare(host, { calls: options.calls });
  let ruleset: Ruleset | null = options.empty ? null : structuredClone(RECORDED_ENTRYPOINT);
  let writes = 0;

  const stamp = (rule: Partial<Rule>, existing?: Rule): Rule => {
    const ruleId = existing?.id ?? id();
    return {
      id: ruleId,
      version: String(Number(existing?.version ?? 0) + 1),
      action: rule.action!,
      expression: rule.expression!,
      description: rule.description ?? "",
      enabled: rule.enabled ?? true,
      ...(rule.action_parameters ? { action_parameters: rule.action_parameters } : {}),
      ...(rule.logging ? { logging: rule.logging } : {}),
      last_updated: new Date().toISOString(),
      ref: options.ignoreRef ? ruleId : (rule.ref ?? existing?.ref ?? ruleId),
    };
  };
  const bump = () => {
    ruleset!.version = String(Number(ruleset!.version) + 1);
    ruleset!.last_updated = new Date().toISOString();
  };
  const invalid = (rule: Partial<Rule>) => !rule.action || !rule.expression || rule.expression.length > 4096;

  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const m = /\/zones\/([0-9a-f]{32})\/(rulesets\/phases\/http_request_firewall_custom\/entrypoint|rulesets\/([0-9a-f]{32})\/rules(?:\/([0-9a-f]{32}))?|bot_management)$/.exec(url.pathname);
    if (!m) return base(input, init);
    options.calls?.push(`${method} ${url.pathname}${url.search}`);
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${FIXTURE_TOKEN}`) return recorded("rest-unauthorized.json", 401);
    if (m[2] === "bot_management") {
      return options.bot === null ? recorded("rules-forbidden.json", 403) : envelope({ ...JSON.parse(read("../cloudflare/fixtures/bot-management.json")).result, ...options.bot });
    }
    if (method === "GET") {
      if (options.wafRead === false) return recorded("rules-forbidden.json", 403);
      return ruleset ? envelope(ruleset) : recorded("rules-no-entrypoint.json", 404);
    }
    if (options.wafEdit === false) return recorded("rules-forbidden.json", 403);
    const body = init?.body ? (JSON.parse(String(init.body)) as Partial<Rule> & { rules?: Partial<Rule>[]; position?: { index?: number } }) : {};
    if (url.searchParams.get("dry_run") === "true") return envelope(ruleset);
    if (++writes === options.failWrite) return envelope(null, 500);
    if (m[2]!.endsWith("entrypoint")) {
      if (method !== "PUT") return envelope(null, 405);
      const rules = (body.rules ?? []).map((r) => stamp(r));
      if ((body.rules ?? []).some(invalid)) return envelope(null, 400);
      ruleset = { ...structuredClone(RECORDED_ENTRYPOINT), id: id(), version: "1", rules };
      return envelope(ruleset);
    }
    if (!ruleset || ruleset.id !== m[3]) return recorded("rules-no-entrypoint.json", 404);
    const ruleId = m[4];
    if (method === "POST" && !ruleId) {
      if (invalid(body)) return envelope(null, 400);
      const rule = stamp(body);
      const at = Math.max(0, Math.min((body.position?.index ?? ruleset.rules.length + 1) - 1, ruleset.rules.length));
      ruleset.rules.splice(at, 0, rule);
      bump();
      return envelope(ruleset);
    }
    const index = ruleset.rules.findIndex((r) => r.id === ruleId);
    if (index < 0) return envelope(null, 404);
    if (method === "PATCH") {
      if (invalid(body)) return envelope(null, 400);
      ruleset.rules[index] = stamp(body, ruleset.rules[index]);
      bump();
      return envelope(ruleset);
    }
    if (method === "DELETE") {
      ruleset.rules.splice(index, 1);
      bump();
      return envelope(ruleset);
    }
    return envelope(null, 405);
  }) as typeof fetch;

  return {
    fetch: fetchFn,
    zone: () => (ruleset ? structuredClone(ruleset) : null),
    set(rules) {
      ruleset ??= { ...structuredClone(RECORDED_ENTRYPOINT), rules: [] };
      ruleset.rules = structuredClone(rules);
      bump();
    },
  };
}
