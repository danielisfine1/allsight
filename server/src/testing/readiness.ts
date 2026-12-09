// A client's site as AllSight's fetcher sees it, for the readiness tests and
// the leak suite: files by URL behind a fake fetch (robots.txt, llms.txt,
// sitemaps, pages, redirects), each request remembered with its headers, and
// a fake headless browser that returns a page's rendered DOM. Requests go
// nowhere near the network.

import { currentTransports, setTransports } from "../providers.ts";
import type { Renderer } from "../sitefetch/render.ts";
import { fetchSite } from "../sitefetch/run.ts";

export type FakeFile = { status?: number; body?: string; headers?: Record<string, string>; location?: string };

export type FakeSite = {
  files: Map<string, FakeFile>;
  rendered: Map<string, string>;
  requests: { url: string; headers: Record<string, string> }[];
  fetch: typeof fetch;
  renderer: Renderer;
};

export function fakeSite(files: Record<string, FakeFile>, rendered: Record<string, string> = {}): FakeSite {
  const site: FakeSite = {
    files: new Map(Object.entries(files)),
    rendered: new Map(Object.entries(rendered)),
    requests: [],
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      site.requests.push({ url, headers });
      const file = site.files.get(url);
      if (!file) return new Response("Not found", { status: 404, headers: { "content-type": "text/html" } });
      if (file.location) return new Response(null, { status: file.status ?? 301, headers: { location: file.location } });
      const etag = file.headers?.etag;
      if (etag && headers["if-none-match"] === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(file.body ?? "", { status: file.status ?? 200, headers: file.headers ?? {} });
    }) as typeof fetch,
    renderer: {
      async render(url) {
        const html = site.rendered.get(url) ?? site.files.get(url)?.body ?? "";
        return { status: site.files.has(url) ? (site.files.get(url)!.status ?? 200) : 404, finalUrl: url, html, error: null, requests: 3, blocked: 1, durationMs: 5 };
      },
    },
  };
  return site;
}

/** Points the fetcher and the renderer at a fake site, with no spacing between requests. Returns a function that puts things back. */
export function pointAtFakeSite(site: FakeSite, options: { renderer?: boolean } = {}): () => void {
  const before = currentTransports();
  const interval = process.env.SITE_FETCH_INTERVAL_MS;
  process.env.SITE_FETCH_INTERVAL_MS = "0";
  setTransports({ ...before, site: site.fetch, renderer: options.renderer === false ? null : site.renderer });
  return () => {
    setTransports(before);
    if (interval === undefined) delete process.env.SITE_FETCH_INTERVAL_MS;
    else process.env.SITE_FETCH_INTERVAL_MS = interval;
  };
}

export const ROBOTS_V1 = [
  "User-agent: GPTBot",
  "Disallow: /",
  "",
  "User-agent: *",
  "Dissallow: /tmp/",
  "Disallow: /admin/",
].join("\n");

export const ROBOTS_V2 = (host: string) =>
  ["User-agent: PerplexityBot", "User-agent: Perplexity-User", "Disallow: /", "", "User-agent: *", "Disallow: /admin/", `Sitemap: https://${host}/sitemap.xml`].join("\n");

export function page(host: string, title: string, extra = ""): string {
  return `<!DOCTYPE html><html lang="en"><head><title>${title} · Example Coffee</title>
<meta name="description" content="Specialty coffee roasted in Madrid every Tuesday, shipped across the EU in two days.">
<link rel="canonical" href="https://${host}${title === "Home" ? "/" : `/${title.toLowerCase()}`}">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Example Coffee","url":"https://${host}/","logo":"https://${host}/logo.png","telephone":"+34 600 000 000"}</script>
</head><body><h1>${title}</h1><p>Example Coffee roasts specialty coffee in Madrid. ${extra}</p><a href="tel:+34600000000">Call</a></body></html>`;
}

/** The files of a small, mostly healthy site on host. */
export function siteFiles(host: string): Record<string, FakeFile> {
  const base = `https://${host}`;
  return {
    [`${base}/robots.txt`]: { body: ROBOTS_V1, headers: { "content-type": "text/plain", etag: '"v1"' } },
    [`${base}/llms.txt`]: { body: `# Example Coffee\n\n> Coffee from Madrid.\n\n## Pages\n- [Pricing](${base}/pricing): plans\n- [Gone](${base}/gone)\n`, headers: { "content-type": "text/plain" } },
    [`${base}/sitemap.xml`]: {
      body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base}/</loc><lastmod>2026-10-01</lastmod></url><url><loc>${base}/pricing</loc><lastmod>2026-10-02</lastmod></url><url><loc>${base}/old</loc></url></urlset>`,
      headers: { "content-type": "application/xml" },
    },
    [`${base}/`]: { body: page(host, "Home"), headers: { "content-type": "text/html" } },
    [`${base}/pricing`]: { body: page(host, "Pricing"), headers: { "content-type": "text/html" } },
    [`${base}/old`]: { status: 301, location: `${base}/pricing` },
    [`${base}/hidden`]: { body: page(host, "Hidden"), headers: { "content-type": "text/html", "x-robots-tag": "noindex" } },
  };
}

/**
 * Readiness rows for a site, as the leak suite needs them: a watched page,
 * two fetch runs with different robots.txt files (so a version, its lines, a
 * detected change, the day's checks and a page score all exist).
 */
export async function readinessSkeleton(
  h: { ok(path: string, body: Record<string, unknown>): Promise<any> }, // eslint-disable-line @typescript-eslint/no-explicit-any
  userId: string,
  site: { clientId: string; siteId: string; host: string },
): Promise<{ pageId: string; changeId: string | null }> {
  const fake = fakeSite(siteFiles(site.host), { [`https://${site.host}/pricing`]: page(site.host, "Pricing", "Rendered extra words appear here.") });
  const restore = pointAtFakeSite(fake);
  try {
    const watched = await h.ok("/internal/readiness/watch", { userId, siteId: site.siteId, url: "/pricing", watched: true });
    await fetchSite({ clientId: site.clientId, siteId: site.siteId, force: true });
    fake.files.set(`https://${site.host}/robots.txt`, { body: ROBOTS_V2(site.host), headers: { "content-type": "text/plain", etag: '"v2"' } });
    await fetchSite({ clientId: site.clientId, siteId: site.siteId, force: true });
    const list = await h.ok("/internal/decisions/list", { userId, siteId: site.siteId });
    return { pageId: watched.pageId, changeId: list.toReview[0]?.id ?? null };
  } finally {
    restore();
  }
}
