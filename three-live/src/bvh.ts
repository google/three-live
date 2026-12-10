/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Compact, dependency-free flat-array 8-bin Surface Area
 * Heuristic (SAH) Bounding Volume Hierarchy (`FlatBVH`) designed around
 * `three-live`'s sandboxed scene caps (`<= 300,000` triangles).
 *
 * Shared by Phase 2 (`AOBaker`) and future WebGPU/CPU ray-tracing add-ons.
 */

/** Default maximum triangles accepted by `buildFlatBVH` (matches index/3 sandbox cap). */
export const MAX_BVH_TRIANGLES = 300_000;

/**
 * Hard ceiling when a host caller opts into a higher triangle cap for trusted
 * external `.glb` assets (e.g., whole-house scenes, foliage, CAD assemblies).
 */
export const MAX_TRUSTED_BVH_TRIANGLES = 2_000_000;

/** Options for `buildFlatBVH`. */
export interface BuildBVHOptions {
  /**
   * Maximum triangles to index (default `MAX_BVH_TRIANGLES = 300_000`,
   * clamped to `[1, MAX_TRUSTED_BVH_TRIANGLES]`). Untrusted procedural scripts
   * must keep the default 300K sandbox limit; trusted host `.glb` loaders may
   * raise this up to 2M triangles.
   */
  maxTriangles?: number;
}

/** Maximum tree depth (prevents pathological splits on coincident geometry). */
export const MAX_BVH_DEPTH = 32;

const LEAF_MAX_TRIS = 4;
const SAH_BINS = 8;
const EPS_DET = 1e-8;

/** Result of a closest-hit ray intersection against `FlatBVH`. */
export interface BVHRayHit {
  /** Parametric hit distance along the ray. */
  t: number;
  /** Original input triangle index (`0..triangleCount - 1`). */
  triIndex: number;
  /** Barycentric coordinate `u` along `v1 - v0`. */
  u: number;
  /** Barycentric coordinate `v` along `v2 - v0`. */
  v: number;
}

/**
 * Flat typed-array Bounding Volume Hierarchy with iterative, allocation-free
 * ray traversal (`intersectAny`, `intersectDistance`, `intersectClosest`).
 */
export class FlatBVH {
  /** Number of indexed/valid triangles stored in the BVH. */
  readonly triangleCount: number;
  /** Number of BVH nodes (`<= 2 * triangleCount`). */
  readonly nodeCount: number;
  /**
   * Per-node AABB bounds: 6 floats per node
   * `[minX, minY, minZ, maxX, maxY, maxZ]`.
   */
  readonly nodeBounds: Float32Array;
  /**
   * Per-node metadata: 2 int32s per node `[leftFirst, triCount]`.
   * - `triCount > 0`: leaf node referencing `triOrder[leftFirst .. leftFirst + triCount)`.
   * - `triCount === 0`: interior node with children `leftFirst` and `leftFirst + 1`.
   */
  readonly nodeMeta: Int32Array;
  /** Reordered original triangle indices (`0..triangleCount - 1`). */
  readonly triOrder: Uint32Array;
  /** Precomputed triangle vertex 0 (`3 * triangleCount` floats, original order). */
  readonly triV0: Float32Array;
  /** Precomputed triangle edge `v1 - v0` (`3 * triangleCount` floats, original order). */
  readonly triE1: Float32Array;
  /** Precomputed triangle edge `v2 - v0` (`3 * triangleCount` floats, original order). */
  readonly triE2: Float32Array;

  /** Reusable traversal stack (depth <= 64, single-threaded JS safe). */
  private readonly stack = new Int32Array(64);

  constructor(
    triangleCount: number,
    nodeCount: number,
    nodeBounds: Float32Array,
    nodeMeta: Int32Array,
    triOrder: Uint32Array,
    triV0: Float32Array,
    triE1: Float32Array,
    triE2: Float32Array,
  ) {
    this.triangleCount = triangleCount;
    this.nodeCount = nodeCount;
    this.nodeBounds = nodeBounds;
    this.nodeMeta = nodeMeta;
    this.triOrder = triOrder;
    this.triV0 = triV0;
    this.triE1 = triE1;
    this.triE2 = triE2;
  }

  /**
   * Returns `true` if the ray hits any triangle strictly inside `[tMin, tMax]`.
   * Exits immediately on the first hit (ideal for shadow/AO occlusion tests).
   */
  intersectAny(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): boolean {
    if (this.nodeCount === 0 || tMax <= tMin) return false;
    const invX = dx !== 0 ? 1 / dx : dx >= 0 ? 1e30 : -1e30;
    const invY = dy !== 0 ? 1 / dy : dy >= 0 ? 1e30 : -1e30;
    const invZ = dz !== 0 ? 1 / dz : dz >= 0 ? 1e30 : -1e30;

    const bounds = this.nodeBounds;
    const meta = this.nodeMeta;
    const order = this.triOrder;
    const v0 = this.triV0;
    const e1 = this.triE1;
    const e2 = this.triE2;
    const stack = this.stack;

    if (
      rayAabbDistance(bounds, 0, ox, oy, oz, invX, invY, invZ, tMin, tMax) >=
      1e29
    ) {
      return false;
    }

    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const nodeIdx = stack[--sp];
      const mOff = nodeIdx * 2;
      const leftFirst = meta[mOff];
      const triCount = meta[mOff + 1];

      if (triCount > 0) {
        for (let i = 0; i < triCount; i++) {
          const ti = order[leftFirst + i] * 3;
          const e1x = e1[ti];
          const e1y = e1[ti + 1];
          const e1z = e1[ti + 2];
          const e2x = e2[ti];
          const e2y = e2[ti + 1];
          const e2z = e2[ti + 2];

          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -EPS_DET && det < EPS_DET) continue;

          const invDet = 1 / det;
          const tx = ox - v0[ti];
          const ty = oy - v0[ti + 1];
          const tz = oz - v0[ti + 2];
          const u = (tx * px + ty * py + tz * pz) * invDet;
          if (u < 0 || u > 1) continue;

          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * invDet;
          if (v < 0 || u + v > 1) continue;

          const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (t >= tMin && t <= tMax) return true;
        }
      } else {
        const left = leftFirst;
        const right = leftFirst + 1;
        const dL = rayAabbDistance(
          bounds,
          left * 6,
          ox,
          oy,
          oz,
          invX,
          invY,
          invZ,
          tMin,
          tMax,
        );
        const dR = rayAabbDistance(
          bounds,
          right * 6,
          ox,
          oy,
          oz,
          invX,
          invY,
          invZ,
          tMin,
          tMax,
        );
        if (dL < 1e29 && dR < 1e29) {
          if (dL <= dR) {
            if (sp + 2 <= 64) {
              stack[sp++] = right;
              stack[sp++] = left;
            }
          } else {
            if (sp + 2 <= 64) {
              stack[sp++] = left;
              stack[sp++] = right;
            }
          }
        } else if (dL < 1e29) {
          if (sp < 64) stack[sp++] = left;
        } else if (dR < 1e29) {
          if (sp < 64) stack[sp++] = right;
        }
      }
    }
    return false;
  }

  /**
   * Returns the closest hit distance `t` in `[tMin, tMax]`, or `-1` on miss.
   * Allocation-free hot path used by distance-weighted AO ray casting.
   */
  intersectDistance(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): number {
    if (this.nodeCount === 0 || tMax <= tMin) return -1;
    const invX = dx !== 0 ? 1 / dx : dx >= 0 ? 1e30 : -1e30;
    const invY = dy !== 0 ? 1 / dy : dy >= 0 ? 1e30 : -1e30;
    const invZ = dz !== 0 ? 1 / dz : dz >= 0 ? 1e30 : -1e30;

    const bounds = this.nodeBounds;
    const meta = this.nodeMeta;
    const order = this.triOrder;
    const v0 = this.triV0;
    const e1 = this.triE1;
    const e2 = this.triE2;
    const stack = this.stack;

    if (
      rayAabbDistance(bounds, 0, ox, oy, oz, invX, invY, invZ, tMin, tMax) >=
      1e29
    ) {
      return -1;
    }

    let bestT = tMax;
    let hitAny = false;
    let sp = 0;
    stack[sp++] = 0;

    while (sp > 0) {
      const nodeIdx = stack[--sp];
      const mOff = nodeIdx * 2;
      const leftFirst = meta[mOff];
      const triCount = meta[mOff + 1];

      if (triCount > 0) {
        for (let i = 0; i < triCount; i++) {
          const ti = order[leftFirst + i] * 3;
          const e1x = e1[ti];
          const e1y = e1[ti + 1];
          const e1z = e1[ti + 2];
          const e2x = e2[ti];
          const e2y = e2[ti + 1];
          const e2z = e2[ti + 2];

          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -EPS_DET && det < EPS_DET) continue;

          const invDet = 1 / det;
          const tx = ox - v0[ti];
          const ty = oy - v0[ti + 1];
          const tz = oz - v0[ti + 2];
          const u = (tx * px + ty * py + tz * pz) * invDet;
          if (u < 0 || u > 1) continue;

          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * invDet;
          if (v < 0 || u + v > 1) continue;

          const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (t >= tMin && t <= bestT) {
            bestT = t;
            hitAny = true;
          }
        }
      } else {
        const left = leftFirst;
        const right = leftFirst + 1;
        const dL = rayAabbDistance(
          bounds,
          left * 6,
          ox,
          oy,
          oz,
          invX,
          invY,
          invZ,
          tMin,
          bestT,
        );
        const dR = rayAabbDistance(
          bounds,
          right * 6,
          ox,
          oy,
          oz,
          invX,
          invY,
          invZ,
          tMin,
          bestT,
        );
        if (dL < 1e29 && dR < 1e29) {
          if (dL <= dR) {
            if (sp + 2 <= 64) {
              stack[sp++] = right;
              stack[sp++] = left;
            }
          } else {
            if (sp + 2 <= 64) {
              stack[sp++] = left;
              stack[sp++] = right;
            }
          }
        } else if (dL < 1e29) {
          if (sp < 64) stack[sp++] = left;
        } else if (dR < 1e29) {
          if (sp < 64) stack[sp++] = right;
        }
      }
    }
    return hitAny ? bestT : -1;
  }

  /**
   * Returns the closest triangle intersection in `[tMin, tMax]`, or `null`
   * if the ray misses all geometry.
   */
  intersectClosest(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
    out?: BVHRayHit,
  ): BVHRayHit | null {
    if (this.nodeCount === 0 || tMax <= tMin) return null;
    const invX = dx !== 0 ? 1 / dx : dx >= 0 ? 1e30 : -1e30;
    const invY = dy !== 0 ? 1 / dy : dy >= 0 ? 1e30 : -1e30;
    const invZ = dz !== 0 ? 1 / dz : dz >= 0 ? 1e30 : -1e30;

    const bounds = this.nodeBounds;
    const meta = this.nodeMeta;
    const order = this.triOrder;
    const v0 = this.triV0;
    const e1 = this.triE1;
    const e2 = this.triE2;
    const stack = this.stack;

    if (
      rayAabbDistance(bounds, 0, ox, oy, oz, invX, invY, invZ, tMin, tMax) >=
      1e29
    ) {
      return null;
    }

    let bestT = tMax;
    let bestTri = -1;
    let bestU = 0;
    let bestV = 0;
    let sp = 0;
    stack[sp++] = 0;

    while (sp > 0) {
      const nodeIdx = stack[--sp];
      const mOff = nodeIdx * 2;
      const leftFirst = meta[mOff];
      const triCount = meta[mOff + 1];

      if (triCount > 0) {
        for (let i = 0; i < triCount; i++) {
          const origTri = order[leftFirst + i];
          const ti = origTri * 3;
          const e1x = e1[ti];
          const e1y = e1[ti + 1];
          const e1z = e1[ti + 2];
          const e2x = e2[ti];
          const e2y = e2[ti + 1];
          const e2z = e2[ti + 2];

          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -EPS_DET && det < EPS_DET) continue;

          const invDet = 1 / det;
          const tx = ox - v0[ti];
          const ty = oy - v0[ti + 1];
          const tz = oz - v0[ti + 2];
          const u = (tx * px + ty * py + tz * pz) * invDet;
          if (u < 0 || u > 1) continue;

          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * invDet;
          if (v < 0 || u + v > 1) continue;

          const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (t >= tMin && t <= bestT) {
            bestT = t;
            bestTri = origTri;
            bestU = u;
            bestV = v;
          }
        }
      } else {
        const left = leftFirst;
        const right = leftFirst + 1;
        const dL = rayAabbDistance(
          bounds,
          left * 6,
          ox,
          oy,
          oz,
          invX,
          invY,
          invZ,
          tMin,
          bestT,
        );
        const dR = rayAabbDistance(
          bounds,
          right * 6,
          ox,
          oy,
          oz,
          invX,
          invY,
          invZ,
          tMin,
          bestT,
        );
        if (dL < 1e29 && dR < 1e29) {
          if (dL <= dR) {
            if (sp + 2 <= 64) {
              stack[sp++] = right;
              stack[sp++] = left;
            }
          } else {
            if (sp + 2 <= 64) {
              stack[sp++] = left;
              stack[sp++] = right;
            }
          }
        } else if (dL < 1e29) {
          if (sp < 64) stack[sp++] = left;
        } else if (dR < 1e29) {
          if (sp < 64) stack[sp++] = right;
        }
      }
    }

    if (bestTri < 0) return null;
    if (out) {
      out.t = bestT;
      out.triIndex = bestTri;
      out.u = bestU;
      out.v = bestV;
      return out;
    }
    return {t: bestT, triIndex: bestTri, u: bestU, v: bestV};
  }
}

/** Slab ray-AABB intersection returning entry distance, or `1e30` on miss. */
export function rayAabbDistance(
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

  if (hi >= lo && hi >= tMin && lo <= tMax) {
    return lo > tMin ? lo : tMin;
  }
  return 1e30;
}

/**
 * Builds a flat-array 8-bin SAH BVH from world-space vertex positions and
 * optional triangle indices. Non-finite or out-of-range triangles are skipped.
 */
export function buildFlatBVH(
  positions: Float32Array,
  indices?: Uint16Array | Uint32Array | null,
  options?: BuildBVHOptions,
): FlatBVH {
  const vCount = Math.floor(positions.length / 3);
  const rawTriCount = indices
    ? Math.floor(indices.length / 3)
    : Math.floor(vCount / 3);
  const reqMax = options?.maxTriangles;
  const maxTris =
    typeof reqMax === 'number' && Number.isFinite(reqMax) && reqMax >= 1
      ? Math.min(MAX_TRUSTED_BVH_TRIANGLES, Math.floor(reqMax))
      : MAX_BVH_TRIANGLES;
  const cappedTris = Math.min(rawTriCount, maxTris);
  if (cappedTris <= 0) {
    return new FlatBVH(
      0,
      0,
      new Float32Array(0),
      new Int32Array(0),
      new Uint32Array(0),
      new Float32Array(0),
      new Float32Array(0),
      new Float32Array(0),
    );
  }

  const triV0 = new Float32Array(cappedTris * 3);
  const triE1 = new Float32Array(cappedTris * 3);
  const triE2 = new Float32Array(cappedTris * 3);
  const triBounds = new Float32Array(cappedTris * 6);
  const triCentroids = new Float32Array(cappedTris * 3);
  const triOrder = new Uint32Array(cappedTris);

  let validCount = 0;
  for (let t = 0; t < cappedTris; t++) {
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;
    if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;

    const a0 = i0 * 3;
    const a1 = i1 * 3;
    const a2 = i2 * 3;
    const x0 = positions[a0];
    const y0 = positions[a0 + 1];
    const z0 = positions[a0 + 2];
    const x1 = positions[a1];
    const y1 = positions[a1 + 1];
    const z1 = positions[a1 + 2];
    const x2 = positions[a2];
    const y2 = positions[a2 + 1];
    const z2 = positions[a2 + 2];

    if (
      !Number.isFinite(x0 + y0 + z0 + x1 + y1 + z1 + x2 + y2 + z2)
    ) {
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
    triOrder[validCount++] = t;
  }

  if (validCount === 0) {
    return new FlatBVH(
      0,
      0,
      new Float32Array(0),
      new Int32Array(0),
      new Uint32Array(0),
      triV0,
      triE1,
      triE2,
    );
  }

  const maxNodes = Math.max(1, validCount * 2);
  const nodeBounds = new Float32Array(maxNodes * 6);
  const nodeMeta = new Int32Array(maxNodes * 2);

  const computeBounds = (nodeIdx: number, start: number, count: number) => {
    let minX = 1e30;
    let minY = 1e30;
    let minZ = 1e30;
    let maxX = -1e30;
    let maxY = -1e30;
    let maxZ = -1e30;
    for (let i = start; i < start + count; i++) {
      const bOff = triOrder[i] * 6;
      if (triBounds[bOff] < minX) minX = triBounds[bOff];
      if (triBounds[bOff + 1] < minY) minY = triBounds[bOff + 1];
      if (triBounds[bOff + 2] < minZ) minZ = triBounds[bOff + 2];
      if (triBounds[bOff + 3] > maxX) maxX = triBounds[bOff + 3];
      if (triBounds[bOff + 4] > maxY) maxY = triBounds[bOff + 4];
      if (triBounds[bOff + 5] > maxZ) maxZ = triBounds[bOff + 5];
    }
    const nOff = nodeIdx * 6;
    nodeBounds[nOff] = minX;
    nodeBounds[nOff + 1] = minY;
    nodeBounds[nOff + 2] = minZ;
    nodeBounds[nOff + 3] = maxX;
    nodeBounds[nOff + 4] = maxY;
    nodeBounds[nOff + 5] = maxZ;
  };

  // Scratch bin buffers reused across all splits (0 per-split allocations).
  const binCounts = new Int32Array(SAH_BINS);
  const binMinX = new Float32Array(SAH_BINS);
  const binMinY = new Float32Array(SAH_BINS);
  const binMinZ = new Float32Array(SAH_BINS);
  const binMaxX = new Float32Array(SAH_BINS);
  const binMaxY = new Float32Array(SAH_BINS);
  const binMaxZ = new Float32Array(SAH_BINS);
  const leftArea = new Float32Array(SAH_BINS - 1);
  const leftCount = new Int32Array(SAH_BINS - 1);

  let nodesUsed = 1;
  nodeMeta[0] = 0;
  nodeMeta[1] = validCount;
  computeBounds(0, 0, validCount);

  // Iterative work stack: [nodeIdx, depth] pairs.
  const buildNodeStack = new Int32Array(128);
  const buildDepthStack = new Int32Array(128);
  let sp = 0;
  buildNodeStack[sp] = 0;
  buildDepthStack[sp] = 0;
  sp++;

  while (sp > 0) {
    sp--;
    const nodeIdx = buildNodeStack[sp];
    const depth = buildDepthStack[sp];
    const first = nodeMeta[nodeIdx * 2];
    const count = nodeMeta[nodeIdx * 2 + 1];
    if (
      count <= LEAF_MAX_TRIS ||
      depth >= MAX_BVH_DEPTH ||
      nodesUsed + 2 > maxNodes
    ) {
      continue;
    }

    // Compute centroid bounds for binned SAH.
    let cMinX = 1e30;
    let cMinY = 1e30;
    let cMinZ = 1e30;
    let cMaxX = -1e30;
    let cMaxY = -1e30;
    let cMaxZ = -1e30;
    for (let i = first; i < first + count; i++) {
      const cOff = triOrder[i] * 3;
      const cx = triCentroids[cOff];
      const cy = triCentroids[cOff + 1];
      const cz = triCentroids[cOff + 2];
      if (cx < cMinX) cMinX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cx > cMaxX) cMaxX = cx;
      if (cy > cMaxY) cMaxY = cy;
      if (cz > cMaxZ) cMaxZ = cz;
    }

    const nOff = nodeIdx * 6;
    const pEx = nodeBounds[nOff + 3] - nodeBounds[nOff];
    const pEy = nodeBounds[nOff + 4] - nodeBounds[nOff + 1];
    const pEz = nodeBounds[nOff + 5] - nodeBounds[nOff + 2];
    const parentArea = pEx * pEy + pEy * pEz + pEz * pEx;
    const parentCost = count * parentArea;

    let bestAxis = -1;
    let bestSplit = 0;
    let bestCost = 1e30;

    for (let axis = 0; axis < 3; axis++) {
      const cMin = axis === 0 ? cMinX : axis === 1 ? cMinY : cMinZ;
      const cMax = axis === 0 ? cMaxX : axis === 1 ? cMaxY : cMaxZ;
      const extent = cMax - cMin;
      if (extent <= 1e-6) continue;

      for (let b = 0; b < SAH_BINS; b++) {
        binCounts[b] = 0;
        binMinX[b] = 1e30;
        binMinY[b] = 1e30;
        binMinZ[b] = 1e30;
        binMaxX[b] = -1e30;
        binMaxY[b] = -1e30;
        binMaxZ[b] = -1e30;
      }

      const scale = SAH_BINS / extent;
      for (let i = first; i < first + count; i++) {
        const ti = triOrder[i];
        const c = triCentroids[ti * 3 + axis];
        let b = Math.floor((c - cMin) * scale);
        if (b < 0) b = 0;
        else if (b >= SAH_BINS) b = SAH_BINS - 1;
        binCounts[b]++;
        const bOff = ti * 6;
        if (triBounds[bOff] < binMinX[b]) binMinX[b] = triBounds[bOff];
        if (triBounds[bOff + 1] < binMinY[b]) binMinY[b] = triBounds[bOff + 1];
        if (triBounds[bOff + 2] < binMinZ[b]) binMinZ[b] = triBounds[bOff + 2];
        if (triBounds[bOff + 3] > binMaxX[b]) binMaxX[b] = triBounds[bOff + 3];
        if (triBounds[bOff + 4] > binMaxY[b]) binMaxY[b] = triBounds[bOff + 4];
        if (triBounds[bOff + 5] > binMaxZ[b]) binMaxZ[b] = triBounds[bOff + 5];
      }

      // Sweep left-to-right.
      let lMinX = 1e30;
      let lMinY = 1e30;
      let lMinZ = 1e30;
      let lMaxX = -1e30;
      let lMaxY = -1e30;
      let lMaxZ = -1e30;
      let lSum = 0;
      for (let b = 0; b < SAH_BINS - 1; b++) {
        if (binCounts[b] > 0) {
          lSum += binCounts[b];
          if (binMinX[b] < lMinX) lMinX = binMinX[b];
          if (binMinY[b] < lMinY) lMinY = binMinY[b];
          if (binMinZ[b] < lMinZ) lMinZ = binMinZ[b];
          if (binMaxX[b] > lMaxX) lMaxX = binMaxX[b];
          if (binMaxY[b] > lMaxY) lMaxY = binMaxY[b];
          if (binMaxZ[b] > lMaxZ) lMaxZ = binMaxZ[b];
        }
        leftCount[b] = lSum;
        if (lSum > 0) {
          const ex = lMaxX - lMinX;
          const ey = lMaxY - lMinY;
          const ez = lMaxZ - lMinZ;
          leftArea[b] = ex * ey + ey * ez + ez * ex;
        } else {
          leftArea[b] = 0;
        }
      }

      // Sweep right-to-left and evaluate SAH cost.
      let rMinX = 1e30;
      let rMinY = 1e30;
      let rMinZ = 1e30;
      let rMaxX = -1e30;
      let rMaxY = -1e30;
      let rMaxZ = -1e30;
      let rSum = 0;
      for (let b = SAH_BINS - 2; b >= 0; b--) {
        const rb = b + 1;
        if (binCounts[rb] > 0) {
          rSum += binCounts[rb];
          if (binMinX[rb] < rMinX) rMinX = binMinX[rb];
          if (binMinY[rb] < rMinY) rMinY = binMinY[rb];
          if (binMinZ[rb] < rMinZ) rMinZ = binMinZ[rb];
          if (binMaxX[rb] > rMaxX) rMaxX = binMaxX[rb];
          if (binMaxY[rb] > rMaxY) rMaxY = binMaxY[rb];
          if (binMaxZ[rb] > rMaxZ) rMaxZ = binMaxZ[rb];
        }
        if (leftCount[b] === 0 || rSum === 0) continue;
        const rx = rMaxX - rMinX;
        const ry = rMaxY - rMinY;
        const rz = rMaxZ - rMinZ;
        const rArea = rx * ry + ry * rz + rz * rx;
        const cost = leftCount[b] * leftArea[b] + rSum * rArea;
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestSplit = cMin + ((b + 1) * extent) / SAH_BINS;
        }
      }
    }

    if (bestAxis < 0 || (bestCost >= parentCost && count <= 8)) continue;

    // Partition triOrder[first .. first + count) in place.
    let i = first;
    let j = first + count - 1;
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

    let leftNum = i - first;
    if (leftNum === 0 || leftNum === count) {
      // Degenerate centroid tie: fall back to midpoint partition.
      leftNum = count >> 1;
      if (leftNum === 0) continue;
    }

    const leftIdx = nodesUsed++;
    const rightIdx = nodesUsed++;
    nodeMeta[nodeIdx * 2] = leftIdx;
    nodeMeta[nodeIdx * 2 + 1] = 0;

    nodeMeta[leftIdx * 2] = first;
    nodeMeta[leftIdx * 2 + 1] = leftNum;
    computeBounds(leftIdx, first, leftNum);

    nodeMeta[rightIdx * 2] = first + leftNum;
    nodeMeta[rightIdx * 2 + 1] = count - leftNum;
    computeBounds(rightIdx, first + leftNum, count - leftNum);

    if (sp + 2 <= 128) {
      buildNodeStack[sp] = rightIdx;
      buildDepthStack[sp] = depth + 1;
      sp++;
      buildNodeStack[sp] = leftIdx;
      buildDepthStack[sp] = depth + 1;
      sp++;
    }
  }

  return new FlatBVH(
    validCount,
    nodesUsed,
    nodeBounds.subarray(0, nodesUsed * 6),
    nodeMeta.subarray(0, nodesUsed * 2),
    triOrder.subarray(0, validCount),
    triV0,
    triE1,
    triE2,
  );
}
