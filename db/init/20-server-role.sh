#!/bin/sh
# Runs once, when the container starts with an empty data volume, after
# 10-app-role.sh.
#
# Creates the server's login role (DB_SERVER_USER): the app role's rows
# (app_rw) plus the credentials vault (secrets_rw, docs/planning/backend/05
# §6). The web app keeps DB_APP_USER, which can't read the vault. Skipped when
# .env has no DB_SERVER_USER; `npm run db:roles` creates it later, and does
# the same for a volume that existed before this script (README, Database).
set -eu

[ -n "${DB_SERVER_USER:-}" ] || exit 0

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v server_user="$DB_SERVER_USER" \
  -v server_password="${DB_SERVER_PASSWORD:?set DB_SERVER_PASSWORD in .env}" <<'SQL'
create role secrets_rw nologin;
create role :"server_user" login password :'server_password' in role app_rw, secrets_rw;
SQL
