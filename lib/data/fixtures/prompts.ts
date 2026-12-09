// Fixture prompts per tenant (08 §2): groups, versions, paused and archived
// ones, and how each tends to be answered. Copied into the store the first
// time a site's prompts are read, so edits, new prompts and archiving stick.

import { PLATFORM_ENGINES } from "./engines";
import { at, type Ctx } from "./common";
import { store, type PromptGen, type PromptRecord } from "./store";
import type { Market, PromptGroup } from "../types";
import type { Step } from "./sites";

type Seed = {
  id: string;
  text: string;
  group: string | null;
  tags?: string[];
  origin?: "ai_generated";
  status?: "paused" | "archived";
  statusDaysAgo?: number;
  /** Earlier wordings, oldest first; the current text started `editedDaysAgo` days ago. */
  earlier?: string[];
  editedDaysAgo?: number;
  mention: number;
  citation: number;
  steps?: Partial<Record<string, Step[]>>;
  pages: PromptGen["pages"];
};

type SiteSeeds = { market: Market; createdDaysAgo: number; groups: { id: string; name: string }[]; prompts: Seed[] };

const ES: Market = { country: "ES", language: "en" };
const GB: Market = { country: "GB", language: "en" };
const US: Market = { country: "US", language: "en" };

const SEEDS: Record<string, SiteSeeds> = {
  s_bakery: {
    market: ES,
    createdDaysAgo: 48,
    groups: [
      { id: "g_cakes", name: "Cakes" },
      { id: "g_bread", name: "Bread & pastries" },
      { id: "g_order", name: "Ordering & delivery" },
      { id: "g_wholesale", name: "Wholesale" },
      { id: "g_brand", name: "Brand" },
    ],
    prompts: [
      {
        id: "p_cakes",
        text: "best bakery for custom birthday cakes in Madrid",
        group: "g_cakes",
        tags: ["cakes"],
        mention: 0.95,
        citation: 1.2,
        steps: { openai: [{ at: 10, factor: 1.7 }] },
        pages: [{ path: "/cakes/custom", w: 3 }, { path: "/cakes/birthday", w: 2 }, { path: "/order", w: 1 }],
      },
      {
        id: "p_gluten",
        text: "gluten-free bakery that delivers in Madrid",
        group: "g_order",
        earlier: ["gluten free bakery madrid"],
        editedDaysAgo: 9,
        mention: 0.8,
        citation: 1.0,
        pages: [{ path: "/menu/gluten-free", w: 3 }, { path: "/order", w: 2, boost: { at: 25, factor: 2.5 } }],
      },
      {
        id: "p_sourdough",
        text: "where to buy real sourdough bread in Madrid",
        group: "g_bread",
        mention: 1.2,
        citation: 1.1,
        pages: [{ path: "/menu/sourdough-loaf", w: 3 }, { path: "/locations", w: 1 }, { path: "/blog/sourdough-starter-guide", w: 1 }],
      },
      {
        id: "p_starter",
        text: "how to make a sourdough starter from scratch",
        group: "g_bread",
        tags: ["informational"],
        mention: 0.35,
        citation: 0.9,
        pages: [{ path: "/blog/sourdough-starter-guide", w: 5 }, { path: "/blog/feeding-your-starter-in-summer", w: 1 }],
      },
      {
        id: "p_wholesale",
        text: "wholesale bread supplier for restaurants in Madrid",
        group: "g_wholesale",
        mention: 0.9,
        citation: 1.3,
        pages: [{ path: "/wholesale", w: 3 }, { path: "/wholesale/price-list", w: 2 }],
      },
      {
        id: "p_croissant",
        text: "best croissants in Madrid",
        group: "g_bread",
        mention: 0.85,
        citation: 0.6,
        pages: [{ path: "/menu/croissant", w: 3 }, { path: "/locations/malasana", w: 1 }],
      },
      {
        id: "p_sunday",
        text: "bakery open on Sunday in Chamberí",
        group: "g_order",
        mention: 1.1,
        citation: 0.8,
        pages: [{ path: "/locations/chamberi", w: 3 }, { path: "/locations", w: 1 }],
      },
      {
        id: "p_order",
        text: "order a cake online for same-day pickup in Madrid",
        group: "g_order",
        mention: 1.0,
        citation: 1.4,
        pages: [{ path: "/order", w: 4, boost: { at: 25, factor: 2.5 } }, { path: "/cakes/custom", w: 1 }],
      },
      {
        id: "p_brand",
        text: "is Bakery Co any good?",
        group: "g_brand",
        tags: ["branded"],
        mention: 1.65,
        citation: 1.3,
        pages: [{ path: "/", w: 3 }, { path: "/about", w: 2 }],
      },
      {
        id: "p_vegan",
        text: "vegan cakes in Madrid",
        group: "g_cakes",
        origin: "ai_generated",
        mention: 0.7,
        citation: 0.7,
        pages: [{ path: "/cakes/vegan", w: 3 }],
      },
      {
        id: "p_cafe",
        text: "bakery with a café and good wifi in Madrid",
        group: "g_bread",
        status: "paused",
        statusDaysAgo: 12,
        mention: 0.6,
        citation: 0.4,
        pages: [{ path: "/locations", w: 1 }],
      },
      {
        id: "p_bagels",
        text: "where to buy bagels in Madrid",
        group: "g_bread",
        status: "archived",
        statusDaysAgo: 30,
        mention: 0.3,
        citation: 0.2,
        pages: [{ path: "/menu/bagel", w: 1 }],
      },
    ],
  },
  s_florist: {
    market: GB,
    createdDaysAgo: 60,
    groups: [
      { id: "g_weddings", name: "Weddings" },
      { id: "g_delivery", name: "Delivery" },
      { id: "g_fbrand", name: "Brand" },
    ],
    prompts: [
      {
        id: "f_wedding",
        text: "wedding flowers in London",
        group: "g_weddings",
        mention: 1.1,
        citation: 1.2,
        steps: { perplexity: [{ at: 12, factor: 1.6 }] },
        pages: [{ path: "/weddings", w: 3 }, { path: "/weddings/bridal-bouquets", w: 2 }],
      },
      { id: "f_sameday", text: "same-day flower delivery in London", group: "g_delivery", mention: 1.0, citation: 1.0, pages: [{ path: "/bouquets", w: 2 }, { path: "/delivery", w: 2 }] },
      { id: "f_funeral", text: "florist for funeral flowers in London", group: "g_delivery", mention: 0.8, citation: 0.9, pages: [{ path: "/bouquets/sympathy", w: 3 }] },
      { id: "f_sub", text: "best flower subscription in the UK", group: "g_delivery", mention: 0.7, citation: 0.6, pages: [{ path: "/bouquets/subscription", w: 3 }] },
      { id: "f_brand", text: "is Bloom florist reliable?", group: "g_fbrand", tags: ["branded"], mention: 1.5, citation: 1.2, pages: [{ path: "/", w: 2 }, { path: "/about", w: 2 }] },
    ],
  },
  s_lawfirm: {
    market: US,
    createdDaysAgo: 90,
    groups: [
      { id: "g_practice", name: "Practice areas" },
      { id: "g_lbrand", name: "Brand" },
    ],
    prompts: [
      { id: "l_injury", text: "best personal injury lawyer near me", group: "g_practice", mention: 1.1, citation: 1.0, pages: [{ path: "/practice-areas/personal-injury", w: 3 }] },
      {
        id: "l_divorce",
        text: "how much does a divorce lawyer cost",
        group: "g_practice",
        tags: ["informational"],
        mention: 0.6,
        citation: 1.2,
        pages: [{ path: "/blog/divorce-cost-guide", w: 3 }, { path: "/practice-areas/family-law", w: 1 }],
      },
      { id: "l_estate", text: "estate planning attorney reviews", group: "g_practice", mention: 0.8, citation: 0.7, pages: [{ path: "/practice-areas/estate-planning", w: 2 }] },
      { id: "l_brand", text: "Smith & Co law firm reviews", group: "g_lbrand", tags: ["branded"], mention: 1.8, citation: 1.4, pages: [{ path: "/", w: 2 }, { path: "/team", w: 2 }] },
    ],
  },
  s_newclient: {
    market: US,
    createdDaysAgo: 0,
    groups: [
      { id: "g_category", name: "Category" },
      { id: "g_howto", name: "How-to" },
      { id: "g_nbrand", name: "Brand" },
    ],
    prompts: [
      "project management software for creative agencies",
      "how to track billable hours across projects",
      "best tool to manage client projects",
      "agency workflow software with time tracking",
      "simple gantt chart tool for small teams",
      "how to plan a website project",
      "client portal for design agencies",
      "resource planning tool for agencies",
      "project tracker with client approvals",
      "best kanban app for marketing teams",
      "how to run a project retrospective",
      "agency project budgeting software",
      "task management for remote teams",
      "project management tool with invoicing",
      "how to estimate a web design project",
      "best free project planning tool",
      "capacity planning for small agencies",
      "proofing tool for creative work",
      "how to manage scope creep with clients",
      "project dashboard for agency owners",
      "is New Co good for agencies?",
      "New Co pricing",
      "New Co vs Taskwise",
      "best way to onboard agency clients",
    ].map((text, i) => ({
      id: `n_${String(i + 1).padStart(2, "0")}`,
      text,
      group: text.includes("New Co") ? "g_nbrand" : text.startsWith("how") ? "g_howto" : "g_category",
      origin: i % 3 === 0 ? ("ai_generated" as const) : undefined,
      mention: 1,
      citation: 1,
      pages: [{ path: "/", w: 1 }],
    })),
  },
  s_northwind: {
    market: US,
    createdDaysAgo: 70,
    groups: [
      { id: "g_shop", name: "Shop" },
      { id: "g_learn", name: "Learn" },
      { id: "g_cafes", name: "Cafés" },
      { id: "g_nwbrand", name: "Brand" },
    ],
    prompts: [
      { id: "w_sub", text: "best coffee bean subscription", group: "g_shop", mention: 1.1, citation: 1.1, pages: [{ path: "/shop/subscription", w: 3 }] },
      { id: "w_beans", text: "where to buy specialty coffee beans online", group: "g_shop", mention: 1.0, citation: 1.0, pages: [{ path: "/shop", w: 2 }, { path: "/shop/single-origin", w: 2 }] },
      { id: "w_cafe", text: "best café to work from with good wifi", group: "g_cafes", mention: 0.8, citation: 0.7, pages: [{ path: "/cafes", w: 2 }] },
      { id: "w_espresso", text: "how to dial in espresso at home", group: "g_learn", tags: ["informational"], mention: 0.4, citation: 1.1, pages: [{ path: "/blog/dial-in-espresso", w: 3 }] },
      { id: "w_decaf", text: "best decaf coffee beans", group: "g_shop", mention: 0.9, citation: 0.8, pages: [{ path: "/shop/decaf", w: 3 }] },
      { id: "w_gift", text: "coffee gift ideas for coffee lovers", group: "g_shop", mention: 0.8, citation: 0.9, pages: [{ path: "/shop/gift-box", w: 3 }] },
      { id: "w_cold", text: "how to make cold brew at home", group: "g_learn", tags: ["informational"], mention: 0.5, citation: 1.0, pages: [{ path: "/blog/cold-brew-guide", w: 3 }] },
      { id: "w_brand", text: "is Northwind Coffee worth it?", group: "g_nwbrand", tags: ["branded"], mention: 1.6, citation: 1.2, pages: [{ path: "/", w: 2 }, { path: "/about", w: 1 }] },
    ],
  },
};

const SEED_AUTHOR = "Sam Ortiz";

function fromSeed(ctx: Ctx, seeds: SiteSeeds, seed: Seed): PromptRecord {
  const createdAt = at(ctx, seeds.createdDaysAgo, "05:40");
  const texts = [...(seed.earlier ?? []), seed.text];
  const versions = texts.map((text, i) => ({
    version: i + 1,
    text,
    at: i === 0 ? createdAt : at(ctx, seed.editedDaysAgo ?? 0, "12:40"),
    by: SEED_AUTHOR,
  }));
  return {
    id: seed.id,
    text: seed.text,
    version: versions.length,
    groupId: seed.group,
    tags: seed.tags ?? [],
    origin: seed.origin ?? "user",
    status: seed.status ?? "active",
    statusSince: seed.status ? at(ctx, seed.statusDaysAgo ?? 0, "16:05") : undefined,
    inactive: seed.status ? [{ from: at(ctx, seed.statusDaysAgo ?? 0, "16:05") }] : [],
    engineIds: Object.values(PLATFORM_ENGINES),
    market: seeds.market,
    schedule: { cadence: "daily", samplesPerSlot: 1 },
    createdAt,
    versions,
    gen: { mention: seed.mention, citation: seed.citation, steps: seed.steps, pages: seed.pages },
  };
}

/** A site's prompts, every status, in creation order. Seeded on first read. */
export function promptsOf(ctx: Ctx): PromptRecord[] {
  const id = ctx.profile.site.id;
  let list = store.prompts.get(id);
  if (!list) {
    const seeds = SEEDS[id];
    list = seeds ? seeds.prompts.map((s) => fromSeed(ctx, seeds, s)) : [];
    store.prompts.set(id, list);
  }
  return list;
}

export function groupsOf(ctx: Ctx): PromptGroup[] {
  const groups = SEEDS[ctx.profile.site.id]?.groups ?? [];
  const prompts = promptsOf(ctx).filter((p) => p.status !== "archived");
  return groups.map((g) => ({ ...g, count: prompts.filter((p) => p.groupId === g.id).length }));
}

export function defaultMarket(ctx: Ctx): Market {
  return SEEDS[ctx.profile.site.id]?.market ?? { country: ctx.profile.countries ? Object.keys(ctx.profile.countries)[0]?.toUpperCase() || "US" : "US", language: "en" };
}

/** How a prompt made in the UI tends to be answered: neutral multipliers, citing the home page. */
export function genForNew(text: string): PromptGen {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const jitter = 0.75 + (h % 50) / 100;
  return { mention: jitter, citation: 1.6 - jitter, pages: [{ path: "/", w: 2 }, { path: "/about", w: 1 }] };
}
