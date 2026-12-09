import "server-only";
import type { IsoDate } from "@/lib/dates";
import { callServer, ServerError } from "@/lib/server";
import { demo, isDemoSite, nameOf } from "./demo";
import * as fx from "./fixtures/answers";
import * as fxr from "./fixtures/answer-reports";
import type { CitationsReport, CompetitorsReport, CostEstimate, PlatformId, Prompt, PromptDetail, PromptInput, PromptList, PromptStatus, Run } from "./types";

// AI answers (08): the prompt list (results and management in one), one run
// for the response inspector, and changes to prompts. Answered by the server
// (server/src/api/answers.ts); a demo site's by the fixtures.
//
//   getPrompts         POST /internal/prompts/report             (contract-for-backend §6 "AI answers → Prompts")
//   getRun             POST /internal/runs/get                   (§6 "Response inspector")
//   createPrompt       POST /internal/prompts/add                (§8)
//   updatePrompt       POST /internal/prompts/edit               (§8: a text change is a new version)
//   setPromptStatus    POST /internal/prompts/status             (§8 bulk pause / resume / archive)
//   estimateRunNow     POST /internal/prompts/estimate-run       (§8 "Run now": cost before running)
//   estimateSchedule   POST /internal/prompts/estimate-schedule  (08 §3.1 cost and precision)
//   runPromptsNow      POST /internal/prompts/run                (§8, §14: returns at once; runs land in seconds)
//   W5-C:
//   getCitations       POST /internal/answers/citations          (04 C11: own pages and other domains cited, by engine, over time)
//   getCompetitors     POST /internal/answers/competitors        (04 C12: share of voice, mention rates by competitor and engine)
//   getPromptDetail    POST /internal/prompts/detail             (08 §7: one prompt's results, runs, competitors, citations, history)

/** The server's answer, or null when it says the thing doesn't exist (or isn't this user's). */
async function orNull<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof ServerError && error.status === 404) return null;
    throw error;
  }
}

export async function getPrompts(
  userId: string,
  request: { siteId: string; range: { from: IsoDate; to: IsoDate }; compare: { from: IsoDate; to: IsoDate } | null; platforms: PlatformId[] | null },
): Promise<PromptList> {
  if (!isDemoSite(request.siteId)) return callServer<PromptList>("/internal/prompts/report", { userId, ...request });
  return fx.promptList(demo(request.siteId), request.range, request.compare, request.platforms);
}

export async function getRun(userId: string, request: { siteId: string; runId: string }): Promise<Run | null> {
  if (!isDemoSite(request.siteId)) {
    // Run ids are uuids; anything else (a demo run's id in a stale link) isn't one.
    if (!/^[0-9a-f-]{36}$/i.test(request.runId)) return null;
    return orNull(callServer<Run>("/internal/runs/get", { userId, ...request }));
  }
  return fx.runDetail(demo(request.siteId), request.runId);
}

function strip(record: ReturnType<typeof fx.createPrompt>): Prompt {
  const { gen, inactive, runOnCreate, ...prompt } = record;
  void gen;
  void inactive;
  void runOnCreate;
  return prompt;
}

export async function createPrompt(userId: string, request: { siteId: string; prompt: PromptInput; runNow: boolean }): Promise<Prompt> {
  if (!isDemoSite(request.siteId)) return callServer<Prompt>("/internal/prompts/add", { userId, ...request });
  return strip(fx.createPrompt(demo(request.siteId), request.prompt, nameOf(userId), request.runNow));
}

export async function updatePrompt(userId: string, request: { siteId: string; promptId: string; prompt: PromptInput }): Promise<Prompt | null> {
  if (!isDemoSite(request.siteId)) return orNull(callServer<Prompt>("/internal/prompts/edit", { userId, ...request }));
  const record = fx.updatePrompt(demo(request.siteId), request.promptId, request.prompt, nameOf(userId));
  return record ? strip(record) : null;
}

export async function setPromptStatus(userId: string, request: { siteId: string; promptIds: string[]; status: PromptStatus }): Promise<{ changed: number }> {
  if (!isDemoSite(request.siteId)) return callServer<{ changed: number }>("/internal/prompts/status", { userId, ...request });
  return { changed: fx.setPromptStatus(demo(request.siteId), request.promptIds, request.status) };
}

export async function estimateRunNow(userId: string, request: { siteId: string; promptIds: string[] }): Promise<CostEstimate> {
  if (!isDemoSite(request.siteId)) return callServer<CostEstimate>("/internal/prompts/estimate-run", { userId, ...request });
  return fx.estimateRunNow(demo(request.siteId), request.promptIds);
}

export async function estimateSchedule(userId: string, request: { siteId: string; prompt: Pick<PromptInput, "engineIds" | "schedule"> }): Promise<CostEstimate> {
  if (!isDemoSite(request.siteId)) return callServer<CostEstimate>("/internal/prompts/estimate-schedule", { userId, ...request });
  return fx.estimateSchedule(demo(request.siteId), request.prompt);
}

export async function runPromptsNow(userId: string, request: { siteId: string; promptIds: string[] }): Promise<{ runs: number }> {
  if (!isDemoSite(request.siteId)) return callServer<{ runs: number }>("/internal/prompts/run", { userId, ...request });
  return { runs: fx.runNow(demo(request.siteId), request.promptIds) };
}

// ---- W5-C: Citations, Competitors, the prompt detail ----

type ReportRequest = { siteId: string; range: { from: IsoDate; to: IsoDate }; compare: { from: IsoDate; to: IsoDate } | null; platforms: PlatformId[] | null };

export async function getCitations(userId: string, request: ReportRequest): Promise<CitationsReport> {
  if (!isDemoSite(request.siteId)) return callServer<CitationsReport>("/internal/answers/citations", { userId, ...request });
  return fxr.citationsReport(demo(request.siteId), request.range, request.platforms);
}

export async function getCompetitors(userId: string, request: Omit<ReportRequest, "compare">): Promise<CompetitorsReport> {
  if (!isDemoSite(request.siteId)) return callServer<CompetitorsReport>("/internal/answers/competitors", { userId, ...request });
  return fxr.competitorsReport(demo(request.siteId), request.range, request.platforms);
}

export async function getPromptDetail(userId: string, request: ReportRequest & { promptId: string }): Promise<PromptDetail | null> {
  if (!isDemoSite(request.siteId)) {
    // Prompt ids are uuids; anything else (a demo prompt's id in a stale link) isn't one.
    if (!/^[0-9a-f-]{36}$/i.test(request.promptId)) return null;
    return orNull(callServer<PromptDetail>("/internal/prompts/detail", { userId, ...request }));
  }
  return fxr.promptDetail(demo(request.siteId), request.promptId, request.range, request.compare, request.platforms);
}
