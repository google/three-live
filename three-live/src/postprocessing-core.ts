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
 * @fileoverview Zero-Three.js core implementation of `ThreeJsView`'s native
 * Post-Processing Controller (`bloom`, `outline`, and `outline-selected`).
 *
 * Accepts Three.js constructors & constants injected from the host viewer
 * (`PostProcessingThreeDeps`) so `three-live/postprocessing`
 * (`dist/three-live-postprocessing.min.js`) bundles ZERO copies of `three`.
 */

import type * as THREE from 'three';
import {
  HOST_BLOOM_DEFAULT_RADIUS,
  HOST_BLOOM_DEFAULT_THRESHOLD,
  parseNumericAttr,
} from './constants';
import {
  getSharedRegistry,
  type PostProcessingControllerLike,
  type WebGPUBloomMaterials,
  type WebGPUNodeShaderProvider,
  type WebGPUOutlineMaterialHandle,
} from './plugin';
import {
  type BloomTraitOptions,
  type OutlineTraitOptions,
  parseBloomTrait,
  parseOutlineTrait,
  safeHexColor,
} from './xr-trait-schema';

/** Runtime Three.js constructors & constants injected by the host viewer. */
export interface PostProcessingThreeDeps {
  readonly AddEquation: THREE.BlendingEquation;
  readonly BackSide: THREE.Side;
  readonly ClampToEdgeWrapping: THREE.Wrapping;
  readonly CustomBlending: THREE.Blending;
  // tslint:disable-next-line:no-any
  readonly FramebufferTexture: new (w: number, h: number) => any;
  // tslint:disable-next-line:no-any
  readonly InstancedMesh: new (geo: any, mat: any, count: number) => any;
  readonly LessEqualDepth: THREE.DepthModes;
  readonly LinearFilter: THREE.MagnificationTextureFilter;
  // tslint:disable-next-line:no-any
  readonly Mesh: new (geo: any, mat?: any) => any;
  readonly NoBlending: THREE.Blending;
  readonly NoColorSpace: string;
  readonly OneFactor: THREE.BlendingDstFactor;
  readonly OneMinusSrcAlphaFactor: THREE.BlendingDstFactor;
  // tslint:disable-next-line:no-any
  readonly OrthographicCamera: new (l: number, r: number, t: number, b: number, n: number, f: number) => any;
  // tslint:disable-next-line:no-any
  readonly PlaneGeometry: new (w: number, h: number) => any;
  // tslint:disable-next-line:no-any
  readonly Scene: new () => any;
  // tslint:disable-next-line:no-any
  readonly ShaderMaterial: new (params: any) => any;
  // tslint:disable-next-line:no-any
  readonly SkinnedMesh: new (geo: any, mat: any) => any;
  // tslint:disable-next-line:no-any
  readonly Vector2: new (x?: number, y?: number) => any;
  // tslint:disable-next-line:no-any
  readonly Vector4: new (x?: number, y?: number, z?: number, w?: number) => any;
  // tslint:disable-next-line:no-any
  readonly WebGLRenderTarget: new (w: number, h: number, opts?: any) => any;
  readonly HalfFloatType?: THREE.TextureDataType;
  readonly FloatType?: THREE.TextureDataType;
  readonly UnsignedByteType?: THREE.TextureDataType;
}

/** Minimal viewer shape consumed by bloom & outline resolution helpers. */
export interface PostProcessingViewerLike {
  container?: HTMLElement | null;
  // tslint:disable-next-line:no-any
  meshes?: Array<any>;
  // tslint:disable-next-line:no-any
  gltf?: {
    scene?: number;
    asset?: {extras?: {xr?: {bloom?: unknown}}};
    scenes?: Array<{extras?: {xr?: {bloom?: unknown}}}>;
  } | null;
  /** Optional per-mood bloom override set by `lighting-runtime.ts` (`null` = disable, `undefined` = inherit). */
  moodBloomOverride?: {
    readonly enabled?: boolean;
    readonly strength?: number;
    readonly threshold?: number;
    readonly radius?: number;
  } | null;
  getSelectedMeshes?: () => string[];
  /** Optional quality preset accessor (`bloom: false` disables scene/mood/mesh bloom unless host `bloom` attr is set). */
  getQualityPresetConfig?: () => {readonly bloom: boolean | null};
}

/**
 * Parses a `#rgb` or `#rrggbb` hex string into normalized `[r, g, b]` in `[0, 1]`.
 */
export function parseHexRgb(
  hex: string,
  fallback: readonly [number, number, number] = [0.22, 0.74, 0.97],
): [number, number, number] {
  const clean = safeHexColor(hex, '');
  if (!clean.startsWith('#')) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  const body = clean.slice(1);
  if (body.length === 3) {
    const r = Number('0x' + body[0] + body[0]) / 255;
    const g = Number('0x' + body[1] + body[1]) / 255;
    const b = Number('0x' + body[2] + body[2]) / 255;
    return [r, g, b];
  }
  if (body.length === 6) {
    const r = Number('0x' + body.slice(0, 2)) / 255;
    const g = Number('0x' + body.slice(2, 4)) / 255;
    const b = Number('0x' + body.slice(4, 6)) / 255;
    return [r, g, b];
  }
  return [fallback[0], fallback[1], fallback[2]];
}

/**
 * Evaluates the soft-knee threshold bloom contribution for a linear RGB sample,
 * matching the Dual-Kawase prefilter shader.
 */
export function evaluateKawaseBloom(
  rgb: readonly [number, number, number],
  strength: number,
  threshold = 0.8,
  softKnee = 0.5,
): [number, number, number] {
  const s = Number.isFinite(strength) ? Math.max(0, strength) : 0;
  if (s <= 0) return [0, 0, 0];
  const r = Math.max(0, Number(rgb[0]) || 0);
  const g = Math.max(0, Number(rgb[1]) || 0);
  const b = Math.max(0, Number(rgb[2]) || 0);
  const br = Math.max(r, g, b);
  if (br <= 1e-6) return [0, 0, 0];
  const th = Number.isFinite(threshold) ? Math.max(0, threshold) : 0.8;
  const knee = Math.max(th * Math.max(0, softKnee), 1e-4);
  const soft = Math.max(0, Math.min(2 * knee, br - th + knee));
  const softSq = (soft * soft) / (4 * knee + 1e-4);
  const contrib = Math.min(
    1,
    Math.max(0, Math.max(softSq, br - th) / Math.max(br, 1e-4)),
  );
  const factor = contrib * s;
  return [r * factor, g * factor, b * factor];
}

/**
 * Computes the clip-space XY offset `(dx, dy)` for a silhouette outline vertex
 * extruded by `thicknessPx` screen pixels at perspective depth `clipW`.
 */
export function computeOutlineClipOffset(
  clipNormalXY: readonly [number, number],
  clipW: number,
  thicknessPx: number,
  viewportSize: readonly [number, number],
): [number, number] {
  const nx = Number(clipNormalXY[0]) || 0;
  const ny = Number(clipNormalXY[1]) || 0;
  const len = Math.hypot(nx, ny);
  if (len <= 1e-5 || clipW <= 0 || thicknessPx <= 0) {
    return [0, 0];
  }
  const vw = Math.max(1, Number(viewportSize[0]) || 1);
  const vh = Math.max(1, Number(viewportSize[1]) || 1);
  const scale = Math.max(0, thicknessPx) * 2.0 * clipW;
  return [(nx / len) * (scale / vw), (ny / len) * (scale / vh)];
}

/**
 * Resolves the effective bloom configuration for `viewer`:
 * host `bloom` / `bloom-threshold` / `bloom-radius` attributes take precedence
 * (including `bloom="false" | "0" | "none"` to disable bloom globally),
 * otherwise the highest-strength bloom from `scenes[scene].extras.xr.bloom`
 * and visible mesh `userData.xr.bloom` traits wins.
 */
export function resolveViewerBloom(
  viewer: PostProcessingViewerLike,
): BloomTraitOptions | null {
  let bestTrait: BloomTraitOptions | null = null;
  let hasHostBloom = false;
  const el = viewer.container;
  if (el && typeof el.getAttribute === 'function') {
    const rawBloom = el.getAttribute('bloom');
    if (rawBloom !== null) {
      hasHostBloom = true;
      const trimmed = rawBloom.trim().toLowerCase();
      if (trimmed === 'false' || trimmed === '0' || trimmed === 'none') {
        return null;
      }
      const parsedVal =
        trimmed === '' || trimmed === 'true' ? 0.35 : Number(trimmed);
      if (!Number.isFinite(parsedVal) || parsedVal <= 0) {
        return null;
      }
      bestTrait = parseBloomTrait({
        strength: parsedVal,
        threshold: parseNumericAttr(
          el.getAttribute('bloom-threshold'),
          HOST_BLOOM_DEFAULT_THRESHOLD,
        ),
        radius: parseNumericAttr(
          el.getAttribute('bloom-radius'),
          HOST_BLOOM_DEFAULT_RADIUS,
        ),
      });
    }
  }
  if (!hasHostBloom) {
    if (viewer.getQualityPresetConfig?.()?.bloom === false) {
      return null;
    }
    const scenes = viewer.gltf?.scenes;
    const rawIdx = viewer.gltf?.scene;
    const sIdx =
      Array.isArray(scenes) &&
      typeof rawIdx === 'number' &&
      Number.isInteger(rawIdx) &&
      rawIdx >= 0 &&
      rawIdx < scenes.length
        ? rawIdx
        : 0;
    const sxr = Array.isArray(scenes) ? scenes[sIdx]?.extras?.xr : undefined;
    const hasSceneBloom =
      Boolean(sxr) &&
      typeof sxr === 'object' &&
      Object.prototype.hasOwnProperty.call(sxr, 'bloom');
    const rawSceneBloom = hasSceneBloom
      ? sxr!.bloom
      : viewer.gltf?.asset?.extras?.xr?.bloom;
    const sceneBloom = parseBloomTrait(rawSceneBloom);
    if (sceneBloom) {
      bestTrait = sceneBloom;
    }
    for (const mesh of viewer.meshes || []) {
      if ((mesh as {visible?: boolean}).visible === false) continue;
      const raw =
        mesh?.extras?.xr?.bloom ??
        (mesh as {userData?: {xr?: {bloom?: unknown}}})?.userData?.xr?.bloom;
      const trait = parseBloomTrait(raw);
      if (trait && (!bestTrait || trait.strength > bestTrait.strength)) {
        bestTrait = trait;
      }
    }
  }
  const moodOv = viewer.moodBloomOverride;
  if (moodOv !== undefined) {
    if (moodOv === null || moodOv.enabled === false) return null;
    const strength =
      typeof moodOv.strength === 'number' &&
      Number.isFinite(moodOv.strength) &&
      moodOv.strength >= 0
        ? moodOv.strength
        : (bestTrait?.strength ?? 0.35);
    if (strength <= 0) return null;
    return parseBloomTrait({
      strength,
      threshold:
        typeof moodOv.threshold === 'number' &&
        Number.isFinite(moodOv.threshold) &&
        moodOv.threshold >= 0
          ? moodOv.threshold
          : (bestTrait?.threshold ?? 0.8),
      radius:
        typeof moodOv.radius === 'number' &&
        Number.isFinite(moodOv.radius) &&
        moodOv.radius >= 0
          ? moodOv.radius
          : (bestTrait?.radius ?? 0.5),
    });
  }
  return bestTrait;
}

/**
 * Parses the host `<three-live outline="...">` attribute (e.g. `""`, `"true"`,
 * `"#ff3366"`, `"#38bdf8 4 pulse"`, `"5"`).
 */
export function parseHostOutlineAttribute(
  rawOutline: string | null,
  fallbackColor: string,
): OutlineTraitOptions | null {
  if (rawOutline == null) return null;
  const trimmed = rawOutline.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'none') {
    return null;
  }
  let color = fallbackColor;
  let thickness = 3.5;
  let pulse = false;
  if (trimmed && lower !== 'true') {
    const tokens = trimmed.split(/\s+/);
    for (const token of tokens) {
      if (token.startsWith('#')) {
        color = token;
      } else if (token.toLowerCase() === 'pulse') {
        pulse = true;
      } else {
        const num = Number(token);
        if (Number.isFinite(num) && num > 0) {
          // Metre-sized values (< 0.25) are converted by `parseOutlineTrait`.
          thickness = num;
        }
      }
    }
  }
  return parseOutlineTrait({color, thickness, pulse});
}

const HOST_OUTLINE_SKIP_TOKENS = new Set([
  'floor',
  'pedestal',
  'ground',
  'table',
  'grid',
  'pad',
]);

export function isHostOutlineStagingMesh(name: string): boolean {
  return name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((t) => HOST_OUTLINE_SKIP_TOKENS.has(t));
}

/**
 * Resolves the silhouette outline for `mesh`:
 * host `outline="false" | "0" | "none"` wins, then the node's `outline` trait,
 * then active selection (`selected-meshes` / `setSelectedMeshes`) with host
 * `outline` / `outline-selected`, then the host `outline` attribute (skipping
 * staging meshes).
 */
export function resolveMeshOutline(
  viewer: PostProcessingViewerLike,
  // tslint:disable-next-line:no-any
  mesh: any,
): OutlineTraitOptions | null {
  const el = viewer.container;
  const rawHostOutline =
    typeof el?.getAttribute === 'function' ? el.getAttribute('outline') : null;
  if (rawHostOutline != null) {
    const lower = rawHostOutline.trim().toLowerCase();
    if (lower === 'false' || lower === '0' || lower === 'none') {
      return null;
    }
  }

  const raw =
    mesh?.extras?.xr?.outline ??
    (mesh as {userData?: {xr?: {outline?: unknown}}})?.userData?.xr?.outline;
  const nodeTrait = parseOutlineTrait(raw);
  if (nodeTrait) return nodeTrait;

  const attrColor =
    (typeof el?.getAttribute === 'function' &&
      el.getAttribute('outline-color')) ||
    '#38bdf8';
  const hostTrait = parseHostOutlineAttribute(rawHostOutline, attrColor);
  const outlineSelected =
    el != null &&
    typeof el.hasAttribute === 'function' &&
    el.hasAttribute('outline-selected') &&
    el.getAttribute('outline-selected') !== 'false';

  const selectedNames = viewer.getSelectedMeshes?.() ?? [];
  if (selectedNames.length > 0) {
    if (
      !selectedNames.includes(mesh?.name) &&
      !mesh?.meshParts?.some((m: {name: string}) => selectedNames.includes(m.name))
    ) {
      return null;
    }
    if (hostTrait) return hostTrait;
    if (outlineSelected) {
      return parseOutlineTrait({color: attrColor, thickness: 3, pulse: false});
    }
    return null;
  }

  if (hostTrait) {
    const meshName = String(mesh?.name || '');
    if (isHostOutlineStagingMesh(meshName)) {
      return null;
    }
    return hostTrait;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Three.js Shaders (Inverted-Hull Silhouette Outline & Dual-Kawase Bloom)
// ---------------------------------------------------------------------------

const VS_OUTLINE = /* glsl */ `
uniform vec2 uViewportSize;
uniform float uOutlineThickness;
#include <common>
#include <skinning_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
  vec3 transformed = position;
  vec3 objectNormal = normal;
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>

  vec3 nPart = length(objectNormal) > 1e-5 ? normalize(objectNormal) : vec3(0.0);
  vec3 pPart = length(transformed) > 1e-5 ? normalize(transformed) * 0.65 : vec3(0.0);
  vec3 rawN = nPart + pPart;
  vec3 localN = length(rawN) > 1e-5 ? normalize(rawN) : vec3(0.0, 1.0, 0.0);

  #ifdef USE_INSTANCING
    mat4 mvMat = modelViewMatrix * instanceMatrix;
    vec4 mvPosition = mvMat * vec4(transformed, 1.0);
    vec3 viewN = mat3(mvMat) * localN;
  #else
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    vec3 viewN = normalMatrix * localN;
  #endif

  vec4 clipPos = projectionMatrix * mvPosition;
  float vnLen = length(viewN);
  vec3 n = vnLen > 1e-5 ? (viewN / vnLen) : vec3(0.0, 1.0, 0.0);
  vec4 clipN = projectionMatrix * vec4(n, 0.0);
  vec2 dir = length(clipN.xy) > 1e-5 ? normalize(clipN.xy) : vec2(0.0);
  vec2 pxOffset = dir * (uOutlineThickness * 2.0 / max(uViewportSize, vec2(1.0))) * clipPos.w;
  clipPos.xy += pxOffset;
  clipPos.z += 1e-4 * clipPos.w;
  gl_Position = clipPos;
  #include <clipping_planes_vertex>
}
`;

const FS_OUTLINE = /* glsl */ `
uniform vec4 uOutlineColor;
#include <clipping_planes_pars_fragment>
void main() {
  #include <clipping_planes_fragment>
  gl_FragColor = uOutlineColor;
}
`;

const VS_FULLSCREEN_QUAD = /* glsl */ `
varying vec2 vUV;
void main() {
  vUV = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FS_KAWASE_DOWN = /* glsl */ `
precision highp float;
varying vec2 vUV;
uniform sampler2D uSourceTex;
uniform vec2 uTexelSize;
uniform float uThreshold;
vec3 prefilter(vec3 c) {
  float br = max(c.r, max(c.g, c.b));
  float knee = max(uThreshold * 0.5, 1e-4);
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 1e-4);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
  return c * clamp(contrib, 0.0, 1.0);
}
void main() {
  vec2 h = uTexelSize * 0.5;
  vec3 c = prefilter(texture2D(uSourceTex, vUV).rgb) * 0.5;
  c += prefilter(texture2D(uSourceTex, vUV + vec2(-h.x, -h.y)).rgb) * 0.125;
  c += prefilter(texture2D(uSourceTex, vUV + vec2(h.x, -h.y)).rgb) * 0.125;
  c += prefilter(texture2D(uSourceTex, vUV + vec2(-h.x, h.y)).rgb) * 0.125;
  c += prefilter(texture2D(uSourceTex, vUV + vec2(h.x, h.y)).rgb) * 0.125;
  gl_FragColor = vec4(c, 1.0);
}
`;

// Writes `alpha = min(r, g, b)` with `CustomBlending` (RGB: ONE + ONE, Alpha:
// ONE + ONE_MINUS_SRC_ALPHA) so colored glow stays additive over transparent
// `<three-live>` canvases without darkening/tinting the CSS page backdrop.
const FS_KAWASE_UP = /* glsl */ `
precision highp float;
varying vec2 vUV;
uniform sampler2D uBloomTex;
uniform vec2 uTexelSize;
uniform float uRadius;
uniform float uStrength;
void main() {
  vec2 d = uTexelSize * max(0.25, uRadius * 2.5);
  vec3 sum = vec3(0.0);
  sum += texture2D(uBloomTex, vUV + vec2(-d.x * 2.0, 0.0)).rgb;
  sum += texture2D(uBloomTex, vUV + vec2(-d.x, d.y)).rgb * 2.0;
  sum += texture2D(uBloomTex, vUV + vec2(0.0, d.y * 2.0)).rgb;
  sum += texture2D(uBloomTex, vUV + vec2(d.x, d.y)).rgb * 2.0;
  sum += texture2D(uBloomTex, vUV + vec2(d.x * 2.0, 0.0)).rgb;
  sum += texture2D(uBloomTex, vUV + vec2(d.x, -d.y)).rgb * 2.0;
  sum += texture2D(uBloomTex, vUV + vec2(0.0, -d.y * 2.0)).rgb;
  sum += texture2D(uBloomTex, vUV + vec2(-d.x, -d.y)).rgb * 2.0;
  vec3 bloom = (sum / 12.0) * uStrength;
  float a = clamp(min(bloom.r, min(bloom.g, bloom.b)), 0.0, 1.0);
  gl_FragColor = vec4(bloom, a);
}
`;

const BLOOM_MIP_COUNT = 3;

interface OutlineRecord {
  obj: THREE.Mesh;
  mat: THREE.Material;
  webgpuHandle?: WebGPUOutlineMaterialHandle;
  geometry: THREE.BufferGeometry;
  isInstanced: boolean;
  isSkinned: boolean;
}

/**
 * Zero-Three.js core post-processing controller managing isolated silhouette
 * outlines and lazy Dual-Kawase bloom targets for a `ThreeJsView` instance.
 * Allocates zero GPU resources until an outline or bloom effect is active.
 */
export class ThreePostProcessingControllerCore
  implements PostProcessingControllerLike
{
  private readonly T: PostProcessingThreeDeps;
  private readonly outlineScene: THREE.Scene;
  private readonly outlineRoot: THREE.Object3D;
  private readonly outlinePool = new Map<THREE.Object3D, OutlineRecord>();
  private lastActiveOutlineCount = 0;
  private lastHasPulsingOutline = false;
  private lastActiveBloom: BloomTraitOptions | null = null;

  // Lazy Dual-Kawase bloom resources
  private quadScene: THREE.Scene | null = null;
  private quadCamera: THREE.OrthographicCamera | null = null;
  private quadGeo: THREE.PlaneGeometry | null = null;
  private quadMesh: THREE.Mesh | null = null;
  private downMat: THREE.ShaderMaterial | null = null;
  private upMat: THREE.ShaderMaterial | null = null;
  private webgpuBloomMats: WebGPUBloomMaterials | null = null;
  private bloomForWebGPU = false;
  private bloomCanvasFormat: string | null = null;
  private bloomTexType: THREE.TextureDataType | undefined = undefined;
  private bloomIsHdr = false;
  private sceneTex: THREE.FramebufferTexture | null = null;
  private bloomTargets: THREE.WebGLRenderTarget[] = [];
  private bloomWidth = 0;
  private bloomHeight = 0;

  constructor(threeDeps: PostProcessingThreeDeps) {
    this.T = threeDeps;
    this.outlineScene = new threeDeps.Scene();
    const WebGPUClippingGroup = getSharedRegistry().webgpuClippingGroupCtor;
    if (typeof WebGPUClippingGroup === 'function') {
      const cg = new WebGPUClippingGroup();
      cg.enabled = false;
      cg.clipShadows = false;
      cg.clippingPlanes = [];
      this.outlineScene.add(cg);
      this.outlineRoot = cg;
    } else {
      this.outlineRoot = this.outlineScene;
    }
  }

  /** Number of outline shells rendered in the most recent frame. */
  public get activeOutlineCount(): number {
    return this.lastActiveOutlineCount;
  }

  /** Whether any active outline in the most recent frame uses `pulse: true`. */
  public get hasPulsingOutline(): boolean {
    return this.lastHasPulsingOutline;
  }

  /** Effective bloom parameters applied in the most recent mono frame (or `null`). */
  public get activeBloom(): BloomTraitOptions | null {
    return this.lastActiveBloom;
  }

  /**
   * Syncs and renders inverted-hull silhouette outlines for all active meshes
   * into the currently bound framebuffer/viewport without touching `viewer.scene`.
   */
  public renderOutlines(
    viewer: PostProcessingViewerLike,
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    vpWidth: number,
    vpHeight: number,
    resolveSourceObject: (
      // tslint:disable-next-line:no-any
      entry: any,
    ) => THREE.Mesh | THREE.Mesh[] | undefined,
    clippingPlanes: THREE.Plane[] | null,
  ): number {
    const meshes = viewer.meshes;
    if (!meshes || meshes.length === 0) {
      this.pruneOutlines(null);
      this.lastActiveOutlineCount = 0;
      this.lastHasPulsingOutline = false;
      return 0;
    }

    const isWebGPU = Boolean(
      (renderer as {isWebGPURenderer?: boolean}).isWebGPURenderer,
    );
    const webgpuProvider: WebGPUNodeShaderProvider | undefined = isWebGPU
      ? getSharedRegistry().webgpuNodeShaderProvider
      : undefined;
    if (isWebGPU && !webgpuProvider) {
      this.pruneOutlines(null);
      this.lastActiveOutlineCount = 0;
      this.lastHasPulsingOutline = false;
      return 0;
    }

    const T = this.T;
    const nowSec =
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) *
      0.001;
    const ow = Math.max(1, vpWidth);
    const oh = Math.max(1, vpHeight);
    let seen: Set<THREE.Object3D> | null = null;
    let activeCount = 0;
    let anyPulsing = false;

    const sources: Array<[THREE.Mesh, OutlineTraitOptions]> = [];
    for (const entry of meshes) {
      if (!entry || entry.visible === false) continue;
      const trait = resolveMeshOutline(viewer, entry);
      const src = trait && resolveSourceObject(entry);
      if (!trait || !src) continue;
      for (const obj of Array.isArray(src) ? src : [src]) sources.push([obj, trait]);
    }

    for (const [srcObj, trait] of sources) {
      if (!srcObj.visible || !srcObj.geometry) continue;

      if (!seen) seen = new Set<THREE.Object3D>();
      seen.add(srcObj);
      activeCount++;

      const isInstanced = Boolean(
        (srcObj as THREE.InstancedMesh).isInstancedMesh,
      );
      const isSkinned = Boolean((srcObj as THREE.SkinnedMesh).isSkinnedMesh);

      let rec = this.outlinePool.get(srcObj);
      if (
        rec &&
        (rec.geometry !== srcObj.geometry ||
          rec.isInstanced !== isInstanced ||
          rec.isSkinned !== isSkinned ||
          Boolean(rec.webgpuHandle) !== isWebGPU)
      ) {
        this.disposeOutlineRecord(rec);
        this.outlinePool.delete(srcObj);
        rec = undefined;
      }

      if (!rec) {
        let mat: THREE.Material;
        let webgpuHandle: WebGPUOutlineMaterialHandle | undefined;
        if (webgpuProvider) {
          webgpuHandle = webgpuProvider.createOutlineMaterial(
            ow,
            oh,
            trait.thickness,
          );
          mat = webgpuHandle.material as THREE.Material;
        } else {
          mat = new T.ShaderMaterial({
            vertexShader: VS_OUTLINE,
            fragmentShader: FS_OUTLINE,
            uniforms: {
              uViewportSize: {value: new T.Vector2(ow, oh)},
              uOutlineThickness: {value: trait.thickness},
              uOutlineColor: {value: new T.Vector4(0.22, 0.74, 0.97, 1)},
            },
            side: T.BackSide,
            depthTest: true,
            depthWrite: false,
            depthFunc: T.LessEqualDepth,
            transparent: false,
            clipping: true,
          });
        }

        let obj: THREE.Mesh;
        if (isInstanced) {
          const srcInst = srcObj as THREE.InstancedMesh;
          const inst = new T.InstancedMesh(
            srcObj.geometry,
            mat,
            Math.max(1, srcInst.count),
          );
          inst.instanceMatrix = srcInst.instanceMatrix;
          inst.count = srcInst.count;
          obj = inst;
        } else if (isSkinned) {
          const srcSkinned = srcObj as THREE.SkinnedMesh;
          const skinned = new T.SkinnedMesh(srcObj.geometry, mat);
          if (srcSkinned.skeleton) {
            skinned.bind(srcSkinned.skeleton, srcSkinned.bindMatrix);
          }
          obj = skinned;
        } else {
          obj = new T.Mesh(srcObj.geometry, mat);
        }
        obj.matrixAutoUpdate = false;
        obj.frustumCulled = false;
        this.outlineRoot.add(obj);
        rec = {
          obj,
          mat,
          webgpuHandle,
          geometry: srcObj.geometry,
          isInstanced,
          isSkinned,
        };
        this.outlinePool.set(srcObj, rec);
      }

      if (isInstanced) {
        const srcInst = srcObj as THREE.InstancedMesh;
        const dstInst = rec.obj as THREE.InstancedMesh;
        dstInst.instanceMatrix = srcInst.instanceMatrix;
        dstInst.count = srcInst.count;
      } else if (isSkinned) {
        const srcSkinned = srcObj as THREE.SkinnedMesh;
        const dstSkinned = rec.obj as THREE.SkinnedMesh;
        if (srcSkinned.skeleton && dstSkinned.skeleton !== srcSkinned.skeleton) {
          dstSkinned.bind(srcSkinned.skeleton, srcSkinned.bindMatrix);
        }
      }

      const [r, g, b] = parseHexRgb(trait.color);
      if (trait.pulse) anyPulsing = true;
      const pulseScale = trait.pulse
        ? 0.8 + 0.25 * Math.sin(nowSec * 4.0)
        : 1.0;
      if (rec.webgpuHandle) {
        rec.webgpuHandle.setParams(
          ow,
          oh,
          trait.thickness * pulseScale,
          r,
          g,
          b,
        );
      } else {
        const shaderMat = rec.mat as THREE.ShaderMaterial;
        (shaderMat.uniforms['uViewportSize'].value as THREE.Vector2).set(ow, oh);
        shaderMat.uniforms['uOutlineThickness'].value =
          trait.thickness * pulseScale;
        (shaderMat.uniforms['uOutlineColor'].value as THREE.Vector4).set(
          r,
          g,
          b,
          1.0,
        );
      }
      rec.mat.clippingPlanes = clippingPlanes;

      rec.obj.matrix.copy(srcObj.matrixWorld);
      rec.obj.matrixWorld.copy(srcObj.matrixWorld);
      rec.obj.visible = true;
    }

    this.pruneOutlines(seen);
    this.lastActiveOutlineCount = activeCount;
    this.lastHasPulsingOutline = anyPulsing;
    if (activeCount === 0) return 0;

    const clipGroup = this.outlineRoot as THREE.Object3D & {
      isClippingGroup?: boolean;
      enabled?: boolean;
      clippingPlanes?: THREE.Plane[];
    };
    if (clipGroup.isClippingGroup) {
      const hasPlanes = Boolean(clippingPlanes && clippingPlanes.length > 0);
      clipGroup.enabled = hasPlanes;
      clipGroup.clippingPlanes = hasPlanes ? clippingPlanes! : [];
    }

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.render(this.outlineScene, camera);
    } finally {
      renderer.autoClear = prevAutoClear;
    }
    return activeCount;
  }

  /**
   * Executes the Dual-Kawase 3-mip bloom post-pass onto the default
   * framebuffer when active in mono non-XR mode.
   */
  public renderBloom(
    viewer: PostProcessingViewerLike,
    renderer: THREE.WebGLRenderer,
    width: number,
    height: number,
    bypass: boolean,
  ): BloomTraitOptions | null {
    if (bypass) {
      this.lastActiveBloom = null;
      return null;
    }
    const bloom = resolveViewerBloom(viewer);
    if (!bloom || bloom.strength <= 0) {
      this.lastActiveBloom = null;
      return null;
    }
    this.lastActiveBloom = bloom;

    if (
      typeof renderer.copyFramebufferToTexture !== 'function' ||
      typeof renderer.setRenderTarget !== 'function'
    ) {
      return bloom;
    }

    const isWebGPU = Boolean(
      (renderer as {isWebGPURenderer?: boolean}).isWebGPURenderer,
    );
    const webgpuProvider: WebGPUNodeShaderProvider | undefined = isWebGPU
      ? getSharedRegistry().webgpuNodeShaderProvider
      : undefined;
    if (isWebGPU && !webgpuProvider) {
      return bloom;
    }

    const w = Math.floor(width);
    const h = Math.floor(height);
    if (w < 2 || h < 2) return bloom;

    const wgRenderer = renderer as unknown as {
      isWebGPURenderer?: boolean;
      needsFrameBufferTarget?: boolean;
      _outputBufferType?: THREE.TextureDataType;
      _getFrameBufferTarget?: () => {
        texture?: {type?: THREE.TextureDataType};
      } | null;
      backend?: {
        isWebGPUBackend?: boolean;
        utils?: {
          getPreferredCanvasFormat?: () => string;
          getTextureFormatGPU?: (tex: unknown) => string;
        };
      };
    };
    const wgBackend = wgRenderer.backend;
    let sceneTexFormat: string | null = null;
    let sceneTexType: THREE.TextureDataType | undefined = undefined;
    let isHdrTarget = false;
    if (isWebGPU && wgBackend?.isWebGPUBackend) {
      if (wgRenderer.needsFrameBufferTarget) {
        // When tone mapping or colorSpace conversion is enabled on Three.js
        // WebGPURenderer, `copyFramebufferToTexture()` copies from the
        // internal linear HDR `frameBufferTarget` (default `rgba16float`), NOT
        // the `bgra8unorm` swapchain. Match its format & type so WebGPU's
        // `copyTextureToTexture` check (`sourceGPU.format === destinationGPU.format`)
        // succeeds.
        const fbt =
          typeof wgRenderer._getFrameBufferTarget === 'function'
            ? wgRenderer._getFrameBufferTarget()
            : null;
        sceneTexType =
          fbt?.texture?.type ??
          wgRenderer._outputBufferType ??
          this.T.HalfFloatType;
        const fbtGpuFmt =
          fbt?.texture &&
          typeof wgBackend.utils?.getTextureFormatGPU === 'function'
            ? wgBackend.utils.getTextureFormatGPU(fbt.texture)
            : undefined;
        if (typeof fbtGpuFmt === 'string' && fbtGpuFmt) {
          sceneTexFormat = fbtGpuFmt;
        } else if (
          this.T.FloatType !== undefined &&
          sceneTexType === this.T.FloatType
        ) {
          sceneTexFormat = 'rgba32float';
        } else if (
          this.T.UnsignedByteType !== undefined &&
          sceneTexType === this.T.UnsignedByteType
        ) {
          sceneTexFormat = 'rgba8unorm';
        } else {
          sceneTexFormat = 'rgba16float';
        }
        isHdrTarget =
          sceneTexFormat === 'rgba16float' || sceneTexFormat === 'rgba32float';
      } else if (
        typeof wgBackend.utils?.getPreferredCanvasFormat === 'function'
      ) {
        sceneTexFormat = wgBackend.utils.getPreferredCanvasFormat();
        sceneTexType = this.T.UnsignedByteType;
        isHdrTarget = false;
      }
    }

    this.ensureBloomResources(
      w,
      h,
      webgpuProvider,
      sceneTexFormat,
      sceneTexType,
      isHdrTarget,
    );
    if (
      !this.quadScene ||
      !this.quadCamera ||
      !this.quadMesh ||
      (!this.webgpuBloomMats && (!this.downMat || !this.upMat)) ||
      !this.sceneTex ||
      this.bloomTargets.length !== BLOOM_MIP_COUNT
    ) {
      return bloom;
    }

    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;

    try {
      renderer.setRenderTarget(null);
      renderer.setScissorTest?.(false);
      // Copy current default framebuffer (PBR + outlines + splats) into sceneTex
      renderer.copyFramebufferToTexture(this.sceneTex);

      renderer.autoClear = false;

      if (this.webgpuBloomMats) {
        // Linear HDR `frameBufferTarget` (`rgba16float`/`rgba32float`) preserves
        // intensities > 1.0 so authored HDR thresholds apply directly. On 8-bit
        // LDR swapchains (`[0..1]`), clamp below 1.0 so bright highlights still
        // bloom visibly.
        const prefilterThreshold = this.bloomIsHdr
          ? bloom.threshold
          : Math.min(bloom.threshold, 0.85);
        let srcW = w;
        let srcH = h;
        for (let i = 0; i < BLOOM_MIP_COUNT; i++) {
          const dst = this.bloomTargets[i];
          this.webgpuBloomMats.setDownParams(
            i,
            1.0 / srcW,
            1.0 / srcH,
            i === 0 ? prefilterThreshold : 0.0,
          );
          this.quadMesh.material = this.webgpuBloomMats.downMats[i] as THREE.Material;
          renderer.setRenderTarget(dst);
          renderer.render(this.quadScene, this.quadCamera);
          srcW = dst.width;
          srcH = dst.height;
        }

        // Upsample pyramid: mip2 -> mip1 (pass 0), mip1 -> mip0 (pass 1)
        for (let i = BLOOM_MIP_COUNT - 1, passIdx = 0; i >= 1; i--, passIdx++) {
          const src = this.bloomTargets[i];
          const dst = this.bloomTargets[i - 1];
          this.webgpuBloomMats.setUpParams(
            passIdx,
            1.0 / src.width,
            1.0 / src.height,
            bloom.radius,
            0.85,
          );
          this.quadMesh.material = this.webgpuBloomMats.upMats[passIdx] as THREE.Material;
          renderer.setRenderTarget(dst);
          renderer.render(this.quadScene, this.quadCamera);
        }

        // Final upsample + transparent-safe premultiplied additive composite (pass 2)
        const topMip = this.bloomTargets[0];
        this.webgpuBloomMats.setUpParams(
          2,
          1.0 / topMip.width,
          1.0 / topMip.height,
          bloom.radius,
          bloom.strength,
        );
        this.quadMesh.material = this.webgpuBloomMats.upMats[2] as THREE.Material;
        renderer.setRenderTarget(null);
        renderer.render(this.quadScene, this.quadCamera);
      } else if (this.downMat && this.upMat) {
        // Downsample pyramid: sceneTex -> mip0 (soft-knee threshold) -> mip1 -> mip2
        this.quadMesh.material = this.downMat;

        const ldrThreshold = Math.min(bloom.threshold, 0.85);
        let srcTex: THREE.Texture = this.sceneTex;
        let srcW = w;
        let srcH = h;
        for (let i = 0; i < BLOOM_MIP_COUNT; i++) {
          const dst = this.bloomTargets[i];
          this.downMat.uniforms['uSourceTex'].value = srcTex;
          (this.downMat.uniforms['uTexelSize'].value as THREE.Vector2).set(
            1.0 / srcW,
            1.0 / srcH,
          );
          this.downMat.uniforms['uThreshold'].value =
            i === 0 ? ldrThreshold : 0.0;
          renderer.setRenderTarget(dst);
          renderer.render(this.quadScene, this.quadCamera);
          srcTex = dst.texture;
          srcW = dst.width;
          srcH = dst.height;
        }

        // Upsample pyramid: mip2 -> mip1 -> mip0 (additive into higher-res mips)
        this.quadMesh.material = this.upMat;
        this.upMat.uniforms['uRadius'].value = bloom.radius;

        for (let i = BLOOM_MIP_COUNT - 1; i >= 1; i--) {
          const src = this.bloomTargets[i];
          const dst = this.bloomTargets[i - 1];
          this.upMat.uniforms['uBloomTex'].value = src.texture;
          (this.upMat.uniforms['uTexelSize'].value as THREE.Vector2).set(
            1.0 / src.width,
            1.0 / src.height,
          );
          this.upMat.uniforms['uStrength'].value = 0.85;
          renderer.setRenderTarget(dst);
          renderer.render(this.quadScene, this.quadCamera);
        }

        // Final upsample + transparent-safe premultiplied additive composite onto screen
        const topMip = this.bloomTargets[0];
        this.upMat.uniforms['uBloomTex'].value = topMip.texture;
        (this.upMat.uniforms['uTexelSize'].value as THREE.Vector2).set(
          1.0 / topMip.width,
          1.0 / topMip.height,
        );
        this.upMat.uniforms['uStrength'].value = bloom.strength;
        renderer.setRenderTarget(null);
        renderer.render(this.quadScene, this.quadCamera);
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
    }

    return bloom;
  }

  /** Releases scene-bound outline shells (called from `ThreeJsView.clearScene`). */
  public clearScene(): void {
    this.pruneOutlines(null);
    this.lastActiveOutlineCount = 0;
    this.lastHasPulsingOutline = false;
  }

  /** Disposes all GPU targets, textures, geometries, and shader materials. */
  public dispose(): void {
    this.clearScene();
    this.lastActiveBloom = null;
    this.disposeBloomTargets();
    this.quadGeo?.dispose();
    this.quadGeo = null;
    this.downMat?.dispose();
    this.downMat = null;
    this.upMat?.dispose();
    this.upMat = null;
    this.quadMesh = null;
    this.quadScene = null;
    this.quadCamera = null;
  }

  private pruneOutlines(seen: Set<THREE.Object3D> | null): void {
    for (const [srcObj, rec] of this.outlinePool.entries()) {
      if (!seen || !seen.has(srcObj)) {
        this.disposeOutlineRecord(rec);
        this.outlinePool.delete(srcObj);
      }
    }
  }

  private disposeOutlineRecord(rec: OutlineRecord): void {
    this.outlineRoot.remove(rec.obj);
    rec.obj.removeFromParent?.();
    rec.mat.dispose();
    // Geometry is owned by the source mesh; do not dispose it here.
  }

  private disposeBloomTargets(): void {
    this.webgpuBloomMats?.dispose();
    this.webgpuBloomMats = null;
    this.sceneTex?.dispose();
    this.sceneTex = null;
    for (const rt of this.bloomTargets) {
      rt.dispose();
    }
    this.bloomTargets = [];
    this.bloomWidth = 0;
    this.bloomHeight = 0;
    this.bloomForWebGPU = false;
    this.bloomCanvasFormat = null;
    this.bloomTexType = undefined;
    this.bloomIsHdr = false;
  }

  private ensureBloomResources(
    w: number,
    h: number,
    webgpuProvider?: WebGPUNodeShaderProvider,
    canvasFormat: string | null = null,
    sceneTexType?: THREE.TextureDataType,
    isHdrTarget = false,
  ): void {
    const T = this.T;
    const wantWebGPU = Boolean(webgpuProvider);
    if (!this.quadScene) {
      this.quadScene = new T.Scene();
      this.quadCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this.quadGeo = new T.PlaneGeometry(2, 2);
      this.quadMesh = new T.Mesh(this.quadGeo);
      this.quadMesh!.frustumCulled = false;
      this.quadScene!.add(this.quadMesh!);
    }

    if (!wantWebGPU && (!this.downMat || !this.upMat)) {
      this.downMat = new T.ShaderMaterial({
        vertexShader: VS_FULLSCREEN_QUAD,
        fragmentShader: FS_KAWASE_DOWN,
        uniforms: {
          uSourceTex: {value: null},
          uTexelSize: {value: new T.Vector2(1 / w, 1 / h)},
          uThreshold: {value: HOST_BLOOM_DEFAULT_THRESHOLD},
        },
        depthTest: false,
        depthWrite: false,
        blending: T.NoBlending,
      });
      this.upMat = new T.ShaderMaterial({
        vertexShader: VS_FULLSCREEN_QUAD,
        fragmentShader: FS_KAWASE_UP,
        uniforms: {
          uBloomTex: {value: null},
          uTexelSize: {value: new T.Vector2(1 / w, 1 / h)},
          uRadius: {value: HOST_BLOOM_DEFAULT_RADIUS},
          uStrength: {value: 0.35},
        },
        depthTest: false,
        depthWrite: false,
        transparent: true,
        blending: T.CustomBlending,
        blendEquation: T.AddEquation,
        blendSrc: T.OneFactor,
        blendDst: T.OneFactor,
        blendEquationAlpha: T.AddEquation,
        blendSrcAlpha: T.OneFactor,
        blendDstAlpha: T.OneMinusSrcAlphaFactor,
      });
    }

    if (
      this.sceneTex &&
      this.bloomTargets.length === BLOOM_MIP_COUNT &&
      this.bloomWidth === w &&
      this.bloomHeight === h &&
      this.bloomForWebGPU === wantWebGPU &&
      this.bloomCanvasFormat === canvasFormat &&
      this.bloomTexType === sceneTexType &&
      this.bloomIsHdr === isHdrTarget
    ) {
      return;
    }

    this.disposeBloomTargets();
    this.bloomForWebGPU = wantWebGPU;
    this.bloomCanvasFormat = canvasFormat;
    this.bloomTexType = sceneTexType;
    this.bloomIsHdr = isHdrTarget;

    const sceneTex = new T.FramebufferTexture(w, h);
    if (sceneTexType !== undefined) {
      sceneTex.type = sceneTexType;
    }
    if (canvasFormat) {
      // Match the active WebGPU framebuffer format (`rgba16float` when
      // `needsFrameBufferTarget` is active for tone mapping/colorSpace, or the
      // swapchain format like `bgra8unorm` when rendering directly to canvas).
      (sceneTex as {internalFormat?: string}).internalFormat = canvasFormat;
    }
    sceneTex.minFilter = T.LinearFilter;
    sceneTex.magFilter = T.LinearFilter;
    sceneTex.wrapS = T.ClampToEdgeWrapping;
    sceneTex.wrapT = T.ClampToEdgeWrapping;
    sceneTex.colorSpace = T.NoColorSpace as THREE.ColorSpace;
    this.sceneTex = sceneTex;

    const mipOpts: Record<string, unknown> = {
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
      wrapS: T.ClampToEdgeWrapping,
      wrapT: T.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    };
    if (isHdrTarget && T.HalfFloatType !== undefined) {
      mipOpts['type'] = T.HalfFloatType;
    }

    let mipW = w;
    let mipH = h;
    for (let i = 0; i < BLOOM_MIP_COUNT; i++) {
      mipW = Math.max(1, mipW >> 1);
      mipH = Math.max(1, mipH >> 1);
      const rt = new T.WebGLRenderTarget(mipW, mipH, mipOpts);
      rt.texture.colorSpace = T.NoColorSpace as THREE.ColorSpace;
      this.bloomTargets.push(rt);
    }

    if (webgpuProvider) {
      this.webgpuBloomMats = webgpuProvider.createBloomMaterials(
        this.sceneTex!,
        this.bloomTargets.map((rt) => rt.texture),
        w,
        h,
      );
      if (this.quadMesh) {
        this.quadMesh.material = this.webgpuBloomMats.downMats[0] as THREE.Material;
      }
    } else if (this.quadMesh && this.downMat) {
      this.quadMesh.material = this.downMat;
    }

    this.bloomWidth = w;
    this.bloomHeight = h;
  }
}
