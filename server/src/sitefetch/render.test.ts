// The headless renderer against a real Chrome, only when RENDERER_URL is set
// (a chromedp/headless-shell container: deploy/compose.yml `renderer`, or
//   docker run --rm -d -p 127.0.0.1:9222:9222 --memory 512m chromedp/headless-shell:156.0.8078.36
// then RENDERER_URL=http://127.0.0.1:9222). It renders a public page with
// AllSight's user agent and refuses one on a private address. Skipped
// without a renderer, like the providers' smoke scripts without keys.

import assert from "node:assert/strict";
import { test } from "node:test";
import { rendererUrl } from "../config.ts";
import { userAgent } from "./fetch.ts";
import { cdpRenderer } from "./render.ts";

const endpoint = rendererUrl();

test("renders a public page and refuses a private one", { skip: endpoint ? false : "RENDERER_URL isn't set" }, async () => {
  const renderer = cdpRenderer(endpoint);
  const page = await renderer.render("https://example.com/", { userAgent: userAgent(), timeoutMs: 20_000 });
  assert.equal(page.error, null);
  assert.equal(page.status, 200);
  assert.match(page.html, /<title>Example Domain<\/title>/);
  const local = await renderer.render("http://127.0.0.1:4050/health", { userAgent: userAgent() });
  assert.match(local.error ?? "", /not a public host/);
  assert.equal(local.html, "");
});
