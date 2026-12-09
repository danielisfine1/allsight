// llms_txt@1, sitemap@1 and html@1 on small files of each shape, good and
// broken.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readHtml, textCoverage, meta } from "./html.ts";
import { parseLlms } from "./llms.ts";
import { parseSitemap } from "./sitemap.ts";

describe("llms.txt", () => {
  const good = [
    "# Example Coffee",
    "",
    "> Specialty coffee roaster in Madrid, shipping across the EU.",
    "",
    "Wholesale enquiries go through the contact page.",
    "",
    "## Docs",
    "- [Brewing guide](https://www.example.com/guides/brewing): how we brew",
    "- [Shipping](/shipping)",
    "",
    "## Optional",
    "- [Blog](https://www.example.com/blog)",
  ].join("\n");

  test("the community format: H1, summary, sections of links", () => {
    const p = parseLlms(good, "https://www.example.com/llms.txt");
    assert.equal(p.title, "Example Coffee");
    assert.match(p.summary!, /Madrid/);
    assert.deepEqual(p.sections.map((s) => [s.title, s.links]), [["Docs", 2], ["Optional", 1]]);
    assert.equal(p.links[1]!.url, "https://www.example.com/shipping");
    assert.equal(p.links[0]!.notes, "how we brew");
    assert.deepEqual(p.issues, []);
  });

  test("no H1, a broken list item, an HTML page", () => {
    const p = parseLlms("Welcome to our site\n## Pages\n- Home page\n", "https://www.example.com/llms.txt");
    assert.equal(p.title, null);
    assert.ok(p.issues.some((i) => i.severity === "error" && /H1/.test(i.issue)));
    assert.ok(p.issues.some((i) => i.line === 3 && /links/.test(i.issue)));
    assert.ok(parseLlms("<!DOCTYPE html><html><body>app</body></html>", "https://x.example/llms.txt").html);
  });
});

describe("sitemaps", () => {
  test("a urlset with lastmod", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://www.example.com/</loc><lastmod>2026-10-01</lastmod></url>
  <url><loc>https://www.example.com/a?x=1&amp;y=2</loc><lastmod>2026-10-02T09:30:00+00:00</lastmod></url>
  <url><loc><![CDATA[https://www.example.com/b]]></loc></url>
</urlset>`;
    const p = parseSitemap(xml, "https://www.example.com/sitemap.xml");
    assert.equal(p.kind, "urlset");
    assert.equal(p.count, 3);
    assert.equal(p.withLastmod, 2);
    assert.equal(p.entries[1]!.loc, "https://www.example.com/a?x=1&y=2");
    assert.equal(p.entries[2]!.loc, "https://www.example.com/b");
    assert.deepEqual(p.issues, []);
  });

  test("an index, BD's build-date lastmods, other hosts, bad dates", () => {
    const index = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://www.example.com/s-1.xml</loc></sitemap></sitemapindex>`;
    assert.equal(parseSitemap(index, "https://www.example.com/sitemap.xml").kind, "sitemapindex");
    const urls = Array.from({ length: 12 }, (_, i) => `<url><loc>https://${i === 0 ? "other.example.org" : "www.example.com"}/p${i}</loc><lastmod>${i === 1 ? "yesterday" : "2026-09-23T21:30:00+00:00"}</lastmod></url>`).join("");
    const p = parseSitemap(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, "https://www.example.com/sitemap.xml");
    assert.equal(p.offHost, 1);
    assert.equal(p.invalidLastmod, 1);
    assert.ok(!p.sameLastmod);
    const same = Array.from({ length: 12 }, (_, i) => `<url><loc>https://www.example.com/p${i}</loc><lastmod>2026-09-23</lastmod></url>`).join("");
    assert.ok(parseSitemap(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${same}</urlset>`, "https://www.example.com/s.xml").sameLastmod);
  });

  test("text sitemaps, HTML and nothing", () => {
    assert.equal(parseSitemap("https://www.example.com/\nhttps://www.example.com/a\n", "https://www.example.com/sitemap.txt").count, 2);
    assert.match(parseSitemap("<!DOCTYPE html><html></html>", "https://www.example.com/sitemap.xml").issues[0]!.issue, /HTML/);
    assert.equal(parseSitemap(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`, "https://x.example/s.xml").issues[0]!.severity, "error");
    assert.match(parseSitemap("<urlset><url><loc>/relative</loc></url></urlset>", "https://x.example/s.xml").issues.map((i) => i.issue).join(" "), /full URL/);
  });
});

describe("html", () => {
  const page = `<!DOCTYPE html>
<html lang="es">
<head>
  <title>Café Example &amp; Co · Madrid</title>
  <meta name="description" content="Specialty coffee, roasted in Madrid.">
  <meta name="robots" content="max-snippet:-1, max-image-preview:large">
  <meta name="GPTBot" content="noindex">
  <meta property="og:site_name" content="Café Example">
  <link rel="canonical" href="https://www.example.com/">
  <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Café Example","telephone":"+34 600 000 000"},{"@type":["WebPage"],"name":"Home"}]}</script>
  <script type="application/ld+json">{ broken </script>
  <style>h1 { color: red }</style>
</head>
<body>
  <svg><title>logo</title><text>ignored</text></svg>
  <h1>Coffee <em>roasted</em> in Madrid</h1>
  <p>We roast every Tuesday.<!-- not this --></p>
  <h3>Skipped a level</h3>
  <div itemscope itemtype="https://schema.org/LocalBusiness"><span>Shop</span></div>
  <p>Updated <time datetime="2026-10-01">1 October 2026</time></p>
  <p data-nosnippet>Private note</p>
  <a href="tel:+34 600 000 000">Call</a> <a href="mailto:Hola@Example.com?subject=hi">Write</a>
  <script>document.write("not text")</script>
  <noscript>Please enable JavaScript</noscript>
</body>
</html>`;
  const f = readHtml(page);

  test("head: title, metas, canonical", () => {
    assert.equal(f.lang, "es");
    assert.equal(f.title, "Café Example & Co · Madrid");
    assert.equal(meta(f, "description"), "Specialty coffee, roasted in Madrid.");
    assert.equal(meta(f, "gptbot"), "noindex");
    assert.equal(meta(f, "og:site_name"), "Café Example");
    assert.equal(f.canonical, "https://www.example.com/");
    assert.equal(f.canonicals, 1);
  });

  test("structured data: JSON-LD with a graph, a broken block, microdata", () => {
    assert.equal(f.jsonLd.length, 2);
    assert.ok(f.jsonLd[0]!.ok);
    assert.deepEqual(f.jsonLd[0]!.items.map((i) => i.types[0]), ["Organization", "WebPage"]);
    assert.equal(f.jsonLd[1]!.ok, false);
    assert.deepEqual(f.microdataTypes, ["LocalBusiness"]);
  });

  test("body: headings, text without scripts, svg or comments, times, contacts", () => {
    assert.deepEqual(f.headings, [
      { level: 1, text: "Coffee roasted in Madrid" },
      { level: 3, text: "Skipped a level" },
    ]);
    assert.match(f.text, /We roast every Tuesday/);
    assert.doesNotMatch(f.text, /not this|not text|ignored|logo|color: red|enable JavaScript/);
    assert.equal(f.noscriptText, "Please enable JavaScript");
    assert.deepEqual(f.times, [{ datetime: "2026-10-01", text: "1 October 2026" }]);
    assert.equal(f.dataNosnippet, 1);
    assert.deepEqual(f.tel, ["+34 600 000 000"]);
    assert.deepEqual(f.mailto, ["hola@example.com"]);
    assert.equal(f.scripts, 3);
  });

  test("an app shell", () => {
    const shell = readHtml(`<html><head><title>App</title></head><body><div id="root"></div><script src="/main.js"></script></body></html>`);
    assert.ok(shell.emptyAppRoot);
    assert.equal(shell.words, 0);
  });

  test("text coverage: how much of the rendered text the HTML already had", () => {
    assert.equal(textCoverage("one two three", "one two three").coverage, 1);
    const half = textCoverage("alpha beta", "alpha beta gamma delta");
    assert.equal(half.coverage, 0.5);
    assert.equal(half.renderedWords, 4);
    assert.equal(textCoverage("", "").coverage, 1);
  });
});
