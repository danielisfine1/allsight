// The Traffic section and what reads AI-referred visits (W5-D), against the
// workspace's own Postgres: a site with server logs only (the cPanel archive
// and collector fixture: AI-referred landings, measured), then GA4 connected
// beside them (testing/ga4.ts, reported sessions, share and key events).
// Sources are never added up; the primary is the measured one with data
// unless someone picks another; GA4's earlier history is handed over beside
// the logs, never joined. The Overview's query, the Page profile and the
// portfolio read the same rollup. A client's own user reads but can't pick;
// B reaches none of it. Every answer type-checks against lib/data/types.ts.
// Run: npm run test -w server

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { consent, fakeGoogle, FIXTURE_PROPERTY, pointAtFakeGoogle } from "../testing/ga4.ts";
import { fixtureEnvironment, runJobs, startHarness, type Harness } from "../testing/harness.ts";
import { ingestSkeleton, newSite } from "../testing/ingest.ts";
import { tagSkeleton } from "../testing/tag.ts";
import { inTenant } from "../tenant.ts";
import { tagTrafficDays } from "../tag/traffic.ts";
import { addDays, todayIn } from "./dates.ts";

fixtureEnvironment();

let h: Harness;
const a = { user: "", org: "", client: "", site: "", host: "" };
const b = { user: "", org: "", site: "" };
let viewer = "";
let restore: () => void = () => {};
const answers: Answer[] = [];
const typed = <T>(name: string, type: string, value: T): T => {
  answers.push({ name, type, value });
  return value;
};

before(async () => {
  h = await startHarness();
  a.user = await h.newUser("traffic-a");
  b.user = await h.newUser("traffic-b");
  viewer = await h.newUser("traffic-viewer");
  const as = await newSite(h, a.user, `traffic-a-${h.run}.example.com`);
  Object.assign(a, { org: as.organizationId, client: as.clientId, site: as.siteId, host: as.host });
  const bs = await newSite(h, b.user, `traffic-b-${h.run}.example.com`);
  Object.assign(b, { org: bs.organizationId, site: bs.siteId });
  await h.owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [a.client, viewer]);
  await ingestSkeleton(h, a.user, { siteId: a.site, host: a.host });
  restore = pointAtFakeGoogle(fakeGoogle());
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

const today = () => todayIn("Europe/Madrid");
const wide = () => ({ from: "2026-09-26", to: today() });
const traffic = (userId = a.user, extra: Record<string, unknown> = {}) =>
  h.ok("/internal/traffic", { userId, siteId: a.site, range: wide(), compare: null, filters: [], ...extra });
const query = (metrics: string[], extra: Record<string, unknown> = {}) =>
  h.ok("/internal/analytics/query", { userId: a.user, scope: { siteIds: [a.site] }, metrics, range: wide(), ...extra });

describe("server logs only", () => {
  test("the primary is the logs: AI-referred landings by platform and page, measured; GA4 is offered, unknown not zero", async () => {
    const r = typed("logsOnly", "TrafficReport", await traffic());
    assert.equal(r.primary, "logs");
    assert.equal(r.chosen, false);
    assert.equal(r.canChoose, true);
    const logs = r.sources[0];
    const ga4 = r.sources.find((s: { source: string }) => s.source === "ga4");
    assert.equal(logs.source, "logs");
    assert.equal(logs.provenance, "measured");
    assert.equal(logs.unit.many, "landings");
    // The fixture: a person from ChatGPT on /listing/acme, one from Perplexity on /about.
    assert.equal(logs.visits.v, 2);
    assert.equal(logs.share, null);
    assert.equal(logs.keyEvents, null);
    assert.equal(ga4.source, "ga4");
    assert.equal(ga4.visits, null);
    assert.equal(ga4.selectable, false);
    assert.equal(ga4.status.status, "not_connected");
    assert.deepEqual(r.trend.map((s: { key: { platform: string } }) => s.key.platform).sort(), ["openai", "perplexity"]);
    assert.ok(r.trend.every((s: { source: string; provenance: string }) => s.source === "logs" && s.provenance === "measured"));
    assert.deepEqual(r.landingPages.map((p: { path: string; visits: number }) => [p.path, p.visits]).sort(), [["/about", 1], ["/listing/acme", 1]]);
    assert.ok(r.landingPages.every((p: { pageId: string | null; engaged: unknown; keyEvents: unknown }) => p.pageId && p.engaged === null && p.keyEvents === null));
    assert.equal(r.keyEvents, null);
    assert.equal(r.handover, null);
  });

  test("the Overview's Referred reads the same: landings from the logs; no share or key events from them", async () => {
    const q = typed("overviewLogs", "AnalyticsResponse", await query(["ai_referral_sessions", "ai_referral_share", "ai_conversions"]));
    assert.deepEqual(q.series.map((s: { metric: string }) => s.metric), ["ai_referral_sessions"]);
    assert.equal(q.series[0].source, "logs");
    assert.equal(q.series[0].total.v, 2);
    assert.equal(q.series[0].definitionVersion, "ai_referral_sessions@1");
    // The primary's status first, then the other traffic sources'.
    assert.deepEqual(q.sources.map((s: { source: string }) => s.source), ["logs", "tag", "ga4"]);
  });

  test("B and a stranger's site: 404; the logs can't be picked away to a source with nothing", async () => {
    assert.equal((await h.post("/internal/traffic", { userId: b.user, siteId: a.site, range: wide(), compare: null, filters: [] })).status, 404);
    assert.equal((await h.post("/internal/traffic/primary", { userId: b.user, siteId: a.site, source: "logs" })).status, 404);
    const refused = await h.post("/internal/traffic/primary", { userId: a.user, siteId: a.site, source: "ga4" });
    assert.equal(refused.status, 409);
    assert.equal((await h.post("/internal/traffic/primary", { userId: a.user, siteId: a.site, source: "adwords" })).status, 400);
  });
});

describe("GA4 beside the logs", () => {
  before(async () => {
    const grantId = await consent(h, a.user, a.site);
    await h.ok("/internal/ga4/connect", { userId: a.user, siteId: a.site, grantId, propertyId: FIXTURE_PROPERTY });
    await runJobs();
  });

  test("still the logs by default (measured first); GA4's own numbers beside them, never added; its earlier history handed over", async () => {
    const r = typed("both", "TrafficReport", await traffic());
    assert.equal(r.primary, "logs");
    const ga4 = r.sources.find((s: { source: string }) => s.source === "ga4");
    assert.equal(ga4.provenance, "reported");
    assert.ok(ga4.qualifiers.includes("delayed_source"));
    assert.ok(ga4.visits.v > 100);
    assert.ok(ga4.share.v > 0 && ga4.share.v < 1);
    assert.ok(ga4.keyEvents.v > 0);
    assert.ok(ga4.methods.aiChannel > 0 && ga4.methods.referrer > 0);
    assert.equal(ga4.methods.aiChannel + ga4.methods.referrer, ga4.visits.v);
    assert.equal(ga4.selectable, true);
    assert.equal(r.sources[0].visits.v, 2, "the logs' number is the logs' alone");
    // C13: GA4 started earlier, so its total is drawn up to a week past the logs' first day, labelled by source.
    assert.ok(r.handover);
    assert.equal(r.handover.from, "ga4");
    assert.equal(r.handover.to, "logs");
    assert.equal(r.handover.series.source, "ga4");
    assert.ok(r.handover.series.points.every((p: { t: string }) => p.t <= addDays(r.handover.at, 6)));
    // Key events come from GA4, labelled as GA4's.
    assert.equal(r.keyEvents.source, "ga4");
    assert.deepEqual(r.keyEvents.rows.map((k: { name: string }) => k.name).sort(), ["generate_lead", "purchase"]);
    // The names add up to the key events of the AI sessions.
    assert.equal(r.keyEvents.rows.reduce((s: number, k: { keyEvents: number }) => s + k.keyEvents, 0), r.keyEvents.series.total.v);
    assert.equal(r.keyEvents.series.source, "ga4");
  });

  test("a specialist or owner picks GA4: sessions, a share without an interval, key events revised for 14 days", async () => {
    assert.equal((await h.post("/internal/traffic/primary", { userId: viewer, siteId: a.site, source: "ga4" })).status, 403);
    assert.deepEqual(await h.ok("/internal/traffic/primary", { userId: a.user, siteId: a.site, source: "ga4" }), { primary: "ga4", chosen: true });
    const r = typed("ga4Primary", "TrafficReport", await traffic());
    assert.equal(r.primary, "ga4");
    assert.equal(r.chosen, true);
    assert.equal(r.handover, null);
    assert.ok(r.trend.every((s: { source: string }) => s.source === "ga4"));
    assert.ok(r.trend.some((s: { key: { platform?: string } }) => s.key.platform === "microsoft"));
    const notSet = r.landingPages.find((p: { pageId: string | null }) => p.pageId === null);
    assert.equal(notSet.path, "(not set)");
    const pricing = r.landingPages.find((p: { path: string }) => p.path === "/pricing");
    assert.ok(pricing.engaged !== null && pricing.keyEvents > 0);
    assert.deepEqual(Object.keys(pricing.byPlatform).sort(), ["microsoft", "openai"]);

    const q = typed("ga4Query", "AnalyticsResponse", await query(["ai_referral_sessions", "ai_referral_share", "ai_conversions"], { grain: "day" }));
    const by = Object.fromEntries(q.series.map((s: { metric: string }) => [s.metric, s]));
    assert.equal(by.ai_referral_sessions.source, "ga4");
    assert.equal(by.ai_referral_sessions.total.v, r.sources[0].visits.v);
    // Not sampled: no k of n, no interval, no "low_n".
    assert.ok(by.ai_referral_share.points.every((p: Record<string, unknown>) => p.k === undefined && p.lo === undefined));
    assert.equal(by.ai_referral_share.total.method, undefined);
    assert.ok(!by.ai_referral_share.qualifiers.includes("low_n"));
    const since = addDays(todayIn("America/New_York"), -14);
    assert.ok(by.ai_conversions.points.filter((p: { t: string }) => p.t >= since).every((p: { partial?: boolean }) => p.partial));
    // A platform filter: only that platform's sessions, over every session.
    const openai = await query(["ai_referral_sessions", "ai_referral_share"], { filters: [{ dim: "platform", op: "in", values: ["openai"] }] });
    const share = openai.series.find((s: { metric: string }) => s.metric === "ai_referral_share");
    assert.ok(share.total.v < by.ai_referral_share.total.v);
    // A folder filter applies to visits.
    const blog = await query(["ai_referral_sessions"], { filters: [{ dim: "folder", op: "in", values: ["/blog/"] }] });
    assert.ok(blog.series[0].total.v > 0 && blog.series[0].total.v < by.ai_referral_sessions.total.v);
    assert.deepEqual(blog.series[0].unsupportedFilters, []);
  });

  test("a client's own user reads Traffic but can't choose", async () => {
    const r = await traffic(viewer);
    assert.equal(r.canChoose, false);
    assert.equal(r.primary, "ga4");
  });

  test("the Page profile's AI-referred visitors come from the primary", async () => {
    const pageId = (await h.ok("/internal/pages/find", { userId: a.user, siteId: a.site, url: "/pricing" })).pageId;
    const profile = typed("profile", "PageProfile", await h.ok("/internal/pages/profile", { userId: a.user, siteId: a.site, pageId, range: wide(), compare: null, filters: [] }));
    const r = await traffic();
    const row = r.landingPages.find((p: { path: string }) => p.path === "/pricing");
    assert.equal(profile.visits.v, row.visits);
    assert.equal(profile.visits.keyEvents, row.keyEvents);
    assert.deepEqual(profile.visits.byPlatform.map((p: { platform: string }) => p.platform).sort(), ["microsoft", "openai"]);
    assert.ok(profile.sources.some((s: { source: string }) => s.source === "ga4"));
  });

  test("the portfolio's Referred: the primary's visits over the site's window", async () => {
    const p = typed("portfolio", "Portfolio", await h.ok("/internal/portfolio", { userId: a.user, organizationId: a.org }));
    const site = p.sites.find((s: { siteId: string }) => s.siteId === a.site);
    assert.equal(site.referred.provenance, "reported");
    assert.equal(typeof site.referred.visits, "number");
    await h.ok("/internal/traffic/primary", { userId: a.user, siteId: a.site, source: null });
    const back = await h.ok("/internal/portfolio", { userId: a.user, organizationId: a.org });
    const logs = back.sites.find((s: { siteId: string }) => s.siteId === a.site);
    assert.equal(logs.referred.provenance, "measured");
    assert.equal(logs.referred.visits, 2);
  });

  test("the GA4 page's answers and the Sources list", async () => {
    typed("setup", "Ga4Setup", await h.ok("/internal/ga4/setup", { userId: a.user, siteId: a.site, base: "/o/s" }));
    const grantId = (await h.ok("/internal/ga4/setup", { userId: a.user, siteId: a.site, base: "/o/s" })).accounts[0].grantId;
    typed("properties", "Ga4PropertyList", await h.ok("/internal/ga4/properties", { userId: a.user, siteId: a.site, grantId }));
    const connections = typed("connections", "Connection[]", await h.ok("/internal/setup/connections", { userId: a.user, siteId: a.site, base: "/o/s" }));
    const ga4 = connections.find((c: { provider: string }) => c.provider === "ga4");
    assert.equal(ga4.status, "healthy");
    assert.match(ga4.externalProperty, /Tallyboard website/);
    const checklist = await h.ok("/internal/setup/checklist", { userId: a.user, siteId: a.site, base: "/o/s" });
    assert.equal(checklist.items.find((i: { id: string }) => i.id === "ga4").state, "done");
  });

  test("the tracking tag (W5-H) is a source of its own: measured visits first by default, never added to the logs or GA4", async () => {
    await tagSkeleton(h, a.user, { siteId: a.site, host: a.host });
    const r = typed("withTag", "TrafficReport", await traffic());
    assert.equal(r.primary, "tag");
    const tag = r.sources[0];
    assert.equal(tag.source, "tag");
    assert.equal(tag.provenance, "measured");
    assert.equal(tag.share, null);
    const days = await inTenant({ organizationIds: [], clientIds: [a.client] }, (tx) => tagTrafficDays(tx, { clientId: a.client, siteId: a.site }, wide().from, wide().to));
    assert.equal(tag.visits.v, days.reduce((n, d) => n + d.sessions, 0));
    assert.ok(tag.visits.v > 0);
    assert.equal(r.sources.find((s: { source: string }) => s.source === "logs").visits.v, 2, "the logs' own count, unchanged");
    assert.ok(r.trend.every((s: { source: string }) => s.source === "tag"));
    assert.ok(r.landingPages.some((p: { path: string }) => p.path === "/pricing"));
    const q = await query(["ai_referral_sessions"]);
    assert.equal(q.series[0].source, "tag");
    assert.equal(q.series[0].total.v, tag.visits.v);
    const p = await h.ok("/internal/portfolio", { userId: a.user, organizationId: a.org });
    assert.equal(p.sites.find((s: { siteId: string }) => s.siteId === a.site).referred.provenance, "measured");
  });

  test("every answer above type-checks against lib/data/types.ts", () => {
    const callback = { siteId: a.site, grantId: null, retryUrl: "https://accounts.google.com/o/oauth2/v2/auth?prompt=consent", error: null };
    answers.push({ name: "callback", type: "Ga4CallbackResult", value: callback });
    const { diagnostics, file } = compileAgainstUi(answers);
    assert.deepEqual(diagnostics, [], file);
  });
});
