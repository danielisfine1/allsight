// The GA4 connector on recorded-shape answers (ga4/fixtures/, testing/ga4.ts),
// against the workspace's own Postgres: the AI filter and the deriver, OAuth
// (state once, PKCE, granted scopes, one refresh token per Google account and
// client), the property picker, connect → history import → facts →
// rollups, re-pulls (idempotent, restated values flagged), the hour's quota,
// a 429, invalid_grant (reauth_required, and back), a property the account
// lost, Sync now, and disconnect (history kept, the token deleted and
// revoked only when no other client shares the account). B reaches none of
// it. Run: npm run test -w server

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { drain, stopJobs } from "../jobs/boss.ts";
import { handlers } from "../jobs/handlers.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { fixtureEnvironment, runJobs, startHarness, type Harness } from "../testing/harness.ts";
import { consent, fakeGoogle, FIXTURE_PROPERTY, stateOf, pointAtFakeGoogle, type FakeGoogle } from "../testing/ga4.ts";
import { newSite } from "../testing/ingest.ts";
import { AUTH_URL, GA4_SCOPE, idTokenAccount } from "./google.ts";
import { aiSourcePattern, deriveRows, isoDate, reportBody, reportOf, sourcePlatform } from "./reports.ts";
import { monthWindows, syncAll } from "./sync.ts";

fixtureEnvironment();

let h: Harness;
const a = { user: "", org: "", client: "", site: "", host: "" };
const b = { user: "", org: "", client: "", site: "" };
let viewer = "";
let fake: FakeGoogle;
let restore: () => void = () => {};

before(async () => {
  h = await startHarness();
  a.user = await h.newUser("ga4-a");
  b.user = await h.newUser("ga4-b");
  viewer = await h.newUser("ga4-viewer");
  Object.assign(a, await newSite(h, a.user, `ga4-a-${h.run}.example.com`).then((s) => ({ org: s.organizationId, client: s.clientId, site: s.siteId, host: s.host })));
  Object.assign(b, await newSite(h, b.user, `ga4-b-${h.run}.example.com`).then((s) => ({ org: s.organizationId, client: s.clientId, site: s.siteId })));
  await h.owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [a.client, viewer]);
  fake = fakeGoogle();
  restore = pointAtFakeGoogle(fake);
});

after(async () => {
  try {
    restore();
    await deleteOrganizations(h.owner, [a.org, b.org].filter(Boolean));
  } finally {
    await h.close();
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

const sum = (rows: Array<Record<string, unknown>>, key: string) => rows.reduce((s, r) => s + Number(r[key] ?? 0), 0);

describe("the reports and the deriver", () => {
  test("the AI source filter matches listed hosts, their subdomains and utm values, nothing else", () => {
    const re = new RegExp(`^(?:${aiSourcePattern()})$`, "i");
    for (const s of ["chatgpt.com", "www.perplexity.ai", "gemini.google.com", "copilot.microsoft.com", "claude.ai", "chatgpt", "Perplexity", "chat.deepseek.com"]) assert.ok(re.test(s), s);
    for (const s of ["google", "bing", "(direct)", "facebook.com", "notchatgpt.com", "chatgpt.com.evil.example"]) assert.ok(!re.test(s), s);
  });

  test("a session source names its platform", () => {
    assert.equal(sourcePlatform("chatgpt.com"), "openai");
    assert.equal(sourcePlatform("www.chatgpt.com"), "openai");
    assert.equal(sourcePlatform("perplexity"), "perplexity");
    assert.equal(sourcePlatform("copilot.microsoft.com"), "microsoft");
    assert.equal(sourcePlatform("kimi.com"), null);
    assert.equal(sourcePlatform("(direct)"), null);
    assert.equal(isoDate("20261019"), "2026-10-19");
    assert.equal(isoDate("(other)"), null);
  });

  test("each request body is recognised again from what was stored", () => {
    for (const kind of ["ai_landings", "totals", "ai_key_events"] as const) assert.equal(reportOf(JSON.stringify(reportBody(kind, { from: "2026-10-01", to: "2026-10-14" }))), kind);
    const body = reportBody("ai_landings", { from: "2026-10-01", to: "2026-10-14" }) as { returnPropertyQuota: boolean; dimensionFilter: unknown };
    assert.equal(body.returnPropertyQuota, true);
    assert.match(JSON.stringify(body.dimensionFilter), /AI Assistant/);
  });

  test("rows: the AI Assistant channel or a listed source, each once; other rows dropped; response flags kept", () => {
    const rows = deriveRows("ai_landings", {
      dimensionHeaders: ["date", "landingPage", "sessionSource", "sessionMedium", "sessionDefaultChannelGroup"].map((name) => ({ name })),
      metricHeaders: ["sessions", "engagedSessions", "keyEvents"].map((name) => ({ name })),
      rows: [
        { dimensionValues: ["20261001", "/", "chatgpt.com", "referral", "AI Assistant"].map((value) => ({ value })), metricValues: ["5", "4", "1"].map((value) => ({ value })) },
        { dimensionValues: ["20261001", "/a", "chatgpt.com", "(not set)", "Referral"].map((value) => ({ value })), metricValues: ["2", "1", "0"].map((value) => ({ value })) },
        { dimensionValues: ["20261001", "/b", "kimi.com", "referral", "AI Assistant"].map((value) => ({ value })), metricValues: ["1", "1", "0"].map((value) => ({ value })) },
        { dimensionValues: ["20261001", "/c", "google", "organic", "Organic Search"].map((value) => ({ value })), metricValues: ["9", "9", "0"].map((value) => ({ value })) },
      ],
      metadata: { subjectToThresholding: true },
    });
    assert.deepEqual(rows.map((r) => [r.landingPage, r.platform, r.method]), [["/", "openai", "ai_channel"], ["/a", "openai", "referrer"], ["/b", null, "ai_channel"]]);
    assert.ok(rows.every((r) => r.thresholded && !r.sampled && r.day === "2026-10-01"));
    assert.notDeepEqual(rows[0]!.rowKey, rows[1]!.rowKey);
  });

  test("the ID token's account, only for this client and issuer", () => {
    const token = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
    assert.deepEqual(idTokenAccount(token({ iss: "https://accounts.google.com", aud: "me", sub: "123", email: "a@b.c" }), "me"), { sub: "123", email: "a@b.c" });
    assert.equal(idTokenAccount(token({ iss: "https://accounts.google.com", aud: "someone-else", sub: "123" }), "me"), null);
    assert.equal(idTokenAccount(token({ iss: "https://evil.example", aud: "me", sub: "123" }), "me"), null);
  });

  test("month windows, newest first, clipped", () => {
    assert.deepEqual(monthWindows("2026-08-20", "2026-10-05"), [
      { from: "2026-10-01", to: "2026-10-05" },
      { from: "2026-09-01", to: "2026-09-30" },
      { from: "2026-08-20", to: "2026-08-31" },
    ]);
    assert.deepEqual(monthWindows("2026-10-06", "2026-10-05"), []);
  });
});

describe("OAuth", () => {
  test("start: owners and admins only; the consent URL asks for read-only GA4 with PKCE and offline access", async () => {
    const { url } = await h.ok("/internal/ga4/oauth/start", { userId: a.user, siteId: a.site });
    const u = new URL(url);
    assert.equal(`${u.origin}${u.pathname}`, AUTH_URL);
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.equal(u.searchParams.get("access_type"), "offline");
    assert.equal(u.searchParams.get("prompt"), "select_account");
    assert.ok(u.searchParams.get("scope")!.split(" ").includes(GA4_SCOPE));
    assert.ok(!u.searchParams.get("scope")!.includes("analytics.edit"));
    assert.match(u.searchParams.get("redirect_uri")!, /\/api\/oauth\/google\/callback$/);
    assert.ok(stateOf(url).startsWith(`${a.site}.`));
    assert.equal((await h.post("/internal/ga4/oauth/start", { userId: viewer, siteId: a.site })).status, 403);
    assert.equal((await h.post("/internal/ga4/oauth/start", { userId: b.user, siteId: a.site })).status, 404);
  });

  test("the state is single use, and only for the user who started it", async () => {
    const { url } = await h.ok("/internal/ga4/oauth/start", { userId: a.user, siteId: a.site });
    assert.equal((await h.post("/internal/ga4/oauth/callback", { userId: b.user, state: stateOf(url), code: "fixture-code" })).status, 404);
    const done = await h.ok("/internal/ga4/oauth/callback", { userId: a.user, state: stateOf(url), code: "fixture-code" });
    assert.ok(done.grantId);
    const again = await h.post("/internal/ga4/oauth/callback", { userId: a.user, state: stateOf(url), code: "fixture-code" });
    assert.equal(again.status, 400);
    assert.equal(again.body.error.code, "invalid_state");
    // The verifier went to Google with the code; the refresh token is in the vault only.
    const exchange = fake.calls.filter((c) => c.url.endsWith("/token")).at(-1)!;
    assert.match(exchange.body!, /code_verifier=/);
    const { rows } = await h.owner.query("select scopes, status from core.google_grants where grant_id = $1", [done.grantId]);
    assert.equal(rows[0].status, "healthy");
    const { rows: secret } = await h.owner.query("select octet_length(ciphertext) as n from vault.google_grant_secrets where grant_id = $1", [done.grantId]);
    assert.ok(secret[0].n > 29);
    const dump = JSON.stringify((await h.owner.query("select * from core.google_grants where grant_id = $1", [done.grantId])).rows);
    assert.ok(!dump.includes("fixture-refresh"));
  });

  test("Google cancelled, analytics unticked, or no refresh token: said, or one more consent asked", async () => {
    const start = async () => stateOf((await h.ok("/internal/ga4/oauth/start", { userId: a.user, siteId: a.site })).url);
    const denied = await h.ok("/internal/ga4/oauth/callback", { userId: a.user, state: await start(), error: "access_denied" });
    assert.match(denied.error, /cancelled/);
    fake.options.scopes = ["openid", "email"];
    const unticked = await h.ok("/internal/ga4/oauth/callback", { userId: a.user, state: await start(), code: "fixture-code" });
    assert.match(unticked.error, /tick/);
    fake.options.scopes = ["openid", "email", GA4_SCOPE];
    // A Google account this client has no grant for, and no refresh token: ask again with the consent screen.
    const sub = fake.options.sub;
    fake.options.sub = `2${sub.slice(1)}`;
    fake.options.sendRefresh = false;
    const retry = await h.ok("/internal/ga4/oauth/callback", { userId: a.user, state: await start(), code: "fixture-code" });
    assert.equal(retry.grantId, null);
    const u = new URL(retry.retryUrl);
    assert.equal(u.searchParams.get("prompt"), "consent");
    assert.equal(u.searchParams.get("login_hint"), fake.options.email);
    fake.options.sendRefresh = true;
    const second = await h.ok("/internal/ga4/oauth/callback", { userId: a.user, state: stateOf(retry.retryUrl), code: "fixture-code" });
    assert.ok(second.grantId);
    // The known account again, without a refresh token: its stored one is kept, no new one minted.
    fake.options.sendRefresh = false;
    const known = await h.ok("/internal/ga4/oauth/callback", { userId: a.user, state: await start(), code: "fixture-code" });
    assert.equal(known.grantId, second.grantId);
    fake.options.sub = sub;
    fake.options.sendRefresh = true;
  });
});

describe("connect and import", () => {
  let grantId = "";
  let connectionId = "";

  test("the picker lists the account's properties, the site's likely one first; B can't use A's grant", async () => {
    grantId = await consent(h, a.user, a.site);
    const list = await h.ok("/internal/ga4/properties", { userId: a.user, siteId: a.site, grantId });
    assert.equal(list.account.email, fake.options.email);
    assert.deepEqual(list.properties.map((p: { propertyId: string }) => p.propertyId).sort(), ["properties/312345678", "properties/377777777", "properties/398765432"]);
    assert.equal((await h.post("/internal/ga4/properties", { userId: b.user, siteId: b.site, grantId })).status, 404);
    assert.equal((await h.post("/internal/ga4/connect", { userId: b.user, siteId: b.site, grantId, propertyId: FIXTURE_PROPERTY })).status, 404);
    assert.equal((await h.post("/internal/ga4/properties", { userId: viewer, siteId: a.site, grantId })).status, 403);
  });

  test("a property the account can't read is refused before anything is stored", async () => {
    fake.options.forbidden = ["properties/398765432"];
    const refused = await h.post("/internal/ga4/connect", { userId: a.user, siteId: a.site, grantId, propertyId: "properties/398765432" });
    assert.equal(refused.status, 403);
    fake.options.forbidden = [];
    const { rows } = await h.owner.query("select count(*)::int as n from core.connections where site_id = $1 and source = 'ga4'", [a.site]);
    assert.equal(rows[0].n, 0);
  });

  test("connect imports the history: raw answers, facts, rollups, coverage; the source is healthy", async () => {
    const connected = await h.ok("/internal/ga4/connect", { userId: a.user, siteId: a.site, grantId, propertyId: FIXTURE_PROPERTY });
    connectionId = connected.connectionId;
    assert.equal(connected.replaced, false);
    const setup = await h.ok("/internal/ga4/setup", { userId: a.user, siteId: a.site, base: "/o/s" });
    assert.equal(setup.connection.status, "backfilling");
    await runJobs();

    const facts = await h.owner.query("select report, day::text, platform_id, method, sessions, page_id from facts.ga4_rows where connection_id = $1", [connectionId]);
    const landings = facts.rows.filter((r) => r.report === "ai_landings");
    assert.equal(landings.length, 79);
    assert.ok(landings.some((r) => r.method === "referrer" && r.platform_id === "microsoft"));
    assert.ok(landings.some((r) => r.platform_id === null && r.method === "ai_channel"));
    // The rollup holds what the facts hold, per day; "(not set)" landings keep no page.
    const rolled = await h.owner.query("select day::text, page_id, platform_id, visits, ai_channel_visits from rollup.referral_page_day where site_id = $1 and source = 'ga4'", [a.site]);
    assert.equal(sum(rolled.rows, "visits"), sum(landings, "sessions"));
    assert.ok(rolled.rows.some((r) => r.page_id === null && r.platform_id === null));
    assert.ok(sum(rolled.rows, "ai_channel_visits") > 0 && sum(rolled.rows, "ai_channel_visits") < sum(rolled.rows, "visits"));
    const totals = await h.owner.query("select sum(sessions)::int as n, count(*)::int as days from rollup.traffic_total_day where site_id = $1 and source = 'ga4'", [a.site]);
    assert.equal(totals.rows[0].days, 14);
    const events = await h.owner.query("select event_name, sum(key_events)::int as n from rollup.referral_event_day where site_id = $1 group by 1 order by 1", [a.site]);
    assert.deepEqual(events.rows.map((r) => r.event_name), ["generate_lead", "purchase"]);
    const coverage = await h.owner.query("select state, count(*)::int as n from rollup.source_coverage_day where site_id = $1 and source = 'ga4' group by 1", [a.site]);
    assert.ok(coverage.rows.find((r) => r.state === "final")!.n >= 14);
    // Pages GA4 named exist, first seen via ga4.
    const pages = await h.owner.query("select path, first_seen_source from core.pages where site_id = $1 order by path", [a.site]);
    assert.deepEqual(pages.rows.map((r) => r.path), ["/", "/blog/ai-search", "/pricing"]);
    assert.ok(pages.rows.every((r) => r.first_seen_source === "ga4"));

    const after = await h.ok("/internal/ga4/setup", { userId: a.user, siteId: a.site, base: "/o/s" });
    assert.equal(after.connection.status, "healthy");
    assert.equal(after.property.timeZone, "America/New_York");
    assert.equal(after.property.aiChannelSeen, true);
    assert.equal(after.quota.hourRemaining, 13979);
    assert.equal(after.account.email, fake.options.email);
    assert.match(after.connection.note, /America\/New_York/);
    // No token anywhere but the vault: raw requests, job data.
    const raw = await h.owner.query("select request_url, request_body from raw.connector_pulls where connection_id = $1", [connectionId]);
    assert.ok(raw.rows.length >= 9);
    assert.ok(!JSON.stringify(raw.rows).includes("ya29.") && !JSON.stringify(raw.rows).includes("fixture-refresh"));
    const jobs = await h.owner.query("select data::text as d from pgboss.job where data ->> 'connectionId' = $1", [connectionId]);
    assert.ok(jobs.rows.every((j) => !j.d.includes("ya29.") && !j.d.includes("refresh")));
  });

  test("GA4's windows are never Cloudflare's coverage", async () => {
    const { recomputeCrawlDay } = await import("../rollups/crawl.ts");
    const { inTenant } = await import("../tenant.ts");
    await inTenant({ organizationIds: [], clientIds: [a.client] }, (tx) => recomputeCrawlDay(tx, { clientId: a.client, siteId: a.site, timezone: "Europe/Madrid" }, "2026-10-02"));
    const { rows } = await h.owner.query("select state, reason from rollup.source_coverage_day where site_id = $1 and source = 'cloudflare' and day = '2026-10-02'", [a.site]);
    assert.deepEqual(rows[0], { state: "gap", reason: "source_delay" });
  });

  test("a client's own user sees the connection but no account details; can't sync or disconnect", async () => {
    const setup = await h.ok("/internal/ga4/setup", { userId: viewer, siteId: a.site, base: "/o/s" });
    assert.equal(setup.account, null);
    assert.deepEqual(setup.accounts, []);
    assert.equal(setup.canManage, false);
    assert.equal((await h.post("/internal/ga4/sync-now", { userId: viewer, siteId: a.site })).status, 403);
    assert.equal((await h.post("/internal/ga4/disconnect", { userId: viewer, siteId: a.site })).status, 403);
    for (const path of ["/internal/ga4/setup", "/internal/ga4/sync-now", "/internal/ga4/disconnect"]) {
      assert.equal((await h.post(path, { userId: b.user, siteId: a.site, base: "" })).status, 404, path);
    }
  });

  test("re-pulling changes nothing; a settled day GA4 revised is flagged restated", async () => {
    const before = await h.owner.query("select count(*)::int as n, sum(sessions)::int as s from facts.ga4_rows where connection_id = $1", [connectionId]);
    const pulls = (await h.owner.query("select count(*)::int as n from raw.connector_pulls where connection_id = $1", [connectionId])).rows[0].n;
    await h.owner.query("update ops.sync_windows set status = 'pending', complete = null where connection_id = $1", [connectionId]);
    const { rows: windows } = await h.owner.query<{ from: string; to: string }>(
      "select (window_from at time zone 'UTC')::date::text as from, ((window_to at time zone 'UTC')::date - 1)::text as to from ops.sync_windows where connection_id = $1",
      [connectionId],
    );
    for (const w of windows) await handlers["ga4.pull"]({ clientId: a.client, connectionId, syncRunId: null, from: w.from, to: w.to }, {} as never);
    const again = await h.owner.query("select count(*)::int as n, sum(sessions)::int as s, bool_or(restated) as r from facts.ga4_rows where connection_id = $1", [connectionId]);
    assert.equal(again.rows[0].n, before.rows[0].n);
    assert.equal(again.rows[0].s, before.rows[0].s);
    assert.equal(again.rows[0].r, false);
    assert.equal((await h.owner.query("select count(*)::int as n from raw.connector_pulls where connection_id = $1", [connectionId])).rows[0].n, pulls, "identical answers are one raw record");

    fake.options.revise = { "20261002": 2 };
    const w = windows.find((x) => x.from <= "2026-10-02" && "2026-10-02" <= x.to)!;
    await handlers["ga4.pull"]({ clientId: a.client, connectionId, syncRunId: null, from: w.from, to: w.to }, {} as never);
    await runJobs();
    fake.options.revise = {};
    const flagged = await h.owner.query("select day::text, bool_or(restated) as r from facts.ga4_rows where connection_id = $1 and report = 'ai_landings' group by 1", [connectionId]);
    assert.deepEqual(flagged.rows.filter((r) => r.r).map((r) => r.day), ["2026-10-02"]);
    const q = await h.ok("/internal/analytics/query", {
      userId: a.user,
      scope: { siteIds: [a.site] },
      metrics: ["ai_referral_sessions"],
      range: { from: "2026-09-28", to: "2026-10-11" },
    });
    assert.ok(q.series[0].qualifiers.includes("restated"));
  });

  test("the hour's quota nearly spent: the window waits for the next hour; a 429 is retried", async () => {
    fake.options.quotaRemaining = 100;
    await syncAll();
    await drain(handlers, { maxJobs: 1 });
    await runJobs();
    const { rows } = await h.owner.query("select status, status_note from core.connections where connection_id = $1", [connectionId]);
    assert.equal(rows[0].status, "rate_limited");
    const waiting = await h.owner.query("select count(*)::int as n from pgboss.job where name like '%ga4.pull' and data ->> 'connectionId' = $1 and state = 'created' and start_after > now() + interval '1 minute'", [connectionId]);
    assert.ok(waiting.rows[0].n >= 1);
    fake.options.quotaRemaining = 13979;
    fake.options.rateLimited = 1;
    await h.owner.query("delete from pgboss.job where data ->> 'connectionId' = $1", [connectionId]);
    const queued = await h.ok("/internal/ga4/sync-now", { userId: a.user, siteId: a.site });
    assert.equal(queued.queued, true);
    await runJobs();
    const retried = await h.owner.query("select count(*)::int as n from pgboss.job where name like '%ga4.pull' and data ->> 'connectionId' = $1 and state = 'created'", [connectionId]);
    assert.equal(retried.rows[0].n, 1);
    fake.options.rateLimited = 0;
    await h.owner.query("update pgboss.job set start_after = now() where data ->> 'connectionId' = $1 and state = 'created'", [connectionId]);
    await runJobs();
    assert.equal((await h.owner.query("select status from core.connections where connection_id = $1", [connectionId])).rows[0].status, "healthy");
  });

  test("invalid_grant: the account and its connections need connecting again; consenting again revives them", async () => {
    // A fresh process would mint a new access token: forget the cached one.
    const { forgetAccessToken } = await import("./tokens.ts");
    forgetAccessToken(grantId);
    fake.options.invalidGrant = true;
    await h.owner.query("delete from pgboss.job where data ->> 'connectionId' = $1", [connectionId]);
    await h.ok("/internal/ga4/sync-now", { userId: a.user, siteId: a.site });
    await runJobs();
    const broken = await h.ok("/internal/ga4/setup", { userId: a.user, siteId: a.site, base: "/o/s" });
    assert.equal(broken.connection.status, "reauth_required");
    assert.equal(broken.connection.problem.action.label, "Connect again");
    assert.equal((await h.post("/internal/ga4/sync-now", { userId: a.user, siteId: a.site })).status, 409);
    const attention = await h.ok("/internal/overview/attention", { userId: a.user, siteId: a.site });
    assert.ok(attention.some((i: { id: string; actions: Array<{ section: string }> }) => i.id === "att_ga4_access" && i.actions[0]!.section === "setup/sources/ga4"));
    const gap = await h.ok("/internal/analytics/query", { userId: a.user, scope: { siteIds: [a.site] }, metrics: ["ai_referral_sessions"], range: { from: "2026-09-28", to: "2026-10-11" } });
    assert.equal(gap.sources.find((s: { source: string }) => s.source === "ga4").status, "reauth_required");

    fake.options.invalidGrant = false;
    assert.equal(await consent(h, a.user, a.site), grantId);
    const revived = await h.ok("/internal/ga4/setup", { userId: a.user, siteId: a.site, base: "/o/s" });
    assert.equal(revived.connection.status, "healthy");
  });

  test("connecting the same property again keeps the connection; disconnect keeps history, deletes the token, revokes it when no other client shares the account", async () => {
    const same = await h.ok("/internal/ga4/connect", { userId: a.user, siteId: a.site, grantId, propertyId: FIXTURE_PROPERTY });
    assert.equal(same.connectionId, connectionId);
    assert.equal(same.replaced, true);
    // B connects the same Google account for their own client.
    const bGrant = await consent(h, b.user, b.site);
    await h.ok("/internal/ga4/connect", { userId: b.user, siteId: b.site, grantId: bGrant, propertyId: FIXTURE_PROPERTY });
    await runJobs();

    const revokes = () => fake.calls.filter((c) => c.url.endsWith("/revoke")).length;
    const before = revokes();
    assert.deepEqual(await h.ok("/internal/ga4/disconnect", { userId: a.user, siteId: a.site }), { disconnected: true });
    assert.equal(revokes(), before, "B still uses the account: no revoke");
    const grant = await h.owner.query("select status, revoked_at is not null as revoked from core.google_grants where grant_id = $1", [grantId]);
    assert.deepEqual(grant.rows[0], { status: "revoked", revoked: true });
    assert.equal((await h.owner.query("select count(*)::int as n from vault.google_grant_secrets where grant_id = $1", [grantId])).rows[0].n, 0);
    const kept = await h.owner.query("select count(*)::int as n from rollup.referral_page_day where site_id = $1 and source = 'ga4'", [a.site]);
    assert.ok(kept.rows[0].n > 0);
    const status = await h.ok("/internal/ga4/setup", { userId: a.user, siteId: a.site, base: "/o/s" });
    assert.equal(status.connection.status, "not_connected");
    assert.ok(status.connection.historyFrom);

    await h.ok("/internal/ga4/disconnect", { userId: b.user, siteId: b.site });
    assert.equal(revokes(), before + 1, "the last client using the account: revoked at Google");
  });
});
