// Prompts (02 §2, 04 §5.2; uiux 08 §3–§5): create, list, edit, pause,
// resume and archive, and "run now", with what running costs before
// anything runs (D8).
//
// A prompt's wording is a prompt version, immutable: editing the text adds a
// version (a prompt_edit annotation on the charts); engines, schedule, tags
// and market change in place. "Run now" makes a run batch with one run per
// prompt × engine × market × sample, each with its id allocated before any
// provider is called, and enqueues runs.execute for each in the same
// transaction (02 §3.4). Only engines this server can run are ever enqueued.
// Schedules (cadence, weekday, samples per slot, core or extended) are run
// by answers.schedule (schedule.ts); "Run now" runs on top of them.
//
// The first endpoints (create, list, archive, run-now) answer in the server's
// own shape (the smoke run, the tests, MCP); the ones behind lib/data
// (add, edit, status, estimate-run, estimate-schedule, run) answer in the
// UI's types (api/contract.ts).

import type { CostEstimate, Prompt, PromptInput, PromptStatus } from "../api/contract.ts";
import { DEFAULT_ENGINE_IDS, ENGINES } from "../engine/engines.ts";
import { invalid, optionalBoolean, optionalLimit, optionalUuidList, RequestError, text, uuid, type Body } from "../http.ts";
import { enqueue } from "../jobs/boss.ts";
import { ensurePartitions } from "../partitions.ts";
import { EDIT, READ, withTenant, type Tx } from "../tenant.ts";
import { budgetNow, estimateRunCost } from "./budget.ts";
import { requireEntitled } from "../entitlements.ts";

/** D7: at most 100 active prompts per site in Release 1. */
export const MAX_ACTIVE_PROMPTS = 100;
/** The engines a new prompt runs on unless it says (D6): the default trio, add-ons left out. */
export const DEFAULT_ENGINES = DEFAULT_ENGINE_IDS;
/** The server-shape run-now's engines when none are named (the smoke run and the tests' skeleton). */
const RUN_NOW_ENGINES = ["openai.luna.search"];

const COUNTRY = /^[A-Z]{2}$/;

function country(body: Body, field: string): string | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !COUNTRY.test(value.toUpperCase())) throw invalid(`${field} must be a two-letter country code, such as US.`);
  return value.toUpperCase();
}

type PromptRow = {
  prompt_id: string;
  prompt_version_id: string;
  text: string;
  status: string;
  importance: string;
  branded: boolean;
  market_country: string;
  created_at: Date;
  last_run_at: Date | null;
  last_run_status: string | null;
  runs: number;
};

const toPrompt = (row: PromptRow) => ({
  id: row.prompt_id,
  versionId: row.prompt_version_id,
  text: row.text,
  status: row.status,
  importance: row.importance,
  branded: row.branded,
  marketCountry: row.market_country,
  createdAt: row.created_at,
  lastRun: row.last_run_at ? { at: row.last_run_at, status: row.last_run_status } : null,
  runs: row.runs,
});

const SELECT = `
  select p.prompt_id, v.prompt_version_id, v.text, p.status, p.importance, p.branded, p.market_country, p.created_at,
         lr.completed_at as last_run_at, lr.status as last_run_status, coalesce(n.runs, 0)::int as runs
    from core.prompts p
    join lateral (select prompt_version_id, text from core.prompt_versions pv
                   where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                   order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
    left join lateral (select completed_at, status from core.runs r
                        where r.client_id = p.client_id and r.site_id = p.site_id and r.prompt_id = p.prompt_id and r.completed_at is not null
                        order by r.completed_at desc limit 1) lr on true
    left join lateral (select count(*) as runs from core.runs r
                        where r.client_id = p.client_id and r.site_id = p.site_id and r.prompt_id = p.prompt_id
                          and r.status in ('succeeded', 'incomplete')) n on true`;

export async function createPrompt(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const wording = text(body, "text", 2000);
  const branded = optionalBoolean(body, "branded") ?? false;
  const importance = body.importance ?? "core";
  if (importance !== "core" && importance !== "extended") throw invalid('importance must be "core" or "extended".');
  const market = country(body, "country") ?? "US";

  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const { rows: counted } = await tx.query<{ n: number }>(
      "select count(*)::int as n from core.prompts where client_id = $1 and site_id = $2 and status = 'active'",
      [clientId, siteId],
    );
    if (counted[0]!.n >= MAX_ACTIVE_PROMPTS) {
      throw new RequestError(409, "limit_reached", `A site can have ${MAX_ACTIVE_PROMPTS} active prompts; archive one first.`);
    }
    await requireEntitled(tx, "prompt", { clientId: clientId!, siteId });
    const { rows } = await tx.query<{ prompt_id: string }>(
      `insert into core.prompts (client_id, site_id, importance, branded, market_country, created_by)
       values ($1, $2, $3, $4, $5, $6) returning prompt_id`,
      [clientId, siteId, importance, branded, market, userId],
    );
    const promptId = rows[0]!.prompt_id;
    await tx.query("insert into core.prompt_versions (client_id, prompt_id, text, created_by) values ($1, $2, $3, $4)", [
      clientId,
      promptId,
      wording,
      userId,
    ]);
    await recordEvent(tx, { clientId: clientId!, siteId, promptId, userId }, "Created");
    const { rows: created } = await tx.query<PromptRow>(`${SELECT} where p.client_id = $1 and p.prompt_id = $2`, [clientId, promptId]);
    return { prompt: toPrompt(created[0]!) };
  });
}

export async function listPrompts(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const includeArchived = optionalBoolean(body, "includeArchived") ?? false;
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const { rows } = await tx.query<PromptRow>(
      `${SELECT} where p.client_id = $1 and p.site_id = $2 and ($3 or p.status <> 'archived') order by p.created_at`,
      [clientId, siteId, includeArchived],
    );
    return { prompts: rows.map(toPrompt) };
  });
}

export async function archivePrompt(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const promptId = uuid(body, "promptId");
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const { rowCount } = await tx.query(
      `update core.prompts set status = 'archived', archived_at = coalesce(archived_at, now())
        where client_id = $1 and site_id = $2 and prompt_id = $3`,
      [clientId, siteId, promptId],
    );
    if (!rowCount) throw new RequestError(404, "not_found", "No such prompt on this site.");
    const { rows } = await tx.query<PromptRow>(`${SELECT} where p.client_id = $1 and p.prompt_id = $2`, [clientId, promptId]);
    return { prompt: toPrompt(rows[0]!) };
  });
}

/** Runs prompts now: { promptIds? (default every active prompt), engineIds?, samples? (1–10), country? }. */
export async function runNow(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const promptIds = optionalUuidList(body, "promptIds") ?? null;
  const engineIds = body.engineIds == null ? RUN_NOW_ENGINES : body.engineIds;
  if (!Array.isArray(engineIds) || !engineIds.length || engineIds.some((e) => typeof e !== "string" || !ENGINES[e])) {
    throw invalid(`engineIds must list engines AllSight can run: ${Object.keys(ENGINES).join(", ")}.`);
  }
  const samples = optionalLimit(body, "samples", 1, 10);
  const market = country(body, "country");
  const scheduledFor = new Date();
  await ensurePartitions([scheduledFor]);

  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const { rows: prompts } = await tx.query<{ prompt_id: string; prompt_version_id: string; market_country: string }>(
      `select p.prompt_id, v.prompt_version_id, p.market_country
         from core.prompts p
         join lateral (select prompt_version_id from core.prompt_versions pv
                        where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                        order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
        where p.client_id = $1 and p.site_id = $2 and p.status = 'active' and ($3::uuid[] is null or p.prompt_id = any($3))`,
      [clientId, siteId, promptIds],
    );
    if (!prompts.length) throw new RequestError(409, "nothing_to_run", "No active prompts to run on this site.");
    if (promptIds && prompts.length !== new Set(promptIds).size) throw new RequestError(404, "not_found", "Some of those prompts aren't active prompts of this site.");

    const plan = prompts.map((p) => ({ promptId: p.prompt_id, versionId: p.prompt_version_id, engineIds: engineIds as string[], market: market ?? p.market_country, samples }));
    const { runBatchId, runs } = await enqueueRuns(tx, { clientId: clientId!, siteId, userId, scheduledFor }, plan);
    return { batch: { id: runBatchId, scheduledFor, runs } };
  });
}

/** A run batch's runs and their status: what "run now" polls. */
export async function getBatch(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const runBatchId = uuid(body, "runBatchId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{
      run_id: string;
      prompt_id: string;
      engine_id: string;
      market_country: string;
      sample_index: number;
      status: string;
      attempts: number;
      completed_at: Date | null;
      error_code: string | null;
      analyzed: boolean;
    }>(
      `select r.run_id, r.prompt_id, r.engine_id, r.market_country, r.sample_index, r.status, r.attempts, r.completed_at, r.error_code,
              exists (select 1 from facts.responses f where f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for) as analyzed
         from core.runs r where r.client_id = $1 and r.site_id = $2 and r.run_batch_id = $3
        order by r.prompt_id, r.engine_id, r.sample_index`,
      [clientId, siteId, runBatchId],
    );
    if (!rows.length) throw new RequestError(404, "not_found", "No such run batch on this site.");
    return {
      runs: rows.map((r) => ({
        id: r.run_id,
        promptId: r.prompt_id,
        engineId: r.engine_id,
        marketCountry: r.market_country,
        sampleIndex: r.sample_index,
        status: r.status,
        attempts: r.attempts,
        completedAt: r.completed_at,
        errorCode: r.error_code,
        analyzed: r.analyzed,
      })),
      done: rows.every((r) => r.status === "failed" || r.analyzed),
    };
  });
}

type Planned = { promptId: string; versionId: string; engineIds: string[]; market: string; samples: number };

/** One run batch: a run per prompt × engine × sample, each enqueued for the worker in this transaction. Call ensurePartitions first. */
async function enqueueRuns(tx: Tx, at: { clientId: string; siteId: string; userId: string; scheduledFor: Date }, plan: Planned[]) {
  const { clientId, siteId, userId, scheduledFor } = at;
  const { rows: batch } = await tx.query<{ run_batch_id: string }>(
    "insert into core.run_batches (client_id, site_id, kind, scheduled_for, requested_by) values ($1, $2, 'run_now', $3, $4) returning run_batch_id",
    [clientId, siteId, scheduledFor, userId],
  );
  const runBatchId = batch[0]!.run_batch_id;
  const runs: Array<{ id: string; promptId: string; engineId: string; marketCountry: string; sampleIndex: number }> = [];
  for (const prompt of plan) {
    for (const engineId of prompt.engineIds) {
      for (let sample = 1; sample <= prompt.samples; sample++) {
        const { rows } = await tx.query<{ run_id: string }>(
          `insert into core.runs (client_id, site_id, scheduled_for, run_batch_id, prompt_id, prompt_version_id, engine_id, engine_version,
                                  market_country, sample_index)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning run_id`,
          [clientId, siteId, scheduledFor, runBatchId, prompt.promptId, prompt.versionId, engineId, ENGINES[engineId]!.spec.version, prompt.market, sample],
        );
        const runId = rows[0]!.run_id;
        await enqueue(tx, "runs.execute", { clientId, runId, scheduledFor: scheduledFor.toISOString() });
        runs.push({ id: runId, promptId: prompt.promptId, engineId, marketCountry: prompt.market, sampleIndex: sample });
      }
    }
  }
  return { runBatchId, runs };
}

// ---- The UI's prompts (lib/data/answers.ts) ---------------------------------

type UiRow = {
  prompt_id: string;
  status: PromptStatus;
  importance: string;
  origin: "user" | "ai_generated";
  market_country: string;
  market_language: string;
  engine_ids: string[] | null;
  cadence: "daily" | "weekly";
  weekday: number;
  samples_per_slot: number | null;
  tags: string[];
  created_at: Date;
  status_since: Date | null;
  archived_at: Date | null;
};

/** The engines a prompt runs on: its own, or the default ones. */
export const enginesOf = (row: Pick<UiRow, "engine_ids">) => row.engine_ids ?? DEFAULT_ENGINES;
/** Runs per engine in a slot: its own, or by importance (D7: core 3 a day, extended 1). */
export const samplesOf = (row: Pick<UiRow, "samples_per_slot" | "importance">) => row.samples_per_slot ?? (row.importance === "core" ? 3 : 1);

const UI_SELECT = `
  select p.prompt_id, p.status, p.importance, p.origin, p.market_country, p.market_language, p.engine_ids, p.cadence, p.weekday,
         p.samples_per_slot, p.tags, p.created_at, p.status_since, p.archived_at
    from core.prompts p`;

/**
 * A site's prompts (or some of them) as the UI's Prompt, oldest first, with
 * every version of the wording. There are no prompt groups in R1: groupId
 * is always null.
 */
export async function readPrompts(tx: Tx, clientId: string, siteId: string, promptIds: string[] | null = null): Promise<Prompt[]> {
  const { rows } = await tx.query<UiRow>(
    `${UI_SELECT} where p.client_id = $1 and p.site_id = $2 and ($3::uuid[] is null or p.prompt_id = any($3)) order by p.created_at, p.prompt_id`,
    [clientId, siteId, promptIds],
  );
  const { rows: versions } = await tx.query<{ prompt_id: string; text: string; created_at: Date; name: string | null }>(
    `select v.prompt_id, v.text, v.created_at, u.name
       from core.prompt_versions v left join auth."user" u on u.id = v.created_by
      where v.client_id = $1 and v.prompt_id = any($2)
      order by v.prompt_id, v.created_at, v.prompt_version_id`,
    [clientId, rows.map((r) => r.prompt_id)],
  );
  return rows.map((r) => {
    const own = versions.filter((v) => v.prompt_id === r.prompt_id).map((v, i) => ({ version: i + 1, text: v.text, at: v.created_at.toISOString(), by: v.name ?? "Someone" }));
    const since = r.status === "active" ? null : (r.status_since ?? r.archived_at);
    return {
      id: r.prompt_id,
      text: own.at(-1)?.text ?? "",
      version: own.length,
      groupId: null,
      tags: r.tags,
      origin: r.origin,
      status: r.status,
      engineIds: enginesOf(r),
      market: { country: r.market_country, language: r.market_language },
      schedule: { cadence: r.cadence, samplesPerSlot: samplesOf(r), weekday: r.weekday, importance: r.importance === "extended" ? "extended" : "core" },
      createdAt: r.created_at.toISOString(),
      ...(since ? { statusSince: since.toISOString() } : {}),
      versions: own,
    };
  });
}

/** Engine ids this server can run; anything else is refused by name. */
export function runnableEngines(value: unknown, field = "engineIds"): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 10 || value.some((e) => typeof e !== "string")) {
    throw invalid(`${field} must list one to ten engine ids.`);
  }
  const unknown = (value as string[]).filter((e) => !ENGINES[e]);
  if (unknown.length) throw invalid(`AllSight can't run ${unknown.join(", ")} yet. It runs: ${Object.keys(ENGINES).join(", ")}.`);
  return [...new Set(value as string[])];
}

function schedule(value: unknown): Required<PromptInput["schedule"]> {
  const v = (value ?? {}) as Record<string, unknown>;
  if (v.cadence !== "daily" && v.cadence !== "weekly") throw invalid('schedule.cadence must be "daily" or "weekly".');
  const samples = v.samplesPerSlot;
  if (typeof samples !== "number" || !Number.isInteger(samples) || samples < 1 || samples > 10) throw invalid("schedule.samplesPerSlot must be a whole number from 1 to 10.");
  const weekday = v.weekday ?? 1;
  if (typeof weekday !== "number" || !Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw invalid("schedule.weekday must be 1 (Monday) to 7 (Sunday).");
  // Unsaid: one run a slot is how extended prompts run (D7), more is core.
  const importance = v.importance ?? (samples === 1 ? "extended" : "core");
  if (importance !== "core" && importance !== "extended") throw invalid('schedule.importance must be "core" or "extended".');
  return { cadence: v.cadence, samplesPerSlot: samples, weekday, importance };
}

/** The UI's PromptInput, checked field by field. */
function promptInput(value: unknown): PromptInput & { schedule: Required<PromptInput["schedule"]> } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("prompt must be { text, groupId, tags, engineIds, market, schedule }.");
  const v = value as Record<string, unknown>;
  const wording = text(v, "text", 2000);
  if (v.groupId != null) throw invalid("Prompt groups aren't available yet: send groupId null.");
  const tags = v.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 5 || tags.some((t) => typeof t !== "string" || !t.trim() || t.trim().length > 24)) {
    throw invalid("tags must be up to 5 labels of at most 24 characters.");
  }
  const market = (v.market ?? {}) as Record<string, unknown>;
  const country = typeof market.country === "string" ? market.country.toUpperCase() : "";
  if (!COUNTRY.test(country)) throw invalid("market.country must be a two-letter country code, such as US.");
  if (typeof market.language !== "string" || !/^[a-z]{2}$/.test(market.language)) throw invalid("market.language must be a two-letter language code, such as en.");
  return {
    text: wording,
    groupId: null,
    tags: [...new Set((tags as string[]).map((t) => t.trim()))],
    engineIds: runnableEngines(v.engineIds, "prompt.engineIds"),
    market: { country, language: market.language },
    schedule: schedule(v.schedule),
  };
}

const cents = (usd: number) => Math.round(usd * 100) / 100;
const round4 = (usd: number) => Math.round(usd * 10_000) / 10_000;

/**
 * What one run on each engine typically costs this client: the mean of its
 * runs over the last 30 days, else the worst case reserved before each call
 * (budget.ts), so a first estimate errs high.
 */
async function costPerRun(tx: Tx, clientId: string, engineIds: string[]): Promise<Map<string, number>> {
  const { rows } = await tx.query<{ engine_id: string; usd: number }>(
    `select engine_id, avg(cost_usd)::float8 as usd from core.runs
      where client_id = $1 and engine_id = any($2) and status in ('succeeded', 'incomplete') and cost_usd is not null
        and completed_at > now() - interval '30 days'
      group by engine_id`,
    [clientId, engineIds],
  );
  return new Map(engineIds.map((e) => [e, rows.find((r) => r.engine_id === e)?.usd ?? estimateRunCost(ENGINES[e]!.spec)]));
}

async function budgetLeft(tx: Tx, clientId: string): Promise<number> {
  const budget = await budgetNow(tx, clientId);
  return cents(Math.max(0, budget.capUsd - budget.spentUsd - budget.reservedUsd));
}

/** Runs now: each prompt once on each of its engines this server can run. */
async function runNowPlan(tx: Tx, clientId: string, siteId: string, promptIds: string[]) {
  const { rows } = await tx.query<{ prompt_id: string; prompt_version_id: string; engine_ids: string[] | null; market_country: string }>(
    `select p.prompt_id, v.prompt_version_id, p.engine_ids, p.market_country
       from core.prompts p
       join lateral (select prompt_version_id from core.prompt_versions pv where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                      order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
      where p.client_id = $1 and p.site_id = $2 and p.prompt_id = any($3) and p.status <> 'archived'`,
    [clientId, siteId, promptIds],
  );
  const plan: Planned[] = rows
    .map((r) => ({ promptId: r.prompt_id, versionId: r.prompt_version_id, engineIds: enginesOf(r).filter((e) => ENGINES[e]), market: r.market_country, samples: 1 }))
    .filter((p) => p.engineIds.length);
  const costs = await costPerRun(tx, clientId, [...new Set(plan.flatMap((p) => p.engineIds))]);
  const usd = plan.reduce((s, p) => s + p.engineIds.reduce((t, e) => t + costs.get(e)!, 0), 0);
  return { plan, runs: plan.reduce((s, p) => s + p.engineIds.length, 0), usd };
}

function promptIdsOf(body: Body): string[] {
  const ids = optionalUuidList(body, "promptIds");
  if (!ids?.length) throw invalid("promptIds must list at least one prompt.");
  return [...new Set(ids)];
}

async function activeCount(tx: Tx, clientId: string, siteId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>("select count(*)::int as n from core.prompts where client_id = $1 and site_id = $2 and status = 'active'", [clientId, siteId]);
  return rows[0]!.n;
}

// ---- History (core.prompt_events) ------------------------------------------

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** "Claude" for anthropic.haiku.search: the engine's name as the UI shows it. */
const engineName = (id: string) => (ENGINES[id]?.spec.label ?? id).split(" · ")[0]!;
const engineNames = (ids: string[]) => ids.map(engineName).join(", ");

function scheduleWords(s: { cadence: string; samplesPerSlot: number; weekday?: number; importance?: string }): string {
  const when = s.cadence === "daily" ? "daily" : `weekly on ${WEEKDAY_NAMES[(s.weekday ?? 1) - 1]}`;
  return `${when}, ${s.samplesPerSlot} run${s.samplesPerSlot === 1 ? "" : "s"}${s.importance === "extended" ? " (extended)" : ""}`;
}

type Before = {
  engine_ids: string[] | null;
  cadence: string;
  samples_per_slot: number | null;
  importance: string;
  weekday: number;
  market_country: string;
  market_language: string;
  tags: string[];
};

/** An edit, in the History tab's words: one line per kind of change. The wording is a version, not an event. */
function changes(before: Before, input: ReturnType<typeof promptInput>): string[] {
  const out: string[] = [];
  const was = enginesOf(before);
  const added = input.engineIds.filter((e) => !was.includes(e));
  const removed = was.filter((e) => !input.engineIds.includes(e));
  if (added.length) out.push(`Added ${engineNames(added)}`);
  if (removed.length) out.push(`Removed ${engineNames(removed)}`);
  const from = scheduleWords({ cadence: before.cadence, samplesPerSlot: samplesOf(before), weekday: before.weekday, importance: before.importance });
  const to = scheduleWords(input.schedule);
  if (from !== to) out.push(`Schedule: ${from} → ${to}`);
  if (before.market_country !== input.market.country || before.market_language !== input.market.language) {
    out.push(`Market: ${before.market_country} · ${before.market_language} → ${input.market.country} · ${input.market.language}`);
  }
  if ([...before.tags].sort().join() !== [...input.tags].sort().join()) out.push(input.tags.length ? `Tags: ${input.tags.map((t) => `#${t}`).join(" ")}` : "Tags removed");
  return out;
}

async function recordEvent(tx: Tx, at: { clientId: string; siteId: string; promptId: string; userId: string }, what: string) {
  await tx.query("insert into core.prompt_events (client_id, site_id, prompt_id, user_id, what) values ($1, $2, $3, $4, $5)", [
    at.clientId,
    at.siteId,
    at.promptId,
    at.userId,
    what.slice(0, 500),
  ]);
}

/** POST /internal/prompts/add { userId, siteId, prompt: PromptInput, runNow? } → Prompt. runNow: its first slot's runs start now. */
export async function addPrompt(body: Body): Promise<Prompt> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const input = promptInput(body.prompt);
  const now = optionalBoolean(body, "runNow") ?? false;
  const scheduledFor = new Date();
  if (now) await ensurePartitions([scheduledFor]);
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    if ((await activeCount(tx, clientId!, siteId)) >= MAX_ACTIVE_PROMPTS) {
      throw new RequestError(409, "limit_reached", `A site can have ${MAX_ACTIVE_PROMPTS} active prompts; archive or pause one first.`);
    }
    await requireEntitled(tx, "prompt", { clientId: clientId!, siteId });
    const { rows } = await tx.query<{ prompt_id: string }>(
      `insert into core.prompts (client_id, site_id, market_country, market_language, engine_ids, cadence, samples_per_slot, tags, created_by, weekday, importance)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning prompt_id`,
      [clientId, siteId, input.market.country, input.market.language, input.engineIds, input.schedule.cadence, input.schedule.samplesPerSlot, input.tags, userId,
        input.schedule.weekday, input.schedule.importance],
    );
    const promptId = rows[0]!.prompt_id;
    const { rows: version } = await tx.query<{ prompt_version_id: string }>(
      "insert into core.prompt_versions (client_id, prompt_id, text, created_by) values ($1, $2, $3, $4) returning prompt_version_id",
      [clientId, promptId, input.text, userId],
    );
    await recordEvent(tx, { clientId: clientId!, siteId, promptId, userId }, `Created: ${scheduleWords(input.schedule)} on ${engineNames(input.engineIds)}, ${input.market.country} · ${input.market.language}`);
    if (now) {
      const plan = [{ promptId, versionId: version[0]!.prompt_version_id, engineIds: input.engineIds, market: input.market.country, samples: input.schedule.samplesPerSlot }];
      await enqueueRuns(tx, { clientId: clientId!, siteId, userId, scheduledFor }, plan);
    }
    return (await readPrompts(tx, clientId!, siteId, [promptId]))[0]!;
  });
}

/** POST /internal/prompts/edit { userId, siteId, promptId, prompt: PromptInput } → Prompt. A new wording is a new version. */
export async function editPrompt(body: Body): Promise<Prompt> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const promptId = uuid(body, "promptId");
  const input = promptInput(body.prompt);
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{ text: string } & Before>(
      `select v.text, p.engine_ids, p.cadence, p.samples_per_slot, p.importance, p.weekday, p.market_country, p.market_language, p.tags from core.prompts p
         join lateral (select text from core.prompt_versions pv where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                        order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
        where p.client_id = $1 and p.site_id = $2 and p.prompt_id = $3
        for update of p`,
      [clientId, siteId, promptId],
    );
    if (!rows[0]) throw new RequestError(404, "not_found", "No such prompt on this site.");
    if (rows[0].text !== input.text) {
      await tx.query("insert into core.prompt_versions (client_id, prompt_id, text, created_by) values ($1, $2, $3, $4)", [clientId, promptId, input.text, userId]);
    }
    for (const what of changes(rows[0], input)) await recordEvent(tx, { clientId: clientId!, siteId, promptId, userId }, what);
    await tx.query(
      `update core.prompts set market_country = $4, market_language = $5, engine_ids = $6, cadence = $7, samples_per_slot = $8, tags = $9,
              weekday = $10, importance = $11
        where client_id = $1 and site_id = $2 and prompt_id = $3`,
      [clientId, siteId, promptId, input.market.country, input.market.language, input.engineIds, input.schedule.cadence, input.schedule.samplesPerSlot, input.tags,
        input.schedule.weekday, input.schedule.importance],
    );
    return (await readPrompts(tx, clientId!, siteId, [promptId]))[0]!;
  });
}

/** POST /internal/prompts/status { userId, siteId, promptIds, status } → { changed }: pause, resume or archive (and restore) several at once. */
export async function setPromptStatus(body: Body): Promise<{ changed: number }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const promptIds = promptIdsOf(body);
  const status = body.status;
  if (status !== "active" && status !== "paused" && status !== "archived") throw invalid('status must be "active", "paused" or "archived".');
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    if (status === "active") {
      const { rows } = await tx.query<{ n: number }>(
        "select count(*)::int as n from core.prompts where client_id = $1 and site_id = $2 and prompt_id = any($3) and status <> 'active'",
        [clientId, siteId, promptIds],
      );
      if ((await activeCount(tx, clientId!, siteId)) + rows[0]!.n > MAX_ACTIVE_PROMPTS) {
        throw new RequestError(409, "limit_reached", `A site can have ${MAX_ACTIVE_PROMPTS} active prompts; that would make more.`);
      }
      if (rows[0]!.n) await requireEntitled(tx, "prompt", { clientId: clientId!, siteId, count: rows[0]!.n });
    }
    const { rows: changed } = await tx.query<{ prompt_id: string; was: string }>(
      `update core.prompts p
          set status = $4, archived_at = case when $4 = 'archived' then now() end, status_since = case when $4 <> 'active' then now() end,
              active_since = case when $4 = 'active' then now() else p.active_since end
         from core.prompts old
        where p.client_id = $1 and p.site_id = $2 and p.prompt_id = any($3) and p.status <> $4
          and old.client_id = p.client_id and old.prompt_id = p.prompt_id
        returning p.prompt_id::text, old.status as was`,
      [clientId, siteId, promptIds, status],
    );
    for (const row of changed) {
      const what = status === "paused" ? "Paused" : status === "archived" ? "Archived" : row.was === "archived" ? "Restored" : "Resumed";
      await recordEvent(tx, { clientId: clientId!, siteId, promptId: row.prompt_id, userId }, what);
    }
    return { changed: changed.length };
  });
}

/** POST /internal/prompts/estimate-run { userId, siteId, promptIds } → CostEstimate: what "run now" costs, before it runs. */
export async function estimateRunNow(body: Body): Promise<CostEstimate> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const promptIds = promptIdsOf(body);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const { runs, usd } = await runNowPlan(tx, clientId!, siteId, promptIds);
    return { runs, usd: round4(usd), budgetLeftUsd: await budgetLeft(tx, clientId!) };
  }, { snapshot: true });
}

/**
 * POST /internal/prompts/estimate-schedule { userId, siteId, prompt: { engineIds, schedule } } → CostEstimate:
 * one slot's runs and cost, a month of slots (30 daily, 4.3 weekly), and the
 * precision 28 days of runs give a rate on each engine (± points, 95%).
 */
export async function estimateSchedule(body: Body): Promise<CostEstimate> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const prompt = (body.prompt ?? {}) as Record<string, unknown>;
  const engines = (Array.isArray(prompt.engineIds) ? prompt.engineIds : []).filter((e): e is string => typeof e === "string" && !!ENGINES[e]);
  const plan = schedule(prompt.schedule);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const costs = await costPerRun(tx, clientId!, [...new Set(engines)]);
    const perSlot = [...costs.values()].reduce((s, c) => s + c * plan.samplesPerSlot, 0);
    const slots = plan.cadence === "daily" ? 30 : 4.3;
    const runsIn28 = (plan.cadence === "daily" ? 28 : 4) * plan.samplesPerSlot;
    return {
      runs: costs.size * plan.samplesPerSlot,
      usd: round4(perSlot),
      budgetLeftUsd: await budgetLeft(tx, clientId!),
      monthly: { runs: Math.round(slots * costs.size * plan.samplesPerSlot), usd: cents(perSlot * slots) },
      precisionPts: Math.round(196 * Math.sqrt(0.25 / runsIn28)),
    };
  }, { snapshot: true });
}

/** POST /internal/prompts/run { userId, siteId, promptIds } → { runs }: each prompt once on each of its engines; refused over the budget left. */
export async function runPrompts(body: Body): Promise<{ runs: number }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const promptIds = promptIdsOf(body);
  const scheduledFor = new Date();
  await ensurePartitions([scheduledFor]);
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const { plan, runs, usd } = await runNowPlan(tx, clientId!, siteId, promptIds);
    if (!runs) throw new RequestError(409, "nothing_to_run", "None of those prompts can run: they're archived, gone, or on engines AllSight can't run yet.");
    const left = await budgetLeft(tx, clientId!);
    if (usd > left) {
      throw new RequestError(409, "over_budget", `That costs about $${usd.toFixed(2)} and $${left.toFixed(2)} of this month's budget is left. Run fewer prompts, or raise the budget.`);
    }
    await enqueueRuns(tx, { clientId: clientId!, siteId, userId, scheduledFor }, plan);
    return { runs };
  });
}
