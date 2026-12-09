// llms.txt as the community proposal describes it (https://llmstxt.org;
// llms_txt@1): Markdown with, in order, one H1 naming the site (the only
// required part), an optional "> " summary, optional notes, then H2 sections
// whose list items link to pages: "- [Name](url): notes". A section called
// "Optional" holds links a reader may skip.
//
// Optional, and unconfirmed whether AI providers read it (D21: no OpenAI or
// Google confirmation found on 2026-10-19). The report says so, and adds from
// the logs whether AI crawlers actually requested it.

export const LLMS_PARSER_VERSION = "llms_txt@1";
export const LLMS_MAX_BYTES = 1024 * 1024;

export type LlmsLink = { name: string; url: string; notes: string | null; line: number; section: string };

export type LlmsIssue = { line: number; severity: "error" | "warning"; issue: string };

export type ParsedLlms = {
  title: string | null;
  summary: string | null;
  sections: { title: string; line: number; links: number }[];
  links: LlmsLink[];
  issues: LlmsIssue[];
  /** The body is an HTML page, not Markdown (a site answering every URL with its app). */
  html: boolean;
  lineCount: number;
};

const LINK = /^[-*+]\s+\[([^\]]+)\]\(\s*<?([^)\s>]+)>?\s*\)\s*(?::\s*(.*))?$/;

export function parseLlms(body: string, base: string): ParsedLlms {
  const text = body.replace(/^﻿/, "");
  const html = /<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(text.slice(0, 2048));
  const lines = text.split(/\r\n|\r|\n/);
  const out: ParsedLlms = { title: null, summary: null, sections: [], links: [], issues: [], html, lineCount: lines.length };
  if (html) {
    out.issues.push({ line: 1, severity: "error", issue: "This is an HTML page, not llms.txt: the site answers /llms.txt with its own page." });
    return out;
  }
  let section: string | null = null;
  let seenContent = false;
  lines.forEach((raw, index) => {
    const n = index + 1;
    const line = raw.trim();
    if (!line) return;
    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1) {
      if (out.title !== null) out.issues.push({ line: n, severity: "warning", issue: "A second H1: llms.txt has one, the site's name, at the top." });
      else {
        if (seenContent) out.issues.push({ line: n, severity: "warning", issue: "The H1 should be the first line." });
        out.title = h1[1]!.trim();
      }
      seenContent = true;
      return;
    }
    if (!seenContent && out.title === null) out.issues.push({ line: n, severity: "error", issue: "llms.txt starts with an H1 naming the site, such as “# Example Inc.”." });
    seenContent = true;
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      section = h2[1]!.trim();
      out.sections.push({ title: section, line: n, links: 0 });
      return;
    }
    if (/^#{3,}\s/.test(line)) return;
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote && !section && out.summary === null) {
      out.summary = quote[1]!.trim();
      return;
    }
    if (!section) return;
    if (!/^[-*+]\s/.test(line)) return;
    const link = LINK.exec(line);
    if (!link) {
      out.issues.push({ line: n, severity: "warning", issue: "List items in a section are links: “- [Name](https://…): notes”." });
      return;
    }
    let url: string;
    try {
      url = new URL(link[2]!, base).toString();
    } catch {
      out.issues.push({ line: n, severity: "error", issue: `“${link[2]}” isn't a URL.` });
      return;
    }
    if (!/^https?:/.test(url)) {
      out.issues.push({ line: n, severity: "error", issue: `“${link[2]}” isn't a web address.` });
      return;
    }
    out.links.push({ name: link[1]!.trim(), url, notes: link[3]?.trim() || null, line: n, section });
    out.sections.at(-1)!.links++;
  });
  if (out.title === null && !out.issues.some((i) => i.severity === "error")) {
    out.issues.unshift({ line: 1, severity: "error", issue: "No H1: llms.txt starts with “# ” and the site's name." });
  }
  if (out.title !== null && !out.links.length) out.issues.push({ line: lines.length, severity: "warning", issue: "No links: sections list the pages worth reading, as “- [Name](url)”." });
  return out;
}
