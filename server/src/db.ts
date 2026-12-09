import pg from "pg";
import { hasServerRole, serverDatabase } from "./config.ts";

let pool: pg.Pool | undefined;

/**
 * The shared Postgres pool, connected as the server's role (DB_SERVER_USER:
 * rows plus the credentials vault; the app role when it isn't set). Created
 * on first use.
 */
export function db(): pg.Pool {
  if (!pool) {
    if (!hasServerRole()) {
      console.warn("DB_SERVER_USER is not set: connecting as DB_APP_USER, which can't read the credentials vault (README, Database).");
    }
    pool = new pg.Pool({ ...serverDatabase(), max: 10 });
    // An idle client losing its connection must not crash the process.
    pool.on("error", (err) => console.error("Postgres pool error:", err));
  }
  return pool;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
}
