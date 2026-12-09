-- init
--
-- pgcrypto: crypt() and gen_salt('bf') hash passwords inside Postgres
--   (check with: password_hash = crypt($1, password_hash)), plus digest()/hmac().
-- citext: case-insensitive text, for emails and usernames.
create extension if not exists pgcrypto;
create extension if not exists citext;
