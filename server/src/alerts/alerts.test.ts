// The portfolio, the alerts inbox and the job behind it (W5-B), and the
// cPanel archive form's endpoints: alerts.evaluate opens, refreshes,
// resolves and re-opens alerts from the Overview's rules, queueing one
// notification each; the inbox and the portfolio read them, with each user's
// own read marks, answers compiled against the UI's types, and B, a viewer
// and a client's own user kept to what they may see. Connecting the archive
// again with the same account takes the new password; another account
// replaces the connection.
// Run: npm run test -w server (needs Postgres up and migrated).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { addDays } from "../api/dates.ts";
import { attentionOrder, portfolioWindow } from "../api/portfolio.ts";
import type { PortfolioSite } from "../api/contract.ts";
import { connectFtp } from "../archive/ftp.ts";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { currentTransports, setTransports } from "../providers.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { startFakeFtp, type FakeFtp } from "../testing/ftp-server.ts";
import { fixtureEnvironment, runJobs, startHarness, walkingSkeleton, type Harness, type Skeleton } from "../testing/harness.ts";
import { archiveFiles, archiveLines, ingestSkeleton, newSite } from "../testing/ingest.ts";
import { evaluateAlerts } from "./evaluate.ts";
import { onAlert, type AlertNotice } from "./notify.ts";
import { budgetAttention, logsAttention } from "./rules.ts";

fixtureEnvironment();
let h: Harness;
let a = "";
let b = "";
let viewer = "";
let clientUser = "";
let sk: Skeleton;
let bSite: { organizationId: string; siteId: string };
const orgs: string[] = [];
const answers: Answer[] = [];
const notices: AlertNotice[] = [];
let stopListening: () => void;

before(async () => {
  h = await startHarness();
  a = await h.newUser("alerts-a");
  b = await h.newUser("alerts-b");
  viewer = await h.newUser("alerts-viewer");
  clientUser = await h.newUser("alerts-client");
  sk = await walkingSkeleton(h, a, `alerts-${h.run}.test`);
  orgs.push(sk.organizationId);
  await ingestSkeleton(h, a, { siteId: sk.siteId, host: sk.host });
  bSite = await newSite(h, b, `alerts-b-${h.run}.test`);
  orgs.push(bSite.organizationId);
  await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [sk.organizationId, viewer]);
  await h.owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [sk.clientId, clientUser]);
  stopListening = onAlert(async (notice) => {
    notices.push(notice);
  });
});

after(async () => {
  try {
    stopListening?.();
    if (h) await deleteOrganizations(h.owner, orgs);
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

/** The collector's last event `hours` ago: past 6 hours, the logs source is stale. */
const lastEvent = (hours: number) =>
  h.owner.query("update core.ingest_keys set last_used_at = now() - make_interval(hours => $2) where site_id = $1 and revoked_at is null", [sk.siteId, hours]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const silent = (list: any[]): any[] => list.filter((x) => x.rule === "att_collector_silent");

describe("rules", () => {
  test("logs: a refused archive is critical, a failing one serious, a silent collector serious, the rest nothing", () => {
    const base = { source: "logs" as const, label: "Server logs", tz: "UTC" };
    assert.equal(logsAttention({ ...base, status: "reauth_required", note: "The FTP server refused the user name or password." })[0]?.severity, "critical");
    assert.equal(logsAttention({ ...base, status: "provider_error" })[0]?.id, "att_logs_archive");
    const quiet = logsAttention({ ...base, status: "stale", note: "The collector has sent nothing for 9 hours." })[0];
    assert.equal(quiet?.id, "att_collector_silent");
    assert.match(quiet!.evidence, /^The collector has sent nothing for 9 hours\./);
    assert.deepEqual(quiet!.actions, [{ label: "Verify the installation", section: "setup/sources/logs" }]);
    assert.deepEqual(logsAttention({ ...base, status: "healthy" }), []);
    assert.deepEqual(logsAttention({ ...base, status: "awaiting_first_data" }), []);
  });

  test("budget: a warning from 80% until it runs out (then the Overview's own rule)", () => {
    assert.equal(budgetAttention({ capUsd: 50, spentUsd: 39, reservedUsd: 0, exhausted: false }), null);
    const near = budgetAttention({ capUsd: 50, spentUsd: 38, reservedUsd: 3, exhausted: false });
    assert.equal(near?.title, "82% of this month's AI budget is used");
    assert.equal(near?.provenance, "estimated");
    assert.equal(budgetAttention({ capUsd: 50, spentUsd: 50, reservedUsd: 0, exhausted: true }), null);
  });
});

describe("alerts.evaluate", () => {
  test("opens an alert once, refreshes it while it lasts, resolves it, and a recurrence is a new alert", async () => {
    await lastEvent(9);
    const first = await evaluateAlerts(new Date(), [sk.siteId]);
    assert.equal(first.sites, 1);
    assert.equal(first.failed, 0);
    let inbox = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId, state: "all" });
    const opened = silent(inbox.alerts);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].severity, "serious");
    assert.equal(opened[0].resolvedAt, null);
    assert.equal(opened[0].host, sk.host);
    await runJobs();
    const told = notices.filter((n) => n.alert.id === opened[0].id);
    assert.deepEqual(told.map((n) => n.event), ["opened"]);
    assert.equal(told[0]!.site.primaryHost, sk.host);
    assert.equal(told[0]!.organization.id, sk.organizationId);
    assert.ok(told[0]!.recipients.some((r) => r.userId === a && r.role === "owner"));
    assert.ok(told[0]!.recipients.some((r) => r.userId === clientUser && r.role === "client_viewer"));
    assert.ok(!told[0]!.recipients.some((r) => r.userId === b));

    // Again, nothing changed: the same alert, seen later, nothing new to tell.
    const later = new Date(Date.now() + 60_000);
    const again = await evaluateAlerts(later, [sk.siteId]);
    assert.equal(again.opened, 0);
    assert.equal(again.resolved, 0);
    await runJobs();
    assert.equal(notices.filter((n) => n.alert.id === opened[0].id).length, 1);
    inbox = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId, state: "all" });
    assert.equal(silent(inbox.alerts).length, 1);
    assert.equal(silent(inbox.alerts)[0].firstSeenAt, opened[0].firstSeenAt);
    assert.equal(silent(inbox.alerts)[0].lastSeenAt, later.toISOString());

    // The collector sends again: resolved.
    await lastEvent(0);
    const back = await evaluateAlerts(new Date(Date.now() + 120_000), [sk.siteId]);
    assert.ok(back.resolved >= 1);
    await runJobs();
    assert.deepEqual(notices.filter((n) => n.alert.id === opened[0].id).map((n) => n.event), ["opened", "resolved"]);
    inbox = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId, state: "resolved" });
    assert.equal(silent(inbox.alerts).length, 1);
    assert.ok(silent(inbox.alerts)[0].resolvedAt);

    // Silent again: a new alert, with the first one kept as history.
    await lastEvent(8);
    await evaluateAlerts(new Date(Date.now() + 180_000), [sk.siteId]);
    inbox = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId, state: "all" });
    const both = silent(inbox.alerts);
    assert.equal(both.length, 2);
    assert.equal(both[0].resolvedAt, null, "open ones come first");
    assert.notEqual(both[0].id, opened[0].id);
    assert.equal(inbox.counts.open, inbox.alerts.filter((x: { resolvedAt: string | null }) => !x.resolvedAt).length);
    assert.ok(inbox.checkedAt);
    answers.push({ name: "inbox", type: "AlertInbox", value: inbox });
  });

  test("the Overview's Needs attention says the same thing", async () => {
    const items = await h.ok("/internal/overview/attention", { userId: a, siteId: sk.siteId });
    assert.ok(items.some((i: { id: string }) => i.id === "att_collector_silent"));
  });
});

describe("the inbox", () => {
  test("read marks are each user's own; marking all reads every open one", async () => {
    const mine = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId });
    assert.ok(mine.counts.unreadOpen >= 1);
    const id = silent(mine.alerts)[0].id;
    assert.deepEqual(await h.ok("/internal/alerts/read", { userId: a, organizationId: sk.organizationId, alertIds: [id] }), { marked: 1 });
    // Twice changes nothing.
    assert.deepEqual(await h.ok("/internal/alerts/read", { userId: a, organizationId: sk.organizationId, alertIds: [id] }), { marked: 0 });
    const after = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId });
    assert.equal(after.counts.unreadOpen, mine.counts.unreadOpen - 1);
    assert.equal(silent(after.alerts)[0].read, true);
    const unread = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId, unreadOnly: true });
    assert.ok(!unread.alerts.some((x: { id: string }) => x.id === id));

    const theirs = await h.ok("/internal/alerts/list", { userId: viewer, organizationId: sk.organizationId });
    assert.equal(silent(theirs.alerts)[0].read, false);
    await h.ok("/internal/alerts/read", { userId: viewer, organizationId: sk.organizationId, all: true });
    assert.equal((await h.ok("/internal/alerts/list", { userId: viewer, organizationId: sk.organizationId })).counts.unreadOpen, 0);
  });

  test("a client's own user reads their client's alerts", async () => {
    const theirs = await h.ok("/internal/alerts/list", { userId: clientUser, organizationId: sk.organizationId, siteId: sk.siteId });
    assert.ok(silent(theirs.alerts).length >= 1);
    await h.ok("/internal/alerts/read", { userId: clientUser, organizationId: sk.organizationId, all: true });
  });

  test("B reaches none of A's alerts", async () => {
    assert.equal((await h.post("/internal/alerts/list", { userId: b, organizationId: sk.organizationId })).status, 404);
    assert.equal((await h.post("/internal/alerts/read", { userId: b, organizationId: sk.organizationId, all: true })).status, 404);
    const mine = await h.ok("/internal/alerts/list", { userId: a, organizationId: sk.organizationId });
    // A's alert ids through B's own organization: nothing marked.
    const ids = mine.alerts.map((x: { id: string }) => x.id);
    assert.deepEqual(await h.ok("/internal/alerts/read", { userId: b, organizationId: bSite.organizationId, alertIds: ids }), { marked: 0 });
    // And A's site as a filter on B's organization finds nothing.
    const filtered = await h.ok("/internal/alerts/list", { userId: b, organizationId: bSite.organizationId, siteId: sk.siteId, state: "all" });
    assert.deepEqual(filtered.alerts, []);
  });

  test("bad input is refused by name", async () => {
    const r = await h.post("/internal/alerts/list", { userId: a, organizationId: sk.organizationId, state: "muted" });
    assert.equal(r.status, 400);
    assert.match(r.body.error.message, /state/);
    assert.equal((await h.post("/internal/alerts/read", { userId: a, organizationId: sk.organizationId, alertIds: ["x"] })).status, 400);
  });
});

describe("the portfolio", () => {
  test("each site's numbers are the Overview's, its collector and its worst open alert", async () => {
    await evaluateAlerts(new Date(), [sk.siteId]);
    const portfolio = await h.ok("/internal/portfolio", { userId: a, organizationId: sk.organizationId });
    answers.push({ name: "portfolio", type: "Portfolio", value: portfolio });
    assert.equal(portfolio.sites.length, 1);
    const site = portfolio.sites[0];
    assert.equal(site.primaryHost, sk.host);
    assert.equal(site.crawled.source, "logs");
    assert.equal(site.crawled.provenance, "measured");
    // The same window through the analytics query gives the same requests and pages.
    const result = await h.ok("/internal/analytics/query", {
      userId: a,
      scope: { siteIds: [sk.siteId] },
      metrics: ["crawler_requests", "crawler_urls_unique", "mention_rate"],
      breakdown: [],
      range: { from: site.window.from, to: site.window.to, tz: "site" },
    });
    const total = (metric: string) => result.series.find((s: { metric: string }) => s.metric === metric).total.v;
    assert.equal(site.crawled.requests, total("crawler_requests"));
    assert.equal(site.crawled.pages, total("crawler_urls_unique"));
    assert.ok(site.crawled.requests > 0);
    // Runs in the window (the skeleton's run is today, outside 28 complete days): null when there are none, never 0 of 0.
    const runs = result.series.find((s: { metric: string }) => s.metric === "mention_rate")?.total ?? { n: 0 };
    if (runs.n) assert.deepEqual([site.answers.mentioned, site.answers.runs], [runs.k, runs.n]);
    else assert.equal(site.answers, null);
    assert.equal(site.collector.state, "silent");
    assert.equal(site.archive.status !== undefined, true);
    assert.equal(site.alerts.top.severity, "serious");
    assert.ok(site.alerts.open >= 1);
    assert.ok(site.lastDecision.title);
    // W5-D: AI-referred visits from the site's primary traffic source (its logs here), as the query API counts them.
    const referred = await h.ok("/internal/analytics/query", {
      userId: a,
      scope: { siteIds: [sk.siteId] },
      metrics: ["ai_referral_sessions"],
      breakdown: [],
      range: { from: site.window.from, to: site.window.to, tz: "site" },
    });
    assert.equal(site.referred.provenance, "measured");
    assert.equal(site.referred.visits, referred.series[0]?.total.v ?? 0);
    assert.ok(portfolio.checkedAt);
  });

  test("a viewer and a client's own user see it; B gets a 404, and its own portfolio holds only its site", async () => {
    assert.equal((await h.ok("/internal/portfolio", { userId: viewer, organizationId: sk.organizationId })).sites.length, 1);
    assert.equal((await h.ok("/internal/portfolio", { userId: clientUser, organizationId: sk.organizationId })).sites.length, 1);
    assert.equal((await h.post("/internal/portfolio", { userId: b, organizationId: sk.organizationId })).status, 404);
    const theirs = await h.ok("/internal/portfolio", { userId: b, organizationId: bSite.organizationId });
    assert.deepEqual(theirs.sites.map((s: { siteId: string }) => s.siteId), [bSite.siteId]);
    const empty = theirs.sites[0];
    assert.equal(empty.crawled, null, "no source yet is no data, not zero");
    assert.equal(empty.answers, null);
    assert.equal(empty.collector.state, "no_key");
    assert.equal(empty.window.includesToday, true);
  });

  test("windows: 28 complete days, through today while history is under 7 days old (D27)", () => {
    assert.deepEqual(portfolioWindow("2026-10-20", "2026-09-01"), {
      from: "2026-09-22",
      to: "2026-10-19",
      prevFrom: "2026-08-25",
      prevTo: "2026-09-21",
      includesToday: false,
    });
    assert.deepEqual(portfolioWindow("2026-10-20", "2026-10-18"), {
      from: "2026-09-23",
      to: "2026-10-20",
      prevFrom: "2026-08-26",
      prevTo: "2026-09-22",
      includesToday: true,
    });
    assert.equal(portfolioWindow("2026-10-20", null).includesToday, true);
    assert.equal(portfolioWindow("2026-10-20", addDays("2026-10-20", -7)).includesToday, false);
  });

  test("order: the worst open alert first, then the biggest crawler drop", () => {
    const site = (host: string, severity: "critical" | "serious" | "warning" | null, requests: number, previous: number | null) =>
      ({
        primaryHost: host,
        crawled: { pages: 1, requests, previousRequests: previous, source: "logs", provenance: "measured" },
        alerts: { open: severity ? 1 : 0, unread: 0, top: severity ? { severity } : null },
      }) as unknown as PortfolioSite;
    const sorted = [site("calm.test", null, 10, 10), site("drop.test", null, 5, 100), site("warn.test", "warning", 1, 1), site("crit.test", "critical", 1, 1)].sort(attentionOrder);
    assert.deepEqual(sorted.map((s) => s.primaryHost), ["crit.test", "warn.test", "drop.test", "calm.test"]);
  });
});

describe("the cPanel archive form", () => {
  let ftps: FakeFtp[] = [];
  let restore: ReturnType<typeof currentTransports>;

  before(async () => {
    const files = archiveFiles(sk.host, archiveLines());
    ftps = [
      await startFakeFtp({ user: "logs", password: "new-password", files: new Map([["logs", files]]) }),
      await startFakeFtp({ user: `allsight@${sk.host}`, password: "restricted", files: new Map([[".", files]]) }),
    ];
    restore = currentTransports();
    setTransports({ ...restore, ftp: (o) => connectFtp({ ...o, host: "127.0.0.1", port: (o.user === "logs" ? ftps[0] : ftps[1])!.port, tls: "none" }) });
  });

  after(async () => {
    setTransports(restore);
    for (const f of ftps) await f.close();
  });

  test("get answers the connection's settings, never the password", async () => {
    const { connection } = await h.ok("/internal/connections/bd-archive/get", { userId: a, siteId: sk.siteId });
    assert.equal(connection.ftp.user, "logs");
    assert.equal(connection.ftp.directory, "logs");
    assert.ok(!JSON.stringify(connection).includes("password"));
    answers.push({ name: "archive", type: "ArchiveConnection | null", value: connection });
    assert.equal((await h.post("/internal/connections/bd-archive/get", { userId: b, siteId: sk.siteId })).status, 404);
    assert.deepEqual(await h.ok("/internal/connections/bd-archive/get", { userId: b, siteId: bSite.siteId }), { connection: null });
  });

  test("the same account again takes the new password; it stays one connection", async () => {
    const { connection: before } = await h.ok("/internal/connections/bd-archive/get", { userId: a, siteId: sk.siteId });
    const again = await h.ok("/internal/connections/bd-archive/create", { userId: a, siteId: sk.siteId, host: `ftp.${sk.host}`, user: "logs", password: "new-password" });
    answers.push({ name: "connected", type: "ArchiveConnectResult", value: again });
    assert.equal(again.connection.id, before.id);
    assert.ok(again.files.length >= 1);
    const checked = await h.ok("/internal/connections/bd-archive/check", { userId: a, connectionId: before.id });
    assert.equal(checked.connection.status, "healthy");
    await runJobs();
  });

  test("another account replaces the connection; disconnecting stops it; viewers can't", async () => {
    const { connection: old } = await h.ok("/internal/connections/bd-archive/get", { userId: a, siteId: sk.siteId });
    const viewerTry = await h.post("/internal/connections/bd-archive/create", { userId: viewer, siteId: sk.siteId, host: `ftp.${sk.host}`, user: `allsight@${sk.host}`, password: "restricted" });
    assert.equal(viewerTry.status, 403);
    const next = await h.ok("/internal/connections/bd-archive/create", { userId: a, siteId: sk.siteId, host: `ftp.${sk.host}`, user: `allsight@${sk.host}`, password: "restricted" });
    assert.notEqual(next.connection.id, old.id);
    assert.equal(next.connection.ftp.directory, ".");
    const { rows } = await h.owner.query("select disconnected_at from core.connections where connection_id = $1", [old.id]);
    assert.ok(rows[0].disconnected_at, "the old one is disconnected");
    const { rows: secrets } = await h.owner.query("select count(*)::int as n from vault.connection_secrets where connection_id = $1", [old.id]);
    assert.equal(secrets[0].n, 0, "and its password deleted");
    await runJobs();
    assert.equal((await h.post("/internal/connections/bd-archive/disconnect", { userId: viewer, siteId: sk.siteId, connectionId: next.connection.id })).status, 403);
    assert.equal((await h.post("/internal/connections/bd-archive/disconnect", { userId: b, siteId: sk.siteId, connectionId: next.connection.id })).status, 404);
    assert.deepEqual(await h.ok("/internal/connections/bd-archive/disconnect", { userId: a, siteId: sk.siteId, connectionId: next.connection.id }), { disconnected: true });
    assert.deepEqual(await h.ok("/internal/connections/bd-archive/get", { userId: a, siteId: sk.siteId }), { connection: null });
  });
});

test("every answer compiles against lib/data/types.ts", () => {
  assert.ok(answers.length >= 4);
  const { diagnostics, file } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], file);
});
