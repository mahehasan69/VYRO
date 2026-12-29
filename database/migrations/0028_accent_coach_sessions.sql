CREATE TABLE IF NOT EXISTS accent_coach_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scenario TEXT NOT NULL CHECK (scenario IN ('everyday','interview','story','interests','pronunciation')),
  target_variety TEXT NOT NULL DEFAULT 'general_american',
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','active','completed','failed','cancelled')),
  consent_at TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_accent_sessions_user_created
  ON accent_coach_sessions(user_id, created_at DESC);
