// archive_lines@1: cPanel's access-log archives, line by line. The format is
// Apache's combined log (what LiteSpeed writes on BD's servers too):
//
//   ip ident user [17/Oct/2026:06:25:11 -0600] "GET /path?q HTTP/1.1" 200 312 "referer" "user agent"
//
// with \" and \\ escaped inside the quoted fields, and sometimes more fields
// after the user agent (ignored). A line that doesn't parse is counted and
// skipped, never fatal.
//
// The filter keeps only what AllSight may keep (D20, 05 §4.3):
//   crawler       the user agent names a registry crawler: kept as received
//   ai_referral   a person arriving from an AI assistant (Referer or
//                 utm_source): kept with the IP truncated, the user field
//                 blanked, the query trimmed to utm_* and the Referer to its
//                 origin, written back as a combined-format line
//   anything else dropped: a human line is never stored

import { matchCrawler } from "../crawlers/classify.ts";
import { aiReferrer } from "../crawlers/referrers.ts";
import { humanQuery, humanReferer, truncateIp } from "../ingest/privacy.ts";

export const ARCHIVE_PARSER_VERSION = "archive_lines@1";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type LogLine = {
  ip: string;
  user: string;
  /** The time as written, e.g. 17/Oct/2026:06:25:11 -0600. */
  time: string;
  ts: Date;
  /** The log's UTC offset, e.g. -0600. */
  offset: string;
  method: string;
  path: string;
  query: string | null;
  protocol: string;
  status: number;
  bytes: number | null;
  referer: string | null;
  ua: string;
};

/** A quoted field from `at` (on its opening quote): its text and where the closing quote ends. */
function quoted(line: string, at: number): { text: string; end: number } | null {
  if (line[at] !== '"') return null;
  let text = "";
  for (let i = at + 1; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) {
      text += line[++i];
      continue;
    }
    if (c === '"') return { text, end: i + 1 };
    text += c;
  }
  return null;
}

const TIME = /^(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;

export function parseTime(time: string): { ts: Date; offset: string } | null {
  const m = TIME.exec(time);
  const month = m ? MONTHS.indexOf(m[2]!) : -1;
  if (!m || month < 0) return null;
  const offsetMinutes = (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  const utc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])) - offsetMinutes * 60_000;
  return { ts: new Date(utc), offset: `${m[7]}${m[8]}${m[9]}` };
}

/** One combined-format line, or null when it doesn't parse. */
export function parseLine(line: string): LogLine | null {
  const head = /^(\S+) (\S+) (\S+) \[([^\]]+)\] /.exec(line);
  if (!head) return null;
  const time = parseTime(head[4]!);
  if (!time) return null;
  const request = quoted(line, head[0].length);
  if (!request) return null;
  const tail = /^ (\d{3}) (\d+|-) /.exec(line.slice(request.end));
  if (!tail) return null;
  const referer = quoted(line, request.end + tail[0].length);
  if (!referer) return null;
  if (line[referer.end] !== " ") return null;
  const ua = quoted(line, referer.end + 1);
  if (!ua) return null;

  const parts = request.text.split(" ");
  if (parts.length !== 3 || !/^[A-Z]{1,16}$/.test(parts[0]!)) return null;
  let target = parts[1]!;
  // An absolute-form target (a proxy request): keep its path and query.
  if (/^https?:\/\//i.test(target)) {
    try {
      const url = new URL(target);
      target = `${url.pathname}${url.search}`;
    } catch {
      return null;
    }
  }
  if (!target.startsWith("/")) return null;
  const q = target.indexOf("?");
  return {
    ip: head[1]!,
    user: head[3]!,
    time: head[4]!,
    ts: time.ts,
    offset: time.offset,
    method: parts[0]!,
    path: q < 0 ? target : target.slice(0, q),
    query: q < 0 ? null : target.slice(q + 1) || null,
    protocol: parts[2]!,
    status: Number(tail[1]),
    bytes: tail[2] === "-" ? null : Number(tail[2]),
    referer: referer.text && referer.text !== "-" ? referer.text : null,
    ua: ua.text === "-" ? "" : ua.text,
  };
}

const escape = (text: string) => text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** A parsed line written back in combined format. */
export function formatLine(l: LogLine): string {
  const target = `${l.path}${l.query ? `?${l.query}` : ""}`;
  return `${l.ip} - ${l.user} [${l.time}] "${l.method} ${escape(target)} ${l.protocol}" ${l.status} ${l.bytes ?? "-"} "${escape(l.referer ?? "-")}" "${escape(l.ua || "-")}"`;
}

export type Kept = { kind: "crawler" | "ai_referral"; line: string; parsed: LogLine };

/** What may be kept of a raw line: the line itself for a crawler, a redacted one for an AI referral, null otherwise. */
export function keepLine(raw: string): Kept | null | "unparsed" {
  const parsed = parseLine(raw);
  if (!parsed) return "unparsed";
  if (matchCrawler(parsed.ua)) return { kind: "crawler", line: raw, parsed };
  if (!aiReferrer(parsed.referer, parsed.query)) return null;
  const redacted: LogLine = {
    ...parsed,
    ip: truncateIp(parsed.ip) ?? "-",
    user: "-",
    query: humanQuery(parsed.query),
    referer: humanReferer(parsed.referer),
  };
  return { kind: "ai_referral", line: formatLine(redacted), parsed: redacted };
}

export type ArchiveName = { host: string; month: string; monthStart: { year: number; month: number } };

/** <host>-ssl_log-<Mon>-<Year>.gz, cPanel's monthly SSL access-log archive. */
export function archiveName(name: string): ArchiveName | null {
  const m = /^(.+)-ssl_log-([A-Z][a-z]{2})-(\d{4})\.gz$/.exec(name);
  const month = m ? MONTHS.indexOf(m[2]!) : -1;
  if (!m || month < 0) return null;
  return { host: m[1]!.toLowerCase(), month: `${m[3]}-${String(month + 1).padStart(2, "0")}`, monthStart: { year: Number(m[3]), month } };
}

/** The archive file name for a host and a month (0-based). */
export function archiveFileName(host: string, year: number, month: number): string {
  return `${host}-ssl_log-${MONTHS[month]}-${year}.gz`;
}

/** The first instant of a month in a fixed UTC offset ("-0600"). */
export function monthStartAt(year: number, month: number, offset: string): Date {
  const m = /^([+-])(\d{2})(\d{2})$/.exec(offset);
  const minutes = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  return new Date(Date.UTC(year, month, 1) - minutes * 60_000);
}
