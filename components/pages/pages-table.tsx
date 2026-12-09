"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUp, Ban, ChevronRight, CircleCheck, Download, Flag, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { formatSeen } from "@/components/crawlers/seen";
import { useLogDecision } from "@/components/decisions/log-decision";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { Sparkline } from "@/components/metrics/sparkline";
import { PROVENANCE } from "@/lib/data/catalog";
import type { FolderRow, PageRow, PageSort, Provenance } from "@/lib/data/types";
import { formatCount, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PlatformBar } from "./platform-bar";

// The Pages explorer's table (W10, 05 §8.1): one row per page, or folders
// that expand in place. Every path opens its Page profile; each column header
// names its provenance; sorting is in the URL; selected pages can be logged
// as one change or exported.

type Column = { key: PageSort | null; label: string; provenance?: Provenance; align?: "right" };

const COLUMNS: Column[] = [
  { key: "path", label: "Page" },
  { key: "crawler_requests", label: "Crawler requests", provenance: "measured", align: "right" },
  { key: null, label: "By platform" },
  { key: "last_crawled", label: "Last crawled", provenance: "measured" },
  { key: "status", label: "2xx", provenance: "measured", align: "right" },
  { key: null, label: "robots.txt" },
  { key: "cited", label: "Cited", provenance: "sampled", align: "right" },
  { key: "ai_visits", label: "AI visits", provenance: "reported", align: "right" },
  { key: "decisions", label: "Decisions", align: "right" },
];

export function PagesTable({
  rows,
  folders,
  sort,
  sortHrefs,
  siteBase,
  carried,
  folderHref,
  blockedNames,
  robotsKnown = true,
  caption,
}: {
  rows: PageRow[];
  folders: FolderRow[];
  sort: { by: PageSort; dir: "asc" | "desc" };
  sortHrefs: Record<PageSort, string>;
  siteBase: string;
  /** The site context links carry (range, compare, filters). */
  carried: string;
  folderHref: Record<string, string>;
  /** Crawler id → token, for the robots.txt column. */
  blockedNames: Record<string, string>;
  /** false while robots.txt isn't fetched: its column is unknown, not "all allowed". */
  robotsKnown?: boolean;
  caption: string;
}) {
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const log = useLogDecision();
  const pageHref = (pageId: string) => `${siteBase}/pages/${pageId}${carried}`;
  const all = [...rows, ...folders.flatMap((f) => (open.has(f.folder) ? f.top : []))];

  function toggle(row: PageRow, on: boolean) {
    setSelected((s) => {
      const next = new Map(s);
      if (on) next.set(row.pageId, row.path);
      else next.delete(row.pageId);
      return next;
    });
  }

  function exportCsv() {
    const chosen = all.filter((r) => selected.has(r.pageId));
    const lines = [
      ["path", "crawler_requests", "crawler_requests_delta_pct", "last_crawled", "status_2xx_share", "blocked_crawlers", "cited_k", "cited_n", "ai_visits", "decisions", "provenance_crawler", "provenance_cited", "provenance_visits"].join(","),
      ...chosen.map((r) =>
        [
          r.path,
          r.crawlerRequests?.v ?? "",
          r.crawlerRequests?.delta?.pct ?? "",
          r.lastCrawledAt ?? "",
          r.status && r.crawlerRequests?.v ? (r.status["2xx"] / r.crawlerRequests.v).toFixed(3) : "",
          r.blockedCrawlers.map((id) => blockedNames[id] ?? id).join(" "),
          r.cited?.k ?? "",
          r.cited?.n ?? "",
          r.aiVisits?.v ?? "",
          r.decisions,
          "measured",
          "sampled",
          "reported",
        ]
          .map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c)))
          .join(","),
      ),
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: "pages.csv" }).click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full min-w-[1080px] text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="w-10 px-3 py-2.5">
                <span className="sr-only">Select</span>
              </th>
              {COLUMNS.map((c) => {
                const active = c.key === sort.by;
                return (
                  <th
                    key={c.label}
                    scope="col"
                    aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={cn("px-3 py-2.5 font-medium whitespace-nowrap", c.align === "right" && "text-right")}
                  >
                    {c.key ? (
                      <Link href={sortHrefs[c.key]} scroll={false} className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}>
                        {c.provenance && <ProvenanceGlyph provenance={c.provenance} className="size-3" />}
                        {c.label}
                        {c.provenance && <span className="sr-only">({PROVENANCE[c.provenance].label})</span>}
                        {active && (sort.dir === "asc" ? <ArrowUp aria-hidden className="size-3" /> : <ArrowDown aria-hidden className="size-3" />)}
                      </Link>
                    ) : (
                      c.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y">
            {folders.map((f) => {
              const expanded = open.has(f.folder);
              return (
                <Fragment key={f.folder}>
                  <tr className="bg-muted/20 hover:bg-muted/40">
                    <td className="px-3 py-2" />
                    <th scope="row" className="px-3 py-2 text-left font-normal">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setOpen((s) => (s.has(f.folder) ? new Set([...s].filter((x) => x !== f.folder)) : new Set(s).add(f.folder)))}
                        className="inline-flex items-center gap-1.5 rounded-sm font-medium"
                      >
                        <ChevronRight aria-hidden className={cn("size-4 text-muted-foreground transition-transform", expanded && "rotate-90")} />
                        {f.folder}
                        <span className="font-normal text-muted-foreground">
                          ({formatCount(f.pageCount)} page{f.pageCount === 1 ? "" : "s"})
                        </span>
                      </button>
                    </th>
                    <Cells row={f} blockedNames={blockedNames} robotsKnown={robotsKnown} />
                  </tr>
                  {expanded && (
                    <>
                      {f.top.map((r) => (
                        <PageTr key={r.pageId} row={r} indent selected={selected.has(r.pageId)} onSelect={toggle} href={pageHref(r.pageId)} blockedNames={blockedNames} robotsKnown={robotsKnown} />
                      ))}
                      {f.pageCount > f.top.length && (
                        <tr>
                          <td />
                          <td colSpan={COLUMNS.length} className="px-3 py-2 pl-10">
                            <Link href={folderHref[f.folder]} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                              All {formatCount(f.pageCount)} pages in {f.folder}
                              <ArrowRight aria-hidden className="size-3" />
                            </Link>
                          </td>
                        </tr>
                      )}
                    </>
                  )}
                </Fragment>
              );
            })}
            {rows.map((r) => (
              <PageTr key={r.pageId} row={r} selected={selected.has(r.pageId)} onSelect={toggle} href={pageHref(r.pageId)} blockedNames={blockedNames} robotsKnown={robotsKnown} />
            ))}
          </tbody>
        </table>
      </div>
      {selected.size > 0 && (
        <div role="region" aria-label="Selected pages" className="sticky bottom-3 z-10 flex flex-wrap items-center gap-2 self-start rounded-lg border bg-popover px-3 py-2 shadow-md">
          <span className="text-sm">
            {selected.size} page{selected.size === 1 ? "" : "s"} selected
          </span>
          {log && (
            <Button size="sm" onClick={() => log.open({ affects: { urls: [...selected.values()] } })}>
              <Flag />
              Log a change for {selected.size === 1 ? "this page" : "these pages"}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={exportCsv}>
            <Download />
            Export CSV
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Map())}>
            Clear
          </Button>
        </div>
      )}
    </div>
  );
}

function PageTr({
  row,
  indent,
  selected,
  onSelect,
  href,
  blockedNames,
  robotsKnown,
}: {
  row: PageRow;
  indent?: boolean;
  selected: boolean;
  onSelect: (row: PageRow, on: boolean) => void;
  href: string;
  blockedNames: Record<string, string>;
  robotsKnown: boolean;
}) {
  const short = row.path.length > 46 ? `${row.path.slice(0, 22)}…${row.path.slice(-22)}` : row.path;
  return (
    <tr className={cn("hover:bg-muted/40", selected && "bg-accent-brand-wash/60")}>
      <td className="px-3 py-2">
        <Checkbox checked={selected} onCheckedChange={(on) => onSelect(row, on === true)} aria-label={`Select ${row.path}`} />
      </td>
      <th scope="row" className={cn("max-w-80 px-3 py-2 text-left font-normal", indent && "pl-10")}>
        <div className="flex min-w-0 flex-col">
          <Link href={href} title={row.path} className="truncate font-medium hover:underline hover:underline-offset-4">
            {short}
          </Link>
          {row.title && <span className="truncate text-xs text-muted-foreground">{row.title}</span>}
        </div>
      </th>
      <Cells row={row} blockedNames={blockedNames} robotsKnown={robotsKnown} />
    </tr>
  );
}

function Cells({ row, blockedNames, robotsKnown }: { row: PageRow | FolderRow; blockedNames: Record<string, string>; robotsKnown: boolean }) {
  const req = row.crawlerRequests;
  const ok = req && row.status && req.v ? row.status["2xx"] / req.v : null;
  const errors = req && row.status && req.v ? (row.status["4xx"] + row.status["5xx"]) / req.v : 0;
  const blocked = row.blockedCrawlers.map((id) => blockedNames[id] ?? id);
  return (
    <>
      <td className="px-3 py-2 text-right">
        {req ? (
          <div className="flex items-center justify-end gap-2">
            {req.points.length > 1 && req.v > 0 && <Sparkline points={req.points} label="Crawler requests" width={48} height={16} />}
            <div className="flex flex-col items-end">
              <span className="tabular-nums">{formatCount(req.v)}</span>
              <DeltaPill delta={req.delta} unit="count" polarity="up_good" />
            </div>
          </div>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-3 py-2">{req ? <PlatformBar byPlatform={row.byPlatform} /> : <span className="text-muted-foreground">—</span>}</td>
      <td className="px-3 py-2 text-xs whitespace-nowrap text-muted-foreground" suppressHydrationWarning>
        {row.lastCrawledAt ? formatSeen(row.lastCrawledAt) : req ? "not in range" : "—"}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {ok === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className="inline-flex items-center gap-1">
            {errors >= 0.1 && <TriangleAlert aria-label="Errors to AI crawlers" className="size-3.5 text-status-warning" />}
            {formatPercent(ok)}
          </span>
        )}
      </td>
      <td className="px-3 py-2 text-xs whitespace-nowrap">
        {!robotsKnown ? (
          <span className="text-muted-foreground" title="robots.txt isn't checked yet">
            —<span className="sr-only">robots.txt not checked yet</span>
          </span>
        ) : blocked.length ? (
          <span className="inline-flex items-center gap-1" title={`Blocked: ${blocked.join(", ")}`}>
            <Ban aria-hidden className="size-3.5 text-status-critical" />
            {blocked.length === 1 ? blocked[0] : `${blocked.length} blocked`}
            <span className="sr-only">: {blocked.join(", ")}</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <CircleCheck aria-hidden className="size-3.5 text-status-good" />
            All allowed
          </span>
        )}
      </td>
      <td className="px-3 py-2 text-right text-xs whitespace-nowrap tabular-nums">
        {row.cited ? (row.cited.k ? <span className="text-foreground">{formatCount(row.cited.k)} of {formatCount(row.cited.n)} runs</span> : <span className="text-muted-foreground">0</span>) : <span className="text-muted-foreground">—</span>}
      </td>
      <td className="px-3 py-2 text-right">
        {row.aiVisits ? (
          <div className="flex flex-col items-end">
            <span className="tabular-nums">{formatCount(row.aiVisits.v)}</span>
            {row.aiVisits.v > 0 && <DeltaPill delta={row.aiVisits.delta} unit="count" polarity="up_good" />}
          </div>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-right text-xs tabular-nums">
        {row.decisions ? (
          <span className="inline-flex items-center gap-1">
            <Flag aria-hidden className="size-3 text-accent-brand" />
            {row.decisions}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
    </>
  );
}
