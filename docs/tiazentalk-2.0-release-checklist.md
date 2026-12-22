# TiazenTalk 2.0 — integrated release checklist

This checklist covers one coordinated upgrade across authentication, product experience, social features, administration, performance and security.

## Release boundaries

- This branch is an integration candidate, not a production release.
- Do not deploy production Workers, Pages assets or D1 migrations from this checklist.
- Preserve existing user IDs, profiles, posts, follows, bookmarks, messages, communities, reports, moderation decisions, appeals and media object keys.
- Keep legacy R2 media readable while the private Storage Bucket migration remains in progress.
- Never copy production credentials, user data or session tokens into tests or CI logs.
- A source change or passing unit test is not proof of a successful live user journey.

## Workstream 1 — Authentication and account reliability

### Automated checks
- [ ] Web TypeScript build passes.
- [ ] API typecheck and Vitest suite pass.
- [ ] D1 migrations apply to a clean SQLite database with integrity and foreign-key checks.
- [ ] CORS tests allow the configured canonical origin and reject unrelated origins.
- [ ] Registration fails closed when email delivery is not configured.

### Staging acceptance
- [ ] Register a new test account and receive the verification email.
- [ ] Verify the email and sign in.
- [ ] Refresh the page and open a second tab; the session remains valid.
- [ ] Sign out and confirm protected pages require authentication.
- [ ] Verify forgot-password and reset-password, including old-session revocation.
- [ ] Verify Google sign-in only when the correct OAuth client and redirect configuration are installed.
- [ ] Confirm API errors are visible and the diagnostics panel contains no password, OTP or token values.

### CORS and API origin
- The canonical web origin is `https://tiazentalk.cv`.
- The production Wrangler configuration explicitly lists that origin; staging has its own allowlist.
- Cloudflare Pages must set the intended `VITE_TiazenTalk_API_URL` or supported `VITE_VYRO_API_URL` to the correct API origin.
- Verify the actual deployed API origin and the Pages build environment before diagnosing a login failure as an authentication-code defect.

## Workstream 2 — UI, accessibility and responsive behaviour

- [ ] Landing, sign-in, registration, verification and reset screens render without overflow.
- [ ] Feed, discovery, profiles, Creator Studio, communities, Shorts, notifications and messages share consistent spacing, typography, controls and surface styles.
- [ ] Mobile navigation works at narrow phone widths and does not cover primary actions or message composers.
- [ ] Keyboard focus is visible; buttons and inputs have accessible names and usable touch targets.
- [ ] Loading, empty, success, offline and error states are understandable.
- [ ] Reduced-motion preference is respected for non-essential animation.
- [ ] Images and video do not cause horizontal page overflow.
- [ ] Verify on a real Android browser and a desktop browser.

## Workstream 3 — Social and creator journeys

Use two independent staging accounts. Do not use real user accounts for acceptance testing.

- [ ] Publish a text post and a media post.
- [ ] Like/unlike, comment/reply, bookmark/unbookmark and follow/unfollow.
- [ ] Confirm duplicate taps do not create duplicate counts or notifications.
- [ ] Confirm post owners can edit/delete only their own posts.
- [ ] Confirm profile and feed counts remain consistent after refresh.
- [ ] Confirm block/unblock affects discovery, messages, comments and notifications as designed.
- [ ] Verify community membership and private-community access boundaries.
- [ ] Verify Shorts playback, seek, pause, mute and low-bandwidth failure behaviour.
- [ ] Verify notifications open the correct post, comment, profile or conversation.
- [ ] Verify message send, receive, read state, replies, reactions and blocked-user rejection.
- [ ] Verify call permissions, ringing, connection, mute, speaker and hang-up on two real devices.

## Workstream 4 — Administration, moderation and storage

- [ ] Confirm non-admin accounts receive 403 for administrator-only endpoints.
- [ ] Confirm administrator access fails closed if the server-side admin secret is missing.
- [ ] Review reports, moderation cases, decisions, audit history and appeals.
- [ ] Confirm high-impact or ambiguous cases are not silently auto-published or auto-removed.
- [ ] Confirm account suspension and content removal are auditable and reversible through the defined appeal process.
- [ ] Verify storage credentials are encrypted at rest and never returned to the browser.
- [ ] Verify private-bucket access denial, authenticated media reads, byte-range video playback and deletion.
- [ ] Verify legacy R2 objects remain readable and deletable; do not remove the R2 binding during migration.
- [ ] Verify storage quota displays distinguish configured capacity from measured usable capacity.

## Workstream 5 — Performance, security and operations

- [ ] Verify feed pagination does not repeat or skip posts across cursor boundaries.
- [ ] Verify image lazy loading and sensible media dimensions on mobile.
- [ ] Check request waterfalls and avoid repeated API polling where not required.
- [ ] Confirm rate limits on authenticated write endpoints.
- [ ] Confirm private routes enforce server-side authorization, including blocks and community visibility.
- [ ] Confirm CORS is exact-origin allowlisted; never use wildcard origins with credentials.
- [ ] Confirm security headers, no-store responses for private API data and no secrets in client bundles.
- [ ] Run dependency/security review and resolve critical/high findings before launch.
- [ ] Confirm backups and a tested restore procedure for D1 and media.
- [ ] Confirm monitoring and an incident/rollback owner before public rollout.

## CI commands

From the repository root:

```sh
cd apps/web
npm install
npm run build

cd ../../services/api
npm install
npm run typecheck
npm test
```

The GitHub Actions workflows additionally validate D1 migrations on a clean SQLite database and build the Android/calling projects.

## Cloudflare staging environment guard

- The Pages project `vyro-staging` is attached to the live custom domain `tiazentalk.cv`.
- Its configured production branch is `upgrade/complete-platform-3-7-2026-12-09`. Do not use that branch value for a staging Pages deployment.
- Staging Pages deployments must use the preview branch `tiazentalk-staging-preview`, producing the preview alias `https://tiazentalk-staging-preview.vyro-staging.pages.dev`.
- The staging web build must set `VITE_TiazenTalk_API_URL=https://vyro-api-staging.mahehassan69.workers.dev` and `VITE_TIAZENTALK_CALLS_URL=https://tiazentalk-calls.mahehassan69.workers.dev`.
- The staging API CORS allowlist must explicitly include the preview alias. Verify the API health response includes the exact preview origin and credentials headers.
- Before any staging deployment, verify that the new Pages deployment reports `environment=preview` and does not claim the `tiazentalk.cv` alias. Verify the canonical production deployment still points to the last approved release.

## Shared Calls Worker limitation

The current `tiazentalk-calls` Worker is configured with `APP_ENV=staging` and the `vyro-staging-db` D1 database, while the web client uses that Worker URL as its default. It is therefore shared by the live custom-domain application and the staging preview. Do not treat it as an isolated production Calls service or make Calls Worker code changes under a staging-only release until a separate staging Worker, Durable Object namespace, and matching secret are provisioned and the production Calls endpoint is independently verified.

## Go / no-go decision

A release is **NO-GO** if any of these are true:

- A user cannot register, verify, sign in, restore a session or sign out.
- A private account, message, community or media object can be accessed without authorization.
- Existing accounts, posts, messages or media are missing or altered unexpectedly.
- A migration fails, data integrity checks fail or rollback is untested.
- Two-account social flows or real-device calling have not been verified.
- Critical/high security findings remain unresolved.

Only after all applicable staging gates pass should a separate production release proposal be prepared. Production deployment and production D1 migrations require explicit approval.
