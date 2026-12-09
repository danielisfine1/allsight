// AI answers (08): the prompt list's rows, one run with its full answer, and
// what changing prompts does. The answer text is written from the run's
// drawn outcome (who is named, which pages are cited), so the rule-based
// mention match over the text agrees with "mentioned" by construction.

import { addDays, type IsoDate } from "@/lib/dates";
import { proportionsDiffer, seeded, wilson } from "../stats";
import type {
  Citation,
  CostEstimate,
  Mention,
  PlatformId,
  Point,
  PromptEngineResult,
  PromptInput,
  PromptList,
  PromptRow,
  Run,
  RunDot,
} from "../types";
import { localDate, type Ctx } from "./common";
import { ENGINE_DETAILS, ENGINES, PLATFORM_ENGINES, engineOf, platformOfEngine } from "./engines";
import { sourceStatus } from "./generate";
import { genForNew, groupsOf, promptsOf } from "./prompts";
import { findRun, isDone, nextScheduled, runsBetween, runsForPrompt, type RunRecord } from "./runs";
import { pageByPath } from "./sitepages";
import { changed, newId, store, type PromptRecord } from "./store";

const REFERENCES: Record<string, { domain: string; title: string; path: string }[]> = {
  s_bakery: [
    { domain: "timeout.com", title: "The best bakeries in Madrid", path: "/madrid/restaurants/best-bakeries-in-madrid" },
    { domain: "reddit.com", title: "r/Madrid: where do you buy bread?", path: "/r/Madrid/comments/where_do_you_buy_bread" },
    { domain: "tripadvisor.com", title: "Bakeries in Madrid", path: "/Restaurants-g187514-c9-Madrid.html" },
  ],
  s_florist: [
    { domain: "timeout.com", title: "The best florists in London", path: "/london/shopping/best-florists-in-london" },
    { domain: "hitched.co.uk", title: "Wedding florists in London", path: "/wedding-florists/london/" },
  ],
  s_lawfirm: [
    { domain: "justia.com", title: "Personal injury lawyers", path: "/lawyers/personal-injury" },
    { domain: "nolo.com", title: "How much does a lawyer cost?", path: "/legal-encyclopedia/lawyer-fees" },
  ],
  s_northwind: [
    { domain: "seriouseats.com", title: "The best coffee subscriptions", path: "/best-coffee-subscriptions" },
    { domain: "reddit.com", title: "r/Coffee: favourite roasters?", path: "/r/Coffee/comments/favourite_roasters" },
  ],
};

const GENERIC_REFERENCES = [
  { domain: "reddit.com", title: "Recommendations thread", path: "/r/AskReddit/comments/recommendations" },
  { domain: "g2.com", title: "Top-rated options", path: "/categories" },
];

function topicOf(text: string): string {
  return text.replace(/[?!.]+$/, "").trim();
}

type Part = { text: string; entity?: string; cite?: number[] };

/** The answer for a run, with mentions and citations (contract §4 Response, Mention, Citation). */
export function answerOf(ctx: Ctx, run: RunRecord): { text: string; mentions: Mention[]; citations: Citation[]; searchQueries: string[]; raw: string } {
  const p = ctx.profile;
  const topic = topicOf(run.text);
  const searchQueries = [`${topic} ${ctx.today.slice(0, 4)}`, `${topic.split(" ").slice(0, 5).join(" ")} reviews`];
  if (run.status !== "succeeded") return { text: "", mentions: [], citations: [], searchQueries: [], raw: "" };

  const rnd = seeded(`${p.seed}|answer|${run.id}`);
  const brand = p.brand.names[0] ?? p.site.primaryHost;
  const named = [...run.competitors];
  if (run.position) named.splice(run.position.rank - 1, 0, brand);
  const blurbOf = (name: string) => (name === brand ? p.brand.blurb : (p.competitors.find((c) => c.name === name)?.blurb ?? "often recommended"));

  const citations: Citation[] = [];
  const cite = (c: Omit<Citation, "rank" | "kind">): number => {
    const existing = citations.find((x) => x.url === c.url);
    if (existing) return existing.rank;
    citations.push({ ...c, rank: citations.length + 1, kind: "cited" });
    return citations.length;
  };
  const ownCite = (path: string): number => {
    const page = pageByPath(p, path);
    const passage = page?.passage && rnd() < 0.7 ? page.passage : undefined;
    const fragment = passage ? `#:~:text=${encodeURIComponent(passage.split(" ").slice(0, 6).join(" "))}` : "";
    return cite({ url: `https://${p.site.primaryHost}${path}${fragment}`, domain: p.site.primaryHost, title: page?.title ?? path, owner: "own", pageId: page?.id, citedPassage: passage });
  };
  const refs = REFERENCES[p.site.id] ?? GENERIC_REFERENCES;
  const ref = (i: number) => {
    const r = refs[i % refs.length];
    return cite({ url: `https://www.${r.domain}${r.path}`, domain: r.domain, title: r.title, owner: "third_party" });
  };

  const own = [...run.citedPages];
  const parts: Part[] = [];
  const style = run.platform;
  const lead = style === "openai" ? "Here are the options that come up most often:\n\n" : style === "anthropic" ? "A few names come up again and again. " : "Top options, based on recent sources:\n\n";
  parts.push({ text: lead });
  if (!named.length) {
    parts.push({ text: `There isn't one clear favourite. Reviews mention several independent options, and local listings are a good place to compare them`, cite: [ref(0)] });
    parts.push({ text: ".\n" });
  }
  named.forEach((name, i) => {
    const cites: number[] = [];
    if (name === brand && own.length) cites.push(ownCite(own.shift()!));
    const competitor = p.competitors.find((c) => c.name === name);
    if (competitor && rnd() < 0.6) cites.push(cite({ url: `https://${competitor.domain}/`, domain: competitor.domain, title: competitor.name, owner: "competitor", competitor: competitor.name }));
    if (i === 0 && rnd() < 0.7) cites.push(ref(1));
    const blurb = blurbOf(name);
    if (style === "openai") parts.push({ text: `${i + 1}. ` }, { text: name, entity: name }, { text: ` – ${blurb}.`, cite: cites }, { text: "\n" });
    else if (style === "perplexity") parts.push({ text: "- " }, { text: name, entity: name }, { text: `: ${blurb}`, cite: cites }, { text: "\n" });
    else parts.push({ text: i === 0 ? "" : i === named.length - 1 ? "Finally, " : "Another good choice is " }, { text: name, entity: name }, { text: `, ${blurb}`, cite: cites }, { text: ". " });
  });
  // Cited without being named: the answer leans on the page without using the brand's name.
  for (const path of own) {
    const page = pageByPath(p, path);
    // Never the page title: it usually carries the brand's name, and this run didn't name it.
    const brandFree = page?.passage && !p.brand.names.some((n) => page.passage!.includes(n)) ? page.passage : "the practical details are listed on the business's own pages";
    parts.push({ text: `\nOne detailed guide notes that ${brandFree.charAt(0).toLowerCase()}${brandFree.slice(1).replace(/\.$/, "")}`, cite: [ownCite(path)] });
    parts.push({ text: "." });
  }
  const close =
    style === "openai"
      ? "\nIf you tell me what matters most to you (price, location or opening hours), I can narrow it down."
      : style === "anthropic"
        ? "It's worth checking recent reviews and opening hours before you go."
        : "\nAvailability and prices change often, so check each site before you decide.";
  parts.push({ text: close, cite: rnd() < 0.5 ? [ref(2)] : undefined });

  let text = "";
  for (const part of parts) {
    text += part.text;
    if (part.cite?.length) text += part.cite.map((n) => `[${n}]`).join("");
  }

  // Rule-based matching over the finished text, like the backend's extractor.
  const tracked = [...new Set([...p.brand.names.length ? p.brand.names : [brand], ...p.competitors.map((c) => c.name)])];
  const hits: { name: string; kind: Mention["kind"]; start: number; end: number }[] = [];
  for (const name of tracked) {
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) {
      hits.push({ name, kind: p.brand.names.includes(name) || name === brand ? "brand" : "competitor", start: i, end: i + name.length });
    }
  }
  // Overlapping aliases ("Bakery Co" inside "Bakery Co.") count once, as the longer match.
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  for (let i = hits.length - 1; i > 0; i--) if (hits[i].start < hits[i - 1].end) hits.splice(i, 1);
  const order: string[] = [];
  for (const h of hits) {
    const entity = h.kind === "brand" ? brand : h.name;
    if (!order.includes(entity)) order.push(entity);
  }
  const mentions: Mention[] = hits.map((h) => {
    const entity = h.kind === "brand" ? brand : h.name;
    return { entity, kind: h.kind, span: [h.start, h.end], position: order.indexOf(entity) + 1, method: "rule" };
  });

  // Consulted but not cited (C12): own pages the engine read, and a search result or two.
  for (const path of run.retrievedPages) {
    const page = pageByPath(p, path);
    citations.push({ rank: citations.length + 1, url: `https://${p.site.primaryHost}${path}`, domain: p.site.primaryHost, title: page?.title ?? path, owner: "own", pageId: page?.id, kind: "retrieved" });
  }
  const extra = refs[(refs.length + 1) % refs.length];
  if (!citations.some((c) => c.domain === extra.domain)) {
    citations.push({ rank: citations.length + 1, url: `https://www.${extra.domain}${extra.path}`, domain: extra.domain, title: extra.title, owner: "third_party", kind: "retrieved" });
  }

  return { text, mentions, citations, searchQueries, raw: rawOf(run, text, citations, searchQueries) };
}

function rawOf(run: RunRecord, text: string, citations: Citation[], queries: string[]): string {
  const model = ENGINE_DETAILS[run.engineId]?.modelReported ?? run.engineId;
  const cited = citations.filter((c) => c.kind === "cited");
  const usage = { input_tokens: 1180 + text.length, output_tokens: Math.round(text.length / 4) };
  const id = run.id.replace(/\W/g, "").slice(-12);
  let body: unknown;
  if (run.platform === "openai") {
    body = {
      id: `resp_${id}`,
      object: "response",
      model,
      status: "completed",
      output: [
        ...queries.map((q) => ({ type: "web_search_call", status: "completed", action: { type: "search", query: q } })),
        { type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: cited.map((c) => ({ type: "url_citation", url: c.url, title: c.title })) }] },
      ],
      usage,
    };
  } else if (run.platform === "anthropic") {
    body = {
      id: `msg_${id}`,
      type: "message",
      model,
      content: [
        ...queries.map((q) => ({ type: "server_tool_use", name: "web_search", input: { query: q } })),
        { type: "text", text, citations: cited.map((c) => ({ type: "web_search_result_location", url: c.url, title: c.title })) },
      ],
      stop_reason: "end_turn",
      usage,
    };
  } else {
    body = {
      id,
      model,
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      citations: cited.map((c) => c.url),
      search_results: citations.map((c) => ({ title: c.title, url: c.url })),
      usage: { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens },
    };
  }
  return JSON.stringify(body, null, 2);
}

// ---- the prompt list ----

const dot = (r: RunRecord): RunDot => ({ runId: r.id, at: r.at, status: r.status, mentioned: r.mentioned, cited: r.cited });

/** The last ten runs that have started, oldest first. */
function recentRuns(ctx: Ctx, prompt: PromptRecord, platform: PlatformId, upTo: IsoDate): RunRecord[] {
  const out: RunRecord[] = [];
  for (let back = 0; back < 45 && out.length < 10; back++) {
    const d = addDays(upTo, -back);
    if (d < localDate(ctx, prompt.createdAt)) break;
    const runs = runsForPrompt(ctx, prompt, platform, d).filter((r) => r.status !== "queued");
    out.unshift(...runs);
  }
  return out.slice(-10);
}

function engineResult(ctx: Ctx, prompt: PromptRecord, engineId: string, range: { from: IsoDate; to: IsoDate }, compare: { from: IsoDate; to: IsoDate } | null): PromptEngineResult | null {
  const platform = platformOfEngine(engineId);
  if (!platform || !(platform in ctx.profile.answers)) return null;
  const runs = runsBetween(ctx, range.from, range.to, { platforms: [platform], prompts: [prompt] }).filter((r) => r.status === "succeeded");
  const k = runs.filter((r) => r.mentioned).length;
  const c = runs.filter((r) => r.cited).length;
  const n = runs.length;
  const points: Point[] = [];
  const byDay = new Map<IsoDate, RunRecord[]>();
  for (const r of runs) byDay.set(r.date, [...(byDay.get(r.date) ?? []), r]);
  for (const [t, list] of [...byDay].sort((a, b) => a[0].localeCompare(b[0]))) {
    const kk = list.filter((r) => r.mentioned).length;
    points.push({ t, v: kk / list.length, k: kk, n: list.length });
  }
  let delta: PromptEngineResult["delta"];
  if (compare) {
    const before = runsBetween(ctx, compare.from, compare.to, { platforms: [platform], prompts: [prompt] }).filter((r) => r.status === "succeeded");
    const k0 = before.filter((r) => r.mentioned).length;
    if (before.length && n) delta = { abs: k / n - k0 / before.length, pct: k0 ? (k / n - k0 / before.length) / (k0 / before.length) : null, significant: proportionsDiffer(k, n, k0, before.length), method: "two_proportion" };
  }
  const recent = recentRuns(ctx, prompt, platform, ctx.today);
  return {
    engineId,
    mention: { k, n, ...wilson(k, n) },
    citation: { k: c, n, ...wilson(c, n) },
    delta,
    recent: recent.map(dot),
    points,
    lastRunAt: recent.filter(isDone).at(-1)?.completedAt ?? null,
  };
}

function stripGen(prompt: PromptRecord) {
  const { gen, inactive, runOnCreate, ...rest } = prompt;
  void gen;
  void inactive;
  void runOnCreate;
  return rest;
}

export function promptList(ctx: Ctx, range: { from: IsoDate; to: IsoDate }, compare: { from: IsoDate; to: IsoDate } | null, platforms: PlatformId[] | null): PromptList {
  const prompts = promptsOf(ctx);
  const rows: PromptRow[] = prompts.map((prompt) => {
    const engines = prompt.engineIds.filter((id) => !platforms || platforms.includes(platformOfEngine(id)!));
    const results = engines.map((id) => engineResult(ctx, prompt, id, range, compare)).filter((r): r is PromptEngineResult => !!r);
    const today = (Object.keys(PLATFORM_ENGINES) as PlatformId[]).flatMap((pl) => runsForPrompt(ctx, prompt, pl, ctx.today)).filter((r) => r.kind !== "scheduled");
    const waiting = today.filter((r) => !isDone(r));
    const pending = waiting.length ? { done: today.length - waiting.length, total: today.length } : ctx.profile.pendingRuns ? { done: Math.floor((ctx.profile.pendingRuns.done * (prompts.indexOf(prompt) + 1)) / prompts.length) - Math.floor((ctx.profile.pendingRuns.done * prompts.indexOf(prompt)) / prompts.length), total: 3 } : null;
    return {
      ...stripGen(prompt),
      results,
      lastRunAt: results.map((r) => r.lastRunAt).filter((x): x is string => !!x).sort().at(-1) ?? null,
      nextRunAt: nextScheduled(ctx, prompt),
      pending,
    };
  });
  const active = prompts.filter((p) => p.status === "active");
  return {
    prompts: rows,
    groups: groupsOf(ctx),
    engines: ENGINES,
    budget: { spentUsd: spentThisMonth(ctx), capUsd: ctx.profile.budgetUsd },
    nextRunAt: rows.map((r) => r.nextRunAt).filter((x): x is string => !!x).sort()[0] ?? null,
    limit: { active: active.length, max: 100 },
    source: sourceStatus(ctx, "prompt_runs"),
  };
}

function spentThisMonth(ctx: Ctx): number {
  const first = `${ctx.today.slice(0, 7)}-01`;
  const runs = runsBetween(ctx, first, ctx.today).filter(isDone);
  return Math.round(runs.reduce((s, r) => s + r.costUsd, 0) * 100) / 100;
}

// ---- one run ----

export function runDetail(ctx: Ctx, id: string): Run | null {
  const found = findRun(ctx, id);
  if (!found) return null;
  const { run, prompt } = found;
  const engine = engineOf(run.engineId)!;
  const answer = answerOf(ctx, run);
  // The strip around this run: up to ten runs of the same prompt and engine.
  const window: RunRecord[] = [];
  for (let d = addDays(run.date, -12); d <= ctx.today && d <= addDays(run.date, 12); d = addDays(d, 1)) {
    window.push(...runsForPrompt(ctx, prompt, run.platform, d).filter((r) => r.status !== "queued"));
  }
  const i = window.findIndex((r) => r.id === run.id);
  const start = Math.max(0, Math.min(i - 5, window.length - 10));
  const siblings = window.slice(start, start + 10).map(dot);
  const otherEngines = prompt.engineIds
    .filter((e) => e !== run.engineId)
    .map((e) => {
      const platform = platformOfEngine(e);
      const other = platform ? runsForPrompt(ctx, prompt, platform, run.date).find((r) => r.status !== "queued") : undefined;
      return other ? { engineId: e, runId: other.id } : null;
    })
    .filter((x): x is { engineId: string; runId: string } => !!x);
  return {
    id: run.id,
    promptId: prompt.id,
    promptVersion: run.version,
    promptText: run.text,
    engine,
    modelReported: isDone(run) ? (ENGINE_DETAILS[run.engineId]?.modelReported ?? null) : null,
    market: prompt.market,
    scheduledFor: run.at,
    completedAt: run.completedAt,
    status: run.status,
    error: run.status === "failed" ? "The provider answered HTTP 529 (overloaded). The run isn't counted; the next slot runs as usual." : undefined,
    costUsd: isDone(run) ? run.costUsd : null,
    runSurface: "api",
    searched: run.status === "succeeded",
    searchQueries: answer.searchQueries,
    text: answer.text,
    mentions: answer.mentions,
    citations: answer.citations,
    mentioned: run.mentioned,
    cited: run.cited,
    position: run.position,
    siblings,
    otherEngines,
    raw: answer.raw,
  };
}

// ---- changing prompts ----

export function createPrompt(ctx: Ctx, input: PromptInput, by: string, runNow: boolean): PromptRecord {
  const now = ctx.now.toISOString();
  const record: PromptRecord = {
    id: newId("p"),
    text: input.text,
    version: 1,
    groupId: input.groupId,
    tags: input.tags,
    origin: "user",
    status: "active",
    engineIds: input.engineIds,
    market: input.market,
    schedule: input.schedule,
    createdAt: now,
    versions: [{ version: 1, text: input.text, at: now, by }],
    gen: genForNew(input.text),
    inactive: [],
    runOnCreate: runNow,
  };
  promptsOf(ctx).push(record);
  changed();
  return record;
}

export function updatePrompt(ctx: Ctx, id: string, input: PromptInput, by: string): PromptRecord | null {
  const prompt = promptsOf(ctx).find((p) => p.id === id);
  if (!prompt) return null;
  if (input.text !== prompt.text) {
    prompt.version += 1;
    prompt.versions.push({ version: prompt.version, text: input.text, at: ctx.now.toISOString(), by });
    prompt.text = input.text;
  }
  Object.assign(prompt, { groupId: input.groupId, tags: input.tags, engineIds: input.engineIds, market: input.market, schedule: input.schedule });
  changed();
  return prompt;
}

export function setPromptStatus(ctx: Ctx, ids: string[], status: "active" | "paused" | "archived"): number {
  const now = ctx.now.toISOString();
  let count = 0;
  for (const prompt of promptsOf(ctx).filter((p) => ids.includes(p.id) && p.status !== status)) {
    const open = prompt.inactive.find((i) => !i.to);
    if (status === "active") {
      if (open) open.to = now;
      prompt.statusSince = undefined;
    } else {
      if (!open) prompt.inactive.push({ from: now });
      prompt.statusSince = prompt.status === "active" ? now : prompt.statusSince;
    }
    prompt.status = status;
    count++;
  }
  changed();
  return count;
}

function costOf(engineIds: string[], runsEach: number): number {
  return engineIds.reduce((s, e) => s + (ENGINE_DETAILS[e]?.costUsd ?? 0) * runsEach, 0);
}

/** Running some prompts now: one run per prompt on each of its engines. */
export function estimateRunNow(ctx: Ctx, ids: string[]): CostEstimate {
  const prompts = promptsOf(ctx).filter((p) => ids.includes(p.id) && p.status !== "archived");
  const runs = prompts.reduce((s, p) => s + p.engineIds.filter((e) => ENGINE_DETAILS[e]).length, 0);
  const usd = prompts.reduce((s, p) => s + costOf(p.engineIds, 1), 0);
  return { runs, usd: Math.round(usd * 100) / 100, budgetLeftUsd: Math.max(0, Math.round((ctx.profile.budgetUsd - spentThisMonth(ctx)) * 100) / 100) };
}

/** A prompt's schedule: cost per slot and per month, and the precision 28 days of runs give (08 §3.1). */
export function estimateSchedule(ctx: Ctx, input: Pick<PromptInput, "engineIds" | "schedule">): CostEstimate {
  const engines = input.engineIds.filter((e) => ENGINE_DETAILS[e]);
  const slots = input.schedule.cadence === "daily" ? 30 : 4.3;
  const perSlot = costOf(engines, input.schedule.samplesPerSlot);
  const runsIn28 = (input.schedule.cadence === "daily" ? 28 : 4) * input.schedule.samplesPerSlot;
  return {
    runs: engines.length * input.schedule.samplesPerSlot,
    usd: Math.round(perSlot * 1000) / 1000,
    budgetLeftUsd: Math.max(0, Math.round((ctx.profile.budgetUsd - spentThisMonth(ctx)) * 100) / 100),
    monthly: { runs: Math.round(slots * engines.length * input.schedule.samplesPerSlot), usd: Math.round(perSlot * slots * 100) / 100 },
    precisionPts: Math.round(196 * Math.sqrt(0.25 / runsIn28)),
  };
}

export function runNow(ctx: Ctx, ids: string[]): number {
  const list = store.manualRuns.get(ctx.profile.site.id) ?? [];
  let i = 0;
  for (const prompt of promptsOf(ctx).filter((p) => ids.includes(p.id) && p.status !== "archived")) {
    for (const engineId of prompt.engineIds.filter((e) => ENGINE_DETAILS[e])) {
      store.seq++;
      list.push({ promptId: prompt.id, engineId, at: Date.now() + 1_500 + i * 1_200, seq: store.seq });
      i++;
    }
  }
  store.manualRuns.set(ctx.profile.site.id, list);
  changed();
  return i;
}
