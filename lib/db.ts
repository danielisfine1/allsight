import "server-only";
import { Pool } from "pg";

// One pool per process, connected as the app role (rows only, no schema
// changes). Kept on globalThis so `next dev` reloads reuse it instead of
// opening new connections each time.
const globalForDb = globalThis as typeof globalThis & { pgPool?: Pool };

export const pool = (globalForDb.pgPool ??= new Pool({
  host: process.env.POSTGRES_HOST || "127.0.0.1",
  port: Number(process.env.POSTGRES_PORT || 5434),
  database: process.env.POSTGRES_DB,
  user: process.env.DB_APP_USER,
  password: process.env.DB_APP_PASSWORD,
  max: 10,
}));
