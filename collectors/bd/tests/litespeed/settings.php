<?php
define('ALLSIGHT_KEY', 'as_live_LiteSpeedCheck000000000000000');
define('ALLSIGHT_ENDPOINT', 'http://127.0.0.1:8088/stub.php/' . (isset($_GET['mode']) ? $_GET['mode'] : 'ok') . '/v1/events');
define('ALLSIGHT_STATE_DIR', __DIR__ . '/state');
