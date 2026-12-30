# VYRO architecture

## Product architecture

VYRO serves a shared versioned API to a React/TypeScript web client and a native Kotlin/Jetpack Compose Android client. Clients must not independently implement ranking or moderation policy.

## Cloudflare services

- Workers: API, authentication boundary, authorization, validation, feed orchestration.
- D1: users, profiles, posts, social graph, preferences, ranking events, moderation and appeals.
- Hugging Face Storage Buckets: new media uploads through the private S3-compatible gateway. R2 remains the legacy media store during migration. Objects are private by default; delivery uses authorization-aware API routes.
- Queues: asynchronous media inspection, thumbnail/transcode jobs, classification and event aggregation.
- Durable Objects: only for features requiring ordered realtime coordination (for example live presence or chat); do not introduce them for ordinary CRUD.

## Core systems

1. Discovery Engine: combines explicit interests, follows, content relevance and user feedback.
2. Organic Reach Engine: provides controlled exploration to eligible posts, including posts from creators with small audiences.
3. CISS: evaluates policy eligibility independently of popularity and ranking.
4. Trust & Reporting: handles reports, review queues, reasoned decisions and appeals.

## Ranking contract

The initial experimental score can combine normalized relevance (30%), meaningful engagement (20%), quality signals (15%), creator-audience match (15%), freshness (10%) and user feedback (10%). These are hypotheses, not validated constants. Safety eligibility is a separate gate and never a score bonus. Follower count must not dominate. Likes alone are not a quality metric.

Use deterministic ranking first. Evaluate controlled experiments using user satisfaction, relevance, diversity, creator reach distribution, hide/skip rate, and safety error rates before tuning weights or training a learned-to-rank model.

## Distribution lifecycle

1. Validate creator ownership, media format, spam limits and post metadata.
2. Run asynchronous text/image/video-context analysis.
3. Apply CISS eligibility and any review hold.
4. Match eligible content to a small, relevant audience.
5. Allocate bounded exploration impressions to new and underexposed creators.
6. Evaluate meaningful audience response and negative feedback.
7. Expand or reduce distribution within policy and frequency constraints.

Popularity never overrides a CISS restriction. Coordinated reports do not automatically establish a violation.

## API conventions

- Prefix all public endpoints with `/v1`.
- Use opaque IDs, bounded pagination, explicit validation and stable error envelopes.
- Authenticate every private operation; authorize object ownership on every read/write.
- Keep moderation administration in a separately authorized namespace.
- Record recommendation impressions separately from engagement events.
- Never expose internal reviewer notes, private evidence or model prompts to ordinary users.

## Data lifecycle

Use explicit retention periods for sessions, raw media, evidence and analytics. Store only data required for product functionality, security and legally required processes. Build deletion/export workflows before public launch.
