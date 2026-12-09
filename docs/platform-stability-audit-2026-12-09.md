# VYRO platform stability audit — 9 December 2026

## Scope and evidence

This audit is based on the current `main` source tree and the changes proposed in this pull request. CI passing means TypeScript/build checks passed; it does not mean production behavior has been verified end-to-end.

## Fixes included in this change set

- Replaced the comments-only modal with a mobile-first conversation sheet.
- Added one-level threaded replies using the existing `comments.parent_id` field.
- Validated reply targets server-side: target must be a visible top-level comment belonging to the same post.
- Fixed profile-avatar propagation in already-rendered feed, own-post, creator-search, and public-profile state after a successful upload. Previously only the profile page was reloaded, leaving other rendered surfaces with stale initials.
- Routed like and bookmark DELETE operations through the shared API request helper. Previously raw `fetch()` calls did not reject on HTTP 4xx/5xx, so the UI could report a successful state change when the server rejected the action.
- Kept like/bookmark counts and state synchronized across feed, own profile posts, and public profile posts.

## Verified by source inspection — outstanding work

### P0 — publishing safety
- `POST /v1/posts` currently inserts posts directly with `status='published'`. It does not require a CISS moderation decision or create a moderation case. This is a release blocker for a public social platform.
- The schema has moderation analysis, reports, cases, actions and appeals tables, but the current user-facing posting path does not connect publishing to that lifecycle.
- Do not solve this with keyword-only filtering. A proper fail-closed workflow needs pending states, reviewer authorization, a review queue, audit history, appeal handling, and safe treatment of contextual news/education/documentary/medical content.

### P1 — product completeness
- Messages is explicitly a placeholder and is not a working messaging system.
- Notifications are fetched on entry and polled every 30 seconds while the Notifications screen is active. There is no persistent unread/read state or push delivery.
- Feed pagination and ranking need D1-backed integration tests, including privacy, block, follow, hidden-post, and cursor cases.
- Media support is currently profile-avatar upload/delivery. General post-media upload, processing, lifecycle, authorization and deletion are not complete.
- Moderation/reporting tables exist, but reviewer tools, role/permission enforcement, operational queue and appeal UI are incomplete.

### P1 — test coverage
- Existing API tests cover basic health, CORS, auth-not-configured and 404 behavior. They do not exercise authenticated social flows against a D1-compatible test database.
- Add integration tests for registration/session expiry, profile/avatar updates, follows, feed visibility, post edit/delete, likes, bookmarks, comments/replies, notifications, analytics and moderation state transitions.
- Add browser-level tests for the key mobile user journeys. A Vite build alone cannot verify click behavior or API contract compatibility.

## Release gate

Do not deploy this upgrade until API and web CI pass, D1 migration checks pass, social-flow integration tests exist, and the CISS publishing bypass has been addressed with an operational review path. Do not run production migrations from feature branches. Keep the backup branch unchanged.
