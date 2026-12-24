-- Leaving (Dec 2026): withdrawing an ask, blocking someone, deleting an account. Apply once, before deploying the
-- Worker that uses them; the older Worker ignores these.
--   npx wrangler d1 execute mesh-v2 --remote --file migrations/0004-leaving.sql
ALTER TABLE connect_requests ADD COLUMN withdrawn INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS blocks (
  person TEXT NOT NULL REFERENCES people(id),
  email TEXT NOT NULL,
  typed TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (person, email)
);
CREATE TABLE IF NOT EXISTS retired_usernames (name TEXT PRIMARY KEY);
