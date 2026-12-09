"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { PlatformBar } from "@/components/pages/platform-bar";
import type { LandingPageRow } from "@/lib/data/types";
import { formatCount, formatPercent } from "@/lib/format";

// Where AI-referred visitors land (05 §4.3): the primary source's landing
// pages, most visits first, each a link to its Page profile; ten first, then
// all of them (up to 50). GA4 adds engaged sessions and key events per page,
// the tag key events.

export function LandingPages({ rows, total, unit, siteBase, carried }: { rows: LandingPageRow[]; total: number; unit: string; siteBase: string; carried: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 10);
  const max = Math.max(1, ...rows.map((r) => r.visits));
  // GA4 has engaged sessions and key events per page; the tag key events; the logs neither.
  const engaged = rows.some((r) => r.engaged !== null);
  const keyEvents = rows.some((r) => r.keyEvents !== null);
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Landing page</TableHead>
              <TableHead className="text-right">{unit.charAt(0).toUpperCase() + unit.slice(1)}</TableHead>
              <TableHead>By platform</TableHead>
              {engaged && <TableHead className="text-right">Engaged</TableHead>}
              {keyEvents && <TableHead className="text-right">Key events</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => (
              <TableRow key={r.pageId ?? r.path}>
                <TableCell className="max-w-80">
                  <div className="flex flex-col gap-1">
                    {r.pageId ? (
                      <Link href={`${siteBase}/pages/${r.pageId}${carried}`} title={r.path} className="truncate font-medium hover:underline hover:underline-offset-4">
                        {r.path}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground" title="GA4 didn't record the landing page for these sessions">
                        {r.path}
                      </span>
                    )}
                    <span aria-hidden className="h-1 rounded-full bg-accent-brand/40" style={{ width: `${Math.max(2, (r.visits / max) * 100)}%` }} />
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <div className="flex flex-col items-end gap-0.5">
                    {formatCount(r.visits)}
                    <DeltaPill delta={r.delta} unit="count" polarity="up_good" />
                  </div>
                </TableCell>
                <TableCell>
                  <PlatformBar byPlatform={r.byPlatform} />
                </TableCell>
                {engaged && <TableCell className="text-right tabular-nums">{r.engaged === null || !r.visits ? "—" : formatPercent(r.engaged / r.visits)}</TableCell>}
                {keyEvents && <TableCell className="text-right tabular-nums">{r.keyEvents === null ? "—" : formatCount(r.keyEvents)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {rows.length > 10 && (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show the top 10" : `See all ${formatCount(rows.length)}`}
        </Button>
      )}
      {total > rows.length && <p className="text-xs text-muted-foreground">{formatCount(total)} landing pages in the range; the {rows.length} with the most visits are listed.</p>}
    </div>
  );
}
