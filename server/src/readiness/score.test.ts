// page_score@1 on small pages: the weights add up to 100, a pass earns its
// weight, a warn half, a fail nothing, checks that don't apply are left out;
// and each check on the page shape it is about.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readHtml } from "../sitefetch/html.ts";
import { scorePage, WEIGHTS, type ScoreInput } from "./score.ts";

const host = "www.example.com";

function input(html: string, extra: Partial<ScoreInput> = {}): ScoreInput {
  return {
    url: `https://${host}/pricing`,
    raw: { status: 200, error: null, html, finalUrl: `https://${host}/pricing` },
    rendered: null,
    brands: ["Example Coffee"],
    home: null,
    otherTitles: [],
    ...extra,
  };
}

const good = `<!DOCTYPE html><html><head><title>Pricing · Example Coffee</title>
<meta name="description" content="Plans for cafés and offices: weekly deliveries of coffee roasted in Madrid.">
<link rel="canonical" href="https://${host}/pricing">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Office plan","image":"https://${host}/p.jpg","description":"Weekly beans","brand":"Example Coffee","offers":{"@type":"Offer","price":"20"}}</script>
</head><body><h1>Pricing</h1><h2>Plans</h2><p>Example Coffee delivers every week.</p></body></html>`;

const status = (r: ReturnType<typeof scorePage>, id: string) => r.checks.find((c) => c.id === id)?.status;

describe("page_score@1", () => {
  test("the weights add up to 100, and a page that does everything scores 100", () => {
    assert.equal(Object.values(WEIGHTS).reduce((s, w) => s + w, 0), 100);
    const r = scorePage(input(good));
    assert.equal(r.score, 100, JSON.stringify(r.checks.filter((c) => c.status !== "pass" && c.status !== "info")));
    assert.equal(r.pageType, "Product");
    assert.equal(r.renderedMethod, "raw_html_heuristic");
    // A pricing page isn't dated: not scored, not counted.
    assert.equal(status(r, "visible_date"), "info");
  });

  test("score = earned ÷ applicable × 100", () => {
    const noDescription = scorePage(input(good.replace(/<meta name="description"[^>]*>/, "")));
    assert.equal(status(noDescription, "description"), "fail");
    // 7 of 90 applicable points lost.
    assert.equal(noDescription.score, Math.round(((90 - 7) / 90) * 100));
    const longTitle = scorePage(input(good.replace("Pricing · Example Coffee", `Pricing · ${"very ".repeat(15)}long · Example Coffee`)));
    assert.equal(status(longTitle, "title"), "warn");
    assert.equal(longTitle.score, Math.round(((90 - 4) / 90) * 100));
  });

  test("an app shell fails readable without JavaScript, judged from the HTML alone", () => {
    const shell = scorePage(input(`<html><head><title>Pricing · Example Coffee</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>`));
    assert.equal(status(shell, "js_readable"), "fail");
    assert.match(shell.checks[0]!.evidence.map((e) => e.detail).join(" "), /no headless browser/);
  });

  test("with a renderer: the share of the rendered text the HTML already had", () => {
    const rendered = good.replace("<p>Example Coffee delivers every week.</p>", `<p>Example Coffee delivers every week.</p><div>${"Fresh beans roasted and shipped from Madrid. ".repeat(30)}</div>`);
    const r = scorePage(input(good, { rendered: { html: rendered, error: null } }));
    assert.equal(r.renderedMethod, "headless_browser");
    assert.equal(status(r, "js_readable"), "fail");
    assert.match(r.checks[0]!.summary, /Only \d+% of the text/);
    const same = scorePage(input(good, { rendered: { html: good, error: null } }));
    assert.equal(status(same, "js_readable"), "pass");
    // A renderer error falls back to the HTML, and says so.
    const failed = scorePage(input(good, { rendered: { html: "", error: "timeout" } }));
    assert.equal(failed.renderedMethod, "raw_html_heuristic");
  });

  test("structured data: missing, broken, incomplete for its type", () => {
    const none = scorePage(input(good.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, "")));
    assert.equal(status(none, "schema_present"), "fail");
    const broken = scorePage(input(good.replace('"@type":"Product"', '"@type":"Product",,')));
    assert.equal(status(broken, "schema_valid"), "fail");
    const article = scorePage(
      input(good.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, `<script type="application/ld+json">{"@context":"https://schema.org","@type":"BlogPosting","headline":"News"}</script>`)),
    );
    assert.equal(article.pageType, "BlogPosting");
    assert.equal(status(article, "schema_complete"), "fail");
    assert.match(article.checks.find((c) => c.id === "schema_complete")!.summary, /datePublished, author/);
    // An article is dated: no date at all fails.
    assert.equal(status(article, "visible_date"), "fail");
  });

  test("headings, canonical, dates", () => {
    assert.equal(status(scorePage(input(good.replace("<h1>Pricing</h1>", ""))), "headings"), "fail");
    assert.equal(status(scorePage(input(good.replace("<h2>Plans</h2>", "<h4>Plans</h4>"))), "headings"), "warn");
    assert.equal(status(scorePage(input(good.replace(`href="https://${host}/pricing"`, `href="https://${host}/"`))), "canonical"), "warn");
    assert.equal(status(scorePage(input(good.replace(/<link rel="canonical"[^>]*>/, ""))), "canonical"), "warn");
    const blog = scorePage(input(good, { url: `https://${host}/blog/beans`, raw: { status: 200, error: null, html: good.replace("<h2>Plans</h2>", '<p>Posted <time datetime="2026-10-01">1 October 2026</time></p>'), finalUrl: `https://${host}/blog/beans` } }));
    assert.equal(status(blog, "visible_date"), "pass");
  });

  test("brand and contact details against the home page", () => {
    const home = readHtml(`<html><body><a href="tel:+34 600 000 000">Call</a><a href="mailto:hola@example.com">Mail</a></body></html>`);
    const same = scorePage(input(good.replace("</body>", '<a href="tel:+34600000000">Call</a></body>'), { home }));
    assert.equal(status(same, "brand_contact"), "pass");
    const other = scorePage(input(good.replace("</body>", '<a href="tel:+34 699 999 999">Call</a></body>'), { home }));
    assert.equal(status(other, "brand_contact"), "warn");
    const noBrand = scorePage(input(good.replaceAll("Example Coffee", "Us"), { brands: ["Example Coffee"] }));
    assert.equal(status(noBrand, "brand_contact"), "warn");
  });

  test("a page that didn't answer has no score, and says why", () => {
    const r = scorePage({ ...input(good), raw: { status: 404, error: null, html: null, finalUrl: null } });
    assert.equal(r.score, null);
    assert.equal(r.error, "The page answered 404.");
  });
});
