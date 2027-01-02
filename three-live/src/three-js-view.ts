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
import type {KhrAnimationPointerPlayer} from './khr-animation-pointer';
import type {MeshHoverBridge} from './mesh-hover';
import type {ProceduralViewCtx} from './procedural-view';

/**
 * Build-time flag (`scripts/build.js`): `true` for bundles that install the
 * `KHR_animation_pointer` / `MOZ_lightmap` hosts before any viewer exists
 * (`three-live`, `three-live-full`, `three-live-webgpu`, `three-view.js`), so
 * the late plugin re-hydration paths compile out there. Undefined / `false`
 * (lean `three-live-viewer`, tests) keeps them.
 */
declare const THREE_LIVE_BUNDLED_HOSTS: boolean;
const BUNDLED_HOSTS = typeof THREE_LIVE_BUNDLED_HOSTS !== 'undefined' && THREE_LIVE_BUNDLED_HOSTS;
/** Build-time flag (`scripts/build.js`): `false` in WebGL2-only bundles. */
declare const THREE_LIVE_WEBGPU: boolean;
const HAS_WEBGPU = typeof THREE_LIVE_WEBGPU === 'undefined' || THREE_LIVE_WEBGPU;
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
  DataTexture as _T_DataTexture,
  DirectionalLight as _T_DirectionalLight,
  DoubleSide as _T_DoubleSide,
  EquirectangularReflectionMapping as _T_EquirectangularReflectionMapping,
  Fog as _T_Fog,
  FogExp2 as _T_FogExp2,
  FramebufferTexture as _T_FramebufferTexture,
  FrontSide as _T_FrontSide,
  Group as _T_Group,
  HemisphereLight as _T_HemisphereLight,
  InstancedMesh as _T_InstancedMesh,
  Light as _T_Light,
  LinearFilter as _T_LinearFilter,
  LoopOnce as _T_LoopOnce,
  LoopPingPong as _T_LoopPingPong,
  LoopRepeat as _T_LoopRepeat,
  Material as _T_Material,
  Euler as _T_Euler,
  Matrix3 as _T_Matrix3,
  Matrix4 as _T_Matrix4,
  Mesh as _T_Mesh,
  MeshBasicMaterial as _T_MeshBasicMaterial,
  MeshPhysicalMaterial as _T_MeshPhysicalMaterial,
  MeshStandardMaterial as _T_MeshStandardMaterial,
  NeutralToneMapping as _T_NeutralToneMapping,
  NoToneMapping as _T_NoToneMapping,
  Object3D as _T_Object3D,
  OrthographicCamera as _T_OrthographicCamera,
  PCFShadowMap as _T_PCFShadowMap,
  PMREMGenerator as _T_PMREMGenerator,
  PerspectiveCamera as _T_PerspectiveCamera,
  PointLight as _T_PointLight,
  SpotLight as _T_SpotLight,
  Plane as _T_Plane,
  PlaneGeometry as _T_PlaneGeometry,
  PropertyBinding as _T_PropertyBinding,
  Quaternion as _T_Quaternion,
  Raycaster as _T_Raycaster,
  RGBAFormat as _T_RGBAFormat,
  ReinhardToneMapping as _T_ReinhardToneMapping,
  RepeatWrapping as _T_RepeatWrapping,
  SRGBColorSpace as _T_SRGBColorSpace,
  Scene as _T_Scene,
  ShaderMaterial as _T_ShaderMaterial,
  SkinnedMesh as _T_SkinnedMesh,
  Sphere as _T_Sphere,
  SphereGeometry as _T_SphereGeometry,
  Texture as _T_Texture,
  TextureLoader as _T_TextureLoader,
  Vector2 as _T_Vector2,
  Vector3 as _T_Vector3,
  Vector4 as _T_Vector4,
  VideoTexture as _T_VideoTexture,
  WebGLRenderTarget as _T_WebGLRenderTarget,
  WebGLRenderer as _T_WebGLRenderer,
} from 'three';
/** `MOZ_lightmap` + local shadow-light host (`three-live/lighting`), if installed. */
const lmShadows = () => getSharedRegistry().lightmapShadows;

const THREE_RT = {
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
  dataTextureToCanvas,
  Material as SceneGraphMaterial,
  Model as SceneGraphModel,
  type ModelEditState,
  rgbaToCanvas,
  Texture as SceneGraphTexture,
} from './scene-graph';
import {GroundedSkybox} from 'three/examples/jsm/objects/GroundedSkybox.js';
import {parseSurfaceString} from './hotspots';
import {parseGLBDataWithLoader} from './gltf-structured';
import type {AdaptiveExposureConfig} from './adaptive-exposure';
import type {AdaptiveQualityController} from './adaptive-quality';
import {
  ADAPTIVE_MAX_SAMPLE_MS,
  ADAPTIVE_SETTLE_DEBOUNCE_MS,
  ADAPTIVE_STEP_DOWN_MS,
  clampMaxActiveLocalLights,
  DEFAULT_QUALITY_PRESET,
  FULL_QUALITY_STATE,
  LOCAL_LIGHT_MIN_INTENSITY,
  parseQualityPreset,
  resolveQualityPresetConfig,
  type AdaptiveAoMode,
  type AdaptiveEffectHints,
  type AdaptiveMirrorMode,
  type AdaptiveQualityState,
  type AdaptiveQualityStepResult,
  type AdaptiveQualityTier,
  type QualityChangeDetail,
  type QualityPreset,
  type QualityPresetAoQuality,
  type QualityPresetConfig,
} from './adaptive-quality-core';
import type {LocalLightPool} from './local-light-pool';
import type {LocalShadowLightCandidate} from './lightmap-shadows';
import {
  evaluateMaterialEnvIntensity,
  parseDaylightLampsMode,
  parseExposureValue,
  parseSunAzimuth,
  type DaylightLampsMode,
  type FogOptions,
} from './constants';
import type {MoodPreset, MoodPresetInput} from './daylight';
import {
  decodeBufferAttributeToFloat32,
  decodeIndexAttribute,
} from './accessor';
import {
  getDecoder,
  isMeshCutAway,
  normalizeToneMapping,
  packGLBDataToArrayBuffer,
  parseGLB,
  registerDecoder,
  resolveCutawayCached,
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
  clampMaxLocalShadowLights,
  DEFAULT_MAX_LOCAL_SHADOW_LIGHTS,
} from './lightmap-core';

export {clampMaxLocalShadowLights};
import {
  mat3NormalFromMat4,
  mat4Create,
  mat4Multiply,
  resolveNodeWorldMatrices,
} from './math';
import {
  checkPluginCapability,
  getSharedRegistry,
  getRegisteredPlugins,
  registerPlugin,
  type LightingRuntimeHost,
  type PlanarMirrorControllerLike,
  type PlanarMirrorRenderOptions,
  type PostProcessingControllerLike,
  type ShadowMapsMode,
  type ThreeLivePlugin,
} from './plugin';
import {CompressionLoaderManager} from './compression-loaders';
import {StudioContactShadow} from './contact-shadow';
import {
  entryMeshes,
  type RendererBounds,
  type WebSceneRenderer,
} from './renderer-adapter';
import type {BoundedLruCache} from './resource-lru-cache';
import {
  srgbImageToLinearHalfTexture,
  tryLoadEnvironmentTexture,
} from './rgbe-env';
import {
  lockLightShadow,
  syncSceneStaticShadows,
  type LightWithShadowLike,
  type ShadowLike,
} from './shadow-cache';
import {
  applyShaderErrorChecking,
  createThreeRendererBackend,
  type ThreeRendererBackendFactory,
  type ThreeRendererBackendOptions,
} from './three-renderer-backend';
import type {
  BloomTraitOptions,
  LightingTraitOptions,
} from './xr-trait-schema';

// Already-imported THREE constructors & helpers passed to opt-in registry hosts
// so XR / spatial / sim / mirrors / lighting / postprocessing / interactivity
// bundles never duplicate `three` or `glb-utils`.
const HOST_THREE = {
  Group: _T_Group,
  PointLight: _T_PointLight,
  SpotLight: _T_SpotLight,
  Scene: _T_Scene,
  BufferGeometry: _T_BufferGeometry,
  BufferAttribute: _T_BufferAttribute,
  PlaneGeometry: _T_PlaneGeometry,
  SphereGeometry: _T_SphereGeometry,
  MeshBasicMaterial: _T_MeshBasicMaterial,
  MeshStandardMaterial: _T_MeshStandardMaterial,
  Mesh: _T_Mesh,
  InstancedMesh: _T_InstancedMesh,
  SkinnedMesh: _T_SkinnedMesh,
  CanvasTexture: _T_CanvasTexture,
  DataTexture: _T_DataTexture,
  FramebufferTexture: _T_FramebufferTexture,
  EquirectangularReflectionMapping: _T_EquirectangularReflectionMapping,
  RepeatWrapping: _T_RepeatWrapping,
  RGBAFormat: _T_RGBAFormat,
  Fog: _T_Fog,
  FogExp2: _T_FogExp2,
  DoubleSide: _T_DoubleSide,
  FrontSide: _T_FrontSide,
  BackSide: _T_BackSide,
  SRGBColorSpace: _T_SRGBColorSpace,
  LinearSRGBColorSpace: 'srgb-linear',
  NoColorSpace: '',
  LinearFilter: _T_LinearFilter,
  LinearMipmapLinearFilter: 1008,
  ClampToEdgeWrapping: 1001,
  NoBlending: 0,
  CustomBlending: 5,
  AddEquation: 100,
  OneFactor: 201,
  OneMinusSrcAlphaFactor: 205,
  LessEqualDepth: 3,
  NoToneMapping: _T_NoToneMapping,
  PerspectiveCamera: _T_PerspectiveCamera,
  OrthographicCamera: _T_OrthographicCamera,
  Raycaster: _T_Raycaster,
  DirectionalLight: _T_DirectionalLight,
  HemisphereLight: _T_HemisphereLight,
  Light: _T_Light,
  Vector2: _T_Vector2,
  Vector3: _T_Vector3,
  Vector4: _T_Vector4,
  Quaternion: _T_Quaternion,
  Color: _T_Color,
  Matrix4: _T_Matrix4,
  PropertyBinding: _T_PropertyBinding,
  ShaderMaterial: _T_ShaderMaterial,
  WebGLRenderTarget: _T_WebGLRenderTarget,
  FloatType: 1015,
  HalfFloatType: 1016,
  UnsignedByteType: 1009,
  isMeshCutAway,
  computeDirectionalShadowNormalBias,
  fitDirSh,
  resolveShadowFilterConfig,
};

function chainProc(
  // tslint:disable-next-line:no-any Live ThreeJsView instance.
  view: any,
  tasks: Array<Promise<number>>,
): Promise<number> {
  const prev: Promise<number> =
    view.deferredProceduralPromise?.catch?.(() => 0) ?? Promise.resolve(0);
  if (!tasks.length) return (view.deferredProceduralPromise = prev);
  const next = Promise.all([prev, ...tasks]).then(
    (cs) => cs.reduce((a, b) => a + b, 0),
    () => 0,
  );
  view.deferredProceduralPromise = next;
  return next;
}

function matsDiffer(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}

function materialsOf(
  m: {material?: THREE.Material | THREE.Material[] | null} | null | undefined,
): THREE.Material[] {
  const mat = m?.material;
  return !mat ? [] : Array.isArray(mat) ? mat : [mat];
}

export {packGLBDataToArrayBuffer};

/** Minimum automatic directional shadow normal bias (meters). */
export const MIN_AUTO_SHADOW_NORMAL_BIAS = 0.001;
/**
 * Maximum automatic directional shadow normal bias (meters). Capped at 20 mm so
 * large architectural/outdoor lots (e.g. r = 28 m) stay well below standard
 * 44 mm exterior doors and avoid sunlight leaking through closed walls/doors.
 */
export const MAX_AUTO_SHADOW_NORMAL_BIAS = 0.02;
/** Maximum explicit authored `extras.shadow.normalBias` (meters). */
export const MAX_EXPLICIT_SHADOW_NORMAL_BIAS = 0.2;

/**
 * Computes a texel-scaled, bounded directional shadow `normalBias` in meters.
 * Explicit authored `extras.shadow.normalBias` values are honored and clamped
 * to `[0, 0.2]`; automatic bias scales with shadow-map texel size (`0.85 *
 * texelSize`) and is clamped to `[0.001, 0.02]`.
 */
export function computeDirectionalShadowNormalBias(
  frustumHalfExtent: number,
  mapSize: number,
  explicitNormalBias?: number | null,
): number {
  if (typeof explicitNormalBias === 'number' && Number.isFinite(explicitNormalBias)) {
    return Math.max(0, Math.min(MAX_EXPLICIT_SHADOW_NORMAL_BIAS, explicitNormalBias));
  }
  const half =
    Number.isFinite(frustumHalfExtent) && frustumHalfExtent > 0
      ? frustumHalfExtent
      : 1;
  const size =
    Number.isFinite(mapSize) && mapSize > 0
      ? Math.max(256, Math.min(4096, Math.round(mapSize)))
      : 1024;
  const texelSize = (2 * half) / size;
  return Math.max(
    MIN_AUTO_SHADOW_NORMAL_BIAS,
    Math.min(MAX_AUTO_SHADOW_NORMAL_BIAS, texelSize * 0.85),
  );
}

type Vec3 = readonly [number, number, number];

/** Tight light-space orthographic bounds for a directional shadow camera. */
export interface TightDirectionalShadowBounds {
  left: number;
  right: number;
  bottom: number;
  top: number;
  near: number;
  far: number;
  distance: number;
  halfExtent: number;
  up: [number, number, number];
}

/**
 * Projects a world-space AABB (`bMin`, `bMax`) into the directional light's
 * orthonormal basis to build a tight, asymmetric orthographic shadow frustum
 * (`left/right/bottom/top/near/far`).
 */
export function computeTightDirectionalShadowBounds(
  bMin: Vec3,
  bMax: Vec3,
  dir: Vec3,
  tgt: Vec3,
  minHalf = 0.25,
): TightDirectionalShadowBounds {
  const {max, abs, hypot} = Math;
  let [zx, zy, zz] = dir;
  const zl = hypot(zx, zy, zz);
  if (zl > 1e-6) {
    zx /= zl;
    zy /= zl;
    zz /= zl;
  } else {
    zx = zz = 0;
    zy = 1;
  }
  const zen = abs(zy) > 0.99;
  const up: [number, number, number] = zen ? [0, 0, 1] : [0, 1, 0];
  let xx = zen ? -zy : zz;
  let xy = zen ? zx : 0;
  let xz = zen ? 0 : -zx;
  const xl = hypot(xx, xy, xz) || 1;
  xx /= xl;
  xy /= xl;
  xz /= xl;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const dx = (bMin[0] + bMax[0]) * 0.5 - tgt[0];
  const dy = (bMin[1] + bMax[1]) * 0.5 - tgt[1];
  const dz = (bMin[2] + bMax[2]) * 0.5 - tgt[2];
  const hx = abs(bMax[0] - bMin[0]) * 0.5;
  const hy = abs(bMax[1] - bMin[1]) * 0.5;
  const hz = abs(bMax[2] - bMin[2]) * 0.5;
  const mx = dx * xx + dy * xy + dz * xz;
  const my = dx * yx + dy * yy + dz * yz;
  const mz = dx * zx + dy * zy + dz * zz;
  const ex = hx * abs(xx) + hy * abs(xy) + hz * abs(xz);
  const ey = hx * abs(yx) + hy * abs(yy) + hz * abs(yz);
  const ez = hx * abs(zx) + hy * abs(zy) + hz * abs(zz);
  const rx = max(minHalf, ex + max(0.1, ex * 0.04));
  const ry = max(minHalf, ey + max(0.1, ey * 0.04));
  const rz = ez + max(0.1, ez * 0.04);
  const nearZ = mz + rz;
  const farZ = mz - rz;
  const distance = max(nearZ + max(1, rz * 0.5), 2);
  const near = max(0.1, distance - nearZ);
  return {
    left: mx - rx,
    right: mx + rx,
    bottom: my - ry,
    top: my + ry,
    near,
    far: max(near + 0.5, distance - farZ),
    distance,
    halfExtent: max(rx, ry),
    up,
  };
}

/**
 * Computes hardware slope-scaled depth bias (`polygonOffsetFactor` / WebGPU
 * `depthBiasSlopeScale`) for directional shadow depth passes so shallow grazing
 * walls stay ripple-free at `1024²`/`2048²` while keeping flat `normalBias <= 20 mm`.
 */
export function computeDirectionalShadowSlopeBias(
  filterRadius: number,
  normalBiasMeters: number,
  texelSizeMeters: number,
): number {
  const r = filterRadius > 0 ? filterRadius : 2;
  const nb = texelSizeMeters > 1e-6 && normalBiasMeters >= 0 ? normalBiasMeters / texelSizeMeters : 0.85;
  return Math.max(1, Math.min(3.5, r + 0.75 - nb));
}

const dirSlopeBias = new WeakMap<object, number>();
let svPoly: [boolean, number, number] | null = null;

// tslint:disable-next-line:no-any
function onDirBeforeSh(_r: any, _o: any, _c: any, sc: any, _g: any, dm: any): void {
  const f = sc && dirSlopeBias.get(sc);
  if (!f || !dm) return;
  if (!dm.isShadowPassMaterial) {
    svPoly = [!!dm.polygonOffset, dm.polygonOffsetFactor || 0, dm.polygonOffsetUnits || 0];
  }
  dm.polygonOffset = true;
  dm.polygonOffsetFactor = f;
  dm.polygonOffsetUnits = 1;
}

// tslint:disable-next-line:no-any
function onDirAfterSh(_r: any, _o: any, _c: any, _sc: any, _g: any, dm: any): void {
  if (!svPoly || !dm) return;
  dm.polygonOffset = svPoly[0];
  dm.polygonOffsetFactor = svPoly[1];
  dm.polygonOffsetUnits = svPoly[2];
  svPoly = null;
}

function fitDirSh(
  // tslint:disable-next-line:no-any
  light: any,
  dir: Vec3,
  bMin: Vec3,
  bMax: Vec3,
  tgt: Vec3,
  mapSize: number,
  filterR?: number,
  minHalf = 0.25,
  expNb?: number | null,
  posLight = true,
): TightDirectionalShadowBounds {
  const b = computeTightDirectionalShadowBounds(bMin, bMax, dir, tgt, minHalf);
  if (posLight) {
    const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    light.position?.set?.(tgt[0] + (dir[0] / l) * b.distance, tgt[1] + (dir[1] / l) * b.distance, tgt[2] + (dir[2] / l) * b.distance);
    light.target?.position?.set?.(tgt[0], tgt[1], tgt[2]);
    light.target?.updateMatrixWorld?.();
  }
  const sh = light.shadow;
  if (sh) {
    const nb = computeDirectionalShadowNormalBias(b.halfExtent, mapSize, expNb);
    sh.normalBias = nb;
    const sc = sh.camera;
    if (sc) {
      sc.up?.set?.(b.up[0], b.up[1], b.up[2]);
      sc.left = b.left;
      sc.right = b.right;
      sc.bottom = b.bottom;
      sc.top = b.top;
      sc.near = b.near;
      sc.far = b.far;
      const sz = mapSize > 0 ? Math.max(256, Math.min(4096, Math.round(mapSize))) : 1024;
      dirSlopeBias.set(sc, computeDirectionalShadowSlopeBias(filterR ?? sh.radius ?? 2, nb, (2 * b.halfExtent) / sz));
      sc.updateProjectionMatrix?.();
    }
  }
  return b;
}

export {
  parseQualityPreset,
  resolveQualityPresetConfig,
  type AdaptiveAoMode,
  type AdaptiveEffectHints,
  type AdaptiveMirrorMode,
  type AdaptiveQualityState,
  type AdaptiveQualityTier,
  type QualityChangeDetail,
  type QualityPreset,
  type QualityPresetAoQuality,
  type QualityPresetConfig,
};

const THROTTLED_MIRROR_OPTS = {
  maxBouncesCap: 1,
  maxUpdatesPerFrame: 1,
  dirtyThresholdMin: 0.05,
} as const;

/** Lightweight snapshot of live rendering performance returned by `getPerfStats()`. */
export interface PerfStats {
  fps: number;
  frameMs: number;
  renderSubmitMs: number;
  dpr: number;
  dynamicDprScale: number;
  drawCalls: number;
  triangles: number;
  textures: number;
  geometries: number;
  activeLights: number;
  shadowCastingLights: number;
  shadowBakeCount: number;
  shadowInvalidationCount: number;
  activeMirrors: number;
  qualityTier: number;
  qualityPreset: QualityPreset;
  backend: 'webgpu' | 'webgl2' | 'unknown';
}

function ensureInstancedBounds(mesh: THREE.Mesh): void {
  const inst = mesh as unknown as THREE.InstancedMesh;
  if (!inst.isInstancedMesh) return;
  if (!inst.boundingBox) inst.computeBoundingBox?.();
  if (!inst.boundingSphere) inst.computeBoundingSphere?.();
}

/** Options for supersampled `toBlob()` / `toDataURL()` canvas captures (WebGL2 & WebGPU). */
export interface CaptureOptions {
  /** Multiplier applied to CSS width/height (e.g. `1`, `2`, `4`). Non-finite or `<= 0` falls back to `1`. */
  scale?: number;
  /** Explicit output width in pixels (overrides `scale`; preserves aspect if `height` omitted). */
  width?: number;
  /** Explicit output height in pixels (overrides `scale`; preserves aspect if `width` omitted). */
  height?: number;
  /** Maximum longest-edge dimension (clamped to `min(maxDimension, deviceMaxTex, 4096)`). */
  maxDimension?: number;
  /** Image MIME type (`'image/png'`, `'image/jpeg'`, `'image/webp'`). */
  mimeType?: string;
  /** Lossy compression quality in `[0, 1]` (takes precedence over legacy `qualityArgument`). */
  quality?: number;
  /** Legacy `<model-viewer>` alias for `quality`. */
  qualityArgument?: number;
  /** Legacy `<model-viewer>` option preserved for type compatibility. */
  idealAspect?: boolean;
}

/**
 * Resolves even, aspect-preserving capture dimensions clamped proportionally to
 * `min(maxDimension, deviceMax, 4096)` (≥ 2 px). Matches Rust/iOS/Android capture helpers.
 */
export function resolveCaptureDimensions(
  baseW: number,
  baseH: number,
  opts?: CaptureOptions,
  deviceMax?: number,
): [number, number] {
  const pos = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
  const cap = Math.max(
    2,
    Math.floor(Math.min(pos(opts?.maxDimension) ?? 4096, pos(deviceMax) ?? 4096, 4096) / 2) * 2,
  );
  const bw = pos(baseW) ?? 300;
  const bh = pos(baseH) ?? 150;
  const baseMax = Math.max(bw, bh);
  const rw = bw / baseMax;
  const rh = bh / baseMax;
  const ow = pos(opts?.width);
  const oh = pos(opts?.height);
  let w: number;
  let h: number;
  if (ow && oh) {
    w = ow;
    h = oh;
  } else if (ow) {
    w = ow;
    h = rw > 0 ? (ow / rw) * rh : cap;
  } else if (oh) {
    h = oh;
    w = rh > 0 ? (oh / rh) * rw : cap;
  } else {
    const s = Math.min(pos(opts?.scale) ?? 1, cap / baseMax);
    w = bw * s;
    h = bh * s;
  }
  const longest = Math.max(w, h);
  if (!Number.isFinite(longest)) {
    w = rw * cap;
    h = rh * cap;
  } else if (longest > cap) {
    const k = cap / longest;
    w *= k;
    h *= k;
  }
  const even = (n: number) => Math.max(2, Math.min(cap, Math.round(Math.max(2, Math.min(cap, n)) / 2) * 2));
  return [even(w), even(h)];
}

/**
 * Applies clamped anisotropic texture filtering (`[1, min(16, deviceMax)]`, default `8`)
 * to mipmapped linear 2D PBR textures under `root` (WebGL2 & WebGPU).
 */
// tslint:disable-next-line:no-any
export function applyTextureAnisotropyToRoot(root: any, requested: number, target: any): number {
  const req =
    requested > 0 && Number.isFinite(requested)
      ? Math.round(Math.max(1, Math.min(16, requested)))
      : 8;
  let cap = target;
  if (cap && typeof cap === 'object') {
    let isGpu = false;
    try {
      const b = cap.backend;
      isGpu = HAS_WEBGPU && Boolean(b?.isWebGPUBackend);
      cap = (cap.getMaxAnisotropy ? cap : b?.capabilities?.getMaxAnisotropy ? b.capabilities : cap.capabilities)?.getMaxAnisotropy?.();
    } catch {
      cap = 0;
    }
    if (!(cap >= 1)) cap = isGpu ? 16 : 1;
  }
  const eff = Math.min(req, cap >= 1 ? (Number.isFinite(cap) ? Math.min(16, cap) | 0 : 16) : 1);
  // Three.js filter codes: 1006=Linear, 1005/1007/1008=mipmapped linear.
  // tslint:disable-next-line:no-any
  const setAniso = (t: any) => {
    if (!t?.isTexture) return;
    const mn = t.minFilter ?? 1008;
    if (
      !t.isRenderTargetTexture &&
      !t.isCubeTexture &&
      !t.isData3DTexture &&
      !t.isDataArrayTexture &&
      !t.isDepthTexture &&
      (t.generateMipmaps !== false || t.mipmaps?.length > 1) &&
      (t.magFilter ?? 1006) === 1006 &&
      (mn === 1008 || mn === 1007 || mn === 1005) &&
      t.anisotropy !== eff
    ) {
      t.anisotropy = eff;
      if (t.image !== null && t.image?.complete !== false) t.needsUpdate = true;
    }
  };
  const lm = lmShadows();
  // tslint:disable-next-line:no-any
  root?.traverse?.((o: any) => {
    const m = o.material;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) {
      if (!mat || typeof mat !== 'object') continue;
      for (const k of Object.keys(mat)) {
        if (k !== 'envMap') setAniso(mat[k]);
      }
      lm?.each(mat, setAniso);
    }
  });
  return eff;
}

/**
 * Resolves bleed-free PCF shadow filter parameters for a `shadow-maps` mode.
 * Never selects `VSMShadowMap` so distant overhead occluders (e.g. tall tree
 * canopies) cannot cause Chebyshev light bleeding through closed doors/walls.
 */
export function resolveShadowFilterConfig(mode: string): {
  radius: number;
  blurSamples: number;
  useVsm: false;
} {
  const m = typeof mode === 'string' ? mode.trim().toLowerCase() : 'auto';
  if (m === 'off') return {radius: 0, blurSamples: 8, useVsm: false};
  if (m === 'pcf') return {radius: 1, blurSamples: 8, useVsm: false};
  if (m === 'pcss') return {radius: 3.5, blurSamples: 12, useVsm: false};
  return {radius: 2, blurSamples: 8, useVsm: false};
}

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
      return THREE_RT.NoToneMapping;
    case 'reinhard':
      return THREE_RT.ReinhardToneMapping;
    case 'aces':
      return THREE_RT.ACESFilmicToneMapping;
    case 'agx':
      return THREE_RT.AgXToneMapping;
    case 'neutral':
    default:
      return THREE_RT.NeutralToneMapping ?? THREE_RT.AgXToneMapping;
  }
}

function visitMeshWorldVertices(
  mesh: THREE.Mesh,
  visitor: (v: THREE.Vector3) => void,
  v = new THREE_RT.Vector3(),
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
    const im = new THREE_RT.Matrix4();
    const wm = new THREE_RT.Matrix4();
    const lb = count * pos.count > 100_000 ? new THREE_RT.Box3() : null;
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

const _triA = new THREE_RT.Vector3();
const _triB = new THREE_RT.Vector3();
const _triC = new THREE_RT.Vector3();
const _triP = new THREE_RT.Vector3();
const _triN = new THREE_RT.Vector3();
const _normMat = new THREE_RT.Matrix3();
const _pickUv = new THREE_RT.Vector2();
const _projM4 = new THREE_RT.Matrix4();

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

const own = (o: unknown, k: string): unknown =>
  o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)
    ? (o as Record<string, unknown>)[k]
    : undefined;
const posNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
const clampPow2 = (v: number, lo: number): number =>
  2 ** Math.round(Math.log2(Math.max(lo, Math.min(4096, v))));
// tslint:disable-next-line:no-any
const disposeShdMap = (sh: any): void => {
  if (!sh) return;
  if (sh.map) { sh.map.dispose(); sh.map = null; }
  if (sh.mapPass) { sh.mapPass.dispose?.(); sh.mapPass = null; }
};

const isGlassMesh = (m: THREE.Mesh): boolean => {
  const mats = materialsOf(m);
  return (
    mats.length > 0 &&
    // tslint:disable-next-line:no-any
    mats.every((a: any) =>
      Boolean(
        a && (a.transparent || (a.opacity ?? 1) < 0.99 || a.transmission > 0.01),
      ),
    )
  );
};

// Per-mesh shadow bits: 1=authored cast false, 2=background, 4=cutaway suppressed,
// 8=unauthored glass, 16=authored own cast true, 32=authored receive false.
const meshShd = new WeakMap<THREE.Mesh, number>();

const readShd = (ex: unknown, k1: string, k2: string): boolean | undefined => {
  for (const s of [ex, own(ex, 'xr')]) {
    const v = own(own(s, 'shadow'), k1);
    if (typeof v === 'boolean') return v;
    const w = own(s, k2);
    if (typeof w === 'boolean') return w;
  }
  return undefined;
};
const readCast = (ex: unknown): boolean | undefined => readShd(ex, 'cast', 'castShadow');
const readRecv = (ex: unknown): boolean | undefined => readShd(ex, 'receive', 'receiveShadow');

// Preserve `material.side` in the shadow pass so Three.js does not flip `FrontSide -> BackSide`
// (PR #571 eave contact) and apply hardware slope-scaled depth bias on directional shadow passes.
const syncShadowSide = (m: THREE.Mesh): void => {
  for (const mat of materialsOf(m)) {
    if (mat && mat.shadowSide == null) mat.shadowSide = mat.side ?? _T_FrontSide;
  }
  if (m.onBeforeShadow === _T_Object3D.prototype.onBeforeShadow) {
    m.onBeforeShadow = onDirBeforeSh;
    m.onAfterShadow = onDirAfterSh;
  }
};

const applyMeshCast = (m: THREE.Mesh, enabled: boolean, f: number): boolean => {
  meshShd.set(m, f);
  const next = enabled && !(f & 15);
  const ch = m.castShadow !== next;
  m.castShadow = next;
  if (next) syncShadowSide(m);
  return ch;
};

const getMeshShd = (m: THREE.Mesh, ex?: unknown): number => {
  let f = meshShd.get(m);
  if (f !== undefined) return f;
  const oc = readCast(m.userData) ?? readCast(ex);
  const orv = readRecv(m.userData) ?? readRecv(ex);
  return (oc === false ? 1 : 0) | (oc === true ? 16 : isGlassMesh(m) ? 8 : 0) | (orv === false ? 32 : 0);
};

const setupMeshShadow = (
  m: THREE.Mesh,
  // tslint:disable-next-line:no-any
  assocMap: any,
  // tslint:disable-next-line:no-any
  gltf: any,
  meshIdx: number,
  modelIdx: number,
  fallbackGltfMesh: number,
  enabled: boolean,
  bg: boolean,
  stopAt: THREE.Object3D,
  // tslint:disable-next-line:no-any
): [number, any] => {
  const a = assocMap?.get(m);
  const pa = m.parent ? assocMap?.get(m.parent) : undefined;
  const ni = a?.nodes ?? pa?.nodes;
  const gn = typeof ni === 'number' ? gltf?.nodes?.[ni] : null;
  const mi =
    a?.meshes ?? (a?.nodes == null ? pa?.meshes : undefined) ?? gn?.mesh;
  const gm = typeof mi === 'number' ? gltf?.meshes?.[mi] : null;
  const oc = readCast(gn?.extras) ?? readCast(m.userData) ?? readCast(gm?.extras);
  const orv = readRecv(gn?.extras) ?? readRecv(m.userData) ?? readRecv(gm?.extras);
  let ac: boolean | undefined;
  for (
    let cur = m.parent, d = 0;
    oc === undefined && cur && d++ < 64;
    cur = cur.parent
  ) {
    ac = readCast(cur.userData);
    if (ac !== undefined || cur === stopAt) break;
  }
  applyMeshCast(
    m,
    enabled,
    (oc === false || (oc === undefined && ac === false) ? 1 : 0) |
      (bg ? 2 : 0) |
      (oc === true ? 16 : isGlassMesh(m) ? 8 : 0) |
      (orv === false ? 32 : 0),
  );
  m.receiveShadow = enabled && orv !== false;
  const ud = m.userData;
  ud.__tlMeshIndex = meshIdx;
  ud.__tlModelIndex = modelIdx;
  ud.__tlGltfMesh = mi ?? fallbackGltfMesh;
  ud.__tlGltfPrim = a?.primitives ?? 0;
  return [ni ?? fallbackGltfMesh, gn];
};

const refreshVariantShd = (v: ThreeJsView): void => {
  // tslint:disable-next-line:no-any
  const self = v as any;
  const en = Boolean(self.renderer?.shadowMap?.enabled);
  let ch = false;
  for (const m of self.meshObjects ?? []) {
    const f = meshShd.get(m);
    if (f !== undefined && !(f & 16) && applyMeshCast(m, en, (f & ~8) | (isGlassMesh(m) ? 8 : 0))) {
      ch = true;
    }
    if (m.castShadow) syncShadowSide(m);
  }
  if (ch) self.invalidateShadowMap?.();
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
  public readonly three = THREE_RT;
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
  private lastWebGpuFrameId = -1;
  public readonly backendReadyPromise: Promise<void>;
  private backendReady = true;
  private contextLost = false;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  private modelRoot: THREE.Group;
  private backdropRoot: THREE.Group;
  private loader: GLTFLoader;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private defaultEnvTarget: THREE.WebGLRenderTarget | null = null;
  private legacyEnvTarget: THREE.WebGLRenderTarget | null = null;
  private customEnvTarget: THREE.WebGLRenderTarget | null = null;
  private hasCustomEnv = false;
  private customSkyboxTexture: THREE.Texture | null = null;
  private customSkyboxKey: string | null = null;
  private envPmremCache: BoundedLruCache<THREE.WebGLRenderTarget> | null =
    getSharedRegistry().resourceCacheHost?.createLru(
      4,
      4,
      (rt: THREE.WebGLRenderTarget) => { if (rt !== this.customEnvTarget) rt.dispose(); },
    ) ?? null;
  private skyboxTexCache: BoundedLruCache<THREE.Texture> | null =
    getSharedRegistry().resourceCacheHost?.createLru(
      4,
      64 * 1024 * 1024,
      (tx: THREE.Texture) => { if (tx !== this.customSkyboxTexture && tx !== this.scene?.environment) tx.dispose(); },
    ) ?? null;
  private envLoadSeq = 0;
  private skyboxLoadSeq = 0;
  private backdropLoadSeq = 0;
  private textureLoader = new THREE_RT.TextureLoader();
  public environmentSource: string | HTMLImageElement | ImageBitmap | null = null;
  public environmentTexture: THREE.Texture | null = null;
  public skyboxTexture: THREE.Texture | null = null;
  public xrSessionActive = false;
  /** Scene-space Y that the current XR session pins to the real surface. */
  public xrSurfaceY?: number;
  /** Active `XRWebGLLayer`, which `renderXRView` draws into. */
  public xrLayer: {
    framebuffer: WebGLFramebuffer | null;
    framebufferWidth: number;
    framebufferHeight: number;
  } | null = null;
  public followTarget: [number, number, number] | null = null;
  private followActive = false;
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
  private maxLocalShadowLights = DEFAULT_MAX_LOCAL_SHADOW_LIGHTS;
  private maxLocalShadowLightsOverride: number | null = null;
  private maxActiveLocalLightsOverride: number | null | undefined = undefined;
  /** Created from `registry.localLightPool` (`three-live/lighting`); `null` keeps authored lights. */
  private localLightPool: LocalLightPool | null = null;
  private localShadowLights: THREE.Light[] = [];
  private lastLocalShadowCamPos: [number, number, number] | null = null;
  private readonly localShadowTmpPos = new THREE_RT.Vector3();
  private lightingHostBound: LightingRuntimeHost | null = null;
  /** `lightmapShadows` host active when the current model was parsed (late-load detection). */
  private lmHost: unknown = null;
  // tslint:disable-next-line:no-any
  private lightingBridge: any = null;
  private viewerWaker: (() => void) | null = null;
  private envCacheClearer: (() => void) | null = null;
  private hasSceneLights = false;
  private timeOfDay: number | null = null;
  private timeOfDayRaw: string | number | null = null;
  private sunAzimuth = 145;
  private daylightLamps: DaylightLampsMode = 'auto';
  public moodBloomOverride?: {
    readonly enabled?: boolean;
    readonly strength?: number;
    readonly threshold?: number;
    readonly radius?: number;
  } | null;
  private skyCfg: Record<string, unknown> = {};
  private activeMoodRaw: string | number | MoodPresetInput | null = null;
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
  private planarMirrors: PlanarMirrorControllerLike | null = null;
  private loadedModelPlugins = new WeakSet<ThreeLivePlugin>();
  private modelReady = false;
  private inRender = false;
  private inUpdate = false;
  private inCapture = false;
  private captureHold = false;
  private capturePendingResize = false;
  private pendingPixelRatioSync = false;
  private hasRenderedFrame = false;
  private aoIntensityFactor = 1;
  private aoRampLastMs = -1;
  private mixer: THREE.AnimationMixer | null = null;
  private mixerFinishedHandler: ((ev: any) => void) | null = null;
  private mixerLoopCb: ((ev: any) => void) | null = null;
  private threeClips: THREE.AnimationClip[] = [];
  private pointerAnimPlayer: KhrAnimationPointerPlayer | null = null;
  private pointerAnimTimeSec = 0;
  /**
   * `GLBData.bin` of a `KHR_animation_pointer` asset awaiting a late
   * `three-live/animation` (the same buffer the caller already holds, not a
   * copy). `null` for assets without pointer channels, once hydrated, or after
   * `clearScene`.
   */
  private pointerAnimBin: ArrayBuffer | Uint8Array | null = null;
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
    }
  >();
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
  private raycaster = new THREE_RT.Raycaster();
  private vpMatrix = mat4Create();
  private tmpMat4 = new THREE_RT.Matrix4();
  private tmpMat4B = new THREE_RT.Matrix4();
  private tmpMat4C = new THREE_RT.Matrix4();
  private tmpColor = new THREE_RT.Color();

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
  /** Configured framing FOV (`<model-viewer>` `ModelScene.framedFoVDeg`, unadjusted). */
  private framedFovDeg = DEFAULT_FOV_DEG;
  private idealAspect = 1;
  // Bounding-sphere radius measured about the camera target at load
  // (`<model-viewer>` ModelScene.updateFraming()); `null` = `bounds.radius`.
  private framingRadius: number | null = null;
  private cameraFitFill: number | null = null;
  private cameraLensShift = 0;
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
  private backdropProcTextures = new Set<THREE.Texture>();
  private procHydrateDone = false;
  public deferredProceduralPromise: Promise<number> = Promise.resolve(0);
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
  private readonly checkShaderErrors: boolean;
  private cancelPendingCompile: (() => void) | null = null;
  private deferredRenderDuringCompile = false;
  private prewarmedGeneration = 0;
  private frameErrorWarned = false;
  private adaptiveQuality: AdaptiveQualityController | null =
    getSharedRegistry().adaptiveQualityHost?.create() ?? null;
  private qualityPreset: QualityPreset = DEFAULT_QUALITY_PRESET;
  private qualityPresetCfg: QualityPresetConfig = resolveQualityPresetConfig(DEFAULT_QUALITY_PRESET);
  private adaptiveSettleDebounceMs = ADAPTIVE_SETTLE_DEBOUNCE_MS;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastInteractiveMs = -Infinity;
  private currentRafDeltaMs = 0;
  private prevCamMatrix = new Float32Array(16);
  private hasPrevCam = false;
  private autoRotatedThisFrame = false;
  private hadAoEnabled = false;
  private hadAoFullRes = false;
  private hasObservedAoFull = false;
  private hadVisibleMirrors = false;
  private hadBloomRendered = false;
  private hasTransmissiveMesh = false;
  private dynamicDprScale = 1.0;
  private renderTimeEmaMs = 0;
  private renderedAtReducedDpr = false;
  private shBakes = 0;
  private shInvs = 0;
  private lastMirrors = 0;
  private lastDc = 0;
  private lastTris = 0;
  private lastActiveRafMs: number | null = null;
  private frameTimeEmaMs = 0;
  private lastRenderSubmitMs = 0;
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
  private exposureModeRaw: number | 'auto' = 1.0;
  private adaptiveExposureCfg: AdaptiveExposureConfig = {};
  private toneMappingMode: ToneMappingMode = 'neutral';
  private shadowIntensity = 0;
  private shadowSoftness = 1;
  private maxDpr = 2;
  private maxDprOverride: number | null = null;
  private textureAnisotropy = 8;
  private textureAnisotropyOverride: number | null = null;
  private _clearColor: [number, number, number, number] = [0, 0, 0, 0];
  private selectedMeshNames = new Set<string>();
  private variantName: string | null = null;
  // tslint:disable-next-line:no-any
  private gltfParser: any = null;
  private clippingPlane = new THREE_RT.Plane(new THREE_RT.Vector3(0, -1, 0), 0);
  private clippingActive = false;
  private readonly compressionLoaders = new CompressionLoaderManager();
  private readonly contactShadow = new StudioContactShadow();
  private postProcessing: PostProcessingControllerLike | null = null;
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
  private originalEmissives = new Map<THREE.Material, THREE.Color>();
  private selectedClonedMaterials?: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;

  // Bound event listeners
  private onPointerDownBound: (e: PointerEvent) => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerUpBound: (e: PointerEvent) => void;
  private onPointerCancelBound: (e: PointerEvent) => void;
  private onPointerLeaveBound: (e: PointerEvent) => void;
  private onWheelBound: (e: WheelEvent) => void;
  private hoverBr: MeshHoverBridge | null = null;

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

    if (opts.quality !== undefined) {
      this.qualityPreset = parseQualityPreset(opts.quality);
      this.qualityPresetCfg = resolveQualityPresetConfig(this.qualityPreset);
      this.adaptiveQuality?.setEnabled(this.qualityPresetCfg.adaptive);
    }
    const fin = Number.isFinite;
    if (typeof opts.maxDpr === 'number' && fin(opts.maxDpr) && opts.maxDpr > 0) this.maxDprOverride = Math.max(0.25, Math.min(4, opts.maxDpr));
    if (typeof opts.textureAnisotropy === 'number' && fin(opts.textureAnisotropy)) this.textureAnisotropyOverride = opts.textureAnisotropy;
    if (typeof opts.maxLocalShadowLights === 'number' && fin(opts.maxLocalShadowLights)) this.maxLocalShadowLightsOverride = clampMaxLocalShadowLights(opts.maxLocalShadowLights);
    if (opts.maxActiveLocalLights !== undefined) this.maxActiveLocalLightsOverride = clampMaxActiveLocalLights(opts.maxActiveLocalLights);
    const qc = this.qualityPresetCfg;
    this.maxDpr = this.maxDprOverride ?? qc.maxDpr ?? 2;
    this.textureAnisotropy = this.textureAnisotropyOverride ?? qc.textureAnisotropy ?? 8;
    this.maxLocalShadowLights = this.maxLocalShadowLightsOverride ?? qc.maxLocalShadowLights ?? DEFAULT_MAX_LOCAL_SHADOW_LIGHTS;
    this.adaptiveExposureCfg = {
      min: opts.exposureMin,
      max: opts.exposureMax,
      speed: opts.exposureSpeed,
    };
    const parsedExposure = parseExposureValue(opts.exposure, 1.0);
    this.exposureModeRaw = parsedExposure;
    this.exposure = parsedExposure === 'auto' ? 1.0 : parsedExposure;
    this.timeOfDayRaw = opts.timeOfDay ?? null;
    this.sunAzimuth = parseSunAzimuth(opts.sunAzimuth, 145);
    this.daylightLamps = parseDaylightLampsMode(opts.daylightLamps);
    const rawOpts = opts as unknown as Record<string, unknown>;
    this.skyCfg = {
      sky: rawOpts['sky'],
      clouds: rawOpts['clouds'],
      skyClouds: rawOpts['skyClouds'],
      iblNeutrality: rawOpts['iblNeutrality'],
      iblGroundLift: rawOpts['iblGroundLift'],
      solarLat: rawOpts['solarLat'],
      solarLatitude: rawOpts['solarLatitude'],
      solarLon: rawOpts['solarLon'],
      solarLongitude: rawOpts['solarLongitude'],
      solarDate: rawOpts['solarDate'],
      solarTz: rawOpts['solarTz'],
      solarTzOffset: rawOpts['solarTzOffset'],
      northYaw: rawOpts['northYaw'],
      fog: rawOpts['fog'],
      daylightControls: rawOpts['daylightControls'],
    };
    if (opts.mood !== undefined && opts.mood !== null) {
      this.activeMoodRaw = opts.mood as string | number | MoodPresetInput;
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
    this.framedFovDeg = opts.fieldOfView ?? DEFAULT_FOV_DEG;
    this.fovDeg = Math.max(1, Math.min(179, this.framedFovDeg));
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

    this.checkShaderErrors = opts.checkShaderErrors === true;
    // Initialize Three.js renderer via pluggable backend factory (WebGLRenderer
    // by default; WebGPURenderer with automatic WebGLBackend fallback in
    // `three-live/webgpu`).
    const bf =
      (opts as ViewOptions & {backendFactory?: ThreeRendererBackendFactory})
        .backendFactory ?? createThreeRendererBackend;
    const backendOpts: ThreeRendererBackendOptions = {};
    if (opts.antialias === false || (opts.antialias === undefined && this.qualityPreset === 'low')) {
      backendOpts.antialias = false;
    } else if (opts.antialias === true) {
      backendOpts.antialias = true;
    }
    if (opts.preserveDrawingBuffer !== undefined) {
      backendOpts.preserveDrawingBuffer = opts.preserveDrawingBuffer;
    }
    if (opts.checkShaderErrors !== undefined) {
      backendOpts.checkShaderErrors = opts.checkShaderErrors;
    }
    const backendHandle =
      backendOpts.antialias !== undefined ||
      opts.preserveDrawingBuffer !== undefined ||
      opts.checkShaderErrors !== undefined
        ? bf(canvas, true, backendOpts)
        : bf(canvas, true);
    this.renderer = backendHandle.renderer;
    this.backendType = backendHandle.backendType;
    this.isWebGPURenderer =
      HAS_WEBGPU &&
      Boolean(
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
      if (HAS_WEBGPU && anyR?.backend?.isWebGPUBackend) return null;
      const ctx = anyR?.getContext?.();
      return ctx && typeof ctx.createShader === 'function'
        ? (ctx as WebGL2RenderingContext)
        : null;
    };
    this.backendReady = !backendHandle.isAsync;
    this.gl = this.backendReady ? extractWebGLContext(this.renderer) : null;

    const configureRendererState = () => {
      applyShaderErrorChecking(this.renderer, this.checkShaderErrors);
      this.lastWebGpuFrameId = -1;
      this.renderer.outputColorSpace = THREE_RT.SRGBColorSpace;
      this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
      this.applyEffectiveExposure();
      this.renderer.shadowMap.enabled =
        this.shadowMapsMode !== 'off' &&
        (this.shadowMapsMode === 'pcf' ||
          this.shadowMapsMode === 'pcss' ||
          this.shadowIntensity > 0);
      // Use bleed-free depth PCF (Vogel-disk + IGN in r187+) across all modes,
      // scaling `shadow.radius` by mode instead of VSM (which bleeds distant
      // canopy shadows through closed doors/walls) or deprecated PCFSoftShadowMap.
      this.renderer.shadowMap.type = THREE_RT.PCFShadowMap;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.shadowMap.needsUpdate = true;
      this.renderer.localClippingEnabled = true;
      this.renderer.setClearColor(
        new THREE_RT.Color(
          this._clearColor[0],
          this._clearColor[1],
          this._clearColor[2],
        ),
        this._clearColor[3],
      );
      this.applyTransmissionScale(this.qualityPresetCfg.transmissionScale);
    };
    configureRendererState();

    this.backendReadyPromise = backendHandle.ready.then(() => {
      if (this.destroyed) return;
      if (backendHandle.renderer !== this.renderer) {
        this.renderer = backendHandle.renderer;
        configureRendererState();
      } else {
        applyShaderErrorChecking(this.renderer, this.checkShaderErrors);
      }
      const fellBack = HAS_WEBGPU && this.isWebGPURenderer && (backendHandle.fellBackFromWebGPU || (this.backendType === 'webgpu' && backendHandle.backendType === 'webgl2'));
      this.backendType = backendHandle.backendType;
      this.gl = extractWebGLContext(this.renderer);
      this.backendReady = true;
      if (fellBack) this.opts.onBackendFallback?.({from: 'webgpu', to: 'webgl2', reason: 'init-fallback'});
      // Observe GPUDevice.lost on native WebGPU backend (mirrors webglcontextlost).
      // tslint:disable-next-line:no-any
      const gpuDevice = (this.renderer as any)?.backend?.device;
      if (gpuDevice?.lost && typeof gpuDevice.lost.then === 'function') {
        gpuDevice.lost.then((info: {reason?: string; message?: string}) => {
          if (this.destroyed) return;
          // WebKit resolves `device.lost` with `reason: 'destroyed'` when the
          // GPU process is killed; intentional teardown already sets `this.destroyed`.
          this.flushPendingCompile();
          this.handleDeviceLost(info);
        });
      }
      if (backendHandle.isAsync) {
        this.initDefaultEnvironment();
        this.applyTextureAnisotropy();
        this.resize();
        this.invalidateShadowMap();
        if (this.modelReady) {
          this.prewarmShaders(
            this.glbLoadGeneration,
            (flushDirect) => {
              if (!this.running && flushDirect) this.render();
              else this.requestRender();
            },
            () => {},
          );
        } else {
          this.requestRender();
        }
      }
    }, (err) => {
      if (this.destroyed) return;
      if (HAS_WEBGPU && this.isWebGPURenderer && this.backendType === 'webgpu') {
        this.handleDeviceLost({
          reason: 'unknown',
          message: err instanceof Error ? err.message : String(err ?? ''),
        });
        return;
      }
      throw err;
    });
    this.pendingLoadPromise = this.backendReadyPromise;

    this.scene = new THREE_RT.Scene();
    const WebGPUClippingGroup =
      HAS_WEBGPU && this.isWebGPURenderer ? getSharedRegistry().webgpuClippingGroupCtor : undefined;
    if (typeof WebGPUClippingGroup === 'function') {
      const cg = new WebGPUClippingGroup();
      cg.enabled = false;
      cg.clipShadows = true;
      cg.clippingPlanes = [];
      this.modelRoot = cg;
    } else {
      this.modelRoot = new THREE_RT.Group();
    }
    this.modelRoot.name = '__three_live_model_root__';
    this.modelRoot.matrixAutoUpdate = false;
    this.scene.add(this.modelRoot);

    this.backdropRoot = new THREE_RT.Group();
    this.backdropRoot.name = '__three_live_backdrop__';
    this.scene.add(this.backdropRoot);

    this.camera = new THREE_RT.PerspectiveCamera(this.fovDeg, 1, 0.01, 1000);

    // Default studio lighting + PMREM neutral/legacy EnvironmentScene (matches
    // <model-viewer> PBR IBL). Once PMREM initializes, analytical fill lights
    // dial down to avoid double-lighting washout.
    this.studioLights = new THREE_RT.Group();
    this.studioHemiLight = new THREE_RT.HemisphereLight(0xffffff, 0x444444, 0.8);
    this.studioHemiLight.position.set(0, 10, 0);
    this.studioKeyLight = new THREE_RT.DirectionalLight(0xffffff, 1.8);
    this.studioKeyLight.position.set(4, 8, 6);
    this.studioKeyLight.castShadow = this.renderer.shadowMap.enabled;
    const initShadowFilter = resolveShadowFilterConfig(this.shadowMapsMode);
    this.studioKeyLight.shadow.mapSize.set(1024, 1024);
    this.studioKeyLight.shadow.bias = -0.0002;
    this.studioKeyLight.shadow.normalBias = 0.015;
    this.studioKeyLight.shadow.radius = initShadowFilter.radius;
    this.studioKeyLight.shadow.blurSamples = initShadowFilter.blurSamples;
    lockLightShadow(this.studioKeyLight, true);
    this.studioFillLight = new THREE_RT.DirectionalLight(0xdbeafe, 0.6);
    this.studioFillLight.position.set(-5, 3, -4);
    this.studioLights.add(
      this.studioHemiLight,
      this.studioKeyLight,
      this.studioKeyLight.target,
      this.studioFillLight,
    );
    this.scene.add(this.studioLights);

    // Activate procedural daylight / mood / adaptive-exposure immediately if
    // `lighting-runtime` is already registered (late loads bind automatically).
    this.ensureLightingRuntimeSynced();

    if (this.backendReady) {
      this.initDefaultEnvironment();
    }
    if (opts.environmentImage) {
      this.setEnvironmentImage(opts.environmentImage).catch(() => {});
    }

    // (`maxLocalShadowLights` was resolved above from the explicit override,
    // the `quality` preset, then the default; don't clobber the preset here.)
    this.loader = new GLTFLoader();
    // `MOZ_lightmap` + `extras.xr.lightMapMoods` hydrate only when the
    // `three-live/lighting` host is installed (bundled in full builds); a late
    // host re-hydrates loaded models from `hydrateLateInteractivity`.
    this.loader.register((parser: unknown) => {
      const lm = lmShadows();
      return lm ? lm.plugin(THREE_RT)(parser) : {name: '__tlLm'};
    });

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
    this.onPointerLeaveBound = () => getSharedRegistry().meshHover?.leave(this, this.hoverBridge());
    this.onWheelBound = (e) => this.handleWheel(e);

    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('pointerdown', this.onPointerDownBound);
      canvas.addEventListener('pointermove', this.onPointerMoveBound);
      canvas.addEventListener('pointerup', this.onPointerUpBound);
      canvas.addEventListener('pointercancel', this.onPointerCancelBound);
      canvas.addEventListener('pointerleave', this.onPointerLeaveBound);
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

    const reg = getSharedRegistry();
    if (!reg.liveViewerWakers) reg.liveViewerWakers = new Set();
    this.viewerWaker = () => {
      try {
        if (!this.inRender) {
          this.inRender = true;
          try {
            this.hydrateLateInteractivity();
          } finally {
            this.inRender = false;
          }
        }
      } finally {
        this.requestRender();
      }
    };
    reg.liveViewerWakers.add(this.viewerWaker);
    if (!reg.envCacheClearers) reg.envCacheClearers = new Set();
    this.envCacheClearer = () => this.clearEnvironmentCache();
    reg.envCacheClearers.add(this.envCacheClearer);

    if (opts.autoStart !== false) {
      this.start();
    }
  }

  public getGLContext(): WebGL2RenderingContext | null {
    if (HAS_WEBGPU && this.isWebGPURenderer) return this.gl;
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
    if (typeof THREE_LIVE_BUNDLED_HOSTS === 'undefined' || !THREE_LIVE_BUNDLED_HOSTS) {
      this.lmHost = lmShadows() ?? null;
    }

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
          const root = gltfResult.scene ?? new THREE_RT.Group();
          this.gltfRoot = root;
          this.applyModelTransform();
          this.modelRoot.add(root);
          this.applyTextureAnisotropy(root);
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
          // tslint:disable-next-line:no-any
          const entryByGroup = new Map<THREE.Object3D, any>();

          root.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const m = obj as THREE.Mesh;
              ensureInstancedBounds(m);
              const [gltfNodeIndex, gltfNode] = setupMeshShadow(
                m,
                associations,
                this.gltf,
                this.meshes.length,
                0,
                this.meshObjects.length,
                this.renderer.shadowMap.enabled,
                false,
                root,
              );
              const extras =
                gltfNode?.extras ??
                (m.userData && Object.keys(m.userData).length > 0
                  ? m.userData
                  : undefined);

              const posAttr = m.geometry?.getAttribute?.('position');
              const normAttr = m.geometry?.getAttribute?.('normal');
              const uvAttr = m.geometry?.getAttribute?.('uv');
              const indexAttr = m.geometry?.getIndex?.();

              const matAssoc = !Array.isArray(m.material)
                ? associations?.get(m.material)
                : undefined;
              const gltfMatIndex =
                typeof matAssoc?.materials === 'number'
                  ? matAssoc.materials
                  : (this.gltf?.meshes?.[m.userData.__tlGltfMesh]?.primitives?.[
                      m.userData.__tlGltfPrim
                    ]?.material ?? 0);

              this.meshObjects.push(m);
              this.trackTransmissive(m);
              const primitive = {
                materialIndex: gltfMatIndex,
                positions: decodeBufferAttributeToFloat32(posAttr),
                normals: decodeBufferAttributeToFloat32(normAttr),
                uvs: decodeBufferAttributeToFloat32(uvAttr),
                indices: decodeIndexAttribute(indexAttr),
              };

              // GLTFLoader splits a mesh with several primitives into one
              // THREE.Mesh each, under a group for the node. They are one object.
              const nodeObj = this.nodeObjects[gltfNodeIndex];
              const group =
                nodeObj && nodeObj !== m && m.parent === nodeObj ? nodeObj : null;
              const owner = group ? entryByGroup.get(group) : undefined;
              if (owner) {
                m.userData.__tlMeshIndex = this.meshes.indexOf(owner);
                owner.meshParts.push(m);
                owner.primitives.push(primitive);
                return;
              }

              const obj3d = group ?? m;
              const transform = new Float32Array(
                this.tmpMat4B.copy(invRoot).multiply(obj3d.matrixWorld).elements,
              );
              const normalMatrix = new Float32Array(9);
              mat3NormalFromMat4(normalMatrix, transform);
              const entry = {
                name: obj3d.name || gltfNode?.name || `mesh_${this.meshes.length}`,
                nodeIndex: gltfNodeIndex,
                visible: obj3d.visible,
                object3d: obj3d,
                ...(group ? {meshParts: [m]} : {}),
                transform,
                normalMatrix,
                extras,
                userData: group ? {...m.userData, ...group.userData} : m.userData,
                primitives: [primitive],
                _lastTransform: new Float32Array(transform),
              };
              if (group) entryByGroup.set(group, entry);
              this.meshes.push(entry);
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
          this.invalidateShadowMap();

          const oldFramed = this.adjustFovDeg(this.framedFovDeg);
          const oldMax = this.getEffectiveMaxFovDeg();
          this.computeSceneFraming(associations, true);
          this.rescaleFovForFraming(oldFramed, oldMax);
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

          // KHR_animation_pointer runtime evaluator (material, visibility, light
          // tracks): opt-in via `three-live/animation` (bundled in full builds);
          // the BIN is kept only for pointer assets so a late plugin can hydrate.
          this.pointerAnimPlayer = null;
          this.pointerAnimTimeSec = 0;
          this.pointerAnimBin =
            (typeof THREE_LIVE_BUNDLED_HOSTS !== 'undefined' && THREE_LIVE_BUNDLED_HOSTS) ||
            (this.gltf?.animations as Array<{channels?: Array<{target?: {path?: string}}>}> | undefined)
              ?.some((an) => an?.channels?.some?.((c) => c?.target?.path === 'pointer'))
              ? glbData.bin
              : null;
          this.initPointerAnim(associations);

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
          this.collectSceneLights(root);
          this.ensureLightingRuntimeSynced(true)?.onLoadModel(this, root, HOST_THREE);
          if (!this.planarMirrors) {
            this.planarMirrors =
              getSharedRegistry().createPlanarMirrorController?.(HOST_THREE) ?? null;
          }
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
          this.registerLightMapTextures(root);
          this.applyLightMapMoods();
          this.updateLocalShadowLights(true);

          this.modelReady = true;
          for (const plugin of getRegisteredPlugins()) {
            if (!this.loadedModelPlugins.has(plugin)) {
              this.loadedModelPlugins.add(plugin);
              plugin.onLoadModel?.(this, this.gltf);
            }
            plugin.onSceneLoaded?.(this);
          }
          this.applyDefaultEnvBalance(this.envDielec, this.dlEnvScale);

          if (!this.destroyed) {
            this.rebuildSceneModel();
            if (this.variantName) {
              this.selectVariant(this.variantName);
            }
            this.prewarmShaders(
              generation,
              () => {
                this.render();
                this.kickDeferredProcedural();
                this.requestRender();
              },
              resolve,
            );
            return;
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
        const root = gltfResult.scene ?? new THREE_RT.Group();
        if (offset) {
          root.position.set(offset[0], offset[1], offset[2]);
        }
        this.backdropRoot.add(root);
        this.applyTextureAnisotropy(root);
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
        chainProc(this, [this.procHydrate('b', root, glbData.gltf, this.backdropProcTextures)]);
      })
      .catch(() => {});
  }

  private clearBackdrop(): void {
    this.procAbort('b');
    for (const t of this.backdropProcTextures) {
      try {
        t.dispose?.();
      } catch {}
    }
    this.backdropProcTextures.clear();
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
    const lm = lmShadows();
    root.traverse((o) => {
      const mats = (o as THREE.Mesh).material;
      for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) {
        for (const v of Object.values(m as unknown as Record<string, unknown>)) {
          if ((v as THREE.Texture | null)?.isTexture) textures.add(v as THREE.Texture);
        }
        lm?.each(m, (t) => textures.add(t));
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
      for (const mat of materialsOf(mesh)) mat?.dispose();
    });
  }

  private flushPendingCompile(): void {
    const cancel = this.cancelPendingCompile;
    if (cancel) {
      this.cancelPendingCompile = null;
      cancel();
    }
  }

  /**
   * Pre-warms WebGL2 (`KHR_parallel_shader_compile`) / WebGPU shader pipelines
   * via `renderer.compileAsync(scene, camera)` after daylight, IBL, variant,
   * and local light pool state are bound. While pending, `render()` / `stepFrame()`
   * defer so rAF cannot stall on half-compiled shaders. Falls back synchronously
   * to `onReady()` when unavailable or on error, and resolves immediately if
   * superseded by `clearScene()` / `dispose()` / context loss.
   */
  private prewarmShaders(
    generation: number,
    onReady: (flushDirect: boolean) => void,
    onDone: () => void,
  ): void {
    this.flushPendingCompile();
    // tslint:disable-next-line:no-any Three.js WebGLRenderer & WebGPURenderer expose compileAsync.
    const r = this.renderer as any;
    const isLost = () => this.isContextLost?.() === true;
    const done = (ready: boolean, flushDirect = false) => {
      try {
        if (ready && !this.destroyed && generation === this.glbLoadGeneration) {
          onReady(flushDirect);
        }
      } finally {
        onDone();
      }
    };
    const canCompile =
      this.prewarmedGeneration !== generation &&
      this.backendReady &&
      !isLost() &&
      typeof r?.compileAsync === 'function' &&
      (!HAS_WEBGPU ||
        !this.isWebGPURenderer ||
        (r.initialized !== false && r._initialized !== false));
    if (!canCompile) {
      done(!isLost());
      return;
    }
    this.prewarmedGeneration = generation;
    const canvas = this.canvas;
    const hasEvt =
      typeof canvas?.addEventListener === 'function' &&
      typeof canvas?.removeEventListener === 'function';
    let lostDuringCall = false;
    const onPreLost = () => {
      lostDuringCall = true;
    };
    if (hasEvt) canvas.addEventListener('webglcontextlost', onPreLost, {once: true});
    let ret: unknown;
    // tslint:disable-next-line:no-any Thenable hook checked inside try/catch.
    let thenFn: any = null;
    try {
      if (this.camera) this.updateCameraTransform?.();
      const renderCam: THREE.Camera =
        this.cameraProjection === 'orthographic' && this.orthoCamera
          ? this.orthoCamera
          : this.camera;
      renderCam?.updateMatrixWorld?.();
      if (this.localLightPool?.isActive) {
        this.localLightPool.update(renderCam, true);
      }
      ret = r.compileAsync(this.scene, renderCam);
      if (ret && (typeof ret === 'object' || typeof ret === 'function')) {
        // tslint:disable-next-line:no-any
        const tf = (ret as any).then;
        if (typeof tf === 'function') thenFn = tf;
      }
    } catch {
      if (hasEvt) canvas.removeEventListener('webglcontextlost', onPreLost);
      done(!lostDuringCall && !isLost());
      return;
    }
    if (hasEvt) canvas.removeEventListener('webglcontextlost', onPreLost);
    if (this.destroyed || lostDuringCall || isLost() || generation !== this.glbLoadGeneration) {
      if (thenFn) {
        try {
          thenFn.call(ret, () => {}, () => {});
        } catch {}
      }
      done(false);
      return;
    }
    if (thenFn) {
      let settled = false;
      const finish = (cancelled: boolean) => {
        if (settled) return;
        settled = true;
        if (this.cancelPendingCompile === cancel) this.cancelPendingCompile = null;
        const flushDirect = this.deferredRenderDuringCompile;
        this.deferredRenderDuringCompile = false;
        if (hasEvt) canvas.removeEventListener('webglcontextlost', cancel);
        const ok = !cancelled && !isLost();
        if (!ok && this.renderDirty && !this.destroyed && !isLost()) {
          this.requestRender();
        }
        done(ok, flushDirect);
      };
      const cancel = () => finish(true);
      this.deferredRenderDuringCompile = false;
      this.cancelPendingCompile = cancel;
      if (hasEvt) canvas.addEventListener('webglcontextlost', cancel, {once: true});
      try {
        thenFn.call(
          ret,
          () => finish(false),
          () => finish(false),
        );
      } catch {
        finish(false);
      }
      return;
    }
    done(true);
  }

  public clearScene(): void {
    // Cancels any in-flight model parse or async shader pre-warm so it can't land after the clear.
    this.glbLoadGeneration++;
    this.flushPendingCompile();
    this.procAbort('m');
    this.procAbort('e');
    this.procHydrateDone = false;
    this.deferredProceduralPromise = Promise.resolve(0);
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
    getSharedRegistry().sectionCapRenderer?.(this, null, null);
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
    this.pointerAnimPlayer = null;
    this.pointerAnimTimeSec = 0;
    this.pointerAnimBin = null;
    this.syncOrder = [];
    this.lastNodeWorldMatrices = [];
    this.meshes = [];
    this.renderSphere = null;
    this.worldMatrices = [];
    this.initialNodeTransforms = [];
    this.clearSelectionHighlights();
    this.originalEmissiveIntensities.clear();
    (this.lightingHostBound ?? getSharedRegistry().lightingRuntimeHost)?.onClearScene(this);
    this.activeMoodExposure = null;
    this.moodBloomOverride = undefined;
    this.localLightPool?.dispose();
    this.sceneLightEntries = [];
    this.localShadowLights = [];
    this.lastLocalShadowCamPos = null;
    this.selfTaggedFixtureEntries = [];
    this.clampedAnims?.clear();
    this.planarMirrors?.dispose();
    this.lastMirrors = 0;
    this.lastDc = 0;
    this.lastTris = 0;
    this.hasPrevCam = false;
    this.autoRotatedThisFrame = false;
    this.hasTransmissiveMesh = false;
    this.currentRafDeltaMs = 0;
    this.clearAdaptiveSettleTimer?.();
    this.clearAdaptiveEffectLatches?.();
    const prevAqDpr = this.dynamicDprScale ?? 1.0;
    const prevAqMs = this.currentPacingFrameMs?.() ?? 0;
    this.aoIntensityFactor = 1;
    this.aoRampLastMs = -1;
    const aqReset = this.adaptiveQuality?.resetToFull(false);
    this.dynamicDprScale = 1.0;
    this.renderTimeEmaMs = 0;
    this.renderedAtReducedDpr = false;
    this.applyTransmissionScale?.(1.0);
    if (!this.destroyed && aqReset) {
      const dprChanged = aqReset.dprChanged || Math.abs(1.0 - prevAqDpr) > 1e-4;
      if (dprChanged) this.deferPixelRatioSync();
      else if (aqReset.changed) this.emitRenderScale();
      if (aqReset.changed || dprChanged) {
        this.emitQualityChange(aqReset, false, 'scene-clear', prevAqMs);
      }
    }
    this.hasSceneLights = false;
    this.selectedMeshNames.clear();
    this.contactShadow.invalidate();
    this.postProcessing?.clearScene();

    getSharedRegistry().syntheticMeshHost?.clear(this);

    this.gltfRoot = null;
    for (let i = this.modelRoot.children.length - 1; i >= 0; i--) {
      const child = this.modelRoot.children[i];
      if (child.name === '__three_live_synthetic_local__') continue;
      this.modelRoot.remove(child);
      this.disposeObjectSubtree(child);
    }

    this.modelReady = false;
    this.loadedModelPlugins = new WeakSet();
    for (const plugin of getRegisteredPlugins()) {
      plugin.onClearScene?.(this);
    }
  }

  public whenTexturesReady(timeoutMs?: number): Promise<void> {
    const ready = this.pendingLoadPromise
      .then(() => this.deferredProceduralPromise)
      .then(() => {});
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
      return ready;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, timeoutMs));
    });
    return Promise.race([ready, timeout]).then(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  public mapStereoPickX(canvasX: number, fullW: number): number {
    return getSharedRegistry().stereoViewHost?.mapPickX(this, canvasX, fullW) ?? canvasX;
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
    getSharedRegistry().xrViewHost?.setEnvironmentSH(this, shCoeffs, HOST_THREE);
  }

  private measureCssRect(): {width: number; height: number} | null {
    const cr = this.container?.getBoundingClientRect?.();
    if (cr && cr.width > 0 && cr.height > 0) return cr;
    const vr = this.canvas?.getBoundingClientRect?.();
    return vr && vr.width > 0 && vr.height > 0 ? vr : null;
  }

  public resize(): void {
    if (this.inCapture) {
      this.capturePendingResize = true;
      return;
    }
    const rect = this.measureCssRect() ?? {
      width: this.canvas.width || 300,
      height: this.canvas.height || 150,
    };
    const w = Math.max(1, Math.round(rect.width || this.canvas.clientWidth || this.canvas.width || 300));
    const h = Math.max(1, Math.round(rect.height || this.canvas.clientHeight || this.canvas.height || 150));
    this.lastCssWidth = w;
    this.lastCssHeight = h;
    if (this.hasRenderedFrame && !this.inCapture && this.backendReady !== false) {
      this.deferPixelRatioSync();
    } else {
      this.syncPixelRatio(w, h);
    }
    const oldFramed = this.adjustFovDeg(this.framedFovDeg);
    const oldMax = this.getEffectiveMaxFovDeg();
    this.camera.aspect = w / h;
    this.rescaleFovForFraming(oldFramed, oldMax);
    this.camera.fov = this.fovDeg;
    this.applyCameraLensShift?.();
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

  private getBaseDpr(): number {
    return Math.min(
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1,
      this.maxDpr ?? 2,
    );
  }

  /** Effective device pixel ratio capped by `maxDpr` and adaptive DPR scaling. */
  public getEffectiveDpr(): number {
    const baseDpr = this.getBaseDpr();
    const scale = this.inCapture ? 1.0 : (this.dynamicDprScale ?? 1.0);
    return Math.max(0.5, Math.min(baseDpr, baseDpr * scale));
  }

  /**
   * Effective `<model-viewer>` `minimumRenderScale`: the adaptive controller
   * steps DPR down to `0.5`, so values below `0.5` act as `0.5`.
   */
  private minRenderScale(): number {
    const v = getSharedRegistry().minimumRenderScale;
    return typeof v === 'number' && Number.isFinite(v)
      ? Math.max(0.5, Math.min(1, v))
      : 0.5;
  }

  private currentPacingFrameMs(fallback = 0): number {
    return this.frameTimeEmaMs > 0
      ? this.frameTimeEmaMs
      : fallback > 0
        ? fallback
        : this.renderTimeEmaMs;
  }

  private aqCtrl(): AdaptiveQualityController | null {
    return (this.adaptiveQuality ??=
      BUNDLED_HOSTS
        ? getSharedRegistry().adaptiveQualityHost!.create()
        : getSharedRegistry().adaptiveQualityHost?.create() ?? null);
  }

  private emitRenderScale(
    w = this.lastCssWidth,
    h = this.lastCssHeight,
    dpr = this.getEffectiveDpr(),
  ): void {
    const tier = this.adaptiveQuality?.tier ?? 0;
    const key = `${dpr}|${tier}`;
    if (!this.opts?.onRenderScale || key === this.lastRenderScaleKey) return;
    this.lastRenderScaleKey = key;
    const reportedDpr =
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1;
    const base = Math.min(reportedDpr, this.maxDpr);
    const frameMs = this.currentPacingFrameMs();
    this.opts.onRenderScale({
      reportedDpr,
      renderedDpr: dpr,
      minimumDpr: Math.min(base, Math.max(0.5, base * this.minRenderScale())),
      pixelWidth: Math.ceil(w * dpr),
      pixelHeight: Math.ceil(h * dpr),
      reason: this.dynamicDprScale < 1 || tier > 0 ? 'GPU throttling' : '',
      qualityTier: tier,
      frameMs,
      fps: frameMs > 0 ? 1e3 / frameMs : 0,
    });
  }

  private emitQualityChange(
    res: AdaptiveQualityStepResult,
    settled: boolean,
    reasonOverride?: string,
    frameMsOverride?: number,
    prevDprScale = res.state.dprScale,
  ): void {
    if (!this.opts?.onQualityChange) return;
    const frameMs = frameMsOverride ?? this.currentPacingFrameMs(res.emaMs);
    const downgraded =
      res.state.tier > res.previousTier ||
      (!res.changed && res.dprChanged && res.state.dprScale < prevDprScale - 1e-4);
    const reason =
      reasonOverride ??
      (settled
        ? 'idle-settle'
        : !this.aqCtrl()?.enabled
          ? 'disabled'
          : downgraded
            ? 'gpu-throttling'
            : 'gpu-recovery');
    this.opts.onQualityChange({
      ...res.state,
      previousTier: res.previousTier,
      frameMs,
      fps: frameMs > 0 ? 1e3 / frameMs : 0,
      settled,
      preset: this.qualityPreset ?? DEFAULT_QUALITY_PRESET,
      reason,
    });
  }

  private applyTransmissionScale(scale: number): void {
    if (HAS_WEBGPU && this.isWebGPURenderer) return;
    const eff = this.inCapture
      ? 1.0
      : Math.min(this.qualityPresetCfg?.transmissionScale ?? 1.0, scale);
    const r = this.renderer as {transmissionResolutionScale?: number} | null;
    if (
      r &&
      typeof r.transmissionResolutionScale === 'number' &&
      r.transmissionResolutionScale !== eff
    ) {
      r.transmissionResolutionScale = eff;
    }
  }

  private trackTransmissive(m: THREE.Mesh): void {
    if (this.hasTransmissiveMesh) return;
    for (const mt of materialsOf(m)) {
      const tx = (mt as {transmission?: number} | null)?.transmission;
      if (typeof tx === 'number' && tx > 0.01) {
        this.hasTransmissiveMesh = true;
        return;
      }
    }
  }

  private clearAdaptiveEffectLatches(): void {
    this.hadAoEnabled = false;
    this.hadAoFullRes = false;
    this.hasObservedAoFull = false;
    this.hadVisibleMirrors = false;
    this.hadBloomRendered = false;
  }

  private isAdaptiveDegraded(): boolean {
    return (
      Boolean(this.renderedAtReducedDpr) ||
      (this.adaptiveQuality?.tier ?? 0) > 0 ||
      (this.dynamicDprScale ?? 1) < 1
    );
  }

  private clearAdaptiveSettleTimer(): void {
    if (this.settleTimer != null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  private armAdaptiveSettleTimer(): void {
    if (
      this.settleTimer != null ||
      this.destroyed ||
      this.paused ||
      typeof setTimeout === 'undefined'
    ) {
      return;
    }
    const delay = this.adaptiveSettleDebounceMs ?? ADAPTIVE_SETTLE_DEBOUNCE_MS;
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (this.destroyed || this.paused) return;
      if (this.inCapture) {
        this.armAdaptiveSettleTimer();
        return;
      }
      if (this.isCurrentlyInteracting()) {
        if (this.rafId === null) this.armAdaptiveSettleTimer();
        return;
      }
      this.settleAdaptiveQuality();
    }, Math.max(0, delay));
  }

  private settleAdaptiveQuality(): boolean {
    this.clearAdaptiveSettleTimer();
    const ctrl = this.aqCtrl();
    if (!ctrl) return false;
    const prevDpr = this.dynamicDprScale ?? 1.0;
    if (!this.renderedAtReducedDpr && ctrl.tier === 0 && prevDpr >= 1) {
      return false;
    }
    const prevMs = this.currentPacingFrameMs(ctrl.emaMs);
    const res = ctrl.resetToFull(true);
    this.dynamicDprScale = 1.0;
    this.renderTimeEmaMs = 0;
    this.renderedAtReducedDpr = false;
    this.clearAdaptiveEffectLatches();
    this.applyTransmissionScale(1.0);
    if (res.previousTier > 0) this.planarMirrors?.invalidate?.();
    const dprChanged = res.dprChanged || Math.abs(1.0 - prevDpr) > 1e-4;
    if (dprChanged) {
      this.deferPixelRatioSync();
    } else if (res.changed) {
      this.emitRenderScale();
    }
    if (res.changed || dprChanged) {
      this.emitQualityChange(res, true, 'idle-settle', prevMs, prevDpr);
    }
    if (!this.destroyed && !this.paused) {
      this.requestRender();
    }
    return true;
  }

  /**
   * Flushes a pending crisp Tier 0 settle if idle (and, when `nowMs` is given,
   * once `adaptiveSettleDebounceMs` has elapsed since the last interactive frame).
   */
  public flushAdaptiveSettle(nowMs?: number): boolean {
    if (this.destroyed || this.paused || this.inCapture || this.isCurrentlyInteracting()) {
      return false;
    }
    const debounce = this.adaptiveSettleDebounceMs ?? ADAPTIVE_SETTLE_DEBOUNCE_MS;
    if (
      nowMs !== undefined &&
      Number.isFinite(this.lastInteractiveMs) &&
      nowMs - this.lastInteractiveMs < debounce
    ) {
      return false;
    }
    return this.settleAdaptiveQuality();
  }

  /** Returns the effective adaptive quality state (forced to Tier 0 while capturing). */
  public getAdaptiveQualityState(): AdaptiveQualityState {
    return this.inCapture || !this.adaptiveQuality
      ? {...FULL_QUALITY_STATE}
      : this.adaptiveQuality.getState();
  }

  /** Enables or disables automatic adaptive quality degradation (disabling restores Tier 0). */
  public setAdaptiveQualityEnabled(enabled: boolean): void {
    const ctrl = this.aqCtrl();
    if (!ctrl) return;
    const prevDpr = this.dynamicDprScale ?? 1.0;
    const prevMs = this.currentPacingFrameMs(ctrl.emaMs);
    const res = ctrl.setEnabled(enabled);
    if (!ctrl.enabled) {
      this.clearAdaptiveSettleTimer();
      this.clearAdaptiveEffectLatches();
      this.dynamicDprScale = 1.0;
      this.renderTimeEmaMs = 0;
      this.renderedAtReducedDpr = false;
      this.applyTransmissionScale(1.0);
      if (res.previousTier > 0) this.planarMirrors?.invalidate?.();
      const dprChanged = res.dprChanged || Math.abs(1.0 - prevDpr) > 1e-4;
      if (dprChanged) this.deferPixelRatioSync();
      else if (res.changed) this.emitRenderScale();
      if (res.changed || dprChanged) {
        this.emitQualityChange(res, false, 'disabled', prevMs, prevDpr);
        if (!this.destroyed && !this.paused) this.requestRender();
      }
    }
  }

  /** Returns `true` when the adaptive quality ladder is enabled. */
  public isAdaptiveQualityEnabled(): boolean {
    return this.adaptiveQuality?.enabled ?? false;
  }

  /** Returns the active declarative `quality` preset name. */
  public getQualityPreset(): QualityPreset {
    return this.qualityPreset ?? DEFAULT_QUALITY_PRESET;
  }

  /** Returns the resolved configuration table for the active `quality` preset. */
  public getQualityPresetConfig(): QualityPresetConfig {
    return this.qualityPresetCfg ?? resolveQualityPresetConfig(this.qualityPreset);
  }

  /** Sets the declarative `quality` preset (`auto|low|medium|high|ultra`); explicit overrides still win. */
  public setQualityPreset(preset: QualityPreset | string | null | undefined): void {
    const next = parseQualityPreset(preset);
    const prev = this.getQualityPreset();
    const cfg = (this.qualityPresetCfg = resolveQualityPresetConfig(next));
    this.qualityPreset = next;
    if (next === prev) return;
    const dprCh = (this.maxDprOverride ?? cfg.maxDpr ?? 2) !== this.maxDpr;
    const aniso = this.textureAnisotropyOverride ?? cfg.textureAnisotropy ?? 8;
    const sh = this.maxLocalShadowLightsOverride ?? cfg.maxLocalShadowLights ?? DEFAULT_MAX_LOCAL_SHADOW_LIGHTS;
    this.maxDpr = this.maxDprOverride ?? cfg.maxDpr ?? 2;
    if (aniso !== this.textureAnisotropy) { this.textureAnisotropy = aniso; this.applyTextureAnisotropy?.(); }
    this.reapplyShadowMapSizes?.(false);
    if (sh !== this.maxLocalShadowLights) { this.maxLocalShadowLights = sh; this.updateLocalShadowLights?.(true); }
    this.syncLocalLightPool?.();
    const ctrl = this.aqCtrl();
    const prevDyn = this.dynamicDprScale ?? 1;
    const prevMs = BUNDLED_HOSTS || ctrl ? (this.currentPacingFrameMs?.(ctrl!.emaMs) ?? 0) : 0;
    const res = BUNDLED_HOSTS || ctrl
      ? (cfg.adaptive ? (ctrl!.setEnabled(true), ctrl!.resetToFull(false)) : ctrl!.setEnabled(false))
      : {changed: false, dprChanged: false, previousTier: 0 as AdaptiveQualityTier, state: {...FULL_QUALITY_STATE}, emaMs: 0, settled: false};
    this.clearAdaptiveSettleTimer?.();
    this.dynamicDprScale = 1;
    this.renderTimeEmaMs = 0;
    this.renderedAtReducedDpr = false;
    this.clearAdaptiveEffectLatches?.();
    this.applyTransmissionScale?.(res.state.transmissionScale);
    this.planarMirrors?.invalidate?.();
    if (dprCh || res.dprChanged || Math.abs((this.dynamicDprScale ?? 1) - prevDyn) > 1e-4) {
      (this.resize ?? this.deferPixelRatioSync)?.call(this);
    } else if (res.changed) this.emitRenderScale?.();
    this.emitQualityChange(res, false, 'preset-change', prevMs, prevDyn);
    if (!this.destroyed && !this.paused) this.requestRender?.();
  }

  /** Sets the max active non-shadow local lights (`undefined` = inherit preset, `null` = unlimited, `0..128`). */
  public setMaxActiveLocalLights(cap: number | null | undefined): void {
    const prev = this.getMaxActiveLocalLights();
    this.maxActiveLocalLightsOverride = cap === undefined ? undefined : clampMaxActiveLocalLights(cap);
    if (this.getMaxActiveLocalLights() !== prev) {
      this.syncLocalLightPool?.();
      if (!this.destroyed && !this.paused) this.requestRender?.();
    }
  }

  /** Returns the effective active non-shadow local light cap (`null` = unlimited). */
  public getMaxActiveLocalLights(): number | null {
    return this.maxActiveLocalLightsOverride !== undefined
      ? this.maxActiveLocalLightsOverride
      : this.getQualityPresetConfig().maxActiveLocalLights;
  }

  private syncLocalLightPool(): void {
    if (!this.scene) return;
    const ls: THREE.Light[] = (this.sceneLightEntries ?? []).map((e) => e.light);
    // tslint:disable-next-line:no-any
    this.modelRoot?.traverse?.((o: any) => { if (o?.isLight) ls.push(o); });
    const host = getSharedRegistry().localLightPool;
    if (!this.localLightPool && !host) return;
    const pool = (this.localLightPool ??= host!.create(HOST_THREE));
    pool.configure(this.scene, ls, this.getMaxActiveLocalLights());
    if (pool.isActive && this.camera) pool.update(this.camera);
  }

  private getEffectiveAoQuality(): QualityPresetAoQuality {
    const q = this.container?.getAttribute?.('ambient-occlusion-quality')?.trim().toLowerCase();
    return q === 'low' || q === 'medium' || q === 'high' ? q : (this.getQualityPresetConfig().aoQuality ?? 'medium');
  }

  private refreshWebGpuNodeFrame(pool: LocalLightPool | null | undefined): void {
    if (!HAS_WEBGPU || !pool?.consumeDirty?.() || pool.usesPerRenderNodes) return;
    // tslint:disable-next-line:no-any Three.js WebGPURenderer internal node frame
    const r = this.renderer as any;
    if (!this.isWebGPURenderer && !r?.isWebGPURenderer) return;
    const nf = r?._nodes?.nodeFrame;
    if (!nf) return;
    if (typeof nf.frameId === 'number') nf.frameId++;
    else if (typeof nf.update === 'function') nf.update();
    if (r.info && typeof nf.frameId === 'number') r.info.frame = nf.frameId;
  }

  private resolveMirrorRenderOpts(
    aq: AdaptiveQualityState,
    isStereoXR: boolean,
    onMirrorPoolUpdate?: () => void,
  ): PlanarMirrorRenderOptions | undefined {
    const pc = this.getQualityPresetConfig();
    const thr = aq.mirrorMode === 'throttle' && !isStereoXR;
    const pool = this.localLightPool?.isActive ? this.localLightPool : null;
    const out: Record<string, unknown> = thr ? {...THROTTLED_MIRROR_OPTS} : {};
    if (!thr && pc.mirrorMaxBounces !== null) out.maxBouncesCap = pc.mirrorMaxBounces;
    if (pc.mirrorResolutionScale < 1) out.resolutionScale = pc.mirrorResolutionScale;
    if (pc.mirrorMaxSamples !== null) out.maxSamples = pc.mirrorMaxSamples;
    if (pool) {
      out.onBeforeRenderCamera = (c: THREE.Camera) => {
        onMirrorPoolUpdate?.();
        pool.update(c, false);
        this.refreshWebGpuNodeFrame(pool);
      };
    }
    return Object.keys(out).length ? (out as PlanarMirrorRenderOptions) : undefined;
  }

  private isBloomLikelyActive(): boolean {
    if (this.xrSessionActive || this.stereoSBS || Boolean(vPr5(this).ec)) return false;
    if (
      !this.hadBloomRendered &&
      !this.postProcessing &&
      !getSharedRegistry().createPostProcessingController
    ) {
      return false;
    }
    // Match resolveViewerBloom() precedence: explicit host attr > preset disable > moodBloomOverride > active bloom.
    const raw = this.container?.getAttribute?.('bloom');
    let hostPositive = false;
    if (raw != null) {
      const t = raw.trim().toLowerCase();
      if (t === 'false' || t === '0' || t === 'none') return false;
      const v = t === '' || t === 'true' ? 0.35 : Number(t);
      if (!Number.isFinite(v) || v <= 0) return false;
      hostPositive = true;
    } else if (this.getQualityPresetConfig?.().bloom === false) {
      return false;
    }
    const ov = this.moodBloomOverride;
    if (ov !== undefined) {
      return Boolean(ov && ov.enabled !== false && (ov.strength ?? 0.35) > 0);
    }
    return this.hadBloomRendered || Boolean(this.postProcessing?.activeBloom) || hostPositive;
  }

  private getAdaptiveEffectHints(): AdaptiveEffectHints {
    const reg = getSharedRegistry();
    const stereo = Boolean(this.xrSessionActive || this.stereoSBS);
    let aoOn = false;
    let aoFullRes = false;
    if (!stereo) {
      if (this.hasObservedAoFull) {
        aoOn = this.hadAoEnabled;
        aoFullRes = this.hadAoFullRes;
      } else {
        const aoRaw = this.container?.getAttribute?.('ambient-occlusion');
        const aoMode = aoRaw != null ? aoRaw.trim().toLowerCase() : 'off';
        const aoIntRaw = this.container?.getAttribute?.('ambient-occlusion-intensity');
        const aoInt = aoIntRaw != null && aoIntRaw.trim() !== '' ? Number(aoIntRaw) : 1;
        let autoOk = false;
        if (aoMode === 'auto') {
          try {
            autoOk = !(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
          } catch {
            autoOk = true;
          }
        }
        const effAoQ = this.getEffectiveAoQuality?.() ?? 'medium';
        const aoAttrOn =
          Boolean(reg.screenSpaceAO) &&
          effAoQ !== 'off' &&
          aoRaw != null &&
          (aoMode === '' || aoMode === 'gtao' || autoOk) &&
          (!Number.isFinite(aoInt) || aoInt > 0);
        aoOn = this.hadAoEnabled || aoAttrOn;
        aoFullRes = this.hadAoFullRes || (aoOn && effAoQ === 'high');
      }
    }
    const hasMirrors =
      !stereo &&
      !this.renderer?.xr?.isPresenting &&
      (this.lastMirrors > 0 || this.hadVisibleMirrors);
    const hasBloom = this.isBloomLikelyActive();
    const hasAe = Boolean(reg.lightingRuntimeHost?.isAdaptiveExposureEnabled(this));
    const hasTx =
      (!HAS_WEBGPU || !this.isWebGPURenderer) &&
      this.hasTransmissiveMesh &&
      typeof (this.renderer as {transmissionResolutionScale?: number} | null)
        ?.transmissionResolutionScale === 'number';
    return {
      hasThrottleable: aoFullRes || hasMirrors || hasAe || hasTx,
      hasSkippable: aoOn || hasMirrors || hasBloom,
    };
  }

  private consumeCameraMoved(): boolean {
    const cam =
      this.cameraProjection === 'orthographic' && this.orthoCamera
        ? this.orthoCamera
        : this.camera;
    cam?.updateMatrixWorld?.();
    const els = cam?.matrixWorld?.elements;
    if (!els || els.length < 16) return false;
    const prev = (this.prevCamMatrix ??= new Float32Array(16));
    if (!this.hasPrevCam) {
      prev.set(els);
      this.hasPrevCam = true;
      return false;
    }
    let moved = false;
    for (let i = 0; i < 16; i++) {
      if (Math.abs(els[i] - prev[i]) > 1e-4) {
        moved = true;
        break;
      }
    }
    prev.set(els);
    return moved;
  }

  private isCameraMoving(includePlugins = true): boolean {
    return (
      Boolean(this.dragging || this.targetGoal) ||
      Math.abs(this.targetTheta - this.currTheta) > 1e-4 ||
      Math.abs(this.targetPhi - this.currPhi) > 1e-4 ||
      Math.abs(this.targetDistance - this.currDistance) > 1e-4 ||
      (includePlugins && getRegisteredPlugins().some((p) => Boolean(p.isInteracting?.(this))))
    );
  }

  private isCurrentlyInteracting(cameraMoved = false): boolean {
    return (
      this.isCameraMoving() ||
      cameraMoved ||
      Boolean(this.autoRotatedThisFrame && this.autoRotate) ||
      (this.hasAnyMixer() && (this.playingAnimation || this.hasRunningClampedAnim())) ||
      Boolean(this.pointerAnimPlayer && this.playingAnimation)
    );
  }

  /**
   * Defers the canvas-wiping `setPixelRatio`/`setSize` call until the start of
   * the next `render()` so neither WebGL2 nor WebGPU exposes a 1-frame blank
   * drawing buffer between resize and draw. Emits `render-scale` immediately.
   */
  private deferPixelRatioSync(): void {
    if (this.inCapture) {
      this.capturePendingResize = true;
      return;
    }
    this.pendingPixelRatioSync = true;
    this.emitRenderScale();
  }

  /**
   * Applies the effective DPR and canvas size, then reports `render-scale`
   * (on attach and whenever the rendered DPR or quality tier changes).
   */
  private syncPixelRatio(
    w = this.lastCssWidth,
    h = this.lastCssHeight,
    emit = true,
  ): void {
    if (this.inCapture) {
      this.capturePendingResize = true;
      return;
    }
    this.pendingPixelRatioSync = false;
    const dpr = this.getEffectiveDpr();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    const [pxW, pxH] = viewPxSize(this, dpr, w, h);
    const pr5 = vPr5(this);
    pr5.ec?.setSize?.(pxW, pxH, false);
    pr5.er?.resize?.(pxW, pxH);
    if (emit) this.emitRenderScale(w, h, dpr);
  }

  /**
   * Feeds a measured GPU-paced frame duration (ms) into the adaptive quality
   * ladder (tiers 0–4: zero-realloc effect cuts first, DPR swapchain resize
   * last). Only calls `syncPixelRatio()` when `dynamicDprScale` changes.
   */
  public recordRenderDurationForDpr(
    renderMs: number,
    interactive: boolean,
    hints?: AdaptiveEffectHints,
    nowMs?: number,
  ): void {
    if (this.inCapture) return;
    const t =
      nowMs !== undefined && Number.isFinite(nowMs)
        ? nowMs
        : typeof performance !== 'undefined'
          ? performance.now()
          : Date.now();
    if (interactive) {
      this.lastInteractiveMs = t;
      this.clearAdaptiveSettleTimer();
    }
    const ctrl = this.aqCtrl();
    if (!ctrl) return;
    const prevDpr = this.dynamicDprScale ?? 1.0;
    const res = ctrl.recordFrame(
      renderMs,
      interactive,
      this.getBaseDpr(),
      this.minRenderScale(),
      hints ?? this.getAdaptiveEffectHints(),
      t,
    );
    this.renderTimeEmaMs = res.emaMs;
    this.dynamicDprScale = res.state.dprScale;
    this.applyTransmissionScale(res.state.transmissionScale);
    const dprChanged = res.dprChanged || Math.abs(this.dynamicDprScale - prevDpr) > 1e-4;
    if (dprChanged) {
      this.deferPixelRatioSync();
    } else if (res.changed) {
      this.emitRenderScale();
    }
    if (res.changed || dprChanged) {
      this.emitQualityChange(res, false, undefined, undefined, prevDpr);
    }
    if (res.state.tier > 0 || this.dynamicDprScale < 1.0) {
      this.renderedAtReducedDpr = true;
    } else if (res.changed) {
      this.renderedAtReducedDpr = false;
      this.clearAdaptiveSettleTimer();
      this.clearAdaptiveEffectLatches();
      if (res.previousTier > 0) this.planarMirrors?.invalidate?.();
    }
    if (
      (dprChanged || (res.changed && res.state.tier === 0)) &&
      !this.destroyed &&
      !this.paused
    ) {
      this.requestRender();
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

  private syncMeshesToThree(
    eyePos: readonly [number, number, number],
    isXROverride: boolean,
  ): void {
    if (!isXROverride) {
      const sw = this.turntableSwing(this.bounds.center[0], this.bounds.center[2]);
      const ls = this.lastShadowSwing;
      if (
        (sw.x !== ls.x || sw.z !== ls.z || sw.pad !== ls.pad) &&
        (this.turntableRotation !== 0 ||
          this.isCameraOutsideRoomForAutoRotate?.() !== false)
      ) {
        this.fitStudioKeyShadowBounds();
        if (
          this.turntableRotation !== 0 ||
          !this.studioKeyLight ||
          this.studioKeyLight.castShadow
        ) {
          this.invalidateShadowMap();
        }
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

    const synthHost = getSharedRegistry().syntheticMeshHost;
    let seenSynthetic: Set<object> | null = null;
    let anyTransformChanged = false;
    let anyVisibilityChanged = false;

    const syncMeshTransform = (
      // tslint:disable-next-line:no-any
      entry: any,
      obj: THREE.Object3D,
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
        if (entry.meshParts) {
          for (const part of entry.meshParts) part.updateMatrixWorld(true);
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
        const obj = entry?.object3d as THREE.Object3D | undefined;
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
      const obj = entry.object3d as THREE.Object3D | undefined;

      if (!obj) {
        if (synthHost) {
          if (!seenSynthetic) seenSynthetic = new Set();
          synthHost.sync(this, entry, seenSynthetic, eyePos, HOST_THREE);
        }
        continue;
      }

      // Sync any mesh entry not already processed in `this.syncOrder`.
      if (!syncedMeshIndices.has(i)) {
        syncMeshTransform(entry, obj);
      }

      const prevVis = obj.visible;
      let vis = entry.visible !== false;
      const cut = resolveCutawayCached(entry);
      const sup = Boolean(
        cut &&
          vis &&
          this.cutawayEnabled &&
          isMeshCutAway(entry, obj.matrixWorld.elements, eyePos[0], eyePos[1], eyePos[2]) &&
          ((vis = false), !cut.castShadow),
      );
      obj.visible = vis;
      if (vis !== prevVis) anyVisibilityChanged = true;

      const parts: THREE.Mesh[] = entryMeshes(entry);
      for (let p = 0; p < parts.length; p++) {
        const part = parts[p];
        const sf = meshShd.get(part);
        if (sup || (sf && sf & 4)) {
          const flags = sup ? getMeshShd(part, entry.extras) | 4 : sf! & ~4;
          if (applyMeshCast(part, this.renderer.shadowMap.enabled, flags)) {
            anyVisibilityChanged = true;
          }
        }

        // Mirror interactivity material pointer writes (`three-live/interactivity`).
        const prim = entry.primitives?.[p] as {_matDirty?: boolean} | undefined;
        if (prim?._matDirty) getSharedRegistry().interactivityTrsSync?.mat?.(prim, part.material);
      }
    }

    if (synthHost?.prune(this, seenSynthetic)) {
      anyVisibilityChanged = true;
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
    isPlaced?: boolean,
    viewport?: [number, number, number, number],
    isAR = true,
    viewIndex = 0,
  ): void {
    getSharedRegistry().xrViewHost?.renderXRView(
      this,
      xrView,
      placementMatrix,
      isPlaced,
      viewport,
      isAR,
      viewIndex,
    );
  }

  private hasActiveInteractivityPlugin(): boolean {
    for (const plugin of getRegisteredPlugins()) {
      if (plugin.name === 'khr-interactivity') return true;
    }
    return false;
  }

  /**
   * Whether `KHR_interactivity` `event/onTick` owns glTF animation `i` (via the
   * `three-live/interactivity` host; `false` when it is absent).
   */
  private superseded(i: number): boolean {
    return Boolean(getSharedRegistry().interactivityTrsSync?.sup?.(this.gltf, i));
  }

  /** glTF animation index autoplayed when no clip is named (-1 when all are superseded). */
  private defaultPointerAnimIndex(): number {
    if (!this.hasActiveInteractivityPlugin()) return 0;
    const n = Array.isArray(this.gltf?.animations) ? this.gltf.animations.length : 0;
    for (let i = 0; i < n; i++) {
      if (!this.superseded(i)) return i;
    }
    return -1;
  }

  /** Pointer-clip key for the active mixer clip: its glTF animation index, else a name. */
  private pointerAnimKey(): string | number | null {
    const clip = this.activeAction?.getClip?.();
    if (clip) {
      const i = this.threeClips.indexOf(clip);
      return i >= 0 ? i : clip.name;
    }
    return this.animationName;
  }

  private procCtx?: ProceduralViewCtx;

  /** Deferred procedural hydration of `root` via the optional view host (slot `m`/`b`/`e`). */
  private procHydrate(
    slot: string,
    root: THREE.Object3D | null | undefined,
    gltf: unknown,
    sink?: Set<THREE.Texture>,
  ): Promise<number> {
    const c = (this.procCtx ??= {
      d: () => this.destroyed,
      r: () => this.renderer,
      a: () => this.textureAnisotropy,
      x: applyTextureAnisotropyToRoot,
      s: this.createdTextures,
      t: HOST_THREE,
      u: () => {
        this.planarMirrors?.invalidate();
        this.requestRender();
      },
    });
    return (
      getSharedRegistry().proceduralViewHost?.hydrate(this, slot, root, gltf, c, sink) ??
      Promise.resolve(0)
    );
  }

  private procAbort(slot: string): void {
    getSharedRegistry().proceduralViewHost?.abort(this, slot);
  }

  private kickDeferredProcedural(force = false): Promise<number> {
    const reg = getSharedRegistry();
    if (
      this.destroyed ||
      (this.procHydrateDone && !force) ||
      !reg.proceduralMaterialHost ||
      !reg.proceduralViewHost
    ) {
      return chainProc(this, []);
    }
    const tasks: Array<Promise<number>> = [];
    if (this.gltfRoot && this.gltf) tasks.push(this.procHydrate('m', this.gltfRoot, this.gltf));
    if (this.backdropRoot?.children?.length) {
      tasks.push(this.procHydrate('b', this.backdropRoot, null, this.backdropProcTextures));
    }
    if (this.extraUrls?.length) {
      for (const em of vPr5(this).em) tasks.push(this.procHydrate('e', em.r, em.g));
    }
    if (!tasks.length) return chainProc(this, []);
    this.procHydrateDone = true;
    return chainProc(this, tasks);
  }

  /**
   * Builds the `KHR_animation_pointer` player when `three-live/animation` (or a
   * full bundle) has installed the runtime; no-op otherwise. Called at model
   * load and again from `hydrateLateInteractivity` when the plugin loads late.
   */
  // tslint:disable-next-line:no-any
  private initPointerAnim(associations?: Map<any, any> | null, lateLoad = false): void {
    // Bundles with pre-installed hosts never hydrate late (folds to `false`).
    const late = !(typeof THREE_LIVE_BUNDLED_HOSTS !== 'undefined' && THREE_LIVE_BUNDLED_HOSTS) && lateLoad;
    const host = getSharedRegistry().animationPointer;
    const bin = this.pointerAnimBin;
    // `setup` is absent on pre-Tier-2 plugin bundles (version skew: inert).
    if (!host?.setup || !bin || !this.gltf) return;
    this.pointerAnimBin = null;
    const player = host.setup(
      this.gltf,
      bin,
      associations,
      this.nodeObjects,
      this.threeClips,
      this.animations,
      this.hasActiveInteractivityPlugin(),
      () => this.defaultPointerAnimIndex(),
    );
    if (player) {
      this.pointerAnimPlayer = player;
      // A late plugin syncs to the live mixer clock and only auto-starts
      // pointer-only assets (a paused mixer clip stays paused).
      const t = late ? this.animationCurrentTimeSec : 0;
      const wasPlaying = this.playingAnimation;
      if (this.autoplay && !(late && this.threeClips.length)) this.playingAnimation = true;
      if (this.autoplay || late) {
        this.pointerAnimTimeSec = t;
        this.pointerAnimPlayer.apply(t, this.pointerAnimKey(), false);
      }
      if (late) {
        // `availableAnimations` / durations changed after `load`; a pointer-only
        // clip that just auto-started also reports `play` (like `<model-viewer>`).
        const emit = (type: string) =>
          this.container?.dispatchEvent?.(
            new CustomEvent(type, {
              bubbles: true,
              composed: true,
              detail: {availableAnimations: this.getAvailableAnimations()},
            }),
          );
        emit('animations-change');
        if (!wasPlaying && this.playingAnimation) emit('play');
      }
    }
  }

  private hydrateLateInteractivity(): void {
    if (this.destroyed) return;
    if (!this.procHydrateDone) this.kickDeferredProcedural();
    if (!this.gltf || !this.gltfRoot || !this.modelReady) return;
    if (typeof THREE_LIVE_BUNDLED_HOSTS === 'undefined' || !THREE_LIVE_BUNDLED_HOSTS) {
      const reg = getSharedRegistry();
      if (this.pointerAnimBin && reg.animationPointer) {
        this.initPointerAnim(this.gltfParser?.associations, true);
        this.requestRender();
      }
      if (!this.localLightPool && reg.localLightPool) this.syncLocalLightPool();
      const lm = reg.lightmapShadows;
      if (lm && this.lmHost !== lm) {
        // Late `three-live/lighting`: hydrate MOZ_lightmap moods from the
        // retained parser and enable nearest-N local shadow lights.
        this.lmHost = lm;
        if (this.gltfParser) {
          lm.plugin(THREE_RT)(this.gltfParser);
          this.syncLightMapsForRoot(this.gltfRoot, this.gltfParser);
        }
        this.updateLocalShadowLights(true);
        this.requestRender();
      }
    }
    for (const plugin of getRegisteredPlugins()) {
      if (plugin.name !== 'khr-interactivity' || this.loadedModelPlugins.has(plugin)) continue;
      this.loadedModelPlugins.add(plugin);
      if (getSharedRegistry().interactivityTrsSync?.tick?.(this.gltf)) {
        // Stop any portable fallback clip superseded by late-loaded `event/onTick`.
        if (this.activeAction && !this.animationName) {
          const activeIdx = this.threeClips.indexOf(this.activeAction.getClip());
          if (activeIdx >= 0 && this.superseded(activeIdx)) {
            this.activeAction.stop();
            this.activeAction = null;
          }
        }
        if (this.pointerAnimPlayer && !this.animationName) {
          const hasUnsuperseded = (this.gltf.animations ?? []).some(
            (_: unknown, ci: number) => !this.superseded(ci),
          );
          if (!hasUnsuperseded) {
            this.pointerAnimPlayer = null;
          } else {
            this.pointerAnimPlayer.setDefaultAnimIndex(this.defaultPointerAnimIndex());
          }
        }
      }
      this.syncAllPosedClipsToGltf();
      plugin.onLoadModel?.(this, this.gltf);
      if (this.destroyed) return;
      if (plugin.needsContinuousFrame?.(this)) this.requestRender();
    }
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
    if (this.destroyed || this.backendReady === false || this.isContextLost?.()) return;
    if (this.captureHold || (this.cancelPendingCompile && !this.inCapture && !xrOverride)) {
      this.renderDirty = true;
      if (this.cancelPendingCompile) this.deferredRenderDuringCompile = true;
      return;
    }
    if (this.inRender && !xrOverride) {
      this.renderDirty = true;
      return;
    }
    const prevInRender = this.inRender;
    this.inRender = true;
    // tslint:disable-next-line:no-any
    let rInfo: any;
    let prevAutoReset: boolean | undefined;
    try {
    this.hydrateLateInteractivity?.();
    if (this.destroyed) return;
    if (!xrOverride && !this.inCapture) {
      // Guard against missed ResizeObserver events before committing a frame.
      const r = this.measureCssRect?.();
      if (r && (Math.max(1, Math.round(r.width)) !== this.lastCssWidth || Math.max(1, Math.round(r.height)) !== this.lastCssHeight)) {
        this.resize?.();
      }
      if (this.pendingPixelRatioSync) {
        this.syncPixelRatio(undefined, undefined, false);
      }
    }
    if (!xrOverride) this.hasRenderedFrame = true;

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

    // Desktop Side-by-Side Stereo (two half-width passes, installed by XR bundle)
    if (!xrOverride && this.stereoSBS) {
      if (getSharedRegistry().stereoViewHost?.renderStereo(this)) return;
    }

    if (!xrOverride && this.camera) {
      this.updateCameraTransform();
    }
    if (this.localShadowLights?.length && (!this.isCameraMoving?.() || !this.lastLocalShadowCamPos)) {
      this.updateLocalShadowLights(false, xrOverride?.eyePos);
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
    const dbW =
      (gl as WebGL2RenderingContext | null)?.drawingBufferWidth ||
      this.canvas?.width ||
      vpW;
    const dbH =
      (gl as WebGL2RenderingContext | null)?.drawingBufferHeight ||
      this.canvas?.height ||
      vpH;
    const toneMode = toneMappingShaderIndex(this.toneMappingMode ?? 'neutral');
    const plugins = getRegisteredPlugins();
    for (const plugin of plugins) {
      // tslint:disable-next-line:no-any
      (plugin as any).onBeforeDrawScene?.(this, gl, vp, eyePos, toneMode);
    }

    const renderSubmitT0 =
      typeof performance !== 'undefined' ? performance.now() : 0;
    const aq = this.getAdaptiveQualityState?.() ?? FULL_QUALITY_STATE;
    let submittedRender = false;
    if (this.renderer && this.scene && this.camera) {
      submittedRender = true;
      this.applyTransmissionScale?.(aq.transmissionScale);
      const reg = getSharedRegistry();
      const xrHost = reg.xrViewHost;
      this.backdropRoot.visible = !xrOverride?.isAR;
      this.applySectionPlaneFromElement();
      xrHost?.syncXRLights(this, HOST_THREE);
      this.syncMeshesToThree(eyePos, Boolean(xrOverride));
      reg.sectionCapRenderer?.(
        this,
        this.activeSectionPlane(),
        undefined,
        // tslint:disable-next-line:no-any
        (m: any) => (m?.object3d ? !isEffectivelyVisible(m.object3d) : m?.visible === false),
        HOST_THREE,
      );

      let renderCam: THREE.Camera =
        this.cameraProjection === 'orthographic' && this.orthoCamera
          ? this.orthoCamera
          : this.camera;
      const xrState = xrOverride
        ? xrHost?.beginOverride(
            this,
            xrOverride,
            activeView,
            activeProj,
            vpX,
            vpY,
            vpW,
            vpH,
            HOST_THREE,
          )
        : null;
      if (xrState) renderCam = xrState.renderCam;

      let pendingShadows: Array<[ShadowLike, boolean]> | null = null;
      // tslint:disable-next-line:no-any
      rInfo = (this.renderer as any).info;
      if (rInfo) {
        if ((prevAutoReset = rInfo.autoReset) !== undefined) rInfo.autoReset = false;
        rInfo.reset?.();
      }
      // tslint:disable-next-line:no-any
      let wgNf: any = null;
      try {
        // Ensure Three.js GL state cache is clean in case any plugin (e.g.
        // spatial slot texture upload or dynamic GL buffer creation) touched
        // raw WebGL2 state during `onUpdate` / `onBeforeDrawScene`.
        this.renderer.resetState?.();
        const lightingHost = this.ensureLightingRuntimeSynced();
        lightingHost?.updateSkyDomePosition(this, renderCam.position);
        // Advance WebGPURenderer's NodeFrame on back-to-back synchronous render()
        // calls so AnalyticLightNode (updateType = FRAME) and ShadowNode
        // (_cameraFrameId) refresh without waiting for the next rAF tick.
        let wgAdvanced = false;
        if (HAS_WEBGPU && !xrOverride && !prevInRender && (this.backendType === 'webgpu' || this.isWebGPURenderer)) {
          // tslint:disable-next-line:no-any
          const rAny = this.renderer as any;
          wgNf = rAny._nodes?.nodeFrame ?? rAny.nodes?.nodeFrame ?? null;
          if (
            typeof wgNf?.update === 'function' &&
            typeof wgNf.frameId === 'number' &&
            (wgNf.frameId === 0 || wgNf.frameId === this.lastWebGpuFrameId)
          ) {
            wgNf.update();
            wgAdvanced = true;
            if (rInfo && typeof rInfo.frame === 'number') rInfo.frame = wgNf.frameId;
          }
        }
        const sm = this.renderer.shadowMap;
        let hasCaster = false;
        let anyNeeds = false;
        this.scene.traverse?.((obj) => {
          const l = obj as unknown as LightWithShadowLike;
          if (l.isLight && l.shadow) {
            lockLightShadow(l, false);
            if (l.castShadow && isEffectivelyVisible(obj)) {
              hasCaster = true;
              const needs = Boolean(l.shadow.needsUpdate);
              if (needs) anyNeeds = true;
              if (needs || l.shadow.map == null) {
                (pendingShadows ??= []).push([l.shadow, needs]);
              }
            }
          }
        });
        if ((!HAS_WEBGPU || !this.isWebGPURenderer) && anyNeeds && sm?.enabled) sm.needsUpdate = true;
        lockLightShadow(this.studioKeyLight, false);
        // Snapshot `prevSmNeeds` BEFORE mirror passes: mirrors allow an
        // already-pending bake to run once so reflections see fresh shadows,
        // and the main pass reuses it.
        const prevSmNeeds = Boolean(sm?.enabled && sm.needsUpdate);
        if (!this.planarMirrors && this.gltfRoot && reg.createPlanarMirrorController) {
          this.planarMirrors = reg.createPlanarMirrorController(HOST_THREE);
          this.planarMirrors.collectFromScene(this.gltfRoot, this.gltf);
        }
        this.localLightPool?.update(renderCam);
        if (wgAdvanced) this.localLightPool?.consumeDirty?.();
        else this.refreshWebGpuNodeFrame(this.localLightPool);
        const isStereoXR = Boolean(
          xrOverride ||
            this.xrSessionActive ||
            this.stereoSBS ||
            this.renderer?.xr?.isPresenting,
        );
        if (aq.mirrorMode === 'skip' && !isStereoXR) {
          this.lastMirrors = 0;
        } else if (this.planarMirrors && this.planarMirrors.count > 0) {
          if (this.activeVideoCount > 0) this.planarMirrors.invalidate();
          let mirrorUpdatedPool = false;
          const mOpts = this.resolveMirrorRenderOpts?.(aq, isStereoXR, () => {
            mirrorUpdatedPool = true;
          });
          try {
            this.lastMirrors =
              this.planarMirrors.render(
                this.renderer,
                this.scene,
                renderCam,
                isStereoXR,
                this.backendType === 'webgpu',
                mOpts,
              ) || 0;
          } finally {
            if (mirrorUpdatedPool) {
              this.localLightPool?.update(renderCam, true);
              this.refreshWebGpuNodeFrame(this.localLightPool);
            }
          }
          if (!this.inCapture) {
            if (aq.mirrorMode === 'full') this.hadVisibleMirrors = this.lastMirrors > 0;
            else if (this.lastMirrors > 0) this.hadVisibleMirrors = true;
          }
        } else {
          this.lastMirrors = 0;
          if (!this.inCapture && aq.mirrorMode === 'full') this.hadVisibleMirrors = false;
        }
        const useComposer = !xrOverride && !this.stereoSBS && Boolean(pr5.ec);
        if (useComposer) {
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const deltaMs = pr5.et > 0 ? Math.max(0, now - pr5.et) : 16;
          pr5.et = now;
          pr5.ec!.beforeRender?.(now, deltaMs);
          pr5.ec!.render(deltaMs);
        } else {
          this.renderer.setRenderTarget?.(xrState?.renderTarget ?? null);
          if (!xrOverride) this.renderer.autoClear = true;
          this.renderer.toneMapping = mapToneMappingToThree(this.toneMappingMode);
          this.renderer.render(this.scene, renderCam);
        }
        let baked = 0;
        if (pendingShadows) {
          for (const [s, wasNeeds] of pendingShadows) {
            if (!s.needsUpdate && (wasNeeds || s.map != null)) baked++;
          }
        }
        if (baked) {
          this.shBakes += baked;
          if (HAS_WEBGPU && this.isWebGPURenderer && sm?.needsUpdate) sm.needsUpdate = false;
        } else if (prevSmNeeds && !sm?.needsUpdate && hasCaster) {
          this.shBakes++;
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
        if (!xrOverride && !this.stereoSBS && !this.xrSessionActive && reg.screenSpaceAO) {
          const targetAo = aq.aoMode === 'skip' ? 0 : 1;
          let aoFactor = 1;
          let rampActive = false;
          if (!this.inCapture) {
            if (this.aoIntensityFactor !== targetAo) {
              const step =
                (this.aoRampLastMs >= 0
                  ? Math.max(0, Math.min(100, renderSubmitT0 - this.aoRampLastMs))
                  : 16) / 180;
              this.aoIntensityFactor = targetAo
                ? Math.min(1, this.aoIntensityFactor + step)
                : Math.max(0, this.aoIntensityFactor - step);
              this.aoRampLastMs = this.aoIntensityFactor === targetAo ? -1 : renderSubmitT0;
              rampActive = this.aoIntensityFactor !== targetAo;
            }
            aoFactor = this.aoIntensityFactor;
          }
          if (aoFactor > 1e-3) {
            const aoRan = Boolean(
              reg.screenSpaceAO.render({
                viewer: this,
                renderer: this.renderer,
                scene: this.scene,
                camera: renderCam,
                width: dbW,
                height: dbH,
                forceHalfRes: aq.aoMode === 'half',
                resolutionScale:
                  aq.aoMode === 'full' ? undefined : aq.aoMode === 'half' ? 0.5 : 0.25,
                intensityScale: aoFactor < 1 ? aoFactor : undefined,
              }),
            );
            if (!aoRan && rampActive) {
              this.aoIntensityFactor = 1;
              this.aoRampLastMs = -1;
              rampActive = false;
            }
            if (!this.inCapture) {
              const isHigh = this.getEffectiveAoQuality?.() === 'high';
              if (aq.aoMode === 'full') {
                this.hasObservedAoFull = Boolean(reg.screenSpaceAO);
                this.hadAoEnabled = aoRan;
                this.hadAoFullRes = aoRan && isHigh;
              } else if (aoRan) {
                this.hadAoEnabled = true;
                if (isHigh) this.hadAoFullRes = true;
              }
            }
          }
          if (rampActive && !this.destroyed && !this.paused) this.requestRender();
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
          const pp = this.ensurePostProcessing();
          if (pp) {
            const synthHost = reg.syntheticMeshHost;
            pp.renderOutlines(
              this,
              this.renderer,
              renderCam,
              vpW,
              vpH,
              (entry) =>
                (entry.meshParts ??
                  entry.object3d ??
                  synthHost?.getObject(this, entry)) as
                  | THREE.Mesh
                  | THREE.Mesh[]
                  | undefined,
              this.clippingActive ? [this.clippingPlane] : null,
            );
          }
        }
      } finally {
        if (typeof wgNf?.frameId === 'number') this.lastWebGpuFrameId = wgNf.frameId;
        xrState?.restore();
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

    if (this.renderer && !(!xrOverride && !this.stereoSBS && pr5.ec) && !aq.skipBloom) {
      // Restore clean Three.js state after raw WebGL2 plugins finish.
      this.renderer.resetState?.();
      const bloomRes = this.ensurePostProcessing()?.renderBloom(
        this,
        this.renderer,
        dbW,
        dbH,
        Boolean(xrOverride || this.xrSessionActive || this.stereoSBS),
      );
      if (!this.inCapture) this.hadBloomRendered = Boolean(bloomRes);
    }
    if (!this.inCapture && (aq.tier > 0 || this.dynamicDprScale < 1)) {
      this.renderedAtReducedDpr = true;
    }
    if (submittedRender) {
      const ri = rInfo?.render;
      this.lastDc = ri?.drawCalls ?? ri?.calls ?? 0;
      this.lastTris = ri?.triangles ?? 0;
      if (typeof performance !== 'undefined') {
        this.lastRenderSubmitMs = Math.max(0, performance.now() - renderSubmitT0);
      }
    }
    } catch (err) {
      if (HAS_WEBGPU && this.isWebGPURenderer && this.backendType === 'webgpu') {
        const message = err instanceof Error ? err.message : String(err ?? '');
        // tslint:disable-next-line:no-any
        if ((this.renderer as any)?._isDeviceLost || /createCommandEncoder|createBuffer|createTexture|device\s*(is|was)?\s*lost|unable to make|instance dropped|gpudevice|invalidstateerror|operationerror/i.test(message)) {
          this.handleDeviceLost?.({reason: 'unknown', message});
          return;
        }
      }
      throw err;
    } finally {
      if (prevAutoReset !== undefined) rInfo.autoReset = prevAutoReset;
      this.inRender = prevInRender;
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
    this.autoRotatedThisFrame = false;
    if (
      dt > 0 &&
      this.autoRotate &&
      !this.dragging &&
      now - this.lastInteractTime >= this.autoRotateDelay
    ) {
      if (this.isCameraOutsideRoomForAutoRotate()) {
        const deltaRot = this.autoRotateSpeed * dt;
        this.turntableRotation += deltaRot;
        if (Math.abs(deltaRot) > 1e-6) this.autoRotatedThisFrame = true;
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
      if (this.pointerAnimPlayer) {
        // The mixer already loops/ping-pongs; clamp instead of wrapping again.
        this.pointerAnimPlayer.apply(this.animationCurrentTimeSec, this.pointerAnimKey(), false);
      }
      this.syncWorldMatrices();
      this.invalidateShadowMap();
      this.opts?.onAnimationFrame?.();
    } else if (this.pointerAnimPlayer && this.playingAnimation) {
      this.pointerAnimTimeSec += dt * this.animationTimeScale;
      const clip = this.pointerAnimPlayer.getClip(this.animationName);
      if (clip && clip.duration > 1e-6) {
        this.pointerAnimTimeSec =
          ((this.pointerAnimTimeSec % clip.duration) + clip.duration) %
          clip.duration;
      }
      this.animationCurrentTimeSec = this.pointerAnimTimeSec;
      this.pointerAnimPlayer.apply(this.pointerAnimTimeSec, this.animationName);
      this.requestRender();
      this.opts?.onAnimationFrame?.();
    }
    if (this.stepClampedAnimations(dt)) {
      this.syncWorldMatrices();
      this.invalidateShadowMap();
      this.requestRender();
      this.opts?.onAnimationFrame?.();
    }

    this.hydrateLateInteractivity?.();
    if (this.destroyed) return;

    for (const plugin of getRegisteredPlugins()) {
      plugin.onUpdate?.(this, dt);
    }

    this.ensureLightingRuntimeSynced()?.stepAdaptiveExposure(this, dt, HOST_THREE);
  }

  public stepFrame(dtSec = 1 / 60): void {
    if (this.destroyed || this.paused) return;
    if (this.captureHold || this.cancelPendingCompile) {
      this.renderDirty = true;
      return;
    }
    // Clear before update/render so a re-entrant requestRender() inside a
    // plugin hook marks the next frame dirty without being wiped out.
    this.renderDirty = false;
    this.inUpdate = true;
    try {
      this.update(dtSec);
    } finally {
      this.inUpdate = false;
    }

    const rafDelta = this.currentRafDeltaMs;
    this.currentRafDeltaMs = 0;
    const t0 =
      typeof performance !== 'undefined' ? performance.now() : 0;
    this.render();
    const cameraMoved = this.consumeCameraMoved?.() ?? false;
    const interactive = this.isCurrentlyInteracting?.(cameraMoved) ?? false;
    const hidden = typeof document !== 'undefined' && document.hidden;
    if (!this.inCapture && !hidden && typeof performance !== 'undefined') {
      const elapsedMs = Math.max(0, performance.now() - t0);
      // Skip cold wake-from-idle rAF ticks (no consecutive GPU-paced delta yet)
      // unless CPU submit itself exceeded the slow threshold.
      const skipColdWake =
        this.inRafTick && rafDelta === 0 && elapsedMs <= ADAPTIVE_STEP_DOWN_MS;
      if (!skipColdWake) {
        const pacingMs = rafDelta > 0 ? Math.max(elapsedMs, rafDelta) : elapsedMs;
        this.recordRenderDurationForDpr?.(pacingMs, interactive);
      }
    }
    const degraded = this.isAdaptiveDegraded?.() ?? false;
    if (interactive) {
      this.lastInteractiveMs =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.clearAdaptiveSettleTimer?.();
      if (degraded && !this.inRafTick && !this.isCurrentlyInteracting?.(false)) {
        this.renderedAtReducedDpr = true;
        this.armAdaptiveSettleTimer?.();
      }
    } else if (degraded) {
      this.renderedAtReducedDpr = true;
      this.armAdaptiveSettleTimer?.();
    }
  }

  private clearAutoRotateWakeTimer(): void {
    if (this.autoRotateWakeTimer !== null) {
      clearTimeout(this.autoRotateWakeTimer);
      this.autoRotateWakeTimer = null;
    }
  }

  private isCameraOutsideRoomForAutoRotate(assumeActive = false): boolean {
    const bMin = this.bounds.min;
    const bMax = this.bounds.max;
    // The room's footprint as swept by the turntable about its pivot.
    const sw = this.turntableSwing(
      this.bounds.center[0],
      this.bounds.center[2],
      assumeActive,
    );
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
  private turntableSwing(
    cx: number,
    cz: number,
    assumeActive = false,
  ): {x: number; z: number; pad: number} {
    if (!assumeActive && !this.autoRotate && this.turntableRotation === 0) {
      return {x: cx, z: cz, pad: 0};
    }
    const [px, , pz] = this.getTurntablePivot();
    return {x: px, z: pz, pad: Math.hypot(px - cx, pz - cz)};
  }

  /**
   * Returns whether the RAF loop should schedule another frame immediately.
   * When `false`, `ThreeJsView` sleeps at 0% idle GPU until `requestRender()`.
   */
  public shouldContinueLoop(nowMs?: number): boolean {
    if (this.destroyed || this.paused || this.cancelPendingCompile) return false;
    if (this.renderDirty || this.xrSessionActive || this.isCameraMoving(false)) {
      return true;
    }
    if (this.hasAnyMixer() && (this.playingAnimation || this.hasRunningClampedAnim())) return true;
    if (this.activeVideoCount > 0) return true;
    if (getSharedRegistry().lightingRuntimeHost?.needsAdaptiveExposureFrame(this)) {
      return true;
    }
    if (this.postProcessing?.hasPulsingOutline) return true;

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
      !this.cancelPendingCompile &&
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
      this.lastActiveRafMs = null;
      this.currentRafDeltaMs = 0;
      this.clearAutoRotateWakeTimer?.();
      this.clearAdaptiveSettleTimer?.();
      if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else if (!this.destroyed) {
      if (
        this.renderedAtReducedDpr ||
        (this.adaptiveQuality?.tier ?? 0) > 0 ||
        (this.dynamicDprScale ?? 1) < 1
      ) {
        this.armAdaptiveSettleTimer?.();
      }
      if (this.running) {
        this.requestRender();
      }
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
      if (this.destroyed || this.paused) {
        this.lastActiveRafMs = null;
        return;
      }
      this.currentRafDeltaMs = 0;
      if (
        this.lastActiveRafMs !== null &&
        !(typeof document !== 'undefined' && document.hidden)
      ) {
        const frameDelta = now - this.lastActiveRafMs;
        if (
          Number.isFinite(frameDelta) &&
          frameDelta > 0 &&
          frameDelta <= ADAPTIVE_MAX_SAMPLE_MS
        ) {
          this.frameTimeEmaMs =
            this.frameTimeEmaMs === 0
              ? frameDelta
              : this.frameTimeEmaMs * 0.8 + frameDelta * 0.2;
          this.currentRafDeltaMs = frameDelta;
        }
      }
      const dt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      this.inRafTick = true;
      try {
        this.stepFrame(dt);
      } catch (err) {
        // Keep the loop alive to retry if update/render threw mid-frame (unless context is lost).
        if (!this.isContextLost?.()) this.renderDirty = true;
        if (!this.frameErrorWarned) {
          this.frameErrorWarned = true;
          console.warn('[ThreeJsView] Render frame error:', err);
        }
      } finally {
        this.currentRafDeltaMs = 0;
        this.inRafTick = false;
      }
      if (this.destroyed || this.paused || !this.running) {
        this.lastActiveRafMs = null;
        return;
      }
      if (this.shouldContinueLoop(now)) {
        this.lastActiveRafMs =
          typeof document !== 'undefined' && document.hidden ? null : now;
        if (this.rafId === null) {
          this.rafId = requestAnimationFrame(tick);
        }
      } else {
        this.lastActiveRafMs = null;
        // Snap remaining sub-pixel damping residual so idle state is exact.
        this.currTheta = this.targetTheta;
        this.currPhi = this.targetPhi;
        this.currDistance = this.targetDistance;
        if (this.localShadowLights?.length) {
          const prevSh = this.shInvs;
          this.updateLocalShadowLights(false);
          if (this.shInvs !== prevSh) this.requestRender();
        }
        if (this.isAdaptiveDegraded?.()) {
          this.renderedAtReducedDpr = true;
          this.armAdaptiveSettleTimer?.();
        }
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
    this.lastActiveRafMs = null;
    this.currentRafDeltaMs = 0;
    this.clearAutoRotateWakeTimer?.();
    this.clearAdaptiveSettleTimer?.();
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /** Returns true when the active WebGL2 context or WebGPU `GPUDevice` is lost. */
  public isContextLost(): boolean {
    return (
      this.contextLost ||
      this.gl?.isContextLost?.() === true ||
      // tslint:disable-next-line:no-any
      (HAS_WEBGPU && this.isWebGPURenderer && (this.renderer as any)?._isDeviceLost === true)
    );
  }

  private handleDeviceLost(info?: {reason?: string; message?: string}): void {
    if (this.destroyed || this.contextLost) return;
    this.flushPendingCompile();
    this.contextLost = true;
    // tslint:disable-next-line:no-any
    if (HAS_WEBGPU && this.isWebGPURenderer && this.renderer) (this.renderer as any)._isDeviceLost = true;
    this.stop();
    this.opts.onDeviceLost?.(info ?? {});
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
    this.planarMirrors = null;
    this.clearBackdrop();
    if (typeof this.canvas?.removeEventListener === 'function') {
      this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
      this.canvas.removeEventListener('pointermove', this.onPointerMoveBound);
      this.canvas.removeEventListener('pointerup', this.onPointerUpBound);
      this.canvas.removeEventListener('pointercancel', this.onPointerCancelBound);
      this.canvas.removeEventListener('pointerleave', this.onPointerLeaveBound);
      getSharedRegistry().meshHover?.cancel(this);
      this.canvas.removeEventListener('wheel', this.onWheelBound);
      this.canvas.removeEventListener('contextmenu', this.onContextMenuBound);
    }
    this.activePointers.clear();
    this.prevPinchDist = null;
    this.wasMultiTouch = false;
    this.setPanning(false, false);
    if (this.viewerWaker) {
      getSharedRegistry().liveViewerWakers?.delete(this.viewerWaker);
      this.viewerWaker = null;
    }
    if (this.envCacheClearer) {
      getSharedRegistry().envCacheClearers?.delete(this.envCacheClearer);
      this.envCacheClearer = null;
    }
    (this.lightingHostBound ?? getSharedRegistry().lightingRuntimeHost)?.onDispose(this);
    this.lightingHostBound = null;
    this.lightingBridge = null;
    this.defaultEnvTarget?.dispose();
    this.defaultEnvTarget = null;
    this.legacyEnvTarget?.dispose();
    this.legacyEnvTarget = null;
    this.disposeEnvCaches();
    if (this.scene) {
      this.scene.environment = null;
      this.syncSceneEnvNode();
      if (this.scene.background === this.skyboxTexture) this.scene.background = null;
    }
    this.environmentTexture = null;
    this.skyboxTexture = null;
    this.compressionLoaders.dispose();
    this.contactShadow.dispose();
    this.postProcessing?.dispose();
    this.postProcessing = null;
    getSharedRegistry().screenSpaceAO?.dispose?.(this);
    this.pmremGenerator?.dispose();
    this.pmremGenerator = null;
    for (const plugin of getRegisteredPlugins()) {
      // tslint:disable-next-line:no-any
      plugin.onDestroy?.(this.gl as any, this);
      plugin.onDispose?.(this);
    }
    this.lastWebGpuFrameId = -1;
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

  /**
   * `<model-viewer>` `ModelScene.adjustedFoV(fovDeg)`: widens vertical FOV on
   * viewports narrower than `idealAspect` so the framed model stays unclipped.
   * Capped only at 179deg to avoid singular projection matrices.
   */
  public adjustFovDeg(fovDeg: number): number {
    const base = Number.isFinite(fovDeg) ? Math.max(1, Math.min(179, fovDeg)) : DEFAULT_FOV_DEG;
    const ideal =
      typeof this.idealAspect === 'number' &&
      Number.isFinite(this.idealAspect) &&
      this.idealAspect > 0
        ? this.idealAspect
        : 1;
    const aspect = Math.max(0.01, this.camera?.aspect || 1);
    const scale = Math.max(1, ideal / aspect);
    if (scale <= 1) return base;
    const vertical = Math.tan((base * Math.PI) / 360) * scale;
    return Math.min(179, (2 * Math.atan(vertical) * 180) / Math.PI);
  }

  private getEffectiveMaxFovDeg(): number {
    return this.fovZoom ? Math.max(this.minFovDeg, this.adjustFovDeg(this.maxFovDeg)) : 179;
  }

  /** Aspect-adjusted `max-field-of-view` in degrees (`<model-viewer>` parity). */
  public getMaximumFieldOfView(): number {
    return this.getEffectiveMaxFovDeg();
  }

  /**
   * Scales the live FOV proportionally when `aspect` or `idealAspect` changes,
   * matching `<model-viewer>` `$onResize` / `updateFraming()`.
   */
  private rescaleFovForFraming(oldFramed: number, oldMax: number): void {
    if (!Number.isFinite(this.fovDeg)) return;
    const newFramed = this.adjustFovDeg(this.framedFovDeg);
    const newMax = this.getEffectiveMaxFovDeg();
    if (Math.abs(newFramed - oldFramed) <= 1e-9 && Math.abs(newMax - oldMax) <= 1e-9) {
      return;
    }
    // Preserve an explicit FOV set outside orbit limits (e.g. walkthrough walk-fov).
    if (this.fovZoom && (this.fovDeg > oldMax + 1e-6 || this.fovDeg < this.minFovDeg - 1e-6)) {
      return;
    }
    const ratio = oldFramed > 1e-9 ? newFramed / oldFramed : 1;
    const scaled = this.fovDeg * (Number.isFinite(ratio) ? ratio : 1);
    this.fovDeg = this.fovZoom
      ? Math.max(this.minFovDeg, Math.min(newMax, scaled))
      : Math.max(1, Math.min(179, scaled));
  }

  private updateCameraTransform(): void {
    const c = this.followTarget ?? this.customTarget ?? this.bounds.center;
    const sinPhi = this.currDistance * Math.sin(this.currPhi);
    const eyeX = c[0] + sinPhi * Math.sin(this.currTheta);
    const eyeY = c[1] + this.currDistance * Math.cos(this.currPhi);
    const eyeZ = c[2] + sinPhi * Math.cos(this.currTheta);

    this.camera.position.set(eyeX, eyeY, eyeZ);
    this.camera.lookAt(c[0], c[1], c[2]);
    this.camera.fov = this.fovDeg;
    this.camera.near = this.computeNearPlane(eyeX, eyeY, eyeZ);
    const fg = this.scene?.fog as {isFog?: boolean; far?: number} | null | undefined;
    this.camera.far = Math.max(
      1000,
      this.bounds.radius * 100,
      fg?.isFog && fg.far ? fg.far * 1.25 : 0,
    );
    this.applyCameraLensShift?.();
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    if (this.cameraProjection === 'orthographic') {
      const aspect = Math.max(0.01, this.camera.aspect || 1);
      const halfH = Math.max(
        0.05,
        this.currDistance * Math.tan((this.fovDeg * Math.PI) / 360),
      );
      if (!this.orthoCamera) {
        this.orthoCamera = new THREE_RT.OrthographicCamera(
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
    const hi = Number.isFinite(maxDeg) ? Math.max(1, Math.min(179, maxDeg)) : 179;
    this.minFovDeg = lo;
    this.maxFovDeg = hi;
    this.fovZoom = true;
    const clamped = Math.max(lo, Math.min(this.getEffectiveMaxFovDeg(), this.fovDeg));
    if (clamped !== this.fovDeg) {
      this.setFieldOfView(clamped);
    }
  }

  /**
   * `<model-viewer>` `field-of-view` attribute sync: updates `framedFovDeg`
   * (used for `idealAspect` and `100%` framing distance) and sets the live
   * aspect-adjusted FOV clamped to `[min-field-of-view, adjustedFoV(max)]`.
   */
  public setFramedFieldOfView(fovDeg: number): void {
    const framed = Number.isFinite(fovDeg)
      ? Math.max(1, Math.min(179, fovDeg))
      : DEFAULT_FOV_DEG;
    this.framedFovDeg = framed;
    const adjusted = this.adjustFovDeg(framed);
    const target = this.fovZoom
      ? Math.max(this.minFovDeg, Math.min(this.getEffectiveMaxFovDeg(), adjusted))
      : adjusted;
    this.setFieldOfView(target);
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
    const maxFov = this.getEffectiveMaxFovDeg();
    const lo = Math.min(this.minFovDeg, fov);
    const hi = Math.max(maxFov, out ? 0 : fov);
    if (
      this.fovZoom &&
      (out ? fov < maxFov - 1e-6 : fov > this.minFovDeg + 1e-6)
    ) {
      const goal = out
        ? this.clampDistance(Math.max(this.initialDistance, r))
        : this.clampDistance(0);
      const ratio =
        (goal - r) /
        (Math.log(out ? maxFov : this.minFovDeg) - Math.log(fov));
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
      this.fovDeg *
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
          this.setFieldOfView(this.getEffectiveMaxFovDeg());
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

  private computeSceneFraming(
    // tslint:disable-next-line:no-any GLTFLoader parser associations map.
    associations?: Map<THREE.Object3D, any>,
    resetWhenEmpty = false,
  ): boolean {
    const isBoundsIgnored = (obj: THREE.Object3D): boolean => {
      for (let cur: THREE.Object3D | null = obj; cur && cur !== this.modelRoot; cur = cur.parent) {
        // tslint:disable-next-line:no-any
        const ud = cur.userData as any;
        if (ud?.boundsIgnore === true || ud?.xr?.boundsIgnore === true) return true;
        const a = associations?.get(cur);
        if (typeof a?.nodes === 'number') {
          const gn = this.gltf?.nodes?.[a.nodes];
          if (gn?.extras?.boundsIgnore === true || gn?.extras?.xr?.boundsIgnore === true) {
            return true;
          }
        }
      }
      return false;
    };

    const box = new THREE_RT.Box3();
    const allBox = new THREE_RT.Box3();
    const unignoredMeshes: THREE.Mesh[] = [];
    const scratchVert = new THREE_RT.Vector3();
    let anyBoundsIgnored = false;

    for (const m of this.meshObjects) {
      const ignored = isBoundsIgnored(m);
      if (ignored) anyBoundsIgnored = true;
      else unignoredMeshes.push(m);
      if (
        !visitMeshWorldVertices(
          m,
          (v) => {
            allBox.expandByPoint(v);
            if (!ignored) box.expandByPoint(v);
          },
          scratchVert,
        )
      ) {
        allBox.expandByObject(m);
        if (!ignored) box.expandByObject(m);
      }
    }

    const tightRadius = (
      list: THREE.Mesh[],
      center: THREE.Vector3,
      fallbackBox: THREE.Box3,
    ): number => {
      let maxDistSq = 0;
      let visitedAny = false;
      const fbBox = new THREE_RT.Box3();
      for (const m of list) {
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
      if (visitedAny) return Math.max(Math.sqrt(maxDistSq), 0.001);
      return Math.max(fallbackBox.getBoundingSphere(new THREE_RT.Sphere()).radius, 0.001);
    };

    if (!allBox.isEmpty()) {
      const allCenter = allBox.getCenter(new THREE_RT.Vector3());
      this.renderSphere = {
        center: [allCenter.x, allCenter.y, allCenter.z],
        radius: tightRadius(this.meshObjects, allCenter, allBox),
      };
    } else {
      this.renderSphere = null;
    }

    const useFiltered = !box.isEmpty();
    const effectiveBox = useFiltered ? box : resetWhenEmpty ? allBox : box;
    const effectiveMeshes = useFiltered ? unignoredMeshes : this.meshObjects;
    if (effectiveBox.isEmpty()) {
      if (resetWhenEmpty) {
        this.idealAspect = 1;
        this.framingRadius = null;
        this.bounds = {
          min: [-0.5, -0.5, -0.5],
          max: [0.5, 0.5, 0.5],
          center: [0, 0, 0],
          radius: 1,
        };
      }
      return false;
    }

    const center = effectiveBox.getCenter(new THREE_RT.Vector3());
    const reuseRenderRadius =
      this.renderSphere !== null && (!anyBoundsIgnored || !useFiltered);
    const radius = reuseRenderRadius
      ? this.renderSphere!.radius
      : tightRadius(effectiveMeshes, center, effectiveBox);
    this.bounds = {
      min: [effectiveBox.min.x, effectiveBox.min.y, effectiveBox.min.z],
      max: [effectiveBox.max.x, effectiveBox.max.y, effectiveBox.max.z],
      center: [center.x, center.y, center.z],
      radius,
    };
    const tgt = this.customTarget;
    const fc = tgt ? new THREE_RT.Vector3(tgt[0], tgt[1], tgt[2]) : center;
    this.framingRadius = tgt ? tightRadius(effectiveMeshes, fc, effectiveBox) : null;
    const framed =
      Number.isFinite(this.framedFovDeg) && this.framedFovDeg > 0 && this.framedFovDeg < 180
        ? this.framedFovDeg
        : DEFAULT_FOV_DEG;
    const half = (framed * Math.PI) / 360;
    const ideal = (this.framingRadius ?? radius) / Math.max(0.1, Math.sin(half));
    let maxTan = 0;
    for (const m of effectiveMeshes) {
      visitMeshWorldVertices(
        m,
        (p) => {
          const denom = ideal - Math.abs(p.y - fc.y);
          if (denom > 1e-4) {
            const t = Math.hypot(p.x - fc.x, p.z - fc.z) / denom;
            if (t > maxTan) maxTan = t;
          }
        },
        scratchVert,
      );
    }
    this.idealAspect = maxTan > 0 ? maxTan / Math.tan(half) : 1;
    return true;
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
    const oldFramed = this.adjustFovDeg(this.framedFovDeg);
    const oldMax = this.getEffectiveMaxFovDeg();
    const ok = this.computeSceneFraming(undefined, false);
    this.modelRootMatrix.set(savedRoot);
    this.modelRoot.matrix.fromArray(savedRoot);
    this.modelRoot.updateMatrixWorld(true);
    if (!ok) return;
    this.rescaleFovForFraming(oldFramed, oldMax);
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
    r.quaternion.setFromEuler(new THREE_RT.Euler(pitch, yaw, roll, 'YXZ'));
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

  private disposeGroundedSkybox(): void {
    const old = this.groundedSkybox;
    if (!old) return;
    this.scene?.remove(old);
    old.geometry.dispose();
    (old.material as THREE.Material).dispose();
    this.groundedSkybox = null;
  }

  private updateGroundedSkybox(): void {
    const map = this.customSkyboxTexture;
    const h = this.skyboxHeight;
    this.disposeGroundedSkybox();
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
    const box = new THREE_RT.Box3();
    const size = new THREE_RT.Vector3();
    const flat: THREE.Box3[] = [];
    const model = new THREE_RT.Box3();
    for (const m of this.meshObjects) {
      box.setFromObject(m).getSize(size);
      const mats = materialsOf(m);
      if (
        mats.length > 0 &&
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
    let moved = false;
    if (dThetaDeg) {
      this.targetTheta = this.clampTheta(this.targetTheta + dThetaDeg * k);
      moved = true;
    }
    if (dPhiDeg) {
      this.targetPhi = this.clampPhi(this.targetPhi + dPhiDeg * k);
      moved = true;
    }
    if (
      !this.disableZoom &&
      distanceScale !== 1 &&
      Number.isFinite(distanceScale) &&
      distanceScale > 0
    ) {
      this.targetDistance = this.clampDistance(
        this.targetDistance * distanceScale,
      );
      this.userAdjustedDistance = true;
      moved = true;
    }
    if (!moved) return;
    this.inputSource = 'user-interaction';
    this.pendingCameraChangeSource = 'user-interaction';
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
    const framed =
      Number.isFinite(this.framedFovDeg) && this.framedFovDeg > 0 && this.framedFovDeg < 180
        ? this.framedFovDeg
        : DEFAULT_FOV_DEG;
    const halfFovRad = (framed * Math.PI) / 360;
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
    const framed =
      Number.isFinite(this.framedFovDeg) && this.framedFovDeg > 0 && this.framedFovDeg < 180
        ? this.framedFovDeg
        : DEFAULT_FOV_DEG;
    const fovRad = (framed * Math.PI) / 180;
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
    this.setFramedFieldOfView(this.framedFovDeg);
    this.requestRender();
  }

  public jumpCameraToGoal(opts?: {render?: boolean}): void {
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
    if (this.inUpdate || opts?.render === false) {
      if (this.inUpdate) this.renderDirty = true;
      else this.requestRender();
      return;
    }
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

  private applyCameraLensShift(): void {
    const s = this.cameraLensShift || 0;
    const cam = this.camera;
    if (!cam) return;
    if (!Number.isFinite(s) || Math.abs(s) <= 1e-4) {
      if (cam.view) cam.clearViewOffset?.();
      return;
    }
    const w = Math.max(1, this.lastCssWidth || this.canvas?.clientWidth || this.canvas?.width || 1);
    const h = Math.max(1, this.lastCssHeight || this.canvas?.clientHeight || this.canvas?.height || 1);
    cam.setViewOffset?.(w, h, 0, -s * h, w, h);
  }

  public setCameraLensShift(shiftY: number): void {
    const next = Number.isFinite(shiftY) ? Math.max(-0.35, Math.min(0.35, shiftY)) : 0;
    const cur = Number.isFinite(this.cameraLensShift) ? this.cameraLensShift : 0;
    if (Math.abs(next - cur) <= 1e-6) return;
    this.cameraLensShift = next;
    this.applyCameraLensShift?.();
    this.camera?.updateProjectionMatrix?.();
    if (this.camera?.projectionMatrix?.elements) {
      this.projMatrix?.set?.(this.camera.projectionMatrix.elements);
    }
    this.requestRender();
  }

  public getCameraLensShift(): number {
    return this.cameraLensShift || 0;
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
    const next = Boolean(enabled);
    if (next && !this.autoRotate) {
      // Enabling auto-rotate explicitly starts rotating right away instead of
      // waiting out the post-drag autoRotateDelay countdown.
      this.lastInteractTime = -Infinity;
    }
    this.autoRotate = next;
    this.clearAutoRotateWakeTimer();
    this.requestRender();
  }

  public isAutoRotateBlockedByBounds(): boolean {
    return !this.isCameraOutsideRoomForAutoRotate(true);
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
    getSharedRegistry().followHost?.follow(this, target);
  }

  public frameFollow(
    polarDeg?: number,
    distanceMeters?: number,
    thetaDeg?: number,
  ): void {
    getSharedRegistry().followHost?.frameFollow(
      this,
      polarDeg,
      distanceMeters,
      thetaDeg,
    );
  }

  public setXRSessionActive(active: boolean): void {
    const host = getSharedRegistry().xrViewHost;
    if (host) host.setXRSessionActive(this, active);
    else this.xrSessionActive = Boolean(active);
  }

  public stepXRUpdate(dtSec = 1 / 60): void {
    getSharedRegistry().xrViewHost?.stepXRUpdate(this, dtSec);
  }

  private stepXRAnimations(dtSec: number): void {
    let moved = false;
    if (this.hasAnyMixer() && this.playingAnimation) {
      const preClips = this.mixer ? this.collectActiveMixerClips() : null;
      this.mixer?.update(dtSec);
      this.syncClipsToGltf(preClips);
      for (const em of vPr5(this).em) em.mx?.update(dtSec);
      moved = true;
    }
    if (this.stepClampedAnimations(dtSec)) {
      this.invalidateShadowMap();
      moved = true;
    }
    if (moved) this.syncWorldMatrices();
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
    const activeSection = this.activeSectionPlane();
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
      (m) =>
        isEffectivelyVisible(m) &&
        !m.userData?.noHit &&
        m.userData?.xr?.pointerEvents !== 'none' &&
        (ensureInstancedBounds(m), true),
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
      : new THREE_RT.Vector3(0, 1, 0);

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
      meshName:
        (this.meshes?.[meshIndex]?.meshParts && this.meshes[meshIndex].name) ||
        m.name ||
        `mesh_${meshIndex}`,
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
      return (
        this.meshes[target]?.object3d ??
        this.meshObjects.find((m) => m.userData?.__tlMeshIndex === target) ??
        null
      );
    }
    const name = String(target ?? '').trim();
    if (!name) return null;
    const directMesh = this.meshObjects.find((m) => m.name === name);
    if (directMesh) return directMesh;
    return this.modelRoot.getObjectByName(name) ?? null;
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

  private clearSelectionHighlights(): void {
    this.selectedClonedMaterials?.forEach((orig, m) => {
      const keep = materialsOf(m);
      m.material = orig;
      const base = Array.isArray(orig) ? orig : [orig];
      for (const c of keep) if (!base.includes(c)) c.dispose();
    });
    this.selectedClonedMaterials?.clear();
    for (const [mat, color] of this.originalEmissives) {
      (mat as THREE.MeshStandardMaterial).emissive?.copy(color);
    }
    this.originalEmissives.clear();
  }

  public setSelectedMeshes(names: readonly string[]): void {
    this.clearSelectionHighlights();
    const sel = (this.selectedMeshNames = new Set(names.filter(Boolean)));
    if (sel.size) {
      const selected = (m: THREE.Mesh): boolean => {
        if (sel.has(m.name)) return true;
        const entry = this.meshes?.[m.userData?.__tlMeshIndex];
        return Boolean(entry?.meshParts?.includes(m) && sel.has(entry.name));
      };
      const shared = new Set<THREE.Material>();
      for (const m of this.meshObjects) {
        if (!selected(m)) for (const mat of materialsOf(m)) shared.add(mat);
      }
      let cloned = false;
      const tint = (mat: THREE.Material): THREE.Material => {
        const std = mat as THREE.MeshStandardMaterial;
        if (!std?.emissive) return mat;
        if (shared.has(mat) && mat.clone) {
          cloned = true;
          const c = mat.clone() as THREE.MeshStandardMaterial;
          c.emissive.setRGB(0.15, 0.35, 0.6);
          return c;
        }
        if (!this.originalEmissives.has(mat)) this.originalEmissives.set(mat, std.emissive.clone());
        std.emissive.setRGB(0.15, 0.35, 0.6);
        return mat;
      };
      for (const m of this.meshObjects) {
        if (!selected(m) || !m.material) continue;
        cloned = false;
        const orig = m.material;
        const next = Array.isArray(orig) ? orig.map(tint) : tint(orig);
        if (cloned) {
          (this.selectedClonedMaterials ??= new Map()).set(m, orig);
          m.material = next;
        }
      }
    }
    this.requestRender();
  }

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
    return getSharedRegistry().getWebGPUScenePassContext?.(this) ?? null;
  }

  public getSelectedMeshes(): string[] {
    return [...this.selectedMeshNames];
  }

  private ensurePostProcessing(): PostProcessingControllerLike | null {
    if (!this.postProcessing) {
      this.postProcessing =
        getSharedRegistry().createPostProcessingController?.(HOST_THREE) ?? null;
    }
    return this.postProcessing;
  }

  public getActiveOutlineCount(): number {
    return this.postProcessing?.activeOutlineCount ?? 0;
  }

  public getActiveBloom(): BloomTraitOptions | null {
    return this.postProcessing?.activeBloom ?? null;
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
    this.mixer = new THREE_RT.AnimationMixer(root);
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

  private collectActiveMixerClips(): THREE.AnimationClip[] | null {
    const hook = getSharedRegistry().interactivityTrsSync;
    return hook
      ? (hook.collectActiveClips(
          this.activeAction,
          this.threeClips,
          _blendMap.get(this),
        ) as THREE.AnimationClip[])
      : null;
  }

  private syncClipsToGltf(clips: readonly THREE.AnimationClip[] | null): void {
    if (!clips || clips.length === 0) return;
    getSharedRegistry().interactivityTrsSync?.syncClips(
      this.gltf,
      this.nodeObjects,
      this.threeClips,
      clips,
      this.tmpMat4,
      HOST_THREE,
    );
  }

  private syncAllPosedClipsToGltf(): void {
    const h = getSharedRegistry().interactivityTrsSync;
    if (h?.posed) {
      this.syncClipsToGltf(
        h.posed(this.collectActiveMixerClips(), this.activeAction?.getClip?.(), this.clampedAnims),
      );
    }
  }

  private stepClampedAnimations(dtSec: number): boolean {
    if (!this.mixer || !this.clampedAnims?.size || !Number.isFinite(dtSec) || dtSec < 0) {
      return false;
    }
    let anyActive = false;
    const touchedClips: THREE.AnimationClip[] = [];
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
      touchedClips.push(st.clip);
    }
    if (anyActive) {
      this.mixer.update(0);
      this.syncClipsToGltf(touchedClips);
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
      let clip: THREE.AnimationClip | undefined;
      if (isPrimary && !clipName && this.hasActiveInteractivityPlugin()) {
        const idx = clips.findIndex(
          (_, ci) => !this.superseded(ci),
        );
        if (idx < 0) return prev;
        clip = clips[idx];
      } else {
        clip = pickAnimClip(clips, clipName);
      }
      if (!clip) return prev;
      if (isPrimary && this.clampedAnims) {
        const cIdx = clips.indexOf(clip);
        this.clampedAnims.delete(clip.name || `#${Math.max(0, cIdx)}`);
      }
      const act = mixer.clipAction(clip);
      const same = prev === act;
      const t0 = same && !stopZero ? act.time : 0;
      if (!same) prev?.stop();
      act.enabled = true;
      act.paused = false;
      if (isPrimary) {
        this.activeAction = act;
        const b = _blendMap.get(this);
        if (b) { b.f.delete(act); dropBlend(b, clip.name); }
      }
      act.stopFading().stopWarping();
      if (stopZero) { act.stop(); return act; }
      const finite = reps !== undefined && Number.isFinite(reps);
      const c = finite ? Math.floor(reps) : Infinity;
      const mode = options?.pingpong ? _T_LoopPingPong : c === 1 ? _T_LoopOnce : _T_LoopRepeat;
      const dur = clip.duration;
      const rev = this.animationTimeScale < 0;
      const atEnd = dur > 0 && (rev ? t0 <= 1e-4 : t0 >= dur - 1e-4);
      act.clampWhenFinished = finite;
      if (!same || act.loop !== mode || act.repetitions !== c || (finite && atEnd)) {
        act.setLoop(mode, c).reset();
        act.time = same && !atEnd && t0 > 0 ? t0 : finite && rev && dur > 0 ? dur : 0;
      }
      act.play();
      return act;
    };

    const hasP = Boolean(this.gltfRoot);
    let started = false;
    if ((targetIdx === null || (hasP && targetIdx === 0)) && this.mixer && this.threeClips.length) {
      const act = run(this.mixer, this.threeClips, name, this.activeAction, true);
      if (act && !stopZero) started = true;
    } else if (
      (targetIdx === null || (hasP && targetIdx === 0)) &&
      this.pointerAnimPlayer &&
      !stopZero
    ) {
      if (name) this.animationName = name;
      this.pointerAnimPlayer.apply(this.pointerAnimTimeSec, name ?? this.animationName, true);
      started = true;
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
        ? THREE_RT.LoopPingPong
        : reps === 1
          ? THREE_RT.LoopOnce
          : THREE_RT.LoopRepeat;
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

  /** Renders a `THREE.Texture` (including DataTexture and GPU-compressed KTX2) onto a 2D canvas. */
  public rasterizeTextureToCanvas(
    tex: THREE.Texture,
    width: number,
    height: number,
  ): HTMLCanvasElement | null | Promise<HTMLCanvasElement | null> {
    if (typeof document === 'undefined' || !this.renderer) return null;
    const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
    const direct = dataTextureToCanvas(tex, w, h);
    if (direct) return direct;
    if (HAS_WEBGPU && this.isWebGPURenderer) {
      return getSharedRegistry().webgpuNodeShaderProvider?.rasterizeTexture?.(
        this.renderer, tex, w, h, rgbaToCanvas,
      ) ?? null;
    }
    if (typeof this.renderer.readRenderTargetPixels !== 'function') return null;
    const rt = new THREE_RT.WebGLRenderTarget(w, h);
    const mat = new THREE_RT.ShaderMaterial({
      uniforms: {tMap: {value: tex}, uSrgb: {value: tex.colorSpace === THREE_RT.SRGBColorSpace ? 1 : 0}},
      vertexShader: 'varying vec2 vUv;void main(){vUv=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: 'uniform sampler2D tMap;uniform float uSrgb;varying vec2 vUv;void main(){vec4 c=texture2D(tMap,vUv);if(uSrgb>.5)c.rgb=mix(pow(max(c.rgb,0.),vec3(1./2.4))*1.055-.055,c.rgb*12.92,step(c.rgb,vec3(.0031308)));gl_FragColor=c;}',
      depthTest: false, depthWrite: false,
    });
    const geo = new THREE_RT.BufferGeometry();
    geo.setAttribute('position', new THREE_RT.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const scene = new THREE_RT.Scene();
    scene.add(new THREE_RT.Mesh(geo, mat));
    const cam = new THREE_RT.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const prevRt = this.renderer.getRenderTarget();
    try {
      this.renderer.setRenderTarget(rt);
      this.renderer.render(scene, cam);
      const buf = new Uint8Array(w * h * 4);
      this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
      return rgbaToCanvas(buf, w, h, w, h, Boolean(tex.flipY), false);
    } finally {
      this.renderer.setRenderTarget(prevRt);
      rt.dispose(); mat.dispose(); geo.dispose();
    }
  }

  private wrapSceneTexture(
    tex: THREE.Texture,
    name: string,
    uri?: string,
  ): SceneGraphTexture {
    tex.colorSpace = THREE_RT.SRGBColorSpace;
    tex.wrapS = THREE_RT.RepeatWrapping;
    tex.wrapT = THREE_RT.RepeatWrapping;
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
      const loader = new THREE_RT.TextureLoader();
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
    const tex = new THREE_RT.VideoTexture(video);
    tex.name = uri;
    return this.wrapSceneTexture(tex, uri, uri);
  }

  /** Creates an HTML `<canvas>` texture wrapped in a scene-graph `Texture`. */
  public createCanvasTexture(): SceneGraphTexture {
    const canvas = document.createElement('canvas');
    const tex = new THREE_RT.CanvasTexture(canvas);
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
      const act = this.mixer.clipAction(clip);
      act.stopFading().stopWarping().play();
      act.enabled = true;
      act.paused = true;
      act.setEffectiveWeight(1);
      act.time = easeU(cs.easing, cs.u) * (clip.duration || 0);
      this.clampedAnims.set(key, {...cs, clip, action: act});
      if (this.activeAction === act) this.activeAction = null;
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
    this.syncAllPosedClipsToGltf?.();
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
    const clip = pickAnimClip(this.threeClips, name);
    const next = clip && this.mixer?.clipAction(clip);
    if (this.playingAnimation) {
      const prev = this.activeAction;
      if (crossfadeSec > 0 && prev && next && next !== prev) {
        next.stop();
        this.activeAction = null;
        this.playAnimation(name);
        prev.crossFadeTo(next, crossfadeSec, false);
        return;
      }
      this.playAnimation(name);
    } else if (next && clip) {
      this.activeAction?.stop();
      this.activeAction = next;
      const b = _blendMap.get(this);
      if (b) {
        b.f.delete(next);
        dropBlend(b, clip.name);
      }
      next.stopFading().stopWarping().reset();
      this.animationCurrentTimeSec = 0;
    }
  }

  public setAutoplay(enabled: boolean): void {
    this.autoplay = enabled;
    if (enabled && (this.hasAnyMixer() || Boolean(this.pointerAnimPlayer))) {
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
      const a = act ?? mixer.clipAction(pickAnimClip(clips, name)!);
      a.enabled = true;
      a.play();
      const prev = mixer.timeScale;
      mixer.timeScale = 1;
      a.time = clamped;
      mixer.update(0);
      mixer.timeScale = prev;
      updated = true;
      return a;
    };
    if (this.clampedAnims?.size && this.mixer) {
      const evalClips: THREE.AnimationClip[] = [];
      for (const st of this.clampedAnims.values()) {
        const clipDur = st.clip.duration > 0 ? st.clip.duration : 1;
        st.u = Math.max(0, Math.min(1, clamped / clipDur));
        st.running = false;
        st.action.enabled = true;
        st.action.paused = true;
        st.action.time = clamped;
        evalClips.push(st.clip);
      }
      this.mixer.update(0);
      this.syncClipsToGltf(evalClips);
      updated = true;
    }
    this.activeAction = scrub(this.mixer, this.threeClips, this.activeAction, this.animationName);
    const scrubbedClip = this.activeAction?.getClip?.();
    if (scrubbedClip) this.syncClipsToGltf([scrubbedClip]);
    for (const em of vPr5(this).em) {
      em.ac = scrub(em.mx, em.cl, em.ac, em.an);
    }
    if (this.pointerAnimPlayer) {
      this.pointerAnimTimeSec = clamped;
      if (this.pointerAnimPlayer.apply(clamped, this.pointerAnimKey(), false)) {
        updated = true;
      }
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
    if (this.pointerAnimPlayer) {
      const pc = this.pointerAnimPlayer.getClip(this.pointerAnimKey());
      if (pc && Number.isFinite(pc.duration) && pc.duration > maxDur) {
        maxDur = pc.duration;
      }
    }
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
        this.syncLightMapsForRoot(this.modelRoot, parser);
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
          if (this.isDaylightOn()) this.applyDaylight();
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
        const lm = lmShadows();
        const lmRec = lm?.get(m);
        // (`SceneGraphModel` copies `parser.associations` onto `phys`, so a late
        // `three-live/lighting` host still attaches lightmaps to it.)
        if (lmRec) lm!.set(phys, lmRec, m);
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
    this.clearSelectionHighlights();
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
    if (this.isDaylightOn()) this.applyDaylight();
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
      this.procAbort('e');
      clearExtraEntries(this, (o) => this.disposeObjectSubtree(o));
      this.meshObjects = [...pr5.pm];
    }
    this.extraUrls = specs.map((s) => s.url);
    if (!specs.length) {
      if (!clearPrimary && this.meshObjects.length) {
        this.updateFraming(true);
      }
      if (this.studioLights) this.applyDaylight();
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
      const pv = getSharedRegistry().extraModelHost?.parseVec3;
      const offset = BUNDLED_HOSTS || pv ? pv!(spec.offset, 0) : ([0, 0, 0] as [number, number, number]);
      const orientation = BUNDLED_HOSTS || pv ? pv!(spec.orientation, 0) : ([0, 0, 0] as [number, number, number]);
      const scale = BUNDLED_HOSTS || pv ? pv!(spec.scale, 1, true) : ([1, 1, 1] as [number, number, number]);
      const background = Boolean(spec.background);
      root.position.set(offset[0], offset[1], offset[2]);
      root.quaternion.setFromEuler(new _T_Euler(orientation[1], orientation[2], orientation[0], 'YXZ'));
      root.scale.set(scale[0], scale[1], scale[2]);
      root.userData.boundsIgnore = background;
      this.modelRoot.add(root);
      this.applyTextureAnisotropy(root);
      root.updateMatrixWorld(true);

      // tslint:disable-next-line:no-any
      const parser = (res as any).parser ?? null;
      const assocMap = parser?.associations;
      const meshes: THREE.Mesh[] = [];
      let localIdx = 0;
      root.traverse((obj) => {
        if (!(obj as THREE.Mesh).isMesh) return;
        const m = obj as THREE.Mesh;
        ensureInstancedBounds(m);
        setupMeshShadow(
          m,
          assocMap,
          spec.glb.gltf,
          meshIdx++,
          modelIndex,
          localIdx++,
          this.renderer.shadowMap.enabled,
          background,
          root,
        );
        meshes.push(m);
        this.meshObjects.push(m);
        this.trackTransmissive(m);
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

    this.boundsAndShadowDirty = false;
    if (this.studioLights) this.applyDaylight();
    this.syncLocalLightPool?.();
    this.updateFraming(true);
    if (loaded.length) {
      chainProc(
        this,
        loaded.map((em) => this.procHydrate('e', em.r, em.g)),
      );
    }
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
    const pv = getSharedRegistry().extraModelHost?.parseVec3;
    if (offset != null && pv) {
      const o = pv(offset, 0);
      model.position.set(o[0], o[1], o[2]);
      if (entry) entry.o = o;
    }
    if (orientation != null && pv) {
      const r = pv(orientation, 0);
      model.quaternion.setFromEuler(new _T_Euler(r[1], r[2], r[0], 'YXZ'));
      if (entry) entry.ro = r;
    }
    if (scale != null && pv) {
      const s = pv(scale, 1, true);
      model.scale.set(s[0], s[1], s[2]);
      if (entry) entry.s = s;
    }
    if (background !== undefined) {
      model.userData.boundsIgnore = background;
      if (entry) {
        entry.bg = background;
        for (const m of entry.ms) {
          applyMeshCast(
            m,
            this.renderer.shadowMap.enabled,
            (getMeshShd(m) & ~2) | (background ? 2 : 0),
          );
        }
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
    const oldFramed = this.adjustFovDeg(this.framedFovDeg);
    const oldMax = this.getEffectiveMaxFovDeg();
    const r = Math.max(0.001, Number(info?.framedRadius) || 1);
    this.bounds = {min: [-r, -r, -r], max: [r, r, r], center: [0, 0, 0], radius: r};
    this.idealAspect = Number(info?.fieldOfViewAspect) || 1;
    this.framingRadius = r;
    this.rescaleFovForFraming(oldFramed, oldMax);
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
    if (switched) {
      refreshVariantShd(this);
      this.planarMirrors?.invalidate();
      const gen = this.glbLoadGeneration;
      // Re-kick synchronously for already-loaded variant materials and again once
      // any lazy `GLTFLoader` variant material promise settles (P0-4).
      const prev = this.kickDeferredProcedural(true);
      this.deferredProceduralPromise = prev
        .catch(() => 0)
        .then(async (done) => {
          await model.whenVariantReady?.();
          if (
            !this.destroyed &&
            this.sceneModel === model &&
            this.glbLoadGeneration === gen &&
            this.gltfRoot &&
            this.gltf
          ) {
            refreshVariantShd(this);
            return done + (await this.procHydrate('m', this.gltfRoot, this.gltf));
          }
          return done;
        })
        .catch(() => 0);
    }
    return switched;
  }

  public getModelMaterials(): SceneGraphMaterial[] {
    return this.getModel().materials;
  }

  // tslint:disable-next-line:no-any
  public updateMeshTransforms(transforms: any): void {
    getSharedRegistry().updateMeshTransforms?.(this, transforms);
  }

  // ---- Shadow-Map Caching ----

  /** Marks cached static shadow maps and studio contact shadows dirty so the next render refreshes them. */
  public invalidateShadowMap(): void {
    this.shInvs++;
    this.planarMirrors?.invalidate();
    if (this.renderer?.shadowMap) this.renderer.shadowMap.needsUpdate = true;
    syncSceneStaticShadows(this.scene, true, [this.studioKeyLight]);
    this.contactShadow.invalidate();
  }

  /** Number of times static shadow maps have been invalidated so far. */
  public getShadowInvalidationCount(): number {
    return this.shInvs;
  }

  /** Returns a lightweight snapshot of live rendering performance metrics. */
  public getPerfStats(): PerfStats {
    // tslint:disable-next-line:no-any
    const r = this.renderer as any;
    const mi = r?.info?.memory;
    const smEnabled = Boolean(r?.shadowMap?.enabled);
    let activeLights = 0;
    let shadowCastingLights = 0;
    this.scene?.traverse?.((obj) => {
      const l = obj as unknown as LightWithShadowLike;
      const ud = obj.userData as {__tlPoolProxy?: boolean; __tlPooledHidden?: boolean} | undefined;
      if (
        l.isLight &&
        !ud?.__tlPooledHidden &&
        (l.intensity ?? 1) > (ud?.__tlPoolProxy ? LOCAL_LIGHT_MIN_INTENSITY : 0) &&
        isEffectivelyVisible(obj)
      ) {
        activeLights++;
        if (smEnabled && l.castShadow && l.shadow) shadowCastingLights++;
      }
    });
    const frameMs = this.frameTimeEmaMs;
    const b = this.backendType;
    return {
      fps: frameMs > 0 ? 1e3 / frameMs : 0,
      frameMs,
      renderSubmitMs: this.lastRenderSubmitMs,
      dpr: r?.getPixelRatio?.() || this.getEffectiveDpr(),
      dynamicDprScale: this.dynamicDprScale,
      drawCalls: this.lastDc,
      triangles: this.lastTris,
      textures: mi?.textures ?? 0,
      geometries: mi?.geometries ?? 0,
      activeLights,
      shadowCastingLights,
      shadowBakeCount: this.shBakes,
      shadowInvalidationCount: this.shInvs,
      activeMirrors: this.lastMirrors,
      qualityTier: this.adaptiveQuality?.tier ?? 0,
      qualityPreset: this.qualityPreset ?? DEFAULT_QUALITY_PRESET,
      backend: b === 'webgpu' || b === 'webgl2' ? b : 'unknown',
    };
  }

  /** Number of baked studio contact shadow GPU passes performed so far. */
  public getContactShadowBakeCount(): number {
    return this.contactShadow.totalBakeCount;
  }

  // ---- Appearance & Lighting ----

  // tslint:disable-next-line:no-any
  public get adaptiveExposure(): any {
    return this.ensureLightingRuntimeSynced()?.getAdaptiveExposure(this) ?? null;
  }

  // tslint:disable-next-line:no-any
  public set adaptiveExposure(val: any) {
    Object.defineProperty(this, 'adaptiveExposure', {
      value: val,
      writable: true,
      configurable: true,
    });
  }

  private ensureLightingRuntimeSynced(
    deferApply = false,
  ): LightingRuntimeHost | null {
    const host = getSharedRegistry().lightingRuntimeHost ?? null;
    if (host && this.lightingHostBound !== host) {
      this.lightingHostBound = host;
      host.syncLateLoad(this, HOST_THREE, deferApply);
    }
    return host;
  }

  /**
   * Compact internal bridge exposed to `lighting-runtime.ts` using arrow
   * accessors over `this.*` with short keys distinct from `ThreeJsView`'s
   * private field names so AST private mangling stays intact across every bundle.
   * Memoized once per viewer to avoid per-frame closure allocations.
   */
  public getLightingBridge() {
    if (this.lightingBridge) return this.lightingBridge;
    this.lightingBridge = {
      d: () => this.destroyed,
      pg: () => this.pmremGenerator,
      ce: () => Boolean(this.customEnvTarget),
      he: () => this.hasCustomEnv,
      cs: () => Boolean(this.customSkyboxTexture),
      gr: () => this.gltfRoot,
      mo: () => this.meshObjects,
      no: () => this.nodeObjects,
      sl: () => this.sceneLightEntries,
      sf: () => this.selfTaggedFixtureEntries,
      oe: () => this.originalEmissiveIntensities,
      td: () => this.timeOfDay,
      setTd: (val: number | null) => { this.timeOfDay = val; },
      tr: () => this.timeOfDayRaw,
      setTr: (val: string | number | null) => { this.timeOfDayRaw = val; },
      sa: () => this.sunAzimuth,
      setSa: (val: number) => { this.sunAzimuth = val; },
      dl: () => this.daylightLamps,
      setDl: (val: DaylightLampsMode) => { this.daylightLamps = val; },
      sc: () => this.skyCfg,
      am: () => this.activeMoodRaw,
      setAm: (val: string | number | MoodPresetInput | null) => { this.activeMoodRaw = val; },
      es: () => this.dlEnvScale,
      ed: () => this.envDielec,
      em: () => this.exposureModeRaw,
      ac: () => this.adaptiveExposureCfg,
      setExp: (val: number) => { this.exposure = val; },
      setMoodExp: (val: number | null) => { this.activeMoodExposure = val; },
      setStudioVis: (vis: boolean) => { if (this.studioLights) this.studioLights.visible = vis; },
      setDlEnv: (envScale: number | null, glassAtten: number, moodExposure: number | null) => {
        this.dlEnvScale = envScale;
        this.dlGlassAtten = glassAtten;
        this.activeMoodExposure = moodExposure;
      },
      applyExp: () => { this.applyEffectiveExposure(); },
      applyEnv: (
        dielec: number | null,
        daylightScale: number | null = null,
        detachAll = false,
        glassAtten?: number,
      ) => {
        this.applyDefaultEnvBalance(dielec, daylightScale, detachAll, glassAtten);
      },
      applySms: (light: THREE.DirectionalLight | null | undefined, size: number) => {
        this.applyShadowMapSize(light, size);
      },
      invMirrors: () => { this.planarMirrors?.invalidate(); },
      cm: () => this.isCameraMoving(),
      si: () => this.shInvs,
      reapply: () => this.refreshLighting(),
    };
    return this.lightingBridge;
  }

  private applyEffectiveExposure(): void {
    // Match <model-viewer> v4 COMMERCE_EXPOSURE (1.3×) when Khronos PBR Neutral
    // tone mapping is paired with the built-in studio environment
    // (`neutral`, `legacy`, or unset without skybox), disabled under custom
    // HDR/skybox IBL, procedural daylight, or adaptive eye-adaptation.
    const adaptiveEnabled = Boolean(
      getSharedRegistry().lightingRuntimeHost?.isAdaptiveExposureEnabled(this),
    );
    const isBuiltInEnv =
      this.environmentSource === 'neutral' ||
      this.environmentSource === 'legacy';
    const compensate =
      this.toneMappingMode === 'neutral' &&
      !this.hasCustomEnv &&
      (isBuiltInEnv || !this.skyboxTexture) &&
      !this.isDaylightOn() &&
      !adaptiveEnabled;
    const baseExposure =
      !adaptiveEnabled && this.activeMoodExposure !== null
        ? this.activeMoodExposure
        : this.exposure;
    this.renderer.toneMappingExposure =
      baseExposure * (compensate ? 1.3 : 1.0);
  }

  public setExposure(exposure: number | 'auto'): void {
    const parsed = parseExposureValue(exposure, 1.0);
    this.exposureModeRaw = parsed;
    this.activeMoodExposure = null;
    const host = this.ensureLightingRuntimeSynced();
    if (host) {
      host.setExposure(this, parsed);
    } else if (parsed !== 'auto') {
      this.exposure = parsed;
    }
    this.applyEffectiveExposure();
    this.requestRender();
  }

  public getExposure(): number {
    return this.exposure;
  }

  public setAdaptiveExposureConfig(config: AdaptiveExposureConfig): void {
    this.adaptiveExposureCfg = {...this.adaptiveExposureCfg, ...config};
    this.ensureLightingRuntimeSynced()?.setAdaptiveExposureConfig(this, config);
    this.requestRender();
  }

  public isAdaptiveExposureEnabled(): boolean {
    return Boolean(
      this.ensureLightingRuntimeSynced()?.isAdaptiveExposureEnabled(this),
    );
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

  private refreshLighting(mood?: unknown): void {
    this.applyDaylight();
    this.applyLightMapMoods(mood);
    this.applyEffectiveExposure();
    this.requestRender();
  }

  private isMoodOff(v: unknown): boolean {
    return (
      v == null ||
      (typeof v === 'string' && ['', 'off', 'none', 'false'].includes(v.trim().toLowerCase()))
    );
  }

  public setTimeOfDay(value: string | number | null): void {
    if (getSharedRegistry().lightingRuntimeHost?.isSyncingControls?.(this)) return;
    this.timeOfDayRaw = value;
    const host = this.ensureLightingRuntimeSynced(true);
    if (host) {
      host.setTimeOfDay(this, value, HOST_THREE);
    } else if (this.isMoodOff(value)) {
      this.timeOfDay = this.activeMoodRaw = this.activeMoodExposure = null;
    }
    this.refreshLighting(value);
  }

  public getTimeOfDay(): number | null {
    this.ensureLightingRuntimeSynced();
    return this.timeOfDay;
  }

  /**
   * Applies a declarative lighting mood preset (named built-in or scene-authored
   * preset from `scene.userData.xr.moods`, numeric hour, JSON object string,
   * `MoodPresetInput` object, or `'off'`/`null` to restore authored lighting).
   */
  public setMood(value: string | number | MoodPresetInput | null): void {
    const isOff = this.isMoodOff(value);
    this.activeMoodRaw =
      value == null || (typeof value === 'string' && !value.trim()) ? null : value;
    this.timeOfDayRaw = null;
    const host = this.ensureLightingRuntimeSynced(true);
    if (host) {
      host.setMood(this, value, HOST_THREE);
    } else if (isOff) {
      this.timeOfDay = this.activeMoodExposure = null;
    }
    this.refreshLighting(value);
  }

  public getMood(): string | null {
    const host = this.ensureLightingRuntimeSynced();
    if (host) return host.getMood(this);
    if (typeof this.activeMoodRaw === 'string') {
      return this.isMoodOff(this.activeMoodRaw) ? null : this.activeMoodRaw.trim();
    }
    return this.activeMoodRaw !== null ? 'custom' : null;
  }

  public getActiveMoodPreset(): MoodPreset | null {
    return this.ensureLightingRuntimeSynced()?.getActiveMoodPreset(this) ?? null;
  }

  public getAvailableMoods(): string[] {
    const host = this.ensureLightingRuntimeSynced();
    if (host) return host.getAvailableMoods(this);
    return ['dawn', 'morning', 'day', 'noon', 'golden-hour', 'dusk', 'night'];
  }

  private isDaylightOn(): boolean {
    return (
      this.timeOfDay !== null ||
      Boolean(getSharedRegistry().lightingRuntimeHost?.wantsDaylight?.(this))
    );
  }

  public setSunAzimuth(deg: number): void {
    this.sunAzimuth = parseSunAzimuth(deg, 145);
    const host = this.ensureLightingRuntimeSynced();
    host?.setSunAzimuth(this, deg, HOST_THREE);
    if (this.isDaylightOn()) {
      this.applyDaylight();
      this.requestRender();
    }
  }

  public getSunAzimuth(): number {
    return this.sunAzimuth;
  }

  public setDaylightLamps(mode: DaylightLampsMode): void {
    this.daylightLamps = parseDaylightLampsMode(mode);
    const host = this.ensureLightingRuntimeSynced();
    host?.setDaylightLamps(this, mode, HOST_THREE);
    if (this.isDaylightOn()) {
      this.applyDaylight();
      this.requestRender();
    }
  }

  public getDaylightLamps(): DaylightLampsMode {
    return this.daylightLamps;
  }

  public setSkyConfig(patch: Record<string, unknown>): void {
    if (getSharedRegistry().lightingRuntimeHost?.isSyncingControls?.(this)) return;
    const next: Record<string, unknown> = {...this.skyCfg, ...patch};
    for (const [a, b] of [
      ['solarLatitude', 'solarLat'],
      ['solarLongitude', 'solarLon'],
      ['solarTz', 'solarTzOffset'],
      ['skyClouds', 'clouds'],
    ] as const) {
      if (a in patch && !(b in patch)) delete next[b];
      else if (b in patch && !(a in patch)) delete next[a];
    }
    this.skyCfg = next;
    this.refreshLighting();
  }

  public setDaylightControls(value: string | boolean | null): void {
    this.skyCfg = {...this.skyCfg, daylightControls: value};
    this.ensureLightingRuntimeSynced()?.syncControls?.(this);
  }

  public setDaylightScrubbing(active: boolean): void {
    this.ensureLightingRuntimeSynced()?.setScrubbing?.(this, Boolean(active), HOST_THREE);
  }

  public flushDaylightIbl(): void {
    this.ensureLightingRuntimeSynced()?.flushIbl?.(this, HOST_THREE);
  }

  public setFog(value: FogOptions | Record<string, unknown> | string | null): void {
    this.skyCfg = {...this.skyCfg, fog: value === null || value === '' ? undefined : value};
    this.ensureLightingRuntimeSynced(true)?.setFog?.(this, value, HOST_THREE);
    this.requestRender();
  }

  public getFog(): FogOptions | null {
    return this.ensureLightingRuntimeSynced()?.getFog?.(this) ?? null;
  }

  private collectSceneLights(root: THREE.Object3D): void {
    this.localLightPool?.dispose();
    this.sceneLightEntries = [];
    this.localShadowLights = [];
    this.lastLocalShadowCamPos = null;
    this.selfTaggedFixtureEntries = [];
    this.originalEmissiveIntensities.clear();
    // tslint:disable-next-line:no-any
    const khrByLight = new Map<THREE.Object3D, any>();
    const rawKhr = this.gltf?.extensions?.KHR_lights_punctual?.lights;
    if (Array.isArray(rawKhr) && rawKhr.length) {
      const rawNodes = this.gltf.nodes || [];
      for (let ni = 0; ni < rawNodes.length; ni++) {
        const def = rawKhr[rawNodes[ni]?.extensions?.KHR_lights_punctual?.light];
        const obj = def && this.nodeObjects[ni];
        // tslint:disable-next-line:no-any
        const lo = obj && ((obj as any).isLight ? obj : obj.children?.find((c: any) => c?.isLight));
        if (lo) khrByLight.set(lo, def.extras);
      }
    }
    root.traverse((obj) => {
      // tslint:disable-next-line:no-any
      const l = obj as any;
      if (!l.isLight || l.userData?.__tlPoolProxy) return;
      lockLightShadow(l as LightWithShadowLike, false);
      this.sceneLightEntries.push({
        light: l,
        originalIntensity: l.intensity,
        originalDecay: typeof l.decay === 'number' && Number.isFinite(l.decay) ? l.decay : null,
        trait: null,
      });
      const ud = (l.userData = l.userData || {});
      const ex = khrByLight.get(l);
      const sh = ud.shadow ?? ex?.shadow;
      if (l.isDirectionalLight) {
        if (l.shadow && typeof ud.__tlAuthoredShadowMapSize !== 'number') {
          const sx = posNum(l.shadow.mapSize?.x);
          const rawDir = posNum(sh?.mapSize) ?? (sx !== 512 ? sx : undefined) ?? 2048;
          ud.__tlAuthoredShadowMapSize = clampPow2(rawDir, 256);
        }
        return;
      }
      if (!l.isPointLight && !l.isSpotLight) return;
      if (typeof ud.__tlAuthoredCastShadow !== 'boolean') {
        ud.__tlAuthoredCastShadow = Boolean(
          l.castShadow || readCast(ud) === true || readCast(ex) === true,
        );
      }
      if (!ud.__tlAuthoredCastShadow) return;
      if (l.shadow) {
        const f = resolveShadowFilterConfig(this.shadowMapsMode);
        const pow2Req = clampPow2(posNum(sh?.mapSize) ?? 512, 128);
        ud.__tlAuthoredShadowMapSize = pow2Req;
        this.applyShadowMapSize(l, Math.min(pow2Req, this.resolveShadowMapSize(pow2Req)));
        l.shadow.bias = Number.isFinite(sh?.bias) ? sh.bias : -0.0005;
        const nb = posNum(sh?.normalBias ?? sh?.normal_bias);
        if (nb) l.shadow.normalBias = Math.min(MAX_EXPLICIT_SHADOW_NORMAL_BIAS, nb);
        // Three.js `PointLightShadow` defaults to `far = 500` and (unlike `SpotLightShadow`)
        // never syncs `camera.far` from `light.distance`, pulling distant scene geometry into
        // every cube face and wasting depth precision.
        const range = posNum((l as unknown as {distance?: number}).distance);
        const sc = l.shadow.camera as THREE.PerspectiveCamera | undefined;
        if (l.isPointLight && range && sc && typeof sc.far === 'number') {
          sc.far = range;
          if (sc.near >= range) sc.near = Math.max(0.05, range * 0.25);
          sc.updateProjectionMatrix?.();
        }
        l.shadow.radius = f.radius;
        l.shadow.blurSamples = f.blurSamples;
      }
      this.localShadowLights.push(l);
    });
    this.syncLocalLightPool?.();
  }

  private registerLightMapTextures(root: THREE.Object3D): void {
    const lm = lmShadows();
    if (!lm) return;
    root.traverse((o) => {
      for (const m of materialsOf(o as THREE.Mesh)) {
        lm.each(m, (t) => this.createdTextures.add(t));
      }
    });
  }

  // tslint:disable-next-line:no-any
  private syncLightMapsForRoot(root: THREE.Object3D | null | undefined, parser?: any): void {
    if (!root) return;
    const lm = lmShadows();
    const finish = (rerender: boolean) => {
      if (this.destroyed) return;
      if (lm) {
        this.registerLightMapTextures(root);
        this.applyLightMapMoods(undefined, root);
      }
      this.applyTextureAnisotropy(root);
      if (rerender) {
        this.render();
        this.requestRender();
      }
    };
    const pending = lm?.attach(parser ?? this.gltfParser, root);
    if (pending) {
      pending.then(() => finish(true), () => {});
    } else {
      finish(false);
    }
  }

  // tslint:disable-next-line:no-any
  private applyLightMapMoods(mood: any = this.timeOfDayRaw ?? this.activeMoodRaw, root?: THREE.Object3D): void {
    const lm = lmShadows();
    if (!lm || (!root && (!this.gltfRoot || !this.meshObjects))) return;
    const host = getSharedRegistry().lightingRuntimeHost;
    const name = host?.lm?.(this, mood) ?? lm.mood(mood);
    if (root) root.traverse((o) => { lm.apply(materialsOf(o as THREE.Mesh), name); });
    else for (const mesh of this.meshObjects!) lm.apply(materialsOf(mesh), name);
    host?.applyLightMapScale?.(this, HOST_THREE, name);
  }

  /** Sets the max simultaneous shadow-casting local lights (`0`–`16`, or `null` to inherit preset). */
  public setMaxLocalShadowLights(count: number | null | undefined): void {
    this.maxLocalShadowLightsOverride =
      count === null || count === undefined ? null : clampMaxLocalShadowLights(count);
    const next =
      this.maxLocalShadowLightsOverride ??
      this.getQualityPresetConfig?.().maxLocalShadowLights ??
      DEFAULT_MAX_LOCAL_SHADOW_LIGHTS;
    if (next === this.maxLocalShadowLights) return;
    this.maxLocalShadowLights = next;
    this.updateLocalShadowLights(true);
    this.requestRender();
  }

  public getMaxLocalShadowLights(): number {
    return this.maxLocalShadowLights;
  }

  private updateLocalShadowLights(force = false, eye?: readonly [number, number, number]): void {
    const list = this.localShadowLights;
    if (!list?.length) return;
    const isVis = (obj: THREE.Object3D): boolean => {
      for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
        if (o.visible === false) return false;
      }
      return true;
    };
    const cap = this.renderer?.shadowMap?.enabled ? this.maxLocalShadowLights : 0;
    const cp = this.camera?.position;
    const cam: [number, number, number] = eye ? [eye[0], eye[1], eye[2]] : [cp?.x ?? 0, cp?.y ?? 0, cp?.z ?? 0];
    const prev = this.lastLocalShadowCamPos;
    if (
      !force &&
      prev &&
      (cam[0] - prev[0]) ** 2 + (cam[1] - prev[1]) ** 2 + (cam[2] - prev[2]) ** 2 <= 0.01
    ) {
      let hasDimCaster = false;
      let hasLitIdle = false;
      let ok = true;
      for (const l of list) {
        const lit = posNum(l.intensity);
        if (l.castShadow) {
          if (!cap || !isVis(l)) { ok = false; break; }
          if (!lit) hasDimCaster = true;
        } else if (lit && isVis(l)) {
          hasLitIdle = true;
        }
      }
      if (ok && !(hasDimCaster && hasLitIdle)) return;
    }
    this.lastLocalShadowCamPos = cam;
    const active = new Set<number>();
    if (cap > 0) {
      const tmp = this.localShadowTmpPos;
      const cands: LocalShadowLightCandidate[] = [];
      const dimmed: number[] = [];
      for (let i = 0; i < list.length; i++) {
        const l = list[i]!;
        if (!isVis(l)) continue;
        if (!posNum(l.intensity)) { dimmed.push(i); continue; }
        const p = l.getWorldPosition(tmp);
        cands.push({
          id: i,
          position: [p.x, p.y, p.z],
          intensity: l.intensity,
          range: Number((l as unknown as {distance?: number}).distance) || 0,
          isCurrentlyActive: Boolean(l.castShadow),
        });
      }
      // Nearest-N with hysteresis comes from `three-live/lighting`; the lean
      // viewer keeps the first `cap` authored shadow lights (deterministic).
      const select = lmShadows()?.select;
      for (const id of select ? select(cands, cam, cap) : cands.slice(0, cap).map((c) => c.id)) {
        active.add(id);
      }
      // Keep unused slots warm on dimmed-but-visible lights so `daylight-lamps="auto"`
      // transitions don't flip `NUM_*_LIGHT_SHADOWS` and stall on shader recompiles.
      if (active.size < cap && dimmed.length) {
        dimmed.sort((a, b) => Number(list[b]!.castShadow) - Number(list[a]!.castShadow) || a - b);
        for (const id of dimmed) {
          active.add(id);
          if (active.size >= cap) break;
        }
      }
    }
    const canDisposeMap =
      !HAS_WEBGPU ||
      (!this.isWebGPURenderer &&
        !(this.renderer as unknown as {isWebGPURenderer?: boolean})?.isWebGPURenderer);
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const l = list[i]!;
      const on = active.has(i);
      if (on && !posNum(l.intensity) && l.shadow) {
        const s = l.shadow as ShadowLike;
        if (s.map == null || s.needsUpdate) s.__tlStale = true;
        s.autoUpdate = s.needsUpdate = false;
      }
      if (l.castShadow === on) continue;
      l.castShadow = on;
      changed = true;
      if (!on && canDisposeMap) disposeShdMap(l.shadow);
    }
    if (changed) this.invalidateShadowMap();
  }


  private applyDaylight(): void {
    this.planarMirrors?.invalidate();
    const host = this.ensureLightingRuntimeSynced(true);
    if (host && (this.timeOfDay !== null || host.wantsDaylight?.(this))) {
      host.applyDaylight(this, HOST_THREE);
      this.updateLocalShadowLights(true);
      return;
    }
    const wasDaylight = host ? host.deactivateDaylight(this, HOST_THREE) : false;
    if (!host) {
      this.dlEnvScale = null;
      this.dlGlassAtten = 1;
      this.activeMoodExposure = null;
    }
    this.studioLights.visible = !this.hasSceneLights;
    if (!this.customEnvTarget && !this.hasCustomEnv) {
      this.scene.environment = this.getActiveDefaultEnvTexture();
      this.environmentTexture = this.scene.environment;
      this.syncSceneEnvNode();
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
    for (const entry of this.sceneLightEntries ?? []) {
      entry.light.intensity = entry.originalIntensity;
      if (entry.originalDecay !== null) {
        (entry.light as unknown as {decay: number}).decay = entry.originalDecay;
      }
    }
    if (this.originalEmissiveIntensities) {
      for (const [mat, orig] of this.originalEmissiveIntensities) {
        (mat as THREE.MeshStandardMaterial).emissiveIntensity = orig;
      }
    }
    if (wasDaylight) {
      // Re-sync studio/scene directional shadow mapSize & normalBias in case
      // setShadowMapSize() or bounds changed while daylight was active.
      this.fitShadowCastingLight();
    }
    this.updateLocalShadowLights(true);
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
  private syncSceneEnvNode(): void {
    if (
      HAS_WEBGPU &&
      this.scene &&
      (this.isWebGPURenderer ||
        (this.renderer as {isWebGPURenderer?: boolean} | null)?.isWebGPURenderer)
    ) {
      getSharedRegistry().webgpuNodeShaderProvider?.syncSceneEnvironmentNode?.(
        this.scene,
        this.scene.environment ?? null,
      );
    }
  }

  private applyDefaultEnvBalance(
    dielecEnv: number | null,
    daylightScale: number | null = null,
    detachAll = false,
    glassEnvAttenuation: number = this.dlGlassAtten,
  ): void {
    this.envDielec = detachAll ? null : dielecEnv;
    this.syncSceneEnvNode();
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
        const prevEnv = std.envMap;
        if (prevEnv !== envTex) {
          std.envMap = envTex;
          // Both WebGLRenderer (envMap identity check) and WebGPURenderer
          // (EnvironmentNode.updateBefore + NodeMaterialObserver) observe
          // texture-only swaps without forcing material.version / custom
          // program-cache-key invalidation when presence, cube-vs-2D type, and
          // mapping stay unchanged.
          if (
            !prevEnv ||
            !(prevEnv as {isCubeTexture?: boolean}).isCubeTexture !==
              !(envTex as {isCubeTexture?: boolean}).isCubeTexture ||
            prevEnv.mapping !== envTex.mapping
          ) {
            std.needsUpdate = true;
          }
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
      for (const mat of materialsOf(m)) visit(mat);
    }
    for (const sm of [this.sceneModel, ...vPr5(this).em.map((e) => e.m)]) {
      if (sm) {
        for (const m of sm.materials) {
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
    if (!this.isDaylightOn()) {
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
    const p = posNum(size);
    const next = p !== undefined ? clampPow2(p, 512) : null;
    if (next === this.shadowMapSizeOverride) return;
    this.shadowMapSizeOverride = next;
    this.reapplyShadowMapSizes(true);
    this.requestRender();
  }

  private reapplyShadowMapSizes(force: boolean): void {
    const studioSize = this.resolveShadowMapSize(1024);
    let ch = this.applyShadowMapSize(this.studioKeyLight, studioSize);
    for (const e of this.sceneLightEntries ?? []) {
      // tslint:disable-next-line:no-any
      const l = e.light as any;
      if (l?.isDirectionalLight && l.castShadow) {
        const dirReq = l.userData?.__tlAuthoredShadowMapSize ?? 2048;
        if (this.applyShadowMapSize(l, this.resolveShadowMapSize(dirReq))) ch = true;
      }
    }
    for (const l of this.localShadowLights ?? []) {
      const req = (l.userData as {__tlAuthoredShadowMapSize?: number})?.__tlAuthoredShadowMapSize ?? 512;
      if (this.applyShadowMapSize(l as unknown as THREE.DirectionalLight, Math.min(req, this.resolveShadowMapSize(req)))) ch = true;
    }
    const lrh = this.lightingHostBound ?? getSharedRegistry().lightingRuntimeHost;
    if (lrh) {
      let a = 0, b = 0;
      const hash = (o: THREE.Object3D) => {
        // tslint:disable-next-line:no-any
        const s = (o as any).shadow?.mapSize?.x;
        return s ? s : 0;
      };
      this.scene?.traverse?.((o) => { a = (a * 31 + hash(o)) | 0; });
      lrh.onShadowMapSizeChanged(this, studioSize, HOST_THREE);
      this.scene?.traverse?.((o) => { b = (b * 31 + hash(o)) | 0; });
      if (a !== b) ch = true;
    }
    if (force || ch) {
      const prev = this.shInvs;
      this.fitShadowCastingLight?.();
      if (this.shInvs === prev) this.invalidateShadowMap?.();
    }
  }

  public getShadowMapSize(): number {
    return this.resolveShadowMapSize(1024);
  }

  /**
   * Resolves a shadow map size against explicit override, preset cap, scene scale, and device limit.
   */
  private resolveShadowMapSize(base: number): number {
    const maxTex = (this.renderer as {capabilities?: {maxTextureSize?: number}})?.capabilities?.maxTextureSize ?? 4096;
    const auto = (this.bounds?.radius ?? 0) > 8 ? Math.max(base, 2048) : base;
    const cap = this.qualityPresetCfg?.shadowMapSize ?? null;
    return Math.max(256, Math.min(this.shadowMapSizeOverride ?? (cap !== null ? Math.min(auto, cap) : auto), maxTex, 4096));
  }

  private applyShadowMapSize(
    light: THREE.DirectionalLight | null | undefined,
    size: number,
  ): boolean {
    const shadow = light?.shadow;
    if (!shadow || (shadow.mapSize.x === size && shadow.mapSize.y === size)) return false;
    shadow.mapSize.set(size, size);
    // WebGLRenderer only reallocates when `map` is null; WebGPURenderer's
    // ShadowNode resizes from `mapSize` each frame.
    if (!HAS_WEBGPU || !(this.renderer as unknown as {isWebGPURenderer?: boolean})?.isWebGPURenderer) {
      disposeShdMap(shadow);
    }
    return true;
  }

  private fitStudioKeyShadowBounds(): void {
    const studioMapSize = this.resolveShadowMapSize(1024);
    this.applyShadowMapSize(this.studioKeyLight, studioMapSize);
    getSharedRegistry().lightingRuntimeHost?.onShadowMapSizeChanged(this, studioMapSize, HOST_THREE);
    const {center: [bx, cy, bz], min: bMin, max: bMax} = this.bounds;
    const sw = this.turntableSwing(bx, bz);
    this.lastShadowSwing = sw;
    const cx = sw.x;
    const cz = sw.z;
    let sMin: Vec3 = bMin;
    let sMax: Vec3 = bMax;
    if (sw.pad > 0) {
      const rXZ = Math.max(
        0.5,
        Math.hypot(
          Math.max(Math.abs(bMin[0] - cx), Math.abs(bMax[0] - cx)),
          Math.max(Math.abs(bMin[2] - cz), Math.abs(bMax[2] - cz)),
        ),
      );
      sMin = [cx - rXZ, bMin[1], cz - rXZ];
      sMax = [cx + rXZ, bMax[1], cz + rXZ];
    }
    fitDirSh(
      this.studioKeyLight,
      [0.3714, 0.7428, 0.5571],
      sMin,
      sMax,
      [cx, cy, cz],
      studioMapSize,
      resolveShadowFilterConfig(this.shadowMapsMode).radius,
      0.5,
    );
  }

  /**
   * Enables shadow casting on the brightest glTF `KHR_lights_punctual`
   * DirectionalLight (imported with `castShadow = false`) and tightly fits its
   * orthographic shadow frustum around `this.bounds` so recessed geometry,
   * moldings, and shelves cast crisp architectural self-shadows.
   */
  private fitShadowCastingLight(): void {
    const enabled = Boolean(this.renderer?.shadowMap?.enabled);
    if (this.isDaylightOn()) {
      return;
    }
    if (!this.hasSceneLights) {
      this.fitStudioKeyShadowBounds();
      this.invalidateShadowMap();
      return;
    }
    const explicitShadowNames = new Set<string>();
    const explicitNormalBiasByName = new Map<string, number>();
    const rawKhr = this.gltf?.extensions?.KHR_lights_punctual?.lights;
    if (Array.isArray(rawKhr)) {
      for (const kl of rawKhr) {
        if (
          kl?.type === 'directional' &&
          kl?.extras?.shadow?.cast === true &&
          typeof kl.name === 'string' &&
          kl.name.length > 0
        ) {
          explicitShadowNames.add(kl.name);
          const nb = posNum(kl.extras.shadow.normalBias ?? kl.extras.shadow.normal_bias);
          if (nb !== undefined) explicitNormalBiasByName.set(kl.name, nb);
        }
      }
    }
    const candidates: THREE.DirectionalLight[] = [];
    for (const entry of this.sceneLightEntries) {
      const dl = entry.light as THREE.DirectionalLight;
      if (dl && (dl as unknown as {isDirectionalLight?: boolean}).isDirectionalLight) {
        dl.castShadow = false;
        if ((dl.intensity ?? 0) > 0) candidates.push(dl);
      }
    }
    const explicitCandidates =
      explicitShadowNames.size > 0
        ? candidates.filter(
            (dl) =>
              explicitShadowNames.has(dl.name) ||
              explicitShadowNames.has(dl.parent?.name || ''),
          )
        : [];
    const pool = explicitCandidates.length > 0 ? explicitCandidates : candidates;
    if (enabled && pool.length > 0 && this.bounds) {
      const key = pool.reduce((a, b) =>
        (b.intensity ?? 0) > (a.intensity ?? 0) ? b : a,
      );
      const {center: [cx, cy, cz], min: bMin, max: bMax} = this.bounds;
      key.updateMatrixWorld?.(true);
      const dir = new _T_Vector3();
      if (key.target) {
        key.target.updateMatrixWorld?.(true);
        const wp = new _T_Vector3();
        const wt = new _T_Vector3();
        key.getWorldPosition(wp);
        key.target.getWorldPosition(wt);
        dir.subVectors(wt, wp);
      }
      if (dir.lengthSq() < 1e-6) {
        const q = new _T_Quaternion();
        key.getWorldQuaternion?.(q);
        dir.set(0, 0, -1).applyQuaternion(q);
      }
      if (dir.lengthSq() < 1e-6) dir.set(-0.5, -0.7, -0.5);
      dir.normalize();
      const toLight: Vec3 = [-dir.x, -dir.y, -dir.z];
      const dirReq =
        (key.userData as {__tlAuthoredShadowMapSize?: number} | undefined)
          ?.__tlAuthoredShadowMapSize ?? 2048;
      const mapSize = this.resolveShadowMapSize(dirReq);
      const udShadow = (
        key.userData as
          | {shadow?: {normalBias?: unknown; normal_bias?: unknown}}
          | undefined
      )?.shadow;
      const explicitNormalBias =
        udShadow !== undefined
          ? posNum(udShadow?.normalBias ?? udShadow?.normal_bias)
          : (explicitNormalBiasByName.get(key.name) ??
            explicitNormalBiasByName.get(key.parent?.name || ''));
      const filter = resolveShadowFilterConfig(this.shadowMapsMode);
      const tight = fitDirSh(
        key,
        toLight,
        bMin,
        bMax,
        [cx, cy, cz],
        mapSize,
        filter.radius,
        0.25,
        explicitNormalBias,
        false,
      );
      const parent = key.parent ?? this.scene;
      parent.updateMatrixWorld?.(true);
      const invParent = new _T_Matrix4().copy(parent.matrixWorld).invert();
      key.position.copy(
        new _T_Vector3(
          cx + toLight[0] * tight.distance,
          cy + toLight[1] * tight.distance,
          cz + toLight[2] * tight.distance,
        ).applyMatrix4(invParent),
      );
      if (key.target) {
        if (key.target.parent !== parent) parent.add(key.target);
        key.target.position.copy(new _T_Vector3(cx, cy, cz).applyMatrix4(invParent));
        key.target.updateMatrixWorld?.(true);
      }
      key.updateMatrixWorld?.(true);
      key.castShadow = true;
      if (key.shadow) {
        this.applyShadowMapSize(key, mapSize);
        key.shadow.bias = -0.0002;
        key.shadow.radius = filter.radius;
        key.shadow.blurSamples = filter.blurSamples;
        if (!HAS_WEBGPU || !this.isWebGPURenderer) disposeShdMap(key.shadow);
      }
    }
    this.invalidateShadowMap();
  }

  private syncShadowState(): void {
    const mode = this.shadowMapsMode;
    const enabled =
      mode !== 'off' &&
      (mode === 'pcf' || mode === 'pcss' || this.shadowIntensity > 0);
    // Always use bleed-free depth PCF; soften penumbra via `shadow.radius`
    // rather than VSM (prevents distant-occluder Chebyshev light bleeding).
    const targetType = _T_PCFShadowMap;
    const {radius, blurSamples} = resolveShadowFilterConfig(mode);
    const sm = this.renderer.shadowMap;
    const shaderDirty = sm.enabled !== enabled || sm.type !== targetType;
    sm.enabled = enabled;
    sm.type = targetType;

    const sk = this.studioKeyLight;
    sk.castShadow = enabled && sk.intensity > 0;
    sk.shadow.radius = radius;
    sk.shadow.blurSamples = blurSamples;
    if (shaderDirty) disposeShdMap(sk.shadow);
    getSharedRegistry().lightingRuntimeHost?.syncShadowState(
      this,
      enabled,
      radius,
      blurSamples,
      shaderDirty,
    );

    const syncRecv = (o: THREE.Mesh) => {
      o.receiveShadow = enabled && !(getMeshShd(o) & 32);
      if (shaderDirty) {
        for (const mat of materialsOf(o)) if (mat) mat.needsUpdate = true;
      }
    };
    for (const m of this.meshObjects) {
      m.castShadow = enabled && !(getMeshShd(m) & 15);
      if (m.castShadow) syncShadowSide(m);
      syncRecv(m);
    }
    for (const b of this.backdropMeshes) {
      const obj = (b as {object3d?: THREE.Mesh}).object3d;
      if (obj) syncRecv(obj);
    }

    for (const l of this.localShadowLights ?? []) {
      if (l.shadow) {
        l.shadow.radius = radius;
        l.shadow.blurSamples = blurSamples;
      }
    }
    if (this.hasSceneLights) this.fitShadowCastingLight();
    this.updateLocalShadowLights(true);

    const effectiveContactIntensity =
      mode === 'off' ? 0 : this.shadowIntensity > 0 ? this.shadowIntensity : enabled ? 0.8 : 0;
    const effectiveContactSoftness =
      mode === 'pcf'
        ? Math.min(this.shadowSoftness, 0.35)
        : mode === 'pcss'
          ? Math.max(this.shadowSoftness, 1.35)
          : this.shadowSoftness;
    this.contactShadow.setParams(effectiveContactIntensity, effectiveContactSoftness);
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
      const withCreds = this.hasEnvCredentials();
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
            tex.mapping = THREE_RT.EquirectangularReflectionMapping;
            tex.colorSpace = THREE_RT.SRGBColorSpace;
            resolve(tex);
          },
          undefined,
          (err) => reject(err instanceof Error ? err : new Error(String(err))),
        );
      });
    }
    const tex = new THREE_RT.Texture(src);
    tex.mapping = THREE_RT.EquirectangularReflectionMapping;
    tex.colorSpace = THREE_RT.SRGBColorSpace;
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
      pmrem = new THREE_RT.PMREMGenerator(this.renderer);
      this.pmremGenerator = pmrem;
      this.defaultEnvTarget = this.bakeBuiltInEnv('neutral');
      const dlOn = this.isDaylightOn();
      if (!this.customEnvTarget && !this.hasCustomEnv && !dlOn) {
        this.scene.environment = this.getActiveDefaultEnvTexture();
        this.syncSceneEnvNode();
        if (this.meshObjects.length > 0 || vPr5(this).em.length > 0) {
          this.applyDaylight();
        }
      } else if (!this.customEnvTarget && !this.hasCustomEnv && dlOn) {
        this.ensureLightingRuntimeSynced()?.onPmremReady(this, HOST_THREE);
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
      if (!this.customEnvTarget && !this.hasCustomEnv && !this.isDaylightOn()) {
        this.scene.environment = null;
        this.environmentTexture = null;
        this.syncSceneEnvNode();
      }
      this.pmremGenerator = null;
      try {
        pmrem?.dispose();
      } catch {
        // Ignore cleanup failure in mock environments
      }
    }
  }

  private hasEnvCredentials(): boolean {
    return Boolean(
      this.container?.hasAttribute?.('with-credentials') &&
        this.container?.getAttribute?.('with-credentials') !== 'false',
    );
  }

  private envUrlKey(src: string | HTMLImageElement | ImageBitmap | null): string | null {
    if (typeof src !== 'string') return null;
    const t = src.trim();
    const rc = getSharedRegistry().resourceCacheHost;
    return rc && t && !rc.isLargeDataUri(t)
      ? rc.resolveCacheKey(t, this.hasEnvCredentials() ? 'include' : 'same-origin')
      : null;
  }

  private disposeUncachedEnvTarget(rt: THREE.WebGLRenderTarget | null): void {
    if (rt && rt !== this.customEnvTarget && !this.envPmremCache?.hasValue(rt)) rt.dispose();
  }

  private disposeUncachedSkybox(tx: THREE.Texture | null): void {
    if (
      tx &&
      tx !== this.customSkyboxTexture &&
      tx !== this.scene?.environment &&
      !this.skyboxTexCache?.hasValue(tx)
    ) {
      tx.dispose();
    }
  }

  private disposeEnvCaches(): void {
    const curEnv = this.customEnvTarget;
    this.customEnvTarget = null;
    if (curEnv && this.scene?.environment === curEnv.texture) {
      this.scene.environment = null;
      this.environmentTexture = null;
      this.syncSceneEnvNode();
    }
    if (curEnv && !this.envPmremCache?.hasValue(curEnv)) curEnv.dispose();
    this.envPmremCache?.clear();
    this.disposeGroundedSkybox();
    const curSky = this.customSkyboxTexture;
    this.customSkyboxTexture = null;
    this.customSkyboxKey = null;
    if (this.scene?.environment === curSky) {
      this.scene.environment = null;
      this.syncSceneEnvNode();
    }
    if (curSky && !this.skyboxTexCache?.hasValue(curSky)) curSky.dispose();
    this.skyboxTexCache?.clear();
  }

  /** Clears per-renderer GPU PMREM & skybox caches without disposing active textures. */
  public clearEnvironmentCache(): void {
    this.customSkyboxKey = null;
    this.envPmremCache?.clear();
    this.skyboxTexCache?.clear();
  }

  private bindCustomEnvTarget(rt: THREE.WebGLRenderTarget): void {
    const prev = this.customEnvTarget;
    this.hasCustomEnv = true;
    this.customEnvTarget = rt;
    this.scene.environment = rt.texture;
    this.environmentTexture = rt.texture;
    this.syncSceneEnvNode();
    this.applyDaylight();
    this.disposeUncachedEnvTarget(prev);
  }

  private applyCustomEnvTexture(
    tex: THREE.Texture,
    disposeInput: boolean,
    cacheKey?: string | null,
  ): void {
    if (this.pmremGenerator) {
      const hit = cacheKey ? this.envPmremCache?.get(cacheKey) : undefined;
      if (hit) {
        if (disposeInput) tex.dispose();
        this.bindCustomEnvTarget(hit);
        return;
      }
      let rt: THREE.WebGLRenderTarget;
      try {
        rt = this.pmremGenerator.fromEquirectangular(tex);
      } finally {
        if (disposeInput) tex.dispose();
      }
      this.bindCustomEnvTarget(rt);
      if (cacheKey) this.envPmremCache?.set(cacheKey, rt, 1);
      return;
    }
    const prevCustom = this.customEnvTarget;
    this.hasCustomEnv = true;
    this.customEnvTarget = null;
    this.scene.environment = tex;
    this.environmentTexture = tex;
    this.syncSceneEnvNode();
    this.applyDaylight();
    this.disposeUncachedEnvTarget(prevCustom);
  }

  private restoreDefaultEnv(): void {
    const prevCustom = this.customEnvTarget;
    this.customEnvTarget = null;
    this.hasCustomEnv = false;
    const dlEnvTex =
      this.isDaylightOn()
        ? getSharedRegistry().lightingRuntimeHost?.getDaylightEnvTexture(this) ?? null
        : null;
    this.scene.environment = dlEnvTex ?? this.getActiveDefaultEnvTexture();
    this.environmentTexture = this.scene.environment;
    this.syncSceneEnvNode();
    this.applyDaylight();
    this.disposeUncachedEnvTarget(prevCustom);
  }

  private allowRemoteTexture(
    src: string | HTMLImageElement | ImageBitmap,
    feature: string,
  ): boolean {
    if (typeof src !== 'string') return true;
    const low = src.trim().toLowerCase();
    if (low.startsWith('data:') || low.startsWith('blob:')) return true;
    return checkPluginCapability(this.container, 'remote_content', feature, {
      url: src,
    });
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
    if (!isEmpty && !builtInKeyword && !this.allowRemoteTexture(src, 'environmentTexture')) {
      return;
    }
    this.environmentSource = isEmpty ? null : builtInKeyword ?? src;
    await this.backendReadyPromise;
    if (this.destroyed || seq !== this.envLoadSeq) return;
    if (isEmpty || builtInKeyword) {
      // `<model-viewer>` parity: when `environment-image` is unset (empty/null,
      // not explicit `'neutral'`/`'legacy'`), fall back to `skybox-image` if set.
      if (isEmpty && this.customSkyboxTexture) {
        this.applyCustomEnvTexture(this.customSkyboxTexture, false, this.customSkyboxKey);
      } else {
        this.restoreDefaultEnv();
      }
      this.applyEffectiveExposure();
      this.render();
      return;
    }
    const key = this.envUrlKey(src);
    if (key && this.pmremGenerator) {
      const hit = this.envPmremCache?.get(key);
      if (hit) {
        this.bindCustomEnvTarget(hit);
        this.applyEffectiveExposure();
        this.render();
        return;
      }
      if (this.customSkyboxKey === key && this.customSkyboxTexture) {
        this.applyCustomEnvTexture(this.customSkyboxTexture, false, key);
        this.applyEffectiveExposure();
        this.render();
        return;
      }
    }
    const envGen = this.envPmremCache?.generation ?? 0;
    const tex = await this.loadEquirectTexture(src);
    if (this.destroyed || seq !== this.envLoadSeq) {
      tex.dispose();
      return;
    }
    const cacheKey =
      key && !tex.userData?.noStore && this.envPmremCache?.generation === envGen ? key : null;
    this.applyCustomEnvTexture(tex, true, cacheKey);
    this.applyEffectiveExposure();
    this.render();
  }

  public async setSkyboxImage(
    src: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> {
    const seq = ++this.skyboxLoadSeq;
    const isEmpty = !src || (typeof src === 'string' && !src.trim());
    if (isEmpty) {
      const prevSky = this.customSkyboxTexture;
      this.customSkyboxTexture = null;
      this.customSkyboxKey = null;
      const lHost = this.ensureLightingRuntimeSynced();
      if (lHost) {
        lHost.onSkyboxChanged(this, false, HOST_THREE);
      } else {
        this.scene.background = null;
      }
      this.skyboxTexture = null;
      if (this.environmentSource === null) {
        this.restoreDefaultEnv();
      }
      this.disposeUncachedSkybox(prevSky);
      this.updateGroundedSkybox();
      this.applyEffectiveExposure();
      this.render();
      return;
    }
    if (!this.allowRemoteTexture(src, 'skyboxTexture')) {
      return;
    }
    await this.backendReadyPromise;
    if (this.destroyed || seq !== this.skyboxLoadSeq) return;
    const key = this.envUrlKey(src);
    const skyGen = this.skyboxTexCache?.generation ?? 0;
    const envGen = this.envPmremCache?.generation ?? 0;
    let noStore = false;
    let tex = key ? this.skyboxTexCache?.get(key) : undefined;
    if (!tex) {
      tex = await this.loadEquirectTexture(src);
      if (this.destroyed || seq !== this.skyboxLoadSeq) {
        tex.dispose();
        return;
      }
      noStore = Boolean(tex.userData?.noStore);
      // Match `<model-viewer>` skybox tone mapping & exposure: Three.js skips
      // tone mapping on `SRGBColorSpace` scene backgrounds, whereas upstream
      // `HDRJPGLoader` supplies linear `HalfFloatType` textures for LDR skyboxes.
      if (tex.colorSpace === THREE_RT.SRGBColorSpace && tex.image) {
        const linearTex = srgbImageToLinearHalfTexture(tex.image);
        if (linearTex) {
          tex.dispose();
          tex = linearTex;
        }
      }
    }
    const skyKey = key && !noStore && this.skyboxTexCache?.generation === skyGen ? key : null;
    const envKey = key && !noStore && this.envPmremCache?.generation === envGen ? key : null;
    const prevSky = this.customSkyboxTexture;
    this.customSkyboxTexture = tex;
    this.customSkyboxKey = skyKey;
    this.ensureLightingRuntimeSynced()?.onSkyboxChanged(this, true, HOST_THREE);
    this.scene.background = tex;
    this.skyboxTexture = tex;
    if (this.environmentSource === null) {
      this.applyCustomEnvTexture(tex, false, envKey);
    }
    // Dispose uncached prevSky BEFORE inserting into skyboxTexCache so evicting prevSky never double-disposes.
    this.disposeUncachedSkybox(prevSky);
    if (skyKey && this.skyboxTexCache && !this.skyboxTexCache.hasValue(tex)) {
      const img = tex.image as {data?: {byteLength?: number}; width?: number; height?: number} | null;
      const bytes = img?.data?.byteLength || (img?.width || 0) * (img?.height || 0) * 4 || 1;
      this.skyboxTexCache.set(skyKey, tex, bytes);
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

  /**
   * Prepares a clean, optionally supersampled single-frame capture (WebGL2 & WebGPU), guarding
   * against re-entrant captures and deferring viewport resizes until the returned `restore()`
   * callback executes. Returns `null` if destroyed or a capture is already in progress.
   */
  public beginCapture(opts?: CaptureOptions): (() => void) | null {
    if (this.destroyed || this.inCapture || this.inRender || this.backendReady === false) return null;
    if (this.pendingPixelRatioSync) {
      this.syncPixelRatio(undefined, undefined, false);
    }
    const preCaptureDpr = this.getEffectiveDpr?.() ?? 1;
    const preCaptureTier = this.adaptiveQuality?.tier ?? 0;
    this.inCapture = true;
    const fullDpr = this.getEffectiveDpr?.() ?? 1;
    const sized =
      opts != null &&
      (opts.scale !== undefined ||
        opts.width !== undefined ||
        opts.height !== undefined ||
        opts.maxDimension !== undefined);
    // tslint:disable-next-line:no-any
    const r = this.renderer as any;
    const cam = this.camera;
    const canResize = sized && Boolean(r && cam);
    const needsFullDpr = !canResize && Boolean(r) && fullDpr > preCaptureDpr + 1e-4;
    const resizedForCapture = canResize || needsFullDpr;
    const prevDpr = resizedForCapture ? (r.getPixelRatio?.() ?? preCaptureDpr) : 1;
    const safeDpr = prevDpr > 0 && Number.isFinite(prevDpr) ? prevDpr : 1;
    const prevW =
      this.lastCssWidth ||
      this.canvas?.clientWidth ||
      (this.canvas?.width ? this.canvas.width / safeDpr : 300);
    const prevH =
      this.lastCssHeight ||
      this.canvas?.clientHeight ||
      (this.canvas?.height ? this.canvas.height / safeDpr : 150);
    const prevAspect = cam?.aspect ?? 1;
    const prevFov = cam?.fov ?? 45;
    const prevProj = canResize && this.projMatrix?.slice ? this.projMatrix.slice() : null;
    const pr5 = vPr5(this);
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      this.captureHold = false;
      try {
        if (canResize) {
          this.lastCssWidth = prevW;
          this.lastCssHeight = prevH;
          cam.aspect = prevAspect;
          cam.fov = prevFov;
          this.applyCameraLensShift?.();
          cam.updateProjectionMatrix?.();
          if (prevProj) this.projMatrix?.set?.(prevProj);
        }
        if (resizedForCapture && !this.destroyed) {
          try {
            r.setPixelRatio?.(prevDpr);
            r.setSize?.(prevW, prevH, false);
            const [pxW, pxH] = viewPxSize(this, prevDpr, prevW, prevH);
            pr5.ec?.setSize?.(pxW, pxH, false);
            pr5.er?.resize?.(pxW, pxH);
          } finally {
            this.planarMirrors?.invalidate?.();
          }
        }
      } finally {
        this.inCapture = false;
        if (!this.destroyed) {
          this.applyTransmissionScale?.(
            this.getAdaptiveQualityState?.().transmissionScale ?? 1.0,
          );
          if (this.capturePendingResize) {
            this.capturePendingResize = false;
            this.resize();
          }
          if (resizedForCapture) this.render();
          else if (this.renderDirty) this.requestRender();
        }
      }
    };
    try {
      if (canResize) {
        const bgl = r.backend?.gl;
        const cands = [
          r.backend?.device?.limits?.maxTextureDimension2D,
          r.capabilities?.maxTextureSize,
          r.capabilities?.maxRenderbufferSize,
          bgl?.getParameter?.(0x0d33),
          bgl?.getParameter?.(0x84e8),
        ].filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
        const devMax = cands.length > 0 ? Math.min(...cands) : 4096;
        const [outW, outH] = resolveCaptureDimensions(prevW, prevH, opts, devMax);
        this.lastCssWidth = outW;
        this.lastCssHeight = outH;
        r.setPixelRatio?.(1);
        r.setSize?.(outW, outH, false);
        pr5.ec?.setSize?.(outW, outH, false);
        pr5.er?.resize?.(outW, outH);
        cam.aspect = outW / outH;
        this.applyCameraLensShift?.();
        cam.updateProjectionMatrix?.();
        if (cam.projectionMatrix?.elements) this.projMatrix?.set?.(cam.projectionMatrix.elements);
        this.planarMirrors?.invalidate?.();
      } else if (needsFullDpr) {
        r.setPixelRatio?.(fullDpr);
        r.setSize?.(prevW, prevH, false);
        const [pxW, pxH] = viewPxSize(this, fullDpr, prevW, prevH);
        pr5.ec?.setSize?.(pxW, pxH, false);
        pr5.er?.resize?.(pxW, pxH);
        this.planarMirrors?.invalidate?.();
      } else if (preCaptureTier > 0) {
        this.planarMirrors?.invalidate?.();
      }
      this.flushDaylightIbl?.();
      this.render();
      this.captureHold = true;
      return restore;
    } catch (e) {
      restore();
      throw e;
    }
  }

  public setMaxDpr(maxDpr: number | null | undefined): void {
    this.maxDprOverride =
      typeof maxDpr === 'number' && Number.isFinite(maxDpr) && maxDpr > 0
        ? Math.max(0.25, Math.min(4, maxDpr))
        : null;
    this.maxDpr = this.maxDprOverride ?? this.getQualityPresetConfig?.().maxDpr ?? 2;
    const ctrl = this.adaptiveQuality;
    if (ctrl && ctrl.tier >= 3) {
      const prevDpr = this.dynamicDprScale ?? 1.0;
      const res = ctrl.setTier(ctrl.tier, this.getBaseDpr(), this.minRenderScale());
      this.dynamicDprScale = res.state.dprScale;
      if (res.dprChanged || Math.abs(this.dynamicDprScale - prevDpr) > 1e-4) {
        this.emitQualityChange(res, false, undefined, undefined, prevDpr);
      }
    }
    this.resize();
  }

  public getMaxDpr(): number {
    return this.maxDpr;
  }

  public setTextureAnisotropy(anisotropy: number | null | undefined): void {
    this.textureAnisotropyOverride =
      typeof anisotropy === 'number' && Number.isFinite(anisotropy) ? anisotropy : null;
    this.textureAnisotropy =
      this.textureAnisotropyOverride ?? this.getQualityPresetConfig?.().textureAnisotropy ?? 8;
    this.applyTextureAnisotropy();
    this.planarMirrors?.invalidate();
    this.requestRender();
  }

  public getTextureAnisotropy(): number {
    return this.textureAnisotropy;
  }

  private applyTextureAnisotropy(root?: THREE.Object3D): void {
    for (const r of root ? [root] : [this.modelRoot, this.backdropRoot]) {
      applyTextureAnisotropyToRoot(r, this.textureAnisotropy, this.renderer);
    }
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

    for (const entry of this.meshes) {
      const m = entry?.object3d as THREE.Object3D | undefined;
      if (!m) continue;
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

  private activeSectionPlane() {
    if (this.overrideSectionPlane) return this.overrideSectionPlane;
    return BUNDLED_HOSTS
      ? getSharedRegistry().resolveSectionPlane!(this)
      : getSharedRegistry().resolveSectionPlane?.(this) ?? null;
  }

  private applySectionPlaneFromElement(): void {
    const active = this.activeSectionPlane();
    const enabled = Boolean(
      active &&
        ('enabled' in active ? (active as {enabled?: boolean}).enabled !== false : true),
    );
    const clippingRoot = this.modelRoot as THREE.Group & {
      isClippingGroup?: boolean;
      enabled?: boolean;
      clipShadows?: boolean;
      clippingPlanes?: THREE.Plane[];
    };
    if (!enabled || !active) {
      if (this.clippingActive) {
        this.planarMirrors?.invalidate();
        this.invalidateShadowMap();
      }
      this.clippingActive = false;
      if (HAS_WEBGPU && clippingRoot?.isClippingGroup) {
        clippingRoot.enabled = false;
        clippingRoot.clippingPlanes = [];
      }
      for (const m of this.meshObjects) {
        const mats = materialsOf(m);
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
      new THREE_RT.Vector3(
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
      this.invalidateShadowMap();
    }
    const planes = [this.clippingPlane];
    if (HAS_WEBGPU && clippingRoot?.isClippingGroup) {
      clippingRoot.enabled = true;
      clippingRoot.clipShadows = true;
      clippingRoot.clippingPlanes = planes;
    }
    for (const m of this.meshObjects) {
      const mats = materialsOf(m);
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

  /** Short-key bridge for the `meshHover` host (`three-live/interactivity`). */
  private hoverBridge(): MeshHoverBridge {
    return (this.hoverBr ??= {
      d: () => this.destroyed,
      b: () => this.destroyed || this.activePointers.size > 0 || this.dragging,
      t: () => this.disableTap,
      l: () => this.hydrateLateInteractivity?.(),
    });
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.interactive) return;
    getSharedRegistry().meshHover?.move(this, e, this.hoverBridge());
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
        const sm = (this.container?.getAttribute?.('spatial-measure') ?? '')
          .trim()
          .toLowerCase();
        const tapeActive = sm === 'tape' || sm === 'both' || sm === 'all';
        if (!tapeActive) {
          const hit = this.raycastFromScreenPoint(e.clientX, e.clientY);
          if (hit) {
            // Orbit-mode taps drive plugin selection (KHR_interactivity
            // `pointer/onSelect`, etc.). Walk/fly mode turns `interactive` off
            // and dispatches `onMeshSelect` itself, so this never double-fires.
            this.hydrateLateInteractivity?.();
            if (this.destroyed) return;
            const eye = this.camera?.position;
            const select =
              e.pointerType === 'touch' && eye
                ? {...hit, touchEye: [eye.x, eye.y, eye.z]}
                : hit;
            for (const plugin of getRegisteredPlugins()) {
              plugin.onMeshSelect?.(this, select);
            }
            this.opts.onMeshClick?.(hit);
          } else if (e.pointerType === 'touch' && this.camera?.position) {
            // `raycastFromScreenPoint` just aimed `raycaster` at the tap.
            const d = this.raycaster.ray.direction;
            const eye = this.camera.position;
            for (const plugin of getRegisteredPlugins()) {
              plugin.onTapMiss?.(this, {touchEye: [eye.x, eye.y, eye.z], dir: [d.x, d.y, d.z]});
            }
          }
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
