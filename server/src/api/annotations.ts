// lib/data getAnnotations (uiux contract-for-backend §9): everything that sits
// on a time axis for a site and range, up to 300.
//
//   decision   logged decisions overlapping the range (deleted ones aren't),
//              each with its evidence label for its metric and the metrics
//              its category is about (decisions/evidence.ts)
//   data_gap   days a source should have data and doesn't, for a reason
//              worth showing (a failed sync, a rejected token, the budget
//              running out), merged into ranges, so the rail and the chart
//              agree. Days before a source's history aren't incidents.
//   prompt_edit  a prompt's later versions (prompt editing comes with the
//              prompts screen)
//   auto_change  robots.txt changes AllSight detected (readiness/access.ts),
//              to review or dismissed; a logged one is its decision here
// The external-events registry comes later.

import { invalid, uuid, type Body } from "../http.ts";
import { assess, relevantMetrics } from "../decisions/evidence.ts";
import { forEvidence, readDecisions } from "../decisions/decisions.ts";
import { READ, withTenant, type Tx } from "../tenant.ts";
import type { Annotation, AnnotationType, DecisionCategory, GapReason, IsoDate, MetricId, PlatformId, SourceId } from "./contract.ts";
import { isIsoDate } from "./dates.ts";
import { isUiPlatform } from "./platforms.ts";
import { siteInfo, type SiteInfo } from "./sources.ts";
import { changeAnnotations } from "../readiness/access.ts";

const TYPES: AnnotationType[] = ["decision", "auto_change", "external", "data_gap", "prompt_edit"];

const CRAWL: MetricId[] = ["crawler_requests", "crawler_urls_unique", "crawler_blocked"];
const ANSWERS: MetricId[] = ["mention_rate", "citation_rate", "visibility_score"];

const GAP_TITLES: Partial<Record<GapReason, string>> = {
  sync_failed: "sync failed",
  token_expired: "access expired",
  quota_exceeded: "provider quota reached",
  budget_exhausted: "budget reached",
  paused: "paused",
  collector_outage: "collector stopped",
};

/** POST /internal/annotations { userId, siteId, from, to, types? } → Annotation[]. */
export async function getAnnotations(body: Body): Promise<Annotation[]> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  if (!isIsoDate(body.from) || !isIsoDate(body.to) || body.from > body.to) throw invalid("from and to must be dates, from first.");
  const [from, to] = [body.from, body.to];
  const types = body.types == null ? TYPES : (body.types as AnnotationType[]);
  if (!Array.isArray(types) || types.some((t) => !TYPES.includes(t))) throw invalid(`types must list annotation types: ${TYPES.join(", ")}.`);

  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => readAnnotations(tx, await siteInfo(tx, clientId!, siteId), from, to, types), {
    snapshot: true,
  });
}

/** Everything on the time axis of a site's local days from..to (the decision page reads its own window with it). */
export async function readAnnotations(tx: Tx, site: SiteInfo, from: IsoDate, to: IsoDate, types: AnnotationType[] = TYPES): Promise<Annotation[]> {
  const { clientId, siteId } = site;
  const { rows: bounds } = await tx.query<{ start: Date; end: Date }>(
    "select ($1::date)::timestamp at time zone $3 as start, ($2::date + 1)::timestamp at time zone $3 as end",
    [from, to, site.timezone],
  );
  const { start, end } = bounds[0]!;
  const list: Annotation[] = [];

  if (types.includes("decision")) {
    for (const row of await readDecisions(tx, clientId, siteId, { from: start, to: end })) {
      const assessment = row.status === "planned" ? null : await assess(tx, clientId, site.timezone, forEvidence(row), site.today);
      list.push({
        id: row.decision_id,
        type: "decision",
        at: row.occurred_at.toISOString(),
        ...(row.ended_at ? { endAt: row.ended_at.toISOString() } : {}),
        title: row.title,
        category: row.category_id as DecisionCategory,
        status: row.status,
        affects: { urls: row.paths, platforms: row.platforms.filter(isUiPlatform) as PlatformId[], prompts: row.prompt_ids },
        relevantMetrics: relevantMetrics(forEvidence(row)),
        ...(assessment ? { impact: { evidence: assessment.evidence, metric: assessment.metric } } : {}),
        ...(row.created_by_name ? { createdBy: row.created_by_name } : {}),
        source: "user",
      });
    }
  }

  if (types.includes("auto_change")) list.push(...(await changeAnnotations(tx, site, start, end)));

  if (types.includes("data_gap")) {
    const { rows } = await tx.query<{ source: SourceId; reason: GapReason; day: string; start: Date; end: Date }>(
      `select source, reason, day::text as day, (day::timestamp at time zone $5) as start, ((day + 1)::timestamp at time zone $5) as end
         from (select source, reason, day from rollup.source_coverage_day
                where client_id = $1 and site_id = $2 and day between $3 and $4 and state = 'gap'
                  and reason not in ('before_history', 'source_delay', 'not_connected')
               union all
               select 'prompt_runs', 'budget_exhausted', day from rollup.answer_day
                where client_id = $1 and site_id = $2 and day between $3 and $4
                group by day having sum(runs) = 0 and sum(runs_budget) > 0) g
        order by source, reason, day`,
      [clientId, siteId, from, to, site.timezone],
    );
    const ranges: Array<{ source: SourceId; reason: GapReason; from: string; start: Date; end: Date }> = [];
    for (const r of rows) {
      const last = ranges.at(-1);
      if (last && last.source === r.source && last.reason === r.reason && last.end.getTime() === r.start.getTime()) {
        last.end = r.end;
        continue;
      }
      ranges.push({ source: r.source, reason: r.reason, from: r.day, start: r.start, end: r.end });
    }
    for (const g of ranges) {
      list.push({
        id: `gap_${g.source}_${g.reason}_${g.from}`,
        type: "data_gap",
        at: g.start.toISOString(),
        endAt: new Date(g.end.getTime() - 1000).toISOString(),
        title: `No data: ${GAP_TITLES[g.reason] ?? g.reason}`,
        affects: { urls: [], platforms: [], prompts: [] },
        relevantMetrics: g.source === "prompt_runs" ? ["runs", ...ANSWERS] : CRAWL,
        source: "system",
        gap: { source: g.source, reason: g.reason },
      });
    }
  }

  if (types.includes("prompt_edit")) {
    const { rows } = await tx.query<{ prompt_version_id: string; prompt_id: string; text: string; created_at: Date; version: number; name: string | null }>(
      `select v.prompt_version_id, v.prompt_id, v.text, v.created_at, v.version, u.name
         from (select pv.*, row_number() over (partition by pv.prompt_id order by pv.created_at, pv.prompt_version_id) as version
                 from core.prompt_versions pv join core.prompts p on p.client_id = pv.client_id and p.prompt_id = pv.prompt_id
                where pv.client_id = $1 and p.site_id = $2) v
         left join auth."user" u on u.id = v.created_by
        where v.version > 1 and v.created_at >= $3 and v.created_at < $4`,
      [clientId, siteId, start, end],
    );
    for (const r of rows) {
      list.push({
        id: r.prompt_version_id,
        type: "prompt_edit",
        at: r.created_at.toISOString(),
        title: `Prompt edited: “${r.text.length > 80 ? `${r.text.slice(0, 79)}…` : r.text}” (v${r.version})`,
        affects: { urls: [], platforms: [], prompts: [r.prompt_id] },
        relevantMetrics: ANSWERS,
        ...(r.name ? { createdBy: r.name } : {}),
        source: "user",
      });
    }
  }

  return list.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 300);
}
