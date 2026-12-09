import "server-only";
import { callServer } from "@/lib/server";
import type { AlertInbox, AlertState, Portfolio } from "./types";

// The organization's pages (W5-B): the portfolio (05 §2.4, 04 B1) and the
// alerts inbox (04 B4). The alerts are what the worker's alerts.evaluate
// recorded from each site's "Needs attention" rules; reads are marked per
// user. Demo organizations (DEMO_DATA=1, ids that aren't uuids) have neither:
// these answer null for them, and their pages list the demo sites instead.
//
//   getPortfolio     POST /internal/portfolio      { organizationId } → Portfolio
//   getAlerts        POST /internal/alerts/list    { organizationId, state, siteId?, unreadOnly? } → AlertInbox
//   markAlertsRead   POST /internal/alerts/read    { organizationId, alertIds | all } → { marked }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getPortfolio(userId: string, organizationId: string): Promise<Portfolio | null> {
  if (!UUID.test(organizationId)) return null;
  return callServer<Portfolio>("/internal/portfolio", { userId, organizationId });
}

export async function getAlerts(
  userId: string,
  request: { organizationId: string; state: AlertState; siteId?: string; unreadOnly?: boolean },
): Promise<AlertInbox | null> {
  if (!UUID.test(request.organizationId)) return null;
  return callServer<AlertInbox>("/internal/alerts/list", {
    userId,
    organizationId: request.organizationId,
    state: request.state,
    ...(request.siteId ? { siteId: request.siteId } : {}),
    ...(request.unreadOnly ? { unreadOnly: true } : {}),
  });
}

export async function markAlertsRead(userId: string, request: { organizationId: string; alertIds?: string[]; all?: boolean }): Promise<number> {
  if (!UUID.test(request.organizationId)) return 0;
  const body = request.all ? { all: true } : { alertIds: request.alertIds ?? [] };
  return (await callServer<{ marked: number }>("/internal/alerts/read", { userId, organizationId: request.organizationId, ...body })).marked;
}
