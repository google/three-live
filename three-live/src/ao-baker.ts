/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Cross-platform adaptive-subdivision Ambient Occlusion Baker
 * (`AOBaker`) writing baked vertex AO into standard glTF `COLOR_0`.
 *
 * - Runs natively in `< 50 ms` on Android, iOS, and CLI via the optional Rust
 *   hook `globalThis.__three_live_native_ao_bake__` (`compiler/src/ao_bake.rs`).
 * - Falls back seamlessly to a deterministic pure-TypeScript flat-array SAH
 *   BVH raycaster in browsers and isolated Web Worker sandboxes.
 * - Optional watertight adaptive midpoint subdivision (`maxEdgeLength`) lets
 *   low-poly architectural walls/floors capture crisp corner & crevice shading
 *   using standard glTF `COLOR_0` (100% parity across WebGL2, WebGPU, Android
 *   Filament, Apple RealityKit / Quick Look USDZ, and `three-live-cli`).
 */

/** Options for `AOBaker.bake(scene, options)`. */
import {
  mat4Create,
  mat4FromRotationTranslationScale,
  mat4Multiply,
} from './math';

export interface AOBakeOptions {
  /** Cosine-weighted hemisphere ray samples per vertex (`4..128`, default `32`). */
  samples?: number;
  /** World-space occlusion radius in meters (`0.05..10`, default `0.6`). */
  radius?: number;
  /** Strength multiplier applied to baked occlusion (`0..2`, default `1.0`). */
  intensity?: number;
  /** Ray origin normal bias in meters (default `max(0.002, radius * 0.01)`). */
  bias?: number;
  /**
   * Maximum world-space triangle edge length in meters before adaptive
   * midpoint subdivision splits long low-poly faces (`0` disables subdivision,
   * default `0.35`).
   */
  maxEdgeLength?: number;
  /** Maximum adaptive subdivision passes (`0..4`, default `3`). */
  maxSubdivisionLevels?: number;
  /**
   * Hard global vertex ceiling across the baked scene (default `100_000`,
   * matching `SECURITY_3D_MAX_VERTICES`).
   */
  maxTotalVertices?: number;
  /**
   * Maximum occluder triangles indexed by the BVH (default `300_000`, matching
   * `SECURITY_3D_MAX_INDICES / 3`). Trusted host `.glb` callers may raise this
   * up to `2_000_000`.
   */
  maxTriangles?: number;
  /** When true, also bakes AO for dynamic-mobility nodes (default false: skips dynamic nodes). */
  includeDynamic?: boolean;
  /** Output target (`'vertex'` writes standard glTF `COLOR_0`). */
  target?: 'vertex';
  /** Enable 1-bounce diffuse + emissive indirect irradiance bake (default `false`). */
  bounce?: boolean;
  /** Strength multiplier for 1-bounce diffuse/emissive fill (`0..2`, default `0.75`). */
  bounceIntensity?: number;
  /** Direction vector toward the direct sun light (normalized automatically). */
  sunDirection?: readonly [number, number, number];
  /** Linear RGB color of direct sunlight for 1-bounce diffuse fill (default `[1, 0.96, 0.88]`). */
  sunColor?: readonly [number, number, number];
  /** Linear RGB color of sky fill on unoccluded hemisphere rays (default `[0.45, 0.62, 0.85]`). */
  skyColor?: readonly [number, number, number];
  /** Multiplier applied to emissive surface bounce radiance (`0..4`, default `1.0`). */
  emissiveBoost?: number;
  /**
   * When `true`, welds baked vertex colors across coplanar same-normal vertices
   * after baking (eliminating seams where adjacent wall/header/pier meshes meet
   * while preserving 90° corners). Default `false`.
   */
  weldCoplanar?: boolean;
  /**
   * Number of symmetric per-mesh triangle-edge Laplacian smooth passes applied
   * after baking (`0..16`, default `0`). When combined with `weldCoplanar: true`,
   * coplanar seams are welded before and after smoothing.
   */
  smoothPasses?: number;
  /** Self-retention weight per Laplacian smooth pass (`0..1`, default `0.55`). */
  smoothSelfWeight?: number;
  /** World-position quantization multiplier for coplanar weld (default `50` → 2 cm grid). */
  weldPosScale?: number;
  /** Unit-normal quantization multiplier for coplanar weld (default `4`). */
  weldNormScale?: number;
  /** Minimum mesh vertex count eligible for Laplacian smoothing (default `9`). */
  smoothMinVerts?: number;
  /** Maximum mesh vertex count eligible for Laplacian smoothing (`0` = uncapped, default `8000`). */
  smoothMaxVerts?: number;
}

/** Options for `AOBaker.weldAndSmooth(meshesOrScene, options)`. */
export interface AOWeldSmoothOptions {
  /** Weld vertex colors across coplanar same-normal vertices (default `true`). */
  weldCoplanar?: boolean;
  /** Per-mesh symmetric triangle-edge Laplacian smooth passes (`0..16`, default `1`). */
  smoothPasses?: number;
  /** Self-retention weight per smooth pass (`0..1`, default `0.55`). */
  smoothSelfWeight?: number;
  /** World-position quantization multiplier (default `50` → 2 cm grid). */
  weldPosScale?: number;
  /** Unit-normal quantization multiplier (default `4`). */
  weldNormScale?: number;
  /** Minimum mesh vertex count eligible for smoothing (default `9`). */
  smoothMinVerts?: number;
  /** Maximum mesh vertex count eligible for smoothing (`0` = uncapped, default `8000`). */
  smoothMaxVerts?: number;
}

/** Diagnostic receipt returned by `AOBaker.weldAndSmooth()`. */
export interface AOWeldSmoothResult {
  readonly meshCount: number;
  readonly vertexCount: number;
  readonly usedNativeKernel: boolean;
}

/** Diagnostic receipt returned by `AOBaker.bake(scene, options)`. */
export interface AOBakeResult {
  readonly meshCount: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly subdividedMeshes: number;
  readonly usedNativeKernel: boolean;
  readonly averageAO: number;
  /** Wall-clock bake duration in milliseconds. */
  readonly bakeMs?: number;
  /** Whether 1-bounce diffuse/emissive irradiance was enabled. */
  readonly bounceEnabled?: boolean;
  /** Mean RGB 1-bounce indirect irradiance across baked vertices when `bounce: true`. */
  readonly averageIrradiance?: [number, number, number];
}

/**
 * Self-contained installer attaching `THREE.AOBaker` onto a `THREE` namespace.
 *
 * Serialized via `Function.prototype.toString()` into sandboxed Web Workers, so
 * it must not reference outer module-scoped imports or variables.
 */
// tslint:disable-next-line:no-any Heterogeneous host/worker THREE and registry objects.
export function installAOBakerExtension(
  threeNs?: any,
  reg?: any,
  allowTrustedLimits = false,
) {
  const MAX_TRIS = 300000;
  const MAX_TRUSTED_TRIS = 2000000;
  const MAX_DEPTH = 32;
  const LEAF_TRIS = 4;
  const BINS = 8;
  const EPS = 1e-8;
  const TWO_PI = Math.PI * 2;
  let deferNativeAO = false;
  let pendingNativeAO: Record<string, unknown> | null = null;
  // tslint:disable-next-line:no-any
  const lastDeferredTargets = new Set<any>();
  const isColliderOnly = (raw: unknown): boolean =>
    typeof raw === 'string' && /^(only|proxy|invisible)$/i.test(raw.trim());
  const isDynamicMobilityNode = (node: any): boolean => {
    const xr = node?.userData?.xr;
    const rawMob =
      typeof xr?.mobility === 'string'
        ? xr.mobility.trim().toLowerCase()
        : typeof node?.userData?.mobility === 'string'
          ? node.userData.mobility.trim().toLowerCase()
          : '';
    if (rawMob === 'static') return false;
    if (rawMob === 'dynamic') return true;
    if (node?.isSkinnedMesh) return true;
    if (!xr || typeof xr !== 'object') return false;
    return Boolean(
      xr.grab ||
        xr.follow ||
        xr.orbit ||
        xr.character ||
        xr.agent ||
        xr.physics === 'dynamic' ||
        xr.rigidBody?.body === 'dynamic' ||
        xr.rigidBody?.body === 'kinematic',
    );
  };

  function clampNum(v: unknown, lo: number, hi: number, fb: number): number {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
  }

  function halton(index: number, base: number): number {
    let f = 1;
    let r = 0;
    let i = index;
    while (i > 0) {
      f /= base;
      r += f * (i % base);
      i = Math.floor(i / base);
    }
    return r;
  }

  function aabbDist(
    bounds: Float32Array,
    off: number,
    ox: number,
    oy: number,
    oz: number,
    invX: number,
    invY: number,
    invZ: number,
    tMin: number,
    tMax: number,
  ): number {
    const tx1 = (bounds[off] - ox) * invX;
    const tx2 = (bounds[off + 3] - ox) * invX;
    let lo = tx1 < tx2 ? tx1 : tx2;
    let hi = tx1 > tx2 ? tx1 : tx2;
    const ty1 = (bounds[off + 1] - oy) * invY;
    const ty2 = (bounds[off + 4] - oy) * invY;
    const yLo = ty1 < ty2 ? ty1 : ty2;
    const yHi = ty1 > ty2 ? ty1 : ty2;
    if (yLo > lo) lo = yLo;
    if (yHi < hi) hi = yHi;
    const tz1 = (bounds[off + 2] - oz) * invZ;
    const tz2 = (bounds[off + 5] - oz) * invZ;
    const zLo = tz1 < tz2 ? tz1 : tz2;
    const zHi = tz1 > tz2 ? tz1 : tz2;
    if (zLo > lo) lo = zLo;
    if (zHi < hi) hi = zHi;
    return hi >= lo && hi >= tMin && lo <= tMax
      ? lo > tMin
        ? lo
        : tMin
      : 1e30;
  }

  /**
   * Computes deterministic cosine-weighted hemisphere ambient occlusion in
   * `[0, 1]` for every `(queryPos[i], queryNorm[i])` vertex against the
   * world-space occluder mesh `(occPos, occIdx)`.
   *
   * Uses the native Rust kernel `globalThis.__three_live_native_ao_bake__`
   * when present (Boa / Android / iOS / CLI) and falls back to an inline 8-bin
   * SAH BVH raycaster in browsers / Web Workers.
   */
  function computeVertexAO(
    occPos: Float32Array,
    occIdx: Uint32Array,
    queryPos: Float32Array,
    queryNorm: Float32Array,
    samples = 32,
    radius = 0.6,
    bias?: number,
    maxTriangles?: number,
  ): {ao: Float32Array; usedNative: boolean} {
    const qCount = Math.floor(queryPos.length / 3);
    const out = new Float32Array(qCount);
    out.fill(1);
    if (qCount === 0 || occIdx.length < 3 || occPos.length < 9) {
      return {ao: out, usedNative: false};
    }

    const sCount = Math.round(clampNum(samples, 4, 128, 32));
    const rad = clampNum(radius, 0.05, 10, 0.6);
    const rayBias = clampNum(
      bias,
      1e-5,
      rad * 0.25,
      Math.max(0.002, rad * 0.01),
    );
    const maxAllowedTris = allowTrustedLimits ? MAX_TRUSTED_TRIS : MAX_TRIS;
    const triLimit =
      typeof maxTriangles === 'number' &&
      Number.isFinite(maxTriangles) &&
      maxTriangles >= 1
        ? Math.min(maxAllowedTris, Math.floor(maxTriangles))
        : MAX_TRIS;

    // Native Rust fast path (Boa / Android / iOS / CLI) enforces the 300K sandbox cap.
    // Skip it only when a trusted caller explicitly requests >300K triangles on a mesh >300K tris.
    // tslint:disable-next-line:no-any Native hook injected on globalThis.
    const g = globalThis as Record<string, any>;
    const nativeFn = g['__three_live_native_ao_bake__'];
    const inputTris = Math.floor(occIdx.length / 3);
    if (
      typeof nativeFn === 'function' &&
      (triLimit <= MAX_TRIS || inputTris <= MAX_TRIS)
    ) {
      try {
        const res = nativeFn(
          occPos,
          occIdx,
          queryPos,
          queryNorm,
          sCount,
          rad,
          rayBias,
        );
        if (res && res.length === qCount) {
          if (res instanceof Float32Array) {
            return {ao: res, usedNative: true};
          }
          const copy = new Float32Array(qCount);
          for (let i = 0; i < qCount; i++) {
            const v = Number(res[i]);
            copy[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
          }
          return {ao: copy, usedNative: true};
        }
      } catch {
        // Fall back cleanly to pure JS if host hook declines.
      }
    }

    const vCount = Math.floor(occPos.length / 3);
    const rawTris = Math.min(inputTris, triLimit);
    const triV0 = new Float32Array(rawTris * 3);
    const triE1 = new Float32Array(rawTris * 3);
    const triE2 = new Float32Array(rawTris * 3);
    const triBounds = new Float32Array(rawTris * 6);
    const triCentroids = new Float32Array(rawTris * 3);
    const triOrder = new Uint32Array(rawTris);

    let validTris = 0;
    for (let t = 0; t < rawTris; t++) {
      const i0 = occIdx[t * 3];
      const i1 = occIdx[t * 3 + 1];
      const i2 = occIdx[t * 3 + 2];
      if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
      const a0 = i0 * 3;
      const a1 = i1 * 3;
      const a2 = i2 * 3;
      const x0 = occPos[a0];
      const y0 = occPos[a0 + 1];
      const z0 = occPos[a0 + 2];
      const x1 = occPos[a1];
      const y1 = occPos[a1 + 1];
      const z1 = occPos[a1 + 2];
      const x2 = occPos[a2];
      const y2 = occPos[a2 + 1];
      const z2 = occPos[a2 + 2];
      if (!Number.isFinite(x0 + y0 + z0 + x1 + y1 + z1 + x2 + y2 + z2)) {
        continue;
      }
      const e1x = x1 - x0;
      const e1y = y1 - y0;
      const e1z = z1 - z0;
      const e2x = x2 - x0;
      const e2y = y2 - y0;
      const e2z = z2 - z0;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      if (cx * cx + cy * cy + cz * cz <= 1e-18) continue;

      const o3 = t * 3;
      const o6 = t * 6;
      triV0[o3] = x0;
      triV0[o3 + 1] = y0;
      triV0[o3 + 2] = z0;
      triE1[o3] = e1x;
      triE1[o3 + 1] = e1y;
      triE1[o3 + 2] = e1z;
      triE2[o3] = e2x;
      triE2[o3 + 1] = e2y;
      triE2[o3 + 2] = e2z;
      triBounds[o6] = x0 < x1 ? (x0 < x2 ? x0 : x2) : x1 < x2 ? x1 : x2;
      triBounds[o6 + 1] = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2;
      triBounds[o6 + 2] = z0 < z1 ? (z0 < z2 ? z0 : z2) : z1 < z2 ? z1 : z2;
      triBounds[o6 + 3] = x0 > x1 ? (x0 > x2 ? x0 : x2) : x1 > x2 ? x1 : x2;
      triBounds[o6 + 4] = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
      triBounds[o6 + 5] = z0 > z1 ? (z0 > z2 ? z0 : z2) : z1 > z2 ? z1 : z2;
      triCentroids[o3] = (x0 + x1 + x2) * (1 / 3);
      triCentroids[o3 + 1] = (y0 + y1 + y2) * (1 / 3);
      triCentroids[o3 + 2] = (z0 + z1 + z2) * (1 / 3);
      triOrder[validTris++] = t;
    }

    if (validTris === 0) return {ao: out, usedNative: false};

    const maxNodes = Math.max(1, validTris * 2);
    const nodeBounds = new Float32Array(maxNodes * 6);
    const nodeMeta = new Int32Array(maxNodes * 2);

    const calcBounds = (ni: number, start: number, cnt: number) => {
      const no = ni * 6;
      nodeBounds[no] = nodeBounds[no + 1] = nodeBounds[no + 2] = 1e30;
      nodeBounds[no + 3] = nodeBounds[no + 4] = nodeBounds[no + 5] = -1e30;
      for (let i = start; i < start + cnt; i++) {
        const bo = triOrder[i] * 6;
        for (let k = 0; k < 3; k++) {
          if (triBounds[bo + k] < nodeBounds[no + k]) nodeBounds[no + k] = triBounds[bo + k];
          if (triBounds[bo + 3 + k] > nodeBounds[no + 3 + k]) nodeBounds[no + 3 + k] = triBounds[bo + 3 + k];
        }
      }
    };

    const bCnt = new Int32Array(BINS);
    const bB = new Float32Array(BINS * 6);
    const lArea = new Float32Array(BINS - 1);
    const lCnt = new Int32Array(BINS - 1);
    const area6 = (a: ArrayLike<number>, o: number) => {
      const x = a[o + 3] - a[o], y = a[o + 4] - a[o + 1], z = a[o + 5] - a[o + 2];
      return x * y + y * z + z * x;
    };
    const tmpB = new Float32Array(6);

    let nodesUsed = 1;
    nodeMeta[0] = 0;
    nodeMeta[1] = validTris;
    calcBounds(0, 0, validTris);

    const bNodeStk = new Int32Array(128);
    const bDepStk = new Int32Array(128);
    let bsp = 0;
    bNodeStk[bsp] = 0;
    bDepStk[bsp++] = 0;

    while (bsp > 0) {
      const ni = bNodeStk[--bsp];
      const dep = bDepStk[bsp];
      const first = nodeMeta[ni * 2];
      const cnt = nodeMeta[ni * 2 + 1];
      if (cnt <= LEAF_TRIS || dep >= MAX_DEPTH || nodesUsed + 2 > maxNodes) continue;

      tmpB[0] = tmpB[1] = tmpB[2] = 1e30;
      tmpB[3] = tmpB[4] = tmpB[5] = -1e30;
      for (let i = first; i < first + cnt; i++) {
        const co = triOrder[i] * 3;
        for (let k = 0; k < 3; k++) {
          const v = triCentroids[co + k];
          if (v < tmpB[k]) tmpB[k] = v;
          if (v > tmpB[3 + k]) tmpB[3 + k] = v;
        }
      }
      const parentCost = cnt * area6(nodeBounds, ni * 6);

      let bestAxis = -1;
      let bestSplit = 0;
      let bestCost = 1e30;

      for (let axis = 0; axis < 3; axis++) {
        const cMn = tmpB[axis];
        const ext = tmpB[3 + axis] - cMn;
        if (ext <= 1e-6) continue;
        bCnt.fill(0);
        for (let b = 0; b < BINS; b++) {
          const o = b * 6;
          bB[o] = bB[o + 1] = bB[o + 2] = 1e30;
          bB[o + 3] = bB[o + 4] = bB[o + 5] = -1e30;
        }
        const sc = BINS / ext;
        for (let i = first; i < first + cnt; i++) {
          const ti = triOrder[i];
          const b = Math.max(0, Math.min(BINS - 1, Math.floor((triCentroids[ti * 3 + axis] - cMn) * sc)));
          bCnt[b]++;
          const bo = ti * 6, o = b * 6;
          for (let k = 0; k < 3; k++) {
            if (triBounds[bo + k] < bB[o + k]) bB[o + k] = triBounds[bo + k];
            if (triBounds[bo + 3 + k] > bB[o + 3 + k]) bB[o + 3 + k] = triBounds[bo + 3 + k];
          }
        }
        const acc = new Float32Array([1e30, 1e30, 1e30, -1e30, -1e30, -1e30]);
        let lSum = 0;
        for (let b = 0; b < BINS - 1; b++) {
          if (bCnt[b] > 0) {
            lSum += bCnt[b];
            const o = b * 6;
            for (let k = 0; k < 3; k++) {
              if (bB[o + k] < acc[k]) acc[k] = bB[o + k];
              if (bB[o + 3 + k] > acc[3 + k]) acc[3 + k] = bB[o + 3 + k];
            }
          }
          lCnt[b] = lSum;
          lArea[b] = lSum > 0 ? area6(acc, 0) : 0;
        }
        acc[0] = acc[1] = acc[2] = 1e30;
        acc[3] = acc[4] = acc[5] = -1e30;
        let rSum = 0;
        for (let b = BINS - 2; b >= 0; b--) {
          const rb = b + 1;
          if (bCnt[rb] > 0) {
            rSum += bCnt[rb];
            const o = rb * 6;
            for (let k = 0; k < 3; k++) {
              if (bB[o + k] < acc[k]) acc[k] = bB[o + k];
              if (bB[o + 3 + k] > acc[3 + k]) acc[3 + k] = bB[o + 3 + k];
            }
          }
          if (lCnt[b] === 0 || rSum === 0) continue;
          const cost = lCnt[b] * lArea[b] + rSum * area6(acc, 0);
          if (cost < bestCost) {
            bestCost = cost;
            bestAxis = axis;
            bestSplit = cMn + ((b + 1) * ext) / BINS;
          }
        }
      }

      if (bestAxis < 0 || (bestCost >= parentCost && cnt <= 8)) continue;
      let i = first;
      let j = first + cnt - 1;
      while (i <= j) {
        if (triCentroids[triOrder[i] * 3 + bestAxis] < bestSplit) {
          i++;
        } else {
          const tmp = triOrder[i];
          triOrder[i] = triOrder[j];
          triOrder[j] = tmp;
          j--;
        }
      }
      let lNum = i - first;
      if (lNum === 0 || lNum === cnt) {
        lNum = cnt >> 1;
        if (lNum === 0) continue;
      }
      const li = nodesUsed++;
      const ri = nodesUsed++;
      nodeMeta[ni * 2] = li;
      nodeMeta[ni * 2 + 1] = 0;
      nodeMeta[li * 2] = first;
      nodeMeta[li * 2 + 1] = lNum;
      calcBounds(li, first, lNum);
      nodeMeta[ri * 2] = first + lNum;
      nodeMeta[ri * 2 + 1] = cnt - lNum;
      calcBounds(ri, first + lNum, cnt - lNum);
      if (bsp + 2 <= 128) {
        bNodeStk[bsp] = ri;
        bDepStk[bsp] = dep + 1;
        bsp++;
        bNodeStk[bsp] = li;
        bDepStk[bsp] = dep + 1;
        bsp++;
      }
    }

    // Precompute Halton base-2 / base-3 sequence.
    const h2 = new Float32Array(sCount);
    const h3 = new Float32Array(sCount);
    for (let s = 0; s < sCount; s++) {
      h2[s] = halton(s + 1, 2);
      h3[s] = halton(s + 1, 3);
    }

    const rStack = new Int32Array(64);
    const invRad = 1 / rad;

    for (let q = 0; q < qCount; q++) {
      const q3 = q * 3;
      const px = queryPos[q3];
      const py = queryPos[q3 + 1];
      const pz = queryPos[q3 + 2];
      let nx = queryNorm[q3];
      let ny = queryNorm[q3 + 1];
      let nz = queryNorm[q3 + 2];
      const nl = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(px + py + pz) || !Number.isFinite(nl) || nl < 1e-6) {
        out[q] = 1;
        continue;
      }
      nx /= nl;
      ny /= nl;
      nz /= nl;

      // Duff et al. 2017 branchless orthonormal basis (matches Rust ao_bake.rs).
      const sign = nz >= 0 ? 1 : -1;
      const a = -1 / (sign + nz);
      const b = nx * ny * a;
      const t1x = 1 + sign * nx * nx * a;
      const t1y = sign * b;
      const t1z = -sign * nx;
      const t2x = b;
      const t2y = sign + ny * ny * a;
      const t2z = -ny;

      const ox = px + nx * rayBias;
      const oy = py + ny * rayBias;
      const oz = pz + nz * rayBias;

      // R2 per-vertex Cranley-Patterson jitter (deterministic, smooth).
      const j1 = (q * 0.7548776662466927) % 1;
      const j2 = (q * 0.5698402909980532) % 1;

      let occSum = 0;
      for (let s = 0; s < sCount; s++) {
        let u1 = h2[s] + j1;
        if (u1 >= 1) u1 -= 1;
        let u2 = h3[s] + j2;
        if (u2 >= 1) u2 -= 1;

        const r = Math.sqrt(u1);
        const phi = TWO_PI * u2;
        const lx = r * Math.cos(phi);
        const ly = r * Math.sin(phi);
        const lz = Math.sqrt(Math.max(0, 1 - u1));

        const dx = t1x * lx + t2x * ly + nx * lz;
        const dy = t1y * lx + t2y * ly + ny * lz;
        const dz = t1z * lx + t2z * ly + nz * lz;

        const invX = dx !== 0 ? 1 / dx : dx >= 0 ? 1e30 : -1e30;
        const invY = dy !== 0 ? 1 / dy : dy >= 0 ? 1e30 : -1e30;
        const invZ = dz !== 0 ? 1 / dz : dz >= 0 ? 1e30 : -1e30;

        if (
          aabbDist(nodeBounds, 0, ox, oy, oz, invX, invY, invZ, 1e-5, rad) >= 1e29
        ) {
          continue;
        }

        let bestT = rad;
        let hit = false;
        let sp = 0;
        rStack[sp++] = 0;
        while (sp > 0) {
          const ni = rStack[--sp];
          const mo = ni * 2;
          const lf = nodeMeta[mo];
          const tc = nodeMeta[mo + 1];
          if (tc > 0) {
            for (let k = 0; k < tc; k++) {
              const ti = triOrder[lf + k] * 3;
              const e1x = triE1[ti];
              const e1y = triE1[ti + 1];
              const e1z = triE1[ti + 2];
              const e2x = triE2[ti];
              const e2y = triE2[ti + 1];
              const e2z = triE2[ti + 2];
              const pvx = dy * e2z - dz * e2y;
              const pvy = dz * e2x - dx * e2z;
              const pvz = dx * e2y - dy * e2x;
              const det = e1x * pvx + e1y * pvy + e1z * pvz;
              if (det > -EPS && det < EPS) continue;
              const invDet = 1 / det;
              const tvx = ox - triV0[ti];
              const tvy = oy - triV0[ti + 1];
              const tvz = oz - triV0[ti + 2];
              const bu = (tvx * pvx + tvy * pvy + tvz * pvz) * invDet;
              if (bu < 0 || bu > 1) continue;
              const qvx = tvy * e1z - tvz * e1y;
              const qvy = tvz * e1x - tvx * e1z;
              const qvz = tvx * e1y - tvy * e1x;
              const bv = (dx * qvx + dy * qvy + dz * qvz) * invDet;
              if (bv < 0 || bu + bv > 1) continue;
              const t = (e2x * qvx + e2y * qvy + e2z * qvz) * invDet;
              if (t > 1e-5 && t < bestT) {
                bestT = t;
                hit = true;
              }
            }
          } else {
            const left = lf;
            const right = lf + 1;
            const dL = aabbDist(
              nodeBounds,
              left * 6,
              ox,
              oy,
              oz,
              invX,
              invY,
              invZ,
              1e-5,
              bestT,
            );
            const dR = aabbDist(
              nodeBounds,
              right * 6,
              ox,
              oy,
              oz,
              invX,
              invY,
              invZ,
              1e-5,
              bestT,
            );
            if (dL < 1e29 && dR < 1e29) {
              if (sp + 2 <= 64) {
                if (dL <= dR) {
                  rStack[sp++] = right;
                  rStack[sp++] = left;
                } else {
                  rStack[sp++] = left;
                  rStack[sp++] = right;
                }
              }
            } else if (dL < 1e29) {
              if (sp < 64) rStack[sp++] = left;
            } else if (dR < 1e29) {
              if (sp < 64) rStack[sp++] = right;
            }
          }
        }

        if (hit) {
          const ratio = bestT * invRad;
          occSum += 1 - ratio * ratio;
        }
      }

      const aoVal = 1 - occSum / sCount;
      out[q] = aoVal < 0 ? 0 : aoVal > 1 ? 1 : aoVal;
    }

    return {ao: out, usedNative: false};
  }

  /** De-normalizes and de-interleaves a BufferAttribute (glTF 2.0 §3.7.2.1). */
  // tslint:disable-next-line:no-any Dynamic BufferAttribute across realms.
  function decodeAttrToF32(attr: any, expectedItemSize?: number): Float32Array | null {
    if (!attr || typeof attr !== 'object') return null;
    const raw: ArrayLike<number> | undefined = attr.array ?? attr.data?.array;
    const isInterleaved = attr.isInterleavedBufferAttribute === true;
    const normalized = attr.normalized === true;
    const isFloat16 = attr.isFloat16BufferAttribute === true;
    const itemSize = Number(attr.itemSize ?? expectedItemSize ?? 0);
    const count = Number(attr.count ?? 0);
    if (!Number.isInteger(itemSize) || itemSize <= 0 || !Number.isInteger(count) || count <= 0) {
      return null;
    }
    const total = count * itemSize;
    const isF32 =
      raw instanceof Float32Array ||
      (raw as {constructor?: {name?: string}} | undefined)?.constructor?.name === 'Float32Array';
    if (!normalized && !isInterleaved && !isFloat16 && isF32) {
      const f32 = raw as Float32Array;
      return f32.length === total ? f32 : f32.length > total ? f32.subarray(0, total) : null;
    }
    const out = new Float32Array(total);
    if (
      typeof attr.getX === 'function' &&
      (itemSize === 1 ||
        (itemSize === 2 && typeof attr.getY === 'function') ||
        (itemSize === 3 && typeof attr.getY === 'function' && typeof attr.getZ === 'function') ||
        (itemSize === 4 &&
          typeof attr.getY === 'function' &&
          typeof attr.getZ === 'function' &&
          typeof attr.getW === 'function'))
    ) {
      for (let i = 0; i < count; i++) {
        const o = i * itemSize;
        out[o] = attr.getX(i);
        if (itemSize > 1) out[o + 1] = attr.getY(i);
        if (itemSize > 2) out[o + 2] = attr.getZ(i);
        if (itemSize > 3) out[o + 3] = attr.getW(i);
      }
      return out;
    }
    if (!raw || isFloat16) return null;
    const stride = isInterleaved ? Number(attr.data?.stride ?? itemSize) : itemSize;
    const offset = isInterleaved ? Number(attr.offset ?? 0) : 0;
    if (
      !Number.isInteger(stride) ||
      stride < itemSize ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset + (count - 1) * stride + itemSize > raw.length
    ) {
      return null;
    }
    const tName = (raw as {constructor?: {name?: string}}).constructor?.name;
    for (let i = 0; i < count; i++) {
      const s = offset + i * stride;
      const d = i * itemSize;
      for (let c = 0; c < itemSize; c++) {
        let v = raw[s + c];
        if (normalized) {
          if (tName === 'Int8Array') v = Math.max(v / 127, -1);
          else if (tName === 'Uint8Array' || tName === 'Uint8ClampedArray') v /= 255;
          else if (tName === 'Int16Array') v = Math.max(v / 32767, -1);
          else if (tName === 'Uint16Array') v /= 65535;
          else if (tName === 'Int32Array') v = Math.max(v / 2147483647, -1);
          else if (tName === 'Uint32Array') v /= 4294967295;
        }
        out[d + c] = v;
      }
    }
    return out;
  }

  // tslint:disable-next-line:no-any Dynamic BufferAttribute index across realms.
  function decodeIndexToU32(idxAttr: any, fallbackVertCount: number): Uint32Array {
    if (idxAttr && typeof idxAttr === 'object') {
      const raw: ArrayLike<number> | undefined = idxAttr.array ?? idxAttr.data?.array;
      const count = Number(idxAttr.count ?? raw?.length ?? 0);
      if (Number.isInteger(count) && count >= 0) {
        if (count === 0) return new Uint32Array(0);
        if (idxAttr.isInterleavedBufferAttribute === true || !raw) {
          const out = new Uint32Array(count);
          if (typeof idxAttr.getX === 'function') {
            for (let i = 0; i < count; i++) out[i] = idxAttr.getX(i);
            return out;
          }
          if (raw) {
            const stride = Number(idxAttr.data?.stride ?? 1);
            const offset = Number(idxAttr.offset ?? 0);
            if (stride >= 1 && offset >= 0 && offset + (count - 1) * stride < raw.length) {
              for (let i = 0; i < count; i++) out[i] = raw[offset + i * stride];
              return out;
            }
          }
        } else if (raw.length >= count) {
          if (raw instanceof Uint32Array) {
            return raw.length === count ? raw : raw.subarray(0, count);
          }
          const out = new Uint32Array(count);
          if (raw instanceof Uint16Array || raw instanceof Uint8Array) {
            out.set(raw.length === count ? raw : raw.subarray(0, count));
            return out;
          }
          for (let i = 0; i < count; i++) out[i] = raw[i];
          return out;
        }
      }
    }
    const out = new Uint32Array(fallbackVertCount);
    for (let i = 0; i < fallbackVertCount; i++) out[i] = i;
    return out;
  }

  /** Resolves the base BufferAttribute constructor (avoiding Interleaved and typed subclasses). */
  // tslint:disable-next-line:no-any Dynamic BufferAttribute across realms.
  function resolveBACtor(geo: any): any {
    if (typeof threeNs?.BufferAttribute === 'function') return threeNs.BufferAttribute;
    const candidates = [
      geo?.getAttribute?.('position'),
      geo?.getAttribute?.('normal'),
      geo?.getAttribute?.('uv'),
      geo?.getAttribute?.('color'),
      geo?.index ?? geo?.getIndex?.(),
    ];
    for (const attr of candidates) {
      if (!attr || attr.isInterleavedBufferAttribute) continue;
      let base = attr.constructor;
      if (typeof base !== 'function' || base === Object) continue;
      let sup = Object.getPrototypeOf(base);
      while (
        typeof sup === 'function' &&
        sup !== Function.prototype &&
        typeof sup.prototype?.getX === 'function'
      ) {
        base = sup;
        sup = Object.getPrototypeOf(base);
      }
      return base;
    }
    return null;
  }

  const _aoMat16 = new Float64Array(16);
  const _aoEmptyF32 = new Float32Array(0);
  const _aoEmptyU32 = new Uint32Array(0);

  function fillMat16(m: ArrayLike<number>): Float64Array {
    for (let k = 0; k < 16; k++) _aoMat16[k] = m[k]!;
    return _aoMat16;
  }

  function copyTypedToJsArray(src: ArrayLike<number>, len: number): number[] {
    const out = new Array<number>(len);
    for (let i = 0; i < len; i++) out[i] = src[i]!;
    return out;
  }

  /**
   * Adaptive watertight edge-midpoint subdivision on a `BufferGeometry` so
   * large low-poly faces (walls, floors, tabletops) have enough vertex density
   * for crisp `COLOR_0` corner AO while remaining strictly within vertex caps.
   */
  // tslint:disable-next-line:no-any Dynamic BufferGeometry across realms.
  function subdivideGeometryAdaptive(
    geo: any,
    worldElements: ArrayLike<number>,
    maxEdgeLength: number,
    maxLevels: number,
    vertexBudget: number,
  ): boolean {
    if (maxEdgeLength <= 0 || maxLevels <= 0 || vertexBudget <= 0) return false;
    const posAttr = geo?.getAttribute?.('position');
    if (!posAttr || posAttr.count < 3) return false;
    const vCount = posAttr.count as number;
    if (vCount >= vertexBudget) return false;
    const decodedPos = decodeAttrToF32(posAttr, 3);
    if (!decodedPos || decodedPos.length < vCount * 3) return false;

    const maxEdgeSq = maxEdgeLength * maxEdgeLength;
    const m = worldElements;
    const a00 = m[0]!, a10 = m[1]!, a20 = m[2]!;
    const a01 = m[4]!, a11 = m[5]!, a21 = m[6]!;
    const a02 = m[8]!, a12 = m[9]!, a22 = m[10]!;

    const idxAttr = geo.index ?? geo.getIndex?.();
    const rawIdxObj: unknown =
      idxAttr && idxAttr.isInterleavedBufferAttribute !== true
        ? (idxAttr.array ?? idxAttr.data?.array)
        : undefined;
    const rawIdxCount = idxAttr ? Number(idxAttr.count ?? (rawIdxObj as ArrayLike<number> | undefined)?.length ?? 0) : 0;
    const typedRawIdx: Uint16Array | Uint32Array | null =
      !idxAttr
        ? _aoEmptyU32
        : (rawIdxObj instanceof Uint16Array || rawIdxObj instanceof Uint32Array) &&
            Number.isInteger(rawIdxCount) &&
            rawIdxCount >= 0 &&
            rawIdxObj.length >= rawIdxCount
          ? rawIdxObj.length === rawIdxCount
            ? rawIdxObj
            : rawIdxObj.subarray(0, rawIdxCount)
          : null;

    // Fast pre-check BEFORE decoding auxiliary attributes or converting TypedArrays into JS arrays.
    // Most pre-gridded / small meshes have all edges <= maxEdgeLength and exit here with zero allocs.
    const posView = decodedPos.length === vCount * 3 ? decodedPos : decodedPos.subarray(0, vCount * 3);
    // tslint:disable-next-line:no-any Native hook injected on globalThis by host compiler.
    const g = globalThis as Record<string, any>;
    const nativeMaxEdge = g['__three_live_native_max_edge_sq__'] as
      | ((pos: Float32Array, idx: Uint16Array | Uint32Array, mat: Float64Array) => Float32Array)
      | undefined;
    let decodedIdx: Uint32Array | null = null;
    let needsSplit = false;
    if (typeof nativeMaxEdge === 'function' && typedRawIdx !== null) {
      const res = nativeMaxEdge(posView, typedRawIdx, fillMat16(m));
      if (res && res.length >= 1 && res[0]! <= maxEdgeSq) {
        return false;
      }
      needsSplit = true;
    } else {
      const chkIdx: Uint16Array | Uint32Array =
        typedRawIdx !== null
          ? typedRawIdx
          : (decodedIdx = decodeIndexToU32(idxAttr, vCount));
      const useSeq = !idxAttr;
      const lim = useSeq ? vCount : chkIdx.length;
      for (let t = 0; t + 2 < lim; t += 3) {
        const i0 = (useSeq ? t : chkIdx[t]!) * 3;
        const i1 = (useSeq ? t + 1 : chkIdx[t + 1]!) * 3;
        const i2 = (useSeq ? t + 2 : chkIdx[t + 2]!) * 3;
        const l0x = posView[i1]! - posView[i0]!, l0y = posView[i1 + 1]! - posView[i0 + 1]!, l0z = posView[i1 + 2]! - posView[i0 + 2]!;
        const d0x = a00 * l0x + a01 * l0y + a02 * l0z, d0y = a10 * l0x + a11 * l0y + a12 * l0z, d0z = a20 * l0x + a21 * l0y + a22 * l0z;
        if (d0x * d0x + d0y * d0y + d0z * d0z > maxEdgeSq) { needsSplit = true; break; }
        const l1x = posView[i2]! - posView[i1]!, l1y = posView[i2 + 1]! - posView[i1 + 1]!, l1z = posView[i2 + 2]! - posView[i1 + 2]!;
        const d1x = a00 * l1x + a01 * l1y + a02 * l1z, d1y = a10 * l1x + a11 * l1y + a12 * l1z, d1z = a20 * l1x + a21 * l1y + a22 * l1z;
        if (d1x * d1x + d1y * d1y + d1z * d1z > maxEdgeSq) { needsSplit = true; break; }
        const l2x = posView[i0]! - posView[i2]!, l2y = posView[i0 + 1]! - posView[i2 + 1]!, l2z = posView[i0 + 2]! - posView[i2 + 2]!;
        const d2x = a00 * l2x + a01 * l2y + a02 * l2z, d2y = a10 * l2x + a11 * l2y + a12 * l2z, d2z = a20 * l2x + a21 * l2y + a22 * l2z;
        if (d2x * d2x + d2y * d2y + d2z * d2z > maxEdgeSq) { needsSplit = true; break; }
      }
      if (!needsSplit) return false;
    }

    const normAttr = geo.getAttribute?.('normal');
    const uvAttr = geo.getAttribute?.('uv');
    const colAttr = geo.getAttribute?.('color');

    const decodedNorm =
      normAttr && normAttr.count >= vCount && (normAttr.itemSize === undefined || normAttr.itemSize === 3)
        ? decodeAttrToF32(normAttr, 3)
        : null;
    const decodedUv =
      uvAttr && uvAttr.count >= vCount && (uvAttr.itemSize === undefined || uvAttr.itemSize === 2)
        ? decodeAttrToF32(uvAttr, 2)
        : null;
    const colItemSize = colAttr?.itemSize === 4 ? 4 : 3;
    const decodedCol =
      colAttr &&
      colAttr.count >= vCount &&
      (colAttr.itemSize === undefined || colAttr.itemSize === 3 || colAttr.itemSize === 4)
        ? decodeAttrToF32(colAttr, colItemSize)
        : null;
    const pos = copyTypedToJsArray(posView, vCount * 3);
    const norm =
      decodedNorm && decodedNorm.length >= vCount * 3
        ? copyTypedToJsArray(decodedNorm, vCount * 3)
        : null;
    const uv =
      decodedUv && decodedUv.length >= vCount * 2
        ? copyTypedToJsArray(decodedUv, vCount * 2)
        : null;
    const col =
      decodedCol && decodedCol.length >= vCount * colItemSize
        ? copyTypedToJsArray(decodedCol, vCount * colItemSize)
        : null;
    const idxSrc = decodedIdx ?? decodeIndexToU32(idxAttr, vCount);
    let idx: number[] = copyTypedToJsArray(idxSrc, idxSrc.length);

    const hasGroups = Array.isArray(geo.groups) && geo.groups.length > 0;
    let groups: Array<{start: number; count: number; materialIndex: number}> =
      hasGroups
        ? geo.groups.map(
            (gItem: {start: number; count: number; materialIndex?: number}) => ({
              start: gItem.start,
              count: gItem.count,
              materialIndex: gItem.materialIndex ?? 0,
            }),
          )
        : [{start: 0, count: idx.length, materialIndex: 0}];

    let didSubdivide = false;
    for (let lvl = 0; lvl < maxLevels; lvl++) {
      let curVerts = Math.floor(pos.length / 3);
      if (curVerts >= vertexBudget) break;

      const midCache = new Map<number | string, number>();
      const getMid = (ia: number, ib: number): number => {
        const lo = ia < ib ? ia : ib;
        const hi = ia < ib ? ib : ia;
        const key: number | string =
          hi < 67108864 ? lo * 67108864 + hi : lo + '_' + hi;
        const hit = midCache.get(key);
        if (hit !== undefined) return hit;
        if (curVerts >= vertexBudget) return -1;
        const ni = curVerts++;
        midCache.set(key, ni);
        pos.push(
          (pos[ia * 3] + pos[ib * 3]) * 0.5,
          (pos[ia * 3 + 1] + pos[ib * 3 + 1]) * 0.5,
          (pos[ia * 3 + 2] + pos[ib * 3 + 2]) * 0.5,
        );
        if (norm) {
          let nx = (norm[ia * 3] + norm[ib * 3]) * 0.5;
          let ny = (norm[ia * 3 + 1] + norm[ib * 3 + 1]) * 0.5;
          let nz = (norm[ia * 3 + 2] + norm[ib * 3 + 2]) * 0.5;
          const nl = Math.hypot(nx, ny, nz);
          if (nl > 1e-6) {
            nx /= nl;
            ny /= nl;
            nz /= nl;
          }
          norm.push(nx, ny, nz);
        }
        if (uv) {
          uv.push(
            (uv[ia * 2] + uv[ib * 2]) * 0.5,
            (uv[ia * 2 + 1] + uv[ib * 2 + 1]) * 0.5,
          );
        }
        if (col) {
          for (let c = 0; c < colItemSize; c++) {
            col.push((col[ia * colItemSize + c] + col[ib * colItemSize + c]) * 0.5);
          }
        }
        return ni;
      };

      const nextIdx: number[] = [];
      const nextGroups: Array<{
        start: number;
        count: number;
        materialIndex: number;
      }> = [];
      let splitAny = false;

      for (let gi = 0; gi < groups.length; gi++) {
        const grp = groups[gi]!;
        const gStart = nextIdx.length;
        const end = Math.min(idx.length, grp.start + grp.count);
        for (let t = grp.start; t + 2 < end; t += 3) {
          const i0 = idx[t]!;
          const i1 = idx[t + 1]!;
          const i2 = idx[t + 2]!;
          const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
          const l0x = pos[p1]! - pos[p0]!, l0y = pos[p1 + 1]! - pos[p0 + 1]!, l0z = pos[p1 + 2]! - pos[p0 + 2]!;
          const d0x = a00 * l0x + a01 * l0y + a02 * l0z, d0y = a10 * l0x + a11 * l0y + a12 * l0z, d0z = a20 * l0x + a21 * l0y + a22 * l0z;
          const s01 = d0x * d0x + d0y * d0y + d0z * d0z > maxEdgeSq;
          const l1x = pos[p2]! - pos[p1]!, l1y = pos[p2 + 1]! - pos[p1 + 1]!, l1z = pos[p2 + 2]! - pos[p1 + 2]!;
          const d1x = a00 * l1x + a01 * l1y + a02 * l1z, d1y = a10 * l1x + a11 * l1y + a12 * l1z, d1z = a20 * l1x + a21 * l1y + a22 * l1z;
          const s12 = d1x * d1x + d1y * d1y + d1z * d1z > maxEdgeSq;
          const l2x = pos[p0]! - pos[p2]!, l2y = pos[p0 + 1]! - pos[p2 + 1]!, l2z = pos[p0 + 2]! - pos[p2 + 2]!;
          const d2x = a00 * l2x + a01 * l2y + a02 * l2z, d2y = a10 * l2x + a11 * l2y + a12 * l2z, d2z = a20 * l2x + a21 * l2y + a22 * l2z;
          const s20 = d2x * d2x + d2y * d2y + d2z * d2z > maxEdgeSq;
          if (!s01 && !s12 && !s20) {
            nextIdx.push(i0, i1, i2);
            continue;
          }
          const m01 = s01 ? getMid(i0, i1) : -1;
          const m12 = s12 ? getMid(i1, i2) : -1;
          const m20 = s20 ? getMid(i2, i0) : -1;
          const mask = (m01 >= 0 ? 1 : 0) | (m12 >= 0 ? 2 : 0) | (m20 >= 0 ? 4 : 0);
          if (mask === 0) {
            nextIdx.push(i0, i1, i2);
            continue;
          }
          splitAny = true;
          if (mask === 7) {
            nextIdx.push(i0, m01, m20, m01, i1, m12, m20, m12, i2, m01, m12, m20);
          } else if (mask === 1) {
            nextIdx.push(i0, m01, i2, m01, i1, i2);
          } else if (mask === 2) {
            nextIdx.push(i0, i1, m12, i0, m12, i2);
          } else if (mask === 4) {
            nextIdx.push(i0, i1, m20, m20, i1, i2);
          } else if (mask === 3) {
            nextIdx.push(i0, m01, m12, m01, i1, m12, i0, m12, i2);
          } else if (mask === 6) {
            nextIdx.push(i0, i1, m12, i0, m12, m20, m20, m12, i2);
          } else {
            // mask === 5 (m01 and m20)
            nextIdx.push(i0, m01, m20, m01, i1, i2, m01, i2, m20);
          }
        }
        nextGroups.push({
          start: gStart,
          count: nextIdx.length - gStart,
          materialIndex: grp.materialIndex,
        });
      }

      if (!splitAny) break;
      didSubdivide = true;
      idx = nextIdx;
      groups = nextGroups;
    }

    if (!didSubdivide) return false;

    const nativeF32 = g['__three_live_native_f32_array__'] as
      | ((a: number[]) => Float32Array)
      | undefined;
    const nativeIdx = g['__three_live_native_index_array__'] as
      | ((a: number[]) => Uint16Array | Uint32Array)
      | undefined;
    const toF32 = (arr: number[]): Float32Array =>
      typeof nativeF32 === 'function' ? nativeF32(arr) : new Float32Array(arr);
    const BA = resolveBACtor(geo);
    const makeAttr = (arr: Float32Array, itemSize: number) =>
      typeof BA === 'function' && BA !== Object
        ? new BA(arr, itemSize)
        : {array: arr, itemSize, count: Math.floor(arr.length / itemSize)};
    geo.setAttribute('position', makeAttr(toF32(pos), 3));
    if (norm) geo.setAttribute('normal', makeAttr(toF32(norm), 3));
    if (uv) geo.setAttribute('uv', makeAttr(toF32(uv), 2));
    if (col) {
      geo.setAttribute('color', makeAttr(toF32(col), colItemSize));
      // Clear cached base color if subdivision resized the vertex buffer.
      delete geo._aoBaseColor;
    }
    const maxV = Math.floor(pos.length / 3);
    const idxArr =
      typeof nativeIdx === 'function'
        ? nativeIdx(idx)
        : maxV > 65535
          ? new Uint32Array(idx)
          : new Uint16Array(idx);
    if (typeof geo.setIndex === 'function') {
      geo.setIndex(typeof BA === 'function' && BA !== Object ? new BA(idxArr, 1) : idxArr);
    } else {
      geo.index = {array: idxArr, itemSize: 1, count: idxArr.length};
    }
    if (hasGroups) {
      geo.groups = groups;
    }
    if (!norm && typeof geo.computeVertexNormals === 'function') {
      geo.computeVertexNormals();
    }
    return true;
  }

  /**
   * Computes world-space vertex positions and unit normals for a mesh geometry,
   * synthesizing smooth/flat normals if the geometry omits a `normal` attribute.
   */
  // tslint:disable-next-line:no-any Dynamic BufferGeometry across realms.
  function extractWorldMeshData(geo: any, m: ArrayLike<number>) {
    const posAttr = geo.getAttribute?.('position');
    if (!posAttr || posAttr.count < 3) return null;
    const vCount = posAttr.count as number;
    const srcPos = decodeAttrToF32(posAttr, 3);
    if (!srcPos || srcPos.length < vCount * 3) return null;
    const idxAttr = geo.index ?? geo.getIndex?.();
    const idx = decodeIndexToU32(idxAttr, vCount);
    const normAttr = geo.getAttribute?.('normal');
    const srcN =
      normAttr && normAttr.count >= vCount ? decodeAttrToF32(normAttr, 3) : null;
    const hasSrcN = Boolean(srcN && srcN.length >= vCount * 3);

    // Native Rust world-space position + inverse-transpose normal transform fast path.
    // tslint:disable-next-line:no-any Native hook injected on globalThis by host compiler.
    const nativeXform = (globalThis as Record<string, any>)[
      '__three_live_native_transform_pos_norm__'
    ] as
      | ((pos: Float32Array, norm: Float32Array, mat: Float64Array) => Float32Array)
      | undefined;
    const n3 = vCount * 3;
    let wPos: Float32Array;
    let wNorm: Float32Array;
    if (typeof nativeXform === 'function') {
      const pView = srcPos.length === n3 ? srcPos : srcPos.subarray(0, n3);
      const nView = hasSrcN
        ? srcN!.length === n3
          ? srcN!
          : srcN!.subarray(0, n3)
        : _aoEmptyF32;
      const xRes = nativeXform(pView, nView, fillMat16(m));
      if (hasSrcN && xRes && xRes.length >= n3 * 2) {
        return {
          wPos: xRes.subarray(0, n3),
          wNorm: xRes.subarray(n3, n3 * 2),
          idx,
          vCount,
        };
      }
      if (!hasSrcN && xRes && xRes.length >= n3) {
        wPos = xRes.subarray(0, n3);
      } else {
        wPos = new Float32Array(n3);
        for (let i = 0; i < vCount; i++) {
          const i3 = i * 3;
          const x = srcPos[i3]!, y = srcPos[i3 + 1]!, z = srcPos[i3 + 2]!;
          wPos[i3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
          wPos[i3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
          wPos[i3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
        }
      }
    } else {
      wPos = new Float32Array(n3);
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        const x = srcPos[i3]!, y = srcPos[i3 + 1]!, z = srcPos[i3 + 2]!;
        wPos[i3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
        wPos[i3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        wPos[i3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      }
    }

    wNorm = new Float32Array(n3);
    if (hasSrcN && srcN) {
      // Inverse-transpose upper 3x3 of m for non-uniform scale correctness.
      const a00 = m[0], a01 = m[4], a02 = m[8];
      const a10 = m[1], a11 = m[5], a12 = m[9];
      const a20 = m[2], a21 = m[6], a22 = m[10];
      const b00 = a11 * a22 - a12 * a21;
      const b01 = a12 * a20 - a10 * a22;
      const b02 = a10 * a21 - a11 * a20;
      const det = a00 * b00 + a01 * b01 + a02 * b02;
      const useInv = Number.isFinite(det) && Math.abs(det) > 1e-10;
      const invD = useInv ? 1 / det : 1;
      const n00 = useInv ? b00 * invD : a00;
      const n01 = useInv ? b01 * invD : a01;
      const n02 = useInv ? b02 * invD : a02;
      const n10 = useInv ? (a02 * a21 - a01 * a22) * invD : a10;
      const n11 = useInv ? (a00 * a22 - a02 * a20) * invD : a11;
      const n12 = useInv ? (a01 * a20 - a00 * a21) * invD : a12;
      const n20 = useInv ? (a01 * a12 - a02 * a11) * invD : a20;
      const n21 = useInv ? (a02 * a10 - a00 * a12) * invD : a21;
      const n22 = useInv ? (a00 * a11 - a01 * a10) * invD : a22;
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        const x = srcN[i3];
        const y = srcN[i3 + 1];
        const z = srcN[i3 + 2];
        let nx = n00 * x + n01 * y + n02 * z;
        let ny = n10 * x + n11 * y + n12 * z;
        let nz = n20 * x + n21 * y + n22 * z;
        const nl = Math.hypot(nx, ny, nz);
        if (nl > 1e-6) {
          nx /= nl;
          ny /= nl;
          nz /= nl;
        } else {
          nx = 0;
          ny = 1;
          nz = 0;
        }
        wNorm[i3] = nx;
        wNorm[i3 + 1] = ny;
        wNorm[i3 + 2] = nz;
      }
    } else {
      // Accumulate area-weighted face normals in world space.
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const i0 = idx[t] * 3;
        const i1 = idx[t + 1] * 3;
        const i2 = idx[t + 2] * 3;
        const e1x = wPos[i1] - wPos[i0];
        const e1y = wPos[i1 + 1] - wPos[i0 + 1];
        const e1z = wPos[i1 + 2] - wPos[i0 + 2];
        const e2x = wPos[i2] - wPos[i0];
        const e2y = wPos[i2 + 1] - wPos[i0 + 1];
        const e2z = wPos[i2 + 2] - wPos[i0 + 2];
        const fx = e1y * e2z - e1z * e2y;
        const fy = e1z * e2x - e1x * e2z;
        const fz = e1x * e2y - e1y * e2x;
        wNorm[i0] += fx; wNorm[i0 + 1] += fy; wNorm[i0 + 2] += fz;
        wNorm[i1] += fx; wNorm[i1 + 1] += fy; wNorm[i1 + 2] += fz;
        wNorm[i2] += fx; wNorm[i2 + 1] += fy; wNorm[i2 + 2] += fz;
      }
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        const nl = Math.hypot(wNorm[i3], wNorm[i3 + 1], wNorm[i3 + 2]);
        if (nl > 1e-6) {
          wNorm[i3] /= nl;
          wNorm[i3 + 1] /= nl;
          wNorm[i3 + 2] /= nl;
        } else {
          wNorm[i3] = 0;
          wNorm[i3 + 1] = 1;
          wNorm[i3 + 2] = 0;
        }
      }
    }
    return {wPos, wNorm, idx, vCount};
  }

  /**
   * Computes deterministic per-vertex AO + 1-bounce diffuse & emissive irradiance.
   */
  function computeVertexIrradiance(
    occPos: Float32Array,
    occIdx: Uint32Array,
    triAlbedo: Float32Array,
    triEmissive: Float32Array,
    queryPos: Float32Array,
    queryNorm: Float32Array,
    samples = 32,
    radius = 0.6,
    bias?: number,
    sunDir: readonly [number, number, number] = [0.45, 0.82, 0.35],
    sunColor: readonly [number, number, number] = [1.0, 0.96, 0.88],
    skyColor: readonly [number, number, number] = [0.45, 0.62, 0.85],
    bounceIntensity = 0.75,
    emissiveBoost = 1.0,
    maxTriangles?: number,
  ): {ao: Float32Array; irradiance: Float32Array; usedNative: boolean} {
    const qCount = Math.min(
      Math.floor(queryPos.length / 3),
      Math.floor(queryNorm.length / 3),
    );
    const aoOut = new Float32Array(qCount);
    const irrOut = new Float32Array(qCount * 3);
    aoOut.fill(1);
    for (let q = 0; q < qCount; q++) {
      irrOut[q * 3] = Math.max(0, skyColor[0]);
      irrOut[q * 3 + 1] = Math.max(0, skyColor[1]);
      irrOut[q * 3 + 2] = Math.max(0, skyColor[2]);
    }
    if (qCount === 0 || occPos.length < 9 || occIdx.length < 3) {
      return {ao: aoOut, irradiance: irrOut, usedNative: false};
    }

    const sCount = Math.round(clampNum(samples, 4, 128, 32));
    const rad = clampNum(radius, 0.05, 10, 0.6);
    const rayBias = clampNum(bias, 1e-5, rad * 0.25, Math.max(0.002, rad * 0.01));
    const bInt = clampNum(bounceIntensity, 0, 2, 0.75);
    const eBoost = clampNum(emissiveBoost, 0, 4, 1.0);
    const sLen = Math.hypot(sunDir[0], sunDir[1], sunDir[2]);
    const sdx = sLen > 1e-6 ? sunDir[0] / sLen : 0.45;
    const sdy = sLen > 1e-6 ? sunDir[1] / sLen : 0.82;
    const sdz = sLen > 1e-6 ? sunDir[2] / sLen : 0.35;
    const scr = Math.max(0, Number(sunColor[0]) || 0);
    const scg = Math.max(0, Number(sunColor[1]) || 0);
    const scb = Math.max(0, Number(sunColor[2]) || 0);
    const skyR = Math.max(0, Number(skyColor[0]) || 0);
    const skyG = Math.max(0, Number(skyColor[1]) || 0);
    const skyB = Math.max(0, Number(skyColor[2]) || 0);

    // Native Rust kernel fast path when available inside Boa (Android/iOS/CLI).
    const g =
      typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)
        : {};
    const nativeFn = g['__three_live_native_irradiance_bake__'];
    if (typeof nativeFn === 'function') {
      try {
        const params = new Float32Array([
          sdx, sdy, sdz, scr, scg, scb, skyR, skyG, skyB, bInt, eBoost,
        ]);
        const packed = (
          nativeFn as (
            a: Float32Array,
            b: Uint32Array,
            c: Float32Array,
            d: Float32Array,
            e: Float32Array,
            f: Float32Array,
            g: number,
            h: number,
            i: number,
            j: Float32Array,
          ) => Float32Array
        )(
          occPos,
          occIdx,
          triAlbedo,
          triEmissive,
          queryPos,
          queryNorm,
          sCount,
          rad,
          rayBias,
          params,
        );
        if (packed && packed.length >= qCount * 4) {
          for (let q = 0; q < qCount; q++) {
            aoOut[q] = packed[q * 4];
            irrOut[q * 3] = packed[q * 4 + 1];
            irrOut[q * 3 + 1] = packed[q * 4 + 2];
            irrOut[q * 3 + 2] = packed[q * 4 + 3];
          }
          return {ao: aoOut, irradiance: irrOut, usedNative: true};
        }
      } catch {
        // Fall through to pure-TS raycaster.
      }
    }

    const triCap = allowTrustedLimits
      ? Math.round(clampNum(maxTriangles, 1, MAX_TRUSTED_TRIS, MAX_TRIS))
      : Math.round(clampNum(maxTriangles, 1, MAX_TRIS, MAX_TRIS));
    const vCount = Math.floor(occPos.length / 3);
    const rawTris = Math.min(Math.floor(occIdx.length / 3), triCap);

    const v0x = new Float32Array(rawTris);
    const v0y = new Float32Array(rawTris);
    const v0z = new Float32Array(rawTris);
    const e1x = new Float32Array(rawTris);
    const e1y = new Float32Array(rawTris);
    const e1z = new Float32Array(rawTris);
    const e2x = new Float32Array(rawTris);
    const e2y = new Float32Array(rawTris);
    const e2z = new Float32Array(rawTris);
    const tRadR = new Float32Array(rawTris);
    const tRadG = new Float32Array(rawTris);
    const tRadB = new Float32Array(rawTris);
    const tMinX = new Float32Array(rawTris);
    const tMinY = new Float32Array(rawTris);
    const tMinZ = new Float32Array(rawTris);
    const tMaxX = new Float32Array(rawTris);
    const tMaxY = new Float32Array(rawTris);
    const tMaxZ = new Float32Array(rawTris);
    const tCenX = new Float32Array(rawTris);
    const tCenY = new Float32Array(rawTris);
    const tCenZ = new Float32Array(rawTris);

    let triCount = 0;
    for (let t = 0; t < rawTris; t++) {
      const i0 = occIdx[t * 3];
      const i1 = occIdx[t * 3 + 1];
      const i2 = occIdx[t * 3 + 2];
      if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
      const x0 = occPos[i0 * 3];
      const y0 = occPos[i0 * 3 + 1];
      const z0 = occPos[i0 * 3 + 2];
      const x1 = occPos[i1 * 3];
      const y1 = occPos[i1 * 3 + 1];
      const z1 = occPos[i1 * 3 + 2];
      const x2 = occPos[i2 * 3];
      const y2 = occPos[i2 * 3 + 1];
      const z2 = occPos[i2 * 3 + 2];
      if (
        !Number.isFinite(x0 + y0 + z0 + x1 + y1 + z1 + x2 + y2 + z2)
      ) {
        continue;
      }
      const ax = x1 - x0;
      const ay = y1 - y0;
      const az = z1 - z0;
      const bx = x2 - x0;
      const by = y2 - y0;
      const bz = z2 - z0;
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      const nlen = Math.hypot(nx, ny, nz);
      if (nlen <= 1e-10) continue;
      const ndotl = Math.min(
        1,
        Math.abs((nx * sdx + ny * sdy + nz * sdz) / nlen),
      );
      const ar = t * 3 + 2 < triAlbedo.length ? clampNum(triAlbedo[t * 3], 0, 1, 0.8) : 0.8;
      const ag = t * 3 + 2 < triAlbedo.length ? clampNum(triAlbedo[t * 3 + 1], 0, 1, 0.8) : 0.8;
      const ab = t * 3 + 2 < triAlbedo.length ? clampNum(triAlbedo[t * 3 + 2], 0, 1, 0.8) : 0.8;
      const er = t * 3 + 2 < triEmissive.length ? Math.max(0, triEmissive[t * 3]) : 0;
      const eg = t * 3 + 2 < triEmissive.length ? Math.max(0, triEmissive[t * 3 + 1]) : 0;
      const eb = t * 3 + 2 < triEmissive.length ? Math.max(0, triEmissive[t * 3 + 2]) : 0;

      const k = triCount++;
      v0x[k] = x0;
      v0y[k] = y0;
      v0z[k] = z0;
      e1x[k] = ax;
      e1y[k] = ay;
      e1z[k] = az;
      e2x[k] = bx;
      e2y[k] = by;
      e2z[k] = bz;
      tRadR[k] = er * eBoost + ar * scr * ndotl;
      tRadG[k] = eg * eBoost + ag * scg * ndotl;
      tRadB[k] = eb * eBoost + ab * scb * ndotl;
      tMinX[k] = Math.min(x0, x1, x2);
      tMinY[k] = Math.min(y0, y1, y2);
      tMinZ[k] = Math.min(z0, z1, z2);
      tMaxX[k] = Math.max(x0, x1, x2);
      tMaxY[k] = Math.max(y0, y1, y2);
      tMaxZ[k] = Math.max(z0, z1, z2);
      tCenX[k] = (x0 + x1 + x2) / 3;
      tCenY[k] = (y0 + y1 + y2) / 3;
      tCenZ[k] = (z0 + z1 + z2) / 3;
    }

    if (triCount === 0) return {ao: aoOut, irradiance: irrOut, usedNative: false};

    const order = new Uint32Array(triCount);
    for (let i = 0; i < triCount; i++) order[i] = i;
    const maxNodes = Math.max(2, triCount * 2);
    const nodeBounds = new Float32Array(maxNodes * 6);
    const nodeLeftFirst = new Uint32Array(maxNodes);
    const nodeTriCount = new Uint32Array(maxNodes);
    let nodeCount = 1;

    const bStackNode = new Int32Array(MAX_DEPTH * 4);
    const bStackStart = new Int32Array(MAX_DEPTH * 4);
    const bStackCount = new Int32Array(MAX_DEPTH * 4);
    const bStackDepth = new Int32Array(MAX_DEPTH * 4);
    let bSp = 0;
    bStackNode[0] = 0;
    bStackStart[0] = 0;
    bStackCount[0] = triCount;
    bStackDepth[0] = 0;
    bSp = 1;

    const binCnt = new Int32Array(BINS);
    const binMinX = new Float32Array(BINS);
    const binMinY = new Float32Array(BINS);
    const binMinZ = new Float32Array(BINS);
    const binMaxX = new Float32Array(BINS);
    const binMaxY = new Float32Array(BINS);
    const binMaxZ = new Float32Array(BINS);

    while (bSp > 0) {
      bSp--;
      const ni = bStackNode[bSp];
      const start = bStackStart[bSp];
      const cnt = bStackCount[bSp];
      const depth = bStackDepth[bSp];
      let mnX = 1e30, mnY = 1e30, mnZ = 1e30;
      let mxX = -1e30, mxY = -1e30, mxZ = -1e30;
      let cMnX = 1e30, cMnY = 1e30, cMnZ = 1e30;
      let cMxX = -1e30, cMxY = -1e30, cMxZ = -1e30;
      for (let i = start; i < start + cnt; i++) {
        const ti = order[i];
        if (tMinX[ti] < mnX) mnX = tMinX[ti];
        if (tMinY[ti] < mnY) mnY = tMinY[ti];
        if (tMinZ[ti] < mnZ) mnZ = tMinZ[ti];
        if (tMaxX[ti] > mxX) mxX = tMaxX[ti];
        if (tMaxY[ti] > mxY) mxY = tMaxY[ti];
        if (tMaxZ[ti] > mxZ) mxZ = tMaxZ[ti];
        if (tCenX[ti] < cMnX) cMnX = tCenX[ti];
        if (tCenY[ti] < cMnY) cMnY = tCenY[ti];
        if (tCenZ[ti] < cMnZ) cMnZ = tCenZ[ti];
        if (tCenX[ti] > cMxX) cMxX = tCenX[ti];
        if (tCenY[ti] > cMxY) cMxY = tCenY[ti];
        if (tCenZ[ti] > cMxZ) cMxZ = tCenZ[ti];
      }
      const bo = ni * 6;
      nodeBounds[bo] = mnX;
      nodeBounds[bo + 1] = mnY;
      nodeBounds[bo + 2] = mnZ;
      nodeBounds[bo + 3] = mxX;
      nodeBounds[bo + 4] = mxY;
      nodeBounds[bo + 5] = mxZ;

      if (cnt <= LEAF_TRIS || depth >= MAX_DEPTH || nodeCount + 2 >= maxNodes) {
        nodeLeftFirst[ni] = start;
        nodeTriCount[ni] = cnt;
        continue;
      }
      let bestAxis = 0;
      let bestSplit = 0;
      let bestCost = 1e30;
      for (let axis = 0; axis < 3; axis++) {
        const cMn = axis === 0 ? cMnX : axis === 1 ? cMnY : cMnZ;
        const cMx = axis === 0 ? cMxX : axis === 1 ? cMxY : cMxZ;
        const ext = cMx - cMn;
        if (ext < 1e-6) continue;
        const invExt = BINS / ext;
        binCnt.fill(0);
        binMinX.fill(1e30); binMinY.fill(1e30); binMinZ.fill(1e30);
        binMaxX.fill(-1e30); binMaxY.fill(-1e30); binMaxZ.fill(-1e30);
        const cenArr = axis === 0 ? tCenX : axis === 1 ? tCenY : tCenZ;
        for (let i = start; i < start + cnt; i++) {
          const ti = order[i];
          let b = Math.floor((cenArr[ti] - cMn) * invExt);
          if (b < 0) b = 0;
          else if (b >= BINS) b = BINS - 1;
          binCnt[b]++;
          if (tMinX[ti] < binMinX[b]) binMinX[b] = tMinX[ti];
          if (tMinY[ti] < binMinY[b]) binMinY[b] = tMinY[ti];
          if (tMinZ[ti] < binMinZ[b]) binMinZ[b] = tMinZ[ti];
          if (tMaxX[ti] > binMaxX[b]) binMaxX[b] = tMaxX[ti];
          if (tMaxY[ti] > binMaxY[b]) binMaxY[b] = tMaxY[ti];
          if (tMaxZ[ti] > binMaxZ[b]) binMaxZ[b] = tMaxZ[ti];
        }
        for (let s = 1; s < BINS; s++) {
          let lc = 0, lmnX = 1e30, lmnY = 1e30, lmnZ = 1e30, lmxX = -1e30, lmxY = -1e30, lmxZ = -1e30;
          for (let b = 0; b < s; b++) {
            lc += binCnt[b];
            if (binMinX[b] < lmnX) lmnX = binMinX[b];
            if (binMinY[b] < lmnY) lmnY = binMinY[b];
            if (binMinZ[b] < lmnZ) lmnZ = binMinZ[b];
            if (binMaxX[b] > lmxX) lmxX = binMaxX[b];
            if (binMaxY[b] > lmxY) lmxY = binMaxY[b];
            if (binMaxZ[b] > lmxZ) lmxZ = binMaxZ[b];
          }
          const rc = cnt - lc;
          if (lc === 0 || rc === 0) continue;
          let rmnX = 1e30, rmnY = 1e30, rmnZ = 1e30, rmxX = -1e30, rmxY = -1e30, rmxZ = -1e30;
          for (let b = s; b < BINS; b++) {
            if (binMinX[b] < rmnX) rmnX = binMinX[b];
            if (binMinY[b] < rmnY) rmnY = binMinY[b];
            if (binMinZ[b] < rmnZ) rmnZ = binMinZ[b];
            if (binMaxX[b] > rmxX) rmxX = binMaxX[b];
            if (binMaxY[b] > rmxY) rmxY = binMaxY[b];
            if (binMaxZ[b] > rmxZ) rmxZ = binMaxZ[b];
          }
          const la =
            Math.max(0, lmxX - lmnX) * Math.max(0, lmxY - lmnY) +
            Math.max(0, lmxY - lmnY) * Math.max(0, lmxZ - lmnZ) +
            Math.max(0, lmxZ - lmnZ) * Math.max(0, lmxX - lmnX);
          const ra =
            Math.max(0, rmxX - rmnX) * Math.max(0, rmxY - rmnY) +
            Math.max(0, rmxY - rmnY) * Math.max(0, rmxZ - rmnZ) +
            Math.max(0, rmxZ - rmnZ) * Math.max(0, rmxX - rmnX);
          const cost = lc * la + rc * ra;
          if (cost < bestCost) {
            bestCost = cost;
            bestAxis = axis;
            bestSplit = cMn + s * (ext / BINS);
          }
        }
      }
      const cenArr = bestAxis === 0 ? tCenX : bestAxis === 1 ? tCenY : tCenZ;
      let mid = start;
      let right = start + cnt;
      while (mid < right) {
        if (cenArr[order[mid]] < bestSplit) {
          mid++;
        } else {
          right--;
          const tmp = order[mid];
          order[mid] = order[right];
          order[right] = tmp;
        }
      }
      if (mid === start || mid === start + cnt) mid = start + (cnt >> 1);
      const li = nodeCount;
      nodeCount += 2;
      nodeLeftFirst[ni] = li;
      nodeTriCount[ni] = 0;
      bStackNode[bSp] = li + 1; bStackStart[bSp] = mid; bStackCount[bSp] = start + cnt - mid; bStackDepth[bSp] = depth + 1; bSp++;
      bStackNode[bSp] = li; bStackStart[bSp] = start; bStackCount[bSp] = mid - start; bStackDepth[bSp] = depth + 1; bSp++;
    }

    const hemiU = new Float32Array(sCount);
    const hemiV = new Float32Array(sCount);
    for (let s = 0; s < sCount; s++) {
      hemiU[s] = halton(s + 1, 2);
      hemiV[s] = halton(s + 1, 3);
    }

    const invRad = 1 / rad;
    const invS = 1 / sCount;
    const tStack = new Int32Array(64);

    for (let q = 0; q < qCount; q++) {
      const px = queryPos[q * 3];
      const py = queryPos[q * 3 + 1];
      const pz = queryPos[q * 3 + 2];
      let nx = queryNorm[q * 3];
      let ny = queryNorm[q * 3 + 1];
      let nz = queryNorm[q * 3 + 2];
      const nlen = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(px + py + pz) || !Number.isFinite(nlen) || nlen < 1e-6) {
        continue;
      }
      nx /= nlen; ny /= nlen; nz /= nlen;

      const sign = nz >= 0 ? 1 : -1;
      const a = -1 / (sign + nz);
      const b = nx * ny * a;
      const b1x = 1 + sign * nx * nx * a, b1y = sign * b, b1z = -sign * nx;
      const b2x = b, b2y = sign + ny * ny * a, b2z = -ny;

      const ox = px + nx * rayBias;
      const oy = py + ny * rayBias;
      const oz = pz + nz * rayBias;

      const ju = (q * 0.754877666) % 1;
      const jv = (q * 0.569840291) % 1;

      let occSum = 0;
      let irR = 0, irG = 0, irB = 0;

      for (let s = 0; s < sCount; s++) {
        const u1 = (hemiU[s] + ju) % 1;
        const u2 = (hemiV[s] + jv) % 1;
        const r = Math.sqrt(u1);
        const phi = TWO_PI * u2;
        const lx = r * Math.cos(phi);
        const ly = r * Math.sin(phi);
        const lz = Math.sqrt(Math.max(0, 1 - u1));

        const dx = b1x * lx + b2x * ly + nx * lz;
        const dy = b1y * lx + b2y * ly + ny * lz;
        const dz = b1z * lx + b2z * ly + nz * lz;

        const invX = Math.abs(dx) > 1e-12 ? 1 / dx : 1e12;
        const invY = Math.abs(dy) > 1e-12 ? 1 / dy : 1e12;
        const invZ = Math.abs(dz) > 1e-12 ? 1 / dz : 1e12;

        let bestT = rad;
        let bestTri = -1;

        if (aabbDist(nodeBounds, 0, ox, oy, oz, invX, invY, invZ, 1e-5, bestT) < bestT) {
          let sp = 1;
          tStack[0] = 0;
          while (sp > 0) {
            const ni = tStack[--sp];
            const tc = nodeTriCount[ni];
            if (tc > 0) {
              const first = nodeLeftFirst[ni];
              for (let j = first; j < first + tc; j++) {
                const ti = order[j];
                const pxT = dy * e2z[ti] - dz * e2y[ti];
                const pyT = dz * e2x[ti] - dx * e2z[ti];
                const pzT = dx * e2y[ti] - dy * e2x[ti];
                const det = e1x[ti] * pxT + e1y[ti] * pyT + e1z[ti] * pzT;
                if (Math.abs(det) < EPS) continue;
                const invDet = 1 / det;
                const tx = ox - v0x[ti];
                const ty = oy - v0y[ti];
                const tz = oz - v0z[ti];
                const u = (tx * pxT + ty * pyT + tz * pzT) * invDet;
                if (u < 0 || u > 1) continue;
                const qx = ty * e1z[ti] - tz * e1y[ti];
                const qy = tz * e1x[ti] - tx * e1z[ti];
                const qz = tx * e1y[ti] - ty * e1x[ti];
                const v = (dx * qx + dy * qy + dz * qz) * invDet;
                if (v < 0 || u + v > 1) continue;
                const t = (e2x[ti] * qx + e2y[ti] * qy + e2z[ti] * qz) * invDet;
                if (t > 1e-5 && t < bestT) {
                  bestT = t;
                  bestTri = ti;
                }
              }
            } else {
              const li = nodeLeftFirst[ni];
              const ri = li + 1;
              const dl = aabbDist(nodeBounds, li * 6, ox, oy, oz, invX, invY, invZ, 1e-5, bestT);
              const dr = aabbDist(nodeBounds, ri * 6, ox, oy, oz, invX, invY, invZ, 1e-5, bestT);
              if (dl < bestT && dr < bestT) {
                if (dl < dr) {
                  if (sp + 2 <= tStack.length) { tStack[sp++] = ri; tStack[sp++] = li; }
                } else {
                  if (sp + 2 <= tStack.length) { tStack[sp++] = li; tStack[sp++] = ri; }
                }
              } else if (dl < bestT && sp < tStack.length) {
                tStack[sp++] = li;
              } else if (dr < bestT && sp < tStack.length) {
                tStack[sp++] = ri;
              }
            }
          }
        }

        if (bestTri >= 0) {
          const ratio = bestT * invRad;
          const weight = 1 - ratio * ratio;
          occSum += weight;
          irR += tRadR[bestTri] * weight * bInt;
          irG += tRadG[bestTri] * weight * bInt;
          irB += tRadB[bestTri] * weight * bInt;
        } else {
          irR += skyR;
          irG += skyG;
          irB += skyB;
        }
      }

      aoOut[q] = Math.max(0, Math.min(1, 1 - occSum * invS));
      irrOut[q * 3] = Math.max(0, irR * invS);
      irrOut[q * 3 + 1] = Math.max(0, irG * invS);
      irrOut[q * 3 + 2] = Math.max(0, irB * invS);
    }

    return {ao: aoOut, irradiance: irrOut, usedNative: false};
  }

  /**
   * Bakes ambient occlusion (and optional 1-bounce diffuse + emissive irradiance)
   * into every static mesh in `scene`.
   */
  // tslint:disable-next-line:no-any Dynamic Scene across realms.
  function bakeSceneAO(scene: any, options: AOBakeOptions = {}): AOBakeResult {
    const t0 = Date.now();
    const bounce = Boolean(options?.bounce);
    if (!scene) {
      return {
        meshCount: 0,
        vertexCount: 0,
        triangleCount: 0,
        subdividedMeshes: 0,
        usedNativeKernel: false,
        averageAO: 1,
        bakeMs: 0,
        bounceEnabled: bounce,
      };
    }
    scene.updateMatrixWorld?.(true);

    const samples = Math.round(clampNum(options.samples, 4, 128, 32));
    const wantWeld = Boolean(options?.weldCoplanar);
    const smoothPasses = Math.round(clampNum(options?.smoothPasses, 0, 16, 0));
    const smoothSelfWeight = clampNum(options?.smoothSelfWeight, 0, 1, 0.55);
    const weldPosScale = clampNum(options?.weldPosScale, 0.1, 10000, 50);
    const weldNormScale = clampNum(options?.weldNormScale, 0.5, 1000, 4);
    const smoothMinVerts = Math.max(0, Math.round(clampNum(options?.smoothMinVerts, 0, 1000000, 9)));
    const smoothMaxVerts = Math.max(0, Math.round(clampNum(options?.smoothMaxVerts, 0, 1000000, 8000)));
    const wantPostSmooth = wantWeld || smoothPasses > 0;
    const radius = clampNum(options.radius, 0.05, 10, 0.6);
    const intensity = clampNum(options.intensity, 0, 2, 1.0);
    const maxEdgeLength =
      options.maxEdgeLength === 0
        ? 0
        : clampNum(options.maxEdgeLength, 0.05, 10, 0.35);
    const maxSubdivLevels = Math.round(
      clampNum(options.maxSubdivisionLevels, 0, 4, 3),
    );
    const maxTotalVertices = Math.round(
      clampNum(options.maxTotalVertices, 1000, 100000, 100000),
    );

    // Collect visible static mesh nodes.
    // tslint:disable-next-line:no-any Dynamic mesh nodes.
    const includeDynamic = Boolean(options?.includeDynamic);
    const meshes: Array<{mesh: any; matrix: ArrayLike<number>}> = [];
    const seenGeos = new Set<unknown>();
    const visit = (node: any) => {
      if (
        !node ||
        node.visible === false ||
        isColliderOnly(node.userData?.xr?.collider ?? node.userData?.collider) ||
        (!includeDynamic && isDynamicMobilityNode(node))
      ) {
        return;
      }
      if (
        node.geometry &&
        node.material &&
        !node.isLight &&
        !node.isCamera &&
        !node.isPoints &&
        !node.isLine &&
        !node.isSprite &&
        node.userData?.aoBake !== false
      ) {
        const m = node.matrixWorld?.elements ?? [
          1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
        ];
        meshes.push({mesh: node, matrix: m});
      }
      if (Array.isArray(node.children)) {
        for (const c of node.children) visit(c);
      }
    };
    visit(scene);

    if (meshes.length === 0) {
      return {
        meshCount: 0,
        vertexCount: 0,
        triangleCount: 0,
        subdividedMeshes: 0,
        usedNativeKernel: false,
        averageAO: 1,
      };
    }

    // Total existing vertices before subdivision.
    let totalVerts = 0;
    for (const item of meshes) {
      const pa = item.mesh.geometry?.getAttribute?.('position');
      if (pa) totalVerts += pa.count;
    }

    // Clone shared geometries (or shared kit sprig templates) before mutating
    // per-instance world-space AO so distinct meshes / cached templates stay isolated.
    let subdividedMeshes = 0;
    for (const item of meshes) {
      let geo = item.mesh.geometry;
      if (
        (seenGeos.has(geo) || Boolean(geo?.userData?.__sharedSprigTemplate)) &&
        typeof geo.clone === 'function'
      ) {
        geo = geo.clone();
        if (geo.userData && '__sharedSprigTemplate' in geo.userData) {
          geo.userData = {...geo.userData, __sharedSprigTemplate: false};
        }
        item.mesh.geometry = geo;
      }
      seenGeos.add(geo);
      if (maxEdgeLength > 0 && maxSubdivLevels > 0 && totalVerts < maxTotalVertices) {
        const before = geo.getAttribute?.('position')?.count ?? 0;
        const perMeshCap = before + Math.max(0, maxTotalVertices - totalVerts);
        if (
          subdivideGeometryAdaptive(
            geo,
            item.matrix,
            maxEdgeLength,
            maxSubdivLevels,
            perMeshCap,
          )
        ) {
          const after = geo.getAttribute?.('position')?.count ?? before;
          totalVerts += Math.max(0, after - before);
          subdividedMeshes++;
        }
      }
    }

    // Flatten world positions, normals, and indices for all occluders.
    const extracted: Array<{
      // tslint:disable-next-line:no-any
      mesh: any;
      wPos: Float32Array;
      wNorm: Float32Array;
      idx: Uint32Array;
      vCount: number;
      vertOffset: number;
    }> = [];
    let flatVertCount = 0;
    let flatIdxCount = 0;

    for (const item of meshes) {
      const data = extractWorldMeshData(item.mesh.geometry, item.matrix);
      if (!data) continue;
      extracted.push({
        mesh: item.mesh,
        wPos: data.wPos,
        wNorm: data.wNorm,
        idx: data.idx,
        vCount: data.vCount,
        vertOffset: flatVertCount,
      });
      flatVertCount += data.vCount;
      flatIdxCount += data.idx.length;
    }

    if (flatVertCount === 0 || flatIdxCount < 3) {
      return {
        meshCount: 0,
        vertexCount: 0,
        triangleCount: 0,
        subdividedMeshes,
        usedNativeKernel: false,
        averageAO: 1,
      };
    }

    if (deferNativeAO) {
      // Clear any stale `__tlAOTarget` flags from an earlier bake() call (even on other subtrees).
      for (const prev of lastDeferredTargets) {
        if (prev?.userData && '__tlAOTarget' in prev.userData) {
          try {
            delete prev.userData.__tlAOTarget;
          } catch {}
        }
      }
      lastDeferredTargets.clear();
      const clearTargets = (node: any) => {
        if (!node || typeof node !== 'object') return;
        if (node.userData && '__tlAOTarget' in node.userData) {
          try {
            delete node.userData.__tlAOTarget;
          } catch {}
        }
        if (Array.isArray(node.children)) {
          for (const c of node.children) clearTargets(c);
        }
      };
      clearTargets(scene);

      // Verify every selected mesh can be tagged; if a frozen userData prevents tagging,
      // roll back cleanly and fall through to synchronous JS AO baking.
      let canDeferAll = true;
      for (const e of extracted) {
        if (!e.mesh.userData || typeof e.mesh.userData !== 'object') {
          try {
            e.mesh.userData = {};
          } catch {
            canDeferAll = false;
            break;
          }
        }
        try {
          e.mesh.userData.__tlAOTarget = 1;
          if (e.mesh.userData.__tlAOTarget !== 1) {
            canDeferAll = false;
            break;
          }
          lastDeferredTargets.add(e.mesh);
        } catch {
          canDeferAll = false;
          break;
        }
      }

      if (!canDeferAll) {
        for (const prev of lastDeferredTargets) {
          try {
            delete prev.userData.__tlAOTarget;
          } catch {}
        }
        lastDeferredTargets.clear();
      } else {
        for (const e of extracted) {
          const geo = e.mesh.geometry;
          const vc = e.vCount;
          const existingCol = geo.getAttribute?.('color');
          let baseCol: Float32Array;
          const existingColStride = existingCol?.itemSize === 4 ? 4 : 3;
          const decodedExistingCol =
            existingCol && existingCol.count >= vc
              ? decodeAttrToF32(existingCol, existingColStride)
              : null;
          if (geo._aoBaseColor instanceof Float32Array && geo._aoBaseColor.length >= vc * 3) {
            baseCol = new Float32Array(vc * 3);
            baseCol.set(geo._aoBaseColor.subarray(0, vc * 3));
          } else if (decodedExistingCol && decodedExistingCol.length >= vc * existingColStride) {
            baseCol = new Float32Array(vc * 3);
            for (let i = 0; i < vc; i++) {
              baseCol[i * 3] = decodedExistingCol[i * existingColStride];
              baseCol[i * 3 + 1] = decodedExistingCol[i * existingColStride + 1];
              baseCol[i * 3 + 2] = decodedExistingCol[i * existingColStride + 2];
            }
            geo._aoBaseColor = baseCol.slice();
          } else {
            baseCol = new Float32Array(vc * 3);
            baseCol.fill(1);
            geo._aoBaseColor = null;
          }
          const BA = resolveBACtor(geo);
          geo.setAttribute(
            'color',
            typeof BA === 'function' && BA !== Object
              ? new BA(baseCol, 3)
              : {array: baseCol, itemSize: 3, count: vc},
          );
          const mats = Array.isArray(e.mesh.material)
            ? e.mesh.material
            : [e.mesh.material];
          for (const mat of mats) {
            if (mat && typeof mat === 'object') {
              mat.vertexColors = true;
            }
          }
        }

        if (scene && typeof scene === 'object') {
          if (!scene.userData || typeof scene.userData !== 'object') {
            try {
              scene.userData = {};
            } catch {}
          }
          try {
            if (scene.userData && typeof scene.userData === 'object') {
              scene.userData.__tlAOBaked = true;
            }
          } catch {}
        }

        const maxAllowedTris = allowTrustedLimits ? MAX_TRUSTED_TRIS : MAX_TRIS;
        const rayBias = clampNum(
          options.bias,
          1e-5,
          radius * 0.25,
          Math.max(0.002, radius * 0.01),
        );
        const sunDir = options.sunDirection ?? [0.45, 0.82, 0.35];
        const sunCol = options.sunColor ?? [1.0, 0.96, 0.88];
        const skyCol = options.skyColor ?? [0.45, 0.62, 0.85];
        pendingNativeAO = {
          samples,
          radius,
          intensity,
          bias: rayBias,
          bounce,
          bounceIntensity: clampNum(options.bounceIntensity, 0, 2, 0.75),
          sunDirection: [Number(sunDir[0]) || 0, Number(sunDir[1]) || 0, Number(sunDir[2]) || 0],
          sunColor: [Number(sunCol[0]) || 0, Number(sunCol[1]) || 0, Number(sunCol[2]) || 0],
          skyColor: [Number(skyCol[0]) || 0, Number(skyCol[1]) || 0, Number(skyCol[2]) || 0],
          emissiveBoost: clampNum(options.emissiveBoost, 0, 4, 1.0),
          maxTriangles:
            typeof options.maxTriangles === 'number' &&
            Number.isFinite(options.maxTriangles) &&
            options.maxTriangles >= 1
              ? Math.min(maxAllowedTris, Math.floor(options.maxTriangles))
              : null,
          ...(wantPostSmooth
            ? {
                weldCoplanar: wantWeld,
                smoothPasses,
                smoothSelfWeight,
                weldPosScale,
                weldNormScale,
                smoothMinVerts,
                smoothMaxVerts,
              }
            : {}),
        };
        return {
          meshCount: extracted.length,
          vertexCount: flatVertCount,
          triangleCount: Math.floor(flatIdxCount / 3),
          subdividedMeshes,
          usedNativeKernel: true,
          averageAO: 1,
          bakeMs: Math.max(0, Date.now() - t0),
          bounceEnabled: bounce,
        };
      }
    }

    const allPos = new Float32Array(flatVertCount * 3);
    const allNorm = new Float32Array(flatVertCount * 3);
    const allIdx = new Uint32Array(flatIdxCount);
    const allLocalIdx = wantPostSmooth ? new Uint32Array(flatIdxCount) : null;
    const postMeshCounts = wantPostSmooth ? new Uint32Array(extracted.length * 2) : null;
    let iOff = 0;
    for (let eiIdx = 0; eiIdx < extracted.length; eiIdx++) {
      const e = extracted[eiIdx]!;
      const vo = e.vertOffset;
      const ei = e.idx;
      const el = ei.length;
      allPos.set(e.wPos, vo * 3);
      allNorm.set(e.wNorm, vo * 3);
      if (allLocalIdx && postMeshCounts) {
        allLocalIdx.set(ei, iOff);
        postMeshCounts[eiIdx * 2] = e.vCount;
        postMeshCounts[eiIdx * 2 + 1] = el;
      }
      if (vo === 0) {
        allIdx.set(ei, iOff);
        iOff += el;
      } else {
        for (let k = 0; k < el; k++) {
          allIdx[iOff++] = ei[k]! + vo;
        }
      }
    }

    let ao: Float32Array;
    let irradiance: Float32Array | null = null;
    let usedNative = false;

    if (bounce) {
      const totalTris = Math.floor(flatIdxCount / 3);
      const triAlbedo = new Float32Array(totalTris * 3);
      const triEmissive = new Float32Array(totalTris * 3);
      let tCursor = 0;
      for (const e of extracted) {
        const mat = Array.isArray(e.mesh.material)
          ? e.mesh.material[0]
          : e.mesh.material;
        const col = mat?.color;
        const ar = typeof col?.r === 'number' ? col.r : 0.8;
        const ag = typeof col?.g === 'number' ? col.g : 0.8;
        const ab = typeof col?.b === 'number' ? col.b : 0.8;
        const em = mat?.emissive;
        const ei =
          typeof mat?.emissiveIntensity === 'number' &&
          Number.isFinite(mat.emissiveIntensity)
            ? mat.emissiveIntensity
            : 1.0;
        const er = (typeof em?.r === 'number' ? em.r : 0) * ei;
        const eg = (typeof em?.g === 'number' ? em.g : 0) * ei;
        const eb = (typeof em?.b === 'number' ? em.b : 0) * ei;
        const mTris = Math.floor(e.idx.length / 3);
        for (let k = 0; k < mTris; k++) {
          triAlbedo[tCursor * 3] = ar;
          triAlbedo[tCursor * 3 + 1] = ag;
          triAlbedo[tCursor * 3 + 2] = ab;
          triEmissive[tCursor * 3] = er;
          triEmissive[tCursor * 3 + 1] = eg;
          triEmissive[tCursor * 3 + 2] = eb;
          tCursor++;
        }
      }
      const res = computeVertexIrradiance(
        allPos,
        allIdx,
        triAlbedo,
        triEmissive,
        allPos,
        allNorm,
        samples,
        radius,
        options.bias,
        options.sunDirection ?? [0.45, 0.82, 0.35],
        options.sunColor ?? [1.0, 0.96, 0.88],
        options.skyColor ?? [0.45, 0.62, 0.85],
        options.bounceIntensity ?? 0.75,
        options.emissiveBoost ?? 1.0,
        options.maxTriangles,
      );
      ao = res.ao;
      irradiance = res.irradiance;
      usedNative = res.usedNative;
    } else {
      const res = computeVertexAO(
        allPos,
        allIdx,
        allPos,
        allNorm,
        samples,
        radius,
        options.bias,
        options.maxTriangles,
      );
      ao = res.ao;
      usedNative = res.usedNative;
    }

    let aoSum = 0;
    let irrSumR = 0;
    let irrSumG = 0;
    let irrSumB = 0;
    const allBakedCol = wantPostSmooth ? new Float32Array(flatVertCount * 3) : null;
    for (let eiIdx = 0; eiIdx < extracted.length; eiIdx++) {
      const e = extracted[eiIdx]!;
      const geo = e.mesh.geometry;
      const vc = e.vCount;
      const vo = e.vertOffset;
      const existingCol = geo.getAttribute?.('color');
      let baseCol: Float32Array | null;
      const existingColStride = existingCol?.itemSize === 4 ? 4 : 3;
      const decodedExistingCol =
        geo._aoBaseColor === undefined && existingCol && existingCol.count >= vc
          ? decodeAttrToF32(existingCol, existingColStride)
          : null;
      if (geo._aoBaseColor !== undefined) {
        baseCol = geo._aoBaseColor;
      } else if (decodedExistingCol && decodedExistingCol.length >= vc * existingColStride) {
        if (existingColStride === 3) {
          baseCol = decodedExistingCol.slice(0, vc * 3);
        } else {
          baseCol = new Float32Array(vc * 3);
          for (let i = 0, o = 0, s = 0; i < vc; i++, o += 3, s += 4) {
            baseCol[o] = decodedExistingCol[s]!;
            baseCol[o + 1] = decodedExistingCol[s + 1]!;
            baseCol[o + 2] = decodedExistingCol[s + 2]!;
          }
        }
        geo._aoBaseColor = baseCol;
      } else {
        baseCol = null;
        geo._aoBaseColor = null;
      }

      const baked = allBakedCol
        ? allBakedCol.subarray(vo * 3, (vo + vc) * 3)
        : new Float32Array(vc * 3);
      if (irradiance) {
        for (let i = 0, o = 0, io = vo * 3; i < vc; i++, o += 3, io += 3) {
          let f = 1 - intensity * (1 - ao[vo + i]!);
          if (f < 0) f = 0;
          else if (f > 1) f = 1;
          aoSum += f;
          const ir = irradiance[io]!;
          const ig = irradiance[io + 1]!;
          const ib = irradiance[io + 2]!;
          irrSumR += ir;
          irrSumG += ig;
          irrSumB += ib;
          const fh = f * 0.5;
          let cr = fh + ir;
          if (cr < 0.04) cr = 0.04;
          else if (cr > 1) cr = 1;
          let cg = fh + ig;
          if (cg < 0.04) cg = 0.04;
          else if (cg > 1) cg = 1;
          let cb = fh + ib;
          if (cb < 0.04) cb = 0.04;
          else if (cb > 1) cb = 1;
          if (baseCol) {
            const br = baseCol[o]! * cr;
            const bg = baseCol[o + 1]! * cg;
            const bb = baseCol[o + 2]! * cb;
            baked[o] = br > 1 ? 1 : br;
            baked[o + 1] = bg > 1 ? 1 : bg;
            baked[o + 2] = bb > 1 ? 1 : bb;
          } else {
            baked[o] = cr;
            baked[o + 1] = cg;
            baked[o + 2] = cb;
          }
        }
      } else if (baseCol) {
        for (let i = 0, o = 0; i < vc; i++, o += 3) {
          let f = 1 - intensity * (1 - ao[vo + i]!);
          if (f < 0) f = 0;
          else if (f > 1) f = 1;
          aoSum += f;
          baked[o] = baseCol[o]! * f;
          baked[o + 1] = baseCol[o + 1]! * f;
          baked[o + 2] = baseCol[o + 2]! * f;
        }
      } else {
        for (let i = 0, o = 0; i < vc; i++, o += 3) {
          let f = 1 - intensity * (1 - ao[vo + i]!);
          if (f < 0) f = 0;
          else if (f > 1) f = 1;
          aoSum += f;
          baked[o] = f;
          baked[o + 1] = f;
          baked[o + 2] = f;
        }
      }
      if (!allBakedCol) {
        const BA = resolveBACtor(geo);
        geo.setAttribute(
          'color',
          typeof BA === 'function' && BA !== Object
            ? new BA(baked, 3)
            : {array: baked, itemSize: 3, count: vc},
        );
      }

      // Enable vertexColors on material(s) so `three-convert.ts` always emits
      // `COLOR_0` into GLB and USDZ across all renderers.
      const mats = Array.isArray(e.mesh.material)
        ? e.mesh.material
        : [e.mesh.material];
      for (const mat of mats) {
        if (mat && typeof mat === 'object') {
          mat.vertexColors = true;
        }
      }
    }

    if (allBakedCol && allLocalIdx && postMeshCounts) {
      const wsRes = runWeldSmoothFlat(
        allPos,
        allNorm,
        allBakedCol,
        allLocalIdx,
        postMeshCounts,
        wantWeld,
        smoothPasses,
        smoothSelfWeight,
        weldPosScale,
        weldNormScale,
        smoothMinVerts,
        smoothMaxVerts,
      );
      const finalCol = wsRes.colors;
      for (let eiIdx = 0; eiIdx < extracted.length; eiIdx++) {
        const e = extracted[eiIdx]!;
        const geo = e.mesh.geometry;
        const vc = e.vCount;
        const slice = finalCol.slice(e.vertOffset * 3, (e.vertOffset + vc) * 3);
        const BA = resolveBACtor(geo);
        geo.setAttribute(
          'color',
          typeof BA === 'function' && BA !== Object
            ? new BA(slice, 3)
            : {array: slice, itemSize: 3, count: vc},
        );
      }
    }

    if (scene && typeof scene === 'object') {
      if (!scene.userData || typeof scene.userData !== 'object') {
        try {
          scene.userData = {};
        } catch {}
      }
      try {
        if (scene.userData && typeof scene.userData === 'object') {
          scene.userData.__tlAOBaked = true;
        }
      } catch {}
    }

    return {
      meshCount: extracted.length,
      vertexCount: flatVertCount,
      triangleCount: Math.floor(flatIdxCount / 3),
      subdividedMeshes,
      usedNativeKernel: usedNative,
      averageAO: flatVertCount > 0 ? aoSum / flatVertCount : 1,
      bakeMs: Math.max(0, Date.now() - t0),
      bounceEnabled: bounce,
      ...(irradiance && flatVertCount > 0
        ? {
            averageIrradiance: [
              irrSumR / flatVertCount,
              irrSumG / flatVertCount,
              irrSumB / flatVertCount,
            ] as [number, number, number],
          }
        : {}),
    };
  }

  function runWeldSmoothFlat(
    wPos: Float32Array,
    wNorm: Float32Array,
    colors: Float32Array,
    localIdx: Uint32Array,
    meshCounts: Uint32Array,
    weldCoplanar: boolean,
    smoothPasses: number,
    selfWeight: number,
    posScale: number,
    normScale: number,
    minVerts: number,
    maxVerts: number,
  ): {colors: Float32Array; usedNative: boolean} {
    const totalVerts = Math.min(
      (wPos.length / 3) | 0,
      (wNorm.length / 3) | 0,
      (colors.length / 3) | 0,
    );
    if (totalVerts === 0) return {colors: new Float32Array(0), usedNative: false};
    const params = new Float32Array([
      weldCoplanar ? 1 : 0,
      smoothPasses,
      selfWeight,
      posScale,
      normScale,
      minVerts,
      maxVerts,
    ]);
    // tslint:disable-next-line:no-any Native hook injected on globalThis by host compiler.
    const nativeFn = (globalThis as Record<string, any>)[
      '__three_live_native_ao_weld_smooth__'
    ] as
      | ((
          p: Float32Array,
          n: Float32Array,
          c: Float32Array,
          idx: Uint32Array,
          mc: Uint32Array,
          prm: Float32Array,
        ) => Float32Array)
      | undefined;
    if (typeof nativeFn === 'function') {
      const res = nativeFn(wPos, wNorm, colors, localIdx, meshCounts, params);
      if (res && res.length >= totalVerts * 3) {
        return {
          colors:
            res.length === totalVerts * 3
              ? res
              : res.subarray(0, totalVerts * 3),
          usedNative: true,
        };
      }
    }

    // Pure-JS twin matching `ao_bake.rs::weld_and_smooth_ao_native` in f64 precision.
    const out = colors.slice(0, totalVerts * 3);
    const doWeld = params[0]! !== 0;
    const passes = Math.max(0, Math.min(16, Math.round(params[1]!)));
    const selfW = Math.max(0, Math.min(1, params[2]!));
    const nbrW = 1 - selfW;
    const ps = Math.max(0.1, Math.min(10000, params[3]!));
    const ns = Math.max(0.5, Math.min(1000, params[4]!));
    const minV = Math.max(0, Math.round(params[5]!));
    const maxV = Math.max(0, Math.round(params[6]!));
    if (!doWeld && passes === 0) return {colors: out, usedNative: false};

    let slotOf: Uint32Array | null = null;
    const sumR: number[] = [];
    const sumG: number[] = [];
    const sumB: number[] = [];
    const slotCnt: number[] = [];
    let anyWelded = false;
    const qRound = (x: number) => (Number.isFinite(x) ? Math.round(x) : 0);

    if (doWeld) {
      const map = new Map<string, number>();
      slotOf = new Uint32Array(totalVerts);
      for (let v = 0, b = 0; v < totalVerts; v++, b += 3) {
        const key = `${qRound(wPos[b]! * ps)},${qRound(wPos[b + 1]! * ps)},${qRound(wPos[b + 2]! * ps)},${qRound(wNorm[b]! * ns)},${qRound(wNorm[b + 1]! * ns)},${qRound(wNorm[b + 2]! * ns)}`;
        let sid = map.get(key);
        if (sid === undefined) {
          sid = slotCnt.length;
          map.set(key, sid);
          sumR.push(out[b]!);
          sumG.push(out[b + 1]!);
          sumB.push(out[b + 2]!);
          slotCnt.push(1);
        } else {
          sumR[sid] += out[b]!;
          sumG[sid] += out[b + 1]!;
          sumB[sid] += out[b + 2]!;
          slotCnt[sid] += 1;
          anyWelded = true;
        }
        slotOf[v] = sid;
      }
      if (anyWelded) {
        for (let v = 0, b = 0; v < totalVerts; v++, b += 3) {
          const sid = slotOf[v]!;
          const c = slotCnt[sid]!;
          if (c > 1) {
            const inv = 1 / c;
            out[b] = sumR[sid]! * inv;
            out[b + 1] = sumG[sid]! * inv;
            out[b + 2] = sumB[sid]! * inv;
          }
        }
      }
    }

    if (passes > 0 && localIdx.length >= 3 && meshCounts.length >= 2) {
      let sBuf = new Float64Array(0);
      let cBuf = new Uint32Array(0);
      const mPairs = (meshCounts.length / 2) | 0;
      for (let pass = 0; pass < passes; pass++) {
        let vOff = 0;
        let iOff = 0;
        for (let mi = 0; mi < mPairs; mi++) {
          const vc = Math.min(meshCounts[mi * 2]!, totalVerts - vOff);
          const ic = Math.min(meshCounts[mi * 2 + 1]!, localIdx.length - iOff);
          if (ic >= 3 && vc >= minV && (maxV === 0 || vc <= maxV)) {
            if (cBuf.length < vc) {
              sBuf = new Float64Array(vc * 3);
              cBuf = new Uint32Array(vc);
            } else {
              sBuf.fill(0, 0, vc * 3);
              cBuf.fill(0, 0, vc);
            }
            const base3 = vOff * 3;
            const iEnd = iOff + ic - (ic % 3);
            for (let t = iOff; t < iEnd; t += 3) {
              const a = localIdx[t]!;
              const b = localIdx[t + 1]!;
              const c = localIdx[t + 2]!;
              if (a < vc && b < vc && c < vc) {
                const a3 = a * 3, b3 = b * 3, c3 = c * 3;
                const oa0 = out[base3 + a3]!, oa1 = out[base3 + a3 + 1]!, oa2 = out[base3 + a3 + 2]!;
                const ob0 = out[base3 + b3]!, ob1 = out[base3 + b3 + 1]!, ob2 = out[base3 + b3 + 2]!;
                const oc0 = out[base3 + c3]!, oc1 = out[base3 + c3 + 1]!, oc2 = out[base3 + c3 + 2]!;
                sBuf[a3] += ob0 + oc0; sBuf[a3 + 1] += ob1 + oc1; sBuf[a3 + 2] += ob2 + oc2; cBuf[a] += 2;
                sBuf[b3] += oa0 + oc0; sBuf[b3 + 1] += oa1 + oc1; sBuf[b3 + 2] += oa2 + oc2; cBuf[b] += 2;
                sBuf[c3] += oa0 + ob0; sBuf[c3 + 1] += oa1 + ob1; sBuf[c3 + 2] += oa2 + ob2; cBuf[c] += 2;
              }
            }
            for (let v = 0, v3 = 0, bv = base3; v < vc; v++, v3 += 3, bv += 3) {
              const c = cBuf[v]!;
              if (c === 0) continue;
              const inv = 1 / c;
              out[bv] = selfW * out[bv]! + nbrW * (sBuf[v3]! * inv);
              out[bv + 1] = selfW * out[bv + 1]! + nbrW * (sBuf[v3 + 1]! * inv);
              out[bv + 2] = selfW * out[bv + 2]! + nbrW * (sBuf[v3 + 2]! * inv);
            }
          }
          vOff += vc;
          iOff += ic;
        }
      }
      if (anyWelded && slotOf) {
        for (let s = 0; s < slotCnt.length; s++) {
          sumR[s] = 0;
          sumG[s] = 0;
          sumB[s] = 0;
        }
        for (let v = 0, b = 0; v < totalVerts; v++, b += 3) {
          const sid = slotOf[v]!;
          if (slotCnt[sid]! > 1) {
            sumR[sid] += out[b]!;
            sumG[sid] += out[b + 1]!;
            sumB[sid] += out[b + 2]!;
          }
        }
        for (let v = 0, b = 0; v < totalVerts; v++, b += 3) {
          const sid = slotOf[v]!;
          const c = slotCnt[sid]!;
          if (c > 1) {
            const inv = 1 / c;
            out[b] = sumR[sid]! * inv;
            out[b + 1] = sumG[sid]! * inv;
            out[b + 2] = sumB[sid]! * inv;
          }
        }
      }
    }
    return {colors: out, usedNative: false};
  }

  /**
   * Welds baked vertex AO / RGB colors across coplanar same-normal vertices
   * (preserving 90° corners) and runs symmetric per-mesh triangle-edge Laplacian
   * smoothing (with post-smooth coplanar re-weld). Accepts an array of meshes
   * or a `Scene`/`Object3D`.
   */
  // tslint:disable-next-line:no-any Dynamic Mesh array or Scene across realms.
  function weldAndSmooth(
    meshesOrScene: any,
    options: AOWeldSmoothOptions = {},
  ): AOWeldSmoothResult {
    const weldCoplanar = options.weldCoplanar !== false;
    const smoothPasses = Math.round(clampNum(options.smoothPasses, 0, 16, 1));
    const selfWeight = clampNum(options.smoothSelfWeight, 0, 1, 0.55);
    const posScale = clampNum(options.weldPosScale, 0.1, 10000, 50);
    const normScale = clampNum(options.weldNormScale, 0.5, 1000, 4);
    const minVerts = Math.max(0, Math.round(clampNum(options.smoothMinVerts, 0, 1000000, 9)));
    const maxVerts = Math.max(0, Math.round(clampNum(options.smoothMaxVerts, 0, 1000000, 8000)));
    // tslint:disable-next-line:no-any
    const meshList: any[] = [];
    if (Array.isArray(meshesOrScene)) {
      for (let i = 0; i < meshesOrScene.length; i++) meshList.push(meshesOrScene[i]);
    } else if (meshesOrScene && typeof meshesOrScene.traverse === 'function') {
      meshesOrScene.updateMatrixWorld?.(true);
      // tslint:disable-next-line:no-any
      meshesOrScene.traverse((n: any) => {
        if (n && n.geometry) meshList.push(n);
      });
    } else if (meshesOrScene && typeof meshesOrScene.length === 'number') {
      for (let i = 0; i < meshesOrScene.length; i++) meshList.push(meshesOrScene[i]);
    }
    if (meshList.length === 0 || (!weldCoplanar && smoothPasses === 0)) {
      return {meshCount: 0, vertexCount: 0, usedNativeKernel: false};
    }

    const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    // tslint:disable-next-line:no-any
    const nativeXform = (globalThis as Record<string, any>)[
      '__three_live_native_transform_pos_norm__'
    ] as
      | ((pos: Float32Array, norm: Float32Array, mat: Float64Array) => Float32Array)
      | undefined;

    interface WsEntry {
      // tslint:disable-next-line:no-any
      colAttr: any;
      colStride: number;
      colArr: Float32Array | number[];
      vCount: number;
      wPos: Float32Array;
      wNorm: Float32Array;
      idxArr: ArrayLike<number> | null;
    }
    const entries: WsEntry[] = [];
    let totalVerts = 0;
    let totalIdx = 0;

    for (let mi = 0; mi < meshList.length; mi++) {
      const m = meshList[mi];
      const geo = m?.geometry;
      const posAttr = geo?.getAttribute?.('position');
      const normAttr = geo?.getAttribute?.('normal');
      const colAttr = geo?.getAttribute?.('color');
      if (!posAttr?.array || !normAttr?.array || !colAttr?.array) continue;
      const vc = (posAttr.count || Math.floor(posAttr.array.length / 3)) | 0;
      const colStride = colAttr.itemSize === 4 ? 4 : 3;
      if (vc <= 0 || colAttr.array.length < vc * colStride) continue;
      const srcPos = decodeAttrToF32(posAttr, 3);
      const srcNrm = decodeAttrToF32(normAttr, 3);
      const n3 = vc * 3;
      if (!srcPos || srcPos.length < n3 || !srcNrm || srcNrm.length < n3) continue;
      const mat = m.matrixWorld?.elements ?? ident;
      let wPos: Float32Array;
      let wNorm: Float32Array;
      const pView = srcPos.length === n3 ? srcPos : srcPos.subarray(0, n3);
      const nView = srcNrm.length === n3 ? srcNrm : srcNrm.subarray(0, n3);
      const xRes =
        typeof nativeXform === 'function'
          ? nativeXform(pView, nView, fillMat16(mat))
          : null;
      if (xRes && xRes.length >= n3 * 2) {
        wPos = xRes.subarray(0, n3);
        wNorm = xRes.subarray(n3, n3 * 2);
      } else {
        wPos = new Float32Array(n3);
        wNorm = new Float32Array(n3);
        const a00 = mat[0]!, a01 = mat[4]!, a02 = mat[8]!;
        const a10 = mat[1]!, a11 = mat[5]!, a12 = mat[9]!;
        const a20 = mat[2]!, a21 = mat[6]!, a22 = mat[10]!;
        const tx = mat[12]!, ty = mat[13]!, tz = mat[14]!;
        const b00 = a11 * a22 - a12 * a21;
        const b01 = a12 * a20 - a10 * a22;
        const b02 = a10 * a21 - a11 * a20;
        const det = a00 * b00 + a01 * b01 + a02 * b02;
        const useInv = Number.isFinite(det) && Math.abs(det) > 1e-10;
        const invD = useInv ? 1 / det : 1;
        const n00 = useInv ? b00 * invD : a00;
        const n01 = useInv ? (a02 * a21 - a01 * a22) * invD : a01;
        const n02 = useInv ? (a01 * a12 - a02 * a11) * invD : a02;
        const n10 = useInv ? b01 * invD : a10;
        const n11 = useInv ? (a00 * a22 - a02 * a20) * invD : a11;
        const n12 = useInv ? (a02 * a10 - a00 * a12) * invD : a12;
        const n20 = useInv ? b02 * invD : a20;
        const n21 = useInv ? (a01 * a20 - a00 * a21) * invD : a21;
        const n22 = useInv ? (a00 * a11 - a01 * a10) * invD : a22;
        for (let v = 0, b = 0; v < vc; v++, b += 3) {
          const lx = pView[b]!, ly = pView[b + 1]!, lz = pView[b + 2]!;
          wPos[b] = a00 * lx + a01 * ly + a02 * lz + tx;
          wPos[b + 1] = a10 * lx + a11 * ly + a12 * lz + ty;
          wPos[b + 2] = a20 * lx + a21 * ly + a22 * lz + tz;
          const nx = nView[b]!, ny = nView[b + 1]!, nz = nView[b + 2]!;
          const wx = n00 * nx + n01 * ny + n02 * nz;
          const wy = n10 * nx + n11 * ny + n12 * nz;
          const wz = n20 * nx + n21 * ny + n22 * nz;
          const nl = Math.hypot(wx, wy, wz) || 1;
          wNorm[b] = wx / nl;
          wNorm[b + 1] = wy / nl;
          wNorm[b + 2] = wz / nl;
        }
      }
      const idxAttr = geo.index ?? geo.getIndex?.();
      const idxArr: ArrayLike<number> | null =
        smoothPasses > 0 && idxAttr?.array && idxAttr.array.length >= 3
          ? idxAttr.array
          : null;
      entries.push({
        colAttr,
        colStride,
        colArr: colAttr.array,
        vCount: vc,
        wPos,
        wNorm,
        idxArr,
      });
      totalVerts += vc;
      if (idxArr) totalIdx += idxArr.length;
    }

    if (entries.length === 0 || totalVerts === 0) {
      return {meshCount: 0, vertexCount: 0, usedNativeKernel: false};
    }

    const allPos = new Float32Array(totalVerts * 3);
    const allNorm = new Float32Array(totalVerts * 3);
    const allCol = new Float32Array(totalVerts * 3);
    const allIdx = new Uint32Array(totalIdx);
    const meshCounts = new Uint32Array(entries.length * 2);
    let vOff = 0;
    let iOff = 0;
    for (let ei = 0; ei < entries.length; ei++) {
      const e = entries[ei]!;
      const n3 = e.vCount * 3;
      const o3 = vOff * 3;
      allPos.set(e.wPos, o3);
      allNorm.set(e.wNorm, o3);
      if (e.colStride === 3 && e.colArr instanceof Float32Array) {
        allCol.set(
          e.colArr.length === n3 ? e.colArr : e.colArr.subarray(0, n3),
          o3,
        );
      } else {
        const ca = e.colArr;
        const cs = e.colStride;
        for (let v = 0, d = o3, s = 0; v < e.vCount; v++, d += 3, s += cs) {
          allCol[d] = ca[s]!;
          allCol[d + 1] = ca[s + 1]!;
          allCol[d + 2] = ca[s + 2]!;
        }
      }
      meshCounts[ei * 2] = e.vCount;
      if (e.idxArr) {
        allIdx.set(e.idxArr, iOff);
        meshCounts[ei * 2 + 1] = e.idxArr.length;
        iOff += e.idxArr.length;
      } else {
        meshCounts[ei * 2 + 1] = 0;
      }
      vOff += e.vCount;
    }

    const res = runWeldSmoothFlat(
      allPos,
      allNorm,
      allCol,
      allIdx,
      meshCounts,
      weldCoplanar,
      smoothPasses,
      selfWeight,
      posScale,
      normScale,
      minVerts,
      maxVerts,
    );
    const out = res.colors;
    vOff = 0;
    for (let ei = 0; ei < entries.length; ei++) {
      const e = entries[ei]!;
      const n3 = e.vCount * 3;
      const o3 = vOff * 3;
      if (e.colStride === 3 && e.colArr instanceof Float32Array) {
        e.colArr.set(out.subarray(o3, o3 + n3), 0);
      } else {
        const ca = e.colArr;
        const cs = e.colStride;
        for (let v = 0, s = o3, d = 0; v < e.vCount; v++, s += 3, d += cs) {
          ca[d] = out[s]!;
          ca[d + 1] = out[s + 1]!;
          ca[d + 2] = out[s + 2]!;
        }
      }
      e.colAttr.needsUpdate = true;
      vOff += e.vCount;
    }
    return {
      meshCount: entries.length,
      vertexCount: totalVerts,
      usedNativeKernel: res.usedNative,
    };
  }

  const AOBaker = {
    bake: bakeSceneAO,
    weldAndSmooth,
    computeVertexAO,
    computeVertexIrradiance,
    subdivideGeometryAdaptive,
  };

  if (reg && typeof reg === 'object') {
    reg.authorNamespace = reg.authorNamespace || {};
    reg.authorNamespace.AOBaker = AOBaker;
  }
  if (threeNs && typeof threeNs === 'object') {
    try {
      threeNs.AOBaker = AOBaker;
    } catch {
      // THREE proxy delegates reads to reg.authorNamespace.
    }
  }
  return {
    AOBaker,
    bakeSceneAO,
    weldAndSmooth,
    computeVertexAO,
    subdivideGeometryAdaptive,
    extractWorldMeshData,
    setDeferredNativeAO(enabled: boolean) {
      deferNativeAO = Boolean(enabled);
      if (!deferNativeAO) {
        pendingNativeAO = null;
        lastDeferredTargets.clear();
      }
    },
    takeDeferredNativeAO(): Record<string, unknown> | null {
      const req = pendingNativeAO;
      pendingNativeAO = null;
      lastDeferredTargets.clear();
      return req;
    },
  };
}

const defaultExports = installAOBakerExtension(undefined, undefined, true);

/** Public `AOBaker` helper (`AOBaker.bake(scene, options)`). */
export const AOBaker = defaultExports.AOBaker;
export const bakeSceneAO = defaultExports.bakeSceneAO;
export const weldAndSmoothAO = defaultExports.weldAndSmooth;
export const computeVertexAO = defaultExports.computeVertexAO;
export const subdivideGeometryAdaptive =
  defaultExports.subdivideGeometryAdaptive;

function localUsdaMat4(
  // tslint:disable-next-line:no-any
  node: any,
): Float32Array {
  const q = node.rotation as ArrayLike<number> | undefined;
  let qx = q ? Number(q[0]) || 0 : 0;
  let qy = q ? Number(q[1]) || 0 : 0;
  let qz = q ? Number(q[2]) || 0 : 0;
  let qw = q ? (Number.isFinite(Number(q[3])) ? Number(q[3]) : 1) : 1;
  const qLen = Math.hypot(qx, qy, qz, qw);
  if (qLen > 1e-8) {
    qx /= qLen;
    qy /= qLen;
    qz /= qLen;
    qw /= qLen;
  } else {
    qx = qy = qz = 0;
    qw = 1;
  }
  const t = node.translation as ArrayLike<number> | undefined;
  const s = node.scale as ArrayLike<number> | undefined;
  return mat4FromRotationTranslationScale(
    mat4Create(),
    [qx, qy, qz, qw],
    [t ? Number(t[0]) || 0 : 0, t ? Number(t[1]) || 0 : 0, t ? Number(t[2]) || 0 : 0],
    [
      s && Number.isFinite(Number(s[0])) ? Number(s[0]) : 1,
      s && Number.isFinite(Number(s[1])) ? Number(s[1]) : 1,
      s && Number.isFinite(Number(s[2])) ? Number(s[2]) : 1,
    ],
  );
}

// tslint:disable-next-line:no-any Dynamic XR traits inspection.
function isDynamicUsdaNode(node: any): boolean {
  if (node.timeSamples?.times?.length > 0) return true;
  const xr = node.xrTraits;
  if (!xr || typeof xr !== 'object') return false;
  if (xr.grabbable === true) return true;
  if (typeof xr.grab === 'string' && xr.grab && xr.grab !== 'none') return true;
  if (xr.grab && typeof xr.grab === 'object' && xr.grab.enabled !== false) return true;
  if (xr.follow && xr.follow !== 'none') return true;
  if (xr.orbit && xr.orbit !== 'none') return true;
  const rb = xr.rigidBody ?? xr.physics;
  if (rb === 'dynamic') return true;
  return Boolean(
    rb && typeof rb === 'object' && rb.enabled !== false && (rb.body ?? rb.mode) === 'dynamic',
  );
}

// tslint:disable-next-line:no-any Dynamic USDAMeshData node.
function wrapUsdaGeo(mesh: any) {
  const mk = (arr: Float32Array | undefined, itemSize: number) =>
    arr && arr.length > 0
      ? {array: arr, itemSize, count: Math.floor(arr.length / itemSize)}
      : undefined;
  return {
    get index() {
      return mesh.indices
        ? {array: mesh.indices, itemSize: 1, count: mesh.indices.length}
        : undefined;
    },
    setIndex(arr: Uint16Array | Uint32Array | {array?: Uint16Array | Uint32Array}) {
      mesh.indices = (arr as {array?: Uint16Array | Uint32Array})?.array ?? arr;
    },
    getAttribute(name: string) {
      if (name === 'position') return mk(mesh.positions, 3);
      if (name === 'normal') return mk(mesh.normals, 3);
      if (name === 'uv') return mk(mesh.uvs, 2);
      if (name === 'color') return mk(mesh.colors, 3);
      return undefined;
    },
    // tslint:disable-next-line:no-any
    setAttribute(name: string, attr: any) {
      const arr = attr?.array;
      if (!arr) return;
      if (name === 'position') mesh.positions = arr;
      else if (name === 'normal') mesh.normals = arr;
      else if (name === 'uv') mesh.uvs = arr;
      else if (name === 'color') mesh.colors = arr;
    },
  };
}

/**
 * Automatically bakes static vertex AO into `USDAMeshData` `colors`
 * (`primvars:displayColor`) during iOS/visionOS USDZ export/transcoding.
 * Tree-shaken out of `three-live-lighting.min.js`; registered by
 * `three-live-compiler-bundle` so native iOS/visionOS & CLI get automatic AO.
 */
export function bakeUsdzMeshesAO(
  // tslint:disable-next-line:no-any Dynamic USDAMeshData hierarchy.
  meshes: any[],
  options?: {intensity?: number; radius?: number | 'auto'},
): void {
  if (!Array.isArray(meshes) || meshes.length === 0) return;
  const rawInt = Number(options?.intensity);
  const intensity = Number.isFinite(rawInt) ? Math.max(0, Math.min(2, rawInt)) : 1.0;
  if (intensity <= 0) return;

  const ident = mat4Create();
  // tslint:disable-next-line:no-any
  const collected: Array<{mesh: any; matrix: Float32Array; geo: any}> = [];
  // tslint:disable-next-line:no-any
  const walk = (node: any, parentMat: Float32Array) => {
    if (
      !node ||
      node.invisible === true ||
      (typeof node.xrTraits?.collider === 'string' &&
        /^(only|proxy|invisible)$/i.test(node.xrTraits.collider.trim())) ||
      isDynamicUsdaNode(node)
    ) {
      return;
    }
    const worldMat =
      node.translation || node.rotation || node.scale
        ? mat4Multiply(mat4Create(), parentMat, localUsdaMat4(node))
        : parentMat;
    if (
      !node.isXform &&
      node.positions?.length >= 9 &&
      node.indices?.length >= 3 &&
      (node.opacity === undefined || node.opacity >= 0.99)
    ) {
      collected.push({mesh: node, matrix: worldMat, geo: wrapUsdaGeo(node)});
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child, worldMat);
    }
  };
  for (const root of meshes) walk(root, ident);
  if (collected.length === 0) return;

  let totalVerts = 0;
  for (const item of collected) totalVerts += Math.floor(item.mesh.positions.length / 3);
  for (const item of collected) {
    if (totalVerts >= 100000) break;
    const before = Math.floor(item.mesh.positions.length / 3);
    if (subdivideGeometryAdaptive(item.geo, item.matrix, 0.35, 3, before + Math.max(0, 100000 - totalVerts))) {
      totalVerts += Math.max(0, Math.floor(item.mesh.positions.length / 3) - before);
    }
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const extracted: Array<{
    // tslint:disable-next-line:no-any
    mesh: any;
    wPos: Float32Array;
    wNorm: Float32Array;
    idx: Uint32Array;
    vCount: number;
    vertOffset: number;
  }> = [];
  let flatVertCount = 0;
  let flatIdxCount = 0;
  for (const item of collected) {
    const data = defaultExports.extractWorldMeshData(item.geo, item.matrix);
    if (!data) continue;
    for (let i = 0; i < data.wPos.length; i += 3) {
      const wx = data.wPos[i], wy = data.wPos[i + 1], wz = data.wPos[i + 2];
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
    extracted.push({mesh: item.mesh, ...data, vertOffset: flatVertCount});
    flatVertCount += data.vCount;
    flatIdxCount += data.idx.length;
  }
  if (flatVertCount === 0 || flatIdxCount < 3) return;

  const sceneRadius = Number.isFinite(minX)
    ? Math.max(0.1, 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ))
    : 1.0;
  const rawRad = options?.radius;
  const radius =
    typeof rawRad === 'number' && Number.isFinite(rawRad) && rawRad > 0
      ? Math.max(0.05, Math.min(10, rawRad))
      : Math.max(0.05, Math.min(1.5, sceneRadius * 0.08));

  const allPos = new Float32Array(flatVertCount * 3);
  const allNorm = new Float32Array(flatVertCount * 3);
  const allIdx = new Uint32Array(flatIdxCount);
  let iOff = 0;
  for (const e of extracted) {
    allPos.set(e.wPos, e.vertOffset * 3);
    allNorm.set(e.wNorm, e.vertOffset * 3);
    for (let k = 0; k < e.idx.length; k++) allIdx[iOff++] = e.idx[k] + e.vertOffset;
  }

  const {ao} = computeVertexAO(allPos, allIdx, allPos, allNorm, 32, radius);
  for (const e of extracted) {
    const m = e.mesh;
    const vc = e.vCount;
    const existingCol = m.colors?.length === vc * 3 ? (m.colors as Float32Array) : null;
    const baseCol = Array.isArray(m.color) && m.color.length >= 3 ? m.color : [1, 1, 1];
    const baked = new Float32Array(vc * 3);
    for (let i = 0; i < vc; i++) {
      const f = Math.max(0, Math.min(1, 1 - intensity * (1 - ao[e.vertOffset + i])));
      baked[i * 3] = (existingCol ? existingCol[i * 3] : baseCol[0]) * f;
      baked[i * 3 + 1] = (existingCol ? existingCol[i * 3 + 1] : baseCol[1]) * f;
      baked[i * 3 + 2] = (existingCol ? existingCol[i * 3 + 2] : baseCol[2]) * f;
    }
    m.colors = baked;
    if (!m.textures?.[0]) {
      const curMat = typeof m.materialName === 'string' && m.materialName ? m.materialName : 'DefaultMaterial';
      if (!curMat.endsWith('_vc')) m.materialName = `${curMat}_vc`;
    }
  }
}
