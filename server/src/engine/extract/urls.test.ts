import assert from "node:assert/strict";
import { test } from "node:test";
import { tallyboardProfile as profile } from "../fixtures/profile.ts";
import { buildCitations } from "./citations.ts";
import { classifyOwner, normalizeUrl } from "./urls.ts";

test("url_norm@1 key: scheme, host, port, escapes, dots, trailing slash, query, fragment", () => {
  assert.equal(normalizeUrl("HTTPS://WWW.Example.COM.:443/a/./b/../c/?utm_source=chatgpt.com&p=1#top")?.key, "www.example.com/a/c");
  assert.equal(normalizeUrl("http://example.com:8080/%7euser/%c3%a9t%c3%a9")?.key, "example.com:8080/~user/%C3%A9t%C3%A9");
  assert.equal(normalizeUrl("https://example.com")?.key, "example.com/");
  assert.equal(normalizeUrl("https://example.com//a//")?.key, "example.com//a"); // url_norm@1 strips a run of trailing slashes
  assert.equal(normalizeUrl("https://bücher.example/")?.host, "xn--bcher-kva.example");
  assert.equal(normalizeUrl("mailto:someone@example.com"), null);
  assert.equal(normalizeUrl("not a url"), null);
});

test("tracking parameters and text fragments are kept aside", () => {
  const url = normalizeUrl("https://g2.com/x?utm_source=chatgpt.com&gclid=1&page=2#:~:text=retainer%20tracking,workload-,-view");
  assert.deepEqual(url?.tracking, { utm_source: "chatgpt.com", gclid: "1" });
  assert.equal(url?.citedPassage, "retainer tracking … workload-"); // url_norm@1 parses text=[prefix-,]start[,end][,-suffix] literally
});

test("owner: site hosts (www = apex), competitor domains with subdomains, else third party", () => {
  assert.deepEqual(classifyOwner("www.tallyboard.com", profile), { owner: "own", competitorId: null });
  assert.deepEqual(classifyOwner("blog.tallyboard.com", profile), { owner: "third_party", competitorId: null });
  assert.deepEqual(classifyOwner("help.asana.com", profile), { owner: "competitor", competitorId: "comp-asana" });
  assert.deepEqual(classifyOwner("notasana.com", profile), { owner: "third_party", competitorId: null });
});

test("citations: one row per raw URL, ranked by first appearance; retrieved knows what was cited", () => {
  const result = buildCitations(
    [
      { url: "https://b.com/2?utm_source=chatgpt.com", title: "B", start: 50, end: 60 },
      { url: "https://a.com/1?utm_source=chatgpt.com", title: "A", start: 10, end: 20 },
      { url: "https://a.com/1?utm_source=chatgpt.com", title: null, start: 70, end: 80 },
    ],
    [
      { url: "https://a.com/1", title: null },
      { url: "https://c.com/3", title: null },
      { url: "https://c.com/3", title: null },
    ],
    profile,
  );
  assert.deepEqual(
    result.cited.map((c) => [c.rank, c.url, c.occurrences, c.spans.length]),
    [
      [1, "https://a.com/1?utm_source=chatgpt.com", 2, 2],
      [2, "https://b.com/2?utm_source=chatgpt.com", 1, 1],
    ],
  );
  assert.deepEqual(
    result.retrieved.map((c) => [c.rank, c.url, c.occurrences, c.alsoCited]),
    [
      [1, "https://a.com/1", 1, true],
      [2, "https://c.com/3", 2, false],
    ],
  );
});
