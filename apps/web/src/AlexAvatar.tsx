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

function useAudioLevel(audioElement: HTMLAudioElement | null) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (!audioElement) { setLevel(0); return; }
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
      const sample = (now: number) => {
        if (disposed || !analyser) return;
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          const value = (samples[i] - 128) / 128;
          sum += value * value;
        }
        const rms = Math.sqrt(sum / samples.length);
        const normalized = Math.max(0, Math.min(1, (rms - 0.012) * 7.5));
        if (now - lastPublish > 40) {
          setLevel(previous => previous * 0.35 + normalized * 0.65);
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
  return level;
}

function AlexModel({ isSpeaking, isListening, audioLevel }: { isSpeaking: boolean; isListening: boolean; audioLevel: number }) {
  const gltf = useLoader(GLTFLoader, "/avatars/alex.vrm", loader => {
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
    const mouth = isSpeaking ? (audioLevel > 0.018 ? Math.min(0.88, audioLevel * 1.8) : fallbackMouth) : 0;
    // The model has VRM viseme expressions. Audio energy drives jaw opening;
    // subtle shape changes keep the mouth from looking like a static flap.
    vrm.expressionManager?.setValue("aa", mouth);
    vrm.expressionManager?.setValue("ih", mouth * (0.12 + 0.12 * Math.sin(elapsed.current * 5.4)));
    vrm.expressionManager?.setValue("ou", mouth * (0.08 + 0.08 * Math.sin(elapsed.current * 3.2)));
    vrm.expressionManager?.setValue("ee", mouth * 0.06);
    vrm.expressionManager?.setValue("relaxed", isListening ? 0.12 : 0);
    const blinkPhase = elapsed.current % 4.1;
    const blink = blinkPhase < 0.14 ? Math.sin((blinkPhase / 0.14) * Math.PI) : 0;
    vrm.expressionManager?.setValue("blink", blink);
    const head = vrm.humanoid?.getNormalizedBoneNode("head");
    if (head) {
      head.rotation.y = Math.sin(elapsed.current * 0.42) * 0.035;
      head.rotation.x = Math.sin(elapsed.current * 0.7) * 0.012 + (isListening ? Math.sin(elapsed.current * 2.1) * 0.018 : 0);
    }
  });

  if (!vrm) return null;
  return <primitive object={vrm.scene} />;
}

export default function AlexAvatar({ isSpeaking, isListening, audioElement }: AlexAvatarProps) {
  const audioLevel = useAudioLevel(audioElement);
  return (
    <div className="accent-vrm-stage" aria-label="Alex, a 3D AI speaking coach">
      <AvatarLoadBoundary>
        <Canvas dpr={[1, 1.5]} camera={{ position: [0, 1.05, 2.55], fov: 34, near: 0.1, far: 30 }}
          gl={{ alpha: true, antialias: true, powerPreference: "low-power" }}
          onCreated={({ camera }) => camera.lookAt(0, 0.82, 0)}>
          <ambientLight intensity={1.35} />
          <directionalLight position={[2.5, 4, 3]} intensity={2.1} />
          <directionalLight position={[-3, 2, -2]} intensity={0.8} />
          <Suspense fallback={<div className="accent-vrm-fallback"><strong>Preparing Alex…</strong></div>}>
            <AlexModel isSpeaking={isSpeaking} isListening={isListening} audioLevel={audioLevel} />
          </Suspense>
        </Canvas>
      </AvatarLoadBoundary>
      <span className="accent-vrm-credit">Alex · TiazenTalk AI coach</span>
    </div>
  );
}
