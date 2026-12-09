"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { provenanceLabel, ProvenanceGlyph } from "@/components/metrics/provenance";
import { Spinner } from "@/components/ui/spinner";
import type { SiteRef } from "@/app/actions/access";
import { loadRows } from "@/app/[org]/[site]/explorer/actions";
import { PLATFORMS } from "@/lib/data/catalog";
import type { ExplorerRows, ExplorerRowsQuery } from "@/lib/data/types";
import { formatCount, formatDate, formatRange } from "@/lib/format";
import { timeIn } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { describeFilter } from "./csv";
import { DIMENSION_INFO, sourceLabel, valueLabel } from "./catalog";

// The rows drawer (10 W3, 05 §3 "Show rows"): the facts behind one point,
// newest first, fifty at a time ("Older" follows the server's cursor), with
// how many there are in all. Runs open the response inspector, pages their
// Page profile. A crawler's IP address is never shown.

export type RowsTarget = { title: string; request: Omit<ExplorerRowsQuery, "siteId" | "cursor" | "limit"> };

export function RowsDrawer({
  target,
  site,
  engines,
  onClose,
}: {
  target: RowsTarget | null;
  site: { ref: SiteRef; base: string; timezone: string };
  /** Engine ids to the names the Answers screens use. */
  engines: Record<string, string>;
  onClose: () => void;
}) {
  const [pages, setPages] = useState<ExplorerRows[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();

  useEffect(() => {
    if (!target) return;
    let live = true;
    start(async () => {
      const result = await loadRows(site.ref, { ...target.request, limit: 50 });
      if (!live) return;
      if (result.ok) {
        setPages([result.rows]);
        setError(null);
      } else setError(result.error);
    });
    return () => {
      live = false;
      setPages([]);
    };
  }, [target, site.ref]);

  function older() {
    const next = pages.at(-1)?.next;
    if (!target || !next) return;
    start(async () => {
      const result = await loadRows(site.ref, { ...target.request, cursor: next, limit: 50 });
      if (result.ok) setPages((p) => [...p, result.rows]);
      else setError(result.error);
    });
  }

  const first = pages[0];
  const shown = pages.reduce((n, p) => n + p.rows.length, 0);
  const at = (iso: string) => `${formatDate(iso.slice(0, 10))} ${timeIn(iso, site.timezone)}`;
  const page = (pageId: string, path: string) => (
    <Link href={`${site.base}/pages/${pageId}`} className="underline-offset-2 hover:underline">
      {path}
    </Link>
  );

  return (
    <Sheet open={!!target} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="bottom" className="max-h-[75vh] gap-2">
        <SheetHeader className="pb-0">
          <SheetTitle>{target?.title}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {target && <span>{formatRange(target.request.from, target.request.to)}</span>}
            {first && (
              <>
                <span>
                  · {first.capped ? "100,000+" : formatCount(first.total)} {first.total === 1 ? "row" : "rows"}
                </span>
                <span className="inline-flex items-center gap-1">
                  · <ProvenanceGlyph provenance={first.provenance} className="size-3" />
                  {provenanceLabel({ provenance: first.provenance, source: sourceLabel(first.source) })}
                </span>
                {first.day && <span>· checks on {formatDate(first.day)}, the bucket&apos;s last checked day</span>}
              </>
            )}
            {target?.request.filters.length ? <span>· {target.request.filters.map((f) => describeFilter(f)).join("; ")}</span> : null}
          </SheetDescription>
          {first?.unsupportedFilters.length ? (
            <p className="text-xs text-muted-foreground">
              Not filtered by {first.unsupportedFilters.map((d) => DIMENSION_INFO[d].label.toLowerCase()).join(" or ")}: these rows don&apos;t record it.
            </p>
          ) : null}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          {error ? (
            <EmptyState variant="error">{error}</EmptyState>
          ) : !first ? (
            <div className="flex h-32 items-center justify-center text-muted-foreground">
              <Spinner />
            </div>
          ) : first.total === 0 ? (
            <EmptyState variant="zero" size="sm">
              No rows behind this point: it&apos;s a true zero for the days the source covered.
            </EmptyState>
          ) : (
            <table className="w-full border-collapse text-sm tabular-nums">
              <caption className="sr-only">{target?.title}</caption>
              <thead className="sticky top-0 bg-popover text-muted-foreground">
                <tr className="border-b">{columns(first.kind).map((c) => <th key={c} scope="col" className="px-2 py-1.5 text-left font-medium whitespace-nowrap">{c}</th>)}</tr>
              </thead>
              <tbody>
                {pages.flatMap((p) => {
                  switch (p.kind) {
                    case "crawler_hit":
                      return p.rows.map((r) => (
                        <tr key={r.id} className="border-b last:border-0">
                          <td className="px-2 py-1 whitespace-nowrap">{at(r.at)}</td>
                          <td className="px-2 py-1 whitespace-nowrap">{r.token}</td>
                          <td className="px-2 py-1 whitespace-nowrap">{valueLabel("verification", r.verification)}</td>
                          <td className="px-2 py-1">{r.method ?? "—"}</td>
                          <td className="max-w-80 truncate px-2 py-1">{page(r.pageId, r.path)}</td>
                          <td className={cn("px-2 py-1", r.status !== null && r.status >= 400 && "font-medium text-delta-bad")}>{r.status ?? "—"}</td>
                          <td className="px-2 py-1 text-right">{r.origin === "cloudflare" ? formatCount(r.requests) : r.bytes === null ? "—" : formatCount(r.bytes)}</td>
                          <td className="px-2 py-1 whitespace-nowrap text-muted-foreground">{r.origin === "archive" ? "cPanel archive" : r.origin === "collector" ? "Collector" : "Cloudflare"}</td>
                        </tr>
                      ));
                    case "run":
                      return p.rows.map((r) => (
                        <tr key={r.runId} className="border-b last:border-0">
                          <td className="px-2 py-1 whitespace-nowrap">
                            <Link href={`${site.base}/answers/runs/${r.runId}`} className="underline-offset-2 hover:underline">
                              {at(r.at)}
                            </Link>
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap">{engines[r.engineId] ?? r.engineId}</td>
                          <td className="max-w-96 truncate px-2 py-1" title={r.promptText}>{r.promptText}</td>
                          <td className="px-2 py-1">{r.market}</td>
                          <td className="px-2 py-1">{r.status === "failed" ? `Failed${r.error ? ` (${r.error})` : ""}` : r.mentioned ? "Yes" : "No"}</td>
                          <td className="px-2 py-1">{r.status === "failed" ? "—" : r.cited ? "Yes" : "No"}</td>
                        </tr>
                      ));
                    case "citation":
                      return p.rows.map((r) => (
                        <tr key={r.id} className="border-b last:border-0">
                          <td className="px-2 py-1 whitespace-nowrap">
                            <Link href={`${site.base}/answers/runs/${r.runId}`} className="underline-offset-2 hover:underline">
                              {at(r.at)}
                            </Link>
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap">{engines[r.engineId] ?? r.engineId}</td>
                          <td className="max-w-80 truncate px-2 py-1" title={r.promptText}>{r.promptText}</td>
                          <td className="max-w-96 truncate px-2 py-1" title={r.url}>
                            {r.pageId ? (
                              page(r.pageId, r.url)
                            ) : (
                              <a href={r.url} target="_blank" rel="noreferrer noopener" className="underline-offset-2 hover:underline">
                                {r.url}
                              </a>
                            )}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap">{r.owner === "competitor" ? (r.competitor ?? "Competitor") : valueLabel("citation_owner", r.owner)}</td>
                          <td className="px-2 py-1 text-right">{r.rank}</td>
                        </tr>
                      ));
                    case "mention":
                      return p.rows.map((r) => (
                        <tr key={r.id} className="border-b last:border-0">
                          <td className="px-2 py-1 whitespace-nowrap">
                            <Link href={`${site.base}/answers/runs/${r.runId}`} className="underline-offset-2 hover:underline">
                              {at(r.at)}
                            </Link>
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap">{engines[r.engineId] ?? r.engineId}</td>
                          <td className="max-w-96 truncate px-2 py-1" title={r.promptText}>{r.promptText}</td>
                          <td className="px-2 py-1 whitespace-nowrap">{r.kind === "brand" ? `${r.entity} (you)` : r.entity}</td>
                          <td className="px-2 py-1 text-right">{r.position}</td>
                        </tr>
                      ));
                    case "referral":
                      return p.rows.map((r) => (
                        <tr key={r.id} className="border-b last:border-0">
                          <td className="px-2 py-1 whitespace-nowrap">{at(r.at)}</td>
                          <td className="px-2 py-1 whitespace-nowrap">{r.platform ? PLATFORMS[r.platform].name : "—"}</td>
                          <td className="max-w-96 truncate px-2 py-1">{page(r.pageId, r.path)}</td>
                          <td className="px-2 py-1">{r.status ?? "—"}</td>
                          <td className="px-2 py-1 whitespace-nowrap text-muted-foreground">{r.origin === "archive" ? "cPanel archive" : "Collector"}</td>
                        </tr>
                      ));
                    case "check":
                      return p.rows.map((r) => (
                        <tr key={r.checkId} className="border-b last:border-0">
                          <td className="px-2 py-1 whitespace-nowrap">{r.title}</td>
                          <td className="px-2 py-1 whitespace-nowrap">{valueLabel("check_status", r.status)}</td>
                          <td className="px-2 py-1">{r.summary}</td>
                        </tr>
                      ));
                    case "page_score":
                      return p.rows.map((r) => (
                        <tr key={r.pageId} className="border-b last:border-0">
                          <td className="max-w-96 truncate px-2 py-1">{page(r.pageId, r.path)}</td>
                          <td className="px-2 py-1 text-right">{r.score ?? "—"}</td>
                          <td className="px-2 py-1 text-muted-foreground">{r.error ?? ""}</td>
                        </tr>
                      ));
                  }
                })}
              </tbody>
            </table>
          )}
        </div>
        {first && first.total > 0 && (
          <div className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
            <span>
              Showing {formatCount(shown)} of {first.capped ? "100,000+" : formatCount(first.total)}
            </span>
            <Button variant="outline" size="sm" disabled={!pages.at(-1)?.next || loading} onClick={older}>
              {loading && <Spinner />}
              Older
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function columns(kind: ExplorerRows["kind"]): string[] {
  switch (kind) {
    case "crawler_hit":
      return ["Time", "Crawler", "Verified", "Method", "URL", "Status", "Bytes / requests", "From"];
    case "run":
      return ["Completed", "Engine", "Prompt", "Market", "Mentioned", "Cited"];
    case "citation":
      return ["Answered", "Engine", "Prompt", "Cited URL", "Whose", "Rank"];
    case "mention":
      return ["Answered", "Engine", "Prompt", "Named", "Position"];
    case "referral":
      return ["Time", "From", "Landing page", "Status", "From"];
    case "check":
      return ["Check", "Result", "What AllSight found"];
    case "page_score":
      return ["Page", "Score", ""];
  }
}
