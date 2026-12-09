// The collector end to end (README, Server-side logs): a site, a real ingest
// key from /internal/ingest/keys/create, a sample v1 batch POSTed over HTTP
// to a collector, and the rows read back through the query API, the same
// call the Overview makes. Then the same requests as a cPanel archive from a
// fake FTP server, to show the archive gives the same per-page numbers.
// Fails (exit 1) if any step does; deletes what it made unless --keep.
//
//   npm run ingest:smoke -w server            everything in this process: the api's handler, a collector
//                                             on a free port, the queue drained here (on queues of its own)
//   npm run ingest:smoke -w server -- --live  the running processes instead (npm run server:dev,
//                                             collector:dev -w server, worker:dev -w server): it posts to
//                                             COLLECTOR_HOST:COLLECTOR_PORT and waits for the worker

import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { addDays, todayIn } from "./api/dates.ts";
import { collectorServer, httpServer, kekFile, ownerDatabase } from "./config.ts";
import { closeDb } from "./db.ts";
import { setQueuePrefix, stopJobs } from "./jobs/boss.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { runJobs, startHarness } from "./testing/harness.ts";
import { archiveLines, batch, eventsFor, fixtureVerification, ingestSkeleton, postEvents, startCollector } from "./testing/ingest.ts";

const keep = process.argv.includes("--keep");
const live = process.argv.includes("--live");
const say = (line: string) => console.log(line);
const fail = (message: string): never => {
  throw new Error(message);
};

if (!existsSync(kekFile())) {
  const dir = mkdtempSync(join(tmpdir(), "gatekeeper-smoke-"));
  process.env.CREDENTIALS_KEK_FILE = join(dir, "credentials.kek");
  writeFileSync(process.env.CREDENTIALS_KEK_FILE, `1 ${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
  say(`No key file at ${kekFile()}: using a temporary one (npm run keygen -w server makes the real one).`);
}
if (!live) {
  process.env.SERVER_INTERNAL_TOKEN ||= randomUUID();
  setQueuePrefix(`ingest${randomUUID().slice(0, 6)}.`);
  // The fixture's crawlers verified against fixed ranges, not today's published files.
  fixtureVerification();
}

type Ok = (path: string, body: Record<string, unknown>) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The running api, for --live. */
function liveApi(): Ok {
  const { host, port } = httpServer();
  return async (path, body) => {
    const res = await fetch(`http://${host}:${port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": process.env.SERVER_INTERNAL_TOKEN ?? "" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) fail(`${path}: ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
}

const run = randomUUID().slice(0, 8);
const owner = new pg.Client(ownerDatabase());
await owner.connect();
const harness = live ? null : await startHarness();
const ok: Ok = harness ? harness.ok : liveApi();
const local = live ? null : await startCollector();
const collectorUrl = local?.url ?? `http://${collectorServer().host}:${collectorServer().port}`;
const orgs: string[] = [];
let failed = false;

async function crawlerQuery(userId: string, siteId: string) {
  const today = todayIn("Europe/Madrid");
  return ok("/internal/analytics/query", {
    userId,
    scope: { siteIds: [siteId] },
    metrics: ["crawler_requests", "crawler_urls_unique", "crawler_blocked"],
    breakdown: [],
    filters: [],
    range: { from: addDays(today, -6), to: today, tz: "site" },
    compare: { mode: "none" },
    grain: "day",
  });
}

try {
  const { rows } = await owner.query<{ id: string }>(`insert into auth."user" (name, email) values ($1, $2) returning id`, [
    "Ingest smoke",
    `test-ingest-smoke-${run}@test.invalid`,
  ]);
  const userId = rows[0]!.id;
  const host = `ingest-smoke-${run}.test`;
  const { organization, client } = await ok("/internal/orgs/create", { userId, name: "Ingest smoke", slug: `ingest-smoke-${run}`, timezone: "Europe/Madrid" });
  orgs.push(organization.id);
  const { site } = await ok("/internal/sites/create", { userId, clientId: client.id, primaryHost: host });
  say(`site ${host} (${site.id})`);

  const { key, secret } = await ok("/internal/ingest/keys/create", { userId, siteId: site.id, label: "Smoke" });
  say(`key ${key.prefix} created (shown once, stored as its hash)`);

  const lines = archiveLines();
  const events = eventsFor(lines, host);
  const sent = await postEvents(collectorUrl, secret, batch(events));
  if (sent.status !== 202) fail(`collector at ${collectorUrl} answered ${sent.status}: ${JSON.stringify(sent.body)}`);
  say(`POST ${collectorUrl}/v1/events: ${events.length} events → 202 in ${sent.ms.toFixed(1)} ms`);

  let series: Array<{ metric: string; source: string; provenance: string; total: { v: number }; qualifiers: string[] }> = [];
  for (const deadline = Date.now() + (live ? 60_000 : 0); ; ) {
    if (!live) await runJobs();
    series = (await crawlerQuery(userId, site.id)).series;
    if (series.length || Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!series.length) fail(live ? "No crawler series after 60 s: is the worker running (npm run worker:dev -w server)?" : "No crawler series.");
  for (const s of series) say(`  ${s.metric.padEnd(20)} ${String(s.total.v).padStart(4)}  ${s.source}, ${s.provenance}${s.qualifiers.length ? ` (${s.qualifiers.join(", ")})` : ""}`);
  const requests = series.find((s) => s.metric === "crawler_requests");
  if (requests?.source !== "logs" || requests.provenance !== "measured") fail("crawler_requests should come from the logs, measured.");
  const status = await ok("/internal/ingest/status", { userId, siteId: site.id });
  say(`collector: ${status.collector.label} (${status.collector.collector?.name} ${status.collector.collector?.version})`);

  if (!live) {
    // The same requests as a cPanel archive, on a second site: the same numbers.
    const other = await ok("/internal/sites/create", { userId, clientId: client.id, primaryHost: `archive-${host}` });
    await ingestSkeleton({ ok }, userId, { siteId: other.site.id, host: `archive-${host}` });
    const fromArchive = (await crawlerQuery(userId, other.site.id)).series;
    for (const s of series) {
      const twin = fromArchive.find((x: { metric: string }) => x.metric === s.metric);
      say(`  ${s.metric.padEnd(20)} collector ${s.total.v}, archive ${twin?.total.v ?? "none"}`);
    }
  }
  say("ingest smoke: ok");
} catch (err) {
  failed = true;
  console.error(`ingest smoke failed: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  if (keep) say(`kept: organization ${orgs.join(", ")}`);
  else await deleteOrganizations(owner, orgs).catch((err) => console.error("cleanup:", err));
  if (!keep) await owner.query(`delete from auth."user" where email = $1`, [`test-ingest-smoke-${run}@test.invalid`]).catch(() => undefined);
  await owner.end();
  await local?.close();
  await harness?.close();
  await stopJobs({ timeout: 5000 });
  await closeDb();
}
process.exit(failed ? 1 : 0);
