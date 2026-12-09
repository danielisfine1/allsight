// AllSight's fetcher on a fake transport: its own user agent, redirects
// followed by hand and recorded, a redirect to a private address refused,
// conditional requests, body caps, gzipped sitemaps, requests to one host
// spaced out; and robots.txt versions from a host's fetches (failures don't
// make or end one).

import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { after, before, describe, test } from "node:test";
import { publicFetch } from "../outbound.ts";
import { currentTransports, setTransports } from "../providers.ts";
import { siteGet } from "./fetch.ts";
import { versionsOf, type RobotsFetchRow } from "./snapshots.ts";

const seen: { url: string; headers: Record<string, string> }[] = [];
let respond: (url: string) => Response = () => new Response("", { status: 404 });
const transports = currentTransports();
const fake = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  seen.push({ url, headers: init?.headers as Record<string, string> });
  return respond(url);
}) as typeof fetch;

before(() => setTransports({ ...transports, site: fake }));

after(() => {
  setTransports(transports);
  delete process.env.SITE_FETCH_INTERVAL_MS;
});

describe("siteGet", () => {
  test("says who it is, follows redirects by hand and records them", async () => {
    process.env.SITE_FETCH_INTERVAL_MS = "0";
    seen.length = 0;
    respond = (url) =>
      url === "http://example.com/robots.txt"
        ? new Response(null, { status: 301, headers: { location: "https://example.com/robots.txt" } })
        : url === "https://example.com/robots.txt"
          ? new Response(null, { status: 301, headers: { location: "https://www.example.com/robots.txt" } })
          : new Response("User-agent: *\nDisallow:\n", { status: 200, headers: { "content-type": "text/plain", "set-cookie": "a=b", etag: '"e1"' } });
    const r = await siteGet("http://example.com/robots.txt", "robots_txt");
    assert.equal(r.status, 200);
    assert.equal(r.finalUrl, "https://www.example.com/robots.txt");
    assert.deepEqual(r.redirects.map((x) => x.status), [301, 301]);
    assert.equal(r.body!.toString(), "User-agent: *\nDisallow:\n");
    assert.equal(r.headers.etag, '"e1"');
    assert.equal(r.headers["set-cookie"], undefined, "cookies aren't kept");
    assert.equal(seen.length, 3);
    for (const s of seen) {
      assert.match(s.headers["user-agent"]!, /^Mozilla\/5\.0 \(compatible; AllSightBot\/1\.0; \+.+\/docs\/bot\)$/);
      assert.doesNotMatch(s.headers["user-agent"]!, /GPTBot|ClaudeBot|PerplexityBot|Googlebot/);
    }
  });

  test("a private address is refused by the real transport (every hop goes through it)", async () => {
    setTransports({ ...transports, site: publicFetch });
    try {
      for (const url of ["http://127.0.0.1/robots.txt", "http://10.0.0.5/", "http://localhost/llms.txt", "http://[::1]/"]) {
        const r = await siteGet(url, "robots_txt");
        assert.equal(r.status, null, url);
        assert.match(r.error!, /not a public host/, url);
      }
    } finally {
      setTransports({ ...transports, site: fake });
    }
  });

  test("conditional requests, too many redirects, caps and gzip", async () => {
    seen.length = 0;
    respond = () => new Response(null, { status: 304 });
    const unchanged = await siteGet("https://www.example.com/robots.txt", "robots_txt", { etag: '"e1"', lastModified: "Tue, 20 Oct 2026 08:00:00 GMT" });
    assert.equal(unchanged.notModified, true);
    assert.equal(unchanged.body, null);
    assert.equal(seen[0]!.headers["if-none-match"], '"e1"');

    respond = (url) => new Response(null, { status: 302, headers: { location: `${url}x` } });
    assert.match((await siteGet("https://www.example.com/a", "page")).error!, /More than 5 redirects/);

    respond = () => new Response("x".repeat(200_000), { status: 200 });
    const capped = await siteGet("https://www.example.com/p", "sitemap_url");
    assert.equal(capped.body!.length, 128 * 1024);
    assert.equal(capped.truncated, true);

    const xml = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://www.example.com/</loc></url></urlset>';
    respond = () => new Response(gzipSync(xml), { status: 200, headers: { "content-type": "application/x-gzip" } });
    assert.equal((await siteGet("https://www.example.com/sitemap.xml.gz", "sitemap")).body!.toString(), xml);

    respond = () => {
      throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND www.example.com") });
    };
    assert.match((await siteGet("https://www.example.com/", "page")).error!, /ENOTFOUND/);
  });

  test("requests to one host are spaced out", async () => {
    process.env.SITE_FETCH_INTERVAL_MS = "150";
    respond = () => new Response("ok", { status: 200 });
    const started = performance.now();
    await Promise.all([siteGet("https://spaced.example.com/a", "page"), siteGet("https://spaced.example.com/b", "page"), siteGet("https://other.example.com/", "page")]);
    const took = performance.now() - started;
    assert.ok(took >= 140, `two requests to one host took ${took} ms`);
    assert.ok(took < 1000);
    process.env.SITE_FETCH_INTERVAL_MS = "0";
  });
});

describe("robots.txt versions", () => {
  const sha = (n: number) => Buffer.alloc(32, n);
  const row = (id: number, status: number | null, n?: number, notModified = false): RobotsFetchRow => ({
    fetch_id: String(id),
    requested_at: new Date(Date.UTC(2026, 9, id)),
    status,
    not_modified: notModified,
    body_key: n === undefined ? null : `k${n}`,
    body_sha256: n === undefined ? null : sha(n),
  });

  test("runs of the same answer; 304 repeats; failures and refusals of our fetcher don't count", () => {
    const versions = versionsOf([
      row(1, 503),
      row(2, 200, 1),
      row(3, 304, undefined, true),
      row(4, 403),
      row(5, null),
      row(6, 200, 1),
      row(7, 200, 2),
      row(8, 404),
      row(9, 410),
      row(10, 200, 1),
    ]);
    assert.deepEqual(
      versions.map((v) => [v.firstFetchId, v.lastFetchId, v.state]),
      [
        ["2", "6", "file"],
        ["7", "7", "file"],
        ["8", "9", "none"],
        ["10", "10", "file"],
      ],
    );
  });

  test("a 304 before any good fetch is nothing", () => {
    assert.deepEqual(versionsOf([row(1, 304, undefined, true)]), []);
  });
});

describe("the daily fetch's identity", () => {
  test("a local BETTER_AUTH_URL skips the daily fetch: its user agent would link to a page nobody can open", async () => {
    const { publicIdentity } = await import("./run.ts");
    const before = process.env.BETTER_AUTH_URL;
    try {
      for (const [url, ok] of [["http://localhost:3050", false], ["http://127.0.0.1:3000", false], ["https://allsight.example.org", true], ["https://localhost.example.com", true]] as const) {
        process.env.BETTER_AUTH_URL = url;
        assert.equal(publicIdentity(), ok, url);
      }
    } finally {
      if (before === undefined) delete process.env.BETTER_AUTH_URL;
      else process.env.BETTER_AUTH_URL = before;
    }
  });
});
