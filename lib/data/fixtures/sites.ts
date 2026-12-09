// Fixture tenants. Every date is an offset from the site's "today", so the
// fixtures stay current: "4 days ago" is always 4 days ago. The numbers are
// shaped like real sites (weekday rhythm, sparse prompt runs, blocked
// crawlers, gaps, sources that aren't connected), not lorem ipsum.

import type { Engine, GapReason, Organization, PlatformId, Site, SourceId, SourceState } from "../types";
import { ENGINES } from "./engines";

export type Step = { at: number; factor: number };

export type SourceProfile = {
  status: SourceState;
  /** Days before today when history starts. */
  historyFrom?: number;
  /** Minutes since the last data arrived. */
  lastDataMinutes?: number;
  /** Days before today of the last complete day (GA4 runs ~2 days behind). */
  dataThroughLag?: number;
  /** Recent days the source may still revise (drawn as incomplete). */
  restatementDays?: number;
  gaps?: { from: number; to: number; reason: GapReason }[];
  note?: string;
};

export type SiteProfile = {
  site: Site;
  seed: string;
  /** Number of pages the site has, for "pages crawled". */
  pages: number;
  sources: Partial<Record<SourceId, SourceProfile>>;
  crawlers: Partial<Record<PlatformId, { base: number; growth?: number; steps?: Step[]; zero?: boolean }>>;
  engines: Engine[];
  /** Per tested platform: mention and citation probabilities, drift per day, steps. */
  answers: Partial<Record<PlatformId, { mention: number; citation: number; drift?: number; since?: number; steps?: Step[] }>>;
  /** First runs still being collected, before any answer data exists (newclient.com). */
  pendingRuns?: { done: number; total: number };
  referrals: Partial<Record<PlatformId, { base: number; growth?: number; conversion: number }>>;
  sessionsPerDay: number;
  folders: Record<string, number>;
  countries: Record<string, number>;
  devices: Record<string, number>;
  /** The names answers are matched against (contract §4 Brand), and one line about the business for answer text. */
  brand: { names: string[]; blurb: string };
  /** In display order, which fixes their chart colours. */
  competitors: { name: string; domain: string; blurb: string }[];
  /** robots.txt as fetched today, and since how many days ago each line has been there. */
  robots: { lines: string[]; since: Record<number, number> };
  /** Ownership verified (DNS TXT or meta tag). */
  verified: boolean;
  /** How crawler logs arrive: Cloudflare Logpush, or the generic upload adapter. */
  logsVia: "cloudflare" | "upload" | null;
  /** The Cloudflare zone's plan, for rule quotas and history depth. */
  zonePlan?: "free" | "pro" | "business";
  ga4Property?: string;
  /** The client's monthly cap on AI calls (D8), USD. */
  budgetUsd: number;
  /** When the site was added, days ago. */
  addedDaysAgo: number;
};


const COUNTRIES_ES = { es: 0.41, us: 0.19, gb: 0.1, fr: 0.08, de: 0.07, mx: 0.06, it: 0.05, nl: 0.04 };
const DEVICES = { desktop: 0.61, mobile: 0.35, tablet: 0.04 };

function site(id: string, clientId: string, host: string, health: Site["health"], healthNote: string, timezone = "Europe/Madrid"): Site {
  return { id, clientId, primaryHost: host, hosts: [host, `www.${host}`], timezone, health, healthNote, onboarding: { done: 0, total: 0 }, decisionsToReview: 0 };
}

export const PROFILES: SiteProfile[] = [
  {
    // The main fixture: a healthy agency client with every R1 source, a
    // blocked crawler (true zero), a GA4 gap and GA4's reporting delay.
    site: site("s_bakery", "c_bakery", "bakery.com", "warning", "GA4 access expires in 3 days"),
    seed: "bakery",
    pages: 1_480,
    sources: {
      logs: { status: "healthy", historyFrom: 77, lastDataMinutes: 14 },
      prompt_runs: { status: "healthy", historyFrom: 48, lastDataMinutes: 136 },
      ga4: {
        status: "healthy",
        historyFrom: 650,
        lastDataMinutes: 190,
        dataThroughLag: 2,
        restatementDays: 3,
        gaps: [{ from: 16, to: 14, reason: "token_expired" }],
        note: "Access expires in 3 days. Reconnect to keep data flowing.",
      },
      site_fetch: { status: "healthy", historyFrom: 230, lastDataMinutes: 496 },
    },
    crawlers: {
      openai: { base: 270, growth: 0.004, steps: [{ at: 11, factor: 1.12 }] },
      google: { base: 74, growth: -0.001 },
      anthropic: { base: 22, steps: [{ at: 17, factor: 2.6 }] },
      perplexity: { base: 0, zero: true },
      microsoft: { base: 35 },
      meta: { base: 22, growth: 0.002 },
      bytedance: { base: 16, steps: [{ at: 13, factor: 0.08 }] },
      amazon: { base: 9 },
      common_crawl: { base: 4 },
    },
    engines: ENGINES,
    answers: {
      openai: { mention: 0.58, citation: 0.3, drift: 0.004, steps: [{ at: 25, factor: 1.08 }] },
      anthropic: { mention: 0.6, citation: 0.33 },
      perplexity: { mention: 0.44, citation: 0.12, drift: -0.002 },
    },
    referrals: {
      openai: { base: 9.4, growth: 0.008, conversion: 0.045 },
      google: { base: 3.3, conversion: 0.03 },
      anthropic: { base: 0.45, growth: 0.01, conversion: 0.02 },
      perplexity: { base: 1.9, growth: -0.012, conversion: 0.03 },
      microsoft: { base: 0.14, conversion: 0 },
      meta: { base: 0.05, conversion: 0 },
    },
    sessionsPerDay: 270,
    // Crawler-request shares; the rest (home page, contact, robots.txt …) is in no folder.
    folders: { "/blog/": 0.41, "/menu/": 0.15, "/order/": 0.12, "/wholesale/": 0.09, "/locations/": 0.08, "/cakes/": 0.07, "/about/": 0.04 },
    countries: COUNTRIES_ES,
    devices: DEVICES,
    brand: {
      names: ["Bakery Co", "Bakery Co.", "bakery.com"],
      blurb: "four shops across Madrid, known for long-fermented sourdough and custom cakes, with same-day delivery",
    },
    competitors: [
      { name: "Levain & Co", domain: "levainco.es", blurb: "a sourdough specialist in Malasaña with a weekend queue" },
      { name: "Miga Madrid", domain: "migamadrid.com", blurb: "a café-bakery chain with eight locations" },
      { name: "La Tahona Norte", domain: "tahonanorte.es", blurb: "a traditional wood-fired bakery in Chamartín" },
      { name: "Crust Bakehouse", domain: "crustbakehouse.com", blurb: "an online bakery shipping across Spain" },
    ],
    robots: {
      lines: [
        "# robots.txt for bakery.com",
        "User-agent: *",
        "Disallow: /order/checkout",
        "Disallow: /account/",
        "",
        "User-agent: GPTBot",
        "User-agent: OAI-SearchBot",
        "User-agent: ClaudeBot",
        "User-agent: Claude-SearchBot",
        "Allow: /",
        "",
        "# Perplexity: on hold while we review their terms",
        "User-agent: PerplexityBot",
        "Disallow: /",
        "",
        "User-agent: Bytespider",
        "Disallow: /",
        "",
        "Sitemap: https://bakery.com/sitemap.xml",
      ],
      since: { 1: 230, 2: 230, 3: 230, 4: 230, 6: 230, 7: 230, 8: 17, 9: 17, 10: 230, 12: 78, 13: 78, 14: 78, 16: 13, 17: 13, 19: 230 },
    },
    verified: true,
    logsVia: "cloudflare",
    zonePlan: "pro",
    ga4Property: "Bakery Co · Web (GA4)",
    budgetUsd: 25,
    addedDaysAgo: 80,
  },
  {
    // The log feed stopped three days ago; GA4 was never connected.
    site: site("s_florist", "c_bloom", "florist.io", "critical", "Log feed stopped 3 days ago", "Europe/London"),
    seed: "florist",
    pages: 420,
    sources: {
      logs: {
        status: "stale",
        historyFrom: 120,
        lastDataMinutes: 3 * 24 * 60 + 380,
        gaps: [{ from: 3, to: 0, reason: "collector_outage" }],
        note: "No new log lines for 3 days (usually every 15 min).",
      },
      prompt_runs: { status: "healthy", historyFrom: 60, lastDataMinutes: 75 },
      ga4: { status: "not_connected" },
      site_fetch: { status: "healthy", historyFrom: 120, lastDataMinutes: 600 },
    },
    crawlers: {
      openai: { base: 64, growth: 0.002 },
      google: { base: 30 },
      anthropic: { base: 18 },
      perplexity: { base: 6 },
      microsoft: { base: 9 },
      meta: { base: 11 },
      amazon: { base: 3 },
    },
    engines: ENGINES,
    answers: {
      openai: { mention: 0.62, citation: 0.21 },
      anthropic: { mention: 0.55, citation: 0.18 },
      perplexity: { mention: 0.6, citation: 0.29 },
    },
    referrals: {},
    sessionsPerDay: 0,
    folders: { "/bouquets/": 0.36, "/blog/": 0.29, "/weddings/": 0.18, "/about/": 0.12 },
    countries: { gb: 0.71, us: 0.12, ie: 0.08, fr: 0.05, de: 0.04 },
    devices: DEVICES,
    brand: { names: ["Bloom", "Bloom Ltd", "florist.io"], blurb: "a London florist with same-day delivery and a wedding studio in Islington" },
    competitors: [
      { name: "Petal & Stem", domain: "petalandstem.co.uk", blurb: "a florist with shops in Clapham and Hackney" },
      { name: "Covent Blooms", domain: "coventblooms.co.uk", blurb: "a Covent Garden florist known for hand-tied bouquets" },
      { name: "Wildroot Flowers", domain: "wildrootflowers.co.uk", blurb: "a national flower-subscription service" },
    ],
    robots: {
      lines: ["User-agent: *", "Disallow: /checkout/", "", "User-agent: CCBot", "Disallow: /", "", "User-agent: Google-Extended", "Disallow: /"],
      since: { 1: 120, 2: 120, 4: 120, 5: 120, 7: 60, 8: 60 },
    },
    verified: false,
    logsVia: "cloudflare",
    zonePlan: "free",
    budgetUsd: 15,
    addedDaysAgo: 122,
  },
  {
    // Small and sparse: few prompts (few runs per day), low crawler volume.
    site: site("s_lawfirm", "c_smith", "lawfirm.com", "healthy", "All sources healthy"),
    seed: "lawfirm",
    pages: 190,
    sources: {
      logs: { status: "healthy", historyFrom: 200, lastDataMinutes: 9 },
      prompt_runs: { status: "healthy", historyFrom: 90, lastDataMinutes: 300 },
      ga4: { status: "healthy", historyFrom: 400, lastDataMinutes: 240, dataThroughLag: 2, restatementDays: 3 },
      site_fetch: { status: "healthy", historyFrom: 200, lastDataMinutes: 520 },
    },
    crawlers: {
      openai: { base: 21, growth: -0.004 },
      google: { base: 12 },
      anthropic: { base: 6 },
      perplexity: { base: 2 },
      microsoft: { base: 4 },
    },
    engines: ENGINES,
    answers: {
      openai: { mention: 0.3, citation: 0.08, drift: -0.003 },
      anthropic: { mention: 0.24, citation: 0.06 },
      perplexity: { mention: 0.2, citation: 0.1 },
    },
    referrals: {
      openai: { base: 0.4, conversion: 0.1 },
      google: { base: 0.2, conversion: 0.05 },
      perplexity: { base: 0.05, conversion: 0 },
    },
    sessionsPerDay: 60,
    folders: { "/practice-areas/": 0.43, "/blog/": 0.33, "/team/": 0.19 },
    countries: { us: 0.88, ca: 0.06, gb: 0.06 },
    devices: DEVICES,
    brand: { names: ["Smith & Co", "Smith and Co", "lawfirm.com"], blurb: "a personal-injury and family-law practice that offers a free first consultation" },
    competitors: [
      { name: "Hartley Legal", domain: "hartleylegal.com", blurb: "a regional firm with twelve offices" },
      { name: "Reed & Park", domain: "reedpark.law", blurb: "a family-law boutique" },
    ],
    robots: { lines: ["User-agent: *", "Disallow: /admin/", "", "Sitemap: https://lawfirm.com/sitemap.xml"], since: { 1: 200, 2: 200, 4: 200 } },
    verified: true,
    logsVia: "upload",
    ga4Property: "Smith & Co (GA4)",
    budgetUsd: 10,
    addedDaysAgo: 205,
  },
  {
    // Still being set up: everything is waiting for its first data.
    site: site("s_newclient", "c_newco", "newclient.com", "setup", "Setup 4 of 7"),
    seed: "newclient",
    pages: 80,
    sources: {
      logs: { status: "awaiting_first_data", historyFrom: 0, note: "Listening for the first Logpush batch." },
      prompt_runs: { status: "awaiting_first_data", historyFrom: 0, note: "Your first answers are being collected (6 of 72 runs done)." },
      ga4: { status: "not_connected" },
      site_fetch: { status: "healthy", historyFrom: 0, lastDataMinutes: 40 },
    },
    crawlers: {},
    engines: ENGINES,
    answers: {},
    pendingRuns: { done: 6, total: 72 },
    referrals: {},
    sessionsPerDay: 0,
    folders: {},
    countries: {},
    devices: {},
    brand: { names: ["New Co", "newclient.com"], blurb: "a project-management tool for small agencies" },
    competitors: [
      { name: "Taskwise", domain: "taskwise.io", blurb: "a task tracker for freelancers" },
      { name: "Planloop", domain: "planloop.com", blurb: "a planning suite for creative teams" },
    ],
    robots: { lines: ["User-agent: *", "Allow: /"], since: { 1: 1, 2: 1 } },
    verified: false,
    logsVia: "cloudflare",
    zonePlan: "free",
    budgetUsd: 40,
    addedDaysAgo: 0,
  },
  {
    // A direct business (its client is implicit and hidden). An engine was
    // added mid-way, so the visibility score isn't comparable across periods,
    // and the prompt budget ran out for three days.
    site: site("s_northwind", "c_northwind", "northwindcoffee.com", "healthy", "All sources healthy"),
    seed: "northwind",
    pages: 640,
    sources: {
      logs: { status: "healthy", historyFrom: 300, lastDataMinutes: 6 },
      prompt_runs: {
        status: "healthy",
        historyFrom: 70,
        lastDataMinutes: 50,
        gaps: [{ from: 8, to: 6, reason: "budget_exhausted" }],
      },
      ga4: { status: "healthy", historyFrom: 900, lastDataMinutes: 200, dataThroughLag: 2, restatementDays: 3 },
      site_fetch: { status: "healthy", historyFrom: 300, lastDataMinutes: 300 },
    },
    crawlers: {
      openai: { base: 120 },
      google: { base: 60, growth: 0.003 },
      anthropic: { base: 41 },
      perplexity: { base: 12 },
      microsoft: { base: 15 },
      apple: { base: 26 },
      amazon: { base: 7 },
    },
    engines: ENGINES,
    answers: {
      openai: { mention: 0.7, citation: 0.35 },
      anthropic: { mention: 0.66, citation: 0.4 },
      perplexity: { mention: 0.52, citation: 0.31, since: 20 },
    },
    referrals: {
      openai: { base: 4, conversion: 0.06 },
      google: { base: 1.5, conversion: 0.04 },
      perplexity: { base: 0.9, conversion: 0.05 },
      anthropic: { base: 0.3, conversion: 0.02 },
    },
    sessionsPerDay: 180,
    folders: { "/shop/": 0.38, "/blog/": 0.34, "/cafes/": 0.24 },
    countries: { us: 0.7, ca: 0.15, gb: 0.15 },
    devices: DEVICES,
    brand: { names: ["Northwind Coffee", "Northwind", "northwindcoffee.com"], blurb: "a specialty roaster with three cafés and a bean subscription" },
    competitors: [
      { name: "Harbor Roasters", domain: "harborroasters.com", blurb: "a roaster known for single-origin espresso" },
      { name: "Elm Street Coffee", domain: "elmstreetcoffee.com", blurb: "a café chain with a mail-order shop" },
    ],
    robots: { lines: ["User-agent: *", "Disallow: /cart", "", "User-agent: Applebot-Extended", "Disallow: /"], since: { 1: 300, 2: 300, 4: 90, 5: 90 } },
    verified: true,
    logsVia: "cloudflare",
    zonePlan: "business",
    ga4Property: "Northwind Coffee (GA4)",
    budgetUsd: 30,
    addedDaysAgo: 305,
  },
];

export const ORGANIZATIONS: Organization[] = [
  {
    id: "o_acme",
    slug: "acme",
    name: "Acme Agency",
    role: "owner",
    clients: [
      { id: "c_bakery", organizationId: "o_acme", slug: "bakery-co", name: "Bakery Co", implicit: false, sites: [] },
      { id: "c_bloom", organizationId: "o_acme", slug: "bloom", name: "Bloom Ltd", implicit: false, sites: [] },
      { id: "c_smith", organizationId: "o_acme", slug: "smith-co", name: "Smith & Co", implicit: false, sites: [] },
      { id: "c_newco", organizationId: "o_acme", slug: "new-co", name: "New Co", implicit: false, sites: [] },
    ],
  },
  {
    id: "o_northwind",
    slug: "northwind",
    name: "Northwind Coffee",
    role: "admin",
    clients: [{ id: "c_northwind", organizationId: "o_northwind", slug: "northwind", name: "Northwind Coffee", implicit: true, sites: [] }],
  },
];

for (const org of ORGANIZATIONS) {
  for (const client of org.clients) {
    client.sites = PROFILES.filter((p) => p.site.clientId === client.id).map((p) => p.site);
  }
}

/** A demo tenant's profile. Sites made through onboarding live in the store (./tenants.ts finds both). */
export function demoProfileOf(siteId: string): SiteProfile | undefined {
  return PROFILES.find((p) => p.site.id === siteId);
}
