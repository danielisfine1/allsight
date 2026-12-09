// robots@1 against RFC 9309's own examples, the mistakes the readiness report
// names (typos, rules outside a group, a group with no rules, server config
// pasted in, an HTML page served as robots.txt) and Content Signals.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { accessForPath, accessForSite, decide, encodeOctets, groupNote, parseRobots, patternMatches, productToken } from "./robots.ts";

describe("matching (RFC 9309 §2.2.2, §2.2.3)", () => {
  test("prefix, * and $", () => {
    assert.ok(patternMatches("/fish", "/fish.html"));
    assert.ok(patternMatches("/fish", "/fish/salmon.html"));
    assert.ok(!patternMatches("/fish", "/Fish.asp"));
    assert.ok(patternMatches("/*.php", "/index.php"));
    assert.ok(patternMatches("/*.php", "/folder/filename.php?parameters"));
    assert.ok(patternMatches("/*.php$", "/filename.php"));
    assert.ok(!patternMatches("/*.php$", "/filename.php?parameters"));
    assert.ok(patternMatches("/fish*.php", "/fish/salmon.php"));
    assert.ok(!patternMatches("/fish*.php", "/Fish.PHP"));
    assert.ok(patternMatches("*", "/anything"));
    assert.ok(patternMatches("/", "/"));
  });

  test("a hostile pattern is still quick", () => {
    const pattern = `/${"a*".repeat(40)}b`;
    const started = performance.now();
    assert.ok(!patternMatches(pattern, `/${"a".repeat(2000)}`));
    assert.ok(performance.now() - started < 500);
  });

  test("the longest match wins, Allow on a tie", () => {
    const parsed = parseRobots("User-agent: *\nDisallow: /example/\nAllow: /example/page/\nDisallow: /example/page/disallowed.gif\nAllow: /tie\nDisallow: /tie\n");
    assert.equal(decide(parsed, "GPTBot", "/example/page/")?.allow, true);
    assert.equal(decide(parsed, "GPTBot", "/example/page/disallowed.gif")?.allow, false);
    assert.equal(decide(parsed, "GPTBot", "/example/other")?.line, 2);
    assert.equal(decide(parsed, "GPTBot", "/tie")?.allow, true);
    assert.equal(decide(parsed, "GPTBot", "/elsewhere"), null);
  });

  test("/robots.txt is always allowed", () => {
    assert.equal(decide(parseRobots("User-agent: *\nDisallow: /\n"), "GPTBot", "/robots.txt"), null);
  });

  test("percent-encoding: a non-ASCII rule matches the encoded path", () => {
    const parsed = parseRobots("User-agent: *\nDisallow: /foo/bar/ツ\n");
    assert.equal(accessForPath(parsed, "ClaudeBot", "/foo/bar/%E3%83%84").state, "disallowed");
    assert.equal(accessForPath(parsed, "ClaudeBot", "/foo/bar/%e3%83%84").state, "disallowed");
    assert.equal(encodeOctets("/ツ"), "/%E3%83%84");
  });
});

describe("groups", () => {
  const file = [
    "User-agent: GPTBot", //            1
    "Disallow: /", //                   2
    "", //                              3
    "User-agent: OAI-SearchBot", //     4
    "User-agent: ChatGPT-User", //      5
    "Allow: /", //                      6
    "", //                              7
    "User-agent: *", //                 8
    "Disallow: /admin/", //             9
    "Crawl-delay: 5", //                10
    "", //                              11
    "Sitemap: https://www.example.com/sitemap.xml", // 12
  ].join("\n");
  const parsed = parseRobots(file);

  test("a crawler obeys the groups naming it, case-insensitively, else *", () => {
    assert.equal(parsed.groups.length, 3);
    assert.equal(accessForSite(parsed, "gptbot").state, "disallowed");
    assert.equal(accessForSite(parsed, "GPTBot").line, 2);
    assert.equal(accessForSite(parsed, "OAI-SearchBot").state, "allowed");
    assert.equal(accessForSite(parsed, "ChatGPT-User").state, "allowed");
    // ClaudeBot isn't named: the * group, which disallows /admin/.
    const claude = accessForSite(parsed, "ClaudeBot");
    assert.equal(claude.state, "partial");
    assert.equal(claude.rule, "/admin/");
    assert.equal(accessForPath(parsed, "ClaudeBot", "/admin/users").state, "disallowed");
    assert.equal(accessForPath(parsed, "ClaudeBot", "/blog").state, "allowed");
    assert.match(groupNote(parsed, "ClaudeBot"), /line 8/);
    assert.match(groupNote(parsed, "GPTBot"), /line 1/);
  });

  test("Sitemap lines and Crawl-delay are read", () => {
    assert.deepEqual(parsed.sitemaps, [{ url: "https://www.example.com/sitemap.xml", line: 12 }]);
    assert.deepEqual(parsed.groups[2]!.crawlDelay, { seconds: 5, line: 10 });
    assert.equal(parsed.errors, 0);
    assert.equal(parsed.warnings, 0);
  });

  test("blank lines don't end a group: consecutive User-agent lines share the rules", () => {
    const p = parseRobots("User-agent: GPTBot\n\nUser-agent: *\nDisallow: /private\n");
    assert.equal(p.groups.length, 1);
    assert.equal(accessForPath(p, "GPTBot", "/private").state, "disallowed");
  });

  test("named groups are combined", () => {
    const p = parseRobots("User-agent: ClaudeBot\nDisallow: /a\n\nUser-agent: claudebot\nDisallow: /b\n");
    assert.equal(accessForPath(p, "ClaudeBot", "/a").state, "disallowed");
    assert.equal(accessForPath(p, "ClaudeBot", "/b").state, "disallowed");
    assert.equal(accessForPath(p, "GPTBot", "/a").state, "allowed");
  });

  test("no robots rules at all: everything allowed", () => {
    const p = parseRobots("# nothing here\n");
    assert.equal(accessForSite(p, "GPTBot").state, "allowed");
    assert.match(groupNote(p, "GPTBot"), /no rule applies/);
  });

  test("the product token: versions are ignored, with a warning", () => {
    assert.equal(productToken("GPTBot/1.0 (+https://openai.com/gptbot)"), "gptbot");
    const p = parseRobots("User-agent: GPTBot/1.2\nDisallow: /\n");
    assert.equal(accessForSite(p, "GPTBot").state, "disallowed");
    assert.equal(p.lines[0]!.severity, "warning");
  });
});

describe("problems, with their lines", () => {
  test("a typo, a rule outside a group, a path without /, a forgotten Disallow", () => {
    const p = parseRobots(["Disallow: /early", "User-agent: *", "Dissallow: /admin", "Disallow: private", "", "User-agent: Bytespider"].join("\n"));
    assert.equal(p.lines[0]!.severity, "error");
    assert.match(p.lines[0]!.issue!, /before any User-agent/);
    assert.match(p.lines[2]!.issue!, /did you mean “Disallow”/);
    assert.equal(p.lines[2]!.kind, "invalid");
    assert.match(p.lines[3]!.issue!, /“\/private”/);
    assert.equal(p.lines[5]!.severity, "warning");
    assert.match(p.lines[5]!.issue!, /Bytespider may fetch every page/);
    // The typo isn't a rule: the * group disallows nothing it could match.
    assert.equal(accessForPath(p, "GPTBot", "/admin").state, "allowed");
    assert.equal(p.errors, 2);
  });

  test("server configuration pasted into robots.txt (the BD trap)", () => {
    const htaccess = [
      "# BEGIN LiteSpeed",
      "<IfModule mod_rewrite.c>",
      "RewriteEngine On",
      "RewriteCond %{HTTPS} off",
      "RewriteRule ^(.*)$ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]",
      "</IfModule>",
      "SetEnvIfNoCase User-Agent \"GPTBot\" AI_ALLOWED=1",
      "Options -Indexes",
      "Header set X-Frame-Options: SAMEORIGIN",
      "Order allow,deny",
      "Allow from all",
    ].join("\n");
    const p = parseRobots(htaccess);
    assert.equal(p.serverConfig.length, 11);
    assert.equal(p.groups.length, 0);
    assert.equal(p.sitemaps.length, 0);
    assert.ok(p.lines.filter((l) => l.kind === "invalid").every((l) => /Web-server configuration/.test(l.issue!)));
    assert.equal(accessForSite(p, "GPTBot").state, "allowed");
  });

  test("an HTML page served as robots.txt", () => {
    const p = parseRobots("<!DOCTYPE html>\n<html><head><title>Home</title></head>\n<body>Welcome</body></html>\n");
    assert.ok(p.html);
    assert.equal(p.groups.length, 0);
    assert.ok(p.errors >= 1);
  });

  test("a Sitemap that isn't a full URL, a bad Crawl-delay, noindex", () => {
    const p = parseRobots("Sitemap: /sitemap.xml\nUser-agent: *\nCrawl-delay: soon\nNoindex: /tmp\n");
    assert.match(p.lines[0]!.issue!, /full URL/);
    assert.equal(p.sitemaps.length, 0);
    assert.match(p.lines[2]!.issue!, /number of seconds/);
    assert.match(p.lines[3]!.issue!, /2019/);
  });

  test("CRLF, a BOM and comments after values", () => {
    const p = parseRobots("﻿User-agent: * # everyone\r\nDisallow: /cgi-bin/ # old\r\n");
    assert.equal(p.lines.length, 2);
    assert.equal(accessForPath(p, "GPTBot", "/cgi-bin/x").state, "disallowed");
    assert.equal(p.lines[1]!.value, "/cgi-bin/");
  });
});

describe("Content Signals", () => {
  test("parsed in their group", () => {
    const p = parseRobots("User-Agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nAllow: /\n");
    assert.deepEqual(p.contentSignals, [{ line: 2, group: 1, signals: { search: "yes", "ai-input": "yes", "ai-train": "no" } }]);
    assert.equal(p.errors, 0);
  });

  test("bad values are errors, unknown signals warnings", () => {
    const p = parseRobots("User-Agent: *\nContent-Signal: search=maybe, ai-video=no\n");
    assert.equal(p.lines[1]!.severity, "error");
  });
});
