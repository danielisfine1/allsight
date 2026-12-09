// GA4's state for a site (W5-D), as the charts' SourceStatus and the Sources
// page's card, from the connection, its latest history import and the ga4
// coverage (rollups/referrals.ts); nothing scans facts.
//
//   not_connected      no live connection (a disconnected one's history is
//                      still readable: historyFrom says from when)
//   backfilling        importing history, months done of months planned
//   healthy            pulled within 8 hours (the sync runs every 3)
//   stale              no successful pull for 8 hours
//   reauth_required    Google stopped accepting the account's access
//   insufficient_scope the account can't read the property (or unticked
//                      analytics access)
//   rate_limited       GA4's quota for the property is spent until the hour
//   provider_error     GA4 answered with an error AllSight didn't expect
//
// tz is the property's: GA4's dates, and so the rollup's days, are in it.

import { googleOAuth } from "../config.ts";
import type { Tx } from "../tenant.ts";
import type { Connection, SourceState, SourceStatus } from "../api/contract.ts";
import type { SiteInfo } from "../api/sources.ts";

const STALE_AFTER_MS = 8 * 3_600_000;

export const GA4_ADDS =
  "AI-referred sessions from ChatGPT, Perplexity, Gemini, Copilot, Claude and others, the pages they land on, their share of all visits and the key events they lead to, with GA4's history from day one. Read-only.";

type Row = {
  status: SourceState;
  status_note: string | null;
  live: boolean;
  last_sync_at: Date | null;
  disconnected_at: Date | null;
  external_name: string;
  external_id: string;
  account_name: string | null;
  time_zone: string;
  run_status: string | null;
  windows_total: number | null;
  windows_done: number | null;
  windows_failed: number | null;
  rows: string | null;
  started_at: Date | null;
  history_from: string | null;
  data_through: string | null;
};

async function read(tx: Tx, site: SiteInfo): Promise<Row | undefined> {
  const { rows } = await tx.query<Row>(
    `select c.status, c.status_note, c.disconnected_at is null as live, c.last_sync_at, c.disconnected_at, c.external_name, c.external_id,
            g.account_name, g.time_zone, r.status as run_status, r.windows_total, r.windows_done, r.windows_failed, r.rows::text, r.started_at,
            (select min(day)::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'ga4' and state <> 'gap') as history_from,
            (select max(day)::text from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = 'ga4' and state = 'final') as data_through
       from core.connections c
       join core.ga4_connections g on g.client_id = c.client_id and g.connection_id = c.connection_id
       left join lateral (select status, windows_total, windows_done, windows_failed, rows, started_at from ops.sync_runs s
                           where s.client_id = c.client_id and s.connection_id = c.connection_id and s.kind = 'backfill'
                           order by s.started_at desc limit 1) r on true
      where c.client_id = $1 and c.site_id = $2 and c.source = 'ga4'
      order by (c.disconnected_at is null) desc, c.created_at desc limit 1`,
    [site.clientId, site.siteId],
  );
  return rows[0];
}

const fmtDay = (d: Date) => d.toISOString().slice(0, 10);

/** GA4's SourceStatus for the site. */
export async function ga4Status(tx: Tx, site: SiteInfo, now = new Date()): Promise<SourceStatus> {
  const c = await read(tx, site);
  const base = (status: SourceState, extra: Partial<SourceStatus> = {}): SourceStatus => ({ source: "ga4", status, label: "Google Analytics 4", tz: c?.time_zone ?? site.timezone, ...extra });
  if (!c) return base("not_connected");
  const freshness: Partial<SourceStatus> = {
    ...(c.last_sync_at ? { lastSyncAt: c.last_sync_at.toISOString(), lastDataAt: c.last_sync_at.toISOString() } : {}),
    ...(c.data_through ? { dataThrough: c.data_through } : {}),
    ...(c.history_from ? { historyFrom: c.history_from } : {}),
  };
  if (!c.live) return base("not_connected", { ...freshness, note: `Disconnected on ${fmtDay(c.disconnected_at!)}; the history imported until then is kept.` });
  let status = c.status;
  const notes: string[] = [];
  if (status === "backfilling" && c.windows_total) {
    notes.push(`Importing history: ${(c.windows_done ?? 0) + (c.windows_failed ?? 0)} of ${c.windows_total} months.`);
  } else if (status === "healthy" && c.last_sync_at && now.getTime() - c.last_sync_at.getTime() > STALE_AFTER_MS) {
    status = "stale";
    notes.push(`Last pulled ${Math.round((now.getTime() - c.last_sync_at.getTime()) / 3_600_000)} hours ago.`);
  } else if (c.status_note) {
    notes.push(c.status_note);
  }
  if (c.time_zone !== site.timezone) notes.push(`GA4's days are in the property's timezone (${c.time_zone}); the site's are in ${site.timezone}.`);
  return base(status, { ...freshness, ...(notes.length ? { note: notes.join(" ") } : {}) });
}

/** The Sources page's GA4 card. masked: a client's own user (no account details). */
export async function ga4Card(tx: Tx, site: SiteInfo, status: SourceStatus, masked: boolean, base: string, now = new Date()): Promise<Connection> {
  const card: Connection = { provider: "ga4", label: "Google Analytics 4", sources: ["ga4"], status: status.status, adds: GA4_ADDS };
  const page = `${base}/setup/sources/ga4`;
  const c = await read(tx, site);
  const client = googleOAuth();
  if (!c || !c.live) {
    if (!client.clientId || !client.clientSecret) return { ...card, note: "Google Analytics can't be connected on this server yet: its Google OAuth client isn't set up." };
    return { ...card, ...(status.historyFrom ? { historyFrom: status.historyFrom } : {}), ...(status.note ? { note: status.note } : {}) };
  }
  const connection: Connection = {
    ...card,
    externalProperty: [c.external_name, masked ? null : c.account_name, c.external_id].filter(Boolean).join(" · "),
    ...(status.lastSyncAt ? { lastSyncAt: status.lastSyncAt } : {}),
    ...(status.dataThrough ? { dataThrough: status.dataThrough } : {}),
    ...(status.historyFrom ? { historyFrom: status.historyFrom } : {}),
  };
  if (c.run_status === "running" && c.windows_total) {
    const finished = (c.windows_done ?? 0) + (c.windows_failed ?? 0);
    const elapsed = c.started_at ? (now.getTime() - c.started_at.getTime()) / 1000 : 0;
    connection.backfill = {
      progress: finished / c.windows_total,
      rows: Number(c.rows ?? 0),
      etaSeconds: Math.max(1, Math.round(finished ? (elapsed / finished) * (c.windows_total - finished) : 20 * c.windows_total)),
      // GA4's history is imported a month at a time (the UI says months for GA4).
      days: c.windows_total,
    };
  }
  const again = { label: "Connect again", href: page };
  if (status.status === "reauth_required" || status.status === "token_expired") {
    connection.problem = {
      title: "Google stopped accepting AllSight's access",
      fix: `${status.note ?? "The Google account's access was revoked or expired."} Connect again with an account that can read the property: the history stays, and the days in between are pulled again.`,
      action: again,
    };
  } else if (status.status === "insufficient_scope") {
    connection.problem = { title: "The Google account can't read this property", fix: status.note ?? "Give the account Viewer access to the property in GA4, or connect with one that has it.", action: again };
  } else if (status.status === "stale") {
    connection.problem = {
      title: "No new GA4 data for hours",
      fix: "The three-hourly pull hasn't succeeded since. AllSight keeps retrying on its own; Sync now on the GA4 page tries at once. Missing days are pulled again once it works.",
      action: { label: "Open GA4", href: page },
    };
  } else if (status.status === "rate_limited" || status.status === "provider_error") {
    connection.problem = { title: status.status === "rate_limited" ? "GA4's quota is spent for now" : "GA4 isn't answering properly", fix: status.note ?? "AllSight retries on its own; nothing to do unless it lasts a day." };
  }
  connection.note =
    status.status === "healthy" || status.status === "backfilling"
      ? `Reported by GA4 on its own dates (${c.time_zone}). AllSight reads the last 14 days again every 3 hours: GA4 revises recent days.`
      : status.note;
  return connection;
}
