// The response inspector (uiux 08 §8): POST /internal/runs/get, the server
// half of lib/data getRun. One run as stored: the prompt version it asked,
// the engine, its status, cost and error, and, once analysed, the answer from
// its facts (facts.responses, citations, mentions and their spans), as
// response@1, citations@1 and mentions@1 derived them. The run strip around
// it (same prompt and engine), the same prompt's runs on the other engines
// nearest in time, and the provider's response body as received.
//
// The raw body is for the roles that edit (owner, admin, specialist, 08 §8
// "specialists only"); viewers and client viewers get an empty string, and
// the inspector hides the section. It is read from object storage after the
// database snapshot closes.

import type { Citation, Mention, Run } from "../api/contract.ts";
import { blobs } from "../blobs.ts";
import type { RunEnvelope } from "../engine/types.ts";
import { RequestError, uuid, type Body } from "../http.ts";
import { log } from "../log.ts";
import { EDIT, READ, withTenant } from "../tenant.ts";
import { DOT_FACTS, dotOf, engineOf, type DotRow } from "./report.ts";

const MAX_RAW_CHARS = 200_000;

type Profile = { brands?: Array<{ id: string; name: string }>; competitors?: Array<{ id: string; name: string }> };

/** "www.example.com" → "example.com", for a citation's domain label. */
function domainOf(url: string, host: string | null): string {
  let h = host;
  if (!h) {
    try {
      h = new URL(url).hostname;
    } catch {
      return url;
    }
  }
  return h.replace(/^www\./, "");
}

/** The provider's response body, pretty when it is JSON. */
function rawBody(envelope: RunEnvelope): string {
  const body = envelope.response.bodyText ?? "";
  let pretty = body;
  try {
    pretty = JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    // not JSON: shown as received
  }
  return pretty.length > MAX_RAW_CHARS ? `${pretty.slice(0, MAX_RAW_CHARS)}\n… (cut at ${MAX_RAW_CHARS.toLocaleString("en-US")} characters)` : pretty;
}

/** POST /internal/runs/get { userId, siteId, runId } → Run; 404 for a run the user can't see on this site. */
export async function getRun(body: Body): Promise<Run> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const runId = uuid(body, "runId");
  const found = await withTenant(userId, { siteId, roles: READ }, async (tx, { clientId, access }) => {
    const { rows: runs } = await tx.query<{
      scheduled_for: Date;
      started_at: Date | null;
      completed_at: Date | null;
      prompt_id: string;
      prompt_version_id: string;
      engine_id: string;
      market_country: string;
      market_language: string;
      status: string;
      error_code: string | null;
      error_message: string | null;
      cost_usd: string | null;
    }>(
      `select r.scheduled_for, r.started_at, r.completed_at, r.prompt_id::text, r.prompt_version_id::text, r.engine_id, r.market_country,
              p.market_language, r.status, r.error_code, r.error_message, r.cost_usd::text
         from core.runs r join core.prompts p on p.client_id = r.client_id and p.prompt_id = r.prompt_id
        where r.client_id = $1 and r.site_id = $2 and r.run_id = $3`,
      [clientId, siteId, runId],
    );
    const run = runs[0];
    if (!run) throw new RequestError(404, "not_found", "No such run on this site.");
    const key = [clientId, runId, run.scheduled_for];

    const { rows: versions } = await tx.query<{ prompt_version_id: string; text: string }>(
      "select prompt_version_id::text, text from core.prompt_versions where client_id = $1 and prompt_id = $2 order by created_at, prompt_version_id",
      [clientId, run.prompt_id],
    );
    const version = versions.findIndex((v) => v.prompt_version_id === run.prompt_version_id);

    const { rows: responses } = await tx.query<{
      text: string;
      searched: boolean;
      search_queries: string[];
      model_reported: string | null;
      snapshot: Profile;
    }>(
      `select f.text, f.searched, f.search_queries, f.model_reported, a.snapshot
         from facts.responses f
         join core.analysis_profiles a on a.client_id = f.client_id and a.analysis_profile_id = f.analysis_profile_id
        where f.client_id = $1 and f.run_id = $2 and f.scheduled_for = $3`,
      key,
    );
    const response = responses[0];
    const { rows: attempts } = await tx.query<{ envelope_key: string; model_reported: string | null }>(
      `select envelope_key, model_reported from raw.run_attempts where client_id = $1 and run_id = $2 and scheduled_for = $3
        order by (outcome in ('succeeded', 'incomplete')) desc, attempt desc limit 1`,
      key,
    );
    const { rows: citations } = await tx.query<{
      kind: "cited" | "retrieved";
      rank: number;
      url: string;
      host: string | null;
      title: string | null;
      owner: Citation["owner"];
      competitor_id: string | null;
      page_id: string | null;
      cited_passage: string | null;
    }>(
      `select kind, rank, url, host, title, owner, competitor_id, page_id::text, cited_passage from facts.citations
        where client_id = $1 and run_id = $2 and scheduled_for = $3 order by kind, rank`,
      key,
    );
    // Counted mentions only: an ambiguous alias that matched (unverified) waits for the judge and isn't shown as a mention.
    const { rows: spans } = await tx.query<{ entity_kind: "brand" | "competitor"; entity_id: string; span_start: number; span_end: number; text_rank: number }>(
      `select o.entity_kind, o.entity_id, o.span_start, o.span_end, m.text_rank
         from facts.mention_occurrences o
         join facts.mentions m on m.client_id = o.client_id and m.run_id = o.run_id and m.scheduled_for = o.scheduled_for
                              and m.entity_kind = o.entity_kind and m.entity_id = o.entity_id
        where o.client_id = $1 and o.run_id = $2 and o.scheduled_for = $3 and m.status = 'mentioned' and o.verified
        order by o.span_start`,
      key,
    );
    const { rows: ranks } = await tx.query<{ entity_kind: string; text_rank: number }>(
      "select entity_kind, text_rank from facts.mentions where client_id = $1 and run_id = $2 and scheduled_for = $3 and status = 'mentioned'",
      key,
    );

    // The strip: this prompt on this engine, up to ten runs around this one, oldest first.
    const strip = (direction: "before" | "after") =>
      tx.query<DotRow>(
        `select r.run_id::text, coalesce(r.completed_at, r.started_at, r.scheduled_for) as at, r.status, ${DOT_FACTS}
           from core.runs r
           left join facts.responses f on f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for
          where r.client_id = $1 and r.site_id = $2 and r.prompt_id = $3 and r.engine_id = $4 and r.status <> 'queued'
            and (coalesce(r.completed_at, r.started_at, r.scheduled_for), r.run_id) ${direction === "before" ? "<=" : ">"} ($5::timestamptz, $6::uuid)
          order by coalesce(r.completed_at, r.started_at, r.scheduled_for) ${direction === "before" ? "desc" : "asc"}, r.run_id ${direction === "before" ? "desc" : "asc"}
          limit 10`,
        [clientId, siteId, run.prompt_id, run.engine_id, run.completed_at ?? run.started_at ?? run.scheduled_for, runId],
      );
    const older = (await strip("before")).rows.reverse();
    const newer = (await strip("after")).rows;
    // A queued run isn't in its own strip: show it alone until it starts.
    const window = [...older, ...newer];
    const at = older.findIndex((r) => r.run_id === runId);
    const start = at < 0 ? 0 : Math.max(0, Math.min(at - 5, window.length - 10));
    const { rows: others } = await tx.query<{ engine_id: string; run_id: string }>(
      `select distinct on (r.engine_id) r.engine_id, r.run_id::text from core.runs r
        where r.client_id = $1 and r.site_id = $2 and r.prompt_id = $3 and r.engine_id <> $4 and r.status <> 'queued'
        order by r.engine_id, abs(extract(epoch from r.scheduled_for - $5::timestamptz)), r.run_id`,
      [clientId, siteId, run.prompt_id, run.engine_id, run.scheduled_for],
    );

    const role = access.clients.get(clientId!)?.role;
    return { run, versions, version, response, attempt: attempts[0], citations, spans, ranks, siblings: window.slice(start, start + 10).map(dotOf), others, raw: !!role && EDIT.includes(role) };
  }, { snapshot: true });

  const { run, response, citations, spans, ranks } = found;
  const profile = response?.snapshot ?? {};
  const nameOf = (kind: string, id: string) => (kind === "brand" ? profile.brands : profile.competitors)?.find((e) => e.id === id)?.name ?? id;
  const engine = engineOf(run.engine_id);
  const answered = run.status === "succeeded" || run.status === "incomplete";
  // A finished run whose answer isn't read yet reads as running: its numbers aren't in yet.
  const status: Run["status"] = run.status === "failed" ? "failed" : run.status === "queued" ? "queued" : answered && response ? "succeeded" : "running";
  const mentions: Mention[] = spans.map((s) => ({
    entity: nameOf(s.entity_kind, s.entity_id),
    kind: s.entity_kind,
    span: [s.span_start, s.span_end],
    position: s.text_rank,
    method: "rule",
  }));
  const brandRank = ranks.filter((r) => r.entity_kind === "brand").map((r) => r.text_rank).sort((a, b) => a - b)[0];
  const cited = citations.filter((c) => c.kind === "cited");

  let raw = "";
  if (found.raw && found.attempt) {
    try {
      raw = rawBody(JSON.parse((await blobs().get(found.attempt.envelope_key)).toString("utf8")) as RunEnvelope);
    } catch (err) {
      log.error(`run ${runId}: envelope unreadable:`, err);
    }
  }

  return {
    id: runId,
    promptId: run.prompt_id,
    promptVersion: found.version + 1,
    promptText: found.versions[found.version]?.text ?? "",
    engine,
    modelReported: response?.model_reported ?? found.attempt?.model_reported ?? null,
    market: { country: run.market_country, language: run.market_language },
    scheduledFor: run.scheduled_for.toISOString(),
    completedAt: run.completed_at?.toISOString() ?? null,
    status,
    ...(run.status === "failed" ? { error: run.error_message ?? run.error_code ?? "the provider gave no reason." } : {}),
    costUsd: run.cost_usd === null ? null : Number(run.cost_usd),
    runSurface: "api",
    searched: response?.searched ?? false,
    searchQueries: response?.search_queries ?? [],
    text: response?.text ?? "",
    mentions,
    citations: citations.map((c) => ({
      rank: c.rank,
      url: c.url,
      domain: domainOf(c.url, c.host),
      title: c.title ?? domainOf(c.url, c.host),
      owner: c.owner,
      ...(c.competitor_id ? { competitor: nameOf("competitor", c.competitor_id) } : {}),
      kind: c.kind,
      ...(c.cited_passage ? { citedPassage: c.cited_passage } : {}),
      ...(c.page_id ? { pageId: c.page_id } : {}),
    })),
    mentioned: status === "succeeded" && brandRank !== undefined,
    cited: status === "succeeded" && cited.some((c) => c.owner === "own"),
    position: status === "succeeded" && brandRank !== undefined ? { rank: brandRank, of: ranks.length } : null,
    siblings: found.siblings,
    otherEngines: found.others.map((o) => ({ engineId: o.engine_id, runId: o.run_id })),
    raw,
  };
}
