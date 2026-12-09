// Page structure scores (D21, page_score@1): a documented, versioned
// checklist for the pages a client picks, from the HTML the server sends and
// (when a renderer is configured) the page after a headless browser ran its
// JavaScript. Deterministic checks only, so the score is measured; AI-judged
// checks (how quotable, how clear) come in Release 2, labelled ai_generated.
// It describes how a page is built; it never predicts citations.
//
// Each check has a weight. A pass earns it, a warn half, a fail nothing; a
// check that doesn't apply to the page (a date on a home page) or couldn't
// be judged leaves its weight out. Score = earned ÷ applicable weights × 100,
// rounded. Changing a weight or a rule is page_score@2, never an edit here.

import type { Tx } from "../tenant.ts";
import { fetchBody } from "../sitefetch/fetch.ts";
import { meta, readHtml, textCoverage, type HtmlFacts, type JsonLdItem } from "../sitefetch/html.ts";
import type { CheckStatus, Evidence } from "./evaluate.ts";

export const SCORE_VERSION = "page_score@1";
export const SCORE_DERIVER_VERSION = "page_scores@1";

export type PageCheckId = "js_readable" | "schema_present" | "schema_valid" | "schema_complete" | "headings" | "title" | "description" | "canonical" | "visible_date" | "brand_contact";

export const WEIGHTS: Record<PageCheckId, number> = {
  js_readable: 25,
  schema_present: 8,
  schema_valid: 6,
  schema_complete: 8,
  headings: 10,
  title: 8,
  description: 7,
  canonical: 8,
  visible_date: 10,
  brand_contact: 10,
};

/** What each check is called, why it matters and how to fix it (the score card's words). */
export const PAGE_CHECKS: Record<PageCheckId, { title: string; why: string; fix: string }> = {
  js_readable: {
    title: "Readable without JavaScript",
    why: "Most AI crawlers (GPTBot, ClaudeBot, PerplexityBot) read the HTML your server sends and don't run JavaScript: text that only appears after scripts run is invisible to them.",
    fix: "Render the page's content on the server (server-side rendering or static generation), so the HTML already holds the text.",
  },
  schema_present: {
    title: "Structured data present",
    why: "schema.org structured data states what the page is (a business, a product, an article) and its facts in a form machines read without guessing.",
    fix: "Add a JSON-LD block (<script type=\"application/ld+json\">) describing the page's subject with schema.org types.",
  },
  schema_valid: {
    title: "Structured data valid",
    why: "A JSON-LD block that doesn't parse is ignored whole.",
    fix: "Fix the JSON (a missing comma or quote is the usual cause) and give it \"@context\": \"https://schema.org\".",
  },
  schema_complete: {
    title: "Structured data complete for the page type",
    why: "Each type has properties readers expect: an Article's headline, date and author; a LocalBusiness's address and phone; a Product's offer.",
    fix: "Add the missing properties listed to the page's main item.",
  },
  headings: {
    title: "Headings",
    why: "One h1 and an outline without gaps tell a reader, human or machine, what the page is about and how it is organised.",
    fix: "Give the page one h1 that says what it is about, and nest h2–h6 in order.",
  },
  title: {
    title: "Title",
    why: "The title is what results and answers show to name the page.",
    fix: "Write a title of 10–60 characters, unique to this page, with the brand at the end.",
  },
  description: {
    title: "Description",
    why: "The meta description is the summary many crawlers keep for the page.",
    fix: "Write a meta description of 50–160 characters saying what the page offers.",
  },
  canonical: {
    title: "Canonical URL",
    why: "The canonical link says which URL is the page, so its copies (tracking parameters, http, www) count as one.",
    fix: "Add <link rel=\"canonical\" href=\"…\"> with this page's full, final URL.",
  },
  visible_date: {
    title: "A visible date",
    why: "For articles, news and events, a shown date lets readers and answers judge how current the page is.",
    fix: "Show the publication or update date on the page, in a <time datetime=\"…\"> element, and state it in the structured data.",
  },
  brand_contact: {
    title: "Brand and contact details",
    why: "The brand's name and the same contact details on every page let answers tie the page to the business, and quote the right phone or email.",
    fix: "Name the brand in the title or main heading, and use the same phone and email on every page as on the home page.",
  },
};

export const FORMULA =
  "Each check earns its weight when it passes, half when it warns and nothing when it fails; checks that don't apply to the page are left out. Score = points earned ÷ points that apply × 100.";

export type PageCheck = { id: PageCheckId; status: CheckStatus; weight: number; earned: number; summary: string; evidence: Evidence[] };

export type ScoreResult = {
  score: number | null;
  pageType: string | null;
  renderedMethod: "headless_browser" | "raw_html_heuristic";
  checks: PageCheck[];
  error: string | null;
};

export type ScoreInput = {
  url: string;
  raw: { status: number | null; error: string | null; html: string | null; finalUrl: string | null };
  /** The headless browser's DOM; null without a renderer, or with its error. */
  rendered: { html: string; error: string | null } | null;
  /** Brand names and aliases from the site's analysis profile. */
  brands: string[];
  /** The home page's facts, for contact details to agree with (null when this is the home page or it failed). */
  home: HtmlFacts | null;
  /** The other watched pages' titles, to spot duplicates. */
  otherTitles: string[];
};

const ARTICLE = new Set(["Article", "NewsArticle", "BlogPosting", "Report", "TechArticle", "ScholarlyArticle", "HowTo", "Recipe", "Review", "LiveBlogPosting"]);
const LOCAL = new Set([
  "LocalBusiness", "Restaurant", "Store", "Dentist", "Physician", "LegalService", "Attorney", "RealEstateAgent", "ProfessionalService",
  "HomeAndConstructionBusiness", "MedicalBusiness", "MedicalClinic", "HealthAndBeautyBusiness", "AutomotiveBusiness", "FinancialService",
  "FoodEstablishment", "CafeOrCoffeeShop", "Bakery", "LodgingBusiness", "Hotel", "SportsActivityLocation", "ExerciseGym", "EntertainmentBusiness",
  "ChildCare", "TravelAgency", "Plumber", "Electrician", "HVACBusiness", "RoofingContractor", "GeneralContractor", "AccountingService", "InsuranceAgency",
]);
/** Types that describe the page's subject, most specific first; the rest (WebSite, BreadcrumbList, …) describe the page's frame. */
const PRIORITY = ["Product", "Event", "JobPosting", "Recipe", "FAQPage", "Course", "SoftwareApplication", "Service", "ProfilePage", "Person", "Organization", "CollectionPage", "WebPage"];

/** Required properties per type (Google's rich-result docs and schema.org's expected ones), then recommended. */
const PROPERTIES: Record<string, { required: string[]; recommended: string[] }> = {
  Article: { required: ["headline", "datePublished", "author"], recommended: ["image", "dateModified", "publisher"] },
  Product: { required: ["name", "offers"], recommended: ["image", "description", "brand", "aggregateRating"] },
  LocalBusiness: { required: ["name", "address"], recommended: ["telephone", "url", "openingHoursSpecification", "geo", "image"] },
  Organization: { required: ["name", "url"], recommended: ["logo", "sameAs", "contactPoint"] },
  Person: { required: ["name"], recommended: ["jobTitle", "image", "url", "sameAs"] },
  ProfilePage: { required: ["mainEntity"], recommended: ["dateCreated", "dateModified"] },
  Event: { required: ["name", "startDate", "location"], recommended: ["endDate", "eventStatus", "offers", "image"] },
  FAQPage: { required: ["mainEntity"], recommended: [] },
  Recipe: { required: ["name", "image", "recipeIngredient", "recipeInstructions"], recommended: ["author", "totalTime"] },
  JobPosting: { required: ["title", "datePosted", "description", "hiringOrganization", "jobLocation"], recommended: ["validThrough", "baseSalary"] },
  Service: { required: ["name"], recommended: ["provider", "areaServed", "description"] },
  Course: { required: ["name", "description"], recommended: ["provider"] },
  SoftwareApplication: { required: ["name"], recommended: ["offers", "applicationCategory", "operatingSystem"] },
  CollectionPage: { required: ["name"], recommended: ["description"] },
  WebPage: { required: ["name"], recommended: ["description"] },
};

const family = (type: string) => (ARTICLE.has(type) ? "Article" : LOCAL.has(type) ? "LocalBusiness" : type);

/** The page's main schema.org type, and the item that has it. */
export function mainItem(items: JsonLdItem[]): { type: string; item: JsonLdItem } | null {
  let best: { type: string; item: JsonLdItem; rank: number } | null = null;
  for (const item of items) {
    for (const t of item.types) {
      const f = family(t);
      const rank = f === "Article" ? 1 : f === "LocalBusiness" ? 2 : PRIORITY.indexOf(f) >= 0 ? 3 + PRIORITY.indexOf(f) : 99;
      if (rank < 99 && (!best || rank < best.rank)) best = { type: t, item, rank };
    }
  }
  return best ? { type: best.type, item: best.item } : null;
}

const has = (props: Record<string, unknown>, key: string) => {
  const v = props[key];
  return v !== undefined && v !== null && !(typeof v === "string" && !v.trim()) && !(Array.isArray(v) && !v.length);
};

const MONTHS = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)[a-z]*";
const DATE_TEXT = new RegExp(`\\b(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}|${MONTHS}\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:de\\s+)?${MONTHS}\\.?(?:\\s+de)?\\s+\\d{4})\\b`, "i");

const digits = (phone: string) => phone.replace(/\D/g, "").slice(-9);

function sameUrl(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const path = (u: URL) => (u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname);
    return x.hostname === y.hostname && path(x) === path(y) && x.search === y.search;
  } catch {
    return false;
  }
}

function check(id: PageCheckId, status: CheckStatus, summary: string, evidence: Evidence[] = []): PageCheck {
  const weight = WEIGHTS[id];
  const earned = status === "pass" ? weight : status === "warn" ? weight / 2 : 0;
  return { id, status, weight, earned, summary, evidence };
}

export function scorePage(input: ScoreInput): ScoreResult {
  const method = input.rendered && !input.rendered.error && input.rendered.html ? "headless_browser" : "raw_html_heuristic";
  if (input.raw.status !== 200 || !input.raw.html) {
    return {
      score: null,
      pageType: null,
      renderedMethod: method,
      checks: [],
      error: input.raw.status ? `The page answered ${input.raw.status}.` : (input.raw.error ?? "The page didn't answer."),
    };
  }
  const raw = readHtml(input.raw.html);
  const rendered = method === "headless_browser" ? readHtml(input.rendered!.html) : null;
  const items = raw.jsonLd.flatMap((b) => b.items);
  const main = mainItem(items);
  const checks: PageCheck[] = [];

  // Readable without JavaScript.
  if (rendered) {
    const { coverage, rawWords, renderedWords } = textCoverage(raw.text, rendered.text);
    const evidence: Evidence[] = [
      { label: "Words in the HTML", detail: rawWords.toLocaleString("en") },
      { label: "Words after JavaScript", detail: renderedWords.toLocaleString("en") },
    ];
    const rawH1 = raw.headings.some((h) => h.level === 1 && h.text);
    const renderedH1 = rendered.headings.some((h) => h.level === 1 && h.text);
    if (renderedH1 && !rawH1) evidence.push({ label: "Main heading", detail: "Only appears after JavaScript runs", status: "warn" });
    const renderedSchema = rendered.jsonLd.flatMap((b) => b.items).length;
    if (renderedSchema > items.length) evidence.push({ label: "Structured data", detail: `${renderedSchema - items.length} schema.org item(s) are added by JavaScript: crawlers that don't run it miss them`, status: "warn" });
    const share = `${Math.round(coverage * 100)}%`;
    const status: CheckStatus = coverage >= 0.9 && !(renderedH1 && !rawH1) ? "pass" : coverage >= 0.6 ? "warn" : "fail";
    checks.push(
      check(
        "js_readable",
        status,
        status === "pass"
          ? `${share} of the text a browser shows is in the HTML your server sends: crawlers that don't run JavaScript read the page.`
          : `Only ${share} of the text a browser shows is in the HTML: crawlers that don't run JavaScript (most AI crawlers) miss the rest.`,
        evidence,
      ),
    );
  } else {
    const note = input.rendered?.error ? `The renderer failed (${input.rendered.error}), so this is judged from the HTML alone.` : "Judged from the HTML alone: no headless browser is configured.";
    const evidence: Evidence[] = [
      { label: "Words in the HTML", detail: raw.words.toLocaleString("en") },
      { label: "Method", detail: note },
    ];
    let status: CheckStatus = "pass";
    let summary = `${raw.words.toLocaleString("en")} words of text in the HTML your server sends.`;
    if (raw.emptyAppRoot && raw.words < 50) {
      status = "fail";
      summary = "The HTML is an empty app shell: the content only appears after JavaScript runs, which most AI crawlers don't do.";
    } else if (raw.words < 50 && raw.scripts - raw.jsonLd.length > 0) {
      status = "warn";
      summary = `Only ${raw.words} words in the HTML: the page probably builds its content with JavaScript.`;
    } else if (/enable javascript|javascript (is )?(required|disabled)/i.test(raw.noscriptText) && raw.words < 150) {
      status = "warn";
      summary = "The page asks for JavaScript and has little text without it.";
    }
    checks.push(check("js_readable", status, summary, evidence));
  }

  // Structured data: present, valid, complete for the page type.
  const blocks = raw.jsonLd;
  const microdata = [...raw.microdataTypes, ...raw.rdfaTypes];
  if (!blocks.length && !microdata.length) {
    checks.push(check("schema_present", "fail", "No schema.org structured data (JSON-LD or microdata) in the HTML.", []));
  } else {
    checks.push(
      check(
        "schema_present",
        "pass",
        `${[...new Set([...items.flatMap((i) => i.types), ...microdata])].slice(0, 6).join(", ") || "schema.org"} in ${blocks.length ? `${blocks.length} JSON-LD block${blocks.length === 1 ? "" : "s"}` : "microdata"}.`,
        items.slice(0, 8).map((i) => ({ label: i.types.join(", "), detail: typeof i.props.name === "string" ? i.props.name : undefined })),
      ),
    );
  }
  const broken = blocks.filter((b) => !b.ok);
  const noContext = blocks.filter((b) => b.ok && b.items.length && !JSON.stringify(b.items.map((i) => i.props["@context"] ?? null)).match(/schema\.org/i));
  if (!blocks.length) {
    checks.push(check("schema_valid", microdata.length ? "pass" : "info", microdata.length ? "Microdata only: nothing to parse as JSON." : "No structured data to validate.", []));
  } else if (broken.length) {
    checks.push(check("schema_valid", "fail", `${broken.length} of ${blocks.length} JSON-LD block${blocks.length === 1 ? "" : "s"} can't be read: crawlers ignore ${broken.length === 1 ? "it" : "them"} whole.`, broken.map((b) => ({ label: "JSON-LD", detail: b.error, status: "fail" as const }))));
  } else if (noContext.length && !items.some((i) => String(i.props["@context"] ?? "").includes("schema.org"))) {
    checks.push(check("schema_valid", "warn", "The JSON-LD has no schema.org @context.", []));
  } else {
    checks.push(check("schema_valid", "pass", `Every JSON-LD block parses${items.length ? ` (${items.length} item${items.length === 1 ? "" : "s"})` : ""}.`, []));
  }
  if (!main) {
    checks.push(check("schema_complete", items.length || microdata.length ? "warn" : "info", items.length ? "No item describes the page's subject (an Article, Product, LocalBusiness, …): only the site's frame." : "Nothing to check for completeness.", []));
  } else {
    const spec = PROPERTIES[family(main.type)] ?? PROPERTIES.WebPage!;
    const missing = spec.required.filter((k) => !has(main.item.props, k));
    const missingRecommended = spec.recommended.filter((k) => !has(main.item.props, k));
    const evidence: Evidence[] = [
      ...spec.required.map((k) => ({ label: k, detail: has(main.item.props, k) ? "present" : "missing (required)", status: (has(main.item.props, k) ? "pass" : "fail") as CheckStatus })),
      ...spec.recommended.map((k) => ({ label: k, detail: has(main.item.props, k) ? "present" : "missing (recommended)", status: (has(main.item.props, k) ? "pass" : "info") as CheckStatus })),
    ];
    checks.push(
      check(
        "schema_complete",
        missing.length ? "fail" : missingRecommended.length > spec.recommended.length / 2 ? "warn" : "pass",
        missing.length
          ? `The ${main.type} lacks ${missing.join(", ")}.`
          : missingRecommended.length
            ? `The ${main.type} has what's required; ${missingRecommended.join(", ")} would complete it.`
            : `The ${main.type} has every property expected.`,
        evidence,
      ),
    );
  }

  // Headings.
  const h1s = raw.headings.filter((h) => h.level === 1);
  const skips: string[] = [];
  for (let i = 1; i < raw.headings.length; i++) {
    const a = raw.headings[i - 1]!.level;
    const b = raw.headings[i]!.level;
    if (b > a + 1) skips.push(`h${a} → h${b} (“${raw.headings[i]!.text.slice(0, 60)}”)`);
  }
  const outline = raw.headings.slice(0, 12).map((h) => ({ label: `h${h.level}`, detail: h.text.slice(0, 120) || "(empty)" }));
  if (!h1s.length) checks.push(check("headings", "fail", "No h1: the page doesn't say what it is about in a heading.", outline));
  else if (!h1s[0]!.text) checks.push(check("headings", "fail", "The h1 is empty (an image or icon without text).", outline));
  else if (h1s.length > 1) checks.push(check("headings", "warn", `${h1s.length} h1 headings: one main heading reads clearest.`, outline));
  else if (skips.length) checks.push(check("headings", "warn", `One h1, but the outline skips levels: ${skips.slice(0, 2).join("; ")}.`, outline));
  else checks.push(check("headings", "pass", `One h1 (“${h1s[0]!.text.slice(0, 80)}”) and an outline without gaps.`, outline));

  // Title, description, canonical.
  const title = raw.title ?? "";
  if (!title) checks.push(check("title", "fail", "No <title>.", []));
  else if (input.otherTitles.includes(title)) checks.push(check("title", "warn", `“${title}” is also another watched page's title: each page's should be its own.`, []));
  else if (title.length > 70) checks.push(check("title", "warn", `${title.length} characters: answers and results cut titles around 60.`, [{ label: "Title", detail: title }]));
  else if (title.length < 10) checks.push(check("title", "warn", `“${title}” is too short to say what the page is.`, []));
  else checks.push(check("title", "pass", `“${title}” (${title.length} characters).`, []));

  const description = meta(raw, "description") ?? "";
  if (!description) checks.push(check("description", "fail", "No meta description.", []));
  else if (description.length < 50 || description.length > 160) {
    checks.push(check("description", "warn", `${description.length} characters: 50–160 reads best in results and answers.`, [{ label: "Description", detail: description.slice(0, 300) }]));
  } else checks.push(check("description", "pass", `${description.length} characters.`, [{ label: "Description", detail: description }]));

  const page = input.raw.finalUrl ?? input.url;
  if (!raw.canonical) checks.push(check("canonical", "warn", "No canonical link: crawlers guess which URL is the page.", []));
  else {
    let target: string | null = null;
    try {
      target = new URL(raw.canonical, page).toString();
    } catch {
      target = null;
    }
    if (!target) checks.push(check("canonical", "fail", `The canonical link “${raw.canonical.slice(0, 120)}” isn't a URL.`, []));
    else if (raw.canonicals > 1) checks.push(check("canonical", "warn", `${raw.canonicals} canonical links: crawlers may ignore them all.`, [{ label: "First", detail: target, url: target }]));
    else if (!/^https?:\/\//i.test(raw.canonical)) checks.push(check("canonical", "warn", "The canonical link is relative: write the full URL.", [{ label: "Canonical", detail: raw.canonical }]));
    else if (!sameUrl(target, page)) {
      checks.push(check("canonical", "warn", `Points to ${target}: crawlers may treat that page as this one and skip this URL.`, [{ label: "Canonical", detail: target, url: target }]));
    } else checks.push(check("canonical", "pass", "Points to itself.", [{ label: "Canonical", detail: target, url: target }]));
  }

  // A visible date, for pages whose subject has one.
  const metaDates = [meta(raw, "article:published_time"), meta(raw, "article:modified_time"), ...(main ? [main.item.props.datePublished, main.item.props.dateModified] : [])].filter(
    (v): v is string => typeof v === "string" && Boolean(v),
  );
  const visibleTime = raw.times.find((t) => t.text);
  const textDate = DATE_TEXT.exec(raw.text.slice(0, 20_000))?.[0];
  const dated = (main && (family(main.type) === "Article" || ["Event", "JobPosting", "Recipe"].includes(main.type))) || /\/(blog|news|articles?|posts?|stories|insights|press|guides?)\//i.test(new URL(page).pathname) || metaDates.length > 0;
  if (!dated) {
    checks.push(check("visible_date", "info", "Not scored for this kind of page: dates matter for articles, news and events.", visibleTime || textDate ? [{ label: "Shown", detail: visibleTime?.text ?? textDate }] : []));
  } else if (visibleTime || textDate) {
    checks.push(check("visible_date", "pass", `Shows a date (“${(visibleTime?.text ?? textDate)!.slice(0, 40)}”)${metaDates.length ? " and states it in metadata" : ""}.`, []));
  } else if (metaDates.length) {
    checks.push(check("visible_date", "warn", `A date is in the metadata (${metaDates[0]!.slice(0, 25)}) but not shown on the page.`, []));
  } else {
    checks.push(check("visible_date", "fail", "No date, shown or in metadata: readers and answers can't tell how current it is.", []));
  }

  // Brand and contact details.
  const brandSources = [title, meta(raw, "og:site_name") ?? "", h1s[0]?.text ?? "", ...items.filter((i) => i.types.some((t) => t === "Organization" || LOCAL.has(t))).map((i) => String(i.props.name ?? "")), raw.text.slice(0, 3000)].join(" \n ").toLowerCase();
  const brand = input.brands.find((b) => b.trim() && brandSources.includes(b.trim().toLowerCase()));
  const phones = new Set([...raw.tel, ...items.map((i) => i.props.telephone).filter((v): v is string => typeof v === "string")].map(digits).filter((d) => d.length >= 7));
  const homePhones = new Set(
    [...(input.home?.tel ?? []), ...(input.home?.jsonLd.flatMap((b) => b.items).map((i) => i.props.telephone) ?? []).filter((v): v is string => typeof v === "string")].map(digits).filter((d) => d.length >= 7),
  );
  const emails = new Set(raw.mailto);
  const homeEmails = new Set(input.home?.mailto ?? []);
  const strangers = [...phones].filter((p) => homePhones.size && !homePhones.has(p));
  const strangeEmails = [...emails].filter((e) => homeEmails.size && !homeEmails.has(e) && !e.endsWith(`@${[...homeEmails][0]!.split("@")[1]}`));
  const evidence: Evidence[] = [
    { label: "Brand", detail: brand ? `“${brand}” found` : `None of ${input.brands.slice(0, 3).map((b) => `“${b}”`).join(", ") || "the brand names"} found`, status: brand ? "pass" : "warn" },
    { label: "Phone numbers", detail: phones.size ? `${phones.size} (${strangers.length ? `${strangers.length} not on the home page` : "as on the home page"})` : "none", status: strangers.length ? "warn" : "pass" },
    { label: "Email addresses", detail: emails.size ? `${[...emails].slice(0, 3).join(", ")}${strangeEmails.length ? " (differs from the home page)" : ""}` : "none", status: strangeEmails.length ? "warn" : "pass" },
  ];
  if (!brand && (strangers.length || strangeEmails.length)) checks.push(check("brand_contact", "fail", "The brand name isn't on the page, and its contact details differ from the home page's.", evidence));
  else if (!brand) checks.push(check("brand_contact", "warn", "The brand name isn't in the title, the main heading, the structured data or the top of the page.", evidence));
  else if (strangers.length || strangeEmails.length) checks.push(check("brand_contact", "warn", "Contact details differ from the home page's: answers may quote either.", evidence));
  else checks.push(check("brand_contact", "pass", `Names “${brand}”${phones.size || emails.size ? ", with the same contact details as the home page" : ""}.`, evidence));

  const applicable = checks.filter((c) => c.status !== "info" && c.status !== "unknown");
  const weight = applicable.reduce((s, c) => s + c.weight, 0);
  const earned = applicable.reduce((s, c) => s + c.earned, 0);
  return { score: weight ? Math.round((earned / weight) * 100) : null, pageType: main?.type ?? null, renderedMethod: method, checks, error: weight ? null : "Nothing to score." };
}

// ---- the watched pages' scores for a day -------------------------------------------------

type PageFetch = { fetch_id: string; kind: string; page_id: string; url: string; status: number | null; error: string | null; final_url: string | null; body_key: string | null };

/** Scores every watched page from this run's fetches (since), and replaces the day's rows. */
export async function scoreWatchedPages(tx: Tx, site: { clientId: string; siteId: string }, day: string, since: Date, brands: string[], homePageId: string | null): Promise<number> {
  const { rows: watched } = await tx.query<{ page_id: string }>("select page_id::text from core.watched_pages where client_id = $1 and site_id = $2", [site.clientId, site.siteId]);
  const { rows: fetches } = await tx.query<PageFetch>(
    `select distinct on (page_id, kind) fetch_id::text, kind, page_id::text, url, status, error, final_url, body_key
       from raw.site_fetches
      where client_id = $1 and site_id = $2 and kind in ('page', 'page_rendered') and page_id is not null and requested_at >= $3
      order by page_id, kind, requested_at desc, fetch_id desc`,
    [site.clientId, site.siteId, since],
  );
  const of = (pageId: string, kind: string) => fetches.find((f) => f.page_id === pageId && f.kind === kind);
  const html = async (f: PageFetch | undefined) => (f?.body_key ? await fetchBody(f.body_key) : null);
  const homeFetch = homePageId ? of(homePageId, "page") : undefined;
  const homeHtml = homeFetch?.status === 200 ? await html(homeFetch) : null;
  const home = homeHtml ? readHtml(homeHtml) : null;
  const titles = new Map<string, string>();
  for (const w of watched) {
    const f = of(w.page_id, "page");
    const body = f?.status === 200 ? await html(f) : null;
    if (body) titles.set(w.page_id, readHtml(body).title ?? "");
  }
  let scored = 0;
  for (const w of watched) {
    const rawFetch = of(w.page_id, "page");
    if (!rawFetch) continue;
    const renderedFetch = of(w.page_id, "page_rendered");
    const result = scorePage({
      url: rawFetch.url,
      raw: { status: rawFetch.status, error: rawFetch.error, html: rawFetch.status === 200 ? await html(rawFetch) : null, finalUrl: rawFetch.final_url },
      rendered: renderedFetch ? { html: (await html(renderedFetch)) ?? "", error: renderedFetch.status === null ? (renderedFetch.error ?? "No answer.") : renderedFetch.error } : null,
      brands,
      home: w.page_id === homePageId ? null : home,
      otherTitles: [...titles].filter(([id, t]) => id !== w.page_id && t).map(([, t]) => t),
    });
    await tx.query("delete from facts.page_scores where client_id = $1 and site_id = $2 and page_id = $3 and day = $4", [site.clientId, site.siteId, w.page_id, day]);
    await tx.query(
      `insert into facts.page_scores (client_id, site_id, page_id, day, score_version, score, page_type, rendered_method, raw_fetch_id, rendered_fetch_id, checks, error, deriver_version)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [site.clientId, site.siteId, w.page_id, day, SCORE_VERSION, result.score, result.pageType?.slice(0, 100) ?? null, result.renderedMethod, rawFetch.fetch_id,
        renderedFetch?.fetch_id ?? null, JSON.stringify(result.checks), result.error?.slice(0, 500) ?? null, SCORE_DERIVER_VERSION],
    );
    scored++;
  }
  return scored;
}
