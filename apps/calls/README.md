# TiazenTalk Calling Worker

This is the isolated signaling service for TiazenTalk voice/video calls. It does not replace or modify the existing messaging API.

## Included in this foundation

- Web UI controls for private voice/video calls and small group calls (up to 8 participants total).
- Incoming-call banner with accept/decline actions and polling.
- Browser media permission flow, mute/camera/speaker controls, remote audio/video rendering, and WebRTC offer/answer/ICE exchange.
- Five-minute, call-scoped JWT credentials issued only to an authenticated app session; the Calls Worker checks the original session is still active in staging D1.
- Existing block relationships are enforced before a call is created.
- Single-use, 60-second WebSocket tickets; reusable account tokens are never put in WebSocket URLs.
- A Durable Object per call room coordinates signaling messages and uses the WebSocket Hibernation API.
- Voice/video media stays peer-to-peer through WebRTC; this Worker relays signaling only.

## Deploy sequence

1. Apply `database/migrations/0014_calls.sql` to the staging `vyro-staging-db` database as part of the full-platform staging deployment.
2. Set the same random `CALLS_AUTH_SECRET` (at least 32 characters) on `vyro-api-staging` and `tiazentalk-calls` as a Worker secret. Never commit it or expose it to the browser.
3. Deploy this Worker after the staging API and migration are ready.
4. Confirm `GET /health` returns `ok: true`.
5. Set the Pages build variable `VITE_TIAZENTALK_CALLS_URL` to the deployed Calls Worker URL.
6. Configure an approved STUN/TURN provider before public rollout. TURN relay traffic can incur costs; do not assume Cloudflare Workers relay media.

## Security and rollout notes

- The current migration deliberately stores call metadata only; it does not store audio/video.
- Signaling tickets expire after 60 seconds and can be consumed once.
- A call is not end-to-end encrypted by this signaling service. WebRTC DTLS-SRTP encrypts media in transit between peers, but this is not a claim of independently audited end-to-end encryption.
- The app exchanges its HttpOnly cookie session for a five-minute, call-only signed token. The Calls Worker checks that the backing session remains active, so logout/revocation takes effect for new call requests. The long-lived login cookie is never exposed to JavaScript.
- The first rollout should be staging-only with two or more test accounts, blocked-user checks, permission-denial checks, reconnect tests, and group-size limits.
