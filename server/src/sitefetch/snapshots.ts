// robots.txt versions and the changes between them (robots_snapshots@1), and
// the robots.txt in force as every reader needs it: the Crawlers section,
// the Pages explorer, the Page profile, the Readiness report.
//
// A version is a run of fetches of one host's /robots.txt with the same
// answer: a file (200, by its SHA-256; a 304 repeats the one before) or none
// (404, 410 and other 4xx except 401, 403, 407 and 429: RFC 9309 §2.3.1.3
// says crawlers may then fetch everything). Fetches that failed (5xx, a
// refusal of AllSight's fetcher, a timeout) don't make or end versions: the
// readiness report counts them as errors on their days. deriveRobots()
// rebuilds a host's versions and their parsed lines from its fetches (raw
// never changes, so a version's first fetch is its stable id), and records a
// detected change at every boundary after the first version, idempotently
// (unique per version boundary).
//
// "since" on an access is when the current verdict began: the first fetch of
// the earliest version, counting back from the one in force, that gives the
// same verdict. Before AllSight's first fetch nothing is known, so a verdict
// that has held since then says "since" the first fetch's day.

import { CRAWLERS } from "../crawlers/registry.ts";
import { todayIn, type IsoDate } from "../api/dates.ts";
import type { RobotsAccess, RobotsFile } from "../api/contract.ts";
import type { Tx } from "../tenant.ts";
import { diffLines, type DiffLine } from "./diff.ts";
import { fetchBody } from "./fetch.ts";
import { accessForPath, accessForSite, decideRules, parseRobots, rulesOf, ROBOTS_PARSER_VERSION, type ParsedRobots, type Rule } from "./robots.ts";

export const ROBOTS_DERIVER_VERSION = "robots_snapshots@1";

export type RobotsFetchRow = {
  fetch_id: string;
  requested_at: Date;
  status: number | null;
  not_modified: boolean;
  body_key: string | null;
  body_sha256: Buffer | null;
};

export type Version = {
  firstFetchId: string;
  lastFetchId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  state: "file" | "none";
  status: number;
  sha256: Buffer | null;
  bodyKey: string | null;
};

const REFUSED = new Set([401, 403, 407, 429]);

/** What one fetch says about the file: its content, its absence, or nothing (a failure). */
function signature(row: RobotsFetchRow, previous: Version | undefined): { state: "file" | "none"; sha: Buffer | null; key: string | null; status: number } | null {
  if (row.status === 304 && row.not_modified) return previous ? { state: previous.state, sha: previous.sha256, key: previous.bodyKey, status: previous.status } : null;
  if (row.status === 200 && row.body_sha256 && row.body_key) return { state: "file", sha: row.body_sha256, key: row.body_key, status: 200 };
  if (row.status === 200) return { state: "file", sha: Buffer.alloc(32), key: null, status: 200 };
  if (row.status !== null && row.status >= 400 && row.status < 500 && !REFUSED.has(row.status)) return { state: "none", sha: null, key: null, status: row.status };
  return null;
}

/** A host's fetches, oldest first, as versions. Pure, for the tests. */
export function versionsOf(rows: RobotsFetchRow[]): Version[] {
  const versions: Version[] = [];
  for (const row of rows) {
    const last = versions.at(-1);
    const sig = signature(row, last);
    if (!sig) continue;
    const same = last && last.state === sig.state && (sig.state === "none" || (last.sha256 && sig.sha && last.sha256.equals(sig.sha)));
    if (same) {
      last.lastFetchId = row.fetch_id;
      last.lastSeenAt = row.requested_at;
      continue;
    }
    versions.push({
      firstFetchId: row.fetch_id,
      lastFetchId: row.fetch_id,
      firstSeenAt: row.requested_at,
      lastSeenAt: row.requested_at,
      state: sig.state,
      status: sig.status,
      sha256: sig.sha,
      bodyKey: sig.key,
    });
  }
  return versions;
}

const EMPTY = parseRobots("");

/** Every registry crawler's site-wide verdict under a parsed file. */
function verdicts(parsed: ParsedRobots): Map<string, RobotsAccess["state"]> {
  return new Map(CRAWLERS.map((c) => [c.id, accessForSite(parsed, c.token).state]));
}

export type ChangeDetails = {
  diff: DiffLine[];
  access: { crawler: string; token: string; platform: string; before: RobotsAccess["state"]; after: RobotsAccess["state"] }[];
  before: "file" | "none";
  after: "file" | "none";
};

/** What changed between two versions: the lines, and the crawlers whose site-wide verdict moved. */
export function changeBetween(before: { state: "file" | "none"; text: string }, after: { state: "file" | "none"; text: string }): ChangeDetails {
  const a = before.state === "file" ? parseRobots(before.text) : EMPTY;
  const b = after.state === "file" ? parseRobots(after.text) : EMPTY;
  const va = verdicts(a);
  const vb = verdicts(b);
  return {
    diff: diffLines(
      a.lines.map((l) => l.text),
      b.lines.map((l) => l.text),
    ).slice(0, 400),
    access: CRAWLERS.filter((c) => va.get(c.id) !== vb.get(c.id)).map((c) => ({
      crawler: c.id,
      token: c.token,
      platform: c.platform,
      before: va.get(c.id)!,
      after: vb.get(c.id)!,
    })),
    before: before.state,
    after: after.state,
  };
}

/** Rebuilds one host's versions, their lines and the detected changes between them, from its fetches. */
export async function deriveRobots(tx: Tx, site: { clientId: string; siteId: string }, host: string): Promise<{ versions: number; changes: number }> {
  const { rows } = await tx.query<RobotsFetchRow>(
    `select fetch_id::text, requested_at, status, not_modified, body_key, body_sha256 from raw.site_fetches
      where client_id = $1 and site_id = $2 and kind = 'robots_txt' and host = $3
      order by requested_at, fetch_id`,
    [site.clientId, site.siteId, host],
  );
  const versions = versionsOf(rows);
  await tx.query("delete from facts.robots_snapshots where client_id = $1 and site_id = $2 and host = $3", [site.clientId, site.siteId, host]);
  const texts: string[] = [];
  let changes = 0;
  for (const [i, v] of versions.entries()) {
    const text = v.state === "file" ? ((await fetchBody(v.bodyKey)) ?? "") : "";
    texts.push(text);
    const parsed = v.state === "file" ? parseRobots(text) : EMPTY;
    const next = versions[i + 1];
    await tx.query(
      `insert into facts.robots_snapshots
         (client_id, site_id, host, snapshot_fetch_id, state, http_status, body_sha256, first_seen_at, last_seen_at, replaced_at,
          replaced_by_fetch_id, line_count, errors, warnings, parser_version, deriver_version)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [site.clientId, site.siteId, host, v.firstFetchId, v.state, v.status, v.state === "file" ? v.sha256 : null, v.firstSeenAt, v.lastSeenAt,
        next?.firstSeenAt ?? null, next?.firstFetchId ?? null, parsed.lines.length, parsed.errors, parsed.warnings, ROBOTS_PARSER_VERSION, ROBOTS_DERIVER_VERSION],
    );
    if (parsed.lines.length) {
      const l = parsed.lines;
      await tx.query(
        `insert into facts.robots_lines (client_id, site_id, host, snapshot_fetch_id, line, text, kind, group_no, value, severity, issue)
         select $1, $2, $3, $4, * from unnest($5::int[], $6::text[], $7::text[], $8::int[], $9::text[], $10::text[], $11::text[])`,
        [site.clientId, site.siteId, host, v.firstFetchId, l.map((x) => x.line), l.map((x) => x.text.slice(0, 8000)), l.map((x) => x.kind),
          l.map((x) => x.group), l.map((x) => x.value?.slice(0, 4000) ?? null), l.map((x) => x.severity ?? null), l.map((x) => x.issue?.slice(0, 500) ?? null)],
      );
    }
    if (i === 0) continue;
    const prev = versions[i - 1]!;
    const details = changeBetween({ state: prev.state, text: texts[i - 1]! }, { state: v.state, text });
    const { rowCount } = await tx.query(
      `insert into core.detected_changes (client_id, site_id, kind, host, from_fetch_id, to_fetch_id, previous_seen_at, detected_at, details)
       values ($1, $2, 'robots_txt_changed', $3, $4, $5, $6, $7, $8)
       on conflict (client_id, site_id, kind, host, to_fetch_id) do nothing`,
      [site.clientId, site.siteId, host, prev.lastFetchId, v.firstFetchId, prev.lastSeenAt, v.firstSeenAt, JSON.stringify(details)],
    );
    changes += rowCount ?? 0;
  }
  return { versions: versions.length, changes };
}

// ---- reading what's in force ------------------------------------------------

export type HostRobots = {
  host: string;
  url: string;
  state: "file" | "none";
  status: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  lines: string[];
  parsed: ParsedRobots;
  /** Every version, oldest first, the one in force last. */
  versions: { fetchId: string; firstSeenAt: Date; replacedAt: Date | null; state: "file" | "none"; parsed: ParsedRobots; lines: string[] }[];
};

export type RobotsView = {
  /** The site's hosts with a known robots.txt (a version exists), primary first. */
  hosts: Map<string, HostRobots>;
  primaryHost: string;
  /** Site-wide access for a crawler token, on the primary host; unknown before the first good fetch. */
  site(token: string): RobotsAccess;
  /** Access for a path on a host (the primary host when it has no robots.txt of its own on record). */
  path(token: string, host: string, path: string): RobotsAccess;
  /** The tokens robots.txt disallows on a path: each distinct rule set evaluated once, cheap enough for every page of a site. */
  disallowed(tokens: string[], host: string, path: string): Set<string>;
  /** The file in force on the primary host, for the Crawlers section's panel. */
  file(): RobotsFile | null;
};

/** The robots.txt versions of a site's hosts, ready to answer access questions. */
export async function robotsView(tx: Tx, site: { clientId: string; siteId: string; primaryHost: string; timezone: string }): Promise<RobotsView> {
  const { rows } = await tx.query<{
    host: string;
    snapshot_fetch_id: string;
    state: "file" | "none";
    http_status: number;
    first_seen_at: Date;
    last_seen_at: Date;
    replaced_at: Date | null;
    url: string;
    lines: string[] | null;
  }>(
    `select s.host, s.snapshot_fetch_id::text, s.state, s.http_status, s.first_seen_at, s.last_seen_at, s.replaced_at, f.url,
            (select array_agg(l.text order by l.line) from facts.robots_lines l
              where l.client_id = s.client_id and l.site_id = s.site_id and l.host = s.host and l.snapshot_fetch_id = s.snapshot_fetch_id) as lines
       from facts.robots_snapshots s
       join raw.site_fetches f on f.client_id = s.client_id and f.fetch_id = s.snapshot_fetch_id
      where s.client_id = $1 and s.site_id = $2
      order by s.host, s.first_seen_at`,
    [site.clientId, site.siteId],
  );
  const hosts = new Map<string, HostRobots>();
  for (const r of rows) {
    const lines = r.lines ?? [];
    const parsed = r.state === "file" ? parseRobots(lines.join("\n")) : EMPTY;
    const version = { fetchId: r.snapshot_fetch_id, firstSeenAt: r.first_seen_at, replacedAt: r.replaced_at, state: r.state, parsed, lines };
    const known = hosts.get(r.host);
    if (known) known.versions.push(version);
    if (r.replaced_at === null) {
      const entry: HostRobots = {
        host: r.host,
        url: r.url,
        state: r.state,
        status: r.http_status,
        firstSeenAt: r.first_seen_at,
        lastSeenAt: r.last_seen_at,
        lines,
        parsed,
        versions: known ? known.versions : [version],
      };
      hosts.set(r.host, entry);
    } else if (!known) {
      hosts.set(r.host, { host: r.host, url: r.url, state: r.state, status: r.http_status, firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at, lines, parsed, versions: [version] });
    }
  }
  const day = (at: Date): IsoDate => todayIn(site.timezone, at);

  // The verdict in each version, newest first, while it stays the same: its first day.
  function since(h: HostRobots, state: RobotsAccess["state"], verdictOf: (parsed: ParsedRobots) => RobotsAccess["state"]): IsoDate {
    let first = h.versions.at(-1)!;
    for (let i = h.versions.length - 2; i >= 0; i--) {
      if (verdictOf(h.versions[i]!.parsed) !== state) break;
      first = h.versions[i]!;
    }
    return day(first.firstSeenAt);
  }

  const view: RobotsView = {
    hosts,
    primaryHost: site.primaryHost,
    site(token) {
      const h = hosts.get(site.primaryHost);
      if (!h) return { state: "unknown" };
      const access = accessForSite(h.parsed, token);
      return { ...access, since: since(h, access.state, (p) => accessForSite(p, token).state) };
    },
    path(token, host, path) {
      const h = hosts.get(host) ?? hosts.get(site.primaryHost);
      if (!h) return { state: "unknown" };
      const access = accessForPath(h.parsed, token, path);
      return { ...access, since: since(h, access.state, (p) => accessForPath(p, token, path).state) };
    },
    disallowed(tokens, host, path) {
      const h = hosts.get(host) ?? hosts.get(site.primaryHost);
      const out = new Set<string>();
      if (!h) return out;
      const decided = new Map<Rule[], boolean>();
      for (const token of tokens) {
        const rules = rulesOf(h.parsed, token);
        let no = decided.get(rules);
        if (no === undefined) {
          const rule = decideRules(rules, path);
          decided.set(rules, (no = Boolean(rule && !rule.allow)));
        }
        if (no) out.add(token);
      }
      return out;
    },
    file() {
      const h = hosts.get(site.primaryHost);
      if (!h || h.state !== "file") return null;
      return { url: h.url, fetchedAt: h.lastSeenAt.toISOString(), lines: h.lines };
    },
  };
  return view;
}
