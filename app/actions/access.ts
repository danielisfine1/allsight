import "server-only";
import { getSession } from "@/lib/auth";
import { findSite, getScope, identify } from "@/lib/data";
import type { Client, Organization, Site } from "@/lib/data/types";

// Every server action checks the session and the site itself (actions are
// reachable by direct POST, Next's data-security guide); writes also need a
// role that may change things (contract §5).

export type SiteRef = { org: string; host: string };

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; fields?: Record<string, string> };

export class ActionError extends Error {}

export async function signedIn() {
  const session = await getSession();
  if (!session) throw new ActionError("Your session ended. Sign in again, then retry.");
  identify(session.user.id, session.user.name);
  return session.user;
}

export async function siteAccess(ref: SiteRef, write = true): Promise<{ userId: string; org: Organization; client: Client; site: Site; base: string }> {
  const user = await signedIn();
  const found = findSite(await getScope(user.id), ref.org, ref.host);
  if (!found) throw new ActionError("This site doesn't exist, or you don't have access to it.");
  if (write && (found.org.role === "viewer" || found.org.role === "client_viewer")) throw new ActionError("Your role can view this site but not change it. Ask an admin.");
  return { userId: user.id, ...found, base: `/${found.org.slug}/${found.site.primaryHost}` };
}

/** Runs an action body and turns expected failures into a message for the form. */
export async function attempt<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ActionError) return { ok: false, error: error.message };
    throw error;
  }
}

/** Zod issues as one message per field path ("prompts.1"). */
export function fieldErrors(issues: { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) out[issue.path.map(String).join(".")] ??= issue.message;
  return out;
}
