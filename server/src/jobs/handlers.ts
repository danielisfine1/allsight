// What each queue does: the worker registers these, and drain() runs them
// in-process for tests and the smoke script.

import { evaluateAlerts } from "../alerts/evaluate.ts";
import { notifyAlert } from "../alerts/notify.ts";
import { analyze } from "../answers/analyze.ts";
import { sendInvitation } from "../api/members-invitations.ts";
import { pullArchive, syncArchives } from "../archive/pull.ts";
import { closeDays, processEvents } from "../ingest/events.ts";
import { execute } from "../answers/execute.ts";
import { scheduleAll } from "../answers/schedule.ts";
import { backfill, pull, syncAll } from "../ingest/cloudflare.ts";
import { ensureUpcomingPartitions } from "../partitions.ts";
import { rollupWindows } from "../rollups/run.ts";
import { fetchSite, syncSites } from "../sitefetch/run.ts";
import { backfill as ga4Backfill, pull as ga4Pull, syncAll as ga4SyncAll } from "../ga4/sync.ts";
import { closeTagDays, processTagEvents, recordTagCounts } from "../tag/events.ts";
import { reconcileStuck, syncRules, verifyAction } from "../actions/flow.ts";
import type { Handlers } from "./boss.ts";

export const handlers: Handlers = {
  "cf.backfill": (data) => backfill(data),
  "cf.pull": (data) => pull(data),
  "cf.sync": async () => {
    await syncAll();
  },
  "rollup.window": async (data) => {
    await rollupWindows(data);
  },
  "runs.execute": (data) => execute(data),
  "answers.analyze": (data) => analyze(data),
  "answers.schedule": async () => {
    await scheduleAll();
  },
  "maint.partitions": async () => {
    await ensureUpcomingPartitions();
  },
  "ingest.events": (data) => processEvents(data),
  "ingest.close": async () => {
    await closeDays();
  },
  "archive.pull": (data) => pullArchive(data),
  "archive.sync": async () => {
    await syncArchives();
  },
  "mail.invite": (data) => sendInvitation(data),
  "alerts.evaluate": async () => {
    await evaluateAlerts();
  },
  "alerts.notify": (data) => notifyAlert(data),
  "sitefetch.site": (data) => fetchSite(data),
  "sitefetch.sync": async () => {
    await syncSites();
  },
  "ga4.backfill": (data) => ga4Backfill(data),
  "ga4.pull": (data) => ga4Pull(data),
  "ga4.sync": async () => {
    await ga4SyncAll();
  },
  // W5-H: the tracking tag.
  "tag.events": (data) => processTagEvents(data),
  "tag.counts": (data) => recordTagCounts(data),
  "tag.close": async () => {
    await closeTagDays();
  },
  // W5-G: Cloudflare actions.
  "actions.verify": (data) => verifyAction(data.clientId, data.actionId),
  "actions.reconcile": async () => {
    await reconcileStuck();
  },
  "actions.sync": async () => {
    await syncRules();
  },
};

/** Cron schedules the worker keeps (UTC). */
export const SCHEDULES: Array<{
  queue: "cf.sync" | "maint.partitions" | "ingest.close" | "archive.sync" | "alerts.evaluate" | "sitefetch.sync" | "answers.schedule" | "tag.close" | "actions.reconcile" | "actions.sync" | "ga4.sync";
  cron: string;
}> = [
  { queue: "cf.sync", cron: "17 * * * *" },
  { queue: "maint.partitions", cron: "5 3 * * *" },
  { queue: "ingest.close", cron: "25 * * * *" },
  // cPanel appends the day's lines to the archives overnight (server time, often US): a pull in the European morning.
  { queue: "archive.sync", cron: "40 6 * * *" },
  { queue: "alerts.evaluate", cron: "*/10 * * * *" },
  // Readiness (D21): every site's robots.txt, llms.txt, sitemaps and watched pages, spread over the next hour.
  { queue: "sitefetch.sync", cron: "10 5 * * *" },
  // Prompt schedules: each site's day starts at its own midnight, so every hour (a new prompt joins within the hour).
  { queue: "answers.schedule", cron: "3 * * * *" },
  // GA4 (W5-D): the restatement window every three hours; intraday numbers lag 2–6 hours anyway.
  { queue: "ga4.sync", cron: "47 */3 * * *" },
  // W5-H: the tag's days close like the collector's.
  { queue: "tag.close", cron: "27 * * * *" },
  // W5-G: Cloudflare actions left half-recorded, and each zone's rules read once a day (05:40 UTC).
  { queue: "actions.reconcile", cron: "*/10 * * * *" },
  { queue: "actions.sync", cron: "40 5 * * *" },
];
