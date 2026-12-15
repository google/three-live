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
 * (`userData.xr.planarMirror = { resolution, roughness, maxDistance, maxBounces, dirtyThreshold, anisotropy }`).
 *
 * - Zero cost (no render targets allocated, no per-frame work) when a scene
 *   contains no `planarMirror` meshes.
 * - Uses Kooima mirror-quad off-axis frustum projection (exact near plane on
 *   the mirror quad + `clipBias`, full render-target utilization, zero culling
 *   inversion) with automatic fallback to Householder reflection + Eric Lengyel
 *   oblique near-plane clipping for non-planar/degenerate meshes.
 * - Allocates mipmapped + anisotropic MSAA offscreen `WebGLRenderTarget`s on
 *   WebGL2 (bounded by a 64 MB aggregate VRAM budget across the scene), skips
 *   redundant passes via an eye-translation dirty cache (`dirtyThreshold`),
 *   swaps sibling mirrors to their PMREM fallback material during Pass 1
 *   (never hiding siblings to a black hole), and optionally executes a
 *   depth-separated Pass 2 ping-pong reflection when `maxBounces: 2`.
 */

import type {
  Camera,
  Color,
  Material,
  Matrix4,
  Mesh,
  Object3D,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  Side,
  Vector3,
  WebGLRenderTarget,
} from 'three';

/** Runtime Three.js constructors & constants injected by the host viewer. */
export interface PlanarMirrorThreeDeps {
  // tslint:disable-next-line:no-any
  readonly Color: new (...args: any[]) => Color;
  readonly FrontSide: Side;
  readonly HalfFloatType: number;
  readonly LinearFilter: number;
  readonly LinearMipmapLinearFilter: number;
  readonly Matrix4: new () => Matrix4;
  readonly PerspectiveCamera: new () => PerspectiveCamera;
  // tslint:disable-next-line:no-any
  readonly ShaderMaterial: new (params: any) => ShaderMaterial;
  readonly UnsignedByteType: number;
  readonly Vector3: new (x?: number, y?: number, z?: number) => Vector3;
  // tslint:disable-next-line:no-any
  readonly WebGLRenderTarget: new (w: number, h: number, opts?: any) => WebGLRenderTarget;
}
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
      maxBounces: 1,
      dirtyThreshold: 0.002,
      anisotropy: 4,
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
    maxBounces: Math.round(clampMirrorNum(r.maxBounces, 1, 2, 1)) === 2 ? 2 : 1,
    dirtyThreshold: clampMirrorNum(r.dirtyThreshold, 0, 0.5, 0.002),
    anisotropy: Math.round(clampMirrorNum(r.anisotropy, 1, 16, 4)),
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

/** World-space front-face corners of a planar mirror quad (`cross(pb - pa, pc - pa)` faces outward). */
export interface KooimaMirrorQuad {
  readonly pa: [number, number, number];
  readonly pb: [number, number, number];
  readonly pc: [number, number, number];
}

/** Off-axis Kooima virtual camera matrices and frustum distances for a mirror quad. */
export interface KooimaMirrorCameraResult {
  readonly eye: [number, number, number];
  readonly viewMatrix: Float32Array;
  readonly projectionMatrix: Float32Array;
  readonly textureMatrix: Float32Array;
  readonly near: number;
  readonly far: number;
  readonly distanceToPlane: number;
}

function mulMat4ColMajor(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!;
    const b1 = b[col * 4 + 1]!;
    const b2 = b[col * 4 + 2]!;
    const b3 = b[col * 4 + 3]!;
    out[col * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
  return out;
}

/**
 * Computes a Kooima generalized off-axis perspective camera for a planar mirror
 * quad defined by world-space front-face corners `(pa, pb, pc)` where
 * `normalize((pb - pa) x (pc - pa))` is the outward mirror normal `N`.
 *
 * The virtual eye sits at the reflection of `eyePos` across the mirror plane
 * looking through the quad along `+N`. Its right-handed basis `(vr, vu, vn)`
 * preserves standard front-face winding (no culling inversion), places the
 * hardware near clip plane directly on the mirror plane (+ `clipBias`) with
 * full depth precision, and utilizes 100% of the offscreen render target across
 * the mirror quad.
 *
 * Supports both OpenGL/WebGL NDC Z `[-1, 1]` (`depthZeroToOne = false`) and
 * WebGPU/Metal/Vulkan NDC Z `[0, 1]` (`depthZeroToOne = true`).
 */
export function computeKooimaMirrorCamera(
  eyePos: readonly [number, number, number],
  pa: readonly [number, number, number],
  pb: readonly [number, number, number],
  pc: readonly [number, number, number],
  clipBias = 0.003,
  far = 100,
  depthZeroToOne = false,
): KooimaMirrorCameraResult | null {
  const ux = pb[0] - pa[0];
  const uy = pb[1] - pa[1];
  const uz = pb[2] - pa[2];
  const vx = pc[0] - pa[0];
  const vy = pc[1] - pa[1];
  const vz = pc[2] - pa[2];

  // Outward mirror normal N = normalize(u x v)
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const nLen = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(nLen) || nLen < 1e-8) return null;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  // Signed distance from real eye to mirror plane along +N
  const d = (eyePos[0] - pa[0]) * nx + (eyePos[1] - pa[1]) * ny + (eyePos[2] - pa[2]) * nz;
  if (!Number.isFinite(d) || d <= 1e-4) return null;

  // Reflected virtual eye behind the mirror plane
  const pex = eyePos[0] - 2 * d * nx;
  const pey = eyePos[1] - 2 * d * ny;
  const pez = eyePos[2] - 2 * d * nz;

  // Right-handed orthonormal virtual camera frame looking along +N (-vn = +N)
  // vu = normalize(v - dot(v, N) * N), vn = -N, vr = normalize(vu x vn)
  const vDotN = vx * nx + vy * ny + vz * nz;
  let vux = vx - vDotN * nx;
  let vuy = vy - vDotN * ny;
  let vuz = vz - vDotN * nz;
  const vuLen = Math.hypot(vux, vuy, vuz);
  if (!Number.isFinite(vuLen) || vuLen < 1e-8) return null;
  vux /= vuLen;
  vuy /= vuLen;
  vuz /= vuLen;

  const vnx = -nx;
  const vny = -ny;
  const vnz = -nz;

  let vrx = vuy * vnz - vuz * vny;
  let vry = vuz * vnx - vux * vnz;
  let vrz = vux * vny - vuy * vnx;
  const vrLen = Math.hypot(vrx, vry, vrz);
  if (!Number.isFinite(vrLen) || vrLen < 1e-8) return null;
  vrx /= vrLen;
  vry /= vrLen;
  vrz /= vrLen;

  // 4 quad corners relative to virtual eye pe
  const pdx = pb[0] + pc[0] - pa[0];
  const pdy = pb[1] + pc[1] - pa[1];
  const pdz = pb[2] + pc[2] - pa[2];

  const corners: Array<[number, number, number]> = [
    [pa[0] - pex, pa[1] - pey, pa[2] - pez],
    [pb[0] - pex, pb[1] - pey, pb[2] - pez],
    [pc[0] - pex, pc[1] - pey, pc[2] - pez],
    [pdx - pex, pdy - pey, pdz - pez],
  ];

  const near = Math.max(0.01, d + Math.max(0, Number.isFinite(clipBias) ? clipBias : 0));
  const effFar = Number.isFinite(far) && far > near + 0.05 ? far : near + 50.0;
  const scale = near / d;

  let minR = Infinity;
  let maxR = -Infinity;
  let minU = Infinity;
  let maxU = -Infinity;
  for (const c of corners) {
    const cr = c[0] * vrx + c[1] * vry + c[2] * vrz;
    const cu = c[0] * vux + c[1] * vuy + c[2] * vuz;
    if (cr < minR) minR = cr;
    if (cr > maxR) maxR = cr;
    if (cu < minU) minU = cu;
    if (cu > maxU) maxU = cu;
  }

  const l = minR * scale;
  const r = maxR * scale;
  const b = minU * scale;
  const t = maxU * scale;
  if (!(r - l > 1e-6) || !(t - b > 1e-6)) return null;

  // Column-major view matrix (world -> virtual camera)
  const viewMatrix = new Float32Array([
    vrx,
    vux,
    vnx,
    0,
    vry,
    vuy,
    vny,
    0,
    vrz,
    vuz,
    vnz,
    0,
    -(vrx * pex + vry * pey + vrz * pez),
    -(vux * pex + vuy * pey + vuz * pez),
    -(vnx * pex + vny * pey + vnz * pez),
    1,
  ]);

  // Column-major off-axis perspective frustum
  const invRL = 1 / (r - l);
  const invTB = 1 / (t - b);
  const invFN = 1 / (effFar - near);
  const projectionMatrix = new Float32Array(16);
  projectionMatrix[0] = 2 * near * invRL;
  projectionMatrix[5] = 2 * near * invTB;
  projectionMatrix[8] = (r + l) * invRL;
  projectionMatrix[9] = (t + b) * invTB;
  projectionMatrix[10] = depthZeroToOne
    ? -effFar * invFN
    : -(effFar + near) * invFN;
  projectionMatrix[11] = -1;
  projectionMatrix[14] = depthZeroToOne
    ? -(effFar * near) * invFN
    : -(2 * effFar * near) * invFN;

  const pv = mulMat4ColMajor(projectionMatrix, viewMatrix);
  const textureMatrix = mulMat4ColMajor(BIAS_MATRIX_ARR, pv);

  return {
    eye: [pex, pey, pez],
    viewMatrix,
    projectionMatrix,
    textureMatrix,
    near,
    far: effFar,
    distanceToPlane: d,
  };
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

interface LocalMirrorQuad {
  readonly pa: Vector3;
  readonly pb: Vector3;
  readonly pc: Vector3;
  readonly center: Vector3;
}

/**
 * Projects a mirror mesh's local geometry onto an orthonormal basis around
 * `localNormal` to recover its front-face quad corners `(pa, pb, pc)` and
 * surface center. Returns `null` if the mesh has no usable 2D surface extent.
 */
function extractLocalMirrorQuad(mesh: Mesh, localNormal: Vector3, Vec3Ctor: new (x?: number, y?: number, z?: number) => Vector3): LocalMirrorQuad | null {
  const geom = mesh.geometry as
    | {
        attributes?: {position?: {count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number}};
        boundingBox?: {min: Vector3; max: Vector3} | null;
        computeBoundingBox?: () => void;
      }
    | undefined;
  if (!geom) return null;

  const n = localNormal.clone();
  if (n.lengthSq() < 1e-12) return null;
  n.normalize();

  const ref = Math.abs(n.y) < 0.99 ? new Vec3Ctor(0, 1, 0) : new Vec3Ctor(1, 0, 0);
  const u = new Vec3Ctor().crossVectors(ref, n).normalize();
  const v = new Vec3Ctor().crossVectors(n, u).normalize();

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  let nMax = -Infinity;
  let count = 0;

  const pos = geom.attributes?.position;
  if (pos && pos.count >= 3 && typeof pos.getX === 'function') {
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
      const pu = px * u.x + py * u.y + pz * u.z;
      const pv = px * v.x + py * v.y + pz * v.z;
      const pn = px * n.x + py * n.y + pz * n.z;
      if (pu < uMin) uMin = pu;
      if (pu > uMax) uMax = pu;
      if (pv < vMin) vMin = pv;
      if (pv > vMax) vMax = pv;
      if (pn > nMax) nMax = pn;
      count++;
    }
  } else {
    if (!geom.boundingBox && typeof geom.computeBoundingBox === 'function') {
      geom.computeBoundingBox();
    }
    const bb = geom.boundingBox;
    if (bb) {
      const xs = [bb.min.x, bb.max.x];
      const ys = [bb.min.y, bb.max.y];
      const zs = [bb.min.z, bb.max.z];
      for (const px of xs) {
        for (const py of ys) {
          for (const pz of zs) {
            if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
            const pu = px * u.x + py * u.y + pz * u.z;
            const pv = px * v.x + py * v.y + pz * v.z;
            const pn = px * n.x + py * n.y + pz * n.z;
            if (pu < uMin) uMin = pu;
            if (pu > uMax) uMax = pu;
            if (pv < vMin) vMin = pv;
            if (pv > vMax) vMax = pv;
            if (pn > nMax) nMax = pn;
            count++;
          }
        }
      }
    }
  }

  if (count < 3 || !(uMax - uMin > 1e-5) || !(vMax - vMin > 1e-5) || !Number.isFinite(nMax)) {
    return null;
  }

  const makePt = (su: number, sv: number, sn: number) =>
    new Vec3Ctor(
      su * u.x + sv * v.x + sn * n.x,
      su * u.y + sv * v.y + sn * n.y,
      su * u.z + sv * v.z + sn * n.z,
    );

  return {
    pa: makePt(uMin, vMin, nMax),
    pb: makePt(uMax, vMin, nMax),
    pc: makePt(uMin, vMax, nMax),
    center: makePt(0.5 * (uMin + uMax), 0.5 * (vMin + vMax), nMax),
  };
}

interface MirrorRecord {
  readonly mesh: Mesh;
  readonly options: PlanarMirrorOptions;
  readonly originalMaterial: Material | Material[];
  readonly localNormal: Vector3;
  readonly localQuad: LocalMirrorQuad | null;
  readonly tintColor: Color;
  readonly fallbackColor: Color;
  readonly side: Side;
  renderTarget: WebGLRenderTarget | null;
  bounceTarget: WebGLRenderTarget | null;
  mirrorMaterial: ShaderMaterial | null;
  textureMatrix: Matrix4;
  usingMirrorMat: boolean;
  vramBytes: number;
  bounceVramBytes: number;
  // Dirty-cache state (eye-translation + quad transform + scene revision)
  hasRendered: boolean;
  bounceReady: boolean;
  lastEyeX: number;
  lastEyeY: number;
  lastEyeZ: number;
  lastCamFar: number;
  lastSceneRevision: number;
  lastQuadSig: string;
  lastPeerMask: number;
  lastKooima: KooimaMirrorCameraResult | null;
  // Per-frame scratch populated during Pass 1 for optional Pass 2 reuse
  frameKooima: KooimaMirrorCameraResult | null;
  frameQuadSig: string;
  frameDistFade: number;
  frameWorldNormal: Vector3;
  frameMirrorCenter: [number, number, number];
  frameMirrorNormal: [number, number, number];
  frameRenderedPass1: boolean;
}

const BIAS_MATRIX_ARR = new Float32Array([
  0.5, 0.0, 0.0, 0.0,
  0.0, 0.5, 0.0, 0.0,
  0.0, 0.0, 0.5, 0.0,
  0.5, 0.5, 0.5, 1.0,
]);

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
export class PlanarMirrorControllerCore {
  private readonly three: PlanarMirrorThreeDeps;
  private readonly biasMatrix: Matrix4;
  private mirrors: MirrorRecord[] = [];
  private _lastActiveCount = 0;
  private _lastRenderedCount = 0;
  private sceneRevision = 1;
  private lastVisibilityMask = -1;
  private allocatedVramBytes = 0;
  private readonly virtualCamera: PerspectiveCamera;
  private readonly tmpWorldPos: Vector3;
  private readonly tmpWorldNormal: Vector3;
  private readonly tmpCamPos: Vector3;
  private readonly tmpCamFwd: Vector3;
  private readonly tmpCamUp: Vector3;
  private readonly tmpTarget: Vector3;
  private readonly tmpUp: Vector3;
  private readonly tmpPA: Vector3;
  private readonly tmpPB: Vector3;
  private readonly tmpPC: Vector3;
  private readonly tmpPD: Vector3;
  private readonly tmpEdgeU: Vector3;
  private readonly tmpEdgeV: Vector3;
  private readonly tmpCross: Vector3;

  constructor(threeDeps: PlanarMirrorThreeDeps) {
    if (!threeDeps) {
      throw new TypeError(
        'PlanarMirrorControllerCore requires a PlanarMirrorThreeDeps object',
      );
    }
    this.three = threeDeps;
    this.biasMatrix = new threeDeps.Matrix4().fromArray(BIAS_MATRIX_ARR);
    this.virtualCamera = new threeDeps.PerspectiveCamera();
    this.tmpWorldPos = new threeDeps.Vector3();
    this.tmpWorldNormal = new threeDeps.Vector3();
    this.tmpCamPos = new threeDeps.Vector3();
    this.tmpCamFwd = new threeDeps.Vector3();
    this.tmpCamUp = new threeDeps.Vector3();
    this.tmpTarget = new threeDeps.Vector3();
    this.tmpUp = new threeDeps.Vector3();
    this.tmpPA = new threeDeps.Vector3();
    this.tmpPB = new threeDeps.Vector3();
    this.tmpPC = new threeDeps.Vector3();
    this.tmpPD = new threeDeps.Vector3();
    this.tmpEdgeU = new threeDeps.Vector3();
    this.tmpEdgeV = new threeDeps.Vector3();
    this.tmpCross = new threeDeps.Vector3();
  }

  public get count(): number {
    return this.mirrors.length;
  }

  public get isDormant(): boolean {
    return this.mirrors.length === 0;
  }

  /** Number of mirrors displaying live planar reflections on the last frame (including cache hits). */
  public get lastActiveCount(): number {
    return this._lastActiveCount;
  }

  /** Number of offscreen reflection render passes actually executed on the last frame. */
  public get lastRenderedCount(): number {
    return this._lastRenderedCount;
  }

  /**
   * Marks all cached mirror reflections dirty so the next `render()` redraws
   * them even if the camera eye has not translated. Call on scene transforms,
   * animations, material/variant swaps, or daylight/mood updates.
   */
  public invalidate(): void {
    this.sceneRevision++;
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
      const fallbackColor = new this.three.Color(0.75, 0.78, 0.82);
      const matColor = (singleMat as {color?: Color} | undefined)?.color;
      if (matColor && typeof matColor.r === 'number') {
        fallbackColor.copy(matColor).multiplyScalar(0.75);
      }
      const side: Side = singleMat?.side ?? this.three.FrontSide;
      const localNormal = new this.three.Vector3(
        opts.normal[0],
        opts.normal[1],
        opts.normal[2],
      ).normalize();
      const localQuad = extractLocalMirrorQuad(mesh, localNormal, this.three.Vector3);

      this.mirrors.push({
        mesh,
        options: opts,
        originalMaterial: mesh.material,
        localNormal,
        localQuad,
        tintColor: new this.three.Color(opts.tint),
        fallbackColor,
        side,
        renderTarget: null,
        bounceTarget: null,
        mirrorMaterial: null,
        textureMatrix: new this.three.Matrix4(),
        usingMirrorMat: false,
        vramBytes: 0,
        bounceVramBytes: 0,
        hasRendered: false,
        bounceReady: false,
        lastEyeX: NaN,
        lastEyeY: NaN,
        lastEyeZ: NaN,
        lastCamFar: NaN,
        lastSceneRevision: 0,
        lastQuadSig: '',
        lastPeerMask: 0,
        lastKooima: null,
        frameKooima: null,
        frameQuadSig: '',
        frameDistFade: 1,
        frameWorldNormal: new this.three.Vector3(0, 0, 1),
        frameMirrorCenter: [0, 0, 0],
        frameMirrorNormal: [0, 0, 1],
        frameRenderedPass1: false,
      });
    });
    return this.mirrors.length;
  }

  private createMirrorRenderTarget(
    res: number,
    samples: number,
    isWebGL2: boolean,
    hasHalfFloatRender: boolean,
    anisotropy: number,
  ): WebGLRenderTarget {
    const rt = new this.three.WebGLRenderTarget(res, res, {
      minFilter: isWebGL2 ? this.three.LinearMipmapLinearFilter : this.three.LinearFilter,
      magFilter: this.three.LinearFilter,
      generateMipmaps: isWebGL2,
      type: hasHalfFloatRender ? this.three.HalfFloatType : this.three.UnsignedByteType,
      samples,
    });
    if (rt.texture) {
      rt.texture.generateMipmaps = isWebGL2;
      rt.texture.anisotropy = anisotropy;
    }
    return rt;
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

    const rawMaxAniso =
      typeof renderer?.capabilities?.getMaxAnisotropy === 'function'
        ? Number(renderer.capabilities.getMaxAnisotropy())
        : 1;
    const maxAniso = Number.isFinite(rawMaxAniso) && rawMaxAniso >= 1 ? Math.floor(rawMaxAniso) : 1;
    const anisotropy = isWebGL2 ? Math.min(rec.options.anisotropy, maxAniso) : 1;

    const bpp = hasHalfFloatRender ? 8 : 4;
    const mipMult = isWebGL2 ? 1.34 : 1.0;
    const estimateBytes = (r: number, s: number) =>
      Math.ceil(r * r * (bpp * mipMult + Math.max(1, s) * (bpp + 4)));

    let est = estimateBytes(res, samples);
    while (this.allocatedVramBytes + est > MAX_PLANAR_MIRROR_VRAM_BYTES && (samples > 0 || res > 128)) {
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
      rec.renderTarget = this.createMirrorRenderTarget(
        res,
        samples,
        isWebGL2,
        hasHalfFloatRender,
        anisotropy,
      );
      rec.vramBytes = est;
      this.allocatedVramBytes += est;

      // Optional Pass-2 ping-pong target when maxBounces === 2 and VRAM budget permits.
      if (rec.options.maxBounces >= 2) {
        let bounceRes = res;
        let bounceSamples = samples;
        let bounceEst = estimateBytes(bounceRes, bounceSamples);
        while (
          this.allocatedVramBytes + bounceEst > MAX_PLANAR_MIRROR_VRAM_BYTES &&
          (bounceSamples > 0 || bounceRes > 128)
        ) {
          if (bounceSamples > 0) {
            bounceSamples = 0;
          } else {
            bounceRes = Math.max(128, Math.floor(bounceRes / 2));
          }
          bounceEst = estimateBytes(bounceRes, bounceSamples);
        }
        if (this.allocatedVramBytes + bounceEst <= MAX_PLANAR_MIRROR_VRAM_BYTES) {
          rec.bounceTarget = this.createMirrorRenderTarget(
            bounceRes,
            bounceSamples,
            isWebGL2,
            hasHalfFloatRender,
            anisotropy,
          );
          rec.bounceVramBytes = bounceEst;
          this.allocatedVramBytes += bounceEst;
        }
      }

      rec.mirrorMaterial = new this.three.ShaderMaterial({
        uniforms: {
          tDiffuse: {value: rec.renderTarget.texture},
          uTextureMatrix: {value: rec.textureMatrix},
          uTint: {value: rec.tintColor},
          uFallbackColor: {value: rec.fallbackColor},
          uWorldNormal: {value: new this.three.Vector3(0, 0, 1)},
          uRoughness: {value: rec.options.roughness},
          uDistFade: {value: 1.0},
          uTexelSize: {value: 1.0 / res},
        },
        vertexShader: MIRROR_VERT_SHADER,
        fragmentShader: MIRROR_FRAG_SHADER,
        side: rec.side,
      });
      return true;
    } catch {
      if (rec.vramBytes > 0) {
        this.allocatedVramBytes = Math.max(0, this.allocatedVramBytes - rec.vramBytes);
      }
      if (rec.bounceVramBytes > 0) {
        this.allocatedVramBytes = Math.max(0, this.allocatedVramBytes - rec.bounceVramBytes);
      }
      rec.renderTarget?.dispose();
      rec.renderTarget = null;
      rec.bounceTarget?.dispose();
      rec.bounceTarget = null;
      rec.mirrorMaterial?.dispose();
      rec.mirrorMaterial = null;
      rec.vramBytes = 0;
      rec.bounceVramBytes = 0;
      return false;
    }
  }

  private configureVirtualCameraForRecord(
    rec: MirrorRecord,
    perspCam: PerspectiveCamera,
    camPosArr: readonly [number, number, number],
    camFwdArr: readonly [number, number, number],
    camUpArr: readonly [number, number, number],
    depthZeroToOne: boolean,
    kooimaOverride?: KooimaMirrorCameraResult | null,
  ): void {
    this.virtualCamera.layers.mask = perspCam.layers.mask;
    const k = kooimaOverride !== undefined ? kooimaOverride : rec.frameKooima;
    if (k) {
      this.virtualCamera.near = k.near;
      this.virtualCamera.far = k.far;
      this.virtualCamera.matrixAutoUpdate = false;
      this.virtualCamera.matrixWorldAutoUpdate = false;
      this.virtualCamera.matrixWorldInverse.fromArray(k.viewMatrix);
      this.virtualCamera.matrixWorld.copy(this.virtualCamera.matrixWorldInverse).invert();
      this.virtualCamera.matrix.copy(this.virtualCamera.matrixWorld);
      this.virtualCamera.matrixWorld.decompose(
        this.virtualCamera.position,
        this.virtualCamera.quaternion,
        this.virtualCamera.scale,
      );
      this.virtualCamera.projectionMatrix.fromArray(k.projectionMatrix);
      this.virtualCamera.projectionMatrixInverse
        .copy(this.virtualCamera.projectionMatrix)
        .invert();
      rec.textureMatrix.fromArray(k.textureMatrix);
      return;
    }

    // Legacy fallback when the mesh lacks a planar 2D quad extent.
    const pose = computeReflectedCameraTransform(
      camPosArr,
      camFwdArr,
      camUpArr,
      rec.frameMirrorCenter,
      rec.frameMirrorNormal,
    );
    this.virtualCamera.matrixAutoUpdate = true;
    this.virtualCamera.matrixWorldAutoUpdate = true;
    this.virtualCamera.fov = perspCam.fov;
    this.virtualCamera.aspect = perspCam.aspect;
    this.virtualCamera.near = perspCam.near;
    this.virtualCamera.far = perspCam.far;
    this.virtualCamera.zoom = perspCam.zoom;
    this.virtualCamera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    this.tmpUp.set(pose.up[0], pose.up[1], pose.up[2]);
    this.virtualCamera.up.copy(this.tmpUp);
    this.tmpTarget.set(pose.target[0], pose.target[1], pose.target[2]);
    this.virtualCamera.lookAt(this.tmpTarget);
    this.virtualCamera.updateMatrixWorld(true);
    this.virtualCamera.updateProjectionMatrix();

    const oblique = applyObliqueClipPlane(
      this.virtualCamera.projectionMatrix.elements,
      this.virtualCamera.matrixWorldInverse.elements,
      rec.frameMirrorCenter,
      rec.frameMirrorNormal,
      rec.options.clipBias,
      depthZeroToOne,
    );
    this.virtualCamera.projectionMatrix.fromArray(oblique);
    this.virtualCamera.projectionMatrixInverse
      .copy(this.virtualCamera.projectionMatrix)
      .invert();

    rec.textureMatrix
      .copy(this.biasMatrix)
      .multiply(this.virtualCamera.projectionMatrix)
      .multiply(this.virtualCamera.matrixWorldInverse);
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
    this._lastRenderedCount = 0;
    if (this.mirrors.length === 0) return 0;
    if (
      !renderer ||
      typeof renderer.setRenderTarget !== 'function' ||
      typeof renderer.render !== 'function'
    ) {
      return 0;
    }

    // Orthographic cameras cannot use perspective off-axis reflection; fall back cleanly to PMREM.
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

    const savedVis = this.mirrors.map((m) => m.mesh.visible);
    const effectiveVis = this.mirrors.map((m) => isEffectivelyVisible(m.mesh));
    let visibilityMask = 0;
    for (let i = 0; i < effectiveVis.length; i++) {
      if (effectiveVis[i]) visibilityMask |= 1 << i;
    }
    if (this.lastVisibilityMask !== -1 && visibilityMask !== this.lastVisibilityMask) {
      this.sceneRevision++;
    }
    this.lastVisibilityMask = visibilityMask;
    const activeIndices: number[] = [];
    const dirtyPass1: boolean[] = new Array<boolean>(this.mirrors.length).fill(false);
    let activeMask = 0;
    let touchedRenderer = false;

    try {
      // Phase 0: Gate all mirrors, compute world quads & Kooima cameras, evaluate dirty cache.
      for (let i = 0; i < this.mirrors.length; i++) {
        const rec = this.mirrors[i]!;
        rec.frameRenderedPass1 = false;
        rec.frameKooima = null;
        rec.mesh.updateWorldMatrix(true, false);
        transformNormalCofactor(rec.mesh.matrixWorld, rec.localNormal, this.tmpWorldNormal);

        let quadSig = '';
        let kooima: KooimaMirrorCameraResult | null = null;
        if (rec.localQuad) {
          this.tmpWorldPos.copy(rec.localQuad.center).applyMatrix4(rec.mesh.matrixWorld);
          this.tmpPA.copy(rec.localQuad.pa).applyMatrix4(rec.mesh.matrixWorld);
          this.tmpPB.copy(rec.localQuad.pb).applyMatrix4(rec.mesh.matrixWorld);
          this.tmpPC.copy(rec.localQuad.pc).applyMatrix4(rec.mesh.matrixWorld);

          // Ensure cross(pb - pa, pc - pa) aligns with +worldNormal even under mirrored scales.
          this.tmpEdgeU.subVectors(this.tmpPB, this.tmpPA);
          this.tmpEdgeV.subVectors(this.tmpPC, this.tmpPA);
          this.tmpCross.crossVectors(this.tmpEdgeU, this.tmpEdgeV);
          if (this.tmpCross.dot(this.tmpWorldNormal) < 0) {
            this.tmpPD.copy(this.tmpPB).add(this.tmpPC).sub(this.tmpPA);
            const swapX = this.tmpPA.x;
            const swapY = this.tmpPA.y;
            const swapZ = this.tmpPA.z;
            this.tmpPA.copy(this.tmpPB);
            this.tmpPB.set(swapX, swapY, swapZ);
            this.tmpPC.copy(this.tmpPD);
          }

          quadSig =
            `${Math.round(this.tmpPA.x * 1e4)},${Math.round(this.tmpPA.y * 1e4)},${Math.round(this.tmpPA.z * 1e4)}|` +
            `${Math.round(this.tmpPB.x * 1e4)},${Math.round(this.tmpPB.y * 1e4)},${Math.round(this.tmpPB.z * 1e4)}|` +
            `${Math.round(this.tmpPC.x * 1e4)},${Math.round(this.tmpPC.y * 1e4)},${Math.round(this.tmpPC.z * 1e4)}`;
        } else {
          this.tmpWorldPos.setFromMatrixPosition(rec.mesh.matrixWorld);
        }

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
          rec.bounceReady = false;
          rec.lastPeerMask = 0;
          continue;
        }

        if (rec.localQuad) {
          kooima = computeKooimaMirrorCamera(
            camPosArr,
            [this.tmpPA.x, this.tmpPA.y, this.tmpPA.z],
            [this.tmpPB.x, this.tmpPB.y, this.tmpPB.z],
            [this.tmpPC.x, this.tmpPC.y, this.tmpPC.z],
            rec.options.clipBias,
            perspCam.far,
            depthZeroToOne,
          );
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

        rec.frameKooima = kooima;
        rec.frameQuadSig = quadSig;
        rec.frameDistFade = distFade;
        rec.frameWorldNormal.copy(this.tmpWorldNormal);
        rec.frameMirrorCenter = mirrorPosArr;
        rec.frameMirrorNormal = mirrorNormArr;

        // Eye-translation dirty check: Kooima depends only on eye position, quad corners, far, and scene revision.
        // Legacy fallback also depends on camera orientation/FOV, so always redraw when kooima is null.
        const eyeDelta = rec.hasRendered
          ? Math.hypot(
              camPosArr[0] - rec.lastEyeX,
              camPosArr[1] - rec.lastEyeY,
              camPosArr[2] - rec.lastEyeZ,
            )
          : Infinity;
        const isDirty =
          !rec.hasRendered ||
          !kooima ||
          rec.options.dirtyThreshold <= 0 ||
          eyeDelta >= rec.options.dirtyThreshold ||
          rec.lastSceneRevision !== this.sceneRevision ||
          rec.lastQuadSig !== quadSig ||
          Math.abs(perspCam.far - rec.lastCamFar) > 1e-3;

        dirtyPass1[i] = isDirty;
        activeIndices.push(i);
        activeMask |= 1 << i;
      }

      if (activeIndices.length === 0) {
        return 0;
      }

      // Phase 1: Render Pass 1 for every dirty active mirror.
      // Swap all mirrors to their original PMREM material (NEVER hide sibling mirrors to a hole!)
      // and hide only the mirror currently being rendered.
      let anyPass1Rendered = false;
      for (const idx of activeIndices) {
        if (!dirtyPass1[idx]) continue;
        if (!touchedRenderer) {
          touchedRenderer = true;
          if (renderer.xr) renderer.xr.enabled = false;
          if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;
        }
        // Ensure all siblings display PMREM fallback during Pass 1.
        this.restoreAllOriginalMaterials();

        const rec = this.mirrors[idx]!;
        this.configureVirtualCameraForRecord(
          rec,
          perspCam,
          camPosArr,
          camFwdArr,
          camUpArr,
          depthZeroToOne,
        );

        rec.mesh.visible = false;
        renderer.setRenderTarget(rec.renderTarget);
        renderer.clear?.();
        renderer.render(scene, this.virtualCamera);
        rec.mesh.visible = savedVis[idx]!;

        rec.hasRendered = true;
        rec.bounceReady = false;
        rec.frameRenderedPass1 = true;
        rec.lastEyeX = camPosArr[0];
        rec.lastEyeY = camPosArr[1];
        rec.lastEyeZ = camPosArr[2];
        rec.lastCamFar = perspCam.far;
        rec.lastSceneRevision = this.sceneRevision;
        rec.lastQuadSig = rec.frameQuadSig;
        rec.lastKooima = rec.frameKooima;
        this._lastRenderedCount++;
        anyPass1Rendered = true;
      }

      // Update uniforms and bind Pass-1 reflection materials on all active mirrors.
      for (const idx of activeIndices) {
        const rec = this.mirrors[idx]!;
        const mat = rec.mirrorMaterial!;
        mat.uniforms.tDiffuse.value = rec.renderTarget!.texture;
        mat.uniforms.uTexelSize.value = 1.0 / Math.max(1, rec.renderTarget!.width);
        mat.uniforms.uDistFade.value = rec.frameDistFade;
        mat.uniforms.uRoughness.value = rec.options.roughness;
        mat.uniforms.uWorldNormal.value.copy(rec.frameWorldNormal);
        rec.mesh.material = mat;
        rec.usingMirrorMat = true;
      }

      // Phase 2: Optional depth-separated maxBounces: 2 ping-pong pass when >= 2 mirrors are active.
      // Sibling mirrors stay visible with their Pass-1 reflection materials while each 2-bounce
      // mirror renders into its dedicated `bounceTarget` (zero WebGL feedback loop).
      if (activeIndices.length >= 2) {
        for (const idx of activeIndices) {
          const rec = this.mirrors[idx]!;
          if (rec.options.maxBounces < 2 || !rec.bounceTarget) continue;
          const peerChanged = rec.lastPeerMask !== activeMask;
          const needsPass2 =
            anyPass1Rendered || !rec.bounceReady || peerChanged || !rec.frameKooima;
          if (!needsPass2) continue;

          if (!touchedRenderer) {
            touchedRenderer = true;
            if (renderer.xr) renderer.xr.enabled = false;
            if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;
          }

          // Re-configure virtualCamera using the cached Pass-1 Kooima camera on cache hit so
          // `rec.textureMatrix` remains locked to `rec.renderTarget` for siblings and fallback.
          const pass2Kooima = dirtyPass1[idx]
            ? rec.frameKooima
            : (rec.lastKooima ?? rec.frameKooima);
          this.configureVirtualCameraForRecord(
            rec,
            perspCam,
            camPosArr,
            camFwdArr,
            camUpArr,
            depthZeroToOne,
            pass2Kooima,
          );

          // Keep all active siblings bound to their Pass-1 `renderTarget.texture` during Pass 2.
          for (const k of activeIndices) {
            const sib = this.mirrors[k]!;
            sib.mirrorMaterial!.uniforms.tDiffuse.value = sib.renderTarget!.texture;
            sib.mirrorMaterial!.uniforms.uTexelSize.value =
              1.0 / Math.max(1, sib.renderTarget!.width);
            sib.mesh.material = sib.mirrorMaterial!;
            sib.usingMirrorMat = true;
          }

          rec.mesh.visible = false;
          renderer.setRenderTarget(rec.bounceTarget);
          renderer.clear?.();
          renderer.render(scene, this.virtualCamera);
          rec.mesh.visible = savedVis[idx]!;

          rec.bounceReady = true;
          rec.lastPeerMask = activeMask;
          this._lastRenderedCount++;
        }

        // Bind final bounce textures for mirrors that completed Pass 2.
        for (const idx of activeIndices) {
          const rec = this.mirrors[idx]!;
          if (rec.options.maxBounces >= 2 && rec.bounceTarget && rec.bounceReady) {
            rec.mirrorMaterial!.uniforms.tDiffuse.value = rec.bounceTarget.texture;
            rec.mirrorMaterial!.uniforms.uTexelSize.value =
              1.0 / Math.max(1, rec.bounceTarget.width);
          }
        }
      } else {
        // Only 1 mirror active: ensure Pass-1 texture is bound and clear stale peer mask.
        for (const idx of activeIndices) {
          const rec = this.mirrors[idx]!;
          rec.lastPeerMask = activeMask;
          rec.bounceReady = false;
          rec.mirrorMaterial!.uniforms.tDiffuse.value = rec.renderTarget!.texture;
          rec.mirrorMaterial!.uniforms.uTexelSize.value =
            1.0 / Math.max(1, rec.renderTarget!.width);
        }
      }

      this._lastActiveCount = activeIndices.length;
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
    this._lastRenderedCount = 0;
    this.lastVisibilityMask = -1;
    this.allocatedVramBytes = 0;
    for (const rec of this.mirrors) {
      if (rec.usingMirrorMat) {
        rec.mesh.material = rec.originalMaterial;
        rec.usingMirrorMat = false;
      }
      rec.renderTarget?.dispose();
      rec.renderTarget = null;
      rec.bounceTarget?.dispose();
      rec.bounceTarget = null;
      rec.mirrorMaterial?.dispose();
      rec.mirrorMaterial = null;
      rec.vramBytes = 0;
      rec.bounceVramBytes = 0;
      rec.hasRendered = false;
      rec.bounceReady = false;
    }
    this.mirrors = [];
  }
}
