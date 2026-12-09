import type { Metadata } from "next";
import { SectionHeader } from "@/components/section-header";
import { Members } from "@/components/settings/members";
import { DemoOrganization, loadOrgPage, OrgSettingsTabs } from "@/components/settings/org-page";
import { getMembers } from "@/lib/data/admin";

export const metadata: Metadata = { title: "Members" };

// Members (uiux 04 B6; backend 05 §6): who is in the organization, with which
// role and on which clients; invitations by email.
export default async function MembersPage({ params }: PageProps<"/[org]/settings/members">) {
  const p = await loadOrgPage(params);
  if (p.demo) return <DemoOrganization title="Members" />;
  const data = await getMembers(p.userId, p.org.id);
  return (
    <main className="flex max-w-5xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader
        title="Members"
        purpose={data.managesClients ? "Who works in the organization, what each one may do, and which clients they see." : "Who works in the organization and what each one may do."}
      />
      <OrgSettingsTabs org={p.org.slug} active="settings/members" />
      <Members org={p.org.slug} data={data} />
    </main>
  );
}
