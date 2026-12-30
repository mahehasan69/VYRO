import { useCallback, useEffect, useRef, useState } from "react";

const CALLS_API = (import.meta.env.VITE_TIAZENTALK_CALLS_URL || "https://tiazentalk-calls.mahehassan69.workers.dev").replace(/\/$/, "");
type CallKind = "voice" | "video";
export type CallConfig = { kind: CallKind; participants: string[]; callId?: string; incoming?: boolean; callerName?: string };
export type CallRecord = { id: string; kind: CallKind; status: string; caller_username: string; caller_display_name: string };
type PeerMap = Map<string, RTCPeerConnection>;

type CallToneKind = "calling" | "ringback" | "incoming";
let callAudioContext: AudioContext | null = null;
let callToneTimer: number | null = null;
let callToneGeneration = 0;

function getCallAudioContext() {
  if (typeof window === "undefined") return null;
  try {
    if (!callAudioContext || callAudioContext.state === "closed") {
      const AudioContextClass = window.AudioContext;
      if (!AudioContextClass) return null;
      callAudioContext = new AudioContextClass();
    }
    return callAudioContext;
  } catch {
    return null;
  }
}

export function unlockCallAudio() {
  const context = getCallAudioContext();
  if (context?.state === "suspended") void context.resume().catch(() => {});
}

export function stopCallTone() {
  callToneGeneration++;
  if (callToneTimer !== null) window.clearInterval(callToneTimer);
  callToneTimer = null;
}

export function startCallTone(kind: CallToneKind) {
  stopCallTone();
  const context = getCallAudioContext();
  if (!context) return;
  const generation = callToneGeneration;
  // Messenger-like outgoing ringback: a clear, familiar dual-tone ring,
  // held for 2 seconds with a 4-second pause between rings.
  const period = kind === "ringback" ? 6000 : kind === "calling" ? 1800 : 2200;
  const duration = kind === "ringback" ? 2000 : kind === "calling" ? 520 : 1000;
  const playBurst = () => {
    if (generation !== callToneGeneration || context.state !== "running") return;
    const startAt = context.currentTime + 0.02;
    for (const frequency of (kind === "calling" ? [425] : [440, 480])) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = kind === "ringback" ? "sine" : "triangle";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(kind === "ringback" ? 0.16 : 0.18, startAt + 0.04);
      gain.gain.setValueAtTime(kind === "ringback" ? 0.16 : 0.18, startAt + duration / 1000 - 0.06);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration / 1000);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startAt);
      oscillator.stop(startAt + duration / 1000 + 0.02);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    }
  };
  const resumeAndPlay = () => {
    if (generation !== callToneGeneration || context.state === "closed") return;
    if (context.state === "running") {
      playBurst();
      return;
    }
    void context.resume().then(() => {
      if (generation === callToneGeneration && context.state === "running") playBurst();
    }).catch(() => {});
  };
  resumeAndPlay();
  // Mobile browsers can suspend Web Audio after tab/app focus changes.
  // Retry resume on each ring cycle instead of silently losing the ringtone.
  callToneTimer = window.setInterval(resumeAndPlay, period);
}

async function callRequest(path: string, token: string, body?: unknown) {
  const response = await fetch(CALLS_API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Accept: "application/json", Authorization: "Bearer " + token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || data?.message || "Calling service is unavailable.");
  return data;
}

export async function fetchIncomingCalls(token: string): Promise<CallRecord[]> {
  const data = await callRequest("/v1/calls/incoming", token);
  return Array.isArray(data.calls) ? data.calls as CallRecord[] : [];
}

export function IncomingCallBanner({ call, token, onAccept, onDismiss }: {
  call: CallRecord; token: string; onAccept: () => void; onDismiss: () => void;
}) {
  const [busy, setBusy] = useState(false);
  useEffect(() => { startCallTone("incoming"); return () => stopCallTone(); }, [call.id]);
  const respond = async (status: "accepted" | "declined") => {
    setBusy(true);
    try { await callRequest("/v1/calls/" + call.id + "/status", token, { status }); if (status === "accepted") onAccept(); else onDismiss(); }
    catch { onDismiss(); }
    finally { setBusy(false); }
  };
  return <aside className="call-incoming-banner" role="dialog" aria-label="Incoming call">
    <div className="call-incoming-avatar">{(call.caller_display_name || "T").slice(0, 1).toUpperCase()}</div>
    <div className="call-incoming-copy"><b>{call.caller_display_name}</b><small>@{call.caller_username} · Incoming {call.kind} call</small></div>
    <button type="button" className="call-decline" disabled={busy} onClick={() => void respond("declined")} aria-label="Decline call">✕</button>
    <button type="button" className="call-accept" disabled={busy} onClick={() => void respond("accepted")} aria-label="Accept call">↗</button>
  </aside>;
}

export function CallingPanel({ config, token, onClose, onError }: {
  config: CallConfig; token: string; onClose: () => void; onError: (message: string) => void;
}) {
  const [callId, setCallId] = useState(config.callId || "");
  const [status, setStatus] = useState(config.incoming ? "Connecting…" : "Starting call…");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(config.kind === "voice");
  const [speakerOn, setSpeakerOn] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const localRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<PeerMap>(new Map());
  const remoteNamesRef = useRef<Record<string, string>>({});
  const selfIdRef = useRef("");
  const startedRef = useRef(false);
  const endingRef = useRef(false);
  const callIdRef = useRef(callId);
  const tokenRef = useRef(token);
  const onCloseRef = useRef(onClose);
  const onErrorRef = useRef(onError);
  callIdRef.current = callId;
  tokenRef.current = token;
  onCloseRef.current = onClose;
  onErrorRef.current = onError;
  const isInitiator = !config.incoming;

  const send = useCallback((message: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }, []);

  const makePeer = useCallback((peerId: string, offer: boolean) => {
    const existing = peersRef.current.get(peerId);
    if (existing) return existing;
    const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    peersRef.current.set(peerId, peer);
    localRef.current?.getTracks().forEach(track => peer.addTrack(track, localRef.current!));
    peer.onicecandidate = event => { if (event.candidate) send({ type: "ice-candidate", to: peerId, candidate: event.candidate }); };
    peer.ontrack = event => {
      const stream = event.streams[0];
      if (stream) setRemoteStreams(current => ({ ...current, [peerId]: stream }));
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "connected") stopCallTone();
      if (peer.connectionState === "failed") setStatus("Connection failed — check your network or TURN availability.");
      else if (peer.connectionState === "connected") setStatus("Connected");
    };
    if (offer) void peer.createOffer().then(description => peer.setLocalDescription(description)).then(() => {
      if (peer.localDescription) send({ type: "offer", to: peerId, sdp: peer.localDescription });
    }).catch(() => setStatus("Could not create a secure media connection."));
    return peer;
  }, [send]);

  const finish = useCallback(async (notify = true) => {
    if (endingRef.current) return;
    endingRef.current = true;
    stopCallTone();
    const currentCallId = callIdRef.current;
    if (notify && currentCallId) {
      void callRequest("/v1/calls/" + currentCallId + "/status", tokenRef.current, { status: isInitiator ? "ended" : "left" }).catch(() => {});
    }
    socketRef.current?.close();
    socketRef.current = null;
    peersRef.current.forEach(peer => peer.close());
    peersRef.current.clear();
    localRef.current?.getTracks().forEach(track => track.stop());
    localRef.current = null;
    setLocalStream(null);
    onCloseRef.current();
  }, [send, isInitiator]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    let cancelled = false;
    const start = async () => {
      try {
        if (isInitiator) startCallTone("calling");
        let id = config.callId || "";
        if (!config.incoming) {
          const created = await callRequest("/v1/calls", token, { kind: config.kind, participants: config.participants });
          id = created.call.id;
          if (!cancelled) setCallId(id);
        }
        if (!id) throw new Error("Call session was not created.");
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: config.kind === "video" ? { facingMode: "user" } : false });
        if (cancelled) { stream.getTracks().forEach(track => track.stop()); return; }
        localRef.current = stream;
        setLocalStream(stream);
        setCameraOff(config.kind !== "video");
        const ticketData = await callRequest("/v1/calls/" + id + "/ticket", token, {});
        if (cancelled) return;
        const socketUrl = new URL(CALLS_API + "/v1/calls/" + id + "/signal");
        socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
        socketUrl.searchParams.set("ticket", ticketData.ticket);
        const socket = new WebSocket(socketUrl.toString());
        socketRef.current = socket;
        socket.onopen = () => { setStatus(config.incoming ? "Waiting for the caller…" : "Calling…"); if (isInitiator) startCallTone("calling"); };
        socket.onerror = () => setStatus("Signaling connection interrupted.");
        socket.onclose = () => { if (!endingRef.current) setStatus("Call connection closed."); };
        socket.onmessage = async event => {
          let message: Record<string, any>;
          try { message = JSON.parse(String(event.data)); } catch { return; }
          const peerId = String(message.from || message.userId || "");
          if (message.type === "peer-joined" && peerId && peerId !== "undefined") {
            stopCallTone();
            remoteNamesRef.current[peerId] = String(message.username || "Participant");
            if (selfIdRef.current && selfIdRef.current.localeCompare(peerId) < 0) makePeer(peerId, true);
          } else if (message.type === "offer" && peerId && message.sdp) {
            const peer = makePeer(peerId, false);
            await peer.setRemoteDescription(new RTCSessionDescription(message.sdp));
            const answer = await peer.createAnswer();
            await peer.setLocalDescription(answer);
            send({ type: "answer", to: peerId, sdp: peer.localDescription });
          } else if (message.type === "answer" && peerId && message.sdp) {
            const peer = peersRef.current.get(peerId);
            if (peer) await peer.setRemoteDescription(new RTCSessionDescription(message.sdp));
          } else if (message.type === "ice-candidate" && peerId && message.candidate) {
            const peer = peersRef.current.get(peerId);
            if (peer) await peer.addIceCandidate(new RTCIceCandidate(message.candidate)).catch(() => {});
          } else if (message.type === "peer-left" && peerId) {
            peersRef.current.get(peerId)?.close();
            peersRef.current.delete(peerId);
            setRemoteStreams(current => { const next = { ...current }; delete next[peerId]; return next; });
          } else if (message.type === "call-ended") {
            setStatus("The call has ended.");
            window.setTimeout(() => void finish(false), 500);
          } else if (message.type === "connected") {
            if (isInitiator && peersRef.current.size) stopCallTone();
            selfIdRef.current = String(message.userId || "");
            if (config.incoming) setStatus("Waiting for the caller…");
          } else if (message.type === "recipient-ringing" && isInitiator) {
            setStatus("Ringing…");
            startCallTone("ringback");
          }
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not start the call.";
        setStatus(message);
        stopCallTone();
        onErrorRef.current(message);
        const currentCallId = callIdRef.current || config.callId;
        if (currentCallId) void callRequest("/v1/calls/" + currentCallId + "/status", tokenRef.current, { status: config.incoming ? "declined" : "ended" }).catch(() => {});
      }
    };
    void start();
    return () => { cancelled = true; };
  }, [config.callId, config.kind, config.incoming, config.participants.join(","), config.callerName, token, isInitiator, makePeer, send, finish]);

  useEffect(() => {
    if (!callId) return;
    const timer = window.setInterval(() => setElapsed(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [callId]);
  useEffect(() => () => {
    socketRef.current?.close();
    peersRef.current.forEach(peer => peer.close());
    localRef.current?.getTracks().forEach(track => track.stop());
  }, []);

  const toggleMute = () => {
    const next = !muted; setMuted(next);
    localRef.current?.getAudioTracks().forEach(track => { track.enabled = !next; });
    send({ type: "media-state", audio: !next });
  };
  const toggleCamera = () => {
    const next = !cameraOff; setCameraOff(next);
    localRef.current?.getVideoTracks().forEach(track => { track.enabled = !next; });
    send({ type: "media-state", video: !next });
  };
  const time = Math.floor(elapsed / 60).toString().padStart(2, "0") + ":" + (elapsed % 60).toString().padStart(2, "0");

  return <div className="call-overlay" role="dialog" aria-modal="true" aria-label={config.kind + " call"}>
    <section className={"call-stage " + (config.kind === "video" ? "call-stage-video" : "call-stage-voice")}>
      <header className="call-stage-top"><span className="call-live-indicator"><i/> TIAZENTALK CALL</span><span>{time}</span><button type="button" onClick={() => void finish()}>Close</button></header>
      <div className="call-stage-content">
        {config.kind === "video" && <div className="call-video-grid">
          {Object.entries(remoteStreams).map(([id, stream]) => <RemoteVideo key={id} stream={stream} name={remoteNamesRef.current[id] || "Participant"} speakerOn={speakerOn}/>)}
          {localStream && <LocalVideo stream={localStream} hidden={cameraOff}/>}
        </div>}
        {config.kind === "voice" && <>{Object.entries(remoteStreams).map(([id, stream]) => <RemoteAudio key={id} stream={stream} speakerOn={speakerOn}/>)}<div className="call-voice-avatar"><span>{(config.callerName || config.participants.join(", ") || "T").slice(0, 1).toUpperCase()}</span><b>{config.callerName || config.participants.map(x => "@"+x).join(", ") || "Group call"}</b></div></>}
        <p className="call-stage-status">{status}</p>
      </div>
      <footer className="call-controls">
        <button type="button" className={muted ? "is-off" : ""} onClick={toggleMute}><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 5.4 1.8M6 10v1a6 6 0 0 0 10.2 4.2M18 10v1a6 6 0 0 1-.5 2.4M12 17v5M8 22h8M3 3l18 18"/></svg></span><small>{muted ? "Unmute" : "Mute"}</small></button>
        {config.kind === "video" && <button type="button" className={cameraOff ? "is-off" : ""} onClick={toggleCamera}><span aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg></span><small>{cameraOff ? "Camera on" : "Camera off"}</small></button>}
        <button type="button" className={speakerOn ? "" : "is-off"} onClick={() => setSpeakerOn(value => !value)}><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9zM17 9a4 4 0 0 1 0 6M19.5 6.5a8 8 0 0 1 0 11"/></svg></span><small>Speaker</small></button>
        <button type="button" className="call-end-button" onClick={() => void finish()}><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 14c5-4 13-4 18 0l-2 3-3-1.5v-2.5a10 10 0 0 0-8 0V15.5L5 17z"/></svg></span><small>End</small></button>
      </footer>
      <p className="call-stage-footnote">Media is peer-to-peer when network conditions allow. A TURN relay may be needed on restrictive networks.</p>
    </section>
  </div>;
}

function LocalVideo({ stream, hidden }: { stream: MediaStream; hidden: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => { if (ref.current) ref.current.srcObject = stream; }, [stream]);
  return <div className="call-local-video"><video ref={ref} autoPlay playsInline muted style={{ display: hidden ? "none" : "block" }}/>{hidden && <span>Camera off</span>}<small>You</small></div>;
}
function RemoteAudio({ stream, speakerOn }: { stream: MediaStream; speakerOn: boolean }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => { if (ref.current) ref.current.srcObject = stream; }, [stream]);
  return <audio ref={ref} autoPlay muted={!speakerOn}/>;
}
function RemoteVideo({ stream, name, speakerOn }: { stream: MediaStream; name: string; speakerOn: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current) ref.current.srcObject = stream; }, [stream]);
  return <div className="call-remote-video"><video ref={ref} autoPlay playsInline muted={!speakerOn}/><small>{name}</small></div>;
}
