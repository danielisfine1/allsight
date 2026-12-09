<?php
// The ingest event v1 contract (docs/design/ingest-event-v1.md) as a
// checker: contract_errors($json) lists every way a request body breaks it, so an
// empty list means AllSight's ingest endpoint must accept it. Strict on purpose:
// unknown fields are errors, because v1 lists every field there is.

function contract_header_allowlist()
{
    return array('accept', 'accept-language', 'from', 'signature-agent', 'signature', 'signature-input',
        'x-forwarded-for', 'cf-connecting-ip', 'cf-ipcountry', 'x-real-ip');
}

function contract_errors($json)
{
    $errors = array();
    if (strlen($json) > 64 * 1024) {
        $errors[] = 'body is over 64 KB';
    }
    $body = json_decode($json, true);
    if (!is_array($body)) {
        return array('body is not a JSON object: ' . json_last_error_msg());
    }
    $extra = array_diff(array_keys($body), array('v', 'collector', 'events'));
    if ($extra) {
        $errors[] = 'unknown top-level fields: ' . implode(', ', $extra);
    }
    if (!isset($body['v']) || $body['v'] !== 1) {
        $errors[] = 'v must be the integer 1';
    }
    $c = isset($body['collector']) ? $body['collector'] : null;
    if (!is_array($c)) {
        $errors[] = 'collector missing';
    } else {
        if (array_diff(array_keys($c), array('name', 'version', 'platform'))) {
            $errors[] = 'unknown collector fields';
        }
        if (!isset($c['name']) || !is_string($c['name']) || $c['name'] === '') {
            $errors[] = 'collector.name must be a string';
        }
        if (!isset($c['version']) || !is_string($c['version']) || !preg_match('/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/', $c['version'])) {
            $errors[] = 'collector.version must be semver';
        }
        if (!isset($c['platform']) || !is_string($c['platform'])) {
            $errors[] = 'collector.platform must be a string';
        }
    }
    $events = isset($body['events']) ? $body['events'] : null;
    if (!is_array($events) || array_values($events) !== $events || count($events) < 1 || count($events) > 50) {
        $errors[] = 'events must be a list of 1 to 50 events';
        return $errors;
    }
    foreach ($events as $i => $event) {
        foreach (contract_event_errors($event) as $error) {
            $errors[] = "events[$i]: $error";
        }
    }
    return $errors;
}

function contract_event_errors($e)
{
    $errors = array();
    if (!is_array($e) || array_values($e) === $e) {
        return array('not an object');
    }
    $known = array('id', 'ts', 'kind', 'method', 'scheme', 'host', 'path', 'query', 'status', 'duration_ms',
        'bytes', 'ip', 'ua', 'referer', 'headers', 'cache', 'match');
    $extra = array_diff(array_keys($e), $known);
    if ($extra) {
        $errors[] = 'unknown fields: ' . implode(', ', $extra);
    }
    foreach (array('id', 'ts', 'kind', 'method', 'scheme', 'host', 'path', 'ua') as $field) {
        if (!array_key_exists($field, $e)) {
            $errors[] = "$field is required";
        } elseif (!is_string($e[$field])) {
            $errors[] = "$field must be a string";
        }
    }
    if ($errors) {
        return $errors;
    }
    $uuid4 = '/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/';
    $ulid = '/^[0-9A-HJKMNP-TV-Z]{26}$/';
    if (!preg_match($uuid4, $e['id']) && !preg_match($ulid, $e['id'])) {
        $errors[] = 'id is neither a UUID v4 nor a ULID';
    }
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{3}Z$/', $e['ts'], $m)
        || !checkdate((int) $m[2], (int) $m[3], (int) $m[1]) || $m[4] > 23 || $m[5] > 59 || $m[6] > 59) {
        $errors[] = 'ts is not RFC 3339 UTC with milliseconds';
    }
    if (!in_array($e['kind'], array('crawler', 'ai_referral', 'test'), true)) {
        $errors[] = 'kind is not crawler, ai_referral or test';
    }
    if (!preg_match('/^[A-Z]+$/', $e['method'])) {
        $errors[] = 'method is not an upper-case HTTP method';
    }
    if (!in_array($e['scheme'], array('https', 'http'), true)) {
        $errors[] = 'scheme is not https or http';
    }
    if ($e['host'] === '' || $e['host'] !== strtolower($e['host'])) {
        $errors[] = 'host must be non-empty and lower-case';
    }
    if ($e['path'] === '' || $e['path'][0] !== '/' || strpos($e['path'], '?') !== false) {
        $errors[] = 'path must start with / and hold no query';
    }
    if (array_key_exists('query', $e) && (!is_string($e['query']) || $e['query'] === '' || $e['query'][0] === '?')) {
        $errors[] = 'query must be a non-empty string without ?';
    }
    foreach (array('status', 'duration_ms', 'bytes') as $field) {
        if (array_key_exists($field, $e) && (!is_int($e[$field]) || $e[$field] < 0)) {
            $errors[] = "$field must be a non-negative integer";
        }
    }
    if (array_key_exists('status', $e) && is_int($e['status']) && ($e['status'] < 100 || $e['status'] > 599)) {
        $errors[] = 'status is not an HTTP status';
    }
    if ($e['kind'] === 'crawler' && !array_key_exists('ip', $e)) {
        $errors[] = 'ip is required for a crawler';
    }
    if (array_key_exists('ip', $e) && (!is_string($e['ip']) || filter_var($e['ip'], FILTER_VALIDATE_IP) === false)) {
        $errors[] = 'ip is not an IP address';
    }
    if (mb_strlen($e['ua'], 'UTF-8') > 1024) {
        $errors[] = 'ua is over 1,024 characters';
    }
    if (array_key_exists('referer', $e) && (!is_string($e['referer']) || mb_strlen($e['referer'], 'UTF-8') > 2048)) {
        $errors[] = 'referer must be a string of at most 2,048 characters';
    }
    if (array_key_exists('headers', $e)) {
        if (!is_array($e['headers']) || array_values($e['headers']) === $e['headers']) {
            $errors[] = 'headers must be an object';
        } else {
            foreach ($e['headers'] as $name => $value) {
                if (!in_array($name, contract_header_allowlist(), true)) {
                    $errors[] = "header $name is not on the allowlist";
                }
                if (!is_string($value)) {
                    $errors[] = "header $name is not a string";
                }
            }
        }
    }
    if (array_key_exists('cache', $e) && !in_array($e['cache'], array('hit', 'miss', 'bypass'), true)) {
        $errors[] = 'cache is not hit, miss or bypass';
    }
    if (array_key_exists('match', $e) && !is_string($e['match'])) {
        $errors[] = 'match must be a string';
    }
    return $errors;
}
