// The tag script itself (tag/src/tag.js), run in a sandbox with a fake page:
// what it sends in cookieless mode (path only, the referrer's origin,
// utm_source and nothing else of the query), that it reads no cookie and
// writes nothing to the device, the consent signals (its own command, Google
// Consent Mode, IAB TCF), Global Privacy Control and the visitor's opt-out,
// single-page navigation, key events by command and by click, the "Verify"
// test hit, and that a failing network never reaches the page. Also that the
// committed build (tag/dist/tag.js) matches the source.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import vm from "node:vm";
import { REPO_ROOT } from "../config.ts";
import { parseTagBatch } from "./contract.ts";

const SOURCE = readFileSync(`${REPO_ROOT}tag/src/tag.js`, "utf8");
const TAG = "as_tag_AbCdEfGh12345678";

type Page = {
  href?: string;
  referrer?: string;
  attrs?: Record<string, string>;
  gpc?: boolean;
  storage?: Record<string, string>;
  dataLayer?: unknown[];
  tcf?: (cmd: string, version: number, cb: (data: unknown, ok: boolean) => void) => void;
  prerendering?: boolean;
  failingFetch?: boolean;
  before?: string;
};

function load(page: Page = {}) {
  const sent: Array<{ url: string; body: any; init: any }> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const on = (type: string, fn: (e: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  const fire = (type: string, e: unknown = {}) => (listeners.get(type) ?? []).forEach((fn) => fn(e));
  const intervals: Array<() => void> = [];
  const touched: string[] = [];
  let url = new URL(page.href ?? "https://www.example.com/pricing?utm_source=chatgpt.com&email=a%40b.c#top");
  const location = {
    get href() { return url.href; },
    get protocol() { return url.protocol; },
    get hostname() { return url.hostname; },
    get pathname() { return url.pathname; },
    get search() { return url.search; },
    get origin() { return url.origin; },
  };
  const storage = { ...page.storage };
  const window: Record<string, unknown> = {
    fetch: (to: string, init: { body: string }) => {
      if (page.failingFetch) throw new Error("network down");
      sent.push({ url: to, body: JSON.parse(init.body), init });
      return Promise.resolve({});
    },
    crypto: globalThis.crypto,
    localStorage: {
      getItem: (k: string) => (touched.push(`get ${k}`), storage[k] ?? null),
      setItem: (k: string, v: string) => (touched.push(`set ${k}`), (storage[k] = v)),
    },
    addEventListener: on,
    ...(page.dataLayer ? { dataLayer: page.dataLayer } : {}),
    ...(page.tcf ? { __tcfapi: page.tcf } : {}),
  };
  const document = {
    currentScript: { src: "https://allsight.test/v1/tag.js", getAttribute: (n: string) => ({ "data-tag": TAG, ...page.attrs })[n] ?? null },
    referrer: page.referrer ?? "https://chatgpt.com/c/68f1-secret-conversation",
    prerendering: page.prerendering ?? false,
    addEventListener: (type: string, fn: (e: unknown) => void) => on(`doc:${type}`, fn),
    get cookie(): string {
      throw new Error("the tag read a cookie");
    },
    set cookie(_: string) {
      throw new Error("the tag wrote a cookie");
    },
  };
  const history = {
    pushState(_state: unknown, _title: string, to: string) {
      url = new URL(to, url);
    },
  };
  const context = vm.createContext({
    window,
    document,
    navigator: { globalPrivacyControl: page.gpc ?? false, webdriver: false },
    location,
    history,
    URL,
    JSON,
    Date,
    Uint8Array,
    setTimeout: (fn: () => void) => fn(),
    setInterval: (fn: () => void) => (intervals.push(fn), intervals.length),
    clearInterval: (id: number) => (intervals[id - 1] = () => {}),
  });
  window.window = window;
  if (page.before) vm.runInContext(page.before, context);
  vm.runInContext(SOURCE, context);
  return {
    sent,
    events: () => sent.flatMap((s) => s.body.events),
    command: (...args: unknown[]) => (window.allsight as (...a: unknown[]) => void)(...args),
    tick: () => intervals.forEach((fn) => fn()),
    fire,
    navigate: (to: string) => (history as { pushState: (s: unknown, t: string, u: string) => void }).pushState(null, "", to),
    touched,
    window,
  };
}

describe("the tag script", () => {
  test("the committed build matches the source", async () => {
    const { buildTag } = (await import(`${REPO_ROOT}tag/build.mjs`)) as { buildTag: (s: string) => string };
    assert.equal(readFileSync(`${REPO_ROOT}tag/dist/tag.js`, "utf8"), buildTag(SOURCE), "run: node tag/build.mjs");
  });

  test("cookieless: one page view with the path, the referrer's origin and utm_source, nothing else", () => {
    const page = load();
    assert.equal(page.sent.length, 1);
    const { url, body, init } = page.sent[0]!;
    assert.equal(url, "https://allsight.test/v1/tag");
    assert.equal(init.credentials, "omit");
    assert.equal(init.keepalive, true);
    assert.deepEqual({ ...body, sent: 0, events: undefined }, { v: 1, tag: TAG, tv: "1.0.0", sent: 0, mode: "cookieless", consent: "none", wd: false, events: undefined });
    const [e] = body.events;
    assert.deepEqual({ type: e.type, host: e.host, path: e.path, ref: e.ref, utm: e.utm }, { type: "pageview", host: "www.example.com", path: "/pricing", ref: "https://chatgpt.com", utm: "chatgpt.com" });
    assert.doesNotMatch(JSON.stringify(body), /email|secret|top/);
    // The collector accepts exactly what the tag sends.
    assert.equal(parseTagBatch(body).events.length, 1);
    assert.deepEqual(page.touched, ["get allsight_ignore"], "reads only the opt-out flag, writes nothing");
  });

  test("single-page navigation is a page view from the site itself; the same path twice is one", () => {
    const page = load();
    page.navigate("/contact?step=2");
    page.navigate("/contact?step=3");
    page.fire("popstate");
    const views = page.events().filter((e) => e.type === "pageview");
    assert.deepEqual(views.map((e) => [e.path, e.ref ?? "", e.utm ?? ""]), [["/pricing", "https://chatgpt.com", "chatgpt.com"], ["/contact", "https://www.example.com", ""]]);
  });

  test("key events: by command (queued before the tag loaded too) and by clicking a marked element", () => {
    const page = load({ before: "window.allsight = function () { (window.allsight.q = window.allsight.q || []).push(arguments); }; window.allsight('event', 'early_signup');" });
    page.command("event", "book_demo");
    page.command("event", "not valid!");
    const button = { getAttribute: (n: string) => (n === "data-allsight-event" ? "call_click" : null), parentNode: null };
    page.fire("doc:click", { target: { getAttribute: () => null, parentNode: button } });
    assert.deepEqual(page.events().filter((e) => e.type === "event").map((e) => e.name), ["early_signup", "book_demo", "call_click"]);
  });

  test("consent mode: nothing until granted, then what waited; by command, Google Consent Mode or TCF", () => {
    const own = load({ attrs: { "data-consent": "required" } });
    assert.equal(own.sent.length, 0);
    own.command("event", "early");
    own.command("consent", true);
    assert.deepEqual(own.events().map((e) => e.type), ["pageview", "event"]);
    assert.equal(own.sent[0]!.body.consent, "granted");
    assert.equal(own.sent[0]!.body.mode, "consent");

    const dataLayer: unknown[] = [["consent", "default", { analytics_storage: "denied" }]];
    const google = load({ attrs: { "data-consent": "required" }, dataLayer });
    google.tick();
    assert.equal(google.sent.length, 0);
    dataLayer.push(["consent", "update", { analytics_storage: "granted" }]);
    google.tick();
    assert.equal(google.events().length, 1);

    let listener: ((data: unknown, ok: boolean) => void) | undefined;
    const tcf = load({ attrs: { "data-consent": "required" }, tcf: (_c, _v, cb) => (listener = cb) });
    listener!({ eventStatus: "useractioncomplete", gdprApplies: true, purpose: { consents: { 1: true, 8: false } } }, true);
    assert.equal(tcf.sent.length, 0, "purpose 8 refused");
    listener!({ eventStatus: "useractioncomplete", gdprApplies: true, purpose: { consents: { 1: true, 8: true } } }, true);
    assert.equal(tcf.events().length, 1);
  });

  test("Global Privacy Control and the visitor's opt-out send nothing; opting out is the one thing stored", () => {
    assert.equal(load({ gpc: true }).sent.length, 0);
    assert.equal(load({ storage: { allsight_ignore: "true" } }).sent.length, 0);
    const page = load({ href: "https://www.example.com/privacy", referrer: "" });
    page.command("optout");
    page.navigate("/after");
    assert.equal(page.events().filter((e) => e.path === "/after").length, 0);
    assert.deepEqual(page.touched.filter((t) => t.startsWith("set")), ["set allsight_ignore"]);
  });

  test("Verify: a test hit with the code, even before consent", () => {
    const page = load({ href: "https://www.example.com/?allsight_verify=Abc12345", attrs: { "data-consent": "required" } });
    assert.deepEqual(page.events().map((e) => [e.type, e.code]), [["test", "Abc12345"]]);
    assert.equal(page.sent[0]!.body.consent, "pending");
  });

  test("a prerendered page counts when opened; a wrong tag id or a failing network does nothing, and never throws", () => {
    const pre = load({ prerendering: true });
    assert.equal(pre.sent.length, 0);
    pre.fire("doc:prerenderingchange");
    assert.equal(pre.sent.length, 1);
    assert.equal(load({ attrs: { "data-tag": "as_live_nope" } }).sent.length, 0);
    assert.doesNotThrow(() => load({ failingFetch: true }).command("event", "x"));
  });
});
