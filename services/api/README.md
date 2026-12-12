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

## Authentication

- `POST /v1/auth/register` — email, password, username and displayName.
- `POST /v1/auth/verify-email` — email and 6-digit verification code.
- `POST /v1/auth/resend-verification` — request a fresh verification code (60-second cooldown).
- `POST /v1/auth/login` — verified email and password.
- `POST /v1/auth/forgot-password` — request a 6-digit password-reset code.
- `POST /v1/auth/reset-password` — email, 6-digit code and new password.
- `POST /v1/auth/google` — verifies a Google ID token server-side.
- `GET /v1/auth/me` and `POST /v1/auth/logout` — bearer session profile and revocation.

Passwords use PBKDF2-HMAC-SHA-256 (100,000 iterations (the Workers Web Crypto per-operation limit)), a random salt and server-only pepper. Sessions and one-time tokens are stored only as SHA-256 hashes. Password reset revokes existing sessions.

### Required auth configuration

Set `AUTH_PEPPER` and `RESEND_API_KEY` as Cloudflare secrets. Set `GOOGLE_CLIENT_ID` to the Google OAuth Web client ID. Set `RESEND_FROM` as a Worker variable if you want to override the default sender (`VYRO <no-reply@mail.wonderlin.online>`).

The current mail adapter sends directly to Resend's HTTPS email API using `RESEND_API_KEY` and the `from`, `to`, `subject`, `text`, and `html` fields. It does not call a custom `MAIL_API_URL` endpoint. Registration fails closed until Resend delivery is configured and verified.

OTP codes are six digits, expire after five minutes, allow at most five guesses, are stored as peppered HMAC hashes, and are purpose-separated. Resend requests have a 60-second cooldown. The previous active code is invalidated when a new one is issued.

Apply migrations `0002_auth_security.sql` and `0003_auth_otp.sql` before deploying the updated API.

## Initial endpoints

- `GET /v1/health`: process health.
- `GET /v1/ready`: D1 connectivity check.

