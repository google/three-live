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
 *   root flare, `crown: {clearHeight?, prune?, leafSize?}`, instanced foliage sprigs/fronds,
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

/** Board orientation for `FenceGeometry` (`style: 'shiplap'`). */
export type FenceOrientation = 'horizontal' | 'vertical';

/** Post & rail placement relative to fence boards (`FenceGeometry`). */
export type FencePostSide = 'center' | 'back' | 'front';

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

/** Local-space zone-scoped crown raise (e.g. clear a house-facing roofline while keeping street-side limbs low). */
export interface TreeClearZone {
  minX?: number;
  maxX?: number;
  minZ?: number;
  maxZ?: number;
  /** Minimum clearance height in meters within this XZ zone. */
  clearHeight: number;
  /** Optional fraction `0..1` of foliage sprays kept between `minKeepHeight` and `clearHeight` for dappled transparency (default `0`). */
  keepFraction?: number;
  /** Optional lower floor in meters when `keepFraction > 0` (default `0`). */
  minKeepHeight?: number;
}

/** Canopy shaping & clearance controls for `TreeGeometry` / `createTree`. */
export interface TreeCrownOptions {
  /** Minimum clearance height in meters below the lower canopy edge. */
  clearHeight?: number;
  /** Optional local-space bounding box pruning branches and foliage. */
  prune?: TreePruneBounds;
  /** Optional zone-scoped crown raises (clear a roofline on one side while preserving low limbs elsewhere). */
  clearZones?: ReadonlyArray<TreeClearZone>;
  /**
   * Target physical leaflet length in meters for broadleaf habits (`0.04..0.55`,
   * default `0.18`, auto-scaled down on compact trees with `spread < 1.5`).
   * Keeps real-world leaf proportions constant across tree sizes while canopy
   * volume scales via sprig instance count.
   */
  leafSize?: number;
  /**
   * Independent foliage fullness multiplier (`0.2..2.5`, default `1.0`).
   * Scales foliage cluster density cleanly at any `detail` level (e.g. keeping
   * `detail: 'low'` background trees lush without inflating branch tessellation).
   */
  density?: number;
}

/** Options for `THREE.Landscape.TreeGeometry` and `THREE.Landscape.createTree`. */
export interface TreeOptions {
  habit?: TreeHabit;
  height?: number;
  spread?: number;
  trunkDiameter?: number;
  /** Fraction `0.08..0.9` of height where primary scaffold branches emerge. */
  forkHeight?: number;
  /** Trunk lean offset in meters (`[dx, dz]` or scalar `dx`) at the trunk top / crown fork. */
  lean?: number | readonly [number, number];
  /** Organic trunk/branch sinuosity (`0..1`). */
  gnarl?: number;
  /** Basal root flare multiplier (`1..2.5`). */
  rootFlare?: number;
  /** Target world-meter size per seamless bark UV tile (`0.15..6.0`, default `1.25`). */
  barkUvScale?: number;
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
  /**
   * Bark material. Custom materials without `vertexColors` are used via a shared
   * `vertexColors: true` clone so the trunk's neutral `COLOR_0` vertex AO still
   * multiplies the albedo (and `map`); set `userData.vertexAO = false` to opt out.
   */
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

/** Composable radial horizon terrain skirt surrounding a lot (`TerrainOptions.radialSkirt`). */
export interface TerrainRadialSkirtOptions {
  /** Inner flat/blended lot radius in meters (default: `0.95 * halfDiagonal`). */
  innerRadius?: number;
  /** Outer horizon radius in meters (default: `Math.max(innerRadius * 3.5, 65)`). */
  outerRadius?: number;
  /** Peak organic rolling relief amplitude toward the horizon in meters (default `3.2`). */
  reliefHeight?: number;
  /** Radial ease exponent controlling relief rise (`0.5..4.0`; default `1.6`). */
  falloff?: number;
  /** Concentric radial ring subdivisions (`2..32`; default `10`). */
  rings?: number;
  /** Angular segments around the horizon (`12..96`; default `36`). */
  segments?: number;
  /** Deterministic PRNG seed for rolling horizon hills (default `1`). */
  seed?: number;
  /** Base elevation at the inner lot boundary in meters (default: average edge height). */
  baseElevation?: number;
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
  /** Optional composable organic low-poly radial horizon terrain skirt surrounding the lot. */
  radialSkirt?: boolean | TerrainRadialSkirtOptions;
  /** Meters per UV tile (default `2.0`). */
  uvScale?: number;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Options for `THREE.Landscape.createTerrainGroup`. */
export interface TerrainGroupOptions extends TerrainOptions {
  name?: string;
}

/** Support post options for `THREE.Landscape.DeckGeometry`. */
export interface DeckPostsOptions {
  /** Maximum spacing between support posts in meters (default `2.0`). */
  spacing?: number;
  /** Square post width/depth in meters (default `0.10`). */
  size?: number;
  /** Embedment depth below `y = 0` grade in meters (default `0.30`). */
  embedDepth?: number;
}

/** Options for `THREE.Landscape.DeckGeometry`. */
export interface DeckOptions {
  /** Deck width along X in meters when `polygon` is omitted (default `4.0`). */
  width?: number;
  /** Deck depth along Z in meters when `polygon` is omitted (default `3.0`). */
  depth?: number;
  /** Optional 2D XZ footprint polygon `[[x, z], ...]` for L-shaped or wrap-around decks. */
  polygon?: ReadonlyArray<readonly [number, number]>;
  /** Deck walking surface height above `y = 0` grade in meters (default `0.45`). */
  elevation?: number;
  /** Individual deck plank width in meters (default `0.14`). */
  boardWidth?: number;
  /** Gap between adjacent deck planks in meters (default `0.006`). */
  boardGap?: number;
  /** Deck plank thickness in meters (default `0.028`). */
  boardThickness?: number;
  /** Axis deck planks run along (`'x'` or `'z'`; default `'x'`). */
  boardOrientation?: 'x' | 'z';
  /** Perimeter rim joist / fascia height below the decking in meters (default `0.18`). */
  fasciaHeight?: number;
  /** Support posts extending down to `y = -embedDepth` (`true` default, `false` disables, or options). */
  posts?: boolean | DeckPostsOptions;
  /** Optional continuous perimeter apron/lattice skirt down to `y = 0` (default `false`). */
  skirt?: boolean;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Latch hardware style for `THREE.Landscape.GateGeometry` & `createGateGroup`. */
export type GateLatchStyle = 'lever' | 'thumb' | 'none';

/** Options for `THREE.Landscape.GateGeometry`. */
export interface GateOptions {
  /** Clear opening width between hinge & latch posts in meters (default `1.05`). */
  width?: number;
  /** Gate height above `y = 0` in meters (default `1.8`). */
  height?: number;
  /** Matching fence panel style (`'board' | 'shiplap' | 'picket'`; default `'board'`). */
  style?: FenceStyle;
  /** Plank orientation for `'shiplap'` (`'horizontal'` default or `'vertical'`). */
  orientation?: FenceOrientation;
  /** Good-neighbor boards on both sides of the gate frame (`'shiplap'` and `'board'`; default `false`). */
  doubleSided?: boolean;
  /** Flanking hinge/latch post width in meters (default `0.10`). */
  postSize?: number;
  /** Post embedment depth below `y = 0` in meters (default `0`). */
  postEmbedDepth?: number;
  boardWidth?: number;
  boardGap?: number;
  thickness?: number;
  topCap?: boolean;
  /** Side carrying hinges (`'left'` default or `'right'`). */
  hinge?: 'left' | 'right';
  /** Swing direction (`'in'` toward `-Z` or `'out'` toward `+Z`; default `'in'`). */
  swingDirection?: 'in' | 'out';
  /** Gate swing opening angle in degrees (`15..150`; default `95`). */
  openAngleDeg?: number;
  /** Latch hardware style (`'lever' | 'thumb' | 'none'`; default `'lever'`). */
  latch?: GateLatchStyle;
  /** Static open fraction (`0..1`, default `0`) for `GateGeometry`. */
  openFraction?: number;
  detail?: LandscapeDetail;
  maxTriangles?: number;
}

/** Options for `THREE.Landscape.createGateGroup`. */
export interface GateGroupOptions extends GateOptions {
  name?: string;
  /** Wire `KHR_interactivity` `toggleTransform` swing animation on the gate leaf (default `true`). */
  interactive?: boolean;
  /** Swing animation duration in seconds (default `0.55`). */
  duration?: number;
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
  /** Plank orientation for `style: 'shiplap'` (`'horizontal'` default or `'vertical'` with solid opaque backing). */
  orientation?: FenceOrientation;
  /** Placement of posts & horizontal rails relative to boards (`'center'` default, `'back'`, or `'front'`). */
  postSide?: FencePostSide;
  /** Good-neighbor mode: mount finished boards (plus shiplap groove backing and skirt/wedges) symmetrically on both sides of a single shared post/rail/cap frame (`'shiplap'` for 100% opaque privacy and `'board'` with aligned boards across both faces; default `false`). */
  doubleSided?: boolean;
  /** Embedment depth in meters below path `y` for posts so sloped/stepped runs never float (default `0`). */
  postEmbedDepth?: number;
  /** Optional continuous bottom skirt board height in meters on its own `'skirt'` material slot (default `0`). */
  skirtHeight?: number;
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

  const {BufferGeometry, BufferAttribute, Group, Mesh, InstancedMesh, MeshStandardMaterial, Matrix4, Quaternion, Vector3} = threeNs;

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
  const FENCE_ORIENT_ENUM = 'horizontal vertical';
  const FENCE_POST_SIDE_ENUM = 'center back front';
  const FENCE_GRADE_ENUM = 'stepped raked';
  const DECK_ORIENT_ENUM = 'x z';
  const GATE_HINGE_ENUM = 'left right';
  const GATE_SWING_ENUM = 'in out';
  const GATE_LATCH_ENUM = 'lever thumb none';

  const TREE_KEYS = 'habit height spread trunkDiameter forkHeight lean gnarl rootFlare barkUvScale limbs crown foliage seed detail maxTriangles';
  const PLANT_KEYS = 'kind height spread seed detail maxTriangles';
  const PATCH_KEYS = 'kind height spread seed detail maxTriangles radius polygon count density minSpacing scaleRange elevationFn';
  const TERRAIN_KEYS = 'width depth segmentsX segmentsZ heights gradePoints elevationFn skirtDepth radialSkirt uvScale detail maxTriangles';
  const TERRAIN_GROUP_KEYS = `${TERRAIN_KEYS} name`;
  const WALL_KEYS = 'path height thickness coping copingHeight copingOverhang footingDepth uvScale detail maxTriangles';
  const PATH_KEYS = 'path width thickness crown curb curbWidth curbHeight uvScale detail maxTriangles';
  const FENCE_KEYS = 'path style orientation postSide doubleSided postEmbedDepth skirtHeight gradeMode height postSpacing postSize boardWidth boardGap thickness topCap detail maxTriangles';
  const DECK_KEYS = 'width depth polygon elevation boardWidth boardGap boardThickness boardOrientation fasciaHeight posts skirt detail maxTriangles';
  const GATE_KEYS = 'width height style orientation doubleSided postSize postEmbedDepth boardWidth boardGap thickness topCap hinge swingDirection openAngleDeg latch openFraction detail maxTriangles';
  const GATE_GROUP_KEYS = `${GATE_KEYS} name interactive duration`;

  const num = (v: unknown, fb: number): number => {
    const n = v == null ? NaN : Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  const optNum = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined;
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
  const v3Cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const v3Len = (a: V3): number => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
  const v3Norm = (a: V3, fb: V3 = [0, 1, 0]): V3 => {
    const l = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
    return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [fb[0], fb[1], fb[2]];
  };

  type Q4 = [number, number, number, number];
  const qFromEulerYXZ = (yaw: number, pitch: number, roll: number): Q4 => {
    const hy = yaw * 0.5;
    const hx = pitch * 0.5;
    const hz = roll * 0.5;
    const cy = Math.cos(hy), sy = Math.sin(hy);
    const cx = Math.cos(hx), sx = Math.sin(hx);
    const cz = Math.cos(hz), sz = Math.sin(hz);
    return [
      cy * sx * cz + sy * cx * sz,
      sy * cx * cz - cy * sx * sz,
      cy * cx * sz - sy * sx * cz,
      cy * cx * cz + sy * sx * sz,
    ];
  };
  const writeTrsMatrix = (
    instMesh: any,
    i: number,
    px: number,
    py: number,
    pz: number,
    q: Q4,
    sx: number,
    sy: number,
    sz: number,
  ): void => {
    const arr: Float32Array | undefined = instMesh.instanceMatrix?.array;
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    if (arr && arr.length >= (i + 1) * 16) {
      const o = i * 16;
      const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
      const xx = qx * x2, xy = qx * y2, xz = qx * z2;
      const yy = qy * y2, yz = qy * z2, zz = qz * z2;
      const wx = qw * x2, wy = qw * y2, wz = qw * z2;
      arr[o] = (1 - (yy + zz)) * sx; arr[o + 1] = (xy + wz) * sx; arr[o + 2] = (xz - wy) * sx; arr[o + 3] = 0;
      arr[o + 4] = (xy - wz) * sy; arr[o + 5] = (1 - (xx + zz)) * sy; arr[o + 6] = (yz + wx) * sy; arr[o + 7] = 0;
      arr[o + 8] = (xz + wy) * sz; arr[o + 9] = (yz - wx) * sz; arr[o + 10] = (1 - (xx + yy)) * sz; arr[o + 11] = 0;
      arr[o + 12] = px; arr[o + 13] = py; arr[o + 14] = pz; arr[o + 15] = 1;
    } else if (typeof Matrix4 === 'function' && typeof Vector3 === 'function' && typeof Quaternion === 'function') {
      instMesh.setMatrixAt(i, new Matrix4().compose(new Vector3(px, py, pz), new Quaternion(qx, qy, qz, qw), new Vector3(sx, sy, sz)));
    }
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
    col?: number[];
  }
  interface MeshBuilder {
    buckets: MeshBucket[];
    getBucket(matIdx: number): MeshBucket;
    pushVert(b: MeshBucket, p: V3, n: V3, u: number, v: number): number;
    addTri(matIdx: number, a: V3, b: V3, c: V3, uvA?: [number, number], uvB?: [number, number], uvC?: [number, number]): void;
    addQuad(matIdx: number, a: V3, b: V3, c: V3, d: V3, uvA?: [number, number], uvB?: [number, number], uvC?: [number, number], uvD?: [number, number]): void;
    addDoubleQuad(matIdx: number, a: V3, b: V3, c: V3, d: V3, uvA?: [number, number], uvB?: [number, number], uvC?: [number, number], uvD?: [number, number]): void;
    addBox(matIdx: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, uvScale?: number): void;
    addOrientedBox(matIdx: number, center: V3, ax: V3, ay: V3, az: V3, hx: number, hy: number, hz: number, uvScale?: number, rotateUv90?: boolean, posZMat?: number, negZMat?: number): void;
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
    const padC = (b: MeshBucket, n: number) => {
      if (b.col) for (let k = 0; k < n; k++) b.col.push(1);
    };
    const pushVert = (b: MeshBucket, p: V3, n: V3, u: number, v: number): number => {
      const i = b.pos.length / 3;
      b.pos.push(p[0], p[1], p[2]);
      b.norm.push(n[0], n[1], n[2]);
      b.uv.push(u, v);
      padC(b, 3);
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
      const [nx, ny, nz] = v3Norm(v3Cross(v3Sub(b, a), v3Sub(c, a)));
      const i0 = bk.pos.length / 3;
      bk.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      bk.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      bk.uv.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1]);
      padC(bk, 9);
      bk.idx.push(i0, i0 + 1, i0 + 2);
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
      const ac = v3Sub(c, a);
      let cr = v3Cross(v3Sub(b, a), ac);
      if (v3Len(cr) < 1e-10) cr = v3Cross(ac, v3Sub(d, a));
      const [nx, ny, nz] = v3Norm(cr);
      const i0 = bk.pos.length / 3;
      bk.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
      bk.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
      bk.uv.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1], uvD[0], uvD[1]);
      padC(bk, 12);
      bk.idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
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
      rotateUv90 = false,
      posZMat = matIdx,
      negZMat = matIdx,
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
      const fUv0: [number, number] = [0, 0];
      const fUv1: [number, number] = rotateUv90 ? [0, uX] : [uX, 0];
      const fUv2: [number, number] = rotateUv90 ? [uY, uX] : [uX, uY];
      const fUv3: [number, number] = rotateUv90 ? [uY, 0] : [0, uY];
      const sUv1: [number, number] = rotateUv90 ? [0, uZ] : [uZ, 0];
      const sUv2: [number, number] = rotateUv90 ? [uY, uZ] : [uZ, uY];
      // +Z front
      addQuad(posZMat, pt(-1, -1, 1), pt(1, -1, 1), pt(1, 1, 1), pt(-1, 1, 1), fUv0, fUv1, fUv2, fUv3);
      // -Z back
      addQuad(negZMat, pt(1, -1, -1), pt(-1, -1, -1), pt(-1, 1, -1), pt(1, 1, -1), fUv0, fUv1, fUv2, fUv3);
      // +X right
      addQuad(matIdx, pt(1, -1, 1), pt(1, -1, -1), pt(1, 1, -1), pt(1, 1, 1), fUv0, sUv1, sUv2, fUv3);
      // -X left
      addQuad(matIdx, pt(-1, -1, -1), pt(-1, -1, 1), pt(-1, 1, 1), pt(-1, 1, -1), fUv0, sUv1, sUv2, fUv3);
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
      geom.clearGroups?.();
      let nonEmptyCount = 0;
      let singleM = -1;
      let totalVerts = 0;
      let totalIdx = 0;
      let hasCol = false;
      for (let m = 0; m < buckets.length; m++) {
        const bk = buckets[m];
        if (bk.idx.length === 0) continue;
        nonEmptyCount++;
        singleM = m;
        totalVerts += bk.pos.length / 3;
        totalIdx += bk.idx.length;
        if (bk.col) hasCol = true;
      }
      const gObj = globalThis as Record<string, unknown>;
      const nativeMerge = gObj['__three_live_native_merge_parts__'] as
        | ((
            ps: number[][],
            ns: number[][],
            us: number[][],
            is: number[][],
            cs: Array<number[] | null> | null,
            groundY: boolean,
            useU32: boolean,
          ) => [
            Float32Array,
            Float32Array,
            Float32Array,
            Uint16Array | Uint32Array,
            Float32Array | null,
            number[],
          ])
        | undefined;
      const useU32 = totalVerts > 65535;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let posA: Float32Array, normA: Float32Array, uvA: Float32Array;
      let colA: Float32Array | null = null;
      let idxA: Uint16Array | Uint32Array;

      if (nativeMerge) {
        const ps: number[][] = [], ns: number[][] = [], us: number[][] = [], is: number[][] = [];
        const cs: Array<number[] | null> | null = hasCol ? [] : null;
        let iOff = 0;
        for (let m = 0; m < buckets.length; m++) {
          const bk = buckets[m];
          const biLen = bk.idx.length;
          if (biLen === 0) continue;
          ps.push(bk.pos); ns.push(bk.norm); us.push(bk.uv); is.push(bk.idx);
          if (cs) cs.push(bk.col ?? null);
          geom.addGroup(iOff, biLen, m);
          iOff += biLen;
        }
        const mRes = nativeMerge(ps, ns, us, is, cs, false, useU32);
        posA = mRes[0]; normA = mRes[1]; uvA = mRes[2]; idxA = mRes[3]; colA = mRes[4];
        const bd = mRes[5];
        minX = bd[0]; minY = bd[1]; minZ = bd[2]; maxX = bd[3]; maxY = bd[4]; maxZ = bd[5];
      } else {
        const nativeF32 = gObj['__three_live_native_f32_array__'] as
          | ((src: number[]) => Float32Array)
          | undefined;
        const nativeIdx = gObj['__three_live_native_index_array__'] as
          | ((src: number[], useU32: boolean) => Uint16Array | Uint32Array)
          | undefined;
        let fPos: number[], fNorm: number[], fUv: number[], fIdx: number[];
        let fCol: number[] | null = null;
        const scanBounds = (bp: number[]) => {
          for (let i = 0; i < bp.length; i += 3) {
            const x = bp[i], y = bp[i + 1], z = bp[i + 2];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          }
        };

        if (nonEmptyCount === 1) {
          const bk = buckets[singleM];
          scanBounds(bk.pos);
          geom.addGroup(0, bk.idx.length, singleM);
          fPos = bk.pos; fNorm = bk.norm; fUv = bk.uv; fIdx = bk.idx;
          if (bk.col) fCol = bk.col;
        } else {
          fPos = new Array<number>(totalVerts * 3);
          fNorm = new Array<number>(totalVerts * 3);
          fUv = new Array<number>(totalVerts * 2);
          fIdx = new Array<number>(totalIdx);
          if (hasCol) fCol = new Array<number>(totalVerts * 3);
          let pOff = 0, uOff = 0, iOff = 0;
          for (let m = 0; m < buckets.length; m++) {
            const bk = buckets[m];
            const biLen = bk.idx.length;
            if (biLen === 0) continue;
            const vOff = pOff / 3;
            const bp = bk.pos, bn = bk.norm, bu = bk.uv, bi = bk.idx, bc = bk.col;
            scanBounds(bp);
            for (let i = 0; i < bp.length; i++) {
              fPos[pOff] = bp[i];
              fNorm[pOff] = bn[i];
              if (fCol) fCol[pOff] = bc ? bc[i] : 1;
              pOff++;
            }
            for (let i = 0; i < bu.length; i++) fUv[uOff++] = bu[i];
            for (let i = 0; i < biLen; i++) fIdx[iOff++] = bi[i] + vOff;
            geom.addGroup(iOff - biLen, biLen, m);
          }
        }
        posA = nativeF32 ? nativeF32(fPos) : new Float32Array(fPos);
        normA = nativeF32 ? nativeF32(fNorm) : new Float32Array(fNorm);
        uvA = nativeF32 ? nativeF32(fUv) : new Float32Array(fUv);
        if (fCol) colA = nativeF32 ? nativeF32(fCol) : new Float32Array(fCol);
        idxA = nativeIdx ? nativeIdx(fIdx, useU32) : useU32 ? new Uint32Array(fIdx) : new Uint16Array(fIdx);
      }
      geom.setAttribute('position', new BufferAttribute(posA, 3));
      geom.setAttribute('normal', new BufferAttribute(normA, 3));
      geom.setAttribute('uv', new BufferAttribute(uvA, 2));
      if (colA) geom.setAttribute('color', new BufferAttribute(colA, 3));
      geom.setIndex(new BufferAttribute(idxA, 1));
      if (Number.isFinite(minX) && Vector3 && threeNs.Box3) {
        geom.boundingBox = new threeNs.Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ));
        if (threeNs.Sphere) {
          const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
          const dx = maxX - cx, dy = maxY - cy, dz = maxZ - cz;
          geom.boundingSphere = new threeNs.Sphere(new Vector3(cx, cy, cz), Math.sqrt(dx * dx + dy * dy + dz * dz));
        }
      } else {
        geom.computeBoundingBox?.();
        geom.computeBoundingSphere?.();
      }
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
    const scaled = (u < 0 ? 0 : u > 1 ? 1 : u) * (n - 1);
    const seg = Math.min(n - 2, Math.floor(scaled));
    const t = scaled - seg;
    const p0 = pts[seg > 0 ? seg - 1 : 0];
    const p1 = pts[seg];
    const p2 = pts[seg + 1];
    const p3 = pts[seg + 2 < n ? seg + 2 : n - 1];
    const t2 = t * t;
    const t3 = t2 * t;
    const w0 = 0.5 * (-t + 2 * t2 - t3);
    const w1 = 0.5 * (2 - 5 * t2 + 3 * t3);
    const w2 = 0.5 * (t + 4 * t2 - 3 * t3);
    const w3 = 0.5 * (-t2 + t3);
    return [
      p0[0] * w0 + p1[0] * w1 + p2[0] * w2 + p3[0] * w3,
      p0[1] * w0 + p1[1] * w1 + p2[1] * w2 + p3[1] * w3,
      p0[2] * w0 + p1[2] * w1 + p2[2] * w2 + p3[2] * w3,
    ];
  };

  // Pure deterministic per-limb UV phase offset in [0, 1)^2 (consumes zero rng() calls
  // so tree skeletons and foliage stay bit-identical while adjacent limbs never repeat).
  const limbUvOff = (sd: number, order: number, idx: number): {uOff: number; vOff: number} => {
    let h =
      (Math.imul(sd | 0, 0x27d4eb2d) ^
        Math.imul(order + 1, 0x165667b1) ^
        Math.imul(idx + 1, 0x9e3779b9)) >>>
      0;
    h ^= h >>> 15;
    h = Math.imul(h, 0x85ebca6b) >>> 0;
    h ^= h >>> 13;
    return {uOff: (h & 0xffff) / 65536, vOff: ((h >>> 16) & 0xffff) / 65536};
  };

  // Tapered spline tube with parallel-transport (Bishop) frames, optional C1 root
  // flare with multi-harmonic flutes, habit-scaled meso-ridges or palm rings,
  // metric integer-tiled UVs, seam-welded smooth vertex normals, neutral grayscale
  // vertex-color AO, and watertight end caps.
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
      uvS?: number;
      uOff?: number;
      vOff?: number;
      rgA?: number;
      ao?: 1 | 2;
    },
  ): {tipPos: V3; tipDir: V3} => {
    const segs = Math.max(3, Math.floor(radialSegs));
    const steps = Math.max(2, Math.floor(lengthSteps));
    const flare = opts?.rootFlare ?? 1;
    const flutes = Math.max(3, Math.floor(opts?.flutes ?? 5));
    const fp = opts?.flutePhase ?? 0;
    const ringFreq = opts?.ringFreq ?? 0;
    const ringAmp = opts?.ringAmp ?? 0;
    const hasFlare = flare > 1.05;
    const multiH = hasFlare && ringFreq === 0;
    const rgA = ringFreq === 0 && segs >= 8 ? (opts?.rgA ?? 0) : 0;
    const aoM = opts?.ao ?? 0;
    const groundY = opts?.groundBottom ? pts[0][1] : null;
    const sm01 = (x: number) => x * x * (3 - 2 * x);
    const nSamples = steps + 1;
    const f64 = (n: number) => new Float64Array(n);
    const sx = f64(nSamples), sy = f64(nSamples), sz = f64(nSamples);
    const tx = f64(nSamples), ty = f64(nSamples), tz = f64(nSamples);
    for (let i = 0; i <= steps; i++) {
      const s = i / steps;
      const p = evalCatmullRom(pts, multiH ? s * (0.65 + 0.35 * s) : s);
      sx[i] = p[0]; sy[i] = p[1]; sz[i] = p[2];
    }
    for (let i = 0; i <= steps; i++) {
      const ia = i > 0 ? i - 1 : 0, ib = i < steps ? i + 1 : steps;
      const dx = sx[ib] - sx[ia], dy = sy[ib] - sy[ia], dz = sz[ib] - sz[ia];
      const l = Math.hypot(dx, dy, dz);
      if (l > 1e-8) { tx[i] = dx / l; ty[i] = dy / l; tz[i] = dz / l; } else ty[i] = 1;
    }

    const bk = builder.getBucket(matIdx);
    const {pos: bkPos, norm: bkNorm, uv: bkUv, idx: bkIdx} = bk;
    if (aoM && !bk.col) bk.col = new Array<number>(bkPos.length).fill(1);
    const bkCol = bk.col;
    const circum = TAU * Math.max(0.01, (r0 + r1) * 0.5);
    const uvS = opts?.uvS;
    const uReps = uvS && uvS > 0 ? Math.max(1, Math.round(circum / uvS)) : 1;
    const invV = uReps / circum;
    const uOff = opts?.uOff !== undefined && Number.isFinite(opts.uOff) ? opts.uOff : 0;
    const vOff = opts?.vOff !== undefined && Number.isFinite(opts.vOff) ? opts.vOff : 0;
    const cosAng = f64(segs + 1), sinAng = f64(segs + 1);
    for (let j = 0; j <= segs; j++) {
      const a = j < segs ? (j / segs) * TAU : 0;
      cosAng[j] = Math.cos(a); sinAng[j] = Math.sin(a);
    }
    const f1 = Math.min(flutes, Math.floor((segs - 1) / 2));
    const p1 = fp * 1.73 + 1.1;
    const rH1 = segs >= 16 ? 5 : 3;
    const rH2 = segs >= 20 ? 8 : segs >= 16 ? 7 : segs >= 12 ? 5 : 0;
    const baseY0 = pts[0][1];
    const basalSpan = clamp(Math.abs(pts[pts.length - 1][1] - baseY0) * 0.28, 0.25, 0.9);
    const t0: V3 = [tx[0], ty[0], tz[0]];
    let [fn0, fn1, fn2] = v3Norm(Math.abs(t0[1]) < 0.9 ? [-t0[2], 0, t0[0]] : [0, t0[2], -t0[1]], [1, 0, 0]);
    let [fb0, fb1, fb2] = v3Norm(v3Cross(t0, [fn0, fn1, fn2]), [0, 0, 1]);

    const firstRingStart = bkPos.length / 3;
    const stride = segs + 1;
    let arcLen = 0;

    for (let i = 0; i <= steps; i++) {
      if (i > 0) {
        arcLen += Math.hypot(sx[i] - sx[i - 1], sy[i] - sy[i - 1], sz[i] - sz[i - 1]);
        const ptx = tx[i - 1], pty = ty[i - 1], ptz = tz[i - 1];
        const ctx = tx[i], cty = ty[i], ctz = tz[i];
        const ax = pty * ctz - ptz * cty, ay = ptz * ctx - ptx * ctz, az = ptx * cty - pty * ctx;
        const aLen = Math.sqrt(ax * ax + ay * ay + az * az);
        if (aLen > 1e-6) {
          const kx = ax / aLen, ky = ay / aLen, kz = az / aLen;
          const cosA = clamp(ptx * ctx + pty * cty + ptz * ctz, -1, 1);
          const sinA = aLen > 1 ? 1 : aLen;
          const kdn = (kx * fn0 + ky * fn1 + kz * fn2) * (1 - cosA);
          const n0 = fn0 * cosA + (ky * fn2 - kz * fn1) * sinA + kx * kdn;
          const n1 = fn1 * cosA + (kz * fn0 - kx * fn2) * sinA + ky * kdn;
          fn2 = fn2 * cosA + (kx * fn1 - ky * fn0) * sinA + kz * kdn;
          fn0 = n0; fn1 = n1;
        }
        const dN = fn0 * ctx + fn1 * cty + fn2 * ctz;
        fn0 -= ctx * dN; fn1 -= cty * dN; fn2 -= ctz * dN;
        const nl = Math.sqrt(fn0 * fn0 + fn1 * fn1 + fn2 * fn2);
        if (nl > 1e-8) { fn0 /= nl; fn1 /= nl; fn2 /= nl; }
        fb0 = cty * fn2 - ctz * fn1; fb1 = ctz * fn0 - ctx * fn2; fb2 = ctx * fn1 - cty * fn0;
      }

      const s = i / steps;
      const t = multiH ? s * (0.65 + 0.35 * s) : s;
      const fSm = hasFlare && t < 0.3 ? sm01(1 - t / 0.3) : 0;
      const fC = fSm * fSm;
      const baseScaleR = (r0 + (r1 - r0) * t) * (1 + (flare - 1) * fC) * (ringFreq > 0 ? 1 + ringAmp * Math.sin(t * ringFreq * TAU) : 1);
      const twist = 0.16 * arcLen;
      const swellEnv = rgA > 0 ? 0.024 * Math.sin(t * Math.PI) * Math.sin(t * TAU + fp) : 0;
      const vCoord = vOff + arcLen * invV;
      const forkAo = aoM === 1 && t > 0.75 ? 1 - 1.6 * (t - 0.75) * (t - 0.75) : 1;
      const brAo = aoM === 2 && t < 0.25 ? 1 - 2.56 * (0.25 - t) * (0.25 - t) : 1;

      for (let j = 0; j <= segs; j++) {
        const u = j / segs;
        const ang = j < segs ? u * TAU : 0;
        const rAng = ang + twist;
        let fv = 0, rv = 0, rMul = 1;
        if (fC > 0 && f1 >= 2) {
          fv = multiH
            ? 0.55 * Math.cos(f1 * rAng + fp) + (f1 >= 3 ? 0.3 * Math.cos((f1 - 2) * rAng + p1) : 0) + (segs > (f1 + 2) * 2 ? 0.15 * Math.cos((f1 + 2) * rAng + fp * 2.41 + 2.5) : 0)
            : Math.cos(f1 * ang + fp);
          rMul += (multiH ? 0.17 : 0.12) * fC * fv;
        }
        if (rgA > 0) {
          rv = 0.6 * Math.sin(rH1 * rAng + fp) + (rH2 ? 0.4 * Math.sin(rH2 * rAng - fp * 1.3 + t * 5) : 0);
          rMul += 0.04 * Math.cos(2 * rAng + p1) + rgA * rv + swellEnv * Math.sin(ang + fp * 0.7);
        }
        const r = Math.max(0.003, baseScaleR * rMul);
        const nx = fn0 * cosAng[j] + fb0 * sinAng[j];
        const ny = fn1 * cosAng[j] + fb1 * sinAng[j];
        const nz = fn2 * cosAng[j] + fb2 * sinAng[j];
        // Damp vertical frame offset near groundY so dense flare rings on gnarled/leaning
        // trunks never dip below ring 0 and invert smooth vertex normals.
        const py = groundY !== null
          ? Math.max(groundY, sy[i] + ny * r * clamp((sy[i] - groundY) / (r * 1.5), 0, 1))
          : sy[i] + ny * r;
        bkPos.push(sx[i] + nx * r, py, sz[i] + nz * r);
        bkNorm.push(nx, ny, nz);
        bkUv.push(uOff + u * uReps, vCoord);
        if (bkCol) {
          const ao =
            aoM === 1
              ? clamp((0.58 + 0.42 * sm01(clamp((py - baseY0) / basalSpan, 0, 1))) * (1 + (fv < 0 ? 0.16 * fC * fv : 0) + (rv < 0 ? 0.06 * rv : 0)) * forkAo, 0.48, 1)
              : brAo;
          bkCol.push(ao, ao, ao);
        }
      }
    }

    const idxStart = bkIdx.length;
    for (let i = 0; i < steps; i++) {
      const a0 = firstRingStart + i * stride, b0 = a0 + stride;
      for (let j = 0; j < segs; j++) bkIdx.push(a0 + j, a0 + j + 1, b0 + j + 1, a0 + j, b0 + j + 1, b0 + j);
    }
    // Area-weighted smooth normals welded across the UV wrap seam (j=0 and j=segs).
    const nRV = nSamples * stride;
    const acc = f64(nRV * 3);
    for (let k = idxStart; k < bkIdx.length; k += 3) {
      const pa = bkIdx[k] * 3, pb = bkIdx[k + 1] * 3, pc = bkIdx[k + 2] * 3;
      const e1x = bkPos[pb] - bkPos[pa], e1y = bkPos[pb + 1] - bkPos[pa + 1], e1z = bkPos[pb + 2] - bkPos[pa + 2];
      const e2x = bkPos[pc] - bkPos[pa], e2y = bkPos[pc + 1] - bkPos[pa + 1], e2z = bkPos[pc + 2] - bkPos[pa + 2];
      const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
      for (let m = 0; m < 3; m++) {
        const o = (bkIdx[k + m] - firstRingStart) * 3;
        acc[o] += cx; acc[o + 1] += cy; acc[o + 2] += cz;
      }
    }
    for (let i = 0; i <= steps; i++) {
      const o0 = i * stride * 3, oS = o0 + segs * 3;
      for (let c = 0; c < 3; c++) acc[o0 + c] = acc[oS + c] = acc[o0 + c] + acc[oS + c];
    }
    for (let k = 0; k < nRV; k++) {
      const ok = k * 3, l = Math.hypot(acc[ok], acc[ok + 1], acc[ok + 2]);
      if (l > 1e-10) {
        const d = (firstRingStart + k) * 3;
        bkNorm[d] = acc[ok] / l; bkNorm[d + 1] = acc[ok + 1] / l; bkNorm[d + 2] = acc[ok + 2] / l;
      }
    }

    const addCap = (cx: number, cy: number, cz: number, ringBase: number, cnx: number, cny: number, cnz: number, flip: boolean, capAo: number) => {
      const ci = bkPos.length / 3;
      bkPos.push(cx, cy, cz); bkNorm.push(cnx, cny, cnz); bkUv.push(0.5, 0.5);
      if (bkCol) bkCol.push(capAo, capAo, capAo);
      for (let j = 0; j < segs; j++) {
        const q = (ringBase + j) * 3;
        bkPos.push(bkPos[q], bkPos[q + 1], bkPos[q + 2]);
        bkNorm.push(cnx, cny, cnz);
        bkUv.push(0.5 + 0.5 * cosAng[j], 0.5 + 0.5 * sinAng[j]);
        if (bkCol) bkCol.push(bkCol[q], bkCol[q + 1], bkCol[q + 2]);
      }
      for (let j = 0; j < segs; j++) {
        const a = ci + 1 + j, b = ci + 1 + ((j + 1) % segs);
        bkIdx.push(ci, flip ? b : a, flip ? a : b);
      }
    };
    addCap(sx[0], groundY ?? sy[0], sz[0], firstRingStart, groundY !== null ? 0 : -tx[0], groundY !== null ? -1 : -ty[0], groundY !== null ? 0 : -tz[0], true, aoM === 1 ? 0.58 : aoM === 2 ? 0.84 : 1);
    addCap(sx[steps], sy[steps], sz[steps], firstRingStart + steps * stride, tx[steps], ty[steps], tz[steps], false, aoM === 1 ? 0.9 : 1);

    return {tipPos: [sx[steps], sy[steps], sz[steps]], tipDir: [tx[steps], ty[steps], tz[steps]]};
  };

  // Add one 6-vertex cupped ovate leaflet (front + back faces so visible under FrontSide).
  const LEAF_UV = [0.5, 0, 0.05, 0.35, 0.95, 0.35, 0.15, 0.74, 0.85, 0.74, 0.5, 1];
  const addCuppedLeaflet = (
    builder: MeshBuilder,
    matIdx: number,
    origin: V3,
    quat: Q4,
    length: number,
    width: number,
    cup: number,
    softCrownNormals = false,
  ) => {
    const qx = quat[0], qy = quat[1], qz = quat[2], qw = quat[3];
    const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
    const xx = qx * x2, xy = qx * y2, xz = qx * z2;
    const yy = qy * y2, yz = qy * z2, zz = qz * z2;
    const wx = qw * x2, wy = qw * y2, wz = qw * z2;
    const m00 = 1 - (yy + zz), m01 = xy - wz, m02 = xz + wy;
    const m10 = xy + wz, m11 = 1 - (xx + zz), m12 = yz - wx;
    const m20 = xz - wy, m21 = yz + wx, m22 = 1 - (xx + yy);
    const ox = origin[0], oy = origin[1], oz = origin[2];
    const lx = [0, -width * 0.48, width * 0.48, -width * 0.36, width * 0.36, 0];
    const ly = [0, cup, cup, cup * 0.7, cup * 0.7, -cup * 0.25];
    const lz = [0, length * 0.34, length * 0.34, length * 0.74, length * 0.74, length];
    const px = new Float64Array(6), py = new Float64Array(6), pz = new Float64Array(6);
    for (let i = 0; i < 6; i++) {
      const a = lx[i], b = ly[i], c = lz[i];
      px[i] = ox + m00 * a + m01 * b + m02 * c;
      py[i] = oy + m10 * a + m11 * b + m12 * c;
      pz[i] = oz + m20 * a + m21 * b + m22 * c;
    }
    const ux = px[1] - px[0], uy = py[1] - py[0], uz = pz[1] - pz[0];
    const vx = px[2] - px[0], vy = py[2] - py[0], vz = pz[2] - pz[0];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (nl > 1e-8) { nx /= nl; ny /= nl; nz /= nl; } else { nx = 0; ny = 1; nz = 0; }
    const bk = builder.getBucket(matIdx);
    const tb = bk.pos.length / 3;
    const bb = tb + 6;
    for (let side = 1; side >= -1; side -= 2) {
      for (let i = 0; i < 6; i++) {
        bk.pos.push(px[i], py[i], pz[i]);
        if (softCrownNormals) {
          let snx = px[i] * 0.65 + nx * side * 0.42;
          let sny = py[i] * 0.65 + 0.56 + ny * side * 0.42;
          let snz = pz[i] * 0.65 + nz * side * 0.42;
          const snl = Math.sqrt(snx * snx + sny * sny + snz * snz);
          if (snl > 1e-8) {
            snx /= snl; sny /= snl; snz /= snl;
          } else {
            snx = 0; sny = 1; snz = 0;
          }
          bk.norm.push(snx, sny, snz);
        } else {
          bk.norm.push(nx * side, ny * side, nz * side);
        }
        bk.uv.push(LEAF_UV[i * 2], LEAF_UV[i * 2 + 1]);
        if (bk.col) bk.col.push(1, 1, 1);
      }
    }
    bk.idx.push(
      tb, tb + 1, tb + 2, bb, bb + 2, bb + 1,
      tb + 1, tb + 3, tb + 2, bb + 1, bb + 2, bb + 3,
      tb + 2, tb + 3, tb + 4, bb + 2, bb + 4, bb + 3,
      tb + 3, tb + 5, tb + 4, bb + 3, bb + 4, bb + 5,
    );
  };

  // Build unit leaf-sprig prototype (~1 m diameter) of sub-clustered small cupped
  // ovate leaflets so real-world leaf proportions stay crisp on large trees.
  const buildLeafSprigProto = (
    detail: 'low' | 'medium' | 'high',
    seed: number,
    localLeafLen: number,
    forBakedGeometry: boolean,
  ): MeshBuilder => {
    const rng = createRng(seed * 7919 + 17);
    const count = forBakedGeometry
      ? detail === 'low'
        ? 8
        : detail === 'high'
          ? 20
          : 14
      : detail === 'low'
        ? 18
        : detail === 'high'
          ? 44
          : 34;
    const b = createBuilder(1);
    const golden = 2.399963229728653;
    const spreadR = 0.52;
    const subR = spreadR * 0.34;
    // Compensate fewer leaflets per sprig at detail:'low' with slightly broader leaflets
    // so background canopies stay visually full at low triangle cost.
    const lowBoost = detail === 'low' ? 1.32 : 1.0;
    for (let i = 0; i < count; i++) {
      const sub = i % 4;
      const subA = sub * 1.5707963 + 0.4;
      const frac = (i + 0.5) / count;
      const a = i * golden + (rng() - 0.5) * 0.62;
      const elev = (rng() - 0.36) * 1.18;
      const dist = spreadR * (0.12 + 0.64 * Math.sqrt(frac));
      const ox = Math.cos(subA) * subR + Math.cos(a) * Math.cos(elev) * dist;
      const oy = ((sub % 2) - 0.5) * spreadR * 0.16 + Math.sin(elev) * dist * 0.54;
      const oz = Math.sin(subA) * subR + Math.sin(a) * Math.cos(elev) * dist;
      const yaw = a + (rng() - 0.5) * 1.1;
      const pitch = (rng() - 0.42) * 0.92;
      const roll = (rng() - 0.5) * 0.95;
      const q = qFromEulerYXZ(yaw, pitch, roll);
      const len = localLeafLen * lowBoost * (0.72 + 0.56 * rng());
      const wid = len * (0.60 + 0.18 * rng());
      addCuppedLeaflet(b, 0, [ox, oy, oz], q, len, wid, wid * 0.22, true);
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
    protoBuilder: MeshBuilder | null;
    sprigCacheKey: string;
    instances: FoliageInstance[];
    frames: Record<string, {position: V3; normal: V3; up: V3}>;
    height: number;
    spread: number;
    foliage: boolean;
    clampedByBudget: boolean;
  }

  interface NormalizedClearZone {
    minX?: number;
    maxX?: number;
    minZ?: number;
    maxZ?: number;
    clearHeight: number;
    keepFraction: number;
    minKeepHeight: number;
  }

  const inClearZoneXZ = (p: V3, z: TreePruneBounds): boolean =>
    !(
      (z.minX !== undefined && p[0] < z.minX) ||
      (z.maxX !== undefined && p[0] > z.maxX) ||
      (z.minZ !== undefined && p[2] < z.minZ) ||
      (z.maxZ !== undefined && p[2] > z.maxZ)
    );

  const inPruneBox = (p: V3, b: TreePruneBounds): boolean =>
    inClearZoneXZ(p, b) &&
    !(b.minY !== undefined && p[1] < b.minY) &&
    !(b.maxY !== undefined && p[1] > b.maxY);

  const prunePoint = (
    p: V3,
    clearHeight: number | null,
    prune: TreePruneBounds | null,
    clearZones: NormalizedClearZone[] | null = null,
    rng?: () => number,
  ): boolean => {
    if (clearHeight !== null && p[1] < clearHeight) return false;
    if (prune && !inPruneBox(p, prune)) return false;
    if (clearZones) {
      for (const z of clearZones) {
        if (inClearZoneXZ(p, z) && p[1] < z.clearHeight) {
          if (z.keepFraction > 0 && p[1] >= z.minKeepHeight && rng && rng() < z.keepFraction) continue;
          return false;
        }
      }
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
    if (!inPruneBox(start, prune)) return null;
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

    // [height, spreadRatio, forkHeight, gnarl] per habit
    const habitDefs: Record<TreeHabit, [number, number, number, number]> = {
      spreading: [8, 0.95, 0.32, 0.38],
      oval: [7, 0.65, 0.36, 0.24],
      columnar: [9, 0.26, 0.24, 0.1],
      conifer: [10, 0.42, 0.18, 0.1],
      'multi-stem': [5, 0.86, 0.1, 0.34],
      palm: [7, 0.56, 0.86, 0.22],
    };
    const hDef = habitDefs[habit];
    const height = clamp(num(opts.height, hDef[0]), 0.8, 40);
    const spread = clamp(num(opts.spread, height * hDef[1]), 0.3, 40);
    const defaultDiam =
      habit === 'palm'
        ? clamp(height * 0.052, 0.22, 0.55)
        : habit === 'multi-stem'
          ? clamp(height * 0.032, 0.08, 0.35)
          : clamp(height * 0.055, 0.12, 1.4);
    const trunkDiameter = clamp(num(opts.trunkDiameter, defaultDiam), 0.03, 3.0);
    const trunkR = trunkDiameter * 0.5;
    const hasExplicitFork = opts.forkHeight != null && Number.isFinite(Number(opts.forkHeight));
    const forkHeight = clamp(num(opts.forkHeight, hDef[2]), 0.08, 0.9);
    const gnarl = clamp(num(opts.gnarl, hDef[3]), 0, 1);
    const rootFlare = clamp(num(opts.rootFlare, habit === 'palm' ? 1.35 : 1.65), 1, 2.5);
    const barkUvScale = clamp(num(opts.barkUvScale, 1.25), 0.15, 6.0);

    let leanX = 0, leanZ = 0;
    if (Array.isArray(opts.lean) && opts.lean.length >= 2) {
      leanX = clamp(num(opts.lean[0], 0), -height * 0.6, height * 0.6);
      leanZ = clamp(num(opts.lean[1], 0), -height * 0.6, height * 0.6);
    } else if (optNum(opts.lean) !== undefined) {
      leanX = clamp(opts.lean as number, -height * 0.6, height * 0.6);
    }

    const cr = opts.crown;
    const chRaw = optNum(cr?.clearHeight);
    const clearHeight = chRaw !== undefined ? clamp(chRaw, 0, height * 0.92) : null;
    const prune: TreePruneBounds | null = cr?.prune && typeof cr.prune === 'object' ? cr.prune : null;
    const clearZones: NormalizedClearZone[] | null =
      cr && Array.isArray(cr.clearZones) && cr.clearZones.length > 0
        ? cr.clearZones
            .filter((z): z is TreeClearZone => Boolean(z && typeof z === 'object' && optNum(z.clearHeight) !== undefined))
            .map((z) => {
              const ch = clamp(z.clearHeight, 0, height * 0.95);
              return {
                minX: optNum(z.minX), maxX: optNum(z.maxX),
                minZ: optNum(z.minZ), maxZ: optNum(z.maxZ),
                clearHeight: ch,
                keepFraction: clamp(num(z.keepFraction, 0), 0, 1),
                minKeepHeight: clamp(num(z.minKeepHeight, 0), 0, ch),
              };
            })
        : null;
    const zoneClearAt = (p: V3): number | null => {
      if (!clearZones) return null;
      let maxH: number | null = null;
      for (const z of clearZones) {
        if (inClearZoneXZ(p, z) && z.keepFraction === 0 && (maxH === null || z.clearHeight > maxH)) maxH = z.clearHeight;
      }
      return maxH;
    };
    const defaultLeafSize = clamp(Math.min(0.18, spread * 0.14), 0.04, 0.18);
    const lsRaw = optNum(cr?.leafSize);
    const leafSize = lsRaw !== undefined ? clamp(lsRaw, 0.04, 0.55) : defaultLeafSize;
    const cdRaw = optNum(cr?.density);
    const crownDensity = cdRaw !== undefined ? clamp(cdRaw, 0.2, 2.5) : 1.0;
    const sprigNominalScale =
      habit === 'columnar'
        ? clamp(spread * 0.32, 0.30, 0.92)
        : clamp(0.45 + spread * 0.06, 0.45, 1.15);
    const localLeafLen = clamp(leafSize / sprigNominalScale, 0.06, 0.38);
    const crownCloudFactor = clamp(spread / 5.5, 0.55, 2.6);
    const mtRaw = optNum(opts.maxTriangles);
    const maxTriangles = mtRaw !== undefined ? clamp(Math.floor(mtRaw), 120, MAX_TRIS) : null;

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

    const isMulti = habit === 'multi-stem';
    const stemCount = isMulti ? (barkDetail === 'low' ? 3 : 4) : 1;
    const tight = maxTriangles !== null && maxTriangles < (isMulti ? 1800 : 1200);
    const dTier = barkDetail === 'low' ? 0 : barkDetail === 'high' ? 2 : 1;
    const dScale = (b: number, k: number, lo: number, hi: number) => clamp(Math.round(b + trunkDiameter * k), lo, hi);
    const trunkSegs = tight ? 6 : dTier === 0 ? dScale(7, 3, 8, 11) : dTier === 2 ? dScale(14, 11, 16, 28) : dScale(10, 8, 12, 20);
    const limbSegs = dTier === 0 ? 4 : dTier === 2 ? dScale(6, 2.5, 7, 10) : dScale(5, 2, 5, 8);
    const twigSegs = 3 + dTier;
    const trunkSteps = tight ? 6 : dTier === 0 ? 8 : dTier === 2 ? dScale(14, 6, 15, 22) : dScale(10, 4, 11, 16);
    const limbSteps = dTier === 0 ? 4 : dTier === 2 ? 7 : 5;
    const twigSteps = 3 + dTier;
    const trunkRgA = dTier === 0 || habit === 'palm' ? 0 : habit === 'spreading' || habit === 'conifer' ? 0.018 : habit === 'oval' ? 0.013 : 0.008;

    const barkBuilder = createBuilder(1);
    const instances: FoliageInstance[] = [];
    let branchCount = 0;
    const estTrunkTris = trunkSegs * (trunkSteps + 1) * stemCount * 2;
    const trunkOpts = (
      rf: number,
      extra?: {flutes?: number; ringFreq?: number; ringAmp?: number; uOff?: number; vOff?: number},
    ) => ({
      rootFlare: rf, flutePhase: rng() * TAU, groundBottom: true, uvS: barkUvScale, rgA: trunkRgA, ao: 1 as const, ...extra,
    });
    const budgetBranches =
      maxTriangles !== null
        ? Math.max(2, Math.floor(Math.max(0, maxTriangles * 0.55 - estTrunkTris) / Math.max(24, limbSegs * (limbSteps + 1) * 2)))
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
      if (!prunePoint(p, clearHeight, prune, clearZones, rng)) return;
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
      branchOrder = 1,
    ): {pts: V3[]; tip: V3; tipDir: V3; pruned: boolean; tipRadius: number} => {
      let d = v3Norm(dir);
      // Bias direction upward when starting or reaching below global clearHeight or a strict clearZone.
      const midEst: V3 = [start[0] + d[0] * len * 0.5, start[1] + d[1] * len * 0.5, start[2] + d[2] * len * 0.5];
      const estTip: V3 = [start[0] + d[0] * len, start[1] + d[1] * len, start[2] + d[2] * len];
      const zS = zoneClearAt(start);
      const zM = zoneClearAt(midEst);
      const zT = zoneClearAt(estTip);
      let zClear: number | null = zS;
      if (zM !== null && (zClear === null || zM > zClear)) zClear = zM;
      if (zT !== null && (zClear === null || zT > zClear)) zClear = zT;
      const effClear =
        clearHeight !== null && zClear !== null
          ? Math.max(clearHeight, zClear)
          : clearHeight ?? zClear;
      if (effClear !== null && start[1] + d[1] * len < effClear) {
        const minUp = clamp((effClear - start[1]) / Math.max(0.4, len), 0.14, 0.95);
        d = v3Norm([d[0], Math.max(d[1], minUp), d[2]]);
      }
      const side = v3Norm(v3Cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      const up = v3Norm(v3Cross(side, d));
      const c1 = (rng() - 0.5) * crook * len * 0.38;
      const c2 = (rng() - 0.5) * crook * len * 0.32;
      const u1 = (rng() - 0.4) * crook * len * 0.24;
      let rawP3 = v3Add(v3Add(start, v3Scale(d, len)), [0, liftEnd, 0]);
      // Prevent bare woody limbs from poking below a strict (keepFraction===0) clearZone ceiling.
      const tipZoneClear = zoneClearAt(rawP3);
      if (tipZoneClear !== null && rawP3[1] < tipZoneClear) {
        if (start[1] + len * 0.92 < tipZoneClear) {
          return {pts: [start, start], tip: start, tipDir: d, pruned: true, tipRadius: rStart};
        }
        rawP3 = [rawP3[0], tipZoneClear + 0.08, rawP3[2]];
      }
      const p3 = clipPointFromStart(start, rawP3, prune);
      if (!p3 || v3Len(v3Sub(p3, start)) < 0.05) {
        return {pts: [start, start], tip: start, tipDir: d, pruned: true, tipRadius: rStart};
      }
      const effScale = clamp(v3Len(v3Sub(p3, start)) / Math.max(0.05, v3Len(v3Sub(rawP3, start))), 0.1, 1);
      const wasClipped = effScale < 0.98;
      const rawP1 = v3Add(v3Add(v3Add(start, v3Scale(d, len * 0.36 * effScale)), v3Scale(side, c1 * effScale)), v3Scale(up, u1 * effScale));
      const rawP2 = v3Add(v3Add(v3Add(start, v3Scale(d, len * 0.72 * effScale)), v3Scale(side, c2 * effScale)), v3Scale(up, (u1 * 0.5 + liftEnd * 0.4) * effScale));
      const p1 = clipPointFromStart(start, rawP1, prune) ?? v3Add(start, v3Scale(v3Sub(p3, start), 0.36));
      const p2 = clipPointFromStart(start, rawP2, prune) ?? v3Add(start, v3Scale(v3Sub(p3, start), 0.72));
      const pts: V3[] = [start, p1, p2, p3];
      // Taper clipped leaders smoothly into slender tips instead of terminating as blunt stubs.
      const effREnd = wasClipped ? Math.min(rEnd, Math.max(0.008, rStart * 0.22)) : rEnd;
      const res = addSplineTube(barkBuilder, 0, pts, rStart, effREnd, segs, steps, {
        uvS: barkUvScale,
        ao: 2,
        ...limbUvOff(seed, branchOrder, branchCount),
      });
      branchCount++;
      return {pts, tip: res.tipPos, tipDir: res.tipDir, pruned: false, tipRadius: effREnd};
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
        Math.max(trunkSteps, 10),
        trunkOpts(rootFlare, {
          flutes: 4,
          ringFreq: Math.max(8, Math.round(stipeH * 2.5)),
          ringAmp: 0.045,
        }),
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
        {uvS: barkUvScale, ao: 2, ...limbUvOff(seed, 1, 0)},
      );
      const crownBase = v3Add(trunkTopPos, [0, height * 0.045, 0]);
      if (foliage) {
        const baseFronds = detail === 'low' ? 12 : detail === 'high' ? 20 : 15;
        const frondCount = Math.round(clamp(baseFronds * crownDensity, 6, 26));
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
          const outerPos: V3 = [
            pos[0] + Math.sin(yaw) * lenScale * 0.65,
            pos[1] - Math.sin(pitch) * lenScale * 0.26,
            pos[2] + Math.cos(yaw) * lenScale * 0.65,
          ];
          if (
            prunePoint(pos, clearHeight, prune, clearZones, rng) &&
            prunePoint(outerPos, clearHeight, prune, clearZones, rng)
          ) {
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
      addSplineTube(barkBuilder, 0, leaderPts, trunkR, Math.max(0.015, trunkR * 0.12), trunkSegs, trunkSteps, trunkOpts(rootFlare));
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
          const padScale = clamp(spread * 0.44 * (1 - wf * 0.45), 0.5, 3.0) * (detail === 'low' ? 1.12 : 1.0);
          // Place overlapping needle-spray pads along the bough + tip
          if (crownDensity >= 0.55) {
            addFoliageCluster(evalCatmullRom(pts, 0.36), padScale * 0.88, dir, wf > 0.65 ? 1 : 0);
          }
          addFoliageCluster(evalCatmullRom(pts, 0.7), padScale * 0.96, dir, wf > 0.55 ? 2 : 1);
          addFoliageCluster(tip, padScale, dir, wf > 0.45 ? 2 : 1);
          if (crownDensity > 1.35) {
            addFoliageCluster(evalCatmullRom(pts, 0.52), padScale * 0.92, dir, wf > 0.55 ? 2 : 1);
          }
        }
      }
      // Apical leader crown tuft
      addFoliageCluster([leanX, height * 0.95, leanZ], clamp(spread * 0.24, 0.4, 1.4), [0, 1, 0], 2);
    } else {
      // Broadleaf habits: spreading, oval, columnar, multi-stem.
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
        const r1 = Math.max(0.006, r0 * (order === maxOrder ? 0.24 : 0.56));
        const lift = habit === 'spreading' ? len * 0.12 : habit === 'columnar' ? len * 0.2 : len * 0.08;
        const {pts, tip, tipDir, pruned, tipRadius} = growLimbSpline(start, dir, len, r0, r1, limbGnarl, segs, steps, lift, order);
        if (pruned) return;

        if (order >= maxOrder) {
          if (withFoliage) {
            const lowScaleBoost = detail === 'low' && !forBakedGeometry ? 1.12 : 1.0;
            const clusterBase = sprigNominalScale * lowScaleBoost;
            addFoliageCluster(tip, clusterBase, tipDir);
            if (crownDensity >= 0.4) {
              addFoliageCluster(evalCatmullRom(pts, 0.62), clusterBase * 0.9, tipDir);
            }
            // At detail:'low', maxOrder drops from 3->2 (~3x fewer terminal twigs), so compensate
            // per-tip cloud count & radial fill so background trees remain lush at low tri cost.
            const rawExtra = forBakedGeometry
              ? detail === 'low'
                ? Math.min(2, Math.max(0, Math.round(0.6 * crownDensity)))
                : Math.min(3, Math.max(0, Math.round(1.0 * crownDensity)))
              : Math.min(
                  detail === 'low' ? 14 : detail === 'high' ? 16 : 12,
                  Math.max(
                    0,
                    Math.round(
                      (detail === 'low' ? 5.5 : detail === 'high' ? 5.0 : 3.5) *
                        crownCloudFactor *
                        crownDensity,
                    ),
                  ),
                );
            for (let k = 0; k < rawExtra; k++) {
              const ang = k * 2.399963229728653 + rng() * 0.85;
              const frac = (k + 0.5) / Math.max(1, rawExtra);
              const radMult = detail === 'low' ? 0.96 : 0.82;
              const rad = clusterBase * (0.48 + radMult * Math.sqrt(frac));
              const dy = (rng() - 0.32) * rad * 0.58;
              const anchor =
                k % 3 === 2
                  ? evalCatmullRom(pts, (detail === 'low' ? 0.38 : 0.58) + rng() * 0.42)
                  : tip;
              const offPos: V3 = [
                anchor[0] + Math.cos(ang) * rad,
                anchor[1] + dy,
                anchor[2] + Math.sin(ang) * rad,
              ];
              addFoliageCluster(offPos, clusterBase * (0.78 + 0.32 * rng()), tipDir);
            }
          }
          return;
        }

        // Mid-branch foliage on secondary limbs (and order-1 boughs at detail:'low') for lush interior canopy depth
        if (withFoliage && (order >= 2 || (detail === 'low' && order === 1 && !forBakedGeometry))) {
          const clusterBase = sprigNominalScale * 0.92;
          if (crownDensity >= 0.45) {
            addFoliageCluster(evalCatmullRom(pts, 0.72), clusterBase, tipDir);
          }
          if (!forBakedGeometry) {
            const baseMid = crownCloudFactor > 1.7 ? 2 : 1;
            const midCount = Math.min(4, Math.max(0, Math.round(baseMid * crownDensity)));
            for (let k = 0; k < midCount; k++) {
              const ang = rng() * TAU;
              const rad = clusterBase * (0.45 + 0.45 * rng());
              const anchor = evalCatmullRom(pts, 0.48 + (k / Math.max(1, midCount)) * 0.38);
              addFoliageCluster(
                [anchor[0] + Math.cos(ang) * rad, anchor[1] + (rng() - 0.25) * rad * 0.45, anchor[2] + Math.sin(ang) * rad],
                clusterBase * (0.82 + 0.26 * rng()),
                tipDir,
              );
            }
          }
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
        // Encourage upward phototropism (stronger if below global clearHeight or a strict clearZone)
          const zSpawn = zoneClearAt(spawnPt);
          const effSpawnClear =
            clearHeight !== null && zSpawn !== null
              ? Math.max(clearHeight, zSpawn)
              : clearHeight ?? zSpawn;
          const upBias =
            habit === 'columnar'
              ? 0.45
              : effSpawnClear !== null && spawnPt[1] < effSpawnClear + 0.5
                ? 0.55
                : 0.18;
          childDir = v3Norm([childDir[0], childDir[1] + upBias, childDir[2]]);
          const childLen = len * (0.58 + 0.18 * rng());
          const childR = Math.max(0.006, lerp(r0, tipRadius, spawnT) * 0.72);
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
          ? hasExplicitFork
            ? baseForkY
            : height * (0.34 + 0.14 * rng())
          : habit === 'columnar'
            ? height * 0.82
            : habit === 'oval'
              ? hasExplicitFork
                ? baseForkY
                : height * 0.58
              : baseForkY;
        const topSpread = isMulti ? spread * 0.16 : 0;
        // Damp lower-trunk S-wiggle (0.45x of branch gnarl) so mature boles stay sturdy while limbs keep full gnarl.
        const wiggleScale = Math.min(height, stemTopH * 2.5) * 0.045;
        const w1x = (rng() - 0.5) * gnarl * wiggleScale * 0.75;
        const w1z = (rng() - 0.5) * gnarl * wiggleScale * 0.75;
        const w2x = (rng() - 0.5) * gnarl * wiggleScale;
        const w2z = (rng() - 0.5) * gnarl * wiggleScale;
        // Apply `lean` directly at the crown fork (`stemTopH`) for spreading/oval/multi-stem
        // broadleaf trunks (clamped against stemTopH so low forks stay physically plausible);
        // columnar trunks reach ~82% of height so scale proportionally along the leader.
        const forkMaxLean = Math.min(height * 0.6, Math.max(0.25, stemTopH * 1.6));
        const stemLeanX =
          habit === 'columnar'
            ? leanX * (stemTopH / height)
            : clamp(leanX, -forkMaxLean, forkMaxLean);
        const stemLeanZ =
          habit === 'columnar'
            ? leanZ * (stemTopH / height)
            : clamp(leanZ, -forkMaxLean, forkMaxLean);
        const topPt: V3 = [
          stemLeanX + Math.cos(stemAz) * topSpread,
          stemTopH,
          stemLeanZ + Math.sin(stemAz) * topSpread,
        ];
        const pts: V3[] = [
          startPt,
          [lerp(startPt[0], topPt[0], 0.32) + w1x, stemTopH * 0.32, lerp(startPt[2], topPt[2], 0.32) + w1z],
          [lerp(startPt[0], topPt[0], 0.68) + w2x, stemTopH * 0.68, lerp(startPt[2], topPt[2], 0.68) + w2z],
          topPt,
        ];
        const stemR0 = isMulti ? trunkR * (0.78 + 0.25 * rng()) : trunkR;
        const stemR1 = stemR0 * (habit === 'columnar' ? 0.25 : 0.62);
        const res = addSplineTube(
          barkBuilder,
          0,
          pts,
          stemR0,
          stemR1,
          trunkSegs,
          trunkSteps,
          trunkOpts(isMulti ? Math.min(rootFlare, 1.35) : rootFlare, s > 0 ? limbUvOff(seed, 0, s) : undefined),
        );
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

    // Compute foliage prototype (with per-install cache key for instanced `createTree` reuse)
    const qLeafBin = Math.round(localLeafLen * 100);
    const qLeafLen = qLeafBin / 100;
    const sprigCacheKey = `${habit}|${leafDetail}|${
      habit === 'palm' || habit === 'conifer' ? 0 : qLeafBin
    }`;
    const protoSeed = forBakedGeometry
      ? seed
      : (() => {
          let h = 2166136261 >>> 0;
          for (let i = 0; i < sprigCacheKey.length; i++) {
            h ^= sprigCacheKey.charCodeAt(i);
            h = Math.imul(h, 16777619) >>> 0;
          }
          return h || 1;
        })();
    const canReuseCachedSprig = !forBakedGeometry && typeof InstancedMesh === 'function' && sprigGeomCache.has(sprigCacheKey);
    const protoBuilder = canReuseCachedSprig
      ? null
      : habit === 'palm'
        ? buildPalmFrondProto(leafDetail)
        : habit === 'conifer'
          ? buildNeedleSprayProto(leafDetail, protoSeed)
          : buildLeafSprigProto(
              leafDetail,
              protoSeed,
              forBakedGeometry ? localLeafLen : qLeafLen,
              forBakedGeometry,
            );

    // If building baked single BufferGeometry (`TreeGeometry`) or enforcing tight maxTriangles,
    // trim instance count deterministically if needed so triangle count stays within budget.
    if (forBakedGeometry && foliage && instances.length > 0 && protoBuilder) {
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
      cx = trunkTopPos[0];
      cy = Math.max(trunkTopPos[1], height * 0.65);
      cz = trunkTopPos[2];
      maxY = height;
    }

    const frames: Record<string, {position: V3; normal: V3; up: V3}> = {
      base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
      trunkTop: {position: [trunkTopPos[0], trunkTopPos[1], trunkTopPos[2]], normal: [0, 1, 0], up: [0, 0, 1]},
      canopyCenter: {position: [cx, cy, cz], normal: [0, 1, 0], up: [0, 0, 1]},
      canopyTop: {position: [cx, maxY, cz], normal: [0, 1, 0], up: [0, 0, 1]},
    };

    return {
      habit,
      barkBuilder,
      protoBuilder,
      sprigCacheKey,
      instances,
      frames,
      height,
      spread,
      foliage,
      clampedByBudget,
    };
  };

  // Bounded per-install cache of shared instanced foliage sprig BufferGeometries
  // keyed by (habit, leafDetail, quantized localLeafLen) so multi-tree scenes
  // deduplicate foliage vertex buffers cleanly without leaking across sandboxes.
  const SPRIG_CACHE_MAX = 32;
  // tslint:disable-next-line:no-any
  const sprigGeomCache = new Map<string, any>();

  // Custom bark materials (e.g. textured `MeshStandardMaterial({map})`) keep the trunk's neutral
  // `COLOR_0` vertex AO: one `vertexColors: true` clone per source material (shared across trees),
  // so three.js, glTF runtimes (COLOR_0 × baseColorTexture × factor), and USDZ all darken
  // crotches/bases without callers hand-cloning. Opt out with `userData.vertexAO = false`.
  // tslint:disable-next-line:no-any
  const barkAOClones = new WeakMap<object, any>();
  // tslint:disable-next-line:no-any
  const withBarkVertexAO = (mat: any, geom: any): any => {
    if (
      !mat ||
      typeof mat !== 'object' ||
      Array.isArray(mat) ||
      mat.vertexColors === true ||
      mat.userData?.vertexAO === false ||
      !geom?.attributes?.color ||
      typeof mat.clone !== 'function'
    ) {
      return mat;
    }
    let clone = barkAOClones.get(mat);
    if (!clone) {
      clone = mat.clone();
      clone.vertexColors = true;
      clone.name = mat.name;
      clone.userData = {...(mat.userData || {}), vertexAOFrom: mat.uuid};
      clone.needsUpdate = true;
      barkAOClones.set(mat, clone);
    }
    return clone;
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
    if (src.col && !db.col) db.col = new Array<number>(db.pos.length).fill(1);
    const sc = src.col;
    const dc = db.col;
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
      if (dc) {
        if (sc) dc.push(sc[i3], sc[i3 + 1], sc[i3 + 2]);
        else dc.push(1, 1, 1);
      }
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
      if (data.foliage && data.instances.length > 0 && data.protoBuilder) {
        const protoBk = data.protoBuilder.buckets[0];
        for (let i = 0; i < data.instances.length; i++) {
          const inst = data.instances[i];
          appendTransformedBucket(out, 1, protoBk, inst.pos, inst.quat, inst.scale);
        }
      }
      out.applyTo(this);
      this.userData = {
        materialSlots: data.foliage && data.instances.length > 0 ? ['bark', 'foliage'] : ['bark'],
        frames: data.frames,
        asset: {id: 'tree/' + data.habit, fit: 'contain', anchor: 'bottom'},
      };
      if (data.clampedByBudget) {
        kd(this, 'THREE.Landscape.TreeGeometry', 'Geometry detail was scaled down to satisfy maxTriangles budget.');
      }
    }
  }

  // Neutral-albedo procedural bark helper (optional peer: falls back cleanly when three-live-procedural is absent).
  // Uses one shared neutral base so all 6 habits share <= 3 embedded images / 1 deferred recipe while tinting via `color`.
  // tslint:disable-next-line:no-any
  const lookupProceduralBark = (): ((opts?: any) => any) | null => {
    // tslint:disable-next-line:no-any
    let pt: any = reg?.authorNamespace?.ProceduralTexture;
    if (!pt) {
      try {
        if ('ProceduralTexture' in threeNs) pt = threeNs.ProceduralTexture;
      } catch {}
    }
    return pt && typeof pt.bark === 'function' ? pt.bark : null;
  };

  const defaultTreePalette = (habit: TreeHabit): {bark: number; tones: [number, number, number]} => {
    switch (habit) {
      case 'conifer':
        return {bark: 0x90664c, tones: [0x2a4530, 0x3f6145, 0x628562]};
      case 'columnar':
        return {bark: 0x806c59, tones: [0x2f4b32, 0x456847, 0x6c9067]};
      case 'palm':
        return {bark: 0xb0967b, tones: [0x3e5c2d, 0x5a7f40, 0x89ab60]};
      case 'multi-stem':
        return {bark: 0xb5a593, tones: [0x3f5834, 0x5b7a4a, 0x88a668]};
      case 'oval':
        return {bark: 0x8c7865, tones: [0x3a542f, 0x547443, 0x82a260]};
      case 'spreading':
      default:
        return {bark: 0x84705d, tones: [0x364f2c, 0x4f6e3e, 0x7e9d5d]};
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
      const ptBark = materials?.bark ? null : lookupProceduralBark();
      // tslint:disable-next-line:no-any
      let barkMaps: any = null;
      if (ptBark) {
        try {
          const m = ptBark({color: 0xe2e0dc, color2: 0x585552, roughness: 0.92});
          if (m && typeof m === 'object' && m.map) barkMaps = m;
        } catch {}
      }
      const barkMat = materials?.bark
        ? withBarkVertexAO(materials.bark, barkGeom)
        : barkMaps
          ? new MeshStandardMaterial({
              color: pal.bark,
              ...barkMaps,
              roughness: barkMaps.roughnessMap ? 1.0 : 0.92,
              metalness: 0.0,
              vertexColors: true,
            })
          : new MeshStandardMaterial({color: pal.bark, roughness: 0.92, metalness: 0.0, vertexColors: true});
      const trunkMesh = new Mesh(barkGeom, barkMat);
      trunkMesh.name = 'Trunk';

      const grp = new Group();
      grp.name = 'Tree_' + data.habit;
      grp.add(trunkMesh);

      if (data.foliage && data.instances.length > 0) {
        // tslint:disable-next-line:no-any
        let protoGeom: any = null;
        if (typeof InstancedMesh === 'function') {
          protoGeom = sprigGeomCache.get(data.sprigCacheKey) ?? null;
          if (!protoGeom && data.protoBuilder) {
            protoGeom = new BufferGeometry();
            data.protoBuilder.applyTo(protoGeom);
            // Tag as shared template so AOBaker clones before mutating vertex colors/subdivision,
            // and evict from cache if a caller explicitly disposes the geometry.
            protoGeom.userData = {...(protoGeom.userData || {}), __sharedSprigTemplate: true};
            const cacheKey = data.sprigCacheKey;
            const origDispose = protoGeom.dispose;
            if (typeof origDispose === 'function') {
              try {
                Object.defineProperty(protoGeom, 'dispose', {
                  configurable: true,
                  writable: true,
                  value() {
                    if (sprigGeomCache.get(cacheKey) === protoGeom) {
                      sprigGeomCache.delete(cacheKey);
                    }
                    return origDispose.call(this);
                  },
                });
              } catch {
                // Non-extensible sandbox geometry instances still share safely.
              }
            }
            if (sprigGeomCache.size >= SPRIG_CACHE_MAX) {
              const oldest = sprigGeomCache.keys().next().value;
              if (oldest !== undefined) sprigGeomCache.delete(oldest);
            }
            sprigGeomCache.set(cacheKey, protoGeom);
          }
        }

        // Split instances into up to 3 tone buckets for natural canopy depth.
        const toneBuckets: FoliageInstance[][] = [[], [], []];
        for (let i = 0; i < data.instances.length; i++) {
          toneBuckets[data.instances[i].tone].push(data.instances[i]);
        }

        const userFol = materials?.foliage;
        const toneNames = ['FoliageShadow', 'FoliageMid', 'FoliageSun'];
        const toneRoughness = [0.88, 0.84, 0.76];

        for (let t = 0; t < 3; t++) {
          const list = toneBuckets[t];
          if (list.length === 0) continue;
          const mat =
            Array.isArray(userFol) && userFol.length > 0
              ? userFol[Math.min(t, userFol.length - 1)]
              : !Array.isArray(userFol) && userFol
                ? userFol
                : new MeshStandardMaterial({color: pal.tones[t], roughness: toneRoughness[t], metalness: 0.0});
          if (typeof InstancedMesh === 'function' && protoGeom) {
            const instMesh = new InstancedMesh(protoGeom, mat, list.length);
            instMesh.name = toneNames[t];
            for (let i = 0; i < list.length; i++) {
              const it = list[i];
              writeTrsMatrix(instMesh, i, it.pos[0], it.pos[1], it.pos[2], it.quat, it.scale[0], it.scale[1], it.scale[2]);
            }
            if (instMesh.instanceMatrix) instMesh.instanceMatrix.needsUpdate = true;
            grp.add(instMesh);
          } else if (data.protoBuilder) {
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
          {groundBottom: true, ...(s > 0 ? limbUvOff(seed, 0, s) : undefined)},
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
        materialSlots: res.kind === 'shrub' ? ['foliage', 'bark'] : ['foliage'],
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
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
        if (typeof InstancedMesh === 'function') {
          const instMesh = new InstancedMesh(protoGeom, meshMat, list.length);
          instMesh.name = toneNames[t];
          for (let i = 0; i < list.length; i++) {
            const p = list[i];
            writeTrsMatrix(instMesh, i, p.x, p.y, p.z, qFromEulerYXZ(p.yaw, p.tiltX, p.tiltZ), p.scale, p.scale, p.scale);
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
          base: {position: [cx, baseY, cz], normal: [0, -1, 0], up: [0, 0, 1]},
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
  // 3. TerrainGeometry & createTerrainGroup (+ composable radialSkirt)
  // =========================================================================
  const emitRadialSkirt = (
    b: MeshBuilder,
    matIdx: number,
    lotHalfW: number,
    lotHalfD: number,
    defaultBaseY: number,
    skirtInput: boolean | TerrainRadialSkirtOptions,
    uvScale: number,
    detail: 'low' | 'medium' | 'high',
    elevFn: ((x: number, z: number) => number) | null,
  ): {innerRadius: number; outerRadius: number; reliefHeight: number} => {
    const so: TerrainRadialSkirtOptions =
      skirtInput && typeof skirtInput === 'object' ? skirtInput : {};
    const minHalf = Math.min(lotHalfW, lotHalfD);
    const defInner = Math.max(1.0, Math.hypot(lotHalfW, lotHalfD) * 1.02);
    const innerR = clamp(num(so.innerRadius, defInner), 0.5, 400);
    const outerR = clamp(num(so.outerRadius, Math.max(innerR * 3.5, 65)), innerR + 1.0, 1000);
    // Anchor ring 0 strictly inside the rectangular lot inradius (tucked under the perimeter
    // earth skirt) so there is zero open void on any rectangular lot (even 24x12), while
    // `innerR` acts as the relief-onset radius outside the lot perimeter.
    const r0 = Math.min(innerR, Math.max(0.5, minHalf * 0.85));
    const relief = clamp(num(so.reliefHeight, 3.2), 0, 80);
    const falloff = clamp(num(so.falloff, 1.6), 0.5, 4.0);
    const defRings = detail === 'low' ? 6 : detail === 'high' ? 16 : 10;
    const defSegs = detail === 'low' ? 24 : detail === 'high' ? 48 : 36;
    const rings = clamp(Math.floor(num(so.rings, defRings)), 2, 32);
    const segs = clamp(Math.floor(num(so.segments, defSegs)), 12, 96);
    const seed = Math.floor(num(so.seed, 1));
    const baseY = num(so.baseElevation, defaultBaseY);

    // Deterministic organic low-frequency hill harmonics (zero Math.random)
    const rng = createRng(seed ^ 0x47a91);
    const harm: Array<[number, number, number, number, number]> = [];
    const angFreqs = [2, 3, 4, 5, 7];
    const weights = [0.42, 0.28, 0.16, 0.09, 0.05];
    for (let hi = 0; hi < angFreqs.length; hi++) {
      harm.push([
        angFreqs[hi],
        0.65 + rng() * 1.4,
        rng() * TAU,
        rng() * TAU,
        weights[hi],
      ]);
    }
    const smoothstep = (e0: number, e1: number, x: number): number => {
      const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    };

    const hasBridge = innerR > r0 + 0.05;
    const bridgeRings = hasBridge ? Math.max(1, Math.min(2, Math.floor(rings * 0.25))) : 0;
    const outerRings = Math.max(1, rings - bridgeRings);
    const ringCount = rings + 1;
    const radii = new Float64Array(ringCount);
    for (let ri = 0; ri < ringCount; ri++) {
      if (bridgeRings > 0 && ri <= bridgeRings) {
        radii[ri] = lerp(r0, innerR, ri / bridgeRings);
      } else {
        const u = (ri - bridgeRings) / outerRings;
        radii[ri] = lerp(hasBridge ? innerR : r0, outerR, Math.pow(u, 1.35));
      }
    }

    const xs = new Float64Array(ringCount * segs);
    const ys = new Float64Array(ringCount * segs);
    const zs = new Float64Array(ringCount * segs);
    // Tuck inner ring 12 cm below lot grade (inside default 0.6 m perimeter earth skirt)
    // so the context skirt never forms a flat coplanar ring overlapping lot props (TL308).
    const innerDrop = 0.12;
    const tuckAtInner = hasBridge ? innerDrop - 0.015 : innerDrop;
    for (let ri = 0; ri < ringCount; ri++) {
      const isBridge = bridgeRings > 0 && ri <= bridgeRings;
      const uBridge = bridgeRings > 0 ? ri / bridgeRings : 0;
      const u = isBridge ? 0 : (ri - bridgeRings) / outerRings;
      const r = radii[ri];
      const env = isBridge ? 0 : smoothstep(0, 0.35, u) * Math.pow(u, falloff * 0.5);
      const rimEase = isBridge ? 1 : 1 - 0.15 * smoothstep(0.82, 1.0, u);
      for (let si = 0; si < segs; si++) {
        const th = (si / segs) * TAU;
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        let y: number;
        if (isBridge) {
          y = baseY - innerDrop + 0.015 * uBridge;
        } else {
          let hSum = 0;
          for (let hi = 0; hi < harm.length; hi++) {
            const [af, rf, phA, phR, w] = harm[hi];
            const wave = Math.sin(th * af + phA) * Math.cos(u * Math.PI * rf + phR);
            hSum += w * (0.5 + 0.5 * wave);
          }
          // Subtle angular undulation beyond innerR ensures organic low-poly slope (never a flat shelf)
          const baseLift =
            relief > 1e-4 ? smoothstep(0, 0.25, u) * (tuckAtInner + 0.14 * (0.4 + 0.6 * hSum)) : 0;
          y = baseY - tuckAtInner + baseLift + relief * env * rimEase * hSum;
          if (elevFn) {
            y += (num(elevFn(x, z), baseY) - baseY) * env;
          }
        }
        if (Math.abs(x) <= lotHalfW + 0.15 && Math.abs(z) <= lotHalfD + 0.15 && y > baseY - 0.06) {
          y = baseY - innerDrop;
        }
        const idx = ri * segs + si;
        xs[idx] = x;
        ys[idx] = y;
        zs[idx] = z;
      }
    }

    const bk = b.getBucket(matIdx);
    const baseVert = bk.pos.length / 3;
    const invUv = 1 / Math.max(0.05, uvScale);
    for (let ri = 0; ri < ringCount; ri++) {
      const riPrev = ri > 0 ? ri - 1 : 0;
      const riNext = ri < rings ? ri + 1 : rings;
      for (let si = 0; si < segs; si++) {
        const siPrev = (si + segs - 1) % segs;
        const siNext = (si + 1) % segs;
        const idx = ri * segs + si;
        const iR0 = riPrev * segs + si;
        const iR1 = riNext * segs + si;
        const iT0 = ri * segs + siPrev;
        const iT1 = ri * segs + siNext;
        // Tangential vector along +theta (tVec) and radial outward vector (rVec):
        // tVec × rVec points +Y upward (matches winding `(a, d, c), (a, c, b)`).
        const tx = xs[iT1] - xs[iT0];
        const ty = ys[iT1] - ys[iT0];
        const tz = zs[iT1] - zs[iT0];
        const rx = xs[iR1] - xs[iR0];
        const ry = ys[iR1] - ys[iR0];
        const rz = zs[iR1] - zs[iR0];
        const n = v3Norm(v3Cross([tx, ty, tz], [rx, ry, rz]), [0, 1, 0]);
        b.pushVert(bk, [xs[idx], ys[idx], zs[idx]], n, xs[idx] * invUv, zs[idx] * invUv);
      }
    }
    for (let ri = 0; ri < rings; ri++) {
      for (let si = 0; si < segs; si++) {
        const sn = (si + 1) % segs;
        const a = baseVert + ri * segs + si;
        const b1 = baseVert + (ri + 1) * segs + si;
        const c = baseVert + (ri + 1) * segs + sn;
        const d = baseVert + ri * segs + sn;
        // Strictly +Y outward winding: (a, d, c), (a, c, b1)
        bk.idx.push(a, d, c, a, c, b1);
      }
    }
    return {innerRadius: innerR, outerRadius: outerR, reliefHeight: relief};
  };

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

    const wantRadialSkirt = Boolean(opts.radialSkirt);
    const contextMatIdx = skirtDepth > 0 ? 2 : 1;
    const b = createBuilder((skirtDepth > 0 ? 2 : 1) + (wantRadialSkirt ? 1 : 0));
    const topBk = b.getBucket(0);
    const dxStep = width / segX;
    const dzStep = depth / segZ;

    // Top terrain surface with finite-difference smooth outward +Y normals
    const topPos = topBk.pos;
    const topNorm = topBk.norm;
    const topUv = topBk.uv;
    const halfW = width * 0.5;
    const halfD = depth * 0.5;
    const invUv = 1 / uvScale;
    for (let iz = 0; iz < rows; iz++) {
      const z = gridZ[iz];
      const vz = (z + halfD) * invUv;
      const rOff = iz * cols;
      const rU = (iz > 0 ? iz - 1 : 0) * cols;
      const rD = (iz < segZ ? iz + 1 : segZ) * cols;
      const sz = (iz === 0 || iz === segZ ? 1 : 2) * dzStep;
      for (let ix = 0; ix < cols; ix++) {
        const x = gridX[ix];
        const y = gridY[rOff + ix];
        const yL = gridY[rOff + (ix > 0 ? ix - 1 : 0)];
        const yR = gridY[rOff + (ix < segX ? ix + 1 : segX)];
        const yU = gridY[rU + ix];
        const yD = gridY[rD + ix];
        const sx = (ix === 0 || ix === segX ? 1 : 2) * dxStep;
        const dydx = (yR - yL) / sx;
        const dydz = (yD - yU) / sz;
        const invL = 1 / Math.sqrt(dydx * dydx + 1 + dydz * dydz);
        topPos.push(x, y, z);
        topNorm.push(-dydx * invL, invL, -dydz * invL);
        topUv.push((x + halfW) * invUv, vz);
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

    let edgeSum = 0;
    let edgeCount = 0;
    for (let ix = 0; ix < cols; ix++) {
      edgeSum += gridY[ix] + gridY[segZ * cols + ix];
      edgeCount += 2;
    }
    for (let iz = 1; iz < segZ; iz++) {
      edgeSum += gridY[iz * cols] + gridY[iz * cols + segX];
      edgeCount += 2;
    }
    const avgEdgeY = edgeCount > 0 ? edgeSum / edgeCount : 0;

    let radialMeta: {innerRadius: number; outerRadius: number; reliefHeight: number} | undefined;
    if (wantRadialSkirt && opts.radialSkirt) {
      radialMeta = emitRadialSkirt(
        b,
        contextMatIdx,
        halfW,
        halfD,
        avgEdgeY,
        opts.radialSkirt,
        uvScale,
        detail,
        elevFn,
      );
    }

    b.applyTo(this);
    const centerY = evalY(segX * 0.5, segZ * 0.5, 0, 0);
    const tSlots = skirtDepth > 0 ? ['surface', 'skirt'] : ['surface'];
    if (wantRadialSkirt) tSlots.push('context');
    this.userData = {
      materialSlots: tSlots,
      xr: {navigable: 'walkable'},
      frames: {
        base: {position: [0, centerY, 0], normal: [0, -1, 0], up: [0, 0, 1]},
        minCorner: {position: [-width * 0.5, gridY[0], -depth * 0.5], normal: [0, 1, 0], up: [0, 0, 1]},
        maxCorner: {position: [width * 0.5, gridY[rows * cols - 1], depth * 0.5], normal: [0, 1, 0], up: [0, 0, 1]},
      },
      elevationRange: [minY, maxY],
      edgeElevation: avgEdgeY,
      ...(radialMeta ? {radialSkirt: radialMeta} : {}),
    };
    if (clampedByBudget) {
      kd(this, 'THREE.Landscape.TerrainGeometry', 'Terrain grid segments were reduced to satisfy maxTriangles budget.');
    }
    }
  }

  let terrainSeq = 0;
  // tslint:disable-next-line:no-any
  const createTerrainGroup = (options?: TerrainGroupOptions, materialSpec?: any): any =>
    vGrp('THREE.Landscape.createTerrainGroup', options, TERRAIN_GROUP_KEYS, {detail: DETAIL_ENUM}, () => {
      const opts: TerrainGroupOptions = options && typeof options === 'object' ? options : {};
      const tName =
        typeof opts.name === 'string' && opts.name.trim()
          ? opts.name.trim().slice(0, 64)
          : `Terrain${++terrainSeq}`;
      const grp = new Group();
      grp.name = tName;

      // Build inner navigable lot terrain without merging the horizon skirt
      const lotOpts: TerrainOptions = {...opts, radialSkirt: false};
      const lotGeom = new TerrainGeometry(lotOpts);
      const lotMesh = new Mesh(lotGeom, materials(lotGeom, materialSpec));
      lotMesh.name = `${tName}_lot`;
      lotMesh.receiveShadow = true;
      grp.add(lotMesh);

      let radialMeta: {innerRadius: number; outerRadius: number; reliefHeight: number} | undefined;
      if (opts.radialSkirt) {
        const detail = detailVal(opts.detail);
        const width = clamp(num(opts.width, 20), 0.5, 500);
        const depth = clamp(num(opts.depth, 20), 0.5, 500);
        const uvScale = clamp(num(opts.uvScale, 2.0), 0.05, 100);
        const elevFn = typeof opts.elevationFn === 'function' ? opts.elevationFn : null;
        const lotBaseY = Array.isArray(lotGeom.userData?.frames?.base?.position)
          ? num(lotGeom.userData.frames.base.position[1], 0)
          : 0;
        const lotEdgeY = num(lotGeom.userData?.edgeElevation, lotBaseY);
        const sb = createBuilder(1);
        radialMeta = emitRadialSkirt(
          sb,
          0,
          width * 0.5,
          depth * 0.5,
          lotEdgeY,
          opts.radialSkirt,
          uvScale,
          detail,
          elevFn,
        );
        const skirtGeom = new BufferGeometry();
        sb.applyTo(skirtGeom);
        skirtGeom.userData = {
          materialSlots: ['context'],
          frames: {base: {position: [0, lotEdgeY, 0], normal: [0, -1, 0], up: [0, 0, 1]}},
          radialSkirt: radialMeta,
        };
        const skirtDepth = clamp(num(opts.skirtDepth, 0.6), 0, 50);
        const contextSlotIdx = skirtDepth > 0 ? 2 : 1;
        const skirtMatSpec = Array.isArray(materialSpec)
          ? materialSpec[contextSlotIdx] !== undefined
            ? materialSpec[contextSlotIdx]
            : materialSpec[0]
          : materialSpec;
        const skirtMesh = new Mesh(skirtGeom, materials(skirtGeom, skirtMatSpec));
        skirtMesh.name = `${tName}_context_skirt`;
        skirtMesh.castShadow = false;
        skirtMesh.receiveShadow = true;
        skirtMesh.userData = {
          boundsIgnore: true,
          shadow: {cast: false, receive: true},
          xr: {boundsIgnore: true},
        };
        grp.add(skirtMesh);
      }

      grp.userData = {
        terrain: {
          hasRadialSkirt: Boolean(opts.radialSkirt),
          ...(radialMeta ? {radialSkirt: radialMeta} : {}),
        },
        frames: lotGeom.userData?.frames,
      };
      return grp;
    });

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
      materialSlots: coping ? ['wall', 'coping'] : ['wall'],
      frames: {
        base: {position: [pts[midIdx][0], pts[midIdx][1], pts[midIdx][2]], normal: [0, -1, 0], up: [0, 0, 1]},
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
      materialSlots: curb ? ['surface', 'curb'] : ['surface'],
      xr: {navigable: 'walkable'},
      frames: {
        base: {position: [pts[midIdx][0], pts[midIdx][1], pts[midIdx][2]], normal: [0, -1, 0], up: [0, 0, 1]},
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
        {
          style: FENCE_STYLE_ENUM,
          orientation: FENCE_ORIENT_ENUM,
          postSide: FENCE_POST_SIDE_ENUM,
          gradeMode: FENCE_GRADE_ENUM,
          detail: DETAIL_ENUM,
        },
        this,
      );

    const pts = parsePolyline(opts.path, [[-3, 0, 0], [3, 0, 0]]);
    const styleRaw = opts.style;
    const style: FenceStyle =
      styleRaw === 'board' || styleRaw === 'shiplap' || styleRaw === 'picket' ? styleRaw : 'board';
    const orientation: FenceOrientation = opts.orientation === 'vertical' ? 'vertical' : 'horizontal';
    const postSide: FencePostSide =
      opts.postSide === 'back' || opts.postSide === 'front' ? opts.postSide : 'center';
    const wantDoubleSided = opts.doubleSided === true;
    const doubleSided = wantDoubleSided && (style === 'shiplap' || style === 'board');
    const postEmbedDepth = clamp(num(opts.postEmbedDepth, 0), 0, 1.5);
    const gradeMode: FenceGradeMode = opts.gradeMode === 'raked' ? 'raked' : 'stepped';
    const detail = detailVal(opts.detail);
    const height = clamp(num(opts.height, style === 'picket' ? 1.1 : 1.8), 0.4, 4.0);
    const skirtHeight = clamp(num(opts.skirtHeight, 0), 0, height * 0.4);
    const hasSkirtSlot = skirtHeight > 1e-4;
    const postSpacing = clamp(num(opts.postSpacing, 2.4), 0.5, 5.0);
    const postSize = clamp(num(opts.postSize, 0.1), 0.04, 0.3);
    const defBW = style === 'picket' ? 0.09 : 0.14;
    const defGap = style === 'picket' ? 0.06 : style === 'shiplap' ? 0.01 : 0.006;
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
      az: V3; // horizontal unit right normal (+az = front/owner side)
    }
    const postPoints: V3[] = [pts[0]];
    const bays: Bay[] = [];
    for (let s = 0; s < pts.length - 1; s++) {
      const p0 = pts[s];
      const p1 = pts[s + 1];
      const hLen = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
      if (hLen < 1e-4) continue;
      const nBays = Math.max(1, Math.min(64, Math.ceil(Math.max(1e-6, hLen - 1e-4) / postSpacing)));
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

    // Group 0 = boards/pickets, 1 = posts/rails/cap, optional skirt (2), optional shiplap backing (2 or 3)
    const hasBackingSlot = style === 'shiplap';
    const b = createBuilder(2 + (hasSkirtSlot ? 1 : 0) + (hasBackingSlot ? 1 : 0));
    const skirtMatIdx = hasSkirtSlot ? 2 : 1;
    const backingMatIdx = hasBackingSlot ? (hasSkirtSlot ? 3 : 2) : 1;
    const halfP = postSize * 0.5;
    // Lateral placement offsets along bay.az:
    // - 'center': posts sit on centerline (lat=0), bays inset between posts
    // - 'back': continuous board face on centerline (lat=0), posts & rails strictly on -az
    // - 'front': continuous board face on centerline (lat=0), posts & rails strictly on +az
    // - doubleSided ('shiplap' | 'board'): shared posts & rails centered at lat=0, symmetric
    //   finished board/backing/skirt assemblies mounted on both +az and -az sides
    const postLatSign = postSide === 'front' ? 1 : postSide === 'back' ? -1 : 0;
    const boardMaxHalfT = Math.max(thickness * 0.5, hasSkirtSlot ? thickness * 0.56 : 0);
    const postLatOff = doubleSided ? 0 : postLatSign * (boardMaxHalfT + halfP + 0.002);
    const cleanFaceSign = postSide === 'front' ? -1 : 1;
    const centerCoreHalfT = clamp(
      Math.min(0.016, halfP - 2 * boardMaxHalfT - 0.006),
      Math.min(0.01, halfP * 0.5),
      halfP * 0.65,
    );
    const dblFaceDist = (postSide === 'center' ? centerCoreHalfT : halfP) + boardMaxHalfT + 0.002;
    const dblOuterFace = dblFaceDist + boardMaxHalfT;
    const isVertShiplap = style === 'shiplap' && orientation === 'vertical';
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
      frontMatIdx = matIdx,
      backMatIdx = matIdx,
      rotateUv90 = false,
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
      const fU1: [number, number] = rotateUv90 ? [0, len] : [len, 0];
      const fU2: [number, number] = rotateUv90 ? [hAvg, len] : [len, hAvg];
      const fU3: [number, number] = rotateUv90 ? [hAvg, 0] : [0, hAvg];
      const eAU1: [number, number] = rotateUv90 ? [0, halfT * 2] : [halfT * 2, 0];
      const eAU2: [number, number] = rotateUv90 ? [aY1 - aY0, halfT * 2] : [halfT * 2, aY1 - aY0];
      const eAU3: [number, number] = rotateUv90 ? [aY1 - aY0, 0] : [0, aY1 - aY0];
      const eBU2: [number, number] = rotateUv90 ? [bY1 - bY0, halfT * 2] : [halfT * 2, bY1 - bY0];
      const eBU3: [number, number] = rotateUv90 ? [bY1 - bY0, 0] : [0, bY1 - bY0];
      // Front (+az)
      b.addQuad(frontMatIdx, af0, bf0, bf1, af1, [0, 0], fU1, fU2, fU3);
      // Back (-az)
      b.addQuad(backMatIdx, bb0, ab0, ab1, bb1, [0, 0], fU1, fU2, fU3);
      // Top (+Y)
      b.addQuad(matIdx, af1, bf1, bb1, ab1, [0, 0], [len, 0], [len, halfT * 2], [0, halfT * 2]);
      // Bottom (-Y)
      b.addQuad(matIdx, ab0, bb0, bf0, af0, [0, 0], [len, 0], [len, halfT * 2], [0, halfT * 2]);
      // Start end (-ax)
      b.addQuad(matIdx, ab0, af0, af1, ab1, [0, 0], eAU1, eAU2, eAU3);
      // End cap (+ax)
      b.addQuad(matIdx, bf0, bb0, bb1, bf1, [0, 0], eAU1, eBU2, eBU3);
    };

    // Helper: add a closed vertical prism over a 4-point XZ quad (auto-oriented CCW for +Y outward top)
    const addQuadPrism = (
      matIdx: number,
      q0: readonly [number, number],
      q1: readonly [number, number],
      q2: readonly [number, number],
      q3: readonly [number, number],
      y0: number,
      y1: number,
    ) => {
      const crossXZ = (q1[0] - q0[0]) * (q2[1] - q0[1]) - (q1[1] - q0[1]) * (q2[0] - q0[0]);
      const ring = crossXZ > 0 ? [q0, q3, q2, q1] : [q0, q1, q2, q3];
      const h = y1 - y0;
      const bot: V3[] = ring.map((q) => [q[0], y0, q[1]]);
      const top: V3[] = ring.map((q) => [q[0], y1, q[1]]);
      const uLen = Math.hypot(ring[1][0] - ring[0][0], ring[1][1] - ring[0][1]);
      const vLen = Math.hypot(ring[2][0] - ring[1][0], ring[2][1] - ring[1][1]);
      b.addQuad(matIdx, top[0], top[1], top[2], top[3], [0, 0], [uLen, 0], [uLen, vLen], [0, vLen]);
      b.addQuad(matIdx, bot[3], bot[2], bot[1], bot[0], [0, 0], [uLen, 0], [uLen, vLen], [0, vLen]);
      for (let k = 0; k < 4; k++) {
        const kn = (k + 1) & 3;
        const eLen = Math.hypot(ring[kn][0] - ring[k][0], ring[kn][1] - ring[k][1]);
        b.addQuad(matIdx, bot[k], bot[kn], top[kn], top[k], [0, 0], [eLen, 0], [eLen, h], [0, h]);
      }
    };

    // Detect closed loops (avoid duplicate seam post) and non-collinear corners on doubleSided runs
    const isClosedLoop =
      doubleSided &&
      bays.length >= 2 &&
      pts.length >= 3 &&
      Math.hypot(
        postPoints[postPoints.length - 1][0] - postPoints[0][0],
        postPoints[postPoints.length - 1][2] - postPoints[0][2],
      ) < 1e-4;
    const rawPostsCount = isClosedLoop ? postPoints.length - 1 : postPoints.length;

    // Determine whether individual boards fit in detail/budget (account for capped segments where horizLen > postSpacing)
    const postsCount = Math.min(rawPostsCount, MAX_BOARDS);
    const postTris = postsCount * 12;
    let estSingleBoards = 0;
    if (style === 'shiplap' && !isVertShiplap) {
      estSingleBoards = Math.max(1, Math.floor((height - skirtHeight) / (boardWidth + boardGap))) * bays.length;
    } else {
      const estPitch = boardWidth + boardGap;
      for (let bi = 0; bi < bays.length; bi++) {
        estSingleBoards += Math.max(1, Math.floor(Math.max(postSpacing, bays[bi].horizLen) / estPitch));
      }
    }
    const estTotalBoards = estSingleBoards * (doubleSided ? 2 : 1);
    const simplifyBoards =
      detail === 'low' ||
      (maxTriangles !== null && postTris + estTotalBoards * 14 > maxTriangles) ||
      estTotalBoards > MAX_BOARDS;
    if (maxTriangles !== null && postTris + estTotalBoards * 14 > maxTriangles) {
      clampedByBudget = true;
    }

    // 1. Posts (group 1)
    const capH = 0.04;
    const capHalfTVal = doubleSided
      ? (postSide === 'center' ? Math.max(halfP * 1.15, dblOuterFace + 0.008) : dblOuterFace + 0.008)
      : postSide === 'center' ? halfP * 1.15 : (thickness + postSize) * 0.5 + 0.008;
    const cornerHalf = Math.max(halfP, dblOuterFace);
    const needsCornerClosure = doubleSided && dblOuterFace > halfP;
    const cornerTans = new Float64Array(postsCount);
    const cornerCapYs = new Float64Array(postsCount);
    const postTopPad = topCap && postSide !== 'center' ? -0.001 : 0.04;
    const emitMiterCorner = (p: V3, prevB: Bay, nextB: Bay, sIn: number, tanH: number, halfW: number, y0: number, y1: number) => {
      const d = halfW * tanH;
      const u = prevB.ax;
      const v = nextB.ax;
      const azU = prevB.az;
      const azV = nextB.az;
      const qIn: [number, number] = [p[0] - d * u[0] + sIn * halfW * azU[0], p[2] - d * u[2] + sIn * halfW * azU[2]];
      const qOut1: [number, number] = [p[0] - d * u[0] - sIn * halfW * azU[0], p[2] - d * u[2] - sIn * halfW * azU[2]];
      const qMiter: [number, number] = [p[0] + d * u[0] - sIn * halfW * azU[0], p[2] + d * u[2] - sIn * halfW * azU[2]];
      const qOut2: [number, number] = [p[0] + d * v[0] - sIn * halfW * azV[0], p[2] + d * v[2] - sIn * halfW * azV[2]];
      addQuadPrism(1, qIn, qOut1, qMiter, qOut2, y0, y1);
    };
    for (let i = 0; i < postsCount; i++) {
      const p = postPoints[i];
      const prevBay = i > 0 ? bays[i - 1] : isClosedLoop ? bays[bays.length - 1] : null;
      const nextBay = i < bays.length ? bays[i] : isClosedLoop ? bays[0] : null;
      let isCorner = false;
      let tanH = 0;
      let sIn = 1;
      if (needsCornerClosure && prevBay && nextBay) {
        const dot = clamp(prevBay.ax[0] * nextBay.ax[0] + prevBay.ax[2] * nextBay.ax[2], -1, 1);
        if (dot < 0.999 && dot > -0.999) {
          isCorner = true;
          const sinH = Math.sqrt((1 - dot) * 0.5);
          const cosH = Math.sqrt((1 + dot) * 0.5);
          tanH = Math.min(4, sinH / Math.max(0.2, cosH));
          const crossY = prevBay.ax[0] * nextBay.ax[2] - prevBay.ax[2] * nextBay.ax[0];
          sIn = crossY >= 0 ? 1 : -1;
          cornerTans[i] = tanH;
        }
      }
      const effTopPad = isCorner && topCap ? -0.001 : postTopPad;
      // For stepped fences, post top covers the taller adjacent bay and base extends to lower adjacent bay + postEmbedDepth
      let topY = p[1] + height + effTopPad;
      let botY = p[1] - postEmbedDepth;
      if (isClosedLoop && i === 0) {
        const pEnd = postPoints[postPoints.length - 1];
        topY = Math.max(topY, pEnd[1] + height + effTopPad);
        botY = Math.min(botY, pEnd[1] - postEmbedDepth);
      }
      if (gradeMode === 'stepped') {
        if (prevBay) {
          topY = Math.max(topY, Math.max(prevBay.a[1], prevBay.b[1]) + height + effTopPad);
          botY = Math.min(botY, Math.min(prevBay.a[1], prevBay.b[1]) - postEmbedDepth);
        }
        if (nextBay) {
          topY = Math.max(topY, Math.max(nextBay.a[1], nextBay.b[1]) + height + effTopPad);
          botY = Math.min(botY, Math.min(nextBay.a[1], nextBay.b[1]) - postEmbedDepth);
        }
      }
      if (isCorner && prevBay && nextBay) {
        const prevTop = (gradeMode === 'stepped' ? Math.max(prevBay.a[1], prevBay.b[1]) : prevBay.b[1]) + height;
        const nextTop = (gradeMode === 'stepped' ? Math.max(nextBay.a[1], nextBay.b[1]) : nextBay.a[1]) + height;
        const capBaseY = Math.max(prevTop, nextTop);
        cornerCapYs[i] = capBaseY;
        const postTop = topCap ? Math.max(botY + 0.05, capBaseY - 0.001) : Math.max(botY + 0.05, topY);
        emitMiterCorner(p, prevBay, nextBay, sIn, tanH, cornerHalf, botY, postTop);
        if (topCap) {
          emitMiterCorner(p, prevBay, nextBay, sIn, tanH, capHalfTVal, capBaseY, capBaseY + capH);
        }
      } else {
        const bayRef = bays[Math.min(i, bays.length - 1)];
        let postAz: V3 = bayRef.az;
        let postDist = postLatOff;
        if (postLatOff !== 0 && i > 0 && i < bays.length) {
          const avgAz = v3Norm(v3Add(bays[i - 1].az, bays[i].az), bayRef.az);
          const dotAz = Math.max(0.45, avgAz[0] * bayRef.az[0] + avgAz[2] * bayRef.az[2]);
          postAz = avgAz;
          postDist = postLatOff / dotAz;
        }
        const hPost = Math.max(0.05, topY - botY);
        b.addOrientedBox(
          1,
          [p[0] + postAz[0] * postDist, botY + hPost * 0.5, p[2] + postAz[2] * postDist],
          bayRef.ax,
          [0, 1, 0],
          bayRef.az,
          halfP,
          hPost * 0.5,
          halfP,
          1,
        );
      }
      totalMembers++;
    }

    // Uniform per-bay row cap for horizontal shiplap so long fences never strip trailing bays
    const horizRowCap = Math.max(
      1,
      Math.floor((MAX_BOARDS * 2 - totalMembers) / Math.max(1, bays.length * (doubleSided ? 2 : 1))),
    );
    const scaleInsets = (wantA: number, wantB: number, hLen: number, minSpan: number): [number, number] => {
      const sum = wantA + wantB;
      const maxSum = Math.max(0, hLen - minSpan);
      if (sum <= maxSum || sum <= 1e-8) return [wantA, wantB];
      const sc = maxSum / sum;
      return [wantA * sc, wantB * sc];
    };

    // 2. Bays (boards/pickets & shiplap backing back/edges in group 0, rails/cap in group 1, skirt in skirtMatIdx, shiplap groove face in backingMatIdx)
    for (let bi = 0; bi < bays.length; bi++) {
      const bay = bays[bi];
      if (postSide === 'center' && bay.horizLen <= postSize + 0.01) continue;
      const baseInset = postSide === 'center' ? Math.min(halfP, bay.horizLen * 0.45) : 0;
      const cIdxA = bi;
      const cIdxB = isClosedLoop && bi === bays.length - 1 ? 0 : bi + 1;
      const cTanA = cIdxA < postsCount ? cornerTans[cIdxA] : 0;
      const cTanB = cIdxB < postsCount ? cornerTans[cIdxB] : 0;
      const [insetA, insetB] =
        cTanA > 0 || cTanB > 0
          ? scaleInsets(
              cTanA > 0 ? Math.max(baseInset, cornerHalf * cTanA) : baseInset,
              cTanB > 0 ? Math.max(baseInset, cornerHalf * cTanB) : baseInset,
              bay.horizLen,
              0.05,
            )
          : [baseInset, baseInset];
      const clearLen = Math.max(0.01, bay.horizLen - insetA - insetB);
      const pA: V3 = [bay.a[0] + bay.ax[0] * insetA, bay.a[1], bay.a[2] + bay.ax[2] * insetA];
      const pB: V3 = [bay.b[0] - bay.ax[0] * insetB, bay.b[1], bay.b[2] - bay.ax[2] * insetB];

      const yLow = Math.min(bay.a[1], bay.b[1]);
      const yHigh = Math.max(bay.a[1], bay.b[1]);
      const aBase = gradeMode === 'stepped' ? yHigh : bay.a[1];
      const bBase = gradeMode === 'stepped' ? yHigh : bay.b[1];
      const aBoardBase = aBase + skirtHeight;
      const bBoardBase = bBase + skirtHeight;
      const boardSpanH = Math.max(0.05, height - skirtHeight);
      const aTop = aBase + height;
      const bTop = bBase + height;
      const boardLat = postSide === 'center' ? thickness * 0.25 : 0;
      const sideSpecs: ReadonlyArray<readonly [number, number]> = doubleSided
        ? [[1, dblFaceDist], [-1, -dblFaceDist]]
        : [[cleanFaceSign, boardLat]];

      // Stepped grade-closing base wedge (skirtMatIdx): clean closed triangular prism (zero degenerate faces)
      if (gradeMode === 'stepped' && yHigh - yLow > 0.02) {
        const aIsLow = bay.a[1] < bay.b[1];
        const emitWedge = (sLat: number, sHT: number, wA: V3 = pA, wB: V3 = pB) => {
          const lowP = aIsLow ? wA : wB;
          const highP = aIsLow ? wB : wA;
          const fOff = sLat + sHT;
          const bOff = sLat - sHT;
          const fL0: V3 = [lowP[0] + bay.az[0] * fOff, yLow, lowP[2] + bay.az[2] * fOff];
          const fL1: V3 = [lowP[0] + bay.az[0] * fOff, yHigh, lowP[2] + bay.az[2] * fOff];
          const fH: V3 = [highP[0] + bay.az[0] * fOff, yHigh, highP[2] + bay.az[2] * fOff];
          const bL0: V3 = [lowP[0] + bay.az[0] * bOff, yLow, lowP[2] + bay.az[2] * bOff];
          const bL1: V3 = [lowP[0] + bay.az[0] * bOff, yHigh, lowP[2] + bay.az[2] * bOff];
          const bH: V3 = [highP[0] + bay.az[0] * bOff, yHigh, highP[2] + bay.az[2] * bOff];
          if (aIsLow) {
            b.addTri(skirtMatIdx, fL0, fH, fL1);
            b.addTri(skirtMatIdx, bH, bL0, bL1);
            b.addQuad(skirtMatIdx, fL1, fH, bH, bL1);
            b.addQuad(skirtMatIdx, bL0, bH, fH, fL0);
            b.addQuad(skirtMatIdx, bL0, fL0, fL1, bL1);
          } else {
            b.addTri(skirtMatIdx, fH, fL0, fL1);
            b.addTri(skirtMatIdx, bL0, bH, bL1);
            b.addQuad(skirtMatIdx, fH, fL1, bL1, bH);
            b.addQuad(skirtMatIdx, bH, bL0, fL0, fH);
            b.addQuad(skirtMatIdx, fL0, bL0, bL1, fL1);
          }
        };
        if (doubleSided && hasSkirtSlot) {
          emitWedge(dblFaceDist, thickness * 0.54);
          emitWedge(-dblFaceDist, thickness * 0.54);
        } else if (doubleSided) {
          const wHT = dblOuterFace + Math.min(thickness * 0.15, 0.004);
          if (cTanA > 0 || cTanB > 0) {
            const [wInA, wInB] = scaleInsets(
              cTanA > 0 ? Math.max(insetA, wHT * cTanA) : insetA,
              cTanB > 0 ? Math.max(insetB, wHT * cTanB) : insetB,
              bay.horizLen,
              0.02,
            );
            emitWedge(
              0,
              wHT,
              [bay.a[0] + bay.ax[0] * wInA, bay.a[1], bay.a[2] + bay.ax[2] * wInA],
              [bay.b[0] - bay.ax[0] * wInB, bay.b[1], bay.b[2] - bay.ax[2] * wInB],
            );
          } else {
            emitWedge(0, wHT);
          }
        } else {
          emitWedge(hasSkirtSlot ? boardLat : 0, hasSkirtSlot ? thickness * 0.54 : thickness * 0.65);
        }
      }

      // Optional continuous bottom skirt board (group 2 = 'skirt', proud of boards to clear TL308)
      if (hasSkirtSlot) {
        for (let si = 0; si < sideSpecs.length; si++) {
          addSlopedPanel(
            skirtMatIdx,
            pA,
            pB,
            bay.az,
            aBase,
            aBoardBase,
            bBase,
            bBoardBase,
            thickness * 0.56,
            sideSpecs[si][1],
          );
        }
      }

      // Horizontal framing rails (group 1)
      const railH = 0.065;
      const railHalfT = doubleSided
        ? (postSide === 'center' ? centerCoreHalfT : Math.max(0.004, halfP - 0.001))
        : Math.min(halfP * 0.65, 0.028);
      const railLat = doubleSided
        ? 0
        : postSide === 'center'
          ? -thickness * 0.55
          : postLatSign * (boardMaxHalfT + railHalfT + 0.003);
      const baseRInset = postSide === 'center' ? 0 : Math.min(halfP, bay.horizLen * 0.45);
      const [rInA, rInB] =
        cTanA > 0 || cTanB > 0
          ? scaleInsets(Math.max(baseRInset, insetA), Math.max(baseRInset, insetB), bay.horizLen, 0.01)
          : [Math.max(baseRInset, insetA), Math.max(baseRInset, insetB)];
      const rA: V3 =
        rInA > insetA ? [bay.a[0] + bay.ax[0] * rInA, bay.a[1], bay.a[2] + bay.ax[2] * rInA] : pA;
      const rB: V3 =
        rInB > insetB ? [bay.b[0] - bay.ax[0] * rInB, bay.b[1], bay.b[2] - bay.ax[2] * rInB] : pB;
      if (style === 'picket' || style === 'board' || isVertShiplap) {
        const railFracs = style === 'picket' || isVertShiplap ? [0.24, 0.78] : [0.16, 0.5, 0.84];
        for (let r = 0; r < railFracs.length; r++) {
          const rf = railFracs[r];
          addSlopedPanel(
            1,
            rA,
            rB,
            bay.az,
            aBoardBase + boardSpanH * rf - railH * 0.5,
            aBoardBase + boardSpanH * rf + railH * 0.5,
            bBoardBase + boardSpanH * rf - railH * 0.5,
            bBoardBase + boardSpanH * rf + railH * 0.5,
            railHalfT,
            railLat,
          );
        }
      }

      // Top cap rail (group 1)
      if (topCap) {
        const capLat = doubleSided || postSide === 'center' ? 0 : postLatSign * (postSize * 0.5);
        let capPA = pA;
        let capPB = pB;
        if (cTanA > 0 || cTanB > 0) {
          const wantCapA =
            cTanA > 0 && Math.abs(aTop - cornerCapYs[cIdxA]) <= capH + 0.001
              ? Math.max(insetA, capHalfTVal * cTanA)
              : insetA;
          const wantCapB =
            cTanB > 0 && Math.abs(bTop - cornerCapYs[cIdxB]) <= capH + 0.001
              ? Math.max(insetB, capHalfTVal * cTanB)
              : insetB;
          const [cInA, cInB] = scaleInsets(wantCapA, wantCapB, bay.horizLen, 0.02);
          capPA = [bay.a[0] + bay.ax[0] * cInA, bay.a[1], bay.a[2] + bay.ax[2] * cInA];
          capPB = [bay.b[0] - bay.ax[0] * cInB, bay.b[1], bay.b[2] - bay.ax[2] * cInB];
        }
        addSlopedPanel(
          1,
          capPA,
          capPB,
          bay.az,
          aTop,
          aTop + capH,
          bTop,
          bTop + capH,
          capHalfTVal,
          capLat,
        );
      }

      // Boards / planks / pickets (group 0)
      // Quantization-safe shiplap backing clearance >= max(2mm, 0.08 * thickness) inside [-0.5t, +0.5t]
      const shClear = Math.max(0.002, 0.08 * thickness);
      const shRem = Math.max(0.002, thickness - shClear);
      const shBackHT = Math.min(thickness * 0.22, shRem * 0.45);
      const shBoardHT = Math.max(0.0005, (shRem - shBackHT * 2) * 0.5);
      const shBackOff = thickness * 0.5 - shBackHT;
      const shBoardOff = thickness * 0.5 - shBoardHT;
      const vertGrain = orientation === 'vertical' || style === 'board' || style === 'picket';
      if (style === 'shiplap' && !isVertShiplap) {
        // Horizontal shiplap: non-overlapping solid backing — only the board-facing groove face
        // receives backingMatIdx so the inner/back side and edges stay in group 0 (boards).
        const hSides: ReadonlyArray<readonly [number, number]> = doubleSided
          ? sideSpecs
          : [[cleanFaceSign, postSide === 'center' ? thickness * 0.2 : 0]];
        for (let si = 0; si < hSides.length; si++) {
          const [fSign, shLat] = hSides[si];
          addSlopedPanel(
            0,
            pA,
            pB,
            bay.az,
            aBoardBase,
            aTop,
            bBoardBase,
            bTop,
            shBackHT,
            shLat - fSign * shBackOff,
            fSign > 0 ? backingMatIdx : 0,
            fSign < 0 ? backingMatIdx : 0,
          );
        }
        const pitch = boardWidth + boardGap;
        const minSimpRows = boardSpanH > boardGap + 0.02 ? 2 : 1;
        const rawRows = simplifyBoards
          ? Math.max(minSimpRows, Math.min(4, Math.floor(boardSpanH / pitch)))
          : Math.max(1, Math.floor((boardSpanH + boardGap) / pitch));
        const rows = doubleSided || simplifyBoards ? Math.max(1, Math.min(rawRows, horizRowCap)) : rawRows;
        const rowH = (boardSpanH - (rows - 1) * boardGap) / rows;
        for (let r = 0; r < rows; r++) {
          if (r > 0 && totalMembers + hSides.length > MAX_BOARDS * 2) break;
          const yOff = r * (rowH + boardGap);
          for (let si = 0; si < hSides.length; si++) {
            const [fSign, shLat] = hSides[si];
            addSlopedPanel(
              0,
              pA,
              pB,
              bay.az,
              aBoardBase + yOff,
              aBoardBase + yOff + rowH,
              bBoardBase + yOff,
              bBoardBase + yOff + rowH,
              shBoardHT,
              shLat + fSign * shBoardOff,
            );
            totalMembers++;
          }
        }
      } else if (isVertShiplap) {
        // Vertical opaque shiplap: non-overlapping continuous solid backing behind proud vertical boards (group 0).
        // Clearance >= max(2mm, 0.08 * thickness) prevents i16_norm quantization z-fighting on 25 m runs.
        for (let si = 0; si < sideSpecs.length; si++) {
          const [fSign, sLat] = sideSpecs[si];
          addSlopedPanel(
            0,
            pA,
            pB,
            bay.az,
            aBoardBase,
            aTop,
            bBoardBase,
            bTop,
            shBackHT,
            sLat - fSign * shBackOff,
            fSign > 0 ? backingMatIdx : 0,
            fSign < 0 ? backingMatIdx : 0,
            true,
          );
        }
        const grooveGap = Math.max(boardGap, 0.004);
        const pitch = boardWidth + grooveGap;
        const count = Math.max(1, Math.floor((clearLen + grooveGap) / pitch));
        if (simplifyBoards || totalMembers + count * sideSpecs.length > MAX_BOARDS * 2) {
          for (let si = 0; si < sideSpecs.length; si++) {
            const [fSign, sLat] = sideSpecs[si];
            addSlopedPanel(0, pA, pB, bay.az, aBoardBase, aTop, bBoardBase, bTop, shBoardHT, sLat + fSign * shBoardOff, 0, 0, true);
            if (!simplifyBoards) totalMembers++;
          }
        } else {
          const actualW = (clearLen - (count - 1) * grooveGap) / count;
          for (let k = 0; k < count; k++) {
            const frac0 = (k * (actualW + grooveGap)) / clearLen;
            const frac1 = (k * (actualW + grooveGap) + actualW) / clearLen;
            const midFrac = (frac0 + frac1) * 0.5;
            const y0 = lerp(aBoardBase, bBoardBase, midFrac);
            const y1 = lerp(aTop, bTop, midFrac);
            const bx = lerp(pA[0], pB[0], midFrac);
            const bz = lerp(pA[2], pB[2], midFrac);
            for (let si = 0; si < sideSpecs.length; si++) {
              const [fSign, sLat] = sideSpecs[si];
              const faceLat = sLat + fSign * shBoardOff;
              b.addOrientedBox(
                0,
                [bx + bay.az[0] * faceLat, (y0 + y1) * 0.5, bz + bay.az[2] * faceLat],
                bay.ax,
                [0, 1, 0],
                bay.az,
                actualW * 0.5,
                (y1 - y0) * 0.5,
                shBoardHT,
                1,
                true,
              );
              totalMembers++;
            }
          }
        }
      } else if (style === 'board') {
        const pitch = boardWidth + boardGap;
        const count = Math.max(1, Math.floor((clearLen + boardGap) / pitch));
        if (simplifyBoards || totalMembers + count * sideSpecs.length > MAX_BOARDS * 2) {
          for (let si = 0; si < sideSpecs.length; si++) {
            addSlopedPanel(0, pA, pB, bay.az, aBoardBase, aTop, bBoardBase, bTop, thickness * 0.5, sideSpecs[si][1], 0, 0, vertGrain);
            if (!simplifyBoards) totalMembers++;
          }
        } else {
          const actualW = (clearLen - (count - 1) * boardGap) / count;
          for (let k = 0; k < count; k++) {
            const frac0 = (k * (actualW + boardGap)) / clearLen;
            const frac1 = (k * (actualW + boardGap) + actualW) / clearLen;
            const midFrac = (frac0 + frac1) * 0.5;
            const y0 = lerp(aBoardBase, bBoardBase, midFrac);
            const y1 = lerp(aTop, bTop, midFrac);
            const bx = lerp(pA[0], pB[0], midFrac);
            const bz = lerp(pA[2], pB[2], midFrac);
            for (let si = 0; si < sideSpecs.length; si++) {
              const sLat = sideSpecs[si][1];
              b.addOrientedBox(
                0,
                [bx + bay.az[0] * sLat, (y0 + y1) * 0.5, bz + bay.az[2] * sLat],
                bay.ax,
                [0, 1, 0],
                bay.az,
                actualW * 0.5,
                (y1 - y0) * 0.5,
                thickness * 0.5,
                1,
                vertGrain,
              );
              totalMembers++;
            }
          }
        }
      } else {
        // 'picket': spaced vertical pickets with subtle pointed tops
        const pitch = boardWidth + Math.max(boardGap, 0.02);
        const rawCount = Math.max(1, Math.floor((clearLen + boardGap) / pitch));
        const count = simplifyBoards ? Math.max(2, Math.min(rawCount, Math.max(2, Math.floor(rawCount * 0.55)))) : rawCount;
        const step = clearLen / count;
        const pW = Math.min(boardWidth, step * 0.72);
        const tipH = Math.min(pW * 0.65, boardSpanH * 0.14);
        for (let k = 0; k < count && totalMembers < MAX_BOARDS * 2; k++) {
          const midFrac = (k + 0.5) / count;
          const y0 = lerp(aBoardBase, bBoardBase, midFrac) + (hasSkirtSlot ? 0 : 0.04);
          const y1 = lerp(aTop, bTop, midFrac);
          const bodyTop = Math.max(y0 + 0.05, y1 - tipH);
          const cx = lerp(pA[0], pB[0], midFrac) + bay.az[0] * boardLat;
          const cz = lerp(pA[2], pB[2], midFrac) + bay.az[2] * boardLat;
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
            vertGrain,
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
          const tipBaseU = bodyTop - y0;
          b.addTri(0, lF, rF, tF, [tipBaseU, 0], [tipBaseU, pW], [tipBaseU + tipH, hw]);
          b.addTri(0, rB, lB, tB, [tipBaseU, 0], [tipBaseU, pW], [tipBaseU + tipH, hw]);
          b.addQuad(0, lB, lF, tF, tB, [tipBaseU, 0], [tipBaseU, thickness], [tipBaseU + tipH, thickness], [tipBaseU + tipH, 0]);
          b.addQuad(0, rF, rB, tB, tF, [tipBaseU, 0], [tipBaseU, thickness], [tipBaseU + tipH, thickness], [tipBaseU + tipH, 0]);
          totalMembers++;
        }
      }
    }

    b.applyTo(this);
    const midIdx = Math.floor(pts.length / 2);
    const fenceSlots = ['boards', 'posts'];
    if (hasSkirtSlot) fenceSlots.push('skirt');
    if (hasBackingSlot) fenceSlots.push('backing');
    this.userData = {
      materialSlots: fenceSlots,
      frames: {
        base: {position: [pts[midIdx][0], pts[midIdx][1], pts[midIdx][2]], normal: [0, -1, 0], up: [0, 0, 1]},
        start: {position: [pts[0][0], pts[0][1], pts[0][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        end: {position: [pts[pts.length - 1][0], pts[pts.length - 1][1], pts[pts.length - 1][2]], normal: [0, 1, 0], up: [0, 0, 1]},
        top: {position: [pts[midIdx][0], pts[midIdx][1] + height, pts[midIdx][2]], normal: [0, 1, 0], up: [0, 0, 1]},
      },
    };
    if (wantDoubleSided && !doubleSided) {
      kd(
        this,
        'THREE.Landscape.FenceGeometry',
        `doubleSided is only supported for 'shiplap' and 'board' styles (ignored for '${style}').`,
      );
    }
    if (clampedByBudget) {
      kd(this, 'THREE.Landscape.FenceGeometry', 'Fence board detail was simplified to satisfy maxTriangles budget.');
    }
    }
  }

  // =========================================================================
  // 7. DeckGeometry (raised wood/composite rectangular or polygonal deck)
  // =========================================================================
  class DeckGeometry extends BufferGeometry {
    constructor(options?: DeckOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt(
        'THREE.Landscape.DeckGeometry',
        opts,
        DECK_KEYS,
        {boardOrientation: DECK_ORIENT_ENUM, detail: DETAIL_ENUM},
        this,
      );

      const detail = detailVal(opts.detail);
      const width = clamp(num(opts.width, 4.0), 0.5, 40);
      const depth = clamp(num(opts.depth, 3.0), 0.5, 40);
      const elevation = clamp(num(opts.elevation, 0.45), 0.06, 6.0);
      const boardWidth = clamp(num(opts.boardWidth, 0.14), 0.04, 0.40);
      const boardGap = clamp(num(opts.boardGap, 0.006), 0, 0.04);
      const boardThickness = clamp(num(opts.boardThickness, 0.028), 0.012, 0.08);
      const boardOrient: 'x' | 'z' = opts.boardOrientation === 'z' ? 'z' : 'x';
      const fasciaHeight = clamp(num(opts.fasciaHeight, 0.18), 0.04, 0.80);
      const hasSkirt = opts.skirt === true;
      const wantPosts = opts.posts !== false;
      const postCfg: DeckPostsOptions =
        opts.posts && typeof opts.posts === 'object' ? opts.posts : {};
      const postSpacing = clamp(num(postCfg.spacing, 2.0), 0.5, 5.0);
      const postSize = clamp(num(postCfg.size, 0.10), 0.05, 0.30);
      const postEmbed = clamp(num(postCfg.embedDepth, 0.30), 0, 2.0);
      const maxTriangles =
        typeof opts.maxTriangles === 'number' && Number.isFinite(opts.maxTriangles)
          ? clamp(Math.floor(opts.maxTriangles), 24, MAX_TRIS)
          : null;

      // Parse & orient 2D XZ footprint polygon CCW when viewed from +Y (signedArea2 < 0 in (x, z))
      let poly: Array<[number, number]> = [];
      if (Array.isArray(opts.polygon) && opts.polygon.length >= 3) {
        const lim = Math.min(opts.polygon.length, MAX_POINTS);
        for (let i = 0; i < lim; i++) {
          const p = opts.polygon[i];
          if (!Array.isArray(p) || p.length < 2) continue;
          const x = num(p[0], NaN);
          const z = num(p[1], NaN);
          if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
          if (poly.length > 0) {
            const prev = poly[poly.length - 1];
            if (Math.hypot(x - prev[0], z - prev[1]) < 1e-4) continue;
          }
          poly.push([x, z]);
        }
        if (poly.length > 2 && Math.hypot(poly[0][0] - poly[poly.length - 1][0], poly[0][1] - poly[poly.length - 1][1]) < 1e-4) {
          poly.pop();
        }
      }
      if (poly.length < 3) {
        const hw = width * 0.5;
        const hd = depth * 0.5;
        poly = [[-hw, hd], [hw, hd], [hw, -hd], [-hw, -hd]];
      }
      let area2 = 0;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const c = poly[(i + 1) % poly.length];
        area2 += a[0] * c[1] - c[0] * a[1];
      }
      if (Math.abs(area2) < 1e-6) {
        const hw = width * 0.5;
        const hd = depth * 0.5;
        poly = [[-hw, hd], [hw, hd], [hw, -hd], [-hw, -hd]];
      } else if (area2 > 0) {
        poly.reverse();
      }

      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < poly.length; i++) {
        const [x, z] = poly[i];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;

      const pointInPoly = (px: number, pz: number): boolean => {
        let inside = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const xi = poly[i][0], zi = poly[i][1];
          const xj = poly[j][0], zj = poly[j][1];
          if (((zi > pz) !== (zj > pz)) && (px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi)) {
            inside = !inside;
          }
        }
        return inside;
      };

      const yTop = elevation;
      const yDeckBot = elevation - boardThickness;
      const yFasciaTop = yDeckBot - 0.001;
      const yFasciaBot = Math.max(0, yFasciaTop - fasciaHeight);
      const emitSkirt = hasSkirt && yFasciaBot > 0.01;
      const b = createBuilder(emitSkirt ? 3 : 2);

      // Helper: emit closed 6-face prism over a 4-vertex (s, t) trapezoid with grain UVs along s
      const toXZ = (s: number, t: number): [number, number] =>
        boardOrient === 'x' ? [s, t] : [t, s];
      const addPlankPrism = (
        sA0: number,
        sB0: number,
        ta: number,
        sA1: number,
        sB1: number,
        tb: number,
      ) => {
        const rawCorners: Array<{s: number; t: number; xz: [number, number]}> = [
          {s: sA0, t: ta, xz: toXZ(sA0, ta)},
          {s: sB0, t: ta, xz: toXZ(sB0, ta)},
          {s: sB1, t: tb, xz: toXZ(sB1, tb)},
          {s: sA1, t: tb, xz: toXZ(sA1, tb)},
        ];
        // Compute signed 2D shoelace area over all 4 corners (handles sharp vertices where q0 === q1)
        let quadArea2 = 0;
        for (let k = 0; k < 4; k++) {
          const a = rawCorners[k].xz;
          const c = rawCorners[(k + 1) & 3].xz;
          quadArea2 += a[0] * c[1] - c[0] * a[1];
        }
        if (Math.abs(quadArea2) < 1e-8) return;
        // Outward +Y in XZ requires CCW from +Y => quadArea2 < 0
        const ordered = quadArea2 > 0 ? [rawCorners[0], rawCorners[3], rawCorners[2], rawCorners[1]] : rawCorners;
        // Deduplicate coincident consecutive vertices (triangle tips) to avoid zero-area cap triangles
        const ring: Array<{s: number; t: number; xz: [number, number]}> = [];
        for (let k = 0; k < 4; k++) {
          const c = ordered[k];
          const prev = ring.length > 0 ? ring[ring.length - 1] : null;
          if (!prev || Math.hypot(c.xz[0] - prev.xz[0], c.xz[1] - prev.xz[1]) > 1e-5) {
            ring.push(c);
          }
        }
        if (ring.length > 2 && Math.hypot(ring[0].xz[0] - ring[ring.length - 1].xz[0], ring[0].xz[1] - ring[ring.length - 1].xz[1]) <= 1e-5) {
          ring.pop();
        }
        if (ring.length < 3) return;
        const topV: V3[] = ring.map((c) => [c.xz[0], yTop, c.xz[1]]);
        const botV: V3[] = ring.map((c) => [c.xz[0], yDeckBot, c.xz[1]]);
        const uvs: Array<[number, number]> = ring.map((c) => [c.s, c.t]);
        // Top (+Y) & Bottom (-Y) with wood grain along u (= plank run axis s)
        if (ring.length === 3) {
          b.addTri(0, topV[0], topV[1], topV[2], uvs[0], uvs[1], uvs[2]);
          b.addTri(0, botV[2], botV[1], botV[0], uvs[2], uvs[1], uvs[0]);
        } else {
          b.addQuad(0, topV[0], topV[1], topV[2], topV[3], uvs[0], uvs[1], uvs[2], uvs[3]);
          b.addQuad(0, botV[3], botV[2], botV[1], botV[0], uvs[3], uvs[2], uvs[1], uvs[0]);
        }
        for (let k = 0; k < ring.length; k++) {
          const kn = (k + 1) % ring.length;
          const eLen = Math.hypot(ring[kn].xz[0] - ring[k].xz[0], ring[kn].xz[1] - ring[k].xz[1]);
          if (eLen < 1e-5) continue;
          b.addQuad(0, botV[k], botV[kn], topV[kn], topV[k], [0, 0], [eLen, 0], [eLen, boardThickness], [0, boardThickness]);
        }
      };

      // 1. Decking planks (group 0) via exact vertex-split scanline decomposition
      const stPoly: Array<[number, number]> = poly.map(([x, z]) =>
        boardOrient === 'x' ? [x, z] : [z, x],
      );
      let tMin = Infinity, tMax = -Infinity;
      const vertTs: number[] = [];
      for (let i = 0; i < stPoly.length; i++) {
        const tv = stPoly[i][1];
        if (tv < tMin) tMin = tv;
        if (tv > tMax) tMax = tv;
        vertTs.push(tv);
      }
      vertTs.sort((a, c) => a - c);
      const tSpan = Math.max(0.05, tMax - tMin);
      const pitch = boardWidth + boardGap;
      let nRows = Math.max(1, Math.floor((tSpan + boardGap) / pitch));
      const rowCap = detail === 'low' ? Math.min(nRows, 16) : Math.min(nRows, MAX_BOARDS);
      let clampedByBudget = false;
      if (nRows > rowCap) nRows = rowCap;
      if (maxTriangles !== null && nRows * 12 > maxTriangles * 0.65) {
        nRows = Math.max(1, Math.floor((maxTriangles * 0.65) / 12));
        clampedByBudget = true;
      }
      const actualBW = Math.max(0.02, (tSpan - (nRows - 1) * boardGap) / nRows);
      const nPoly = stPoly.length;

      for (let ri = 0; ri < nRows; ri++) {
        const rT0 = tMin + ri * (actualBW + boardGap);
        const rT1 = Math.min(tMax, rT0 + actualBW);
        if (rT1 - rT0 < 1e-4) continue;
        // Split strip at any polygon vertex t strictly inside (rT0, rT1) so every crossing edge is linear across [ta, tb]
        const cuts: number[] = [rT0];
        for (let vi = 0; vi < vertTs.length; vi++) {
          const vt = vertTs[vi];
          if (vt > rT0 + 1e-4 && vt < rT1 - 1e-4 && vt - cuts[cuts.length - 1] > 1e-4) {
            cuts.push(vt);
          }
        }
        cuts.push(rT1);
        for (let ci = 0; ci < cuts.length - 1; ci++) {
          const ta = cuts[ci];
          const tb = cuts[ci + 1];
          if (tb - ta < 1e-4) continue;
          const tMid = (ta + tb) * 0.5;
          const hits: Array<{sMid: number; sA: number; sB: number}> = [];
          for (let ei = 0; ei < nPoly; ei++) {
            const p0 = stPoly[ei];
            const p1 = stPoly[(ei + 1) % nPoly];
            const t0 = p0[1], t1 = p1[1];
            if ((t0 <= tMid && t1 > tMid) || (t1 <= tMid && t0 > tMid)) {
              const invDt = 1 / (t1 - t0);
              const ds = p1[0] - p0[0];
              hits.push({
                sMid: p0[0] + (tMid - t0) * invDt * ds,
                sA: p0[0] + (ta - t0) * invDt * ds,
                sB: p0[0] + (tb - t0) * invDt * ds,
              });
            }
          }
          hits.sort((a, c) => a.sMid - c.sMid);
          for (let hi = 0; hi + 1 < hits.length; hi += 2) {
            const h0 = hits[hi];
            const h1 = hits[hi + 1];
            if (h1.sMid - h0.sMid < 1e-3) continue;
            addPlankPrism(h0.sA, h1.sA, ta, h0.sB, h1.sB, tb);
          }
        }
      }

      // Compute outward unit edge normals and clamped inward miter vectors for perimeter fascia & skirt
      const edgeOuts: Array<[number, number]> = [];
      for (let i = 0; i < poly.length; i++) {
        const p0 = poly[i];
        const p1 = poly[(i + 1) % poly.length];
        const dx = p1[0] - p0[0];
        const dz = p1[1] - p0[1];
        const len = Math.max(1e-6, Math.hypot(dx, dz));
        // CCW from +Y => outward normal = (-dz, dx) / len
        edgeOuts.push([-dz / len, dx / len]);
      }
      const inMiters: Array<[number, number]> = [];
      for (let i = 0; i < poly.length; i++) {
        const o0 = edgeOuts[(i + poly.length - 1) % poly.length];
        const o1 = edgeOuts[i];
        const mx = -(o0[0] + o1[0]);
        const mz = -(o0[1] + o1[1]);
        const ml = Math.hypot(mx, mz);
        if (ml < 1e-4) {
          inMiters.push([-o1[0], -o1[1]]);
        } else {
          const ux = mx / ml;
          const uz = mz / ml;
          const denom = Math.max(0.45, ux * -o1[0] + uz * -o1[1]);
          const sc = Math.min(2.2, 1 / denom);
          inMiters.push([ux * sc, uz * sc]);
        }
      }

      const emitPerimeterWall = (
        matIdx: number,
        outerInset: number,
        thick: number,
        y0: number,
        y1: number,
      ) => {
        if (y1 - y0 < 1e-4) return;
        const h = y1 - y0;
        for (let i = 0; i < poly.length; i++) {
          const j = (i + 1) % poly.length;
          const p0 = poly[i], p1 = poly[j];
          const m0 = inMiters[i], m1 = inMiters[j];
          const o0x = p0[0] + m0[0] * outerInset, o0z = p0[1] + m0[1] * outerInset;
          const o1x = p1[0] + m1[0] * outerInset, o1z = p1[1] + m1[1] * outerInset;
          const i0x = p0[0] + m0[0] * (outerInset + thick), i0z = p0[1] + m0[1] * (outerInset + thick);
          const i1x = p1[0] + m1[0] * (outerInset + thick), i1z = p1[1] + m1[1] * (outerInset + thick);
          const len = Math.hypot(o1x - o0x, o1z - o0z);
          if (len < 1e-4) continue;
          const ob0: V3 = [o0x, y0, o0z], ob1: V3 = [o1x, y0, o1z];
          const ot0: V3 = [o0x, y1, o0z], ot1: V3 = [o1x, y1, o1z];
          const ib0: V3 = [i0x, y0, i0z], ib1: V3 = [i1x, y0, i1z];
          const it0: V3 = [i0x, y1, i0z], it1: V3 = [i1x, y1, i1z];
          // Outer (+out), Inner (-out), Top (+Y), Bottom (-Y)
          b.addQuad(matIdx, ob0, ob1, ot1, ot0, [0, 0], [len, 0], [len, h], [0, h]);
          b.addQuad(matIdx, ib1, ib0, it0, it1, [0, 0], [len, 0], [len, h], [0, h]);
          b.addQuad(matIdx, ot0, ot1, it1, it0, [0, 0], [len, 0], [len, thick], [0, thick]);
          b.addQuad(matIdx, ib0, ib1, ob1, ob0, [0, 0], [len, 0], [len, thick], [0, thick]);
        }
      };

      // 2. Perimeter rim joist / fascia (group 1)
      const fasciaT = 0.038;
      emitPerimeterWall(1, 0, fasciaT, yFasciaBot, yFasciaTop);

      // 3. Support posts (group 1)
      if (wantPosts) {
        const halfP = postSize * 0.5;
        const postInset = fasciaT + halfP + 0.015;
        const postTopY = yDeckBot - 0.002;
        const postBotY = -postEmbed;
        const postCenters: Array<[number, number]> = [];
        const tryAddPost = (px: number, pz: number, minDist: number) => {
          if (!pointInPoly(px, pz)) return;
          for (let k = 0; k < postCenters.length; k++) {
            if (Math.hypot(px - postCenters[k][0], pz - postCenters[k][1]) < minDist) return;
          }
          postCenters.push([px, pz]);
        };
        // Perimeter corner & edge posts
        for (let i = 0; i < poly.length; i++) {
          const j = (i + 1) % poly.length;
          const p0 = poly[i], p1 = poly[j];
          const m0 = inMiters[i], m1 = inMiters[j];
          const aX = p0[0] + m0[0] * postInset, aZ = p0[1] + m0[1] * postInset;
          const bX = p1[0] + m1[0] * postInset, bZ = p1[1] + m1[1] * postInset;
          const eLen = Math.hypot(bX - aX, bZ - aZ);
          const spans = Math.max(1, Math.ceil(Math.max(1e-6, eLen - 1e-4) / postSpacing));
          for (let s = 0; s <= spans; s++) {
            const f = s / spans;
            tryAddPost(lerp(aX, bX, f), lerp(aZ, bZ, f), postSize * 1.6);
          }
        }
        // Interior grid support posts for wide decks
        const nx = Math.max(1, Math.ceil((maxX - minX) / postSpacing));
        const nz = Math.max(1, Math.ceil((maxZ - minZ) / postSpacing));
        for (let ix = 1; ix < nx; ix++) {
          for (let iz = 1; iz < nz; iz++) {
            const gx = minX + ((maxX - minX) * ix) / nx;
            const gz = minZ + ((maxZ - minZ) * iz) / nz;
            tryAddPost(gx, gz, postSpacing * 0.45);
          }
        }
        for (let pi = 0; pi < postCenters.length; pi++) {
          const [px, pz] = postCenters[pi];
          b.addBox(1, px - halfP, postBotY, pz - halfP, px + halfP, postTopY, pz + halfP, 1);
        }
      }

      // 4. Optional continuous perimeter apron/lattice skirt (group 2)
      if (emitSkirt) {
        emitPerimeterWall(2, 0.012, 0.022, 0, yFasciaBot - 0.001);
      }

      b.applyTo(this);
      const deckSlots = emitSkirt ? ['decking', 'fascia', 'skirt'] : ['decking', 'fascia'];
      this.userData = {
        materialSlots: deckSlots,
        xr: {navigable: 'walkable'},
        deck: {
          elevation,
          boardOrientation: boardOrient,
          hasPosts: wantPosts,
          hasSkirt: emitSkirt,
        },
        frames: {
          base: {position: [cx, 0, cz], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [cx, elevation, cz], normal: [0, 1, 0], up: [0, 0, 1]},
          north: {position: [cx, elevation, minZ], normal: [0, 0, -1], up: [0, 1, 0]},
          south: {position: [cx, elevation, maxZ], normal: [0, 0, 1], up: [0, 1, 0]},
          west: {position: [minX, elevation, cz], normal: [-1, 0, 0], up: [0, 1, 0]},
          east: {position: [maxX, elevation, cz], normal: [1, 0, 0], up: [0, 1, 0]},
        },
      };
      if (clampedByBudget) {
        kd(this, 'THREE.Landscape.DeckGeometry', 'Deck plank count was reduced to satisfy maxTriangles budget.');
      }
    }
  }

  // =========================================================================
  // 8. GateGeometry & createGateGroup (matching FenceStyle + KHR_interactivity)
  // =========================================================================
  const emitGateParts = (
    frameB: MeshBuilder,
    leafB: MeshBuilder,
    frameSlotIdx: {posts: number; hardware: number},
    leafSlotIdx: {boards: number; posts: number; hardware: number; backing: number},
    opts: GateOptions,
    pivotLocal: boolean,
    staticSwingRad = 0,
  ): {
    width: number;
    height: number;
    postSize: number;
    hinge: 'left' | 'right';
    swingDirection: 'in' | 'out';
    openAngleDeg: number;
    swingRad: number;
    pivot: V3;
    hasBacking: boolean;
    style: FenceStyle;
    wantDoubleSided: boolean;
    doubleSided: boolean;
  } => {
    const styleRaw = opts.style;
    const style: FenceStyle =
      styleRaw === 'board' || styleRaw === 'shiplap' || styleRaw === 'picket' ? styleRaw : 'board';
    const orientation: FenceOrientation = opts.orientation === 'vertical' ? 'vertical' : 'horizontal';
    const wantDoubleSided = opts.doubleSided === true;
    const doubleSided = wantDoubleSided && (style === 'shiplap' || style === 'board');
    const width = clamp(num(opts.width, 1.05), 0.55, 3.0);
    const height = clamp(num(opts.height, style === 'picket' ? 1.1 : 1.8), 0.5, 3.5);
    const postSize = clamp(num(opts.postSize, 0.10), 0.05, 0.25);
    const halfP = postSize * 0.5;
    const postEmbedDepth = clamp(num(opts.postEmbedDepth, 0), 0, 1.5);
    const defBW = style === 'picket' ? 0.09 : 0.14;
    const defGap = style === 'picket' ? 0.06 : style === 'shiplap' ? 0.01 : 0.006;
    const boardWidth = clamp(num(opts.boardWidth, defBW), 0.03, 0.4);
    const boardGap = clamp(num(opts.boardGap, defGap), 0, 0.3);
    const thickness = clamp(num(opts.thickness, 0.025), 0.008, 0.1);
    const topCap = opts.topCap !== undefined ? Boolean(opts.topCap) : style === 'shiplap';
    const hinge: 'left' | 'right' = opts.hinge === 'right' ? 'right' : 'left';
    const swingDirection: 'in' | 'out' = opts.swingDirection === 'out' ? 'out' : 'in';
    const openAngleDeg = clamp(num(opts.openAngleDeg, 95), 15, 150);
    const latch: GateLatchStyle =
      opts.latch === 'thumb' || opts.latch === 'none' ? opts.latch : 'lever';

    // Keep entire leaf assembly (boards + Z-frame) cleanly centered inside [-halfP + 7 mm, +halfP - 7 mm]
    // so both faces clear post depth without TL308 coplanar overlap or hinge-post clipping when swinging open.
    const maxLeafHalfZ = Math.max(0.012, halfP - 0.007);
    const effBoardT = doubleSided
      ? Math.min(thickness, Math.max(0.008, (maxLeafHalfZ - 0.006) * 0.72))
      : Math.min(thickness, Math.max(0.008, maxLeafHalfZ * 1.1));
    const frameHalfT = doubleSided
      ? Math.max(0.004, Math.min(0.016, maxLeafHalfZ - effBoardT - 0.002))
      : Math.max(0.004, Math.min(0.016, (2 * maxLeafHalfZ - effBoardT - 0.002) * 0.5));
    const dblFaceDist = doubleSided ? frameHalfT + effBoardT * 0.5 + 0.002 : 0;
    const halfSingleStack = (effBoardT + 0.002 + frameHalfT * 2) * 0.5;
    const singleBoardZ = doubleSided ? 0 : halfSingleStack - effBoardT * 0.5;
    const frameZ = doubleSided ? 0 : -halfSingleStack + frameHalfT;
    const leafFrontZ = doubleSided ? dblFaceDist + effBoardT * 0.5 : halfSingleStack;
    const leafBackZ = -leafFrontZ;
    const capHalfZ = topCap ? Math.min(halfP - 0.006, leafFrontZ + 0.004) : leafFrontZ;

    const hw = width * 0.5;
    const hingeSign = hinge === 'right' ? 1 : -1;
    const swingSign = (hinge === 'left' ? 1 : -1) * (swingDirection === 'in' ? 1 : -1);
    const swingRad = swingSign * openAngleDeg * DEG2RAD;
    const hingeX = hingeSign * hw;
    const hingeMag = Math.min(halfP - 0.004, Math.max(halfP * 0.65, capHalfZ + 0.002));
    const hingeZ = swingDirection === 'out' ? hingeMag : -hingeMag;
    const pivot: V3 = [hingeX, 0, hingeZ];
    const leafOffset: V3 = pivotLocal ? pivot : [0, 0, 0];
    const hasBacking = style === 'shiplap';
    const capH = 0.035;
    const postTopY = height + 0.04;
    const leafBotY = 0.04;
    const leafTopY = height;
    const leafX0 = -hw + 0.012;
    const leafX1 = hw - 0.012;
    const leafSpanW = Math.max(0.2, leafX1 - leafX0);
    const leafSpanH = Math.max(0.2, leafTopY - leafBotY);
    const latchY = clamp(Math.min(height - 0.16, 0.98), leafBotY + 0.12, leafTopY - 0.10);

    // 1. Flanking hinge & latch posts (frame)
    for (const sx of [-1, 1]) {
      const px = sx * (hw + halfP);
      frameB.addBox(frameSlotIdx.posts, px - halfP, -postEmbedDepth, -halfP, px + halfP, postTopY, halfP, 1);
      if (topCap) {
        const capW = halfP + 0.01;
        frameB.addBox(frameSlotIdx.posts, px - capW, postTopY, -capW, px + capW, postTopY + capH, capW, 1);
      }
    }
    // Hinge knuckles on hinge post & latch strike on latch post
    const hingeYs = [leafBotY + leafSpanH * 0.2, leafBotY + leafSpanH * 0.8];
    for (const hy of hingeYs) {
      frameB.addBox(
        frameSlotIdx.hardware,
        hingeX - 0.010,
        hy - 0.022,
        hingeZ - 0.010,
        hingeX + 0.010,
        hy + 0.022,
        hingeZ + 0.010,
        1,
      );
    }
    if (latch !== 'none') {
      const latchPostFaceX = -hingeSign * hw;
      const sx0 = Math.min(latchPostFaceX, latchPostFaceX + hingeSign * 0.010);
      const sx1 = Math.max(latchPostFaceX, latchPostFaceX + hingeSign * 0.010);
      frameB.addBox(frameSlotIdx.hardware, sx0, latchY - 0.04, -0.022, sx1, latchY + 0.04, 0.022, 1);
    }

    // Transform helper for leaf geometry (supports both pivot-local output and static openFraction rotation)
    const ca = Math.cos(staticSwingRad);
    const sa = Math.sin(staticSwingRad);
    const axL: V3 = [ca, 0, -sa];
    const azL: V3 = [sa, 0, ca];
    const xformPt = (x: number, y: number, z: number): V3 => {
      if (Math.abs(staticSwingRad) > 1e-6) {
        const rx = x - pivot[0];
        const rz = z - pivot[2];
        return [
          pivot[0] + rx * ca + rz * sa - leafOffset[0],
          y - leafOffset[1],
          pivot[2] - rx * sa + rz * ca - leafOffset[2],
        ];
      }
      return [x - leafOffset[0], y - leafOffset[1], z - leafOffset[2]];
    };
    const addLeafBox = (
      matIdx: number,
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      rotateUv90 = false,
      posZMat = matIdx,
      negZMat = matIdx,
    ) => {
      const cxL = (x0 + x1) * 0.5;
      const cyL = (y0 + y1) * 0.5;
      const czL = (z0 + z1) * 0.5;
      leafB.addOrientedBox(
        matIdx,
        xformPt(cxL, cyL, czL),
        axL,
        [0, 1, 0],
        azL,
        Math.max(1e-4, (x1 - x0) * 0.5),
        Math.max(1e-4, (y1 - y0) * 0.5),
        Math.max(1e-4, (z1 - z0) * 0.5),
        1,
        rotateUv90,
        posZMat,
        negZMat,
      );
    };

    // 2. Gate leaf structural Z-frame (stiles, rails, diagonal brace)
    const stileW = 0.055;
    const railH = 0.065;
    const railY0 = leafBotY + 0.08;
    const railY1 = leafTopY - 0.12;
    addLeafBox(leafSlotIdx.posts, leafX0, leafBotY, frameZ - frameHalfT, leafX0 + stileW, leafTopY, frameZ + frameHalfT, true);
    addLeafBox(leafSlotIdx.posts, leafX1 - stileW, leafBotY, frameZ - frameHalfT, leafX1, leafTopY, frameZ + frameHalfT, true);
    addLeafBox(leafSlotIdx.posts, leafX0 + stileW + 0.001, railY0, frameZ - frameHalfT, leafX1 - stileW - 0.001, railY0 + railH, frameZ + frameHalfT);
    addLeafBox(leafSlotIdx.posts, leafX0 + stileW + 0.001, railY1 - railH, frameZ - frameHalfT, leafX1 - stileW - 0.001, railY1, frameZ + frameHalfT);
    // Diagonal anti-sag brace running upward from hinge bottom to latch top
    const diagA: V3 = [hinge === 'left' ? leafX0 + stileW : leafX1 - stileW, railY0 + railH, frameZ];
    const diagB: V3 = [hinge === 'left' ? leafX1 - stileW : leafX0 + stileW, railY1 - railH, frameZ];
    const ddx = diagB[0] - diagA[0], ddy = diagB[1] - diagA[1];
    const dLen = Math.hypot(ddx, ddy);
    if (dLen > 0.12) {
      const ux = ddx / dLen, uy = ddy / dLen;
      const dAx: V3 = [ux * ca, uy, -ux * sa];
      const dAy: V3 = [-uy * ca, ux, uy * sa];
      leafB.addOrientedBox(
        leafSlotIdx.posts,
        xformPt((diagA[0] + diagB[0]) * 0.5, (diagA[1] + diagB[1]) * 0.5, frameZ),
        dAx,
        dAy,
        azL,
        dLen * 0.5 - 0.01,
        0.028,
        Math.max(0.004, frameHalfT - 0.002),
        1,
      );
    }

    // 3. Leaf boards / shiplap / pickets
    const sides: ReadonlyArray<readonly [number, number]> = doubleSided
      ? [[1, dblFaceDist], [-1, -dblFaceDist]]
      : [[1, singleBoardZ]];
    const isVertShiplap = style === 'shiplap' && orientation === 'vertical';
    const shClear = Math.max(0.002, 0.08 * effBoardT);
    const shRem = Math.max(0.002, effBoardT - shClear);
    const shBackHT = Math.min(effBoardT * 0.22, shRem * 0.45);
    const shBoardHT = Math.max(0.0005, (shRem - shBackHT * 2) * 0.5);
    const shBackOff = effBoardT * 0.5 - shBackHT;
    const shBoardOff = effBoardT * 0.5 - shBoardHT;

    if (style === 'shiplap' && !isVertShiplap) {
      for (const [fSign, sLat] of sides) {
        const bkZ = sLat - fSign * shBackOff;
        // Only the board-facing groove face receives backing slot; rear face + edges stay in boards (matching FenceGeometry)
        addLeafBox(
          leafSlotIdx.boards,
          leafX0,
          leafBotY,
          bkZ - shBackHT,
          leafX1,
          leafTopY,
          bkZ + shBackHT,
          false,
          fSign > 0 ? leafSlotIdx.backing : leafSlotIdx.boards,
          fSign < 0 ? leafSlotIdx.backing : leafSlotIdx.boards,
        );
      }
      const pitch = boardWidth + boardGap;
      const rows = Math.max(1, Math.min(32, Math.floor((leafSpanH + boardGap) / pitch)));
      const rowH = (leafSpanH - (rows - 1) * boardGap) / rows;
      for (let r = 0; r < rows; r++) {
        const y0 = leafBotY + r * (rowH + boardGap);
        for (const [fSign, sLat] of sides) {
          const bZ = sLat + fSign * shBoardOff;
          addLeafBox(leafSlotIdx.boards, leafX0, y0, bZ - shBoardHT, leafX1, y0 + rowH, bZ + shBoardHT);
        }
      }
    } else if (isVertShiplap) {
      for (const [fSign, sLat] of sides) {
        const bkZ = sLat - fSign * shBackOff;
        addLeafBox(
          leafSlotIdx.boards,
          leafX0,
          leafBotY,
          bkZ - shBackHT,
          leafX1,
          leafTopY,
          bkZ + shBackHT,
          true,
          fSign > 0 ? leafSlotIdx.backing : leafSlotIdx.boards,
          fSign < 0 ? leafSlotIdx.backing : leafSlotIdx.boards,
        );
      }
      const grooveGap = Math.max(boardGap, 0.004);
      const count = Math.max(1, Math.min(32, Math.floor((leafSpanW + grooveGap) / (boardWidth + grooveGap))));
      const actualW = (leafSpanW - (count - 1) * grooveGap) / count;
      for (let k = 0; k < count; k++) {
        const bx0 = leafX0 + k * (actualW + grooveGap);
        for (const [fSign, sLat] of sides) {
          const bZ = sLat + fSign * shBoardOff;
          addLeafBox(leafSlotIdx.boards, bx0, leafBotY, bZ - shBoardHT, bx0 + actualW, leafTopY, bZ + shBoardHT, true);
        }
      }
    } else if (style === 'board') {
      const count = Math.max(1, Math.min(32, Math.floor((leafSpanW + boardGap) / (boardWidth + boardGap))));
      const actualW = (leafSpanW - (count - 1) * boardGap) / count;
      for (let k = 0; k < count; k++) {
        const bx0 = leafX0 + k * (actualW + boardGap);
        for (const [, sLat] of sides) {
          addLeafBox(leafSlotIdx.boards, bx0, leafBotY, sLat - effBoardT * 0.5, bx0 + actualW, leafTopY, sLat + effBoardT * 0.5, true);
        }
      }
    } else {
      // 'picket'
      const pitch = boardWidth + Math.max(boardGap, 0.02);
      const count = Math.max(2, Math.min(32, Math.floor((leafSpanW + boardGap) / pitch)));
      const step = leafSpanW / count;
      const pW = Math.min(boardWidth, step * 0.72);
      const tipH = Math.min(pW * 0.65, leafSpanH * 0.14);
      const bodyTop = Math.max(leafBotY + 0.06, leafTopY - tipH);
      const pht = effBoardT * 0.5;
      const pZ0 = singleBoardZ - pht;
      const pZ1 = singleBoardZ + pht;
      for (let k = 0; k < count; k++) {
        const pcx = leafX0 + (k + 0.5) * step;
        const phw = pW * 0.5;
        addLeafBox(leafSlotIdx.boards, pcx - phw, leafBotY, pZ0, pcx + phw, bodyTop, pZ1, true);
        const lF = xformPt(pcx - phw, bodyTop, pZ1);
        const rF = xformPt(pcx + phw, bodyTop, pZ1);
        const tF = xformPt(pcx, leafTopY, pZ1);
        const lB = xformPt(pcx - phw, bodyTop, pZ0);
        const rB = xformPt(pcx + phw, bodyTop, pZ0);
        const tB = xformPt(pcx, leafTopY, pZ0);
        const u0 = bodyTop - leafBotY;
        leafB.addTri(leafSlotIdx.boards, lF, rF, tF, [u0, 0], [u0, pW], [u0 + tipH, phw]);
        leafB.addTri(leafSlotIdx.boards, rB, lB, tB, [u0, 0], [u0, pW], [u0 + tipH, phw]);
        leafB.addQuad(leafSlotIdx.boards, lB, lF, tF, tB, [u0, 0], [u0, effBoardT], [u0 + tipH, effBoardT], [u0 + tipH, 0]);
        leafB.addQuad(leafSlotIdx.boards, rF, rB, tB, tF, [u0, 0], [u0, effBoardT], [u0 + tipH, effBoardT], [u0 + tipH, 0]);
      }
    }

    // Optional leaf top cap rail (clamped >= 6 mm inside post depth to stay TL308-safe)
    if (topCap) {
      addLeafBox(leafSlotIdx.posts, leafX0, leafTopY, -capHalfZ, leafX1, leafTopY + capH, capHalfZ);
    }

    // 4. Strap hinges & latch hardware on leaf
    const strapLen = Math.min(0.24, leafSpanW * 0.28);
    const strapZ = swingDirection === 'out' ? leafFrontZ + 0.004 : leafBackZ - 0.004;
    for (const hy of hingeYs) {
      const sx0 = hinge === 'left' ? leafX0 : leafX1 - strapLen;
      const sx1 = hinge === 'left' ? leafX0 + strapLen : leafX1;
      addLeafBox(leafSlotIdx.hardware, sx0, hy - 0.018, strapZ - 0.003, sx1, hy + 0.018, strapZ + 0.003);
    }
    if (latch !== 'none') {
      const latchEdgeX = hinge === 'left' ? leafX1 - 0.055 : leafX0 + 0.055;
      const lxDir = hinge === 'left' ? -1 : 1;
      // Front & back escutcheon plates
      for (const sideZ of [leafFrontZ + 0.004, leafBackZ - 0.004]) {
        const sgn = sideZ > 0 ? 1 : -1;
        addLeafBox(leafSlotIdx.hardware, latchEdgeX - 0.022, latchY - 0.065, sideZ - 0.003, latchEdgeX + 0.022, latchY + 0.065, sideZ + 0.003);
        if (latch === 'lever') {
          // Horizontal lever stem + handle bar
          addLeafBox(leafSlotIdx.hardware, latchEdgeX - 0.008, latchY - 0.008, sideZ, latchEdgeX + 0.008, latchY + 0.008, sideZ + sgn * 0.036);
          const hx0 = Math.min(latchEdgeX, latchEdgeX + lxDir * 0.11);
          const hx1 = Math.max(latchEdgeX, latchEdgeX + lxDir * 0.11);
          addLeafBox(leafSlotIdx.hardware, hx0, latchY - 0.010, sideZ + sgn * 0.030, hx1, latchY + 0.010, sideZ + sgn * 0.044);
        } else {
          // Classic Suffolk thumb-latch vertical grip handle + thumb paddle
          addLeafBox(leafSlotIdx.hardware, latchEdgeX - 0.008, latchY - 0.055, sideZ + sgn * 0.028, latchEdgeX + 0.008, latchY + 0.035, sideZ + sgn * 0.042);
          addLeafBox(leafSlotIdx.hardware, latchEdgeX - 0.008, latchY - 0.055, sideZ, latchEdgeX + 0.008, latchY - 0.040, sideZ + sgn * 0.030);
          addLeafBox(leafSlotIdx.hardware, latchEdgeX - 0.008, latchY + 0.020, sideZ, latchEdgeX + 0.008, latchY + 0.035, sideZ + sgn * 0.030);
          addLeafBox(leafSlotIdx.hardware, latchEdgeX - 0.014, latchY + 0.038, sideZ + sgn * 0.005, latchEdgeX + 0.014, latchY + 0.052, sideZ + sgn * 0.046);
        }
      }
    }

    return {
      width,
      height,
      postSize,
      hinge,
      swingDirection,
      openAngleDeg,
      swingRad,
      pivot,
      hasBacking,
      style,
      wantDoubleSided,
      doubleSided,
    };
  };

  class GateGeometry extends BufferGeometry {
    constructor(options?: GateOptions) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt(
        'THREE.Landscape.GateGeometry',
        opts,
        GATE_KEYS,
        {
          style: FENCE_STYLE_ENUM,
          orientation: FENCE_ORIENT_ENUM,
          hinge: GATE_HINGE_ENUM,
          swingDirection: GATE_SWING_ENUM,
          latch: GATE_LATCH_ENUM,
          detail: DETAIL_ENUM,
        },
        this,
      );
      const style: FenceStyle =
        opts.style === 'board' || opts.style === 'shiplap' || opts.style === 'picket'
          ? opts.style
          : 'board';
      const hasBacking = style === 'shiplap';
      const b = createBuilder(hasBacking ? 4 : 3);
      const openFrac = clamp(num(opts.openFraction, 0), 0, 1);
      const hinge: 'left' | 'right' = opts.hinge === 'right' ? 'right' : 'left';
      const swingDirection: 'in' | 'out' = opts.swingDirection === 'out' ? 'out' : 'in';
      const openAngleDeg = clamp(num(opts.openAngleDeg, 95), 15, 150);
      const swingSign = (hinge === 'left' ? 1 : -1) * (swingDirection === 'in' ? 1 : -1);
      const staticRad = swingSign * openAngleDeg * DEG2RAD * openFrac;
      const meta = emitGateParts(
        b,
        b,
        {posts: 1, hardware: 2},
        {boards: 0, posts: 1, hardware: 2, backing: hasBacking ? 3 : 1},
        opts,
        false,
        staticRad,
      );
      b.applyTo(this);
      const slots = hasBacking ? ['boards', 'posts', 'hardware', 'backing'] : ['boards', 'posts', 'hardware'];
      const totalHalfW = meta.width * 0.5 + meta.postSize;
      this.userData = {
        materialSlots: slots,
        gate: {
          width: meta.width,
          height: meta.height,
          style: meta.style,
          hinge: meta.hinge,
          swingDirection: meta.swingDirection,
          openAngleDeg: meta.openAngleDeg,
        },
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [0, meta.height, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          left: {position: [-totalHalfW, meta.height * 0.5, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [totalHalfW, meta.height * 0.5, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          hinge: {position: [...meta.pivot], normal: [0, 1, 0], up: [0, 0, 1]},
        },
      };
      if (meta.wantDoubleSided && !meta.doubleSided) {
        kd(
          this,
          'THREE.Landscape.GateGeometry',
          `doubleSided is only supported for 'shiplap' and 'board' styles (ignored for '${meta.style}').`,
        );
      }
    }
  }

  let gateSeq = 0;
  // tslint:disable-next-line:no-any
  const createGateGroup = (options?: GateGroupOptions, materialSpec?: any): any =>
    vGrp(
      'THREE.Landscape.createGateGroup',
      options,
      GATE_GROUP_KEYS,
      {
        style: FENCE_STYLE_ENUM,
        orientation: FENCE_ORIENT_ENUM,
        hinge: GATE_HINGE_ENUM,
        swingDirection: GATE_SWING_ENUM,
        latch: GATE_LATCH_ENUM,
        detail: DETAIL_ENUM,
      },
      () => {
        const opts: GateGroupOptions = options && typeof options === 'object' ? options : {};
        const gName =
          typeof opts.name === 'string' && opts.name.trim()
            ? opts.name.trim().slice(0, 64)
            : `Gate${++gateSeq}`;
        const interactive = opts.interactive !== false;
        const duration = clamp(num(opts.duration, 0.55), 0.05, 5.0);
        const style: FenceStyle =
          opts.style === 'board' || opts.style === 'shiplap' || opts.style === 'picket'
            ? opts.style
            : 'board';
        const hasBacking = style === 'shiplap';
        const bFrame = createBuilder(2); // 0: posts, 1: hardware
        const bLeaf = createBuilder(hasBacking ? 4 : 3); // 0: boards, 1: posts, 2: hardware, 3?: backing

        // Honor openFraction when interactive === false by baking staticSwingRad in pivot-local space
        const openFrac = clamp(num(opts.openFraction, 0), 0, 1);
        const hinge: 'left' | 'right' = opts.hinge === 'right' ? 'right' : 'left';
        const swingDirection: 'in' | 'out' = opts.swingDirection === 'out' ? 'out' : 'in';
        const openAngleDeg = clamp(num(opts.openAngleDeg, 95), 15, 150);
        const swingSign = (hinge === 'left' ? 1 : -1) * (swingDirection === 'in' ? 1 : -1);
        const staticSwingRad = !interactive ? swingSign * openAngleDeg * DEG2RAD * openFrac : 0;
        const meta = emitGateParts(
          bFrame,
          bLeaf,
          {posts: 0, hardware: 1},
          {boards: 0, posts: 1, hardware: 2, backing: hasBacking ? 3 : 1},
          opts,
          true,
          staticSwingRad,
        );

        const frameGeom = new BufferGeometry();
        bFrame.applyTo(frameGeom);
        frameGeom.userData = {materialSlots: ['posts', 'hardware']};

        const leafGeom = new BufferGeometry();
        bLeaf.applyTo(leafGeom);
        leafGeom.userData = {
          materialSlots: hasBacking
            ? ['boards', 'posts', 'hardware', 'backing']
            : ['boards', 'posts', 'hardware'],
        };

        const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
        const root = new Group();
        root.name = gName;

        const frameMatSpec = Array.isArray(materialSpec)
          ? [
              materialSpec[1] !== undefined ? materialSpec[1] : materialSpec[0],
              materialSpec[2] !== undefined ? materialSpec[2] : materialSpec[materialSpec.length - 1],
            ]
          : materialSpec;
        const frameMesh = new Mesh(frameGeom, materials(frameGeom, frameMatSpec));
        frameMesh.name = `${gName}_frame`;
        root.add(frameMesh);

        const leafGroup = new Group();
        leafGroup.name = `${gName}_leaf`;
        leafGroup.position.set(r6(meta.pivot[0]), r6(meta.pivot[1]), r6(meta.pivot[2]));
        if (interactive) {
          const half = meta.swingRad * 0.5;
          leafGroup.userData.xr = {interact: 'door'};
          leafGroup.userData.interactivity = {
            onSelect: [
              {
                action: 'toggleTransform',
                property: 'rotation',
                to: [0, r6(Math.sin(half)), 0, r6(Math.cos(half))],
                duration,
              },
            ],
          };
        }
        const leafMesh = new Mesh(leafGeom, materials(leafGeom, materialSpec));
        leafMesh.name = `${gName}_leaf_mesh`;
        leafGroup.add(leafMesh);
        root.add(leafGroup);

        const totalHalfW = meta.width * 0.5 + meta.postSize;
        root.userData = {
          gate: {
            width: meta.width,
            height: meta.height,
            style: meta.style,
            hinge: meta.hinge,
            swingDirection: meta.swingDirection,
            openAngleDeg: meta.openAngleDeg,
            interactive,
            leafName: leafGroup.name,
          },
          frames: {
            base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
            top: {position: [0, meta.height, 0], normal: [0, 1, 0], up: [0, 0, 1]},
            left: {position: [-totalHalfW, meta.height * 0.5, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
            right: {position: [totalHalfW, meta.height * 0.5, 0], normal: [1, 0, 0], up: [0, 1, 0]},
            hinge: {position: [...meta.pivot], normal: [0, 1, 0], up: [0, 0, 1]},
          },
        };
        if (meta.wantDoubleSided && !meta.doubleSided) {
          kd(
            root,
            'THREE.Landscape.createGateGroup',
            `doubleSided is only supported for 'shiplap' and 'board' styles (ignored for '${meta.style}').`,
            true,
          );
        }
        return root;
      },
    );

  const SLOT_COL: Record<string, number> = {
    bark: 0x6c5846, foliage: 0x5c8a45, surface: 0x6a8348, skirt: 0x2c2c2c,
    wall: 0x8d887e, coping: 0xb8b2a6, curb: 0xb8b2a6, boards: 0x8e6b48,
    posts: 0x4a423a, backing: 0x26221e, decking: 0x8d6746, fascia: 0x664c37,
    hardware: 0x26282c, context: 0x5c7640,
  };
  // Resolve slot-keyed materials matching `geo.userData.materialSlots` (mirrors THREE.Furniture.materials).
  // tslint:disable-next-line:no-any
  const materials = (geo: any, spec?: Record<string, unknown> | any): any => {
    const slots: string[] = Array.isArray(geo?.userData?.materialSlots) ? geo.userData.materialSlots : [];
    const hasOwn = Object.prototype.hasOwnProperty;
    const hasCol = Boolean(geo?.attributes?.color);
    const mkM = (o: Record<string, unknown>, slot: string) =>
      new MeshStandardMaterial({roughness: 0.86, metalness: 0, ...(slot === 'bark' && hasCol ? {vertexColors: true} : null), ...o});
    const fallback = (slot: string) =>
      mkM({color: hasOwn.call(SLOT_COL, slot) ? SLOT_COL[slot] : 0x888888, ...(slot === 'bark' && hasCol ? {roughness: 0.92} : null)}, slot);
    // tslint:disable-next-line:no-any
    const lookupFinishPreset = (name: string): any => {
      for (const nsKey of ['Interior', 'Furniture']) {
        // tslint:disable-next-line:no-any
        let ns: any = reg?.authorNamespace?.[nsKey];
        if (!ns) { try { if (nsKey in threeNs) ns = threeNs[nsKey]; } catch {} }
        const presets = ns?.FINISH_PRESETS;
        if (presets && hasOwn.call(presets, name)) return presets[name];
      }
      return undefined;
    };
    // tslint:disable-next-line:no-any
    const coerceMat = (v: any, slot: string): any => {
      if (v == null) return fallback(slot);
      if (typeof v === 'object' && v.isMaterial) return v;
      if (typeof v === 'number') return mkM({color: v}, slot);
      if (typeof v === 'string') {
        const p = lookupFinishPreset(v);
        return mkM(p ? {color: p.color, roughness: p.roughness ?? 0.86, metalness: p.metalness ?? 0} : {color: v}, slot);
      }
      return typeof v === 'object' && !Array.isArray(v) ? mkM(v, slot) : fallback(slot);
    };
    const MAT_OPT_KEYS = 'color map roughness metalness side opacity transparent emissive normalMap roughnessMap'.split(' ');
    const isSingleMatOpts = (obj: any): boolean =>
      obj && typeof obj === 'object' && !Array.isArray(obj) && !obj.isMaterial &&
      slots.every((s) => !hasOwn.call(obj, s)) && MAT_OPT_KEYS.some((k) => hasOwn.call(obj, k));
    const oneOr = (out: any[]) => (out.length === 1 ? out[0] : out);
    if (slots.length === 0) return Array.isArray(spec) ? (spec.length ? coerceMat(spec[0], 'surface') : fallback('surface')) : coerceMat(spec, 'surface');
    if (Array.isArray(spec)) {
      if (!spec.length) return oneOr(slots.map(fallback));
      const pi = slots.indexOf('posts');
      const si = slots.indexOf('surface');
      return oneOr(slots.map((s, i) => coerceMat(
        spec[i] !== undefined
          ? spec[i]
          : s === 'backing' && pi >= 0 && spec[pi] !== undefined
            ? spec[pi]
            : s === 'context' && si >= 0 && spec[si] !== undefined
              ? spec[si]
              : spec[spec.length - 1],
        s,
      )));
    }
    if (spec && typeof spec === 'object' && !spec.isMaterial && !isSingleMatOpts(spec)) {
      return oneOr(slots.map((s) => coerceMat(
        hasOwn.call(spec, s)
          ? spec[s]
          : s === 'backing' && hasOwn.call(spec, 'posts')
            ? spec.posts
            : s === 'context' && hasOwn.call(spec, 'surface')
              ? spec.surface
              : s === 'fascia' && hasOwn.call(spec, 'posts')
                ? spec.posts
                : undefined,
        s,
      )));
    }
    if (spec != null) { const m = coerceMat(spec, slots[0]); return oneOr(slots.map(() => m)); }
    return oneOr(slots.map(fallback));
  };

  const Landscape = {
    MAX_LAND_POINTS: MAX_POINTS,
    MAX_LAND_SEGMENTS: MAX_SEGS,
    MAX_LAND_INSTANCES: MAX_INST,
    MAX_LAND_BOARDS: MAX_BOARDS,
    MAX_LAND_BRANCHES: MAX_BRANCHES,
    MAX_LAND_TRIANGLES: MAX_TRIS,
    materials,
    TreeGeometry,
    createTree,
    PlantGeometry,
    createPlantPatch,
    TerrainGeometry,
    createTerrainGroup,
    RetainingWallGeometry,
    PathGeometry,
    FenceGeometry,
    DeckGeometry,
    GateGeometry,
    createGateGroup,
  };

  for (const Ctor of [
    TreeGeometry,
    PlantGeometry,
    TerrainGeometry,
    RetainingWallGeometry,
    PathGeometry,
    FenceGeometry,
    DeckGeometry,
    GateGeometry,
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
