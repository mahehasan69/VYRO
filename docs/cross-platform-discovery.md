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
