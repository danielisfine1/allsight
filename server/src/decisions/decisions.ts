// Decisions (04 §13, 06): a change a client made or plans to make. Create,
// edit, delete (soft: it can be restored), list (the UI's DecisionRow, with
// each one's evidence label), and read one with its full before/after. The
// affected URLs become the site's pages through ensurePage (first seen by
// "decision"); none means the whole site. The prompts it is about must be the
// site's. Every create, edit, delete and restore is kept as an event
// (core.decision_events): the decision page's history. A deleted decision is
// hidden from every read until it is restored. The UI's shapes are built in
// api/decisions.ts; detected changes come with robots.txt fetching.

import { RequestError, invalid, optionalLimit, optionalText, pgCode, pgConstraint, text, uuid, type Body } from "../http.ts";
import { ensurePage, siteRules } from "../pages.ts";
import { DECISION_CATEGORIES, METRIC_DEFINITIONS, PLATFORMS, type MetricId } from "../reference.ts";
import { absolute } from "../routes/pages.ts";
import { EDIT, READ, loadAccess, withTenant, type Tx } from "../tenant.ts";
import { todayIn } from "../api/dates.ts";
import { assess, evidenceMetric, type DecisionForEvidence } from "./evidence.ts";

export type DecisionRowDb = {
  decision_id: string;
  site_id: string;
  occurred_at: Date;
  ended_at: Date | null;
  title: string;
  description: string | null;
  category_id: string;
  status: "planned" | "done" | "reverted";
  source: "user" | "auto_detected" | "integration_action";
  responsible_user_id: string;
  responsible_name: string | null;
  expected_metric_id: string | null;
  expected_direction: string | null;
  expected_magnitude_pct: string | null;
  expected_horizon_days: number | null;
  notes: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: Date;
  deleted_at: Date | null;
  page_ids: string[];
  paths: string[];
  platforms: string[];
  prompt_ids: string[];
};

const SELECT = `
  select d.decision_id, d.site_id, d.occurred_at, d.ended_at, d.title, d.description, d.category_id, d.status, d.source,
         d.responsible_user_id, ru.name as responsible_name, d.expected_metric_id, d.expected_direction,
         d.expected_magnitude_pct::text, d.expected_horizon_days, d.notes, d.created_by, cu.name as created_by_name, d.created_at,
         d.deleted_at, coalesce(pg.page_ids, '{}') as page_ids, coalesce(pg.paths, '{}') as paths,
         coalesce(pl.platforms, '{}') as platforms, coalesce(pr.prompt_ids, '{}') as prompt_ids
    from core.decisions d
    left join auth."user" ru on ru.id = d.responsible_user_id
    left join auth."user" cu on cu.id = d.created_by
    left join lateral (
      select array_agg(p.page_id::text order by p.url_key) as page_ids,
             array_agg(case when p.host = h.host then p.path else p.url_key end order by p.url_key) as paths
        from core.decision_pages dp
        join core.pages p on p.client_id = dp.client_id and p.page_id = dp.page_id
        left join core.site_hosts h on h.client_id = p.client_id and h.site_id = p.site_id and h.is_primary and h.archived_at is null
       where dp.client_id = d.client_id and dp.decision_id = d.decision_id) pg on true
    left join lateral (
      select array_agg(platform_id order by platform_id) as platforms from core.decision_platforms dp
       where dp.client_id = d.client_id and dp.decision_id = d.decision_id) pl on true
    left join lateral (
      select array_agg(prompt_id::text order by prompt_id) as prompt_ids from core.decision_prompts dp
       where dp.client_id = d.client_id and dp.decision_id = d.decision_id) pr on true`;

export const forEvidence = (row: DecisionRowDb): DecisionForEvidence => ({
  id: row.decision_id,
  siteId: row.site_id,
  occurredAt: row.occurred_at,
  endedAt: row.ended_at,
  categoryId: row.category_id,
  expectedMetricId: row.expected_metric_id,
  pageIds: row.page_ids,
  platforms: row.platforms,
  promptIds: row.prompt_ids,
});

function toDetail(row: DecisionRowDb) {
  return {
    id: row.decision_id,
    siteId: row.site_id,
    at: row.occurred_at.toISOString(),
    endAt: row.ended_at?.toISOString() ?? null,
    title: row.title,
    description: row.description,
    category: row.category_id,
    status: row.status,
    source: row.source,
    affects: { urls: row.paths, platforms: row.platforms },
    responsible: { id: row.responsible_user_id, name: row.responsible_name },
    expectedOutcome: row.expected_metric_id
      ? { metric: row.expected_metric_id, direction: row.expected_direction, magnitudePct: row.expected_magnitude_pct === null ? null : Number(row.expected_magnitude_pct) }
      : null,
    evidenceMetric: evidenceMetric(forEvidence(row)),
    notes: row.notes,
    createdBy: { id: row.created_by, name: row.created_by_name },
    createdAt: row.created_at.toISOString(),
  };
}

/** A site's decisions, newest first. Deleted ones only with deleted: true (to restore one). */
export async function readDecisions(
  tx: Tx,
  clientId: string,
  siteId: string,
  options: { limit?: number; decisionId?: string; from?: Date; to?: Date; deleted?: boolean } = {},
) {
  const { rows } = await tx.query<DecisionRowDb>(
    `${SELECT}
      where d.client_id = $1 and d.site_id = $2 and ($3::uuid is null or d.decision_id = $3)
        and ($4::timestamptz is null or coalesce(d.ended_at, d.occurred_at) >= $4) and ($5::timestamptz is null or d.occurred_at < $5)
        and ($7 or d.deleted_at is null)
      order by d.occurred_at desc, d.decision_id desc
      limit $6`,
    [clientId, siteId, options.decisionId ?? null, options.from ?? null, options.to ?? null, options.limit ?? 300, options.deleted ?? false],
  );
  return rows;
}

export async function siteTimezone(tx: Tx, clientId: string, siteId: string): Promise<string> {
  const { rows } = await tx.query<{ timezone: string }>("select timezone from core.sites where client_id = $1 and site_id = $2", [clientId, siteId]);
  return rows[0]!.timezone;
}

function instant(body: Body, field: string): Date | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  const at = typeof value === "string" ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) throw invalid(`${field} must be an ISO date-time, such as 2026-10-19T09:30:00Z.`);
  return at;
}

const METRICS = new Set(METRIC_DEFINITIONS.map((d) => d.metric));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a decision says, checked: the body of a create or an edit. */
export type DecisionFields = {
  title: string;
  category: string;
  occurredAt: Date;
  endedAt: Date | null;
  status: "planned" | "done" | "reverted";
  description: string | null;
  notes: string | null;
  urls: string[];
  platforms: string[];
  prompts: string[];
  responsibleUserId: string | null;
  expected: { metric: MetricId; direction: string; magnitudePct: number | null; horizonDays: number | null } | null;
};

/**
 * { title, category, occurredAt?, endedAt?, status?, description?, notes?, urls?, platforms?, prompts?,
 *   responsibleUserId?, expectedOutcome?: { metric, direction: increase | decrease | no_change, magnitudePct?, horizonDays? } }
 */
export function parseDecision(body: Body): DecisionFields {
  const title = text(body, "title", 200);
  const category = text(body, "category", 50);
  if (!DECISION_CATEGORIES.some((c) => c.id === category)) throw invalid(`category must be one of: ${DECISION_CATEGORIES.map((c) => c.id).join(", ")}.`);
  const occurredAt = instant(body, "occurredAt") ?? new Date();
  const endedAt = instant(body, "endedAt") ?? null;
  if (endedAt && endedAt <= occurredAt) throw invalid("endedAt must be after occurredAt.");
  const status = body.status ?? (occurredAt > new Date() ? "planned" : "done");
  if (status !== "planned" && status !== "done" && status !== "reverted") throw invalid('status must be "planned", "done" or "reverted".');
  const description = optionalText(body, "description", 5000) ?? null;
  const notes = optionalText(body, "notes", 5000) ?? null;
  const urls = body.urls ?? [];
  if (!Array.isArray(urls) || urls.length > 50 || urls.some((u) => typeof u !== "string" || !u.trim() || u.length > 8000)) {
    throw invalid("urls must be a list of up to 50 URLs or paths on the site.");
  }
  const platforms = body.platforms ?? [];
  if (!Array.isArray(platforms) || platforms.some((p) => !PLATFORMS.some((known) => known.id === p))) {
    throw invalid(`platforms must list platform ids: ${PLATFORMS.map((p) => p.id).join(", ")}.`);
  }
  const prompts = body.prompts ?? [];
  if (!Array.isArray(prompts) || prompts.length > 50 || prompts.some((p) => typeof p !== "string" || !UUID.test(p))) {
    throw invalid("prompts must be a list of up to 50 prompt ids.");
  }
  const responsibleUserId = body.responsibleUserId == null ? null : uuid(body, "responsibleUserId");
  let expected: DecisionFields["expected"] = null;
  if (body.expectedOutcome != null) {
    const e = body.expectedOutcome as Record<string, unknown>;
    if (typeof e !== "object" || !METRICS.has(e.metric as MetricId) || !["increase", "decrease", "no_change"].includes(e.direction as string)) {
      throw invalid("expectedOutcome must be { metric, direction: increase | decrease | no_change, magnitudePct?, horizonDays? }.");
    }
    if (e.magnitudePct != null && (typeof e.magnitudePct !== "number" || !Number.isFinite(e.magnitudePct))) throw invalid("magnitudePct must be a number.");
    if (e.horizonDays != null && (typeof e.horizonDays !== "number" || !Number.isInteger(e.horizonDays) || e.horizonDays < 1 || e.horizonDays > 365)) {
      throw invalid("horizonDays must be a whole number of days from 1 to 365.");
    }
    expected = {
      metric: e.metric as MetricId,
      direction: e.direction as string,
      magnitudePct: (e.magnitudePct as number | undefined) ?? null,
      horizonDays: (e.horizonDays as number | undefined) ?? null,
    };
  }
  return {
    title,
    category,
    occurredAt,
    endedAt,
    status,
    description,
    notes,
    urls: [...new Set(urls as string[])],
    platforms: [...new Set(platforms as string[])],
    prompts: [...new Set((prompts as string[]).map((p) => p.toLowerCase()))],
    responsibleUserId,
    expected,
  };
}

/** A decision's pages, platforms and prompts, replaced whole. */
async function writeScope(tx: Tx, clientId: string, siteId: string, decisionId: string, fields: DecisionFields) {
  const site = (await siteRules(tx, siteId))!;
  if (fields.prompts.length) {
    const { rows } = await tx.query<{ n: number }>(
      "select count(*)::int as n from core.prompts where client_id = $1 and site_id = $2 and prompt_id = any($3::uuid[])",
      [clientId, siteId, fields.prompts],
    );
    if (rows[0]!.n !== fields.prompts.length) throw invalid("prompts must be prompts of this site.");
  }
  await tx.query("delete from core.decision_pages where client_id = $1 and decision_id = $2", [clientId, decisionId]);
  await tx.query("delete from core.decision_platforms where client_id = $1 and decision_id = $2", [clientId, decisionId]);
  await tx.query("delete from core.decision_prompts where client_id = $1 and decision_id = $2", [clientId, decisionId]);
  const seenAt = fields.occurredAt < new Date() ? fields.occurredAt : new Date();
  for (const url of fields.urls) {
    const { page } = await ensurePage(tx, site, absolute(url, site.primaryHost), "decision", seenAt);
    await tx.query(
      "insert into core.decision_pages (client_id, site_id, decision_id, page_id) values ($1, $2, $3, $4) on conflict do nothing",
      [clientId, siteId, decisionId, page.id],
    );
  }
  for (const platform of fields.platforms) {
    await tx.query("insert into core.decision_platforms (client_id, decision_id, platform_id) values ($1, $2, $3)", [clientId, decisionId, platform]);
  }
  for (const prompt of fields.prompts) {
    await tx.query("insert into core.decision_prompts (client_id, site_id, decision_id, prompt_id) values ($1, $2, $3, $4)", [clientId, siteId, decisionId, prompt]);
  }
}

/** One line of a decision's history. */
export async function recordEvent(tx: Tx, clientId: string, decisionId: string, userId: string, what: string) {
  await tx.query("insert into core.decision_events (client_id, decision_id, user_id, what) values ($1, $2, $3, $4)", [clientId, decisionId, userId, what.slice(0, 500)]);
}

/** Inserts a decision, its scope and its "Logged" event; returns its id. */
export async function insertDecision(tx: Tx, clientId: string, siteId: string, userId: string, fields: DecisionFields): Promise<string> {
  const responsible = fields.responsibleUserId ?? userId;
  if (responsible !== userId && !(await loadAccess(responsible)).clients.has(clientId)) {
    throw invalid("responsibleUserId must be someone with access to this client.");
  }
  let decisionId: string;
  try {
    const { rows } = await tx.query<{ decision_id: string }>(
      `insert into core.decisions
         (client_id, site_id, occurred_at, ended_at, title, description, category_id, status, responsible_user_id,
          expected_metric_id, expected_direction, expected_magnitude_pct, expected_horizon_days, notes, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning decision_id`,
      [clientId, siteId, fields.occurredAt, fields.endedAt, fields.title, fields.description, fields.category, fields.status, responsible,
        fields.expected?.metric ?? null, fields.expected?.direction ?? null, fields.expected?.magnitudePct ?? null,
        fields.expected?.horizonDays ?? null, fields.notes, userId],
    );
    decisionId = rows[0]!.decision_id;
  } catch (err) {
    if (pgCode(err) === "23503" && pgConstraint(err)?.includes("responsible")) throw invalid("responsibleUserId isn't a user.");
    throw err;
  }
  await writeScope(tx, clientId, siteId, decisionId, fields);
  await recordEvent(tx, clientId, decisionId, userId, "Logged");
  return decisionId;
}

const categoryLabel = (id: string) => DECISION_CATEGORIES.find((c) => c.id === id)?.label ?? id;
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** What an edit changed, in the words the history shows: "Changed the title, category to Structured data". */
export function describeEdit(before: DecisionRowDb, after: DecisionRowDb): string {
  const parts: string[] = [];
  if (before.title !== after.title) parts.push("title");
  if (before.occurred_at.getTime() !== after.occurred_at.getTime()) parts.push("date");
  if ((before.ended_at?.getTime() ?? null) !== (after.ended_at?.getTime() ?? null)) parts.push("end date");
  if (before.category_id !== after.category_id) parts.push(`category to ${categoryLabel(after.category_id)}`);
  if (before.status !== after.status) parts.push(`status to ${after.status}`);
  if (!same(before.page_ids, after.page_ids) || !same(before.platforms, after.platforms) || !same(before.prompt_ids, after.prompt_ids)) parts.push("scope");
  const expected = (r: DecisionRowDb) => [r.expected_metric_id, r.expected_direction, r.expected_magnitude_pct, r.expected_horizon_days].join("|");
  if (expected(before) !== expected(after)) parts.push("expected outcome");
  if ((before.description ?? "") !== (after.description ?? "")) parts.push("description");
  if ((before.notes ?? "") !== (after.notes ?? "")) parts.push("notes");
  return parts.length ? `Changed ${parts.join(", ")}` : "Saved without changes";
}

/** Replaces what a live decision says; null when there is no such live decision. Writes the history line. */
export async function updateDecisionRow(tx: Tx, clientId: string, siteId: string, userId: string, decisionId: string, fields: DecisionFields): Promise<DecisionRowDb | null> {
  const [before] = await readDecisions(tx, clientId, siteId, { decisionId });
  if (!before) return null;
  await tx.query(
    `update core.decisions
        set occurred_at = $3, ended_at = $4, title = $5, description = $6, category_id = $7, status = $8,
            expected_metric_id = $9, expected_direction = $10, expected_magnitude_pct = $11, expected_horizon_days = $12, notes = $13
      where client_id = $1 and decision_id = $2`,
    [clientId, decisionId, fields.occurredAt, fields.endedAt, fields.title, fields.description, fields.category, fields.status,
      fields.expected?.metric ?? null, fields.expected?.direction ?? null, fields.expected?.magnitudePct ?? null,
      fields.expected?.horizonDays ?? null, fields.notes],
  );
  await writeScope(tx, clientId, siteId, decisionId, fields);
  const [after] = await readDecisions(tx, clientId, siteId, { decisionId });
  await recordEvent(tx, clientId, decisionId, userId, describeEdit(before, after!));
  return after!;
}

/** Hides a live decision everywhere (soft delete); returns it as it was, or null. */
export async function deleteDecisionRow(tx: Tx, clientId: string, siteId: string, userId: string, decisionId: string): Promise<DecisionRowDb | null> {
  const [row] = await readDecisions(tx, clientId, siteId, { decisionId });
  if (!row) return null;
  await tx.query("update core.decisions set deleted_at = now(), deleted_by = $3 where client_id = $1 and decision_id = $2", [clientId, decisionId, userId]);
  await recordEvent(tx, clientId, decisionId, userId, "Deleted");
  return row;
}

/** Brings a deleted decision back; false when there is no such decision. Restoring a live one changes nothing. */
export async function restoreDecisionRow(tx: Tx, clientId: string, siteId: string, userId: string, decisionId: string): Promise<boolean> {
  const [row] = await readDecisions(tx, clientId, siteId, { decisionId, deleted: true });
  if (!row) return false;
  if (row.deleted_at) {
    await tx.query("update core.decisions set deleted_at = null, deleted_by = null where client_id = $1 and decision_id = $2", [clientId, decisionId]);
    await recordEvent(tx, clientId, decisionId, userId, "Restored");
  }
  return true;
}

/** Records a decision: { siteId, title, category, occurredAt?, endedAt?, status?, description?, urls?, platforms?, prompts?, responsibleUserId?, expectedOutcome?, notes? }. */
export async function createDecision(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const fields = parseDecision(body);
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const decisionId = await insertDecision(tx, clientId!, siteId, userId, fields);
    const [row] = await readDecisions(tx, clientId!, siteId, { decisionId });
    const timezone = await siteTimezone(tx, clientId!, siteId);
    return { decision: toDetail(row!), assessment: await assess(tx, clientId!, timezone, forEvidence(row!), todayIn(timezone)) };
  });
}

/** One decision with its before/after. */
export async function getDecision(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const decisionId = uuid(body, "decisionId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const [row] = await readDecisions(tx, clientId!, siteId, { decisionId });
    if (!row) throw new RequestError(404, "not_found", "No such decision on this site.");
    const timezone = await siteTimezone(tx, clientId!, siteId);
    return { decision: toDetail(row), assessment: await assess(tx, clientId!, timezone, forEvidence(row), todayIn(timezone)) };
  }, { snapshot: true });
}

/** lib/data getDecisions: the newest decisions as DecisionRow[], each with its evidence label. */
export async function listDecisionRows(body: Body) {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const limit = optionalLimit(body, "limit", 50, 300);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const timezone = await siteTimezone(tx, clientId!, siteId);
    const today = todayIn(timezone);
    const rows = await readDecisions(tx, clientId!, siteId, { limit });
    const out = [];
    for (const row of rows) {
      const assessment = row.status === "planned" ? null : await assess(tx, clientId!, timezone, forEvidence(row), today);
      out.push({
        id: row.decision_id,
        at: row.occurred_at.toISOString(),
        title: row.title,
        category: row.category_id,
        status: row.status,
        source: row.source,
        affects: row.paths,
        ...(assessment ? { evidence: assessment.evidence, evidenceMetric: assessment.metric } : {}),
      });
    }
    return out;
  }, { snapshot: true });
}
