import { useState } from "react";
import type { ReactNode } from "react";

type MicState = "idle" | "checking" | "ready" | "denied" | "unsupported";

function MicIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8.5 21.5h7"/></svg>;
}

function Feature({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <article className="accent-feature"><span className="accent-feature-icon">{icon}</span><div><h3>{title}</h3><p>{description}</p></div></article>;
}

export function AccentCoachPage() {
  const [micState, setMicState] = useState<MicState>("idle");
  const [practice, setPractice] = useState("Everyday conversation");
  const [duration, setDuration] = useState("10 minutes");

  const checkMicrophone = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicState("unsupported");
      return;
    }
    setMicState("checking");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      setMicState("ready");
    } catch {
      setMicState("denied");
    }
  };

  const micMessage: Record<MicState, string> = {
    idle: "Your microphone has not been checked yet.",
    checking: "Checking microphone permission…",
    ready: "Microphone is ready. Your browser permission is working.",
    denied: "Microphone access was blocked. Allow microphone access in your browser settings and try again.",
    unsupported: "This browser does not support microphone capture. Try a recent version of Chrome or Edge.",
  };

  return <section className="section-page accent-coach-page">
    <div className="accent-coach-hero">
      <div className="accent-coach-copy">
        <span className="eyebrow">TIAZENTALK LEARNING STUDIO</span>
        <h2>Find your <em>American voice.</em></h2>
        <p>Practice real conversations, build speaking confidence, and get clear feedback on the sounds and habits you can improve.</p>
        <div className="accent-coach-pills"><span>General American</span><span>Voice practice</span><span>Honest feedback</span></div>
      </div>
      <div className="accent-coach-agent" aria-label="Illustration of Alex, an AI speaking coach">
        <div className="accent-agent-orbit accent-orbit-a"/><div className="accent-agent-orbit accent-orbit-b"/>
        <div className="accent-agent-avatar"><span className="accent-agent-hair"/><span className="accent-agent-face"><i/><i/><b/></span></div>
        <div className="accent-agent-wave" aria-hidden="true"><i/><i/><i/><i/><i/><i/><i/><i/><i/></div>
        <div className="accent-agent-caption"><span className="accent-agent-online"/> Alex · AI speaking coach</div>
        <span className="accent-ai-disclosure">AI agent · Not a human</span>
      </div>
    </div>

    <div className="accent-coach-grid">
      <section className="accent-session-card">
        <div className="accent-card-heading"><div><span className="eyebrow">YOUR NEXT SESSION</span><h3>Start with a conversation</h3></div><span className="accent-step">01 / 03</span></div>
        <label className="accent-field">Practice scenario
          <select value={practice} onChange={(event) => setPractice(event.target.value)}>
            <option>Everyday conversation</option>
            <option>Job interview</option>
            <option>Tell a story</option>
            <option>Speak about your interests</option>
            <option>Pronunciation warm-up</option>
          </select>
        </label>
        <label className="accent-field">Session length
          <select value={duration} onChange={(event) => setDuration(event.target.value)}>
            <option>5 minutes</option><option>10 minutes</option><option>15 minutes</option>
          </select>
        </label>
        <div className={"accent-mic-status accent-mic-"+micState} role="status"><span className="accent-mic-icon"><MicIcon/></span><span><b>{micState === "ready" ? "Microphone ready" : micState === "checking" ? "Checking microphone" : "Microphone check"}</b><small>{micMessage[micState]}</small></span></div>
        <div className="accent-session-actions">
          <button type="button" className="outline-button" onClick={() => void checkMicrophone()} disabled={micState === "checking"}>{micState === "checking" ? "Checking…" : micState === "ready" ? "Check again" : "Test microphone"}</button>
          <button type="button" className="primary-button" disabled title="Live voice agent will be enabled after the voice service is configured.">Live session coming next</button>
        </div>
        <p className="accent-session-note">Selected: {practice} · {duration}. No audio is recorded or uploaded by this microphone check.</p>
      </section>

      <section className="accent-progress-card">
        <span className="eyebrow">YOUR COACHING PLAN</span><h3>What we'll work on</h3>
        <Feature icon="Aa" title="Clear pronunciation" description="Practice American vowels, R, T, consonants, and word endings."/>
        <Feature icon="〰" title="Natural rhythm" description="Work on stress, connected speech, pacing, and intonation."/>
        <Feature icon="◎" title="Speaking confidence" description="Build comfort with spontaneous answers and longer conversations."/>
        <Feature icon="✓" title="Honest session reviews" description="Get examples, specific corrections, and exercises—not inflated scores."/>
      </section>
    </div>

    <section className="accent-roadmap-card">
      <div><span className="eyebrow">COMING IN THE NEXT MILESTONES</span><h3>One coach. More ways to practice.</h3><p>The first release establishes the TiazenTalk experience. Live AI voice, a synchronized avatar, detailed speech analysis, and Zoom interview participation will be added in tested stages.</p></div>
      <div className="accent-roadmap-tags"><span>Live voice agent</span><span>Animated avatar</span><span>Accent report</span><span>Zoom interviews</span></div>
    </section>
  </section>;
}
