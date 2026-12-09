#!/usr/bin/env bash
# The widget on a real LiteSpeed server (OpenLiteSpeed + lsphp 8.2, the closest
# public image to BD's LiteSpeed): litespeed_finish_request() hands the visitor the
# page before the send, BD's shutdown output survives, the final 404 is reported,
# the send still happens when BD's shutdown ends the request (from the widget's
# destructor), and the Authorization header reaches PHP for the status action.
#   collectors/bd/tests/litespeed/check.sh      (needs Docker; pulls ~250 MB once)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
image="litespeedtech/openlitespeed:1.9.3-lsphp82"
work="$(mktemp -d)"
name="allsight-ls-check-$$"
trap 'docker rm -f "$name" > /dev/null 2>&1 || true; rm -rf "$work"' EXIT

cp "$here"/page.php "$here"/settings.php "$here"/stub.php "$here"/api.php "$here/../../allsight-collector.php" "$work"/
cp "$here"/htaccess "$work"/.htaccess
mkdir -p "$work/state"
touch "$work/stub.log"
chmod -R a+rwX "$work"
chmod a+rw "$work/stub.log"
port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
docker run -d --name "$name" -p "127.0.0.1:$port:8088" -v "$work":/usr/local/lsws/Example/html "$image" > /dev/null
for _ in $(seq 1 60); do
  curl -s -o /dev/null "http://127.0.0.1:$port/stub.php/ping" && break
  sleep 0.5
done
: > "$work/stub.log"

fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
url="http://127.0.0.1:$port"

human=$(curl -s -o "$work/human.html" -w '%{http_code} %{time_total}' -A 'Mozilla/5.0 Chrome/141.0' "$url/page.php?mode=slow")
crawler=$(curl -s -o "$work/crawler.html" -w '%{http_code} %{time_total}' -A 'Mozilla/5.0 (compatible; GPTBot/1.3; +https://openai.com/gptbot)' "$url/page.php?mode=slow")
baseline=$(curl -s -o "$work/baseline.html" -w '%{http_code} %{time_total}' -A 'Mozilla/5.0 (compatible; GPTBot/1.3; +https://openai.com/gptbot)' "$url/page.php?mode=slow&widget=0")
echo "     human: $human   crawler (AllSight slow): $crawler   crawler without widget: $baseline"
check "the crawler gets the 404 page" '[[ "${crawler%% *}" == 404 ]]'
check "the crawler isn't kept waiting while AllSight takes 3 s" 'awk -v t="${crawler##* }" "BEGIN { exit !(t < 0.5) }"'
check "same bytes as without the widget, BD's shutdown output included" 'cmp -s "$work/crawler.html" "$work/baseline.html" && tail -c 45 "$work/crawler.html" | grep -q "added by a BD shutdown function"'
check "same bytes for a human" 'cmp -s "$work/human.html" "$work/baseline.html"'
sleep 1.5
check "exactly one event reached AllSight (the crawler's)" '[[ $(grep -c . "$work/stub.log") == 1 ]]'
event=$(head -1 "$work/stub.log")
echo "     event: $(echo "$event" | python3 -c 'import json,sys; print(json.loads(json.load(sys.stdin)["body"]))' | cut -c1-400)"
check "it reports status 404 and the LiteSpeed platform" 'echo "$event" | python3 -c "import json,sys; b=json.loads(json.load(sys.stdin)[\"body\"]); e=b[\"events\"][0]; sys.exit(not (e[\"status\"] == 404 and b[\"collector\"][\"platform\"].startswith(\"BD LiteSpeed PHP\")))"'

# BD's own end of request: its shutdown function exits, so only the widget's destructor runs.
bd_crawler=$(curl -s -o "$work/bd-crawler.html" -w '%{http_code} %{time_total}' -A 'Mozilla/5.0 (compatible; GPTBot/1.3; +https://openai.com/gptbot)' "$url/page.php?mode=slow&bdexit=1")
bd_baseline=$(curl -s -o "$work/bd-baseline.html" -w '%{http_code} %{time_total}' -A 'Mozilla/5.0 (compatible; GPTBot/1.3; +https://openai.com/gptbot)' "$url/page.php?mode=slow&bdexit=1&widget=0")
echo "     BD end: crawler (AllSight slow): $bd_crawler   without widget: $bd_baseline"
check "BD end: the crawler isn't kept waiting while AllSight takes 3 s" 'awk -v t="${bd_crawler##* }" "BEGIN { exit !(t < 0.5) }"'
check "BD end: same bytes as without the widget, BD's shutdown output included" 'cmp -s "$work/bd-crawler.html" "$work/bd-baseline.html" && tail -c 45 "$work/bd-crawler.html" | grep -q "added by a BD shutdown function"'
sleep 1.5
check "BD end: the destructor sent exactly one more event" '[[ $(grep -c . "$work/stub.log") == 2 ]]'

status=$(curl -s -H "Authorization: Bearer as_live_LiteSpeedCheck000000000000000" "$url/api/widget/json/get/allsight-collector?action=status")
echo "     status: $status"
check "status: litespeed_finish_request exists and Authorization reaches PHP" 'echo "$status" | python3 -c "import json,sys; s=json.load(sys.stdin); sys.exit(not (s[\"checks\"][\"finish_request\"] and s[\"finish_function\"] == \"litespeed_finish_request\"))"'
docker logs "$name" 2>&1 | grep -i "error" | head -5 || true
exit $fail
