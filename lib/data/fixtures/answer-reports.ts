// W5-C on a demo site (DEMO_DATA=1): Answers → Citations, Competitors and
// the prompt detail, from the same drawn runs as the prompt list and the
// inspector (runs.ts, answers.ts), so every number agrees with them. The
// real ones come from the server's rollups (server/src/answers/).

import type { IsoDate } from "@/lib/dates";
import { pooledRate, wilson } from "../stats";
import type {
  CitationsReport,
  CitedDomainRow,
  CitedPageRow,
  CompetitorRow,
  CompetitorsReport,
  EngineRate,
  PlatformId,
  Point,
  PromptDetail,
  PromptRunRow,
} from "../types";
import type { Ctx } from "./common";
import { ENGINES, PLATFORM_ENGINES } from "./engines";
import { sourceStatus } from "./generate";
import { answerOf, promptList } from "./answers";
import { promptsOf } from "./prompts";
import { runsBetween, type RunRecord } from "./runs";

type Range = { from: IsoDate; to: IsoDate };

const platformsOf = (platforms: PlatformId[] | null) => (Object.keys(PLATFORM_ENGINES) as PlatformId[]).filter((p) => !platforms || platforms.includes(p));
const done = (runs: RunRecord[]) => runs.filter((r) => r.status === "succeeded");

function engineRates(runs: RunRecord[], hit: (r: RunRecord) => boolean): EngineRate[] {
  return [...new Set(runs.map((r) => r.engineId))].map((engineId) => {
    const mine = runs.filter((r) => r.engineId === engineId);
    const k = mine.filter(hit).length;
    return { engineId, k, n: mine.length, ...wilson(k, mine.length) };
  });
}

function clusters(runs: RunRecord[], hit: (r: RunRecord) => boolean) {
  const by = new Map<string, { k: number; n: number }>();
  for (const r of runs) {
    const c = by.get(r.promptId) ?? { k: 0, n: 0 };
    c.n++;
    if (hit(r)) c.k++;
    by.set(r.promptId, c);
  }
  return [...by.values()];
}

function points(runs: RunRecord[], hit: (r: RunRecord) => boolean): Point[] {
  const days = [...new Set(runs.map((r) => r.date))].sort();
  return days.map((t) => {
    const mine = runs.filter((r) => r.date === t);
    const k = mine.filter(hit).length;
    return { t, v: k / mine.length, k, n: mine.length, ...wilson(k, mine.length) };
  });
}

export function citationsReport(ctx: Ctx, range: Range, platforms: PlatformId[] | null): CitationsReport {
  const runs = done(runsBetween(ctx, range.from, range.to, { platforms: platformsOf(platforms) }));
  const texts = new Map(promptsOf(ctx).map((p) => [p.id, p.text]));
  const pages = new Map<string, CitedPageRow>();
  const domains = new Map<string, CitedDomainRow>();
  const byDay = new Map<IsoDate, { own: number; competitor: number; thirdParty: number; runs: number }>();
  const share = new Map<string, { k: number; n: number }>();
  let totals = { citations: 0, own: 0, competitor: 0, thirdParty: 0 };
  const citedUrls = new Set<string>();
  const retrievedUrls = new Set<string>();
  for (const run of runs) {
    const day = byDay.get(run.date) ?? { own: 0, competitor: 0, thirdParty: 0, runs: 0 };
    day.runs++;
    byDay.set(run.date, day);
    for (const c of answerOf(ctx, run).citations) {
      const cited = c.kind === "cited";
      (cited ? citedUrls : retrievedUrls).add(c.url);
      if (cited) {
        totals = { ...totals, citations: totals.citations + 1, [c.owner === "third_party" ? "thirdParty" : c.owner]: totals[c.owner === "third_party" ? "thirdParty" : c.owner] + 1 };
        day[c.owner === "third_party" ? "thirdParty" : c.owner]++;
        const s = share.get(run.promptId) ?? { k: 0, n: 0 };
        s.n++;
        if (c.owner === "own") s.k++;
        share.set(run.promptId, s);
      }
      const d = domains.get(c.domain) ?? { domain: c.domain, owner: c.owner, ...(c.competitor ? { competitor: c.competitor } : {}), citedRuns: 0, citations: 0, retrievedRuns: 0, urls: 0, byEngine: [], latestRunId: run.id };
      if (cited) {
        d.citedRuns++;
        d.citations++;
      } else d.retrievedRuns++;
      const de = d.byEngine.find((e) => e.engineId === run.engineId) ?? (d.byEngine.push({ engineId: run.engineId, citedRuns: 0, retrievedRuns: 0 }), d.byEngine.at(-1)!);
      if (cited) de.citedRuns++;
      else de.retrievedRuns++;
      d.latestRunId = run.id;
      domains.set(c.domain, d);
      if (c.owner !== "own") continue;
      const path = new URL(c.url).pathname;
      const p = pages.get(path) ?? { url: c.url, path, pageId: c.pageId ?? null, citedRuns: 0, citations: 0, retrievedRuns: 0, byEngine: [], prompts: [], firstCitedAt: null, lastCitedAt: null, latestRunId: run.id };
      const pe = p.byEngine.find((e) => e.engineId === run.engineId) ?? (p.byEngine.push({ engineId: run.engineId, citedRuns: 0, retrievedRuns: 0 }), p.byEngine.at(-1)!);
      if (cited) {
        p.citedRuns++;
        p.citations++;
        pe.citedRuns++;
        const pr = p.prompts.find((x) => x.id === run.promptId) ?? (p.prompts.push({ id: run.promptId, text: texts.get(run.promptId) ?? "", citedRuns: 0 }), p.prompts.at(-1)!);
        pr.citedRuns++;
        p.firstCitedAt ??= run.completedAt;
        p.lastCitedAt = run.completedAt;
      } else {
        p.retrievedRuns++;
        pe.retrievedRuns++;
      }
      p.latestRunId = run.id;
      pages.set(path, p);
    }
  }
  for (const d of domains.values()) d.urls = [...citedUrls].filter((u) => u.includes(`//${d.domain}`) || u.includes(`.${d.domain}`)).length;
  const cited = (r: RunRecord) => r.cited;
  return {
    source: sourceStatus(ctx, "prompt_runs"),
    engines: ENGINES,
    runs: runs.length,
    prompts: new Set(runs.map((r) => r.promptId)).size,
    citationRate: { all: pooledRate(clusters(runs, cited)), byEngine: engineRates(runs, cited) },
    ownShare: pooledRate([...share.values()]),
    totals: { ...totals, citedUrls: citedUrls.size, citedDomains: [...domains.values()].filter((d) => d.citedRuns).length, retrievedUrls: retrievedUrls.size },
    byDay: [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([t, d]) => ({ t, ...d })),
    rateByEngine: [...new Set(runs.map((r) => r.engineId))].map((engineId) => ({ engineId, points: points(runs.filter((r) => r.engineId === engineId), cited) })),
    pages: [...pages.values()].sort((a, b) => b.citedRuns - a.citedRuns),
    domains: [...domains.values()].sort((a, b) => b.citedRuns - a.citedRuns || b.retrievedRuns - a.retrievedRuns),
  };
}

function entities(ctx: Ctx, runs: RunRecord[]): CompetitorRow[] {
  const brand = ctx.profile.brand.names[0] ?? ctx.profile.site.primaryHost;
  const names = [brand, ...new Set(runs.flatMap((r) => r.competitors))];
  const rows = names.map((name, i): CompetitorRow => {
    const hit = i === 0 ? (r: RunRecord) => r.mentioned : (r: RunRecord) => r.competitors.includes(name);
    const ranks = runs.filter(hit).map((r) => (i === 0 ? r.position?.rank : r.competitors.indexOf(name) + 1 + (r.position && r.position.rank <= r.competitors.indexOf(name) + 1 ? 1 : 0))).filter((x): x is number => !!x);
    return {
      key: i === 0 ? "brand" : name.toLowerCase(),
      name,
      kind: i === 0 ? "brand" : "competitor",
      mention: pooledRate(clusters(runs, hit)),
      byEngine: engineRates(runs, hit),
      citedRuns: i === 0 ? runs.filter((r) => r.cited).length : 0,
      points: points(runs, hit),
      avgPosition: ranks.length ? { mean: ranks.reduce((s, x) => s + x, 0) / ranks.length, n: ranks.length } : null,
    };
  });
  return [rows[0], ...rows.slice(1).sort((a, b) => b.mention.k - a.mention.k)];
}

export function competitorsReport(ctx: Ctx, range: Range, platforms: PlatformId[] | null): CompetitorsReport {
  const runs = done(runsBetween(ctx, range.from, range.to, { platforms: platformsOf(platforms) }));
  const presences = (rs: RunRecord[]) => ({ k: rs.filter((r) => r.mentioned).length, n: rs.reduce((s, r) => s + r.competitors.length + (r.mentioned ? 1 : 0), 0) });
  const byPrompt = new Map<string, RunRecord[]>();
  for (const r of runs) byPrompt.set(r.promptId, [...(byPrompt.get(r.promptId) ?? []), r]);
  const texts = new Map(promptsOf(ctx).map((p) => [p.id, p.text]));
  const headToHead: CompetitorsReport["headToHead"] = [];
  for (const [promptId, rs] of byPrompt) {
    for (const engineId of new Set(rs.map((r) => r.engineId))) {
      const mine = rs.filter((r) => r.engineId === engineId);
      if (mine.some((r) => r.mentioned)) continue;
      for (const name of new Set(mine.flatMap((r) => r.competitors))) {
        headToHead.push({ promptId, text: texts.get(promptId) ?? "", competitor: name, engineId, competitorRuns: mine.filter((r) => r.competitors.includes(name)).length, brandRuns: 0, runs: mine.length });
      }
    }
  }
  const days = [...new Set(runs.map((r) => r.date))].sort();
  return {
    source: sourceStatus(ctx, "prompt_runs"),
    engines: ENGINES,
    runs: runs.length,
    prompts: byPrompt.size,
    profileVersion: 1,
    entities: entities(ctx, runs),
    shareOfVoice: {
      all: pooledRate([...byPrompt.values()].map(presences)),
      byEngine: [...new Set(runs.map((r) => r.engineId))].map((engineId) => {
        const p = presences(runs.filter((r) => r.engineId === engineId));
        return { engineId, ...p, ...wilson(p.k, p.n) };
      }),
      byDay: days.map((t) => {
        const p = presences(runs.filter((r) => r.date === t));
        return { t, v: p.n ? p.k / p.n : 0, ...p, ...wilson(p.k, p.n) };
      }),
    },
    headToHead: headToHead.sort((a, b) => b.competitorRuns / b.runs - a.competitorRuns / a.runs).slice(0, 50),
  };
}

export function promptDetail(ctx: Ctx, promptId: string, range: Range, compare: Range | null, platforms: PlatformId[] | null): PromptDetail | null {
  const list = promptList(ctx, range, compare, platforms);
  const prompt = list.prompts.find((p) => p.id === promptId);
  const record = promptsOf(ctx).find((p) => p.id === promptId);
  if (!prompt || !record) return null;
  const all = runsBetween(ctx, range.from, range.to, { platforms: platformsOf(platforms), prompts: [record] }).filter((r) => r.status !== "queued");
  const runs = done(all);
  const engineIds = [...new Set(all.map((r) => r.engineId))];
  const table: PromptRunRow[] = [...all]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 500)
    .map((r) => ({
      runId: r.id,
      at: r.completedAt ?? r.at,
      engineId: r.engineId,
      modelReported: r.status === "succeeded" ? "fixture" : null,
      market: prompt.market.country,
      status: r.status,
      ...(r.status === "failed" ? { error: "The provider answered 503; retried 4 times." } : {}),
      searched: r.status === "succeeded",
      mentioned: r.mentioned,
      cited: r.cited,
      position: r.position,
      competitors: r.competitors,
      costUsd: r.costUsd,
    }));
  const rows = entities(ctx, runs);
  const citations = new Map<string, PromptDetail["citations"][number]>();
  for (const run of runs) {
    for (const c of answerOf(ctx, run).citations) {
      const row = citations.get(c.url) ?? { url: c.url, domain: c.domain, owner: c.owner, ...(c.competitor ? { competitor: c.competitor } : {}), ...(c.pageId ? { pageId: c.pageId } : {}), citedRuns: 0, retrievedRuns: 0, engines: [], lastAt: run.completedAt ?? run.at };
      if (c.kind === "cited") row.citedRuns++;
      else row.retrievedRuns++;
      if (!row.engines.includes(run.engineId)) row.engines.push(run.engineId);
      row.lastAt = run.completedAt ?? run.at;
      citations.set(c.url, row);
    }
  }
  const versions = prompt.versions.map((v) => ({ at: v.at, by: v.by, what: v.version === 1 ? "First wording" : `Reworded: version ${v.version}`, version: v.version, text: v.text }));
  return {
    prompt,
    engines: ENGINES,
    source: list.source,
    series: engineIds.map((engineId) => {
      const mine = runs.filter((r) => r.engineId === engineId);
      return { engineId, mention: points(mine, (r) => r.mentioned), citation: points(mine, (r) => r.cited) };
    }),
    strips: engineIds.map((engineId) => {
      const mine = all.filter((r) => r.engineId === engineId);
      const days = [...new Set(mine.map((r) => r.date))].sort();
      return { engineId, days: days.map((day) => ({ day, dots: mine.filter((r) => r.date === day).map((r) => ({ runId: r.id, at: r.at, status: r.status, mentioned: r.mentioned, cited: r.cited })) })) };
    }),
    runs: table,
    runsTruncated: all.length > 500,
    competitors: rows.map((e) => {
      const on = e.byEngine.filter((r) => r.k > 0).map((r) => r.engineId);
      return { name: e.name, kind: e.kind, mention: { k: e.mention.k, n: e.mention.n, lo: e.mention.lo, hi: e.mention.hi }, byEngine: e.byEngine, onlyOn: on.length && on.length < engineIds.length ? on : [] };
    }),
    citations: [...citations.values()].sort((a, b) => b.citedRuns - a.citedRuns).slice(0, 200),
    history: [...versions, { at: prompt.createdAt, by: versions[0]?.by ?? "Someone", what: "Created" }].sort((a, b) => b.at.localeCompare(a.at)),
  };
}
