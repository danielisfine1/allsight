"use client";

import { useState, useTransition } from "react";
import { Copy, KeyRound, TriangleAlert } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/empty-state";
import { FormField } from "@/components/forms/form-field";
import { SimpleSelect } from "@/components/forms/simple-select";
import { makeToken, revokeToken, type TokenForm } from "@/app/actions/tokens";
import type { AccessToken } from "@/lib/access-tokens";
import { formatAgo, formatDate } from "@/lib/format";

// Personal access tokens (D24): AI assistants that speak MCP (Claude Code,
// Cursor, Claude Desktop) use AllSight with one, as the signed-in user. Make
// one (the token is shown here once, never again), copy the assistant's
// config with it filled in, revoke tokens no longer used.

const EXPIRY = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "never", label: "Never" },
] as const;

const PLACEHOLDER = "allsight_pat_…";

async function copy(text: string, what: string) {
  await navigator.clipboard.writeText(text);
  toast.success(`${what} copied.`);
}

export function AccessTokens({ tokens, mcpUrl }: { tokens: AccessToken[]; mcpUrl: string }) {
  const [created, setCreated] = useState<{ token: string; name: string; id: string } | null>(null);
  return (
    <div className="flex flex-col gap-6">
      {created ? <NewToken token={created.token} name={created.name} onDone={() => setCreated(null)} /> : <CreateToken onCreated={(token, made) => setCreated({ token, name: made.name, id: made.id })} />}
      <Config mcpUrl={mcpUrl} token={created?.token ?? null} />
      {/* A token revoked straight after it was made is no use: stop showing it. */}
      <TokenList tokens={tokens} onRevoked={(id) => setCreated((c) => (c?.id === id ? null : c))} />
    </div>
  );
}

function CreateToken({ onCreated }: { onCreated: (token: string, made: AccessToken) => void }) {
  const [name, setName] = useState("");
  const [access, setAccess] = useState<"read" | "write">("read");
  const [expiry, setExpiry] = useState<(typeof EXPIRY)[number]["value"]>("90");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const form: TokenForm = { name, readOnly: access === "read", expiresInDays: expiry === "never" ? null : (Number(expiry) as 30 | 90 | 365) };
    startTransition(async () => {
      const result = await makeToken(form);
      if (!result.ok) {
        setErrors(result.fields ?? {});
        if (!result.fields) toast.error(result.error);
        return;
      }
      setErrors({});
      setName("");
      onCreated(result.token, result.accessToken);
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 rounded-lg border bg-card p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-md font-semibold">Create a token</h2>
        <p className="text-sm text-ink-secondary">One per assistant and device, so you can revoke one without the others.</p>
      </div>
      <FormField id="token-name" label="Name" error={errors.name}>
        <Input id="token-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code on my laptop" maxLength={100} aria-invalid={errors.name ? true : undefined} className="max-w-sm" />
      </FormField>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">What it may do</legend>
        <RadioGroup value={access} onValueChange={(v) => setAccess(v as "read" | "write")} aria-label="What the token may do">
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="read" className="mt-0.5" />
            <span>
              <span className="font-medium">Read only</span> <span className="text-muted-foreground">(recommended): sites, crawlers, pages, answers and decisions, as you see them.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="write" className="mt-0.5" />
            <span>
              <span className="font-medium">Read and log decisions</span> <span className="text-muted-foreground">: also records changes on sites where your role allows it.</span>
            </span>
          </label>
        </RadioGroup>
      </fieldset>
      <FormField id="token-expiry" label="Expires">
        <SimpleSelect id="token-expiry" value={expiry} options={EXPIRY.map((e) => ({ ...e }))} onChange={setExpiry} className="w-40 self-start" />
      </FormField>
      <div>
        <Button type="submit" disabled={pending}>
          <KeyRound />
          {pending ? "Creating…" : "Create token"}
        </Button>
      </div>
    </form>
  );
}

function NewToken({ token, name, onDone }: { token: string; name: string; onDone: () => void }) {
  return (
    <section aria-labelledby="new-token" className="flex flex-col gap-3 rounded-lg border border-status-warning/40 bg-card p-5">
      <h2 id="new-token" className="text-md font-semibold">
        “{name}” is ready
      </h2>
      <p className="flex items-start gap-2 text-sm">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 text-status-warning" />
        Copy it now: AllSight keeps only a fingerprint of it, so it can&apos;t show it again. Anyone with it sees what you see.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/40 px-3 py-2 font-mono text-sm">{token}</code>
        <Button variant="outline" onClick={() => copy(token, "Token")}>
          <Copy />
          Copy token
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">The setup below has it filled in.</p>
      <div>
        <Button variant="ghost" size="sm" onClick={onDone}>
          I&apos;ve copied it
        </Button>
      </div>
    </section>
  );
}

function Snippet({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex flex-col gap-2">
      <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed">{text}</pre>
      <div>
        <Button variant="outline" size="sm" onClick={() => copy(text, label)}>
          <Copy />
          Copy
        </Button>
      </div>
    </div>
  );
}

function Config({ mcpUrl, token }: { mcpUrl: string; token: string | null }) {
  const bearer = token ?? PLACEHOLDER;
  const claudeCode = `claude mcp add --transport http allsight ${mcpUrl} \\\n  --header "Authorization: Bearer ${bearer}"`;
  const cursor = JSON.stringify({ mcpServers: { allsight: { url: mcpUrl, headers: { Authorization: `Bearer ${bearer}` } } } }, null, 2);
  // Claude Desktop's connectors only do OAuth: bridge through mcp-remote, "Authorization:" without a space (Windows doesn't escape args).
  const desktop = JSON.stringify(
    { mcpServers: { allsight: { command: "npx", args: ["-y", "mcp-remote", mcpUrl, "--header", "Authorization:${ALLSIGHT_AUTH}"], env: { ALLSIGHT_AUTH: `Bearer ${bearer}` } } } },
    null,
    2,
  );
  return (
    <section aria-labelledby="mcp-setup" className="flex flex-col gap-3 rounded-lg border bg-card p-5">
      <div className="flex flex-col gap-1">
        <h2 id="mcp-setup" className="text-md font-semibold">
          Add AllSight to your assistant
        </h2>
        <p className="text-sm text-ink-secondary">
          The MCP server is at{" "}
          <button type="button" onClick={() => copy(mcpUrl, "MCP URL")} className="font-mono text-foreground underline underline-offset-4">
            {mcpUrl}
          </button>
          . {token ? "Your new token is filled in below." : `Replace ${PLACEHOLDER} with your token.`}
        </p>
      </div>
      <Tabs defaultValue="claude-code">
        <TabsList aria-label="Assistants">
          <TabsTrigger value="claude-code">Claude Code</TabsTrigger>
          <TabsTrigger value="cursor">Cursor</TabsTrigger>
          <TabsTrigger value="claude-desktop">Claude Desktop</TabsTrigger>
        </TabsList>
        <TabsContent value="claude-code" className="flex flex-col gap-2 pt-2">
          <p className="text-sm text-muted-foreground">In a terminal. Add <code className="font-mono">--scope user</code> to have it in every project.</p>
          <Snippet label="Command" text={claudeCode} />
        </TabsContent>
        <TabsContent value="cursor" className="flex flex-col gap-2 pt-2">
          <p className="text-sm text-muted-foreground">
            In <code className="font-mono">~/.cursor/mcp.json</code>, or <code className="font-mono">.cursor/mcp.json</code> in a project.
          </p>
          <Snippet label="Config" text={cursor} />
        </TabsContent>
        <TabsContent value="claude-desktop" className="flex flex-col gap-2 pt-2">
          <p className="text-sm text-muted-foreground">
            In <code className="font-mono">claude_desktop_config.json</code> (Settings → Developer → Edit Config). Needs Node.js for <code className="font-mono">npx</code>.
          </p>
          <Snippet label="Config" text={desktop} />
        </TabsContent>
      </Tabs>
      <p className="text-xs text-muted-foreground">ChatGPT and claude.ai&apos;s custom connectors need OAuth, which comes later.</p>
    </section>
  );
}

function TokenList({ tokens, onRevoked }: { tokens: AccessToken[]; onRevoked: (id: string) => void }) {
  const [revoking, setRevoking] = useState<AccessToken | null>(null);
  const [pending, startTransition] = useTransition();

  function revoke() {
    if (!revoking) return;
    const target = revoking;
    startTransition(async () => {
      const result = await revokeToken(target.id);
      setRevoking(null);
      if (!result.ok) return void toast.error(result.error);
      onRevoked(target.id);
      toast.success(`“${target.name}” revoked. Assistants using it are refused from now on.`);
    });
  }

  return (
    <section aria-labelledby="your-tokens" className="flex flex-col gap-3">
      <h2 id="your-tokens" className="text-md font-semibold">
        Your tokens
      </h2>
      {tokens.length === 0 ? (
        <EmptyState variant="blank" size="sm">
          No tokens yet. Create one above to use AllSight from an AI assistant.
        </EmptyState>
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Access</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.map((t) => (
                <TableRow key={t.id} className={t.status === "active" ? undefined : "text-muted-foreground"}>
                  <TableCell>
                    <span className="font-medium">{t.name}</span> <span className="font-mono text-xs text-muted-foreground">…{t.last4}</span>
                  </TableCell>
                  <TableCell>{t.readOnly ? "Read only" : "Read and log decisions"}</TableCell>
                  <TableCell>{formatDate(t.createdAt.slice(0, 10), { year: true })}</TableCell>
                  <TableCell>{t.lastUsedAt ? formatAgo(t.lastUsedAt) : "Never"}</TableCell>
                  <TableCell>{t.expiresAt ? formatDate(t.expiresAt.slice(0, 10), { year: true }) : "Never"}</TableCell>
                  <TableCell className="text-right">
                    {t.status === "active" ? (
                      <Button variant="ghost" size="sm" onClick={() => setRevoking(t)}>
                        Revoke
                      </Button>
                    ) : (
                      <Badge variant="outline">{t.status === "revoked" ? "Revoked" : "Expired"}</Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <AlertDialog open={!!revoking} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke “{revoking?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>Assistants using it are refused straight away. This can&apos;t be undone: make a new token if you need one again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={revoke} disabled={pending}>
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
