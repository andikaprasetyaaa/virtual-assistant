-- Nightly reflection: Rin learns from her own conversations with Andika.

-- Sessions the owner has used (owner key, X-Rin-Key, or an allow-listed Telegram chat). Reflection
-- only reads these, and only messages from first_seen on, so guests' talk is never learned from.
CREATE TABLE IF NOT EXISTS owner_sessions (
  session_id TEXT PRIMARY KEY,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL
);

-- Per session: messages up to reflected_until have been learned from.
CREATE TABLE IF NOT EXISTS reflections (
  session_id TEXT PRIMARY KEY,
  reflected_until TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One row per reflection run, for Cockpit and debugging.
CREATE TABLE IF NOT EXISTS reflection_runs (
  id TEXT PRIMARY KEY,
  ran_at TEXT NOT NULL,
  trigger TEXT NOT NULL,
  sessions INTEGER NOT NULL DEFAULT 0,
  messages INTEGER NOT NULL DEFAULT 0,
  facts INTEGER NOT NULL DEFAULT 0,
  lessons INTEGER NOT NULL DEFAULT 0,
  knowledge INTEGER NOT NULL DEFAULT 0,
  journals INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  archive_alive INTEGER NOT NULL DEFAULT 0,
  engine TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_reflection_runs_ran_at ON reflection_runs(ran_at);
