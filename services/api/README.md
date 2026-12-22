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



## Hugging Face Storage Buckets

The API supports Hugging Face Storage Buckets through the documented S3-compatible gateway. Create a **private** Storage Bucket first, then generate S3 credentials from a fine-grained Hugging Face access token scoped to that bucket/namespace.

Required Worker variables:
- `HF_NAMESPACE`: Hugging Face username or organization that owns the bucket.
- `HF_BUCKET`: existing Storage Bucket name.

Required Cloudflare Worker secrets:
- `HF_ACCESS_KEY_ID`: generated S3 access key (starts with `HFAK`).
- `HF_SECRET_ACCESS_KEY`: generated S3 secret key (shown only once).

Set them without committing credentials:

```sh
npx wrangler secret put HF_ACCESS_KEY_ID
npx wrangler secret put HF_SECRET_ACCESS_KEY
```

Set `HF_NAMESPACE` and `HF_BUCKET` as Worker variables in the Cloudflare dashboard or environment configuration. The S3 gateway endpoint is `https://<namespace>.s3.hf.co`, region `us-east-1`, using path-style bucket addressing.

When all four Hugging Face settings are present, **new uploads** (post images, MP4 videos, video thumbnails and profile avatars) are stored in Hugging Face. Existing R2 objects continue to be read and deleted from R2 because their database object keys have no `hf:` provider prefix. New Hugging Face object keys are tagged internally with `hf:` in D1; this prefix is never exposed as a public URL.

R2 remains configured as a fallback while Hugging Face credentials are absent and as the legacy store for existing uploads. Do not remove the R2 binding or bucket until a separate verified migration has copied every existing object and validated its checksum and access behavior.

All media reads continue through authenticated API routes. The Hugging Face bucket must remain private; do not make it public or expose S3 credentials in the web client. The adapter supports PUT, GET (including byte ranges), HEAD and DELETE. Multipart uploads are not currently implemented; the current application upload limits (10 MB images / 25 MB MP4 videos) use single-object PUT requests.

Before enabling this in production, run the adapter tests and verify one image upload, one video upload/seek, private-access denial, thumbnail delivery and deletion against the actual bucket.


## Multi-account storage manager

The storage manager is available only from the private administrator page at `/admin/storage`. The profile no longer exposes storage credential entry. Account labels, namespace and bucket metadata are returned to the signed-in owner; S3 secrets are never returned.

Before enabling the API, configure the platform-only encryption secret:

```sh
openssl rand -base64 32
npx wrangler secret put STORAGE_CREDENTIALS_KEY
```

The value must decode to exactly 32 random bytes. It is used with AES-256-GCM to encrypt each account's S3 access key and secret before storing them in D1. Do not reuse a Hugging Face token as this encryption key. Apply migration `0016_storage_accounts.sql` before deploying. Newly added credentials are marked as saved but unverified until a real S3 connection test succeeds. Only connect accounts with the owner's explicit permission; never request or store account passwords.


## Private administrator page

The `/admin/storage` page is protected by a server-side identity check. Configure the single authorized administrator email as a Cloudflare Worker secret; do not put it in frontend variables or commit it:

```sh
npx wrangler secret put ADMIN_EMAIL
```

Enter the exact email address on the administrator's TiazenTalk account. The API compares it against the authenticated, active session's database email on every access check. A hidden URL or client-side flag does not grant access; non-admin users receive HTTP 403. If the secret is absent, access fails closed with HTTP 503. The page manages only the signed-in administrator's own storage connections; it does not expose other users' credentials or account records.

For staging, run the command with the staging Wrangler configuration:

```sh
npx wrangler secret put ADMIN_EMAIL --config wrangler.staging.toml
```

Never share the email secret, S3 keys, or encryption key in chat or source control.
