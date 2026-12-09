import Link from "next/link";
import { CircleCheck, Hourglass, KeyRound, TriangleAlert } from "lucide-react";
import { SeverityIcon } from "@/components/alerts/severity";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { HealthIcon, healthLabel } from "@/components/shell/site-health";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { METRICS, PROVENANCE } from "@/lib/data/catalog";
import type { PortfolioSite, Site } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate, formatPercent, formatRange } from "@/lib/format";
import { cn } from "@/lib/utils";

// The portfolio's table (05 §2.4, 04 B1): one row per site, in the order the
// server sorted them (what needs attention first). Each number carries its
// provenance glyph; a site without a source shows why, never a zero.

const COLLECTOR = {
  receiving: { icon: CircleCheck, className: "text-status-good" },
  silent: { icon: TriangleAlert, className: "text-status-warning" },
  never_seen: { icon: Hourglass, className: "text-muted-foreground" },
  no_key: { icon: KeyRound, className: "text-muted-foreground" },
} as const;

function Muted({ children }: { children: React.ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

function Attention({ site, base, alertsHref }: { site: PortfolioSite; base: string; alertsHref: string }) {
  const top = site.alerts.top;
  if (!top) return <Muted>Nothing open</Muted>;
  const action = top.actions[0];
  return (
    <div className="flex max-w-80 min-w-56 items-start gap-2">
      <SeverityIcon severity={top.severity} className="mt-0.5" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">
          {top.title}
          {site.alerts.unread > 0 && <span className="ml-1.5 rounded-sm bg-accent-brand/10 px-1 text-[0.6875rem] font-medium text-accent-brand">{site.alerts.unread} new</span>}
        </span>
        <span className="flex flex-wrap gap-x-2 text-xs">
          {action && (
            <Link href={`${base}/${action.section}`} className="underline underline-offset-4 hover:text-foreground">
              {action.label}
            </Link>
          )}
          {site.alerts.open > 1 && (
            <Link href={alertsHref} className="text-muted-foreground hover:text-foreground">
              +{site.alerts.open - 1} more
            </Link>
          )}
        </span>
      </div>
    </div>
  );
}

function Crawled({ site, base }: { site: PortfolioSite; base: string }) {
  const c = site.crawled;
  if (!c) {
    return (
      <Link href={`${base}/setup/sources`} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
        No crawler source yet
      </Link>
    );
  }
  const source = c.source === "logs" ? "the site's own logs" : "Cloudflare";
  return (
    <div className="flex flex-col gap-0.5 tabular-nums" title={`${PROVENANCE[c.provenance].label}, from ${source}`}>
      <span className="flex items-center gap-1 text-sm">
        <ProvenanceGlyph provenance={c.provenance} className="size-3 text-muted-foreground" />
        <span className="sr-only">{PROVENANCE[c.provenance].label}: </span>
        <span className="font-medium">{formatCount(c.pages)}</span>
        <span className="text-muted-foreground">{c.pages === 1 ? "page" : "pages"}</span>
      </span>
      <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {formatCount(c.requests)} requests
        {c.previousRequests !== null && (
          <DeltaPill
            delta={{ abs: c.requests - c.previousRequests, pct: c.previousRequests ? (c.requests - c.previousRequests) / c.previousRequests : null }}
            unit={METRICS.crawler_requests.unit}
            polarity={METRICS.crawler_requests.polarity}
            compareLabel="vs the 28 days before"
          />
        )}
      </span>
    </div>
  );
}

function Mentioned({ site }: { site: PortfolioSite }) {
  const a = site.answers;
  if (!a) return <Muted>No prompt runs</Muted>;
  const rate = a.mentioned / a.runs;
  return (
    <div className="flex flex-col gap-0.5 tabular-nums">
      <span className="flex items-center gap-1 text-sm">
        <ProvenanceGlyph provenance="sampled" className="size-3 text-muted-foreground" />
        <span className="sr-only">Sampled: </span>
        <span className="font-medium">{formatPercent(rate, { sampled: true })}</span>
        <span className="text-xs text-muted-foreground">
          {formatCount(a.mentioned)} of {formatCount(a.runs)} runs
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        cited in {formatCount(a.cited)}
        {a.previous && (
          <DeltaPill
            delta={{ abs: rate - a.previous.mentioned / a.previous.runs, pct: null }}
            unit="ratio"
            polarity={METRICS.mention_rate.polarity}
            sampled
            compareLabel={`vs ${a.previous.mentioned} of ${a.previous.runs} runs the 28 days before`}
          />
        )}
      </span>
    </div>
  );
}

function Collector({ site, base }: { site: PortfolioSite; base: string }) {
  const c = COLLECTOR[site.collector.state];
  return (
    <Link href={`${base}/setup/sources/logs`} className="flex flex-col gap-0.5 hover:underline hover:underline-offset-4">
      <span className="flex items-center gap-1.5 text-sm">
        <c.icon aria-hidden className={cn("size-3.5 shrink-0", c.className)} />
        {site.collector.label}
      </span>
      <span className="text-xs text-muted-foreground tabular-nums" suppressHydrationWarning>
        {site.collector.state === "no_key"
          ? "Not installed"
          : `${formatCount(site.collector.eventsLast24h)} events in 24 h${site.collector.lastEventAt ? ` · last ${formatAgo(site.collector.lastEventAt)}` : ""}`}
      </span>
      {site.archive && (
        <span className="text-xs text-muted-foreground" suppressHydrationWarning>
          Archive: {site.archive.lastPullAt ? `pulled ${formatAgo(site.archive.lastPullAt)}` : "not pulled yet"}
        </span>
      )}
    </Link>
  );
}

export function PortfolioTable({ org, sites, scopeSites, caption }: { org: string; sites: PortfolioSite[]; scopeSites: Map<string, Site>; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow>
            <TableHead>Site</TableHead>
            <TableHead>Needs attention</TableHead>
            <TableHead>Crawled</TableHead>
            <TableHead>Mentioned &amp; cited</TableHead>
            <TableHead>Referred</TableHead>
            <TableHead>Collector</TableHead>
            <TableHead>Last decision</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sites.map((site) => {
            const base = `/${org}/${site.primaryHost}`;
            const scoped = scopeSites.get(site.siteId);
            return (
              <TableRow key={site.siteId} className="align-top">
                <TableCell>
                  <div className="flex min-w-44 flex-col gap-0.5">
                    <Link href={base} className="flex items-center gap-1.5 font-medium hover:underline hover:underline-offset-4">
                      {scoped && <HealthIcon health={scoped.health} />}
                      {site.primaryHost}
                    </Link>
                    {scoped && (
                      <span className="max-w-60 text-xs whitespace-normal text-muted-foreground">
                        {healthLabel(scoped.health)}
                        {scoped.health === "setup" ? ` · ${scoped.onboarding.done} of ${scoped.onboarding.total} set up` : ""}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {formatRange(site.window.from, site.window.to)}
                      {site.window.includesToday ? " (today so far)" : ""}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="whitespace-normal">
                  <Attention site={site} base={base} alertsHref={`/${org}/alerts?site=${site.siteId}`} />
                </TableCell>
                <TableCell>
                  <Crawled site={site} base={base} />
                </TableCell>
                <TableCell>
                  <Mentioned site={site} />
                </TableCell>
                <TableCell>
                  {"available" in site.referred ? (
                    <span className="text-xs text-muted-foreground" title={site.referred.reason}>
                      —<span className="sr-only">{site.referred.reason}</span>
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-sm tabular-nums">
                      <ProvenanceGlyph provenance={site.referred.provenance} className="size-3 text-muted-foreground" />
                      {formatCount(site.referred.visits)}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <Collector site={site} base={base} />
                </TableCell>
                <TableCell className="whitespace-normal">
                  {site.lastDecision ? (
                    <Link href={`${base}/decisions`} className="flex max-w-48 flex-col gap-0.5 hover:underline hover:underline-offset-4">
                      <span className="line-clamp-2 text-sm">{site.lastDecision.title}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(site.lastDecision.occurredAt.slice(0, 10), { year: true })}</span>
                    </Link>
                  ) : (
                    <Muted>None yet</Muted>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
