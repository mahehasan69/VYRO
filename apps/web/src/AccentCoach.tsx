import { useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";
import AlexAvatar from "./AlexAvatar";

type MicState = "idle" | "checking" | "ready" | "denied" | "unsupported";
type Availability = "checking" | "available" | "unavailable";
type SessionState = "idle" | "starting" | "connecting" | "waiting" | "live" | "ending" | "error";
type Scenario = "everyday" | "interview" | "story" | "interests" | "pronunciation";
type CaptionLine = { id: string; speaker: "you" | "alex"; text: string; final: boolean };
type SessionResponse = {
  ok: true;
  session: { id: string; scenario: Scenario; durationSeconds: number; expiresAt: string };
  connection: { url: string; token: string; tokenExpiresIn: number };
};
const API = import.meta.env.VITE_TiazenTalk_API_URL || import.meta.env.VITE_VYRO_API_URL || "";
const CONSENT_VERSION = "accent-coach-consent-v1";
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
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [agentAudioElement, setAgentAudioElement] = useState<HTMLAudioElement | null>(null);
  const [captions, setCaptions] = useState<CaptionLine[]>([]);
  const [sessionId, setSessionId] = useState("");
  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(API + "/v1/accent-coach/status", { credentials: "include", headers: { Accept: "application/json" } })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data?.error?.message || "Could not check voice service.");
        if (!cancelled) setAvailability(data.available === true ? "available" : "unavailable");
      })
      .catch(() => { if (!cancelled) setAvailability("unavailable"); });
    return () => { cancelled = true; };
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
    setCaptions([]);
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
      room.on(RoomEvent.TrackSubscribed, (track, _publication, _participant) => {
        if (track.kind === Track.Kind.Audio && audioContainerRef.current) {
          const element = track.attach();
          element.autoplay = true;
          element.setAttribute("playsinline", "true");
          audioContainerRef.current.appendChild(element);
          if (element instanceof HTMLAudioElement) setAgentAudioElement(element);
          setSessionState("live");
          setSessionMessage("Alex is connected. Start speaking whenever you're ready.");
        }
      });
      room.on(RoomEvent.ActiveSpeakersChanged, speakers => {
        setAgentSpeaking(speakers.some(participant => participant.identity !== room.localParticipant.identity));
      });
      room.registerTextStreamHandler("lk.transcription", async (reader, participantInfo) => {
        try {
          const transcriptText = (await reader.readAll()).trim();
          const attributes = reader.info.attributes ?? {};
          if (!transcriptText || !attributes["lk.transcribed_track_id"]) return;
          const id = attributes["lk.segment_id"] || `${participantInfo.identity}-${Date.now()}`;
          const speaker = participantInfo.identity === room.localParticipant.identity ? "you" : "alex";
          const final = attributes["lk.transcription_final"] === "true";
          setCaptions(previous => {
            const next = [...previous];
            const existing = next.findIndex(line => line.id === id);
            const line: CaptionLine = { id, speaker, text: transcriptText, final };
            if (existing >= 0) next[existing] = line;
            else next.push(line);
            return next.slice(-8);
          });
        } catch (error) {
          console.warn("Accent Coach caption stream could not be read.", error);
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, track => {
        track.detach().forEach(element => element.remove());
        if (track.kind === Track.Kind.Audio) {
          setAgentAudioElement(null);
          setAgentSpeaking(false);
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
        setAgentAudioElement(null);
        setAgentSpeaking(false);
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
    setAgentAudioElement(null);
    setAgentSpeaking(false);
    if (audioContainerRef.current) audioContainerRef.current.replaceChildren();
    if (id) {
      await fetch(API + "/v1/accent-coach/sessions/" + id + "/end", {
        method: "POST", credentials: "include",
      }).catch(() => undefined);
    }
    setSessionId("");
    setSessionState("idle");
    setSessionMessage("Session ended. Your raw audio and transcript are not saved by TiazenTalk.");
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

  return <section className="section-page accent-coach-page">
    <div className="accent-coach-hero">
      <div className="accent-coach-copy">
        <span className="eyebrow">TIAZENTALK LEARNING STUDIO</span>
        <h2>Find your <em>American voice.</em></h2>
        <p>Practice real conversations, build speaking confidence, and get clear feedback on the sounds and habits you can improve.</p>
        <div className="accent-coach-pills"><span>General American</span><span>Voice practice</span><span>Honest feedback</span></div>
      </div>
      <div className="accent-coach-agent" aria-label="Alex, the 3D AI speaking coach">
        <AlexAvatar
          isSpeaking={agentSpeaking}
          isListening={sessionState === "live" && microphoneEnabled && !agentSpeaking}
          audioElement={agentAudioElement}
        />
        <span className="accent-ai-disclosure">AI agent · Not a human</span>
      </div>
    </div>

    <div className="accent-coach-grid">
      <section className="accent-session-card">
        <div className="accent-card-heading"><div><span className="eyebrow">LIVE CONVERSATION</span><h3>Talk with Alex</h3></div></div>
                <div className="accent-session-layout">
          <div className="accent-session-setup">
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
          <span>I agree to send my microphone audio to the live voice service so Alex can respond. TiazenTalk does not save raw audio or transcripts in this milestone. The voice provider processes audio under its own terms.</span>
        </label>
          </div>
          <div className="accent-session-live">
        <div className="accent-live-status" role="status">
          <span className={"accent-live-dot "+(sessionActive ? "active" : "")}/>
          <span><b>{sessionState === "live" ? "Voice session active" : sessionState === "waiting" ? "Waiting for Alex" : sessionState === "connecting" ? "Connecting" : sessionState === "starting" ? "Starting session" : sessionState === "ending" ? "Ending session" : availability === "checking" ? "Checking voice service" : availability === "available" ? "Voice service ready" : "Live voice not configured"}</b><small>{sessionMessage}</small></span>
        </div>
        {!sessionActive ? <button type="button" className="primary-button accent-start-button" onClick={() => void startSession()} disabled={availability !== "available" || !consentAccepted || sessionState === "starting"}>{sessionState === "starting" ? "Starting…" : "Start live session"}</button> : <div className="accent-session-actions">
          <button type="button" className="outline-button" onClick={() => void toggleMicrophone()} disabled={!roomRef.current || sessionState === "ending"}>{microphoneEnabled ? "Mute microphone" : "Unmute microphone"}</button>
          <button type="button" className="primary-button" onClick={() => void endSession()} disabled={sessionState === "ending"}>End session</button>
        </div>}
        <div ref={audioContainerRef} className="accent-audio-container" aria-label="Alex's voice audio"/>
        <section className="accent-captions" aria-label="Live conversation captions" aria-live="polite">
          <div className="accent-captions-heading"><b>Live captions</b><span>Temporary · not saved</span></div>
          {captions.length === 0 ? <p className="accent-captions-empty">{sessionState === "live" ? "Captions will appear here when the voice service sends them." : "Start a session to see live captions here."}</p> : <ol>
            {captions.map(line => <li key={line.id} className={"accent-caption-line accent-caption-"+line.speaker}>
              <span>{line.speaker === "you" ? "You" : "Alex"}</span><p>{line.text}</p>
            </li>)}
          </ol>}
        </section>
        <p className="accent-session-note">Selected: {practice} · {duration}. Captions stay in this session only and are cleared when it ends.</p>
          </div>
        </div>
      </section>

    </div>

  </section>;
}
