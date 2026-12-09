// The prompt list (uiux 08 §2): POST /internal/prompts/report, the server
// half of lib/data getPrompts. Per prompt and engine: the range's mention and
// citation rates as k of n runs with their Wilson interval (rollup.answer_day,
// so they are the charts' numbers), the change against the compare period
// (two-proportion test), the mention rate per day, and the run strip, the
// last ten runs that started (core.runs with their facts). Failed runs are in
// the strip, never in a rate; a run counts once its answer is analysed, so
// until then its dot reads "running".
//
// An engine shows on a prompt once the prompt has run there: a prompt that
// never ran has no results (the list says so), never 0%. nextRunAt is the
// schedule's next run (schedule.ts); prompt groups don't exist in R1.

import type { Engine, PlatformId, Point, PromptEngineResult, PromptList, PromptRow, RunDot } from "../api/contract.ts";
import { isUiPlatform } from "../api/platforms.ts";
import { siteInfo, sourceStatuses } from "../api/sources.ts";
import { proportionsDiffer, wilson } from "../api/stats.ts";
import { isIsoDate } from "../api/dates.ts";
import { ENGINES } from "../engine/engines.ts";
import { invalid, uuid, type Body } from "../http.ts";
import { ENGINE_ROWS } from "../reference.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import { budgetNow } from "./budget.ts";
import { MAX_ACTIVE_PROMPTS, readPrompts } from "./prompts.ts";
import { nextRuns } from "./schedule.ts";

const toEngine = (e: (typeof ENGINE_ROWS)[number]): Engine => ({
  id: e.id,
  platform: e.platform as PlatformId,
  label: e.label,
  status: e.status as Engine["status"],
  ...(e.note ? { note: e.note } : {}),
  ...(ENGINES[e.id]?.spec.addOn ? { addOn: true } : {}),
});

/** The engines a site can show: the ones this server runs, and the ones nobody can, with why (D3). Same as the capabilities' list. */
export function uiEngines(): Engine[] {
  return ENGINE_ROWS.filter((e) => e.status !== "retired" && (e.status !== "active" || ENGINES[e.id]) && isUiPlatform(e.platform)).map(toEngine);
}

/** One engine as the UI names it, whatever its status now (a run keeps the engine it ran on). */
export function engineOf(id: string): Engine {
  const row = ENGINE_ROWS.find((e) => e.id === id);
  return row ? toEngine(row) : { id, platform: "openai", label: id, status: "active" };
}

export const platformOf = (engineId: string) => ENGINE_ROWS.find((e) => e.id === engineId)?.platform;

export type Range = { from: string; to: string };

export function rangeOf(value: unknown, field: string): Range {
  const r = value as { from?: unknown; to?: unknown } | null | undefined;
  if (!r || !isIsoDate(r.from) || !isIsoDate(r.to) || r.from > r.to) throw invalid(`${field} must be { from, to } dates, from first.`);
  return { from: r.from, to: r.to };
}

/** A run as its strip dot: answered and analysed is succeeded; answered but not yet read is still running. */
export type DotRow = { run_id: string; at: Date; status: string; analysed: boolean; mentioned: boolean; cited: boolean };

export function dotOf(r: DotRow): RunDot {
  const status = r.status === "failed" ? "failed" : r.status === "queued" ? "queued" : r.analysed ? "succeeded" : "running";
  return { runId: r.run_id, at: r.at.toISOString(), status, mentioned: status === "succeeded" && r.mentioned, cited: status === "succeeded" && r.cited };
}

/** Per run: analysed, the brand named, one of the site's URLs cited. */
export const DOT_FACTS = `
  f.run_id is not null as analysed,
  exists (select 1 from facts.mentions m where m.client_id = r.client_id and m.run_id = r.run_id and m.scheduled_for = r.scheduled_for
                                          and m.entity_kind = 'brand' and m.status = 'mentioned') as mentioned,
  exists (select 1 from facts.citations c where c.client_id = r.client_id and c.run_id = r.run_id and c.scheduled_for = r.scheduled_for
                                           and c.kind = 'cited' and c.owner = 'own') as cited`;

type Cell = { prompt_id: string; engine_id: string; runs: number; mentioned: number; cited: number };

async function cells(tx: Tx, clientId: string, siteId: string, range: Range): Promise<Cell[]> {
  const { rows } = await tx.query<Cell>(
    `select prompt_id::text, engine_id, sum(runs)::int as runs, sum(mentioned)::int as mentioned, sum(cited)::int as cited
       from rollup.answer_day where client_id = $1 and site_id = $2 and day between $3 and $4
      group by 1, 2`,
    [clientId, siteId, range.from, range.to],
  );
  return rows;
}

export async function promptList(tx: Tx, clientId: string, siteId: string, range: Range, compare: Range | null, platforms: string[] | null): Promise<PromptList> {
  const site = await siteInfo(tx, clientId, siteId);
  const prompts = await readPrompts(tx, clientId, siteId);
  const current = await cells(tx, clientId, siteId, range);
  const before = compare ? await cells(tx, clientId, siteId, compare) : [];
  const { rows: days } = await tx.query<{ prompt_id: string; engine_id: string; day: string; runs: number; mentioned: number }>(
    `select prompt_id::text, engine_id, day::text as day, sum(runs)::int as runs, sum(mentioned)::int as mentioned
       from rollup.answer_day where client_id = $1 and site_id = $2 and day between $3 and $4 and runs > 0
      group by 1, 2, 3 order by 3`,
    [clientId, siteId, range.from, range.to],
  );
  // The run strips: the last ten runs that started, per prompt and engine.
  const { rows: strips } = await tx.query<DotRow & { prompt_id: string; engine_id: string; completed_at: Date | null }>(
    `select r.prompt_id::text, r.engine_id, r.run_id::text, coalesce(r.completed_at, r.started_at, r.scheduled_for) as at, r.status, r.completed_at,
            ${DOT_FACTS}
       from (select r.*, row_number() over (partition by r.prompt_id, r.engine_id
                                            order by coalesce(r.completed_at, r.started_at, r.scheduled_for) desc, r.run_id desc) as nth
               from core.runs r where r.client_id = $1 and r.site_id = $2 and r.status <> 'queued') r
       left join facts.responses f on f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for
      where r.nth <= 10
      order by r.prompt_id, r.engine_id, at`,
    [clientId, siteId],
  );
  // Engines each prompt has ever been sent to (a queued run included).
  const { rows: tried } = await tx.query<{ prompt_id: string; engine_id: string }>(
    "select distinct prompt_id::text, engine_id from core.runs where client_id = $1 and site_id = $2",
    [clientId, siteId],
  );
  // "Running… n of m": the prompt's runs in batches from the last six hours that still have runs to finish (or to read).
  const { rows: pending } = await tx.query<{ prompt_id: string; done: number; total: number }>(
    `with runs as (
       select r.prompt_id, r.run_batch_id, r.status = 'failed' or f.run_id is not null as done
         from core.runs r
         left join facts.responses f on f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for
        where r.client_id = $1 and r.site_id = $2 and r.scheduled_for > now() - interval '6 hours')
     select prompt_id::text, count(*) filter (where done)::int as done, count(*)::int as total
       from runs where (prompt_id, run_batch_id) in (select prompt_id, run_batch_id from runs where not done)
      group by prompt_id`,
    [clientId, siteId],
  );

  const next = await nextRuns(tx, clientId, siteId, site.timezone);

  const rows: PromptRow[] = prompts.map((prompt) => {
    const ran = tried.filter((t) => t.prompt_id === prompt.id).map((t) => t.engine_id);
    const engines = [...prompt.engineIds.filter((e) => ran.includes(e)), ...ran.filter((e) => !prompt.engineIds.includes(e))].filter(
      (e) => !platforms || platforms.includes(platformOf(e) ?? ""),
    );
    const results = engines.map((engineId): PromptEngineResult => {
      const cell = current.find((c) => c.prompt_id === prompt.id && c.engine_id === engineId) ?? { runs: 0, mentioned: 0, cited: 0 };
      const then = before.find((c) => c.prompt_id === prompt.id && c.engine_id === engineId);
      const n = cell.runs;
      const recent = strips.filter((s) => s.prompt_id === prompt.id && s.engine_id === engineId);
      const points: Point[] = days
        .filter((d) => d.prompt_id === prompt.id && d.engine_id === engineId)
        .map((d) => ({ t: d.day, v: d.mentioned / d.runs, k: d.mentioned, n: d.runs, ...wilson(d.mentioned, d.runs) }));
      const result: PromptEngineResult = {
        engineId,
        mention: { k: cell.mentioned, n, ...wilson(cell.mentioned, n) },
        citation: { k: cell.cited, n, ...wilson(cell.cited, n) },
        recent: recent.map(dotOf),
        points,
        lastRunAt: recent.filter((r) => r.completed_at).at(-1)?.completed_at?.toISOString() ?? null,
      };
      if (then?.runs && n) {
        const now = cell.mentioned / n;
        const was = then.mentioned / then.runs;
        result.delta = { abs: now - was, pct: was ? (now - was) / was : null, significant: proportionsDiffer(cell.mentioned, n, then.mentioned, then.runs), method: "two_proportion" };
      }
      return result;
    });
    const p = pending.find((x) => x.prompt_id === prompt.id);
    return {
      ...prompt,
      results,
      lastRunAt: results.map((r) => r.lastRunAt).filter((x): x is string => !!x).sort().at(-1) ?? null,
      nextRunAt: next.get(prompt.id) ?? null,
      pending: p ? { done: p.done, total: p.total } : null,
    };
  });

  const budget = await budgetNow(tx, clientId);
  const statuses = await sourceStatuses(tx, site);
  return {
    prompts: rows,
    groups: [],
    engines: uiEngines(),
    budget: { spentUsd: Math.round(budget.spentUsd * 100) / 100, capUsd: budget.capUsd },
    nextRunAt: [...next.values()].sort()[0] ?? null,
    limit: { active: prompts.filter((p) => p.status === "active").length, max: MAX_ACTIVE_PROMPTS },
    source: statuses.prompt_runs,
  };
}

/** POST /internal/prompts/report { userId, siteId, range, compare, platforms } → PromptList. */
export async function promptReport(body: Body): Promise<PromptList> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const range = rangeOf(body.range, "range");
  const compare = body.compare == null ? null : rangeOf(body.compare, "compare");
  const platforms = body.platforms ?? null;
  if (platforms !== null && (!Array.isArray(platforms) || platforms.some((p) => typeof p !== "string"))) throw invalid("platforms must be a list of platform ids, or null.");
  return withTenant(
    userId,
    { siteId, roles: READ },
    (tx, { clientId }) => promptList(tx, clientId!, siteId, range, compare, platforms as string[] | null),
    { snapshot: true },
  );
}
