<?php
// Rules for the widget's source text that BD imposes (bd-agentic-dev-kit knowledge/patterns:
// WIDGET_SAVE_WAF.md, WIDGET_SHARED_SCOPE.md, WIDGET_DEPLOY_OVER_SQL.md, HEAD_META_FROM_WIDGETS.md).

function widget_source()
{
    return file_get_contents(WIDGET_FILE);
}

// The text of the part kept in the nowdoc, as PHP source.
function cold_source()
{
    load_widget_functions();
    return '<?php' . "\n" . allsight_collector_cold();
}

test('source: no backslash anywhere (BD doubles them on save, strips them at render)', function () {
    $at = strpos(widget_source(), chr(92));
    ok($at === false, 'backslash at byte ' . $at);
});

test('source: opens with a PHP tag, ends with the closing tag, has no other', function () {
    $source = widget_source();
    eq('<?php', substr($source, 0, 5), 'first bytes');
    eq('?>', substr(rtrim($source), -2), 'last bytes');
    eq(1, substr_count($source, '?>'), 'closing tags');
});

test('source: nothing the save-time WAF reads as SQL, HTML or a shortcode', function () {
    $source = strtolower(widget_source());
    ok(!preg_match('/<[a-z!\/]/', $source), 'a tag-like <word sequence');
    $patterns = array('union select', 'insert into', 'information_schema', '/etc/passwd', '../', '<script',
        'onerror=', 'document.cookie', 'null, null', 'null,null', "' or '", '[widget=', 'select ', 'delete from', 'drop table');
    foreach ($patterns as $pattern) {
        ok(strpos($source, $pattern) === false, "contains \"$pattern\"");
    }
});

test('source: the top level only defines constants, functions and makes one call', function () {
    foreach (array('widget' => widget_source(), 'cold part' => cold_source()) as $label => $source) {
        $depth = 0;
        $parens = 0;
        $calls = array();
        $tokens = token_get_all($source);
        foreach ($tokens as $i => $token) {
            $text = is_array($token) ? $token[1] : $token;
            if ($text === '{' || (is_array($token) && in_array($token[0], array(T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES), true))) {
                $depth++;
            } elseif ($text === '}') {
                $depth--;
            } elseif ($text === '(') {
                $parens++;
            } elseif ($text === ')') {
                $parens--;
            } elseif ($depth === 0 && $parens === 0 && is_array($token) && $token[0] === T_VARIABLE) {
                throw new TestFailure("$label: top-level variable {$token[1]} on line {$token[2]} would leak into BD's shared scope");
            } elseif ($depth === 0 && is_array($token) && $token[0] === T_STRING && isset($tokens[$i + 1]) && $tokens[$i + 1] === '(') {
                $previous = $tokens[$i - 1];
                if (is_array($previous) && $previous[0] === T_WHITESPACE) {
                    $previous = $tokens[$i - 2];
                }
                if (!is_array($previous) || $previous[0] !== T_FUNCTION) {
                    $calls[] = $token[1];
                }
            }
        }
        $calls = array_values(array_diff($calls, array('defined', 'define', 'function_exists')));
        eq($label === 'widget' ? array('allsight_collector_widget') : array(), $calls, "$label: top-level calls");
    }
});

test('source: never touches output, headers, sessions, cookies, bodies or a database', function () {
    $code = '';
    foreach (token_get_all(widget_source()) as $token) {
        if (!is_array($token) || !in_array($token[0], array(T_COMMENT, T_DOC_COMMENT), true)) {
            $code .= is_array($token) ? $token[1] : $token;
        }
    }
    $code = strtolower($code);
    $calls = '/(?<![a-z0-9_$>:])(header|headers_sent|setcookie|setrawcookie|session_[a-z_]+|ob_[a-z_]+|flush|exit|die|print|printf|'
        . 'var_dump|print_r|error_log|mysqli?_[a-z_]+|set_time_limit|ignore_user_abort|curl_close|sleep|usleep)\s*\(/';
    ok(!preg_match($calls, $code, $m), 'calls ' . (isset($m[1]) ? $m[1] : ''));
    ok(!preg_match('/http_response_code\s*\(\s*[^)\s]/', $code), 'sets the response code');
    foreach (array('new pdo', '$_cookie', 'php://input', 'exit;', 'die;') as $needle) {
        ok(strpos($code, $needle) === false, "uses $needle");
    }
    eq(1, substr_count($code, 'echo '), 'the one echo (the API answer)');
});

test('source: the version is semver and heads the changelog', function () {
    $source = widget_source();
    ok(preg_match("/define\('ALLSIGHT_COLLECTOR_VERSION', '(\d+\.\d+\.\d+)'\)/", $source, $m) === 1, 'version constant');
    ok(preg_match('/CHANGELOG\s*\n\/\/\s+(\d+\.\d+\.\d+)/', $source, $c) === 1, 'changelog entry');
    eq($m[1], $c[1], 'the newest changelog entry is the version');
});

test('source: both parts compile on this PHP', function () {
    foreach (array(WIDGET_FILE => null, 'cold part' => cold_source()) as $label => $source) {
        $file = $source === null ? $label : temp_dir() . '/cold.php';
        if ($source !== null) {
            file_put_contents($file, $source);
        }
        exec(escapeshellarg(PHP_BINARY) . ' -l ' . escapeshellarg($file) . ' 2>&1', $out, $code);
        eq(0, $code, basename($label) . ': ' . implode(' ', $out));
    }
});

test('source: INSTALL.md gives the exact line the tests install', function () {
    $install = file_get_contents(dirname(__DIR__) . '/INSTALL.md');
    ok(strpos($install, INSTALL_LINE) !== false, 'INSTALL.md must contain: ' . INSTALL_LINE);
});

test('source: no %% sequences (BD\'s merge-tag pass would rewrite them)', function () {
    ok(strpos(widget_source(), '%%') === false, 'contains %%');
});

test('source: still works when BD stores it with CRLF line endings', function () {
    // Widgets saved through BD's admin are stored with CRLF (WIDGET_DEPLOY_OVER_SQL.md).
    $file = temp_dir() . '/allsight-collector.php';
    file_put_contents($file, str_replace("\n", "\r\n", widget_source()));
    $ep = endpoint('ok');
    $config = config($ep);
    $run = ai_request($config, array('widget_file' => $file));
    assert_clean($run, 'CRLF page');
    eq(1, count(received($ep)), 'event sent');
    no_contract_errors(received($ep)[0]['body'], 'body');
    $status = bd_request(array('mode' => 'api', 'config' => $config, 'widget_file' => $file, 'get' => array('action' => 'status'), 'server' => array(
        'REQUEST_URI' => '/api/widget/json/get/allsight-collector?action=status',
        'HTTP_AUTHORIZATION' => 'Bearer ' . TEST_KEY,
    )));
    $json = json_decode($status['response'], true);
    eq(true, $json['checks']['reach_allsight'], 'status answers');
});
