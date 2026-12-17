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
  Intersection,
  Material,
  Matrix4,
  Mesh,
  Object3D,
  PerspectiveCamera,
  Raycaster,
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
  readonly Raycaster?: new () => Raycaster;
  // tslint:disable-next-line:no-any
  readonly ShaderMaterial: new (params: any) => ShaderMaterial;
  readonly UnsignedByteType: number;
  readonly Vector3: new (x?: number, y?: number, z?: number) => Vector3;
  // tslint:disable-next-line:no-any
  readonly WebGLRenderTarget: new (w: number, h: number, opts?: any) => WebGLRenderTarget;
}
import {
  getSharedRegistry,
  type PlanarMirrorRenderOptions,
  type WebGPUNodeShaderProvider,
  type WebGPUPlanarMirrorFallbackHandle,
  type WebGPUPlanarMirrorMaterialHandle,
} from './plugin';
export type {PlanarMirrorRenderOptions};
import {suspendShadowUpdates} from './shadow-cache';
import type {PlanarMirrorOptions} from './xr-trait-schema';

const HEX_COLOR_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
export const MAX_PLANAR_MIRRORS_PER_SCENE = 8;
/** Default aggregate VRAM ceiling across all offscreen mirror targets (64 MiB). */
export const MAX_PLANAR_MIRROR_VRAM_BYTES = 64 * 1024 * 1024;
/** Default inactive-frame age after which an idle mirror/scratch RT is proactively released. */
export const DEFAULT_MAX_INACTIVE_MIRROR_FRAMES = 180;
const MIN_MIRROR_RT_DIM = 64;
/** Normalized `(u, v)` quad offsets for the 5-ray planar-mirror occlusion probe (center + 4 inset corners). */
export const MIRROR_OCCLUSION_QUAD_OFFSETS: readonly number[] = [
  0, 0, -0.375, -0.375, 0.375, -0.375, -0.375, 0.375, 0.375, 0.375,
];
const OCC_NEAR = 0.01;
const OCC_BINS = 8;
const OCC_MAX_DEPTH = 28;
const OCC_EPS = 1e-5;

/** Cumulative diagnostic counters for accelerated planar-mirror occlusion checks. */
export interface PlanarMirrorOcclusionStats {
  queries: number;
  cacheHits: number;
  blockerHits: number;
  raysCast: number;
  meshTests: number;
  triTests: number;
  bvhBuilds: number;
  tlasBuilds: number;
}

interface OccTriBvh {
  readonly t: Float32Array; // 9 floats/tri: v0, e1, e2 (leaf-ordered)
  readonly n: number;
  readonly s: Uint16Array | null; // per-tri materialIndex for array materials
  readonly b: Float32Array | null; // SAH node bounds (6 floats/node)
  readonly m: Int32Array | null; // SAH node meta [firstOrLeft, count]
  readonly p: unknown;
  readonly pv: number;
  readonly i: unknown;
  readonly iv: number;
  readonly ds: number;
  readonly dc: number;
  readonly g: number[] | null;
}

interface OccMeshEntry {
  // tslint:disable-next-line:no-any
  readonly o: any;
  st: number;
  // tslint:disable-next-line:no-any
  g: any;
  p: unknown;
  pv: number;
  ix: unknown;
  iv: number;
  nv: number;
  ds: number;
  dc: number;
  mm: boolean;
  c0: number;
  mc: number[];
  gs: number[];
  fb: boolean;
  dy: boolean;
  ok: boolean;
  hl: boolean;
  bd: boolean;
  hm: boolean;
  readonly mw: Float64Array; // 12 affine entries
  readonly im: Float64Array; // 16 col-major inverse matrixWorld entries
  readonly lb: Float64Array; // 6 local AABB
  readonly wb: Float64Array; // 6 world AABB
  bv: OccTriBvh | null;
}

interface OccTlas {
  readonly b: Float32Array;
  readonly m: Int32Array;
  readonly e: OccMeshEntry[];
}

const OCC_BVH_CACHE = new WeakMap<object, {s?: OccTriBvh; m?: OccTriBvh}>();
const OCC_BCNT = new Int32Array(OCC_BINS);
const OCC_BBOX = new Float64Array(OCC_BINS * 6);
const OCC_SCR = new Float64Array(12); // [0..5] sweep box, [6..11] node+centroid scratch
const OCC_LCNT = new Int32Array(OCC_BINS - 1);
const OCC_LCOST = new Float64Array(OCC_BINS - 1);
const OCC_BSTK = new Int32Array(OCC_MAX_DEPTH * 8 + 32);
const OCC_TSTK = new Int32Array(OCC_MAX_DEPTH * 2 + 8);
const OCC_WSTK = new Int32Array(OCC_MAX_DEPTH * 2 + 8);
const OCC_WRO = new Float64Array(3);
const OCC_WINV = new Float64Array(3);
const OCC_LRO = new Float64Array(3);
const OCC_LRD = new Float64Array(3);
const OCC_LINV = new Float64Array(3);

function initBox(b: Float64Array, o: number): void {
  b[o] = b[o + 1] = b[o + 2] = Infinity;
  b[o + 3] = b[o + 4] = b[o + 5] = -Infinity;
}

function growBox(d: Float64Array, doff: number, s: Float64Array | Float32Array, soff: number): void {
  for (let a = 0; a < 3; a++) {
    const lo = s[soff + a]!, hi = s[soff + a + 3]!;
    if (lo < d[doff + a]!) d[doff + a] = lo;
    if (hi > d[doff + a + 3]!) d[doff + a + 3] = hi;
  }
}

function halfArea(b: Float64Array, o: number): number {
  const x = b[o + 3]! - b[o]!, y = b[o + 4]! - b[o + 1]!, z = b[o + 5]! - b[o + 2]!;
  return x * y + y * z + z * x;
}

/** Builds a flat-array 8-bin SAH BVH over `n` finite AABBs (`boxes` = 6 floats/item). */
function buildFlatSahBvh(
  boxes: Float64Array | Float32Array, n: number, leafMax: number,
): {b: Float32Array; m: Int32Array; ord: Uint32Array} {
  const ord = new Uint32Array(n);
  for (let i = 0; i < n; i++) ord[i] = i;
  const maxN = Math.max(1, n * 2);
  const b = new Float32Array(maxN * 6);
  const m = new Int32Array(maxN * 2);
  let nc = 1, sp = 0;
  OCC_BSTK[sp++] = 0; OCC_BSTK[sp++] = 0; OCC_BSTK[sp++] = n; OCC_BSTK[sp++] = 0;

  while (sp > 0) {
    const dep = OCC_BSTK[--sp]!, len = OCC_BSTK[--sp]!, st = OCC_BSTK[--sp]!, ni = OCC_BSTK[--sp]!;
    const end = st + len;
    initBox(OCC_SCR, 0);
    initBox(OCC_SCR, 6);
    for (let i = st; i < end; i++) {
      const o = ord[i]! * 6;
      growBox(OCC_SCR, 0, boxes, o);
      for (let a = 0; a < 3; a++) {
        const c = 0.5 * (boxes[o + a]! + boxes[o + a + 3]!);
        if (c < OCC_SCR[6 + a]!) OCC_SCR[6 + a] = c;
        if (c > OCC_SCR[9 + a]!) OCC_SCR[9 + a] = c;
      }
    }
    for (let a = 0; a < 3; a++) {
      const lo = OCC_SCR[a]!, hi = OCC_SCR[a + 3]!;
      b[ni * 6 + a] = lo - Math.max(OCC_EPS, Math.abs(lo) * 2e-7);
      b[ni * 6 + a + 3] = hi + Math.max(OCC_EPS, Math.abs(hi) * 2e-7);
    }
    if (len <= leafMax || dep >= OCC_MAX_DEPTH || nc + 2 > maxN) {
      m[ni * 2] = st; m[ni * 2 + 1] = len;
      continue;
    }

    let bAxis = -1, bSplit = 0, bCost = Infinity, bMin = 0, bScale = 0;
    for (let a = 0; a < 3; a++) {
      const cMin = OCC_SCR[6 + a]!, ext = OCC_SCR[9 + a]! - cMin;
      if (!(ext > 1e-7)) continue;
      const sc = OCC_BINS / ext;
      for (let k = 0; k < OCC_BINS; k++) { OCC_BCNT[k] = 0; initBox(OCC_BBOX, k * 6); }
      for (let i = st; i < end; i++) {
        const o = ord[i]! * 6;
        const bi = Math.max(0, Math.min(OCC_BINS - 1, ((0.5 * (boxes[o + a]! + boxes[o + a + 3]!) - cMin) * sc) | 0));
        OCC_BCNT[bi]!++;
        growBox(OCC_BBOX, bi * 6, boxes, o);
      }
      initBox(OCC_SCR, 0);
      let cnt = 0;
      for (let s = 0; s < OCC_BINS - 1; s++) {
        if (OCC_BCNT[s]! > 0) { cnt += OCC_BCNT[s]!; growBox(OCC_SCR, 0, OCC_BBOX, s * 6); }
        OCC_LCNT[s] = cnt;
        OCC_LCOST[s] = cnt > 0 ? halfArea(OCC_SCR, 0) * cnt : 0;
      }
      initBox(OCC_SCR, 0);
      cnt = 0;
      for (let s = OCC_BINS - 1; s >= 1; s--) {
        if (OCC_BCNT[s]! > 0) { cnt += OCC_BCNT[s]!; growBox(OCC_SCR, 0, OCC_BBOX, s * 6); }
        if (OCC_LCNT[s - 1]! > 0 && cnt > 0) {
          const cost = OCC_LCOST[s - 1]! + halfArea(OCC_SCR, 0) * cnt;
          if (cost < bCost) { bCost = cost; bAxis = a; bSplit = s - 1; bMin = cMin; bScale = sc; }
        }
      }
    }

    let mid = st;
    if (bAxis >= 0) {
      let i = st, j = end - 1;
      while (i <= j) {
        const id = ord[i]!, o = id * 6;
        const bi = Math.max(0, Math.min(OCC_BINS - 1, ((0.5 * (boxes[o + bAxis]! + boxes[o + bAxis + 3]!) - bMin) * bScale) | 0));
        if (bi <= bSplit) i++;
        else { ord[i] = ord[j]!; ord[j--] = id; }
      }
      mid = i;
    }
    if (mid <= st || mid >= end) { m[ni * 2] = st; m[ni * 2 + 1] = len; continue; }
    const l = nc; nc += 2;
    m[ni * 2] = l; m[ni * 2 + 1] = 0;
    OCC_BSTK[sp++] = l + 1; OCC_BSTK[sp++] = mid; OCC_BSTK[sp++] = end - mid; OCC_BSTK[sp++] = dep + 1;
    OCC_BSTK[sp++] = l; OCC_BSTK[sp++] = st; OCC_BSTK[sp++] = mid - st; OCC_BSTK[sp++] = dep + 1;
  }
  return {b: b.slice(0, nc * 6), m: m.slice(0, nc * 2), ord};
}

function setInvDir(dst: Float64Array, x: number, y: number, z: number): void {
  dst[0] = Math.abs(x) >= 1e-30 ? 1 / x : 0;
  dst[1] = Math.abs(y) >= 1e-30 ? 1 / y : 0;
  dst[2] = Math.abs(z) >= 1e-30 ? 1 / z : 0;
}

/** NaN-free ray-AABB slab test returning entry `t` in `[OCC_NEAR, far]` or `Infinity`. */
function rayAabbT(
  b: Float32Array | Float64Array, o: number, ro: Float64Array, inv: Float64Array, far: number,
): number {
  let lo = OCC_NEAR, hi = far;
  for (let a = 0; a < 3; a++) {
    const iv = inv[a]!, r = ro[a]!, mn = b[o + a]!, mx = b[o + a + 3]!;
    if (iv !== 0) {
      const t1 = (mn - r) * iv, t2 = (mx - r) * iv;
      const sl = t1 < t2 ? t1 : t2, sh = t1 > t2 ? t1 : t2;
      if (sl > lo) lo = sl;
      if (sh < hi) hi = sh;
      if (lo > hi) return Infinity;
    } else if (r < mn || r > mx) {
      return Infinity;
    }
  }
  return lo <= hi ? lo : Infinity;
}

/** Shared near-child-first iterative any-hit traversal for both BLAS and TLAS. */
function bvhAnyHit(
  b: Float32Array, m: Int32Array, stk: Int32Array,
  ro: Float64Array, inv: Float64Array, far: number,
  onLeaf: (first: number, end: number) => boolean,
): boolean {
  if (rayAabbT(b, 0, ro, inv, far) === Infinity) return false;
  let sp = 0;
  stk[sp++] = 0;
  while (sp > 0) {
    const ni = stk[--sp]!, f = m[ni * 2]!, c = m[ni * 2 + 1]!;
    if (c > 0) { if (onLeaf(f, f + c)) return true; continue; }
    const r = f + 1;
    const tl = rayAabbT(b, f * 6, ro, inv, far), tr = rayAabbT(b, r * 6, ro, inv, far);
    if (tl < tr) { if (tr !== Infinity) stk[sp++] = r; stk[sp++] = f; }
    else if (tr !== Infinity) { if (tl !== Infinity) stk[sp++] = f; stk[sp++] = r; }
  }
  return false;
}

function getOrBuildTriBvh(e: OccMeshEntry, stats: PlanarMirrorOcclusionStats): OccTriBvh {
  let slot = OCC_BVH_CACHE.get(e.g);
  const ex = e.mm ? slot?.m : slot?.s;
  if (
    ex && ex.p === e.p && ex.pv === e.pv && ex.i === e.ix && ex.iv === e.iv &&
    ex.ds === e.ds && ex.dc === e.dc &&
    (!e.mm || (ex.g !== null && ex.g.length === e.gs.length && ex.g.every((v, k) => v === e.gs[k])))
  ) {
    return ex;
  }
  // tslint:disable-next-line:no-any
  const pos = e.p as any, idx = e.ix as any;
  const vc: number = pos.count >>> 0, ec: number = idx ? (idx.count >>> 0) : vc;
  const d0 = Math.max(0, e.ds), d1 = Math.min(ec, e.ds + e.dc);
  const ranges = e.mm ? e.gs : [d0, Math.max(0, d1 - d0), 0];
  let cap = 0;
  for (let r = 0; r < ranges.length; r += 3) {
    const s = Math.max(ranges[r]!, d0), en = Math.min(ec, ranges[r]! + ranges[r + 1]!, d1);
    if (en > s) cap += ((en - s) / 3) | 0;
  }
  const raw = new Float32Array(cap * 9);
  const rSl = e.mm ? new Uint16Array(cap) : null;
  const boxes = cap >= 16 ? new Float32Array(cap * 6) : null;
  let n = 0;
  for (let r = 0; r < ranges.length; r += 3) {
    const s = Math.max(ranges[r]!, d0), en = Math.min(ec, ranges[r]! + ranges[r + 1]!, d1);
    const ms = ranges[r + 2]! & 0xffff;
    for (let j = s; j + 2 < en; j += 3) {
      const ia = idx ? idx.getX(j) : j, ib = idx ? idx.getX(j + 1) : j + 1, ic = idx ? idx.getX(j + 2) : j + 2;
      if (ia >= vc || ib >= vc || ic >= vc) continue;
      const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
      const bx = pos.getX(ib), by = pos.getY(ib), bz = pos.getZ(ib);
      const cx = pos.getX(ic), cy = pos.getY(ic), cz = pos.getZ(ic);
      if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) continue;
      const o = n * 9;
      raw[o] = ax; raw[o + 1] = ay; raw[o + 2] = az;
      raw[o + 3] = bx - ax; raw[o + 4] = by - ay; raw[o + 5] = bz - az;
      raw[o + 6] = cx - ax; raw[o + 7] = cy - ay; raw[o + 8] = cz - az;
      if (rSl) rSl[n] = ms;
      if (boxes) {
        const bo = n * 6;
        boxes[bo] = Math.min(ax, bx, cx); boxes[bo + 1] = Math.min(ay, by, cy); boxes[bo + 2] = Math.min(az, bz, cz);
        boxes[bo + 3] = Math.max(ax, bx, cx); boxes[bo + 4] = Math.max(ay, by, cy); boxes[bo + 5] = Math.max(az, bz, cz);
      }
      n++;
    }
  }
  let t: Float32Array, s: Uint16Array | null, b: Float32Array | null = null, m: Int32Array | null = null;
  if (n >= 16 && boxes) {
    const built = buildFlatSahBvh(boxes, n, 8);
    b = built.b; m = built.m;
    t = new Float32Array(n * 9);
    s = rSl ? new Uint16Array(n) : null;
    for (let i = 0; i < n; i++) {
      const src = built.ord[i]!;
      t.set(raw.subarray(src * 9, src * 9 + 9), i * 9);
      if (s) s[i] = rSl![src]!;
    }
  } else {
    t = n === cap ? raw : raw.slice(0, n * 9);
    s = rSl ? (n === cap ? rSl : rSl.slice(0, n)) : null;
  }
  const out: OccTriBvh = {
    t, n, s, b, m, p: e.p, pv: e.pv, i: e.ix, iv: e.iv, ds: e.ds, dc: e.dc, g: e.mm ? e.gs.slice() : null,
  };
  if (!slot) OCC_BVH_CACHE.set(e.g, (slot = {}));
  if (e.mm) slot.m = out; else slot.s = out;
  stats.bvhBuilds++;
  return out;
}

/** Division-free, scale-invariant Möller–Trumbore any-hit in unnormalized local ray space. */
function rayTriRange(
  bv: OccTriBvh, e: OccMeshEntry, st: number, en: number, far: number, stats: PlanarMirrorOcclusionStats,
): boolean {
  const tris = bv.t, sl = bv.s, mm = e.mm, mc = e.mc, defSide = (e.c0 >>> 1) & 3;
  const roX = OCC_LRO[0]!, roY = OCC_LRO[1]!, roZ = OCC_LRO[2]!;
  const rdX = OCC_LRD[0]!, rdY = OCC_LRD[1]!, rdZ = OCC_LRD[2]!;
  for (let ti = st; ti < en; ti++) {
    let side = defSide;
    if (mm && sl) {
      const code = mc[sl[ti]!] ?? 0;
      if ((code & 1) === 0) continue;
      side = (code >>> 1) & 3;
    }
    stats.triTests++;
    const o = ti * 9;
    const e1x = tris[o + 3]!, e1y = tris[o + 4]!, e1z = tris[o + 5]!;
    const e2x = tris[o + 6]!, e2y = tris[o + 7]!, e2z = tris[o + 8]!;
    const px = rdY * e2z - rdZ * e2y, py = rdZ * e2x - rdX * e2z, pz = rdX * e2y - rdY * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (side === 0 ? !(det > 0) : side === 1 ? !(det < 0) : !(det !== 0)) continue;
    const sgn = det > 0 ? 1 : -1, ad = det * sgn, be = 1e-7 * ad;
    const dx = roX - tris[o]!, dy = roY - tris[o + 1]!, dz = roZ - tris[o + 2]!;
    const u = sgn * (dx * px + dy * py + dz * pz);
    if (!(u >= -be && u <= ad + be)) continue;
    const qx = dy * e1z - dz * e1y, qy = dz * e1x - dx * e1z, qz = dx * e1y - dy * e1x;
    const v = sgn * (rdX * qx + rdY * qy + rdZ * qz);
    if (!(v >= -be && u + v <= ad + be)) continue;
    const t = sgn * (e2x * qx + e2y * qy + e2z * qz);
    if (t >= OCC_NEAR * ad && t <= far * ad) return true;
  }
  return false;
}

function isSameOrChild(obj: Object3D, anc: Object3D): boolean {
  if (obj === anc) return true;
  if (!anc.children?.length) return false;
  for (let p = obj.parent; p; p = p.parent) if (p === anc) return true;
  return false;
}

/** Optional runtime tuning for {@link PlanarMirrorControllerCore}. */
export interface PlanarMirrorControllerConfig {
  /** Aggregate VRAM ceiling in bytes across all live & pooled mirror targets (default 64 MiB). */
  readonly maxVramBytes?: number;
  /** Frames an inactive mirror/scratch RT stays cached before proactive release (`0` = LRU only, default `180`). */
  readonly maxInactiveFrames?: number;
  /** Optional override for the TSL `NodeMaterial` provider on `WebGPURenderer` (defaults to shared registry). */
  readonly webgpuShaderProvider?: WebGPUNodeShaderProvider;
}

/** Normalized render-target capability profile across WebGL1/2 and `WebGPURenderer` (WebGPU & WebGLBackend). */
export interface PlanarMirrorRendererCaps {
  readonly isWebGPU: boolean;
  readonly isWebGPUBackend: boolean;
  readonly supportsMipmapsAndMsaa: boolean;
  readonly hasHalfFloat: boolean;
  readonly maxRenderbufferSize: number;
  readonly maxAnisotropy: number;
  readonly maxSamples: number;
  /** True on `WebGPURenderer` + `WebGLBackend` (r187 runs `generateMipmaps` before MSAA resolve). */
  readonly needsPostResolveMipmaps: boolean;
}

/**
 * Inspects a Three.js `WebGLRenderer` or `WebGPURenderer` (both native
 * `WebGPUBackend` and its `WebGLBackend` fallback) for mipmap/MSAA, HalfFloat
 * color-attachment renderability, max texture dimension, MSAA, and anisotropy.
 */
// tslint:disable-next-line:no-any Three WebGLRenderer or WebGPURenderer.
export function resolvePlanarMirrorRendererCaps(renderer: any): PlanarMirrorRendererCaps {
  const tryGet = <T>(fn: () => T): T | undefined => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };
  const isWebGPU = Boolean(tryGet(() => renderer?.isWebGPURenderer));
  const clampRb = (raw: unknown): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 64 ? Math.min(2048, Math.floor(n)) : 2048;
  };
  const clampAniso = (raw: unknown, fb = 1): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fb;
  };
  const clampSamples = (raw: unknown, fb: number): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.min(8, Math.floor(n)) : fb;
  };
  if (isWebGPU) {
    const be = tryGet(() => renderer.backend);
    const cs = tryGet(() => renderer.coordinateSystem);
    const isWebGLFallback =
      be?.isWebGLBackend === true ||
      be?.isWebGPUBackend === false ||
      (be?.isWebGPUBackend !== true && (cs === 2000 || (!be && cs !== 2001)));
    const isWebGPUBackend = !isWebGLFallback;
    const hasExt = (name: string): boolean =>
      Boolean(
        tryGet(() => be?.extensions?.has?.(name)) ||
          tryGet(() => be?.gl?.getExtension?.(name)) ||
          tryGet(() => renderer?.extensions?.has?.(name)),
      );
    // Core WebGPU guarantees renderable + filterable rgba16float; WebGLBackend requires EXT_color_buffer_(half_)float.
    const hasCbf = !isWebGPUBackend && hasExt('EXT_color_buffer_float');
    const hasCbhf = !isWebGPUBackend && hasExt('EXT_color_buffer_half_float');
    const hasHalfFloat = isWebGPUBackend ? true : hasCbf || hasCbhf;
    const rawRb = tryGet(() =>
      isWebGPUBackend
        ? be?.device?.limits?.maxTextureDimension2D
        : (be?.gl?.getParameter?.(0x84e8) ??
            be?.gl?.getParameter?.(0x0d33) ??
            renderer?.capabilities?.maxRenderbufferSize),
    );
    const rawAniso = tryGet(() =>
      typeof renderer.getMaxAnisotropy === 'function'
        ? renderer.getMaxAnisotropy()
        : typeof be?.capabilities?.getMaxAnisotropy === 'function'
          ? be.capabilities.getMaxAnisotropy()
          : typeof renderer?.capabilities?.getMaxAnisotropy === 'function'
            ? renderer.capabilities.getMaxAnisotropy()
            : undefined,
    );
    const canPostGenMip = !isWebGPUBackend && typeof tryGet(() => be?.generateMipmaps) === 'function';
    let maxSamples = 4;
    if (!isWebGPUBackend) {
      // WebGLBackend passes samples unclamped to renderbufferStorageMultisample; clamp to GL_MAX_SAMPLES (0x8d57).
      maxSamples = clampSamples(tryGet(() => be?.gl?.getParameter?.(0x8d57)), 4);
      // EXT_color_buffer_half_float alone does not guarantee RGBA16F MSAA in WebGL2.
      if (hasHalfFloat && !hasCbf) {
        const list = tryGet(() => be?.gl?.getInternalformatParameter?.(0x8d41, 0x881a, 0x80a9));
        maxSamples = list && list.length > 0 ? Math.min(maxSamples, clampSamples(list[0], 0)) : 0;
      }
      // Without post-resolve generateMipmaps, r187 WebGLBackend mipmaps unresolved MSAA textures (black/stale).
      if (!canPostGenMip) maxSamples = 0;
    }
    return {
      isWebGPU: true,
      isWebGPUBackend,
      supportsMipmapsAndMsaa: true,
      hasHalfFloat,
      maxRenderbufferSize: clampRb(rawRb),
      maxAnisotropy: clampAniso(rawAniso, isWebGPUBackend ? 16 : 1),
      maxSamples,
      needsPostResolveMipmaps: canPostGenMip,
    };
  }
  const gl2 = Boolean(tryGet(() => renderer?.capabilities?.isWebGL2));
  const hasHalfFloat =
    gl2 &&
    Boolean(
      tryGet(() => renderer?.extensions?.has?.('EXT_color_buffer_half_float')) ||
        tryGet(() => renderer?.extensions?.has?.('EXT_color_buffer_float')),
    );
  const rawAniso = tryGet(() =>
    typeof renderer?.capabilities?.getMaxAnisotropy === 'function'
      ? renderer.capabilities.getMaxAnisotropy()
      : 1,
  );
  return {
    isWebGPU: false,
    isWebGPUBackend: false,
    supportsMipmapsAndMsaa: gl2,
    hasHalfFloat,
    maxRenderbufferSize: clampRb(tryGet(() => renderer?.capabilities?.maxRenderbufferSize)),
    maxAnisotropy: clampAniso(rawAniso, 1),
    maxSamples: gl2 ? clampSamples(tryGet(() => renderer?.capabilities?.maxSamples), 8) : 0,
    needsPostResolveMipmaps: false,
  };
}

function clampMirrorNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return n < lo ? lo : n > hi ? hi : n;
}

function parseOptionalHex(raw: unknown): string | undefined {
  const s = typeof raw === 'string' && raw.length > 0 ? raw.slice(0, 16).trim() : '';
  const m = s ? HEX_COLOR_RE.exec(s) : null;
  return m ? `#${m[1]!.toLowerCase()}` : undefined;
}

function round4Clamped(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return hi;
  const r = Math.round(v / 4) * 4;
  return r < lo ? lo : r > hi ? hi : r;
}

/**
 * Computes aspect-matched `[width, height]` render-target dimensions whose
 * longest edge equals the clamped `resolution`, aligned to 4-pixel boundaries.
 * Falls back to `[res, res]` when world dimensions are absent or degenerate.
 */
export function computeMirrorRenderTargetSize(
  resolution: number,
  worldWidth: number,
  worldHeight: number,
  maxRenderbufferSize?: number,
  minDim = MIN_MIRROR_RT_DIM,
): [number, number] {
  const cap =
    typeof maxRenderbufferSize === 'number' &&
    Number.isFinite(maxRenderbufferSize) &&
    maxRenderbufferSize >= 64
      ? Math.min(2048, Math.floor(maxRenderbufferSize))
      : 2048;
  const base = Math.round(clampMirrorNum(resolution, 64, cap, 512));
  const floorDim = Math.max(16, Math.min(base, Math.round(minDim)));
  if (
    Number.isFinite(worldWidth) &&
    Number.isFinite(worldHeight) &&
    worldWidth > 1e-5 &&
    worldHeight > 1e-5
  ) {
    const aspect = worldWidth / worldHeight;
    return aspect >= 1
      ? [base, round4Clamped(base / aspect, floorDim, base)]
      : [round4Clamped(base * aspect, floorDim, base), base];
  }
  return [base, base];
}

/** Proportionally halves `[width, height]` on 4-pixel boundaries without dropping below `minDim`. */
export function halveMirrorRenderTargetSize(
  width: number,
  height: number,
  minDim = MIN_MIRROR_RT_DIM,
): [number, number] {
  const floorW = Math.min(minDim, width);
  const floorH = Math.min(minDim, height);
  return [
    round4Clamped(width * 0.5, floorW, width),
    round4Clamped(height * 0.5, floorH, height),
  ];
}

/** Estimates aggregate GPU VRAM bytes for an offscreen mirror render target. */
export function estimateMirrorRenderTargetBytes(
  width: number,
  height: number,
  samples: number,
  hasMipmaps = true,
  hasHalfFloat = true,
): number {
  const bpp = hasHalfFloat ? 8 : 4;
  const mipMult = hasMipmaps ? 1.34 : 1.0;
  return Math.max(
    0,
    Math.ceil(Math.max(0, width) * Math.max(0, height) * (bpp * mipMult + Math.max(1, samples) * (bpp + 4))),
  );
}

function computeBestFit(
  reqW: number,
  reqH: number,
  desiredSamples: number,
  hasMipmaps: boolean,
  hasHalfFloat: boolean,
  availBytes: number,
): {w: number; h: number; s: number; est: number} | null {
  let w = reqW;
  let h = reqH;
  let s = desiredSamples;
  let est = estimateMirrorRenderTargetBytes(w, h, s, hasMipmaps, hasHalfFloat);
  while (est > availBytes) {
    if (s > 0) {
      s = 0;
    } else {
      const [nw, nh] = halveMirrorRenderTargetSize(w, h, MIN_MIRROR_RT_DIM);
      if (nw === w && nh === h) break;
      w = nw;
      h = nh;
    }
    est = estimateMirrorRenderTargetBytes(w, h, s, hasMipmaps, hasHalfFloat);
  }
  return est <= availBytes ? {w, h, s, est} : null;
}

function computeDistFade(distance: number, maxDistance: number): number {
  const fadeStart = maxDistance * 0.85;
  return distance <= fadeStart
    ? 1.0
    : Math.max(0, 1 - (distance - fadeStart) / Math.max(1e-4, maxDistance - fadeStart));
}

const fmt3 = (x: number, y: number, z: number): string =>
  `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;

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
  const tint = parseOptionalHex(r.tint) ?? '#ffffff';
  const fallbackColor = parseOptionalHex(r.fallbackColor);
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
    ...(fallbackColor ? {fallbackColor} : {}),
    ...(r.occlusionCheck === true ? {occlusionCheck: true} : {}),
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
  | 'degenerate'
  | 'vram-budget'
  | 'occluded';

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

function quadUnitNormal(q: KooimaMirrorQuad): [number, number, number] | null {
  const ux = q.pb[0] - q.pa[0], uy = q.pb[1] - q.pa[1], uz = q.pb[2] - q.pa[2];
  const vx = q.pc[0] - q.pa[0], vy = q.pc[1] - q.pa[1], vz = q.pc[2] - q.pa[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  return Number.isFinite(len) && len >= 1e-8 ? [nx / len, ny / len, nz / len] : null;
}

/**
 * Conservative homogeneous clip-space check testing whether `siblingQuad` is
 * front-facing to `parentKooima.eye` (`reflect(eye, parent)`), extends onto the
 * front side of `parentQuad`, and intersects `parentKooima`'s off-axis frustum.
 */
export function isQuadVisibleInMirrorFrustum(
  parentQuad: KooimaMirrorQuad,
  parentKooima: KooimaMirrorCameraResult,
  siblingQuad: KooimaMirrorQuad,
  depthZeroToOne = false,
): boolean {
  const pn = quadUnitNormal(parentQuad);
  const sn = quadUnitNormal(siblingQuad);
  if (!pn || !sn) return false;
  const e = parentKooima.eye;
  const dEye =
    (e[0] - siblingQuad.pa[0]) * sn[0] +
    (e[1] - siblingQuad.pa[1]) * sn[1] +
    (e[2] - siblingQuad.pa[2]) * sn[2];
  if (!Number.isFinite(dEye) || dEye <= 1e-4) return false;

  const pd: [number, number, number] = [
    siblingQuad.pb[0] + siblingQuad.pc[0] - siblingQuad.pa[0],
    siblingQuad.pb[1] + siblingQuad.pc[1] - siblingQuad.pa[1],
    siblingQuad.pb[2] + siblingQuad.pc[2] - siblingQuad.pa[2],
  ];
  const corners = [siblingQuad.pa, siblingQuad.pb, siblingQuad.pc, pd];
  let anyInFront = false;
  for (const c of corners) {
    if (
      (c[0] - parentQuad.pa[0]) * pn[0] +
        (c[1] - parentQuad.pa[1]) * pn[1] +
        (c[2] - parentQuad.pa[2]) * pn[2] >
      1e-4
    ) {
      anyInFront = true;
      break;
    }
  }
  if (!anyInFront) return false;

  const vp = mulMat4ColMajor(parentKooima.projectionMatrix, parentKooima.viewMatrix);
  let outL = 0, outR = 0, outB = 0, outT = 0, outN = 0, outF = 0;
  for (const c of corners) {
    const x = vp[0]! * c[0] + vp[4]! * c[1] + vp[8]! * c[2] + vp[12]!;
    const y = vp[1]! * c[0] + vp[5]! * c[1] + vp[9]! * c[2] + vp[13]!;
    const z = vp[2]! * c[0] + vp[6]! * c[1] + vp[10]! * c[2] + vp[14]!;
    const w = vp[3]! * c[0] + vp[7]! * c[1] + vp[11]! * c[2] + vp[15]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
      return false;
    }
    if (x + w < 0) outL++;
    if (w - x < 0) outR++;
    if (y + w < 0) outB++;
    if (w - y < 0) outT++;
    if ((depthZeroToOne ? z : z + w) < 0) outN++;
    if (w - z < 0) outF++;
  }
  return outL < 4 && outR < 4 && outB < 4 && outT < 4 && outN < 4 && outF < 4;
}

/**
 * Computes the exact depth-2 Kooima off-axis camera for `siblingQuad` viewed
 * from `parentKooima.eye` (`eye = reflect(reflect(realEye, parent), sibling)`).
 * Returns `null` when `siblingQuad` is culled or back-facing from the virtual eye.
 */
export function computeDepth2SiblingKooimaCamera(
  parentKooima: KooimaMirrorCameraResult,
  parentQuad: KooimaMirrorQuad,
  siblingQuad: KooimaMirrorQuad,
  siblingClipBias = 0.003,
  far = 100.0,
  depthZeroToOne = false,
): KooimaMirrorCameraResult | null {
  if (!isQuadVisibleInMirrorFrustum(parentQuad, parentKooima, siblingQuad, depthZeroToOne)) {
    return null;
  }
  return computeKooimaMirrorCamera(
    parentKooima.eye,
    siblingQuad.pa,
    siblingQuad.pb,
    siblingQuad.pc,
    siblingClipBias,
    far,
    depthZeroToOne,
  );
}

/** Reflects an already-reflected parent camera pose across a sibling mirror plane (non-quad fallback). */
export function computeDepth2ReflectedCameraTransform(
  parentPose: ReflectedCameraPose,
  siblingCenter: readonly [number, number, number],
  siblingNormal: readonly [number, number, number],
): ReflectedCameraPose {
  return computeReflectedCameraTransform(
    parentPose.position,
    [
      parentPose.target[0] - parentPose.position[0],
      parentPose.target[1] - parentPose.position[1],
      parentPose.target[2] - parentPose.position[2],
    ],
    parentPose.up,
    siblingCenter,
    siblingNormal,
  );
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
  const distFade = computeDistFade(distance, options.maxDistance);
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

  const pushPt = (px: number, py: number, pz: number) => {
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
    const pu = px * u.x + py * u.y + pz * u.z;
    const pv = px * v.x + py * v.y + pz * v.z;
    const pn = px * n.x + py * n.y + pz * n.z;
    if (pu < uMin) uMin = pu;
    if (pu > uMax) uMax = pu;
    if (pv < vMin) vMin = pv;
    if (pv > vMax) vMax = pv;
    if (pn > nMax) nMax = pn;
    count++;
  };

  const pos = geom.attributes?.position;
  if (pos && pos.count >= 3 && typeof pos.getX === 'function') {
    for (let i = 0; i < pos.count; i++) pushPt(pos.getX(i), pos.getY(i), pos.getZ(i));
  } else {
    if (!geom.boundingBox && typeof geom.computeBoundingBox === 'function') {
      geom.computeBoundingBox();
    }
    const bb = geom.boundingBox;
    if (bb) {
      for (const px of [bb.min.x, bb.max.x]) {
        for (const py of [bb.min.y, bb.max.y]) {
          for (const pz of [bb.min.z, bb.max.z]) pushPt(px, py, pz);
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

interface Depth2PoolEntry {
  readonly rt: WebGLRenderTarget;
  readonly w: number;
  readonly h: number;
  readonly s: number;
  readonly mip: boolean;
  readonly hf: boolean;
  readonly aniso: number;
  readonly bytes: number;
  readonly tm: Matrix4;
  wgMat: WebGPUPlanarMirrorMaterialHandle | null;
  lastF: number;
  busy: boolean;
}

interface Depth2SiblingPlan {
  readonly idx: number;
  readonly rec: MirrorRecord;
  readonly k: KooimaMirrorCameraResult | null;
  readonly pose: ReflectedCameraPose | null;
}

interface MirrorRecord {
  readonly mesh: Mesh;
  readonly options: PlanarMirrorOptions;
  readonly originalMaterial: Material | Material[];
  readonly ln: Vector3;
  readonly lq: LocalMirrorQuad | null;
  readonly tint: Color;
  readonly fb: Color;
  readonly side: Side;
  renderTarget: WebGLRenderTarget | null;
  mirrorMaterial: ShaderMaterial | null;
  fbMat: ShaderMaterial | null;
  wgMat: WebGPUPlanarMirrorMaterialHandle | null;
  wgFbMat: WebGPUPlanarMirrorFallbackHandle | null;
  tm: Matrix4;
  usingMirrorMat: boolean;
  vram: number;
  rqW: number;
  rqH: number;
  alS: number;
  alMip: boolean;
  alHf: boolean;
  alAniso: number;
  deg: boolean;
  lastF: number;
  hasR: boolean;
  lEx: number;
  lEy: number;
  lEz: number;
  lFar: number;
  lRev: number;
  lQS: string;
  lPS: string;
  d2SkA: number;
  fAct: boolean;
  fFb: PlanarMirrorFallbackReason | undefined;
  fDist: number;
  fQ: KooimaMirrorQuad | null;
  fW: number;
  fH: number;
  fK: KooimaMirrorCameraResult | null;
  fSig: string;
  fFade: number;
  fWN: Vector3;
  fC: [number, number, number];
  fN: [number, number, number];
  oV: boolean;
  oR: boolean;
  oX: number;
  oY: number;
  oZ: number;
  oS: string;
  oE: number;
  oO: number;
  oB: OccMeshEntry | null;
  oRB: Array<OccMeshEntry | null>;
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
uniform float uTexelSizeY;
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
      vec2 r = uRoughness * vec2(uTexelSize, uTexelSizeY) * 6.0;
      vec3 blur = refl * 0.4;
      blur += texture2D(tDiffuse, clamp(uv + vec2( r.x,  r.y), 0.001, 0.999)).rgb * 0.15;
      blur += texture2D(tDiffuse, clamp(uv + vec2(-r.x,  r.y), 0.001, 0.999)).rgb * 0.15;
      blur += texture2D(tDiffuse, clamp(uv + vec2( r.x, -r.y), 0.001, 0.999)).rgb * 0.15;
      blur += texture2D(tDiffuse, clamp(uv + vec2(-r.x, -r.y), 0.001, 0.999)).rgb * 0.15;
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

const NEUTRAL_FALLBACK_VERT_SHADER = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const NEUTRAL_FALLBACK_FRAG_SHADER = /* glsl */ `
uniform vec3 uColor;
void main() {
  gl_FragColor = vec4(uColor, 1.0);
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
  private readonly _maxVramBytes: number;
  private readonly _maxInactiveFrames: number;
  private readonly wgProv?: WebGPUNodeShaderProvider;
  private lastRenderer: unknown = null;
  private mirrors: MirrorRecord[] = [];
  private depth2Pool: Depth2PoolEntry[] = [];
  private _lastActiveCount = 0;
  private _lastRenderedCount = 0;
  private _evictionCount = 0;
  private frameSeq = 0;
  private sceneRevision = 1;
  private lastVisibilityMask = -1;
  private throttleCursor = 0;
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
  private occRay: Raycaster | null = null;
  private readonly occInv: Matrix4;
  private readonly occHits: Intersection[] = [];
  private readonly occStack: Object3D[] = [];
  private readonly occMap = new WeakMap<object, OccMeshEntry>();
  private readonly occEnt: OccMeshEntry[] = [];
  private readonly occUnb: OccMeshEntry[] = [];
  private occTlas: OccTlas | null = null;
  private occTlasD = true;
  private occEpoch = 0;
  private occStamp = 0;
  private occSFrame = -1;
  private occSScene: Scene | null = null;
  private occSRev = -1;
  private readonly occSt: PlanarMirrorOcclusionStats = {
    queries: 0, cacheHits: 0, blockerHits: 0, raysCast: 0,
    meshTests: 0, triTests: 0, bvhBuilds: 0, tlasBuilds: 0,
  };

  constructor(threeDeps: PlanarMirrorThreeDeps, config?: PlanarMirrorControllerConfig) {
    if (!threeDeps) {
      throw new TypeError(
        'PlanarMirrorControllerCore requires a PlanarMirrorThreeDeps object',
      );
    }
    this.three = threeDeps;
    this._maxVramBytes =
      typeof config?.maxVramBytes === 'number' &&
      Number.isFinite(config.maxVramBytes) &&
      config.maxVramBytes > 0
        ? Math.max(1, Math.floor(config.maxVramBytes))
        : MAX_PLANAR_MIRROR_VRAM_BYTES;
    this._maxInactiveFrames =
      typeof config?.maxInactiveFrames === 'number' &&
      Number.isFinite(config.maxInactiveFrames) &&
      config.maxInactiveFrames >= 0
        ? Math.floor(config.maxInactiveFrames)
        : DEFAULT_MAX_INACTIVE_MIRROR_FRAMES;
    this.wgProv = config?.webgpuShaderProvider;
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
    this.occInv = new threeDeps.Matrix4();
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

  /** Current aggregate estimated GPU VRAM (bytes) across all live and pooled mirror targets. */
  public get vramUsageBytes(): number {
    return this.allocatedVramBytes;
  }

  /** Configured aggregate VRAM ceiling in bytes (default 64 MiB). */
  public get maxVramBytes(): number {
    return this._maxVramBytes;
  }

  /** Cumulative number of inactive mirror / pooled scratch render targets evicted since init/dispose. */
  public get evictionCount(): number {
    return this._evictionCount;
  }

  /** Cumulative diagnostic counters for accelerated 5-ray mirror occlusion checks. */
  public get occlusionStats(): Readonly<PlanarMirrorOcclusionStats> {
    return this.occSt;
  }

  /**
   * Marks all cached mirror reflections dirty so the next `render()` redraws
   * them even if the camera eye has not translated. Call on scene transforms,
   * animations, material/variant swaps, or daylight/mood updates.
   */
  public invalidate(): void {
    this.sceneRevision++;
  }

  /** Immediately releases render targets held by currently inactive mirrors and idle scratch entries (returns total released RTs). */
  public releaseInactiveTargets(): number {
    let released = 0;
    for (const rec of this.mirrors) {
      if (!rec.fAct && rec.renderTarget) {
        this.releaseMirrorRenderTarget(rec, true);
        released++;
      }
    }
    for (let i = this.depth2Pool.length - 1; i >= 0; i--) {
      if (!this.depth2Pool[i]!.busy) {
        this.disposePoolEntryAt(i, true);
        released++;
      }
    }
    return released;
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
      let fallbackColor: Color;
      if (opts.fallbackColor) {
        fallbackColor = new this.three.Color(opts.fallbackColor);
      } else {
        fallbackColor = new this.three.Color(0.75, 0.78, 0.82);
        const matColor = (singleMat as {color?: Color} | undefined)?.color;
        if (matColor && typeof matColor.r === 'number') {
          fallbackColor.copy(matColor).multiplyScalar(0.75);
        }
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
        ln: localNormal,
        lq: localQuad,
        tint: new this.three.Color(opts.tint),
        fb: fallbackColor,
        side,
        renderTarget: null,
        mirrorMaterial: null,
        fbMat: null,
        wgMat: null,
        wgFbMat: null,
        tm: new this.three.Matrix4(),
        usingMirrorMat: false,
        vram: 0,
        rqW: 0,
        rqH: 0,
        alS: 0,
        alMip: false,
        alHf: false,
        alAniso: 1,
        deg: false,
        lastF: -1,
        hasR: false,
        lEx: NaN,
        lEy: NaN,
        lEz: NaN,
        lFar: NaN,
        lRev: 0,
        lQS: '',
        lPS: '',
        d2SkA: -1,
        fAct: false,
        fFb: undefined,
        fDist: Infinity,
        fQ: null,
        fW: 0,
        fH: 0,
        fK: null,
        fSig: '',
        fFade: 1,
        fWN: new this.three.Vector3(0, 0, 1),
        fC: [0, 0, 0],
        fN: [0, 0, 1],
        oV: false, oR: false, oX: NaN, oY: NaN, oZ: NaN, oS: '', oE: -1, oO: 0,
        oB: null, oRB: [null, null, null, null, null],
      });
    });
    return this.mirrors.length;
  }

  private restoreOriginal(rec: MirrorRecord): void {
    if (rec.usingMirrorMat) {
      rec.mesh.material = rec.originalMaterial;
      rec.usingMirrorMat = false;
    }
  }

  private resolveTargetSpec(
    res: number,
    ww: number,
    wh: number,
    samples: number,
    aniso: number,
    caps: PlanarMirrorRendererCaps,
  ): [number, number, number, number] {
    const [rw, rh] = computeMirrorRenderTargetSize(
      res,
      ww,
      wh,
      caps.maxRenderbufferSize,
      MIN_MIRROR_RT_DIM,
    );
    let ds = caps.supportsMipmapsAndMsaa ? Math.min(samples, caps.maxSamples) : 0;
    if (caps.isWebGPUBackend) {
      // Core WebGPU render targets only support 1x (0) or 4x MSAA.
      ds = ds >= 4 ? 4 : 0;
    } else if (Math.max(rw, rh) > 1024 && ds > 4) {
      ds = 4;
    }
    return [rw, rh, ds, caps.supportsMipmapsAndMsaa ? Math.min(aniso, caps.maxAnisotropy) : 1];
  }

  private createMirrorRenderTarget(
    width: number,
    height: number,
    samples: number,
    caps: PlanarMirrorRendererCaps,
    anisotropy: number,
  ): WebGLRenderTarget {
    const mip = caps.supportsMipmapsAndMsaa;
    const rt = new this.three.WebGLRenderTarget(width, height, {
      minFilter: mip ? this.three.LinearMipmapLinearFilter : this.three.LinearFilter,
      magFilter: this.three.LinearFilter,
      generateMipmaps: mip,
      type: caps.hasHalfFloat ? this.three.HalfFloatType : this.three.UnsignedByteType,
      samples,
    });
    if (rt.texture) {
      rt.texture.generateMipmaps = mip;
      rt.texture.anisotropy = anisotropy;
      // Three.js r187 WebGLBackend runs generateMipmaps BEFORE _resolveRenderTarget;
      // disable pre-resolve auto-update (still allocating mip storage) and call
      // backend.generateMipmaps(rt.texture) right after renderer.render().
      if (caps.needsPostResolveMipmaps && mip && samples > 0) {
        (rt.texture as unknown as {mipmapsAutoUpdate?: boolean}).mipmapsAutoUpdate = false;
      }
    }
    return rt;
  }

  private ensureMirrorMaterial(rec: MirrorRecord): ShaderMaterial {
    if (!rec.mirrorMaterial) {
      rec.mirrorMaterial = new this.three.ShaderMaterial({
        uniforms: {
          tDiffuse: {value: rec.renderTarget?.texture ?? null},
          uTextureMatrix: {value: rec.tm},
          uTint: {value: rec.tint},
          uFallbackColor: {value: rec.fb},
          uWorldNormal: {value: new this.three.Vector3(0, 0, 1)},
          uRoughness: {value: rec.options.roughness},
          uDistFade: {value: 1.0},
          uTexelSize: {value: 1.0 / Math.max(1, rec.renderTarget?.width ?? rec.options.resolution)},
          uTexelSizeY: {value: 1.0 / Math.max(1, rec.renderTarget?.height ?? rec.options.resolution)},
        },
        vertexShader: MIRROR_VERT_SHADER,
        fragmentShader: MIRROR_FRAG_SHADER,
        side: rec.side,
      });
    }
    return rec.mirrorMaterial;
  }

  private ensureNeutralFallbackMaterial(
    rec: MirrorRecord,
    color: Color,
    wgProv?: WebGPUNodeShaderProvider,
  ): Material {
    if (wgProv?.createPlanarMirrorFallbackMaterial) {
      if (!rec.wgFbMat) {
        rec.wgFbMat = wgProv.createPlanarMirrorFallbackMaterial(color, rec.side);
      } else {
        rec.wgFbMat.setColor(color, rec.side);
      }
      return rec.wgFbMat.material as Material;
    }
    if ((this.lastRenderer as {isWebGPURenderer?: boolean} | null)?.isWebGPURenderer) {
      return rec.originalMaterial as Material;
    }
    if (!rec.fbMat) {
      rec.fbMat = new this.three.ShaderMaterial({
        uniforms: {uColor: {value: new this.three.Color().copy(color)}},
        vertexShader: NEUTRAL_FALLBACK_VERT_SHADER,
        fragmentShader: NEUTRAL_FALLBACK_FRAG_SHADER,
        side: rec.side,
      });
    } else {
      rec.fbMat.uniforms.uColor.value.copy(color);
    }
    return rec.fbMat;
  }

  private releaseMirrorRenderTarget(rec: MirrorRecord, countAsEviction: boolean): void {
    this.restoreOriginal(rec);
    if (rec.mirrorMaterial?.uniforms?.tDiffuse) rec.mirrorMaterial.uniforms.tDiffuse.value = null;
    if (rec.wgMat) {
      rec.wgMat.dispose();
      rec.wgMat = null;
    }
    if (rec.vram > 0) this.allocatedVramBytes = Math.max(0, this.allocatedVramBytes - rec.vram);
    if (rec.renderTarget) {
      rec.renderTarget.dispose();
      rec.renderTarget = null;
      if (countAsEviction) this._evictionCount++;
    }
    rec.vram = rec.rqW = rec.rqH = rec.alS = 0;
    rec.alAniso = 1;
    rec.alMip = rec.alHf = rec.deg = rec.hasR = false;
    rec.lPS = '';
    rec.d2SkA = -1;
  }

  private disposePoolEntryAt(index: number, countAsEviction: boolean): void {
    const entry = this.depth2Pool.splice(index, 1)[0]!;
    if (entry.bytes > 0) this.allocatedVramBytes = Math.max(0, this.allocatedVramBytes - entry.bytes);
    entry.wgMat?.dispose();
    entry.wgMat = null;
    entry.rt.dispose();
    if (countAsEviction) this._evictionCount++;
  }

  private computeAvailableBytes(excludeRec?: MirrorRecord): number {
    let freeable = excludeRec ? excludeRec.vram : 0;
    for (const m of this.mirrors) {
      if (m !== excludeRec && !m.fAct && m.renderTarget) freeable += m.vram;
    }
    for (const e of this.depth2Pool) {
      if (!e.busy) freeable += e.bytes;
    }
    return Math.max(0, this._maxVramBytes - (this.allocatedVramBytes - freeable));
  }

  /**
   * Evicts least-recently-used inactive mirror render targets and idle pooled
   * scratch targets until `neededBytes` fits under `_maxVramBytes`.
   */
  private evictLruForBytes(neededBytes: number, excludeRec?: MirrorRecord): void {
    while (this.allocatedVramBytes + neededBytes > this._maxVramBytes) {
      let bestMirror: MirrorRecord | null = null;
      let bestPoolIdx = -1;
      let bestFrame = Infinity;
      let bestBytes = -1;
      for (const m of this.mirrors) {
        if (m === excludeRec || m.fAct || !m.renderTarget) continue;
        if (m.lastF < bestFrame || (m.lastF === bestFrame && m.vram > bestBytes)) {
          bestFrame = m.lastF;
          bestBytes = m.vram;
          bestMirror = m;
          bestPoolIdx = -1;
        }
      }
      for (let i = 0; i < this.depth2Pool.length; i++) {
        const e = this.depth2Pool[i]!;
        if (e.busy) continue;
        if (e.lastF < bestFrame || (e.lastF === bestFrame && e.bytes > bestBytes)) {
          bestFrame = e.lastF;
          bestBytes = e.bytes;
          bestMirror = null;
          bestPoolIdx = i;
        }
      }
      if (bestMirror) this.releaseMirrorRenderTarget(bestMirror, true);
      else if (bestPoolIdx >= 0) this.disposePoolEntryAt(bestPoolIdx, true);
      else break;
    }
  }

  private ensureMirrorResources(
    rec: MirrorRecord,
    caps: PlanarMirrorRendererCaps,
    wgProv?: WebGPUNodeShaderProvider,
    resScale = 1,
    maxSamplesCap = 8,
  ): boolean {
    if (caps.isWebGPU && !wgProv?.createPlanarMirrorMaterial) return false;
    const o = rec.options;
    const [rqW, rqH, ds, aniso] = this.resolveTargetSpec(
      o.resolution * resScale,
      rec.fW,
      rec.fH,
      Math.min(o.samples, maxSamplesCap),
      o.anisotropy,
      caps,
    );
    const mip = caps.supportsMipmapsAndMsaa;
    const hf = caps.hasHalfFloat;
    const best = computeBestFit(rqW, rqH, ds, mip, hf, this.computeAvailableBytes(rec));

    const hasMat = caps.isWebGPU ? Boolean(rec.wgMat) : Boolean(rec.mirrorMaterial);
    if (rec.renderTarget) {
      const aspectChanged = Math.abs(rqW - rec.rqW) > 4 || Math.abs(rqH - rec.rqH) > 4;
      const formatChanged =
        rec.alHf !== hf ||
        rec.alMip !== mip ||
        (caps.isWebGPU && rec.alAniso !== aniso) ||
        rec.alS > ds ||
        (best !== null && best.s > rec.alS) ||
        (caps.isWebGPUBackend && rec.alS !== 0 && rec.alS !== 4);
      const canUpgrade =
        rec.deg &&
        best !== null &&
        (best.w > rec.renderTarget.width || best.h > rec.renderTarget.height || best.s > rec.alS);
      if (hasMat && !aspectChanged && !formatChanged && !canUpgrade) {
        rec.lastF = this.frameSeq;
        return true;
      }
      this.releaseMirrorRenderTarget(rec, false);
    }
    if (!best) return false;
    this.evictLruForBytes(best.est, rec);
    if (this.allocatedVramBytes + best.est > this._maxVramBytes) return false;

    try {
      rec.renderTarget = this.createMirrorRenderTarget(best.w, best.h, best.s, caps, aniso);
      rec.vram = best.est;
      rec.rqW = rqW;
      rec.rqH = rqH;
      rec.alS = best.s;
      rec.alMip = mip;
      rec.alHf = hf;
      rec.alAniso = aniso;
      rec.deg = best.w < rqW || best.h < rqH || best.s < ds;
      rec.lastF = this.frameSeq;
      this.allocatedVramBytes += best.est;
      if (caps.isWebGPU && wgProv?.createPlanarMirrorMaterial) {
        rec.wgMat = wgProv.createPlanarMirrorMaterial(rec.renderTarget.texture, rec.side);
      } else {
        this.ensureMirrorMaterial(rec);
      }
      return true;
    } catch {
      this.releaseMirrorRenderTarget(rec, false);
      return false;
    }
  }

  private acquireDepth2Target(
    parentRec: MirrorRecord,
    sibRec: MirrorRecord,
    caps: PlanarMirrorRendererCaps,
    resScale = 1,
    maxSamplesCap = 8,
  ): Depth2PoolEntry | null {
    const po = parentRec.options;
    const so = sibRec.options;
    const [rqW, rqH, ds, aniso] = this.resolveTargetSpec(
      Math.min(po.resolution, so.resolution) * resScale,
      sibRec.fW,
      sibRec.fH,
      Math.min(po.samples, so.samples, maxSamplesCap),
      Math.min(po.anisotropy, so.anisotropy),
      caps,
    );
    const mip = caps.supportsMipmapsAndMsaa;
    const hf = caps.hasHalfFloat;
    const best = computeBestFit(rqW, rqH, ds, mip, hf, this.computeAvailableBytes());
    if (!best) return null;

    // Exact idle pool match for the best fit allowed by current available VRAM (no stale-res lock-in).
    // On WebGPURenderer, GPU samplers are immutable post-creation without destroying the RT, so match aniso.
    for (const e of this.depth2Pool) {
      if (
        !e.busy &&
        e.w === best.w &&
        e.h === best.h &&
        e.s === best.s &&
        e.mip === mip &&
        e.hf === hf &&
        (!caps.isWebGPU || e.aniso === aniso)
      ) {
        e.busy = true;
        e.lastF = this.frameSeq;
        if (!caps.isWebGPU && e.rt.texture) e.rt.texture.anisotropy = aniso;
        return e;
      }
    }

    this.evictLruForBytes(best.est);
    if (this.allocatedVramBytes + best.est > this._maxVramBytes) return null;
    try {
      const entry: Depth2PoolEntry = {
        rt: this.createMirrorRenderTarget(best.w, best.h, best.s, caps, aniso),
        w: best.w,
        h: best.h,
        s: best.s,
        mip,
        hf,
        aniso,
        bytes: best.est,
        tm: new this.three.Matrix4(),
        wgMat: null,
        lastF: this.frameSeq,
        busy: true,
      };
      this.allocatedVramBytes += best.est;
      this.depth2Pool.push(entry);
      return entry;
    } catch {
      return null;
    }
  }

  private configureVirtualCameraForRecord(
    rec: MirrorRecord,
    perspCam: PerspectiveCamera,
    camPosArr: readonly [number, number, number],
    camFwdArr: readonly [number, number, number],
    camUpArr: readonly [number, number, number],
    depthZeroToOne: boolean,
    coordinateSystem?: number,
    kooimaOverride?: KooimaMirrorCameraResult | null,
    outTextureMatrix?: Matrix4,
    poseOverride?: ReflectedCameraPose | null,
  ): void {
    const texMat = outTextureMatrix ?? rec.tm;
    const vc = this.virtualCamera;
    vc.layers.mask = perspCam.layers.mask;
    // Match renderer coordinateSystem so WebGPURenderer does not overwrite custom projectionMatrix.
    const vcCoord = vc as unknown as {coordinateSystem?: number};
    if (coordinateSystem !== undefined) {
      vcCoord.coordinateSystem = coordinateSystem;
    } else if (typeof vcCoord.coordinateSystem === 'number') {
      vcCoord.coordinateSystem = depthZeroToOne ? 2001 : 2000;
    }
    const k = kooimaOverride !== undefined ? kooimaOverride : rec.fK;
    if (k) {
      vc.near = k.near;
      vc.far = k.far;
      vc.matrixAutoUpdate = vc.matrixWorldAutoUpdate = false;
      vc.matrixWorldInverse.fromArray(k.viewMatrix);
      vc.matrixWorld.copy(vc.matrixWorldInverse).invert();
      vc.matrix.copy(vc.matrixWorld);
      vc.matrixWorld.decompose(vc.position, vc.quaternion, vc.scale);
      vc.projectionMatrix.fromArray(k.projectionMatrix);
      vc.projectionMatrixInverse.copy(vc.projectionMatrix).invert();
      texMat.fromArray(k.textureMatrix);
      return;
    }

    const pose =
      poseOverride ?? computeReflectedCameraTransform(camPosArr, camFwdArr, camUpArr, rec.fC, rec.fN);
    vc.matrixAutoUpdate = vc.matrixWorldAutoUpdate = true;
    vc.fov = perspCam.fov;
    vc.aspect = perspCam.aspect;
    vc.near = perspCam.near;
    vc.far = perspCam.far;
    vc.zoom = perspCam.zoom;
    vc.position.set(pose.position[0], pose.position[1], pose.position[2]);
    vc.up.copy(this.tmpUp.set(pose.up[0], pose.up[1], pose.up[2]));
    vc.lookAt(this.tmpTarget.set(pose.target[0], pose.target[1], pose.target[2]));
    vc.updateMatrixWorld(true);
    vc.updateProjectionMatrix();

    vc.projectionMatrix.fromArray(
      applyObliqueClipPlane(
        vc.projectionMatrix.elements,
        vc.matrixWorldInverse.elements,
        rec.fC,
        rec.fN,
        rec.options.clipBias,
        depthZeroToOne,
      ),
    );
    vc.projectionMatrixInverse.copy(vc.projectionMatrix).invert();
    texMat.copy(this.biasMatrix).multiply(vc.projectionMatrix).multiply(vc.matrixWorldInverse);
  }

  private bindMirrorDisplayMaterial(
    rec: MirrorRecord,
    rt: WebGLRenderTarget,
    texMat: Matrix4,
    distFade: number,
    wgProv?: WebGPUNodeShaderProvider,
    poolEntry?: Depth2PoolEntry,
  ): void {
    const tx = 1.0 / Math.max(1, rt.width);
    const ty = 1.0 / Math.max(1, rt.height);
    if (wgProv?.createPlanarMirrorMaterial) {
      // Dedicated per-pool-entry NodeMaterial prevents uniform/binding aliasing with primary pass.
      const handle = poolEntry
        ? (poolEntry.wgMat ??= wgProv.createPlanarMirrorMaterial(rt.texture, rec.side))
        : (rec.wgMat ??= wgProv.createPlanarMirrorMaterial(rt.texture, rec.side));
      handle.setParams(
        rt.texture,
        texMat.elements,
        rec.tint,
        rec.fb,
        rec.fWN,
        rec.options.roughness,
        distFade,
        tx,
        ty,
        rec.side,
      );
      rec.mesh.material = handle.material as Material;
      rec.usingMirrorMat = true;
      return;
    }
    if ((this.lastRenderer as {isWebGPURenderer?: boolean} | null)?.isWebGPURenderer) {
      this.restoreOriginal(rec);
      return;
    }
    const mat = this.ensureMirrorMaterial(rec);
    const u = mat.uniforms;
    u.tDiffuse.value = rt.texture;
    u.uTextureMatrix.value = texMat;
    u.uTexelSize.value = tx;
    u.uTexelSizeY.value = ty;
    u.uDistFade.value = distFade;
    u.uRoughness.value = rec.options.roughness;
    u.uWorldNormal.value.copy(rec.fWN);
    rec.mesh.material = mat;
    rec.usingMirrorMat = true;
  }

  /**
   * Swaps all mirrors to their depth-termination fallback (`m.fallbackColor ??
   * activeSib.fallbackColor ?? parentRec.fallbackColor`, otherwise PMREM
   * `originalMaterial`), respecting each mirror's `side` and never hiding siblings.
   */
  private applySiblingFallbackMaterials(
    parentRec: MirrorRecord,
    activeSib?: MirrorRecord,
    wgProv?: WebGPUNodeShaderProvider,
  ): void {
    const defCol = activeSib?.options.fallbackColor
      ? activeSib.fb
      : parentRec.options.fallbackColor
        ? parentRec.fb
        : null;
    for (const m of this.mirrors) {
      const col = m.options.fallbackColor ? m.fb : defCol;
      if (col) {
        m.mesh.material = this.ensureNeutralFallbackMaterial(m, col, wgProv);
        m.usingMirrorMat = true;
      } else {
        this.restoreOriginal(m);
      }
    }
  }

  private planDepth2Siblings(
    parentIdx: number,
    parentRec: MirrorRecord,
    effectiveVis: readonly boolean[],
    camPosArr: readonly [number, number, number],
    camFwdArr: readonly [number, number, number],
    camUpArr: readonly [number, number, number],
    far: number,
    depthZeroToOne: boolean,
  ): Depth2SiblingPlan[] {
    if (parentRec.options.maxBounces < 2) return [];
    const plans: Depth2SiblingPlan[] = [];
    let parentPose: ReflectedCameraPose | null = null;
    for (let j = 0; j < this.mirrors.length; j++) {
      if (j === parentIdx || !effectiveVis[j]) continue;
      const sib = this.mirrors[j]!;
      if (!sib.fAct && !(sib.fFb === 'back-facing' && sib.fDist <= sib.options.maxDistance)) {
        continue;
      }
      if (parentRec.fK && parentRec.fQ && sib.fQ) {
        const k = computeDepth2SiblingKooimaCamera(
          parentRec.fK,
          parentRec.fQ,
          sib.fQ,
          sib.options.clipBias,
          far,
          depthZeroToOne,
        );
        if (k) plans.push({idx: j, rec: sib, k, pose: null});
      } else {
        parentPose ??= computeReflectedCameraTransform(
          camPosArr,
          camFwdArr,
          camUpArr,
          parentRec.fC,
          parentRec.fN,
        );
        const sn = sib.fN;
        const sc = sib.fC;
        const pn = parentRec.fN;
        const pc = parentRec.fC;
        const inFront = (sc[0] - pc[0]) * pn[0] + (sc[1] - pc[1]) * pn[1] + (sc[2] - pc[2]) * pn[2];
        const dEye =
          (parentPose.position[0] - sc[0]) * sn[0] +
          (parentPose.position[1] - sc[1]) * sn[1] +
          (parentPose.position[2] - sc[2]) * sn[2];
        if (!Number.isFinite(inFront) || inFront <= 1e-4 || !Number.isFinite(dEye) || dEye <= 1e-4) {
          continue;
        }
        if (sib.fQ) {
          const k = computeKooimaMirrorCamera(
            parentPose.position,
            sib.fQ.pa,
            sib.fQ.pb,
            sib.fQ.pc,
            sib.options.clipBias,
            far,
            depthZeroToOne,
          );
          if (k) plans.push({idx: j, rec: sib, k, pose: null});
        } else {
          plans.push({
            idx: j,
            rec: sib,
            k: null,
            pose: computeDepth2ReflectedCameraTransform(parentPose, sc, sn),
          });
        }
      }
    }
    return plans;
  }

  // tslint:disable-next-line:no-any
  private static encOccMat(m: any): number {
    if (!m || m.visible === false || m.colorWrite === false ||
        (m.transparent && (m.opacity ?? 1) < 0.99) || m.transmission > 0.01) return 0;
    return 1 | ((m.side === 1 ? 1 : m.side === 2 ? 2 : 0) << 1) | (m.clippingPlanes?.length ? 8 : 0);
  }

  // tslint:disable-next-line:no-any
  private static isNoOcc(o: any): boolean {
    const ho = Object.prototype.hasOwnProperty;
    for (let c = o, d = 0; c && d < 64; d++, c = c.parent) {
      const u = c.userData;
      if (u && typeof u === 'object') {
        if (ho.call(u, 'noOcclusion') && typeof u.noOcclusion === 'boolean') return u.noOcclusion;
        const x = ho.call(u, 'xr') ? u.xr : null;
        if (x && typeof x === 'object' && ho.call(x, 'noOcclusion') && typeof x.noOcclusion === 'boolean') return x.noOcclusion;
      }
    }
    return false;
  }

  // tslint:disable-next-line:no-any
  private static isFolMat(m: any): boolean {
    return Boolean(!m || m.transparent || m.alphaTest > 0 || m.alphaMap || m.transmission > 0.01);
  }

  private syncOccScene(scene: Scene): void {
    this.occSFrame = this.frameSeq;
    const st = ++this.occStamp;
    let chg = this.occSScene !== scene || this.occSRev !== this.sceneRevision;
    this.occSScene = scene;
    this.occSRev = this.sceneRevision;
    const ent = this.occEnt, unb = this.occUnb, stk = this.occStack;
    let n = 0, nu = 0, hasDyn = false;
    stk.length = 0;
    stk.push(scene);
    const enc = PlanarMirrorControllerCore.encOccMat;
    const isFol = PlanarMirrorControllerCore.isFolMat;

    while (stk.length > 0) {
      // tslint:disable-next-line:no-any
      const o = stk.pop() as any;
      if (!o || !o.visible) continue;
      if (o.isMesh && o.material && !PlanarMirrorControllerCore.isNoOcc(o)) {
        const mat = o.material, mm = Array.isArray(mat);
        // Cross-platform 64-instance cap (Web/Rust/iOS/Android): denser scatters & foliage materials skip occlusion.
        const skipInst = o.isInstancedMesh && (
          !(o.count > 0 && o.count <= 64) ||
          (mm ? (!mat.length || mat.some(isFol)) : isFol(mat))
        );
        let c0 = 0, mask = 0;
        if (!skipInst) {
          if (mm) { for (let k = 0; k < mat.length; k++) mask |= enc(mat[k]); }
          else mask = c0 = enc(mat);
        }
        if (mask & 1) {
          let e = this.occMap.get(o);
          if (!e) {
            e = {
              o, st: 0, g: null, p: null, pv: -1, ix: null, iv: -1, nv: -1, ds: 0, dc: Infinity,
              mm: false, c0: 0, mc: [], gs: [], fb: false, dy: false, ok: false, hl: false,
              bd: false, hm: false, mw: new Float64Array(12), im: new Float64Array(16),
              lb: new Float64Array(6), wb: new Float64Array(6), bv: null,
            };
            this.occMap.set(o, e);
            chg = true;
          }
          e.st = st;
          if (e.mm !== mm) { e.mm = mm; e.bv = null; chg = true; }
          if (mm) {
            if (e.mc.length !== mat.length) { e.mc.length = mat.length; chg = true; }
            for (let k = 0; k < mat.length; k++) {
              const c = enc(mat[k]);
              if (e.mc[k] !== c) { e.mc[k] = c; chg = true; }
            }
          } else if (e.c0 !== c0) { e.c0 = c0; chg = true; }

          const g = o.geometry ?? null, p = g?.attributes?.position ?? null, ix = g?.index ?? null;
          const pv: number = p?.version ?? 0, iv: number = ix?.version ?? 0;
          const nv = o.isInstancedMesh ? (o.instanceMatrix?.version ?? 0) * 4294967296 + ((o.count ?? 0) >>> 0) : -1;
          const ds: number = g?.drawRange?.start ?? 0, dc: number = g?.drawRange?.count ?? Infinity;
          const me: ArrayLike<number> | undefined = o.matrixWorld?.elements;
          const nonAff = !me || me[3] !== 0 || me[7] !== 0 || me[11] !== 0 || me[15] !== 1;
          const dy = Boolean(o.isSkinnedMesh || o.morphTargetInfluences?.length);
          const hasCustomRc = Object.prototype.hasOwnProperty.call(o, 'raycast');
          const fb = Boolean(!p || !g || o.isInstancedMesh || dy || (mask & 8) || nonAff || hasCustomRc);
          if (dy) hasDyn = true;

          let gChg = e.g !== g || e.p !== p || e.pv !== pv || e.ix !== ix || e.iv !== iv ||
            e.nv !== nv || e.ds !== ds || e.dc !== dc || e.fb !== fb || e.dy !== dy;
          const grps = mm && Array.isArray(g?.groups) ? g.groups : null;
          const gl = grps ? grps.length * 3 : 0;
          if (e.gs.length !== gl) { e.gs.length = gl; gChg = true; }
          if (grps) {
            for (let k = 0, gi = 0; gi < gl; k++, gi += 3) {
              const gr = grps[k]!, s = gr.start | 0, c = gr.count, mi = gr.materialIndex ?? 0;
              if (e.gs[gi] !== s || e.gs[gi + 1] !== c || e.gs[gi + 2] !== mi) {
                e.gs[gi] = s; e.gs[gi + 1] = c; e.gs[gi + 2] = mi; gChg = true;
              }
            }
          }
          if (gChg) {
            const pMut = e.g === g && (e.p !== p || e.pv !== pv);
            const iMut = o.isInstancedMesh && (e.nv !== nv || e.g !== g || e.p !== p);
            e.g = g; e.p = p; e.pv = pv; e.ix = ix; e.iv = iv; e.nv = nv;
            e.ds = ds; e.dc = dc; e.fb = fb; e.dy = dy; e.bv = null; chg = true;
            e.hl = false;
            if (g && (!fb || (o.isInstancedMesh && !dy && !hasCustomRc))) {
              const tgt = o.isInstancedMesh ? o : g;
              if (o.isInstancedMesh && pMut && g.computeBoundingBox) g.computeBoundingBox();
              if ((!tgt.boundingBox || pMut || iMut) && tgt.computeBoundingBox) tgt.computeBoundingBox();
              const bb = tgt.boundingBox;
              if (bb && Number.isFinite(bb.min.x + bb.min.y + bb.min.z + bb.max.x + bb.max.y + bb.max.z)) {
                e.lb[0] = bb.min.x; e.lb[1] = bb.min.y; e.lb[2] = bb.min.z;
                e.lb[3] = bb.max.x; e.lb[4] = bb.max.y; e.lb[5] = bb.max.z;
                e.hl = true;
              }
            }
          }

          let mChg = !e.hm;
          if (me && !nonAff) {
            for (let k = 0; k < 12; k++) {
              const v = me[k + ((k / 3) | 0)]!;
              if (mChg || e.mw[k] !== v) { e.mw[k] = v; mChg = true; }
            }
            if (mChg) { e.hm = true; chg = true; }
          } else {
            if (e.hm) chg = true;
            e.hm = e.ok = e.bd = false;
          }
          if ((gChg || mChg) && me && !nonAff) {
            const det = !e.fb && o.matrixWorld.determinant ? o.matrixWorld.determinant() : 0;
            e.ok = Number.isFinite(det) && Math.abs(det) > 1e-24;
            if (e.ok) e.im.set(this.occInv.copy(o.matrixWorld).invert().elements);
            if (e.hl) {
              const lb = e.lb, wb = e.wb;
              const cx = 0.5 * (lb[0]! + lb[3]!), cy = 0.5 * (lb[1]! + lb[4]!), cz = 0.5 * (lb[2]! + lb[5]!);
              const hx = 0.5 * (lb[3]! - lb[0]!), hy = 0.5 * (lb[4]! - lb[1]!), hz = 0.5 * (lb[5]! - lb[2]!);
              for (let a = 0; a < 3; a++) {
                const w = me[a]! * cx + me[4 + a]! * cy + me[8 + a]! * cz + me[12 + a]!;
                const ex = Math.abs(me[a]!) * hx + Math.abs(me[4 + a]!) * hy + Math.abs(me[8 + a]!) * hz + OCC_EPS;
                wb[a] = w - ex; wb[a + 3] = w + ex;
              }
              e.bd = Number.isFinite(wb[0]! + wb[1]! + wb[2]! + wb[3]! + wb[4]! + wb[5]!);
            } else e.bd = false;
          }
          if (e.bd) { if (ent[n] !== e) { ent[n] = e; chg = true; } n++; }
          else { if (unb[nu] !== e) { unb[nu] = e; chg = true; } nu++; }
        }
      }
      const ch = o.children;
      if (ch) for (let j = 0; j < ch.length; j++) stk.push(ch[j]);
    }
    if (n !== ent.length) { ent.length = n; chg = true; }
    if (nu !== unb.length) { unb.length = nu; chg = true; }
    if (chg || hasDyn) { this.occEpoch++; if (chg) this.occTlasD = true; }
  }

  private testOccEntry(
    e: OccMeshEntry, eye: Vector3, rdx: number, rdy: number, rdz: number, far: number, cam: PerspectiveCamera,
  ): boolean {
    if (e.bd && rayAabbT(e.wb, 0, OCC_WRO, OCC_WINV, far) === Infinity) return false;
    this.occSt.meshTests++;
    if (!e.fb) {
      if (!e.ok) return false;
      const bv = (e.bv ??= getOrBuildTriBvh(e, this.occSt));
      if (!bv.n) return false;
      const im = e.im;
      for (let a = 0; a < 3; a++) {
        OCC_LRO[a] = im[a]! * eye.x + im[4 + a]! * eye.y + im[8 + a]! * eye.z + im[12 + a]!;
        OCC_LRD[a] = im[a]! * rdx + im[4 + a]! * rdy + im[8 + a]! * rdz;
      }
      if (!bv.b || !bv.m) return rayTriRange(bv, e, 0, bv.n, far, this.occSt);
      setInvDir(OCC_LINV, OCC_LRD[0]!, OCC_LRD[1]!, OCC_LRD[2]!);
      return bvhAnyHit(bv.b, bv.m, OCC_TSTK, OCC_LRO, OCC_LINV, far, (f, en) =>
        rayTriRange(bv, e, f, en, far, this.occSt),
      );
    }
    if (!this.three.Raycaster) return false;
    const rc = (this.occRay ??= new this.three.Raycaster()), hits = this.occHits;
    rc.camera = cam;
    rc.set(eye, this.tmpEdgeU.set(rdx, rdy, rdz));
    rc.near = OCC_NEAR;
    rc.far = far;
    hits.length = 0;
    try {
      rc.intersectObject(e.o, false, hits);
      const mat = e.o.material, enc = PlanarMirrorControllerCore.encOccMat;
      for (let i = 0; i < hits.length; i++) {
        const mi = hits[i]!.face?.materialIndex;
        if (Array.isArray(mat) ? (mi != null ? enc(mat[mi]) & 1 : mat.some((m) => enc(m) & 1)) : enc(mat) & 1) {
          return true;
        }
      }
      return false;
    } finally { hits.length = 0; }
  }

  private findOccBlocker(
    rec: MirrorRecord, ri: number, eye: Vector3, rdx: number, rdy: number, rdz: number, far: number, cam: PerspectiveCamera,
  ): boolean {
    setInvDir(OCC_WINV, rdx, rdy, rdz);
    const st = this.occStamp, self = rec.mesh;
    let sA = rec.oRB[ri] ?? null;
    if (sA && (sA.st !== st || isSameOrChild(sA.o, self))) sA = rec.oRB[ri] = null;
    if (sA && this.testOccEntry(sA, eye, rdx, rdy, rdz, far, cam)) {
      this.occSt.blockerHits++; rec.oB = sA; return true;
    }
    let sB = rec.oB;
    if (sB && (sB.st !== st || isSameOrChild(sB.o, self))) sB = rec.oB = null;
    if (sB && sB !== sA && this.testOccEntry(sB, eye, rdx, rdy, rdz, far, cam)) {
      this.occSt.blockerHits++; rec.oRB[ri] = sB; return true;
    }
    const scan = (list: OccMeshEntry[], f: number, en: number): boolean => {
      for (let k = f; k < en; k++) {
        const e = list[k]!;
        if (e !== sA && e !== sB && !isSameOrChild(e.o, self) && this.testOccEntry(e, eye, rdx, rdy, rdz, far, cam)) {
          rec.oRB[ri] = rec.oB = e;
          return true;
        }
      }
      return false;
    };
    const ent = this.occEnt;
    if (this.occTlasD) {
      this.occTlasD = false;
      if (ent.length > 16) {
        const bx = new Float64Array(ent.length * 6);
        for (let i = 0; i < ent.length; i++) bx.set(ent[i]!.wb, i * 6);
        const built = buildFlatSahBvh(bx, ent.length, 4);
        this.occTlas = {b: built.b, m: built.m, e: Array.from(built.ord, (idx) => ent[idx]!)};
        this.occSt.tlasBuilds++;
      } else this.occTlas = null;
    }
    const tl = this.occTlas;
    if (tl ? bvhAnyHit(tl.b, tl.m, OCC_WSTK, OCC_WRO, OCC_WINV, far, (f, en) => scan(tl.e, f, en)) : scan(ent, 0, ent.length)) {
      return true;
    }
    if (scan(this.occUnb, 0, this.occUnb.length)) return true;
    rec.oRB[ri] = null;
    return false;
  }

  private isMirrorOccluded(
    rec: MirrorRecord, scene: Scene, eye: Vector3, camera: PerspectiveCamera,
  ): boolean {
    this.occSt.queries++;
    if (this.occSFrame !== this.frameSeq || this.occSScene !== scene) this.syncOccScene(scene);
    const th = rec.options.dirtyThreshold;
    if (rec.oV && rec.oE === this.occEpoch && rec.oS === rec.fSig) {
      const dx = eye.x - rec.oX, dy = eye.y - rec.oY, dz = eye.z - rec.oZ;
      if (th <= 0 ? (dx === 0 && dy === 0 && dz === 0) : dx * dx + dy * dy + dz * dz <= th * th) {
        this.occSt.cacheHits++;
        return rec.oR;
      }
    }
    let occ = false;
    if (this.occEnt.length || this.occUnb.length) {
      OCC_WRO[0] = eye.x; OCC_WRO[1] = eye.y; OCC_WRO[2] = eye.z;
      const [cx, cy, cz] = rec.fC, q = rec.fQ, rc = q ? 5 : 1, start = rec.oO < rc ? rec.oO : 0;
      const ux = q ? q.pb[0] - q.pa[0] : 0, uy = q ? q.pb[1] - q.pa[1] : 0, uz = q ? q.pb[2] - q.pa[2] : 0;
      const vx = q ? q.pc[0] - q.pa[0] : 0, vy = q ? q.pc[1] - q.pa[1] : 0, vz = q ? q.pc[2] - q.pa[2] : 0;
      occ = true;
      for (let step = 0; step < rc; step++) {
        const ri = (start + step) % rc;
        const su = MIRROR_OCCLUSION_QUAD_OFFSETS[ri * 2]!, sv = MIRROR_OCCLUSION_QUAD_OFFSETS[ri * 2 + 1]!;
        const rx = cx + ux * su + vx * sv - eye.x, ry = cy + uy * su + vy * sv - eye.y, rz = cz + uz * su + vz * sv - eye.z;
        const d = Math.hypot(rx, ry, rz);
        if (d <= 0.03) { rec.oO = ri; occ = false; break; }
        this.occSt.raysCast++;
        if (!this.findOccBlocker(rec, ri, eye, rx / d, ry / d, rz / d, d - 0.02, camera)) {
          rec.oO = ri; occ = false; break;
        }
      }
    }
    rec.oV = true; rec.oR = occ; rec.oX = eye.x; rec.oY = eye.y; rec.oZ = eye.z;
    rec.oS = rec.fSig; rec.oE = this.occEpoch;
    return occ;
  }

  private evictStaleTargets(includeMirrors = false): void {
    if (this._maxInactiveFrames <= 0) return;
    if (includeMirrors) {
      for (const m of this.mirrors) {
        if (!m.fAct && m.renderTarget && m.lastF >= 0 && this.frameSeq - m.lastF >= this._maxInactiveFrames) {
          this.releaseMirrorRenderTarget(m, true);
        }
      }
    }
    for (let i = this.depth2Pool.length - 1; i >= 0; i--) {
      const e = this.depth2Pool[i]!;
      if (!e.busy && this.frameSeq - e.lastF >= this._maxInactiveFrames) {
        this.disposePoolEntryAt(i, true);
      }
    }
  }

  /**
   * Renders off-axis reflection passes for active in-range front-facing mirrors
   * with aspect-matched RTs, LRU eviction of inactive mirror RTs, and true
   * depth-2 reflected-eye sibling rendering (`reflect(reflect(eye, M1), M2)`).
   */
  public render(
    // tslint:disable-next-line:no-any Three WebGLRenderer / WebGPURenderer.
    renderer: any,
    scene: Scene,
    camera: Camera,
    isStereoXR = false,
    depthZeroToOne = false,
    opts?: PlanarMirrorRenderOptions,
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

    this.frameSeq++;
    if (this.lastRenderer && this.lastRenderer !== renderer) {
      this.resetGpuResources();
    }
    this.lastRenderer = renderer;
    const caps = resolvePlanarMirrorRendererCaps(renderer);
    const wgProv = caps.isWebGPU
      ? (this.wgProv ?? getSharedRegistry().webgpuNodeShaderProvider)
      : undefined;
    const perspCam = camera as PerspectiveCamera;
    const canRender =
      Boolean(perspCam.isPerspectiveCamera) &&
      (!caps.isWebGPU ||
        (renderer.initialized !== false &&
          renderer._initialized !== false &&
          renderer._isDeviceLost !== true &&
          renderer.reversedDepthBuffer !== true &&
          typeof wgProv?.createPlanarMirrorMaterial === 'function' &&
          typeof wgProv?.createPlanarMirrorFallbackMaterial === 'function'));
    if (!canRender) {
      for (const rec of this.mirrors) {
        rec.fAct = false;
        if (rec.mirrorMaterial?.uniforms?.uTextureMatrix) {
          rec.mirrorMaterial.uniforms.uTextureMatrix.value = rec.tm;
        }
        this.restoreOriginal(rec);
      }
      this.evictStaleTargets(true);
      return 0;
    }

    const coordSys =
      typeof renderer.coordinateSystem === 'number'
        ? renderer.coordinateSystem
        : typeof (perspCam as unknown as {coordinateSystem?: number}).coordinateSystem === 'number'
          ? (perspCam as unknown as {coordinateSystem?: number}).coordinateSystem
          : undefined;
    // On WebGPURenderer, backend coordinateSystem is authoritative so WebGLBackend fallback
    // ([-1, 1] NDC Z, coordSys=2000) never gets [0, 1] clipping even if caller passes isWebGPU=true.
    const effectiveDepth01 = caps.isWebGPU
      ? (coordSys !== undefined ? coordSys === 2001 : caps.isWebGPUBackend)
      : depthZeroToOne;

    perspCam.updateMatrixWorld();
    this.tmpCamPos.setFromMatrixPosition(perspCam.matrixWorld);
    this.tmpCamFwd.set(0, 0, -1).transformDirection(perspCam.matrixWorld).normalize();
    this.tmpCamUp.set(0, 1, 0).transformDirection(perspCam.matrixWorld).normalize();
    const camPosArr: [number, number, number] = [this.tmpCamPos.x, this.tmpCamPos.y, this.tmpCamPos.z];
    const camFwdArr: [number, number, number] = [this.tmpCamFwd.x, this.tmpCamFwd.y, this.tmpCamFwd.z];
    const camUpArr: [number, number, number] = [this.tmpCamUp.x, this.tmpCamUp.y, this.tmpCamUp.z];

    const prevRt = renderer.getRenderTarget?.() ?? null;
    const prevCubeFace = renderer.getActiveCubeFace?.();
    const prevMipLevel = renderer.getActiveMipmapLevel?.();
    const hasMrt = typeof renderer.getMRT === 'function' && typeof renderer.setMRT === 'function';
    const prevMrt = hasMrt ? renderer.getMRT() : undefined;
    const prevAutoClear = renderer.autoClear;
    const prevAutoClearColor = renderer.autoClearColor;
    const prevAutoClearDepth = renderer.autoClearDepth;
    const prevAutoClearStencil = renderer.autoClearStencil;
    const prevXrEnabled = renderer.xr?.enabled;
    let restoreShadows: (() => void) | null = null;

    const savedVis = this.mirrors.map((m) => m.mesh.visible);
    const effectiveVis = this.mirrors.map((m) => isEffectivelyVisible(m.mesh));
    let visibilityMask = 0;
    for (let i = 0; i < effectiveVis.length; i++) if (effectiveVis[i]) visibilityMask |= 1 << i;
    if (this.lastVisibilityMask !== -1 && visibilityMask !== this.lastVisibilityMask) {
      this.sceneRevision++;
    }
    this.lastVisibilityMask = visibilityMask;

    const gatedIndices: number[] = [];
    const activeIndices: number[] = [];
    let touchedRenderer = false;

    try {
      // Phase 0a: Gate ALL mirrors & compute world quads/aspects before allocating RTs.
      for (let i = 0; i < this.mirrors.length; i++) {
        const rec = this.mirrors[i]!;
        rec.fK = rec.fQ = null;
        rec.fW = rec.fH = 0;
        rec.mesh.updateWorldMatrix(true, false);
        transformNormalCofactor(rec.mesh.matrixWorld, rec.ln, this.tmpWorldNormal);

        let quadSig = '';
        if (rec.lq) {
          this.tmpWorldPos.copy(rec.lq.center).applyMatrix4(rec.mesh.matrixWorld);
          this.tmpPA.copy(rec.lq.pa).applyMatrix4(rec.mesh.matrixWorld);
          this.tmpPB.copy(rec.lq.pb).applyMatrix4(rec.mesh.matrixWorld);
          this.tmpPC.copy(rec.lq.pc).applyMatrix4(rec.mesh.matrixWorld);
          this.tmpCross
            .crossVectors(
              this.tmpEdgeU.subVectors(this.tmpPB, this.tmpPA),
              this.tmpEdgeV.subVectors(this.tmpPC, this.tmpPA),
            );
          if (this.tmpCross.dot(this.tmpWorldNormal) < 0) {
            this.tmpPD.copy(this.tmpPB).add(this.tmpPC).sub(this.tmpPA);
            this.tmpEdgeU.copy(this.tmpPA);
            this.tmpPA.copy(this.tmpPB);
            this.tmpPB.copy(this.tmpEdgeU);
            this.tmpPC.copy(this.tmpPD);
          }
          rec.fW = this.tmpPB.distanceTo(this.tmpPA);
          rec.fH = this.tmpPC.distanceTo(this.tmpPA);
          rec.fQ = {
            pa: [this.tmpPA.x, this.tmpPA.y, this.tmpPA.z],
            pb: [this.tmpPB.x, this.tmpPB.y, this.tmpPB.z],
            pc: [this.tmpPC.x, this.tmpPC.y, this.tmpPC.z],
          };
          quadSig = `${fmt3(this.tmpPA.x, this.tmpPA.y, this.tmpPA.z)}|${fmt3(this.tmpPB.x, this.tmpPB.y, this.tmpPB.z)}|${fmt3(this.tmpPC.x, this.tmpPC.y, this.tmpPC.z)}`;
        } else {
          this.tmpWorldPos.setFromMatrixPosition(rec.mesh.matrixWorld);
          quadSig = `nq:${fmt3(this.tmpWorldPos.x, this.tmpWorldPos.y, this.tmpWorldPos.z)}|${fmt3(this.tmpWorldNormal.x, this.tmpWorldNormal.y, this.tmpWorldNormal.z)}`;
        }

        rec.fSig = quadSig;
        rec.fWN.copy(this.tmpWorldNormal);
        rec.fC = [this.tmpWorldPos.x, this.tmpWorldPos.y, this.tmpWorldPos.z];
        rec.fN = [this.tmpWorldNormal.x, this.tmpWorldNormal.y, this.tmpWorldNormal.z];

        const gate = evaluatePlanarMirrorGate(camPosArr, rec.fC, rec.fN, rec.options, effectiveVis[i]!, isStereoXR);
        rec.fAct = gate.active;
        rec.fFb = gate.fallbackReason;
        rec.fDist = gate.distance;

        if (
          !gate.active ||
          ((rec.options.occlusionCheck || opts?.occlusionCheck) &&
            this.isMirrorOccluded(rec, scene, this.tmpCamPos, perspCam))
        ) {
          if (gate.active) {
            rec.fAct = false;
            rec.fFb = 'occluded';
          }
          this.restoreOriginal(rec);
          rec.lPS = '';
          rec.d2SkA = -1;
          continue;
        }
        rec.fFade = computeDistFade(gate.distance, rec.options.maxDistance);
        if (rec.fQ) {
          rec.fK = computeKooimaMirrorCamera(
            camPosArr,
            rec.fQ.pa,
            rec.fQ.pb,
            rec.fQ.pc,
            rec.options.clipBias,
            perspCam.far,
            effectiveDepth01,
          );
        }
        gatedIndices.push(i);
      }

      this.evictStaleTargets(true);
      if (gatedIndices.length === 0) return 0;

      // Phase 0b: Allocate aspect-matched primary RTs nearest-first, evicting LRU inactive first.
      const resScale = opts?.resolutionScale != null ? clampMirrorNum(opts.resolutionScale, 0.25, 1, 1) : 1;
      const maxSamplesCap = opts?.maxSamples != null ? Math.round(clampMirrorNum(opts.maxSamples, 0, 8, 8)) : 8;
      const allocOrder = gatedIndices.slice().sort((a, b) => this.mirrors[a]!.fDist - this.mirrors[b]!.fDist || a - b);
      const ok = new Array<boolean>(this.mirrors.length).fill(false);
      for (const idx of allocOrder) {
        const rec = this.mirrors[idx]!;
        if (this.ensureMirrorResources(rec, caps, wgProv, resScale, maxSamplesCap)) {
          ok[idx] = true;
        } else {
          rec.fAct = false;
          rec.fFb = 'vram-budget';
          this.restoreOriginal(rec);
          rec.lPS = '';
          rec.d2SkA = -1;
        }
      }
      for (const idx of gatedIndices) if (ok[idx]) activeIndices.push(idx);
      if (activeIndices.length === 0) return 0;

      // Phase 1: Render dirty active mirrors (with optional zero-realloc throttling & depth-2 sub-passes).
      const bounceCap = opts?.maxBouncesCap != null && opts.maxBouncesCap >= 1 ? opts.maxBouncesCap : 2;
      const dirtyMin = opts?.dirtyThresholdMin != null && opts.dirtyThresholdMin > 0 ? opts.dirtyThresholdMin : 0;
      const maxUpd = opts?.maxUpdatesPerFrame != null && opts.maxUpdatesPerFrame >= 0 ? opts.maxUpdatesPerFrame : Infinity;
      const nAct = activeIndices.length;
      const startOff = maxUpd < nAct ? this.throttleCursor % nAct : 0;
      let updCount = 0;
      let lastUpdOff = -1;
      for (let step = 0; step < nAct; step++) {
        if (updCount >= maxUpd) break;
        const off = (startOff + step) % nAct;
        const idx = activeIndices[off]!;
        const rec = this.mirrors[idx]!;
        const effBounces = Math.min(rec.options.maxBounces, bounceCap);
        const effDirty = Math.max(rec.options.dirtyThreshold, dirtyMin);
        const plans =
          effBounces >= 2
            ? this.planDepth2Siblings(
                idx,
                rec,
                effectiveVis,
                camPosArr,
                camFwdArr,
                camUpArr,
                perspCam.far,
                effectiveDepth01,
              )
            : [];
        const peerSig = plans.map((p) => `${p.idx}:${p.rec.fSig}`).join(';');
        const eyeDelta = rec.hasR
          ? Math.hypot(camPosArr[0] - rec.lEx, camPosArr[1] - rec.lEy, camPosArr[2] - rec.lEz)
          : Infinity;
        const retryDepth2 = rec.d2SkA >= 0 && plans.length > 0 && this.computeAvailableBytes() > rec.d2SkA;
        const isDirty =
          !rec.hasR ||
          !rec.fK ||
          effDirty <= 0 ||
          eyeDelta >= effDirty ||
          rec.lRev !== this.sceneRevision ||
          rec.lQS !== rec.fSig ||
          Math.abs(perspCam.far - rec.lFar) > 1e-3 ||
          (effBounces >= 2 && (rec.lPS !== peerSig || retryDepth2));
        if (!isDirty) continue;
        updCount++;
        lastUpdOff = off;

        if (!touchedRenderer) {
          touchedRenderer = true;
          if (hasMrt) renderer.setMRT(null);
          if (caps.isWebGPU) {
            renderer.autoClear = true;
            if (prevAutoClearColor !== undefined) renderer.autoClearColor = true;
            if (prevAutoClearDepth !== undefined) renderer.autoClearDepth = true;
            if (prevAutoClearStencil !== undefined) renderer.autoClearStencil = true;
          }
          if (renderer.xr && prevXrEnabled !== undefined) renderer.xr.enabled = false;
          restoreShadows = suspendShadowUpdates(scene, renderer, false);
        }

        const renderedSibs: Array<{sib: MirrorRecord; entry: Depth2PoolEntry}> = [];
        let skippedAvail = -1;
        const baseAvail = this.computeAvailableBytes();
        const renderPass = (rt: WebGLRenderTarget): void => {
          opts?.onBeforeRenderCamera?.(this.virtualCamera);
          renderer.setRenderTarget(rt);
          if (!caps.isWebGPU) renderer.clear?.();
          // Re-center the procedural daylight sky dome on the reflected virtual camera so
          // reflections never suffer parallax or clip outside the dome sphere beyond 25 m.
          const skyDome = scene.getObjectByName?.('__three_live_daylight_sky__');
          if (skyDome?.visible && skyDome.position) {
            const {x, y, z} = skyDome.position;
            skyDome.position.copy(this.virtualCamera.position);
            skyDome.updateMatrixWorld?.(true);
            try {
              renderer.render(scene, this.virtualCamera);
            } finally {
              skyDome.position.set(x, y, z);
              skyDome.updateMatrixWorld?.(true);
            }
          } else {
            renderer.render(scene, this.virtualCamera);
          }
          if (caps.needsPostResolveMipmaps && rt.samples > 0 && rt.texture?.generateMipmaps) {
            renderer.backend?.generateMipmaps?.(rt.texture);
          }
        };
        try {
          for (const plan of plans) {
            const entry = this.acquireDepth2Target(rec, plan.rec, caps, resScale, maxSamplesCap);
            if (!entry) {
              skippedAvail = baseAvail;
              continue;
            }
            this.applySiblingFallbackMaterials(rec, plan.rec, wgProv);
            this.configureVirtualCameraForRecord(
              plan.rec,
              perspCam,
              camPosArr,
              camFwdArr,
              camUpArr,
              effectiveDepth01,
              coordSys,
              plan.k,
              entry.tm,
              plan.pose,
            );
            plan.rec.mesh.visible = false;
            renderPass(entry.rt);
            plan.rec.mesh.visible = savedVis[plan.idx]!;
            this._lastRenderedCount++;
            renderedSibs.push({sib: plan.rec, entry});
          }

          this.applySiblingFallbackMaterials(rec, undefined, wgProv);
          for (const rs of renderedSibs) {
            this.bindMirrorDisplayMaterial(rs.sib, rs.entry.rt, rs.entry.tm, 1.0, wgProv, rs.entry);
          }

          // Mark invalid before mutating rec.tm / clearing RT so a mid-render throw falls back to PMREM.
          rec.hasR = false;
          this.configureVirtualCameraForRecord(
            rec,
            perspCam,
            camPosArr,
            camFwdArr,
            camUpArr,
            effectiveDepth01,
            coordSys,
          );
          rec.mesh.visible = false;
          renderPass(rec.renderTarget!);
          rec.mesh.visible = savedVis[idx]!;

          rec.hasR = true;
          rec.lEx = camPosArr[0];
          rec.lEy = camPosArr[1];
          rec.lEz = camPosArr[2];
          rec.lFar = perspCam.far;
          rec.lRev = this.sceneRevision;
          rec.lQS = rec.fSig;
          rec.lPS = peerSig;
          rec.d2SkA = skippedAvail;
          this._lastRenderedCount++;
        } finally {
          for (const rs of renderedSibs) {
            const u = rs.sib.mirrorMaterial?.uniforms;
            if (u) {
              u.uTextureMatrix.value = rs.sib.tm;
              u.tDiffuse.value = rs.sib.renderTarget?.texture ?? null;
            }
            rs.entry.busy = false;
          }
        }
      }

      if (lastUpdOff >= 0 && maxUpd < nAct) {
        this.throttleCursor = (lastUpdOff + 1) % nAct;
      }

      if (!touchedRenderer) {
        for (const idx of activeIndices) {
          const rec = this.mirrors[idx]!;
          if (rec.hasR && rec.renderTarget) {
            this.bindMirrorDisplayMaterial(rec, rec.renderTarget, rec.tm, rec.fFade, wgProv);
          } else {
            this.restoreOriginal(rec);
          }
        }
      }
      this._lastActiveCount = activeIndices.length;
    } finally {
      for (const e of this.depth2Pool) e.busy = false;
      if (touchedRenderer) {
        for (let k = 0; k < this.mirrors.length; k++) {
          const m = this.mirrors[k]!;
          m.mesh.visible = savedVis[k]!;
          if (m.mirrorMaterial?.uniforms?.uTextureMatrix) {
            m.mirrorMaterial.uniforms.uTextureMatrix.value = m.tm;
          }
          if (m.fAct && m.renderTarget && m.hasR) {
            try {
              this.bindMirrorDisplayMaterial(m, m.renderTarget, m.tm, m.fFade, wgProv);
            } catch {
              this.restoreOriginal(m);
            }
          } else {
            this.restoreOriginal(m);
          }
        }
        if (hasMrt) {
          try {
            renderer.setMRT(prevMrt);
          } catch {
            // Preserve remaining renderer state restoration.
          }
        }
        if (caps.isWebGPU) {
          if (prevAutoClear !== undefined) renderer.autoClear = prevAutoClear;
          if (prevAutoClearColor !== undefined) renderer.autoClearColor = prevAutoClearColor;
          if (prevAutoClearDepth !== undefined) renderer.autoClearDepth = prevAutoClearDepth;
          if (prevAutoClearStencil !== undefined) renderer.autoClearStencil = prevAutoClearStencil;
        }
        if (renderer.xr && prevXrEnabled !== undefined) renderer.xr.enabled = prevXrEnabled;
        if (restoreShadows) {
          restoreShadows();
          restoreShadows = null;
        }
        if (typeof prevCubeFace === 'number') {
          renderer.setRenderTarget(prevRt, prevCubeFace, prevMipLevel ?? 0);
        } else {
          renderer.setRenderTarget(prevRt);
        }
      }
    }
    return this._lastActiveCount;
  }

  private resetGpuResources(): void {
    for (const e of this.depth2Pool) {
      e.wgMat?.dispose();
      e.wgMat = null;
      e.rt.dispose();
    }
    this.depth2Pool = [];
    this.allocatedVramBytes = 0;
    for (const rec of this.mirrors) {
      this.releaseMirrorRenderTarget(rec, false);
      rec.mirrorMaterial?.dispose();
      rec.mirrorMaterial = null;
      rec.fbMat?.dispose();
      rec.fbMat = null;
      rec.wgFbMat?.dispose();
      rec.wgFbMat = null;
      rec.lastF = -1;
    }
  }

  public dispose(): void {
    this._lastActiveCount = this._lastRenderedCount = this._evictionCount = this.frameSeq = this.throttleCursor = 0;
    this.lastVisibilityMask = -1;
    this.lastRenderer = this.occTlas = this.occSScene = null;
    this.occEnt.length = this.occUnb.length = this.occStack.length = this.occHits.length = 0;
    this.occTlasD = true;
    this.occSFrame = this.occSRev = -1;
    this.occEpoch++;
    Object.assign(this.occSt, {
      queries: 0, cacheHits: 0, blockerHits: 0, raysCast: 0,
      meshTests: 0, triTests: 0, bvhBuilds: 0, tlasBuilds: 0,
    });
    for (const rec of this.mirrors) { rec.oB = null; rec.oRB.fill(null); rec.oV = false; }
    this.resetGpuResources();
    this.mirrors = [];
  }
}
