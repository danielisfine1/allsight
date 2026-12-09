// get_prompt_results and get_answer: how AI answers treat the site, from the
// prompt runs (02). Rates per prompt × engine come from rollup.answer_day as
// k of n runs with a 95% interval; one answer comes from its facts (the text,
// the cited URLs, the brands and competitors named). Every answer was
// obtained through the provider's API, and the tools say so.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { ENGINE_ROWS } from "../../reference.ts";
import { RequestError } from "../../http.ts";
import { READ, withTenant } from "../../tenant.ts";
import { parseRange, rangeArg, resolveSite, siteArg } from "../args.ts";
import { API_SURFACE_NOTE, Provenance, provenanceNote, Range, Rate, rateOf, SiteRef } from "../shapes.ts";
import type { Principal } from "../tokens.ts";
import { addTool } from "../tool.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ANSWER_CHARS = 20_000;

const engine = (id: string) => ENGINE_ROWS.find((e) => e.id === id);

const RecentRun = z.object({
  runId: z.string(),
  engine: z.string(),
  completedAt: z.string().nullable(),
  status: z.string(),
  mentioned: z.boolean().nullable().describe("Whether the answer named the brand; null when it wasn't analysed (failed run)."),
  ownCitations: z.number().nullable(),
});

const ResultsOutput = z.object({
  site: SiteRef,
  range: Range,
  surface: z.literal("api"),
  provenance: Provenance,
  provenanceNote: z.string(),
  prompts: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      status: z.string(),
      importance: z.string(),
      branded: z.boolean(),
      market: z.string(),
      results: z.array(
        z.object({
          engine: z.string(),
          engineLabel: z.string(),
          platform: z.string(),
          runs: z.number().describe("Completed runs (the n)."),
          failedRuns: z.number(),
          mentioned: Rate.describe("Runs whose answer named the brand."),
          cited: Rate.describe("Runs citing at least one of the site's URLs."),
          ownCitations: z.number().describe("Cited entries pointing at the site's URLs."),
          searched: Rate.describe("Runs where the engine searched the web."),
        }),
      ),
      recentRuns: z.array(RecentRun).describe("The latest runs in the range; pass a runId to get_answer for the full answer."),
    }),
  ),
  notes: z.array(z.string()),
});

const AnswerOutput = z.object({
  run: z.object({
    id: z.string(),
    siteId: z.string(),
    prompt: z.object({ id: z.string(), text: z.string() }),
    engine: z.string(),
    engineLabel: z.string(),
    platform: z.string(),
    market: z.string(),
    sample: z.number(),
    status: z.string(),
    completedAt: z.string().nullable(),
    modelReported: z.string().nullable(),
    errorCode: z.string().nullable(),
  }),
  surface: z.literal("api"),
  provenance: Provenance,
  provenanceNote: z.string(),
  answer: z
    .object({
      text: z.string(),
      truncated: z.boolean(),
      searched: z.boolean(),
      searchQueries: z.array(z.string()),
      refusal: z.string().nullable(),
      incompleteReason: z.string().nullable(),
    })
    .nullable()
    .describe("null when the run failed or hasn't been analysed yet."),
  citations: z.array(
    z.object({
      kind: z.string().describe("cited: linked in the answer; retrieved: consulted but not cited."),
      rank: z.number(),
      url: z.string(),
      title: z.string().nullable(),
      owner: z.string().describe("own (the site), competitor or third_party."),
      competitor: z.string().nullable(),
      page: z.string().nullable().describe("The site's page, for own URLs."),
      citedPassage: z.string().nullable(),
    }),
  ),
  mentions: z.array(
    z.object({
      kind: z.string(),
      name: z.string(),
      status: z.string().describe("mentioned, or unverified (matched only an ambiguous alias; not counted)."),
      occurrences: z.number(),
      textRank: z.number().nullable(),
      listRank: z.number().nullable(),
    }),
  ),
  notes: z.array(z.string()),
});

export function registerAnswerTools(server: McpServer, { userId }: Principal) {
  addTool(
    server,
    "get_prompt_results",
    {
      title: "Prompt results",
      description:
        "How AI answers treat the site for its tracked prompts, over a range of days: per prompt and engine, how many runs named the brand and cited the site (k of n runs, 95% interval), plus the latest runs. Answers come from the providers' APIs, not the consumer apps. Optionally one prompt, by id or by words in it.",
      input: z.strictObject({
        site: siteArg,
        prompt: z.string().min(1).max(2000).optional().describe("A prompt's id, or words that appear in its text."),
        range: rangeArg,
      }),
      output: ResultsOutput,
    },
    async (args) => {
      const site = await resolveSite(userId, args.site);
      const range = parseRange(args.range, site.today);
      const filter = args.prompt?.trim();
      return withTenant(userId, { siteId: site.id, roles: READ }, async (tx, { clientId }) => {
        const { rows: prompts } = await tx.query<{ prompt_id: string; text: string; status: string; importance: string; branded: boolean; market_country: string }>(
          `select p.prompt_id::text, v.text, p.status, p.importance, p.branded, p.market_country
             from core.prompts p
             join lateral (select text from core.prompt_versions pv where pv.client_id = p.client_id and pv.prompt_id = p.prompt_id
                            order by pv.created_at desc, pv.prompt_version_id desc limit 1) v on true
            where p.client_id = $1 and p.site_id = $2
              and ($3::uuid is null or p.prompt_id = $3) and ($4::text is null or v.text ilike '%' || $4 || '%')
            order by p.created_at`,
          [clientId, site.id, filter && UUID.test(filter) ? filter : null, filter && !UUID.test(filter) ? filter.replace(/[\\%_]/g, "\\$&") : null],
        );
        if (filter && !prompts.length) throw new RequestError(404, "not_found", `No prompt on ${site.host} matches "${filter}".`);
        const ids = prompts.map((p) => p.prompt_id);
        const { rows: cells } = await tx.query<{ prompt_id: string; engine_id: string; platform_id: string; runs: number; failed: number; mentioned: number; cited: number; citations: number; searched: number }>(
          `select prompt_id::text, engine_id, platform_id, sum(runs)::int as runs, sum(runs_failed)::int as failed, sum(mentioned)::int as mentioned,
                  sum(cited)::int as cited, sum(own_citations)::int as citations, sum(searched)::int as searched
             from rollup.answer_day
            where client_id = $1 and site_id = $2 and day between $3 and $4 and prompt_id = any($5::uuid[])
            group by 1, 2, 3 order by 1, 2`,
          [clientId, site.id, range.from, range.to, ids],
        );
        const { rows: recent } = await tx.query<{ prompt_id: string; run_id: string; engine_id: string; completed_at: Date | null; status: string; mentioned: boolean | null; own: number | null }>(
          `select r.prompt_id::text, r.run_id::text, r.engine_id, r.completed_at, r.status,
                  case when f.run_id is null then null
                       else exists (select 1 from facts.mentions m where m.client_id = r.client_id and m.run_id = r.run_id and m.scheduled_for = r.scheduled_for
                                       and m.entity_kind = 'brand' and m.status = 'mentioned') end as mentioned,
                  case when f.run_id is null then null
                       else (select count(*)::int from facts.citations c where c.client_id = r.client_id and c.run_id = r.run_id and c.scheduled_for = r.scheduled_for
                                and c.kind = 'cited' and c.owner = 'own') end as own
             from (select r.*, row_number() over (partition by r.prompt_id order by r.completed_at desc nulls last, r.run_id desc) as nth
                     from core.runs r
                    where r.client_id = $1 and r.site_id = $2 and r.prompt_id = any($3::uuid[]) and r.completed_at is not null
                      and (r.completed_at at time zone $4)::date between $5 and $6) r
             left join facts.responses f on f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for
            where r.nth <= $7
            order by r.prompt_id, r.completed_at desc`,
          [clientId, site.id, ids, site.timezone, range.from, range.to, filter ? 10 : 3],
        );
        return {
          site: { id: site.id, host: site.host, timezone: site.timezone },
          range,
          surface: "api" as const,
          provenance: "sampled" as const,
          provenanceNote: provenanceNote("sampled", "prompt_runs"),
          prompts: prompts.map((p) => ({
            id: p.prompt_id,
            text: p.text,
            status: p.status,
            importance: p.importance,
            branded: p.branded,
            market: p.market_country,
            results: cells
              .filter((c) => c.prompt_id === p.prompt_id)
              .map((c) => ({
                engine: c.engine_id,
                engineLabel: engine(c.engine_id)?.label ?? c.engine_id,
                platform: c.platform_id,
                runs: c.runs,
                failedRuns: c.failed,
                mentioned: rateOf(c.mentioned, c.runs),
                cited: rateOf(c.cited, c.runs),
                ownCitations: c.citations,
                searched: rateOf(c.searched, c.runs),
              })),
            recentRuns: recent
              .filter((r) => r.prompt_id === p.prompt_id)
              .map((r) => ({ runId: r.run_id, engine: r.engine_id, completedAt: r.completed_at?.toISOString() ?? null, status: r.status, mentioned: r.mentioned, ownCitations: r.own })),
          })),
          notes: [API_SURFACE_NOTE, ...(prompts.length ? [] : ["This site has no prompts yet."])],
        };
      }, { snapshot: true });
    },
  );

  addTool(
    server,
    "get_answer",
    {
      title: "One AI answer",
      description:
        "One prompt run's answer, as the engine's API returned it: the text, the web searches it made, every URL it cited or consulted (the site's own, competitors', others'), and the brands and competitors it named, in order.",
      input: z.strictObject({ run: z.uuid().describe("The run's id, from get_prompt_results.") }),
      output: AnswerOutput,
    },
    async (args) => {
      const siteId = await withTenant(userId, { all: true }, async (tx, { access }) => {
        const { rows } = await tx.query<{ site_id: string }>("select site_id from core.runs where client_id = any($1) and run_id = $2", [
          [...access.clients.keys()],
          args.run,
        ]);
        return rows[0]?.site_id;
      });
      if (!siteId) throw new RequestError(404, "not_found", "No such run, or you don't have access to it.");

      return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId }) => {
        const { rows: runs } = await tx.query<{
          scheduled_for: Date;
          prompt_id: string;
          text: string;
          engine_id: string;
          market_country: string;
          sample_index: number;
          status: string;
          completed_at: Date | null;
          error_code: string | null;
        }>(
          `select r.scheduled_for, r.prompt_id::text, v.text, r.engine_id, r.market_country, r.sample_index, r.status, r.completed_at, r.error_code
             from core.runs r
             join core.prompt_versions v on v.client_id = r.client_id and v.prompt_id = r.prompt_id and v.prompt_version_id = r.prompt_version_id
            where r.client_id = $1 and r.site_id = $2 and r.run_id = $3`,
          [clientId, siteId, args.run],
        );
        const run = runs[0]!;
        const key = [clientId, args.run, run.scheduled_for];
        const { rows: responses } = await tx.query<{
          text: string;
          searched: boolean;
          search_queries: string[];
          refusal: string | null;
          incomplete_reason: string | null;
          model_reported: string | null;
          snapshot: { brands?: Array<{ id: string; name: string }>; competitors?: Array<{ id: string; name: string }> };
        }>(
          `select f.text, f.searched, f.search_queries, f.refusal, f.incomplete_reason, f.model_reported, a.snapshot
             from facts.responses f
             join core.analysis_profiles a on a.client_id = f.client_id and a.analysis_profile_id = f.analysis_profile_id
            where f.client_id = $1 and f.run_id = $2 and f.scheduled_for = $3`,
          key,
        );
        const response = responses[0];
        const { rows: citations } = await tx.query<{ kind: string; rank: number; url: string; title: string | null; owner: string; competitor_id: string | null; page: string | null; cited_passage: string | null }>(
          `select c.kind, c.rank, c.url, c.title, c.owner, c.competitor_id, p.url_key as page, c.cited_passage
             from facts.citations c
             left join core.pages p on p.client_id = c.client_id and p.site_id = c.site_id and p.page_id = c.page_id
            where c.client_id = $1 and c.run_id = $2 and c.scheduled_for = $3
            order by c.kind, c.rank`,
          key,
        );
        const { rows: mentions } = await tx.query<{ entity_kind: string; entity_id: string; status: string; occurrences: number; text_rank: number | null; list_rank: number | null }>(
          `select entity_kind, entity_id, status, occurrences, text_rank, list_rank from facts.mentions
            where client_id = $1 and run_id = $2 and scheduled_for = $3
            order by text_rank nulls last, entity_kind, entity_id`,
          key,
        );
        const profile = response?.snapshot ?? {};
        const nameOf = (kind: string, id: string) => (kind === "brand" ? profile.brands : profile.competitors)?.find((e) => e.id === id)?.name ?? id;
        const e = engine(run.engine_id);
        const notes = [API_SURFACE_NOTE];
        if (!response) notes.push(run.status === "failed" ? `The run failed (${run.error_code ?? "unknown error"}), so there is no answer.` : "This run hasn't been analysed yet.");

        return {
          run: {
            id: args.run,
            siteId,
            prompt: { id: run.prompt_id, text: run.text },
            engine: run.engine_id,
            engineLabel: e?.label ?? run.engine_id,
            platform: e?.platform ?? "unidentified",
            market: run.market_country,
            sample: run.sample_index,
            status: run.status,
            completedAt: run.completed_at?.toISOString() ?? null,
            modelReported: response?.model_reported ?? null,
            errorCode: run.error_code,
          },
          surface: "api" as const,
          provenance: "sampled" as const,
          provenanceNote: "Sampled: one answer from one run through the provider's API (via API). Ask again and the answer can differ; rates over many runs are in get_prompt_results.",
          answer: response
            ? {
                text: response.text.slice(0, MAX_ANSWER_CHARS),
                truncated: response.text.length > MAX_ANSWER_CHARS,
                searched: response.searched,
                searchQueries: response.search_queries,
                refusal: response.refusal,
                incompleteReason: response.incomplete_reason,
              }
            : null,
          citations: citations.map((c) => ({
            kind: c.kind,
            rank: c.rank,
            url: c.url,
            title: c.title,
            owner: c.owner,
            competitor: c.competitor_id ? nameOf("competitor", c.competitor_id) : null,
            page: c.page,
            citedPassage: c.cited_passage,
          })),
          mentions: mentions.map((m) => ({
            kind: m.entity_kind,
            name: nameOf(m.entity_kind, m.entity_id),
            status: m.status,
            occurrences: m.occurrences,
            textRank: m.text_rank,
            listRank: m.list_rank,
          })),
          notes,
        };
      }, { snapshot: true });
    },
  );
}
