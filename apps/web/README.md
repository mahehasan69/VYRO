# VYRO Web

React + TypeScript + Vite web client for VYRO.

## Current milestone

The first web client includes:
- Responsive VYRO visual identity and signed-in application shell.
- Email registration, six-digit email verification, sign-in, resend verification, forgot password, and reset password connected to the VYRO `/v1/auth/*` API.
- Session-backed sign-in state and `/v1/auth/me` profile bootstrap.
- Responsive navigation, account status, and an honest empty-feed state.

The feed, publishing, follow graph, creator discovery, notifications, messaging, profile editing, and media upload interfaces are foundations only until their API endpoints and authorization rules are implemented. The client must not fabricate real posts, creators, counts, or engagement.

## Production

The live web app is deployed from this directory to Cloudflare Pages.

Cloudflare Pages project: `vyro` (`https://vyro-404.pages.dev`). Production builds use the `main` branch and this directory as the root.

## Development

```sh
npm install
npm run dev
npm run build
```

Set `VITE_VYRO_API_URL` to override the API origin. The API must allow the deployed web origin in its `ALLOWED_ORIGINS` setting.

Authentication sessions are held in sessionStorage and are cleared on sign-out or failed session validation. Never log passwords, OTPs, or bearer tokens.
