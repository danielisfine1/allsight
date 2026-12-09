import Link from "next/link";
import { ArrowRight, ExternalLink } from "lucide-react";
import { DeltaPill } from "@/components/metrics/delta-pill";
import { PlatformBadge } from "@/components/metrics/platform-badge";
import { Sparkline } from "@/components/metrics/sparkline";
import { AccessCell } from "@/components/actions/access-cell";
import { CRAWLER_PURPOSES, METRICS } from "@/lib/data/catalog";
import type { CrawlerRow, SiteEdge } from "@/lib/data/types";
import { formatCount, formatPercent } from "@/lib/format";
import { AccessBadge } from "./access-badge";
import { formatSeen } from "./seen";
import { StatusBar, successShare } from "./status-bar";

// One row per crawler (04 C2): who it is, what it's for, whether its requests
// verify, how much it fetched and with what result, and whether it may get
// in: robots.txt, and Cloudflare's rules with the allow / block action when
// the site is connected (W5-G). Each row drills to the pages it fetched.

const METHOD: Record<CrawlerRow["crawler"]["verificationMethod"], string> = {
  ip_ranges: "Published IP ranges",
  reverse_dns: "Reverse DNS",
  none: "Can't be verified",
};

type Acting = { edge: SiteEdge | null; siteRef: { org: string; host: string }; siteBase: string };

export function CrawlerTable({ rows, pagesHref, acting }: { rows: CrawlerRow[]; pagesHref: (crawlerId: string) => string; acting?: Acting }) {
  const info = METRICS.crawler_requests;
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full min-w-[960px] text-sm">
        <caption className="sr-only">AI crawlers: purpose, verification, requests, pages fetched, status codes, last seen and access (robots.txt, and Cloudflare when connected)</caption>
        <thead className="border-b text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-medium">Crawler</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Purpose</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Verification</th>
            <th scope="col" className="px-3 py-2.5 text-right font-medium">Requests</th>
            <th scope="col" className="px-3 py-2.5 text-right font-medium">Pages</th>
            <th scope="col" className="w-40 px-3 py-2.5 font-medium">Status codes</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Last seen</th>
            <th scope="col" className="px-3 py-2.5 font-medium">{acting?.edge && acting.edge.status !== "not_connected" ? "Access" : "robots.txt"}</th>
            <th scope="col" className="px-4 py-2.5">
              <span className="sr-only">Pages it fetched</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row) => {
            const c = row.crawler;
            const total = row.requests.total;
            const ok = successShare(row.status);
            // Shares of every request that claimed to be this crawler, impostors (failed) included.
            const claimed = row.verification.verified + row.verification.unverified + row.verification.failed;
            const verified = claimed ? row.verification.verified / claimed : 0;
            const failed = claimed ? row.verification.failed / claimed : 0;
            return (
              <tr key={c.id} className="align-middle hover:bg-muted/40">
                <th scope="row" className="px-4 py-2.5 text-left font-normal">
                  <div className="flex flex-col gap-0.5">
                    <span className="flex items-center gap-1.5 font-medium">
                      {c.token}
                      {c.docUrl && (
                        <a href={c.docUrl} target="_blank" rel="noreferrer" aria-label={`${c.token}: operator documentation (opens in a new tab)`} className="text-muted-foreground hover:text-foreground">
                          <ExternalLink className="size-3" />
                        </a>
                      )}
                    </span>
                    <PlatformBadge platform={c.platform} className="text-xs text-muted-foreground" />
                  </div>
                </th>
                <td className="px-3 py-2.5" title={CRAWLER_PURPOSES[c.purpose].explanation}>
                  {CRAWLER_PURPOSES[c.purpose].label}
                </td>
                <td className="px-3 py-2.5">
                  <div className="flex flex-col gap-0.5 text-xs">
                    <span>{METHOD[c.verificationMethod]}</span>
                    {claimed > 0 && c.verificationMethod !== "none" && (
                      <span className="text-muted-foreground tabular-nums">
                        {formatPercent(verified)} verified{failed > 0 && ` · ${formatPercent(failed)} failed`}
                      </span>
                    )}
                    {total > 0 && c.verificationMethod === "none" && <span className="text-muted-foreground">counted as unverified</span>}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right">
                  {c.tokenOnly ? (
                    <span className="text-xs text-muted-foreground">robots.txt token only</span>
                  ) : (
                    <div className="flex items-center justify-end gap-2">
                      {row.requests.points.length > 1 && total > 0 && <Sparkline points={row.requests.points} label={`${c.token} requests`} width={56} height={18} />}
                      <div className="flex flex-col items-end">
                        <span className="font-medium tabular-nums">{formatCount(total)}</span>
                        <DeltaPill delta={row.requests.delta} unit={info.unit} polarity={info.polarity} />
                      </div>
                    </div>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{c.tokenOnly ? "" : formatCount(row.pages)}</td>
                <td className="px-3 py-2.5">
                  {total > 0 ? (
                    <div className="flex flex-col gap-1">
                      <StatusBar status={row.status} />
                      <span className="text-xs text-muted-foreground tabular-nums">{ok !== null ? `${formatPercent(ok)} OK` : ""}</span>
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-xs whitespace-nowrap text-muted-foreground" suppressHydrationWarning>
                  {row.lastSeenAt ? formatSeen(row.lastSeenAt) : c.tokenOnly ? "never (no user agent)" : "not seen"}
                </td>
                <td className="px-3 py-2.5">
                  {acting?.edge && acting.edge.status !== "not_connected" ? (
                    <AccessCell robots={row.access} crawler={c} edge={acting.edge} siteRef={acting.siteRef} siteBase={acting.siteBase} />
                  ) : (
                    <AccessBadge access={row.access} crawler={c} />
                  )}
                </td>
                <td className="px-4 py-2.5 text-right">
                  {total > 0 && (
                    <Link href={pagesHref(c.id)} className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground" aria-label={`Pages ${c.token} fetched`}>
                      Pages
                      <ArrowRight aria-hidden className="size-3" />
                    </Link>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
