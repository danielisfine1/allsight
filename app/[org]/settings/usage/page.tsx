import type { Metadata } from "next";
import { SimpleSelectLinks } from "@/components/forms/select-links";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { SectionHeader } from "@/components/section-header";
import { DemoOrganization, loadOrgPage, OrgSettingsTabs } from "@/components/settings/org-page";
import { usd } from "@/components/settings/money";
import { UsageClients } from "@/components/settings/usage";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/empty-state";
import { getUsage } from "@/lib/data/admin";
import { formatCount, formatMonth } from "@/lib/format";
import { param } from "@/lib/site-page";

export const metadata: Metadata = { title: "Usage & cost" };

// Usage & cost (uiux 04 B6; D8): a UTC month's AI spend per client and site
// against the caps, runs by engine, and the collector's event volume.
export default async function UsagePage({ params, searchParams }: PageProps<"/[org]/settings/usage">) {
  const p = await loadOrgPage(params);
  if (p.demo) return <DemoOrganization title="Usage & cost" />;
  const month = param(await searchParams, "month");
  const report = await getUsage(p.userId, p.org.id, month && /^\d{4}-\d{2}$/.test(month) ? month : undefined);
  const base = `/${p.org.slug}/settings/usage`;

  return (
    <main className="flex max-w-5xl flex-col gap-4 px-4 py-5 md:px-6">
      <SectionHeader
        title="Usage & cost"
        purpose="What AI answer runs cost against each client's monthly cap, which engines they ran on, and how many events each website's collector sent. Months are UTC calendar months."
        actions={<SimpleSelectLinks label="Month" value={report.month} options={report.months.map((m) => ({ value: m, label: formatMonth(`${m}-01`), href: `${base}?month=${m}` }))} />}
      />
      <OrgSettingsTabs org={p.org.slug} active="settings/usage" />
      <UsageClients org={p.org.slug} report={report} />

      <section aria-labelledby="engines-title" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="engines-title" className="text-md font-semibold">
            Runs by engine
          </h2>
          <span className="flex gap-3">
            <ProvenanceBadge provenance="measured" source="AllSight's run log" />
            <ProvenanceBadge provenance="estimated" details={["Cost: each call's tokens and searches × the provider's list price."]} />
          </span>
        </div>
        {report.engines.length === 0 ? (
          <EmptyState variant="zero" size="sm">
            No prompt runs in {formatMonth(`${report.month}-01`)}.
          </EmptyState>
        ) : (
          <div className="rounded-lg border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Engine</TableHead>
                  <TableHead className="text-right">Runs</TableHead>
                  <TableHead className="text-right">Answered</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.engines.map((e) => (
                  <TableRow key={e.engineId}>
                    <TableCell>{e.label}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(e.runs)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(e.succeeded)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(e.failed)}</TableCell>
                    <TableCell className="text-right tabular-nums">{usd(e.costUsd)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Collector events: AI crawler and AI-referred requests the website&apos;s collector sent and AllSight kept ({" "}
          <ProvenanceBadge provenance="measured" source="the collector" className="align-middle" /> ). Dropped: repeats, other hosts, requests from no AI crawler or assistant, or too old.
        </p>
      </section>
    </main>
  );
}
