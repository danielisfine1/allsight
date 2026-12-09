// OAuth for the MCP server (oauth.ts), end to end against the workspace's
// Postgres: discovery, registration, the consent's code, PKCE, the token
// exchange, an MCP session on the access token, refresh rotation, replays
// that revoke, read-only grants, revocation and the account page's list.
// Run: npm run test -w server

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import pg from "pg";
import { handle } from "../app.ts";
import { ownerDatabase } from "../config.ts";
import { closeDb } from "../db.ts";
import { stopJobs } from "../jobs/boss.ts";
import { deleteOrganizations } from "../testing/cleanup.ts";
import { fixtureEnvironment } from "../testing/harness.ts";
import { redirectAllowed } from "./oauth.ts";

fixtureEnvironment();

const run = randomUUID().slice(0, 8);
const owner = new pg.Client(ownerDatabase());
let server: Server;
let base = "";
let user = "";
let org = "";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

async function internal(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-token": process.env.SERVER_INTERNAL_TOKEN! },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

async function registerClient(extra: Record<string, unknown> = {}) {
  const r = await internal("/internal/oauth/register", { metadata: { client_name: "Claude", redirect_uris: [REDIRECT], ...extra } });
  assert.equal(r.body.oauth.status, 201, JSON.stringify(r.body));
  return r.body.oauth.body as { client_id: string; client_secret?: string };
}

const token = (form: Record<string, string>, authorization = "") => internal("/internal/oauth/token", { form: new URLSearchParams(form).toString(), authorization }).then((r) => r.body.oauth);

/** Register, approve and exchange: the tokens an assistant ends up with. */
async function connectApp(readOnly = false) {
  const client = await registerClient();
  const { verifier, challenge } = pkce();
  const approved = await internal("/internal/oauth/approve", { userId: user, clientId: client.client_id, redirectUri: REDIRECT, codeChallenge: challenge, readOnly });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const reply = await token({ grant_type: "authorization_code", code: approved.body.code, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return { client, code: approved.body.code as string, verifier, tokens: reply.body as { access_token: string; refresh_token: string; scope: string } };
}

async function mcpTools(bearer: string) {
  const client = new Client({ name: "oauth-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${bearer}` } } }));
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    const sites = await client.callTool({ name: "list_sites", arguments: {} });
    return { tools, sites };
  } finally {
    await client.close();
  }
}

before(async () => {
  await owner.connect();
  server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { rows } = await owner.query<{ id: string }>(`insert into auth."user" (name, email) values ('OAuth test', $1) returning id`, [`oauth-${run}@test.invalid`]);
  user = rows[0]!.id;
  org = (await internal("/internal/orgs/create", { userId: user, name: "OAuth test", slug: `oauth-${run}` })).body.organization.id;
});

after(async () => {
  try {
    await deleteOrganizations(owner, [org].filter(Boolean));
    await owner.query(`delete from auth."user" where email = $1`, [`oauth-${run}@test.invalid`]);
    await owner.query(`delete from access.oauth_clients c where not exists (select from access.oauth_grants g where g.app_id = c.app_id) and client_name in ('Claude', 'Confidential')`);
  } finally {
    await owner.end();
    server.close();
    await stopJobs({ timeout: 5000 });
    await closeDb();
  }
});

describe("discovery", () => {
  test("/mcp's 401 names the resource metadata, which names the issuer", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
    const challenge = res.headers.get("www-authenticate")!;
    const url = /resource_metadata="([^"]+)"/.exec(challenge)![1]!;
    assert.match(url, /\/\.well-known\/oauth-protected-resource\/mcp$/);
    const prm = (await (await fetch(`${base}${new URL(url).pathname}`)).json()) as { resource: string; authorization_servers: string[] };
    assert.match(prm.resource, /\/mcp$/);
    const { authorizationServer } = (await internal("/internal/oauth/metadata", {})).body;
    assert.deepEqual(prm.authorization_servers, [authorizationServer.issuer]);
    assert.deepEqual(authorizationServer.code_challenge_methods_supported, ["S256"]);
  });
});

describe("registration", () => {
  test("redirect URIs: https, loopback http and app schemes; not other http, javascript or fragments", () => {
    for (const ok of [REDIRECT, "https://chatgpt.com/connector_platform_oauth_redirect", "http://localhost:33418/callback", "http://127.0.0.1:5000/cb", "cursor://anysphere.cursor-mcp/oauth/callback"]) assert.ok(redirectAllowed(ok), ok);
    for (const bad of ["http://evil.example.com/cb", "javascript:alert(1)", "https://a.example/cb#x", "data:text/html,hi", "not a url"]) assert.ok(!redirectAllowed(bad), bad);
  });

  test("refuses a bad redirect URI and unsupported grants", async () => {
    let r = await internal("/internal/oauth/register", { metadata: { redirect_uris: ["http://evil.example.com/cb"] } });
    assert.equal(r.body.oauth.body.error, "invalid_redirect_uri");
    r = await internal("/internal/oauth/register", { metadata: { redirect_uris: [REDIRECT], grant_types: ["client_credentials"] } });
    assert.equal(r.body.oauth.body.error, "invalid_client_metadata");
  });

  test("the consent check refuses unknown apps and unregistered redirects", async () => {
    const client = await registerClient();
    assert.equal((await internal("/internal/oauth/check", { clientId: "allsight_client_nope" })).status, 400);
    assert.equal((await internal("/internal/oauth/check", { clientId: client.client_id, redirectUri: "https://evil.example.com/cb" })).body.error.code, "invalid_redirect_uri");
    const ok = await internal("/internal/oauth/check", { clientId: client.client_id, resource: "https://elsewhere.example.com/mcp" });
    assert.equal(ok.body.redirectUri, REDIRECT, "one registered URI stands in for a missing one");
    assert.equal(ok.body.resourceOk, false);
  });
});

describe("the flow", () => {
  test("code → tokens → MCP as the user, with log_decision", async () => {
    const { tokens } = await connectApp();
    assert.equal(tokens.scope, "read write");
    const { tools, sites } = await mcpTools(tokens.access_token);
    assert.ok(tools.includes("log_decision"));
    assert.ok(!sites.isError);
  });

  test("a read-only grant gets no log_decision", async () => {
    const { tokens } = await connectApp(true);
    assert.equal(tokens.scope, "read");
    assert.ok(!(await mcpTools(tokens.access_token)).tools.includes("log_decision"));
  });

  test("PKCE: a wrong verifier is refused", async () => {
    const client = await registerClient();
    const { challenge } = pkce();
    const { code } = (await internal("/internal/oauth/approve", { userId: user, clientId: client.client_id, redirectUri: REDIRECT, codeChallenge: challenge })).body;
    const reply = await token({ grant_type: "authorization_code", code, code_verifier: pkce().verifier, client_id: client.client_id });
    assert.equal(reply.body.error, "invalid_grant");
  });

  test("a code used twice revokes what it gave", async () => {
    const { client, code, verifier, tokens } = await connectApp();
    const again = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: client.client_id });
    assert.equal(again.body.error, "invalid_grant");
    assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" }, body: "{}" })).status, 401);
  });

  test("refresh rotates; an old refresh token is refused", async () => {
    const { client, tokens } = await connectApp();
    const fresh = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(fresh.status, 200);
    assert.notEqual(fresh.body.refresh_token, tokens.refresh_token);
    const replay = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(replay.body.error, "invalid_grant");
    // Within the retry grace the grant survives.
    assert.ok((await mcpTools(fresh.body.access_token)).tools.length > 0);
  });

  test("another app can't use the tokens", async () => {
    const { tokens } = await connectApp();
    const other = await registerClient();
    const reply = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: other.client_id });
    assert.equal(reply.body.error, "invalid_grant");
  });

  test("a confidential client must send its secret", async () => {
    const client = await registerClient({ client_name: "Confidential", token_endpoint_auth_method: "client_secret_basic" });
    assert.ok(client.client_secret);
    const { verifier, challenge } = pkce();
    const { code } = (await internal("/internal/oauth/approve", { userId: user, clientId: client.client_id, redirectUri: REDIRECT, codeChallenge: challenge })).body;
    const form = { grant_type: "authorization_code", code, code_verifier: verifier };
    assert.equal((await token({ ...form, client_id: client.client_id })).body.error, "invalid_client");
    const basic = `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}`;
    assert.equal((await token(form, basic)).status, 200);
  });

  test("the account page lists the app and disconnecting it stops its tokens", async () => {
    const { tokens } = await connectApp();
    const { grants } = (await internal("/internal/oauth/grants/list", { userId: user })).body;
    assert.ok(grants.length > 0);
    for (const g of grants) assert.equal((await internal("/internal/oauth/grants/revoke", { userId: user, grantId: g.id })).status, 200);
    assert.deepEqual((await internal("/internal/oauth/grants/list", { userId: user })).body.grants, []);
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
  });
});
