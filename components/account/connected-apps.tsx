"use client";

import { useState, useTransition } from "react";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/empty-state";
import { disconnectApp } from "@/app/actions/oauth";
import type { ConnectedApp } from "@/lib/oauth";
import { formatAgo, formatDate } from "@/lib/format";

// Apps connected by OAuth (claude.ai, Claude Desktop, ChatGPT…): each acts
// as the signed-in user until disconnected here.
export function ConnectedApps({ apps, mcpUrl }: { apps: ConnectedApp[]; mcpUrl: string }) {
  const [target, setTarget] = useState<ConnectedApp | null>(null);
  const [pending, startTransition] = useTransition();

  function disconnect() {
    if (!target) return;
    const app = target;
    startTransition(async () => {
      const result = await disconnectApp(app.id);
      setTarget(null);
      if (!result.ok) return void toast.error(result.error);
      toast.success(`${app.appName} disconnected.`);
    });
  }

  return (
    <section aria-labelledby="connected-apps" className="flex flex-col gap-3">
      <h2 id="connected-apps" className="text-md font-semibold">
        Connected apps
      </h2>
      <p className="max-w-[72ch] text-sm text-ink-secondary">
        In claude.ai or Claude Desktop (Settings → Connectors → Add custom connector) or ChatGPT (Settings → Apps &amp; Connectors → Create), add <span className="font-mono text-foreground">{mcpUrl}</span>. You&apos;ll sign in
        here and choose what it may do; no token to copy.
      </p>
      {apps.length === 0 ? (
        <EmptyState variant="blank" size="sm">
          No apps connected.
        </EmptyState>
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>App</TableHead>
                <TableHead>Access</TableHead>
                <TableHead>Connected</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {apps.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">{a.appName}</TableCell>
                  <TableCell>{a.readOnly ? "Read only" : "Read and log decisions"}</TableCell>
                  <TableCell>{formatDate(a.createdAt.slice(0, 10), { year: true })}</TableCell>
                  <TableCell>{a.lastUsedAt ? formatAgo(a.lastUsedAt) : "Never"}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => setTarget(a)}>
                      Disconnect
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <AlertDialog open={!!target} onOpenChange={(open) => !open && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {target?.appName}?</AlertDialogTitle>
            <AlertDialogDescription>It loses access straight away. To use it again, connect it again from the app.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={disconnect} disabled={pending}>
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
