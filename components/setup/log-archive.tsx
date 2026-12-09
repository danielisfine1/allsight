"use client";

import { useState, useTransition } from "react";
import { CircleCheck, Eye, EyeOff, FolderSearch, RefreshCw, Unplug } from "lucide-react";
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
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { checkLogArchive, connectLogArchive, disconnectLogArchive, type ArchiveForm } from "@/app/actions/logs";
import type { ArchiveConnection, ArchiveConnectResult } from "@/lib/data/types";

// Connecting a BD site's cPanel log archive (D20, D23; README "A cPanel FTP
// account for the archives"): how to make an FTP account that reads only
// logs/, the form, and what the server found when it signed in. With a
// connection: check it again now, change the account (the same account with
// a new password fixes a refused sign-in; another account replaces it) or
// disconnect. Owners and admins manage it; everyone else reads.

type Ref = { org: string; host: string };
type Tls = ArchiveConnection["ftp"]["tls"];

const TLS: { value: Tls; label: string }[] = [
  { value: "explicit", label: "FTPS, explicit (AUTH TLS): recommended" },
  { value: "implicit", label: "FTPS, implicit (port 990)" },
  { value: "none", label: "Plain FTP: not encrypted" },
];

/** What to do about a connection in a bad state, under its note. */
const FIX: Partial<Record<ArchiveConnection["status"], string>> = {
  reauth_required: "The FTP server refused the stored sign-in. If the password changed in cPanel, enter the new one under Change the account.",
  token_expired: "The FTP server refused the stored sign-in. If the password changed in cPanel, enter the new one under Change the account.",
  provider_error: "Check the FTP server's name and port, and that the account still exists in cPanel → FTP Accounts, then check again.",
};

export function ArchiveGuide({ host }: { host: string }) {
  const domain = host.replace(/^www\./, "");
  return (
    <ol className="flex flex-col gap-2 text-sm">
      <li>
        <span className="font-medium">1. In cPanel, open Files → FTP Accounts → Add FTP Account.</span> Log in <code className="font-mono text-xs">allsight</code>, a long
        generated password, and set <span className="font-medium">Directory</span> to <code className="font-mono text-xs">logs</code> (cPanel suggests{" "}
        <code className="font-mono text-xs">public_html/allsight</code>: replace it). The account then reads only the access-log archives, never the site&apos;s files, keys or
        sessions, which the main FTP login can.
      </li>
      <li>
        <span className="font-medium">2. Enter it below.</span> The user name is <code className="font-mono text-xs">allsight@{domain}</code>. Use the FTP server&apos;s own name if
        its certificate doesn&apos;t match the site&apos;s (cPanel&apos;s FTP often serves the server&apos;s, such as <code className="font-mono text-xs">dirapp79.directorysecure.com</code>
        ).
      </li>
      <li>
        <span className="font-medium">3. AllSight signs in, finds this month&apos;s and last month&apos;s</span>{" "}
        <code className="font-mono text-xs">{host}-ssl_log-…gz</code> and pulls them daily. Only AI crawler and AI-referral lines are kept; other visitors&apos; lines are counted and
        dropped. If the host doesn&apos;t allow accounts outside <code className="font-mono text-xs">public_html</code>, the main FTP login with directory{" "}
        <code className="font-mono text-xs">logs</code> works: replace it when you can.
      </li>
    </ol>
  );
}

function ConnectForm({
  siteRef,
  host,
  current,
  onDone,
}: {
  siteRef: Ref;
  host: string;
  current: ArchiveConnection | null;
  onDone: (result: ArchiveConnectResult) => void;
}) {
  const [form, setForm] = useState<ArchiveForm>({
    host: current?.ftp.host ?? `ftp.${host.replace(/^www\./, "")}`,
    port: String(current?.ftp.port ?? 21),
    tls: current?.ftp.tls ?? "explicit",
    user: current?.ftp.user ?? "",
    password: "",
    directory: current?.ftp.directory && current.ftp.directory !== "logs" && current.ftp.directory !== "." ? current.ftp.directory : "",
  });
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const set = <K extends keyof ArchiveForm>(key: K, value: ArchiveForm[K]) => {
    setForm((f) => {
      const next = { ...f, [key]: value };
      // The port follows the TLS mode until someone types one.
      if (key === "tls" && (f.port === "21" || f.port === "990")) next.port = value === "implicit" ? "990" : "21";
      return next;
    });
    setErrors((e) => ({ ...e, [key]: "" }));
    setError(null);
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    startTransition(async () => {
      const result = await connectLogArchive(siteRef, form);
      if (!result.ok) {
        setErrors("fields" in result && result.fields ? result.fields : {});
        return setError(result.error);
      }
      setForm((f) => ({ ...f, password: "" }));
      onDone(result.result);
    });
  }

  const field = (key: keyof ArchiveForm) => ({
    id: `archive-${key}`,
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `archive-${key}-error` : undefined,
  });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
        <FormField id="archive-host" label="FTP server" error={errors.host || undefined}>
          <Input {...field("host")} value={form.host} onChange={(e) => set("host", e.target.value)} autoComplete="off" spellCheck={false} placeholder="ftp.example.com" />
        </FormField>
        <FormField id="archive-port" label="Port" error={errors.port || undefined}>
          <Input {...field("port")} inputMode="numeric" value={form.port} onChange={(e) => set("port", e.target.value)} />
        </FormField>
      </div>
      <FormField id="archive-tls" label="Encryption" description="Explicit FTPS is what cPanel offers on port 21. Plain FTP sends the password unencrypted: only when the server offers nothing else.">
        <SimpleSelect id="archive-tls" value={form.tls} options={TLS} onChange={(v) => set("tls", v)} className="w-full sm:w-auto" />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="archive-user" label="User name" error={errors.user || undefined}>
          <Input {...field("user")} value={form.user} onChange={(e) => set("user", e.target.value)} autoComplete="off" spellCheck={false} placeholder={`allsight@${host.replace(/^www\./, "")}`} />
        </FormField>
        <FormField id="archive-password" label="Password" error={errors.password || undefined} description="Stored encrypted on AllSight's server, never shown again.">
          <div className="relative">
            <Input
              {...field("password")}
              type={show ? "text" : "password"}
              value={form.password}
              onChange={(e) => set("password", e.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              className="pr-9"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-label={show ? "Hide the password" : "Show the password"}
              aria-pressed={show}
              className="absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
            >
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </FormField>
      </div>
      <FormField
        id="archive-directory"
        label="Directory"
        optional
        error={errors.directory || undefined}
        description={
          <>
            Leave empty: AllSight looks in <code className="font-mono">logs</code> (the main FTP login) and then in the account&apos;s own folder (one restricted to logs/).
          </>
        }
      >
        <Input {...field("directory")} value={form.directory} onChange={(e) => set("directory", e.target.value)} autoComplete="off" spellCheck={false} placeholder="Found automatically" />
      </FormField>
      {error && (
        <p role="alert" className="text-sm text-status-serious">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          <FolderSearch />
          {pending ? "Signing in and looking for the archives…" : current ? "Save and check" : "Connect the archive"}
        </Button>
        {pending && <span className="text-xs text-muted-foreground">This can take up to 20 seconds.</span>}
      </div>
    </form>
  );
}

function Found({ result, host }: { result: ArchiveConnectResult; host: string }) {
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-md border border-accent-brand/40 bg-accent-brand/5 p-3 text-sm">
      {result.files.length ? (
        <>
          <p className="flex items-center gap-1.5 font-medium">
            <CircleCheck aria-hidden className="size-4 text-status-good" />
            Connected. Found {result.files.length} archive{result.files.length === 1 ? "" : "s"} in &ldquo;{result.connection.ftp.directory}&rdquo;; the first pull is running.
          </p>
          <ul className="flex flex-col gap-0.5 text-xs">
            {result.files.map((f) => (
              <li key={f}>
                <code className="font-mono">{f}</code>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="font-medium">
          Connected, but there are no <code className="font-mono text-xs">{host}-ssl_log-</code> archives in &ldquo;{result.connection.ftp.directory}&rdquo; yet. AllSight looks again
          daily.
        </p>
      )}
      {result.otherArchives.length > 0 && (
        <p className="text-xs text-ink-secondary">
          The same folder has archives for {result.otherArchives.slice(0, 3).join(", ")}
          {result.otherArchives.length > 3 ? ` and ${result.otherArchives.length - 3} more` : ""}. If one of them is this site under another name, add that name to the site&apos;s
          hosts.
        </p>
      )}
    </div>
  );
}

export function LogArchive({ siteRef, host, connection, canManage }: { siteRef: Ref; host: string; connection: ArchiveConnection | null; canManage: boolean }) {
  const [editing, setEditing] = useState(false);
  const [found, setFound] = useState<ArchiveConnectResult | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [pending, startTransition] = useTransition();
  const fix = connection ? FIX[connection.status] : undefined;

  function check() {
    if (!connection) return;
    startTransition(async () => {
      const result = await checkLogArchive(siteRef, connection.id);
      if (!result.ok) return void toast.error(result.error);
      toast.success("Checked. If the sign-in worked, a pull is queued.");
    });
  }

  function disconnect() {
    if (!connection) return;
    startTransition(async () => {
      const result = await disconnectLogArchive(siteRef, connection.id);
      setConfirm(false);
      if (!result.ok) return void toast.error(result.error);
      setFound(null);
      toast.success("Disconnected. What was pulled stays; the password is deleted.");
    });
  }

  if (!connection) {
    return (
      <div className="flex flex-col gap-4">
        {found && <Found result={found} host={host} />}
        <ArchiveGuide host={host} />
        {canManage ? (
          <ConnectForm siteRef={siteRef} host={host} current={null} onDone={setFound} />
        ) : (
          <p className="text-sm text-ink-secondary">Only the organization&apos;s owners and admins connect the archive.</p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {found && <Found result={found} host={host} />}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">FTP account</dt>
          <dd className="truncate">{connection.ftp.user}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Server</dt>
          <dd className="truncate">
            {connection.ftp.host}:{connection.ftp.port}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Encryption</dt>
          <dd>{connection.ftp.tls === "none" ? "None (plain FTP)" : `FTPS, ${connection.ftp.tls}`}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Directory</dt>
          <dd>
            <code className="font-mono text-xs">{connection.ftp.directory}</code>
          </dd>
        </div>
      </dl>
      {fix && <p className="text-sm text-ink-secondary">{fix}</p>}
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={check} disabled={pending}>
            <RefreshCw />
            {pending ? "Checking…" : "Check now"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setEditing((e) => !e)} aria-expanded={editing}>
            Change the account
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(true)} disabled={pending}>
            <Unplug />
            Disconnect
          </Button>
        </div>
      )}
      {canManage && editing && (
        <div className="flex flex-col gap-3 rounded-lg border p-4">
          <p className="text-sm text-ink-secondary">
            The same account with its new password keeps this connection. Another account replaces it: the archive history stays.
          </p>
          <ConnectForm
            siteRef={siteRef}
            host={host}
            current={connection}
            onDone={(result) => {
              setFound(result);
              setEditing(false);
            }}
          />
        </div>
      )}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect the archive?</AlertDialogTitle>
            <AlertDialogDescription>
              AllSight stops pulling the site&apos;s access logs and deletes the stored password. What it already pulled stays. Days after this show the collector&apos;s view only:
              rendered pages, without the 403s the archive shows.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={disconnect} disabled={pending}>
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
