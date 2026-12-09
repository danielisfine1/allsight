import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { ConnectionStatus } from "@/components/setup/connection-status";
import { ImportProgress } from "@/components/setup/import-progress";
import { Section } from "@/components/overview/shared";
import { SectionHeader } from "@/components/section-header";
import { ConnectGoogle, Ga4Manage, PropertyPicker } from "@/components/traffic/ga4-connect";
import { getGa4Properties, getGa4Setup } from "@/lib/data/traffic";
import type { Ga4PropertyList } from "@/lib/data/types";
import { ServerError } from "@/lib/server";
import { formatAgo, formatCount, formatDate } from "@/lib/format";
import { loadSitePage, param } from "@/lib/site-page";

// The GA4 connection (04 D2 connection detail; 02 F4–F5; backend 05 §1.2):
// sign in with Google (read-only Analytics access), pick the property, then
// its health, the property's settings (its timezone: GA4's dates are in it),
// the Google account it reads with, the quota GA4 reported, and sync now,
// another property or disconnect. ?grant= is the Google account the OAuth
// callback came back with (or one already connected for this client), to
// pick a property with; ?error= is why the sign-in didn't finish.

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/setup/sources/ga4">): Promise<Metadata> {
  return { title: `Google Analytics 4 · ${decodeURIComponent((await params).site)}` };
}

export default async function Ga4Page({ params, searchParams }: PageProps<"/[org]/[site]/setup/sources/ga4">) {
  const p = await loadSitePage(params, searchParams);
  const setup = await getGa4Setup(p.userId, { siteId: p.site.id, base: p.siteBase });
  const c = setup.connection;
  const connected = c.status !== "not_connected";
  const error = param(p.raw, "error");
  const grant = param(p.raw, "grant");
  const picking = setup.canManage && grant && /^[0-9a-f-]{36}$/i.test(grant) ? grant : null;

  let list: Ga4PropertyList | null = null;
  let listError: string | null = null;
  if (picking) {
    try {
      list = await getGa4Properties(p.userId, { siteId: p.site.id, grantId: picking });
    } catch (err) {
      if (!(err instanceof ServerError) || err.status >= 500) throw err;
      listError = err.message;
    }
  }
  const other = setup.accounts.filter((a) => a.status === "healthy" && a.grantId !== setup.account?.grantId);

  return (
    <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
      <Link href={`${p.siteBase}/setup/sources`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />
        All sources
      </Link>
      <SectionHeader
        title={connected && setup.property ? `Google Analytics 4 · ${setup.property.name}` : `Connect Google Analytics 4 to ${p.site.primaryHost}`}
        purpose={c.adds}
        actions={<ConnectionStatus status={c.status} />}
      />

      {error && (
        <div role="alert" className="flex flex-col gap-1 rounded-md border border-status-serious/40 bg-status-serious/5 p-3 text-sm">
          <p className="font-medium">Google Analytics wasn&apos;t connected</p>
          <p className="text-ink-secondary">{error}</p>
        </div>
      )}

      {!setup.configured && !connected && (
        <Section title="Not available on this server yet" description="An AllSight administrator sets it up once for everyone.">
          <p className="text-sm text-ink-secondary">
            Connecting GA4 needs AllSight&apos;s Google OAuth client: <code className="font-mono text-xs">GOOGLE_OAUTH_CLIENT_ID</code> and{" "}
            <code className="font-mono text-xs">GOOGLE_OAUTH_CLIENT_SECRET</code> in the server&apos;s <code className="font-mono text-xs">.env</code> (README, Google Analytics 4). Until then,
            Traffic shows the AI-referred visits your server logs see.
          </p>
        </Section>
      )}

      {picking && (
        <Section
          title={list ? `Pick the property for ${p.site.primaryHost}` : "Pick a property"}
          description={list?.account.email ? `GA4 properties ${list.account.email} can read.` : undefined}
        >
          {listError ? (
            <p className="text-sm text-ink-secondary">{listError}</p>
          ) : list && list.properties.length ? (
            <PropertyPicker siteRef={p.ref} grantId={picking} properties={list.properties} current={connected ? (setup.property?.id ?? null) : null} />
          ) : (
            <div className="flex flex-col gap-2 text-sm text-ink-secondary">
              <p>This Google account can&apos;t read any GA4 property. Ask the property&apos;s admin to add it with the Viewer role (GA4 → Admin → Property access management), or sign in with another account.</p>
              <ConnectGoogle siteRef={p.ref} label="Use another Google account" variant="outline" />
            </div>
          )}
        </Section>
      )}

      {!connected && !picking && setup.configured && (
        <Section title="Sign in with a Google account that can read the site's GA4 property" description="About a minute. Nothing to install on the site.">
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-ink-secondary">
            <li>
              AllSight asks for <span className="font-medium">read-only</span> access to Google Analytics (<code className="font-mono text-xs">analytics.readonly</code>), and your
              email to tell accounts apart. It never changes your property, its settings or its data.
            </li>
            <li>It reads AI-referred sessions per landing page, their share of all sessions and their key events, every three hours, and imports the property&apos;s history once.</li>
            <li>The access is stored encrypted on AllSight&apos;s server. Disconnecting deletes it.</li>
          </ul>
          {setup.canManage ? (
            <div className="flex flex-wrap items-center gap-3">
              <ConnectGoogle siteRef={p.ref} />
              {other.map((a) => (
                <Link key={a.grantId} href={`?grant=${a.grantId}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Use {a.email ?? "the connected account"}
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-sm text-ink-secondary">Only the organization&apos;s owners and admins connect Google Analytics.</p>
          )}
        </Section>
      )}

      {connected && (
        <>
          <Section title="Health" description={c.note}>
            {c.backfill && <ImportProgress {...c.backfill} source="Google Analytics 4" unit="months" />}
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-muted-foreground">Last pull</dt>
                <dd suppressHydrationWarning>{c.lastSyncAt ? formatAgo(c.lastSyncAt) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Final through</dt>
                <dd>{c.dataThrough ? formatDate(c.dataThrough, { year: true }) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">History from</dt>
                <dd>{c.historyFrom ? formatDate(c.historyFrom, { year: true }) : "—"}</dd>
              </div>
            </dl>
            {c.problem && (
              <div role="alert" className="flex flex-col gap-1.5 rounded-md border border-status-serious/40 bg-status-serious/5 p-3 text-sm">
                <p className="font-medium">{c.problem.title}</p>
                <p className="text-ink-secondary">{c.problem.fix}</p>
                {setup.canManage && c.problem.action && <ConnectGoogle siteRef={p.ref} label="Connect again" variant="outline" />}
              </div>
            )}
            <Ga4Manage siteRef={p.ref} canManage={setup.canManage} canSync={setup.canSync} />
          </Section>

          {setup.property && (
            <Section title="Property" description="GA4 reports days in the property's timezone; AllSight keeps them as GA4 dates them.">
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">Property</dt>
                  <dd className="truncate">
                    {setup.property.name} <span className="font-mono text-xs text-muted-foreground">{setup.property.id}</span>
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">Account</dt>
                  <dd className="truncate">{setup.property.accountName ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Timezone</dt>
                  <dd>
                    {setup.property.timeZone.replace(/_/g, " ")}
                    {setup.property.timeZone !== setup.siteTimezone && (
                      <span className="block text-xs text-muted-foreground">The site&apos;s is {setup.siteTimezone.replace(/_/g, " ")}: GA4&apos;s days start at a different hour.</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">GA4&apos;s AI Assistant channel</dt>
                  <dd>
                    {setup.property.aiChannelSeen === null
                      ? "Not read yet"
                      : setup.property.aiChannelSeen
                        ? "Returned for this property"
                        : "Not seen yet: AllSight's referrer list finds AI sessions without it"}
                  </dd>
                </div>
              </dl>
              {setup.canManage && setup.account && setup.account.status === "healthy" && (
                <Link href={`?grant=${setup.account.grantId}`} className={buttonVariants({ variant: "outline", size: "sm", className: "self-start" })}>
                  Pick another property
                </Link>
              )}
            </Section>
          )}

          {setup.account && (
            <Section title="Access" description="Secrets are never shown, not even to owners.">
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">Google account</dt>
                  <dd className="truncate">{setup.account.email ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Added</dt>
                  <dd>
                    {formatDate(setup.account.addedAt.slice(0, 10), { year: true })} by {setup.account.addedBy}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted-foreground">Permission</dt>
                  <dd className="pt-0.5">
                    <code className="rounded border bg-muted/50 px-1.5 py-0.5 font-mono text-xs">analytics.readonly</code>
                  </dd>
                </div>
              </dl>
              {setup.quota && (
                <p className="text-xs text-muted-foreground" suppressHydrationWarning>
                  GA4 quota left at the last pull ({formatAgo(setup.quota.checkedAt)}):{" "}
                  {setup.quota.hourRemaining !== null ? `${formatCount(setup.quota.hourRemaining)} tokens this hour` : "—"}
                  {setup.quota.dayRemaining !== null ? `, ${formatCount(setup.quota.dayRemaining)} today` : ""}. AllSight waits for the next hour when it runs low.
                </p>
              )}
            </Section>
          )}
        </>
      )}
    </main>
  );
}
