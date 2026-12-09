# VYRO completion work — 9 December 2026

## Implemented in this upgrade branch

- Profile-avatar changes propagate across rendered feed, own posts, creator search and public profile views.
- Like/bookmark DELETE actions use the shared request helper; failed HTTP responses are surfaced instead of being treated as successful UI changes.
- Single-post lookup includes the creator avatar.
- Notifications are durable D1 records for new follows, likes, comments, replies, direct messages and moderation decisions. Inbox supports unread state, mark-one-read, mark-all-read and navigation to the correct destination.
- Messages is no longer a placeholder: one-to-one inbox, conversation creation, history, send, read state and polling are implemented. API checks enforce participant membership and block relationships.
- Creator Studio now includes seven-day daily impressions/views and likes/comments breakdown alongside summary KPIs and post-by-post performance.
- New posts are held as `limited` with a moderation case. Editing a published post also returns it to review, preventing edited text from bypassing moderation. Authors can see and edit/withdraw pending posts.
- Reviewer allowlist (`CISS_REVIEWER_EMAILS`), review queue, approve/remove decisions and moderation action audit are implemented.
- Authors can appeal a removal. Appeals go to a separate reviewer queue and can be upheld or overturned, with the result recorded and the author notified.
- Added D1 migrations `0004_notifications.sql`, `0005_direct_messaging.sql` and `0006_social_rate_limits.sql`.
- User reports now create moderation cases; reviewer queue shows report category/details and counts. A moderation decision closes duplicate open cases and resolves/dismisses related reports.
- Authenticated write actions have atomic per-user rate limits for avatar uploads, posts, comments, follows, conversation creation, messages and reports.
- CI applies every D1 migration to a clean SQLite database, runs integrity/foreign-key checks, verifies required tables, and exercises rate-counter increment/reset behavior.
- Added API authentication coverage for private notification, messaging and moderation routes.

## Verification

- Latest web build: passed.
- Latest API TypeScript checks and tests: passed.
- These checks do not replace D1-backed end-to-end tests or a production smoke test.

## Required before production release

- Configure the Worker variable `CISS_REVIEWER_EMAILS` with verified reviewer email(s). Publishing deliberately fails closed until this is configured.
- Apply migrations 0004 and 0005 through a controlled D1 deployment and verify the migration state.
- The moderation system currently uses a human-review gate. Automated multimodal CISS analysis is not complete and no AI model is allowed to auto-publish or auto-remove content.
- General post-media upload/processing/delivery/deletion remains incomplete.
- Add D1-backed integration tests for authenticated social, messaging, reporting and moderation flows, plus browser tests for mobile journeys.
- Add production rate limits/abuse controls and review dependency audit findings.
- Verify notifications and messaging against two real test accounts after deployment.

## Deployment policy

No production deployment or production migration is included in this branch. Merge and deploy only after the reviewer allowlist is configured and the remaining release gates are addressed. Keep the backup branch unchanged.
