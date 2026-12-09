"use server";

import { refresh } from "next/cache";
import { createPrompt, estimateRunNow, estimateSchedule, runPromptsNow, setPromptStatus, updatePrompt } from "@/lib/data/answers";
import type { CostEstimate, Prompt, PromptInput, PromptStatus } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { promptSchema, type PromptForm } from "@/lib/validation";
import { attempt, fieldErrors, siteAccess, type ActionResult, type SiteRef } from "./access";

// Prompts (08 §3–§5): create (and run now), edit (a wording change is a new
// version), pause / resume / archive, run now after seeing what it costs.
// What the server refuses with a reason (an engine it can't run, the
// active-prompt limit, the budget) comes back as the form's message.

async function explained<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && (error.status === 400 || error.status === 409)) return { ok: false, error: error.message };
    throw error;
  }
}

function toInput(v: ReturnType<typeof promptSchema.parse>): PromptInput {
  return {
    text: v.text,
    groupId: v.groupId || null,
    tags: [...new Set(v.tags.split(",").map((t) => t.trim()).filter(Boolean))],
    engineIds: v.engineIds,
    market: { country: v.country, language: v.language },
    schedule: { cadence: v.cadence, samplesPerSlot: v.samplesPerSlot, weekday: v.weekday, importance: v.importance },
  };
}

export async function savePrompt(ref: SiteRef, form: PromptForm, options: { promptId?: string; runNow?: boolean } = {}): Promise<ActionResult<{ prompt: Prompt }>> {
  return attempt(() => explained(async () => {
    const { userId, site } = await siteAccess(ref);
    const parsed = promptSchema.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    const input = toInput(parsed.data);
    const prompt = options.promptId
      ? await updatePrompt(userId, { siteId: site.id, promptId: options.promptId, prompt: input })
      : await createPrompt(userId, { siteId: site.id, prompt: input, runNow: options.runNow ?? false });
    if (!prompt) return { ok: false, error: "That prompt no longer exists." };
    refresh();
    return { ok: true, prompt };
  }));
}

export async function changePromptStatus(ref: SiteRef, promptIds: string[], status: PromptStatus): Promise<ActionResult<{ changed: number }>> {
  return attempt(() => explained(async () => {
    const { userId, site } = await siteAccess(ref);
    const result = await setPromptStatus(userId, { siteId: site.id, promptIds, status });
    refresh();
    return { ok: true, ...result };
  }));
}

export async function estimateRun(ref: SiteRef, promptIds: string[]): Promise<ActionResult<{ estimate: CostEstimate }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return { ok: true, estimate: await estimateRunNow(userId, { siteId: site.id, promptIds }) };
  });
}

export async function runNow(ref: SiteRef, promptIds: string[]): Promise<ActionResult<{ runs: number }>> {
  return attempt(() => explained(async () => {
    const { userId, site } = await siteAccess(ref);
    const estimate = await estimateRunNow(userId, { siteId: site.id, promptIds });
    if (estimate.usd > estimate.budgetLeftUsd) return { ok: false, error: `That costs about $${estimate.usd.toFixed(2)} and $${estimate.budgetLeftUsd.toFixed(2)} of this month's budget is left. Run fewer prompts, or raise the budget.` };
    const result = await runPromptsNow(userId, { siteId: site.id, promptIds });
    refresh();
    return { ok: true, ...result };
  }));
}

export async function estimatePrompt(ref: SiteRef, engineIds: string[], cadence: "daily" | "weekly", samplesPerSlot: number): Promise<CostEstimate | null> {
  try {
    const { userId, site } = await siteAccess(ref, false);
    return await estimateSchedule(userId, { siteId: site.id, prompt: { engineIds, schedule: { cadence, samplesPerSlot } } });
  } catch {
    return null;
  }
}
