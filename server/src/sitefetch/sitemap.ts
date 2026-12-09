// Sitemaps as sitemaps.org defines them (sitemap@1): a <urlset> of <url>
// entries or a <sitemapindex> of <sitemap> entries, each with a <loc> and an
// optional <lastmod> (W3C datetime); or a plain-text list of URLs, one per
// line. At most 50,000 entries and 50 MiB uncompressed. Read with a small
// scanner rather than an XML library: sitemaps are flat, and nothing here
// resolves entities beyond the five XML predefines (no DTDs, no expansion).

export const SITEMAP_PARSER_VERSION = "sitemap@1";
export const SITEMAP_MAX_BYTES = 50 * 1024 * 1024;
export const SITEMAP_MAX_ENTRIES = 50_000;

export type SitemapEntry = { loc: string; lastmod: string | null };

export type ParsedSitemap = {
  kind: "urlset" | "sitemapindex" | "text" | "unknown";
  entries: SitemapEntry[];
  /** Entries in the file, which can be more than are kept (SITEMAP_MAX_ENTRIES). */
  count: number;
  withLastmod: number;
  invalidLastmod: number;
  /** Every lastmod is the same instant: usually the build date, not when content changed. */
  sameLastmod: boolean;
  offHost: number;
  issues: { severity: "error" | "warning"; issue: string }[];
};

const W3C_DATETIME = /^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?)?)?$/;

const decode = (value: string) =>
  value
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

const tag = (block: string, name: string) => {
  const m = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}\\s*>`, "i").exec(block);
  return m ? decode(m[1]!) : null;
};

export function parseSitemap(body: string, sitemapUrl: string): ParsedSitemap {
  const out: ParsedSitemap = { kind: "unknown", entries: [], count: 0, withLastmod: 0, invalidLastmod: 0, sameLastmod: false, offHost: 0, issues: [] };
  const text = body.replace(/^﻿/, "");
  let host = "";
  try {
    host = new URL(sitemapUrl).hostname;
  } catch {
    // stays empty: no URL is off-host
  }
  const root = /<(?:\w+:)?(urlset|sitemapindex)\b([^>]*)>/i.exec(text);
  const add = (loc: string | null, lastmod: string | null) => {
    out.count++;
    if (!loc) {
      if (out.issues.length < 20) out.issues.push({ severity: "error", issue: `Entry ${out.count} has no <loc>.` });
      return;
    }
    let url: URL;
    try {
      url = new URL(loc);
      if (!/^https?:$/.test(url.protocol)) throw new Error("scheme");
    } catch {
      if (out.issues.length < 20) out.issues.push({ severity: "error", issue: `“${loc.slice(0, 200)}” isn't a full URL: a sitemap lists absolute addresses.` });
      return;
    }
    if (host && url.hostname !== host) out.offHost++;
    if (lastmod !== null) {
      out.withLastmod++;
      if (!W3C_DATETIME.test(lastmod)) out.invalidLastmod++;
    }
    if (out.entries.length < SITEMAP_MAX_ENTRIES) out.entries.push({ loc: url.toString(), lastmod });
  };

  if (root) {
    out.kind = root[1]!.toLowerCase() === "urlset" ? "urlset" : "sitemapindex";
    if (!/xmlns(:\w+)?\s*=\s*["']https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9\/?["']/i.test(root[2]!)) {
      out.issues.push({ severity: "warning", issue: "The root element doesn't declare the sitemaps.org namespace (xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\")." });
    }
    const element = out.kind === "urlset" ? "url" : "sitemap";
    const blocks = new RegExp(`<(?:\\w+:)?${element}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${element}\\s*>`, "gi");
    for (const m of text.matchAll(blocks)) add(tag(m[1]!, "loc"), tag(m[1]!, "lastmod"));
  } else if (/<!doctype html|<html[\s>]/i.test(text.slice(0, 2048))) {
    out.issues.push({ severity: "error", issue: "This is an HTML page, not a sitemap." });
    return out;
  } else if (/^\s*https?:\/\//i.test(text)) {
    out.kind = "text";
    for (const line of text.split(/\r\n|\r|\n/)) if (line.trim()) add(line.trim(), null);
  } else {
    out.issues.push({ severity: "error", issue: "Not a sitemap: no <urlset> or <sitemapindex>, and not a list of URLs." });
    return out;
  }

  if (!out.count) out.issues.push({ severity: "error", issue: out.kind === "sitemapindex" ? "The index lists no sitemaps." : "The sitemap lists no URLs." });
  if (out.count > SITEMAP_MAX_ENTRIES) out.issues.push({ severity: "error", issue: `${out.count.toLocaleString("en")} entries: a sitemap holds at most 50,000. Split it and list the parts in an index.` });
  if (Buffer.byteLength(text, "utf8") > SITEMAP_MAX_BYTES) out.issues.push({ severity: "error", issue: "Over 50 MiB uncompressed: split it." });
  if (out.invalidLastmod) out.issues.push({ severity: "warning", issue: `${out.invalidLastmod} lastmod value${out.invalidLastmod === 1 ? " isn't" : "s aren't"} a W3C date (such as 2026-10-20 or 2026-10-20T09:30:00+00:00).` });
  if (out.offHost) out.issues.push({ severity: "warning", issue: `${out.offHost} URL${out.offHost === 1 ? " is" : "s are"} on another host than the sitemap: crawlers may skip ${out.offHost === 1 ? "it" : "them"}.` });
  const stamps = new Set(out.entries.map((e) => e.lastmod).filter((v): v is string => v !== null));
  out.sameLastmod = out.withLastmod >= 10 && stamps.size === 1;
  return out;
}
