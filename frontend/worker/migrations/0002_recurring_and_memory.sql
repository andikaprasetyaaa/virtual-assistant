-- Recurring reminders & persistent long-term memory enhancements (Cloudflare D1)
ALTER TABLE reminders ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'once';
ALTER TABLE reminders ADD COLUMN recurrence_time TEXT;
ALTER TABLE reminders ADD COLUMN recurrence_days TEXT NOT NULL DEFAULT '[]';
ALTER TABLE reminders ADD COLUMN interval_minutes INTEGER;
ALTER TABLE reminders ADD COLUMN memory_id TEXT;
ALTER TABLE reminders ADD COLUMN active INTEGER NOT NULL DEFAULT 1;

ALTER TABLE memories ADD COLUMN updated_at TEXT;
ALTER TABLE memories ADD COLUMN last_used_at TEXT;

CREATE INDEX IF NOT EXISTS idx_reminders_recurring
  ON reminders(recurrence, active, status, remind_at);
