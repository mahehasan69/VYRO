# TiazenTalk Calling Worker

This is the isolated signaling service for TiazenTalk voice/video calls. It does not replace or modify the existing messaging API.

## Included in this foundation

- One-to-one and small group call records (up to 8 participants total).
- Session validation against the existing `vyro-db` D1 `sessions` table.
- Existing block relationships are enforced before a call is created.
- Single-use, 60-second WebSocket tickets; reusable account tokens are never put in WebSocket URLs.
- A Durable Object per call room coordinates signaling messages and uses the WebSocket Hibernation API.
- Voice/video media stays peer-to-peer through WebRTC; this Worker relays signaling only.

## Deploy sequence

1. Apply `migrations/0001_calls.sql` to the existing `vyro-db` database.
2. Deploy this Worker from the `apps/calls` directory with Wrangler.
3. Confirm `GET /health` returns `ok: true`.
4. Connect the web client to the call-create, ticket, status, and signal routes.
5. Configure an approved STUN/TURN provider before public rollout. TURN relay traffic can incur costs; do not assume Cloudflare Workers relay media.

## Security and rollout notes

- The current migration deliberately stores call metadata only; it does not store audio/video.
- Signaling tickets expire after 60 seconds and can be consumed once.
- A call is not end-to-end encrypted by this signaling service. WebRTC DTLS-SRTP encrypts media in transit between peers, but this is not a claim of independently audited end-to-end encryption.
- The first rollout should be staging-only with two test accounts, blocked-user checks, permission-denial checks, reconnect tests, and group-size limits.
