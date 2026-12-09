# @allsight/next

Shows AllSight which AI crawlers visit your Next.js site, which pages they fetch, and which visitors arrive from AI assistants. One call in your `proxy.ts` (Next 16) or `middleware.ts` (Next 14 and 15). No dependencies. It runs on the Node.js and edge runtimes.

It looks at every request's user agent, referrer and `utm_source`. AI crawlers (GPTBot, ClaudeBot, PerplexityBot, Googlebot and the rest of AllSight's list) and visitors from AI assistants (ChatGPT, Perplexity, Gemini, Copilot, …) are sent to AllSight after the response has gone. Everything else is ignored on the spot.

## Install

Commit the package file into your repository and install it from there, so your build never depends on AllSight being reachable:

```sh
mkdir -p vendor
curl -fsSL -o vendor/allsight-next-0.1.0.tgz https://<AllSight host>/pkg/allsight-next-0.1.0.tgz
npm install ./vendor/allsight-next-0.1.0.tgz   # package.json: "file:vendor/allsight-next-0.1.0.tgz"
```

Installing straight from the URL (`npm install https://<AllSight host>/pkg/allsight-next-0.1.0.tgz`) also works, but npm 12 refuses remote tarballs by default (`allow-remote = "none"`): you'd need `--allow-remote=all` or the same in `.npmrc`, which loosens that rule for every package. Once the package is on npm, this will be `npm install @allsight/next`.

Then set two environment variables. AllSight shows both when you add a site.

```sh
ALLSIGHT_KEY=as_live_…                     # the site's ingest key
ALLSIGHT_ENDPOINT=https://<AllSight host>  # /v1/events is added
```

## Next 16: `proxy.ts`

Create `proxy.ts` next to your `app` folder (or in `src/`):

```ts
// proxy.ts
import type { NextFetchEvent, NextRequest } from "next/server";
import { allsight } from "@allsight/next";

export function proxy(request: NextRequest, event: NextFetchEvent) {
  allsight(request, event);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot)$).*)"],
};
```

## Next 14 and 15: `middleware.ts`

```ts
// middleware.ts
import type { NextFetchEvent, NextRequest } from "next/server";
import { allsight } from "@allsight/next";

export function middleware(request: NextRequest, event: NextFetchEvent) {
  allsight(request, event);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot)$).*)"],
};
```

Next 15.5 middleware can also run on Node.js (`runtime: "nodejs"` in `config`). Both runtimes work.

## You already have a proxy or middleware

Add one line at the top of your function, and the `event` parameter if it isn't there yet:

```ts
// proxy.ts, when you already have one
export function proxy(request: NextRequest, event: NextFetchEvent) {
  allsight(request, event);
  // …your existing code, unchanged
}
```

Or wrap your handler. It gets the same arguments, and its result is returned as is:

```ts
import { withAllSight } from "@allsight/next";

export default withAllSight(yourMiddleware);
```

AllSight needs to see every page, plus `robots.txt`, `sitemap.xml` and `llms.txt`, so use its matcher. If your own logic only ran on some paths (`/dashboard/:path*`, say), keep that limit in code:

```ts
export function middleware(request: NextRequest, event: NextFetchEvent) {
  allsight(request, event);
  if (!request.nextUrl.pathname.startsWith("/dashboard")) return;
  // …your existing code
}
```

**Why the matcher is written out:** Next reads `config.matcher` from your file without running it, so it has to be a literal there. Importing it, or building it from a variable, doesn't work. The package exports the same string as `matcher` for reference. It covers everything except Next's build output (`/_next/static`, `/_next/image`), images and fonts. The library skips those paths itself too, so a wider matcher costs nothing.

## Verify

Start the app once with `ALLSIGHT_VERIFY=1`. The first request it serves sends one `test` event, which AllSight shows under "Verify installation" and never counts. The answer is logged:

```
[allsight] verify: test event accepted by allsight.example.com (202). Installed; unset ALLSIGHT_VERIFY.
```

If it isn't accepted, the log line says why (a wrong or revoked key, or no answer from the endpoint). Turn `ALLSIGHT_VERIFY` off afterwards. Each new server instance sends its own test event.

To see a crawler event arrive, request any page as GPTBot:

```sh
curl -A "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)" https://your-site.example/
```

## Turn it off

Set `ALLSIGHT_DISABLED=1`, or remove `ALLSIGHT_KEY`. Either way the library does nothing at all: no checks, no network.

## Options

`allsight(request, event, options)` and `withAllSight(handler, options)` take the same options:

| Option | Default | |
| --- | --- | --- |
| `key` | `ALLSIGHT_KEY` | The site's ingest key |
| `endpoint` | `ALLSIGHT_ENDPOINT` | AllSight's address. Must be `https` (plain `http` works only for `localhost`) |
| `disabled` | `ALLSIGHT_DISABLED=1` | Turns the library off |
| `sendHumanReferrals` | `true` | Also send visitors who came from an AI assistant |
| `forwardIp` | `false` | Send those visitors' IP addresses (AllSight shortens them on arrival). Crawlers' IPs are always sent: AllSight checks them against each operator's published ranges |
| `verify` | `ALLSIGHT_VERIFY=1` | Send one test event on the first request |

## What it sends, and what it never touches

Each event follows AllSight's ingest event v1: the time, method, scheme, host, path and query as received, the user agent and referrer, the client IP (crawlers only, unless `forwardIp`), a short list of headers (`accept`, `accept-language`, `from`, the Web Bot Auth `signature*` headers, `cf-ipcountry`, and for crawlers the proxy IP headers), and which rule matched (`ua:GPTBot`, `ref:chatgpt.com`, `utm:chatgpt.com`).

It never reads cookies, `authorization` or request bodies, and never changes the request or the response. Proxy runs before the page is rendered, so status codes aren't sent.

**It can't slow down or break your site:**

- The only work during the request is the user-agent, referrer and `utm_source` check, about a microsecond (the tests measure it).
- Sending happens in `event.waitUntil`, after the response, with `fetch`. Events from a warm instance are batched (20 events or 2 seconds). Each POST has a 1 second timeout, with no retries.
- At most 200 events wait in memory. Past that they're dropped. After 5 failed sends in a row it stays quiet for 10 minutes, and it honours `429 Retry-After`.
- Every error inside the library is caught. `allsight()` never throws.

If AllSight is unreachable, events are lost. That's the trade for never holding up your site.

## Requirements

Next.js 14.2 or later, App Router or Pages Router. Tested with `next start` on Next 14.2 (edge middleware), 15.5 (edge and Node.js middleware), 16.2 and 16.4 (proxy). Vercel should behave the same way (it honours `waitUntil`, and the environment variables are read in the form its edge runtime needs), but it hasn't been tested there yet. Static exports have no proxy, so they can't use it.

## Development

```sh
npm run build              # dist/ (ESM + types)
npm test                   # filter, event shape, transport, the never-hurt suite and the benchmark
npm run test:integration   # builds real Next 14, 15 and 16 apps with the packed library (needs the npm registry, a few minutes)
npm pack                   # allsight-next-<version>.tgz: dist/ only, no install scripts
```

The user-agent list is the AllSight server's crawler registry (`server/src/crawlers/registry.ts`), and a test fails when the two drift apart.
