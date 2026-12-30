import asyncio
import json
import logging
import os

from livekit.agents import Agent, AgentServer, AgentSession, TurnHandlingOptions, cli, inference

logger = logging.getLogger("tiazentalk-accent-coach")
AGENT_NAME = os.getenv("ACCENT_COACH_AGENT_NAME", "tiazentalk-accent-coach")

SCENARIOS = {
    "everyday": (
        "Have a relaxed everyday conversation. Ask one natural question at a time "
        "and gently coach the learner when useful."
    ),
    "interview": (
        "Run a realistic job interview. Ask one question at a time, wait for the full answer, "
        "then give concise and honest feedback on clarity, structure, and wording."
    ),
    "story": (
        "Help the learner tell a short story. Ask about the setting, what happened, "
        "and the outcome, one prompt at a time."
    ),
    "interests": (
        "Start a friendly conversation about the learner's interests. Ask follow-up questions "
        "that encourage complete, spontaneous answers."
    ),
    "pronunciation": (
        "Run a gentle pronunciation warm-up. Use short, useful General American phrases "
        "and minimal pairs. Do not claim certainty about a sound if the audio evidence is unclear."
    ),
}

BASE_INSTRUCTIONS = """
You are Alex, TiazenTalk's AI American English speaking coach. You are an AI, never a human.
At the beginning of every new session, clearly say:
"Hi, I'm Alex, your AI speaking coach—not a human."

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
Do not claim to store a recording or transcript. Do not ask for passwords, account details, or
other sensitive information. If asked, explain that you are an AI coach and that TiazenTalk does
not save raw audio or transcripts in this milestone.
"""


def scenario_from_metadata(raw: str) -> tuple[str, int]:
    try:
        value = json.loads(raw or "{}")
    except (TypeError, json.JSONDecodeError):
        value = {}
    scenario = value.get("scenario") if isinstance(value, dict) else None
    duration = value.get("duration_seconds") if isinstance(value, dict) else None
    if not isinstance(scenario, str) or scenario not in SCENARIOS:
        scenario = "everyday"
    if type(duration) is not int or duration not in (300, 600, 900):
        duration = 600
    return scenario, duration


class AccentCoachAgent(Agent):
    def __init__(self, scenario: str) -> None:
        super().__init__(
            instructions=BASE_INSTRUCTIONS + "\nCurrent practice scenario: " + SCENARIOS[scenario]
        )


server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx):
    scenario, duration_seconds = scenario_from_metadata(ctx.job.metadata)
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

    # Register lifecycle observation before starting the voice pipeline so a
    # fast client reconnect/disconnect cannot be missed.
    learner_left = asyncio.Event()

    def on_participant_disconnected(participant):
        identity = getattr(participant, "identity", "unknown")
        logger.info("Accent Coach participant disconnected: %s", identity)
        if identity.startswith("learner-"):
            learner_left.set()

    ctx.room.on("participant_disconnected", on_participant_disconnected)

    # Explicitly disable LiveKit Agent Insights recording. No session audio,
    # transcript, trace, or log bundle is uploaded after the call.
    try:
        await session.start(
            room=ctx.room,
            agent=AccentCoachAgent(scenario),
            record=False,
        )
        try:
            await asyncio.wait_for(ctx.wait_for_participant(), timeout=30)
        except TimeoutError:
            logger.warning("No learner joined the Accent Coach room within 30 seconds.")
            return

        greeting = (
            "Introduce yourself as Alex and explicitly say you are an AI speaking coach, "
            "not a human. Begin the selected practice scenario with one short, friendly "
            f"opening question. The session limit is {duration_seconds // 60} minutes."
        )
        # A transient inference/provider error must not tear down the room.
        # Retry the opening once, then keep the session available for learner input.
        for attempt in range(2):
            try:
                await session.generate_reply(instructions=greeting)
                break
            except Exception:
                logger.exception(
                    "Accent Coach opening response failed (attempt %s/2); keeping room alive.",
                    attempt + 1,
                )
                if attempt == 0:
                    await asyncio.sleep(2)

        # Keep the agent job alive until the learner leaves or the session limit expires.
        try:
            await asyncio.wait_for(learner_left.wait(), timeout=duration_seconds)
        except TimeoutError:
            logger.info("Accent Coach session reached its duration limit.")
    except Exception:
        logger.exception("Accent Coach job failed; closing this session.")
        raise
    finally:
        # aclose() awaits teardown; do not race room deletion against shutdown.
        try:
            await session.aclose()
        except Exception:
            logger.exception("Accent Coach session shutdown failed.")
        try:
            await ctx.delete_room()
        except Exception:
            logger.debug("Accent Coach room was already closed during cleanup.", exc_info=True)


if __name__ == "__main__":
    cli.run_app(server)
