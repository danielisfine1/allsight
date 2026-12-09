// What the collector and archive tests share: the collector's handler on an
// ephemeral port, v1 batches, a fake BD widget whose test action sends a
// test event through that collector, IP ranges that verify the fixture's
// crawlers, and an archive fixture dated relative to now, with the v1 events
// for the same requests.

import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { collectorHandler, type CollectorOptions } from "../collector/app.ts";
import type { IngestEvent } from "../collector/contract.ts";
import { ipRangeSet } from "../crawlers/ip-ranges.ts";
import { setVerification } from "../ingest/verification.ts";
import { parseLine } from "../archive/parse.ts";
import { matchCrawler } from "../crawlers/classify.ts";
import { aiReferrer } from "../crawlers/referrers.ts";
import { connectFtp } from "../archive/ftp.ts";
import { currentTransports, setTransports } from "../providers.ts";
import { startFakeFtp } from "./ftp-server.ts";
import { runJobs } from "./harness.ts";

export type Collector = { url: string; close(): Promise<void> };

export async function startCollector(options: CollectorOptions = {}): Promise<Collector> {
  const server: Server = createServer(collectorHandler(options));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Sent = { status: number; body: any; headers: Headers; ms: number }; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function postEvents(url: string, key: string | null, body: unknown, headers: Record<string, string> = {}): Promise<Sent> {
  const started = performance.now();
  const res = await fetch(`${url}/v1/events`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers, ms: performance.now() - started };
}

export const BD = { name: "bd-widget", version: "1.0.0", platform: "BD LiteSpeed PHP 8.2" };

export const batch = (events: Partial<IngestEvent>[], collector = BD) => ({ v: 1, collector, events });

export const GPTBOT_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot";
export const CLAUDEBOT_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)";
export const PERPLEXITY_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)";
export const BINGBOT_UA = "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)";
export const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

/** A crawler event of GPTBot from its published range, now. */
export function crawlerEvent(host: string, overrides: Partial<IngestEvent> = {}): Partial<IngestEvent> {
  return {
    id: randomUUID(),
    ts: new Date().toISOString(),
    kind: "crawler",
    method: "GET",
    scheme: "https",
    host,
    path: "/",
    status: 200,
    duration_ms: 120,
    bytes: 5120,
    ip: "20.171.207.12",
    ua: GPTBOT_UA,
    headers: { accept: "text/html" },
    cache: "miss",
    match: "ua:GPTBot",
    ...overrides,
  };
}

/** GPTBot's and ClaudeBot's published ranges, as the fixtures use them; every other crawler stays unverified. */
export function fixtureVerification() {
  const ranges: Record<string, ReturnType<typeof ipRangeSet>> = {
    "https://openai.com/gptbot.json": ipRangeSet(["20.171.207.0/24"]),
    "https://claude.com/crawling/bots.json": ipRangeSet(["160.79.104.0/21"]),
  };
  setVerification({ ranges: (url) => ranges[url], reverseDns: async () => null });
}

/** A fetch that plays the BD widget: status answers, test sends a test event through the collector. */
export function fakeWidget(collectorUrl: string, key: () => string, host: string): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const auth = new Headers(init?.headers).get("authorization");
    calls.push(`${url.host}${url.pathname}?${url.searchParams}`);
    if (auth !== `Bearer ${key()}`) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    const action = url.searchParams.get("action");
    if (action === "status") {
      return Response.json({ name: "allsight-collector", version: "1.0.0", checks: { curl: true, finish_request: true, reach_allsight: true }, last_send_ok_at: null, failures: 0 });
    }
    if (action === "test") {
      const sent = await postEvents(collectorUrl, key(), batch([crawlerEvent(host, { kind: "test", ua: "AllSight-Collector/1.0 (test)", ip: "203.0.113.5", path: "/" })]));
      return Response.json({ sent: sent.status === 202 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetch: fake, calls };
}

// The archive fixture ---------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** An instant as Apache writes it, in -0600 (BD's US servers). */
function apacheTime(at: Date): string {
  const local = new Date(at.getTime() - 6 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(local.getUTCDate())}/${MONTHS[local.getUTCMonth()]}/${local.getUTCFullYear()}:${p(local.getUTCHours())}:${p(local.getUTCMinutes())}:${p(local.getUTCSeconds())} -0600`;
}

/**
 * One site's access log, in combined format, around now: AI crawlers (two
 * verifiable, one not, one impostor), a person from ChatGPT, people from
 * elsewhere, a malformed line, and a last human line half an hour ago (the
 * archive was rotated then).
 */
export function archiveLines(now = new Date()): string[] {
  const at = (hoursAgo: number, seconds = 0) => apacheTime(new Date(Math.floor(now.getTime() / 1000) * 1000 - hoursAgo * 3_600_000 + seconds * 1000));
  const line = (ip: string, when: string, request: string, status: number, bytes: string, referer: string, ua: string) =>
    `${ip} - - [${when}] "${request}" ${status} ${bytes} "${referer}" "${ua}"`;
  const dup = line("160.79.104.10", at(50, 40), "GET /about HTTP/1.1", 200, "8812", "-", CLAUDEBOT_UA);
  return [
    line("20.171.207.12", at(50, 0), "GET / HTTP/1.1", 200, "15320", "-", GPTBOT_UA),
    line("20.171.207.12", at(50, 5), "GET /robots.txt HTTP/1.1", 200, "312", "-", GPTBOT_UA),
    line("203.0.113.50", at(50, 9), "GET /search?q=yoga HTTP/1.1", 200, "20311", "https://www.google.com/", CHROME_UA),
    line("20.171.207.13", at(50, 12), "GET /listing/acme HTTP/1.1", 403, "1245", "-", GPTBOT_UA),
    line("160.79.104.10", at(50, 20), "GET /listing/acme HTTP/1.1", 200, "40211", "-", CLAUDEBOT_UA),
    line("160.79.104.11", at(50, 30), "GET /about?ref=nav HTTP/1.1", 200, "8812", "-", CLAUDEBOT_UA),
    dup,
    dup,
    line("198.51.100.7", at(50, 50), "GET /listing/acme?utm_source=chatgpt.com&email=a%40b.c HTTP/1.1", 200, "40211", "https://chatgpt.com/c/123", CHROME_UA),
    line("44.221.1.9", at(50, 55), "GET /blog/post-1 HTTP/1.1", 301, "-", "-", PERPLEXITY_UA),
    line("45.13.12.1", at(50, 58), "GET /wp-login.php HTTP/1.1", 404, "512", "-", GPTBOT_UA),
    line("203.0.113.51", at(50, 59), "GET / HTTP/1.1", 200, "15320", "-", CHROME_UA),
    `this line is not a log line`,
    line("157.55.39.1", at(26, 0), "GET / HTTP/1.1", 200, "15320", "-", BINGBOT_UA),
    line("20.171.207.12", at(26, 10), 'GET /listing/acme HTTP/1.1', 200, "40211", "-", GPTBOT_UA),
    line("198.51.100.8", at(26, 20), "GET /about HTTP/1.1", 200, "8812", "https://perplexity.ai/search/xyz", CHROME_UA),
    line("203.0.113.52", at(0.5), "GET /contact HTTP/1.1", 200, "6000", "-", CHROME_UA),
  ];
}

/** The lines by archive file (<host>-ssl_log-<Mon>-<Year>.gz, by each line's own month), gzipped. */
export function archiveFiles(host: string, lines: string[], modifiedAt = new Date()): Map<string, { body: Buffer; modifiedAt: Date }> {
  const byFile = new Map<string, string[]>();
  let name = "";
  for (const l of lines) {
    // A malformed line has no date: it stays with the line before it.
    const m = /\[\d{2}\/([A-Z][a-z]{2})\/(\d{4}):/.exec(l);
    if (m) name = `${host}-ssl_log-${m[1]}-${m[2]}.gz`;
    byFile.set(name, [...(byFile.get(name) ?? []), l]);
  }
  return new Map([...byFile].map(([name, ls]) => [name, { body: gzipSync(`${ls.join("\n")}\n`), modifiedAt }]));
}

/** The v1 events a collector would have sent for the archive's AI lines: same requests, same answers. */
export function eventsFor(lines: string[], host: string): IngestEvent[] {
  const events: IngestEvent[] = [];
  for (const l of lines) {
    const p = parseLine(l);
    if (!p) continue;
    const crawler = matchCrawler(p.ua);
    if (!crawler && !aiReferrer(p.referer, p.query)) continue;
    events.push({
      id: randomUUID(),
      ts: p.ts.toISOString(),
      kind: crawler ? "crawler" : "ai_referral",
      method: p.method,
      scheme: "https",
      host,
      path: p.path,
      query: p.query,
      status: p.status,
      duration_ms: null,
      bytes: p.bytes,
      ip: p.ip,
      ua: p.ua,
      referer: p.referer,
      headers: null,
      cache: null,
      match: null,
    });
  }
  return events;
}

/** An organization (Europe/Madrid) with one site on `host`; its ids. */
export async function newSite(h: { ok(path: string, body: Record<string, unknown>): Promise<any>; run: string }, userId: string, host: string) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const slug = `t-${host.replace(/[^a-z0-9]+/g, "-").slice(0, 30).replace(/-+$/, "")}-${h.run.slice(0, 6)}`;
  const { organization, client } = await h.ok("/internal/orgs/create", { userId, name: `Ingest ${host}`, slug, timezone: "Europe/Madrid" });
  const { site } = await h.ok("/internal/sites/create", { userId, clientId: client.id, primaryHost: host, timezone: "Europe/Madrid" });
  return { organizationId: organization.id as string, clientId: client.id as string, siteId: site.id as string, host };
}

/**
 * Server-side logs for a site, as the leak suite and the smoke script need
 * them: a key, the archive fixture's requests sent through a collector, and
 * a cPanel archive connection pulled from a fake FTP server, so every log
 * table holds the site's rows.
 */
export async function ingestSkeleton(
  h: { ok(path: string, body: Record<string, unknown>): Promise<any> }, // eslint-disable-line @typescript-eslint/no-explicit-any
  userId: string,
  site: { siteId: string; host: string },
): Promise<{ keyId: string; connectionId: string }> {
  fixtureVerification();
  const lines = archiveLines();
  const collector = await startCollector({ limits: { perKey: 1000, burstPerKey: 1000, perIp: 1000, burstPerIp: 1000 } });
  const ftp = await startFakeFtp({ user: "logs", password: "fixture-ftp-password", files: new Map([["logs", archiveFiles(site.host, lines)]]) });
  const restore = currentTransports();
  setTransports({ ...restore, ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: ftp.port, tls: "none" }) });
  try {
    const { key, secret } = await h.ok("/internal/ingest/keys/create", { userId, siteId: site.siteId, label: "Fixture" });
    const sent = await postEvents(collector.url, secret, batch([...eventsFor(lines, site.host), crawlerEvent(site.host, { kind: "test" })]));
    if (sent.status !== 202) throw new Error(`The collector answered ${sent.status}: ${JSON.stringify(sent.body)}`);
    await runJobs();
    const { connection } = await h.ok("/internal/connections/bd-archive/create", { userId, siteId: site.siteId, host: `ftp.${site.host}`, user: "logs", password: "fixture-ftp-password" });
    await runJobs();
    return { keyId: key.id, connectionId: connection.id };
  } finally {
    setTransports(restore);
    await collector.close();
    await ftp.close();
  }
}
