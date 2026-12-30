# Security baseline

## Required controls

- HTTPS only in production; strict origin allowlist; no wildcard credentialed CORS.
- Hash passwords with PBKDF2-HMAC-SHA-256 (100,000 iterations (the Cloudflare Workers Web Crypto per-operation limit)), random salts and a server-only pepper; never store plaintext passwords.
- Store only hashes of opaque session and one-time email tokens; revoke sessions after password reset.
- Verify Google ID token signatures, issuer, audience, expiry and verified email before creating/linking accounts.
- Rate-limit authentication attempts by action, IP and identity.
- Store only hashes of opaque session tokens; expire and revoke sessions.
- Rate-limit authentication, uploads, reports and high-cost operations.
- Validate request size, MIME type and actual media signature; never trust filename extensions.
- Keep Hugging Face Storage Buckets private by default; keep the legacy R2 bucket private during migration. Serve media only through authorization-aware API routes.
- Generate fine-grained Hugging Face S3 credentials scoped to the required namespace/bucket. Platform-wide credentials belong in Cloudflare Worker secrets; user-connected account credentials are encrypted with AES-256-GCM using a Worker-only key before storage in D1.
- Never expose Hugging Face S3 credentials, direct private bucket paths, or signed storage requests to browser clients.
- Verify ownership and authorization for every object operation.
- Separate user APIs from moderator/admin APIs; require explicit role checks and audit privileged actions.
- Keep secrets in Cloudflare secrets, not repository files or client bundles.
- Apply least privilege to service bindings and database access.
- Avoid logging passwords, tokens, private report evidence or unnecessary personal data.
- Use parameterized SQL exclusively.
- Add CSRF protection if cookie-based browser sessions are introduced.

## Deployment checklist

1. Create separate development and production D1 databases and R2 buckets.
2. Replace the placeholder D1 database ID in environment-specific configuration.
3. Configure production origin allowlist.
4. Set secrets using the Cloudflare secret manager.
5. Enable rate limiting and abuse monitoring at the edge.
6. Run migrations against staging, then production with a reviewed backup/rollback plan.
7. Verify auth, ownership checks, CORS, security headers and deletion behavior before launch.

## Incident readiness

Maintain an audit trail for privileged actions, a documented key-rotation process, backups and a tested rollback procedure. Do not make automated high-impact moderation decisions irreversible.

## Email OTP controls

- Use separate `verify_email` and `reset_password` purposes; never accept a code across purposes.
- Generate six-digit codes with a cryptographically secure random generator.
- Store only peppered HMAC hashes of OTPs; never log or return a code from an API.
- Expire codes after five minutes, allow no more than five guesses, and invalidate older active codes on resend.
- Enforce a resend cooldown and action/IP/identity rate limits.
- Password-reset success revokes every active session for the account.
