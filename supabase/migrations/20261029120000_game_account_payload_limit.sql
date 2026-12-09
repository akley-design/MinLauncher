-- The cloud record of a game account is a few kilobytes: one account
-- document and its secrets envelope. A row that grows past 256 KiB is
-- never a real backup — it is abuse of the free storage of the table, and
-- the launcher rejects payloads of that shape on the way in already.
--
-- NOT VALID keeps the existing rows readable: PostgreSQL enforces the
-- check for new and updated rows from now on, and `VALIDATE CONSTRAINT`
-- can be run in a later maintenance window once every live row is known
-- to comply.
alter table public.minlauncher_game_accounts
  add constraint minlauncher_game_accounts_payload_size
  check (payload is null or octet_length(payload) <= 262144)
  not valid;
