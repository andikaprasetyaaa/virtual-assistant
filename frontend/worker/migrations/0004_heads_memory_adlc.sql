-- Rin's heads (asisten, developer, adlc), memory of long conversations, and ADLC runs.
-- Only new tables: without them chat still answers, these features just stay off.

-- Per session: which head answers, and which project and ADLC run the talk is about.
CREATE TABLE IF NOT EXISTS session_state (
  session_id TEXT PRIMARY KEY,
  head_mode TEXT NOT NULL DEFAULT 'auto',
  last_head TEXT,
  last_head_at TEXT,
  project TEXT,
  project_at TEXT,
  adlc_run TEXT,
  -- The gate Rin's last message here asked him about ("run id:G1:document version"); a plain "oke"
  -- only answers that one. Written by the server alone.
  asked_gate TEXT,
  updated_at TEXT NOT NULL
);

-- Older messages of a session, summarised once in consecutive stretches. The newest until_at is
-- where the next stretch starts, so every message is either in a stretch or sent word for word.
CREATE TABLE IF NOT EXISTS session_segments (
  session_id TEXT NOT NULL,
  until_at TEXT NOT NULL,
  from_at TEXT NOT NULL,
  message_count INTEGER NOT NULL,
  summary TEXT NOT NULL,
  engine TEXT,
  -- 1: the archive (AuraDB) has a copy, so this stretch can be found by meaning.
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, until_at)
);
CREATE INDEX IF NOT EXISTS idx_segments_archived ON session_segments(archived, until_at);

-- One row per piece of work that goes through the ADLC phases.
CREATE TABLE IF NOT EXISTS adlc_runs (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  project TEXT,
  track TEXT NOT NULL DEFAULT 'full',
  phase TEXT NOT NULL DEFAULT 'brief',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_adlc_runs_status ON adlc_runs(status, updated_at);

-- Every version of every document; the highest version per phase is the current one.
CREATE TABLE IF NOT EXISTS adlc_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  open_issues INTEGER NOT NULL DEFAULT 0,
  -- What a second reading found missing (JSON list); NULL when nobody read it again.
  review TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, phase, version)
);

-- Andika's gate decisions, with his own words as the evidence.
CREATE TABLE IF NOT EXISTS adlc_gates (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  gate TEXT NOT NULL,
  decision TEXT NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  session_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_adlc_gates_run ON adlc_gates(run_id, created_at);

-- The morning brief on Telegram: one row while it is on. `at` is a local time (HH:MM), `last_day` the
-- local date it last went out.
CREATE TABLE IF NOT EXISTS daily_brief (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  at TEXT NOT NULL,
  last_day TEXT
);
