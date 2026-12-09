// get_readiness: the AI Readiness report (D21, api/readiness.ts) for an
// assistant: every check with its status, what was found and how to fix it,
// each AI crawler's access under the robots.txt in force, and the scored
// pages. The same report the Readiness screen reads, through the same tenant
// check.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { readinessReport } from "../../api/readiness.ts";
import { siteInfo } from "../../api/sources.ts";
import { READ, withTenant } from "../../tenant.ts";
import { resolveSite, siteArg } from "../args.ts";
import { IsoDay, Provenance, provenanceNote, SiteRef } from "../shapes.ts";
import type { Principal } from "../tokens.ts";
import { addTool } from "../tool.ts";

const Status = z.enum(["pass", "warn", "fail", "info", "unknown"]).describe("pass / warn / fail are judged; info is a choice or an optional extra, never scored; unknown: AllSight couldn't check it.");

const Output = z.object({
  site: SiteRef,
  checkedAt: z.string().nullable().describe("When AllSight last fetched the site (it does daily)."),
  counts: z.object({ pass: z.number(), warn: z.number(), fail: z.number(), info: z.number(), unknown: z.number() }),
  checks: z.array(
    z.object({
      id: z.string(),
      area: z.string(),
      title: z.string(),
      status: Status,
      summary: z.string(),
      why: z.string(),
      fix: z.string().nullable(),
      optional: z.boolean(),
      since: IsoDay.nullable(),
      provenance: Provenance,
      provenanceNote: z.string(),
      evidence: z.array(z.object({ label: z.string(), detail: z.string().optional(), line: z.number().optional(), url: z.string().optional() })),
    }),
  ),
  crawlerAccess: z.array(
    z.object({
      crawler: z.string(),
      name: z.string(),
      platform: z.string(),
      purpose: z.string(),
      access: z.enum(["allowed", "partial", "disallowed", "unknown"]),
      rule: z.string().nullable().describe("The robots.txt rule that decides it."),
      line: z.number().nullable(),
      since: IsoDay.nullable(),
    }),
  ),
  pages: z.array(z.object({ path: z.string(), score: z.number().nullable(), checkedAt: IsoDay.nullable(), failing: z.array(z.string()) })).describe("Pages scored for structure (page_score@1): a checklist of how the page is built, never a prediction of citations."),
  notes: z.array(z.string()),
});

export function registerReadinessTools(server: McpServer, { userId }: Principal) {
  addTool(
    server,
    "get_readiness",
    {
      title: "AI Readiness",
      description:
        "Whether a site's AI-facing configuration is right, as AllSight checks it daily: robots.txt (parses, rules per AI crawler and purpose, Sitemap line, server config pasted by mistake, Content Signals), llms.txt (optional), sitemaps, page-level controls (noindex, nosnippet), what crawlers actually got from the server (refusals robots.txt allows, robots.txt itself refused, redirects), Cloudflare edge blocks, and the structure scores of the pages the client picked.",
      input: z.strictObject({ site: siteArg }),
      output: Output,
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      return withTenant(userId, { siteId: site.id, roles: READ }, async (tx, { clientId }) => {
        const r = await readinessReport(tx, await siteInfo(tx, clientId!, site.id), undefined);
        const notes = [
          "AllSight's fetcher identifies itself and never impersonates an AI crawler: what crawlers got comes from the site's logs (the declared vs actual checks).",
          "llms.txt is optional: no major AI provider has confirmed reading it.",
        ];
        if (!r.checkedAt) notes.unshift("AllSight hasn't fetched this site yet: it does once a day.");
        return {
          site: { id: site.id, host: site.host, timezone: site.timezone },
          checkedAt: r.checkedAt,
          counts: r.counts,
          checks: r.checks.map((c) => ({
            id: c.id,
            area: c.area,
            title: c.title,
            status: c.status,
            summary: c.summary,
            why: c.why,
            fix: c.fix,
            optional: c.optional,
            since: c.since,
            provenance: c.provenance,
            provenanceNote: provenanceNote(c.provenance, c.source === "Server logs" ? "logs" : c.source === "Cloudflare" ? "cloudflare" : "site_fetch"),
            evidence: c.evidence.map((e) => ({ label: e.label, ...(e.detail ? { detail: e.detail } : {}), ...(e.line !== undefined ? { line: e.line } : {}), ...(e.url ? { url: e.url } : {}) })),
          })),
          crawlerAccess: r.robots.policies.map((p) => ({
            crawler: p.crawler.id,
            name: p.crawler.token,
            platform: p.crawler.platform,
            purpose: p.crawler.purpose,
            access: p.access.state,
            rule: p.access.rule ?? null,
            line: p.access.line ?? null,
            since: p.access.since ?? null,
          })),
          pages: r.pages.watched.map((w) => ({ path: w.path, score: w.score, checkedAt: w.checkedAt, failing: w.failing })),
          notes,
        };
      }, { snapshot: true });
    },
  );
}
