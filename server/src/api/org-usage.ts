// Usage & cost (uiux 04 B6; D8): per client and site, a UTC month's AI run
// spend against the client's monthly cap (core.client_budgets, BR9), runs by
// engine, and the collector's event volume per site (ops.ingest_counters).
// Costs are estimates (usage × list price, 02 §8) until reconciled with
// invoices; counts are measured.
//
//   POST /internal/usage      { userId, organizationId, month? } → UsageReport
//   POST /internal/usage/cap  { userId, clientId, capUsd | null } → { capUsd, monthlyCapUsd }
//
// Staff read it (a client's own users never see cost, 05 §2.3); owners and
// admins set a client's cap, which applies to this month and every month
// after (null goes back to CLIENT_MONTHLY_BUDGET_USD).

import { monthlyBudgetUsd } from "../config.ts";
import { invalid, uuid, type Body, type Route } from "../http.ts";
import { ENGINE_ROWS } from "../reference.ts";
import { MANAGE, withTenant } from "../tenant.ts";
import type { UsageReport } from "./contract.ts";
import { STAFF } from "./members.ts";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_CAP = 100_000;

const usd = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 1e6) / 1e6;

/** POST /internal/usage { userId, organizationId, month? ("2026-10", this UTC month by default) } → UsageReport. */
export async function getUsage(body: Body): Promise<UsageReport> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const month = body.month == null ? new Date().toISOString().slice(0, 7) : String(body.month);
  if (!MONTH.test(month)) throw invalid('month must be a month, such as "2026-10".');
  const start = `${month}-01`;

  return withTenant(userId, { organizationId, roles: STAFF }, async (tx, { access }) => {
    const visible = [...access.clients].filter(([, c]) => c.organizationId === organizationId).map(([id]) => id);
    const clients = await tx.query<{ client_id: string; name: string; is_default: boolean; monthly_cap_usd: string | null; cap_usd: string | null; spent_usd: string | null; reserved_usd: string | null }>(
      `select c.client_id, c.name, c.is_default, c.monthly_cap_usd, b.cap_usd, b.spent_usd, b.reserved_usd
         from core.clients c
         left join core.client_budgets b on b.client_id = c.client_id and b.month = $3::date
        where c.organization_id = $1 and c.client_id = any($2) and c.archived_at is null
        order by c.is_default desc, c.name`,
      [organizationId, visible, start],
    );
    const ids = clients.rows.map((c) => c.client_id);
    const sites = await tx.query<{ client_id: string; site_id: string; host: string }>(
      `select s.client_id, s.site_id, h.host from core.sites s
         join core.site_hosts h on h.client_id = s.client_id and h.site_id = s.site_id and h.is_primary and h.archived_at is null
        where s.client_id = any($1) and s.archived_at is null
        order by h.host`,
      [ids],
    );
    const window = [ids, start];
    const runs = await tx.query<{ site_id: string; runs: number; cost: string }>(
      `select site_id, count(*)::int as runs, coalesce(sum(cost_usd), 0) as cost from core.runs
        where client_id = any($1) and scheduled_for >= $2::date and scheduled_for < $2::date + interval '1 month'
        group by site_id`,
      window,
    );
    const engines = await tx.query<{ engine_id: string; runs: number; succeeded: number; failed: number; cost: string }>(
      `select engine_id, count(*)::int as runs,
              count(*) filter (where status in ('succeeded', 'incomplete'))::int as succeeded,
              count(*) filter (where status = 'failed')::int as failed,
              coalesce(sum(cost_usd), 0) as cost
         from core.runs
        where client_id = any($1) and scheduled_for >= $2::date and scheduled_for < $2::date + interval '1 month'
        group by engine_id
        order by cost desc, engine_id`,
      window,
    );
    const events = await tx.query<{ site_id: string; accepted: number; duplicates: number; tests: number; dropped: number }>(
      `select site_id, sum(accepted)::int as accepted, sum(duplicates)::int as duplicates, sum(tests)::int as tests,
              sum(off_site + not_ai + out_of_range)::int as dropped
         from ops.ingest_counters
        where client_id = any($1) and hour >= $2::date and hour < $2::date + interval '1 month'
        group by site_id`,
      window,
    );
    const months = await tx.query<{ month: string }>(
      `select to_char(m, 'YYYY-MM') as month from (
         select month as m from core.client_budgets where client_id = any($1)
         union select date_trunc('month', hour)::date from ops.ingest_counters where client_id = any($1)
         union select date_trunc('month', now() at time zone 'UTC')::date
       ) x order by m desc limit 24`,
      [ids],
    );

    const runsBySite = new Map(runs.rows.map((r) => [r.site_id, r]));
    const eventsBySite = new Map(events.rows.map((r) => [r.site_id, r]));
    const defaultCap = monthlyBudgetUsd();
    const role = access.organizations.get(organizationId)!;
    return {
      month,
      months: months.rows.map((r) => r.month),
      defaultCapUsd: defaultCap,
      clients: clients.rows.map((c) => ({
        id: c.client_id,
        name: c.name,
        implicit: c.is_default,
        capUsd: usd(c.cap_usd ?? c.monthly_cap_usd ?? defaultCap),
        monthlyCapUsd: c.monthly_cap_usd === null ? null : usd(c.monthly_cap_usd),
        spentUsd: usd(c.spent_usd),
        reservedUsd: usd(c.reserved_usd),
        sites: sites.rows
          .filter((s) => s.client_id === c.client_id)
          .map((s) => {
            const r = runsBySite.get(s.site_id);
            const e = eventsBySite.get(s.site_id);
            return {
              id: s.site_id,
              primaryHost: s.host,
              runs: r?.runs ?? 0,
              costUsd: usd(r?.cost),
              events: { accepted: e?.accepted ?? 0, duplicates: e?.duplicates ?? 0, tests: e?.tests ?? 0, dropped: e?.dropped ?? 0 },
            };
          }),
      })),
      engines: engines.rows.map((e) => ({
        engineId: e.engine_id,
        label: ENGINE_ROWS.find((row) => row.id === e.engine_id)?.label ?? e.engine_id,
        runs: e.runs,
        succeeded: e.succeeded,
        failed: e.failed,
        costUsd: usd(e.cost),
      })),
      canEditCaps: MANAGE.includes(role),
    };
  });
}

/** POST /internal/usage/cap { userId, clientId, capUsd } → this month's cap and the client's own (null: the default). */
export async function setClientCap(body: Body): Promise<{ capUsd: number; monthlyCapUsd: number | null }> {
  const userId = uuid(body, "userId");
  const clientId = uuid(body, "clientId");
  const cap = body.capUsd;
  if (cap !== null && (typeof cap !== "number" || !Number.isFinite(cap) || cap < 0 || cap > MAX_CAP)) {
    throw invalid(`capUsd must be a number of dollars from 0 to ${MAX_CAP}, or null for the default.`);
  }
  const monthlyCap = cap === null ? null : Math.round(cap * 100) / 100;
  return withTenant(userId, { clientId, roles: MANAGE }, async (tx) => {
    await tx.query("update core.clients set monthly_cap_usd = $2 where client_id = $1", [clientId, monthlyCap]);
    const capUsd = monthlyCap ?? monthlyBudgetUsd();
    // This month's row too: the cap applies straight away (spend over a lowered cap only stops new runs).
    await tx.query(
      `insert into core.client_budgets (client_id, month, cap_usd) values ($1, date_trunc('month', now() at time zone 'UTC')::date, $2)
       on conflict (client_id, month) do update set cap_usd = excluded.cap_usd, updated_at = now()`,
      [clientId, capUsd],
    );
    return { capUsd, monthlyCapUsd: monthlyCap };
  });
}

export const usageRoutes: Route[] = [
  ["/internal/usage", getUsage],
  ["/internal/usage/cap", setClientCap],
];
