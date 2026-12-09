import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight, ExternalLink } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ControlBar } from "@/components/controls/control-bar";
import { PageAccess, edgeBlocked } from "@/components/actions/page-access";
import { AccessBadge } from "@/components/crawlers/access-badge";
import { formatSeen } from "@/components/crawlers/seen";
import { StatusBar } from "@/components/crawlers/status-bar";
import { DecisionItems } from "@/components/decisions/decision-items";
import { EmptyState } from "@/components/empty-state";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { PlatformBadge } from "@/components/metrics/platform-badge";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { RunStrip } from "@/components/metrics/run-strip";
import { PageActivity } from "@/components/pages/page-activity";
import { CopyLink, LogForPage } from "@/components/pages/page-actions";
import { Section } from "@/components/overview/shared";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { ScoreCard } from "@/components/readiness/pages";
import { DemoDataNote } from "@/components/section-header";
import { CrumbLabel } from "@/components/shell/crumb-label";
import { getAnnotations, getFacets, isDemoSite } from "@/lib/data";
import { getSiteEdge } from "@/lib/data/actions";
import { getPage } from "@/lib/data/pages";
import { getPageScore } from "@/lib/data/readiness";
import type { FilterDimension } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate, formatPercent } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// The Page profile (W11, 05 §8.2): one URL's AI profile. Access first (the
// most actionable fact), then crawler activity with the rail and the last
// fetch per crawler, citations and the prompts behind them, AI-referred
// visitors, the decisions that touched it, and its structure score (D21).

const FILTERS: FilterDimension[] = ["platform"];
const KIND: Record<string, string> = { document: "Document", asset: "Asset", feed: "Feed", robots: "robots.txt", sitemap: "Sitemap", llms_txt: "llms.txt", api: "API" };

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/pages/[pageId]">): Promise<Metadata> {
  return { title: `Page · ${decodeURIComponent((await params).site)}` };
}

export default async function PageProfilePage({ params, searchParams }: PageProps<"/[org]/[site]/pages/[pageId]">) {
  const p = await loadSitePage(params, searchParams);
  const { pageId } = await params;
  const compare = p.compare ? { from: p.compare.from, to: p.compare.to } : null;
  const [profile, score, annotations, facetList] = await Promise.all([
    getPage(p.userId, { siteId: p.site.id, pageId, range: p.range, compare, filters: p.state.filters }),
    getPageScore(p.userId, { siteId: p.site.id, pageId }),
    getAnnotations(p.userId, { siteId: p.site.id, from: p.range.from, to: p.range.to }),
    Promise.all(FILTERS.map(async (dim) => [dim, await getFacets(p.userId, { siteId: p.site.id, dim, from: p.range.from, to: p.range.to })] as const)),
  ]);
  if (!profile) notFound();
  const { page } = profile;
  // Cloudflare's rules for this path, next to robots.txt (W5-G).
  const edge = await getSiteEdge(p.userId, { siteId: p.site.id, path: page.path });
  const edgeOn = edge.status !== "not_connected";
  // Blocked at the edge and not by robots.txt (robots.txt's own blocks are counted below).
  const robotsBlocked = new Set(profile.access.filter((a) => a.robots.state === "disallowed").map((a) => a.crawler.id));
  const edgeBlocks = edgeOn ? edge.crawlers.filter((c) => !robotsBlocked.has(c.crawlerId) && edgeBlocked(edge, c.crawlerId)) : [];
  // The last is the site's primary traffic source (server logs, the tag or GA4, W5-D).
  const [logs, fetch, runs, traffic] = profile.sources;
  const trafficGa4 = traffic.source === "ga4";
  const engines = Object.fromEntries(p.capabilities.engines.map((e) => [e.id, e.label.split(" · ")[0]]));
  const blocked = profile.access.filter((a) => a.robots.state === "disallowed" && !a.crawler.tokenOnly);
  const allowed = profile.access.filter((a) => a.robots.state !== "disallowed" && !a.crawler.tokenOnly);
  const tokens = profile.access.filter((a) => a.crawler.tokenOnly);
  // Before AllSight first reads robots.txt, access is unknown, not "allowed".
  const robotsKnown = profile.access.some((a) => a.robots.state !== "unknown");
  const refused = allowed.filter((a) => a.refused);
  const touching = profile.decisions.filter((d) => d.affects.some((u) => u === page.path || (u.endsWith("/") && page.path.startsWith(u)))).map((d) => d.id);
  const href = `${p.siteBase}/pages/${pageId}`;

  return (
    <PendingProvider>
      <CrumbLabel href={href} label={page.path} />
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={Object.fromEntries(facetList)} sources={profile.sources.filter((s) => s.source !== "site_fetch")} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight break-all">{page.path}</h1>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-ink-secondary">
              {page.title && <span>{page.title}</span>}
              <span className="text-muted-foreground">
                {page.host} · {KIND[page.kind]} · first seen {formatDate(page.firstSeenAt, { year: true })}
              </span>
              <a href={page.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                Open the page
                <ExternalLink aria-hidden className="size-3" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </p>
            {page.variants.length > 1 && (
              <Collapsible>
                <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground">
                  <ChevronRight aria-hidden className="size-3.5 transition-transform group-data-[panel-open]:rotate-90" />
                  {page.variants.length} URL variants folded in (url_norm@1)
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="mt-1.5 flex flex-col gap-0.5 font-mono text-xs text-muted-foreground">
                    {page.variants.map((v) => (
                      <li key={v.url}>
                        {v.url} <span className="font-sans">· {formatCount(v.requests)} requests</span>
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <LogForPage path={page.path} />
            <CopyLink />
          </div>
        </header>
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}

        <section aria-labelledby="access-title" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
          <header className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="access-title" className="text-md font-medium">
              {blocked.length + edgeBlocks.length
                ? `${blocked.length + edgeBlocks.length} AI crawler${blocked.length + edgeBlocks.length === 1 ? " is" : "s are"} blocked from this page`
                : robotsKnown
                  ? "Every AI crawler may fetch this page"
                  : refused.length
                    ? `${refused.length} AI crawler${refused.length === 1 ? " was" : "s were"} refused on this page`
                    : "Whether robots.txt allows AI crawlers here isn't checked yet"}
            </h2>
            {robotsKnown && <ProvenanceBadge provenance="measured" source="robots.txt fetch" details={["robots.txt evaluated for this path, by the file in force today."]} />}
          </header>
          {edgeOn ? (
            <PageAccess profile={profile} edge={edge} path={page.path} siteRef={p.ref} siteBase={p.siteBase} />
          ) : (
            <>
          {blocked.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {blocked.map((a) => (
                <li key={a.crawler.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                  <span className="w-40 font-medium">{a.crawler.token}</span>
                  <AccessBadge access={a.robots} crawler={a.crawler} path={page.path} />
                  <span className="text-xs text-muted-foreground">
                    robots.txt line {a.robots.line}
                    {a.robots.since && `, since ${formatDate(a.robots.since, { year: true })}`}
                    {a.refused && ` · ${formatCount(a.refused.requests)} requests still got ${a.refused.status} from your server (the reason isn't in logs)`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {robotsKnown ? (
            <ul aria-label="Allowed crawlers" className="flex flex-wrap gap-x-4 gap-y-1.5">
              {allowed.map((a) => (
                <li key={a.crawler.id} className="inline-flex items-center gap-1.5 text-sm">
                  <span>{a.crawler.token}</span>
                  <AccessBadge access={a.robots} crawler={a.crawler} path={page.path} compact />
                </li>
              ))}
            </ul>
          ) : allowed.length ? (
            <ul aria-label="AI crawlers that fetched this page" className="flex flex-col gap-1.5">
              {allowed.map((a) => (
                <li key={a.crawler.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                  <span className="w-40 font-medium">{a.crawler.token}</span>
                  <AccessBadge access={a.robots} crawler={a.crawler} path={page.path} />
                  {a.refused && (
                    <span className="text-xs text-muted-foreground">
                      {formatCount(a.refused.requests)} requests refused (401, 402, 403 or 429) since {formatDate(a.refused.since, { year: true })}; the reason isn&apos;t in logs
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No AI crawler has fetched this page yet.</p>
          )}
            </>
          )}
          {tokens.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Training opt-outs: {tokens.map((a) => `${a.crawler.token} ${a.robots.state === "disallowed" ? "disallowed" : "allowed"}`).join(", ")}. These tokens control AI training use, not fetching.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {edgeOn
              ? edge.status === "ready" || edge.can === "request"
                ? "Cloudflare's rules are as AllSight last read them. Blocking or allowing here changes Cloudflare only (robots.txt stays as it is) and is recorded as a decision."
                : "Cloudflare's rules are shown read-only: allow / block is turned on under Setup → Sources → Cloudflare."
              : "Blocking or allowing a crawler from here needs the site on Cloudflare (Setup → Sources); otherwise change robots.txt and AllSight detects it."}
          </p>
        </section>

        {score && <ScoreCard score={score} siteRef={p.ref} />}

        {logs.status === "not_connected" || logs.status === "awaiting_first_data" ? (
          <div className="rounded-lg border bg-card p-6">
            <EmptyState variant={logs.status === "not_connected" ? "not_connected" : "awaiting"}>
              {logs.status === "not_connected"
                ? "Install the AllSight collector or connect Cloudflare to see which AI crawlers fetch this page, how often and with what result."
                : (logs.note ?? "Waiting for the first logs.")}
            </EmptyState>
          </div>
        ) : (
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-w-0 flex-col gap-3">
              <PageActivity
                path={page.path}
                series={profile.activity}
                annotations={annotations}
                touching={touching}
                range={p.range}
                grain={p.grain}
                source={logs}
                siteBase={p.siteBase}
                timezone={p.site.timezone}
              />
              {profile.crawl && profile.crawl.requests > 0 && (
                <div className="flex flex-col gap-1.5 rounded-lg border bg-card p-4">
                  <h2 className="flex items-center gap-2 text-sm font-medium">
                    Status codes
                    <DeltaPill delta={profile.crawl.delta} unit="count" polarity="up_good" compareLabel="requests vs previous period" />
                  </h2>
                  <StatusBar status={profile.crawl.status} legend />
                </div>
              )}
            </div>
            <Section title="Last fetch" description="The most recent request per AI crawler">
              <table className="w-full text-sm">
                <caption className="sr-only">Last fetch per AI crawler</caption>
                <thead className="sr-only">
                  <tr>
                    <th scope="col">Crawler</th>
                    <th scope="col">When</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {profile.lastFetch.map((f) => (
                    <tr key={f.crawler.id}>
                      <th scope="row" className="py-1.5 text-left font-normal">
                        {f.crawler.token}
                      </th>
                      <td className="py-1.5 text-xs text-muted-foreground" suppressHydrationWarning>
                        {f.at ? formatSeen(f.at) : blocked.some((b) => b.crawler.id === f.crawler.id) ? "— (blocked)" : "not in range"}
                      </td>
                      <td className="py-1.5 text-right text-xs tabular-nums">{f.status ?? ""}</td>
                    </tr>
                  ))}
                  {!profile.lastFetch.length && (
                    <tr>
                      <td colSpan={3} className="py-1.5 text-sm text-muted-foreground">
                        No AI crawler has fetched this page yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Section>
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          <Section
            title="Cited in AI answers"
            description={
              <span className="inline-flex flex-wrap items-center gap-x-2">
                Runs whose answer links to this page
                <ProvenanceBadge provenance="sampled" source="API answers" n={profile.citations?.total.n} k={profile.citations?.total.k} />
              </span>
            }
          >
            {!profile.citations ? (
              <EmptyState variant={runs.status === "not_connected" ? "blank" : "awaiting"} size="sm">
                {runs.status === "not_connected" ? "No prompts yet. Add prompts to see which answers cite this page." : "Answers are being collected."}
              </EmptyState>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-sm">
                  <span className="text-2xl font-semibold tabular-nums">{formatCount(profile.citations.total.k)}</span>{" "}
                  <span className="text-muted-foreground">
                    of {formatCount(profile.citations.total.n)} runs cited it
                    {profile.citations.total.n >= 5 &&
                      ` (${formatPercent(profile.citations.total.k / profile.citations.total.n, { sampled: true })}, likely ${formatPercent(profile.citations.total.lo, { sampled: true })}–${formatPercent(profile.citations.total.hi, { sampled: true })})`}
                  </span>
                </p>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {profile.citations.byEngine.map((e) => (
                    <li key={e.engineId} className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">{engines[e.engineId] ?? e.engineId}</span>
                      <span className="tabular-nums">
                        {e.k} of {e.n}
                      </span>
                    </li>
                  ))}
                </ul>
                {profile.citations.prompts.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <h3 className="text-xs font-medium text-muted-foreground">Prompts that cite it</h3>
                    <ul className="flex flex-col divide-y">
                      {profile.citations.prompts.slice(0, 6).map((c) => (
                        <li key={`${c.promptId}-${c.engineId}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 text-sm">
                          <Link href={`${p.siteBase}/answers/runs/${c.runId}`} className="min-w-0 truncate hover:underline hover:underline-offset-4">
                            “{c.text}”
                          </Link>
                          <span className="flex items-center gap-2 text-xs text-muted-foreground">
                            {engines[c.engineId]}
                            <RunStrip k={c.k} n={c.n} />
                            <span className="tabular-nums">
                              {c.k} of {c.n}
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">No prompt&apos;s answers cited this page in the range.</p>
                )}
                {profile.citations.retrieved > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Also read without being cited in {formatCount(profile.citations.retrieved)} runs: the engine consulted the page but linked something else.
                  </p>
                )}
              </div>
            )}
          </Section>

          <Section
            title="AI-referred visitors"
            description={
              <span className="inline-flex flex-wrap items-center gap-x-2">
                Visits from AI platforms that landed here
                {traffic.status !== "not_connected" &&
                  (trafficGa4 ? (
                    <ProvenanceBadge provenance="reported" source="GA4" dataThrough={traffic.dataThrough} qualifiers={["delayed_source"]} />
                  ) : (
                    <ProvenanceBadge
                      provenance="measured"
                      source={traffic.label}
                      details={[
                        traffic.source === "tag"
                          ? "AI-referred visits the tracking tag counted on this page."
                          : "AI-referred landings: requests to this page whose Referer or utm_source names an AI platform.",
                      ]}
                    />
                  ))}
              </span>
            }
          >
            {!profile.visits ? (
              <EmptyState variant="not_connected" size="sm">
                No traffic source holds AI-referred visits for this site yet, so they are unknown, not zero. Connect Google Analytics 4, or install the collector, under Setup →
                Sources.
              </EmptyState>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="flex items-baseline gap-2">
                  <span className="text-2xl font-semibold tabular-nums">{formatCount(profile.visits.v)}</span>
                  <span className="text-sm text-muted-foreground">{trafficGa4 ? "sessions" : traffic.source === "tag" ? "visits" : "landings"}</span>
                  <DeltaPill delta={profile.visits.delta} unit="count" polarity="up_good" />
                </p>
                <ul className="flex flex-col gap-1 text-sm">
                  {profile.visits.byPlatform.map((v) => (
                    <li key={v.platform} className="flex items-center justify-between gap-3">
                      <PlatformBadge platform={v.platform} />
                      <span className="tabular-nums">{formatCount(v.v)}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  {trafficGa4
                    ? `${formatCount(profile.visits.keyEvents)} key event${profile.visits.keyEvents === 1 ? "" : "s"} · GA4 reports about two days behind and revises the last 14 days.`
                    : traffic.source === "tag"
                      ? `${formatCount(profile.visits.keyEvents)} key event${profile.visits.keyEvents === 1 ? "" : "s"} · from the tracking tag.`
                      : `From ${traffic.label}: arrivals, not sessions. Key events come from GA4 or the tag.`}
                </p>
              </div>
            )}
          </Section>
        </div>

        <Section title="Decisions touching this page" description="Changes that name this page or its folder, then site-wide ones">
          {profile.decisions.length ? (
            <DecisionItems items={profile.decisions} siteBase={p.siteBase} timezone={p.site.timezone} note={(d) => (touching.includes(d.id) ? null : "site-wide")} />
          ) : (
            <p className="text-sm text-muted-foreground">No changes logged for this page yet.</p>
          )}
          <div>
            <LogForPage path={page.path} variant="outline" />
          </div>
        </Section>
        <p className="text-xs text-muted-foreground">Robots.txt: {fetch.lastDataAt ? `fetched ${formatAgo(fetch.lastDataAt)}` : "not fetched yet"}.</p>
      </PendingRegion>
    </PendingProvider>
  );
}
