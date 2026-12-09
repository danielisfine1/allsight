import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, CircleCheck, EyeOff, Hourglass, Pause, Plug, TriangleAlert } from "lucide-react";
import { PageLink, Section } from "@/components/overview/shared";
import { SectionHeader } from "@/components/section-header";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { Sparkline } from "@/components/metrics/sparkline";
import { TagSnippet } from "@/components/tag/snippet";
import { CreateTag, TagSettings } from "@/components/tag/tag-controls";
import { TagVerify } from "@/components/tag/tag-verify";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getTagSetup } from "@/lib/data/tag";
import type { TagSetup, TagState } from "@/lib/data/types";
import { formatAgo, formatCount, formatDate, formatRange } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// The tracking tag (beta; D5, W5-H; 04 D3, 02 F6, 09 §3): what it is and what
// it can't see (crawlers don't run JavaScript), creating it with its mode
// (cookieless or wait for consent: the owner's legal call), the snippet per
// platform, "Verify" (a test hit from the site), health (last hit, 14 days of
// hits, what was dropped and why, other hostnames), and the AI-referred
// visits it has measured (rollups, measured). Traffic shows them next to the
// site's other sources.

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/setup/sources/tag">): Promise<Metadata> {
  return { title: `Tracking tag · ${decodeURIComponent((await params).site)}` };
}

const STATE: Record<TagState, { icon: typeof CircleCheck; className: string }> = {
  not_installed: { icon: Plug, className: "text-muted-foreground" },
  never_seen: { icon: Hourglass, className: "text-muted-foreground" },
  receiving: { icon: CircleCheck, className: "text-status-good" },
  silent: { icon: TriangleAlert, className: "text-status-warning" },
  disabled: { icon: Pause, className: "text-muted-foreground" },
};

const PURPOSE =
  "One script line on the site measures people arriving from AI assistants (ChatGPT, Perplexity, Claude, Gemini, Copilot…): where they land, the pages they open next and the key events you mark. Cookieless by default. It can't see AI crawlers: they don't run JavaScript, so server logs stay the crawler source.";

const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

function dropped(c: TagSetup["last24h"]): string {
  const parts = [
    c.bots && `${formatCount(c.bots)} from bots or automated browsers`,
    c.otherHost && `${formatCount(c.otherHost)} from other hostnames`,
    c.noConsent && `${formatCount(c.noConsent)} without consent or with Global Privacy Control`,
    c.late && `${formatCount(c.late)} too late`,
    c.limited && `${formatCount(c.limited)} over the per-visitor limit`,
  ].filter(Boolean);
  return parts.length ? ` Not counted: ${parts.join(", ")}.` : "";
}

export default async function TagPage({ params }: PageProps<"/[org]/[site]/setup/sources/tag">) {
  const p = await loadSitePage(params);
  const tag = await getTagSetup(p.userId, p.site.id);
  const back = (
    <Link href={`${p.siteBase}/setup/sources`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="size-3.5" />
      All sources
    </Link>
  );
  if (!tag) {
    return (
      <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
        {back}
        <SectionHeader title="Tracking tag" purpose="Demo sites don't have a tag: their numbers are fixtures." />
      </main>
    );
  }
  const state = STATE[tag.state];
  const c = tag.last24h;
  const m = tag.measured;

  return (
    <main className="flex max-w-4xl flex-col gap-4 px-4 py-5 md:px-6">
      {back}
      <SectionHeader
        title={`Tracking tag · ${p.site.primaryHost}`}
        purpose={PURPOSE}
        actions={
          <span className="inline-flex items-center gap-1.5 text-sm">
            <state.icon aria-hidden className={`size-4 ${state.className}`} />
            {tag.label}
            <span className="rounded border px-1.5 text-xs text-muted-foreground">Beta</span>
          </span>
        }
      />

      <p className="flex items-start gap-2 rounded-md border bg-muted/30 p-3 text-sm text-ink-secondary">
        <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>
          <span className="font-medium text-foreground">What it can&apos;t see:</span> AI crawlers (GPTBot, ClaudeBot, PerplexityBot… don&apos;t run JavaScript), visitors whose
          browser blocks analytics scripts or sends Global Privacy Control, and AI apps that pass on no referrer and no <code className="font-mono">utm_source</code>: those
          visits look like anyone else&apos;s.
        </span>
      </p>

      {!tag.install ? (
        <Section title="Create the tag" description="One tag per site. Its id is public by design: it only counts hits from this site's hostnames.">
          <CreateTag siteRef={p.ref} canManage={tag.canManage} />
        </Section>
      ) : (
        <>
          <Section
            title="The snippet"
            description={`Tag id ${tag.install.tagId} · counts hits from ${tag.hosts.join(", ")} only.`}
          >
            <TagSnippet tagId={tag.install.tagId} scriptUrl={tag.scriptUrl} mode={tag.install.mode} />
          </Section>

          <Section title="Verify" description="Opens the site with a one-time code; the tag sends one test hit, never counted.">
            <TagVerify siteRef={p.ref} host={p.site.primaryHost} />
          </Section>

          <Section title="Health" description="Every page view the tag saw in the last day, AI-referred or not. Only visits from AI assistants are kept; the rest are counts.">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">Last hit</dt>
                <dd suppressHydrationWarning>
                  {tag.lastHit ? `${formatAgo(tag.lastHit.at)}${tag.lastHit.path ? ` · ${tag.lastHit.path}` : ""}` : "None yet"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Last AI-referred visit</dt>
                <dd suppressHydrationWarning>{tag.lastAiAt ? formatAgo(tag.lastAiAt) : "None yet"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Mode</dt>
                <dd>{tag.install.mode === "consent" ? "Waits for consent" : "Cookieless"}{tag.install.enabled ? "" : " · switched off"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Tag version</dt>
                <dd>{tag.install.tagVersion ?? "—"}</dd>
              </div>
            </dl>
            <p className="text-sm text-ink-secondary">
              Last 24 hours: <span className="font-medium text-foreground">{formatCount(c.views)}</span> {c.views === 1 ? "page view" : "page views"}, {formatCount(c.landings)} from outside the site,{" "}
              {formatCount(c.aiEvents)} page views and key events in AI-referred visits{c.tests ? `, ${plural(c.tests, "test hit")}` : ""}.{dropped(c)}
            </p>
            {tag.daily.length > 0 && (
              <div className="flex flex-wrap items-center gap-3">
                <Sparkline points={tag.daily.map((d, i) => ({ t: d.day, v: d.views, partial: i === tag.daily.length - 1 }))} label="Page views the tag saw per day" width={160} height={32} />
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted-foreground">Last 14 days</summary>
                  <Table className="mt-2">
                    <TableHeader>
                      <TableRow>
                        <TableHead>Day</TableHead>
                        <TableHead className="text-right">Page views</TableHead>
                        <TableHead className="text-right">AI-referred visits</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {tag.daily.map((d) => (
                        <TableRow key={d.day}>
                          <TableCell>{formatDate(d.day)}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatCount(d.views)}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatCount(d.aiSessions)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </details>
              </div>
            )}
            {tag.rejectedHosts.length > 0 && (
              <div role="alert" className="flex flex-col gap-1.5 rounded-md border border-status-serious/40 bg-status-serious/5 p-3 text-sm">
                <p className="font-medium">Hits from hostnames that aren&apos;t this site&apos;s (not counted)</p>
                <ul className="flex flex-col gap-0.5 text-ink-secondary">
                  {tag.rejectedHosts.map((r) => (
                    <li key={r.host} suppressHydrationWarning>
                      <code className="font-mono">{r.host}</code> · {formatCount(r.count)} · last {formatAgo(r.lastSeenAt)}
                    </li>
                  ))}
                </ul>
                <p className="text-ink-secondary">
                  If one of them is this site too (a www twin, a second domain), add it in{" "}
                  <Link href={`${p.siteBase}/settings`} className="underline underline-offset-4">
                    Site settings
                  </Link>
                  . Otherwise the snippet was copied elsewhere, and nothing from there counts.
                </p>
              </div>
            )}
          </Section>

          <Section title="Mode" description="Cookieless or wait for the site's consent banner. The snippet above follows the saved mode.">
            <TagSettings siteRef={p.ref} mode={tag.install.mode} enabled={tag.install.enabled} canManage={tag.canManage} />
          </Section>
        </>
      )}

      <Section
        title="What it measured"
        description={`AI-referred visits, ${formatRange(m.from, m.to)}, by the day each visit started (today is still open).`}
        action={{ label: "Traffic", href: `${p.siteBase}/traffic` }}
      >
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <p className="text-2xl font-medium tabular-nums">{formatCount(m.sessions)}</p>
          <p className="text-sm text-ink-secondary">
            {m.sessions === 1 ? "visit" : "visits"} from AI assistants · {plural(m.pageviews, "page view")} · {plural(m.keyEvents, "key event")}
            {m.keyEvents ? ` in ${formatCount(m.convertedSessions)} of them` : ""}
          </p>
          <ProvenanceBadge
            provenance={m.provenance}
            source="AllSight's tracking tag"
            details={["From a public endpoint, so hits can be forged: AllSight drops other hostnames, bots and floods, and keeps only visits an AI assistant referred."]}
          />
        </div>
        {m.sessions === 0 ? (
          <p className="text-sm text-ink-secondary">
            {tag.install ? "No visit from an AI assistant yet. Every page view still arrives as a count above." : "Nothing yet: create the tag and add it to the site."}
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Assistant</TableHead>
                  <TableHead className="text-right">Visits</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {m.byPlatform.map((b) => (
                  <TableRow key={b.platform}>
                    <TableCell>{b.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(b.sessions)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Landing page</TableHead>
                  <TableHead className="text-right">Visits</TableHead>
                  <TableHead className="text-right">Key events</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {m.topPages.map((pg) => (
                  <TableRow key={pg.pageId}>
                    <TableCell className="max-w-56">
                      <PageLink path={pg.path} href={`${p.siteBase}/pages/${pg.pageId}`} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(pg.sessions)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(pg.keyEvents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {m.events.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Key event</TableHead>
                    <TableHead className="text-right">Times</TableHead>
                    <TableHead className="text-right">In visits</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {m.events.map((e) => (
                    <TableRow key={e.name}>
                      <TableCell className="font-mono text-xs">{e.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCount(e.events)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCount(e.sessions)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        )}
      </Section>

      <Section title="What it sends and keeps" description="For the site's privacy notice. AllSight processes it for the site owner, and never pools it across clients.">
        <ul className="list-disc pl-5 text-sm text-ink-secondary">
          <li>Sends: the page&apos;s path (never the query string), the referring site&apos;s address without its path, the landing page&apos;s utm_source, and the key events you mark.</li>
          <li>Stores nothing on the device and reads no cookie. Only an opt-out, when a visitor asks for one.</li>
          <li>The visitor&apos;s IP address and browser are used in memory to tell visits apart, with a key that changes every day, and are never stored.</li>
          <li>Keeps only visits an AI assistant referred; everyone else&apos;s page views are kept as hourly counts.</li>
        </ul>
      </Section>
    </main>
  );
}
