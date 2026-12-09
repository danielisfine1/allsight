import Link from "next/link";
import { ArrowRight, ArrowUpRight, EqualApproximately } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/empty-state";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { MetricInfo } from "@/components/metrics/metric-info";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { RunStrip } from "@/components/metrics/run-strip";
import { Sparkline } from "@/components/metrics/sparkline";
import { METRICS } from "@/lib/data/catalog";
import type { OverviewData } from "@/lib/data/overview";
import type { Filter, MetricId, Series, SourceStatus } from "@/lib/data/types";
import { formatCount, formatDate, formatPercent } from "@/lib/format";
import { describeFilters, sourceName, UnsupportedNote } from "./shared";

// ① The headline (05 §2.1, D11): crawled → mentioned & cited → referred, as
// three concrete numbers. Not a funnel: different sources and populations,
// so the arrows carry no conversion rate (said on hover and focus).

export function DiscoveryPath({ data, siteBase, query, filters }: { data: OverviewData; siteBase: string; query: string; filters: Filter[] }) {
  const source = (id: SourceStatus["source"]) => data.sources.find((s) => s.source === id);
  const compareLabel = data.compare?.mode === "previous_year" ? "vs same period last year" : "vs previous period";
  return (
    <section aria-label="Discovery path" className="grid gap-3 lg:grid-cols-[1fr_auto_1fr_auto_1fr]">
      <Tile title="Crawled" href={`${siteBase}/crawlers${query}`} metric="crawler_urls_unique">
        <CrawledBody data={data} status={source("logs")} siteBase={siteBase} filters={filters} compareLabel={compareLabel} />
      </Tile>
      <NarrativeArrow />
      <Tile title="Mentioned & cited" href={`${siteBase}/answers${query}`} metric="mention_rate">
        <AnswersBody data={data} status={source("prompt_runs")} siteBase={siteBase} filters={filters} compareLabel={compareLabel} />
      </Tile>
      <NarrativeArrow />
      <Tile title="Referred" href={`${siteBase}/traffic${query}`} metric="ai_referral_sessions">
        {/* The site's primary traffic source (server logs or GA4, W5-D): the series says which. */}
        <ReferredBody data={data} status={source(data.path.ai_referral_sessions?.source ?? "ga4")} siteBase={siteBase} filters={filters} compareLabel={compareLabel} />
      </Tile>
    </section>
  );
}

function Tile({ title, href, metric, children }: { title: string; href: string; metric: MetricId; children: React.ReactNode }) {
  return (
    <div className="flex min-h-52 flex-col gap-2 rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-0.5 text-sm font-medium text-ink-secondary">
          {title}
          <MetricInfo metric={metric} />
        </h2>
        <Link href={href} className="inline-flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground hover:text-foreground">
          Details
          <ArrowUpRight aria-hidden className="size-3.5" />
        </Link>
      </div>
      {children}
    </div>
  );
}

function NarrativeArrow() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" />}
        aria-label="Why there's no rate between these stages"
        className="hidden size-6 items-center justify-center self-center rounded-full text-muted-foreground hover:text-foreground lg:flex"
      >
        <ArrowRight className="size-4" />
      </TooltipTrigger>
      <TooltipContent className="max-w-60 text-pretty">
        Different sources and populations, so there&apos;s no conversion rate between these stages.
      </TooltipContent>
    </Tooltip>
  );
}

type BodyProps = { data: OverviewData; status?: SourceStatus; siteBase: string; filters: Filter[]; compareLabel: string };

/** The ways a tile can have no number (09 §4): not connected, waiting, a source that stopped, filtered to nothing. */
function Missing({ status, siteBase, filters, what, connectText }: { status?: SourceStatus; siteBase: string; filters: Filter[]; what: string; connectText: string }) {
  if (!status || status.status === "not_connected") {
    return (
      <EmptyState
        variant="not_connected"
        size="sm"
        className="mt-1"
        actions={
          <Link href={`${siteBase}/setup/sources`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Connect
          </Link>
        }
      >
        {connectText}
      </EmptyState>
    );
  }
  if (status.status === "awaiting_first_data") {
    return (
      <EmptyState variant="awaiting" size="sm" className="mt-1">
        {status.note ?? "First data in about an hour. We'll fill this in automatically."}
      </EmptyState>
    );
  }
  if (!filters.length) {
    // Connected, nothing in this range: a source that stopped working says why; otherwise there's simply no data yet.
    const stopped = !["healthy", "backfilling", "connecting"].includes(status.status);
    return (
      <EmptyState variant={stopped ? "error" : "awaiting"} title={stopped ? "Not updating" : undefined} size="sm" className="mt-1">
        {status.note ?? `No ${what} from ${status.label} in this range yet.`}
      </EmptyState>
    );
  }
  return (
    <EmptyState variant="filtered" size="sm" className="mt-1">
      No {what} match {describeFilters(filters)} in this range.
    </EmptyState>
  );
}

function Big({ value, caption }: { value: string; caption: string }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-3xl font-semibold tracking-tight">{value}</span>
      <span className="text-sm text-ink-secondary">{caption}</span>
    </p>
  );
}

function CrawledBody({ data, status, siteBase, filters, compareLabel }: BodyProps) {
  const pages = data.path.crawler_urls_unique;
  const requests = data.path.crawler_requests;
  if (!pages || !requests) {
    return <Missing status={status} siteBase={siteBase} filters={filters} what="crawler requests" connectText="Connect Cloudflare or server logs to see which pages AI crawlers fetch." />;
  }
  return (
    <>
      <Big value={formatCount(pages.total.v)} caption={pages.total.v === 1 ? "page fetched by AI crawlers" : "pages fetched by AI crawlers"} />
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <DeltaPill delta={pages.delta} unit="count" polarity={METRICS.crawler_urls_unique.polarity} compareLabel={compareLabel} />
        <span className="text-muted-foreground">
          {formatCount(requests.total.v)} requests <DeltaPill delta={requests.delta} unit="count" polarity="up_good" compareLabel={compareLabel} />
        </span>
      </p>
      {requests.total.v === 0 && <p className="text-sm text-muted-foreground">AI crawlers made no requests in this range.</p>}
      <TileFooter series={requests} label="AI crawler requests" status={status} />
    </>
  );
}

function AnswersBody({ data, status, siteBase, filters, compareLabel }: BodyProps) {
  const mention = data.path.mention_rate;
  const citation = data.path.citation_rate;
  const score = data.path.visibility_score;
  if (!mention?.total.n) {
    return <Missing status={status} siteBase={siteBase} filters={filters} what="answers" connectText="Add prompts to test how AI assistants answer about you." />;
  }
  const engines = data.capabilities.engines.filter((e) => e.status === "active");
  return (
    <>
      <Big value={formatPercent(mention.total.v, { sampled: true })} caption="of runs mention you" />
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <span className="text-muted-foreground tabular-nums">
          {formatCount(mention.total.k ?? 0)} of {formatCount(mention.total.n ?? 0)} runs
        </span>
        <RunStrip k={mention.total.k ?? 0} n={mention.total.n ?? 0} />
        <DeltaPill delta={mention.delta} unit="ratio" polarity="up_good" sampled compareLabel={compareLabel} />
      </p>
      {citation && (
        <p className="text-sm text-ink-secondary">
          Cited in {formatPercent(citation.total.v, { sampled: true })}{" "}
          <span className="text-muted-foreground tabular-nums">
            ({formatCount(citation.total.k ?? 0)} of {formatCount(citation.total.n ?? 0)})
          </span>{" "}
          <DeltaPill delta={citation.delta} unit="ratio" polarity="up_good" sampled compareLabel={compareLabel} />
        </p>
      )}
      {score && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-ink-secondary">
          Visibility score <span className="font-medium text-foreground tabular-nums">{Math.round(score.total.v)}</span>
          <EqualApproximately aria-label="estimated" className="size-3.5 text-muted-foreground" />
          {score.meta?.comparable === false ? (
            <span className="basis-full text-xs text-muted-foreground">Not comparable with the previous period: the tested engines changed.</span>
          ) : (
            <DeltaPill delta={score.delta} unit="score" polarity="up_good" compareLabel={compareLabel} />
          )}
          <ProvenanceBadge
            provenance="estimated"
            className="ml-auto"
            details={[
              "Formula v1: 0.6 × mention rate + 0.4 × citation rate, on a 0–100 scale.",
              `Over ${score.meta?.engines.length ?? 0} engines and ${score.meta?.promptCount ?? 0} prompts. Scores are comparable only across the same engines and prompts.`,
            ]}
          />
        </p>
      )}
      <TileFooter
        series={mention}
        label="Mention rate"
        status={status}
        details={[`Engines: ${engines.map((e) => e.label).join("; ")}.`]}
      />
    </>
  );
}

function ReferredBody({ data, status, siteBase, filters, compareLabel }: BodyProps) {
  const sessions = data.path.ai_referral_sessions;
  const share = data.path.ai_referral_share;
  const conversions = data.path.ai_conversions;
  if (!sessions) {
    return (
      <Missing
        status={status}
        siteBase={siteBase}
        filters={filters}
        what="AI-referred visits"
        connectText="Connect Google Analytics 4 to see visits from ChatGPT, Claude, Perplexity and others, with history."
      />
    );
  }
  return (
    <>
      <Big value={formatCount(sessions.total.v)} caption="AI-referred visits" />
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <DeltaPill delta={sessions.delta} unit="count" polarity="up_good" compareLabel={compareLabel} />
        {share && <span className="text-muted-foreground">{formatPercent(share.total.v)} of all visits</span>}
      </p>
      {conversions && (
        <p className="text-sm text-ink-secondary">
          {formatCount(conversions.total.v)} key event{conversions.total.v === 1 ? "" : "s"}{" "}
          <DeltaPill delta={conversions.delta} unit="count" polarity="up_good" compareLabel={compareLabel} />
        </p>
      )}
      <TileFooter series={sessions} label="AI-referred visits" status={status} />
    </>
  );
}

function TileFooter({ series, label, status, details }: { series: Series; label: string; status?: SourceStatus; details?: string[] }) {
  return (
    <div className="mt-auto flex flex-col gap-1.5 pt-1">
      <UnsupportedNote dims={series.unsupportedFilters} />
      <div className="flex items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <ProvenanceBadge
            provenance={series.provenance}
            source={sourceName(series.source)}
            n={series.provenance === "sampled" ? series.total.n : undefined}
            qualifiers={series.qualifiers}
            dataThrough={series.provenance === "reported" ? status?.dataThrough : undefined}
            details={details}
          />
          {series.provenance === "reported" && status?.dataThrough && (
            <span className="text-xs text-muted-foreground">Data through {formatDate(status.dataThrough)}</span>
          )}
        </div>
        <Sparkline points={series.points} label={label} />
      </div>
    </div>
  );
}
