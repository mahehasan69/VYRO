# Secure provider account connections

TiazenTalk connects external social accounts through each provider's documented OAuth/API authorization flow. It does **not** collect platform passwords, import browser cookies, automate logged-in website sessions, or bypass access controls.

## Supported connection targets

- **X:** OAuth 2.0 authorization-code flow with PKCE; API access and scopes depend on X developer access.
- **Reddit:** OAuth authorization-code flow; Reddit Data API approval and rate limits still apply.
- **Facebook / Instagram:** Meta OAuth for authorized Pages and eligible Instagram professional accounts. This is not unrestricted Instagram/Facebook search.
- **TikTok:** TikTok Login Kit / approved API scopes. General public-content research access is not implied by a normal login.

## Security model

- Connections belong to the signed-in TiazenTalk administrator.
- OAuth state is random, hashed at rest, short-lived, single-use, and tied to the initiating administrator and provider.
- Authorization uses provider redirect URIs and PKCE where supported.
- Access and refresh tokens must be encrypted at rest using a dedicated 32-byte encryption key stored as a Cloudflare Worker secret. Never put tokens, client secrets, or encryption keys in source control or chat.
- The account UI must show connection status and provide disconnect/revoke controls.
- Never log OAuth codes, access tokens, refresh tokens, passwords, or cookies.
- A successful OAuth connection grants only the scopes shown on the provider consent screen. It does not grant permission to republish third-party media.
- Media retrieval and reuse still require a valid API permission and documented rights basis. Unverified rights remain in manual review.

## Required provider setup

Create developer applications with each provider and configure the exact callback URL shown by the TiazenTalk admin connection screen. Store client IDs/secrets and the token-encryption key as encrypted Worker secrets. Do not share secret values in support chats.

## Discovery workflow

OAuth is an authentication/authorization mechanism, not a scraping permission. The scanner may only call endpoints covered by the approved scopes and provider terms. It must continue to deduplicate records, analyze metadata, and route uncertain rights or analysis to manual review. It must not download media merely because a connected account can view it.
