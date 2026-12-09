<?php
// The shutdown path: the visitor has the response before anything is sent.

test('shutdown: the event goes after the visitor has the whole response', function () {
    foreach (request_ends() as $end => $bdExit) {
        $ep = endpoint('slow');
        $base = bd_request(array('with_widget' => false, 'bd_exit' => $bdExit, 'server' => array('HTTP_USER_AGENT' => ai_ua())));
        $run = ai_request(config($ep), array('bd_exit' => $bdExit));
        assert_clean($run, "$end: slow AllSight");
        eq($base['response'], $run['response'], "$end: response bytes");
        ok($run['exit_ms'] - $run['eof_ms'] > 900, sprintf('%s: the send ran after the response (response %.0f ms, process %.0f ms)', $end, $run['eof_ms'], $run['exit_ms']));
        ok($run['eof_ms'] < $base['eof_ms'] + 50, sprintf('%s: the visitor waited %.0f ms vs %.0f ms without the widget', $end, $run['eof_ms'], $base['eof_ms']));
        usleep(100000);
        $got = received($ep);
        eq(1, count($got), "$end: the request reached AllSight");
        ok($got[0]['t'] > $run['marks']['finish'], "$end: AllSight was called only after the finish");
    }
});

test('shutdown: BD\'s own shutdown output still reaches the visitor', function () {
    foreach (request_ends() as $end => $bdExit) {
        $ep = endpoint('ok');
        $echo = '<!-- rendered by BD shutdown -->';
        $base = bd_request(array('with_widget' => false, 'bd_exit' => $bdExit, 'bd_shutdown_echo' => $echo, 'server' => array('HTTP_USER_AGENT' => ai_ua())));
        $run = ai_request(config($ep), array('bd_exit' => $bdExit, 'bd_shutdown_echo' => $echo));
        assert_clean($run, "$end: with BD shutdown output");
        ok(substr($run['response'], -strlen($echo)) === $echo, "$end: BD's shutdown output is at the end of the response");
        eq($base['response'], $run['response'], "$end: response bytes");
        eq(1, count(received($ep)), "$end: events");
    }
});

test('shutdown: with both the shutdown function and the destructor, one event', function () {
    foreach (request_ends() as $end => $bdExit) {
        $ep = endpoint('ok');
        $config = config($ep);
        $run = ai_request($config, array('bd_exit' => $bdExit));
        assert_clean($run, $end);
        usleep(100000);
        eq(1, count(received($ep)), "$end: events");
        eq(1, read_state($config)['sent'], "$end: sends counted against the cap");
    }
});

test('shutdown: without a finish function nothing is sent and nothing waits', function () {
    $ep = endpoint('slow');
    $base = bd_request(array('with_widget' => false, 'finish' => 'none', 'server' => array('HTTP_USER_AGENT' => ai_ua())));
    $run = ai_request(config($ep), array('finish' => 'none'));
    assert_clean($run, 'no finish function');
    eq($base['response'], $run['response'], 'response bytes');
    ok($run['exit_ms'] < 500, sprintf('process took %.0f ms', $run['exit_ms']));
    ok(!in_array('allsight_collector_send', $run['functions'], true), 'the send code was never compiled');
    usleep(100000);
    eq(0, count(received($ep)), 'events');
});

test('shutdown: a human page view registers nothing and compiles only the filter', function () {
    $ep = endpoint('ok');
    $run = bd_request(array('config' => config($ep)));
    assert_clean($run, 'human');
    ok(!isset($run['marks']['finish']), 'the widget did not end the response');
    ok(in_array('allsight_collector_match', $run['functions'], true), 'filter compiled');
    ok(!in_array('allsight_collector_send', $run['functions'], true), 'send code compiled');
    eq(0, count(received($ep)), 'events');
});

test('shutdown: a matched request compiles the send code only after the response', function () {
    $ep = endpoint('ok');
    $run = ai_request(config($ep));
    ok(in_array('allsight_collector_send', $run['functions'], true), 'send code compiled in the end');
    ok(added_before_flush_ms($run) < 1, sprintf('%.3f ms before the flush', added_before_flush_ms($run)));
});
