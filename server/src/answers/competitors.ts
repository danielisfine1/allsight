// Answers → Competitors (04 C12; uiux 05 §4.1): POST /internal/answers/competitors,
// the server half of lib/data getCompetitors. How often answers name the
// brand and each tracked competitor, per engine and over time; share of
// voice; head-to-head gaps (prompts where a competitor is named and the
// brand isn't).
//
// From the rollups: answer_day for the runs (every rate's n), mention_day
// for the entities named. Competitors are keyed by name, so a new version of
// the competitor set keeps a competitor's series; the newest profile's
// version is shown ("scored against competitor set v3").
//
// share_of_voice (02 §5) is presence-based: runs naming the brand ÷ every
// tracked-entity presence in those runs, each entity counted at most once
// per run. Pooled rates use the prompt-cluster bootstrap.

import type { CompetitorRow, CompetitorsReport, EngineRate, HeadToHead, Point } from "../api/contract.ts";
import { siteInfo, sourceStatuses } from "../api/sources.ts";
import { wilson } from "../api/stats.ts";
import { uuid, type Body } from "../http.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import { answerCells, enginesFor, platformsOf, promptTexts, type DayCell } from "./citations.ts";
import { rangeOf, uiEngines, type Range } from "./report.ts";
import { pooled } from "./stats.ts";

export type MentionCell = { prompt_id: string; engine_id: string; day: string; entity_kind: "brand" | "competitor"; entity_key: string; entity_name: string; runs: number; position_sum: number; cited_runs: number };

export async function mentionCells(tx: Tx, clientId: string, siteId: string, range: Range, engines: string[] | null, promptId: string | null = null): Promise<MentionCell[]> {
  const { rows } = await tx.query<MentionCell>(
    `select prompt_id::text, engine_id, day::text as day, entity_kind, entity_key, entity_name, runs, position_sum, cited_runs
       from rollup.mention_day
      where client_id = $1 and site_id = $2 and day between $3 and $4
        and ($5::text[] is null or engine_id = any($5)) and ($6::uuid is null or prompt_id = $6)
      order by day`,
    [clientId, siteId, range.from, range.to, engines, promptId],
  );
  return rows;
}

/** k of n per engine, where k comes from the entity's mention cells and n from the runs. */
function entityEngineRates(runs: DayCell[], named: MentionCell[]): EngineRate[] {
  const order = uiEngines().map((e) => e.id);
  const engines = [...new Set(runs.map((c) => c.engine_id))].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  return engines.map((engineId) => {
    const n = runs.filter((c) => c.engine_id === engineId).reduce((s, c) => s + c.runs, 0);
    const k = named.filter((m) => m.engine_id === engineId).reduce((s, m) => s + m.runs, 0);
    return { engineId, k, n, ...wilson(k, n) };
  });
}

function entityPoints(runs: DayCell[], named: MentionCell[]): Point[] {
  const days = [...new Set(runs.map((c) => c.day))].sort();
  return days.map((t) => {
    const n = runs.filter((c) => c.day === t).reduce((s, c) => s + c.runs, 0);
    const k = named.filter((m) => m.day === t).reduce((s, m) => s + m.runs, 0);
    return { t, v: n ? k / n : 0, k, n, ...wilson(k, n) };
  });
}

/** The brand first, then competitors by how often they're named. */
export function entityRows(runs: DayCell[], named: MentionCell[], brandName: string): CompetitorRow[] {
  const keys = new Map<string, { name: string; kind: "brand" | "competitor" }>([["brand", { name: brandName, kind: "brand" }]]);
  for (const m of named) if (m.entity_key !== "brand") keys.set(m.entity_key, { name: m.entity_name, kind: "competitor" });
  const rows = [...keys.entries()].map(([key, { name, kind }]): CompetitorRow => {
    const mine = named.filter((m) => m.entity_key === key);
    const byPrompt = new Map<string, { k: number; n: number }>();
    for (const c of runs) {
      const p = byPrompt.get(c.prompt_id) ?? { k: 0, n: 0 };
      p.n += c.runs;
      byPrompt.set(c.prompt_id, p);
    }
    for (const m of mine) {
      const p = byPrompt.get(m.prompt_id);
      if (p) p.k += m.runs;
    }
    const runsNamed = mine.reduce((s, m) => s + m.runs, 0);
    return {
      key,
      name: key === "brand" ? brandName : name,
      kind,
      mention: pooled([...byPrompt.values()]),
      byEngine: entityEngineRates(runs, mine),
      citedRuns: mine.reduce((s, m) => s + m.cited_runs, 0),
      points: entityPoints(runs, mine),
      avgPosition: runsNamed ? { mean: mine.reduce((s, m) => s + m.position_sum, 0) / runsNamed, n: runsNamed } : null,
    };
  });
  return [rows[0]!, ...rows.slice(1).sort((a, b) => b.mention.k - a.mention.k || a.name.localeCompare(b.name))];
}

export async function brandName(tx: Tx, clientId: string, siteId: string): Promise<{ name: string; version: number | null }> {
  const { rows } = await tx.query<{ name: string | null; version: number }>(
    `select snapshot -> 'brands' -> 0 ->> 'name' as name, version from core.analysis_profiles
      where client_id = $1 and site_id = $2 order by version desc limit 1`,
    [clientId, siteId],
  );
  return { name: rows[0]?.name ?? "You", version: rows[0]?.version ?? null };
}

export async function competitorsReport(tx: Tx, clientId: string, siteId: string, range: Range, platforms: string[] | null): Promise<CompetitorsReport> {
  const site = await siteInfo(tx, clientId, siteId);
  const engines = enginesFor(platforms);
  const runs = await answerCells(tx, clientId, siteId, range, engines);
  const named = await mentionCells(tx, clientId, siteId, range, engines);
  const brand = await brandName(tx, clientId, siteId);
  const texts = await promptTexts(tx, clientId, siteId);

  // Share of voice: per prompt, brand presences of all presences.
  const sov = (cells: MentionCell[]) => {
    const byPrompt = new Map<string, { k: number; n: number }>();
    for (const m of cells) {
      const p = byPrompt.get(m.prompt_id) ?? { k: 0, n: 0 };
      p.n += m.runs;
      if (m.entity_key === "brand") p.k += m.runs;
      byPrompt.set(m.prompt_id, p);
    }
    return [...byPrompt.values()];
  };
  const sovEngines = [...new Set(named.map((m) => m.engine_id))];
  const days = [...new Set(named.map((m) => m.day))].sort();

  // Head-to-head: per prompt × engine over the range, a competitor named and the brand never.
  const headToHead: HeadToHead[] = [];
  const cellRuns = new Map<string, number>();
  for (const c of runs) cellRuns.set(`${c.prompt_id}|${c.engine_id}`, (cellRuns.get(`${c.prompt_id}|${c.engine_id}`) ?? 0) + c.runs);
  const perCell = new Map<string, Map<string, { name: string; runs: number }>>();
  for (const m of named) {
    const cell = `${m.prompt_id}|${m.engine_id}`;
    const entities = perCell.get(cell) ?? new Map();
    const e = entities.get(m.entity_key) ?? { name: m.entity_name, runs: 0 };
    e.runs += m.runs;
    entities.set(m.entity_key, e);
    perCell.set(cell, entities);
  }
  for (const [cell, entities] of perCell) {
    if (entities.has("brand")) continue;
    const [promptId, engineId] = cell.split("|") as [string, string];
    for (const [key, e] of entities) {
      if (key === "brand") continue;
      headToHead.push({ promptId, text: texts.get(promptId) ?? "", competitor: e.name, engineId, competitorRuns: e.runs, brandRuns: 0, runs: cellRuns.get(cell) ?? e.runs });
    }
  }
  headToHead.sort((a, b) => b.competitorRuns / b.runs - a.competitorRuns / a.runs || b.competitorRuns - a.competitorRuns);

  return {
    source: (await sourceStatuses(tx, site)).prompt_runs,
    engines: uiEngines(),
    runs: runs.reduce((s, c) => s + c.runs, 0),
    prompts: new Set(runs.map((c) => c.prompt_id)).size,
    profileVersion: brand.version,
    entities: entityRows(runs, named, brand.name),
    shareOfVoice: {
      all: pooled(sov(named)),
      byEngine: sovEngines.map((engineId): EngineRate => {
        const mine = named.filter((m) => m.engine_id === engineId);
        const k = mine.filter((m) => m.entity_key === "brand").reduce((s, m) => s + m.runs, 0);
        const n = mine.reduce((s, m) => s + m.runs, 0);
        return { engineId, k, n, ...wilson(k, n) };
      }),
      byDay: days.map((t): Point => {
        const mine = named.filter((m) => m.day === t);
        const k = mine.filter((m) => m.entity_key === "brand").reduce((s, m) => s + m.runs, 0);
        const n = mine.reduce((s, m) => s + m.runs, 0);
        return { t, v: n ? k / n : 0, k, n, ...wilson(k, n) };
      }),
    },
    headToHead: headToHead.slice(0, 50),
  };
}

/** POST /internal/answers/competitors { userId, siteId, range, platforms } → CompetitorsReport. */
export async function getCompetitors(body: Body): Promise<CompetitorsReport> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const range = rangeOf(body.range, "range");
  const platforms = platformsOf(body);
  return withTenant(userId, { siteId, roles: READ }, (tx, { clientId }) => competitorsReport(tx, clientId!, siteId, range, platforms), { snapshot: true });
}
