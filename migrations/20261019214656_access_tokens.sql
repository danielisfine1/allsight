-- access tokens
--
-- Personal access tokens (D24): a user creates one in their account and
-- pastes it into an AI assistant's MCP settings; every MCP call sends it as
-- a bearer token, and the server resolves it to the user, who then sees
-- exactly what they see in the app (server/src/mcp/tokens.ts).
--
-- Only the token's SHA-256 is stored: the token is 32 random bytes, shown
-- once when it is made, so the hash can't be turned back into it
-- (04 §6: no secrets in keys). The table belongs to a user, not a tenant,
-- so it carries no client_id and isn't under the tenant policy.
--
-- Like the vault, it is the server's alone: secrets_rw (held by
-- DB_SERVER_USER) reads and writes it, and app_rw, the web app's role, can't
-- read even the hashes or add a token for anyone.

do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'secrets_rw') then
    create role secrets_rw nologin;
  end if;
end
$$;

create schema access;
grant usage on schema access to secrets_rw;

create table access.tokens (
  token_id uuid primary key default uuidv7(),
  user_id uuid not null references auth."user" (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  last4 text not null check (char_length(last4) = 4),
  read_only boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  check (expires_at is null or expires_at > created_at)
);
create index tokens_user on access.tokens (user_id, created_at);
comment on table access.tokens is 'Personal access tokens for the MCP server (D24): a token acts as its user, with that user''s access.';
comment on column access.tokens.name is 'What the user called it, e.g. "Claude Desktop on my laptop".';
comment on column access.tokens.token_hash is 'SHA-256 of the whole token string; the token itself is never stored.';
comment on column access.tokens.last4 is 'The token''s last four characters, so the user can tell tokens apart.';
comment on column access.tokens.read_only is 'true: the token can read but not write (no log_decision), whatever the user''s role.';
comment on column access.tokens.expires_at is 'Null: never expires. After it, the token is refused.';
comment on column access.tokens.last_used_at is 'Updated at most once a minute.';
comment on column access.tokens.revoked_at is 'Null while usable. Revoked tokens are kept, so the list shows them.';

-- Owner-created tables are granted to app_rw by default (db/init): take that
-- back here.
revoke all on access.tokens from app_rw;
grant select, insert, update on access.tokens to secrets_rw;
