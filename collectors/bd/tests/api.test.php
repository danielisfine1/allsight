<?php
// The key-authenticated actions behind BD's widget JSON API (contract §Status / verify).

function api_call($action, $config, $extra = array())
{
    $server = array_merge(array(
        'REQUEST_URI' => '/api/widget/json/get/allsight-collector?action=' . $action,
        'HTTP_AUTHORIZATION' => 'Bearer ' . TEST_KEY,
        'HTTP_USER_AGENT' => 'AllSight-Verify/1.0',
        'REMOTE_ADDR' => '203.0.113.10',
    ), isset($extra['server']) ? $extra['server'] : array());
    unset($extra['server']);
    $run = bd_request(array_merge(array('mode' => 'api', 'config' => $config, 'server' => $server, 'get' => array('action' => $action)), $extra));
    assert_clean($run, "api $action");
    ok(strpos($run['response'], TEST_KEY) === false, 'the key appeared in an answer');
    $json = json_decode($run['response'], true);
    ok(is_array($json), 'not JSON: ' . $run['response']);
    return $json;
}

test('api: status answers with the contract\'s fields', function () {
    $json = api_call('status', config(endpoint('ok')));
    eq('bd-widget', $json['name'], 'name');
    eq(widget_version(), $json['version'], 'version');
    eq(array('curl' => true, 'finish_request' => true, 'reach_allsight' => true), $json['checks'], 'checks');
    eq(null, $json['last_send_ok_at'], 'last_send_ok_at');
    eq(0, $json['failures'], 'failures');
    eq(true, $json['state_writable'], 'state_writable');
    eq('litespeed_finish_request', $json['finish_function'], 'finish_function');
    eq(substr(hash('sha256', TEST_KEY), 0, 8), $json['key_id'], 'key_id');
    ok(!isset($json['error']), 'error');
});

test('api: status shows the breaker and the last good send', function () {
    $config = config(endpoint('ok'));
    write_state($config, array('failures' => 6, 'open_until' => time() + 300, 'last_ok_at' => 1792397702.5, 'last_fail_at' => time(), 'last_error' => 'curl_28'));
    $json = api_call('status', $config);
    eq('2026-10-19T08:15:02.500Z', $json['last_send_ok_at'], 'last_send_ok_at');
    eq(6, $json['failures'], 'failures');
    ok(is_string($json['breaker_open_until']), 'breaker_open_until');
    eq('curl_28', $json['last_error'], 'last_error');
});

test('api: status says what is missing', function () {
    $json = api_call('status', config('http://127.0.0.1:' . free_port() . '/v1/events'), array('finish' => 'none'));
    eq(array('curl' => true, 'finish_request' => false, 'reach_allsight' => false), $json['checks'], 'checks');
    eq('curl_7', $json['reach']['error'], 'reach error');
    $json = api_call('status', config('http://allsight.example.com/v1/events'));
    eq(false, $json['checks']['reach_allsight'], 'plain http is refused');
    eq('bad_endpoint', $json['reach']['error'], 'reach error');
});

test('api: test sends one kind "test" event and reports it', function () {
    $ep = endpoint('ok');
    $json = api_call('test', config($ep));
    eq(true, $json['sent'], 'sent');
    eq(202, $json['http_status'], 'http_status');
    $got = received($ep);
    eq(1, count($got), 'events');
    no_contract_errors($got[0]['body'], 'test body');
    $e = json_decode($got[0]['body'], true)['events'][0];
    eq('test', $e['kind'], 'kind');
    eq('test', $e['match'], 'match');
    eq($json['event_id'], $e['id'], 'the reported id is the sent one');
});

test('api: test reports a failure, and a passing test closes the breaker', function () {
    $json = api_call('test', config('http://127.0.0.1:' . free_port() . '/v1/events'));
    eq(false, $json['sent'], 'sent');
    eq('curl_7', $json['error'], 'error');
    $config = config(endpoint('ok'));
    write_state($config, array('failures' => 9, 'open_until' => time() + 500));
    eq(true, api_call('test', $config)['sent'], 'test ignores an open breaker');
    eq(0, read_state($config)['open_until'], 'breaker closed');
});

test('api: the key is checked', function () {
    $config = config(endpoint('ok'));
    $wrong = array(
        'no header' => array('HTTP_AUTHORIZATION' => ''),
        'wrong key' => array('HTTP_AUTHORIZATION' => 'Bearer as_live_nope'),
        'last character differs' => array('HTTP_AUTHORIZATION' => 'Bearer ' . substr(TEST_KEY, 0, -1) . 'X'),
        'key with a suffix' => array('HTTP_AUTHORIZATION' => 'Bearer ' . TEST_KEY . 'x'),
        'basic auth' => array('HTTP_AUTHORIZATION' => 'Basic ' . base64_encode(TEST_KEY)),
    );
    foreach ($wrong as $label => $server) {
        $json = api_call('status', $config, array('server' => $server));
        eq(array('name' => 'bd-widget', 'version' => widget_version(), 'error' => 'unauthorized'), $json, $label);
    }
    $right = array(
        'lower-case bearer' => array('HTTP_AUTHORIZATION' => 'bearer ' . TEST_KEY),
        'redirect copy' => array('HTTP_AUTHORIZATION' => '', 'REDIRECT_HTTP_AUTHORIZATION' => 'Bearer ' . TEST_KEY),
        'X-AllSight-Key' => array('HTTP_AUTHORIZATION' => '', 'HTTP_X_ALLSIGHT_KEY' => TEST_KEY),
    );
    foreach ($right as $label => $server) {
        ok(isset(api_call('status', $config, array('server' => $server))['checks']), $label);
    }
});

test('api: no key, kill switch and unknown actions', function () {
    eq('not_configured', api_call('status', config(endpoint('ok'), array('ALLSIGHT_KEY' => '')))['error'], 'no key');
    $off = config(endpoint('ok'), array('ALLSIGHT_ENABLED' => false));
    eq(false, api_call('status', $off)['enabled'], 'status still answers when off');
    eq(array('name' => 'bd-widget', 'version' => widget_version(), 'sent' => false, 'error' => 'disabled'), api_call('test', $off), 'test refused when off');
    $posts = array_filter(received($off['ALLSIGHT_ENDPOINT']), function ($r) {
        return $r['method'] === 'POST';
    });
    eq(0, count($posts), 'no event sent when off (status\'s reachability GET is allowed)');
    eq('unknown_action', api_call('drop', config(endpoint('ok')))['error'], 'unknown action');
});

test('api: the action is read from the URI when BD passes no query', function () {
    $json = api_call('status', config(endpoint('ok')), array('get' => array()));
    ok(isset($json['checks']), 'status found in REQUEST_URI');
});

test('api: the JSON route under other spellings of the URL', function () {
    $config = config(endpoint('ok'));
    foreach (array('/api/widget/json/post/allsight-collector', '/api/widget/json/get/AllSight-Collector/', '/api/widget/html/get/allsight%2Dcollector') as $uri) {
        ok(isset(api_call('status', $config, array('server' => array('REQUEST_URI' => $uri)))['checks']), $uri);
    }
});
