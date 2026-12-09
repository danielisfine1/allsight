<?php
// The circuit breaker (5 failures in a row: quiet for 10 minutes) and the per-minute cap.

test('breaker: opens after 5 failures in a row and then sends nothing', function () {
    $config = config(endpoint('e500'));
    for ($i = 1; $i <= 5; $i++) {
        assert_clean(ai_request($config), "failure $i");
    }
    eq(5, count(received($config['ALLSIGHT_ENDPOINT'])), 'tries before opening');
    $state = read_state($config);
    eq(5, $state['failures'], 'failures');
    eq('http_500', $state['last_error'], 'last error');
    ok(abs($state['open_until'] - (time() + 600)) <= 2, 'open for 10 minutes: ' . ($state['open_until'] - time()) . ' s');
    for ($i = 0; $i < 3; $i++) {
        assert_clean(ai_request($config), 'while open');
    }
    eq(5, count(received($config['ALLSIGHT_ENDPOINT'])), 'nothing sent while open');
});

test('breaker: after 10 minutes one try goes through, and a failure reopens it at once', function () {
    $config = config(endpoint('e500'));
    write_state($config, array('failures' => 5, 'open_until' => time() - 1));
    ai_request($config);
    eq(1, count(received($config['ALLSIGHT_ENDPOINT'])), 'the probe was sent');
    $state = read_state($config);
    eq(6, $state['failures'], 'failures');
    ok($state['open_until'] >= time() + 598, 'reopened for 10 minutes');
    ai_request($config);
    eq(1, count(received($config['ALLSIGHT_ENDPOINT'])), 'nothing more while reopened');
});

test('breaker: after 10 minutes a success closes it', function () {
    $config = config(endpoint('ok'));
    write_state($config, array('failures' => 7, 'open_until' => time() - 1));
    ai_request($config);
    ai_request($config);
    eq(2, count(received($config['ALLSIGHT_ENDPOINT'])), 'sent');
    $state = read_state($config);
    eq(0, $state['failures'], 'failures');
    eq(0, $state['open_until'], 'closed');
    ok(abs($state['last_ok_at'] - time()) < 5, 'last_ok_at');
});

test('breaker: only consecutive failures count', function () {
    $config = config(endpoint('e500'));
    write_state($config, array('failures' => 3));
    ai_request($config);
    $state = read_state($config);
    eq(4, $state['failures'], 'failures');
    eq(0, $state['open_until'], 'still closed at 4');
    $ok = config(endpoint('ok'));
    write_state($ok, array('failures' => 4));
    ai_request($ok);
    eq(0, read_state($ok)['failures'], 'a success resets the count');
});

test('breaker: timeouts and refused connections count as failures', function () {
    $slow = config(endpoint('slow'));
    write_state($slow, array('failures' => 4));
    ai_request($slow);
    $state = read_state($slow);
    eq('curl_28', $state['last_error'], 'timeout');
    ok($state['open_until'] > time(), 'open after the 5th');
    $down = config('http://127.0.0.1:' . free_port() . '/v1/events');
    ai_request($down);
    eq('curl_7', read_state($down)['last_error'], 'refused');
});

test('cap: at most ALLSIGHT_MAX_PER_MINUTE sends a minute', function () {
    if (time() % 60 > 50) {
        sleep(61 - time() % 60); // don't straddle a minute boundary
    }
    $config = config(endpoint('ok'), array('ALLSIGHT_MAX_PER_MINUTE' => 3));
    for ($i = 0; $i < 5; $i++) {
        assert_clean(ai_request($config), "request $i");
    }
    eq(3, count(received($config['ALLSIGHT_ENDPOINT'])), 'sent');
    eq(3, read_state($config)['sent'], 'counted');
});

test('cap: holds for requests running at the same time (the state file is locked)', function () {
    if (time() % 60 > 50) {
        sleep(61 - time() % 60);
    }
    $config = config(endpoint('ok'), array('ALLSIGHT_MAX_PER_MINUTE' => 3));
    $specs = array();
    for ($i = 0; $i < 10; $i++) {
        $specs[] = array('config' => $config, 'server' => array('HTTP_USER_AGENT' => ai_ua()));
    }
    foreach (bd_requests_parallel($specs) as $i => $run) {
        assert_clean($run, "parallel request $i");
    }
    eq(3, count(received($config['ALLSIGHT_ENDPOINT'])), 'sent');
});

test('breaker: no state file, no send', function () {
    $config = config(endpoint('ok'), array('ALLSIGHT_STATE_DIR' => WIDGET_FILE . '/not-a-dir'));
    assert_clean(ai_request($config), 'unwritable');
    eq(0, count(received($config['ALLSIGHT_ENDPOINT'])), 'sent');
});
