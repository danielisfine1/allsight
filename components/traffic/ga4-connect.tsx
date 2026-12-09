"use client";

import { useState, useTransition } from "react";
import { RefreshCw, Unplug } from "lucide-react";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { connectGa4, disconnectGa4Action, pickGa4Property, syncGa4 } from "@/app/actions/traffic";
import type { Ga4PropertyOption } from "@/lib/data/types";

// Connecting GA4 (04 D2; backend 05 §1.2): "Sign in with Google" sends the
// browser to Google's consent screen (read-only Analytics access); back on
// the GA4 page, the account's properties to pick from; once connected, sync
// now, pick another property, disconnect. Owners and admins connect;
// specialists also sync.

type Ref = { org: string; host: string };

/** The Google sign-in button: the server makes the consent URL and the browser goes there. */
export function ConnectGoogle({ siteRef, label = "Sign in with Google", variant = "default" }: { siteRef: Ref; label?: string; variant?: "default" | "outline" }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant={variant}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await connectGa4(siteRef);
          // Success leaves the page for Google; only a refusal comes back.
          if (result && !result.ok) toast.error(result.error);
        })
      }
    >
      <GoogleMark />
      {pending ? "Opening Google…" : label}
    </Button>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden viewBox="0 0 18 18" className="size-4">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.83.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}

/** The account's GA4 properties; the one that looks like the site's first. */
export function PropertyPicker({ siteRef, grantId, properties, current }: { siteRef: Ref; grantId: string; properties: Ga4PropertyOption[]; current: string | null }) {
  const [value, setValue] = useState<string>(current ?? properties.find((p) => p.suggested)?.propertyId ?? properties[0]?.propertyId ?? "");
  const [pending, startTransition] = useTransition();
  const accounts = [...new Set(properties.map((p) => p.accountName))];

  function submit(event: React.FormEvent) {
    event.preventDefault();
    startTransition(async () => {
      const result = await pickGa4Property(siteRef, grantId, value);
      if (result && !result.ok) toast.error(result.error);
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <RadioGroup value={value} onValueChange={(v) => setValue(v as string)} aria-label="GA4 property">
        {accounts.map((account) => (
          <fieldset key={account} className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">{account || "Account"}</legend>
            {properties
              .filter((p) => p.accountName === account)
              .map((p) => (
                <label key={p.propertyId} className="flex items-start gap-2 rounded-md border p-2.5 text-sm has-[[data-checked]]:border-accent-brand">
                  <RadioGroupItem value={p.propertyId} className="mt-0.5" />
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">
                      {p.name}
                      {p.suggested && <span className="ml-2 rounded border px-1.5 text-xs font-normal text-muted-foreground">Looks like this site</span>}
                      {p.propertyId === current && <span className="ml-2 rounded border px-1.5 text-xs font-normal text-muted-foreground">Connected</span>}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">{p.propertyId}</span>
                  </span>
                </label>
              ))}
          </fieldset>
        ))}
      </RadioGroup>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={pending || !value}>
          {pending ? "Checking the property…" : value === current ? "Keep this property" : "Connect this property"}
        </Button>
        <p className="text-xs text-muted-foreground">AllSight checks it can read the property, then imports its history in the background.</p>
      </div>
    </form>
  );
}

/** Sync now and disconnect, for a connected property. */
export function Ga4Manage({ siteRef, canManage, canSync }: { siteRef: Ref; canManage: boolean; canSync: boolean }) {
  const [pending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState(false);

  function sync() {
    startTransition(async () => {
      const result = await syncGa4(siteRef);
      if (!result.ok) return void toast.error(result.error);
      toast.success(result.queued ? "Queued: the last 15 days are read again in a minute or two." : "A sync ran or is queued already; it finishes on its own.");
    });
  }

  function disconnect() {
    startTransition(async () => {
      const result = await disconnectGa4Action(siteRef);
      setConfirm(false);
      if (!result.ok) return void toast.error(result.error);
      toast.success("Disconnected. The imported history stays; AllSight's access token for the account is deleted.");
    });
  }

  if (!canManage && !canSync) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {canSync && (
        <Button size="sm" variant="outline" onClick={sync} disabled={pending}>
          <RefreshCw />
          Sync now
        </Button>
      )}
      {canManage && (
        <Button size="sm" variant="ghost" onClick={() => setConfirm(true)} disabled={pending}>
          <Unplug />
          Disconnect
        </Button>
      )}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect Google Analytics?</AlertDialogTitle>
            <AlertDialogDescription>
              AllSight stops reading the property. The history it imported stays on Traffic, marked as ending today. If no other site uses the same Google account, AllSight deletes its
              access and asks Google to revoke it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={disconnect} disabled={pending}>
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
