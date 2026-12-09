// Allow / block as WAF rules (crawler-rules.ts), with no database: what the
// entries compile to, how a zone's rules are read back (the recorded
// entrypoint: Cloudflare's AI Crawl Control rule and a client's own rule),
// each crawler's state, and what a change plans. Run: npm run test -w server

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CRAWLERS } from "../crawlers/registry.ts";
import { RECORDED_ENTRYPOINT } from "../testing/cloudflare-rules.ts";
import {
  actionable,
  checkScope,
  compile,
  drift,
  planChange,
  planRestore,
  ruleLines,
  ruleRefs,
  verdict,
  zoneRules,
  type Entry,
} from "./crawler-rules.ts";
import type { Ruleset } from "./rulesets.ts";

const SITE = { siteId: "0199e0a4-1111-7000-8000-000000000001", primaryHost: "example.com", hosts: ["www.example.com", "example.com"] };
const crawler = (id: string) => CRAWLERS.find((c) => c.id === id)!;
const gpt = crawler("openai.gptbot");
const claude = crawler("anthropic.claudebot");
const site = { kind: "site" } as const;
const folder = (path: string) => ({ kind: "folder", path }) as const;
const page = (path: string) => ({ kind: "page", path }) as const;

/** The recorded zone plus the site's own rules compiled from entries. */
function zoneWith(entries: Entry[], extra: Ruleset["rules"] = []): ReturnType<typeof zoneRules> {
  const c = compile(entries, SITE);
  const ours = [c.allow, c.block].filter(Boolean).map((r, i) => ({ ...r!, id: `${"a".repeat(31)}${i}` }));
  return zoneRules({ ...RECORDED_ENTRYPOINT, rules: [...ours, ...RECORDED_ENTRYPOINT.rules, ...extra] }, SITE.siteId);
}

describe("compiling entries", () => {
  test("a block on the site and an allow on a folder: the block carves the folder out, the allow is for verified bots only", () => {
    const c = compile([{ crawlerId: "openai.gptbot", scope: site, effect: "block" }, { crawlerId: "openai.gptbot", scope: folder("/blog/"), effect: "allow" }], SITE);
    assert.equal(
      c.block!.expression,
      '(http.host in {"example.com" "www.example.com"}) and ((http.user_agent contains "GPTBot" and not starts_with(http.request.uri.path, "/blog/")))',
    );
    assert.equal(c.block!.action, "block");
    assert.equal(c.block!.ref, ruleRefs(SITE.siteId).block);
    assert.equal(c.allow!.action, "skip");
    assert.deepEqual(c.allow!.action_parameters, { ruleset: "current" });
    assert.match(c.allow!.expression, /\(cf\.client\.bot and http\.user_agent contains "GPTBot" and starts_with\(http\.request\.uri\.path, "\/blog\/"\)\)/);
  });

  test("the same entries in any order compile to the same text; no entries, no rules", () => {
    const entries: Entry[] = [
      { crawlerId: "anthropic.claudebot", scope: page("/private"), effect: "block" },
      { crawlerId: "openai.gptbot", scope: site, effect: "block" },
    ];
    assert.deepEqual(compile(entries, SITE), compile([...entries].reverse(), SITE));
    assert.deepEqual(compile([], SITE), { allow: null, block: null });
  });

  test("a rule reads one clause per line", () => {
    const c = compile([{ crawlerId: "openai.gptbot", scope: site, effect: "block" }, { crawlerId: "anthropic.claudebot", scope: page("/private"), effect: "block" }], SITE);
    assert.deepEqual(ruleLines(c.block), [
      'block when http.host in {"example.com" "www.example.com"} and one of:',
      '  (http.user_agent contains "ClaudeBot" and http.request.uri.path eq "/private")',
      '  (http.user_agent contains "GPTBot")',
    ]);
    assert.deepEqual(ruleLines(null), []);
    assert.deepEqual(ruleLines({ action: "block", expression: '(ip.src.country eq "T1")' }), ['block: (ip.src.country eq "T1")']);
  });

  test("scopes: a folder gains its slash, / is the whole site, quotes and wildcards are refused", () => {
    assert.deepEqual(checkScope({ kind: "folder", path: "/blog" }), folder("/blog/"));
    assert.deepEqual(checkScope({ kind: "folder", path: "/" }), site);
    assert.deepEqual(checkScope({ kind: "page", path: "/pricing?x=1" }), page("/pricing"));
    for (const bad of [{ kind: "page", path: 'x"' }, { kind: "folder", path: "/a*" }, { kind: "page", path: "pricing" }, { kind: "page", path: "/a b" }, { kind: "zone" }, null]) {
      assert.equal(typeof checkScope(bad), "string", JSON.stringify(bad));
    }
  });

  test("robots.txt tokens with no user agent can't be matched", () => {
    assert.equal(actionable(crawler("google.google-extended")), false);
    assert.equal(actionable(gpt), true);
  });
});

describe("reading a zone", () => {
  test("Cloudflare's AI Crawl Control rule blocks ClaudeBot; GPTBot is allowed; nothing is AllSight's", () => {
    const zone = zoneRules(RECORDED_ENTRYPOINT, SITE.siteId);
    assert.equal(zone.allow, null);
    assert.equal(zone.block, null);
    const v = verdict([], zone, null, claude, site);
    assert.equal(v.state, "blocked");
    assert.equal(v.by.kind, "ai_crawl_control");
    assert.equal(v.others[0]!.how, "names_it");
    assert.equal(verdict([], zone, null, gpt, site).state, "allowed");
  });

  test("a rule on the verified-bot category counts; a disabled one doesn't; Block AI bots does, except for search engines", () => {
    const category = { id: "c".repeat(32), action: "block", expression: 'cf.verified_bot_category eq "AI Crawler"', description: "No training", enabled: true };
    const off = { id: "d".repeat(32), action: "block", expression: 'http.user_agent contains "PerplexityBot"', description: "Old", enabled: false };
    const zone = zoneRules({ ...RECORDED_ENTRYPOINT, rules: [category, off] }, SITE.siteId);
    assert.equal(verdict([], zone, null, gpt, site).others[0]!.how, "category");
    assert.equal(verdict([], zone, null, crawler("perplexity.perplexitybot"), site).state, "allowed");
    const empty = zoneRules(null, SITE.siteId);
    const bot = { aiBotsProtection: "block", crawlerProtection: null, robotsTxtManaged: null, fightMode: null };
    assert.equal(verdict([], empty, bot, gpt, site).by.kind, "bot_settings");
    assert.equal(verdict([], empty, bot, crawler("google.googlebot"), site).state, "allowed");
  });

  test("the most specific entry decides a path; the site view is partial when narrower rules differ", () => {
    const entries: Entry[] = [{ crawlerId: "openai.gptbot", scope: site, effect: "block" }, { crawlerId: "openai.gptbot", scope: folder("/blog/"), effect: "allow" }];
    const zone = zoneWith(entries);
    const whole = verdict(entries, zone, null, gpt, site);
    assert.equal(whole.state, "partial");
    assert.deepEqual(whole.exceptions.map((e) => e.scope), [folder("/blog/")]);
    assert.equal(verdict(entries, zone, null, gpt, page("/blog/post")).state, "allowed");
    assert.equal(verdict(entries, zone, null, gpt, page("/pricing")).state, "blocked");
    assert.equal(verdict(entries, zone, null, gpt, page("/pricing")).by.kind, "allsight");
  });

  test("drift: AllSight's rule edited, turned off, deleted, or one AllSight has no record of", () => {
    const entries: Entry[] = [{ crawlerId: "openai.gptbot", scope: site, effect: "block" }];
    const want = compile(entries, SITE);
    assert.deepEqual(drift(zoneWith(entries), want), []);
    const zone = zoneWith(entries);
    assert.match(drift({ ...zone, block: { ...zone.block!, expression: `${zone.block!.expression} or true` } }, want)[0]!, /changed in Cloudflare/);
    assert.match(drift({ ...zone, block: { ...zone.block!, enabled: false } }, want)[0]!, /turned off/);
    assert.match(drift({ ...zone, block: null }, want)[0]!, /missing/);
    assert.match(drift(zone, compile([], SITE))[0]!, /no record/);
  });
});

describe("planning a change", () => {
  const zone = zoneRules(RECORDED_ENTRYPOINT, SITE.siteId);

  test("block adds an entry; blocking again changes nothing", () => {
    const plan = planChange([], zone, null, gpt, site, "block");
    assert.ok(plan.change);
    assert.deepEqual(plan.next, [{ crawlerId: "openai.gptbot", scope: site, effect: "block" }]);
    assert.equal(planChange(plan.next, zone, null, gpt, site, "block").change, false);
  });

  test("allowing what only AllSight blocks removes the block (and allows that no longer allow anything)", () => {
    const entries: Entry[] = [{ crawlerId: "openai.gptbot", scope: site, effect: "block" }, { crawlerId: "openai.gptbot", scope: folder("/blog/"), effect: "allow" }];
    const plan = planChange(entries, zone, null, gpt, site, "allow");
    assert.ok(plan.change);
    assert.deepEqual(plan.next, []);
    assert.equal(plan.to, null);
  });

  test("allowing a folder under AllSight's site-wide block adds an allow entry", () => {
    const plan = planChange([{ crawlerId: "openai.gptbot", scope: site, effect: "block" }], zone, null, gpt, folder("/blog/"), "allow");
    assert.ok(plan.change);
    assert.equal(plan.to, "allow");
  });

  test("allowing what Cloudflare's AI Crawl Control rule blocks adds an allow (skip) entry", () => {
    const plan = planChange([], zone, null, claude, site, "allow");
    assert.ok(plan.change);
    assert.deepEqual(plan.next, [{ crawlerId: "anthropic.claudebot", scope: site, effect: "allow" }]);
  });

  test("nothing to allow when nothing blocks it; Block AI bots can't be overridden by a rule", () => {
    const none = planChange([], zone, null, gpt, site, "allow");
    assert.equal(none.change, false);
    assert.match((none as { reason: string }).reason, /nothing to allow/);
    const bot = planChange([], zoneRules(null, SITE.siteId), { aiBotsProtection: "block", crawlerProtection: null, robotsTxtManaged: null, fightMode: null }, gpt, site, "allow");
    assert.match((bot as { reason: string }).reason, /Block AI bots/);
  });

  test("undo puts one entry back as it was", () => {
    const entries: Entry[] = [{ crawlerId: "openai.gptbot", scope: site, effect: "block" }];
    const plan = planRestore(entries, "openai.gptbot", site, null);
    assert.ok(plan.change);
    assert.deepEqual(plan.next, []);
    assert.equal(planRestore([], "openai.gptbot", site, null).change, false);
  });
});
