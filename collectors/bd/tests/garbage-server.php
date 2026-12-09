<?php
// A TCP server that answers every connection with bytes that aren't HTTP, then hangs up.
// Usage: php garbage-server.php <port>

$server = stream_socket_server('tcp://127.0.0.1:' . (int) $argv[1], $errno, $errstr);
if (!$server) {
    fwrite(STDERR, "listen failed: $errstr\n");
    exit(1);
}
while (true) {
    $conn = @stream_socket_accept($server, 60);
    if (!$conn) {
        continue;
    }
    fread($conn, 8192);
    fwrite($conn, "\x00\xff\xfeSSH-2.0-not-http\r\n" . random_bytes(512));
    fclose($conn);
}
