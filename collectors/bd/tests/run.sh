#!/usr/bin/env bash
# Runs the BD collector's tests on this machine's PHP, then on PHP 7.2 (what BD
# sites run, ea-php72) in Docker when Docker is available.
#   collectors/bd/tests/run.sh [filter]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"

php "$here/run.php" "$@"

if command -v docker > /dev/null && docker info > /dev/null 2>&1; then
  echo
  docker run --rm -v "$repo":"$repo" -w "$here" php:7.2-cli php run.php "$@"
else
  echo "Docker not available: skipped the PHP 7.2 run."
fi
