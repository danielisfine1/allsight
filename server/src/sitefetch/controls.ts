// Page-level controls (D21): the directives that keep a page out of indexes
// or answers even when robots.txt allows the fetch. From meta tags (robots,
// or one crawler by name: googlebot, GPTBot, …) and the X-Robots-Tag header,
// which may scope directives to one crawler ("googlebot: noindex").

import { CRAWLERS } from "../crawlers/registry.ts";
import type { HtmlFacts } from "./html.ts";

export type Directive = { directive: string; scope: string; from: "meta" | "header" };

/** Meta names that carry robots directives: robots, and each known crawler's token. */
const META_NAMES = new Set(["robots", "googlebot", "googlebot-news", "bingbot", ...CRAWLERS.map((c) => c.token.toLowerCase())]);
/** X-Robots-Tag directives that take a value after a colon, so "name: value" isn't a crawler scope. */
const VALUED = new Set(["unavailable_after", "max-snippet", "max-image-preview", "max-video-preview"]);

export function controlsOf(facts: HtmlFacts | null, xRobotsTag: string | undefined): Directive[] {
  const out: Directive[] = [];
  for (const m of facts?.metas ?? []) {
    if (!META_NAMES.has(m.name)) continue;
    for (const part of m.content.toLowerCase().split(",")) {
      const directive = part.trim();
      if (directive) out.push({ directive, scope: m.name === "robots" ? "*" : m.name, from: "meta" });
    }
  }
  let scope = "*";
  for (const part of (xRobotsTag ?? "").split(",")) {
    const raw = part.trim().toLowerCase();
    if (!raw) continue;
    const scoped = /^([a-z0-9_-]+)\s*:\s*(.+)$/.exec(raw);
    if (scoped && !VALUED.has(scoped[1]!)) {
      scope = scoped[1]!;
      out.push({ directive: scoped[2]!.trim(), scope, from: "header" });
    } else {
      out.push({ directive: raw, scope, from: "header" });
    }
  }
  return out;
}

const NOINDEX = (d: string) => d === "noindex" || d === "none";
const NOSNIPPET = (d: string) => d === "nosnippet" || /^max-snippet\s*:\s*0$/.test(d);

export function noindexOf(directives: Directive[]): Directive[] {
  return directives.filter((d) => NOINDEX(d.directive));
}

export function nosnippetOf(directives: Directive[]): Directive[] {
  return directives.filter((d) => NOSNIPPET(d.directive));
}

/** The non-standard AI opt-outs some sites use (noai, noimageai): no major crawler documents them. */
export function noaiOf(directives: Directive[]): Directive[] {
  return directives.filter((d) => d.directive === "noai" || d.directive === "noimageai");
}

export const describeDirective = (d: Directive) =>
  `${d.from === "meta" ? `<meta name="${d.scope === "*" ? "robots" : d.scope}">` : `X-Robots-Tag${d.scope === "*" ? "" : ` (${d.scope})`}`}: ${d.directive}`;
