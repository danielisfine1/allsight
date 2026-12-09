// What the setup screens say about a site's tag: its install, health
// (receiving, silent, never seen, disabled), the last day's counts, the last
// 14 days, hostnames that aren't the site's, and what it has measured (from
// the rollups only, never facts or raw). Also the tag as a source for the
// Sources page, the setup checklist and the source statuses.

import { addDays } from "../api/dates.ts";
import type { SiteInfo } from "../api/sources.ts";
import type { ChecklistItem, Connection, IsoDate, SourceStatus, TagCounts, TagMeasured, TagMode, TagSetup, TagState } from "../api/contract.ts";
import { tagUrls } from "../config.ts";
import type { Tx } from "../tenant.ts";

/** No page view for this long: "silent". A small site can go a quiet night; a day is worth a look. */
export const TAG_SILENT_MS = 24 * 3_600_000;

type InstallRow = {
  tag_id: string;
  mode: TagMode;
  created_at: Date;
  disabled_at: Date | null;
  last_hit_at: Date | null;
  last_hit_host: string | null;
  last_hit_path: string | null;
  last_ai_at: Date | null;
  tag_version: string | null;
  rejected_hosts: Array<{ host: string; count: number; lastSeenAt: string }>;
};

export async function readInstall(tx: Tx, site: { clientId: string; siteId: string }): Promise<InstallRow | null> {
  const { rows } = await tx.query<InstallRow>(
    `select tag_id, mode, created_at, disabled_at, last_hit_at, last_hit_host, last_hit_path, last_ai_at, tag_version, rejected_hosts
       from core.tag_installs where client_id = $1 and site_id = $2`,
    [site.clientId, site.siteId],
  );
  return rows[0] ?? null;
}

const hoursSince = (at: Date, now: Date) => Math.floor((now.getTime() - at.getTime()) / 3_600_000);

/** The tag's state and how the UI says it. */
export function tagState(install: InstallRow | null, now: Date): { state: TagState; label: string } {
  if (!install) return { state: "not_installed", label: "Not installed" };
  if (install.disabled_at) return { state: "disabled", label: "Switched off" };
  const last = [install.last_hit_at, install.last_ai_at].filter((d): d is Date => d !== null).sort((a, b) => b.getTime() - a.getTime())[0];
  if (!last) return { state: "never_seen", label: "Waiting for the first hit" };
  if (now.getTime() - last.getTime() <= TAG_SILENT_MS) return { state: "receiving", label: "Receiving" };
  const hours = hoursSince(last, now);
  return { state: "silent", label: hours < 48 ? `Silent for ${hours} hours` : `Silent for ${Math.floor(hours / 24)} days` };
}

const ZERO: TagCounts = { views: 0, landings: 0, aiEvents: 0, tests: 0, bots: 0, otherHost: 0, noConsent: 0, late: 0, limited: 0 };

async function last24h(tx: Tx, site: SiteInfo, now: Date): Promise<TagCounts> {
  const { rows } = await tx.query<TagCounts>(
    `select coalesce(sum(views), 0)::int as views, coalesce(sum(landings), 0)::int as landings, coalesce(sum(ai_events), 0)::int as "aiEvents",
            coalesce(sum(tests), 0)::int as tests, coalesce(sum(bots), 0)::int as bots, coalesce(sum(other_host), 0)::int as "otherHost",
            coalesce(sum(no_consent), 0)::int as "noConsent", coalesce(sum(late), 0)::int as late, coalesce(sum(limited), 0)::int as limited
       from ops.tag_counters where client_id = $1 and site_id = $2 and hour > $3::timestamptz - interval '24 hours'`,
    [site.clientId, site.siteId, now],
  );
  return rows[0] ?? ZERO;
}

async function daily(tx: Tx, site: SiteInfo): Promise<TagSetup["daily"]> {
  const from = addDays(site.today, -13);
  const { rows } = await tx.query<{ day: string; views: number; ai_sessions: number }>(
    `select d::date::text as day,
            coalesce((select sum(c.views)::int from ops.tag_counters c
                       where c.client_id = $1 and c.site_id = $2 and (c.hour at time zone $5)::date = d::date), 0) as views,
            coalesce((select sum(r.sessions)::int from rollup.tag_page_day r
                       where r.client_id = $1 and r.site_id = $2 and r.day = d::date), 0) as ai_sessions
       from generate_series($3::date, $4::date, interval '1 day') d
      order by 1`,
    [site.clientId, site.siteId, from, site.today, site.timezone],
  );
  return rows.map((r) => ({ day: r.day, views: r.views, aiSessions: r.ai_sessions }));
}

/** AI-referred visits the tag measured from `from` to `to` (site days), from the rollups. */
export async function tagMeasured(tx: Tx, site: { clientId: string; siteId: string }, from: IsoDate, to: IsoDate): Promise<TagMeasured> {
  const params = [site.clientId, site.siteId, from, to];
  const { rows: totals } = await tx.query<{ sessions: number; pageviews: number; key_events: number; converted: number }>(
    `select coalesce(sum(sessions), 0)::int as sessions, coalesce(sum(pageviews), 0)::int as pageviews,
            coalesce(sum(key_events), 0)::int as key_events, coalesce(sum(converted_sessions), 0)::int as converted
       from rollup.tag_page_day where client_id = $1 and site_id = $2 and day between $3 and $4`,
    params,
  );
  const { rows: platforms } = await tx.query<{ platform: string; name: string; sessions: number }>(
    `select r.platform_id as platform, p.name, sum(r.sessions)::int as sessions
       from rollup.tag_page_day r join ref.platforms p on p.platform_id = r.platform_id
      where r.client_id = $1 and r.site_id = $2 and r.day between $3 and $4
      group by 1, 2 order by 3 desc, 2`,
    params,
  );
  const { rows: pages } = await tx.query<{ page_id: string; path: string; sessions: number; key_events: number }>(
    `select r.page_id::text, p.path, sum(r.sessions)::int as sessions, sum(r.key_events)::int as key_events
       from rollup.tag_page_day r join core.pages p on p.client_id = r.client_id and p.site_id = r.site_id and p.page_id = r.page_id
      where r.client_id = $1 and r.site_id = $2 and r.day between $3 and $4
      group by 1, 2 order by 3 desc, 2 limit 10`,
    params,
  );
  const { rows: events } = await tx.query<{ name: string; events: number; sessions: number }>(
    `select event_name as name, sum(events)::int as events, sum(sessions)::int as sessions
       from rollup.tag_event_day where client_id = $1 and site_id = $2 and day between $3 and $4
      group by 1 order by 2 desc, 1 limit 20`,
    params,
  );
  const t = totals[0]!;
  return {
    from,
    to,
    provenance: "measured",
    sessions: t.sessions,
    pageviews: t.pageviews,
    keyEvents: t.key_events,
    convertedSessions: t.converted,
    byPlatform: platforms,
    topPages: pages.map((p) => ({ pageId: p.page_id, path: p.path, sessions: p.sessions, keyEvents: p.key_events })),
    events,
  };
}

export async function readTagSetup(tx: Tx, site: SiteInfo, canManage: boolean, now = new Date()): Promise<TagSetup> {
  const install = await readInstall(tx, site);
  const { rows: hosts } = await tx.query<{ host: string }>(
    "select host from core.site_hosts where client_id = $1 and site_id = $2 and archived_at is null order by is_primary desc, host",
    [site.clientId, site.siteId],
  );
  const urls = tagUrls();
  const { state, label } = tagState(install, now);
  return {
    install: install
      ? { tagId: install.tag_id, mode: install.mode, enabled: !install.disabled_at, createdAt: install.created_at.toISOString(), tagVersion: install.tag_version }
      : null,
    scriptUrl: urls.script,
    endpoint: urls.endpoint,
    hosts: hosts.map((h) => h.host),
    state,
    label,
    lastHit: install?.last_hit_at ? { at: install.last_hit_at.toISOString(), host: install.last_hit_host, path: install.last_hit_path } : null,
    lastAiAt: install?.last_ai_at?.toISOString() ?? null,
    last24h: install ? await last24h(tx, site, now) : ZERO,
    daily: install ? await daily(tx, site) : [],
    rejectedHosts: install?.rejected_hosts ?? [],
    measured: await tagMeasured(tx, site, addDays(site.today, -27), site.today),
    canManage,
  };
}

/** The tag as a source (SourceStatus, source tag): what Traffic and the freshness indicator read. */
export async function tagSourceStatus(tx: Tx, site: SiteInfo, now = new Date()): Promise<SourceStatus> {
  const install = await readInstall(tx, site);
  const { state, label } = tagState(install, now);
  const base: SourceStatus = { source: "tag", status: "not_connected", label: "Tracking tag", tz: site.timezone };
  if (!install) return base;
  const { rows } = await tx.query<{ history_from: string | null; data_through: string | null }>(
    `select min(day) filter (where state <> 'gap')::text as history_from, max(day) filter (where state = 'final')::text as data_through
       from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'tag'`,
    [site.clientId, site.siteId],
  );
  const last = [install.last_hit_at, install.last_ai_at].filter((d): d is Date => d !== null).sort((a, b) => b.getTime() - a.getTime())[0];
  const status = state === "disabled" ? "paused_by_user" : state === "never_seen" ? "awaiting_first_data" : state === "silent" ? "stale" : "healthy";
  return {
    ...base,
    status,
    ...(last ? { lastDataAt: last.toISOString(), lastSyncAt: last.toISOString() } : {}),
    ...(rows[0]?.data_through ? { dataThrough: rows[0].data_through } : {}),
    ...(rows[0]?.history_from ? { historyFrom: rows[0].history_from } : {}),
    note:
      state === "receiving"
        ? "AI-referred visits measured by AllSight's tag. It can't see crawlers: they don't run JavaScript."
        : state === "never_seen"
          ? "Add the snippet to the site, then verify it."
          : state === "disabled"
            ? "The tag is switched off: hits are ignored."
            : `${label}: is the snippet still on the site?`,
  };
}

const TAG_ADDS = "AI-referred visits measured by AllSight itself, cookieless, on every page, with the key events you mark. It can't see crawlers: they don't run JavaScript.";

/** The Sources page's row for the tag. */
export async function tagConnection(tx: Tx, site: SiteInfo, base: string, now = new Date()): Promise<Connection> {
  const install = await readInstall(tx, site);
  const status = await tagSourceStatus(tx, site, now);
  const row: Connection = { provider: "tag", label: "Tracking tag", sources: ["tag"], status: status.status, adds: TAG_ADDS, beta: true };
  if (!install) return { ...row, note: "Optional. Measures AI-referred visits; server logs remain the crawler source." };
  const open = { label: "Open the tag's setup", href: `${base}/setup/sources/tag` };
  const connection: Connection = {
    ...row,
    externalProperty: `${install.tag_id} · ${install.mode === "consent" ? "waits for consent" : "cookieless"}`,
    ...(status.lastSyncAt ? { lastSyncAt: status.lastSyncAt } : {}),
    ...(status.dataThrough ? { dataThrough: status.dataThrough } : {}),
    ...(status.historyFrom ? { historyFrom: status.historyFrom } : {}),
    ...(status.note ? { note: status.note } : {}),
  };
  if (status.status === "stale") {
    connection.problem = {
      title: "The tag has gone quiet",
      fix: "No page view has arrived for a day. Check the snippet is still in the site's <head>, that its tag id matches, and, in consent mode, that the consent banner reaches the tag. Then verify.",
      action: open,
    };
  } else if (install.rejected_hosts.length && now.getTime() - Date.parse(install.rejected_hosts[0]!.lastSeenAt) < 86_400_000) {
    connection.problem = {
      title: `Hits from ${install.rejected_hosts[0]!.host}, which isn't one of this site's hostnames`,
      fix: "The tag only counts the site's own hostnames. If that one is the site too, add it in Site settings; otherwise someone copied the snippet, and nothing from it is counted.",
      action: open,
    };
  }
  return connection;
}

/** The setup checklist's tag step (optional; done once a hit has arrived). */
export async function tagChecklistItem(tx: Tx, site: SiteInfo, base: string, now = new Date()): Promise<ChecklistItem> {
  const install = await readInstall(tx, site);
  const { state, label } = tagState(install, now);
  return {
    id: "tag",
    label: "Tracking tag (beta)",
    level: "optional",
    state: state === "not_installed" ? "todo" : state === "never_seen" ? "waiting" : "done",
    detail:
      state === "not_installed"
        ? "One script line on the site measures people arriving from AI assistants, cookieless. It can't see crawlers."
        : state === "never_seen"
          ? "Waiting for the first hit: add the snippet, then verify."
          : `${label}${install?.mode === "consent" ? " · waits for consent" : " · cookieless"}`,
    unlocks: "AI-referred visits measured by AllSight itself: landing pages and the key events they lead to.",
    action: { label: state === "not_installed" ? "Get the snippet" : "View", href: `${base}/setup/sources/tag` },
  };
}
