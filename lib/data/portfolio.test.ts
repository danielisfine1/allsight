// The portfolio, the alerts inbox and the cPanel archive form read and write
// through the server (W5-B): each function calls its /internal endpoint with
// the user's id and passes the answer through; a demo organization (an id
// that isn't a uuid) never reaches the server. Against a stand-in server.
//   npm run test:web

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startFakeServer } from "@/lib/testing/fake-server";
import type { AlertInbox, ArchiveConnection, Portfolio } from "./types";

const USER = "0199f0a0-0000-7000-8000-00000000000a";
const ORG = "0199f0a0-0000-7000-8000-0000000000aa";
const SITE = "0199f0a0-0000-7000-8000-000000000001";
const ALERT = "0199f0a0-0000-7000-8000-0000000000a1";

const portfolio: Portfolio = { sites: [], checkedAt: "2026-10-20T14:00:00.000Z" };
const inbox: AlertInbox = { alerts: [], counts: { open: 0, unreadOpen: 0, resolved: 2 }, truncated: false, checkedAt: null };
const connection: ArchiveConnection = {
  id: "0199f0a0-0000-7000-8000-0000000000c1",
  siteId: SITE,
  source: "logs",
  kind: "bd_cpanel_archive",
  status: "healthy",
  statusNote: null,
  ftp: { host: "ftp.example.com", port: 21, tls: "explicit", user: "allsight@example.com", directory: "." },
  createdAt: "2026-10-20T14:00:00.000Z",
  checkedAt: null,
  lastPullAt: null,
};

let fake: Awaited<ReturnType<typeof startFakeServer>>;
let portfolios: typeof import("./portfolio");
let archive: typeof import("./archive");

before(async () => {
  delete process.env.DEMO_DATA;
  fake = await startFakeServer({
    "/internal/portfolio": () => [200, portfolio],
    "/internal/alerts/list": () => [200, inbox],
    "/internal/alerts/read": (body) => [200, { marked: body.all ? 3 : (body.alertIds as string[]).length }],
    "/internal/connections/bd-archive/get": () => [200, { connection }],
    "/internal/connections/bd-archive/create": () => [200, { connection, files: ["example.com-ssl_log-Oct-2026.gz"], otherArchives: [] }],
    "/internal/connections/bd-archive/disconnect": () => [200, { disconnected: true }],
  });
  portfolios = await import("./portfolio");
  archive = await import("./archive");
});

after(() => fake.close());

const last = (path: string) => fake.calls.filter((c) => c.path === path).at(-1)!;

test("the portfolio and the inbox are the server's, asked for with the user's id", async () => {
  assert.deepEqual(await portfolios.getPortfolio(USER, ORG), portfolio);
  assert.deepEqual(last("/internal/portfolio").body, { userId: USER, organizationId: ORG });
  assert.deepEqual(await portfolios.getAlerts(USER, { organizationId: ORG, state: "resolved", siteId: SITE, unreadOnly: true }), inbox);
  assert.deepEqual(last("/internal/alerts/list").body, { userId: USER, organizationId: ORG, state: "resolved", siteId: SITE, unreadOnly: true });
  await portfolios.getAlerts(USER, { organizationId: ORG, state: "open" });
  assert.deepEqual(last("/internal/alerts/list").body, { userId: USER, organizationId: ORG, state: "open" });
});

test("marking read sends the ids, or all", async () => {
  assert.equal(await portfolios.markAlertsRead(USER, { organizationId: ORG, alertIds: [ALERT] }), 1);
  assert.deepEqual(last("/internal/alerts/read").body, { userId: USER, organizationId: ORG, alertIds: [ALERT] });
  assert.equal(await portfolios.markAlertsRead(USER, { organizationId: ORG, all: true }), 3);
  assert.deepEqual(last("/internal/alerts/read").body, { userId: USER, organizationId: ORG, all: true });
});

test("a demo organization never reaches the server", async () => {
  const before = fake.calls.length;
  assert.equal(await portfolios.getPortfolio(USER, "o_acme"), null);
  assert.equal(await portfolios.getAlerts(USER, { organizationId: "o_acme", state: "open" }), null);
  assert.equal(await portfolios.markAlertsRead(USER, { organizationId: "o_acme", all: true }), 0);
  assert.equal(fake.calls.length, before);
});

test("the archive form: settings without the password, connect with it, disconnect", async () => {
  assert.deepEqual(await archive.getArchiveConnection(USER, SITE), connection);
  const input = { host: "ftp.example.com", port: 21, tls: "explicit" as const, user: "allsight@example.com", password: "secret" };
  const result = await archive.connectArchive(USER, SITE, input);
  assert.deepEqual(result.files, ["example.com-ssl_log-Oct-2026.gz"]);
  assert.deepEqual(last("/internal/connections/bd-archive/create").body, { userId: USER, siteId: SITE, ...input });
  await archive.disconnectArchive(USER, SITE, connection.id);
  assert.deepEqual(last("/internal/connections/bd-archive/disconnect").body, { userId: USER, siteId: SITE, connectionId: connection.id });
});
