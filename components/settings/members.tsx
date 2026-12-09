"use client";

import { useState, useTransition } from "react";
import { Copy, MailCheck, TriangleAlert, UserPlus } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/empty-state";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { changeRole, invite, removeFromOrganization, revokeInvite } from "@/app/actions/admin";
import type { ClientRef, Invitation, InvitationCreated, Member, MemberList, OrgRole, Role } from "@/lib/data/types";
import { formatAgo, formatDate } from "@/lib/format";
import { ClientPicker } from "./client-picker";
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "./roles";

// Members (uiux 04 B6): invite by email with a role and, for specialists,
// viewers and client viewers, the clients they see; the people in the
// organization and their roles; pending invitations, revoke. Without a
// mailer the new invitation's link is shown here, once, to copy.

const STAFF: OrgRole[] = ["owner", "admin", "specialist", "viewer"];

async function copy(text: string, what: string) {
  await navigator.clipboard.writeText(text);
  toast.success(`${what} copied.`);
}

function scopeText(scope: "all" | "listed", clients: ClientRef[]) {
  if (scope === "all") return "All clients";
  return clients.length ? clients.map((c) => c.name).join(", ") : "No clients yet";
}

export function Members({ org, data }: { org: string; data: MemberList }) {
  const [created, setCreated] = useState<InvitationCreated | null>(null);
  return (
    <div className="flex flex-col gap-6">
      {data.canManage && (created ? <NewInvitation created={created} onDone={() => setCreated(null)} /> : <InviteForm org={org} data={data} onCreated={setCreated} />)}
      <MemberTable org={org} data={data} />
      {data.clientViewers.length > 0 && <ClientViewers org={org} data={data} />}
      <Invitations org={org} data={data} />
      <RoleGuide managesClients={data.managesClients} />
    </div>
  );
}

function InviteForm({ org, data, onCreated }: { org: string; data: MemberList; onCreated: (c: InvitationCreated) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("specialist");
  const [limit, setLimit] = useState(false);
  const [clientIds, setClientIds] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const roles: Role[] = [...(data.canManageOwners ? (["owner"] as Role[]) : []), "admin", "specialist", "viewer", ...(data.managesClients ? (["client_viewer"] as Role[]) : [])];
  const scoped = data.managesClients && (role === "client_viewer" || ((role === "specialist" || role === "viewer") && limit));

  function submit(event: React.FormEvent) {
    event.preventDefault();
    startTransition(async () => {
      const result = await invite(org, { email, role, clientIds: scoped ? clientIds : [] });
      if (!result.ok) {
        setErrors(result.fields ?? {});
        if (!result.fields) toast.error(result.error);
        return;
      }
      setErrors({});
      setEmail("");
      setClientIds([]);
      onCreated(result);
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 rounded-lg border bg-card p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-md font-semibold">Invite someone</h2>
        <p className="text-sm text-ink-secondary">
          {data.mailer ? "They get an email with a link to join; it works for 7 days." : "You get a link to send them yourself; it works for 7 days."}
        </p>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <FormField id="invite-email" label="Email" error={errors.email} className="min-w-64 flex-1">
          <Input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ana@example.com" autoComplete="off" aria-invalid={errors.email ? true : undefined} />
        </FormField>
        <FormField id="invite-role" label="Role" description={ROLE_DESCRIPTIONS[role]} className="w-72">
          <SimpleSelect id="invite-role" value={role} options={roles.map((r) => ({ value: r, label: ROLE_LABELS[r] }))} onChange={setRole} />
        </FormField>
      </div>
      {data.managesClients && (role === "specialist" || role === "viewer") && (
        <RadioGroup value={limit ? "listed" : "all"} onValueChange={(v) => setLimit(v === "listed")} aria-label="Which clients">
          <label className="flex items-center gap-2 text-sm">
            <RadioGroupItem value="all" />
            Every client, including ones added later
          </label>
          <label className="flex items-center gap-2 text-sm">
            <RadioGroupItem value="listed" />
            Only the clients I pick
          </label>
        </RadioGroup>
      )}
      {scoped && (
        <FormField id="invite-clients" label="Clients they see" error={errors.clientIds}>
          <ClientPicker id="invite-clients" clients={data.clients} value={clientIds} onChange={setClientIds} invalid={!!errors.clientIds} />
        </FormField>
      )}
      <div>
        <Button type="submit" disabled={pending}>
          <UserPlus />
          {pending ? "Inviting…" : "Invite"}
        </Button>
      </div>
    </form>
  );
}

function NewInvitation({ created, onDone }: { created: InvitationCreated; onDone: () => void }) {
  return (
    <section aria-labelledby="new-invite" className="flex flex-col gap-3 rounded-lg border border-status-warning/40 bg-card p-5">
      <h2 id="new-invite" className="text-md font-semibold">
        {created.invitation.email} is invited as {ROLE_LABELS[created.invitation.role].toLowerCase()}
      </h2>
      {created.emailed ? (
        <p className="flex items-start gap-2 text-sm">
          <MailCheck aria-hidden className="mt-0.5 size-4 text-status-good" />
          We&apos;re emailing them the link. You can also send it yourself:
        </p>
      ) : (
        <p className="flex items-start gap-2 text-sm">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 text-status-warning" />
          Email isn&apos;t set up on this AllSight, so send them this link yourself. Copy it now: it isn&apos;t shown again (invite them again for a new one).
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/40 px-3 py-2 font-mono text-sm">{created.link}</code>
        <Button variant="outline" onClick={() => copy(created.link, "Invitation link")}>
          <Copy />
          Copy link
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Anyone with the link can see who invited them; only {created.invitation.email} can accept it.</p>
      <div>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </section>
  );
}

function MemberTable({ org, data }: { org: string; data: MemberList }) {
  const [editing, setEditing] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);
  return (
    <section aria-labelledby="members-title" className="flex flex-col gap-3">
      <h2 id="members-title" className="text-md font-semibold">
        People in the organization
      </h2>
      <div className="rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Role</TableHead>
              {data.managesClients && <TableHead>Clients</TableHead>}
              <TableHead>Joined</TableHead>
              {data.canManage && (
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.members.map((m) => {
              const touchable = data.canManage && (m.role !== "owner" || data.canManageOwners);
              return (
                <TableRow key={m.userId}>
                  <TableCell>
                    <span className="font-medium">{m.name}</span>
                    {m.isYou && <span className="text-muted-foreground"> (you)</span>}
                    <span className="block text-xs text-muted-foreground">{m.email}</span>
                  </TableCell>
                  <TableCell>{ROLE_LABELS[m.role]}</TableCell>
                  {data.managesClients && <TableCell className="max-w-64 truncate">{scopeText(m.clientScope, m.clients)}</TableCell>}
                  <TableCell>{formatDate(m.joinedAt.slice(0, 10), { year: true })}</TableCell>
                  {data.canManage && (
                    <TableCell className="text-right whitespace-nowrap">
                      {touchable && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => setEditing(m)}>
                            Change role
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setRemoving({ userId: m.userId, name: m.name })}>
                            Remove
                          </Button>
                        </>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {editing && <RoleDialog org={org} data={data} member={editing} onClose={() => setEditing(null)} />}
      <RemoveDialog org={org} target={removing} onClose={() => setRemoving(null)} />
    </section>
  );
}

function RoleDialog({ org, data, member, onClose }: { org: string; data: MemberList; member: Member; onClose: () => void }) {
  const [role, setRole] = useState<OrgRole>(member.role);
  const [limit, setLimit] = useState(member.clientScope === "listed");
  const [clientIds, setClientIds] = useState(member.clients.map((c) => c.id));
  const [pending, startTransition] = useTransition();
  const roles = STAFF.filter((r) => r !== "owner" || data.canManageOwners);
  const scoped = data.managesClients && (role === "specialist" || role === "viewer") && limit;

  function save() {
    if (scoped && !clientIds.length) return void toast.error("Pick at least one client, or choose every client.");
    startTransition(async () => {
      const result = await changeRole(org, member.userId, role, scoped ? clientIds : []);
      if (!result.ok) return void toast.error(result.error);
      toast.success(`${member.name} is now ${ROLE_LABELS[role].toLowerCase()}.`);
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{member.name}&apos;s role</DialogTitle>
          <DialogDescription>{member.email}</DialogDescription>
        </DialogHeader>
        <FormField id="member-role" label="Role" description={ROLE_DESCRIPTIONS[role]}>
          <SimpleSelect id="member-role" value={role} options={roles.map((r) => ({ value: r, label: ROLE_LABELS[r] }))} onChange={setRole} />
        </FormField>
        {data.managesClients && (role === "specialist" || role === "viewer") && (
          <div className="flex flex-col gap-3">
            <RadioGroup value={limit ? "listed" : "all"} onValueChange={(v) => setLimit(v === "listed")} aria-label="Which clients">
              <label className="flex items-center gap-2 text-sm">
                <RadioGroupItem value="all" />
                Every client
              </label>
              <label className="flex items-center gap-2 text-sm">
                <RadioGroupItem value="listed" />
                Only these clients
              </label>
            </RadioGroup>
            {limit && <ClientPicker id="member-clients" clients={data.clients} value={clientIds} onChange={setClientIds} />}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemoveDialog({ org, target, onClose }: { org: string; target: { userId: string; name: string } | null; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  function remove() {
    if (!target) return;
    startTransition(async () => {
      const result = await removeFromOrganization(org, target.userId);
      onClose();
      if (!result.ok) return void toast.error(result.error);
      toast.success(`${target.name} no longer has access.`);
    });
  }
  return (
    <AlertDialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {target?.name}?</AlertDialogTitle>
          <AlertDialogDescription>They lose access to this organization and its clients straight away. What they logged (decisions, prompts) stays. You can invite them again later.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>Keep them</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={remove} disabled={pending}>
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ClientViewers({ org, data }: { org: string; data: MemberList }) {
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);
  return (
    <section aria-labelledby="viewers-title" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="viewers-title" className="text-md font-semibold">
          Client viewers
        </h2>
        <p className="text-sm text-ink-secondary">Your clients&apos; own logins: they read their websites only. Give them more clients on Clients.</p>
      </div>
      <div className="rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Clients they see</TableHead>
              {data.canManage && (
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.clientViewers.map((v) => (
              <TableRow key={v.userId}>
                <TableCell>
                  <span className="font-medium">{v.name}</span>
                  <span className="block text-xs text-muted-foreground">{v.email}</span>
                </TableCell>
                <TableCell>{v.clients.map((c) => c.name).join(", ")}</TableCell>
                {data.canManage && (
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => setRemoving({ userId: v.userId, name: v.name })}>
                      Remove
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <RemoveDialog org={org} target={removing} onClose={() => setRemoving(null)} />
    </section>
  );
}

const STATUS: Record<Invitation["status"], string> = { pending: "Pending", accepted: "Accepted", revoked: "Revoked", expired: "Expired" };

function Invitations({ org, data }: { org: string; data: MemberList }) {
  const [pending, startTransition] = useTransition();
  function revoke(invitation: Invitation) {
    startTransition(async () => {
      const result = await revokeInvite(org, invitation.id);
      if (!result.ok) return void toast.error(result.error);
      toast.success(`The invitation to ${invitation.email} no longer works.`);
    });
  }
  return (
    <section aria-labelledby="invitations-title" className="flex flex-col gap-3">
      <h2 id="invitations-title" className="text-md font-semibold">
        Invitations
      </h2>
      {data.invitations.length === 0 ? (
        <EmptyState variant="blank" size="sm">
          No invitations in the last 30 days.
        </EmptyState>
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Invited</TableHead>
                {data.canManage && (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.invitations.map((i) => (
                <TableRow key={i.id} className={i.status === "pending" ? undefined : "text-muted-foreground"}>
                  <TableCell>{i.email}</TableCell>
                  <TableCell>
                    {ROLE_LABELS[i.role]}
                    {data.managesClients && <span className="block text-xs text-muted-foreground">{scopeText(i.clientScope, i.clients)}</span>}
                  </TableCell>
                  <TableCell>
                    <Badge variant={i.status === "pending" ? "secondary" : "outline"}>{STATUS[i.status]}</Badge>
                    {i.status === "pending" && (
                      <span className="block text-xs text-muted-foreground" suppressHydrationWarning>
                        {i.emailedAt ? "Emailed" : data.mailer ? "Email queued" : "Link copied"} · until {formatDate(i.expiresAt.slice(0, 10))}
                      </span>
                    )}
                  </TableCell>
                  <TableCell suppressHydrationWarning>
                    {formatAgo(i.createdAt)}
                    {i.invitedBy && <span className="block text-xs text-muted-foreground">by {i.invitedBy}</span>}
                  </TableCell>
                  {data.canManage && (
                    <TableCell className="text-right">
                      {i.status === "pending" && (
                        <Button variant="ghost" size="sm" onClick={() => revoke(i)} disabled={pending}>
                          Revoke
                        </Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {data.canManage && <p className="text-xs text-muted-foreground">To resend, invite the same address again: the old link stops working.</p>}
    </section>
  );
}

function RoleGuide({ managesClients }: { managesClients: boolean }) {
  const roles: Role[] = ["owner", "admin", "specialist", "viewer", ...(managesClients ? (["client_viewer"] as Role[]) : [])];
  return (
    <section aria-labelledby="roles-title" className="flex flex-col gap-2 rounded-lg border bg-card p-4">
      <h2 id="roles-title" className="text-md font-medium">
        What each role can do
      </h2>
      <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
        {roles.map((r) => (
          <div key={r} className="contents">
            <dt className="font-medium">{ROLE_LABELS[r]}</dt>
            <dd className="text-ink-secondary">{ROLE_DESCRIPTIONS[r]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
