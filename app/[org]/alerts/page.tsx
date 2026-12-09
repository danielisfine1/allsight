import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AlertList, MarkAllRead } from "@/components/alerts/inbox";
import { EmptyState } from "@/components/empty-state";
import { SimpleSelectLinks } from "@/components/forms/select-links";
import { SectionHeader } from "@/components/section-header";
import { buttonVariants } from "@/components/ui/button";
import { getSession } from "@/lib/auth";
import { getScope } from "@/lib/data";
import { getAlerts } from "@/lib/data/portfolio";
import type { AlertState } from "@/lib/data/types";
import { formatAgo } from "@/lib/format";

export const metadata: Metadata = { title: "Alerts" };

// The alerts inbox (04 B4): every site's "Needs attention" items over time,
// as the worker's alerts.evaluate recorded them every 10 minutes: open ones
// first, with first seen, last seen and resolved; filters for state, site
// and unread in the URL; marking read is each user's own.

const STATES: { value: AlertState; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

export default async function AlertsPage({ params, searchParams }: PageProps<"/[org]/alerts">) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org: slug } = await params;
  const query = await searchParams;
  const org = (await getScope(session.user.id)).organizations.find((o) => o.slug === slug);
  if (!org) notFound();
  const sites = org.clients.flatMap((c) => c.sites);
  const state = (STATES.find((s) => s.value === query.state)?.value ?? "open") as AlertState;
  const siteId = typeof query.site === "string" && sites.some((s) => s.id === query.site) ? query.site : undefined;
  const unreadOnly = query.unread === "1";
  const inbox = await getAlerts(session.user.id, { organizationId: org.id, state, siteId, unreadOnly });

  const href = (change: { state?: AlertState; site?: string | null; unread?: boolean }) => {
    const next = new URLSearchParams();
    const s = change.state ?? state;
    if (s !== "open") next.set("state", s);
    const site = change.site === undefined ? siteId : change.site;
    if (site) next.set("site", site);
    if (change.unread ?? unreadOnly) next.set("unread", "1");
    const qs = next.toString();
    return `/${org.slug}/alerts${qs ? `?${qs}` : ""}`;
  };

  if (!inbox) {
    return (
      <main className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <SectionHeader title="Alerts" purpose="Demo organizations have no alerts: open a demo site's Overview for its Needs attention." />
      </main>
    );
  }

  const filtered = siteId || unreadOnly || state !== "open";
  return (
    <main className="flex max-w-5xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader
        title="Alerts"
        purpose="One inbox for what needs attention across your sites: broken connections, refused or missing AI crawlers, collectors gone silent, budget limits."
        actions={<MarkAllRead org={org.slug} disabled={!inbox.counts.unreadOpen} />}
      >
        <p className="text-xs text-muted-foreground" suppressHydrationWarning>
          {inbox.counts.open} open{inbox.counts.unreadOpen ? `, ${inbox.counts.unreadOpen} unread` : ""} · {inbox.counts.resolved} resolved ·{" "}
          {inbox.checkedAt ? `checked ${formatAgo(inbox.checkedAt)}` : "not checked yet: the first check runs within 10 minutes"}
        </p>
      </SectionHeader>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter alerts">
        <SimpleSelectLinks label="State" value={state} options={STATES.map((s) => ({ ...s, href: href({ state: s.value }) }))} />
        {sites.length > 1 && (
          <SimpleSelectLinks
            label="Site"
            value={siteId ?? ""}
            options={[{ value: "", label: "All sites", href: href({ site: null }) }, ...sites.map((s) => ({ value: s.id, label: s.primaryHost, href: href({ site: s.id }) }))]}
          />
        )}
        <Link href={href({ unread: !unreadOnly })} aria-pressed={unreadOnly} className={buttonVariants({ variant: unreadOnly ? "secondary" : "ghost", size: "sm" })}>
          Unread only
        </Link>
      </div>

      {inbox.alerts.length ? (
        <>
          <AlertList org={org.slug} alerts={inbox.alerts} />
          {inbox.truncated && <p className="text-xs text-muted-foreground">Showing the latest {inbox.alerts.length}. Filter by site to see older ones.</p>}
        </>
      ) : filtered ? (
        <EmptyState
          variant="filtered"
          title="No alerts match"
          actions={
            <Link href={`/${org.slug}/alerts`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Show open alerts for every site
            </Link>
          }
        >
          {state === "resolved" ? "Nothing has been resolved here yet." : "Try another state or site."}
        </EmptyState>
      ) : (
        <EmptyState variant="zero" title="Nothing needs attention">
          <span suppressHydrationWarning>{inbox.checkedAt ? `Last checked ${formatAgo(inbox.checkedAt)}.` : "The first check runs within 10 minutes."}</span>
        </EmptyState>
      )}
    </main>
  );
}
