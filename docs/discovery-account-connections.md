# Secure provider account connections

TiazenTalk connects external social accounts through each provider's documented OAuth authorization flow. It does **not** collect platform passwords, import browser cookies, automate logged-in website sessions, or bypass access controls.

## Implemented routes

- `POST /v1/admin/discovery/accounts/connect` with `{ "provider": "instagram|facebook|tiktok|x|youtube" }` — administrator-only OAuth authorization URL.
- `GET /v1/admin/discovery/accounts/callback` — validates one-time, expiring state and exchanges the authorization code server-side.
- `GET /v1/admin/discovery/accounts/list` — lists the administrator's connected accounts without exposing tokens.
- `POST /v1/admin/discovery/accounts/disconnect` — removes the stored connection.
- Admin UI: `/admin/discovery` → Connected accounts.

OAuth state is random, hashed at rest, short-lived (10 minutes), single-use, and tied to the initiating administrator. X uses PKCE. Provider tokens are encrypted using AES-256-GCM before they are stored in D1. The browser never receives access or refresh tokens.

## Cloudflare Worker secrets required

Configure these as **encrypted secrets** on the API Worker (staging first, then production only after verification):

- `DISCOVERY_TOKEN_ENCRYPTION_KEY`: base64 encoding of exactly 32 random bytes.
- `X_OAUTH_CLIENT_ID` and `X_OAUTH_CLIENT_SECRET`.
- `YOUTUBE_OAUTH_CLIENT_ID` and `YOUTUBE_OAUTH_CLIENT_SECRET` (Google OAuth web client for YouTube account connection).\n- `YOUTUBE_API_KEY` (YouTube Data API v3 public video search; use a key restricted to the YouTube Data API v3).
- `META_APP_ID` and `META_APP_SECRET` (used for both Facebook and Instagram OAuth).
- `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET`.

Do not send these values in chat or commit them to Git. Example PowerShell command to generate the encryption key locally:

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToBase64String($bytes)
```

## YouTube setup\n\n1. In Google Cloud Console, create a project and enable **YouTube Data API v3**.\n2. Create an OAuth client of type **Web application**. Add the exact staging callback URL below as an authorized redirect URI.\n3. Add the OAuth client ID and secret to the staging Worker as `YOUTUBE_OAUTH_CLIENT_ID` and `YOUTUBE_OAUTH_CLIENT_SECRET`.\n4. Create a separate API key, restrict it to YouTube Data API v3, and add it as `YOUTUBE_API_KEY`.\n5. Google OAuth consent-screen test mode may require the connecting Google account to be listed as a test user.\n\nYouTube `search.list` is quota-expensive, so the scheduled scanner is deliberately limited to one search per hour. Manual searches still consume the project quota.\n\n## Redirect URI registration

Register the exact API Worker callback URL in each developer application:

`https://vyro-api-staging.mahehassan69.workers.dev/v1/admin/discovery/accounts/callback`

For production, register the production API Worker's matching callback URL separately. The callback redirects back to `PUBLIC_APP_URL/admin/discovery`.

## Provider limitations

- **X:** OAuth 2.0 authorization-code with PKCE. API products, app permissions, and scopes must be enabled in the X developer project.
- **YouTube:** Google OAuth connects a channel with the read-only YouTube scope. Public video search uses the separate YouTube Data API v3 API key and is subject to quota, API enablement and terms.
- **Facebook / Instagram:** Meta OAuth only grants approved permissions and assets. Instagram discovery is limited to eligible professional accounts and approved Graph API functionality; it is not unrestricted search.
- **TikTok:** Login Kit web OAuth. `video.list` requires the relevant TikTok product/scope approval. A successful login alone does not grant Research API access or general public-content search.

## Important current scope

The connection UI and OAuth authorization/token-exchange foundation are implemented. Provider app credentials, redirect URI registration, and Cloudflare secrets must be configured by the administrator before live connections can succeed. The current discovery scanner does not yet consume these per-user encrypted tokens to fetch provider media; X and YouTube discovery use separate server-level API credentials. This work does not download or republish media. Media reuse still requires a documented legal basis and manual rights review.

Disconnect currently deletes the encrypted token record from TiazenTalk; revoke the app from the provider's connected-app settings as well. Provider-side token revocation and automated token refresh are follow-up work.
