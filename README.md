# VYRO

An original, media-first social platform built around organic discovery, fair creator distribution, contextual content safety, and transparent reporting.

## Project status

**Milestone 1 — Foundation (in progress).** This repository currently establishes the platform architecture and backend foundation. It is not yet a production social network.

## Product principles

- Organic reach only: no paid visibility, purchased engagement, or pay-to-rank.
- Discovery is personalized using user-controlled interests and feedback.
- Creator distribution includes controlled exploration so new and small creators can be discovered.
- Popularity is not a safety signal. Content eligibility is determined independently by the Content Intelligence & Safety System (CISS).
- Context matters: journalism, education, documentary, medical, and public-interest material must not be treated as harmful solely because it depicts sensitive events.
- High-impact or ambiguous moderation decisions require human review, explanations, and an appeal path.
- Protect privacy, minimize data collection, and make user controls understandable.

## Architecture

- **Web:** React + TypeScript.
- **Android:** Kotlin + Jetpack Compose.
- **API:** Cloudflare Workers (TypeScript).
- **Relational data:** Cloudflare D1.
- **Media:** Hugging Face Storage Buckets for new uploads (private S3-compatible API); Cloudflare R2 remains the legacy media store during migration.
- **Async processing:** Cloudflare Queues.
- **Realtime coordination:** Durable Objects when required.
- **Contracts:** shared versioned HTTP API.

See [docs/architecture.md](docs/architecture.md), [docs/security.md](docs/security.md), and [docs/moderation-policy.md](docs/moderation-policy.md).

## Repository layout

```
apps/web/                 Web client (planned)
apps/android/             Native Android client (planned)
services/api/             Cloudflare Worker API
packages/contracts/       Shared API contracts
packages/ranking/         Ranking and distribution design
packages/safety/          CISS policy types and design
database/migrations/      D1 schema migrations
docs/                     Architecture and policy documentation
.github/workflows/        Continuous integration
```

## Local API development

The API uses the Cloudflare Workers runtime and native Web APIs. Install dependencies and run the Worker from `services/api`:

```sh
npm install
npm run dev
npm test
npm run typecheck
```

Configure D1 bindings and secrets using the environment-specific Cloudflare setup documented in `services/api/README.md`. Never commit credentials, private keys, production tokens, or real user data.

## Current limitations

Authentication foundations, schema, and policy contracts are being established. Email delivery, Google OAuth, production media processing, automated multimodal analysis, human moderation tooling, and recommendation serving are not yet complete. Do not treat the initial ranking weights as validated; they are experimental starting assumptions and must be measured before launch.
