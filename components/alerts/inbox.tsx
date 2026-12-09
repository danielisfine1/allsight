"use client";

import { useTransition } from "react";
import Link from "next/link";
import { Check, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { markRead } from "@/app/actions/alerts";
import { ProvenanceGlyph } from "@/components/metrics/provenance";
import { Button, buttonVariants } from "@/components/ui/button";
import { PROVENANCE } from "@/lib/data/catalog";
import type { Alert } from "@/lib/data/types";
import { formatAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SEVERITY, SeverityIcon } from "./severity";

// The alerts inbox's list (04 B4): each alert with its site, its evidence,
// when it was first and last seen or resolved, the actions that fix it (links
// into the site) and "Mark as read". Read marks are the user's own.

const at = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });

export function MarkAllRead({ org, disabled }: { org: string; disabled: boolean }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled || pending}
      onClick={() =>
        startTransition(async () => {
          const result = await markRead(org, { all: true });
          if (!result.ok) return void toast.error(result.error);
          toast.success(result.marked ? `${result.marked} marked as read.` : "Nothing left to mark.");
        })
      }
    >
      <CheckCheck />
      Mark all as read
    </Button>
  );
}

function MarkOne({ org, id }: { org: string; id: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="xs"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await markRead(org, { alertIds: [id] });
          if (!result.ok) toast.error(result.error);
        })
      }
    >
      <Check />
      Mark as read
    </Button>
  );
}

export function AlertList({ org, alerts }: { org: string; alerts: Alert[] }) {
  return (
    <ul className="flex flex-col divide-y rounded-lg border bg-card">
      {alerts.map((alert) => {
        const base = `/${org}/${alert.host}`;
        const open = !alert.resolvedAt;
        const unread = open && !alert.read;
        return (
          <li key={alert.id} className={cn("flex gap-3 px-4 py-3", !open && "bg-muted/30")}>
            <SeverityIcon severity={alert.severity} className={cn("mt-0.5", !open && "opacity-50")} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <p className={cn("text-sm", unread ? "font-semibold" : "font-medium")}>
                  <span className="sr-only">
                    {SEVERITY[alert.severity].label}
                    {open ? "" : ", resolved"}
                    {unread ? ", unread" : ""}:{" "}
                  </span>
                  {alert.title}
                </p>
                {unread && (
                  <span aria-hidden className="rounded-sm bg-accent-brand/10 px-1 text-[0.6875rem] font-medium text-accent-brand">
                    New
                  </span>
                )}
                {!open && <span className="text-xs text-muted-foreground">Resolved</span>}
              </div>
              <Link href={base} className="w-fit text-xs font-medium text-muted-foreground hover:text-foreground hover:underline hover:underline-offset-4">
                {alert.host}
              </Link>
              <p className="flex gap-1.5 text-sm text-muted-foreground">
                <ProvenanceGlyph provenance={alert.provenance} className="mt-[3px] size-3" />
                <span className="sr-only">{PROVENANCE[alert.provenance].label}: </span>
                {alert.evidence}
              </p>
              <p className="text-xs text-muted-foreground" suppressHydrationWarning>
                <span title={at(alert.firstSeenAt)}>First seen {formatAgo(alert.firstSeenAt)}</span>
                {" · "}
                {open ? (
                  <span title={at(alert.lastSeenAt)}>still there {formatAgo(alert.lastSeenAt)}</span>
                ) : (
                  <span title={at(alert.resolvedAt!)}>resolved {formatAgo(alert.resolvedAt!)}</span>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {open &&
                  alert.actions.map((a) => (
                    <Link key={a.label} href={`${base}/${a.section}`} className={buttonVariants({ variant: "outline", size: "xs" })}>
                      {a.label}
                    </Link>
                  ))}
                {unread && <MarkOne org={org} id={alert.id} />}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
