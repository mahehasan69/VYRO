# TiazenTalk cross-platform discovery

The private administrator dashboard is available at `/admin/discovery`.

## First-release behavior

- Search by keyword or hashtag and optionally narrow by category.
- Select Instagram, Facebook, TikTok, X and Reddit as source platforms.
- Reddit uses its public search endpoint, subject to Reddit's terms and rate limits.
- X uses the recent-search API and requires `X_BEARER_TOKEN`.
- Instagram, Facebook and TikTok are shown as credential-gated until the relevant official API access is configured. These platforms do not provide unrestricted global public-media search through ordinary app credentials.
- Results contain source URLs and metadata only. This release does not download third-party media, bypass access controls, or auto-publish. Admin review and creator permission/licensing are required before reuse.

## Worker secrets

Set the following only if the corresponding platform has granted the required API access:

- `X_BEARER_TOKEN` — X API bearer token with recent search access.
- `INSTAGRAM_ACCESS_TOKEN` and `INSTAGRAM_USER_ID` — authorized Instagram professional account configuration.
- `FACEBOOK_ACCESS_TOKEN` — authorized Page access token.
- `TIKTOK_ACCESS_TOKEN` — authorized TikTok API token.

The current first release actively searches Reddit and, when configured, X. Instagram/Facebook/TikTok are surfaced with their access requirements; their discovery adapters are not yet enabled. Do not place secrets in frontend variables or source control.

## Endpoint

- `GET /v1/admin/discovery/status` — platform capability/configuration status.
- `GET /v1/admin/discovery/search?q=keyword&platforms=reddit,x&limit=10` — admin-only discovery search.

Both endpoints require the existing TiazenTalk administrator session. Search results are not a grant of copyright or permission to repost.

## Automated triage and admin queue (Phase 1)

Migration `0019_discovery_queue.sql` creates a persistent, unique source-keyed queue. Every newly discovered result is inserted once; repeated source IDs are skipped before AI analysis. The source key is SHA-256(platform + ":" + source ID).

When the Workers AI binding is available, new records are classified for category, summary, confidence, and safety. A clear high-confidence unsafe result is rejected; uncertain results, AI errors, and all records without documented reuse rights remain in manual review. AI analysis is not a copyright or licence decision.

Admin endpoints:
- `GET /v1/admin/discovery/queue?status=manual_review|approved|rejected|all`
- `POST /v1/admin/discovery/review` with `{ "id": "...", "decision": "approve", "rights_basis": "creator_permission|cc_license|public_domain|own_content|other_valid_basis", "rights_evidence_url": "https://..." }`
- Reject with `{ "id": "...", "decision": "reject", "reason": "..." }`

An approved record has documented reuse evidence and is ready for the next publishing phase; this phase does not download media, upload to Hugging Face, or publish a post. No production deployment is made by this feature branch.

The admin dashboard exposes the queue filters and rights-evidence review controls in this phase.
