# VYRO full-platform upgrade audit

Date: 2026-12-08
Audited baseline: `main` at `679856e234dacae5ba057cf22509f7ae29782ac3`
Working branch: `upgrade/full-platform-2026-12-08`

## Safety and repository state

- The repository is private and the connected GitHub identity has push/admin permission.
- The pre-change branch `backup/pre-change-2026-12-08` exists and is intentionally untouched.
- All upgrade work is isolated on this branch. Production deployment and merging to `main` are not part of this change.
- No production database migration or live data mutation was performed during this audit.

## Current implementation snapshot

| Area | Existing state | Audit assessment |
|---|---|---|
| Web client | React 19 + TypeScript + Vite; single large `App.tsx`; dark auth and social shell | Functional foundation, but tightly coupled UI and networking make future work risky |
| API | Cloudflare Worker with auth and social route modules | Good separation at route level; needs route-level test coverage |
| Database | D1 schema for users, profiles, posts, media, follows, comments, bookmarks, blocks, ranking, reports and moderation records | Broad schema foundation; verify every route and migration against live schema before extending |
| Media | R2 binding and media tables exist | Upload, validation, processing, delivery and deletion lifecycle are not implemented end-to-end |
| Discovery | Feed query uses following preference, recent impression penalty and recency | Prototype ranking only; no measured fairness or recommendation evaluation yet |
| Safety | Report endpoints/tables and moderation design exist | CISS is not an active publishing gate; current text post route publishes directly |
| Comments | API route exists | Web UI is still a placeholder |
| Messaging | Navigation placeholder only | Not implemented |
| Profiles | Profile read/update API exists | Frontend profile management is not implemented |
| Automated checks | API typecheck/test workflow and web build workflow exist | Verify checks on every feature branch; current tests are not sufficient proof of product correctness |

## Findings to address (priority order)

### P0 — Safety and release integrity
1. **Publishing bypasses CISS.** `POST /v1/posts` inserts a post directly with `status='published'`. The moderation tables are not a moderation pipeline. Public launch must remain blocked until a real CISS gate, review states, and safe failure behavior are implemented and tested.
2. **Production safety controls are incomplete.** Reporting exists, but moderation operations, reviewer permissions, case handling, appeal workflow, audit events and abuse-rate controls need end-to-end verification.
3. **Media is not production-ready.** R2 binding and schema alone do not provide safe upload validation, private object access, malware/content scanning, processing, deletion or signed delivery.

### P1 — Core social experience
4. Comments have an API but no usable thread/reply UI.
5. Profile editing, creator profile pages, follow state management, and user privacy controls are incomplete in the web client.
6. Messages are explicitly a placeholder and must not be represented as working.
7. Feed pagination and ranking need correctness, performance, deduplication, and fairness tests before scaling.

### P1 — Frontend engineering
8. `App.tsx` owns authentication, API calls, navigation, feed, discovery, and data views in one large component file. Split by feature only with regression coverage.
9. Network request logic inferred GET vs POST from body presence. Two DELETE actions bypassed the shared request helper, so errors and diagnostics were inconsistent. The first upgrade patch centralizes those DELETE calls and makes HTTP method selection explicit.
10. Auth/session state is stored in sessionStorage; review expiry, cross-tab behavior, CSRF assumptions, and session invalidation as part of security hardening.

### P2 — Quality and operations
11. Existing CI runs API typecheck/tests and web build, but integration coverage is sparse. Add D1-backed route tests, migration checks, and accessibility/build smoke tests.
12. Add structured, privacy-safe observability and operational runbooks. Never log passwords, OTPs, raw session tokens, private messages, or sensitive report evidence.

## Upgrade execution plan

1. Stabilize contracts, API client, error handling, and baseline regression tests.
2. Deliver core profiles, comments/replies, follow/block/privacy controls, and reliable feed pagination.
3. Build the custom VYRO web experience as feature modules with responsive layouts and accessible interaction states.
4. Implement media lifecycle (upload authorization, validation, private R2 storage, processing, delivery, deletion).
5. Implement CISS as a mandatory content state machine before any content becomes publicly visible; include context-aware analysis, human review, reporting, appeals, and audit.
6. Add creator discovery/ranking measurement, anti-manipulation controls, and user feedback.
7. Add messaging only after abuse controls, privacy boundaries, and operational requirements are ready.
8. Run CI, D1 migration validation, API integration tests, and staging smoke tests. Merge only after review; deploy only after explicit release approval.

## Release guardrails

- Keep `main` and `backup/pre-change-2026-12-08` unchanged during implementation.
- Do not apply migrations to production from feature-branch CI.
- Do not expose new routes or media publicly until authorization and CISS requirements are verified.
- Do not claim features are live merely because their schema or placeholder UI exists.
- Every milestone must include tests and a concise change report.
