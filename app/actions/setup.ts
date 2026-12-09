"use server";

import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createPrompt } from "@/lib/data/answers";
import {
  checkCloudflareToken,
  connectCloudflare,
  createIngestKey,
  createOrganization,
  createSite,
  isHostAvailable,
  isSlugAvailable,
  revokeIngestKey,
  runnableEngines,
  saveBrand,
  verifyInstallation,
} from "@/lib/data/setup";
import type { CloudflareTokenCheck, IngestKey, VerifyResult } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { brandSchema, organizationSchema, siteSchema, tokenSchema, type BrandForm, type OrganizationForm, type SiteForm } from "@/lib/validation";
import { attempt, fieldErrors, signedIn, siteAccess, type ActionResult, type SiteRef } from "./access";

// Onboarding (02 F1–F2), connecting Cloudflare with a pasted API token
// (D19), and the site's server logs (D20, D23: ingest keys and "Verify
// installation"). Tokens and keys go to the server, which checks them and
// keeps them encrypted; the browser only ever gets a token's last four
// characters, and a new key once.

/** What the server refused (a host taken meanwhile, a role that can't) or couldn't finish in time, as the form's message. */
async function refused<R>(body: () => Promise<R>): Promise<R | { ok: false; error: string }> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ServerError && error.status < 500 && error.status !== 401) return { ok: false, error: error.message };
    if (error instanceof ServerError && error.code === "timeout") return { ok: false, error: `${error.message} The site may be slow to answer: try again in a minute.` };
    throw error;
  }
}

export async function checkToken(ref: SiteRef, token: string): Promise<ActionResult<{ check: CloudflareTokenCheck }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    const parsed = tokenSchema.safeParse(token);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
    return refused(async () => ({ ok: true as const, check: await checkCloudflareToken(userId, { siteId: site.id, token: parsed.data }) }));
  });
}

export async function connectZone(ref: SiteRef, token: string, zoneId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    const parsed = tokenSchema.safeParse(token);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
    const result = await connectCloudflare(userId, { siteId: site.id, token: parsed.data, zoneId });
    if (!result.ok) return { ok: false, error: result.message };
    refresh();
    return { ok: true };
  });
}

export async function slugAvailable(slug: string): Promise<boolean> {
  const user = await signedIn();
  return isSlugAvailable(user.id, slug);
}

export async function hostAvailable(host: string): Promise<boolean> {
  const user = await signedIn();
  return isHostAvailable(user.id, host);
}

export async function startOrganization(form: OrganizationForm): Promise<ActionResult> {
  const result = await attempt(async (): Promise<ActionResult<{ slug: string }>> => {
    const user = await signedIn();
    const parsed = organizationSchema.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    const taken = { ok: false as const, error: "That address is taken.", fields: { slug: `${parsed.data.slug} is taken. Try ${parsed.data.slug}-2 or another name.` } };
    if (!(await isSlugAvailable(user.id, parsed.data.slug))) return taken;
    try {
      const org = await createOrganization(user.id, { ...parsed.data, agency: parsed.data.agency === "yes" });
      return { ok: true, slug: org.slug };
    } catch (error) {
      // Someone took it between the check and the save.
      if (error instanceof ServerError && error.code === "slug_taken") return taken;
      throw error;
    }
  });
  if (!result.ok) return result;
  // The shell's switcher and badges come from the layout: re-render it for the new organization.
  revalidatePath("/", "layout");
  redirect(`/${result.slug}/new-site`);
}

export async function addSite(orgSlug: string, agency: boolean, form: SiteForm): Promise<ActionResult<{ host: string }>> {
  return attempt(async () => {
    const user = await signedIn();
    const parsed = siteSchema(agency).safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    const takenMessage = `${parsed.data.domain} is already monitored in AllSight. Ask its owner to invite you, or check the spelling.`;
    if (!(await isHostAvailable(user.id, parsed.data.domain))) return { ok: false, error: "That site is already monitored.", fields: { domain: takenMessage } };
    let site;
    try {
      site = await createSite(user.id, { orgSlug, site: { primaryHost: parsed.data.domain, hosts: parsed.data.extraHosts, timezone: parsed.data.timezone, clientName: parsed.data.clientName || undefined } });
    } catch (error) {
      if (error instanceof ServerError && error.code === "host_taken") return { ok: false, error: "That site is already monitored.", fields: { domain: error.message } };
      if (error instanceof ServerError && error.status < 500) return { ok: false, error: error.message };
      throw error;
    }
    if (!site) return { ok: false, error: "Only the organization's owners and admins can add websites. Ask one of them, or create your own organization." };
    revalidatePath("/", "layout");
    return { ok: true, host: site.primaryHost };
  });
}

export async function finishBrand(ref: SiteRef, form: BrandForm, market: { country: string; language: string }): Promise<ActionResult> {
  const result = await attempt(async (): Promise<ActionResult> => {
    const { userId, site } = await siteAccess(ref);
    const parsed = brandSchema.safeParse(form);
    if (!parsed.success) return { ok: false, error: "Some fields need a look.", fields: fieldErrors(parsed.error.issues) };
    const saved = await refused(async () => {
      await saveBrand(userId, { siteId: site.id, brand: { brands: [...new Set(parsed.data.brands)], competitors: parsed.data.competitors } });
      return { ok: true as const };
    });
    if (!saved.ok) return saved;
    // The engines AllSight can run for this site now; the others are shown greyed with why (D3).
    const engineIds = (await runnableEngines(userId, site.id)).map((e) => e.id);
    for (const text of parsed.data.prompts) {
      await createPrompt(userId, {
        siteId: site.id,
        prompt: { text, groupId: null, tags: [], engineIds, market, schedule: { cadence: "daily", samplesPerSlot: 3 } },
        runNow: true,
      });
    }
    return { ok: true };
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  redirect(`/${ref.org}/${ref.host}`);
}

// ---- Server logs (D20, D23) ----

export async function newIngestKey(ref: SiteRef, label: string): Promise<ActionResult<{ key: IngestKey; secret: string }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    const name = label.trim();
    if (name.length > 100) return { ok: false, error: "Keep the label under 100 characters." };
    return refused(async () => {
      const created = await createIngestKey(userId, { siteId: site.id, label: name || undefined });
      refresh();
      return { ok: true as const, ...created };
    });
  });
}

export async function revokeKey(ref: SiteRef, keyId: string): Promise<ActionResult> {
  return attempt(async () => {
    const { userId } = await siteAccess(ref);
    return refused(async () => {
      await revokeIngestKey(userId, { keyId });
      refresh();
      return { ok: true as const };
    });
  });
}

export async function verifyCollector(ref: SiteRef, collector: "bd-widget" | "allsight-next"): Promise<ActionResult<{ result: VerifyResult }>> {
  return attempt(async () => {
    const { userId, site } = await siteAccess(ref);
    return refused(async () => {
      const result = await verifyInstallation(userId, { siteId: site.id, collector });
      refresh();
      return { ok: true as const, result };
    });
  });
}
