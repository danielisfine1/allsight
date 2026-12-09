// runs.execute (02 §3.4): one provider call for a run.
//
//   1. In a transaction: lock the run. A final run is left alone (the job is
//      idempotent); an attempt already recorded as answered is finished
//      without calling again; a scheduled run its prompt no longer wants
//      (paused, edited, rescheduled) is dropped. Otherwise reserve the budget
//      (atomic, BR9) and mark the run running. No budget → failed,
//      budget_exhausted.
//   2. Outside any transaction: the provider call, with the run id allocated
//      long before it (03 §5.2). The engine never throws for provider
//      failures; they come back in the envelope's outcome.
//   3. The immutable envelope (request and response bodies included) goes to
//      object storage, then one transaction records the attempt in
//      raw.run_attempts, turns the reservation into spend, and either
//      finishes the run (and enqueues answers.analyze), schedules another
//      attempt (retryable, up to 4, honouring Retry-After), or fails it.
//
// A worker dying between the call and the record means the call happens
// again: a possible second charge, accepted and counted once (03 §5.2).

import { execFileSync } from "node:child_process";
import { blobs } from "../blobs.ts";
import { PROVIDER_KEY_VARS } from "../config.ts";
import { providerKeyFor } from "../api/provider-keys.ts";
import { ENGINES } from "../engine/engines.ts";
import type { RunEnvelope } from "../engine/types.ts";
import { enqueue, type JobData } from "../jobs/boss.ts";
import { retryDelayMs } from "../jobs/retry.ts";
import { log } from "../log.ts";
import { engineFetch } from "../providers.ts";
import { localDays } from "../rollups/crawl.ts";
import { markDirty } from "../rollups/dirty.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { estimateRunCost, reserve, settle } from "./budget.ts";
import { scheduledPrompts } from "./schedule.ts";
import { entitlements } from "../entitlements.ts";

/** Attempts per run within its slot (02 §3.4). */
export const MAX_ATTEMPTS = 4;

let codeVersion: string | null | undefined;

/** The commit this process runs, stored on every envelope (02 §7); null outside a git checkout. */
function currentCodeVersion(): string | null {
  if (codeVersion === undefined) {
    try {
      codeVersion = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch {
      codeVersion = null;
    }
  }
  return codeVersion;
}

type RunRow = {
  site_id: string;
  prompt_id: string;
  prompt_version_id: string;
  sample_index: number;
  batch_kind: "run_now" | "schedule";
  status: string;
  attempts: number;
  engine_id: string;
  market_country: string;
  market_language: string;
  reserved_usd: string | null;
  started_at: Date | null;
  text: string;
  timezone: string;
};

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

async function lockRun(tx: Tx, data: JobData["runs.execute"]): Promise<RunRow | undefined> {
  const { rows } = await tx.query<RunRow>(
    `select r.site_id, r.prompt_id::text, r.prompt_version_id::text, r.sample_index, b.kind as batch_kind,
            r.status, r.attempts, r.engine_id, r.market_country, p.market_language, r.reserved_usd, r.started_at, v.text, s.timezone
       from core.runs r
       join core.run_batches b on b.client_id = r.client_id and b.run_batch_id = r.run_batch_id
       join core.prompts p on p.client_id = r.client_id and p.prompt_id = r.prompt_id
       join core.prompt_versions v on v.client_id = r.client_id and v.prompt_version_id = r.prompt_version_id
       join core.sites s on s.client_id = r.client_id and s.site_id = r.site_id
      where r.client_id = $1 and r.run_id = $2 and r.scheduled_for = $3
      for update of r`,
    [data.clientId, data.runId, data.scheduledFor],
  );
  return rows[0];
}

/** Ends a run as failed and marks its day for the rollup (failed runs are counted, not in denominators). */
async function failRun(tx: Tx, data: JobData["runs.execute"], run: RunRow, code: string, message: string) {
  const { rows } = await tx.query<{ completed_at: Date }>(
    `update core.runs
        set status = 'failed', error_code = $4, error_message = $5, completed_at = now(),
            started_at = coalesce(started_at, now()), reserved_usd = null
      where client_id = $1 and run_id = $2 and scheduled_for = $3
      returning completed_at`,
    [data.clientId, data.runId, data.scheduledFor, code, message.slice(0, 2000)],
  );
  const at = rows[0]!.completed_at;
  await markDirty(tx, { clientId: data.clientId, siteId: run.site_id, source: "prompt_runs" }, await localDays(tx, at, new Date(at.getTime() + 1), run.timezone));
}

export async function execute(data: JobData["runs.execute"]): Promise<void> {
  const engineCheck = await inTenant(scopeOf(data.clientId), async (tx) => {
    const run = await lockRun(tx, data);
    if (!run || ["succeeded", "incomplete", "failed"].includes(run.status)) return null;
    const engine = ENGINES[run.engine_id];
    if (!engine) {
      await failRun(tx, data, run, "unknown_engine", `Engine ${run.engine_id} isn't one this server can run.`);
      return null;
    }
    // An answered attempt whose run wasn't finished (the worker stopped in between): finish it.
    const { rows: answered } = await tx.query<{ attempt: number }>(
      `select attempt from raw.run_attempts
        where client_id = $1 and run_id = $2 and scheduled_for = $3 and outcome in ('succeeded', 'incomplete')
        order by attempt desc limit 1`,
      [data.clientId, data.runId, data.scheduledFor],
    );
    if (answered[0]) {
      await finishAnswered(tx, data, answered[0].attempt);
      return null;
    }
    // A scheduled run the schedule no longer wants (paused, edited, rescheduled since) is dropped before
    // it calls anyone; the next scheduler pass makes the runs wanted now.
    if (run.batch_kind === "schedule" && run.attempts === 0 && !(await stillWanted(tx, data.clientId, run))) {
      await tx.query("delete from core.runs where client_id = $1 and run_id = $2 and scheduled_for = $3", [data.clientId, data.runId, data.scheduledFor]);
      return null;
    }
    // The client's own key for this provider, else the server's.
    const apiKey = await providerKeyFor(tx, data.clientId, engine.spec.provider);
    if (!apiKey.key) {
      await failRun(tx, data, run, "no_api_key", `${PROVIDER_KEY_VARS[engine.spec.provider]} isn't set on the server, and the client has no ${engine.spec.provider} key of its own.`);
      return null;
    }
    // The plan allows the run (unlimited when self-hosted). Checked before reserving, and only on a first attempt.
    if (run.reserved_usd === null && run.attempts === 0) {
      const verdict = await (await entitlements()).check(tx, "run", { clientId: data.clientId, siteId: run.site_id });
      if (!verdict.ok) {
        await failRun(tx, data, run, verdict.code, verdict.message);
        return null;
      }
    }
    const estimate = estimateRunCost(engine.spec);
    // A reservation still held is this run's own, from a worker that stopped mid-call.
    if (run.reserved_usd === null && !(await reserve(tx, data.clientId, estimate))) {
      await failRun(tx, data, run, "budget_exhausted", "The client's monthly AI budget is used up.");
      return null;
    }
    await tx.query(
      `update core.runs set status = 'running', started_at = coalesce(started_at, now()), reserved_usd = coalesce(reserved_usd, $4)
        where client_id = $1 and run_id = $2 and scheduled_for = $3`,
      [data.clientId, data.runId, data.scheduledFor, estimate],
    );
    return { run, engine, apiKey: apiKey.key, reserved: run.reserved_usd === null ? estimate : Number(run.reserved_usd), reservedAt: new Date() };
  });
  if (!engineCheck) return;
  const { run, engine, apiKey, reserved, reservedAt } = engineCheck;

  const attempt = run.attempts + 1;
  const envelope: RunEnvelope = await engine.execute(
    { runId: data.runId, attempt, promptText: run.text, market: { country: run.market_country, language: run.market_language } },
    { apiKey, fetch: engineFetch(engine.spec.provider), codeVersion: currentCodeVersion() ?? undefined },
  );
  const stored = await blobs().put(data.clientId, "run-attempts", JSON.stringify(envelope), "json");

  await inTenant(scopeOf(data.clientId), async (tx) => {
    const usage = envelope.usage;
    const { rowCount } = await tx.query(
      `insert into raw.run_attempts
         (client_id, run_id, scheduled_for, attempt, envelope_key, envelope_sha256, request_sha256, response_sha256, http_status,
          provider_request_id, provider_response_id, model_requested, model_reported, outcome, retryable, error_code, error_message,
          started_at, completed_at, latency_ms, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens,
          total_tokens, search_calls, cost_usd, price_table_version, code_version)
       values ($1, $2, $3, $4, $5, $6, decode($7, 'hex'), decode($8, 'hex'), $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
               $21, $22, $23, $24, $25, $26, $27, $28, $29, $30)
       on conflict do nothing`,
      [
        data.clientId, data.runId, data.scheduledFor, attempt, stored.key, stored.sha256, envelope.request.bodySha256, envelope.response.bodySha256,
        envelope.response.httpStatus, envelope.providerRequestId, envelope.providerResponseId, envelope.modelRequested, envelope.modelReported,
        envelope.outcome.status, envelope.outcome.retryable, envelope.outcome.errorCode, envelope.outcome.errorMessage?.slice(0, 2000) ?? null,
        envelope.timing.startedAt, envelope.timing.completedAt, envelope.timing.latencyMs,
        usage?.inputTokens ?? null, usage?.cachedInputTokens ?? null, usage?.cacheWriteTokens ?? null, usage?.outputTokens ?? null,
        usage?.reasoningTokens ?? null, usage?.totalTokens ?? null, usage?.searchCalls ?? null,
        envelope.cost?.usd ?? null, envelope.cost?.priceTableVersion ?? null, envelope.codeVersion,
      ],
    );
    // Another delivery of this job recorded the attempt first: it owns the outcome.
    if (!rowCount) return;
    const cost = envelope.cost?.usd ?? 0;
    await settle(tx, data.clientId, reservedAt, reserved, cost);
    await (await entitlements()).recordUsage(tx, {
      kind: "run", clientId: data.clientId, siteId: run.site_id, runId: data.runId, engineId: run.engine_id, costUsd: cost, at: new Date(envelope.timing.completedAt),
    });
    await tx.query(
      `update core.runs set attempts = $4, cost_usd = coalesce(cost_usd, 0) + $5, reserved_usd = null
        where client_id = $1 and run_id = $2 and scheduled_for = $3`,
      [data.clientId, data.runId, data.scheduledFor, attempt, cost],
    );

    const outcome = envelope.outcome;
    if (outcome.status !== "failed") {
      await finishAnswered(tx, data, attempt);
    } else if (outcome.retryable && attempt < MAX_ATTEMPTS) {
      await tx.query("update core.runs set status = 'queued' where client_id = $1 and run_id = $2 and scheduled_for = $3", [
        data.clientId,
        data.runId,
        data.scheduledFor,
      ]);
      const wait = retryDelayMs(attempt, outcome.retryAfterMs);
      await enqueue(tx, "runs.execute", data, { startAfter: Math.ceil(wait / 1000) });
      log.warn(`run ${data.runId} attempt ${attempt}: ${outcome.errorCode}, retrying in ${Math.round(wait / 1000)} s`);
    } else {
      await failRun(tx, data, run, outcome.errorCode ?? "provider_error", outcome.errorMessage ?? "The provider call failed.");
    }
  });
}

/** The prompt is active, on its current wording and market, and its schedule still has this engine and sample. */
async function stillWanted(tx: Tx, clientId: string, run: RunRow): Promise<boolean> {
  const prompt = (await scheduledPrompts(tx, clientId, run.site_id, [run.prompt_id]))[0];
  return (
    !!prompt &&
    prompt.versionId === run.prompt_version_id &&
    prompt.market === run.market_country &&
    prompt.engineIds.includes(run.engine_id) &&
    run.sample_index <= prompt.samples
  );
}

/** Marks the run answered (succeeded or incomplete) by `attempt` and hands it to answers.analyze. */
async function finishAnswered(tx: Tx, data: JobData["runs.execute"], attempt: number) {
  await tx.query(
    `update core.runs r
        set status = a.outcome, completed_at = a.completed_at, started_at = coalesce(r.started_at, a.started_at),
            reserved_usd = null, error_code = null, error_message = null
       from raw.run_attempts a
      where r.client_id = $1 and r.run_id = $2 and r.scheduled_for = $3
        and a.client_id = r.client_id and a.run_id = r.run_id and a.scheduled_for = r.scheduled_for and a.attempt = $4`,
    [data.clientId, data.runId, data.scheduledFor, attempt],
  );
  await enqueue(tx, "answers.analyze", { clientId: data.clientId, runId: data.runId, scheduledFor: data.scheduledFor });
}
