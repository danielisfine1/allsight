<?php
// ---- SETTINGS: set these at install, nothing else needs editing ------------
// ALLSIGHT_KEY       the site's ingest key from AllSight (as_live_...). Empty = the widget does nothing.
//                    It only goes to AllSight; status/test compare SHA-256 digests and never print it.
// ALLSIGHT_ENDPOINT  the AllSight ingest URL, e.g. https://allsight.io/v1/events. Empty = nothing.
// ALLSIGHT_ENABLED   the kill switch: false = the widget does nothing (status still answers).
if (!defined('ALLSIGHT_KEY')) { define('ALLSIGHT_KEY', ''); }
if (!defined('ALLSIGHT_ENDPOINT')) { define('ALLSIGHT_ENDPOINT', ''); }
if (!defined('ALLSIGHT_ENABLED')) { define('ALLSIGHT_ENABLED', true); }
// Optional. Send the visitor's IP with AI-referred human visits (off: AllSight truncates them anyway).
if (!defined('ALLSIGHT_SEND_HUMAN_IP')) { define('ALLSIGHT_SEND_HUMAN_IP', false); }
// Optional. At most this many events per minute; the rest are dropped (the cPanel archive fills gaps).
if (!defined('ALLSIGHT_MAX_PER_MINUTE')) { define('ALLSIGHT_MAX_PER_MINUTE', 60); }
// Optional. Where the breaker / rate-cap state file lives. Empty = sys_get_temp_dir().
if (!defined('ALLSIGHT_STATE_DIR')) { define('ALLSIGHT_STATE_DIR', ''); }

// =============================================================================
// WIDGET: allsight-collector   (AllSight's Brilliant Directories collector)
// =============================================================================
// Called once at the top of the site's Bootstrap Theme Framework widget. For
// the few requests that come from an AI crawler (user agent) or a person sent
// by an AI assistant (referrer or utm_source), it sends one event to AllSight
// AFTER the page has gone to the visitor. Every other request costs one
// user-agent check and returns. Install, verify and uninstall: INSTALL.md next
// to this file in the AllSight repository (collectors/bd/).
//
// The contract it sends is ingest event v1 (docs/design/ingest-event-v1.md).
//
//   GET {site}/api/widget/json/get/allsight-collector?action=status   (key)
//   GET {site}/api/widget/json/get/allsight-collector?action=test     (key)
//   with the header   Authorization: Bearer {the same ingest key}
//
// It must never hurt the site (decision D20), so:
//   - all logic is in functions; the only top-level code is define() and one
//     call, so nothing leaks into BD's shared widget scope;
//   - what runs for every request is a small filter (about 0.1 ms with its
//     compile). The rest of the code is kept as text and compiled only after
//     a matching request's response has gone, or for an API call;
//   - on a page it prints nothing, sets no header or cookie, starts no session,
//     touches no database, reads no cookie or request body;
//   - the network call runs at the end of the request, after
//     litespeed_finish_request() / fastcgi_finish_request() has handed the
//     visitor the whole response: from a shutdown function, or, on BD, from
//     an object's destructor (BD's own shutdown ends the request before a
//     widget's shutdown function can run). Without either finish function it
//     never sends;
//   - curl: 300 ms to connect, 1 s in all, no retries, response discarded;
//   - a circuit breaker (5 failures in a row: quiet for 10 minutes) and a
//     per-minute cap, kept in a tiny file under sys_get_temp_dir(). If that
//     file can't be written, it doesn't send at all;
//   - every error is swallowed: try/catch on Throwable, and a silent error
//     handler while its own code runs.
//
// Rules for editing this file (BD-specific; tests/source.test.php enforces them):
//   - NO backslash anywhere: BD doubles them on save and strips them at render.
//   - The file ends with a closing PHP tag, and has no other one (not even in
//     a comment: inside a // comment it ends PHP mode).
//   - No text that looks like SQL or HTML (BD's save-time WAF rejects it),
//     never the shortcode form of a widget name, no double percent signs
//     (BD's merge tags).
//   - PHP 7.2 syntax (BD sites run ea-php72). No ?? either, so an older PHP
//     still parses it and the version check turns it off.
//
// VERSION: ANY change to this file bumps ALLSIGHT_COLLECTOR_VERSION (semver)
// and adds a line below. The status action reports it.
// CHANGELOG
//   1.0.1  Also sends from an object's destructor. On BD's LiteSpeed a shutdown
//          function registered by a widget never runs (BD's own one ends the
//          request first; measured on a live site 2026-10-20), so 1.0.0 sent
//          only test events there. Destructors still run, after every
//          shutdown function, with the page already flushed; whichever of the
//          two comes first sends, the other finds it done.
//   1.0.0  First release: AI crawler / AI referral events (ingest v1), the
//          status and test actions, breaker, per-minute cap, kill switch.
// =============================================================================

if (!defined('ALLSIGHT_COLLECTOR_VERSION')) { define('ALLSIGHT_COLLECTOR_VERSION', '1.0.1'); }

if (!function_exists('allsight_collector_widget')) {

    // ---- Hot part: compiled on every request, so it stays small --------------
    // The only thing the widget runs at the top level. An API call for this
    // widget answers in JSON; anything else is a page, which gets the watch.
    function allsight_collector_widget()
    {
        if (PHP_VERSION_ID < 70200) {
            return;
        }
        set_error_handler('allsight_collector_quiet');
        try {
            if (allsight_collector_is_api_call()) {
                if (allsight_collector_load()) {
                    echo allsight_collector_api();
                }
            } else {
                allsight_collector_watch();
            }
        } catch (Exception $e) {
        } catch (Throwable $e) {
        }
        restore_error_handler();
    }

    // While our own code runs, warnings and notices go nowhere: not into the
    // page, not into BD's handler.
    function allsight_collector_quiet()
    {
        return true;
    }

    // A page. An AI request gets two ways to send its event after the response,
    // a shutdown function and an object whose destructor does the same work;
    // anything else returns here. PHP runs every shutdown function, then
    // destroys every object. On BD's LiteSpeed the second is the one that runs.
    function allsight_collector_watch()
    {
        static $done = false;
        if ($done) {
            return;
        }
        $done = true;
        if (!ALLSIGHT_ENABLED || ALLSIGHT_KEY === '' || ALLSIGHT_ENDPOINT === '') {
            return;
        }
        $match = allsight_collector_match(
            allsight_collector_server('HTTP_USER_AGENT'),
            allsight_collector_server('HTTP_REFERER'),
            allsight_collector_server('REQUEST_URI')
        );
        if ($match === null || allsight_collector_finisher() === '') {
            return;
        }
        register_shutdown_function('allsight_collector_defer', $match);
        allsight_collector_keep(new AllsightCollectorAfter($match));
    }

    // Holds the object until PHP destroys it at the end of the request.
    function allsight_collector_keep($after)
    {
        static $kept = null;
        $kept = $after;
    }

    if (!class_exists('AllsightCollectorAfter', false)) {
        // Its destructor runs after every shutdown function, BD's included.
        class AllsightCollectorAfter
        {
            private $match;

            public function __construct($match)
            {
                $this->match = $match;
            }

            public function __destruct()
            {
                allsight_collector_after_response($this->match);
            }
        }
    }

    // The first shutdown function only queues the real one, so it runs after
    // every shutdown function BD registered: ending the response early must not
    // cut off anything BD still had to add to it.
    function allsight_collector_defer($match)
    {
        set_error_handler('allsight_collector_quiet');
        try {
            register_shutdown_function('allsight_collector_after_response', $match);
        } catch (Exception $e) {
        } catch (Throwable $e) {
        }
        restore_error_handler();
    }

    // Ends the response first; only then compiles the rest and sends. Runs once,
    // from the shutdown function or the destructor, whichever comes first.
    function allsight_collector_after_response($match)
    {
        static $done = false;
        if ($done) {
            return;
        }
        $done = true;
        set_error_handler('allsight_collector_quiet');
        try {
            $end = microtime(true);
            $finisher = allsight_collector_finisher();
            if ($finisher === 'litespeed_finish_request') {
                litespeed_finish_request();
            } elseif ($finisher === 'fastcgi_finish_request') {
                fastcgi_finish_request();
            }
            // From here on the visitor has the whole response; without a finisher, stop.
            if ($finisher !== '' && allsight_collector_load()) {
                allsight_collector_send(allsight_collector_snapshot($match), $end);
            }
        } catch (Exception $e) {
        } catch (Throwable $e) {
        }
        restore_error_handler();
    }

    // litespeed_finish_request (BD's LiteSpeed) or fastcgi_finish_request (PHP-FPM), or ''.
    function allsight_collector_finisher()
    {
        if (allsight_collector_usable('litespeed_finish_request')) {
            return 'litespeed_finish_request';
        }
        if (allsight_collector_usable('fastcgi_finish_request')) {
            return 'fastcgi_finish_request';
        }
        return '';
    }

    // Exists and isn't in disable_functions (PHP 7 still "has" disabled functions).
    function allsight_collector_usable($name)
    {
        if (!function_exists($name)) {
            return false;
        }
        $disabled = ',' . str_replace(' ', '', strtolower((string) ini_get('disable_functions'))) . ',';
        return strpos($disabled, ',' . $name . ',') === false;
    }

    // True only for this widget's own API URL, never for a page (so a page with
    // ?action=status in it prints nothing).
    function allsight_collector_is_api_call()
    {
        $uri = allsight_collector_server('REQUEST_URI');
        if (strpos($uri, '/api/widget/') !== 0) {
            return false;
        }
        $q = strpos($uri, '?');
        $path = strtolower(rawurldecode($q === false ? $uri : substr($uri, 0, $q)));
        $name = '/allsight-collector';
        return substr(rtrim($path, '/'), -strlen($name)) === $name;
    }

    // ---- The filter ------------------------------------------------------------
    // Returns array(kind, match) for an AI crawler or an AI-referred visit, else
    // null. Cheap on purpose: one lower-casing and a strpos per token for every
    // request; referrer and utm_source only when present.
    function allsight_collector_match($ua, $referer, $uri)
    {
        if ($ua !== '') {
            $lower = strtolower($ua);
            foreach (allsight_collector_ua_tokens() as $needle => $token) {
                if (allsight_collector_has_token($lower, $needle)) {
                    return array('kind' => 'crawler', 'match' => 'ua:' . $token);
                }
            }
        }
        if ($referer !== '') {
            $host = parse_url($referer, PHP_URL_HOST);
            $hit = is_string($host) ? allsight_collector_ai_host($host) : '';
            if ($hit !== '') {
                return array('kind' => 'ai_referral', 'match' => 'ref:' . $hit);
            }
        }
        if ($uri !== '' && strpos($uri, 'utm_source=') !== false) {
            $source = allsight_collector_utm_source($uri);
            if ($source !== '') {
                $hit = allsight_collector_ai_host($source);
                if ($hit === '' && in_array($source, allsight_collector_utm_names(), true)) {
                    $hit = $source;
                }
                if ($hit !== '') {
                    return array('kind' => 'ai_referral', 'match' => 'utm:' . $hit);
                }
            }
        }
        return null;
    }

    // The user-agent tokens of server/src/crawlers/registry.ts (crawlers@2026-10-19),
    // lower-cased => as written, longest first. tests/filter.test.php checks this list
    // against the registry, so a registry change fails the tests until it's copied.
    function allsight_collector_ua_tokens()
    {
        return array(
            'google-gemininotebook' => 'Google-GeminiNotebook',
            'google-cloudvertexbot' => 'Google-CloudVertexBot',
            'meta-externalfetcher' => 'meta-externalfetcher',
            'meta-externalagent' => 'meta-externalagent',
            'mistralai-training' => 'MistralAI-Training',
            'google-notebooklm' => 'Google-NotebookLM',
            'claude-searchbot' => 'Claude-SearchBot',
            'meta-webindexer' => 'meta-webindexer',
            'perplexity-user' => 'Perplexity-User',
            'mistralai-index' => 'MistralAI-Index',
            'amzn-searchbot' => 'Amzn-SearchBot',
            'mistralai-user' => 'MistralAI-User',
            'oai-searchbot' => 'OAI-SearchBot',
            'perplexitybot' => 'PerplexityBot',
            'duckassistbot' => 'DuckAssistBot',
            'chatgpt-user' => 'ChatGPT-User',
            'google-agent' => 'Google-Agent',
            'claude-user' => 'Claude-User',
            'bytespider' => 'Bytespider',
            'googlebot' => 'Googlebot',
            'claudebot' => 'ClaudeBot',
            'amazonbot' => 'Amazonbot',
            'amzn-user' => 'Amzn-User',
            'applebot' => 'Applebot',
            'bingbot' => 'bingbot',
            'gptbot' => 'GPTBot',
            'youbot' => 'YouBot',
            'ccbot' => 'CCBot',
        );
    }

    // A whole-token match, like the server's classifier: "Googlebot/2.1" counts,
    // "Googlebot-Image/1.0" doesn't. Letters, digits, - and _ join a token.
    function allsight_collector_has_token($lower, $needle)
    {
        $joiners = 'abcdefghijklmnopqrstuvwxyz0123456789-_';
        $len = strlen($needle);
        $at = strpos($lower, $needle);
        while ($at !== false) {
            $before = $at > 0 ? $lower[$at - 1] : '';
            $after = $at + $len < strlen($lower) ? $lower[$at + $len] : '';
            if (($before === '' || strpos($joiners, $before) === false)
                && ($after === '' || strpos($joiners, $after) === false)) {
                return true;
            }
            $at = strpos($lower, $needle, $at + 1);
        }
        return false;
    }

    // Hosts of AI assistants that send people to sites. A referrer or utm_source
    // matches a host or any subdomain of it. AllSight re-classifies on arrival, so
    // this list may be generous; it may not be loose (google.com is not here).
    function allsight_collector_ai_hosts()
    {
        return array(
            'chatgpt.com', 'chat.openai.com',
            'perplexity.ai', 'perplexity.com',
            'claude.ai',
            'gemini.google.com', 'bard.google.com', 'notebooklm.google.com',
            'copilot.microsoft.com', 'copilot.cloud.microsoft', 'copilot.com', 'edgeservices.bing.com',
            'meta.ai',
            'chat.mistral.ai',
            'chat.deepseek.com',
            'grok.com',
            'you.com',
            'phind.com',
            'poe.com',
            'duck.ai',
            'chat.qwen.ai',
            'kimi.com',
            'doubao.com',
        );
    }

    // utm_source values that name an assistant without being a host.
    function allsight_collector_utm_names()
    {
        return array('chatgpt', 'openai', 'perplexity', 'claude', 'gemini', 'copilot', 'grok', 'deepseek', 'mistral', 'phind');
    }

    function allsight_collector_ai_host($host)
    {
        $host = rtrim(strtolower(trim($host)), '.');
        if ($host === '') {
            return '';
        }
        foreach (allsight_collector_ai_hosts() as $ai) {
            if ($host === $ai) {
                return $ai;
            }
            $tail = strlen($ai) + 1;
            if (strlen($host) > $tail && substr($host, -$tail) === '.' . $ai) {
                return $ai;
            }
        }
        return '';
    }

    // The utm_source value of a request URI, lower-cased, or ''.
    function allsight_collector_utm_source($uri)
    {
        $at = strpos($uri, 'utm_source=');
        while ($at !== false) {
            $before = $at > 0 ? $uri[$at - 1] : '';
            if ($before === '?' || $before === '&') {
                $value = substr($uri, $at + 11);
                $amp = strpos($value, '&');
                if ($amp !== false) {
                    $value = substr($value, 0, $amp);
                }
                return strtolower(trim(urldecode(substr($value, 0, 200))));
            }
            $at = strpos($uri, 'utm_source=', $at + 1);
        }
        return '';
    }

    function allsight_collector_server($name)
    {
        if (!isset($_SERVER[$name]) || !is_scalar($_SERVER[$name])) {
            return '';
        }
        return (string) $_SERVER[$name];
    }

    // The rest of the widget, compiled only after a matching request's response
    // has gone, or for an API call. Kept as text so the other 99% of requests
    // don't pay to compile it. It holds function definitions only.
    function allsight_collector_load()
    {
        if (!function_exists('allsight_collector_snapshot')) {
            eval(allsight_collector_cold());
        }
        return function_exists('allsight_collector_snapshot');
    }

    // ---- Cold part ------------------------------------------------------------
    function allsight_collector_cold()
    {
        return <<<'ALLSIGHT_COLD'
    // ---- Sending one event, after the response ----------------------------------
    // Bounded by the breaker and the per-minute cap; the outcome feeds the breaker.
    function allsight_collector_send($snap, $end)
    {
        $endpoint = allsight_collector_endpoint();
        if ($endpoint === '' || !allsight_collector_reserve(microtime(true))) {
            return;
        }
        $event = allsight_collector_event($snap, $end, http_response_code(), headers_list());
        $result = allsight_collector_post($endpoint, allsight_collector_body(array($event)));
        allsight_collector_record($result['ok'], $result['error'], microtime(true));
    }

    // ---- The event (ingest v1) ---------------------------------------------------
    // What the request said ($_SERVER is read after the response; it doesn't change).
    function allsight_collector_snapshot($match)
    {
        $uri = allsight_collector_server('REQUEST_URI');
        if ($uri !== '' && $uri[0] !== '/' && strpos($uri, '://') !== false) {
            $slash = strpos($uri, '/', strpos($uri, '://') + 3);
            $uri = $slash === false ? '/' : substr($uri, $slash);
        }
        $q = strpos($uri, '?');
        $path = $q === false ? $uri : substr($uri, 0, $q);
        $query = $q === false ? '' : substr($uri, $q + 1);
        $method = strtoupper(allsight_collector_server('REQUEST_METHOD'));
        $host = allsight_collector_server('HTTP_HOST');
        if ($host === '') {
            $host = allsight_collector_server('SERVER_NAME');
        }
        $t = isset($_SERVER['REQUEST_TIME_FLOAT']) ? (float) $_SERVER['REQUEST_TIME_FLOAT'] : microtime(true);
        $headers = array();
        foreach (allsight_collector_header_allowlist() as $name) {
            $value = allsight_collector_server('HTTP_' . strtoupper(str_replace('-', '_', $name)));
            if ($value !== '') {
                $headers[$name] = allsight_collector_cut($value, 2048);
            }
        }
        return array(
            't' => $t,
            'kind' => $match['kind'],
            'match' => $match['match'],
            'method' => $method === '' ? 'GET' : allsight_collector_cut($method, 16),
            'scheme' => allsight_collector_scheme(),
            'host' => allsight_collector_cut(strtolower($host), 255),
            'path' => $path === '' ? '/' : allsight_collector_cut($path, 4096),
            'query' => allsight_collector_cut($query, 4096),
            'ip' => allsight_collector_cut(allsight_collector_server('REMOTE_ADDR'), 64),
            'ua' => allsight_collector_cut(allsight_collector_server('HTTP_USER_AGENT'), 1024),
            'referer' => allsight_collector_cut(allsight_collector_server('HTTP_REFERER'), 2048),
            'headers' => $headers,
        );
    }

    // The contract's header allowlist. Never cookies, authorization or bodies.
    function allsight_collector_header_allowlist()
    {
        return array(
            'accept', 'accept-language', 'from', 'signature-agent', 'signature', 'signature-input',
            'x-forwarded-for', 'cf-connecting-ip', 'cf-ipcountry', 'x-real-ip',
        );
    }

    // Allowlisted headers that carry an IP: kept from a human only with ALLSIGHT_SEND_HUMAN_IP.
    function allsight_collector_ip_headers()
    {
        return array('x-forwarded-for', 'cf-connecting-ip', 'x-real-ip');
    }

    function allsight_collector_event($snap, $end, $status, $responseHeaders)
    {
        $human = $snap['kind'] === 'ai_referral';
        $keepIp = !$human || ALLSIGHT_SEND_HUMAN_IP;
        $event = array(
            'id' => allsight_collector_uuid(),
            'ts' => allsight_collector_ts($snap['t']),
            'kind' => $snap['kind'],
            'method' => $snap['method'],
            'scheme' => $snap['scheme'],
            'host' => $snap['host'],
            'path' => $snap['path'],
        );
        if ($snap['query'] !== '') {
            $event['query'] = $snap['query'];
        }
        if (is_int($status) && $status >= 100 && $status <= 599) {
            $event['status'] = $status;
        }
        if ($end > 0 && $end >= $snap['t']) {
            $event['duration_ms'] = (int) round(($end - $snap['t']) * 1000);
        }
        if ($snap['ip'] !== '' && $keepIp) {
            $event['ip'] = $snap['ip'];
        }
        $event['ua'] = $snap['ua'];
        if ($snap['referer'] !== '') {
            $event['referer'] = $snap['referer'];
        }
        $headers = array();
        foreach ($snap['headers'] as $name => $value) {
            if ($keepIp || !in_array($name, allsight_collector_ip_headers(), true)) {
                $headers[$name] = $value;
            }
        }
        if ($headers) {
            $event['headers'] = $headers;
        }
        $cache = is_array($responseHeaders) ? allsight_collector_cache($responseHeaders) : '';
        if ($cache !== '') {
            $event['cache'] = $cache;
        }
        $event['match'] = $snap['match'];
        return $event;
    }

    // LiteSpeed's cache verdict, when a response header shows it. A page PHP
    // renders is never a cache hit, so on BD this is usually absent.
    function allsight_collector_cache($responseHeaders)
    {
        foreach ($responseHeaders as $line) {
            $line = (string) $line;
            $colon = strpos($line, ':');
            if ($colon === false || strtolower(trim(substr($line, 0, $colon))) !== 'x-litespeed-cache') {
                continue;
            }
            $value = strtolower(trim(substr($line, $colon + 1)));
            if (strpos($value, 'hit') !== false) {
                return 'hit';
            }
            return strpos($value, 'miss') !== false ? 'miss' : 'bypass';
        }
        return '';
    }

    function allsight_collector_body($events)
    {
        $flags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE;
        $body = json_encode(array(
            'v' => 1,
            'collector' => array(
                'name' => 'bd-widget',
                'version' => ALLSIGHT_COLLECTOR_VERSION,
                'platform' => allsight_collector_platform(),
            ),
            'events' => $events,
        ), $flags);
        return is_string($body) ? $body : '';
    }

    function allsight_collector_platform()
    {
        $software = allsight_collector_server('SERVER_SOFTWARE');
        $cut = strcspn($software, '/ ');
        $software = $cut > 0 ? substr($software, 0, $cut) : 'unknown';
        return allsight_collector_cut('BD ' . $software . ' PHP ' . PHP_VERSION, 100);
    }

    // RFC 3339, UTC, milliseconds: 2026-10-19T08:15:02.123Z
    function allsight_collector_ts($t)
    {
        $seconds = (int) floor($t);
        $ms = min(999, (int) floor(($t - $seconds) * 1000));
        return gmdate('Y-m-d', $seconds) . 'T' . gmdate('H:i:s', $seconds) . '.' . str_pad((string) $ms, 3, '0', STR_PAD_LEFT) . 'Z';
    }

    function allsight_collector_uuid()
    {
        try {
            $bytes = random_bytes(16);
        } catch (Exception $e) {
            $bytes = '';
            for ($i = 0; $i < 16; $i++) {
                $bytes .= chr(mt_rand(0, 255));
            }
        }
        $bytes[6] = chr((ord($bytes[6]) & 15) | 64);
        $bytes[8] = chr((ord($bytes[8]) & 63) | 128);
        $hex = bin2hex($bytes);
        return substr($hex, 0, 8) . '-' . substr($hex, 8, 4) . '-' . substr($hex, 12, 4) . '-' . substr($hex, 16, 4) . '-' . substr($hex, 20, 12);
    }

    // ---- HTTP ---------------------------------------------------------------------
    // One request, no retries. Returns array(ok, status, error, ms).
    function allsight_collector_post($endpoint, $body)
    {
        if ($body === '' || strlen($body) > 60000) {
            return array('ok' => false, 'status' => 0, 'error' => 'body', 'ms' => 0);
        }
        return allsight_collector_request($endpoint, $body);
    }

    function allsight_collector_request($url, $body)
    {
        $started = microtime(true);
        $result = array('ok' => false, 'status' => 0, 'error' => '', 'ms' => 0);
        if (!allsight_collector_usable('curl_init') || !allsight_collector_usable('curl_exec')) {
            $result['error'] = 'no_curl';
            return $result;
        }
        $ch = curl_init();
        if (!$ch || !curl_setopt_array($ch, allsight_collector_curl_options($url, $body))) {
            $result['error'] = 'curl_setup';
            return $result;
        }
        curl_exec($ch);
        $result['status'] = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $errno = curl_errno($ch);
        unset($ch);
        $result['ms'] = (int) round((microtime(true) - $started) * 1000);
        if ($errno !== 0) {
            $result['error'] = 'curl_' . $errno;
        } elseif ($result['status'] < 200 || $result['status'] > 299) {
            $result['error'] = 'http_' . $result['status'];
        } else {
            $result['ok'] = true;
        }
        return $result;
    }

    // A null body means a GET (the status action's reachability check).
    function allsight_collector_curl_options($url, $body)
    {
        $headers = array('Expect:');
        $options = array(
            CURLOPT_URL => $url,
            CURLOPT_CONNECTTIMEOUT_MS => 300,
            CURLOPT_TIMEOUT_MS => 1000,
            CURLOPT_NOSIGNAL => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_HEADER => false,
            CURLOPT_USERAGENT => 'AllSight-BD-Widget/' . ALLSIGHT_COLLECTOR_VERSION,
            CURLOPT_WRITEFUNCTION => 'allsight_collector_discard',
        );
        if ($body !== null) {
            $headers[] = 'Content-Type: application/json';
            $headers[] = 'Authorization: Bearer ' . ALLSIGHT_KEY;
            $options[CURLOPT_POST] = true;
            $options[CURLOPT_POSTFIELDS] = $body;
        } else {
            $options[CURLOPT_HTTPGET] = true;
        }
        $options[CURLOPT_HTTPHEADER] = $headers;
        return $options;
    }

    // AllSight's answer is not needed, so it is never held in memory.
    function allsight_collector_discard($ch, $data)
    {
        return strlen($data);
    }

    // HTTPS only; plain http just for a loopback address (the test stub).
    function allsight_collector_endpoint()
    {
        $url = trim((string) ALLSIGHT_ENDPOINT);
        $parts = parse_url($url);
        if (!is_array($parts) || !isset($parts['scheme']) || !isset($parts['host'])) {
            return '';
        }
        $scheme = strtolower($parts['scheme']);
        if ($scheme === 'https') {
            return $url;
        }
        $loopback = array('127.0.0.1', 'localhost', '[::1]', '::1');
        if ($scheme === 'http' && in_array(strtolower($parts['host']), $loopback, true)) {
            return $url;
        }
        return '';
    }

    // ---- Breaker and per-minute cap (a tiny file, locked) -------------------------
    function allsight_collector_state_path()
    {
        $dir = ALLSIGHT_STATE_DIR !== '' ? (string) ALLSIGHT_STATE_DIR : (string) sys_get_temp_dir();
        $dir = rtrim($dir, '/');
        if ($dir === '') {
            return '';
        }
        return $dir . '/allsight-collector-' . substr(hash('sha256', ALLSIGHT_ENDPOINT . '|' . ALLSIGHT_KEY), 0, 16) . '.json';
    }

    // Opens and locks the state file: array(handle, state), or null.
    function allsight_collector_state_open($exclusive)
    {
        $path = allsight_collector_state_path();
        $handle = $path === '' ? false : fopen($path, 'c+');
        if (!$handle) {
            return null;
        }
        if (!flock($handle, $exclusive ? LOCK_EX : LOCK_SH)) {
            fclose($handle);
            return null;
        }
        $state = json_decode((string) stream_get_contents($handle), true);
        $clean = array();
        foreach (array('failures', 'open_until', 'minute', 'sent') as $key) {
            $clean[$key] = isset($state[$key]) ? (int) $state[$key] : 0;
        }
        foreach (array('last_ok_at', 'last_fail_at') as $key) {
            $clean[$key] = isset($state[$key]) ? (float) $state[$key] : 0.0;
        }
        $clean['last_error'] = isset($state['last_error']) ? (string) $state['last_error'] : '';
        return array($handle, $clean);
    }

    function allsight_collector_state_close($handle, $state)
    {
        if ($state !== null) {
            ftruncate($handle, 0);
            rewind($handle);
            fwrite($handle, (string) json_encode($state));
            fflush($handle);
        }
        flock($handle, LOCK_UN);
        fclose($handle);
    }

    // May this request send? Takes a slot from the minute's cap if so. No state
    // file means no: the cap and the breaker are what keep sending bounded.
    function allsight_collector_reserve($now)
    {
        $open = allsight_collector_state_open(true);
        if ($open === null) {
            return false;
        }
        list($handle, $state) = $open;
        if ($state['open_until'] > $now) {
            allsight_collector_state_close($handle, null);
            return false;
        }
        $minute = (int) floor($now / 60);
        if ($state['minute'] !== $minute) {
            $state['minute'] = $minute;
            $state['sent'] = 0;
        }
        if ($state['sent'] >= (int) ALLSIGHT_MAX_PER_MINUTE) {
            allsight_collector_state_close($handle, null);
            return false;
        }
        $state['sent']++;
        allsight_collector_state_close($handle, $state);
        return true;
    }

    // A success closes the breaker; the 5th failure in a row opens it for 10
    // minutes. After that one try is let through: another failure reopens it
    // straight away (the count is still 5 or more), a success closes it.
    function allsight_collector_record($ok, $error, $now)
    {
        $open = allsight_collector_state_open(true);
        if ($open === null) {
            return;
        }
        list($handle, $state) = $open;
        if ($ok) {
            $state['failures'] = 0;
            $state['open_until'] = 0;
            $state['last_ok_at'] = $now;
        } else {
            $state['failures']++;
            $state['last_fail_at'] = $now;
            $state['last_error'] = allsight_collector_cut((string) $error, 40);
            if ($state['failures'] >= 5) {
                $state['open_until'] = (int) $now + 600;
            }
        }
        allsight_collector_state_close($handle, $state);
    }

    // ---- The JSON actions (status, test) -------------------------------------------
    // The response is built once per request, then echoed exactly once by the caller.
    function allsight_collector_api()
    {
        static $json = null;
        if ($json !== null) {
            return $json;
        }
        $out = array('name' => 'bd-widget', 'version' => ALLSIGHT_COLLECTOR_VERSION);
        $action = allsight_collector_param('action');
        if (ALLSIGHT_KEY === '') {
            $out['error'] = 'not_configured';
        } elseif (!allsight_collector_key_ok(allsight_collector_provided_key())) {
            $out['error'] = 'unauthorized';
        } elseif ($action === 'status') {
            $out = array_merge($out, allsight_collector_status());
        } elseif ($action === 'test') {
            $out = array_merge($out, allsight_collector_test());
        } else {
            $out['error'] = 'unknown_action';
        }
        $encoded = json_encode($out, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
        $json = is_string($encoded) ? $encoded : '{"error":"internal"}';
        return $json;
    }

    function allsight_collector_status()
    {
        $now = microtime(true);
        $open = allsight_collector_state_open(false);
        $state = null;
        if ($open !== null) {
            $state = $open[1];
            allsight_collector_state_close($open[0], null);
        }
        $endpoint = allsight_collector_endpoint();
        $reach = $endpoint === ''
            ? array('ok' => false, 'status' => 0, 'error' => 'bad_endpoint', 'ms' => 0)
            : allsight_collector_request($endpoint, null);
        $finisher = allsight_collector_finisher();
        $minute = (int) floor($now / 60);
        return array(
            'checks' => array(
                'curl' => allsight_collector_usable('curl_init') && allsight_collector_usable('curl_exec'),
                'finish_request' => $finisher !== '',
                'reach_allsight' => $reach['status'] > 0,
            ),
            'last_send_ok_at' => $state && $state['last_ok_at'] > 0 ? allsight_collector_ts($state['last_ok_at']) : null,
            'failures' => $state ? $state['failures'] : 0,
            'enabled' => (bool) ALLSIGHT_ENABLED,
            'breaker_open_until' => $state && $state['open_until'] > $now ? allsight_collector_ts($state['open_until']) : null,
            'last_fail_at' => $state && $state['last_fail_at'] > 0 ? allsight_collector_ts($state['last_fail_at']) : null,
            'last_error' => $state && $state['last_error'] !== '' ? $state['last_error'] : null,
            'sent_this_minute' => $state && $state['minute'] === $minute ? $state['sent'] : 0,
            'max_per_minute' => (int) ALLSIGHT_MAX_PER_MINUTE,
            'state_writable' => $open !== null,
            'finish_function' => $finisher === '' ? null : $finisher,
            'endpoint' => $endpoint === '' ? null : $endpoint,
            'key_id' => substr(hash('sha256', ALLSIGHT_KEY), 0, 8),
            'reach' => array('http_status' => $reach['status'], 'ms' => $reach['ms'], 'error' => $reach['error'] === '' ? null : $reach['error']),
            'platform' => allsight_collector_platform(),
        );
    }

    // Sends one kind "test" event now, while AllSight's verify call waits (not a
    // page, so no finish_request). Ignores the breaker and the cap; its outcome
    // counts like any send, so a passing test closes the breaker.
    function allsight_collector_test()
    {
        if (!ALLSIGHT_ENABLED) {
            return array('sent' => false, 'error' => 'disabled');
        }
        $endpoint = allsight_collector_endpoint();
        if ($endpoint === '') {
            return array('sent' => false, 'error' => 'bad_endpoint');
        }
        $event = allsight_collector_event(allsight_collector_snapshot(array('kind' => 'test', 'match' => 'test')), 0, false, array());
        $result = allsight_collector_post($endpoint, allsight_collector_body(array($event)));
        allsight_collector_record($result['ok'], $result['error'], microtime(true));
        return array(
            'sent' => $result['ok'],
            'event_id' => $event['id'],
            'http_status' => $result['status'],
            'ms' => $result['ms'],
            'error' => $result['error'] === '' ? null : $result['error'],
        );
    }

    // The caller's key: Authorization: Bearer, else X-AllSight-Key (for hosts
    // that drop the Authorization header before PHP).
    function allsight_collector_provided_key()
    {
        $auth = allsight_collector_server('HTTP_AUTHORIZATION');
        if ($auth === '') {
            $auth = allsight_collector_server('REDIRECT_HTTP_AUTHORIZATION');
        }
        if ($auth === '' && function_exists('getallheaders')) {
            $all = getallheaders();
            foreach (is_array($all) ? $all : array() as $name => $value) {
                if (strtolower((string) $name) === 'authorization' && is_string($value)) {
                    $auth = $value;
                }
            }
        }
        if (strtolower(substr($auth, 0, 7)) === 'bearer ') {
            return trim(substr($auth, 7));
        }
        return trim(allsight_collector_server('HTTP_X_ALLSIGHT_KEY'));
    }

    // Compares SHA-256 digests in constant time; the key itself is never echoed.
    function allsight_collector_key_ok($provided)
    {
        if (ALLSIGHT_KEY === '' || $provided === '') {
            return false;
        }
        return hash_equals(hash('sha256', ALLSIGHT_KEY), hash('sha256', $provided));
    }

    // From the query or a form post; else straight from the request URI, in
    // case BD's rewrite to the widget API didn't carry the query string over.
    function allsight_collector_param($name)
    {
        if (isset($_GET[$name]) && is_string($_GET[$name])) {
            return $_GET[$name];
        }
        if (isset($_POST[$name]) && is_string($_POST[$name])) {
            return $_POST[$name];
        }
        $uri = allsight_collector_server('REQUEST_URI');
        $q = strpos($uri, '?');
        if ($q === false) {
            return '';
        }
        parse_str(substr($uri, $q + 1), $query);
        return isset($query[$name]) && is_string($query[$name]) ? $query[$name] : '';
    }

    // ---- Small helpers ----------------------------------------------------------
    function allsight_collector_scheme()
    {
        $https = strtolower(allsight_collector_server('HTTPS'));
        if ($https !== '' && $https !== 'off') {
            return 'https';
        }
        if (strtolower(allsight_collector_server('REQUEST_SCHEME')) === 'https'
            || allsight_collector_server('SERVER_PORT') === '443'
            || strtolower(allsight_collector_server('HTTP_X_FORWARDED_PROTO')) === 'https') {
            return 'https';
        }
        return 'http';
    }

    function allsight_collector_cut($text, $max)
    {
        return strlen($text) > $max ? substr($text, 0, $max) : $text;
    }
ALLSIGHT_COLD;
    }
}

allsight_collector_widget();
?>
