"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/empty-state";
import { FormField } from "@/components/forms/form-field";
import { ProvenanceBadge } from "@/components/metrics/provenance";
import { setCap } from "@/app/actions/admin";
import type { UsageReport } from "@/lib/data/types";
import { formatCount } from "@/lib/format";
import { usd } from "./money";

// Usage & cost (uiux 04 B6; D8): each client's AI spend this month against
// its cap, with a meter, per site; runs by engine; the collector's events
// per site. Spend is estimated (usage × list price); counts are measured.

const COST_DETAILS = ["Each call's tokens and searches × the provider's list price (02 §8), summed. Reconciled with invoices later."];

export function UsageClients({ org, report }: { org: string; report: UsageReport }) {
  const [editing, setEditing] = useState<UsageReport["clients"][number] | null>(null);
  return (
    <section aria-labelledby="spend-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="spend-title" className="text-md font-semibold">
          AI answer runs: spend against each cap
        </h2>
        <ProvenanceBadge provenance="estimated" details={COST_DETAILS} />
      </div>
      {report.clients.length === 0 && (
        <EmptyState variant="blank" size="sm">
          No clients yet.
        </EmptyState>
      )}
      {report.clients.map((c) => {
        const used = c.spentUsd + c.reservedUsd;
        const share = c.capUsd > 0 ? Math.min(100, (used / c.capUsd) * 100) : used > 0 ? 100 : 0;
        const status = used >= c.capUsd && c.capUsd >= 0 && used > 0 ? "Cap reached: new runs wait until next month or a higher cap." : share >= 80 ? "Close to the cap." : null;
        return (
          <article key={c.id} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
            <header className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-medium">{c.implicit ? "Your websites" : c.name}</h3>
              <div className="flex items-center gap-2 text-sm">
                <span>
                  <span className="font-medium tabular-nums">{usd(c.spentUsd)}</span> of {usd(c.capUsd)}
                  <span className="text-muted-foreground"> {c.monthlyCapUsd === null ? "(default cap)" : "(this client's cap)"}</span>
                </span>
                {report.canEditCaps && (
                  <Button variant="ghost" size="sm" onClick={() => setEditing(c)}>
                    Change cap
                  </Button>
                )}
              </div>
            </header>
            <Progress value={share} aria-label={`${c.name}: ${usd(c.spentUsd)} of ${usd(c.capUsd)}`} />
            <p className="text-xs text-muted-foreground">
              {c.reservedUsd > 0 ? `${usd(c.reservedUsd)} held for runs in progress. ` : ""}
              {status ?? `${usd(Math.max(0, c.capUsd - used))} left this month.`}
            </p>
            {c.sites.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Website</TableHead>
                    <TableHead className="text-right">Runs</TableHead>
                    <TableHead className="text-right">Run cost</TableHead>
                    <TableHead className="text-right">Collector events kept</TableHead>
                    <TableHead className="text-right">Dropped</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {c.sites.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="font-medium">{s.primaryHost}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCount(s.runs)}</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(s.costUsd)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCount(s.events.accepted)}
                        {s.events.tests > 0 && <span className="block text-xs text-muted-foreground">+ {formatCount(s.events.tests)} test</span>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatCount(s.events.dropped + s.events.duplicates)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </article>
        );
      })}
      {editing && <CapDialog org={org} client={editing} defaultCap={report.defaultCapUsd} onClose={() => setEditing(null)} />}
    </section>
  );
}

function CapDialog({ org, client, defaultCap, onClose }: { org: string; client: UsageReport["clients"][number]; defaultCap: number; onClose: () => void }) {
  const [value, setValue] = useState(String(client.monthlyCapUsd ?? client.capUsd));
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  function save(cap: number | null) {
    startTransition(async () => {
      const result = await setCap(org, client.id, cap);
      if (!result.ok) return setError(result.error);
      toast.success(cap === null ? `${client.name} is back on the default cap.` : `${client.name}'s cap is ${usd(cap)} a month.`);
      onClose();
    });
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{client.implicit ? "Monthly AI cap" : `${client.name}'s monthly AI cap`}</DialogTitle>
          <DialogDescription>
            Runs stop before a call would pass it, until the month ends (UTC). It applies from now on, this month included. Spent so far: {usd(client.spentUsd)}.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const cap = Number(value);
            if (!value.trim() || !Number.isFinite(cap) || cap < 0) return setError("Enter an amount in dollars, such as 50.");
            save(cap);
          }}
          className="flex flex-col gap-4"
        >
          <FormField id="cap" label="Cap (USD per month)" error={error}>
            <Input id="cap" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} className="max-w-40" aria-invalid={error ? true : undefined} autoFocus />
          </FormField>
          <DialogFooter className="sm:justify-between">
            {client.monthlyCapUsd !== null ? (
              <Button type="button" variant="ghost" onClick={() => save(null)} disabled={pending}>
                Use the default ({usd(defaultCap)})
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save cap"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
