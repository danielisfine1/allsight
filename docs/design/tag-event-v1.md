# Tag event v1 (what AllSight's JavaScript tag sends)

Status: Release 1 beta (D5, W5-H), 2026-10-20. The contract between AllSight's own tracking tag (`tag/`, served at `GET /v1/tag.js`) and the collector's `POST /v1/tag`. It is **separate from ingest event v1** (`ingest-event-v1.md`), which in-site server collectors send with a secret key: the tag runs in visitors' browsers, so it has no secret, can't set headers, and sends people's page views, not requests a server answered. Changing anything here means `v2`, never an edit to `v1`.

## Transport

- `POST {AllSight collector}/v1/tag`, `Content-Type: text/plain` (a JSON body; `navigator.sendBeacon`, so no CORS preflight) or `application/json`.
- No secret. The body names the site's **public tag id** (`as_tag_` + 16 base62 characters), which only works for the site's own hostnames (05 §3 control 3).
- Body: at most 16 KB, 1–25 events.
- Responses: `202` (the body was well-formed; it may still have been dropped, see below, and nothing says why: 05 §3 control 5), `400 {error, detail}` (the body breaks this contract: for developers testing by hand; the tag never reads responses), `413` (over 16 KB), `429` with `Retry-After` (too many requests from one address or for one tag id), `503` (AllSight can't take events right now). The tag never retries.

## Body

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `v` | `1` | yes | |
| `tag` | string | yes | The site's tag id, from the snippet's `data-tag` |
| `tv` | semver string | yes | The tag's version (`1.0.0`) |
| `sent` | integer | yes | When the browser sent the batch, ms since the epoch, by its own clock |
| `mode` | `"cookieless"` \| `"consent"` | yes | The snippet's mode (`data-consent="required"` → `consent`) |
| `consent` | `"none"` \| `"granted"` \| `"pending"` \| `"denied"` | yes | `none` in cookieless mode. In consent mode the tag sends only once `granted`, except a verification test (below) |
| `wd` | boolean | no | `navigator.webdriver`: an automated browser. Counted as a bot, never as a person |
| `events` | array | yes | 1–25 events |

## Event

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string, UUID | yes | Made by the tag; AllSight folds repeats (04 §11.4) |
| `type` | `"pageview"` \| `"event"` \| `"test"` | yes | `event`: a key event the site marks; `test`: "Verify" on the setup page, never counted |
| `at` | integer | yes | When it happened, ms since the epoch, browser clock |
| `host` | string | yes | `location.hostname`, lower case |
| `path` | string | yes | `location.pathname` only: never the query string or the fragment. At most 1,024 characters |
| `ref` | string | no | The referrer's **origin only** (`https://chatgpt.com`), or empty. On a single-page app's own navigation, the site's own origin |
| `utm` | string | no | The landing URL's `utm_source` value, and no other parameter. At most 100 characters |
| `name` | string | for `event` | `[A-Za-z0-9][A-Za-z0-9_.-]{0,39}` |
| `code` | string | for `test` | The verification code from the setup page's link (`?allsight_verify=<code>`), 6–32 base62 characters |

Unknown fields are ignored.

## What the tag never sends

Cookies, local or session storage identifiers (it stores nothing on the device, except an opt-out flag the visitor asks for), the query string beyond `utm_source`, the referrer's path, form contents, the page's title or text, screen size, or anything that fingerprints the browser. It sends nothing when the visitor has opted out (`allsight("optout")`) or their browser sends Global Privacy Control.

## What AllSight does on arrival (the collector, in memory)

1. **Checks**: the tag id exists and isn't disabled; each event's `host` (and the request's `Origin`, when sent) is one of the site's hosts, else it is dropped and counted with the host named ("hits from other hostnames" on the setup page); automated browsers and bot user agents are dropped and counted; in consent mode, events without `consent: "granted"` are dropped and counted.
2. **Time**: `event_time = at + (received − sent)` (03 §4); a clock off by more than 24 hours is flagged `clock_suspect` and the receive time is used; events more than 24 hours old are dropped as late.
3. **The visitor, in memory only, for the UTC day at most**: `HMAC-SHA256(daily salt, site ‖ IP ‖ User-Agent)`. The salt is random, made in the collector's memory each UTC day and never stored, so visits can't be linked across days, even by AllSight. The IP and the user agent are used for this and the device class (desktop / mobile / tablet), and are never stored or queued.
4. **AI-referred sessions only**: a page view whose referrer or `utm_source` is an AI assistant (`server/src/crawlers/referrers.ts`) starts a session (a random id); the visitor's next page views and key events join it until 30 minutes pass without one, another site sends them, or the UTC day ends. Only those events, and verification tests, are queued (one `tag.events` job per request, `202` once durable). Everyone else's page views become **counts** (views, landings) per hour, never rows.
5. **Health**: counts per site and hour (views, landings, AI events, tests, drops by reason) and the last hit's host and path go to the worker once a minute (a site's first hit at once, so "Verify" sees it).

The worker stores the queued events (`raw.tag_events`, measured, append-only), rebuilds the touched sessions (`facts.tag_sessions`, `tag_sessions@1`: landing page through `url_norm`, platform, device, page views, key events) and the rollups of their days (`rollup.tag_page_day`, `rollup.tag_event_day`, source `tag`).

## Example

```json
{
  "v": 1, "tag": "as_tag_3fZk81QpLmA0xY7c", "tv": "1.0.0", "sent": 1792483200150, "mode": "cookieless", "consent": "none",
  "events": [
    { "id": "6f1c1f0e-7a6b-4c3e-9a51-0d2a7f7e2b11", "type": "pageview", "at": 1792483200100,
      "host": "www.example.com", "path": "/pricing", "ref": "https://chatgpt.com", "utm": "chatgpt.com" }
  ]
}
```
