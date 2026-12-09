import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, CircleCheck } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { BrandForm } from "@/components/onboarding/brand-form";
import { SiteForm } from "@/components/onboarding/site-form";
import { Stepper } from "@/components/onboarding/stepper";
import { countryOf } from "@/components/onboarding/timezones";
import { CloudflareConnect } from "@/components/setup/cloudflare-connect";
import { ConnectionStatus } from "@/components/setup/connection-status";
import { ImportProgress } from "@/components/setup/import-progress";
import { getSession } from "@/lib/auth";
import { findSite, getScope, isDemoSite } from "@/lib/data";
import { canAddSite, getConnections, organizationTimezone, runnableEngines } from "@/lib/data/setup";

export const metadata: Metadata = { title: "Add a website" };

// The add-site wizard (02 F2, W8): the website, connecting Cloudflare, then
// brand, competitors and the first prompts; done lands on the Overview with
// the first answers being collected. The site exists after step 1, so later
// steps can be skipped and finished from the setup checklist.

const WHY: Record<string, string> = {
  website: "AllSight keeps everything per site: its pages, crawlers, answers and decisions.",
  cloudflare: "AllSight reads what Cloudflare already knows, so most sites need no install: every AI crawler request, and 31 days of history.",
  brand: "Your names decide when an answer mentions you; your prompts are the questions AllSight asks the engines for you.",
};

export default async function NewSitePage({ params, searchParams }: PageProps<"/[org]/new-site">) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org: slug } = await params;
  const sp = await searchParams;
  const scope = await getScope(session.user.id);
  const org = scope.organizations.find((o) => o.slug === slug);
  if (!org) notFound();

  if (!(await canAddSite(session.user.id, slug))) {
    const demoOrg = org.clients.some((c) => c.sites.some((s) => isDemoSite(s.id)));
    return (
      <main className="flex max-w-xl flex-col gap-3 px-4 py-10 md:px-6">
        <h1 className="text-xl font-semibold tracking-tight">Add a website</h1>
        <p className="text-sm text-ink-secondary">
          {demoOrg
            ? `${org.name} is a demo organization, so it can't take new websites. Create your own organization to add yours.`
            : `Only ${org.name}'s owners and admins add websites. Ask one of them, or create your own organization.`}
        </p>
        <Link href="/new" className={buttonVariants({ className: "self-start" })}>
          Create your organization
        </Link>
      </main>
    );
  }

  const host = typeof sp.site === "string" ? sp.site : null;
  const found = host ? findSite(scope, slug, host) : null;
  const step = found ? (sp.step === "brand" ? "brand" : "cloudflare") : "website";
  const agency = !org.clients.some((c) => c.implicit);
  const timezone = (await organizationTimezone(session.user.id, org.id)) ?? "Europe/Madrid";
  const connection = found ? (await getConnections(session.user.id, { siteId: found.site.id, base: `/${slug}/${found.site.primaryHost}` })).find((c) => c.provider === "cloudflare") : null;
  const connected = !!connection && connection.status !== "not_connected" && connection.status !== "connecting";
  const engines = found && !isDemoSite(found.site.id) ? await runnableEngines(session.user.id, found.site.id) : null;
  const ref = found ? { org: slug, host: found.site.primaryHost } : null;
  const steps = [
    { id: "website", label: "Website", done: !!found },
    { id: "cloudflare", label: "Cloudflare", done: connected },
    { id: "brand", label: "Brand and prompts", done: false },
  ];
  const suggestion = found ? found.site.primaryHost.split(".")[0].replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "";

  return (
    <main className="flex max-w-2xl flex-col gap-5 px-4 py-6 md:px-6">
      <header className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{found ? `Set up ${found.site.primaryHost}` : "Add a website"}</h1>
        <Stepper steps={steps} current={step} />
        <p className="text-sm text-ink-secondary">{WHY[step]}</p>
      </header>

      <section className="rounded-lg border bg-card p-5">
        {step === "website" && <SiteForm org={slug} agency={agency} timezone={timezone} />}

        {step === "cloudflare" && ref && connection && (
          <div className="flex flex-col gap-5">
            {!connected ? (
              <CloudflareConnect siteRef={ref} host={ref.host} demo={!!found && isDemoSite(found.site.id)} />
            ) : (
              <div className="flex flex-col gap-3">
                <ConnectionStatus status={connection.status} />
                {connection.backfill ? (
                  <ImportProgress {...connection.backfill} />
                ) : (
                  <p className="flex items-start gap-2 text-sm">
                    <CircleCheck aria-hidden className="mt-0.5 size-4 text-status-good" />
                    Connected to zone {connection.externalProperty}: 31 days of history loaded; AllSight pulls every hour.
                  </p>
                )}
                <p className="text-xs text-muted-foreground">{connection.note}</p>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <p className="text-xs text-muted-foreground">
                {connected ? (
                  "You can move on while the history imports."
                ) : (
                  <>
                    Not on Cloudflare? AllSight&apos;s own collector (the BD widget or @allsight/next) measures every request instead: create its key on the{" "}
                    <Link href={`/${slug}/${ref.host}/setup/sources/logs`} className="underline underline-offset-4">
                      Server logs page
                    </Link>
                    . Or skip it: the setup checklist keeps it for later.
                  </>
                )}
              </p>
              <Link href={`/${slug}/new-site?site=${ref.host}&step=brand`} className={buttonVariants({ variant: connected ? "default" : "outline" })}>
                {connected ? "Next: brand and prompts" : "Skip for now"}
                <ArrowRight />
              </Link>
            </div>
          </div>
        )}

        {step === "brand" && ref && <BrandForm siteRef={ref} suggestion={suggestion} country={countryOf(found!.site.timezone)} engines={engines} />}
      </section>
      {found && (
        <p className="text-xs text-muted-foreground">
          {found.site.primaryHost} is saved. Anything you skip stays on its{" "}
          <Link href={`/${slug}/${found.site.primaryHost}/setup`} className="underline underline-offset-4">
            setup checklist
          </Link>
          .
        </p>
      )}
    </main>
  );
}
