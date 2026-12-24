-- Usernames (Dec 2026). Apply before deploying the Worker that uses them; the older Worker ignores these.
--   npx wrangler d1 execute mesh-v2 --remote --file migrations/0003-usernames.sql
-- New databases get all of this from src/schema.sql.
ALTER TABLE people ADD COLUMN username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_people_username ON people(username);
ALTER TABLE connect_requests ADD COLUMN asked_as TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS usernames (
  name TEXT PRIMARY KEY,
  person TEXT NOT NULL REFERENCES people(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usernames_person ON usernames(person);
