import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { EdgePanel } from "@/components/actions/edge-panel";
import { CloudflareConnect } from "@/components/setup/cloudflare-connect";
import { ConnectionStatus } from "@/components/setup/connection-status";
import { ImportProgress } from "@/components/setup/import-progress";
import { Section } from "@/components/overview/shared";
import { SectionHeader } from "@/components/section-header";
import { isDemoSite } from "@/lib/data";
import { getEdgeActions, getSiteEdge } from "@/lib/data/actions";
import { getConnections } from "@/lib/data/setup";
import { formatAgo, formatDate } from "@/lib/format";
import { loadSitePage } from "@/lib/site-page";

// The Cloudflare connection (04 D2 connection detail, 02 F4–F5): connect it
// with a pasted API token, or see its health and credentials and replace the
// token; and allow / block AI crawlers (W5-G, D15): the opt-in, the write
// permission, requests and the changes made.

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/setup/sources/cloudflare">): Promise<Metadata> {
  return { title: `Cloudflare · ${decodeURIComponent((await params).site)}` };
}

export default async function CloudflarePage({ params }: PageProps<"/[org]/[site]/setup/sources/cloudflare">) {
  const p = await loadSitePage(params);
  const connection = (await getConnections(p.userId, { siteId: p.site.id, base: p.siteBase })).find((c) => c.provider === "cloudflare")!;
  // A token checked but given no zone isn't a connection yet: connect again.
  const connected = connection.status !== "not_connected" && connection.status !== "connecting";
  const [edge, actions] = connected ? await Promise.all([getSiteEdge(p.userId, { siteId: p.site.id }), getEdgeActions(p.userId, { siteId: p.site.id })]) : [null, null];

  return (
    <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
      <Link href={`${p.siteBase}/setup/sources`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />
        All sources
      </Link>
      <SectionHeader
        title={connected ? `Cloudflare · ${connection.externalProperty ?? p.site.primaryHost}` : `Connect Cloudflare to ${p.site.primaryHost}`}
        purpose={connection.adds}
        actions={<ConnectionStatus status={connection.status} />}
      />
      {!connected ? (
        <Section title="Paste a read-only API token" description="About two minutes in Cloudflare's dashboard. No install on the site.">
          <CloudflareConnect siteRef={p.ref} host={p.site.primaryHost} demo={isDemoSite(p.site.id)} />
        </Section>
      ) : (
        <>
          <Section title="Health" description={connection.note}>
            {connection.backfill && <ImportProgress {...connection.backfill} />}
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-muted-foreground">Last batch</dt>
                <dd suppressHydrationWarning>{connection.lastSyncAt ? formatAgo(connection.lastSyncAt) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Data through</dt>
                <dd>{connection.dataThrough ? formatDate(connection.dataThrough, { year: true }) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">History from</dt>
                <dd>{connection.historyFrom ? formatDate(connection.historyFrom, { year: true }) : "—"}</dd>
              </div>
            </dl>
            {connection.problem && (
              <div role="alert" className="flex flex-col gap-1 rounded-md border border-status-serious/40 bg-status-serious/5 p-3 text-sm">
                <p className="font-medium">{connection.problem.title}</p>
                <p className="text-ink-secondary">{connection.problem.fix}</p>
              </div>
            )}
          </Section>
          {connection.credentials && (
            <Section title="Credentials" description="Secrets are never shown again after they're entered, not even to owners.">
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">Token</dt>
                  <dd className="font-mono">
                    {connection.credentials.kind} ••••{connection.credentials.last4}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Added</dt>
                  <dd>
                    {formatDate(connection.credentials.addedAt.slice(0, 10), { year: true })} by {connection.credentials.addedBy}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted-foreground">Permissions</dt>
                  <dd className="flex flex-wrap gap-1.5 pt-0.5">
                    {connection.credentials.scopes.map((s) => (
                      <code key={s} className="rounded border bg-muted/50 px-1.5 py-0.5 font-mono text-xs">
                        {s}
                      </code>
                    ))}
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-muted-foreground">Write access for allowing or blocking AI crawlers is a separate, opt-in grant: see Allow / block below.</p>
            </Section>
          )}
          {edge && actions && edge.status !== "not_connected" && (
            <Section title="Allow / block AI crawlers" description="Change Cloudflare's WAF rules from AllSight: previewed, recorded as a decision, verified and reversible. Owners and admins only.">
              <EdgePanel edge={edge} list={actions} siteRef={p.ref} siteBase={p.siteBase} />
            </Section>
          )}
          <Section title="Replace the token" description="Rolled the token in Cloudflare, or it stopped working? Paste the new one: it's checked before it replaces the old, and the history stays.">
            <CloudflareConnect siteRef={p.ref} host={p.site.primaryHost} replacing demo={isDemoSite(p.site.id)} />
          </Section>
        </>
      )}
    </main>
  );
}
