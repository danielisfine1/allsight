import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { ConnectionStatus } from "@/components/setup/connection-status";
import { ImportProgress } from "@/components/setup/import-progress";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { isDemoSite } from "@/lib/data";
import { getConnections } from "@/lib/data/setup";
import { formatAgo, formatDate } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// Sources and connections (W9, 04 D2): each source's health (connected,
// importing, an error with its fix, not connected with what it would add),
// last sync, data through, history, and the access it was given. Server
// logs come first: the primary crawler source (D20).

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/setup/sources">): Promise<Metadata> {
  return { title: `Sources · ${decodeURIComponent((await params).site)}` };
}

export default async function SourcesPage({ params }: PageProps<"/[org]/[site]/setup/sources">) {
  const p = await loadSitePage(params);
  const connections = await getConnections(p.userId, { siteId: p.site.id, base: p.siteBase });

  return (
    <main className="flex max-w-5xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader title="Sources" purpose="Where AllSight's numbers come from, whether each source is healthy, and how far its data reaches." />
      {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}
      <ul className="flex flex-col gap-3">
        {connections.map((c) => {
          // A token checked but given no zone isn't a connection yet.
          const connected = c.status !== "not_connected" && c.status !== "connecting";
          const detail = c.provider === "cloudflare" || c.provider === "logs" || c.provider === "ga4" || c.provider === "tag" ? `${p.siteBase}/setup/sources/${c.provider}` : null;
          return (
            <li key={c.provider} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <h2 className="flex flex-wrap items-center gap-2 text-md font-medium">
                    {c.label}
                    {c.beta && <span className="rounded border px-1.5 text-xs font-normal text-muted-foreground">Beta</span>}
                  </h2>
                  {c.externalProperty && <p className="text-xs text-muted-foreground">{c.externalProperty}</p>}
                </div>
                <div className="flex items-center gap-3">
                  <ConnectionStatus status={c.status} />
                  {detail && (
                    <Link href={detail} className={buttonVariants({ variant: connected ? "outline" : "default", size: "sm" })}>
                      {connected ? "Details" : c.provider === "logs" || c.provider === "tag" ? "Set up" : "Connect"}
                      <ArrowRight />
                    </Link>
                  )}
                </div>
              </div>

              {c.backfill && (c.provider === "ga4" ? <ImportProgress {...c.backfill} source="Google Analytics 4" unit="months" /> : <ImportProgress {...c.backfill} />)}

              {connected ? (
                <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                  <div>
                    <dt className="text-xs text-muted-foreground">Last sync</dt>
                    <dd suppressHydrationWarning>{c.lastSyncAt ? formatAgo(c.lastSyncAt) : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Data through</dt>
                    <dd>{c.dataThrough ? formatDate(c.dataThrough, { year: true }) : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">History from</dt>
                    <dd>{c.historyFrom ? formatDate(c.historyFrom, { year: true }) : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Access</dt>
                    <dd>
                      {c.credentials
                        ? `Read · token ••••${c.credentials.last4}`
                        : c.provider === "logs" || c.provider === "tag"
                          ? "Sent by the site"
                          : c.provider === "site_fetch"
                            ? "Public file"
                            : c.provider === "ga4"
                              ? "Read · Google account"
                              : "Read"}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-sm text-ink-secondary">
                  <span className="text-muted-foreground">Would add: </span>
                  {c.adds}
                </p>
              )}

              {c.problem && (
                <div role="alert" className="flex flex-col gap-1.5 rounded-md border border-status-serious/40 bg-status-serious/5 p-3 text-sm">
                  <p className="font-medium">{c.problem.title}</p>
                  <p className="text-ink-secondary">{c.problem.fix}</p>
                  {c.problem.action && (
                    <Link href={c.problem.action.href} className={buttonVariants({ variant: "outline", size: "sm", className: "self-start" })}>
                      {c.problem.action.label}
                    </Link>
                  )}
                </div>
              )}
              {c.note && <p className="text-xs text-muted-foreground">{c.note}</p>}
            </li>
          );
        })}
      </ul>
    </main>
  );
}
