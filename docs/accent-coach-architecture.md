# TiazenTalk Accent Coach

Status: Milestone 1 foundation (UI entry point and architecture). No live speech provider is connected yet.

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

LiveKit is the first candidate for the browser voice transport and agent orchestration. Its current free Build tier is suitable for limited prototyping, not an unlimited production promise. Confirm current quotas before launch. Keep the speech-to-text, language model, text-to-speech, and avatar providers behind interfaces so that the product can switch providers without changing the learning data model.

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
2. Live voice: secure session/token broker, consent-gated LiveKit room access, browser WebRTC client, realtime turn-taking, interruptions, graceful reconnect, usage caps.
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

The live-session broker is being added to the existing Cloudflare Worker API. It verifies the existing TiazenTalk session cookie or bearer credential against D1, requires an exact allowed Origin, records only session metadata and the consent-policy version, permits one active session per user, and issues a short-lived room-scoped LiveKit JWT. Session duration is limited to 5, 10, or 15 minutes. A scheduled cleanup marks expired sessions. The browser client connects through `livekit-client` and only requests microphone access after the user explicitly accepts the audio-processing notice and starts a session.

Required Worker configuration (never commit values):
- Variable `LIVEKIT_URL`: secure `wss://` LiveKit project URL.
- Secret `LIVEKIT_API_KEY`.
- Secret `LIVEKIT_API_SECRET` (at least 32 characters).
- Variable `ACCENT_COACH_AGENT_READY=true` only after the separate LiveKit Agents service is deployed, healthy, and configured to dispatch Alex into `accent-*` rooms. Leave it unset/false until that is true; the API fails closed with HTTP 503 otherwise.
- Apply `database/migrations/0028_accent_coach_sessions.sql` before enabling the endpoints.

The separate Python worker in `services/accent-agent` now defines Alex using LiveKit Agents and LiveKit Inference (STT + LLM + TTS), and the API explicitly dispatches it with a room-scoped `roomAdmin` token. The worker uses `AgentSession.start(record=False)` to opt out of LiveKit Agent Insights audio, transcript, trace, and log uploads. It also closes the private room at the selected duration limit. The browser timer is a second, client-side limit. Do not enable `ACCENT_COACH_AGENT_READY` until the worker is deployed and verified. LiveKit Inference documents zero data retention by default, but provider terms and project region still need review before public launch. The session record stores the user, selected scenario, duration, consent version, timestamps, and status only.
