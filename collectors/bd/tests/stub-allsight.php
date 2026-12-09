<?php
// A stand-in for AllSight's ingest endpoint, run with `php -S 127.0.0.1:<port> stub-allsight.php`.
// The first path segment picks the behaviour, so one test's endpoint says what it wants:
//   /ok/...       202, empty body (the contract's happy path)
//   /slow/...     waits 3 s, then 202 (longer than the widget's 1 s limit)
//   /e500/...     500 with an HTML error page
//   /e401/...     401 (a revoked key)
//   /garbage/...  200 with binary junk and nonsense headers
//   /huge/...     202 with a 50 MB body (the widget must not hold it in memory)
// Every request is appended to $STUB_LOG as one JSON line before answering.

$path = (string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$segments = explode('/', trim($path, '/'));
$mode = $segments[0];

$log = getenv('STUB_LOG');
if ($log) {
    file_put_contents($log, json_encode(array(
        't' => microtime(true),
        'method' => $_SERVER['REQUEST_METHOD'],
        'uri' => $_SERVER['REQUEST_URI'],
        'headers' => array_change_key_case(getallheaders(), CASE_LOWER),
        'body' => base64_encode(file_get_contents('php://input')),
    )) . "\n", FILE_APPEND | LOCK_EX);
}

switch ($mode) {
    case 'ok':
        http_response_code(202);
        break;
    case 'slow':
        sleep(3);
        http_response_code(202);
        break;
    case 'e500':
        http_response_code(500);
        echo '<html><body>Internal Server Error</body></html>';
        break;
    case 'e401':
        http_response_code(401);
        header('Content-Type: application/json');
        echo '{"error":"unauthorized"}';
        break;
    case 'garbage':
        http_response_code(200);
        header('X-Junk: ' . bin2hex(random_bytes(32)));
        echo random_bytes(4096);
        break;
    case 'huge':
        http_response_code(202);
        $chunk = str_repeat('x', 1024 * 1024);
        for ($i = 0; $i < 50; $i++) {
            echo $chunk;
        }
        break;
    default:
        http_response_code(404);
}
