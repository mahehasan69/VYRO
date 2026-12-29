# TiazenTalk Accent Coach

Status: Milestone 2 implementation is in the branch. The authenticated session broker, browser room client, and first LiveKit Node.js agent worker are implemented. LiveKit credentials, deployment, inference credit availability, staging migration, and end-to-end validation remain outstanding.

## Product goal

Add an American English practice studio inside the existing TiazenTalk account experience. It should provide an explicitly disclosed AI coach, real-time spoken conversations, evidence-based pronunciation feedback, progress tracking, interview practice, and (later) consent-based meeting participation.

The goal is clear, understandable General American English—not erasing a learner's identity or claiming that one accent is inherently superior.

## Existing platform constraints

- Keep the feature inside the TiazenTalk web application and existing account system.
- Preserve the current React 19 + TypeScript + Vite frontend.
- Preserve the Cloudflare Workers API and D1 database.
- Do not create a second user identity store.
- Keep provider credentials in server-side secrets only.
- Do not record, retain, or analyze audio without clear user consent.
- No production deployment or D1 migration is part of this foundation commit.

## Proposed architecture

```
TiazenTalk web client (authenticated)
  ├─ Accent Coach workspace
  ├─ WebRTC microphone / speaker
  ├─ Avatar renderer (later milestone)
  └─ Session and report views
           │
           ▼
TiazenTalk Cloudflare Worker API
  ├─ /v1/accent-coach/sessions
  ├─ /v1/accent-coach/sessions/:id
  ├─ /v1/accent-coach/sessions/:id/report
  ├─ provider token broker (short-lived, scoped tokens)
  └─ ownership, consent, quotas, retention
           │
           ├──────── D1: sessions, turns, reports, consent
           │
           └──────── Voice provider adapter
                        ├─ LiveKit WebRTC + Agents (candidate)
                        ├─ STT adapter
                        ├─ LLM conversation adapter
                        └─ TTS adapter
```

## Provider strategy: free-first, provider-neutral

LiveKit is implemented as the first browser voice transport and agent orchestration layer. The Node.js worker uses LiveKit Inference for STT, LLM, and TTS, so separate model-provider API keys are not needed. The LiveKit Build plan is $0/month and includes a limited inference-credit allowance (currently $2.50); usage beyond included credits is not free. Check the project dashboard and pricing before enabling real users. Keep model IDs configurable through environment variables so models can be changed without changing the learning data model.

A realistic, photorealistic talking avatar is not assumed to be free. Begin with a lightweight, clearly illustrated/animated coach UI; add a synchronized 2D/3D avatar only after measuring device performance and selecting a sustainable provider. Never present a synthetic avatar as a real person.

## Speech assessment principles

Reports should separate measurable observations from coaching suggestions:
- segment/phoneme feedback only when the selected model supplies reliable evidence;
- intelligibility, pace, pauses, word stress, and selected pronunciation targets;
- grammar and vocabulary corrections based on the transcript;
- examples from the learner's own utterances;
- confidence intervals or "not enough evidence" instead of invented precision.

Do not score a user's worth, intelligence, nationality, or identity. Accent similarity is optional coaching context, not a measure of communication quality. Provide transcript corrections and replayable target phrases where consent permits.

## Data model proposal (for a later migration)

- `accent_sessions`: id, user_id, scenario, target_variety, started_at, ended_at, duration_seconds, status, consent_version.
- `accent_turns`: id, session_id, speaker, transcript, timestamps_json, created_at. Raw audio is not stored by default.
- `accent_reports`: id, session_id, rubric_version, report_json, created_at.
- `accent_consents`: id, user_id, purpose, policy_version, granted_at, revoked_at.

Use opaque IDs, strict user ownership checks, bounded payloads, rate limits, retention windows, export/delete support, and no transcript/audio in application logs.

## Zoom / external meeting integration

Treat Zoom as a separate later milestone. First ship an in-product coach. A meeting participant must be clearly identified as an AI agent, meeting host authorization must be respected, and every participant whose speech is analyzed must receive notice and consent appropriate to the meeting. Do not attempt to impersonate a human attendee or bypass Zoom access controls. Confirm the current official Zoom app/SDK and marketplace requirements before implementation.

## Milestones

1. Foundation: navigation entry, responsive coach workspace, microphone permission check, architecture and privacy contract. No audio upload or AI claims.
2. Live voice: provider adapter, ephemeral room/session tokens, realtime turn-taking, interruptions, graceful reconnect, usage caps.
3. Coach avatar: synchronized mouth movement and expressions; transparent AI disclosure; reduced-motion and low-bandwidth fallback.
4. Speech analysis: transcript, pronunciation evidence, fluency and grammar coaching, reproducible rubric, user review.
5. Learning history: goals, progress trends, practice plans, export/delete.
6. Interview simulator: configurable interview scenarios and structured feedback.
7. Zoom integration: official authorized integration, explicit AI identity, consent, meeting-host controls, per-speaker data isolation.
8. Production hardening: security review, load tests, abuse controls, provider cost alerts, accessibility and mobile tests.

## Milestone 1 acceptance criteria

- Signed-in users can reach Accent Coach from desktop and mobile navigation.
- The workspace explains the product and selected practice scenario.
- The microphone test requests permission, immediately stops the test stream, and never uploads or records audio.
- The live session control is visibly unavailable until a voice provider is configured.
- Existing TiazenTalk pages and authentication behavior remain unchanged.


## Milestone 2 implementation notes

The API exposes `POST /v1/accent-coach/sessions`. It authenticates the existing TiazenTalk session, requires explicit microphone/audio consent, enforces a small per-user session-start cap, creates an opaque room/session ID, stores the consent timestamp, and signs a five-minute LiveKit participant JWT on the server. The JWT grants access only to that room and dispatches only the configured agent name. API credentials are never returned to the browser.

Configure these Worker secrets/variables before enabling sessions:
- `LIVEKIT_URL`: LiveKit project WebSocket URL (for example, a `wss://` endpoint).
- `LIVEKIT_API_KEY`: LiveKit project API key (secret).
- `LIVEKIT_API_SECRET`: LiveKit project API secret (secret).
- `LIVEKIT_AGENT_NAME`: the exact registered agent dispatch name.

The browser client connects using the short-lived participant token, publishes microphone audio only after the user checks the consent box, plays subscribed agent audio, and disconnects when the user ends the session. The Worker security header now permits microphone access only from the same origin.

The worker implementation is present in `services/accent-agent` and uses LiveKit Inference for STT, LLM, and TTS. Remaining gates: configure project credentials and the matching agent dispatch name; deploy/register the worker; verify inference credit and cost settings; add integration tests for authenticated/unauthenticated token issuance and consent; apply migration 0028 to staging; and complete real-browser/device audio tests. Until credentials and a deployed worker are configured, the API intentionally returns a clear service-not-configured response rather than simulating a live agent.
