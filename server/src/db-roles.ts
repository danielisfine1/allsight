// Creates or updates the server's login role from .env, as the owner:
//   npm run db:roles
//
// DB_SERVER_USER logs in with DB_SERVER_PASSWORD and holds app_rw (rows) and
// secrets_rw (the credentials vault), docs/planning/backend/05 §6. A fresh
// volume gets it from db/init/20-server-role.sh; a volume made before that
// script needs this once (README, Database). Safe to run again: it resets the
// password to the one in .env and re-grants the two group roles.

import pg from "pg";
import { ownerDatabase } from "./config.ts";

const user = process.env.DB_SERVER_USER;
const password = process.env.DB_SERVER_PASSWORD;
if (!user || !password) {
  console.error("Set DB_SERVER_USER and DB_SERVER_PASSWORD in .env first (.env.example, Server).");
  process.exit(1);
}

const client = new pg.Client(ownerDatabase());
try {
  await client.connect();
  const ident = client.escapeIdentifier(user);
  // Role DDL takes no bind parameters: the password goes in as a quoted literal.
  const secret = client.escapeLiteral(password);
  const { rows } = await client.query("select 1 from pg_roles where rolname = $1", [user]);
  await client.query(rows.length ? `alter role ${ident} login password ${secret}` : `create role ${ident} login password ${secret}`);
  // The migrations create secrets_rw; this also works before them.
  await client.query("do $$ begin if not exists (select from pg_roles where rolname = 'secrets_rw') then create role secrets_rw nologin; end if; end $$");
  await client.query(`grant app_rw, secrets_rw to ${ident}`);
  console.log(`${rows.length ? "updated" : "created"} role ${user} (app_rw, secrets_rw)`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
