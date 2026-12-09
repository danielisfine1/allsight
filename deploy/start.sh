#!/usr/bin/env bash
# The app container's entry point: apply pending migrations, then run the
# server, the worker, the collector and the web app together. Whichever exits first takes the other down,
# and Docker's restart policy brings the container back.
set -euo pipefail
cd /app

npm run db:migrate
# Both are safe to repeat: the role is created or updated from .env, and the
# credentials key is created only if it doesn't exist yet.
npm run roles -w server
npm run keygen -w server

trap 'trap - EXIT INT TERM; kill 0 2>/dev/null' EXIT INT TERM
npm run server:start &
npm run worker:start -w server &
npm run collector:start -w server &
# In a container the web app listens on every interface; compose publishes it
# on 127.0.0.1 only.
npx next start --hostname 0.0.0.0 --port "${PORT:-3000}" &
wait -n
