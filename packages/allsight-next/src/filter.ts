// The filter: the only work done for every request. A user-agent regex, a
// referrer host lookup and a utm_source scan; anything that isn't an AI
// crawler or a visit from an AI assistant stops here, before any network work.
// User-agent tokens match as whole tokens, case-insensitively, like the
// server's classifier: "Googlebot" in "Googlebot/2.1" but not in
// "Googlebot-Image/1.0".

import { AI_REFERRER_HOSTS, AI_USER_AGENT_TOKENS, AI_UTM_SOURCES } from "./patterns.js";
import type { Match, RequestLike } from "./types.js";

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

// Longest first, so the rule names the most specific token.
const TOKENS = [...AI_USER_AGENT_TOKENS].sort((a, b) => b.length - a.length);
const UA_REGEX = new RegExp(`(?<![A-Za-z0-9_-])(?:${TOKENS.map(escapeRegExp).join("|")})(?![A-Za-z0-9_-])`, "i");
const CANONICAL = new Map(TOKENS.map((token) => [token.toLowerCase(), token]));
const REFERRER_HOSTS = new Set(AI_REFERRER_HOSTS);
const UTM_SOURCES = new Set(AI_UTM_SOURCES);

/** The registry token a user agent carries (GPTBot), or null. */
export function matchUserAgent(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const found = UA_REGEX.exec(userAgent);
  return found ? (CANONICAL.get(found[0].toLowerCase()) ?? found[0]) : null;
}

/** The AI assistant host a Referer header points at (chatgpt.com), or null. */
export function matchReferrer(referer: string | null): string | null {
  if (!referer) return null;
  const start = referer.indexOf("://");
  if (start < 0) return null;
  let end = referer.length;
  for (let i = start + 3; i < referer.length; i++) {
    const c = referer.charCodeAt(i);
    // "/", "?", "#" end the host; ":" starts a port.
    if (c === 47 || c === 63 || c === 35 || c === 58) {
      end = i;
      break;
    }
  }
  let host = referer.slice(start + 3, end).toLowerCase();
  for (;;) {
    if (REFERRER_HOSTS.has(host)) return host;
    const dot = host.indexOf(".");
    if (dot < 0) return null;
    host = host.slice(dot + 1);
  }
}

/** The AI utm_source value in a URL (chatgpt.com), or null. */
export function matchUtmSource(url: string): string | null {
  let at = url.indexOf("utm_source=");
  while (at > 0) {
    const before = url.charCodeAt(at - 1);
    if (before === 63 || before === 38) {
      // Preceded by "?" or "&": a real parameter.
      const from = at + "utm_source=".length;
      let to = url.length;
      for (let i = from; i < url.length; i++) {
        const c = url.charCodeAt(i);
        if (c === 38 || c === 35) {
          to = i;
          break;
        }
      }
      let value = url.slice(from, to).replace(/\+/g, " ");
      try {
        value = decodeURIComponent(value);
      } catch {
        // keep it as it came
      }
      value = value.trim().toLowerCase();
      return UTM_SOURCES.has(value) ? value : null;
    }
    at = url.indexOf("utm_source=", at + 1);
  }
  return null;
}

/** A crawler by user agent, else (when humans are on) a visit from an AI assistant by referrer or utm_source. */
export function detect(request: RequestLike, sendHumanReferrals: boolean): Match | null {
  const token = matchUserAgent(request.headers.get("user-agent"));
  if (token) return { kind: "crawler", rule: `ua:${token}` };
  if (!sendHumanReferrals) return null;
  const host = matchReferrer(request.headers.get("referer"));
  const rule = host ? `ref:${host}` : utmRule(request.url);
  if (!rule) return null;
  // A visit is the page itself: not the scripts, fetches and prefetches it makes.
  const dest = request.headers.get("sec-fetch-dest");
  if (dest && dest !== "document") return null;
  if (isPrefetch(request)) return null;
  return { kind: "ai_referral", rule };
}

function utmRule(url: string): string | null {
  const source = matchUtmSource(url);
  return source ? `utm:${source}` : null;
}

function isPrefetch(request: RequestLike): boolean {
  const purpose = request.headers.get("sec-purpose") ?? request.headers.get("purpose");
  return (purpose !== null && purpose.includes("prefetch")) || request.headers.get("next-router-prefetch") !== null;
}

const SKIPPED_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot)$/i;

/** Paths left out even when the app's matcher sends them: Next's build output and images (the `matcher` literal, in code). */
export function isSkippedPath(path: string): boolean {
  return path.startsWith("/_next/static/") || path.startsWith("/_next/image") || SKIPPED_EXTENSION.test(path);
}
