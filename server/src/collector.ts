// The collector: AllSight's public ingest endpoint, a third process next to
// the api (index.ts) and the worker (worker.ts), on COLLECTOR_HOST:
// COLLECTOR_PORT (127.0.0.1:4550 by default). The reverse proxy routes
// https://<AllSight host>/v1/events to it (README, Deploying). It serves
//
//   POST /v1/events   ingest events v1 from client sites, by site key → 202
//   POST /v1/tag      tag events v1 from AllSight's tracking tag, by public tag id → 202
//   GET  /v1/tag.js   the tracking tag's script (W5-H, tag/)
//   GET  /health      is the database reachable?
//
// and nothing else: no /internal route, so an ingest flood can't reach the
// api, and the api's token never reaches this process's surface. It only
// validates and queues; the worker does the rest (ingest/events.ts).
// collector/app.ts has the rules: limits, keys, the contract, privacy.

import { createServer } from "node:http";
import { collectorHandler } from "./collector/app.ts";
import { collectorServer } from "./config.ts";
import { closeDb } from "./db.ts";
import { jobs, stopJobs } from "./jobs/boss.ts";
import { log } from "./log.ts";

const { host, port } = collectorServer();

// Its pg-boss first, with the collector's pool, before any request enqueues.
await jobs("collector");

const handler = collectorHandler();
const server = createServer(handler);
// Collectors time out after 1 s; nothing legitimate needs a slow connection.
server.requestTimeout = 10_000;
server.headersTimeout = 5_000;
server.keepAliveTimeout = 5_000;

server.listen(port, host, () => log.info(`collector listening on http://${host}:${port}`));

async function shutdown(signal: string) {
  log.info(`${signal}: stopping the collector`);
  server.close();
  // The tag's counts of the last minute, before the queue stops.
  await handler.close();
  await stopJobs({ graceful: true, timeout: 5_000 });
  await closeDb();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
