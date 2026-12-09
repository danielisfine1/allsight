// The prompt detail page (08 §7, 04 C7): POST /internal/prompts/detail, the
// server half of lib/data getPromptDetail. One prompt over the range: its
// row as the list shows it, mention and citation rates per engine per day
// (rollup.answer_day, k of n with Wilson), run strips per engine per day,
// every run (rows: core.runs and their facts, like the inspector), who else
// answers name for it (rollup.mention_day), what they cite
// (rollup.citation_url_day), and its history: wording versions and every
// other change (core.prompt_events).

import type { PromptDetail, PromptHistoryItem, PromptRunRow, RunDot } from "../api/contract.ts";
import { siteInfo, sourceStatuses } from "../api/sources.ts";
import { RequestError, uuid, type Body } from "../http.ts";
import { dayBounds } from "../rollups/crawl.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import { answerCells, dailyPoints, enginesFor, platformsOf, urlRows } from "./citations.ts";
import { brandName, entityRows, mentionCells } from "./competitors.ts";
import { DOT_FACTS, dotOf, promptList, rangeOf, uiEngines, type DotRow, type Range } from "./report.ts";

const MAX_RUNS = 500;

type RunRow = DotRow & {
  engine_id: string;
  day: string;
  market_country: string;
  error_code: string | null;
  error_message: string | null;
  cost_usd: string | null;
  model_reported: string | null;
  searched: boolean | null;
  snapshot: { brands?: { id: string; name: string }[]; competitors?: { id: string; name: string }[] } | null;
  named: Array<{ kind: "brand" | "competitor"; id: string; rank: number }> | null;
};

async function runRows(tx: Tx, clientId: string, siteId: string, promptId: string, bounds: { start: Date; end: Date }, timezone: string, engines: string[] | null) {
  const { rows } = await tx.query<RunRow>(
    `select r.run_id::text, coalesce(r.completed_at, r.started_at, r.scheduled_for) as at, r.status, r.engine_id, r.market_country,
            ((coalesce(r.completed_at, r.started_at, r.scheduled_for) at time zone $6)::date)::text as day,
            r.error_code, r.error_message, r.cost_usd::text, f.model_reported, f.searched, a.snapshot,
            (select json_agg(json_build_object('kind', m.entity_kind, 'id', m.entity_id, 'rank', m.text_rank) order by m.text_rank)
               from facts.mentions m where m.client_id = r.client_id and m.run_id = r.run_id and m.scheduled_for = r.scheduled_for
                and m.status = 'mentioned') as named,
            ${DOT_FACTS}
       from core.runs r
       left join facts.responses f on f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for
       left join core.analysis_profiles a on a.client_id = f.client_id and a.analysis_profile_id = f.analysis_profile_id
      where r.client_id = $1 and r.site_id = $2 and r.prompt_id = $3 and r.status <> 'queued'
        and coalesce(r.completed_at, r.started_at, r.scheduled_for) >= $4 and coalesce(r.completed_at, r.started_at, r.scheduled_for) < $5
        and ($7::text[] is null or r.engine_id = any($7))
      order by at desc, r.run_id desc
      limit ${MAX_RUNS + 1}`,
    [clientId, siteId, promptId, bounds.start, bounds.end, timezone, engines],
  );
  return rows;
}

function toRunRow(r: RunRow): PromptRunRow {
  const dot = dotOf(r);
  const name = (kind: string, id: string) => (kind === "brand" ? r.snapshot?.brands : r.snapshot?.competitors)?.find((e) => e.id === id)?.name ?? id;
  const named = dot.status === "succeeded" ? (r.named ?? []) : [];
  const brandRank = named.filter((m) => m.kind === "brand").map((m) => m.rank).sort((a, b) => a - b)[0];
  return {
    runId: r.run_id,
    at: r.at.toISOString(),
    engineId: r.engine_id,
    modelReported: r.model_reported,
    market: r.market_country,
    status: dot.status,
    ...(r.status === "failed" ? { error: r.error_message ?? r.error_code ?? "the provider gave no reason." } : {}),
    searched: r.searched ?? false,
    mentioned: dot.mentioned,
    cited: dot.cited,
    position: brandRank !== undefined ? { rank: brandRank, of: named.length } : null,
    competitors: [...new Set(named.filter((m) => m.kind === "competitor").map((m) => name(m.kind, m.id)))],
    costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
  };
}

async function history(tx: Tx, clientId: string, promptId: string): Promise<PromptHistoryItem[]> {
  const { rows: versions } = await tx.query<{ text: string; created_at: Date; name: string | null }>(
    `select v.text, v.created_at, u.name from core.prompt_versions v left join auth."user" u on u.id = v.created_by
      where v.client_id = $1 and v.prompt_id = $2 order by v.created_at, v.prompt_version_id`,
    [clientId, promptId],
  );
  const { rows: events } = await tx.query<{ at: Date; what: string; name: string | null }>(
    `select e.at, e.what, u.name from core.prompt_events e left join auth."user" u on u.id = e.user_id
      where e.client_id = $1 and e.prompt_id = $2 order by e.at, e.prompt_event_id`,
    [clientId, promptId],
  );
  const items: PromptHistoryItem[] = [
    ...versions.map((v, i) => ({ at: v.created_at.toISOString(), by: v.name ?? "Someone", what: i === 0 ? "First wording" : `Reworded: version ${i + 1}`, version: i + 1, text: v.text })),
    ...events.map((e) => ({ at: e.at.toISOString(), by: e.name ?? "Someone", what: e.what })),
  ];
  return items.sort((a, b) => b.at.localeCompare(a.at) || (b.version ?? 0) - (a.version ?? 0));
}

export async function promptDetail(tx: Tx, clientId: string, siteId: string, promptId: string, range: Range, compare: Range | null, platforms: string[] | null): Promise<PromptDetail> {
  const list = await promptList(tx, clientId, siteId, range, compare, platforms);
  const prompt = list.prompts.find((p) => p.id === promptId);
  if (!prompt) throw new RequestError(404, "not_found", "No such prompt on this site.");
  const site = await siteInfo(tx, clientId, siteId);
  const engines = enginesFor(platforms);
  const cells = await answerCells(tx, clientId, siteId, range, engines, promptId);
  const named = await mentionCells(tx, clientId, siteId, range, engines, promptId);
  const urls = await urlRows(tx, clientId, siteId, range, engines, promptId);
  const start = await dayBounds(tx, range.from, site.timezone);
  const end = await dayBounds(tx, range.to, site.timezone);
  const runs = await runRows(tx, clientId, siteId, promptId, { start: start.start, end: end.end }, site.timezone, engines);

  const order = prompt.results.map((r) => r.engineId);
  const ran = [...new Set([...order, ...cells.map((c) => c.engine_id), ...runs.map((r) => r.engine_id)])];

  // Strips: per engine per day, oldest first.
  const strips = ran.map((engineId) => {
    const mine = runs.filter((r) => r.engine_id === engineId);
    const days = [...new Set(mine.map((r) => r.day))].sort();
    return {
      engineId,
      days: days.map((day) => ({ day, dots: mine.filter((r) => r.day === day).reverse().map((r): RunDot => dotOf(r)) })),
    };
  });

  const entities = entityRows(cells, named, (await brandName(tx, clientId, siteId)).name);
  const runOn = new Set(cells.map((c) => c.engine_id));
  const competitors = entities.map((e) => {
    const on = e.byEngine.filter((r) => r.k > 0).map((r) => r.engineId);
    return {
      name: e.name,
      kind: e.kind,
      mention: { k: e.mention.k, n: e.mention.n, lo: e.mention.lo, hi: e.mention.hi },
      byEngine: e.byEngine,
      // Named by some engines and not the others it ran on.
      onlyOn: on.length && on.length < runOn.size ? on : [],
    };
  });

  const byUrl = new Map<string, typeof urls>();
  for (const u of urls) byUrl.set(u.url, [...(byUrl.get(u.url) ?? []), u]);
  const citations = [...byUrl.entries()]
    .map(([url, g]) => {
      const last = g.reduce((a, b) => (b.last_at > a.last_at ? b : a));
      return {
        url,
        domain: last.domain,
        owner: last.owner,
        ...(last.competitor_name ? { competitor: last.competitor_name } : {}),
        ...(last.page_id ? { pageId: last.page_id } : {}),
        citedRuns: g.reduce((s, r) => s + r.cited_runs, 0),
        retrievedRuns: g.reduce((s, r) => s + r.retrieved_runs, 0),
        engines: [...new Set(g.map((r) => r.engine_id))],
        lastAt: last.last_at.toISOString(),
      };
    })
    .sort((a, b) => b.citedRuns - a.citedRuns || b.retrievedRuns - a.retrievedRuns || a.url.localeCompare(b.url))
    .slice(0, 200);

  return {
    prompt,
    engines: uiEngines(),
    source: (await sourceStatuses(tx, site)).prompt_runs,
    series: ran
      .filter((engineId) => cells.some((c) => c.engine_id === engineId))
      .map((engineId) => {
        const mine = cells.filter((c) => c.engine_id === engineId);
        return { engineId, mention: dailyPoints(mine, (c) => c.mentioned), citation: dailyPoints(mine, (c) => c.cited) };
      }),
    strips,
    runs: runs.slice(0, MAX_RUNS).map(toRunRow),
    runsTruncated: runs.length > MAX_RUNS,
    competitors,
    citations,
    history: await history(tx, clientId, promptId),
  };
}

/** POST /internal/prompts/detail { userId, siteId, promptId, range, compare, platforms } → PromptDetail (404: not this site's). */
export async function getPromptDetail(body: Body): Promise<PromptDetail> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const promptId = uuid(body, "promptId");
  const range = rangeOf(body.range, "range");
  const compare = body.compare == null ? null : rangeOf(body.compare, "compare");
  const platforms = platformsOf(body);
  return withTenant(userId, { siteId, roles: READ }, (tx, { clientId }) => promptDetail(tx, clientId!, siteId, promptId, range, compare, platforms), { snapshot: true });
}
