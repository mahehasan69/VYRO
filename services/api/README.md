# VYRO API

Cloudflare Worker API foundation.

## Local setup

Requires Node.js 20+.

```sh
npm install
npm run dev
npm run typecheck
npm test
```

## Bindings

The Worker expects a D1 binding named `DB`. The committed Wrangler file contains a placeholder database ID; create a D1 database and replace it in your local or deployment configuration. Do not commit credentials.

Set `ALLOWED_ORIGINS` to a comma-separated list of exact trusted origins. Production must not include localhost origins.

## Initial endpoints

- `GET /v1/health`: process health.
- `GET /v1/ready`: D1 connectivity check.

Authentication endpoints are intentionally not exposed until email verification, password reset, session lifecycle and abuse controls can be implemented and tested together. The schema reserves password and session fields; no unsafe placeholder login is shipped.
