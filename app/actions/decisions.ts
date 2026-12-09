"use server";

import { refresh } from "next/cache";
import { instantIn, todayIn } from "@/lib/dates";
import { getPrompts } from "@/lib/data/answers";
import { createDecision, deleteDecision, restoreDecision, reviewDetectedChange, updateDecision } from "@/lib/data/decisions";
import type { Decision, DecisionInput } from "@/lib/data/types";
import { decisionSchema, type DecisionForm } from "@/lib/validation";
import { attempt, fieldErrors, siteAccess, type ActionResult, type SiteRef } from "./access";

// Logging, editing and deleting decisions (07 §2), and reviewing detected
// changes (07 §2.3). Each one refreshes the page, so the rail and lists show it.

export async function saveDecision(
  ref: SiteRef,
  form: DecisionForm,
  options: { decisionId?: string; detectedChangeId?: string } = {},
): Promise<ActionResult<{ decision: Decision }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    const parsed = decisionSchema(todayIn(site.timezone)).safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    const v = parsed.data;
    const input: DecisionInput = {
      title: v.title,
      occurredAt: instantIn(v.date, v.time, site.timezone).toISOString(),
      endAt: v.endDate ? instantIn(v.endDate, "23:59", site.timezone).toISOString() : undefined,
      category: v.category,
      status: v.status,
      affects: { urls: [...new Set(v.urls)], prompts: [...new Set(v.prompts)], platforms: [...new Set(v.platforms)] },
      description: v.description.trim() || undefined,
      expected: v.expectedMetric ? { metric: v.expectedMetric, direction: v.expectedDirection, horizonDays: v.horizonDays } : undefined,
      notes: v.notes.trim() || undefined,
      detectedChangeId: options.detectedChangeId,
    };
    const decision = options.decisionId
      ? await updateDecision(userId, { siteId: site.id, decisionId: options.decisionId, decision: input })
      : await createDecision(userId, { siteId: site.id, decision: input });
    if (!decision) return { ok: false, error: "That decision no longer exists. It may have been deleted." };
    refresh();
    return { ok: true, decision };
  });
}

export async function removeDecision(ref: SiteRef, decisionId: string): Promise<ActionResult<{ decision: Decision }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    const decision = await deleteDecision(userId, { siteId: site.id, decisionId });
    if (!decision) return { ok: false, error: "That decision no longer exists." };
    refresh();
    return { ok: true, decision };
  });
}

export async function undoRemoveDecision(ref: SiteRef, decision: Decision): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    await restoreDecision(userId, { siteId: site.id, decision });
    refresh();
    return { ok: true };
  });
}

export async function reviewChange(ref: SiteRef, id: string, status: "dismissed" | "to_review"): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    const change = await reviewDetectedChange(userId, { siteId: site.id, id, status });
    if (!change) return { ok: false, error: "That detected change no longer exists." };
    refresh();
    return { ok: true };
  });
}

/** The site's prompts, for the "affects" picker. */
export async function promptOptions(ref: SiteRef): Promise<{ id: string; text: string }[]> {
  const { userId, site } = await siteAccess(ref, false);
  const today = todayIn(site.timezone);
  const list = await getPrompts(userId, { siteId: site.id, range: { from: today, to: today }, compare: null, platforms: [] });
  return list.prompts.filter((p) => p.status !== "archived").map((p) => ({ id: p.id, text: p.text }));
}
