import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { ControlBar } from "@/components/controls/control-bar";
import { EmptyState } from "@/components/empty-state";
import { PendingProvider, PendingRegion } from "@/components/pending";
import { Section } from "@/components/overview/shared";
import { CantSee } from "@/components/section/cant-see";
import { StatTile } from "@/components/section/stat-tile";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { KeyEvents } from "@/components/traffic/key-events";
import { LandingPages } from "@/components/traffic/landing-pages";
import { TrafficSources } from "@/components/traffic/traffic-sources";
import { TrafficTrend } from "@/components/traffic/traffic-trend";
import { getAnnotations, isDemoSite } from "@/lib/data";
import { PLATFORMS } from "@/lib/data/catalog";
import { getTraffic } from "@/lib/data/traffic";
import type { FacetValue, FilterDimension, PlatformId, TrafficSourceSummary } from "@/lib/data/types";
import { formatCount, formatDate, formatPercent } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// Traffic (04 C13, 05 §4.3): how many people AI platforms send, where they
// land, and whether they convert. From every source the site has (server
// logs' AI-referred landings and the tracking tag's visits and key events,
// measured; GA4's sessions, share and key events,
// reported), never added up (C5): the primary source draws the chart and the
// landing pages, each source's own numbers sit beside it, and an earlier
// source's history is drawn next to the primary's, never joined (C13).

const FILTERS: FilterDimension[] = ["platform", "folder"];

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/traffic">): Promise<Metadata> {
  return { title: `Traffic · ${decodeURIComponent((await params).site)}` };
}

const label = (s: TrafficSourceSummary) => (s.source === "ga4" ? "GA4" : s.label);

export default async function TrafficPage({ params, searchParams }: PageProps<"/[org]/[site]/traffic">) {
  const p = await loadSitePage(params, searchParams);
  const compare = p.compare ? { from: p.compare.from, to: p.compare.to } : null;
  const [report, annotations] = await Promise.all([
    getTraffic(p.userId, { siteId: p.site.id, range: { from: p.range.from, to: p.range.to }, compare, filters: p.state.filters, grain: p.grain }),
    getAnnotations(p.userId, { siteId: p.site.id, from: p.range.from, to: p.range.to }),
  ]);
  const primary = report.sources.find((s) => s.primary)!;
  const others = report.sources.filter((s) => !s.primary);
  const ga4 = report.sources.find((s) => s.source === "ga4");
  const share = primary.share ? primary : others.find((s) => s.share);
  const keySource = report.keyEvents ? report.sources.find((s) => s.source === report.keyEvents!.source) : undefined;
  const anything = report.sources.some((s) => s.visits);
  const connected = report.sources.some((s) => s.status.status !== "not_connected");
  const handoverLabel = report.handover ? (report.sources.find((s) => s.source === report.handover!.from)?.label ?? null) : null;

  // The filters offer what the report holds: its platforms and landing folders.
  const platforms = new Map<PlatformId, number>();
  for (const s of report.trend) if ("platform" in s.key && s.key.platform) platforms.set(s.key.platform, s.total.v);
  const folders = new Map<string, number>();
  for (const r of report.landingPages) {
    if (!r.pageId) continue;
    const folder = r.path === "/" ? "/" : `/${r.path.split("/")[1]}/`;
    folders.set(folder, (folders.get(folder) ?? 0) + r.visits);
  }
  const facets: Partial<Record<FilterDimension, FacetValue[]>> = {
    platform: [...platforms].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, label: PLATFORMS[value].name, count })),
    folder: [...folders].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, label: value, count })),
  };
  const provenanceOf = (s: TrafficSourceSummary) => ({ provenance: s.provenance, source: label(s), qualifiers: s.qualifiers, dataThrough: s.provenance === "reported" ? s.status.dataThrough : undefined, details: [s.method] });

  return (
    <PendingProvider>
      <ControlBar state={p.state} resolved={p.range} today={p.today} timezone={p.site.timezone} dims={FILTERS} facets={facets} sources={report.sources.map((s) => s.status)} />
      <PendingRegion className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <SectionHeader title="Traffic" purpose="How many people AI platforms send, where they land, and whether they convert." />
        {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}

        {!connected && !anything ? (
          <div className="rounded-lg border bg-card p-6">
            <EmptyState
              variant="not_connected"
              actions={
                <>
                  <Link href={`${p.siteBase}/setup/sources/ga4`} className={buttonVariants({ size: "sm" })}>
                    Connect Google Analytics 4
                  </Link>
                  <Link href={`${p.siteBase}/setup/sources/logs`} className={buttonVariants({ size: "sm", variant: "outline" })}>
                    Set up server logs
                  </Link>
                </>
              }
            >
              Connect GA4 to see the sessions ChatGPT, Perplexity, Gemini, Copilot and Claude send, where they land and the key events they lead to, with history. Or install
              AllSight&apos;s collector: it counts every AI-referred landing your server answers.
            </EmptyState>
          </div>
        ) : !anything && primary.status.status === "awaiting_first_data" ? (
          <div className="rounded-lg border bg-card p-6">
            <EmptyState variant="awaiting">{primary.status.note ?? "Waiting for the first data. Traffic fills in automatically."}</EmptyState>
          </div>
        ) : (
          <>
            <section aria-label="Key numbers" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile
                label={`AI-referred ${primary.unit.many}`}
                metric="ai_referral_sessions"
                value={primary.visits ? formatCount(primary.visits.v, { compact: true }) : "—"}
                delta={primary.visits?.delta}
                points={primary.visits?.points}
                provenance={provenanceOf(primary)}
                sub={primary.visits ? `${primary.label}, the primary source.` : undefined}
                missing={primary.visits ? undefined : <EmptyState variant="zero" size="sm">{primary.status.note ?? `${primary.label} has nothing for this range.`}</EmptyState>}
              />
              <StatTile
                label="Share of all visits"
                metric="ai_referral_share"
                value={share?.share ? formatPercent(share.share.v) : "—"}
                delta={share?.share?.delta}
                provenance={share ? provenanceOf(share) : undefined}
                sub={share && share !== primary ? `From ${share.label}: AI-referred ${share.unit.many} over all of its ${share.unit.many}.` : undefined}
                missing={
                  share?.share ? undefined : (
                    <EmptyState variant="not_connected" size="sm" title="Needs GA4">
                      {primary.source === "logs" ? "Server logs keep no human visits, so they have no share." : `${primary.label} doesn't report a share of all visits.`}
                    </EmptyState>
                  )
                }
              />
              <StatTile
                label="Key events from AI visits"
                metric="ai_conversions"
                value={keySource?.keyEvents ? formatCount(keySource.keyEvents.v) : "—"}
                delta={keySource?.keyEvents?.delta}
                provenance={keySource ? provenanceOf(keySource) : undefined}
                sub={keySource && keySource !== primary ? `From ${keySource.label}. Revised for up to 14 days.` : keySource ? "Revised by GA4 for up to 14 days." : undefined}
                missing={
                  keySource?.keyEvents ? undefined : (
                    <EmptyState variant="not_connected" size="sm" title="Needs GA4">
                      Key events come from GA4 or the tracking tag.{" "}
                      <Link href={`${p.siteBase}/setup/sources/ga4`} className="underline underline-offset-4">
                        Connect it
                      </Link>
                    </EmptyState>
                  )
                }
              />
              {others[0] && (
                <StatTile
                  label={`AI-referred ${others[0].unit.many} (${label(others[0])})`}
                  value={others[0].visits ? formatCount(others[0].visits.v, { compact: true }) : "—"}
                  delta={others[0].visits?.delta}
                  points={others[0].visits?.points}
                  provenance={others[0].visits ? provenanceOf(others[0]) : undefined}
                  sub={others[0].visits ? "Its own count, never added to the primary's." : undefined}
                  missing={
                    others[0].visits ? undefined : (
                      <EmptyState variant="not_connected" size="sm">
                        {others[0].status.status === "not_connected" ? `${others[0].label} isn't connected.` : (others[0].status.note ?? "Nothing in this range yet.")}
                      </EmptyState>
                    )
                  }
                />
              )}
            </section>

            <TrafficTrend
              trend={report.trend}
              handover={report.handover}
              filtered={p.state.filters.length > 0}
              handoverLabel={handoverLabel}
              unit={primary.unit.many}
              source={primary.status}
              annotations={annotations}
              range={p.range}
              compare={compare}
              grain={p.grain}
              siteBase={p.siteBase}
              host={p.site.primaryHost}
              timezone={p.site.timezone}
            />

            <TrafficSources sources={report.sources} chosen={report.chosen} canChoose={report.canChoose} siteRef={p.ref} siteBase={p.siteBase} />

            <Section
              title="Where they land"
              description={`The pages AI-referred ${primary.unit.many} arrive on, from ${primary.label}. Select a page for its full AI profile.`}
              id="landing-pages"
            >
              {report.landingPages.length ? (
                <LandingPages rows={report.landingPages} total={report.landingPagesTotal} unit={primary.unit.many} siteBase={p.siteBase} carried={p.carried} />
              ) : (
                <EmptyState variant={p.state.filters.length ? "filtered" : "zero"} size="sm">
                  {p.state.filters.length ? "No landing pages match these filters." : `No AI-referred ${primary.unit.many} in this range while ${primary.label} was reporting.`}
                </EmptyState>
              )}
            </Section>

            {report.keyEvents && keySource && (
              <Section title="Do they convert?" description={`Key events in AI-referred sessions, from ${keySource.label}.`} id="key-events">
                <KeyEvents data={report.keyEvents} status={keySource.status} range={p.range} grain={p.grain} siteBase={p.siteBase} timezone={p.site.timezone} />
              </Section>
            )}

            {ga4 && ga4.status.status !== "not_connected" && ga4.status.tz !== p.site.timezone && (
              <p className="text-xs text-muted-foreground">
                GA4&apos;s days are in its property&apos;s timezone ({ga4.status.tz.replace(/_/g, " ")}); this site&apos;s are in {p.site.timezone.replace(/_/g, " ")}. Each source keeps its own days.
                {ga4.status.dataThrough && ` GA4 is final through ${formatDate(ga4.status.dataThrough)}.`}
              </p>
            )}
          </>
        )}

        <CantSee
          items={[
            "Visits from Google's AI Overviews and AI Mode: they arrive as ordinary Google search, with nothing to tell them apart.",
            "AI visits with no referrer and no utm_source (\"dark\" AI traffic): many app clicks and copied links arrive as Direct. Vendor estimates put it at a third to two thirds of AI visits; nobody can measure it.",
            "ChatGPT clicks that carry only utm_source=chatgpt.com before GA4's AI Assistant channel existed are counted by AllSight's referrer list, not GA4's channel.",
            "Server logs count arrivals, not sessions: a reload or a second tab counts again, and the pages after the first aren't joined to it. On BD sites the widget sees rendered pages only.",
            "GA4 misses visitors who block analytics or refuse consent; logs don't depend on consent.",
          ]}
        />
      </PendingRegion>
    </PendingProvider>
  );
}
