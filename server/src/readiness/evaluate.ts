// The AI Readiness checks for one site and day (readiness@1): from the day's
// site fetches (raw.site_fetches, the bodies re-read from object storage),
// the robots.txt versions (facts, sitefetch/snapshots.ts) and 28 days of
// crawler rollups for the declared-vs-actual checks. Deterministic, so a
// recompute of the day gives the same rows; saveReadiness() replaces the
// day's rows whole. The words of each check are in checks.ts.
//
// "This run" is every fetch since the site's last fetch job started
// (ops.site_fetch_state.started_at): a sitemap URL sampled yesterday isn't
// today's evidence.

import { CRAWLERS, type Crawler } from "../crawlers/registry.ts";
import { addDays, todayIn, type IsoDate } from "../api/dates.ts";
import { isUiPlatform } from "../api/platforms.ts";
import { crawlerSource, sourceStatuses, type SiteInfo } from "../api/sources.ts";
import type { Tx } from "../tenant.ts";
import { controlsOf, describeDirective, noaiOf, noindexOf, nosnippetOf } from "../sitefetch/controls.ts";
import { fetchBody } from "../sitefetch/fetch.ts";
import { readHtml } from "../sitefetch/html.ts";
import { parseLlms } from "../sitefetch/llms.ts";
import { accessForPath, groupNote, groupsFor } from "../sitefetch/robots.ts";
import { parseSitemap, type ParsedSitemap } from "../sitefetch/sitemap.ts";
import { robotsView, type RobotsView } from "../sitefetch/snapshots.ts";
import { CHECK_IDS } from "./checks.ts";
import { edgeRules, withEdgeRules, type EdgeRules } from "../actions/readiness.ts";

export const READINESS_VERSION = "readiness@1";

export type CheckStatus = "pass" | "warn" | "fail" | "info" | "unknown";

export type Evidence = { label: string; detail?: string; line?: number; url?: string; status?: CheckStatus };

export type CheckResult = {
  id: string;
  status: CheckStatus;
  summary: string;
  evidence: Evidence[];
  /** A fix for this site in particular (BD), instead of the catalog's. */
  fix?: string;
  /** What a decision logging the fix is about. */
  platforms?: string[];
  urls?: string[];
};

export type FetchRow = {
  fetch_id: string;
  kind: string;
  url: string;
  host: string;
  page_id: string | null;
  requested_at: Date;
  status: number | null;
  error: string | null;
  final_url: string | null;
  redirects: { url: string; status: number }[];
  headers: Record<string, string>;
  not_modified: boolean;
  body_key: string | null;
  truncated: boolean;
};

const FETCH_COLUMNS = `fetch_id::text, kind, url, host, page_id::text, requested_at, status, error, final_url, redirects, headers, not_modified, body_key, truncated`;

/** Platforms whose search and user-fetch crawlers count most (the assistants clients ask about). */
const MAJOR = new Set(["openai", "anthropic", "perplexity", "google", "microsoft", "apple"]);
const BD_FIX =
  "On Brilliant Directories, LiteSpeed's AI-crawler throttle refuses these requests before your site runs: BD's Enhanced Hosting add-on (Dashboard → Power Up Your Site → Enhanced Hosting) removes it. A CDN in front (Cloudflare) also keeps crawler requests off the origin.";

const pct = (v: number) => (v === 0 ? "0%" : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`);
const count = (n: number) => n.toLocaleString("en");
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const list = (items: string[], max = 4) => (items.length <= max ? joinAnd(items) : `${items.slice(0, max).join(", ")} and ${items.length - max} more`);
function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

type Context = {
  site: SiteInfo;
  view: RobotsView;
  run: FetchRow[];
  /** The latest fetch of each robots.txt host, llms.txt. */
  latestRobots: FetchRow | null;
  robotsErrorDays: IsoDate[];
  latestLlms: FetchRow | null;
  bd: boolean;
  archive: boolean;
  crawl: { source: "logs" | "cloudflare"; connected: boolean; rows: CrawlRow[] };
  cloudflare: { connected: boolean; rows: CrawlRow[] };
  /** The zone's WAF rules as last read (W5-G): the AI crawlers they block; null without them. */
  edge: EdgeRules | null;
};

type CrawlRow = { crawler_id: string; host: string; path: string; day: string; status_class: string; blocked: boolean; verification: string; requests: number };

async function crawlRows(tx: Tx, site: SiteInfo, source: "logs" | "cloudflare", from: IsoDate): Promise<CrawlRow[]> {
  const { rows } = await tx.query<CrawlRow>(
    `select r.crawler_id, p.host, p.path, r.day::text as day, r.status_class, r.blocked, r.verification, sum(r.requests)::float8 as requests
       from rollup.crawl_page_day r
       join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
      where r.client_id = $1 and r.site_id = $2 and r.source = $3 and r.day between $4 and $5 and r.verification <> 'failed' and r.requests > 0
      group by 1, 2, 3, 4, 5, 6, 7`,
    [site.clientId, site.siteId, source, from, site.today],
  );
  return rows;
}

async function context(tx: Tx, site: SiteInfo, since: Date | null): Promise<Context> {
  const view = await robotsView(tx, site);
  const { rows: run } = since
    ? await tx.query<FetchRow>(`select ${FETCH_COLUMNS} from raw.site_fetches where client_id = $1 and site_id = $2 and requested_at >= $3 order by requested_at, fetch_id`, [
        site.clientId,
        site.siteId,
        since,
      ])
    : { rows: [] as FetchRow[] };
  const latest = async (kind: string, host: string) =>
    (
      await tx.query<FetchRow>(
        `select ${FETCH_COLUMNS} from raw.site_fetches where client_id = $1 and site_id = $2 and kind = $3 and host = $4 order by requested_at desc, fetch_id desc limit 1`,
        [site.clientId, site.siteId, kind, host],
      )
    ).rows[0] ?? null;
  const from = addDays(site.today, -27);
  const { rows: errorDays } = await tx.query<{ day: string }>(
    `select distinct (requested_at at time zone $4)::date::text as day from raw.site_fetches
      where client_id = $1 and site_id = $2 and kind = 'robots_txt' and host = $3 and (requested_at at time zone $4)::date >= $5
        and (status is null or status >= 500)
      order by 1`,
    [site.clientId, site.siteId, site.primaryHost, site.timezone, from],
  );
  const { rows: flags } = await tx.query<{ bd: boolean; archive: boolean }>(
    `select exists (select 1 from core.ingest_keys where client_id = $1 and site_id = $2 and last_collector = 'bd-widget') as bd,
            exists (select 1 from core.connections where client_id = $1 and site_id = $2 and source = 'logs' and disconnected_at is null) as archive`,
    [site.clientId, site.siteId],
  );
  const statuses = await sourceStatuses(tx, site);
  const source = await crawlerSource(tx, site);
  const on = (s: string) => s !== "not_connected" && s !== "awaiting_first_data";
  const crawlConnected = on((source === "logs" ? statuses.logs : statuses.cloudflare).status);
  const cloudflareConnected = on(statuses.cloudflare.status);
  return {
    site,
    view,
    run,
    latestRobots: await latest("robots_txt", site.primaryHost),
    robotsErrorDays: errorDays.map((d) => d.day),
    latestLlms: await latest("llms_txt", site.primaryHost),
    bd: flags[0]!.bd,
    archive: flags[0]!.archive,
    crawl: { source, connected: crawlConnected, rows: crawlConnected ? await crawlRows(tx, site, source, from) : [] },
    // When Cloudflare is the crawler source, its rows are crawl.rows already.
    cloudflare: { connected: cloudflareConnected, rows: cloudflareConnected && source !== "cloudflare" ? await crawlRows(tx, site, "cloudflare", from) : [] },
    edge: await edgeRules(tx, site.clientId, site.siteId),
  };
}

// ---- robots.txt ----------------------------------------------------------------

function robotsReachable(c: Context): CheckResult {
  const f = c.latestRobots;
  const id = "robots.reachable";
  if (!f) return { id, status: "unknown", summary: "Not fetched yet: AllSight reads robots.txt once a day.", evidence: [] };
  const hops = f.redirects.map((r) => ({ label: `${r.status} redirect`, detail: r.url, url: r.url }));
  const errors = c.robotsErrorDays.length
    ? [{ label: "Failed on our fetch", detail: `${plural(c.robotsErrorDays.length, "day")} of the last 28: ${list(c.robotsErrorDays, 5)}`, status: "warn" as const }]
    : [];
  const at = { label: "Fetched", detail: f.final_url ?? f.url, url: f.final_url ?? f.url };
  const status = f.status;
  if (status === 200 || status === 304) {
    if (hops.length) {
      return {
        id,
        status: "warn",
        summary: `Answers 200 after ${plural(hops.length, "redirect")}: every crawler pays ${hops.length === 1 ? "an extra request" : `${hops.length} extra requests`} before reading it.`,
        evidence: [...hops, at, ...errors],
      };
    }
    if (errors.length) return { id, status: "warn", summary: `Answers 200, but failed on ${plural(c.robotsErrorDays.length, "day")} of the last 28.`, evidence: [at, ...errors] };
    return { id, status: "pass", summary: "Answers 200 at the site's own address, with no redirects.", evidence: [at] };
  }
  if (status === 404 || status === 410) {
    return {
      id,
      status: "warn",
      summary: `No robots.txt (${status}): every crawler may fetch everything, but nothing points them to your sitemap.`,
      evidence: [...hops, at],
    };
  }
  if (status === 401 || status === 403 || status === 407 || status === 429) {
    return {
      id,
      status: "warn",
      summary: `Refused AllSight's fetcher with ${status}. If AI crawlers get the same, some treat the whole site as off limits: the declared-vs-actual checks show what they got.`,
      evidence: [...hops, at, ...errors],
      ...(c.bd ? { fix: BD_FIX } : {}),
    };
  }
  if (status !== null && status >= 400 && status < 500) {
    return { id, status: "warn", summary: `Answers ${status}: crawlers read that as no robots.txt.`, evidence: [...hops, at] };
  }
  return {
    id,
    status: "fail",
    summary: `${status ? `Answers ${status}` : (f.error ?? "No answer")}: crawlers treat a robots.txt that fails as “keep out” for the whole site (RFC 9309).`,
    evidence: [...hops, at, ...errors],
  };
}

/** Each host's robots.txt in force, primary first. */
const hostsOf = (c: Context) => [...c.view.hosts.values()].sort((a, b) => (a.host === c.site.primaryHost ? -1 : b.host === c.site.primaryHost ? 1 : a.host.localeCompare(b.host)));

function robotsParses(c: Context): CheckResult {
  const id = "robots.parses";
  const hosts = hostsOf(c).filter((h) => h.state === "file");
  if (!c.view.hosts.size) return { id, status: "unknown", summary: "No robots.txt read yet.", evidence: [] };
  if (!hosts.length) return { id, status: "info", summary: "No robots.txt, so nothing to misread.", evidence: [] };
  const many = hosts.length > 1;
  const evidence: Evidence[] = [];
  let errors = 0;
  let warnings = 0;
  for (const h of hosts) {
    if (h.parsed.html) {
      evidence.push({ label: many ? `${h.host}: an HTML page` : "An HTML page", detail: "The site answers /robots.txt with a web page: crawlers read no rules from it.", status: "fail", url: h.url });
      errors++;
      continue;
    }
    for (const l of h.parsed.lines) {
      if (!l.issue) continue;
      if (l.severity === "error") errors++;
      else warnings++;
      if (evidence.length < 12) evidence.push({ label: `${many ? `${h.host} ` : ""}line ${l.line}`, detail: `${l.text.trim().slice(0, 120)} — ${l.issue}`, line: l.line, status: l.severity === "error" ? "fail" : "warn" });
    }
  }
  const primary = c.view.hosts.get(c.site.primaryHost);
  const shape = primary?.state === "file" ? `${plural(primary.parsed.lines.length, "line")}, ${plural(primary.parsed.groups.length, "group")}` : "";
  if (errors) return { id, status: "fail", summary: `${plural(errors, "line")} crawlers can't read${warnings ? `, and ${plural(warnings, "warning")}` : ""}.`, evidence };
  if (warnings) return { id, status: "warn", summary: `Parses, with ${plural(warnings, "line")} worth a look.`, evidence };
  return { id, status: "pass", summary: `Parses cleanly${shape ? `: ${shape}` : ""}.`, evidence };
}

function serverConfig(c: Context): CheckResult {
  const id = "robots.server_config";
  if (!c.view.hosts.size) return { id, status: "unknown", summary: "No robots.txt read yet.", evidence: [] };
  const evidence: Evidence[] = [];
  let total = 0;
  for (const h of hostsOf(c)) {
    const config = h.parsed.serverConfig;
    total += config.length;
    for (const n of config.slice(0, 8)) evidence.push({ label: `line ${n}`, detail: h.lines[n - 1]?.trim().slice(0, 120), line: n, status: "fail" });
  }
  if (total) {
    return {
      id,
      status: "fail",
      summary: `${plural(total, "line")} of web-server configuration (.htaccess) in robots.txt: crawlers skip ${total === 1 ? "it" : "them"}, and anyone can read your server setup.`,
      evidence,
    };
  }
  return { id, status: "pass", summary: "Only robots rules: no server configuration pasted in.", evidence: [] };
}

const crawlersOf = (purpose: Crawler["purpose"]) => CRAWLERS.filter((x) => x.purpose === purpose);

function stateWords(c: Context, x: Crawler): { status: CheckStatus; detail: string; line?: number } {
  const access = c.view.site(x.token);
  const h = c.view.hosts.get(c.site.primaryHost);
  if (access.state === "disallowed") return { status: "fail", detail: `Blocked by “${access.rule}” on line ${access.line}`, line: access.line };
  if (access.state === "partial") return { status: "pass", detail: `Allowed, except ${access.rule}`, line: access.line };
  return { status: "pass", detail: h?.state === "file" ? `Allowed. ${groupNote(h.parsed, x.token)}` : "Allowed: no robots.txt" };
}

function purposeCheck(c: Context, id: string, purpose: Crawler["purpose"], noun: string): CheckResult {
  if (!c.view.hosts.has(c.site.primaryHost)) return { id, status: "unknown", summary: "No robots.txt read yet.", evidence: [] };
  const crawlers = crawlersOf(purpose).filter((x) => x.uaTokens.length);
  const evidence = crawlers.map((x) => {
    const s = stateWords(c, x);
    return { label: x.token, detail: s.detail, ...(s.line ? { line: s.line } : {}), status: s.status };
  });
  const blocked = crawlers.filter((x) => c.view.site(x.token).state === "disallowed");
  const majorBlocked = blocked.filter((x) => MAJOR.has(x.platform));
  const partial = crawlers.filter((x) => c.view.site(x.token).state === "partial");
  // Paths kept from every crawler (the "*" group) aren't about AI crawlers: say them once.
  const h = c.view.hosts.get(c.site.primaryHost);
  const shared = h?.state === "file" ? groupsFor(h.parsed, "*").groups.flatMap((g) => g.rules).filter((r) => !r.allow).map((r) => r.pattern) : [];
  const own = partial.filter((x) => h?.state === "file" && groupsFor(h.parsed, x.token).via === "named");
  const except = shared.length ? ` (apart from ${list(shared, 3)}, disallowed for every crawler)` : "";
  const platforms = [...new Set(blocked.map((x) => x.platform))].filter(isUiPlatform);
  if (blocked.length) {
    return {
      id,
      status: majorBlocked.length ? "fail" : "warn",
      summary: `Blocks ${list(blocked.map((x) => x.token))} on every page${own.length ? `; ${list(own.map((x) => x.token), 3)} only on some paths` : ""}.`,
      evidence,
      platforms,
    };
  }
  return {
    id,
    status: "pass",
    summary: own.length
      ? `Allows every ${noun}; ${list(own.map((x) => x.token), 3)} ${own.length === 1 ? "is" : "are"} kept out of some paths by name${except}.`
      : `Allows every ${noun} on every page${except}.`,
    evidence,
  };
}

function trainingCheck(c: Context): CheckResult {
  const id = "robots.ai_training";
  if (!c.view.hosts.has(c.site.primaryHost)) return { id, status: "unknown", summary: "No robots.txt read yet.", evidence: [] };
  const training = crawlersOf("training");
  const blocked = training.filter((x) => c.view.site(x.token).state === "disallowed");
  const evidence: Evidence[] = training.map((x) => {
    const s = stateWords(c, x);
    return { label: x.token, detail: s.detail, ...(s.line ? { line: s.line } : {}), status: "info" as const };
  });
  // Per platform, when its crawlers are treated differently: "OpenAI: blocks GPTBot, allows OAI-SearchBot and ChatGPT-User".
  const mixed: string[] = [];
  for (const platform of new Set(CRAWLERS.map((x) => x.platform))) {
    const own = CRAWLERS.filter((x) => x.platform === platform && (x.uaTokens.length || x.purpose === "training"));
    const no = own.filter((x) => c.view.site(x.token).state === "disallowed");
    const yes = own.filter((x) => c.view.site(x.token).state !== "disallowed");
    if (no.length && yes.length) mixed.push(`blocks ${joinAnd(no.map((x) => x.token))} but allows ${joinAnd(yes.map((x) => x.token))}`);
  }
  const summary = blocked.length
    ? `Opts out of training by ${list(blocked.map((x) => x.token))}${mixed.length ? `: ${mixed.slice(0, 2).join("; ")}` : ""}. A choice, not a fault.`
    : "Allows every training crawler. A choice: blocking them doesn't remove you from AI search answers.";
  return { id, status: "info", summary, evidence };
}

function sitemapLine(c: Context): CheckResult {
  const id = "robots.sitemap_line";
  const h = c.view.hosts.get(c.site.primaryHost);
  const bdFix = c.bd
    ? `Brilliant Directories' stock robots.txt has no Sitemap line, and its sitemap index isn't at /sitemap.xml: add “Sitemap: https://${c.site.primaryHost}/filedata/cache/xml-sitemaps/sitemap.xml”.`
    : undefined;
  if (!h) return { id, status: "unknown", summary: "No robots.txt read yet.", evidence: [] };
  if (h.state === "none") return { id, status: "warn", summary: "No robots.txt, so no Sitemap line.", evidence: [], ...(bdFix ? { fix: bdFix } : {}) };
  if (h.parsed.sitemaps.length) {
    return {
      id,
      status: "pass",
      summary: `Names ${plural(h.parsed.sitemaps.length, "sitemap")}.`,
      evidence: h.parsed.sitemaps.map((s) => ({ label: `line ${s.line}`, detail: s.url, url: s.url, line: s.line })),
    };
  }
  return { id, status: "warn", summary: "No Sitemap line: crawlers that don't use Search Console won't find your sitemap from here.", evidence: [], ...(bdFix ? { fix: bdFix } : {}) };
}

function contentSignals(c: Context): CheckResult {
  const id = "robots.content_signals";
  const h = c.view.hosts.get(c.site.primaryHost);
  if (!h) return { id, status: "unknown", summary: "No robots.txt read yet.", evidence: [] };
  const signals = h.state === "file" ? h.parsed.contentSignals : [];
  if (!signals.length) return { id, status: "info", summary: "No Content Signals declared. Optional.", evidence: [] };
  const bad = signals.filter((s) => h.parsed.lines[s.line - 1]?.severity === "error");
  const evidence = signals.map((s) => ({
    label: `line ${s.line}`,
    detail: Object.entries(s.signals).map(([k, v]) => `${k}=${v}`).join(", ") || (h.parsed.lines[s.line - 1]?.issue ?? ""),
    line: s.line,
    status: (h.parsed.lines[s.line - 1]?.severity === "error" ? "warn" : "info") as CheckStatus,
  }));
  if (bad.length) return { id, status: "warn", summary: `${plural(bad.length, "Content-Signal line")} can't be read.`, evidence };
  const first = signals[0]!.signals;
  return { id, status: "info", summary: `Declares ${Object.entries(first).map(([k, v]) => `${k}=${v}`).join(", ")}.`, evidence };
}

// ---- llms.txt ------------------------------------------------------------------

const isHtmlType = (f: FetchRow) => /text\/html|application\/xhtml/i.test(f.headers["content-type"] ?? "");

async function llmsChecks(c: Context): Promise<CheckResult[]> {
  const f = c.latestLlms;
  const out: CheckResult[] = [];
  const requested = llmsRequested(c);
  if (!f) return [{ id: "llms.exists", status: "unknown", summary: "Not fetched yet.", evidence: [] }, requested];
  const url = f.final_url ?? f.url;
  if (f.status !== 200) {
    const missing = f.status === 404 || f.status === 410;
    out.push({
      id: "llms.exists",
      status: missing ? "info" : "warn",
      summary: missing ? "No llms.txt. Optional: no major AI provider has confirmed reading it." : `/llms.txt answers ${f.status ?? (f.error ?? "nothing")}.`,
      evidence: [{ label: "Fetched", detail: f.url, url: f.url }],
    });
    out.push(requested);
    return out;
  }
  const body = await fetchBody(f.body_key);
  const parsed = parseLlms(body ?? "", url);
  if (parsed.html || isHtmlType(f)) {
    out.push({
      id: "llms.exists",
      status: "warn",
      summary: "/llms.txt answers with an HTML page, not a file: the site serves its app for unknown addresses.",
      evidence: [{ label: "Fetched", detail: url, url }],
    });
    out.push(requested);
    return out;
  }
  out.push({
    id: "llms.exists",
    status: "pass",
    summary: `Published${parsed.title ? ` as “${parsed.title}”` : ""}: ${plural(parsed.lineCount, "line")}, ${plural(parsed.links.length, "link")}.`,
    evidence: [{ label: "Fetched", detail: url, url }],
  });
  const errors = parsed.issues.filter((i) => i.severity === "error");
  out.push({
    id: "llms.format",
    status: parsed.issues.length ? "warn" : "pass",
    summary: errors.length
      ? `${plural(errors.length, "problem")} with the format${parsed.issues.length > errors.length ? `, and ${plural(parsed.issues.length - errors.length, "warning")}` : ""}.`
      : parsed.issues.length
        ? `Follows the format, with ${plural(parsed.issues.length, "line")} worth a look.`
        : `Follows the format: an H1, ${parsed.summary ? "a summary, " : ""}${plural(parsed.sections.length, "section")}.`,
    evidence: parsed.issues.slice(0, 10).map((i) => ({ label: `line ${i.line}`, detail: i.issue, line: i.line, status: i.severity === "error" ? ("warn" as const) : ("info" as const) })),
  });
  const links = new Set(parsed.links.map((l) => l.url));
  const checked = latestPerUrl(c.run.filter((r) => r.kind === "llms_link" && links.has(r.url)));
  if (checked.length) {
    const broken = checked.filter((r) => r.status === null || r.status >= 400);
    out.push({
      id: "llms.links",
      status: broken.length ? "warn" : "pass",
      summary: broken.length ? `${plural(broken.length, "link")} of the ${count(checked.length)} checked ${broken.length === 1 ? "doesn't" : "don't"} work.` : `The ${plural(checked.length, "link")} checked answer.`,
      evidence: checked.map((r) => ({ label: r.status ? String(r.status) : "No answer", detail: r.url, url: r.url, status: r.status !== null && r.status < 400 ? "pass" : "warn" })),
      urls: broken.map((r) => r.url),
    });
  }
  out.push(requested);
  return out;
}

function latestPerUrl(rows: FetchRow[]): FetchRow[] {
  const byUrl = new Map<string, FetchRow>();
  for (const r of rows) byUrl.set(r.url, r);
  return [...byUrl.values()];
}

function crawlerName(id: string): string {
  return CRAWLERS.find((x) => x.id === id)?.token ?? id;
}

/** Whether the logs can see a static file: the BD widget can't (LiteSpeed serves it before PHP). */
const staticBlind = (c: Context) => c.crawl.source === "logs" && c.bd && !c.archive;

function llmsRequested(c: Context): CheckResult {
  const id = "llms.requested";
  if (!c.crawl.connected) return { id, status: "unknown", summary: "Needs server logs or Cloudflare to tell.", evidence: [] };
  const rows = c.crawl.rows.filter((r) => r.path === "/llms.txt" || r.path === "/llms-full.txt");
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.crawler_id, (by.get(r.crawler_id) ?? 0) + r.requests);
  const evidence = [...by].sort((a, b) => b[1] - a[1]).map(([crawler, n]) => ({ label: crawlerName(crawler), detail: `${plural(n, "request")} in the last 28 days` }));
  if (evidence.length) return { id, status: "info", summary: `Requested by ${list(evidence.map((e) => e.label))} in the last 28 days.`, evidence };
  return {
    id,
    status: staticBlind(c) ? "unknown" : "info",
    summary: staticBlind(c)
      ? "The BD widget can't see requests for static files like /llms.txt: connect the cPanel log archive to know."
      : "No AI crawler requested /llms.txt in the last 28 days.",
    evidence: [],
  };
}

// ---- sitemaps ------------------------------------------------------------------

async function sitemapChecks(c: Context): Promise<CheckResult[]> {
  const fetches = latestPerUrl(c.run.filter((r) => r.kind === "sitemap"));
  const primary = c.view.hosts.get(c.site.primaryHost);
  const declared = primary?.state === "file" ? primary.parsed.sitemaps.map((s) => s.url) : [];
  if (!fetches.length) {
    return [{ id: "sitemap.reachable", status: "unknown", summary: "Not fetched yet.", evidence: [] }];
  }
  const parsed: { row: FetchRow; sitemap: ParsedSitemap }[] = [];
  for (const row of fetches) {
    if (row.status !== 200 || !row.body_key) continue;
    parsed.push({ row, sitemap: parseSitemap((await fetchBody(row.body_key)) ?? "", row.final_url ?? row.url) });
  }
  const good = parsed.filter((p) => p.sitemap.kind !== "unknown");
  const out: CheckResult[] = [];
  const tried = fetches.map((r) => ({ label: r.status ? String(r.status) : "No answer", detail: r.url, url: r.url, status: (r.status === 200 ? "pass" : "warn") as CheckStatus }));
  if (!good.length) {
    const named = declared.length > 0;
    out.push({
      id: "sitemap.reachable",
      status: named ? "fail" : "warn",
      summary: named ? "The sitemap robots.txt names doesn't answer with a sitemap." : `No sitemap found${c.bd ? "" : " at /sitemap.xml or /sitemap_index.xml"}, and robots.txt names none.`,
      evidence: tried,
      ...(c.bd && !named ? { fix: `Brilliant Directories generates one at https://${c.site.primaryHost}/filedata/cache/xml-sitemaps/sitemap.xml (Toolbox → Sitemap Generator): generate it and add its Sitemap line to robots.txt.` } : {}),
    });
    return out;
  }
  const root = good[0]!;
  const urlsets = good.filter((p) => p.sitemap.kind !== "sitemapindex");
  const listed = urlsets.reduce((s, p) => s + p.sitemap.count, 0);
  out.push({
    id: "sitemap.reachable",
    status: "pass",
    summary:
      root.sitemap.kind === "sitemapindex"
        ? `${root.row.url} answers: an index of ${plural(root.sitemap.count, "sitemap")}${urlsets.length ? `; the ${plural(urlsets.length, "one")} read list ${plural(listed, "URL")}` : ""}.`
        : `${root.row.url} answers with ${plural(root.sitemap.count, "URL")}.`,
    evidence: tried,
  });
  const issues = good.flatMap((p) => p.sitemap.issues.map((i) => ({ ...i, url: p.row.url })));
  const errors = issues.filter((i) => i.severity === "error");
  out.push({
    id: "sitemap.valid",
    status: errors.length ? "fail" : issues.length ? "warn" : "pass",
    summary: errors.length ? `${plural(errors.length, "problem")} crawlers won't accept.` : issues.length ? `Valid, with ${plural(issues.length, "warning")}.` : `Valid: ${plural(good.length, "file")} read.`,
    evidence: issues.slice(0, 10).map((i) => ({ label: i.url, detail: i.issue, url: i.url, status: i.severity === "error" ? ("fail" as const) : ("warn" as const) })),
  });
  if (urlsets.length) {
    const withLastmod = urlsets.reduce((s, p) => s + p.sitemap.withLastmod, 0);
    const same = urlsets.some((p) => p.sitemap.sameLastmod);
    const share = listed ? withLastmod / listed : 0;
    out.push({
      id: "sitemap.lastmod",
      status: same ? "warn" : !withLastmod ? "info" : share < 0.5 ? "warn" : "pass",
      summary: same
        ? "Every URL has the same lastmod: the day the sitemap was built, not when pages changed."
        : !withLastmod
          ? "No lastmod dates. Optional, but they tell crawlers what changed."
          : `${pct(share)} of URLs have a lastmod date.`,
      evidence: urlsets.map((p) => ({ label: p.row.url, detail: `${count(p.sitemap.withLastmod)} of ${count(p.sitemap.count)} with lastmod`, url: p.row.url })),
    });
  }
  const sampled = latestPerUrl(c.run.filter((r) => r.kind === "sitemap_url"));
  if (sampled.length) {
    const evidence: Evidence[] = [];
    let bad = 0;
    let soft = 0;
    for (const r of sampled) {
      const facts = r.body_key && r.status === 200 && isHtmlType(r) ? readHtml((await fetchBody(r.body_key)) ?? "") : null;
      const noindex = noindexOf(controlsOf(facts, r.headers["x-robots-tag"])).filter((d) => d.scope === "*" || d.scope === "googlebot" || d.scope === "bingbot");
      let status: CheckStatus = "pass";
      let detail = `${r.status}`;
      if (r.status === null || r.status >= 400) {
        status = "fail";
        bad++;
        detail = r.status ? `${r.status}` : (r.error ?? "No answer");
      } else if (r.redirects.length) {
        status = "warn";
        soft++;
        detail = `${r.redirects[0]!.status} → ${r.final_url ?? "?"}`;
      } else if (noindex.length) {
        status = "warn";
        soft++;
        detail = `200, but ${describeDirective(noindex[0]!)}`;
      }
      evidence.push({ label: r.url, detail, url: r.url, status });
    }
    out.push({
      id: "sitemap.urls_ok",
      status: bad ? "fail" : soft ? "warn" : "pass",
      summary: bad
        ? `${plural(bad, "sampled URL")} of ${count(sampled.length)} ${bad === 1 ? "is" : "are"} missing or failing.`
        : soft
          ? `${plural(soft, "sampled URL")} of ${count(sampled.length)} redirect${soft === 1 ? "s" : ""} or ${soft === 1 ? "is" : "are"} set to noindex.`
          : `All ${plural(sampled.length, "sampled URL")} answer 200.`,
      evidence,
      urls: evidence.filter((e) => e.status !== "pass").map((e) => e.url!),
    });
  }
  return out;
}

// ---- page-level controls -------------------------------------------------------------

async function controlChecks(c: Context): Promise<CheckResult[]> {
  const pages = latestPerUrl(c.run.filter((r) => r.kind === "page" && r.status === 200));
  if (!pages.length) {
    return [
      { id: "controls.noindex", status: "unknown", summary: "No page fetched yet.", evidence: [] },
      { id: "controls.nosnippet", status: "unknown", summary: "No page fetched yet.", evidence: [] },
    ];
  }
  const noindex: Evidence[] = [];
  const nosnippet: Evidence[] = [];
  const noai: Evidence[] = [];
  const hidden: string[] = [];
  let partial = 0;
  for (const r of pages) {
    const facts = r.body_key ? readHtml((await fetchBody(r.body_key)) ?? "") : null;
    const directives = controlsOf(facts, r.headers["x-robots-tag"]);
    const path = (() => {
      try {
        return new URL(r.url).pathname;
      } catch {
        return r.url;
      }
    })();
    for (const d of noindexOf(directives)) {
      noindex.push({ label: path, detail: describeDirective(d), url: r.url, status: "fail" });
      hidden.push(path);
    }
    for (const d of nosnippetOf(directives)) nosnippet.push({ label: path, detail: describeDirective(d), url: r.url, status: "warn" });
    for (const d of noaiOf(directives)) noai.push({ label: path, detail: `${describeDirective(d)} (not a standard: no major crawler documents it)`, url: r.url, status: "info" });
    if (facts?.dataNosnippet) {
      partial++;
      nosnippet.push({ label: path, detail: `${plural(facts.dataNosnippet, "element")} marked data-nosnippet`, url: r.url, status: "info" });
    }
  }
  const checked = `${plural(pages.length, "page")} checked (the home page and the pages you watch)`;
  return [
    {
      id: "controls.noindex",
      status: noindex.length ? "fail" : "pass",
      summary: noindex.length ? `${list([...new Set(hidden)], 3)} ${new Set(hidden).size === 1 ? "is" : "are"} set to noindex.` : `No noindex: ${checked}.`,
      evidence: noindex,
      urls: [...new Set(hidden)],
    },
    {
      id: "controls.nosnippet",
      status: nosnippet.some((e) => e.status === "warn") ? "warn" : "pass",
      summary: nosnippet.some((e) => e.status === "warn")
        ? `${plural(nosnippet.filter((e) => e.status === "warn").length, "page")} can't be quoted (nosnippet or max-snippet:0).`
        : partial
          ? `Pages can be quoted; ${plural(partial, "page")} keep${partial === 1 ? "s" : ""} some parts back with data-nosnippet.`
          : `Pages can be quoted: ${checked}.`,
      evidence: [...nosnippet, ...noai],
    },
  ];
}

// ---- declared vs actual ----------------------------------------------------------------

type Tally = { total: number; refused: number; redirects: number; errors: number };

function tallies(rows: CrawlRow[], filter: (r: CrawlRow) => boolean = () => true): Map<string, Tally> {
  const by = new Map<string, Tally>();
  for (const r of rows) {
    if (!filter(r)) continue;
    const t = by.get(r.crawler_id) ?? { total: 0, refused: 0, redirects: 0, errors: 0 };
    t.total += r.requests;
    if (r.blocked) t.refused += r.requests;
    else if (r.status_class === "3xx") t.redirects += r.requests;
    else if (r.status_class === "5xx") t.errors += r.requests;
    by.set(r.crawler_id, t);
  }
  return by;
}

function refusalCheck(c: Context, id: string, rows: CrawlRow[], connected: boolean, label: string, notConnected: string): CheckResult {
  if (!connected) return { id, status: "unknown", summary: notConnected, evidence: [] };
  const by = tallies(rows);
  if (!by.size) return { id, status: "info", summary: `No AI crawler requests in ${label} in the last 28 days.`, evidence: [] };
  const evidence: Evidence[] = [];
  let fail = false;
  let warn = false;
  const platforms = new Set<string>();
  for (const [crawlerId, t] of [...by].sort((a, b) => b[1].refused - a[1].refused)) {
    const crawler = CRAWLERS.find((x) => x.id === crawlerId);
    if (!crawler || !t.refused) continue;
    const allowed = c.view.site(crawler.token).state !== "disallowed";
    const share = t.refused / t.total;
    let status: CheckStatus = "info";
    if (allowed && t.total >= 10 && share >= 0.2) [status, fail] = ["fail", true];
    else if (allowed && t.total >= 10 && share >= 0.05) [status, warn] = ["warn", true];
    if (status !== "info") platforms.add(crawler.platform);
    evidence.push({
      label: crawler.token,
      detail: `${count(t.refused)} of ${count(t.total)} requests refused (${pct(share)})${allowed ? (c.view.hosts.size ? " although robots.txt allows it" : "") : "; robots.txt disallows it too"}`,
      status,
    });
  }
  const worst = evidence.find((e) => e.status === "fail") ?? evidence.find((e) => e.status === "warn");
  const flagged = evidence.filter((e) => e.status !== "info").length;
  if (fail || warn) {
    return {
      id,
      status: fail ? "fail" : "warn",
      summary: `${worst!.label}: ${worst!.detail}${flagged > 1 ? `; ${plural(flagged - 1, "other crawler")} too` : ""}.`,
      evidence,
      platforms: [...platforms].filter(isUiPlatform),
      ...(c.bd && id === "actual.refusals" ? { fix: BD_FIX } : {}),
    };
  }
  return { id, status: "pass", summary: `AI crawlers got through in ${label}: refusals under 5% for each.`, evidence };
}

function actualChecks(c: Context): CheckResult[] {
  const out: CheckResult[] = [];
  const notConnected = "Needs server logs (the AllSight collector or the cPanel archive) or Cloudflare.";
  if (c.crawl.connected && staticBlind(c) && !c.crawl.rows.some((r) => r.blocked)) {
    out.push({
      id: "actual.refusals",
      status: "unknown",
      summary: "The BD widget sees only the requests your site renders: refusals LiteSpeed makes before PHP runs never reach it. Connect the cPanel log archive to measure them.",
      evidence: [],
      fix: BD_FIX,
    });
  } else {
    out.push(refusalCheck(c, "actual.refusals", c.crawl.rows, c.crawl.connected, c.crawl.source === "logs" ? "your server logs" : "Cloudflare's logs", notConnected));
  }

  // robots.txt as crawlers got it.
  if (!c.crawl.connected) out.push({ id: "actual.robots_fetch", status: "unknown", summary: notConnected, evidence: [] });
  else {
    const robots = tallies(c.crawl.rows, (r) => r.path === "/robots.txt" && r.host === c.site.primaryHost);
    const total = [...robots.values()].reduce((s, t) => s + t.total, 0);
    const failed = [...robots].filter(([, t]) => t.refused + t.errors > 0);
    const failures = failed.reduce((s, [, t]) => s + t.refused + t.errors, 0);
    if (failures) {
      out.push({
        id: "actual.robots_fetch",
        status: "fail",
        summary: `robots.txt itself was refused or failed ${plural(failures, "time")} for AI crawlers in the last 28 days (${list(failed.map(([id, t]) => `${crawlerName(id)} ${count(t.refused + t.errors)}`), 3)}).`,
        evidence: failed.map(([id, t]) => ({ label: crawlerName(id), detail: `${count(t.refused)} refused, ${count(t.errors)} server errors, of ${count(t.total)}`, status: "fail" as const })),
        ...(c.bd ? { fix: BD_FIX } : {}),
      });
    } else if (total) {
      out.push({ id: "actual.robots_fetch", status: "pass", summary: `AI crawlers read robots.txt ${plural(total, "time")} in the last 28 days, never refused.`, evidence: [] });
    } else {
      out.push({
        id: "actual.robots_fetch",
        status: staticBlind(c) ? "unknown" : "info",
        summary: staticBlind(c) ? "The BD widget can't see robots.txt requests (a static file): connect the cPanel log archive." : "No AI crawler requested robots.txt in the last 28 days.",
        evidence: [],
      });
    }
  }

  // The redirect tax.
  if (!c.crawl.connected) out.push({ id: "actual.redirects", status: "unknown", summary: notConnected, evidence: [] });
  else {
    const all = tallies(c.crawl.rows);
    const total = [...all.values()].reduce((s, t) => s + t.total, 0);
    const redirects = [...all.values()].reduce((s, t) => s + t.redirects, 0);
    const share = total ? redirects / total : 0;
    const byPath = new Map<string, number>();
    for (const r of c.crawl.rows) if (r.status_class === "3xx" && !r.blocked) byPath.set(r.path, (byPath.get(r.path) ?? 0) + r.requests);
    const top = [...byPath].sort((a, b) => b[1] - a[1]).slice(0, 5);
    out.push({
      id: "actual.redirects",
      status: total < 20 ? "info" : share >= 0.3 ? "warn" : "pass",
      summary: total < 20 ? "Too few crawler requests in the last 28 days to judge." : `${pct(share)} of ${plural(total, "AI crawler request")} were redirects.`,
      evidence: top.map(([path, n]) => ({ label: path, detail: `${plural(n, "redirect")}` })),
      urls: share >= 0.3 ? top.map(([path]) => path) : [],
    });
  }

  // Disallowed pages fetched anyway, since the robots.txt in force appeared.
  if (!c.crawl.connected || !c.view.hosts.size) {
    out.push({ id: "actual.disallowed_fetched", status: "unknown", summary: c.crawl.connected ? "No robots.txt read yet." : notConnected, evidence: [] });
  } else {
    const fetched = new Map<string, { crawler: Crawler; verified: number; unverified: number; paths: Set<string> }>();
    for (const r of c.crawl.rows) {
      if (r.status_class !== "2xx" || r.blocked) continue;
      const crawler = CRAWLERS.find((x) => x.id === r.crawler_id);
      const h = c.view.hosts.get(r.host) ?? c.view.hosts.get(c.site.primaryHost);
      if (!crawler || !h || h.state !== "file") continue;
      if (r.day <= todayIn(c.site.timezone, h.firstSeenAt)) continue;
      if (accessForPath(h.parsed, crawler.token, r.path).state !== "disallowed") continue;
      const e = fetched.get(crawler.id) ?? { crawler, verified: 0, unverified: 0, paths: new Set<string>() };
      if (r.verification === "verified") e.verified += r.requests;
      else e.unverified += r.requests;
      e.paths.add(r.path);
      fetched.set(crawler.id, e);
    }
    const evidence: Evidence[] = [...fetched.values()].map((e) => ({
      label: e.crawler.token,
      detail: `${plural(e.verified + e.unverified, "request")} for ${plural(e.paths.size, "disallowed page")} got 200${e.verified ? ` (${count(e.verified)} verified)` : " (none verified)"}${e.crawler.robots === "may_ignore" ? "; its operator says it may ignore robots.txt for user requests" : ""}`,
      status: e.crawler.robots === "honours" && e.verified ? "warn" : "info",
    }));
    const flagged = evidence.filter((e) => e.status === "warn");
    out.push({
      id: "actual.disallowed_fetched",
      status: flagged.length ? "warn" : evidence.length ? "info" : "pass",
      summary: flagged.length
        ? `${list(flagged.map((e) => e.label))} fetched pages robots.txt disallows.`
        : evidence.length
          ? `Only crawlers that may ignore robots.txt, or that couldn't be verified, fetched disallowed pages.`
          : "No AI crawler fetched a page robots.txt disallows.",
      evidence,
    });
  }

  // Cloudflare's own view, when it isn't already the crawler source above.
  const edge =
    c.crawl.source === "cloudflare" && c.cloudflare.connected
      ? refusalCheck(c, "cloudflare.blocks", c.crawl.rows, true, "Cloudflare's logs", "")
      : refusalCheck(c, "cloudflare.blocks", c.cloudflare.rows, c.cloudflare.connected, "Cloudflare's logs", "Cloudflare isn't connected: connect it to check for edge blocks.");
  // And what the zone's WAF rules say, when AllSight has read them (W5-G).
  out.push(withEdgeRules(edge, c.edge, c.view, isUiPlatform));
  return out;
}

/** Every check for the site, in the catalog's order. since: when the latest fetch run started. */
export async function evaluateReadiness(tx: Tx, site: SiteInfo, since: Date | null): Promise<CheckResult[]> {
  const c = await context(tx, site, since);
  const results = [
    robotsReachable(c),
    robotsParses(c),
    serverConfig(c),
    purposeCheck(c, "robots.ai_search", "search_index", "AI search crawler"),
    purposeCheck(c, "robots.ai_user", "user_fetch", "AI user fetcher"),
    trainingCheck(c),
    sitemapLine(c),
    contentSignals(c),
    ...(await llmsChecks(c)),
    ...(await sitemapChecks(c)),
    ...(await controlChecks(c)),
    ...actualChecks(c),
  ];
  return results.sort((a, b) => CHECK_IDS.indexOf(a.id) - CHECK_IDS.indexOf(b.id));
}

/** Replaces the site's results for one local day. */
export async function saveReadiness(tx: Tx, site: { clientId: string; siteId: string }, day: IsoDate, results: CheckResult[]): Promise<void> {
  await tx.query("delete from facts.readiness_checks where client_id = $1 and site_id = $2 and day = $3", [site.clientId, site.siteId, day]);
  if (!results.length) return;
  await tx.query(
    `insert into facts.readiness_checks (client_id, site_id, day, check_id, status, summary, details, deriver_version)
     select $1, $2, $3, * , $7 from unnest($4::text[], $5::text[], $6::text[], $8::jsonb[])`,
    [
      site.clientId,
      site.siteId,
      day,
      results.map((r) => r.id),
      results.map((r) => r.status),
      results.map((r) => r.summary.slice(0, 1000)),
      READINESS_VERSION,
      results.map((r) => JSON.stringify({ evidence: r.evidence.slice(0, 40), ...(r.fix ? { fix: r.fix } : {}), platforms: r.platforms ?? [], urls: r.urls ?? [] })),
    ],
  );
}
