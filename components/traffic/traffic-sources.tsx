"use client";

import { useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { ConnectionStatus } from "@/components/setup/connection-status";
import { chooseTrafficSource } from "@/app/actions/traffic";
import type { TrafficSourceSummary } from "@/lib/data/types";
import { formatCount, formatDate, formatPercent } from "@/lib/format";

// Where Traffic's numbers come from (contract C5): every source side by side,
// each in its own unit and provenance, never added up, and which one the
// chart, the landing pages and the Overview use. Owners, admins and
// specialists make another one primary, or go back to the default (the
// measured source with data first).

type Ref = { org: string; host: string };

const SETUP: Record<TrafficSourceSummary["source"], string> = { logs: "setup/sources/logs", ga4: "setup/sources/ga4", tag: "setup/sources/tag" };

export function TrafficSources({
  sources,
  chosen,
  canChoose,
  siteRef,
  siteBase,
}: {
  sources: TrafficSourceSummary[];
  chosen: boolean;
  canChoose: boolean;
  siteRef: Ref;
  siteBase: string;
}) {
  const [pending, startTransition] = useTransition();

  function choose(source: TrafficSourceSummary["source"] | null) {
    startTransition(async () => {
      const result = await chooseTrafficSource(siteRef, source);
      if (!result.ok) return void toast.error(result.error);
      toast.success(source ? "Traffic, the Overview and the portfolio now count this source's visits." : "Back to the default: the measured source with data first.");
    });
  }

  return (
    <section aria-labelledby="traffic-sources-title" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-col gap-0.5">
          <h2 id="traffic-sources-title" className="text-md font-medium">
            Each source&apos;s own count
          </h2>
          <p className="text-xs text-muted-foreground">
            Sources measure different things and are never added up. The primary one draws the chart and the landing pages, and is what the Overview and the portfolio show
            {chosen ? " (picked by your team)" : " (by default, the measured source with data)"}.
          </p>
        </div>
        {chosen && canChoose && (
          <Button size="sm" variant="ghost" onClick={() => choose(null)} disabled={pending}>
            Back to the default
          </Button>
        )}
      </header>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Source</TableHead>
              <TableHead className="text-right">AI-referred</TableHead>
              <TableHead className="text-right">Share of all visits</TableHead>
              <TableHead className="text-right">Key events</TableHead>
              <TableHead>Data</TableHead>
              <TableHead>
                <span className="sr-only">Primary</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sources.map((s) => (
              <TableRow key={s.source}>
                <TableCell className="align-top">
                  <div className="flex flex-col gap-1">
                    <span className="font-medium">{s.label}</span>
                    <ProvenanceBadge provenance={s.provenance} source={s.source === "ga4" ? "GA4" : s.label} qualifiers={s.qualifiers} dataThrough={s.status.dataThrough} details={[s.method]} />
                    {s.methods && s.visits && s.visits.v > 0 && (
                      <span className="text-xs text-muted-foreground">
                        {formatCount(s.methods.aiChannel)} by GA4&apos;s AI Assistant channel, {formatCount(s.methods.referrer)} by AllSight&apos;s referrer list
                      </span>
                    )}
                  </div>
                </TableCell>
                <TableCell className="text-right align-top tabular-nums">
                  {s.visits ? (
                    <div className="flex flex-col items-end gap-0.5">
                      <span>
                        {formatCount(s.visits.v)} <span className="text-xs text-muted-foreground">{s.visits.v === 1 ? s.unit.one : s.unit.many}</span>
                      </span>
                      <DeltaPill delta={s.visits.delta} unit="count" polarity="up_good" />
                    </div>
                  ) : (
                    <span className="text-muted-foreground" title="Unknown, not zero">
                      —
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right align-top tabular-nums">
                  {s.share ? formatPercent(s.share.v) : <span className="text-muted-foreground" title={s.source === "logs" ? "Server logs keep no human visits, so no share" : "Unknown, not zero"}>—</span>}
                </TableCell>
                <TableCell className="text-right align-top tabular-nums">
                  {s.keyEvents ? formatCount(s.keyEvents.v) : <span className="text-muted-foreground" title={s.source === "logs" ? "Server logs see no key events" : "Unknown, not zero"}>—</span>}
                </TableCell>
                <TableCell className="align-top">
                  <div className="flex flex-col gap-0.5 text-xs">
                    <ConnectionStatus status={s.status.status} />
                    {s.status.historyFrom && <span className="text-muted-foreground">from {formatDate(s.status.historyFrom, { year: true })}</span>}
                  </div>
                </TableCell>
                <TableCell className="text-right align-top">
                  {s.primary ? (
                    <span className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground">Primary</span>
                  ) : s.selectable && canChoose ? (
                    <Button size="sm" variant="outline" onClick={() => choose(s.source)} disabled={pending}>
                      Make primary
                    </Button>
                  ) : s.status.status === "not_connected" && !s.selectable ? (
                    <Link href={`${siteBase}/${SETUP[s.source]}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Connect
                    </Link>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
