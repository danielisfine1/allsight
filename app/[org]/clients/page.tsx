import type { Metadata } from "next";
import Link from "next/link";
import { SectionHeader } from "@/components/section-header";
import { Clients } from "@/components/settings/clients";
import { DemoOrganization, loadOrgPage } from "@/components/settings/org-page";
import { getClients } from "@/lib/data/admin";

export const metadata: Metadata = { title: "Clients" };

// Clients (uiux 04 B2): an agency's clients, their websites, and who sees
// what (D12). A direct business has no client layer: the page says how to
// turn it on.
export default async function ClientsPage({ params }: PageProps<"/[org]/clients">) {
  const p = await loadOrgPage(params);
  if (p.demo) return <DemoOrganization title="Clients" />;
  const data = await getClients(p.userId, p.org.id);
  return (
    <main className="flex max-w-4xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader title="Clients" purpose="Your clients, their websites, and who can see each one. A client's data never mixes with another's." />
      {data.managesClients ? (
        <Clients org={p.org.slug} data={data} />
      ) : (
        <p className="text-sm text-ink-secondary">
          {p.org.name} is set up as a business with its own websites, so there are no clients to manage. If you look after websites for clients, turn that on in{" "}
          <Link href={`/${p.org.slug}/settings`} className="text-foreground underline underline-offset-4">
            Settings
          </Link>
          .
        </p>
      )}
    </main>
  );
}
