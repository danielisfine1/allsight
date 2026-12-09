// "Needs attention" rules about AllSight's own sources (uiux 04 B4, backend
// 03 §7): a site's server logs that stopped arriving, and an AI budget close
// to its cap. The Overview's attention() (api/overview.ts) adds these to its
// own rules, so the Overview, the alerts inbox and the portfolio say the same
// thing.
//
//   archive    the cPanel archive pull refused (critical) or failing (serious)
//   silent     the collector stopped sending for 6 hours (sources.ts "stale")
//   budget     80% of this month's AI budget spent, before it runs out (D7:
//              limits are shown before users reach them)

import { budgetNow } from "../answers/budget.ts";
import type { Statuses } from "../api/sources.ts";
import type { AttentionItem } from "../api/contract.ts";
import type { Tx } from "../tenant.ts";

/** A budget this full gets a warning; a full one is the Overview's att_runs_budget. */
export const BUDGET_WARN_SHARE = 0.8;

/** The rules on the logs source's state (sources.ts logsStatus). */
export function logsAttention(logs: Statuses["logs"]): AttentionItem[] {
  if (["reauth_required", "token_expired"].includes(logs.status)) {
    return [
      {
        id: "att_logs_archive",
        severity: "critical",
        title: "The server log archive can't be read",
        evidence: `${logs.note ?? "The FTP server refused the stored sign-in."} Until it's fixed, crawler numbers come from the collector only: rendered pages, without the 403s and redirects the archive shows.`,
        provenance: "measured",
        actions: [{ label: "Fix the archive connection", section: "setup/sources/logs" }],
      },
    ];
  }
  if (logs.status === "provider_error") {
    return [
      {
        id: "att_logs_archive",
        severity: "serious",
        title: "The server log archive pull is failing",
        evidence: `${logs.note ?? "The FTP server didn't answer properly."} AllSight tries again daily; days the archive doesn't cover keep the collector's rendered-pages-only view.`,
        provenance: "measured",
        actions: [{ label: "Check the archive connection", section: "setup/sources/logs" }],
      },
    ];
  }
  if (logs.status === "stale") {
    return [
      {
        id: "att_collector_silent",
        severity: "serious",
        title: "The collector has gone silent",
        evidence: `${logs.note ?? "The collector has sent nothing for over 6 hours."} Crawler and AI-referral numbers stop updating until it sends again; the missing days show as gaps, not zeros. A plugin or theme update, a changed key or a firewall rule are the usual causes.`,
        provenance: "measured",
        actions: [{ label: "Verify the installation", section: "setup/sources/logs" }],
      },
    ];
  }
  return [];
}

/** The budget warning before the cap: only while prompts run and the budget isn't used up (that is att_runs_budget). */
export function budgetAttention(budget: { capUsd: number; spentUsd: number; reservedUsd: number; exhausted: boolean }): AttentionItem | null {
  if (budget.exhausted || budget.capUsd <= 0) return null;
  const used = (budget.spentUsd + budget.reservedUsd) / budget.capUsd;
  if (used < BUDGET_WARN_SHARE) return null;
  return {
    id: "att_runs_budget_near",
    severity: "warning",
    title: `${Math.floor(used * 100)}% of this month's AI budget is used`,
    evidence: `$${(budget.spentUsd + budget.reservedUsd).toFixed(2)} spent or reserved of $${budget.capUsd.toFixed(2)}. When it runs out, prompts stop until next month or a higher cap, and those days show as gaps.`,
    provenance: "estimated",
    actions: [{ label: "See prompts", section: "prompts" }],
  };
}

/** Both, for a site whose source statuses are already read. */
export async function systemAttention(tx: Tx, clientId: string, statuses: Statuses): Promise<AttentionItem[]> {
  const items = logsAttention(statuses.logs);
  if (!["not_connected", "budget_exhausted"].includes(statuses.prompt_runs.status)) {
    const near = budgetAttention(await budgetNow(tx, clientId));
    if (near) items.push(near);
  }
  return items;
}
