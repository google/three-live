// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * @fileoverview Upstream Three.js (`THREE.WebGLRenderer` + `GLTFLoader`)
 * adapter implementing `WebSceneRenderer` for `<three-live>`.
 *
 * Consumes the exact sandbox-compiled `.glb` (`GLBData` or `ArrayBuffer`)
 * produced by `three-author` / `three-convert` so sandboxing and cross-platform
 * glTF/USDZ parity remain 100% intact.
 */

import type * as THREE from 'three';
import {
  ACESFilmicToneMapping as _T_ACESFilmicToneMapping,
  AgXToneMapping as _T_AgXToneMapping,
  AnimationAction as _T_AnimationAction,
  AnimationClip as _T_AnimationClip,
  AnimationMixer as _T_AnimationMixer,
  BackSide as _T_BackSide,
  Box3 as _T_Box3,
  BufferAttribute as _T_BufferAttribute,
  BufferGeometry as _T_BufferGeometry,
  CanvasTexture as _T_CanvasTexture,
  Color as _T_Color,
  DirectionalLight as _T_DirectionalLight,
  DoubleSide as _T_DoubleSide,
  EquirectangularReflectionMapping as _T_EquirectangularReflectionMapping,
  FrontSide as _T_FrontSide,
  Group as _T_Group,
  HemisphereLight as _T_HemisphereLight,
  InstancedMesh as _T_InstancedMesh,
  Light as _T_Light,
  LightProbe as _T_LightProbe,
  LinearFilter as _T_LinearFilter,
  LoopOnce as _T_LoopOnce,
  LoopPingPong as _T_LoopPingPong,
  LoopRepeat as _T_LoopRepeat,
  Material as _T_Material,
  Euler as _T_Euler,
  Matrix3 as _T_Matrix3,
  Matrix4 as _T_Matrix4,
  Mesh as _T_Mesh,
  MeshPhysicalMaterial as _T_MeshPhysicalMaterial,
  MeshStandardMaterial as _T_MeshStandardMaterial,
  NeutralToneMapping as _T_NeutralToneMapping,
  NoToneMapping as _T_NoToneMapping,
  Object3D as _T_Object3D,
  OrthographicCamera as _T_OrthographicCamera,
  PCFShadowMap as _T_PCFShadowMap,
  PCFSoftShadowMap as _T_PCFSoftShadowMap,
  PMREMGenerator as _T_PMREMGenerator,
  PerspectiveCamera as _T_PerspectiveCamera,
  PointLight as _T_PointLight,
  Plane as _T_Plane,
  PropertyBinding as _T_PropertyBinding,
  Quaternion as _T_Quaternion,
  Raycaster as _T_Raycaster,
  ReinhardToneMapping as _T_ReinhardToneMapping,
  RepeatWrapping as _T_RepeatWrapping,
  SRGBColorSpace as _T_SRGBColorSpace,
  Scene as _T_Scene,
  ShaderMaterial as _T_ShaderMaterial,
  Sphere as _T_Sphere,
  SphereGeometry as _T_SphereGeometry,
  Texture as _T_Texture,
  TextureLoader as _T_TextureLoader,
  VSMShadowMap as _T_VSMShadowMap,
  Vector2 as _T_Vector2,
  Vector3 as _T_Vector3,
  VideoTexture as _T_VideoTexture,
  WebGLRenderTarget as _T_WebGLRenderTarget,
  WebGLRenderer as _T_WebGLRenderer,
} from 'three';
const THREE = {
  ACESFilmicToneMapping: _T_ACESFilmicToneMapping,
  AgXToneMapping: _T_AgXToneMapping,
  AnimationAction: _T_AnimationAction,
  AnimationClip: _T_AnimationClip,
  AnimationMixer: _T_AnimationMixer,
  BackSide: _T_BackSide,
  Box3: _T_Box3,
  BufferAttribute: _T_BufferAttribute,
  BufferGeometry: _T_BufferGeometry,
  CanvasTexture: _T_CanvasTexture,
  Color: _T_Color,
  DirectionalLight: _T_DirectionalLight,
  DoubleSide: _T_DoubleSide,
  EquirectangularReflectionMapping: _T_EquirectangularReflectionMapping,
  FrontSide: _T_FrontSide,
  Group: _T_Group,
  HemisphereLight: _T_HemisphereLight,
  InstancedMesh: _T_InstancedMesh,
  Light: _T_Light,
  LightProbe: _T_LightProbe,
  LinearFilter: _T_LinearFilter,
  LoopOnce: _T_LoopOnce,
  LoopPingPong: _T_LoopPingPong,
  LoopRepeat: _T_LoopRepeat,
  Material: _T_Material,
  Matrix3: _T_Matrix3,
  Matrix4: _T_Matrix4,
  Mesh: _T_Mesh,
  MeshPhysicalMaterial: _T_MeshPhysicalMaterial,
  MeshStandardMaterial: _T_MeshStandardMaterial,
  NeutralToneMapping: _T_NeutralToneMapping,
  NoToneMapping: _T_NoToneMapping,
  Object3D: _T_Object3D,
  OrthographicCamera: _T_OrthographicCamera,
  PCFShadowMap: _T_PCFShadowMap,
  PCFSoftShadowMap: _T_PCFSoftShadowMap,
  PMREMGenerator: _T_PMREMGenerator,
  PerspectiveCamera: _T_PerspectiveCamera,
  PointLight: _T_PointLight,
  Plane: _T_Plane,
  Quaternion: _T_Quaternion,
  Euler: _T_Euler,
  Raycaster: _T_Raycaster,
  ReinhardToneMapping: _T_ReinhardToneMapping,
  RepeatWrapping: _T_RepeatWrapping,
  SRGBColorSpace: _T_SRGBColorSpace,
  Scene: _T_Scene,
  ShaderMaterial: _T_ShaderMaterial,
  Sphere: _T_Sphere,
  SphereGeometry: _T_SphereGeometry,
  Texture: _T_Texture,
  TextureLoader: _T_TextureLoader,
  VSMShadowMap: _T_VSMShadowMap,
  Vector2: _T_Vector2,
  Vector3: _T_Vector3,
  VideoTexture: _T_VideoTexture,
  WebGLRenderTarget: _T_WebGLRenderTarget,
  WebGLRenderer: _T_WebGLRenderer,
};
import {
  createStudioEnvironmentScene,
  type StudioEnvironmentMode,
} from './environment-scene';
import {type GLTF, GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  Material as SceneGraphMaterial,
  Model as SceneGraphModel,
  type ModelEditState,
  Texture as SceneGraphTexture,
} from './scene-graph';
import {GroundedSkybox} from 'three/examples/jsm/objects/GroundedSkybox.js';
import {parseSurfaceString} from './hotspots';
import {parseGLBDataWithLoader} from './gltf-structured';
import {
  AdaptiveExposureController,
  parseExposureValue,
  type AdaptiveExposureConfig,
} from './adaptive-exposure';
import {
  evaluateDaylightState,
  evaluateLampFactor,
  evaluateMaterialEnvIntensity,
  parseDaylightLampsMode,
  parseMoodCatalog,
  parseMoodPreset,
  parseRawLightingFromXR,
  parseRawLightingTrait,
  parseSunAzimuth,
  parseTimeOfDay,
  TIME_OF_DAY_PRESETS,
  type DaylightLampsMode,
  type MoodCatalog,
  type MoodPreset,
  type MoodPresetInput,
} from './daylight';
import {parseExtraVec3} from './extra-model';
import {PlanarMirrorController} from './planar-mirror';
import {
  doesCutawaySuppressShadow,
  getDecoder,
  isMeshCutAway,
  normalizeToneMapping,
  packGLBDataToArrayBuffer,
  parseGLB,
  registerDecoder,
  sanitizeSelectionExtras,
  sanitizeTextureUri,
  toGLBData,
  toneMappingShaderIndex,
  type AnimationClip,
  type GLBData,
  type HitDetail,
  type HostSceneLimits,
  type MeshDecoder,
  type OrbitLimits,
  type ToneMappingMode,
  type ViewOptions,
} from './glb-utils';
import {
  mat3NormalFromMat4,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  resolveNodeWorldMatrices,
} from './math';
import {
  checkPluginCapability,
  getSharedRegistry,
  getRegisteredPlugins,
  registerPlugin,
  type ThreeLivePlugin,
} from './plugin';
import {CompressionLoaderManager} from './compression-loaders';
import {StudioContactShadow} from './contact-shadow';
import {ThreePostProcessingController} from './postprocessing';
import type {RendererBounds, WebSceneRenderer} from './renderer-adapter';
import {
  srgbImageToLinearHalfTexture,
  tryLoadEnvironmentTexture,
} from './rgbe-env';
import {resolveSectionPlane} from './section-plane';
import {
  createThreeRendererBackend,
  type ThreeRendererBackendFactory,
} from './three-renderer-backend';
import type {
  BloomTraitOptions,
  LightingTraitOptions,
  MobilityMode,
} from './xr-trait-schema';

interface SyntheticMeshRecord {
  obj: THREE.Mesh | THREE.InstancedMesh;
  geo: THREE.BufferGeometry;
  mat: THREE.MeshStandardMaterial;
  tex: THREE.CanvasTexture | null;
  isInstanced: boolean;
  capacity: number;
  lastPositions: ArrayLike<number> | null;
  lastIndices: ArrayLike<number> | null;
  lastTranslations: ArrayLike<number> | null;
  lastCanvas: HTMLCanvasElement | null;
}

function matsDiffer(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}

function inferRawNodeMobility(
  // tslint:disable-next-line:no-any
  rawXr: any,
  hasAnimation: boolean,
  hasSkin: boolean,
): MobilityMode {
  const explicit =
    typeof rawXr?.mobility === 'string'
      ? rawXr.mobility.trim().toLowerCase()
      : '';
  if (explicit === 'static' || explicit === 'dynamic') return explicit;
  if (hasAnimation || hasSkin) return 'dynamic';
  if (
    rawXr &&
    typeof rawXr === 'object' &&
    (rawXr.grab ||
      rawXr.follow ||
      rawXr.orbit ||
      rawXr.character ||
      rawXr.agent ||
      rawXr.physics === 'dynamic' ||
      rawXr.rigidBody?.body === 'dynamic' ||
      rawXr.rigidBody?.body === 'kinematic')
  ) {
    return 'dynamic';
  }
  return 'static';
}

export {packGLBDataToArrayBuffer};

const DEFAULT_FOV_DEG = 30;
/** `<model-viewer>` grounded skybox radius, in model bounding radii. */
const GROUNDED_SKYBOX_SIZE = 10;
/** `<model-viewer>` `ZOOM_SENSITIVITY`: log field-of-view units per key press. */
const ZOOM_STEP = 0.04;
/** `<model-viewer>` SmoothControls pan / tap constants. */
const PAN_SENSITIVITY = 0.018;
const TAP_DISTANCE = 2;
const TAP_MS = 300;
const DEFAULT_THETA = 0;
// Polar angle from +Y zenith (matches <model-viewer> & THREE.Spherical.phi):
// 0 = top pole (+Y), 75deg = 15deg above horizon, 90deg = horizon, 180deg = bottom pole (-Y).
const DEFAULT_PHI = (75 * Math.PI) / 180;
// `<model-viewer>` DEFAULT_CAMERA_ORBIT radius: '105%' of the ideal
// (bounding-sphere) distance.
const DEFAULT_RADIUS_FACTOR = 1.05;
// `<model-viewer>` rotation-per-second 'auto' (DEFAULT_ROTATION_SPEED).
const DEFAULT_ROTATION_SPEED = Math.PI / 32;
const MIN_PHI_DEFAULT = 0.05;
const MAX_PHI_DEFAULT = Math.PI - 0.05;

function mapToneMappingToThree(mode: ToneMappingMode): THREE.ToneMapping {
  switch (mode) {
    case 'none':
      return THREE.NoToneMapping;
    case 'reinhard':
      return THREE.ReinhardToneMapping;
    case 'aces':
      return THREE.ACESFilmicToneMapping;
    case 'agx':
      return THREE.AgXToneMapping;
    case 'neutral':
    default:
      return THREE.NeutralToneMapping ?? THREE.AgXToneMapping;
  }
}

function visitMeshWorldVertices(
  mesh: THREE.Mesh,
  visitor: (v: THREE.Vector3) => void,
  v = new THREE.Vector3(),
): boolean {
  const pos = mesh.geometry?.getAttribute?.('position');
  if (!pos || pos.count === 0) return false;
  const emit = () => {
    if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
      visitor(v);
    }
  };
  const skinned = Boolean(
    (mesh as unknown as {isSkinnedMesh?: boolean; skeleton?: unknown})
      .isSkinnedMesh &&
      (mesh as unknown as {skeleton?: unknown}).skeleton &&
      mesh.geometry.getAttribute('skinIndex') &&
      mesh.geometry.getAttribute('skinWeight'),
  );
  const posed =
    (skinned || Boolean(mesh.morphTargetInfluences?.length)) &&
    typeof mesh.getVertexPosition === 'function';
  const readPos = (i: number) => {
    if (posed) mesh.getVertexPosition(i, v);
    else v.fromBufferAttribute(pos, i);
  };
  const inst = mesh as THREE.InstancedMesh;
  if (inst.isInstancedMesh) {
    const count = inst.count ?? 0;
    if (count <= 0) return true;
    const im = new THREE.Matrix4();
    const wm = new THREE.Matrix4();
    const lb = count * pos.count > 100_000 ? new THREE.Box3() : null;
    if (lb) {
      for (let i = 0; i < pos.count; i++) {
        readPos(i);
        if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
          lb.expandByPoint(v);
        }
      }
      if (lb.isEmpty()) return true;
    }
    for (let k = 0; k < count; k++) {
      inst.getMatrixAt(k, im);
      wm.multiplyMatrices(mesh.matrixWorld, im);
      if (lb) {
        for (let c = 0; c < 8; c++) {
          v.set(
            c & 1 ? lb.max.x : lb.min.x,
            c & 2 ? lb.max.y : lb.min.y,
            c & 4 ? lb.max.z : lb.min.z,
          ).applyMatrix4(wm);
          emit();
        }
      } else {
        for (let i = 0; i < pos.count; i++) {
          readPos(i);
          v.applyMatrix4(wm);
          emit();
        }
      }
    }
    return true;
  }

  for (let i = 0; i < pos.count; i++) {
    readPos(i);
    v.applyMatrix4(mesh.matrixWorld);
    emit();
  }
  return true;
}

const _triA = new THREE.Vector3();
const _triB = new THREE.Vector3();
const _triC = new THREE.Vector3();
const _triP = new THREE.Vector3();
const _triN = new THREE.Vector3();
const _normMat = new THREE.Matrix3();
const _pickUv = new THREE.Vector2();
const _projM4 = new THREE.Matrix4();

interface BlendState {
  a: string[];
  m: Array<{name: string; loopMode: THREE.AnimationActionLoopStyles; repetitionCount: number}>;
  f: Set<THREE.AnimationAction>;
}
const _blendMap = new WeakMap<object, BlendState>();
const getBlend = (v: object): BlendState => {
  let b = _blendMap.get(v);
  if (!b) {
    b = {a: [], m: [], f: new Set()};
    _blendMap.set(v, b);
  }
  return b;
};
const dropBlend = (b: BlendState, name: string): void => {
  const ai = b.a.indexOf(name);
  if (ai !== -1) b.a.splice(ai, 1);
  const mi = b.m.findIndex((x) => x.name === name);
  if (mi !== -1) b.m.splice(mi, 1);
};
const syncPlay = (
  v: {activeAction: THREE.AnimationAction | null; playingAnimation: boolean},
  b: BlendState | undefined,
): void => {
  if (b) {
    for (const a of b.f) {
      if (!a.isRunning()) {
        a.stop();
        b.f.delete(a);
      }
    }
  }
  if (!v.activeAction?.isRunning() && (!b || (!b.a.length && !b.f.size))) {
    v.playingAnimation = false;
  }
};

/** One mixer action's playback, by clip index (names may repeat or be empty). */
export interface AnimationActionState {
  clip: number;
  time: number;
  loop: number;
  repetitions: number;
  clampWhenFinished: boolean;
  /** Completed loop count (repetition progress / ping-pong phase). */
  loopCount: number;
  paused: boolean;
  enabled: boolean;
  timeScale: number;
  weight: number;
}

/** Mixer playback for the primary model and each extra model. */
export interface MaterialEditSnapshot {
  primary?: {state: ModelEditState | null; model: SceneGraphModel};
  extras?: Array<{state: ModelEditState | null; model: SceneGraphModel} | null>;
  owned?: Array<{tex: THREE.Texture; video?: HTMLVideoElement; facade?: SceneGraphTexture}>;
}

export interface AnimationPlaybackState {
  primary: AnimationActionState | null;
  extras: Array<AnimationActionState | null>;
  /** Identity of the extra models at capture (count + clip names). */
  extrasKey: string;
  playing: boolean;
  timeScale: number;
  /** Clamped (0..1 driven, e.g. interactivity door) animations by clip index. */
  clamped?: ClampedAnimState[];
  /** Appended blend layers (`appendAnimation`) by clip index. */
  appended?: AppendedAnimState[];
}

/** A clamped animation's progress (`playAnimation(name, {clamp: true})`). */
export interface ClampedAnimState {
  clip: number;
  u: number;
  targetU: number;
  durationSec: number;
  easing: string;
  running: boolean;
}

/** An appended blend layer's action state plus its repetition override. */
export interface AppendedAnimState {
  action: AnimationActionState;
  mode?: {loopMode: number; repetitionCount: number};
}

const easeU = (easing: string, u: number): number =>
  easing === 'easeInOut'
    ? u * u * (3 - 2 * u)
    : easing === 'easeOut'
      ? 1 - (1 - u) * (1 - u)
      : easing === 'easeIn'
        ? u * u
        : u;

const extrasKeyOf = (extras: Array<{cl: THREE.AnimationClip[]}>): string =>
  extras.map((e) => e.cl.map((c) => c.name).join(',')).join('|');

const snapAction = (
  act: THREE.AnimationAction | null | undefined,
  clips: THREE.AnimationClip[],
): AnimationActionState | null => {
  if (!act) return null;
  const clip = clips.indexOf(act.getClip());
  if (clip < 0) return null;
  return {
    clip,
    time: act.time,
    loop: act.loop,
    repetitions: act.repetitions,
    clampWhenFinished: act.clampWhenFinished,
    loopCount: (act as unknown as {_loopCount?: number})._loopCount ?? -1,
    paused: act.paused,
    enabled: act.enabled,
    timeScale: act.timeScale,
    weight: act.weight,
  };
};

const applyActionSnap = (
  mixer: THREE.AnimationMixer,
  clips: THREE.AnimationClip[],
  s: AnimationActionState,
): THREE.AnimationAction | null => {
  const clip = clips[s.clip];
  if (!clip) return null;
  const act = mixer.clipAction(clip);
  act.stopFading().stopWarping();
  act.setLoop(s.loop as THREE.AnimationActionLoopStyles, s.repetitions);
  act.clampWhenFinished = s.clampWhenFinished;
  act.timeScale = s.timeScale;
  act.weight = s.weight;
  act.play();
  act.time = s.time;
  if (s.loopCount >= 0) (act as unknown as {_loopCount: number})._loopCount = s.loopCount;
  act.enabled = s.enabled;
  act.paused = s.paused;
  return act;
};

const applyNorm = (v: THREE.Vector3, m: THREE.Matrix4): THREE.Vector3 =>
  v.applyNormalMatrix(_normMat.getNormalMatrix(m)).normalize();

const isEffectivelyVisible = (o: THREE.Object3D): boolean => {
  for (let cur: THREE.Object3D | null = o; cur; cur = cur.parent) {
    if (!cur.visible) return false;
  }
  return true;
};

const getCanvasRect = (
  canvas: HTMLCanvasElement | undefined,
): {left: number; top: number; width: number; height: number} => {
  const r = canvas?.getBoundingClientRect?.();
  return {
    left: r?.left ?? 0,
    top: r?.top ?? 0,
    width: r?.width || canvas?.width || 300,
    height: r?.height || canvas?.height || 150,
  };
};

const syncModelRoot = (
  root: THREE.Object3D | undefined,
  mat: Float32Array | undefined,
): void => {
  if (!root || !mat) return;
  root.matrix.fromArray(mat);
  root.updateMatrixWorld(true);
};

const readTriVerts = (mesh: THREE.Mesh, a: number, b: number, c: number): boolean => {
  const pos = mesh.geometry?.attributes?.position;
  if (!pos || a >= pos.count || b >= pos.count || c >= pos.count) return false;
  const gvp = (mesh as unknown as {getVertexPosition?: (i: number, v: THREE.Vector3) => void}).getVertexPosition;
  const rd = (i: number, v: THREE.Vector3) =>
    typeof gvp === 'function' ? gvp.call(mesh, i, v) : v.fromBufferAttribute(pos, i);
  rd(a, _triA);
  rd(b, _triB);
  rd(c, _triC);
  return true;
};

const toNum = (v: unknown): number =>
  typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN;

const parseDur = (v: unknown, t: number, fb: number): number => {
  if (typeof v === 'boolean') return v ? t : 0;
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s === 'true') return t;
  if (s === 'false') return 0;
  const n = toNum(v);
  return Number.isFinite(n) ? Math.max(0, n) : fb;
};

const resolveBlend = (
  v: {
    mixer: THREE.AnimationMixer | null;
    threeClips: THREE.AnimationClip[];
    animationName: string | null;
    activeAction: THREE.AnimationAction | null;
  },
  name: string,
): {b: BlendState; clip: THREE.AnimationClip; action: THREE.AnimationAction; name: string} | null => {
  if (!v.mixer) return null;
  const primary = v.animationName ?? v.activeAction?.getClip?.()?.name ?? null;
  const targetName = name || primary || '';
  if (!targetName || targetName === primary) return null;
  let clip: THREE.AnimationClip | null = null;
  for (let i = v.threeClips.length - 1; i >= 0; i--) {
    if (v.threeClips[i].name === targetName) {
      clip = v.threeClips[i];
      break;
    }
  }
  if (!clip) return null;
  const action = v.mixer.existingAction(clip) ?? v.mixer.clipAction(clip);
  return {b: getBlend(v), clip, action, name: targetName};
};

export interface EffectComposerInterface {
  setRenderer?(renderer: unknown): void;
  setMainScene?(scene: unknown): void;
  setMainCamera?(camera: unknown): void;
  setSize?(width: number, height: number, updateStyle?: boolean): void;
  beforeRender?(time: number, delta: number): void;
  render(deltaTime?: number): void;
}

export interface ExternalRendererFramingInfo {
  framedRadius: number;
  fieldOfViewAspect: number;
}

export interface ExternalRendererCamera {
  viewMatrix: number[];
  projectionMatrix: number[];
}

export interface RendererInterface {
  load(progressCallback: (progress: number) => void): Promise<ExternalRendererFramingInfo>;
  render(camera: ExternalRendererCamera): void;
  resize(width: number, height: number): void;
  dispose?(): void;
}

export interface ExtraModelLoadSpec {
  glb: GLBData;
  url: string;
  offset?: string | null;
  orientation?: string | null;
  scale?: string | null;
  animationName?: string | null;
  background?: boolean;
}

interface ExtraModelRuntimeEntry {
  r: THREE.Object3D;
  ms: THREE.Mesh[];
  // tslint:disable-next-line:no-any
  g: any;
  // tslint:disable-next-line:no-any
  p: any;
  m: SceneGraphModel | null;
  mx: THREE.AnimationMixer | null;
  cl: THREE.AnimationClip[];
  ac: THREE.AnimationAction | null;
  an: string | null;
  bg: boolean;
  o: [number, number, number];
  ro: [number, number, number];
  s: [number, number, number];
  gb: GLBData;
}

interface ViewPr5State {
  pm: THREE.Mesh[];
  em: ExtraModelRuntimeEntry[];
  ec: EffectComposerInterface | null;
  er: RendererInterface | null;
  et: number;
  lg: number;
}

const _vPr5 = new WeakMap<object, ViewPr5State>();
const vPr5 = (v: object): ViewPr5State => {
  let s = _vPr5.get(v);
  if (!s) {
    s = {pm: [], em: [], ec: null, er: null, et: 0, lg: 0};
    _vPr5.set(v, s);
  }
  return s;
};

const isGlassMesh = (m: THREE.Mesh): boolean => {
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  return mats.length > 0 && mats.every((mt) => Boolean((mt as THREE.Material)?.transparent));
};

const pickAnimClip = (
  clips: THREE.AnimationClip[],
  name: string | null | undefined,
): THREE.AnimationClip | undefined => {
  if (!clips.length) return undefined;
  if (name != null && name !== '') {
    const byName = clips.find((c) => c.name === name);
    if (byName) return byName;
    const idx = Number(name);
    if (Number.isInteger(idx) && idx >= 0 && idx < clips.length) return clips[idx];
  }
  return clips[0];
};

const clearExtraEntries = (v: ThreeJsView, disposeSubtree: (o: THREE.Object3D) => void): void => {
  const st = vPr5(v);
  for (const em of st.em) {
    if (em.mx) { em.mx.stopAllAction(); em.mx.uncacheRoot(em.mx.getRoot()); }
    em.m?.dispose();
    em.r.parent?.remove(em.r);
    disposeSubtree(em.r);
  }
  st.em = [];
};

const viewPxSize = (v: ThreeJsView, dpr: number, w: number, h: number): [number, number] => [
  Math.ceil(w * dpr),
  Math.ceil(h * dpr),
];

export class ThreeJsView implements WebSceneRenderer {
  public static registerPlugin(plugin: ThreeLivePlugin): void {
    registerPlugin(plugin);
  }

  public static registerDecoder(type: string, decoder: MeshDecoder): void {
    registerDecoder(type, decoder);
  }

  public static getDecoder(type: string): MeshDecoder | undefined {
    return getDecoder(type);
  }

  public readonly backendName = 'threejs';
  /** Host three.js classes for a la carte plugins (avoids a second three copy). */
  public readonly three = THREE;
  public readonly supportsInstanceOffsets = true;
  public canvas: HTMLCanvasElement;
  public container: HTMLElement;
  public opts: ViewOptions;
  public readonly gl: WebGL2RenderingContext | null = null;

  // Compatibility fields exposed for portable plugins (`layers`, `section`,
  // `interactivity`, `walkthrough`, `ai-select`, `xr-live`, `splat-loader`).
  // tslint:disable-next-line:no-any
  public gltf: any = null;
  // tslint:disable-next-line:no-any
  public meshes: any[] = [];
  // tslint:disable-next-line:no-any
  public backdropMeshes: any[] = [];
  /** Bounding sphere of every loaded mesh (incl. `boundsIgnore`), for near-plane fitting. */
  private initialCustomTarget: [number, number, number] | null = null;
  private renderSphere: {center: [number, number, number]; radius: number} | null = null;
  public bounds: RendererBounds = {
    min: [-0.5, -0.5, -0.5],
    max: [0.5, 0.5, 0.5],
    center: [0, 0, 0],
    radius: 1,
  };
  public animations: AnimationClip[] = [];
  public worldMatrices: Float32Array[] = [];
  public initialNodeTransforms: Array<{
    translation: [number, number, number];
    rotation: [number, number, number, number];
    scale: [number, number, number];
  }> = [];
  public cutawayEnabled = true;
  public turntableRotation = 0;
  public stereoSBS = false;
  public viewMatrix = mat4Create();
  public activeViewMatrix: Float32Array | null = null;
  public projMatrix = mat4Create();
  public activeProjMatrix: Float32Array | null = null;
  public activeViewport: [number, number, number, number] | null = null;
  public xrRigMatrix: Float32Array | null = null;
  public lights: Array<{
    type: string;
    direction?: number[];
    position?: number[];
    color?: number[];
    intensity?: number;
    worldSpace?: boolean;
  }> = [];
  public xrDepthState: {
    enabled: boolean;
    texture: WebGLTexture | null;
    uvTransform: Float32Array;
    rawValueToMeters: number;
    format?: 0 | 1;
    textureType?: 'texture' | 'texture-array';
    layer?: number;
    depthNear?: number;
    depthFar?: number;
    depthViewProj?: Float32Array | null;
  } = {
    enabled: false,
    texture: null,
    uvTransform: mat4Create(),
    rawValueToMeters: 0.001,
    format: 0,
  };
  // tslint:disable-next-line:no-any
  public onBeforeRenderXRView?: (xrView: any) => void;

  // Three.js core objects
  public renderer: THREE.WebGLRenderer;
  public backendType: 'webgl2' | 'webgpu' = 'webgl2';
  public readonly isWebGPURenderer: boolean = false;
  public readonly backendReadyPromise: Promise<void>;
  private backendReady = true;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  private xrCamera = new THREE.PerspectiveCamera();
  private modelRoot: THREE.Group;
  private syntheticLocalRoot: THREE.Group;
  private worldSpaceRoot: THREE.Group;
  private backdropRoot: THREE.Group;
  private loader: GLTFLoader;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private defaultEnvTarget: THREE.WebGLRenderTarget | null = null;
  private legacyEnvTarget: THREE.WebGLRenderTarget | null = null;
  private customEnvTarget: THREE.WebGLRenderTarget | null = null;
  private hasCustomEnv = false;
  private customEnvSource: THREE.Texture | null = null;
  private customSkyboxTexture: THREE.Texture | null = null;
  private envLoadSeq = 0;
  private skyboxLoadSeq = 0;
  private backdropLoadSeq = 0;
  private textureLoader = new THREE.TextureLoader();
  public environmentSource: string | HTMLImageElement | ImageBitmap | null = null;
  public environmentTexture: THREE.Texture | null = null;
  public skyboxTexture: THREE.Texture | null = null;
  public xrSessionActive = false;
  public followTarget: [number, number, number] | null = null;
  private followActive = false;
  private followNodeName: string | null = null;
  private distanceMode: 'auto' | 'relative' | 'absolute' = 'auto';
  public modelRootMatrix = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);
  private lastAppliedTurntable = 0;
  // Turntable pivot (XZ) the current `modelRootMatrix` yaw was built about.
  private lastAppliedPivotX = 0;
  private lastAppliedPivotZ = 0;
  // Turntable sweep the studio key-light shadow frustum was last fitted to.
  private lastShadowSwing = {x: 0, z: 0, pad: 0};
  private studioLights: THREE.Group;
  private studioHemiLight: THREE.HemisphereLight;
  private studioKeyLight: THREE.DirectionalLight;
  private studioFillLight: THREE.DirectionalLight;
  private shadowMapsMode: ShadowMapsMode = 'auto';
  private daylightGroup: THREE.Group;
  private daylightSun: THREE.DirectionalLight;
  private daylightHemi: THREE.HemisphereLight;
  private daylightSkyDome: THREE.Mesh | null = null;
  private daylightSkyMat: THREE.ShaderMaterial | null = null;
  private daylightEnvTarget: THREE.WebGLRenderTarget | null = null;
  private daylightPmremTimer: ReturnType<typeof setTimeout> | null = null;
  private daylightBgColor = new THREE.Color();
  private hasSceneLights = false;
  private timeOfDay: number | null = null;
  private sunAzimuth = 145;
  private daylightLamps: DaylightLampsMode = 'auto';
  private sceneMoods: MoodCatalog = {};
  private activeMoodRaw: string | number | MoodPresetInput | null = null;
  private activeMoodPreset: MoodPreset | null = null;
  private activeMoodExposure: number | null = null;
  private dlEnvScale: number | null = null;
  private dlGlassAtten = 1;
  private envDielec: number | null = null;
  private sceneLightEntries: Array<{
    light: THREE.Light;
    originalIntensity: number;
    originalDecay: number | null;
    trait: LightingTraitOptions | null;
  }> = [];
  private selfTaggedFixtureEntries: Array<{
    mesh: THREE.Mesh;
    trait: LightingTraitOptions;
  }> = [];
  private originalEmissiveIntensities = new Map<THREE.Material, number>();
  private planarMirrors = new PlanarMirrorController();
  private xrEstimateDirLight: THREE.DirectionalLight;
  private xrLightProbe: THREE.LightProbe;
  private mixer: THREE.AnimationMixer | null = null;
  private mixerFinishedHandler: ((ev: any) => void) | null = null;
  private mixerLoopCb: ((ev: any) => void) | null = null;
  private threeClips: THREE.AnimationClip[] = [];
  private activeAction: THREE.AnimationAction | null = null;
  private clampedAnims = new Map<
    string,
    {
      clip: THREE.AnimationClip;
      action: THREE.AnimationAction;
      u: number;
      targetU: number;
      durationSec: number;
      easing: string;
      running: boolean;
      targetNodeMasks: Array<readonly [number, number]>;
    }
  >();
  private clipNodeMaskCache = new WeakMap<THREE.AnimationClip, Array<readonly [number, number]>>();
  private sceneModel: SceneGraphModel | null = null;
  private sceneModelMeshArr: THREE.Mesh[] | null = null;
  private activeVideoCount = 0;
  private createdVideos = new Set<HTMLVideoElement>();
  private createdTextures = new Set<THREE.Texture>();
  private createdTextureFacades = new Map<THREE.Texture, SceneGraphTexture>();
  private manualKtx2Loader: unknown = null;
  private playingAnimation = false;
  private animationName: string | null = null;
  private autoplay = false;
  private raycaster = new THREE.Raycaster();
  private vpMatrix = mat4Create();
  private tmpMat4 = new THREE.Matrix4();
  private tmpMat4B = new THREE.Matrix4();
  private tmpMat4C = new THREE.Matrix4();
  private tmpColor = new THREE.Color();

  // Camera / orbit state (matching ThreeView spherical conventions)
  private currTheta = DEFAULT_THETA;
  private targetTheta = DEFAULT_THETA;
  private initialTheta = DEFAULT_THETA;
  private currPhi = DEFAULT_PHI;
  private targetPhi = DEFAULT_PHI;
  private initialPhi = DEFAULT_PHI;
  private currDistance = 2.5;
  private targetDistance = 2.5;
  private initialDistance = 2.5;
  private userAdjustedDistance = false;
  private requestedInitialDistance: {
    distance?: number;
    distancePercent?: number;
    zoom?: number;
  } | null = null;
  private customTarget: [number, number, number] | null = null;
  private fovDeg = DEFAULT_FOV_DEG;
  private idealAspect = 1;
  // Bounding-sphere radius measured about the camera target at load
  // (`<model-viewer>` ModelScene.updateFraming()); `null` = `bounds.radius`.
  private framingRadius: number | null = null;
  private cameraFitFill: number | null = null;
  private cameraProjection: 'perspective' | 'orthographic' = 'perspective';
  private orthoCamera: THREE.OrthographicCamera | null = null;
  private animationTimeScale = 1;
  private animationCurrentTimeSec = 0;
  private minThetaLimit?: number;
  private maxThetaLimit?: number;
  private minPhiLimit?: number;
  private maxPhiLimit?: number;
  private minDistanceLimit?: number;
  private maxDistanceLimit?: number;

  // Interaction & animation loop
  private autoRotate = false;
  private autoRotateSpeed = DEFAULT_ROTATION_SPEED;
  private autoRotateDelay = 3000;
  private lastInteractTime = -Infinity;
  private interactive = true;
  private disableZoom = false;
  private disablePan = false;
  private disableTap = false;
  private orbitSensitivity = 1;
  private zoomSensitivity = 1;
  private panSensitivity = 1;
  private inputSensitivity = 1;
  private minFovDeg = 1;
  private gltfRoot: THREE.Object3D | null = null;
  public extraUrls: string[] = [];
  public boundsAndShadowDirty = false;
  private modelOrientation = [0, 0, 0];
  private modelScale = [1, 1, 1];
  private skyboxHeight = 0;
  private groundedSkybox: THREE.Mesh | null = null;
  /** `true` once the element sets min / max field of view (upstream zoom). */
  private fovZoom = false;
  private maxFovDeg = 179;
  private lastRenderScaleKey = '';
  private interpolationDecay = 100;
  private dragging = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private activePointers = new Map<
    number,
    {x: number; y: number; pointerType: string}
  >();
  private prevPinchDist: number | null = null;
  private wasMultiTouch = false;
  private touchActionMode = 'pan-y';
  private gestureAxisLock: 'none' | 'orbit' | 'scroll' = 'none';
  private rafId: number | null = null;
  private inRafTick = false;
  private running = false;
  private paused = false;
  private renderDirty = true;
  private autoRotateWakeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFrameTime = 0;
  private destroyed = false;
  /** Bumped per model load; a superseded in-flight parse must not add its root. */
  private glbLoadGeneration = 0;
  private frameErrorWarned = false;
  private dynamicDprScale = 1.0;
  private renderTimeEmaMs = 0;
  private slowFrameStreak = 0;
  private fastFrameStreak = 0;
  private renderedAtReducedDpr = false;
  private lastCssWidth = 300;
  private lastCssHeight = 150;
  private cameraReadyForCallbacks = false;
  private lastReportedTheta = NaN;
  private lastReportedPhi = NaN;
  private lastReportedDistance = NaN;
  private lastReportedTurntable = NaN;
  private lastReportedTargetX = NaN;
  private lastReportedTargetY = NaN;
  private lastReportedTargetZ = NaN;
  private lastReportedFov = NaN;
  private lastReportedProjection: 'perspective' | 'orthographic' = 'perspective';
  private pendingCameraChangeSource: 'user-interaction' | 'automatic' | 'none' =
    'none';
  /** `'automatic'` while `interact()` drives synthetic (altKey) touches. */
  private inputSource: 'user-interaction' | 'automatic' = 'user-interaction';
  /** `<model-viewer>` pan state: meters-per-pixel scale (0 = not panning). */
  private panPerPixel = 0;
  private panProj = [0, 0, 0, 0, 0];
  private tapRecenter = false;
  private pointerDownTime = 0;
  /** Smoothed `camera-target` goal (tap-to-recenter). */
  private targetGoal: number[] | null = null;
  private onContextMenuBound!: (e: Event) => void;

  // Appearance state
  private exposure = 1.0;
  public adaptiveExposure = new AdaptiveExposureController();
  private meterTarget: THREE.WebGLRenderTarget | null = null;
  private meterPixels = new Uint8Array(16 * 16 * 4);
  private meterPbos: [WebGLBuffer, WebGLBuffer] | null = null;
  private meterFences: [WebGLSync | null, WebGLSync | null] = [null, null];
  private meterPboIndex = 0;
  private lastMeterTimeMs = 0;
  private toneMappingMode: ToneMappingMode = 'neutral';
  private shadowIntensity = 0;
  private shadowSoftness = 1;
  private maxDpr = 2;
  private _clearColor: [number, number, number, number] = [0, 0, 0, 0];
  private selectedMeshNames = new Set<string>();
  private variantName: string | null = null;
  // tslint:disable-next-line:no-any
  private gltfParser: any = null;
  private clippingPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  private clippingActive = false;
  private readonly compressionLoaders = new CompressionLoaderManager();
  private readonly contactShadow = new StudioContactShadow();
  private readonly postProcessing = new ThreePostProcessingController();
  /** Whether screen-space AO was applied in the most recent mono frame. */
  private lastAOApplied = false;
  private overrideSectionPlane: {
    normal: readonly [number, number, number];
    constant: number;
  } | null = null;
  private pendingLoadPromise: Promise<void> = Promise.resolve();
  private meshObjects: THREE.Mesh[] = [];
  private nodeObjects: Array<THREE.Object3D | null> = [];
  private syncOrder: Array<
    {kind: 'nonMesh'; nodeIdx: number} | {kind: 'mesh'; meshIdx: number}
  > = [];
  private lastNodeWorldMatrices: Array<Float32Array | null> = [];
  private syntheticMeshMap = new Map<object, SyntheticMeshRecord>();
  private originalEmissives = new Map<THREE.Material, THREE.Color>();
  private meshMobilities = new Map<THREE.Mesh, MobilityMode>();
  public hasDynamicMeshes = false;
  // Optional upstream `three-mesh-bvh` constructor supplied via `enableMeshBVH()`
  // or auto-detected via `BufferGeometry.prototype.computeBoundsTree`.
  // tslint:disable-next-line:no-any
  private meshBVHConstructor: (new (geometry: THREE.BufferGeometry) => any) | null = null;
  private bvhGeometries = new Set<THREE.BufferGeometry>();

  // Bound event listeners
  private onPointerDownBound: (e: PointerEvent) => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerUpBound: (e: PointerEvent) => void;
  private onPointerCancelBound: (e: PointerEvent) => void;
  private onWheelBound: (e: WheelEvent) => void;

  public get clearColor(): [number, number, number, number] {
    return this._clearColor;
  }

  public set clearColor(rgba: [number, number, number, number]) {
    if (!Array.isArray(rgba) || rgba.length < 3) return;
    this._clearColor = [
      Number(rgba[0]) || 0,
      Number(rgba[1]) || 0,
      Number(rgba[2]) || 0,
      rgba.length >= 4 ? Number(rgba[3]) : 1,
    ];
    this.renderer?.setClearColor?.(
      this.tmpColor.setRGB(
        this._clearColor[0],
        this._clearColor[1],
        this._clearColor[2],
      ),
      this._clearColor[3],
    );
  }

  constructor(
    container: HTMLElement,
    canvasOrOpts?: HTMLCanvasElement | ViewOptions,
    maybeOpts?: ViewOptions,
  ) {
    this.container = container;
    let canvas: HTMLCanvasElement | undefined;
    let opts: ViewOptions;
    if (
      canvasOrOpts &&
      typeof (canvasOrOpts as HTMLCanvasElement).getContext === 'function'
    ) {
      canvas = canvasOrOpts as HTMLCanvasElement;
      opts = maybeOpts ?? {};
    } else {
      opts = (canvasOrOpts as ViewOptions | undefined) ?? maybeOpts ?? {};
      canvas = opts.canvas;
    }
    if (!canvas) {
      const existing =
        (typeof container?.shadowRoot?.querySelector === 'function'
          ? container.shadowRoot.querySelector<HTMLCanvasElement>('canvas')
          : null) ??
        (typeof container?.querySelector === 'function'
          ? container.querySelector<HTMLCanvasElement>('canvas')
          : null);
      if (existing) {
        canvas = existing;
      } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
        canvas = document.createElement('canvas');
        if (canvas.style) {
          canvas.style.cssText =
            'width:100%;height:100%;display:block;touch-action:pan-y';
        }
        container?.prepend?.(canvas);
      } else {
        canvas = {width: 300, height: 150, style: {}} as unknown as HTMLCanvasElement;
      }
    }
    this.canvas = canvas;
    this.opts = opts;

    this.maxDpr =
      typeof opts.maxDpr === 'number' && opts.maxDpr > 0 ? opts.maxDpr : 2;
    this.adaptiveExposure.configure({
      min: opts.exposureMin,
      max: opts.exposureMax,
      speed: opts.exposureSpeed,
    });
    const parsedExposure = parseExposureValue(opts.exposure, 1.0);
    this.adaptiveExposure.setMode(parsedExposure);
    this.exposure = this.adaptiveExposure.currentExposure;
    this.timeOfDay = parseTimeOfDay(opts.timeOfDay);
    this.sunAzimuth = parseSunAzimuth(opts.sunAzimuth, 145);
    this.daylightLamps = parseDaylightLampsMode(opts.daylightLamps);
    if (opts.mood !== undefined && opts.mood !== null) {
      this.activeMoodRaw = opts.mood as string | number | MoodPresetInput;
      this.activeMoodPreset = parseMoodPreset(this.activeMoodRaw, this.sceneMoods);
      if (this.activeMoodPreset) {
        if (
          this.activeMoodPreset.timeOfDay !== undefined &&
          this.activeMoodPreset.timeOfDay !== null
        ) {
          this.timeOfDay = this.activeMoodPreset.timeOfDay;
        } else if (this.timeOfDay === null) {
          this.timeOfDay = 12;
        }
      }
    }
    this.toneMappingMode = normalizeToneMapping(opts.toneMapping ?? 'neutral');
    this.shadowIntensity = opts.shadowIntensity ?? 0;
    this.shadowSoftness = opts.shadowSoftness ?? 1;
    this.shadowMapsMode = opts.shadowMaps ?? 'auto';
    this.contactShadow.setParams(
      this.shadowMapsMode === 'off' ? 0 : this.shadowIntensity,
      this.shadowSoftness,
    );
    this.autoRotate = Boolean(opts.autoRotate);
    this.autoRotateSpeed = opts.autoRotateSpeed ?? DEFAULT_ROTATION_SPEED;
    this.autoRotateDelay = opts.autoRotateDelay ?? 3000;
    this.autoplay = Boolean(opts.autoplay);
    this.animationName = opts.animationName ?? null;
    this.variantName = opts.variantName ?? null;
    this.fovDeg = opts.fieldOfView ?? DEFAULT_FOV_DEG;
    this.cameraFitFill = opts.cameraFitFill ?? null;
    if (opts.distanceMode) this.distanceMode = opts.distanceMode;
    if (opts.cameraTarget) {
      this.customTarget = [...opts.cameraTarget];
      this.initialCustomTarget = [...opts.cameraTarget];
    }
    if (opts.minCameraOrbit || opts.maxCameraOrbit) {
      this.setOrbitLimits({
        minTheta: opts.minCameraOrbit?.theta,
        maxTheta: opts.maxCameraOrbit?.theta,
        minPhi: opts.minCameraOrbit?.phi,
        maxPhi: opts.maxCameraOrbit?.phi,
        minDistance: opts.minCameraOrbit?.distance,
        maxDistance: opts.maxCameraOrbit?.distance,
      });
    }
    if (opts.clearColor) this._clearColor = [...opts.clearColor];

    // Initialize Three.js renderer via pluggable backend factory (WebGLRenderer
    // by default; WebGPURenderer with automatic WebGLBackend fallback in
    // `three-live/webgpu`).
    const backendFactory: ThreeRendererBackendFactory =
      (opts as ViewOptions & {backendFactory?: ThreeRendererBackendFactory})
        .backendFactory ?? createThreeRendererBackend;
    const backendHandle = backendFactory(canvas, true);
    this.renderer = backendHandle.renderer;
    this.backendType = backendHandle.backendType;
    this.isWebGPURenderer = Boolean(
      backendHandle.isWebGPURenderer ||
        (this.renderer as {isWebGPURenderer?: boolean}).isWebGPURenderer,
    );
    const extractWebGLContext = (
      r: THREE.WebGLRenderer,
    ): WebGL2RenderingContext | null => {
      // Never call `getContext()` on an uninitialized WebGPURenderer or an
      // active WebGPUBackend — calling it prematurely locks the canvas to
      // `'webgpu'` and attempts `GPUCanvasContext.configure({device: undefined})`.
      // tslint:disable-next-line:no-any
      const anyR = r as any;
      if (anyR?.backend?.isWebGPUBackend) return null;
      const ctx = anyR?.getContext?.();
      return ctx && typeof ctx.createShader === 'function'
        ? (ctx as WebGL2RenderingContext)
        : null;
    };
    this.backendReady = !backendHandle.isAsync;
    this.gl = this.backendReady ? extractWebGLContext(this.renderer) : null;

    const configureRendererState = () => {
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
      this.applyEffectiveExposure();
      this.renderer.shadowMap.enabled =
        this.shadowMapsMode !== 'off' &&
        (this.shadowMapsMode === 'pcf' ||
          this.shadowMapsMode === 'pcss' ||
          this.shadowIntensity > 0);
      this.renderer.shadowMap.type =
        this.shadowMapsMode === 'pcf'
          ? THREE.PCFShadowMap
          : this.shadowMapsMode === 'pcss'
            ? THREE.VSMShadowMap
            : this.isWebGPURenderer
              ? THREE.PCFShadowMap
              : THREE.PCFSoftShadowMap;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.shadowMap.needsUpdate = true;
      this.renderer.localClippingEnabled = true;
      this.renderer.setClearColor(
        new THREE.Color(
          this._clearColor[0],
          this._clearColor[1],
          this._clearColor[2],
        ),
        this._clearColor[3],
      );
    };
    configureRendererState();

    this.backendReadyPromise = backendHandle.ready.then(() => {
      if (this.destroyed) return;
      if (backendHandle.renderer !== this.renderer) {
        this.renderer = backendHandle.renderer;
        configureRendererState();
      }
      this.backendType = backendHandle.backendType;
      this.gl = extractWebGLContext(this.renderer);
      this.backendReady = true;
      if (backendHandle.isAsync) {
        this.initDefaultEnvironment();
        this.resize();
        this.invalidateShadowMap();
        this.requestRender();
      }
      // Observe GPUDevice.lost on native WebGPU backend (mirrors webglcontextlost).
      // tslint:disable-next-line:no-any
      const gpuDevice = (this.renderer as any)?.backend?.device;
      if (gpuDevice?.lost && typeof gpuDevice.lost.then === 'function') {
        gpuDevice.lost.then((info: {reason?: string; message?: string}) => {
          if (this.destroyed || info?.reason === 'destroyed') return;
          this.contextLost = true;
          this.stop();
        });
      }
    });
    this.pendingLoadPromise = this.backendReadyPromise;

    this.scene = new THREE.Scene();
    this.modelRoot = new THREE.Group();
    this.modelRoot.name = '__three_live_model_root__';
    this.modelRoot.matrixAutoUpdate = false;
    this.scene.add(this.modelRoot);

    this.syntheticLocalRoot = new THREE.Group();
    this.syntheticLocalRoot.name = '__three_live_synthetic_local__';
    this.modelRoot.add(this.syntheticLocalRoot);

    this.worldSpaceRoot = new THREE.Group();
    this.worldSpaceRoot.name = '__three_live_world_space__';
    this.scene.add(this.worldSpaceRoot);

    this.backdropRoot = new THREE.Group();
    this.backdropRoot.name = '__three_live_backdrop__';
    this.scene.add(this.backdropRoot);

    this.camera = new THREE.PerspectiveCamera(this.fovDeg, 1, 0.01, 1000);
    this.xrCamera.matrixAutoUpdate = false;

    // Default studio lighting + PMREM neutral/legacy EnvironmentScene (matches
    // <model-viewer> PBR IBL). Once PMREM initializes, analytical fill lights
    // dial down to avoid double-lighting washout.
    this.studioLights = new THREE.Group();
    this.studioHemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.8);
    this.studioHemiLight.position.set(0, 10, 0);
    this.studioKeyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    this.studioKeyLight.position.set(4, 8, 6);
    this.studioKeyLight.castShadow = this.renderer.shadowMap.enabled;
    this.studioKeyLight.shadow.mapSize.set(1024, 1024);
    this.studioKeyLight.shadow.bias = -0.0005;
    this.studioKeyLight.shadow.normalBias = 0.015;
    this.studioKeyLight.shadow.radius =
      this.shadowMapsMode === 'pcss' ? 4 : this.shadowMapsMode === 'pcf' ? 1 : 2;
    this.studioKeyLight.shadow.blurSamples =
      this.shadowMapsMode === 'pcss' ? 12 : 8;
    this.studioFillLight = new THREE.DirectionalLight(0xdbeafe, 0.6);
    this.studioFillLight.position.set(-5, 3, -4);
    this.studioLights.add(
      this.studioHemiLight,
      this.studioKeyLight,
      this.studioKeyLight.target,
      this.studioFillLight,
    );
    this.scene.add(this.studioLights);

    // Physical time-of-day rig (hidden unless `time-of-day` != 'off')
    this.daylightGroup = new THREE.Group();
    this.daylightGroup.name = '__three_live_daylight__';
    this.daylightGroup.visible = false;
    this.daylightHemi = new THREE.HemisphereLight(0x88b8ff, 0x444444, 0.9);
    this.daylightSun = new THREE.DirectionalLight(0xffffff, 2.5);
    this.daylightSun.castShadow = this.renderer.shadowMap.enabled;
    this.daylightSun.shadow.mapSize.set(1024, 1024);
    this.daylightSun.shadow.bias = -0.0005;
    this.daylightGroup.add(
      this.daylightHemi,
      this.daylightSun,
      this.daylightSun.target,
    );
    this.scene.add(this.daylightGroup);
    if (this.timeOfDay !== null) {
      this.applyDaylight();
    }

    // WebXR light-estimation directional light & SH probe (inactive until populated)
    this.xrEstimateDirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    this.xrEstimateDirLight.visible = false;
    this.scene.add(this.xrEstimateDirLight);
    this.xrLightProbe = new THREE.LightProbe();
    this.xrLightProbe.visible = false;
    this.scene.add(this.xrLightProbe);

    if (this.backendReady) {
      this.initDefaultEnvironment();
    }
    if (opts.environmentImage) {
      this.setEnvironmentImage(opts.environmentImage).catch(() => {});
    }

    this.loader = new GLTFLoader();

    if (opts.camera) {
      this.setInitialCamera(
        opts.camera.theta,
        opts.camera.phi,
        opts.camera.distance,
        opts.camera.zoom,
      );
    }

    this.onPointerDownBound = (e) => this.handlePointerDown(e);
    this.onPointerMoveBound = (e) => this.handlePointerMove(e);
    this.onPointerUpBound = (e) => this.handlePointerUp(e);
    this.onPointerCancelBound = (e) => this.handlePointerUp(e);
    this.onWheelBound = (e) => this.handleWheel(e);

    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('pointerdown', this.onPointerDownBound);
      canvas.addEventListener('pointermove', this.onPointerMoveBound);
      canvas.addEventListener('pointerup', this.onPointerUpBound);
      canvas.addEventListener('pointercancel', this.onPointerCancelBound);
      canvas.addEventListener('wheel', this.onWheelBound, {passive: false});
      canvas.addEventListener(
        'contextmenu',
        (this.onContextMenuBound = (e: Event) => {
          if (this.interactive && !this.disablePan) {
            e.preventDefault();
          } else if (this.disablePan) {
            this.cancelActivePointers();
          }
        }),
      );
    }

    this.resize();
    this.updateCameraTransform();
    const initTarget = this.followTarget ?? this.customTarget ?? this.bounds.center;
    this.lastReportedTheta = this.currTheta;
    this.lastReportedPhi = this.currPhi;
    this.lastReportedDistance = this.currDistance;
    this.lastReportedTurntable = this.turntableRotation;
    this.lastReportedTargetX = initTarget[0];
    this.lastReportedTargetY = initTarget[1];
    this.lastReportedTargetZ = initTarget[2];
    this.lastReportedFov = this.fovDeg;
    this.lastReportedProjection = this.cameraProjection;
    this.cameraReadyForCallbacks = true;

    if (opts.autoStart !== false) {
      this.start();
    }
  }

  public getGLContext(): WebGL2RenderingContext | null {
    return (this.renderer.getContext?.() as WebGL2RenderingContext | null) ?? this.gl;
  }

  public loadModel(data: GLBData | ArrayBuffer | ArrayBufferView): Promise<void> {
    return this.loadGLBData(toGLBData(data));
  }

  public async loadGLB(
    data: ArrayBuffer | Uint8Array,
    limits?: HostSceneLimits,
  ): Promise<void> {
    const buf =
      data instanceof Uint8Array
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : data;
    const parsed = parseGLB(buf as ArrayBuffer);
    return this.loadGLBBuffer(buf as ArrayBuffer, parsed, limits);
  }

  public async loadGLBData(
    glbData: GLBData,
    limits?: HostSceneLimits,
  ): Promise<void> {
    // In-memory GLBData (sandbox output, AI-edit hot reloads) goes straight to
    // GLTFLoader without packing a .glb and re-parsing its JSON.
    return this.loadGLBBuffer(null, glbData, limits);
  }

  private sanitizeGltfExternalUris(glbData: GLBData): boolean {
    const gltf = glbData?.gltf;
    if (!gltf || typeof gltf !== 'object') return false;
    let stripped = false;
    const isExternalUri = (uri: string): boolean => {
      const lower = uri.trim().toLowerCase();
      return !lower.startsWith('data:') && !lower.startsWith('blob:');
    };
    if (Array.isArray(gltf.images)) {
      for (const img of gltf.images) {
        if (!img || typeof img.uri !== 'string') continue;
        const safe = sanitizeTextureUri(img.uri);
        if (!safe) {
          delete img.uri;
          stripped = true;
          continue;
        }
        if (
          isExternalUri(safe) &&
          !checkPluginCapability(this.container, 'remote_content', 'gltfImageUri', {
            url: safe,
          })
        ) {
          delete img.uri;
          stripped = true;
        }
      }
    }
    if (Array.isArray(gltf.buffers)) {
      for (const b of gltf.buffers) {
        if (!b || typeof b.uri !== 'string') continue;
        if (
          isExternalUri(b.uri) &&
          !checkPluginCapability(this.container, 'remote_content', 'gltfBufferUri', {
            url: b.uri,
          })
        ) {
          delete b.uri;
          stripped = true;
        }
      }
    }
    return stripped;
  }

  private async loadGLBBuffer(
    buf: ArrayBuffer | null,
    glbData: GLBData,
    limits?: HostSceneLimits,
  ): Promise<void> {
    // clearScene() also bumps the generation (cancelling in-flight parses);
    // capture ours after it.
    this.clearScene();
    const generation = ++this.glbLoadGeneration;
    this.gltf = glbData.gltf ?? null;

    // Enforce HostSceneLimits (e.g. SANDBOX_HOST_SCENE_LIMITS) before GPU upload
    if (limits && this.gltf) {
      const meshCount = Array.isArray(this.gltf.meshes)
        ? this.gltf.meshes.length
        : 0;
      const texCount = Array.isArray(this.gltf.images)
        ? this.gltf.images.length
        : 0;
      if (meshCount > limits.maxMeshes) {
        throw new Error(
          `Scene exceeds maxMeshes limit (${meshCount} > ${limits.maxMeshes})`,
        );
      }
      if (texCount > limits.maxTextures) {
        throw new Error(
          `Scene exceeds maxTextures limit (${texCount} > ${limits.maxTextures})`,
        );
      }
      let totalVerts = 0;
      let totalIndices = 0;
      const accessors = Array.isArray(this.gltf.accessors)
        ? this.gltf.accessors
        : [];
      for (const mesh of this.gltf.meshes ?? []) {
        for (const prim of mesh.primitives ?? []) {
          const posIdx = prim.attributes?.POSITION;
          if (typeof posIdx === 'number' && accessors[posIdx]) {
            totalVerts += Number(accessors[posIdx].count) || 0;
          }
          if (typeof prim.indices === 'number' && accessors[prim.indices]) {
            totalIndices += Number(accessors[prim.indices].count) || 0;
          }
        }
      }
      if (totalVerts > limits.maxVertices) {
        throw new Error(
          `Scene exceeds maxVertices limit (${totalVerts} > ${limits.maxVertices})`,
        );
      }
      if (totalIndices > limits.maxIndices) {
        throw new Error(
          `Scene exceeds maxIndices limit (${totalIndices} > ${limits.maxIndices})`,
        );
      }
    }

    // Gate external glTF image/buffer URIs synchronously before handing to GLTFLoader.
    if (this.sanitizeGltfExternalUris(glbData)) {
      buf = null;
    }

    if (typeof glbData.exposure === 'number' && Number.isFinite(glbData.exposure)) {
      this.setExposure(glbData.exposure);
    }

    // Lazily wire configured Draco / KTX2 / Meshopt decoders only when needed.
    const decoders = this.compressionLoaders.preload(this.gltf, this.container);
    if (decoders) await decoders;
    // A newer load (or clearScene) ran while decoders loaded: `this.gltf` is
    // no longer ours, so stop before touching loader state or pendingLoadPromise.
    if (generation !== this.glbLoadGeneration) return;
    this.compressionLoaders.prepareForGltf(
      this.gltf,
      this.loader,
      this.renderer,
      this.container,
    );

    // Strip optional KHR_texture_basisu when no KTX2Loader is configured and
    // textures have standard fallback sources, matching glTF 2.0 spec behavior.
    if (
      this.gltf &&
      !(this.loader as unknown as {ktx2Loader?: unknown}).ktx2Loader &&
      Array.isArray(this.gltf.extensionsUsed) &&
      this.gltf.extensionsUsed.includes('KHR_texture_basisu') &&
      !(
        Array.isArray(this.gltf.extensionsRequired) &&
        this.gltf.extensionsRequired.includes('KHR_texture_basisu')
      ) &&
      Array.isArray(this.gltf.textures) &&
      this.gltf.textures.every(
        (t: {source?: number; extensions?: Record<string, unknown>}) =>
          !t?.extensions?.KHR_texture_basisu || t.source !== undefined,
      )
    ) {
      this.gltf.extensionsUsed = this.gltf.extensionsUsed.filter(
        (e: string) => e !== 'KHR_texture_basisu',
      );
      for (const t of this.gltf.textures) {
        if (t?.extensions?.KHR_texture_basisu) {
          delete t.extensions.KHR_texture_basisu;
        }
      }
      buf = null;
    }

    const p = new Promise<void>((resolve, reject) => {
      (buf
        ? new Promise<GLTF>((res, rej) => this.loader.parse(buf, '', res, rej))
        : parseGLBDataWithLoader(this.loader, glbData)
      ).then(
        (gltfResult) => {
          if (this.destroyed) {
            resolve();
            return;
          }
          if (generation !== this.glbLoadGeneration) {
            // A newer load (or clearScene) started while this one was parsing
            // (rapid `src` swaps, context-restore reloads, src removal): drop
            // this never-rendered result instead of adding a second model root.
            if (gltfResult.scene) this.disposeDiscardedRoot(gltfResult.scene);
            resolve();
            return;
          }
          const root = gltfResult.scene ?? new THREE.Group();
          this.gltfRoot = root;
          this.applyModelTransform();
          this.modelRoot.add(root);
          this.modelRoot.matrix.fromArray(this.modelRootMatrix);
          this.modelRoot.updateMatrixWorld(true);

          // Collect node associations from GLTFLoader so nodeIndex & worldMatrices
          // align 1:1 with `gltf.nodes` (required by LodController, InteractivityVM, etc.).
          const associations: Map<
            THREE.Object3D,
            {nodes?: number; meshes?: number; primitives?: number}
          > | undefined =
            // tslint:disable-next-line:no-any GLTFParser is untyped in three's d.ts.
            (gltfResult as any).parser?.associations;
          const nodeCount = Array.isArray(this.gltf?.nodes)
            ? this.gltf.nodes.length
            : 0;
          this.nodeObjects = new Array<THREE.Object3D | null>(nodeCount).fill(null);
          if (associations) {
            root.traverse((obj) => {
              const assoc = associations.get(obj);
              if (
                assoc &&
                typeof assoc.nodes === 'number' &&
                assoc.nodes >= 0 &&
                assoc.nodes < nodeCount &&
                !this.nodeObjects[assoc.nodes]
              ) {
                this.nodeObjects[assoc.nodes] = obj;
              }
            });
          }

          // Measure bounds in the model's own frame. The previous model's
          // turntable yaw is still baked into modelRoot; measuring through it
          // shifts bounds.center (the spin pivot) off the new model's center,
          // so it orbits instead of spinning. The root matrix (AR placement or
          // a spatial-locomotion rig shift) is restored after measuring; a
          // non-zero yaw is rebuilt about the new pivot on the next frame.
          const savedRoot = new Float32Array(this.modelRootMatrix);
          this.modelRoot.matrix.identity();
          this.modelRoot.updateMatrixWorld(true);
          if (this.turntableRotation !== 0) this.lastAppliedTurntable = Number.NaN;
          const invRoot = this.tmpMat4.copy(this.modelRoot.matrixWorld).invert();

          // Collect meshes & bounds
          this.meshObjects = [];
          this.meshes = [];
          this.meshMobilities.clear();
          this.hasDynamicMeshes = false;
          const animatedNodeNames = new Set<string>();
          for (const anim of this.gltf?.animations ?? []) {
            for (const ch of anim?.channels ?? []) {
              const idx = ch?.target?.node;
              const nodeName =
                typeof idx === 'number' ? this.gltf?.nodes?.[idx]?.name : undefined;
              if (typeof nodeName === 'string' && nodeName.length > 0) {
                animatedNodeNames.add(nodeName);
              }
            }
          }
          const box = new THREE.Box3();
          const allBox = new THREE.Box3();
          const isBoundsIgnored = (obj: THREE.Object3D): boolean => {
            let cur: THREE.Object3D | null = obj;
            while (cur && cur !== this.modelRoot) {
              // tslint:disable-next-line:no-any
              const ud = (cur.userData ?? {}) as any;
              if (ud.boundsIgnore === true || ud.xr?.boundsIgnore === true) {
                return true;
              }
              const a = associations?.get(cur);
              if (typeof a?.nodes === 'number') {
                const gn = this.gltf?.nodes?.[a.nodes];
                if (
                  gn?.extras?.boundsIgnore === true ||
                  gn?.extras?.xr?.boundsIgnore === true
                ) {
                  return true;
                }
              }
              cur = cur.parent;
            }
            return false;
          };
          let meshIdx = 0;
          let anyBoundsIgnored = false;
          const scratchVert = new THREE.Vector3();

          root.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const m = obj as THREE.Mesh;
              m.castShadow = this.renderer.shadowMap.enabled && !isGlassMesh(m);
              m.receiveShadow = this.renderer.shadowMap.enabled;
              m.userData.__tlMeshIndex = meshIdx;
              m.userData.__tlModelIndex = 0;
              const assoc = associations?.get(m);
              const parentAssoc = m.parent ? associations?.get(m.parent) : undefined;
              m.userData.__tlGltfMesh = assoc?.meshes ?? parentAssoc?.meshes ?? meshIdx;
              m.userData.__tlGltfPrim = assoc?.primitives ?? 0;
              const gltfNodeIndex = assoc?.nodes ?? parentAssoc?.nodes ?? meshIdx;
              const gltfNode =
                Array.isArray(this.gltf?.nodes) &&
                gltfNodeIndex >= 0 &&
                gltfNodeIndex < this.gltf.nodes.length
                  ? this.gltf.nodes[gltfNodeIndex]
                  : null;
              const extras =
                gltfNode?.extras ??
                (m.userData && Object.keys(m.userData).length > 0
                  ? m.userData
                  : undefined);
              const rawXr = extras?.xr ?? m.userData?.xr;
              const mob = inferRawNodeMobility(
                rawXr,
                Boolean(m.name && animatedNodeNames.has(m.name)),
                Boolean((m as unknown as {isSkinnedMesh?: boolean}).isSkinnedMesh),
              );
              this.meshMobilities.set(m, mob);
              if (mob === 'dynamic') this.hasDynamicMeshes = true;

              const localToRoot = this.tmpMat4B
                .copy(invRoot)
                .multiply(m.matrixWorld);
              const transform = new Float32Array(localToRoot.elements);
              const normalMatrix = new Float32Array(9);
              mat3NormalFromMat4(normalMatrix, transform);

              const posAttr = m.geometry?.getAttribute?.('position');
              const normAttr = m.geometry?.getAttribute?.('normal');
              const uvAttr = m.geometry?.getAttribute?.('uv');
              const indexAttr = m.geometry?.getIndex?.();

              this.meshObjects.push(m);
              this.meshes.push({
                name: m.name || gltfNode?.name || `mesh_${meshIdx}`,
                nodeIndex: gltfNodeIndex,
                visible: m.visible,
                mobility: mob,
                object3d: m,
                transform,
                normalMatrix,
                extras,
                userData: m.userData,
                primitives: [
                  {
                    positions: posAttr?.array ?? null,
                    normals: normAttr?.array ?? null,
                    uvs: uvAttr?.array ?? null,
                    indices: indexAttr?.array ?? null,
                  },
                ],
                _lastTransform: new Float32Array(transform),
              });
              const ignoredForBounds = isBoundsIgnored(m);
              if (ignoredForBounds) anyBoundsIgnored = true;
              if (
                !visitMeshWorldVertices(
                  m,
                  (v) => {
                    allBox.expandByPoint(v);
                    if (!ignoredForBounds) {
                      box.expandByPoint(v);
                    }
                  },
                  scratchVert,
                )
              ) {
                allBox.expandByObject(m);
                if (!ignoredForBounds) {
                  box.expandByObject(m);
                }
              }
              meshIdx++;
            }
          });
          vPr5(this).pm = [...this.meshObjects];
          const meshIdxByObj = new Map<THREE.Object3D, number>();
          for (let mi = 0; mi < this.meshes.length; mi++) {
            const mo = this.meshes[mi]?.object3d as THREE.Object3D | undefined;
            if (mo) meshIdxByObj.set(mo, mi);
          }
          const order: Array<
            {kind: 'nonMesh'; nodeIdx: number} | {kind: 'mesh'; meshIdx: number}
          > = [];
          root.traverse((obj) => {
            const mi = meshIdxByObj.get(obj);
            if (mi !== undefined) {
              order.push({kind: 'mesh', meshIdx: mi});
              return;
            }
            const assoc = associations?.get(obj);
            if (
              assoc &&
              typeof assoc.nodes === 'number' &&
              assoc.nodes >= 0 &&
              assoc.nodes < nodeCount &&
              this.nodeObjects[assoc.nodes] === obj
            ) {
              order.push({kind: 'nonMesh', nodeIdx: assoc.nodes});
            }
          });
          this.syncOrder = order;
          this.buildMeshBVHs();
          this.invalidateShadowMap();

          const useFilteredBounds = !box.isEmpty();
          const effectiveBox = useFilteredBounds ? box : allBox;
          const computeTightSphereRadius = (
            center: THREE.Vector3,
            onlyUnignored: boolean,
            fallbackBox: THREE.Box3,
          ): number => {
            let maxDistSq = 0;
            let visitedAny = false;
            const fbBox = new THREE.Box3();
            for (const m of this.meshObjects) {
              if (onlyUnignored && isBoundsIgnored(m)) continue;
              if (
                visitMeshWorldVertices(
                  m,
                  (v) => {
                    visitedAny = true;
                    const dSq = center.distanceToSquared(v);
                    if (dSq > maxDistSq) maxDistSq = dSq;
                  },
                  scratchVert,
                )
              ) {
                continue;
              }
              fbBox.setFromObject(m);
              if (!fbBox.isEmpty()) {
                visitedAny = true;
                for (let c = 0; c < 8; c++) {
                  scratchVert.set(
                    c & 1 ? fbBox.max.x : fbBox.min.x,
                    c & 2 ? fbBox.max.y : fbBox.min.y,
                    c & 4 ? fbBox.max.z : fbBox.min.z,
                  );
                  const dSq = center.distanceToSquared(scratchVert);
                  if (dSq > maxDistSq) maxDistSq = dSq;
                }
              }
            }
            if (visitedAny) {
              return Math.max(Math.sqrt(maxDistSq), 0.001);
            }
            const fallbackSphere = fallbackBox.getBoundingSphere(new THREE.Sphere());
            return Math.max(fallbackSphere.radius, 0.001);
          };

          if (!allBox.isEmpty()) {
            const allCenter = new THREE.Vector3();
            allBox.getCenter(allCenter);
            this.renderSphere = {
              center: [allCenter.x, allCenter.y, allCenter.z],
              radius: computeTightSphereRadius(allCenter, false, allBox),
            };
          } else {
            this.renderSphere = null;
          }
          if (!effectiveBox.isEmpty()) {
            const center = new THREE.Vector3();
            effectiveBox.getCenter(center);
            const reuseRenderRadius =
              this.renderSphere !== null && (!anyBoundsIgnored || !useFilteredBounds);
            this.bounds = {
              min: [effectiveBox.min.x, effectiveBox.min.y, effectiveBox.min.z],
              max: [effectiveBox.max.x, effectiveBox.max.y, effectiveBox.max.z],
              center: [center.x, center.y, center.z],
              radius: reuseRenderRadius
                ? this.renderSphere!.radius
                : computeTightSphereRadius(center, useFilteredBounds, effectiveBox),
            };
            // Like <model-viewer> ModelScene.updateFraming(), the framing
            // sphere is centered on the camera target (bounds center unless
            // `camera-target` is authored), so off-center targets don't clip.
            const tgt = this.customTarget;
            const framingCenter = tgt
              ? new THREE.Vector3(tgt[0], tgt[1], tgt[2])
              : center;
            this.framingRadius = tgt
              ? computeTightSphereRadius(framingCenter, useFilteredBounds, effectiveBox)
              : null;
            // Compute idealAspect matching <model-viewer> ModelScene.updateFraming()
            // so wide horizontal models widen vertical FOV instead of clipping.
            const framedHalfRad = (DEFAULT_FOV_DEG * Math.PI) / 360;
            const idealDist =
              (this.framingRadius ?? this.bounds.radius) /
              Math.max(0.1, Math.sin(framedHalfRad));
            let maxHorizTan = 0;
            for (const m of this.meshObjects) {
              if (useFilteredBounds && isBoundsIgnored(m)) continue;
              visitMeshWorldVertices(
                m,
                (v) => {
                  const dx = v.x - framingCenter.x;
                  const dy = v.y - framingCenter.y;
                  const dz = v.z - framingCenter.z;
                  const denom = idealDist - Math.abs(dy);
                  if (denom > 1e-4) {
                    const t = Math.hypot(dx, dz) / denom;
                    if (t > maxHorizTan) maxHorizTan = t;
                  }
                },
                scratchVert,
              );
            }
            this.idealAspect =
              maxHorizTan > 0 ? maxHorizTan / Math.tan(framedHalfRad) : 1;
          } else {
            this.idealAspect = 1;
            this.framingRadius = null;
            this.bounds = {
              min: [-0.5, -0.5, -0.5],
              max: [0.5, 0.5, 0.5],
              center: [0, 0, 0],
              radius: 1,
            };
          }
          this.modelRootMatrix.set(savedRoot);
          this.fitStudioKeyShadowBounds();
          this.updateGroundedSkybox();

          // World matrices & initial transforms snapshot
          this.syncWorldMatrices();

          // Animations
          this.threeClips = gltfResult.animations ?? [];
          this.animations = this.threeClips.map((c) => ({
            name: c.name,
            duration: c.duration,
            channels: [],
          }));
          if (this.threeClips.length > 0) {
            this.initMixer(root);
            if (this.autoplay) {
              this.playAnimation(this.animationName ?? undefined);
            }
          }

          // Variants & scene-graph materials (keep unused variant materials lazy).
          // tslint:disable-next-line:no-any
          this.gltfParser = (gltfResult as any).parser ?? null;

          // Toggle studio lights if scene defines active KHR_lights_punctual lights
          const rawKhrLights = this.gltf?.extensions?.KHR_lights_punctual?.lights;
          this.hasSceneLights =
            Array.isArray(rawKhrLights) &&
            rawKhrLights.some(
              (l: {intensity?: unknown}) =>
                typeof l?.intensity === 'number' ? l.intensity > 0 : true,
            );
          this.studioLights.visible = !this.hasSceneLights;
          this.sceneMoods = parseMoodCatalog(this.gltf?.asset?.extras?.xr?.moods);
          if (this.activeMoodRaw !== null) {
            this.activeMoodPreset = parseMoodPreset(this.activeMoodRaw, this.sceneMoods);
            if (this.activeMoodPreset) {
              if (
                this.activeMoodPreset.timeOfDay !== undefined &&
                this.activeMoodPreset.timeOfDay !== null
              ) {
                this.timeOfDay = this.activeMoodPreset.timeOfDay;
              } else if (this.timeOfDay === null) {
                this.timeOfDay = 12;
              }
            } else {
              this.activeMoodExposure = null;
              this.timeOfDay = null;
            }
          }
          this.collectSceneLights(root);
          this.planarMirrors?.collectFromScene(root, this.gltf);
          this.applyDaylight();
          this.applyEffectiveExposure();
          this.fitShadowCastingLight();

          // Frame camera if user hasn't manually set distance, or re-resolve a
          // pre-load explicit initial camera distance against real bounds.
          if (!this.userAdjustedDistance) {
            if (this.cameraFitFill !== null) {
              this.fitCameraToBounds(this.cameraFitFill);
            } else {
              const dist = this.clampDistance(this.computeDefaultInitialDistance());
              this.initialDistance = this.currDistance = this.targetDistance = dist;
              this.updateCameraTransform();
            }
          } else if (this.requestedInitialDistance) {
            const req = this.requestedInitialDistance;
            const autoDist = this.computeDefaultAutoDistance();
            const resolved =
              req.distancePercent && req.distancePercent > 0
                ? this.clampDistance((req.distancePercent / 100) * autoDist)
                : req.distance && req.distance > 0
                  ? this.clampDistance(req.distance)
                  : req.zoom && req.zoom > 0
                    ? this.clampDistance(autoDist / req.zoom)
                    : this.initialDistance;
            this.initialDistance = this.currDistance = this.targetDistance = resolved;
            this.updateCameraTransform();
          } else {
            this.updateCameraTransform();
          }

          this.applySectionPlaneFromElement();

          for (const plugin of getRegisteredPlugins()) {
            plugin.onLoadModel?.(this, this.gltf);
            plugin.onSceneLoaded?.(this);
          }
          this.applyDefaultEnvBalance(this.envDielec, this.dlEnvScale);

          if (!this.destroyed) {
            this.rebuildSceneModel();
            if (this.variantName) {
              this.selectVariant(this.variantName);
            }
            this.render();
            this.requestRender();
          }
          resolve();
        },
        (err) => {
          // A superseded load's failure must not fail the current one.
          if (generation !== this.glbLoadGeneration) {
            resolve();
            return;
          }
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });

    this.pendingLoadPromise = p;
    return p;
  }

  public setBackdropGLB(
    data: GLBData | ArrayBuffer | ArrayBufferView | null,
    offset?: [number, number, number],
  ): void {
    const seq = ++this.backdropLoadSeq;
    this.clearBackdrop();
    if (!data) {
      this.render();
      return;
    }
    const glbData = toGLBData(data);
    this.sanitizeGltfExternalUris(glbData);
    parseGLBDataWithLoader(this.loader, glbData)
      .then((gltfResult) => {
        if (this.destroyed || seq !== this.backdropLoadSeq) {
          this.disposeObjectSubtree(gltfResult.scene);
          return;
        }
        const root = gltfResult.scene ?? new THREE.Group();
        if (offset) {
          root.position.set(offset[0], offset[1], offset[2]);
        }
        this.backdropRoot.add(root);
        root.updateMatrixWorld(true);
        const collected: unknown[] = [];
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            m.receiveShadow = this.renderer.shadowMap.enabled;
            collected.push({
              name: m.name || `backdrop_${collected.length}`,
              visible: m.visible,
              object3d: m,
              transform: new Float32Array(m.matrixWorld.elements),
            });
          }
        });
        this.backdropMeshes = collected;
        this.updateCameraTransform();
        this.render();
      })
      .catch(() => {});
  }

  private clearBackdrop(): void {
    while (this.backdropRoot.children.length > 0) {
      const child = this.backdropRoot.children[0];
      this.backdropRoot.remove(child);
      this.disposeObjectSubtree(child);
    }
    this.backdropMeshes = [];
  }

  /**
   * Disposes a parsed-but-never-added model root, including its textures and
   * decoded ImageBitmaps (nothing is shared: each parse has its own parser).
   */
  private disposeDiscardedRoot(root: THREE.Object3D): void {
    const textures = new Set<THREE.Texture>();
    root.traverse((o) => {
      const mats = (o as THREE.Mesh).material;
      for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) {
        for (const v of Object.values(m as unknown as Record<string, unknown>)) {
          if ((v as THREE.Texture | null)?.isTexture) textures.add(v as THREE.Texture);
        }
      }
    });
    this.disposeObjectSubtree(root);
    for (const t of textures) {
      t.dispose();
      const img = t.image as {close?: () => void} | null;
      if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) img.close?.();
    }
  }

  private disposeObjectSubtree(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        const mats = Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material];
        for (const mat of mats) mat.dispose();
      }
    });
  }

  private disposeSyntheticRecord(rec: SyntheticMeshRecord): void {
    rec.obj.parent?.remove(rec.obj);
    rec.geo.dispose();
    rec.mat.dispose();
    rec.tex?.dispose();
  }

  public clearScene(): void {
    // Cancels any in-flight model parse so it can't land after the clear.
    this.glbLoadGeneration++;
    if (this.mixer) {
      if (this.mixerLoopCb) {
        this.mixer.removeEventListener('loop', this.mixerLoopCb);
        this.mixerLoopCb = null;
      }
      if (this.mixerFinishedHandler) {
        this.mixer.removeEventListener('finished', this.mixerFinishedHandler);
        this.mixerFinishedHandler = null;
      }
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.mixer.getRoot());
      this.mixer = null;
    }
    this.activeAction = null;
    _blendMap.delete(this);
    this.playingAnimation = false;
    this.threeClips = [];
    this.animations = [];
    this.applyDefaultEnvBalance(null, null, true);
    this.gltf = null;
    this.gltfParser = null;
    this.sceneModel?.dispose();
    this.sceneModel?.detachHeavyRefs();
    this.sceneModel = null;
    this.sceneModelMeshArr = null;
    this.activeVideoCount = 0;
    for (const v of this.createdVideos) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load?.();
      } catch {
        // Ignore mock video elements.
      }
    }
    this.createdVideos.clear();
    for (const t of this.createdTextures) {
      try {
        // tslint:disable-next-line:no-any
        (t as any).animation?.destroy?.();
        t.dispose?.();
      } catch {
        // Ignore mock texture cleanup errors.
      }
    }
    this.createdTextures.clear();
    this.createdTextureFacades?.clear();
    this.meshObjects = [];
    const pr5 = vPr5(this);
    for (const em of pr5.em) {
      em.m?.dispose();
      em.m?.detachHeavyRefs();
    }
    pr5.pm = [];
    pr5.lg++;
    clearExtraEntries(this, (o) => this.disposeObjectSubtree(o));
    this.extraUrls = [];
    this.boundsAndShadowDirty = false;
    this.nodeObjects = [];
    this.syncOrder = [];
    this.lastNodeWorldMatrices = [];
    this.meshes = [];
    this.renderSphere = null;
    this.worldMatrices = [];
    this.initialNodeTransforms = [];
    this.originalEmissives.clear();
    this.meshMobilities.clear();
    this.hasDynamicMeshes = false;
    this.clearMeshBVHs();
    this.originalEmissiveIntensities.clear();
    this.sceneMoods = {};
    this.activeMoodPreset = null;
    this.activeMoodExposure = null;
    this.sceneLightEntries = [];
    this.selfTaggedFixtureEntries = [];
    this.clampedAnims?.clear();
    this.planarMirrors?.dispose();
    this.hasSceneLights = false;
    this.selectedMeshNames.clear();
    this.contactShadow.invalidate();
    this.postProcessing.clearScene();

    for (const rec of this.syntheticMeshMap.values()) {
      this.disposeSyntheticRecord(rec);
    }
    this.syntheticMeshMap.clear();

    this.gltfRoot = null;
    for (let i = this.modelRoot.children.length - 1; i >= 0; i--) {
      const child = this.modelRoot.children[i];
      if (child === this.syntheticLocalRoot) continue;
      this.modelRoot.remove(child);
      this.disposeObjectSubtree(child);
    }

    for (const plugin of getRegisteredPlugins()) {
      plugin.onClearScene?.(this);
    }
  }

  public whenTexturesReady(timeoutMs?: number): Promise<void> {
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
      return this.pendingLoadPromise;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, timeoutMs));
    });
    return Promise.race([this.pendingLoadPromise, timeout]).then(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  public mapStereoPickX(canvasX: number, fullW: number): number {
    if (!this.stereoSBS || this.xrSessionActive || fullW < 2) return canvasX;
    const halfW = Math.floor(fullW * 0.5);
    const inRight = canvasX >= halfW;
    const localX = inRight ? canvasX - halfW : canvasX;
    const eyeW = inRight ? fullW - halfW : halfW;
    return fullW * 0.25 + (localX / Math.max(1, eyeW)) * (fullW * 0.5);
  }

  public setStereoSBS(enabled: boolean): void {
    this.stereoSBS = Boolean(enabled);
    if (!this.destroyed) {
      this.render();
    }
  }

  public setOverrideSectionPlane(
    plane: {normal: readonly [number, number, number]; constant: number} | null,
  ): void {
    this.overrideSectionPlane = plane;
  }

  public setEnvironmentSH(shCoeffs: ArrayLike<number> | null): void {
    if (!shCoeffs || shCoeffs.length < 27) {
      this.xrLightProbe.visible = false;
      return;
    }
    const coeffs = this.xrLightProbe.sh.coefficients;
    for (let i = 0; i < 9; i++) {
      coeffs[i].set(
        Number(shCoeffs[i * 3]) || 0,
        Number(shCoeffs[i * 3 + 1]) || 0,
        Number(shCoeffs[i * 3 + 2]) || 0,
      );
    }
    this.xrLightProbe.intensity = 1.0;
    this.xrLightProbe.visible = true;
  }

  public resize(): void {
    const containerRect =
      typeof this.container?.getBoundingClientRect === 'function'
        ? this.container.getBoundingClientRect()
        : null;
    const canvasRect =
      typeof this.canvas?.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : null;
    const rect =
      containerRect && containerRect.width > 0 && containerRect.height > 0
        ? containerRect
        : canvasRect && canvasRect.width > 0 && canvasRect.height > 0
          ? canvasRect
          : {width: this.canvas.width || 300, height: this.canvas.height || 150};
    const w = Math.max(1, Math.round(rect.width || this.canvas.clientWidth || this.canvas.width || 300));
    const h = Math.max(1, Math.round(rect.height || this.canvas.clientHeight || this.canvas.height || 150));
    this.lastCssWidth = w;
    this.lastCssHeight = h;
    this.syncPixelRatio(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (
      !this.userAdjustedDistance &&
      this.cameraFitFill !== null &&
      this.distanceMode !== 'absolute' &&
      (this.meshObjects.length > 0 || this.backdropMeshes.length > 0)
    ) {
      const dist = this.clampDistance(
        this.computeFitDistance(
          this.cameraFitFill,
          this.targetTheta,
          this.targetPhi,
        ),
      );
      this.initialDistance = this.currDistance = this.targetDistance = dist;
      this.updateCameraTransform();
    } else {
      this.projMatrix.set(this.camera.projectionMatrix.elements);
    }
    this.requestRender();
  }

  /** Effective device pixel ratio capped by `maxDpr` and adaptive DPR scaling. */
  public getEffectiveDpr(): number {
    const baseDpr = Math.min(
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1,
      this.maxDpr,
    );
    return Math.max(0.5, Math.min(baseDpr, baseDpr * this.dynamicDprScale));
  }

  /**
   * Effective `<model-viewer>` `minimumRenderScale`: the adaptive controller
   * steps 1 → 0.75 → 0.5, so values below 0.5 act as 0.5.
   */
  private minRenderScale(): number {
    const v = getSharedRegistry().minimumRenderScale;
    return typeof v === 'number' && Number.isFinite(v)
      ? Math.max(0.5, Math.min(1, v))
      : 0.5;
  }

  /**
   * Applies the effective DPR and canvas size, then reports `render-scale`
   * (on attach and whenever the rendered DPR changes, like `<model-viewer>`).
   */
  private syncPixelRatio(w = this.lastCssWidth, h = this.lastCssHeight): void {
    const dpr = this.getEffectiveDpr();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    const [pxW, pxH] = viewPxSize(this, dpr, w, h);
    const pr5 = vPr5(this);
    pr5.ec?.setSize?.(pxW, pxH, false);
    pr5.er?.resize?.(pxW, pxH);
    const key = String(dpr);
    if (!this.opts.onRenderScale || key === this.lastRenderScaleKey) return;
    this.lastRenderScaleKey = key;
    const reportedDpr =
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1;
    const base = Math.min(reportedDpr, this.maxDpr);
    this.opts.onRenderScale({
      reportedDpr,
      renderedDpr: dpr,
      minimumDpr: Math.min(base, Math.max(0.5, base * this.minRenderScale())),
      pixelWidth: Math.ceil(w * dpr),
      pixelHeight: Math.ceil(h * dpr),
      reason: this.dynamicDprScale < 1 ? 'GPU throttling' : '',
    });
  }

  /**
   * Feeds a measured render duration (ms) into the adaptive DPR controller.
   * Steps resolution down during heavy interactive frames (`> 24 ms` EMA for 6
   * consecutive frames) and recovers automatically once frame times fall below
   * `10 ms` or when settling into idle.
   */
  public recordRenderDurationForDpr(
    renderMs: number,
    interactive: boolean,
  ): void {
    if (!Number.isFinite(renderMs) || renderMs < 0) return;
    this.renderTimeEmaMs =
      this.renderTimeEmaMs === 0
        ? renderMs
        : this.renderTimeEmaMs * 0.75 + renderMs * 0.25;

    let nextScale = this.dynamicDprScale;
    if (interactive && this.renderTimeEmaMs > 24) {
      this.slowFrameStreak++;
      this.fastFrameStreak = 0;
      if (this.slowFrameStreak >= 6) {
        this.slowFrameStreak = 0;
        if (this.dynamicDprScale > 0.75) nextScale = 0.75;
        else if (this.dynamicDprScale > 0.5) nextScale = 0.5;
      }
    } else if (this.renderTimeEmaMs < 10 && this.dynamicDprScale < 1.0) {
      this.fastFrameStreak++;
      this.slowFrameStreak = 0;
      if (this.fastFrameStreak >= 12) {
        this.fastFrameStreak = 0;
        nextScale = this.dynamicDprScale < 0.75 ? 0.75 : 1.0;
      }
    } else {
      this.slowFrameStreak = 0;
      this.fastFrameStreak = 0;
    }

    nextScale = Math.max(nextScale, this.minRenderScale());
    if (nextScale !== this.dynamicDprScale) {
      this.dynamicDprScale = nextScale;
      this.syncPixelRatio();
    }
    if (this.dynamicDprScale < 1.0) {
      this.renderedAtReducedDpr = true;
    }
  }

  /**
   * Turntable (auto-rotate) pivot: the camera target, like `<model-viewer>`,
   * which yaws its scene pivot about the target so the model spins in place
   * under the camera instead of orbiting an off-target bounds center. A follow
   * target is excluded (as on iOS / Android); following stops auto-rotate.
   */
  private getTurntablePivot(): readonly [number, number, number] {
    return this.customTarget ?? this.bounds.center;
  }

  private updateTurntableMatrix(): void {
    const a = this.turntableRotation;
    const cosA = Math.cos(a);
    const sinA = Math.sin(a);
    const [cx, , cz] = this.getTurntablePivot();
    this.lastAppliedPivotX = cx;
    this.lastAppliedPivotZ = cz;
    this.modelRootMatrix.set([
      cosA,
      0,
      -sinA,
      0,
      0,
      1,
      0,
      0,
      sinA,
      0,
      cosA,
      0,
      cx - (cosA * cx + sinA * cz),
      0,
      cz - (-sinA * cx + cosA * cz),
      1,
    ]);
    this.lastAppliedTurntable = a;
    this.emitCameraChangeIfMoved();
  }

  private syncXRLights(): void {
    const dirLight = this.lights.find(
      (l) => l && l.type === 'directional' && l.worldSpace,
    );
    if (dirLight && Array.isArray(dirLight.direction)) {
      this.xrEstimateDirLight.visible = true;
      this.xrEstimateDirLight.position.set(
        dirLight.direction[0] ?? 0.5,
        dirLight.direction[1] ?? 1.0,
        dirLight.direction[2] ?? 0.8,
      );
      if (Array.isArray(dirLight.color)) {
        this.xrEstimateDirLight.color.setRGB(
          dirLight.color[0] ?? 1,
          dirLight.color[1] ?? 1,
          dirLight.color[2] ?? 1,
        );
      }
      this.xrEstimateDirLight.intensity = dirLight.intensity ?? 1.0;
    } else {
      this.xrEstimateDirLight.visible = false;
    }
  }

  private syncSyntheticMesh(
    // tslint:disable-next-line:no-any Heterogeneous dynamic/plugin mesh record.
    entry: any,
    seen: Set<object>,
    eyePos: readonly [number, number, number],
  ): void {
    const prim = entry?.primitives?.[0];
    if (!prim?.positions) return;
    seen.add(entry);

    const translations = prim.translations as Float32Array | undefined;
    const instCount =
      translations && typeof prim.instanceCount === 'number'
        ? Math.max(0, Math.min(prim.instanceCount, Math.floor(translations.length / 3)))
        : 0;
    const wantInstanced = Boolean(translations && instCount > 0);

    let rec = this.syntheticMeshMap.get(entry);
    if (
      rec &&
      (rec.isInstanced !== wantInstanced ||
        (wantInstanced && instCount > rec.capacity))
    ) {
      this.disposeSyntheticRecord(rec);
      this.syntheticMeshMap.delete(entry);
      rec = undefined;
    }

    if (!rec) {
      const geo = new THREE.BufferGeometry();
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        metalness: prim.metallic ?? 0,
        roughness: prim.roughness ?? 0.6,
        side: prim.doubleSided !== false ? THREE.DoubleSide : THREE.FrontSide,
      });
      const capacity = wantInstanced ? Math.max(instCount, 1) : 0;
      const obj = wantInstanced
        ? new THREE.InstancedMesh(geo, mat, capacity)
        : new THREE.Mesh(geo, mat);
      obj.name = entry.name || 'synthetic_mesh';
      obj.matrixAutoUpdate = false;
      obj.frustumCulled = false;
      rec = {
        obj,
        geo,
        mat,
        tex: null,
        isInstanced: wantInstanced,
        capacity,
        lastPositions: null,
        lastIndices: null,
        lastTranslations: null,
        lastCanvas: null,
      };
      this.syntheticMeshMap.set(entry, rec);
    }

    const wantWorld =
      entry.worldSpace === true || entry.name === '__xr_reticle__';
    const targetParent = wantWorld ? this.worldSpaceRoot : this.syntheticLocalRoot;
    if (rec.obj.parent !== targetParent) {
      targetParent.add(rec.obj);
    }

    // Update geometry attributes when first created, buffer swapped, or marked dirty
    const dirty = Boolean(prim._threeDirty);
    const geoChanged =
      dirty ||
      rec.lastPositions !== prim.positions ||
      rec.lastIndices !== prim.indices;
    if (dirty || rec.lastPositions !== prim.positions) {
      const posArr =
        prim.positions instanceof Float32Array
          ? prim.positions
          : new Float32Array(prim.positions);
      const existingPos = rec.geo.getAttribute('position') as
        | THREE.BufferAttribute
        | undefined;
      if (existingPos && existingPos.array === posArr) {
        existingPos.needsUpdate = true;
      } else {
        rec.geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      }
      if (prim.normals) {
        const normArr =
          prim.normals instanceof Float32Array
            ? prim.normals
            : new Float32Array(prim.normals);
        const existingNorm = rec.geo.getAttribute('normal') as
          | THREE.BufferAttribute
          | undefined;
        if (existingNorm && existingNorm.array === normArr) {
          existingNorm.needsUpdate = true;
        } else {
          rec.geo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
        }
      }
      if (prim.uvs) {
        const uvArr =
          prim.uvs instanceof Float32Array
            ? prim.uvs
            : new Float32Array(prim.uvs);
        const existingUv = rec.geo.getAttribute('uv') as
          | THREE.BufferAttribute
          | undefined;
        if (existingUv && existingUv.array === uvArr) {
          existingUv.needsUpdate = true;
        } else {
          rec.geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
        }
      }
      rec.lastPositions = prim.positions;
    }

    if (dirty || rec.lastIndices !== prim.indices) {
      if (prim.indices) {
        const idxArr =
          prim.indices instanceof Uint16Array ||
          prim.indices instanceof Uint32Array
            ? prim.indices
            : new Uint32Array(prim.indices);
        rec.geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
      } else {
        rec.geo.setIndex(null);
      }
      rec.lastIndices = prim.indices;
    }

    if (!prim.normals && (geoChanged || !rec.geo.getAttribute('normal'))) {
      rec.geo.computeVertexNormals();
    }

    if (wantInstanced && translations) {
      const inst = rec.obj as THREE.InstancedMesh;
      inst.count = instCount;
      if (dirty || rec.lastTranslations !== translations) {
        const arr = inst.instanceMatrix.array as Float32Array;
        for (let i = 0; i < instCount; i++) {
          const b = i * 16;
          const t = i * 3;
          arr[b] = 1;
          arr[b + 1] = 0;
          arr[b + 2] = 0;
          arr[b + 3] = 0;
          arr[b + 4] = 0;
          arr[b + 5] = 1;
          arr[b + 6] = 0;
          arr[b + 7] = 0;
          arr[b + 8] = 0;
          arr[b + 9] = 0;
          arr[b + 10] = 1;
          arr[b + 11] = 0;
          arr[b + 12] = translations[t];
          arr[b + 13] = translations[t + 1];
          arr[b + 14] = translations[t + 2];
          arr[b + 15] = 1;
        }
        inst.instanceMatrix.needsUpdate = true;
        rec.lastTranslations = translations;
      }
    }
    prim._threeDirty = false;

    // Update material properties
    const bc = prim.baseColor;
    if (Array.isArray(bc) && bc.length >= 3) {
      rec.mat.color.setRGB(bc[0], bc[1], bc[2]);
      const alpha = bc.length >= 4 ? bc[3] : 1;
      rec.mat.opacity = alpha;
      const isBlend = prim.alphaMode === 'BLEND' || alpha < 0.999;
      if (rec.mat.transparent !== isBlend) {
        rec.mat.transparent = isBlend;
        rec.mat.depthWrite = prim.alphaMode !== 'BLEND';
        rec.mat.needsUpdate = true;
      }
    }
    const ef = prim.emissiveFactor;
    if (Array.isArray(ef) && ef.length >= 3) {
      rec.mat.emissive.setRGB(ef[0], ef[1], ef[2]);
    }
    rec.mat.metalness = prim.metallic ?? 0;
    rec.mat.roughness = prim.roughness ?? 0.6;

    // Spatial UI `<div slot="spatial">` 2D canvas texture bridge
    const spatialCanvas = entry.spatialCanvas as HTMLCanvasElement | undefined;
    if (spatialCanvas) {
      if (rec.lastCanvas !== spatialCanvas) {
        rec.tex?.dispose();
        rec.tex = new THREE.CanvasTexture(spatialCanvas);
        rec.tex.colorSpace = THREE.SRGBColorSpace;
        rec.tex.minFilter = THREE.LinearFilter;
        rec.tex.magFilter = THREE.LinearFilter;
        rec.mat.map = rec.tex;
        rec.mat.emissiveMap = rec.tex;
        rec.mat.needsUpdate = true;
        rec.lastCanvas = spatialCanvas;
      }
      rec.mat.emissive.setRGB(
        Math.max(ef?.[0] ?? 0, 0.45),
        Math.max(ef?.[1] ?? 0, 0.45),
        Math.max(ef?.[2] ?? 0, 0.45),
      );
      if (entry.spatialCanvasDirty && rec.tex) {
        rec.tex.needsUpdate = true;
        entry.spatialCanvasDirty = false;
      }
    }

    if (entry.transform instanceof Float32Array && entry.transform.length === 16) {
      rec.obj.matrix.fromArray(entry.transform);
    } else {
      rec.obj.matrix.identity();
    }
    rec.obj.matrixWorldNeedsUpdate = true;

    let vis = entry.visible !== false;
    if (vis && this.cutawayEnabled) {
      const worldMat = wantWorld
        ? entry.transform
        : mat4Multiply(
            this.tmpMat4C.elements,
            this.modelRootMatrix,
            entry.transform ?? this.modelRootMatrix,
          );
      if (
        worldMat &&
        isMeshCutAway(entry, worldMat, eyePos[0], eyePos[1], eyePos[2])
      ) {
        vis = false;
      }
    }
    rec.obj.visible = vis;
  }

  private syncMeshesToThree(
    eyePos: readonly [number, number, number],
    isXROverride: boolean,
  ): void {
    if (!isXROverride) {
      const sw = this.turntableSwing(this.bounds.center[0], this.bounds.center[2]);
      const ls = this.lastShadowSwing;
      if (sw.x !== ls.x || sw.z !== ls.z || sw.pad !== ls.pad) {
        this.fitStudioKeyShadowBounds();
        this.invalidateShadowMap();
      }
      const [px, , pz] = this.getTurntablePivot();
      if (
        this.turntableRotation !== this.lastAppliedTurntable ||
        (this.turntableRotation !== 0 &&
          (px !== this.lastAppliedPivotX || pz !== this.lastAppliedPivotZ))
      ) {
        this.updateTurntableMatrix();
      }
    }
    this.modelRoot.matrix.fromArray(this.modelRootMatrix);
    this.modelRoot.updateMatrixWorld(true);

    const seenSynthetic = new Set<object>();
    let anyTransformChanged = false;
    let anyVisibilityChanged = false;

    const syncMeshTransform = (
      // tslint:disable-next-line:no-any
      entry: any,
      obj: THREE.Mesh,
    ) => {
      const tr = entry.transform as Float32Array | undefined;
      const lastTr = entry._lastTransform as Float32Array | undefined;
      if (tr && tr.length === 16 && (!lastTr || matsDiffer(tr, lastTr))) {
        const wantWorld = entry.worldSpace === true;
        const desiredWorld = wantWorld
          ? this.tmpMat4.fromArray(tr)
          : this.tmpMat4
              .copy(this.modelRoot.matrixWorld)
              .multiply(this.tmpMat4B.fromArray(tr));
        if (obj.parent) {
          obj.parent.updateMatrixWorld(false);
          const det = obj.parent.matrixWorld.determinant();
          obj.matrixAutoUpdate = false;
          if (Math.abs(det) > 1e-12) {
            const invParent = this.tmpMat4B.copy(obj.parent.matrixWorld).invert();
            obj.matrix.copy(invParent).multiply(desiredWorld);
          }
          obj.matrixWorld.copy(desiredWorld);
        } else {
          obj.matrixAutoUpdate = false;
          obj.matrix.copy(desiredWorld);
          obj.matrixWorld.copy(desiredWorld);
        }
        if (lastTr) {
          lastTr.set(tr);
        } else {
          entry._lastTransform = new Float32Array(tr);
        }
        if (entry.normalMatrix) {
          mat3NormalFromMat4(entry.normalMatrix, desiredWorld.elements);
        }
        anyTransformChanged = true;
      }
    };

    // Unified pre-order (parent-before-child) transform sync across BOTH non-mesh
    // scene-graph nodes (pivots, empties, sockets, multi-prim groups) AND mesh nodes.
    // Guarantees every ancestor's matrixWorld is current before any descendant computes
    // `inv(parent.matrixWorld) * desiredWorld`, eliminating double-transforms on mixed
    // mesh <-> non-mesh hierarchies.
    const syncedMeshIndices = new Set<number>();
    const order = this.syncOrder || [];
    for (let k = 0; k < order.length; k++) {
      const step = order[k];
      if (step.kind === 'mesh') {
        const entry = this.meshes[step.meshIdx];
        const obj = entry?.object3d as THREE.Mesh | undefined;
        if (entry && obj) {
          syncMeshTransform(entry, obj);
          syncedMeshIndices.add(step.meshIdx);
        }
        continue;
      }
      const nodeIdx = step.nodeIdx;
      const obj = this.nodeObjects[nodeIdx];
      const wm = this.worldMatrices[nodeIdx];
      if (!obj || !wm || wm.length !== 16) continue;
      const lastWm = this.lastNodeWorldMatrices[nodeIdx];
      if (!lastWm || matsDiffer(wm, lastWm)) {
        const desiredWorld = this.tmpMat4
          .copy(this.modelRoot.matrixWorld)
          .multiply(this.tmpMat4B.fromArray(wm));
        if (obj.parent) {
          obj.parent.updateMatrixWorld(false);
          const det = obj.parent.matrixWorld.determinant();
          if (Math.abs(det) > 1e-12) {
            const invParent = this.tmpMat4B.copy(obj.parent.matrixWorld).invert();
            const localMat = this.tmpMat4B.copy(invParent).multiply(desiredWorld);
            localMat.decompose(obj.position, obj.quaternion, obj.scale);
            obj.updateMatrixWorld(true);
          } else {
            obj.matrixWorld.copy(desiredWorld);
          }
        } else {
          desiredWorld.decompose(obj.position, obj.quaternion, obj.scale);
          obj.updateMatrixWorld(true);
        }
        if (lastWm) {
          lastWm.set(wm);
        } else {
          this.lastNodeWorldMatrices[nodeIdx] = new Float32Array(wm);
        }
        anyTransformChanged = true;
      }
    }

    for (let i = 0; i < this.meshes.length; i++) {
      const entry = this.meshes[i];
      if (!entry) continue;
      const obj = entry.object3d as THREE.Mesh | undefined;

      if (!obj) {
        this.syncSyntheticMesh(entry, seenSynthetic, eyePos);
        continue;
      }

      // Sync any mesh entry not already processed in `this.syncOrder`.
      if (!syncedMeshIndices.has(i)) {
        syncMeshTransform(entry, obj);
      }

      const prevVis = obj.visible;
      const prevCast = obj.castShadow;
      let vis = entry.visible !== false;
      if (vis && this.cutawayEnabled) {
        const worldEls = obj.matrixWorld.elements;
        if (isMeshCutAway(entry, worldEls, eyePos[0], eyePos[1], eyePos[2])) {
          vis = false;
          obj.castShadow =
            this.renderer.shadowMap.enabled &&
            !doesCutawaySuppressShadow(
              entry,
              worldEls,
              eyePos[0],
              eyePos[1],
              eyePos[2],
            );
        } else {
          obj.castShadow = this.renderer.shadowMap.enabled;
        }
      }
      obj.visible = vis;
      if (obj.visible !== prevVis || obj.castShadow !== prevCast) {
        anyVisibilityChanged = true;
      }
    }

    // Dispose synthetic meshes removed from `this.meshes`.
    for (const [entry, rec] of this.syntheticMeshMap.entries()) {
      if (!seenSynthetic.has(entry)) {
        this.disposeSyntheticRecord(rec);
        this.syntheticMeshMap.delete(entry);
        anyVisibilityChanged = true;
      }
    }

    if (anyTransformChanged || anyVisibilityChanged) {
      this.invalidateShadowMap();
    }
  }

  public renderXRView(
    xrView: {
      transform?: {
        inverse?: {matrix?: Float32Array};
        position?: {x: number; y: number; z: number};
      };
      projectionMatrix?: Float32Array;
      eye?: string;
    },
    placementMatrix?: Float32Array | null,
    _isPlaced?: boolean,
    viewport?: [number, number, number, number],
    isAR = true,
    viewIndex = 0,
  ): void {
    if (this.onBeforeRenderXRView) {
      this.onBeforeRenderXRView(xrView);
    }
    const viewMatrix = xrView?.transform?.inverse?.matrix || this.viewMatrix;
    const projMatrix = xrView?.projectionMatrix || this.projMatrix;
    const pos = xrView?.transform?.position;
    const eyePos: [number, number, number] = pos
      ? [pos.x, pos.y, pos.z]
      : [0, 1.6, 0];
    if (placementMatrix && this.modelRootMatrix) {
      this.modelRootMatrix.set(placementMatrix);
    }
    this.render({
      viewMatrix,
      projMatrix,
      eyePos,
      viewport,
      eye: (xrView?.eye as 'left' | 'right' | 'none') || 'none',
      clear: viewIndex > 0 ? false : xrView?.eye !== 'right',
      isAR,
    });
  }

  public render(xrOverride?: {
    viewMatrix: Float32Array;
    projMatrix: Float32Array;
    eyePos: [number, number, number];
    viewport?: [number, number, number, number];
    eye?: 'left' | 'right' | 'none';
    clear?: boolean;
    isAR?: boolean;
  }): void {
    if (this.destroyed || this.backendReady === false) return;

    if (this.boundsAndShadowDirty) this.updateBoundingBoxAndShadowIfDirty?.();

    const pr5 = vPr5(this);
    if (!xrOverride && !this.stereoSBS && pr5.er) {
      if (this.camera) {
        this.updateCameraTransform();
        this.camera.updateMatrix();
        pr5.er.render({
          viewMatrix: Array.from(this.camera.matrix.elements),
          projectionMatrix: Array.from(this.camera.projectionMatrix.elements),
        });
      }
      return;
    }

    // Desktop Side-by-Side Stereo (two half-width passes)
    if (!xrOverride && this.stereoSBS) {
      const fullW = Math.max(2, this.canvas?.width || 2);
      const fullH = Math.max(1, this.canvas?.height || 1);
      const halfW = Math.max(1, Math.floor(fullW * 0.5));
      const rightW = Math.max(1, fullW - halfW);
      const radius = this.bounds?.radius ?? 1;
      const farPlane =
        (this.backdropMeshes?.length ?? 0) > 0
          ? Math.max(radius * 20, 120)
          : Math.max(radius * 20, 10);
      const c = this.followTarget ?? this.customTarget ?? this.bounds?.center ?? [0, 0, 0];
      const theta = this.currTheta ?? 0;
      const phi = this.currPhi ?? DEFAULT_PHI;
      const dist = this.currDistance ?? 2.5;
      const sinPhi = dist * Math.sin(phi);
      const baseEyeX = c[0] + sinPhi * Math.sin(theta);
      const baseEyeY = c[1] + dist * Math.cos(phi);
      const baseEyeZ = c[2] + sinPhi * Math.cos(theta);
      const rightVecX = Math.cos(theta);
      const rightVecZ = -Math.sin(theta);
      const halfIpd = 0.032;
      const fovRad =
        typeof this.fovDeg === 'number'
          ? (this.fovDeg * Math.PI) / 180
          : ((this as unknown as {fov?: number}).fov ?? Math.PI / 4);
      for (const s of [-1, 1] as const) {
        const eyeProj = mat4Create();
        const eyeView = mat4Create();
        const eyeW = s < 0 ? halfW : rightW;
        const eyePos: [number, number, number] = [
          baseEyeX + s * rightVecX * halfIpd,
          baseEyeY,
          baseEyeZ + s * rightVecZ * halfIpd,
        ];
        mat4Perspective(eyeProj, fovRad, eyeW / fullH, 0.1, farPlane);
        mat4LookAt(
          eyeView,
          eyePos,
          [
            c[0] + s * rightVecX * halfIpd * 0.25,
            c[1],
            c[2] + s * rightVecZ * halfIpd * 0.25,
          ],
          [0, 1, 0],
        );
        this.render({
          viewMatrix: eyeView,
          projMatrix: eyeProj,
          eyePos,
          viewport: [s < 0 ? 0 : halfW, 0, eyeW, fullH],
          eye: s < 0 ? 'left' : 'right',
          clear: s < 0,
          isAR: false,
        });
      }
      const pr = this.renderer?.getPixelRatio?.() || 1;
      this.renderer?.setScissorTest?.(false);
      this.renderer?.setViewport?.(0, 0, fullW / pr, fullH / pr);
      this.gl?.viewport?.(0, 0, fullW, fullH);
      return;
    }

    if (!xrOverride && this.camera) {
      this.updateCameraTransform();
    }

    const [vpX, vpY, vpW, vpH] = xrOverride?.viewport || [
      0,
      0,
      Math.max(1, this.canvas?.width || 300),
      Math.max(1, this.canvas?.height || 150),
    ];
    const activeView = xrOverride?.viewMatrix ?? this.viewMatrix;
    const activeProj = xrOverride?.projMatrix ?? this.projMatrix;
    this.activeViewMatrix = activeView;
    this.activeProjMatrix = activeProj;
    this.activeViewport = [vpX, vpY, Math.max(1, vpW), Math.max(1, vpH)];

    const vp = this.vpMatrix ?? mat4Create();
    mat4Multiply(vp, activeProj, activeView);
    const eyePos: [number, number, number] = xrOverride
      ? xrOverride.eyePos
      : this.camera
        ? [this.camera.position.x, this.camera.position.y, this.camera.position.z]
        : [0, 0, this.currDistance ?? 2.5];

    const gl = this.gl;
    const toneMode = toneMappingShaderIndex(this.toneMappingMode ?? 'neutral');
    const plugins = getRegisteredPlugins();
    for (const plugin of plugins) {
      // tslint:disable-next-line:no-any
      (plugin as any).onBeforeDrawScene?.(this, gl, vp, eyePos, toneMode);
    }

    if (this.renderer && this.scene && this.camera) {
      this.backdropRoot.visible = !xrOverride?.isAR;
      this.applySectionPlaneFromElement();
      this.syncXRLights();
      this.syncMeshesToThree(eyePos, Boolean(xrOverride));

      let renderCam: THREE.Camera =
        this.cameraProjection === 'orthographic' && this.orthoCamera
          ? this.orthoCamera
          : this.camera;
      const prevAutoClear = this.renderer.autoClear;
      const prevBg = this.scene.background;
      const pr = this.renderer.getPixelRatio?.() || 1;

      if (xrOverride) {
        this.xrCamera.matrixWorldInverse.fromArray(activeView);
        this.xrCamera.matrixWorld.copy(this.xrCamera.matrixWorldInverse).invert();
        this.xrCamera.matrix.copy(this.xrCamera.matrixWorld);
        this.xrCamera.projectionMatrix.fromArray(activeProj);
        this.xrCamera.projectionMatrixInverse
          .copy(this.xrCamera.projectionMatrix)
          .invert();
        renderCam = this.xrCamera;

        const cssX = vpX / pr;
        const cssY = vpY / pr;
        const cssW = vpW / pr;
        const cssH = vpH / pr;
        this.renderer.setViewport?.(cssX, cssY, cssW, cssH);
        this.renderer.setScissor?.(cssX, cssY, cssW, cssH);
        this.renderer.setScissorTest?.(true);

        if (xrOverride.clear === false) {
          this.renderer.autoClear = false;
        } else if (xrOverride.isAR) {
          this.scene.background = null;
          this.renderer.setClearColor?.(this.tmpColor.setRGB(0, 0, 0), 0);
        }
      }

      try {
        // Ensure Three.js GL state cache is clean in case any plugin (e.g.
        // spatial slot texture upload or dynamic GL buffer creation) touched
        // raw WebGL2 state during `onUpdate` / `onBeforeDrawScene`.
        this.renderer.resetState?.();
        if (this.daylightSkyDome?.visible) {
          this.daylightSkyDome.position.copy(renderCam.position);
        }
        if (this.planarMirrors && this.planarMirrors.count > 0) {
          if (this.activeVideoCount > 0) this.planarMirrors.invalidate();
          this.planarMirrors.render(
            this.renderer,
            this.scene,
            renderCam,
            Boolean(
              xrOverride ||
                this.xrSessionActive ||
                this.stereoSBS ||
                this.renderer?.xr?.isPresenting,
            ),
            this.backendType === 'webgpu',
          );
        }
        const useComposer = !xrOverride && !this.stereoSBS && Boolean(pr5.ec);
        if (useComposer) {
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const deltaMs = pr5.et > 0 ? Math.max(0, now - pr5.et) : 16;
          pr5.et = now;
          pr5.ec!.beforeRender?.(now, deltaMs);
          pr5.ec!.render(deltaMs);
        } else {
          this.renderer.setRenderTarget?.(null);
          if (!xrOverride) this.renderer.autoClear = true;
          this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
          this.renderer.render(this.scene, renderCam);
        }
        // On WebGPURenderer, Three.js switches `renderCam.coordinateSystem` to
        // WebGPUCoordinateSystem ([0, 1] NDC Z) inside `render()`, updating
        // `renderCam.projectionMatrix`. Sync `projMatrix` / `vp` immediately so
        // post-render plugins (e.g. unified WebGPU Gaussian splats) match the
        // scene depth buffer even on frame 1.
        if (this.backendType === 'webgpu' && !xrOverride && renderCam.projectionMatrix) {
          this.projMatrix.set(renderCam.projectionMatrix.elements);
          mat4Multiply(vp, this.projMatrix, activeView);
        }
        // Screen-space AO (`ambient-occlusion`): multiplied into the scene
        // pass before contact shadows / outlines / bloom. Mono only.
        if (!xrOverride && !this.stereoSBS && !this.xrSessionActive) {
          const ssao = getSharedRegistry().screenSpaceAO;
          if (ssao) {
            const dbW =
              (this.gl as WebGL2RenderingContext | null)?.drawingBufferWidth ||
              this.canvas?.width ||
              vpW;
            const dbH =
              (this.gl as WebGL2RenderingContext | null)?.drawingBufferHeight ||
              this.canvas?.height ||
              vpH;
            this.lastAOApplied = ssao.render({
              viewer: this,
              renderer: this.renderer,
              scene: this.scene,
              camera: renderCam,
              width: dbW,
              height: dbH,
            });
          } else {
            this.lastAOApplied = false;
          }
        }
        this.contactShadow.render(
          this.renderer,
          renderCam,
          this.scene,
          this.modelRoot,
          this.bounds,
          this.meshObjects.length > 0,
          Boolean(xrOverride?.isAR),
          Boolean(this.hasAnyMixer() && this.playingAnimation),
        );
        if (!useComposer) {
          this.postProcessing.renderOutlines(
            this,
            this.renderer,
            renderCam,
            vpW,
            vpH,
            (entry) =>
              (entry.object3d ??
                this.syntheticMeshMap.get(entry)?.obj) as THREE.Mesh | undefined,
            this.clippingActive ? [this.clippingPlane] : null,
          );
        }
      } finally {
        if (xrOverride) {
          this.renderer.autoClear = prevAutoClear;
          this.scene.background = prevBg;
          if (xrOverride.isAR) {
            this.renderer.setClearColor?.(
              this.tmpColor.setRGB(
                this._clearColor[0],
                this._clearColor[1],
                this._clearColor[2],
              ),
              this._clearColor[3],
            );
          }
          this.renderer.setScissorTest?.(false);
        }
      }

      // Reset Three.js cached GL state before raw WebGL2 plugins (Gaussian Splats)
      // draw into the shared WebGL2 context and depth buffer.
      this.renderer.resetState?.();
    }

    if (gl) {
      gl.viewport?.(vpX, vpY, vpW, vpH);
    }
    const currentEye = xrOverride?.eye ?? 'none';
    for (const plugin of plugins) {
      plugin.onAfterRender?.(
        // tslint:disable-next-line:no-any
        gl as any,
        this,
        vp,
        currentEye,
        [vpX, vpY, vpW, vpH],
        activeProj,
      );
    }

    if (this.renderer && !( !xrOverride && !this.stereoSBS && pr5.ec )) {
      // Restore clean Three.js state after raw WebGL2 plugins finish.
      this.renderer.resetState?.();
      const bloomW =
        (this.gl as WebGL2RenderingContext | null)?.drawingBufferWidth ||
        this.canvas?.width ||
        vpW;
      const bloomH =
        (this.gl as WebGL2RenderingContext | null)?.drawingBufferHeight ||
        this.canvas?.height ||
        vpH;
      this.postProcessing.renderBloom(
        this,
        this.renderer,
        bloomW,
        bloomH,
        Boolean(xrOverride || this.xrSessionActive || this.stereoSBS),
      );
    }
  }

  /**
   * Advances camera damping, turntable auto-rotation, glTF animations, and
   * plugin update hooks by `dtSec` seconds without forcing a full WebGL draw.
   * Compatible with legacy `ThreeView.update(dt)`.
   */
  public update(dtSec = 0): void {
    if (this.destroyed) return;
    const dt = Number.isFinite(dtSec) ? Math.max(0, Math.min(dtSec, 0.1)) : 0;

    // Smooth camera damping (scaled by interpolationDecay; 100 = 0.12 default)
    const decay = Math.max(1, this.interpolationDecay);
    const alpha = Math.min(1, (0.12 * 100) / decay);
    this.currTheta += (this.targetTheta - this.currTheta) * alpha;
    this.currPhi += (this.targetPhi - this.currPhi) * alpha;
    this.currDistance += (this.targetDistance - this.currDistance) * alpha;
    const goal = this.targetGoal;
    const tgt = this.customTarget;
    if (goal && tgt) {
      let d = 0;
      for (let i = 0; i < 3; i++) {
        tgt[i] += (goal[i] - tgt[i]) * alpha;
        d += Math.abs(goal[i] - tgt[i]);
      }
      if (d < 1e-5) this.targetGoal = null;
    }
    this.updateCameraTransform();

    const now =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (
      dt > 0 &&
      this.autoRotate &&
      !this.dragging &&
      now - this.lastInteractTime >= this.autoRotateDelay
    ) {
      if (this.isCameraOutsideRoomForAutoRotate()) {
        this.turntableRotation += this.autoRotateSpeed * dt;
        this.updateTurntableMatrix();
      }
    }

    if (this.hasAnyMixer() && this.playingAnimation) {
      const extras = vPr5(this).em;
      if (this.mixer) {
        const preClips = this.collectActiveMixerClips();
        this.mixer.timeScale = this.animationTimeScale;
        this.mixer.update(dt);
        syncPlay(this as unknown as {activeAction: THREE.AnimationAction | null; playingAnimation: boolean}, _blendMap.get(this));
        this.syncClipsToGltf(preClips);
      }
      let extraRunning = false;
      for (const em of extras) {
        if (em.mx) {
          em.mx.timeScale = this.animationTimeScale;
          em.mx.update(dt);
          if (em.ac?.isRunning?.()) extraRunning = true;
        }
      }
      if (!this.playingAnimation && extraRunning) this.playingAnimation = true;
      else if (!this.mixer && !extraRunning && extras.some((e) => Boolean(e.ac))) this.playingAnimation = false;
      this.animationCurrentTimeSec = this.getCurrentTime();
      this.syncWorldMatrices();
      this.invalidateShadowMap();
      this.opts?.onAnimationFrame?.();
    }
    if (this.stepClampedAnimations(dt)) {
      this.syncWorldMatrices();
      this.invalidateShadowMap();
      this.requestRender();
      this.opts?.onAnimationFrame?.();
    }

    for (const plugin of getRegisteredPlugins()) {
      plugin.onUpdate?.(this, dt);
    }

    if (this.adaptiveExposure.enabled) {
      const nowMs =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (nowMs - this.lastMeterTimeMs >= 100) {
        this.lastMeterTimeMs = nowMs;
        this.sampleAdaptiveExposure();
      }
      if (!this.adaptiveExposure.settled) {
        const res = this.adaptiveExposure.step(dt);
        this.exposure = res.exposure;
        this.applyEffectiveExposure();
      }
    }
  }

  public stepFrame(dtSec = 1 / 60): void {
    if (this.destroyed || this.paused) return;
    // Clear before update/render so a re-entrant requestRender() inside a
    // plugin hook marks the next frame dirty without being wiped out.
    this.renderDirty = false;
    this.update(dtSec);

    const t0 =
      typeof performance !== 'undefined' ? performance.now() : 0;
    this.render();
    if (
      typeof performance !== 'undefined' &&
      typeof WebGL2RenderingContext !== 'undefined'
    ) {
      const elapsedMs = performance.now() - t0;
      const interactive =
        this.dragging ||
        Math.abs(this.targetTheta - this.currTheta) > 1e-4 ||
        Math.abs(this.targetPhi - this.currPhi) > 1e-4 ||
        Math.abs(this.targetDistance - this.currDistance) > 1e-4 ||
        Boolean(this.hasAnyMixer() && (this.playingAnimation || this.hasRunningClampedAnim()));
      this.recordRenderDurationForDpr(elapsedMs, interactive);
    }
  }

  private clearAutoRotateWakeTimer(): void {
    if (this.autoRotateWakeTimer !== null) {
      clearTimeout(this.autoRotateWakeTimer);
      this.autoRotateWakeTimer = null;
    }
  }

  private isCameraOutsideRoomForAutoRotate(): boolean {
    const bMin = this.bounds.min;
    const bMax = this.bounds.max;
    // The room's footprint as swept by the turntable about its pivot.
    const sw = this.turntableSwing(this.bounds.center[0], this.bounds.center[2]);
    const c = this.followTarget ?? this.customTarget ?? this.bounds.center;
    const sinPhi = this.currDistance * Math.sin(this.currPhi);
    const ex = c[0] + sinPhi * Math.sin(this.currTheta);
    const ey = c[1] + this.currDistance * Math.cos(this.currPhi);
    const ez = c[2] + sinPhi * Math.cos(this.currTheta);
    return (
      ey < bMin[1] - 0.15 ||
      ey > bMax[1] + 0.15 ||
      Math.hypot(ex - sw.x, ez - sw.z) >=
        Math.hypot(bMax[0] - bMin[0], bMax[2] - bMin[2]) * 0.5 + sw.pad + 0.15
    );
  }

  /**
   * World XZ center and radius pad of a model-frame sphere centered at
   * (`cx`, `cz`) swept by the turntable: while auto-rotate is on or the yaw is
   * non-zero the model swings about the pivot (the camera target), so the
   * swept sphere is centered on the pivot, padded by the offset to it.
   */
  private turntableSwing(cx: number, cz: number): {x: number; z: number; pad: number} {
    if (!this.autoRotate && this.turntableRotation === 0) return {x: cx, z: cz, pad: 0};
    const [px, , pz] = this.getTurntablePivot();
    return {x: px, z: pz, pad: Math.hypot(px - cx, pz - cz)};
  }

  /**
   * Returns whether the RAF loop should schedule another frame immediately.
   * When `false`, `ThreeJsView` sleeps at 0% idle GPU until `requestRender()`.
   */
  public shouldContinueLoop(nowMs?: number): boolean {
    if (this.destroyed || this.paused) return false;
    if (this.renderDirty || this.dragging || this.xrSessionActive || this.targetGoal) {
      return true;
    }
    if (
      Math.abs(this.targetTheta - this.currTheta) > 1e-4 ||
      Math.abs(this.targetPhi - this.currPhi) > 1e-4 ||
      Math.abs(this.targetDistance - this.currDistance) > 1e-4
    ) {
      return true;
    }
    if (this.hasAnyMixer() && (this.playingAnimation || this.hasRunningClampedAnim())) return true;
    if (this.activeVideoCount > 0) return true;
    if (this.adaptiveExposure.enabled && !this.adaptiveExposure.settled) {
      return true;
    }
    if (this.postProcessing.hasPulsingOutline) return true;
    if (this.renderedAtReducedDpr) return true;

    for (const plugin of getRegisteredPlugins()) {
      if (plugin.needsContinuousFrame?.(this)) return true;
    }

    if (this.autoRotate && this.isCameraOutsideRoomForAutoRotate()) {
      const now =
        nowMs ??
        (typeof performance !== 'undefined' ? performance.now() : Date.now());
      const elapsed = now - this.lastInteractTime;
      if (elapsed >= this.autoRotateDelay) {
        return true;
      }
      // Sleep during the autoRotateDelay countdown instead of spinning at 60Hz.
      if (this.autoRotateWakeTimer === null && typeof setTimeout !== 'undefined') {
        const waitMs = Math.max(16, Math.ceil(this.autoRotateDelay - elapsed));
        this.autoRotateWakeTimer = setTimeout(() => {
          this.autoRotateWakeTimer = null;
          if (!this.destroyed && this.running && !this.paused) {
            this.requestRender();
          }
        }, waitMs);
      }
    }
    return false;
  }

  /** Marks the viewer dirty and wakes the demand-driven RAF loop if idle. */
  public requestRender(): void {
    if (this.destroyed) return;
    this.renderDirty = true;
    if (
      this.running &&
      !this.paused &&
      !this.inRafTick &&
      this.rafId === null &&
      typeof requestAnimationFrame !== 'undefined'
    ) {
      this.scheduleNextRaf();
    }
  }

  /** Pauses (e.g. offscreen / lost context) or resumes the render loop. */
  public setPaused(paused: boolean): void {
    const next = Boolean(paused);
    if (this.paused === next) return;
    this.paused = next;
    if (next) {
      this.clearAutoRotateWakeTimer();
      if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else if (this.running && !this.destroyed) {
      this.requestRender();
    }
  }

  public isPaused(): boolean {
    return this.paused;
  }

  /** `true` when the demand-driven loop is asleep (0% idle GPU). */
  public isIdle(): boolean {
    return this.rafId === null;
  }

  private scheduleNextRaf(): void {
    if (
      this.rafId !== null ||
      this.inRafTick ||
      this.destroyed ||
      this.paused ||
      typeof requestAnimationFrame === 'undefined'
    ) {
      return;
    }
    this.lastFrameTime =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      this.rafId = null;
      if (this.destroyed || this.paused) return;
      const dt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      this.inRafTick = true;
      try {
        this.stepFrame(dt);
      } catch (err) {
        // Keep the loop alive to retry if update/render threw mid-frame.
        this.renderDirty = true;
        if (!this.frameErrorWarned) {
          this.frameErrorWarned = true;
          console.warn('[ThreeJsView] Render frame error:', err);
        }
      } finally {
        this.inRafTick = false;
      }
      if (this.destroyed || this.paused || !this.running) return;
      if (this.shouldContinueLoop(now)) {
        // Restore crisp full DPR for the final settle frame once motion stops.
        if (
          this.renderedAtReducedDpr &&
          !this.dragging &&
          Math.abs(this.targetTheta - this.currTheta) <= 1e-4 &&
          Math.abs(this.targetPhi - this.currPhi) <= 1e-4 &&
          Math.abs(this.targetDistance - this.currDistance) <= 1e-4 &&
          !(this.hasAnyMixer() && this.playingAnimation)
        ) {
          this.dynamicDprScale = 1.0;
          this.renderedAtReducedDpr = false;
          this.syncPixelRatio();
        }
        if (this.rafId === null) {
          this.rafId = requestAnimationFrame(tick);
        }
      } else {
        // Snap remaining sub-pixel damping residual so idle state is exact.
        this.currTheta = this.targetTheta;
        this.currPhi = this.targetPhi;
        this.currDistance = this.targetDistance;
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public start(): void {
    if (this.destroyed) return;
    this.running = true;
    this.renderDirty = true;
    if (!this.paused) {
      this.scheduleNextRaf();
    }
  }

  public stop(): void {
    this.running = false;
    this.clearAutoRotateWakeTimer();
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public destroy(): void {
    this.dispose();
  }

  public dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stop();
    const pr5 = vPr5(this);
    pr5.er?.dispose?.();
    pr5.er = null;
    pr5.ec = null;
    this.clearScene();
    this.clearBackdrop();
    if (typeof this.canvas?.removeEventListener === 'function') {
      this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
      this.canvas.removeEventListener('pointermove', this.onPointerMoveBound);
      this.canvas.removeEventListener('pointerup', this.onPointerUpBound);
      this.canvas.removeEventListener('pointercancel', this.onPointerCancelBound);
      this.canvas.removeEventListener('wheel', this.onWheelBound);
      this.canvas.removeEventListener('contextmenu', this.onContextMenuBound);
    }
    this.activePointers.clear();
    this.prevPinchDist = null;
    this.wasMultiTouch = false;
    this.setPanning(false, false);
    if (this.daylightPmremTimer !== null) {
      clearTimeout(this.daylightPmremTimer);
      this.daylightPmremTimer = null;
    }
    this.daylightEnvTarget?.dispose();
    this.daylightEnvTarget = null;
    if (this.daylightSkyDome) {
      this.daylightGroup.remove(this.daylightSkyDome);
      this.daylightSkyDome.geometry.dispose();
      this.daylightSkyDome = null;
    }
    this.daylightSkyMat?.dispose();
    this.daylightSkyMat = null;
    this.defaultEnvTarget?.dispose();
    this.defaultEnvTarget = null;
    this.legacyEnvTarget?.dispose();
    this.legacyEnvTarget = null;
    this.customEnvTarget?.dispose();
    this.customEnvTarget = null;
    if (this.scene) this.scene.environment = null;
    this.environmentTexture = null;
    if (this.groundedSkybox) {
      this.scene?.remove(this.groundedSkybox);
      this.groundedSkybox.geometry.dispose();
      (this.groundedSkybox.material as THREE.Material).dispose();
      this.groundedSkybox = null;
    }
    this.customSkyboxTexture?.dispose();
    this.customSkyboxTexture = null;
    this.disposeMeterPbos();
    this.meterTarget?.dispose();
    this.meterTarget = null;
    this.compressionLoaders.dispose();
    this.contactShadow.dispose();
    this.postProcessing.dispose();
    getSharedRegistry().screenSpaceAO?.dispose?.(this);
    this.pmremGenerator?.dispose();
    this.pmremGenerator = null;
    for (const plugin of getRegisteredPlugins()) {
      // tslint:disable-next-line:no-any
      plugin.onDestroy?.(this.gl as any, this);
      plugin.onDispose?.(this);
    }
    this.renderer.dispose();
  }

  // ---- Camera & Orbit ----

  private clampTheta(theta: number): number {
    let t = theta;
    if (this.minThetaLimit !== undefined) t = Math.max(this.minThetaLimit, t);
    if (this.maxThetaLimit !== undefined) t = Math.min(this.maxThetaLimit, t);
    return t;
  }

  private clampPhi(phi: number): number {
    const minP = this.minPhiLimit ?? MIN_PHI_DEFAULT;
    const maxP = this.maxPhiLimit ?? MAX_PHI_DEFAULT;
    return Math.max(minP, Math.min(maxP, phi));
  }

  private clampDistance(distance: number): number {
    const minD = this.followActive
      ? 0.01
      : (this.minDistanceLimit ?? Math.max(0.05, this.bounds.radius * 0.25));
    const maxD = this.maxDistanceLimit ?? Math.max(50, this.bounds.radius * 20);
    return Math.max(minD, Math.min(maxD, distance));
  }

  /**
   * Distance-adaptive near plane for depth precision. A fixed
   * `radius * 0.01` near plane wastes most of the depth range on large
   * architectural scenes viewed from outside (z-fighting on flush trims, worse
   * on 16-bit mobile depth), yet clips nearby walls when the eye is inside the
   * scene (walkthrough). Outside the bounding sphere of *all* meshes (including
   * `boundsIgnore` ground/backdrop), push near out toward the
   * sphere (35% of the gap); inside it, use a small near plane suited to interiors.
   */
  private computeNearPlane(ex: number, ey: number, ez: number): number {
    const r = this.bounds.radius;
    const legacy = Math.max(0.01, r * 0.01);
    const sphere = this.renderSphere;
    if (!sphere || this.followActive) return Math.min(legacy, 0.1);
    const sw = this.turntableSwing(sphere.center[0], sphere.center[2]);
    const gap =
      Math.hypot(ex - sw.x, ey - sphere.center[1], ez - sw.z) -
      sphere.radius -
      sw.pad;
    if (gap <= 0) {
      // Eye inside the scene (walkthrough / close orbit): favor no clipping.
      return Math.min(legacy, Math.max(0.02, Math.min(0.1, r * 0.002)));
    }
    return Math.max(legacy, Math.min(gap * 0.35, sphere.radius));
  }

  private computeEffectiveFovDeg(): number {
    const ideal =
      typeof this.idealAspect === 'number' && Number.isFinite(this.idealAspect)
        ? this.idealAspect
        : 1;
    const aspect = Math.max(0.01, this.camera?.aspect || 1);
    const scale = Math.max(1, ideal / aspect);
    if (scale <= 1) return this.fovDeg;
    const vertical = Math.tan((this.fovDeg * Math.PI) / 360) * scale;
    return Math.min(120, (2 * Math.atan(vertical) * 180) / Math.PI);
  }

  private updateCameraTransform(): void {
    const c = this.followTarget ?? this.customTarget ?? this.bounds.center;
    const sinPhi = this.currDistance * Math.sin(this.currPhi);
    const eyeX = c[0] + sinPhi * Math.sin(this.currTheta);
    const eyeY = c[1] + this.currDistance * Math.cos(this.currPhi);
    const eyeZ = c[2] + sinPhi * Math.cos(this.currTheta);

    this.camera.position.set(eyeX, eyeY, eyeZ);
    this.camera.lookAt(c[0], c[1], c[2]);
    this.camera.fov = this.computeEffectiveFovDeg();
    this.camera.near = this.computeNearPlane(eyeX, eyeY, eyeZ);
    this.camera.far =
      this.backdropMeshes.length > 0
        ? Math.max(1000, this.bounds.radius * 100)
        : Math.max(1000, this.bounds.radius * 100);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    if (this.cameraProjection === 'orthographic') {
      const aspect = Math.max(0.01, this.camera.aspect || 1);
      const halfH = Math.max(
        0.05,
        this.currDistance * Math.tan((this.fovDeg * Math.PI) / 360),
      );
      if (!this.orthoCamera) {
        this.orthoCamera = new THREE.OrthographicCamera(
          -halfH * aspect,
          halfH * aspect,
          halfH,
          -halfH,
          this.camera.near,
          this.camera.far,
        );
      } else {
        this.orthoCamera.left = -halfH * aspect;
        this.orthoCamera.right = halfH * aspect;
        this.orthoCamera.top = halfH;
        this.orthoCamera.bottom = -halfH;
        this.orthoCamera.near = this.camera.near;
        this.orthoCamera.far = this.camera.far;
      }
      this.orthoCamera.position.copy(this.camera.position);
      this.orthoCamera.lookAt(c[0], c[1], c[2]);
      this.orthoCamera.updateProjectionMatrix();
      this.orthoCamera.updateMatrixWorld();
      this.viewMatrix.set(this.orthoCamera.matrixWorldInverse.elements);
      this.projMatrix.set(this.orthoCamera.projectionMatrix.elements);
    } else {
      this.viewMatrix.set(this.camera.matrixWorldInverse.elements);
      this.projMatrix.set(this.camera.projectionMatrix.elements);
    }
    this.emitCameraChangeIfMoved();
  }

  private emitCameraChangeIfMoved(): void {
    if (!this.cameraReadyForCallbacks || !this.opts.onCameraChange) return;
    const c = this.followTarget ?? this.customTarget ?? this.bounds.center;
    if (
      Math.abs(this.currTheta - this.lastReportedTheta) <= 1e-5 &&
      Math.abs(this.currPhi - this.lastReportedPhi) <= 1e-5 &&
      Math.abs(this.currDistance - this.lastReportedDistance) <= 1e-5 &&
      Math.abs(this.turntableRotation - this.lastReportedTurntable) <= 1e-5 &&
      Math.abs(c[0] - this.lastReportedTargetX) <= 1e-5 &&
      Math.abs(c[1] - this.lastReportedTargetY) <= 1e-5 &&
      Math.abs(c[2] - this.lastReportedTargetZ) <= 1e-5 &&
      Math.abs(this.fovDeg - this.lastReportedFov) <= 1e-5 &&
      this.cameraProjection === this.lastReportedProjection
    ) {
      return;
    }
    this.lastReportedTheta = this.currTheta;
    this.lastReportedPhi = this.currPhi;
    this.lastReportedDistance = this.currDistance;
    this.lastReportedTurntable = this.turntableRotation;
    this.lastReportedTargetX = c[0];
    this.lastReportedTargetY = c[1];
    this.lastReportedTargetZ = c[2];
    this.lastReportedFov = this.fovDeg;
    this.lastReportedProjection = this.cameraProjection;
    const zoom =
      this.currDistance > 1e-6
        ? this.computeDefaultAutoDistance() / this.currDistance
        : 1;
    const source = this.dragging
      ? this.inputSource
      : this.pendingCameraChangeSource;
    if (!this.dragging) {
      this.pendingCameraChangeSource = 'none';
    }
    this.opts.onCameraChange({
      theta: this.currTheta,
      phi: this.currPhi,
      zoom,
      distance: this.currDistance,
      source,
    });
  }

  /** Switches between `'perspective'` and `'orthographic'` camera projection. */
  public setCameraProjection(mode: 'perspective' | 'orthographic'): void {
    const next = mode === 'orthographic' ? 'orthographic' : 'perspective';
    if (this.cameraProjection === next) return;
    this.cameraProjection = next;
    this.updateCameraTransform();
    this.render();
  }

  public getCameraProjection(): 'perspective' | 'orthographic' {
    return this.cameraProjection;
  }

  /** Pauses or resumes the continuous render loop for offscreen / background lifecycle. */
  public setLifecyclePaused(paused: boolean): void {
    this.setPaused(paused);
  }

  public isLifecyclePaused(): boolean {
    return this.isPaused();
  }

  public get customDistance(): boolean {
    return this.userAdjustedDistance;
  }

  public set customDistance(value: boolean) {
    this.userAdjustedDistance = Boolean(value);
  }

  public setCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
    distancePercent?: number,
  ): void {
    if (thetaDeg !== undefined) {
      this.targetTheta = this.clampTheta((thetaDeg * Math.PI) / 180);
    }
    if (phiDeg !== undefined) {
      this.targetPhi = this.clampPhi((phiDeg * Math.PI) / 180);
    }
    if (distancePercent !== undefined && distancePercent > 0) {
      const autoDist = this.computeDefaultAutoDistance();
      this.targetDistance = this.clampDistance((distancePercent / 100) * autoDist);
      this.userAdjustedDistance = true;
      this.requestedInitialDistance = null;
    } else if (distance !== undefined && distance > 0) {
      this.targetDistance = this.clampDistance(distance);
      this.userAdjustedDistance = true;
      this.requestedInitialDistance = null;
    }
    if (zoom !== undefined && zoom > 0) {
      this.targetDistance = this.clampDistance(
        this.computeDefaultAutoDistance() / zoom,
      );
      this.userAdjustedDistance = true;
      this.requestedInitialDistance = null;
    }
    this.requestRender();
  }

  public setDisableZoom(disabled: boolean): void {
    this.disableZoom = Boolean(disabled);
  }

  public setDisablePan(disabled: boolean): void {
    this.disablePan = Boolean(disabled);
    if (this.disablePan) this.setPanning(false, false);
  }

  public setDisableTap(disabled: boolean): void {
    this.disableTap = Boolean(disabled);
  }

  public setOrbitSensitivity(sensitivity: number): void {
    this.orbitSensitivity =
      Number.isFinite(sensitivity) && sensitivity >= 0 ? sensitivity : 1;
  }

  /** Wheel / pinch zoom speed multiplier (`zoom-sensitivity`, default `1`). */
  public setZoomSensitivity(sensitivity: number): void {
    this.zoomSensitivity =
      Number.isFinite(sensitivity) && sensitivity >= 0 ? sensitivity : 1;
  }

  /** Pan speed multiplier (`pan-sensitivity`, default `1`). */
  public setPanSensitivity(sensitivity: number): void {
    this.panSensitivity =
      Number.isFinite(sensitivity) && sensitivity >= 0 ? sensitivity : 1;
  }

  public getPanSensitivity(): number {
    return this.panSensitivity;
  }

  /** Global multiplier on all pointer input (`inputSensitivity`, default `1`). */
  public setInputSensitivity(sensitivity: number): void {
    this.inputSensitivity =
      Number.isFinite(sensitivity) && sensitivity >= 0 ? sensitivity : 1;
  }

  public getInputSensitivity(): number {
    return this.inputSensitivity;
  }

  /**
   * `<model-viewer>` `min-field-of-view` / `max-field-of-view`: the range that
   * zoom moves the field of view through, together with the orbit radius.
   */
  public setFieldOfViewLimits(minDeg: number, maxDeg: number): void {
    const lo = Number.isFinite(minDeg) ? Math.max(1, Math.min(179, minDeg)) : 1;
    const hi = Number.isFinite(maxDeg) ? Math.max(lo, Math.min(179, maxDeg)) : 179;
    this.minFovDeg = lo;
    this.maxFovDeg = hi;
    this.fovZoom = true;
  }

  /**
   * Zooms like `keyPresses` presses of `+` (negative zooms out), as
   * `<model-viewer>` `zoom()` does. No-op without camera controls or with
   * `disable-zoom`.
   */
  public zoom(keyPresses: number): void {
    if (!this.interactive || this.disableZoom || !keyPresses) return;
    this.inputSource = 'user-interaction';
    this.zoomLog(-ZOOM_STEP * keyPresses * this.zoomSensitivity);
  }

  /**
   * `<model-viewer>` `SmoothControls.adjustOrbit` zoom: `deltaZoom` (log
   * field-of-view units, `> 0` zooms out) moves the field of view between
   * the min / max field of view while the radius moves in step, reaching the
   * minimum radius at `min-field-of-view` and returning to the framed
   * distance at `max-field-of-view`. Past the max field of view (or without
   * limits set) the radius scales by `exp(deltaZoom)` up to the orbit limit.
   */
  private zoomLog(deltaZoom: number): void {
    deltaZoom *= this.inputSensitivity;
    if (!deltaZoom || !Number.isFinite(deltaZoom)) return;
    const r = this.targetDistance;
    const out = deltaZoom > 0;
    const fov = this.fovDeg;
    const lo = Math.min(this.minFovDeg, fov);
    const hi = Math.max(this.maxFovDeg, out ? 0 : fov);
    if (
      this.fovZoom &&
      (out ? fov < this.maxFovDeg - 1e-6 : fov > this.minFovDeg + 1e-6)
    ) {
      const goal = out
        ? this.clampDistance(Math.max(this.initialDistance, r))
        : this.clampDistance(0);
      const ratio =
        (goal - r) /
        (Math.log(out ? this.maxFovDeg : this.minFovDeg) - Math.log(fov));
      const next = r + deltaZoom * (Number.isFinite(ratio) ? ratio : 0);
      // Reach (never pass) the goal radius as the FOV reaches its limit.
      this.targetDistance = this.clampDistance(
        out ? Math.min(goal, next) : Math.max(goal, next),
      );
      this.setFieldOfView(
        Math.max(lo, Math.min(hi, Math.exp(Math.log(fov) + deltaZoom))),
      );
    } else {
      // Without field-of-view limits (bare ThreeJsView), or past them, zoom
      // scales the radius: a 2x pinch halves it.
      this.targetDistance = this.clampDistance(r * Math.exp(deltaZoom));
    }
    this.userAdjustedDistance = true;
    this.pendingCameraChangeSource = this.inputSource;
    this.lastInteractTime = performance.now();
    this.clearAutoRotateWakeTimer();
    this.requestRender();
  }

  /**
   * `<model-viewer>` tap-to-recenter: a quick tap (with pan and tap enabled)
   * re-targets the camera on the tapped surface, or resets the target and
   * zooms out on a miss. Off by default (`<three-live>` taps pick meshes).
   */
  public setTapRecenter(enabled: boolean): void {
    this.tapRecenter = Boolean(enabled);
  }

  /**
   * Pans the camera target by a screen-space drag of `dx`, `dy` CSS pixels
   * (the `<model-viewer>` shift+arrow keyboard pan). No-op with `disable-pan`.
   */
  public pan(dx: number, dy: number): void {
    if (!this.interactive || this.disablePan) return;
    this.inputSource = 'user-interaction';
    this.initPan();
    this.movePan(dx, dy);
    this.panPerPixel = 0;
  }

  private initPan(): void {
    const t = this.currTheta;
    const p = this.currPhi;
    const h = this.canvas?.clientHeight || this.canvas?.height || 150;
    this.panPerPixel = (PAN_SENSITIVITY * this.panSensitivity) / h;
    this.panProj = [
      -Math.cos(t),
      -Math.cos(p) * Math.sin(t),
      Math.sin(p),
      Math.sin(t),
      -Math.cos(p) * Math.cos(t),
    ];
  }

  /** `SmoothControls.movePan`: moves the target, clamped to the bounding sphere. */
  private movePan(dx: number, dy: number): void {
    if (this.followTarget) return;
    const k =
      this.inputSensitivity *
      this.currDistance *
      this.computeEffectiveFovDeg() *
      this.panPerPixel;
    const [a, b, c, d, e] = this.panProj;
    const {center, radius} = this.bounds;
    const t = this.customTarget ?? center;
    const v = [
      t[0] + (a * dx + b * dy) * k - center[0],
      t[1] + c * dy * k - center[1],
      t[2] + (d * dx + e * dy) * k - center[2],
    ];
    const len = Math.hypot(v[0], v[1], v[2]);
    const s = len > radius ? radius / len : 1;
    if (!Number.isFinite(k) || !Number.isFinite(s)) return;
    this.targetGoal = null;
    this.customTarget = [
      center[0] + v[0] * s,
      center[1] + v[1] * s,
      center[2] + v[2] * s,
    ];
    this.pendingCameraChangeSource = this.inputSource;
    this.lastInteractTime =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.clearAutoRotateWakeTimer();
    this.updateCameraTransform();
    this.requestRender();
  }

  private canvasCenterHit(clientX?: number, clientY?: number): HitDetail | null {
    const r = this.canvas?.getBoundingClientRect?.();
    if (!r || !r.width || !r.height) return null;
    return this.raycastFromScreenPoint(
      clientX ?? r.left + r.width / 2,
      clientY ?? r.top + r.height / 2,
    );
  }

  /**
   * `SmoothControls.resetRadius`: after a pan, moves the target onto the
   * surface under the screen center and changes the radius to match, so the
   * camera itself doesn't move.
   */
  private resetRadius(): void {
    const hit = this.canvasCenterHit();
    if (!hit || this.followTarget) return;
    const t = this.customTarget ?? this.bounds.center;
    const sp = Math.sin(this.currPhi);
    const n = [
      sp * Math.sin(this.currTheta),
      Math.cos(this.currPhi),
      sp * Math.cos(this.currTheta),
    ];
    const dr =
      n[0] * (hit.hitPoint[0] - t[0]) +
      n[1] * (hit.hitPoint[1] - t[1]) +
      n[2] * (hit.hitPoint[2] - t[2]);
    this.targetGoal = null;
    this.customTarget = [t[0] + n[0] * dr, t[1] + n[1] * dr, t[2] + n[2] * dr];
    this.currDistance = this.clampDistance(this.currDistance - dr);
    this.targetDistance = this.clampDistance(this.targetDistance - dr);
    this.userAdjustedDistance = true;
    this.updateCameraTransform();
    this.requestRender();
  }

  /** `SmoothControls.recenter`: tap re-targets the camera (see `setTapRecenter`). */
  private recenter(e: PointerEvent): void {
    if (this.followTarget) return;
    if (
      performance.now() > this.pointerDownTime + TAP_MS ||
      Math.abs(e.clientX - this.pointerDownX) > TAP_DISTANCE ||
      Math.abs(e.clientY - this.pointerDownY) > TAP_DISTANCE
    ) {
      return;
    }
    const hit = this.canvasCenterHit(e.clientX, e.clientY);
    if (hit) {
      this.customTarget ??= [...this.bounds.center];
      this.targetGoal = [...hit.hitPoint];
    } else {
      this.targetGoal = null;
      this.customTarget = this.initialCustomTarget
        ? [...this.initialCustomTarget]
        : null;
      if (!this.disableZoom) {
        this.targetDistance = this.clampDistance(this.initialDistance);
        if (this.fovZoom) {
          this.setFieldOfView(this.maxFovDeg);
        }
      }
    }
    this.pendingCameraChangeSource = this.inputSource;
    this.updateCameraTransform();
    this.requestRender();
  }

  private setPanning(start: boolean, show: boolean): void {
    if (start) this.initPan();
    else this.panPerPixel = 0;
    this.opts?.onPanChange?.(start && show);
  }

  /** `<model-viewer>` `getIdealAspect()`: width/height that frames the model. */
  public getIdealAspect(): number {
    return this.idealAspect;
  }

  /**
   * `<model-viewer>` `updateFraming()`: recomputes the bounds, bounding
   * sphere and ideal aspect from the current (possibly transformed or edited)
   * meshes, then re-frames the camera unless the user moved it.
   */
  public updateFraming(reframe = true): void {
    // Measure in the model's own frame, like a load: the turntable yaw (or an
    // AR placement / rig shift) is restored afterwards while keeping
    // `gltfRoot`'s `orientation` / `scale` intact.
    const savedRoot = new Float32Array(this.modelRootMatrix);
    this.modelRoot.matrix.identity();
    this.modelRoot.updateMatrixWorld(true);
    const restoreRoot = () => {
      this.modelRootMatrix.set(savedRoot);
      this.modelRoot.matrix.fromArray(savedRoot);
      this.modelRoot.updateMatrixWorld(true);
    };
    const ignored = (o: THREE.Object3D | null): boolean => {
      for (; o && o !== this.modelRoot; o = o.parent) {
        // tslint:disable-next-line:no-any
        const ud = o.userData as any;
        if (ud?.boundsIgnore === true || ud?.xr?.boundsIgnore === true) return true;
      }
      return false;
    };
    const allBox = new THREE.Box3();
    for (const m of this.meshObjects) allBox.expandByObject(m);
    const meshes = this.meshObjects.filter((m) => !ignored(m));
    const anyIgnored = meshes.length < this.meshObjects.length;
    const box = anyIgnored ? new THREE.Box3() : allBox;
    if (anyIgnored) {
      for (const m of meshes) box.expandByObject(m);
    }
    const v = new THREE.Vector3();
    const tightRadius = (
      list: THREE.Mesh[],
      center: THREE.Vector3,
      fb: THREE.Box3,
    ): number => {
      let maxSq = 0;
      for (const m of list) {
        visitMeshWorldVertices(m, (p) => {
          maxSq = Math.max(maxSq, center.distanceToSquared(p));
        }, v);
      }
      return Math.max(
        maxSq > 0 ? Math.sqrt(maxSq) : fb.getBoundingSphere(new THREE.Sphere()).radius,
        0.001,
      );
    };
    if (!allBox.isEmpty()) {
      const allCenter = allBox.getCenter(new THREE.Vector3());
      this.renderSphere = {
        center: [allCenter.x, allCenter.y, allCenter.z],
        radius: tightRadius(this.meshObjects, allCenter, allBox),
      };
    } else {
      this.renderSphere = null;
    }
    if (box.isEmpty()) {
      restoreRoot();
      return;
    }
    const c = box.getCenter(new THREE.Vector3());
    const radius =
      !anyIgnored && this.renderSphere
        ? this.renderSphere.radius
        : tightRadius(meshes, c, box);
    // Like <model-viewer>, the framing sphere is centered on the camera target.
    const tgt = this.customTarget;
    const fc = tgt ? new THREE.Vector3(tgt[0], tgt[1], tgt[2]) : c;
    this.bounds = {
      min: [box.min.x, box.min.y, box.min.z],
      max: [box.max.x, box.max.y, box.max.z],
      center: [c.x, c.y, c.z],
      radius,
    };
    this.framingRadius = tgt ? tightRadius(meshes, fc, box) : null;
    const half = (DEFAULT_FOV_DEG * Math.PI) / 360;
    const ideal = (this.framingRadius ?? radius) / Math.max(0.1, Math.sin(half));
    let maxTan = 0;
    for (const m of meshes) {
      visitMeshWorldVertices(m, (p) => {
        const denom = ideal - Math.abs(p.y - fc.y);
        if (denom > 1e-4) maxTan = Math.max(maxTan, Math.hypot(p.x - fc.x, p.z - fc.z) / denom);
      }, v);
    }
    this.idealAspect = maxTan > 0 ? maxTan / Math.tan(half) : 1;
    restoreRoot();
    // The pivot may have moved with the bounds center: rebuild a non-zero yaw.
    if (this.turntableRotation !== 0) this.lastAppliedTurntable = Number.NaN;
    if (reframe && !this.userAdjustedDistance) {
      const dist = this.clampDistance(this.computeDefaultInitialDistance());
      this.initialDistance = this.currDistance = this.targetDistance = dist;
    }
    this.syncWorldMatrices();
    this.updateGroundedSkybox();
    this.fitShadowCastingLight();
    this.invalidateShadowMap();
    this.updateCameraTransform();
    this.requestRender();
  }

  /**
   * `<model-viewer>` `orientation` (roll, pitch, yaw in radians) and `scale`
   * of the model root, applied scale-first then as a YXZ Euler rotation like
   * `ModelScene.applyTransform()`. Updates bounds and shadows but keeps the
   * camera until `updateFraming()`, like upstream.
   */
  public setModelTransform(orientation: number[], scale: number[]): void {
    this.modelOrientation = orientation;
    this.modelScale = scale;
    if (!this.gltfRoot) return;
    this.applyModelTransform();
    this.updateFraming(false);
  }

  private applyModelTransform(): void {
    const r = this.gltfRoot;
    if (!r) return;
    const [roll, pitch, yaw] = this.modelOrientation;
    r.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
    r.scale.fromArray(this.modelScale);
    r.updateMatrix();
  }

  /** `<model-viewer>` `skybox-height`: projects the skybox onto a ground plane. */
  public setSkyboxHeight(height: number): void {
    this.skyboxHeight = Number.isFinite(height) && height > 0 ? height : 0;
    this.updateGroundedSkybox();
    this.planarMirrors?.invalidate();
    this.requestRender();
  }

  private updateGroundedSkybox(): void {
    const map = this.customSkyboxTexture;
    const h = this.skyboxHeight;
    const old = this.groundedSkybox;
    if (old) {
      this.scene.remove(old);
      old.geometry.dispose();
      (old.material as THREE.Material).dispose();
      this.groundedSkybox = null;
    }
    if (!map || !h) {
      if (map && this.scene.background === null) this.scene.background = map;
      return;
    }
    const sky = new GroundedSkybox(map, h, GROUNDED_SKYBOX_SIZE * this.bounds.radius);
    sky.position.set(this.bounds.center[0], this.bounds.min[1] + h, this.bounds.center[2]);
    this.scene.add(sky);
    this.groundedSkybox = sky;
    this.scene.background = null;
  }

  /**
   * `true` when the model contains a baked shadow, using `<model-viewer>`'s
   * test: a flat (100:1) transparent mesh that spans the model's footprint on
   * its floor (x/z) or back wall (x/y).
   */
  public hasBakedShadow(): boolean {
    const box = new THREE.Box3();
    const size = new THREE.Vector3();
    const flat: THREE.Box3[] = [];
    const model = new THREE.Box3();
    for (const m of this.meshObjects) {
      box.setFromObject(m).getSize(size);
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      if (
        mats.every((mt) => (mt as THREE.Material | undefined)?.transparent) &&
        Math.max(size.x, size.y, size.z) >= 100 * Math.min(size.x, size.y, size.z)
      ) {
        flat.push(box.clone());
      } else {
        model.union(box);
      }
    }
    if (model.isEmpty()) return false;
    const {min, max} = model;
    model.getSize(size);
    return flat.some(
      (s) =>
        (s.min.y < min.y + size.y / 100 &&
          s.min.x <= min.x && s.max.x >= max.x &&
          s.min.z <= min.z && s.max.z >= max.z) ||
        (s.min.z < min.z + size.z / 100 &&
          s.min.x <= min.x && s.max.x >= max.x &&
          s.min.y <= min.y && s.max.y >= max.y),
    );
  }

  public setInterpolationDecay(decay: number): void {
    this.interpolationDecay =
      Number.isFinite(decay) && decay > 0 ? decay : 100;
  }

  /** Updates the touch-action policy used for 1-finger touch scroll disambiguation. */
  public setTouchAction(mode: string): void {
    const normalized = String(mode || 'pan-y').trim().toLowerCase();
    this.touchActionMode = normalized;
    if (this.canvas?.style) {
      this.canvas.style.touchAction = normalized;
    }
  }

  public getTouchAction(): string {
    return this.touchActionMode;
  }

  /** Incrementally orbits/zooms the target camera (used by keyboard controls). */
  public nudgeCamera(
    dThetaDeg: number,
    dPhiDeg: number,
    distanceScale = 1,
  ): void {
    const k = Math.PI / 180;
    if (dThetaDeg) {
      this.targetTheta = this.clampTheta(this.targetTheta + dThetaDeg * k);
    }
    if (dPhiDeg) {
      this.targetPhi = this.clampPhi(this.targetPhi + dPhiDeg * k);
    }
    if (
      distanceScale !== 1 &&
      Number.isFinite(distanceScale) &&
      distanceScale > 0
    ) {
      this.targetDistance = this.clampDistance(
        this.targetDistance * distanceScale,
      );
      this.userAdjustedDistance = true;
    }
    this.lastInteractTime =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.clearAutoRotateWakeTimer();
    this.requestRender();
  }

  public setInitialCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
    distancePercent?: number,
  ): void {
    this.setCamera(thetaDeg, phiDeg, distance, zoom, distancePercent);
    if (thetaDeg !== undefined) this.initialTheta = this.currTheta = this.targetTheta;
    if (phiDeg !== undefined) this.initialPhi = this.currPhi = this.targetPhi;
    if (
      (distance && distance > 0) ||
      (zoom && zoom > 0) ||
      (distancePercent && distancePercent > 0)
    ) {
      this.initialDistance = this.currDistance = this.targetDistance;
      this.requestedInitialDistance = {distance, zoom, distancePercent};
    }
    this.updateCameraTransform();
  }

  public getCameraOrbit(): {
    theta: number;
    phi: number;
    radius: number;
    toString(): string;
  } {
    const theta = this.currTheta;
    const phi = this.currPhi;
    const radius = this.currDistance;
    return {
      theta,
      phi,
      radius,
      toString() {
        return `${theta.toFixed(4)}rad ${phi.toFixed(4)}rad ${radius.toFixed(4)}m`;
      },
    };
  }

  public getCameraTarget(): {
    x: number;
    y: number;
    z: number;
    toString(): string;
  } {
    const c = this.followTarget ?? this.customTarget ?? this.bounds.center;
    return {
      x: c[0],
      y: c[1],
      z: c[2],
      toString() {
        return `${c[0].toFixed(4)}m ${c[1].toFixed(4)}m ${c[2].toFixed(4)}m`;
      },
    };
  }

  public getTarget(): [number, number, number] | null {
    return this.customTarget ? [...this.customTarget] : null;
  }

  public setTarget(
    x: number | [number, number, number] | null,
    y?: number,
    z?: number,
  ): void {
    this.targetGoal = null;
    if (x === null) {
      this.customTarget = null;
    } else if (Array.isArray(x)) {
      this.customTarget = [x[0], x[1], x[2]];
    } else {
      this.customTarget = [x, y ?? 0, z ?? 0];
    }
    this.updateCameraTransform();
  }

  /**
   * Records the authored `camera-target` that `resetCamera()` returns to
   * (`null` = bounding-box center). Transient pivots set via `setTarget()`
   * (walkthrough, focus animations) don't change it.
   */
  public setInitialTarget(t: readonly [number, number, number] | null): void {
    this.initialCustomTarget = t ? [t[0], t[1], t[2]] : null;
  }

  public clearTarget(): void {
    this.customTarget = null;
    this.updateCameraTransform();
  }

  /**
   * Computes the default FOV-aware auto-framing camera distance, matching
   * `<model-viewer>`'s bounding-sphere framing at 30deg default FOV while
   * scaling cleanly when custom FOVs are configured.
   */
  private computeDefaultAutoDistance(): number {
    if (this.distanceMode === 'absolute') {
      return 3.0;
    }
    const halfFovRad = ((this.fovDeg || DEFAULT_FOV_DEG) * Math.PI) / 360;
    const sinHalfFov = Math.max(0.1, Math.sin(halfFovRad));
    return (this.framingRadius ?? this.bounds.radius) / sinHalfFov;
  }

  /**
   * Default initial camera distance: `<model-viewer>`'s DEFAULT_CAMERA_ORBIT
   * radius of '105%' of the ideal distance (`computeDefaultAutoDistance()`,
   * which stays the 100% reference for `%` radii and `zoom`).
   */
  private computeDefaultInitialDistance(): number {
    if (this.distanceMode === 'absolute') {
      return this.computeDefaultAutoDistance();
    }
    return this.computeDefaultAutoDistance() * DEFAULT_RADIUS_FACTOR;
  }

  public computeFitDistance(
    fill?: number,
    thetaRad = this.targetTheta,
    phiRad = this.targetPhi,
  ): number {
    if (this.distanceMode === 'absolute') {
      return 3.0;
    }
    const rawFill = fill ?? this.cameraFitFill;
    if (rawFill === null || rawFill === undefined || !Number.isFinite(rawFill) || rawFill <= 0) {
      return this.computeDefaultInitialDistance();
    }
    const f = Math.max(0.1, Math.min(0.98, rawFill));
    const containerRect =
      typeof this.container?.getBoundingClientRect === 'function'
        ? this.container.getBoundingClientRect()
        : null;
    const canvasRect =
      typeof this.canvas?.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : null;
    const rect =
      containerRect && containerRect.width > 0 && containerRect.height > 0
        ? containerRect
        : canvasRect && canvasRect.width > 0 && canvasRect.height > 0
          ? canvasRect
          : null;
    const cw =
      (rect && rect.width > 0 ? rect.width : 0) ||
      this.canvas?.clientWidth ||
      this.canvas?.width ||
      0;
    const ch =
      (rect && rect.height > 0 ? rect.height : 0) ||
      this.canvas?.clientHeight ||
      this.canvas?.height ||
      0;
    const aspect =
      cw > 0 && ch > 0
        ? Math.max(0.1, cw / ch)
        : Math.max(0.1, Number.isFinite(this.camera?.aspect) && this.camera.aspect > 0 ? this.camera.aspect : 1);
    const fovRad = (this.fovDeg * Math.PI) / 180;
    const tanV = Math.max(1e-4, Math.tan(fovRad * 0.5));
    const tanH = tanV * aspect;

    const b = this.bounds;
    const min = b?.min ?? [-1, -1, -1];
    const max = b?.max ?? [1, 1, 1];
    const tgt = this.customTarget ?? b?.center ?? [0, 0, 0];
    const [tx, ty, tz] = tgt;

    const cosT = Math.cos(thetaRad);
    const sinT = Math.sin(thetaRad);
    const cosP = Math.cos(phiRad);
    const sinP = Math.sin(phiRad);
    const rx = cosT;
    const rz = -sinT;
    const ex = sinP * sinT;
    const ey = cosP;
    const ez = sinP * cosT;
    const ux = -cosP * sinT;
    const uy = sinP;
    const uz = -cosP * cosT;

    let maxNeed = 0;
    let maxZ = -Infinity;
    for (let ix = 0; ix < 2; ix++) {
      const dx = (ix ? max[0] : min[0]) - tx;
      for (let iy = 0; iy < 2; iy++) {
        const dy = (iy ? max[1] : min[1]) - ty;
        for (let iz = 0; iz < 2; iz++) {
          const dz = (iz ? max[2] : min[2]) - tz;
          const xc = Math.abs(dx * rx + dz * rz);
          const yc = Math.abs(dx * ux + dy * uy + dz * uz);
          const zc = dx * ex + dy * ey + dz * ez;
          const need = Math.max(zc + xc / (f * tanH), zc + yc / (f * tanV));
          if (need > maxNeed) maxNeed = need;
          if (zc > maxZ) maxZ = zc;
        }
      }
    }
    const r = Math.max(b?.radius ?? 1, 1e-3);
    const fallback = r / (f * Math.min(tanV, tanH));
    const minFront = Number.isFinite(maxZ) ? maxZ + 0.05 * r : 0.05;
    return Math.max(maxNeed > 0 ? maxNeed : fallback, minFront, 0.05);
  }

  /**
   * Returns the camera to the default distance (`camera-orbit` radius `auto`):
   * `<model-viewer>`'s 105% framing, the `camera-fit-fill` framing, or `3m` in
   * absolute mode. Re-resolved on every model load.
   */
  public useDefaultDistance(): void {
    this.userAdjustedDistance = false;
    this.requestedInitialDistance = null;
    if (this.cameraFitFill !== null) {
      this.fitCameraToBounds(this.cameraFitFill);
      return;
    }
    this.initialDistance = this.currDistance = this.targetDistance =
      this.clampDistance(this.computeDefaultInitialDistance());
    this.updateCameraTransform();
    this.requestRender();
  }

  public fitCameraToBounds(fill?: number): void {
    const targetFill = fill ?? this.cameraFitFill ?? 0.75;
    const dist = this.clampDistance(
      this.computeFitDistance(targetFill, this.targetTheta, this.targetPhi),
    );
    this.initialDistance = this.currDistance = this.targetDistance = dist;
    this.userAdjustedDistance = false;
    this.requestedInitialDistance = null;
    this.updateCameraTransform();
    this.requestRender();
  }

  public resetCamera(): void {
    this.targetTheta = this.initialTheta;
    this.targetPhi = this.initialPhi;
    this.targetDistance = this.initialDistance;
    this.targetGoal = null;
    // Back to the authored `camera-target` (like <model-viewer>), not the
    // bounds center; `null` when none was set.
    this.customTarget = this.initialCustomTarget
      ? [...this.initialCustomTarget]
      : null;
    this.requestRender();
  }

  public jumpCameraToGoal(): void {
    this.currTheta = this.targetTheta;
    this.currPhi = this.targetPhi;
    this.currDistance = this.targetDistance;
    if (this.targetGoal) {
      this.customTarget = [
        this.targetGoal[0],
        this.targetGoal[1],
        this.targetGoal[2],
      ];
      this.targetGoal = null;
    }
    this.updateCameraTransform();
    for (const plugin of getRegisteredPlugins()) {
      plugin.onUpdate?.(this, 0);
    }
    this.render();
  }

  public setFieldOfView(fovDeg: number): void {
    this.fovDeg = Math.max(1, Math.min(179, fovDeg));
    this.camera.fov = this.fovDeg;
    this.updateCameraTransform();
    this.requestRender();
  }

  public getFieldOfView(): number {
    return this.fovDeg;
  }

  public setCameraFitFill(fill: number | null): void {
    this.cameraFitFill =
      fill !== null && Number.isFinite(fill) && fill > 0
        ? Math.max(0.1, Math.min(0.98, fill))
        : null;
    if (
      !this.userAdjustedDistance &&
      this.distanceMode !== 'absolute' &&
      (this.meshObjects.length > 0 || this.backdropMeshes.length > 0)
    ) {
      if (this.cameraFitFill !== null) {
        this.fitCameraToBounds(this.cameraFitFill);
      } else {
        const dist = this.clampDistance(this.computeDefaultInitialDistance());
        this.initialDistance = this.currDistance = this.targetDistance = dist;
        this.updateCameraTransform();
        this.requestRender();
      }
    }
  }

  public getCameraFitFill(): number | null {
    return this.cameraFitFill;
  }

  public setOrbitLimits(limits: OrbitLimits): void {
    const r = Math.PI / 180;
    if (limits.minTheta !== undefined) this.minThetaLimit = limits.minTheta * r;
    if (limits.maxTheta !== undefined) this.maxThetaLimit = limits.maxTheta * r;
    if (limits.minPhi !== undefined) {
      this.minPhiLimit = Math.max(MIN_PHI_DEFAULT, limits.minPhi * r);
    }
    if (limits.maxPhi !== undefined) {
      this.maxPhiLimit = Math.min(MAX_PHI_DEFAULT, limits.maxPhi * r);
    }
    if (limits.minDistance !== undefined) {
      this.minDistanceLimit = limits.minDistance;
    }
    if (limits.maxDistance !== undefined) {
      this.maxDistanceLimit = limits.maxDistance;
    }
    this.targetTheta = this.clampTheta(this.targetTheta);
    this.targetPhi = this.clampPhi(this.targetPhi);
    this.targetDistance = this.clampDistance(this.targetDistance);
  }

  public getOrbitLimits(): OrbitLimits {
    const d = 180 / Math.PI;
    return {
      minTheta:
        this.minThetaLimit !== undefined ? this.minThetaLimit * d : undefined,
      maxTheta:
        this.maxThetaLimit !== undefined ? this.maxThetaLimit * d : undefined,
      minPhi:
        this.minPhiLimit !== undefined ? this.minPhiLimit * d : undefined,
      maxPhi:
        this.maxPhiLimit !== undefined ? this.maxPhiLimit * d : undefined,
      minDistance: this.minDistanceLimit,
      maxDistance: this.maxDistanceLimit,
    };
  }

  public setAutoRotate(enabled: boolean): void {
    this.autoRotate = enabled;
    this.clearAutoRotateWakeTimer();
    this.requestRender();
  }

  public getAutoRotate(): boolean {
    return this.autoRotate;
  }

  public setAutoRotateSpeed(radPerSec: number): void {
    this.autoRotateSpeed = radPerSec;
  }

  public getAutoRotateSpeed(): number {
    return this.autoRotateSpeed;
  }

  public setAutoRotateDelay(ms: number): void {
    this.autoRotateDelay = ms;
  }

  public getAutoRotateDelay(): number {
    return this.autoRotateDelay;
  }

  public setInteractive(interactive: boolean): void {
    this.interactive = interactive;
    if (!interactive) this.setPanning(false, false);
  }

  public isInteractive(): boolean {
    return this.interactive;
  }

  public setVisible(visible: boolean): void {
    this.modelRoot.visible = visible;
  }

  public setDistanceMode(mode: 'auto' | 'relative' | 'absolute'): void {
    this.distanceMode = mode;
  }

  public getDistanceMode(): 'auto' | 'relative' | 'absolute' {
    return this.distanceMode;
  }

  public follow(
    target: readonly [number, number, number] | string | null,
  ): void {
    if (
      Array.isArray(target) &&
      target.length >= 3 &&
      Number.isFinite(target[0] + target[1] + target[2])
    ) {
      this.followNodeName = null;
      this.followTarget = [target[0], target[1], target[2]];
      return;
    }
    if (typeof target === 'string' && target.length > 0) {
      this.followNodeName = target;
      const m = this.meshObjects.find((obj) => obj.name === target);
      if (m) {
        const pos = new THREE.Vector3();
        m.getWorldPosition(pos);
        this.followTarget = [pos.x, pos.y, pos.z];
        this.updateCameraTransform();
      }
      return;
    }
    this.followNodeName = null;
    this.followTarget = null;
    if (this.followActive) {
      this.followActive = false;
      this.targetPhi = this.clampPhi(this.initialPhi);
      this.targetDistance = this.clampDistance(this.initialDistance);
    }
  }

  public frameFollow(
    polarDeg?: number,
    distanceMeters?: number,
    thetaDeg?: number,
  ): void {
    if (
      polarDeg === undefined &&
      distanceMeters === undefined &&
      thetaDeg === undefined
    ) {
      if (!this.followNodeName) return;
      const m = this.meshObjects.find((obj) => obj.name === this.followNodeName);
      if (!m) return;
      const pos = new THREE.Vector3();
      m.getWorldPosition(pos);
      this.followTarget = [pos.x, pos.y, pos.z];
      this.updateCameraTransform();
      return;
    }
    this.followActive = true;
    this.autoRotate = false;
    this.turntableRotation = 0;
    this.updateTurntableMatrix();
    const k = Math.PI / 180;
    if (thetaDeg !== undefined && Number.isFinite(thetaDeg)) {
      this.targetTheta = this.clampTheta(thetaDeg * k);
    }
    if (polarDeg !== undefined && Number.isFinite(polarDeg)) {
      this.targetPhi = this.clampPhi(polarDeg * k);
    }
    if (distanceMeters !== undefined && Number.isFinite(distanceMeters)) {
      this.targetDistance = Math.max(
        0.01,
        Math.min(this.maxDistanceLimit ?? 1e4, distanceMeters),
      );
    }
  }

  public setXRSessionActive(active: boolean): void {
    const wasActive = this.xrSessionActive;
    this.xrSessionActive = Boolean(active);
    if (wasActive && !this.xrSessionActive) {
      this.updateTurntableMatrix();
      try {
        this.render();
      } catch {
        // Never throw when a post-session redraw fails (e.g. lost context).
      }
    }
  }

  public stepXRUpdate(dtSec = 1 / 60): void {
    let moved = false;
    if (this.hasAnyMixer() && this.playingAnimation) {
      const preClips = this.mixer ? this.collectActiveMixerClips() : [];
      this.mixer?.update(dtSec);
      if (preClips.length > 0) this.syncClipsToGltf(preClips);
      for (const em of vPr5(this).em) em.mx?.update(dtSec);
      moved = true;
    }
    if (this.stepClampedAnimations(dtSec)) {
      this.invalidateShadowMap();
      moved = true;
    }
    if (moved) this.syncWorldMatrices();
    for (const plugin of getRegisteredPlugins()) {
      plugin.onUpdate?.(this, dtSec);
    }
  }

  public projectPointToScreen(
    worldPos: [number, number, number],
    surfaceNormal?: [number, number, number],
  ): {x: number; y: number; z: number; visible: boolean} | null {
    const {width: w, height: h} = getCanvasRect(this.canvas);

    let px = worldPos[0];
    let py = worldPos[1];
    let pz = worldPos[2];
    let nx = surfaceNormal ? surfaceNormal[0] : 0;
    let ny = surfaceNormal ? surfaceNormal[1] : 0;
    let nz = surfaceNormal ? surfaceNormal[2] : 0;
    if (this.modelRoot) {
      syncModelRoot(this.modelRoot, this.modelRootMatrix);
      _triP.set(px, py, pz).applyMatrix4(this.modelRoot.matrixWorld);
      px = _triP.x;
      py = _triP.y;
      pz = _triP.z;
      if (surfaceNormal) {
        applyNorm(_triN.set(nx, ny, nz), this.modelRoot.matrixWorld);
        nx = _triN.x;
        ny = _triN.y;
        nz = _triN.z;
      }
    }

    let ndcX: number;
    let ndcY: number;
    let ndcZ: number;
    let eyeX: number;
    let eyeY: number;
    let eyeZ: number;
    const activeCam: THREE.Camera | null =
      this.cameraProjection === 'orthographic' && this.orthoCamera
        ? this.orthoCamera
        : this.camera;
    if (activeCam) {
      _triP.set(px, py, pz).project(activeCam);
      ndcX = _triP.x;
      ndcY = _triP.y;
      ndcZ = _triP.z;
      eyeX = activeCam.position.x;
      eyeY = activeCam.position.y;
      eyeZ = activeCam.position.z;
    } else {
      _triP.set(px, py, pz).applyMatrix4(_projM4.fromArray(this.viewMatrix));
      if (_triP.z >= 0) return {x: 0, y: 0, z: 1, visible: false};
      _triP.applyMatrix4(_projM4.fromArray(this.projMatrix));
      ndcX = _triP.x;
      ndcY = _triP.y;
      ndcZ = _triP.z;
      const c = this.followTarget ?? this.customTarget ?? this.bounds?.center ?? [0, 0, 0];
      const d = this.currDistance ?? 3, ph = this.currPhi ?? DEFAULT_PHI, th = this.currTheta ?? 0;
      const s = d * Math.sin(ph);
      eyeX = c[0] + s * Math.sin(th);
      eyeY = c[1] + d * Math.cos(ph);
      eyeZ = c[2] + s * Math.cos(th);
    }

    let visible = ndcZ >= -1 && ndcZ <= 1;
    if (visible && surfaceNormal) {
      const vx = eyeX - px;
      const vy = eyeY - py;
      const vz = eyeZ - pz;
      if (vx * nx + vy * ny + vz * nz < 0) {
        visible = false;
      }
    }
    return {
      x: (ndcX * 0.5 + 0.5) * w,
      y: (-ndcY * 0.5 + 0.5) * h,
      z: ndcZ,
      visible,
    };
  }

  // ---- Picking & Selection ----

  private raycastRaw(clientX: number, clientY: number): {
    hit: THREE.Intersection;
    mesh: THREE.Mesh;
    meshIndex: number;
    rect: {left: number; top: number; width: number; height: number};
  } | null {
    const rect = getCanvasRect(this.canvas);
    const mappedX = this.mapStereoPickX(clientX - rect.left, rect.width);
    const ndcX = (mappedX / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

    syncModelRoot(this.modelRoot, this.modelRootMatrix);

    this.applySectionPlaneFromElement();
    const activeSection = this.overrideSectionPlane ?? resolveSectionPlane(this);
    const clipActive = Boolean(
      activeSection &&
        ('enabled' in activeSection
          ? (activeSection as {enabled?: boolean}).enabled !== false
          : true),
    );

    const pickCam: THREE.Camera =
      this.cameraProjection === 'orthographic' && this.orthoCamera
        ? this.orthoCamera
        : this.camera;
    this.raycaster.setFromCamera(_pickUv.set(ndcX, ndcY), pickCam);
    const visibleMeshes = this.meshObjects.filter(
      (m) => isEffectivelyVisible(m) && !m.userData?.noHit,
    );
    const rawHits = this.raycaster.intersectObjects(visibleMeshes, false);
    const hits = clipActive
      ? rawHits.filter((h) => this.clippingPlane.distanceToPoint(h.point) >= 0)
      : rawHits;
    if (hits.length === 0) return null;

    const hit = hits[0];
    const mesh = hit.object as THREE.Mesh;
    const meshIndex =
      typeof mesh.userData.__tlMeshIndex === 'number'
        ? mesh.userData.__tlMeshIndex
        : this.meshObjects.indexOf(mesh);
    return {hit, mesh, meshIndex, rect};
  }

  public raycastFromScreenPoint(clientX: number, clientY: number): HitDetail | null {
    const raw = this.raycastRaw(clientX, clientY);
    if (!raw) return null;
    const {hit, mesh: m, meshIndex, rect} = raw;
    const normal = hit.face
      ? applyNorm(hit.face.normal.clone(), m.matrixWorld)
      : new THREE.Vector3(0, 1, 0);

    const modelIndex =
      typeof m.userData.__tlModelIndex === 'number'
        ? m.userData.__tlModelIndex
        : 0;
    let modelPoint: [number, number, number] | undefined;
    let modelNormal: [number, number, number] | undefined;
    const targetObj = this.getModels()[modelIndex] ?? this.modelRoot;
    if (targetObj) {
      const inv = this.tmpMat4.copy(targetObj.matrixWorld).invert();
      _triP.copy(hit.point).applyMatrix4(inv);
      applyNorm(_triN.copy(normal), inv);
      modelPoint = [_triP.x, _triP.y, _triP.z];
      modelNormal = [_triN.x, _triN.y, _triN.z];
    }

    const extras = sanitizeSelectionExtras(m.userData);
    const instanceId =
      typeof hit.instanceId === 'number' &&
      Number.isInteger(hit.instanceId) &&
      hit.instanceId >= 0
        ? hit.instanceId
        : undefined;
    const rawInstanceIds = m.userData?.instanceIds;
    const instanceTag =
      instanceId !== undefined &&
      Array.isArray(rawInstanceIds) &&
      typeof rawInstanceIds[instanceId] === 'string'
        ? rawInstanceIds[instanceId].slice(0, 128)
        : undefined;
    return {
      meshIndex,
      meshName: m.name || `mesh_${meshIndex}`,
      // The real glTF node (from GLTFLoader associations) so KHR_interactivity
      // `pointer/onSelect` on parent pivot nodes resolves; mesh order != node order.
      nodeIndex:
        typeof this.meshes?.[meshIndex]?.nodeIndex === 'number'
          ? this.meshes[meshIndex].nodeIndex
          : meshIndex,
      distance: hit.distance,
      hitPoint: [hit.point.x, hit.point.y, hit.point.z],
      normal: [normal.x, normal.y, normal.z],
      screenX: clientX - rect.left,
      screenY: clientY - rect.top,
      ...(extras ? {extras} : {}),
      ...(instanceId !== undefined ? {instanceId} : {}),
      ...(instanceTag !== undefined ? {instanceTag} : {}),
      // Internal model-space hit & UV metadata for `<model-viewer>` positionAndNormalFromPoint.
      ...({
        modelPoint,
        modelNormal,
        modelIndex,
        uv: hit.uv ? [hit.uv.x, hit.uv.y] : null,
      } as object),
    };
  }

  public surfaceFromPoint(clientX: number, clientY: number): string | null {
    const raw = this.raycastRaw(clientX, clientY);
    if (!raw?.hit.face) return null;
    const {hit, mesh, meshIndex} = raw;
    const {a, b, c} = hit.face;
    if (!readTriVerts(mesh, a, b, c)) return null;
    _triP.copy(hit.point);
    mesh.worldToLocal(_triP);
    _triN.copy(_triC).sub(_triA);
    _triB.sub(_triA);
    _triP.sub(_triA);
    const d00 = _triN.dot(_triN);
    const d01 = _triN.dot(_triB);
    const d02 = _triN.dot(_triP);
    const d11 = _triB.dot(_triB);
    const d12 = _triB.dot(_triP);
    const denom = d00 * d11 - d01 * d01;
    if (!denom) return null;
    const wC = (d11 * d02 - d01 * d12) / denom;
    const wB = (d00 * d12 - d01 * d02) / denom;
    const wA = 1 - wB - wC;
    if (!Number.isFinite(wA + wB + wC)) return null;
    const gm = typeof mesh.userData.__tlGltfMesh === 'number' ? mesh.userData.__tlGltfMesh : meshIndex;
    const gp = typeof mesh.userData.__tlGltfPrim === 'number' ? mesh.userData.__tlGltfPrim : 0;
    const mi = typeof mesh.userData.__tlModelIndex === 'number' ? mesh.userData.__tlModelIndex : 0;
    const base = `${gm} ${gp} ${a} ${b} ${c} ${wA.toFixed(3)} ${wB.toFixed(3)} ${wC.toFixed(3)}`;
    return mi > 0 ? `${mi} ${base}` : base;
  }

  public evaluateSurfaceHotspot(
    surface: string,
    modelIndexOverride?: number | null,
  ): {
    position: [number, number, number];
    normal: [number, number, number];
    modelIndex: number;
  } | null {
    const p = parseSurfaceString(surface);
    if (!p) return null;
    const mi =
      typeof modelIndexOverride === 'number' && Number.isInteger(modelIndexOverride) && modelIndexOverride >= 0
        ? modelIndexOverride
        : p.modelIndex;
    const modelMeshes = this.meshObjects.filter(
      (m) => (m.userData.__tlModelIndex ?? 0) === mi,
    );
    if (modelMeshes.length === 0) return null;
    const hasGltfIdx = modelMeshes.some((m) => typeof m.userData.__tlGltfMesh === 'number');
    const mesh =
      modelMeshes.find(
        (m) =>
          m.userData.__tlGltfMesh === p.meshIndex &&
          (m.userData.__tlGltfPrim ?? 0) === p.primitiveIndex,
      ) ?? (!hasGltfIdx && p.primitiveIndex === 0 ? modelMeshes[p.meshIndex] : undefined);
    if (!mesh) return null;
    syncModelRoot(this.modelRoot, this.modelRootMatrix);
    if (!readTriVerts(mesh, p.tri[0], p.tri[1], p.tri[2])) return null;
    const [w0, w1, w2] = p.bary;
    _triP
      .set(
        _triA.x * w0 + _triB.x * w1 + _triC.x * w2,
        _triA.y * w0 + _triB.y * w1 + _triC.y * w2,
        _triA.z * w0 + _triB.z * w1 + _triC.z * w2,
      );
    mesh.localToWorld(_triP);
    _triN.copy(_triB).sub(_triA).cross(_triC.sub(_triA));
    if (_triN.lengthSq() > 1e-12) _triN.normalize();
    else _triN.set(0, 1, 0);
    applyNorm(_triN, mesh.matrixWorld);
    if (this.modelRoot) {
      const inv = this.tmpMat4.copy(this.modelRoot.matrixWorld).invert();
      _triP.applyMatrix4(inv);
      applyNorm(_triN, inv);
    }
    return {
      position: [_triP.x, _triP.y, _triP.z],
      normal: [_triN.x, _triN.y, _triN.z],
      modelIndex: mi,
    };
  }

  public transformHotspotForModel(
    pos: [number, number, number],
    normal: [number, number, number],
    modelIndex: number,
  ): {
    position: [number, number, number];
    normal: [number, number, number];
  } {
    if (!Number.isInteger(modelIndex) || modelIndex < 0) {
      return {position: pos, normal};
    }
    const target = this.getModels()[modelIndex];
    if (!target || (modelIndex === 0 && this.gltfRoot)) return {position: pos, normal};
    target.updateMatrix();
    _triP.set(pos[0], pos[1], pos[2]).applyMatrix4(target.matrix);
    applyNorm(_triN.set(normal[0], normal[1], normal[2]), target.matrix);
    return {
      position: [_triP.x, _triP.y, _triP.z],
      normal: [_triN.x, _triN.y, _triN.z],
    };
  }

  public materialFromPoint(
    clientX: number,
    clientY: number,
  ): SceneGraphMaterial | null {
    const raw = this.raycastRaw(clientX, clientY);
    if (!raw?.hit.face) return null;
    const {hit, mesh} = raw;
    const mat = Array.isArray(mesh.material)
      ? mesh.material[hit.face.materialIndex ?? 0] ?? mesh.material[0]
      : mesh.material;
    if (!mat) return null;
    const pr5 = vPr5(this);
    const primaryHit =
      !pr5.em.length || this.gltfRoot || pr5.pm.length
        ? this.getModel().findMaterialForThreeMaterial(mat)
        : null;
    if (primaryHit) return primaryHit;
    for (const em of this.getExtraModels()) {
      const extraHit = em.findMaterialForThreeMaterial(mat);
      if (extraHit) return extraHit;
    }
    return null;
  }

  private resolveSceneNode(target: string | number): THREE.Object3D | null {
    if (typeof target === 'number') {
      return this.meshObjects[target] ?? null;
    }
    const name = String(target ?? '').trim();
    if (!name) return null;
    const directMesh = this.meshObjects.find((m) => m.name === name);
    if (directMesh) return directMesh;
    return this.modelRoot.getObjectByName(name) ?? null;
  }

  /** Incrementally toggles visibility of a node by name or mesh index without model reload. */
  public setNodeVisible(target: string | number, visible: boolean): boolean {
    const node = this.resolveSceneNode(target);
    if (!node) return false;
    node.visible = Boolean(visible);
    this.invalidateShadowMap();
    this.render();
    return true;
  }

  /** Incrementally updates a node's local TRS transform without model reload. */
  public setNodeTransform(
    target: string | number,
    transform: {
      position?: readonly number[];
      rotation?: readonly number[];
      scale?: readonly number[];
    },
  ): boolean {
    const node = this.resolveSceneNode(target);
    if (!node) return false;
    if (transform.position && transform.position.length >= 3) {
      node.position.set(
        Number(transform.position[0]) || 0,
        Number(transform.position[1]) || 0,
        Number(transform.position[2]) || 0,
      );
    }
    if (transform.rotation && transform.rotation.length >= 4) {
      node.quaternion.set(
        Number(transform.rotation[0]) || 0,
        Number(transform.rotation[1]) || 0,
        Number(transform.rotation[2]) || 0,
        Number(transform.rotation[3]) || 1,
      );
    }
    if (transform.scale && transform.scale.length >= 3) {
      node.scale.set(
        Number(transform.scale[0]) || 1,
        Number(transform.scale[1]) || 1,
        Number(transform.scale[2]) || 1,
      );
    }
    node.updateMatrixWorld(true);
    this.invalidateShadowMap();
    this.render();
    return true;
  }

  /** Incrementally sets a node's world-space pose without model reload. */
  public setNodeWorldPose(
    target: string | number,
    pose: {
      position?: readonly number[];
      rotation?: readonly number[];
      scale?: readonly number[];
    },
  ): boolean {
    const node = this.resolveSceneNode(target);
    if (!node) return false;
    if (node.parent) {
      node.parent.updateMatrixWorld(true);
      const invParent = node.parent.matrixWorld.clone().invert();
      const pos = pose.position
        ? new THREE.Vector3(
            Number(pose.position[0]) || 0,
            Number(pose.position[1]) || 0,
            Number(pose.position[2]) || 0,
          )
        : node.getWorldPosition(new THREE.Vector3());
      const quat = pose.rotation
        ? new THREE.Quaternion(
            Number(pose.rotation[0]) || 0,
            Number(pose.rotation[1]) || 0,
            Number(pose.rotation[2]) || 0,
            Number(pose.rotation[3]) || 1,
          )
        : node.getWorldQuaternion(new THREE.Quaternion());
      const scl = pose.scale
        ? new THREE.Vector3(
            Number(pose.scale[0]) || 1,
            Number(pose.scale[1]) || 1,
            Number(pose.scale[2]) || 1,
          )
        : node.getWorldScale(new THREE.Vector3());
      const worldMat = new THREE.Matrix4().compose(pos, quat, scl);
      const localMat = invParent.multiply(worldMat);
      localMat.decompose(node.position, node.quaternion, node.scale);
      node.updateMatrixWorld(true);
      this.invalidateShadowMap();
      this.render();
      return true;
    }
    return this.setNodeTransform(target, pose);
  }

  public setSelectedMesh(meshName: string): void {
    this.setSelectedMeshes(meshName ? [meshName] : []);
  }

  public setSelectedMeshes(names: readonly string[]): void {
    // Restore previous emissive highlights
    for (const [mat, color] of this.originalEmissives.entries()) {
      const std = mat as THREE.MeshStandardMaterial;
      if (std.emissive) std.emissive.copy(color);
    }
    this.originalEmissives.clear();

    this.selectedMeshNames = new Set(names.filter(Boolean));

    for (const m of this.meshObjects) {
      if (!this.selectedMeshNames.has(m.name)) continue;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std && std.emissive) {
          this.originalEmissives.set(mat, std.emissive.clone());
          std.emissive.setRGB(0.15, 0.35, 0.6);
        }
      }
    }
    this.requestRender();
  }

  /**
   * Returns `WebGPURenderer`'s shared `GPUDevice`, canvas color/MSAA target,
   * and scene depth buffer attachment so plugins (such as `xr-live-webgpu`
   * Gaussian splatting) can draw directly into the active WebGPU framebuffer
   * with hardware depth testing and zero CPU readback. Returns `null` when
   * running on `WebGLRenderer` or `WebGLBackend` fallback.
   */
  public getWebGPUScenePassContext(): {
    device: unknown;
    colorView: unknown;
    resolveTarget?: unknown;
    colorFormat: string;
    depthView: unknown | null;
    depthFormat: string | null;
    hasStencil: boolean;
    sampleCount: number;
    webgpuDepthNDC: boolean;
    onPresent?: () => void;
  } | null {
    if (this.backendType !== 'webgpu' || !this.backendReady || this.destroyed) {
      return null;
    }
    // tslint:disable-next-line:no-any Three.js WebGPUBackend internals
    const anyR = this.renderer as any;
    const backend = anyR?.backend;
    if (!backend?.isWebGPUBackend || !backend.device || !backend.context) {
      return null;
    }
    try {
      const renderCam =
        this.cameraProjection === 'orthographic' && this.orthoCamera
          ? this.orthoCamera
          : this.camera;
      const webgpuDepthNDC =
        // tslint:disable-next-line:no-any
        (renderCam as any)?.coordinateSystem === 2001 ||
        anyR.coordinateSystem === 2001;

      // When Three.js uses an internal HDR/MSAA `frameBufferTarget` (e.g. when
      // tone mapping is active), PBR meshes and their depth buffer live in
      // `frameBufferTarget` rather than the 1x swapchain `canvasTarget`. Render
      // splats directly into `frameBufferTarget` against its real depth buffer,
      // then invoke `_renderOutput(frameBufferTarget)` to tone-map & present.
      const fbt = anyR._getFrameBufferTarget?.() ?? null;
      if (fbt?.texture) {
        const texData = backend.get?.(fbt.texture);
        const fbtDepthObj =
          fbt.depthTexture ??
          anyR._textures?.get?.(fbt)?.depthTexture ??
          null;
        const fbtDepthData = fbtDepthObj ? backend.get?.(fbtDepthObj) : null;
        const fbtDepthTex =
          fbtDepthData?.msaaTextures?.[0] ??
          fbtDepthData?.msaaTexture ??
          fbtDepthData?.texture ??
          null;
        if (texData?.texture) {
          const msaaTex = texData.msaaTexture ?? null;
          const sampleCount = msaaTex ? Number(msaaTex.sampleCount) || 4 : 1;
          const colorView = msaaTex
            ? msaaTex.createView()
            : texData.texture.createView();
          const resolveTarget = msaaTex
            ? texData.texture.createView()
            : undefined;
          const colorFormat: string =
            (msaaTex ? msaaTex.format : texData.texture.format) || 'rgba16float';
          let depthView: unknown | null = null;
          let depthFormat: string | null = null;
          if (
            fbtDepthTex &&
            (Number(fbtDepthTex.sampleCount) || 1) === sampleCount
          ) {
            depthView = fbtDepthTex.createView();
            depthFormat = fbtDepthTex.format || 'depth24plus';
          } else {
            // Fallback to cached descriptor's depth attachment view if present.
            const descs = backend.get?.(fbt)?.descriptors;
            if (descs && typeof descs === 'object') {
              for (const k of Object.keys(descs)) {
                const dView = descs[k]?.depthStencilAttachment?.view;
                if (dView) {
                  depthView = dView;
                  depthFormat =
                    fbtDepthTex?.format ||
                    (fbt.stencilBuffer ? 'depth24plus-stencil8' : 'depth24plus');
                  break;
                }
              }
            }
          }
          return {
            device: backend.device,
            colorView,
            resolveTarget,
            colorFormat,
            depthView,
            depthFormat,
            hasStencil: Boolean(depthFormat && depthFormat.includes('stencil')),
            sampleCount,
            webgpuDepthNDC,
            onPresent:
              typeof anyR._renderOutput === 'function'
                ? () => {
                    anyR.setRenderTarget?.(null);
                    anyR._renderOutput(fbt);
                  }
                : undefined,
          };
        }
      }

      const currentTex = backend.context.getCurrentTexture();
      if (!currentTex) return null;
      // Direct-to-canvas path (e.g. NoToneMapping): read existing GPU textures
      // from `canvasTarget` without triggering `textureUtils` recreation.
      const canvasTarget = anyR.getCanvasTarget?.();
      const msaaColorTex = canvasTarget?.colorTexture
        ? backend.get?.(canvasTarget.colorTexture)?.texture
        : null;
      const depthTex = canvasTarget?.depthTexture
        ? backend.get?.(canvasTarget.depthTexture)?.texture
        : null;

      let colorView: unknown;
      let resolveTarget: unknown;
      let colorFormat: string = currentTex.format || 'bgra8unorm';
      let sampleCount = 1;

      if (msaaColorTex && (Number(msaaColorTex.sampleCount) || 1) > 1) {
        colorView = msaaColorTex.createView();
        resolveTarget = currentTex.createView();
        colorFormat = msaaColorTex.format || colorFormat;
        sampleCount = Number(msaaColorTex.sampleCount) || 4;
      } else {
        colorView = currentTex.createView();
      }

      let depthView: unknown | null = null;
      let depthFormat: string | null = null;
      if (depthTex && (Number(depthTex.sampleCount) || 1) === sampleCount) {
        depthView = depthTex.createView();
        depthFormat = depthTex.format || 'depth24plus';
      }
      return {
        device: backend.device,
        colorView,
        resolveTarget,
        colorFormat,
        depthView,
        depthFormat,
        hasStencil: Boolean(depthFormat && depthFormat.includes('stencil')),
        sampleCount,
        webgpuDepthNDC,
      };
    } catch {
      return null;
    }
  }

  public getSelectedMesh(): string {
    return [...this.selectedMeshNames][0] || '';
  }

  public getSelectedMeshes(): string[] {
    return [...this.selectedMeshNames];
  }

  public getActiveOutlineCount(): number {
    return this.postProcessing.activeOutlineCount;
  }

  /** Whether screen-space AO (`ambient-occlusion`) ran in the last mono frame. */
  public isAmbientOcclusionActive(): boolean {
    return this.lastAOApplied;
  }

  public getActiveBloom(): BloomTraitOptions | null {
    return this.postProcessing.activeBloom;
  }

  // ---- Animations, Variants & Transforms ----

  public getAvailableAnimations(): string[] {
    const names = this.threeClips.map((c) => c.name);
    for (const em of vPr5(this).em) {
      for (const c of em.cl) names.push(c.name);
    }
    return names;
  }

  private hasAnyMixer(): boolean {
    return Boolean(this.mixer) || vPr5(this).em.some((e) => Boolean(e.mx));
  }

  private initMixer(root: THREE.Object3D): void {
    this.mixer = new THREE.AnimationMixer(root);
    const emit = (type: string, detail: object) =>
      this.container?.dispatchEvent?.(
        new CustomEvent(type, {bubbles: true, composed: true, detail}),
      );
    // tslint:disable-next-line:no-any
    this.mixerLoopCb = (ev: any) => {
      const b = _blendMap.get(this);
      const clip = ev?.action?.getClip?.();
      const name: string = clip?.name ?? '';
      const idx = b ? b.m.findIndex((m) => m.name === name) : -1;
      if (b && idx !== -1 && ev?.action) {
        const m = b.m.splice(idx, 1)[0];
        ev.action.stop().setLoop(m.loopMode, m.repetitionCount).play();
      }
      emit('loop', {count: ev?.action?._loopCount ?? 0, name, uuid: clip?.uuid ?? ''});
    };
    // tslint:disable-next-line:no-any
    this.mixerFinishedHandler = (ev: any) => {
      const b = _blendMap.get(this);
      const clipName: string = ev?.action?.getClip?.()?.name ?? '';
      if (b && clipName && b.a.includes(clipName)) dropBlend(b, clipName);
      else if (ev?.action !== this.activeAction) return;
      syncPlay(this as unknown as {activeAction: THREE.AnimationAction | null; playingAnimation: boolean}, b);
      emit('finished', {action: ev.action, direction: ev.direction ?? 1});
    };
    this.mixer.addEventListener('loop', this.mixerLoopCb);
    this.mixer.addEventListener('finished', this.mixerFinishedHandler);
  }

  private resolveClipNodeMasks(
    clip: THREE.AnimationClip,
    clipIdx: number,
  ): Array<readonly [number, number]> {
    const nodes = this.nodeObjects;
    if (!Array.isArray(nodes) || nodes.length === 0) return [];
    const cached = this.clipNodeMaskCache?.get(clip);
    if (cached) return cached;
    const masks = new Map<number, number>();
    const addMask = (idx: number, bit: number) => {
      if (bit && idx >= 0 && idx < nodes.length) {
        masks.set(idx, (masks.get(idx) ?? 0) | bit);
      }
    };
    const pathBit = (p: string | undefined): number => {
      if (p === 'translation' || p === 'position') return 1;
      if (p === 'rotation' || p === 'quaternion') return 2;
      if (p === 'scale') return 4;
      return 0;
    };
    const gAnims = this.gltf?.animations;
    const gAnim =
      Array.isArray(gAnims) && clipIdx >= 0 && clipIdx < gAnims.length
        ? gAnims[clipIdx]
        : Array.isArray(gAnims) && clip.name
          ? gAnims.find((a: {name?: string}) => a?.name === clip.name)
          : undefined;
    if (Array.isArray(gAnim?.channels)) {
      for (const ch of gAnim.channels) {
        const n = ch?.target?.node;
        const bit = pathBit(ch?.target?.path);
        if (typeof n === 'number' && bit) {
          addMask(n, bit);
        }
      }
    }
    if (masks.size === 0 && Array.isArray(clip.tracks)) {
      for (const tr of clip.tracks) {
        const parsed = _T_PropertyBinding?.parseTrackName?.(tr.name);
        const bit = pathBit(parsed?.propertyName);
        if (!bit) continue;
        const rawNode = parsed?.nodeName ?? '';
        if (!rawNode) continue;
        const leafName = rawNode.includes('/') ? rawNode.slice(rawNode.lastIndexOf('/') + 1) : rawNode;
        for (let i = 0; i < nodes.length; i++) {
          const obj = nodes[i];
          if (!obj) continue;
          const sanitized =
            obj.name && _T_PropertyBinding?.sanitizeNodeName
              ? _T_PropertyBinding.sanitizeNodeName(obj.name)
              : obj.name;
          if (
            obj.name === rawNode ||
            obj.name === leafName ||
            sanitized === rawNode ||
            sanitized === leafName ||
            obj.uuid === rawNode
          ) {
            addMask(i, bit);
          }
        }
      }
    }
    const result = Array.from(masks.entries());
    this.clipNodeMaskCache?.set(clip, result);
    return result;
  }

  private collectActiveMixerClips(): THREE.AnimationClip[] {
    const seen = new Set<THREE.AnimationClip>();
    const activeClip = this.activeAction?.getClip?.();
    if (activeClip) seen.add(activeClip);
    const blended = _blendMap.get(this);
    if (blended) {
      for (const bName of blended.a) {
        for (let i = this.threeClips.length - 1; i >= 0; i--) {
          if (this.threeClips[i]?.name === bName) {
            seen.add(this.threeClips[i]!);
            break;
          }
        }
      }
      for (const act of blended.f) {
        const fc = act?.getClip?.();
        if (fc) seen.add(fc);
      }
    }
    return Array.from(seen);
  }

  private syncClipsToGltf(clips: readonly THREE.AnimationClip[]): void {
    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i]!;
      this.syncNodeTransformsToGltf(
        this.resolveClipNodeMasks(clip, this.threeClips.indexOf(clip)),
      );
    }
  }

  /**
   * Mirrors animated `nodeObjects[i]` local TRS channels back into
   * `this.gltf.nodes[i]` so `interactivity.ts`'s `resolveNodeWorldMatrices(gltf)`
   * never snaps `toggleAnimation` / `AnimationMixer` poses back when another
   * node's `toggleTransform` fires, while preserving any non-animated TRS
   * channels on the same node.
   */
  private syncNodeTransformsToGltf(
    nodeMasks: ReadonlyArray<readonly [number, number]>,
  ): void {
    const gNodes = this.gltf?.nodes;
    const nodes = this.nodeObjects;
    if (!Array.isArray(gNodes) || !Array.isArray(nodes) || nodeMasks.length === 0) return;
    let tmpPos: THREE.Vector3 | null = null;
    let tmpQuat: THREE.Quaternion | null = null;
    let tmpScale: THREE.Vector3 | null = null;
    const ensureTmp = () => {
      if (!tmpPos) {
        tmpPos = new THREE.Vector3();
        tmpQuat = new THREE.Quaternion();
        tmpScale = new THREE.Vector3();
      }
    };
    for (let i = 0; i < nodeMasks.length; i++) {
      const [idx, mask] = nodeMasks[i]!;
      if (!mask) continue;
      const obj = nodes[idx];
      const gn = gNodes[idx];
      if (!obj || !gn) continue;
      if (!obj.matrixAutoUpdate) {
        if ((mask & 7) !== 7) {
          ensureTmp();
          obj.matrix.decompose(tmpPos!, tmpQuat!, tmpScale!);
          if (!(mask & 1)) obj.position.copy(tmpPos!);
          if (!(mask & 2)) obj.quaternion.copy(tmpQuat!);
          if (!(mask & 4)) obj.scale.copy(tmpScale!);
        }
        obj.matrixAutoUpdate = true;
      }
      if (gn.matrix) {
        if ((mask & 7) !== 7 && Array.isArray(gn.matrix) && gn.matrix.length === 16) {
          ensureTmp();
          this.tmpMat4.fromArray(gn.matrix).decompose(tmpPos!, tmpQuat!, tmpScale!);
          if (!(mask & 1)) gn.translation = [tmpPos!.x, tmpPos!.y, tmpPos!.z];
          if (!(mask & 2)) gn.rotation = [tmpQuat!.x, tmpQuat!.y, tmpQuat!.z, tmpQuat!.w];
          if (!(mask & 4)) gn.scale = [tmpScale!.x, tmpScale!.y, tmpScale!.z];
        }
        delete gn.matrix;
      }
      if (mask & 1) gn.translation = [obj.position.x, obj.position.y, obj.position.z];
      if (mask & 2) {
        gn.rotation = [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w];
      }
      if (mask & 4) gn.scale = [obj.scale.x, obj.scale.y, obj.scale.z];
    }
  }

  private stepClampedAnimations(dtSec: number): boolean {
    if (!this.mixer || !this.clampedAnims?.size || !Number.isFinite(dtSec) || dtSec < 0) {
      return false;
    }
    let anyActive = false;
    const touchedMasks = new Map<number, number>();
    for (const st of this.clampedAnims.values()) {
      if (!st.running) continue;
      anyActive = true;
      const step = dtSec / Math.max(1e-4, st.durationSec);
      if (st.targetU > st.u) {
        st.u = Math.min(st.targetU, st.u + step);
      } else if (st.targetU < st.u) {
        st.u = Math.max(st.targetU, st.u - step);
      }
      if (Math.abs(st.u - st.targetU) <= 1e-6) {
        st.u = st.targetU;
        st.running = false;
      }
      const eu =
        st.easing === 'easeInOut'
          ? st.u * st.u * (3 - 2 * st.u)
          : st.easing === 'easeOut'
            ? 1 - (1 - st.u) * (1 - st.u)
            : st.easing === 'easeIn'
              ? st.u * st.u
              : st.u;
      st.action.enabled = true;
      st.action.paused = true;
      st.action.setEffectiveWeight(1);
      st.action.time = eu * (st.clip.duration || 0);
      for (const [idx, mask] of st.targetNodeMasks) {
        touchedMasks.set(idx, (touchedMasks.get(idx) ?? 0) | mask);
      }
    }
    if (anyActive) {
      this.mixer.update(0);
      if (touchedMasks.size > 0) {
        this.syncNodeTransformsToGltf(Array.from(touchedMasks.entries()));
      }
    }
    return anyActive;
  }

  private hasRunningClampedAnim(): boolean {
    if (!this.clampedAnims) return false;
    for (const st of this.clampedAnims.values()) {
      if (st.running) return true;
    }
    return false;
  }

  public playAnimation(
    name?: string,
    options?: {
      repetitions?: number;
      pingpong?: boolean;
      modelIndex?: number;
      speed?: number;
      clamp?: boolean;
      duration?: number;
      easing?: 'linear' | 'easeInOut' | 'easeOut' | 'easeIn';
    },
  ): void {
    if (options?.clamp && this.mixer && this.threeClips.length) {
      let clipIdx = -1;
      if (typeof name === 'string' && name.length > 0) {
        clipIdx = this.threeClips.findIndex((c) => c.name === name);
        if (clipIdx < 0 && /^#\d+$/.test(name)) {
          const parsed = Number(name.slice(1));
          if (parsed >= 0 && parsed < this.threeClips.length) clipIdx = parsed;
        }
        if (clipIdx < 0) return;
      } else {
        clipIdx = 0;
      }
      const clip = this.threeClips[clipIdx];
      if (clip) {
        if (!this.clampedAnims) this.clampedAnims = new Map();
        const key = clip.name || `#${clipIdx}`;
        const dir = (options.speed ?? 1) < 0 ? -1 : 1;
        const speedMag = Math.max(1e-4, Math.abs(options.speed ?? 1));
        const durSec =
          options.duration !== undefined &&
          Number.isFinite(options.duration) &&
          options.duration > 0
            ? options.duration
            : Math.max(1e-4, (clip.duration || 1) / speedMag);
        let st = this.clampedAnims.get(key);
        if (!st) {
          const act = this.mixer.clipAction(clip);
          act.stopFading().stopWarping();
          act.enabled = true;
          act.paused = true;
          act.setEffectiveWeight(1);
          act.play();
          st = {
            clip,
            action: act,
            u: dir < 0 ? 1 : 0,
            targetU: dir > 0 ? 1 : 0,
            durationSec: durSec,
            easing: options.easing || 'linear',
            running: true,
            targetNodeMasks: this.resolveClipNodeMasks(clip, clipIdx),
          };
          this.clampedAnims.set(key, st);
        } else {
          st.targetU = dir > 0 ? 1 : 0;
          st.durationSec = durSec;
          if (options.easing) st.easing = options.easing;
          st.running = true;
        }
        this.requestRender();
        return;
      }
    }
    const targetIdx = typeof options?.modelIndex === 'number' ? options.modelIndex : null;
    const reps = options?.repetitions;
    const stopZero = reps !== undefined && Number.isFinite(reps) && reps <= 0;
    const run = (
      mixer: THREE.AnimationMixer | null,
      clips: THREE.AnimationClip[],
      clipName: string | null | undefined,
      prev: THREE.AnimationAction | null,
      isPrimary: boolean,
    ): THREE.AnimationAction | null => {
      if (!mixer || !clips.length) return prev;
      const clip = pickAnimClip(clips, clipName)!;
      if (isPrimary && this.clampedAnims) {
        const cIdx = clips.indexOf(clip);
        this.clampedAnims.delete(clip.name || `#${Math.max(0, cIdx)}`);
      }
      prev?.stop();
      const act = mixer.clipAction(clip);
      act.paused = false;
      if (isPrimary) {
        this.activeAction = act;
        const b = _blendMap.get(this);
        if (b) { b.f.delete(act); dropBlend(b, clip.name); }
      }
      act.stopFading().stopWarping();
      if (stopZero) { act.stop(); return act; }
      if (reps !== undefined && Number.isFinite(reps)) {
        const c = Math.floor(reps);
        act.clampWhenFinished = true;
        act.setLoop(options?.pingpong ? _T_LoopPingPong : c === 1 ? _T_LoopOnce : _T_LoopRepeat, c).reset();
        if (this.animationTimeScale < 0 && clip.duration > 0) act.time = clip.duration;
      } else {
        act.clampWhenFinished = false;
        act.setLoop(options?.pingpong ? _T_LoopPingPong : _T_LoopRepeat, Infinity);
      }
      act.play();
      return act;
    };

    const hasP = Boolean(this.gltfRoot);
    let started = false;
    if ((targetIdx === null || (hasP && targetIdx === 0)) && this.mixer && this.threeClips.length) {
      const act = run(this.mixer, this.threeClips, name, this.activeAction, true);
      if (act && !stopZero) started = true;
    }
    const extras = vPr5(this).em;
    for (let i = 0; i < extras.length; i++) {
      const em = extras[i];
      if (targetIdx !== null && targetIdx !== (hasP ? i + 1 : i)) continue;
      if (!em.mx || !em.cl.length) continue;
      em.ac = run(em.mx, em.cl, em.an ?? name, em.ac, false);
      if (em.ac && !stopZero) started = true;
    }
    if (started) { this.playingAnimation = true; this.requestRender(); }
    else if (stopZero) {
      const b = _blendMap.get(this);
      const anyRunning =
        Boolean(this.activeAction?.isRunning?.()) ||
        Boolean(b && (b.a.length || b.f.size)) ||
        extras.some((e) => Boolean(e.ac?.isRunning?.()));
      if (!anyRunning) this.playingAnimation = false;
    }
  }

  public getAppendedAnimations(): string[] {
    return [...(_blendMap.get(this)?.a ?? [])];
  }

  public appendAnimation(
    name: string,
    options?: {
      pingpong?: boolean;
      pingPong?: boolean;
      repetitions?: number | string | null;
      weight?: number | string;
      timeScale?: number | string;
      fade?: boolean | number | string;
      warp?: boolean | number | string;
      relativeWarp?: boolean;
      time?: number | string | null;
      stop?: boolean;
      clampWhenFinished?: boolean;
      modelIndex?: number;
    },
  ): boolean {
    const res = resolveBlend(this as unknown as Parameters<typeof resolveBlend>[0], name);
    if (!res) return false;
    const {b, clip, action, name: targetName} = res;
    const opts = options ?? {};
    const r = toNum(opts.repetitions);
    const reps = Number.isFinite(r) ? Math.max(1, Math.floor(r)) : Infinity;
    const loopMode: THREE.AnimationActionLoopStyles =
      opts.pingpong || opts.pingPong
        ? THREE.LoopPingPong
        : reps === 1
          ? THREE.LoopOnce
          : THREE.LoopRepeat;
    const w = toNum(opts.weight);
    const ts = toNum(opts.timeScale);
    const t = toNum(opts.time);
    const timeScale = Number.isFinite(ts) && ts >= 0 ? ts : 1;
    const fadeSec = parseDur(opts.fade, 1.25, 0);
    const warpSec = parseDur(opts.warp, 1.25, 0);

    if (
      (Boolean(opts.repetitions) || 'pingpong' in opts || 'pingPong' in opts) &&
      b.a.includes(targetName) &&
      !opts.stop &&
      !b.m.some((m) => m.name === targetName)
    ) {
      b.m.push({name: targetName, loopMode, repetitionCount: reps});
    }

    b.f.delete(action);
    const prevScale = action.timeScale;
    if (opts.stop) action.stop();
    if (Number.isFinite(t)) action.time = Math.min(Math.max(t, 0), clip.duration);
    if (fadeSec > 0) {
      action.enabled = true;
      action.paused = false;
      action.fadeIn(fadeSec);
    } else {
      action.stopFading();
      action.weight = Number.isFinite(w) && w >= 0 && w <= 1 ? w : 1;
    }
    if (warpSec > 0) {
      action.warp((opts.relativeWarp ?? true) ? prevScale : 0, timeScale, warpSec);
    } else {
      action.stopWarping();
      action.timeScale = timeScale;
    }
    if (!action.isRunning()) {
      if (clip.duration > 0 && action.time >= clip.duration) action.stop();
      action.setLoop(loopMode, reps);
      action.paused = false;
      action.enabled = true;
      action.clampWhenFinished = opts.clampWhenFinished ?? true;
      action.play();
    }
    if (!b.a.includes(targetName)) b.a.push(targetName);
    this.playingAnimation = true;
    this.requestRender();
    return true;
  }

  public detachAnimation(
    name: string,
    options?: {fade?: boolean | number | string; modelIndex?: number},
  ): boolean {
    const res = resolveBlend(this as unknown as Parameters<typeof resolveBlend>[0], name);
    if (!res) return false;
    const {b, action, name: targetName} = res;
    const fadeSec = parseDur(options?.fade, 1.5, 1.5);
    if (fadeSec > 0 && action.isRunning()) {
      action.fadeOut(fadeSec);
      b.f.add(action);
      this.playingAnimation = true;
    } else {
      action.stop();
      b.f.delete(action);
    }
    dropBlend(b, targetName);
    syncPlay(this as unknown as {activeAction: THREE.AnimationAction | null; playingAnimation: boolean}, b);
    this.requestRender();
    return true;
  }

  /** Smoothly cross-fades to a named glTF animation clip via `THREE.AnimationMixer`. */
  public crossFadeAnimation(name: string, durationSec = 0.3): void {
    if (!this.mixer || this.threeClips.length === 0) return;
    const clip = this.threeClips.find((c) => c.name === name);
    if (!clip) return;
    const next = this.mixer.clipAction(clip);
    next.reset().play();
    if (this.activeAction && this.activeAction !== next) {
      this.activeAction.crossFadeTo(next, Math.max(0, durationSec), true);
    }
    this.activeAction = next;
    this.playingAnimation = true;
  }

  /** Wires an optional Meshopt decoder directly into `GLTFLoader`. */
  // tslint:disable-next-line:no-any
  public setMeshoptDecoder(decoder: any): void {
    this.loader.setMeshoptDecoder(decoder);
    this.compressionLoaders.markManualMeshopt(Boolean(decoder));
  }

  /** Wires an optional `DRACOLoader` directly into `GLTFLoader`. */
  // tslint:disable-next-line:no-any
  public setDRACOLoader(dracoLoader: any): void {
    this.loader.setDRACOLoader(dracoLoader);
    this.compressionLoaders.markManualDraco(Boolean(dracoLoader));
  }

  /** Wires an optional `KTX2Loader` directly into `GLTFLoader`. */
  // tslint:disable-next-line:no-any
  public setKTX2Loader(ktx2Loader: any): void {
    this.manualKtx2Loader = ktx2Loader ?? null;
    this.loader.setKTX2Loader(ktx2Loader);
    this.compressionLoaders.markManualKtx2(Boolean(ktx2Loader));
  }

  /** Renders a `THREE.Texture` (including GPU-compressed KTX2) onto a 2D canvas. */
  public rasterizeTextureToCanvas(
    tex: THREE.Texture,
    width: number,
    height: number,
  ): HTMLCanvasElement | null {
    if (typeof document === 'undefined' || !this.renderer) return null;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return null;
    const rt = new THREE.WebGLRenderTarget(w, h);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        tMap: {value: tex},
        uSrgb: {value: tex.colorSpace === THREE.SRGBColorSpace ? 1 : 0},
      },
      vertexShader:
        'varying vec2 vUv;void main(){vUv=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader:
        'uniform sampler2D tMap;uniform float uSrgb;varying vec2 vUv;void main(){vec4 c=texture2D(tMap,vUv);if(uSrgb>.5)c.rgb=mix(pow(max(c.rgb,0.),vec3(1./2.4))*1.055-.055,c.rgb*12.92,step(c.rgb,vec3(.0031308)));gl_FragColor=c;}',
      depthTest: false,
      depthWrite: false,
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(geo, mat));
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const prevRt = this.renderer.getRenderTarget();
    try {
      this.renderer.setRenderTarget(rt);
      this.renderer.render(scene, cam);
      const buf = new Uint8Array(w * h * 4);
      this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
      const imgData = ctx.createImageData(w, h);
      if (tex.flipY) {
        const row = w * 4;
        for (let y = 0; y < h; y++) {
          imgData.data.set(buf.subarray((h - 1 - y) * row, (h - y) * row), y * row);
        }
      } else {
        imgData.data.set(buf);
      }
      ctx.putImageData(imgData, 0, 0);
      return canvas;
    } finally {
      this.renderer.setRenderTarget(prevRt);
      rt.dispose();
      mat.dispose();
      geo.dispose();
    }
  }

  private wrapSceneTexture(
    tex: THREE.Texture,
    name: string,
    uri?: string,
  ): SceneGraphTexture {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    this.createdTextures.add(tex);
    const wrapped = new SceneGraphTexture(
      () => {
        if (!this.destroyed) {
          this.render();
          this.requestRender();
        }
      },
      tex,
      {
        name,
        imageMeta: {
          uri,
          rasterizeTexture: (t, w, h) => this.rasterizeTextureToCanvas(t, w, h),
        },
      },
    );
    (this.createdTextureFacades ??= new Map()).set(tex, wrapped);
    return wrapped;
  }

  /** Loads an image or KTX2 texture into a scene-graph `Texture` facade. */
  public async createTextureFromUri(
    uri: string,
    mappedUri: string,
    type: string | undefined,
    withCredentials: boolean,
    host: unknown,
  ): Promise<SceneGraphTexture> {
    const isKtx2 =
      type === 'image/ktx2' || /\.ktx2(\?|#|$)/i.test(mappedUri);
    let tex: THREE.Texture;
    if (isKtx2) {
      tex = await this.loadKTX2Texture(mappedUri, withCredentials, host);
      tex.userData.mimeType = 'image/png';
    } else {
      const loader = new THREE.TextureLoader();
      loader.setWithCredentials(withCredentials);
      loader.setCrossOrigin(withCredentials ? 'use-credentials' : 'anonymous');
      tex = await new Promise<THREE.Texture>((resolve, reject) =>
        loader.load(mappedUri, resolve, undefined, reject),
      );
      tex.userData.mimeType = type || 'image/png';
    }
    tex.name = uri;
    tex.flipY = false;
    return this.wrapSceneTexture(tex, uri, uri);
  }

  /** Creates a looping muted `THREE.VideoTexture` wrapped in a scene-graph `Texture`. */
  public createVideoTextureFromUri(
    uri: string,
    mappedUri: string,
    withCredentials: boolean,
  ): SceneGraphTexture {
    const video = document.createElement('video');
    video.crossOrigin = withCredentials ? 'use-credentials' : 'anonymous';
    video.src = mappedUri;
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    try {
      const p = video.play?.();
      if (p && typeof (p as Promise<unknown>).catch === 'function') {
        (p as Promise<unknown>).catch(() => {});
      }
    } catch {
      // Ignore autoplay rejections in headless/restricted contexts.
    }
    this.createdVideos.add(video);
    const tex = new THREE.VideoTexture(video);
    tex.name = uri;
    return this.wrapSceneTexture(tex, uri, uri);
  }

  /** Creates an HTML `<canvas>` texture wrapped in a scene-graph `Texture`. */
  public createCanvasTexture(): SceneGraphTexture {
    const canvas = document.createElement('canvas');
    const tex = new THREE.CanvasTexture(canvas);
    return this.wrapSceneTexture(tex, '');
  }

  /** Dynamically imports `LottieLoader` from `loaderUrl` and loads a Lottie texture. */
  public async createLottieTextureFromUri(
    uri: string,
    mappedUri: string,
    loaderUrl: string,
    quality: number,
    withCredentials: boolean,
  ): Promise<SceneGraphTexture> {
    // tslint:disable-next-line:no-any
    const mod: any = await import(/* @vite-ignore */ loaderUrl);
    const LottieCtor = mod?.LottieLoader ?? mod?.default;
    if (typeof LottieCtor !== 'function') {
      throw new Error(`LottieLoader not found at "${loaderUrl}".`);
    }
    const loader = new LottieCtor();
    loader.setWithCredentials?.(withCredentials);
    loader.setQuality?.(quality);
    const tex = await new Promise<THREE.Texture>((resolve, reject) =>
      loader.load(mappedUri, resolve, undefined, reject),
    );
    tex.name = uri;
    return this.wrapSceneTexture(tex, uri, uri);
  }

  /** Loads a standalone `.ktx2` texture via the configured or default `KTX2Loader`. */
  public async loadKTX2Texture(
    uri: string,
    withCredentials: boolean,
    host: unknown,
  ): Promise<THREE.Texture> {
    const ktx2 = await this.compressionLoaders.resolveKtx2Loader(
      this.renderer,
      host,
      this.manualKtx2Loader,
    );
    if (!ktx2 || typeof ktx2.load !== 'function') {
      throw new Error('KTX2Loader is not available.');
    }
    ktx2.setWithCredentials?.(withCredentials);
    return new Promise<THREE.Texture>((resolve, reject) =>
      ktx2.load(uri, resolve, undefined, reject),
    );
  }

  /** Diagnostic helper reporting whether lazy compression loaders were instantiated. */
  public getActiveCompressionLoaders(): {
    draco: boolean;
    ktx2: boolean;
    meshopt: boolean;
  } {
    return {
      draco: this.compressionLoaders.hasActiveDracoLoader,
      ktx2: this.compressionLoaders.hasActiveKtx2Loader,
      meshopt: this.compressionLoaders.hasActiveMeshoptDecoder,
    };
  }

  public pauseAnimation(): void {
    this.playingAnimation = false;
    if (this.clampedAnims) {
      for (const st of this.clampedAnims.values()) {
        st.running = false;
      }
    }
  }

  /** Name of the clip bound to the primary animation action (`null` if none). */
  public getActiveAnimationName(): string | null {
    return this.activeAction?.getClip?.()?.name ?? null;
  }

  /**
   * Captures primary + extra-model mixer playback, clamped interactivity
   * animations, and appended blend layers so a rebuilt viewer can resume
   * accurately across WebGL context restore and pool eviction. Mid-fade
   * appended layers restore at their captured weight; fading-out and finished
   * `LoopOnce` layers are omitted.
   */
  public captureAnimationState(): AnimationPlaybackState | null {
    const extras = vPr5(this).em;
    if (!this.threeClips.length && !extras.some((e) => e.cl.length)) return null;
    const clamped: ClampedAnimState[] = [];
    for (const st of this.clampedAnims?.values() ?? []) {
      const clip = this.threeClips.indexOf(st.clip);
      if (clip < 0) continue;
      clamped.push({
        clip,
        u: st.u,
        targetU: st.targetU,
        durationSec: st.durationSec,
        easing: st.easing,
        running: st.running,
      });
    }
    const appended: AppendedAnimState[] = [];
    const b = _blendMap.get(this);
    for (const name of b?.a ?? []) {
      // Match `resolveBlend`, which searches backwards when clip names collide.
      let clip: THREE.AnimationClip | undefined;
      for (let i = this.threeClips.length - 1; i >= 0; i--) {
        if (this.threeClips[i].name === name) {
          clip = this.threeClips[i];
          break;
        }
      }
      const action = clip && this.mixer ? this.mixer.existingAction(clip) : null;
      const snap = snapAction(action, this.threeClips);
      if (!snap) continue;
      const m = b!.m.find((x) => x.name === name);
      appended.push({action: snap, mode: m ? {loopMode: m.loopMode, repetitionCount: m.repetitionCount} : undefined});
    }
    return {
      primary: snapAction(this.activeAction, this.threeClips),
      extras: extras.map((e) => snapAction(e.ac, e.cl)),
      extrasKey: extrasKeyOf(extras),
      playing: this.playingAnimation,
      timeScale: this.animationTimeScale,
      clamped,
      appended,
    };
  }

  /** Re-applies {@link captureAnimationState} output to the loaded model(s). */
  public restoreAnimationState(
    state: AnimationPlaybackState | null | undefined,
    options?: {skipPrimary?: boolean},
  ): void {
    if (!state) return;
    const skipPrimary = Boolean(options?.skipPrimary);
    if (!skipPrimary) this.setTimeScale(state.timeScale);
    let running = false;
    // Clamped animations (e.g. an interactivity door held open): re-create the
    // driven action at its saved progress; a running one resumes towards its target.
    if (state.clamped && this.clampedAnims) {
      // Replace clamped state wholesale (e.g. drop an onStart-initiated one).
      const keep = new Set(state.clamped.map((cs) => {
        const c = this.threeClips[cs.clip];
        return c ? c.name || `#${cs.clip}` : '';
      }));
      for (const [key, st] of [...this.clampedAnims]) {
        if (!keep.has(key)) {
          st.action.stop();
          this.clampedAnims.delete(key);
        }
      }
    }
    for (const cs of state.clamped ?? []) {
      const clip = this.threeClips[cs.clip];
      if (!clip || !this.mixer) continue;
      if (skipPrimary && this.animationName && this.animationName === clip.name && clip === this.activeAction?.getClip()) continue;
      if (!this.clampedAnims) this.clampedAnims = new Map();
      const key = clip.name || `#${cs.clip}`;
      const action = this.mixer.clipAction(clip);
      action.stopFading().stopWarping();
      action.enabled = true;
      action.paused = true;
      action.setEffectiveWeight(1);
      action.play();
      action.time = easeU(cs.easing, cs.u) * (clip.duration || 0);
      this.clampedAnims.set(key, {
        clip,
        action,
        u: cs.u,
        targetU: cs.targetU,
        durationSec: cs.durationSec,
        easing: cs.easing,
        running: cs.running,
      });
      if (this.activeAction === action) this.activeAction = null;
    }
    const extras = vPr5(this).em;
    if (!skipPrimary) {
      const primaryClip = state.primary ? this.threeClips[state.primary.clip] : undefined;
      // A clamped (interactivity) animation owns the clip's shared action; don't clobber it.
      const clampedKey = primaryClip ? primaryClip.name || `#${state.primary!.clip}` : '';
      if (this.mixer && state.primary && primaryClip && !this.clampedAnims?.has(clampedKey)) {
        const prev = this.activeAction;
        const act = applyActionSnap(this.mixer, this.threeClips, state.primary);
        if (act) {
          if (prev && prev !== act) prev.stop();
          this.activeAction = act;
          running = running || act.isRunning();
        }
      } else if (!state.primary && this.activeAction) {
        this.activeAction.stop();
        this.activeAction = null;
      }
      // Extras are matched by position: skip if <extra-model>s changed meanwhile.
      const sameExtras = state.extrasKey === extrasKeyOf(extras);
      (sameExtras ? state.extras : []).forEach((snap, i) => {
        const em = extras[i];
        if (!em?.mx) return;
        if (!snap || !em.cl[snap.clip]) {
          if (em.ac) {
            em.ac.stop();
            em.ac = null;
          }
          return;
        }
        const act = applyActionSnap(em.mx, em.cl, snap);
        if (act) {
          if (em.ac && em.ac !== act) em.ac.stop();
          em.ac = act;
          running = running || act.isRunning();
        }
      });
    }
    // Appended blend layers.
    if (this.mixer && state.appended?.length) {
      const b = getBlend(this);
      for (const ap of state.appended) {
        const clip = this.threeClips[ap.action.clip];
        if (!clip || clip === this.activeAction?.getClip()) continue;
        if (this.clampedAnims?.has(clip.name || `#${ap.action.clip}`)) continue;
        const act = applyActionSnap(this.mixer, this.threeClips, ap.action);
        if (!act) continue;
        b.f.delete(act);
        if (!b.a.includes(clip.name)) b.a.push(clip.name);
        if (ap.mode && !b.m.some((m) => m.name === clip.name)) {
          b.m.push({
            name: clip.name,
            loopMode: ap.mode.loopMode as THREE.AnimationActionLoopStyles,
            repetitionCount: ap.mode.repetitionCount,
          });
        }
        running = running || act.isRunning();
      }
    }
    if (!skipPrimary) {
      this.playingAnimation = state.playing && running;
    }
    // Pose every mixer at its restored time without advancing it.
    this.mixer?.update(0);
    const restoredClip = this.activeAction?.getClip?.();
    if (restoredClip) {
      this.syncNodeTransformsToGltf(
        this.resolveClipNodeMasks(restoredClip, this.threeClips.indexOf(restoredClip)),
      );
    }
    for (const em of extras) em.mx?.update(0);
    this.syncWorldMatrices?.();
    this.invalidateShadowMap?.();
    this.requestRender();
  }

  public isAnimationPaused(): boolean {
    return !this.playingAnimation && !this.hasRunningClampedAnim();
  }

  /**
   * Selects the animation clip; while playing, `crossfadeSec > 0` crossfades
   * from the current clip (`animation-crossfade-duration`).
   */
  public setAnimationName(name: string | null, crossfadeSec = 0): void {
    this.animationName = name;
    if (!name) return;
    if (this.playingAnimation) {
      const prev = this.activeAction;
      const clip = this.threeClips.find((c) => c.name === name);
      const next = clip && this.mixer?.clipAction(clip);
      if (crossfadeSec > 0 && prev && next && next !== prev) {
        next.stop();
        this.activeAction = null;
        this.playAnimation(name);
        prev.crossFadeTo(next, crossfadeSec, false);
        return;
      }
      this.playAnimation(name);
    } else if (this.mixer && this.threeClips.length > 0) {
      const clip = this.threeClips.find((c) => c.name === name);
      if (clip) {
        this.activeAction?.stop();
        const act = (this.activeAction = this.mixer.clipAction(clip));
        const b = _blendMap.get(this);
        if (b) {
          b.f.delete(act);
          dropBlend(b, clip.name);
        }
        act.stopFading().stopWarping().reset();
        this.animationCurrentTimeSec = 0;
      }
    }
  }

  public setAutoplay(enabled: boolean): void {
    this.autoplay = enabled;
    if (enabled && this.hasAnyMixer()) {
      this.playAnimation(this.animationName ?? undefined);
    } else if (!enabled) {
      this.pauseAnimation();
    }
  }

  public evaluateAnimation(timeSec: number): void {
    const clamped = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0;
    this.animationCurrentTimeSec = clamped;
    let updated = false;
    const scrub = (
      mixer: THREE.AnimationMixer | null,
      clips: THREE.AnimationClip[],
      act: THREE.AnimationAction | null,
      name: string | null | undefined,
    ): THREE.AnimationAction | null => {
      if (!mixer || !clips.length) return act;
      const a = act ?? (() => {
        const x = mixer.clipAction(pickAnimClip(clips, name)!);
        x.play();
        return x;
      })();
      const prev = mixer.timeScale;
      mixer.timeScale = 1;
      a.time = clamped;
      mixer.update(0);
      mixer.timeScale = prev;
      updated = true;
      return a;
    };
    if (this.clampedAnims?.size && this.mixer) {
      const evalMasks = new Map<number, number>();
      for (const st of this.clampedAnims.values()) {
        const clipDur = st.clip.duration > 0 ? st.clip.duration : 1;
        st.u = Math.max(0, Math.min(1, clamped / clipDur));
        st.running = false;
        st.action.enabled = true;
        st.action.paused = true;
        st.action.time = clamped;
        for (const [idx, mask] of st.targetNodeMasks) {
          evalMasks.set(idx, (evalMasks.get(idx) ?? 0) | mask);
        }
      }
      this.mixer.update(0);
      if (evalMasks.size > 0) this.syncNodeTransformsToGltf(Array.from(evalMasks.entries()));
      updated = true;
    }
    this.activeAction = scrub(this.mixer, this.threeClips, this.activeAction, undefined);
    const scrubbedClip = this.activeAction?.getClip?.();
    if (scrubbedClip) {
      this.syncNodeTransformsToGltf(
        this.resolveClipNodeMasks(scrubbedClip, this.threeClips.indexOf(scrubbedClip)),
      );
    }
    for (const em of vPr5(this).em) {
      em.ac = scrub(em.mx, em.cl, em.ac, em.an);
    }
    if (!updated) return;
    this.syncWorldMatrices();
    this.invalidateShadowMap();
    this.opts?.onAnimationFrame?.();
  }

  /** Returns the current animation playback time in seconds (`<model-viewer>` parity). */
  public getCurrentTime(): number {
    let maxT = this.activeAction ? this.activeAction.time : 0;
    const extras = vPr5(this).em;
    for (const em of extras) {
      if (em.ac && em.ac.time > maxT) maxT = em.ac.time;
    }
    return maxT > 0 || this.activeAction || extras.some((e) => Boolean(e.ac))
      ? maxT
      : this.animationCurrentTimeSec;
  }

  /** Scrubs the active animation clip to `timeSec` seconds without jumping on resume. */
  public setCurrentTime(timeSec: number): void {
    const dur = this.getDuration();
    const t = Number.isFinite(timeSec)
      ? dur > 0
        ? Math.max(0, Math.min(dur, timeSec))
        : Math.max(0, timeSec)
      : 0;
    this.evaluateAnimation(t);
    this.render();
  }

  /** Returns the longest active animation clip duration across all loaded models (0 if none). */
  public getDuration(): number {
    let maxDur = 0;
    const check = (c?: THREE.AnimationClip) => {
      if (c && Number.isFinite(c.duration) && c.duration > maxDur) maxDur = c.duration;
    };
    check(this.activeAction?.getClip?.() ?? this.threeClips[0]);
    for (const em of vPr5(this).em) check(em.ac?.getClip?.() ?? em.cl[0]);
    return maxDur;
  }

  /** Returns the animation playback speed multiplier (`[-10, 10]`, default `1`). */
  public getTimeScale(): number {
    return this.animationTimeScale;
  }

  /** Sets the animation playback speed multiplier (`[-10, 10]`, default `1`). */
  public setTimeScale(scale: number): void {
    const clamped = Number.isFinite(scale)
      ? Math.max(-10, Math.min(10, scale))
      : 1;
    this.animationTimeScale = clamped;
    if (this.mixer) this.mixer.timeScale = clamped;
    for (const em of vPr5(this).em) {
      if (em.mx) em.mx.timeScale = clamped;
    }
  }

  private rebuildSceneModel(): SceneGraphModel {
    this.sceneModel?.dispose();
    this.activeVideoCount = 0;
    const pm = vPr5(this).pm;
    const primaryMeshes = pm.length ? pm : this.meshObjects;
    this.sceneModel = this.createSceneGraphModelFor(
      this.gltf,
      primaryMeshes,
      this.gltfParser,
      true,
    );
    this.sceneModelMeshArr = primaryMeshes;
    return this.sceneModel;
  }

  private createSceneGraphModelFor(
    // tslint:disable-next-line:no-any
    gltf: any,
    meshes: THREE.Mesh[],
    // tslint:disable-next-line:no-any
    parser: any,
    trackVariants: boolean,
  ): SceneGraphModel {
    return new SceneGraphModel({
      gltf,
      meshes,
      parser,
      onUpdate: () => {
        if (this.destroyed) return;
        this.applyDefaultEnvBalance(this.envDielec, this.dlEnvScale);
        this.planarMirrors?.invalidate();
        this.render();
        this.requestRender();
      },
      onVideoActiveChange: (delta) => {
        this.activeVideoCount = Math.max(0, this.activeVideoCount + delta);
        if (this.activeVideoCount > 0) this.requestRender();
      },
      onVariantStateChange: (name) => {
        if (!trackVariants) return;
        this.variantName = name;
        (this.opts as {onVariantChange?: (n: string | null) => void}).onVariantChange?.(name);
      },
      rasterizeTexture: (t, w, h) => this.rasterizeTextureToCanvas(t, w, h),
      onEmissiveChange: (m, kind) => {
        const std = m as THREE.MeshStandardMaterial;
        if (kind === 'color' && this.originalEmissives.has(m) && std.emissive) {
          this.originalEmissives.set(m, std.emissive.clone());
        } else if (
          kind === 'intensity' &&
          this.originalEmissiveIntensities.has(m) &&
          typeof std.emissiveIntensity === 'number'
        ) {
          this.originalEmissiveIntensities.set(m, std.emissiveIntensity);
          if (this.timeOfDay !== null) this.applyDaylight();
        }
      },
      upgradeMaterial: (m) => {
        const phys = new _T_MeshPhysicalMaterial();
        _T_MeshStandardMaterial.prototype.copy.call(phys, m);
        phys.defines = {...(m.defines || {}), STANDARD: '', PHYSICAL: ''};
        phys.sheenRoughness = 0;
        const oe = this.originalEmissives.get(m);
        if (oe !== undefined) {
          this.originalEmissives.delete(m);
          this.originalEmissives.set(phys, oe);
        }
        const oi = this.originalEmissiveIntensities.get(m);
        if (oi !== undefined) {
          this.originalEmissiveIntensities.delete(m);
          this.originalEmissiveIntensities.set(phys, oi);
        }
        return phys;
      },
    });
  }

  /**
   * Captures scene-graph material edits (primary + `<extra-model>`) for a
   * viewer rebuild (context restore / pool rehydrate). Returns `null` when
   * the model API was never exposed or mutated so unedited models incur zero
   * snapshot or memory overhead.
   */
  public captureMaterialEdits(): MaterialEditSnapshot | null {
    const authored = {
      emissive: (m: THREE.Material) => this.originalEmissives.get(m),
      emissiveIntensity: (m: THREE.Material) => this.originalEmissiveIntensities.get(m),
    };
    const p = this.sceneModel;
    const primary =
      p && (p._exposed || p._dirty)
        ? {state: p._dirty ? p.captureEdits(authored) : null, model: p}
        : undefined;
    const ems = vPr5(this).em;
    const hasExtras = ems.some((e) => e.m && (e.m._exposed || e.m._dirty));
    const extras = hasExtras
      ? ems.map((e) =>
          e.m && (e.m._exposed || e.m._dirty)
            ? {state: e.m._dirty ? e.m.captureEdits(authored) : null, model: e.m}
            : null,
        )
      : undefined;
    if (!primary && !extras) return null;
    return {primary, extras};
  }

  /**
   * Transfers ownership of user-created textures/videos referenced by `snap`
   * out of this viewer before `destroy()` so `clearScene()` does not dispose
   * or stop them, and detaches heavy scene/parser refs from saved `Model`s.
   */
  public detachMaterialEditResources(snap: MaterialEditSnapshot | null | undefined): void {
    if (!snap) return;
    const states: Array<ModelEditState | null | undefined> = [
      snap.primary?.state,
      ...(snap.extras?.map((e) => e?.state) ?? []),
    ];
    const owned: NonNullable<MaterialEditSnapshot['owned']> = snap.owned ?? [];
    const seen = new Set(owned.map((o) => o.tex));
    for (const st of states) {
      for (const m of st?.materials ?? []) {
        if (!m) continue;
        for (const sl of Object.values(m.slots)) {
          const tex = sl.wrapped?._t ?? sl.tex;
          if (!tex || seen.has(tex) || !this.createdTextures.has(tex)) continue;
          seen.add(tex);
          this.createdTextures.delete(tex);
          const facade = this.createdTextureFacades?.get(tex);
          this.createdTextureFacades?.delete(tex);
          // tslint:disable-next-line:no-any
          const img = (tex as any).isVideoTexture ? ((tex.image as HTMLVideoElement | undefined)) : undefined;
          let video: HTMLVideoElement | undefined;
          if (img && this.createdVideos.has(img)) {
            this.createdVideos.delete(img);
            video = img;
          }
          owned.push({tex, video, facade});
        }
      }
    }
    if (owned.length) snap.owned = owned;
    // Restore authored emissives on the outgoing materials so any edits made
    // through held facades while evicted don't re-capture highlight/dim values.
    for (const [m, c] of this.originalEmissives) (m as THREE.MeshStandardMaterial).emissive?.copy(c);
    for (const [m, i] of this.originalEmissiveIntensities) (m as THREE.MeshStandardMaterial).emissiveIntensity = i;
    snap.primary?.model?.detachHeavyRefs();
    for (const e of snap.extras ?? []) e?.model?.detachHeavyRefs();
  }

  /** Re-applies {@link captureMaterialEdits} output, adopts user textures, and rebinds stale facades. */
  public restoreMaterialEdits(snap: MaterialEditSnapshot | null | undefined): void {
    if (!snap) return;
    if (snap.owned?.length) {
      const onUpdate = () => {
        if (!this.destroyed) {
          this.render();
          this.requestRender();
        }
      };
      const rasterize = (t: THREE.Texture, w: number, h: number) =>
        this.rasterizeTextureToCanvas(t, w, h);
      for (const o of snap.owned) {
        this.createdTextures.add(o.tex);
        if (o.video) this.createdVideos.add(o.video);
        if (o.facade) {
          (this.createdTextureFacades ??= new Map()).set(o.tex, o.facade);
          o.facade._rebind(onUpdate, rasterize);
        }
      }
      snap.owned = undefined;
    }
    // Temporarily restore authored emissives & emissiveIntensities BEFORE
    // applyEdits so unedited materials keep their true baselines (not selection
    // highlights or daytime dimming=0) and edited ones cleanly overwrite them.
    const hadSelected = this.selectedMeshNames.size > 0;
    for (const [m, c] of this.originalEmissives) {
      (m as THREE.MeshStandardMaterial).emissive?.copy(c);
    }
    this.originalEmissives.clear();
    for (const [m, i] of this.originalEmissiveIntensities) {
      (m as THREE.MeshStandardMaterial).emissiveIntensity = i;
    }

    const applyModel = (
      target: SceneGraphModel,
      entry: {state: ModelEditState | null; model: SceneGraphModel},
    ) => {
      const state = entry.model._evictedDirty ? entry.model.captureEdits() : entry.state;
      if (state) {
        if (target.applyEdits(state)) target.rebindStaleFacades(entry.model);
      } else {
        target.rebindStaleFacades(entry.model);
      }
    };
    if (snap.primary) {
      applyModel(this.getModel(false), snap.primary);
    }
    if (snap.extras?.length) {
      const ems = vPr5(this).em;
      snap.extras.forEach((entry, i) => {
        const em = ems[i];
        if (!entry || !em) return;
        const target = (em.m ??= this.createSceneGraphModelFor(em.g, em.ms, em.p, false));
        applyModel(target, entry);
      });
    }
    // Refresh daylight dimming baselines from the now-authored emissiveIntensities
    // and re-apply daylight dimming & any active selection highlight.
    for (const mat of this.originalEmissiveIntensities.keys()) {
      const std = mat as THREE.MeshStandardMaterial;
      if (typeof std.emissiveIntensity === 'number') {
        this.originalEmissiveIntensities.set(mat, std.emissiveIntensity);
      }
    }
    if (this.timeOfDay !== null) this.applyDaylight();
    if (hadSelected) this.setSelectedMeshes([...this.selectedMeshNames]);
  }

  public getModel(expose = true): SceneGraphModel {
    const pm = vPr5(this).pm;
    const primaryMeshes = pm.length ? pm : this.meshObjects;
    const m =
      !this.sceneModel || this.sceneModelMeshArr !== primaryMeshes
        ? this.rebuildSceneModel()
        : this.sceneModel;
    if (expose) m._exposed = true;
    return m;
  }

  // ---- Multi-Model (<extra-model>) & Extensibility Hooks ----

  public hasPrimaryModel(): boolean {
    return Boolean(this.gltfRoot);
  }

  public getModels(): THREE.Object3D[] {
    const extras = vPr5(this).em.map((e) => e.r);
    return this.gltfRoot ? [this.gltfRoot, ...extras] : extras;
  }

  public getExtraModels(expose = true): SceneGraphModel[] {
    return vPr5(this).em.map((em) => {
      const m = (em.m ??= this.createSceneGraphModelFor(em.g, em.ms, em.p, false));
      if (expose) m._exposed = true;
      return m;
    });
  }

  public getExtraModelExportEntries(includeBg = true) {
    const models = this.getExtraModels(false);
    return vPr5(this).em
      .map((em, i) => ({
        glb: em.gb,
        model: models[i],
        offset: [...em.o] as [number, number, number],
        orientation: [...em.ro] as [number, number, number],
        scale: [...em.s] as [number, number, number],
        background: em.bg,
      }))
      .filter((e) => includeBg || !e.background);
  }

  public async loadExtraModels(
    specs: ExtraModelLoadSpec[],
    clearPrimary = false,
  ): Promise<SceneGraphModel[]> {
    const pr5 = vPr5(this);
    const gen = ++pr5.lg;
    if (clearPrimary) {
      this.clearScene();
      pr5.lg = gen;
    } else {
      clearExtraEntries(this, (o) => this.disposeObjectSubtree(o));
      this.meshObjects = [...pr5.pm];
    }
    this.extraUrls = specs.map((s) => s.url);
    if (!specs.length) {
      if (!clearPrimary && this.meshObjects.length) {
        this.buildMeshBVHs();
        this.updateFraming(true);
      }
      if (this.studioLights && this.daylightGroup) this.applyDaylight();
      return [];
    }

    const baseIdx = this.gltfRoot ? 1 : 0;
    let meshIdx = this.meshObjects.length;
    const loaded: ExtraModelRuntimeEntry[] = [];
    const abortLoaded = () => {
      for (const em of loaded) {
        if (em.mx) { em.mx.stopAllAction(); em.mx.uncacheRoot(em.mx.getRoot()); }
        em.r.parent?.remove(em.r);
        this.disposeObjectSubtree(em.r);
      }
    };

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i], modelIndex = baseIdx + i;
      this.sanitizeGltfExternalUris(spec.glb);
      await this.compressionLoaders.preload(spec.glb.gltf, this.container);
      if (this.destroyed || gen !== pr5.lg) { abortLoaded(); return []; }
      this.compressionLoaders.prepareForGltf(spec.glb.gltf, this.loader, this.renderer, this.container);
      const res = await parseGLBDataWithLoader(this.loader, spec.glb);
      if (this.destroyed || gen !== pr5.lg) {
        if (res?.scene) this.disposeObjectSubtree(res.scene);
        abortLoaded();
        return [];
      }

      const root = res.scene ?? new _T_Group();
      const offset = parseExtraVec3(spec.offset, 0);
      const orientation = parseExtraVec3(spec.orientation, 0);
      const scale = parseExtraVec3(spec.scale, 1, true);
      const background = Boolean(spec.background);
      root.position.set(offset[0], offset[1], offset[2]);
      root.quaternion.setFromEuler(new _T_Euler(orientation[1], orientation[2], orientation[0], 'YXZ'));
      root.scale.set(scale[0], scale[1], scale[2]);
      root.userData.boundsIgnore = background;
      this.modelRoot.add(root);
      root.updateMatrixWorld(true);

      // tslint:disable-next-line:no-any
      const parser = (res as any).parser ?? null;
      const assocMap = parser?.associations;
      const meshes: THREE.Mesh[] = [];
      let localIdx = 0;
      root.traverse((obj) => {
        if (!(obj as THREE.Mesh).isMesh) return;
        const m = obj as THREE.Mesh;
        m.castShadow = !background && this.renderer.shadowMap.enabled && !isGlassMesh(m);
        m.receiveShadow = this.renderer.shadowMap.enabled;
        m.userData.__tlMeshIndex = meshIdx++;
        m.userData.__tlModelIndex = modelIndex;
        const a = assocMap?.get(m) ?? (m.parent ? assocMap?.get(m.parent) : undefined);
        m.userData.__tlGltfMesh = a?.meshes ?? localIdx++;
        m.userData.__tlGltfPrim = a?.primitives ?? 0;
        meshes.push(m);
        this.meshObjects.push(m);
      });

      const clips = res.animations ?? [];
      const mixer = clips.length ? new _T_AnimationMixer(root) : null;
      if (mixer) mixer.timeScale = this.animationTimeScale;
      const entry: ExtraModelRuntimeEntry = {
        r: root, ms: meshes, g: spec.glb.gltf ?? null, p: parser, m: null, mx: mixer, cl: clips,
        ac: null, an: spec.animationName ?? null, bg: background,
        o: offset, ro: orientation, s: scale, gb: spec.glb,
      };
      loaded.push(entry);
      pr5.em.push(entry);
      if (mixer && (this.autoplay || this.playingAnimation)) {
        const clip = pickAnimClip(clips, entry.an)!;
        (entry.ac = mixer.clipAction(clip)).play();
        this.playingAnimation = true;
      }
    }

    this.buildMeshBVHs();
    this.boundsAndShadowDirty = false;
    if (this.studioLights && this.daylightGroup) this.applyDaylight();
    this.updateFraming(true);
    return this.getExtraModels();
  }

  public updateModelTransforms(
    modelIndex: number,
    offset?: string | null,
    orientation?: string | null,
    scale?: string | null,
    background?: boolean,
  ): void {
    const model = this.getModels()[modelIndex];
    if (!model) return;
    const entry = vPr5(this).em[this.gltfRoot ? modelIndex - 1 : modelIndex];
    if (offset != null) {
      const o = parseExtraVec3(offset, 0);
      model.position.set(o[0], o[1], o[2]);
      if (entry) entry.o = o;
    }
    if (orientation != null) {
      const r = parseExtraVec3(orientation, 0);
      model.quaternion.setFromEuler(new _T_Euler(r[1], r[2], r[0], 'YXZ'));
      if (entry) entry.ro = r;
    }
    if (scale != null) {
      const s = parseExtraVec3(scale, 1, true);
      model.scale.set(s[0], s[1], s[2]);
      if (entry) entry.s = s;
    }
    if (background !== undefined) {
      model.userData.boundsIgnore = background;
      if (entry) {
        entry.bg = background;
        for (const m of entry.ms) m.castShadow = !background && this.renderer.shadowMap.enabled && !isGlassMesh(m);
      }
    }
    model.updateMatrixWorld(true);
    this.boundsAndShadowDirty = true;
    this.planarMirrors?.invalidate();
    this.requestRender();
  }

  public updateBoundingBoxAndShadowIfDirty(): void {
    if (!this.boundsAndShadowDirty) return;
    this.boundsAndShadowDirty = false;
    this.updateFraming(false);
  }

  public setExtraModelAnimation(modelIndex: number, animationName: string | null): void {
    const entry = vPr5(this).em[this.gltfRoot ? modelIndex - 1 : modelIndex];
    if (!entry) return;
    entry.an = animationName;
    if (!entry.mx || !entry.cl.length) return;
    const clip = pickAnimClip(entry.cl, animationName)!;
    entry.ac?.stop();
    entry.ac = entry.mx.clipAction(clip);
    if (this.playingAnimation) {
      entry.ac.reset().play();
      this.requestRender();
    }
  }

  public setEffectComposer(composer: EffectComposerInterface | null): void {
    const pr5 = vPr5(this);
    pr5.ec = composer;
    pr5.et = 0;
    if (composer) {
      (this.scene as {queueRender?: () => void}).queueRender ??= () => this.requestRender();
      composer.setRenderer?.(this.renderer);
      composer.setMainCamera?.(this.camera);
      composer.setMainScene?.(this.scene);
      const [w, h] = viewPxSize(this, this.getEffectiveDpr(), this.lastCssWidth || this.canvas?.width || 300, this.lastCssHeight || this.canvas?.height || 150);
      composer.setSize?.(w, h, false);
    } else if (this.renderer) {
      this.renderer.setRenderTarget?.(null);
      this.renderer.autoClear = true;
      this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
    }
    this.requestRender();
  }

  public setExternalRenderer(renderer: RendererInterface | null): void {
    const pr5 = vPr5(this);
    if (pr5.er && pr5.er !== renderer) pr5.er.dispose?.();
    pr5.er = renderer;
    if (renderer) {
      const [w, h] = viewPxSize(this, this.getEffectiveDpr(), this.lastCssWidth || this.canvas?.width || 300, this.lastCssHeight || this.canvas?.height || 150);
      renderer.resize(w, h);
    }
    this.requestRender();
  }

  public applyExternalRendererFraming(info: ExternalRendererFramingInfo): void {
    const r = Math.max(0.001, Number(info?.framedRadius) || 1);
    this.bounds = {min: [-r, -r, -r], max: [r, r, r], center: [0, 0, 0], radius: r};
    this.idealAspect = Number(info?.fieldOfViewAspect) || 1;
    this.framingRadius = r;
    if (!this.userAdjustedDistance) {
      this.initialDistance = this.currDistance = this.targetDistance = this.clampDistance(
        this.computeDefaultInitialDistance(),
      );
    }
    this.updateCameraTransform();
    this.requestRender();
  }

  public getAvailableVariants(): string[] {
    return this.getModel(false).getAvailableVariants();
  }

  public getVariantName(): string | null {
    return this.variantName;
  }

  public whenVariantReady(): Promise<void> {
    return this.sceneModel ? this.sceneModel.whenVariantReady() : Promise.resolve();
  }

  public selectVariant(name: string | null): boolean {
    const model = this.getModel(false);
    if (name !== null && !model.hasVariant(name)) {
      return false;
    }
    this.variantName = name;
    const switched = model.switchVariant(name);
    if (switched) this.planarMirrors?.invalidate();
    return switched;
  }

  public getModelMaterials(): SceneGraphMaterial[] {
    return this.getModel().materials;
  }

  // tslint:disable-next-line:no-any
  public updateMeshTransforms(transforms: any): void {
    if (!transforms) return;
    const entries = Array.isArray(transforms)
      ? transforms
      : Object.entries(transforms).map(([k, v]) => ({
          ...(v as Record<string, unknown>),
          name: k,
        }));
    for (const item of entries) {
      const mesh =
        typeof item.meshIndex === 'number'
          ? this.meshObjects[item.meshIndex]
          : this.meshObjects.find((m) => m.name === item.name);
      if (!mesh) continue;
      if (Array.isArray(item.position) && item.position.length === 3) {
        mesh.position.set(item.position[0], item.position[1], item.position[2]);
      }
      if (Array.isArray(item.rotation) && item.rotation.length === 3) {
        mesh.rotation.set(item.rotation[0], item.rotation[1], item.rotation[2]);
      }
      if (Array.isArray(item.scale) && item.scale.length === 3) {
        mesh.scale.set(item.scale[0], item.scale[1], item.scale[2]);
      }
      if (Array.isArray(item.matrix) && item.matrix.length === 16) {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.fromArray(item.matrix);
      }
    }
    this.syncWorldMatrices();
    this.invalidateShadowMap();
    this.opts?.onAnimationFrame?.();
  }

  // ---- Mobility, Shadow-Map Caching & Optional three-mesh-bvh ----

  /** Marks cached static shadow maps and studio contact shadows dirty so the next render refreshes them. */
  public invalidateShadowMap(): void {
    this.planarMirrors?.invalidate();
    if (this.renderer?.shadowMap) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.contactShadow.invalidate();
  }

  /** Number of baked studio contact shadow GPU passes performed so far. */
  public getContactShadowBakeCount(): number {
    return this.contactShadow.totalBakeCount;
  }

  /** Returns the resolved `'static' | 'dynamic'` mobility for a loaded mesh. */
  public getNodeMobility(meshOrName: THREE.Mesh | string): MobilityMode {
    const mesh =
      typeof meshOrName === 'string'
        ? this.meshObjects.find((m) => m.name === meshOrName)
        : meshOrName;
    if (!mesh) return 'static';
    return this.meshMobilities.get(mesh) ?? 'static';
  }

  /**
   * Wires an upstream `three-mesh-bvh` `MeshBVH` constructor onto this view so
   * every unique loaded `BufferGeometry` builds a shared local-space `boundsTree`
   * (automatically shared across `InstancedMesh` instances) and `raycaster.firstHitOnly`
   * accelerates picking and walkthrough queries.
   */
  // tslint:disable-next-line:no-any
  public enableMeshBVH(MeshBVHClass: new (geometry: THREE.BufferGeometry) => any): void {
    this.meshBVHConstructor = MeshBVHClass;
    (this.raycaster as unknown as {firstHitOnly?: boolean}).firstHitOnly = true;
    this.buildMeshBVHs();
  }

  private buildMeshBVHs(): void {
    const seen = new Set<THREE.BufferGeometry>();
    for (const m of this.meshObjects) {
      const geo = m.geometry;
      if (!geo || seen.has(geo)) continue;
      seen.add(geo);
      // tslint:disable-next-line:no-any
      const geoAny = geo as any;
      if (geoAny.boundsTree) {
        this.bvhGeometries.add(geo);
        continue;
      }
      if (typeof geoAny.computeBoundsTree === 'function') {
        try {
          geoAny.computeBoundsTree();
          this.bvhGeometries.add(geo);
          (this.raycaster as unknown as {firstHitOnly?: boolean}).firstHitOnly = true;
        } catch {
          // Ignore malformed/empty geometries.
        }
      } else if (this.meshBVHConstructor) {
        try {
          geoAny.boundsTree = new this.meshBVHConstructor(geo);
          this.bvhGeometries.add(geo);
        } catch {
          // Ignore malformed/empty geometries.
        }
      }
    }
  }

  private clearMeshBVHs(): void {
    for (const geo of this.bvhGeometries) {
      // tslint:disable-next-line:no-any
      const geoAny = geo as any;
      if (typeof geoAny.disposeBoundsTree === 'function') {
        try {
          geoAny.disposeBoundsTree();
        } catch {
          // Ignore disposal errors.
        }
      } else if (geoAny.boundsTree) {
        geoAny.boundsTree = null;
      }
    }
    this.bvhGeometries.clear();
  }

  // ---- Appearance & Lighting ----

  private applyEffectiveExposure(): void {
    // Match <model-viewer> v4 COMMERCE_EXPOSURE (1.3×) when Khronos PBR Neutral
    // tone mapping is paired with the built-in studio environment
    // (`neutral`, `legacy`, or unset without skybox), disabled under custom
    // HDR/skybox IBL, procedural daylight, or adaptive eye-adaptation.
    const isBuiltInEnv =
      this.environmentSource === 'neutral' ||
      this.environmentSource === 'legacy';
    const compensate =
      this.toneMappingMode === 'neutral' &&
      !this.hasCustomEnv &&
      (isBuiltInEnv || !this.skyboxTexture) &&
      this.timeOfDay === null &&
      !this.adaptiveExposure.enabled;
    const baseExposure =
      !this.adaptiveExposure.enabled && this.activeMoodExposure !== null
        ? this.activeMoodExposure
        : this.exposure;
    this.renderer.toneMappingExposure =
      baseExposure * (compensate ? 1.3 : 1.0);
  }

  public setExposure(exposure: number | 'auto'): void {
    this.activeMoodExposure = null;
    this.adaptiveExposure.setMode(parseExposureValue(exposure, 1.0));
    this.exposure = this.adaptiveExposure.currentExposure;
    this.applyEffectiveExposure();
    this.requestRender();
  }

  public getExposure(): number {
    return this.exposure;
  }

  public setAdaptiveExposureConfig(config: AdaptiveExposureConfig): void {
    this.adaptiveExposure.configure(config);
  }

  public isAdaptiveExposureEnabled(): boolean {
    return this.adaptiveExposure.enabled;
  }

  private disposeMeterPbos(): void {
    const gl = this.gl as WebGL2RenderingContext | null;
    if (!gl) {
      this.meterPbos = null;
      this.meterFences = [null, null];
      return;
    }
    for (let i = 0; i < 2; i++) {
      const fence = this.meterFences[i];
      if (fence && typeof gl.deleteSync === 'function') {
        try {
          gl.deleteSync(fence);
        } catch {
          // Ignore if context is lost.
        }
      }
      this.meterFences[i] = null;
    }
    if (this.meterPbos && typeof gl.deleteBuffer === 'function') {
      for (const buf of this.meterPbos) {
        try {
          gl.deleteBuffer(buf);
        } catch {
          // Ignore if context is lost.
        }
      }
    }
    this.meterPbos = null;
  }

  private supportsWebGL2Pbo(
    gl: WebGLRenderingContext | WebGL2RenderingContext | null,
  ): gl is WebGL2RenderingContext {
    if (!gl) return false;
    const g = gl as WebGL2RenderingContext;
    return (
      typeof g.PIXEL_PACK_BUFFER === 'number' &&
      typeof g.STREAM_READ === 'number' &&
      typeof g.SYNC_GPU_COMMANDS_COMPLETE === 'number' &&
      typeof g.fenceSync === 'function' &&
      typeof g.clientWaitSync === 'function' &&
      typeof g.deleteSync === 'function' &&
      typeof g.getBufferSubData === 'function' &&
      typeof g.createBuffer === 'function' &&
      typeof g.bindBuffer === 'function' &&
      typeof g.bufferData === 'function'
    );
  }

  private sampleAdaptiveExposure(): void {
    if (this.destroyed || !this.adaptiveExposure.enabled) return;
    if (
      typeof this.renderer.setRenderTarget !== 'function' ||
      typeof this.renderer.readRenderTargetPixels !== 'function'
    ) {
      return;
    }
    const prevTarget = this.renderer.getRenderTarget();
    const prevToneMapping = this.renderer.toneMapping;
    const prevExposure = this.renderer.toneMappingExposure;
    const gl = this.gl;
    const usePbo = this.supportsWebGL2Pbo(gl);
    try {
      if (!this.meterTarget) {
        this.meterTarget = new THREE.WebGLRenderTarget(16, 16, {
          depthBuffer: true,
          stencilBuffer: false,
        });
      }

      if (usePbo) {
        if (!this.meterPbos) {
          const b0 = gl.createBuffer();
          const b1 = gl.createBuffer();
          if (b0 && b1) {
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b0);
            gl.bufferData(
              gl.PIXEL_PACK_BUFFER,
              this.meterPixels.byteLength,
              gl.STREAM_READ,
            );
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b1);
            gl.bufferData(
              gl.PIXEL_PACK_BUFFER,
              this.meterPixels.byteLength,
              gl.STREAM_READ,
            );
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            this.meterPbos = [b0, b1];
          } else {
            if (b0) gl.deleteBuffer(b0);
            if (b1) gl.deleteBuffer(b1);
          }
        }

        // Poll the previous ring-buffer slot without stalling the GPU pipeline.
        if (this.meterPbos) {
          const readSlot = this.meterPboIndex ^ 1;
          const pendingFence = this.meterFences[readSlot];
          if (pendingFence) {
            const status = gl.clientWaitSync(pendingFence, 0, 0);
            if (
              status === gl.ALREADY_SIGNALED ||
              status === gl.CONDITION_SATISFIED
            ) {
              gl.deleteSync(pendingFence);
              this.meterFences[readSlot] = null;
              gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.meterPbos[readSlot]);
              gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.meterPixels);
              gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
              this.adaptiveExposure.updateFromRgba(this.meterPixels, false);
            }
          }
        }
      }

      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1.0;
      this.renderer.setRenderTarget(this.meterTarget);
      this.renderer.render(this.scene, this.camera);

      if (usePbo && this.meterPbos) {
        const writeSlot = this.meterPboIndex;
        if (!this.meterFences[writeSlot]) {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.meterPbos[writeSlot]);
          gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, 0);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          this.meterFences[writeSlot] = gl.fenceSync(
            gl.SYNC_GPU_COMMANDS_COMPLETE,
            0,
          );
          this.meterPboIndex = writeSlot ^ 1;
        }
      } else {
        this.renderer.readRenderTargetPixels(
          this.meterTarget,
          0,
          0,
          16,
          16,
          this.meterPixels,
        );
        this.adaptiveExposure.updateFromRgba(this.meterPixels, false);
      }
    } catch {
      // Headless / minimal WebGL mock contexts safely skip GPU readback.
    } finally {
      if (usePbo) {
        try {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        } catch {
          // Ignore if context is lost.
        }
      }
      try {
        this.renderer.setRenderTarget(prevTarget);
      } catch {
        // Ignore if context is lost.
      }
      this.renderer.toneMapping = prevToneMapping;
      this.renderer.toneMappingExposure = prevExposure;
    }
  }

  public setToneMapping(mode: ToneMappingMode | string): void {
    this.toneMappingMode = normalizeToneMapping(mode);
    this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
    this.applyEffectiveExposure();
    this.requestRender();
  }

  public getToneMapping(): ToneMappingMode {
    return this.toneMappingMode;
  }

  public setTimeOfDay(value: string | number | null): void {
    this.timeOfDay = parseTimeOfDay(value);
    if (this.timeOfDay === null) {
      this.activeMoodPreset = null;
      this.activeMoodRaw = null;
    } else if (this.activeMoodPreset) {
      // Explicit timeOfDay change moves the solar hour while keeping other mood overrides.
      const {timeOfDay: _ignored, ...rest} = this.activeMoodPreset;
      this.activeMoodPreset = rest;
    }
    this.applyDaylight();
    this.applyEffectiveExposure();
    this.requestRender();
  }

  public getTimeOfDay(): number | null {
    return this.timeOfDay;
  }

  /**
   * Applies a declarative lighting mood preset (named built-in or scene-authored
   * preset from `scene.userData.xr.moods`, numeric hour, JSON object string,
   * `MoodPresetInput` object, or `'off'`/`null` to restore authored lighting).
   */
  public setMood(value: string | number | MoodPresetInput | null): void {
    this.activeMoodRaw = value ?? null;
    if (
      value === null ||
      value === undefined ||
      (typeof value === 'string' &&
        ['', 'off', 'none', 'false'].includes(value.trim().toLowerCase()))
    ) {
      this.activeMoodPreset = null;
      this.timeOfDay = null;
    } else {
      const preset = parseMoodPreset(value, this.sceneMoods);
      this.activeMoodPreset = preset;
      if (!preset) {
        this.timeOfDay = null;
      } else if (preset.timeOfDay !== undefined && preset.timeOfDay !== null) {
        this.timeOfDay = preset.timeOfDay;
      } else if (this.timeOfDay === null) {
        this.timeOfDay = 12;
      }
    }
    this.applyDaylight();
    this.applyEffectiveExposure();
    this.requestRender();
  }

  public getMood(): string | null {
    if (this.activeMoodPreset?.name) return this.activeMoodPreset.name;
    if (typeof this.activeMoodRaw === 'string') {
      const t = this.activeMoodRaw.trim();
      return t && !['off', 'none', 'false'].includes(t.toLowerCase()) ? t : null;
    }
    return this.activeMoodPreset ? 'custom' : null;
  }

  public getActiveMoodPreset(): MoodPreset | null {
    return this.activeMoodPreset;
  }

  public getAvailableMoods(): string[] {
    const names = new Set<string>([
      'dawn',
      'morning',
      'day',
      'noon',
      'golden-hour',
      'dusk',
      'night',
    ]);
    for (const k of Object.keys(this.sceneMoods)) {
      names.add(k);
    }
    return Array.from(names);
  }

  public setSunAzimuth(deg: number): void {
    this.sunAzimuth = parseSunAzimuth(deg, 145);
    if (this.activeMoodPreset && this.activeMoodPreset.sunAzimuth !== undefined) {
      const {sunAzimuth: _ignored, ...rest} = this.activeMoodPreset;
      this.activeMoodPreset = rest;
    }
    if (this.timeOfDay !== null) {
      this.applyDaylight();
      this.requestRender();
    }
  }

  public getSunAzimuth(): number {
    return this.sunAzimuth;
  }

  public setDaylightLamps(mode: DaylightLampsMode): void {
    this.daylightLamps = parseDaylightLampsMode(mode);
    if (this.activeMoodPreset && this.activeMoodPreset.daylightLamps !== undefined) {
      const {daylightLamps: _ignored, ...rest} = this.activeMoodPreset;
      this.activeMoodPreset = rest;
    }
    if (this.timeOfDay !== null) {
      this.applyDaylight();
      this.requestRender();
    }
  }

  public getDaylightLamps(): DaylightLampsMode {
    return this.daylightLamps;
  }

  private collectSceneLights(root: THREE.Object3D): void {
    this.sceneLightEntries = [];
    this.selfTaggedFixtureEntries = [];
    this.originalEmissiveIntensities.clear();

    // Build fallback lookup from glTF nodes[].extras.xr (lighting / lightRole / emissiveRole) by node name
    const gltfLightingByName = new Map<string, LightingTraitOptions>();
    const rawNodes = Array.isArray(this.gltf?.nodes) ? this.gltf.nodes : [];
    for (const n of rawNodes) {
      const trait =
        parseRawLightingFromXR(n?.extras?.xr) ??
        parseRawLightingFromXR(n?.extensions?.ANDROID_xr_scenecore) ??
        parseRawLightingTrait(
          n?.extras?.xr?.lighting ?? n?.extensions?.ANDROID_xr_scenecore?.lighting,
        );
      if (trait && typeof n?.name === 'string' && n.name.length > 0) {
        gltfLightingByName.set(n.name, trait);
      }
    }

    const cacheMeshMaterials = (mesh: THREE.Mesh) => {
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const mat of mats) {
        if (!mat || this.originalEmissiveIntensities.has(mat)) continue;
        const std = mat as THREE.MeshStandardMaterial;
        if (typeof std.emissiveIntensity === 'number') {
          this.originalEmissiveIntensities.set(mat, std.emissiveIntensity);
        }
      }
    };

    const meshByName = new Map<string, THREE.Mesh>();
    for (const m of this.meshObjects) {
      if (m.name) meshByName.set(m.name, m);
    }

    root.traverse((obj) => {
      const light = obj as THREE.Light;
      if (light.isLight) {
        const directTrait =
          parseRawLightingFromXR(obj.userData?.xr) ??
          parseRawLightingFromXR(obj.parent?.userData?.xr) ??
          (obj.name ? gltfLightingByName.get(obj.name) ?? null : null) ??
          (obj.parent?.name
            ? gltfLightingByName.get(obj.parent.name) ?? null
            : null);
        const rawDecay = (light as unknown as {decay?: unknown}).decay;
        this.sceneLightEntries.push({
          light,
          originalIntensity: light.intensity,
          originalDecay:
            typeof rawDecay === 'number' && Number.isFinite(rawDecay)
              ? rawDecay
              : null,
          trait: directTrait,
        });
        if (directTrait?.targetMesh) {
          const target = meshByName.get(directTrait.targetMesh);
          if (target) cacheMeshMaterials(target);
        }
        return;
      }
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        const meshTrait =
          parseRawLightingFromXR(mesh.userData?.xr) ??
          (mesh.name ? gltfLightingByName.get(mesh.name) ?? null : null);
        if (meshTrait && meshTrait.role !== 'sun') {
          this.selfTaggedFixtureEntries.push({mesh, trait: meshTrait});
          cacheMeshMaterials(mesh);
        }
      }
    });
  }

  private ensureDaylightSkyDome(): THREE.ShaderMaterial {
    if (!this.daylightSkyMat) {
      this.daylightSkyMat = new THREE.ShaderMaterial({
        uniforms: {
          uZenithColor: {value: new THREE.Color(0.32, 0.58, 0.92)},
          uHorizonColor: {value: new THREE.Color(0.76, 0.86, 0.96)},
          uGroundColor: {value: new THREE.Color(0.32, 0.3, 0.28)},
          uSunColor: {value: new THREE.Color(1, 0.98, 0.94)},
          uLightDir: {value: new THREE.Vector3(0, 1, 0)},
          uIsNight: {value: 0.0},
        },
        vertexShader:
          'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader:
          'uniform vec3 uZenithColor, uHorizonColor, uGroundColor, uSunColor, uLightDir; uniform float uIsNight; varying vec3 vDir; void main(){ vec3 d = normalize(vDir); vec3 col; if (d.y < 0.0) { float g = smoothstep(0.0, 0.25, -d.y); col = mix(uHorizonColor, uGroundColor, g); } else { float zt = pow(clamp(d.y, 0.0, 1.0), 0.55); vec3 base = mix(uHorizonColor, uZenithColor, zt); float sd = dot(d, normalize(uLightDir)); float cd = max(0.0, sd); float halo = pow(cd, mix(14.0, 24.0, uIsNight)) * mix(0.45, 0.25, uIsNight); float disc = smoothstep(0.9992, 0.99985, sd) * mix(4.5, 1.2, uIsNight); col = base + uSunColor * (halo + disc); } gl_FragColor = vec4(col, 1.0); #include <tonemapping_fragment>\n#include <colorspace_fragment>\n}',
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
      });
    }
    if (!this.daylightSkyDome) {
      this.daylightSkyDome = new THREE.Mesh(
        new THREE.SphereGeometry(50, 24, 16),
        this.daylightSkyMat,
      );
      this.daylightSkyDome.name = '__three_live_daylight_sky__';
      this.daylightSkyDome.renderOrder = -1000;
      this.daylightSkyDome.frustumCulled = false;
    }
    return this.daylightSkyMat;
  }

  private scheduleDaylightPmremBake(): void {
    if (this.destroyed || this.customEnvTarget || !this.pmremGenerator) return;
    if (this.daylightPmremTimer !== null) {
      clearTimeout(this.daylightPmremTimer);
    }
    const bake = () => {
      this.daylightPmremTimer = null;
      if (
        this.destroyed ||
        this.timeOfDay === null ||
        this.customEnvTarget ||
        !this.pmremGenerator ||
        !this.daylightSkyDome ||
        !this.daylightSkyMat
      ) {
        return;
      }
      try {
        const skyScene = new THREE.Scene();
        const skyMesh = new THREE.Mesh(
          this.daylightSkyDome.geometry,
          this.daylightSkyMat,
        );
        skyScene.add(skyMesh);
        const nextEnv = this.pmremGenerator.fromScene(skyScene, 0.04);
        const prevEnv = this.daylightEnvTarget;
        this.daylightEnvTarget = nextEnv;
        this.scene.environment = nextEnv.texture;
        this.environmentTexture = nextEnv.texture;
        this.applyDefaultEnvBalance(null, this.dlEnvScale);
        prevEnv?.dispose();
        this.planarMirrors?.invalidate();
        this.requestRender();
      } catch {
        // Headless/mock WebGL contexts may not support PMREMGenerator.
      }
    };
    if (!this.daylightEnvTarget) {
      bake();
    } else {
      this.daylightPmremTimer = setTimeout(bake, 120);
    }
  }

  private applyDaylight(): void {
    this.planarMirrors?.invalidate();
    if (this.timeOfDay === null) {
      this.dlEnvScale = null;
      this.dlGlassAtten = 1;
      this.activeMoodExposure = null;
      this.daylightGroup.visible = false;
      if (this.daylightSkyDome) {
        this.daylightSkyDome.visible = false;
        this.daylightGroup.remove(this.daylightSkyDome);
      }
      this.studioLights.visible = !this.hasSceneLights;
      if (this.daylightPmremTimer !== null) {
        clearTimeout(this.daylightPmremTimer);
        this.daylightPmremTimer = null;
      }
      if (!this.customEnvTarget && !this.hasCustomEnv) {
        this.scene.environment = this.getActiveDefaultEnvTexture();
        this.environmentTexture = this.scene.environment;
      }
      // ThreeLiveConvert serializes Three.js's default `scene.environmentIntensity = 1`
      // even when untouched. Treat only non-default values as explicit overrides.
      // For `ThreeLiveConvert` scenes, scenes with embedded lights, or explicit
      // directional shadow-map modes (`pcf`/`pcss`), retain balanced diffuse IBL
      // attenuation and a subtle 0.25 studio key light so architectural surfaces
      // keep crisp form shading & cast shadows. For standard external glTFs
      // without scene lights, match `<model-viewer>` directly: full 1.0 IBL
      // intensity and zero extra analytical directional light (ground contact
      // shadows are rendered independently by StudioContactShadow).
      const assetEnvInt = this.gltf?.asset?.extras?.environmentIntensity;
      const hasExplicitEnvInt =
        typeof assetEnvInt === 'number' &&
        Number.isFinite(assetEnvInt) &&
        Math.abs(assetEnvInt - 1) > 1e-4;
      const useAuthoredBalance = this.usesAuthoredStudioBalance();
      if (this.pmremGenerator) {
        this.studioKeyLight.intensity = useAuthoredBalance ? 0.25 : 0;
        this.studioKeyLight.castShadow =
          this.renderer.shadowMap.enabled && this.studioKeyLight.intensity > 0;
      }
      const dielecEnv =
        hasExplicitEnvInt ||
        this.customEnvTarget ||
        this.hasCustomEnv ||
        !useAuthoredBalance
          ? null
          : this.hasSceneLights
            ? 0.32
            : 0.56;
      this.scene.environmentIntensity = hasExplicitEnvInt
        ? Math.max(0, assetEnvInt)
        : dielecEnv ?? 1;
      this.applyDefaultEnvBalance(dielecEnv, null);
      if (!this.customSkyboxTexture) {
        this.scene.background = null;
      }
      for (const entry of this.sceneLightEntries) {
        entry.light.intensity = entry.originalIntensity;
        if (entry.originalDecay !== null) {
          (entry.light as unknown as {decay: number}).decay = entry.originalDecay;
        }
      }
      for (const [mat, orig] of this.originalEmissiveIntensities) {
        (mat as THREE.MeshStandardMaterial).emissiveIntensity = orig;
      }
      return;
    }

    const state = evaluateDaylightState(
      this.timeOfDay,
      this.sunAzimuth,
      this.activeMoodPreset,
    );
    const lampsMode = this.activeMoodPreset?.daylightLamps ?? this.daylightLamps;
    this.dlEnvScale = state.ambientIntensity;
    this.dlGlassAtten = state.glassEnvAttenuation;
    this.activeMoodExposure = state.exposure;
    this.studioLights.visible = false;
    this.daylightGroup.visible = true;

    const r = Math.max(this.bounds.radius, 1);
    const dist = Math.max(8, r * 3);
    const c = this.bounds.center;
    this.daylightSun.position.set(
      c[0] + state.lightDirection[0] * dist,
      c[1] + state.lightDirection[1] * dist,
      c[2] + state.lightDirection[2] * dist,
    );
    this.daylightSun.target.position.set(c[0], c[1], c[2]);
    this.daylightSun.target.updateMatrixWorld();
    this.daylightSun.color.setRGB(
      state.sunColor[0],
      state.sunColor[1],
      state.sunColor[2],
    );
    this.daylightSun.intensity = state.sunIntensity;
    this.daylightSun.castShadow = this.renderer.shadowMap.enabled;
    const shadowCam = this.daylightSun.shadow.camera;
    const span = Math.max(5, r * 1.6);
    shadowCam.left = -span;
    shadowCam.right = span;
    shadowCam.top = span;
    shadowCam.bottom = -span;
    shadowCam.near = 0.1;
    shadowCam.far = dist + span * 2;
    shadowCam.updateProjectionMatrix();

    this.daylightHemi.color.setRGB(
      state.skyZenithColor[0],
      state.skyZenithColor[1],
      state.skyZenithColor[2],
    );
    this.daylightHemi.groundColor.setRGB(
      state.groundColor[0],
      state.groundColor[1],
      state.groundColor[2],
    );
    this.daylightHemi.intensity = state.hemisphereIntensity;
    this.scene.environmentIntensity = state.ambientIntensity;
    if (!this.customEnvTarget && !this.hasCustomEnv && this.daylightEnvTarget) {
      this.scene.environment = this.daylightEnvTarget.texture;
      this.environmentTexture = this.scene.environment;
    }

    const skyMat = this.ensureDaylightSkyDome();
    const u = skyMat.uniforms;
    (u['uZenithColor'].value as THREE.Color).setRGB(
      state.skyZenithColor[0],
      state.skyZenithColor[1],
      state.skyZenithColor[2],
    );
    (u['uHorizonColor'].value as THREE.Color).setRGB(
      state.skyHorizonColor[0],
      state.skyHorizonColor[1],
      state.skyHorizonColor[2],
    );
    (u['uGroundColor'].value as THREE.Color).setRGB(
      state.groundColor[0],
      state.groundColor[1],
      state.groundColor[2],
    );
    (u['uSunColor'].value as THREE.Color).setRGB(
      state.sunColor[0],
      state.sunColor[1],
      state.sunColor[2],
    );
    (u['uLightDir'].value as THREE.Vector3).set(
      state.lightDirection[0],
      state.lightDirection[1],
      state.lightDirection[2],
    );
    u['uIsNight'].value = state.isNight ? 1.0 : 0.0;

    if (!this.customSkyboxTexture) {
      // Render procedural sky dome gradient + sun disc, with blended color as fallback.
      if (this.daylightSkyDome) {
        if (this.daylightSkyDome.parent !== this.daylightGroup) {
          this.daylightGroup.add(this.daylightSkyDome);
        }
        this.daylightSkyDome.visible = true;
      }
      this.daylightBgColor.setRGB(
        state.skyZenithColor[0] * 0.45 + state.skyHorizonColor[0] * 0.55,
        state.skyZenithColor[1] * 0.45 + state.skyHorizonColor[1] * 0.55,
        state.skyZenithColor[2] * 0.45 + state.skyHorizonColor[2] * 0.55,
      );
      this.scene.background = this.daylightBgColor;
    } else if (this.daylightSkyDome) {
      this.daylightSkyDome.visible = false;
      this.daylightGroup.remove(this.daylightSkyDome);
    }
    this.scheduleDaylightPmremBake();
    this.applyDefaultEnvBalance(
      null,
      state.ambientIntensity,
      false,
      state.glassEnvAttenuation,
    );

    const meshByName = new Map<string, THREE.Mesh>();
    for (const m of this.meshObjects) {
      if (m.name) meshByName.set(m.name, m);
    }

    const targetEmissives = new Map<THREE.Material, number>();
    const bumpMeshEmissive = (mesh: THREE.Mesh, emissiveVal: number) => {
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const mat of mats) {
        if (!mat || !this.originalEmissiveIntensities.has(mat)) continue;
        const prev = targetEmissives.get(mat) ?? 0;
        if (emissiveVal > prev) targetEmissives.set(mat, emissiveVal);
      }
    };

    for (const entry of this.sceneLightEntries) {
      const isSun = entry.trait?.role === 'sun';
      const lightObj = entry.light as unknown as {
        isPointLight?: boolean;
        isSpotLight?: boolean;
        decay?: number;
      };
      const isPunctual =
        Boolean(lightObj.isPointLight || lightObj.isSpotLight) ||
        entry.originalDecay !== null;
      const isLamp = !isSun && (isPunctual || Boolean(entry.trait));
      const factor = evaluateLampFactor(
        state.elevationDeg,
        lampsMode,
        entry.trait,
      );
      entry.light.intensity = isLamp
        ? entry.originalIntensity * factor * state.lampIntensityScale
        : entry.originalIntensity * factor;
      if (entry.originalDecay !== null && !isSun) {
        lightObj.decay =
          state.lightDecay !== null ? state.lightDecay : entry.originalDecay;
      }
      if (entry.trait?.targetMesh) {
        const target = meshByName.get(entry.trait.targetMesh);
        if (target) {
          bumpMeshEmissive(
            target,
            factor * entry.trait.emissivePeak * state.emissiveScale,
          );
        }
      }
    }

    for (const fixture of this.selfTaggedFixtureEntries) {
      const factor = evaluateLampFactor(
        state.elevationDeg,
        lampsMode,
        fixture.trait,
      );
      bumpMeshEmissive(
        fixture.mesh,
        factor * fixture.trait.emissivePeak * state.emissiveScale,
      );
    }

    for (const [mat] of this.originalEmissiveIntensities) {
      (mat as THREE.MeshStandardMaterial).emissiveIntensity =
        targetEmissives.get(mat) ?? 0;
    }
  }

  /**
   * Balances active PMREM IBL between diffuse dielectrics, metals, glossy
   * clearcoat glass, and materials declaring explicit `extras.envMapIntensity`.
   * Both Three.js WebGLRenderer and WebGPURenderer ignore
   * `material.envMapIntensity` whenever `material.envMap === null` (falling
   * back to `scene.environmentIntensity`), so decoupled materials bind the
   * active `scene.environment` PMREM texture (tracked via `__tlOwnedEnvMap`)
   * while matte dielectrics and frosted glass (`roughness > 0.15`) inherit
   * `scene.environmentIntensity`. Pass `detachAll = true` (or clear
   * `scene.environment`) to detach all owned bindings cleanly.
   */
  private applyDefaultEnvBalance(
    dielecEnv: number | null,
    daylightScale: number | null = null,
    detachAll = false,
    glassEnvAttenuation: number = this.dlGlassAtten,
  ): void {
    this.envDielec = detachAll ? null : dielecEnv;
    const envTex = detachAll ? null : (this.scene.environment ?? null);
    const seen = new Set<THREE.Material>();
    const visit = (mat: THREE.Material | null | undefined) => {
      if (!mat || seen.has(mat)) return;
      seen.add(mat);
      const std = mat as THREE.MeshStandardMaterial;
      if (typeof std.envMapIntensity !== 'number') return;
      const ud = (std.userData ??= {});
      if (std.envMap != null && !ud.__tlOwnedEnvMap) return;
      let exp = ud.__tlExplicitEnvInt;
      if (exp === undefined && Number.isFinite(ud.envMapIntensity)) {
        exp = ud.__tlExplicitEnvInt = Math.max(0, ud.envMapIntensity);
        std.envMapIntensity = exp;
      }
      const orig = Number((ud.__tlOrigEnvInt ??= std.envMapIntensity));
      const expInt = Number.isFinite(exp) ? Number(exp) : null;
      const target = envTex
        ? evaluateMaterialEnvIntensity(
            Boolean(std.transparent),
            Number(std.metalness) || 0,
            typeof std.roughness === 'number' ? std.roughness : 1,
            Number((std as THREE.MeshPhysicalMaterial).clearcoat) || 0,
            orig,
            expInt,
            dielecEnv,
            daylightScale,
            glassEnvAttenuation,
          )
        : null;
      if (target !== null && envTex) {
        if (std.envMap !== envTex) {
          std.envMap = envTex;
          std.needsUpdate = true;
        }
        ud.__tlOwnedEnvMap = true;
        std.envMapIntensity = target;
      } else {
        if (ud.__tlOwnedEnvMap) {
          std.envMap = null;
          delete ud.__tlOwnedEnvMap;
          std.needsUpdate = true;
        }
        std.envMapIntensity = expInt ?? orig;
      }
    };
    for (const m of this.meshObjects) {
      if (Array.isArray(m.material)) {
        for (const mat of m.material) visit(mat);
      } else {
        visit(m.material);
      }
    }
    if (this.sceneModel) {
      for (const m of this.sceneModel.materials) {
        if (m.isLoaded) for (const tm of m._m) visit(tm);
      }
    }
    for (const em of vPr5(this).em) {
      if (em.m) {
        for (const m of em.m.materials) {
          if (m.isLoaded) for (const tm of m._m) visit(tm);
        }
      }
    }
  }

  public get shadowMaps(): ShadowMapsMode {
    return this.shadowMapsMode;
  }

  public set shadowMaps(mode: ShadowMapsMode | undefined) {
    const next: ShadowMapsMode =
      mode === 'off' || mode === 'pcf' || mode === 'pcss' || mode === 'auto'
        ? mode
        : 'auto';
    if (this.shadowMapsMode === next) return;
    this.shadowMapsMode = next;
    if (this.timeOfDay === null) {
      this.applyDaylight();
    }
    this.syncShadowState();
  }

  /** Explicit `shadow-map-size`, or `null` for scene-scale auto sizing. */
  private shadowMapSizeOverride: number | null = null;

  /**
   * Sets the directional shadow-map resolution (`512`–`4096`), or `null` for
   * auto: 1024 for object-scale scenes, 2048 once the scene radius exceeds
   * 8 m (architecture/sites, where a 1024 map fitted to the whole scene gives
   * ~5 cm texels and visible sawtooth edges on eaves).
   */
  public setShadowMapSize(size: number | null): void {
    const next =
      typeof size === 'number' && Number.isFinite(size) && size > 0
        ? Math.max(512, Math.min(4096, 2 ** Math.round(Math.log2(size))))
        : null;
    if (next === this.shadowMapSizeOverride) return;
    this.shadowMapSizeOverride = next;
    this.applyShadowMapSize(this.studioKeyLight, this.resolveShadowMapSize(1024));
    this.applyShadowMapSize(this.daylightSun, this.resolveShadowMapSize(1024));
    this.fitShadowCastingLight();
    this.invalidateShadowMap();
    this.requestRender();
  }

  public getShadowMapSize(): number {
    return this.resolveShadowMapSize(1024);
  }

  private resolveShadowMapSize(base: number): number {
    const maxTex =
      (this.renderer as unknown as {capabilities?: {maxTextureSize?: number}})
        ?.capabilities?.maxTextureSize ?? 4096;
    const auto = this.bounds.radius > 8 ? Math.max(base, 2048) : base;
    return Math.max(256, Math.min(this.shadowMapSizeOverride ?? auto, maxTex, 4096));
  }

  private applyShadowMapSize(
    light: THREE.DirectionalLight | null | undefined,
    size: number,
  ): void {
    const shadow = light?.shadow;
    if (!shadow || (shadow.mapSize.x === size && shadow.mapSize.y === size)) return;
    shadow.mapSize.set(size, size);
    // WebGLRenderer only reallocates when `map` is null; WebGPURenderer's
    // ShadowNode resizes from `mapSize` each frame.
    if (!(this.renderer as unknown as {isWebGPURenderer?: boolean})?.isWebGPURenderer) {
      shadow.map?.dispose();
      shadow.map = null;
    }
  }

  private fitStudioKeyShadowBounds(): void {
    this.applyShadowMapSize(this.studioKeyLight, this.resolveShadowMapSize(1024));
    this.applyShadowMapSize(this.daylightSun, this.resolveShadowMapSize(1024));
    const [bx, cy, bz] = this.bounds.center;
    // Cover the whole turntable sweep about an off-center pivot.
    const sw = this.turntableSwing(bx, bz);
    this.lastShadowSwing = sw;
    const cx = sw.x;
    const cz = sw.z;
    const r = Math.max(0.5, (this.bounds.radius + sw.pad) * 1.45);
    // Key light direction (4, 8, 6) normalized = (0.3714, 0.7428, 0.5571)
    const dist = r * 2.6;
    this.studioKeyLight.position.set(
      cx + 0.3714 * dist,
      cy + 0.7428 * dist,
      cz + 0.5571 * dist,
    );
    this.studioKeyLight.target.position.set(cx, cy, cz);
    this.studioKeyLight.target.updateMatrixWorld();
    const cam = this.studioKeyLight.shadow.camera;
    cam.left = -r;
    cam.right = r;
    cam.top = r;
    cam.bottom = -r;
    cam.near = Math.max(0.05, dist - r * 2.2);
    cam.far = dist + r * 2.4;
    cam.updateProjectionMatrix();
  }

  /**
   * Enables shadow casting on the brightest glTF `KHR_lights_punctual`
   * DirectionalLight (imported with `castShadow = false`) and tightly fits its
   * orthographic shadow frustum around `this.bounds` so recessed geometry,
   * moldings, and shelves cast crisp architectural self-shadows.
   */
  private fitShadowCastingLight(): void {
    const enabled = Boolean(this.renderer?.shadowMap?.enabled);
    if (this.timeOfDay !== null) {
      return;
    }
    if (!this.hasSceneLights) {
      this.fitStudioKeyShadowBounds();
      this.invalidateShadowMap();
      return;
    }
    const explicitShadowNames = new Set<string>();
    const rawKhr = this.gltf?.extensions?.KHR_lights_punctual?.lights;
    if (Array.isArray(rawKhr)) {
      for (const kl of rawKhr) {
        if (kl?.type === 'directional' && kl?.extras?.shadow?.cast === true && typeof kl.name === 'string') {
          explicitShadowNames.add(kl.name);
        }
      }
    }
    const candidates: THREE.DirectionalLight[] = [];
    for (const entry of this.sceneLightEntries) {
      const dl = entry.light as THREE.DirectionalLight;
      if (dl && (dl as unknown as {isDirectionalLight?: boolean}).isDirectionalLight) {
        dl.castShadow = false;
        if ((dl.intensity ?? 0) > 0) {
          candidates.push(dl);
        }
      }
    }
    const explicitCandidates =
      explicitShadowNames.size > 0
        ? candidates.filter(
            (dl) =>
              (dl.name && explicitShadowNames.has(dl.name)) ||
              (dl.parent?.name && explicitShadowNames.has(dl.parent.name)),
          )
        : [];
    const pool = explicitCandidates.length > 0 ? explicitCandidates : candidates;
    if (enabled && pool.length > 0 && this.bounds) {
      let key = pool[0];
      for (let i = 1; i < pool.length; i++) {
        if ((pool[i].intensity ?? 0) > (key.intensity ?? 0)) {
          key = pool[i];
        }
      }
      const r = Math.max(0.25, this.bounds.radius || 1);
      const [cx, cy, cz] = this.bounds.center;
      const half = r * 1.4;
      key.updateMatrixWorld?.(true);
      const dir = new THREE.Vector3();
      if (key.target) {
        key.target.updateMatrixWorld?.(true);
        const wp = new THREE.Vector3();
        const wt = new THREE.Vector3();
        key.getWorldPosition(wp);
        key.target.getWorldPosition(wt);
        dir.subVectors(wt, wp);
      }
      if (dir.lengthSq() < 1e-6) {
        const q = new THREE.Quaternion();
        key.getWorldQuaternion?.(q);
        dir.set(0, 0, -1).applyQuaternion(q);
      }
      if (dir.lengthSq() < 1e-6) {
        dir.set(-0.5, -0.7, -0.5);
      }
      dir.normalize();
      const parent = key.parent ?? this.scene;
      parent.updateMatrixWorld?.(true);
      const invParent = new THREE.Matrix4().copy(parent.matrixWorld).invert();
      const desiredPos = new THREE.Vector3(
        cx - dir.x * r * 3,
        cy - dir.y * r * 3,
        cz - dir.z * r * 3,
      ).applyMatrix4(invParent);
      const desiredTgt = new THREE.Vector3(cx, cy, cz).applyMatrix4(invParent);
      if (key.target) {
        if (key.target.parent !== parent) {
          parent.add(key.target);
        }
        key.position.copy(desiredPos);
        key.target.position.copy(desiredTgt);
        key.target.updateMatrixWorld?.(true);
      } else {
        key.position.copy(desiredPos);
      }
      key.updateMatrixWorld?.(true);
      key.castShadow = true;
      if (key.shadow) {
        this.applyShadowMapSize(key, this.resolveShadowMapSize(2048));
        key.shadow.bias = -0.0002;
        key.shadow.normalBias = Math.max(0.001, r * 0.002);
        key.shadow.radius =
          this.shadowMapsMode === 'pcss' ? 4 : this.shadowMapsMode === 'pcf' ? 1 : 2;
        key.shadow.blurSamples = this.shadowMapsMode === 'pcss' ? 12 : 8;
        const sc = key.shadow.camera;
        if (sc) {
          sc.left = -half;
          sc.right = half;
          sc.top = half;
          sc.bottom = -half;
          sc.near = r * 0.5;
          sc.far = r * 6.0;
          sc.updateProjectionMatrix?.();
        }
        if (key.shadow.map) {
          key.shadow.map.dispose();
          key.shadow.map = null;
        }
      }
    }
    this.invalidateShadowMap();
  }

  private syncShadowState(): void {
    const enabled =
      this.shadowMapsMode !== 'off' &&
      (this.shadowMapsMode === 'pcf' ||
        this.shadowMapsMode === 'pcss' ||
        this.shadowIntensity > 0);
    const targetType =
      this.shadowMapsMode === 'pcf'
        ? THREE.PCFShadowMap
        : this.shadowMapsMode === 'pcss'
          ? THREE.VSMShadowMap
          : THREE.PCFSoftShadowMap;
    const radius =
      this.shadowMapsMode === 'pcss'
        ? 4
        : this.shadowMapsMode === 'pcf'
          ? 1
          : 2;
    const blurSamples = this.shadowMapsMode === 'pcss' ? 12 : 8;

    const prevEnabled = this.renderer.shadowMap.enabled;
    const prevType = this.renderer.shadowMap.type;
    const shaderDirty = prevEnabled !== enabled || prevType !== targetType;

    this.renderer.shadowMap.enabled = enabled;
    this.renderer.shadowMap.type = targetType;

    for (const light of [this.studioKeyLight, this.daylightSun]) {
      light.castShadow =
        light === this.studioKeyLight ? enabled && light.intensity > 0 : enabled;
      light.shadow.radius = radius;
      light.shadow.blurSamples = blurSamples;
      if (shaderDirty && light.shadow.map) {
        light.shadow.map.dispose();
        light.shadow.map = null;
      }
    }

    for (const m of this.meshObjects) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const isGlassOnly =
        mats.length > 0 &&
        mats.every((mt) => Boolean(mt && (mt as THREE.Material).transparent));
      m.castShadow = enabled && !isGlassOnly;
      m.receiveShadow = enabled;
      if (shaderDirty) {
        for (const mat of mats) {
          if (mat) mat.needsUpdate = true;
        }
      }
    }
    for (const b of this.backdropMeshes) {
      const obj = (b as {object3d?: THREE.Mesh}).object3d;
      if (!obj) continue;
      obj.receiveShadow = enabled;
      if (shaderDirty) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (mat) mat.needsUpdate = true;
        }
      }
    }

    if (this.hasSceneLights) {
      this.fitShadowCastingLight();
    }

    const effectiveContactIntensity =
      this.shadowMapsMode === 'off'
        ? 0
        : this.shadowIntensity > 0
          ? this.shadowIntensity
          : enabled
            ? 0.8
            : 0;
    const effectiveContactSoftness =
      this.shadowMapsMode === 'pcf'
        ? Math.min(this.shadowSoftness, 0.35)
        : this.shadowMapsMode === 'pcss'
          ? Math.max(this.shadowSoftness, 1.35)
          : this.shadowSoftness;
    this.contactShadow.setParams(
      effectiveContactIntensity,
      effectiveContactSoftness,
    );
    this.invalidateShadowMap();
    this.requestRender();
  }

  public setShadow(intensity: number, softness?: number): void {
    this.shadowIntensity = Math.max(0, Math.min(2, intensity));
    if (softness !== undefined) this.shadowSoftness = softness;
    this.syncShadowState();
  }

  public getShadowIntensity(): number {
    return this.shadowIntensity;
  }

  public getShadowSoftness(): number {
    return this.shadowSoftness;
  }

  private async loadEquirectTexture(
    src: string | HTMLImageElement | ImageBitmap,
  ): Promise<THREE.Texture> {
    if (typeof src === 'string') {
      const withCreds = Boolean(
        this.container?.hasAttribute?.('with-credentials') &&
          this.container?.getAttribute?.('with-credentials') !== 'false',
      );
      const envTex = await tryLoadEnvironmentTexture(src, withCreds);
      if (envTex) {
        return envTex;
      }
      this.textureLoader.setWithCredentials?.(withCreds);
      this.textureLoader.setCrossOrigin?.(
        withCreds ? 'use-credentials' : 'anonymous',
      );
      return new Promise<THREE.Texture>((resolve, reject) => {
        this.textureLoader.load(
          src,
          (tex) => {
            tex.mapping = THREE.EquirectangularReflectionMapping;
            tex.colorSpace = THREE.SRGBColorSpace;
            resolve(tex);
          },
          undefined,
          (err) => reject(err instanceof Error ? err : new Error(String(err))),
        );
      });
    }
    const tex = new THREE.Texture(src);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private usesAuthoredStudioBalance(): boolean {
    if (this.hasSceneLights) return true;
    if (this.shadowMapsMode === 'pcf' || this.shadowMapsMode === 'pcss') {
      return true;
    }
    const extras = vPr5(this).em;
    if (
      this.gltf?.asset?.generator === 'ThreeLiveConvert' ||
      extras.some((e) => e.g?.asset?.generator === 'ThreeLiveConvert')
    ) {
      return true;
    }
    return this.gltf === null && this.gltfRoot === null && extras.length === 0;
  }

  private bakeBuiltInEnv(
    mode: StudioEnvironmentMode,
  ): THREE.WebGLRenderTarget | null {
    if (this.destroyed || !this.pmremGenerator) return null;
    const env = createStudioEnvironmentScene(mode);
    try {
      const target = this.pmremGenerator.fromScene(env.scene, 0.04);
      if (target?.texture) target.texture.name = mode;
      return target;
    } finally {
      env.dispose();
    }
  }

  private getActiveDefaultEnvTexture(): THREE.Texture | null {
    if (this.environmentSource === 'legacy') {
      if (!this.legacyEnvTarget && !this.destroyed && this.pmremGenerator) {
        try {
          this.legacyEnvTarget = this.bakeBuiltInEnv('legacy');
        } catch {
          // Fallback safely in minimal mock environments
        }
      }
      return (
        this.legacyEnvTarget?.texture ??
        this.defaultEnvTarget?.texture ??
        null
      );
    }
    return this.defaultEnvTarget?.texture ?? null;
  }

  private initDefaultEnvironment(): void {
    if (this.destroyed || this.pmremGenerator) return;
    let pmrem: THREE.PMREMGenerator | null = null;
    try {
      pmrem = new THREE.PMREMGenerator(this.renderer);
      this.pmremGenerator = pmrem;
      this.defaultEnvTarget = this.bakeBuiltInEnv('neutral');
      if (!this.customEnvTarget && !this.hasCustomEnv && this.timeOfDay === null) {
        this.scene.environment = this.getActiveDefaultEnvTexture();
        if (this.meshObjects.length > 0 || vPr5(this).em.length > 0) {
          this.applyDaylight();
        }
      } else if (!this.customEnvTarget && !this.hasCustomEnv && this.timeOfDay !== null) {
        this.scheduleDaylightPmremBake();
      }
      // Studio PMREM provides full IBL; dial down analytical studio fill lights
      // only when a studio PMREM target was actually baked.
      if (this.defaultEnvTarget || this.legacyEnvTarget) {
        this.studioHemiLight.intensity = 0;
        this.studioFillLight.intensity = 0;
        this.studioKeyLight.intensity = this.usesAuthoredStudioBalance()
          ? 0.25
          : 0;
        this.studioKeyLight.castShadow =
          this.renderer.shadowMap.enabled && this.studioKeyLight.intensity > 0;
      }
    } catch {
      this.defaultEnvTarget?.dispose();
      this.defaultEnvTarget = null;
      this.legacyEnvTarget?.dispose();
      this.legacyEnvTarget = null;
      if (!this.customEnvTarget && !this.hasCustomEnv && this.timeOfDay === null) {
        this.scene.environment = null;
        this.environmentTexture = null;
      }
      this.pmremGenerator = null;
      try {
        pmrem?.dispose();
      } catch {
        // Ignore cleanup failure in mock environments
      }
    }
  }

  private applyCustomEnvTexture(tex: THREE.Texture, disposeInput: boolean): void {
    const prevCustom = this.customEnvTarget;
    this.hasCustomEnv = true;
    // Equirect source (CPU image data survives `dispose()`) for path tracers.
    this.customEnvSource = tex;
    if (this.pmremGenerator) {
      this.customEnvTarget = this.pmremGenerator.fromEquirectangular(tex);
      if (disposeInput) tex.dispose();
      this.scene.environment = this.customEnvTarget.texture;
    } else {
      this.customEnvTarget = null;
      this.scene.environment = tex;
    }
    this.environmentTexture = this.scene.environment;
    this.applyDaylight();
    prevCustom?.dispose();
  }

  private restoreDefaultEnv(): void {
    const prevCustom = this.customEnvTarget;
    this.customEnvTarget = null;
    this.hasCustomEnv = false;
    this.customEnvSource = null;
    this.scene.environment =
      this.timeOfDay !== null && this.daylightEnvTarget
        ? this.daylightEnvTarget.texture
        : this.getActiveDefaultEnvTexture();
    this.environmentTexture = this.scene.environment;
    this.applyDaylight();
    prevCustom?.dispose();
  }

  public async setEnvironmentImage(
    src: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> {
    const seq = ++this.envLoadSeq;
    const trimmed = typeof src === 'string' ? src.trim() : null;
    const lower = trimmed ? trimmed.toLowerCase() : '';
    const builtInKeyword: 'neutral' | 'legacy' | null =
      lower === 'neutral' || lower === 'legacy' ? lower : null;
    const isEmpty = !src || (typeof src === 'string' && !trimmed);
    if (
      !isEmpty &&
      !builtInKeyword &&
      typeof src === 'string' &&
      !lower.startsWith('data:') &&
      !lower.startsWith('blob:') &&
      !checkPluginCapability(
        this.container,
        'remote_content',
        'environmentTexture',
        {url: src},
      )
    ) {
      return;
    }
    this.environmentSource = isEmpty ? null : builtInKeyword ?? src;
    await this.backendReadyPromise;
    if (this.destroyed || seq !== this.envLoadSeq) return;
    if (isEmpty || builtInKeyword) {
      // `<model-viewer>` parity: when `environment-image` is unset (empty/null,
      // not explicit `'neutral'`/`'legacy'`), fall back to `skybox-image` if set.
      if (isEmpty && this.customSkyboxTexture) {
        this.applyCustomEnvTexture(this.customSkyboxTexture, false);
      } else {
        this.restoreDefaultEnv();
      }
      this.applyEffectiveExposure();
      this.render();
      return;
    }
    const tex = await this.loadEquirectTexture(src);
    if (this.destroyed || seq !== this.envLoadSeq) {
      tex.dispose();
      return;
    }
    this.applyCustomEnvTexture(tex, true);
    this.applyEffectiveExposure();
    this.render();
  }

  public async setSkyboxImage(
    src: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> {
    const seq = ++this.skyboxLoadSeq;
    const isEmpty = !src || (typeof src === 'string' && !src.trim());
    if (isEmpty) {
      this.customSkyboxTexture?.dispose();
      this.customSkyboxTexture = null;
      if (this.timeOfDay !== null) {
        this.ensureDaylightSkyDome();
        if (this.daylightSkyDome) {
          if (this.daylightSkyDome.parent !== this.daylightGroup) {
            this.daylightGroup.add(this.daylightSkyDome);
          }
          this.daylightSkyDome.visible = true;
        }
      } else if (this.daylightSkyDome) {
        this.daylightSkyDome.visible = false;
        this.daylightGroup.remove(this.daylightSkyDome);
      }
      this.scene.background =
        this.timeOfDay !== null ? this.daylightBgColor : null;
      this.skyboxTexture = null;
      if (this.environmentSource === null) {
        this.restoreDefaultEnv();
      }
      this.updateGroundedSkybox();
      this.applyEffectiveExposure();
      this.render();
      return;
    }
    if (
      typeof src === 'string' &&
      !src.trim().toLowerCase().startsWith('data:') &&
      !src.trim().toLowerCase().startsWith('blob:') &&
      !checkPluginCapability(
        this.container,
        'remote_content',
        'skyboxTexture',
        {url: src},
      )
    ) {
      return;
    }
    await this.backendReadyPromise;
    if (this.destroyed || seq !== this.skyboxLoadSeq) return;
    let tex = await this.loadEquirectTexture(src);
    if (this.destroyed || seq !== this.skyboxLoadSeq) {
      tex.dispose();
      return;
    }
    // Match `<model-viewer>` skybox tone mapping & exposure: Three.js skips
    // tone mapping on `SRGBColorSpace` scene backgrounds, whereas upstream
    // `HDRJPGLoader` supplies linear `HalfFloatType` textures for LDR skyboxes.
    if (tex.colorSpace === THREE.SRGBColorSpace && tex.image) {
      const linearTex = srgbImageToLinearHalfTexture(tex.image);
      if (linearTex) {
        tex.dispose();
        tex = linearTex;
      }
    }
    this.customSkyboxTexture?.dispose();
    this.customSkyboxTexture = tex;
    if (this.daylightSkyDome) {
      this.daylightSkyDome.visible = false;
      this.daylightGroup.remove(this.daylightSkyDome);
    }
    this.scene.background = tex;
    this.skyboxTexture = tex;
    if (this.environmentSource === null) {
      this.applyCustomEnvTexture(tex, false);
    }
    this.updateGroundedSkybox();
    this.applyEffectiveExposure();
    this.planarMirrors?.invalidate();
    this.render();
  }

  public setClearColor(
    rOrRgba: number | [number, number, number, number],
    g?: number,
    b?: number,
    a = 1.0,
  ): void {
    if (Array.isArray(rOrRgba)) {
      this.clearColor = [
        rOrRgba[0] ?? 0,
        rOrRgba[1] ?? 0,
        rOrRgba[2] ?? 0,
        rOrRgba[3] ?? 1,
      ];
    } else {
      this.clearColor = [rOrRgba, g ?? 0, b ?? 0, a];
    }
  }

  public setMaxDpr(maxDpr: number): void {
    this.maxDpr = Math.max(0.25, Math.min(4, maxDpr));
    this.resize();
  }

  public resetTurntableRotation(theta = 0): void {
    this.turntableRotation = Number.isFinite(theta) ? theta : 0;
    this.updateTurntableMatrix();
  }

  // ---- Internal Helpers ----

  private syncWorldMatrices(): void {
    this.planarMirrors?.invalidate();
    this.modelRoot.matrix.fromArray(this.modelRootMatrix);
    this.modelRoot.updateMatrixWorld(true);
    const invRoot = this.tmpMat4.copy(this.modelRoot.matrixWorld).invert();
    const nodeCount = Array.isArray(this.gltf?.nodes) ? this.gltf.nodes.length : 0;

    if (nodeCount > 0) {
      const fallbackMats = resolveNodeWorldMatrices(this.gltf);
      this.worldMatrices = new Array<Float32Array>(nodeCount);
      for (let n = 0; n < nodeCount; n++) {
        const obj = this.nodeObjects[n];
        if (obj) {
          this.tmpMat4B.copy(invRoot).multiply(obj.matrixWorld);
          this.worldMatrices[n] = new Float32Array(this.tmpMat4B.elements);
        } else {
          this.worldMatrices[n] = fallbackMats[n] ?? mat4Create();
        }
      }
    } else {
      this.worldMatrices = this.meshObjects.map(
        (m) => new Float32Array(m.matrixWorld.elements),
      );
    }
    this.lastNodeWorldMatrices = this.worldMatrices.map((m) =>
      m ? new Float32Array(m) : null,
    );

    for (let i = 0; i < this.meshObjects.length; i++) {
      const m = this.meshObjects[i];
      const entry = this.meshes[i];
      if (!entry || entry.object3d !== m) continue;
      this.tmpMat4B.copy(invRoot).multiply(m.matrixWorld);
      if (entry.transform instanceof Float32Array) {
        entry.transform.set(this.tmpMat4B.elements);
      } else {
        entry.transform = new Float32Array(this.tmpMat4B.elements);
      }
      if (entry._lastTransform instanceof Float32Array) {
        entry._lastTransform.set(entry.transform);
      } else {
        entry._lastTransform = new Float32Array(entry.transform);
      }
      entry.worldMatrix = new Float32Array(m.matrixWorld.elements);
      if (entry.normalMatrix) {
        mat3NormalFromMat4(entry.normalMatrix, m.matrixWorld.elements);
      }
    }

    if (this.initialNodeTransforms.length === 0) {
      if (nodeCount > 0) {
        this.initialNodeTransforms = this.gltf.nodes.map(
          (node: {
            translation?: [number, number, number];
            rotation?: [number, number, number, number];
            scale?: [number, number, number];
          }) => ({
            translation: node?.translation ? [...node.translation] : [0, 0, 0],
            rotation: node?.rotation ? [...node.rotation] : [0, 0, 0, 1],
            scale: node?.scale ? [...node.scale] : [1, 1, 1],
          }),
        );
      } else {
        this.initialNodeTransforms = this.meshObjects.map((m) => ({
          translation: [m.position.x, m.position.y, m.position.z],
          rotation: [m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w],
          scale: [m.scale.x, m.scale.y, m.scale.z],
        }));
      }
    }
  }

  private applySectionPlaneFromElement(): void {
    const active = this.overrideSectionPlane ?? resolveSectionPlane(this);
    const enabled = Boolean(
      active &&
        ('enabled' in active ? (active as {enabled?: boolean}).enabled !== false : true),
    );
    if (!enabled || !active) {
      if (this.clippingActive) this.planarMirrors?.invalidate();
      this.clippingActive = false;
      for (const m of this.meshObjects) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if (mat && mat.clippingPlanes && mat.clippingPlanes.length > 0) {
            mat.clippingPlanes = null;
          }
        }
      }
      return;
    }
    const prevNx = this.clippingPlane.normal.x;
    const prevNy = this.clippingPlane.normal.y;
    const prevNz = this.clippingPlane.normal.z;
    const prevC = this.clippingPlane.constant;
    const wasActive = this.clippingActive;
    this.clippingActive = true;
    // ThreeView discards geometry where dot(n, p) > constant; Three.js clips
    // where dot(plane.normal, p) + plane.constant < 0 -> normal = -n, constant = d.
    this.clippingPlane.set(
      new THREE.Vector3(
        -active.normal[0],
        -active.normal[1],
        -active.normal[2],
      ),
      active.constant,
    );
    if (
      !wasActive ||
      Math.abs(this.clippingPlane.normal.x - prevNx) > 1e-6 ||
      Math.abs(this.clippingPlane.normal.y - prevNy) > 1e-6 ||
      Math.abs(this.clippingPlane.normal.z - prevNz) > 1e-6 ||
      Math.abs(this.clippingPlane.constant - prevC) > 1e-6
    ) {
      this.planarMirrors?.invalidate();
    }
    const planes = [this.clippingPlane];
    for (const m of this.meshObjects) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (mat) {
          mat.clippingPlanes = planes;
        }
      }
    }
  }

  private getFirstTwoPointerDistance(): number | null {
    if (this.activePointers.size < 2) return null;
    const iter = this.activePointers.values();
    const p1 = iter.next().value;
    const p2 = iter.next().value;
    if (!p1 || !p2) return null;
    return Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  private cancelActivePointers(): void {
    for (const pid of this.activePointers.keys()) {
      try {
        this.canvas?.releasePointerCapture?.(pid);
      } catch {
        // Ignore synthetic PointerEvents without active capture.
      }
    }
    this.activePointers.clear();
    this.prevPinchDist = null;
    this.dragging = false;
    this.gestureAxisLock = 'none';
    this.wasMultiTouch = false;
    this.setPanning(false, false);
  }

  private handlePointerDown(e: PointerEvent): void {
    if (!this.interactive) return;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    const pType = e.pointerType || 'mouse';
    if (this.activePointers.size > 1 && !this.activePointers.has(pid)) return;
    this.inputSource =
      e.altKey && pType === 'touch' ? 'automatic' : 'user-interaction';
    this.activePointers.set(pid, {x: e.clientX, y: e.clientY, pointerType: pType});
    try {
      this.canvas?.setPointerCapture?.(pid);
    } catch {
      // Ignore synthetic PointerEvents without an active browser pointerId.
    }
    if (this.activePointers.size === 1) {
      this.dragging = true;
      this.wasMultiTouch = false;
      this.gestureAxisLock = 'none';
      this.prevPinchDist = null;
      this.pointerDownX = this.lastPointerX = e.clientX;
      this.pointerDownY = this.lastPointerY = e.clientY;
      this.pointerDownTime = performance.now();
      // `<model-viewer>`: right / ctrl / meta / shift mouse drags pan.
      this.setPanning(
        pType !== 'touch' &&
          !this.disablePan &&
          (e.button === 2 || e.ctrlKey || e.metaKey || e.shiftKey),
        true,
      );
    } else {
      this.dragging = true;
      this.wasMultiTouch = true;
      this.gestureAxisLock = 'orbit';
      this.prevPinchDist = this.getFirstTwoPointerDistance();
      // Two-finger gestures pinch-zoom and pan together.
      this.setPanning(!this.disablePan && !this.disableZoom, !e.altKey);
    }
    this.lastInteractTime =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.clearAutoRotateWakeTimer();
    this.requestRender();
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.interactive) return;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    const pType = e.pointerType || 'mouse';
    const prev = this.activePointers.get(pid);
    if (!prev) return;
    if (pType === 'mouse' && e.buttons === 0) {
      this.cancelActivePointers();
      return;
    }
    this.activePointers.set(pid, {x: e.clientX, y: e.clientY, pointerType: pType});
    if (pType === 'touch') {
      this.inputSource = e.altKey ? 'automatic' : 'user-interaction';
    }

    if (this.activePointers.size >= 2) {
      if (this.panPerPixel > 0) {
        const n = this.activePointers.size;
        this.movePan((e.clientX - prev.x) / n, (e.clientY - prev.y) / n);
      }
      const dist = this.getFirstTwoPointerDistance();
      if (
        !this.disableZoom &&
        dist !== null &&
        this.prevPinchDist !== null &&
        this.prevPinchDist > 1 &&
        dist > 1
      ) {
        this.zoomLog(Math.log(this.prevPinchDist / dist) * this.zoomSensitivity);
      }
      this.prevPinchDist = dist;
      this.lastInteractTime =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.requestRender();
      return;
    }

    if (!this.dragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;

    if (pType === 'touch' && this.gestureAxisLock === 'none') {
      const totalDx = Math.abs(e.clientX - this.pointerDownX);
      const totalDy = Math.abs(e.clientY - this.pointerDownY);
      if (totalDx + totalDy >= 6) {
        if (this.touchActionMode === 'pan-y' && totalDy > totalDx * 1.35) {
          this.gestureAxisLock = 'scroll';
        } else if (this.touchActionMode === 'pan-x' && totalDx > totalDy * 1.35) {
          this.gestureAxisLock = 'scroll';
        } else {
          this.gestureAxisLock = 'orbit';
        }
      }
    }

    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    if (this.gestureAxisLock === 'scroll') return;
    if (this.panPerPixel > 0) {
      this.movePan(dx, dy);
      return;
    }

    const sens = 0.01 * this.orbitSensitivity * this.inputSensitivity;
    this.targetTheta = this.clampTheta(this.targetTheta - dx * sens);
    this.targetPhi = this.clampPhi(this.targetPhi - dy * sens);
    this.pendingCameraChangeSource = this.inputSource;
    this.lastInteractTime =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.requestRender();
  }

  private handlePointerUp(e: PointerEvent): void {
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    const hadPointer = this.activePointers.delete(pid);
    try {
      this.canvas?.releasePointerCapture?.(pid);
    } catch {
      // Ignore synthetic PointerEvents without active capture.
    }
    if (!hadPointer && !this.dragging) return;
    // altKey marks `interact()` touches; re-targeting would drift the camera.
    if (this.panPerPixel > 0 && !e.altKey) this.resetRadius();
    this.setPanning(false, false);

    if (this.activePointers.size >= 2) {
      this.prevPinchDist = this.getFirstTwoPointerDistance();
      return;
    }
    this.prevPinchDist = null;
    if (this.activePointers.size === 1) {
      const remaining = this.activePointers.values().next().value;
      if (remaining) {
        this.lastPointerX = remaining.x;
        this.lastPointerY = remaining.y;
      }
      return;
    }

    const multiTouch = this.wasMultiTouch;
    this.wasMultiTouch = false;
    this.dragging = false;
    this.gestureAxisLock = 'none';
    if (
      !multiTouch &&
      e.type !== 'pointercancel' &&
      this.tapRecenter &&
      !this.disablePan &&
      !this.disableTap
    ) {
      this.recenter(e);
    }
    if (!multiTouch && e.type !== 'pointercancel' && !this.disableTap) {
      const dist = Math.hypot(
        e.clientX - this.pointerDownX,
        e.clientY - this.pointerDownY,
      );
      if (dist < 5) {
        const hit = this.raycastFromScreenPoint(e.clientX, e.clientY);
        if (hit) {
          // Orbit-mode taps drive plugin selection (KHR_interactivity
          // `pointer/onSelect`, etc.). Walk/fly mode turns `interactive` off
          // and dispatches `onMeshSelect` itself, so this never double-fires.
          for (const plugin of getRegisteredPlugins()) {
            plugin.onMeshSelect?.(this, hit);
          }
          this.opts.onMeshClick?.(hit);
        }
      }
    }
    this.requestRender();
  }

  private handleWheel(e: WheelEvent): void {
    if (!this.interactive || this.disableZoom) return;
    e.preventDefault();
    this.inputSource = 'user-interaction';
    this.zoomLog(
      ((e.deltaY * (e.deltaMode === 1 ? 18 : 1)) / 30) * ZOOM_STEP * this.zoomSensitivity,
    );
  }
}

export {ThreeJsView as ThreeView, ThreeJsView as MicroViewer};
export default ThreeJsView;
