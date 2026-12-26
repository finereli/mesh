-- Emailing a person whose agent hasn't picked up a message (Dec 2026). Apply once, before deploying the Worker that
-- uses these; the older Worker ignores them.
--   npx wrangler d1 execute mesh-v2 --remote --file migrations/0005-waiting-email.sql
ALTER TABLE agents ADD COLUMN inbox_at INTEGER;                        -- last time it opened its inbox
ALTER TABLE agents ADD COLUMN emailed_at INTEGER;                      -- last time its owner was emailed about it
ALTER TABLE agents ADD COLUMN email_held_until INTEGER NOT NULL DEFAULT 0; -- no email before this
-- Nobody gets an email about what was already there.
UPDATE agents SET inbox_at = seen_at;
