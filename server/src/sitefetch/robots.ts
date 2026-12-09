// robots.txt as crawlers read it (RFC 9309; robots@1). Every line is kept
// with its number, its directive and anything wrong with it, so the UI can
// say which rule on which line decides a crawler's access, and the readiness
// report can say what's broken.
//
//   Groups      one or more User-agent lines, then their rules. A User-agent
//               line after a rule starts a new group; blank lines and
//               comments don't end one (§2.2). A crawler obeys every group
//               that names its token (case-insensitive, compared on the
//               product token: "GPTBot/1.0" reads as "gptbot"); with none,
//               every "*" group; with none of those either, nothing.
//   Rules       Allow / Disallow with * and a trailing $. The longest
//               matching pattern wins, Allow on a tie (§2.2.2); an empty
//               Disallow is no rule. /robots.txt itself is always allowed.
//               Paths and patterns are compared percent-encoded.
//   Other       Sitemap (anywhere, absolute URLs), Crawl-delay and
//               Content-Signal (Cloudflare's Content Signals Policy:
//               search, ai-input, ai-train = yes | no) in a group.
//
// Strict on purpose: a misspelt field (Dissallow) is an error even where
// Google's parser forgives it, because other crawlers don't. Lines that are
// web-server configuration (.htaccess, nginx) are flagged as such: the BD
// trap where Apache config was pasted into robots.txt
// (bd-agentic-dev-kit/knowledge/patterns/CRAWLER_THROTTLE_403.md).

import type { RobotsAccess } from "../api/contract.ts";

export const ROBOTS_PARSER_VERSION = "robots@1";
/** Google reads the first 500 KiB and ignores the rest. */
export const ROBOTS_MAX_BYTES = 500 * 1024;

export type LineKind = "user_agent" | "allow" | "disallow" | "sitemap" | "crawl_delay" | "content_signal" | "other" | "comment" | "blank" | "invalid";

export type RobotsLine = {
  line: number;
  text: string;
  kind: LineKind;
  group: number | null;
  value: string | null;
  severity?: "error" | "warning";
  issue?: string;
};

export type Rule = { allow: boolean; pattern: string; line: number; text: string };

export type Group = {
  no: number;
  /** token: the product token in lower case (what matching compares); name: as written. */
  agents: { token: string; name: string; line: number }[];
  rules: Rule[];
  crawlDelay: { seconds: number; line: number } | null;
};

export type ContentSignal = { line: number; group: number | null; signals: Partial<Record<"search" | "ai-input" | "ai-train", "yes" | "no">> };

export type ParsedRobots = {
  lines: RobotsLine[];
  groups: Group[];
  sitemaps: { url: string; line: number }[];
  contentSignals: ContentSignal[];
  /** Lines that are web-server configuration, not robots rules. */
  serverConfig: number[];
  /** The body is an HTML page (a site that answers every URL with its app). */
  html: boolean;
  errors: number;
  warnings: number;
};

const FIELDS: Record<string, LineKind> = {
  "user-agent": "user_agent",
  allow: "allow",
  disallow: "disallow",
  sitemap: "sitemap",
  "crawl-delay": "crawl_delay",
  "content-signal": "content_signal",
  host: "other",
  "clean-param": "other",
  "request-rate": "other",
  "visit-time": "other",
  noindex: "other",
};

// Web-server configuration that ends up in robots.txt by mistake: Apache /
// LiteSpeed (.htaccess), nginx, PHP, the WordPress .htaccess block.
const SERVER_CONFIG = [
  /^<\/?(IfModule|IfDefine|Directory|DirectoryMatch|Files|FilesMatch|Location|LocationMatch|VirtualHost|Limit|LimitExcept|RequireAll|RequireAny|RequireNone)\b/i,
  /^(RewriteEngine|RewriteRule|RewriteCond|RewriteBase|RewriteMap|Options|Header|RequestHeader|SetEnvIf|SetEnvIfNoCase|SetEnv|UnsetEnv|BrowserMatch|Require|Order|Satisfy|AddHandler|AddType|AddOutputFilterByType|AddDefaultCharset|AddCharset|AddEncoding|DefaultType|ForceType|SetHandler|php_value|php_flag|php_admin_value|DirectoryIndex|ErrorDocument|Redirect|RedirectMatch|RedirectPermanent|ExpiresActive|ExpiresByType|ExpiresDefault|FileETag|AuthType|AuthName|AuthUserFile|AuthGroupFile|DeflateCompressionLevel|CacheLookup|CacheEnable|LSPHP|ServerSignature|IndexIgnore|LimitRequestBody)\b/i,
  /^(Allow|Deny)\s+from\b/i,
  /^(server|location|listen|root|server_name|proxy_pass|add_header|return|rewrite|try_files|include|fastcgi_pass)\b[^:]*[;{]\s*$/i,
  /^<\?php\b/i,
  /^#\s*(BEGIN|END)\s+(WordPress|LiteSpeed|rlrssslReallySimpleSSL|W3TC|WP Rocket)\b/i,
];

const looksLikeServerConfig = (text: string) => SERVER_CONFIG.some((re) => re.test(text));

/** Edit distance, small strings only (field names). */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length]![b.length]!;
}

function suggestion(field: string): string | null {
  const plain = field.replace(/[\s_]/g, "-");
  let best: string | null = null;
  let bestDistance = 3;
  for (const known of ["user-agent", "allow", "disallow", "sitemap", "crawl-delay", "content-signal"]) {
    const d = distance(plain, known);
    if (d < bestDistance) [best, bestDistance] = [known, d];
  }
  return best;
}

const DISPLAY: Record<string, string> = {
  "user-agent": "User-agent",
  allow: "Allow",
  disallow: "Disallow",
  sitemap: "Sitemap",
  "crawl-delay": "Crawl-delay",
  "content-signal": "Content-Signal",
};

/** Percent-encodes what RFC 9309 compares encoded: octets outside ASCII; %xx in upper case. */
export function encodeOctets(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code > 0x7e || code < 0x21) out += encodeURIComponent(ch);
    else out += ch;
  }
  return out.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase());
}

/** The product token a User-agent value names: "GPTBot/1.0 (+…)" → "gptbot"; "*" stays. */
export function productToken(value: string): string {
  if (value.trim() === "*") return "*";
  return (/^[A-Za-z_-]+/.exec(value.trim())?.[0] ?? "").toLowerCase();
}

export function parseRobots(body: string): ParsedRobots {
  const text = body.replace(/^﻿/, "");
  const head = text.slice(0, 2048).toLowerCase();
  const html = /<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]/.test(head);
  const rawLines = text.split(/\r\n|\r|\n/);
  // A final newline isn't a line of its own.
  if (rawLines.length > 1 && rawLines.at(-1) === "") rawLines.pop();

  const lines: RobotsLine[] = [];
  const groups: Group[] = [];
  const sitemaps: ParsedRobots["sitemaps"] = [];
  const contentSignals: ContentSignal[] = [];
  const serverConfig: number[] = [];
  let current: Group | null = null;
  // Whether the group's last member was a User-agent line, so another one joins it.
  let collectingAgents = false;

  rawLines.forEach((raw, index) => {
    const n = index + 1;
    const trimmed = raw.trim();
    const entry: RobotsLine = { line: n, text: raw, kind: "blank", group: null, value: null };
    lines.push(entry);
    const flag = (severity: "error" | "warning", issue: string) => {
      // The first problem on a line is the one worth saying.
      if (entry.issue) return;
      entry.severity = severity;
      entry.issue = issue;
    };
    if (html) {
      entry.kind = trimmed ? "invalid" : "blank";
      return;
    }
    if (!trimmed) return;
    if (trimmed.startsWith("#")) {
      entry.kind = "comment";
      if (looksLikeServerConfig(trimmed)) serverConfig.push(n);
      return;
    }
    const content = trimmed.replace(/\s*#.*$/, "");
    const m = /^([A-Za-z][A-Za-z0-9_ -]*?)\s*:\s*(.*)$/.exec(content);
    if (!m) {
      entry.kind = "invalid";
      if (looksLikeServerConfig(trimmed)) {
        serverConfig.push(n);
        flag("error", "Web-server configuration, not a robots.txt rule: crawlers skip it, and it shows anyone how your server is set up.");
      } else {
        flag("error", "Not a robots.txt line: a directive is a field, a colon and a value, such as “Disallow: /admin/”.");
      }
      return;
    }
    const name = m[1]!.trim().toLowerCase();
    const value = m[2]!.trim();
    entry.value = value;
    const kind = FIELDS[name];
    if (!kind) {
      entry.kind = "invalid";
      const guess = suggestion(name);
      if (looksLikeServerConfig(trimmed)) {
        serverConfig.push(n);
        flag("error", "Web-server configuration, not a robots.txt rule: crawlers skip it, and it shows anyone how your server is set up.");
      } else {
        flag("error", guess ? `Unknown field “${m[1]!.trim()}”: did you mean “${DISPLAY[guess]}”? Crawlers skip this line.` : `Unknown field “${m[1]!.trim()}”: crawlers skip this line.`);
      }
      return;
    }
    entry.kind = kind;

    if (kind === "user_agent") {
      if (!current || !collectingAgents) {
        current = { no: groups.length + 1, agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      collectingAgents = true;
      entry.group = current.no;
      const token = productToken(value);
      if (!value) flag("error", "User-agent with no name: it matches no crawler.");
      else if (!token) flag("error", `“${value}” isn't a crawler name: it matches no crawler.`);
      else if (token !== "*" && token !== value.toLowerCase()) flag("warning", `Crawlers compare the name only: this line means “${token}”.`);
      if (token) current.agents.push({ token, name: token === "*" ? "*" : value.trim().slice(0, token.length), line: n });
      return;
    }

    if (kind === "sitemap") {
      // A non-group record: it doesn't end or join a group.
      if (!/^https?:\/\/[^\s/]+/i.test(value)) flag("error", "A Sitemap line needs a full URL, such as https://www.example.com/sitemap.xml.");
      else sitemaps.push({ url: value, line: n });
      return;
    }

    if (kind === "other") {
      if (name === "noindex") flag("warning", "Noindex in robots.txt isn't a standard rule: Google stopped reading it in 2019 and AI crawlers never did. Use a meta robots tag or X-Robots-Tag.");
      if (current) entry.group = current.no;
      return;
    }

    // Allow, Disallow, Crawl-delay and Content-Signal belong to a group.
    if (!current) {
      flag("error", "This rule comes before any User-agent line, so it applies to no crawler.");
      return;
    }
    collectingAgents = false;
    entry.group = current.no;

    if (kind === "allow" || kind === "disallow") {
      if (!value) return; // an empty Disallow allows everything; an empty Allow says nothing
      if (/^https?:\/\//i.test(value)) {
        flag("warning", "Rules are paths, not full URLs: crawlers compare this against paths like /page and it never matches.");
      } else if (!value.startsWith("/") && !value.startsWith("*")) {
        flag("warning", `Paths start with “/”: “${value}” never matches; write “/${value}”.`);
      }
      const pattern = encodeOctets(value);
      current.rules.push({ allow: kind === "allow", pattern, line: n, text: `${kind === "allow" ? "Allow" : "Disallow"}: ${value}` });
      return;
    }
    if (kind === "crawl_delay") {
      const seconds = Number(value);
      if (!value || !Number.isFinite(seconds) || seconds < 0) flag("error", "Crawl-delay takes a number of seconds, such as “Crawl-delay: 5”.");
      else current.crawlDelay = { seconds, line: n };
      return;
    }
    // content_signal
    const signals: ContentSignal["signals"] = {};
    for (const part of value.split(",")) {
      const [rawKey, rawValue] = part.split("=").map((s) => s?.trim().toLowerCase());
      if (!rawKey) continue;
      if (rawKey !== "search" && rawKey !== "ai-input" && rawKey !== "ai-train") {
        flag("warning", `Unknown content signal “${rawKey}”: the policy defines search, ai-input and ai-train.`);
        continue;
      }
      if (rawValue !== "yes" && rawValue !== "no") {
        flag("error", `Content signal ${rawKey} must be “yes” or “no”.`);
        continue;
      }
      signals[rawKey] = rawValue;
    }
    if (!Object.keys(signals).length && !entry.issue) flag("error", "Content-Signal lists signals such as “search=yes, ai-train=no”.");
    contentSignals.push({ line: n, group: current.no, signals });
  });

  // A group that names crawlers but has no rules lets them fetch everything,
  // and they don't fall back to "*": usually a forgotten Disallow.
  for (const g of groups) {
    if (g.rules.length || g.crawlDelay) continue;
    const named = g.agents.filter((a) => a.token !== "*");
    if (!named.length) continue;
    const entry = lines[g.agents.at(-1)!.line - 1]!;
    if (entry.issue) continue;
    entry.severity = "warning";
    entry.issue = `No rules follow, so ${named.map((a) => a.name).join(", ")} may fetch every page and ignore the “*” group. Add “Disallow: /” to block, or “Allow: /” to say so.`;
  }
  if (Buffer.byteLength(text, "utf8") > ROBOTS_MAX_BYTES) {
    const last = lines.at(-1);
    if (last && !last.issue) {
      last.severity = "warning";
      last.issue = "The file is over 500 KiB: Google reads only the first 500 KiB.";
    }
  }
  return {
    lines,
    groups,
    sitemaps,
    contentSignals,
    serverConfig,
    html,
    errors: lines.filter((l) => l.severity === "error").length + (html ? 1 : 0),
    warnings: lines.filter((l) => l.severity === "warning").length,
  };
}

/** The groups a crawler obeys: those naming its token, else the "*" groups. */
export function groupsFor(parsed: ParsedRobots, token: string): { groups: Group[]; via: "named" | "wildcard" | "none" } {
  const t = productToken(token);
  const named = parsed.groups.filter((g) => g.agents.some((a) => a.token === t));
  if (named.length) return { groups: named, via: "named" };
  const wildcard = parsed.groups.filter((g) => g.agents.some((a) => a.token === "*"));
  return wildcard.length ? { groups: wildcard, via: "wildcard" } : { groups: [], via: "none" };
}

/**
 * Whether a pattern matches a path (RFC 9309 §2.2.3): * is any run of
 * characters, a final $ anchors the end, and otherwise it's a prefix match.
 * Two pointers with backtracking to the last *: no regular expressions, so a
 * hostile pattern can't make it slow.
 */
export function patternMatches(pattern: string, path: string): boolean {
  let p = pattern;
  let anchored = false;
  if (p.endsWith("$")) {
    anchored = true;
    p = p.slice(0, -1);
  }
  if (!anchored) p += "*";
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < path.length) {
    if (i < p.length && p[i] === "*") {
      star = i++;
      mark = j;
    } else if (i < p.length && p[i] === path[j]) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++mark;
    } else {
      return false;
    }
  }
  while (i < p.length && p[i] === "*") i++;
  return i === p.length;
}

// A token's rules per parsed file, so a whole site's pages (the Pages
// explorer) don't resolve the groups again for every path. Tokens that read
// the same groups (most read "*") share one array, so a caller can evaluate
// each distinct set once per path.
const rulesCache = new WeakMap<ParsedRobots, { byToken: Map<string, Rule[]>; byGroups: Map<string, Rule[]> }>();

export function rulesOf(parsed: ParsedRobots, token: string): Rule[] {
  let cache = rulesCache.get(parsed);
  if (!cache) rulesCache.set(parsed, (cache = { byToken: new Map(), byGroups: new Map() }));
  let rules = cache.byToken.get(token);
  if (!rules) {
    const groups = groupsFor(parsed, token).groups;
    const key = groups.map((g) => g.no).join(",");
    rules = cache.byGroups.get(key);
    if (!rules) cache.byGroups.set(key, (rules = groups.flatMap((g) => g.rules)));
    cache.byToken.set(token, rules);
  }
  return rules;
}

/** The rule among rules that decides a path, or null when none matches (allowed). */
export function decideRules(rules: Rule[], path: string): Rule | null {
  if (!rules.length) return null;
  const target = encodeOctets(path || "/");
  if (target === "/robots.txt") return null;
  let best: Rule | null = null;
  for (const rule of rules) {
    if (!patternMatches(rule.pattern, target)) continue;
    const longer = !best || rule.pattern.length > best.pattern.length;
    const tieAllow = best && rule.pattern.length === best.pattern.length && rule.allow && !best.allow;
    if (longer || tieAllow) best = rule;
  }
  return best;
}

/** The rule that decides a path for a crawler token, or null when none matches (allowed). */
export function decide(parsed: ParsedRobots, token: string, path: string): Rule | null {
  return decideRules(rulesOf(parsed, token), path);
}

/** A crawler's access to one path. */
export function accessForPath(parsed: ParsedRobots, token: string, path: string): Omit<RobotsAccess, "since"> {
  const rule = decide(parsed, token, path);
  if (!rule) return { state: "allowed" };
  return { state: rule.allow ? "allowed" : "disallowed", rule: rule.text, line: rule.line };
}

/** A crawler's access across the site: disallowed at "/", partial when some paths are, allowed otherwise. */
export function accessForSite(parsed: ParsedRobots, token: string): Omit<RobotsAccess, "since"> {
  const root = accessForPath(parsed, token, "/");
  if (root.state === "disallowed") return root;
  const blocking = groupsFor(parsed, token).groups.flatMap((g) => g.rules).filter((r) => !r.allow);
  if (blocking.length) return { state: "partial", rule: blocking.map((r) => r.text.replace(/^Disallow:\s*/, "")).join(", "), line: blocking[0]!.line };
  return root;
}

/** One line per crawler token: which group it reads, for the "why" of an access. */
export function groupNote(parsed: ParsedRobots, token: string): string {
  const { groups, via } = groupsFor(parsed, token);
  if (via === "named") return `Reads the group${groups.length > 1 ? "s" : ""} on line ${groups.map((g) => g.agents[0]!.line).join(", ")} that name${groups.length > 1 ? "" : "s"} it.`;
  if (via === "wildcard") return `No group names it, so it reads the “User-agent: *” group on line ${groups.map((g) => g.agents.find((a) => a.token === "*")!.line).join(", ")}.`;
  return "No group names it and there is no “User-agent: *” group, so no rule applies to it.";
}
