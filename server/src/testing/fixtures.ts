// Recorded provider answers as transports (providers.ts setTransports), for
// the pipeline tests and the keyless smoke run. Everything comes from the
// Wave 1 fixtures (real response shapes, some recorded from real APIs):
//
//   Cloudflare  token verify, the zone list, the zone's adaptive settings,
//               and the recorded crawler rows, re-dated into whatever hour
//               window a query asks for (one copy per UTC day, each at a
//               fixed hour, counts varied by day so the series isn't flat)
//   OpenAI      the recorded web-search response
//   Anthropic   a web-search answer in the documented shape (Claude Haiku 5.5)
//   Perplexity  a web-search answer in the documented shape (perplexity/sonar)
//
// Both are re-hosted: "tallyboard.com" becomes the test site's host, so
// every run can use its own site (a host belongs to one live site, BR7).

import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

export const FIXTURE_ZONE_ID = "023e105f4ecef8ad9ca31a8372d0c353";
export const FIXTURE_TOKEN = "cfut_fixture_token_0123456789abcdefghijklmnop";

const rehost = (text: string, host: string) => text.replaceAll("tallyboard.com", host);

type Group = { count: number; avg: unknown; confidence: { count: { estimate: number; lower: number; upper: number; sampleSize: number } }; dimensions: Record<string, unknown> };

const TEMPLATES: Group[] = ["crawlers-2026-10-18-page-1.json", "crawlers-2026-10-18-page-2.json", "crawlers-2026-10-19.json"].flatMap(
  (file) => (JSON.parse(read(`../cloudflare/fixtures/${file}`)) as { data: { viewer: { zones: Array<{ httpRequestsAdaptiveGroups: Group[] }> } } }).data
    .viewer.zones[0]!.httpRequestsAdaptiveGroups,
);

const DAY = 86_400_000;

/** The recorded rows, one copy per UTC day in [from, to), each at its fixed hour. */
export function crawlerGroups(from: Date, to: Date, host: string): Group[] {
  const groups: Group[] = [];
  for (let day = Math.floor(from.getTime() / DAY) * DAY; day < to.getTime(); day += DAY) {
    const dayIndex = Math.floor(day / DAY);
    TEMPLATES.forEach((template, i) => {
      const at = day + ((3 + i * 4) % 24) * 3_600_000;
      if (at < from.getTime() || at >= to.getTime()) return;
      const factor = 1 + ((dayIndex * 7 + i * 3) % 5) / 10;
      const count = Math.round(template.count * factor);
      const c = template.confidence.count;
      const dimensions = { ...template.dimensions };
      delete dimensions.date;
      groups.push({
        count,
        avg: template.avg,
        confidence: { count: { estimate: count, lower: Math.round(c.lower * factor * 10) / 10, upper: Math.round(c.upper * factor * 10) / 10, sampleSize: c.sampleSize } },
        dimensions: {
          ...dimensions,
          clientRequestHTTPHost: String(dimensions.clientRequestHTTPHost).replace("tallyboard.com", host),
          datetimeHour: new Date(at).toISOString().replace(".000Z", "Z"),
        },
      });
    });
  }
  return groups.sort((a, b) => String(a.dimensions.datetimeHour).localeCompare(String(b.dimensions.datetimeHour)));
}

const json = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/json" } });

/**
 * A Cloudflare API for one zone serving `host`. Tokens other than
 * FIXTURE_TOKEN are rejected the way Cloudflare does (recorded 401).
 */
export function fakeCloudflare(host: string, options: { analyticsRead?: boolean; calls?: string[] } = {}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    options.calls?.push(`${init?.method ?? "GET"} ${url.pathname}`);
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${FIXTURE_TOKEN}`) {
      return url.pathname.endsWith("/graphql") ? json(read("../cloudflare/fixtures/graphql-invalid-token.json"), 401) : json(read("../cloudflare/fixtures/rest-unauthorized.json"), 401);
    }
    if (url.pathname.endsWith("/user/tokens/verify")) return json(read("../cloudflare/fixtures/token-verify.json"));
    if (url.pathname.endsWith("/zones")) return json(rehost(read(`../cloudflare/fixtures/zones-page-${url.searchParams.get("page") ?? "1"}.json`), host));
    if (url.pathname.endsWith("/graphql")) {
      const query = (JSON.parse(String(init?.body)) as { query: string }).query;
      if (query.includes("ZoneAdaptiveSettings")) {
        return options.analyticsRead === false ? json(read("../cloudflare/fixtures/error-not-authorized.json"), 403) : json(read("../cloudflare/fixtures/settings.json"));
      }
      const from = /datetime_geq: "([^"]+)"/.exec(query)?.[1];
      const to = /datetime_lt: "([^"]+)"/.exec(query)?.[1];
      // Keyset paging: everything fits on the first page, so a page after a row is empty.
      const groups = from && to && !/_gt:/.test(query) ? crawlerGroups(new Date(from), new Date(to), host) : [];
      return json(JSON.stringify({ data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: groups }] } }, errors: null }));
    }
    return json(JSON.stringify({ success: false, errors: [{ code: 7003, message: "No route for that URI" }] }), 404);
  }) as typeof fetch;
}

/**
 * OpenAI's Responses API answering with the recorded search response.
 * `failFirst` answers that many calls with the recorded 429 first.
 */
export function fakeOpenAi(host: string, options: { failFirst?: number; calls?: string[] } = {}): typeof fetch {
  let failures = options.failFirst ?? 0;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    options.calls?.push(String(input));
    if (failures > 0) {
      failures--;
      return new Response(read("../engine/openai/fixtures/error-rate-limit.json"), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "1", "x-request-id": "req_fixture_429" },
      });
    }
    void init;
    return new Response(rehost(read("../engine/openai/fixtures/response-search.json"), host), {
      status: 200,
      headers: { "content-type": "application/json", "x-request-id": "req_fixture" },
    });
  }) as typeof fetch;
}

/** A provider answering every call with one fixture body, re-hosted; `failFirst` calls get `failure` first. */
function fixedAnswer(path: string, host: string, requestId: [string, string], options: { failFirst?: number; failure?: { status: number; path: string }; calls?: string[] }): typeof fetch {
  let failures = options.failFirst ?? 0;
  return (async (input: string | URL | Request) => {
    options.calls?.push(String(input));
    if (failures > 0 && options.failure) {
      failures--;
      return new Response(read(options.failure.path), { status: options.failure.status, headers: { "content-type": "application/json", "retry-after": "1" } });
    }
    return new Response(rehost(read(path), host), { status: 200, headers: { "content-type": "application/json", [requestId[0]]: requestId[1] } });
  }) as typeof fetch;
}

/** Anthropic's Messages API answering with the Haiku web-search fixture (529 overloaded first, `failFirst` times). */
export const fakeAnthropic = (host: string, options: { failFirst?: number; calls?: string[] } = {}) =>
  fixedAnswer("../engine/anthropic/fixtures/response-search.json", host, ["request-id", "req_fixture_anthropic"], {
    ...options,
    failure: { status: 529, path: "../engine/anthropic/fixtures/error-overloaded.json" },
  });

/** Perplexity's Agent API answering with the Sonar web-search fixture (429 first, `failFirst` times). */
export const fakePerplexity = (host: string, options: { failFirst?: number; calls?: string[] } = {}) =>
  fixedAnswer("../engine/perplexity/fixtures/response-search.json", host, ["x-request-id", "req_fixture_perplexity"], {
    ...options,
    failure: { status: 429, path: "../engine/perplexity/fixtures/error-rate-limit.json" },
  });
