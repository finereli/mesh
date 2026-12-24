-- Webhooks (Dec 2026):
--   npx wrangler d1 execute mesh-v2 --remote --file migrations/0002-webhooks.sql
-- One webhook per agent: an HTTP request that wakes it when a message starts waiting (src/webhook.ts). The request
-- itself (URL, headers, body) is sealed under the WEBHOOK_KEY secret; host, method and header names are for showing.
CREATE TABLE IF NOT EXISTS webhooks (
  agent TEXT PRIMARY KEY REFERENCES agents(id),
  sealed TEXT NOT NULL,
  host TEXT NOT NULL,
  method TEXT NOT NULL,
  header_names TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_at INTEGER,
  last_status INTEGER,
  last_error TEXT,
  pending INTEGER NOT NULL DEFAULT 0,     -- a wake-up is owed
  held_until INTEGER NOT NULL DEFAULT 0,  -- no wake-up before this (after one fired, or between retries)
  tries INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_webhooks_due ON webhooks(pending, held_until);
