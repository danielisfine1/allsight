// Smoke test against Google with real credentials: the three GA4 reports for
// the last few days of a property connected in this database, through the
// grant's stored refresh token, printed (rows, platforms, the AI Assistant
// channel or not (spike S11), thresholding and sampling flags, the quota
// left). Read-only; nothing is written to the database. Skips unless
// GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET are set and a GA4
// connection exists (connect one in the app first: Setup → Sources → Google
// Analytics 4).
//
//   npm run ga4:smoke -w server -- [--site=<primary host>] [--days=3] [--record=src/ga4/fixtures/recorded]
//
// --record writes each raw answer body into that directory, so a real answer
// can become a fixture (strip anything client-identifying first).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { googleOAuth, ownerDatabase } from "../config.ts";
import { closeDb } from "../db.ts";
import { addDays, todayIn } from "../api/dates.ts";
import { GoogleError, runReport, type GoogleResponse } from "./google.ts";
import { deriveRows, quotaOf, REPORT_KINDS, reportBody, responseFlags } from "./reports.ts";
import { accessToken } from "./tokens.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const client = googleOAuth();
if (!client.clientId || !client.clientSecret) {
  console.log("GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET aren't set: skipping the GA4 smoke test.");
  process.exit(0);
}

// Finding the connection is an operator's read across tenants: the owner role, ids only.
const owner = new pg.Client(ownerDatabase());
await owner.connect();
const site = flag("site");
const { rows } = await owner.query<{ client_id: string; grant_id: string; property_id: string; property_name: string; time_zone: string; host: string }>(
  `select c.client_id, g.grant_id, g.property_id, g.property_name, g.time_zone, h.host
     from core.connections c
     join core.ga4_connections g on g.client_id = c.client_id and g.connection_id = c.connection_id
     join core.site_hosts h on h.client_id = c.client_id and h.site_id = c.site_id and h.is_primary and h.archived_at is null
    where c.source = 'ga4' and c.disconnected_at is null ${site ? "and h.host = $1" : ""}
    order by c.created_at desc limit 1`,
  site ? [site] : [],
);
await owner.end();
const c = rows[0];
if (!c) {
  console.log(`No live GA4 connection${site ? ` for ${site}` : ""} in this database: connect one in the app first. Skipping.`);
  await closeDb();
  process.exit(0);
}

const days = Math.max(1, Math.min(31, Number(flag("days") ?? 3)));
const today = todayIn(c.time_zone);
const range = { from: addDays(today, -days), to: today };
const record = flag("record");
if (record) mkdirSync(record, { recursive: true });

console.log("site      ", c.host);
console.log("property  ", c.property_id, `(${c.property_name}, ${c.time_zone})`);
console.log("range     ", `${range.from} … ${range.to}`);
try {
  const token = await accessToken(c.client_id, c.grant_id);
  for (const kind of REPORT_KINDS) {
    const kept: GoogleResponse[] = [];
    const started = performance.now();
    const body = await runReport(token, c.property_id, reportBody(kind, range), (r) => kept.push(r));
    const derived = deriveRows(kind, body);
    const platforms = new Map<string, number>();
    for (const r of derived) platforms.set(r.platform ?? "(none)", (platforms.get(r.platform ?? "(none)") ?? 0) + (r.sessions ?? r.keyEvents ?? 0));
    console.log(`\n${kind}`, `${Math.round(performance.now() - started)} ms, HTTP ${kept[0]?.status}`);
    console.log("  rows      ", body.rows?.length ?? 0, "of", body.rowCount ?? 0, `→ ${derived.length} kept`);
    console.log("  flags     ", responseFlags(body), body.metadata?.emptyReason ? `emptyReason ${body.metadata.emptyReason}` : "");
    console.log("  quota     ", quotaOf(body));
    if (kind !== "totals") {
      console.log("  platforms ", Object.fromEntries(platforms));
      console.log("  methods   ", { ai_channel: derived.filter((r) => r.method === "ai_channel").length, referrer: derived.filter((r) => r.method === "referrer").length });
      console.log("  AI Assistant channel returned:", derived.some((r) => r.method === "ai_channel") ? "yes" : "not in these days");
    }
    if (record && kept[0]) {
      const file = join(record, `report-${kind.replace(/_/g, "-")}.json`);
      writeFileSync(file, kept[0].bodyText);
      console.log("  recorded  ", file);
    }
  }
} catch (err) {
  if (!(err instanceof GoogleError)) throw err;
  console.log(`\nGoogle refused: ${err.kind} (${err.status ?? "no status"}): ${err.message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
