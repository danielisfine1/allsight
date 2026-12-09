// IP-range files are real, as published on 2026-10-19 (fixtures/).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fetchIpRangeFile, ipRangeSet, parseIpRangeFile, type IpRangeSet } from "./ip-ranges.ts";
import { getCrawler } from "./registry.ts";
import { verifyByIpRanges, verifyCrawler, type RangeLookup } from "./verify.ts";

const file = (name: string, url: string) => parseIpRangeFile(url, JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")));

const gptbot = file("openai-gptbot.json", "https://openai.com/gptbot.json");
const bing = file("bing-bingbot.json", "https://www.bing.com/toolbox/bingbot.json");
const sets = new Map<string, IpRangeSet>([
  [gptbot.url, ipRangeSet(gptbot.prefixes)],
  [bing.url, ipRangeSet(bing.prefixes)],
]);
const ranges: RangeLookup = (url) => sets.get(url);

test("range files parse across their published variations", () => {
  assert.equal(gptbot.prefixes.length, 18);
  assert.equal(gptbot.prefixes[0], "132.196.86.0/24");
  assert.equal(gptbot.createdAt, "2026-09-22T02:00:07.000Z");

  // Leading blank line.
  assert.equal(file("perplexity-user.json", "https://www.perplexity.com/perplexity-user.json").prefixes.length, 4);
  // Extra fields, IPv6, "Z" timestamps.
  const cc = file("commoncrawl-ccbot.json", "https://index.commoncrawl.org/ccbot.json");
  assert.equal(cc.createdAt, "2026-08-11T13:40:00.000Z");
  assert.ok(cc.prefixes.includes("2600:1f28:365:8000::/56"));
  assert.equal(file("anthropic-bots.json", "https://claude.com/crawling/bots.json").prefixes.length, 38);
  // CRLF line endings and microseconds.
  assert.equal(bing.createdAt, "2024-01-03T10:00:00.121Z");

  // Amazon-style entries: a bare address and the ip_prefix key; junk is skipped.
  const amazon = parseIpRangeFile("x", {
    creationTime: "2026-09-08T05:24:10.610952+00:00",
    prefixes: [{ ipv4Prefix: "3.81.245.78" }, { ip_prefix: "3.82.67.224/32" }, { ipv4Prefix: "not-an-ip" }, { ipv4Prefix: "1.2.3.4/33" }],
  });
  assert.deepEqual(amazon.prefixes, ["3.81.245.78/32", "3.82.67.224/32"]);
  assert.equal(amazon.createdAt, "2026-09-08T05:24:10.610Z");
  assert.throws(() => parseIpRangeFile("x", { creationTime: "now" }), /no "prefixes"/);
});

test("a range set checks IPv4, IPv6 and IPv4-mapped addresses", () => {
  const google = file("google-user-triggered-agents.json", "https://developers.google.com/static/crawling/ipranges/user-triggered-agents.json");
  const set = ipRangeSet(google.prefixes);
  assert.ok(set.contains("2001:4860:c::1"));
  assert.ok(set.contains("2001:4860:c::1f"));
  const openai = ipRangeSet(gptbot.prefixes);
  assert.ok(openai.contains("132.196.86.10"));
  assert.ok(openai.contains("::ffff:132.196.86.10"));
  assert.ok(!openai.contains("8.8.8.8"));
  assert.ok(!openai.contains("garbage"));
});

test("a GPTBot claim: verified in range, failed outside, unverified without loaded ranges", () => {
  const crawler = getCrawler("openai.gptbot")!;
  assert.deepEqual(verifyByIpRanges(crawler, "132.196.86.10", ranges), { verification: "verified", method: "ip_ranges" });
  assert.deepEqual(verifyByIpRanges(crawler, "8.8.8.8", ranges), { verification: "failed", method: "ip_ranges" });
  assert.deepEqual(verifyByIpRanges(crawler, "132.196.86.10", () => undefined), { verification: "unverified", method: null });
});

test("operators that publish nothing stay unverified", async () => {
  assert.deepEqual(await verifyCrawler(getCrawler("meta.meta-externalagent")!, "157.240.1.1", { ranges }), { verification: "unverified", method: null });
  assert.deepEqual(await verifyCrawler(getCrawler("openai.gptbot")!, null, { ranges }), { verification: "unverified", method: null });
});

test("the reverse-DNS hook decides before a stale range file fails a claim", async () => {
  const bingbot = getCrawler("microsoft.bingbot")!;
  const asked: string[][] = [];
  const yes = async (_ip: string, domains: string[]) => (asked.push(domains), true);
  assert.deepEqual(await verifyCrawler(bingbot, "203.0.113.9", { ranges, reverseDns: yes }), { verification: "verified", method: "reverse_dns" });
  assert.deepEqual(asked, [["search.msn.com"]]);
  assert.deepEqual(await verifyCrawler(bingbot, "203.0.113.9", { ranges, reverseDns: async () => false }), { verification: "failed", method: "reverse_dns" });
  // Couldn't tell: fall back to the range result.
  assert.deepEqual(await verifyCrawler(bingbot, "203.0.113.9", { ranges, reverseDns: async () => null }), { verification: "failed", method: "ip_ranges" });
  assert.deepEqual(await verifyCrawler(bingbot, "157.55.39.7", { ranges }), { verification: "verified", method: "ip_ranges" });
  // YouBot publishes reverse DNS only.
  assert.deepEqual(await verifyCrawler(getCrawler("you.youbot")!, "68.67.112.5", { ranges }), { verification: "unverified", method: null });
});

test("fetching a range file keeps its hash and fetch time", async () => {
  const body = readFileSync(new URL("./fixtures/openai-gptbot.json", import.meta.url), "utf8");
  const fetched = await fetchIpRangeFile("https://openai.com/gptbot.json", (async () => new Response(body)) as typeof fetch, new Date("2026-10-19T00:00:00Z"));
  assert.equal(fetched.prefixes.length, 18);
  assert.equal(fetched.fetchedAt, "2026-10-19T00:00:00.000Z");
  assert.match(fetched.sha256, /^[0-9a-f]{64}$/);
  await assert.rejects(fetchIpRangeFile("https://x/", (async () => new Response("no", { status: 404 })) as typeof fetch), /HTTP 404/);
});
