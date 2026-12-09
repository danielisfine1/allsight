<?php
// A BD-like page on real LiteSpeed + lsphp: the widget is eval'd inside an output
// buffer the way BD does it, BD has a shutdown function that adds to the page, and
// the page ends as a 404. ?mode= picks the stub's behaviour; ?widget=0 leaves it out;
// ?bdexit=1 ends the request the way BD's LiteSpeed does (measured 2026-10-20): a BD
// shutdown function flushes the page and exits, so the widget's own never runs.
require __DIR__ . '/settings.php';

function widget($name)
{
    ob_start();
    eval('?' . '>' . file_get_contents(__DIR__ . '/allsight-collector.php'));
    return ob_get_clean();
}

register_shutdown_function(function () {
    echo '<!-- added by a BD shutdown function -->';
});
if (isset($_GET['bdexit']) && $_GET['bdexit'] === '1') {
    register_shutdown_function(function () {
        while (ob_get_level() > 0) {
            ob_end_flush();
        }
        exit;
    });
}
ob_start();
$w = array('website_id' => 1);
if (!isset($_GET['widget']) || $_GET['widget'] !== '0') {
    widget('allsight-collector');
}
http_response_code(404);
echo '<!DOCTYPE html><html><body>' . str_repeat('<p>Dentists in Austin</p>', 2000) . '</body></html>';
