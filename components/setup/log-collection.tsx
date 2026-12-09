"use client";

import { useState, useTransition } from "react";
import { CircleCheck, CircleX, Copy, KeyRound, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { newIngestKey, revokeKey, verifyCollector } from "@/app/actions/setup";
import type { IngestKey, VerifyResult } from "@/lib/data/types";
import { formatAgo, formatDate } from "@/lib/format";

// The site's server logs (D20, D23): its ingest keys (a new one shown once,
// with the endpoint it sends to), revoking one, and "Verify installation"
// for the BD widget or @allsight/next. Owners and admins manage keys;
// specialists can verify; everyone else reads.

type Ref = { org: string; host: string };

export const COLLECTORS: Record<string, string> = { "bd-widget": "BD widget", "allsight-next": "@allsight/next" };

function CopyButton({ value, label }: { value: string; label: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() =>
        navigator.clipboard.writeText(value).then(
          () => toast.success(`${label} copied.`),
          () => toast.error("Couldn't copy: select it and copy by hand."),
        )
      }
    >
      <Copy />
      Copy
    </Button>
  );
}

function Shown({ secret, endpoint, onDone }: { secret: string; endpoint: string; onDone: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-3 rounded-md border border-accent-brand/40 bg-accent-brand/5 p-3 text-sm">
      <p className="font-medium">Copy this key now: it is shown only once.</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 rounded border bg-background px-2 py-1 font-mono text-xs break-all">{secret}</code>
        <CopyButton value={secret} label="The key" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Endpoint</span>
        <code className="min-w-0 flex-1 rounded border bg-background px-2 py-1 font-mono text-xs break-all">{endpoint}</code>
        <CopyButton value={endpoint} label="The endpoint" />
      </div>
      <p className="text-xs text-ink-secondary">
        Put them in the collector as <code className="font-mono">ALLSIGHT_KEY</code> and <code className="font-mono">ALLSIGHT_ENDPOINT</code>: the BD widget&apos;s first lines, or the
        Next.js app&apos;s environment. AllSight keeps only a hash, so a lost key can&apos;t be shown again: make a new one and revoke the old.
      </p>
      <Button size="sm" variant="outline" className="self-start" onClick={onDone}>
        I&apos;ve copied it
      </Button>
    </div>
  );
}

export function IngestKeys({ siteRef, keys, endpoint, canManage }: { siteRef: Ref; keys: IngestKey[]; endpoint: string; canManage: boolean }) {
  const [label, setLabel] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<IngestKey | null>(null);
  const [pending, startTransition] = useTransition();

  function create(event: React.FormEvent) {
    event.preventDefault();
    startTransition(async () => {
      const result = await newIngestKey(siteRef, label);
      if (!result.ok) return void toast.error(result.error);
      setShown(result.secret);
      setLabel("");
    });
  }

  function revoke() {
    const key = revoking;
    if (!key) return;
    startTransition(async () => {
      const result = await revokeKey(siteRef, key.id);
      setRevoking(null);
      if (!result.ok) return void toast.error(result.error);
      // The key just shown is no use once revoked: stop offering it.
      if (shown && key.last4 && shown.endsWith(key.last4)) setShown(null);
      toast.success("Key revoked. The collector refuses it within a minute.");
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {shown && <Shown secret={shown} endpoint={endpoint} onDone={() => setShown(null)} />}
      {keys.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Key</TableHead>
              <TableHead>Collector</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Last event</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {keys.map((k) => (
              <TableRow key={k.id} className={k.revokedAt ? "text-muted-foreground" : undefined}>
                <TableCell>
                  <span className="flex flex-col">
                    <span className="font-mono text-xs">{k.prefix ? `${k.prefix}${k.last4}` : "••••"}</span>
                    {k.label && <span className="text-xs text-muted-foreground">{k.label}</span>}
                  </span>
                </TableCell>
                <TableCell className="text-xs">
                  {k.collector ? `${COLLECTORS[k.collector.name] ?? k.collector.name}${k.collector.version ? ` ${k.collector.version}` : ""}` : "—"}
                </TableCell>
                <TableCell className="text-xs">{formatDate(k.createdAt.slice(0, 10), { year: true })}</TableCell>
                <TableCell className="text-xs" suppressHydrationWarning>
                  {k.revokedAt ? `Revoked ${formatDate(k.revokedAt.slice(0, 10), { year: true })}` : k.lastUsedAt ? formatAgo(k.lastUsedAt) : "Never"}
                </TableCell>
                <TableCell className="text-right">
                  {canManage && !k.revokedAt && (
                    <Button size="sm" variant="ghost" onClick={() => setRevoking(k)}>
                      <Trash2 />
                      Revoke
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-sm text-ink-secondary">No key yet. Each site&apos;s collector sends with its own key, which can only send events for this site.</p>
      )}
      {canManage ? (
        <form onSubmit={create} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm">
            <span className="font-medium">
              New key <span className="font-normal text-muted-foreground">(label optional)</span>
            </span>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="BD widget on www" maxLength={100} />
          </label>
          <Button type="submit" disabled={pending}>
            {pending ? <KeyRound /> : <Plus />}
            {pending ? "Creating…" : "Create a key"}
          </Button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">Only the organization&apos;s owners and admins create and revoke keys.</p>
      )}
      <AlertDialog open={!!revoking} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revoking?.prefix ? `${revoking.prefix}${revoking.last4}` : "this key"}?</AlertDialogTitle>
            <AlertDialogDescription>
              The collector refuses it within a minute, so a site still sending with it stops counting until it has a new key. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={revoke} disabled={pending}>
              Revoke the key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      {ok ? <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-status-good" /> : <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-status-critical" />}
      <span>
        <span className="sr-only">{ok ? "Passed: " : "Failed: "}</span>
        {children}
      </span>
    </li>
  );
}

export function VerifyInstallation({ siteRef, collector, canVerify, hasKey }: { siteRef: Ref; collector: string | null; canVerify: boolean; hasKey: boolean }) {
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const order: ("bd-widget" | "allsight-next")[] = collector === "allsight-next" ? ["allsight-next", "bd-widget"] : ["bd-widget", "allsight-next"];

  function run(which: "bd-widget" | "allsight-next") {
    setError(null);
    setResult(null);
    startTransition(async () => {
      const answer = await verifyCollector(siteRef, which);
      if (!answer.ok) return setError(answer.error);
      setResult(answer.result);
    });
  }

  if (!canVerify) return <p className="text-sm text-ink-secondary">Owners, admins and specialists can run the check.</p>;
  if (!hasKey) return <p className="text-sm text-ink-secondary">Create a key and install the collector first.</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {order.map((which, i) => (
          <Button key={which} variant={i === 0 ? "default" : "outline"} size="sm" disabled={pending} onClick={() => run(which)}>
            <ShieldCheck />
            {which === "bd-widget" ? "Verify the BD widget" : "Check @allsight/next"}
          </Button>
        ))}
      </div>
      {pending && <p className="text-sm text-muted-foreground">Asking the site, then waiting a few seconds for its test event…</p>}
      {error && (
        <p role="alert" className="text-sm text-status-serious">
          {error}
        </p>
      )}
      {result && (
        <div aria-live="polite" className="flex flex-col gap-2 rounded-md border p-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            {result.ok ? <CircleCheck aria-hidden className="size-4 text-status-good" /> : <CircleX aria-hidden className="size-4 text-status-serious" />}
            {result.note}
          </p>
          <ul className="flex flex-col gap-1 text-sm">
            {result.widget && (
              <Check ok={result.widget.reachable}>
                {result.widget.reachable
                  ? `The widget answered${result.widget.name ? `: ${result.widget.name}` : ""}${result.widget.version ? ` ${result.widget.version}` : ""}.`
                  : (result.widget.error ?? "The widget didn't answer.")}
              </Check>
            )}
            {result.widget &&
              Object.entries(result.widget.checks).map(([name, ok]) => (
                <Check key={name} ok={ok}>
                  <code className="font-mono text-xs">{name}</code>
                </Check>
              ))}
            {/* @allsight/next has no test to request: the note already says when none has arrived. */}
            {(result.test.requested || (result.collector === "allsight-next" && result.test.arrived)) && (
              <Check ok={result.test.arrived}>
                {result.test.arrived
                  ? `Test event arrived${result.test.arrivedAt ? ` ${formatAgo(result.test.arrivedAt)}` : ""}.`
                  : (result.test.error ?? (result.collector === "allsight-next" ? "No test event yet: start the app once with ALLSIGHT_VERIFY=1." : "The test event hasn't arrived yet."))}
              </Check>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
