# VYRO delivery roadmap

## Milestone 1 — Foundation
- [x] Repository and architecture baseline
- [x] Initial D1 schema for identity, profiles, media, social graph, preferences, feed events, CISS, reports, moderation and appeals
- [x] Worker health/readiness endpoints and baseline security headers
- [x] API smoke tests and GitHub Actions workflow definition
- [ ] Apply and verify D1 migrations in a real development database
- [ ] Complete email verification, password reset, Google OAuth and session lifecycle
- [ ] Verify CI green and resolve any dependency/type errors

## Milestone 2 — Media publishing
- Upload authorization, private R2 objects, media validation and processing queue
- Profiles, posts, image/video publishing and secure delivery

## Milestone 3 — Organic discovery
- Explicit interest and follow graph
- Deterministic relevance ranking
- Controlled exploration for underexposed creators
- Feedback, diversity and frequency controls
- Cohort-level reach and satisfaction measurements

## Milestone 4 — CISS
- Text and media analysis pipeline with model/provider abstraction
- Context-aware policy outcomes
- Review holds for uncertain/high-impact cases
- Warnings and user controls for permitted sensitive content

## Milestone 5 — Trust and reporting
- User reporting and evidence handling
- Moderator queue, reasoned actions and audit history
- Appeals and overturned-decision monitoring

## Milestone 6 — Clients and launch readiness
- Web and Android integration
- Accessibility, performance, privacy and abuse testing
- Staged rollout with monitoring and incident response

A checkbox is complete only when implementation and verification are recorded. A documented design is not a shipped feature.
