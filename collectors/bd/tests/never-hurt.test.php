<?php
// The "never hurt" contract (D20): whatever AllSight or the configuration does, the
// visitor gets the same bytes, as fast, with nothing printed, thrown or leaked.

// Every way AllSight (or the setup) can be wrong, as widget settings.
function hurt_scenarios()
{
    $down = 'http://127.0.0.1:' . free_port() . '/v1/events';
    return array(
        'AllSight answers 202' => config(endpoint('ok')),
        'AllSight is down (connection refused)' => config($down),
        'AllSight is slow (over 1 s)' => config(endpoint('slow')),
        'AllSight answers 500' => config(endpoint('e500')),
        'AllSight answers 401' => config(endpoint('e401')),
        'AllSight answers 200 with garbage' => config(endpoint('garbage')),
        'AllSight answers with 50 MB' => config(endpoint('huge')),
        'AllSight is not HTTP at all' => config('http://127.0.0.1:' . garbage_server()['port'] . '/v1/events'),
        'AllSight is unroutable (connect timeout)' => config('https://10.255.255.1/v1/events'),
        'endpoint is plain http' => config('http://allsight.example.com/v1/events'),
        'endpoint is junk' => config('ftp:/nowhere'),
        'no key' => config(endpoint('ok'), array('ALLSIGHT_KEY' => '')),
        'kill switch off' => config(endpoint('ok'), array('ALLSIGHT_ENABLED' => false)),
        'state dir unwritable' => config(endpoint('ok'), array('ALLSIGHT_STATE_DIR' => WIDGET_FILE . '/not-a-dir')),
    );
}

test('never hurt: the visitor gets the same bytes in every failure mode', function () {
    foreach (request_ends() as $end => $bdExit) {
        $baseline = array(
            'ai' => bd_request(array('with_widget' => false, 'bd_exit' => $bdExit, 'server' => array('HTTP_USER_AGENT' => ai_ua()))),
            'human' => bd_request(array('with_widget' => false, 'bd_exit' => $bdExit)),
        );
        foreach (hurt_scenarios() as $label => $config) {
            foreach (array('ai' => ai_ua(), 'human' => human_ua()) as $who => $ua) {
                $run = bd_request(array('config' => $config, 'bd_exit' => $bdExit, 'server' => array('HTTP_USER_AGENT' => $ua)));
                $name = "$end, $label ($who)";
                assert_clean($run, $name);
                eq($baseline[$who]['response'], $run['response'], "$name: response bytes");
                $added = added_before_flush_ms($run);
                ok($added < 1, sprintf('%s: %.3f ms added before the flush', $name, $added));
                ok($run['eof_ms'] < $baseline[$who]['eof_ms'] + 40, sprintf('%s: the visitor waited %.0f ms (baseline %.0f ms)', $name, $run['eof_ms'], $baseline[$who]['eof_ms']));
            }
        }
    }
});

test('never hurt: each send is bounded by the 300 ms connect and 1 s total limits', function () {
    $cases = array(
        'slow' => array(config(endpoint('slow')), 1000),
        'unroutable' => array(config('https://10.255.255.1/v1/events'), 300),
        'down' => array(config('http://127.0.0.1:' . free_port() . '/v1/events'), 300),
        '50 MB answer' => array(config(endpoint('huge')), 1000),
    );
    foreach (request_ends() as $end => $bdExit) {
        foreach ($cases as $label => $case) {
            list($config, $limit) = $case;
            $run = ai_request($config, array('bd_exit' => $bdExit));
            $after = $run['marks']['end'] - $run['marks']['finish'];
            ok($after * 1000 < $limit + 250, sprintf('%s, %s: %.0f ms spent after the response (limit %d ms)', $end, $label, $after * 1000, $limit));
            note(sprintf('%s, %s: %.0f ms after the response', $end, $label, $after * 1000));
        }
    }
    load_widget_functions();
    $options = allsight_collector_curl_options('https://allsight.example/v1/events', '{}');
    eq(300, $options[CURLOPT_CONNECTTIMEOUT_MS], 'connect timeout');
    eq(1000, $options[CURLOPT_TIMEOUT_MS], 'total timeout');
    eq(false, $options[CURLOPT_FOLLOWLOCATION], 'redirects');
    eq(true, $options[CURLOPT_SSL_VERIFYPEER], 'TLS verification');
});

test('never hurt: wall time added before the response stays under 1 ms', function () {
    $ep = endpoint('ok');
    $times = array('human' => array(), 'ai' => array());
    for ($i = 0; $i < 15; $i++) {
        $times['human'][] = added_before_flush_ms(bd_request(array('config' => config($ep))));
        $times['ai'][] = added_before_flush_ms(ai_request(config($ep)));
    }
    foreach ($times as $who => $list) {
        sort($list);
        note(sprintf('%s: median %.3f ms, max %.3f ms', $who, $list[7], $list[14]));
        ok($list[14] < 1, sprintf('%s: max %.3f ms', $who, $list[14]));
    }
});

test('never hurt: an exception or warning inside the widget never escapes', function () {
    $source = file_get_contents(WIDGET_FILE);
    $broken = array(
        'the filter throws' => array("    function allsight_collector_match(\$ua, \$referer, \$uri)\n    {\n", "throw new Exception('boom');\n"),
        'the filter warns' => array("    function allsight_collector_match(\$ua, \$referer, \$uri)\n    {\n", "\$allsight_probe = \$GLOBALS['missing']['x'] + strlen(array());\n"),
        'the snapshot throws' => array("    function allsight_collector_snapshot(\$match)\n    {\n", "throw new Exception('boom');\n"),
        'the send code does not parse' => array("    function allsight_collector_cut(\$text, \$max)\n    {\n", "this is not php;\n"),
        'the shutdown code throws' => array("    function allsight_collector_send(\$snap, \$end)\n    {\n", "throw new Error('boom');\n"),
    );
    $baseline = bd_request(array('with_widget' => false, 'server' => array('HTTP_USER_AGENT' => ai_ua())));
    foreach ($broken as $label => $patch) {
        list($at, $insert) = $patch;
        ok(substr_count($source, $at) === 1, "$label: patch point not found");
        $file = temp_dir() . '/allsight-collector.php';
        file_put_contents($file, str_replace($at, $at . $insert, $source));
        $run = ai_request(config(endpoint('ok')), array('widget_file' => $file));
        assert_clean($run, $label);
        eq($baseline['response'], $run['response'], "$label: response bytes");
    }
});

test('never hurt: only this widget\'s own API URL ever prints', function () {
    $ep = endpoint('ok');
    $auth = array('HTTP_AUTHORIZATION' => 'Bearer ' . TEST_KEY, 'HTTP_USER_AGENT' => ai_ua());
    foreach (array('/dentists?action=status', '/api/widget/json/get/allsight-collector-old?action=status', '/api/widget/json/get/other-widget?action=test', '/allsight-collector?action=status') as $uri) {
        $base = bd_request(array('with_widget' => false, 'server' => array_merge($auth, array('REQUEST_URI' => $uri)), 'get' => array('action' => 'status')));
        $run = bd_request(array('config' => config($ep), 'server' => array_merge($auth, array('REQUEST_URI' => $uri)), 'get' => array('action' => 'status')));
        assert_clean($run, $uri);
        eq($base['response'], $run['response'], "$uri: response bytes");
        eq('', $run['leaks']['output'], "$uri: the widget's own output");
    }
});

test('never hurt: called twice on one page, it still sends once', function () {
    $ep = endpoint('ok');
    $run = ai_request(config($ep), array('install_line' => INSTALL_LINE . "\n" . INSTALL_LINE));
    assert_clean($run, 'twice');
    eq(1, count(received($ep)), 'events');
});
