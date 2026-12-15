# TiazenTalk cross-platform discovery

The private administrator dashboard is available at `/admin/discovery`.

## Supported discovery and access boundaries

- Reddit: OAuth app-only search using `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, and optional `REDDIT_USER_AGENT`. Reddit may still deny requests based on app eligibility, policies, or rate limits.
- X: recent public-post search using `X_BEARER_TOKEN`.
- Instagram: requires approved Instagram professional-account API access and the relevant account permissions.
- Facebook: requires authorized Page access; there is no unrestricted global public-post search through ordinary Page credentials.
- TikTok: requires approved API access and permitted research/content scopes. Do not scrape around access controls.
- Search results contain source URLs and metadata only. No third-party media is downloaded or republished.

## Scheduled scanner

The Worker cron runs every minute. Each tick scans one enabled category from the D1 `discovery_scan_sources` rotation, using configured Reddit OAuth and/or X credentials. The 16 starter categories rotate; the cycle takes approximately 16 minutes when the cron runs on schedule. Every source ID is deduplicated before AI analysis. A source with no configured provider credentials is skipped, not silently represented as scanned.

Scheduled scan cursor and last-run/error state are stored in D1. The cron also continues to run the existing moderation batch.

## Worker secrets

Configure only in the staging Worker secret store (never in source control or frontend variables):

- `REDDIT_CLIENT_ID`
- `REDDIT_CLIENT_SECRET`
- `REDDIT_USER_AGENT` (recommended; descriptive application name and contact)
- `X_BEARER_TOKEN`
- `INSTAGRAM_ACCESS_TOKEN` and `INSTAGRAM_USER_ID` (after approved access)
- `FACEBOOK_ACCESS_TOKEN` (after authorized Page access)
- `TIKTOK_ACCESS_TOKEN` (after approved access)

## Admin endpoints

- `GET /v1/admin/discovery/status` — platform credential configuration.
- `GET /v1/admin/discovery/search?q=keyword&platforms=reddit,x&limit=10` — on-demand search.
- `GET /v1/admin/discovery/queue?status=manual_review|approved|rejected|all`
- `POST /v1/admin/discovery/review` — approve/reject with a documented rights basis and HTTPS evidence URL.

The existing cron scanner only fetches source metadata and runs AI triage. It does not upload media, publish posts, or grant copyright permission. All content without a verified reuse basis remains in manual review. AI uncertainty and analysis failures also go to manual review.
