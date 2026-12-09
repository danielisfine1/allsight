import "server-only";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import { getSession } from "@/lib/auth";
import { getScope } from "@/lib/data";
import { isDemoOrganization } from "@/lib/data/admin";
import { billingConfigured } from "@/lib/billing";
import { cn } from "@/lib/utils";

// What the organization's settings pages start with: the session, the
// organization the URL names (404 when this user can't see it), and the
// tabs between General, Members and Usage & cost (uiux 04 B6).

export async function loadOrgPage(params: Promise<{ org: string }>) {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { org: slug } = await params;
  const org = (await getScope(session.user.id)).organizations.find((o) => o.slug === slug);
  // Staff only: a client's own login has no organization settings.
  if (!org || org.role === "client_viewer") notFound();
  return { userId: session.user.id, org, demo: isDemoOrganization(org.id) };
}

const TABS = [
  { path: "settings", label: "General" },
  { path: "settings/members", label: "Members" },
  { path: "settings/usage", label: "Usage & cost" },
  { path: "settings/billing", label: "Plan and billing" },
] as const;

export function OrgSettingsTabs({ org, active }: { org: string; active: (typeof TABS)[number]["path"] }) {
  return (
    <nav aria-label="Organization settings" className="flex gap-1 border-b">
      {TABS.filter((tab) => tab.path !== "settings/billing" || billingConfigured()).map((tab) => (
        <Link
          key={tab.path}
          href={`/${org}/${tab.path}`}
          aria-current={tab.path === active ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-3 py-2 text-sm text-muted-foreground hover:text-foreground",
            tab.path === active ? "border-accent-brand font-medium text-foreground" : "border-transparent",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

/** A demo organization (DEMO_DATA=1) has nothing to administer. */
export function DemoOrganization({ title }: { title: string }) {
  return (
    <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader title={title} purpose="Demo organizations are fixtures for review: they have no members, clients or costs to manage." />
    </main>
  );
}
