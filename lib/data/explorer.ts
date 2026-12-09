import "server-only";
import type { IsoDate } from "@/lib/dates";
import { callServer, ServerError } from "@/lib/server";
import { demo, isDemoSite } from "./demo";
import { demoExplore, demoExplorerValues } from "./fixtures/explorer";
import type {
  ExplorerDimension,
  ExplorerQuery,
  ExplorerResponse,
  ExplorerRows,
  ExplorerRowsQuery,
  FacetValue,
  SavedView,
  SavedViewInput,
  SavedViewList,
} from "./types";

// The Explorer (W5-F, uiux 05 §2.2): any metric by up to two dimensions,
// the values a filter can take, the rows behind a point, and saved views
// (server/src/api/explorer*.ts). A demo site's answers come from the
// fixtures (./demo.ts): its universal query, no rows, no saved views.
//
//   explore             POST /internal/explorer/query
//   getExplorerValues   POST /internal/explorer/values
//   getExplorerRows     POST /internal/explorer/rows
//   listViews           POST /internal/explorer/views/list
//   saveView            POST /internal/explorer/views/save
//   deleteView          POST /internal/explorer/views/delete

export async function explore(userId: string, query: ExplorerQuery): Promise<ExplorerResponse> {
  if (!isDemoSite(query.siteId)) return callServer<ExplorerResponse>("/internal/explorer/query", { userId, ...query }, { timeoutMs: 30_000 });
  return demoExplore(demo(query.siteId), query);
}

export async function getExplorerValues(
  userId: string,
  request: { siteId: string; dim: ExplorerDimension; from: IsoDate; to: IsoDate; crawlerSource?: "logs" | "cloudflare" },
): Promise<FacetValue[]> {
  if (!isDemoSite(request.siteId)) return callServer<FacetValue[]>("/internal/explorer/values", { userId, ...request });
  return demoExplorerValues(demo(request.siteId), request.dim, request.from, request.to);
}

export async function getExplorerRows(userId: string, request: ExplorerRowsQuery): Promise<ExplorerRows> {
  if (!isDemoSite(request.siteId)) return callServer<ExplorerRows>("/internal/explorer/rows", { userId, ...request });
  return { kind: "crawler_hit", rows: [], total: 0, capped: false, next: null, source: "logs", provenance: "measured", unsupportedFilters: [] };
}

export async function listViews(userId: string, request: { siteId: string }): Promise<SavedViewList> {
  if (!isDemoSite(request.siteId)) return callServer<SavedViewList>("/internal/explorer/views/list", { userId, ...request });
  return { views: [], canSave: false };
}

export async function saveView(userId: string, request: { siteId: string; view: SavedViewInput }): Promise<SavedView> {
  if (!isDemoSite(request.siteId)) return callServer<SavedView>("/internal/explorer/views/save", { userId, ...request });
  throw new ServerError(400, "demo", "Demo data: views aren't saved on a demo site.");
}

export async function deleteView(userId: string, request: { siteId: string; viewId: string }): Promise<{ deleted: true }> {
  if (!isDemoSite(request.siteId)) return callServer<{ deleted: true }>("/internal/explorer/views/delete", { userId, ...request });
  throw new ServerError(400, "demo", "Demo data: views aren't saved on a demo site.");
}
