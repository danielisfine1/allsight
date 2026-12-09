<?php
// One BD page request, emulated in a child process, so shutdown functions run for
// real. What it reproduces (bd-agentic-dev-kit, bd-emulator):
//   - widgets are eval'd (starting in HTML mode) in ONE shared variable scope, output-buffered
//     (knowledge/patterns/WIDGET_SHARED_SCOPE.md);
//   - the whole page sits in BD's output buffer until the request ends;
//   - BD's own shutdown function, registered before the Framework runs, which
//     flushes the page and ends the request, so later shutdown functions never
//     run (bd_exit, the default: measured on BD's LiteSpeed 2026-10-20; off, it
//     is plain PHP, where every shutdown function runs);
//   - the SAPI: litespeed_finish_request() / fastcgi_finish_request() hand the
//     buffered response to the visitor (here: a socket the test reads) and end
//     it; without them the response goes at the very end of the process.
// Usage: php bd-request.php <spec.ser>   (lib.php's bd_request() writes the spec)

error_reporting(E_ALL);
ini_set('display_errors', '1'); // a notice from the widget would land in the page and break byte-identity

$spec = unserialize(file_get_contents($argv[1]));

final class Harness
{
    public static $spec;
    public static $client;
    public static $baseLevel = 0;
    public static $finished = false;
    public static $marks = array();
    public static $widgets = array();
    public static $leaks = null;

    public static function mark($name)
    {
        self::$marks[$name] = microtime(true);
    }

    // What the SAPI's finish function does: flush every buffer, send, close.
    // The base buffer stays open: what is printed after the finish lands there
    // and end() passes it to stdout, where assert_clean() catches it.
    public static function deliver()
    {
        if (self::$finished) {
            return false;
        }
        self::$finished = true;
        while (ob_get_level() > self::$baseLevel) {
            ob_end_flush();
        }
        $bytes = (string) ob_get_contents();
        ob_clean();
        self::send($bytes);
        return true;
    }

    public static function send($bytes)
    {
        fwrite(self::$client, $bytes);
        fclose(self::$client);
    }

    // The base buffer's handler. PHP flushes output buffers after every shutdown
    // function and every destructor, so its final call is the real end of the
    // request: it sends the response if nothing finished it earlier (what a SAPI
    // without a finish function does), then writes the marks.
    public static function end($buffer, $phase)
    {
        if (!($phase & PHP_OUTPUT_HANDLER_FINAL)) {
            return '';
        }
        $late = $buffer;
        if (!self::$finished) {
            self::$finished = true;
            self::mark('end_deliver');
            self::send($buffer);
            $late = '';
        }
        self::mark('end');
        file_put_contents(self::$spec['marks_file'], json_encode(array(
            'marks' => self::$marks,
            'leaks' => self::$leaks,
            'headers' => headers_list(),
            'functions' => array_values(array_filter(get_defined_functions()['user'], function ($f) {
                return strpos($f, 'allsight_collector_') === 0;
            })),
        )));
        return $late;
    }

    public static function finish()
    {
        if (self::$finished) {
            return false;
        }
        self::mark('finish');
        return self::deliver();
    }

    // BD's widget(): eval in the shared scope, buffered, errors become BD's marker.
    public static function render($__h_name)
    {
        $__h_code = self::$widgets[$__h_name];
        foreach ($GLOBALS as $__h_k => $__h_v) {
            if ($__h_k !== 'GLOBALS' && strpos($__h_k, '__h_') !== 0) {
                ${$__h_k} = &$GLOBALS[$__h_k];
            }
        }
        unset($__h_k, $__h_v);
        $__h_before = array_keys(get_defined_vars());
        $__h_watch = $__h_name === 'allsight-collector';
        if ($__h_watch) {
            $__h_snapshot = serialize(array($w, $page, $label, $_SERVER, $_GET, $_POST, $_COOKIE));
            self::mark('widget_start');
        }
        ob_start();
        try {
            eval('?>' . $__h_code);
        } catch (Throwable $__h_e) {
            ob_end_clean();
            return '<!-- Widget error: ' . $__h_name . ' -->';
        }
        $__h_out = ob_get_clean();
        if ($__h_watch) {
            self::mark('widget_end');
            $__h_after = array_keys(get_defined_vars());
            self::$leaks = array(
                'new_vars' => array_values(array_filter(array_diff($__h_after, $__h_before), function ($name) {
                    return strpos($name, '__h_') !== 0;
                })),
                'changed' => serialize(array($w, $page, $label, $_SERVER, $_GET, $_POST, $_COOKIE)) !== $__h_snapshot,
                'output' => $__h_out,
            );
        }
        foreach (get_defined_vars() as $__h_k => $__h_v) {
            if (strpos($__h_k, '__h_') !== 0 && $__h_k !== 'GLOBALS' && !array_key_exists($__h_k, $GLOBALS)) {
                $GLOBALS[$__h_k] = $__h_v;
            }
        }
        return $__h_out;
    }
}

function widget($name, $params = '', $websiteId = null, $w = null)
{
    return Harness::render($name);
}

if ($spec['finish'] === 'litespeed') {
    function litespeed_finish_request()
    {
        return Harness::finish();
    }
}
if ($spec['finish'] === 'fastcgi') {
    function fastcgi_finish_request()
    {
        return Harness::finish();
    }
}

Harness::$spec = $spec;
Harness::$client = stream_socket_client('tcp://127.0.0.1:' . $spec['client_port'], $errno, $errstr, 5);
foreach ($spec['config'] as $name => $value) {
    define($name, $value);
}
foreach ($spec['server'] as $name => $value) {
    $_SERVER[$name] = $value;
}
$_SERVER['REQUEST_TIME_FLOAT'] = microtime(true);
$_SERVER['REQUEST_TIME'] = (int) $_SERVER['REQUEST_TIME_FLOAT'];
$_GET = $spec['get'];
$_POST = $spec['post'];
$_COOKIE = array('userid' => '0', 'PHPSESSID' => 'not-for-allsight');

// The page BD would render. The first line of the Framework is the install line.
Harness::$widgets['allsight-collector'] = file_get_contents($spec['widget_file']);
Harness::$widgets['Bootstrap Theme - HEAD'] = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Dentists in Austin</title></head>';
Harness::$widgets['Bootstrap Theme Framework'] = '<?php' . "\n"
    . ($spec['with_widget'] ? $spec['install_line'] . "\n" : '')
    . 'global $page;' . "\n"
    . 'echo widget("Bootstrap Theme - HEAD", "", $w["website_id"], $w);' . "\n"
    . 'echo "<body class=" . chr(34) . "general-session" . chr(34) . ">";' . "\n"
    . 'echo $page["content"];' . "\n"
    . 'if (Harness::$spec["page_sleep_ms"] > 0) { usleep(Harness::$spec["page_sleep_ms"] * 1000); }' . "\n"
    . 'echo "</body></html>";' . "\n"
    . '?>';

// BD's shared globals (the reserved names other widgets rely on).
$w = array('website_id' => 17114, 'website_url' => 'www.example-directory.com');
$page = array('seo_type' => 'content', 'content' => $spec['page_body'], 'filename' => 'dentists');
$label = array('widget_javascript' => '');
$pars = array('dentists');

if ($spec['bd_shutdown_echo'] !== '') {
    register_shutdown_function(function () {
        echo Harness::$spec['bd_shutdown_echo'];
    });
}
if ($spec['bd_exit']) {
    // What BD's LiteSpeed does (measured on a live site, 2026-10-20): its own
    // shutdown function flushes the page to the SAPI and ends the request, so a
    // shutdown function a widget registers never runs. Destructors still do.
    register_shutdown_function(function () {
        while (ob_get_level() > Harness::$baseLevel) {
            ob_end_flush();
        }
        exit;
    });
}

http_response_code($spec['status']);
ob_start(array('Harness', 'end'));
Harness::$baseLevel = ob_get_level();
if ($spec['mode'] === 'api') {
    // BD's /api/widget/json/... route: the widget alone, its output is the response.
    echo widget('allsight-collector', '', $w['website_id'], $w);
} else {
    echo widget('Bootstrap Theme Framework', '', $w['website_id'], $w);
}
Harness::mark('main_end');
