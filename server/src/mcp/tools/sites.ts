// list_sites and get_site_overview: the switcher's scope and the Site
// Overview (D11), through the same functions as the web app's /internal
// reads (api/scope.ts, api/query.ts, api/overview.ts), so the numbers are the
// UI's numbers.
//
// The overview's headline is the discovery path, three stages with concrete
// numbers: crawled (the site's server logs, else Cloudflare), mentioned and
// cited (prompt runs, via API), referred (the site's primary traffic source:
// its server logs' AI-referred landings or GA4's sessions; without one, said
// so, never a zero). The visibility score is secondary, with its formula. Then
// what needs attention and what changed in the last 7 days.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { AnalyticsQuery, MetricId, SourceStatus } from "../../api/contract.ts";
import { getAttention, getChanges } from "../../api/overview.ts";
import { analyticsQuery, compareRange } from "../../api/query.ts";
import { getScope } from "../../api/scope.ts";
import { compareArg, parseRange, rangeArg, resolveSite, siteArg } from "../args.ts";
import { API_SURFACE_NOTE, IsoDay, Measure, measureOf, Provenance, Range, SiteRef, SourceOut, toSource } from "../shapes.ts";
import type { Principal } from "../tokens.ts";
import { addTool } from "../tool.ts";

const SiteSummary = z.object({
  id: z.string(),
  host: z.string(),
  hosts: z.array(z.string()),
  timezone: z.string(),
  health: z.string(),
  healthNote: z.string(),
  setup: z.object({ done: z.number(), total: z.number() }),
});

const ListSitesOutput = z.object({
  organizations: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      role: z.string().describe("The user's role: owner, admin, specialist, viewer or client_viewer."),
      clients: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          slug: z.string(),
          implicit: z.boolean().describe("true: a direct business's own client, not shown as a client in the app."),
          sites: z.array(SiteSummary),
        }),
      ),
    }),
  ),
});

const CRAWLED: MetricId[] = ["crawler_requests", "crawler_urls_unique", "crawler_blocked"];
const ANSWERED: MetricId[] = ["mention_rate", "citation_rate", "citations"];
const REFERRED: MetricId[] = ["ai_referral_sessions"];

const OverviewOutput = z.object({
  site: SiteRef,
  range: Range,
  compare: z.object({ mode: z.string(), from: IsoDay, to: IsoDay }).nullable(),
  discoveryPath: z.object({
    crawled: z.array(Measure).describe("AI crawlers fetching the site's pages."),
    mentionedAndCited: z.array(Measure).describe("AI answers naming the brand and citing the site's pages, from prompt runs through the providers' APIs."),
    referred: z.array(Measure).describe("Visits that arrive from AI assistants."),
  }),
  visibilityScore: Measure.describe("Secondary to the discovery path: 100 × (0.6 × mention rate + 0.4 × citation rate), averaged over prompt × engine cells with at least 5 runs. Comparable only across the same engines and prompts."),
  needsAttention: z.array(z.object({ severity: z.string(), title: z.string(), evidence: z.string(), provenance: Provenance })),
  whatChanged: z
    .array(
      z.object({
        direction: z.string(),
        text: z.string(),
        provenance: Provenance.optional(),
        significant: z.boolean().optional(),
        metric: z.string().optional(),
        platform: z.string().optional(),
      }),
    )
    .describe("The last 7 complete days against the 7 before; crawler moves of 30% or more, rate changes that are significant."),
  sources: z.array(SourceOut),
  notes: z.array(z.string()),
});

export function registerSiteTools(server: McpServer, { userId }: Principal) {
  addTool(
    server,
    "list_sites",
    {
      title: "List sites",
      description: "The organizations, clients and sites you can see in AllSight, with each site's health and setup progress. Start here to find a site's host or id.",
      input: z.strictObject({}),
      output: ListSitesOutput,
    },
    async () => {
      const scope = await getScope({ userId });
      return {
        organizations: scope.organizations.map((o) => ({
          id: o.id,
          name: o.name,
          slug: o.slug,
          role: o.role,
          clients: o.clients.map((c) => ({
            id: c.id,
            name: c.name,
            slug: c.slug,
            implicit: c.implicit,
            sites: c.sites.map((s) => ({
              id: s.id,
              host: s.primaryHost,
              hosts: s.hosts,
              timezone: s.timezone,
              health: s.health,
              healthNote: s.healthNote,
              setup: s.onboarding,
            })),
          })),
        })),
      };
    },
  );

  addTool(
    server,
    "get_site_overview",
    {
      title: "Site overview",
      description:
        "A site's AI discovery path for a range of days: crawled (AI crawler requests and pages, from the site's server logs when it has them, else Cloudflare), mentioned and cited (how often AI answers name the brand and cite the site, from prompt runs via API), and referred (AI-referred visits). Each number carries its provenance; sampled rates come as k of n runs with a 95% interval. Also what needs attention and what changed in the last 7 days.",
      input: z.strictObject({ site: siteArg, range: rangeArg, compare: compareArg }),
      output: OverviewOutput,
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      const range = parseRange(args.range, site.today);
      const query: AnalyticsQuery = {
        scope: { siteIds: [site.id] },
        metrics: [...CRAWLED, ...ANSWERED, ...REFERRED, "visibility_score"],
        breakdown: [],
        filters: [],
        range: { from: range.from, to: range.to, tz: "site" },
        compare: { mode: args.compare ?? "previous_period" },
        grain: "day",
        unsupported: "ignore_and_flag",
      };
      const answer = await analyticsQuery({ userId, ...query });
      const [attention, changes] = [await getAttention({ userId, siteId: site.id }), await getChanges({ userId, siteId: site.id, filters: [] })];

      const status = (source: string) => answer.sources.find((s) => s.source === source)!;
      const statusFor = (metric: MetricId): SourceStatus =>
        CRAWLED.includes(metric)
          ? status("cloudflare")
          : REFERRED.includes(metric)
            ? // The site's primary traffic source (W5-D, server logs or GA4): the series says which; without one, nothing has data and GA4 is what to connect.
              status(answer.series.find((s) => s.metric === metric)?.source ?? "ga4")
            : status("prompt_runs");
      const measure = (metric: MetricId) =>
        measureOf(metric, answer.series.find((s) => s.metric === metric && !Object.keys(s.key).length), statusFor(metric), range.from);
      const cmp = compareRange(query);
      const answered = status("prompt_runs").status !== "not_connected";

      return {
        site: { id: site.id, host: site.host, timezone: site.timezone },
        range,
        compare: cmp ? { mode: query.compare.mode, ...cmp } : null,
        discoveryPath: { crawled: CRAWLED.map(measure), mentionedAndCited: ANSWERED.map(measure), referred: REFERRED.map(measure) },
        visibilityScore: measure("visibility_score"),
        needsAttention: attention.map((a) => ({ severity: a.severity, title: a.title, evidence: a.evidence, provenance: a.provenance })),
        whatChanged: changes.map((c) => ({
          direction: c.direction,
          text: c.text,
          ...(c.provenance ? { provenance: c.provenance } : {}),
          ...(c.significant === undefined ? {} : { significant: c.significant }),
          ...(c.metric ? { metric: c.metric } : {}),
          ...(c.platform ? { platform: c.platform } : {}),
        })),
        sources: answer.sources.map(toSource),
        notes: [
          ...(answered ? [API_SURFACE_NOTE] : []),
          "Numbers from different sources are never added together. A change is a before/after difference, not a cause.",
        ],
      };
    },
  );
}
