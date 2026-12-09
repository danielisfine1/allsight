# AllSight collector for Brilliant Directories: install guide

`allsight-collector.php` is one BD widget. Called at the top of the site's **Bootstrap Theme Framework**, it sends AllSight one event (ingest event v1, `docs/design/ingest-event-v1.md`) for each request from an AI crawler (its user agent) or from a person sent by an AI assistant (referrer or `utm_source`). It sends after the visitor has the page and does nothing at all for everyone else. Design: decisions D20 and D23 in `docs/planning/DECISIONS.md`.

Installing it is a production change to a client's site: prepare it, get it approved, then do it (STATUS.md, "Rollout targets").

## What you need

- The site's **ingest key** (`as_live_…`) and the **ingest URL** (`https://<AllSight host>/v1/events`), both from AllSight when the site is added. The key can only send events for that one site.
- BD admin access to the site (Toolbox → Widget Manager).
- 15 minutes, and a time when you can watch the site for a few minutes afterwards.

## 1. Prepare the widget file

Copy `allsight-collector.php` **outside the repository** (the key must never be committed) and set the three values at the top:

```php
if (!defined('ALLSIGHT_KEY')) { define('ALLSIGHT_KEY', 'as_live_…'); }
if (!defined('ALLSIGHT_ENDPOINT')) { define('ALLSIGHT_ENDPOINT', 'https://<AllSight host>/v1/events'); }
if (!defined('ALLSIGHT_ENABLED')) { define('ALLSIGHT_ENABLED', true); }
```

Change nothing else. The optional settings below them (`ALLSIGHT_SEND_HUMAN_IP`, `ALLSIGHT_MAX_PER_MINUTE`, `ALLSIGHT_STATE_DIR`) have the right defaults. The endpoint must be `https://`; anything else and the widget stays idle.

Anyone who can open the widget in the admin can read the key, as with any collector key that lives on a site. The widget never prints it; `status` shows a `key_id` (the first 8 hex characters of its SHA-256) so you can tell which key is installed.

## 2. Create the widget

1. BD admin → **Toolbox → Widget Manager** (`/admin/formViewWidgets.php?form_name=widgets&method=View`) → **New Widget**.
2. **Widget name:** `allsight-collector`, exactly (lower case, one hyphen). The status URL and the Framework line use this name.
3. Paste the whole prepared file into the widget's code (HTML/PHP) field, from `<?php` to the final `?>`. Leave CSS and JavaScript empty. If there's a viewport choice, pick **front**.
4. Save. If the save comes back as a bare **403 Forbidden**, see "If BD rejects the save" below.

The widget does nothing until the Framework calls it, so creating it is safe on its own.

Without the admin form: BD's API (`POST /api/v2/data_widgets/create` with `widget_name=allsight-collector` and the file as `widget_data`; API writes refresh the cache themselves, `bd-agentic-dev-kit/knowledge/api/API_WIDGETS_AND_EMAIL.md`). Or over SQL with the kit's db-query-console: `FROM_BASE64` plus an MD5 check, then **Refresh Live Site** (`knowledge/patterns/WIDGET_DEPLOY_OVER_SQL.md`).

## 3. Call it from the Bootstrap Theme Framework

The Framework is the widget BD runs for every front-end page (`knowledge/widgets/WIDGET_ARCHITECTURE.md`). The call goes on its first line, before the HEAD.

1. Widget Manager → search **Bootstrap Theme Framework**.
   - If it is already under **Custom Widgets** (the site has its own copy), open it. **Copy its current code somewhere safe first.**
   - If it is only a **Default Widget**, choose **Customize** to make the site's own copy. Note what that means: a customized widget stops receiving BD's updates to the stock one. Many sites already have it customized; if this one doesn't, tell the product owner before going ahead.
2. Its code starts with `<?php` on line 1. Insert this as the new line 2, directly under it:

   ```php
   widget("allsight-collector", "", $w["website_id"], $w);
   ```

   so the top reads:

   ```php
   <?php
   widget("allsight-collector", "", $w["website_id"], $w);
   global $page;
   ```

   There is deliberately **no `echo`**. The widget prints nothing on a page anyway, and without `echo` nothing it returns, not even a BD "Widget error" comment, can reach the page.
3. Save. Saving through the admin refreshes BD's cache. If you wrote to the database directly, use **Refresh Live Site**: BD serves cached widget code until you do.

## 4. Verify

Replace `{site}` and `$KEY`.

**a. Status.** The widget's self-check, through BD's widget JSON API:

```sh
curl -s -H "Authorization: Bearer $KEY" "https://{site}/api/widget/json/get/allsight-collector?action=status"
```

You want `"checks":{"curl":true,"finish_request":true,"reach_allsight":true}`, `"state_writable":true` and `"enabled":true`.

| Answer | Meaning |
| --- | --- |
| `"error":"unauthorized"` with the right key | The server may drop the `Authorization` header before PHP. Retry with `-H "X-AllSight-Key: $KEY"` instead; if that works, tell the AllSight team (its "Verify installation" must send that header too) |
| An HTML page or an empty body | The widget doesn't exist under that exact name, or the cache wasn't refreshed |
| `finish_request: false` | The site has neither `litespeed_finish_request()` nor `fastcgi_finish_request()`. The widget then **never sends** (it won't make visitors wait for it). Uninstall and report it |
| `state_writable: false` | It can't write its breaker file in `sys_get_temp_dir()`. It never sends without that file. Set `ALLSIGHT_STATE_DIR` to a writable directory outside the web root (e.g. the account's `tmp/`) |
| `reach_allsight: false` | The site can't reach AllSight: see `reach.error` (`curl_6` DNS, `curl_7` refused, `curl_28` timeout, `curl_60` certificate) |
| `breaker_open_until` set | Five sends in a row failed; it's resting for 10 minutes (see `last_error`) |

**b. Test event.** Sends one `kind: "test"` event now; AllSight's "Verify installation" makes the same call and shows it arriving:

```sh
curl -s -H "Authorization: Bearer $KEY" "https://{site}/api/widget/json/get/allsight-collector?action=test"
```

You want `"sent":true,"http_status":202`. The `event_id` is the id AllSight received.

**c. A real crawler request.** One request with an AI user agent and a unique query string (so LiteSpeed's page cache can't answer it without PHP):

```sh
curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -A "Mozilla/5.0 (compatible; GPTBot/1.3; +https://openai.com/gptbot)" "https://{site}/?allsight-check=$RANDOM"
```

Then run the status call again: `last_send_ok_at` is now a few seconds ago. Send one request only: BD throttles AI user agents (`knowledge/patterns/CRAWLER_THROTTLE_403.md`), and bursts get dropped.

If it answers `403` with LiteSpeed's stock page ("Access to this resource on the server is denied!"), that's BD's AI throttle answering before PHP runs, so the widget never saw it; from one IP it can refuse every AI user agent for an hour or more. Check with an AI-referred visit instead, which the throttle doesn't count (a whole browser user agent: LiteSpeed refuses a shortened one, and the referrer of an assistant):

```sh
curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -e "https://chatgpt.com/" -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36" "https://{site}/?allsight-check=$RANDOM"
```

BD itself serves a slightly different page to any request with a referrer (some sites leave out a mobile preloader script), so compare that page with one fetched with a non-AI referrer such as `https://www.google.com/`, never with a request without one.

**d. The site is unchanged.** Open a few pages (home, a profile, a search page) and view their source: nothing new at the top or bottom. For the pilot sites, compare response times and error rates for the 24 hours before and after (STATUS.md, "Never-hurt checks"). Any regression: turn it off first, investigate second.

## Settings

| Constant | Default | What it does |
| --- | --- | --- |
| `ALLSIGHT_KEY` | `''` | The site's ingest key. Empty: the widget does nothing |
| `ALLSIGHT_ENDPOINT` | `''` | AllSight's ingest URL (`https://…/v1/events`). Empty or not https: nothing |
| `ALLSIGHT_ENABLED` | `true` | The kill switch. `false`: nothing is sent; `status` still answers |
| `ALLSIGHT_SEND_HUMAN_IP` | `false` | Also send the IP (and IP headers) of AI-referred human visitors. Crawler IPs are always sent: AllSight needs them to verify crawlers |
| `ALLSIGHT_MAX_PER_MINUTE` | `60` | Most events sent in a minute; the rest are dropped |
| `ALLSIGHT_STATE_DIR` | `''` | Where the breaker file lives; empty means `sys_get_temp_dir()` |

## What it can and can't see

It sees every page **PHP renders**: final status code, render time, the request's headers (allowlisted). It can't see what LiteSpeed answers before PHP runs: the AI-crawler 403 throttle, page-cache hits, static files (`robots.txt`, `sitemap.xml`, images) and `.htaccess` redirects. AllSight marks its numbers "rendered pages only" until that day's cPanel archive (the complete record) arrives (D23). Events lost while AllSight is unreachable are filled in the same way.

## Turn it off, or uninstall

- **Fastest off switch:** set `ALLSIGHT_ENABLED` to `false` in the widget and save. Or remove the Framework line.
- **Uninstall:**
  1. Remove the `widget("allsight-collector", …)` line from the Bootstrap Theme Framework and save. If the Framework was customized only for this, you can instead delete the site's copy: BD then serves its stock Framework again (deleting a customized widget reverts it, `knowledge/settings/BRANDING_COLORS_AND_REVERT.md`). If it had other customizations, keep them and remove only the line.
  2. Delete the `allsight-collector` widget (after step 1, so nothing calls it).
  3. Revoke the site's key in AllSight.
  4. Nothing else is left behind except one ~200-byte file, `allsight-collector-<hash>.json`, in the PHP temp directory; the system's temp cleaner removes it. The widget writes nothing to the site's database, pages, cookies or sessions.

## If BD rejects the save (the WAF)

BD scans widget saves with mod_security + libinjection; text that *looks* like SQL injection or XSS gets a bare `403 Forbidden` before PHP is parsed (`knowledge/patterns/WIDGET_SAVE_WAF.md`). Both requests of a save are scanned: `/admin/widgetLintPHP.php` and `/admin/formViewWidgets.php`.

The widget was written to avoid every known trigger, and `tests/source.test.php` enforces it: no SQL words, no `<word` sequences (tag-like text), no `NULL, NULL` runs, no `../`, no shortcodes, and no backslashes at all (BD doubles them on save and strips them at render). If a save is still rejected:

1. Save the widget with just `<?php ?>` in it. If that is rejected too, the problem is the name or the session, not the code.
2. Paste half the file, then a quarter, until the 403 flips (the file's functions are independent blocks; the large `ALLSIGHT_COLD` text is one block you can halve too). Whatever flips it reads like an attack: reshape it without changing behaviour, run the tests, bump the version.
3. Faster, if available: ask the host or BD support for the mod_security **rule id** from the audit log for that 403.
4. Or install without the admin form: the API or SQL routes in step 2.

The Framework edit is a widget save too, but the one added line contains nothing the WAF matches.

## Updating to a new version

Every change bumps `ALLSIGHT_COLLECTOR_VERSION` and adds a CHANGELOG line at the top of the file; `status` reports the running version. Prepare the new file with the site's values (step 1), replace the widget's code, save (or refresh the cache), and check that `status` shows the new version.

## Running the tests

```sh
collectors/bd/tests/run.sh              # this machine's PHP, then PHP 7.2 in Docker (php:7.2-cli)
php collectors/bd/tests/run.php filter  # one group, by name
collectors/bd/tests/litespeed/check.sh  # on a real LiteSpeed server (Docker)
```

`collectors/bd/tests/litespeed/check.sh` (Docker, pulls OpenLiteSpeed + lsphp 8.2 once, ~250 MB) runs it on a real LiteSpeed server: `litespeed_finish_request()` hands the crawler the page while AllSight takes 3 s, the bytes match the page without the widget (BD's shutdown output included), the event carries the final 404, the event still goes when BD's own shutdown ends the request, and the `Authorization` header reaches PHP through a rewritten API URL.

The PHP tests run the widget the way BD does (eval in one shared scope, inside an output buffer, called from a Framework) against a local stub of AllSight. A request ends the way BD's LiteSpeed ends it: BD's own shutdown function flushes the page and ends the request, so a shutdown function the widget registers never runs, and only its object's destructor sends (measured on a live BD site; 1.0.0 relied on the shutdown function and sent nothing but test events there). The shutdown and never-hurt tests also run where every shutdown function runs (plain PHP). They check: the filter (real AI and human user agents, referrers, `utm_source`), the event against the v1 contract, the shutdown path, the never-hurt suite (AllSight down, slow, 500, 401, garbage, not HTTP, 50 MB answers, unroutable; bad settings; failures inside the widget), the breaker and the cap, the status and test actions, and the source rules above.
