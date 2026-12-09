// AI answers (08): the prompt list, one run, prompt changes: lib/data/answers.ts.
//
//   POST /internal/prompts/report             { userId, siteId, range, compare, platforms } → PromptList       getPrompts
//   POST /internal/runs/get                   { userId, siteId, runId } → Run (404: null)                       getRun
//   POST /internal/prompts/add                { userId, siteId, prompt: PromptInput, runNow? } → Prompt         createPrompt
//   POST /internal/prompts/edit               { userId, siteId, promptId, prompt: PromptInput } → Prompt        updatePrompt
//   POST /internal/prompts/status             { userId, siteId, promptIds, status } → { changed }               setPromptStatus
//   POST /internal/prompts/estimate-run       { userId, siteId, promptIds } → CostEstimate                      estimateRunNow
//   POST /internal/prompts/estimate-schedule  { userId, siteId, prompt: { engineIds, schedule } } → CostEstimate estimateSchedule
//   POST /internal/prompts/run                { userId, siteId, promptIds } → { runs }                          runPromptsNow
//   W5-C:
//   POST /internal/answers/citations          { userId, siteId, range, compare, platforms } → CitationsReport   getCitations
//   POST /internal/answers/competitors        { userId, siteId, range, platforms } → CompetitorsReport          getCompetitors
//   POST /internal/prompts/detail             { userId, siteId, promptId, range, compare, platforms } → PromptDetail (404: null)  getPromptDetail

import { getCitations } from "../answers/citations.ts";
import { getCompetitors } from "../answers/competitors.ts";
import { getPromptDetail } from "../answers/detail.ts";
import { getRun } from "../answers/inspect.ts";
import { addPrompt, editPrompt, estimateRunNow, estimateSchedule, runPrompts, setPromptStatus } from "../answers/prompts.ts";
import { promptReport } from "../answers/report.ts";
import type { Route } from "../http.ts";

export const answerRoutes: Route[] = [
  ["/internal/prompts/report", promptReport],
  ["/internal/runs/get", getRun],
  ["/internal/prompts/add", addPrompt],
  ["/internal/prompts/edit", editPrompt],
  ["/internal/prompts/status", setPromptStatus],
  ["/internal/prompts/estimate-run", estimateRunNow],
  ["/internal/prompts/estimate-schedule", estimateSchedule],
  ["/internal/prompts/run", runPrompts],
  ["/internal/answers/citations", getCitations],
  ["/internal/answers/competitors", getCompetitors],
  ["/internal/prompts/detail", getPromptDetail],
];
