import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { EmptyState } from "@/components/empty-state";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { Section } from "@/components/overview/shared";
import type { PageScore, ReadinessReport } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AddWatchedPage, WatchButton } from "./actions";
import { CheckStatusBadge } from "./status";

// Page structure scores (D21): the pages a client picked, scored daily by a
// documented, versioned checklist (page_score@1), on the Readiness report
// and as a card on each Page profile. Measured from AllSight's own fetch;
// it describes how a page is built and never predicts citations.

type Ref = { org: string; host: string };

const scoreTone = (score: number) => (score >= 80 ? "text-status-good" : score >= 50 ? "text-status-warning" : "text-status-critical");

export function WatchedPages({ report, siteBase, siteRef, host }: { report: ReadinessReport; siteBase: string; siteRef: Ref; host: string }) {
  const { watched, limit, renderer, scoreVersion } = report.pages;
  return (
    <Section
      title="Page structure"
      description={
        <span className="inline-flex flex-wrap items-center gap-x-2">
          The pages you picked, scored daily ({scoreVersion}){renderer ? ", read as crawlers get them and as a browser renders them" : ", read as crawlers get them"}
          <ProvenanceBadge provenance="measured" source="Site fetch" details={["A documented checklist of how the page is built: it doesn't predict citations."]} />
        </span>
      }
    >
      {watched.length ? (
        <table className="w-full text-sm">
          <caption className="sr-only">Scored pages</caption>
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">
                Page
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Score
              </th>
              <th scope="col" className="hidden py-2 pr-3 font-medium md:table-cell">
                Fails
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Checked
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {watched.map((w) => (
              <tr key={w.pageId}>
                <th scope="row" className="py-2 pr-3 text-left font-normal">
                  <Link href={`${siteBase}/pages/${w.pageId}#structure`} className="font-mono text-xs break-all hover:underline hover:underline-offset-4">
                    {w.path}
                  </Link>
                </th>
                <td className="py-2 pr-3 text-right tabular-nums">
                  {w.score === null ? (
                    <span className="text-xs text-muted-foreground">{w.error ?? (w.checkedAt ? "—" : "Scoring…")}</span>
                  ) : (
                    <span className="inline-flex items-baseline gap-1.5">
                      <span className={cn("text-md font-semibold", scoreTone(w.score))}>{w.score}</span>
                      {w.delta !== null && w.delta !== 0 && (
                        <span className="text-xs text-muted-foreground">
                          {w.delta > 0 ? "+" : "−"}
                          {Math.abs(w.delta)}
                        </span>
                      )}
                    </span>
                  )}
                </td>
                <td className="hidden py-2 pr-3 text-xs text-muted-foreground md:table-cell">{w.failing.join(", ") || "—"}</td>
                <td className="py-2 text-right text-xs text-muted-foreground">{w.checkedAt ? formatDate(w.checkedAt) : "queued"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <EmptyState variant="blank" size="sm">
          No page is scored yet. Add the pages that matter most (the home page, a service or product page, a post): each is checked daily for what AI crawlers read.
        </EmptyState>
      )}
      {report.canEdit && <AddWatchedPage siteRef={siteRef} host={host} full={watched.length >= limit} />}
      <p className="text-xs text-muted-foreground">
        Up to {limit} pages a site. {renderer ? "" : "No headless browser is configured on this server, so “readable without JavaScript” is judged from the HTML alone."}
      </p>
    </Section>
  );
}

export function ScoreCard({ score, siteRef }: { score: PageScore; siteRef: Ref }) {
  const watchAction = score.canEdit ? <WatchButton siteRef={siteRef} pageId={score.pageId} watched={score.watched} disabled={score.limitReached} /> : null;
  return (
    <section id="structure" aria-labelledby="structure-title" className="flex scroll-mt-16 flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex flex-col gap-0.5">
          <h2 id="structure-title" className="text-md font-medium">
            Page structure
          </h2>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            How the page is built for readers that don&apos;t run JavaScript ({score.version})
            {score.score !== null && <ProvenanceBadge provenance="measured" source="Site fetch" details={[score.formula, "It describes the page; it doesn't predict citations."]} />}
          </p>
        </div>
        {watchAction}
      </header>
      {score.score === null ? (
        <EmptyState variant={score.watched ? "awaiting" : "blank"} size="sm">
          {score.error
            ? `No score: ${score.error}`
            : score.watched
              ? "Scoring: the first check runs within a few minutes, then daily."
              : score.limitReached
                ? `This site already scores ${score.limit} pages: stop scoring one on the Readiness report to add this one.`
                : "Not scored. Score it daily to see whether AI crawlers can read it: text without JavaScript, structured data, headings, title and description, canonical, date, brand and contacts."}
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={cn("text-3xl font-semibold tabular-nums", scoreTone(score.score))}>{score.score}</span>
            <span className="text-sm text-muted-foreground">of 100</span>
            <span className="text-xs text-muted-foreground">
              {score.pageType && `${score.pageType} · `}
              {score.checkedAt && `checked ${formatDate(score.checkedAt, { year: true })}`}
              {score.method === "raw_html_heuristic" && " · JavaScript judged from the HTML alone"}
              {score.checking && " · a new check is running"}
            </span>
          </p>
          <ul className="flex flex-col">
            {score.checks.map((c) => (
              <li key={c.id} className="border-t first:border-t-0">
                <Collapsible>
                  <CollapsibleTrigger className="group flex w-full items-start gap-3 py-2 text-left">
                    <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
                    <CheckStatusBadge status={c.status} compact className="mt-0.5" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-sm font-medium">{c.title}</span>
                      <span className="text-xs text-ink-secondary">{c.summary}</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{c.status === "info" ? "not scored" : `${c.earned % 1 ? c.earned.toFixed(1) : c.earned} / ${c.weight}`}</span>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="flex flex-col gap-2 pb-3 pl-12 text-sm text-ink-secondary">
                      <p>
                        <span className="font-medium text-foreground">Why it matters. </span>
                        {c.why}
                      </p>
                      {c.evidence.length > 0 && (
                        <ul className="flex flex-col divide-y rounded-md border text-xs">
                          {c.evidence.map((e, i) => (
                            <li key={i} className="flex flex-wrap gap-x-3 px-3 py-1.5">
                              {e.status && <CheckStatusBadge status={e.status} compact />}
                              <span className="font-medium text-foreground">{e.label}</span>
                              {e.detail && <span className="min-w-0 break-words">{e.detail}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {c.fix && (
                        <p>
                          <span className="font-medium text-foreground">How to fix it. </span>
                          {c.fix}
                        </p>
                      )}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </li>
            ))}
          </ul>
          {score.history.length > 1 && (
            <p className="text-xs text-muted-foreground">
              Last {score.history.length} days:{" "}
              {score.history
                .filter((h) => h.score !== null)
                .map((h) => h.score)
                .join(" → ")
                .replace(/(\b\d+\b)( → \1\b)+/g, "$1")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{score.formula}</p>
        </div>
      )}
    </section>
  );
}
