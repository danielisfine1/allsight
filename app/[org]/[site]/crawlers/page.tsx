import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { ControlBar } from "@/components/controls/control-bar";
import { CrawlerTable } from "@/components/crawlers/crawler-table";
import { CrawlerTrend } from "@/components/crawlers/crawler-trend";
import { RobotsPanel } from "@/components/crawlers/robots-panel";
import { StatusBar, successShare } from "@/components/crawlers/status-bar";
import { EmptyState } from "@/components/empty-state";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { CantSee } from "@/components/section/cant-see";
import { StatTile } from "@/components/section/stat-tile";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { getAnnotations, getFacets, query, isDemoSite } from "@/lib/data";
import { getCrawlers } from "@/lib/data/crawlers";
import { getSiteEdge } from "@/lib/data/actions";
import type { AnalyticsQuery, FilterDimension, PlatformId, SiteEdge, StatusClass } from "@/lib/data/types";
import { formatCount, formatPercent } from "@/lib/format";
import { loadSitePage, param } from "@/lib/site-page";

// Crawlers (04 C2, 05 §2.3): which AI crawlers visit, what they fetch, and
// whether they succeed. KPIs, the chart with the rail, status codes, the
// crawler table (each row drills to its pages, with robots.txt and, when
// Cloudflare is connected, its rules and the allow / block action) and the
// robots.txt in force.

const FILTERS: FilterDimension[] = ["platform", "folder"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/crawlers">): Promise<Metadata> {
  return { title: `Crawlers · ${decodeURIComponent((await params).site)}` };
}

export default async function CrawlersPage({ params, searchParams }: PageProps<"/[org]/[site]/crawlers">) {
  const p = await loadSitePage(params, searchParams);
  const by = param(p.raw, "by") === "crawler" ? "crawler" : "platform";
  const metric = param(p.raw, "metric") === "blocked" ? "crawler_blocked" : "crawler_requests";
  const filters = p.state.filters;
  const compare = p.compare ? { from: p.compare.from, to: p.compare.to } : null;
  const base: Omit<AnalyticsQuery, "metrics" | "breakdown"> = {
    scope: { siteIds: [p.site.id] },
    filters,
    range: { from: p.range.from, to: p.range.to, tz: "site" },
    compare: p.compare ? (p.compare.mode === "custom" ? { mode: "custom", from: p.compare.from, to: p.compare.to } : { mode: p.compare.mode }) : { mode: "none" },
    grain: p.grain,
    unsupported: "ignore_and_flag",
  };

  const [report, kpis, facetList, edge] = await Promise.all([
    getCrawlers(p.userId, { siteId: p.site.id, range: p.range, compare, filters }),
    query(p.userId, { ...base, metrics: ["crawler_requests", "crawler_urls_unique", "crawler_blocked"], breakdown: [] }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
    getSiteEdge(p.userId, { siteId: p.site.id }),
  ]);
  const logs = report.sources[0];
  const platforms = [...new Set(report.rows.filter((r) => r.requests.total > 0).map((r) => r.crawler.platform))] as PlatformId[];
  const ofParam = param(p.raw, "of") as PlatformId | undefined;
  const of = by === "crawler" ? (ofParam && platforms.includes(ofParam) ? ofParam : (platforms[0] ?? null)) : null;
  const trendFilters = of ? [...filters.filter((f) => f.dim !== "platform"), { dim: "platform" as const, op: "in" as const, values: [of] }] : filters;
  const [trend, annotations] = await Promise.all([
    query(p.userId, { ...base, filters: trendFilters, metrics: [metric], breakdown: [by], limit: 6, rest: by === "platform" }),
    getAnnotations(p.userId, { siteId: p.site.id, from: p.range.from, to: p.range.to }),
  ]);

  const byMetric = Object.fromEntries(kpis.series.map((s) => [s.metric, s]));
  const status = report.rows.reduce(
    (acc, r) => {
      for (const k of Object.keys(acc) as StatusClass[]) acc[k] += r.status[k];
      return acc;
    },
    { "2xx": 0, "3xx": 0, "403": 0, "429": 0, "4xx": 0, "5xx": 0 } as Record<StatusClass, number>,
  );
  const ok = successShare(status);
  const blocked = report.rows.filter((r) => r.access.state === "disallowed");
  const names = Object.fromEntries(report.rows.map((r) => [r.crawler.id, r.crawler.token]));
  const facets = Object.fromEntries(facetList);
  const pagesHref = (crawlerId: string) => {
    const q = new URLSearchParams(p.carried.replace(/^\?/, ""));
    q.set("crawler", crawlerId);
    return `${p.siteBase}/pages?${q}`;
  };
  // Server logs are measured; Cloudflare's numbers are reported (with its qualifiers).
  const requests = byMetric.crawler_requests;
  const origin = {
    provenance: requests?.provenance ?? (logs.source === "logs" ? ("measured" as const) : ("reported" as const)),
    source: logs.label,
    dataThrough: logs.dataThrough,
    qualifiers: requests?.qualifiers,
  };
  const connected = logs.status !== "not_connected" && logs.status !== "awaiting_first_data";
  const filtered = filters.length > 0;

  return (
    <PendingProvider>
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={facets} sources={report.sources} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <SectionHeader title="Crawlers" purpose="Which AI crawlers visit, which pages they fetch, and whether they succeed." />
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}

        {!connected ? (
          <div className="rounded-lg border bg-card p-6">
            {logs.status === "awaiting_first_data" ? (
              <EmptyState variant="awaiting">{logs.note ?? "Waiting for the first log batch. Crawler data fills in automatically."}</EmptyState>
            ) : (
              <EmptyState
                variant="not_connected"
                actions={
                  <>
                    <Link href={`${p.siteBase}/setup/sources`} className={buttonVariants({ size: "sm" })}>
                      Set up server logs
                    </Link>
                    <Link href={`${p.siteBase}/setup/sources/cloudflare`} className={buttonVariants({ size: "sm", variant: "outline" })}>
                      Connect Cloudflare
                    </Link>
                  </>
                }
              >
                Install the AllSight collector on the site (the BD widget or @allsight/next) to see every AI crawler request as your server answered it, or connect Cloudflare for its sampled view, no install needed.
              </EmptyState>
            )}
          </div>
        ) : (
          <>
            <section aria-label="Key numbers" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile
                label="Crawler requests"
                metric="crawler_requests"
                value={formatCount(byMetric.crawler_requests?.total.v ?? 0, { compact: true })}
                delta={byMetric.crawler_requests?.delta}
                points={byMetric.crawler_requests?.points}
                provenance={origin}
              />
              <StatTile
                label="Pages crawled"
                metric="crawler_urls_unique"
                value={formatCount(byMetric.crawler_urls_unique?.total.v ?? 0, { compact: true })}
                delta={byMetric.crawler_urls_unique?.delta}
                sub="Distinct URLs in the range, not the sum of the days."
                provenance={origin}
              />
              <StatTile
                label="Answered OK"
                value={ok === null ? "—" : formatPercent(ok)}
                sub={`${formatCount(status["2xx"] + status["3xx"])} of ${formatCount(Object.values(status).reduce((s, v) => s + v, 0))} requests got 2xx or 3xx.`}
                provenance={origin}
              />
              <StatTile
                label="Refused"
                metric="crawler_blocked"
                value={formatCount(byMetric.crawler_blocked?.total.v ?? 0, { compact: true })}
                delta={byMetric.crawler_blocked?.delta}
                sub={
                  blocked.length
                    ? `robots.txt blocks ${blocked.map((r) => r.crawler.token).join(", ")}.`
                    : report.robots
                      ? "robots.txt blocks no AI crawler."
                      : "Answered 401, 402, 403 or 429. robots.txt isn't checked yet."
                }
                provenance={origin}
              />
            </section>

            <CrawlerTrend
              series={trend.series}
              metric={metric}
              by={by}
              of={of}
              platforms={platforms}
              names={names}
              annotations={annotations}
              range={p.range}
              compare={p.compare ? { from: p.compare.from, to: p.compare.to } : null}
              grain={p.grain}
              source={logs}
              siteBase={p.siteBase}
              host={p.site.primaryHost}
              timezone={p.site.timezone}
            />

            <section aria-labelledby="status-title" className="flex flex-col gap-2 rounded-lg border bg-card p-4">
              <h2 id="status-title" className="text-md font-medium">
                {ok !== null && ok >= 0.95 ? "Crawlers get what they ask for" : "Some crawler requests fail"}
              </h2>
              <p className="text-xs text-muted-foreground">Status codes across every AI crawler request in the range</p>
              <StatusBar status={status} legend />
            </section>

            <section aria-labelledby="table-title" className="flex flex-col gap-2">
              <h2 id="table-title" className="text-md font-medium">
                {report.rows.filter((r) => r.requests.total > 0).length} crawlers fetched {p.site.primaryHost}
              </h2>
              <EdgeNote edge={edge} siteBase={p.siteBase} />
              {report.rows.length ? (
                <CrawlerTable rows={report.rows} pagesHref={pagesHref} acting={{ edge, siteRef: p.ref, siteBase: p.siteBase }} />
              ) : (
                <div className="rounded-lg border bg-card p-6">
                  <EmptyState variant={filtered ? "filtered" : "zero"}>
                    {filtered
                      ? "No AI crawler requests match these filters in this range."
                      : `No AI crawler fetched ${p.site.primaryHost} in this range while ${logs.label} was reporting. That's an answer, not missing data.`}
                  </EmptyState>
                </div>
              )}
            </section>
          </>
        )}

        {report.robots && <RobotsPanel file={report.robots} />}

        <CantSee
          items={[
            "Bots that don't say who they are: AllSight recognises AI crawlers by their user agent and checks the ones whose operators publish IP ranges or reverse DNS.",
            "Agents that browse with a plain Chrome user agent (ChatGPT agent, Comet): they need signed requests (Web Bot Auth) to be told apart.",
            "Why an origin refused a request: logs show the status code, not the rule behind it.",
            "Requests before the logs started: Cloudflare's own analytics cover 31 days before connecting, sampled.",
          ]}
        />
      </PendingRegion>
    </PendingProvider>
  );
}

/** One line on what the Access column's Cloudflare half can do, when it can't act yet (W5-G). */
function EdgeNote({ edge, siteBase }: { edge: SiteEdge; siteBase: string }) {
  if (edge.status === "not_connected" || edge.status === "ready") return null;
  const setup = (
    <Link href={`${siteBase}/setup/sources/cloudflare`} className="underline underline-offset-4">
      Cloudflare setup
    </Link>
  );
  return (
    <p className="text-xs text-muted-foreground">
      {edge.status === "read_only"
        ? edge.can === "apply"
          ? <>Cloudflare&apos;s rules are shown read-only. To block or allow a crawler from here, turn on allow / block in {setup}.</>
          : <>Cloudflare&apos;s rules are shown read-only; you can ask an admin to block or allow a crawler.</>
        : edge.status === "missing_permission"
          ? <>Allow / block is on, but the Cloudflare token can&apos;t change rules yet: see {setup}.</>
          : <>AllSight&apos;s rules were changed in Cloudflare, so AllSight changes nothing until they&apos;re back: see {setup}.</>}
    </p>
  );
}
