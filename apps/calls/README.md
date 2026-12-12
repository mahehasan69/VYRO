# TiazenTalk Calling Worker

This is the isolated signaling service for TiazenTalk voice/video calls. It does not replace or modify the existing messaging API.

## Included in this foundation

- Web UI controls for private voice/video calls and small group calls (up to 8 participants total).
- Incoming-call banner with accept/decline actions and polling.
- Browser media permission flow, mute/camera/speaker controls, remote audio/video rendering, and WebRTC offer/answer/ICE exchange.
- Session validation against the staging `vyro-staging-db` D1 `sessions` table.
- Existing block relationships are enforced before a call is created.
- Single-use, 60-second WebSocket tickets; reusable account tokens are never put in WebSocket URLs.
- A Durable Object per call room coordinates signaling messages and uses the WebSocket Hibernation API.
- Voice/video media stays peer-to-peer through WebRTC; this Worker relays signaling only.

## Deploy sequence

1. Apply `migrations/0001_calls.sql` to the staging `vyro-staging-db` database.
2. Deploy this Worker from the `apps/calls` directory with Wrangler.
3. Confirm `GET /health` returns `ok: true`.
4. Set the Pages build variable `VITE_TIAZENTALK_CALLS_URL` to the deployed Calls Worker URL.
5. Configure an approved STUN/TURN provider before public rollout. TURN relay traffic can incur costs; do not assume Cloudflare Workers relay media.

## Security and rollout notes

- The current migration deliberately stores call metadata only; it does not store audio/video.
- Signaling tickets expire after 60 seconds and can be consumed once.
- A call is not end-to-end encrypted by this signaling service. WebRTC DTLS-SRTP encrypts media in transit between peers, but this is not a claim of independently audited end-to-end encryption.
- The web client stores the bearer session in sessionStorage so authenticated call routes can validate the same account session. Existing sessions created before this change may need one fresh sign-in.
- The first rollout should be staging-only with two or more test accounts, blocked-user checks, permission-denial checks, reconnect tests, and group-size limits.
