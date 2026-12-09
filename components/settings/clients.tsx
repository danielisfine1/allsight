"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Plus } from "lucide-react";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/empty-state";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { archiveClientAction, clientAccess, moveSiteAction, newClient, renameClientAction } from "@/app/actions/admin";
import type { ClientAdmin, ClientsAdmin } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import { ROLE_LABELS } from "./roles";

// Clients (uiux 04 B2; D2, D12): each client with its websites and who sees
// it. Owners and admins add, rename and archive clients, move a website that
// has no data yet to another client, and give listed staff or a client's own
// viewers access to more clients.

const VIA: Record<ClientAdmin["access"][number]["via"], string> = {
  all_clients: "every client",
  listed: "listed",
  client_viewer: "client's own login",
};

export function Clients({ org, data }: { org: string; data: ClientsAdmin }) {
  const live = data.clients.filter((c) => !c.archivedAt);
  const archived = data.clients.filter((c) => c.archivedAt);
  return (
    <div className="flex flex-col gap-4">
      {data.canManage && <AddClient org={org} />}
      {data.canManage && live.length > 0 && (
        <p className="text-sm text-ink-secondary">
          Owners, admins and staff on every client see each client already; staff limited to some clients, and clients&apos; own logins, are given access here. To add a client&apos;s own login, invite them as a client viewer on{" "}
          <Link href={`/${org}/settings/members`} className="text-foreground underline underline-offset-4">
            Members
          </Link>
          .
        </p>
      )}
      {live.length === 0 ? (
        <EmptyState variant="blank">No clients yet. Add your first one above, then add its websites from the portfolio.</EmptyState>
      ) : (
        live.map((c) => <ClientCard key={c.id} org={org} client={c} data={data} others={live.filter((o) => o.id !== c.id)} />)
      )}
      {archived.length > 0 && <Archived org={org} clients={archived} canManage={data.canManage} />}
    </div>
  );
}

function AddClient({ org }: { org: string }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          const result = await newClient(org, name);
          if (!result.ok) return setError(result.fields?.name ?? result.error);
          setError(undefined);
          toast.success(`${name.trim()} added.`);
          setName("");
        });
      }}
      noValidate
      className="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4"
    >
      <FormField id="client-name" label="Add a client" error={error} description="The business whose websites you look after. Its data stays apart from every other client's." className="min-w-64 flex-1">
        <Input id="client-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Bakery & Co." maxLength={200} aria-invalid={error ? true : undefined} />
      </FormField>
      <Button type="submit" disabled={pending}>
        <Plus />
        {pending ? "Adding…" : "Add client"}
      </Button>
    </form>
  );
}

function ClientCard({ org, client, data, others }: { org: string; client: ClientAdmin; data: ClientsAdmin; others: ClientAdmin[] }) {
  const [renaming, setRenaming] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [pending, startTransition] = useTransition();
  const holders = new Set(client.access.map((a) => a.userId));
  // Who can be given this client: staff limited to listed clients, and other clients' own viewers.
  const candidates = data.members.filter((m) => !holders.has(m.userId) && (m.clientScope === "listed" || m.role === "client_viewer"));
  const [grantee, setGrantee] = useState("");

  function access(memberUserId: string, grant: boolean, name: string) {
    startTransition(async () => {
      const result = await clientAccess(org, client.id, memberUserId, grant);
      if (!result.ok) return void toast.error(result.error);
      toast.success(grant ? `${name} can see ${client.name} now.` : `${name} no longer sees ${client.name}.`);
      setGrantee("");
    });
  }

  function move(siteId: string, host: string, clientId: string) {
    const target = others.find((o) => o.id === clientId);
    startTransition(async () => {
      const result = await moveSiteAction(org, siteId, clientId);
      if (!result.ok) return void toast.error(result.error);
      toast.success(`${host} now belongs to ${target?.name ?? "the other client"}.`);
    });
  }

  return (
    <article aria-labelledby={`client-${client.id}`} className="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-col">
          <h2 id={`client-${client.id}`} className="text-md font-semibold">
            {client.name}
          </h2>
          <p className="text-xs text-muted-foreground">Added {formatDate(client.createdAt.slice(0, 10), { year: true })}</p>
        </div>
        {data.canManage && (
          <div className="flex gap-1">
            <Button variant="ghost" size="sm" onClick={() => setRenaming(true)}>
              Rename
            </Button>
            {!client.implicit && (
              <Button variant="ghost" size="sm" onClick={() => setArchiving(true)}>
                Archive
              </Button>
            )}
          </div>
        )}
      </header>

      <section aria-label={`${client.name}'s websites`} className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Websites</h3>
        {client.sites.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            None yet.{" "}
            {data.canManage && (
              <Link href={`/${org}/new-site`} className="text-foreground underline underline-offset-4">
                Add a website
              </Link>
            )}
          </p>
        ) : (
          <ul className="flex flex-col divide-y rounded-md border">
            {client.sites.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <Link href={`/${org}/${s.primaryHost}`} className="font-medium hover:underline">
                  {s.primaryHost}
                </Link>
                {data.canManage &&
                  (s.hasData ? (
                    <span className="text-xs text-muted-foreground">Has data: moving it to another client isn&apos;t possible yet</span>
                  ) : others.length ? (
                    <SimpleSelect
                      value=""
                      placeholder="Move to…"
                      options={others.map((o) => ({ value: o.id, label: o.name }))}
                      onChange={(id) => move(s.id, s.primaryHost, id)}
                      label={`Move ${s.primaryHost} to another client`}
                      size="sm"
                      className="w-48"
                    />
                  ) : null)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={`Who sees ${client.name}`} className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Who sees it</h3>
        <ul className="flex flex-col gap-1 text-sm">
          {client.access.map((a) => (
            <li key={`${a.userId}-${a.via}`} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-medium">{a.name}</span> <span className="text-muted-foreground">{a.email}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {ROLE_LABELS[a.role]}, {VIA[a.via]}
                </span>
              </span>
              {data.canManage && a.via !== "all_clients" && (
                <Button variant="ghost" size="sm" onClick={() => access(a.userId, false, a.name)} disabled={pending}>
                  Take away
                </Button>
              )}
            </li>
          ))}
        </ul>
        {data.canManage && candidates.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <SimpleSelect
              value={grantee}
              placeholder="Give someone access…"
              options={candidates.map((m) => ({ value: m.userId, label: `${m.name} (${ROLE_LABELS[m.role].toLowerCase()})` }))}
              onChange={setGrantee}
              label={`Give someone access to ${client.name}`}
              size="sm"
              className="w-72"
            />
            <Button size="sm" variant="outline" disabled={!grantee || pending} onClick={() => access(grantee, true, candidates.find((m) => m.userId === grantee)?.name ?? "They")}>
              Give access
            </Button>
          </div>
        )}
      </section>

      {renaming && <RenameDialog org={org} client={client} onClose={() => setRenaming(false)} />}
      <AlertDialog open={archiving} onOpenChange={setArchiving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {client.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {client.sites.length
                ? `It still has ${client.sites.length === 1 ? "a website" : `${client.sites.length} websites`}: a client can be archived once it has none.`
                : "It disappears from the switcher and the lists. Nothing is deleted: you can restore it from the bottom of this page."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Keep it</AlertDialogCancel>
            {!client.sites.length && (
              <AlertDialogAction
                onClick={() =>
                  startTransition(async () => {
                    const result = await archiveClientAction(org, client.id, true);
                    setArchiving(false);
                    if (!result.ok) return void toast.error(result.error);
                    toast.success(`${client.name} archived.`);
                  })
                }
                disabled={pending}
              >
                Archive
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}

function RenameDialog({ org, client, onClose }: { org: string; client: ClientAdmin; onClose: () => void }) {
  const [name, setName] = useState(client.name);
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename {client.name}</DialogTitle>
          <DialogDescription>The name shows in the switcher, the lists and reports. Links don&apos;t change.</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              const result = await renameClientAction(org, client.id, name);
              if (!result.ok) return setError(result.error);
              toast.success("Renamed.");
              onClose();
            });
          }}
          className="flex flex-col gap-4"
        >
          <FormField id="rename" label="Name" error={error}>
            <Input id="rename" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus aria-invalid={error ? true : undefined} />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Archived({ org, clients, canManage }: { org: string; clients: ClientAdmin[]; canManage: boolean }) {
  const [pending, startTransition] = useTransition();
  return (
    <section aria-labelledby="archived-title" className="flex flex-col gap-2">
      <h2 id="archived-title" className="text-md font-semibold">
        Archived
      </h2>
      <ul className="flex flex-col divide-y rounded-lg border bg-card">
        {clients.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm text-muted-foreground">
            <span>
              {c.name} · archived {formatDate(c.archivedAt!.slice(0, 10), { year: true })}
            </span>
            {canManage && (
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const result = await archiveClientAction(org, c.id, false);
                    if (!result.ok) return void toast.error(result.error);
                    toast.success(`${c.name} restored.`);
                  })
                }
              >
                Restore
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
