import Link from "next/link";
import { AccessBadge } from "@/components/crawlers/access-badge";
import { PlatformBadge } from "@/components/metrics/platform-badge";
import { CRAWLER_PURPOSES } from "@/lib/data/catalog";
import type { CrawlerPolicy, PlatformId, RobotsVersion } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

// robots.txt per crawler and purpose (D21: "blocks GPTBot but allows
// OAI-SearchBot"), and the file's versions with the lines each change
// touched (the detected change links to its review on the Decisions page).

export function RobotsAccessTable({ policies }: { policies: CrawlerPolicy[] }) {
  const platforms = [...new Set(policies.map((p) => p.crawler.platform))] as PlatformId[];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Each AI crawler&apos;s access under the robots.txt in force</caption>
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th scope="col" className="py-2 pr-3 font-medium">
              Platform
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              Crawler
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              Fetches for
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              robots.txt
            </th>
            <th scope="col" className="hidden py-2 font-medium lg:table-cell">
              Rule it reads
            </th>
          </tr>
        </thead>
        <tbody>
          {platforms.map((platform) =>
            policies
              .filter((p) => p.crawler.platform === platform)
              .map((p, i, own) => (
                <tr key={p.crawler.id} className={cn(i === own.length - 1 && "border-b")}>
                  {i === 0 && (
                    <th scope="rowgroup" rowSpan={own.length} className="py-1.5 pr-3 text-left align-top font-normal">
                      <PlatformBadge platform={platform} />
                    </th>
                  )}
                  <td className="py-1.5 pr-3 font-medium">{p.crawler.token}</td>
                  <td className="py-1.5 pr-3 text-muted-foreground">{CRAWLER_PURPOSES[p.crawler.purpose].label}</td>
                  <td className="py-1.5 pr-3">
                    <AccessBadge access={p.access} crawler={p.crawler} />
                  </td>
                  <td className="hidden py-1.5 text-xs text-muted-foreground lg:table-cell">{p.group}</td>
                </tr>
              )),
          )}
        </tbody>
      </table>
    </div>
  );
}

export function RobotsVersions({ versions, siteBase, primaryHost }: { versions: RobotsVersion[]; siteBase: string; primaryHost: string }) {
  if (!versions.length) return <p className="text-sm text-muted-foreground">No version read yet.</p>;
  return (
    <ol className="flex flex-col gap-3">
      {versions.map((v) => (
        <li key={`${v.host}-${v.id}`} className="flex flex-col gap-1.5">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="font-medium">
              {formatDate(v.from.slice(0, 10), { year: true })}
              {v.until ? ` – ${formatDate(v.until.slice(0, 10), { year: true })}` : " – now"}
            </span>
            <span className="text-xs text-muted-foreground">
              {v.host !== primaryHost && `${v.host} · `}
              {v.state === "none" ? "no robots.txt (404): everything allowed" : `${v.lines} lines`}
              {!v.changeId && " · the first version AllSight read"}
            </span>
            {v.changeId && (
              <Link href={`${siteBase}/decisions/${v.changeId}`} className="text-xs underline underline-offset-4">
                Detected change
              </Link>
            )}
          </p>
          {v.diff.length > 0 && (
            <pre className="overflow-x-auto rounded-md border bg-muted/40 py-2 font-mono text-xs leading-5">
              {v.diff.map((line, i) => (
                <div key={i} className={cn("flex gap-3 px-3", line.op === "+" ? "bg-status-good/10" : "bg-status-critical/10")}>
                  <span aria-hidden className="w-4 text-muted-foreground">
                    {line.op}
                  </span>
                  <span className="w-6 text-right text-muted-foreground">{line.line}</span>
                  <span>
                    <span className="sr-only">{line.op === "+" ? "Added" : "Removed"} line {line.line}: </span>
                    {line.text || " "}
                  </span>
                </div>
              ))}
            </pre>
          )}
        </li>
      ))}
    </ol>
  );
}
