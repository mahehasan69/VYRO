# TiazenTalk

TiazenTalk is a creator-first social platform focused on organic discovery, meaningful conversations, user control and contextual content safety.

## Product principles

- Organic reach: no paid visibility, purchased engagement or pay-to-rank.
- User-controlled discovery through interests, follows and feedback.
- Fair exploration that gives emerging creators opportunities to be discovered.
- Safety eligibility is independent of popularity or engagement.
- Context-aware moderation with human review, explanations and appeals for consequential decisions.
- Privacy by design: minimize collected data and protect private media and conversations.

## Current platform capabilities

The integrated web application includes:

- Email registration, verification, sign-in, password reset and session restoration.
- Home feed, post publishing, media attachments, bookmarks and creator profiles.
- Creator discovery, interest controls and personalized feed surfaces.
- Short-video browsing and protected media streaming.
- Communities, notifications and direct messaging.
- Calling interface and calling Worker integration.
- Creator Studio analytics and CSV export.
- Reporting, moderation review, account blocks and appeals.
- Private administrator storage management.

Implementation status is not the same as production readiness. Browser journeys, two-account interaction tests, real-device checks, live storage verification and production release gates must pass before features are described as production-verified.

## Architecture

- **Web:** React, TypeScript and Vite.
- **Android:** Kotlin application shell.
- **API:** Cloudflare Workers (TypeScript).
- **Relational data:** Cloudflare D1.
- **Media:** private Hugging Face Storage Buckets for configured new uploads, with Cloudflare R2 retained for legacy objects and fallback.
- **Calling:** separate Cloudflare Worker.
- **CI:** GitHub Actions for web builds, API tests, D1 migration validation, calling checks and Android checks.

See [docs/architecture.md](docs/architecture.md), [docs/security.md](docs/security.md), [docs/moderation-policy.md](docs/moderation-policy.md), and [docs/tiazentalk-2.0-release-checklist.md](docs/tiazentalk-2.0-release-checklist.md).

## Repository layout

```
apps/web/                 Responsive React + TypeScript client
apps/android/             Native Android client
apps/calls/               Calling Worker
services/api/             Cloudflare Worker API
packages/contracts/       Shared API contracts
packages/ranking/         Ranking and distribution logic
packages/safety/          CISS policy types and logic
database/migrations/      D1 schema migrations
docs/                     Architecture, policy and release documentation
.github/workflows/        Continuous integration and staging deployment
```

## Local development

Web client:

```sh
cd apps/web
npm install
npm run dev
npm run build
```

API:

```sh
cd services/api
npm install
npm run dev
npm run typecheck
npm test
```

Never commit credentials, private keys, API tokens, production data or user session material.

## Release safety

- The integrated upgrade is developed on a dedicated branch.
- Existing account IDs, D1 data, posts, messages, communities and media must be preserved.
- Staging and production deployments are separate operations.
- Production migrations and deployments require an explicit release decision.
- A feature is complete only after its UI, API authorization, error states and tests are verified.
