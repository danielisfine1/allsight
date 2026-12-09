// answers.analyze (02 §4): a stored envelope → facts. Reads the envelope from
// object storage, never calls a provider (03 §6), scores the answer against
// the site's current analysis profile (BR12), and replaces the run's facts:
// the response, every cited and retrieved URL (own URLs become the site's
// pages through ensurePage, as first seen by prompt_runs), and the brand
// and competitor mentions with their spans. Then the run's day is dirty for
// the rollup. Running it again gives the same rows, not more.

import { blobs } from "../blobs.ts";
import { analyzeEnvelope, type RunFacts } from "../engine/analyze.ts";
import type { RunEnvelope } from "../engine/types.ts";
import type { JobData } from "../jobs/boss.ts";
import { ensurePage, siteRules } from "../pages.ts";
import { ensurePartitions } from "../partitions.ts";
import { localDays } from "../rollups/crawl.ts";
import { markDirty } from "../rollups/dirty.ts";
import { inTenant, type Tx } from "../tenant.ts";
import { UrlNormError } from "../url-norm.ts";
import { currentProfile } from "./profile.ts";

const scopeOf = (clientId: string) => ({ organizationIds: [], clientIds: [clientId] });

type Answered = { site_id: string; timezone: string; completed_at: Date; attempt: number; envelope_key: string };

async function answered(tx: Tx, data: JobData["answers.analyze"]): Promise<Answered | undefined> {
  const { rows } = await tx.query<Answered>(
    `select r.site_id, s.timezone, r.completed_at, a.attempt, a.envelope_key
       from core.runs r
       join core.sites s on s.client_id = r.client_id and s.site_id = r.site_id
       join raw.run_attempts a on a.client_id = r.client_id and a.run_id = r.run_id and a.scheduled_for = r.scheduled_for
      where r.client_id = $1 and r.run_id = $2 and r.scheduled_for = $3 and r.status in ('succeeded', 'incomplete')
        and a.outcome in ('succeeded', 'incomplete')
      order by a.attempt desc limit 1`,
    [data.clientId, data.runId, data.scheduledFor],
  );
  return rows[0];
}

export async function analyze(data: JobData["answers.analyze"]): Promise<void> {
  const found = await inTenant(scopeOf(data.clientId), (tx) => answered(tx, data));
  if (!found) return;
  const envelope = JSON.parse((await blobs().get(found.envelope_key)).toString("utf8")) as RunEnvelope;
  await ensurePartitions([data.scheduledFor]);

  await inTenant(scopeOf(data.clientId), async (tx) => {
    const stored = await currentProfile(tx, data.clientId, found.site_id);
    const facts = analyzeEnvelope(envelope, stored.profile);
    await replaceFacts(tx, data, found, stored.id, facts);
    const days = await localDays(tx, found.completed_at, new Date(found.completed_at.getTime() + 1), found.timezone);
    await markDirty(tx, { clientId: data.clientId, siteId: found.site_id, source: "prompt_runs" }, days);
  });
}

async function replaceFacts(tx: Tx, data: JobData["answers.analyze"], run: Answered, profileId: string, facts: RunFacts) {
  const key = [data.clientId, data.runId, data.scheduledFor];
  for (const table of ["facts.mention_occurrences", "facts.mentions", "facts.citations", "facts.responses"]) {
    await tx.query(`delete from ${table} where client_id = $1 and run_id = $2 and scheduled_for = $3`, key);
  }

  const r = facts.response;
  await tx.query(
    `insert into facts.responses
       (client_id, site_id, run_id, scheduled_for, attempt, analysis_profile_id, deriver_version, text, answer_chars, refusal,
        searched, search_count, tool_calls, search_queries, model_reported, provider_status, incomplete_reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [data.clientId, run.site_id, data.runId, data.scheduledFor, run.attempt, profileId, r.deriverVersion, r.text, r.answerChars, r.refusal,
      r.searched, r.searchCount, r.toolCalls, r.searchQueries, r.modelReported, r.providerStatus, r.incompleteReason],
  );

  const site = await siteRules(tx, run.site_id);
  for (const c of [...facts.citations.cited, ...facts.citations.retrieved]) {
    let pageId: string | null = null;
    if (c.owner === "own" && site) {
      try {
        pageId = (await ensurePage(tx, site, c.url, "prompt_runs", run.completed_at)).page.id;
      } catch (err) {
        // An own host url_norm can't make a page of (over 2 KB, or a host the profile counts but the site doesn't list).
        if (!(err instanceof UrlNormError)) throw err;
      }
    }
    await tx.query(
      `insert into facts.citations
         (client_id, site_id, run_id, scheduled_for, kind, rank, url, normalized_url, host, title, owner, competitor_id, page_id,
          cited_passage, occurrences, also_cited, analysis_profile_id, deriver_version)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [data.clientId, run.site_id, data.runId, data.scheduledFor, c.kind, c.rank, c.url, c.normalizedUrl, c.host, c.title, c.owner,
        c.competitorId, pageId, c.citedPassage, c.occurrences, c.alsoCited, profileId, facts.citations.deriverVersion],
    );
  }

  for (const m of facts.mentions.entities) {
    await tx.query(
      `insert into facts.mentions
         (client_id, site_id, run_id, scheduled_for, entity_kind, entity_id, status, occurrences, first_start, text_rank, list_rank,
          method, analysis_profile_id, deriver_version)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'rule', $12, $13)`,
      [data.clientId, run.site_id, data.runId, data.scheduledFor, m.entityKind, m.entityId, m.status, m.occurrences, m.firstStart,
        m.textRank, m.listRank, profileId, facts.mentions.deriverVersion],
    );
  }
  for (const o of facts.mentions.occurrences) {
    await tx.query(
      `insert into facts.mention_occurrences
         (client_id, site_id, run_id, scheduled_for, span_start, span_end, entity_kind, entity_id, matched, via, verified,
          list_number, list_index, deriver_version)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [data.clientId, run.site_id, data.runId, data.scheduledFor, o.start, o.end, o.entityKind, o.entityId, o.matched, o.via, o.verified,
        o.listItem?.list ?? null, o.listItem?.index ?? null, facts.mentions.deriverVersion],
    );
  }
}
