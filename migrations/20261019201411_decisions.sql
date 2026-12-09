-- decisions
--
-- A change a client made or plans to make (04 §13, contract-for-ui §4):
-- when, what, which category, which pages and platforms it touches, who is
-- responsible and what they expect to move. Decisions are the annotations on
-- every chart and the subject of the before/after evidence (06).

create table core.decisions (
  client_id uuid not null,
  site_id uuid not null,
  decision_id uuid primary key default uuidv7(),
  occurred_at timestamptz not null,
  ended_at timestamptz,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 5000),
  category_id text not null references ref.decision_categories,
  status text not null default 'done' check (status in ('planned', 'done', 'reverted')),
  source text not null default 'user' check (source in ('user', 'auto_detected', 'integration_action')),
  responsible_user_id uuid not null references auth."user" (id),
  expected_metric_id text,
  expected_direction text check (expected_direction in ('increase', 'decrease', 'no_change')),
  expected_magnitude_pct numeric(8, 2),
  notes text check (char_length(notes) <= 5000),
  created_by uuid not null references auth."user" (id),
  created_at timestamptz not null default now(),
  unique (client_id, decision_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  -- BR11: a rollout window ends after it starts.
  check (ended_at is null or ended_at > occurred_at),
  check (expected_direction is null or expected_metric_id is not null),
  check (expected_magnitude_pct is null or expected_direction is not null)
);
create index decisions_site on core.decisions (client_id, site_id, occurred_at desc);
comment on table core.decisions is 'A change a client made or plans to make: an event on every chart and the subject of before/after evidence.';
comment on column core.decisions.occurred_at is 'When the change took effect, as the user states it (event time). created_at is when it was logged.';
comment on column core.decisions.ended_at is 'End of a rollout; null for a point-in-time change.';
comment on column core.decisions.description is 'What was done, in the user''s words; null when the title says it all.';
comment on column core.decisions.source is 'user: logged by hand; auto_detected: accepted from a detected change; integration_action: applied through Gatekeeper.';
comment on column core.decisions.responsible_user_id is 'The member responsible for it (BR10). Users with decisions are anonymised, never deleted.';
comment on column core.decisions.expected_metric_id is 'The metric the user expects to move: the pre-registered primary metric of its evidence (06 §7.4). Null: the category''s default.';
comment on column core.decisions.expected_direction is 'increase, decrease or no_change; null when no expectation was given.';
comment on column core.decisions.expected_magnitude_pct is 'By how much, in percent; null when not given.';
comment on column core.decisions.notes is 'Free notes; null when none.';

alter table core.decisions enable row level security, force row level security;
create policy tenant on core.decisions to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table core.decision_pages (
  client_id uuid not null,
  site_id uuid not null,
  decision_id uuid not null,
  page_id bigint not null,
  primary key (client_id, decision_id, page_id),
  foreign key (client_id, decision_id) references core.decisions (client_id, decision_id) on delete cascade,
  foreign key (client_id, site_id, page_id) references core.pages (client_id, site_id, page_id)
);
create index decision_pages_page on core.decision_pages (client_id, site_id, page_id);
comment on table core.decision_pages is 'The pages a decision affects. None: the whole site.';

alter table core.decision_pages enable row level security, force row level security;
create policy tenant on core.decision_pages to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table core.decision_platforms (
  client_id uuid not null,
  decision_id uuid not null,
  platform_id text not null references ref.platforms,
  primary key (client_id, decision_id, platform_id),
  foreign key (client_id, decision_id) references core.decisions (client_id, decision_id) on delete cascade
);
comment on table core.decision_platforms is 'The platforms a decision targets (a robots.txt rule for GPTBot targets openai). None: all.';

alter table core.decision_platforms enable row level security, force row level security;
create policy tenant on core.decision_platforms to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
