<?php
// The event the widget sends, checked against ingest event v1.

test('event: a crawler request sends one event that the v1 contract accepts', function () {
    $ep = endpoint('ok');
    $run = ai_request(config($ep));
    assert_clean($run, 'crawler request');
    $got = received($ep);
    eq(1, count($got), 'events received');
    no_contract_errors($got[0]['body'], 'body');
});

test('event: its fields are the request as the site saw it', function () {
    $ep = endpoint('ok');
    $run = ai_request(config($ep), array(
        'status' => 404,
        'page_sleep_ms' => 40,
        'server' => array('REQUEST_METHOD' => 'HEAD', 'REQUEST_URI' => '/Dentists/Austin%20TX?page=2&utm_medium=x', 'REMOTE_ADDR' => '2603:1030:a02::1'),
    ));
    assert_clean($run, 'request');
    $body = json_decode(received($ep)[0]['body'], true);
    eq(array('name' => 'bd-widget', 'version' => widget_version(), 'platform' => 'BD LiteSpeed PHP ' . PHP_VERSION), $body['collector'], 'collector');
    $e = $body['events'][0];
    eq('crawler', $e['kind'], 'kind');
    eq('ua:GPTBot', $e['match'], 'match');
    eq('HEAD', $e['method'], 'method');
    eq('https', $e['scheme'], 'scheme');
    eq('www.example-directory.com', $e['host'], 'host, lower-cased');
    eq('/Dentists/Austin%20TX', $e['path'], 'path, not decoded');
    eq('page=2&utm_medium=x', $e['query'], 'query');
    eq(404, $e['status'], 'final status');
    ok($e['duration_ms'] >= 40 && $e['duration_ms'] < 1000, 'duration_ms ' . $e['duration_ms']);
    eq('2603:1030:a02::1', $e['ip'], 'ip');
    eq(ai_ua(), $e['ua'], 'ua');
    $arrived = strtotime(substr($e['ts'], 0, 19) . 'Z');
    ok(abs($arrived - time()) < 10, 'ts is the request time: ' . $e['ts']);
    ok(!isset($e['cache']) && !isset($e['bytes']) && !isset($e['referer']), 'no fields the widget cannot know');
});

test('event: only allowlisted headers go; cookies and credentials never do', function () {
    $ep = endpoint('ok');
    ai_request(config($ep), array('server' => array(
        'HTTP_COOKIE' => 'userid=7; PHPSESSID=secret-session',
        'HTTP_AUTHORIZATION' => 'Basic c2VjcmV0OnNlY3JldA==',
        'HTTP_X_API_KEY' => 'secret-api-key',
        'HTTP_ACCEPT_LANGUAGE' => 'en-US',
        'HTTP_FROM' => 'gptbot@openai.com',
        'HTTP_SIGNATURE_AGENT' => '"https://chatgpt.com"',
        'HTTP_SIGNATURE_INPUT' => 'sig1=("@authority" "signature-agent");created=1;keyid="k"',
        'HTTP_SIGNATURE' => 'sig1=:abc=:',
        'HTTP_X_FORWARDED_FOR' => '20.171.207.130',
        'HTTP_CF_IPCOUNTRY' => 'US',
    )));
    $got = received($ep)[0];
    $e = json_decode($got['body'], true)['events'][0];
    eq(array('accept', 'accept-language', 'from', 'signature-agent', 'signature', 'signature-input', 'x-forwarded-for', 'cf-ipcountry'),
        array_keys($e['headers']), 'headers sent');
    eq('"https://chatgpt.com"', $e['headers']['signature-agent'], 'Web Bot Auth header kept as received');
    foreach (array('secret-session', 'c2VjcmV0', 'secret-api-key', 'not-for-allsight') as $secret) {
        ok(strpos($got['body'], $secret) === false, "$secret left the site");
    }
});

test('event: the POST is authenticated JSON and never waits for 100-continue', function () {
    $ep = endpoint('ok');
    ai_request(config($ep));
    $h = received($ep)[0]['headers'];
    eq('POST', received($ep)[0]['method'], 'method');
    eq('application/json', $h['content-type'], 'content type');
    eq('Bearer ' . TEST_KEY, $h['authorization'], 'authorization');
    eq('AllSight-BD-Widget/' . widget_version(), $h['user-agent'], 'user agent');
    ok(!isset($h['expect']), 'Expect header');
});

test('event: an AI-referred visitor is sent without IP or IP headers', function () {
    $ep = endpoint('ok');
    $run = bd_request(array('config' => config($ep), 'server' => array(
        'HTTP_REFERER' => 'https://chatgpt.com/',
        'HTTP_X_FORWARDED_FOR' => '198.51.100.7',
        'HTTP_CF_CONNECTING_IP' => '198.51.100.7',
        'HTTP_X_REAL_IP' => '198.51.100.7',
        'REMOTE_ADDR' => '198.51.100.7',
    )));
    assert_clean($run, 'referral');
    $got = received($ep);
    eq(1, count($got), 'events');
    no_contract_errors($got[0]['body'], 'body');
    $e = json_decode($got[0]['body'], true)['events'][0];
    eq('ai_referral', $e['kind'], 'kind');
    eq('ref:chatgpt.com', $e['match'], 'match');
    eq('https://chatgpt.com/', $e['referer'], 'referer');
    ok(strpos($got[0]['body'], '198.51.100.7') === false, 'the visitor\'s IP left the site');
});

test('event: ALLSIGHT_SEND_HUMAN_IP sends the visitor\'s IP', function () {
    $ep = endpoint('ok');
    bd_request(array('config' => config($ep, array('ALLSIGHT_SEND_HUMAN_IP' => true)), 'server' => array(
        'REQUEST_URI' => '/dentists?utm_source=chatgpt.com',
        'HTTP_X_FORWARDED_FOR' => '198.51.100.7',
        'REMOTE_ADDR' => '198.51.100.7',
    )));
    $e = json_decode(received($ep)[0]['body'], true)['events'][0];
    eq('utm:chatgpt.com', $e['match'], 'match');
    eq('198.51.100.7', $e['ip'], 'ip');
    eq('198.51.100.7', $e['headers']['x-forwarded-for'], 'x-forwarded-for');
});

test('event: hostile input still makes a valid body under 64 KB', function () {
    $ep = endpoint('ok');
    $junk = "GPTBot/1.3 \xff\xfe\xc3(" . str_repeat("\xe2\x82", 5000) . str_repeat('A', 10000);
    $run = ai_request(config($ep), array('server' => array(
        'HTTP_USER_AGENT' => $junk,
        'HTTP_REFERER' => 'https://chatgpt.com/' . str_repeat('r', 20000),
        'REQUEST_URI' => '/' . str_repeat('p', 20000) . '?' . str_repeat('q=1&', 5000),
        'HTTP_ACCEPT' => str_repeat('a', 20000),
        'HTTP_SIGNATURE' => str_repeat('s', 20000),
        'HTTP_HOST' => str_repeat('h', 600) . '.com',
        'REQUEST_METHOD' => str_repeat('G', 50),
    )));
    assert_clean($run, 'hostile request');
    $got = received($ep);
    eq(1, count($got), 'events');
    ok(strlen($got[0]['body']) < 64 * 1024, 'body is ' . strlen($got[0]['body']) . ' bytes');
    $e = json_decode($got[0]['body'], true)['events'][0];
    ok(strlen($e['ua']) <= 1024 * 3, 'ua was cut');
    ok(strlen($e['referer']) <= 2048, 'referer was cut');
    no_contract_errors($got[0]['body'], 'body');
});

test('event: fastcgi_finish_request (PHP-FPM) works like LiteSpeed\'s', function () {
    $ep = endpoint('ok');
    $run = ai_request(config($ep), array('finish' => 'fastcgi'));
    assert_clean($run, 'fpm');
    ok(isset($run['marks']['finish']), 'finished by the widget');
    eq(1, count(received($ep)), 'events');
});

test('event: x-litespeed-cache becomes the cache field when visible', function () {
    load_widget_functions();
    eq('hit', allsight_collector_cache(array('Content-Type: text/html', 'X-LiteSpeed-Cache: hit,litemage')), 'hit');
    eq('miss', allsight_collector_cache(array('x-litespeed-cache:miss')), 'miss');
    eq('bypass', allsight_collector_cache(array('X-LiteSpeed-Cache: no-cache')), 'other values');
    eq('', allsight_collector_cache(array('X-LiteSpeed-Cache-Control: public,max-age=30', 'x-bd-cacheable: 1')), 'absent');
});

test('event: timestamps are RFC 3339 UTC with milliseconds', function () {
    load_widget_functions();
    eq('2026-10-19T08:15:02.123Z', allsight_collector_ts(1792397702.1234), 'ms');
    eq('2026-10-19T08:15:02.000Z', allsight_collector_ts(1792397702.0), 'whole second');
    eq('2026-10-19T08:15:02.999Z', allsight_collector_ts(1792397702.99999), 'never rounds into the next second');
});

test('event: ids are random UUID v4s', function () {
    load_widget_functions();
    $ids = array();
    for ($i = 0; $i < 2000; $i++) {
        $id = allsight_collector_uuid();
        ok(preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/', $id) === 1, "not a UUID v4: $id");
        $ids[$id] = true;
    }
    eq(2000, count($ids), 'unique ids');
});
