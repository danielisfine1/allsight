"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { CircleCheck, Lock, ShieldBan, ShieldCheck, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { applyEdge, previewEdge, requestEdge } from "@/app/actions/edge";
import type { ActionPreview, EdgeChange, EdgeEffect, EdgeScope, IntegrationAction, RuleText } from "@/lib/data/types";
import { cn } from "@/lib/utils";

// Acting through Cloudflare (02 F17, 07 §6): the button next to the evidence,
// then scope → preview (the exact rules before → after, conflicts, quota and
// what it means, nothing written) → confirm (the button names the action;
// "log as a decision" is on and locked: actions are always decisions) →
// applying → applied, with the verify step left to AllSight. Someone who
// can't apply gets the same scope choice and sends a request instead. Undo
// opens the same preview for the change in reverse.

type SiteRef = { org: string; host: string };

type Props = {
  siteRef: SiteRef;
  siteBase: string;
  host: string;
  crawler: { id: string; token: string };
  /** For a new change; ignored for an undo. */
  effect: EdgeEffect;
  mode: "apply" | "request";
  /** Where it can apply, the first chosen. */
  scopes?: EdgeScope[];
  /** Undo this action (the dialog previews the reverse). */
  revertsActionId?: string;
  /** Applying a request: it's marked fulfilled. */
  requestId?: string;
  label?: string;
  size?: "xs" | "sm";
  variant?: "outline" | "ghost" | "default";
};

type Step = { at: "choose" } | { at: "review"; preview: Extract<ActionPreview, { ok: true }> } | { at: "done"; action: IntegrationAction } | { at: "asked" };

const scopeKey = (s: EdgeScope) => (s.kind === "site" ? "site" : `${s.kind}:${s.path}`);

export function EdgeActionButton({ siteRef, siteBase, host, crawler, effect, mode, scopes = [{ kind: "site" }], revertsActionId, requestId, label, size = "xs", variant = "outline" }: Props) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>({ at: "choose" });
  const [scope, setScope] = useState(scopeKey(scopes[0]!));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [pending, startTransition] = useTransition();
  const chosen = scopes.find((s) => scopeKey(s) === scope) ?? scopes[0]!;
  const undo = Boolean(revertsActionId);
  const change: EdgeChange = revertsActionId ? { revertsActionId } : { crawlerId: crawler.id, effect, scope: chosen };
  const verb = undo ? "Undo" : effect === "block" ? "Block" : "Allow";
  const Icon = undo ? Undo2 : effect === "block" ? ShieldBan : ShieldCheck;

  function start() {
    setStep({ at: "choose" });
    setError(null);
    setNote("");
    setKey(crypto.randomUUID());
    setOpen(true);
    // An undo or a single scope has nothing to choose: straight to the preview.
    if (mode === "apply" && (undo || scopes.length === 1)) preview();
  }

  function preview() {
    setError(null);
    startTransition(async () => {
      const result = await previewEdge(siteRef, change);
      if (!result.ok) return void setError(result.error);
      if (!result.preview.ok) return void setError(result.preview.reason);
      setStep({ at: "review", preview: result.preview });
    });
  }

  function apply(hash: string) {
    setError(null);
    startTransition(async () => {
      const result = await applyEdge(siteRef, { change, hash, idempotencyKey: key, note: note || undefined, requestId });
      if (!result.ok) return void setError(result.error);
      setStep({ at: "done", action: result.action });
      toast.success(`${result.action.title}: applied through Cloudflare`);
    });
  }

  function ask() {
    setError(null);
    startTransition(async () => {
      const result = await requestEdge(siteRef, { crawlerId: crawler.id, effect, scope: chosen }, note);
      if (!result.ok) return void setError(result.error);
      setStep({ at: "asked" });
    });
  }

  const title = undo ? "Undo this change?" : mode === "request" ? `Ask to ${verb.toLowerCase()} ${crawler.token}` : `${verb} ${crawler.token} through Cloudflare`;

  return (
    <>
      <Button size={size} variant={variant} onClick={start} aria-label={label ? undefined : `${mode === "request" ? "Ask to " : ""}${verb.toLowerCase()} ${crawler.token}`}>
        <Icon />
        {label ?? (mode === "request" ? `Ask to ${verb.toLowerCase()}…` : `${verb}…`)}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{step.at === "review" ? step.preview.title : title}</DialogTitle>
            <DialogDescription>
              {step.at === "done"
                ? "Applied. AllSight now checks Cloudflare's data for the crawler's next request."
                : step.at === "asked"
                  ? "Sent. An owner or admin of this site sees it under Setup → Sources → Cloudflare and applies or dismisses it."
                  : mode === "request"
                    ? "Changing Cloudflare's rules is for owners and admins. Say where and why, and they'll see your request."
                    : "Nothing changes in Cloudflare until you confirm. The change is recorded as a decision, and you can undo it."}
            </DialogDescription>
          </DialogHeader>

          {step.at === "choose" && !undo && scopes.length > 1 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">Where</legend>
              <RadioGroup value={scope} onValueChange={(v) => setScope(v as string)}>
                {scopes.map((s) => (
                  <label key={scopeKey(s)} className="flex items-start gap-2 text-sm">
                    <RadioGroupItem value={scopeKey(s)} className="mt-0.5" />
                    <span>
                      {s.kind === "site" ? `The whole site (${host})` : s.kind === "folder" ? `The folder ${s.path}` : `This page only (${s.path})`}
                      <span className="block text-xs text-muted-foreground">
                        {s.kind === "site" ? "Every page on the site's hosts." : s.kind === "folder" ? "Every page whose path starts with it." : "Exactly this path."}
                      </span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </fieldset>
          )}

          {step.at === "choose" && mode === "request" && (
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Why (optional)</span>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={3} placeholder="e.g. We don't want our prices used for training." />
            </label>
          )}

          {step.at === "review" && <PreviewBody preview={step.preview} />}

          {step.at === "review" && (
            <div className="flex flex-col gap-2 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked disabled aria-describedby="locked-why" />
                <span>Log this as a decision</span>
                <Lock aria-hidden className="size-3 text-muted-foreground" />
              </label>
              <p id="locked-why" className="text-xs text-muted-foreground">
                Always on: a change made through AllSight is a decision, so its before / after shows on every chart.
              </p>
              <label className="flex flex-col gap-1">
                <span className="font-medium">Note (optional)</span>
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} placeholder="Why you're making this change" />
              </label>
            </div>
          )}

          {step.at === "done" && <DoneBody action={step.action} siteBase={siteBase} />}

          {error && (
            <p role="alert" className="rounded-md border border-status-serious/40 bg-status-serious/5 p-3 text-sm">
              {error}
            </p>
          )}

          <DialogFooter>
            {step.at === "choose" && (
              <>
                <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                  Cancel
                </Button>
                {mode === "request" ? (
                  <Button onClick={ask} disabled={pending}>
                    {pending && <Spinner />}
                    Send request
                  </Button>
                ) : (
                  <Button onClick={preview} disabled={pending}>
                    {pending && <Spinner />}
                    {pending ? "Reading Cloudflare's rules…" : "Preview the change"}
                  </Button>
                )}
              </>
            )}
            {step.at === "review" && (
              <>
                <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                  Cancel
                </Button>
                <Button variant={effect === "block" && !undo ? "destructive" : "default"} onClick={() => apply(step.preview.hash)} disabled={pending}>
                  {pending && <Spinner />}
                  {pending ? "Applying…" : step.preview.title}
                </Button>
              </>
            )}
            {(step.at === "done" || step.at === "asked") && <Button onClick={() => setOpen(false)}>Done</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RuleBlock({ label, rules }: { label: string; rules: RuleText }) {
  const lines = [...rules.allow, ...(rules.allow.length && rules.block.length ? [""] : []), ...rules.block];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <pre className="overflow-x-auto rounded-md border bg-muted/40 p-2 font-mono text-xs leading-5 whitespace-pre">{lines.length ? lines.join("\n") : "No AllSight rule"}</pre>
    </div>
  );
}

function PreviewBody({ preview }: { preview: Extract<ActionPreview, { ok: true }> }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>{preview.sentence}</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {preview.consequences.map((c) => (
          <li key={c}>{c}</li>
        ))}
        {preview.robots && <li className="text-ink-secondary">{preview.robots}</li>}
      </ul>
      {preview.conflicts.length > 0 && (
        <div className="rounded-md border border-status-warning/40 bg-status-warning/5 p-3">
          <p className="text-xs font-medium">Other rules and settings that also decide this</p>
          <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5 text-xs text-ink-secondary">
            {preview.conflicts.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <RuleBlock label="AllSight's WAF rules now" rules={preview.before} />
        <RuleBlock label="After" rules={preview.after} />
      </div>
      <p className="text-xs text-muted-foreground">
        WAF custom rules in the zone: {preview.quota.used} now, {preview.quota.after} after
        {preview.quota.limit !== null && ` (the plan allows ${preview.quota.limit})`}. AllSight&apos;s rules match only this site&apos;s hosts and sit first in the zone. They&apos;re managed from
        AllSight: Cloudflare&apos;s AI Crawl Control page may not show them.
      </p>
    </div>
  );
}

function DoneBody({ action, siteBase }: { action: IntegrationAction; siteBase: string }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <CircleCheck aria-hidden className="size-4 text-status-good" />
        Applied{action.ruleIds.length > 0 && <span className="font-mono text-xs font-normal text-muted-foreground">rule {action.ruleIds.map((id) => id.slice(0, 8)).join(", ")}…</span>}
      </p>
      <p className={cn("text-ink-secondary")}>
        Cloudflare read back the rule as applied. <span className="font-medium">Verifying</span>: once Cloudflare&apos;s data shows {action.crawler.token}&apos;s next request getting{" "}
        {action.effect === "block" ? "403" : "through"}, the decision is marked verified (AllSight looks for 72 hours).
      </p>
      {action.decisionId && (
        <Link href={`${siteBase}/decisions/${action.decisionId}`} className="text-sm underline underline-offset-4">
          Open the decision
        </Link>
      )}
    </div>
  );
}
