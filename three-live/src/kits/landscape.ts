/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Landscape / Site & Vegetation Domain Kit
 * (`landscapeKitPlugin` / `THREE.Landscape`).
 *
 * Self-contained, deterministic, Boa-safe `BufferGeometry` constructors and
 * instanced scene helpers for outdoor sites, grading, hardscape, and vegetation:
 * - `TreeGeometry` / `createTree` (6 botanical habits, gnarled spline trunk with
 *   root flare, `crown: {clearHeight?, prune?}`, instanced foliage sprigs/fronds,
 *   and `userData.asset = {id: 'tree/<habit>', fit: 'contain', anchor: 'bottom'}`)
 * - `PlantGeometry` / `createPlantPatch` (`shrub`, `grass`, `fern`, `groundcover`,
 *   instanced over a radius or polygon with optional terrain grade callback)
 * - `TerrainGeometry` (heightfield, `gradePoints`, or `elevationFn`, smooth +Y
 *   normals, UVs, perimeter earth skirt, `userData.xr = {navigable: 'walkable'}`)
 * - `RetainingWallGeometry` (clamped-miter polyline wall with optional coping and
 *   footing following grade)
 * - `PathGeometry` (sloped walkway/driveway ribbon with arc-length UVs, optional
 *   crown and curbs, `userData.xr = {navigable: 'walkable'}`)
 * - `FenceGeometry` (`board`, `shiplap`, `picket` styles; `stepped` or `raked`
 *   grade modes)
 *
 * NOTE: `installLandscapeKit` is serialized via `Function.prototype.toString()`
 * into sandboxed Web Workers and embedded in `three-live-kits.min.js`. Keep its
 * body 100% self-contained (no module-scoped runtime closures or ES2022 class fields).
 */

import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from '../plugin';

/** Maximum polyline or polygon vertices per landscape element. */
export const MAX_LAND_POINTS = 512;
/** Maximum grid segments per axis on `TerrainGeometry`. */
export const MAX_LAND_SEGMENTS = 128;
/** Maximum instanced foliage sprigs per tree or plants per patch. */
export const MAX_LAND_INSTANCES = 1024;
/** Maximum boards, pickets, or posts per `FenceGeometry`. */
export const MAX_LAND_BOARDS = 512;
/** Maximum branch segments generated per tree. */
export const MAX_LAND_BRANCHES = 512;
/** Hard ceiling on `maxTriangles` budget option. */
export const MAX_LAND_TRIANGLES = 80000;

/** Shared geometry detail tier across `THREE.Landscape`. */
export type LandscapeDetail = 'low' | 'medium' | 'high';

/** Botanical growth habit for `TreeGeometry` / `createTree`. */
export type TreeHabit =
  | 'spreading'
  | 'oval'
  | 'columnar'
  | 'conifer'
  | 'multi-stem'
  | 'palm';

/** Plant morphology kind for `PlantGeometry` / `createPlantPatch`. */
export type PlantKind = 'shrub' | 'grass' | 'fern' | 'groundcover';

/** Fence panel style for `FenceGeometry`. */
export type FenceStyle = 'board' | 'shiplap' | 'picket';

/** How a fence follows sloped terrain along its polyline path. */
export type FenceGradeMode = 'stepped' | 'raked';

/** Named-object primary limb specification for `TreeGeometry` / `createTree`. */
export interface TreeLimbSpec {
  /** Horizontal azimuth angle in degrees (`0` = +X, `90` = +Z). */
  azimuthDeg: number;
  /** Upward pitch angle in degrees (`-20..85`). */
  elevationDeg: number;
  /** Limb reach length in meters. */
  length: number;
  /** Optional base radius in meters (defaults from trunk diameter). */
  radius?: number;
  /** Fraction along trunk height where limb emerges (`0.1..0.95`, defaults to `forkHeight`). */
  forkFraction?: number;
  /** Optional organic crook factor (`0..1`). */
  gnarl?: number;
  /** Whether to populate foliage clusters along this limb (default `true`). */
  foliage?: boolean;
}

/** Local-space bounding box used to prune tree branches and foliage. */
export interface TreePruneBounds {
  minX?: number;
  maxX?: number;
  minY?: number;
  maxY?: number;
  minZ?: number;
  maxZ?: number;
}

/** Canopy shaping & clearance controls for `TreeGeometry` / `createTree`. */
export interface TreeCrownOptions {
  /** Minimum clearance height in meters below the lower canopy edge. */
  clearHeight?: number;
  /** Optional local-space bounding box pruning branches and foliage. */
  prune?: TreePruneBounds;
}

/** Options for `THREE.Landscape.TreeGeometry` and `THREE.Landscape.createTree`. */
export interface TreeOptions {
  habit?: TreeHabit;
  height?: number;
  spread?: number;
  trunkDiameter?: number;
  /** Fraction `0.08..0.9` of height where primary scaffold branches emerge. */
  forkHeight?: number;
  /** Trunk lean offset in meters (`[dx, dz]` or scalar `dx`). */
  lean?: number | readonly [number, number];
  /** Organic trunk/branch sinuosity (`0..1`). */
  gnarl?: number;
  /** Basal root flare multiplier (`1..2.5`). */
  rootFlare?: number;
  /** Optional named-object primary limbs replacing default scaffold branches. */
  limbs?: readonly TreeLimbSpec[];
  /** Crown clearance and bounding-box pruning controls. */
  crown?: TreeCrownOptions;
  /** Whether to include foliage clusters (default `true`). */
  foliage?: boolean;
  /** Deterministic PRNG seed (default `1`). */
  seed?: number;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Optional materials passed to `THREE.Landscape.createTree`. */
export interface TreeMaterials {
  // tslint:disable-next-line:no-any Host/worker THREE.Material instances.
  bark?: any;
  // tslint:disable-next-line:no-any Single material or `[shadow, mid, sun]` palette.
  foliage?: any;
}

/** Options for `THREE.Landscape.PlantGeometry`. */
export interface PlantOptions {
  kind?: PlantKind;
  height?: number;
  spread?: number;
  seed?: number;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Options for `THREE.Landscape.createPlantPatch`. */
export interface PlantPatchOptions extends PlantOptions {
  /** Circular patch radius in meters (ignored when `polygon` is supplied; default `1.5`). */
  radius?: number;
  /** Optional closed 2D `[x, z]` or 3D `[x, y, z]` boundary polygon in local coordinates. */
  polygon?: ReadonlyArray<readonly [number, number] | readonly [number, number, number]>;
  /** Explicit plant count (`1..MAX_LAND_INSTANCES`); overrides `density`. */
  count?: number;
  /** Plants per square meter when `count` is omitted. */
  density?: number;
  /** Minimum center-to-center spacing in meters. */
  minSpacing?: number;
  /** Uniform per-instance scale range `[min, max]` (default `[0.78, 1.22]`). */
  scaleRange?: readonly [number, number];
  /** Optional local terrain elevation callback `(x, z) => y`. */
  elevationFn?: (x: number, z: number) => number;
}

/** Optional materials passed to `THREE.Landscape.createPlantPatch`. */
export interface PlantPatchMaterials {
  // tslint:disable-next-line:no-any Single material or array of tone-bucket materials.
  foliage?: any;
  // tslint:disable-next-line:no-any Optional stem material for shrubs.
  stem?: any;
}

/** Options for `THREE.Landscape.TerrainGeometry`. */
export interface TerrainOptions {
  width?: number;
  depth?: number;
  segmentsX?: number;
  segmentsZ?: number;
  /** Explicit heightfield (flat row-major array or 2D `rows[iz][ix]` grid). */
  heights?: ReadonlyArray<number> | ReadonlyArray<ReadonlyArray<number>>;
  /** Spot-elevation survey points `[x, y, z]` interpolated smoothly via IDW. */
  gradePoints?: ReadonlyArray<readonly [number, number, number]>;
  /** Optional procedural elevation callback `(x, z) => y`. */
  elevationFn?: (x: number, z: number) => number;
  /** Depth of solid perimeter earth skirt below lowest edge (`0` disables; default `0.6`). */
  skirtDepth?: number;
  /** Meters per UV tile (default `2.0`). */
  uvScale?: number;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Options for `THREE.Landscape.RetainingWallGeometry`. */
export interface RetainingWallOptions {
  /** Centerline base polyline `[[x, z], ...]` or `[[x, y, z], ...]`. */
  path?: ReadonlyArray<readonly [number, number] | readonly [number, number, number]>;
  /** Wall height above path `y` in meters (scalar or per-point array; default `1.0`). */
  height?: number | ReadonlyArray<number>;
  thickness?: number;
  coping?: boolean;
  copingHeight?: number;
  copingOverhang?: number;
  /** Embedment depth below path `y` (default `0`). */
  footingDepth?: number;
  uvScale?: number;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Options for `THREE.Landscape.PathGeometry`. */
export interface PathOptions {
  /** Centerline polyline `[[x, z], ...]` or `[[x, y, z], ...]`. */
  path?: ReadonlyArray<readonly [number, number] | readonly [number, number, number]>;
  /** Walkway/driveway width in meters (scalar or per-point array; default `1.5`). */
  width?: number | ReadonlyArray<number>;
  thickness?: number;
  /** Optional centerline drainage crown lift in meters (default `0`). */
  crown?: number;
  /** Include raised edge curbs on both sides (default `false`). */
  curb?: boolean;
  curbWidth?: number;
  curbHeight?: number;
  uvScale?: number;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Options for `THREE.Landscape.FenceGeometry`. */
export interface FenceOptions {
  /** Fence polyline `[[x, z], ...]` or `[[x, y, z], ...]`. */
  path?: ReadonlyArray<readonly [number, number] | readonly [number, number, number]>;
  style?: FenceStyle;
  gradeMode?: FenceGradeMode;
  height?: number;
  postSpacing?: number;
  postSize?: number;
  boardWidth?: number;
  boardGap?: number;
  thickness?: number;
  topCap?: boolean;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/**
 * Self-contained installer attaching `THREE.Landscape` onto a `THREE`
 * namespace and plugin registry.
 */
// tslint:disable-next-line:no-any Heterogeneous host/worker THREE and registry objects.
export function installLandscapeKit(threeNs: any, reg?: any): any {
  let __tlVDepth = 0;
  // tslint:disable-next-line:no-any
  const vOpt = (ctor: string, o: unknown, keys: string, enums?: Record<string, string>, target?: any) => {
    if (__tlVDepth === 0) return reg?.validateKitOptions?.(ctor, o, keys, enums, target);
    return undefined;
  };
  // tslint:disable-next-line:no-any
  const vGrp = <T>(ctor: string, o: unknown, keys: string, enums: Record<string, string> | undefined, build: () => T): T => {
    const d = vOpt(ctor, o, keys, enums);
    __tlVDepth++;
    try {
      const out = build();
      if (Array.isArray(d) && d.length > 0 && out && typeof out === 'object') {
        try {
          Object.defineProperty(out, '__tlKitDiags', {
            value: d,
            enumerable: false,
            configurable: true,
            writable: true,
          });
        } catch {}
      }
      return out;
    } finally {
      __tlVDepth--;
    }
  };
  // tslint:disable-next-line:no-any
  const kd = (target: any, symbol: string, message: string, force = false) => {
    if ((__tlVDepth > 0 && !force) || !target || typeof target !== 'object') return;
    const d = {code: 'TL211', severity: 'warning', symbol, message};
    try {
      const prev = Array.isArray(target.__tlKitDiags) ? target.__tlKitDiags : [];
      if (prev.length < 32) {
        Object.defineProperty(target, '__tlKitDiags', {
          value: [...prev, d],
          enumerable: false,
          configurable: true,
          writable: true,
        });
      }
    } catch {}
  };

  if (!threeNs || !threeNs.BufferGeometry || !threeNs.BufferAttribute) {
    return null;
  }
  if (reg?.authorNamespace?.Landscape?.TreeGeometry) {
    return {Landscape: reg.authorNamespace.Landscape};
  }

  const BufferGeometry = threeNs.BufferGeometry;
  const BufferAttribute = threeNs.BufferAttribute;
  const Group = threeNs.Group;
  const Mesh = threeNs.Mesh;
  const InstancedMesh = threeNs.InstancedMesh;
  const MeshStandardMaterial = threeNs.MeshStandardMaterial;
  const Matrix4 = threeNs.Matrix4;
  const Quaternion = threeNs.Quaternion;
  const Vector3 = threeNs.Vector3;

  const TAU = Math.PI * 2;
  const DEG2RAD = Math.PI / 180;
  const MAX_POINTS = 512;
  const MAX_SEGS = 128;
  const MAX_INST = 1024;
  const MAX_BOARDS = 512;
  const MAX_BRANCHES = 512;
  const MAX_TRIS = 80000;

  const DETAIL_ENUM = 'low medium high';
  const HABIT_ENUM = 'spreading oval columnar conifer multi-stem palm';
  const PLANT_ENUM = 'shrub grass fern groundcover';
  const FENCE_STYLE_ENUM = 'board shiplap picket';
  const FENCE_GRADE_ENUM = 'stepped raked';

  const TREE_KEYS = 'habit height spread trunkDiameter forkHeight lean gnarl rootFlare limbs crown foliage seed detail maxTriangles';
  const PLANT_KEYS = 'kind height spread seed detail maxTriangles';
  const PATCH_KEYS = 'kind height spread seed detail maxTriangles radius polygon count density minSpacing scaleRange elevationFn';
  const TERRAIN_KEYS = 'width depth segmentsX segmentsZ heights gradePoints elevationFn skirtDepth uvScale detail maxTriangles';
  const WALL_KEYS = 'path height thickness coping copingHeight copingOverhang footingDepth uvScale detail maxTriangles';
  const PATH_KEYS = 'path width thickness crown curb curbWidth curbHeight uvScale detail maxTriangles';
  const FENCE_KEYS = 'path style gradeMode height postSpacing postSize boardWidth boardGap thickness topCap detail maxTriangles';

  const num = (v: unknown, fb: number): number => {
    const n = v == null ? NaN : Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  const clamp = (v: number, lo: number, hi: number): number => {
    const h = hi < lo ? lo : hi;
    return v < lo ? lo : v > h ? h : v;
  };
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  const detailVal = (v: unknown): 'low' | 'medium' | 'high' =>
    v === 'low' || v === 'high' ? v : 'medium';

  // Deterministic Mulberry32 PRNG (Boa-safe, zero Math.random).
  const createRng = (seed: number): (() => number) => {
    let s = (Math.floor(num(seed, 1)) | 0) >>> 0;
    if (s === 0) s = 0x6d2b79f5;
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  type V3 = [number, number, number];
  const v3Add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const v3Sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const v3Scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
  const v3Dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const v3Cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const v3Len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
  const v3Norm = (a: V3, fb: V3 = [0, 1, 0]): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [fb[0], fb[1], fb[2]];
  };

  // Quaternion from unit vector `from` to unit vector `to` ([x, y, z, w]).
  type Q4 = [number, number, number, number];
  const qMul = (a: Q4, b: Q4): Q4 => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const qFromAxisAngle = (axis: V3, rad: number): Q4 => {
    const h = rad * 0.5;
    const s = Math.sin(h);
    const n = v3Norm(axis);
    return [n[0] * s, n[1] * s, n[2] * s, Math.cos(h)];
  };
  const qFromEulerYXZ = (yaw: number, pitch: number, roll: number): Q4 => {
    const qy = qFromAxisAngle([0, 1, 0], yaw);
    const qx = qFromAxisAngle([1, 0, 0], pitch);
    const qz = qFromAxisAngle([0, 0, 1], roll);
    return qMul(qMul(qy, qx), qz);
  };
  const qApply = (q: Q4, v: V3): V3 => {
    const qx = q[0];
    const qy = q[1];
    const qz = q[2];
    const qw = q[3];
    const ix = qw * v[0] + qy * v[2] - qz * v[1];
    const iy = qw * v[1] + qz * v[0] - qx * v[2];
    const iz = qw * v[2] + qx * v[1] - qy * v[0];
    const iw = -qx * v[0] - qy * v[1] - qz * v[2];
    return [
      ix * qw + iw * -qx + iy * -qz - iz * -qy,
      iy * qw + iw * -qy + iz * -qx - ix * -qz,
      iz * qw + iw * -qz + ix * -qy - iy * -qx,
    ];
  };

  interface MeshBucket {
    pos: number[];
    norm: number[];
    uv: number[];
    idx: number[];
  }
  interface MeshBuilder {
    buckets: MeshBucket[];
    getBucket(matIdx: number): MeshBucket;
    pushVert(b: MeshBucket, p: V3, n: V3, u: number, v: number): number;
    addTri(matIdx: number, a: V3, b: V3, c: V3, uvA?: [number, number], uvB?: [number, number], uvC?: [number, number]): void;
    addQuad(matIdx: number, a: V3, b: V3, c: V3, d: V3, uvA?: [number, number], uvB?: [number, number], uvC?: [number, number], uvD?: [number, number]): void;
    addDoubleQuad(matIdx: number, a: V3, b: V3, c: V3, d: V3, uvA?: [number, number], uvB?: [number, number], uvC?: [number, number], uvD?: [number, number]): void;
    addBox(matIdx: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, uvScale?: number): void;
    addOrientedBox(matIdx: number, center: V3, ax: V3, ay: V3, az: V3, hx: number, hy: number, hz: number, uvScale?: number): void;
    triCount(): number;
    applyTo(geom: any): void;
  }

  const createBuilder = (numMats = 2): MeshBuilder => {
    const buckets: MeshBucket[] = [];
    for (let i = 0; i < numMats; i++) {
      buckets.push({pos: [], norm: [], uv: [], idx: []});
    }
    const getBucket = (m: number): MeshBucket => {
      while (buckets.length <= m) buckets.push({pos: [], norm: [], uv: [], idx: []});
      return buckets[m];
    };
    const pushVert = (b: MeshBucket, p: V3, n: V3, u: number, v: number): number => {
      const i = b.pos.length / 3;
      b.pos.push(p[0], p[1], p[2]);
      b.norm.push(n[0], n[1], n[2]);
      b.uv.push(u, v);
      return i;
    };
    const addTri = (
      matIdx: number,
      a: V3,
      b: V3,
      c: V3,
      uvA: [number, number] = [0, 0],
      uvB: [number, number] = [1, 0],
      uvC: [number, number] = [0.5, 1],
    ) => {
      const bk = getBucket(matIdx);
      const n = v3Norm(v3Cross(v3Sub(b, a), v3Sub(c, a)));
      const i0 = pushVert(bk, a, n, uvA[0], uvA[1]);
      const i1 = pushVert(bk, b, n, uvB[0], uvB[1]);
      const i2 = pushVert(bk, c, n, uvC[0], uvC[1]);
      bk.idx.push(i0, i1, i2);
    };
    const addQuad = (
      matIdx: number,
      a: V3,
      b: V3,
      c: V3,
      d: V3,
      uvA: [number, number] = [0, 0],
      uvB: [number, number] = [1, 0],
      uvC: [number, number] = [1, 1],
      uvD: [number, number] = [0, 1],
    ) => {
      const bk = getBucket(matIdx);
      let n = v3Cross(v3Sub(b, a), v3Sub(c, a));
      if (v3Len(n) < 1e-10) n = v3Cross(v3Sub(c, a), v3Sub(d, a));
      const nn = v3Norm(n);
      const i0 = pushVert(bk, a, nn, uvA[0], uvA[1]);
      const i1 = pushVert(bk, b, nn, uvB[0], uvB[1]);
      const i2 = pushVert(bk, c, nn, uvC[0], uvC[1]);
      const i3 = pushVert(bk, d, nn, uvD[0], uvD[1]);
      bk.idx.push(i0, i1, i2, i0, i2, i3);
    };
    const addDoubleQuad = (
      matIdx: number,
      a: V3,
      b: V3,
      c: V3,
      d: V3,
      uvA: [number, number] = [0, 0],
      uvB: [number, number] = [1, 0],
      uvC: [number, number] = [1, 1],
      uvD: [number, number] = [0, 1],
    ) => {
      addQuad(matIdx, a, b, c, d, uvA, uvB, uvC, uvD);
      addQuad(matIdx, d, c, b, a, uvD, uvC, uvB, uvA);
    };
    const addOrientedBox = (
      matIdx: number,
      center: V3,
      ax: V3,
      ay: V3,
      az: V3,
      hx: number,
      hy: number,
      hz: number,
      uvScale = 1,
    ) => {
      const s = uvScale > 1e-5 ? uvScale : 1;
      const sx = v3Scale(ax, hx);
      const sy = v3Scale(ay, hy);
      const sz = v3Scale(az, hz);
      const pt = (ix: number, iy: number, iz: number): V3 => [
        center[0] + ix * sx[0] + iy * sy[0] + iz * sz[0],
        center[1] + ix * sx[1] + iy * sy[1] + iz * sz[1],
        center[2] + ix * sx[2] + iy * sy[2] + iz * sz[2],
      ];
      const uX = (2 * hx) / s;
      const uY = (2 * hy) / s;
      const uZ = (2 * hz) / s;
      // +Z front
      addQuad(matIdx, pt(-1, -1, 1), pt(1, -1, 1), pt(1, 1, 1), pt(-1, 1, 1), [0, 0], [uX, 0], [uX, uY], [0, uY]);
      // -Z back
      addQuad(matIdx, pt(1, -1, -1), pt(-1, -1, -1), pt(-1, 1, -1), pt(1, 1, -1), [0, 0], [uX, 0], [uX, uY], [0, uY]);
      // +X right
      addQuad(matIdx, pt(1, -1, 1), pt(1, -1, -1), pt(1, 1, -1), pt(1, 1, 1), [0, 0], [uZ, 0], [uZ, uY], [0, uY]);
      // -X left
      addQuad(matIdx, pt(-1, -1, -1), pt(-1, -1, 1), pt(-1, 1, 1), pt(-1, 1, -1), [0, 0], [uZ, 0], [uZ, uY], [0, uY]);
      // +Y top
      addQuad(matIdx, pt(-1, 1, 1), pt(1, 1, 1), pt(1, 1, -1), pt(-1, 1, -1), [0, 0], [uX, 0], [uX, uZ], [0, uZ]);
      // -Y bottom
      addQuad(matIdx, pt(-1, -1, -1), pt(1, -1, -1), pt(1, -1, 1), pt(-1, -1, 1), [0, 0], [uX, 0], [uX, uZ], [0, uZ]);
    };
    const addBox = (
      matIdx: number,
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      uvScale = 1,
    ) => {
      addOrientedBox(
        matIdx,
        [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5],
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
        Math.abs(x1 - x0) * 0.5,
        Math.abs(y1 - y0) * 0.5,
        Math.abs(z1 - z0) * 0.5,
        uvScale,
      );
    };
    const triCount = (): number => {
      let c = 0;
      for (let i = 0; i < buckets.length; i++) c += buckets[i].idx.length / 3;
      return c;
    };
    // tslint:disable-next-line:no-any
    const applyTo = (geom: any) => {
      const pos: number[] = [];
      const norm: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      geom.clearGroups?.();
      for (let m = 0; m < buckets.length; m++) {
        const bk = buckets[m];
        if (bk.idx.length === 0) continue;
        const vOff = pos.length / 3;
        const iStart = idx.length;
        for (let i = 0; i < bk.pos.length; i++) pos.push(bk.pos[i]);
        for (let i = 0; i < bk.norm.length; i++) norm.push(bk.norm[i]);
        for (let i = 0; i < bk.uv.length; i++) uv.push(bk.uv[i]);
        for (let i = 0; i < bk.idx.length; i++) idx.push(bk.idx[i] + vOff);
        geom.addGroup(iStart, bk.idx.length, m);
      }
      geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      geom.setAttribute('normal', new BufferAttribute(new Float32Array(norm), 3));
      geom.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
      geom.setIndex(idx);
      geom.computeBoundingBox?.();
      geom.computeBoundingSphere?.();
    };
    return {
      buckets,
      getBucket,
      pushVert,
      addTri,
      addQuad,
      addDoubleQuad,
      addBox,
      addOrientedBox,
      triCount,
      applyTo,
    };
  };

  // Catmull-Rom point evaluation at u in [0, 1] along `pts`.
  const evalCatmullRom = (pts: V3[], u: number): V3 => {
    const n = pts.length;
    if (n === 1) return [pts[0][0], pts[0][1], pts[0][2]];
    const scaled = clamp(u, 0, 1) * (n - 1);
    const seg = Math.min(n - 2, Math.floor(scaled));
    const t = scaled - seg;
    const p0 = pts[Math.max(0, seg - 1)];
    const p1 = pts[seg];
    const p2 = pts[seg + 1];
    const p3 = pts[Math.min(n - 1, seg + 2)];
    const t2 = t * t;
    const t3 = t2 * t;
    const out: V3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      out[k] =
        0.5 *
        (2 * p1[k] +
          (-p0[k] + p2[k]) * t +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
          (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
    }
    return out;
  };

  // Tapered spline tube with parallel-transport (Bishop) frames, optional root
  // flare flutes or palm trunk rings, and watertight end caps.
  const addSplineTube = (
    builder: MeshBuilder,
    matIdx: number,
    pts: V3[],
    r0: number,
    r1: number,
    radialSegs: number,
    lengthSteps: number,
    opts?: {
      rootFlare?: number;
      flutes?: number;
      flutePhase?: number;
      ringFreq?: number;
      ringAmp?: number;
      groundBottom?: boolean;
    },
  ): {tipPos: V3; tipDir: V3} => {
    const segs = Math.max(3, Math.floor(radialSegs));
    const steps = Math.max(2, Math.floor(lengthSteps));
    const samples: V3[] = [];
    for (let i = 0; i <= steps; i++) {
      samples.push(evalCatmullRom(pts, i / steps));
    }
    const tangents: V3[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = samples[Math.max(0, i - 1)];
      const b = samples[Math.min(steps, i + 1)];
      tangents.push(v3Norm(v3Sub(b, a), [0, 1, 0]));
    }

    // Parallel-transport frames so tubes never flip on inflection points.
    const refInit: V3 = Math.abs(tangents[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let frameN = v3Norm(v3Cross(tangents[0], refInit), [1, 0, 0]);
    let frameB = v3Norm(v3Cross(tangents[0], frameN), [0, 0, 1]);
    const normalsArr: V3[] = [frameN];
    const binormalsArr: V3[] = [frameB];
    for (let i = 1; i <= steps; i++) {
      const prevT = tangents[i - 1];
      const curT = tangents[i];
      const axis = v3Cross(prevT, curT);
      const axisLen = v3Len(axis);
      if (axisLen > 1e-6) {
        const angle = Math.acos(clamp(v3Dot(prevT, curT), -1, 1));
        const q = qFromAxisAngle(axis, angle);
        frameN = v3Norm(qApply(q, frameN), frameN);
      }
      // Re-orthogonalize against curT.
      frameN = v3Norm(v3Sub(frameN, v3Scale(curT, v3Dot(frameN, curT))), frameN);
      frameB = v3Norm(v3Cross(curT, frameN), frameB);
      normalsArr.push(frameN);
      binormalsArr.push(frameB);
    }

    const bk = builder.getBucket(matIdx);
    const flare = opts?.rootFlare ?? 1;
    const flutes = opts?.flutes ?? 5;
    const flutePhase = opts?.flutePhase ?? 0;
    const ringFreq = opts?.ringFreq ?? 0;
    const ringAmp = opts?.ringAmp ?? 0;
    const groundY = opts?.groundBottom ? pts[0][1] : null;
    const ringStarts: number[] = [];
    let arcLen = 0;
    const avgR = Math.max(0.01, (r0 + r1) * 0.5);

    for (let i = 0; i <= steps; i++) {
      if (i > 0) arcLen += v3Len(v3Sub(samples[i], samples[i - 1]));
      const t = i / steps;
      const baseR = lerp(r0, r1, t);
      const fZone = t < 0.22 ? 1 - t / 0.22 : 0;
      const flareScale = 1 + (flare - 1) * fZone * fZone;
      const ringScale = ringFreq > 0 ? 1 + ringAmp * Math.sin(t * ringFreq * TAU) : 1;
      const c = samples[i];
      const fn = normalsArr[i];
      const fb = binormalsArr[i];
      ringStarts.push(bk.pos.length / 3);
      for (let j = 0; j <= segs; j++) {
        const u = j / segs;
        const ang = u * TAU;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const fluteMod =
          fZone > 0 && flare > 1.05
            ? 1 + 0.14 * fZone * fZone * Math.cos(flutes * ang + flutePhase)
            : 1;
        const r = Math.max(0.003, baseR * flareScale * fluteMod * ringScale);
        const outDir: V3 = [
          fn[0] * ca + fb[0] * sa,
          fn[1] * ca + fb[1] * sa,
          fn[2] * ca + fb[2] * sa,
        ];
        let py = c[1] + outDir[1] * r;
        if (i === 0 && groundY !== null) {
          py = groundY;
        }
        builder.pushVert(
          bk,
          [c[0] + outDir[0] * r, py, c[2] + outDir[2] * r],
          v3Norm(outDir),
          u,
          arcLen / (TAU * avgR),
        );
      }
    }

    const stride = segs + 1;
    for (let i = 0; i < steps; i++) {
      const a0 = ringStarts[i];
      const b0 = ringStarts[i + 1];
      for (let j = 0; j < segs; j++) {
        // Note: cross(fn, fb) = +tangent, so (a0+j, b0+j, b0+j+1) winds outward!
        // Let's verify: v1 = p(i+1,j) - p(i,j) ≈ +T; v2 = p(i,j+1) - p(i,j) ≈ +d/d(ang) = -sin*N + cos*B.
        // T × (-sin*N + cos*B) = -sin*(T×N) + cos*(T×B) = -sin*B - cos*N = -outDir!
        // Therefore (a0+j, a0+j+1, b0+j+1) has cross(d/d(ang), +T) = +outDir!
        bk.idx.push(a0 + j, a0 + j + 1, b0 + j + 1);
        bk.idx.push(a0 + j, b0 + j + 1, b0 + j);
      }
    }

    // Bottom cap (outward = -tangents[0])
    const botN = v3Scale(tangents[0], -1);
    const botCenter: V3 = [
      samples[0][0],
      groundY !== null ? groundY : samples[0][1],
      samples[0][2],
    ];
    const botCi = builder.pushVert(bk, botCenter, botN, 0.5, 0.5);
    const botRing: number[] = [];
    for (let j = 0; j < segs; j++) {
      const idx0 = (ringStarts[0] + j) * 3;
      const p: V3 = [bk.pos[idx0], bk.pos[idx0 + 1], bk.pos[idx0 + 2]];
      const ang = (j / segs) * TAU;
      botRing.push(builder.pushVert(bk, p, botN, 0.5 + 0.5 * Math.cos(ang), 0.5 + 0.5 * Math.sin(ang)));
    }
    for (let j = 0; j < segs; j++) {
      // Winding opposite to +T: (botCi, botRing[(j+1)%segs], botRing[j]) gives -T.
      bk.idx.push(botCi, botRing[(j + 1) % segs], botRing[j]);
    }

    // Top cap (outward = +tangents[steps])
    const topN = tangents[steps];
    const topCi = builder.pushVert(bk, samples[steps], topN, 0.5, 0.5);
    const topRing: number[] = [];
    for (let j = 0; j < segs; j++) {
      const idx0 = (ringStarts[steps] + j) * 3;
      const p: V3 = [bk.pos[idx0], bk.pos[idx0 + 1], bk.pos[idx0 + 2]];
      const ang = (j / segs) * TAU;
      topRing.push(builder.pushVert(bk, p, topN, 0.5 + 0.5 * Math.cos(ang), 0.5 + 0.5 * Math.sin(ang)));
    }
    for (let j = 0; j < segs; j++) {
      bk.idx.push(topCi, topRing[j], topRing[(j + 1) % segs]);
    }

    return {tipPos: samples[steps], tipDir: tangents[steps]};
  };

  // Add one 6-vertex cupped ovate leaflet (front + back faces so visible under FrontSide).
  const addCuppedLeaflet = (
    builder: MeshBuilder,
    matIdx: number,
    origin: V3,
    quat: Q4,
    length: number,
    width: number,
    cup: number,
  ) => {
    const local: V3[] = [
      [0, 0, 0],
      [-width * 0.48, cup, length * 0.34],
      [width * 0.48, cup, length * 0.34],
      [-width * 0.36, cup * 0.7, length * 0.74],
      [width * 0.36, cup * 0.7, length * 0.74],
      [0, -cup * 0.25, length],
    ];
    const pts: V3[] = local.map((lp) => v3Add(origin, qApply(quat, lp)));
    const uvs: Array<[number, number]> = [
      [0.5, 0],
      [0.05, 0.35],
      [0.95, 0.35],
      [0.15, 0.74],
      [0.85, 0.74],
      [0.5, 1],
    ];
    const bk = builder.getBucket(matIdx);
    const topN = v3Norm(v3Cross(v3Sub(pts[1], pts[0]), v3Sub(pts[2], pts[0])));
    const botN: V3 = [-topN[0], -topN[1], -topN[2]];
    const topBase = bk.pos.length / 3;
    for (let i = 0; i < 6; i++) {
      builder.pushVert(bk, pts[i], topN, uvs[i][0], uvs[i][1]);
    }
    const botBase = bk.pos.length / 3;
    for (let i = 0; i < 6; i++) {
      builder.pushVert(bk, pts[i], botN, uvs[i][0], uvs[i][1]);
    }
    const tris: Array<[number, number, number]> = [
      [0, 1, 2],
      [1, 3, 2],
      [2, 3, 4],
      [3, 5, 4],
    ];
    for (let i = 0; i < tris.length; i++) {
      const [a, b, c] = tris[i];
      bk.idx.push(topBase + a, topBase + b, topBase + c);
      bk.idx.push(botBase + a, botBase + c, botBase + b);
    }
  };

  // Build unit leaf-sprig prototype (~1 m diameter) for broadleaf trees.
  const buildLeafSprigProto = (detail: 'low' | 'medium' | 'high', seed: number): MeshBuilder => {
    const rng = createRng(seed * 7919 + 17);
    const count = detail === 'low' ? 6 : detail === 'high' ? 16 : 11;
    const b = createBuilder(1);
    const golden = 2.399963229728653;
    for (let i = 0; i < count; i++) {
      const frac = (i + 0.5) / count;
      const yaw = i * golden + (rng() - 0.5) * 0.45;
      const pitch = lerp(-0.55, 0.45, frac) + (rng() - 0.5) * 0.28;
      const roll = (rng() - 0.5) * 0.65;
      const q = qFromEulerYXZ(yaw, pitch, roll);
      const rad = 0.08 + 0.16 * Math.sqrt(frac);
      const ox = Math.sin(yaw) * rad;
      const oz = Math.cos(yaw) * rad;
      const oy = (frac - 0.45) * 0.24;
      const len = (0.34 + 0.18 * rng()) * (detail === 'low' ? 1.25 : 1.0);
      const wid = len * (0.62 + 0.18 * rng());
      addCuppedLeaflet(b, 0, [ox, oy, oz], q, len, wid, len * 0.09);
    }
    return b;
  };

  // Build unit conifer needle-spray pad (~1 m wide) for conifers.
  const buildNeedleSprayProto = (detail: 'low' | 'medium' | 'high', seed: number): MeshBuilder => {
    const rng = createRng(seed * 6133 + 29);
    const fans = detail === 'low' ? 5 : detail === 'high' ? 12 : 8;
    const b = createBuilder(1);
    for (let i = 0; i < fans; i++) {
      const frac = fans > 1 ? i / (fans - 1) - 0.5 : 0;
      const yaw = frac * 2.4 + (rng() - 0.5) * 0.28;
      const pitch = -0.12 + Math.abs(frac) * 0.28 + (rng() - 0.5) * 0.2;
      const roll = frac * 0.35 + (rng() - 0.5) * 0.22;
      const q = qFromEulerYXZ(yaw, pitch, roll);
      const len = 0.72 + 0.32 * (1 - Math.abs(frac) * 0.7);
      const wid = 0.34 + 0.12 * rng();
      addCuppedLeaflet(b, 0, [0, (rng() - 0.5) * 0.14, -0.12], q, len, wid, len * 0.08);
    }
    return b;
  };

  // Build a single arching pinnate palm frond anchored at petiole (0, 0, 0) extending along +Z (~1 m unit).
  const buildPalmFrondProto = (detail: 'low' | 'medium' | 'high'): MeshBuilder => {
    const b = createBuilder(1);
    const pairs = detail === 'low' ? 6 : detail === 'high' ? 14 : 10;
    const segs = pairs + 1;
    // Arched rachis center curve in YZ plane
    const rachisPts: V3[] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const z = t * 1.0;
      const y = 0.26 * Math.sin(t * Math.PI * 0.82) - 0.16 * t * t;
      rachisPts.push([0, y, z]);
    }
    // Thin spine ribbon along rachis
    for (let i = 0; i < segs; i++) {
      const p0 = rachisPts[i];
      const p1 = rachisPts[i + 1];
      const w0 = 0.018 * (1 - (i / segs) * 0.7);
      const w1 = 0.018 * (1 - ((i + 1) / segs) * 0.7);
      b.addDoubleQuad(
        0,
        [-w0, p0[1], p0[2]],
        [w0, p0[1], p0[2]],
        [w1, p1[1], p1[2]],
        [-w1, p1[1], p1[2]],
      );
    }
    // Paired pinnae leaflets along both sides of the rachis
    for (let i = 1; i <= pairs; i++) {
      const t = i / (pairs + 1);
      const base = rachisPts[i];
      const env = Math.sin(Math.pow(t, 0.75) * Math.PI);
      const leafLen = 0.14 + 0.28 * env;
      const leafW = 0.042 + 0.025 * env;
      for (const side of [-1, 1]) {
        const yaw = side * (1.05 - 0.35 * t);
        const pitch = 0.22 + 0.25 * t;
        const roll = side * 0.25;
        const q = qFromEulerYXZ(yaw, pitch, roll);
        addCuppedLeaflet(b, 0, [side * 0.01, base[1], base[2]], q, leafLen, leafW, 0.015);
      }
    }
    return b;
  };

  interface FoliageInstance {
    pos: V3;
    quat: Q4;
    scale: V3;
    tone: 0 | 1 | 2;
  }

  interface TreeBuildData {
    habit: TreeHabit;
    barkBuilder: MeshBuilder;
    protoBuilder: MeshBuilder;
    instances: FoliageInstance[];
    frames: Record<string, {position: V3; normal: V3; up: V3}>;
    height: number;
    spread: number;
    foliage: boolean;
    clampedByBudget: boolean;
  }

  const prunePoint = (
    p: V3,
    clearHeight: number | null,
    prune: TreePruneBounds | null,
  ): boolean => {
    if (clearHeight !== null && p[1] < clearHeight) return false;
    if (prune) {
      if (prune.minX !== undefined && p[0] < prune.minX) return false;
      if (prune.maxX !== undefined && p[0] > prune.maxX) return false;
      if (prune.minY !== undefined && p[1] < prune.minY) return false;
      if (prune.maxY !== undefined && p[1] > prune.maxY) return false;
      if (prune.minZ !== undefined && p[2] < prune.minZ) return false;
      if (prune.maxZ !== undefined && p[2] > prune.maxZ) return false;
    }
    return true;
  };

  // Ray-clip segment `start -> target` against optional `prune` AABB so branches
  // are trimmed cleanly toward `start` rather than stretched into a disjoint box.
  const clipPointFromStart = (
    start: V3,
    target: V3,
    prune: TreePruneBounds | null,
  ): V3 | null => {
    if (!prune) return target;
    // Check if `start` itself is already outside the prune box.
    if (
      (prune.minX !== undefined && start[0] < prune.minX) ||
      (prune.maxX !== undefined && start[0] > prune.maxX) ||
      (prune.minY !== undefined && start[1] < prune.minY) ||
      (prune.maxY !== undefined && start[1] > prune.maxY) ||
      (prune.minZ !== undefined && start[2] < prune.minZ) ||
      (prune.maxZ !== undefined && start[2] > prune.maxZ)
    ) {
      return null;
    }
    const dx = target[0] - start[0];
    const dy = target[1] - start[1];
    const dz = target[2] - start[2];
    let tMax = 1.0;
    const clipAxis = (s: number, d: number, lo: number | undefined, hi: number | undefined) => {
      if (lo !== undefined && s + d * tMax < lo && d < -1e-8) {
        tMax = Math.max(0, Math.min(tMax, (lo - s) / d));
      }
      if (hi !== undefined && s + d * tMax > hi && d > 1e-8) {
        tMax = Math.max(0, Math.min(tMax, (hi - s) / d));
      }
    };
    clipAxis(start[0], dx, prune.minX, prune.maxX);
    clipAxis(start[1], dy, prune.minY, prune.maxY);
    clipAxis(start[2], dz, prune.minZ, prune.maxZ);
    return [start[0] + dx * tMax, start[1] + dy * tMax, start[2] + dz * tMax];
  };

  const buildTreeData = (opts: TreeOptions, forBakedGeometry: boolean): TreeBuildData => {
    const habitRaw = opts.habit;
    const habit: TreeHabit =
      habitRaw === 'spreading' ||
      habitRaw === 'oval' ||
      habitRaw === 'columnar' ||
      habitRaw === 'conifer' ||
      habitRaw === 'multi-stem' ||
      habitRaw === 'palm'
        ? habitRaw
        : 'spreading';
    const detail = detailVal(opts.detail);
    const seed = Math.floor(num(opts.seed, 1));
    const rng = createRng(seed);
    const foliage = opts.foliage !== false;

    const defaultHeights: Record<TreeHabit, number> = {
      spreading: 8.0,
      oval: 7.0,
      columnar: 9.0,
      conifer: 10.0,
      'multi-stem': 5.0,
      palm: 7.0,
    };
    const defaultSpreadRatio: Record<TreeHabit, number> = {
      spreading: 0.95,
      oval: 0.65,
      columnar: 0.26,
      conifer: 0.42,
      'multi-stem': 0.86,
      palm: 0.56,
    };
    const defaultFork: Record<TreeHabit, number> = {
      spreading: 0.32,
      oval: 0.36,
      columnar: 0.24,
      conifer: 0.18,
      'multi-stem': 0.1,
      palm: 0.86,
    };
    const defaultGnarl: Record<TreeHabit, number> = {
      spreading: 0.38,
      oval: 0.24,
      columnar: 0.1,
      conifer: 0.1,
      'multi-stem': 0.34,
      palm: 0.22,
    };

    const height = clamp(num(opts.height, defaultHeights[habit]), 0.8, 40);
    const spread = clamp(num(opts.spread, height * defaultSpreadRatio[habit]), 0.3, 40);
    const defaultDiam =
      habit === 'palm'
        ? clamp(height * 0.052, 0.22, 0.55)
        : habit === 'multi-stem'
          ? clamp(height * 0.032, 0.08, 0.35)
          : clamp(height * 0.055, 0.12, 1.4);
    const trunkDiameter = clamp(num(opts.trunkDiameter, defaultDiam), 0.03, 3.0);
    const trunkR = trunkDiameter * 0.5;
    const forkHeight = clamp(num(opts.forkHeight, defaultFork[habit]), 0.08, 0.9);
    const gnarl = clamp(num(opts.gnarl, defaultGnarl[habit]), 0, 1);
    const rootFlare = clamp(num(opts.rootFlare, habit === 'palm' ? 1.35 : 1.65), 1, 2.5);

    let leanX = 0;
    let leanZ = 0;
    if (Array.isArray(opts.lean) && opts.lean.length >= 2) {
      leanX = clamp(num(opts.lean[0], 0), -height * 0.6, height * 0.6);
      leanZ = clamp(num(opts.lean[1], 0), -height * 0.6, height * 0.6);
    } else if (typeof opts.lean === 'number' && Number.isFinite(opts.lean)) {
      leanX = clamp(opts.lean, -height * 0.6, height * 0.6);
    }

    const clearHeight =
      opts.crown && typeof opts.crown.clearHeight === 'number' && Number.isFinite(opts.crown.clearHeight)
        ? clamp(opts.crown.clearHeight, 0, height * 0.92)
        : null;
    const prune: TreePruneBounds | null =
      opts.crown && opts.crown.prune && typeof opts.crown.prune === 'object'
        ? opts.crown.prune
        : null;

    const maxTriangles =
      typeof opts.maxTriangles === 'number' && Number.isFinite(opts.maxTriangles)
        ? clamp(Math.floor(opts.maxTriangles), 120, MAX_TRIS)
        : null;

    // Effective detail parameters scaled down if maxTriangles is tight.
    let barkDetail = detail;
    let leafDetail = detail;
    let branchScale = detail === 'low' ? 0.6 : detail === 'high' ? 1.3 : 1.0;
    let clampedByBudget = false;
    if (maxTriangles !== null && maxTriangles < 1200) {
      barkDetail = 'low';
      leafDetail = 'low';
      branchScale = 0.4;
      clampedByBudget = true;
    } else if (maxTriangles !== null && maxTriangles < 2200 && detail === 'high') {
      barkDetail = 'medium';
      leafDetail = 'medium';
      branchScale = 0.85;
      clampedByBudget = true;
    }

    const trunkSegs = barkDetail === 'low' ? 5 : barkDetail === 'high' ? 9 : 7;
    const limbSegs = barkDetail === 'low' ? 4 : barkDetail === 'high' ? 7 : 5;
    const twigSegs = barkDetail === 'low' ? 3 : barkDetail === 'high' ? 5 : 4;
    const trunkSteps = barkDetail === 'low' ? 5 : barkDetail === 'high' ? 10 : 7;
    const limbSteps = barkDetail === 'low' ? 4 : barkDetail === 'high' ? 7 : 5;
    const twigSteps = barkDetail === 'low' ? 3 : barkDetail === 'high' ? 5 : 4;

    const barkBuilder = createBuilder(1);
    const instances: FoliageInstance[] = [];
    let branchCount = 0;
    const budgetBranches =
      maxTriangles !== null
        ? Math.max(2, Math.floor((maxTriangles * 0.55) / Math.max(24, limbSegs * limbSteps * 2 + limbSegs * 2)))
        : MAX_BRANCHES;
    const maxBranches = Math.min(MAX_BRANCHES, budgetBranches, Math.max(6, Math.floor(80 * branchScale)));

    const addFoliageCluster = (
      pos: V3,
      scaleVal: number,
      dirHint?: V3,
      forceTone?: 0 | 1 | 2,
    ) => {
      if (!foliage || instances.length >= MAX_INST) return;
      let p: V3 = [pos[0], pos[1], pos[2]];
      const minLeafY = clearHeight !== null ? clearHeight + scaleVal * 0.25 : 0.15;
      if (p[1] < minLeafY) {
        if (clearHeight !== null && p[1] < clearHeight - scaleVal * 0.35) return;
        p = [p[0], minLeafY, p[2]];
      }
      if (!prunePoint(p, clearHeight, prune)) return;
      const yaw = dirHint ? Math.atan2(dirHint[0], dirHint[2]) + (rng() - 0.5) * 1.1 : rng() * TAU;
      const pitch = (rng() - 0.5) * 0.7;
      const roll = (rng() - 0.5) * 0.7;
      const sx = scaleVal * (0.85 + 0.32 * rng());
      const sy = scaleVal * (0.72 + 0.28 * rng());
      const sz = scaleVal * (0.85 + 0.32 * rng());
      const relH = clamp((p[1] - height * forkHeight * 0.8) / Math.max(0.5, height * (1 - forkHeight * 0.7)), 0, 1);
      const toneScore = relH + (rng() - 0.5) * 0.35;
      const tone: 0 | 1 | 2 =
        forceTone !== undefined ? forceTone : toneScore > 0.64 ? 2 : toneScore > 0.3 ? 1 : 0;
      instances.push({pos: p, quat: qFromEulerYXZ(yaw, pitch, roll), scale: [sx, sy, sz], tone});
    };

    // Helper: grow a gnarled spline branch with midpoint crook, clipped cleanly against prune bounds.
    const growLimbSpline = (
      start: V3,
      dir: V3,
      len: number,
      rStart: number,
      rEnd: number,
      crook: number,
      segs: number,
      steps: number,
      liftEnd = 0,
    ): {pts: V3[]; tip: V3; tipDir: V3; pruned: boolean} => {
      let d = v3Norm(dir);
      // Gently bias direction upward when starting below clearHeight instead of collapsing points onto a flat plane.
      if (clearHeight !== null && start[1] + d[1] * len < clearHeight && d[1] < 0.35) {
        const minUp = clamp((clearHeight - start[1]) / Math.max(0.4, len), 0.12, 0.78);
        d = v3Norm([d[0], Math.max(d[1], minUp), d[2]]);
      }
      const side = v3Norm(v3Cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      const up = v3Norm(v3Cross(side, d));
      const c1 = (rng() - 0.5) * crook * len * 0.38;
      const c2 = (rng() - 0.5) * crook * len * 0.32;
      const u1 = (rng() - 0.4) * crook * len * 0.24;
      const rawP3 = v3Add(v3Add(start, v3Scale(d, len)), [0, liftEnd, 0]);
      const p3 = clipPointFromStart(start, rawP3, prune);
      if (!p3 || v3Len(v3Sub(p3, start)) < 0.05) {
        return {pts: [start, start], tip: start, tipDir: d, pruned: true};
      }
      const effScale = clamp(v3Len(v3Sub(p3, start)) / Math.max(0.05, v3Len(v3Sub(rawP3, start))), 0.1, 1);
      const rawP1 = v3Add(v3Add(v3Add(start, v3Scale(d, len * 0.36 * effScale)), v3Scale(side, c1 * effScale)), v3Scale(up, u1 * effScale));
      const rawP2 = v3Add(v3Add(v3Add(start, v3Scale(d, len * 0.72 * effScale)), v3Scale(side, c2 * effScale)), v3Scale(up, (u1 * 0.5 + liftEnd * 0.4) * effScale));
      const p1 = clipPointFromStart(start, rawP1, prune) ?? v3Add(start, v3Scale(v3Sub(p3, start), 0.36));
      const p2 = clipPointFromStart(start, rawP2, prune) ?? v3Add(start, v3Scale(v3Sub(p3, start), 0.72));
      const pts: V3[] = [start, p1, p2, p3];
      const res = addSplineTube(barkBuilder, 0, pts, rStart, rEnd, segs, steps);
      branchCount++;
      return {pts, tip: res.tipPos, tipDir: res.tipDir, pruned: false};
    };

    const customLimbs = Array.isArray(opts.limbs) && opts.limbs.length > 0 ? opts.limbs : null;
    let trunkTopPos: V3 = [leanX, height * forkHeight, leanZ];

    if (habit === 'palm') {
      // Curved ringed solitary palm stipe rising to crownshaft.
      const stipeH = height * clamp(forkHeight, 0.65, 0.92);
      const curvePhase = rng() * TAU;
      const bow = gnarl * height * 0.08;
      const trunkPts: V3[] = [
        [0, 0, 0],
        [leanX * 0.3 + Math.cos(curvePhase) * bow, stipeH * 0.33, leanZ * 0.3 + Math.sin(curvePhase) * bow],
        [leanX * 0.72 + Math.cos(curvePhase + 0.6) * bow * 0.7, stipeH * 0.68, leanZ * 0.72 + Math.sin(curvePhase + 0.6) * bow * 0.7],
        [leanX, stipeH, leanZ],
      ];
      const res = addSplineTube(
        barkBuilder,
        0,
        trunkPts,
        trunkR,
        trunkR * 0.62,
        trunkSegs,
        Math.max(trunkSteps, 8),
        {rootFlare, flutes: 4, flutePhase: rng() * TAU, ringFreq: Math.max(8, Math.round(stipeH * 2.5)), ringAmp: 0.045, groundBottom: true},
      );
      trunkTopPos = res.tipPos;
      // Crownshaft collar
      addSplineTube(
        barkBuilder,
        0,
        [trunkTopPos, v3Add(trunkTopPos, [0, height * 0.055, 0])],
        trunkR * 0.66,
        trunkR * 0.55,
        trunkSegs,
        2,
      );
      const crownBase = v3Add(trunkTopPos, [0, height * 0.045, 0]);
      if (foliage) {
        const frondCount = Math.round(clamp((detail === 'low' ? 11 : detail === 'high' ? 20 : 15), 6, 26));
        const frondLen = clamp(spread * 0.54, height * 0.2, height * 0.65);
        for (let i = 0; i < frondCount; i++) {
          const tier = i < frondCount * 0.38 ? 0 : i < frondCount * 0.78 ? 1 : 2;
          const yaw = (i * 2.399963229728653) + (rng() - 0.5) * 0.16;
          const pitch = tier === 0 ? 0.32 + rng() * 0.18 : tier === 1 ? -0.15 + (rng() - 0.5) * 0.2 : -0.68 + rng() * 0.22;
          const roll = (rng() - 0.5) * 0.22;
          const lenScale = frondLen * (tier === 2 ? 0.78 : tier === 0 ? 0.94 : 1.05) * (0.9 + 0.2 * rng());
          const pos: V3 = [
            crownBase[0] + Math.sin(yaw) * trunkR * 0.35,
            crownBase[1] + tier * height * 0.015,
            crownBase[2] + Math.cos(yaw) * trunkR * 0.35,
          ];
          if (prunePoint(pos, clearHeight, prune)) {
            instances.push({
              pos,
              quat: qFromEulerYXZ(yaw, pitch, roll),
              scale: [lenScale, lenScale, lenScale],
              tone: tier as 0 | 1 | 2,
            });
          }
        }
      }
    } else if (habit === 'conifer') {
      // Straight tapered central leader to apex + radial tiered whorls.
      const leaderPts: V3[] = [
        [0, 0, 0],
        [leanX * 0.33 + (rng() - 0.5) * gnarl * 0.25, height * 0.33, leanZ * 0.33 + (rng() - 0.5) * gnarl * 0.25],
        [leanX * 0.68 + (rng() - 0.5) * gnarl * 0.2, height * 0.68, leanZ * 0.68 + (rng() - 0.5) * gnarl * 0.2],
        [leanX, height * 0.96, leanZ],
      ];
      addSplineTube(barkBuilder, 0, leaderPts, trunkR, Math.max(0.015, trunkR * 0.12), trunkSegs, trunkSteps, {
        rootFlare,
        flutes: 5,
        flutePhase: rng() * TAU,
        groundBottom: true,
      });
      trunkTopPos = evalCatmullRom(leaderPts, forkHeight);

      const minStartY = clearHeight !== null ? Math.max(height * forkHeight, clearHeight) : height * forkHeight;
      const startFrac = clamp(minStartY / height, 0.12, 0.85);
      const whorls = Math.max(5, Math.round((detail === 'low' ? 7 : detail === 'high' ? 13 : 10) * branchScale));
      for (let w = 0; w < whorls; w++) {
        const wf = whorls > 1 ? w / (whorls - 1) : 0;
        const t = lerp(startFrac, 0.93, wf);
        const origin = evalCatmullRom(leaderPts, t);
        const coneR = spread * 0.5 * Math.pow(1 - wf * 0.86, 0.85);
        const bCount = wf > 0.8 ? 4 : detail === 'low' ? 5 : 6;
        const baseAz = w * 1.15 + rng() * 0.4;
        for (let b = 0; b < bCount && branchCount < maxBranches; b++) {
          const az = baseAz + (b / bCount) * TAU + (rng() - 0.5) * 0.3;
          const elev = lerp(-0.18, 0.38, wf) + (rng() - 0.5) * 0.1;
          const dir: V3 = [Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev)];
          const bLen = Math.max(0.28, coneR * (0.88 + 0.24 * rng()));
          const br0 = Math.max(0.015, trunkR * (1 - t * 0.78) * 0.36);
          const {pts, tip, pruned} = growLimbSpline(origin, dir, bLen, br0, br0 * 0.28, gnarl * 0.5, twigSegs, 3, -bLen * 0.08 * (1 - wf));
          if (pruned) continue;
          const padScale = clamp(spread * 0.44 * (1 - wf * 0.45), 0.5, 3.0);
          // Place overlapping needle-spray pads along the bough + tip
          addFoliageCluster(evalCatmullRom(pts, 0.36), padScale * 0.88, dir, wf > 0.65 ? 1 : 0);
          addFoliageCluster(evalCatmullRom(pts, 0.7), padScale * 0.96, dir, wf > 0.55 ? 2 : 1);
          addFoliageCluster(tip, padScale, dir, wf > 0.45 ? 2 : 1);
        }
      }
      // Apical leader crown tuft
      addFoliageCluster([leanX, height * 0.95, leanZ], clamp(spread * 0.24, 0.4, 1.4), [0, 1, 0], 2);
    } else {
      // Broadleaf habits: spreading, oval, columnar, multi-stem.
      const isMulti = habit === 'multi-stem';
      const stemCount = isMulti ? (detail === 'low' ? 3 : 4) : 1;
      const baseForkY = height * forkHeight;

      const growBranchRecursive = (
        start: V3,
        dir: V3,
        len: number,
        r0: number,
        order: number,
        maxOrder: number,
        withFoliage: boolean,
        limbGnarl = gnarl,
      ) => {
        if (branchCount >= maxBranches || len < 0.12) return;
        const segs = order === 1 ? limbSegs : twigSegs;
        const steps = order === 1 ? limbSteps : twigSteps;
        const r1 = Math.max(0.01, r0 * (order === maxOrder ? 0.42 : 0.62));
        const lift = habit === 'spreading' ? len * 0.12 : habit === 'columnar' ? len * 0.2 : len * 0.08;
        const {pts, tip, tipDir, pruned} = growLimbSpline(start, dir, len, r0, r1, limbGnarl, segs, steps, lift);
        if (pruned) return;

        if (order >= maxOrder) {
          if (withFoliage) {
            const clusterBase = clamp(spread * (habit === 'columnar' ? 0.34 : 0.22), 0.4, 2.6);
            addFoliageCluster(tip, clusterBase, tipDir);
            addFoliageCluster(evalCatmullRom(pts, 0.65), clusterBase * 0.88, tipDir);
            if (detail !== 'low') {
              const sideOff = v3Norm(v3Cross(tipDir, [0, 1, 0]), [1, 0, 0]);
              addFoliageCluster(v3Add(tip, v3Scale(sideOff, clusterBase * 0.32)), clusterBase * 0.8, tipDir);
            }
          }
          return;
        }

        // Mid-branch foliage on secondary limbs for lush density
        if (withFoliage && order >= 2) {
          const clusterBase = clamp(spread * 0.2, 0.38, 2.2);
          addFoliageCluster(evalCatmullRom(pts, 0.72), clusterBase * 0.85, tipDir);
        }

        const subCount =
          order === 1
            ? habit === 'spreading' || habit === 'multi-stem'
              ? detail === 'low'
                ? 2
                : 3
              : 2
            : 2;
        const perp = v3Norm(v3Cross(tipDir, Math.abs(tipDir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
        const bitan = v3Norm(v3Cross(tipDir, perp));
        for (let i = 0; i < subCount; i++) {
          const spawnT = subCount === 2 ? (i === 0 ? 0.68 : 0.96) : 0.58 + i * 0.2;
          const spawnPt = evalCatmullRom(pts, spawnT);
          const phi = (i / subCount) * TAU + rng() * 1.1;
          const spreadAngle =
            habit === 'columnar'
              ? 0.26 + rng() * 0.16
              : habit === 'spreading'
                ? 0.48 + rng() * 0.28
                : 0.38 + rng() * 0.24;
          const sA = Math.sin(spreadAngle);
          const cA = Math.cos(spreadAngle);
          let childDir: V3 = [
            tipDir[0] * cA + (perp[0] * Math.cos(phi) + bitan[0] * Math.sin(phi)) * sA,
            tipDir[1] * cA + (perp[1] * Math.cos(phi) + bitan[1] * Math.sin(phi)) * sA,
            tipDir[2] * cA + (perp[2] * Math.cos(phi) + bitan[2] * Math.sin(phi)) * sA,
          ];
          // Encourage upward phototropism (stronger if below clearHeight)
          const upBias =
            habit === 'columnar'
              ? 0.45
              : clearHeight !== null && spawnPt[1] < clearHeight + 0.5
                ? 0.5
                : 0.18;
          childDir = v3Norm([childDir[0], childDir[1] + upBias, childDir[2]]);
          const childLen = len * (0.58 + 0.18 * rng());
          const childR = Math.max(0.012, lerp(r0, r1, spawnT) * 0.72);
          growBranchRecursive(spawnPt, childDir, childLen, childR, order + 1, maxOrder, withFoliage, limbGnarl);
        }
      };

      // Build primary trunk(s)
      const trunkCurves: V3[][] = [];
      for (let s = 0; s < stemCount; s++) {
        const stemAz = (s / stemCount) * TAU + rng() * 0.5;
        const stemOff = isMulti ? trunkR * 0.65 : 0;
        const startPt: V3 = [Math.cos(stemAz) * stemOff, 0, Math.sin(stemAz) * stemOff];
        const stemTopH = isMulti
          ? height * (0.34 + 0.14 * rng())
          : habit === 'columnar'
            ? height * 0.82
            : habit === 'oval'
              ? height * 0.58
              : Math.max(baseForkY, height * 0.28);
        const topSpread = isMulti ? spread * 0.16 : 0;
        const midWiggleX = (rng() - 0.5) * gnarl * height * 0.1;
        const midWiggleZ = (rng() - 0.5) * gnarl * height * 0.1;
        const topPt: V3 = [
          leanX * (stemTopH / height) + Math.cos(stemAz) * topSpread,
          stemTopH,
          leanZ * (stemTopH / height) + Math.sin(stemAz) * topSpread,
        ];
        const pts: V3[] = [
          startPt,
          [lerp(startPt[0], topPt[0], 0.35) + midWiggleX, stemTopH * 0.35, lerp(startPt[2], topPt[2], 0.35) + midWiggleZ],
          [lerp(startPt[0], topPt[0], 0.7) - midWiggleX * 0.6, stemTopH * 0.7, lerp(startPt[2], topPt[2], 0.7) - midWiggleZ * 0.6],
          topPt,
        ];
        const stemR0 = isMulti ? trunkR * (0.78 + 0.25 * rng()) : trunkR;
        const stemR1 = stemR0 * (habit === 'columnar' ? 0.25 : 0.62);
        const res = addSplineTube(barkBuilder, 0, pts, stemR0, stemR1, trunkSegs, trunkSteps, {
          rootFlare: isMulti ? Math.min(rootFlare, 1.35) : rootFlare,
          flutes: 5,
          flutePhase: rng() * TAU,
          groundBottom: true,
        });
        trunkCurves.push(pts);
        if (s === 0) trunkTopPos = res.tipPos;
      }

      const maxOrder = maxTriangles !== null && maxTriangles < 1200 ? 1 : detail === 'low' ? 2 : 3;

      if (customLimbs) {
        const primaryTrunk = trunkCurves[0];
        for (let i = 0; i < customLimbs.length; i++) {
          const spec = customLimbs[i];
          if (!spec || typeof spec !== 'object') continue;
          const az = num(spec.azimuthDeg, i * 72) * DEG2RAD;
          const elev = clamp(num(spec.elevationDeg, 32), -20, 85) * DEG2RAD;
          const len = clamp(num(spec.length, spread * 0.42), 0.2, 20);
          const fk = clamp(num(spec.forkFraction, 0.92), 0.1, 1.0);
          const origin = evalCatmullRom(primaryTrunk, fk);
          const dir: V3 = [Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev)];
          const lr = clamp(num(spec.radius, trunkR * 0.48), 0.012, trunkR);
          const lg = spec.gnarl !== undefined ? clamp(num(spec.gnarl, gnarl), 0, 1) : gnarl;
          growBranchRecursive(origin, dir, len, lr, 1, maxOrder, spec.foliage !== false, lg);
        }
      } else if (habit === 'columnar') {
        const primaryTrunk = trunkCurves[0];
        const bTotal = Math.round((detail === 'low' ? 8 : detail === 'high' ? 16 : 12) * branchScale);
        for (let i = 0; i < bTotal; i++) {
          const frac = lerp(clamp(forkHeight, 0.15, 0.5), 0.96, i / Math.max(1, bTotal - 1));
          const origin = evalCatmullRom(primaryTrunk, frac);
          const az = i * 2.399963229728653 + (rng() - 0.5) * 0.3;
          const elev = (62 + rng() * 16) * DEG2RAD;
          const dir: V3 = [Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev)];
          const taper = Math.sin(Math.pow(1 - (frac - 0.15) * 0.9, 0.7) * Math.PI * 0.82);
          const len = Math.max(0.35, spread * 0.62 * Math.max(0.3, taper) * (0.85 + 0.3 * rng()));
          growBranchRecursive(origin, dir, len, trunkR * 0.24 * (1 - frac * 0.5), 1, 2, true);
        }
        addFoliageCluster([leanX, height * 0.95, leanZ], clamp(spread * 0.32, 0.3, 1.2), [0, 1, 0], 2);
      } else if (isMulti) {
        for (let s = 0; s < trunkCurves.length; s++) {
          const curve = trunkCurves[s];
          const top = curve[curve.length - 1];
          const baseAz = (s / trunkCurves.length) * TAU;
          const limbsPerStem = detail === 'low' ? 2 : 3;
          for (let j = 0; j < limbsPerStem; j++) {
            const az = baseAz + (j - (limbsPerStem - 1) * 0.5) * 0.85 + (rng() - 0.5) * 0.3;
            const elev = (38 + rng() * 24) * DEG2RAD;
            const dir: V3 = [Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev)];
            const len = Math.max(0.5, (height - top[1]) * 0.62 * (0.82 + 0.32 * rng()));
            growBranchRecursive(top, dir, len, trunkR * 0.42, 1, maxOrder, true);
          }
        }
      } else {
        // Spreading or Oval
        const primaryTrunk = trunkCurves[0];
        const scaffoldCount =
          habit === 'spreading'
            ? detail === 'low'
              ? 4
              : 5
            : detail === 'low'
              ? 4
              : 6;
        const baseAz = rng() * TAU;
        for (let i = 0; i < scaffoldCount; i++) {
          const az = baseAz + (i / scaffoldCount) * TAU + (rng() - 0.5) * 0.38;
          const elevDeg =
            habit === 'spreading'
              ? 22 + rng() * 24
              : 38 + rng() * 24;
          const elev = elevDeg * DEG2RAD;
          const fk = habit === 'spreading' ? lerp(0.84, 1.0, i / scaffoldCount) : lerp(0.62, 1.0, i / scaffoldCount);
          const origin = evalCatmullRom(primaryTrunk, fk);
          const dir: V3 = [Math.cos(az) * Math.cos(elev), Math.sin(elev), Math.sin(az) * Math.cos(elev)];
          const reach =
            habit === 'spreading'
              ? spread * 0.42 * (0.85 + 0.28 * rng())
              : Math.hypot(spread * 0.3, height * 0.3) * (0.85 + 0.25 * rng());
          growBranchRecursive(origin, dir, reach, trunkR * 0.52, 1, maxOrder, true);
        }
        // Central ascending leader extension to crown top
        const leaderTop = primaryTrunk[primaryTrunk.length - 1];
        const leaderLen = Math.max(0.4, (height - leaderTop[1]) * 0.52);
        const leaderDir = v3Norm([(rng() - 0.5) * 0.2, 1, (rng() - 0.5) * 0.2]);
        growBranchRecursive(leaderTop, leaderDir, leaderLen, trunkR * 0.44, 1, maxOrder, true);
      }
    }

    // Compute foliage prototype
    const protoBuilder =
      habit === 'palm'
        ? buildPalmFrondProto(leafDetail)
        : habit === 'conifer'
          ? buildNeedleSprayProto(leafDetail, seed)
          : buildLeafSprigProto(leafDetail, seed);

    // If building baked single BufferGeometry (`TreeGeometry`) or enforcing tight maxTriangles,
    // trim instance count deterministically if needed so triangle count stays within budget.
    if (forBakedGeometry && foliage && instances.length > 0) {
      const barkTris = barkBuilder.triCount();
      const protoTris = Math.max(1, protoBuilder.triCount());
      const defaultMaxBaked = detail === 'low' ? 2200 : detail === 'high' ? 14000 : 6500;
      const budget = maxTriangles !== null ? maxTriangles : defaultMaxBaked;
      const availForLeaves = Math.max(protoTris, budget - barkTris);
      const maxClusters = Math.max(1, Math.floor(availForLeaves / protoTris));
      if (instances.length > maxClusters) {
        if (maxTriangles !== null) clampedByBudget = true;
        const kept: FoliageInstance[] = [];
        const step = instances.length / maxClusters;
        for (let i = 0; i < maxClusters; i++) {
          kept.push(instances[Math.min(instances.length - 1, Math.floor(i * step))]);
        }
        instances.length = 0;
        for (let i = 0; i < kept.length; i++) instances.push(kept[i]);
      }
    }

    // Compute frames
    let maxY = trunkTopPos[1];
    let cx = 0;
    let cy = 0;
    let cz = 0;
    if (instances.length > 0) {
      for (let i = 0; i < instances.length; i++) {
        const p = instances[i].pos;
        cx += p[0];
        cy += p[1];
        cz += p[2];
        const topEst = p[1] + instances[i].scale[1] * 0.45;
        if (topEst > maxY) maxY = topEst;
      }
      cx /= instances.length;
      cy /= instances.length;
      cz /= instances.length;
    } else {
      cx = leanX;
      cy = height * 0.65;
      cz = leanZ;
      maxY = height;
    }

    const frames: Record<string, {position: V3; normal: V3; up: V3}> = {
      base: {position: [0, 0, 0], normal: [0, 1, 0], up: [0, 0, 1]},
      trunkTop: {position: [trunkTopPos[0], trunkTopPos[1], trunkTopPos[2]], normal: [0, 1, 0], up: [0, 0, 1]},
      canopyCenter: {position: [cx, cy, cz], normal: [0, 1, 0], up: [0, 0, 1]},
      canopyTop: {position: [cx, maxY, cz], normal: [0, 1, 0], up: [0, 0, 1]},
    };

    return {
      habit,
      barkBuilder,
      protoBuilder,
      instances,
      frames,
      height,
      spread,
      foliage,
      clampedByBudget,
    };
  };

  // Append a MeshBuilder bucket transformed by (pos, quat, scale) into another builder.
  const appendTransformedBucket = (
    dst: MeshBuilder,
    dstMatIdx: number,
    src: MeshBucket,
    pos: V3,
    quat: Q4,
    scale: V3,
  ) => {
    const db = dst.getBucket(dstMatIdx);
    const vOff = db.pos.length / 3;
    const vCount = src.pos.length / 3;
    for (let i = 0; i < vCount; i++) {
      const i3 = i * 3;
      const i2 = i * 2;
      const lp: V3 = [src.pos[i3] * scale[0], src.pos[i3 + 1] * scale[1], src.pos[i3 + 2] * scale[2]];
      const wp = v3Add(pos, qApply(quat, lp));
      const ln: V3 = [src.norm[i3] / Math.max(1e-5, scale[0]), src.norm[i3 + 1] / Math.max(1e-5, scale[1]), src.norm[i3 + 2] / Math.max(1e-5, scale[2])];
      const wn = v3Norm(qApply(quat, ln));
      db.pos.push(wp[0], wp[1], wp[2]);
      db.norm.push(wn[0], wn[1], wn[2]);
      db.uv.push(src.uv[i2], src.uv[i2 + 1]);
    }
    for (let i = 0; i < src.idx.length; i++) {
      db.idx.push(src.idx[i] + vOff);
    }
  };

  // =========================================================================
  // 1. TreeGeometry & createTree
  // =========================================================================
  class TreeGeometry extends BufferGeometry {
    constructor(options?: TreeOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt(
        'THREE.Landscape.TreeGeometry',
        opts,
        TREE_KEYS,
        {habit: HABIT_ENUM, detail: DETAIL_ENUM},
        this,
      );
      const data = buildTreeData(opts, true);
      const out = createBuilder(2);
      // Copy bark into group 0
      appendTransformedBucket(out, 0, data.barkBuilder.buckets[0], [0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      // Bake foliage sprigs into group 1
      if (data.foliage && data.instances.length > 0) {
        const protoBk = data.protoBuilder.buckets[0];
        for (let i = 0; i < data.instances.length; i++) {
          const inst = data.instances[i];
          appendTransformedBucket(out, 1, protoBk, inst.pos, inst.quat, inst.scale);
        }
      }
      out.applyTo(this);
      this.userData = {
        frames: data.frames,
        asset: {id: 'tree/' + data.habit, fit: 'contain', anchor: 'bottom'},
      };
      if (data.clampedByBudget) {
        kd(this, 'THREE.Landscape.TreeGeometry', 'Geometry detail was scaled down to satisfy maxTriangles budget.');
      }
    }
  }

  const defaultTreePalette = (habit: TreeHabit): {bark: number; tones: [number, number, number]} => {
    switch (habit) {
      case 'conifer':
        return {bark: 0x7c553d, tones: [0x4c8248, 0x629e5a, 0x80bc72]};
      case 'columnar':
        return {bark: 0x6e5b4a, tones: [0x4b7f48, 0x629b5c, 0x7eb874]};
      case 'palm':
        return {bark: 0x998168, tones: [0x5c9644, 0x76b256, 0x96cf70]};
      case 'multi-stem':
        return {bark: 0x9e8f7e, tones: [0x5c8e48, 0x74aa5a, 0x92c672]};
      case 'oval':
        return {bark: 0x776554, tones: [0x588c42, 0x72a854, 0x90c66e]};
      case 'spreading':
      default:
        return {bark: 0x705e4c, tones: [0x588a42, 0x72a854, 0x92c46d]};
    }
  };

  // tslint:disable-next-line:no-any
  const createTree = (options?: TreeOptions, materials?: TreeMaterials): any =>
    vGrp('THREE.Landscape.createTree', options ?? {}, TREE_KEYS, {habit: HABIT_ENUM, detail: DETAIL_ENUM}, () => {
      const opts = options && typeof options === 'object' ? options : {};
      const data = buildTreeData(opts, false);
      const pal = defaultTreePalette(data.habit);

      const barkGeom = new BufferGeometry();
      data.barkBuilder.applyTo(barkGeom);
      barkGeom.userData = {frames: data.frames};
      const barkMat =
        materials?.bark ??
        new MeshStandardMaterial({color: pal.bark, roughness: 0.92, metalness: 0.0});
      const trunkMesh = new Mesh(barkGeom, barkMat);
      trunkMesh.name = 'Trunk';

      const grp = new Group();
      grp.name = 'Tree_' + data.habit;
      grp.add(trunkMesh);

      if (data.foliage && data.instances.length > 0) {
        const protoGeom = new BufferGeometry();
        data.protoBuilder.applyTo(protoGeom);

        // Split instances into up to 3 tone buckets for natural canopy depth.
        const toneBuckets: FoliageInstance[][] = [[], [], []];
        for (let i = 0; i < data.instances.length; i++) {
          toneBuckets[data.instances[i].tone].push(data.instances[i]);
        }

        const userFol = materials?.foliage;
        const toneNames = ['FoliageShadow', 'FoliageMid', 'FoliageSun'];
        const m4 = typeof Matrix4 === 'function' ? new Matrix4() : null;
        const posV = typeof Vector3 === 'function' ? new Vector3() : null;
        const sclV = typeof Vector3 === 'function' ? new Vector3() : null;
        const qObj = typeof Quaternion === 'function' ? new Quaternion() : null;

        for (let t = 0; t < 3; t++) {
          const list = toneBuckets[t];
          if (list.length === 0) continue;
          const mat =
            Array.isArray(userFol) && userFol.length > 0
              ? userFol[Math.min(t, userFol.length - 1)]
              : !Array.isArray(userFol) && userFol
                ? userFol
                : new MeshStandardMaterial({color: pal.tones[t], roughness: 0.78, metalness: 0.0});
          if (typeof InstancedMesh === 'function' && m4 && posV && sclV && qObj) {
            const instMesh = new InstancedMesh(protoGeom, mat, list.length);
            instMesh.name = toneNames[t];
            for (let i = 0; i < list.length; i++) {
              const it = list[i];
              posV.set(it.pos[0], it.pos[1], it.pos[2]);
              qObj.set(it.quat[0], it.quat[1], it.quat[2], it.quat[3]);
              sclV.set(it.scale[0], it.scale[1], it.scale[2]);
              m4.compose(posV, qObj, sclV);
              instMesh.setMatrixAt(i, m4);
            }
            if (instMesh.instanceMatrix) instMesh.instanceMatrix.needsUpdate = true;
            grp.add(instMesh);
          } else {
            // Fallback if InstancedMesh is unavailable in a minimal mock.
            const baked = createBuilder(1);
            for (let i = 0; i < list.length; i++) {
              appendTransformedBucket(baked, 0, data.protoBuilder.buckets[0], list[i].pos, list[i].quat, list[i].scale);
            }
            const g = new BufferGeometry();
            baked.applyTo(g);
            const fm = new Mesh(g, mat);
            fm.name = toneNames[t];
            grp.add(fm);
          }
        }
      }

      grp.userData = {
        frames: data.frames,
        asset: {id: 'tree/' + data.habit, fit: 'contain', anchor: 'bottom'},
      };
      if (data.clampedByBudget) {
        kd(grp, 'THREE.Landscape.createTree', 'Tree geometry detail was scaled down to satisfy maxTriangles budget.', true);
      }
      return grp;
    });

  // =========================================================================
  // 2. PlantGeometry & createPlantPatch
  // =========================================================================
  const buildPlantBuilder = (opts: PlantOptions): {
    builder: MeshBuilder;
    kind: PlantKind;
    height: number;
    spread: number;
    clampedByBudget: boolean;
  } => {
    const kindRaw = opts.kind;
    const kind: PlantKind =
      kindRaw === 'shrub' || kindRaw === 'grass' || kindRaw === 'fern' || kindRaw === 'groundcover'
        ? kindRaw
        : 'shrub';
    const detail = detailVal(opts.detail);
    const seed = Math.floor(num(opts.seed, 1));
    const rng = createRng(seed * 3571 + 11);

    const defH: Record<PlantKind, number> = {shrub: 0.85, grass: 0.55, fern: 0.5, groundcover: 0.14};
    const defS: Record<PlantKind, number> = {shrub: 1.0, grass: 0.65, fern: 0.85, groundcover: 0.6};
    const height = clamp(num(opts.height, defH[kind]), 0.03, 6.0);
    const spread = clamp(num(opts.spread, defS[kind]), 0.05, 6.0);
    const maxTriangles =
      typeof opts.maxTriangles === 'number' && Number.isFinite(opts.maxTriangles)
        ? clamp(Math.floor(opts.maxTriangles), 24, MAX_TRIS)
        : null;

    const b = createBuilder(kind === 'shrub' ? 2 : 1);
    let clampedByBudget = false;

    if (kind === 'grass') {
      // Fountain grass clump: arching tapered blades radiating from ground crown.
      const baseBlades = detail === 'low' ? 14 : detail === 'high' ? 38 : 24;
      const segs = detail === 'low' ? 3 : 4;
      const trisPerBlade = (segs * 2 - 1) * 2; // double-sided
      const maxBlades = maxTriangles !== null ? Math.max(4, Math.floor(maxTriangles / trisPerBlade)) : baseBlades;
      const blades = Math.min(baseBlades, maxBlades);
      if (maxTriangles !== null && blades < baseBlades) clampedByBudget = true;

      for (let i = 0; i < blades; i++) {
        const az = i * 2.399963229728653 + (rng() - 0.5) * 0.35;
        const ring = Math.sqrt((i + 0.5) / blades);
        const rBase = spread * 0.12 * ring;
        const reach = spread * (0.26 + 0.3 * ring) * (0.85 + 0.3 * rng());
        const peakH = height * (0.72 + 0.35 * (1 - ring * 0.35)) * (0.88 + 0.24 * rng());
        const droop = peakH * (0.2 + 0.35 * ring);
        const wBase = clamp(spread * 0.045, 0.008, 0.05);
        const dirX = Math.cos(az);
        const dirZ = Math.sin(az);
        const perpX = -dirZ;
        const perpZ = dirX;

        const spine: V3[] = [];
        for (let s = 0; s <= segs; s++) {
          const t = s / segs;
          const r = rBase + reach * Math.pow(t, 1.08);
          const y = Math.max(0, peakH * Math.sin(t * Math.PI * 0.72) - droop * t * t);
          spine.push([dirX * r, y, dirZ * r]);
        }
        for (let s = 0; s < segs; s++) {
          const t0 = s / segs;
          const t1 = (s + 1) / segs;
          const hw0 = wBase * (1 - t0 * 0.92);
          const hw1 = wBase * (1 - t1 * 0.92);
          const p0 = spine[s];
          const p1 = spine[s + 1];
          const a: V3 = [p0[0] - perpX * hw0, p0[1], p0[2] - perpZ * hw0];
          const c0: V3 = [p0[0] + perpX * hw0, p0[1], p0[2] + perpZ * hw0];
          if (s === segs - 1) {
            b.addTri(0, a, c0, p1, [0, t0], [1, t0], [0.5, 1]);
            b.addTri(0, a, p1, c0, [0, t0], [0.5, 1], [1, t0]);
          } else {
            const c1: V3 = [p1[0] + perpX * hw1, p1[1], p1[2] + perpZ * hw1];
            const d: V3 = [p1[0] - perpX * hw1, p1[1], p1[2] - perpZ * hw1];
            b.addDoubleQuad(0, a, c0, c1, d, [0, t0], [1, t0], [1, t1], [0, t1]);
          }
        }
      }
    } else if (kind === 'fern') {
      // Arching pinnate frond rosette grounded at y = 0.
      const baseFronds = detail === 'low' ? 6 : detail === 'high' ? 14 : 9;
      let pairs = detail === 'low' ? 4 : detail === 'high' ? 8 : 6;
      if (maxTriangles !== null && maxTriangles < 200) {
        pairs = 2;
      }
      const trisPerFrond = pairs * 2 * 8 + (pairs + 1) * 4;
      const maxFronds = maxTriangles !== null ? Math.max(2, Math.floor(maxTriangles / trisPerFrond)) : baseFronds;
      const fronds = Math.min(baseFronds, maxFronds);
      if (maxTriangles !== null && (fronds < baseFronds || pairs < (detail === 'low' ? 4 : detail === 'high' ? 8 : 6))) {
        clampedByBudget = true;
      }

      for (let f = 0; f < fronds; f++) {
        const tier = f < fronds * 0.55 ? 0 : 1;
        const az = f * 2.399963229728653 + (rng() - 0.5) * 0.22;
        const fLen = spread * (tier === 0 ? 0.52 : 0.38) * (0.88 + 0.24 * rng());
        const fH = height * (tier === 0 ? 0.85 : 1.05) * (0.88 + 0.24 * rng());
        const dirX = Math.sin(az);
        const dirZ = Math.cos(az);

        const segs = pairs + 1;
        const rPts: V3[] = [];
        for (let i = 0; i <= segs; i++) {
          const t = i / segs;
          const dist = fLen * t;
          const y = Math.max(0.01 * (i > 0 ? 1 : 0), fH * Math.sin(t * Math.PI * 0.78) - fH * 0.22 * t * t);
          rPts.push([dirX * dist, y, dirZ * dist]);
        }
        // Central rachis ribbon
        const px = dirZ;
        const pz = -dirX;
        for (let i = 0; i < segs; i++) {
          const rw0 = 0.012 * (1 - (i / segs) * 0.7);
          const rw1 = 0.012 * (1 - ((i + 1) / segs) * 0.7);
          const p0 = rPts[i];
          const p1 = rPts[i + 1];
          b.addDoubleQuad(
            0,
            [p0[0] - px * rw0, p0[1], p0[2] - pz * rw0],
            [p0[0] + px * rw0, p0[1], p0[2] + pz * rw0],
            [p1[0] + px * rw1, p1[1], p1[2] + pz * rw1],
            [p1[0] - px * rw1, p1[1], p1[2] - pz * rw1],
          );
        }
        // Paired pinnae
        for (let i = 1; i <= pairs; i++) {
          const t = i / (pairs + 1);
          const env = Math.sin(Math.pow(t, 0.72) * Math.PI);
          const pLen = fLen * (0.14 + 0.22 * env);
          const pWid = pLen * 0.34;
          for (const side of [-1, 1]) {
            const q = qFromEulerYXZ(az + side * (1.1 - 0.35 * t), 0.15 + 0.25 * t, side * 0.18);
            addCuppedLeaflet(b, 0, rPts[i], q, pLen, pWid, pLen * 0.06);
          }
        }
      }
    } else if (kind === 'groundcover') {
      // Low spreading carpet of overlapping cupped leaf rosettes hugging y = 0..height.
      const baseLeaves = detail === 'low' ? 12 : detail === 'high' ? 32 : 20;
      const maxLeaves = maxTriangles !== null ? Math.max(4, Math.floor(maxTriangles / 8)) : baseLeaves;
      const leaves = Math.min(baseLeaves, maxLeaves);
      if (maxTriangles !== null && leaves < baseLeaves) clampedByBudget = true;

      for (let i = 0; i < leaves; i++) {
        const frac = (i + 0.5) / leaves;
        const r = spread * 0.42 * Math.sqrt(frac);
        const az = i * 2.399963229728653 + (rng() - 0.5) * 0.4;
        const ox = Math.cos(az) * r;
        const oz = Math.sin(az) * r;
        const oy = height * (0.15 + 0.65 * (1 - frac * 0.55) * rng());
        const q = qFromEulerYXZ(az + (rng() - 0.5) * 0.8, -0.25 + rng() * 0.35, (rng() - 0.5) * 0.3);
        const len = spread * (0.24 + 0.16 * rng());
        const wid = len * (0.68 + 0.22 * rng());
        addCuppedLeaflet(b, 0, [ox, oy, oz], q, len, wid, len * 0.08);
      }
    } else {
      // 'shrub': woody central stems (group 1) + mounding layered dome of foliage leaflets (group 0).
      const baseLeaves = detail === 'low' ? 18 : detail === 'high' ? 48 : 30;
      const stemTris = 4 * 16;
      const maxLeaves =
        maxTriangles !== null ? Math.max(6, Math.floor((maxTriangles - stemTris) / 8)) : baseLeaves;
      const leaves = Math.min(baseLeaves, maxLeaves);
      if (maxTriangles !== null && leaves < baseLeaves) clampedByBudget = true;

      // Short interior woody stems (group 1)
      const stems = detail === 'low' ? 3 : 4;
      for (let s = 0; s < stems; s++) {
        const az = (s / stems) * TAU + rng() * 0.5;
        const sLen = height * (0.45 + 0.18 * rng());
        const sRad = spread * 0.18;
        addSplineTube(
          b,
          1,
          [
            [0, 0, 0],
            [Math.cos(az) * sRad * 0.5, sLen * 0.5, Math.sin(az) * sRad * 0.5],
            [Math.cos(az) * sRad, sLen, Math.sin(az) * sRad],
          ],
          clamp(spread * 0.025, 0.008, 0.03),
          clamp(spread * 0.01, 0.004, 0.015),
          4,
          2,
          {groundBottom: true},
        );
      }

      // Layered mounding foliage dome (group 0)
      for (let i = 0; i < leaves; i++) {
        const frac = (i + 0.5) / leaves;
        // Hemisphere distribution from base skirt up to crown
        const elev = lerp(0.08, Math.PI * 0.46, Math.pow(frac, 0.85));
        const az = i * 2.399963229728653 + (rng() - 0.5) * 0.45;
        const shell = 0.62 + 0.36 * rng();
        const rx = spread * 0.46 * Math.cos(elev) * shell;
        const ry = height * (0.14 + 0.78 * Math.sin(elev)) * (0.85 + 0.18 * rng());
        const ox = Math.cos(az) * rx;
        const oz = Math.sin(az) * rx;
        const q = qFromEulerYXZ(az + Math.PI * 0.5 + (rng() - 0.5) * 0.7, -elev * 0.55 + (rng() - 0.5) * 0.4, (rng() - 0.5) * 0.5);
        const len = Math.max(0.08, Math.min(spread, height) * (0.28 + 0.16 * rng()));
        const wid = len * (0.66 + 0.2 * rng());
        addCuppedLeaflet(b, 0, [ox, Math.max(0.02, ry), oz], q, len, wid, len * 0.1);
      }
    }

    return {builder: b, kind, height, spread, clampedByBudget};
  };

  class PlantGeometry extends BufferGeometry {
    constructor(options?: PlantOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt(
        'THREE.Landscape.PlantGeometry',
        opts,
        PLANT_KEYS,
        {kind: PLANT_ENUM, detail: DETAIL_ENUM},
        this,
      );
      const res = buildPlantBuilder(opts);
      res.builder.applyTo(this);
      this.userData = {
        frames: {
          base: {position: [0, 0, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          top: {position: [0, res.height, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        },
        asset: {id: 'plant/' + res.kind, fit: 'contain', anchor: 'bottom'},
      };
      if (res.clampedByBudget) {
        kd(this, 'THREE.Landscape.PlantGeometry', 'Plant detail was scaled down to satisfy maxTriangles budget.');
      }
    }
  }

  // Point-in-polygon (ray casting in XZ plane).
  const pointInPolygonXZ = (x: number, z: number, poly: Array<[number, number]>): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0];
      const zi = poly[i][1];
      const xj = poly[j][0];
      const zj = poly[j][1];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };

  const defaultPlantPalette = (kind: PlantKind): {tones: [number, number, number]; stem: number} => {
    switch (kind) {
      case 'grass':
        return {tones: [0x70984c, 0x8cb660, 0xacd27c], stem: 0x7a694c};
      case 'fern':
        return {tones: [0x508e48, 0x6aac5c, 0x88c876], stem: 0x5c4d3a};
      case 'groundcover':
        return {tones: [0x5a9046, 0x74ae5a, 0x92ca72], stem: 0x6d5844};
      case 'shrub':
      default:
        return {tones: [0x548842, 0x6ea654, 0x8cc26c], stem: 0x6d5844};
    }
  };

  // tslint:disable-next-line:no-any
  const createPlantPatch = (options?: PlantPatchOptions, materials?: PlantPatchMaterials | any): any =>
    vGrp('THREE.Landscape.createPlantPatch', options ?? {}, PATCH_KEYS, {kind: PLANT_ENUM, detail: DETAIL_ENUM}, () => {
      const opts = options && typeof options === 'object' ? options : {};
      const res = buildPlantBuilder(opts);
      const seed = Math.floor(num(opts.seed, 1));
      const rng = createRng(seed * 9173 + 53);

      const defDensity: Record<PlantKind, number> = {shrub: 1.4, grass: 3.2, fern: 2.2, groundcover: 4.5};
      const radius = clamp(num(opts.radius, 1.5), 0.15, 50);
      const density = clamp(num(opts.density, defDensity[res.kind]), 0.05, 50);
      const minSpacing = clamp(num(opts.minSpacing, res.spread * 0.52), 0.03, 10);
      const scaleLo = Array.isArray(opts.scaleRange) ? clamp(num(opts.scaleRange[0], 0.78), 0.2, 4) : 0.78;
      const scaleHi = Array.isArray(opts.scaleRange) ? clamp(num(opts.scaleRange[1], 1.22), scaleLo, 5) : 1.22;
      const elevFn = typeof opts.elevationFn === 'function' ? opts.elevationFn : null;

      // Parse polygon if supplied
      let polyXZ: Array<[number, number]> | null = null;
      let polyYAvg = 0;
      let minX = -radius;
      let maxX = radius;
      let minZ = -radius;
      let maxZ = radius;
      let area = Math.PI * radius * radius;
      if (Array.isArray(opts.polygon) && opts.polygon.length >= 3) {
        const raw = opts.polygon.slice(0, MAX_POINTS);
        const parsedPoly: Array<[number, number]> = [];
        let pMinX = Infinity;
        let pMaxX = -Infinity;
        let pMinZ = Infinity;
        let pMaxZ = -Infinity;
        let ySum = 0;
        for (let i = 0; i < raw.length; i++) {
          const pt = raw[i];
          if (!Array.isArray(pt) || pt.length < 2) continue;
          const px = num(pt[0], 0);
          const py = pt.length >= 3 ? num(pt[1], 0) : 0;
          const pz = pt.length >= 3 ? num(pt[2], 0) : num(pt[1], 0);
          parsedPoly.push([px, pz]);
          ySum += py;
          if (px < pMinX) pMinX = px;
          if (px > pMaxX) pMaxX = px;
          if (pz < pMinZ) pMinZ = pz;
          if (pz > pMaxZ) pMaxZ = pz;
        }
        if (parsedPoly.length >= 3) {
          polyXZ = parsedPoly;
          minX = pMinX;
          maxX = pMaxX;
          minZ = pMinZ;
          maxZ = pMaxZ;
          polyYAvg = ySum / parsedPoly.length;
          // Shoelace area
          let a2 = 0;
          for (let i = 0; i < polyXZ.length; i++) {
            const j = (i + 1) % polyXZ.length;
            a2 += polyXZ[i][0] * polyXZ[j][1] - polyXZ[j][0] * polyXZ[i][1];
          }
          area = Math.max(0.1, Math.abs(a2) * 0.5);
        }
      }

      const targetCount =
        opts.count != null
          ? clamp(Math.floor(num(opts.count, 12)), 1, MAX_INST)
          : clamp(Math.round(area * density), 1, MAX_INST);

      // Deterministic Poisson-disc rejection sampling
      const placements: Array<{x: number; y: number; z: number; yaw: number; tiltX: number; tiltZ: number; scale: number; tone: 0 | 1 | 2}> = [];
      const minDistSq = minSpacing * minSpacing;
      const maxAttempts = Math.min(targetCount * 18, 12000);
      for (let att = 0; att < maxAttempts && placements.length < targetCount; att++) {
        let px: number;
        let pz: number;
        if (polyXZ) {
          px = lerp(minX, maxX, rng());
          pz = lerp(minZ, maxZ, rng());
          if (!pointInPolygonXZ(px, pz, polyXZ)) continue;
        } else {
          const r = radius * Math.sqrt(rng());
          const a = rng() * TAU;
          px = Math.cos(a) * r;
          pz = Math.sin(a) * r;
        }
        let ok = true;
        for (let i = 0; i < placements.length; i++) {
          const dx = placements[i].x - px;
          const dz = placements[i].z - pz;
          if (dx * dx + dz * dz < minDistSq) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const py = elevFn ? num(elevFn(px, pz), polyYAvg) : polyYAvg;
        const sc = lerp(scaleLo, scaleHi, rng());
        const toneIdx = Math.min(2, Math.floor(rng() * 3)) as 0 | 1 | 2;
        placements.push({
          x: px,
          y: py,
          z: pz,
          yaw: rng() * TAU,
          tiltX: (rng() - 0.5) * 0.14,
          tiltZ: (rng() - 0.5) * 0.14,
          scale: sc,
          tone: toneIdx,
        });
      }
      // Guarantee at least 1 plant at centroid if polygon/radius was very tight vs minSpacing
      if (placements.length === 0) {
        const cx = (minX + maxX) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        const cy = elevFn ? num(elevFn(cx, cz), polyYAvg) : polyYAvg;
        placements.push({x: cx, y: cy, z: cz, yaw: rng() * TAU, tiltX: 0, tiltZ: 0, scale: 1, tone: 1});
      }

      const protoGeom = new BufferGeometry();
      res.builder.applyTo(protoGeom);
      const pal = defaultPlantPalette(res.kind);

      const userFol =
        materials && typeof materials === 'object' && ('foliage' in materials || 'stem' in materials)
          ? (materials as PlantPatchMaterials).foliage
          : materials;
      const userStem =
        materials && typeof materials === 'object' && 'stem' in materials
          ? (materials as PlantPatchMaterials).stem
          : undefined;
      const stemMat = userStem ?? new MeshStandardMaterial({color: pal.stem, roughness: 0.9, metalness: 0.0});

      const buckets: Array<typeof placements> = [[], [], []];
      for (let i = 0; i < placements.length; i++) buckets[placements[i].tone].push(placements[i]);

      const grp = new Group();
      grp.name = 'PlantPatch_' + res.kind;
      const toneNames = ['PatchDark', 'PatchMid', 'PatchBright'];
      const m4 = typeof Matrix4 === 'function' ? new Matrix4() : null;
      const posV = typeof Vector3 === 'function' ? new Vector3() : null;
      const sclV = typeof Vector3 === 'function' ? new Vector3() : null;
      const qObj = typeof Quaternion === 'function' ? new Quaternion() : null;

      for (let t = 0; t < 3; t++) {
        const list = buckets[t];
        if (list.length === 0) continue;
        const fMat =
          Array.isArray(userFol) && userFol.length > 0
            ? userFol[Math.min(t, userFol.length - 1)]
            : !Array.isArray(userFol) && userFol
              ? userFol
              : new MeshStandardMaterial({color: pal.tones[t], roughness: 0.8, metalness: 0.0});
        const meshMat = res.kind === 'shrub' ? [fMat, stemMat] : fMat;
        if (typeof InstancedMesh === 'function' && m4 && posV && sclV && qObj) {
          const instMesh = new InstancedMesh(protoGeom, meshMat, list.length);
          instMesh.name = toneNames[t];
          for (let i = 0; i < list.length; i++) {
            const p = list[i];
            const q = qFromEulerYXZ(p.yaw, p.tiltX, p.tiltZ);
            posV.set(p.x, p.y, p.z);
            qObj.set(q[0], q[1], q[2], q[3]);
            sclV.set(p.scale, p.scale, p.scale);
            m4.compose(posV, qObj, sclV);
            instMesh.setMatrixAt(i, m4);
          }
          if (instMesh.instanceMatrix) instMesh.instanceMatrix.needsUpdate = true;
          grp.add(instMesh);
        } else {
          for (let i = 0; i < list.length; i++) {
            const p = list[i];
            const m = new Mesh(protoGeom, meshMat);
            m.position.set(p.x, p.y, p.z);
            m.rotation.set(p.tiltX, p.yaw, p.tiltZ);
            m.scale.set(p.scale, p.scale, p.scale);
            grp.add(m);
          }
        }
      }

      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const baseY = elevFn ? num(elevFn(cx, cz), polyYAvg) : polyYAvg;
      grp.userData = {
        frames: {
          base: {position: [cx, baseY, cz], normal: [0, 1, 0], up: [0, 0, 1]},
          top: {position: [cx, baseY + res.height, cz], normal: [0, 1, 0], up: [0, 0, 1]},
        },
        asset: {id: 'plant/' + res.kind, fit: 'contain', anchor: 'bottom'},
      };
      if (res.clampedByBudget) {
        kd(grp, 'THREE.Landscape.createPlantPatch', 'Plant detail was scaled down to satisfy maxTriangles budget.', true);
      }
      return grp;
    });

  // =========================================================================
  // 3. TerrainGeometry
  // =========================================================================
  class TerrainGeometry extends BufferGeometry {
    constructor(options?: TerrainOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Landscape.TerrainGeometry', opts, TERRAIN_KEYS, {detail: DETAIL_ENUM}, this);

    const detail = detailVal(opts.detail);
    const width = clamp(num(opts.width, 20), 0.5, 500);
    const depth = clamp(num(opts.depth, 20), 0.5, 500);
    const defSegs = detail === 'low' ? 12 : detail === 'high' ? 48 : 24;
    let segX = clamp(Math.floor(num(opts.segmentsX, defSegs)), 1, MAX_SEGS);
    let segZ = clamp(Math.floor(num(opts.segmentsZ, defSegs)), 1, MAX_SEGS);
    const skirtDepth = clamp(num(opts.skirtDepth, 0.6), 0, 50);
    const uvScale = clamp(num(opts.uvScale, 2.0), 0.05, 100);
    const maxTriangles =
      typeof opts.maxTriangles === 'number' && Number.isFinite(opts.maxTriangles)
        ? clamp(Math.floor(opts.maxTriangles), 8, MAX_TRIS)
        : null;

    let clampedByBudget = false;
    if (maxTriangles !== null) {
      const estTris = () => 2 * segX * segZ + (skirtDepth > 0 ? 4 * (segX + segZ) + 2 : 0);
      while (estTris() > maxTriangles && (segX > 1 || segZ > 1)) {
        if (segX >= segZ && segX > 1) segX = Math.max(1, Math.floor(segX * 0.8));
        else if (segZ > 1) segZ = Math.max(1, Math.floor(segZ * 0.8));
        else break;
        clampedByBudget = true;
      }
    }

    // Prepare height sources
    let heightGrid2D: number[][] | null = null;
    if (Array.isArray(opts.heights) && opts.heights.length > 0) {
      if (opts.heights.some((row) => Array.isArray(row))) {
        const rows2D: number[][] = [];
        for (let r = 0; r < opts.heights.length; r++) {
          const row = opts.heights[r];
          if (Array.isArray(row) && row.length > 0) {
            rows2D.push(row.map((v) => num(v, 0)));
          }
        }
        if (rows2D.length > 0) heightGrid2D = rows2D;
      } else {
        const flat = opts.heights as ReadonlyArray<number>;
        const expectCols = segX + 1;
        const expectRows = segZ + 1;
        if (flat.length === expectCols * expectRows) {
          heightGrid2D = [];
          for (let r = 0; r < expectRows; r++) {
            const row: number[] = [];
            for (let c = 0; c < expectCols; c++) row.push(num(flat[r * expectCols + c], 0));
            heightGrid2D.push(row);
          }
        } else {
          const side = Math.max(2, Math.round(Math.sqrt(flat.length)));
          heightGrid2D = [];
          for (let r = 0; r < side; r++) {
            const row: number[] = [];
            for (let c = 0; c < side; c++) {
              row.push(num(flat[Math.min(flat.length - 1, r * side + c)], 0));
            }
            heightGrid2D.push(row);
          }
        }
      }
    }

    const gradePts: V3[] | null = (() => {
      if (!Array.isArray(opts.gradePoints) || opts.gradePoints.length === 0) return null;
      const out: V3[] = [];
      const lim = Math.min(opts.gradePoints.length, MAX_POINTS);
      for (let i = 0; i < lim; i++) {
        const p = opts.gradePoints[i];
        if (!Array.isArray(p) || p.length < 3) continue;
        out.push([num(p[0], 0), num(p[1], 0), num(p[2], 0)]);
      }
      return out.length > 0 ? out : null;
    })();
    const elevFn = typeof opts.elevationFn === 'function' ? opts.elevationFn : null;

    const sampleHeights = (u: number, v: number): number => {
      if (!heightGrid2D || heightGrid2D.length === 0) return 0;
      const rows = heightGrid2D.length;
      const cols = Math.max(1, heightGrid2D[0].length);
      const fy = clamp(v, 0, 1) * (rows - 1);
      const fx = clamp(u, 0, 1) * (cols - 1);
      const r0 = Math.floor(fy);
      const r1 = Math.min(rows - 1, r0 + 1);
      const c0 = Math.floor(fx);
      const c1 = Math.min(cols - 1, c0 + 1);
      const tr = fy - r0;
      const tc = fx - c0;
      const v00 = heightGrid2D[r0][Math.min(c0, heightGrid2D[r0].length - 1)] ?? 0;
      const v10 = heightGrid2D[r0][Math.min(c1, heightGrid2D[r0].length - 1)] ?? v00;
      const v01 = heightGrid2D[r1][Math.min(c0, heightGrid2D[r1].length - 1)] ?? v00;
      const v11 = heightGrid2D[r1][Math.min(c1, heightGrid2D[r1].length - 1)] ?? v01;
      return lerp(lerp(v00, v10, tc), lerp(v01, v11, tc), tr);
    };

    const sampleGradePoints = (x: number, z: number): number => {
      if (!gradePts || gradePts.length === 0) return 0;
      if (gradePts.length === 1) return gradePts[0][1];
      let wSum = 0;
      let ySum = 0;
      for (let i = 0; i < gradePts.length; i++) {
        const dx = x - gradePts[i][0];
        const dz = z - gradePts[i][2];
        const d2 = dx * dx + dz * dz;
        if (d2 < 1e-8) return gradePts[i][1];
        const w = 1 / (d2 + 0.04);
        wSum += w;
        ySum += w * gradePts[i][1];
      }
      return ySum / wSum;
    };

    const evalY = (ix: number, iz: number, x: number, z: number): number => {
      let y = 0;
      if (heightGrid2D) {
        y = sampleHeights(ix / segX, iz / segZ);
      } else if (gradePts) {
        y = sampleGradePoints(x, z);
      }
      if (elevFn) {
        y += num(elevFn(x, z), 0);
      }
      return y;
    };

    const cols = segX + 1;
    const rows = segZ + 1;
    const gridY: number[] = new Array(cols * rows);
    const gridX: number[] = new Array(cols);
    const gridZ: number[] = new Array(rows);
    for (let ix = 0; ix < cols; ix++) gridX[ix] = -width * 0.5 + (ix / segX) * width;
    for (let iz = 0; iz < rows; iz++) gridZ[iz] = -depth * 0.5 + (iz / segZ) * depth;

    let minY = Infinity;
    let maxY = -Infinity;
    for (let iz = 0; iz < rows; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        const y = evalY(ix, iz, gridX[ix], gridZ[iz]);
        gridY[iz * cols + ix] = y;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    const b = createBuilder(skirtDepth > 0 ? 2 : 1);
    const topBk = b.getBucket(0);
    const dxStep = width / segX;
    const dzStep = depth / segZ;

    // Top terrain surface with finite-difference smooth outward +Y normals
    for (let iz = 0; iz < rows; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        const x = gridX[ix];
        const z = gridZ[iz];
        const y = gridY[iz * cols + ix];
        const yL = gridY[iz * cols + Math.max(0, ix - 1)];
        const yR = gridY[iz * cols + Math.min(segX, ix + 1)];
        const yU = gridY[Math.max(0, iz - 1) * cols + ix];
        const yD = gridY[Math.min(segZ, iz + 1) * cols + ix];
        const sx = (ix === 0 || ix === segX ? 1 : 2) * dxStep;
        const sz = (iz === 0 || iz === segZ ? 1 : 2) * dzStep;
        const dydx = (yR - yL) / sx;
        const dydz = (yD - yU) / sz;
        const n = v3Norm([-dydx, 1, -dydz], [0, 1, 0]);
        b.pushVert(topBk, [x, y, z], n, (x + width * 0.5) / uvScale, (z + depth * 0.5) / uvScale);
      }
    }
    for (let iz = 0; iz < segZ; iz++) {
      for (let ix = 0; ix < segX; ix++) {
        const a = iz * cols + ix;
        const b1 = a + 1;
        const c = (iz + 1) * cols + ix;
        const d = c + 1;
        // Outward +Y winding: (a, c, d), (a, d, b1)
        topBk.idx.push(a, c, d, a, d, b1);
      }
    }

    // Perimeter earth skirt + bottom cap (group 1)
    if (skirtDepth > 0) {
      const botY = minY - skirtDepth;
      // Front edge (+Z, iz = segZ, x from -w/2 to +w/2)
      for (let ix = 0; ix < segX; ix++) {
        const x0 = gridX[ix];
        const x1 = gridX[ix + 1];
        const z = gridZ[segZ];
        const y0 = gridY[segZ * cols + ix];
        const y1 = gridY[segZ * cols + ix + 1];
        b.addQuad(1, [x0, botY, z], [x1, botY, z], [x1, y1, z], [x0, y0, z], [x0 / uvScale, 0], [x1 / uvScale, 0], [x1 / uvScale, (y1 - botY) / uvScale], [x0 / uvScale, (y0 - botY) / uvScale]);
      }
      // Back edge (-Z, iz = 0, x from +w/2 to -w/2)
      for (let ix = segX; ix > 0; ix--) {
        const x0 = gridX[ix];
        const x1 = gridX[ix - 1];
        const z = gridZ[0];
        const y0 = gridY[ix];
        const y1 = gridY[ix - 1];
        b.addQuad(1, [x0, botY, z], [x1, botY, z], [x1, y1, z], [x0, y0, z], [x0 / uvScale, 0], [x1 / uvScale, 0], [x1 / uvScale, (y1 - botY) / uvScale], [x0 / uvScale, (y0 - botY) / uvScale]);
      }
      // Right edge (+X, ix = segX, z from +d/2 to -d/2)
      for (let iz = segZ; iz > 0; iz--) {
        const x = gridX[segX];
        const z0 = gridZ[iz];
        const z1 = gridZ[iz - 1];
        const y0 = gridY[iz * cols + segX];
        const y1 = gridY[(iz - 1) * cols + segX];
        b.addQuad(1, [x, botY, z0], [x, botY, z1], [x, y1, z1], [x, y0, z0], [z0 / uvScale, 0], [z1 / uvScale, 0], [z1 / uvScale, (y1 - botY) / uvScale], [z0 / uvScale, (y0 - botY) / uvScale]);
      }
      // Left edge (-X, ix = 0, z from -d/2 to +d/2)
      for (let iz = 0; iz < segZ; iz++) {
        const x = gridX[0];
        const z0 = gridZ[iz];
        const z1 = gridZ[iz + 1];
        const y0 = gridY[iz * cols];
        const y1 = gridY[(iz + 1) * cols];
        b.addQuad(1, [x, botY, z0], [x, botY, z1], [x, y1, z1], [x, y0, z0], [z0 / uvScale, 0], [z1 / uvScale, 0], [z1 / uvScale, (y1 - botY) / uvScale], [z0 / uvScale, (y0 - botY) / uvScale]);
      }
      // Bottom closure (-Y normal)
      b.addQuad(
        1,
        [-width * 0.5, botY, -depth * 0.5],
        [width * 0.5, botY, -depth * 0.5],
        [width * 0.5, botY, depth * 0.5],
        [-width * 0.5, botY, depth * 0.5],
        [0, 0],
        [width / uvScale, 0],
        [width / uvScale, depth / uvScale],
        [0, depth / uvScale],
      );
    }

    b.applyTo(this);
    const centerY = evalY(segX * 0.5, segZ * 0.5, 0, 0);
    this.userData = {
      xr: {navigable: 'walkable'},
      frames: {
        base: {position: [0, centerY, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        minCorner: {position: [-width * 0.5, gridY[0], -depth * 0.5], normal: [0, 1, 0], up: [0, 0, 1]},
        maxCorner: {position: [width * 0.5, gridY[rows * cols - 1], depth * 0.5], normal: [0, 1, 0], up: [0, 0, 1]},
      },
      elevationRange: [minY, maxY],
    };
    if (clampedByBudget) {
      kd(this, 'THREE.Landscape.TerrainGeometry', 'Terrain grid segments were reduced to satisfy maxTriangles budget.');
    }
    }
  }

  // Shared polyline parser & clamped-miter helper for RetainingWall / Path / Fence.
  const parsePolyline = (
    raw: ReadonlyArray<readonly [number, number] | readonly [number, number, number]> | undefined,
    fallback: V3[],
  ): V3[] => {
    if (!Array.isArray(raw) || raw.length < 2) return fallback.map((p) => [p[0], p[1], p[2]]);
    const out: V3[] = [];
    const lim = Math.min(raw.length, MAX_POINTS);
    for (let i = 0; i < lim; i++) {
      const pt = raw[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const x = num(pt[0], 0);
      const y = pt.length >= 3 ? num(pt[1], 0) : 0;
      const z = pt.length >= 3 ? num(pt[2], 0) : num(pt[1], 0);
      if (out.length > 0) {
        const prev = out[out.length - 1];
        if (Math.hypot(x - prev[0], z - prev[2]) < 1e-4) continue;
      }
      out.push([x, y, z]);
    }
    return out.length >= 2 ? out : fallback.map((p) => [p[0], p[1], p[2]]);
  };

  // Compute clamped XZ miter offset vectors (unit-scaled so multiplying by halfW yields offset)
  // pointing to the RIGHT (+right = cross(tangent, +Y)) of the polyline.
  const computePolylineMiters = (pts: V3[]): {rights: Array<[number, number]>; arcLens: number[]} => {
    const n = pts.length;
    const segRights: Array<[number, number]> = [];
    const arcLens: number[] = [0];
    for (let i = 0; i < n - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dz = pts[i + 1][2] - pts[i][2];
      const len = Math.max(1e-6, Math.hypot(dx, dz));
      arcLens.push(arcLens[i] + Math.hypot(dx, pts[i + 1][1] - pts[i][1], dz));
      // tangent = (dx, 0, dz)/len; right = tangent × (0,1,0) = (-dz, 0, dx)/len
      segRights.push([-dz / len, dx / len]);
    }
    const rights: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
      if (i === 0) {
        rights.push(segRights[0]);
      } else if (i === n - 1) {
        rights.push(segRights[n - 2]);
      } else {
        const r0 = segRights[i - 1];
        const r1 = segRights[i];
        const mx = r0[0] + r1[0];
        const mz = r0[1] + r1[1];
        const ml = Math.hypot(mx, mz);
        if (ml < 1e-4) {
          rights.push(r1);
        } else {
          const ux = mx / ml;
          const uz = mz / ml;
          const denom = Math.max(0.45, ux * r1[0] + uz * r1[1]);
          const miterScale = Math.min(2.2, 1 / denom);
          rights.push([ux * miterScale, uz * miterScale]);
        }
      }
    }
    return {rights, arcLens};
  };

  // Helper: emit a closed extruded ribbon along polyline pts with left/right offsets and bottom/top Y per vertex.
  const addClosedRibbon = (
    b: MeshBuilder,
    matIdx: number,
    pts: V3[],
    rights: Array<[number, number]>,
    arcLens: number[],
    halfWidths: number[],
    yBots: number[],
    yTops: number[],
    uvScale: number,
    lateralShift = 0,
    crownLift = 0,
  ) => {
    const n = pts.length;
    const pBL: V3[] = [];
    const pBR: V3[] = [];
    const pTL: V3[] = [];
    const pTR: V3[] = [];
    const pTC: V3[] = [];
    for (let i = 0; i < n; i++) {
      const rx = rights[i][0];
      const rz = rights[i][1];
      const hw = halfWidths[i];
      const cx = pts[i][0] + rx * lateralShift;
      const cz = pts[i][2] + rz * lateralShift;
      pBL.push([cx - rx * hw, yBots[i], cz - rz * hw]);
      pBR.push([cx + rx * hw, yBots[i], cz + rz * hw]);
      pTL.push([cx - rx * hw, yTops[i], cz - rz * hw]);
      pTR.push([cx + rx * hw, yTops[i], cz + rz * hw]);
      if (crownLift > 1e-5) {
        pTC.push([cx, yTops[i] + crownLift, cz]);
      }
    }

    for (let i = 0; i < n - 1; i++) {
      const u0 = arcLens[i] / uvScale;
      const u1 = arcLens[i + 1] / uvScale;
      const w0 = (2 * halfWidths[i]) / uvScale;
      const w1 = (2 * halfWidths[i + 1]) / uvScale;
      const h0 = (yTops[i] - yBots[i]) / uvScale;
      const h1 = (yTops[i + 1] - yBots[i + 1]) / uvScale;

      // Top face(s) (+Y outward): tangent = i -> i+1, right = L -> R; right × tangent = (T×Y)×T = +Y!
      // So (TL[i], TR[i], TR[i+1], TL[i+1]) has (TR-TL) × (TR1-TL) = right × tangent = +Y!
      if (crownLift > 1e-5) {
        b.addQuad(matIdx, pTL[i], pTC[i], pTC[i + 1], pTL[i + 1], [0, u0], [w0 * 0.5, u0], [w1 * 0.5, u1], [0, u1]);
        b.addQuad(matIdx, pTC[i], pTR[i], pTR[i + 1], pTC[i + 1], [w0 * 0.5, u0], [w0, u0], [w1, u1], [w1 * 0.5, u1]);
      } else {
        b.addQuad(matIdx, pTL[i], pTR[i], pTR[i + 1], pTL[i + 1], [0, u0], [w0, u0], [w1, u1], [0, u1]);
      }
      // Bottom face (-Y outward)
      b.addQuad(matIdx, pBR[i], pBL[i], pBL[i + 1], pBR[i + 1], [0, u0], [w0, u0], [w1, u1], [0, u1]);
      // Right side (+right outward): (BR[i], BR[i+1], TR[i+1], TR[i]) -> tangent × +Y = +right!
      b.addQuad(matIdx, pBR[i], pBR[i + 1], pTR[i + 1], pTR[i], [u0, 0], [u1, 0], [u1, h1], [u0, h0]);
      // Left side (-right outward): (BL[i+1], BL[i], TL[i], TL[i+1]) -> (-tangent) × +Y = -right!
      b.addQuad(matIdx, pBL[i + 1], pBL[i], pTL[i], pTL[i + 1], [u1, 0], [u0, 0], [u0, h0], [u1, h1]);
    }

    // Start cap (-tangent outward): (BL[0], BR[0], TR[0], TL[0]) -> right × +Y = (T×Y)×Y = -T!
    const hStart = (yTops[0] - yBots[0]) / uvScale;
    const wStart = (2 * halfWidths[0]) / uvScale;
    if (crownLift > 1e-5) {
      b.addQuad(matIdx, pBL[0], pBR[0], pTR[0], pTL[0], [0, 0], [wStart, 0], [wStart, hStart], [0, hStart]);
      b.addTri(matIdx, pTL[0], pTR[0], pTC[0], [0, hStart], [wStart, hStart], [wStart * 0.5, hStart + crownLift / uvScale]);
    } else {
      b.addQuad(matIdx, pBL[0], pBR[0], pTR[0], pTL[0], [0, 0], [wStart, 0], [wStart, hStart], [0, hStart]);
    }

    // End cap (+tangent outward): (BR[last], BL[last], TL[last], TR[last]) -> (-right) × +Y = +T!
    const last = n - 1;
    const hEnd = (yTops[last] - yBots[last]) / uvScale;
    const wEnd = (2 * halfWidths[last]) / uvScale;
    if (crownLift > 1e-5) {
      b.addQuad(matIdx, pBR[last], pBL[last], pTL[last], pTR[last], [0, 0], [wEnd, 0], [wEnd, hEnd], [0, hEnd]);
      b.addTri(matIdx, pTR[last], pTL[last], pTC[last], [0, hEnd], [wEnd, hEnd], [wEnd * 0.5, hEnd + crownLift / uvScale]);
    } else {
      b.addQuad(matIdx, pBR[last], pBL[last], pTL[last], pTR[last], [0, 0], [wEnd, 0], [wEnd, hEnd], [0, hEnd]);
    }
  };

  // =========================================================================
  // 4. RetainingWallGeometry
  // =========================================================================
  class RetainingWallGeometry extends BufferGeometry {
    constructor(options?: RetainingWallOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Landscape.RetainingWallGeometry', opts, WALL_KEYS, {detail: DETAIL_ENUM}, this);

    let pts = parsePolyline(opts.path, [[-3, 0, 0], [0, 0, 0.45], [3, 0, 0]]);
    const detail = detailVal(opts.detail);
    if (detail === 'high' && pts.length >= 3 && pts.length * 2 <= MAX_POINTS) {
      const sub: V3[] = [];
      const steps = (pts.length - 1) * 2;
      for (let i = 0; i <= steps; i++) sub.push(evalCatmullRom(pts, i / steps));
      pts = sub;
    }
    const thickness = clamp(num(opts.thickness, 0.3), 0.05, 3.0);
    const coping = opts.coping !== false;
    const copingHeight = clamp(num(opts.copingHeight, 0.07), 0.02, 0.5);
    const copingOverhang = clamp(num(opts.copingOverhang, 0.04), 0, 0.3);
    const footingDepth = clamp(num(opts.footingDepth, 0), 0, 3.0);
    const uvScale = clamp(num(opts.uvScale, 1.0), 0.05, 50);
    const maxTriangles =
      typeof opts.maxTriangles === 'number' && Number.isFinite(opts.maxTriangles)
        ? clamp(Math.floor(opts.maxTriangles), 12, MAX_TRIS)
        : null;

    // Resample polyline if maxTriangles is exceeded
    let clampedByBudget = false;
    const trisPerSeg = coping ? 16 : 8;
    if (maxTriangles !== null && (pts.length - 1) * trisPerSeg + (coping ? 8 : 4) > maxTriangles) {
      const maxSegs = Math.max(1, Math.floor((maxTriangles - (coping ? 8 : 4)) / trisPerSeg));
      const reduced: V3[] = [];
      for (let i = 0; i <= maxSegs; i++) {
        const idx = Math.round((i / maxSegs) * (pts.length - 1));
        reduced.push(pts[idx]);
      }
      pts = reduced;
      clampedByBudget = true;
    }

    const n = pts.length;
    const heights: number[] = [];
    for (let i = 0; i < n; i++) {
      let h = 1.0;
      if (Array.isArray(opts.height) && opts.height.length > 0) {
        const t = n > 1 ? (i / (n - 1)) * (opts.height.length - 1) : 0;
        const k0 = Math.floor(t);
        const k1 = Math.min(opts.height.length - 1, k0 + 1);
        h = lerp(num(opts.height[k0], 1.0), num(opts.height[k1], 1.0), t - k0);
      } else {
        h = num(opts.height, 1.0);
      }
      heights.push(clamp(h, 0.1, 12.0));
    }

    const {rights, arcLens} = computePolylineMiters(pts);
    const b = createBuilder(coping ? 2 : 1);
    const wallHalfW = pts.map(() => thickness * 0.5);
    const wallYBot = pts.map((p) => p[1] - footingDepth);
    const wallYTop = pts.map((p, i) => p[1] + (coping ? Math.max(0.05, heights[i] - copingHeight) : heights[i]));
    addClosedRibbon(b, 0, pts, rights, arcLens, wallHalfW, wallYBot, wallYTop, uvScale);

    if (coping) {
      const copHalfW = pts.map(() => thickness * 0.5 + copingOverhang);
      const copYTop = pts.map((p, i) => p[1] + heights[i]);
      addClosedRibbon(b, 1, pts, rights, arcLens, copHalfW, wallYTop, copYTop, uvScale);
    }

    b.applyTo(this);
    const midIdx = Math.floor(n / 2);
    this.userData = {
      frames: {
        base: {position: [pts[midIdx][0], pts[midIdx][1], pts[midIdx][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        start: {position: [pts[0][0], pts[0][1], pts[0][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        end: {position: [pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        top: {position: [pts[midIdx][0], pts[midIdx][1] + heights[midIdx], pts[midIdx][2]], normal: [0, 1, 0], up: [0, 0, 1]},
      },
    };
    if (clampedByBudget) {
      kd(this, 'THREE.Landscape.RetainingWallGeometry', 'Wall polyline was simplified to satisfy maxTriangles budget.');
    }
    }
  }

  // =========================================================================
  // 5. PathGeometry
  // =========================================================================
  class PathGeometry extends BufferGeometry {
    constructor(options?: PathOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Landscape.PathGeometry', opts, PATH_KEYS, {detail: DETAIL_ENUM}, this);

    let pts = parsePolyline(opts.path, [[0, 0, -4], [0.45, 0, 0], [0, 0, 4]]);
    const detail = detailVal(opts.detail);
    if (detail === 'high' && pts.length >= 3 && pts.length * 2 <= MAX_POINTS) {
      const sub: V3[] = [];
      const steps = (pts.length - 1) * 2;
      for (let i = 0; i <= steps; i++) sub.push(evalCatmullRom(pts, i / steps));
      pts = sub;
    }
    const thickness = clamp(num(opts.thickness, 0.08), 0.01, 1.0);
    const crown = clamp(num(opts.crown, 0), 0, 0.2);
    const curb = opts.curb === true;
    const curbWidth = clamp(num(opts.curbWidth, 0.12), 0.04, 0.5);
    const curbHeight = clamp(num(opts.curbHeight, 0.1), 0.02, 0.4);
    const uvScale = clamp(num(opts.uvScale, 1.0), 0.05, 50);
    const maxTriangles =
      typeof opts.maxTriangles === 'number' && Number.isFinite(opts.maxTriangles)
        ? clamp(Math.floor(opts.maxTriangles), 12, MAX_TRIS)
        : null;

    let clampedByBudget = false;
    const trisPerSeg = (crown > 1e-5 ? 10 : 8) + (curb ? 16 : 0);
    const capTris = (crown > 1e-5 ? 6 : 4) + (curb ? 8 : 0);
    if (maxTriangles !== null && (pts.length - 1) * trisPerSeg + capTris > maxTriangles) {
      const maxSegs = Math.max(1, Math.floor((maxTriangles - capTris) / trisPerSeg));
      const reduced: V3[] = [];
      for (let i = 0; i <= maxSegs; i++) {
        reduced.push(pts[Math.round((i / maxSegs) * (pts.length - 1))]);
      }
      pts = reduced;
      clampedByBudget = true;
    }

    const n = pts.length;
    const widths: number[] = [];
    for (let i = 0; i < n; i++) {
      let w = 1.5;
      if (Array.isArray(opts.width) && opts.width.length > 0) {
        const t = n > 1 ? (i / (n - 1)) * (opts.width.length - 1) : 0;
        const k0 = Math.floor(t);
        const k1 = Math.min(opts.width.length - 1, k0 + 1);
        w = lerp(num(opts.width[k0], 1.5), num(opts.width[k1], 1.5), t - k0);
      } else {
        w = num(opts.width, 1.5);
      }
      widths.push(clamp(w, 0.2, 20.0));
    }

    const {rights, arcLens} = computePolylineMiters(pts);
    const b = createBuilder(curb ? 2 : 1);
    const halfWidths = widths.map((w) => w * 0.5);
    const yBots = pts.map((p) => p[1]);
    const yTops = pts.map((p) => p[1] + thickness);
    addClosedRibbon(b, 0, pts, rights, arcLens, halfWidths, yBots, yTops, uvScale, 0, crown);

    if (curb) {
      const curbHalfW = pts.map(() => curbWidth * 0.5);
      const curbTops = pts.map((p) => p[1] + thickness + curbHeight);
      for (const side of [-1, 1]) {
        const shiftedPts: V3[] = pts.map((p, i) => [
          p[0] + rights[i][0] * side * (halfWidths[i] + curbWidth * 0.5),
          p[1],
          p[2] + rights[i][1] * side * (halfWidths[i] + curbWidth * 0.5),
        ]);
        addClosedRibbon(b, 1, shiftedPts, rights, arcLens, curbHalfW, yBots, curbTops, uvScale);
      }
    }

    b.applyTo(this);
    const midIdx = Math.floor(n / 2);
    this.userData = {
      xr: {navigable: 'walkable'},
      frames: {
        base: {position: [pts[midIdx][0], pts[midIdx][1], pts[midIdx][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        start: {position: [pts[0][0], pts[0][1] + thickness, pts[0][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        end: {position: [pts[n - 1][0], pts[n - 1][1] + thickness, pts[n - 1][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        top: {position: [pts[midIdx][0], pts[midIdx][1] + thickness + crown, pts[midIdx][2]], normal: [0, 1, 0], up: [0, 0, 1]},
      },
    };
    if (clampedByBudget) {
      kd(this, 'THREE.Landscape.PathGeometry', 'Path polyline was simplified to satisfy maxTriangles budget.');
    }
    }
  }

  // =========================================================================
  // 6. FenceGeometry
  // =========================================================================
  class FenceGeometry extends BufferGeometry {
    constructor(options?: FenceOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt(
        'THREE.Landscape.FenceGeometry',
        opts,
        FENCE_KEYS,
        {style: FENCE_STYLE_ENUM, gradeMode: FENCE_GRADE_ENUM, detail: DETAIL_ENUM},
        this,
      );

    const pts = parsePolyline(opts.path, [[-3, 0, 0], [3, 0, 0]]);
    const styleRaw = opts.style;
    const style: FenceStyle =
      styleRaw === 'board' || styleRaw === 'shiplap' || styleRaw === 'picket' ? styleRaw : 'board';
    const gradeMode: FenceGradeMode = opts.gradeMode === 'raked' ? 'raked' : 'stepped';
    const detail = detailVal(opts.detail);
    const height = clamp(num(opts.height, style === 'picket' ? 1.1 : 1.8), 0.4, 4.0);
    const postSpacing = clamp(num(opts.postSpacing, 2.4), 0.5, 5.0);
    const postSize = clamp(num(opts.postSize, 0.1), 0.04, 0.3);
    const defBW = style === 'picket' ? 0.09 : 0.14;
    const defGap = style === 'picket' ? 0.06 : style === 'shiplap' ? 0.012 : 0.006;
    const boardWidth = clamp(num(opts.boardWidth, defBW), 0.03, 0.4);
    const boardGap = clamp(num(opts.boardGap, defGap), 0, 0.3);
    const thickness = clamp(num(opts.thickness, 0.025), 0.008, 0.1);
    const topCap = opts.topCap !== undefined ? Boolean(opts.topCap) : style === 'shiplap';
    const maxTriangles =
      typeof opts.maxTriangles === 'number' && Number.isFinite(opts.maxTriangles)
        ? clamp(Math.floor(opts.maxTriangles), 48, MAX_TRIS)
        : null;

    // Subdivide each polyline segment into equal bays <= postSpacing
    interface Bay {
      a: V3;
      b: V3;
      horizLen: number;
      ax: V3; // horizontal unit along bay
      az: V3; // horizontal unit right normal
    }
    const postPoints: V3[] = [pts[0]];
    const bays: Bay[] = [];
    for (let s = 0; s < pts.length - 1; s++) {
      const p0 = pts[s];
      const p1 = pts[s + 1];
      const hLen = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
      if (hLen < 1e-4) continue;
      const nBays = Math.max(1, Math.min(64, Math.ceil(hLen / postSpacing)));
      const ax: V3 = [(p1[0] - p0[0]) / hLen, 0, (p1[2] - p0[2]) / hLen];
      const az: V3 = [-ax[2], 0, ax[0]];
      for (let k = 0; k < nBays; k++) {
        const t0 = k / nBays;
        const t1 = (k + 1) / nBays;
        const a: V3 = [lerp(p0[0], p1[0], t0), lerp(p0[1], p1[1], t0), lerp(p0[2], p1[2], t0)];
        const bPt: V3 = [lerp(p0[0], p1[0], t1), lerp(p0[1], p1[1], t1), lerp(p0[2], p1[2], t1)];
        bays.push({a, b: bPt, horizLen: hLen / nBays, ax, az});
        postPoints.push(bPt);
      }
    }

    const b = createBuilder(2); // 0 = boards/pickets, 1 = posts/rails/cap/skirt
    const halfP = postSize * 0.5;
    let clampedByBudget = false;
    let totalMembers = 0;

    // Helper: add a slanted/raked rectangular prism between two vertical segments (aY0..aY1) and (bY0..bY1)
    const addSlopedPanel = (
      matIdx: number,
      pA: V3,
      pB: V3,
      az: V3,
      aY0: number,
      aY1: number,
      bY0: number,
      bY1: number,
      halfT: number,
      latOff = 0,
    ) => {
      const fOff = latOff + halfT;
      const bOff = latOff - halfT;
      const af0: V3 = [pA[0] + az[0] * fOff, aY0, pA[2] + az[2] * fOff];
      const bf0: V3 = [pB[0] + az[0] * fOff, bY0, pB[2] + az[2] * fOff];
      const bf1: V3 = [pB[0] + az[0] * fOff, bY1, pB[2] + az[2] * fOff];
      const af1: V3 = [pA[0] + az[0] * fOff, aY1, pA[2] + az[2] * fOff];
      const ab0: V3 = [pA[0] + az[0] * bOff, aY0, pA[2] + az[2] * bOff];
      const bb0: V3 = [pB[0] + az[0] * bOff, bY0, pB[2] + az[2] * bOff];
      const bb1: V3 = [pB[0] + az[0] * bOff, bY1, pB[2] + az[2] * bOff];
      const ab1: V3 = [pA[0] + az[0] * bOff, aY1, pA[2] + az[2] * bOff];
      const len = Math.hypot(pB[0] - pA[0], pB[2] - pA[2]);
      const hAvg = ((aY1 - aY0) + (bY1 - bY0)) * 0.5;
      // Front (+az)
      b.addQuad(matIdx, af0, bf0, bf1, af1, [0, 0], [len, 0], [len, hAvg], [0, hAvg]);
      // Back (-az)
      b.addQuad(matIdx, bb0, ab0, ab1, bb1, [0, 0], [len, 0], [len, hAvg], [0, hAvg]);
      // Top (+Y)
      b.addQuad(matIdx, af1, bf1, bb1, ab1, [0, 0], [len, 0], [len, halfT * 2], [0, halfT * 2]);
      // Bottom (-Y)
      b.addQuad(matIdx, ab0, bb0, bf0, af0, [0, 0], [len, 0], [len, halfT * 2], [0, halfT * 2]);
      // Start end (-ax)
      b.addQuad(matIdx, ab0, af0, af1, ab1, [0, 0], [halfT * 2, 0], [halfT * 2, aY1 - aY0], [0, aY1 - aY0]);
      // End cap (+ax)
      b.addQuad(matIdx, bf0, bb0, bb1, bf1, [0, 0], [halfT * 2, 0], [halfT * 2, bY1 - bY0], [0, bY1 - bY0]);
    };

    // Determine whether individual boards fit in detail/budget
    const postsCount = Math.min(postPoints.length, MAX_BOARDS);
    const postTris = postsCount * 12;
    const estBoardCountPerBay =
      style === 'shiplap'
        ? Math.max(1, Math.floor(height / (boardWidth + boardGap)))
        : Math.max(1, Math.floor(postSpacing / (boardWidth + boardGap)));
    const estTotalBoards = estBoardCountPerBay * bays.length;
    const simplifyBoards =
      detail === 'low' ||
      (maxTriangles !== null && postTris + estTotalBoards * 14 > maxTriangles) ||
      estTotalBoards > MAX_BOARDS;
    if (maxTriangles !== null && postTris + estTotalBoards * 14 > maxTriangles) {
      clampedByBudget = true;
    }

    // 1. Posts (group 1)
    for (let i = 0; i < postsCount; i++) {
      const p = postPoints[i];
      // For stepped fences, post top covers the taller adjacent bay
      let topY = p[1] + height + 0.04;
      if (gradeMode === 'stepped') {
        if (i > 0) topY = Math.max(topY, Math.max(bays[i - 1].a[1], bays[i - 1].b[1]) + height + 0.04);
        if (i < bays.length) topY = Math.max(topY, Math.max(bays[i].a[1], bays[i].b[1]) + height + 0.04);
      }
      const bayRef = bays[Math.min(i, bays.length - 1)];
      const hPost = topY - p[1];
      b.addOrientedBox(
        1,
        [p[0], p[1] + hPost * 0.5, p[2]],
        bayRef.ax,
        [0, 1, 0],
        bayRef.az,
        halfP,
        hPost * 0.5,
        halfP,
        1,
      );
      totalMembers++;
    }

    // 2. Bays (boards/pickets in group 0, rails/skirt/cap in group 1)
    for (let bi = 0; bi < bays.length; bi++) {
      const bay = bays[bi];
      if (bay.horizLen <= postSize + 0.01) continue;
      const inset = Math.min(halfP, bay.horizLen * 0.45);
      const clearLen = Math.max(0.01, bay.horizLen - 2 * inset);
      const pA: V3 = [bay.a[0] + bay.ax[0] * inset, bay.a[1], bay.a[2] + bay.ax[2] * inset];
      const pB: V3 = [bay.b[0] - bay.ax[0] * inset, bay.b[1], bay.b[2] - bay.ax[2] * inset];

      const yLow = Math.min(bay.a[1], bay.b[1]);
      const yHigh = Math.max(bay.a[1], bay.b[1]);
      const aBase = gradeMode === 'stepped' ? yHigh : bay.a[1];
      const bBase = gradeMode === 'stepped' ? yHigh : bay.b[1];
      const aTop = aBase + height;
      const bTop = bBase + height;

      // Stepped grade-closing base skirt (group 1): clean closed triangular prism wedge (zero degenerate faces)
      if (gradeMode === 'stepped' && yHigh - yLow > 0.02) {
        const sHT = thickness * 0.65;
        const aIsLow = bay.a[1] < bay.b[1];
        const lowP = aIsLow ? pA : pB;
        const highP = aIsLow ? pB : pA;
        const fL0: V3 = [lowP[0] + bay.az[0] * sHT, yLow, lowP[2] + bay.az[2] * sHT];
        const fL1: V3 = [lowP[0] + bay.az[0] * sHT, yHigh, lowP[2] + bay.az[2] * sHT];
        const fH: V3 = [highP[0] + bay.az[0] * sHT, yHigh, highP[2] + bay.az[2] * sHT];
        const bL0: V3 = [lowP[0] - bay.az[0] * sHT, yLow, lowP[2] - bay.az[2] * sHT];
        const bL1: V3 = [lowP[0] - bay.az[0] * sHT, yHigh, lowP[2] - bay.az[2] * sHT];
        const bH: V3 = [highP[0] - bay.az[0] * sHT, yHigh, highP[2] - bay.az[2] * sHT];
        if (aIsLow) {
          b.addTri(1, fL0, fH, fL1);
          b.addTri(1, bH, bL0, bL1);
          b.addQuad(1, fL1, fH, bH, bL1);
          b.addQuad(1, bL0, bH, fH, fL0);
          b.addQuad(1, bL0, fL0, fL1, bL1);
        } else {
          b.addTri(1, fH, fL0, fL1);
          b.addTri(1, bL0, bH, bL1);
          b.addQuad(1, fH, fL1, bL1, bH);
          b.addQuad(1, bH, bL0, fL0, fH);
          b.addQuad(1, fL0, bL0, bL1, fL1);
        }
      }

      // Horizontal rails (group 1)
      const railH = 0.065;
      const railHalfT = Math.min(halfP * 0.65, 0.028);
      if (style === 'picket' || style === 'board') {
        const railFracs = style === 'picket' ? [0.22, 0.78] : [0.16, 0.5, 0.84];
        for (let r = 0; r < railFracs.length; r++) {
          const rf = railFracs[r];
          addSlopedPanel(
            1,
            pA,
            pB,
            bay.az,
            aBase + height * rf - railH * 0.5,
            aBase + height * rf + railH * 0.5,
            bBase + height * rf - railH * 0.5,
            bBase + height * rf + railH * 0.5,
            railHalfT,
            -thickness * 0.55,
          );
        }
      }

      // Top cap rail (group 1)
      if (topCap) {
        const capH = 0.04;
        addSlopedPanel(
          1,
          pA,
          pB,
          bay.az,
          aTop,
          aTop + capH,
          bTop,
          bTop + capH,
          halfP * 1.15,
        );
      }

      // Boards / planks / pickets (group 0)
      if (style === 'shiplap') {
        // Dark shadow backing panel (group 1)
        addSlopedPanel(1, pA, pB, bay.az, aBase, aTop, bBase, bTop, thickness * 0.25, -thickness * 0.3);
        const pitch = boardWidth + boardGap;
        const rows = simplifyBoards ? Math.max(2, Math.min(4, Math.floor(height / pitch))) : Math.max(1, Math.floor((height + boardGap) / pitch));
        const rowH = (height - (rows - 1) * boardGap) / rows;
        for (let r = 0; r < rows && totalMembers < MAX_BOARDS * 2; r++) {
          const yOff = r * (rowH + boardGap);
          addSlopedPanel(
            0,
            pA,
            pB,
            bay.az,
            aBase + yOff,
            aBase + yOff + rowH,
            bBase + yOff,
            bBase + yOff + rowH,
            thickness * 0.5,
            thickness * 0.2,
          );
          totalMembers++;
        }
      } else if (style === 'board') {
        if (simplifyBoards) {
          addSlopedPanel(0, pA, pB, bay.az, aBase, aTop, bBase, bTop, thickness * 0.5, thickness * 0.25);
        } else {
          const pitch = boardWidth + boardGap;
          const count = Math.max(1, Math.floor((clearLen + boardGap) / pitch));
          const actualW = (clearLen - (count - 1) * boardGap) / count;
          for (let k = 0; k < count && totalMembers < MAX_BOARDS * 2; k++) {
            const frac0 = (k * (actualW + boardGap)) / clearLen;
            const frac1 = (k * (actualW + boardGap) + actualW) / clearLen;
            const midFrac = (frac0 + frac1) * 0.5;
            const y0 = lerp(aBase, bBase, midFrac);
            const y1 = lerp(aTop, bTop, midFrac);
            const cx = lerp(pA[0], pB[0], midFrac) + bay.az[0] * (thickness * 0.25);
            const cz = lerp(pA[2], pB[2], midFrac) + bay.az[2] * (thickness * 0.25);
            b.addOrientedBox(
              0,
              [cx, (y0 + y1) * 0.5, cz],
              bay.ax,
              [0, 1, 0],
              bay.az,
              actualW * 0.5,
              (y1 - y0) * 0.5,
              thickness * 0.5,
              1,
            );
            totalMembers++;
          }
        }
      } else {
        // 'picket': spaced vertical pickets with subtle pointed tops
        const pitch = boardWidth + Math.max(boardGap, 0.02);
        const rawCount = Math.max(1, Math.floor((clearLen + boardGap) / pitch));
        const count = simplifyBoards ? Math.max(2, Math.min(rawCount, Math.max(2, Math.floor(rawCount * 0.55)))) : rawCount;
        const step = clearLen / count;
        const pW = Math.min(boardWidth, step * 0.72);
        const tipH = Math.min(pW * 0.65, height * 0.14);
        for (let k = 0; k < count && totalMembers < MAX_BOARDS * 2; k++) {
          const midFrac = (k + 0.5) / count;
          const y0 = lerp(aBase, bBase, midFrac) + 0.04;
          const y1 = lerp(aTop, bTop, midFrac);
          const bodyTop = Math.max(y0 + 0.05, y1 - tipH);
          const cx = lerp(pA[0], pB[0], midFrac) + bay.az[0] * (thickness * 0.25);
          const cz = lerp(pA[2], pB[2], midFrac) + bay.az[2] * (thickness * 0.25);
          b.addOrientedBox(
            0,
            [cx, (y0 + bodyTop) * 0.5, cz],
            bay.ax,
            [0, 1, 0],
            bay.az,
            pW * 0.5,
            (bodyTop - y0) * 0.5,
            thickness * 0.5,
            1,
          );
          // Pointed picket cap (prism with 2 front/back triangles + 2 bevel quads)
          const hw = pW * 0.5;
          const ht = thickness * 0.5;
          const lF: V3 = [cx - bay.ax[0] * hw + bay.az[0] * ht, bodyTop, cz - bay.ax[2] * hw + bay.az[2] * ht];
          const rF: V3 = [cx + bay.ax[0] * hw + bay.az[0] * ht, bodyTop, cz + bay.ax[2] * hw + bay.az[2] * ht];
          const tF: V3 = [cx + bay.az[0] * ht, y1, cz + bay.az[2] * ht];
          const lB: V3 = [cx - bay.ax[0] * hw - bay.az[0] * ht, bodyTop, cz - bay.ax[2] * hw - bay.az[2] * ht];
          const rB: V3 = [cx + bay.ax[0] * hw - bay.az[0] * ht, bodyTop, cz + bay.ax[2] * hw - bay.az[2] * ht];
          const tB: V3 = [cx - bay.az[0] * ht, y1, cz - bay.az[2] * ht];
          b.addTri(0, lF, rF, tF);
          b.addTri(0, rB, lB, tB);
          b.addQuad(0, lB, lF, tF, tB);
          b.addQuad(0, rF, rB, tB, tF);
          totalMembers++;
        }
      }
    }

    b.applyTo(this);
    const midIdx = Math.floor(pts.length / 2);
    this.userData = {
      frames: {
        base: {position: [pts[midIdx][0], pts[midIdx][1], pts[midIdx][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        start: {position: [pts[0][0], pts[0][1], pts[0][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        end: {position: [pts[pts.length - 1][0], pts[pts.length - 1][1], pts[pts.length - 1][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        top: {position: [pts[midIdx][0], pts[midIdx][1] + height, pts[midIdx][2]], normal: [0, 1, 0], up: [0, 0, 1]},
      },
    };
    if (clampedByBudget) {
      kd(this, 'THREE.Landscape.FenceGeometry', 'Fence board detail was simplified to satisfy maxTriangles budget.');
    }
    }
  }

  const Landscape = {
    MAX_LAND_POINTS: MAX_POINTS,
    MAX_LAND_SEGMENTS: MAX_SEGS,
    MAX_LAND_INSTANCES: MAX_INST,
    MAX_LAND_BOARDS: MAX_BOARDS,
    MAX_LAND_BRANCHES: MAX_BRANCHES,
    MAX_LAND_TRIANGLES: MAX_TRIS,
    TreeGeometry,
    createTree,
    PlantGeometry,
    createPlantPatch,
    TerrainGeometry,
    RetainingWallGeometry,
    PathGeometry,
    FenceGeometry,
  };

  for (const Ctor of [
    TreeGeometry,
    PlantGeometry,
    TerrainGeometry,
    RetainingWallGeometry,
    PathGeometry,
    FenceGeometry,
  ]) {
    try {
      Object.freeze(Ctor.prototype);
      Object.freeze(Ctor);
    } catch {
      // Ignore if host environment disallows freezing.
    }
  }
  try {
    Object.freeze(Landscape);
  } catch {
    // Ignore if host environment disallows freezing.
  }

  if (reg?.authorNamespace?.Landscape?.TreeGeometry) {
    return {Landscape: reg.authorNamespace.Landscape};
  }
  const exportsMap = {Landscape};
  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    Object.assign(reg.authorNamespace, exportsMap);
  } else {
    try {
      threeNs.Landscape = Landscape;
    } catch {
      // Frozen THREE proxy resolves via reg.authorNamespace.
    }
  }
  return exportsMap;
}

/**
 * `<three-live>` and `<xr-live>` domain kit plugin registering parametric
 * landscape, grading, hardscape, and vegetation geometries (`THREE.Landscape.*`).
 */
export const landscapeKitPlugin: ThreeLivePlugin = {
  name: 'kit-landscape',
  onRegister(): void {
    registerWorkerExtensionInstaller(installLandscapeKit);
    const reg = getSharedRegistry();
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installLandscapeKit(threeNs, reg);
    }
  },
};
