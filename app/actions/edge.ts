"use server";

import { refresh } from "next/cache";
import {
  applyEdgeChange,
  disableEdgeActions,
  dismissEdgeRequest,
  enableEdgeActions,
  previewEdgeChange,
  refreshEdge,
  requestEdgeChange,
  verifyEdgeAction,
} from "@/lib/data/actions";
import type { ActionPreview, EdgeChange, EdgeEffect, EdgeScope, IntegrationAction, SiteEdge } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { attempt, siteAccess, type ActionResult, type SiteRef } from "./access";

// Allow / block AI crawlers through Cloudflare (D15). Owners and admins turn
// it on, preview, apply, undo and dismiss; everyone else asks (the server
// checks every role again). Each change refreshes the page, so the access
// display and the decision rail show it.

/** What the server or Cloudflare refused (a stale preview, a missing permission, Cloudflare down) as the dialog's message. */
async function refused<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status !== 401 && (error.status < 500 || error.status === 502)) return { ok: false, error: error.message };
    throw error;
  }
}

export async function previewEdge(ref: SiteRef, change: EdgeChange): Promise<ActionResult<{ preview: ActionPreview }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => ({ ok: true as const, preview: await previewEdgeChange(userId, { siteId: site.id, change }) }));
  });
}

export async function applyEdge(
  ref: SiteRef,
  input: { change: EdgeChange; hash: string; idempotencyKey: string; note?: string; requestId?: string },
): Promise<ActionResult<{ action: IntegrationAction }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    if (input.note && input.note.length > 1000) return { ok: false, error: "Keep the note under 1,000 characters." };
    return refused(async () => {
      const action = await applyEdgeChange(userId, { siteId: site.id, ...input, note: input.note?.trim() || undefined });
      refresh();
      return { ok: true as const, action };
    });
  });
}

export async function requestEdge(ref: SiteRef, change: { crawlerId: string; effect: EdgeEffect; scope: EdgeScope }, note: string): Promise<ActionResult<{ action: IntegrationAction }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref, false);
    if (note.length > 1000) return { ok: false, error: "Keep the note under 1,000 characters." };
    return refused(async () => {
      const action = await requestEdgeChange(userId, { siteId: site.id, change, note: note.trim() || undefined });
      refresh();
      return { ok: true as const, action };
    });
  });
}

export async function setEdgeActions(ref: SiteRef, on: boolean): Promise<ActionResult<{ edge: SiteEdge }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      const edge = on ? await enableEdgeActions(userId, { siteId: site.id }) : await disableEdgeActions(userId, { siteId: site.id });
      refresh();
      return { ok: true as const, edge };
    });
  });
}

export async function refreshEdgeRules(ref: SiteRef): Promise<ActionResult<{ edge: SiteEdge }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      const edge = await refreshEdge(userId, { siteId: site.id });
      refresh();
      return { ok: true as const, edge };
    });
  });
}

export async function verifyEdge(ref: SiteRef, actionId: string): Promise<ActionResult<{ action: IntegrationAction }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      const action = await verifyEdgeAction(userId, { siteId: site.id, actionId });
      refresh();
      return { ok: true as const, action };
    });
  });
}

export async function dismissEdge(ref: SiteRef, actionId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      await dismissEdgeRequest(userId, { siteId: site.id, actionId });
      refresh();
      return { ok: true as const };
    });
  });
}
