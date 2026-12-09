// alerts.notify: the hook for delivering an alert (email first, backend 03
// §7 "alert email"). alerts.evaluate queues one job when an alert opens and
// one when it resolves, in the transaction that records it, so a delivery
// exists exactly when the alert does. AllSight has no mailer yet: a mailer
// registers itself here with onAlert() at the worker's start, and receives
// the alert as it is now, with its site, organization and the users to tell.
//
// The job data carries ids only. A notifier that throws fails the job, which
// pg-boss retries; notifiers must therefore be idempotent per (alertId,
// event), for example by recording what they sent.

import type { AttentionItem } from "../api/contract.ts";
import { log } from "../log.ts";
import { inTenant } from "../tenant.ts";

export type AlertEvent = "opened" | "resolved";

export type AlertNotice = {
  event: AlertEvent;
  alert: {
    id: string;
    rule: string;
    severity: AttentionItem["severity"];
    title: string;
    evidence: string;
    actions: AttentionItem["actions"];
    firstSeenAt: Date;
    lastSeenAt: Date;
    resolvedAt: Date | null;
  };
  site: { id: string; primaryHost: string };
  organization: { id: string; slug: string; name: string };
  client: { id: string; name: string; implicit: boolean };
  /** Staff who see this client (owners, admins, specialists; viewers included), and the client's own users. */
  recipients: { userId: string; email: string; name: string; role: string }[];
};

export type AlertNotifier = (notice: AlertNotice) => Promise<void>;

const notifiers: AlertNotifier[] = [];

/** Registers a delivery (the mailer). Returns a function that removes it. */
export function onAlert(notifier: AlertNotifier): () => void {
  notifiers.push(notifier);
  return () => {
    const i = notifiers.indexOf(notifier);
    if (i >= 0) notifiers.splice(i, 1);
  };
}

/** Reads the alert, its site and who should hear about it. Null when the alert is gone (its client deleted). */
export async function alertNotice(data: { clientId: string; alertId: string; event: AlertEvent }): Promise<AlertNotice | null> {
  // The organization's memberships are organization-level rows: the client's organization first, then both in scope.
  const organizationId = await inTenant({ organizationIds: [], clientIds: [data.clientId] }, async (tx) => {
    const { rows } = await tx.query<{ organization_id: string }>("select organization_id from core.clients where client_id = $1", [data.clientId]);
    return rows[0]?.organization_id;
  });
  if (!organizationId) return null;
  return inTenant({ organizationIds: [organizationId], clientIds: [data.clientId] }, async (tx) => {
    const { rows } = await tx.query<{
      alert_id: string;
      rule: string;
      severity: AttentionItem["severity"];
      title: string;
      evidence: string;
      actions: AttentionItem["actions"];
      first_seen_at: Date;
      last_seen_at: Date;
      resolved_at: Date | null;
      site_id: string;
      host: string;
      organization_id: string;
      slug: string;
      org_name: string;
      client_name: string;
      is_default: boolean;
    }>(
      `select a.alert_id, a.rule, a.severity, a.title, a.evidence, a.actions, a.first_seen_at, a.last_seen_at, a.resolved_at,
              a.site_id, h.host, o.organization_id, o.slug, o.name as org_name, c.name as client_name, c.is_default
         from core.alerts a
         join core.clients c on c.client_id = a.client_id
         join core.organizations o on o.organization_id = c.organization_id
         join core.site_hosts h on h.client_id = a.client_id and h.site_id = a.site_id and h.is_primary and h.archived_at is null
        where a.client_id = $1 and a.alert_id = $2 and o.organization_id = $3`,
      [data.clientId, data.alertId, organizationId],
    );
    const r = rows[0];
    if (!r) return null;
    // core.member_access is per user; the reverse (who sees this client) is the memberships.
    const { rows: people } = await tx.query<{ user_id: string; email: string; name: string; role: string }>(
      `select u.id as user_id, u.email, u.name, m.role
         from core.org_memberships m join auth."user" u on u.id = m.user_id
        where m.organization_id = $1
          and (m.client_scope = 'all'
               or exists (select 1 from core.org_membership_clients mc where mc.org_membership_id = m.org_membership_id and mc.client_id = $2))
       union
       select u.id, u.email, u.name, 'client_viewer'
         from core.client_memberships cm join auth."user" u on u.id = cm.user_id
        where cm.client_id = $2`,
      [r.organization_id, data.clientId],
    );
    return {
      event: data.event,
      alert: {
        id: r.alert_id,
        rule: r.rule,
        severity: r.severity,
        title: r.title,
        evidence: r.evidence,
        actions: r.actions,
        firstSeenAt: r.first_seen_at,
        lastSeenAt: r.last_seen_at,
        resolvedAt: r.resolved_at,
      },
      site: { id: r.site_id, primaryHost: r.host },
      organization: { id: r.organization_id, slug: r.slug, name: r.org_name },
      client: { id: data.clientId, name: r.client_name, implicit: r.is_default },
      recipients: people.map((p) => ({ userId: p.user_id, email: p.email, name: p.name, role: p.role })),
    };
  });
}

/** The alerts.notify handler: hands the alert to every registered notifier. */
export async function notifyAlert(data: { clientId: string; alertId: string; event: AlertEvent }): Promise<void> {
  if (!notifiers.length) return;
  const notice = await alertNotice(data);
  if (!notice) return;
  for (const notifier of notifiers) await notifier(notice);
  log.info(`alerts.notify: ${data.event} ${data.alertId} to ${notifiers.length} notifier(s)`);
}
