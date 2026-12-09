-- alerts
--
-- The alerts inbox (uiux 04 B4, backend 03 §7): every site's "Needs
-- attention" items over time. A worker job (alerts.evaluate) runs the
-- Overview's attention rules for each live site on a schedule and records
-- what it found, so an alert has a history: first seen, last seen, resolved.
-- When the same rule fires again after it was resolved, that is a new alert.
--
--   core.alerts         one row per alert: the rule that raised it (the
--                       attention item's id), its latest wording and
--                       actions, and when it was first seen, last seen and
--                       resolved
--   core.alert_reads    who has read which alert (each user's own inbox)
--   ops.alert_checks    when each site's rules last ran ("last checked")
--   ops.alert_sites()   the live sites, across tenants, for the job: ids only

create table core.alerts (
  client_id uuid not null,
  alert_id uuid primary key default uuidv7(),
  site_id uuid not null,
  rule text not null check (char_length(rule) between 1 and 100),
  severity text not null check (severity in ('critical', 'serious', 'warning')),
  title text not null check (char_length(title) between 1 and 500),
  evidence text not null check (char_length(evidence) <= 4000),
  provenance text not null check (provenance in ('measured', 'reported', 'sampled', 'estimated', 'ai_generated')),
  actions jsonb not null default '[]' check (jsonb_typeof(actions) = 'array'),
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  resolved_at timestamptz,
  unique (client_id, alert_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  check (last_seen_at >= first_seen_at),
  check (resolved_at is null or resolved_at >= last_seen_at)
);
-- One open alert per site and rule: the evaluator updates it in place.
create unique index alerts_open on core.alerts (client_id, site_id, rule) where resolved_at is null;
create index alerts_site on core.alerts (client_id, site_id, first_seen_at desc);
comment on table core.alerts is 'Each time a "Needs attention" rule (api/overview.ts) fired for a site, from first seen to resolved: the alerts inbox and the portfolio read this.';
comment on column core.alerts.rule is 'The attention item''s id, such as att_cloudflare_access or att_refused_openai.';
comment on column core.alerts.title is 'The latest wording, refreshed on every check while open.';
comment on column core.alerts.actions is 'The item''s actions: [{ label, section }], section a path under the site.';
comment on column core.alerts.last_seen_at is 'The last check that still found it.';
comment on column core.alerts.resolved_at is 'The first check that no longer found it. Null while open.';

alter table core.alerts enable row level security, force row level security;
create policy tenant on core.alerts to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table core.alert_reads (
  client_id uuid not null,
  alert_id uuid not null,
  user_id uuid not null references auth."user" (id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (client_id, alert_id, user_id),
  foreign key (client_id, alert_id) references core.alerts (client_id, alert_id) on delete cascade
);
create index alert_reads_user on core.alert_reads (user_id);
comment on table core.alert_reads is 'Alerts a user marked as read: each user has their own unread count.';

alter table core.alert_reads enable row level security, force row level security;
create policy tenant on core.alert_reads to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table ops.alert_checks (
  client_id uuid not null,
  site_id uuid not null,
  checked_at timestamptz not null,
  primary key (client_id, site_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table ops.alert_checks is 'When alerts.evaluate last ran a site''s rules: "Nothing needs attention. Last checked 2 min ago."';

alter table ops.alert_checks enable row level security, force row level security;
create policy tenant on ops.alert_checks to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The scheduled evaluation finds every live site before it has a tenant
-- scope to look in: ids only, then it works inside each site's client.
create function ops.alert_sites()
  returns table (client_id uuid, site_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select s.client_id, s.site_id
      from core.sites s
      join core.clients c on c.client_id = s.client_id
     where s.archived_at is null and c.archived_at is null
     order by 1, 2
  $$;
comment on function ops.alert_sites() is 'Live sites of live clients, for alerts.evaluate: ids only.';
revoke all on function ops.alert_sites() from public;
grant execute on function ops.alert_sites() to app_rw;
