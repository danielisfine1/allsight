#!/bin/sh
# Runs once, when the container starts with an empty data volume.
#
# Creates the app role that the web app and the server connect as. It can read
# and write rows, but cannot create, alter or drop anything: schema changes go
# through migrations, run as the owner (POSTGRES_USER).
#
# The privileges sit on a fixed-name group role, app_rw, so migrations can
# grant to it by name whatever DB_APP_USER is called.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner="$POSTGRES_USER" \
  -v db="$POSTGRES_DB" \
  -v app_user="$DB_APP_USER" \
  -v app_password="$DB_APP_PASSWORD" <<'SQL'
create role app_rw nologin;
create role :"app_user" login password :'app_password' in role app_rw;

revoke all on database :"db" from public;
grant connect, temporary on database :"db" to app_rw;
grant usage on schema public to app_rw;

-- Tables and sequences the owner creates later (in migrations), in any schema,
-- are readable and writable by app_rw without per-table grants. A migration
-- that creates a new schema still has to `grant usage on schema <name> to app_rw`.
alter default privileges for role :"owner"
  grant select, insert, update, delete on tables to app_rw;
alter default privileges for role :"owner"
  grant usage, select on sequences to app_rw;
SQL
