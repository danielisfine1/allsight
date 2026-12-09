// Prompt runs, one at a time (contract §4 Run): every prompt × engine × slot
// is drawn from a seeded PRNG, so the same run always has the same answer.
// Site-level rates (generate.ts), the prompt list, run strips, page citations
// and the response inspector all read these runs, so their numbers agree.

import { addDays, type IsoDate } from "@/lib/dates";
import { seeded } from "../stats";
import type { PlatformId } from "../types";
import { age, available, localDate, localInstant, steps, weekday, type Ctx } from "./common";
import { ENGINE_DETAILS, PLATFORM_ENGINES, platformOfEngine } from "./engines";
import { promptsOf } from "./prompts";
import { pageByPath } from "./sitepages";
import { store, type PromptRecord } from "./store";

export type RunStatus = "succeeded" | "failed" | "queued" | "running";

export type RunRecord = {
  id: string;
  promptId: string;
  engineId: string;
  platform: PlatformId;
  date: IsoDate;
  /** scheduled: the prompt's daily or weekly slot; first: right after the prompt was made; manual: "Run now". */
  kind: "scheduled" | "first" | "manual";
  at: string;
  completedAt: string | null;
  status: RunStatus;
  version: number;
  text: string;
  mentioned: boolean;
  cited: boolean;
  position: { rank: number; of: number } | null;
  /** Competitors named, in the order the answer names them. */
  competitors: string[];
  citedPages: string[];
  retrievedPages: string[];
  costUsd: number;
};

/** A scheduled run takes about this long; first and manual runs are quicker, so onboarding shows results in a minute. */
const RUN_MS = 40_000;
const QUICK_MS = 6_000;
const FAILURE_RATE = 0.03;

export function runId(promptId: string, platform: PlatformId, date: IsoDate, sample: string | number): string {
  return `r.${promptId}.${platform}.${date.replace(/-/g, "")}.${sample}`;
}

export function parseRunId(id: string): { promptId: string; platform: PlatformId; date: IsoDate; sample: string } | null {
  const m = /^r\.([\w-]+)\.([a-z_]+)\.(\d{4})(\d{2})(\d{2})\.([mf]?\d+)$/.exec(id);
  if (!m) return null;
  return { promptId: m[1], platform: m[2] as PlatformId, date: `${m[3]}-${m[4]}-${m[5]}`, sample: m[6] };
}

function hash01(text: string): number {
  return seeded(text)();
}

/** Whether a prompt was running (not paused or archived) at an instant. */
function liveAt(prompt: PromptRecord, at: number): boolean {
  if (Date.parse(prompt.createdAt) > at) return false;
  return !prompt.inactive.some((i) => Date.parse(i.from) <= at && (!i.to || at < Date.parse(i.to)));
}

/** The engines a prompt runs on for this site: chosen on the prompt, active, and answered for this platform. */
export function runsOnPlatform(ctx: Ctx, prompt: PromptRecord, platform: PlatformId, date: IsoDate): boolean {
  const engineId = PLATFORM_ENGINES[platform];
  const a = ctx.profile.answers[platform];
  if (!engineId || !a || !prompt.engineIds.includes(engineId)) return false;
  if (a.since !== undefined && age(ctx, date) > a.since) return false;
  const src = ctx.profile.sources.prompt_runs;
  if (!src || src.status === "not_connected") return false;
  const av = available(ctx, src.status === "awaiting_first_data" ? { ...src, status: "healthy" } : src, date);
  return av.ok;
}

type Slot = { sample: string; at: number; kind: RunRecord["kind"] };

function slotsFor(ctx: Ctx, prompt: PromptRecord, index: number, platform: PlatformId, date: IsoDate): Slot[] {
  if (!runsOnPlatform(ctx, prompt, platform, date)) return [];
  const engineIndex = Object.keys(PLATFORM_ENGINES).indexOf(platform);
  const created = Date.parse(prompt.createdAt);
  const createdDate = localDate(ctx, prompt.createdAt);
  const samples = prompt.schedule.samplesPerSlot;
  const slots: Slot[] = [];
  if (date >= createdDate && (prompt.schedule.cadence === "daily" || weekday(date) === weekday(createdDate))) {
    for (let s = 0; s < samples; s++) {
      const minutes = 360 + ((index * 3 + engineIndex) % 180) + s * 25;
      const at = localInstant(ctx, date, minutes).getTime();
      if (at >= created + (prompt.runOnCreate && date === createdDate ? 60_000 : 0) && liveAt(prompt, at)) slots.push({ sample: String(s), at, kind: "scheduled" });
    }
  }
  // Made with "Create and run now": the first runs start straight away.
  if (date === createdDate && prompt.runOnCreate) {
    for (let s = 0; s < samples; s++) {
      slots.push({ sample: `f${s}`, at: created + 3_000 + (engineIndex * samples + s) * 2_000 + (index % 5) * 400, kind: "first" });
    }
  }
  for (const m of store.manualRuns.get(ctx.profile.site.id) ?? []) {
    if (m.promptId !== prompt.id || platformOfEngine(m.engineId) !== platform) continue;
    if (localDate(ctx, new Date(m.at).toISOString()) !== date) continue;
    slots.push({ sample: `m${m.seq}`, at: m.at, kind: "manual" });
  }
  return slots;
}

function draw(ctx: Ctx, prompt: PromptRecord, platform: PlatformId, date: IsoDate, slot: Slot): RunRecord {
  const p = ctx.profile;
  const a = p.answers[platform]!;
  const id = runId(prompt.id, platform, date, slot.sample);
  const rnd = seeded(`${p.seed}|run|${id}`);
  const engineId = PLATFORM_ENGINES[platform]!;
  const version = [...prompt.versions].reverse().find((v) => Date.parse(v.at) <= slot.at) ?? prompt.versions[0];

  const failed = rnd() < FAILURE_RATE;
  const drift = (a.drift ?? 0) * age(ctx, date);
  const site = steps(ctx, a.steps, date);
  const own = steps(ctx, prompt.gen.steps?.[platform], date);
  const pm = Math.min(0.97, Math.max(0.02, (a.mention * site - drift) * prompt.gen.mention * own));
  const pc = Math.min(0.95, Math.max(0.01, (a.citation * site - drift / 2) * prompt.gen.citation * own));
  const mentioned = !failed && rnd() < pm;
  const cited = !failed && rnd() < pc;

  const competitors = p.competitors.filter((c) => rnd() < 0.15 + 0.6 * hash01(`${prompt.id}|${c.name}`)).map((c) => c.name);
  // Shuffle the named competitors deterministically, then place the brand.
  competitors.sort((x, y) => hash01(`${id}|${x}`) - hash01(`${id}|${y}`));
  const rank = mentioned ? Math.floor(rnd() * (competitors.length + 1)) + 1 : 0;

  const candidates = prompt.gen.pages
    .map((pg) => ({ ...pg, page: pageByPath(p, pg.path) }))
    .filter((pg) => pg.page && pg.page.firstSeenDaysAgo >= age(ctx, date) && !pg.page.status);
  const pick = (exclude: string[]) => {
    const pool = candidates.filter((c) => !exclude.includes(c.path));
    const weights = pool.map((c) => c.w * (c.boost && age(ctx, date) <= c.boost.at ? c.boost.factor : 1));
    let r = rnd() * weights.reduce((s, w) => s + w, 0);
    for (let i = 0; i < pool.length; i++) if ((r -= weights[i]) <= 0) return pool[i].path;
    return pool.at(-1)?.path ?? null;
  };
  const citedPages: string[] = [];
  if (cited) {
    const first = pick([]) ?? "/";
    citedPages.push(first);
    if (rnd() < 0.25) {
      const second = pick(citedPages);
      if (second) citedPages.push(second);
    }
  }
  const retrievedPages: string[] = [];
  if (!failed && rnd() < 0.45) {
    const extra = pick(citedPages);
    if (extra) retrievedPages.push(extra);
  }
  const cost = ENGINE_DETAILS[engineId].costUsd * (0.85 + rnd() * 0.3);

  const duration = slot.kind === "scheduled" ? RUN_MS : QUICK_MS;
  const now = ctx.now.getTime();
  const status: RunStatus = now < slot.at ? "queued" : now < slot.at + duration ? "running" : failed ? "failed" : "succeeded";
  const done = status === "succeeded" || status === "failed";
  return {
    id,
    promptId: prompt.id,
    engineId,
    platform,
    date,
    kind: slot.kind,
    at: new Date(slot.at).toISOString(),
    completedAt: done ? new Date(slot.at + duration).toISOString() : null,
    status,
    version: version.version,
    text: version.text,
    mentioned: done && mentioned,
    cited: done && cited,
    position: done && mentioned ? { rank, of: competitors.length + 1 } : null,
    competitors,
    citedPages: done ? citedPages : [],
    retrievedPages: done ? retrievedPages : [],
    costUsd: Math.round(cost * 10_000) / 10_000,
  };
}

/** The next scheduled slot of a running prompt, on any of its engines. */
export function nextScheduled(ctx: Ctx, prompt: PromptRecord): string | null {
  if (prompt.status !== "active") return null;
  const index = promptsOf(ctx).indexOf(prompt);
  const createdDate = localDate(ctx, prompt.createdAt);
  const now = ctx.now.getTime();
  for (let ahead = 0; ahead < 8; ahead++) {
    const date = addDays(ctx.today, ahead);
    if (prompt.schedule.cadence === "weekly" && weekday(date) !== weekday(createdDate)) continue;
    const times = Object.keys(PLATFORM_ENGINES)
      .map((platform, engineIndex) => ({ platform, at: localInstant(ctx, date, 360 + ((index * 3 + engineIndex) % 180)).getTime() }))
      .filter((x) => x.at > now && prompt.engineIds.includes(PLATFORM_ENGINES[x.platform as PlatformId]!));
    if (times.length) return new Date(Math.min(...times.map((x) => x.at))).toISOString();
  }
  return null;
}

const memo = new Map<string, RunRecord[]>();

/** A prompt's runs on one engine and day, every status, in time order. */
export function runsForPrompt(ctx: Ctx, prompt: PromptRecord, platform: PlatformId, date: IsoDate): RunRecord[] {
  // Past days don't change unless the store does; today depends on the clock.
  const key = date < ctx.today ? `${ctx.profile.site.id}|${prompt.id}|${platform}|${date}|${store.version}` : null;
  const hit = key ? memo.get(key) : undefined;
  if (hit) return hit;
  const index = promptsOf(ctx).indexOf(prompt);
  const runs = slotsFor(ctx, prompt, index, platform, date)
    .map((slot) => draw(ctx, prompt, platform, date, slot))
    .sort((x, y) => x.at.localeCompare(y.at));
  if (key) {
    if (memo.size > 50_000) memo.clear();
    memo.set(key, runs);
  }
  return runs;
}

/** Every run on one engine's platform for a day, across the site's prompts. */
export function runsOn(ctx: Ctx, platform: PlatformId, date: IsoDate): RunRecord[] {
  return promptsOf(ctx).flatMap((prompt) => runsForPrompt(ctx, prompt, platform, date));
}

/** Runs in a date range, optionally for some prompts and platforms. */
export function runsBetween(ctx: Ctx, from: IsoDate, to: IsoDate, options: { platforms?: PlatformId[]; prompts?: PromptRecord[] } = {}): RunRecord[] {
  const platforms = options.platforms ?? (Object.keys(PLATFORM_ENGINES) as PlatformId[]);
  const prompts = options.prompts ?? promptsOf(ctx);
  const runs: RunRecord[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const platform of platforms) for (const prompt of prompts) runs.push(...runsForPrompt(ctx, prompt, platform, d));
  }
  return runs;
}

export function findRun(ctx: Ctx, id: string): { run: RunRecord; prompt: PromptRecord } | null {
  const key = parseRunId(id);
  if (!key) return null;
  const prompt = promptsOf(ctx).find((p) => p.id === key.promptId);
  if (!prompt) return null;
  const run = runsForPrompt(ctx, prompt, key.platform, key.date).find((r) => r.id === id);
  return run ? { run, prompt } : null;
}

export const isDone = (r: RunRecord) => r.status === "succeeded" || r.status === "failed";
