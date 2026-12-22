-- v3 -> v3 + app (Dec 2026). For a database made from an older src/schema.sql:
--   npx wrangler d1 execute mesh-v2 --remote --file migrations/0001-app.sql
-- New databases get all of this from src/schema.sql.
ALTER TABLE people ADD COLUMN name TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL REFERENCES people(id),
  sealed_priv TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  person TEXT NOT NULL REFERENCES people(id),
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_push_subs_person ON push_subs(person);
