// The audit log (05 §5, ops.audit_log): one append-only row per thing a
// person (or a job for them) did to a client's integration: turning
// Cloudflare actions on or off, applying, undoing, requesting, dismissing,
// and how it ended. Written in the same transaction as the change it
// records. Never a token or a secret in details.

import { ensurePartitions } from "../partitions.ts";
import type { Tx } from "../tenant.ts";

export type AuditEntry = {
  clientId: string;
  siteId?: string | null;
  /** null for a job (verify, reconcile). */
  actorUserId: string | null;
  event: string;
  target?: string | null;
  outcome: "ok" | "refused" | "failed";
  details?: Record<string, unknown>;
};

/** Makes sure this month's partition exists. Call before the transaction that audits (partitions are made outside tenant transactions). */
export const prepareAudit = (now = new Date()) => ensurePartitions([now]);

export async function audit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.query(
    `insert into ops.audit_log (client_id, site_id, actor_user_id, event, target, outcome, details)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [entry.clientId, entry.siteId ?? null, entry.actorUserId, entry.event, entry.target ?? null, entry.outcome, JSON.stringify(entry.details ?? {})],
  );
}
