// Decisions (07): the list, one decision with its evidence, changes:
// lib/data/decisions.ts. The UI's shapes (lib/data/types.ts) built on
// decisions/decisions.ts (the rows, the history, the soft delete) and
// decisions/evidence.ts (before_after@1):
//
//   list      every live decision, newest first, with its evidence label,
//             expected outcome, who logged it and the primary assessment's
//             observed change
//   detail    the decision with its history, an assessment per metric it is
//             about (its evidence metric first), each with the metric's
//             daily series over both windows from the same rollups; the
//             named pages' crawler requests in those windows; everything on
//             the time axis around it. What it meant for the business needs
//             GA4 (not connected yet): null.
//   add, update, delete, restore   from the UI's DecisionInput
//   detected changes   robots.txt changes from AllSight's daily fetch (D21,
//             readiness/access.ts): the ones to review on the list, one by
//             its "ac_…" id, dismissed or back to review; logging one as a
//             decision (detectedChangeId) marks it logged and the decision
//             auto_detected
//
// The UI's expected direction (up, down, none) is stored as increase,
// decrease, no_change.

import { invalid, RequestError, text, uuid, type Body, type Route } from "../http.ts";
import {
  deleteDecisionRow,
  forEvidence,
  insertDecision,
  parseDecision,
  readDecisions,
  restoreDecisionRow,
  updateDecisionRow,
  type DecisionRowDb,
} from "../decisions/decisions.ts";
import { assess, assessedMetrics, dailyValues, RATE_METRICS, type Assessment } from "../decisions/evidence.ts";
import { metricDefinition, PLATFORMS } from "../reference.ts";
import { EDIT, READ, withTenant, type Tx } from "../tenant.ts";
import { readAnnotations } from "./annotations.ts";
import type {
  Confounder,
  Decision,
  DecisionCategory,
  DecisionDetail,
  DecisionInput,
  DecisionList,
  DetectedChange,
  ExpectedOutcome,
  GapReason,
  ImpactAssessment,
  IsoDate,
  MetricId,
  PlatformId,
  Point,
  Provenance,
  Series,
  SourceId,
} from "./contract.ts";
import { addDays, diffDays } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import { detectedChanges, markLogged, reviewChange } from "../readiness/access.ts";
import { crawlerSource, siteInfo, type CrawlerSource, type SiteInfo } from "./sources.ts";
import { wilson } from "./stats.ts";

const TO_DIRECTION: Record<ExpectedOutcome["direction"], string> = { up: "increase", down: "decrease", none: "no_change" };
const FROM_DIRECTION: Record<string, ExpectedOutcome["direction"]> = { increase: "up", decrease: "down", no_change: "none" };
/** A horizon nobody gave: the assessment's own window. */
const DEFAULT_HORIZON_DAYS = 28;

const platformName = (id: string) => PLATFORMS.find((p) => p.id === id)?.name ?? id;
const uiPlatforms = (ids: string[]) => ids.filter(isUiPlatform) as PlatformId[];

// ---- input -------------------------------------------------------------------

/** The UI's DecisionInput as the body decisions/decisions.ts parses (checked there). */
function fromInput(value: unknown): Body {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("decision must be an object: { title, occurredAt, category, status, affects, … }.");
  const d = value as Partial<DecisionInput>;
  const affects = (d.affects ?? {}) as Partial<DecisionInput["affects"]>;
  let expectedOutcome: Body | null = null;
  if (d.expected) {
    const direction = TO_DIRECTION[d.expected.direction];
    if (!direction) throw invalid("expected.direction must be up, down or none.");
    expectedOutcome = { metric: d.expected.metric, direction, horizonDays: d.expected.horizonDays };
  }
  return {
    title: d.title,
    category: d.category,
    occurredAt: d.occurredAt,
    endedAt: d.endAt ?? null,
    status: d.status,
    description: d.description ?? null,
    notes: d.notes ?? null,
    urls: affects.urls ?? [],
    platforms: affects.platforms ?? [],
    prompts: affects.prompts ?? [],
    expectedOutcome,
  };
}

// ---- shapes ------------------------------------------------------------------

function expectedOf(row: DecisionRowDb): ExpectedOutcome | undefined {
  const direction = row.expected_direction ? FROM_DIRECTION[row.expected_direction] : undefined;
  if (!row.expected_metric_id || !direction) return undefined;
  return { metric: row.expected_metric_id as MetricId, direction, horizonDays: row.expected_horizon_days ?? DEFAULT_HORIZON_DAYS };
}

const createdByOf = (row: DecisionRowDb) => row.created_by_name ?? "A former member";

/** The UI's Decision, with its history (the events; a decision logged before events existed has one "Logged" line). */
async function toDecision(tx: Tx, clientId: string, row: DecisionRowDb): Promise<Decision> {
  const { rows: events } = await tx.query<{ at: Date; what: string; name: string | null }>(
    `select e.at, e.what, u.name from core.decision_events e left join auth."user" u on u.id = e.user_id
      where e.client_id = $1 and e.decision_id = $2 order by e.at, e.decision_event_id`,
    [clientId, row.decision_id],
  );
  const expected = expectedOf(row);
  return {
    id: row.decision_id,
    title: row.title,
    occurredAt: row.occurred_at.toISOString(),
    ...(row.ended_at ? { endAt: row.ended_at.toISOString() } : {}),
    category: row.category_id as DecisionCategory,
    status: row.status,
    affects: { urls: row.paths, prompts: row.prompt_ids, platforms: uiPlatforms(row.platforms) },
    ...(row.description ? { description: row.description } : {}),
    ...(expected ? { expected } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    source: row.source,
    createdBy: createdByOf(row),
    createdAt: row.created_at.toISOString(),
    history: events.length
      ? events.map((e) => ({ at: e.at.toISOString(), by: e.name ?? "A former member", what: e.what }))
      : [{ at: row.created_at.toISOString(), by: createdByOf(row), what: "Logged" }],
  };
}

/** The current text of each of the site's prompts, for "affects" lists. */
async function promptTexts(tx: Tx, clientId: string, siteId: string): Promise<Map<string, string>> {
  const { rows } = await tx.query<{ prompt_id: string; text: string }>(
    `select p.prompt_id::text, v.text from core.prompts p
       join lateral (select text from core.prompt_versions pv where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                      order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
      where p.client_id = $1 and p.site_id = $2`,
    [clientId, siteId],
  );
  return new Map(rows.map((r) => [r.prompt_id, r.text]));
}

const isRate = (metric: MetricId) => RATE_METRICS.includes(metric);

/** What an assessment of this metric is measured on, as the UI names it ("/order", "All pages", "2 prompts · OpenAI"). */
function scopeOf(row: DecisionRowDb, metric: MetricId): string {
  const platforms = row.platforms.length ? row.platforms.map(platformName).join(", ") : null;
  let what: string;
  if (metric.startsWith("crawler_")) what = row.paths.length ? row.paths.join(", ") : "All pages";
  else what = row.prompt_ids.length ? `${row.prompt_ids.length} prompt${row.prompt_ids.length === 1 ? "" : "s"}` : "All prompts";
  return platforms ? `${what} · ${platforms}` : what;
}

function sourceOf(metric: MetricId, crawl: CrawlerSource): SourceId {
  if (metric.startsWith("crawler_")) return crawl;
  return metric.startsWith("ai_") ? "ga4" : "prompt_runs";
}

type Window = { from: IsoDate; to: IsoDate };

/** The metric's daily values over both windows (up to yesterday), in the contract's envelope: the same rollups the assessment reads. */
async function seriesOf(tx: Tx, site: SiteInfo, row: DecisionRowDb, metric: MetricId, crawl: CrawlerSource, range: Window): Promise<Series | null> {
  if (!metric.startsWith("crawler_") && !["citations", "citation_rate", "mention_rate", "runs"].includes(metric)) return null;
  const to = range.to < addDays(site.today, -1) ? range.to : addDays(site.today, -1);
  if (range.from > to) return null;
  const rate = isRate(metric);
  const daily = await dailyValues(tx, site.clientId, forEvidence(row), metric, range.from, to);
  const days = [...daily.entries()].sort(([a], [b]) => a.localeCompare(b));
  const points: Point[] = days
    .filter(([, d]) => !rate || d.n > 0)
    .map(([t, d]) => (rate ? { t, v: d.k / d.n, k: d.k, n: d.n, ...wilson(d.k, d.n) } : { t, v: d.k }));
  if (!points.length) return null;

  // Crawler days the source isn't final for are gaps, with the coverage's reason; answer days without runs are simply empty.
  const gaps: Series["gaps"] = [];
  if (metric.startsWith("crawler_")) {
    const { rows: coverage } = await tx.query<{ day: string; state: string; reason: GapReason | null }>(
      "select day::text as day, state, reason from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3 and day between $4 and $5",
      [site.clientId, site.siteId, crawl, range.from, to],
    );
    const { rows: history } = await tx.query<{ day: string | null }>(
      "select min(day)::text as day from rollup.source_coverage_day where client_id = $1 and site_id = $2 and source = $3 and state <> 'gap'",
      [site.clientId, site.siteId, crawl],
    );
    const byDay = new Map(coverage.map((c) => [c.day, c]));
    const historyFrom = history[0]?.day ?? null;
    for (let day = range.from; day <= to; day = addDays(day, 1)) {
      if (daily.has(day)) continue;
      const c = byDay.get(day);
      const reason: GapReason = c?.state === "gap" && c.reason ? c.reason : !historyFrom || day < historyFrom ? "before_history" : "source_delay";
      const last = gaps.at(-1);
      if (last && last.reason === reason && addDays(last.to, 1) === day) last.to = day;
      else gaps.push({ from: day, to: day, reason });
    }
  }

  const source = sourceOf(metric, crawl);
  const definition = metricDefinition(metric, source);
  const k = days.reduce((s, [, d]) => s + d.k, 0);
  const n = days.reduce((s, [, d]) => s + d.n, 0);
  return {
    metric,
    key: {},
    source,
    provenance: definition.provenance,
    qualifiers: [...definition.qualifiers, ...(rate && n < 10 ? (["low_n"] as const) : [])],
    unit: definition.unit,
    definitionVersion: `${metric}@${definition.version}`,
    points,
    total: rate ? { v: n ? k / n : 0, k, n, ...wilson(k, n), method: "wilson" } : { v: k },
    unsupportedFilters: [],
    gaps,
  };
}

/** One before_after@1 assessment as the UI's ImpactAssessment. Counts are shown as totals over the days with data. */
async function toImpact(tx: Tx, site: SiteInfo, row: DecisionRowDb, a: Assessment, crawl: CrawlerSource): Promise<ImpactAssessment> {
  const rate = isRate(a.metric);
  const yesterday = addDays(site.today, -1);
  const { before, after, settleDays } = a.windows;
  // The after window so far, once it has started.
  const afterSoFar = { from: after.from, to: after.to > yesterday && after.from <= yesterday ? yesterday : after.to };
  const side = (s: Assessment["before"]) => {
    if (s.v === null) return null;
    if (rate) return { v: s.v, k: Math.round(s.v * (s.n ?? 0)), n: s.n ?? 0 };
    return { v: Math.round(s.v * s.days) };
  };
  const effect = a.estimatedEffect;
  const length = diffDays(before.from, before.to) + 1;
  const confounders: Confounder[] = a.confounders.map((c) => ({ type: c.type, title: c.note, at: c.at, ref: c.ref }));
  return {
    decisionId: a.decisionId,
    metric: a.metric,
    provenance: metricDefinition(a.metric, sourceOf(a.metric, crawl)).provenance as Provenance,
    scope: scopeOf(row, a.metric),
    windows: { before, after: afterSoFar, settling: { from: addDays(before.to, 1), to: addDays(after.from, -1) } },
    before: side(a.before),
    after: side(a.after),
    observedChange: a.observedChange,
    // A count's interval is relative (a share of the before level) unless the before level was zero.
    interval: effect && (rate || effect.pct !== null) ? { lo: effect.lo, hi: effect.hi } : null,
    confounders,
    evidence: a.evidence,
    evidenceText: a.evidenceText,
    method: `before/after, windows ${length} d vs ${length} d, ${settleDays} d settling excluded on each side of the change`,
    methodVersion: a.methodVersion,
    computedAt: a.computedAt,
    series: await seriesOf(tx, site, row, a.metric, crawl, { from: before.from, to: after.to }),
  };
}

// ---- reads -------------------------------------------------------------------

/** POST /internal/decisions/list { userId, siteId } → DecisionList. */
async function list(body: Body): Promise<DecisionList> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const site = await siteInfo(tx, clientId!, siteId);
    const texts = await promptTexts(tx, clientId!, siteId);
    const decisions: DecisionList["decisions"] = [];
    for (const row of await readDecisions(tx, clientId!, siteId)) {
      const a = row.status === "planned" ? null : await assess(tx, clientId!, site.timezone, forEvidence(row), site.today);
      const expected = expectedOf(row);
      decisions.push({
        id: row.decision_id,
        at: row.occurred_at.toISOString(),
        title: row.title,
        category: row.category_id as DecisionCategory,
        status: row.status,
        source: row.source,
        affects: [...row.paths, ...row.platforms.map(platformName), ...row.prompt_ids.map((id) => texts.get(id) ?? id)].slice(0, 6),
        ...(a ? { evidence: a.evidence, evidenceMetric: a.metric } : {}),
        ...(row.ended_at ? { endAt: row.ended_at.toISOString() } : {}),
        ...(expected ? { expected } : {}),
        createdBy: createdByOf(row),
        affectsPlatforms: uiPlatforms(row.platforms),
        observed: a?.observedChange ? { ...a.observedChange, rate: isRate(a.metric) } : null,
      });
    }
    return { decisions, toReview: await detectedChanges(tx, site, { status: "to_review" }) };
  }, { snapshot: true });
}

/** POST /internal/decisions/detail { userId, siteId, decisionId } → DecisionDetail. */
async function detail(body: Body): Promise<DecisionDetail> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const decisionId = uuid(body, "decisionId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const [row] = await readDecisions(tx, clientId!, siteId, { decisionId });
    if (!row) throw new RequestError(404, "not_found", "No such decision on this site.");
    const site = await siteInfo(tx, clientId!, siteId);
    const crawl = await crawlerSource(tx, site);
    const now = new Date();
    // A planned change still to come has nothing to assess.
    const metrics = row.status === "planned" && row.occurred_at > now ? [] : assessedMetrics(forEvidence(row));
    const assessments: ImpactAssessment[] = [];
    for (const metric of metrics) {
      assessments.push(await toImpact(tx, site, row, await assess(tx, clientId!, site.timezone, forEvidence(row), site.today, now, metric), crawl));
    }

    // Each named page's crawler requests in the crawler assessment's windows (final days only, like the assessment).
    let affectedPages: DecisionDetail["affectedPages"] = [];
    const crawled = assessments.find((a) => a.metric === "crawler_requests");
    if (crawled && row.page_ids.length) {
      const { before, after } = crawled.windows;
      const { rows } = await tx.query<{ page_id: string; before: number; after: number }>(
        `select r.page_id::text,
                coalesce(sum(r.requests) filter (where r.day between $3 and $4), 0)::float8 as before,
                coalesce(sum(r.requests) filter (where r.day between $5 and $6), 0)::float8 as after
           from rollup.crawl_page_day r
           join rollup.source_coverage_day c on c.client_id = r.client_id and c.site_id = r.site_id and c.source = r.source and c.day = r.day and c.state = 'final'
          where r.client_id = $1 and r.site_id = $2 and r.source = $7 and r.verification <> 'failed' and r.page_id = any($8::bigint[])
            and ($9::text[] is null or r.platform_id = any($9)) and r.day between $3 and $6
          group by 1`,
        [clientId, siteId, before.from, before.to, after.from, after.to, crawl, row.page_ids, row.platforms.length ? row.platforms : null],
      );
      affectedPages = row.page_ids
        .map((pageId, i) => {
          const r = rows.find((x) => x.page_id === pageId);
          return { pageId, path: row.paths[i]!, before: r?.before ?? 0, after: r?.after ?? 0, metric: "crawler_requests" as const };
        })
        .sort((x, y) => y.before + y.after - (x.before + x.after))
        .slice(0, 12);
    }

    const from = assessments.length ? assessments.map((a) => a.windows.before.from).sort()[0]! : row.occurred_at.toISOString().slice(0, 10);
    const ends = assessments.map((a) => (a.windows.after.to > site.today ? site.today : a.windows.after.to));
    const to = ends.length ? ends.sort().at(-1)! : site.today;
    return {
      decision: await toDecision(tx, clientId!, row),
      assessments,
      // What it meant for the business is AI-referred visits: GA4 isn't connected yet.
      business: null,
      affectedPages,
      annotations: await readAnnotations(tx, site, from < to ? from : to, to),
    };
  }, { snapshot: true });
}

// ---- changes -----------------------------------------------------------------

/** POST /internal/decisions/add { userId, siteId, decision: DecisionInput } → Decision. */
async function add(body: Body): Promise<Decision> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const fields = parseDecision(fromInput(body.decision));
  const detected = (body.decision as Partial<DecisionInput>).detectedChangeId;
  if (detected !== undefined && (typeof detected !== "string" || detected.length > 100)) throw invalid("detectedChangeId must be a detected change's id.");
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const decisionId = await insertDecision(tx, clientId!, siteId, userId, fields);
    // Logged from a detected change: the change is the decision's now.
    if (detected && (await markLogged(tx, { clientId: clientId!, siteId }, detected, decisionId, userId))) {
      await tx.query("update core.decisions set source = 'auto_detected' where client_id = $1 and decision_id = $2", [clientId, decisionId]);
    }
    const [row] = await readDecisions(tx, clientId!, siteId, { decisionId });
    return toDecision(tx, clientId!, row!);
  });
}

/** POST /internal/decisions/update { userId, siteId, decisionId, decision: DecisionInput } → Decision; 404 when it is gone. */
async function update(body: Body): Promise<Decision> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const decisionId = uuid(body, "decisionId");
  const fields = parseDecision(fromInput(body.decision));
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const row = await updateDecisionRow(tx, clientId!, siteId, userId, decisionId, fields);
    if (!row) throw new RequestError(404, "not_found", "No such decision on this site.");
    return toDecision(tx, clientId!, row);
  });
}

/** POST /internal/decisions/delete { userId, siteId, decisionId } → the Decision as it was (for Undo); 404 when it is gone. */
async function remove(body: Body): Promise<Decision> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const decisionId = uuid(body, "decisionId");
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const [row] = await readDecisions(tx, clientId!, siteId, { decisionId });
    if (!row) throw new RequestError(404, "not_found", "No such decision on this site.");
    const decision = await toDecision(tx, clientId!, row);
    await deleteDecisionRow(tx, clientId!, siteId, userId, decisionId);
    return decision;
  });
}

/** POST /internal/decisions/restore { userId, siteId, decisionId } → { restored: true }; 404 when there is no such decision. */
async function restore(body: Body): Promise<{ restored: true }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const decisionId = uuid(body, "decisionId");
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    if (!(await restoreDecisionRow(tx, clientId!, siteId, userId, decisionId))) throw new RequestError(404, "not_found", "No such decision on this site.");
    return { restored: true as const };
  });
}

/** POST /internal/detected-changes/get { userId, siteId, id } → DetectedChange; 404 when there's no such change. */
async function detectedChange(body: Body): Promise<DetectedChange> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const id = text(body, "id", 100);
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
    const [change] = await detectedChanges(tx, await siteInfo(tx, clientId!, siteId), { id });
    if (!change) throw new RequestError(404, "not_found", "No such detected change on this site.");
    return change;
  }, { snapshot: true });
}

/** POST /internal/detected-changes/review { userId, siteId, id, status: dismissed | to_review } → DetectedChange; a logged one stays logged. */
async function reviewDetectedChange(body: Body): Promise<DetectedChange> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const id = text(body, "id", 100);
  if (body.status !== "dismissed" && body.status !== "to_review") throw invalid('status must be "dismissed" or "to_review".');
  const status = body.status;
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId }) => {
    const change = await reviewChange(tx, await siteInfo(tx, clientId!, siteId), id, status, userId);
    if (!change) throw new RequestError(404, "not_found", "No such detected change on this site.");
    return change;
  });
}

export const decisionRoutes: Route[] = [
  ["/internal/decisions/list", list],
  ["/internal/decisions/detail", detail],
  ["/internal/decisions/add", add],
  ["/internal/decisions/update", update],
  ["/internal/decisions/delete", remove],
  ["/internal/decisions/restore", restore],
  ["/internal/detected-changes/get", detectedChange],
  ["/internal/detected-changes/review", reviewDetectedChange],
];
