"use client";

import { useTransition } from "react";
import { CircleCheck, CircleDashed, CircleX, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { verifyEdge } from "@/app/actions/edge";
import type { IntegrationAction } from "@/lib/data/types";
import { formatAgo } from "@/lib/format";
import { EdgeActionButton, RuleBlock } from "./action-dialog";

// A decision applied through Cloudflare (07 §6): the rules before → after,
// Cloudflare's rule ids, the verification (read back, then the crawler's
// next request with the new answer), and Revert, which previews the change
// in reverse and records a second decision.

export function ActionRecord({ action, siteRef, siteBase }: { action: IntegrationAction; siteRef: { org: string; host: string }; siteBase: string }) {
  const [pending, startTransition] = useTransition();
  const v = action.verification;
  const state =
    action.status === "verified"
      ? { icon: CircleCheck, className: "text-status-good", text: `Verified${v.verifiedAt ? ` ${formatAgo(v.verifiedAt)}` : ""}: ${v.evidence ?? ""}` }
      : action.status === "failed"
        ? { icon: CircleX, className: "text-status-critical", text: `Failed: ${action.error ?? "Cloudflare refused the change."}` }
        : v.config === "changed" || v.config === "missing"
          ? { icon: TriangleAlert, className: "text-status-warning", text: v.config === "missing" ? "Needs attention: the rule is no longer in the zone." : `Needs attention: the rule has changed since${v.note ? ` (${v.note})` : ""}.` }
          : action.status === "reverted"
            ? { icon: CircleDashed, className: "text-muted-foreground", text: "Undone by a later change." }
            : { icon: CircleDashed, className: "text-muted-foreground", text: v.note ?? `Verifying: the rule reads back as applied; AllSight is waiting for ${action.crawler.token}'s next request in Cloudflare's data.` };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="flex items-start gap-2">
        <state.icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${state.className}`} />
        <span suppressHydrationWarning>{state.text}</span>
      </p>
      {action.before && action.after && (
        <div className="grid gap-3 md:grid-cols-2">
          <RuleBlock label="Before" rules={action.before} />
          <RuleBlock label="After" rules={action.after} />
        </div>
      )}
      <p className="text-xs text-muted-foreground" suppressHydrationWarning>
        Cloudflare WAF custom rules{action.ruleIds.length ? ` ${action.ruleIds.join(", ")}` : ""} (Rulesets API, Zone WAF Edit) · applied by {action.requestedBy}
        {v.checkedAt && ` · read back ${formatAgo(v.checkedAt)}`}
        {action.repaired && " · recorded by AllSight's reconcile job after Cloudflare took the change"}. Managed from AllSight: Cloudflare&apos;s AI Crawl Control page may not show it.
      </p>
      <div className="flex flex-wrap gap-2">
        {(action.status === "applied" || action.status === "verified") && (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await verifyEdge(siteRef, action.id);
                if (!result.ok) return void toast.error(result.error);
                toast.success(result.action.status === "verified" ? "Verified." : "Read back. Still waiting for the crawler's next request.");
              })
            }
          >
            Check now
          </Button>
        )}
        {action.canUndo && (
          <EdgeActionButton siteRef={siteRef} siteBase={siteBase} host={siteRef.host} crawler={action.crawler} effect="allow" mode="apply" revertsActionId={action.id} label="Revert…" size="sm" />
        )}
      </div>
    </div>
  );
}
