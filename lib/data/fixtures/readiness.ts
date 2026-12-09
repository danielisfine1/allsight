// AI Readiness for a demo site (DEMO_DATA=1): the robots.txt checks and the
// access per crawler from the fixture's robots.txt (./robots.ts reads it as
// crawlers do), the other areas as a healthy site with one sitemap warning,
// and the home page's structure score. The words are shorter than the
// server's (server/src/readiness/checks.ts): enough to review the screen.

import { addDays, type IsoDate } from "@/lib/dates";
import type { CheckStatus, PageScore, ReadinessArea, ReadinessCheck, ReadinessReport } from "../types";
import { at, type Ctx } from "./common";
import { CRAWLERS } from "./crawler-catalog";
import { robotsFile, robotsGroups, robotsSince } from "./crawlers";
import { sourceStatus } from "./generate";
import { accessForSite } from "./robots";
import { sitePages } from "./sitepages";

const history = (ctx: Ctx, status: CheckStatus): { day: IsoDate; status: CheckStatus }[] =>
  Array.from({ length: 30 }, (_, i) => ({ day: addDays(ctx.today, i - 29), status }));

function check(ctx: Ctx, id: string, area: ReadinessArea, title: string, status: CheckStatus, summary: string, why: string, fix: string): ReadinessCheck {
  const judged = status === "fail" || status === "warn";
  return {
    id,
    area,
    title,
    status,
    summary,
    why,
    fix: status === "pass" || status === "unknown" ? null : fix,
    evidence: [],
    provenance: "measured",
    source: area === "declared_vs_actual" ? "Server logs" : area === "robots" ? "robots.txt fetch" : "Site fetch",
    optional: area === "llms_txt",
    since: addDays(ctx.today, -29),
    history: history(ctx, status),
    decision: judged ? { title: `${title}: fixed`, category: area === "sitemaps" ? "sitemap" : area === "page_controls" ? "technical_seo" : "crawler_access", platforms: [], urls: [] } : null,
  };
}

export function demoReadiness(ctx: Ctx): ReadinessReport {
  const fetch = sourceStatus(ctx, "site_fetch");
  const file = robotsFile(ctx);
  const groups = robotsGroups(ctx);
  const since = robotsSince(ctx);
  const policies = CRAWLERS.map((crawler) => ({
    crawler,
    access: file ? accessForSite(groups, crawler.token, since) : { state: "unknown" as const },
    group: file ? "Read from the fixture's robots.txt." : "robots.txt isn't read yet.",
  }));
  const blocked = policies.filter((p) => p.access.state === "disallowed");
  const searchBlocked = blocked.filter((p) => p.crawler.purpose === "search_index" || p.crawler.purpose === "user_fetch");
  const checks: ReadinessCheck[] = file
    ? [
        check(ctx, "robots.reachable", "robots", "robots.txt answers", "pass", "Answers 200 at the site's own address, with no redirects.", "Crawlers read robots.txt before anything else.", "Serve /robots.txt with status 200."),
        check(ctx, "robots.parses", "robots", "robots.txt parses cleanly", "pass", `Parses cleanly: ${file.lines.length} lines.`, "A line crawlers can't read is skipped.", "Fix the lines listed."),
        check(
          ctx,
          "robots.ai_search",
          "robots",
          "AI search crawlers may fetch the site",
          searchBlocked.length ? "fail" : "pass",
          searchBlocked.length ? `Blocks ${searchBlocked.map((p) => p.crawler.token).join(", ")} on every page.` : "Allows every AI search crawler on every page.",
          "Search crawlers build the indexes AI assistants cite from.",
          "Allow the search crawlers you want to be cited by.",
        ),
        check(
          ctx,
          "robots.ai_training",
          "robots",
          "AI training crawlers",
          "info",
          blocked.length ? `Opts out of training by ${blocked.map((p) => p.crawler.token).join(", ")}. A choice, not a fault.` : "Allows every training crawler. A choice.",
          "Blocking training crawlers is a business choice.",
          "Decide which training crawlers to allow.",
        ),
        check(
          ctx,
          "robots.sitemap_line",
          "robots",
          "robots.txt points to the sitemap",
          file.lines.some((l) => /^sitemap:/i.test(l)) ? "pass" : "warn",
          file.lines.some((l) => /^sitemap:/i.test(l)) ? "Names 1 sitemap." : "No Sitemap line.",
          "A Sitemap line is how crawlers find your sitemap.",
          "Add a Sitemap line with the sitemap's full URL.",
        ),
        check(ctx, "llms.exists", "llms_txt", "llms.txt", "info", "No llms.txt. Optional: no major AI provider has confirmed reading it.", "llms.txt is a community proposal.", "If you add one, follow llmstxt.org."),
        check(ctx, "sitemap.reachable", "sitemaps", "A sitemap answers", "pass", `https://${ctx.profile.site.primaryHost}/sitemap.xml answers with 42 URLs.`, "A sitemap lists the pages you want crawled.", "Publish an XML sitemap."),
        check(ctx, "sitemap.lastmod", "sitemaps", "lastmod says when pages changed", "warn", "Every URL has the same lastmod: the day the sitemap was built.", "Crawlers use lastmod to decide what to fetch again.", "Set lastmod to when each page last changed."),
        check(ctx, "controls.noindex", "page_controls", "Pages aren't hidden with noindex", "pass", "No noindex: 1 page checked.", "noindex keeps a page out of indexes.", "Remove noindex where you want to be found."),
        check(ctx, "actual.refusals", "declared_vs_actual", "Crawlers get what robots.txt allows", "pass", "AI crawlers got through: refusals under 5% for each.", "robots.txt can allow a crawler while the server refuses it.", "Find what refuses the crawlers listed."),
      ]
    : [];
  const statuses: CheckStatus[] = ["pass", "warn", "fail", "info", "unknown"];
  return {
    checkedAt: file ? at(ctx, 0, "06:00") : null,
    state: file ? "done" : "never",
    stateNote: null,
    counts: Object.fromEntries(statuses.map((s) => [s, checks.filter((c) => c.status === s).length])) as Record<CheckStatus, number>,
    checks,
    robots: { file, policies, versions: [] },
    files: file ? [{ kind: "robots_txt", url: file.url, status: 200, error: null, fetchedAt: file.fetchedAt, bytes: file.lines.join("\n").length, redirects: 0 }] : [],
    pages: { watched: file ? [{ pageId: "p_home", path: "/", score: 81, delta: 6, checkedAt: ctx.today, error: null, failing: ["Brand and contact details"] }] : [], limit: 25, renderer: true, scoreVersion: "page_score@1" },
    userAgent: "Mozilla/5.0 (compatible; AllSightBot/1.0; +https://allsight.example.com/docs/bot)",
    sources: [fetch, sourceStatus(ctx, "logs")],
    canEdit: true,
  };
}

export function demoPageScore(ctx: Ctx, pageId: string): PageScore | null {
  const page = sitePages(ctx.profile).find((p) => p.id === pageId);
  if (!page) return null;
  const home = pageId === "p_home";
  const c = (id: PageScore["checks"][number]["id"], title: string, status: CheckStatus, weight: number, summary: string) => ({
    id,
    title,
    status,
    weight,
    earned: status === "pass" ? weight : status === "warn" ? weight / 2 : 0,
    summary,
    why: "",
    fix: status === "pass" || status === "info" ? null : "See the check's evidence.",
    evidence: [],
  });
  return {
    pageId,
    path: page.path,
    watched: home,
    canEdit: true,
    limitReached: false,
    limit: 25,
    // 72.5 of the 90 points that apply.
    score: home ? 81 : null,
    version: "page_score@1",
    formula: "Each check earns its weight when it passes, half when it warns and nothing when it fails; checks that don't apply to the page are left out. Score = points earned ÷ points that apply × 100.",
    checkedAt: home ? ctx.today : null,
    pageType: home ? "LocalBusiness" : null,
    method: home ? "headless_browser" : null,
    checks: home
      ? [
          c("js_readable", "Readable without JavaScript", "pass", 25, "97% of the text a browser shows is in the HTML your server sends."),
          c("schema_present", "Structured data present", "pass", 8, "LocalBusiness, WebSite in 1 JSON-LD block."),
          c("schema_valid", "Structured data valid", "pass", 6, "Every JSON-LD block parses."),
          c("schema_complete", "Structured data complete for the page type", "warn", 8, "The Bakery has what's required; openingHoursSpecification, geo would complete it."),
          c("headings", "Headings", "pass", 10, "One h1 and an outline without gaps."),
          c("title", "Title", "pass", 8, `“${page.title}”.`),
          c("description", "Description", "warn", 7, "182 characters: 50–160 reads best."),
          c("canonical", "Canonical URL", "pass", 8, "Points to itself."),
          c("visible_date", "A visible date", "info", 10, "Not scored for this kind of page."),
          c("brand_contact", "Brand and contact details", "fail", 10, "The brand name isn't in the title, the main heading or the structured data."),
        ]
      : [],
    history: home ? Array.from({ length: 14 }, (_, i) => ({ day: addDays(ctx.today, i - 13), score: i < 7 ? 75 : 81 })) : [],
    error: null,
    checking: false,
  };
}
