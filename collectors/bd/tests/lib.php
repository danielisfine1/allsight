<?php
// Test helpers: a tiny test registry, assertions, the stub AllSight servers, and
// bd_request(), which runs one emulated BD request in a child process (bd-request.php).
// Plain PHP 7.2+, no dependencies.

require_once __DIR__ . '/contract.php';

define('WIDGET_FILE', dirname(__DIR__) . '/allsight-collector.php');
define('REPO_ROOT', dirname(dirname(dirname(__DIR__))));
// The line INSTALL.md tells you to paste at the top of the Bootstrap Theme Framework.
define('INSTALL_LINE', 'widget("allsight-collector", "", $w["website_id"], $w);');
define('TEST_KEY', 'as_live_TestKey0123456789abcdefghijklmn');

final class TestFailure extends Exception
{
}

$GLOBALS['__tests'] = array();

function test($name, $fn)
{
    $GLOBALS['__tests'][] = array($name, $fn);
}

function ok($condition, $message)
{
    if (!$condition) {
        throw new TestFailure($message);
    }
}

function eq($expected, $actual, $message)
{
    if ($expected !== $actual) {
        throw new TestFailure($message . "\n      expected: " . var_export($expected, true) . "\n      actual:   " . var_export($actual, true));
    }
}

function note($message)
{
    echo '      ' . $message . "\n";
}

function no_contract_errors($json, $message)
{
    $errors = contract_errors($json);
    ok(!$errors, $message . ': ' . implode('; ', $errors));
}

// ---- Temp files, cleaned up at exit --------------------------------------------
function temp_dir()
{
    static $n = 0;
    $dir = sys_get_temp_dir() . '/allsight-tests-' . getmypid() . '-' . (++$n);
    mkdir($dir, 0777, true);
    $GLOBALS['__temp_dirs'][] = $dir;
    return $dir;
}

function remove_tree($dir)
{
    foreach (glob($dir . '/{,.}*', GLOB_BRACE) as $path) {
        if (basename($path) === '.' || basename($path) === '..') {
            continue;
        }
        is_dir($path) ? remove_tree($path) : unlink($path);
    }
    @rmdir($dir);
}

function free_port()
{
    $socket = stream_socket_server('tcp://127.0.0.1:0');
    $name = stream_socket_get_name($socket, false);
    fclose($socket);
    return (int) substr($name, strrpos($name, ':') + 1);
}

// ---- Stub servers --------------------------------------------------------------
function stub($lane = 'main')
{
    static $servers = array();
    if (!isset($servers[$lane])) {
        $port = free_port();
        $log = temp_dir() . '/stub.log';
        touch($log);
        $cmd = 'exec ' . escapeshellarg(PHP_BINARY) . ' -S 127.0.0.1:' . $port . ' ' . escapeshellarg(__DIR__ . '/stub-allsight.php');
        $proc = proc_open($cmd, array(0 => array('file', '/dev/null', 'r'), 1 => array('file', '/dev/null', 'w'), 2 => array('file', '/dev/null', 'w')), $pipes, __DIR__, array('STUB_LOG' => $log));
        wait_for_port($port);
        $servers[$lane] = array('port' => $port, 'log' => $log, 'proc' => $proc);
        $GLOBALS['__procs'][] = $proc;
    }
    return $servers[$lane];
}

function garbage_server()
{
    static $server = null;
    if ($server === null) {
        $port = free_port();
        $cmd = 'exec ' . escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/garbage-server.php') . ' ' . $port;
        $proc = proc_open($cmd, array(0 => array('file', '/dev/null', 'r'), 1 => array('file', '/dev/null', 'w'), 2 => array('file', '/dev/null', 'w')), $pipes);
        wait_for_port($port);
        $server = array('port' => $port, 'proc' => $proc);
        $GLOBALS['__procs'][] = $proc;
    }
    return $server;
}

function wait_for_port($port)
{
    for ($i = 0; $i < 100; $i++) {
        $conn = @fsockopen('127.0.0.1', $port, $errno, $errstr, 0.1);
        if ($conn) {
            fclose($conn);
            return;
        }
        usleep(50000);
    }
    throw new TestFailure("nothing listening on port $port");
}

// A unique endpoint on a stub: http://127.0.0.1:<port>/<mode>/<id>/v1/events
// A slow endpoint gets a stub of its own: the built-in server answers one request
// at a time, and a sleeping one must not hold up (or hide) the next test's.
function endpoint($mode)
{
    static $n = 0;
    $id = 't' . getmypid() . '-' . (++$n);
    $lane = $mode === 'slow' ? 'slow-' . $id : 'main';
    $url = 'http://127.0.0.1:' . stub($lane)['port'] . '/' . $mode . '/' . $id . '/v1/events';
    $GLOBALS['__lanes'][$url] = $lane;
    return $url;
}

// What the stub received for one endpoint (bodies decoded).
function received($endpoint)
{
    $lane = $GLOBALS['__lanes'][$endpoint];
    $path = parse_url($endpoint, PHP_URL_PATH);
    $out = array();
    foreach (file(stub($lane)['log'], FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
        $entry = json_decode($line, true);
        if (parse_url($entry['uri'], PHP_URL_PATH) === $path) {
            $entry['body'] = base64_decode($entry['body']);
            $out[] = $entry;
        }
    }
    return $out;
}

// ---- One emulated BD request ----------------------------------------------------
function ai_ua()
{
    return 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.3; +https://openai.com/gptbot';
}

function human_ua()
{
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
}

function page_body()
{
    $rows = '';
    for ($i = 0; $i < 400; $i++) {
        $rows .= '<div class="member-card"><h3>Dr. Zoë Nuñez #' . $i . '</h3><p>Família dentist — 4.9 ★ — open today</p></div>' . "\n";
    }
    return '<main>' . $rows . '</main>';
}

// The version the widget file declares (source.test.php checks it against the changelog).
function widget_version()
{
    preg_match("/define[(]'ALLSIGHT_COLLECTOR_VERSION', '([^']+)'[)]/", file_get_contents(WIDGET_FILE), $m);
    return $m[1];
}

function config($endpoint, $extra = array())
{
    return array_merge(array(
        'ALLSIGHT_KEY' => TEST_KEY,
        'ALLSIGHT_ENDPOINT' => $endpoint,
        'ALLSIGHT_STATE_DIR' => temp_dir(),
    ), $extra);
}

// Runs one request. $spec: mode (page|api), with_widget, finish (litespeed|fastcgi|none),
// config (ALLSIGHT_* constants), server ($_SERVER), get, post, status, page_sleep_ms,
// bd_shutdown_echo, bd_exit (BD's shutdown ends the request; false = plain PHP). Returns the visitor's bytes and when they arrived, the process's
// own stdout/stderr/exit code, and the harness's marks.
function bd_request($spec)
{
    return bd_wait(bd_start($spec));
}

function bd_start($spec)
{
    $dir = temp_dir();
    $spec = array_merge(array(
        'mode' => 'page',
        'with_widget' => true,
        'finish' => 'litespeed',
        'config' => array(),
        'server' => array(),
        'get' => array(),
        'post' => array(),
        'status' => 200,
        'page_sleep_ms' => 0,
        'bd_shutdown_echo' => '',
        'bd_exit' => true,
        'page_body' => page_body(),
        'widget_file' => WIDGET_FILE,
        'install_line' => INSTALL_LINE,
    ), $spec);
    $spec['server'] = array_merge(array(
        'REQUEST_METHOD' => 'GET',
        'REQUEST_URI' => '/dentists/austin?page=2',
        'HTTP_HOST' => 'www.Example-Directory.com',
        'HTTPS' => 'on',
        'SERVER_SOFTWARE' => 'LiteSpeed',
        'REMOTE_ADDR' => '20.171.207.130',
        'HTTP_USER_AGENT' => human_ua(),
        'HTTP_ACCEPT' => 'text/html',
        'HTTP_COOKIE' => 'userid=0; PHPSESSID=not-for-allsight',
    ), $spec['server']);
    $listener = stream_socket_server('tcp://127.0.0.1:0');
    $name = stream_socket_get_name($listener, false);
    $spec['client_port'] = (int) substr($name, strrpos($name, ':') + 1);
    $spec['marks_file'] = $dir . '/marks.json';
    file_put_contents($dir . '/spec.ser', serialize($spec)); // serialize: request data may be invalid UTF-8

    $cmd = 'exec ' . escapeshellarg(PHP_BINARY) . ' -d opcache.enable_cli=0 ' . escapeshellarg(__DIR__ . '/bd-request.php') . ' ' . escapeshellarg($dir . '/spec.ser');
    $t0 = microtime(true);
    $proc = proc_open($cmd, array(0 => array('file', '/dev/null', 'r'), 1 => array('file', $dir . '/stdout', 'w'), 2 => array('file', $dir . '/stderr', 'w')), $pipes);
    return array('dir' => $dir, 'spec' => $spec, 'listener' => $listener, 'proc' => $proc, 't0' => $t0);
}

// Several requests at once (to test the state file's locking).
function bd_requests_parallel($specs)
{
    $started = array();
    foreach ($specs as $spec) {
        $started[] = bd_start($spec);
    }
    return array_map('bd_wait', $started);
}

function bd_wait($started)
{
    $dir = $started['dir'];
    $spec = $started['spec'];
    $listener = $started['listener'];
    $proc = $started['proc'];
    $t0 = $started['t0'];
    $conn = @stream_socket_accept($listener, 20);
    ok($conn !== false, 'the request never connected (did bd-request.php crash?): ' . @file_get_contents($dir . '/stderr'));
    $response = stream_get_contents($conn);
    $eof = microtime(true);
    fclose($conn);
    fclose($listener);
    $exit = proc_close($proc);
    $done = microtime(true);
    $marks = json_decode((string) @file_get_contents($spec['marks_file']), true);
    return array(
        'response' => $response,
        'eof_ms' => ($eof - $t0) * 1000,
        'exit_ms' => ($done - $t0) * 1000,
        'stdout' => file_get_contents($dir . '/stdout'),
        'stderr' => file_get_contents($dir . '/stderr'),
        'exit' => $exit,
        'marks' => $marks ? $marks['marks'] : array(),
        'leaks' => $marks ? $marks['leaks'] : null,
        'functions' => $marks ? $marks['functions'] : array(),
    );
}

// The wall time the widget adds before the visitor has the response: its own
// eval at the top of the Framework, plus (when it finishes the response itself)
// the gap between the end of the page and that finish call.
function added_before_flush_ms($run)
{
    $m = $run['marks'];
    $ms = 0.0;
    if (isset($m['widget_start'], $m['widget_end'])) {
        $ms += ($m['widget_end'] - $m['widget_start']) * 1000;
    }
    if (isset($m['finish'], $m['main_end'])) {
        $ms += ($m['finish'] - $m['main_end']) * 1000;
    }
    return $ms;
}

// The clean-run checks every page request must pass.
function assert_clean($run, $label)
{
    eq('', $run['stderr'], "$label: stderr");
    eq('', $run['stdout'], "$label: nothing printed after the response");
    eq(0, $run['exit'], "$label: exit code");
    if ($run['leaks'] !== null) {
        eq(array(), $run['leaks']['new_vars'], "$label: variables leaked into the shared widget scope");
        eq(false, $run['leaks']['changed'], "$label: BD globals or request data changed");
    }
}

// Load the widget's functions into this process (no key: it does nothing at load).
function load_widget_functions()
{
    if (!function_exists('allsight_collector_match')) {
        $_SERVER['REQUEST_URI'] = '/';
        eval('?>' . file_get_contents(WIDGET_FILE));
        allsight_collector_load();
    }
}

// ---- The breaker's state file, as the widget names it -------------------------
function state_file($config)
{
    return rtrim($config['ALLSIGHT_STATE_DIR'], '/') . '/allsight-collector-'
        . substr(hash('sha256', $config['ALLSIGHT_ENDPOINT'] . '|' . $config['ALLSIGHT_KEY']), 0, 16) . '.json';
}

function read_state($config)
{
    $path = state_file($config);
    return is_file($path) ? json_decode(file_get_contents($path), true) : null;
}

function write_state($config, $state)
{
    file_put_contents(state_file($config), json_encode(array_merge(array(
        'failures' => 0, 'open_until' => 0, 'minute' => 0, 'sent' => 0,
        'last_ok_at' => 0, 'last_fail_at' => 0, 'last_error' => '',
    ), $state)));
}

// How the request ends: BD's LiteSpeed (its shutdown function ends the request,
// so only the widget's destructor runs), or plain PHP (every shutdown function runs).
function request_ends()
{
    return array('BD' => true, 'plain PHP' => false);
}

function ai_request($config, $extra = array())
{
    $spec = array_merge(array('config' => $config), $extra);
    $spec['server'] = array_merge(array('HTTP_USER_AGENT' => ai_ua()), isset($extra['server']) ? $extra['server'] : array());
    return bd_request($spec);
}
