// url_norm@1: the one URL normalization (docs/planning/backend/contract-for-ui.md
// §4a, 04 §14). Every source's URLs go through it: log lines, Cloudflare
// paths, tag landings, cited URLs, GA4 and GSC pages, URLs typed into a
// decision. It is pure and versioned, and a page records the version that
// made its key. Changing any rule here, the tracking list included, means a
// new version ("url_norm@2") and an explicit rebuild, never a silent change.
//
//   1. Parse with the WHATWG URL parser (relative input against `base`).
//   2. Drop the scheme from the key (http and https are one page).
//   3. Host: lower case, punycode, no trailing dot, default port dropped. On
//      a site, it must be one of the site's hosts; hosts that merge (www and
//      the apex, by default) become the primary host. Subdomains stay apart.
//   4. Path: escapes of unreserved characters decoded, other escapes in
//      upper-case hex, characters not allowed in a path escaped; dot-segments
//      removed. Case kept unless the site lowercases paths. Duplicate
//      slashes kept.
//   5. Trailing slash removed, except for "/", unless the site keeps it.
//   6. Query dropped, except the site's content parameters, sorted. Tracking
//      parameters (utm_*, gclid, …) are always removed, and returned so the
//      caller can record them as attribution first.
//   7. Fragment dropped. A text fragment (#:~:text=…) is returned as the
//      passage a citation points at.
//   8. Kind from the path, or the content type when known.

import { createHash } from "node:crypto";

export const URL_NORM_VERSION = "url_norm@1";

export type PageKind = "document" | "asset" | "feed" | "robots" | "sitemap" | "llms_txt" | "api";

export type SiteHost = { host: string; isPrimary: boolean; mergeIntoPrimary: boolean };

export type UrlRules = {
  /** The site's hosts. When given, the URL must be on one of them. */
  hosts?: readonly SiteHost[];
  lowercasePaths?: boolean;
  keepTrailingSlash?: boolean;
  /** Query parameters that identify content on the site (WordPress `p`). */
  keptParams?: readonly string[];
  /** Base for relative input: a log line's path against `http://<Host header>`. */
  base?: string;
  /** The response's content type, when known. */
  contentType?: string;
};

export type NormalizedUrl = {
  version: typeof URL_NORM_VERSION;
  /** host + path [+ "?" + kept query]: a page's url_key. */
  key: string;
  /** First 16 bytes of SHA-256 of key: a page's url_hash. */
  hash: Buffer;
  host: string;
  path: string;
  /** The kept query, "" when none. */
  query: string;
  kind: PageKind;
  /** The scheme seen, kept on raw rows. */
  scheme: "http" | "https";
  /** The URL as parsed, for page_variants: query values only for kept parameters. */
  raw: string;
  rawHash: Buffer;
  /** Tracking parameters removed from the query, in order. */
  tracking: [name: string, value: string][];
  /** The text-fragment passage (#:~:text=start,end), or null. */
  textFragment: string | null;
};

export type UrlNormFailure = "invalid_url" | "unsupported_scheme" | "not_on_site" | "too_long";

export class UrlNormError extends Error {
  reason: UrlNormFailure;
  constructor(reason: UrlNormFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const MAX_PATH_BYTES = 2048;
const MAX_KEY_BYTES = 4096;

// Part of url_norm@1: compared lower-case. Any name starting utm_ also counts.
const TRACKING = new Set([
  "gclid", "gbraid", "wbraid", "dclid", "fbclid", "msclkid", "srsltid", "yclid", "twclid", "ttclid",
  "li_fat_id", "igshid", "mc_cid", "mc_eid", "_ga", "_gl", "_hsenc", "_hsmi", "mkt_tok",
]);

export function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("utm_") || TRACKING.has(lower);
}

/**
 * A hostname as typed ("Example.com", "https://www.example.com/", "bücher.de")
 * in url_norm form: "example.com", "www.example.com", "xn--bcher-kva.de".
 */
export function normalizeHost(input: string): string {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
  } catch {
    throw new UrlNormError("invalid_url", `"${input}" is not a host name.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlNormError("unsupported_scheme", `"${input}" is not a web address.`);
  }
  if (url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new UrlNormError("invalid_url", `"${input}" should be a host name only, such as example.com.`);
  }
  const host = url.hostname.replace(/\.+$/, "");
  if (host.length > 253 || !HOSTNAME.test(host)) throw new UrlNormError("invalid_url", `"${input}" is not a host name.`);
  return host;
}

/** Normalizes a URL (url_norm@1). Throws UrlNormError. */
export function normalizeUrl(input: string, rules: UrlRules = {}): NormalizedUrl {
  let url: URL;
  try {
    url = new URL(input.trim(), rules.base);
  } catch {
    throw new UrlNormError("invalid_url", `Not a URL: ${input}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlNormError("unsupported_scheme", `Only http and https URLs have pages: ${input}`);
  }
  const scheme = url.protocol === "https:" ? "https" : "http";
  const seenHost = url.hostname.replace(/\.+$/, "");
  // WHATWG already drops the scheme's default port; any other port is kept.
  const port = url.port ? `:${url.port}` : "";

  let host = seenHost;
  if (rules.hosts) {
    const match = port ? undefined : rules.hosts.find((h) => h.host === seenHost);
    if (!match) throw new UrlNormError("not_on_site", `${seenHost}${port} is not one of the site's hosts.`);
    if (match.mergeIntoPrimary) host = rules.hosts.find((h) => h.isPrimary)?.host ?? seenHost;
  }

  let path = normalizePath(url.pathname, rules.lowercasePaths ?? false);
  if (!rules.keepTrailingSlash) path = path.replace(/\/+$/, "") || "/";

  const kept = new Set(rules.keptParams ?? []);
  const keptPairs: [string, string][] = [];
  const tracking: [string, string][] = [];
  const rawQuery: string[] = [];
  for (const [name, value] of url.searchParams) {
    if (isTrackingParam(name)) {
      tracking.push([name, value]);
      rawQuery.push(encodeQuery(name));
    } else if (kept.has(name)) {
      keptPairs.push([name, value]);
      rawQuery.push(`${encodeQuery(name)}=${encodeQuery(value)}`);
    } else {
      rawQuery.push(encodeQuery(name));
    }
  }
  keptPairs.sort(([a, x], [b, y]) => compare(a, b) || compare(x, y));
  const query = keptPairs.map(([name, value]) => `${encodeQuery(name)}=${encodeQuery(value)}`).join("&");

  const key = `${host}${port}${path}${query ? `?${query}` : ""}`;
  const raw = `${scheme}://${seenHost}${port}${url.pathname}${rawQuery.length ? `?${rawQuery.join("&")}` : ""}`;
  if (Buffer.byteLength(path) > MAX_PATH_BYTES || Buffer.byteLength(key) > MAX_KEY_BYTES || Buffer.byteLength(raw) > MAX_KEY_BYTES) {
    throw new UrlNormError("too_long", `The URL is too long to be a page (paths up to ${MAX_PATH_BYTES} bytes).`);
  }

  return {
    version: URL_NORM_VERSION,
    key,
    hash: hash16(key),
    host,
    path,
    query,
    kind: kindOf(path, rules.contentType),
    scheme,
    raw,
    rawHash: hash16(raw),
    tracking,
    textFragment: textFragment(url.hash),
  };
}

function hash16(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest().subarray(0, 16);
}

// Code-point order, so the result never depends on a locale.
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function encodeQuery(value: string): string {
  return encodeURIComponent(value);
}

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
// Besides unreserved characters, a path may hold these unescaped (RFC 3986 pchar).
const PATH_SAFE = "!$&'()*+,;=:@/";

/**
 * RFC 3986 §6.2.2 on a WHATWG pathname, which already removed dot-segments
 * (including %2e forms) and escaped non-ASCII characters.
 */
function normalizePath(pathname: string, lowercase: boolean): string {
  let out = "";
  for (let i = 0; i < pathname.length; i++) {
    const ch = pathname.charAt(i);
    const hex = pathname.slice(i + 1, i + 3);
    if (ch === "%" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      const decoded = String.fromCharCode(parseInt(hex, 16));
      out += UNRESERVED.test(decoded) ? (lowercase ? decoded.toLowerCase() : decoded) : `%${hex.toUpperCase()}`;
      i += 2;
    } else if (UNRESERVED.test(ch) || PATH_SAFE.includes(ch)) {
      out += lowercase ? ch.toLowerCase() : ch;
    } else {
      // A lone "%", or a character WHATWG leaves as is but RFC 3986 doesn't
      // allow in a path ([ ] | ^ ` { }).
      out += encodeURIComponent(ch);
    }
  }
  return out;
}

/** "#:~:text=[prefix-,]start[,end][,-suffix]" → "start … end". */
function textFragment(hash: string): string | null {
  const at = hash.indexOf(":~:");
  if (at < 0) return null;
  const directive = hash
    .slice(at + 3)
    .split("&")
    .find((part) => part.startsWith("text="));
  if (!directive) return null;
  const parts = directive.slice(5).split(",");
  if (parts.length > 1 && parts[0]!.endsWith("-")) parts.shift();
  if (parts.length > 1 && parts[parts.length - 1]!.startsWith("-")) parts.pop();
  const text = parts.map(decode).join(" … ").trim();
  return text || null;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const ASSET_EXTENSIONS = new Set([
  "css", "js", "mjs", "cjs", "map", "wasm", "webmanifest",
  "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico", "bmp", "tif", "tiff", "heic",
  "woff", "woff2", "ttf", "otf", "eot",
  "mp4", "webm", "mov", "avi", "mkv", "mp3", "wav", "ogg", "oga", "m4a", "flac", "aac",
  "zip", "gz", "tgz", "tar", "rar", "7z", "dmg", "exe", "msi", "apk",
]);

function kindOf(path: string, contentType?: string): PageKind {
  if (path === "/robots.txt") return "robots";
  if (path === "/llms.txt" || path === "/llms-full.txt") return "llms_txt";
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name.includes("sitemap") && /\.xml(\.gz)?$/.test(name)) return "sitemap";

  const type = contentType?.split(";")[0]?.trim().toLowerCase();
  if (type) {
    if (type === "application/rss+xml" || type === "application/atom+xml" || type === "application/feed+json") return "feed";
    if (type === "text/html" || type === "application/xhtml+xml" || type === "application/pdf" || type === "text/plain") {
      return "document";
    }
    if (type === "application/json" || type.endsWith("+json")) return "api";
    if (/^(image|font|audio|video)\//.test(type) || type === "text/css" || type.includes("javascript") || type === "application/wasm") {
      return "asset";
    }
  }

  if (["feed", "rss", "atom", "feed.xml", "rss.xml", "atom.xml"].includes(name) || /\.(rss|atom)$/.test(name)) return "feed";
  const first = path.split("/")[1]?.toLowerCase();
  const extension = /\.([a-z0-9]+)$/.exec(name)?.[1];
  if (first === "api" || first === "wp-json" || first === "graphql" || extension === "json") return "api";
  if (extension && ASSET_EXTENSIONS.has(extension)) return "asset";
  return "document";
}
