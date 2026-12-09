import "server-only";
import { callServer, ServerError } from "@/lib/server";
import { demo, isDemoSite, nameOf } from "./demo";
import * as fx from "./fixtures/decisions";
import { sitePages } from "./fixtures/sitepages";
import type { Decision, DecisionDetail, DecisionInput, DecisionList, DetectedChange } from "./types";

// Decisions (07): the list with what's waiting for review, one decision with
// its before / after evidence, and logging, editing, deleting and restoring
// (server/src/api/decisions.ts). Detected changes come with robots.txt
// fetching: until then the server finds none. A demo site's answers come
// from the fixtures (./demo.ts).
//
//   getDecisionList        POST /internal/decisions/list               (contract-for-backend §8, uiux 07 §7)
//   getDecision            POST /internal/decisions/detail             (§10 impact)
//   getDetectedChange      POST /internal/detected-changes/get         (07 §2.3)
//   createDecision         POST /internal/decisions/add
//   updateDecision         POST /internal/decisions/update             (each edit is kept in its history)
//   deleteDecision         POST /internal/decisions/delete             (returns it, for Undo)
//   restoreDecision        POST /internal/decisions/restore
//   reviewDetectedChange   POST /internal/detected-changes/review      (dismiss, or back to review)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The server's answer, or null when it says there's no such thing (404). */
async function orNull<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof ServerError && error.status === 404) return null;
    throw error;
  }
}

export async function getDecisionList(userId: string, request: { siteId: string }): Promise<DecisionList> {
  if (!isDemoSite(request.siteId)) return callServer<DecisionList>("/internal/decisions/list", { userId, ...request });
  const ctx = demo(request.siteId);
  return {
    decisions: fx.decisionsOf(ctx).map((d) => {
      const row = fx.decisionRow(ctx, d);
      const assessed = row.evidenceMetric ? fx.assessCached(ctx, d, row.evidenceMetric) : null;
      const rate = row.evidenceMetric === "citation_rate" || row.evidenceMetric === "mention_rate";
      return {
        ...row,
        endAt: d.endAt,
        expected: d.expected,
        createdBy: d.createdBy,
        affectsPlatforms: d.affects.platforms,
        observed: assessed?.observedChange ? { ...assessed.observedChange, rate } : null,
      };
    }),
    toReview: fx.detectedOf(ctx).filter((c) => c.status === "to_review"),
  };
}

export async function getDecision(userId: string, request: { siteId: string; decisionId: string }): Promise<DecisionDetail | null> {
  // A URL segment that isn't a decision id names no decision.
  if (!isDemoSite(request.siteId)) return UUID.test(request.decisionId) ? orNull(callServer<DecisionDetail>("/internal/decisions/detail", { userId, ...request })) : null;
  const ctx = demo(request.siteId);
  const decision = fx.decisionsOf(ctx).find((d) => d.id === request.decisionId);
  if (!decision) return null;
  const assessments = fx.assessedMetrics(decision).map((m) => fx.assessCached(ctx, decision, m));
  const ga4 = ctx.profile.sources.ga4;
  const business = ga4 && ga4.status !== "not_connected" ? fx.assessCached(ctx, decision, "ai_referral_sessions") : null;
  const windows = assessments[0]?.windows;
  // Each named page's crawler requests before and after (a dumbbell per page, 07 §4.2), by the assessment's method.
  let affectedPages: DecisionDetail["affectedPages"] = [];
  const touched = decision.affects.urls.filter((u) => u.startsWith("/"));
  const assessed = assessments.find((a) => a.metric === "crawler_requests" && a.before);
  if (windows && touched.length && assessed) {
    affectedPages = sitePages(ctx.profile)
      .filter((pg) => touched.some((u) => u === pg.path || (u.endsWith("/") && pg.path.startsWith(u))))
      .sort((a, b) => b.crawl - a.crawl)
      .slice(0, 12)
      .map((pg) => ({ pageId: pg.id, path: pg.path, ...fx.windowTotals(ctx, decision, pg.path, assessed.windows), metric: "crawler_requests" as const }));
  }
  const from = windows?.before.from ?? decision.occurredAt.slice(0, 10);
  const to = windows?.after.to ?? ctx.today;
  return {
    decision,
    assessments,
    business,
    affectedPages,
    annotations: fx.timelineOf(ctx).filter((a) => a.at.slice(0, 10) <= to && (a.endAt ?? a.at).slice(0, 10) >= from),
  };
}

export async function getDetectedChange(userId: string, request: { siteId: string; id: string }): Promise<DetectedChange | null> {
  if (!isDemoSite(request.siteId)) return orNull(callServer<DetectedChange | null>("/internal/detected-changes/get", { userId, ...request }));
  return fx.detectedOf(demo(request.siteId)).find((c) => c.id === request.id) ?? null;
}

export async function createDecision(userId: string, request: { siteId: string; decision: DecisionInput }): Promise<Decision> {
  if (!isDemoSite(request.siteId)) return callServer<Decision>("/internal/decisions/add", { userId, ...request });
  return fx.createDecision(demo(request.siteId), request.decision, nameOf(userId));
}

export async function updateDecision(userId: string, request: { siteId: string; decisionId: string; decision: DecisionInput }): Promise<Decision | null> {
  if (!isDemoSite(request.siteId)) return UUID.test(request.decisionId) ? orNull(callServer<Decision>("/internal/decisions/update", { userId, ...request })) : null;
  return fx.updateDecision(demo(request.siteId), request.decisionId, request.decision, nameOf(userId));
}

export async function deleteDecision(userId: string, request: { siteId: string; decisionId: string }): Promise<Decision | null> {
  if (!isDemoSite(request.siteId)) return UUID.test(request.decisionId) ? orNull(callServer<Decision>("/internal/decisions/delete", { userId, ...request })) : null;
  return fx.deleteDecision(demo(request.siteId), request.decisionId);
}

export async function restoreDecision(userId: string, request: { siteId: string; decision: Decision }): Promise<void> {
  if (!isDemoSite(request.siteId)) {
    await callServer("/internal/decisions/restore", { userId, siteId: request.siteId, decisionId: request.decision.id });
    return;
  }
  fx.restoreDecision(demo(request.siteId), request.decision);
}

export async function reviewDetectedChange(userId: string, request: { siteId: string; id: string; status: "dismissed" | "to_review" }): Promise<DetectedChange | null> {
  if (!isDemoSite(request.siteId)) return orNull(callServer<DetectedChange | null>("/internal/detected-changes/review", { userId, ...request }));
  return fx.reviewDetected(demo(request.siteId), request.id, request.status);
}
