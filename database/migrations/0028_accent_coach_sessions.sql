CREATE TABLE IF NOT EXISTS accent_coach_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_name TEXT NOT NULL UNIQUE,
  scenario TEXT NOT NULL,
  duration_limit_seconds INTEGER NOT NULL CHECK (duration_limit_seconds IN (300, 600, 900)),
  consent_version TEXT NOT NULL,
  consented_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'expired')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_accent_coach_user_active
  ON accent_coach_sessions(user_id, status, expires_at);

CREATE INDEX IF NOT EXISTS idx_accent_coach_expiry
  ON accent_coach_sessions(status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_accent_coach_one_active_per_user
  ON accent_coach_sessions(user_id) WHERE status = 'active';
