import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ControlBar } from "@/components/controls/control-bar";
import { EmptyState } from "@/components/empty-state";
import { PagesTable } from "@/components/pages/pages-table";
import { PagesToolbar } from "@/components/pages/pages-toolbar";
import { SEGMENTS, SegmentTabs } from "@/components/pages/segment-tabs";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { buttonVariants } from "@/components/ui/button";
import { getFacets, isDemoSite } from "@/lib/data";
import { getCrawlers } from "@/lib/data/crawlers";
import { findPageId, getPages } from "@/lib/data/pages";
import type { FilterDimension, PageSegment, PageSort } from "@/lib/data/types";
import { formatCount } from "@/lib/format";
import { loadSitePage, param } from "@/lib/site-page";
import { hrefWith } from "@/lib/url-state";

// The Pages explorer (W10, 04 C4): which pages AI systems fetch, cite and send
// visitors to. Segments, folder roll-up, path search, sortable columns, and
// every path one click from its Page profile (product principle 3).

const FILTERS: FilterDimension[] = ["platform", "folder"];
const LIMIT = 50;
const SORTS: PageSort[] = ["path", "crawler_requests", "last_crawled", "status", "cited", "ai_visits", "decisions"];
const DEFAULT_SORT: Record<PageSegment, PageSort> = {
  all: "crawler_requests",
  crawled_not_cited: "crawler_requests",
  cited: "cited",
  blocked: "crawler_requests",
  errors: "crawler_requests",
  never_crawled: "path",
  new: "crawler_requests",
};

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/pages">): Promise<Metadata> {
  return { title: `Pages · ${decodeURIComponent((await params).site)}` };
}

export default async function PagesPage({ params, searchParams }: PageProps<"/[org]/[site]/pages">) {
  const p = await loadSitePage(params, searchParams);
  // A typed path redirects to the page's id (03 §4.1).
  const url = param(p.raw, "url");
  if (url) {
    const id = await findPageId(p.userId, { siteId: p.site.id, url });
    if (id) redirect(`${p.siteBase}/pages/${id}${p.carried}`);
  }
  const segParam = param(p.raw, "seg") as PageSegment | undefined;
  const segment: PageSegment = SEGMENTS.some((s) => s.id === segParam) ? segParam! : "all";
  const sortParam = param(p.raw, "sort") as PageSort | undefined;
  const by: PageSort = sortParam && SORTS.includes(sortParam) ? sortParam : DEFAULT_SORT[segment];
  const dir = param(p.raw, "dir") === "asc" || (param(p.raw, "dir") !== "desc" && by === "path") ? "asc" : "desc";
  const page = Math.max(1, Number(param(p.raw, "page") ?? 1) || 1);
  const group = param(p.raw, "group") === "folder" ? "folder" : "none";
  const kind = param(p.raw, "kind") === "all" ? "all" : "documents";
  const crawlerId = param(p.raw, "crawler");
  const q = param(p.raw, "q");
  const compare = p.compare ? { from: p.compare.from, to: p.compare.to } : null;

  const [result, crawlers, facetList] = await Promise.all([
    getPages(p.userId, {
      siteId: p.site.id,
      range: p.range,
      compare,
      filters: p.state.filters,
      crawler: crawlerId,
      segment,
      search: q,
      kind,
      group,
      sort: { by, dir },
      offset: (page - 1) * LIMIT,
      limit: LIMIT,
    }),
    getCrawlers(p.userId, { siteId: p.site.id, range: p.range, compare: null, filters: [] }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
  ]);
  const names = Object.fromEntries(crawlers.rows.map((r) => [r.crawler.id, r.crawler.token]));
  const crawler = crawlerId ? { id: crawlerId, token: names[crawlerId] ?? crawlerId } : null;

  const withParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(p.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const query = next.toString();
    return query ? `${p.siteBase}/pages?${query}` : `${p.siteBase}/pages`;
  };
  const sortHrefs = Object.fromEntries(
    SORTS.map((s) => [s, withParams({ sort: s, dir: s === by ? (dir === "asc" ? "desc" : "asc") : s === "path" ? "asc" : "desc", page: null })]),
  ) as Record<PageSort, string>;
  const folderHref = Object.fromEntries(
    result.folders.map((f) => [f.folder, hrefWith(`${p.siteBase}/pages`, withParamsSearch(p.search, { group: null, page: null }), { filters: [...p.state.filters.filter((x) => x.dim !== "folder"), { dim: "folder", op: "in", values: [f.folder] }] })]),
  );
  const [logs, runs, , robots] = result.sources;
  const robotsKnown = !!robots && robots.status !== "not_connected";
  const from = (page - 1) * LIMIT + 1;
  const to = Math.min(result.total, page * LIMIT);
  const seg = SEGMENTS.find((s) => s.id === segment)!;

  return (
    <PendingProvider>
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={Object.fromEntries(facetList)} sources={result.sources} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <SectionHeader title="Pages" purpose="Which pages do AI systems fetch, cite and send visitors to? Every page's AI profile is one click away." />
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
        <PagesToolbar crawler={crawler} />
        <SegmentTabs current={segment} counts={result.segments} hrefFor={(s) => withParams({ seg: s === "all" ? null : s, sort: null, dir: null, page: null })} />
        <p className="text-sm text-ink-secondary">
          {seg.question}
          {crawler && ` Requests by ${crawler.token} only.`}
        </p>

        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {logs.status === "not_connected" && (
            <li>
              Crawler columns show “—”: install the AllSight collector or connect Cloudflare to see AI crawler activity per page.{" "}
              <Link href={`${p.siteBase}/setup/sources`} className="underline underline-offset-4">
                Set up a source
              </Link>
            </li>
          )}
          {logs.status === "awaiting_first_data" && <li>Crawler columns fill in when the first logs arrive: {logs.note}</li>}
          {(runs.status === "not_connected" || runs.status === "awaiting_first_data") && <li>Cited: no answers yet, so “—”.</li>}
          <li>AI visits per page: on each page&apos;s profile and on Traffic&apos;s landing pages; this column comes later, so “—” (unknown, not zero).</li>
          {!robotsKnown && <li>robots.txt isn&apos;t checked yet, so its column shows “—” and “Blocked” lists pages where AI crawlers were refused (401, 402, 403 or 429).</li>}
          <li>Cited counts runs that link to the page, out of every run in the range (sampled, through the providers&apos; APIs).</li>
        </ul>

        {result.total === 0 && result.folders.length === 0 ? (
          <div className="rounded-lg border bg-card p-6">
            <EmptyState
              variant={q || p.state.filters.length || crawler ? "filtered" : segment === "all" ? "awaiting" : "zero"}
              actions={
                <>
                  {q && (
                    <Link href={withParams({ q: null, page: null })} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Clear the search
                    </Link>
                  )}
                  {segment !== "all" && (
                    <Link href={withParams({ seg: null, page: null })} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Show all pages
                    </Link>
                  )}
                </>
              }
            >
              {q ? `No page paths contain “${q}” in this segment.` : segment === "all" ? "No pages seen yet. They appear as crawler logs and answers arrive." : `No pages in “${seg.label}” for this range. That's an answer, not missing data.`}
            </EmptyState>
          </div>
        ) : (
          <>
            <PagesTable
              rows={result.rows}
              folders={result.folders}
              sort={{ by, dir }}
              sortHrefs={sortHrefs}
              siteBase={p.siteBase}
              carried={p.carried}
              folderHref={folderHref}
              blockedNames={names}
              robotsKnown={robotsKnown}
              caption={`Pages: ${seg.label}, sorted by ${by.replace("_", " ")}`}
            />
            <nav aria-label="Pagination" className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
              <span aria-live="polite">
                {group === "folder"
                  ? `${result.folders.length} folders${result.total ? ` and ${formatCount(result.total)} pages in no folder` : ""}`
                  : `Showing ${formatCount(from)}–${formatCount(to)} of ${formatCount(result.total)} pages`}
              </span>
              {result.total > LIMIT && (
                <span className="flex gap-2">
                  {page > 1 && (
                    <Link href={withParams({ page: String(page - 1) })} className={buttonVariants({ variant: "outline", size: "sm" })} scroll={false}>
                      Previous
                    </Link>
                  )}
                  {to < result.total && (
                    <Link href={withParams({ page: String(page + 1) })} className={buttonVariants({ variant: "outline", size: "sm" })} scroll={false}>
                      Next
                    </Link>
                  )}
                </span>
              )}
            </nav>
          </>
        )}
      </PendingRegion>
    </PendingProvider>
  );
}

function withParamsSearch(search: URLSearchParams, patch: Record<string, string | null>): URLSearchParams {
  const next = new URLSearchParams(search);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) next.delete(k);
    else next.set(k, v);
  }
  return next;
}
