// Answers → Citations (04 C11; uiux 05 §4.1): POST /internal/answers/citations,
// the server half of lib/data getCitations. Which of the site's pages answers
// cite, on which engines, over time; which other domains are cited; cited vs
// retrieved (a URL an engine consulted and didn't cite is a signal too).
//
// Everything comes from the rollups (answer_day for the runs, the
// denominators; citation_url_day for the URLs), so the numbers are the
// charts' and the Overview's. Rates are k of n runs: per engine with Wilson,
// pooled over prompts with the prompt-cluster bootstrap (stats.ts). Only
// `cited` entries count in rates and totals; `retrieved` is shown beside
// them, never added (C12).

import type { CitationsReport, CitedDomainRow, CitedPageRow, Delta, EngineRate, Point } from "../api/contract.ts";
import { siteInfo, sourceStatuses } from "../api/sources.ts";
import { proportionsDiffer, wilson } from "../api/stats.ts";
import { invalid, uuid, type Body } from "../http.ts";
import { ENGINE_ROWS } from "../reference.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import { isTrackingParam } from "../url-norm.ts";
import { rangeOf, uiEngines, type Range } from "./report.ts";
import { pooled } from "./stats.ts";

/** The engines on the chosen platforms (null: every engine). */
export function enginesFor(platforms: string[] | null): string[] | null {
  return platforms ? ENGINE_ROWS.filter((e) => platforms.includes(e.platform)).map((e) => e.id) : null;
}

export function platformsOf(body: Body): string[] | null {
  const platforms = body.platforms ?? null;
  if (platforms !== null && (!Array.isArray(platforms) || platforms.some((p) => typeof p !== "string"))) throw invalid("platforms must be a list of platform ids, or null.");
  return platforms as string[] | null;
}

export type DayCell = { prompt_id: string; engine_id: string; day: string; runs: number; mentioned: number; cited: number };

/** rollup.answer_day per prompt × engine × day: completed runs, runs naming the brand, runs citing the site. */
export async function answerCells(tx: Tx, clientId: string, siteId: string, range: Range, engines: string[] | null, promptId: string | null = null): Promise<DayCell[]> {
  const { rows } = await tx.query<DayCell>(
    `select prompt_id::text, engine_id, day::text as day, sum(runs)::int as runs, sum(mentioned)::int as mentioned, sum(cited)::int as cited
       from rollup.answer_day
      where client_id = $1 and site_id = $2 and day between $3 and $4 and runs > 0
        and ($5::text[] is null or engine_id = any($5)) and ($6::uuid is null or prompt_id = $6)
      group by 1, 2, 3 order by 3`,
    [clientId, siteId, range.from, range.to, engines, promptId],
  );
  return rows;
}

/** Sums of a field per key. */
export function sumBy<T>(rows: T[], key: (row: T) => string, value: (row: T) => number): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) out.set(key(row), (out.get(key(row)) ?? 0) + value(row));
  return out;
}

/** Per engine: k of n with Wilson, engines in the order the UI lists them. */
export function engineRates(cells: DayCell[], k: (c: DayCell) => number): EngineRate[] {
  const order = uiEngines().map((e) => e.id);
  const ids = [...new Set(cells.map((c) => c.engine_id))].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  return ids.map((engineId) => {
    const mine = cells.filter((c) => c.engine_id === engineId);
    const kk = mine.reduce((s, c) => s + k(c), 0);
    const n = mine.reduce((s, c) => s + c.runs, 0);
    return { engineId, k: kk, n, ...wilson(kk, n) };
  });
}

/** Per prompt: k of n, the clusters of a pooled rate. */
export const clustersOf = (cells: DayCell[], k: (c: DayCell) => number) => {
  const byPrompt = new Map<string, { k: number; n: number }>();
  for (const c of cells) {
    const p = byPrompt.get(c.prompt_id) ?? { k: 0, n: 0 };
    p.k += k(c);
    p.n += c.runs;
    byPrompt.set(c.prompt_id, p);
  }
  return [...byPrompt.values()];
};

/** Points per day, k of n with Wilson. */
export function dailyPoints(cells: DayCell[], k: (c: DayCell) => number): Point[] {
  const days = [...new Set(cells.map((c) => c.day))].sort();
  return days.map((t) => {
    const mine = cells.filter((c) => c.day === t);
    const kk = mine.reduce((s, c) => s + k(c), 0);
    const n = mine.reduce((s, c) => s + c.runs, 0);
    return { t, v: n ? kk / n : 0, k: kk, n, ...wilson(kk, n) };
  });
}

type UrlRow = {
  url: string;
  normalized_url: string | null;
  domain: string;
  owner: "own" | "competitor" | "third_party";
  competitor_name: string | null;
  page_id: string | null;
  prompt_id: string;
  engine_id: string;
  day: string;
  cited_runs: number;
  citations: number;
  retrieved_runs: number;
  last_run_id: string;
  last_at: Date;
  first_cited_at: Date | null;
  last_cited_at: Date | null;
};

export async function urlRows(tx: Tx, clientId: string, siteId: string, range: Range, engines: string[] | null, promptId: string | null = null): Promise<UrlRow[]> {
  const { rows } = await tx.query<UrlRow>(
    `select url, normalized_url, domain, owner, competitor_name, page_id::text, prompt_id::text, engine_id, day::text as day,
            cited_runs, citations, retrieved_runs, last_run_id::text, last_at, first_cited_at, last_cited_at
       from rollup.citation_url_day
      where client_id = $1 and site_id = $2 and day between $3 and $4
        and ($5::text[] is null or engine_id = any($5)) and ($6::uuid is null or prompt_id = $6)`,
    [clientId, siteId, range.from, range.to, engines, promptId],
  );
  return rows;
}

const latest = (rows: UrlRow[]) => rows.reduce((a, b) => (b.last_at > a.last_at ? b : a));
// The path as cited, without tracking parameters: engines tag their links (ChatGPT adds
// utm_source=chatgpt.com), so the page shown shouldn't depend on which engine cited it last.
const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    for (const name of [...u.searchParams.keys()]) if (isTrackingParam(name)) u.searchParams.delete(name);
    return `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
};

function byEngine(rows: UrlRow[]) {
  const ids = [...new Set(rows.map((r) => r.engine_id))];
  return ids.map((engineId) => {
    const mine = rows.filter((r) => r.engine_id === engineId);
    return { engineId, citedRuns: mine.reduce((s, r) => s + r.cited_runs, 0), retrievedRuns: mine.reduce((s, r) => s + r.retrieved_runs, 0) };
  });
}

/** The site's URLs: grouped by page (or by normalized URL when it makes no page), most cited first. */
function pageRows(rows: UrlRow[], texts: Map<string, string>): CitedPageRow[] {
  const groups = new Map<string, UrlRow[]>();
  for (const r of rows.filter((x) => x.owner === "own")) {
    const key = r.page_id ? `p:${r.page_id}` : `u:${r.normalized_url ?? r.url}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()]
    .map((g): CitedPageRow => {
      const cited = g.filter((r) => r.cited_runs > 0);
      const prompts = [...sumBy(cited, (r) => r.prompt_id, (r) => r.cited_runs)].sort((a, b) => b[1] - a[1]);
      const firsts = cited.map((r) => r.first_cited_at!).sort((a, b) => a.getTime() - b.getTime());
      const lasts = cited.map((r) => r.last_cited_at!).sort((a, b) => a.getTime() - b.getTime());
      const shown = latest(cited.length ? cited : g);
      return {
        url: shown.url,
        path: pathOf(shown.url),
        pageId: shown.page_id,
        citedRuns: g.reduce((s, r) => s + r.cited_runs, 0),
        citations: g.reduce((s, r) => s + r.citations, 0),
        retrievedRuns: g.reduce((s, r) => s + r.retrieved_runs, 0),
        byEngine: byEngine(g),
        prompts: prompts.map(([id, n]) => ({ id, text: texts.get(id) ?? "", citedRuns: n })),
        firstCitedAt: firsts[0]?.toISOString() ?? null,
        lastCitedAt: lasts.at(-1)?.toISOString() ?? null,
        latestRunId: shown.last_run_id,
      };
    })
    .sort((a, b) => b.citedRuns - a.citedRuns || b.retrievedRuns - a.retrievedRuns || a.path.localeCompare(b.path));
}

function domainRows(rows: UrlRow[]): CitedDomainRow[] {
  const groups = new Map<string, UrlRow[]>();
  for (const r of rows) groups.set(r.domain, [...(groups.get(r.domain) ?? []), r]);
  return [...groups.entries()]
    .map(([domain, g]): CitedDomainRow => {
      const shown = latest(g);
      return {
        domain,
        owner: shown.owner,
        ...(shown.competitor_name ? { competitor: shown.competitor_name } : {}),
        citedRuns: g.reduce((s, r) => s + r.cited_runs, 0),
        citations: g.reduce((s, r) => s + r.citations, 0),
        retrievedRuns: g.reduce((s, r) => s + r.retrieved_runs, 0),
        urls: new Set(g.filter((r) => r.cited_runs > 0).map((r) => r.normalized_url ?? r.url)).size,
        byEngine: byEngine(g),
        latestRunId: shown.last_run_id,
      };
    })
    .sort((a, b) => b.citedRuns - a.citedRuns || b.retrievedRuns - a.retrievedRuns || a.domain.localeCompare(b.domain))
    .slice(0, 200);
}

export async function promptTexts(tx: Tx, clientId: string, siteId: string): Promise<Map<string, string>> {
  const { rows } = await tx.query<{ prompt_id: string; text: string }>(
    `select p.prompt_id::text, v.text from core.prompts p
       join lateral (select text from core.prompt_versions pv where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                      order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
      where p.client_id = $1 and p.site_id = $2`,
    [clientId, siteId],
  );
  return new Map(rows.map((r) => [r.prompt_id, r.text]));
}

export async function citationsReport(tx: Tx, clientId: string, siteId: string, range: Range, compare: Range | null, platforms: string[] | null): Promise<CitationsReport> {
  const site = await siteInfo(tx, clientId, siteId);
  const engines = enginesFor(platforms);
  const cells = await answerCells(tx, clientId, siteId, range, engines);
  const rows = await urlRows(tx, clientId, siteId, range, engines);
  const texts = await promptTexts(tx, clientId, siteId);
  const cited = (c: { cited: number }) => c.cited;

  const all = pooled(clustersOf(cells, cited));
  const citationRate: CitationsReport["citationRate"] = { all, byEngine: engineRates(cells, cited) };
  if (compare) {
    const before = pooled(clustersOf(await answerCells(tx, clientId, siteId, compare, engines), cited));
    citationRate.compare = before;
    if (before.n && all.n) {
      const now = all.k / all.n;
      const was = before.k / before.n;
      const delta: Delta = { abs: now - was, pct: was ? (now - was) / was : null, significant: proportionsDiffer(all.k, all.n, before.k, before.n), method: "two_proportion" };
      citationRate.delta = delta;
    }
  }

  // Own share of cited entries, clustered by prompt.
  const share = new Map<string, { k: number; n: number }>();
  for (const r of rows) {
    const c = share.get(r.prompt_id) ?? { k: 0, n: 0 };
    c.n += r.citations;
    if (r.owner === "own") c.k += r.citations;
    share.set(r.prompt_id, c);
  }

  const total = (owner?: string) => rows.filter((r) => !owner || r.owner === owner).reduce((s, r) => s + r.citations, 0);
  const runsByDay = sumBy(cells, (c) => c.day, (c) => c.runs);
  const days = [...runsByDay.keys()].sort();
  const enginesSeen = [...new Set(cells.map((c) => c.engine_id))];
  return {
    source: (await sourceStatuses(tx, site)).prompt_runs,
    engines: uiEngines(),
    runs: cells.reduce((s, c) => s + c.runs, 0),
    prompts: new Set(cells.map((c) => c.prompt_id)).size,
    citationRate,
    ownShare: pooled([...share.values()]),
    totals: {
      citations: total(),
      own: total("own"),
      competitor: total("competitor"),
      thirdParty: total("third_party"),
      citedUrls: new Set(rows.filter((r) => r.cited_runs > 0).map((r) => r.normalized_url ?? r.url)).size,
      citedDomains: new Set(rows.filter((r) => r.cited_runs > 0).map((r) => r.domain)).size,
      retrievedUrls: new Set(rows.filter((r) => r.retrieved_runs > 0).map((r) => r.normalized_url ?? r.url)).size,
    },
    byDay: days.map((t) => {
      const mine = rows.filter((r) => r.day === t);
      const of = (owner: string) => mine.filter((r) => r.owner === owner).reduce((s, r) => s + r.citations, 0);
      return { t, own: of("own"), competitor: of("competitor"), thirdParty: of("third_party"), runs: runsByDay.get(t) ?? 0 };
    }),
    rateByEngine: enginesSeen.map((engineId) => ({ engineId, points: dailyPoints(cells.filter((c) => c.engine_id === engineId), cited) })),
    pages: pageRows(rows, texts),
    domains: domainRows(rows),
  };
}

/** POST /internal/answers/citations { userId, siteId, range, compare, platforms } → CitationsReport. */
export async function getCitations(body: Body): Promise<CitationsReport> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const range = rangeOf(body.range, "range");
  const compare = body.compare == null ? null : rangeOf(body.compare, "compare");
  const platforms = platformsOf(body);
  return withTenant(userId, { siteId, roles: READ }, (tx, { clientId }) => citationsReport(tx, clientId!, siteId, range, compare, platforms), { snapshot: true });
}
