-- archive
--
-- The BD cPanel archive pull (D20, D23): a site's monthly access-log
-- archives (logs/<host>-ssl_log-<Mon>-<Year>.gz), fetched daily over FTP(S)
-- with credentials in the vault. Only AI crawler and AI-referral lines are
-- kept (human IPs truncated); every other line is counted and dropped. The
-- archive is the complete record: for the days it covers whole, the rollups
-- read it instead of the collector's events (contract C13).
--
--   core.connections         gains source 'logs' and credential kind ftp_password
--   core.archive_connections the FTP account's non-secret settings (1:1)
--   raw.archive_pulls        each archive file fetched: its size, SHA-256 and
--                            line counts, and the kept lines in object storage
--   ops.archive_files        each file's latest state: what span it covers

alter table core.connections drop constraint connections_source_check;
alter table core.connections add constraint connections_source_check check (source in ('cloudflare', 'logs'));
alter table core.connections drop constraint connections_credential_kind_check;
alter table core.connections add constraint connections_credential_kind_check check (credential_kind in ('api_token', 'ftp_password'));
alter table core.connections drop constraint connections_external_id_check;
alter table core.connections add constraint connections_external_id_check check (
  case source when 'cloudflare' then external_id ~ '^[0-9a-f]{32}$' else char_length(external_id) <= 400 end
);
comment on column core.connections.external_id is 'The account picked: a Cloudflare zone id; for a cPanel archive, ftp://user@host:port/directory. Null while the user hasn''t picked one (status connecting).';
comment on column core.connections.credential_kind is 'api_token: a client-created token, pasted (D19 fallback for S1). ftp_password: an FTP account''s password (cPanel archive). OAuth comes later.';

create table core.archive_connections (
  client_id uuid not null,
  connection_id uuid not null,
  ftp_host text not null check (char_length(ftp_host) between 1 and 253),
  ftp_port int not null check (ftp_port between 1 and 65535),
  ftp_tls text not null check (ftp_tls in ('explicit', 'implicit', 'none')),
  ftp_user text not null check (char_length(ftp_user) between 1 and 200),
  directory text not null check (char_length(directory) between 1 and 500),
  created_at timestamptz not null default now(),
  primary key (client_id, connection_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id) on delete cascade
);
comment on table core.archive_connections is 'How to reach a site''s cPanel log archives: the FTP server, the account (preferably one restricted to logs/) and the directory the archives are in. The password is in vault.connection_secrets.';
comment on column core.archive_connections.ftp_tls is 'explicit: AUTH TLS on the plain port (the default); implicit: TLS from the start (990); none: plain FTP, only when the server offers nothing else.';
comment on column core.archive_connections.directory is 'Where the -ssl_log- archives are, relative to the FTP login: "logs" for the account''s main FTP user, "." for an account restricted to logs/.';

alter table core.archive_connections enable row level security, force row level security;
create policy tenant on core.archive_connections to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table raw.archive_pulls (
  client_id uuid not null,
  pull_id bigint generated always as identity primary key,
  connection_id uuid not null,
  file_name text not null check (char_length(file_name) <= 300),
  file_bytes bigint not null check (file_bytes >= 0),
  file_sha256 bytea not null check (octet_length(file_sha256) = 32),
  file_modified_at timestamptz,
  lines_total int not null check (lines_total >= 0),
  lines_kept int not null check (lines_kept >= 0),
  lines_rejected int not null check (lines_rejected >= 0),
  first_line_at timestamptz,
  last_line_at timestamptz,
  body_key text not null,
  body_sha256 bytea not null check (octet_length(body_sha256) = 32),
  body_bytes int not null check (body_bytes >= 0),
  parser_version text not null,
  received_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  unique (client_id, pull_id),
  -- The same file fetched again unchanged is one record.
  unique (client_id, connection_id, file_name, file_sha256),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  check (lines_kept + lines_rejected <= lines_total)
);
comment on table raw.archive_pulls is 'Every cPanel archive file fetched: its name, size and SHA-256 as downloaded, how many lines it had, kept (AI crawler or AI referral) and couldn''t parse, and the kept lines in object storage. Human lines are never stored. Append-only.';
comment on column raw.archive_pulls.body_key is 'Object-storage key of the kept lines (gzipped): clients/<client_id>/archive-lines/…. AI-referral lines have their IP truncated and their query trimmed to utm_* before they are stored.';
comment on column raw.archive_pulls.parser_version is 'The parser and filter that chose the kept lines (archive_lines@1).';
create index archive_pulls_connection on raw.archive_pulls (client_id, connection_id, received_at desc);
revoke update, delete on raw.archive_pulls from app_rw;

alter table raw.archive_pulls enable row level security, force row level security;
create policy tenant on raw.archive_pulls to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

create table ops.archive_files (
  client_id uuid not null,
  connection_id uuid not null,
  file_name text not null,
  host text not null,
  month date not null check (extract(day from month) = 1),
  status text not null check (status in ('done', 'failed')),
  covers_from timestamptz,
  covers_to timestamptz,
  file_bytes bigint,
  file_modified_at timestamptz,
  last_pull_id bigint,
  pulled_at timestamptz not null default now(),
  error text,
  primary key (client_id, connection_id, file_name),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id),
  foreign key (client_id, last_pull_id) references raw.archive_pulls (client_id, pull_id),
  check ((status = 'done') = (covers_from is not null and covers_to is not null and last_pull_id is not null)),
  check (covers_to >= covers_from)
);
comment on table ops.archive_files is 'The latest state of each archive file: the span of time it holds every request for (covers_from..covers_to), which decides the days the archive replaces the collector.';
comment on column ops.archive_files.covers_from is 'The start of the file''s month, in the log''s own UTC offset.';
comment on column ops.archive_files.covers_to is 'The last line''s time, or the end of the month once the next month''s file exists (cPanel has moved on to it).';

alter table ops.archive_files enable row level security, force row level security;
create policy tenant on ops.archive_files to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- Lineage of the facts (facts.log_requests came first, in the ingest migration).
alter table facts.log_requests add foreign key (client_id, pull_id) references raw.archive_pulls (client_id, pull_id);
alter table facts.log_requests add foreign key (client_id, key_id) references core.ingest_keys (client_id, key_id);
