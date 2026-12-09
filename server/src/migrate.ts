// Applies the SQL files in migrations/ that have not run yet, in filename order.
//   npm run db:migrate          apply pending migrations
//   npm run db:migrate:status   list applied and pending ones, change nothing
//
// Runs as the owner role. Each file runs in its own transaction and is recorded
// with a checksum in migrations.applied. Editing a file after it has been
// applied is an error: put the change in a new migration instead.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { ownerDatabase } from "./config.ts";

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);
// Any constant works; it only stops two migrate runs from overlapping.
const LOCK_ID = 4_627_301;

const { values } = parseArgs({ options: { status: { type: "boolean", default: false } } });
const statusOnly = values.status;

const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
const client = new pg.Client(ownerDatabase());

try {
  await client.connect();
  await client.query("select pg_advisory_lock($1)", [LOCK_ID]);
  // Kept out of the public schema so the app role (granted DML on public)
  // cannot touch it.
  await client.query(`
    create schema if not exists migrations;
    create table if not exists migrations.applied (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    );
  `);

  const { rows } = await client.query<{ name: string; checksum: string }>(
    "select name, checksum from migrations.applied",
  );
  const applied = new Map(rows.map((row) => [row.name, row.checksum]));

  for (const name of applied.keys()) {
    if (!files.includes(name)) console.warn(`warning: ${name} was applied but its file is gone`);
  }

  let pending = 0;
  for (const name of files) {
    const sql = await readFile(new URL(name, MIGRATIONS_DIR), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const appliedChecksum = applied.get(name);

    if (appliedChecksum) {
      if (appliedChecksum !== checksum) {
        throw new Error(
          `${name} was edited after it was applied. Put the change in a new migration (npm run db:migrate:new -- <name>).`,
        );
      }
      if (statusOnly) console.log(`  applied  ${name}`);
      continue;
    }

    pending++;
    if (statusOnly) {
      console.log(`  pending  ${name}`);
      continue;
    }

    console.log(`applying ${name}`);
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into migrations.applied (name, checksum) values ($1, $2)", [name, checksum]);
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw new Error(`${name} failed: ${(err as Error).message}`, { cause: err });
    }
  }

  if (statusOnly) console.log(`${pending} pending`);
  else console.log(pending ? `Applied ${pending} migration(s).` : "Nothing to apply.");
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
