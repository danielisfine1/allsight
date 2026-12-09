import type { Metadata } from "next";
import { SectionHeader } from "@/components/section-header";
import { DemoOrganization, loadOrgPage, OrgSettingsTabs } from "@/components/settings/org-page";
import { OrgSettingsForm } from "@/components/settings/org-settings-form";
import { getOrgSettings } from "@/lib/data/admin";

export const metadata: Metadata = { title: "Settings" };

// Organization settings · General (uiux 04 B6). Security, API keys, the audit
// log and billing come later.
export default async function OrgSettingsPage({ params }: PageProps<"/[org]/settings">) {
  const p = await loadOrgPage(params);
  if (p.demo) return <DemoOrganization title="Settings" />;
  const settings = await getOrgSettings(p.userId, p.org.id);
  return (
    <main className="flex max-w-3xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader title="Settings" purpose={`${settings.name}: its name, the timezone new websites start with, and whether it manages clients.`} />
      <OrgSettingsTabs org={p.org.slug} active="settings" />
      <OrgSettingsForm settings={settings} />
    </main>
  );
}
