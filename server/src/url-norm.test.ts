// url_norm@1, rule by rule (contract-for-ui §4a). Run: npm run test -w server

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalizeHost, normalizeUrl, URL_NORM_VERSION, UrlNormError, type SiteHost } from "./url-norm.ts";

const site: SiteHost[] = [
  { host: "example.com", isPrimary: true, mergeIntoPrimary: false },
  { host: "www.example.com", isPrimary: false, mergeIntoPrimary: true },
  { host: "blog.example.com", isPrimary: false, mergeIntoPrimary: false },
];

const key = (url: string, rules = {}) => normalizeUrl(url, { hosts: site, ...rules }).key;

function fails(reason: UrlNormError["reason"], fn: () => unknown) {
  assert.throws(fn, (err) => err instanceof UrlNormError && err.reason === reason);
}

describe("url_norm@1", () => {
  test("is versioned, and hashes the key to 16 bytes", () => {
    const a = normalizeUrl("https://example.com/a");
    assert.equal(a.version, "url_norm@1");
    assert.equal(URL_NORM_VERSION, "url_norm@1");
    assert.equal(a.hash.length, 16);
    assert.deepEqual(a.hash, normalizeUrl("http://example.com/a/").hash);
    assert.notDeepEqual(a.hash, normalizeUrl("https://example.com/b").hash);
  });

  test("1. parses with WHATWG, resolving a log path against the Host header", () => {
    assert.equal(normalizeUrl("/a/b?x=1", { base: "http://Example.com" }).key, "example.com/a/b");
    fails("invalid_url", () => normalizeUrl("not a url"));
    fails("invalid_url", () => normalizeUrl("/relative/without/base"));
    fails("unsupported_scheme", () => normalizeUrl("ftp://example.com/a"));
    fails("unsupported_scheme", () => normalizeUrl("mailto:someone@example.com"));
  });

  test("2. drops the scheme from the key and keeps it on the side", () => {
    assert.equal(key("http://example.com/a"), key("https://example.com/a"));
    assert.equal(normalizeUrl("http://example.com/a").scheme, "http");
    assert.equal(normalizeUrl("https://example.com/a").scheme, "https");
  });

  test("3. host: lower case, punycode, no trailing dot, no default port", () => {
    assert.equal(normalizeUrl("https://EXAMPLE.com./a").key, "example.com/a");
    assert.equal(normalizeUrl("https://bücher.de/a").host, "xn--bcher-kva.de");
    assert.equal(normalizeUrl("https://example.com:443/a").key, "example.com/a");
    assert.equal(normalizeUrl("http://example.com:80/a").key, "example.com/a");
    assert.equal(normalizeUrl("http://example.com:8080/a").key, "example.com:8080/a");
  });

  test("3. host on a site: must be one of its hosts; www merges, subdomains stay apart", () => {
    assert.equal(key("https://www.example.com/a"), "example.com/a");
    assert.equal(normalizeUrl("https://www.example.com/a", { hosts: site }).host, "example.com");
    assert.equal(key("https://blog.example.com/a"), "blog.example.com/a");
    assert.notEqual(key("https://blog.example.com/a"), key("https://example.com/a"));
    fails("not_on_site", () => key("https://other.com/a"));
    fails("not_on_site", () => key("https://shop.example.com/a"));
    fails("not_on_site", () => key("https://example.com:8443/a"));
  });

  test("4. path: unreserved escapes decoded, other escapes upper-case, dot-segments removed", () => {
    assert.equal(key("https://example.com/%7euser/%41b"), "example.com/~user/Ab");
    assert.equal(key("https://example.com/a%2fb"), "example.com/a%2Fb");
    assert.equal(key("https://example.com/caf%c3%a9"), "example.com/caf%C3%A9");
    assert.equal(key("https://example.com/café"), "example.com/caf%C3%A9");
    assert.equal(key("https://example.com/a/./b/../c"), "example.com/a/c");
    assert.equal(key("https://example.com/a/%2e%2E/c"), "example.com/c");
    assert.equal(key("https://example.com/a|b"), "example.com/a%7Cb");
    assert.equal(key("https://example.com/a|b"), key("https://example.com/a%7cb"));
    assert.equal(key("https://example.com/100%"), "example.com/100%25");
    assert.equal(key("https://example.com/a:b@c;d=e"), "example.com/a:b@c;d=e");
  });

  test("4. path: case kept unless the site lowercases; duplicate slashes kept", () => {
    assert.equal(key("https://example.com/About"), "example.com/About");
    assert.notEqual(key("https://example.com/About"), key("https://example.com/about"));
    assert.equal(key("https://example.com/About/%2Fx", { lowercasePaths: true }), "example.com/about/%2Fx");
    assert.equal(key("https://example.com/a//b"), "example.com/a//b");
  });

  test("5. trailing slash removed except for /, unless the site keeps it", () => {
    assert.equal(key("https://example.com/a/"), "example.com/a");
    assert.equal(key("https://example.com/a//"), "example.com/a");
    assert.equal(key("https://example.com/"), "example.com/");
    assert.equal(key("https://example.com"), "example.com/");
    assert.equal(key("https://example.com/a/", { keepTrailingSlash: true }), "example.com/a/");
  });

  test("6. query: dropped, except content parameters, sorted", () => {
    assert.equal(key("https://example.com/a?b=1&c=2"), "example.com/a");
    assert.equal(key("https://example.com/?p=12&x=1", { keptParams: ["p"] }), "example.com/?p=12");
    assert.equal(
      key("https://example.com/?z=1&p=2&a=b%20c", { keptParams: ["p", "a", "z"] }),
      "example.com/?a=b%20c&p=2&z=1",
    );
    assert.equal(key("https://example.com/?a=1+2", { keptParams: ["a"] }), key("https://example.com/?a=1%202", { keptParams: ["a"] }));
  });

  test("6. tracking parameters are always removed, and returned for attribution", () => {
    const url = normalizeUrl("https://example.com/a?utm_source=chatgpt.com&UTM_Medium=x&gclid=abc&p=1", {
      hosts: site,
      keptParams: ["p", "gclid"],
    });
    assert.equal(url.key, "example.com/a?p=1");
    assert.deepEqual(url.tracking, [
      ["utm_source", "chatgpt.com"],
      ["UTM_Medium", "x"],
      ["gclid", "abc"],
    ]);
  });

  test("raw keeps how the URL looked, but query values only for content parameters", () => {
    const url = normalizeUrl("http://WWW.example.com/A/?utm_source=chatgpt.com&email=me%40x.com&p=3#top", {
      hosts: site,
      keptParams: ["p"],
    });
    assert.equal(url.key, "example.com/A?p=3");
    assert.equal(url.raw, "http://www.example.com/A/?utm_source&email&p=3");
    assert.equal(url.rawHash.length, 16);
  });

  test("7. fragment dropped; a text fragment is returned as the cited passage", () => {
    assert.equal(key("https://example.com/a#section"), "example.com/a");
    assert.equal(normalizeUrl("https://example.com/a#section").textFragment, null);
    assert.equal(normalizeUrl("https://example.com/a#:~:text=best%20bread").textFragment, "best bread");
    assert.equal(normalizeUrl("https://example.com/a#top:~:text=pre-,start,end,-post").textFragment, "start … end");
  });

  test("8. kind from the path, or the content type when known", () => {
    const kind = (url: string, contentType?: string) => normalizeUrl(url, { contentType }).kind;
    assert.equal(kind("https://example.com/robots.txt"), "robots");
    assert.equal(kind("https://example.com/llms.txt"), "llms_txt");
    assert.equal(kind("https://example.com/llms-full.txt"), "llms_txt");
    assert.equal(kind("https://example.com/sitemap.xml"), "sitemap");
    assert.equal(kind("https://example.com/post-sitemap.xml.gz"), "sitemap");
    assert.equal(kind("https://example.com/blog/feed/"), "feed");
    assert.equal(kind("https://example.com/index.rss"), "feed");
    assert.equal(kind("https://example.com/api/v1/items"), "api");
    assert.equal(kind("https://example.com/wp-json/wp/v2/posts"), "api");
    assert.equal(kind("https://example.com/data.json"), "api");
    assert.equal(kind("https://example.com/app.JS"), "asset");
    assert.equal(kind("https://example.com/logo.webp"), "asset");
    assert.equal(kind("https://example.com/guide.pdf"), "document");
    assert.equal(kind("https://example.com/blog/post"), "document");
    assert.equal(kind("https://example.com/download", "application/pdf"), "document");
    assert.equal(kind("https://example.com/x", "image/png; charset=binary"), "asset");
    assert.equal(kind("https://example.com/x", "application/rss+xml"), "feed");
    assert.equal(kind("https://example.com/robots.txt", "text/html"), "robots");
  });

  test("refuses URLs too long to be a page", () => {
    fails("too_long", () => normalizeUrl(`https://example.com/${"a".repeat(2048)}`));
    assert.equal(normalizeUrl(`https://example.com/${"a".repeat(2047)}`).path.length, 2048);
  });
});

describe("normalizeHost", () => {
  test("takes what people type and returns the url_norm host", () => {
    assert.equal(normalizeHost("Example.com"), "example.com");
    assert.equal(normalizeHost("  https://www.Example.com/ "), "www.example.com");
    assert.equal(normalizeHost("example.com."), "example.com");
    assert.equal(normalizeHost("bücher.de"), "xn--bcher-kva.de");
  });

  test("refuses anything but a host name", () => {
    fails("invalid_url", () => normalizeHost("example.com/blog"));
    fails("invalid_url", () => normalizeHost("example.com:8080"));
    fails("invalid_url", () => normalizeHost("user@example.com"));
    fails("invalid_url", () => normalizeHost("[::1]"));
    fails("invalid_url", () => normalizeHost("exa mple.com"));
    fails("unsupported_scheme", () => normalizeHost("ftp://example.com"));
  });
});
