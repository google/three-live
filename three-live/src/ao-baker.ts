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
}

/** Diagnostic receipt returned by `AOBaker.bake(scene, options)`. */
export interface AOBakeResult {
  readonly meshCount: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly subdividedMeshes: number;
  readonly usedNativeKernel: boolean;
  readonly averageAO: number;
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
          aabbDist(nodeBounds, 0, ox, oy, oz, invX, invY, invZ, 0, rad) >= 1e29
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
              if (t > 0 && t < bestT) {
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
              0,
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
              0,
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
    if (!posAttr || !posAttr.array || posAttr.count < 3) return false;

    const maxEdgeSq = maxEdgeLength * maxEdgeLength;
    const m = worldElements;
    const normAttr = geo.getAttribute?.('normal');
    const uvAttr = geo.getAttribute?.('uv');
    const colAttr = geo.getAttribute?.('color');

    let pos = Array.from(posAttr.array as ArrayLike<number>);
    let norm = normAttr?.array
      ? Array.from(normAttr.array as ArrayLike<number>)
      : null;
    let uv = uvAttr?.array
      ? Array.from(uvAttr.array as ArrayLike<number>)
      : null;
    const colItemSize = colAttr?.itemSize === 4 ? 4 : 3;
    let col = colAttr?.array
      ? Array.from(colAttr.array as ArrayLike<number>)
      : null;
    const idxAttr = geo.index ?? geo.getIndex?.();
    let idx: number[] = idxAttr?.array
      ? Array.from(idxAttr.array as ArrayLike<number>)
      : Array.from({length: posAttr.count}, (_, k) => k);

    const hasGroups = Array.isArray(geo.groups) && geo.groups.length > 0;
    let groups: Array<{start: number; count: number; materialIndex: number}> =
      hasGroups
        ? geo.groups.map(
            (g: {start: number; count: number; materialIndex?: number}) => ({
              start: g.start,
              count: g.count,
              materialIndex: g.materialIndex ?? 0,
            }),
          )
        : [{start: 0, count: idx.length, materialIndex: 0}];

    const worldDistSq = (ia: number, ib: number): number => {
      const ax = pos[ia * 3];
      const ay = pos[ia * 3 + 1];
      const az = pos[ia * 3 + 2];
      const bx = pos[ib * 3];
      const by = pos[ib * 3 + 1];
      const bz = pos[ib * 3 + 2];
      const wax = m[0] * ax + m[4] * ay + m[8] * az + m[12];
      const way = m[1] * ax + m[5] * ay + m[9] * az + m[13];
      const waz = m[2] * ax + m[6] * ay + m[10] * az + m[14];
      const wbx = m[0] * bx + m[4] * by + m[8] * bz + m[12];
      const wby = m[1] * bx + m[5] * by + m[9] * bz + m[13];
      const wbz = m[2] * bx + m[6] * by + m[10] * bz + m[14];
      const dx = wbx - wax;
      const dy = wby - way;
      const dz = wbz - waz;
      return dx * dx + dy * dy + dz * dz;
    };

    let didSubdivide = false;
    for (let lvl = 0; lvl < maxLevels; lvl++) {
      let curVerts = Math.floor(pos.length / 3);
      if (curVerts >= vertexBudget) break;

      const midCache = new Map<string, number>();
      const getMid = (ia: number, ib: number): number => {
        const lo = ia < ib ? ia : ib;
        const hi = ia < ib ? ib : ia;
        const key = lo + '_' + hi;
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

      for (const grp of groups) {
        const gStart = nextIdx.length;
        const end = Math.min(idx.length, grp.start + grp.count);
        for (let t = grp.start; t + 2 < end; t += 3) {
          const i0 = idx[t];
          const i1 = idx[t + 1];
          const i2 = idx[t + 2];
          const s01 = worldDistSq(i0, i1) > maxEdgeSq;
          const s12 = worldDistSq(i1, i2) > maxEdgeSq;
          const s20 = worldDistSq(i2, i0) > maxEdgeSq;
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

    const BA = threeNs?.BufferAttribute ?? posAttr.constructor;
    const makeAttr = (arr: Float32Array, itemSize: number) =>
      typeof BA === 'function' && BA !== Object
        ? new BA(arr, itemSize)
        : {array: arr, itemSize, count: Math.floor(arr.length / itemSize)};
    geo.setAttribute('position', makeAttr(new Float32Array(pos), 3));
    if (norm) geo.setAttribute('normal', makeAttr(new Float32Array(norm), 3));
    if (uv) geo.setAttribute('uv', makeAttr(new Float32Array(uv), 2));
    if (col) {
      geo.setAttribute('color', makeAttr(new Float32Array(col), colItemSize));
      // Clear cached base color if subdivision resized the vertex buffer.
      delete geo._aoBaseColor;
    }
    const maxV = Math.floor(pos.length / 3);
    const idxArr = maxV > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
    if (typeof geo.setIndex === 'function') {
      geo.setIndex(idxArr);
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
    if (!posAttr || !posAttr.array || posAttr.count < 3) return null;
    const vCount = posAttr.count as number;
    const srcPos = posAttr.array as ArrayLike<number>;
    const idxAttr = geo.index ?? geo.getIndex?.();
    const rawIdx = idxAttr?.array as ArrayLike<number> | undefined;
    const idx = new Uint32Array(rawIdx ? rawIdx.length : vCount);
    if (rawIdx) {
      for (let i = 0; i < rawIdx.length; i++) idx[i] = rawIdx[i];
    } else {
      for (let i = 0; i < vCount; i++) idx[i] = i;
    }

    const wPos = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      const x = srcPos[i3];
      const y = srcPos[i3 + 1];
      const z = srcPos[i3 + 2];
      wPos[i3] = m[0] * x + m[4] * y + m[8] * z + m[12];
      wPos[i3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      wPos[i3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }

    const wNorm = new Float32Array(vCount * 3);
    const normAttr = geo.getAttribute?.('normal');
    if (normAttr && normAttr.array && normAttr.count >= vCount) {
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
      const n01 = useInv ? (a02 * a21 - a01 * a22) * invD : a01;
      const n02 = useInv ? (a01 * a12 - a02 * a11) * invD : a02;
      const n10 = useInv ? b01 * invD : a10;
      const n11 = useInv ? (a00 * a22 - a02 * a20) * invD : a11;
      const n12 = useInv ? (a02 * a10 - a00 * a12) * invD : a12;
      const n20 = useInv ? b02 * invD : a20;
      const n21 = useInv ? (a01 * a20 - a00 * a21) * invD : a21;
      const n22 = useInv ? (a00 * a11 - a01 * a10) * invD : a22;
      const srcN = normAttr.array as ArrayLike<number>;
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
   * Bakes static ambient occlusion across all visible meshes in `scene` into
   * standard glTF `COLOR_0` vertex colors (preserving any existing colors and
   * setting `material.vertexColors = true` so GLB & USDZ export preserves AO).
   */
  // tslint:disable-next-line:no-any Dynamic Scene across realms.
  function bakeSceneAO(scene: any, options: AOBakeOptions = {}): AOBakeResult {
    if (!scene) {
      return {
        meshCount: 0,
        vertexCount: 0,
        triangleCount: 0,
        subdividedMeshes: 0,
        usedNativeKernel: false,
        averageAO: 1,
      };
    }
    scene.updateMatrixWorld?.(true);

    const samples = Math.round(clampNum(options.samples, 4, 128, 32));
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

    // Clone shared geometries before mutating per-instance world-space AO so
    // two meshes sharing one BoxGeometry get distinct corner shading.
    let subdividedMeshes = 0;
    for (const item of meshes) {
      let geo = item.mesh.geometry;
      if (seenGeos.has(geo) && typeof geo.clone === 'function') {
        geo = geo.clone();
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

    const allPos = new Float32Array(flatVertCount * 3);
    const allNorm = new Float32Array(flatVertCount * 3);
    const allIdx = new Uint32Array(flatIdxCount);
    let iOff = 0;
    for (const e of extracted) {
      allPos.set(e.wPos, e.vertOffset * 3);
      allNorm.set(e.wNorm, e.vertOffset * 3);
      for (let k = 0; k < e.idx.length; k++) {
        allIdx[iOff++] = e.idx[k] + e.vertOffset;
      }
    }

    const {ao, usedNative} = computeVertexAO(
      allPos,
      allIdx,
      allPos,
      allNorm,
      samples,
      radius,
      options.bias,
      options.maxTriangles,
    );

    const BA = threeNs?.BufferAttribute;
    let aoSum = 0;
    for (const e of extracted) {
      const geo = e.mesh.geometry;
      const vc = e.vCount;
      const existingCol = geo.getAttribute?.('color');
      let baseCol: Float32Array | null;
      if (geo._aoBaseColor !== undefined) {
        baseCol = geo._aoBaseColor;
      } else if (existingCol && existingCol.array && existingCol.count >= vc) {
        const stride = existingCol.itemSize === 4 ? 4 : 3;
        baseCol = new Float32Array(vc * 3);
        const src = existingCol.array as ArrayLike<number>;
        for (let i = 0; i < vc; i++) {
          baseCol[i * 3] = src[i * stride];
          baseCol[i * 3 + 1] = src[i * stride + 1];
          baseCol[i * 3 + 2] = src[i * stride + 2];
        }
        geo._aoBaseColor = baseCol;
      } else {
        baseCol = null;
        geo._aoBaseColor = null;
      }

      const baked = new Float32Array(vc * 3);
      for (let i = 0; i < vc; i++) {
        const raw = ao[e.vertOffset + i];
        const f = Math.max(0, Math.min(1, 1 - intensity * (1 - raw)));
        aoSum += f;
        if (baseCol) {
          baked[i * 3] = baseCol[i * 3] * f;
          baked[i * 3 + 1] = baseCol[i * 3 + 1] * f;
          baked[i * 3 + 2] = baseCol[i * 3 + 2] * f;
        } else {
          baked[i * 3] = f;
          baked[i * 3 + 1] = f;
          baked[i * 3 + 2] = f;
        }
      }
      const BA =
        threeNs?.BufferAttribute ?? geo.getAttribute?.('position')?.constructor;
      geo.setAttribute(
        'color',
        typeof BA === 'function' && BA !== Object
          ? new BA(baked, 3)
          : {array: baked, itemSize: 3, count: vc},
      );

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
    };
  }

  const AOBaker = {
    bake: bakeSceneAO,
    computeVertexAO,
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
    computeVertexAO,
    subdivideGeometryAdaptive,
    extractWorldMeshData,
  };
}

const defaultExports = installAOBakerExtension(undefined, undefined, true);

/** Public `AOBaker` helper (`AOBaker.bake(scene, options)`). */
export const AOBaker = defaultExports.AOBaker;
export const bakeSceneAO = defaultExports.bakeSceneAO;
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
    setIndex(arr: Uint16Array | Uint32Array) {
      mesh.indices = arr;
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
