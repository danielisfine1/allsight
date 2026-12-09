// The worker: background jobs from the pg-boss queues (03 §2, §5.1), in its
// own process, apart from the api. It pulls Cloudflare windows, runs
// prompts, analyses answers, rebuilds rollups by dirty window, and keeps
// partitions ahead; jobs/handlers.ts lists what each queue does and the cron
// schedules. Started with npm run worker:dev -w server (restarts on file
// changes) or worker:start; the Superset Run button starts it with the rest.
//
// Stopping (Ctrl-C, SIGTERM) lets running jobs finish for up to 30 s; a job
// cut off is handed out again after its expiry, and every job is idempotent.

import { closeDb } from "./db.ts";
import { handlers, SCHEDULES } from "./jobs/handlers.ts";
import { jobs, QUEUE_NAMES, QUEUES, stopJobs, type Handler, type JobData } from "./jobs/boss.ts";
import { log } from "./log.ts";
import { ensureUpcomingPartitions } from "./partitions.ts";

const boss = await jobs("worker");
await ensureUpcomingPartitions();

for (const name of QUEUE_NAMES) {
  const handler = handlers[name] as Handler<typeof name>;
  await boss.work<JobData[typeof name]>(name, { localConcurrency: QUEUES[name].concurrency, pollingIntervalSeconds: 2 }, async ([job]) => {
    if (!job) return;
    const started = performance.now();
    try {
      await handler(job.data, job);
    } catch (err) {
      log.error(`${name} ${job.id} failed (pg-boss retries it):`, err);
      throw err;
    }
    log.info(`${name} ${job.id} done in ${Math.round(performance.now() - started)} ms`);
  });
}
for (const { queue, cron } of SCHEDULES) await boss.schedule(queue, cron, {}, { tz: "UTC" });

log.info(`worker running: ${QUEUE_NAMES.join(", ")}`);

async function shutdown(signal: string) {
  log.info(`${signal}: stopping the worker`);
  await stopJobs({ graceful: true, timeout: 30_000 });
  await closeDb();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
