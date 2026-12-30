PRAGMA foreign_keys = ON;

-- Store only finalized text segments. Raw microphone audio is never written here.
CREATE TABLE IF NOT EXISTS accent_coach_transcripts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES accent_coach_sessions(id) ON DELETE CASCADE,
  speaker TEXT NOT NULL CHECK (speaker IN ('user', 'agent')),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_accent_coach_transcripts_session_time
  ON accent_coach_transcripts(session_id, created_at);

CREATE INDEX IF NOT EXISTS idx_accent_coach_transcripts_session_speaker
  ON accent_coach_transcripts(session_id, speaker, created_at);
