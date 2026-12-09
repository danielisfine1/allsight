// A client's monthly LLM budget (D8, 04 BR9). Before each provider call the
// run reserves its worst-case cost in one conditional UPDATE: it succeeds only
// if spent + reserved + this estimate stays within the cap, so two workers
// can't both squeeze past it (no read-modify-write, DDIA L4709–4722). After
// the call the reservation becomes the attempt's estimated cost. Months are
// UTC calendar months; each month starts with the client's own cap
// (core.clients.monthly_cap_usd, set on Usage & cost) or else
// CLIENT_MONTHLY_BUDGET_USD.

import { monthlyBudgetUsd } from "../config.ts";
import type { EngineSpec } from "../engine/types.ts";
import { findPrice } from "../engine/prices.ts";
import type { Tx } from "../tenant.ts";

const monthOf = (at: Date) => `${at.toISOString().slice(0, 7)}-01`;

/** Worst-case cost of one attempt: every search call the engine allows, its output cap, and a generous input. */
export function estimateRunCost(spec: EngineSpec): number {
  const price = findPrice(spec.provider, spec.model);
  if (!price) return 0.1;
  const searches = spec.maxSearches;
  const outputTokens = spec.maxOutputTokens;
  const inputTokens = 30_000;
  const usd = (searches * price.searchPer1k) / 1000 + (outputTokens * price.output) / 1e6 + (inputTokens * price.input) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
}

/** Reserves usd for this month; false when it would pass the cap. */
export async function reserve(tx: Tx, clientId: string, usd: number, at = new Date()): Promise<boolean> {
  const month = monthOf(at);
  await tx.query(
    `insert into core.client_budgets (client_id, month, cap_usd)
     select $1, $2, coalesce((select monthly_cap_usd from core.clients where client_id = $1), $3)
     on conflict (client_id, month) do nothing`,
    [clientId, month, monthlyBudgetUsd()],
  );
  const { rowCount } = await tx.query(
    `update core.client_budgets
        set reserved_usd = reserved_usd + $3, updated_at = now()
      where client_id = $1 and month = $2 and spent_usd + reserved_usd + $3 <= cap_usd`,
    [clientId, month, usd],
  );
  return rowCount === 1;
}

/** Turns a reservation into spend: releases `reserved`, adds `spent` (an attempt's estimated cost). */
export async function settle(tx: Tx, clientId: string, reservedAt: Date, reserved: number, spent: number): Promise<void> {
  await tx.query(
    `update core.client_budgets
        set reserved_usd = greatest(0, reserved_usd - $3), spent_usd = spent_usd + $4, updated_at = now()
      where client_id = $1 and month = $2`,
    [clientId, monthOf(reservedAt), reserved, spent],
  );
}

/** This month's budget, for the UI and the source status. */
export async function budgetNow(tx: Tx, clientId: string, at = new Date()) {
  const { rows } = await tx.query<{ cap_usd: string | null; reserved_usd: string | null; spent_usd: string | null }>(
    `select coalesce(b.cap_usd, c.monthly_cap_usd) as cap_usd, b.reserved_usd, b.spent_usd
       from core.clients c
       left join core.client_budgets b on b.client_id = c.client_id and b.month = $2
      where c.client_id = $1`,
    [clientId, monthOf(at)],
  );
  const row = rows[0];
  const cap = row?.cap_usd != null ? Number(row.cap_usd) : monthlyBudgetUsd();
  const spent = Number(row?.spent_usd ?? 0);
  const reserved = Number(row?.reserved_usd ?? 0);
  return { month: monthOf(at), capUsd: cap, spentUsd: spent, reservedUsd: reserved, exhausted: spent + reserved >= cap };
}
