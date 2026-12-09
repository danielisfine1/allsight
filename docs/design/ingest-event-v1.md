# Ingest event v1 (the contract every in-site collector sends)

Status: approved for Release 1 (D20, D23), 2026-10-19. One schema for every adapter that runs inside a client's site: the BD widget (`collectors/bd/`), `@allsight/next` (`packages/allsight-next/`), and later Express / WordPress. The ingest endpoint (`server/`) accepts exactly this. Changing it means `v2`, never an edit to `v1`.

## Transport

- `POST {AllSight ingest base}/v1/events`, HTTPS only, `Content-Type: application/json`.
- `Authorization: Bearer <site ingest key>`. The key is per site, write-only (it can send events and nothing else), shown once when created in AllSight, stored by AllSight as a hash. Keys look like `as_live_<32 base62 chars>`; collectors treat them as opaque.
- Body: `{ "v": 1, "collector": {…}, "events": [ … ] }` with 1–50 events (the BD widget sends 1; the Next library may batch within one instance).
- Responses: `202` accepted (queued; the body may be empty); `400` invalid body (`{error, detail}`); `401` bad or revoked key; `413` too large (max 64 KB); `429` rate-limited (`Retry-After` seconds). Collectors never retry inside a request: on any non-2xx or timeout they drop the batch, and a run of failures opens their circuit breaker.

## `collector`

| Field | Type | Example |
| --- | --- | --- |
| `name` | `"bd-widget"` \| `"allsight-next"` \| … | `"bd-widget"` |
| `version` | semver string | `"1.0.0"` |
| `platform` | free text, for support | `"BD LiteSpeed PHP 8.2"`, `"next 15.5.19 node"` |

## Event

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string (UUID v4 or 26-char ULID) | yes | Made by the collector; AllSight de-duplicates on `(site, id)` |
| `ts` | string, RFC 3339 with ms, UTC | yes | When the request arrived at the site (event time) |
| `kind` | `"crawler"` \| `"ai_referral"` \| `"test"` | yes | `test` comes from "Verify installation"; never counted |
| `method` | string | yes | `GET`, `HEAD`, … |
| `scheme` | `"https"` \| `"http"` | yes | |
| `host` | string | yes | As received (`Host` header), lower-case |
| `path` | string | yes | Path only, as received (not decoded) |
| `query` | string | no | Raw query string without `?`; AllSight's `url_norm` decides what to keep |
| `status` | integer | no | Final status when the collector can know it (BD: yes, via shutdown; Next proxy: no, omit) |
| `duration_ms` | integer | no | Time to produce the response, when known |
| `bytes` | integer | no | Response size, when known |
| `ip` | string | yes for `crawler` | Client IP as the site sees it (after its trusted proxy headers). For `ai_referral` (a human visitor), send it only if the site enabled that; AllSight truncates human IPs on arrival |
| `ua` | string | yes | `User-Agent`, max 1,024 chars |
| `referer` | string | no | `Referer`, max 2,048 chars |
| `headers` | object string→string | no | Allowlist only, lower-case names: `accept`, `accept-language`, `from`, `signature-agent`, `signature`, `signature-input`, `x-forwarded-for`, `cf-connecting-ip`, `cf-ipcountry`, `x-real-ip`. Never cookies, `authorization`, or request bodies |
| `cache` | `"hit"` \| `"miss"` \| `"bypass"` | no | When the platform exposes it (e.g. `x-litespeed-cache`) |
| `match` | string | no | Which collector rule matched (`ua:GPTBot`, `ref:chatgpt.com`, `utm:chatgpt.com`): for debugging the filter |

## What a collector sends at all (its filter)

A collector sends an event only when the request is (a) from a known AI crawler or agent by user agent (the patterns ship with the collector and come from `server/src/crawlers/registry.ts`; AllSight re-classifies and verifies on arrival, so the collector's filter can be generous), or (b) a human arriving from an AI assistant (referrer host or `utm_source` in the AI-referrer list). Everything else is dropped in the site before any network work.

## What AllSight does on arrival

Validate → de-duplicate → store raw (`measured`) → classify and verify the crawler (user agent, IP ranges, reverse DNS, Web Bot Auth when headers are present) → `url_norm` → facts per page × crawler × status × day → rollups. BD events carry the qualifier "rendered pages only" until that day's cPanel archive arrives (D23).

## Status / verify (collector-side, optional per adapter)

The BD widget answers `GET {site}/api/widget/json/get/<widget>?action=status` with `Authorization: Bearer <site ingest key>` (the same key; the widget stores only its hash): `{name, version, checks: {curl, finish_request, reach_allsight}, last_send_ok_at, failures}`; and `action=test` sends one `kind: "test"` event. `@allsight/next` sends a `test` event once at startup when `ALLSIGHT_VERIFY=1` is set.
