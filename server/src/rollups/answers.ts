// The answer rollups, one site-local day at a time, whole, from core.runs and
// the answer facts (02 §5):
//   rollup.answer_day          per prompt version × engine × market: runs (n),
//                              runs mentioning the brand, runs citing the
//                              site, own citations, searched, failed
//   rollup.citation_page_day   per page × prompt × engine: how often answers
//                              cited the page, and in how many runs
//   rollup.citation_url_day    per URL × prompt × engine: runs citing it,
//                              its cited entries, runs retrieving it
//   rollup.mention_day         per tracked entity × prompt × engine: runs
//                              naming it, its positions, runs citing it
// A run counts once it is analysed (has a response fact), so a day never
// shows a run without its mentions. A run's day is its completed_at in the
// site's timezone (03 §4).

import type { Tx } from "../tenant.ts";
import { dayBounds } from "./crawl.ts";

export const ANSWER_ROLLUP_VERSION = "answer_day@1";

export async function recomputeAnswerDay(tx: Tx, site: { clientId: string; siteId: string; timezone: string }, day: string) {
  const { start, end } = await dayBounds(tx, day, site.timezone);
  const params = [site.clientId, site.siteId, day, start, end, ANSWER_ROLLUP_VERSION];
  await tx.query("delete from rollup.answer_day where client_id = $1 and site_id = $2 and day = $3", params.slice(0, 3));
  await tx.query(
    `insert into rollup.answer_day
       (client_id, site_id, day, prompt_id, prompt_version_id, engine_id, platform_id, market_country, branded,
        runs, runs_failed, runs_budget, mentioned, cited, own_citations, searched, deriver_version)
     select r.client_id, r.site_id, $3::date, r.prompt_id, r.prompt_version_id, r.engine_id, e.platform_id, r.market_country, p.branded,
            count(*) filter (where x.answered),
            count(*) filter (where r.status = 'failed'),
            count(*) filter (where r.status = 'failed' and r.error_code = 'budget_exhausted'),
            count(*) filter (where x.answered and x.mentioned),
            count(*) filter (where x.answered and x.own_cited > 0),
            coalesce(sum(x.own_cited) filter (where x.answered), 0),
            count(*) filter (where x.answered and x.searched),
            $6
       from core.runs r
       join core.prompts p on p.client_id = r.client_id and p.prompt_id = r.prompt_id
       join ref.engines e on e.engine_id = r.engine_id
       cross join lateral (
         select f.run_id is not null as answered,
                coalesce(f.searched, false) as searched,
                exists (select 1 from facts.mentions m
                         where m.client_id = r.client_id and m.run_id = r.run_id and m.scheduled_for = r.scheduled_for
                           and m.entity_kind = 'brand' and m.status = 'mentioned') as mentioned,
                (select count(*) from facts.citations c
                  where c.client_id = r.client_id and c.run_id = r.run_id and c.scheduled_for = r.scheduled_for
                    and c.kind = 'cited' and c.owner = 'own') as own_cited
           from (select 1) one
           left join facts.responses f on f.client_id = r.client_id and f.run_id = r.run_id and f.scheduled_for = r.scheduled_for
       ) x
      where r.client_id = $1 and r.site_id = $2 and r.completed_at >= $4 and r.completed_at < $5
        and r.status in ('succeeded', 'incomplete', 'failed')
      group by r.client_id, r.site_id, r.prompt_id, r.prompt_version_id, r.engine_id, e.platform_id, r.market_country, p.branded
     having count(*) filter (where x.answered or r.status = 'failed') > 0`,
    params,
  );

  await tx.query("delete from rollup.citation_page_day where client_id = $1 and site_id = $2 and day = $3", params.slice(0, 3));
  await tx.query(
    `insert into rollup.citation_page_day
       (client_id, site_id, day, page_id, prompt_id, engine_id, platform_id, citations, runs, deriver_version)
     select r.client_id, r.site_id, $3::date, c.page_id, r.prompt_id, r.engine_id, e.platform_id, count(*), count(distinct r.run_id), $6
       from core.runs r
       join facts.citations c on c.client_id = r.client_id and c.run_id = r.run_id and c.scheduled_for = r.scheduled_for
       join ref.engines e on e.engine_id = r.engine_id
      where r.client_id = $1 and r.site_id = $2 and r.completed_at >= $4 and r.completed_at < $5
        and r.status in ('succeeded', 'incomplete') and c.kind = 'cited' and c.owner = 'own' and c.page_id is not null
      group by r.client_id, r.site_id, c.page_id, r.prompt_id, r.engine_id, e.platform_id`,
    params,
  );

  await tx.query("delete from rollup.citation_url_day where client_id = $1 and site_id = $2 and day = $3", params.slice(0, 3));
  await tx.query(
    `insert into rollup.citation_url_day
       (client_id, site_id, day, prompt_id, engine_id, platform_id, url, normalized_url, domain, owner, competitor_name, page_id,
        cited_runs, citations, retrieved_runs, last_run_id, last_at, first_cited_at, last_cited_at, deriver_version)
     select r.client_id, r.site_id, $3::date, r.prompt_id, r.engine_id, e.platform_id, c.url,
            (array_agg(c.normalized_url order by r.completed_at desc))[1],
            (array_agg(coalesce(regexp_replace(lower(c.host), '^www\\.', ''), c.url) order by r.completed_at desc))[1],
            (array_agg(c.owner order by r.completed_at desc))[1],
            (array_agg(case when c.owner = 'competitor' then coalesce(x.name, c.competitor_id) end order by r.completed_at desc))[1],
            (array_agg(c.page_id order by r.completed_at desc))[1],
            count(distinct r.run_id) filter (where c.kind = 'cited'),
            coalesce(sum(c.occurrences) filter (where c.kind = 'cited'), 0),
            count(distinct r.run_id) filter (where c.kind = 'retrieved'),
            (array_agg(r.run_id order by r.completed_at desc, r.run_id desc))[1],
            max(r.completed_at),
            min(r.completed_at) filter (where c.kind = 'cited'),
            max(r.completed_at) filter (where c.kind = 'cited'),
            $6
       from core.runs r
       join facts.citations c on c.client_id = r.client_id and c.run_id = r.run_id and c.scheduled_for = r.scheduled_for
       join core.analysis_profiles a on a.client_id = c.client_id and a.analysis_profile_id = c.analysis_profile_id
       join ref.engines e on e.engine_id = r.engine_id
       left join lateral (select ent ->> 'name' as name from jsonb_array_elements(coalesce(a.snapshot -> 'competitors', '[]')) ent
                           where ent ->> 'id' = c.competitor_id limit 1) x on c.owner = 'competitor'
      where r.client_id = $1 and r.site_id = $2 and r.completed_at >= $4 and r.completed_at < $5 and r.status in ('succeeded', 'incomplete')
      group by r.client_id, r.site_id, r.prompt_id, r.engine_id, e.platform_id, c.url`,
    params,
  );

  // One row per run and entity: the brand's names count as one entity, a competitor is its name.
  await tx.query("delete from rollup.mention_day where client_id = $1 and site_id = $2 and day = $3", params.slice(0, 3));
  await tx.query(
    `with named as (
       select r.client_id, r.site_id, r.run_id, r.scheduled_for, r.prompt_id, r.engine_id, r.completed_at, m.entity_kind,
              case when m.entity_kind = 'brand' then 'brand' else lower(coalesce(x.name, m.entity_id)) end as entity_key,
              coalesce(x.name, m.entity_id) as entity_name, m.entity_id, m.text_rank
         from core.runs r
         join facts.mentions m on m.client_id = r.client_id and m.run_id = r.run_id and m.scheduled_for = r.scheduled_for
         join core.analysis_profiles a on a.client_id = m.client_id and a.analysis_profile_id = m.analysis_profile_id
         left join lateral (select ent ->> 'name' as name
                              from jsonb_array_elements(coalesce(a.snapshot -> (case when m.entity_kind = 'brand' then 'brands' else 'competitors' end), '[]')) ent
                             where ent ->> 'id' = m.entity_id limit 1) x on true
        where r.client_id = $1 and r.site_id = $2 and r.completed_at >= $4 and r.completed_at < $5
          and r.status in ('succeeded', 'incomplete') and m.status = 'mentioned'
     ), per_run as (
       select client_id, site_id, run_id, scheduled_for, prompt_id, engine_id, entity_kind, entity_key,
              (array_agg(entity_name order by completed_at desc))[1] as entity_name,
              array_agg(entity_id) as entity_ids, min(text_rank) as text_rank, max(completed_at) as completed_at
         from named group by 1, 2, 3, 4, 5, 6, 7, 8
     )
     insert into rollup.mention_day
       (client_id, site_id, day, prompt_id, engine_id, platform_id, entity_kind, entity_key, entity_name, runs, position_sum, cited_runs, deriver_version)
     select p.client_id, p.site_id, $3::date, p.prompt_id, p.engine_id, e.platform_id, p.entity_kind, p.entity_key,
            (array_agg(p.entity_name order by p.completed_at desc))[1], count(*), sum(p.text_rank),
            count(*) filter (where exists (
              select 1 from facts.citations c
               where c.client_id = p.client_id and c.run_id = p.run_id and c.scheduled_for = p.scheduled_for and c.kind = 'cited'
                 and ((p.entity_kind = 'brand' and c.owner = 'own') or (p.entity_kind = 'competitor' and c.owner = 'competitor' and c.competitor_id = any(p.entity_ids))))),
            $6
       from per_run p join ref.engines e on e.engine_id = p.engine_id
      group by p.client_id, p.site_id, p.prompt_id, p.engine_id, e.platform_id, p.entity_kind, p.entity_key`,
    params,
  );
}
