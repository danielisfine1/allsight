-- oauth
--
-- The app's OAuth client_id is stored as app_id: client_id is the tenant
-- key everywhere else (README, Tenancy).
--
-- OAuth 2.1 for the MCP server (D24, "OAuth comes later"): what lets
-- claude.ai, Claude Desktop's connectors and ChatGPT connect to /mcp with a
-- sign-in and a consent screen instead of a pasted token
-- (server/src/mcp/oauth.ts).
--
--   oauth_clients  apps registered through dynamic client registration
--                  (RFC 7591); a confidential client's secret as a SHA-256
--   oauth_grants   one user's approval of one app: what the account page
--                  lists as a connected app, and revokes
--   oauth_codes    authorization codes (PKCE S256), single use, 5 minutes
--   oauth_tokens   access tokens (1 hour) and refresh tokens (rotated on
--                  every use; using one twice revokes its grant)
--
-- Like access.tokens: user data, not tenant data (no client_id, no tenant
-- policy), only hashes of codes and tokens, and readable by the server's
-- role (secrets_rw) alone.

create table access.oauth_clients (
  app_id text primary key check (app_id ~ '^allsight_client_[A-Za-z0-9_-]{22}$'),
  client_name text not null check (char_length(client_name) between 1 and 200),
  client_uri text check (char_length(client_uri) <= 2000),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
  secret_hash bytea check (secret_hash is null or octet_length(secret_hash) = 32),
  created_at timestamptz not null default now()
);
comment on table access.oauth_clients is 'Apps registered for OAuth (RFC 7591). A registration alone grants nothing; a user must approve it.';
comment on column access.oauth_clients.secret_hash is 'Null for a public client (PKCE only); else SHA-256 of its client_secret.';

create table access.oauth_grants (
  grant_id uuid primary key default uuidv7(),
  app_id text not null references access.oauth_clients (app_id) on delete cascade,
  user_id uuid not null references auth."user" (id) on delete cascade,
  read_only boolean not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index oauth_grants_user on access.oauth_grants (user_id, created_at);
comment on table access.oauth_grants is 'A user''s approval of an app: its tokens act as the user, with the user''s access at each call.';
comment on column access.oauth_grants.read_only is 'true: the app can read but not log decisions, whatever the user''s role.';

create table access.oauth_codes (
  code_hash bytea primary key check (octet_length(code_hash) = 32),
  app_id text not null references access.oauth_clients (app_id) on delete cascade,
  user_id uuid not null references auth."user" (id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  read_only boolean not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  grant_id uuid references access.oauth_grants (grant_id) on delete cascade
);
create index oauth_codes_expires on access.oauth_codes (expires_at);
comment on column access.oauth_codes.grant_id is 'The grant the code was exchanged for: a second exchange revokes it (RFC 9700 §4.5).';

create table access.oauth_tokens (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  grant_id uuid not null references access.oauth_grants (grant_id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index oauth_tokens_grant on access.oauth_tokens (grant_id);
create index oauth_tokens_expires on access.oauth_tokens (expires_at);
comment on column access.oauth_tokens.used_at is 'Refresh tokens: when it was exchanged. A second exchange revokes the grant.';

revoke all on access.oauth_clients, access.oauth_grants, access.oauth_codes, access.oauth_tokens from app_rw;
grant select, insert, update, delete on access.oauth_clients, access.oauth_grants, access.oauth_codes, access.oauth_tokens to secrets_rw;
