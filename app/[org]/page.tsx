import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Bell } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PortfolioTable } from "@/components/portfolio/portfolio-table";
import { SectionHeader } from "@/components/section-header";
import { HealthIcon, healthLabel } from "@/components/shell/site-health";
import { buttonVariants } from "@/components/ui/button";
import { getSession } from "@/lib/auth";
import { getScope } from "@/lib/data";
import { getPortfolio } from "@/lib/data/portfolio";
import { canAddSite } from "@/lib/data/setup";
import type { Site } from "@/lib/data/types";
import { formatAgo } from "@/lib/format";

export const metadata: Metadata = { title: "Portfolio" };

// The Portfolio (05 §2.4, 04 B1): every site at a glance, what needs
// attention first, with the discovery path's numbers, the collector's health
// and each site's worst open alert. An agency's sites are grouped by client.
// Demo organizations (DEMO_DATA=1) have no portfolio: their sites are listed.
export default async function PortfolioPage({ params }: PageProps<"/[org]">) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org: slug } = await params;
  const org = (await getScope(session.user.id)).organizations.find((o) => o.slug === slug);
  if (!org) notFound();
  const [own, portfolio] = await Promise.all([canAddSite(session.user.id, org.slug), getPortfolio(session.user.id, org.id)]);
  const scopeSites = new Map<string, Site>(org.clients.flatMap((c) => c.sites.map((s) => [s.id, s] as const)));
  const agency = org.clients.some((c) => !c.implicit);
  const open = portfolio?.sites.reduce((n, s) => n + s.alerts.open, 0) ?? 0;

  const actions = (
    <>
      <Link href={`/${org.slug}/alerts`} className={buttonVariants({ variant: "outline", size: "sm" })}>
        <Bell />
        Alerts{open ? ` (${open} open)` : ""}
      </Link>
      {own && (
        <Link href={`/${org.slug}/new-site`} className={buttonVariants({ size: "sm" })}>
          Add a website
        </Link>
      )}
    </>
  );

  return (
    <main className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader
        title={`Portfolio · ${org.name}`}
        purpose="Every site at a glance, what needs attention first. Each site's numbers cover its last 28 complete days (through today while it's new), in its own timezone."
        actions={actions}
      >
        {portfolio?.checkedAt && (
          <p className="text-xs text-muted-foreground" suppressHydrationWarning>
            Alerts checked {formatAgo(portfolio.checkedAt)}.
          </p>
        )}
      </SectionHeader>

      {!portfolio ? (
        <DemoList org={org.slug} sites={[...scopeSites.values()]} />
      ) : portfolio.sites.length === 0 ? (
        <EmptyState
          variant="blank"
          title="No websites yet"
          actions={
            own && (
              <Link href={`/${org.slug}/new-site`} className={buttonVariants({ size: "sm" })}>
                Add your first website
              </Link>
            )
          }
        >
          {own ? "Add a website to see how AI crawlers, answers and visitors find it." : "Ask an owner or admin of this organization to add a website."}
        </EmptyState>
      ) : agency ? (
        org.clients
          .map((client) => ({ client, sites: portfolio.sites.filter((s) => s.clientId === client.id) }))
          .filter((g) => g.sites.length)
          .map(({ client, sites }) => (
            <section key={client.id} aria-labelledby={`client-${client.id}`} className="flex flex-col gap-2">
              <h2 id={`client-${client.id}`} className="text-md font-medium">
                {client.implicit ? org.name : client.name}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {sites.length} {sites.length === 1 ? "site" : "sites"}
                </span>
              </h2>
              <PortfolioTable org={org.slug} sites={sites} scopeSites={scopeSites} caption={`${client.name}'s sites, what needs attention first`} />
            </section>
          ))
      ) : (
        <PortfolioTable org={org.slug} sites={portfolio.sites} scopeSites={scopeSites} caption="Sites, what needs attention first" />
      )}
    </main>
  );
}

function DemoList({ org, sites }: { org: string; sites: Site[] }) {
  return (
    <ul className="flex w-full max-w-md flex-col divide-y rounded-lg border bg-card">
      {sites.map((site) => (
        <li key={site.id}>
          <Link href={`/${org}/${site.primaryHost}`} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted">
            <HealthIcon health={site.health} />
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{site.primaryHost}</span>
              <span className="truncate text-xs text-muted-foreground">
                {healthLabel(site.health)}: {site.healthNote}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
