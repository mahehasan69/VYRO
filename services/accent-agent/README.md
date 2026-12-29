# TiazenTalk Accent Coach Agent

This is the separately deployed LiveKit Agents worker for the TiazenTalk Accent Coach.
Its dispatch name is `tiazentalk-accent-coach` (configurable with
`ACCENT_COACH_AGENT_NAME`). The Cloudflare Worker explicitly dispatches this agent into
a unique, private room after the signed-in learner accepts the voice-session consent.

## What it does

- Handles everyday conversation, interview practice, storytelling, interests, and pronunciation warm-ups.
- Uses LiveKit Inference for speech-to-text, conversation, and text-to-speech; no separate provider API keys are embedded in this repository.
- Uses turn detection and natural interruptions.
- Discloses that Alex is an AI agent, not a human.
- Gives honest, evidence-limited coaching; it does not invent accent percentages or precise phoneme scores.
- Calls `AgentSession.start(record=False)` so LiveKit Agent Insights does not upload session audio, transcripts, traces, or logs.

## Local development

Requires Python 3.11+ and the LiveKit CLI.

```sh
uv sync
lk cloud auth
lk agent dev
```

Use the LiveKit Agent Console URL printed by the CLI to test the agent. Never commit `.env.local`,
API keys, or secrets.

## Automated checks

The GitHub workflow runs Python syntax validation, metadata parsing tests, and Ruff linting on pull requests that touch this service:

```sh
uv sync
uv run python -m unittest discover -s tests -v
uvx ruff check agent.py tests
```

## Deploy

From the repository root, enter this service directory:

```sh
cd services/accent-agent
lk cloud auth
lk project list
lk project set-default "<your TiazenTalk LiveKit project>"
lk agent create
```

The first `lk agent create` registers the agent and creates `livekit.toml` for that LiveKit project. The checked-in Dockerfile is used to build the worker. For later code updates, run:

```sh
lk agent deploy
lk agent status
lk agent logs
```

Do not commit the generated `livekit.toml` if it contains project-specific identifiers, and never commit credentials.

Choose the same LiveKit project whose secure `wss://` URL and API credentials are configured
as Cloudflare Worker secrets. Confirm the deployed agent is healthy and the dispatch name exactly
matches `tiazentalk-accent-coach`.

Only after the agent is healthy, configure the TiazenTalk API Worker:

- Variable `LIVEKIT_URL`: the project's `wss://` URL.
- Secret `LIVEKIT_API_KEY`.
- Secret `LIVEKIT_API_SECRET`.
- Variable `ACCENT_COACH_AGENT_NAME=tiazentalk-accent-coach`.
- Variable `ACCENT_COACH_AGENT_READY=true`.

Keep `ACCENT_COACH_AGENT_READY` unset/false until a real deployed agent is registered. The API
fails closed while it is unavailable.

## Free-tier limits

LiveKit Cloud's free Build plan is capped, not unlimited. Current documented allowances include
1,000 agent session minutes/month, 5 concurrent agent sessions, 5,000 WebRTC participant
minutes/month, and $2.50/month of LiveKit Inference credits. The allowance is shared across
projects and new requests fail after the free cap is reached. Recheck LiveKit's current usage
dashboard before inviting users or enabling public access.

## Privacy

The worker never writes audio or transcript content to application storage. `record=False`
disables LiveKit Agent Insights uploads for the session. LiveKit Inference currently documents
zero data retention by default. Recheck the LiveKit terms, model availability, and data region
before public launch. Do not enable session recording without a separate, explicit consent flow.
