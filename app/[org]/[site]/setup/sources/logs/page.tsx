import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, CircleCheck, Hourglass, KeyRound, TriangleAlert } from "lucide-react";
import { Section } from "@/components/overview/shared";
import { SectionHeader } from "@/components/section-header";
import { ConnectionStatus } from "@/components/setup/connection-status";
import { LogArchive } from "@/components/setup/log-archive";
import { COLLECTORS, IngestKeys, VerifyInstallation } from "@/components/setup/log-collection";
import { getArchiveConnection } from "@/lib/data/archive";
import { getLogCollection } from "@/lib/data/setup";
import type { CollectorHealth } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// The site's server logs (D20, D23; 09 §3): is the collector sending, with
// which version, what happened to the last day's events; the keys it sends
// with (a new one shown once) and "Verify installation"; and the BD cPanel
// archive: connecting it (an FTP account restricted to logs/), its health,
// the last pull, which archive files were read, and what to do on an error.

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/setup/sources/logs">): Promise<Metadata> {
  return { title: `Server logs · ${decodeURIComponent((await params).site)}` };
}

const HEALTH: Record<CollectorHealth["state"], { icon: typeof CircleCheck; className: string }> = {
  receiving: { icon: CircleCheck, className: "text-status-good" },
  silent: { icon: TriangleAlert, className: "text-status-warning" },
  never_seen: { icon: Hourglass, className: "text-muted-foreground" },
  no_key: { icon: KeyRound, className: "text-muted-foreground" },
};

export default async function ServerLogsPage({ params }: PageProps<"/[org]/[site]/setup/sources/logs">) {
  const p = await loadSitePage(params);
  const [data, archive] = await Promise.all([getLogCollection(p.userId, p.site.id), getArchiveConnection(p.userId, p.site.id)]);
  const back = (
    <Link href={`${p.siteBase}/setup/sources`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="size-3.5" />
      All sources
    </Link>
  );
  if (!data) {
    return (
      <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
        {back}
        <SectionHeader title="Server logs" purpose="Demo sites don't collect server logs: their crawler numbers are fixtures." />
      </main>
    );
  }
  const c = data.collector;
  const health = HEALTH[c.state];
  const dropped = data.last24h.offSite + data.last24h.notAi + data.last24h.outOfRange;
  const live = data.keys.filter((k) => !k.revokedAt);

  return (
    <main className="flex max-w-4xl flex-col gap-4 px-4 py-5 md:px-6">
      {back}
      <SectionHeader
        title={`Server logs · ${p.site.primaryHost}`}
        purpose="AllSight's collector on the site (the BD widget or @allsight/next) sends every AI crawler and AI-referred request it sees: measured, with status codes, from the day it's installed."
        actions={
          <span className="inline-flex items-center gap-1.5 text-sm">
            <health.icon aria-hidden className={`size-4 ${health.className}`} />
            Collector: {c.label}
          </span>
        }
      />

      <Section title="Collector" description="Receiving means an event arrived in the last two hours. Crawlers come in bursts, so a quiet hour on a small site is normal.">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">Last event</dt>
            <dd suppressHydrationWarning>{c.lastEventAt ? formatAgo(c.lastEventAt) : "None yet"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Collector</dt>
            <dd>{c.collector ? `${COLLECTORS[c.collector.name] ?? c.collector.name}${c.collector.version ? ` ${c.collector.version}` : ""}` : "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Running on</dt>
            <dd>{c.collector?.platform ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Last test event</dt>
            <dd suppressHydrationWarning>{c.lastTestAt ? formatAgo(c.lastTestAt) : "—"}</dd>
          </div>
        </dl>
        <p className="text-sm text-ink-secondary">
          Last 24 hours: <span className="font-medium text-foreground">{formatCount(data.last24h.accepted)}</span> events kept
          {data.last24h.duplicates ? `, ${formatCount(data.last24h.duplicates)} repeats folded` : ""}
          {data.last24h.tests ? `, ${formatCount(data.last24h.tests)} test events (never counted)` : ""}
          {dropped ? `, ${formatCount(dropped)} dropped (not for this site, not from an AI crawler or assistant, or too old)` : ""}.
        </p>
      </Section>

      <Section title="Keys" description="The key and endpoint go into the collector's settings. A key can only send events for this site.">
        <IngestKeys siteRef={p.ref} keys={data.keys} endpoint={data.endpoint} canManage={data.canManage} />
        <p className="text-xs text-muted-foreground">
          Endpoint: <code className="font-mono">{data.endpoint}</code>
        </p>
      </Section>

      <Section title="Verify installation" description="For a BD site, AllSight calls the widget's status action on the site and asks it to send a test event. For a Next.js app, start it once with ALLSIGHT_VERIFY=1 and check here.">
        <VerifyInstallation siteRef={p.ref} collector={c.collector?.name ?? null} canVerify={data.canVerify} hasKey={live.length > 0} />
      </Section>

      <Section
        title="cPanel log archive"
        description="For Brilliant Directories and other cPanel hosting: the site's own access logs, pulled daily. The complete record for each day it covers, 403s, redirects and static files included, where the widget sees rendered pages only."
      >
        {data.archive && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <ConnectionStatus status={data.archive.status} />
            <span className="text-muted-foreground" suppressHydrationWarning>
              {data.archive.lastPullAt ? `Last pull ${formatAgo(data.archive.lastPullAt)}` : "Not pulled yet"}
              {archive?.checkedAt ? ` · signed in ${formatAgo(archive.checkedAt)}` : ""}
            </span>
          </div>
        )}
        {data.archive?.note && <p className="text-sm text-ink-secondary">{data.archive.note}</p>}
        <LogArchive siteRef={p.ref} host={p.site.primaryHost} connection={archive} canManage={data.canManage} />
        {data.archive && data.archive.files.length > 0 && (
          <div className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">Archives read</h3>
            <ul className="flex flex-col gap-1 text-xs">
              {data.archive.files.map((f) => (
                <li key={f.name} className="flex flex-wrap gap-x-2">
                  <code className="font-mono">{f.name}</code>
                  <span className={f.error ? "text-status-serious" : "text-muted-foreground"}>
                    {f.status === "done" ? "read" : f.status}
                    {f.coversTo ? ` · complete through ${formatDate(f.coversTo.slice(0, 10), { year: true })}` : ""}
                    {f.error ? ` · ${f.error}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>
    </main>
  );
}
