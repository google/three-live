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
 * @fileoverview Opt-in real-time off-axis planar reflection mirrors
 * (`userData.xr.planarMirror = { resolution, roughness, maxDistance }`).
 *
 * - Zero cost (no render targets allocated, no per-frame work) when a scene
 *   contains no `planarMirror` meshes.
 * - Uses Householder planar reflection + Eric Lengyel oblique near-plane
 *   clipping with MSAA offscreen `WebGLRenderTarget` (bounded by a 64 MB VRAM
 *   budget across the scene) and automatic PMREM fallback when out of range
 *   (`distance > maxDistance`), back-facing, orthographic, stereo WebXR, or
 *   on unsupported render paths (e.g. WebGPURenderer raw-GLSL fallback).
 */

import {
  type Camera,
  Color,
  FrontSide,
  HalfFloatType,
  LinearFilter,
  type Material,
  Matrix4,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  type Scene,
  ShaderMaterial,
  type Side,
  UnsignedByteType,
  Vector3,
  WebGLRenderTarget,
} from 'three';
const THREE = {
  Color,
  FrontSide,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  PerspectiveCamera,
  ShaderMaterial,
  UnsignedByteType,
  Vector3,
  WebGLRenderTarget,
};
import type {PlanarMirrorOptions} from './xr-trait-schema';

const HEX_COLOR_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
export const MAX_PLANAR_MIRRORS_PER_SCENE = 8;
/** Total aggregate VRAM ceiling across all offscreen mirror targets (64 MB). */
const MAX_PLANAR_MIRROR_VRAM_BYTES = 64 * 1024 * 1024;

function clampMirrorNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return n < lo ? lo : n > hi ? hi : n;
}

/**
 * Lightweight self-contained parser for `userData.xr.planarMirror` so the lean
 * viewer bundle (`three-live-viewer.bundler.mjs`) does not pull in all of
 * `xr-trait-schema.ts`. Clamps and defaults match `parsePlanarMirror` exactly.
 */
function parsePlanarMirrorConfig(raw: unknown): PlanarMirrorOptions | null {
  if (!raw) return null;
  if (raw === true) {
    return {
      resolution: 512,
      roughness: 0.04,
      maxDistance: 8.0,
      normal: [0, 0, 1],
      tint: '#ffffff',
      samples: 4,
      clipBias: 0.003,
    };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.enabled === false) return null;
  let normal: [number, number, number] = [0, 0, 1];
  if (
    Array.isArray(r.normal) &&
    r.normal.length >= 3 &&
    typeof r.normal[0] === 'number' &&
    typeof r.normal[1] === 'number' &&
    typeof r.normal[2] === 'number' &&
    Number.isFinite(r.normal[0]) &&
    Number.isFinite(r.normal[1]) &&
    Number.isFinite(r.normal[2])
  ) {
    const len = Math.hypot(r.normal[0], r.normal[1], r.normal[2]);
    if (len > 1e-6) {
      normal = [r.normal[0] / len, r.normal[1] / len, r.normal[2] / len];
    }
  }
  const rawTint =
    typeof r.tint === 'string' && r.tint.length <= 16 ? r.tint.trim() : '';
  const tintMatch = rawTint ? HEX_COLOR_RE.exec(rawTint) : null;
  const tint = tintMatch ? `#${tintMatch[1]!.toLowerCase()}` : '#ffffff';
  return {
    resolution: Math.round(clampMirrorNum(r.resolution, 64, 2048, 512)),
    roughness: clampMirrorNum(r.roughness, 0, 1, 0.04),
    maxDistance: clampMirrorNum(r.maxDistance, 0.5, 100, 8.0),
    normal,
    tint,
    samples: Math.round(clampMirrorNum(r.samples, 0, 8, 4)),
    clipBias: clampMirrorNum(r.clipBias, 0, 0.1, 0.003),
  };
}

function isEffectivelyVisible(obj: Object3D): boolean {
  let cur: Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

/**
 * Computes world-space outward normal via the cofactor/adjugate of the upper
 * 3x3 of `matrixWorld`, which stays non-zero even when the mirror mesh has
 * zero thickness (`scale.z = 0`).
 */
function transformNormalCofactor(
  matrixWorld: Matrix4,
  localNormal: Vector3,
  out: Vector3,
): Vector3 {
  const e = matrixWorld.elements;
  const c0x = e[0]!, c0y = e[1]!, c0z = e[2]!;
  const c1x = e[4]!, c1y = e[5]!, c1z = e[6]!;
  const c2x = e[8]!, c2y = e[9]!, c2z = e[10]!;

  // Cofactor columns: k0 = c1 x c2, k1 = c2 x c0, k2 = c0 x c1
  const k0x = c1y * c2z - c1z * c2y;
  const k0y = c1z * c2x - c1x * c2z;
  const k0z = c1x * c2y - c1y * c2x;

  const k1x = c2y * c0z - c2z * c0y;
  const k1y = c2z * c0x - c2x * c0z;
  const k1z = c2x * c0y - c2y * c0x;

  const k2x = c0y * c1z - c0z * c1y;
  const k2y = c0z * c1x - c0x * c1z;
  const k2z = c0x * c1y - c0y * c1x;

  const det = c0x * k0x + c0y * k0y + c0z * k0z;
  const sign = det < 0 ? -1 : 1;

  out.set(
    (k0x * localNormal.x + k1x * localNormal.y + k2x * localNormal.z) * sign,
    (k0y * localNormal.x + k1y * localNormal.y + k2y * localNormal.z) * sign,
    (k0z * localNormal.x + k1z * localNormal.y + k2z * localNormal.z) * sign,
  );
  const len = out.length();
  if (Number.isFinite(len) && len > 1e-8) {
    out.divideScalar(len);
  } else {
    out.set(0, 0, 0);
  }
  return out;
}

export type PlanarMirrorFallbackReason =
  | 'hidden'
  | 'xr-stereo'
  | 'back-facing'
  | 'out-of-range'
  | 'degenerate';

export interface PlanarMirrorGateResult {
  readonly active: boolean;
  readonly distance: number;
  readonly signedDistance: number;
  readonly reflectionWeight: number;
  readonly fallbackReason?: PlanarMirrorFallbackReason;
}

export interface ReflectedCameraPose {
  readonly position: [number, number, number];
  readonly target: [number, number, number];
  readonly up: [number, number, number];
}

/**
 * Builds the 4x4 column-major Householder reflection matrix across the plane
 * `(planePoint, planeNormal)`. Satisfies `R * R = I` and `det(R) = -1`.
 */
export function buildPlanarReflectionMatrix(
  planePoint: readonly [number, number, number],
  planeNormal: readonly [number, number, number],
): Float32Array {
  const len = Math.hypot(planeNormal[0], planeNormal[1], planeNormal[2]);
  const nx = Number.isFinite(len) && len > 1e-8 ? planeNormal[0] / len : 0;
  const ny = Number.isFinite(len) && len > 1e-8 ? planeNormal[1] / len : 0;
  const nz = Number.isFinite(len) && len > 1e-8 ? planeNormal[2] / len : 1;
  const d = -(nx * planePoint[0] + ny * planePoint[1] + nz * planePoint[2]);

  // Column-major 4x4: M = I - 2 * [n; 0] * [n^T, d]
  const out = new Float32Array(16);
  out[0] = 1 - 2 * nx * nx;
  out[1] = -2 * ny * nx;
  out[2] = -2 * nz * nx;
  out[3] = 0;

  out[4] = -2 * nx * ny;
  out[5] = 1 - 2 * ny * ny;
  out[6] = -2 * nz * ny;
  out[7] = 0;

  out[8] = -2 * nx * nz;
  out[9] = -2 * ny * nz;
  out[10] = 1 - 2 * nz * nz;
  out[11] = 0;

  out[12] = -2 * nx * d;
  out[13] = -2 * ny * d;
  out[14] = -2 * nz * d;
  out[15] = 1;
  return out;
}

/**
 * Computes the reflected virtual camera position, look-at target, and up vector
 * across `(planePoint, planeNormal)` while preserving a standard right-handed
 * camera frame (no front-face culling inversion required).
 */
export function computeReflectedCameraTransform(
  cameraPos: readonly [number, number, number],
  cameraForward: readonly [number, number, number],
  cameraUp: readonly [number, number, number],
  planePoint: readonly [number, number, number],
  planeNormal: readonly [number, number, number],
): ReflectedCameraPose {
  const len = Math.hypot(planeNormal[0], planeNormal[1], planeNormal[2]);
  const nx = Number.isFinite(len) && len > 1e-8 ? planeNormal[0] / len : 0;
  const ny = Number.isFinite(len) && len > 1e-8 ? planeNormal[1] / len : 0;
  const nz = Number.isFinite(len) && len > 1e-8 ? planeNormal[2] / len : 1;

  const reflectPoint = (
    p: readonly [number, number, number],
  ): [number, number, number] => {
    const dist =
      (p[0] - planePoint[0]) * nx +
      (p[1] - planePoint[1]) * ny +
      (p[2] - planePoint[2]) * nz;
    return [p[0] - 2 * dist * nx, p[1] - 2 * dist * ny, p[2] - 2 * dist * nz];
  };
  const reflectDir = (
    v: readonly [number, number, number],
  ): [number, number, number] => {
    const dot = v[0] * nx + v[1] * ny + v[2] * nz;
    return [v[0] - 2 * dot * nx, v[1] - 2 * dot * ny, v[2] - 2 * dot * nz];
  };

  const pos = reflectPoint(cameraPos);
  const lookPt: [number, number, number] = [
    cameraPos[0] + cameraForward[0],
    cameraPos[1] + cameraForward[1],
    cameraPos[2] + cameraForward[2],
  ];
  const target = reflectPoint(lookPt);
  const up = reflectDir(cameraUp);
  return {position: pos, target, up};
}

/**
 * Applies Eric Lengyel's oblique near-plane clipping modification to a
 * column-major perspective projection matrix so geometry behind the mirror
 * plane is clipped cleanly in the reflected pass.
 *
 * Supports both OpenGL/WebGL NDC Z `[-1, 1]` (`depthZeroToOne = false`) and
 * WebGPU/Metal/Vulkan NDC Z `[0, 1]` (`depthZeroToOne = true`).
 */
export function applyObliqueClipPlane(
  projElements: ArrayLike<number>,
  viewElements: ArrayLike<number>,
  planePoint: readonly [number, number, number],
  planeNormal: readonly [number, number, number],
  clipBias = 0.003,
  depthZeroToOne = false,
): Float32Array {
  const out = new Float32Array(16);
  for (let i = 0; i < 16; i++) out[i] = projElements[i]!;

  const len = Math.hypot(planeNormal[0], planeNormal[1], planeNormal[2]);
  if (!Number.isFinite(len) || len <= 1e-8) return out;
  const nx = planeNormal[0] / len;
  const ny = planeNormal[1] / len;
  const nz = planeNormal[2] / len;

  // Transform plane point and normal into virtual camera view space (rigid orthonormal view).
  const px = planePoint[0];
  const py = planePoint[1];
  const pz = planePoint[2];
  const vpx =
    viewElements[0]! * px +
    viewElements[4]! * py +
    viewElements[8]! * pz +
    viewElements[12]!;
  const vpy =
    viewElements[1]! * px +
    viewElements[5]! * py +
    viewElements[9]! * pz +
    viewElements[13]!;
  const vpz =
    viewElements[2]! * px +
    viewElements[6]! * py +
    viewElements[10]! * pz +
    viewElements[14]!;

  let vnx = viewElements[0]! * nx + viewElements[4]! * ny + viewElements[8]! * nz;
  let vny = viewElements[1]! * nx + viewElements[5]! * ny + viewElements[9]! * nz;
  let vnz = viewElements[2]! * nx + viewElements[6]! * ny + viewElements[10]! * nz;
  const vnl = Math.hypot(vnx, vny, vnz);
  if (!Number.isFinite(vnl) || vnl <= 1e-8) return out;
  vnx /= vnl;
  vny /= vnl;
  vnz /= vnl;

  // Orient plane normal away from the virtual eye (cw <= 0), then shift by +clipBias
  // into the visible half-space to avoid backing z-fighting.
  const vdRaw = -(vnx * vpx + vny * vpy + vnz * vpz);
  const cx = vdRaw > 0 ? -vnx : vnx;
  const cy = vdRaw > 0 ? -vny : vny;
  const cz = vdRaw > 0 ? -vnz : vnz;
  const cw = (vdRaw > 0 ? -vdRaw : vdRaw) - Math.max(0, clipBias);

  const m0 = out[0]!;
  const m5 = out[5]!;
  const m10 = out[10]!;
  const m14 = out[14]!;
  if (
    !Number.isFinite(m0) ||
    !Number.isFinite(m5) ||
    !Number.isFinite(m10) ||
    !Number.isFinite(m14) ||
    Math.abs(m0) < 1e-8 ||
    Math.abs(m5) < 1e-8 ||
    Math.abs(m14) < 1e-8
  ) {
    return out;
  }

  const sgn = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const qx = (sgn(cx) + out[8]!) / m0;
  const qy = (sgn(cy) + out[9]!) / m5;
  const qz = -1;
  const qw = (1 + m10) / m14;

  const dotCQ = cx * qx + cy * qy + cz * qz + cw * qw;
  // Require strictly positive dotCQ: when dotCQ <= 0 the far corner lies behind the
  // mirror plane, and dividing by a negative dotCQ would invert the visible/clipped sides.
  if (!Number.isFinite(dotCQ) || dotCQ <= 1e-5) {
    return out;
  }

  const scale = (depthZeroToOne ? 1.0 : 2.0) / dotCQ;
  out[2] = cx * scale;
  out[6] = cy * scale;
  out[10] = depthZeroToOne ? cz * scale : cz * scale + 1.0;
  out[14] = cw * scale;
  return out;
}

/**
 * Evaluates whether a planar mirror should render a live off-axis reflection
 * pass or gracefully fall back to the scene's PMREM environment map.
 */
export function evaluatePlanarMirrorGate(
  cameraPos: readonly [number, number, number],
  mirrorCenter: readonly [number, number, number],
  mirrorNormal: readonly [number, number, number],
  options: PlanarMirrorOptions,
  visible: boolean,
  isStereoXR: boolean,
): PlanarMirrorGateResult {
  if (!visible) {
    return {
      active: false,
      distance: Infinity,
      signedDistance: 0,
      reflectionWeight: 0,
      fallbackReason: 'hidden',
    };
  }
  if (isStereoXR) {
    return {
      active: false,
      distance: 0,
      signedDistance: 0,
      reflectionWeight: 0,
      fallbackReason: 'xr-stereo',
    };
  }
  const nLen = Math.hypot(mirrorNormal[0], mirrorNormal[1], mirrorNormal[2]);
  if (!Number.isFinite(nLen) || nLen < 1e-6) {
    return {
      active: false,
      distance: Infinity,
      signedDistance: 0,
      reflectionWeight: 0,
      fallbackReason: 'degenerate',
    };
  }
  const nx = mirrorNormal[0] / nLen;
  const ny = mirrorNormal[1] / nLen;
  const nz = mirrorNormal[2] / nLen;
  const dx = cameraPos[0] - mirrorCenter[0];
  const dy = cameraPos[1] - mirrorCenter[1];
  const dz = cameraPos[2] - mirrorCenter[2];
  const signedDistance = dx * nx + dy * ny + dz * nz;
  const distance = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(signedDistance) || !Number.isFinite(distance)) {
    return {
      active: false,
      distance: Infinity,
      signedDistance: 0,
      reflectionWeight: 0,
      fallbackReason: 'degenerate',
    };
  }
  if (signedDistance <= 0.005) {
    return {
      active: false,
      distance,
      signedDistance,
      reflectionWeight: 0,
      fallbackReason: 'back-facing',
    };
  }
  if (distance > options.maxDistance) {
    return {
      active: false,
      distance,
      signedDistance,
      reflectionWeight: 0,
      fallbackReason: 'out-of-range',
    };
  }
  // Smooth fade over the outer 15% of maxDistance + roughness attenuation.
  const fadeStart = options.maxDistance * 0.85;
  const distFade =
    distance <= fadeStart
      ? 1.0
      : Math.max(
          0,
          1 - (distance - fadeStart) / Math.max(1e-4, options.maxDistance - fadeStart),
        );
  const roughnessAtten = Math.max(0.05, 1 - options.roughness * 0.85);
  return {
    active: true,
    distance,
    signedDistance,
    reflectionWeight: Math.max(0, Math.min(1, distFade * roughnessAtten)),
  };
}

interface MirrorRecord {
  readonly mesh: Mesh;
  readonly options: PlanarMirrorOptions;
  readonly originalMaterial: Material | Material[];
  readonly localNormal: Vector3;
  readonly tintColor: Color;
  readonly fallbackColor: Color;
  readonly side: Side;
  renderTarget: WebGLRenderTarget | null;
  mirrorMaterial: ShaderMaterial | null;
  textureMatrix: Matrix4;
  usingMirrorMat: boolean;
  vramBytes: number;
}

const BIAS_MATRIX = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0,
);

const MIRROR_VERT_SHADER = /* glsl */ `
uniform mat4 uTextureMatrix;
varying vec4 vMirrorUv;
varying vec3 vWorldPos;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vMirrorUv = uTextureMatrix * worldPos;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const MIRROR_FRAG_SHADER = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec3 uTint;
uniform vec3 uFallbackColor;
uniform vec3 uWorldNormal;
uniform float uRoughness;
uniform float uDistFade;
uniform float uTexelSize;
varying vec4 vMirrorUv;
varying vec3 vWorldPos;
void main() {
  vec3 finalCol;
  if (vMirrorUv.w <= 1e-5) {
    finalCol = uFallbackColor;
  } else {
    vec2 uv = vMirrorUv.xy / vMirrorUv.w;
    vec3 refl = texture2D(tDiffuse, clamp(uv, 0.001, 0.999)).rgb;
    if (uRoughness > 0.02) {
      float r = uRoughness * uTexelSize * 6.0;
      vec3 blur = refl * 0.4;
      blur += texture2D(tDiffuse, clamp(uv + vec2( r,  r), 0.001, 0.999)).rgb * 0.15;
      blur += texture2D(tDiffuse, clamp(uv + vec2(-r,  r), 0.001, 0.999)).rgb * 0.15;
      blur += texture2D(tDiffuse, clamp(uv + vec2( r, -r), 0.001, 0.999)).rgb * 0.15;
      blur += texture2D(tDiffuse, clamp(uv + vec2(-r, -r), 0.001, 0.999)).rgb * 0.15;
      refl = mix(refl, blur, clamp(uRoughness * 1.4, 0.0, 1.0));
    }
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float ndotv = max(dot(normalize(uWorldNormal), viewDir), 0.0);
    float fresnel = mix(0.88, 1.0, pow(1.0 - ndotv, 5.0));
    float specAtten = mix(1.0, 0.85, uRoughness);
    vec3 litRefl = refl * uTint * fresnel * specAtten;
    finalCol = mix(uFallbackColor, litRefl, clamp(uDistFade, 0.0, 1.0));
  }
  gl_FragColor = vec4(finalCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Manages opt-in off-axis planar reflection mirrors for `ThreeJsView`.
 * Completely dormant (zero GPU allocations, zero work) unless at least one
 * loaded mesh carries `userData.xr.planarMirror`.
 */
export class PlanarMirrorController {
  private mirrors: MirrorRecord[] = [];
  private _lastActiveCount = 0;
  private allocatedVramBytes = 0;
  private readonly virtualCamera = new THREE.PerspectiveCamera();
  private readonly tmpWorldPos = new THREE.Vector3();
  private readonly tmpWorldNormal = new THREE.Vector3();
  private readonly tmpCamPos = new THREE.Vector3();
  private readonly tmpCamFwd = new THREE.Vector3();
  private readonly tmpCamUp = new THREE.Vector3();
  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();

  public get count(): number {
    return this.mirrors.length;
  }

  public get isDormant(): boolean {
    return this.mirrors.length === 0;
  }

  public get lastActiveCount(): number {
    return this._lastActiveCount;
  }

  /**
   * Discovers meshes carrying `userData.xr.planarMirror` (or glTF
   * `nodes[].extras.xr.planarMirror` / `ANDROID_xr_scenecore.planarMirror`) in
   * `root`.
   */
  public collectFromScene(
    root: Object3D,
    // tslint:disable-next-line:no-any Optional parsed glTF JSON for name fallback.
    gltf?: any,
  ): number {
    this.dispose();
    const gltfMirrorsByName = new Map<string, PlanarMirrorOptions>();
    const rawNodes = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
    for (const rn of rawNodes) {
      if (!rn || typeof rn.name !== 'string' || !rn.name) continue;
      const rawPm =
        rn.extras?.xr?.planarMirror ??
        rn.extensions?.ANDROID_xr_scenecore?.planarMirror;
      const pm = parsePlanarMirrorConfig(rawPm);
      if (pm) gltfMirrorsByName.set(rn.name, pm);
    }

    root.traverse((obj) => {
      if (this.mirrors.length >= MAX_PLANAR_MIRRORS_PER_SCENE) return;
      const mesh = obj as Mesh & {isInstancedMesh?: boolean};
      if (!mesh.isMesh || mesh.isInstancedMesh || !mesh.material) return;

      // Respect explicit opt-out on mesh or immediate parent Group before name fallback.
      let opts: PlanarMirrorOptions | null = null;
      const meshRaw = mesh.userData?.xr?.planarMirror;
      const parentRaw = mesh.parent?.userData?.xr?.planarMirror;
      if (meshRaw !== undefined) {
        opts = parsePlanarMirrorConfig(meshRaw);
      } else if (parentRaw !== undefined) {
        opts = parsePlanarMirrorConfig(parentRaw);
      } else if (mesh.name) {
        opts = gltfMirrorsByName.get(mesh.name) ?? null;
      }
      if (!opts) return;

      const singleMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const fallbackColor = new THREE.Color(0.75, 0.78, 0.82);
      const matColor = (singleMat as {color?: Color} | undefined)?.color;
      if (matColor && typeof matColor.r === 'number') {
        fallbackColor.copy(matColor).multiplyScalar(0.75);
      }
      const side: Side = singleMat?.side ?? THREE.FrontSide;

      this.mirrors.push({
        mesh,
        options: opts,
        originalMaterial: mesh.material,
        localNormal: new THREE.Vector3(
          opts.normal[0],
          opts.normal[1],
          opts.normal[2],
        ).normalize(),
        tintColor: new THREE.Color(opts.tint),
        fallbackColor,
        side,
        renderTarget: null,
        mirrorMaterial: null,
        textureMatrix: new THREE.Matrix4(),
        usingMirrorMat: false,
        vramBytes: 0,
      });
    });
    return this.mirrors.length;
  }

  private ensureMirrorResources(
    rec: MirrorRecord,
    // tslint:disable-next-line:no-any Three WebGLRenderer or WebGPURenderer.
    renderer: any,
  ): boolean {
    if (rec.renderTarget && rec.mirrorMaterial) return true;
    // WebGPURenderer cannot compile raw GLSL ShaderMaterial; fall back cleanly to PMREM envMap.
    if (renderer?.isWebGPURenderer) return false;
    const isWebGL2 = Boolean(renderer?.capabilities?.isWebGL2);
    const hasHalfFloatRender =
      isWebGL2 &&
      Boolean(
        renderer?.extensions?.has?.('EXT_color_buffer_half_float') ||
          renderer?.extensions?.has?.('EXT_color_buffer_float'),
      );
    const maxRb = Number(renderer?.capabilities?.maxRenderbufferSize);
    let res = rec.options.resolution;
    if (Number.isFinite(maxRb) && maxRb >= 64) {
      res = Math.min(res, Math.floor(maxRb));
    }
    let samples = isWebGL2 ? rec.options.samples : 0;
    if (res > 1024 && samples > 4) samples = 4;

    const bpp = hasHalfFloatRender ? 8 : 4;
    const estimateBytes = (r: number, s: number) =>
      r * r * (bpp + Math.max(1, s) * (bpp + 4));

    let est = estimateBytes(res, samples);
    while (this.allocatedVramBytes + est > MAX_PLANAR_MIRROR_VRAM_BYTES && res > 128) {
      if (samples > 0) {
        samples = 0;
      } else {
        res = Math.max(128, Math.floor(res / 2));
      }
      est = estimateBytes(res, samples);
    }
    if (this.allocatedVramBytes + est > MAX_PLANAR_MIRROR_VRAM_BYTES) {
      return false;
    }

    try {
      rec.renderTarget = new THREE.WebGLRenderTarget(res, res, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        type: hasHalfFloatRender ? THREE.HalfFloatType : THREE.UnsignedByteType,
        samples,
      });
      rec.mirrorMaterial = new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: {value: rec.renderTarget.texture},
          uTextureMatrix: {value: rec.textureMatrix},
          uTint: {value: rec.tintColor},
          uFallbackColor: {value: rec.fallbackColor},
          uWorldNormal: {value: new THREE.Vector3(0, 0, 1)},
          uRoughness: {value: rec.options.roughness},
          uDistFade: {value: 1.0},
          uTexelSize: {value: 1.0 / res},
        },
        vertexShader: MIRROR_VERT_SHADER,
        fragmentShader: MIRROR_FRAG_SHADER,
        side: rec.side,
      });
      rec.vramBytes = est;
      this.allocatedVramBytes += est;
      return true;
    } catch {
      rec.renderTarget?.dispose();
      rec.renderTarget = null;
      rec.mirrorMaterial?.dispose();
      rec.mirrorMaterial = null;
      rec.vramBytes = 0;
      return false;
    }
  }

  private restoreAllOriginalMaterials(): void {
    for (const rec of this.mirrors) {
      if (rec.usingMirrorMat) {
        rec.mesh.material = rec.originalMaterial;
        rec.usingMirrorMat = false;
      }
    }
  }

  /**
   * Renders off-axis reflection passes for active in-range front-facing mirrors
   * and switches out-of-range/back-facing/orthographic/stereo mirrors back to
   * their original PMREM material. Returns immediately in O(1) when no mirrors
   * exist.
   */
  public render(
    // tslint:disable-next-line:no-any Three WebGLRenderer / WebGPURenderer.
    renderer: any,
    scene: Scene,
    camera: Camera,
    isStereoXR = false,
    depthZeroToOne = false,
  ): number {
    this._lastActiveCount = 0;
    if (this.mirrors.length === 0) return 0;
    if (
      !renderer ||
      typeof renderer.setRenderTarget !== 'function' ||
      typeof renderer.render !== 'function'
    ) {
      return 0;
    }

    // Orthographic cameras cannot use perspective oblique clipping; fall back cleanly to PMREM.
    const perspCam = camera as PerspectiveCamera;
    if (!perspCam.isPerspectiveCamera) {
      this.restoreAllOriginalMaterials();
      return 0;
    }

    perspCam.updateMatrixWorld();
    this.tmpCamPos.setFromMatrixPosition(perspCam.matrixWorld);
    this.tmpCamFwd.set(0, 0, -1).transformDirection(perspCam.matrixWorld).normalize();
    this.tmpCamUp.set(0, 1, 0).transformDirection(perspCam.matrixWorld).normalize();
    const camPosArr: [number, number, number] = [
      this.tmpCamPos.x,
      this.tmpCamPos.y,
      this.tmpCamPos.z,
    ];
    const camFwdArr: [number, number, number] = [
      this.tmpCamFwd.x,
      this.tmpCamFwd.y,
      this.tmpCamFwd.z,
    ];
    const camUpArr: [number, number, number] = [
      this.tmpCamUp.x,
      this.tmpCamUp.y,
      this.tmpCamUp.z,
    ];

    const prevRt = renderer.getRenderTarget?.() ?? null;
    const prevXrEnabled = renderer.xr?.enabled;
    const prevShadowAuto = renderer.shadowMap?.autoUpdate;

    // Save visibility of all mirrors so we never recursively reflect mirrors into each other.
    const savedVis = this.mirrors.map((m) => m.mesh.visible);
    const effectiveVis = this.mirrors.map((m) => isEffectivelyVisible(m.mesh));
    let touchedRenderer = false;

    try {
      for (let i = 0; i < this.mirrors.length; i++) {
        const rec = this.mirrors[i]!;
        rec.mesh.updateWorldMatrix(true, false);
        this.tmpWorldPos.setFromMatrixPosition(rec.mesh.matrixWorld);
        transformNormalCofactor(rec.mesh.matrixWorld, rec.localNormal, this.tmpWorldNormal);

        const mirrorPosArr: [number, number, number] = [
          this.tmpWorldPos.x,
          this.tmpWorldPos.y,
          this.tmpWorldPos.z,
        ];
        const mirrorNormArr: [number, number, number] = [
          this.tmpWorldNormal.x,
          this.tmpWorldNormal.y,
          this.tmpWorldNormal.z,
        ];

        const gate = evaluatePlanarMirrorGate(
          camPosArr,
          mirrorPosArr,
          mirrorNormArr,
          rec.options,
          effectiveVis[i]!,
          isStereoXR,
        );

        if (!gate.active || !this.ensureMirrorResources(rec, renderer)) {
          if (rec.usingMirrorMat) {
            rec.mesh.material = rec.originalMaterial;
            rec.usingMirrorMat = false;
          }
          continue;
        }

        const pose = computeReflectedCameraTransform(
          camPosArr,
          camFwdArr,
          camUpArr,
          mirrorPosArr,
          mirrorNormArr,
        );

        this.virtualCamera.fov = perspCam.fov;
        this.virtualCamera.aspect = perspCam.aspect;
        this.virtualCamera.near = perspCam.near;
        this.virtualCamera.far = perspCam.far;
        this.virtualCamera.zoom = perspCam.zoom;
        this.virtualCamera.layers.mask = perspCam.layers.mask;
        this.virtualCamera.position.set(
          pose.position[0],
          pose.position[1],
          pose.position[2],
        );
        this.tmpUp.set(pose.up[0], pose.up[1], pose.up[2]);
        this.virtualCamera.up.copy(this.tmpUp);
        this.tmpTarget.set(pose.target[0], pose.target[1], pose.target[2]);
        this.virtualCamera.lookAt(this.tmpTarget);
        this.virtualCamera.updateMatrixWorld(true);
        this.virtualCamera.updateProjectionMatrix();

        const oblique = applyObliqueClipPlane(
          this.virtualCamera.projectionMatrix.elements,
          this.virtualCamera.matrixWorldInverse.elements,
          mirrorPosArr,
          mirrorNormArr,
          rec.options.clipBias,
          depthZeroToOne,
        );
        this.virtualCamera.projectionMatrix.fromArray(oblique);
        this.virtualCamera.projectionMatrixInverse
          .copy(this.virtualCamera.projectionMatrix)
          .invert();

        // Projected reflection UV matrix: Bias * P_virtual * V_virtual
        rec.textureMatrix
          .copy(BIAS_MATRIX)
          .multiply(this.virtualCamera.projectionMatrix)
          .multiply(this.virtualCamera.matrixWorldInverse);

        // Hide all planar mirrors during reflection render pass.
        touchedRenderer = true;
        for (const m of this.mirrors) m.mesh.visible = false;
        if (renderer.xr) renderer.xr.enabled = false;
        if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;

        renderer.setRenderTarget(rec.renderTarget);
        renderer.clear?.();
        renderer.render(scene, this.virtualCamera);

        for (let k = 0; k < this.mirrors.length; k++) {
          this.mirrors[k]!.mesh.visible = savedVis[k]!;
        }

        const fadeStart = rec.options.maxDistance * 0.85;
        const distFade =
          gate.distance <= fadeStart
            ? 1.0
            : Math.max(
                0,
                1 -
                  (gate.distance - fadeStart) /
                    Math.max(1e-4, rec.options.maxDistance - fadeStart),
              );

        const mat = rec.mirrorMaterial!;
        mat.uniforms.uDistFade.value = distFade;
        mat.uniforms.uRoughness.value = rec.options.roughness;
        mat.uniforms.uWorldNormal.value.copy(this.tmpWorldNormal);
        if (!rec.usingMirrorMat) {
          rec.mesh.material = mat;
          rec.usingMirrorMat = true;
        }
        this._lastActiveCount++;
      }
    } finally {
      if (touchedRenderer) {
        for (let k = 0; k < this.mirrors.length; k++) {
          this.mirrors[k]!.mesh.visible = savedVis[k]!;
        }
        if (renderer.xr && prevXrEnabled !== undefined) {
          renderer.xr.enabled = prevXrEnabled;
        }
        if (renderer.shadowMap && prevShadowAuto !== undefined) {
          renderer.shadowMap.autoUpdate = prevShadowAuto;
        }
        renderer.setRenderTarget(prevRt);
      }
    }
    return this._lastActiveCount;
  }

  public dispose(): void {
    this._lastActiveCount = 0;
    this.allocatedVramBytes = 0;
    for (const rec of this.mirrors) {
      if (rec.usingMirrorMat) {
        rec.mesh.material = rec.originalMaterial;
        rec.usingMirrorMat = false;
      }
      rec.renderTarget?.dispose();
      rec.renderTarget = null;
      rec.mirrorMaterial?.dispose();
      rec.mirrorMaterial = null;
      rec.vramBytes = 0;
    }
    this.mirrors = [];
  }
}
