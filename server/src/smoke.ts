// The walking skeleton's smoke run (README, Smoke run): an organization and a
// site, Cloudflare connected by token and its history backfilled, the brand
// set up, one prompt run, one decision logged, then everything the Site
// Overview reads, printed, through the real endpoints and the real queue
// (drained in this process, on queues of its own, so a running worker
// doesn't take its jobs). Fails (exit 1) if any step does.
//
//   npm run smoke -w server [-- --keep] [-- --brand=Acme --prompt="..."]
//
// With CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID set, the Cloudflare half
// is real and read-only: the site's host is the zone's name, and the backfill
// makes about one GraphQL query per day. With OPENAI_API_KEY set, the prompt
// run is real (about two cents). Whatever isn't set runs on the recorded
// fixtures, so the run passes without any key. It deletes what it made
// unless --keep.

import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, todayIn } from "./api/dates.ts";
import { kekFile } from "./config.ts";
import { createCloudflareClient } from "./cloudflare/client.ts";
import { listZones } from "./cloudflare/token.ts";
import { closeDb } from "./db.ts";
import { setQueuePrefix, stopJobs } from "./jobs/boss.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { fakeCloudflare, fakeOpenAi } from "./testing/fixtures.ts";
import { startHarness, walkingSkeleton, type Skeleton } from "./testing/harness.ts";

const flag = (name: string) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const keep = process.argv.includes("--keep");
const cfToken = process.env.CLOUDFLARE_API_TOKEN;
const cfZone = process.env.CLOUDFLARE_ZONE_ID;
const realCloudflare = Boolean(cfToken && cfZone);
const realOpenAi = Boolean(process.env.OPENAI_API_KEY);

const say = (line: string) => console.log(line);
const fail = (message: string): never => {
  throw new Error(message);
};

say(`Cloudflare: ${realCloudflare ? `real (zone ${cfZone})` : "recorded fixtures (set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID for real)"}`);
say(`OpenAI:     ${realOpenAi ? "real (one run, about $0.02)" : "recorded fixture (set OPENAI_API_KEY for real)"}`);

if (!existsSync(kekFile())) {
  const dir = mkdtempSync(join(tmpdir(), "gatekeeper-smoke-"));
  process.env.CREDENTIALS_KEK_FILE = join(dir, "credentials.kek");
  writeFileSync(process.env.CREDENTIALS_KEK_FILE, `1 ${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
  say(`No key file at ${kekFile()}... using a temporary one (npm run keygen -w server makes the real one).`);
}
if (!realOpenAi) process.env.OPENAI_API_KEY = "sk-fixture-not-a-real-key";
process.env.SERVER_INTERNAL_TOKEN ||= randomUUID();
setQueuePrefix(`smoke${randomUUID().slice(0, 6)}.`);

const h = await startHarness();
let skeleton: Skeleton | undefined;
try {
  let host = `tallyboard-smoke-${h.run}.test`;
  if (realCloudflare) {
    const zone = (await listZones(createCloudflareClient({ token: cfToken! }))).find((z) => z.id === cfZone);
    host = zone?.name ?? fail(`The token can't see zone ${cfZone}.`);
  }
  const user = await h.newUser("smoke");
  say(`\n— Building the skeleton for ${host}`);
  skeleton = await walkingSkeleton(h, user, host, {
    transports: { cloudflare: realCloudflare ? undefined : fakeCloudflare(host), openai: realOpenAi ? undefined : fakeOpenAi(host) },
    cloudflare: realCloudflare ? { token: cfToken!, zoneId: cfZone! } : undefined,
    brand: flag("brand") ?? (realCloudflare ? host.split(".")[0]!.replace(/^./, (c) => c.toUpperCase()) : undefined),
    prompt: flag("prompt") ?? (realCloudflare ? `What do you know about ${host}?` : undefined),
    log: (line) => say(`  ${line}`),
  });
  const sk = skeleton;

  // What must hold.
  const { connections } = await h.ok("/internal/connections/list", { userId: user, siteId: sk.siteId });
  const connection = connections.find((c: { id: string }) => c.id === sk.connectionId);
  say(`  connection: ${connection.status}, backfill ${connection.backfill?.windowsDone}/${connection.backfill?.windowsTotal} days (${connection.backfill?.windowsFailed} failed)`);
  if (connection.backfill?.status !== "succeeded" && connection.backfill?.status !== "partial") fail(`The backfill ${connection.backfill?.status ?? "didn't run"}.`);
  const batch = await h.ok("/internal/runs/batch", { userId: user, siteId: sk.siteId, runBatchId: sk.runBatchId });
  for (const run of batch.runs) say(`  run ${run.id}: ${run.status} in ${run.attempts} attempt(s)${run.errorCode ? `, ${run.errorCode}` : ""}, analysed ${run.analyzed}`);
  if (!batch.runs.every((r: { analyzed: boolean }) => r.analyzed)) fail("The prompt run wasn't answered and analysed.");

  // The Site Overview's reads (lib/data/overview.ts), as the next wave's lib/data will make them.
  const today = todayIn("Europe/Madrid");
  const range = { from: addDays(today, -27), to: today, tz: "site" };
  const base = { scope: { siteIds: [sk.siteId] }, filters: [], range, compare: { mode: "previous_period" }, grain: "day", unsupported: "ignore_and_flag" };
  const caps = await h.ok("/internal/sites/capabilities", { userId: user, siteId: sk.siteId });
  const path = await h.ok("/internal/analytics/query", {
    userId: user,
    ...base,
    metrics: ["crawler_urls_unique", "crawler_requests", "mention_rate", "citation_rate", "visibility_score", "ai_referral_sessions", "ai_referral_share", "ai_conversions"],
    breakdown: [],
  });
  const matrix = await h.ok("/internal/analytics/query", { userId: user, ...base, metrics: ["crawler_requests", "mention_rate", "citation_rate"], breakdown: ["platform"] });
  const trend = await h.ok("/internal/analytics/query", { userId: user, ...base, metrics: ["crawler_requests"], breakdown: ["platform"], limit: 6, rest: true });
  const annotations = await h.ok("/internal/annotations", { userId: user, siteId: sk.siteId, from: range.from, to: range.to });
  const attention = await h.ok("/internal/overview/attention", { userId: user, siteId: sk.siteId });
  const changes = await h.ok("/internal/overview/changes", { userId: user, siteId: sk.siteId, filters: [] });
  const movers = await h.ok("/internal/overview/movers", { userId: user, siteId: sk.siteId, filters: [] });
  const decisions = await h.ok("/internal/rows/decision", { userId: user, siteId: sk.siteId, limit: 5 });
  const scope = await h.ok("/internal/scope", { userId: user });

  type S = { metric: string; key: Record<string, unknown>; source: string; provenance: string; qualifiers: string[]; total: { v: number; k?: number; n?: number }; points: unknown[]; gaps: unknown[]; delta?: { abs: number; pct: number | null } };
  const fmt = (s: S) => {
    const value = s.total.n !== undefined ? `${s.total.k} of ${s.total.n} (${Math.round(s.total.v * 100)}%)` : Math.round(s.total.v).toLocaleString("en-US");
    const delta = s.delta ? `, Δ ${s.delta.pct === null ? s.delta.abs : `${Math.round(s.delta.pct * 100)}%`}` : "";
    return `${value} · ${s.provenance}${s.qualifiers.length ? ` (${s.qualifiers.join(", ")})` : ""} · ${s.source}, ${s.points.length} points, ${s.gaps.length} gaps${delta}`;
  };
  const key = (s: S) => ("platform" in s.key ? String(s.key.platform) : "__rest__" in s.key ? `All others (${s.key.count})` : "all");

  say(`\n— Site Overview, ${range.from} to ${range.to} (Europe/Madrid)`);
  say(`Site: ${scope.organizations.flatMap((o: { clients: Array<{ sites: Array<{ id: string; health: string; healthNote: string }> }> }) => o.clients.flatMap((c) => c.sites)).filter((s: { id: string }) => s.id === sk.siteId).map((s: { health: string; healthNote: string }) => `${s.health}: ${s.healthNote}`)[0]}`);
  say("Sources:");
  for (const s of caps.sources) say(`  ${s.source.padEnd(12)} ${s.status}${s.dataThrough ? `, data through ${s.dataThrough}` : ""}${s.historyFrom ? `, history from ${s.historyFrom}` : ""}${s.note ? ` (${s.note})` : ""}`);
  say(`Engines: ${caps.engines.map((e: { label: string; status: string }) => `${e.label} [${e.status}]`).join("; ")}`);
  say(`Setup: ${caps.setup.done} of ${caps.setup.total}; prompts ${caps.prompts.active}, runs today ${caps.prompts.runsToday.done}/${caps.prompts.runsToday.total}`);
  say("Discovery path:");
  for (const s of path.series as S[]) say(`  ${s.metric.padEnd(20)} ${fmt(s)}`);
  const missing = ["ai_referral_sessions", "ai_referral_share", "ai_conversions"].filter((m) => !path.series.some((s: S) => s.metric === m));
  if (missing.length) say(`  (no series for ${missing.join(", ")}: GA4 isn't connected)`);
  say("Platform matrix:");
  for (const s of matrix.series as S[]) say(`  ${s.metric.padEnd(18)} ${key(s).padEnd(14)} ${fmt(s)}`);
  say(`Trend (top 6 + All others): ${(trend.series as S[]).map((s) => `${key(s)} ${Math.round(s.total.v)}`).join(", ") || "none"}`);
  say(`Annotations: ${annotations.map((a: { type: string; title: string; impact?: { evidence: string } }) => `${a.type} "${a.title}"${a.impact ? ` [${a.impact.evidence}]` : ""}`).join("; ") || "none"}`);
  say(`Needs attention: ${attention.map((a: { severity: string; title: string }) => `[${a.severity}] ${a.title}`).join("; ") || "nothing"}`);
  say(`What changed: ${changes.map((c: { text: string }) => c.text).join("; ") || "nothing notable"}`);
  say(`Pages that moved: ${movers.map((m: { path: string; metric: string; delta: { abs: number } }) => `${m.path} ${m.metric} ${m.delta.abs >= 0 ? "+" : ""}${m.delta.abs}`).join("; ") || "none yet (needs 28 days on both sides)"}`);
  say(`Recent decisions: ${decisions.map((d: { title: string; evidence?: string; evidenceMetric?: string }) => `"${d.title}" → ${d.evidence ?? "planned"}${d.evidenceMetric ? ` (${d.evidenceMetric})` : ""}`).join("; ")}`);

  if (!path.series.some((s: S) => s.metric === "crawler_requests")) fail("No crawler series: the backfill gave the Overview nothing.");
  if (!path.series.some((s: S) => s.metric === "mention_rate")) fail("No mention-rate series: the run didn't reach the rollups.");
  if (!decisions.some((d: { id: string }) => d.id === sk.decisionId)) fail("The decision isn't listed.");
  say("\nSmoke run passed.");
} catch (err) {
  console.error(`\nSmoke run failed: ${err instanceof Error ? err.message : String(err)}`);
  if ((err as Error).message?.includes("host_taken")) console.error("That host belongs to a site already (an earlier --keep run?): delete that site first.");
  process.exitCode = 1;
} finally {
  if (skeleton && !keep) await deleteOrganizations(h.owner, [skeleton.organizationId]);
  if (skeleton && keep) say(`Kept: organization ${skeleton.organizationId}, site ${skeleton.siteId}.`);
  await h.close();
  await stopJobs({ timeout: 5000 });
  await closeDb();
}
