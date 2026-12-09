// Dirty windows (04 §11.5). A producer marks every (site, source, local day)
// its facts touched, in the same transaction as the facts, and enqueues the
// rollup job there too, so a window can't be written and forgotten. The
// rollup job claims windows with FOR UPDATE SKIP LOCKED, recomputes each one
// whole from facts, and clears it only if no newer mark arrived meanwhile.

import { enqueue } from "../jobs/boss.ts";
import type { Tx } from "../tenant.ts";

export type RollupSource = "cloudflare" | "prompt_runs" | "logs" | "ga4" | "tag";

export async function markDirty(
  tx: Tx,
  window: { clientId: string; siteId: string; source: RollupSource },
  days: string[],
): Promise<void> {
  const unique = [...new Set(days)];
  if (!unique.length) return;
  await tx.query(
    `insert into ops.dirty_windows as d (client_id, site_id, source, day)
     select $1, $2, $3, unnest($4::date[])
     on conflict (client_id, site_id, source, day) do update
       set generation = d.generation + 1, dirtied_at = now()`,
    [window.clientId, window.siteId, window.source, unique],
  );
  await enqueue(tx, "rollup.window", window, { singletonKey: `${window.siteId}:${window.source}` });
}

export type Claimed = { day: string; generation: string };

/** Locks up to `limit` dirty windows of a site and source for this transaction; others skip them. */
export async function claimDirty(tx: Tx, window: { clientId: string; siteId: string; source: RollupSource }, limit = 31): Promise<Claimed[]> {
  const { rows } = await tx.query<Claimed>(
    `select day::text as day, generation::text as generation from ops.dirty_windows
      where client_id = $1 and site_id = $2 and source = $3
      order by day
      limit $4
      for update skip locked`,
    [window.clientId, window.siteId, window.source, limit],
  );
  return rows;
}

/** Clears the claimed windows whose generation is unchanged; the rest stay dirty. */
export async function clearDirty(tx: Tx, window: { clientId: string; siteId: string; source: RollupSource }, claimed: Claimed[]): Promise<void> {
  if (!claimed.length) return;
  await tx.query(
    `delete from ops.dirty_windows d
      using unnest($4::date[], $5::bigint[]) as c(day, generation)
      where d.client_id = $1 and d.site_id = $2 and d.source = $3 and d.day = c.day and d.generation = c.generation`,
    [window.clientId, window.siteId, window.source, claimed.map((c) => c.day), claimed.map((c) => c.generation)],
  );
}
