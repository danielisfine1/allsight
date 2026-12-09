import assert from "node:assert/strict";
import { test } from "node:test";
import { accessForPath, accessForSite, parseRobots } from "./robots";

const FILE = [
  "User-agent: *",
  "Disallow: /order/checkout",
  "",
  "User-agent: GPTBot",
  "User-agent: ClaudeBot",
  "Allow: /",
  "",
  "User-agent: PerplexityBot",
  "Disallow: /",
  "Allow: /about$",
];
const groups = parseRobots(FILE);
const since = () => undefined;

test("a crawler named in a group follows only that group", () => {
  assert.equal(accessForPath(groups, "GPTBot", "/order/checkout", since).state, "allowed");
  assert.equal(accessForSite(groups, "claudebot", since).state, "allowed");
});

test("a crawler named nowhere follows *, and partial blocks say which paths", () => {
  const site = accessForSite(groups, "bingbot", since);
  assert.equal(site.state, "partial");
  assert.equal(site.rule, "/order/checkout");
  assert.equal(accessForPath(groups, "bingbot", "/order/checkout/pay", since).state, "disallowed");
  assert.equal(accessForPath(groups, "bingbot", "/order", since).state, "allowed");
});

test("the longest match wins, $ anchors, and the deciding line is reported", () => {
  const root = accessForPath(groups, "PerplexityBot", "/", since);
  assert.deepEqual([root.state, root.rule, root.line], ["disallowed", "Disallow: /", 9]);
  assert.equal(accessForPath(groups, "PerplexityBot", "/about", since).state, "allowed");
  assert.equal(accessForPath(groups, "PerplexityBot", "/about/team", since).state, "disallowed");
});

test("an empty Disallow allows everything", () => {
  assert.equal(accessForSite(parseRobots(["User-agent: *", "Disallow:"]), "GPTBot", since).state, "allowed");
});
