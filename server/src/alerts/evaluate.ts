// alerts.evaluate (every 10 minutes): runs the Overview's attention rules
// (api/overview.ts attention(), which includes alerts/rules.ts) for every
// live site and records what they found in core.alerts, so an alert has a
// history (uiux 04 B4):
//
//   new item           a new open alert (first seen = last seen = now), and an
//                      alerts.notify job for it ("opened")
//   still there        its open alert's wording, severity and actions
//                      refreshed, last seen moved to now
//   gone               its open alert resolved (resolved = now), and an
//                      alerts.notify job ("resolved")
//
// One transaction per site, in that site's client only (inTenant), so a site
// whose rules fail is logged and skipped without holding up the rest.
// Idempotent: a second run with nothing changed only moves "last seen" and
// "last checked", and queues nothing.

import { attention } from "../api/overview.ts";
import { siteInfo } from "../api/sources.ts";
import { db } from "../db.ts";
import { enqueue } from "../jobs/boss.ts";
import { log } from "../log.ts";
import { inTenant } from "../tenant.ts";

export type EvaluateResult = { sites: number; opened: number; resolved: number; failed: number };

/** One site: its rules now against its open alerts. */
export async function evaluateSite(site: { clientId: string; siteId: string }, now = new Date()): Promise<{ opened: number; resolved: number }> {
  return inTenant({ organizationIds: [], clientIds: [site.clientId] }, async (tx) => {
    const items = await attention(tx, await siteInfo(tx, site.clientId, site.siteId, now));
    let opened = 0;
    for (const item of items) {
      const { rows } = await tx.query<{ alert_id: string; inserted: boolean }>(
        `insert into core.alerts (client_id, site_id, rule, severity, title, evidence, provenance, actions, first_seen_at, last_seen_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
         on conflict (client_id, site_id, rule) where resolved_at is null do update
           set severity = excluded.severity, title = excluded.title, evidence = excluded.evidence,
               provenance = excluded.provenance, actions = excluded.actions,
               last_seen_at = greatest(core.alerts.last_seen_at, excluded.last_seen_at)
         returning alert_id, (xmax = 0) as inserted`,
        [site.clientId, site.siteId, item.id, item.severity, item.title, item.evidence, item.provenance, JSON.stringify(item.actions), now],
      );
      if (rows[0]!.inserted) {
        opened++;
        await enqueue(tx, "alerts.notify", { clientId: site.clientId, alertId: rows[0]!.alert_id, event: "opened" });
      }
    }
    const { rows: gone } = await tx.query<{ alert_id: string }>(
      `update core.alerts set resolved_at = greatest(last_seen_at, $4)
        where client_id = $1 and site_id = $2 and resolved_at is null and not (rule = any($3))
        returning alert_id`,
      [site.clientId, site.siteId, items.map((i) => i.id), now],
    );
    for (const g of gone) await enqueue(tx, "alerts.notify", { clientId: site.clientId, alertId: g.alert_id, event: "resolved" });
    await tx.query(
      `insert into ops.alert_checks (client_id, site_id, checked_at) values ($1, $2, $3)
       on conflict (client_id, site_id) do update set checked_at = greatest(ops.alert_checks.checked_at, excluded.checked_at)`,
      [site.clientId, site.siteId, now],
    );
    return { opened, resolved: gone.length };
  });
}

/** Every live site (or only these, for tests). */
export async function evaluateAlerts(now = new Date(), only?: string[]): Promise<EvaluateResult> {
  const { rows: live } = await db().query<{ client_id: string; site_id: string }>("select client_id, site_id from ops.alert_sites()");
  const rows = only ? live.filter((r) => only.includes(r.site_id)) : live;
  const result: EvaluateResult = { sites: rows.length, opened: 0, resolved: 0, failed: 0 };
  for (const row of rows) {
    try {
      const r = await evaluateSite({ clientId: row.client_id, siteId: row.site_id }, now);
      result.opened += r.opened;
      result.resolved += r.resolved;
    } catch (err) {
      result.failed++;
      log.error(`alerts.evaluate: site ${row.site_id} failed:`, err);
    }
  }
  if (result.opened || result.resolved || result.failed) {
    log.info(`alerts.evaluate: ${result.sites} sites, ${result.opened} opened, ${result.resolved} resolved, ${result.failed} failed`);
  }
  return result;
}
