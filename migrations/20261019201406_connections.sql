-- connections
--
-- A link from a site to a third-party account (04 §5.2 core.connections),
-- and its credentials, encrypted, in the vault (05 §1, D16 conditions 3–4).
--
-- The vault is readable only by secrets_rw, a group role held by the
-- server's login role (DB_SERVER_USER), not by app_rw: the web app, which
-- connects as DB_APP_USER, can't read even the ciphertext. secrets_rw is
-- created here when it doesn't exist yet (db/init/20-server-role.sh makes it
-- on a fresh volume; `npm run db:roles` gives it to the server's login role).
-- The server encrypts before the INSERT (server/src/vault.ts): plaintext
-- never reaches Postgres, not even as a bind parameter.

do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'secrets_rw') then
    create role secrets_rw nologin;
  end if;
end
$$;

create schema vault;
grant usage on schema vault to secrets_rw;

create table core.connections (
  client_id uuid not null,
  site_id uuid not null,
  connection_id uuid primary key default uuidv7(),
  source text not null references ref.sources check (source in ('cloudflare')),
  status text not null check (status in (
    'connecting', 'backfilling', 'healthy', 'stale', 'token_expired', 'reauth_required',
    'insufficient_scope', 'rate_limited', 'provider_error', 'paused_by_user'
  )),
  status_note text check (char_length(status_note) <= 500),
  external_id text check (external_id ~ '^[0-9a-f]{32}$'),
  external_name text,
  account_id text,
  account_name text,
  plan text,
  credential_kind text not null check (credential_kind in ('api_token')),
  token_kind text check (token_kind in ('user', 'account')),
  token_last4 text check (char_length(token_last4) = 4),
  token_expires_at timestamptz,
  zone_read boolean,
  analytics_read boolean,
  history_seconds int check (history_seconds > 0),
  max_window_seconds int check (max_window_seconds > 0),
  page_size int check (page_size > 0),
  connected_by uuid references auth."user" (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  checked_at timestamptz,
  last_sync_at timestamptz,
  disconnected_at timestamptz,
  unique (client_id, connection_id),
  foreign key (client_id, site_id) references core.sites (client_id, site_id),
  check ((external_id is null) = (external_name is null))
);
-- 04 §6: one live connection per site, source and external account.
create unique index connections_live_external on core.connections (site_id, source, external_id)
  where disconnected_at is null and external_id is not null;
create index connections_site on core.connections (client_id, site_id);
comment on table core.connections is 'A link from a site to one third-party account (a Cloudflare zone, later a GA4 property or GSC site) and its health. Secrets are in vault.connection_secrets, never here.';
comment on column core.connections.status is 'The UI''s state code (contract-for-backend §16), kept current by the server and the sync jobs.';
comment on column core.connections.status_note is 'One line on why the status is what it is; null when healthy.';
comment on column core.connections.external_id is 'The account picked: a Cloudflare zone id. Null while the user hasn''t picked one (status connecting).';
comment on column core.connections.external_name is 'The account''s name as the provider shows it (the zone name).';
comment on column core.connections.account_id is 'The provider account that owns the zone; null until a zone is picked.';
comment on column core.connections.plan is 'The zone''s plan (free, pro, business, enterprise), which sets how much history GraphQL serves.';
comment on column core.connections.credential_kind is 'api_token: a client-created token, pasted (D19 fallback for S1). OAuth comes later.';
comment on column core.connections.token_kind is 'Cloudflare token type: account-owned (cfat_) or user. Null if it couldn''t be read.';
comment on column core.connections.token_last4 is 'The token''s last four characters, to tell tokens apart in the UI. The token itself is only in the vault.';
comment on column core.connections.token_expires_at is 'When the token expires, if it was created with an expiry; null otherwise.';
comment on column core.connections.zone_read is 'The token can list zones (Zone Read). Null before the first check.';
comment on column core.connections.analytics_read is 'The token can read the zone''s GraphQL analytics (Analytics Read). Null until a zone is picked.';
comment on column core.connections.history_seconds is 'How far back the zone''s plan lets GraphQL read (settings.notOlderThan). Null until a zone is picked.';
comment on column core.connections.max_window_seconds is 'The widest time range one GraphQL query may cover (settings.maxDuration).';
comment on column core.connections.page_size is 'The most rows one GraphQL query returns (settings.maxPageSize).';
comment on column core.connections.connected_by is 'The user who added the connection; null if they were deleted.';
comment on column core.connections.checked_at is 'When the token was last verified against Cloudflare.';
comment on column core.connections.last_sync_at is 'When a pull last succeeded.';
comment on column core.connections.disconnected_at is 'Null while connected. Disconnecting keeps the history and deletes the secret.';

alter table core.connections enable row level security, force row level security;
create policy tenant on core.connections to app_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));

-- The vault ---------------------------------------------------------------
--
-- Envelope encryption (05 §1.1): the secret is encrypted with a fresh data
-- key (AES-256-GCM), and the data key is encrypted with the key-encryption
-- key, which is in a file outside .env (CREDENTIALS_KEK_FILE). Both layers
-- authenticate client_id ‖ connection_id ‖ provider ‖ kek_version, so a
-- ciphertext copied to another row or tenant fails to decrypt.

create table vault.connection_secrets (
  client_id uuid not null,
  connection_id uuid not null,
  provider text not null,
  kek_version int not null check (kek_version >= 1),
  wrapped_dek bytea not null check (octet_length(wrapped_dek) = 60),
  ciphertext bytea not null check (octet_length(ciphertext) between 29 and 65536),
  created_at timestamptz not null default now(),
  primary key (client_id, connection_id),
  foreign key (client_id, connection_id) references core.connections (client_id, connection_id) on delete cascade
);
comment on table vault.connection_secrets is 'The encrypted credentials of one connection, 1:1 with core.connections. Rewritten with a fresh data key on every update.';
comment on column vault.connection_secrets.provider is 'Bound into the ciphertext (AAD), with the ids and kek_version.';
comment on column vault.connection_secrets.kek_version is 'Which key-encryption key wrapped the data key; rotation rewraps rows to the newest.';
comment on column vault.connection_secrets.wrapped_dek is 'The data key, AES-256-GCM under the KEK: 12-byte IV, 16-byte tag, 32-byte key.';
comment on column vault.connection_secrets.ciphertext is 'The secret (JSON), AES-256-GCM under the data key: 12-byte IV, 16-byte tag, then the encrypted bytes.';

-- Owner-created tables are granted to app_rw by default (db/init): take that
-- back here, so the vault is secrets_rw's alone.
revoke all on vault.connection_secrets from app_rw;
grant select, insert, update, delete on vault.connection_secrets to secrets_rw;

alter table vault.connection_secrets enable row level security, force row level security;
create policy tenant on vault.connection_secrets to secrets_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
