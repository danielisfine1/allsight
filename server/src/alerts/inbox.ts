// The alerts inbox (uiux 04 B4): every alert of an organization's sites the
// user can see, open first, with first seen / last seen / resolved, and each
// user's own read marks. alerts.evaluate (evaluate.ts) writes the alerts;
// these endpoints only read them and record reads.
//
//   POST /internal/alerts/list  { userId, organizationId, state?, siteId?, unreadOnly?, limit? } → AlertInbox
//   POST /internal/alerts/read  { userId, organizationId, alertIds } | { …, all: true } → { marked }
//
// Marking read is the user's own state, so every role may do it, a client's
// own users included.

import type { Alert, AlertInbox, AlertState } from "../api/contract.ts";
import { organizationClients } from "../api/portfolio.ts";
import { invalid, uuid, type Body, type Route } from "../http.ts";
import { withTenant } from "../tenant.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIMIT = 500;

type Row = {
  alert_id: string;
  site_id: string;
  client_id: string;
  host: string;
  rule: string;
  severity: Alert["severity"];
  title: string;
  evidence: string;
  provenance: Alert["provenance"];
  actions: Alert["actions"];
  first_seen_at: Date;
  last_seen_at: Date;
  resolved_at: Date | null;
  read: boolean;
};

function toAlert(r: Row): Alert {
  return {
    id: r.alert_id,
    siteId: r.site_id,
    clientId: r.client_id,
    host: r.host,
    rule: r.rule,
    severity: r.severity,
    title: r.title,
    evidence: r.evidence,
    provenance: r.provenance,
    actions: r.actions,
    firstSeenAt: r.first_seen_at.toISOString(),
    lastSeenAt: r.last_seen_at.toISOString(),
    resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
    read: r.read,
  };
}

/** POST /internal/alerts/list */
export async function listAlerts(body: Body): Promise<AlertInbox> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const state = (body.state ?? "open") as AlertState;
  if (!["open", "resolved", "all"].includes(state)) throw invalid("state is open, resolved or all.");
  const siteId = body.siteId === undefined || body.siteId === null ? null : uuid(body, "siteId");
  const unreadOnly = body.unreadOnly === true;
  const limit = body.limit ?? 200;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw invalid(`limit is 1–${MAX_LIMIT}.`);

  return withTenant(
    userId,
    { all: true },
    async (tx, { access }) => {
      const clientIds = organizationClients(access, organizationId);
      const { rows } = await tx.query<Row>(
        `select a.alert_id, a.site_id, a.client_id, h.host, a.rule, a.severity, a.title, a.evidence, a.provenance, a.actions,
                a.first_seen_at, a.last_seen_at, a.resolved_at, (r.alert_id is not null) as read
           from core.alerts a
           join core.sites s on s.client_id = a.client_id and s.site_id = a.site_id and s.archived_at is null
           join core.site_hosts h on h.client_id = a.client_id and h.site_id = a.site_id and h.is_primary and h.archived_at is null
           left join core.alert_reads r on r.client_id = a.client_id and r.alert_id = a.alert_id and r.user_id = $2
          where a.client_id = any($1)
            and ($3::uuid is null or a.site_id = $3)
            and ($4 = 'all' or ($4 = 'open') = (a.resolved_at is null))
            and (not $5 or r.alert_id is null)
          order by a.resolved_at is not null, array_position(array['critical', 'serious', 'warning'], a.severity) * (a.resolved_at is null)::int,
                   coalesce(a.resolved_at, a.first_seen_at) desc, a.alert_id
          limit $6`,
        [clientIds, userId, siteId, state, unreadOnly, limit + 1],
      );
      const { rows: counts } = await tx.query<{ open: number; unread_open: number; resolved: number; checked_at: Date | null; checked: number }>(
        `select (count(*) filter (where a.resolved_at is null))::int as open,
                (count(*) filter (where a.resolved_at is null and r.alert_id is null))::int as unread_open,
                (count(*) filter (where a.resolved_at is not null))::int as resolved,
                (select min(c.checked_at) from ops.alert_checks c where c.client_id = any($1) and ($3::uuid is null or c.site_id = $3)) as checked_at,
                (select count(*)::int from ops.alert_checks c where c.client_id = any($1) and ($3::uuid is null or c.site_id = $3)) as checked
           from core.alerts a
           join core.sites s on s.client_id = a.client_id and s.site_id = a.site_id and s.archived_at is null
           left join core.alert_reads r on r.client_id = a.client_id and r.alert_id = a.alert_id and r.user_id = $2
          where a.client_id = any($1) and ($3::uuid is null or a.site_id = $3)`,
        [clientIds, userId, siteId],
      );
      const c = counts[0]!;
      return {
        alerts: rows.slice(0, limit).map(toAlert),
        counts: { open: c.open, unreadOpen: c.unread_open, resolved: c.resolved },
        truncated: rows.length > limit,
        checkedAt: c.checked && c.checked_at ? c.checked_at.toISOString() : null,
      };
    },
    { snapshot: true },
  );
}

/** POST /internal/alerts/read: marks the given alerts (or every open one) read for this user. */
export async function markAlertsRead(body: Body): Promise<{ marked: number }> {
  const userId = uuid(body, "userId");
  const organizationId = uuid(body, "organizationId");
  const all = body.all === true;
  const ids = body.alertIds ?? [];
  if (!all && (!Array.isArray(ids) || !ids.length || ids.length > MAX_LIMIT || ids.some((id) => typeof id !== "string" || !UUID.test(id)))) {
    throw invalid(`alertIds must list 1–${MAX_LIMIT} alert ids, or all must be true.`);
  }
  return withTenant(userId, { all: true }, async (tx, { access }) => {
    const clientIds = organizationClients(access, organizationId);
    const { rowCount } = await tx.query(
      `insert into core.alert_reads (client_id, alert_id, user_id)
       select a.client_id, a.alert_id, $2 from core.alerts a
        where a.client_id = any($1) and (case when $3 then a.resolved_at is null else a.alert_id = any($4::uuid[]) end)
       on conflict do nothing`,
      [clientIds, userId, all, all ? [] : ids],
    );
    return { marked: rowCount ?? 0 };
  });
}

export const alertRoutes: Route[] = [
  ["/internal/alerts/list", listAlerts],
  ["/internal/alerts/read", markAlertsRead],
];
