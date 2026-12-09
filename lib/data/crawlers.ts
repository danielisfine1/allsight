import "server-only";
import type { IsoDate } from "@/lib/dates";
import { callServer } from "@/lib/server";
import { demo, isDemoSite } from "./demo";
import { crawlerRows, robotsFile } from "./fixtures/crawlers";
import { sourceStatus } from "./fixtures/generate";
import type { CrawlersReport, Filter } from "./types";

// The Crawlers section's table (04 C2). Its chart is the universal query
// (./index.ts query, breakdown platform or crawler).
//
//   getCrawlers   POST /internal/crawlers   (contract-for-backend §6 "Crawlers"; server/src/api/crawlers.ts)

export async function getCrawlers(
  userId: string,
  request: { siteId: string; range: { from: IsoDate; to: IsoDate }; compare: { from: IsoDate; to: IsoDate } | null; filters: Filter[] },
): Promise<CrawlersReport> {
  if (!isDemoSite(request.siteId)) return callServer<CrawlersReport>("/internal/crawlers", { userId, ...request });
  const ctx = demo(request.siteId);
  const logs = sourceStatus(ctx, "logs");
  const ready = logs.status !== "not_connected" && logs.status !== "awaiting_first_data";
  return {
    rows: ready ? crawlerRows(ctx, request.range, request.compare, request.filters) : [],
    robots: robotsFile(ctx),
    sources: [logs, sourceStatus(ctx, "site_fetch")],
  };
}
