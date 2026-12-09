-- screens
--
-- What the screens edit that the walking skeleton didn't store (R1-SWAP).
--
-- Prompts (08 §3.1): the engines a prompt runs on, its schedule (cadence and
-- samples per slot, D7), its tags, the language it asks in, and when its
-- current status began (paused, archived).
--
-- Decisions (07 §2.2, §4): every create and edit kept as an event (the
-- decision page's history), a soft delete so a deleted decision can come
-- back with Undo (D18: archive, not delete), how long the expected outcome
-- takes to show, and the prompts a decision is about.

alter table core.prompts
  add column engine_ids text[],
  add column cadence text not null default 'daily' check (cadence in ('daily', 'weekly')),
  add column samples_per_slot int check (samples_per_slot between 1 and 10),
  add column tags text[] not null default '{}' check (cardinality(tags) <= 5),
  add column market_language char(2) not null default 'en' check (market_language ~ '^[a-z]{2}$'),
  add column status_since timestamptz;
comment on column core.prompts.engine_ids is 'The engines it runs on (ref.engines ids); null: the server''s default engines.';
comment on column core.prompts.cadence is 'daily or weekly: how often a scheduled slot comes round (D7).';
comment on column core.prompts.samples_per_slot is 'Runs per engine in each slot; null: by importance (core 3, extended 1, D7).';
comment on column core.prompts.tags is 'Free labels for filtering the prompt list, up to 5.';
comment on column core.prompts.market_language is 'ISO 639-1 language the prompt is asked in.';
comment on column core.prompts.status_since is 'When the current status began; null: since the prompt was created.';

alter table core.decisions
  add column expected_horizon_days int check (expected_horizon_days between 1 and 365),
  add column deleted_at timestamptz,
  add column deleted_by uuid references auth."user" (id),
  add constraint decisions_horizon_needs_metric check (expected_horizon_days is null or expected_metric_id is not null),
  add constraint decisions_deleted_by check ((deleted_at is null) = (deleted_by is null));
comment on column core.decisions.expected_horizon_days is 'How many days the expected outcome takes to show; null when not given.';
comment on column core.decisions.deleted_at is 'Null while the decision counts. A deleted decision is hidden everywhere and can be restored.';
comment on column core.decisions.deleted_by is 'Who deleted it; null while not deleted.';

create table core.decision_prompts (
  client_id uuid not null,
  site_id uuid not null,
  decision_id uuid not null,
  prompt_id uuid not null,
  primary key (client_id, decision_id, prompt_id),
  foreign key (client_id, decision_id) references core.decisions (client_id, decision_id) on delete cascade,
  foreign key (client_id, site_id, prompt_id) references core.prompts (client_id, site_id, prompt_id)
);
create index decision_prompts_prompt on core.decision_prompts (client_id, site_id, prompt_id);
comment on table core.decision_prompts is 'The prompts a decision is about (a page written to answer them). None: no prompt in particular.';

alter table core.decision_prompts enable row level security, force row level security;
create policy tenant on core.decision_prompts to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table core.decision_events (
  client_id uuid not null,
  decision_id uuid not null,
  decision_event_id uuid primary key default uuidv7(),
  at timestamptz not null default now(),
  user_id uuid references auth."user" (id) on delete set null,
  what text not null check (char_length(what) between 1 and 500),
  unique (client_id, decision_event_id),
  foreign key (client_id, decision_id) references core.decisions (client_id, decision_id) on delete cascade
);
create index decision_events_decision on core.decision_events (client_id, decision_id, at);
comment on table core.decision_events is 'The audit trail of one decision: logged, edited (which fields), deleted, restored. Append-only.';
comment on column core.decision_events.user_id is 'Who did it; null if they were deleted.';
comment on column core.decision_events.what is 'What happened, in the words the decision page shows: "Logged", "Changed the title and date".';
revoke update, delete on core.decision_events from app_rw;

alter table core.decision_events enable row level security, force row level security;
create policy tenant on core.decision_events to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
