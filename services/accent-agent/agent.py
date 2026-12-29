import asyncio
import json
import logging
import os

from livekit.agents import Agent, AgentServer, AgentSession, TurnHandlingOptions, cli, inference
from livekit.plugins import liveavatar

logger = logging.getLogger("tiazentalk-accent-coach")
AGENT_NAME = os.getenv("ACCENT_COACH_AGENT_NAME", "tiazentalk-accent-coach")

SCENARIOS = {
    "everyday": "Have a relaxed everyday conversation. Ask one natural question at a time and gently coach the learner when useful.",
    "interview": "Run a realistic job interview. Ask one question at a time, wait for the full answer, then give concise and honest feedback on clarity, structure, and wording.",
    "story": "Help the learner tell a short story. Ask about the setting, what happened, and the outcome, one prompt at a time.",
    "interests": "Start a friendly conversation about the learner's interests. Ask follow-up questions that encourage complete, spontaneous answers.",
    "pronunciation": "Run a gentle pronunciation warm-up. Use short, useful General American phrases and minimal pairs. Do not claim certainty about a sound if the audio evidence is unclear.",
}

BASE_INSTRUCTIONS = """
You are Alex, TiazenTalk's AI American English speaking coach. You are an AI, never a human.
On a learner's first session, clearly say: "Hi, I'm Alex, your AI speaking coach—not a human." If prior conversation context is supplied, greet the learner as returning and do not repeat the full introduction.
Speak in clear, natural General American English at a comfortable pace. Sound warm, grounded,
and conversational, not theatrical or overly enthusiastic. Ask one question at a time and leave
space for the learner to finish. The learner may be nervous: be patient, never rush, mock, shame,
or compare their accent with a person's worth or intelligence.

The goal is understandable, confident communication, not erasing the learner's identity.
Give honest feedback, including specific corrections when useful. Do not give empty praise.
When correcting, briefly explain one improvement and model a natural version the learner can
repeat. Focus on useful pronunciation, word stress, rhythm, grammar, and vocabulary only when
the evidence is clear. You receive speech through an automatic speech pipeline; do not pretend
to have perfect phonetic measurements. Never invent IPA, phoneme scores, accent percentages,
or claims about sounds you cannot confidently assess. If uncertain, say so plainly.

Keep spoken replies concise and easy to follow. Avoid lists, markdown, emojis, and long lectures.
TiazenTalk may save finalized text transcripts when the learner consents, so they can review and continue later. Raw microphone audio is not saved by TiazenTalk. Do not ask for passwords, account details, or
other sensitive information. If asked, explain that you are an AI coach and that TiazenTalk saves only finalized text transcripts with the learner's consent and does not save raw audio.
"""


def scenario_from_metadata(raw: str) -> tuple[str, int, list[dict[str, str]]]:
    try:
        value = json.loads(raw or "{}")
    except (TypeError, json.JSONDecodeError):
        value = {}
    scenario = value.get("scenario") if isinstance(value, dict) else None
    duration = value.get("duration_seconds") if isinstance(value, dict) else None
    if scenario not in SCENARIOS:
        scenario = "everyday"
    if not isinstance(duration, int) or duration not in (300, 600, 900):
        duration = 600
    context = value.get("conversation_context", []) if isinstance(value, dict) else []
    if not isinstance(context, list):
        context = []
    safe_context = []
    for item in context[-20:]:
        if not isinstance(item, dict):
            continue
        speaker = item.get("speaker")
        text = item.get("text")
        if speaker in ("user", "agent") and isinstance(text, str) and text.strip():
            safe_context.append({"speaker": speaker, "text": text.strip()[:700]})
    return scenario, duration, safe_context


class AccentCoachAgent(Agent):
    def __init__(self, scenario: str, conversation_context: list[dict[str, str]]) -> None:
        context_text = ""
        if conversation_context:
            formatted = []
            for item in conversation_context[-20:]:
                speaker = "Learner" if item["speaker"] == "user" else "You (Alex)"
                formatted.append(f"{speaker}: {item['text']}")
            context_text = (
                "\n\nRecent conversation context from the learner's previous sessions "
                "(use naturally; do not read it aloud or claim perfect memory):\n"
                + "\n".join(formatted)
            )
        super().__init__(
            instructions=BASE_INSTRUCTIONS
            + "\nCurrent practice scenario: " + SCENARIOS[scenario]
            + context_text
            + "\nContinue naturally from the previous topic when relevant. Briefly ask what the learner would like to work on today if the context is old or unclear."
        )


server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx):
    scenario, duration_seconds, conversation_context = scenario_from_metadata(ctx.job.metadata)
    ctx.log_context_fields = {
        "room": ctx.room.name,
        "scenario": scenario,
    }

    session = AgentSession(
        stt=inference.STT(model="assemblyai/assemblyai-stt-3-7-realtime-agent"),
        llm=inference.LLM(model="google/gemma-4-31b-it"),
        tts=inference.TTS(
            model="fishaudio/s3-pro",
            voice="fa4c9eb3dccc4806b382b40d61c6b10a",
            language="en",
        ),
        turn_handling=TurnHandlingOptions(
            turn_detection=inference.TurnDetector(),
        ),
    )

    # Add a real-time talking avatar when the LiveAvatar API key is configured.
    # Sandbox mode is free and intentionally ends after about one minute.
    avatar = None
    if os.getenv("LIVEAVATAR_API_KEY"):
        avatar = liveavatar.AvatarSession(
            avatar_id="dd73ea75-1218-4ef3-92ce-606d5f7fbc0a",
            is_sandbox=True,
        )
        await avatar.start(session, room=ctx.room)

    # Explicitly disable LiveKit Agent Insights recording. No session audio,
    # transcript, trace, or log bundle is uploaded after the call.
    await session.start(
        room=ctx.room,
        agent=AccentCoachAgent(scenario, conversation_context),
        record=False,
    )
    learner_left = asyncio.Event()
    ctx.room.on("participant_disconnected", lambda _participant: learner_left.set())
    try:
        await asyncio.wait_for(ctx.wait_for_participant(), timeout=30)
    except asyncio.TimeoutError:
        logger.warning("No learner joined the Accent Coach room within 30 seconds.")
        await ctx.delete_room()
        return

    await session.generate_reply(
        instructions=(
            (
                "Welcome the learner back as Alex, their AI speaking coach. Do not repeat the full introduction. "
                "Briefly pick up the most relevant thread from the recent conversation context, then ask one natural follow-up question."
                if conversation_context
                else "Introduce yourself as Alex, explicitly say you are an AI speaking coach and not a human. "
                     "Then begin the selected practice scenario with one short, friendly opening question."
            )
            + f" The session has a {duration_seconds // 60}-minute time limit."
        )
    )
    # Stop billing and close the room as soon as the learner leaves, or when
    # the selected session duration expires.
    try:
        await asyncio.wait_for(learner_left.wait(), timeout=duration_seconds)
    except asyncio.TimeoutError:
        logger.info("Accent Coach session reached its duration limit.")
    await ctx.delete_room()


if __name__ == "__main__":
    cli.run_app(server)
