<?php
// BD's widget JSON API route (/api/widget/json/get/allsight-collector, rewritten here
// by .htaccess as BD's router does): the widget alone; its output is the answer.
require __DIR__ . '/settings.php';

function widget($name)
{
    ob_start();
    eval('?' . '>' . file_get_contents(__DIR__ . '/allsight-collector.php'));
    return ob_get_clean();
}
echo widget('allsight-collector');
