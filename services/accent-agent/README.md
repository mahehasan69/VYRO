# TiazenTalk Accent Coach agent

This is the server-side LiveKit Agents worker for Alex. It is a separate Node.js service; it must not run inside the Cloudflare Worker or the browser.

## Requirements

- Node.js 22+
- A LiveKit Cloud project with agent deployment enabled
- LiveKit project credentials
- LiveKit Inference enabled for the project

## Environment

Required:

- `LIVEKIT_URL`
- `LIVEKIT_API_KEY`
- `LIVEKIT_API_SECRET`
- `LIVEKIT_AGENT_NAME` (must match the Cloudflare API variable exactly)

Optional model overrides:

- `ACCENT_STT_MODEL` (default `deepgram/nova-3`)
- `ACCENT_LLM_MODEL` (default `openai/gpt-4.1-mini`)
- `ACCENT_TTS_MODEL` (default `cartesia/sonic-3`)
- `ACCENT_TTS_VOICE` (default voice from the LiveKit Node.js starter example)

## Local development

```sh
npm install
npm run build
npm run dev
```

## Container

```sh
docker build -t tiazentalk-accent-agent .
docker run --env-file .env tiazentalk-accent-agent
```

Deploy this container as a LiveKit Agent using the LiveKit CLI/cloud deployment workflow. Set the deployment's dispatch name to the exact value of `LIVEKIT_AGENT_NAME`.

## Privacy and cost

The worker does not write audio, transcripts, prompts, or model outputs to local files or an application database. LiveKit Inference documents zero data retention for inference traffic by default. LiveKit observability/recording settings are separate and must remain disabled unless TiazenTalk later obtains explicit consent and publishes a retention policy.

LiveKit's Build plan currently includes a small amount of inference credit, not unlimited free usage. Check the LiveKit dashboard before enabling real sessions or allowing users to consume credits.

## Current coaching limitation

This first pipeline uses streaming speech-to-text, an LLM, and text-to-speech. It can coach conversation, grammar, vocabulary, and transcript-supported pronunciation issues. A transcript alone cannot reliably establish vowel quality, consonant articulation, intonation, or accent strength. Alex is instructed not to invent audio-level judgments. A dedicated acoustic assessment stage is a separate follow-up milestone.
