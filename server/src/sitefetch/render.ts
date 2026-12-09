// Rendering a page the way a browser does, to compare with the HTML the
// server sends ("readable without JavaScript", D21). The worker drives a
// headless Chrome over the DevTools protocol (CDP) with Node's own WebSocket,
// so there is no npm dependency; the browser runs in its own container
// (chromedp/headless-shell, deploy/compose.yml `renderer`, RENDERER_URL), not
// in the app's, so a page it renders can't reach the app's loopback ports,
// and it gets its own memory limit.
//
// Why a separate container and not Playwright in the worker: the
// chromedp/headless-shell image is about 157 MB compressed and one tab with
// images, fonts and stylesheets refused uses roughly 150–250 MB of RAM;
// Playwright's Chromium would add ~400 MB to the app image and run next to
// the api, web app and collector. Without a renderer the score says it
// judged from the raw HTML only.
//
// Every request the page makes is paused and checked before it goes out:
// http(s) to public addresses only (outbound.ts, the same rule as calls to
// hosts users typed), at most MAX_REQUESTS a page, no images, media, fonts or
// stylesheets (the text doesn't need them, and the site is spared the load),
// no WebSockets. One page at a time; each render gets a fresh browser context
// (no cookies carried over) that is thrown away afterwards. The user agent is
// AllSight's own, never an AI crawler's.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { assertPublicHost, OutboundError } from "../outbound.ts";

export type RenderResult = {
  /** The main document's status; null when it never answered. */
  status: number | null;
  finalUrl: string;
  /** The DOM after scripts ran, serialised (document.documentElement.outerHTML). */
  html: string;
  error: string | null;
  /** Requests the page made, and how many of them were refused (assets or non-public addresses). */
  requests: number;
  blocked: number;
  durationMs: number;
};

export type Renderer = { render(url: string, options: { userAgent: string; timeoutMs?: number }): Promise<RenderResult> };

const MAX_REQUESTS = 150;
const MAX_HTML = 5 * 1024 * 1024;
const SKIPPED_TYPES = new Set(["Image", "Media", "Font", "Stylesheet", "Manifest", "TextTrack", "Ping", "CSPViolationReport"]);

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string }; sessionId?: string };

/** One DevTools connection: commands with replies, events by method. */
class Cdp {
  private socket: WebSocket;
  private next = 1;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private listeners: Array<(m: Message) => void> = [];
  readonly opened: Promise<void>;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve(), { once: true });
      this.socket.addEventListener("error", () => reject(new Error("Couldn't connect to the renderer.")), { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== undefined) {
        const waiting = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) waiting?.reject(new Error(message.error.message));
        else waiting?.resolve(message.result ?? {});
        return;
      }
      for (const listener of this.listeners) listener(message);
    });
    this.socket.addEventListener("close", () => {
      for (const waiting of this.pending.values()) waiting.reject(new Error("The renderer closed the connection."));
      this.pending.clear();
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(listener: (m: Message) => void) {
    this.listeners.push(listener);
  }

  close() {
    this.socket.close();
  }
}

/**
 * The browser's DevTools WebSocket. Chrome answers /json/version only for a
 * Host header that is an IP address or localhost, so a container name
 * (renderer:9222) is resolved first.
 */
async function browserSocket(endpoint: string): Promise<string> {
  const base = new URL(endpoint);
  const host = isIP(base.hostname) || base.hostname === "localhost" ? base.hostname : (await lookup(base.hostname)).address;
  const origin = `http://${isIP(host) === 6 ? `[${host}]` : host}:${base.port || "9222"}`;
  const res = await fetch(`${origin}/json/version`, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`The renderer answered ${res.status}.`);
  const { webSocketDebuggerUrl } = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!webSocketDebuggerUrl) throw new Error("The renderer gave no DevTools address.");
  const ws = new URL(webSocketDebuggerUrl);
  return `ws://${new URL(origin).host}${ws.pathname}`;
}

let queue: Promise<unknown> = Promise.resolve();

/** A renderer that drives the headless Chrome at endpoint (RENDERER_URL). One page at a time. */
export function cdpRenderer(endpoint: string): Renderer {
  return {
    render(url, options) {
      const run = queue.then(() => renderOnce(endpoint, url, options.userAgent, options.timeoutMs ?? 20_000));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

async function renderOnce(endpoint: string, url: string, userAgent: string, timeoutMs: number): Promise<RenderResult> {
  const started = performance.now();
  const result: RenderResult = { status: null, finalUrl: url, html: "", error: null, requests: 0, blocked: 0, durationMs: 0 };
  let cdp: Cdp | null = null;
  let context: string | null = null;
  const publicHosts = new Map<string, Promise<boolean>>();
  const isPublic = (host: string) => {
    let known = publicHosts.get(host);
    if (!known) {
      known = assertPublicHost(host).then(
        () => true,
        (err) => {
          if (err instanceof OutboundError) return false;
          throw err;
        },
      );
      publicHosts.set(host, known);
    }
    return known;
  };
  try {
    await assertPublicHost(new URL(url).hostname);
    cdp = new Cdp(await browserSocket(endpoint));
    await cdp.opened;
    const client = cdp;
    context = String((await client.send("Target.createBrowserContext", { disposeOnDetach: true })).browserContextId);
    const { targetId } = await client.send("Target.createTarget", { url: "about:blank", browserContextId: context });
    const sessionId = String((await client.send("Target.attachToTarget", { targetId, flatten: true })).sessionId);
    const send = (method: string, params: Record<string, unknown> = {}) => client.send(method, params, sessionId);

    // Document responses by request id: the main one's id is the navigation's loaderId, which can arrive first.
    const documents = new Map<string, { status: number; url: string }>();
    // networkIdle per loader: the blank page the target opens with has its own, which must not count.
    const idleLoaders = new Set<string>();
    let waitingFor: string | null = null;
    let settled: () => void = () => {};
    const idle = new Promise<void>((resolve) => (settled = resolve));
    client.on((m) => {
      if (m.sessionId !== sessionId || !m.params) return;
      const p = m.params;
      if (m.method === "Fetch.requestPaused") {
        void (async () => {
          const requestId = p.requestId as string;
          const request = p.request as { url: string };
          result.requests++;
          let allow = false;
          try {
            const target = new URL(request.url);
            allow =
              /^https?:$/.test(target.protocol) &&
              !SKIPPED_TYPES.has(String(p.resourceType)) &&
              result.requests <= MAX_REQUESTS &&
              (await isPublic(target.hostname));
          } catch {
            allow = false;
          }
          if (!allow) result.blocked++;
          await send(allow ? "Fetch.continueRequest" : "Fetch.failRequest", allow ? { requestId } : { requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
        })();
      } else if (m.method === "Network.responseReceived" && p.type === "Document") {
        documents.set(String(p.requestId), p.response as { status: number; url: string });
      } else if (m.method === "Page.lifecycleEvent" && p.name === "networkIdle") {
        idleLoaders.add(String(p.loaderId));
        if (waitingFor && idleLoaders.has(waitingFor)) settled();
      }
    });

    await send("Network.enable");
    await send("Network.setUserAgentOverride", { userAgent });
    await send("Network.setBlockedURLs", { urls: ["ws://*", "wss://*"] });
    await send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
    await send("Page.enable");
    await send("Page.setLifecycleEventsEnabled", { enabled: true });
    const navigated = await send("Page.navigate", { url });
    if (navigated.errorText) throw new Error(`The page didn't load: ${String(navigated.errorText)}.`);
    waitingFor = String(navigated.loaderId);
    if (idleLoaders.has(waitingFor)) settled();
    const left = Math.max(1_000, timeoutMs - (performance.now() - started));
    await Promise.race([idle, new Promise((resolve) => setTimeout(resolve, left))]);
    const evaluated = await send("Runtime.evaluate", { expression: "document.documentElement ? document.documentElement.outerHTML : ''", returnByValue: true });
    const html = String((evaluated.result as { value?: unknown } | undefined)?.value ?? "");
    const main = documents.get(String(navigated.loaderId));
    if (main) {
      result.status = main.status;
      result.finalUrl = main.url;
    }
    result.html = html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html;
  } catch (err) {
    result.error = err instanceof Error ? err.message.slice(0, 300) : "The renderer failed.";
  } finally {
    if (cdp && context) await cdp.send("Target.disposeBrowserContext", { browserContextId: context }).catch(() => undefined);
    cdp?.close();
    result.durationMs = Math.round(performance.now() - started);
  }
  return result;
}
