import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { CircleCheck } from "lucide-react";
import { SectionHeader } from "@/components/section-header";
import { SiteSettingsPanel } from "@/components/settings/site-settings";
import { getSession } from "@/lib/auth";
import { findSite, getScope, isDemoSite } from "@/lib/data";
import { getSiteSettings } from "@/lib/data/admin";
import { formatCount } from "@/lib/format";
import { param } from "@/lib/site-page";

export async function generateMetadata({ params }: PageProps<"/[org]/[site]/settings">): Promise<Metadata> {
  return { title: `Site settings · ${decodeURIComponent((await params).site)}` };
}

// Site settings (uiux 04 D5): name and timezone, hosts and the primary host,
// brand and competitors, markets, page groups.
export default async function SiteSettingsPage({ params, searchParams }: PageProps<"/[org]/[site]/settings">) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org, site: host } = await params;
  const found = findSite(await getScope(session.user.id), org, decodeURIComponent(host));
  if (!found) notFound();
  const title = `Site settings · ${found.site.primaryHost}`;
  if (isDemoSite(found.site.id)) {
    return (
      <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
        <SectionHeader title={title} purpose="Demo sites are fixtures for review: their settings can't change." />
      </main>
    );
  }
  const settings = await getSiteSettings(session.user.id, found.site.id);
  // Set after "Make primary", which re-keyed this many pages.
  const rekeyed = param(await searchParams, "primary");

  return (
    <main className="flex max-w-4xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader title={title} purpose="How AllSight knows this website: its addresses and timezone, the names AI answers are checked for, its markets and its page groups." />
      {rekeyed !== undefined && /^\d+$/.test(rekeyed) && (
        <p role="status" className="flex items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm">
          <CircleCheck aria-hidden className="size-4 text-status-good" />
          {found.site.primaryHost} is the primary host now: {formatCount(Number(rekeyed))} {rekeyed === "1" ? "page moved" : "pages moved"} to it, with their history.
        </p>
      )}
      <SiteSettingsPanel siteRef={{ org: found.org.slug, host: found.site.primaryHost }} settings={settings} />
    </main>
  );
}
