import type { CameraControls } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { type ComponentRef, type RefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import { SCENE_UNIFORMS } from "@/scene/sceneUniforms";
import type { QualityMode, ThemeMode } from "@/store/useAppStore";

/** Late-morning sun from the south-east; the moon takes the same place at night. */
const SUN_DIR = new THREE.Vector3(0.52, 0.78, 0.42).normalize();

export const SKY = {
  light: {
    top: "#4f86c0",
    horizon: "#cfdde2",
    ground: "#8f9284",
    sun: "#fff0d6",
    sunPower: 3.4,
    skyFill: "#cfe2f5",
    groundFill: "#8a8168",
    fill: 0.55,
    env: 0.55,
    fogNear: 900,
    fogFar: 5200,
  },
  dark: {
    top: "#0d131e",
    horizon: "#3c4553",
    ground: "#10151d",
    sun: "#cdd6e6",
    sunPower: 1.5,
    skyFill: "#98a3b8",
    groundFill: "#4a4034",
    fill: 1.1,
    env: 0.9,
    fogNear: 700,
    fogFar: 4600,
  },
} as const;

function createSky(): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTop: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uGround: { value: new THREE.Color() },
      uSun: { value: new THREE.Color() },
      uSunDir: { value: SUN_DIR },
      uGlow: { value: 1 },
    },
    vertexShader: `varying vec3 vDir; void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `uniform vec3 uTop, uHorizon, uGround, uSun, uSunDir; uniform float uGlow; varying vec3 vDir;
float h2(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
void main() {
  vec3 d = normalize(vDir);
  vec3 c = mix(uHorizon, uTop, pow(clamp(d.y, 0.0, 1.0), 0.55));
  if (d.y > 0.02) {
    vec2 p = d.xz / (d.y + 0.12) * 1.5;
    float cloud = n2(p) * 0.5 + n2(p * 2.1) * 0.27 + n2(p * 4.3) * 0.15 + n2(p * 9.0) * 0.08;
    c = mix(c, mix(uHorizon, vec3(1.0), 0.55 * uGlow), smoothstep(0.52, 0.78, cloud) * 0.75 * smoothstep(0.02, 0.2, d.y));
  }
  c = mix(c, uGround, smoothstep(0.0, -0.08, d.y));
  float s = max(dot(d, uSunDir), 0.0);
  c += uSun * (pow(s, 90.0) * 0.5 + pow(s, 9.0) * 0.12) * uGlow;
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(6000, 32, 20), mat);
  mesh.raycast = () => {};
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return mesh;
}

type Sky = ReturnType<typeof createSky>;

/** Color the sky and light the scene from it. Returns the cleanup. */
function applySky(gl: THREE.WebGLRenderer, scene: THREE.Scene, sky: Sky, theme: ThemeMode) {
  const look = SKY[theme];
  const u = sky.material.uniforms;
  (u.uTop?.value as THREE.Color).set(look.top);
  (u.uHorizon?.value as THREE.Color).set(look.horizon);
  (u.uGround?.value as THREE.Color).set(look.ground);
  (u.uSun?.value as THREE.Color).set(look.sun);
  if (u.uGlow) u.uGlow.value = theme === "light" ? 1 : 0.15;
  SCENE_UNIFORMS.uNight.value = theme === "dark" ? 1 : 0;

  // Reflections come from the same sky, so glass and chrome match the weather.
  const pmrem = new THREE.PMREMGenerator(gl);
  const envScene = new THREE.Scene();
  const envSky = sky.clone();
  // The visible dome follows the camera; this copy must surround the origin.
  envSky.position.set(0, 0, 0);
  envSky.scale.setScalar(0.01);
  envScene.add(envSky);
  const target = pmrem.fromScene(envScene, 0.02);
  scene.environment = target.texture;
  scene.environmentIntensity = look.env;
  pmrem.dispose();
  return () => {
    scene.environment = null;
    target.dispose();
  };
}

function moveTo(object: THREE.Object3D, position: THREE.Vector3) {
  object.position.copy(position);
}

interface ShadowState {
  size: number;
  x: number;
  z: number;
  dirty: boolean;
}

/** Keep the shadow area on what the camera looks at, redrawing it only when needed. */
function followShadows(
  gl: THREE.WebGLRenderer,
  sun: THREE.DirectionalLight,
  controls: ComponentRef<typeof CameraControls>,
  st: ShadowState,
) {
  gl.shadowMap.autoUpdate = false;
  const target = controls.getTarget(new THREE.Vector3());
  // Size steps and grid snapping keep shadow edges still while the camera glides.
  const wanted = Math.min(1500, Math.max(70, controls.distance * 0.95));
  const size = 70 * Math.pow(1.35, Math.ceil(Math.log(wanted / 70) / Math.log(1.35)));
  const grid = size / 8;
  const x = Math.round(target.x / grid) * grid;
  const z = Math.round(target.z / grid) * grid;
  const moved = size !== st.size || x !== st.x || z !== st.z;
  if (moved) {
    Object.assign(st, { size, x, z });
    sun.target.position.set(x, 0, z);
    sun.position.set(x, 0, z).addScaledVector(SUN_DIR, size * 1.6 + 220);
    sun.target.updateMatrixWorld();
    const cam = sun.shadow.camera;
    cam.left = cam.bottom = -size;
    cam.right = cam.top = size;
    cam.near = 1;
    cam.far = size * 3.2 + 440;
    cam.updateProjectionMatrix();
    sun.shadow.normalBias = (size * 2) / 2048;
  }
  // Vehicle shadows only read when close; from above, static shadows are enough.
  if (moved || st.dirty || size < 420) {
    gl.shadowMap.needsUpdate = true;
    st.dirty = false;
  }
}

interface SceneLightingProps {
  theme: ThemeMode;
  quality: QualityMode;
  controlsRef: RefObject<ComponentRef<typeof CameraControls> | null>;
  /** Changes when static scenery is rebuilt, so its shadows are drawn again. */
  sceneryKey: unknown;
}

/** Sky, sun or moon, reflections, and a shadow area that follows the camera. */
export function SceneLighting({ theme, quality, controlsRef, sceneryKey }: SceneLightingProps) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const sunRef = useRef<THREE.DirectionalLight>(null);
  const sky = useMemo(() => createSky(), []);
  const look = SKY[theme];
  const shadowState = useRef({ size: 0, x: 0, z: 0, dirty: true });

  useEffect(
    () => () => {
      sky.geometry.dispose();
      sky.material.dispose();
    },
    [sky],
  );

  useEffect(() => applySky(gl, scene, sky, theme), [gl, scene, sky, theme]);

  useEffect(() => {
    shadowState.current.dirty = true;
  }, [gl, quality, theme, sceneryKey]);

  useFrame(({ camera, gl: renderer }) => {
    moveTo(sky, camera.position);
    const sun = sunRef.current;
    const controls = controlsRef.current;
    if (!sun || !controls || quality !== "normal") return;
    followShadows(renderer, sun, controls, shadowState.current);
  });

  return (
    <>
      <primitive object={sky} />
      <fog attach="fog" args={[look.horizon, look.fogNear, look.fogFar]} />
      <hemisphereLight args={[look.skyFill, look.groundFill, look.fill]} />
      <directionalLight
        ref={sunRef}
        color={look.sun}
        intensity={look.sunPower}
        position={[SUN_DIR.x * 1000, SUN_DIR.y * 1000, SUN_DIR.z * 1000]}
        castShadow={quality === "normal"}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0002}
      />
    </>
  );
}
