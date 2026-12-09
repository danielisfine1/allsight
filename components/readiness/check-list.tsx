import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import type { CheckStatus, ReadinessArea, ReadinessCheck } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LogFixButton } from "./actions";
import { CHECK_STATUS, CheckStatusBadge, HistoryStrip } from "./status";

// The checks, by area (D21's order), each a row that opens in place: what
// was found, why it matters, the evidence (lines, URLs, crawlers), how to
// fix it, the last 30 days, and "Log the fix as a decision" for a warning or
// a failure, so the before / after shows whether the fix moved anything.

export const AREAS: { id: ReadinessArea; title: string; description: string }[] = [
  { id: "robots", title: "robots.txt", description: "What your robots.txt tells each AI crawler, read the way crawlers read it (RFC 9309)." },
  { id: "llms_txt", title: "llms.txt", description: "Optional, and unconfirmed whether AI providers read it." },
  { id: "sitemaps", title: "Sitemaps", description: "Whether crawlers can find your pages without guessing." },
  { id: "page_controls", title: "Page-level controls", description: "noindex, nosnippet and X-Robots-Tag on the home page and the pages you score." },
  { id: "declared_vs_actual", title: "Declared vs actual", description: "What robots.txt allows, against what AI crawlers got from your server in the last 28 days." },
  { id: "cloudflare", title: "Cloudflare", description: "Edge rules that refuse crawlers robots.txt invites." },
];

const ORDER: CheckStatus[] = ["fail", "warn", "unknown", "pass", "info"];

function Evidence({ items }: { items: ReadinessCheck["evidence"] }) {
  if (!items.length) return null;
  return (
    <ul className="flex flex-col divide-y rounded-md border text-xs">
      {items.map((e, i) => (
        <li key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-1.5">
          {e.status && <CheckStatusBadge status={e.status} compact />}
          <span className={cn("font-medium", (e.line !== undefined || e.url) && "font-mono")}>{e.url ? <a href={e.url} target="_blank" rel="noreferrer" className="break-all hover:underline">{e.label}</a> : e.label}</span>
          {e.detail && <span className="min-w-0 break-words text-muted-foreground">{e.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

export function CheckItem({ check, canEdit }: { check: ReadinessCheck; canEdit: boolean }) {
  return (
    <Collapsible className="border-t first:border-t-0">
      <CollapsibleTrigger className="group flex w-full items-start gap-3 px-1 py-3 text-left">
        <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />
        <CheckStatusBadge status={check.status} compact className="mt-0.5" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
            {check.title}
            <span className={cn("text-xs font-normal", CHECK_STATUS[check.status].className)}>{CHECK_STATUS[check.status].label}</span>
            {check.optional && <span className="text-xs font-normal text-muted-foreground">optional</span>}
          </span>
          <span className="text-sm text-ink-secondary">{check.summary}</span>
        </span>
        <span className="hidden shrink-0 sm:block">
          <HistoryStrip days={check.history} label={check.title} />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-3 pb-4 pl-12 text-sm">
          <p className="text-ink-secondary">
            <span className="font-medium text-foreground">Why it matters. </span>
            {check.why}
          </p>
          <Evidence items={check.evidence} />
          {check.fix && (
            <p className="text-ink-secondary">
              <span className="font-medium text-foreground">{check.status === "info" ? "If you want to. " : "How to fix it. "}</span>
              {check.fix}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
            <ProvenanceBadge provenance={check.provenance} source={check.source} />
            {check.since && check.status !== "unknown" && <span>{CHECK_STATUS[check.status].label} since {formatDate(check.since, { year: true })}</span>}
            <span className="sm:hidden">
              <HistoryStrip days={check.history} label={check.title} />
            </span>
          </div>
          {canEdit && check.decision && (
            <div>
              <LogFixButton decision={check.decision} why={check.why} />
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function CheckList({ checks, canEdit }: { checks: ReadinessCheck[]; canEdit: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      {AREAS.map((area) => {
        const own = checks.filter((c) => c.area === area.id).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
        if (!own.length) return null;
        const worst = own[0]!.status;
        return (
          <section key={area.id} aria-labelledby={`area-${area.id}`} className="flex flex-col rounded-lg border bg-card px-4 pt-3 pb-1">
            <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 pb-1">
              <div className="flex flex-col gap-0.5">
                <h2 id={`area-${area.id}`} className="flex items-center gap-2 text-md font-medium">
                  <CheckStatusBadge status={worst} compact />
                  {area.title}
                </h2>
                <p className="text-xs text-muted-foreground">{area.description}</p>
              </div>
              <p className="text-xs text-muted-foreground">
                {(["fail", "warn", "pass"] as const)
                  .map((s) => [s, own.filter((c) => c.status === s).length] as const)
                  .filter(([, n]) => n)
                  .map(([s, n]) => `${n} ${CHECK_STATUS[s].label.toLowerCase()}`)
                  .join(" · ")}
              </p>
            </header>
            {own.map((check) => (
              <CheckItem key={check.id} check={check} canEdit={canEdit} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
