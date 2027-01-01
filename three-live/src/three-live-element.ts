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
 * @fileoverview <three-live> Framework-Agnostic Web Component.
 * Custom HTML element providing zero-config 3D viewing, interactive arcball controls,
 * responsive layout, mesh inspection, and one-tap spatial/AR launch.
 */

import type {
  AdaptiveAoMode,
  AdaptiveEffectHints,
  AdaptiveMirrorMode,
  AdaptiveQualityState,
  AdaptiveQualityTier,
  CaptureOptions,
  PerfStats,
  QualityChangeDetail,
  QualityPreset,
  QualityPresetAoQuality,
  QualityPresetConfig,
} from './three-js-view';
import {
  clampMaxActiveLocalLights,
  parseMaxActiveLocalLights,
  parseQualityPreset,
  resolveQualityPresetConfig,
} from './adaptive-quality-core';
import {
  camelToKebabAttr,
  sanitizeSceneThreeLiveExtra,
  SCENE_VIEWER_ATTR_KEYS,
  type SceneCameraOptionsExtra,
  type SceneThreeLiveExtra,
  type SceneViewerExtra,
} from './scene-three-live';
import {parseSelectedMeshes, serializeSelectedMeshes} from './selected-meshes';
export {parseMaxActiveLocalLights, parseQualityPreset, resolveQualityPresetConfig};
export type {
  AdaptiveAoMode,
  AdaptiveEffectHints,
  AdaptiveMirrorMode,
  AdaptiveQualityState,
  AdaptiveQualityTier,
  CaptureOptions,
  PerfStats,
  QualityChangeDetail,
  QualityPreset,
  QualityPresetAoQuality,
  QualityPresetConfig,
};
declare const THREE_LIVE_BUNDLED_HOSTS: boolean;
const BUNDLED_HOSTS =
  typeof THREE_LIVE_BUNDLED_HOSTS !== 'undefined' && THREE_LIVE_BUNDLED_HOSTS;
const DEFAULT_MODEL_CACHE_SIZE = 5;
async function fetchModelBuffer(
  url: string,
  credentials: RequestCredentials,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
  httpErrorMessage?: (status: number) => string,
): Promise<ArrayBuffer> {
  const rc = getSharedRegistry().resourceCacheHost;
  if (BUNDLED_HOSTS || rc) {
    return rc!.fetchModelBuffer(url, credentials, signal, onProgress, httpErrorMessage);
  }
  if (signal?.aborted) throw signal.reason ?? Object.assign(new Error('Aborted'), {name: 'AbortError'});
  const res = await fetch(url, {signal, credentials});
  if (!res.ok) throw new Error(httpErrorMessage ? httpErrorMessage(res.status) : `HTTP ${res.status}`);
  return res.arrayBuffer();
}
import {clearEnvironmentPayloadCache} from './rgbe-env';
import {
  CAPABILITIES_ALL,
  CAPABILITIES_NONE,
  CAPABILITIES_VIEWER,
  checkHostCapability,
  ensureCapabilityChecker,
  hasCapabilityInPolicy,
  isNetworkUrlPermitted,
  isNonNetworkUrl,
  isSameOriginRelativeUrl,
  normalizeCapabilityOrigin,
  parseCapabilities,
  resetCapabilityDenials,
  resolveHostCapabilities,
  sanitizeDiagnosticUrl,
  type CapabilityDeniedDetail,
  type ThreeLiveCapabilities,
  type ThreeLiveCapabilitiesInit,
  type ThreeLiveCapabilitiesInput,
  type ThreeLiveCapabilityName,
  type ThreeLiveNetworkPolicy,
} from './capabilities';
import {
  ADAPTIVE_EXPOSURE_DEFAULT_MAX,
  ADAPTIVE_EXPOSURE_DEFAULT_MIN,
  ADAPTIVE_EXPOSURE_DEFAULT_SPEED,
  HOST_BLOOM_DEFAULT_RADIUS,
  HOST_BLOOM_DEFAULT_THRESHOLD,
  parseDaylightLampsMode,
  parseExposureValue,
  parseNumericAttr,
  parseSunAzimuth,
  type DaylightLampsMode,
} from './constants';
import type {
  AssetAnchorMode,
  AssetBytesResolver,
  AssetDiagnosticCode,
  AssetFitMode,
  AssetMaterialOverride,
  AssetPlaceholderSpec,
  AssetResolutionRecord,
  AssetResolveDiagnostic,
  AssetResolveResult,
  AssetResolverLimits,
} from './asset-resolver';
import type {
  SandboxLimits,
  SandboxLimitsInput,
  SandboxLimitsProfile,
} from './security-limits';
import {
  getDecoder,
  normalizeToneMapping,
  packGLBDataToArrayBuffer,
  registerDecoder,
  toGLBData,
  UNBOUNDED_HOST_SCENE_LIMITS,
  type CameraDetail,
  type DecoderType,
  type GLBData,
  type HitDetail,
  type HostSceneLimits,
  type RenderScaleDetail,
  type MeshDecoder,
  type OrbitLimits,
  type ToneMappingMode,
} from './glb-utils';
import {
  clampMaxLocalShadowLights,
  DEFAULT_MAX_LOCAL_SHADOW_LIGHTS,
  parseMaxLocalShadowLights,
} from './lightmap-core';
import {
  defaultLottieLoaderLocation,
  resolveDracoDecoderLocation,
  resolveKtx2TranscoderLocation,
} from './decoder-locations';
import {
  Image,
  Material,
  Model,
  PBRMetallicRoughness,
  Sampler,
  Texture,
  TextureInfo,
  type AlphaMode,
  type MagFilter,
  type MinFilter,
  type Vector2D,
  type Vector2DInterface,
  type WrapMode,
} from './scene-graph';
import {
  evaluateCssTerms,
  normalizeCssValue,
  usesScroll,
  type CssNumber,
} from './css-expr';
import {eulerYXZToQuat} from './math';
import type {
  ExtraModelChangedDetail,
  ExtraModelElement,
} from './extra-model';
import {
  findHotspotElements,
  resolveHotspotPose,
  updateHotspotsForElement,
} from './hotspots';
import {
  BRAND_SLUG,
  MODEL_VIEWER_ELEMENT_TAG,
  PRIMARY_ELEMENT_TAG,
  SHADOW_CLASS_PREFIX,
  shadowClass,
} from './brand';
import {
  getRegisteredPlugins,
  getSharedRegistry,
  registerPlugin,
  type AmbientOcclusionMode,
  type AmbientOcclusionQuality,
  type RendererPreference,
  type ShadowMapsMode,
  type ThreeLivePlugin,
} from './plugin';
import {
  getWebRendererFactory,
  registerWebRendererFactory,
  type WebRendererFactory,
  type WebSceneRenderer,
} from './renderer-adapter';
import type {
  EffectComposerInterface,
  ExternalRendererCamera,
  ExternalRendererFramingInfo,
  ExtraModelLoadSpec,
  RendererInterface,
  ThreeJsView as ThreeView,
} from './three-js-view';
import {
  getWebGLContextBudgetManager,
  type WebGLContextClient,
} from './webgl-context-pool';
ensureCapabilityChecker();

export {
  CAPABILITIES_ALL,
  CAPABILITIES_NONE,
  CAPABILITIES_VIEWER,
  checkHostCapability,
  hasCapabilityInPolicy,
  isNetworkUrlPermitted,
  isNonNetworkUrl,
  isSameOriginRelativeUrl,
  normalizeCapabilityOrigin,
  parseCapabilities,
  resetCapabilityDenials,
  resolveHostCapabilities,
  sanitizeDiagnosticUrl,
  type CapabilityDeniedDetail,
  type ThreeLiveCapabilities,
  type ThreeLiveCapabilitiesInit,
  type ThreeLiveCapabilitiesInput,
  type ThreeLiveCapabilityName,
  type ThreeLiveNetworkPolicy,
};
export type {
  AmbientOcclusionMode,
  AmbientOcclusionQuality,
  DecoderType,
  MeshDecoder,
  OrbitLimits,
  RendererPreference,
  ShadowMapsMode,
  ToneMappingMode,
};

export type ARMode = 'quick-look' | 'webxr' | 'scene-viewer';
export type RevealMode = 'auto' | 'interaction' | 'manual';
export type TouchActionMode = 'pan-y' | 'pan-x' | 'none' | 'auto';

/**
 * Pure helper mapping spherical orbit angles (radians) into a concise cardinal
 * description for screen-reader polite live-region announcements.
 */
export function describeCameraOrientation(
  thetaRad: number,
  phiRad: number,
): string {
  const rawDeg = (((thetaRad * 180) / Math.PI) % 360 + 360) % 360;
  const deg = rawDeg >= 180 ? rawDeg - 360 : rawDeg;
  let side = 'back';
  if (deg >= -45 && deg < 45) side = 'front';
  else if (deg >= 45 && deg < 135) side = 'right side';
  else if (deg >= -135 && deg < -45) side = 'left side';

  // Polar zenith angle (0 = top +Y, 90deg = horizon, 180deg = bottom -Y) -> elevation.
  const elevDeg = 90 - (phiRad * 180) / Math.PI;
  if (elevDeg > 65) return 'Viewing top';
  if (elevDeg < -55) return 'Viewing bottom';
  if (elevDeg > 35) return `Viewing ${side} from above`;
  if (elevDeg < -18) return `Viewing ${side} from below`;
  return `Viewing ${side}`;
}

export type {
  EffectComposerInterface,
  ExternalRendererCamera,
  ExternalRendererFramingInfo,
  ExtraModelChangedDetail,
  RendererInterface,
};

export interface ARLaunchOptions {
  model: any;
  iosSrc?: string;
  glbUrl?: string;
  view?: ThreeView;
  element?: unknown;
  preferredModes?: ARMode[];
  arScale?: 'auto' | 'fixed';
  arPlacement?: 'floor' | 'wall';
  arUsdzMaxTextureSize?: number;
  prepareUSDZ?: () => Promise<string>;
  quickLookOptions?: {
    anchor?: HTMLAnchorElement;
    download?: string;
    srcHash?: string;
    revokeUrl?: boolean;
    allowScale?: boolean;
  };
  webXROptions?: {
    onExit?: () => void;
    onError?: (error: Error) => void;
  };
}

export interface ARLaunchResult {
  mode: ARMode | 'fallback-download' | null;
  success: boolean;
  error?: Error;
}

export interface ARProvider {
  activateAR(options: ARLaunchOptions): Promise<ARLaunchResult>;
  createUSDZBlob?(model: any, options?: any): Blob;
}

export interface ScriptExecutionCallbacks {
  onModelReady: (glbBuffer: ArrayBuffer | GLBData) => void;
  onUpdateTransforms?: (transforms: any) => void;
  onError?: (err: Error) => void;
  onToast?: (message: string) => void;
}

export interface ScriptExecutionHandle {
  terminate: () => void;
}

/** Viewer state carried across a viewer rebuild (context restore, pool eviction). */
interface ViewerSnapshot {
  orbit?: {theta: number; phi: number; radius: number};
  target?: [number, number, number] | null;
  selectedMeshes?: string[];
  variantName?: string | null;
  /** Field of view in degrees (JS-set FOV has no attribute to re-derive it from). */
  fieldOfView?: number;
  /** `field-of-view` / min / max attributes at capture time; if changed, attributes win. */
  fovAttrs?: string;
  /** Scene-graph material edits (`ThreeJsView.captureMaterialEdits()`), textures by reference. */
  materials?: unknown;
  /** Mixer playback (`ThreeJsView.captureAnimationState()`). */
  animation?: unknown;
  /** `animation-name` / `autoplay` at capture time; if they changed, attributes win. */
  animationAttr?: string | null;
  autoplay?: boolean;
  /** Only this load may consume the snapshot (a superseding load must not). */
  forLoad?: AbortController;
  /** Per-plugin runtime state (`ThreeLivePlugin.captureViewerState`). */
  plugins?: Record<string, unknown>;
  /** Playback speed (JS-only state, always carried over). */
  timeScale?: number;
  /** `play()` was called while evicted: start playback after the restore. */
  wantPlay?: boolean;
}

/**
 * Mandatory sandbox mode for procedural script execution.
 *
 * - `'worker'` (default): the script runs in a dedicated Web Worker with
 *   network, storage and thread-spawning capabilities revoked across the
 *   prototype chain.
 * - `'iframe'`: the script runs in a dedicated Web Worker inside an
 *   opaque-origin `<iframe sandbox="allow-scripts">` (`three-live-sandbox.html`)
 *   with a strict `connect-src 'none'` Content Security Policy.
 */
export type SandboxMode = 'worker' | 'iframe';

/** Options controlling procedural script execution security policy. */
export interface ScriptExecutionOptions {
  readonly allowClientScripts?: boolean;
  /** AI textures for `userData.xr.material.prompt` (B5). */
  readonly texturePack?: Readonly<
    Record<string, {readonly size: number; readonly rgba: Uint8Array}>
  > | null;
  /**
   * A-la-carte domain kits (`mechanical`, `architecture`, `industrial`,
   * `science`, `interior`, `landscape`, `furniture`, or `all`, plus the
   * `cad` and `lighting` add-ons) loaded inside the sandbox before the
   * scene script runs. Mirrors the `kits` attribute.
   */
  readonly kits?: readonly string[];
  /**
   * Scene transfer format from the sandbox (`'glb'` or `'structured'`).
   * `<three-live>` requests `'structured'`: the viewer loads `GLBData`
   * directly, so packing and re-parsing a `.glb` would be wasted work.
   */
  readonly transferMode?: 'glb' | 'structured';
  /** Fail-closed sandbox resource quotas (trusted host JS only). */
  readonly limits?: SandboxLimitsInput | null;
}

export type {
  AssetAnchorMode,
  AssetBytesResolver,
  AssetDiagnosticCode,
  AssetFitMode,
  AssetMaterialOverride,
  AssetPlaceholderSpec,
  AssetResolutionRecord,
  AssetResolveDiagnostic,
  AssetResolveResult,
  AssetResolverLimits,
  SandboxLimits,
  SandboxLimitsInput,
  SandboxLimitsProfile,
};

// <model-viewer> rotation-per-second 'auto' (DEFAULT_ROTATION_SPEED), rad/s.
const DEFAULT_ROTATION_SPEED = Math.PI / 32;
const TOAST_CSS =
  'position:absolute;bottom:70px;left:50%;transform:translateX(-50%) translateY(10px);z-index:10;padding:10px 16px;background:rgba(15,23,42,.94);color:#f8fafc;border:1px solid rgba(56,189,248,.45);border-radius:14px;font:500 13px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 10px 25px rgba(0,0,0,.45);backdrop-filter:blur(12px);pointer-events:none;opacity:0;transition:opacity .25s,transform .25s;max-width:88%;text-align:center;white-space:normal;word-break:break-word';

function isJsonGltfBuffer(input: unknown): boolean {
  const bytes =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : null;
  if (!bytes || bytes.length < 2) return false;
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  ) {
    return false;
  }
  for (let i = 0; i < Math.min(bytes.length, 64); i++) {
    const b = bytes[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x7b;
  }
  return false;
}

function decodeDataUriBytes(uri: string): {bytes: Uint8Array; mimeType?: string} {
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('Invalid data URI in glTF');
  const header = uri.slice(5, comma);
  const mimeType = header.split(';')[0] || undefined;
  const payload = uri.slice(comma + 1);
  if (/;base64/i.test(header)) {
    const binStr = atob(payload);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    return {bytes, mimeType};
  }
  return {bytes: new TextEncoder().encode(decodeURIComponent(payload)), mimeType};
}

function inferImageMime(uri: string, headerMime?: string | null): string {
  if (headerMime && headerMime.startsWith('image/')) {
    return headerMime.split(';')[0].trim();
  }
  const clean = uri.split(/[?#]/)[0].toLowerCase();
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.ktx2')) return 'image/ktx2';
  return 'image/png';
}

/** Applies the `ModelViewerElement.mapURLs()` callback, if any. */
function mapResourceUrl(url: string): string {
  const map = getSharedRegistry().mapURL;
  return map ? String(map(url)) : url;
}

/** Re-export `<model-viewer>` scene-graph classes for `instanceof` checks. */
export {
  Image,
  Material,
  Model,
  PBRMetallicRoughness,
  Sampler,
  Texture,
  TextureInfo,
  type AlphaMode,
  type MagFilter,
  type MinFilter,
  type Vector2D,
  type Vector2DInterface,
  type WrapMode,
};

/** `<model-viewer>` `interact()` keyframed path (fractions of the element size). */
export interface InteractPath {
  initialValue: number;
  keyframes: Array<{value: number; frames: number; ease?: (t: number) => number}>;
}

/** One `interact()` finger: horizontal and vertical paths. */
export interface InteractFinger {
  x: InteractPath;
  y: InteractPath;
}

/** `<model-viewer>` `timeline()`: maps 0..1 through weighted, eased keyframes. */
function fingerTimeline(p: InteractPath): (t: number) => number {
  const k = p.keyframes ?? [];
  const total = k.reduce((sum, f) => sum + f.frames, 0);
  return (t) => {
    t = Math.max(0, Math.min(1, t)) * total;
    let v = p.initialValue;
    for (const f of k) {
      if (t <= f.frames) {
        const u = f.frames > 0 ? t / f.frames : 1;
        const e = f.ease ?? ((x: number) => (x < 0.5 ? 2 * x * x : -1 + (4 - 2 * x) * x));
        return v + (f.value - v) * e(u);
      }
      t -= f.frames;
      v = f.value;
    }
    return v;
  };
}

/** Camera attributes that accept `env(window-scroll-y)`. */
const SCROLL_ATTRS = [
  'camera-orbit',
  'camera-target',
  'field-of-view',
  'min-camera-orbit',
  'max-camera-orbit',
  'min-field-of-view',
  'max-field-of-view',
];

/** Tags `ThreeLiveElement` is registered under as `<model-viewer>`. */
const modelViewerTags = new Set<string>();

/** Upstream `<model-viewer>` aria-label suffix with `camera-controls`. */
const INTERACTION_PROMPT = '. Use mouse, touch or arrow keys to move.';

/** Keeps only string values of an `a11y` map. */
function sanitizeA11y(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== 'object') return null;
  const out: Record<string, string> = {};
  for (const [k, s] of Object.entries(v)) if (typeof s === 'string') out[k] = s;
  return out;
}

const appliedConfigs = new WeakSet<object>();

const DECODER_CONFIG_KEYS = [
  'dracoDecoderLocation',
  'ktx2TranscoderLocation',
  'meshoptDecoderLocation',
  'lottieLoaderLocation',
] as const;

/**
 * Applies the documented `<model-viewer>` pre-configuration
 * `self.ModelViewerElement = {dracoDecoderLocation, ...}` (a plain object set
 * before the script loads) to the statics, like upstream `LoadingMixin`.
 */
function applyModelViewerGlobalConfig(): void {
  const cfg = (globalThis as {ModelViewerElement?: unknown}).ModelViewerElement;
  if (!cfg || typeof cfg !== 'object' || appliedConfigs.has(cfg)) return;
  appliedConfigs.add(cfg);
  const el = ThreeLiveElement as unknown as Record<string, unknown>;
  for (const key of DECODER_CONFIG_KEYS) {
    const value = (cfg as Record<string, unknown>)[key];
    if (typeof value === 'string') el[key] = value;
  }
}

/** Upstream `<model-viewer>` default `min-field-of-view` (degrees). */
const DEFAULT_MIN_FOV_DEG = 12;
/** Upstream `<model-viewer>` framed `field-of-view` / `max-field-of-view` (degrees). */
const DEFAULT_FOV_DEG = 30;

/** Upstream `<model-viewer>` `a11y` orientation key for an orbit (radians). */
export function a11yOrientationKey(thetaRad: number, phiRad: number): string {
  const tau = Math.PI * 2;
  const quadrant =
    (4 + Math.floor((((thetaRad % tau) + Math.PI / 4) / (Math.PI / 2)))) % 4;
  const trient = Math.max(0, Math.min(2, Math.floor(phiRad / (Math.PI / 3))));
  return (
    ['upper-', '', 'lower-'][trient] +
    ['front', 'right', 'back', 'left'][quadrant]
  );
}

async function resolveGltfJsonToGLBData(
  input: ArrayBuffer | Uint8Array,
  baseUrl: string,
  init: RequestInit,
  checkRemote: (url: string) => boolean,
): Promise<GLBData> {
  const bytes =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  const gltf = JSON.parse(new TextDecoder().decode(bytes));
  if (!gltf || typeof gltf !== 'object' || !gltf.asset) {
    throw new Error('Invalid glTF JSON document');
  }
  const resolveUri = (uri: string): string => {
    try {
      return new URL(uri, baseUrl || globalThis.location?.href).href;
    } catch {
      return uri;
    }
  };
  const fetchUriBytes = async (
    uri: string,
  ): Promise<{bytes: Uint8Array; contentType: string | null}> => {
    if (uri.startsWith('data:')) {
      const d = decodeDataUriBytes(uri);
      return {bytes: d.bytes, contentType: d.mimeType ?? null};
    }
    const abs = mapResourceUrl(resolveUri(uri));
    if (!abs.startsWith('blob:') && !checkRemote(abs)) {
      throw new Error(
        `Capability 'remote_content' denied for glTF resource "${sanitizeDiagnosticUrl(abs)}".`,
      );
    }
    const res = await fetch(abs, init);
    if (!res.ok) {
      throw new Error(`Failed to fetch glTF resource "${abs}": HTTP ${res.status}`);
    }
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      contentType: res.headers?.get?.('content-type') ?? null,
    };
  };

  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  const appendChunk = (chunk: Uint8Array): {byteOffset: number; byteLength: number} => {
    const pad = (4 - (totalLen % 4)) % 4;
    if (pad > 0) {
      chunks.push(new Uint8Array(pad));
      totalLen += pad;
    }
    const byteOffset = totalLen;
    chunks.push(chunk);
    totalLen += chunk.byteLength;
    return {byteOffset, byteLength: chunk.byteLength};
  };

  const bufferOffsets: number[] = [];
  if (Array.isArray(gltf.buffers)) {
    for (const b of gltf.buffers) {
      if (typeof b?.uri === 'string' && b.uri.length > 0) {
        const {bytes: bBytes} = await fetchUriBytes(b.uri);
        const {byteOffset} = appendChunk(bBytes);
        bufferOffsets.push(byteOffset);
      } else {
        bufferOffsets.push(0);
      }
    }
  }
  if (Array.isArray(gltf.bufferViews)) {
    for (const bv of gltf.bufferViews) {
      const bi = typeof bv.buffer === 'number' ? bv.buffer : 0;
      bv.byteOffset = (bv.byteOffset ?? 0) + (bufferOffsets[bi] ?? 0);
      bv.buffer = 0;
    }
  }
  if (Array.isArray(gltf.images)) {
    if (!Array.isArray(gltf.bufferViews)) gltf.bufferViews = [];
    for (const img of gltf.images) {
      if (typeof img?.uri === 'string' && img.uri.length > 0 && img.bufferView === undefined) {
        const {bytes: imgBytes, contentType} = await fetchUriBytes(img.uri);
        const {byteOffset, byteLength} = appendChunk(imgBytes);
        const bvIdx = gltf.bufferViews.length;
        gltf.bufferViews.push({buffer: 0, byteOffset, byteLength});
        img.bufferView = bvIdx;
        if (!img.mimeType) img.mimeType = inferImageMime(img.uri, contentType);
        delete img.uri;
      }
    }
  }

  const bin = new ArrayBuffer(totalLen);
  const binView = new Uint8Array(bin);
  let pos = 0;
  for (const c of chunks) {
    binView.set(c, pos);
    pos += c.byteLength;
  }
  if (totalLen > 0) {
    gltf.buffers = [{byteLength: totalLen}];
  } else {
    delete gltf.buffers;
  }
  return {gltf, bin};
}

export interface ScriptRunner {
  execute(
    script: string,
    sandbox: SandboxMode | string,
    callbacks: ScriptExecutionCallbacks,
    options?: ScriptExecutionOptions,
  ): Promise<ScriptExecutionHandle | void>;
  executeUrl?(
    scriptUrl: string,
    sandbox: SandboxMode | string,
    callbacks: ScriptExecutionCallbacks,
    options?: ScriptExecutionOptions,
  ): Promise<ScriptExecutionHandle | void>;
}

export interface CameraState {
  theta?: number;
  phi?: number;
  zoom?: number;
  distance?: number;
}

const vec3WithUnits = (x: number, y: number, z: number) => ({
  x,
  y,
  z,
  toString: () => `${x}m ${y}m ${z}m`,
});

const vec2UV = (u: number, v: number) => ({
  u,
  v,
  toString: () => `${u} ${v}`,
});

const BaseElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as typeof HTMLElement);

if (typeof CustomEvent === 'undefined' && typeof Event !== 'undefined') {
  (globalThis as Record<string, unknown>)['CustomEvent'] = class<
    T = unknown,
  > extends Event {
    readonly detail: T;
    constructor(type: string, eventInitDict?: CustomEventInit<T>) {
      super(type, eventInitDict);
      this.detail = (eventInitDict?.detail ?? null) as T;
    }
  };
}

/** Reflected HTML attribute properties installed on `ThreeLiveElement.prototype`. */
export interface ThreeLiveElement {
  src: string | null;
  cameraControls: boolean;
  cameraOrbit: string | null;
  cameraTarget: string | null;
  minCameraOrbit: string | null;
  maxCameraOrbit: string | null;
  fieldOfView: string;
  minFieldOfView: string;
  maxFieldOfView: string;
  iosSrc: string | null;
  scriptSrc: string | null;
  poster: string | null;
  alt: string | null;
  selectedMeshes: string[];
  exposure: number;
  autoRotate: boolean;
  autoRotateDelay: number;
  rotationPerSecond: string;
  arScale: 'auto' | 'fixed';
  arPlacement: 'floor' | 'wall';
  shadowIntensity: number;
  shadowSoftness: number;
  bloom: number;
  outlineSelected: boolean;
  outlineColor: string;
  environmentImage: string | null;
  skyboxImage: string | null;
  autoplay: boolean;
  animationName: string | null;
  /** `<model-viewer>` model orientation (`"roll pitch yaw"`, default `"0 0 0"`). */
  orientation: string;
  /** `<model-viewer>` model scale (`"x y z"`, default `"1 1 1"`). */
  scale: string;
  /** `<model-viewer>` grounded skybox height (default `"0"`, off). */
  skyboxHeight: string;
  arModes: string;
  disableZoom: boolean;
  disablePan: boolean;
  disableTap: boolean;
  withCredentials: boolean;
  generateSchema: boolean;
  orbitSensitivity: number;
  zoomSensitivity: number;
  panSensitivity: number;
  interactionPromptThreshold: number;
  interpolationDecay: number;
  exposureMin: number;
  exposureMax: number;
  exposureSpeed: number;
  bloomThreshold: number;
  bloomRadius: number;
  sky: string | null;
  skyClouds: number;
  iblNeutrality: number;
  solarLatitude: string | null;
  solarLongitude: string | null;
  solarDate: string | null;
  solarTz: string | null;
  northYaw: number;
  fog: string | null;
  /** Optional `three-live-lighting` (`lightingPlugin`) ambient occlusion properties. */
  ambientOcclusion?: AmbientOcclusionMode;
  ambientOcclusionIntensity?: number;
  ambientOcclusionRadius?: number | 'auto';
  ambientOcclusionQuality?: AmbientOcclusionQuality;
  /**
   * Optional `three-live-tsl` (`tslPlugin`) method updating a named
   * `TSL.uniform(initialValue, name)` at 60–120 Hz without recompiling shaders.
   */
  setMaterialUniform?(
    materialName: string,
    uniformName: string,
    value: unknown,
  ): boolean;
}

/** Custom `<three-live>` Web Component for declarative 3D/XR rendering. */
/**
 * Parses `shadow-map-size` (`512`–`4096`, rounded to a power of two). Returns
 * `null` for `auto`/missing/invalid so the renderer picks a size from scene
 * scale.
 */
export function parseShadowMapSize(raw: string | null | undefined): number | null {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v || v === 'auto') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const clamped = Math.max(512, Math.min(4096, n));
  return 2 ** Math.round(Math.log2(clamped));
}

function parseOptNumAttr(raw: string | null | undefined, positiveOnly = false): number | null {
  const v = raw?.trim().toLowerCase() ?? '';
  if (!v || v === 'auto') return null;
  const n = Number(v);
  return Number.isFinite(n) && (!positiveOnly || n > 0) ? n : null;
}

export {parseMaxLocalShadowLights};

const pluginObservedAttrs = new Set<string>();
const connectedThreeLiveElements = new Set<ThreeLiveElement>();
const orbitHandledKeyEvents = new WeakSet<Event>();
const ORBIT_MODAL_SEL = 'dialog[open],[role="dialog"],[aria-modal="true"]';
const ORBIT_WIDGET_ROLE_RE =
  /^(?:slider|tab|menu|listbox|option|combobox|spinbutton|tree|grid|radio)/;

function orbitHoldKey(e: KeyboardEvent): string | null {
  const m =
    /^Key([WSADQE])$/.exec((e as {code?: string}).code || '') ||
    /^([wsadqe])$/i.exec(String(e.key || ''));
  return m ? m[1].toLowerCase() : null;
}

function wirePluginForElement(plugin: ThreeLivePlugin): void {
  if (plugin.observedAttributes?.length) {
    const added: string[] = [];
    for (const raw of plugin.observedAttributes) {
      const attr = String(raw).trim().toLowerCase();
      if (attr && !pluginObservedAttrs.has(attr)) {
        pluginObservedAttrs.add(attr);
        added.push(attr);
      }
    }
    if (added.length) {
      for (const el of connectedThreeLiveElements) {
        (el as any).syncPluginAttributeObserver(added);
      }
    }
  }
  if (plugin.elementProperties) {
    for (const [key, desc] of Object.entries(plugin.elementProperties)) {
      if (key === 'prototype' || key in ThreeLiveElement.prototype) continue;
      Object.defineProperty(ThreeLiveElement.prototype, key, {
        ...desc,
        configurable: true,
      });
    }
  }
}

export function getRegisteredPluginAttributes(): string[] {
  return Array.from(pluginObservedAttrs);
}

interface ElPr5State {
  a: HTMLAnchorElement | null;
  am: ((ev: Event) => void) | null;
  ab: AbortController | null;
  tk: number;
  lp: boolean;
  els: ExtraModelElement[];
  srcs: string[];
  cb: ((ev: Event) => void) | null;
  ec: unknown;
  er: unknown;
}
const elPr5Map = new WeakMap<object, ElPr5State>();
const getElPr5 = (el: object): ElPr5State => {
  let s = elPr5Map.get(el);
  if (!s) elPr5Map.set(el, (s = {a: null, am: null, ab: null, tk: 0, lp: false, els: [], srcs: [], cb: null, ec: null, er: null}));
  return s;
};

const getActiveExtras = (el: {querySelectorAll?: (s: string) => ArrayLike<unknown>}): ExtraModelElement[] =>
  getSharedRegistry().extraModelHost && typeof el.querySelectorAll === 'function'
    ? (Array.from(el.querySelectorAll('extra-model')) as ExtraModelElement[]).filter((m) => Boolean(m.src))
    : [];

const extrasChanged = (el: object, next: ExtraModelElement[]): boolean => {
  const st = getElPr5(el);
  return next.length !== st.els.length || next.some((m, i) => m !== st.els[i] || (m.src ?? '') !== st.srcs[i]);
};

const recordExtras = (el: object, list: ExtraModelElement[]): void => {
  const st = getElPr5(el);
  st.els = list;
  st.srcs = list.map((m) => m.src ?? '');
};

const getARAnchor = (el: ThreeLiveElement & {shadowRoot?: ShadowRoot | null}): HTMLAnchorElement | undefined => {
  if (typeof document === 'undefined') return undefined;
  const st = getElPr5(el);
  if (!st.a) {
    const a = (st.a = document.createElement('a'));
    a.style.display = 'none';
    st.am = (ev: Event) => {
      if ((ev as MessageEvent).data === '_apple_ar_quicklook_button_tapped') {
        // tslint:disable-next-line:no-any
        (el as any).fireEvent('quick-look-button-tapped');
      }
    };
    a.addEventListener?.('message', st.am);
    (el.shadowRoot ?? el).appendChild?.(a);
  }
  return st.a;
};

// tslint:disable-next-line:no-any
const fetchExtraSpecs = async (el: any, extraEls: ExtraModelElement[], signal: AbortSignal): Promise<ExtraModelLoadSpec[]> => {
  const init: RequestInit = {signal, credentials: el.withCredentials ? 'include' : 'same-origin'};
  return Promise.all(
    extraEls.map(async (m) => {
      const rawSrc = m.src!, url = mapResourceUrl(rawSrc);
      if (!el.checkCapability('remote_content', 'extra-model', {url})) {
        throw new Error(`Capability 'remote_content' denied for "${sanitizeDiagnosticUrl(url)}".`);
      }
      const buf = await fetchModelBuffer(url, init.credentials ?? 'same-origin', signal);
      signal.throwIfAborted();
      const glb = isJsonGltfBuffer(buf)
        ? await resolveGltfJsonToGLBData(buf, rawSrc, init, (u) => el.checkCapability('remote_content', 'extra-model', {url: u}))
        : toGLBData(buf);
      return {glb, url: rawSrc, offset: m.offset, orientation: m.orientation, scale: m.scale, animationName: m.animationName, background: m.background};
    }),
  );
};

// tslint:disable-next-line:no-any
const syncExtras = async (el: any, emitLoad: boolean): Promise<void> => {
  const st = getElPr5(el);
  if (!el.viewer || (el.src && st.lp)) return;
  st.ab?.abort();
  const tok = ++st.tk;
  const els = getActiveExtras(el);
  recordExtras(el, els);
  if (!el.src && !els.length) {
    el.viewer.clearScene();
    el.currentModel = el._originalGltfJson = null;
    el.isModelLoaded = false;
    el.syncModelVisibility();
    el.syncSchema();
    return;
  }
  const ctrl = (st.ab = new AbortController());
  try {
    const specs = await fetchExtraSpecs(el, els, ctrl.signal);
    if (tok !== st.tk || !el.viewer) return;
    const clearP = !el.src;
    const ws = await el.viewer.loadExtraModels?.(specs, clearP);
    if (tok !== st.tk || !el.viewer) return;
    ws?.forEach((w: Model, i: number) => { if (els[i]) els[i].model = w; });
    if (clearP && specs.length) {
      el.currentModel = specs[0].glb;
      el._originalGltfJson = specs[0].glb.gltf ? JSON.parse(JSON.stringify(specs[0].glb.gltf)) : null;
    }
    await el.viewer.whenTexturesReady?.();
    if (tok !== st.tk || !el.viewer) return;
    el.fireEvent('before-render');
    el.viewer.render?.();
    el.isModelLoaded = true;
    if (!el.posterForcedVisible) el.hidePoster();
    el.syncModelVisibility();
    el.updateHotspots();
    el.syncSchema();
    if (emitLoad) el.fireEvent('load', {model: el.currentModel, url: el.src || els[0]?.src || undefined});
  } catch (err: unknown) {
    if (tok === st.tk && !ctrl.signal.aborted) {
      el.fireEvent('error', {type: 'loadfailure', sourceError: err});
    }
  } finally {
    if (st.ab === ctrl) st.ab = null;
  }
};

// tslint:disable-next-line:no-any
const onExtraChanged = (el: any, ev: Event): void => {
  const {target, detail: d} = ev as CustomEvent<ExtraModelChangedDetail>;
  const m = target as ExtraModelElement | null;
  if (!m) return;
  if (d?.srcChanged) { el.trackLoad(syncExtras(el, true)).catch(() => {}); return; }
  const idx = getActiveExtras(el).indexOf(m);
  if (idx < 0) return;
  const mi = (el.viewer?.hasPrimaryModel?.() ?? Boolean(el.src)) ? idx + 1 : idx;
  el.viewer?.updateModelTransforms?.(mi, d?.offset ?? m.offset, d?.orientation ?? m.orientation, d?.scale ?? m.scale, d?.background ?? m.background);
  el.viewer?.setExtraModelAnimation?.(mi, d?.animationName ?? m.animationName);
  el.updateHotspots();
};

// tslint:disable-next-line:no-any
const loadExtRenderer = async (el: any): Promise<void> => {
  const st = getElPr5(el);
  const ext = st.er as RendererInterface | null;
  if (!ext) return;
  el.updateProgress(0);
  const info = await ext.load((p) => el.updateProgress(p));
  if (st.er !== ext || !el.viewer) return;
  el.viewer.applyExternalRendererFraming?.(info);
  el.fireEvent('before-render');
  el.viewer.render?.();
  el.isModelLoaded = true;
  el.updateProgress(1);
  if (!el.posterForcedVisible) el.hidePoster();
  el.syncModelVisibility();
  el.fireEvent('load', {url: el.src ?? undefined});
};

// tslint:disable-next-line:no-any
const buildExportGLB = async (el: any, maxTex?: number, includeBg = true): Promise<GLBData> => {
  const extras = el.viewer?.getExtraModelExportEntries?.(includeBg) ?? [];
  const hasPrimary = Boolean(el.currentModel) && (
    typeof el.viewer?.hasPrimaryModel === 'function'
      ? el.viewer.hasPrimaryModel()
      : (Boolean(el.src) || !extras.length)
  );
  const toBuf = (b: Uint8Array | ArrayBuffer | undefined): ArrayBuffer =>
    b instanceof Uint8Array ? (b.slice().buffer as ArrayBuffer) : (b ?? new ArrayBuffer(0));
  const list: Array<{glb: GLBData; offset?: [number, number, number]; orientation?: [number, number, number]; scale?: [number, number, number]}> = [];
  if (hasPrimary && el.currentModel) {
    const raw = el.currentModel;
    const glbData: GLBData = raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)
      ? toGLBData(raw, {skipRequiredDecoderCheck: true})
      : typeof raw === 'object' && 'gltf' in raw
        ? (raw as GLBData)
        : (() => { throw new Error('Current model cannot be exported as glTF/GLB.'); })();
    const synced = await el.model.exportToGltf(glbData.gltf, glbData.bin, maxTex);
    const syncedGlb = {...glbData, gltf: synced.gltf, bin: toBuf(synced.bin)};
    if (!extras.length) {
      return {...syncedGlb, gltf: el.withModelTransform(syncedGlb).gltf};
    }
    const t = el.modelTransform();
    list.push({
      glb: syncedGlb,
      orientation: t?.o as [number, number, number] | undefined,
      scale: t?.s as [number, number, number] | undefined,
    });
  }
  for (const ex of extras) {
    const synced = await ex.model.exportToGltf(ex.glb.gltf, ex.glb.bin, maxTex);
    list.push({glb: {...ex.glb, gltf: synced.gltf, bin: toBuf(synced.bin)}, offset: ex.offset, orientation: ex.orientation, scale: ex.scale});
  }
  if (!list.length) throw new Error(`No 3D model is loaded in <${PRIMARY_ELEMENT_TAG}>.`);
  const extraHost = getSharedRegistry().extraModelHost;
  if (!BUNDLED_HOSTS && !extraHost) {
    throw new Error('Merging <extra-model> requires installExtraModel() or three-live/full.');
  }
  return extraHost!.mergeGLBModels(list);
};

// `@google/model-viewer-effects` resolves the host WebGLRenderer by walking
// prototype symbols for `symbol.description === 'renderer'`.
const $mvRenderer = Symbol('renderer');

export class ThreeLiveElement extends BaseElement {
  static readonly observedAttributes =
    'src ios-src script-src sandbox capabilities allow-client-scripts poster reveal loading touch-action alt interaction-prompt interaction-prompt-style bounds camera-controls disable-zoom disable-pan disable-tap orbit-sensitivity interpolation-decay camera-orbit camera-target camera-projection min-camera-orbit max-camera-orbit field-of-view camera-lens-shift camera-fit-fill selected-meshes ar ar-modes ar-scale ar-placement ar-usdz-max-texture-size exposure exposure-min exposure-max exposure-speed max-dpr texture-anisotropy shadow-intensity shadow-softness tone-mapping time-of-day mood sun-azimuth daylight-lamps daylight-controls sky sky-clouds ibl-neutrality solar-latitude solar-longitude solar-date solar-tz north-yaw fog bloom bloom-threshold bloom-radius outline outline-selected outline-color environment-image skybox-image autoplay animation-name variant-name auto-rotate auto-rotate-delay rotation-per-second renderer shadow-maps shadow-map-size max-local-shadow-lights max-active-local-lights quality section-plane section-gizmo section-cap section-cap-color cutaway min-field-of-view max-field-of-view pan-sensitivity zoom-sensitivity with-credentials interaction-prompt-threshold a11y animation-crossfade-duration generate-schema orientation scale skybox-height'.split(
      ' ',
    );

  /**
   * URL of the Three-Live IIFE bundle (e.g. `three-live.min.js`) that the
   * worker sandbox loads to obtain the `THREE` runtime.
   *
   * Auto-detected when the library is loaded via a classic `<script src>` tag.
   * If you bundle Three-Live with webpack/Vite/Rollup, set this explicitly:
   *
   * ```js
   * ThreeLiveElement.sandboxEngineSrc =
   *     new URL('three-live/dist/three-live.min.js', import.meta.url).href;
   * ```
   *
   * If it cannot be resolved, sandboxed execution fails closed rather than
   * falling back to evaluating the script in the host realm.
   */
  static get sandboxEngineSrc(): string | null {
    return getSharedRegistry().sandboxEngineSrc ?? null;
  }

  static set sandboxEngineSrc(value: string | null) {
    getSharedRegistry().sandboxEngineSrc = value;
  }

  /**
   * Optional self-contained JavaScript source of the Three-Live IIFE bundle
   * prepended directly into sandbox workers so they do not require network
   * `importScripts` calls on opaque-origin hosts.
   */
  static get sandboxEngineSource(): string | null {
    return getSharedRegistry().sandboxEngineSource ?? null;
  }

  static set sandboxEngineSource(value: string | null) {
    getSharedRegistry().sandboxEngineSource = value;
  }

  /**
   * Optional explicit IIFE bundle URLs for domain kits requested through the
   * `kits` attribute, keyed by kit name (e.g. `{architecture: '/js/kit.js'}`).
   * Unlisted kits are derived next to `sandboxEngineSrc`.
   */
  static get sandboxKitSrcs(): Readonly<Record<string, string>> | null {
    return getSharedRegistry().sandboxKitSrcs ?? null;
  }

  static set sandboxKitSrcs(value: Readonly<Record<string, string>> | null) {
    getSharedRegistry().sandboxKitSrcs = value ? {...value} : null;
  }

  /**
   * URL of `three-live-sandbox.html` used when executing procedural scripts in
   * `'iframe'` sandbox mode (`<iframe sandbox="allow-scripts">`).
   *
   * When set explicitly, `<three-live>` elements without an explicit `sandbox`
   * attribute automatically default to `'iframe'` sandbox mode. When left
   * unset and `sandbox="iframe"` is specified on an element, the URL is
   * derived automatically alongside `sandboxEngineSrc`.
   */
  static get sandboxIframeSrc(): string | null {
    return getSharedRegistry().sandboxIframeSrc ?? null;
  }

  static set sandboxIframeSrc(value: string | null) {
    getSharedRegistry().sandboxIframeSrc = value;
  }

  private _sandboxLimits: Readonly<SandboxLimits> | null = null;

  /**
   * Per-element fail-closed resource quotas for this `<three-live>` element's
   * sandbox workers (`'strict'`, `'web'`, `'studio'`, or positive finite
   * overrides; `null` falls back to `ThreeLiveElement.sandboxLimits` or strict
   * defaults). JS-only — deliberately not exposed as an HTML attribute so
   * untrusted markup cannot raise its own quotas.
   */
  get sandboxLimits(): Readonly<SandboxLimits> | null {
    if (this._sandboxLimits === null) return null;
    const resolve = getSharedRegistry().scriptHost?.resolveLimits;
    if (resolve) this._sandboxLimits = resolve(this._sandboxLimits);
    return this._sandboxLimits;
  }

  set sandboxLimits(value: SandboxLimitsInput | null) {
    const resolve = getSharedRegistry().scriptHost?.resolveLimits;
    this._sandboxLimits =
      value === null
        ? null
        : resolve
          ? resolve(value)
          : (value as Readonly<SandboxLimits>);
  }

  /**
   * Page-wide fail-closed resource quotas for `<three-live>` sandbox workers
   * (`'strict'`, `'web'`, `'studio'`, or positive finite overrides; `null`
   * resets to strict defaults). JS-only — deliberately not exposed as an HTML
   * attribute so untrusted markup cannot raise its own quotas.
   */
  static get sandboxLimits(): Readonly<SandboxLimits> | null {
    const reg = getSharedRegistry();
    const cur = reg.sandboxLimits ?? null;
    if (cur === null) return null;
    const resolve = reg.scriptHost?.resolveLimits;
    if (resolve) return (reg.sandboxLimits = resolve(cur));
    return cur;
  }

  static set sandboxLimits(value: SandboxLimitsInput | null) {
    const reg = getSharedRegistry();
    const resolve = reg.scriptHost?.resolveLimits;
    reg.sandboxLimits =
      value === null
        ? null
        : resolve
          ? resolve(value)
          : (value as Readonly<SandboxLimits>);
  }

  /**
   * Page-wide host GLB resolver for `userData.asset = { id }` placeholders.
   * Requires `three-live/assets` to be loaded. JS-only — deliberately never
   * exposed as an HTML attribute.
   */
  static get assetResolver(): AssetBytesResolver | null {
    return getSharedRegistry().assetResolver ?? null;
  }

  static set assetResolver(value: AssetBytesResolver | null) {
    if (value !== null && typeof value !== 'function') {
      throw new Error('SecurityError: assetResolver must be a function or null.');
    }
    getSharedRegistry().assetResolver = value;
  }

  /** Page-wide limits for host GLB asset resolution (`null` uses defaults). */
  static get assetResolverLimits(): AssetResolverLimits | null {
    return getSharedRegistry().assetResolverLimits ?? null;
  }

  static set assetResolverLimits(value: AssetResolverLimits | null) {
    if (value !== null && (typeof value !== 'object' || Array.isArray(value))) {
      throw new Error(
        'SecurityError: assetResolverLimits must be an object or null.',
      );
    }
    getSharedRegistry().assetResolverLimits = value;
  }

  /**
   * Global opt-in flag enabling client-modified Three.js script strings
   * (Use Case 1: `el.executeScript(code)` and inline `<script type="text/three">`).
   *
   * Defaults to `false` so only server-generated script URLs (`script-src`) are
   * compiled by the sandbox unless explicitly enabled.
   */
  static get allowClientScripts(): boolean {
    return Boolean(
      getSharedRegistry().allowClientScripts ||
        getSharedRegistry().defaultCapabilities?.scripts,
    );
  }

  static set allowClientScripts(value: boolean) {
    getSharedRegistry().allowClientScripts = value;
  }

  /**
   * Process/page-wide default capability policy (`CAPABILITIES_NONE` by default).
   * Individual `<three-live>` / `<xr-live>` elements override this via `capabilities`.
   */
  static get defaultCapabilities(): ThreeLiveCapabilities {
    return resolveHostCapabilities(undefined);
  }

  static set defaultCapabilities(
    value: ThreeLiveCapabilitiesInput | null | undefined,
  ) {
    getSharedRegistry().defaultCapabilities = parseCapabilities(
      value,
      CAPABILITIES_NONE,
    );
  }

  /** Optional global listener notified whenever a capability check is denied. */
  static get onCapabilityDenied():
    | ((detail: CapabilityDeniedDetail) => void)
    | null {
    return getSharedRegistry().onCapabilityDenied ?? null;
  }

  static set onCapabilityDenied(
    value: ((detail: CapabilityDeniedDetail) => void) | null,
  ) {
    getSharedRegistry().onCapabilityDenied = value;
  }

  /**
   * Registers a pluggable procedural script runner (e.g. from `three-live/full` or `three-author`).
   */
  public static registerScriptRunner(runner: ScriptRunner): void {
    getSharedRegistry().scriptRunner = runner;
  }

  /**
   * Registers `ThreeLiveElement` under `<model-viewer>` (or a custom tag name)
   * if that tag is not already defined in `customElements`. Returns `true` when
   * registered or already bound to a `ThreeLiveElement` subclass.
   */
  static defineModelViewer(tagName = MODEL_VIEWER_ELEMENT_TAG): boolean {
    if (typeof customElements === 'undefined') {
      return false;
    }
    const existing = customElements.get(tagName);
    if (existing != null) {
      modelViewerTags.add(tagName.toLowerCase());
      return (
        existing === ThreeLiveElement ||
        existing.prototype instanceof ThreeLiveElement
      );
    }
    customElements.define(tagName, class extends ThreeLiveElement {});
    modelViewerTags.add(tagName.toLowerCase());
    applyModelViewerGlobalConfig();
    return true;
  }

  /**
   * Registers a pluggable mesh/texture decoder (e.g. Draco, Meshopt, KTX2).
   */
  public static registerDecoder(type: string, decoder: MeshDecoder): void {
    registerDecoder(type, decoder);
  }

  /**
   * Returns a registered mesh/texture decoder if available.
   */
  public static getDecoder(type: string): MeshDecoder | undefined {
    return getDecoder(type);
  }

  /**
   * Registers a spatial/AR provider (e.g. from `three-live/xr` or default `three-live`).
   * Automatically updates visibility of AR buttons on active <three-live ar> elements.
   */
  public static registerAR(
    provider:
      | ARProvider
      | ((options: ARLaunchOptions) => Promise<ARLaunchResult>),
  ): void {
    getSharedRegistry().arProvider =
      typeof provider === 'function' ? {activateAR: provider} : provider;
    if (typeof document !== 'undefined') {
      document
        .querySelectorAll(`${PRIMARY_ELEMENT_TAG}, ${MODEL_VIEWER_ELEMENT_TAG}`)
        .forEach((el) => {
        if (el instanceof ThreeLiveElement) {
          el.updateARButtonVisibility();
        }
      });
    }
  }

  /**
   * Returns whether an AR provider is currently registered.
   */
  public static isARSupported(): boolean {
    return !!getSharedRegistry().arProvider;
  }

  public static registerPlugin = registerPlugin;
  public static getRegisteredPlugins = getRegisteredPlugins;
  public static registerRenderer = registerWebRendererFactory;

  /**
   * Maximum simultaneous active WebGL contexts kept alive across `<three-live>`
   * elements on a page (default 8, safely below browser 16-context eviction
   * limits). Offscreen LRU viewers above this budget snapshot to a poster image,
   * release their WebGL context, and automatically rehydrate when scrolled back
   * into view.
   */
  static get maxActiveWebGLContexts(): number {
    return getWebGLContextBudgetManager().getMaxActive();
  }

  static set maxActiveWebGLContexts(limit: number) {
    getWebGLContextBudgetManager().setMaxActive(limit);
  }

  /**
   * Optional directory URL hosting self-hosted Draco decoder assets
   * (`draco_wasm_wrapper.js` / `draco_decoder.wasm`). Lazily instantiated only
   * when a loaded `.glb` references `KHR_draco_mesh_compression`. Cross-origin
   * paths require the `remote_content` capability.
   */
  static get dracoDecoderPath(): string | null {
    return getSharedRegistry().dracoDecoderPath ?? null;
  }

  static set dracoDecoderPath(path: string | null) {
    getSharedRegistry().dracoDecoderPath = path;
  }

  /**
   * Optional directory URL hosting self-hosted Basis/KTX2 transcoder assets
   * (`basis_transcoder.js` / `basis_transcoder.wasm`). Cross-origin paths
   * require the `remote_content` capability.
   */
  static get ktx2TranscoderPath(): string | null {
    return getSharedRegistry().ktx2TranscoderPath ?? null;
  }

  static set ktx2TranscoderPath(path: string | null) {
    getSharedRegistry().ktx2TranscoderPath = path;
  }

  /**
   * Optional `KTX2Loader` constructor, factory `(renderer) => loader`, or
   * pre-configured instance used lazily when a `.glb` uses `KHR_texture_basisu`.
   */
  static get ktx2Loader(): unknown {
    return getSharedRegistry().ktx2Loader ?? null;
  }

  static set ktx2Loader(loader: unknown) {
    getSharedRegistry().ktx2Loader = loader ?? null;
  }

  /**
   * Optional Meshopt decoder (e.g. `MeshoptDecoder`) wired lazily into
   * `GLTFLoader` when a `.glb` uses `EXT_meshopt_compression`.
   */
  static get meshoptDecoder(): unknown {
    return getSharedRegistry().meshoptDecoder ?? null;
  }

  static set meshoptDecoder(decoder: unknown) {
    getSharedRegistry().meshoptDecoder = decoder ?? null;
  }

  /**
   * `<model-viewer>` alias of `dracoDecoderPath`. Defaults to the gstatic
   * Draco 1.5.6 decoder like `<model-viewer>` (empty when the build compiles
   * CDN defaults out). Cross-origin locations need `remote_content`.
   */
  static get dracoDecoderLocation(): string {
    return resolveDracoDecoderLocation();
  }

  static set dracoDecoderLocation(value: string) {
    getSharedRegistry().dracoDecoderPath = value;
  }

  /**
   * `<model-viewer>` alias of `ktx2TranscoderPath`. Defaults to the gstatic
   * Basis transcoder; the viewer bundle builds a `KTX2Loader` from it when
   * `ktx2Loader` is not set.
   */
  static get ktx2TranscoderLocation(): string {
    return resolveKtx2TranscoderLocation();
  }

  static set ktx2TranscoderLocation(value: string) {
    getSharedRegistry().ktx2TranscoderPath = value;
  }

  /**
   * URL of a `meshopt_decoder.js` script loaded when a model uses
   * `EXT_meshopt_compression` and no `meshoptDecoder` is set (no default).
   */
  static get meshoptDecoderLocation(): string | null {
    return getSharedRegistry().meshoptDecoderLocation ?? null;
  }

  static set meshoptDecoderLocation(value: string | null) {
    getSharedRegistry().meshoptDecoderLocation = value;
  }

  /** URL of Three.js `LottieLoader.js` for Lottie textures (upstream default). */
  static get lottieLoaderLocation(): string {
    return (
      getSharedRegistry().lottieLoaderLocation ?? defaultLottieLoaderLocation()
    );
  }

  static set lottieLoaderLocation(value: string) {
    getSharedRegistry().lottieLoaderLocation = value;
  }

  /**
   * Lowest render scale (0.25–1, default 0.5) the adaptive resolution
   * controller may drop to while keeping frame rate. `1` turns it off.
   */
  static get minimumRenderScale(): number {
    return getSharedRegistry().minimumRenderScale ?? 0.5;
  }

  static set minimumRenderScale(value: number) {
    if (!Number.isFinite(value)) return;
    if (value > 1 || value < 0.25) {
      console.warn(
        `<${MODEL_VIEWER_ELEMENT_TAG}> minimumRenderScale has been clamped to [0.25, 1].`,
      );
    }
    getSharedRegistry().minimumRenderScale = Math.max(0.25, Math.min(1, value));
  }

  /**
   * `<model-viewer>` page-wide LRU model byte cache capacity (default `5`,
   * `0` disables & clears; also bounded at 128 MiB). Keyed by resolved URL +
   * credentials with concurrent in-flight coalescing and detached-safe copies.
   */
  static get modelCacheSize(): number {
    return getSharedRegistry().modelCacheSize ?? DEFAULT_MODEL_CACHE_SIZE;
  }

  static set modelCacheSize(value: number) {
    const rc = getSharedRegistry().resourceCacheHost;
    if (BUNDLED_HOSTS || rc) rc!.setModelCacheSize(value);
    else if (typeof value === 'number' && value === value) {
      getSharedRegistry().modelCacheSize = value <= 0 ? 0 : Math.floor(value);
    }
  }

  /** Clears the shared page-wide fetched model byte LRU cache. */
  static clearModelCache(): void {
    getSharedRegistry().resourceCacheHost?.clearModelCache();
  }

  /** Clears the shared decoded HDR/UltraHDR payload cache and live viewers' GPU PMREM/skybox caches. */
  static clearEnvironmentCache(): void {
    clearEnvironmentPayloadCache();
  }

  /**
   * Passes every model resource URL (`src` and glTF buffers / images) through
   * `callback` before it is fetched, like `<model-viewer>` `mapURLs()`.
   * Capability checks apply to the returned URL.
   */
  static mapURLs(callback: ((url: string) => string) | null): void {
    getSharedRegistry().mapURL = callback;
  }

  static Model = Model;
  static Material = Material;
  static PBRMetallicRoughness = PBRMetallicRoughness;
  static TextureInfo = TextureInfo;
  static Texture = Texture;
  static Sampler = Sampler;
  static Image = Image;

  protected defaultRendererName = 'auto';
  public viewer: ThreeView | null = null;
  private activeRendererFactory: WebRendererFactory | null = null;
  /** Active rendering `<canvas>` inside the Shadow DOM (or Light DOM fallback). */
  public canvas: HTMLCanvasElement | null = null;
  private stageEl: HTMLDivElement | null = null;
  private overlayEl: HTMLDivElement | null = null;
  private uiRootEl: HTMLDivElement | null = null;
  private progressBarEl: HTMLDivElement | null = null;
  private progressFillEl: HTMLDivElement | null = null;
  private hotspotSlots = new Map<string, HTMLElement>();
  private hasSurfaceHotspots = false;
  private posterEl: HTMLImageElement | null = null;
  private lastEmittedVisibility = false;
  private deferredLazyLoad = false;
  private _arStatus: 'not-presenting' | 'session-started' | 'object-placed' | 'failed' =
    'not-presenting';

  /**
   * Internal Shadow DOM mount container (`part="ui-root"`) for floating plugin
   * HUDs, toasts, and accessibility status nodes. Falls back to `this` when
   * `attachShadow` is unavailable (e.g. headless Node unit-test mocks).
   */
  public get uiRoot(): HTMLElement {
    return this.uiRootEl ?? (this as unknown as HTMLElement);
  }

  private get domMountRoot(): HTMLElement {
    return this.stageEl ?? (this as unknown as HTMLElement);
  }
  private posterHideTimer: ReturnType<typeof setTimeout> | null = null;
  private srStatusEl: HTMLSpanElement | null = null;
  private srAnnounceTimer: ReturnType<typeof setTimeout> | null = null;
  private arButton: HTMLButtonElement | null = null;
  protected currentModel:
    | GLBData
    | ArrayBuffer
    | ArrayBufferView
    | string
    | null = null;
  protected activeXRSession: any = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Host scene limits to apply when `currentModel` is (re)loaded. */
  private currentModelLimits: HostSceneLimits | undefined = undefined;
  // tslint:disable-next-line:no-any
  private getEffectiveCameraControls(): boolean {
    return this.hasAttribute('camera-controls')
      ? this.cameraControls
      : (this._sceneCameraOptions?.cameraControls ?? this.cameraControls);
  }
  private getEffectiveDisablePan(): boolean {
    return this.hasAttribute('disable-pan')
      ? this.disablePan
      : (this._sceneCameraOptions?.disablePan ?? this.disablePan);
  }
  private getEffectiveDisableZoom(): boolean {
    return this.hasAttribute('disable-zoom')
      ? this.disableZoom
      : (this._sceneCameraOptions?.disableZoom ?? this.disableZoom);
  }

  private _originalGltfJson: Record<string, any> | null = null;
  private _sceneThreeLive: SceneThreeLiveExtra | null = null;
  private _sceneCameraOptions: SceneCameraOptionsExtra | null = null;
  private _hasSceneCameraDefaults = false;
  private _sceneViewerAppliedAttrs?: Set<string>;
  private _applyingSceneViewerAttrs = false;
  private _syncingVariant = false;
  private _assetResolver?: AssetBytesResolver | null;
  private _assetResolverLimits?: AssetResolverLimits | null;
  private _lastAssetResolution: {
    readonly resolved: readonly AssetResolutionRecord[];
    readonly diagnostics: readonly AssetResolveDiagnostic[];
  } | null = null;

  /** Per-element host GLB resolver (`undefined` inherits static `ThreeLiveElement.assetResolver`; `null` disables). */
  get assetResolver(): AssetBytesResolver | null | undefined {
    return this._assetResolver;
  }

  set assetResolver(value: AssetBytesResolver | null | undefined) {
    if (value !== undefined && value !== null && typeof value !== 'function') {
      throw new Error('SecurityError: assetResolver must be a function, null, or undefined.');
    }
    this._assetResolver = value;
  }

  /** Per-element limits for host GLB asset resolution. */
  get assetResolverLimits(): AssetResolverLimits | null | undefined {
    return this._assetResolverLimits;
  }

  set assetResolverLimits(value: AssetResolverLimits | null | undefined) {
    if (
      value !== undefined &&
      value !== null &&
      (typeof value !== 'object' || Array.isArray(value))
    ) {
      throw new Error(
        'SecurityError: assetResolverLimits must be an object, null, or undefined.',
      );
    }
    this._assetResolverLimits = value;
  }

  /** Summary from the most recent `userData.asset` placeholder resolution, or `null`. */
  get lastAssetResolution(): {
    readonly resolved: readonly AssetResolutionRecord[];
    readonly diagnostics: readonly AssetResolveDiagnostic[];
  } | null {
    return this._lastAssetResolution;
  }
  private isModelLoaded = false;
  private isRevealed = false;
  private isConnectedEl = false;
  private posterForcedVisible = false;
  private onKeyDownBound: ((e: KeyboardEvent) => void) | null = null;
  private onWinKeyDownBound: ((e: KeyboardEvent) => void) | null = null;
  private onWinKeyUpBound: ((e: KeyboardEvent) => void) | null = null;
  private onWinBlurBound: (() => void) | null = null;
  private onNavChangeBound: (() => void) | null = null;
  private orbitKeysDown = new Set<string>();
  private orbitKeyShift = false;
  private orbitKeyAlt = false;
  private orbitKeyRaf: number | null = null;
  private orbitKeyLastMs = 0;
  private onInteractionRevealBound: ((e: Event) => void) | null = null;

  /** Sanitized `scenes[active].extras.threeLive` defaults from the loaded model, or `null`. */
  get sceneThreeLive(): SceneThreeLiveExtra | null {
    return this._sceneThreeLive;
  }

  public getLoadedModel():
    | GLBData
    | ArrayBuffer
    | ArrayBufferView
    | string
    | null {
    return this.currentModel;
  }

  private scriptHandle: ScriptExecutionHandle | null = null;
  private loadController: AbortController | null = null;
  private scriptSrcScheduleToken = 0;

  private beginLoad(): AbortController {
    const previous = this.loadController;
    const handle = this.scriptHandle;
    const current = new AbortController();
    this.loadController = current;
    this.scriptHandle = null;
    previous?.abort();
    handle?.terminate();
    return current;
  }
  private resizeObserver: ResizeObserver | null = null;
  private windowResizeHandler: (() => void) | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private isInViewport = true;
  /**
   * Viewport intersection for `modelIsVisible`, `false`
   * until the first IntersectionObserver report like `<model-viewer>`
   * (`true` where IntersectionObserver is unavailable).
   */
  private inViewportStrict = typeof IntersectionObserver === 'undefined';

  private visibilityChangeHandler: (() => void) | null = null;
  private evictedByPool = false;
  /** True while a WebXR session needs WebGL and the element normally uses WebGPU. */
  private xrNeedsWebGL = false;
  /** True after an unexpected WebGPU `GPUDevice` loss so recovery stays on WebGL2. */
  private webgpuFallbackToWebGL = false;
  private webgpuRecovering = false;
  private contextLostSnapshot: ViewerSnapshot | null = null;
  private pendingRestoreSnapshot: ViewerSnapshot | null = null;
  private _poolClient?: WebGLContextClient;
  private getPoolClient(): WebGLContextClient {
    return (this._poolClient ??= {
      isInViewport: () => this.isInViewport,
      isProtectedFromEviction: () =>
        Boolean(
          this.activeXRSession?.isSessionActive?.() ||
            this.viewer?.xrSessionActive,
        ),
      evictWebGLContext: () => this.evictFromContextPool(),
    });
  }

  connectedCallback(): void {
    for (const prop of [
      'capabilities',
      'allowClientScripts',
      'sandboxLimits',
    ] as const) {
      if (Object.prototype.hasOwnProperty.call(this, prop)) {
        const selfRec = this as unknown as Record<string, unknown>;
        const val = selfRec[prop];
        delete selfRec[prop];
        selfRec[prop] = val;
      }
    }
    if (typeof document === 'undefined') return;
    this.ensureShadowRoot();
    if (!this.shadowRoot) {
      if (!this.style.display || this.style.display === 'inline') {
        this.style.display = 'block';
      }
      if (
        typeof getComputedStyle === 'function' &&
        getComputedStyle(this).position === 'static'
      ) {
        this.style.position = 'relative';
      }
      this.style.overflow = 'hidden';
    }

    this.isConnectedEl = true;
    connectedThreeLiveElements.add(this);
    this.syncPluginAttributeObserver();
    const pr5 = getElPr5(this);
    if (!pr5.cb && typeof this.addEventListener === 'function') {
      pr5.cb = (ev: Event) => onExtraChanged(this, ev);
      this.addEventListener('extra-model-changed', pr5.cb);
    }
    this.setupDOM();
    this.setupAccessibility();
    this.setupResizeObserver();
    this.setupIntersectionObserver();
    this.setupVisibilityListener();

    if (this.reveal === 'auto') {
      this.isRevealed = true;
      const startAutoReveal = () => {
        this.initViewer();
        if (this.loading === 'lazy' && !this.isInViewport) {
          this.deferredLazyLoad = true;
        } else {
          this.deferredLazyLoad = false;
          this.triggerInitialLoad();
        }
      };
      if (this.resolveRendererFactory()) {
        startAutoReveal();
      } else {
        // In ESM/deferred bundles, `three-live-element.ts` defines `<three-live>`
        // before the entry module (`index.ts` / `viewer.ts` / `webgpu-viewer.ts`)
        // calls `registerRenderer()`. Deferring one microtask lets the entry
        // module finish evaluating before upgrading static HTML elements
        // (matching `scheduleScriptSrc()`).
        queueMicrotask(() => {
          if (!this.isConnectedEl || !this.isRevealed || this.viewer) return;
          startAutoReveal();
        });
      }
    } else {
      this.isRevealed = false;
      if (this.reveal === 'interaction') {
        this.bindInteractionReveal();
      }
    }

    applyModelViewerGlobalConfig();
    this.syncScrollListener();
    this.syncSchema();
    this.scheduleInteractionPrompt();
    for (const plugin of getRegisteredPlugins()) {
      plugin.onElementConnected?.(this);
    }
  }

  private triggerInitialLoad(): void {
    const src = this.getAttribute('src');
    const scriptSrc = this.getAttribute('script-src');
    if (src) {
      this.loadModel(src).catch(() => {});
    } else if (getElPr5(this).er) {
      loadExtRenderer(this).catch(() => {});
    } else if (getActiveExtras(this).length > 0) {
      this.trackLoad(syncExtras(this, true)).catch(() => {});
    } else if (scriptSrc) {
      this.scheduleScriptSrc(scriptSrc);
    } else {
      this.scheduleInlineScript();
    }
  }

  /**
   * Loads `script-src` once a script runner exists. The default/full IIFE
   * bundles define `<three-live>` before they call `registerScriptRunner()`,
   * so with `<script type="module">`, `defer`, or an end-of-body bundle,
   * elements already in the page upgrade mid-bundle with no runner yet.
   * Waiting one microtask lets the bundle finish evaluating (matching
   * `scheduleInlineScript()`). A newer load or a changed `script-src` wins.
   */
  private scheduleScriptSrc(src: string): void {
    if (getSharedRegistry().scriptRunner) {
      this.loadScriptFromSrc(src).catch(() => {});
      return;
    }
    const pending = this.loadController;
    const token = ++this.scriptSrcScheduleToken;
    queueMicrotask(() => {
      if (
        token !== this.scriptSrcScheduleToken ||
        this.loadController !== pending ||
        this.getAttribute('script-src') !== src
      ) {
        return;
      }
      this.loadScriptFromSrc(src).catch(() => {});
    });
  }

  private bindInteractionReveal(): void {
    if (this.onInteractionRevealBound || typeof this.addEventListener !== 'function') {
      return;
    }
    this.onInteractionRevealBound = () => {
      this.dismissPoster();
    };
    this.addEventListener('pointerdown', this.onInteractionRevealBound, {
      once: true,
    });
    this.addEventListener('click', this.onInteractionRevealBound, {once: true});
  }

  private unbindInteractionReveal(): void {
    if (!this.onInteractionRevealBound) return;
    if (typeof this.removeEventListener === 'function') {
      this.removeEventListener('pointerdown', this.onInteractionRevealBound);
      this.removeEventListener('click', this.onInteractionRevealBound);
    }
    this.onInteractionRevealBound = null;
  }

  /**
   * Runs the inline `<script type="text/three">` scene once it can actually
   * run. Two common setups used to skip it:
   * - The bundle defines `<three-live>` before it registers its script runner
   *   (the default and full bundles), so elements already in the page (a
   *   `defer` / `type="module"` / end-of-body bundle) upgraded with no runner.
   *   Waiting one microtask lets the bundle finish evaluating first.
   * - A classic `<script>` in `<head>` upgrades the element when its start tag
   *   is parsed, before its children exist. If the document is still loading
   *   and no inline script is there yet, check again on `DOMContentLoaded`.
   * A load started in the meantime (`src`, `executeScript`, ...) wins.
   */
  private scheduleInlineScript(): void {
    const pending = this.loadController;
    const run = () => {
      // `text/three` is the documented form; `text/three-live` is an alias.
      const inline = this.querySelector(
        'script[type="text/three"], script[type="text/three-live"]',
      );
      // Disconnecting or any newer load replaces `loadController`.
      if (this.loadController === pending && inline?.textContent) {
        this.executeScript(inline.textContent).catch(() => {});
        return true;
      }
      return false;
    };
    // If the script is not parsed yet, `DOMContentLoaded` is still to come
    // (a listener added after it is simply never called).
    queueMicrotask(
      () => run() || document.addEventListener('DOMContentLoaded', run),
    );
  }

  private pluginAttrObserver: MutationObserver | null = null;
  private notifiedPluginAttrs = new Map<string, string | null>();

  /**
   * Lazily attaches a filtered `MutationObserver` ONLY for plugin-declared
   * `observedAttributes` that are not already observed by this element class
   * (or subclass). Coalesces rapid mutations per batch and replays initial /
   * pre-connect values on connect or late plugin registration.
   */
  private syncPluginAttributeObserver(replayAttrs?: readonly string[]): void {
    this.pluginAttrObserver?.disconnect();
    this.pluginAttrObserver = null;
    if (!this.isConnectedEl) return;
    const coreAttrs = new Set(
      (this.constructor as any)?.observedAttributes ??
        ThreeLiveElement.observedAttributes,
    );
    const extraAttrs = getRegisteredPluginAttributes().filter(
      (a) => !coreAttrs.has(a),
    );
    if (!extraAttrs.length) return;

    const notify = (n: string, o: string | null, v: string | null) => {
      this.notifiedPluginAttrs.set(n, v);
      for (const p of getRegisteredPlugins()) p.onAttributeChanged?.(this, n, o, v);
    };
    for (const attr of replayAttrs
      ? replayAttrs.filter((a) => !coreAttrs.has(a))
      : extraAttrs) {
      const v = this.getAttr(attr);
      const o = this.notifiedPluginAttrs.get(attr) ?? null;
      if (v !== o) notify(attr, o, v);
    }

    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver((records) => {
      const firstOld = new Map<string, string | null>();
      for (const rec of records) {
        if (rec.attributeName && !firstOld.has(rec.attributeName)) {
          firstOld.set(rec.attributeName, rec.oldValue);
        }
      }
      for (const [n, o] of firstOld) {
        const v = this.getAttr(n);
        if (o !== v) notify(n, o, v);
      }
    });
    observer.observe(this as unknown as Node, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: extraAttrs,
    });
    this.pluginAttrObserver = observer;
  }

  disconnectedCallback(): void {
    this.isConnectedEl = false;
    const pr5 = getElPr5(this);
    pr5.ab?.abort();
    pr5.ab = null;
    if (pr5.cb && typeof this.removeEventListener === 'function') {
      this.removeEventListener('extra-model-changed', pr5.cb);
      pr5.cb = null;
    }
    if (pr5.a) {
      if (pr5.am) {
        pr5.a.removeEventListener?.('message', pr5.am);
        pr5.am = null;
      }
      pr5.a.remove?.();
      pr5.a = null;
    }
    this.interactStop?.(this.interactSource ?? 'none', 'pointercancel');
    this.syncScrollListener();
    this.pluginAttrObserver?.disconnect();
    this.pluginAttrObserver = null;
    connectedThreeLiveElements.delete(this);

    for (const plugin of getRegisteredPlugins()) {
      plugin.onElementDisconnected?.(this);
    }
    this.isRevealed = false;
    this.posterForcedVisible = false;
    this.evictedByPool = false;
    this.clearRestoreSnapshots();
    getWebGLContextBudgetManager().release(this.getPoolClient());
    this.unbindInteractionReveal();
    this.clearOrbitKeys();
    if (this.onKeyDownBound && typeof this.removeEventListener === 'function') {
      this.removeEventListener('keydown', this.onKeyDownBound);
      if (this.onNavChangeBound) {
        this.removeEventListener('three-navigation-change', this.onNavChangeBound);
      }
      for (const t of ['pointerdown', 'wheel', 'keydown']) {
        this.removeEventListener(t, this.onUserInteractionBound!);
      }
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      if (this.onWinKeyDownBound) window.removeEventListener('keydown', this.onWinKeyDownBound);
      if (this.onWinKeyUpBound) window.removeEventListener('keyup', this.onWinKeyUpBound);
      if (this.onWinBlurBound) window.removeEventListener('blur', this.onWinBlurBound);
    }
    this.onKeyDownBound = null;
    this.onWinKeyDownBound = null;
    this.onWinKeyUpBound = null;
    this.onWinBlurBound = null;
    this.onNavChangeBound = null;
    if (this.promptTimer) clearTimeout(this.promptTimer);
    this.promptTimer = null;
    this.schemaEl?.remove();
    this.schemaEl = null;
    if (this.posterHideTimer) clearTimeout(this.posterHideTimer);
    this.posterHideTimer = null;
    if (this.srAnnounceTimer) clearTimeout(this.srAnnounceTimer);
    this.srAnnounceTimer = null;
    this.beginLoad().abort();
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.windowResizeHandler && typeof window !== 'undefined') {
      window.removeEventListener?.('resize', this.windowResizeHandler);
      window.visualViewport?.removeEventListener?.('resize', this.windowResizeHandler);
      this.windowResizeHandler = null;
    }
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.inViewportStrict = typeof IntersectionObserver === 'undefined';
    if (
      this.visibilityChangeHandler &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener(
        'visibilitychange',
        this.visibilityChangeHandler,
      );
    }
    this.visibilityChangeHandler = null;
    this.activeXRSession?.stop?.().catch?.(() => {});
    this.activeXRSession = null;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
    this.viewer?.destroy();
    this.viewer = null;
    this.activeRendererFactory = null;
    this._originalGltfJson = null;
    this.isModelLoaded = false;
    this.deferredLazyLoad = false;
    this.syncModelVisibility();
  }

  attributeChangedCallback(
    name: string,
    oldVal: string | null,
    newVal: string | null,
  ): void {
    // Camera attributes match upstream `<model-viewer>` `hasChanged: () => true`
    // so repeating an identical attribute string (e.g. after limit changes or
    // user drag) still re-applies the target camera state.
    if (!this._applyingSceneViewerAttrs) {
      this._sceneViewerAppliedAttrs?.delete(name);
    }
    const isCameraAttr = SCROLL_ATTRS.includes(name);
    if (oldVal === newVal && (!isCameraAttr || newVal === null)) return;
    const v = this.viewer;
    let needsRender = false;
    if (isCameraAttr) {
      this.syncScrollListener();
      // `<model-viewer>`: camera attribute changes cancel `interact()`.
      if (this.interactSource) this.interactSource = 'none';
    }

    switch (name) {
      case 'src':
        if (newVal && (this.isRevealed || !this.isConnectedEl || this.reveal === 'auto')) {
          this.loadModel(newVal).catch(() => {});
        } else if (!newVal) {
          this.clearRestoreSnapshots();
          this.beginLoad().abort();
          const pr5 = getElPr5(this);
          pr5.ab?.abort();
          pr5.lp = false;
          if (getActiveExtras(this).length > 0) {
            this.trackLoad(syncExtras(this, true)).catch(() => {});
          } else {
            this.viewer?.clearScene();
            this.currentModel = null;
            this._originalGltfJson = null;
            this._sceneThreeLive = null;
            this._sceneCameraOptions = null;
            this._hasSceneCameraDefaults = false;
            this.applySceneViewerDefaults(null);
            this.isModelLoaded = false;
            recordExtras(this, []);
            this.syncModelVisibility();
            if (this.isLostWebGPUViewer()) {
              this.handleWebGPUDeviceLost({reason: 'unknown'}, true);
            } else {
              this.viewer?.requestRender?.();
            }
          }
        }
        this.syncSchema();
        break;

      case 'camera-target': {
        if (!v) break;
        const rawAttr =
          newVal === null
            ? (this._sceneCameraOptions?.cameraTarget ?? '')
            : newVal;
        const raw = rawAttr.trim().toLowerCase();
        if (raw === '' || raw.split(/\s+/).every((p) => p === 'auto')) {
          // Removing the attribute (or `camera-target="auto"` / `"auto auto auto"`)
          // returns the orbit pivot to the model's bounding-box center.
          v.clearTarget();
          (v as {setInitialTarget?: (t: null) => void}).setInitialTarget?.(null);
          break;
        }
        const t = this.parseCameraTarget(rawAttr);
        if (t) {
          v.setTarget(t[0], t[1], t[2]);
          (
            v as {setInitialTarget?: (t: [number, number, number]) => void}
          ).setInitialTarget?.(t);
        }
        break;
      }

      case 'min-camera-orbit':
      case 'max-camera-orbit':
        if (v) {
          const min = this.parseOrbitLimit(
            this.hasAttribute('min-camera-orbit')
              ? this.getAttr('min-camera-orbit')
              : (this._sceneCameraOptions?.minCameraOrbit ?? null),
          );
          const max = this.parseOrbitLimit(
            this.hasAttribute('max-camera-orbit')
              ? this.getAttr('max-camera-orbit')
              : (this._sceneCameraOptions?.maxCameraOrbit ?? null),
          );
          v.setOrbitLimits({
            minTheta: min.theta,
            maxTheta: max.theta,
            minPhi: min.phi,
            maxPhi: max.phi,
            minDistance: min.distance,
            maxDistance: max.distance,
          });
        }
        break;

      case 'field-of-view':
      case 'min-field-of-view':
      case 'max-field-of-view': {
        v?.setFieldOfViewLimits?.(
          this.getMinimumFieldOfView(),
          this.rawMaximumFieldOfView(),
        );
        if (name === 'field-of-view') {
          const vf = v as {setFramedFieldOfView?: (deg: number) => void} | null;
          if (vf?.setFramedFieldOfView) {
            vf.setFramedFieldOfView(this.rawFieldOfView());
          } else {
            v?.setFieldOfView(this.clampedFieldOfView());
          }
        } else if (v && !v.setFieldOfViewLimits) {
          v.setFieldOfView(this.clampedFieldOfView());
        }
        break;
      }

      case 'zoom-sensitivity':
        v?.setZoomSensitivity?.(this.zoomSensitivity);
        break;

      case 'pan-sensitivity':
        v?.setPanSensitivity?.(this.panSensitivity);
        break;

      case 'interaction-prompt':
      case 'interaction-prompt-style':
      case 'interaction-prompt-threshold':
        this.scheduleInteractionPrompt();
        break;

      case 'a11y':
        this._a11y = undefined;
        this.syncAccessibility();
        break;

      case 'generate-schema':
      case 'ios-src':
        this.syncSchema();
        break;

      case 'camera-lens-shift': {
        if (v) v.setCameraLensShift?.(Number(newVal) || 0);
        break;
      }

      case 'camera-fit-fill': {
        if (v) v.setCameraFitFill(this.parseCameraFitFill(newVal));
        break;
      }

      case 'script-src':
        if (newVal && (this.isRevealed || !this.isConnectedEl || this.reveal === 'auto')) {
          this.scheduleScriptSrc(newVal);
        }
        break;

      case 'poster':
        this.updatePoster(newVal);
        this.syncSchema();
        break;

      case 'reveal':
        if (this.isConnectedEl && !this.isRevealed) {
          if (this.reveal === 'auto') {
            this.dismissPoster();
          } else if (this.reveal === 'interaction') {
            this.bindInteractionReveal();
          } else {
            this.unbindInteractionReveal();
          }
        }
        break;

      case 'touch-action':
        this.syncTouchAction();
        break;

      case 'alt':
        this.syncAccessibility();
        this.syncSchema();
        break;

      case 'camera-orbit':
        this.applyCameraOrbit(newVal);
        break;

      case 'camera-projection': {
        const mode =
          (newVal ?? '').trim().toLowerCase() === 'orthographic'
            ? 'orthographic'
            : 'perspective';
        (v as {setCameraProjection?: (m: 'perspective' | 'orthographic') => void} | null)
          ?.setCameraProjection?.(mode);
        break;
      }

      case 'selected-meshes':
        // Removing or clearing the attribute clears the highlight too.
        v?.setSelectedMeshes?.(this.selectedMeshes);
        needsRender = true;
        break;

      case 'bloom':
      case 'bloom-threshold':
      case 'bloom-radius':
      case 'outline':
      case 'outline-selected':
      case 'outline-color':
        needsRender = true;
        break;

      case 'exposure':
        v?.setExposure(parseExposureValue(newVal, 1.0));
        needsRender = true;
        break;

      case 'exposure-min':
      case 'exposure-max':
      case 'exposure-speed':
        v?.setAdaptiveExposureConfig?.({
          min: this.exposureMin,
          max: this.exposureMax,
          speed: this.exposureSpeed,
        });
        needsRender = true;
        break;

      case 'max-dpr':
        v?.setMaxDpr(parseOptNumAttr(newVal, true));
        needsRender = true;
        break;

      case 'texture-anisotropy':
        v?.setTextureAnisotropy?.(parseOptNumAttr(newVal, true));
        needsRender = true;
        break;

      case 'shadow-intensity':
      case 'shadow-softness':
        v?.setShadow(this.shadowIntensity, this.shadowSoftness);
        break;

      case 'tone-mapping':
        // Removing the attribute (newVal === null) restores `neutral`.
        v?.setToneMapping(normalizeToneMapping(newVal));
        break;

      case 'time-of-day':
        if (v && getSharedRegistry().lightingRuntimeHost?.isSyncingControls?.(v)) break;
        v?.setTimeOfDay?.(newVal);
        needsRender = true;
        break;

      case 'mood':
        // Ignore no-op empty/null attribute churn (`null <-> ''`) caused by
        // frameworks normalizing an unset `mood=""` via `removeAttribute`, so
        // an active `time-of-day` is not wiped out (matches Android/iOS).
        if ((newVal === null || newVal === '') && (oldVal === null || oldVal === '')) break;
        v?.setMood?.(newVal);
        needsRender = true;
        break;

      case 'sun-azimuth':
        v?.setSunAzimuth?.(this.sunAzimuth);
        needsRender = true;
        break;

      case 'daylight-lamps':
        v?.setDaylightLamps?.(this.daylightLamps);
        needsRender = true;
        break;

      case 'daylight-controls':
        v?.setDaylightControls?.(newVal);
        break;

      case 'sky':
      case 'sky-clouds':
      case 'ibl-neutrality':
      case 'solar-latitude':
      case 'solar-longitude':
      case 'solar-date':
      case 'solar-tz':
      case 'north-yaw':
        if (v && getSharedRegistry().lightingRuntimeHost?.isSyncingControls?.(v)) break;
        v?.setSkyConfig?.({[name.replace(/-./g, (m) => m[1]!.toUpperCase())]: newVal});
        needsRender = true;
        break;

      case 'fog':
        v?.setFog?.(newVal);
        needsRender = true;
        break;

      case 'environment-image':
        v?.setEnvironmentImage(newVal)
          ?.then?.(() => this.fireEvent('environment-change'))
          ?.catch?.(() => {});
        break;

      case 'orientation':
      case 'scale':
        this.syncModelTransform();
        break;

      case 'ar-placement':
      case 'ar-scale':
      case 'ar-usdz-max-texture-size':
        break;

      case 'skybox-height':
        v?.setSkyboxHeight?.(this.parseSkyboxHeight());
        break;

      case 'skybox-image':
        v?.setSkyboxImage?.(newVal)
          ?.then?.(() => this.fireEvent('environment-change'))
          ?.catch?.(() => {});
        break;

      case 'camera-controls': {
        const interactive = this.hasAttribute('camera-controls')
          ? this.cameraControls
          : (this._sceneCameraOptions?.cameraControls ?? this.cameraControls);
        if (!interactive) this.clearOrbitKeys();
        v?.setInteractive?.(interactive);
        this.syncTouchAction();
        this.syncAccessibility();
        this.scheduleInteractionPrompt();
        break;
      }

      case 'disable-zoom':
        (v as {setDisableZoom?: (b: boolean) => void} | null)?.setDisableZoom?.(
          this.hasAttribute('disable-zoom')
            ? this.disableZoom
            : (this._sceneCameraOptions?.disableZoom ?? this.disableZoom),
        );
        break;

      case 'disable-pan':
        (v as {setDisablePan?: (b: boolean) => void} | null)?.setDisablePan?.(
          this.hasAttribute('disable-pan')
            ? this.disablePan
            : (this._sceneCameraOptions?.disablePan ?? this.disablePan),
        );
        break;

      case 'disable-tap':
        (v as {setDisableTap?: (b: boolean) => void} | null)?.setDisableTap?.(
          this.disableTap,
        );
        break;

      case 'orbit-sensitivity':
        (
          v as {setOrbitSensitivity?: (n: number) => void} | null
        )?.setOrbitSensitivity?.(this.orbitSensitivity);
        break;

      case 'interpolation-decay':
        (
          v as {setInterpolationDecay?: (n: number) => void} | null
        )?.setInterpolationDecay?.(this.interpolationDecay);
        break;

      case 'shadow-map-size':
        (
          v as {setShadowMapSize?: (n: number | null) => void} | null
        )?.setShadowMapSize?.(parseShadowMapSize(newVal));
        break;

      case 'max-local-shadow-lights': {
        const n = parseOptNumAttr(newVal);
        v?.setMaxLocalShadowLights?.(n !== null ? clampMaxLocalShadowLights(n) : null);
        break;
      }

      case 'max-active-local-lights':
        v?.setMaxActiveLocalLights?.(parseMaxActiveLocalLights(newVal));
        break;

      case 'quality':
        v?.setQualityPreset?.(newVal);
        break;

      case 'autoplay':
        v?.setAutoplay(newVal !== null && newVal !== 'false');
        break;

      case 'animation-name':
        if (v && newVal !== null) {
          v.setAnimationName(newVal, this.animationCrossfadeDuration / 1000);
        }
        break;

      case 'variant-name':
        if (v && !this._syncingVariant) this.selectVariant(newVal);
        break;

      case 'auto-rotate':
        v?.setAutoRotate(
          newVal !== null
            ? newVal !== 'false'
            : (this._sceneCameraOptions?.autoRotate ?? false),
        );
        break;

      case 'auto-rotate-delay':
        v?.setAutoRotateDelay(this.autoRotateDelay);
        break;

      case 'rotation-per-second':
        v?.setAutoRotateSpeed(
          this.parseRotationPerSecond(
            newVal !== null
              ? newVal
              : (this._sceneCameraOptions?.rotationPerSecond ?? null),
          ),
        );
        break;

      case 'ar':
        this.updateARButtonVisibility();
        break;

      case 'renderer': {
        const nextFactory = this.resolveRendererFactory();
        if (
          v &&
          this.isConnectedEl &&
          this.isRevealed &&
          nextFactory &&
          this.activeRendererFactory &&
          nextFactory !== this.activeRendererFactory
        ) {
          this.evictFromContextPool();
          this.rehydrateFromContextPool();
        } else {
          needsRender = true;
        }
        break;
      }

      case 'shadow-maps':
        if (v) v.shadowMaps = newVal !== null ? this.shadowMaps : undefined;
        needsRender = true;
        break;

      case 'section-plane':
      case 'section-gizmo':
      case 'section-cap':
      case 'section-cap-color':
        // Color, WebGPU, and shadow passes read section attributes from the
        // host element each frame; just schedule a redraw.
        needsRender = true;
        break;

      case 'cutaway':
        // `cutaway="off"` disables `userData.xr.cutaway` dollhouse culling
        // without recompiling the scene; any other value (or none) enables it.
        if (v) {
          v.cutawayEnabled = this.cutawayEnabled;
          needsRender = true;
        }
        break;

      case 'capabilities':
        if (!this._syncingCapsAttr) {
          this.__tlCapsOverride = null;
          this.__tlCapsInit = null;
        }
        resetCapabilityDenials(this);
        break;

      case 'allow-client-scripts':
        resetCapabilityDenials(this);
        break;
    }

    if (needsRender && v) {
      (v.requestRender ?? v.render)?.call(v);
    }

    for (const plugin of getRegisteredPlugins()) {
      plugin.onAttributeChanged?.(this, name, oldVal, newVal);
    }
  }

  // -------------------------------------------------------------------------
  // Getters and Setters for Properties
  // -------------------------------------------------------------------------

  protected getAttr(name: string): string | null {
    return this.getAttribute?.(name) ?? null;
  }
  protected setAttr(name: string, val: string | number | null): void {
    if (val !== null) this.setAttribute(name, String(val));
    else this.removeAttribute(name);
  }
  protected getBoolAttr(name: string): boolean {
    return this.hasAttribute(name) && this.getAttr(name) !== 'false';
  }
  protected setBoolAttr(name: string, val: boolean): void {
    this.setAttr(name, val ? '' : null);
  }
  protected getFloatAttr(name: string, fallback: number): number {
    const val = this.getAttr(name);
    return val !== null ? parseFloat(val) : fallback;
  }

  /**
   * Mandatory sandbox mode for procedural scripts (`'worker'` or `'iframe'`).
   *
   * Defaults to `'iframe'` when `ThreeLiveElement.sandboxIframeSrc` is
   * explicitly configured, or `'worker'` otherwise. The raw attribute value is
   * forwarded to the script runner so disallowed values (`"none"`,
   * `"unsafe-host-realm"`, etc.) are rejected with a SecurityError.
   */
  get sandbox(): SandboxMode | string {
    return (
      this.getAttr('sandbox') ||
      (getSharedRegistry().sandboxIframeSrc ? 'iframe' : 'worker')
    );
  }
  set sandbox(value: SandboxMode | string) {
    this.setAttr('sandbox', value);
  }

  /** Optional per-element callback invoked whenever a capability check is denied. */
  onCapabilityDenied: ((detail: CapabilityDeniedDetail) => void) | null = null;
  /** Internal structured capability override set via `el.capabilities = {...}`. */
  __tlCapsOverride: ThreeLiveCapabilities | null = null;
  __tlCapsInit: ThreeLiveCapabilitiesInit | null = null;
  private _syncingCapsAttr = false;

  /** Effective normalized capability policy for this element. */
  get capabilities(): ThreeLiveCapabilities {
    return resolveHostCapabilities(this);
  }

  set capabilities(value: ThreeLiveCapabilitiesInput | null | undefined) {
    resetCapabilityDenials(this);
    this.__tlCapsOverride = null;
    if (value == null) {
      this.__tlCapsInit = null;
      if (
        typeof this.hasAttribute === 'function' &&
        this.hasAttribute('capabilities')
      ) {
        this.removeAttribute('capabilities');
      } else {
        for (const plugin of getRegisteredPlugins()) {
          plugin.onAttributeChanged?.(this, 'capabilities', null, null);
        }
      }
    } else if (typeof value === 'string') {
      this.__tlCapsInit = null;
      this.setAttr('capabilities', value);
    } else {
      this.__tlCapsInit = value;
      if (
        typeof this.hasAttribute === 'function' &&
        this.hasAttribute('capabilities')
      ) {
        this._syncingCapsAttr = true;
        try {
          this.removeAttribute('capabilities');
        } finally {
          this._syncingCapsAttr = false;
        }
      } else {
        for (const plugin of getRegisteredPlugins()) {
          plugin.onAttributeChanged?.(this, 'capabilities', null, null);
        }
      }
    }
  }

  /** Returns `true` when `capability` (and optional `url`) is granted on this element. */
  hasCapability(capability: ThreeLiveCapabilityName, url?: string): boolean {
    const caps = this.capabilities;
    if (capability === 'remote_content') {
      return hasCapabilityInPolicy(caps, 'remote_content', url);
    }
    if (capability === 'ai') {
      return hasCapabilityInPolicy(caps, 'ai', url);
    }
    return hasCapabilityInPolicy(caps, capability, url);
  }

  /**
   * Evaluates `capability` at a sensitive point of access. Logs a diagnostic and
   * dispatches `capability-denied` when refused, returning `false` without throwing.
   */
  checkCapability(
    capability: ThreeLiveCapabilityName,
    feature: string,
    options?: {readonly url?: string; readonly dedup?: boolean},
  ): boolean {
    return checkHostCapability(this, capability, feature, options);
  }

  /**
   * Opt-in flag enabling client-modified procedural script strings on this
   * element (`executeScript(code)` and inline `<script type="text/three">`).
   *
   * Alias for the `'scripts'` capability.
   */
  get allowClientScripts(): boolean {
    return this.hasCapability('scripts');
  }
  set allowClientScripts(value: boolean) {
    this.setBoolAttr('allow-client-scripts', value);
  }

  get turntableRotation(): number {
    return this.viewer ? this.viewer.turntableRotation : 0;
  }

  get ar(): boolean {
    return this.hasAttribute('ar');
  }
  set ar(val: boolean) {
    this.setBoolAttr('ar', val);
  }

  /** Lazy load & reveal timing (`'auto' | 'interaction' | 'manual'`). */
  get reveal(): RevealMode {
    const raw = this.getAttr('reveal')?.trim().toLowerCase();
    return raw === 'interaction' || raw === 'manual' ? raw : 'auto';
  }
  set reveal(val: RevealMode | null) {
    this.setAttr('reveal', val);
  }

  /**
   * Touch scroll gesture policy (`'pan-y'` default when `camera-controls` is
   * enabled so vertical page scrolling stays smooth on mobile; set `'none'`
   * for unconstrained vertical pitch drag).
   */
  get touchAction(): TouchActionMode {
    const raw = this.getAttr('touch-action')?.trim().toLowerCase();
    if (
      raw === 'pan-y' ||
      raw === 'pan-x' ||
      raw === 'none' ||
      raw === 'auto'
    ) {
      return raw;
    }
    return this.getEffectiveCameraControls() ? 'pan-y' : 'auto';
  }
  set touchAction(val: TouchActionMode | null) {
    this.setAttr('touch-action', val);
  }

  /** `true` once the current 3D model has finished loading (`<model-viewer>` parity). */
  get loaded(): boolean {
    return this.isModelLoaded;
  }

  /** `true` when animation playback is paused (`<model-viewer>` parity). */
  get paused(): boolean {
    return (
      (
        this.viewer as {isAnimationPaused?: () => boolean} | null
      )?.isAnimationPaused?.() ?? true
    );
  }

  /** Loading policy (`'auto' | 'lazy' | 'eager'`, `<model-viewer>` parity). */
  get loading(): 'auto' | 'lazy' | 'eager' {
    const raw = this.getAttr('loading')?.trim().toLowerCase();
    return raw === 'lazy' || raw === 'eager' ? raw : 'auto';
  }
  set loading(val: 'auto' | 'lazy' | 'eager' | null) {
    this.setAttr('loading', val);
  }

  private _inputSensitivity = 1;

  /** Global multiplier on all pointer input (default `1`, JS-only like `<model-viewer>`). */
  get inputSensitivity(): number {
    return this._inputSensitivity ?? 1;
  }
  set inputSensitivity(val: number) {
    this._inputSensitivity = Number.isFinite(val) && val >= 0 ? val : 1;
    this.viewer?.setInputSensitivity?.(this._inputSensitivity);
  }

  /** Animation crossfade time in ms when `animation-name` changes (default `300`). */
  get animationCrossfadeDuration(): number {
    const v = this.getFloatAttr('animation-crossfade-duration', 300);
    return Number.isFinite(v) && v >= 0 ? v : 300;
  }
  set animationCrossfadeDuration(val: number) {
    this.setAttr('animation-crossfade-duration', val);
  }

  private _a11y?: Record<string, string> | null;

  /**
   * Screen-reader strings keyed like `<model-viewer>` (`front`, `upper-left`,
   * ..., `interaction-prompt`), as an object or the `a11y` JSON attribute.
   */
  get a11y(): Record<string, string> | null {
    if (this._a11y === undefined) {
      const raw = this.getAttr('a11y');
      try {
        this._a11y = raw ? sanitizeA11y(JSON.parse(raw)) : null;
      } catch {
        this._a11y = null;
      }
    }
    return this._a11y ?? null;
  }
  set a11y(val: Record<string, string> | string | null) {
    if (typeof val === 'string' || val == null) {
      this.setAttr('a11y', val ?? null);
      this._a11y = undefined;
    } else {
      this._a11y = sanitizeA11y(val);
    }
    this.syncAccessibility();
  }

  /** `<model-viewer>` interaction prompt mode (`'auto' | 'none'`, default `'auto'`). */
  get interactionPrompt(): 'auto' | 'none' {
    return this.getAttr('interaction-prompt') === 'none' ? 'none' : 'auto';
  }

  /** `true` for elements registered under a `<model-viewer>` tag. */
  private get isModelViewerTag(): boolean {
    return modelViewerTags.has(String(this.localName ?? '').toLowerCase());
  }
  set interactionPrompt(val: 'auto' | 'none' | null) {
    this.setAttr('interaction-prompt', val);
  }

  /** `<model-viewer>` interaction prompt style (`'wiggle' | 'basic'`, default `'wiggle'`). */
  get interactionPromptStyle(): 'wiggle' | 'basic' {
    return this.getAttr('interaction-prompt-style') === 'basic'
      ? 'basic'
      : 'wiggle';
  }
  set interactionPromptStyle(val: 'wiggle' | 'basic' | null) {
    this.setAttr('interaction-prompt-style', val);
  }

  /** `<model-viewer>` bounding-box framing mode (`'legacy' | 'tight'`, default `'legacy'`). */
  get bounds(): 'legacy' | 'tight' {
    return this.getAttr('bounds') === 'tight' ? 'tight' : 'legacy';
  }
  set bounds(val: 'legacy' | 'tight' | null) {
    this.setAttr('bounds', val);
  }

  /** Current AR presentation state (`'not-presenting' | 'session-started' | 'object-placed' | 'failed'`). */
  get arStatus():
    | 'not-presenting'
    | 'session-started'
    | 'object-placed'
    | 'failed' {
    return this._arStatus;
  }

  private setARStatus(
    status: 'not-presenting' | 'session-started' | 'object-placed' | 'failed',
    error?: Error,
  ): void {
    this._arStatus = status;
    if (typeof this.setAttribute === 'function') {
      this.setAttribute('ar-status', status);
    }
    if (status === 'not-presenting') {
      this.removeAttribute?.('ar-tracking');
    }
    this.fireEvent('ar-status', error ? {status, error} : {status});
  }

  /**
   * `true` when the 3D model is loaded, revealed, not covered by a poster,
   * and the element is in (or near) the viewport.
   */
  get modelIsVisible(): boolean {
    return (
      this.isModelLoaded &&
      this.isRevealed &&
      !this.posterForcedVisible &&
      this.inViewportStrict
    );
  }

  /** Resolved promise, for code written against `<model-viewer>`'s LitElement `updateComplete`. */
  get updateComplete(): Promise<boolean> {
    return Promise.resolve(true);
  }

  private syncModelVisibility(): void {
    const visible = this.modelIsVisible;
    if (visible !== this.lastEmittedVisibility) {
      this.lastEmittedVisibility = visible;
      this.fireEvent('model-visibility', {visible});
      this.scheduleInteractionPrompt();
    }
  }

  private updateProgress(progress: number): void {
    const clamped = Number.isFinite(progress)
      ? Math.max(0, Math.min(1, progress))
      : 0;
    const hasCustomBar = Boolean(
      typeof this.querySelector === 'function' &&
        this.querySelector('[slot="progress-bar"]'),
    );
    if (this.progressBarEl?.style) {
      const show = !hasCustomBar && clamped > 0 && clamped < 1;
      this.progressBarEl.style.display = show ? 'block' : 'none';
    }
    if (this.progressFillEl?.style) {
      this.progressFillEl.style.transform = `scaleX(${clamped})`;
    }
    this.fireEvent('progress', {totalProgress: clamped});
  }

  /**
   * Reveals a deferred (`reveal="interaction" | "manual"`) viewer, initializes
   * WebGL + model loading if needed, and dismisses any visible poster overlay.
   */
  public dismissPoster(): void {
    this.posterForcedVisible = false;
    this.unbindInteractionReveal();
    const needsReveal = !this.isRevealed;
    if (needsReveal) {
      this.isRevealed = true;
      if (!this.viewer && this.canvas) {
        this.initViewer();
      }
      if (!this.isModelLoaded && !this.currentModel) {
        this.triggerInitialLoad();
      }
    }
    if (this.isModelLoaded) {
      this.hidePoster();
    }
    this.syncModelVisibility();
    this.fireEvent('poster-dismissed');
  }

  /** Re-displays the poster overlay (`poster` attribute or `slot="poster"`). */
  public showPoster(): void {
    this.posterForcedVisible = true;
    if (this.posterHideTimer) {
      clearTimeout(this.posterHideTimer);
      this.posterHideTimer = null;
    }
    this.setSlotVisible('poster', true);
    const posterSrc = this.getAttr('poster');
    if (posterSrc) {
      this.updatePoster(posterSrc);
      if (this.posterEl?.style) {
        this.posterEl.style.opacity = '1';
      }
    }
    this.syncModelVisibility();
  }

  get canActivateAR(): boolean {
    return ThreeLiveElement.isARSupported();
  }

  get toneMapping(): ToneMappingMode {
    return normalizeToneMapping(this.getAttr('tone-mapping'));
  }
  set toneMapping(val: ToneMappingMode) {
    this.setAttr('tone-mapping', val);
  }

  get timeOfDay(): string {
    return this.getAttr('time-of-day')?.trim() || 'off';
  }
  set timeOfDay(val: string | number | null) {
    if (val === null || val === undefined) {
      this.removeAttribute('time-of-day');
    } else {
      this.setAttr('time-of-day', String(val));
    }
  }

  get mood(): string {
    return this.getAttr('mood')?.trim() || 'off';
  }
  set mood(val: string | number | Record<string, unknown> | null) {
    if (val === null || val === undefined) {
      if (this.hasAttribute('mood')) {
        this.removeAttribute('mood');
      } else {
        this.viewer?.setMood?.(null);
      }
      return;
    }
    const nextAttr = typeof val === 'object' ? JSON.stringify(val) : String(val);
    if (this.getAttr('mood') === nextAttr) {
      this.viewer?.setMood?.(typeof val === 'object' ? val : nextAttr);
    } else {
      this.setAttr('mood', nextAttr);
    }
  }

  setMood(val: string | number | Record<string, unknown> | null): void {
    this.mood = val;
  }

  get availableMoods(): string[] {
    return (
      this.viewer?.getAvailableMoods?.() ?? [
        'dawn',
        'morning',
        'day',
        'noon',
        'golden-hour',
        'dusk',
        'night',
      ]
    );
  }

  get sunAzimuth(): number {
    return parseSunAzimuth(this.getAttr('sun-azimuth'), 145);
  }
  set sunAzimuth(val: number) {
    this.setAttr('sun-azimuth', val);
  }

  get daylightLamps(): DaylightLampsMode {
    return parseDaylightLampsMode(this.getAttr('daylight-lamps'));
  }
  set daylightLamps(val: DaylightLampsMode) {
    this.setAttr('daylight-lamps', val);
  }

  get daylightControls(): string | null {
    return this.getAttr('daylight-controls');
  }
  set daylightControls(val: string | boolean | null) {
    if (val === null || val === undefined || val === false) {
      this.removeAttribute('daylight-controls');
    } else {
      this.setAttr('daylight-controls', val === true ? '' : String(val));
    }
  }

  get availableAnimations(): string[] {
    return this.viewer ? this.viewer.getAvailableAnimations() : [];
  }

  get variantName(): string | null {
    return this.viewer
      ? this.viewer.getVariantName()
      : this.getAttr('variant-name');
  }
  set variantName(val: string | null) {
    this.setAttr('variant-name', val);
  }

  get availableVariants(): string[] {
    return this.viewer ? this.viewer.getAvailableVariants() : [];
  }

  get renderer(): RendererPreference {
    const r = this.getAttr('renderer')?.trim().toLowerCase();
    return r === 'webgpu' || r === 'webgl2' || r === 'threejs' ? r : 'auto';
  }
  set renderer(val: RendererPreference | null) {
    this.setAttr('renderer', val);
  }

  get shadowMaps(): ShadowMapsMode {
    const r = this.getAttr('shadow-maps')?.trim().toLowerCase();
    return r === 'pcf' || r === 'pcss' || r === 'off' ? r : 'auto';
  }
  set shadowMaps(val: ShadowMapsMode | null) {
    this.setAttr('shadow-maps', val);
  }

  /** Declarative rendering quality preset (`'auto' | 'low' | 'medium' | 'high' | 'ultra'`). */
  get quality(): QualityPreset {
    return parseQualityPreset(this.getAttr('quality'));
  }
  set quality(val: QualityPreset | string | null) {
    this.setAttr('quality', val === null || val === undefined ? null : parseQualityPreset(val));
  }

  /** Maximum simultaneous active non-shadow local punctual lights (`0`–`128`, or `null` for unlimited). */
  get maxActiveLocalLights(): number | null {
    const parsed = parseMaxActiveLocalLights(this.getAttr('max-active-local-lights'));
    return parsed !== undefined
      ? parsed
      : resolveQualityPresetConfig(this.quality).maxActiveLocalLights;
  }
  set maxActiveLocalLights(val: number | null | undefined) {
    this.setAttr(
      'max-active-local-lights',
      val === undefined
        ? null
        : val === null
          ? 'unlimited'
          : String(clampMaxActiveLocalLights(val) ?? 'unlimited'),
    );
  }

  /** Effective maximum device pixel ratio cap (explicit `max-dpr` or active `quality` preset). */
  get maxDpr(): number {
    return (
      parseOptNumAttr(this.getAttr('max-dpr'), true) ??
      resolveQualityPresetConfig(this.quality).maxDpr ??
      2
    );
  }
  set maxDpr(val: number | null) {
    this.setAttr('max-dpr', val);
  }

  /** Effective sampler anisotropy cap (explicit `texture-anisotropy` or active `quality` preset). */
  get textureAnisotropy(): number {
    return (
      parseOptNumAttr(this.getAttr('texture-anisotropy'), true) ??
      resolveQualityPresetConfig(this.quality).textureAnisotropy ??
      8
    );
  }
  set textureAnisotropy(val: number | null) {
    this.setAttr('texture-anisotropy', val);
  }

  /** Maximum simultaneous shadow-casting local punctual lights (`0`–`16`, default `4` or preset). */
  get maxLocalShadowLights(): number {
    const n = parseOptNumAttr(this.getAttr('max-local-shadow-lights'));
    return n !== null
      ? clampMaxLocalShadowLights(n)
      : (resolveQualityPresetConfig(this.quality).maxLocalShadowLights ??
        DEFAULT_MAX_LOCAL_SHADOW_LIGHTS);
  }
  set maxLocalShadowLights(val: number | null) {
    this.setAttr(
      'max-local-shadow-lights',
      val === null || val === undefined ? null : String(clampMaxLocalShadowLights(val)),
    );
  }

  /**
   * CAD cross-section clipping plane, e.g. `"y:2.8"`, `"-z:0.5"`, `"x:0"`, or
   * `"none"`. Geometry on the positive side of the plane is discarded in the
   * color pass (WebGL2 + WebGPU) and the shadow-map depth pass.
   */
  get sectionPlane(): string {
    return this.getAttr('section-plane')?.trim() || 'none';
  }
  set sectionPlane(val: string | null) {
    this.setAttr('section-plane', val);
  }

  /**
   * Visibility mode for `<xr-live>`'s `__xr_section_gizmo__` frame: `"auto"`
   * (default, shown only when `section-plane="interactive"`), `"always"`, or
   * `"none"`.
   */
  get sectionGizmo(): 'auto' | 'always' | 'none' {
    const raw = this.getAttr('section-gizmo')?.trim().toLowerCase();
    if (raw === 'always' || raw === 'true') return 'always';
    if (raw === 'none' || raw === 'false' || raw === 'off') return 'none';
    return 'auto';
  }
  set sectionGizmo(val: 'auto' | 'always' | 'none' | null) {
    this.setAttr('section-gizmo', val);
  }

  /**
   * `"solid"` fills the cut faces of closed meshes with flat poché caps
   * (`section-cap-color`, default `#6b7280`) while `section-plane` is active;
   * `"none"` (default) leaves them open. Caps render in the WebGL2 pass.
   */
  get sectionCap(): 'solid' | 'none' {
    return this.getAttr('section-cap')?.trim().toLowerCase() === 'solid'
      ? 'solid'
      : 'none';
  }
  set sectionCap(val: 'solid' | 'none' | null) {
    this.setAttr('section-cap', val);
  }

  /**
   * Optional matte poché color (`#rrggbb` / `#rgb`) used to shade exposed
   * back-faces when `section-plane` is active on WebGL2 and WebGPU.
   */
  get sectionCapColor(): string | null {
    const raw = this.getAttr('section-cap-color')?.trim();
    if (!raw || raw === 'none' || raw === 'off' || raw === 'false') return null;
    return raw;
  }
  set sectionCapColor(val: string | null) {
    this.setAttr('section-cap-color', val);
  }

  /**
   * Optional viewport-fill target (`0.1..0.98`, or percentage like `"72%"`)
   * used to auto-frame the model's projected AABB when no explicit orbit radius
   * is given. `null` / `"auto"` keeps the `<model-viewer>` default framing
   * (105% of the bounding-sphere distance).
   */
  get cameraFitFill(): number | null {
    return this.viewer
      ? this.viewer.getCameraFitFill()
      : this.parseCameraFitFill(this.getAttr('camera-fit-fill'));
  }
  set cameraFitFill(val: number | string | null) {
    this.setAttr('camera-fit-fill', val);
  }

  /**
   * Whether `userData.xr.cutaway` walls hide while they face the camera
   * (dollhouse view). `cutaway="off"` (or `"false"` / `"none"`) disables it.
   */
  get cutawayEnabled(): boolean {
    const raw = this.getAttr('cutaway')?.trim().toLowerCase();
    return raw !== 'off' && raw !== 'false' && raw !== 'none';
  }

  protected fireEvent(type: string, detail?: unknown): void {
    if (
      typeof this.dispatchEvent !== 'function' ||
      typeof CustomEvent === 'undefined'
    ) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent(type, {bubbles: true, composed: true, detail}),
    );
  }

  private setSlotVisible(slot: string, visible: boolean): void {
    const el =
      typeof this.querySelector === 'function'
        ? this.querySelector<HTMLElement>(`[slot="${slot}"]`)
        : null;
    if (!el) return;
    el.hidden = !visible;
    if (el.style) el.style.display = visible ? '' : 'none';
  }

  protected emitError(error: any, stage = 'script'): void {
    this.setSlotVisible('error', true);
    this.fireEvent('error', {error});
    this.fireEvent('three-error', {
      error,
      message: error?.message || String(error),
      stage,
    });
  }

  selectVariant(name: string | null): boolean {
    if (!this.viewer) return false;
    const applied = this.viewer.selectVariant(name) !== false;
    if (applied) {
      const ready =
        (this.viewer as {whenVariantReady?: () => Promise<void>}).whenVariantReady?.() ??
        Promise.resolve();
      ready.then(() => {
        this.fireEvent('variant-applied', {
          variantName: this.viewer?.getVariantName() ?? null,
        });
      });
    }
    return applied;
  }

  /** Deep copy of the loaded glTF JSON as loaded (null if no model is loaded). */
  // tslint:disable-next-line:no-any
  get originalGltfJson(): Record<string, any> | null {
    if (this._originalGltfJson) return this._originalGltfJson;
    // tslint:disable-next-line:no-any
    const raw = (this.viewer as {gltf?: any} | null)?.gltf;
    if (raw) {
      this._originalGltfJson = JSON.parse(JSON.stringify(raw));
      return this._originalGltfJson;
    }
    return null;
  }

  get model(): Model {
    const live = (this.viewer as {getModel?: () => Model} | null)?.getModel?.();
    if (live) return live;
    const m = new Model();
    if (this.viewer) {
      m.materials.push(...(this.viewer.getModelMaterials() as unknown as Material[]));
    }
    return m;
  }

  private assertUrlAllowed(url: string, feature: string, isScript = false): string {
    const mapped = isScript ? url.trim() : mapResourceUrl(url);
    if (isScript) {
      if (!mapped) {
        throw new Error('Set ModelViewerElement.lottieLoaderLocation before calling createLottieTexture().');
      }
      const isRel = isSameOriginRelativeUrl(mapped);
      if ((!isRel && !/^https?:\/\//i.test(mapped)) || (isRel && !/\.m?js(\?|#|$)/i.test(mapped))) {
        throw new Error(`Disallowed ${feature} URL "${sanitizeDiagnosticUrl(mapped)}".`);
      }
      if (!isRel && !this.checkCapability('remote_content', feature, {url: mapped})) {
        throw new Error(`Capability 'remote_content' denied for ${feature} "${sanitizeDiagnosticUrl(mapped)}".`);
      }
      return mapped;
    }
    if (!isNonNetworkUrl(mapped) && !this.checkCapability('remote_content', feature, {url: mapped})) {
      throw new Error(`Capability 'remote_content' denied for ${feature} "${sanitizeDiagnosticUrl(mapped)}".`);
    }
    return mapped;
  }

  /** Creates a scene-graph `Texture` from an image or KTX2 URI (`<model-viewer>` parity). */
  public async createTexture(
    uri: string,
    type?: string,
  ): Promise<Texture | null> {
    const mapped = this.assertUrlAllowed(uri, 'createTexture');
    // tslint:disable-next-line:no-any
    const v = this.viewer as any;
    if (!v?.createTextureFromUri) return null;
    return v.createTextureFromUri(
      uri,
      mapped,
      type ?? inferImageMime(mapped),
      this.withCredentials,
      this,
    );
  }

  /** Creates a looping muted `VideoTexture` wrapped as a scene-graph `Texture` (`<model-viewer>` parity). */
  public createVideoTexture(uri: string): Texture {
    const mapped = this.assertUrlAllowed(uri, 'createVideoTexture');
    // tslint:disable-next-line:no-any
    const v = this.viewer as any;
    if (!v?.createVideoTextureFromUri) {
      throw new Error('Viewer is not initialized.');
    }
    return v.createVideoTextureFromUri(uri, mapped, this.withCredentials);
  }

  /** Creates an HTML `<canvas>` texture wrapped as a scene-graph `Texture` (`<model-viewer>` parity). */
  public createCanvasTexture(): Texture {
    // tslint:disable-next-line:no-any
    const v = this.viewer as any;
    if (!v?.createCanvasTexture) {
      throw new Error('Viewer is not initialized.');
    }
    return v.createCanvasTexture();
  }

  /** Dynamically loads `LottieLoader` from `lottieLoaderLocation` and returns a Lottie `Texture`. */
  public async createLottieTexture(
    uri: string,
    quality = 1,
  ): Promise<Texture | null> {
    const mapped = this.assertUrlAllowed(uri, 'createLottieTexture');
    const loaderUrl = this.assertUrlAllowed(
      ThreeLiveElement.lottieLoaderLocation,
      'lottieLoader',
      true,
    );
    // tslint:disable-next-line:no-any
    const v = this.viewer as any;
    if (!v?.createLottieTextureFromUri) return null;
    return v.createLottieTextureFromUri(
      uri,
      mapped,
      loaderUrl,
      quality,
      this.withCredentials,
    );
  }

  // -------------------------------------------------------------------------
  // Public Imperative API
  // -------------------------------------------------------------------------

  public play(options?: {repetitions?: number; pingpong?: boolean; modelIndex?: number}): void {
    this.dropPendingPlayback('play');
    this.viewer?.playAnimation(this.animationName || undefined, options);
    const anims = this.viewer?.getAvailableAnimations?.();
    if (!anims || anims.length > 0) {
      this.fireEvent('play');
    }
  }

  public pause(): void {
    this.dropPendingPlayback('stop');
    this.viewer?.pauseAnimation();
    this.fireEvent('pause');
  }

  get extraModels(): Model[] {
    return this.viewer?.getExtraModels?.() ?? [];
  }

  get arUsdzMaxTextureSize(): string {
    const raw = this.getAttr('ar-usdz-max-texture-size');
    const trimmed = raw?.trim();
    return trimmed && trimmed.toLowerCase() !== 'auto' ? trimmed : 'auto';
  }

  set arUsdzMaxTextureSize(value: string | number | null | undefined) {
    if (value == null) {
      this.setAttr('ar-usdz-max-texture-size', null);
      return;
    }
    if (typeof value === 'number') {
      this.setAttr('ar-usdz-max-texture-size', Number.isFinite(value) ? String(value) : null);
      return;
    }
    const trimmed = String(value).trim();
    this.setAttr(
      'ar-usdz-max-texture-size',
      !trimmed || trimmed.toLowerCase() === 'auto' ? null : trimmed,
    );
  }

  /**
   * Resolves `arUsdzMaxTextureSize` to a numeric pixel cap for USDZ export
   * (`undefined` = uncapped / `'auto'`). Matches upstream `<model-viewer>`
   * `ar.ts` (non-numeric values uncapped, finite numbers clamped to `>= 16`),
   * intentionally using `Number` + `Math.trunc` instead of `parseInt` so
   * scientific notation (e.g. `'1e3'`) resolves numerically and `''`/`.5`/
   * `'Infinity'` never leak `NaN` into texture resizing.
   */
  private resolveArUsdzMaxTextureSize(): number | undefined {
    const num = Number(this.arUsdzMaxTextureSize);
    if (!Number.isFinite(num)) return undefined;
    return Math.max(16, Math.trunc(num));
  }

  public get [$mvRenderer](): {threeRenderer: unknown} {
    return {threeRenderer: (this.viewer as {renderer?: unknown} | null)?.renderer ?? null};
  }

  public registerEffectComposer(effectComposer: EffectComposerInterface): void {
    getElPr5(this).ec = effectComposer;
    this.viewer?.setEffectComposer?.(effectComposer);
  }

  public unregisterEffectComposer(): void {
    getElPr5(this).ec = null;
    this.viewer?.setEffectComposer?.(null);
  }

  public registerRenderer(renderer: RendererInterface): void {
    const pr5 = getElPr5(this);
    const prev = pr5.er as RendererInterface | null;
    pr5.er = renderer;
    if (this.viewer) {
      this.viewer.setExternalRenderer?.(renderer);
      if (this.isConnectedEl) loadExtRenderer(this).catch(() => {});
    } else if (prev && prev !== renderer) {
      prev.dispose?.();
    }
  }

  public unregisterRenderer(): void {
    const pr5 = getElPr5(this);
    const prev = pr5.er as RendererInterface | null;
    pr5.er = null;
    if (this.viewer) this.viewer.setExternalRenderer?.(null);
    else prev?.dispose?.();
  }

  private getOrCreateARAnchor(): HTMLAnchorElement | undefined {
    return getARAnchor(this);
  }

  public async prepareUSDZ(): Promise<string> {
    if (this.inflightLoads?.size) await Promise.allSettled([...this.inflightLoads]);
    if (!this.isModelLoaded) {
      if (this.src) await this.loadModel(this.src);
      else if (getActiveExtras(this).length > 0) await syncExtras(this, true);
    }
    if (!this.currentModel && !this.extraModels.length) return '';
    const reg = getSharedRegistry();
    const createUsdz = reg.arProvider?.createUSDZBlob ?? reg.xrSceneConverter?.createUSDZBlob;
    if (typeof createUsdz !== 'function') throw new Error('USDZ exporter not bundled.');

    const cap = this.resolveArUsdzMaxTextureSize();
    const merged = await buildExportGLB(this, cap, false);
    const blob = createUsdz(merged, {
      includeAnchoringProperties: this.arPlacement !== 'wall',
      maxTextureSize: cap,
      limits: this.currentModelLimits ?? UNBOUNDED_HOST_SCENE_LIMITS,
    });
    return URL.createObjectURL(blob!);
  }

  /** Names of currently appended (blended) animations (`<model-viewer>` parity). */
  get appendedAnimations(): string[] {
    return this.viewer?.getAppendedAnimations?.() ?? [];
  }

  /** Blends an additional animation clip on top of the active animation (`<model-viewer>` parity). */
  public appendAnimation(
    animationName: string,
    options?: Parameters<ThreeView['appendAnimation']>[1],
  ): void {
    if (this.availableAnimations.length === 0) return;
    const name = animationName || this.animationName || '';
    this.viewer?.appendAnimation?.(name, options);
    this.fireEvent('append-animation', {name});
  }

  /** Detaches a previously appended animation clip (`<model-viewer>` parity). */
  public detachAnimation(
    animationName: string,
    options?: Parameters<ThreeView['detachAnimation']>[1],
  ): void {
    if (this.availableAnimations.length === 0) return;
    const name = animationName || this.animationName || '';
    this.viewer?.detachAnimation?.(name, options);
    this.fireEvent('detach-animation', {name});
  }

  /**
   * Exports the currently loaded 3D scene as a GLB (default, `binary: true`)
   * or self-contained JSON glTF (`binary: false`) `Blob` (`<model-viewer>` parity).
   * Runtime PBR material edits made through `el.model.materials` are synced into
   * the exported glTF. `trs`, `onlyVisible`, and `maxTextureSize` are accepted
   * for `<model-viewer>` signature compatibility.
   */
  public async exportScene(options?: {
    binary?: boolean;
    trs?: boolean;
    onlyVisible?: boolean;
    maxTextureSize?: number;
  }): Promise<Blob> {
    const merged = await buildExportGLB(this, options?.maxTextureSize, true);
    const packedBuf = packGLBDataToArrayBuffer(merged);
    if (options?.binary !== false) {
      return new Blob([packedBuf], {type: 'model/gltf-binary'});
    }
    // Materialize into self-contained glTF JSON with base64-embedded buffer URI.
    // Re-encoding only (never decodes payloads): skip the decoder gate.
    const materialized = toGLBData(packedBuf, {skipRequiredDecoderCheck: true});
    let jsonGltf = materialized.gltf;
    if (
      materialized.bin &&
      materialized.bin.byteLength > 0 &&
      Array.isArray(jsonGltf?.buffers) &&
      jsonGltf.buffers.length > 0 &&
      !jsonGltf.buffers[0]?.uri
    ) {
      const bytes = materialized.bin;
      let binStr = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binStr += String.fromCharCode(
          ...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)),
        );
      }
      const b64 =
        typeof btoa === 'function'
          ? btoa(binStr)
          : Buffer.from(bytes).toString('base64');
      jsonGltf = {
        ...jsonGltf,
        buffers: [
          {
            ...jsonGltf.buffers[0],
            uri: `data:application/octet-stream;base64,${b64}`,
          },
          ...jsonGltf.buffers.slice(1),
        ],
      };
    }
    return new Blob([JSON.stringify(jsonGltf)], {type: 'model/gltf+json'});
  }

  /** Active animation playback time in seconds (`<model-viewer>` parity). */
  get currentTime(): number {
    return (
      (this.viewer as {getCurrentTime?: () => number} | null)?.getCurrentTime?.() ?? 0
    );
  }

  set currentTime(timeSec: number) {
    this.dropPendingPlayback('stop');
    (
      this.viewer as {setCurrentTime?: (t: number) => void} | null
    )?.setCurrentTime?.(timeSec);
  }

  /** Active animation clip duration in seconds (0 if no animation). */
  get duration(): number {
    return (
      (this.viewer as {getDuration?: () => number} | null)?.getDuration?.() ?? 0
    );
  }

  /** Animation playback speed multiplier (`[-10, 10]`, default `1`). */
  get timeScale(): number {
    return (
      (this.viewer as {getTimeScale?: () => number} | null)?.getTimeScale?.() ?? 1
    );
  }

  set timeScale(scale: number) {
    this.dropPendingPlayback({timeScale: Number.isFinite(scale) ? Math.max(-10, Math.min(10, scale)) : 1});
    (
      this.viewer as {setTimeScale?: (s: number) => void} | null
    )?.setTimeScale?.(scale);
  }

  /** Active camera projection mode (`'perspective'` or `'orthographic'`). */
  get cameraProjection(): 'perspective' | 'orthographic' {
    return (
      (
        this.viewer as {
          getCameraProjection?: () => 'perspective' | 'orthographic';
        } | null
      )?.getCameraProjection?.() ?? 'perspective'
    );
  }

  set cameraProjection(mode: 'perspective' | 'orthographic') {
    const next = mode === 'orthographic' ? 'orthographic' : 'perspective';
    this.setAttribute('camera-projection', next);
    (
      this.viewer as {
        setCameraProjection?: (m: 'perspective' | 'orthographic') => void;
      } | null
    )?.setCameraProjection?.(next);
  }

  public resetCamera(): void {
    this.viewer?.resetCamera();
  }

  public resetTurntableRotation(theta = 0): void {
    this.viewer?.resetTurntableRotation(theta);
  }

  public setCamera(
    theta?: number,
    phi?: number,
    distance?: number,
    zoom?: number,
  ): void {
    this.viewer?.setCamera(theta, phi, distance, zoom);
  }

  fitCameraToBounds(fill?: number): number {
    return this.viewer ? this.viewer.fitCameraToBounds(fill) : 3;
  }

  public getCameraOrbit(): {
    theta: number;
    phi: number;
    radius: number;
    toString(): string;
  } {
    return (
      this.viewer?.getCameraOrbit() ?? {
        theta: 0,
        phi: 0,
        radius: 3,
        toString: () => '0rad 0rad 3m',
      }
    );
  }

  public getCameraTarget(): {
    x: number;
    y: number;
    z: number;
    toString(): string;
  } {
    return this.viewer ? this.viewer.getCameraTarget() : vec3WithUnits(0, 0, 0);
  }

  public getFieldOfView(): number {
    return this.viewer ? this.viewer.getFieldOfView() : this.clampedFieldOfView();
  }

  private effectiveFovAttr(
    attr: 'field-of-view' | 'min-field-of-view' | 'max-field-of-view',
    key: 'fieldOfView' | 'minFieldOfView' | 'maxFieldOfView',
  ): string | null {
    const raw = this.getAttr(attr);
    if (raw !== null && raw.trim() !== '') return raw;
    return this._sceneCameraOptions?.[key] ?? null;
  }

  /** `min-field-of-view` in degrees (default 12, like `<model-viewer>`). */
  public getMinimumFieldOfView(): number {
    const v = this.parseFieldOfView(
      this.effectiveFovAttr('min-field-of-view', 'minFieldOfView'),
    );
    return v !== undefined ? Math.max(1, Math.min(179, v)) : DEFAULT_MIN_FOV_DEG;
  }

  private rawFieldOfView(): number {
    const v = this.parseFieldOfView(
      this.effectiveFovAttr('field-of-view', 'fieldOfView'),
    );
    return v !== undefined ? Math.max(1, Math.min(179, v)) : DEFAULT_FOV_DEG;
  }

  private rawMaximumFieldOfView(): number {
    const v = this.parseFieldOfView(
      this.effectiveFovAttr('max-field-of-view', 'maxFieldOfView'),
    );
    if (v !== undefined) return Math.max(1, Math.min(179, v));
    return Math.max(DEFAULT_FOV_DEG, this.rawFieldOfView());
  }

  /** `max-field-of-view` in degrees, aspect-adjusted on narrow viewports (default `auto`: 30). */
  public getMaximumFieldOfView(): number {
    const vm = this.viewer as {getMaximumFieldOfView?: () => number} | null;
    if (vm?.getMaximumFieldOfView) {
      return vm.getMaximumFieldOfView();
    }
    return Math.max(this.getMinimumFieldOfView(), this.rawMaximumFieldOfView());
  }

  private fovAttrsKey(): string {
    return [this.getAttr('field-of-view'), this.getAttr('min-field-of-view'), this.getAttr('max-field-of-view')].join('|');
  }

  /**
   * Playback API calls while evicted (no viewer) are the page's latest intent:
   * drop the saved primary/extra playback so the rehydrated model follows them
   * / autoplay, while preserving clamped interactivity animations and appended
   * blend layers so they stay in sync with restored plugin state.
   */
  private dropPendingPlayback(change: 'play' | 'stop' | {timeScale: number}): void {
    const snap = this.viewer ? null : this.pendingRestoreSnapshot;
    if (!snap) return;
    if (typeof change === 'object') {
      snap.timeScale = change.timeScale;
      return;
    }
    const anim = snap.animation as {
      timeScale?: number;
      clamped?: Array<{running: boolean}>;
      appended?: unknown[];
    } | undefined;
    if (anim && (anim.clamped?.length || anim.appended?.length)) {
      snap.animation = {
        primary: null,
        extras: [],
        extrasKey: '',
        playing: false,
        timeScale: snap.timeScale ?? anim.timeScale ?? 1,
        clamped: anim.clamped?.map((c) => (change === 'stop' ? {...c, running: false} : c)),
        appended: anim.appended,
      };
    } else {
      snap.animation = undefined;
    }
    snap.wantPlay = change === 'play';
  }

  /** `field-of-view` (default 30) clamped to the min / max field of view. */
  private clampedFieldOfView(): number {
    return Math.max(
      this.getMinimumFieldOfView(),
      Math.min(this.rawMaximumFieldOfView(), this.rawFieldOfView()),
    );
  }

  /** Width / height aspect that frames the loaded model (`<model-viewer>` parity). */
  public getIdealAspect(): number {
    return this.viewer?.getIdealAspect?.() ?? 1;
  }

  /**
   * Recomputes camera framing after the model changed and resolves once a
   * frame has rendered (`<model-viewer>` parity).
   */
  public async updateFraming(): Promise<void> {
    const v = this.viewer;
    if (!v) return;
    v.resize();
    v.updateFraming?.();
    v.render();
    this.updateHotspots();
  }

  /** Zooms in by `keyPresses` steps (negative zooms out), like pressing `+`. */
  public zoom(keyPresses: number): void {
    this.viewer?.zoom?.(keyPresses);
  }

  /** `true` when the model includes a baked (flat, transparent) ground shadow. */
  public hasBakedShadow(): boolean {
    return this.viewer?.hasBakedShadow?.() ?? false;
  }

  private promptTimer: ReturnType<typeof setTimeout> | null = null;
  private userInteracted = false;
  private promptEl: HTMLDivElement | null = null;

  /** Shows the interaction prompt again after `interaction-prompt-threshold` ms. */
  public resetInteractionPrompt(): void {
    this.userInteracted = false;
    this.scheduleInteractionPrompt();
  }

  /** (Re)arms or cancels the interaction prompt timer. */
  private scheduleInteractionPrompt(): void {
    if (this.promptTimer) clearTimeout(this.promptTimer);
    this.promptTimer = null;
    const cl = this.promptEl?.classList;
    if (!cl) return;
    cl.remove('visible');
    cl.toggle('wiggle', this.interactionPromptStyle === 'wiggle');
    if (
      this.interactionPrompt !== 'auto' ||
      // `<model-viewer>` shows the prompt by default; `<three-live>` keeps its
      // previous look (no prompt) unless `interaction-prompt="auto"` is set.
      (!this.isModelViewerTag && this.getAttr('interaction-prompt') === null) ||
      !this.getEffectiveCameraControls() ||
      this.userInteracted ||
      !this.modelIsVisible
    ) {
      return;
    }
    this.promptTimer = setTimeout(() => {
      this.promptTimer = null;
      cl.add('visible');
    }, Math.max(0, this.interactionPromptThreshold || 0));
  }

  private onUserInteractionBound: (() => void) | null = null;

  private schemaEl: HTMLScriptElement | null = null;

  /** Adds, updates, or removes the `generate-schema` JSON-LD script. */
  private syncSchema(): void {
    if (typeof document === 'undefined' || !document.head) return;
    const src = this.getAttr('src') || getActiveExtras(this)[0]?.src || null;
    if (!this.generateSchema || !src || !this.isConnectedEl) {
      this.schemaEl?.remove();
      this.schemaEl = null;
      return;
    }
    const encoding = [
      {
        '@type': 'MediaObject',
        contentUrl: src,
        encodingFormat: /\.gltf$/i.test(src.split(/[?#]/)[0])
          ? 'model/gltf+json'
          : 'model/gltf-binary',
      },
    ];
    const iosSrc = this.getAttr('ios-src');
    if (iosSrc) {
      encoding.push({
        '@type': 'MediaObject',
        contentUrl: iosSrc,
        encodingFormat: 'model/vnd.usdz+zip',
      });
    }
    const el = (this.schemaEl ??= document.createElement('script'));
    el.type = 'application/ld+json';
    // Escape `<` so serialized snapshots (outerHTML / SSR) cannot close the
    // script element early.
    el.textContent = JSON.stringify({
      '@context': 'http://schema.org/',
      '@type': '3DModel',
      image: this.getAttr('poster') ?? undefined,
      name: this.getAttr('alt') ?? undefined,
      encoding,
    }).replace(/</g, '\\u003c');
    if (!el.parentNode) document.head.appendChild(el);
  }

  /** Returns the loaded model's bounding-box dimensions in meters (`<model-viewer>` parity). */
  public getDimensions(): {
    x: number;
    y: number;
    z: number;
    toString(): string;
  } {
    this.viewer?.updateBoundingBoxAndShadowIfDirty?.();
    const b = this.viewer?.bounds;
    if (!b || !b.min || !b.max) return vec3WithUnits(0, 0, 0);
    return vec3WithUnits(
      Math.max(0, b.max[0] - b.min[0]),
      Math.max(0, b.max[1] - b.min[1]),
      Math.max(0, b.max[2] - b.min[2]),
    );
  }

  /** Returns the loaded model's bounding-box center in meters (`<model-viewer>` parity). */
  public getBoundingBoxCenter(): {
    x: number;
    y: number;
    z: number;
    toString(): string;
  } {
    this.viewer?.updateBoundingBoxAndShadowIfDirty?.();
    const c = this.viewer?.bounds?.center;
    if (!c) return vec3WithUnits(0, 0, 0);
    return vec3WithUnits(c[0], c[1], c[2]);
  }

  public jumpCameraToGoal(): void {
    this.viewer?.jumpCameraToGoal();
  }

  public toDataURL(type?: string | CaptureOptions, quality?: number): string {
    if (!this.canvas) return '';
    const clampQ = (x: unknown): number | undefined =>
      typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : undefined;
    const opts = type && typeof type === 'object' ? type : undefined;
    const mime = opts ? opts.mimeType : type;
    const q = opts ? (clampQ(opts.quality) ?? clampQ(opts.qualityArgument)) : clampQ(quality);
    const v = this.viewer as {beginCapture?: (o?: CaptureOptions) => (() => void) | null; render?: () => void} | null;
    const restore = v?.beginCapture ? v.beginCapture(opts) : (v?.render?.(), () => {});
    if (!restore) return '';
    try {
      return this.canvas.toDataURL(mime, q);
    } finally {
      restore();
    }
  }

  public toBlob(options?: CaptureOptions): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (!this.canvas || typeof this.canvas.toBlob !== 'function') {
        reject(new Error('Canvas toBlob is not supported in this environment.'));
        return;
      }
      const clampQ = (x: unknown): number | undefined =>
        typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : undefined;
      const q = clampQ(options?.quality) ?? clampQ(options?.qualityArgument);
      const v = this.viewer as {beginCapture?: (o?: CaptureOptions) => (() => void) | null; render?: () => void} | null;
      let restore: (() => void) | null;
      try {
        restore = v?.beginCapture ? v.beginCapture(options) : (v?.render?.(), () => {});
      } catch (e) {
        reject(e);
        return;
      }
      if (!restore) {
        reject(new Error('Capture unavailable or already in progress.'));
        return;
      }
      const done = restore;
      let settled = false;
      const finish = (blob: Blob | null, err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          done();
        } catch {
          // Always settle caller promise even if restore hits context loss.
        }
        if (err !== undefined) reject(err);
        else if (blob) resolve(blob);
        else reject(new Error('Failed to capture canvas blob.'));
      };
      const timer = setTimeout(() => finish(null, new Error('Canvas toBlob timed out.')), 30000);
      try {
        this.canvas.toBlob((blob) => finish(blob), options?.mimeType, q);
      } catch (e) {
        finish(null, e);
      }
    });
  }

  /** Returns a lightweight snapshot of live rendering performance metrics. */
  public getPerfStats(): PerfStats | null {
    return (
      (this.viewer as {getPerfStats?: () => PerfStats} | null)?.getPerfStats?.() ??
      null
    );
  }

  public positionAndNormalFromPoint(
    pixelX: number,
    pixelY: number,
  ): {
    position: {x: number; y: number; z: number; toString(): string};
    normal: {x: number; y: number; z: number; toString(): string};
    uv: {u: number; v: number; toString(): string} | null;
    modelIndex?: number;
  } | null {
    const hit = this.viewer?.raycastFromScreenPoint(pixelX, pixelY);
    if (!hit) return null;
    const h = hit as HitDetail & {
      modelPoint?: [number, number, number];
      modelNormal?: [number, number, number];
      modelIndex?: number;
      uv?: [number, number] | null;
    };
    const [px, py, pz] = h.modelPoint || hit.hitPoint || (hit as any).point;
    const [nx, ny, nz] = h.modelNormal || hit.normal;
    return {
      position: vec3WithUnits(px, py, pz),
      normal: vec3WithUnits(nx, ny, nz),
      uv: h.uv ? vec2UV(h.uv[0], h.uv[1]) : null,
      ...(typeof h.modelIndex === 'number' ? {modelIndex: h.modelIndex} : {}),
    };
  }

  public surfaceFromPoint(pixelX: number, pixelY: number): string | null {
    return this.viewer?.surfaceFromPoint?.(pixelX, pixelY) ?? null;
  }

  public materialFromPoint(
    pixelX: number,
    pixelY: number,
  ): ReturnType<ThreeView['getModelMaterials']>[number] | null {
    const hitMat = this.viewer?.materialFromPoint?.(pixelX, pixelY);
    if (!hitMat) return null;
    const mats = this.model.materials;
    const exactPrimary = mats.find((m) => m === hitMat);
    if (exactPrimary) return exactPrimary;
    for (const em of this.extraModels) {
      const exactExtra = em.materials.find((m) => m === hitMat);
      if (exactExtra) return exactExtra;
    }
    return mats.find((m) => m.index === hitMat.index) ?? null;
  }

  public queryHotspot(name: string): {
    name: string;
    position: {x: number; y: number; z: number; toString(): string};
    normal: {x: number; y: number; z: number; toString(): string};
    canvasPosition: {x: number; y: number; z: number; toString(): string};
    facingCamera: boolean;
  } | null {
    if (!name || !this.viewer) return null;
    const el = findHotspotElements(this, name)[0];
    const pose = el ? resolveHotspotPose(el, this.viewer) : null;
    const proj = pose
      ? this.viewer.projectPointToScreen?.(pose.position, pose.normal)
      : null;
    if (!pose || !proj || !Number.isFinite(proj.x + proj.y)) return null;
    const n = pose.normal;
    return {
      name,
      position: vec3WithUnits(pose.position[0], pose.position[1], pose.position[2]),
      normal: vec3WithUnits(n[0], n[1], n[2]),
      canvasPosition: vec3WithUnits(proj.x, proj.y, proj.z ?? 0),
      facingCamera: Boolean(proj.visible),
    };
  }

  public loadModel(
    model: GLBData | ArrayBuffer | ArrayBufferView | string,
  ): Promise<void> {
    return this.loadModelWithLimits(model).then(() => undefined);
  }

  /**
   * Shared implementation of `loadModel`. `limits` is set only for models that
   * come back from the untrusted script sandbox.
   */
  private loadModelWithLimits(
    model: GLBData | ArrayBuffer | ArrayBufferView | string,
    limits?: HostSceneLimits,
    current = this.beginLoad(),
  ): Promise<GLBData | undefined> {
    return this.trackLoad(this.loadModelInto(model, limits, current));
  }

  /**
   * Model / script loads still in flight, awaited by `whenReady()`. Created
   * lazily so prototype-only hosts (`Object.create`) keep working.
   */
  private inflightLoads?: Set<Promise<unknown>>;

  private trackLoad<T>(p: Promise<T>): Promise<T> {
    const loads = (this.inflightLoads ??= new Set());
    loads.add(p);
    const done = () => {
      loads.delete(p);
    };
    p.then(done, done);
    return p;
  }

  /**
   * Resolves once the current model or scene script has loaded (or failed),
   * its textures have decoded, and a frame has rendered, or after
   * `timeoutMs` (it resolves rather than rejects on timeout, and immediately
   * when the element has no viewer yet). Pair with `stepFrame()` for
   * deterministic headless tests.
   */
  async whenReady(timeoutMs = 10000): Promise<void> {
    const ms = Math.max(0, Number(timeoutMs) || 0);
    const deadline = Date.now() + ms;
    // One timer for the whole wait, cleared on exit so it never keeps a
    // headless runtime alive.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<void>((r) => {
      timer = setTimeout(r, ms);
    });
    try {
      // Inline scripts start one microtask after connection, or on
      // `DOMContentLoaded` while the document is still parsing.
      if (
        typeof document !== 'undefined' &&
        document.readyState === 'loading'
      ) {
        await Promise.race([
          new Promise<void>((r) =>
            document.addEventListener('DOMContentLoaded', () => r(), {
              once: true,
            }),
          ),
          timedOut,
        ]);
      }
      await new Promise<void>((r) => setTimeout(r, 0));
      while ((this.inflightLoads?.size ?? 0) > 0 && Date.now() < deadline) {
        await Promise.race([
          Promise.allSettled([...(this.inflightLoads ?? [])]),
          timedOut,
        ]);
      }
      const v = this.viewer;
      if (!v) return;
      await v.whenTexturesReady?.(Math.max(0, deadline - Date.now()));
      this.viewer?.render?.();
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Advances animations, plugins, and simulation by `dtSeconds` (default
   * 1/60) and renders synchronously, without `requestAnimationFrame`. The
   * first call pauses the automatic render loop so headless tests and frame
   * captures are deterministic; reconnect the element to resume it. Camera
   * auto-rotate and orbit damping are not `dt`-driven.
   */
  stepFrame(dtSeconds = 1 / 60): void {
    this.viewer?.stepFrame(dtSeconds);
  }

  private async loadModelInto(
    model: GLBData | ArrayBuffer | ArrayBufferView | string,
    limits: HostSceneLimits | undefined,
    current: AbortController,
  ): Promise<GLBData | undefined> {
    current.signal.throwIfAborted();
    this._originalGltfJson = null;
    if (getElPr5(this).er) {
      await loadExtRenderer(this);
      return undefined;
    }
    if (this.isLostWebGPUViewer()) {
      this.handleWebGPUDeviceLost({reason: 'unknown'}, true);
      current.signal.throwIfAborted();
    }
    if (!this.viewer) {
      if (model !== this.currentModel) {
        this.clearRestoreSnapshots();
      }
      this.currentModel = model;
      this.currentModelLimits = limits;
      return undefined;
    }
    const pr5 = getElPr5(this);
    pr5.ab?.abort();
    pr5.ab = null;
    pr5.lp = true;
    try {
      let resolvedModel: GLBData | ArrayBuffer | ArrayBufferView;
      const fetchInit: RequestInit = {
        signal: current.signal,
        credentials: this.withCredentials ? 'include' : 'same-origin',
      };
      if (typeof model === 'string') {
        const url = mapResourceUrl(model);
        if (!this.checkCapability('remote_content', 'src', {url})) {
          throw new Error(
            `Capability 'remote_content' or 'network' denied for src "${sanitizeDiagnosticUrl(url)}".`,
          );
        }
        this.updateProgress(0);
        resolvedModel = await fetchModelBuffer(
          url,
          fetchInit.credentials ?? 'same-origin',
          current.signal,
          (f) => this.updateProgress(f),
          (status) => `Failed to load "${model}": HTTP ${status}`,
        );
      } else {
        resolvedModel = model;
      }
      current.signal.throwIfAborted();
      let glbData: GLBData;
      if (isJsonGltfBuffer(resolvedModel)) {
        const baseUrl =
          typeof model === 'string'
            ? model
            : (globalThis.location?.href ?? '');
        glbData = await resolveGltfJsonToGLBData(
          resolvedModel as ArrayBuffer | Uint8Array,
          baseUrl,
          fetchInit,
          (url) => this.checkCapability('remote_content', 'src', {url}),
        );
      } else {
        glbData = toGLBData(resolvedModel);
      }
      let effectiveLimits = limits;
      const reg = getSharedRegistry();
      const resolver =
        this._assetResolver !== undefined
          ? this._assetResolver
          : (reg.assetResolver ?? null);
      let assetSummary: {
        resolved: readonly AssetResolutionRecord[];
        diagnostics: readonly AssetResolveDiagnostic[];
      } | null = null;
      if (resolver) {
        const hook = reg.assetHook;
        if (hook) {
          const aLimits =
            this._assetResolverLimits !== undefined
              ? this._assetResolverLimits
              : reg.assetResolverLimits;
          const res = await hook.resolveForElement(
            glbData,
            resolver,
            aLimits,
            limits,
            current.signal,
          );
          if (res) {
            glbData = res.glbData;
            effectiveLimits = res.effectiveLimits;
            assetSummary = res.summary;
          }
        } else if (
          Array.isArray(glbData?.gltf?.nodes) &&
          glbData.gltf.nodes.some((n: {extras?: {asset?: {id?: unknown}}}) => {
            const a = n?.extras?.asset;
            return a && !Array.isArray(a) && typeof a.id === 'string' && a.id.trim();
          })
        ) {
          throw new Error(
            'AssetResolver runtime not loaded; import "three-live/assets".',
          );
        }
      }
      if (!this.viewer) return glbData;
      await this.viewer.loadGLBData(glbData, effectiveLimits);
      current.signal.throwIfAborted();
      // Load any connected `<extra-model>` children together in the same load cycle.
      const extraEls = getActiveExtras(this);
      if (extraEls.length > 0) {
        const specs = await fetchExtraSpecs(this, extraEls, current.signal);
        current.signal.throwIfAborted();
        const wrappers = await this.viewer.loadExtraModels?.(specs, false);
        wrappers?.forEach((w, i) => { if (extraEls[i]) extraEls[i].model = w; });
      }
      recordExtras(this, extraEls);
      pr5.lp = false;
      const rawScenes = glbData?.gltf?.scenes;
      const activeSceneIdx =
        typeof glbData?.gltf?.scene === 'number' &&
        Array.isArray(rawScenes) &&
        glbData.gltf.scene >= 0 &&
        glbData.gltf.scene < rawScenes.length
          ? glbData.gltf.scene
          : 0;
      const rawThreeLive = Array.isArray(rawScenes)
        ? rawScenes[activeSceneIdx]?.extras?.threeLive
        : undefined;
      const parsedThreeLive = sanitizeSceneThreeLiveExtra(rawThreeLive);
      this._sceneThreeLive = parsedThreeLive;
      let sceneCamOpts: SceneCameraOptionsExtra | null = parsedThreeLive?.cameraOptions
        ? {...parsedThreeLive.cameraOptions}
        : null;
      const vMinFov = parsedThreeLive?.viewer?.minFieldOfView;
      const vMaxFov = parsedThreeLive?.viewer?.maxFieldOfView;
      if (
        (vMinFov !== undefined && !sceneCamOpts?.minFieldOfView) ||
        (vMaxFov !== undefined && !sceneCamOpts?.maxFieldOfView)
      ) {
        sceneCamOpts = {...(sceneCamOpts || {})};
        if (vMinFov !== undefined && !sceneCamOpts.minFieldOfView) {
          sceneCamOpts.minFieldOfView = String(vMinFov);
        }
        if (vMaxFov !== undefined && !sceneCamOpts.maxFieldOfView) {
          sceneCamOpts.maxFieldOfView = String(vMaxFov);
        }
      }
      this._sceneCameraOptions = sceneCamOpts;
      const hasNonEmptyAttr = (attr: string): boolean => {
        const val = this.getAttr(attr);
        return val !== null && val.trim() !== '';
      };
      if (sceneCamOpts || this._hasSceneCameraDefaults) {
        this._hasSceneCameraDefaults = Boolean(sceneCamOpts);
        const vExt = this.viewer as unknown as {
          setInitialTarget?: (t: [number, number, number] | null) => void;
          setDisableZoom?: (b: boolean) => void;
          setDisablePan?: (b: boolean) => void;
          setFramedFieldOfView?: (deg: number) => void;
        };
        if (!hasNonEmptyAttr('camera-target')) {
          if (typeof sceneCamOpts?.cameraTarget === 'string') {
            const t = this.parseCameraTarget(sceneCamOpts.cameraTarget);
            if (t) {
              this.viewer.setTarget(t[0], t[1], t[2]);
              vExt.setInitialTarget?.(t);
            }
          } else {
            this.viewer.clearTarget?.();
            vExt.setInitialTarget?.(null);
          }
        }
        if (
          !hasNonEmptyAttr('min-camera-orbit') ||
          !hasNonEmptyAttr('max-camera-orbit')
        ) {
          const min = this.parseOrbitLimit(
            hasNonEmptyAttr('min-camera-orbit')
              ? this.getAttr('min-camera-orbit')
              : (sceneCamOpts?.minCameraOrbit ?? null),
          );
          const max = this.parseOrbitLimit(
            hasNonEmptyAttr('max-camera-orbit')
              ? this.getAttr('max-camera-orbit')
              : (sceneCamOpts?.maxCameraOrbit ?? null),
          );
          this.viewer.setOrbitLimits({
            minTheta: min.theta,
            maxTheta: max.theta,
            minPhi: min.phi,
            maxPhi: max.phi,
            minDistance: min.distance,
            maxDistance: max.distance,
          });
        }
        if (
          !hasNonEmptyAttr('min-field-of-view') ||
          !hasNonEmptyAttr('max-field-of-view') ||
          !hasNonEmptyAttr('field-of-view')
        ) {
          this.viewer.setFieldOfViewLimits?.(
            this.getMinimumFieldOfView(),
            this.rawMaximumFieldOfView(),
          );
          if (!hasNonEmptyAttr('field-of-view')) {
            if (vExt.setFramedFieldOfView) {
              vExt.setFramedFieldOfView(this.rawFieldOfView());
            } else {
              this.viewer.setFieldOfView(this.clampedFieldOfView());
            }
          } else if (!this.viewer.setFieldOfViewLimits) {
            this.viewer.setFieldOfView(this.clampedFieldOfView());
          }
        }
        if (!hasNonEmptyAttr('camera-orbit')) {
          this.applyCameraOrbit(sceneCamOpts?.cameraOrbit ?? null);
        }
        if (!this.hasAttribute('auto-rotate')) {
          this.viewer.setAutoRotate(
            typeof sceneCamOpts?.autoRotate === 'boolean'
              ? sceneCamOpts.autoRotate
              : false,
          );
        }
        if (!this.hasAttribute('rotation-per-second')) {
          this.viewer.setAutoRotateSpeed(
            this.parseRotationPerSecond(sceneCamOpts?.rotationPerSecond ?? null),
          );
        }
        if (!this.hasAttribute('camera-controls')) {
          this.viewer.setInteractive(
            typeof sceneCamOpts?.cameraControls === 'boolean'
              ? sceneCamOpts.cameraControls
              : this.cameraControls,
          );
        }
        if (!this.hasAttribute('disable-pan')) {
          vExt.setDisablePan?.(
            typeof sceneCamOpts?.disablePan === 'boolean'
              ? sceneCamOpts.disablePan
              : false,
          );
        }
        if (!this.hasAttribute('disable-zoom')) {
          vExt.setDisableZoom?.(
            typeof sceneCamOpts?.disableZoom === 'boolean'
              ? sceneCamOpts.disableZoom
              : false,
          );
        }
        this.syncTouchAction();
        this.syncAccessibility();
        this.scheduleInteractionPrompt();
      }
      this.applySceneViewerDefaults(parsedThreeLive?.viewer ?? null);
      const targetAttr = this.getAttr('camera-target');
      if (targetAttr && /\bauto\b/i.test(targetAttr)) {
        const t = this.parseCameraTarget(targetAttr);
        if (t) {
          this.viewer.setTarget(t[0], t[1], t[2]);
          (
            this.viewer as unknown as {
              setInitialTarget?: (t: [number, number, number]) => void;
            }
          ).setInitialTarget?.(t);
        }
      }
      this.currentModel = glbData;
      this._originalGltfJson = glbData.gltf
        ? JSON.parse(JSON.stringify(glbData.gltf))
        : null;
      this.currentModelLimits = effectiveLimits;
      if (assetSummary) {
        this._lastAssetResolution = assetSummary;
        this.fireEvent('assets-resolved', assetSummary);
      } else if (!reg.assetHook?.isResolved(glbData)) {
        this._lastAssetResolution = null;
      }
      current.signal.throwIfAborted();
      if (!this.viewer) return glbData;
      // Keep the poster up until embedded textures have decoded and uploaded,
      // so the first visible frame is never the flat untextured base color.
      await this.viewer.whenTexturesReady?.();
      current.signal.throwIfAborted();
      if (!this.viewer) return;
      this.fireEvent('before-render');
      this.viewer.render?.();
      current.signal.throwIfAborted();
      if (!this.viewer) return glbData;
      this.isModelLoaded = true;
      this.scheduleInteractionPrompt();
      this.updateProgress(1);
      if (!this.posterForcedVisible) {
        this.hidePoster();
      }
      this.syncModelVisibility();
      this.setSlotVisible('error', false);
      this.updateHotspots();

      const selected = this.selectedMeshes;
      if (selected.length > 0) {
        this.viewer.setSelectedMeshes(selected);
      }
      const initialVariant = this.getAttr('variant-name');
      if (initialVariant) {
        this.selectVariant(initialVariant);
      }
      // A viewer rebuild (context restore / pool rehydrate) restores its saved
      // selection, variant, camera and playback over the attribute defaults,
      // still before 'load' so page handlers get the final word.
      if (this.pendingRestoreSnapshot) {
        const snap = this.pendingRestoreSnapshot;
        this.pendingRestoreSnapshot = null;
        if (!snap.forLoad || snap.forLoad === current) {
          await this.applyViewerSnapshot(snap);
          if (current.signal.aborted || !this.viewer) return glbData;
          this.viewer.render?.();
        } else {
          this.disposeSnapshot(snap);
        }
      }

      const threeLiveDetail = this._sceneThreeLive
        ? {threeLive: this._sceneThreeLive}
        : {};
      this.fireEvent('load', {
        model: glbData,
        url: typeof model === 'string' ? model : (this.src ?? undefined),
        ...threeLiveDetail,
      });
      this.fireEvent('environment-change');
      this.fireEvent('three-load', {
        model: glbData,
        source: typeof model === 'string' ? 'src' : 'model',
        ...threeLiveDetail,
      });
      return glbData;
    } catch (err: any) {
      pr5.lp = false;
      if (this.pendingRestoreSnapshot?.forLoad === current) {
        this.disposeSnapshot(this.pendingRestoreSnapshot);
        this.pendingRestoreSnapshot = null;
      }
      if (!current.signal.aborted) {
        this._lastAssetResolution = null;
        this.emitError(err, 'load');
      }
      throw err;
    }
  }

  public showToast(message: string, durationMs = 4500): void {
    if (typeof document === 'undefined') return;
    const mount = this.uiRoot;
    let toast =
      (typeof mount.querySelector === 'function'
        ? mount.querySelector<HTMLDivElement>(`.${BRAND_SLUG}-toast`)
        : null) ?? this.querySelector<HTMLDivElement>(`.${BRAND_SLUG}-toast`);
    if (!toast) {
      toast = document.createElement('div');
      toast.className = `${BRAND_SLUG}-toast`;
      toast.setAttribute?.('part', 'toast');
      if (!this.shadowRoot && toast.style) {
        toast.style.cssText = TOAST_CSS;
      }
      mount.appendChild(toast);
    }
    toast.textContent = message;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    const show = () => {
      if (toast) {
        toast.style.opacity = '1';
        toast.style.transform = 'translateX(-50%) translateY(0)';
      }
    };
    if (typeof requestAnimationFrame !== 'undefined')
      requestAnimationFrame(show);
    else show();
    this.toastTimer = setTimeout(() => {
      if (toast) {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(10px)';
      }
      this.toastTimer = null;
    }, durationMs);
  }

  public async activateAR(): Promise<ARLaunchResult> {
    if (this.activeXRSession?.isSessionActive?.()) {
      await this.activeXRSession.stop().catch(() => {});
      this.activeXRSession = null;
    }

    const failAR = (err: Error, msg = err.message): never => {
      this.setARStatus('failed', err);
      this.showToast(msg, 6000);
      throw err;
    };

    if (!this.currentModel) {
      failAR(new Error(`No 3D model is loaded in <${PRIMARY_ELEMENT_TAG}>.`));
    }

    const arProvider = getSharedRegistry().arProvider;
    if (!arProvider) {
      failAR(
        new Error(
          "AR module not bundled. Use the default 'three-live' bundle or call ThreeLiveElement.registerAR().",
        ),
      );
    }

    const rawIosSrc = this.getAttr('ios-src');
    const preferredModes = (this.getAttr('ar-modes') || '')
      .split(/\s+/)
      .filter(Boolean) as ARMode[];

    try {
      this.setARStatus('session-started');
      const heroUrl =
        typeof this.currentModel === 'string'
          ? this.currentModel
          : (this.getAttr('src') || getActiveExtras(this)[0]?.src || undefined);
      const hi = heroUrl ? heroUrl.indexOf('#') : -1;
      const srcHash = hi >= 0 ? heroUrl!.slice(hi + 1) : undefined;
      const result = await arProvider.activateAR({
        model: this.withModelTransform(this.currentModel) as any,
        iosSrc: rawIosSrc || undefined,
        glbUrl: heroUrl,
        view: this.viewer || undefined,
        element: this,
        preferredModes: preferredModes.length > 0 ? preferredModes : undefined,
        arScale: this.arScale,
        arPlacement: this.arPlacement,
        arUsdzMaxTextureSize: this.resolveArUsdzMaxTextureSize(),
        prepareUSDZ: () => this.prepareUSDZ(),
        quickLookOptions: {
          anchor: getARAnchor(this),
          srcHash,
        },
        webXROptions: {
          onExit: () => {
            this.activeXRSession = null;
            this.setARStatus('not-presenting');
          },
          onError: (err) => {
            this.activeXRSession = null;
            this.setARStatus('failed', err);
            this.showToast(`AR error: ${err.message}`, 6000);
          },
        },
      });

      if (!result.success) {
        const fallbackMsg =
          result.error?.message ||
          'AR requires an iOS (Quick Look) or Android (WebXR / Scene Viewer) device.';
        if (
          this.isDesktopMac() &&
          typeof document !== 'undefined' &&
          this.currentModel &&
          arProvider.createUSDZBlob &&
          this.checkCapability('external_handoff', 'quick-look-download')
        ) {
          try {
            const url =
              this.currentModel instanceof Blob &&
              this.currentModel.type === 'model/vnd.usdz+zip'
                ? URL.createObjectURL(this.currentModel)
                : await this.prepareUSDZ();
            const a = document.createElement('a');
            a.href = url;
            a.download = 'three_live_model.usdz';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 3000);
            this.showToast(
              'Downloaded USDZ preview for macOS Quick Look.',
              5000,
            );
          } catch {
            this.showToast(fallbackMsg, 6000);
          }
        } else {
          this.showToast(fallbackMsg, 6000);
        }

        if (result.error) {
          this.setARStatus('failed', result.error);
        }
      } else {
        if (result.session) {
          this.activeXRSession = result.session;
        }
        const modeMsg =
          (
            {
              'quick-look': 'Opening Apple AR Quick Look...',
              'scene-viewer': 'Opening Google Scene Viewer...',
              webxr: 'WebXR AR session started.',
            } as Record<string, string | undefined>
          )[result.mode || ''] || '';
        if (modeMsg) this.showToast(modeMsg);
      }
      return result;
    } catch (err: any) {
      this.activeXRSession = null;
      return failAR(err, `AR error: ${err.message || String(err)}`);
    }
  }

  // -------------------------------------------------------------------------
  // Internal DOM & Viewer Setup
  // -------------------------------------------------------------------------

  private syncTouchAction(): void {
    const mode = this.touchAction;
    if (this.canvas?.style) {
      this.canvas.style.touchAction = mode;
    }
    this.viewer?.setTouchAction?.(mode);
  }

  private ensureFocusRingStyle(): void {
    const styleId = `${BRAND_SLUG}-a11y-style`;
    if (
      this.shadowRoot ||
      typeof document === 'undefined' ||
      !document.head ||
      typeof document.getElementById !== 'function' ||
      document.getElementById(styleId)
    ) {
      return;
    }
    const style = document.createElement('style');
    style.id = styleId;
    style.textContent =
      `${PRIMARY_ELEMENT_TAG}:focus-visible,${MODEL_VIEWER_ELEMENT_TAG}:focus-visible{outline:2px solid #38bdf8;outline-offset:2px}`;
    document.head.appendChild?.(style);
  }

  private ensureShadowRoot(): void {
    if (
      this.stageEl ||
      typeof document === 'undefined' ||
      typeof (this as unknown as {attachShadow?: unknown}).attachShadow !==
        'function'
    ) {
      return;
    }
    const root = this.shadowRoot ?? this.attachShadow({mode: 'open'});
    // Build the Shadow DOM tree strictly via DOM APIs (zero innerHTML) so
    // `require-trusted-types-for 'script'` is never violated.
    const p = SHADOW_CLASS_PREFIX;
    const style = document.createElement('style');
    style.textContent =
      ':host{display:block;position:relative;overflow:hidden;box-sizing:border-box;contain:layout style;background-color:var(--poster-color,transparent)}' +
      ':host(:focus-visible){outline:2px solid #38bdf8;outline-offset:2px}' +
      `.${p}-stage{position:relative;width:100%;height:100%;box-sizing:border-box;overflow:hidden}` +
      `.${p}-canvas{display:block;width:100%;height:100%;margin:0;padding:0;border:0;outline:0;background:transparent;box-sizing:border-box}` +
      `.${p}-poster{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;object-fit:cover;background-color:var(--poster-color,transparent);transition:opacity .35s ease-out;pointer-events:none;z-index:1}` +
      `.${p}-progress-bar{position:absolute;left:0;top:0;width:100%;height:var(--progress-bar-height,5px);background-color:transparent;pointer-events:none;z-index:2;display:none;overflow:hidden}` +
      `.${p}-progress-fill{width:100%;height:100%;background-color:var(--progress-bar-color,rgba(0,0,0,.4));transform-origin:top left;transform:scaleX(0);transition:transform .12s linear}` +
      `.${BRAND_SLUG}-ar-button{position:absolute;right:16px;bottom:16px;z-index:2;align-items:center;justify-content:center;margin:0;padding:8px 16px;background-color:rgba(15,23,42,.85);color:#fff;border:1px solid rgba(255,255,255,.15);border-radius:9999px;font:600 13px/1.2 system-ui,-apple-system,sans-serif;cursor:pointer;backdrop-filter:blur(8px);box-shadow:0 4px 12px rgba(0,0,0,.25);transition:transform .15s,background-color .15s}` +
      `.${BRAND_SLUG}-ar-button:hover{background-color:rgba(30,41,59,.95);transform:scale(1.04)}` +
      `.${p}-overlay{position:absolute;inset:0;pointer-events:none;z-index:3;overflow:hidden}` +
      `.${p}-overlay ::slotted(*){pointer-events:auto}` +
      `.${p}-hotspot ::slotted(*){opacity:var(--max-hotspot-opacity,1);transition:opacity .3s}` +
      `.${p}-hotspot.hide:not(:focus-within) ::slotted(*){opacity:var(--min-hotspot-opacity,.25)}` +
      `.${p}-ui-root{position:absolute;inset:0;pointer-events:none;z-index:4;overflow:hidden}` +
      `.${p}-ui-root>*{pointer-events:auto}` +
      `.${BRAND_SLUG}-toast{${TOAST_CSS}}` +
      'slot[hidden]{display:none!important}' +
      'slot[name=ar-button]{display:var(--ar-button-display,contents)}' +
      `.${p}-prompt{position:absolute;inset:0;display:var(--interaction-prompt-display,flex);align-items:center;justify-content:center;pointer-events:none;opacity:0;transition:opacity .3s;z-index:2}` +
      `.${p}-prompt.visible{opacity:1}` +
      `.${p}-prompt.wiggle>*{animation:${p}-wiggle 5s ease-in-out infinite}` +
      `@keyframes ${p}-wiggle{0%,40%,100%{transform:none}10%,30%{transform:translateX(-24px)}20%{transform:translateX(24px)}}` +
      `.${p}-prompt svg{filter:drop-shadow(0 0 2px rgba(0,0,0,.6))}` +
      `.${p}-pan-target{position:absolute;left:50%;top:50%;transform:translate3d(-50%,-50%,0);opacity:0;transition:opacity .3s;pointer-events:none;z-index:2}` +
      `.${p}-pan-target>slot>div{width:6px;height:6px;border-radius:6px;border:1px solid #fff;box-shadow:0 0 2px 1px rgba(0,0,0,.8)}` +
      `.${p}-finger{position:absolute;left:0;top:0;opacity:0;pointer-events:none;z-index:2}`;
    root.appendChild(style);

    const div = (cls: string, part?: string) => {
      const e = document.createElement('div');
      e.className = shadowClass(cls);
      if (part) e.setAttribute('part', part);
      return e;
    };
    const mkSlot = (name?: string) => {
      const s = document.createElement('slot');
      if (name) s.name = name;
      return s;
    };

    const stage = div('stage', 'stage');
    const progressBar = div('progress-bar', 'default-progress-bar');
    const progressFill = div('progress-fill');
    progressBar.appendChild(progressFill);
    stage.appendChild(progressBar);
    this.progressBarEl = progressBar;
    this.progressFillEl = progressFill;

    // Spatial UI `<div slot="spatial">` cards are rasterized offscreen to 2D
    // textures when `three-live-xr` is loaded and must not visually project over the canvas.
    const spatialSlot = mkSlot('spatial');
    spatialSlot.hidden = true;
    stage.appendChild(spatialSlot);

    const overlay = div('overlay', 'overlay');
    for (const slotName of 'poster progress-bar ar-button exit-webxr-ar-button voice-button ar-overlay error'.split(' ')) {
      overlay.appendChild(mkSlot(slotName));
    }
    overlay.appendChild(mkSlot());
    stage.appendChild(overlay);

    // `<model-viewer>` interaction prompt (`slot="interaction-prompt"`) and
    // pan reticle (`slot="pan-target"`), both with small default content.
    const panTarget = div('pan-target');
    const panSlot = mkSlot('pan-target');
    panSlot.appendChild(document.createElement('div'));
    panTarget.appendChild(panSlot);
    stage.appendChild(panTarget);
    this.panTargetEl = panTarget;
    // `interact()` finger containers (`slot="finger0"` / `"finger1"`).
    this.fingerEls = [0, 1].map((i) => {
      const f = div('finger');
      const fs = mkSlot(`finger${i}`);
      fs.setAttribute('aria-hidden', 'true');
      f.appendChild(fs);
      stage.appendChild(f);
      return f;
    });

    const prompt = div('prompt', 'interaction-prompt');
    const anim = document.createElement('div');
    const promptSlot = mkSlot('interaction-prompt');
    promptSlot.setAttribute('aria-hidden', 'true');
    if (typeof document.createElementNS === 'function') {
      // Material "touch_app" hand icon (Apache-2.0).
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      for (const [k, v] of [['width', '36'], ['height', '36'], ['viewBox', '0 0 24 24'], ['fill', '#fff']]) {
        svg.setAttribute(k, v);
      }
      const path = document.createElementNS(ns, 'path');
      path.setAttribute(
        'd',
        'M9 11.24V7.5a2.5 2.5 0 0 1 5 0v3.74c1.21-.81 2-2.18 2-3.74C16 5.01 13.99 3 11.5 3S7 5.01 7 7.5c0 1.56.79 2.93 2 3.74zm9.84 4.63-4.54-2.26c-.17-.07-.35-.11-.54-.11H13v-6c0-.83-.67-1.5-1.5-1.5S10 6.67 10 7.5v10.74l-3.43-.72c-.08-.01-.15-.03-.24-.03-.31 0-.59.13-.79.33l-.79.8 4.94 4.94c.27.27.65.44 1.06.44h6.79c.75 0 1.33-.55 1.44-1.28l.75-5.27c.01-.07.02-.14.02-.2 0-.62-.38-1.16-.91-1.38z',
      );
      svg.appendChild(path);
      promptSlot.appendChild(svg);
    }
    anim.appendChild(promptSlot);
    prompt.appendChild(anim);
    stage.appendChild(prompt);
    this.promptEl = prompt;

    const uiRoot = div('ui-root', 'ui-root');
    stage.appendChild(uiRoot);

    root.appendChild(stage);
    this.stageEl = stage;
    this.overlayEl = overlay;
    this.uiRootEl = uiRoot;
  }

  private syncHotspotSlots(): void {
    const canQuery = typeof this.querySelectorAll === 'function';
    const nodes = canQuery
      ? Array.from(this.querySelectorAll('[slot^="hotspot"]') as Iterable<Element>)
      : [];
    this.hasSurfaceHotspots =
      nodes.some((el) => Boolean(el.getAttribute?.('data-surface'))) ||
      Boolean(typeof this.querySelector === 'function' && this.querySelector('[data-surface]'));
    if (!this.overlayEl || typeof document === 'undefined' || !canQuery) {
      return;
    }
    const desired = new Set<string>();
    for (const el of nodes) {
      const name = el.getAttribute?.('slot');
      if (name) desired.add(name);
    }
    for (const [name, el] of this.hotspotSlots) {
      if (!desired.has(name)) {
        el.remove?.();
        this.hotspotSlots.delete(name);
      }
    }
    for (const name of desired) {
      if (!this.hotspotSlots.has(name)) {
        const wrapper = document.createElement('div');
        wrapper.className = shadowClass('hotspot');
        const slotEl = document.createElement('slot');
        slotEl.name = name;
        wrapper.appendChild(slotEl);
        this.overlayEl.appendChild(wrapper);
        this.hotspotSlots.set(name, wrapper);
      }
    }
  }

  private setupAccessibility(): void {
    this.ensureShadowRoot();
    this.ensureFocusRingStyle();
    this.syncAccessibility();
    if (
      typeof document !== 'undefined' &&
      !this.srStatusEl &&
      typeof document.createElement === 'function'
    ) {
      const sr = document.createElement('span');
      sr.className = `${BRAND_SLUG}-sr-status`;
      sr.setAttribute?.('role', 'status');
      sr.setAttribute?.('aria-live', 'polite');
      sr.setAttribute?.('aria-atomic', 'true');
      if (sr.style) {
        sr.style.cssText =
          'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;pointer-events:none';
      }
      this.srStatusEl = sr;
      this.uiRoot.appendChild?.(sr);
    }
    if (!this.onKeyDownBound && typeof this.addEventListener === 'function') {
      this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e, false);
      this.addEventListener('keydown', this.onKeyDownBound);
      this.onNavChangeBound = () => {
        const nav = (this as any).getNavigationMode?.();
        if (nav && nav !== 'orbit') this.clearOrbitKeys();
      };
      this.addEventListener('three-navigation-change', this.onNavChangeBound);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        this.onWinKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e, true);
        this.onWinKeyUpBound = (e: KeyboardEvent) => this.handleKeyUp(e);
        this.onWinBlurBound = () => this.clearOrbitKeys();
        window.addEventListener('keydown', this.onWinKeyDownBound);
        window.addEventListener('keyup', this.onWinKeyUpBound);
        window.addEventListener('blur', this.onWinBlurBound);
      }
      // Any user input on the element dismisses the interaction prompt.
      const dismiss = (this.onUserInteractionBound = () => {
        if (this.interactSource) this.interactSource = 'user-interaction';
        if (!this.getEffectiveCameraControls()) return;
        this.userInteracted = true;
        this.scheduleInteractionPrompt();
      });
      for (const t of ['pointerdown', 'wheel', 'keydown']) {
        this.addEventListener(t, dismiss, {passive: true});
      }
    }
    this.ensureFocusableHotspots();
  }

  private syncAccessibility(): void {
    if (typeof this.setAttribute !== 'function') return;
    if (!this.hasAttribute('tabindex')) {
      this.setAttribute('tabindex', '0');
    }
    const currentRole = this.getAttr('role');
    const interactive = this.getEffectiveCameraControls();
    if (!currentRole || currentRole === 'application' || currentRole === 'img') {
      this.setAttribute('role', interactive ? 'application' : 'img');
    }
    const label = this.getAttr('alt')?.trim() || '3D model';
    const a11y = this.a11y;
    // Like `<model-viewer>`: with camera-controls, append the a11y override or
    // (on `<model-viewer>` tags) the default prompt.
    const prompt = !interactive
      ? null
      : a11y && 'interaction-prompt' in a11y
        ? `. ${a11y['interaction-prompt']}`
        : this.isModelViewerTag
          ? INTERACTION_PROMPT
          : null;
    this.setAttribute(
      'aria-label',
      prompt !== null ? label.replace(/\.$/, '') + prompt : label,
    );
    if (this.posterEl) {
      this.posterEl.alt = label;
    }
  }

  private ensureFocusableHotspots(): void {
    if (typeof this.querySelectorAll !== 'function') return;
    const hotspots = this.querySelectorAll('[slot^="hotspot"]');
    if (!hotspots) return;
    const nativeInteractive = new Set(['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA']);
    for (const h of Array.from(hotspots as Iterable<HTMLElement>)) {
      const tag = String((h as any)?.tagName || '').toUpperCase();
      if (
        !nativeInteractive.has(tag) &&
        typeof h.hasAttribute === 'function' &&
        !h.hasAttribute('tabindex')
      ) {
        h.setAttribute?.('tabindex', '0');
      }
    }
  }

  private announceCameraOrientation(immediate = false): void {
    if (!this.srStatusEl || !this.viewer) return;
    const update = () => {
      this.srAnnounceTimer = null;
      if (!this.srStatusEl || !this.viewer) return;
      const orbit = this.viewer.getCameraOrbit?.();
      if (!orbit) return;
      const a11y = this.a11y;
      const key = a11yOrientationKey(orbit.theta, orbit.phi);
      this.srStatusEl.textContent =
        a11y && key in a11y
          ? a11y[key]
          : describeCameraOrientation(orbit.theta, orbit.phi);
    };
    if (this.srAnnounceTimer) {
      clearTimeout(this.srAnnounceTimer);
      this.srAnnounceTimer = null;
    }
    if (immediate) {
      update();
    } else {
      this.srAnnounceTimer = setTimeout(update, 250);
    }
  }

  private clearOrbitKeys(): void {
    this.orbitKeysDown?.clear();
    this.orbitKeyShift = false;
    this.orbitKeyAlt = false;
    this.orbitKeyLastMs = 0;
    if (this.orbitKeyRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.orbitKeyRaf);
    }
    this.orbitKeyRaf = null;
  }

  private startOrbitKeyLoop(): void {
    if (this.orbitKeyRaf !== null || typeof requestAnimationFrame !== 'function') {
      return;
    }
    this.orbitKeyLastMs =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      this.orbitKeyRaf = null;
      if (!this.orbitKeysDown?.size) {
        this.orbitKeyLastMs = 0;
        return;
      }
      const ts = Number.isFinite(now) ? now : Date.now();
      const dt = this.orbitKeyLastMs > 0 ? Math.min(0.1, Math.max(0, (ts - this.orbitKeyLastMs) / 1000)) : 1 / 60;
      this.orbitKeyLastMs = ts;
      if (!this.stepOrbitKeys(dt > 0 ? dt : 1 / 60)) return;
      if (this.orbitKeysDown?.size) {
        this.orbitKeyRaf = requestAnimationFrame(tick);
      }
    };
    this.orbitKeyRaf = requestAnimationFrame(tick);
  }

  private stepOrbitKeys(dtSec: number): boolean {
    const k = this.orbitKeysDown;
    if (!k?.size) return false;
    const nav = (this as any).getNavigationMode?.();
    if (
      !this.getEffectiveCameraControls() ||
      !this.viewer ||
      (this.viewer as any).isInteractive?.() === false ||
      (nav && nav !== 'orbit')
    ) {
      this.clearOrbitKeys();
      return false;
    }
    let pr = +k.has('d') - +k.has('a');
    let pu = +k.has('e') - +k.has('q');
    const di = +k.has('w') - +k.has('s');
    if (pr && pu) {
      const inv = 1 / Math.hypot(pr, pu);
      pr *= inv;
      pu *= inv;
    }
    const mult = this.orbitKeyShift ? 2.5 : this.orbitKeyAlt ? 0.35 : 1;
    const dt = Math.min(0.1, Math.max(0, dtSec));
    const v = this.viewer as WebSceneRenderer & {
      canvas?: {clientHeight?: number; height?: number};
    };
    if (!this.getEffectiveDisablePan() && (pr || pu)) {
      const h = v.canvas?.clientHeight || v.canvas?.height || 150;
      const px = 0.35 * h * mult * dt;
      v.pan?.(-pr * px, pu * px);
    }
    if (!this.getEffectiveDisableZoom() && di) {
      v.nudgeCamera?.(0, 0, Math.exp(-di * mult * 0.9 * dt));
    }
    return true;
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (e.key === 'Shift') this.orbitKeyShift = Boolean(e.shiftKey);
    if (e.key === 'Alt') this.orbitKeyAlt = Boolean(e.altKey);
    const hk = orbitHoldKey(e);
    if (hk && this.orbitKeysDown?.delete(hk) && !this.orbitKeysDown.size) {
      this.clearOrbitKeys();
    }
  }

  private handleKeyDown(e: KeyboardEvent, fromWindow = false): void {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey) return;
    const target =
      ((typeof e.composedPath === 'function' ? e.composedPath()[0] : null) as HTMLElement | null) ??
      (e.target as HTMLElement | null);
    if (orbitHandledKeyEvents.has(e)) return;
    if (fromWindow) {
      if (
        connectedThreeLiveElements.size !== 1 ||
        !this.isRevealed ||
        !this.isInViewport
      ) {
        return;
      }
      if (
        typeof document !== 'undefined' &&
        typeof document.querySelector === 'function' &&
        document.querySelector(ORBIT_MODAL_SEL)
      ) {
        return;
      }
    }
    if (target && target !== (this as unknown as HTMLElement)) {
      const tag = String((target as any).tagName || '').toUpperCase();
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (target as any).isContentEditable ||
        (fromWindow &&
          typeof (target as any).closest === 'function' &&
          Boolean((target as any).closest(ORBIT_MODAL_SEL)))
      ) {
        return;
      }
      if (
        fromWindow &&
        /^(?:Arrow|Home$|Page(?:Up|Down)$)/.test(String(e.key || '')) &&
        ORBIT_WIDGET_ROLE_RE.test(
          (target as Element).closest?.('[role]')?.getAttribute?.('role') || '',
        )
      ) {
        return;
      }
    }

    if (
      !fromWindow &&
      !e.altKey &&
      !this.isRevealed &&
      this.reveal === 'interaction' &&
      (e.key === 'Enter' || e.key === ' ')
    ) {
      orbitHandledKeyEvents.add(e);
      e.preventDefault?.();
      this.dismissPoster();
      return;
    }

    const nav = (this as any).getNavigationMode?.();
    if (
      !this.getEffectiveCameraControls() ||
      !this.viewer ||
      (this.viewer as any).isInteractive?.() === false ||
      (nav && nav !== 'orbit')
    ) {
      if (nav && nav !== 'orbit') this.clearOrbitKeys?.();
      return;
    }

    if (e.key === 'Shift') {
      this.orbitKeyShift = true;
      return;
    }
    if (e.key === 'Alt') {
      this.orbitKeyAlt = true;
      return;
    }

    const hk = orbitHoldKey(e);
    if (hk) {
      const isDolly = hk === 'w' || hk === 's';
      if (isDolly ? this.getEffectiveDisableZoom() : this.getEffectiveDisablePan()) {
        return;
      }
      orbitHandledKeyEvents.add(e);
      e.preventDefault?.();
      this.orbitKeyShift = Boolean(e.shiftKey);
      this.orbitKeyAlt = Boolean(e.altKey);
      const keys = (this.orbitKeysDown ??= new Set<string>());
      keys.add(hk);
      this.startOrbitKeyLoop?.();
      return;
    }

    const isArrow =
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown' ||
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight';
    if (isArrow && e.shiftKey) {
      if (e.altKey || this.getEffectiveDisablePan()) return;
      const dx = e.key === 'ArrowLeft' ? -10 : e.key === 'ArrowRight' ? 10 : 0;
      const dy = e.key === 'ArrowUp' ? -10 : e.key === 'ArrowDown' ? 10 : 0;
      orbitHandledKeyEvents.add(e);
      e.preventDefault?.();
      this.viewer.pan?.(dx, dy);
      return;
    }

    if (!isArrow && e.altKey) return;

    const fine = isArrow && Boolean(e.altKey);
    const dTheta = fine ? 5 : 15;
    const dPhi = fine ? 3 : 10;

    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        this.viewer.nudgeCamera?.(-dTheta, 0, 1);
        break;
      case 'ArrowRight':
        this.viewer.nudgeCamera?.(dTheta, 0, 1);
        break;
      case 'ArrowUp':
        this.viewer.nudgeCamera?.(0, -dPhi, 1);
        break;
      case 'ArrowDown':
        this.viewer.nudgeCamera?.(0, dPhi, 1);
        break;
      case '+':
      case '=':
      case 'PageUp':
        if (this.getEffectiveDisableZoom()) {
          handled = false;
        } else {
          this.viewer.nudgeCamera?.(0, 0, 0.88);
        }
        break;
      case '-':
      case '_':
      case 'PageDown':
        if (this.getEffectiveDisableZoom()) {
          handled = false;
        } else {
          this.viewer.nudgeCamera?.(0, 0, 1.12);
        }
        break;
      case 'Home':
      case 'r':
      case 'R':
        this.resetCamera();
        break;
      default:
        handled = false;
    }

    if (handled) {
      orbitHandledKeyEvents.add(e);
      e.preventDefault?.();
      this.announceCameraOrientation();
    }
  }

  private captureViewerSnapshot(): ViewerSnapshot | null {
    const v = this.viewer;
    if (!v) return null;
    const orbit = v.getCameraOrbit?.();
    const av = v as {
      captureMaterialEdits?: () => unknown;
      captureAnimationState?: () => unknown;
      getFieldOfView?: () => number;
      getTimeScale?: () => number;
    };
    let plugins: Record<string, unknown> | undefined;
    for (const plugin of getRegisteredPlugins()) {
      if (typeof plugin.captureViewerState !== 'function') continue;
      try {
        const st = plugin.captureViewerState(v);
        if (st !== undefined) (plugins ??= {})[plugin.name] = st;
      } catch {
        // A failing plugin must not block the snapshot.
      }
    }
    return {
      plugins,
      timeScale: av.getTimeScale?.(),
      materials: av.captureMaterialEdits?.() ?? undefined,
      animation: av.captureAnimationState?.() ?? undefined,
      animationAttr: this.getAttr('animation-name'),
      autoplay: this.hasAttribute('autoplay'),
      fieldOfView: av.getFieldOfView?.(),
      fovAttrs: this.fovAttrsKey(),
      orbit: orbit
        ? {theta: orbit.theta, phi: orbit.phi, radius: orbit.radius}
        : undefined,
      target: v.getTarget?.() ?? null,
      selectedMeshes: v.getSelectedMeshes?.() ?? [],
      variantName: v.getVariantName?.() ?? null,
    };
  }

  private disposeSnapshot(snap: ViewerSnapshot | null | undefined): void {
    const owned = (snap?.materials as {
      owned?: Array<{
        tex?: {dispose?: () => void; animation?: {destroy?: () => void}};
        video?: {pause?: () => void; removeAttribute?: (k: string) => void; load?: () => void};
      }>;
    } | undefined)?.owned;
    if (!owned?.length) return;
    for (const o of owned) {
      if (o.video) {
        try {
          o.video.pause?.();
          o.video.removeAttribute?.('src');
          o.video.load?.();
        } catch {
          // Ignore mock video elements.
        }
      }
      try {
        o.tex?.animation?.destroy?.();
        o.tex?.dispose?.();
      } catch {
        // Ignore mock texture cleanup errors.
      }
    }
    owned.length = 0;
  }

  private clearRestoreSnapshots(): void {
    this.disposeSnapshot(this.pendingRestoreSnapshot);
    this.pendingRestoreSnapshot = null;
    this.disposeSnapshot(this.contextLostSnapshot);
    this.contextLostSnapshot = null;
  }

  private async applyViewerSnapshot(saved: ViewerSnapshot | null): Promise<void> {
    const v = this.viewer;
    if (!v || !saved) return;
    if (saved.forLoad?.signal.aborted) {
      this.disposeSnapshot(saved);
      return;
    }
    if (saved.target) {
      v.setTarget(saved.target);
    }
    if (saved.orbit) {
      v.setCamera(
        (saved.orbit.theta * 180) / Math.PI,
        (saved.orbit.phi * 180) / Math.PI,
        saved.orbit.radius,
      );
      v.jumpCameraToGoal?.();
    }
    if (saved.variantName) {
      v.selectVariant?.(saved.variantName);
      await (v as {whenVariantReady?: () => Promise<void>}).whenVariantReady?.();
      if (this.viewer !== v || saved.forLoad?.signal.aborted) {
        this.disposeSnapshot(saved);
        return;
      }
    }
    // Restore runtime material edits AFTER variant materials finish loading and
    // BEFORE setSelectedMeshes so highlights sit on top of edited emissives.
    if (saved.materials) {
      (v as {restoreMaterialEdits?: (s: unknown) => void}).restoreMaterialEdits?.(saved.materials);
    }
    if (saved.selectedMeshes && saved.selectedMeshes.length > 0) {
      v.setSelectedMeshes?.(saved.selectedMeshes);
    }
    const vf = v as {setFieldOfView?: (deg: number) => void};
    if (
      typeof saved.fieldOfView === 'number' &&
      Number.isFinite(saved.fieldOfView) &&
      saved.fovAttrs === this.fovAttrsKey()
    ) {
      vf.setFieldOfView?.(
        Math.max(this.getMinimumFieldOfView(), Math.min(this.getMaximumFieldOfView(), saved.fieldOfView)),
      );
    }
    const va = v as {
      restoreAnimationState?: (s: unknown, options?: {skipPrimary?: boolean}) => void;
      setTimeScale?: (s: number) => void;
    };
    const anim = saved.animation as {timeScale?: number} | undefined;
    // Playback speed is JS-only state: always carry it over.
    const speed = typeof saved.timeScale === 'number' ? saved.timeScale : anim?.timeScale;
    if (typeof speed === 'number' && Number.isFinite(speed)) va.setTimeScale?.(speed);
    // Attribute changes made while the viewer was gone (pool eviction) win for
    // primary playback, while clamped interactivity animations and non-conflicting
    // appended layers still restore so they stay in sync with plugin state.
    if (anim) {
      const sameAttrs =
        saved.animationAttr === this.getAttr('animation-name') &&
        saved.autoplay === this.hasAttribute('autoplay');
      va.restoreAnimationState?.(saved.animation, sameAttrs ? undefined : {skipPrimary: true});
    }
    if (saved.wantPlay) v.playAnimation?.(this.animationName || undefined);
    if (saved.plugins) {
      for (const plugin of getRegisteredPlugins()) {
        const st = saved.plugins[plugin.name];
        if (st === undefined || typeof plugin.restoreViewerState !== 'function') continue;
        try {
          plugin.restoreViewerState(v, st);
        } catch {
          // Keep restoring the rest.
        }
      }
    }
    v.requestRender?.();
  }

  private bindCanvasContextListeners(canvas: HTMLCanvasElement): void {
    if (
      typeof canvas.addEventListener !== 'function' ||
      (canvas as any).__tlCtxBound
    ) {
      return;
    }
    (canvas as any).__tlCtxBound = true;
    // Releasing a viewer's context fires 'webglcontextlost' later, when `canvas`
    // may already have been replaced: that loss must not touch the new viewer.
    canvas.addEventListener('webglcontextlost', (e) => {
      if (this.evictedByPool || canvas !== this.canvas) return;
      if (typeof e?.preventDefault === 'function') {
        e.preventDefault();
      }
      if (this.viewer) {
        this.contextLostSnapshot = this.captureViewerSnapshot();
        this.viewer.setPaused?.(true);
      }
      this.fireEvent('three-context-lost', {originalEvent: e});
    });
    canvas.addEventListener('webglcontextrestored', (e) => {
      if (this.evictedByPool || canvas !== this.canvas) return;
      this.recoverFromContextRestore(e);
    });
  }

  private showSnapshotPoster(dataUrl: string): void {
    if (typeof document === 'undefined' || !dataUrl) return;
    if (this.posterHideTimer) {
      clearTimeout(this.posterHideTimer);
      this.posterHideTimer = null;
    }
    if (!this.posterEl) {
      this.posterEl = document.createElement('img');
      this.posterEl.className = shadowClass('poster');
      this.posterEl.setAttribute?.('part', 'default-poster');
      this.posterEl.alt = this.getAttr('alt')?.trim() || '3D Scene Preview';
      if (!this.shadowRoot && this.posterEl.style) {
        this.posterEl.style.cssText =
          'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:opacity .35s ease-out;pointer-events:none;z-index:1';
      }
      this.domMountRoot.appendChild(this.posterEl);
    }
    this.posterEl.src = dataUrl;
    if (this.posterEl.style) {
      this.posterEl.style.opacity = '1';
    }
  }

  private replaceCanvasForRehydration(): void {
    if (typeof document === 'undefined' || !this.canvas) return;
    const fresh = document.createElement('canvas');
    fresh.className = shadowClass('canvas');
    fresh.setAttribute?.('part', 'canvas');
    if (fresh.style) {
      if (this.shadowRoot) {
        fresh.style.touchAction = this.touchAction;
      } else {
        fresh.style.cssText = `width:100%;height:100%;display:block;touch-action:${this.touchAction}`;
      }
    }
    const oldCanvas = this.canvas;
    if (typeof oldCanvas.replaceWith === 'function') {
      oldCanvas.replaceWith(fresh);
    } else {
      oldCanvas.remove?.();
      if (this.stageEl) {
        this.stageEl.insertBefore(fresh, this.stageEl.firstChild);
      } else {
        this.domMountRoot.appendChild(fresh);
      }
    }
    this.canvas = fresh;
    this.bindCanvasContextListeners(fresh);
  }

  /**
   * Returns a viewer that a WebXR session can draw with. Browsers only accept
   * WebGL layers for XR, so a WebGPU viewer is swapped for a WebGL one until
   * `_releaseXRViewer()`. Call it after `requestSession()`: reloading the model
   * can outlast the tap that allowed the session.
   */
  public async _acquireXRViewer(): Promise<ThreeView> {
    const ready = async () => {
      // tslint:disable-next-line:no-any
      await (this.viewer as any)?.backendReadyPromise;
      return this.viewer?.getGLContext?.() ? this.viewer : null;
    };
    let v = await ready();
    if (!v && this.viewer) {
      this.xrNeedsWebGL = true;
      this.evictFromContextPool();
      this.rehydrateFromContextPool();
      await this.whenReady(30000);
      v = await ready();
    }
    if (!v) {
      this._releaseXRViewer();
      throw new Error('AR and VR need WebGL, which is not available in this browser.');
    }
    return v as unknown as ThreeView;
  }

  /** Returns to the element's normal renderer after `_acquireXRViewer()`. */
  public _releaseXRViewer(): void {
    if (!this.xrNeedsWebGL) return;
    this.xrNeedsWebGL = false;
    this.evictFromContextPool();
    this.rehydrateFromContextPool();
  }

  private evictFromContextPool(): void {
    if (!this.viewer || this.evictedByPool) return;
    const saved = this.captureViewerSnapshot();
    this.disposeSnapshot(this.pendingRestoreSnapshot);
    this.pendingRestoreSnapshot = saved;
    this.evictedByPool = true;

    try {
      this.viewer.render?.();
      const snapshotUrl = this.canvas?.toDataURL?.('image/png');
      if (snapshotUrl && snapshotUrl.startsWith('data:image/')) {
        this.showSnapshotPoster(snapshotUrl);
      }
    } catch {
      // Ignore canvas readback failures (e.g. tainted canvas or headless mock).
    }

    if (saved?.materials) {
      (this.viewer as {detachMaterialEditResources?: (s: unknown) => void})
        .detachMaterialEditResources?.(saved.materials);
    }
    const gl =
      this.viewer.getGLContext?.() ??
      (this.viewer as unknown as {gl?: WebGL2RenderingContext | null}).gl ??
      null;
    this.viewer.destroy?.();
    this.viewer = null;
    this.activeRendererFactory = null;
    this.isModelLoaded = false;

    try {
      gl?.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    } catch {
      // Ignore environments without WEBGL_lose_context.
    }

    this.fireEvent('three-context-evicted');
  }

  private rehydrateFromContextPool(): void {
    if (!this.evictedByPool || !this.isConnectedEl || !this.isRevealed) return;
    this.evictedByPool = false;
    this.replaceCanvasForRehydration();
    try {
      this.initViewer();
    } catch {
      this.clearRestoreSnapshots();
      return;
    }
    // Only the rehydrate load may consume the snapshot, not a later src swap.
    if (this.currentModel && this.pendingRestoreSnapshot && this.loadController) {
      this.pendingRestoreSnapshot.forLoad = this.loadController;
    }
    if (!this.currentModel && this.pendingRestoreSnapshot) {
      const snap = this.pendingRestoreSnapshot;
      this.pendingRestoreSnapshot = null;
      void this.applyViewerSnapshot(snap).then(() => this.viewer?.render?.());
    }
    this.fireEvent('three-context-rehydrated');
  }

  private setupDOM(): void {
    this.ensureShadowRoot();
    let canvas =
      (this.stageEl
        ? this.stageEl.querySelector<HTMLCanvasElement>('canvas')
        : null) ?? this.querySelector<HTMLCanvasElement>('canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = shadowClass('canvas');
      canvas.setAttribute?.('part', 'canvas');
      if (canvas.style) {
        if (this.shadowRoot) {
          canvas.style.touchAction = this.touchAction;
        } else {
          canvas.style.cssText = `width:100%;height:100%;display:block;touch-action:${this.touchAction}`;
        }
      }
      if (this.stageEl) {
        this.stageEl.insertBefore(canvas, this.stageEl.firstChild);
      } else {
        this.domMountRoot.appendChild(canvas);
      }
    }
    this.canvas = canvas;
    this.syncTouchAction();
    this.bindCanvasContextListeners(canvas);
    this.syncHotspotSlots();

    this.setSlotVisible('error', false);
    if (!this.isModelLoaded) {
      this.setSlotVisible('poster', true);
    }
    const posterSrc = this.getAttr('poster');
    if (posterSrc) {
      this.updatePoster(posterSrc);
    }

    this.createARButton();
    if (typeof MutationObserver !== 'undefined' && !this.mutationObserver) {
      this.mutationObserver = new MutationObserver((records) => {
        const isInternal = (node: Node | null): boolean =>
          Boolean(
            node &&
              (node === this.arButton ||
                node === this.srStatusEl ||
                node === this.posterEl ||
                node === this.canvas ||
                (this.arButton &&
                  typeof this.arButton.contains === 'function' &&
                  this.arButton.contains(node))),
          );
        const hasRelevant =
          !Array.isArray(records) ||
          records.length === 0 ||
          records.some((r) => !isInternal(r.target));
        if (!hasRelevant) return;
        this.syncHotspotSlots();
        this.updateARButtonVisibility();
        this.ensureFocusableHotspots();
        const extraEls = getActiveExtras(this);
        if (extrasChanged(this, extraEls)) {
          this.trackLoad(syncExtras(this, true)).catch(() => {});
        }
        if (this.viewer) {
          this.updateHotspots();
        }
      });
      this.mutationObserver.observe(this, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'data-position',
          'data-normal',
          'data-surface',
          'data-model-index',
          'slot',
        ],
      });
    }
  }

  private setupIntersectionObserver(): void {
    if (
      typeof IntersectionObserver === 'undefined' ||
      this.intersectionObserver
    ) {
      return;
    }
    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const visible = Boolean(entry.isIntersecting);
        this.inViewportStrict = visible;
        if (visible === this.isInViewport) {
          this.syncModelVisibility();
          return;
        }
        this.isInViewport = visible;
        if (visible) {
          if (this.deferredLazyLoad && this.isRevealed) {
            this.deferredLazyLoad = false;
            this.triggerInitialLoad();
          }
          if (this.evictedByPool) {
            this.rehydrateFromContextPool();
          } else if (this.viewer) {
            getWebGLContextBudgetManager().touch(this.getPoolClient());
          }
        }
        this.syncLifecyclePause();
        this.syncModelVisibility();
        this.fireEvent('three-visibility-change', {visible});
      },
      // `<model-viewer>` uses the real viewport intersection (no margin).
      {rootMargin: '0px', threshold: 0},
    );
    try {
      this.intersectionObserver.observe(this);
    } catch {
      // Ignore mock DOM elements that do not implement Node for IntersectionObserver.
    }
  }

  private recoverFromContextRestore(originalEvent: Event): void {
    // The old viewer's JS state survives GL loss: re-capture so API changes
    // made while the context was lost (play/pause/seek/camera) aren't undone.
    const saved = this.captureViewerSnapshot() ?? this.contextLostSnapshot;
    if (this.contextLostSnapshot && this.contextLostSnapshot !== saved) {
      this.disposeSnapshot(this.contextLostSnapshot);
    }
    this.contextLostSnapshot = null;
    const model = this.currentModel;
    const limits = this.currentModelLimits;

    if (saved?.materials) {
      (this.viewer as {detachMaterialEditResources?: (s: unknown) => void} | null)
        ?.detachMaterialEditResources?.(saved.materials);
    }
    this.viewer?.destroy?.();
    this.viewer = null;
    try {
      // The model is reloaded below (then the saved camera re-applied), so
      // initViewer() must not start a second concurrent load of it.
      this.initViewer({skipModelLoad: true});
    } catch {
      // No renderer registered (e.g., isolated unit test without renderer).
      this.disposeSnapshot(saved);
      this.fireEvent('three-context-restored', {originalEvent});
      return;
    }
    if (!this.isInViewport) {
      this.viewer?.setPaused?.(true);
    }

    const applySavedState = () => {
      void this.applyViewerSnapshot(saved).then(() => this.viewer?.render());
    };

    if (model) {
      const load = this.beginLoad();
      // Applied inside loadModelInto() once the model is loaded and before
      // 'load' fires, so page 'load' handlers still get the final word.
      this.disposeSnapshot(this.pendingRestoreSnapshot);
      this.pendingRestoreSnapshot = saved ? {...saved, forLoad: load} : null;
      // Tracked so whenReady() / updateComplete callers wait for the reload.
      this.trackLoad(this.loadModelInto(model, limits, load))
        .then(() => {
          this.viewer?.render();
        })
        .catch(() => {});
    } else {
      applySavedState();
    }
    this.fireEvent('three-context-restored', {originalEvent});
  }

  private isLostWebGPUViewer(): boolean {
    const v = this.viewer as unknown as {backendType?: string; isContextLost?: () => boolean} | null;
    return v?.backendType === 'webgpu' && Boolean(v.isContextLost?.());
  }

  private handleWebGPUDeviceLost(
    info?: {reason?: string; message?: string},
    skipReload = false,
  ): void {
    if (this.webgpuRecovering || this.evictedByPool || !this.isConnectedEl || !this.viewer) return;
    const wasWebGPU = (this.viewer as unknown as {backendType?: string}).backendType === 'webgpu';
    const alreadyFellBack = this.webgpuFallbackToWebGL;
    this.webgpuRecovering = true;
    let saved: ViewerSnapshot | null = null;
    try {
      const inFlight = getElPr5(this).lp;
      saved = this.captureViewerSnapshot();
      const model = skipReload ? null : inFlight ? (this.getAttr('src') || this.currentModel) : this.currentModel;
      const limits = this.currentModelLimits;
      this.fireEvent('three-context-lost', {originalEvent: info, reason: info?.reason, api: 'webgpu'});
      if (wasWebGPU) this.webgpuFallbackToWebGL = true;
      if (saved?.materials) {
        (this.viewer as {detachMaterialEditResources?: (s: unknown) => void}).detachMaterialEditResources?.(saved.materials);
      }
      if (inFlight && !skipReload) this.beginLoad().abort();
      const prevFactory = this.activeRendererFactory;
      this.viewer.destroy?.();
      this.viewer = this.activeRendererFactory = null;
      this.isModelLoaded = false;
      this.replaceCanvasForRehydration();

      const nextFactory = this.resolveRendererFactory();
      if (!this.isRevealed || (wasWebGPU && (alreadyFellBack || !nextFactory || nextFactory === prevFactory))) {
        getWebGLContextBudgetManager().release(this.getPoolClient());
        this.disposeSnapshot(saved);
        return;
      }

      this.initViewer({skipModelLoad: true});
      if (!this.isInViewport) (this.viewer as ThreeView | null)?.setPaused?.(true);
      const snap = saved;
      saved = null;
      if (model) {
        const load = this.beginLoad();
        this.disposeSnapshot(this.pendingRestoreSnapshot);
        this.pendingRestoreSnapshot = snap ? {...snap, forLoad: load} : null;
        this.trackLoad(this.loadModelInto(model, limits, load)).then(() => this.viewer?.render()).catch(() => {});
      } else {
        void this.applyViewerSnapshot(snap).then(() => this.viewer?.render());
      }
      this.fireEvent('three-context-restored', {originalEvent: info, fallback: wasWebGPU ? 'webgl2' : undefined, api: 'webgpu'});
    } catch {
      if (!this.viewer) getWebGLContextBudgetManager().release(this.getPoolClient());
      this.disposeSnapshot(saved);
      this.clearRestoreSnapshots();
    } finally {
      this.webgpuRecovering = false;
    }
  }

  private resolveRendererFactory(): WebRendererFactory | undefined {
    return this.defaultRendererName === 'legacy-webgl2'
      ? getWebRendererFactory('legacy-webgl2')
      : (getWebRendererFactory(
          this.xrNeedsWebGL || this.webgpuFallbackToWebGL
            ? 'webgl2'
            : this.renderer,
        ) ??
        getWebRendererFactory(this.defaultRendererName) ??
        getWebRendererFactory('auto'));
  }

  private initViewer(opts: {skipModelLoad?: boolean} = {}): void {
    if (!this.canvas) return;

    let createdViewer: ThreeView | null = null;
    const viewOpts = {
      autoRotate: this.hasAttribute('auto-rotate')
        ? this.autoRotate
        : (this._sceneCameraOptions?.autoRotate ?? this.autoRotate),
      autoRotateDelay: this.autoRotateDelay,
      autoRotateSpeed: this.parseRotationPerSecond(
        this.hasAttribute('rotation-per-second')
          ? this.getAttr('rotation-per-second')
          : (this._sceneCameraOptions?.rotationPerSecond ?? null),
      ),
      exposure: parseExposureValue(this.getAttr('exposure'), this.exposure),
      exposureMin: this.exposureMin,
      exposureMax: this.exposureMax,
      exposureSpeed: this.exposureSpeed,
      quality: this.quality,
      maxActiveLocalLights: parseMaxActiveLocalLights(
        this.getAttr('max-active-local-lights'),
      ),
      maxDpr: parseOptNumAttr(this.getAttr('max-dpr'), true) ?? undefined,
      textureAnisotropy: parseOptNumAttr(this.getAttr('texture-anisotropy'), true) ?? undefined,
      shadowIntensity: this.shadowIntensity,
      shadowSoftness: this.shadowSoftness,
      shadowMaps: this.hasAttribute('shadow-maps')
        ? this.shadowMaps
        : undefined,
      toneMapping: this.toneMapping,
      timeOfDay: this.hasAttribute('time-of-day') ? this.timeOfDay : undefined,
      mood: this.hasAttribute('mood') ? this.mood : undefined,
      sunAzimuth: this.sunAzimuth,
      daylightLamps: this.daylightLamps,
      daylightControls: this.hasAttribute('daylight-controls')
        ? (this.getAttr('daylight-controls') ?? '')
        : null,
      sky: this.sky,
      skyClouds: this.getAttr('sky-clouds'),
      iblNeutrality: this.getAttr('ibl-neutrality'),
      solarLatitude: this.solarLatitude,
      solarLongitude: this.solarLongitude,
      solarDate: this.solarDate,
      solarTz: this.solarTz,
      northYaw: this.getAttr('north-yaw'),
      fog: this.fog,
      environmentImage: this.environmentImage,
      autoplay: this.autoplay,
      animationName: this.animationName || undefined,
      variantName: this.getAttr('variant-name') || undefined,
      fieldOfView: this.clampedFieldOfView(),
      cameraFitFill:
        this.parseCameraFitFill(this.getAttr('camera-fit-fill')) ?? undefined,
      cameraTarget: this.parseCameraTarget(
        this.hasAttribute('camera-target')
          ? this.getAttr('camera-target')
          : (this._sceneCameraOptions?.cameraTarget ?? null),
      ),
      minCameraOrbit: this.parseOrbitLimit(
        this.hasAttribute('min-camera-orbit')
          ? this.getAttr('min-camera-orbit')
          : (this._sceneCameraOptions?.minCameraOrbit ?? null),
      ),
      maxCameraOrbit: this.parseOrbitLimit(
        this.hasAttribute('max-camera-orbit')
          ? this.getAttr('max-camera-orbit')
          : (this._sceneCameraOptions?.maxCameraOrbit ?? null),
      ),
      onMeshClick: (hit: HitDetail) => {
        this.fireEvent('meshclick', hit);
      },
      onRenderScale: (detail: RenderScaleDetail) => {
        this.fireEvent('render-scale', detail);
      },
      onQualityChange: (detail: QualityChangeDetail) => {
        this.fireEvent('quality-change', detail);
      },
      onPanChange: (active: boolean) => {
        const st = this.panTargetEl?.style;
        if (st) st.opacity = active ? '1' : '0';
      },
      onVariantChange: (name: string | null) => {
        this._syncingVariant = true;
        this.setAttr('variant-name', name);
        this._syncingVariant = false;
      },
      onAnimationFrame: () => {
        if (this.hasSurfaceHotspots) {
          this.updateHotspots();
        }
      },
      onCameraChange: (cam: CameraDetail) => {
        this.updateHotspots();
        for (const plugin of getRegisteredPlugins()) {
          plugin.onCameraChange?.(this.viewer!, this);
        }
        this.fireEvent('camera-change', cam);
      },
      onDeviceLost: (info?: {reason?: string; message?: string}) => {
        if (createdViewer && this.viewer === createdViewer) {
          this.handleWebGPUDeviceLost(info);
        }
      },
      onBackendFallback: (info: {from: 'webgpu'; to: 'webgl2'; reason: string}) => {
        if (this.viewer === createdViewer) {
          this.webgpuFallbackToWebGL = true;
          this.fireEvent('three-renderer-fallback', info);
        }
      },
      ...(this.webgpuFallbackToWebGL ? {antialias: false} : {}),
    };
    const customFactory = this.resolveRendererFactory();
    if (!customFactory) {
      throw new Error(
        `No web renderer registered for "${this.renderer || this.defaultRendererName}". ` +
          'Import "three-live" (or call ThreeLiveElement.registerRenderer()).',
      );
    }
    const pool = getWebGLContextBudgetManager();
    const client = this.getPoolClient();
    pool.acquire(client);
    this.evictedByPool = false;
    try {
      this.viewer = customFactory(
        this,
        this.canvas,
        viewOpts,
      ) as unknown as ThreeView;
      createdViewer = this.viewer;
      this.activeRendererFactory = customFactory;
    } catch (err) {
      pool.release(client);
      throw err;
    }

    this.viewer.setInteractive(this.getEffectiveCameraControls());
    const vExt = this.viewer as unknown as {
      setDisableZoom?: (b: boolean) => void;
      setDisablePan?: (b: boolean) => void;
      setDisableTap?: (b: boolean) => void;
      setOrbitSensitivity?: (n: number) => void;
      setInterpolationDecay?: (n: number) => void;
      setShadowMapSize?: (n: number | null) => void;
    };
    vExt.setShadowMapSize?.(parseShadowMapSize(this.getAttr('shadow-map-size')));
    const initMlsl = parseOptNumAttr(this.getAttr('max-local-shadow-lights'));
    this.viewer.setMaxLocalShadowLights?.(
      initMlsl !== null ? clampMaxLocalShadowLights(initMlsl) : null,
    );
    vExt.setDisableZoom?.(this.getEffectiveDisableZoom());
    vExt.setDisablePan?.(this.getEffectiveDisablePan());
    vExt.setDisableTap?.(this.disableTap);
    vExt.setOrbitSensitivity?.(this.orbitSensitivity);
    this.viewer.setZoomSensitivity?.(this.zoomSensitivity);
    this.viewer.setFieldOfViewLimits?.(
      this.getMinimumFieldOfView(),
      this.rawMaximumFieldOfView(),
    );
    (this.viewer as {setFramedFieldOfView?: (deg: number) => void}).setFramedFieldOfView?.(
      this.rawFieldOfView(),
    );
    this.viewer.setPanSensitivity?.(this.panSensitivity);
    this.viewer.setInputSensitivity?.(this.inputSensitivity);
    this.viewer.setTapRecenter?.(this.isModelViewerTag);
    vExt.setInterpolationDecay?.(this.interpolationDecay);
    this.viewer.setTouchAction?.(this.touchAction);
    this.viewer.cutawayEnabled = this.cutawayEnabled;
    if (this.hasAttribute('camera-lens-shift')) {
      this.viewer.setCameraLensShift?.(Number(this.getAttr('camera-lens-shift')) || 0);
    }
    if (this.cameraProjection === 'orthographic') {
      this.viewer.setCameraProjection?.('orthographic');
    }

    this.syncModelTransform();
    this.viewer.setSkyboxHeight?.(this.parseSkyboxHeight());
    if (this.skyboxImage) {
      this.viewer
        .setSkyboxImage(this.skyboxImage)
        .then(() => this.fireEvent('environment-change'))
        .catch(() => {});
    }

    const cameraOrbitStr = this.getAttr('camera-orbit');
    if (cameraOrbitStr) {
      this.applyCameraOrbit(cameraOrbitStr);
    }

    const pr5 = getElPr5(this);
    if (pr5.ec) this.viewer.setEffectComposer?.(pr5.ec as EffectComposerInterface);
    if (pr5.er) this.viewer.setExternalRenderer?.(pr5.er as RendererInterface);

    if (this.currentModel && !opts.skipModelLoad) {
      this.loadModelWithLimits(this.currentModel, this.currentModelLimits);
    }
  }

  private syncExtraModels(emitLoad: boolean): Promise<void> {
    return this.trackLoad(syncExtras(this, emitLoad));
  }

  private setupResizeObserver(): void {
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.viewer) {
          this.viewer.resize();
          this.viewer.render();
          this.updateHotspots();
        }
      });
      this.resizeObserver.observe(this);
    }
    if (
      !this.windowResizeHandler &&
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      this.windowResizeHandler = () => {
        if (this.viewer) {
          this.viewer.resize();
          this.updateHotspots();
        }
      };
      window.addEventListener('resize', this.windowResizeHandler, {passive: true});
      window.visualViewport?.addEventListener?.('resize', this.windowResizeHandler, {
        passive: true,
      });
    }
  }

  private syncLifecyclePause(): void {
    const docHidden =
      typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const paused = !this.isInViewport || docHidden;
    if (paused) this.clearOrbitKeys();
    this.viewer?.setPaused?.(paused);
  }

  private setupVisibilityListener(): void {
    if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      this.visibilityChangeHandler = () => this.syncLifecyclePause();
      document.addEventListener(
        'visibilitychange',
        this.visibilityChangeHandler,
      );
    }
    this.syncLifecyclePause();
  }

  private updatePoster(src: string | null): void {
    if (typeof document === 'undefined') return;
    if (!src) {
      if (this.posterEl) {
        this.posterEl.remove();
        this.posterEl = null;
      }
      return;
    }
    // `poster` is host-authored markup, so same-origin relative paths (e.g.
    // `/images/poster.webp`) render without `remote_content`; cross-origin
    // URLs still require it.
    if (
      !isSameOriginRelativeUrl(src) &&
      !this.checkCapability('remote_content', 'poster', {url: src})
    ) {
      return;
    }

    if (!this.posterEl) {
      this.posterEl = document.createElement('img');
      this.posterEl.className = shadowClass('poster');
      this.posterEl.setAttribute?.('part', 'default-poster');
      this.posterEl.alt = this.getAttr('alt')?.trim() || '3D Scene Preview';
      if (!this.shadowRoot && this.posterEl.style) {
        this.posterEl.style.cssText =
          'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:opacity .35s ease-out;pointer-events:none;z-index:1';
      }
      this.domMountRoot.appendChild(this.posterEl);
    }

    this.posterEl.src = src;
    if (!this.isModelLoaded || this.posterForcedVisible) {
      this.posterEl.style.opacity = '1';
    }
  }

  private hidePoster(): void {
    this.setSlotVisible('poster', false);
    if (this.posterHideTimer) {
      clearTimeout(this.posterHideTimer);
      this.posterHideTimer = null;
    }
    if (this.posterEl) {
      this.posterEl.style.opacity = '0';
      this.posterHideTimer = setTimeout(() => {
        this.posterHideTimer = null;
        if (this.isModelLoaded && !this.posterForcedVisible && this.posterEl) {
          this.posterEl.remove();
          this.posterEl = null;
        }
      }, 400);
    }
  }

  private isDesktopMac(): boolean {
    const ua =
      typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    return (
      /Macintosh/i.test(ua) &&
      !(typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1) &&
      !/Android|iPhone|iPad|iPod/i.test(ua)
    );
  }

  private syncARButtonLabel(btn: HTMLElement): void {
    const desktopMac = this.isDesktopMac();
    const label = desktopMac ? 'Quick Look (.usdz)' : 'View in AR';
    const ariaAndTitle = desktopMac
      ? 'Download .usdz preview for macOS Quick Look (live camera AR requires iOS or Android)'
      : 'View in Augmented Reality';
    if (typeof btn.setAttribute === 'function') {
      if (btn.getAttribute?.('aria-label') !== ariaAndTitle) {
        btn.setAttribute('aria-label', ariaAndTitle);
      }
      if (btn.getAttribute?.('title') !== ariaAndTitle) {
        btn.setAttribute('title', ariaAndTitle);
      }
    }
    const span =
      (btn as any)._labelSpan ||
      (typeof btn.querySelector === 'function'
        ? btn.querySelector('span')
        : null);
    if (span && span.textContent !== label) {
      span.textContent = label;
    }
  }

  private createARButton(): void {
    if (typeof document === 'undefined') return;
    if (!this.arButton) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `${BRAND_SLUG}-ar-button`;
      btn.setAttribute('part', 'default-ar-button');

      // Build SVG icon and label via DOM APIs instead of innerHTML so
      // `require-trusted-types-for 'script'` is never violated.
      const svgNs = 'http://www.w3.org/2000/svg';
      if (typeof document.createElementNS === 'function') {
        const svg = document.createElementNS(svgNs, 'svg');
        for (const [k, v] of Object.entries({
          width: '20',
          height: '20',
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        })) {
          svg.setAttribute(k, v);
        }
        svg.style.marginRight = '6px';
        const path = document.createElementNS(svgNs, 'path');
        path.setAttribute(
          'd',
          'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12',
        );
        svg.appendChild(path);
        btn.appendChild(svg);
      }
      const span = document.createElement('span');
      (btn as any)._labelSpan = span;
      btn.appendChild(span);
      this.syncARButtonLabel(btn);

      if (this.shadowRoot) {
        if (btn.style) btn.style.display = 'none';
      } else {
        btn.style.cssText =
          'position:absolute;right:16px;bottom:16px;z-index:2;align-items:center;justify-content:center;padding:8px 16px;background-color:rgba(15,23,42,.85);color:#fff;border:1px solid rgba(255,255,255,.15);border-radius:9999px;font:600 13px system-ui,-apple-system,sans-serif;cursor:pointer;backdrop-filter:blur(8px);box-shadow:0 4px 12px rgba(0,0,0,.25);transition:transform .15s,background-color .15s;display:none';

        for (const [ev, bg, sc] of [
          ['mouseenter', 'rgba(30, 41, 59, 0.95)', 'scale(1.04)'],
          ['mouseleave', 'rgba(15, 23, 42, 0.85)', 'scale(1)'],
        ] as const) {
          btn.addEventListener(ev, () => {
            btn.style.backgroundColor = bg;
            btn.style.transform = sc;
          });
        }
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.activateAR();
      });

      this.arButton = btn;
      this.domMountRoot.appendChild(btn);
    }
    this.updateARButtonVisibility();
  }

  public updateARButtonVisibility(): void {
    const showAR = this.hasAttribute('ar') && ThreeLiveElement.isARSupported();
    const customBtn =
      typeof this.querySelector === 'function'
        ? this.querySelector<HTMLElement>('[slot="ar-button"]')
        : null;

    if (customBtn) {
      if (this.arButton) {
        this.arButton.style.display = 'none';
      }
      if (!(customBtn as any).__tlARBound) {
        (customBtn as any).__tlARBound = true;
        customBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.activateAR();
        });
      }
      if (customBtn.dataset.tlOrigDisplay === undefined) {
        customBtn.dataset.tlOrigDisplay =
          customBtn.style.display === 'none' ? '' : customBtn.style.display;
      }
      customBtn.style.display = showAR
        ? customBtn.dataset.tlOrigDisplay || ''
        : 'none';
    } else if (this.arButton) {
      this.syncARButtonLabel(this.arButton);
      this.arButton.style.display = showAR
        ? 'var(--ar-button-display,flex)'
        : 'none';
    }
  }

  private applySceneViewerDefaults(viewer: SceneViewerExtra | null): void {
    const next = new Map<string, string>();
    if (viewer) {
      for (const key of SCENE_VIEWER_ATTR_KEYS) {
        if (key === 'minFieldOfView' || key === 'maxFieldOfView') continue;
        const val = viewer[key];
        if (val !== undefined) next.set(camelToKebabAttr(key), String(val));
      }
      if (viewer.exposure !== undefined) next.set('exposure', String(viewer.exposure));
      if (viewer.toneMapping !== undefined) next.set('tone-mapping', viewer.toneMapping);
      if (viewer.bloom !== undefined) next.set('bloom', String(viewer.bloom));
      if (viewer.autoplay !== undefined) next.set('autoplay', viewer.autoplay ? '' : 'false');
      if (viewer.solar) {
        if (viewer.solar.latitude !== undefined) {
          next.set('solar-latitude', String(viewer.solar.latitude));
        }
        if (viewer.solar.longitude !== undefined) {
          next.set('solar-longitude', String(viewer.solar.longitude));
        }
        if (viewer.solar.northYawDeg !== undefined) {
          next.set('north-yaw', String(viewer.solar.northYawDeg));
        }
      }
    }
    const applied = this._sceneViewerAppliedAttrs;
    if (next.size === 0 && !applied?.size) return;
    const tracked = applied ?? (this._sceneViewerAppliedAttrs = new Set<string>());
    this._applyingSceneViewerAttrs = true;
    try {
      for (const attr of Array.from(tracked)) {
        if (!next.has(attr)) {
          this.removeAttribute(attr);
          tracked.delete(attr);
        }
      }
      for (const [attr, val] of next) {
        const cur = this.getAttr(attr);
        const hostOwned =
          !tracked.has(attr) && cur !== null && cur.trim() !== '';
        if (!hostOwned) {
          if (cur !== val) this.setAttribute(attr, val);
          tracked.add(attr);
        }
      }
    } finally {
      this._applyingSceneViewerAttrs = false;
    }
  }

  private applyCameraOrbit(cameraOrbitStr: string | null): void {
    if (!this.viewer) return;
    const effective =
      cameraOrbitStr && cameraOrbitStr.trim()
        ? cameraOrbitStr
        : (this._sceneCameraOptions?.cameraOrbit ?? '');
    if (!effective.trim()) {
      // Removing `camera-orbit` (when no scene cameraOptions override exists)
      // returns orbit angles and distance to the default auto-framed view.
      this.viewer.setInitialCamera(0, 75);
      (
        this.viewer as unknown as {useDefaultDistance?: () => void}
      ).useDefaultDistance?.();
      return;
    }
    try {
      const parsed: CameraState = JSON.parse(effective);
      this.viewer.setInitialCamera(
        Number.isFinite(parsed.theta) ? parsed.theta : undefined,
        Number.isFinite(parsed.phi) ? parsed.phi : undefined,
        Number.isFinite(parsed.distance) ? parsed.distance : undefined,
        Number.isFinite(parsed.zoom) ? parsed.zoom : undefined,
      );
    } catch {
      const o = this.parseOrbitLimit(effective);
      // <model-viewer>: an `auto` angle is the default orbit (0deg / 75deg).
      const normalized = /calc\(|env\(|turn|cm|mm/i.test(effective)
        ? (normalizeCssValue(effective) ?? effective)
        : effective;
      const [a0, a1] = normalized.trim().toLowerCase().split(/\s+/);
      if (a0 === 'auto') o.theta = 0;
      if (a1 === 'auto') o.phi = 75;
      if (
        o.theta !== undefined ||
        o.phi !== undefined ||
        o.distance !== undefined ||
        o.distancePercent !== undefined ||
        /\bauto\b/i.test(effective)
      ) {
        (
          this.viewer as unknown as {
            setInitialCamera: (
              t?: number,
              p?: number,
              d?: number,
              z?: number,
              pct?: number,
            ) => void;
          }
        ).setInitialCamera(
          o.theta,
          o.phi,
          o.distance,
          undefined,
          o.distancePercent,
        );
        if (o.distanceAuto) {
          // `auto` radius = the default distance (<model-viewer>'s 105%
          // framing; a fixed 3m in absolute distance mode).
          (
            this.viewer as unknown as {useDefaultDistance?: () => void}
          ).useDefaultDistance?.();
        }
      }
    }
  }

  private panTargetEl: HTMLElement | null = null;
  private fingerEls: HTMLElement[] = [];
  /** `'automatic'` while `interact()` runs; set to the cancelling source. */
  private interactSource: string | null = null;
  private interactRafId: number | null = null;
  private interactStop: ((source: string, type: string) => void) | null = null;

  /**
   * `<model-viewer>` `interact(duration, finger0, finger1?)`: drives one or
   * two synthetic touch pointers (positions as fractions of the element size,
   * keyframed with `initialValue` / `keyframes`) for `duration` ms, then fires
   * `interact-stopped` with `{source: 'automatic'}`, or with the source that
   * cancelled it (user input, camera attribute change, or disconnect).
   */
  interact(duration: number, finger0: InteractFinger, finger1?: InteractFinger): void {
    const input = this.canvas;
    if (this.interactSource === 'automatic') {
      console.warn('interact() failed because an existing interaction is running.');
      return;
    }
    if (this.interactStop) {
      // A previous interaction was cancelled (e.g. by user input or attribute
      // change) and its cleanup rAF has not run yet: finish it synchronously
      // so two rAF loops never collide on the same pointerIds.
      this.interactStop(this.interactSource ?? 'none', 'pointercancel');
    }
    if (!input || typeof PointerEvent !== 'function') return;
    const tl = (finger1 ? [finger0, finger1] : [finger0]).map((f) => [
      fingerTimeline(f.x),
      fingerTimeline(f.y),
    ]);
    const rect = this.getBoundingClientRect?.() ?? {left: 0, top: 0, width: 0, height: 0};
    const rectLeft = (rect as {left?: number; x?: number}).left ?? (rect as {x?: number}).x ?? 0;
    const rectTop = (rect as {top?: number; y?: number}).top ?? (rect as {y?: number}).y ?? 0;
    let start = performance.now();
    let elapsed = 0;
    let t = 0;
    const send = (type: string) =>
      tl.forEach(([fx, fy], i) => {
        const x = rect.width * fx(t);
        const y = rect.height * fy(t);
        const st = this.fingerEls[i]?.style;
        if (st) {
          st.transform = `translateX(${x}px) translateY(${y}px)`;
          st.opacity = type === 'pointerdown' ? '1' : type === 'pointermove' ? st.opacity : '0';
        }
        input.dispatchEvent(
          new PointerEvent(type, {
            pointerId: i - 5678,
            pointerType: 'touch',
            clientX: x + rectLeft,
            clientY: y + rectTop,
            // Flags synthetic (non-user) input, like <model-viewer>.
            altKey: true,
          }),
        );
      });
    const onVis = () => {
      if (document.visibilityState === 'hidden') elapsed = performance.now() - start;
      else start = performance.now() - elapsed;
    };
    const stop = (source: string, type: string) => {
      if (this.interactStop !== stop) return;
      this.interactStop = null;
      if (this.interactRafId !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.interactRafId);
        } else {
          clearTimeout(this.interactRafId as unknown as ReturnType<typeof setTimeout>);
        }
        this.interactRafId = null;
      }
      this.interactSource = null;
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVis);
      }
      send(type);
      this.fireEvent('interact-stopped', {source});
    };
    const move = () => {
      this.interactRafId = null;
      if (this.interactStop !== stop) return;
      const src = this.interactSource ?? 'none';
      if (src !== 'automatic' || !input.isConnected) {
        stop(src, 'pointercancel');
        return;
      }
      t = duration > 0 ? Math.min(1, (performance.now() - start) / duration) : 1;
      send('pointermove');
      if (t < 1) {
        this.interactRafId = requestAnimationFrame(move);
      } else {
        stop(src, 'pointerup');
      }
    };
    this.interactStop = stop;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVis);
    }
    send('pointerdown');
    this.interactSource = 'automatic';
    this.interactRafId = requestAnimationFrame(move);
  }

  /**
   * Returns `model` with `orientation` / `scale` baked into a new root node
   * (for `exportScene()` and Quick Look USDZ / WebXR AR handoff; Scene Viewer
   * launches hosted `glbUrl` directly), or `model` unchanged when the transform
   * is identity or the model is not glTF data.
   */
  // tslint:disable-next-line:no-any
  private withModelTransform<T>(model: T): T {
    const t = this.modelTransform();
    // tslint:disable-next-line:no-any
    const g = (model as any)?.gltf;
    if (!t || !g || !Array.isArray(g.scenes)) return model;
    const [roll, pitch, yaw] = t.o;
    const rotation = eulerYXZToQuat(roll, pitch, yaw);
    const nodes = [...(g.nodes ?? [])];
    const scenes = g.scenes.map((sc: {nodes?: number[]}) => {
      nodes.push({name: 'model-transform', rotation, scale: t.s, children: sc.nodes ?? []});
      return {...sc, nodes: [nodes.length - 1]};
    });
    return {...model, gltf: {...g, nodes, scenes}};
  }

  /** Parsed `orientation` / `scale`, or `null` when both are identity. */
  private modelTransform(): {o: number[]; s: number[]} | null {
    const o = evaluateCssTerms(this.getAttr('orientation') ?? '');
    const sc = evaluateCssTerms(this.getAttr('scale') ?? '');
    const num = (t: CssNumber | undefined, d: number) =>
      t && Number.isFinite(t.n) ? t.n : d;
    const r = {o: [0, 1, 2].map((i) => num(o[i], 0)), s: [0, 1, 2].map((i) => num(sc[i], 1))};
    return r.o.some((x) => x) || r.s.some((x) => x !== 1) ? r : null;
  }

  /** `orientation` (roll pitch yaw, radians unless `deg`) and `scale` (x y z). */
  private syncModelTransform(): void {
    const t = this.modelTransform() ?? {o: [0, 0, 0], s: [1, 1, 1]};
    this.viewer?.setModelTransform?.(t.o, t.s);
    this.updateHotspots();
  }

  /** `skybox-height` in meters (`0` disables the grounded skybox). */
  private parseSkyboxHeight(): number {
    const t = evaluateCssTerms(this.getAttr('skybox-height') ?? '')[0];
    return t && Number.isFinite(t.n) ? t.n : 0;
  }

  private onScrollBound: (() => void) | null = null;
  private scrollRafId: number | null = null;

  /**
   * Re-applies `camera-orbit` / `camera-target` / `field-of-view` (and
   * limits) on scroll while any of them uses `env(window-scroll-y)`.
   */
  private syncScrollListener(): void {
    const needed =
      this.isConnectedEl && SCROLL_ATTRS.some((a) => usesScroll(this.getAttr(a)));
    if (needed === Boolean(this.onScrollBound) || typeof window === 'undefined') return;
    if (needed) {
      const applyScroll = () => {
        this.scrollRafId = null;
        for (const a of SCROLL_ATTRS) {
          const val = this.getAttr(a);
          if (usesScroll(val)) this.attributeChangedCallback(a, null, val);
        }
      };
      this.onScrollBound = () => {
        if (typeof requestAnimationFrame === 'function') {
          if (this.scrollRafId !== null) return;
          this.scrollRafId = requestAnimationFrame(applyScroll);
        } else {
          applyScroll();
        }
      };
      window.addEventListener('scroll', this.onScrollBound, {passive: true});
    } else {
      window.removeEventListener('scroll', this.onScrollBound!);
      this.onScrollBound = null;
      if (this.scrollRafId !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.scrollRafId);
        } else {
          clearTimeout(this.scrollRafId as unknown as ReturnType<typeof setTimeout>);
        }
        this.scrollRafId = null;
      }
    }
  }

  private parseOrbitLimit(str: string | null): {
    theta?: number;
    phi?: number;
    distance?: number;
    distancePercent?: number;
    distanceAuto?: boolean;
  } {
    if (str && /calc\(|env\(|turn|cm|mm/i.test(str)) {
      str = normalizeCssValue(str);
    }
    if (!str) return {};
    const [p0, p1, p2] = str.trim().split(/\s+/);
    const p2Lower = p2 ? p2.toLowerCase() : '';
    const isAutoDist = p2Lower === 'auto';
    const isPct = Boolean(p2 && p2.endsWith('%'));
    const rawDist = p2 && !isAutoDist ? parseFloat(p2) : NaN;
    const finiteDist = Number.isFinite(rawDist);
    return {
      theta: p0 && p0.toLowerCase() !== 'auto' ? this.parseFieldOfView(p0) : undefined,
      phi: p1 && p1.toLowerCase() !== 'auto' ? this.parseFieldOfView(p1) : undefined,
      distance: !isPct && finiteDist ? rawDist : undefined,
      // An 'auto' radius means "the default distance" (see `distanceAuto`).
      distancePercent: isAutoDist
        ? undefined
        : isPct && finiteDist
          ? rawDist
          : undefined,
      distanceAuto: isAutoDist,
    };
  }

  private parseCameraTarget(
    targetStr: string | null,
  ): [number, number, number] | undefined {
    if (targetStr && /calc\(|env\(|cm|mm/i.test(targetStr)) {
      targetStr = normalizeCssValue(targetStr);
    }
    if (!targetStr) return undefined;
    const rawParts = targetStr.trim().split(/\s+/);
    if (rawParts.length < 3) return undefined;
    if (rawParts.slice(0, 3).every((p) => p.toLowerCase() === 'auto')) {
      return undefined;
    }
    const center =
      (
        this.viewer as unknown as {
          bounds?: {center?: [number, number, number]};
        } | null
      )?.bounds?.center ?? [0, 0, 0];
    const out: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      if (rawParts[i].toLowerCase() === 'auto') {
        out[i] = center[i];
      } else {
        const n = parseFloat(rawParts[i]);
        if (!Number.isFinite(n)) return undefined;
        out[i] = n;
      }
    }
    return out;
  }

  private parseFieldOfView(fovStr: string | null): number | undefined {
    if (fovStr && /calc\(|env\(/i.test(fovStr)) {
      fovStr = normalizeCssValue(fovStr);
    }
    if (!fovStr) return undefined;
    const s = fovStr.trim().toLowerCase();
    const v = parseFloat(s);
    if (!Number.isFinite(v)) return undefined;
    if (s.endsWith('rad')) return (v * 180) / Math.PI;
    if (s.endsWith('turn')) return v * 360;
    return v;
  }

  private parseCameraFitFill(raw: string | null): number | null {
    if (!raw) return null;
    const s = raw.trim().toLowerCase();
    if (!s || s === 'auto' || s === 'none' || s === 'off' || s === 'false') {
      return null;
    }
    const isPct = s.endsWith('%');
    const numStr = isPct ? s.slice(0, -1).trim() : s;
    if (!numStr) return null;
    const v = Number(numStr);
    if (!Number.isFinite(v) || v <= 0) return null;
    const frac = isPct ? v / 100 : v;
    return Math.max(0.1, Math.min(0.98, frac));
  }

  private parseRotationPerSecond(rpsStr: string | null): number {
    // 'auto' / unset = <model-viewer>'s DEFAULT_ROTATION_SPEED (PI/32 rad/s).
    if (!rpsStr) return DEFAULT_ROTATION_SPEED;
    const s = rpsStr.trim();
    const num = parseFloat(s);
    if (isNaN(num)) return DEFAULT_ROTATION_SPEED;
    if (s.endsWith('rad')) return num;
    if (s.endsWith('%')) return (num / 100) * Math.PI * 2;
    return (num * Math.PI) / 180;
  }

  public updateHotspot(config: {
    name: string;
    position?: string;
    normal?: string;
    surface?: string;
  }): void {
    this.syncHotspotSlots();
    for (const el of findHotspotElements(this, config.name)) {
      if (config.position !== undefined) el.setAttribute('data-position', config.position);
      if (config.normal !== undefined) el.setAttribute('data-normal', config.normal);
      if (config.surface !== undefined) el.setAttribute('data-surface', config.surface);
      else el.removeAttribute?.('data-surface');
    }
    this.updateHotspots();
  }

  public updateHotspots(): void {
    this.syncHotspotSlots();
    this.ensureFocusableHotspots();
    updateHotspotsForElement(this, this.viewer);
  }

  private rejectNoScriptRunner(): Promise<never> {
    const error = new Error(
      'Script execution requires "three-live/full" or registerScriptRunner().',
    );
    this.showToast(error.message);
    this.emitError(error, 'script');
    return Promise.reject(error);
  }

  /**
   * Domain kits requested by the `kits` attribute (comma- or space-separated,
   * e.g. `kits="architecture"` or `kits="all"`), lowercased and deduplicated.
   */
  get scriptKits(): string[] {
    return getSharedRegistry().scriptHost?.scriptKits(this) ?? [];
  }

  /**
   * Loads and compiles a server-generated Three.js scene script URL directly
   * inside the mandatory sandbox (Use Case 2).
   */
  loadScriptFromSrc(src: string): Promise<ArrayBuffer | GLBData | void> {
    const host = getSharedRegistry().scriptHost;
    return host ? host.loadScriptFromSrc(this, src) : this.rejectNoScriptRunner();
  }

  /**
   * Compiles a client-modified Three.js scene script string inside the
   * mandatory sandbox (Use Case 1). Requires opting in via
   * `capabilities="scripts"` or `allow-client-scripts`.
   */
  executeScript(script: string): Promise<ArrayBuffer | GLBData | void> {
    const host = getSharedRegistry().scriptHost;
    return host ? host.executeScript(this, script) : this.rejectNoScriptRunner();
  }
}

{
  interface AttrTarget {
    getAttr(name: string): string | null;
    setAttr(name: string, val: unknown): void;
    getBoolAttr(name: string): boolean;
    setBoolAttr(name: string, val: unknown): void;
    getFloatAttr(name: string, fallback: number): number;
  }
  const proto = ThreeLiveElement.prototype as unknown;
  (proto as {__tlEl?: boolean}).__tlEl = true;
  const def = (
    prop: string,
    get: (this: AttrTarget) => unknown,
    set: (this: AttrTarget, v: unknown) => void,
  ) => Object.defineProperty(ThreeLiveElement.prototype, prop, {get, set, configurable: true});
  const kebab = (s: string) =>
    s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  for (const p of 'src cameraOrbit cameraTarget minCameraOrbit maxCameraOrbit iosSrc scriptSrc poster alt environmentImage skyboxImage animationName sky solarLatitude solarLongitude solarDate solarTz fog'.split(
    ' ',
  )) {
    const a = kebab(p);
    def(
      p,
      function (this: AttrTarget) {
        return this.getAttr(a);
      },
      function (this: AttrTarget, v: unknown) {
        this.setAttr(a, v);
      },
    );
  }
  void def(
    'selectedMeshes',
    function (this: AttrTarget) {
      return parseSelectedMeshes(this.getAttr('selected-meshes'));
    },
    function (this: AttrTarget, v: unknown) {
      this.setAttr(
        'selected-meshes',
        serializeSelectedMeshes(v as readonly unknown[] | string | null | undefined),
      );
    },
  );
  for (const p of 'cameraControls outlineSelected autoplay disableZoom disablePan disableTap withCredentials generateSchema'.split(
    ' ',
  )) {
    const a = kebab(p);
    def(
      p,
      function (this: AttrTarget) {
        return this.getBoolAttr(a);
      },
      function (this: AttrTarget, v: unknown) {
        this.setBoolAttr(a, v);
      },
    );
  }
  // Write explicit `'false'` instead of removing `auto-rotate` on `false` so
  // callers override `scene.userData.threeLive.cameraOptions.autoRotate = true`;
  // pass `null`/`undefined` to clear back to the scene default.
  def(
    'autoRotate',
    function (this: AttrTarget) {
      return this.getBoolAttr('auto-rotate');
    },
    function (this: AttrTarget, v: unknown) {
      this.setAttr('auto-rotate', v == null ? null : v ? '' : 'false');
    },
  );
  for (const [p, fb] of [
    ['exposure', 1],
    ['autoRotateDelay', 3000],
    ['shadowIntensity', 0],
    ['shadowSoftness', 0.5],
    ['bloom', 0],
    ['orbitSensitivity', 1],
    ['zoomSensitivity', 1],
    ['panSensitivity', 1],
    ['interactionPromptThreshold', 3000],
    ['interpolationDecay', 100],
  ] as const) {
    const a = kebab(p);
    def(
      p,
      function (this: AttrTarget) {
        return this.getFloatAttr(a, fb);
      },
      function (this: AttrTarget, v: unknown) {
        this.setAttr(a, v);
      },
    );
  }
  for (const [p, fb] of [
    ['exposureMin', ADAPTIVE_EXPOSURE_DEFAULT_MIN],
    ['exposureMax', ADAPTIVE_EXPOSURE_DEFAULT_MAX],
    ['exposureSpeed', ADAPTIVE_EXPOSURE_DEFAULT_SPEED],
    ['bloomThreshold', HOST_BLOOM_DEFAULT_THRESHOLD],
    ['bloomRadius', HOST_BLOOM_DEFAULT_RADIUS],
    ['skyClouds', 0],
    ['iblNeutrality', 0],
    ['northYaw', 0],
  ] as const) {
    const a = kebab(p);
    def(
      p,
      function (this: AttrTarget) {
        return parseNumericAttr(this.getAttr(a), fb);
      },
      function (this: AttrTarget, v: unknown) {
        this.setAttr(a, v);
      },
    );
  }
  for (const [p, fb] of [
    ['fieldOfView', 'auto'],
    ['minFieldOfView', 'auto'],
    ['maxFieldOfView', 'auto'],
    ['rotationPerSecond', 'auto'],
    ['arScale', 'auto'],
    ['arPlacement', 'floor'],
    ['arModes', 'webxr scene-viewer quick-look'],
    ['outlineColor', '#38bdf8'],
    ['orientation', '0 0 0'],
    ['scale', '1 1 1'],
    ['skyboxHeight', '0'],
  ] as const) {
    const a = kebab(p);
    def(
      p,
      function (this: AttrTarget) {
        return this.getAttr(a) || fb;
      },
      function (this: AttrTarget, v: unknown) {
        this.setAttr(a, v);
      },
    );
  }
}

// Auto-register plugin hook & <three-live> custom element
(() => {
const reg = getSharedRegistry();
const listeners = (reg.pluginRegisteredListeners ??= []);
if (!listeners.includes(wirePluginForElement)) {
  listeners.push(wirePluginForElement);
}
for (const existing of reg.plugins) wirePluginForElement(existing);
})();
if (
  typeof customElements !== 'undefined' &&
  !customElements.get(PRIMARY_ELEMENT_TAG)
) {
  customElements.define(PRIMARY_ELEMENT_TAG, ThreeLiveElement);
}

/**
 * Registers `ThreeLiveElement` under `<model-viewer>` (or a custom tag name)
 * when that element name is not already registered.
 */
export function defineModelViewer(tagName = MODEL_VIEWER_ELEMENT_TAG): boolean {
  return ThreeLiveElement.defineModelViewer(tagName);
}
