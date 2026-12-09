import type { Metadata } from "next";
import { EmptyState } from "@/components/empty-state";
import { RobotsPanel } from "@/components/crawlers/robots-panel";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { Section } from "@/components/overview/shared";
import { CheckNowButton } from "@/components/readiness/actions";
import { CheckList } from "@/components/readiness/check-list";
import { WatchedPages } from "@/components/readiness/pages";
import { RobotsAccessTable, RobotsVersions } from "@/components/readiness/robots";
import { CHECK_STATUS } from "@/components/readiness/status";
import { CantSee } from "@/components/section/cant-see";
import { DemoDataNote, SectionHeader } from "@/components/section-header";
import { isDemoSite } from "@/lib/data";
import { getReadiness } from "@/lib/data/readiness";
import type { CheckStatus } from "@/lib/data/types";
import { formatAgo, formatTime } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// AI Readiness (D21): whether the site's AI-facing configuration is right,
// checked daily by AllSight's own fetcher and from the logs. Every check is
// pass / warn / fail (info for choices and optional extras) with why it
// matters, how to fix it, its last 30 days, and "Log the fix as a decision".
// Then robots.txt per crawler with its versions, the files as last fetched,
// and the pages scored for structure. Read-only for a client's own users.

const FILES = { robots_txt: "robots.txt", llms_txt: "llms.txt", sitemap: "Sitemap" } as const;

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/readiness">): Promise<Metadata> {
  return { title: `Readiness · ${decodeURIComponent((await params).site)}` };
}

export default async function ReadinessPage({ params, searchParams }: PageProps<"/[org]/[site]/readiness">) {
  const p = await loadSitePage(params, searchParams);
  const report = await getReadiness(p.userId, { siteId: p.site.id });
  const busy = report.state === "queued" || report.state === "running";
  const judged: CheckStatus[] = ["fail", "warn", "pass"];

  return (
    <main className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader
        title="Readiness"
        purpose="Can AI crawlers read the site the way you intend? robots.txt, llms.txt, sitemaps and page controls as AllSight reads them each day, against what crawlers actually got."
        actions={report.canEdit ? <CheckNowButton siteRef={p.ref} busy={busy} /> : undefined}
      >
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" suppressHydrationWarning>
          {report.checkedAt ? (
            <>
              Checked {formatAgo(report.checkedAt)} ({formatTime(report.checkedAt, p.site.timezone)}) · daily
            </>
          ) : (
            "Not checked yet"
          )}
          {busy && <span>· {report.state === "running" ? "checking now…" : "a check is queued"}</span>}
          <ProvenanceBadge provenance="measured" source="AllSight's own fetch" details={[`It identifies itself as “${report.userAgent}”, and never as an AI crawler: what AI crawlers get is from your logs.`]} />
        </p>
      </SectionHeader>
      {isDemoSite(p.site.id) && <DemoDataNote host={p.site.primaryHost} />}

      {report.state === "failed" && (
        <p role="status" className="rounded-md border border-status-critical/40 bg-status-critical/5 px-3 py-2 text-sm">
          The last check didn&apos;t finish: {report.stateNote} AllSight tries again tomorrow{report.canEdit ? ", or check now" : ""}.
        </p>
      )}

      {!report.checks.length ? (
        <div className="rounded-lg border bg-card p-6">
          <EmptyState variant="awaiting" title={busy ? "Checking the site" : "Not checked yet"} actions={report.canEdit && !busy ? <CheckNowButton siteRef={p.ref} busy={false} /> : undefined}>
            {busy
              ? `AllSight is reading ${p.site.primaryHost}: robots.txt, llms.txt, sitemaps and the pages you score, a few seconds apart so the site isn't rushed. It takes a minute or two.`
              : `AllSight reads ${p.site.primaryHost}'s robots.txt, llms.txt and sitemaps once a day, then checks them against what AI crawlers got from your server. The first daily read is queued.`}
          </EmptyState>
        </div>
      ) : (
        <>
          <ul aria-label="Checks by status" className="flex flex-wrap gap-2 text-sm">
            {judged.map((s) => {
              const Icon = CHECK_STATUS[s].icon;
              return (
                <li key={s} className="inline-flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5">
                  <Icon aria-hidden className={`size-4 ${CHECK_STATUS[s].className}`} />
                  {CHECK_STATUS[s].label} <span className="font-medium tabular-nums">{report.counts[s]}</span>
                </li>
              );
            })}
            {report.counts.info > 0 && (
              <li className="inline-flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5 text-muted-foreground">
                Choices and optional extras <span className="font-medium tabular-nums">{report.counts.info}</span>
              </li>
            )}
            {report.counts.unknown > 0 && (
              <li className="inline-flex items-center gap-1.5 rounded-md border border-dashed px-3 py-1.5 text-muted-foreground">
                Not checked <span className="font-medium tabular-nums">{report.counts.unknown}</span>
              </li>
            )}
          </ul>
          <CheckList checks={report.checks} canEdit={report.canEdit} />
        </>
      )}

      <Section title="AI crawlers and your robots.txt" description="Each crawler's access to the site under the robots.txt in force, by platform and what it fetches for">
        {report.robots.policies.some((x) => x.access.state !== "unknown") ? (
          <RobotsAccessTable policies={report.robots.policies} />
        ) : (
          <EmptyState variant="awaiting" size="sm">
            robots.txt isn&apos;t read yet: each crawler&apos;s access shows here after the first check.
          </EmptyState>
        )}
      </Section>

      {report.robots.file && <RobotsPanel file={report.robots.file} />}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="robots.txt history" description="Each version AllSight read, with the lines that changed. A change is a detected change on the Decisions page.">
          <RobotsVersions versions={report.robots.versions} siteBase={p.siteBase} primaryHost={p.site.primaryHost} />
        </Section>
        <Section title="Files" description="The last answer to each file AllSight reads">
          {report.files.length ? (
            <ul className="flex flex-col divide-y text-sm">
              {report.files.map((f) => (
                <li key={f.url} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{FILES[f.kind]}</span>
                    <a href={f.url} target="_blank" rel="noreferrer" className="font-mono text-xs break-all text-muted-foreground hover:underline">
                      {f.url}
                    </a>
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums" suppressHydrationWarning>
                    {f.status ?? f.error ?? "no answer"}
                    {f.redirects > 0 && ` after ${f.redirects} redirect${f.redirects === 1 ? "" : "s"}`}
                    {f.bytes !== null && f.status === 200 && ` · ${f.bytes.toLocaleString("en")} bytes`} · {formatAgo(f.fetchedAt)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState variant="awaiting" size="sm">
              Nothing fetched yet.
            </EmptyState>
          )}
        </Section>
      </div>

      <WatchedPages report={report} siteBase={p.siteBase} siteRef={p.ref} host={p.site.primaryHost} />

      <CantSee
        items={[
          "What AI crawlers get from your server is from your logs, not from AllSight's fetch: AllSight's fetcher says who it is, so a host that treats bots differently can answer it differently.",
          "Whether AI providers read llms.txt: none of the major ones has confirmed it, so its checks are optional.",
          "Rules outside robots.txt: a firewall or the host's rate limit shows only as refusals in the logs, not as a rule.",
          "Cloudflare's settings themselves: only their effect on crawler requests, when Cloudflare is connected.",
          "How quotable a page is, or how clear its facts: judged checks come later, labelled AI-generated.",
        ]}
      />
    </main>
  );
}
