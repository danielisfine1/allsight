// Every fixture site's pages (contract §4 Page): paths as url_norm@1 keys,
// titles, kinds, when each was first seen, and how much crawlers and visitors
// favour it. Named pages carry the ids other fixtures link to (p_order …);
// the rest are generated from word lists so a 1,480-page site reads real.

import { seeded } from "../stats";
import type { PageKind, SourceId } from "../types";
import type { SiteProfile } from "./sites";

export type SitePage = {
  id: string;
  path: string;
  title: string | null;
  kind: PageKind;
  /** Days before today it was first seen. */
  firstSeenDaysAgo: number;
  firstSeenVia: SourceId;
  /** Relative pull on crawlers within its folder. */
  crawl: number;
  /** Relative share of AI-referred landings; 0 = never a landing page. */
  landing: number;
  /** Every request gets this status (an old URL that now 404s). */
  status?: number;
  /** A sentence an answer may quote, via a text fragment in the cited URL. */
  passage?: string;
};

type Named = Partial<SitePage> & { path: string };

const NAMED: Record<string, Named[]> = {
  s_bakery: [
    { id: "p_home", path: "/", title: "Bakery Co · Sourdough and cakes in Madrid", crawl: 40, landing: 30 },
    { id: "p_order", path: "/order", title: "Order online for pickup or delivery", crawl: 30, landing: 26, passage: "Orders placed before 11:00 are ready for pickup the same afternoon." },
    { path: "/order/cakes", title: "Order a cake", crawl: 8, landing: 6 },
    { path: "/order/bread", title: "Order bread", crawl: 6, landing: 3 },
    { path: "/order/gift-boxes", title: "Gift boxes", crawl: 4, landing: 2 },
    { path: "/order/faq", title: "Ordering questions", crawl: 6, landing: 2 },
    { path: "/order/checkout", title: "Checkout", crawl: 0.4, landing: 0 },
    { id: "p_wholesale", path: "/wholesale", title: "Wholesale bread for restaurants and cafés", crawl: 26, landing: 8, passage: "We deliver to restaurants across Madrid six days a week, from 05:30." },
    { path: "/wholesale/price-list", title: "Wholesale price list", crawl: 14, landing: 3 },
    { path: "/wholesale/apply", title: "Open a wholesale account", crawl: 6, landing: 2 },
    { path: "/wholesale/delivery-areas", title: "Wholesale delivery areas", crawl: 5, landing: 1 },
    { id: "p_cakes", path: "/cakes/custom", title: "Custom cakes", crawl: 16, landing: 28, passage: "Custom cakes need 48 hours' notice; tell us the flavour, size and message." },
    { path: "/cakes/birthday", title: "Birthday cakes", crawl: 10, landing: 12 },
    { path: "/cakes/wedding", title: "Wedding cakes", crawl: 8, landing: 6 },
    { path: "/cakes/vegan", title: "Vegan cakes", crawl: 6, landing: 5 },
    { path: "/menu/sourdough-loaf", title: "Country sourdough loaf", crawl: 9, landing: 7, passage: "Fermented for 36 hours with our 12-year-old starter." },
    { path: "/menu/croissant", title: "Butter croissant", crawl: 7, landing: 4 },
    { path: "/menu/gluten-free", title: "Gluten-free bread and cakes", crawl: 7, landing: 6 },
    { path: "/menu/bagel", title: "Bagels", crawl: 2, landing: 1 },
    { path: "/locations", title: "Our shops", crawl: 10, landing: 9 },
    { path: "/locations/chamberi", title: "Chamberí shop", crawl: 6, landing: 5, passage: "Open every day, Sundays 08:00–14:00." },
    { path: "/locations/malasana", title: "Malasaña shop", crawl: 5, landing: 3 },
    { path: "/locations/salamanca", title: "Salamanca shop", crawl: 4, landing: 2 },
    { path: "/locations/retiro", title: "Retiro shop", crawl: 4, landing: 2 },
    { path: "/about", title: "About Bakery Co", crawl: 10, landing: 4 },
    { path: "/about/team", title: "Our bakers", crawl: 3, landing: 1 },
    { path: "/about/careers", title: "Careers", crawl: 2, landing: 0 },
    { path: "/about/press", title: "Press", crawl: 2, landing: 0 },
    { path: "/contact", title: "Contact", crawl: 4, landing: 1 },
    { id: "p_sourdough", path: "/blog/sourdough-starter-guide", title: "How to make a sourdough starter from scratch", crawl: 40, landing: 14, firstSeenDaysAgo: 5 },
    { path: "/blog/feeding-your-starter-in-summer", title: "Feeding your starter in summer", crawl: 6, landing: 3 },
    { path: "/blog/gluten-free-baking-at-bakery-co", title: "How we bake gluten-free", crawl: 5, landing: 2 },
    { id: "p_old_rye", path: "/blog/2023/rye-bread-recipe-for-beginners-at-home", title: null, crawl: 14, landing: 0, status: 404 },
    { path: "/blog/2023/the-best-flour-for-bread", title: null, crawl: 4, landing: 0, status: 404 },
    { path: "/blog/2023/christmas-stollen-recipe", title: null, crawl: 3, landing: 0, status: 404 },
    { path: "/blog/2023/why-our-croissants-take-three-days", title: null, crawl: 3, landing: 0, status: 404 },
    { path: "/blog/2023/spelt-vs-whole-wheat", title: null, crawl: 2, landing: 0, status: 404 },
    { path: "/blog/2023/how-to-store-bread", title: null, crawl: 3, landing: 0, status: 404 },
    { path: "/blog/2023/baking-with-kids", title: null, crawl: 2, landing: 0, status: 404 },
    { path: "/blog/2023/focaccia-for-beginners", title: null, crawl: 2, landing: 0, status: 404 },
    { path: "/blog/2023/our-new-chamberi-shop", title: null, crawl: 1.5, landing: 0, status: 404 },
    { path: "/llms.txt", title: null, kind: "llms_txt", crawl: 5, landing: 0, firstSeenDaysAgo: 60 },
    { path: "/robots.txt", title: null, kind: "robots", crawl: 6, landing: 0 },
    { path: "/sitemap.xml", title: null, kind: "sitemap", crawl: 4, landing: 0 },
    { path: "/feed.xml", title: null, kind: "feed", crawl: 2, landing: 0 },
  ],
  s_florist: [
    { path: "/", title: "Bloom · London florist", crawl: 20, landing: 0 },
    { path: "/bouquets", title: "Bouquets", crawl: 14, landing: 0 },
    { path: "/bouquets/sympathy", title: "Sympathy flowers", crawl: 6, landing: 0 },
    { path: "/bouquets/subscription", title: "Flower subscription", crawl: 6, landing: 0 },
    { path: "/weddings", title: "Wedding flowers", crawl: 12, landing: 0, passage: "Book a free consultation at our Islington studio." },
    { path: "/weddings/bridal-bouquets", title: "Bridal bouquets", crawl: 8, landing: 0 },
    { path: "/delivery", title: "Same-day delivery in London", crawl: 8, landing: 0 },
    { path: "/about", title: "About Bloom", crawl: 6, landing: 0 },
    { path: "/robots.txt", title: null, kind: "robots", crawl: 3, landing: 0 },
  ],
  s_lawfirm: [
    { path: "/", title: "Smith & Co · Personal injury and family law", crawl: 12, landing: 20 },
    { path: "/practice-areas/personal-injury", title: "Personal injury", crawl: 10, landing: 14 },
    { path: "/practice-areas/family-law", title: "Family law", crawl: 8, landing: 8 },
    { path: "/practice-areas/estate-planning", title: "Estate planning", crawl: 6, landing: 5 },
    { path: "/blog/divorce-cost-guide", title: "How much does a divorce cost?", crawl: 9, landing: 12, passage: "Most uncontested divorces cost between $1,500 and $5,000 in fees." },
    { path: "/team", title: "Our attorneys", crawl: 7, landing: 4 },
    { path: "/contact", title: "Free consultation", crawl: 4, landing: 6 },
  ],
  s_newclient: [
    { path: "/", title: "New Co · Projects for small agencies", crawl: 1, landing: 0, firstSeenDaysAgo: 0 },
    { path: "/pricing", title: "Pricing", crawl: 1, landing: 0, firstSeenDaysAgo: 0 },
  ],
  s_northwind: [
    { path: "/", title: "Northwind Coffee Roasters", crawl: 20, landing: 18 },
    { path: "/shop", title: "Shop coffee", crawl: 14, landing: 14 },
    { path: "/shop/subscription", title: "Bean subscription", crawl: 10, landing: 12 },
    { path: "/shop/single-origin", title: "Single-origin beans", crawl: 8, landing: 6 },
    { path: "/shop/decaf", title: "Decaf", crawl: 5, landing: 4 },
    { path: "/shop/gift-box", title: "Gift box", crawl: 5, landing: 5 },
    { path: "/cafes", title: "Our cafés", crawl: 8, landing: 6 },
    { path: "/blog/dial-in-espresso", title: "How to dial in espresso at home", crawl: 9, landing: 7 },
    { path: "/blog/cold-brew-guide", title: "Cold brew at home", crawl: 7, landing: 6 },
    { path: "/about", title: "About Northwind", crawl: 5, landing: 2 },
  ],
};

/** Folders whose generated pages fill a site up to its page count, with slug words. */
const FILL: Record<string, { folder: string; share: number; words: string[][] }[]> = {
  s_bakery: [
    { folder: "/blog/", share: 0.87, words: [["sourdough", "rye", "spelt", "brioche", "focaccia", "baguette", "croissant", "cinnamon-roll", "levain", "ciabatta", "seeded-loaf", "panettone"], ["hydration", "scoring", "proofing", "flour", "ovens", "crumb", "starters", "fermentation", "shaping", "crust", "storage", "recipes"], ["guide", "tips", "for-beginners", "explained", "at-home", "in-madrid", "this-season", "we-love"]] },
    { folder: "/menu/", share: 0.07, words: [["seeded", "olive", "walnut", "fig", "honey", "dark-rye", "spelt", "milk", "chocolate", "almond"], ["loaf", "bun", "roll", "tart", "cookie", "brioche"], [""]] },
    { folder: "/cakes/", share: 0.035, words: [["chocolate", "carrot", "lemon", "red-velvet", "cheesecake", "tiramisu", "strawberry", "pistachio"], ["layer-cake", "sheet-cake", "mini-cakes", "tart"], [""]] },
  ],
  s_florist: [
    { folder: "/bouquets/", share: 0.4, words: [["rose", "peony", "tulip", "lily", "sunflower", "ranunculus", "hydrangea", "wildflower"], ["bouquet", "box", "posy", "basket"], ["", "-deluxe"]] },
    { folder: "/blog/", share: 0.45, words: [["flower", "rose", "tulip", "wedding", "seasonal", "british", "dried"], ["care", "meanings", "trends", "guide", "ideas"], ["", "-2025", "-for-beginners"]] },
    { folder: "/weddings/", share: 0.15, words: [["bridal", "buttonhole", "table", "ceremony", "arch"], ["flowers", "arrangements", "ideas"], [""]] },
  ],
  s_lawfirm: [
    { folder: "/blog/", share: 0.6, words: [["divorce", "custody", "injury", "accident", "estate", "will", "probate"], ["costs", "timeline", "rights", "checklist", "mistakes"], ["", "-explained", "-in-2026"]] },
    { folder: "/practice-areas/", share: 0.2, words: [["car", "slip-and-fall", "workplace", "medical", "child"], ["accidents", "injuries", "support", "custody"], [""]] },
    { folder: "/team/", share: 0.2, words: [["jane", "omar", "lucia", "david", "priya", "tom"], ["smith", "khan", "garcia", "reed", "patel", "lee"], [""]] },
  ],
  s_newclient: [{ folder: "/blog/", share: 1, words: [["project", "client", "agency", "team"], ["planning", "tracking", "billing", "onboarding"], ["", "-guide"]] }],
  s_northwind: [
    { folder: "/shop/", share: 0.35, words: [["ethiopia", "colombia", "kenya", "guatemala", "brazil", "sumatra"], ["espresso", "filter", "blend", "single-origin"], ["", "-250g"]] },
    { folder: "/blog/", share: 0.5, words: [["espresso", "pour-over", "cold-brew", "french-press", "aeropress", "milk"], ["guide", "ratios", "grind-size", "tips", "recipes"], ["", "-at-home"]] },
    { folder: "/cafes/", share: 0.15, words: [["downtown", "harbor", "university", "market"], ["cafe", "events", "menu"], [""]] },
  ],
};

/** Pages a site added through onboarding has beyond its first few: a blog and some product pages. */
const GENERIC_FILL = [
  { folder: "/blog/", share: 0.7, words: [["how", "why", "when", "what"], ["to-choose", "it-works", "to-start", "we-do-it", "matters"], ["", "-guide", "-in-2026"]] },
  { folder: "/products/", share: 0.3, words: [["classic", "premium", "starter", "family", "seasonal"], ["box", "plan", "pack", "selection"], [""]] },
];

function titleOf(slug: string): string {
  const words = slug.replace(/-/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function hashId(siteId: string, path: string): string {
  let h = 2166136261;
  for (const c of `${siteId}|${path}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return `p_${(h >>> 0).toString(36)}`;
}

function build(profile: SiteProfile, named: Named[]): SitePage[] {
  const siteId = profile.site.id;
  const rnd = seeded(`${profile.seed}|pages`);
  const firstSeen = Math.max(0, (profile.sources.logs?.historyFrom ?? profile.addedDaysAgo) + 20);
  const pages: SitePage[] = named.map((n) => ({
    id: n.id ?? hashId(siteId, n.path),
    path: n.path,
    title: n.title === undefined ? titleOf(n.path.split("/").pop() ?? "") : n.title,
    kind: n.kind ?? "document",
    firstSeenDaysAgo: n.firstSeenDaysAgo ?? firstSeen + Math.floor(rnd() * 200),
    firstSeenVia: n.firstSeenDaysAgo !== undefined && n.firstSeenDaysAgo < 30 ? "logs" : "site_fetch",
    crawl: n.crawl ?? 1,
    landing: n.landing ?? 0,
    status: n.status,
    passage: n.passage,
  }));
  const seen = new Set(pages.map((p) => p.path));
  const missing = Math.max(0, profile.pages - pages.length);
  for (const fill of FILL[siteId] ?? GENERIC_FILL) {
    const want = Math.round(missing * fill.share);
    let made = 0;
    for (let tries = 0; made < want && tries < want * 40; tries++) {
      const [a, b, c] = fill.words.map((list) => list[Math.floor(rnd() * list.length)]);
      const slug = [a, b, c].filter(Boolean).join("-").replace(/--+/g, "-");
      const path = `${fill.folder}${slug}${tries > want * 3 ? `-${Math.floor(rnd() * 90) + 2}` : ""}`;
      if (seen.has(path)) continue;
      seen.add(path);
      made++;
      // A few recent posts make the "New" segment; the rest are older than the logs.
      const recent = fill.folder === "/blog/" && rnd() < 0.025;
      pages.push({
        id: hashId(siteId, path),
        path,
        title: titleOf(slug),
        kind: "document",
        firstSeenDaysAgo: recent ? Math.floor(rnd() * 26) + 1 : firstSeen + Math.floor(rnd() * 400),
        firstSeenVia: recent ? "logs" : "site_fetch",
        crawl: 0.05 + Math.pow(rnd(), 3) * 5,
        landing: rnd() < 0.08 ? rnd() * 2 : 0,
      });
    }
  }
  return pages;
}

const cache = new Map<string, SitePage[]>();

export function sitePages(profile: SiteProfile): SitePage[] {
  const key = `${profile.site.id}|${profile.pages}`;
  let pages = cache.get(key);
  if (!pages) {
    pages = build(profile, NAMED[profile.site.id] ?? generic());
    cache.set(key, pages);
  }
  return pages;
}

/** Pages a site added through onboarding starts with. */
function generic(): Named[] {
  return [
    { path: "/", title: null, crawl: 20, landing: 0, firstSeenDaysAgo: 0 },
    { path: "/about", title: "About", crawl: 6, landing: 0, firstSeenDaysAgo: 0 },
    { path: "/pricing", title: "Pricing", crawl: 8, landing: 0, firstSeenDaysAgo: 0 },
    { path: "/contact", title: "Contact", crawl: 3, landing: 0, firstSeenDaysAgo: 0 },
    { path: "/robots.txt", title: null, kind: "robots", crawl: 2, landing: 0, firstSeenDaysAgo: 0 },
  ];
}

export function pageByPath(profile: SiteProfile, path: string): SitePage | undefined {
  return sitePages(profile).find((p) => p.path === path);
}

/** The folder a path rolls up to: "/blog/x" and "/order" → "/blog/", "/order/"; root pages have none. */
export function folderOf(path: string): string | null {
  const first = path.split("/")[1];
  if (!first || first.includes(".")) return null;
  return path === `/${first}` && !["contact"].includes(first) ? `/${first}/` : path.startsWith(`/${first}/`) ? `/${first}/` : null;
}
