<?php
// The filter: which requests become events at all (contract: "What a collector sends at all").

test('filter: the user-agent tokens are exactly the crawler registry\'s', function () {
    $registry = REPO_ROOT . '/server/src/crawlers/registry.ts';
    ok(is_file($registry), "registry not found at $registry (run the tests from the repository)");
    preg_match_all('/uaTokens: \[([^\]]*)\]/', file_get_contents($registry), $m);
    $expected = array();
    foreach ($m[1] as $list) {
        preg_match_all('/"([^"]+)"/', $list, $tokens);
        $expected = array_merge($expected, $tokens[1]);
    }
    load_widget_functions();
    $actual = array_values(allsight_collector_ua_tokens());
    sort($expected);
    sort($actual);
    eq($expected, $actual, 'copy the registry\'s uaTokens into allsight_collector_ua_tokens()');
});

test('filter: the token list is keyed lower-case, longest first', function () {
    load_widget_functions();
    $previous = PHP_INT_MAX;
    foreach (allsight_collector_ua_tokens() as $needle => $token) {
        eq(strtolower($token), $needle, "key for $token");
        ok(strlen($needle) <= $previous, "$token is out of order");
        $previous = strlen($needle);
    }
});

test('filter: real AI crawler and agent user agents match', function () {
    load_widget_functions();
    $cases = array(
        'GPTBot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.3; +https://openai.com/gptbot',
        'OAI-SearchBot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot',
        'ChatGPT-User' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
        'ClaudeBot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
        'Claude-User' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
        'Claude-SearchBot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)',
        'PerplexityBot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
        'Perplexity-User' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
        'Googlebot' => 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.122 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Google-CloudVertexBot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-CloudVertexBot; +https://cloud.google.com/enterprise-search)',
        'Google-Agent' => 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Google-Agent)',
        'Google-NotebookLM' => 'Google-NotebookLM',
        'bingbot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
        'Applebot' => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
        'Amazonbot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot) Chrome/119.0.6045.214 Safari/537.36',
        'Amzn-SearchBot' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amzn-SearchBot/0.1) Chrome/119.0.6045.214 Safari/537.36',
        'Bytespider' => 'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)',
        'CCBot' => 'CCBot/2.0 (https://commoncrawl.org/faq/)',
        'meta-externalagent' => 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
        'meta-externalfetcher' => 'meta-externalfetcher/1.1',
        'DuckAssistBot' => 'DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)',
        'MistralAI-User' => 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-User/1.0; +https://docs.mistral.ai/robots)',
        'YouBot' => 'Mozilla/5.0 (compatible; YouBot (+http://www.you.com))',
    );
    foreach ($cases as $token => $ua) {
        eq(array('kind' => 'crawler', 'match' => 'ua:' . $token), allsight_collector_match($ua, '', '/'), $ua);
        eq(array('kind' => 'crawler', 'match' => 'ua:' . $token), allsight_collector_match(strtoupper($ua), '', '/'), "upper-case $ua");
    }
});

test('filter: people and other bots do not match', function () {
    load_widget_functions();
    $people = array(
        human_ua(),
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
        'Googlebot-Image/1.0',
        'Mozilla/5.0 (compatible; Googlebot-Video/1.0)',
        'AdsBot-Google (+http://www.google.com/adsbot.html)',
        'Mediapartners-Google',
        'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
        'BrilliantDirectoriesScreenshotBot/1.0',
        'curl/8.7.1',
        'python-requests/2.32.3',
        'Mozilla/5.0 (compatible; MJ12bot/v1.4.8; http://mj12bot.com/)',
        'MyGPTBotClone/1.0',
        'GPTBotX/1.0',
        'Applebot-Extended-ish',
        '',
    );
    foreach ($people as $ua) {
        eq(null, allsight_collector_match($ua, '', '/dentists?page=2'), "matched: $ua");
    }
});

test('filter: AI referrers match by host, never by lookalike', function () {
    load_widget_functions();
    $hits = array(
        'https://chatgpt.com/' => 'chatgpt.com',
        'https://chat.openai.com/c/123' => 'chat.openai.com',
        'https://www.perplexity.ai/search?q=dentist' => 'perplexity.ai',
        'https://gemini.google.com/app/abc' => 'gemini.google.com',
        'https://copilot.microsoft.com/chats/x' => 'copilot.microsoft.com',
        'https://claude.ai/' => 'claude.ai',
        'https://CHATGPT.COM./' => 'chatgpt.com',
    );
    foreach ($hits as $referer => $host) {
        eq(array('kind' => 'ai_referral', 'match' => 'ref:' . $host), allsight_collector_match(human_ua(), $referer, '/'), $referer);
    }
    $misses = array(
        'https://www.google.com/', 'https://www.bing.com/search?q=chatgpt.com', 'https://notchatgpt.com/',
        'https://chatgpt.com.evil.example/', 'https://www.example-directory.com/other', 'android-app://com.openai.chatgpt/',
        'not a url', 'https://example.com/?ref=https://chatgpt.com/',
    );
    foreach ($misses as $referer) {
        eq(null, allsight_collector_match(human_ua(), $referer, '/'), "matched: $referer");
    }
});

test('filter: utm_source matches assistant hosts and names', function () {
    load_widget_functions();
    $hits = array(
        '/x?utm_source=chatgpt.com' => 'chatgpt.com',
        '/x?a=1&utm_source=perplexity&utm_medium=referral' => 'perplexity',
        '/x?utm_source=ChatGPT.com' => 'chatgpt.com',
        '/x?utm_source=www.perplexity.ai' => 'perplexity.ai',
        '/x?utm_source=copilot.com&b=2' => 'copilot.com',
    );
    foreach ($hits as $uri => $source) {
        eq(array('kind' => 'ai_referral', 'match' => 'utm:' . $source), allsight_collector_match(human_ua(), '', $uri), $uri);
    }
    foreach (array('/x?xutm_source=chatgpt.com', '/x?utm_source=newsletter', '/x?utm_source=', '/utm_source=chatgpt.com', '/x?q=utm_source=chatgpt.com') as $uri) {
        eq(null, allsight_collector_match(human_ua(), '', $uri), "matched: $uri");
    }
});

test('filter: a crawler user agent wins over a referrer', function () {
    load_widget_functions();
    eq(array('kind' => 'crawler', 'match' => 'ua:ChatGPT-User'),
        allsight_collector_match('Mozilla/5.0; compatible; ChatGPT-User/1.0', 'https://chatgpt.com/', '/x?utm_source=chatgpt.com'), 'kind');
});

test('filter: a human page view costs well under 0.05 ms to check', function () {
    load_widget_functions();
    $t = microtime(true);
    for ($i = 0; $i < 5000; $i++) {
        allsight_collector_match(human_ua(), 'https://www.google.com/search?q=dentist', '/dentists/austin?page=2');
    }
    $ms = (microtime(true) - $t) * 1000 / 5000;
    ok($ms < 0.05, sprintf('%.4f ms per check', $ms));
});
