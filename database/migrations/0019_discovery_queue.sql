CREATE TABLE IF NOT EXISTS discovery_items (
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT 'unknown',
  content_text TEXT NOT NULL DEFAULT '',
  media_type TEXT NOT NULL DEFAULT 'text',
  category TEXT,
  ai_summary TEXT,
  ai_confidence REAL,
  ai_safety TEXT NOT NULL DEFAULT 'unknown',
  ai_status TEXT NOT NULL DEFAULT 'pending',
  rights_basis TEXT NOT NULL DEFAULT 'unknown',
  rights_evidence_url TEXT,
  status TEXT NOT NULL DEFAULT 'manual_review',
  review_reason TEXT,
  published_post_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_discovery_items_status_created
  ON discovery_items(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_discovery_items_platform_created
  ON discovery_items(platform, created_at DESC);
