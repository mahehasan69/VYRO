ALTER TABLE appeals ADD COLUMN ai_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (ai_status IN ('pending','analyzed','needs_review','unavailable','auto_overturned'));
ALTER TABLE appeals ADD COLUMN ai_confidence REAL
  CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1));
ALTER TABLE appeals ADD COLUMN ai_recommendation TEXT
  CHECK (ai_recommendation IS NULL OR ai_recommendation IN ('overturn','uphold','manual_review'));
ALTER TABLE appeals ADD COLUMN ai_summary TEXT;

CREATE TABLE moderation_appeal_queue (
  id TEXT PRIMARY KEY,
  appeal_id TEXT NOT NULL UNIQUE REFERENCES appeals(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','retry')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_moderation_appeal_queue_due ON moderation_appeal_queue(status,next_attempt_at);

INSERT OR IGNORE INTO moderation_appeal_queue(id,appeal_id)
SELECT lower(hex(randomblob(16))),id FROM appeals WHERE status='pending';
