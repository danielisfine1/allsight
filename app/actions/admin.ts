"use server";

import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { getScope } from "@/lib/data";
import * as admin from "@/lib/data/admin";
import type { Invitation, InvitationCreated, OrgRole, Role, SiteMarket, TrackedEntityInput } from "@/lib/data/types";
import { INVITE_HEADER } from "@/lib/invite-gate";
import { ServerError } from "@/lib/server";
import { ActionError, attempt, fieldErrors, signedIn, siteAccess, type ActionResult, type SiteRef } from "./access";

// Organization and site administration (W5-A): every action checks the
// session and finds the organization or site in the user's own scope; the
// server then checks the role (owners and admins manage, specialists edit a
// site's brand, markets and page groups) and says why it refuses, which the
// forms show as is.

async function orgAccess(orgSlug: string) {
  const user = await signedIn();
  const org = (await getScope(user.id)).organizations.find((o) => o.slug === orgSlug);
  if (!org || admin.isDemoOrganization(org.id)) throw new ActionError("This organization doesn't exist, or you don't have access to it.");
  return { userId: user.id, org };
}

/** A refusal the server explained (a role that can't, a conflict, a bad value) becomes the form's message. */
async function explained<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status < 500 && error.status !== 401) return { ok: false, error: error.message };
    throw error;
  }
}

function done<T extends object>(value: T = {} as T): { ok: true } & T {
  refresh();
  return { ok: true, ...value };
}

// ---- Organization settings ----

const orgForm = z.object({
  name: z.string().trim().min(1, "Give the organization a name.").max(200, "Use 200 characters or fewer."),
  defaultTimezone: z.string().min(1),
  managesClients: z.boolean(),
});

export async function saveOrganization(orgSlug: string, form: z.input<typeof orgForm>): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, org } = await orgAccess(orgSlug);
    const parsed = orgForm.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    return explained(async () => {
      await admin.saveOrgSettings(userId, org.id, parsed.data);
      // The switcher and sidebar show the name and the client layer.
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

// ---- Members and invitations ----

const ROLES: Role[] = ["owner", "admin", "specialist", "viewer", "client_viewer"];

const inviteForm = z.object({
  email: z.string().trim().toLowerCase().email("Enter an email address, such as ana@example.com."),
  role: z.enum(ROLES as [Role, ...Role[]]),
  clientIds: z.array(z.string()).max(200),
});

export async function invite(orgSlug: string, form: z.input<typeof inviteForm>): Promise<ActionResult<InvitationCreated>> {
  return attempt(async () => {
    const { userId, org } = await orgAccess(orgSlug);
    const parsed = inviteForm.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    if (parsed.data.role === "client_viewer" && !parsed.data.clientIds.length) {
      return { ok: false, error: "Pick the clients they may see.", fields: { clientIds: "A client viewer sees only the clients you pick." } };
    }
    return explained(async () => done(await admin.inviteMember(userId, org.id, parsed.data)));
  });
}

export async function revokeInvite(orgSlug: string, invitationId: string): Promise<ActionResult<{ invitation: Invitation }>> {
  return attempt(async () => {
    const { userId, org } = await orgAccess(orgSlug);
    return explained(async () => done({ invitation: await admin.revokeInvitation(userId, org.id, invitationId) }));
  });
}

export async function changeRole(orgSlug: string, memberUserId: string, role: OrgRole, clientIds: string[]): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, org } = await orgAccess(orgSlug);
    return explained(async () => {
      await admin.updateMember(userId, org.id, memberUserId, { role, ...(clientIds.length ? { clientIds } : {}) });
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

export async function removeFromOrganization(orgSlug: string, memberUserId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, org } = await orgAccess(orgSlug);
    return explained(async () => {
      await admin.removeMember(userId, org.id, memberUserId);
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

// ---- Accepting an invitation (/invite/[token]) ----

export async function acceptInvite(token: string): Promise<ActionResult> {
  const result = await attempt(async (): Promise<ActionResult<{ slug: string }>> => {
    const user = await signedIn();
    return explained(async () => ({ ok: true as const, slug: (await admin.acceptInvitation(user.id, token)).organizationSlug }));
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  redirect(`/${result.slug}`);
}

const signUpForm = z.object({
  name: z.string().trim().min(1, "Your name, as colleagues know it.").max(200),
  password: z.string().min(8, "Use at least 8 characters.").max(128, "Use 128 characters or fewer."),
});

/**
 * Creates the account an invitation was sent to and accepts it. Sign-up
 * through Better Auth, with the token in a header so it passes the gate when
 * sign-up is closed (lib/invite-gate.ts); the email is the invitation's.
 */
export async function signUpAndAccept(token: string, form: z.input<typeof signUpForm>): Promise<ActionResult> {
  const result = await attempt(async (): Promise<ActionResult<{ slug: string }>> => {
    const parsed = signUpForm.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    const invitation = await admin.getInvitation(token);
    if (!invitation || invitation.status !== "pending") return { ok: false, error: "This invitation can't be used any more. Ask for a new one." };
    if (invitation.accountExists) return { ok: false, error: `There is already an account for ${invitation.email}. Sign in to accept.` };
    const incoming = new Headers(await headers());
    incoming.set(INVITE_HEADER, token);
    let userId: string;
    try {
      const created = await auth.api.signUpEmail({ body: { name: parsed.data.name, email: invitation.email, password: parsed.data.password }, headers: incoming });
      userId = created.user.id;
    } catch (error) {
      return { ok: false, error: error instanceof Error && error.message ? error.message : "That didn't work. Try again." };
    }
    return explained(async () => ({ ok: true as const, slug: (await admin.acceptInvitation(userId, token)).organizationSlug }));
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  redirect(`/${result.slug}`);
}

// ---- Clients ----

const clientName = z.string().trim().min(1, "Give the client a name.").max(200, "Use 200 characters or fewer.");

export async function newClient(orgSlug: string, name: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, org } = await orgAccess(orgSlug);
    const parsed = clientName.safeParse(name);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]!.message, fields: { name: parsed.error.issues[0]!.message } };
    return explained(async () => {
      await admin.addClient(userId, org.id, parsed.data);
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

export async function renameClientAction(orgSlug: string, clientId: string, name: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId } = await orgAccess(orgSlug);
    const parsed = clientName.safeParse(name);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]!.message };
    return explained(async () => {
      await admin.renameClient(userId, clientId, parsed.data);
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

export async function archiveClientAction(orgSlug: string, clientId: string, archive: boolean): Promise<ActionResult> {
  return attempt(async () => {
    const { userId } = await orgAccess(orgSlug);
    return explained(async () => {
      await (archive ? admin.archiveClient(userId, clientId) : admin.restoreClient(userId, clientId));
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

export async function clientAccess(orgSlug: string, clientId: string, memberUserId: string, grant: boolean): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, org } = await orgAccess(orgSlug);
    return explained(async () => done(await admin.setClientAccess(userId, { organizationId: org.id, clientId, memberUserId, grant })));
  });
}

export async function moveSiteAction(orgSlug: string, siteId: string, clientId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId } = await orgAccess(orgSlug);
    return explained(async () => {
      await admin.moveSite(userId, siteId, clientId);
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

// ---- Usage & cost ----

export async function setCap(orgSlug: string, clientId: string, capUsd: number | null): Promise<ActionResult> {
  return attempt(async () => {
    const { userId } = await orgAccess(orgSlug);
    if (capUsd !== null && (!Number.isFinite(capUsd) || capUsd < 0 || capUsd > 100_000)) return { ok: false, error: "Enter a cap from $0 to $100,000." };
    return explained(async () => done(await admin.setClientCap(userId, clientId, capUsd)));
  });
}

// ---- Site settings ----

async function siteWrite(ref: SiteRef) {
  const { userId, site } = await siteAccess(ref);
  return { userId, siteId: site.id };
}

const siteForm = z.object({ name: z.string().trim().min(1, "Give the site a name.").max(200, "Use 200 characters or fewer."), timezone: z.string().min(1) });

export async function saveSite(ref: SiteRef, form: z.input<typeof siteForm>): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, siteId } = await siteWrite(ref);
    const parsed = siteForm.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    return explained(async () => {
      await admin.saveSiteGeneral(userId, siteId, parsed.data);
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

export async function addSiteHost(ref: SiteRef, host: string, mergeIntoPrimary: boolean): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, siteId } = await siteWrite(ref);
    if (!host.trim()) return { ok: false, error: "Enter a host name, such as blog.example.com." };
    return explained(async () => {
      await admin.addHost(userId, siteId, host.trim(), mergeIntoPrimary);
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

export async function archiveSiteHost(ref: SiteRef, host: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, siteId } = await siteWrite(ref);
    return explained(async () => {
      await admin.archiveHost(userId, siteId, host);
      revalidatePath("/", "layout");
      return { ok: true as const };
    });
  });
}

/** Makes another host primary: the site's address in AllSight changes with it, so this sends the browser there. */
export async function makePrimary(ref: SiteRef, host: string): Promise<ActionResult<{ rekeyed: number }>> {
  const result = await attempt(async (): Promise<ActionResult<{ rekeyed: number; primaryHost: string }>> => {
    const { userId, siteId } = await siteWrite(ref);
    return explained(async () => {
      const changed = await admin.makePrimaryHost(userId, siteId, host);
      const primary = changed.settings.hosts.find((h) => h.isPrimary)!.host;
      return { ok: true as const, rekeyed: changed.rekeyed, primaryHost: primary };
    });
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  redirect(`/${ref.org}/${result.primaryHost}/settings?primary=${result.rekeyed}`);
}

export async function saveSiteMarkets(ref: SiteRef, markets: SiteMarket[]): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, siteId } = await siteWrite(ref);
    return explained(async () => done(await admin.saveMarkets(userId, siteId, markets).then(() => ({}))));
  });
}

export async function savePageGroupAction(ref: SiteRef, group: { id?: string; name: string; prefixes: string[] }): Promise<ActionResult> {
  return attempt(async (): Promise<ActionResult> => {
    const { userId, siteId } = await siteWrite(ref);
    const name = group.name.trim();
    const prefixes = group.prefixes.map((p) => p.trim()).filter(Boolean);
    if (!name) return { ok: false, error: "Name the group.", fields: { name: "Name the group, such as Blog." } };
    if (!prefixes.length) return { ok: false, error: "Add at least one path.", fields: { prefixes: "Add a path such as /blog." } };
    return explained(async () => done(await admin.savePageGroup(userId, siteId, { ...(group.id ? { id: group.id } : {}), name, prefixes }).then(() => ({}))));
  });
}

export async function archivePageGroupAction(ref: SiteRef, pageGroupId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, siteId } = await siteWrite(ref);
    return explained(async () => done(await admin.archivePageGroup(userId, siteId, pageGroupId).then(() => ({}))));
  });
}

export async function saveBrandAction(ref: SiteRef, profile: { brands: TrackedEntityInput[]; competitors: TrackedEntityInput[] }): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, siteId } = await siteWrite(ref);
    const clean = (list: TrackedEntityInput[]) =>
      list
        .map((e) => ({ name: e.name.trim(), aliases: e.aliases.filter((a) => a.text.trim()).map((a) => ({ ...a, text: a.text.trim() })), domains: e.domains.map((d) => d.trim()).filter(Boolean) }))
        .filter((e) => e.name);
    const brands = clean(profile.brands);
    if (!brands.length) return { ok: false, error: "Keep at least one brand name: answers are matched against it." };
    return explained(async () => done(await admin.saveBrandProfile(userId, siteId, { brands, competitors: clean(profile.competitors) }).then(() => ({}))));
  });
}
