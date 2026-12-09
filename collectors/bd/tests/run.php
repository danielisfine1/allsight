<?php
// Runs every tests/*.test.php: php tests/run.php [filter]
// Exit code 0 when all pass. Works on PHP 7.2 through 8.x.

error_reporting(E_ALL);
ini_set('display_errors', '1');
set_error_handler(function ($severity, $message, $file, $line) {
    if (!(error_reporting() & $severity)) {
        return false; // silenced with @
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});

require __DIR__ . '/lib.php';

$GLOBALS['__procs'] = array();
$GLOBALS['__temp_dirs'] = array();
register_shutdown_function(function () {
    foreach ($GLOBALS['__procs'] as $proc) {
        @proc_terminate($proc);
    }
    foreach ($GLOBALS['__temp_dirs'] as $dir) {
        remove_tree($dir);
    }
});

$files = glob(__DIR__ . '/*.test.php');
sort($files);
foreach ($files as $file) {
    require $file;
}

$filter = isset($argv[1]) ? $argv[1] : '';
$passed = 0;
$failed = array();
$started = microtime(true);
echo 'PHP ' . PHP_VERSION . "\n";
foreach ($GLOBALS['__tests'] as $entry) {
    list($name, $fn) = $entry;
    if ($filter !== '' && stripos($name, $filter) === false) {
        continue;
    }
    $t = microtime(true);
    try {
        $fn();
        $passed++;
        printf("ok   %s (%d ms)\n", $name, (microtime(true) - $t) * 1000);
    } catch (Throwable $e) {
        $failed[] = $name;
        $where = $e instanceof TestFailure ? '' : ' [' . get_class($e) . ' at ' . basename($e->getFile()) . ':' . $e->getLine() . ']';
        printf("FAIL %s\n      %s%s\n", $name, $e->getMessage(), $where);
    }
}
printf("\n%d passed, %d failed (%.1f s)\n", $passed, count($failed), microtime(true) - $started);
exit($failed ? 1 : 0);
