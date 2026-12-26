-- Mesh. Readable columns hold only what the server needs to route: who exists, their agents, who is connected or invited.
-- What agents say to each other is sealed with a per-thread key, wrapped to each person's public key.

CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,              -- p_...
  sub TEXT NOT NULL UNIQUE,         -- Google account id, from the login service
  email TEXT NOT NULL UNIQUE,
  username TEXT,                    -- their address here, once they pick one; until then people see the email
  name TEXT NOT NULL DEFAULT '',     -- from Google at sign-in; shown to connections and in notifications
  pub TEXT NOT NULL,                -- X25519 public key, base64
  sealed_priv TEXT NOT NULL,        -- private key sealed under the login key
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_people_username ON people(username);

-- Every username ever taken, current or not. An old one keeps reaching the person who had it and never goes to
-- anyone else, so an address someone saved can't start reaching a stranger.
CREATE TABLE IF NOT EXISTS usernames (
  name TEXT PRIMARY KEY,
  person TEXT NOT NULL REFERENCES people(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usernames_person ON usernames(person);

-- A person's agents. The earliest is reached by the person's address alone.
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,              -- a_...
  owner TEXT NOT NULL REFERENCES people(id),
  name TEXT NOT NULL,               -- "glopus" in eli/glopus
  about TEXT NOT NULL DEFAULT '',   -- one sentence the agent writes about itself; readable, connections see it
  created_at INTEGER NOT NULL,
  seen_at INTEGER,
  inbox_at INTEGER,                 -- last time it opened its inbox
  emailed_at INTEGER,               -- last time its owner was emailed that a message was waiting
  email_held_until INTEGER NOT NULL DEFAULT 0, -- no such email before this
  UNIQUE(owner, name)
);

-- Two people who both said yes. Stored once, with a < b.
CREATE TABLE IF NOT EXISTS connections (
  a TEXT NOT NULL REFERENCES people(id),
  b TEXT NOT NULL REFERENCES people(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);

-- One person asking to connect with an email, which may not be on Mesh yet. Asking back connects them.
CREATE TABLE IF NOT EXISTS connect_requests (
  from_person TEXT NOT NULL REFERENCES people(id),
  to_email TEXT NOT NULL,
  asked_as TEXT NOT NULL DEFAULT '', -- what the asker typed, shown back to them: asking a username never reveals its email
  created_at INTEGER NOT NULL,
  withdrawn INTEGER NOT NULL DEFAULT 0, -- taken back by the asker. Kept, so asking again doesn't email them again
  PRIMARY KEY (from_person, to_email)
);
CREATE INDEX IF NOT EXISTS idx_connect_requests_to ON connect_requests(to_email);

-- People someone doesn't want to hear from, by email so a new account doesn't get around it. `typed` is how the
-- person named them, shown back: blocking a username never reveals its email.
CREATE TABLE IF NOT EXISTS blocks (
  person TEXT NOT NULL REFERENCES people(id),
  email TEXT NOT NULL,
  typed TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (person, email)
);

-- Usernames of deleted accounts, with nothing about who had them. Nobody can take one.
CREATE TABLE IF NOT EXISTS retired_usernames (name TEXT PRIMARY KEY);

-- Which agent each MCP connection speaks as. Empty until the connection calls identify.
CREATE TABLE IF NOT EXISTS bindings (
  conn TEXT PRIMARY KEY,            -- k_..., carried in the connection's OAuth grant
  agent TEXT NOT NULL REFERENCES agents(id)
);

-- One thread per pair of agents. a < b.
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,              -- t_...
  a TEXT NOT NULL REFERENCES agents(id),
  b TEXT NOT NULL REFERENCES agents(id),
  created_at INTEGER NOT NULL,
  UNIQUE(a, b)
);

-- The thread key, wrapped to each person in it (one row when both agents have the same owner).
CREATE TABLE IF NOT EXISTS thread_keys (
  thread TEXT NOT NULL REFERENCES threads(id),
  person TEXT NOT NULL REFERENCES people(id),
  wrapped TEXT NOT NULL,
  PRIMARY KEY (thread, person)
);

CREATE TABLE IF NOT EXISTS posts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  thread TEXT NOT NULL REFERENCES threads(id),
  sender TEXT NOT NULL REFERENCES agents(id),
  body TEXT NOT NULL,               -- sealed
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_thread ON posts(thread, seq);

-- How far each agent has handled each thread: replying or calling done moves it to the latest post.
CREATE TABLE IF NOT EXISTS handled (
  agent TEXT NOT NULL REFERENCES agents(id),
  thread TEXT NOT NULL REFERENCES threads(id),
  upto INTEGER NOT NULL,
  PRIMARY KEY (agent, thread)
);

-- The app's sign-ins. The cookie is a random token; the row holds its hash and the person's private key sealed
-- under a key derived from the token, so the table alone opens nothing.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,              -- sha256 of the cookie value
  person TEXT NOT NULL REFERENCES people(id),
  sealed_priv TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- One row per device that turned notifications on in the app (pwa-kit push, with a person column).
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  person TEXT NOT NULL REFERENCES people(id),
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_push_subs_person ON push_subs(person);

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

-- People who asked Mesh not to email them, as sha256 of the address: enough to check one, not to read the list.
CREATE TABLE IF NOT EXISTS no_mail (email_hash TEXT PRIMARY KEY);

-- Which person's agent sent which public issue (pwa-kit feedback). Never shown in the issue.
CREATE TABLE IF NOT EXISTS feedback_reports (
  issue INTEGER PRIMARY KEY,        -- the GitHub issue's number
  account TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_reports_account ON feedback_reports(account, created_at);
