// robots.txt as crawlers read it (RFC 9309): groups by user-agent token,
// a crawler follows the groups that name its token (or "*" when none do),
// and for a path the longest matching rule wins, Allow on a tie. Gives the
// rule and line that decide, so the UI can say why (robots_access, §6B).

import type { RobotsAccess } from "../types";

type Rule = { allow: boolean; pattern: string; line: number; text: string };
type Group = { agents: string[]; rules: Rule[] };

export function parseRobots(lines: string[]): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  lines.forEach((raw, i) => {
    const text = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(text);
    if (!m) return;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      return;
    }
    lastWasAgent = false;
    if (!current || (field !== "allow" && field !== "disallow")) return;
    // An empty Disallow allows everything: it isn't a rule.
    if (field === "disallow" && !value) return;
    current.rules.push({ allow: field === "allow", pattern: value, line: i + 1, text: `${field === "allow" ? "Allow" : "Disallow"}: ${value}` });
  });
  return groups;
}

function rulesFor(groups: Group[], token: string): Rule[] {
  const t = token.toLowerCase();
  const named = groups.filter((g) => g.agents.includes(t));
  return (named.length ? named : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`).test(path);
}

/** The rule that decides a path for a token, or null when nothing matches (allowed). */
export function decide(groups: Group[], token: string, path: string): Rule | null {
  let best: Rule | null = null;
  for (const rule of rulesFor(groups, token)) {
    if (!matches(rule.pattern, path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best;
}

/** Access for a token on one path. */
export function accessForPath(groups: Group[], token: string, path: string, since: (line: number) => string | undefined): RobotsAccess {
  const rule = decide(groups, token, path);
  if (!rule || rule.allow) return { state: "allowed", ...(rule ? { rule: rule.text, line: rule.line, since: since(rule.line) } : {}) };
  return { state: "disallowed", rule: rule.text, line: rule.line, since: since(rule.line) };
}

/** Access for a token across the site: disallowed at "/", partial when some paths are, allowed otherwise. */
export function accessForSite(groups: Group[], token: string, since: (line: number) => string | undefined): RobotsAccess {
  const root = accessForPath(groups, token, "/", since);
  if (root.state === "disallowed") return root;
  const blocking = rulesFor(groups, token).filter((r) => !r.allow);
  if (blocking.length) return { state: "partial", rule: blocking.map((r) => r.pattern).join(", "), line: blocking[0].line, since: since(blocking[0].line) };
  return root;
}
