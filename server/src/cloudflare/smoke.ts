// Smoke test against the real Cloudflare API: inspects the token, then pulls
// AI-crawler requests for the zone. Skips unless CLOUDFLARE_API_TOKEN and
// CLOUDFLARE_ZONE_ID are set. Read-only; about one GraphQL query per day pulled.
//
//   cd server && node --env-file-if-exists=../.env src/cloudflare/smoke.ts [--days=2] [--hour] [--record=dir]
//
// --days: how far back (default 2; 31 is the whole backfill). --hour pulls at
// hour grain. --record writes every raw response to the directory, so real
// answers can become fixtures.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crawlerDailyRows, pullAiCrawlerRequests } from "./ai-crawlers.ts";
import { createCloudflareClient, type RawResponse } from "./client.ts";
import { inspectToken } from "./token.ts";

const token = process.env.CLOUDFLARE_API_TOKEN;
const zoneId = process.env.CLOUDFLARE_ZONE_ID;
if (!token || !zoneId) {
  console.log("CLOUDFLARE_API_TOKEN or CLOUDFLARE_ZONE_ID is not set: skipping the Cloudflare smoke test.");
  process.exit(0);
}

const flag = (name: string) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))?.split("=")[1];
const days = Number(flag("days") ?? 2);
const record = flag("record");
const responses: RawResponse[] = [];

const client = createCloudflareClient({ token, onResponse: (r) => responses.push(r) });

const inspection = await inspectToken(client, token, { zoneId });
console.log("token      ", inspection.token);
console.log("permissions", inspection.permissions);
console.log("zones      ", inspection.zones.map((z) => `${z.name} (${z.id}, ${z.plan})`));
console.log("limits     ", inspection.zone?.limits ?? inspection.zone?.error);

if (inspection.zone?.limits) {
  const now = new Date();
  const pull = await pullAiCrawlerRequests(client, {
    zoneId,
    now,
    from: new Date(now.getTime() - days * 86_400_000),
    grain: process.argv.includes("--hour") ? "hour" : "day",
    limits: inspection.zone.limits,
  });
  console.log("pulled     ", `${pull.from} → ${pull.to}: ${pull.queries} queries, ${pull.rows.length} rows, confidence ${pull.confidence}`);
  for (const w of pull.windows) console.log(`  ${w.from} ${w.pages} page(s), ${w.groups} groups${w.complete ? "" : ", INCOMPLETE"}${w.partialDay ? ", partial day" : ""}`);
  const intervals = [...new Set(pull.rows.map((r) => r.sampleInterval))];
  console.log("sampling   ", `sample intervals seen: ${intervals.join(", ") || "none"}`);
  console.log("unclassified", pull.unclassified.slice(0, 10));
  console.log("top rows (per crawler, per day)");
  for (const r of crawlerDailyRows(pull.rows).sort((a, b) => b.requests - a.requests).slice(0, 15)) {
    console.log(`  ${r.date} ${r.crawlerId.padEnd(28)} ${String(r.status).padEnd(4)} ${String(Math.round(r.requests)).padStart(7)}  ${r.host}${r.path}`);
  }
}

if (record) {
  mkdirSync(record, { recursive: true });
  responses.forEach((r, i) => writeFileSync(join(record, `${String(i + 1).padStart(3, "0")}.json`), JSON.stringify({ ...r, body: JSON.parse(r.bodyText) }, null, 2)));
  console.log("recorded   ", `${responses.length} responses in ${record}`);
}
