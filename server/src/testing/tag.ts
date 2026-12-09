// What the tag tests and the leak suite share (W5-H): a collector on an
// ephemeral port whose tag counts can be flushed on demand, tag v1 batches,
// and a site's tag with an AI-referred visit, a key event, a verification test
// and someone else's page views, processed by the worker's jobs.

import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { collectorHandler, type CollectorOptions } from "../collector/app.ts";
import { clearTagCache } from "../tag/ids.ts";
import { runJobs } from "./harness.ts";

export type TagCollector = { url: string; flush(): Promise<void>; close(): Promise<void> };

export async function startTagCollector(options: CollectorOptions = {}): Promise<TagCollector> {
  const handler = collectorHandler(options);
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    flush: () => handler.flushTag(),
    close: async () => {
      await handler.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export const SAFARI_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
export const FIREFOX_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:142.0) Gecko/20100101 Firefox/142.0";
export const EDGE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0";

type Ev = Record<string, unknown>;

export const pageview = (host: string, overrides: Ev = {}): Ev => ({ id: randomUUID(), type: "pageview", at: Date.now(), host, path: "/", ...overrides });
export const keyEvent = (host: string, name: string, overrides: Ev = {}): Ev => ({ id: randomUUID(), type: "event", at: Date.now(), host, path: "/", name, ...overrides });
export const testHit = (host: string, code: string, overrides: Ev = {}): Ev => ({ id: randomUUID(), type: "test", at: Date.now(), host, path: "/", code, ...overrides });

export const tagBatch = (tag: string, events: Ev[], overrides: Ev = {}) => ({
  v: 1,
  tag,
  tv: "1.0.0",
  sent: Date.now(),
  mode: "cookieless",
  consent: "none",
  events,
  ...overrides,
});

export type TagSent = { status: number; body: any; headers: Headers }; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function postTag(url: string, body: unknown, headers: Record<string, string> = {}): Promise<TagSent> {
  const res = await fetch(`${url}/v1/tag`, {
    method: "POST",
    headers: { "content-type": "text/plain", "user-agent": FIREFOX_UA, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

/**
 * A site's tracking tag, as the leak suite needs it: the tag, one visit from
 * ChatGPT (landing, a second page, a key event), a verification test, and a
 * page view from elsewhere (counted, never stored), through a collector and
 * the worker's jobs, so every tag table holds the site's rows.
 */
export async function tagSkeleton(
  h: { ok(path: string, body: Record<string, unknown>): Promise<any> }, // eslint-disable-line @typescript-eslint/no-explicit-any
  userId: string,
  site: { siteId: string; host: string },
): Promise<{ tagId: string }> {
  const setup = await h.ok("/internal/tag/create", { userId, siteId: site.siteId });
  const tagId: string = setup.install.tagId;
  clearTagCache();
  const collector = await startTagCollector();
  try {
    const origin = { origin: `https://${site.host}` };
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/pricing", ref: "https://chatgpt.com", utm: "chatgpt.com" })]), origin);
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { path: "/contact", ref: `https://${site.host}` }), keyEvent(site.host, "book_demo")]), origin);
    await postTag(collector.url, tagBatch(tagId, [testHit(site.host, "LeakTest01")]), origin);
    await postTag(collector.url, tagBatch(tagId, [pageview(site.host, { ref: "https://www.google.com" })]), { ...origin, "user-agent": EDGE_UA });
    await collector.flush();
    await runJobs();
    return { tagId };
  } finally {
    await collector.close();
  }
}
