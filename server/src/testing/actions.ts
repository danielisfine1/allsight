// Cloudflare actions for the tests and the leak suite: a site connected to
// the in-memory zone (cloudflare-rules.ts), and, for the leak suite, one of
// everything the actions write (allow / block turned on, a block applied with
// its decision, a request, the zone's rules read, audit rows).

import { currentTransports, setTransports } from "../providers.ts";
import { fakeCloudflareRules, type FakeRules, type FakeRulesOptions } from "./cloudflare-rules.ts";
import { FIXTURE_TOKEN, FIXTURE_ZONE_ID } from "./fixtures.ts";

type Ok = (path: string, body: Record<string, unknown>) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Points Cloudflare at a fresh in-memory zone serving `host`; returns it and how to put the old transports back. */
export function pointAtFakeZone(host: string, options: FakeRulesOptions = {}): { zone: FakeRules; restore: () => void } {
  const before = currentTransports();
  const zone = fakeCloudflareRules(host, options);
  setTransports({ ...before, cloudflare: zone.fetch });
  return { zone, restore: () => setTransports(before) };
}

/** Connects a site to the fixture zone (its 31-day backfill queued, not run). */
export async function connectCloudflare(h: { ok: Ok }, userId: string, siteId: string): Promise<string> {
  const created = await h.ok("/internal/connections/cloudflare/create", { userId, siteId, token: FIXTURE_TOKEN });
  await h.ok("/internal/connections/cloudflare/attach-zone", { userId, connectionId: created.connection.id, zoneId: FIXTURE_ZONE_ID });
  return created.connection.id as string;
}

/** On a site already connected to Cloudflare: actions on, GPTBot blocked, a request open. */
export async function actionsSkeleton(h: { ok: Ok }, userId: string, site: { siteId: string; host: string }): Promise<{ actionId: string; requestId: string; decisionId: string }> {
  const { restore } = pointAtFakeZone(site.host);
  try {
    await h.ok("/internal/actions/enable", { userId, siteId: site.siteId });
    const change = { crawlerId: "openai.gptbot", effect: "block", scope: { kind: "site" } };
    const preview = await h.ok("/internal/actions/preview", { userId, siteId: site.siteId, change });
    const action = await h.ok("/internal/actions/apply", { userId, siteId: site.siteId, change, hash: preview.hash, idempotencyKey: `skeleton-${site.siteId}` });
    const request = await h.ok("/internal/actions/request", { userId, siteId: site.siteId, change: { crawlerId: "anthropic.claudebot", effect: "allow", scope: { kind: "site" } }, note: "Seeded" });
    return { actionId: action.id, requestId: request.id, decisionId: action.decisionId };
  } finally {
    restore();
  }
}
