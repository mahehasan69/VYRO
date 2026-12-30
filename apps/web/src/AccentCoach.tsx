import { useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";
import AlexAvatar from "./AlexAvatar";

type TranscriptMessage = { id: string; speaker: "user" | "agent"; text: string; createdAt: string };
type MicState = "idle" | "checking" | "ready" | "denied" | "unsupported";
type Availability = "checking" | "available" | "unavailable";
type SessionState = "idle" | "starting" | "connecting" | "waiting" | "live" | "ending" | "error";
type Scenario = "everyday" | "interview" | "story" | "interests" | "pronunciation";
type SessionResponse = {
  ok: true;
  session: { id: string; scenario: Scenario; durationSeconds: number; expiresAt: string };
  connection: { url: string; token: string; tokenExpiresIn: number };
};
const API = import.meta.env.VITE_TiazenTalk_API_URL || import.meta.env.VITE_VYRO_API_URL || "";
const CONSENT_VERSION = "accent-coach-consent-v2";
const scenarioIds: Record<string, Scenario> = {
  "Everyday conversation": "everyday",
  "Job interview": "interview",
  "Tell a story": "story",
  "Speak about your interests": "interests",
  "Pronunciation warm-up": "pronunciation",
};
const durationSeconds: Record<string, number> = { "5 minutes": 300, "10 minutes": 600, "15 minutes": 900 };

function MicIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8.5 21.5h7"/></svg>;
}
export function AccentCoachPage() {
  const [micState, setMicState] = useState<MicState>("idle");
  const [practice, setPractice] = useState("Everyday conversation");
  const [duration, setDuration] = useState("10 minutes");
  const [availability, setAvailability] = useState<Availability>("checking");
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [sessionState, setSessionState] = useState<SessionState>("idle");
  const [sessionMessage, setSessionMessage] = useState("Your live coach is not connected.");
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [sessionId, setSessionId] = useState("");
  const [diagnostics, setDiagnostics] = useState("Diagnostics have not run yet.");
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false);
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false);
  const [transcriptMessages, setTranscriptMessages] = useState<TranscriptMessage[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyMessage, setHistoryMessage] = useState("Your conversation history will appear here.");
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [agentAudioElement, setAgentAudioElement] = useState<HTMLAudioElement | null>(null);
  const [liveAgentCaption, setLiveAgentCaption] = useState("");
  const [chatInput, setChatInput] = useState("");
  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);

  const loadTranscriptHistory = async () => {
    setHistoryBusy(true);
    try {
      const response = await fetch(API + "/v1/accent-coach/history?limit=100", { credentials: "include", headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error("History is not available right now.");
      const data = await response.json() as { messages?: Array<{ id: string; speaker: "user" | "agent"; text: string; createdAt: string }> };
      setTranscriptMessages((data.messages ?? []).map(item => ({ id: item.id, speaker: item.speaker, text: item.text, createdAt: item.createdAt })));
      setHistoryMessage((data.messages ?? []).length ? "Your saved conversations" : "No saved conversations yet. Start speaking with Alex.");
    } catch {
      setHistoryMessage("Could not load saved history. Your live conversation can still continue.");
    } finally { setHistoryBusy(false); }
  };

  const sendChatMessage = async () => {
    const room = roomRef.current;
    const text = chatInput.trim();
    if (!room || !text || sessionState !== "live") return;
    setChatInput("");
    const message: TranscriptMessage = {
      id: crypto.randomUUID(),
      speaker: "user",
      text: text.slice(0, 4000),
      createdAt: new Date().toISOString(),
    };
    setTranscriptMessages(previous => [...previous, message]);
    try {
      await room.localParticipant.sendText(message.text, { topic: "lk.chat" });
      if (sessionId) {
        void fetch(API + "/v1/accent-coach/sessions/" + sessionId + "/transcript", {
          method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ messages: [{ id: message.id, speaker: message.speaker, text: message.text }] }),
        }).catch(() => undefined);
      }
    } catch {
      setHistoryMessage("Your text could not be sent. Please try again.");
      setTranscriptMessages(previous => previous.filter(item => item.id !== message.id));
      setChatInput(text);
    }
  };

  const clearTranscriptHistory = async () => {
    if (!window.confirm("Delete all saved Accent Coach transcripts from your account?")) return;
    setHistoryBusy(true);
    try {
      const response = await fetch(API + "/v1/accent-coach/history", { method: "DELETE", credentials: "include" });
      if (!response.ok) throw new Error("Could not delete transcript history.");
      setTranscriptMessages([]);
      setHistoryMessage("Your saved transcript history has been cleared.");
    } catch { setHistoryMessage("Could not clear history. Please try again."); }
    finally { setHistoryBusy(false); }
  };

  const runDiagnostics = async () => {
    setDiagnosticsBusy(true);
    setDiagnosticsCopied(false);
    const endpoint = API + "/v1/accent-coach/status";
    const lines = [
      "TiazenTalk Accent Coach diagnostics",
      "Time: " + new Date().toISOString(),
      "Page origin: " + window.location.origin,
      "API base configured: " + (API ? "yes" : "no (same-origin fallback)"),
      "API endpoint: " + (API ? API.replace(/\/$/, "") : window.location.origin) + "/v1/accent-coach/status",
      "Credentials: included (browser session cookie)",
    ];
    try {
      const response = await fetch(endpoint, {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      const raw = await response.text();
      let data: { available?: boolean; reason?: string; error?: { code?: string; message?: string } } = {};
      try { data = raw ? JSON.parse(raw) as typeof data : {}; } catch { data = {}; }
      lines.push("Network request: reached server");
      lines.push("HTTP status: " + response.status + " " + response.statusText);
      lines.push("API available: " + (data?.available === true ? "yes" : data?.available === false ? "no" : "unknown"));
      if (data?.reason) lines.push("API reason: " + String(data.reason));
      if (data?.error?.code) lines.push("API error code: " + String(data.error.code));
      if (data?.error?.message) lines.push("API error message: " + String(data.error.message));
      if (!response.ok && !data?.error?.message) lines.push("Response preview: " + raw.slice(0, 500));
      if (response.ok) setAvailability(data?.available === true ? "available" : "unavailable");
      else setAvailability("unavailable");
    } catch (error) {
      lines.push("Network request: failed before a readable HTTP response");
      lines.push("Error type: " + (error instanceof Error ? error.name : "Unknown"));
      lines.push("Error message: " + (error instanceof Error ? error.message : String(error)));
      lines.push("Likely causes: API URL/routing, CORS, DNS, TLS, or browser network blocking.");
      setAvailability("unavailable");
    } finally {
      setDiagnostics(lines.join("\\n"));
      setDiagnosticsBusy(false);
    }
  };

  useEffect(() => {
    void runDiagnostics();
    void loadTranscriptHistory();
  }, []);

  useEffect(() => () => {
    const room = roomRef.current;
    roomRef.current = null;
    if (room) void room.disconnect();
  }, []);

  const checkMicrophone = async () => {
    if (!navigator.mediaDevices?.getUserMedia) { setMicState("unsupported"); return; }
    setMicState("checking");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
      setMicState("ready");
    } catch { setMicState("denied"); }
  };

  const startSession = async () => {
    if (availability !== "available" || !consentAccepted || roomRef.current) return;
    setSessionState("starting");
    setSessionMessage("Creating your private practice room…");
    let createdSessionId = "";
    try {
      const response = await fetch(API + "/v1/accent-coach/sessions", {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          scenario: scenarioIds[practice],
          durationSeconds: durationSeconds[duration],
          consent: true,
          consentVersion: CONSENT_VERSION,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error?.message || "Could not start the voice session.");
      const session = data as SessionResponse;
      createdSessionId = session.session.id;
      setSessionId(createdSessionId);
      setSessionState("connecting");
      setSessionMessage("Connecting to Alex…");

      const room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      room.registerTextStreamHandler("lk.transcription", async (reader, participantInfo) => {
        let transcriptText = "";
        try {
          transcriptText = await reader.readAll();
        } catch {
          return;
        }
        const attributes = reader.info.attributes ?? {};
        const isTranscription = Boolean(attributes["lk.transcribed_track_id"]);
        const isFinal = attributes["lk.transcription_final"] === "true";
        if (!isTranscription || !isFinal || !transcriptText.trim()) return;
        const speaker = participantInfo.identity === room.localParticipant.identity ? "user" : "agent";
        let displayText = transcriptText.trim();
        try {
          const timed = JSON.parse(displayText) as { text?: unknown };
          if (typeof timed.text === "string" && timed.text.trim()) displayText = timed.text.trim();
        } catch { /* Older agent deployments publish plain text. */ }
        if (!displayText) return;
        if (speaker === "agent") setLiveAgentCaption(displayText.slice(0, 500));
        const message: TranscriptMessage = {
          id: crypto.randomUUID(),
          speaker,
          text: displayText.slice(0, 4000),
          createdAt: new Date().toISOString(),
        };
        setTranscriptMessages(previous => [...previous, message]);
        void fetch(API + "/v1/accent-coach/sessions/" + createdSessionId + "/transcript", {
          method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ messages: [{ id: message.id, speaker: message.speaker, text: message.text }] }),
        }).catch(() => undefined);
      });
      room.on(RoomEvent.ActiveSpeakersChanged, speakers => {
        setAgentSpeaking(speakers.some(participant => participant.identity !== room.localParticipant.identity));
      });
      room.on(RoomEvent.TrackSubscribed, (track, _publication, _participant) => {
        if (track.kind === Track.Kind.Audio && audioContainerRef.current) {
          const element = track.attach();
          element.autoplay = true;
          element.setAttribute("playsinline", "true");
          audioContainerRef.current.appendChild(element);
          setAgentAudioElement(element);
          setSessionState("live");
          setSessionMessage("Alex is connected. Start speaking whenever you're ready.");
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, track => {
        track.detach().forEach(element => element.remove());
        if (track.kind === Track.Kind.Audio) setAgentAudioElement(null);
        if (track.kind === Track.Kind.Audio) {
          setSessionState("waiting");
          setSessionMessage("Alex's audio was interrupted. Waiting for the coach to reconnect…");
        }
      });
      room.on(RoomEvent.ParticipantConnected, () => {
        setSessionState("waiting");
        setSessionMessage("Connected. Alex is joining the room…");
      });
      room.on(RoomEvent.Disconnected, () => {
        setMicrophoneEnabled(false);
        setAgentSpeaking(false);
        setLiveAgentCaption("");
        setAgentAudioElement(null);
        if (roomRef.current === room) {
          roomRef.current = null;
          if (createdSessionId) {
            void fetch(API + "/v1/accent-coach/sessions/" + createdSessionId + "/end", {
              method: "POST", credentials: "include",
            }).catch(() => undefined);
          }
          setSessionId("");
          setSessionState("error");
          setSessionMessage("The voice connection ended. You can start a new session.");
        }
      });
      await room.connect(session.connection.url, session.connection.token);
      setSessionState("waiting");
      setSessionMessage("Connected. Waiting for Alex to join…");
      await room.localParticipant.setMicrophoneEnabled(true);
      setMicrophoneEnabled(true);
    } catch (error) {
      const room = roomRef.current;
      roomRef.current = null;
      if (room) await room.disconnect().catch(() => undefined);
      if (audioContainerRef.current) audioContainerRef.current.replaceChildren();
      setAgentAudioElement(null);
      const failedSessionId = createdSessionId;
      if (failedSessionId) {
        void fetch(API + "/v1/accent-coach/sessions/" + failedSessionId + "/end", {
          method: "POST", credentials: "include",
        }).catch(() => undefined);
      }
      setSessionId("");
      setSessionState("error");
      setSessionMessage(error instanceof Error ? error.message : "The voice session could not start.");
    }
  };

  const endSession = async () => {
    const id = sessionId;
    const room = roomRef.current;
    roomRef.current = null;
    setSessionState("ending");
    setSessionMessage("Ending your practice session…");
    if (room) {
      try { await room.localParticipant.setMicrophoneEnabled(false); } catch { /* disconnect still stops local media */ }
      await room.disconnect();
    }
    setMicrophoneEnabled(false);
    setAgentSpeaking(false);
    setLiveAgentCaption("");
    setAgentAudioElement(null);
    if (audioContainerRef.current) audioContainerRef.current.replaceChildren();
    if (id) {
      await fetch(API + "/v1/accent-coach/sessions/" + id + "/end", {
        method: "POST", credentials: "include",
      }).catch(() => undefined);
    }
    setSessionId("");
    setSessionState("idle");
    setSessionMessage("Session ended. Your saved text transcript is available below; raw microphone audio is not saved by TiazenTalk.");
  };

  useEffect(() => {
    if (!sessionId) return;
    const timer = window.setTimeout(() => { void endSession(); }, durationSeconds[duration] * 1000);
    return () => window.clearTimeout(timer);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || sessionState === "live" || sessionState === "ending" || sessionState === "idle") return;
    const timer = window.setTimeout(async () => {
      await endSession();
      setSessionState("error");
      setSessionMessage("Alex did not join in time. Check the voice service and try again.");
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [sessionId, sessionState]);

  const toggleMicrophone = async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !microphoneEnabled;
    await room.localParticipant.setMicrophoneEnabled(next);
    setMicrophoneEnabled(next);
  };

  const micMessage: Record<MicState, string> = {
    idle: "Your microphone has not been checked yet.",
    checking: "Checking microphone permission…",
    ready: "Microphone permission works. This test does not record or upload audio.",
    denied: "Microphone access was blocked. Allow microphone access in your browser settings and try again.",
    unsupported: "This browser does not support microphone capture. Try a recent version of Chrome or Edge.",
  };
  const sessionActive = ["starting", "connecting", "waiting", "live", "ending"].includes(sessionState);
  const agentListening = sessionState === "live" && microphoneEnabled && !agentSpeaking;
  const learnerMessages = transcriptMessages.filter(message => message.speaker === "user");
  const learnerWordCount = learnerMessages.reduce((total, message) => {
    const words = message.text.trim().split(/\\s+/).filter(Boolean);
    return total + words.length;
  }, 0);
  const coachReplyCount = transcriptMessages.filter(message => message.speaker === "agent").length;

  return <section className="section-page accent-coach-page">
    <div className="accent-coach-hero">
      <div className="accent-coach-copy">
        <span className="eyebrow">TIAZENTALK LEARNING STUDIO</span>
        <h2>Find your <em>American voice.</em></h2>
        <p>Practice real conversations, build speaking confidence, and get clear feedback on the sounds and habits you can improve.</p>
        <div className="accent-coach-pills"><span>General American</span><span>Voice practice</span><span>Honest feedback</span></div>
      </div>
      <div className="accent-coach-agent accent-live-avatar" aria-label="Live 3D avatar of Alex, the AI speaking coach">
        <AlexAvatar isSpeaking={agentSpeaking} isListening={agentListening} audioElement={agentAudioElement}/>
        {agentSpeaking && liveAgentCaption && <p className="accent-live-caption" aria-live="polite">{liveAgentCaption}</p>}
        <div className="accent-agent-caption"><span className="accent-agent-online"/> Alex · AI speaking coach</div>
        <span className="accent-ai-disclosure">AI-generated avatar · Not a human</span>
      </div>
    </div>

    <div className="accent-coach-grid">
      <section className="accent-session-card">
        <div className="accent-card-heading"><div><span className="eyebrow">YOUR NEXT SESSION</span><h3>Start with a conversation</h3></div><span className="accent-step">02 / 03</span></div>
        <label className="accent-field">Practice scenario
          <select value={practice} onChange={event => setPractice(event.target.value)} disabled={sessionActive}>
            <option>Everyday conversation</option><option>Job interview</option><option>Tell a story</option><option>Speak about your interests</option><option>Pronunciation warm-up</option>
          </select>
        </label>
        <label className="accent-field">Session length
          <select value={duration} onChange={event => setDuration(event.target.value)} disabled={sessionActive}>
            <option>5 minutes</option><option>10 minutes</option><option>15 minutes</option>
          </select>
        </label>
        <div className={"accent-mic-status accent-mic-"+micState} role="status"><span className="accent-mic-icon"><MicIcon/></span><span><b>{micState === "ready" ? "Microphone permission ready" : micState === "checking" ? "Checking microphone" : "Microphone check"}</b><small>{micMessage[micState]}</small></span></div>
        <div className="accent-session-actions">
          <button type="button" className="outline-button" onClick={() => void checkMicrophone()} disabled={micState === "checking" || sessionActive}>{micState === "checking" ? "Checking…" : micState === "ready" ? "Check again" : "Test microphone"}</button>
        </div>
        <label className="accent-consent">
          <input type="checkbox" checked={consentAccepted} onChange={event => setConsentAccepted(event.target.checked)} disabled={sessionActive}/>
          <span>I agree to send my microphone audio to the live voice service so Alex can respond. TiazenTalk saves the text transcript to my account so I can review it and continue later. Raw microphone audio is not saved by TiazenTalk. I can clear saved transcripts at any time.</span>
        </label>
        <div className="accent-live-status" role="status">
          <span className={"accent-live-dot "+(sessionActive ? "active" : "")}/>
          <span><b>{sessionState === "live" ? "Voice session active" : sessionState === "waiting" ? "Waiting for Alex" : sessionState === "connecting" ? "Connecting" : sessionState === "starting" ? "Starting session" : sessionState === "ending" ? "Ending session" : availability === "checking" ? "Checking voice service" : availability === "available" ? "Voice service ready" : "Live voice not configured"}</b><small>{sessionMessage}</small></span>
        </div>
        {!sessionActive ? <button type="button" className="primary-button accent-start-button" onClick={() => void startSession()} disabled={availability !== "available" || !consentAccepted || sessionState === "starting"}>{sessionState === "starting" ? "Starting…" : "Start live session"}</button> : <div className="accent-session-actions">
          <button type="button" className="outline-button" onClick={() => void toggleMicrophone()} disabled={!roomRef.current || sessionState === "ending"}>{microphoneEnabled ? "Mute microphone" : "Unmute microphone"}</button>
          <button type="button" className="primary-button" onClick={() => void endSession()} disabled={sessionState === "ending"}>End session</button>
        </div>}
        <div ref={audioContainerRef} className="accent-audio-container" aria-label="Alex's voice audio"/>
        <section className="accent-transcript" aria-label="Live conversation transcript">
          <div className="accent-transcript-heading">
            <div><span className="eyebrow">LIVE CONVERSATION</span><h3>Chat with Alex</h3></div>
            <span className="accent-transcript-state">{sessionState === "live" ? (agentSpeaking ? "Alex is speaking" : "Listening") : historyBusy ? "Loading…" : "Transcript"}</span>
          </div>
          <p className="accent-transcript-note">{historyMessage}</p>
          <div className="accent-practice-insights" aria-label="Conversation activity, not a pronunciation score">
            <div><strong>{learnerWordCount.toLocaleString()}</strong><span>Learner words</span></div>
            <div><strong>{learnerMessages.length}</strong><span>Your turns</span></div>
            <div><strong>{coachReplyCount}</strong><span>Alex replies</span></div>
          </div>
          <div className="accent-transcript-list" aria-live="polite" aria-relevant="additions">
            {transcriptMessages.map(message => <article className={"accent-transcript-message " + (message.speaker === "user" ? "from-user" : "from-agent")} key={message.id}>
              <span className="accent-transcript-speaker">{message.speaker === "user" ? "You" : "Alex · AI"}</span>
              <p>{message.text}</p>
              <time>{new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
            </article>)}
            {!transcriptMessages.length && <div className="accent-transcript-empty">Your words and Alex's replies will appear here as the conversation happens.</div>}
          </div>
          <form className="accent-chat-compose" onSubmit={event => { event.preventDefault(); void sendChatMessage(); }}>
            <input value={chatInput} onChange={event => setChatInput(event.target.value)} placeholder={sessionState === "live" ? "Type a message to Alex…" : "Start a voice session to chat"} maxLength={4000} disabled={sessionState !== "live"} />
            <button type="submit" className="primary-button" disabled={sessionState !== "live" || !chatInput.trim()}>Send</button>
          </form>
          <div className="accent-transcript-actions">
            <button type="button" className="outline-button" onClick={() => void loadTranscriptHistory()} disabled={historyBusy}>Refresh history</button>
            <button type="button" className="outline-button" onClick={() => void clearTranscriptHistory()} disabled={historyBusy || !transcriptMessages.length}>Clear saved history</button>
          </div>
        </section>
        <p className="accent-session-note">Selected: {practice} · {duration}. The AI coach will identify itself as AI throughout the session.</p>
        <section className="accent-diagnostics" aria-label="API diagnostics">
          <button type="button" className="accent-diagnostics-toggle" onClick={() => setDiagnosticsOpen(value => !value)} aria-expanded={diagnosticsOpen}>
            <span>Diagnostics</span><span>{diagnosticsOpen ? "Hide −" : "Open + "}</span>
          </button>
          {diagnosticsOpen && <div className="accent-diagnostics-body">
            <p>Check whether this browser can reach the TiazenTalk API. The report excludes passwords, cookies, and access tokens.</p>
            <pre>{diagnostics}</pre>
            <div className="accent-session-actions">
              <button type="button" className="outline-button" onClick={() => void runDiagnostics()} disabled={diagnosticsBusy}>{diagnosticsBusy ? "Checking…" : "Run again"}</button>
              <button type="button" className="outline-button" onClick={() => {
                void navigator.clipboard.writeText(diagnostics).then(() => setDiagnosticsCopied(true)).catch(() => setDiagnosticsCopied(false));
              }}>{diagnosticsCopied ? "Copied" : "Copy report"}</button>
            </div>
          </div>}
        </section>
      </section>

    </div>

    <section className="accent-roadmap-card">
      <div><span className="eyebrow">COMING IN THE NEXT MILESTONES</span><h3>One coach. More ways to practice.</h3><p>Live voice transport is being integrated first. A synchronized avatar, evidence-based speech analysis, learning history, and authorized Zoom interviews will follow in separate tested stages.</p></div>
      <div className="accent-roadmap-tags"><span>Live voice agent</span><span>Animated avatar</span><span>Accent report</span><span>Zoom interviews</span></div>
    </section>
  </section>;
}
