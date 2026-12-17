# VYRO 2.0 — unified upgrade

## Delivery contract

- Work on `upgrade/complete-platform-3-7-2026-12-09` and verify each integrated batch.
- Preserve existing user accounts, posts, media, follows, communities, messages, moderation history and appeals.
- No production deployment or production D1 migration from this work without explicit approval.
- Keep the backup branch unchanged.
- Do not call a feature complete until its UI, API authorization, failure states and tests are verified.

## Web product work

- Establish a shared visual system without replacing existing routes or data contracts.
- Break the large application shell into focused modules after the current UI/API behaviour is covered by regression checks.
- Complete feed pagination with a stable compound cursor, then improve ranking evaluation and creator-diversity constraints.
- Improve Explore, creator profiles, Creator Studio, notifications, messaging and communities as connected flows.
- Complete Shorts playback, engagement, view deduplication, sound persistence and low-bandwidth behaviour.
- Add browser-level mobile journeys and accessibility checks.

## Android work

- Native Kotlin + Jetpack Compose client.
- Shared API contract; no duplicate ranking or moderation logic.
- Persist the HttpOnly session cookie in app-private storage.
- Initial implementation: sign-in, session restoration, For You feed, refresh and sign-out.
- Next: profile, creator discovery, post interactions, media publishing, Shorts, notifications, communities, messages and Creator Studio.
- Keep Android debug builds pointed at staging by default.

## Backend and trust

- Keep D1 as the source of truth and preserve existing IDs/data.
- Evaluate ranking using relevance, satisfaction, diversity, new-creator reach, hide/skip rates and safety error rates.
- Keep CISS policy eligibility separate from ranking; popularity and coordinated reports must not override policy.
- Add end-to-end tests for authorization, blocks, private communities, moderation decisions and appeals.
- Configure reviewer identities and operational alerting before any public launch.

## Release gates

1. Web build and API typecheck/tests pass.
2. Android debug APK builds in CI.
3. Staging Pages and staging Worker deploy successfully.
4. Browser test: login, refresh, second tab, logout sync, feed, interactions, media and mobile navigation.
5. Android test: login, app restart/session restore, feed, logout.
6. D1 migration review and staging integration tests pass.
7. Only then prepare a production change proposal; production deploy remains a separate approval.
