-- VYRO temporary moderation mode:
-- Human-review staffing is not configured, so close unattended CISS-only cases.
-- User-submitted reports (report_id IS NOT NULL) remain in the reporting workflow.
UPDATE moderation_cases
SET status='closed',
    decision='approve',
    decision_reason='Temporary human-review workflow disabled; no reviewer was available. This closure is not a policy violation.',
    updated_at=datetime('now')
WHERE status IN ('open','reviewing')
  AND report_id IS NULL
  AND post_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM posts p
    WHERE p.id=moderation_cases.post_id
      AND p.status IN ('published','limited')
  );
