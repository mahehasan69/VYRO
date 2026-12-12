-- TiazenTalk voice/video calling metadata and single-use signaling tickets.
-- Additive staging/production schema; audio and video are never stored in D1.

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  initiator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('voice', 'video')),
  status TEXT NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'active', 'declined', 'ended', 'missed', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS call_participants (
  call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited', 'ringing', 'accepted', 'declined', 'left', 'missed')),
  joined_at TEXT,
  left_at TEXT,
  PRIMARY KEY (call_id, user_id)
);

CREATE TABLE IF NOT EXISTS call_tickets (
  token_hash TEXT PRIMARY KEY,
  call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_calls_created ON calls(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_call_participants_user ON call_participants(user_id, call_id);
CREATE INDEX IF NOT EXISTS idx_call_tickets_expiry ON call_tickets(expires_at);
