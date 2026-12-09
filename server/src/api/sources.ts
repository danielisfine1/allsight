// Each source's state for a site, as the UI's SourceStatus (contract-for-ui
// §2 item 6): status, freshness, the last final day and where history
// starts, in the site's timezone. Built from connections, sync runs, coverage
// and the answer rollup; nothing scans raw data.
//
//   cloudflare   from the site's connection: connecting, backfilling (with
//                progress in the note), healthy, stale after 3 hours without
//                a pull, or why it stopped
//   logs         the site's own server logs: the collector (BD widget,
//                @allsight/next) by its keys, and the cPanel archive by its
//                connection. awaiting first data until something arrives,
//                stale when the collector has been silent 6 hours, the
//                archive's error when its pull stopped working
//   prompt_runs  not connected without prompts; awaiting first data until a
//                run is analysed; budget_exhausted, or provider_error without
//                an API key
//   ga4          the GA4 connection (connections/ga4-status.ts): importing
//                history, healthy, stale after 8 hours without a pull, or
//                why it stopped; tz is the property's
//   tag          AllSight's tracking tag (W5-H, tag/status.ts)
//   site_fetch   AllSight's own daily fetch (readiness/access.ts): awaiting
//                first data until robots.txt is read, stale after 36 hours,
//                provider_error when it didn't answer

import { budgetNow } from "../answers/budget.ts";
import { PROVIDER_KEY_VARS, providerApiKey } from "../config.ts";
import { clientProviders } from "./provider-keys.ts";
import { DEFAULT_ENGINE_IDS, ENGINES } from "../engine/engines.ts";
import { ga4Status } from "../connections/ga4-status.ts";
import { siteFetchStatus } from "../readiness/access.ts";
import { tagSourceStatus } from "../tag/status.ts";
import { SOURCES } from "../reference.ts";
import type { Tx } from "../tenant.ts";
import type { IsoDate, SourceId, SourceState, SourceStatus } from "./contract.ts";
import { addDays, todayIn } from "./dates.ts";

export type SiteInfo = { clientId: string; siteId: string; timezone: string; primaryHost: string; today: IsoDate };

export async function siteInfo(tx: Tx, clientId: string, siteId: string, now = new Date()): Promise<SiteInfo> {
  const { rows } = await tx.query<{ timezone: string; host: string }>(
    `select s.timezone, h.host from core.sites s
       join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.is_primary and h.archived_at is null
      where s.client_id = $1 and s.site_id = $2`,
    [clientId, siteId],
  );
  const row = rows[0]!;
  return { clientId, siteId, timezone: row.timezone, primaryHost: row.host, today: todayIn(row.timezone, now) };
}

const label = (source: SourceId) => SOURCES.find((s) => s.id === source)?.label ?? source;

const STALE_AFTER_MS = 3 * 3_600_000;
const COLLECTOR_SILENT_MS = 6 * 3_600_000;

export type CrawlerSource = "cloudflare" | "logs";

/**
 * Where a site's crawler numbers come from: its own server logs once they
 * hold a day (measured), else Cloudflare (reported). One source per site,
 * never added up (contract C5). C13's handover (both series side by side,
 * with the date) needs a field lib/data's types don't have yet.
 */
export async function crawlerSource(tx: Tx, site: { clientId: string; siteId: string }): Promise<CrawlerSource> {
  const { rows } = await tx.query<{ logs: boolean }>(
    `select exists (select 1 from rollup.source_coverage_day
                     where client_id = $1 and site_id = $2 and source = 'logs' and state <> 'gap') as logs`,
    [site.clientId, site.siteId],
  );
  return rows[0]?.logs ? "logs" : "cloudflare";
}

export const crawlerProvenance = (source: CrawlerSource) => (source === "logs" ? ("measured" as const) : ("reported" as const));

/**
 * The status that explains a site's crawler numbers: its logs once they hold
 * a day, else Cloudflare when connected, else the logs (awaiting first data
 * when a key or archive exists, not connected otherwise).
 */
export function crawlerStatus(statuses: Statuses, source: CrawlerSource): SourceStatus {
  if (source === "logs") return statuses.logs;
  return statuses.cloudflare.status !== "not_connected" ? statuses.cloudflare : statuses.logs;
}

export type Statuses = Record<"cloudflare" | "logs" | "prompt_runs" | "ga4" | "site_fetch" | "tag", SourceStatus>;

export async function sourceStatuses(tx: Tx, site: SiteInfo, now = new Date()): Promise<Statuses> {
  const tz = site.timezone;
  const base = (source: SourceId, status: SourceState, extra: Partial<SourceStatus> = {}): SourceStatus => ({
    source,
    status,
    label: label(source),
    tz,
    ...extra,
  });

  const { rows: connections } = await tx.query<{
    status: SourceState;
    status_note: string | null;
    last_sync_at: Date | null;
    windows_total: number | null;
    windows_done: number | null;
    windows_failed: number | null;
  }>(
    `select c.status, c.status_note, c.last_sync_at, r.windows_total, r.windows_done, r.windows_failed
       from core.connections c
       left join lateral (select windows_total, windows_done, windows_failed from ops.sync_runs s
                           where s.client_id = c.client_id and s.connection_id = c.connection_id and s.kind = 'backfill'
                           order by s.started_at desc limit 1) r on true
      where c.client_id = $1 and c.site_id = $2 and c.source = 'cloudflare' and c.disconnected_at is null
      order by (c.external_id is not null) desc, c.created_at desc limit 1`,
    [site.clientId, site.siteId],
  );
  const { rows: coverage } = await tx.query<{ history_from: string | null; data_through: string | null }>(
    `select min(day) filter (where state <> 'gap')::text as history_from, max(day) filter (where state = 'final')::text as data_through
       from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'cloudflare'`,
    [site.clientId, site.siteId],
  );
  let cloudflare: SourceStatus;
  const c = connections[0];
  if (!c) {
    cloudflare = base("cloudflare", "not_connected");
  } else {
    let status = c.status;
    let note = c.status_note ?? undefined;
    if (status === "backfilling" && c.windows_total) {
      note = `Backfilling: ${(c.windows_done ?? 0) + (c.windows_failed ?? 0)} of ${c.windows_total} days pulled.`;
    }
    if (status === "healthy" && c.last_sync_at && now.getTime() - c.last_sync_at.getTime() > STALE_AFTER_MS) {
      status = "stale";
      note = `Last pulled ${Math.round((now.getTime() - c.last_sync_at.getTime()) / 3_600_000)} hours ago.`;
    }
    const cov = coverage[0];
    cloudflare = base("cloudflare", status, {
      ...(c.last_sync_at ? { lastSyncAt: c.last_sync_at.toISOString(), lastDataAt: c.last_sync_at.toISOString() } : {}),
      ...(cov?.data_through ? { dataThrough: cov.data_through } : {}),
      ...(cov?.history_from ? { historyFrom: cov.history_from } : {}),
      ...(note ? { note } : {}),
    });
  }

  const logs = await logsStatus(tx, site, now, Boolean(c));

  const { rows: answers } = await tx.query<{ prompts: number; history_from: string | null; last_run: Date | null }>(
    `select (select count(*)::int from core.prompts where client_id = $1 and site_id = $2 and status = 'active') as prompts,
            (select min(day)::text from rollup.answer_day where client_id = $1 and site_id = $2 and runs > 0) as history_from,
            (select max(completed_at) from core.runs where client_id = $1 and site_id = $2 and status in ('succeeded', 'incomplete')) as last_run`,
    [site.clientId, site.siteId],
  );
  const a = answers[0]!;
  let promptRuns: SourceStatus;
  if (!a.prompts && !a.history_from) {
    promptRuns = base("prompt_runs", "not_connected");
  } else {
    const budget = await budgetNow(tx, site.clientId, now);
    const freshness: Partial<SourceStatus> = {
      ...(a.last_run ? { lastDataAt: a.last_run.toISOString(), lastSyncAt: a.last_run.toISOString() } : {}),
      ...(a.history_from ? { historyFrom: a.history_from } : {}),
      // A past day's runs are final; today's aren't.
      ...(a.history_from && a.history_from < site.today ? { dataThrough: addDays(site.today, -1) } : {}),
    };
    const missing = a.prompts ? await missingKeys(tx, site) : { all: false, vars: [] };
    if (missing.all) {
      promptRuns = base("prompt_runs", "provider_error", { ...freshness, note: `${missing.vars.join(", ")} ${missing.vars.length === 1 ? "isn't" : "aren't"} set on the server, so prompts can't run.` });
    } else if (budget.exhausted) {
      promptRuns = base("prompt_runs", "budget_exhausted", { ...freshness, note: `This month's AI budget ($${budget.capUsd}) is used up.` });
    } else if (!a.history_from) {
      promptRuns = base("prompt_runs", "awaiting_first_data", { ...freshness, note: "Run a prompt to see the first answers." });
    } else {
      promptRuns = base("prompt_runs", "healthy", { ...freshness, ...(missing.vars.length ? { note: `Some engines can't run: ${missing.vars.join(", ")} isn't set on the server.` } : {}) });
    }
  }

  return {
    cloudflare,
    logs,
    prompt_runs: promptRuns,
    ga4: await ga4Status(tx, site, now),
    site_fetch: await siteFetchStatus(tx, site, now),
    // W5-H's tag, a traffic source (W5-D: api/traffic-sources.ts).
    tag: await tagSourceStatus(tx, site, now),
  };
}

/** The logs source: the collector's keys and the cPanel archive connection, together. */
async function logsStatus(tx: Tx, site: SiteInfo, now: Date, cloudflare: boolean): Promise<SourceStatus> {
  const base = (status: SourceState, extra: Partial<SourceStatus> = {}): SourceStatus => ({ source: "logs", status, label: label("logs"), tz: site.timezone, ...extra });
  const { rows } = await tx.query<{
    keys: number;
    last_event: Date | null;
    collector: string | null;
    archive_status: SourceState | null;
    archive_note: string | null;
    archive_pull: Date | null;
    history_from: string | null;
    data_through: string | null;
    collector_days: number;
  }>(
    `select (select count(*)::int from core.ingest_keys where client_id = $1 and site_id = $2 and revoked_at is null) as keys,
            (select max(last_used_at) from core.ingest_keys where client_id = $1 and site_id = $2 and revoked_at is null) as last_event,
            (select last_collector from core.ingest_keys where client_id = $1 and site_id = $2 and revoked_at is null and last_used_at is not null
              order by last_used_at desc limit 1) as collector,
            a.status as archive_status, a.status_note as archive_note, a.last_sync_at as archive_pull,
            (select min(day)::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'logs' and state <> 'gap') as history_from,
            (select max(day)::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'logs' and state = 'final') as data_through,
            (select count(*)::int from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'logs' and state = 'partial') as collector_days
       from (select 1) one
       left join lateral (select status, status_note, last_sync_at from core.connections
                           where client_id = $1 and site_id = $2 and source = 'logs' and disconnected_at is null
                           order by created_at desc limit 1) a on true`,
    [site.clientId, site.siteId],
  );
  const r = rows[0]!;
  if (!r.keys && !r.archive_status) {
    return base("not_connected", cloudflare ? { note: "Server logs aren't connected: crawler numbers are Cloudflare's sampled estimates." } : {});
  }
  const last = [r.last_event, r.archive_pull].filter((d): d is Date => d !== null).sort((x, y) => y.getTime() - x.getTime())[0];
  const freshness: Partial<SourceStatus> = {
    ...(last ? { lastDataAt: last.toISOString(), lastSyncAt: last.toISOString() } : {}),
    ...(r.data_through ? { dataThrough: r.data_through } : {}),
    ...(r.history_from ? { historyFrom: r.history_from } : {}),
  };
  const notes: string[] = [];
  if (r.collector === "bd-widget" && r.collector_days) notes.push("BD widget: rendered pages only until each day's cPanel archive arrives.");
  let status: SourceState = "healthy";
  if (r.archive_status && ["reauth_required", "provider_error", "token_expired"].includes(r.archive_status)) {
    status = r.archive_status;
    notes.unshift(r.archive_note ?? "The cPanel archive pull stopped working.");
  } else if (!r.last_event && !r.archive_pull) {
    status = r.archive_status === "backfilling" ? "backfilling" : "awaiting_first_data";
    notes.unshift(r.keys ? "Install the collector, then verify the installation." : "Waiting for the first archive pull.");
  } else if (r.keys && (!r.last_event || now.getTime() - r.last_event.getTime() > COLLECTOR_SILENT_MS)) {
    status = "stale";
    notes.unshift(
      r.last_event
        ? `The collector has sent nothing for ${Math.floor((now.getTime() - r.last_event.getTime()) / 3_600_000)} hours.`
        : "The collector hasn't sent anything yet.",
    );
  }
  return base(status, { ...freshness, ...(notes.length ? { note: notes.join(" ") } : {}) });
}

/** The provider keys the site's active prompts need and the server lacks; all: none of their engines can run. */
async function missingKeys(tx: Tx, site: SiteInfo): Promise<{ all: boolean; vars: string[] }> {
  const { rows } = await tx.query<{ engine_id: string }>(
    `select distinct unnest(coalesce(engine_ids, $3::text[])) as engine_id from core.prompts
      where client_id = $1 and site_id = $2 and status = 'active'`,
    [site.clientId, site.siteId, DEFAULT_ENGINE_IDS],
  );
  const providers = [...new Set(rows.map((r) => ENGINES[r.engine_id]?.spec.provider).filter((p): p is keyof typeof PROVIDER_KEY_VARS => !!p))];
  const own = await clientProviders(tx, site.clientId);
  const missing = providers.filter((p) => !own.has(p) && !providerApiKey(p));
  return { all: providers.length > 0 && missing.length === providers.length, vars: missing.map((p) => PROVIDER_KEY_VARS[p]) };
}
