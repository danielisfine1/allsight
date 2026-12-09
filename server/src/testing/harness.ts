// What the database tests and the smoke script share: the server's request
// handler on an ephemeral port, users made as the owner, and the walking
// skeleton's path end to end (connect Cloudflare, backfill, set up the brand,
// run a prompt, log a decision), with the queue drained in this process.
//
// fixtureEnvironment() points the vault and object storage at a fresh
// temporary directory and gives runs placeholder provider keys, so tests never
// touch the workspace's key file or blobs. Call it before anything reads them.

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { handle } from "../app.ts";
import { ownerDatabase } from "../config.ts";
import { drain, setQueuePrefix } from "../jobs/boss.ts";
import { handlers } from "../jobs/handlers.ts";
import { setVerification } from "../ingest/verification.ts";
import { setTransports, type Transports } from "../providers.ts";
import { FIXTURE_TOKEN, FIXTURE_ZONE_ID, fakeAnthropic, fakeCloudflare, fakeOpenAi, fakePerplexity } from "./fixtures.ts";

export type Reply = { status: number; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A temporary key file and blob directory, and placeholder secrets, for this process. */
export function fixtureEnvironment(options: { openaiKey?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "gatekeeper-test-"));
  const kek = join(dir, "credentials.kek");
  writeFileSync(kek, `1 ${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
  process.env.CREDENTIALS_KEK_FILE = kek;
  process.env.BLOB_DIR = join(dir, "blobs");
  process.env.SERVER_INTERNAL_TOKEN ||= randomUUID();
  if (options.openaiKey ?? true) {
    process.env.OPENAI_API_KEY = "sk-fixture-not-a-real-key";
    process.env.ANTHROPIC_API_KEY = "sk-ant-fixture-not-a-real-key";
    process.env.PERPLEXITY_API_KEY = "pplx-fixture-not-a-real-key";
  }
  // This process's own queues: no worker or other test file runs its jobs.
  setQueuePrefix(`t${randomUUID().slice(0, 8)}.`);
  // No range files or DNS from tests: every crawler stays unverified unless a test says otherwise.
  setVerification({});
  return dir;
}

export type Harness = {
  owner: pg.Client;
  post(path: string, body: Record<string, unknown>): Promise<Reply>;
  ok(path: string, body: Record<string, unknown>): Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  newUser(label: string): Promise<string>;
  /** A short random tag for names and hosts. */
  run: string;
  close(): Promise<void>;
};

export async function startHarness(): Promise<Harness> {
  const owner = new pg.Client(ownerDatabase());
  await owner.connect();
  const server: Server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run = randomUUID().slice(0, 8);

  const post = async (path: string, body: Record<string, unknown>): Promise<Reply> => {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": process.env.SERVER_INTERNAL_TOKEN! },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return {
    owner,
    post,
    async ok(path, body) {
      const reply = await post(path, body);
      assert.equal(reply.status, 200, `${path}: ${JSON.stringify(reply.body)}`);
      return reply.body;
    },
    async newUser(label) {
      const { rows } = await owner.query<{ id: string }>(`insert into auth."user" (name, email) values ($1, $2) returning id`, [
        `Test ${label}`,
        `test-${label}-${run}@test.invalid`,
      ]);
      return rows[0]!.id;
    },
    run,
    async close() {
      await owner.query(`delete from auth."user" where email like $1`, [`test-%-${run}@test.invalid`]).catch(() => undefined);
      await owner.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Runs every queued job in this process until the queues are idle. */
export const runJobs = () => drain(handlers);

export type Skeleton = {
  host: string;
  organizationId: string;
  clientId: string;
  siteId: string;
  connectionId: string;
  runBatchId: string;
  decisionId: string;
};

/**
 * The walking skeleton on fixtures, as the smoke script runs it: an
 * organization and site for `host`, Cloudflare connected and backfilled, the
 * brand and competitors set, one prompt run, one decision logged.
 */
export type SkeletonOptions = {
  samples?: number;
  /** Real providers instead of the fixtures (the smoke script with keys): a transport left undefined is fetch. */
  transports?: Transports;
  /** The Cloudflare token and zone; the fixture's by default. */
  cloudflare?: { token: string; zoneId: string };
  brand?: string;
  prompt?: string;
  log?: (line: string) => void;
};

export async function walkingSkeleton(h: Harness, userId: string, host: string, options: SkeletonOptions = {}): Promise<Skeleton> {
  const say = options.log ?? (() => {});
  setTransports(options.transports ?? { cloudflare: fakeCloudflare(host), openai: fakeOpenAi(host), anthropic: fakeAnthropic(host), perplexity: fakePerplexity(host) });
  const cloudflare = options.cloudflare ?? { token: FIXTURE_TOKEN, zoneId: FIXTURE_ZONE_ID };
  const slug = `t-${host.replace(/[^a-z0-9]+/g, "-").slice(0, 30).replace(/-+$/, "")}-${h.run.slice(0, 6)}`;
  const { organization, client } = await h.ok("/internal/orgs/create", { userId, name: `Skeleton ${host}`, slug, timezone: "Europe/Madrid" });
  const { site } = await h.ok("/internal/sites/create", { userId, clientId: client.id, primaryHost: host, name: options.brand ?? "Tallyboard" });
  say(`organization ${organization.slug}, site ${host} (${site.id})`);

  const created = await h.ok("/internal/connections/cloudflare/create", { userId, siteId: site.id, token: cloudflare.token });
  say(`token verified: ${created.zones.length} zone(s), suggested ${created.suggestedZoneId}`);
  if (!options.cloudflare) assert.equal(created.suggestedZoneId, FIXTURE_ZONE_ID);
  await h.ok("/internal/connections/cloudflare/attach-zone", { userId, connectionId: created.connection.id, zoneId: cloudflare.zoneId });
  await runJobs();
  say("backfill done");

  const brand = options.brand ?? "Tallyboard";
  await h.ok("/internal/sites/profile/save", {
    userId,
    siteId: site.id,
    brands: [{ name: brand, ...(options.brand ? {} : { aliases: ["Tally Board"] }), domains: [host] }],
    competitors: options.brand
      ? []
      : [
          { name: "Asana", domains: ["asana.com"] },
          { name: "Monday.com", aliases: [{ text: "monday", ambiguous: true }], domains: ["monday.com"] },
        ],
  });
  const { prompt } = await h.ok("/internal/prompts/create", {
    userId,
    siteId: site.id,
    text: options.prompt ?? "What are the best project management tools for small agencies?",
  });
  const { batch } = await h.ok("/internal/prompts/run-now", { userId, siteId: site.id, promptIds: [prompt.id], samples: options.samples ?? 1 });
  await runJobs();
  say("prompt run done");

  const { decision } = await h.ok("/internal/decisions/create", {
    userId,
    siteId: site.id,
    title: "Added FAQ schema to /agencies",
    category: "structured_data",
    occurredAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
    urls: ["/agencies"],
    platforms: ["openai"],
    prompts: [prompt.id],
    expectedOutcome: { metric: "citation_rate", direction: "increase", horizonDays: 28 },
  });
  return { host, organizationId: organization.id, clientId: client.id, siteId: site.id, connectionId: created.connection.id, runBatchId: batch.id, decisionId: decision.id };
}
