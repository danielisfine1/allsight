-- cloudflare_actions (W5-G, D15)
--
-- Allow / block an AI crawler through Cloudflare (03 §3.6, 04 §13, PLAN-UX
-- C10): AllSight's own WAF custom rules in the site's zone, written only
-- after an admin opts in and the pasted token holds Zone WAF Edit.
--
--   core.connections         + the opt-in (who, when) and whether the token may write rules
--   core.integration_actions an action and its whole life: requested (a viewer asks), applying
--                            (intent recorded with the before-config, then the provider call),
--                            applied (after-config, rule ids, the decision: one transaction),
--                            verified (the crawler's next requests got the new answer), failed,
--                            reverted (undone by a later action)
--   core.cloudflare_rules    the zone's custom rules as last read, per site: the access state
--                            Crawlers and the Page profile show, and readiness's Cloudflare check
--   ops.audit_log            append-only, monthly partitions (05 §5): who did what, when, with
--                            what outcome

alter table core.connections
  add column actions_enabled_at timestamptz,
  add column actions_enabled_by uuid references auth."user" (id),
  add column waf_edit text check (waf_edit in ('granted', 'missing', 'unchecked')),
  add column waf_checked_at timestamptz;
comment on column core.connections.actions_enabled_at is 'When an owner or admin let AllSight change this zone''s rules (allow / block AI crawlers); null: read only.';
comment on column core.connections.actions_enabled_by is 'Who turned it on.';
comment on column core.connections.waf_edit is 'Whether the token may write WAF custom rules (Zone WAF Edit), by a dry run: granted, missing, or unchecked (no rules in the zone yet to try against). Null before the first check.';
comment on column core.connections.waf_checked_at is 'When waf_edit was last checked.';

create table core.integration_actions (
  client_id uuid not null,
  site_id uuid not null,
  action_id uuid primary key default uuidv7(),
  connection_id uuid,
  provider text not null default 'cloudflare' check (provider in ('cloudflare')),
  kind text not null default 'ai_crawler_access' check (kind in ('ai_crawler_access')),
  status text not null check (status in ('requested', 'dismissed', 'fulfilled', 'applying', 'applied', 'verified', 'failed', 'reverted')),
  crawler_id text not null references ref.crawlers,
  effect text not null check (effect in ('allow', 'block', 'default')),
  scope_kind text not null check (scope_kind in ('site', 'folder', 'page')),
  scope_path text check (char_length(scope_path) between 1 and 512),
  note text check (char_length(note) <= 1000),
  requested_by uuid not null references auth."user" (id),
  created_at timestamptz not null default now(),
  idempotency_key text check (char_length(idempotency_key) between 8 and 100),
  before_config jsonb,
  requested_config jsonb,
  after_config jsonb,
  provider_ref text,
  decision_id uuid,
  reverts_action_id uuid,
  request_id uuid,
  applied_at timestamptz,
  finished_at timestamptz,
  verification jsonb not null default '{}',
  verified_at timestamptz,
  error text check (char_length(error) <= 2000),
  repaired boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (client_id, action_id),
  unique (client_id, idempotency_key),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  foreign key (client_id, decision_id) references core.decisions (client_id, decision_id),
  foreign key (client_id, reverts_action_id) references core.integration_actions (client_id, action_id),
  foreign key (client_id, request_id) references core.integration_actions (client_id, action_id),
  check ((scope_kind = 'site') = (scope_path is null)),
  -- BR15: an applied action has its before- and after-config.
  check (status not in ('applied', 'verified', 'reverted') or (before_config is not null and after_config is not null and decision_id is not null)),
  check (status in ('requested', 'dismissed', 'fulfilled') or connection_id is not null),
  check (effect <> 'default' or reverts_action_id is not null)
);
-- One change in flight per site: two at once would each compute from the same before-config.
create unique index integration_actions_one_applying on core.integration_actions (client_id, site_id) where status = 'applying';
create index integration_actions_site on core.integration_actions (client_id, site_id, created_at desc);
create unique index integration_actions_decision on core.integration_actions (client_id, decision_id) where decision_id is not null;
comment on table core.integration_actions is 'A change applied through a provider''s API for a site (D15: allow / block an AI crawler in Cloudflare), or a request for one. Applied ones are decisions (source integration_action).';
comment on column core.integration_actions.status is 'requested (asked by someone who can''t apply), dismissed, fulfilled (an applied action answered it); applying (intent recorded, provider call under way), applied, verified, failed, reverted (undone by a later action).';
comment on column core.integration_actions.effect is 'allow or block the crawler on the scope; default: AllSight''s entry removed (an undo back to no rule).';
comment on column core.integration_actions.scope_path is 'The folder (ends with /) or page path; null for the whole site.';
comment on column core.integration_actions.idempotency_key is 'The client''s key for one apply: a retried apply returns the same action instead of a second change.';
comment on column core.integration_actions.before_config is 'Frozen snapshot before the change: AllSight''s entries and the site''s AllSight rules as read from the zone (X3).';
comment on column core.integration_actions.requested_config is 'The entries asked for and the rules they compile to.';
comment on column core.integration_actions.after_config is 'Frozen snapshot after the change, read back from Cloudflare: the entries in force and the rules.';
comment on column core.integration_actions.provider_ref is 'Cloudflare''s rule ids, "allow:<id> block:<id>".';
comment on column core.integration_actions.reverts_action_id is 'The action this one undoes.';
comment on column core.integration_actions.request_id is 'The request this action answered.';
comment on column core.integration_actions.verification is 'Read-back and evidence: { config: confirmed | changed | missing, checkedAt, evidence?, note? }.';
comment on column core.integration_actions.verified_at is 'When the crawler''s first request after the change got the new answer (Cloudflare''s data).';
comment on column core.integration_actions.repaired is 'The reconcile job completed it: Cloudflare took the change but AllSight''s record of it hadn''t been written.';

alter table core.integration_actions enable row level security, force row level security;
create policy tenant on core.integration_actions to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table core.cloudflare_rules (
  client_id uuid not null,
  site_id uuid not null,
  connection_id uuid not null,
  read_at timestamptz not null,
  can_read boolean not null,
  ruleset_id text,
  ruleset_version text,
  rules jsonb not null default '[]',
  bot_settings jsonb,
  error text check (char_length(error) <= 1000),
  primary key (client_id, site_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id)
);
comment on table core.cloudflare_rules is 'The site''s zone''s WAF custom rules as AllSight last read them (cloudflare/crawler-rules.ts RuleView[]): what Cloudflare does with each AI crawler. Replaced on every read.';
comment on column core.cloudflare_rules.can_read is 'false when the token can''t read the rules (no Zone WAF Read): rules is then empty and error says why.';
comment on column core.cloudflare_rules.bot_settings is 'The zone''s bot settings ("Block AI bots", AI Labyrinth, managed robots.txt, Bot Fight Mode); null when the token can''t read them.';

alter table core.cloudflare_rules enable row level security, force row level security;
create policy tenant on core.cloudflare_rules to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The audit log (05 §5): append-only, partitioned by month like the other
-- high-volume tables. No foreign keys, so nothing ever cascades into it.
create table ops.audit_log (
  client_id uuid not null,
  audit_id uuid not null default uuidv7(),
  at timestamptz not null default now(),
  site_id uuid,
  actor_user_id uuid,
  event text not null check (event ~ '^[a-z_]+(\.[a-z_]+)+$'),
  target text check (char_length(target) <= 200),
  outcome text not null check (outcome in ('ok', 'refused', 'failed')),
  details jsonb not null default '{}',
  primary key (client_id, at, audit_id)
) partition by range (at);
create index audit_log_site on ops.audit_log (client_id, site_id, at desc);
comment on table ops.audit_log is 'Who did what, when, with what outcome (OWASP logging). Append-only: app_rw can insert and select only. Never holds a secret.';
comment on column ops.audit_log.actor_user_id is 'The user; null for a job. No foreign key: the log outlives what it names.';
comment on column ops.audit_log.event is 'e.g. cloudflare.actions.enable, cloudflare.action.apply, cloudflare.action.request.';
comment on column ops.audit_log.target is 'What it acted on: an action id, a connection id.';
comment on column ops.audit_log.details is 'The facts of the event (crawler, scope, effect, rule ids, the provider''s message); never a token.';
revoke update, delete, truncate on ops.audit_log from app_rw;

alter table ops.audit_log enable row level security, force row level security;
create policy tenant on ops.audit_log to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table ops.audit_log_default partition of ops.audit_log default;
alter table ops.audit_log_default enable row level security, force row level security;
create policy tenant on ops.audit_log_default to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
revoke all on ops.audit_log_default from app_rw;
insert into ops.partitioned_tables (schema_name, table_name) values ('ops', 'audit_log');

select ops.ensure_partitions(date '2026-10-01', date '2027-01-31');

-- The reconcile job (03 §3.6) looks across tenants for actions stuck in
-- applying: ids only, then each is handled in its own tenant.
create function ops.stuck_actions(p_older_than interval)
  returns table (client_id uuid, action_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select a.client_id, a.action_id
      from core.integration_actions a
     where a.status = 'applying'
       and a.updated_at < pg_catalog.now() - p_older_than
     order by a.updated_at
     limit 100
  $$;
comment on function ops.stuck_actions(interval) is 'Actions left in applying longer than p_older_than (the provider call''s outcome unrecorded): ids only, for actions.reconcile.';
revoke all on function ops.stuck_actions(interval) from public;
grant execute on function ops.stuck_actions(interval) to app_rw;
