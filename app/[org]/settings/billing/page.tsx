import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/empty-state";
import { SectionHeader } from "@/components/section-header";
import { DemoOrganization, loadOrgPage, OrgSettingsTabs } from "@/components/settings/org-page";
import { buttonVariants } from "@/components/ui/button";
import { getSession } from "@/lib/auth";
import { billingConfigured, billingLink, planSummary } from "@/lib/billing";
import { formatCount } from "@/lib/format";

export const metadata: Metadata = { title: "Plan and billing" };

const limit = (n: number | null, word: string) => (n == null ? `unlimited ${word}s` : `${formatCount(n)} ${word}${n === 1 ? "" : "s"}`);

// Plan and billing: the organization's plan as the billing service sees it,
// and a signed link to change it there (lib/billing.ts). Owners and admins
// only. A copy with no billing service has no limits and no page.
export default async function BillingPage({ params }: PageProps<"/[org]/settings/billing">) {
  const p = await loadOrgPage(params);
  if (!billingConfigured()) notFound();
  if (p.demo) return <DemoOrganization title="Plan and billing" />;
  if (p.org.role !== "owner" && p.org.role !== "admin") notFound();
  const session = (await getSession())!;
  const plan = await planSummary(p.org.id);
  const href = billingLink({ organizationId: p.org.id, email: session.user.email, name: p.org.name });
  const perClient = plan?.kind === "agency" || plan?.kind === "override" ? " per client" : "";

  return (
    <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader title="Plan and billing" purpose="What your plan includes and what this period has used. Payments are handled by ONVO Pay on billing.allsight.io." />
      <OrgSettingsTabs org={p.org.slug} active="settings/billing" />
      {!plan ? (
        <EmptyState variant="zero" size="sm">
          Billing can&apos;t be reached right now. Your sites and prompts keep running; try again in a few minutes.
        </EmptyState>
      ) : (
        <section className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-sm">
          <p className="text-md font-semibold">
            {plan.label}
            {plan.status === "trialing" && " · free trial"}
            {plan.status === "past_due" && " · payment failed"}
          </p>
          <p className="text-muted-foreground">
            {limit(plan.sitesPerClient, "site")} and {limit(plan.slotsPerClient, "active prompt")}
            {perClient}.{" "}
            {plan.runs.included == null
              ? `${formatCount(plan.runs.used)} runs this month.`
              : `${formatCount(plan.runs.used)} of ${formatCount(plan.runs.included)} runs used this period.`}
            {plan.prepaidCents > 0 && ` Prepaid balance: $${(plan.prepaidCents / 100).toFixed(2)}.`}
          </p>
          {plan.kind !== "override" && (
            <div>
              <a href={href} className={buttonVariants()}>{plan.kind === "free" ? "Choose a plan" : "Manage plan and payment"}</a>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
