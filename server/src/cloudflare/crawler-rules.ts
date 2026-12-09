// Allow / block AI crawlers as WAF custom rules (D15): what AllSight writes
// into a zone, how it reads a zone's rules back, and what a change would do.
// Pure: no calls, no database.
//
// AllSight never edits Cloudflare's own "AI Crawl Control" rule, nor any rule
// the client wrote: Cloudflare doesn't reflect direct edits of that rule back
// into its AI Crawl Control page, and someone else's rule isn't ours to
// rewrite. Instead each site gets at most two rules of its own, found by
// their ref:
//
//   allsight_<site>_allow   action skip (the rest of the zone's custom rules),
//                           for requests Cloudflare verifies as a known bot
//                           (cf.client.bot), so a spoofed user agent never
//                           skips the client's other rules
//   allsight_<site>_block   action block (403)
//
// Both match only the site's own hosts, put first in the zone's custom rules.
// Their expressions are compiled from a list of entries, one per crawler and
// scope (the whole site, a folder, a page); the most specific entry for a
// path decides, so a block on the site and an allow on /blog/ compile to a
// block that excepts /blog/ and an allow on /blog/. The entries in force are
// the last applied action's (core.integration_actions): when the zone's
// AllSight rules no longer compile from them, someone changed the rules in
// Cloudflare, and AllSight changes nothing until a person looks.

import { CRAWLERS, type Crawler } from "../crawlers/registry.ts";
import type { BotSettings, Rule, RuleInput, Ruleset } from "./rulesets.ts";

export type Effect = "allow" | "block";
export type Scope = { kind: "site" } | { kind: "folder"; path: string } | { kind: "page"; path: string };
export type Entry = { crawlerId: string; scope: Scope; effect: Effect };

/** Cloudflare's limit on one rule's expression is 4 KB. */
export const MAX_EXPRESSION = 4096;

export const scopeKey = (s: Scope): string => (s.kind === "site" ? "site" : `${s.kind}:${s.path}`);
export const entryKey = (crawlerId: string, scope: Scope): string => `${crawlerId}|${scopeKey(scope)}`;

/** "the whole site", "/blog/", "/pricing". */
export const scopeLabel = (s: Scope, host: string): string => (s.kind === "site" ? host : s.path);

const crawlerById = (id: string): Crawler | undefined => CRAWLERS.find((c) => c.id === id);

/** A crawler AllSight can match in a WAF rule: one with a user agent of its own. */
export const actionable = (c: Crawler): boolean => c.uaTokens.length > 0 && c.uaTokens.every((t) => /^[A-Za-z0-9._\-/ ]+$/.test(t));

/** A path a rule may name: starts with "/", printable, no quotes, backslashes or wildcards. A folder ends with "/". */
export function checkScope(value: unknown): Scope | string {
  if (!value || typeof value !== "object") return 'scope must be { kind: "site" } or { kind: "folder" | "page", path }.';
  const { kind, path } = value as { kind?: unknown; path?: unknown };
  if (kind === "site") return { kind: "site" };
  if (kind !== "folder" && kind !== "page") return 'scope.kind must be "site", "folder" or "page".';
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 512 || !/^[\x21-\x7e]+$/.test(path) || /["\\*]/.test(path)) {
    return "scope.path must be a path on the site, such as /blog/ or /pricing (no spaces, quotes or wildcards).";
  }
  if (kind === "folder") {
    if (path === "/") return { kind: "site" };
    return { kind, path: path.endsWith("/") ? path : `${path}/` };
  }
  return { kind, path: path.split("?")[0]! };
}

/** outer applies wherever inner does. */
function covers(outer: Scope, inner: Scope): boolean {
  if (outer.kind === "site") return true;
  if (inner.kind === "site") return false;
  if (outer.kind === "folder") return inner.path.startsWith(outer.path);
  return inner.kind === "page" && inner.path === outer.path;
}

/** Larger is more specific: a page over any folder, a longer folder over a shorter one. */
const specificity = (s: Scope): number => (s.kind === "site" ? 0 : s.kind === "folder" ? 1 + s.path.length : 1_000_000);

/** Canonical order, so the same entries always compile to the same text. */
export function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort(
    (a, b) => a.crawlerId.localeCompare(b.crawlerId) || specificity(a.scope) - specificity(b.scope) || scopeKey(a.scope).localeCompare(scopeKey(b.scope)),
  );
}

/** The AllSight entry that decides a crawler on a scope: the most specific one covering it. */
export function decidingEntry(entries: Entry[], crawlerId: string, scope: Scope): Entry | null {
  let best: Entry | null = null;
  for (const e of entries) {
    if (e.crawlerId !== crawlerId || !covers(e.scope, scope)) continue;
    if (!best || specificity(e.scope) > specificity(best.scope)) best = e;
  }
  return best;
}

// ---- Compiling ----------------------------------------------------------------

export type RuleRefs = { allow: string; block: string };

export const ruleRefs = (siteId: string): RuleRefs => {
  const id = siteId.replaceAll("-", "").toLowerCase();
  return { allow: `allsight_${id}_allow`, block: `allsight_${id}_block` };
};

const quote = (s: string) => `"${s}"`;

const uaMatch = (c: Crawler): string =>
  c.uaTokens.length === 1 ? `http.user_agent contains ${quote(c.uaTokens[0]!)}` : `(${c.uaTokens.map((t) => `http.user_agent contains ${quote(t)}`).join(" or ")})`;

const pathMatch = (s: Scope): string | null =>
  s.kind === "site" ? null : s.kind === "folder" ? `starts_with(http.request.uri.path, ${quote(s.path)})` : `http.request.uri.path eq ${quote(s.path)}`;

function clause(e: Entry, entries: Entry[], verified: boolean): string {
  const crawler = crawlerById(e.crawlerId)!;
  // More specific entries of the other effect inside this scope are carved out: they have their own clause.
  const carved = entries.filter((o) => o.crawlerId === e.crawlerId && o.effect !== e.effect && scopeKey(o.scope) !== scopeKey(e.scope) && covers(e.scope, o.scope));
  const parts = [verified ? "cf.client.bot" : null, uaMatch(crawler), pathMatch(e.scope), ...carved.map((o) => `not ${pathMatch(o.scope)}`)];
  return `(${parts.filter(Boolean).join(" and ")})`;
}

export type Compiled = { allow: RuleInput | null; block: RuleInput | null };

/** The site's AllSight rules for these entries (null: no rule of that kind). */
export function compile(entries: Entry[], site: { siteId: string; primaryHost: string; hosts: string[] }): Compiled {
  const sorted = sortEntries(entries).filter((e) => crawlerById(e.crawlerId));
  const refs = ruleRefs(site.siteId);
  const hosts = `http.host in {${[...new Set(site.hosts)].sort().map(quote).join(" ")}}`;
  const build = (effect: Effect): RuleInput | null => {
    const mine = sorted.filter((e) => e.effect === effect);
    if (!mine.length) return null;
    const expression = `(${hosts}) and (${mine.map((e) => clause(e, sorted, effect === "allow")).join(" or ")})`;
    return effect === "block"
      ? { ref: refs.block, description: `AllSight: AI crawlers blocked on ${site.primaryHost} (managed from AllSight)`, action: "block", expression, enabled: true }
      : {
          ref: refs.allow,
          description: `AllSight: AI crawlers allowed on ${site.primaryHost} (managed from AllSight)`,
          action: "skip",
          action_parameters: { ruleset: "current" },
          expression,
          enabled: true,
          logging: { enabled: true },
        };
  };
  return { allow: build("allow"), block: build("block") };
}

/** Splits an expression on a separator outside parentheses, braces and quotes. */
function splitTop(expr: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let from = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "(" || ch === "{")) depth++;
    else if (!quoted && (ch === ")" || ch === "}")) depth--;
    else if (!quoted && depth === 0 && expr.startsWith(sep, i)) {
      out.push(expr.slice(from, i));
      from = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push(expr.slice(from));
  return out;
}

/** "(x)" → "x" when the parentheses wrap the whole of it. */
const unwrap = (s: string) => (s.startsWith("(") && s.endsWith(")") && balanced(s.slice(1, -1)) ? s.slice(1, -1) : s);

function balanced(s: string): boolean {
  let depth = 0;
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "(") depth++;
    else if (!quoted && ch === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

/** A rule's expression, one clause per line, for the before → after view. */
export function ruleLines(rule: Pick<Rule, "action" | "expression"> | null): string[] {
  if (!rule) return [];
  const [hosts, rest, ...more] = splitTop(rule.expression, " and ");
  if (!hosts || !rest || more.length) return [`${rule.action}: ${rule.expression}`];
  const clauses = splitTop(unwrap(rest), " or ");
  return [`${rule.action} when ${unwrap(hosts)} and one of:`, ...clauses.map((c) => `  ${c}`)];
}

// ---- Reading a zone's rules -----------------------------------------------------

/** A rule in the zone, as the UI and the action record keep it. */
export type RuleView = Pick<Rule, "id" | "action" | "expression"> & { ref: string | null; description: string; enabled: boolean; actionParameters: Record<string, unknown> | null };

export const ruleView = (r: Rule): RuleView => ({
  id: r.id,
  ref: r.ref ?? null,
  description: r.description ?? "",
  action: r.action,
  expression: r.expression,
  enabled: r.enabled !== false,
  actionParameters: r.action_parameters ?? null,
});

export type ZoneRules = {
  rulesetId: string | null;
  version: string | null;
  /** Every custom rule in the zone, in order. */
  rules: RuleView[];
  allow: RuleView | null;
  block: RuleView | null;
};

/** The zone's rules with the site's own picked out, by ref, or by the rule ids an earlier apply recorded. */
export function zoneRules(ruleset: Ruleset | null, siteId: string, knownIds: { allow?: string | null; block?: string | null } = {}): ZoneRules {
  const refs = ruleRefs(siteId);
  const rules = (ruleset?.rules ?? []).map(ruleView);
  const find = (ref: string, id?: string | null) => rules.find((r) => r.ref === ref) ?? (id ? rules.find((r) => r.id === id) : undefined) ?? null;
  return { rulesetId: ruleset?.id ?? null, version: ruleset?.version ?? null, rules, allow: find(refs.allow, knownIds.allow), block: find(refs.block, knownIds.block) };
}

/** The live rule is what AllSight would write (both absent counts as the same). */
export const sameRule = (live: RuleView | null, wanted: RuleInput | null): boolean => {
  if (!live || !wanted) return !live && !wanted;
  return (
    live.action === wanted.action &&
    live.expression === wanted.expression &&
    live.enabled === (wanted.enabled !== false) &&
    JSON.stringify(live.actionParameters ?? null) === JSON.stringify(wanted.action_parameters ?? null)
  );
};

/** What differs between the zone's AllSight rules and what the entries compile to; [] when they match. */
export function drift(zone: ZoneRules, expected: Compiled): string[] {
  const out: string[] = [];
  for (const kind of ["allow", "block"] as const) {
    const live = zone[kind];
    const want = expected[kind];
    if (sameRule(live, want)) continue;
    if (!live) out.push(`AllSight's ${kind} rule is missing from the zone (deleted in Cloudflare?)`);
    else if (!want) out.push(`An AllSight ${kind} rule is in the zone that AllSight has no record of`);
    else out.push(`AllSight's ${kind} rule was changed in Cloudflare${live.enabled ? "" : " (it is turned off)"}`);
  }
  return out;
}

// ---- Other rules that name a crawler ------------------------------------------

const BLOCKING = new Set(["block", "challenge", "js_challenge", "managed_challenge"]);

/** Cloudflare's verified-bot categories for the registry's purposes (https://developers.cloudflare.com/bots/reference/verified-bot-categories/). */
const CATEGORY: Record<Crawler["purpose"], string> = { training: "AI Crawler", search_index: "AI Search", user_fetch: "AI Assistant", agent: "AI Assistant" };
const SEARCH_ENGINES = new Set(["google.googlebot", "microsoft.bingbot", "apple.applebot"]);

export type OtherRule = { id: string; description: string; action: string; kind: "ai_crawl_control" | "rule"; how: "names_it" | "category" };

/** Enabled rules that aren't the site's own and may block (or skip for) this crawler. A heuristic: names its user agent or its category. */
export function otherRules(zone: ZoneRules, crawler: Crawler): { blocks: OtherRule[]; allows: OtherRule[] } {
  const ours = new Set([zone.allow?.id, zone.block?.id].filter(Boolean));
  const tokens = crawler.uaTokens.map((t) => t.toLowerCase());
  const category = SEARCH_ENGINES.has(crawler.id) ? "Search Engine Crawler" : CATEGORY[crawler.purpose];
  const blocks: OtherRule[] = [];
  const allows: OtherRule[] = [];
  for (const r of zone.rules) {
    if (!r.enabled || ours.has(r.id) || r.ref?.startsWith("allsight_")) continue;
    const quoted = [...r.expression.matchAll(/"([^"]*)"/g)].map((m) => m[1]!.toLowerCase());
    const names = quoted.some((q) => tokens.some((t) => q.includes(t)));
    const byCategory = /cf\.verified_bot_category/.test(r.expression) && quoted.some((q) => q === category.toLowerCase());
    if (!names && !byCategory) continue;
    const other: OtherRule = {
      id: r.id,
      description: r.description || "(no description)",
      action: r.action,
      kind: /^ai crawl control$/i.test(r.description.trim()) ? "ai_crawl_control" : "rule",
      how: names ? "names_it" : "category",
    };
    if (BLOCKING.has(r.action)) blocks.push(other);
    else if (r.action === "skip") allows.push(other);
  }
  return { blocks, allows };
}

/** "Block AI bots" covers AI crawlers, not the search engines' main crawlers. */
const botSettingBlocks = (bot: BotSettings | null, crawler: Crawler) => bot?.aiBotsProtection === "block" && !SEARCH_ENGINES.has(crawler.id);

// ---- A crawler's state at the edge -------------------------------------------------

export type EdgeState = "allowed" | "blocked" | "partial" | "unknown";

export type Verdict = {
  state: EdgeState;
  by: { kind: "allsight" | "ai_crawl_control" | "rule" | "bot_settings" | "none"; name: string; ruleId: string | null };
  /** AllSight's entry that decides it here, if any. */
  entry: Entry | null;
  /** On the whole site: AllSight entries for narrower paths that differ from the site's outcome. */
  exceptions: Entry[];
  others: OtherRule[];
};

/** What Cloudflare does with a crawler on a scope, as far as its rules say. */
export function verdict(entries: Entry[], zone: ZoneRules, bot: BotSettings | null, crawler: Crawler, scope: Scope): Verdict {
  const { blocks } = otherRules(zone, crawler);
  const entry = decidingEntry(entries, crawler.id, scope);
  const allsightRule = (effect: Effect) => (effect === "allow" ? zone.allow : zone.block);
  let state: EdgeState;
  let by: Verdict["by"];
  if (entry) {
    state = entry.effect === "allow" ? "allowed" : "blocked";
    by = { kind: "allsight", name: `AllSight's ${entry.effect} rule`, ruleId: allsightRule(entry.effect)?.id ?? null };
    if (entry.effect === "allow" && botSettingBlocks(bot, crawler)) [state, by] = ["blocked", { kind: "bot_settings", name: "Block AI bots", ruleId: null }];
  } else if (blocks.length) {
    state = "blocked";
    by = { kind: blocks[0]!.kind, name: blocks[0]!.kind === "ai_crawl_control" ? "AI Crawl Control" : blocks[0]!.description, ruleId: blocks[0]!.id };
  } else if (botSettingBlocks(bot, crawler)) {
    state = "blocked";
    by = { kind: "bot_settings", name: "Block AI bots", ruleId: null };
  } else {
    state = "allowed";
    by = { kind: "none", name: "No rule names it", ruleId: null };
  }
  const exceptions =
    scope.kind === "site"
      ? sortEntries(entries.filter((e) => e.crawlerId === crawler.id && e.scope.kind !== "site" && (e.effect === "block") !== (state === "blocked")))
      : [];
  if (exceptions.length) state = "partial";
  return { state, by, entry, exceptions, others: blocks };
}

// ---- Planning a change -----------------------------------------------------------

export type Plan =
  | { change: true; next: Entry[]; key: string; from: Effect | null; to: Effect | null }
  | { change: false; reason: string };

const without = (entries: Entry[], key: string) => entries.filter((e) => entryKey(e.crawlerId, e.scope) !== key);

/**
 * The entries after asking to allow or block a crawler on a scope. Blocking
 * adds (or flips) its entry. Allowing removes AllSight's own block when
 * nothing else would still block it there, else adds an allow (skip) entry;
 * when nothing in Cloudflare blocks the crawler there, there is nothing to do.
 */
export function planChange(entries: Entry[], zone: ZoneRules, bot: BotSettings | null, crawler: Crawler, scope: Scope, effect: Effect): Plan {
  const key = entryKey(crawler.id, scope);
  const current = entries.find((e) => entryKey(e.crawlerId, e.scope) === key)?.effect ?? null;
  const set = (to: Effect): Plan => ({ change: true, next: sortEntries([...without(entries, key), { crawlerId: crawler.id, scope, effect: to }]), key, from: current, to });
  if (effect === "block") {
    if (current === "block") return { change: false, reason: `AllSight's rule already blocks ${crawler.token} here.` };
    return set("block");
  }
  if (current === "allow") return { change: false, reason: `AllSight's rule already allows ${crawler.token} here.` };
  const rest = without(entries, key);
  const blockedByAllSight = decidingEntry(rest, crawler.id, scope)?.effect === "block";
  const blockedByOthers = otherRules(zone, crawler).blocks.length > 0;
  if (!blockedByAllSight && !blockedByOthers) {
    if (current === "block") return { change: true, next: sortEntries(prune(rest, crawler)), key, from: "block", to: null };
    if (botSettingBlocks(bot, crawler)) {
      return { change: false, reason: `Cloudflare's "Block AI bots" setting blocks ${crawler.token}, and a WAF rule can't exempt a crawler from it: turn the setting off in Cloudflare (AI Crawl Control).` };
    }
    return { change: false, reason: `No Cloudflare rule AllSight can see blocks ${crawler.token} here, so there is nothing to allow.` };
  }
  return set("allow");
}

/** Without blocks around them, a crawler's narrower allow entries allow nothing that isn't allowed already: dropped. */
function prune(entries: Entry[], crawler: Crawler): Entry[] {
  return entries.filter((e) => {
    if (e.crawlerId !== crawler.id || e.effect !== "allow" || e.scope.kind === "site") return true;
    const rest = without(entries, entryKey(e.crawlerId, e.scope));
    return decidingEntry(rest, crawler.id, e.scope)?.effect === "block";
  });
}

/** Undo: the entry for one crawler and scope back to what it was (null: no entry). */
export function planRestore(entries: Entry[], crawlerId: string, scope: Scope, to: Effect | null): Plan {
  const key = entryKey(crawlerId, scope);
  const current = entries.find((e) => entryKey(e.crawlerId, e.scope) === key)?.effect ?? null;
  if (current === to) return { change: false, reason: "The rule is already as it was before." };
  const next = to ? [...without(entries, key), { crawlerId, scope, effect: to }] : without(entries, key);
  return { change: true, next: sortEntries(next), key, from: current, to };
}
