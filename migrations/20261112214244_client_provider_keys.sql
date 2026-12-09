-- client provider keys
--
-- A client's own API key for an answer engine provider (OpenAI, Anthropic,
-- Perplexity). A prompt run uses its client's key when there is one, else
-- the server's (OPENAI_API_KEY and the others in .env). One key per client
-- and provider; setting it again replaces it. Backend only for now: set
-- through POST /internal/clients/provider-keys/set (owners and admins).
--
--   vault.client_provider_keys  the key, encrypted like connection secrets
--                               (server/src/vault.ts; AAD client_id ‖
--                               provider ‖ provider_key ‖ kek_version),
--                               readable by secrets_rw only. last4 lets
--                               people tell keys apart without seeing one.

create table vault.client_provider_keys (
  client_id uuid not null references core.clients,
  provider text not null check (provider in ('openai', 'anthropic', 'perplexity')),
  last4 text not null check (char_length(last4) = 4),
  kek_version int not null check (kek_version >= 1),
  wrapped_dek bytea not null check (octet_length(wrapped_dek) = 60),
  ciphertext bytea not null check (octet_length(ciphertext) between 29 and 8192),
  created_by uuid references auth."user" (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (client_id, provider)
);
comment on table vault.client_provider_keys is 'A client''s own answer engine API key, one per provider: its prompt runs use it instead of the server''s. Encrypted (server/src/vault.ts; AAD client_id ‖ provider ‖ provider_key ‖ kek_version).';
comment on column vault.client_provider_keys.last4 is 'The key''s last four characters, to tell keys apart in a listing.';

revoke all on vault.client_provider_keys from app_rw;
grant select, insert, update, delete on vault.client_provider_keys to secrets_rw;
alter table vault.client_provider_keys enable row level security, force row level security;
create policy tenant on vault.client_provider_keys to secrets_rw
  using (client_id = any ((select core.current_client_ids())::uuid[]));
