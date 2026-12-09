<?php
// AllSight's stand-in inside the container: /stub.php/<mode>/v1/events, logs each request.
$mode = explode('/', trim(isset($_SERVER['PATH_INFO']) ? $_SERVER['PATH_INFO'] : '', '/'))[0];
file_put_contents(__DIR__ . '/stub.log', json_encode(array('t' => microtime(true), 'mode' => $mode, 'body' => file_get_contents('php://input'))) . "\n", FILE_APPEND | LOCK_EX);
if ($mode === 'slow') {
    sleep(3);
}
http_response_code(202);
