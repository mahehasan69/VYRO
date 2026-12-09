# VYRO platform completion work — 9 December 2026

This document tracks implemented changes and release gates. CI passing verifies build/typecheck and the tests that exist; it does not prove production end-to-end behavior.

## Implemented in this branch

- Avatar uploads now synchronize references across the already-rendered feed, own posts, creator results and public profiles.
- Like and bookmark DELETE operations use the shared request helper, so non-2xx responses cannot silently appear successful.
- The single-post API response includes the author's avatar.
- Notification events are now stored durably for new follows, likes, comments, replies and moderation decisions. The inbox returns read state and unread count; read-one/read-all endpoints are available.
- Notification clicks mark the event read and open the related post; comment/reply notifications open the conversation sheet.
- Added mobile-first one-to-one conversations, inbox list, message history, send, read receipts and polling. Access checks require conversation membership and hide conversations when either participant blocks the other.
- New posts are held as `limited` with a moderation case rather than published directly. A reviewer allowlist (`CISS_REVIEWER_EMAILS`) gates the queue and approve/remove decisions. Review actions are audited. Pending posts are visible to their author and can be edited or withdrawn.
- Added D1 migrations `0004_notifications.sql` and `0005_direct_messaging.sql`.

## Still required before production release

- Configure the verified reviewer email allowlist in the Worker. Until it is configured, the publishing route deliberately fails closed.
- Apply and verify the new D1 migrations in a controlled deployment; do not run them from feature-branch CI.
- Add reviewer appeals and a fuller CISS analysis pipeline. The current gate is human review, not an automated multimodal classifier; it must not be described as complete AI moderation.
- Implement general post-media upload, validation, processing, delivery and deletion. Current media support remains limited.
- Add D1-backed integration tests for authenticated social, messaging and moderation flows, plus browser tests for mobile user journeys.
- Add production monitoring, rate limits and abuse controls for messaging and publishing.
- Review dependency audit findings before release.

## Deployment policy
No production deployment or production migration is included in this branch. Merge and deploy only after the reviewer allowlist is configured, migrations are tested, and the remaining release gates are addressed. Keep the backup branch unchanged.
