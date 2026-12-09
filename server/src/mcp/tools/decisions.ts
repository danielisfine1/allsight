// list_decisions, get_decision and log_decision: decisions and their
// before/after evidence (06), through decisions/decisions.ts, the functions
// behind /internal/rows/decision, /internal/decisions/get and
// /internal/decisions/create. The evidence comes as its code, its badge and
// its sentence, verbatim (06 §8): never reworded, and never a claim that a
// decision caused a change. log_decision is the one tool that writes; a
// read-only token doesn't get it, and a role without EDIT is refused.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { createDecision, forEvidence, getDecision, listDecisionRows, readDecisions } from "../../decisions/decisions.ts";
import { assess, evidenceMetric, type Assessment } from "../../decisions/evidence.ts";
import { RequestError } from "../../http.ts";
import { DECISION_CATEGORIES, METRIC_DEFINITIONS, type MetricId } from "../../reference.ts";
import { withTenant, type Tx } from "../../tenant.ts";
import { resolveSite, siteArg } from "../args.ts";
import { EVIDENCE_BADGES, IsoDay, METRIC_LABELS, Provenance, provenanceNote } from "../shapes.ts";
import type { Principal } from "../tokens.ts";
import { addTool } from "../tool.ts";

const categoryLabel = (id: string) => DECISION_CATEGORIES.find((c) => c.id === id)?.label ?? id;

const EvidenceLabel = z.object({
  code: z.string().describe("insufficient_data, no_detectable_change, change_confounded, correlated, supported_by_control or randomized."),
  badge: z.string().describe("The label to show, verbatim."),
  metric: z.string(),
  metricLabel: z.string(),
});

export const DecisionBrief = z.object({
  id: z.string(),
  title: z.string(),
  category: z.string(),
  categoryLabel: z.string(),
  status: z.string().describe("planned, done or reverted."),
  at: z.string().describe("When it happened (or is planned), ISO 8601."),
  source: z.string(),
  affects: z.array(z.string()).describe("Affected pages; empty means the whole site."),
  evidence: EvidenceLabel.nullable().describe("null for a planned decision: there is nothing to assess yet."),
});
type DecisionBriefOut = z.infer<typeof DecisionBrief>;

const label = (code: string, metric: string): z.infer<typeof EvidenceLabel> => ({
  code,
  badge: EVIDENCE_BADGES[code] ?? code,
  metric,
  metricLabel: METRIC_LABELS[metric as MetricId] ?? metric,
});

const Window = z.object({ from: IsoDay, to: IsoDay });
const Side = z.object({ value: z.number().nullable(), n: z.number().optional(), days: z.number() });

const AssessmentOut = z.object({
  ...EvidenceLabel.shape,
  text: z.string().describe("The evidence sentence, verbatim, with its method and windows."),
  provenance: Provenance,
  provenanceNote: z.string(),
  method: z.string(),
  windows: z.object({ before: Window, after: Window, settleDays: z.number() }),
  before: Side,
  after: Side,
  observedChange: z.object({ abs: z.number(), pct: z.number().nullable() }).nullable(),
  estimatedEffect: z.object({ abs: z.number(), pct: z.number().nullable(), lo: z.number(), hi: z.number(), method: z.string() }).nullable(),
  confounders: z.array(z.object({ type: z.string(), ref: z.string(), note: z.string() })),
  computedAt: z.string(),
});

const DecisionOutput = z.object({
  decision: z.object({
    id: z.string(),
    siteId: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    category: z.string(),
    categoryLabel: z.string(),
    status: z.string(),
    source: z.string(),
    at: z.string(),
    endAt: z.string().nullable(),
    affects: z.object({ urls: z.array(z.string()), platforms: z.array(z.string()) }),
    expectedOutcome: z.object({ metric: z.string(), direction: z.string().nullable(), magnitudePct: z.number().nullable() }).nullable(),
    notes: z.string().nullable(),
    responsible: z.string().nullable(),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
  }),
  evidence: AssessmentOut,
  notes: z.array(z.string()),
});
type DecisionOut = z.infer<typeof DecisionOutput>;

const CAUSE_NOTE =
  "An evidence label says what a before/after comparison supports, nothing more. None of them says the decision caused a change; only a controlled test (\"Shown by a controlled test\", not available yet) could.";

function assessmentOut(a: Assessment): z.infer<typeof AssessmentOut> {
  return {
    ...label(a.evidence, a.metric),
    text: a.evidenceText,
    provenance: "estimated",
    provenanceNote: provenanceNote("estimated", "prompt_runs"),
    method: a.methodVersion,
    windows: a.windows,
    before: { value: a.before.v, ...(a.before.n === undefined ? {} : { n: a.before.n }), days: a.before.days },
    after: { value: a.after.v, ...(a.after.n === undefined ? {} : { n: a.after.n }), days: a.after.days },
    observedChange: a.observedChange,
    estimatedEffect: a.estimatedEffect,
    confounders: a.confounders.map(({ type, ref, note }) => ({ type, ref, note })),
    computedAt: a.computedAt,
  };
}

type Detail = Awaited<ReturnType<typeof getDecision>>;

function decisionOut({ decision: d, assessment }: Detail): DecisionOut {
  return {
    decision: {
      id: d.id,
      siteId: d.siteId,
      title: d.title,
      description: d.description,
      category: d.category,
      categoryLabel: categoryLabel(d.category),
      status: d.status,
      source: d.source,
      at: d.at,
      endAt: d.endAt,
      affects: d.affects,
      expectedOutcome: d.expectedOutcome,
      notes: d.notes,
      responsible: d.responsible.name,
      createdBy: d.createdBy.name,
      createdAt: d.createdAt,
    },
    evidence: assessmentOut(assessment),
    notes: [CAUSE_NOTE],
  };
}

/** The decisions that list a page, newest first, with their labels (for the Page profile). */
export async function decisionsOfPage(tx: Tx, clientId: string, siteId: string, timezone: string, today: string, pageId: string): Promise<DecisionBriefOut[]> {
  const { rows } = await tx.query<{ decision_id: string }>(
    `select d.decision_id from core.decision_pages dp
       join core.decisions d on d.client_id = dp.client_id and d.decision_id = dp.decision_id
      where dp.client_id = $1 and dp.site_id = $2 and dp.page_id = $3 and d.deleted_at is null
      order by d.occurred_at desc limit 20`,
    [clientId, siteId, pageId],
  );
  const out: DecisionBriefOut[] = [];
  for (const { decision_id } of rows) {
    const [row] = await readDecisions(tx, clientId, siteId, { decisionId: decision_id });
    if (!row) continue;
    const assessment = row.status === "planned" ? null : await assess(tx, clientId, timezone, forEvidence(row), today);
    out.push({
      id: row.decision_id,
      title: row.title,
      category: row.category_id,
      categoryLabel: categoryLabel(row.category_id),
      status: row.status,
      at: row.occurred_at.toISOString(),
      source: row.source,
      affects: row.paths,
      evidence: assessment ? label(assessment.evidence, assessment.metric) : null,
    });
  }
  return out;
}

/** The site of a decision the user can see; 404 otherwise, as if it didn't exist. */
async function siteOfDecision(userId: string, decisionId: string): Promise<string> {
  const siteId = await withTenant(userId, { all: true }, async (tx, { access }) => {
    const { rows } = await tx.query<{ site_id: string }>("select site_id from core.decisions where client_id = any($1) and decision_id = $2 and deleted_at is null", [
      [...access.clients.keys()],
      decisionId,
    ]);
    return rows[0]?.site_id;
  });
  if (!siteId) throw new RequestError(404, "not_found", "No such decision, or you don't have access to it.");
  return siteId;
}

const METRICS = [...new Set(METRIC_DEFINITIONS.map((d) => d.metric))] as [MetricId, ...MetricId[]];
const CATEGORIES = DECISION_CATEGORIES.map((c) => c.id) as [string, ...string[]];

export function registerDecisionTools(server: McpServer, principal: Principal) {
  const { userId } = principal;

  addTool(
    server,
    "list_decisions",
    {
      title: "List decisions",
      description:
        "The changes logged for a site (newest first): what was done, when, which pages, and each one's before/after evidence label (Not enough data, No detectable change, Changed with other changes in play, Changed after this decision). Use get_decision for the full evidence.",
      input: z.strictObject({ site: siteArg, limit: z.number().int().min(1).max(100).optional().describe("How many (default 25).") }),
      output: z.object({ decisions: z.array(DecisionBrief), notes: z.array(z.string()) }),
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      const rows = await listDecisionRows({ userId, siteId: site.id, limit: args.limit ?? 25 });
      return {
        decisions: rows.map((r) => ({
          id: r.id,
          title: r.title,
          category: r.category,
          categoryLabel: categoryLabel(r.category),
          status: r.status,
          at: r.at,
          source: r.source,
          affects: r.affects,
          evidence: r.evidence ? label(r.evidence, r.evidenceMetric ?? evidenceMetric({ categoryId: r.category, expectedMetricId: null })) : null,
        })),
        notes: [CAUSE_NOTE],
      };
    },
  );

  addTool(
    server,
    "get_decision",
    {
      title: "Decision and its evidence",
      description:
        "One decision with its before/after evidence: the metric, the windows compared, the values before and after, the change with its interval, the overlapping changes (confounders), and the evidence label and sentence, verbatim.",
      input: z.strictObject({ id: z.uuid().describe("The decision's id, from list_decisions or a page profile.") }),
      output: DecisionOutput,
    },
    async (args) => {
      const siteId = await siteOfDecision(userId, args.id);
      return decisionOut(await getDecision({ userId, siteId, decisionId: args.id }));
    },
  );

  if (principal.readOnly) return;

  addTool(
    server,
    "log_decision",
    {
      title: "Log a decision",
      description: `Record a change made (or planned) on a site, so AllSight can show its before/after evidence: for example "Added FAQ schema to /pricing" or "Allowed GPTBot in robots.txt". Logging is visible to everyone on the client's account. Categories: ${DECISION_CATEGORIES.map((c) => `${c.id} (${c.label})`).join(", ")}.`,
      input: z.strictObject({
        site: siteArg,
        title: z.string().min(1).max(200).describe("What changed, in a few words."),
        category: z.enum(CATEGORIES),
        affected_urls: z.array(z.string().min(1).max(8000)).max(50).optional().describe('Pages it affects: URLs or paths ("/pricing"). Leave out for the whole site.'),
        expected_outcome: z
          .strictObject({
            metric: z.enum(METRICS),
            direction: z.enum(["increase", "decrease", "no_change"]),
            magnitude_pct: z.number().optional().describe("The expected size of the change, in percent."),
          })
          .optional()
          .describe("What you expect to move; the evidence uses this metric."),
        notes: z.string().max(5000).optional(),
        occurred_at: z.string().max(40).optional().describe("When it happened, ISO 8601 (default now). A future date logs it as planned."),
      }),
      output: DecisionOutput,
      writes: true,
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      const created = await createDecision({
        userId,
        siteId: site.id,
        title: args.title,
        category: args.category,
        urls: args.affected_urls ?? [],
        ...(args.expected_outcome
          ? { expectedOutcome: { metric: args.expected_outcome.metric, direction: args.expected_outcome.direction, magnitudePct: args.expected_outcome.magnitude_pct ?? null } }
          : {}),
        ...(args.notes ? { notes: args.notes } : {}),
        ...(args.occurred_at ? { occurredAt: args.occurred_at } : {}),
      });
      return decisionOut(created);
    },
  );
}
