// lib/data getConnections: a site's sources as the Sources page shows them
// (W9, 09 §3): each one's health, freshness and how far its data reaches
// (api/sources.ts, so the page and the charts agree), what it would add when
// it isn't connected, the access it was given (never the secret; a client's
// own users don't see even its last characters, D12), and a problem with its
// fix when someone has to act.
//
//   logs         the site's own server logs (D20): the collector by its keys
//                (receiving / silent / never seen) and the BD cPanel archive
//   cloudflare   the zone, its last pull, the history import's progress, the
//                token's kind, last four, permissions and who added it
//   site_fetch             AllSight's daily fetch (nothing to connect): its state
//   ga4          the property, its history import, problems with their fix
//                (connections/ga4-status.ts)
//   tag          AllSight's tracking tag (beta, tag/status.ts): its tag id, mode and health

import { ga4Card } from "../connections/ga4-status.ts";
import { collectorHealth } from "../ingest/status.ts";
import { readKeys, toKey } from "../ingest/keys.ts";
import { tagConnection } from "../tag/status.ts";
import type { Tx } from "../tenant.ts";
import type { Connection } from "./contract.ts";
import { crawlerSource, type SiteInfo, type Statuses } from "./sources.ts";

const CLOUDFLARE_ADDS =
  "AI crawler requests as Cloudflare sees them at its edge, with no install: the 31 days of history it keeps, then every hour. For sites whose server logs can't be collected, and for the cache hits and edge blocks a server never logs.";
const LOGS_ADDS =
  "Every AI crawler request the site's server answers, with its status code, measured by AllSight's collector (the BD widget or @allsight/next), plus the daily cPanel archive on BD sites.";

const BROKEN = ["token_expired", "reauth_required", "insufficient_scope"];

function hoursAgo(iso: string | undefined, now: Date): number | null {
  return iso ? Math.floor((now.getTime() - Date.parse(iso)) / 3_600_000) : null;
}

async function cloudflareConnection(tx: Tx, site: SiteInfo, statuses: Statuses, masked: boolean, base: string, now: Date): Promise<Connection> {
  const status = statuses.cloudflare;
  const { rows } = await tx.query<{
    external_name: string | null;
    plan: string | null;
    token_kind: string | null;
    token_last4: string | null;
    token_expires_at: Date | null;
    zone_read: boolean | null;
    analytics_read: boolean | null;
    created_at: Date;
    added_by: string | null;
    run_status: string | null;
    windows_total: number | null;
    windows_done: number | null;
    windows_failed: number | null;
    rows: string | null;
    started_at: Date | null;
  }>(
    `select c.external_name, c.plan, c.token_kind, c.token_last4, c.token_expires_at, c.zone_read, c.analytics_read, c.created_at,
            coalesce(u.name, u.email) as added_by, r.status as run_status, r.windows_total, r.windows_done, r.windows_failed, r.rows::text, r.started_at
       from core.connections c
       left join auth."user" u on u.id = c.connected_by
       left join lateral (select status, windows_total, windows_done, windows_failed, rows, started_at from ops.sync_runs s
                           where s.client_id = c.client_id and s.connection_id = c.connection_id and s.kind = 'backfill'
                           order by s.started_at desc limit 1) r on true
      where c.client_id = $1 and c.site_id = $2 and c.source = 'cloudflare' and c.disconnected_at is null
      order by (c.external_id is not null) desc, c.created_at desc limit 1`,
    [site.clientId, site.siteId],
  );
  const c = rows[0];
  const base_: Connection = { provider: "cloudflare", label: "Cloudflare", sources: ["cloudflare"], status: status.status, adds: CLOUDFLARE_ADDS };
  if (!c || status.status === "not_connected") return base_;
  const connection: Connection = {
    ...base_,
    ...(c.external_name ? { externalProperty: `${c.external_name}${c.plan ? ` · ${c.plan} plan` : ""}` } : {}),
    ...(status.lastSyncAt ? { lastSyncAt: status.lastSyncAt } : {}),
    ...(status.dataThrough ? { dataThrough: status.dataThrough } : {}),
    ...(status.historyFrom ? { historyFrom: status.historyFrom } : {}),
  };
  if (!masked && c.token_last4) {
    connection.credentials = {
      kind: c.token_kind === "account" ? "Account API token" : "User API token",
      last4: c.token_last4,
      scopes: [...(c.zone_read ? ["Zone · Zone · Read"] : []), ...(c.analytics_read ? ["Zone · Analytics · Read"] : [])],
      addedBy: c.added_by ?? "a former member",
      addedAt: c.created_at.toISOString(),
      ...(c.token_expires_at ? { expiresAt: c.token_expires_at.toISOString() } : {}),
    };
  }
  if (c.run_status === "running" && c.windows_total) {
    const finished = (c.windows_done ?? 0) + (c.windows_failed ?? 0);
    const elapsed = c.started_at ? (now.getTime() - c.started_at.getTime()) / 1000 : 0;
    connection.backfill = {
      progress: finished / c.windows_total,
      rows: Number(c.rows ?? 0),
      // The pace so far, for the days still to pull; a guess until the first day lands.
      etaSeconds: Math.max(1, Math.round(finished ? (elapsed / finished) * (c.windows_total - finished) : 2 * c.windows_total)),
      days: c.windows_total,
    };
  }
  const replace = { label: "Replace the token", href: `${base}/setup/sources/cloudflare` };
  if (status.status === "connecting") {
    connection.problem = { title: "No zone picked yet", fix: "The token was checked, but no zone was chosen. Connect again and pick the zone that serves this site.", action: { label: "Connect", href: replace.href } };
  } else if (BROKEN.includes(status.status)) {
    connection.problem = {
      title: status.status === "insufficient_scope" ? "The token is missing a permission" : "Cloudflare refused the stored token",
      fix: `${status.note ?? "Cloudflare no longer accepts the token."} Create a new token with Zone · Zone · Read and Zone · Analytics · Read for this zone and paste it here. The days in between show as gaps, not zeros, and fill in when it works again.`,
      action: replace,
    };
  } else if (status.status === "stale") {
    connection.problem = {
      title: `No new data for ${hoursAgo(status.lastSyncAt, now) ?? "several"} hours`,
      fix: "The hourly pull hasn't succeeded since. AllSight keeps retrying on its own; if this stays, check the token by replacing it. Missing hours are pulled again once it works.",
      action: replace,
    };
  } else if (status.status === "rate_limited" || status.status === "provider_error") {
    connection.problem = { title: "Cloudflare isn't answering properly", fix: status.note ?? "AllSight retries on its own; nothing to do unless it lasts a day." };
  }
  const logsLead = (await crawlerSource(tx, site)) === "logs";
  connection.note = logsLead
    ? "Server logs are this site's crawler source; Cloudflare's numbers are kept alongside, never added to them."
    : (status.status === "healthy" ? "Cloudflare's own analytics: reported per hour, sampled on busy zones. AllSight pulls every hour." : status.note);
  return connection;
}

async function logsConnection(tx: Tx, site: SiteInfo, statuses: Statuses, base: string, now: Date): Promise<Connection> {
  const status = statuses.logs;
  const base_: Connection = { provider: "logs", label: "Server logs", sources: ["logs"], status: status.status, adds: LOGS_ADDS };
  const keys = (await readKeys(tx, site.clientId, site.siteId)).map((row) => toKey(row));
  const health = collectorHealth(keys, now);
  const { rows: archives } = await tx.query<{ external_name: string; status: string; status_note: string | null }>(
    `select external_name, status, status_note from core.connections
      where client_id = $1 and site_id = $2 and source = 'logs' and disconnected_at is null order by created_at desc limit 1`,
    [site.clientId, site.siteId],
  );
  const archive = archives[0];
  const open = { label: "Open server logs", href: `${base}/setup/sources/logs` };
  if (status.status === "not_connected") return { ...base_, note: "Create a key, install the collector on the site, then verify the installation." };

  const what = health.collector
    ? `${health.collector.name === "bd-widget" ? "BD widget" : health.collector.name === "allsight-next" ? "@allsight/next" : health.collector.name}${health.collector.version ? ` ${health.collector.version}` : ""}${health.collector.platform ? ` · ${health.collector.platform}` : ""}`
    : null;
  const parts = [what, archive ? `cPanel archive from ${archive.external_name}` : null].filter(Boolean);
  const note = [keys.some((k) => !k.revokedAt) ? `Collector: ${health.label}.` : null, status.note].filter(Boolean).join(" ");
  const connection: Connection = {
    ...base_,
    ...(parts.length ? { externalProperty: parts.join(" · ") } : {}),
    ...(status.lastSyncAt ? { lastSyncAt: status.lastSyncAt } : {}),
    ...(status.dataThrough ? { dataThrough: status.dataThrough } : {}),
    ...(status.historyFrom ? { historyFrom: status.historyFrom } : {}),
    ...(note ? { note } : {}),
  };
  if (status.status === "stale") {
    connection.problem = {
      title: "The collector has gone quiet",
      fix: `${status.note ?? "Nothing has arrived for hours."} Check the widget or library is still installed and its key isn't revoked, then run Verify installation.${archive ? " On BD sites the daily cPanel archive fills in the missing days." : ""}`,
      action: open,
    };
  } else if (["reauth_required", "token_expired", "provider_error"].includes(status.status)) {
    connection.problem = { title: "The cPanel archive pull stopped working", fix: status.note ?? "AllSight couldn't sign in to the FTP account: check its password and that it can still read logs/.", action: open };
  }
  return connection;
}

/** The Sources page's list for a site: server logs first (D20), then Cloudflare, then what comes later. */
export async function connectionsFor(tx: Tx, site: SiteInfo, statuses: Statuses, masked: boolean, base: string, now = new Date()): Promise<Connection[]> {
  return [
    await logsConnection(tx, site, statuses, base, now),
    await cloudflareConnection(tx, site, statuses, masked, base, now),
    await ga4Card(tx, site, statuses.ga4, masked, base, now),
    {
      provider: "site_fetch",
      label: "robots.txt fetch",
      sources: ["site_fetch"],
      status: statuses.site_fetch.status,
      adds: "Which AI crawlers your robots.txt allows, checked every day with llms.txt and your sitemaps; changes show up as detected changes. Nothing to connect.",
      externalProperty: `https://${site.primaryHost}/robots.txt`,
      ...(statuses.site_fetch.lastSyncAt ? { lastSyncAt: statuses.site_fetch.lastSyncAt } : {}),
      ...(statuses.site_fetch.historyFrom ? { historyFrom: statuses.site_fetch.historyFrom } : {}),
      note: statuses.site_fetch.note ?? "AllSight's own fetcher reads it once a day: the AI Readiness report shows what it found.",
    },
    // W5-H: the tracking tag (beta).
    await tagConnection(tx, site, base, now),
  ];
}
