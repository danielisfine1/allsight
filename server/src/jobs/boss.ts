// The job queue: pg-boss in Postgres (03 §5.1). Its schema comes from a
// migration (migrations/*_jobs.sql), so it starts with migrate: false, and
// with nothing that needs DDL at runtime (partitioned queues, persisted
// queue stats, REINDEX): the server's role can only read and write rows.
//
// Each process starts its own instance on first use. The api only sends
// (supervise and schedule off); the worker also works, supervises (expiry,
// retention) and runs the cron schedules. A job is enqueued in the same
// transaction as the state that causes it (enqueue(tx, …)): a transactional
// outbox, no dual write (03 §5.2).

import { PgBoss, type Job, type SendOptions } from "pg-boss";
import { serverDatabase } from "../config.ts";
import { log } from "../log.ts";
import type { Tx } from "../tenant.ts";
import type { IngestEventsJob } from "../ingest/events.ts";
import type { SiteFetchJob } from "../sitefetch/run.ts";
import type { RollupSource } from "../rollups/dirty.ts";
import type { TagCountsJob, TagEventsJob } from "../tag/collector.ts";

export type JobData = {
  /** Plans a connection's 31-day backfill: one cf.pull per UTC day. */
  "cf.backfill": { clientId: string; connectionId: string };
  /** Pulls one window (a UTC day) of AI-crawler rows: raw → facts → dirty windows. */
  "cf.pull": { clientId: string; connectionId: string; syncRunId: string | null; from: string; to: string };
  /** Hourly: re-pulls yesterday and today for every live connection (no Logpush yet). */
  "cf.sync": Record<string, never>;
  /** Recomputes a site's dirty windows for one source. */
  "rollup.window": { clientId: string; siteId: string; source: RollupSource };
  /** One batch the collector accepted: raw events → facts → dirty windows. */
  "ingest.events": IngestEventsJob;
  /** Hourly: each live-key site's yesterday (its time) dirty until final, so a day closes even when nothing arrives. */
  "ingest.close": Record<string, never>;
  /** Fetches a site's cPanel archives (this month and last) and derives their AI lines. */
  "archive.pull": { clientId: string; connectionId: string };
  /** Daily: an archive.pull for every live archive connection. */
  "archive.sync": Record<string, never>;
  /** One provider call for a run (attempt counting is the run's, not pg-boss's). */
  "runs.execute": { clientId: string; runId: string; scheduledFor: string };
  /** Stored envelope → response, citations, mentions. */
  "answers.analyze": { clientId: string; runId: string; scheduledFor: string };
  /** Hourly: today's slot (site time) for every site with active prompts: run batches and their runs, spread across the day. */
  "answers.schedule": Record<string, never>;
  /** Daily: the next months' partitions. */
  "maint.partitions": Record<string, never>;
  /** Emails an invitation's link (the token is rebuilt from the id, never put here). */
  "mail.invite": { organizationId: string; invitationId: string };
  /** Every 10 minutes: each live site's attention rules → core.alerts (opened, still open, resolved). */
  "alerts.evaluate": Record<string, never>;
  /** An alert opened or resolved: hands it to the registered notifiers (the mailer, when there is one). */
  "alerts.notify": { clientId: string; alertId: string; event: "opened" | "resolved" };
  /** AllSight's own fetch of one site (robots.txt, llms.txt, sitemaps, watched pages), then its readiness results (D21). */
  "sitefetch.site": SiteFetchJob;
  /** Daily: a sitefetch.site for every live site. */
  "sitefetch.sync": Record<string, never>;
  /** W5-D: plans a GA4 connection's history as month windows, and its recent window. */
  "ga4.backfill": { clientId: string; connectionId: string };
  /** W5-D: one window of GA4 dates [from, to]: the three reports → raw → facts → dirty days. */
  "ga4.pull": { clientId: string; connectionId: string; syncRunId: string | null; from: string; to: string };
  /** W5-D, every three hours: the last 15 days again for every live GA4 connection (restatement window). */
  "ga4.sync": Record<string, never>;
  // ---- W5-H: the tracking tag ----
  /** One tag request's queued events (tests, AI-referred visits): raw → sessions → dirty windows. */
  "tag.events": TagEventsJob;
  /** A site's tag counts for the last minute (every hit, as counts), its last hit and other hostnames. */
  "tag.counts": TagCountsJob;
  /** Hourly: each tagged site's yesterday (its time) dirty until final, so a day closes even when nothing arrives. */
  "tag.close": Record<string, never>;
  // W5-G: Cloudflare actions (allow / block AI crawlers).
  /** An applied action's read-back and evidence; looks again every 6 hours for 72 hours. */
  "actions.verify": { clientId: string; actionId: string };
  /** Every 10 minutes: actions stuck in applying, completed (repaired) or failed. */
  "actions.reconcile": Record<string, never>;
  /** Daily: every live Cloudflare connection's WAF rules read again (the access display, readiness). */
  "actions.sync": Record<string, never>;
};

export type QueueName = keyof JobData;

type QueueOptions = {
  policy?: "standard" | "short";
  retryLimit: number;
  retryDelay: number;
  retryBackoff: boolean;
  retryDelayMax?: number;
  expireInSeconds: number;
  /** Jobs this process works at once. */
  concurrency: number;
};

/**
 * Retries here are for the unexpected (a bug, the database restarting):
 * pg-boss backs off exponentially. Provider failures the code understands
 * (429, Retry-After, 5xx) are retried by the handlers themselves, which honour
 * the provider's wait (jobs/retry.ts).
 */
export const QUEUES: Record<QueueName, QueueOptions> = {
  "cf.backfill": { retryLimit: 3, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, concurrency: 2 },
  "cf.pull": { retryLimit: 4, retryDelay: 30, retryBackoff: true, retryDelayMax: 1800, expireInSeconds: 900, concurrency: 2 },
  "cf.sync": { retryLimit: 1, retryDelay: 60, retryBackoff: false, expireInSeconds: 300, concurrency: 1 },
  // short: at most one queued job per site and source; it claims whatever is dirty when it runs.
  "rollup.window": { policy: "short", retryLimit: 5, retryDelay: 5, retryBackoff: true, retryDelayMax: 600, expireInSeconds: 600, concurrency: 2 },
  "runs.execute": { retryLimit: 3, retryDelay: 30, retryBackoff: true, retryDelayMax: 1800, expireInSeconds: 600, concurrency: 4 },
  "answers.analyze": { retryLimit: 3, retryDelay: 15, retryBackoff: true, expireInSeconds: 300, concurrency: 2 },
  "answers.schedule": { retryLimit: 1, retryDelay: 120, retryBackoff: false, expireInSeconds: 900, concurrency: 1 },
  "maint.partitions": { retryLimit: 3, retryDelay: 300, retryBackoff: true, expireInSeconds: 300, concurrency: 1 },
  "ingest.events": { retryLimit: 5, retryDelay: 10, retryBackoff: true, retryDelayMax: 600, expireInSeconds: 300, concurrency: 4 },
  "ingest.close": { retryLimit: 1, retryDelay: 300, retryBackoff: false, expireInSeconds: 300, concurrency: 1 },
  // A pull downloads whole monthly archives: slow, and FTP servers limit connections.
  "archive.pull": { retryLimit: 3, retryDelay: 300, retryBackoff: true, retryDelayMax: 3600, expireInSeconds: 1800, concurrency: 1 },
  "archive.sync": { retryLimit: 1, retryDelay: 600, retryBackoff: false, expireInSeconds: 300, concurrency: 1 },
  "mail.invite": { retryLimit: 5, retryDelay: 60, retryBackoff: true, retryDelayMax: 3600, expireInSeconds: 120, concurrency: 1 },
  // The next scheduled run is never more than 10 minutes away: no retry pile-up.
  "alerts.evaluate": { retryLimit: 0, retryDelay: 60, retryBackoff: false, expireInSeconds: 540, concurrency: 1 },
  "alerts.notify": { retryLimit: 5, retryDelay: 60, retryBackoff: true, retryDelayMax: 3600, expireInSeconds: 300, concurrency: 2 },
  // short: at most one queued fetch per site. Slow on purpose (requests spaced per host, pages rendered one at a time).
  "sitefetch.site": { policy: "short", retryLimit: 2, retryDelay: 600, retryBackoff: true, retryDelayMax: 3600, expireInSeconds: 1800, concurrency: 2 },
  "sitefetch.sync": { retryLimit: 1, retryDelay: 600, retryBackoff: false, expireInSeconds: 300, concurrency: 1 },
  // W5-D: GA4. Pulls retry Google's waits themselves (ga4/sync.ts); two at a time stays well under GA4's 10 concurrent per property.
  "ga4.backfill": { retryLimit: 3, retryDelay: 60, retryBackoff: true, expireInSeconds: 300, concurrency: 1 },
  "ga4.pull": { retryLimit: 4, retryDelay: 60, retryBackoff: true, retryDelayMax: 3600, expireInSeconds: 900, concurrency: 2 },
  "ga4.sync": { retryLimit: 1, retryDelay: 300, retryBackoff: false, expireInSeconds: 300, concurrency: 1 },
  // W5-H: the tracking tag.
  "tag.events": { retryLimit: 5, retryDelay: 10, retryBackoff: true, retryDelayMax: 600, expireInSeconds: 300, concurrency: 4 },
  "tag.counts": { retryLimit: 3, retryDelay: 10, retryBackoff: true, retryDelayMax: 300, expireInSeconds: 120, concurrency: 2 },
  "tag.close": { retryLimit: 1, retryDelay: 300, retryBackoff: false, expireInSeconds: 300, concurrency: 1 },
  // W5-G: Cloudflare actions.
  "actions.verify": { retryLimit: 3, retryDelay: 300, retryBackoff: true, retryDelayMax: 3600, expireInSeconds: 300, concurrency: 1 },
  // The next run is never more than 10 minutes away: no retry pile-up.
  "actions.reconcile": { retryLimit: 0, retryDelay: 60, retryBackoff: false, expireInSeconds: 540, concurrency: 1 },
  "actions.sync": { retryLimit: 1, retryDelay: 600, retryBackoff: false, expireInSeconds: 900, concurrency: 1 },
};

export const QUEUE_NAMES = Object.keys(QUEUES) as QueueName[];

export type Role = "api" | "worker" | "collector";

let instance: Promise<PgBoss> | undefined;
let prefix = "";

/**
 * Tests and the smoke script run their jobs on queues of their own
 * ("<prefix>cf.pull", …), so a worker running against the same database, or
 * another test file, never picks them up. Call before the first jobs().
 */
export function setQueuePrefix(value: string) {
  if (instance) throw new Error("setQueuePrefix must come before the queue starts.");
  prefix = value;
}

const queue = (name: QueueName) => `${prefix}${name}`;

/** This process's pg-boss, started on first use. The worker passes "worker" before anything else uses it. */
export function jobs(role: Role = "api"): Promise<PgBoss> {
  instance ??= start(role).catch((err) => {
    instance = undefined;
    throw err;
  });
  return instance;
}

async function start(role: Role): Promise<PgBoss> {
  const boss = new PgBoss({
    ...serverDatabase(),
    application_name: `gatekeeper-${role}`,
    // The collector enqueues one job per accepted batch, so it gets the larger pool.
    max: role === "api" ? 3 : role === "worker" ? 6 : 10,
    migrate: false,
    createSchema: false,
    supervise: role === "worker",
    schedule: role === "worker",
    persistQueueStats: false,
    persistWarnings: false,
    reindex: false,
  });
  boss.on("error", (err) => log.error("pg-boss:", err));
  await boss.start();
  // Queues are rows (unpartitioned): creating them needs no DDL. Idempotent.
  for (const name of QUEUE_NAMES) {
    const { policy, retryLimit, retryDelay, retryBackoff, retryDelayMax, expireInSeconds } = QUEUES[name];
    // pg-boss refuses keys set to undefined: only the ones a queue has.
    await boss.createQueue(queue(name), {
      retryLimit,
      retryDelay,
      retryBackoff,
      expireInSeconds,
      ...(policy ? { policy } : {}),
      ...(retryDelayMax ? { retryDelayMax } : {}),
    });
  }
  return boss;
}

export async function stopJobs(options: { graceful?: boolean; timeout?: number } = {}): Promise<void> {
  const current = instance;
  instance = undefined;
  if (!current) return;
  const boss = await current;
  // A test's own queues go with it.
  if (prefix) for (const name of QUEUE_NAMES) await boss.deleteQueue(queue(name));
  await boss.stop({ graceful: options.graceful ?? true, timeout: options.timeout ?? 30_000 });
}

/** pg-boss's database adapter over a tenant transaction, so the job commits or rolls back with it. */
function inTransaction(tx: Tx) {
  return { executeSql: async (text: string, values?: unknown[]) => ({ rows: (await tx.query(text, values)).rows }) };
}

/**
 * Enqueues a job, in tx when given (it then exists only if tx commits).
 * Returns the job id, or null when a short-policy queue already holds one.
 */
export async function enqueue<Q extends QueueName>(tx: Tx | null, name: Q, data: JobData[Q], options: SendOptions = {}): Promise<string | null> {
  const boss = await jobs();
  return boss.send(queue(name), data, tx ? { ...options, db: inTransaction(tx) } : options);
}

export type Handler<Q extends QueueName> = (data: JobData[Q], job: Job<JobData[Q]>) => Promise<void>;
export type Handlers = { [Q in QueueName]: Handler<Q> };

/**
 * Runs queued jobs in this process until no queue has one ready: the worker's
 * handlers, without the worker's polling. For tests and the smoke script.
 * Jobs waiting on a retry delay are left for later.
 */
export async function drain(handlers: Partial<Handlers>, options: { maxJobs?: number } = {}): Promise<number> {
  const boss = await jobs();
  const max = options.maxJobs ?? 10_000;
  let ran = 0;
  for (let busy = true; busy && ran < max; ) {
    busy = false;
    for (const name of QUEUE_NAMES) {
      const handler = handlers[name] as Handler<typeof name> | undefined;
      if (!handler) continue;
      for (const job of await boss.fetch<JobData[typeof name]>(queue(name), { batchSize: 20 })) {
        busy = true;
        ran++;
        try {
          await handler(job.data, job);
          await boss.complete(queue(name), job.id);
        } catch (err) {
          log.error(`${name} ${job.id} failed:`, err);
          await boss.fail(queue(name), job.id, { message: err instanceof Error ? err.message : String(err) });
        }
      }
    }
  }
  return ran;
}
