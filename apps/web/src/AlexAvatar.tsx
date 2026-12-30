import { Component, Suspense, useEffect, useRef, type ReactNode } from "react";
import { Canvas, useFrame, useLoader } from "@react-three/fiber";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin } from "@pixiv/three-vrm";

type AlexAvatarProps = { isSpeaking: boolean };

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

function AlexModel({ isSpeaking }: AlexAvatarProps) {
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
    const mouth = isSpeaking ? 0.12 + 0.42 * (0.5 + 0.5 * Math.sin(elapsed.current * 10.5)) : 0;
    vrm.expressionManager?.setValue("aa", mouth);
    vrm.expressionManager?.setValue("ih", isSpeaking ? mouth * 0.22 : 0);
    const blinkPhase = elapsed.current % 4.1;
    const blink = blinkPhase < 0.14 ? Math.sin((blinkPhase / 0.14) * Math.PI) : 0;
    vrm.expressionManager?.setValue("blink", blink);
    const head = vrm.humanoid?.getNormalizedBoneNode("head");
    if (head) {
      head.rotation.y = Math.sin(elapsed.current * 0.42) * 0.035;
      head.rotation.x = Math.sin(elapsed.current * 0.7) * 0.012;
    }
  });

  if (!vrm) return null;
  return <primitive object={vrm.scene} />;
}

export default function AlexAvatar({ isSpeaking }: AlexAvatarProps) {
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
            <AlexModel isSpeaking={isSpeaking} />
          </Suspense>
        </Canvas>
      </AvatarLoadBoundary>
      <span className="accent-vrm-credit">Alex · TiazenTalk AI coach</span>
    </div>
  );
}
