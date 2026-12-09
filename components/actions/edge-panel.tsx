"use client";

import Link from "next/link";
import { useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { dismissEdge, refreshEdgeRules, setEdgeActions } from "@/app/actions/edge";
import type { ActionList, IntegrationAction, SiteEdge } from "@/lib/data/types";
import { formatAgo, formatDate } from "@/lib/format";
import { EdgeActionButton } from "./action-dialog";

// The Cloudflare connection's "Allow / block" panel (uiux 10 W9 Actions, 02
// F17 step 2): whether AllSight may change the zone's rules, the separate
// write permission the token needs (by name, with where to add it), the
// zone's rule quota, requests waiting for an admin, and the changes made,
// each with its verification and an undo.

type SiteRef = { org: string; host: string };

const STATUS_WORDS: Record<IntegrationAction["status"], string> = {
  requested: "Requested",
  dismissed: "Dismissed",
  fulfilled: "Applied",
  applying: "Applying",
  applied: "Applied · verifying",
  verified: "Verified",
  failed: "Failed",
  reverted: "Undone",
};

export function EdgePanel({ edge, list, siteRef, siteBase }: { edge: SiteEdge; list: ActionList; siteRef: SiteRef; siteBase: string }) {
  const [pending, startTransition] = useTransition();
  const admin = edge.can === "apply";
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    startTransition(async () => {
      const result = await fn();
      if (!result.ok) return void toast.error((result as { error: string }).error);
      toast.success(done);
    });
  const turnOn = () => run(() => setEdgeActions(siteRef, true), "Checked. Allow / block is on if the token can write rules.");
  const turnOff = () => run(() => setEdgeActions(siteRef, false), "Turned off. AllSight's rules stay in the zone until you undo them.");
  const reread = () => run(() => refreshEdgeRules(siteRef), "Read the zone's rules again.");
  const token = edge.tokenLast4 ? `••••${edge.tokenLast4}` : "this site's token";
  const open = list.requests.filter((r) => r.status === "requested");

  return (
    <div className="flex flex-col gap-4 text-sm">
      {edge.status === "read_only" && (
        <div className="flex flex-col gap-2">
          <p>AllSight reads this zone&apos;s WAF rules and changes nothing. Turned on, owners and admins can block or allow an AI crawler from Crawlers and the Page profile, previewed and recorded as a decision.</p>
          <Steps token={token} needed={edge.permission.needed} />
        </div>
      )}
      {edge.status === "missing_permission" && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-status-serious/40 bg-status-serious/5 p-3">
          <p className="font-medium">{edge.canRead ? `The token can't write WAF rules yet` : "The token can't read the zone's WAF rules"}</p>
          <p className="text-ink-secondary">{edge.readError ?? `Cloudflare refused a dry-run change: the token needs ${edge.permission.needed}.`}</p>
          <Steps token={token} needed={edge.permission.needed} />
        </div>
      )}
      {edge.status === "changed_outside" && (
        <div role="alert" className="flex flex-col gap-1 rounded-md border border-status-warning/40 bg-status-warning/5 p-3">
          <p className="font-medium">AllSight&apos;s rules were changed in Cloudflare</p>
          <ul className="list-disc pl-5 text-ink-secondary">
            {edge.drift.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          <p className="text-ink-secondary">AllSight won&apos;t overwrite someone&apos;s edit. Put the rule back as it was (or delete it) in Cloudflare → Security rules, then read the rules again.</p>
        </div>
      )}
      {edge.status === "ready" && (
        <p>
          On since {edge.enabled ? formatDate(edge.enabled.at.slice(0, 10), { year: true }) : "—"}
          {edge.enabled && ` (turned on by ${edge.enabled.by})`}. Block and Allow buttons appear next to each crawler on Crawlers and the Page profile.
          {edge.permission.wafEdit === "unchecked" && " The zone has no custom rules yet, so write access is checked by the first change."}
        </p>
      )}

      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">WAF custom rules</dt>
          <dd>
            {edge.quota.used}
            {edge.quota.limit !== null && ` of ${edge.quota.limit} (${edge.zone?.plan} plan)`}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Rules read</dt>
          <dd suppressHydrationWarning>{edge.readAt ? formatAgo(edge.readAt) : "not yet"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Write permission</dt>
          <dd>{edge.permission.wafEdit === "granted" ? "Granted" : edge.permission.wafEdit === "missing" ? "Missing" : edge.permission.wafEdit === "unchecked" ? "Checked at the first change" : "Not checked"}</dd>
        </div>
      </dl>
      {edge.botSettings?.aiBotsProtection === "block" && (
        <p className="text-ink-secondary">Cloudflare&apos;s &ldquo;Block AI bots&rdquo; setting is on: it blocks AI crawlers whatever the WAF rules say, so AllSight can block more but can&apos;t allow them. Change it in Cloudflare → AI Crawl Control.</p>
      )}

      {admin && (
        <div className="flex flex-wrap gap-2">
          {edge.status === "read_only" ? (
            <Button size="sm" onClick={turnOn} disabled={pending}>
              Turn on allow / block
            </Button>
          ) : (
            <>
              {edge.status === "missing_permission" && (
                <Button size="sm" onClick={turnOn} disabled={pending}>
                  Check again
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={reread} disabled={pending}>
                <RefreshCw />
                Read the rules again
              </Button>
              <Button size="sm" variant="ghost" onClick={turnOff} disabled={pending}>
                Turn off
              </Button>
            </>
          )}
        </div>
      )}

      {open.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="font-medium">Requests ({open.length})</h3>
          <ul className="flex flex-col divide-y rounded-md border">
            {open.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span>{r.title}</span>
                  <span className="text-xs text-muted-foreground" suppressHydrationWarning>
                    Asked by {r.requestedBy} {formatAgo(r.createdAt)}
                    {r.note && ` · “${r.note}”`}
                  </span>
                </div>
                {admin && edge.status === "ready" && r.effect !== "default" && (
                  <div className="flex gap-1.5">
                    <EdgeActionButton siteRef={siteRef} siteBase={siteBase} host={siteRef.host} crawler={r.crawler} effect={r.effect} mode="apply" scopes={[r.scope]} requestId={r.id} label="Preview…" />
                    <Button size="xs" variant="ghost" disabled={pending} onClick={() => run(() => dismissEdge(siteRef, r.id), "Dismissed.")}>
                      Dismiss
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {list.actions.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="font-medium">Changes made through AllSight</h3>
          <ul className="flex flex-col divide-y rounded-md border">
            {list.actions.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span>
                    {a.title} <span className="text-xs text-muted-foreground">· {STATUS_WORDS[a.status]}</span>
                  </span>
                  <span className="text-xs text-muted-foreground" suppressHydrationWarning>
                    {a.requestedBy} · {formatAgo(a.appliedAt ?? a.createdAt)}
                    {a.error && ` · ${a.error}`}
                    {a.verification.evidence && ` · ${a.verification.evidence}`}
                    {!a.verification.evidence && a.verification.note && ` · ${a.verification.note}`}
                  </span>
                </div>
                <div className="flex gap-1.5">
                  {a.decisionId && (
                    <Link href={`${siteBase}/decisions/${a.decisionId}`} className="text-xs underline underline-offset-4">
                      Decision
                    </Link>
                  )}
                  {a.canUndo && edge.status === "ready" && (
                    <EdgeActionButton siteRef={siteRef} siteBase={siteBase} host={siteRef.host} crawler={a.crawler} effect="allow" mode="apply" revertsActionId={a.id} label="Undo…" variant="ghost" />
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Steps({ token, needed }: { token: string; needed: string }) {
  return (
    <ol className="flex list-decimal flex-col gap-1 pl-5 text-ink-secondary">
      <li>
        In Cloudflare, open My Profile → API Tokens (or the account&apos;s API Tokens for a <code className="font-mono text-xs">cfat_</code> token) and edit the token {token}.
      </li>
      <li>
        Add the permission <span className="font-medium text-foreground">{needed}</span> for this zone, and save. The token&apos;s value doesn&apos;t change, so there&apos;s nothing to paste again. Its read permissions stay as they are.
      </li>
      <li>Come back and turn it on (or Check again): AllSight checks the permission with a dry run, which changes nothing in the zone.</li>
    </ol>
  );
}
