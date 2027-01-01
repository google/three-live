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
 * @fileoverview Renderer-independent glTF/GLB parsing, packing, tone-mapping,
 * lighting extraction, decoder registry, and shared viewer option types.
 *
 * Extracted from `three-view.ts` so `<three-live>`, `three-convert.ts`,
 * `three-xr.ts`, `three-author.ts`, and `ThreeJsView` have zero runtime
 * dependency on the legacy `ThreeView` WebGL2 renderer.
 */

import {LOG_PREFIX_LOWER} from './brand';
import {
  resolveDracoDecoderLocation,
  resolveKtx2TranscoderLocation,
} from './decoder-locations';
import {resolveNodeWorldMatrices} from './math';
import type {RawImage} from './raw-image';
import {
  type AmbientOcclusionMode,
  type AmbientOcclusionQuality,
  getSharedRegistry,
  registeredPlugins,
  type ShadowMapsMode,
} from './plugin';

export interface HitDetail {
  meshIndex: number;
  meshName: string;
  nodeIndex?: number;
  distance: number;
  hitPoint: [number, number, number];
  normal: [number, number, number];
  screenX: number;
  screenY: number;
  /** Bounded, sanitized copy of the picked node's glTF `extras` / `userData` (treated as untrusted). */
  extras?: Record<string, unknown>;
  /** Zero-based instance index when picking an `InstancedMesh` (`EXT_mesh_gpu_instancing`). */
  instanceId?: number;
  /** Optional per-instance identifier resolved from `extras.instanceIds[instanceId]`. */
  instanceTag?: string;
  /** World-space eye position, set only for finger taps so small targets can allow a near miss. */
  touchEye?: [number, number, number];
}

const FORBIDDEN_EXTRA_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Sanitizes and bounds untrusted node `extras` / `userData` for inclusion in
 * selection events: strips prototype-pollution and internal `__tl*` keys,
 * limits recursion depth (`6`), total values (`64`), string length (`512`),
 * and serialized JSON byte budget (`4096`).
 */
export function sanitizeSelectionExtras(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  let budget = 64;
  const clone = (val: unknown, depth: number): unknown => {
    if (budget <= 0 || depth > 6) return undefined;
    if (val === null || typeof val === 'boolean') {
      budget--;
      return val;
    }
    if (typeof val === 'number') {
      budget--;
      return Number.isFinite(val) ? val : null;
    }
    if (typeof val === 'string') {
      budget--;
      return val.length > 512 ? val.slice(0, 512) : val;
    }
    if (Array.isArray(val)) {
      budget--;
      const arr: unknown[] = [];
      for (const item of val) {
        if (budget <= 0 || arr.length >= 32) break;
        const c = clone(item, depth + 1);
        if (c !== undefined) arr.push(c);
      }
      return arr;
    }
    if (typeof val === 'object') {
      budget--;
      const out: Record<string, unknown> = Object.create(null);
      for (const key of Object.keys(val as Record<string, unknown>)) {
        if (budget <= 0) break;
        if (
          FORBIDDEN_EXTRA_KEYS.has(key) ||
          key.startsWith('__tl') ||
          key.length > 128
        ) {
          continue;
        }
        const c = clone((val as Record<string, unknown>)[key], depth + 1);
        if (c !== undefined) out[key] = c;
      }
      return Object.keys(out).length > 0 ? out : undefined;
    }
    return undefined;
  };
  const result = clone(raw, 0) as Record<string, unknown> | undefined;
  if (!result || Object.keys(result).length === 0) return undefined;
  try {
    const json = JSON.stringify(result);
    if (json.length > 4096) {
      return {_truncated: true, _bytes: json.length};
    }
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export interface CameraDetail {
  theta: number;
  phi: number;
  zoom: number;
  distance: number;
  source?: 'user-interaction' | 'automatic' | 'none';
}

export type CameraChangeHandler = (cam: CameraDetail) => void;

export interface AnimationChannel {
  nodeIndex: number;
  path: 'translation' | 'rotation' | 'scale';
  times: Float32Array;
  values: Float32Array;
  interpolation: 'LINEAR' | 'STEP';
}

export interface AnimationClip {
  name: string;
  duration: number;
  channels: AnimationChannel[];
}

export type DecoderType = 'draco' | 'meshopt' | 'ktx2';

export interface MeshDecoder {
  decodePrimitive(
    // tslint:disable-next-line:no-any
    gltf: any,
    // tslint:disable-next-line:no-any
    primitive: any,
    bin: ArrayBuffer,
  ): void | Promise<void>;
  decodeBufferViews?(gltf: unknown, glbData: GLBData): void;
}

export interface OrbitLimits {
  minTheta?: number;
  maxTheta?: number;
  minPhi?: number;
  maxPhi?: number;
  minDistance?: number;
  maxDistance?: number;
}

/** Supported tone mapping curves for `<three-live>` and web renderers. */
export type ToneMappingMode = 'neutral' | 'aces' | 'agx' | 'reinhard' | 'none';

const TONE_MAPPING_MODES: readonly ToneMappingMode[] = [
  'neutral',
  'reinhard',
  'none',
  'aces',
  'agx',
];

/**
 * Normalizes a host-supplied tone-mapping value (case-insensitive, trimmed).
 * Unknown, empty, or missing values fall back to `'neutral'`, matching the
 * Kotlin and Swift evaluators.
 */
export function normalizeToneMapping(v: unknown): ToneMappingMode {
  const s = String(v ?? '')
    .trim()
    .toLowerCase() as ToneMappingMode;
  return TONE_MAPPING_MODES.includes(s) ? s : 'neutral';
}

/**
 * Maps a tone-mapping mode to the `uToneMapping` index used by
 * `applyToneMapping` (`neutral=0`, `reinhard=1`, `none=2`, `aces=3`, `agx=4`).
 */
export function toneMappingShaderIndex(mode: unknown): number {
  return TONE_MAPPING_MODES.indexOf(normalizeToneMapping(mode));
}

export interface ViewOptions {
  canvas?: HTMLCanvasElement;
  clearColor?: [number, number, number, number];
  autoRotate?: boolean;
  autoRotateSpeed?: number;
  autoRotateDelay?: number;
  autoStart?: boolean;
  /** Maximum devicePixelRatio cap for the backing canvas (0.25..4, default 2). */
  maxDpr?: number;
  /** Maximum anisotropic texture filtering cap (1..16, default 8; clamped to device max). */
  textureAnisotropy?: number;
  /** Enable default-framebuffer MSAA (defaults to `true`; `false` on `quality="low"`). */
  antialias?: boolean;
  /** Retain the WebGL2 drawing buffer after presentation (default `false`). */
  preserveDrawingBuffer?: boolean;
  exposure?: number | 'auto';
  /** Minimum automatic exposure clamp (`0.05..10.0`, default `0.35`). */
  exposureMin?: number;
  /** Maximum automatic exposure clamp (`0.05..10.0`, default `2.5`). */
  exposureMax?: number;
  /** Eye adaptation speed (`0.1..10.0`, default `1.5`). */
  exposureSpeed?: number;
  /** Physical time-of-day (`0..24`, named preset, or `'off'`). */
  timeOfDay?: string | number | null;
  /** Declarative lighting mood preset (name, hour, JSON string, or MoodPresetInput). */
  mood?: string | number | Record<string, unknown> | null;
  /** Solar compass azimuth in degrees (`0..360`, default `145`). */
  sunAzimuth?: number;
  /** Daylight-dependent lamp switching mode (`'auto' | 'all-punctual' | 'on' | 'off'`). */
  daylightLamps?: 'auto' | 'all-punctual' | 'on' | 'off';
  /** Procedural equirectangular sky mode (`'gradient' | 'atmospheric' | 'twilight'`). */
  sky?: string | null;
  /** Procedural sky fBM cloud cover (`0..1`). */
  skyClouds?: number | string | null;
  /** White-balanced neutral IBL desaturation (`0..1`). */
  iblNeutrality?: number | string | null;
  /** Warm-neutral IBL ground hemisphere lift (`0..0.5`). */
  iblGroundLift?: number | string | null;
  /** Geographic solar latitude (`-90..90`). */
  solarLatitude?: number | string | null;
  /** Geographic solar longitude (`-180..180`). */
  solarLongitude?: number | string | null;
  /** Geographic solar ISO date (`'YYYY-MM-DD'`) or day-of-year (`1..366`). */
  solarDate?: string | number | null;
  /** Geographic solar timezone UTC offset in hours (`-14..14`). */
  solarTz?: number | string | null;
  /** Alias for `solarTz` (`-14..14` UTC offset hours). */
  solarTzOffset?: number | string | null;
  /** Compass north yaw in degrees (`0`: `-Z` is North). */
  northYaw?: number | string | null;
  /** Enable synchronous per-shader WebGL/WebGPU error checks (default `false`). */
  checkShaderErrors?: boolean;
  /** Distance fog attribute string (`'linear #dbe8f2 65 240'`, `'exp2 #dbe8f2 0.008'`, `'none'`) or object. */
  fog?: string | Record<string, unknown> | null;
  shadowIntensity?: number;
  shadowSoftness?: number;
  shadowMaps?: ShadowMapsMode;
  maxLocalShadowLights?: number;
  /** Declarative rendering quality preset (`'auto' | 'low' | 'medium' | 'high' | 'ultra'`). */
  quality?: import('./adaptive-quality').QualityPreset;
  /** Max active non-shadow local punctual lights (`0..128`, `null` = unlimited, `undefined` = inherit preset). */
  maxActiveLocalLights?: number | null;
  ambientOcclusion?: AmbientOcclusionMode;
  ambientOcclusionIntensity?: number;
  ambientOcclusionRadius?: number | 'auto';
  ambientOcclusionQuality?: AmbientOcclusionQuality;
  toneMapping?: ToneMappingMode;
  environmentImage?: string | HTMLImageElement | ImageBitmap | null;
  autoplay?: boolean;
  animationName?: string;
  variantName?: string;
  fieldOfView?: number;
  distanceMode?: 'auto' | 'relative' | 'absolute';
  cameraFitFill?: number;
  cameraTarget?: [number, number, number];
  minCameraOrbit?: {theta?: number; phi?: number; distance?: number};
  maxCameraOrbit?: {theta?: number; phi?: number; distance?: number};
  camera?: {
    theta?: number;
    phi?: number;
    distance?: number;
    zoom?: number;
  };
  onMeshClick?: (hit: HitDetail) => void;
  onCameraChange?: CameraChangeHandler;
  /** `<model-viewer>` `render-scale` event detail whenever the drawn DPR or quality tier changes. */
  onRenderScale?: (detail: RenderScaleDetail) => void;
  /** Emitted when the adaptive quality ladder transitions tiers or settles to Tier 0. */
  onQualityChange?: (detail: import('./adaptive-quality').QualityChangeDetail) => void;
  /** `<model-viewer>` pan reticle: `true` while a user pan gesture is active. */
  onPanChange?: (active: boolean) => void;
  /** Called after an animation mixer step (keeps surface-pinned hotspots in sync). */
  onAnimationFrame?: () => void;
  /** Called when the active material variant changes (create/rename/delete/switch). */
  onVariantChange?: (name: string | null) => void;
  /** Called when the underlying WebGPU `GPUDevice` is unexpectedly lost. */
  onDeviceLost?: (info: {reason?: string; message?: string}) => void;
  /** Called when WebGPU initialization silently degrades to the WebGL2 backend without a device-lost event. */
  onBackendFallback?: (info: {from: 'webgpu'; to: 'webgl2'; reason: string}) => void;
}

/** `render-scale` event detail (`<model-viewer>` parity). */
export interface RenderScaleDetail {
  reportedDpr: number;
  renderedDpr: number;
  minimumDpr: number;
  pixelWidth: number;
  pixelHeight: number;
  reason: string;
  /** Active adaptive quality ladder tier (`0..4`). */
  qualityTier?: number;
  /** Smoothed GPU-paced frame duration (ms). */
  frameMs?: number;
  /** Smoothed frames per second (`1000 / frameMs`, or `0` before sampling). */
  fps?: number;
}

/** Shadow map parameters parsed from `KHR_lights_punctual` or `sceneToCanvas3D` lights. */
export interface LightShadowGpu {
  cast: boolean;
  mapSize?: number;
  bias?: number;
  normalBias?: number;
  radius?: number;
  lightSize?: number;
}

export interface LightGpu {
  name?: string;
  type: 'ambient' | 'directional' | 'point' | 'spot' | 'hemisphere';
  color: [number, number, number];
  groundColor?: [number, number, number];
  intensity: number;
  position?: [number, number, number];
  direction?: [number, number, number];
  range?: number;
  innerConeAngle?: number;
  outerConeAngle?: number;
  nodeIndex?: number;
  shadow?: LightShadowGpu;
  rectAreaLight?: {width: number; height: number; luminance?: number};
  decay?: number;
  xr?: Record<string, unknown>;
  worldSpace?: boolean;
}

export interface GLBData {
  // tslint:disable-next-line:no-any
  gltf: any;
  bin: ArrayBuffer;
  lights?: LightGpu[];
  animations?: AnimationClip[];
  animationsParsed?: boolean;
  exposure?: number;
  environmentIntensity?: number;
  /**
   * Raw RGBA8 pixels for `gltf.images[i]` (structured sandbox transfer). Those
   * images carry no `uri`; `packGLBDataToArrayBuffer` / `materializeRawImages`
   * re-encode them as PNG data URIs when a strict glTF document is needed.
   */
  rawImages?: ReadonlyArray<RawImage | null | undefined>;
}

export interface HostSceneLimits {
  readonly maxMeshes: number;
  readonly maxTextures: number;
  readonly maxVertices: number;
  readonly maxIndices: number;
}

/** Ceilings for GLBs returned by the script sandbox. */
export const SANDBOX_HOST_SCENE_LIMITS: HostSceneLimits = Object.freeze({
  maxMeshes: 1000,
  maxTextures: 64,
  maxVertices: 1_000_000,
  maxIndices: 3_000_000,
});

export const UNBOUNDED_HOST_SCENE_LIMITS: HostSceneLimits = Object.freeze({
  maxMeshes: Infinity,
  maxTextures: Infinity,
  maxVertices: Infinity,
  maxIndices: Infinity,
});

declare const ENABLE_NATIVE_HOOKS: boolean;

export function decodeUtf8(bytes: Uint8Array): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    // tslint:disable-next-line:no-any
    const fn = (globalThis as any).__three_live_native_utf8_decode__;
    if (typeof fn === 'function') return fn(bytes);
  }
  return new TextDecoder().decode(bytes);
}

const decoders: Map<string, MeshDecoder> = getSharedRegistry().decoders;

export function registerDecoder(type: string, decoder: MeshDecoder): void {
  decoders.set(type.toLowerCase(), decoder);
}

export function getDecoder(type: string): MeshDecoder | undefined {
  return decoders.get(type.toLowerCase());
}

export interface ParseGLBOptions {
  /**
   * Skip the `extensionsRequired` decoder gate. Only for structural consumers
   * that never decode the compressed payloads (e.g. GLB -> USDA conversion,
   * which omits KTX2 textures with a TL114 diagnostic).
   */
  readonly skipRequiredDecoderCheck?: boolean;
}

export function parseGLB(
  input: ArrayBuffer | ArrayBufferView,
  opts?: ParseGLBOptions,
): GLBData {
  const buffer = ArrayBuffer.isView(input)
    ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
    : input;
  const dv = new DataView(buffer);
  if (buffer.byteLength < 12) {
    throw new Error(`Invalid GLB buffer size: ${buffer.byteLength} bytes`);
  }
  const magic = dv.getUint32(0, true);
  if (magic !== 0x46546c67) {
    const firstByte = dv.getUint8(0);
    if (
      firstByte === 0x7b ||
      firstByte === 0x20 ||
      firstByte === 0x0a ||
      firstByte === 0x0d
    ) {
      throw new Error(
        `${LOG_PREFIX_LOWER} Multi-file JSON .gltf is not supported for performance reasons. Please pack your asset into a single binary .glb file.`,
      );
    }
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)}`);
  }
  const version = dv.getUint32(4, true);
  if (version !== 2) {
    throw new Error(`Unsupported GLB version: ${version}`);
  }
  const totalLength = dv.getUint32(8, true);

  let offset = 12;
  // tslint:disable-next-line:no-any
  let jsonChunk: any = null;
  let binChunk: ArrayBuffer | null = null;

  while (offset + 8 <= totalLength && offset + 8 <= buffer.byteLength) {
    const chunkLength = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const chunkDataOffset = offset + 8;

    if (chunkDataOffset + chunkLength > buffer.byteLength) {
      throw new Error(
        `Truncated GLB chunk: required ${chunkDataOffset + chunkLength} bytes, buffer has ${buffer.byteLength}`,
      );
    }

    if (chunkType === 0x4e4f534a) {
      const jsonBytes = new Uint8Array(buffer, chunkDataOffset, chunkLength);
      const jsonStr = decodeUtf8(jsonBytes);
      jsonChunk = JSON.parse(jsonStr, (key, value) =>
        key === '__proto__' || key === 'constructor' || key === 'prototype'
          ? undefined
          : value,
      );
    } else if (chunkType === 0x004e4942) {
      binChunk = buffer.slice(chunkDataOffset, chunkDataOffset + chunkLength);
    }
    offset = chunkDataOffset + chunkLength;
  }

  if (!jsonChunk) {
    throw new Error('Missing JSON chunk in GLB');
  }

  const reg = getSharedRegistry();
  const hasConfiguredDecoder = (kind: 'draco' | 'meshopt' | 'ktx2'): boolean => {
    if (getDecoder(kind)) return true;
    if (kind === 'draco') return Boolean(resolveDracoDecoderLocation());
    if (kind === 'ktx2') {
      return Boolean(
        reg.ktx2Loader ||
          (reg.ktx2DefaultLoader && resolveKtx2TranscoderLocation()),
      );
    }
    if (kind === 'meshopt') {
      return Boolean(reg.meshoptDecoder || reg.meshoptDecoderLocation?.trim());
    }
    return false;
  };
  const extensionsRequired: string[] = jsonChunk.extensionsRequired || [];
  for (const [ext, kind] of [
    ['KHR_draco_mesh_compression', 'draco'],
    ['EXT_meshopt_compression', 'meshopt'],
    ['KHR_meshopt_compression', 'meshopt'],
    ['KHR_texture_basisu', 'ktx2'],
  ] as const) {
    if (
      !opts?.skipRequiredDecoderCheck &&
      extensionsRequired.includes(ext) &&
      !hasConfiguredDecoder(kind)
    ) {
      throw new Error(
        `Model requires ${ext}. Register a decoder via ThreeLiveElement.registerDecoder('${kind}', decoder).`,
      );
    }
  }

  const bin = binChunk || new ArrayBuffer(0);
  const glbData: GLBData = {
    gltf: jsonChunk,
    bin,
    animations: [],
    animationsParsed: false,
  };
  for (const plugin of registeredPlugins) {
    plugin.onParseGLB?.(glbData);
  }
  return glbData;
}

/**
 * Serializes `{ gltf, bin }` back into a valid binary `.glb` `ArrayBuffer`
 * so `THREE.GLTFLoader.parse()` can ingest `GLBData` directly.
 */
export function packGLBDataToArrayBuffer(input: GLBData): ArrayBuffer {
  const glbData = input.rawImages?.length
    ? ((getSharedRegistry().materializeRawImages?.(input) ?? input) as GLBData)
    : input;
  const jsonStr = JSON.stringify(glbData.gltf ?? {});
  const jsonBytes = new TextEncoder().encode(jsonStr);
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonChunkLen = jsonBytes.byteLength + jsonPad;

  const binBytes = glbData.bin
    ? new Uint8Array(glbData.bin)
    : new Uint8Array(0);
  const binPad = (4 - (binBytes.byteLength % 4)) % 4;
  const binChunkLen = binBytes.byteLength + binPad;
  const hasBin = binBytes.byteLength > 0;

  const totalLen = 12 + 8 + jsonChunkLen + (hasBin ? 8 + binChunkLen : 0);
  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const u8 = new Uint8Array(out);

  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);

  let offset = 12;
  view.setUint32(offset, jsonChunkLen, true);
  view.setUint32(offset + 4, 0x4e4f534a, true);
  offset += 8;
  u8.set(jsonBytes, offset);
  for (let i = 0; i < jsonPad; i++) u8[offset + jsonBytes.byteLength + i] = 0x20;
  offset += jsonChunkLen;

  if (hasBin) {
    view.setUint32(offset, binChunkLen, true);
    view.setUint32(offset + 4, 0x004e4942, true);
    offset += 8;
    u8.set(binBytes, offset);
    for (let i = 0; i < binPad; i++) u8[offset + binBytes.byteLength + i] = 0x00;
  }

  return out;
}

/** Extracts `KHR_lights_punctual` lights resolved with node world transforms. */
export function extractKhrLights(
  // tslint:disable-next-line:no-any
  gltf: any,
  nodeWorldMatrices = resolveNodeWorldMatrices(gltf),
): LightGpu[] {
  const rawLights = gltf?.extensions?.KHR_lights_punctual?.lights;
  if (!Array.isArray(rawLights)) return [];
  const lights: LightGpu[] = [];
  const seen = new Set<number>();
  const pushKhr = (
    // tslint:disable-next-line:no-any
    rl: any,
    wm?: Float32Array,
    nShadow?: LightShadowGpu,
    nName?: string,
    nodeIndex?: number,
    // tslint:disable-next-line:no-any
    nXr?: any,
  ) => {
    const t = rl.type;
    const type =
      t === 'directional' || t === 'point' || t === 'spot' ? t : 'ambient';
    const zx = wm ? wm[8] : -0.5;
    const zy = wm ? wm[9] : -1;
    const zz = wm ? wm[10] : -0.8;
    const zl = Math.hypot(zx, zy, zz) || 1;
    const shadow = rl.extras?.shadow ?? nShadow;
    const name = rl.name || nName;
    const out: LightGpu = {
      type,
      color: rl.color || [1, 1, 1],
      intensity: rl.intensity ?? 1,
    };
    if (name) out.name = name;
    if (nodeIndex !== undefined) out.nodeIndex = nodeIndex;
    if (wm) out.position = [wm[12], wm[13], wm[14]];
    if (type === 'directional' && wm) {
      out.direction = [zx / zl, zy / zl, zz / zl];
    } else if (type === 'spot') {
      out.direction = wm ? [-zx / zl, -zy / zl, -zz / zl] : [0, -1, 0];
      out.innerConeAngle = rl.spot?.innerConeAngle ?? 0;
      out.outerConeAngle = rl.spot?.outerConeAngle ?? Math.PI / 4;
      out.range = rl.range;
    } else {
      out.range = rl.range;
    }
    if (shadow) out.shadow = shadow;
    const ra = rl.extras?.rectAreaLight;
    if (
      ra &&
      typeof ra === 'object' &&
      typeof ra.width === 'number' &&
      Number.isFinite(ra.width) &&
      ra.width > 0 &&
      typeof ra.height === 'number' &&
      Number.isFinite(ra.height) &&
      ra.height > 0
    ) {
      out.rectAreaLight = {
        width: ra.width,
        height: ra.height,
        ...(typeof ra.luminance === 'number' && Number.isFinite(ra.luminance) && ra.luminance >= 0
          ? {luminance: ra.luminance}
          : {}),
      };
    }
    const rawDec = rl.extras?.decay;
    if (typeof rawDec === 'number' && Number.isFinite(rawDec) && rawDec >= 0) {
      out.decay = Math.min(4, rawDec);
    }
    const lXr = rl.extras?.xr;
    const isObj = (v: unknown) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
    const hasNXr = isObj(nXr);
    const hasLXr = isObj(lXr);
    if (hasNXr || hasLXr) {
      const xr = {...(hasNXr ? nXr : {}), ...(hasLXr ? lXr : {})};
      if (hasNXr && hasLXr && isObj(nXr.moods) && isObj(lXr.moods)) {
        xr.moods = {...nXr.moods, ...lXr.moods};
      }
      out.xr = xr;
    }
    lights.push(out);
  };
  // tslint:disable-next-line:no-any
  (gltf.nodes || []).forEach((nd: any, ni: number) => {
    const li = nd?.extensions?.KHR_lights_punctual?.light;
    if (typeof li === 'number' && rawLights[li]) {
      seen.add(li);
      pushKhr(rawLights[li], nodeWorldMatrices[ni], nd.extras?.shadow, nd.name, ni, nd.extras?.xr);
    }
  });
  // tslint:disable-next-line:no-any
  rawLights.forEach((rl: any, li: number) => {
    if (!seen.has(li)) pushKhr(rl);
  });
  return lights;
}

export function readFloat32Array(
  bin: ArrayBuffer,
  byteOffset: number,
  count: number,
): Float32Array {
  if (byteOffset % 4 === 0) {
    return new Float32Array(bin, byteOffset, count);
  }
  return new Float32Array(bin.slice(byteOffset, byteOffset + count * 4));
}

/**
 * Type guard verifying if an unknown value satisfies the GLBData interface.
 */
export function isGLBData(val: unknown): val is GLBData {
  return (
    typeof val === 'object' &&
    val !== null &&
    'gltf' in val &&
    typeof (val as Record<string, unknown>).gltf === 'object' &&
    (val as Record<string, unknown>).gltf !== null &&
    'bin' in val &&
    ((val as Record<string, unknown>).bin instanceof ArrayBuffer ||
      ArrayBuffer.isView((val as Record<string, unknown>).bin))
  );
}

/**
 * Authoritative normalizer that safely transforms any supported 3D model payload
 * (GLBData, ArrayBuffer, or ArrayBufferView) into a canonical GLBData AST.
 */
export function toGLBData(
  input: GLBData | ArrayBuffer | ArrayBufferView,
  opts?: ParseGLBOptions,
): GLBData {
  if (isGLBData(input)) {
    return input;
  }
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    return parseGLB(input, opts);
  }
  throw new TypeError(
    'Invalid 3D model input: expected GLBData ({ gltf, bin }) or binary GLB (ArrayBuffer / ArrayBufferView).',
  );
}

/**
 * Evaluates the canonical PBR tone-mapping curve (`neutral`, `aces`, `agx`,
 * `reinhard`, or `none`) on a linear RGB color with optional exposure scale.
 */
export function evaluateToneMapping(
  rgb: readonly [number, number, number],
  mode: ToneMappingMode,
  exposure = 1.0,
): [number, number, number] {
  mode = normalizeToneMapping(mode);
  const exp = Number.isFinite(exposure) ? Math.max(0, exposure) : 1;
  let [r, g, b] = [0, 1, 2].map((i) =>
    Math.max(0, (Number(rgb[i]) || 0) * exp),
  );
  const c01 = (v: number): number => Math.max(0, Math.min(1, v));
  const map3 = (fn: (v: number) => number): [number, number, number] => [
    fn(r),
    fn(g),
    fn(b),
  ];

  if (mode === 'none') return map3(c01);
  if (mode === 'reinhard') return map3((v) => v / (v + 1));
  if (mode === 'aces') {
    return map3((x) => {
      const c = x * 0.6;
      return c01((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
    });
  }
  if (mode === 'agx') {
    const [sr, sg, sb] = [
      0.84247906 * r + 0.0784336 * g + 0.07922375 * b,
      0.04232824 * r + 0.87846864 * g + 0.07916613 * b,
      0.04237565 * r + 0.0784336 * g + 0.87914297 * b,
    ].map((v) => {
      const ev = c01((Math.log2(Math.max(v, 1e-6)) + 12.47393) / 16.5);
      const x2 = ev * ev;
      const x4 = x2 * x2;
      return (
        15.5 * x4 * x2 -
        40.14 * x4 * ev +
        31.96 * x4 -
        6.868 * x2 * ev +
        0.4298 * x2 +
        0.1191 * ev -
        0.00232
      );
    });
    return [
      1.196879 * sr - 0.09802088 * sg - 0.09902974 * sb,
      -0.05289685 * sr + 1.15190313 * sg - 0.09896118 * sb,
      -0.05297164 * sr - 0.09804345 * sg + 1.15107367 * sb,
    ].map((o) => c01(Math.pow(Math.max(o, 0), 2.2))) as [
      number,
      number,
      number,
    ];
  }
  const x = Math.min(r, g, b);
  const off = x < 0.08 ? x - 6.25 * x * x : 0.04;
  [r, g, b] = map3((v) => v - off);
  const p = Math.max(r, g, b);
  if (p < 0.76) return map3(c01);
  const np = 1 - 0.0576 / (p - 0.52);
  const s = np / p;
  const gt = 1 - 1 / (0.15 * (p - np) + 1);
  return map3((v) => c01(v * s + (np - v * s) * gt));
}

export {resolveNodeWorldMatrices} from './math';

interface CutawayCache {
  readonly n: [number, number, number];
  readonly c: [number, number, number];
  readonly castShadow: boolean;
}

/**
 * Resolves a mesh's `userData.xr.cutaway` (`[nx, ny, nz]` or
 * `{normal, castShadow?}`) into a unit local normal, local AABB center, and
 * shadow-casting flag, or `null`.
 */
// tslint:disable-next-line:no-any Heterogeneous viewer MeshGpu records.
function resolveCutaway(mesh: any): CutawayCache | null {
  const raw = mesh?.extras?.xr?.cutaway ?? mesh?.userData?.xr?.cutaway;
  if (!raw || raw.enabled === false) return null;
  const v = Array.isArray(raw) ? raw : raw.normal;
  if (!Array.isArray(v) || v.length < 3) return null;
  const nx = Number(v[0]);
  const ny = Number(v[1]);
  const nz = Number(v[2]);
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len < 1e-8) return null;
  const castShadow = Array.isArray(raw) ? true : raw.castShadow !== false;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const prim of mesh?.primitives ?? []) {
    const p = prim?.positions;
    if (!p) continue;
    for (let i = 0; i + 2 < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < min[k]) min[k] = p[i + k];
        if (p[i + k] > max[k]) max[k] = p[i + k];
      }
    }
  }
  const c: [number, number, number] =
    min[0] <= max[0]
      ? [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
      : [0, 0, 0];
  return {n: [nx / len, ny / len, nz / len], c, castShadow};
}

/** Cached `resolveCutaway()` result (computed once per mesh). */
// tslint:disable-next-line:no-any Heterogeneous viewer MeshGpu records.
export function resolveCutawayCached(mesh: any): CutawayCache | null {
  if (!mesh || typeof mesh !== 'object') return null;
  if (mesh._cutaway === undefined) mesh._cutaway = resolveCutaway(mesh);
  return mesh._cutaway;
}

/**
 * True when `mesh` carries a `cutaway` trait and the eye is on the side its
 * world-space outward normal points to (`model` is the mesh's world matrix).
 */
export function isMeshCutAway(
  // tslint:disable-next-line:no-any Heterogeneous viewer MeshGpu records.
  mesh: any,
  model: ArrayLike<number>,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
): boolean {
  const cut = resolveCutawayCached(mesh);
  if (!cut) return false;
  const [nx, ny, nz] = cut.n;
  const [cx, cy, cz] = cut.c;
  const wx = model[0] * nx + model[4] * ny + model[8] * nz;
  const wy = model[1] * nx + model[5] * ny + model[9] * nz;
  const wz = model[2] * nx + model[6] * ny + model[10] * nz;
  const px = model[0] * cx + model[4] * cy + model[8] * cz + model[12];
  const py = model[1] * cx + model[5] * cy + model[9] * cz + model[13];
  const pz = model[2] * cx + model[6] * cy + model[10] * cz + model[14];
  return wx * (eyeX - px) + wy * (eyeY - py) + wz * (eyeZ - pz) > 0;
}

/**
 * True when `mesh` is cut away AND configured `cutaway.castShadow = false` so
 * shadow passes should omit it while cut away.
 */
export function doesCutawaySuppressShadow(
  // tslint:disable-next-line:no-any Heterogeneous viewer MeshGpu records.
  mesh: any,
  model: ArrayLike<number>,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
): boolean {
  const cut = resolveCutawayCached(mesh);
  if (!cut || cut.castShadow) return false;
  return isMeshCutAway(mesh, model, eyeX, eyeY, eyeZ);
}

/**
 * Validates and normalizes a glTF `images[].uri` value before assigning it to
 * `HTMLImageElement.src` (audit finding WEB-09 / P1-1).
 *
 * Allows `https://`, `blob:`, safe raster `data:image/(png|jpeg|jpg|webp|ktx2|avif)`
 * URIs (rejecting `data:image/svg+xml` and `data:text/html`), and relative paths
 * without `..` traversal or protocol-relative `//` prefixes.
 */
export function sanitizeTextureUri(uri: string): string | null {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) {
    if (/^data:image\/(png|jpeg|jpg|webp|ktx2|avif)(;|,)/i.test(trimmed)) {
      return trimmed;
    }
    return null;
  }
  if (lower.startsWith('https://') || lower.startsWith('blob:')) {
    return trimmed;
  }
  if (lower.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(trimmed)) {
    return null;
  }
  return trimmed;
}
