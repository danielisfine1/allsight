// Organization and site administration (W5-A): organization settings and the
// client layer, members and roles, invitations (copied link and emailed, with
// acceptance, expiry and revoke), clients and who sees them, moving a site,
// usage and caps, and site settings (name, timezone with its rollup rebuild,
// markets, page groups, hosts and the primary-host re-key, checked against
// url_norm@1). Every answer is compiled against the UI's types, and another
// organization, a viewer and a client's own user are kept out.
// Run: npm run test -w server (needs Postgres up and migrated).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { setMailer, type Mail } from "../mailer.ts";
import { inTenant } from "../tenant.ts";
import { siteRules } from "../pages.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { compileAgainstUi, type Answer } from "../testing/contract.ts";
import { fixtureEnvironment, runJobs, startHarness, walkingSkeleton, type Harness, type Skeleton } from "../testing/harness.ts";
import { normalizeUrl } from "../url-norm.ts";
import { budgetNow } from "../answers/budget.ts";

fixtureEnvironment();
let h: Harness;
let owner = "";
let other = "";
let viewer = "";
let invitee = "";
let clientUser = "";
let sk: Skeleton;
const orgs: string[] = [];
const answers: Answer[] = [];
// A's agency: two clients, an empty site on the first.
const agency = { org: "", one: "", two: "", emptySite: "", emptyHost: "" };
let otherOrg = "";
let otherSite = "";
const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);

before(async () => {
  h = await startHarness();
  owner = await h.newUser("org-owner");
  other = await h.newUser("org-other");
  viewer = await h.newUser("org-viewer");
  invitee = await h.newUser("org-invitee");
  clientUser = await h.newUser("org-client");
  sk = await walkingSkeleton(h, owner, `org-${h.run}.test`);
  orgs.push(sk.organizationId);
  await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [sk.organizationId, viewer]);
  await h.owner.query("insert into core.client_memberships (client_id, user_id) values ($1, $2)", [sk.clientId, clientUser]);

  const created = await h.ok("/internal/orgs/create", { userId: owner, name: "Agency", slug: `agency-${h.run}`, managesClients: true });
  agency.org = created.organization.id;
  orgs.push(agency.org);
  agency.one = (await h.ok("/internal/clients/add", { userId: owner, organizationId: agency.org, name: "Bakery & Co." })).client.id;
  agency.two = (await h.ok("/internal/clients/add", { userId: owner, organizationId: agency.org, name: "Northwind" })).client.id;
  agency.emptyHost = `empty-${h.run}.test`;
  agency.emptySite = (await h.ok("/internal/sites/create", { userId: owner, clientId: agency.one, primaryHost: agency.emptyHost })).site.id;

  const theirs = await h.ok("/internal/orgs/create", { userId: other, name: "Other", slug: `other-${h.run}` });
  otherOrg = theirs.organization.id;
  orgs.push(otherOrg);
  otherSite = (await h.ok("/internal/sites/create", { userId: other, clientId: theirs.client.id, primaryHost: `other-${h.run}.test` })).site.id;
});

after(async () => {
  try {
    setMailer(undefined);
    if (h) await deleteOrganizations(h.owner, orgs);
    await h?.close();
  } finally {
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("organization settings", () => {
  test("staff read them; owners and admins change name and timezone; a viewer can't", async () => {
    const settings = await h.ok("/internal/org/settings", { userId: owner, organizationId: sk.organizationId });
    answers.push({ name: "orgSettings", type: "OrgSettings", value: settings });
    assert.equal(settings.managesClients, false);
    assert.equal(settings.canEdit, true);
    const saved = await h.ok("/internal/org/settings/save", { userId: owner, organizationId: sk.organizationId, name: "Renamed", defaultTimezone: "America/Costa_Rica" });
    assert.deepEqual([saved.name, saved.defaultTimezone], ["Renamed", "America/Costa_Rica"]);
    const seen = await h.ok("/internal/org/settings", { userId: viewer, organizationId: sk.organizationId });
    assert.equal(seen.canEdit, false);
    assert.equal((await h.post("/internal/org/settings/save", { userId: viewer, organizationId: sk.organizationId, name: "No" })).status, 403);
    assert.equal((await h.post("/internal/org/settings/save", { userId: owner, organizationId: sk.organizationId, defaultTimezone: "+01:00" })).status, 400);
  });

  test("the client layer: on names the hidden client; off needs one client, which becomes the hidden one", async () => {
    await h.ok("/internal/org/settings/save", { userId: owner, organizationId: sk.organizationId, managesClients: true });
    let row = await h.owner.query("select is_default from core.clients where client_id = $1", [sk.clientId]);
    assert.equal(row.rows[0].is_default, false);
    await h.ok("/internal/org/settings/save", { userId: owner, organizationId: sk.organizationId, managesClients: false });
    row = await h.owner.query("select is_default from core.clients where client_id = $1", [sk.clientId]);
    assert.equal(row.rows[0].is_default, true);
    const refused = await h.post("/internal/org/settings/save", { userId: owner, organizationId: agency.org, managesClients: false });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, "has_clients");
  });

  test("another organization's user and a client's own user can't read them", async () => {
    assert.equal((await h.post("/internal/org/settings", { userId: other, organizationId: sk.organizationId })).status, 404);
    assert.equal((await h.post("/internal/org/settings", { userId: clientUser, organizationId: sk.organizationId })).status, 404);
  });
});

describe("members and invitations", () => {
  test("the list: staff by role, the client's own users, who may manage, and no mailer", async () => {
    const list = await h.ok("/internal/members/list", { userId: owner, organizationId: sk.organizationId });
    answers.push({ name: "members", type: "MemberList", value: list });
    assert.deepEqual(list.members.map((m: { role: string }) => m.role), ["owner", "viewer"]);
    assert.equal(list.members[0].isYou, true);
    assert.deepEqual(list.clientViewers.map((v: { userId: string }) => v.userId), [clientUser]);
    assert.deepEqual([list.canManage, list.canManageOwners, list.mailer], [true, true, false]);
    const seen = await h.ok("/internal/members/list", { userId: viewer, organizationId: sk.organizationId });
    assert.equal(seen.canManage, false);
    assert.equal((await h.post("/internal/members/list", { userId: other, organizationId: sk.organizationId })).status, 404);
    assert.equal((await h.post("/internal/members/list", { userId: clientUser, organizationId: sk.organizationId })).status, 404);
  });

  test("an invitation without a mailer: the link once, the preview, the right account accepts, once", async () => {
    const email = `test-org-invitee-${h.run}@test.invalid`;
    const created = await h.ok("/internal/invitations/create", { userId: owner, organizationId: agency.org, email: email.toUpperCase(), role: "specialist", clientIds: [agency.one] });
    answers.push({ name: "invitationCreated", type: "InvitationCreated", value: created });
    assert.equal(created.emailed, false);
    assert.equal(created.invitation.status, "pending");
    assert.equal(created.invitation.email, email);
    assert.match(created.link, /\/invite\/allsight_inv_[A-Za-z0-9_-]{43}$/);
    const stored = await h.owner.query("select token_hash from core.invitations where invitation_id = $1", [created.invitation.id]);
    assert.ok(!stored.rows[0].token_hash.toString("utf8").includes("allsight_inv_"), "only the hash is stored");

    const token = tokenOf(created.link);
    const preview = await h.ok("/internal/invitations/lookup", { token });
    answers.push({ name: "preview", type: "InvitationPreview", value: preview });
    assert.deepEqual([preview.status, preview.role, preview.clientScope, preview.accountExists], ["pending", "specialist", "listed", true]);
    assert.deepEqual(preview.clients.map((c: { name: string }) => c.name), ["Bakery & Co."]);
    assert.equal((await h.post("/internal/invitations/lookup", { token: `${token.slice(0, -1)}x` })).status, 404);

    const wrong = await h.post("/internal/invitations/accept", { userId: other, token });
    assert.deepEqual([wrong.status, wrong.body.error.code], [403, "wrong_account"]);
    const accepted = await h.ok("/internal/invitations/accept", { userId: invitee, token });
    assert.equal(accepted.organizationSlug, `agency-${h.run}`);
    const scope = await h.ok("/internal/scope", { userId: invitee });
    const org = scope.organizations.find((o: { id: string }) => o.id === agency.org);
    assert.equal(org.role, "specialist");
    assert.deepEqual(org.clients.map((c: { id: string }) => c.id), [agency.one]);
    assert.equal((await h.post("/internal/invitations/accept", { userId: invitee, token })).body.error.code, "invitation_used");
    assert.equal((await h.ok("/internal/invitations/lookup", { token })).status, "accepted");
  });

  test("a member can't be invited again; a resend revokes the last link; revoked and expired links don't work", async () => {
    const again = await h.post("/internal/invitations/create", { userId: owner, organizationId: agency.org, email: `test-org-invitee-${h.run}@test.invalid`, role: "viewer" });
    assert.deepEqual([again.status, again.body.error.code], [409, "already_member"]);

    const email = `nobody-${h.run}@test.invalid`;
    const first = await h.ok("/internal/invitations/create", { userId: owner, organizationId: agency.org, email, role: "viewer" });
    const second = await h.ok("/internal/invitations/create", { userId: owner, organizationId: agency.org, email, role: "admin" });
    assert.equal((await h.ok("/internal/invitations/lookup", { token: tokenOf(first.link) })).status, "revoked");
    assert.equal((await h.ok("/internal/invitations/lookup", { token: tokenOf(second.link) })).accountExists, false);
    const revoked = await h.ok("/internal/invitations/revoke", { userId: owner, organizationId: agency.org, invitationId: second.invitation.id });
    answers.push({ name: "revoked", type: "Invitation", value: revoked });
    assert.equal(revoked.status, "revoked");

    const third = await h.ok("/internal/invitations/create", { userId: owner, organizationId: agency.org, email, role: "viewer" });
    await h.owner.query("update core.invitations set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where invitation_id = $1", [third.invitation.id]);
    assert.equal((await h.ok("/internal/invitations/lookup", { token: tokenOf(third.link) })).status, "expired");
    const list = await h.ok("/internal/members/list", { userId: owner, organizationId: agency.org });
    assert.deepEqual(list.invitations.filter((i: { email: string }) => i.email === email).map((i: { status: string }) => i.status), ["expired", "revoked", "revoked"]);
  });

  test("who may invite whom: an admin can't invite an owner, a viewer can't invite, a client viewer needs clients", async () => {
    const admin = await h.newUser("org-admin");
    await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'admin')", [agency.org, admin]);
    const asAdmin = await h.post("/internal/invitations/create", { userId: admin, organizationId: agency.org, email: `o-${h.run}@test.invalid`, role: "owner" });
    assert.equal(asAdmin.status, 403);
    assert.equal((await h.post("/internal/invitations/create", { userId: viewer, organizationId: sk.organizationId, email: `v-${h.run}@test.invalid`, role: "viewer" })).status, 403);
    assert.equal((await h.post("/internal/invitations/create", { userId: owner, organizationId: agency.org, email: `c-${h.run}@test.invalid`, role: "client_viewer" })).status, 400);
    assert.equal((await h.post("/internal/invitations/create", { userId: other, organizationId: agency.org, email: `x-${h.run}@test.invalid`, role: "viewer" })).status, 404);
    // Another organization's client can't be listed.
    const foreign = await h.post("/internal/invitations/create", { userId: owner, organizationId: agency.org, email: `f-${h.run}@test.invalid`, role: "client_viewer", clientIds: [sk.clientId] });
    assert.equal(foreign.status, 400);
  });

  test("with a mailer the worker emails the link once, and it works", async () => {
    const sent: Mail[] = [];
    setMailer({ configured: true, send: async (mail) => void sent.push(mail) });
    try {
      const email = `test-org-client-${h.run}@test.invalid`;
      const created = await h.ok("/internal/invitations/create", { userId: owner, organizationId: agency.org, email, role: "client_viewer", clientIds: [agency.two] });
      assert.equal(created.emailed, true);
      await runJobs();
      assert.equal(sent.length, 1);
      assert.equal(sent[0]!.to, email);
      assert.ok(sent[0]!.text.includes(created.link), "the email carries the same link");
      assert.match(sent[0]!.text, /Northwind/);
      const list = await h.ok("/internal/members/list", { userId: owner, organizationId: agency.org });
      assert.ok(list.invitations.find((i: { id: string }) => i.id === created.invitation.id).emailedAt);
      // Running the job again sends nothing.
      const { sendInvitation } = await import("./members-invitations.ts");
      await sendInvitation({ organizationId: agency.org, invitationId: created.invitation.id });
      assert.equal(sent.length, 1);
      await h.ok("/internal/invitations/accept", { userId: clientUser, token: tokenOf(created.link) });
      const scope = await h.ok("/internal/scope", { userId: clientUser });
      const org = scope.organizations.find((o: { id: string }) => o.id === agency.org);
      assert.deepEqual([org.role, org.clients.map((c: { id: string }) => c.id)], ["client_viewer", [agency.two]]);
    } finally {
      setMailer(undefined);
    }
  });

  test("roles: listed clients, only an owner touches owners, an organization keeps an owner, remove", async () => {
    const member = await h.newUser("org-member");
    await h.owner.query("insert into core.org_memberships (organization_id, user_id, role) values ($1, $2, 'viewer')", [agency.org, member]);
    const updated = await h.ok("/internal/members/update", { userId: owner, organizationId: agency.org, memberUserId: member, role: "specialist", clientIds: [agency.two] });
    answers.push({ name: "member", type: "Member", value: updated });
    assert.deepEqual([updated.role, updated.clientScope, updated.clients.map((c: { id: string }) => c.id)], ["specialist", "listed", [agency.two]]);
    const scope = await h.ok("/internal/scope", { userId: member });
    assert.deepEqual(scope.organizations.find((o: { id: string }) => o.id === agency.org).clients.map((c: { id: string }) => c.id), [agency.two]);

    const admin = (await h.owner.query("select user_id from core.org_memberships where organization_id = $1 and role = 'admin'", [agency.org])).rows[0].user_id;
    assert.equal((await h.post("/internal/members/update", { userId: admin, organizationId: agency.org, memberUserId: member, role: "owner" })).status, 403);
    assert.equal((await h.post("/internal/members/update", { userId: admin, organizationId: agency.org, memberUserId: owner, role: "viewer" })).status, 403);
    const last = await h.post("/internal/members/update", { userId: owner, organizationId: agency.org, memberUserId: owner, role: "admin" });
    assert.deepEqual([last.status, last.body.error.code], [409, "last_owner"]);
    assert.equal((await h.post("/internal/members/remove", { userId: owner, organizationId: agency.org, memberUserId: owner })).body.error.code, "last_owner");
    assert.equal((await h.post("/internal/members/update", { userId: owner, organizationId: agency.org, memberUserId: member, role: "admin", clientIds: [agency.two] })).status, 400);

    await h.ok("/internal/members/remove", { userId: admin, organizationId: agency.org, memberUserId: member });
    assert.equal((await h.ok("/internal/scope", { userId: member })).organizations.some((o: { id: string }) => o.id === agency.org), false);
    assert.equal((await h.post("/internal/members/remove", { userId: owner, organizationId: agency.org, memberUserId: member })).status, 404);
    assert.equal((await h.post("/internal/members/remove", { userId: other, organizationId: agency.org, memberUserId: admin })).status, 404);
  });
});

describe("clients", () => {
  test("the list: sites, who sees each client and how, and what can move", async () => {
    const list = await h.ok("/internal/clients/list", { userId: owner, organizationId: agency.org });
    answers.push({ name: "clients", type: "ClientsAdmin", value: list });
    const one = list.clients.find((c: { id: string }) => c.id === agency.one);
    assert.equal(one.name, "Bakery & Co.");
    assert.equal(one.slug, "bakery-and-co");
    assert.deepEqual(one.sites.map((s: { primaryHost: string; hasData: boolean }) => [s.primaryHost, s.hasData]), [[agency.emptyHost, false]]);
    assert.ok(one.access.some((a: { userId: string; via: string }) => a.userId === owner && a.via === "all_clients"));
    assert.ok(one.access.some((a: { userId: string; via: string }) => a.userId === invitee && a.via === "listed"));
    const two = list.clients.find((c: { id: string }) => c.id === agency.two);
    assert.ok(two.access.some((a: { userId: string; via: string }) => a.userId === clientUser && a.via === "client_viewer"));
    const skList = await h.ok("/internal/clients/list", { userId: owner, organizationId: sk.organizationId });
    assert.equal(skList.clients[0].sites[0].hasData, true);
    assert.equal((await h.post("/internal/clients/list", { userId: other, organizationId: agency.org })).status, 404);
  });

  test("rename, add (not for a direct business), grant and take away a listed client", async () => {
    await h.ok("/internal/clients/rename", { userId: owner, clientId: agency.two, name: "Northwind Coffee" });
    assert.equal((await h.owner.query("select name from core.clients where client_id = $1", [agency.two])).rows[0].name, "Northwind Coffee");
    assert.equal((await h.post("/internal/clients/add", { userId: owner, organizationId: sk.organizationId, name: "X" })).body.error.code, "no_client_layer");
    assert.equal((await h.post("/internal/clients/rename", { userId: other, clientId: agency.two, name: "Mine" })).status, 404);

    await h.ok("/internal/clients/access", { userId: owner, organizationId: agency.org, clientId: agency.two, memberUserId: invitee, grant: true });
    let scope = await h.ok("/internal/scope", { userId: invitee });
    assert.deepEqual(scope.organizations.find((o: { id: string }) => o.id === agency.org).clients.map((c: { id: string }) => c.id).sort(), [agency.one, agency.two].sort());
    await h.ok("/internal/clients/access", { userId: owner, organizationId: agency.org, clientId: agency.two, memberUserId: invitee, grant: false });
    scope = await h.ok("/internal/scope", { userId: invitee });
    assert.deepEqual(scope.organizations.find((o: { id: string }) => o.id === agency.org).clients.map((c: { id: string }) => c.id), [agency.one]);
    // A client viewer gets a second client, read only.
    await h.ok("/internal/clients/access", { userId: owner, organizationId: agency.org, clientId: agency.one, memberUserId: clientUser, grant: true });
    assert.equal((await h.ok("/internal/scope", { userId: clientUser })).organizations.find((o: { id: string }) => o.id === agency.org).clients.length, 2);
    await h.ok("/internal/clients/access", { userId: owner, organizationId: agency.org, clientId: agency.one, memberUserId: clientUser, grant: false });
    assert.equal((await h.post("/internal/clients/access", { userId: owner, organizationId: agency.org, clientId: agency.one, memberUserId: owner, grant: false })).body.error.code, "sees_all_clients");
    assert.equal((await h.post("/internal/clients/access", { userId: invitee, organizationId: agency.org, clientId: agency.one, memberUserId: clientUser, grant: true })).status, 403);
  });

  test("a site with no data moves with its settings; one with data doesn't; a client with sites can't be archived", async () => {
    await h.ok("/internal/site-settings/markets", { userId: owner, siteId: agency.emptySite, markets: [{ country: "es", language: "ES" }] });
    await h.ok("/internal/site-settings/page-groups/save", { userId: owner, siteId: agency.emptySite, pageGroup: { name: "Blog", prefixes: ["/blog/"] } });
    await h.ok("/internal/sites/profile/save", { userId: owner, siteId: agency.emptySite, brands: [{ name: "Bakery" }] });
    assert.equal((await h.post("/internal/clients/archive", { userId: owner, clientId: agency.one })).body.error.code, "has_sites");

    assert.deepEqual(await h.ok("/internal/sites/move", { userId: owner, siteId: agency.emptySite, clientId: agency.two }), { moved: true });
    for (const table of ["core.sites", "core.site_hosts", "core.site_markets", "core.page_groups", "core.page_group_rules", "core.analysis_profiles"]) {
      const { rows } = await h.owner.query(`select distinct client_id from ${table} where site_id = $1`, [agency.emptySite]);
      assert.deepEqual(rows.map((r) => r.client_id), [agency.two], table);
    }
    const settings = await h.ok("/internal/site-settings", { userId: owner, siteId: agency.emptySite });
    assert.deepEqual([settings.clientId, settings.markets, settings.pageGroups[0].prefixes, settings.brand.brands[0].name], [agency.two, [{ country: "ES", language: "es" }], ["/blog"], "Bakery"]);

    await h.ok("/internal/clients/archive", { userId: owner, clientId: agency.one });
    assert.equal((await h.post("/internal/sites/move", { userId: owner, siteId: agency.emptySite, clientId: agency.one })).body.error.code, "archived");
    await h.ok("/internal/clients/restore", { userId: owner, clientId: agency.one });

    // A site with data stays where it is, as does one in another organization.
    await h.ok("/internal/org/settings/save", { userId: owner, organizationId: sk.organizationId, managesClients: true });
    const extra = (await h.ok("/internal/clients/add", { userId: owner, organizationId: sk.organizationId, name: "Second" })).client.id;
    const refused = await h.post("/internal/sites/move", { userId: owner, siteId: sk.siteId, clientId: extra });
    assert.deepEqual([refused.status, refused.body.error.code], [409, "site_has_data"]);
    assert.equal((await h.post("/internal/sites/move", { userId: owner, siteId: agency.emptySite, clientId: sk.clientId })).status, 404);
    assert.equal((await h.post("/internal/sites/move", { userId: other, siteId: agency.emptySite, clientId: agency.one })).status, 404);
    await h.ok("/internal/clients/archive", { userId: owner, clientId: extra });
    await h.ok("/internal/org/settings/save", { userId: owner, organizationId: sk.organizationId, managesClients: false });
  });
});

describe("usage and cost", () => {
  test("spend against the cap, runs by engine, events by site, months", async () => {
    const usage = await h.ok("/internal/usage", { userId: owner, organizationId: sk.organizationId });
    answers.push({ name: "usage", type: "UsageReport", value: usage });
    const client = usage.clients[0];
    assert.equal(client.id, sk.clientId);
    assert.ok(client.spentUsd > 0, "the skeleton's run cost something");
    assert.equal(client.capUsd, usage.defaultCapUsd);
    assert.equal(client.sites[0].runs, 1);
    assert.ok(Math.abs(client.sites[0].costUsd - client.spentUsd) < 1e-6, "the run's cost is the month's spend");
    assert.equal(usage.engines[0].runs, 1);
    assert.match(usage.engines[0].label, /ChatGPT/);
    assert.equal(usage.months[0], new Date().toISOString().slice(0, 7));
    const empty = await h.ok("/internal/usage", { userId: owner, organizationId: sk.organizationId, month: "2020-01" });
    assert.deepEqual([empty.clients[0].spentUsd, empty.engines], [0, []]);
    assert.equal((await h.post("/internal/usage", { userId: owner, organizationId: sk.organizationId, month: "2020-13" })).status, 400);
    assert.equal((await h.post("/internal/usage", { userId: clientUser, organizationId: sk.organizationId })).status, 404);
    assert.equal((await h.post("/internal/usage", { userId: other, organizationId: sk.organizationId })).status, 404);
  });

  test("an owner sets a client's cap: this month and the next ones; null goes back to the default", async () => {
    assert.deepEqual(await h.ok("/internal/usage/cap", { userId: owner, clientId: sk.clientId, capUsd: 7.5 }), { capUsd: 7.5, monthlyCapUsd: 7.5 });
    const usage = await h.ok("/internal/usage", { userId: owner, organizationId: sk.organizationId });
    assert.deepEqual([usage.clients[0].capUsd, usage.clients[0].monthlyCapUsd], [7.5, 7.5]);
    // Next month's budget row starts from the client's cap.
    const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 2));
    const budget = await inTenant({ organizationIds: [], clientIds: [sk.clientId] }, (tx) => budgetNow(tx, sk.clientId, next));
    assert.equal(budget.capUsd, 7.5);
    assert.equal((await h.post("/internal/usage/cap", { userId: viewer, clientId: sk.clientId, capUsd: 1000 })).status, 403);
    assert.equal((await h.post("/internal/usage/cap", { userId: owner, clientId: sk.clientId, capUsd: -1 })).status, 400);
    assert.equal((await h.post("/internal/usage/cap", { userId: other, clientId: sk.clientId, capUsd: 1 })).status, 404);
    const reset = await h.ok("/internal/usage/cap", { userId: owner, clientId: sk.clientId, capUsd: null });
    assert.equal(reset.monthlyCapUsd, null);
  });
});

describe("site settings", () => {
  test("read, rename, and a timezone change marks every day of every source for recomputing", async () => {
    const settings = await h.ok("/internal/site-settings", { userId: owner, siteId: sk.siteId });
    answers.push({ name: "siteSettings", type: "SiteSettings", value: settings });
    assert.equal(settings.brand.brands[0].name, "Tallyboard");
    assert.deepEqual(settings.brand.brands[0].aliases, [{ text: "Tally Board" }]);
    assert.deepEqual(settings.hosts.map((x: { host: string }) => x.host), [sk.host, `www.${sk.host}`]);
    assert.deepEqual([settings.canManage, settings.canEdit], [true, true]);

    await h.owner.query("delete from ops.dirty_windows where site_id = $1", [sk.siteId]);
    const saved = await h.ok("/internal/site-settings/general", { userId: owner, siteId: sk.siteId, name: "Tally", timezone: "Asia/Tokyo" });
    assert.deepEqual([saved.name, saved.timezone], ["Tally", "Asia/Tokyo"]);
    const { rows } = await h.owner.query<{ source: string; days: number }>(
      "select source, count(*)::int as days from ops.dirty_windows where site_id = $1 group by source order by source",
      [sk.siteId],
    );
    const coverage = await h.owner.query<{ source: string; days: number }>(
      "select source, (max(day) - min(day) + 3)::int as days from rollup.source_coverage_day where site_id = $1 group by source order by source",
      [sk.siteId],
    );
    assert.deepEqual(rows, coverage.rows);
    await runJobs();
    // The same name saved again moves nothing.
    await h.owner.query("delete from ops.dirty_windows where site_id = $1", [sk.siteId]);
    await h.ok("/internal/site-settings/general", { userId: owner, siteId: sk.siteId, timezone: "Asia/Tokyo" });
    assert.equal((await h.owner.query("select count(*)::int as n from ops.dirty_windows where site_id = $1", [sk.siteId])).rows[0].n, 0);
  });

  test("who may change what: a viewer nothing, a client's own user reads, another organization sees nothing", async () => {
    const seen = await h.ok("/internal/site-settings", { userId: clientUser, siteId: sk.siteId });
    assert.deepEqual([seen.canManage, seen.canEdit], [false, false]);
    assert.equal((await h.post("/internal/site-settings/general", { userId: viewer, siteId: sk.siteId, name: "x" })).status, 403);
    assert.equal((await h.post("/internal/site-settings/markets", { userId: clientUser, siteId: sk.siteId, markets: [] })).status, 403);
    for (const [path, extra] of [
      ["/internal/site-settings", {}],
      ["/internal/site-settings/general", { name: "x" }],
      ["/internal/site-settings/hosts/add", { host: `x-${h.run}.test` }],
      ["/internal/site-settings/hosts/primary", { host: `www.${sk.host}` }],
      ["/internal/site-settings/markets", { markets: [] }],
      ["/internal/site-settings/page-groups/save", { pageGroup: { name: "x", prefixes: ["/"] } }],
    ] as const) {
      assert.equal((await h.post(path, { userId: other, siteId: sk.siteId, ...extra })).status, 404, path);
    }
    assert.equal((await h.post("/internal/site-settings", { userId: owner, siteId: otherSite })).status, 404);
  });

  test("markets: normalized, in order, the first the default; bad codes refused", async () => {
    const saved = await h.ok("/internal/site-settings/markets", { userId: owner, siteId: sk.siteId, markets: [{ country: "us", language: "en" }, { country: "MX", language: "ES" }, { country: "US", language: "en" }] });
    assert.deepEqual(saved.markets, [{ country: "US", language: "en" }, { country: "MX", language: "es" }]);
    assert.equal((await h.post("/internal/site-settings/markets", { userId: owner, siteId: sk.siteId, markets: [{ country: "USA", language: "en" }] })).status, 400);
  });

  test("page groups: prefixes in url_norm form, the pages they match, one name per site, archive", async () => {
    const saved = await h.ok("/internal/site-settings/page-groups/save", { userId: owner, siteId: sk.siteId, pageGroup: { name: "Agencies", prefixes: ["agencies/", "/nothing"] } });
    const group = saved.pageGroups.find((g: { name: string }) => g.name === "Agencies");
    assert.deepEqual(group.prefixes, ["/agencies", "/nothing"]);
    assert.ok(group.pageCount >= 1, "the skeleton's /agencies page");
    const all = await h.ok("/internal/site-settings/page-groups/save", { userId: owner, siteId: sk.siteId, pageGroup: { name: "Everything", prefixes: ["/"] } });
    const pages = (await h.owner.query("select count(*)::int as n from core.pages where site_id = $1", [sk.siteId])).rows[0].n;
    assert.equal(all.pageGroups.find((g: { name: string }) => g.name === "Everything").pageCount, pages);
    const taken = await h.post("/internal/site-settings/page-groups/save", { userId: owner, siteId: sk.siteId, pageGroup: { name: "agencies", prefixes: ["/a"] } });
    assert.deepEqual([taken.status, taken.body.error.code], [409, "name_taken"]);
    const renamed = await h.ok("/internal/site-settings/page-groups/save", { userId: owner, siteId: sk.siteId, pageGroup: { id: group.id, name: "Agency pages", prefixes: ["/agencies"] } });
    assert.deepEqual(renamed.pageGroups.find((g: { id: string }) => g.id === group.id).prefixes, ["/agencies"]);
    const archived = await h.ok("/internal/site-settings/page-groups/archive", { userId: owner, siteId: sk.siteId, pageGroupId: group.id });
    assert.equal(archived.pageGroups.some((g: { id: string }) => g.id === group.id), false);
  });

  test("hosts: add, refuse one another site has, archive; the profile follows the hosts", async () => {
    const blog = `blog.${sk.host}`;
    const added = await h.ok("/internal/site-settings/hosts/add", { userId: owner, siteId: sk.siteId, host: `https://${blog.toUpperCase()}/` });
    assert.ok(added.hosts.some((x: { host: string; mergeIntoPrimary: boolean }) => x.host === blog && !x.mergeIntoPrimary));
    const profile = await h.owner.query("select snapshot from core.analysis_profiles where site_id = $1 order by version desc limit 1", [sk.siteId]);
    assert.ok(profile.rows[0].snapshot.siteHosts.includes(blog));
    assert.equal((await h.post("/internal/site-settings/hosts/add", { userId: owner, siteId: sk.siteId, host: blog })).body.error.code, "host_exists");
    assert.equal((await h.post("/internal/site-settings/hosts/add", { userId: owner, siteId: sk.siteId, host: `other-${h.run}.test` })).body.error.code, "host_taken");
    assert.equal((await h.post("/internal/site-settings/hosts/archive", { userId: owner, siteId: sk.siteId, host: sk.host })).body.error.code, "primary_host");
    const archived = await h.ok("/internal/site-settings/hosts/archive", { userId: owner, siteId: sk.siteId, host: blog });
    assert.equal(archived.hosts.some((x: { host: string }) => x.host === blog), false);
    // Archived hosts come back.
    await h.ok("/internal/site-settings/hosts/add", { userId: owner, siteId: sk.siteId, host: blog });
  });

  test("a new primary host re-keys the pages exactly as url_norm@1 now keys them, and back", async () => {
    const www = `www.${sk.host}`;
    const before = await h.owner.query<{ page_id: string; path: string }>("select page_id, path from core.pages where site_id = $1 and host = $2 order by page_id", [sk.siteId, sk.host]);
    assert.ok(before.rows.length > 1);
    const changed = await h.ok("/internal/site-settings/hosts/primary", { userId: owner, siteId: sk.siteId, host: www });
    assert.deepEqual([changed.previousHost, changed.rekeyed], [sk.host, before.rows.length]);
    assert.deepEqual(changed.settings.hosts.slice(0, 2), [
      { host: www, isPrimary: true, mergeIntoPrimary: false },
      { host: sk.host, isPrimary: false, mergeIntoPrimary: true },
    ]);
    const rules = (await inTenant({ organizationIds: [], clientIds: [sk.clientId] }, (tx) => siteRules(tx, sk.siteId)))!;
    const after = await h.owner.query<{ page_id: string; url_key: string; url_hash: Buffer; host: string; path: string }>(
      "select page_id, url_key, url_hash, host, path from core.pages where site_id = $1 and page_id = any($2) order by page_id",
      [sk.siteId, before.rows.map((r) => r.page_id)],
    );
    for (const page of after.rows) {
      // The same URL, on either host, normalizes to the stored key and hash.
      for (const host of [sk.host, www]) {
        const n = normalizeUrl(`https://${host}${page.path}`, rules);
        assert.equal(n.key, page.url_key);
        assert.ok(n.hash.equals(page.url_hash), `hash of ${page.url_key}`);
      }
      assert.equal(page.host, www);
    }
    // The page is found again, not made again.
    const found = await h.ok("/internal/pages/upsert", { userId: owner, siteId: sk.siteId, url: `https://${sk.host}${before.rows[0]!.path}` });
    assert.deepEqual([found.created, found.page.id], [false, before.rows[0]!.page_id]);
    // The site's URL segment is the new host.
    assert.equal((await h.ok("/internal/sites/get", { userId: owner, host: www })).site.primaryHost, www);

    const back = await h.ok("/internal/site-settings/hosts/primary", { userId: owner, siteId: sk.siteId, host: sk.host });
    assert.equal(back.rekeyed, before.rows.length);
    const restored = await h.owner.query("select page_id from core.pages where site_id = $1 and host = $2 order by page_id", [sk.siteId, sk.host]);
    assert.deepEqual(restored.rows.map((r) => r.page_id), before.rows.map((r) => r.page_id));
  });

  test("when both hosts already have the same page, nothing changes", async () => {
    const blog = `blog.${sk.host}`;
    await h.ok("/internal/pages/upsert", { userId: owner, siteId: sk.siteId, url: `https://${blog}/agencies` });
    const before = await h.owner.query("select page_id, url_key from core.pages where site_id = $1 order by page_id", [sk.siteId]);
    const refused = await h.post("/internal/site-settings/hosts/primary", { userId: owner, siteId: sk.siteId, host: blog });
    assert.deepEqual([refused.status, refused.body.error.code], [409, "pages_conflict"]);
    assert.match(refused.body.error.message, /^1 page exist/);
    assert.deepEqual((await h.owner.query("select page_id, url_key from core.pages where site_id = $1 order by page_id", [sk.siteId])).rows, before.rows);
    const settings = await h.ok("/internal/site-settings", { userId: owner, siteId: sk.siteId });
    assert.equal(settings.hosts.find((x: { isPrimary: boolean }) => x.isPrimary).host, sk.host);
    assert.equal((await h.post("/internal/site-settings/hosts/primary", { userId: owner, siteId: sk.siteId, host: `nope-${h.run}.test` })).status, 404);
  });
});

test("every answer fits the UI's types", () => {
  const { file, diagnostics } = compileAgainstUi(answers);
  assert.deepEqual(diagnostics, [], `JSON that doesn't fit lib/data/types.ts (${file})`);
});
