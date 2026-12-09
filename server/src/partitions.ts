// Monthly partitions (04 §11.2): before writing rows dated in a month, make
// sure its partitions exist, through the owner's ops.ensure_partitions()
// (migrations/*_ops.sql). Runs on its own connection, outside any tenant
// transaction, because creating a partition briefly locks its parent. Each
// month is checked once per process.

import { db } from "./db.ts";

const ready = new Set<string>();

const monthOf = (date: Date | string) => (typeof date === "string" ? date : date.toISOString()).slice(0, 7);

export async function ensurePartitions(dates: Array<Date | string>): Promise<void> {
  const months = [...new Set(dates.map(monthOf))].filter((m) => !ready.has(m)).sort();
  if (!months.length) return;
  await db().query("select ops.ensure_partitions($1::date, $2::date)", [`${months[0]}-01`, `${months.at(-1)}-01`]);
  for (const m of months) ready.add(m);
}

/** The worker's daily pass: two months back (backfills) to three ahead. */
export async function ensureUpcomingPartitions(now = new Date()): Promise<number> {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 3, 1));
  const { rows } = await db().query<{ made: number }>("select ops.ensure_partitions($1::date, $2::date) as made", [from, to]);
  return rows[0]?.made ?? 0;
}
