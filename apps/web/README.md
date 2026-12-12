# VYRO Web

The VYRO web client is a responsive React + TypeScript application built with Vite.

## Current capabilities

- Email registration, six-digit email verification, sign-in, resend verification, forgot password and reset password.
- Session-backed authentication and profile bootstrap through the Cloudflare Workers API.
- Responsive home feed, post publishing, media upload, creator discovery, Shorts, communities, notifications, bookmarks and creator profiles.
- Direct messaging with inbox search, online/last-seen presence, typing indicators, replies, reactions, edit/delete controls and blocked-account privacy tools.
- Mobile-first navigation, dedicated messaging workspace and accessible interaction states.

## Development

```sh
npm install
npm run dev
npm run typecheck
npm run build
```

Set `VITE_VYRO_API_URL` to the staging API origin. The calling client accepts `VITE_VYRO_CALLS_URL`; it defaults to the existing staging Calls Worker endpoint. The production API currently uses the existing Cloudflare Worker endpoint; its hostname and internal session keys are intentionally unchanged during this UI refresh.

Authentication credentials and session tokens must never be logged or committed.
