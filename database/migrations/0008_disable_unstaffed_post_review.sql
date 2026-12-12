-- Temporarily disable unattended human review for posts created before this release.
-- User-submitted reports (report_id IS NOT NULL) remain open for future review.
UPDATE posts
SET status = 'published',
    published_at = COALESCE(published_at, created_at),
    updated_at = datetime('now')
WHERE status = 'limited'
  AND EXISTS (
    SELECT 1 FROM moderation_cases c
    WHERE c.post_id = posts.id
      AND c.report_id IS NULL
      AND c.status IN ('open', 'reviewing')
  );

UPDATE moderation_cases
SET status = 'closed',
    decision = 'approve',
    decision_reason = 'Temporary human-review pause: no staffed reviewer is configured; this is not a policy violation.',
    updated_at = datetime('now')
WHERE report_id IS NULL
  AND status IN ('open', 'reviewing')
  AND post_id IN (SELECT id FROM posts WHERE status = 'published');
