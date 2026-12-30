-- TiazenTalk Trust & Safety workflow foundation.
-- Reports are evidence signals, not proof. AI triage never directly terminates an account.

ALTER TABLE moderation_cases ADD COLUMN reported_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE moderation_cases ADD COLUMN ai_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (ai_status IN ('pending','analyzed','unavailable','needs_review'));
ALTER TABLE moderation_cases ADD COLUMN ai_category TEXT;
ALTER TABLE moderation_cases ADD COLUMN ai_severity TEXT
  CHECK (ai_severity IS NULL OR ai_severity IN ('low','medium','high','critical'));
ALTER TABLE moderation_cases ADD COLUMN ai_confidence REAL
  CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1));
ALTER TABLE moderation_cases ADD COLUMN ai_summary TEXT;
ALTER TABLE moderation_cases ADD COLUMN ai_recommendation TEXT
  CHECK (ai_recommendation IS NULL OR ai_recommendation IN ('no_action','warning','remove_content','temporary_restriction','urgent_human_review'));
ALTER TABLE moderation_cases ADD COLUMN reviewed_at TEXT;

UPDATE moderation_cases
SET reported_user_id = (
  SELECT COALESCE(p.author_id, r.reported_user_id)
  FROM reports r
  LEFT JOIN posts p ON p.id = r.post_id
  WHERE r.id = moderation_cases.report_id
)
WHERE report_id IS NOT NULL;

CREATE INDEX idx_moderation_cases_reported_user
  ON moderation_cases(reported_user_id, status, created_at DESC);

CREATE TABLE moderation_case_events (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES moderation_cases(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_moderation_case_events_case
  ON moderation_case_events(case_id, created_at DESC);

CREATE TABLE moderation_user_warnings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL UNIQUE REFERENCES moderation_cases(id) ON DELETE CASCADE,
  policy_category TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  issued_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT
);
CREATE INDEX idx_moderation_user_warnings
  ON moderation_user_warnings(user_id, status, issued_at DESC);

CREATE TABLE account_enforcements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  case_id TEXT REFERENCES moderation_cases(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('temporary_suspension','permanent_suspension','termination')),
  reason TEXT NOT NULL,
  starts_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT,
  reversed_at TEXT,
  reversed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (action != 'temporary_suspension' OR expires_at IS NOT NULL)
);
CREATE INDEX idx_account_enforcements_user
  ON account_enforcements(user_id, starts_at DESC, expires_at);

-- Backfill reported account IDs for existing report-backed cases.
UPDATE moderation_cases
SET reported_user_id = (
  SELECT r.reported_user_id FROM reports r WHERE r.id = moderation_cases.report_id
)
WHERE reported_user_id IS NULL AND report_id IS NOT NULL;
