// Platform admins (PLATFORM_ADMIN_USER_IDS, tenant.ts): they read every
// organization and client as a viewer, can't change what isn't theirs, and
// nobody else gains anything. Run: npm run test -w server

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { ownerDatabase } from "./config.ts";
import { closeDb } from "./db.ts";
import { createOrganization } from "./routes/orgs.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { fixtureEnvironment } from "./testing/harness.ts";
import { EDIT, loadAccess, READ, withTenant } from "./tenant.ts";

fixtureEnvironment();

const run = randomUUID().slice(0, 8);
const owner = new pg.Client(ownerDatabase());
let member = "";
let admin = "";
let stranger = "";
let org = "";
let client = "";

const user = async (label: string) =>
  (await owner.query<{ id: string }>(`insert into auth."user" (name, email) values ($1, $2) returning id`, [label, `padmin-${label}-${run}@test.invalid`])).rows[0]!.id;

before(async () => {
  await owner.connect();
  member = await user("member");
  admin = await user("admin");
  stranger = await user("stranger");
  const created = (await createOrganization({ userId: member, name: "Admin test", slug: `padmin-${run}` })) as { organization: { id: string }; client: { id: string } };
  org = created.organization.id;
  client = created.client.id;
  process.env.PLATFORM_ADMIN_USER_IDS = ` ${randomUUID()}, ${admin.toUpperCase()} `;
});

after(async () => {
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  try {
    await deleteOrganizations(owner, [org]);
    await owner.query(`delete from auth."user" where email like $1`, [`padmin-%-${run}@test.invalid`]);
  } finally {
    await owner.end();
    await closeDb();
  }
});

test("an admin sees every organization and client as a viewer", async () => {
  const access = await loadAccess(admin);
  assert.equal(access.organizations.get(org), "viewer");
  assert.equal(access.clients.get(client)?.role, "viewer");
  const name = await withTenant(admin, { clientId: client, roles: READ }, async (tx) => (await tx.query<{ name: string }>("select name from core.clients where client_id = $1", [client])).rows[0]?.name);
  assert.ok(name, "the admin reads the client's row under RLS");
});

test("an admin can't change another tenant's data", async () => {
  await assert.rejects(withTenant(admin, { clientId: client, roles: EDIT }, async () => {}), /viewer role/);
});

test("the owner keeps their role, and others see nothing", async () => {
  assert.equal((await loadAccess(member)).organizations.get(org), "owner");
  const access = await loadAccess(stranger);
  assert.equal(access.organizations.size + access.clients.size, 0);
});
