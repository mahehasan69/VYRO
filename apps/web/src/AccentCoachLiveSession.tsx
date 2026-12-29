import { useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";

type Props = { scenario: string; duration: string };
type SessionState = "idle" | "connecting" | "connected" | "ending" | "error";

const scenarioIds: Record<string, string> = {
  "Everyday conversation": "everyday",
  "Job interview": "interview",
  "Tell a story": "story",
  "Speak about your interests": "interests",
  "Pronunciation warm-up": "pronunciation",
};

export function AccentCoachLiveSession({ scenario, duration }: Props) {
  const [consent, setConsent] = useState(false);
  const [state, setState] = useState<SessionState>("idle");
  const [message, setMessage] = useState("Alex is an AI coach. Your microphone is used only during a session you start.");
  const [elapsed, setElapsed] = useState(0);
  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    roomRef.current?.disconnect();
  }, []);

  const endSession = async () => {
    setState("ending");
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    roomRef.current?.disconnect();
    roomRef.current = null;
    setState("idle");
    setMessage("Session ended. Your microphone is no longer being shared with the room.");
  };

  const startSession = async () => {
    if (!consent || state === "connecting" || state === "connected") return;
    setState("connecting");
    setMessage("Creating your private coaching room…");
    try {
      const api = import.meta.env.VITE_TiazenTalk_API_URL || import.meta.env.VITE_VYRO_API_URL || "";
      const response = await fetch(api + "/v1/accent-coach/sessions", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          consent: true,
          scenario: scenarioIds[scenario] ?? "everyday",
          durationMinutes: Number.parseInt(duration, 10) || 10,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error?.message || "Could not create the coaching session.");
      if (typeof payload.serverUrl !== "string" || typeof payload.participantToken !== "string") {
        throw new Error("The voice service returned an invalid session response.");
      }

      const room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio && audioRef.current) {
          const element = track.attach();
          element.autoplay = true;
          audioRef.current.appendChild(element);
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((element) => element.remove()));
      room.on(RoomEvent.Disconnected, () => {
        if (roomRef.current === room) {
          roomRef.current = null;
          if (timerRef.current !== null) window.clearInterval(timerRef.current);
          timerRef.current = null;
          setState("idle");
          setMessage("The session disconnected. You can start a new practice session.");
        }
      });
      await room.connect(payload.serverUrl, payload.participantToken);
      await room.localParticipant.setMicrophoneEnabled(true);
      setElapsed(0);
      timerRef.current = window.setInterval(() => setElapsed((value) => value + 1), 1000);
      setState("connected");
      setMessage("Connected to your private room. Alex is joining now. Say hello when the coach is ready.");
    } catch (error) {
      roomRef.current?.disconnect();
      roomRef.current = null;
      setState("error");
      setMessage(error instanceof Error ? error.message : "The voice session could not start.");
    }
  };

  const clock = Math.floor(elapsed / 60).toString().padStart(2, "0") + ":" + (elapsed % 60).toString().padStart(2, "0");

  return <div className="accent-live-session">
    <label className="accent-consent">
      <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} disabled={state === "connected" || state === "connecting"} />
      <span>I understand Alex is an AI agent and agree to share my live microphone audio with the voice service for this session. Audio is not stored by TiazenTalk by default.</span>
    </label>
    <div className="accent-live-status" role="status">
      <span className={"accent-live-indicator accent-live-" + state} />
      <span>{message}</span>
      {state === "connected" && <b>{clock}</b>}
    </div>
    <div className="accent-session-actions">
      {state === "connected" ? (
        <button type="button" className="primary-button" onClick={() => void endSession()}>End session</button>
      ) : (
        <button type="button" className="primary-button" onClick={() => void startSession()} disabled={!consent || state === "connecting" || state === "ending"}>
          {state === "connecting" ? "Connecting…" : state === "ending" ? "Ending…" : state === "error" ? "Try again" : "Start live session"}
        </button>
      )}
    </div>
    <div ref={audioRef} className="accent-live-audio" aria-hidden="true" />
  </div>;
}
