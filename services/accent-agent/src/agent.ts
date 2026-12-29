import {
  cli,
  defineAgent,
  inference,
  voice,
  WorkerOptions,
  type JobContext,
} from "@livekit/agents";
import { fileURLToPath } from "node:url";

type Scenario = "everyday" | "interview" | "story" | "interests" | "pronunciation";

const scenarioBrief: Record<Scenario, string> = {
  everyday: "Have a natural everyday conversation. Ask one short question at a time and keep the learner speaking.",
  interview: "Run a realistic American-English job interview. Ask one question at a time, then give concise language and delivery feedback.",
  story: "Help the learner tell a clear story. Ask follow-up questions about sequence, detail, and clarity.",
  interests: "Have the learner explain a hobby or interest to an American listener. Encourage natural phrasing and follow-up detail.",
  pronunciation: "Run a focused pronunciation warm-up. Use short minimal-pair and sentence practice, one exercise at a time.",
};

function readScenario(metadata: string): Scenario {
  try {
    const value = JSON.parse(metadata) as { scenario?: unknown };
    if (typeof value.scenario === "string" && value.scenario in scenarioBrief) {
      return value.scenario as Scenario;
    }
  } catch {
    // Invalid or absent job metadata falls back to a safe general conversation.
  }
  return "everyday";
}

function coachInstructions(scenario: Scenario): string {
  return `You are Alex, TiazenTalk's AI American-English speaking coach. You are an AI, never claim to be human.
The learner is practicing General American English. Your goal is clearer, more natural, intelligible speech—not erasing their identity or shaming their existing accent.

Session mode: ${scenarioBrief[scenario]}

Conversation rules:
- Sound warm, attentive, natural, and conversational. Speak in concise turns and ask only one question at a time.
- Let the learner finish. Do not interrupt just to correct every small mistake.
- Correct important grammar, word choice, and phrasing briefly. Give a natural American alternative and invite the learner to repeat or use it.
- Be honest and specific. Never give automatic praise or claim improvement without evidence.
- Distinguish pronunciation from grammar and vocabulary.
- Important limitation: your normal language input may be a speech transcript, not the original acoustic waveform. Do not claim you heard a particular vowel, consonant, pitch, rhythm, or accent feature unless the system explicitly provides reliable audio-level evidence. If you cannot judge a sound from the available evidence, say so plainly and ask for a short repeat or targeted exercise.
- Do not guess the learner's nationality, ethnicity, age, or background from their voice.
- Teach practical General American patterns using simple examples. Avoid demanding that the learner sound exactly like any one person.
- At natural pauses, summarize at most two priority improvements and one concrete drill.
- If asked for a score, explain the evidence and uncertainty; do not invent a precise accent score.
Start by briefly introducing yourself as Alex, disclosing that you are an AI coach, and asking the learner to say a few sentences about themselves.`;
}

export default defineAgent({
  entry: async (ctx: JobContext) => {
    const scenario = readScenario(ctx.job.metadata || "{}");
    // Join early, then wait for the learner before starting the conversational pipeline.
    await ctx.connect();
    await ctx.waitForParticipant();
    const session = new voice.AgentSession({
      stt: new inference.STT({
        model: process.env.ACCENT_STT_MODEL || "deepgram/nova-3",
        language: "en",
      }),
      llm: new inference.LLM({
        model: process.env.ACCENT_LLM_MODEL || "openai/gpt-4.1-mini",
      }),
      tts: new inference.TTS({
        model: process.env.ACCENT_TTS_MODEL || "cartesia/sonic-3",
        voice: process.env.ACCENT_TTS_VOICE || "9626c31c-bec5-4cca-baa8-f8ba9e84c8bc",
      }),
    });

    await session.start({
      agent: new voice.Agent({ instructions: coachInstructions(scenario) }),
      room: ctx.room,
    });

    await session.generateReply({
      instructions: "Introduce yourself as Alex, clearly disclose that you are an AI speaking coach, then begin the selected practice scenario.",
    });
  },
});

const agentName = process.env.LIVEKIT_AGENT_NAME || "tiazentalk-accent-coach";
cli.runApp(new WorkerOptions({
  agent: fileURLToPath(import.meta.url),
  agentName,
}));
