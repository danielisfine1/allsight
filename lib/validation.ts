// What every form accepts, shared by the client (real-time messages) and the
// server actions (the same rules, enforced). Messages say what to do, not
// just what's wrong (09 §4 copy rules; WCAG 3.3.1, 3.3.3).

import { z } from "zod";
import type { IsoDate } from "./dates";
import { DECISION_CATEGORIES, METRICS, PLATFORM_IDS } from "./data/catalog";
import type { DecisionCategory, MetricId, PlatformId } from "./data/types";

const CATEGORIES = Object.keys(DECISION_CATEGORIES) as [DecisionCategory, ...DecisionCategory[]];
const EXPECTABLE: MetricId[] = ["crawler_requests", "crawler_urls_unique", "citation_rate", "mention_rate", "ai_referral_sessions"];

/** A hostname as typed: drops the scheme, path, port, a trailing dot and "www." (www and the apex are one site, contract §4a). */
export function normalizeHost(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
}

const HOST = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function isHost(value: string): boolean {
  return HOST.test(value);
}

// ---- decisions (07 §2.2) ----

export function decisionSchema(today: IsoDate) {
  return z
    .object({
      title: z
        .string()
        .trim()
        .min(3, "Say what changed in a few words, e.g. “Added FAQ schema to /pricing”.")
        .max(140, "Keep it under 140 characters; put the details in the description."),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the day the change went live."),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time, like 10:30."),
      category: z.enum(CATEGORIES, { error: "Pick a category, so the charts it's about mark it." }),
      status: z.enum(["planned", "done", "reverted"]),
      urls: z.array(z.string().regex(/^\/\S*$/, "Paths start with a slash, like /pricing or /blog/.")).max(50, "Up to 50 paths; use a folder like /blog/ for more."),
      platforms: z.array(z.enum(PLATFORM_IDS as [PlatformId, ...PlatformId[]])),
      prompts: z.array(z.string()),
      endDate: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Pick the day the rollout finished, or leave it empty."),
      description: z.string().max(2000, "Keep the description under 2,000 characters."),
      expectedMetric: z.enum(["", ...EXPECTABLE] as ["", ...MetricId[]]),
      expectedDirection: z.enum(["up", "down", "none"]),
      horizonDays: z.number().int().min(7, "Give it at least 7 days.").max(180, "Pick a horizon up to 180 days."),
      notes: z.string().max(2000, "Keep notes under 2,000 characters."),
    })
    .superRefine((v, ctx) => {
      if (v.status === "done" && v.date > today) {
        ctx.addIssue({ code: "custom", path: ["date"], message: "That's in the future. Mark it as Planned, or pick today or earlier." });
      }
      if (v.status === "planned" && v.date < today) {
        ctx.addIssue({ code: "custom", path: ["date"], message: "Planned changes are in the future. Mark it as Done if it already went live." });
      }
      if (v.endDate && v.endDate < v.date) {
        ctx.addIssue({ code: "custom", path: ["endDate"], message: "The rollout can't finish before it starts. Pick a later day." });
      }
    });
}

export type DecisionForm = z.input<ReturnType<typeof decisionSchema>>;

export const EXPECTED_METRICS = EXPECTABLE.map((m) => ({ value: m, label: METRICS[m].label }));

// ---- prompts (08 §3.1) ----

export const promptSchema = z.object({
  text: z
    .string()
    .trim()
    .min(8, "Write the whole question, the way a customer would ask it (at least 8 characters).")
    .max(300, "Keep prompts under 300 characters: long prompts get less consistent answers."),
  groupId: z.string(),
  tags: z
    .string()
    .refine((v) => v.split(",").filter((t) => t.trim()).length <= 5, "Use up to 5 tags, separated by commas.")
    .refine((v) => v.split(",").every((t) => t.trim().length <= 24), "Keep each tag under 24 characters."),
  engineIds: z.array(z.string()).min(1, "Pick at least one engine to run it on."),
  country: z.string().regex(/^[A-Z]{2}$/, "Pick a country."),
  language: z.string().min(2, "Pick a language."),
  cadence: z.enum(["daily", "weekly"]),
  /** ISO weekday a weekly prompt runs on, site time. */
  weekday: z.number().int().min(1).max(7),
  importance: z.enum(["core", "extended"]),
  samplesPerSlot: z.number().int().min(1, "Run it at least once per slot.").max(10, "Up to 10 runs per slot."),
});

export type PromptForm = z.input<typeof promptSchema>;

// ---- onboarding (02 F1, F2) ----

export const RESERVED = ["new", "account", "sign-in", "sign-up", "sign-out", "login", "logout", "dashboard", "help", "docs", "api", "app", "admin", "assets", "static", "www", "setup-link", "invite", "verify", "reset", "settings"];

export const organizationSchema = z.object({
  name: z.string().trim().min(2, "Give the organization a name (at least 2 characters).").max(60, "Keep the name under 60 characters."),
  slug: z
    .string()
    .trim()
    .min(2, "The address needs at least 2 characters.")
    .max(40, "Keep the address under 40 characters.")
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Use lowercase letters, numbers and hyphens, like acme-agency (no hyphen at the ends).")
    .refine((v) => !RESERVED.includes(v), "That address is reserved by AllSight. Try adding your city or a hyphen, like acme-agency."),
  timezone: z.string().min(1, "Pick the timezone your days start in."),
  agency: z.enum(["no", "yes"], { error: "Say whether you manage websites for clients." }),
});

export type OrganizationForm = z.input<typeof organizationSchema>;

export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

export function siteSchema(agency: boolean) {
  return z.object({
    clientName: agency ? z.string().trim().min(2, "Name the client this website belongs to.").max(60, "Keep the client's name under 60 characters.") : z.string(),
    domain: z
      .string()
      .min(1, "Enter the website's domain, like bakery.com.")
      .transform(normalizeHost)
      .refine(isHost, "Enter the domain only, like bakery.com: leave out https:// and any path."),
    extraHosts: z.array(z.string().transform(normalizeHost).refine(isHost, "That isn't a hostname. Use something like blog.bakery.com.")).max(10, "Up to 10 extra hostnames."),
    timezone: z.string().min(1, "Pick the timezone the site's days start in."),
  });
}

export type SiteForm = z.input<ReturnType<typeof siteSchema>>;

/** Cloudflare API tokens: 40 characters, or 53 with a cfat_ / cfut_ prefix (developers.cloudflare.com, token formats). */
export const tokenSchema = z
  .string()
  .trim()
  .min(1, "Paste the API token you created in Cloudflare.")
  .regex(/^(cf[a-z]{2}_)?[A-Za-z0-9_-]{37,64}$/, "That doesn't look like a Cloudflare API token: they're 40 or more letters, numbers, - and _. Copy it again from the token's summary page.");

export const brandSchema = z.object({
  brands: z
    .array(z.string().trim().min(2, "Brand names need at least 2 characters.").max(60, "Keep each name under 60 characters."))
    .min(1, "Add at least one name: the business's name the way customers say it."),
  competitors: z
    .array(
      z.object({
        name: z.string().trim().min(2, "Name the competitor."),
        domain: z.string().transform(normalizeHost).refine(isHost, "Use the competitor's domain, like levainco.es."),
      }),
    )
    .max(5, "Add up to 5 competitors here; you can add more later."),
  prompts: z
    .array(z.string())
    .transform((list) => list.map((p) => p.trim()).filter(Boolean))
    .pipe(
      z
        .array(z.string().min(8, "Write each prompt as a whole question (at least 8 characters).").max(300, "Keep prompts under 300 characters."))
        .min(3, "Add at least 3 prompts: answers vary, so a few questions give a fairer picture.")
        .max(5, "Add up to 5 here; you can add more on the Prompts page."),
    ),
});

export type BrandForm = z.input<typeof brandSchema>;
