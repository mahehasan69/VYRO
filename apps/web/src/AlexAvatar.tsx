import { Component, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame, useLoader } from "@react-three/fiber";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin } from "@pixiv/three-vrm";

type AlexAvatarProps = { isSpeaking: boolean; isListening: boolean; audioElement: HTMLAudioElement | null };

class AvatarLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) {
      return <div className="accent-vrm-fallback"><span className="accent-live-avatar-mark">A</span><strong>Alex</strong><small>3D avatar file is not available yet.</small></div>;
    }
    return this.props.children;
  }
}

type AudioMouthShape = { level: number; low: number; mid: number; high: number };

function useAudioLevel(audioElement: HTMLAudioElement | null): AudioMouthShape {
  const [shape, setShape] = useState<AudioMouthShape>({ level: 0, low: 0.34, mid: 0.33, high: 0.33 });
  useEffect(() => {
    if (!audioElement) { setShape({ level: 0, low: 0.34, mid: 0.33, high: 0.33 }); return; }
    const stream = audioElement.srcObject;
    if (!(stream instanceof MediaStream) || stream.getAudioTracks().length === 0) return;

    let context: AudioContext | undefined;
    let source: MediaStreamAudioSourceNode | undefined;
    let analyser: AnalyserNode | undefined;
    let frame = 0;
    let lastPublish = 0;
    let disposed = false;

    try {
      context = new AudioContext();
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      void context.resume().catch(() => undefined);
      const samples = new Uint8Array(analyser.fftSize);
      const frequencies = new Uint8Array(analyser.frequencyBinCount);
      const sample = (now: number) => {
        if (disposed || !analyser) return;
        analyser.getByteTimeDomainData(samples);
        analyser.getByteFrequencyData(frequencies);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          const value = (samples[i] - 128) / 128;
          sum += value * value;
        }
        const rms = Math.sqrt(sum / samples.length);
        const normalized = Math.max(0, Math.min(1, (rms - 0.012) * 7.5));
        const bandAverage = (start: number, end: number) => {
          let total = 0;
          for (let i = start; i < end; i++) total += frequencies[i] ?? 0;
          return total / Math.max(1, end - start) / 255;
        };
        const low = bandAverage(1, 6);
        const mid = bandAverage(6, 18);
        const high = bandAverage(18, 64);
        const bandTotal = low + mid + high || 1;
        if (now - lastPublish > 40) {
          setShape(previous => ({
            level: previous.level * 0.35 + normalized * 0.65,
            low: previous.low * 0.45 + (low / bandTotal) * 0.55,
            mid: previous.mid * 0.45 + (mid / bandTotal) * 0.55,
            high: previous.high * 0.45 + (high / bandTotal) * 0.55,
          }));
          lastPublish = now;
        }
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
    } catch {
      // The speaking-state animation remains available if Web Audio is blocked.
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      source?.disconnect();
      analyser?.disconnect();
      if (context && context.state !== "closed") void context.close();
    };
  }, [audioElement]);
  return shape;
}

function AlexModel({ isSpeaking, isListening, audioShape, avatarUrl }: { isSpeaking: boolean; isListening: boolean; audioShape: AudioMouthShape; avatarUrl: string }) {
  const gltf = useLoader(GLTFLoader, avatarUrl, loader => {
    loader.register(parser => new VRMLoaderPlugin(parser));
  });
  const vrm = gltf.userData.vrm as VRM | undefined;
  const elapsed = useRef(0);

  useEffect(() => {
    if (vrm?.scene) vrm.scene.position.set(0, -0.78, 0);
  }, [vrm]);

  useFrame((_state, delta) => {
    if (!vrm) return;
    elapsed.current += delta;
    vrm.update(delta);
    const fallbackMouth = 0.12 + 0.34 * (0.5 + 0.5 * Math.sin(elapsed.current * 10.5));
    const mouth = isSpeaking ? (audioShape.level > 0.018 ? Math.min(0.88, audioShape.level * 1.8) : fallbackMouth) : 0;
    // Audio amplitude controls jaw opening. Broad spectral bands vary the
    // available VRM vowel shapes so speech looks less like a single flap.
    // This is an audio-reactive approximation, not phoneme-level lip sync.
    vrm.expressionManager?.setValue("aa", mouth * (0.18 + audioShape.low * 0.82));
    vrm.expressionManager?.setValue("ih", mouth * audioShape.high * 0.78);
    vrm.expressionManager?.setValue("ou", mouth * audioShape.mid * 0.78);
    vrm.expressionManager?.setValue("ee", mouth * audioShape.high * 0.52);
    vrm.expressionManager?.setValue("relaxed", isListening ? 0.12 : 0);
    vrm.expressionManager?.setValue("happy", isListening ? 0.045 : 0);
    const blinkCycle = elapsed.current % 4.3;
    const blinkStart = 3.55 + 0.18 * Math.sin(elapsed.current * 0.17);
    const blink = blinkCycle > blinkStart && blinkCycle < blinkStart + 0.14
      ? Math.sin(((blinkCycle - blinkStart) / 0.14) * Math.PI)
      : 0;
    vrm.expressionManager?.setValue("blink", blink);
    const head = vrm.humanoid?.getNormalizedBoneNode("head");
    if (head) {
      const listeningNod = isListening ? Math.sin(elapsed.current * 1.7) * 0.012 : 0;
      const speakingMotion = isSpeaking ? Math.sin(elapsed.current * 2.3) * 0.006 : 0;
      head.rotation.y = Math.sin(elapsed.current * 0.31) * 0.028;
      head.rotation.x = Math.sin(elapsed.current * 0.53) * 0.009 + listeningNod + speakingMotion;
      head.rotation.z = Math.sin(elapsed.current * 0.23) * 0.006;
    }
  });

  if (!vrm) return null;
  return <primitive object={vrm.scene} />;
}

export default function AlexAvatar({ isSpeaking, isListening, audioElement }: AlexAvatarProps) {
  const audioShape = useAudioLevel(audioElement);
  const previewCandidate = new URLSearchParams(window.location.search).get("alexPreview") === "1";
  const avatarUrl = previewCandidate ? "/avatars/alex-candidate.vrm" : "/avatars/alex.vrm";
  return (
    <div className="accent-vrm-stage" aria-label="Alex, a 3D AI speaking coach">
      <AvatarLoadBoundary>
        <Canvas dpr={[1, 1.25]} camera={{ position: [0, 1.05, 2.55], fov: 34, near: 0.1, far: 30 }}
          gl={{ alpha: true, antialias: true, powerPreference: "low-power" }}
          onCreated={({ camera }) => camera.lookAt(0, 0.82, 0)}>
          <ambientLight intensity={1.35} />
          <directionalLight position={[2.5, 4, 3]} intensity={2.1} />
          <directionalLight position={[-3, 2, -2]} intensity={0.8} />
          <Suspense fallback={<div className="accent-vrm-fallback"><strong>Preparing Alex…</strong></div>}>
            <AlexModel isSpeaking={isSpeaking} isListening={isListening} audioShape={audioShape} avatarUrl={avatarUrl} />
          </Suspense>
        </Canvas>
      </AvatarLoadBoundary>
      <span className="accent-vrm-credit">{previewCandidate ? "Alex · Candidate preview (not live)" : "Alex · TiazenTalk AI coach"}</span>
    </div>
  );
}
