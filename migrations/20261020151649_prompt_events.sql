-- prompt events
--
-- W5-C: a prompt's edit history (08 §4, §7 History tab). Wording changes
-- are versions (core.prompt_versions); everything else that changes what or
-- when a prompt runs (engines, schedule, market, tags, pause, resume,
-- archive) is an event here, in words the History tab shows: "Added Claude"
-- or "Paused". Append-only, like the decisions' events.

create table core.prompt_events (
  client_id uuid not null,
  site_id uuid not null,
  prompt_id uuid not null,
  prompt_event_id uuid primary key default uuidv7(),
  at timestamptz not null default now(),
  user_id uuid references auth."user" (id) on delete set null,
  what text not null check (char_length(what) between 1 and 500),
  unique (client_id, prompt_event_id),
  foreign key (client_id, site_id, prompt_id) references core.prompts (client_id, site_id, prompt_id)
);
create index prompt_events_prompt on core.prompt_events (client_id, site_id, prompt_id, at);
comment on table core.prompt_events is 'What changed on a prompt, besides its wording (versions): created, engines, schedule, market, tags, paused, resumed, archived. Append-only.';
comment on column core.prompt_events.user_id is 'Who did it; null if they were deleted.';
comment on column core.prompt_events.what is 'What happened, in the words the History tab shows: "Added Claude", "Paused".';
revoke update, delete on core.prompt_events from app_rw;

alter table core.prompt_events enable row level security, force row level security;
create policy tenant on core.prompt_events to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
