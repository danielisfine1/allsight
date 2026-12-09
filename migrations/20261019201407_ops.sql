-- ops
--
-- The derived-data zones (04 §3) and the machinery that keeps them current:
--   raw     what we received, exactly; append-only for the app
--   facts   typed rows derived from raw by a versioned deriver, replaced per window
--   rollup  additive aggregates for dashboards, rebuilt per dirty window (04 §11.5)
--   ops     dirty windows, sync runs and windows, partition maintenance
-- Every table here with a client_id is a tenant table: RLS enabled and forced
-- with the tenant policy, like core.

create schema raw;
create schema facts;
create schema rollup;
create schema ops;
grant usage on schema raw, facts, rollup, ops to app_rw;

-- Partition maintenance (04 §11.2, D16 condition 3) ----------------------
--
-- High-volume tables are partitioned by month on their time column from
-- the start. Making a partition is DDL, which the runtime role can't do, so
-- the owner provides ops.ensure_partitions(): SECURITY DEFINER, pinned
-- search_path, every name schema-qualified, and it touches only the tables
-- listed in ops.partitioned_tables (owner-maintained, read-only for the
-- app): no table names come from the caller, only dates. Each partition
-- gets the tenant policy and no grants: the app reaches rows through the
-- parent, never a partition directly. Every partitioned table also has a
-- DEFAULT partition, which should stay empty (a self-check later alarms if
-- not).

create table ops.partitioned_tables (
  schema_name text not null,
  table_name text not null,
  primary key (schema_name, table_name)
);
comment on table ops.partitioned_tables is 'The monthly-partitioned tables ops.ensure_partitions() maintains. Rows are added by the migration that creates each table.';
revoke insert, update, delete on ops.partitioned_tables from app_rw;

-- Bounds are written as dates; for a timestamptz key Postgres reads them in
-- the session's time zone, so the function pins UTC: months start at UTC
-- midnight whoever calls it.
create function ops.ensure_partitions(p_from date, p_to date) returns int
  language plpgsql security definer
  set search_path = pg_catalog, pg_temp
  set timezone = 'UTC'
  as $$
declare
  t record;
  month date;
  part text;
  made int := 0;
begin
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'ensure_partitions: give a from and a to date, from first';
  end if;
  -- Bounds keep one call from making thousands of tables.
  if p_from < date '2020-01-01' or p_to > current_date + 400 or (p_to - p_from) > 1100 then
    raise exception 'ensure_partitions: % to % is out of range', p_from, p_to;
  end if;
  for t in select schema_name, table_name from ops.partitioned_tables order by 1, 2 loop
    month := date_trunc('month', p_from)::date;
    while month <= p_to loop
      part := t.table_name || '_p' || to_char(month, 'YYYYMM');
      if pg_catalog.to_regclass(pg_catalog.format('%I.%I', t.schema_name, part)) is null then
        execute pg_catalog.format(
          'create table %I.%I partition of %I.%I for values from (%L) to (%L)',
          t.schema_name, part, t.schema_name, t.table_name, month, (month + interval '1 month')::date
        );
        execute pg_catalog.format('alter table %I.%I enable row level security, force row level security', t.schema_name, part);
        execute pg_catalog.format(
          'create policy tenant on %I.%I to app_rw using (client_id = any ((select core.current_client_ids())::uuid[]))',
          t.schema_name, part
        );
        execute pg_catalog.format('revoke all on %I.%I from app_rw', t.schema_name, part);
        made := made + 1;
      end if;
      month := (month + interval '1 month')::date;
    end loop;
  end loop;
  return made;
end
$$;
comment on function ops.ensure_partitions(date, date) is 'Creates the monthly partitions covering p_from..p_to for every table in ops.partitioned_tables, with the tenant policy. Returns how many it made.';
revoke all on function ops.ensure_partitions(date, date) from public;
grant execute on function ops.ensure_partitions(date, date) to app_rw;

-- Dirty windows (04 §11.5) -----------------------------------------------
--
-- A producer marks the (site, source, day) windows it touched in the same
-- transaction as its facts; the rollup job claims them FOR UPDATE SKIP
-- LOCKED, recomputes each whole window from facts, and clears the marker
-- only if its generation is unchanged. Nothing relies on id order.

create table ops.dirty_windows (
  client_id uuid not null,
  site_id uuid not null,
  source text not null references ref.sources,
  day date not null,
  generation bigint not null default 1 check (generation >= 1),
  dirtied_at timestamptz not null default now(),
  primary key (client_id, site_id, source, day),
  foreign key (client_id, site_id) references core.sites (client_id, site_id)
);
comment on table ops.dirty_windows is 'Windows (site × source × local day) whose rollups must be recomputed from facts.';
comment on column ops.dirty_windows.day is 'A day in the site''s timezone.';
comment on column ops.dirty_windows.generation is 'Bumped on every mark, so a recompute that raced a newer mark leaves the window dirty.';

alter table ops.dirty_windows enable row level security, force row level security;
create policy tenant on ops.dirty_windows to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Syncs (03 §6: one code path for backfill and live) ---------------------

create table ops.sync_runs (
  client_id uuid not null,
  sync_run_id uuid primary key default uuidv7(),
  connection_id uuid not null,
  kind text not null check (kind in ('backfill', 'scheduled')),
  window_from timestamptz not null,
  window_to timestamptz not null,
  windows_total int not null check (windows_total >= 0),
  windows_done int not null default 0 check (windows_done >= 0),
  windows_failed int not null default 0 check (windows_failed >= 0),
  status text not null default 'running' check (status in ('running', 'succeeded', 'partial', 'failed')),
  rows bigint not null default 0 check (rows >= 0),
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (client_id, sync_run_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  check (window_to > window_from),
  check (windows_done + windows_failed <= windows_total),
  check ((status = 'running') = (finished_at is null))
);
create index sync_runs_connection on ops.sync_runs (client_id, connection_id, started_at desc);
comment on table ops.sync_runs is 'One connector sync or backfill: its range, progress (the UI''s backfilling %) and outcome.';
comment on column ops.sync_runs.status is 'partial: finished with some windows failed.';
comment on column ops.sync_runs.error is 'The last window error, for the operator; null when none failed.';

alter table ops.sync_runs enable row level security, force row level security;
create policy tenant on ops.sync_runs to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table ops.sync_windows (
  client_id uuid not null,
  connection_id uuid not null,
  window_from timestamptz not null,
  window_to timestamptz not null,
  status text not null check (status in ('pending', 'done', 'failed')),
  complete boolean,
  partial_day boolean not null,
  rows int not null default 0 check (rows >= 0),
  attempts int not null default 0 check (attempts >= 0),
  error text,
  sync_run_id uuid,
  updated_at timestamptz not null default now(),
  primary key (client_id, connection_id, window_from),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  foreign key (client_id, sync_run_id) references ops.sync_runs (client_id, sync_run_id),
  check (window_to > window_from),
  check ((status = 'done') = (complete is not null))
);
comment on table ops.sync_windows is 'The latest state of each pulled window (a UTC day for Cloudflare): what coverage and gaps are computed from.';
comment on column ops.sync_windows.complete is 'False when paging stopped before the provider ran out of rows; null until done.';
comment on column ops.sync_windows.partial_day is 'The window covers less than its whole UTC day (the oldest reachable day, or today).';
comment on column ops.sync_windows.error is 'Why the last attempt failed; null when it didn''t.';
comment on column ops.sync_windows.sync_run_id is 'The sync run that last pulled it; null for a window pulled outside one.';

alter table ops.sync_windows enable row level security, force row level security;
create policy tenant on ops.sync_windows to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Coverage (04 §5.6 source_coverage_day, §12 "Window") -------------------

create table rollup.source_coverage_day (
  client_id uuid not null,
  site_id uuid not null,
  source text not null references ref.sources,
  day date not null,
  state text not null check (state in ('final', 'partial', 'gap')),
  reason text check (reason in (
    'not_connected', 'before_history', 'sync_failed', 'token_expired', 'quota_exceeded',
    'collector_outage', 'source_delay', 'paused', 'budget_exhausted'
  )),
  deriver_version text not null,
  computed_at timestamptz not null default now(),
  primary key (client_id, site_id, source, day),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  check ((state = 'gap') = (reason is not null))
);
comment on table rollup.source_coverage_day is 'Per site, source and local day: final, partial (still open, or only partly pulled) or gap with the UI''s reason code. Feeds partial, gaps[] and dataThrough.';

alter table rollup.source_coverage_day enable row level security, force row level security;
create policy tenant on rollup.source_coverage_day to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Jobs that act for no user ----------------------------------------------
--
-- The hourly Cloudflare sync has to find every live connection before it has
-- a tenant scope to look in. This returns exactly that, and no secrets: the
-- job then works inside each connection's own tenant (inTenant).

create function ops.live_connections(p_source text)
  returns table (client_id uuid, site_id uuid, connection_id uuid)
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select c.client_id, c.site_id, c.connection_id
      from core.connections c
     where c.source = p_source
       and c.disconnected_at is null
       and c.external_id is not null
       and c.status not in ('token_expired', 'reauth_required', 'insufficient_scope', 'paused_by_user')
     order by c.client_id, c.connection_id
  $$;
comment on function ops.live_connections(text) is 'Connections a scheduled sync should pull: zone picked, not disconnected, credentials not known to be broken.';
revoke all on function ops.live_connections(text) from public;
grant execute on function ops.live_connections(text) to app_rw;
