// The zone's WAF rules in AI Readiness's Cloudflare check (D21 "AI crawler
// blocks that contradict robots.txt"): which AI crawlers Cloudflare's rules
// block (AllSight's own, Cloudflare's AI Crawl Control rule, any other rule
// naming them, the "Block AI bots" setting), from the last read of the zone,
// set against what robots.txt allows. The check's refusal counts from
// Cloudflare's analytics stay; this adds what the configuration says.

import { actionable, verdict } from "../cloudflare/crawler-rules.ts";
import { CRAWLERS, type Crawler } from "../crawlers/registry.ts";
import type { RobotsView } from "../sitefetch/snapshots.ts";
import type { Tx } from "../tenant.ts";
import { edgeConnection, inForce, loadSnapshot } from "./zone.ts";

export type EdgeRules = { readAt: Date; blocks: { crawler: Crawler; by: string; partial: boolean }[] };

/** The AI crawlers the zone's rules block, as last read; null when Cloudflare isn't connected or its rules can't be read. */
export async function edgeRules(tx: Tx, clientId: string, siteId: string): Promise<EdgeRules | null> {
  const conn = await edgeConnection(tx, clientId, siteId);
  if (!conn) return null;
  const force = await inForce(tx, clientId, siteId);
  const snap = await loadSnapshot(tx, clientId, siteId, conn.connectionId, force.ruleIds);
  if (!snap?.canRead) return null;
  const blocks: EdgeRules["blocks"] = [];
  for (const crawler of CRAWLERS.filter(actionable)) {
    const v = verdict(force.entries, snap.zone, snap.bot, crawler, { kind: "site" });
    if (v.state !== "blocked" && v.state !== "partial") continue;
    const by = v.by.kind === "ai_crawl_control" ? "Cloudflare's AI Crawl Control rule" : v.by.kind === "bot_settings" ? `Cloudflare's "Block AI bots" setting` : v.by.kind === "allsight" ? "AllSight's block rule" : `the rule "${v.by.name}"`;
    blocks.push({ crawler, by, partial: v.state === "partial" });
  }
  return { readAt: snap.readAt, blocks };
}

type Status = "pass" | "warn" | "fail" | "info" | "unknown";
type Result = { id: string; status: Status; summary: string; evidence: { label: string; detail?: string; status?: Status }[]; platforms?: string[] };

const RANK: Status[] = ["unknown", "info", "pass", "warn", "fail"];

/** The Cloudflare check with the zone's rules added: a crawler robots.txt allows but the rules block fails it (partly: warns). */
export function withEdgeRules<R extends Result>(result: R, edge: EdgeRules | null, view: RobotsView, uiPlatform: (p: string) => boolean): R {
  if (!edge || !view.hosts.size) return result;
  const read = edge.readAt.toISOString().slice(0, 10);
  const conflicts = edge.blocks.filter((b) => view.site(b.crawler.token).state !== "disallowed");
  if (!conflicts.length) {
    const evidence = [...result.evidence, { label: "WAF rules", detail: `No Cloudflare rule blocks an AI crawler robots.txt allows (rules read ${read}).`, status: "pass" as const }];
    if (result.status === "unknown" || result.status === "info") return { ...result, status: "pass", summary: `Cloudflare's rules block no AI crawler robots.txt allows. ${result.status === "info" ? result.summary : ""}`.trim(), evidence };
    return { ...result, evidence };
  }
  const evidence = conflicts.map((b) => ({
    label: b.crawler.token,
    detail: `${b.partial ? "blocked on some paths" : "blocked"} at the edge by ${b.by}, although robots.txt allows it (rules read ${read})`,
    status: (b.partial ? "warn" : "fail") as Status,
  }));
  const worst = evidence.some((e) => e.status === "fail") ? "fail" : "warn";
  const status = RANK.indexOf(worst) > RANK.indexOf(result.status) ? worst : result.status;
  const first = conflicts[0]!;
  const summary = `${first.crawler.token} is ${first.partial ? "partly " : ""}blocked by ${first.by} although robots.txt allows it${conflicts.length > 1 ? `; ${conflicts.length - 1} more` : ""}.`;
  const platforms = [...new Set([...(result.platforms ?? []), ...conflicts.map((b) => b.crawler.platform).filter(uiPlatform)])];
  return { ...result, status, summary: result.status === "fail" || result.status === "warn" ? `${summary} ${result.summary}` : summary, evidence: [...evidence, ...result.evidence], platforms };
}
