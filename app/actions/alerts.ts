"use server";

import { refresh } from "next/cache";
import { getScope } from "@/lib/data";
import { markAlertsRead } from "@/lib/data/portfolio";
import { attempt, signedIn, type ActionResult } from "./access";

// The alerts inbox (04 B4): marking alerts read is each user's own state, so
// every role may do it, a client's own users included.

export async function markRead(orgSlug: string, request: { alertIds: string[] } | { all: true }): Promise<ActionResult<{ marked: number }>> {
  return attempt(async () => {
    const user = await signedIn();
    const org = (await getScope(user.id)).organizations.find((o) => o.slug === orgSlug);
    if (!org) return { ok: false, error: "This organization doesn't exist, or you don't have access to it." };
    const marked = await markAlertsRead(user.id, { organizationId: org.id, ...request });
    refresh();
    return { ok: true, marked };
  });
}
