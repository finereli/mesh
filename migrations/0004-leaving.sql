-- Leaving (Dec 2026): withdrawing an ask, blocking someone, deleting an account, not being
-- emailed; and which account sent which report. Apply once, before deploying the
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

-- People who asked Mesh not to email them, as sha256 of the address: enough to check one, not to read the list.
CREATE TABLE IF NOT EXISTS no_mail (email_hash TEXT PRIMARY KEY);

-- Which person's agent sent which public issue (pwa-kit feedback). Never shown in the issue.
CREATE TABLE IF NOT EXISTS feedback_reports (
  issue INTEGER PRIMARY KEY,        -- the GitHub issue's number
  account TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_reports_account ON feedback_reports(account, created_at);
