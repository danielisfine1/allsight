// The AI Readiness checks (D21), as the report lists them: what each one
// looks at, why it matters and how to fix it. The words live here, not in
// the stored results, so a clearer sentence reaches every past day too; a
// result can carry its own fix when the fix depends on the site (BD).
//
// pass / warn / fail are judged; info is a choice or an optional extra and is
// never scored (blocking training crawlers is the client's call; llms.txt is
// unconfirmed); unknown means AllSight couldn't check (nothing fetched yet,
// no logs, Cloudflare not connected).

import type { DecisionCategory } from "../api/contract.ts";

export type Area = "robots" | "llms_txt" | "sitemaps" | "page_controls" | "declared_vs_actual" | "cloudflare";

export type CheckDef = {
  id: string;
  area: Area;
  title: string;
  why: string;
  fix: string;
  /** Where the evidence comes from, as the provenance label names it. */
  source: "robots.txt fetch" | "Site fetch" | "Server logs" | "Cloudflare";
  category: DecisionCategory;
  optional?: boolean;
};

export const AREAS: Record<Area, string> = {
  robots: "robots.txt",
  llms_txt: "llms.txt",
  sitemaps: "Sitemaps",
  page_controls: "Page-level controls",
  declared_vs_actual: "Declared vs actual",
  cloudflare: "Cloudflare",
};

export const CHECKS: CheckDef[] = [
  {
    id: "robots.reachable",
    area: "robots",
    title: "robots.txt answers",
    why: "Crawlers read robots.txt before anything else. When it fails with a server error, RFC 9309 tells them to treat the whole site as off limits; OpenAI's crawlers also stop when it's refused.",
    fix: "Serve /robots.txt as a plain file with status 200 on the final host (https://www.…), without redirects, and make sure your host doesn't refuse it to bots.",
    source: "robots.txt fetch",
    category: "crawler_access",
  },
  {
    id: "robots.parses",
    area: "robots",
    title: "robots.txt parses cleanly",
    why: "A line crawlers can't read is skipped: a misspelt Disallow blocks nothing, and a rule before any User-agent line applies to no one.",
    fix: "Fix the lines listed: each directive is a field, a colon and a value, inside a group that starts with User-agent.",
    source: "robots.txt fetch",
    category: "crawler_access",
  },
  {
    id: "robots.server_config",
    area: "robots",
    title: "No server configuration in robots.txt",
    why: "Web-server configuration (.htaccess, nginx) pasted into robots.txt does nothing for crawlers, can push out the real rules and the Sitemap line, and shows anyone how your server is set up.",
    fix: "Replace the file with robots rules only: User-agent groups, Allow / Disallow lines and a Sitemap line. Server settings belong in .htaccess or the host's control panel.",
    source: "robots.txt fetch",
    category: "crawler_access",
  },
  {
    id: "robots.ai_search",
    area: "robots",
    title: "AI search crawlers may fetch the site",
    why: "Search crawlers (OAI-SearchBot, Claude-SearchBot, PerplexityBot, Googlebot, bingbot) build the indexes AI assistants cite from. Blocking one keeps the site out of that assistant's answers.",
    fix: "Allow the search crawlers you want to be cited by: remove their Disallow: / or add a group for them with Allow: /.",
    source: "robots.txt fetch",
    category: "crawler_access",
  },
  {
    id: "robots.ai_user",
    area: "robots",
    title: "AI assistants may fetch pages for people",
    why: "When someone asks ChatGPT, Claude or Perplexity about a page, a user fetcher (ChatGPT-User, Claude-User, Perplexity-User) reads it on their behalf. Blocking it means the assistant can't open your pages.",
    fix: "Allow the user fetchers: remove their Disallow: / or add a group for them with Allow: /.",
    source: "robots.txt fetch",
    category: "crawler_access",
  },
  {
    id: "robots.ai_training",
    area: "robots",
    title: "AI training crawlers",
    why: "Training crawlers (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot) collect pages to train models. Blocking them is a business choice: it doesn't remove you from AI search answers.",
    fix: "Decide which training crawlers to allow, and write it down as a group per crawler so the choice is explicit.",
    source: "robots.txt fetch",
    category: "crawler_access",
  },
  {
    id: "robots.sitemap_line",
    area: "robots",
    title: "robots.txt points to the sitemap",
    why: "A Sitemap line is how crawlers that never see Search Console find your sitemap, so they fetch known URLs instead of spidering for them.",
    fix: "Add a line such as “Sitemap: https://www.example.com/sitemap.xml” with the sitemap's full URL.",
    source: "robots.txt fetch",
    category: "sitemap",
  },
  {
    id: "robots.content_signals",
    area: "robots",
    title: "Content Signals",
    why: "Content Signals (search, ai-input, ai-train) say how your content may be used once fetched, beyond allowing the fetch. Optional, and a stated preference rather than an enforced rule.",
    fix: "If you want to state it, add “Content-Signal: search=yes, ai-input=yes, ai-train=no” (your choices) to the User-agent: * group.",
    source: "robots.txt fetch",
    category: "crawler_access",
    optional: true,
  },
  {
    id: "llms.exists",
    area: "llms_txt",
    title: "llms.txt",
    why: "llms.txt is a community proposal: a Markdown summary of the site with links to the pages that matter. Optional, and it is unconfirmed whether AI providers read it: neither OpenAI nor Google has said they do.",
    fix: "If you add one, serve /llms.txt as Markdown: “# Site name”, a “> one-line summary”, then “## Sections” of “- [Page](url): note” links.",
    source: "Site fetch",
    category: "sitemap",
    optional: true,
  },
  {
    id: "llms.format",
    area: "llms_txt",
    title: "llms.txt follows the format",
    why: "Readers of llms.txt expect the proposal's layout: an H1 with the site's name, a summary, and sections of links.",
    fix: "Fix the lines listed so the file has one H1 at the top and sections of “- [Name](url)” links.",
    source: "Site fetch",
    category: "sitemap",
    optional: true,
  },
  {
    id: "llms.links",
    area: "llms_txt",
    title: "llms.txt links work",
    why: "A broken link in llms.txt points readers at nothing.",
    fix: "Update or remove the links that don't answer 200.",
    source: "Site fetch",
    category: "sitemap",
    optional: true,
  },
  {
    id: "llms.requested",
    area: "llms_txt",
    title: "AI crawlers requesting llms.txt",
    why: "Whether any AI crawler actually asks for /llms.txt on your site, from your logs: the evidence that it is worth maintaining.",
    fix: "Nothing to fix: this is what your logs show.",
    source: "Server logs",
    category: "sitemap",
    optional: true,
  },
  {
    id: "sitemap.reachable",
    area: "sitemaps",
    title: "A sitemap answers",
    why: "A sitemap lists the pages you want crawled, so crawlers spend their requests on them instead of discovering pages link by link.",
    fix: "Publish an XML sitemap (most platforms generate one) and name it in robots.txt.",
    source: "Site fetch",
    category: "sitemap",
  },
  {
    id: "sitemap.valid",
    area: "sitemaps",
    title: "The sitemap is valid",
    why: "Crawlers drop sitemaps they can't read, and entries without a full URL.",
    fix: "Fix the problems listed: a <urlset> or <sitemapindex> in the sitemaps.org namespace, absolute URLs on the site's own host, at most 50,000 entries per file.",
    source: "Site fetch",
    category: "sitemap",
  },
  {
    id: "sitemap.lastmod",
    area: "sitemaps",
    title: "lastmod says when pages changed",
    why: "Crawlers use lastmod to decide what to fetch again. A date that is the same on every URL (the day the sitemap was built) teaches them to ignore it.",
    fix: "Set lastmod to when each page's content last changed, or leave it out rather than writing the build date everywhere.",
    source: "Site fetch",
    category: "sitemap",
  },
  {
    id: "sitemap.urls_ok",
    area: "sitemaps",
    title: "Sitemap URLs answer 200",
    why: "Every URL in a sitemap that redirects, is missing or is set to noindex costs crawlers a request and tells them the sitemap isn't reliable.",
    fix: "List only final, indexable URLs: replace redirected ones with their target, and remove missing or noindex pages.",
    source: "Site fetch",
    category: "sitemap",
  },
  {
    id: "controls.noindex",
    area: "page_controls",
    title: "Pages aren't hidden with noindex",
    why: "noindex (a meta robots tag or an X-Robots-Tag header, for all crawlers or one by name) keeps a page out of search indexes, and so out of AI answers that cite from them, even when robots.txt allows it.",
    fix: "Remove noindex from the pages listed, unless you mean to hide them.",
    source: "Site fetch",
    category: "technical_seo",
  },
  {
    id: "controls.nosnippet",
    area: "page_controls",
    title: "Pages can be quoted",
    why: "nosnippet, max-snippet:0 and data-nosnippet stop search engines from quoting the text, which AI Overviews and Copilot rely on to cite a page.",
    fix: "Remove nosnippet or max-snippet:0 where you want to be quoted; keep data-nosnippet for what really shouldn't be.",
    source: "Site fetch",
    category: "technical_seo",
  },
  {
    id: "actual.refusals",
    area: "declared_vs_actual",
    title: "Crawlers get what robots.txt allows",
    why: "robots.txt can allow a crawler while the server still refuses it (401, 403, 429): a firewall, a bot filter or the host's rate limit. The crawler experiences a block either way.",
    fix: "Find what refuses the crawlers listed (a WAF rule, bot protection, the host's AI-crawler throttle) and let them through.",
    source: "Server logs",
    category: "crawler_access",
  },
  {
    id: "actual.robots_fetch",
    area: "declared_vs_actual",
    title: "Crawlers can read robots.txt",
    why: "When a crawler's own robots.txt request is refused or fails, many treat the whole site as off limits for a while, whatever the file says.",
    fix: "Make sure /robots.txt is never refused or rate-limited, for any user agent.",
    source: "Server logs",
    category: "crawler_access",
  },
  {
    id: "actual.redirects",
    area: "declared_vs_actual",
    title: "Few crawler requests are redirects",
    why: "Every redirect is a second request, and both count against a crawler's budget and the host's rate limits.",
    fix: "Link, list in the sitemap and canonicalise the final form of every URL (https, the www or bare host you use, the trailing slash you use).",
    source: "Server logs",
    category: "technical_seo",
  },
  {
    id: "actual.disallowed_fetched",
    area: "declared_vs_actual",
    title: "Crawlers respect what robots.txt disallows",
    why: "A crawler that says it honours robots.txt but fetches disallowed pages is worth knowing about. User-triggered fetchers may ignore robots.txt by their operators' own rules.",
    fix: "If the robots.txt rule is what you want, block the crawler at the server or Cloudflare too.",
    source: "Server logs",
    category: "crawler_access",
  },
  {
    id: "cloudflare.blocks",
    area: "cloudflare",
    title: "Cloudflare doesn't block what robots.txt allows",
    why: "Cloudflare's bot settings (AI Crawl Control, Bot Fight Mode, WAF rules) can refuse crawlers at the edge that your robots.txt invites.",
    fix: "In Cloudflare, allow the crawlers listed under AI Crawl Control, or exempt them from the rule that blocks them.",
    source: "Cloudflare",
    category: "edge_permissions",
  },
];

export const CHECK_IDS = CHECKS.map((c) => c.id);

export const checkDef = (id: string): CheckDef | undefined => CHECKS.find((c) => c.id === id);
