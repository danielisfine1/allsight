// The AllSight MCP server (D24): one McpServer per request, acting for the
// token's user. Every tool reads through the same functions and tenant checks
// as the web app's /internal calls, so a token sees exactly what its user
// sees. All tools are read-only except log_decision, which a read-only token
// doesn't get. The instructions tell the assistant how to read the numbers.

import { McpServer } from "@modelcontextprotocol/server";
import type { Principal } from "./tokens.ts";
import { registerAnswerTools } from "./tools/answers.ts";
import { registerCrawlerTools } from "./tools/crawlers.ts";
import { registerDecisionTools } from "./tools/decisions.ts";
import { registerPageTools } from "./tools/pages.ts";
import { registerReadinessTools } from "./tools/readiness.ts";
import { registerSiteTools } from "./tools/sites.ts";

export const INSTRUCTIONS = `AllSight measures how AI systems discover a website: AI crawlers fetching its pages, AI answers naming the brand and citing its pages, and visits referred by AI assistants. Start with list_sites, then get_site_overview.

How to read and repeat the numbers:
- Every number has a provenance class. Say it when you quote the number: measured (observed by AllSight), reported (a provider's own numbers, e.g. Cloudflare's, under its sampling and definitions), sampled (from a limited number of prompt runs), estimated (calculated or modelled), ai_generated (written by an AI model).
- Sampled rates come as k of n runs with a 95% interval: quote them that way ("named in 12 of 30 runs, 25–57%"), never as a bare percentage. Under 5 runs there is no percentage.
- Prompt runs go through the providers' APIs ("via API"). They are not what a person sees in ChatGPT, Claude or Perplexity; say so when you report them.
- available: false means AllSight doesn't have that number (the reason says why). It is not zero; don't report it as zero. Days in gaps have no data.
- A change with "significant" was tested; one without it wasn't. Numbers from different sources are never added together.
- Decisions carry an evidence label from a before/after comparison. Use the label and its sentence as given. Never say a decision caused, drove or led to a change: the labels only say what the data supports, and only a controlled test shows cause.`;

export function buildServer(principal: Principal): McpServer {
  const server = new McpServer({ name: "allsight", title: "AllSight", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  registerSiteTools(server, principal);
  registerCrawlerTools(server, principal);
  registerPageTools(server, principal);
  registerAnswerTools(server, principal);
  registerDecisionTools(server, principal);
  registerReadinessTools(server, principal);
  return server;
}
