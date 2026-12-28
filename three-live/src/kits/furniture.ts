/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Furniture & Furnishings domain kit for `<three-live>`
 * and `<xr-live>` (`THREE.Furniture.*`).
 *
 * Provides 12 composable, grounded (`y = 0`) residential and commercial
 * furniture constructors with orthogonal options (no preset aliases), shared
 * `kit-interior` semantic material slots and finish presets, `userData.frames`
 * attachment anchors, `userData.clearance` architectural envelopes, and
 * `userData.asset` vendor-GLB swap hooks, plus 5 composed/instanced/interactive
 * helpers (`createDiningSet`, `createPlanter`, `createLampGroup`,
 * `createCredenzaGroup`, `createNightstandGroup`).
 *
 * Architecture:
 * - Zero static imports into `compiler-bundle.ts` (Layer 4 pluggable kit).
 * - `installFurnitureKit(threeNs, reg)` is 100% self-contained so it can be
 *   serialized directly into Web Workers and the Rust/Boa compiler sandbox.
 * - `PlanterGeometry` is a container only; `createPlanter` delegates foliage to
 *   `THREE.Landscape` when loaded, otherwise attaches a `userData.asset` slot.
 */

import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from '../plugin';

/** Maximum default triangles produced by a single furniture geometry call. */
export const MAX_FURN_TRIANGLES = 12000;
/** Maximum chairs placed by `createDiningSet`. */
export const MAX_FURN_CHAIRS = 24;
/** Maximum compartments / bays on a credenza. */
export const MAX_FURN_BAYS = 6;

/** Level-of-detail selector for furniture geometry tessellation. */
export type FurnitureDetail = 'low' | 'medium' | 'high';

/** Semantic material slot names exposed on `THREE.Furniture` geometries. */
export type FurnitureMaterialSlot =
  | 'wood'
  | 'top'
  | 'metal'
  | 'hardware'
  | 'ceramic'
  | 'glass'
  | 'stone'
  | 'emissive'
  | 'upholstery'
  | 'accent_fabric'
  | 'bedding'
  | 'rug'
  | 'rug_border'
  | 'shade'
  | 'soil';

/** Shared + furniture-specific finish preset identifiers. */
export type FurnitureFinishPreset =
  | 'white-oak'
  | 'walnut'
  | 'maple-interior'
  | 'teak'
  | 'matte-white'
  | 'satin-white'
  | 'matte-black'
  | 'warm-gray'
  | 'charcoal'
  | 'sage-green'
  | 'navy'
  | 'brushed-brass'
  | 'satin-brass'
  | 'brushed-nickel'
  | 'polished-chrome'
  | 'oil-rubbed-bronze'
  | 'gunmetal'
  | 'honed-marble'
  | 'white-quartz'
  | 'terrazzo'
  | 'concrete'
  | 'porcelain-white'
  | 'porcelain-matte-white'
  | 'terracotta'
  | 'clear-glass'
  | 'frosted-glass'
  | 'reeded-glass'
  | 'smoked-glass'
  | 'warm-white-led'
  | 'linen-oat'
  | 'linen-white'
  | 'boucle-cream'
  | 'wool-taupe'
  | 'wool-charcoal'
  | 'velvet-sage'
  | 'velvet-navy'
  | 'velvet-terracotta'
  | 'canvas-sand'
  | 'saddle-leather'
  | 'cognac-leather'
  | 'espresso-leather'
  | 'black-leather'
  | 'woven-rattan'
  | 'washi-paper'
  | 'potting-soil';

/** Semantic slot map passed to `THREE.Furniture.materials(geom, slotMap)`. */
export type FurnitureMaterialSlotMap = Partial<
  Record<FurnitureMaterialSlot | (string & {}), unknown>
>;

/** Architectural clearance envelope attached to `userData.clearance`. */
export interface FurnitureClearance {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly margins: {
    readonly front: number;
    readonly back: number;
    readonly left: number;
    readonly right: number;
    readonly top: number;
  };
}

/** Common options shared across all `THREE.Furniture.*Geometry` constructors. */
export interface FurnitureBaseOptions {
  detail?: FurnitureDetail;
  maxTriangles?: number;
  /** Override the default `userData.asset.id` swap hook slug. */
  assetId?: string;
}

export type SofaShape = 'straight' | 'l-left' | 'l-right' | 'daybed';
export type SofaArmStyle = 'track' | 'rolled' | 'sloped' | 'none';
export type SofaBackStyle = 'cushioned' | 'tight' | 'tufted' | 'low';
export type SofaLegStyle = 'tapered' | 'straight' | 'sled' | 'plinth';

export interface SofaOptions extends FurnitureBaseOptions {
  seats?: number;
  width?: number;
  depth?: number;
  height?: number;
  seatHeight?: number;
  shape?: SofaShape;
  chaiseLength?: number;
  arms?: SofaArmStyle;
  back?: SofaBackStyle;
  legs?: SofaLegStyle;
  throwPillows?: number;
}

export type LoungeChairType = 'armchair' | 'accent' | 'chaise';
export type LoungeChairArmStyle = 'track' | 'wood-open' | 'sloped' | 'none';
export type LoungeChairLegStyle = 'tapered' | 'straight' | 'sled' | 'swivel';

export interface LoungeChairOptions extends FurnitureBaseOptions {
  type?: LoungeChairType;
  width?: number;
  depth?: number;
  height?: number;
  seatHeight?: number;
  arms?: LoungeChairArmStyle;
  legs?: LoungeChairLegStyle;
  reclineDeg?: number;
  ottoman?: boolean;
  throwPillow?: boolean;
}

export type BedSize = 'twin' | 'full' | 'queen' | 'king' | 'cal-king';
export type BedFrameStyle = 'platform' | 'panel' | 'upholstered' | 'canopy';
export type BedHeadboardStyle =
  | 'panel'
  | 'upholstered'
  | 'slatted'
  | 'tufted'
  | 'wingback'
  | 'none';
export type BedLegStyle = 'recessed' | 'tapered' | 'straight' | 'plinth';

export interface BedOptions extends FurnitureBaseOptions {
  size?: BedSize;
  width?: number;
  length?: number;
  headboardHeight?: number;
  frame?: BedFrameStyle;
  headboard?: BedHeadboardStyle;
  legs?: BedLegStyle;
  footboard?: boolean;
  bedding?: boolean;
  pillows?: number;
  bolster?: boolean;
  throwBlanket?: boolean;
}

export type CaseBaseStyle = 'legs' | 'tapered-legs' | 'sled' | 'plinth' | 'floating';
export type CaseFrontStyle = 'slab' | 'shaker' | 'fluted' | 'slatted' | 'glass' | 'recessed-pull';
export type CaseHardwareStyle = 'none' | 'knob' | 'bar' | 'edge' | 'recessed';
export type TopEdgeStyle = 'square' | 'beveled' | 'bullnose' | 'chamfered';

export type NightstandStorageStyle =
  | 'drawer'
  | 'two-drawer'
  | 'drawer-shelf'
  | 'open-shelf'
  | 'door';

export interface NightstandOptions extends FurnitureBaseOptions {
  width?: number;
  depth?: number;
  height?: number;
  storage?: NightstandStorageStyle;
  base?: CaseBaseStyle;
  frontStyle?: CaseFrontStyle;
  hardware?: CaseHardwareStyle;
  topEdge?: TopEdgeStyle;
}

export type TableTopShape = 'rectangle' | 'round' | 'oval' | 'racetrack';
export type TableBaseStyle =
  | 'four-leg'
  | 'tapered-leg'
  | 'pedestal'
  | 'double-pedestal'
  | 'trestle'
  | 'sled'
  | 'drum';

export interface TableOptions extends FurnitureBaseOptions {
  width?: number;
  depth?: number;
  height?: number;
  topShape?: TableTopShape;
  topThickness?: number;
  topEdge?: TopEdgeStyle;
  base?: TableBaseStyle;
  apron?: boolean;
  lowerShelf?: boolean;
}

export type ChairBaseStyle =
  | 'four-leg'
  | 'tapered-leg'
  | 'cantilever'
  | 'sled'
  | 'swivel'
  | 'caster-5star';
export type ChairBackStyle = 'crest' | 'spindle' | 'slat' | 'solid' | 'wishbone' | 'mesh';
export type ChairArmStyle = 'none' | 'open' | 'closed' | 't-arm';
export type ChairSeatStyle = 'upholstered' | 'wood' | 'molded';

export interface ChairOptions extends FurnitureBaseOptions {
  width?: number;
  depth?: number;
  height?: number;
  seatHeight?: number;
  base?: ChairBaseStyle;
  back?: ChairBackStyle;
  arms?: ChairArmStyle;
  seat?: ChairSeatStyle;
}

export type DeskBaseStyle =
  | 'four-leg'
  | 'panel'
  | 'trestle'
  | 'sled'
  | 'pedestal-left'
  | 'pedestal-right'
  | 'pedestal-both'
  | 'standing';

export interface DeskOptions extends FurnitureBaseOptions {
  width?: number;
  depth?: number;
  height?: number;
  base?: DeskBaseStyle;
  topEdge?: TopEdgeStyle;
  drawers?: number;
  modestyPanel?: boolean;
  grommet?: boolean;
  returnSide?: 'none' | 'left' | 'right';
  returnLength?: number;
}

export type StoolBaseStyle = 'pedestal' | 'four-leg' | 'tapered-leg' | 'sled';
export type StoolSeatShape = 'round' | 'saddle' | 'square';
export type StoolBackStyle = 'none' | 'low' | 'mid';
export type StoolFootrestStyle = 'ring' | 'rail' | 'none';

export interface StoolOptions extends FurnitureBaseOptions {
  height?: number;
  seatWidth?: number;
  seatDepth?: number;
  base?: StoolBaseStyle;
  seatShape?: StoolSeatShape;
  back?: StoolBackStyle;
  footrest?: StoolFootrestStyle;
  cushion?: boolean;
}

export type CredenzaLayout =
  | 'doors'
  | 'drawers'
  | 'doors-center-drawers'
  | 'doors-open-shelf';

export interface CredenzaOptions extends FurnitureBaseOptions {
  width?: number;
  depth?: number;
  height?: number;
  bays?: number;
  layout?: CredenzaLayout;
  base?: CaseBaseStyle;
  frontStyle?: CaseFrontStyle;
  hardware?: CaseHardwareStyle;
  topEdge?: TopEdgeStyle;
}

export type RugShape = 'rectangle' | 'round' | 'oval' | 'runner';

export interface RugOptions extends FurnitureBaseOptions {
  width?: number;
  depth?: number;
  thickness?: number;
  shape?: RugShape;
  cornerRadius?: number;
  border?: boolean;
  borderWidth?: number;
  fringe?: boolean;
}

export type LampMount = 'table' | 'floor' | 'arc' | 'desk';
export type LampShadeStyle =
  | 'drum'
  | 'empire'
  | 'dome'
  | 'globe'
  | 'lantern'
  | 'cone'
  | 'cylinder';
export type LampBaseStyle =
  | 'ceramic-vase'
  | 'column'
  | 'tripod'
  | 'weighted-disc'
  | 'block';

export interface LampOptions extends FurnitureBaseOptions {
  mount?: LampMount;
  height?: number;
  shadeRadius?: number;
  shade?: LampShadeStyle;
  base?: LampBaseStyle;
  armReach?: number;
  lit?: boolean;
}

export type PlanterShape = 'cylinder' | 'tapered' | 'bowl' | 'cube' | 'trough' | 'fluted';
export type PlanterStandStyle = 'none' | 'wood-cross' | 'metal-ring' | 'legs';

export interface PlanterOptions extends FurnitureBaseOptions {
  diameter?: number;
  width?: number;
  depth?: number;
  height?: number;
  shape?: PlanterShape;
  stand?: PlanterStandStyle;
  saucer?: boolean;
  soil?: boolean;
  wallThickness?: number;
}

export interface DiningSetOptions {
  name?: string;
  table?: TableOptions;
  chair?: ChairOptions;
  chairCount?: number;
  /** `0` = pulled out ready to sit, `1` = tucked under apron (default `0.45`). */
  tuck?: number;
  detail?: FurnitureDetail;
}

export interface PlanterGroupPlantSpec {
  kind?: string;
  habit?: string;
  height?: number;
  spread?: number;
  seed?: number;
  foliageColor?: number;
}

export interface PlanterGroupOptions extends PlanterOptions {
  name?: string;
  /**
   * Optional plant to mount at `frames.plantMount`.
   * Delegates to `THREE.Landscape.PlantGeometry` / `TreeGeometry` when loaded,
   * otherwise emits an asset anchor node (`userData.asset`) for `AssetResolver`.
   */
  plant?: boolean | string | PlanterGroupPlantSpec;
  plantAssetId?: string;
}

export interface LampGroupOptions extends LampOptions {
  name?: string;
  /** Attach a `THREE.PointLight` at `frames.bulb` (default `true`). */
  light?: boolean;
  lightIntensity?: number;
  lightDistance?: number;
  lightColor?: number;
  /** Attach `KHR_interactivity` tap-to-toggle on the lamp (default `true`). */
  interactive?: boolean;
}

export interface CredenzaGroupOptions extends CredenzaOptions {
  name?: string;
  duration?: number;
  doorOpenAngleDeg?: number;
  drawerExtension?: number;
}

export interface NightstandGroupOptions extends NightstandOptions {
  name?: string;
  duration?: number;
  doorOpenAngleDeg?: number;
  drawerExtension?: number;
}

/**
 * Installs `THREE.Furniture` onto the supplied Three.js namespace.
 *
 * Self-contained with zero closed-over imports so the installer function can be
 * serialized directly into Web Workers and the Rust/Boa compiler sandbox.
 */
// tslint:disable-next-line:no-any
export function installFurnitureKit(threeNs: any, reg?: any): Record<string, any> {
  if (!threeNs || typeof threeNs !== 'object') return {};
  if (reg?.authorNamespace?.Furniture?.SofaGeometry) {
    return {Furniture: reg.authorNamespace.Furniture};
  }
  if (!reg) {
    try {
      if ('Furniture' in threeNs && threeNs.Furniture?.SofaGeometry) {
        return {Furniture: threeNs.Furniture};
      }
    } catch {
      // Strict THREE proxy throws TL110 on unknown keys before registration.
    }
  }
  const BufferGeometryBase = threeNs.BufferGeometry;
  const Float32BufferAttribute = threeNs.Float32BufferAttribute;
  const BufferAttributeCtor = threeNs.BufferAttribute;
  if (
    typeof BufferGeometryBase !== 'function' ||
    typeof Float32BufferAttribute !== 'function'
  ) {
    return {};
  }

  const PI = Math.PI;
  const TAU = PI * 2;
  const MAX_TRIS = 12000;
  const MAX_CHAIRS = 24;
  const MAX_BAYS = 6;

  // Compact TL210/TL211 option validation (matching kit-interior / kit-landscape).
  let __tlVDepth = 0;
  // tslint:disable-next-line:no-any
  const vOpt = (ctor: string, o: unknown, keys: string, enums?: Record<string, string>, target?: any) => {
    if (__tlVDepth === 0) return reg?.validateKitOptions?.(ctor, o, keys, enums, target);
    return undefined;
  };
  const vGrp = <T>(ctor: string, o: unknown, keys: string, enums: Record<string, string> | undefined, build: () => T): T => {
    vOpt(ctor, o, keys, enums);
    __tlVDepth++;
    try {
      return build();
    } finally {
      __tlVDepth--;
    }
  };
  const _eDet = 'low medium high';
  const _eEdge = 'square beveled bullnose chamfered';
  const _eCBase = 'legs tapered-legs sled plinth floating';
  const _eCFront = 'slab shaker fluted slatted glass recessed-pull';
  const _eCHw = 'none knob bar edge recessed';

  // --- Utilities ---
  const clamp = (v: number, lo: number, hi: number): number =>
    v < lo ? lo : v > hi ? hi : v;
  const num = (v: unknown, def: number, lo: number, hi: number): number => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? clamp(n, lo, hi) : def;
  };
  const intNum = (v: unknown, def: number, lo: number, hi: number): number =>
    Math.round(num(v, def, lo, hi));
  const pick = <T extends string>(v: unknown, allowed: readonly T[], def: T): T =>
    typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : def;
  const r6 = (v: number): number => Math.round(v * 1e6) / 1e6;

  const quatY = (degs: number): number[] => {
    const half = (degs * PI) / 360;
    return [0, r6(Math.sin(half)), 0, r6(Math.cos(half))];
  };

  interface RawBuf {
    pos: number[];
    norm: number[];
    uv: number[];
    idx: number[];
  }
  interface TaggedPart {
    slot: string;
    buf: RawBuf;
  }

  const mkBuf = (): RawBuf => ({pos: [], norm: [], uv: [], idx: []});

  const pushVert = (
    b: RawBuf,
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
  ): number => {
    const i = b.pos.length / 3;
    b.pos.push(x, y, z);
    b.norm.push(nx, ny, nz);
    b.uv.push(u, v);
    return i;
  };

  const pushQuad = (
    b: RawBuf,
    a: number,
    c: number,
    d: number,
    e: number,
  ): void => {
    b.idx.push(a, c, d, a, d, e);
  };

  const pushBoxInto = (
    b: RawBuf,
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
  ): void => {
    const lx0 = x0 < x1 ? x0 : x1;
    const lx1 = x0 < x1 ? x1 : x0;
    const ly0 = y0 < y1 ? y0 : y1;
    const ly1 = y0 < y1 ? y1 : y0;
    const lz0 = z0 < z1 ? z0 : z1;
    const lz1 = z0 < z1 ? z1 : z0;
    const dx = lx1 - lx0;
    const dy = ly1 - ly0;
    const dz = lz1 - lz0;
    if (dx < 1e-6 || dy < 1e-6 || dz < 1e-6) return;
    const base = b.pos.length / 3;
    b.pos.push(
      // +Z
      lx0, ly0, lz1, lx1, ly0, lz1, lx1, ly1, lz1, lx0, ly1, lz1,
      // -Z
      lx1, ly0, lz0, lx0, ly0, lz0, lx0, ly1, lz0, lx1, ly1, lz0,
      // +X
      lx1, ly0, lz1, lx1, ly0, lz0, lx1, ly1, lz0, lx1, ly1, lz1,
      // -X
      lx0, ly0, lz0, lx0, ly0, lz1, lx0, ly1, lz1, lx0, ly1, lz0,
      // +Y
      lx0, ly1, lz1, lx1, ly1, lz1, lx1, ly1, lz0, lx0, ly1, lz0,
      // -Y
      lx0, ly0, lz0, lx1, ly0, lz0, lx1, ly0, lz1, lx0, ly0, lz1,
    );
    b.norm.push(
      0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
      0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
      1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
      -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
      0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
      0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
    );
    b.uv.push(
      0, 0, dx, 0, dx, dy, 0, dy,
      0, 0, dx, 0, dx, dy, 0, dy,
      0, 0, dz, 0, dz, dy, 0, dy,
      0, 0, dz, 0, dz, dy, 0, dy,
      0, 0, dx, 0, dx, dz, 0, dz,
      0, 0, dx, 0, dx, dz, 0, dz,
    );
    for (let f = 0; f < 6; f++) {
      const o = base + f * 4;
      b.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
  };

  const rawBox = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
  ): RawBuf => {
    const b = mkBuf();
    pushBoxInto(b, x0, x1, y0, y1, z0, z1);
    return b;
  };

  /**
   * 3-tier chamfered cushion/slab box: crisp top/bottom bevel + angled side
   * transitions so cushions, mattresses, pillows, and beveled tabletops catch
   * highlights cleanly without high triangle counts (52 triangles).
   */
  const rawBeveledBox = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    bevel: number,
  ): RawBuf => {
    const lx0 = Math.min(x0, x1);
    const lx1 = Math.max(x0, x1);
    const ly0 = Math.min(y0, y1);
    const ly1 = Math.max(y0, y1);
    const lz0 = Math.min(z0, z1);
    const lz1 = Math.max(z0, z1);
    const w = lx1 - lx0;
    const h = ly1 - ly0;
    const d = lz1 - lz0;
    if (w < 1e-6 || h < 1e-6 || d < 1e-6) return mkBuf();
    const bv = clamp(bevel, 0, Math.min(w, h, d) * 0.34);
    if (bv < 0.0015) return rawBox(lx0, lx1, ly0, ly1, lz0, lz1);

    const b = mkBuf();
    // 4 horizontal rings from bottom to top, each 8-point chamfered octagon.
    const rings: Array<{y: number; ins: number; corner: number}> = [
      {y: ly0, ins: bv * 0.72, corner: bv * 0.65},
      {y: ly0 + bv, ins: 0, corner: bv * 0.75},
      {y: ly1 - bv, ins: 0, corner: bv * 0.75},
      {y: ly1, ins: bv * 0.72, corner: bv * 0.65},
    ];
    const ringPts = rings.map((r) => {
      const ax0 = lx0 + r.ins;
      const ax1 = lx1 - r.ins;
      const az0 = lz0 + r.ins;
      const az1 = lz1 - r.ins;
      const c = Math.min(r.corner, (ax1 - ax0) * 0.45, (az1 - az0) * 0.45);
      // CCW from top (+Y) view: start at +Z left -> +Z right -> +X front -> ...
      return [
        [ax0 + c, r.y, az1],
        [ax1 - c, r.y, az1],
        [ax1, r.y, az1 - c],
        [ax1, r.y, az0 + c],
        [ax1 - c, r.y, az0],
        [ax0 + c, r.y, az0],
        [ax0, r.y, az0 + c],
        [ax0, r.y, az1 - c],
      ] as Array<[number, number, number]>;
    });

    const bPos = b.pos;
    const bNorm = b.norm;
    const bUv = b.uv;
    const bIdx = b.idx;

    const addFlatQuad = (
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
    ) => {
      const x0 = p0[0], y0 = p0[1], z0 = p0[2];
      const x1 = p1[0], y1 = p1[1], z1 = p1[2];
      const x2 = p2[0], y2 = p2[1], z2 = p2[2];
      const x3 = p3[0], y3 = p3[1], z3 = p3[2];
      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (len < 1e-8) return;
      const inv = 1 / len;
      nx *= inv; ny *= inv; nz *= inv;
      const i0 = bPos.length / 3;
      bPos.push(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3);
      bNorm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
      if (Math.abs(ny) > 0.7) {
        bUv.push(x0 - lx0, z0 - lz0, x1 - lx0, z1 - lz0, x2 - lx0, z2 - lz0, x3 - lx0, z3 - lz0);
      } else if (Math.abs(nx) > Math.abs(nz)) {
        bUv.push(z0 - lz0, y0 - ly0, z1 - lz0, y1 - ly0, z2 - lz0, y2 - ly0, z3 - lz0, y3 - ly0);
      } else {
        bUv.push(x0 - lx0, y0 - ly0, x1 - lx0, y1 - ly0, x2 - lx0, y2 - ly0, x3 - lx0, y3 - ly0);
      }
      bIdx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
    };

    // Stitch consecutive rings
    for (let ri = 0; ri < ringPts.length - 1; ri++) {
      const rA = ringPts[ri];
      const rB = ringPts[ri + 1];
      for (let s = 0; s < 8; s++) {
        const sn = (s + 1) & 7;
        addFlatQuad(rA[s], rA[sn], rB[sn], rB[s]);
      }
    }
    // Top cap (+Y)
    const topR = ringPts[ringPts.length - 1];
    const cx = (lx0 + lx1) * 0.5;
    const cz = (lz0 + lz1) * 0.5;
    const topCenter = pushVert(b, cx, ly1, cz, 0, 1, 0, w * 0.5, d * 0.5);
    const topRingIdx = topR.map((p) =>
      pushVert(b, p[0], p[1], p[2], 0, 1, 0, p[0] - lx0, p[2] - lz0),
    );
    for (let s = 0; s < 8; s++) {
      b.idx.push(topCenter, topRingIdx[s], topRingIdx[(s + 1) & 7]);
    }
    // Bottom cap (-Y)
    const botR = ringPts[0];
    const botCenter = pushVert(b, cx, ly0, cz, 0, -1, 0, w * 0.5, d * 0.5);
    const botRingIdx = botR.map((p) =>
      pushVert(b, p[0], p[1], p[2], 0, -1, 0, p[0] - lx0, p[2] - lz0),
    );
    for (let s = 0; s < 8; s++) {
      b.idx.push(botCenter, botRingIdx[(s + 1) & 7], botRingIdx[s]);
    }
    return b;
  };

  /** Applies an affine transform (translate, rotateX/Y/Z) in-place to a RawBuf. */
  const xformBuf = (
    b: RawBuf,
    tx: number,
    ty: number,
    tz: number,
    rx = 0,
    ry = 0,
    rz = 0,
  ): RawBuf => {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    // R = Ry * Rx * Rz
    const m00 = cy * cz + sy * sx * sz;
    const m01 = -cy * sz + sy * sx * cz;
    const m02 = sy * cx;
    const m10 = cx * sz;
    const m11 = cx * cz;
    const m12 = -sx;
    const m20 = -sy * cz + cy * sx * sz;
    const m21 = sy * sz + cy * sx * cz;
    const m22 = cy * cx;
    for (let i = 0; i < b.pos.length; i += 3) {
      const px = b.pos[i], py = b.pos[i + 1], pz = b.pos[i + 2];
      b.pos[i] = m00 * px + m01 * py + m02 * pz + tx;
      b.pos[i + 1] = m10 * px + m11 * py + m12 * pz + ty;
      b.pos[i + 2] = m20 * px + m21 * py + m22 * pz + tz;
      const nx = b.norm[i], ny = b.norm[i + 1], nz = b.norm[i + 2];
      b.norm[i] = m00 * nx + m01 * ny + m02 * nz;
      b.norm[i + 1] = m10 * nx + m11 * ny + m12 * nz;
      b.norm[i + 2] = m20 * nx + m21 * ny + m22 * nz;
    }
    return b;
  };

  /** Vertical cylinder/frustum between y0 and y1, optionally sheared/splayed. */
  const rawCyl = (
    xBot: number,
    y0: number,
    zBot: number,
    xTop: number,
    y1: number,
    zTop: number,
    rBot: number,
    rTop: number,
    segs: number,
    capBot = true,
    capTop = true,
  ): RawBuf => {
    const b = mkBuf();
    if (y1 < y0) {
      return rawCyl(xTop, y1, zTop, xBot, y0, zBot, rTop, rBot, segs, capTop, capBot);
    }
    const h = y1 - y0;
    if (h < 1e-6 || (rBot < 1e-6 && rTop < 1e-6)) return b;
    const s = Math.max(6, Math.round(segs));
    const slope = (rBot - rTop) / h;
    const nLen = Math.hypot(1, slope);
    const nRad = 1 / nLen;
    const nY = slope / nLen;

    const ringBot: number[] = [];
    const ringTop: number[] = [];
    for (let i = 0; i <= s; i++) {
      const a = (i / s) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const u = (i / s) * TAU * Math.max(rBot, rTop);
      ringBot.push(
        pushVert(b, xBot + ca * rBot, y0, zBot + sa * rBot, ca * nRad, nY, sa * nRad, u, 0),
      );
      ringTop.push(
        pushVert(b, xTop + ca * rTop, y1, zTop + sa * rTop, ca * nRad, nY, sa * nRad, u, h),
      );
    }
    for (let i = 0; i < s; i++) {
      // Winding outward: bot[i] -> top[i] -> top[i+1] -> bot[i+1]
      b.idx.push(ringBot[i], ringTop[i], ringTop[i + 1]);
      b.idx.push(ringBot[i], ringTop[i + 1], ringBot[i + 1]);
    }
    if (capTop && rTop > 1e-6) {
      const cIdx = pushVert(b, xTop, y1, zTop, 0, 1, 0, rTop, rTop);
      const rim: number[] = [];
      for (let i = 0; i <= s; i++) {
        const a = (i / s) * TAU;
        const ca = Math.cos(a), sa = Math.sin(a);
        rim.push(pushVert(b, xTop + ca * rTop, y1, zTop + sa * rTop, 0, 1, 0, (ca + 1) * rTop, (sa + 1) * rTop));
      }
      for (let i = 0; i < s; i++) b.idx.push(cIdx, rim[i + 1], rim[i]);
    }
    if (capBot && rBot > 1e-6) {
      const cIdx = pushVert(b, xBot, y0, zBot, 0, -1, 0, rBot, rBot);
      const rim: number[] = [];
      for (let i = 0; i <= s; i++) {
        const a = (i / s) * TAU;
        const ca = Math.cos(a), sa = Math.sin(a);
        rim.push(pushVert(b, xBot + ca * rBot, y0, zBot + sa * rBot, 0, -1, 0, (ca + 1) * rBot, (sa + 1) * rBot));
      }
      for (let i = 0; i < s; i++) b.idx.push(cIdx, rim[i], rim[i + 1]);
    }
    return b;
  };

  /** Surface of revolution around Y axis through `(radius, y)` profile points. */
  const rawLathe = (
    cx: number,
    cy: number,
    cz: number,
    profile: ReadonlyArray<readonly [number, number]>,
    segs: number,
    capBottom = true,
    capTop = false,
  ): RawBuf => {
    const b = mkBuf();
    if (profile.length < 2) return b;
    const s = Math.max(8, Math.round(segs));
    const nPts = profile.length;
    const vDist: number[] = [0];
    for (let j = 1; j < nPts; j++) {
      vDist.push(
        vDist[j - 1] +
          Math.hypot(profile[j][0] - profile[j - 1][0], profile[j][1] - profile[j - 1][1]),
      );
    }
    const profNorms: Array<[number, number]> = [];
    for (let j = 0; j < nPts; j++) {
      const prev = profile[Math.max(0, j - 1)];
      const next = profile[Math.min(nPts - 1, j + 1)];
      const dr = next[0] - prev[0];
      const dy = next[1] - prev[1];
      let nr = dy;
      let ny = -dr;
      const len = Math.hypot(nr, ny) || 1;
      nr /= len;
      ny /= len;
      profNorms.push([nr, ny]);
    }
    const grid: number[][] = [];
    for (let j = 0; j < nPts; j++) {
      const [rad, py] = profile[j];
      const [nr, ny] = profNorms[j];
      const row: number[] = [];
      for (let i = 0; i <= s; i++) {
        const a = (i / s) * TAU;
        const ca = Math.cos(a), sa = Math.sin(a);
        const u = (i / s) * TAU * Math.max(rad, 0.05);
        row.push(
          pushVert(b, cx + ca * rad, cy + py, cz + sa * rad, ca * nr, ny, sa * nr, u, vDist[j]),
        );
      }
      grid.push(row);
    }
    for (let j = 0; j < nPts - 1; j++) {
      for (let i = 0; i < s; i++) {
        b.idx.push(grid[j][i], grid[j + 1][i], grid[j + 1][i + 1]);
        b.idx.push(grid[j][i], grid[j + 1][i + 1], grid[j][i + 1]);
      }
    }
    if (capBottom && profile[0][0] > 1e-5) {
      const [r0, y0] = profile[0];
      const cIdx = pushVert(b, cx, cy + y0, cz, 0, -1, 0, r0, r0);
      const rim: number[] = [];
      for (let i = 0; i <= s; i++) {
        const a = (i / s) * TAU;
        const ca = Math.cos(a), sa = Math.sin(a);
        rim.push(pushVert(b, cx + ca * r0, cy + y0, cz + sa * r0, 0, -1, 0, (ca + 1) * r0, (sa + 1) * r0));
      }
      for (let i = 0; i < s; i++) b.idx.push(cIdx, rim[i], rim[i + 1]);
    }
    if (capTop && profile[nPts - 1][0] > 1e-5) {
      const [r1, y1] = profile[nPts - 1];
      const cIdx = pushVert(b, cx, cy + y1, cz, 0, 1, 0, r1, r1);
      const rim: number[] = [];
      for (let i = 0; i <= s; i++) {
        const a = (i / s) * TAU;
        const ca = Math.cos(a), sa = Math.sin(a);
        rim.push(pushVert(b, cx + ca * r1, cy + y1, cz + sa * r1, 0, 1, 0, (ca + 1) * r1, (sa + 1) * r1));
      }
      for (let i = 0; i < s; i++) b.idx.push(cIdx, rim[i + 1], rim[i]);
    }
    return b;
  };

  /** Horizontal torus ring (e.g. stool footrest ring, metal planter ring). */
  const rawTorusRing = (
    cx: number,
    cy: number,
    cz: number,
    majorR: number,
    tubeR: number,
    radialSegs: number,
    tubularSegs: number,
  ): RawBuf => {
    const b = mkBuf();
    const rs = Math.max(8, Math.round(radialSegs));
    const ts = Math.max(6, Math.round(tubularSegs));
    const grid: number[][] = [];
    for (let i = 0; i <= rs; i++) {
      const u = (i / rs) * TAU;
      const cu = Math.cos(u), su = Math.sin(u);
      const row: number[] = [];
      for (let j = 0; j <= ts; j++) {
        const v = (j / ts) * TAU;
        const cv = Math.cos(v), sv = Math.sin(v);
        const r = majorR + tubeR * cv;
        row.push(
          pushVert(
            b,
            cx + r * cu,
            cy + tubeR * sv,
            cz + r * su,
            cu * cv,
            sv,
            su * cv,
            (i / rs) * TAU * majorR,
            (j / ts) * TAU * tubeR,
          ),
        );
      }
      grid.push(row);
    }
    for (let i = 0; i < rs; i++) {
      for (let j = 0; j < ts; j++) {
        b.idx.push(grid[i][j], grid[i][j + 1], grid[i + 1][j + 1]);
        b.idx.push(grid[i][j], grid[i + 1][j + 1], grid[i + 1][j]);
      }
    }
    return b;
  };

  /** Swept circular tube along a 3D polyline (for arc lamps, cantilever/sled frames). */
  const rawTube = (
    pts: ReadonlyArray<readonly [number, number, number]>,
    radius: number,
    radialSegs: number,
    capEnds = true,
  ): RawBuf => {
    const b = mkBuf();
    if (pts.length < 2 || radius < 1e-5) return b;
    const rs = Math.max(6, Math.round(radialSegs));
    const rings: number[][] = [];
    const normals: Array<[number, number, number]> = [];
    const binormals: Array<[number, number, number]> = [];
    const tangents: Array<[number, number, number]> = [];
    let accLen = 0;
    const dists: number[] = [0];
    for (let k = 1; k < pts.length; k++) {
      accLen += Math.hypot(
        pts[k][0] - pts[k - 1][0],
        pts[k][1] - pts[k - 1][1],
        pts[k][2] - pts[k - 1][2],
      );
      dists.push(accLen);
    }
    for (let k = 0; k < pts.length; k++) {
      const pPrev = pts[Math.max(0, k - 1)];
      const pNext = pts[Math.min(pts.length - 1, k + 1)];
      let tx = pNext[0] - pPrev[0];
      let ty = pNext[1] - pPrev[1];
      let tz = pNext[2] - pPrev[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      tangents.push([tx, ty, tz]);
      let nx: number, ny: number, nz: number;
      if (k === 0) {
        // Pick reference vector least parallel to tangent
        const rx = Math.abs(ty) < 0.9 ? 0 : 1;
        const ry = Math.abs(ty) < 0.9 ? 1 : 0;
        const rz = 0;
        nx = ty * rz - tz * ry;
        ny = tz * rx - tx * rz;
        nz = tx * ry - ty * rx;
      } else {
        // Parallel-transport previous normal
        const [pnx, pny, pnz] = normals[k - 1];
        const dot = pnx * tx + pny * ty + pnz * tz;
        nx = pnx - dot * tx;
        ny = pny - dot * ty;
        nz = pnz - dot * tz;
      }
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      normals.push([nx, ny, nz]);
      binormals.push([ty * nz - tz * ny, tz * nx - tx * nz, tx * ny - ty * nx]);
    }
    for (let k = 0; k < pts.length; k++) {
      const [px, py, pz] = pts[k];
      const [nx, ny, nz] = normals[k];
      const [bx, by, bz] = binormals[k];
      const row: number[] = [];
      for (let i = 0; i <= rs; i++) {
        const a = (i / rs) * TAU;
        const ca = Math.cos(a), sa = Math.sin(a);
        const dx = ca * nx + sa * bx;
        const dy = ca * ny + sa * by;
        const dz = ca * nz + sa * bz;
        row.push(
          pushVert(
            b,
            px + dx * radius,
            py + dy * radius,
            pz + dz * radius,
            dx,
            dy,
            dz,
            (i / rs) * TAU * radius,
            dists[k],
          ),
        );
      }
      rings.push(row);
    }
    for (let k = 0; k < pts.length - 1; k++) {
      for (let i = 0; i < rs; i++) {
        // Outward winding (+N): (T x B = -N), so swap to (k,i)->(k+1,i+1)->(k+1,i).
        b.idx.push(rings[k][i], rings[k + 1][i + 1], rings[k + 1][i]);
        b.idx.push(rings[k][i], rings[k][i + 1], rings[k + 1][i + 1]);
      }
    }
    if (capEnds) {
      const addCap = (k: number, flip: boolean) => {
        const [px, py, pz] = pts[k];
        const [tx, ty, tz] = tangents[k];
        const sgn = flip ? -1 : 1;
        const [nx, ny, nz] = normals[k];
        const [bx, by, bz] = binormals[k];
        const cIdx = pushVert(b, px, py, pz, tx * sgn, ty * sgn, tz * sgn, 0.5, 0.5);
        const rim: number[] = [];
        for (let i = 0; i <= rs; i++) {
          const a = (i / rs) * TAU;
          const ca = Math.cos(a), sa = Math.sin(a);
          const dx = ca * nx + sa * bx;
          const dy = ca * ny + sa * by;
          const dz = ca * nz + sa * bz;
          rim.push(
            pushVert(
              b,
              px + dx * radius,
              py + dy * radius,
              pz + dz * radius,
              tx * sgn,
              ty * sgn,
              tz * sgn,
              0.5 + 0.5 * ca,
              0.5 + 0.5 * sa,
            ),
          );
        }
        for (let i = 0; i < rs; i++) {
          if (flip) b.idx.push(cIdx, rim[i + 1], rim[i]);
          else b.idx.push(cIdx, rim[i], rim[i + 1]);
        }
      };
      addCap(0, true);
      addCap(pts.length - 1, false);
    }
    return b;
  };

  /**
   * Extruded convex 2D polygon `(x, z)` between `y0` and `y1` with optional
   * edge bevel/bullnose profile. Polygon points must be CCW in (x, -z) / top view.
   */
  const rawExtrudedPoly = (
    pts2d: ReadonlyArray<readonly [number, number]>,
    y0: number,
    y1: number,
    edgeStyle: TopEdgeStyle = 'square',
  ): RawBuf => {
    const b = mkBuf();
    const n = pts2d.length;
    if (n < 3 || y1 - y0 < 1e-6) return b;
    // Compute centroid
    let cx = 0;
    let cz = 0;
    for (const p of pts2d) {
      cx += p[0];
      cz += p[1];
    }
    cx /= n;
    cz /= n;
    // Ensure CCW order when viewed from +Y (area in (x, z) is negative for CCW because +X cross +Z = -Y)
    let area2 = 0;
    for (let i = 0; i < n; i++) {
      const a = pts2d[i];
      const c = pts2d[(i + 1) % n];
      area2 += (a[0] - cx) * (c[1] - cz) - (c[0] - cx) * (a[1] - cz);
    }
    const poly: Array<[number, number]> =
      area2 > 0
        ? pts2d.slice().reverse().map((p) => [p[0], p[1]])
        : pts2d.map((p) => [p[0], p[1]]);

    const h = y1 - y0;
    const bv = edgeStyle === 'square' ? 0 : Math.min(h * 0.35, 0.012);
    // Build rings from y0..y1 with scale inset
    const ringSpecs: Array<{y: number; shrink: number}> =
      edgeStyle === 'beveled'
        ? [
            {y: y0, shrink: 0},
            {y: y1 - bv, shrink: 0},
            {y: y1, shrink: bv},
          ]
        : edgeStyle === 'chamfered'
          ? [
              {y: y0, shrink: bv * 1.4},
              {y: y0 + bv * 1.1, shrink: 0},
              {y: y1, shrink: 0},
            ]
          : edgeStyle === 'bullnose'
            ? [
                {y: y0, shrink: bv * 0.85},
                {y: y0 + bv * 0.85, shrink: 0},
                {y: y1 - bv * 0.85, shrink: 0},
                {y: y1, shrink: bv * 0.85},
              ]
            : [
                {y: y0, shrink: 0},
                {y: y1, shrink: 0},
              ];

    const makeRing = (y: number, shrink: number): Array<[number, number, number]> =>
      poly.map(([px, pz]) => {
        if (shrink <= 0) return [px, y, pz];
        const dx = px - cx;
        const dz = pz - cz;
        const len = Math.hypot(dx, dz) || 1;
        const f = Math.max(0.05, (len - shrink) / len);
        return [cx + dx * f, y, cz + dz * f];
      });

    const rings = ringSpecs.map((rs) => makeRing(rs.y, rs.shrink));
    // Side walls between consecutive rings
    for (let ri = 0; ri < rings.length - 1; ri++) {
      const rA = rings[ri];
      const rB = rings[ri + 1];
      let perimU = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const p0 = rA[i], p1 = rA[j], p2 = rB[j], p3 = rB[i];
        const segW = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
        const segH = Math.hypot(p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]);
        const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
        const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        const i0 = pushVert(b, p0[0], p0[1], p0[2], nx, ny, nz, perimU, 0);
        const i1 = pushVert(b, p1[0], p1[1], p1[2], nx, ny, nz, perimU + segW, 0);
        const i2 = pushVert(b, p2[0], p2[1], p2[2], nx, ny, nz, perimU + segW, segH);
        const i3 = pushVert(b, p3[0], p3[1], p3[2], nx, ny, nz, perimU, segH);
        pushQuad(b, i0, i1, i2, i3);
        perimU += segW;
      }
    }
    // Top cap (+Y)
    const topR = rings[rings.length - 1];
    const tc = pushVert(b, cx, y1, cz, 0, 1, 0, 0, 0);
    const tIdx = topR.map((p) => pushVert(b, p[0], p[1], p[2], 0, 1, 0, p[0] - cx, p[2] - cz));
    for (let i = 0; i < n; i++) b.idx.push(tc, tIdx[i], tIdx[(i + 1) % n]);
    // Bottom cap (-Y)
    const botR = rings[0];
    const bc = pushVert(b, cx, y0, cz, 0, -1, 0, 0, 0);
    const bIdx = botR.map((p) => pushVert(b, p[0], p[1], p[2], 0, -1, 0, p[0] - cx, p[2] - cz));
    for (let i = 0; i < n; i++) b.idx.push(bc, bIdx[(i + 1) % n], bIdx[i]);
    return b;
  };

  /** Generates a 2D outline polygon for rectangle/round/oval/racetrack shapes. */
  const shapeOutline2D = (
    shape: 'rectangle' | 'round' | 'oval' | 'racetrack' | 'runner',
    w: number,
    d: number,
    segs: number,
    cornerRadius = 0,
  ): Array<[number, number]> => {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const pts: Array<[number, number]> = [];
    if (shape === 'round' || shape === 'oval') {
      const rx = shape === 'round' ? Math.min(hw, hd) : hw;
      const rz = shape === 'round' ? Math.min(hw, hd) : hd;
      const s = Math.max(12, segs);
      for (let i = 0; i < s; i++) {
        const a = (i / s) * TAU;
        // Negative sin(a) keeps CCW in top view
        pts.push([Math.cos(a) * rx, -Math.sin(a) * rz]);
      }
      return pts;
    }
    const r =
      shape === 'racetrack'
        ? Math.min(hw, hd) * 0.99
        : clamp(cornerRadius, 0, Math.min(hw, hd) * 0.95);
    if (r < 0.002) {
      return [
        [-hw, hd],
        [hw, hd],
        [hw, -hd],
        [-hw, -hd],
      ];
    }
    const cSegs = Math.max(3, Math.round(segs / 4));
    // Generate cleanly around all 4 quadrants in CCW order viewed from +Y:
    // +Z edge (x: - -> +), +X edge (z: + -> -), -Z edge (x: + -> -), -X edge (z: - -> +)
    const addArc = (cx: number, cz: number, a0: number, a1: number) => {
      for (let i = 0; i <= cSegs; i++) {
        const a = a0 + (a1 - a0) * (i / cSegs);
        pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
      }
    };
    addArc(hw - r, hd - r, PI * 0.5, 0);
    addArc(hw - r, -hd + r, 0, -PI * 0.5);
    addArc(-hw + r, -hd + r, -PI * 0.5, -PI);
    addArc(-hw + r, hd - r, PI, PI * 0.5);
    return pts;
  };

  /** Detail tier -> segment count scaled by optional `maxTriangles` cap. */
  const segScale = (
    detail: FurnitureDetail,
    maxTriangles?: number,
    estMedTris = 600,
  ): number => {
    let s = detail === 'low' ? 0.5 : detail === 'high' ? 1.5 : 1.0;
    if (typeof maxTriangles === 'number' && Number.isFinite(maxTriangles) && maxTriangles > 0) {
      const budget = clamp(maxTriangles, 48, MAX_TRIS);
      const est = estMedTris * s;
      if (est > budget) {
        s = Math.max(0.35, s * Math.sqrt(budget / est));
      }
    }
    return s;
  };

  const addPart = (parts: TaggedPart[], slot: string, buf: RawBuf): void => {
    if (buf.idx.length > 0) parts.push({slot, buf});
  };

  const addBox = (
    parts: TaggedPart[],
    slot: string,
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
  ): void => addPart(parts, slot, rawBox(x0, x1, y0, y1, z0, z1));

  const addBevel = (
    parts: TaggedPart[],
    slot: string,
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    bv: number,
  ): void => addPart(parts, slot, rawBeveledBox(x0, x1, y0, y1, z0, z1, bv));

  /** Emits a vertical or slightly splayed leg between `y0` and `y1`. */
  const emitLeg = (
    parts: TaggedPart[],
    slot: string,
    x: number,
    z: number,
    y0: number,
    y1: number,
    rTop: number,
    rBot: number,
    splayX: number,
    splayZ: number,
    segs: number,
    round: boolean,
  ): void => {
    if (round) {
      addPart(
        parts,
        slot,
        rawCyl(x + splayX, y0, z + splayZ, x, y1, z, rBot, rTop, segs, true, true),
      );
    } else {
      const r = rTop;
      addBox(parts, slot, x - r, x + r, y0, y1, z - r, z + r);
    }
  };

  /** Emits a cabinet/drawer pull hardware detail on the +Z face. */
  const emitHardware = (
    parts: TaggedPart[],
    hw: CaseHardwareStyle,
    cx: number,
    cy: number,
    zFront: number,
    spanW: number,
    vertical: boolean,
    segs: number,
  ): void => {
    if (hw === 'none' || hw === 'recessed') return;
    if (hw === 'knob') {
      const stem = rawCyl(0, 0, 0, 0, 0.014, 0, 0.005, 0.005, Math.max(6, segs), false, false);
      xformBuf(stem, cx, cy, zFront, PI * 0.5, 0, 0);
      addPart(parts, 'hardware', stem);
      const cap = rawCyl(0, 0, 0, 0, 0.012, 0, 0.013, 0.014, Math.max(8, segs), true, true);
      xformBuf(cap, cx, cy, zFront + 0.013, PI * 0.5, 0, 0);
      addPart(parts, 'hardware', cap);
      return;
    }
    if (hw === 'edge') {
      const ew = clamp(spanW * 0.35, 0.06, 0.18);
      addBox(parts, 'hardware', cx - ew * 0.5, cx + ew * 0.5, cy - 0.004, cy + 0.004, zFront, zFront + 0.018);
      return;
    }
    // 'bar'
    const len = clamp(spanW * 0.34, 0.08, 0.22);
    const pr = 0.0055;
    if (vertical) {
      addBox(parts, 'hardware', cx - pr, cx + pr, cy - len * 0.5, cy + len * 0.5, zFront + 0.016, zFront + 0.026);
      addBox(parts, 'hardware', cx - pr, cx + pr, cy - len * 0.36 - pr, cy - len * 0.36 + pr, zFront, zFront + 0.018);
      addBox(parts, 'hardware', cx - pr, cx + pr, cy + len * 0.36 - pr, cy + len * 0.36 + pr, zFront, zFront + 0.018);
    } else {
      addBox(parts, 'hardware', cx - len * 0.5, cx + len * 0.5, cy - pr, cy + pr, zFront + 0.016, zFront + 0.026);
      addBox(parts, 'hardware', cx - len * 0.36 - pr, cx - len * 0.36 + pr, cy - pr, cy + pr, zFront, zFront + 0.018);
      addBox(parts, 'hardware', cx + len * 0.36 - pr, cx + len * 0.36 + pr, cy - pr, cy + pr, zFront, zFront + 0.018);
    }
  };

  /** Emits a stylized drawer or door front panel onto `parts` (shared by Nightstand & Credenza). */
  const emitCaseFront = (
    parts: TaggedPart[],
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    zFace: number,
    style: CaseFrontStyle,
    hw: CaseHardwareStyle,
    isDoor: boolean,
    hingeSide: 'left' | 'right',
    segs: number,
  ): void => {
    const fw = x1 - x0;
    const fh = y1 - y0;
    if (fw < 0.03 || fh < 0.03) return;
    const t = 0.018;
    const z0 = zFace;
    const z1 = zFace + t;

    if (style === 'glass' && isDoor) {
      const stile = clamp(Math.min(fw, fh) * 0.14, 0.025, 0.055);
      addBox(parts, 'wood', x0, x0 + stile, y0, y1, z0, z1);
      addBox(parts, 'wood', x1 - stile, x1, y0, y1, z0, z1);
      addBox(parts, 'wood', x0 + stile, x1 - stile, y0, y0 + stile, z0, z1);
      addBox(parts, 'wood', x0 + stile, x1 - stile, y1 - stile, y1, z0, z1);
      addBox(parts, 'glass', x0 + stile - 0.002, x1 - stile + 0.002, y0 + stile - 0.002, y1 - stile + 0.002, z0 + 0.006, z0 + 0.012);
    } else if (style === 'shaker') {
      const stile = clamp(Math.min(fw, fh) * 0.14, 0.022, 0.05);
      // Recessed center panel
      addBox(parts, 'wood', x0 + stile * 0.7, x1 - stile * 0.7, y0 + stile * 0.7, y1 - stile * 0.7, z0, z0 + t * 0.55);
      // Perimeter frame
      addBox(parts, 'wood', x0, x0 + stile, y0, y1, z0, z1);
      addBox(parts, 'wood', x1 - stile, x1, y0, y1, z0, z1);
      addBox(parts, 'wood', x0 + stile, x1 - stile, y0, y0 + stile, z0, z1);
      addBox(parts, 'wood', x0 + stile, x1 - stile, y1 - stile, y1, z0, z1);
    } else if (style === 'fluted' || style === 'slatted') {
      const flutedBuf = mkBuf();
      pushBoxInto(flutedBuf, x0, x1, y0, y1, z0, z0 + t * 0.55);
      const pitch = style === 'slatted' ? 0.032 : 0.022;
      const ribScale = clamp(segs / 10, 0.3, 1.4);
      const nRibs = clamp(Math.floor((fw / pitch) * ribScale), 2, 24);
      const step = fw / nRibs;
      const ribW = step * (style === 'slatted' ? 0.58 : 0.68);
      for (let i = 0; i < nRibs; i++) {
        const rx = x0 + (i + 0.5) * step;
        pushBoxInto(flutedBuf, rx - ribW * 0.5, rx + ribW * 0.5, y0 + 0.003, y1 - 0.003, z0 + t * 0.55, z1);
      }
      addPart(parts, 'wood', flutedBuf);
    } else if (style === 'recessed-pull') {
      // Upper shadow finger-pull reveal along top edge
      const cutH = Math.min(0.022, fh * 0.22);
      addBox(parts, 'wood', x0, x1, y0, y1 - cutH, z0, z1);
      addBox(parts, 'wood', x0, x1, y1 - cutH, y1, z0, z0 + t * 0.35);
    } else {
      addBox(parts, 'wood', x0, x1, y0, y1, z0, z1);
    }

    if (style !== 'recessed-pull' && hw !== 'none') {
      if (isDoor) {
        const hx = hingeSide === 'left' ? x1 - Math.min(0.045, fw * 0.16) : x0 + Math.min(0.045, fw * 0.16);
        const hy = y1 - Math.min(0.14, fh * 0.28);
        emitHardware(parts, hw, hx, hy, z1, fh, true, segs);
      } else {
        const hy = hw === 'edge' ? y1 - 0.004 : (y0 + y1) * 0.5;
        emitHardware(parts, hw, (x0 + x1) * 0.5, hy, z1, fw, false, segs);
      }
    }
  };

  /** Emits casework base (legs, tapered legs, sled, plinth, or floating). */
  const emitCaseBase = (
    parts: TaggedPart[],
    w: number,
    d: number,
    baseH: number,
    baseStyle: CaseBaseStyle,
    segs: number,
  ): void => {
    if (baseStyle === 'floating' || baseH <= 1e-4) return;
    const hw = w * 0.5;
    const hd = d * 0.5;
    if (baseStyle === 'plinth') {
      const ins = Math.min(0.045, w * 0.08, d * 0.12);
      addBox(parts, 'wood', -hw + ins, hw - ins, 0, baseH, -hd + ins, hd - ins);
      return;
    }
    if (baseStyle === 'sled') {
      const r = 0.011;
      const sx = Math.max(0.08, hw - 0.05);
      const sz = Math.max(0.06, hd - 0.04);
      for (const sgn of [-1, 1]) {
        const lx = sgn * sx;
        addBox(parts, 'metal', lx - r, lx + r, 0, r * 2, -sz, sz);
        addBox(parts, 'metal', lx - r, lx + r, r * 2, baseH, -sz, -sz + r * 2);
        addBox(parts, 'metal', lx - r, lx + r, r * 2, baseH, sz - r * 2, sz);
      }
      // Subtle lower stretcher tie for wide credenzas
      if (w > 1.0) {
        addBox(parts, 'metal', -sx, sx, baseH * 0.35 - 0.007, baseH * 0.35 + 0.007, -0.007, 0.007);
      }
      return;
    }
    const isTapered = baseStyle === 'tapered-legs';
    const slot = isTapered ? 'wood' : 'metal';
    const ix = Math.max(0.06, hw - 0.055);
    const iz = Math.max(0.05, hd - 0.055);
    const legRTop = isTapered ? 0.022 : 0.014;
    const legRBot = isTapered ? 0.013 : 0.013;
    const splay = isTapered ? 0.018 : 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        emitLeg(
          parts,
          slot,
          sx * ix,
          sz * iz,
          0,
          baseH,
          legRTop,
          legRBot,
          sx * splay,
          sz * splay,
          segs,
          true,
        );
      }
    }
    // Center support leg on wide credenzas (> 1.4m)
    if (w > 1.45) {
      emitLeg(parts, slot, 0, 0, 0, baseH, legRTop * 0.9, legRBot * 0.9, 0, 0, segs, true);
    }
  };

  /**
   * Merges tagged parts by semantic slot into `geom`, grounds `min.y === 0`
   * (unless `keepFloating` is set for floating casework), and populates
   * `userData.{materialSlots, frames, clearance, asset, furniture}`.
   */
  const finishFurnitureGeom = (
    // tslint:disable-next-line:no-any
    geom: any,
    parts: readonly TaggedPart[],
    meta: {
      piece: string;
      assetId?: string | null;
      frames: Record<string, {position: [number, number, number]; normal: [number, number, number]; up: [number, number, number]}>;
      clearanceMargins: {front: number; back: number; left: number; right: number; top: number};
      extra?: Record<string, unknown>;
      keepFloating?: boolean;
      walkable?: boolean;
      omitClearance?: boolean;
    },
  ): {minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number} => {
    const slotOrder: string[] = [];
    const bySlot = new Map<string, RawBuf[]>();
    for (const p of parts) {
      if (p.buf.idx.length === 0) continue;
      let arr = bySlot.get(p.slot);
      if (!arr) {
        arr = [];
        bySlot.set(p.slot, arr);
        slotOrder.push(p.slot);
      }
      arr.push(p.buf);
    }

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    let yShift = 0;
    let totalVerts = 0;
    let totalIdx = 0;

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
    let pos: Float32Array;
    let norm: Float32Array;
    let uv: Float32Array;
    let idx: Uint16Array | Uint32Array;

    if (typeof geom.clearGroups === 'function') geom.clearGroups();
    if (nativeMerge) {
      const ps: number[][] = [];
      const ns: number[][] = [];
      const us: number[][] = [];
      const is: number[][] = [];
      for (let si = 0; si < slotOrder.length; si++) {
        const groupStart = totalIdx;
        const list = bySlot.get(slotOrder[si])!;
        for (let li = 0; li < list.length; li++) {
          const b = list[li];
          ps.push(b.pos);
          ns.push(b.norm);
          us.push(b.uv);
          is.push(b.idx);
          totalVerts += b.pos.length / 3;
          totalIdx += b.idx.length;
        }
        if (typeof geom.addGroup === 'function') {
          geom.addGroup(groupStart, totalIdx - groupStart, si);
        }
      }
      const mRes = nativeMerge(ps, ns, us, is, null, !meta.keepFloating, totalVerts > 65535);
      pos = mRes[0];
      norm = mRes[1];
      uv = mRes[2];
      idx = mRes[3];
      if (totalVerts === 0) {
        minX = maxX = minY = maxY = minZ = maxZ = 0;
      } else {
        const bd = mRes[5];
        minX = bd[0];
        minY = bd[1];
        minZ = bd[2];
        maxX = bd[3];
        maxY = bd[4];
        maxZ = bd[5];
        yShift = bd[6];
      }
    } else {
      for (const slot of slotOrder) {
        for (const b of bySlot.get(slot)!) {
          totalVerts += b.pos.length / 3;
          totalIdx += b.idx.length;
          for (let i = 0; i < b.pos.length; i += 3) {
            const x = b.pos[i], y = b.pos[i + 1], z = b.pos[i + 2];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
        }
      }

      if (totalVerts === 0) {
        minX = maxX = minY = maxY = minZ = maxZ = 0;
      }

      yShift = !meta.keepFloating && Number.isFinite(minY) && Math.abs(minY) > 1e-6 ? -minY : 0;
      if (yShift !== 0) {
        minY += yShift;
        maxY += yShift;
      }

      const nativeF32 = gObj['__three_live_native_f32_array__'] as
        | ((src: number[]) => Float32Array)
        | undefined;
      const nativeIdx = gObj['__three_live_native_index_array__'] as
        | ((src: number[], useU32: boolean) => Uint16Array | Uint32Array)
        | undefined;
      const useU32 = totalVerts > 65535;
      if (nativeF32 && nativeIdx) {
        const fPos = new Array<number>(totalVerts * 3);
        const fNorm = new Array<number>(totalVerts * 3);
        const fUv = new Array<number>(totalVerts * 2);
        const fIdx = new Array<number>(totalIdx);
        let pOff = 0, uOff = 0, iOff = 0;
        for (let si = 0; si < slotOrder.length; si++) {
          const slot = slotOrder[si];
          const groupStart = iOff;
          const list = bySlot.get(slot)!;
          for (let li = 0; li < list.length; li++) {
            const b = list[li];
            const base = pOff / 3;
            const bp = b.pos, bn = b.norm, bu = b.uv, bi = b.idx;
            for (let k = 0; k < bp.length; k += 3) {
              fPos[pOff] = bp[k];
              fPos[pOff + 1] = bp[k + 1] + yShift;
              fPos[pOff + 2] = bp[k + 2];
              fNorm[pOff] = bn[k];
              fNorm[pOff + 1] = bn[k + 1];
              fNorm[pOff + 2] = bn[k + 2];
              pOff += 3;
            }
            for (let k = 0; k < bu.length; k++) fUv[uOff++] = bu[k];
            for (let k = 0; k < bi.length; k++) fIdx[iOff++] = bi[k] + base;
          }
          if (typeof geom.addGroup === 'function') {
            geom.addGroup(groupStart, iOff - groupStart, si);
          }
        }
        pos = nativeF32(fPos);
        norm = nativeF32(fNorm);
        uv = nativeF32(fUv);
        idx = nativeIdx(fIdx, useU32);
      } else {
        pos = new Float32Array(totalVerts * 3);
        norm = new Float32Array(totalVerts * 3);
        uv = new Float32Array(totalVerts * 2);
        idx = useU32 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
        let vOff = 0;
        let iOff = 0;
        for (let si = 0; si < slotOrder.length; si++) {
          const slot = slotOrder[si];
          const groupStart = iOff;
          for (const b of bySlot.get(slot)!) {
            const nv = b.pos.length / 3;
            const pStart = vOff * 3;
            pos.set(b.pos, pStart);
            if (yShift !== 0) {
              const pEnd = pStart + b.pos.length;
              for (let k = pStart + 1; k < pEnd; k += 3) pos[k] += yShift;
            }
            norm.set(b.norm, pStart);
            uv.set(b.uv, vOff * 2);
            const bi = b.idx;
            const biLen = bi.length;
            if (vOff === 0) {
              idx.set(bi, iOff);
            } else {
              for (let k = 0; k < biLen; k++) {
                idx[iOff + k] = bi[k] + vOff;
              }
            }
            vOff += nv;
            iOff += biLen;
          }
          if (typeof geom.addGroup === 'function') {
            geom.addGroup(groupStart, iOff - groupStart, si);
          }
        }
      }
    }

    geom.setAttribute('position', new Float32BufferAttribute(pos, 3));
    geom.setAttribute('normal', new Float32BufferAttribute(norm, 3));
    geom.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    if (typeof geom.setIndex === 'function') {
      geom.setIndex(
        typeof BufferAttributeCtor === 'function'
          ? new BufferAttributeCtor(idx, 1)
          : Array.from(idx),
      );
    }
    if (Number.isFinite(minX) && threeNs.Vector3 && threeNs.Box3) {
      geom.boundingBox = new threeNs.Box3(
        new threeNs.Vector3(minX, minY, minZ),
        new threeNs.Vector3(maxX, maxY, maxZ),
      );
      if (threeNs.Sphere) {
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        const dx = maxX - cx, dy = maxY - cy, dz = maxZ - cz;
        geom.boundingSphere = new threeNs.Sphere(
          new threeNs.Vector3(cx, cy, cz),
          Math.sqrt(dx * dx + dy * dy + dz * dz),
        );
      }
    } else {
      if (typeof geom.computeBoundingBox === 'function') geom.computeBoundingBox();
      if (typeof geom.computeBoundingSphere === 'function') geom.computeBoundingSphere();
    }

    // Adjust frames by yShift (except `base`, which stays at y = 0)
    const framesOut: Record<
      string,
      {position: [number, number, number]; normal: [number, number, number]; up: [number, number, number]}
    > = {};
    for (const [fk, fv] of Object.entries(meta.frames)) {
      framesOut[fk] = {
        position: [
          r6(fv.position[0]),
          r6(fk === 'base' ? 0 : fv.position[1] + yShift),
          r6(fv.position[2]),
        ],
        normal: fv.normal,
        up: fv.up,
      };
    }
    if (!framesOut.base) {
      framesOut.base = {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]};
    }

    const cm = meta.clearanceMargins;
    const clearance: FurnitureClearance = {
      min: [r6(minX - cm.left), 0, r6(minZ - cm.back)],
      max: [r6(maxX + cm.right), r6(Math.max(maxY + cm.top, meta.walkable ? maxY : 0.05)), r6(maxZ + cm.front)],
      margins: {
        front: r6(cm.front),
        back: r6(cm.back),
        left: r6(cm.left),
        right: r6(cm.right),
        top: r6(cm.top),
      },
    };

    if (!geom.userData) geom.userData = {};
    geom.userData.materialSlots = slotOrder;
    geom.userData.frames = framesOut;
    if (!meta.omitClearance) {
      geom.userData.clearance = clearance;
    }
    if (meta.assetId) {
      geom.userData.asset = {
        id: meta.assetId,
        fit: 'contain',
        anchor: 'bottom',
      };
    }
    if (meta.walkable) {
      geom.userData.xr = {...(geom.userData.xr || {}), walkable: true};
    }
    geom.userData.furniture = {
      piece: meta.piece,
      width: r6(maxX - minX),
      height: r6(maxY - minY),
      depth: r6(maxZ - minZ),
      triangles: Math.floor(totalIdx / 3),
      ...(meta.extra || {}),
    };
    return {minX, maxX, minY, maxY, minZ, maxZ};
  };

  // --- Shared Material Slots & Finish Presets (aligned with kit-interior) ---
  interface FinishDef {
    readonly color: number;
    readonly metalness: number;
    readonly roughness: number;
    readonly clearcoat?: number;
    readonly clearcoatRoughness?: number;
    readonly transparent?: boolean;
    readonly opacity?: number;
    readonly emissive?: number;
    readonly emissiveIntensity?: number;
    readonly physical?: boolean;
    readonly proc?: {
      readonly preset: string;
      readonly color?: number;
      readonly color2?: number;
      readonly scale: number;
      readonly size?: number;
      readonly normalStrength?: number;
      readonly seed?: number;
      readonly repeat?: readonly [number, number];
      readonly rotation?: number;
    };
  }

  const FINISH_PRESETS: Readonly<Record<string, FinishDef>> = Object.freeze({
    // Woods (shared with kit-interior + outdoor teak)
    'white-oak': Object.freeze({
      color: 0xc8ae88, metalness: 0.0, roughness: 0.54,
      proc: Object.freeze({preset: 'wood', color: 0xcab08a, scale: 11, size: 128, normalStrength: 0, seed: 11, repeat: Object.freeze([0.78, 0.48]) as readonly [number, number], rotation: PI * 0.5}),
    }),
    'walnut': Object.freeze({
      color: 0x7a573e, metalness: 0.0, roughness: 0.48,
      proc: Object.freeze({preset: 'wood', color: 0x825d42, scale: 10, size: 128, normalStrength: 0, seed: 23, repeat: Object.freeze([0.72, 0.48]) as readonly [number, number], rotation: PI * 0.5}),
    }),
    'maple-interior': Object.freeze({
      color: 0xdac29c, metalness: 0.0, roughness: 0.52,
      proc: Object.freeze({preset: 'wood', color: 0xdcc49e, scale: 12, size: 128, normalStrength: 0, seed: 37, repeat: Object.freeze([0.78, 0.52]) as readonly [number, number], rotation: PI * 0.5}),
    }),
    'teak': Object.freeze({
      color: 0x9c7248, metalness: 0.0, roughness: 0.56,
      proc: Object.freeze({preset: 'wood', color: 0xa2774c, scale: 10, size: 128, normalStrength: 0, seed: 41, repeat: Object.freeze([0.8, 0.5]) as readonly [number, number], rotation: PI * 0.5}),
    }),
    // Painted / architectural finishes (shared with kit-interior)
    'matte-white': Object.freeze({color: 0xe4e6ea, metalness: 0.0, roughness: 0.55}),
    'satin-white': Object.freeze({color: 0xe8eaee, metalness: 0.0, roughness: 0.34}),
    'matte-black': Object.freeze({color: 0x2a2e35, metalness: 0.35, roughness: 0.50}),
    'warm-gray': Object.freeze({color: 0x9c968e, metalness: 0.0, roughness: 0.52}),
    'charcoal': Object.freeze({color: 0x3b4049, metalness: 0.0, roughness: 0.52}),
    'sage-green': Object.freeze({color: 0x7d9282, metalness: 0.0, roughness: 0.50}),
    'navy': Object.freeze({color: 0x2e4363, metalness: 0.0, roughness: 0.48}),
    // Metals (shared with kit-interior)
    'brushed-brass': Object.freeze({
      color: 0xc9a85c, metalness: 0.90, roughness: 0.26,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 4}),
    }),
    'satin-brass': Object.freeze({
      color: 0xd4b66a, metalness: 0.92, roughness: 0.20,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 6}),
    }),
    'brushed-nickel': Object.freeze({
      color: 0xc8c3ba, metalness: 0.88, roughness: 0.28,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 2}),
    }),
    'polished-chrome': Object.freeze({color: 0xe6eaef, metalness: 0.96, roughness: 0.08}),
    'oil-rubbed-bronze': Object.freeze({color: 0x4b3b34, metalness: 0.72, roughness: 0.38}),
    'gunmetal': Object.freeze({color: 0x525964, metalness: 0.82, roughness: 0.30}),
    // Stone & Ceramic (shared with kit-interior + terracotta)
    'honed-marble': Object.freeze({
      color: 0xeeece7, metalness: 0.0, roughness: 0.34,
      proc: Object.freeze({preset: 'marble', color: 0xf1eee8, color2: 0x6f6c68, scale: 2, normalStrength: 0, seed: 5, repeat: Object.freeze([1.1, 1.1]) as readonly [number, number]}),
    }),
    'white-quartz': Object.freeze({
      color: 0xf4f5f6, metalness: 0.0, roughness: 0.18,
      proc: Object.freeze({preset: 'marble', color: 0xf5f5f2, color2: 0xa2a4a6, scale: 3, normalStrength: 0, seed: 19, repeat: Object.freeze([1.4, 1.4]) as readonly [number, number]}),
    }),
    'terrazzo': Object.freeze({
      color: 0xe3dfd7, metalness: 0.0, roughness: 0.26,
      proc: Object.freeze({preset: 'terrazzo', color: 0xeae5dc, color2: 0x6f6a63, scale: 6, normalStrength: 0, seed: 3, repeat: Object.freeze([1.8, 1.8]) as readonly [number, number]}),
    }),
    'concrete': Object.freeze({
      color: 0xa2a5a8, metalness: 0.0, roughness: 0.72,
      proc: Object.freeze({preset: 'concrete', color: 0xa6a9ac, scale: 4, normalStrength: 0, seed: 7, repeat: Object.freeze([1.5, 1.5]) as readonly [number, number]}),
    }),
    'porcelain-white': Object.freeze({color: 0xecedf0, metalness: 0.0, roughness: 0.14, clearcoat: 0.65, clearcoatRoughness: 0.10, physical: true}),
    'porcelain-matte-white': Object.freeze({color: 0xe5e3dc, metalness: 0.0, roughness: 0.44}),
    'terracotta': Object.freeze({
      color: 0xc2704e, metalness: 0.0, roughness: 0.78,
      proc: Object.freeze({preset: 'concrete', color: 0xc67452, scale: 6, normalStrength: 0, seed: 14}),
    }),
    // Glass & Emissive
    'clear-glass': Object.freeze({color: 0x9bd0e8, metalness: 0.05, roughness: 0.05, transparent: true, opacity: 0.20, physical: true}),
    'frosted-glass': Object.freeze({color: 0xe6eff4, metalness: 0.0, roughness: 0.45, transparent: true, opacity: 0.56, physical: true}),
    'reeded-glass': Object.freeze({color: 0xdcebf2, metalness: 0.04, roughness: 0.24, transparent: true, opacity: 0.46, physical: true}),
    'smoked-glass': Object.freeze({color: 0x454f5b, metalness: 0.06, roughness: 0.08, transparent: true, opacity: 0.40, physical: true}),
    'warm-white-led': Object.freeze({color: 0xfff7e6, metalness: 0.0, roughness: 0.2, emissive: 0xffd796, emissiveIntensity: 1.8}),
    // Textiles (albedo-only procedural weave so multi-room scenes stay well inside SECURITY_3D_MAX_TEXTURES=16)
    'linen-oat': Object.freeze({
      color: 0xd8d1c4, metalness: 0.0, roughness: 0.90,
      proc: Object.freeze({preset: 'fabric', color: 0xdcd5c8, color2: 0xcac3b5, scale: 20, normalStrength: 0, seed: 3, repeat: Object.freeze([3.5, 3.5]) as readonly [number, number]}),
    }),
    'linen-white': Object.freeze({
      color: 0xebe8e1, metalness: 0.0, roughness: 0.92,
      proc: Object.freeze({preset: 'fabric', color: 0xeeeae3, color2: 0xdfdbd2, scale: 22, normalStrength: 0, seed: 5, repeat: Object.freeze([3.8, 3.8]) as readonly [number, number]}),
    }),
    'boucle-cream': Object.freeze({
      color: 0xe6e0d5, metalness: 0.0, roughness: 0.95,
      proc: Object.freeze({preset: 'fabric', color: 0xeae4d9, color2: 0xd5cec2, scale: 22, normalStrength: 0, seed: 9, repeat: Object.freeze([4.0, 4.0]) as readonly [number, number]}),
    }),
    'wool-taupe': Object.freeze({
      color: 0x9a8f80, metalness: 0.0, roughness: 0.96,
      proc: Object.freeze({preset: 'fabric', color: 0x9e9384, color2: 0x897f72, scale: 20, normalStrength: 0, seed: 13, repeat: Object.freeze([3.6, 3.6]) as readonly [number, number]}),
    }),
    'wool-charcoal': Object.freeze({
      color: 0x4c525c, metalness: 0.0, roughness: 0.94,
      proc: Object.freeze({preset: 'fabric', color: 0x525863, color2: 0x424852, scale: 20, normalStrength: 0, seed: 17, repeat: Object.freeze([3.6, 3.6]) as readonly [number, number]}),
    }),
    'velvet-sage': Object.freeze({
      color: 0x6f8675, metalness: 0.0, roughness: 0.86,
      proc: Object.freeze({preset: 'fabric', color: 0x748b7a, color2: 0x627768, scale: 22, normalStrength: 0, seed: 21, repeat: Object.freeze([3.6, 3.6]) as readonly [number, number]}),
    }),
    'velvet-navy': Object.freeze({
      color: 0x3b5276, metalness: 0.0, roughness: 0.86,
      proc: Object.freeze({preset: 'fabric', color: 0x40587d, color2: 0x334868, scale: 22, normalStrength: 0, seed: 25, repeat: Object.freeze([3.6, 3.6]) as readonly [number, number]}),
    }),
    'velvet-terracotta': Object.freeze({
      color: 0xb5664c, metalness: 0.0, roughness: 0.86,
      proc: Object.freeze({preset: 'fabric', color: 0xba6b51, color2: 0xa25941, scale: 22, normalStrength: 0, seed: 29, repeat: Object.freeze([3.6, 3.6]) as readonly [number, number]}),
    }),
    'canvas-sand': Object.freeze({
      color: 0xc9bda9, metalness: 0.0, roughness: 0.90,
      proc: Object.freeze({preset: 'fabric', color: 0xcec2ae, color2: 0xb9ac98, scale: 20, normalStrength: 0, seed: 31, repeat: Object.freeze([3.6, 3.6]) as readonly [number, number]}),
    }),
    // Leathers (enriched with ProceduralTexture 'leather' when available)
    'saddle-leather': Object.freeze({
      color: 0x8f5934, metalness: 0.0, roughness: 0.56,
      proc: Object.freeze({preset: 'leather', color: 0x945e38, color2: 0x7c4c2b, scale: 12, normalStrength: 0, seed: 7, repeat: Object.freeze([3.0, 3.0]) as readonly [number, number]}),
    }),
    'cognac-leather': Object.freeze({
      color: 0xa86438, metalness: 0.0, roughness: 0.52,
      proc: Object.freeze({preset: 'leather', color: 0xad693d, color2: 0x945731, scale: 12, normalStrength: 0, seed: 11, repeat: Object.freeze([3.0, 3.0]) as readonly [number, number]}),
    }),
    'espresso-leather': Object.freeze({
      color: 0x574034, metalness: 0.0, roughness: 0.54,
      proc: Object.freeze({preset: 'leather', color: 0x5c4438, color2: 0x4a362b, scale: 12, normalStrength: 0, seed: 15, repeat: Object.freeze([3.0, 3.0]) as readonly [number, number]}),
    }),
    'black-leather': Object.freeze({
      color: 0x353941, metalness: 0.0, roughness: 0.48,
      proc: Object.freeze({preset: 'leather', color: 0x3b4049, color2: 0x2d3138, scale: 12, normalStrength: 0, seed: 19, repeat: Object.freeze([3.0, 3.0]) as readonly [number, number]}),
    }),
    // Specialty furniture materials
    'woven-rattan': Object.freeze({
      color: 0xc2a270, metalness: 0.0, roughness: 0.80,
      proc: Object.freeze({preset: 'fabric', color: 0xc7a774, color2: 0x9c7d4e, scale: 12, normalStrength: 0, seed: 35, repeat: Object.freeze([3.0, 3.0]) as readonly [number, number]}),
    }),
    'washi-paper': Object.freeze({
      color: 0xfbf5e8, metalness: 0.0, roughness: 0.85, emissive: 0xffd79b, emissiveIntensity: 0.9,
    }),
    'potting-soil': Object.freeze({color: 0x5c4f42, metalness: 0.0, roughness: 0.96}),
  });

  const SLOT_FALLBACKS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    top: Object.freeze(['wood', 'stone']),
    accent_fabric: Object.freeze(['upholstery']),
    bedding: Object.freeze(['upholstery']),
    rug_border: Object.freeze(['rug']),
    hardware: Object.freeze(['metal']),
    shade: Object.freeze(['upholstery']),
    soil: Object.freeze(['stone']),
  });

  const SLOT_DEFAULT_PRESETS: Readonly<Record<string, FurnitureFinishPreset>> = Object.freeze({
    wood: 'white-oak',
    top: 'walnut',
    metal: 'gunmetal',
    hardware: 'brushed-brass',
    ceramic: 'porcelain-matte-white',
    glass: 'clear-glass',
    stone: 'honed-marble',
    emissive: 'warm-white-led',
    upholstery: 'linen-oat',
    accent_fabric: 'velvet-sage',
    bedding: 'linen-white',
    rug: 'wool-taupe',
    rug_border: 'canvas-sand',
    shade: 'washi-paper',
    soil: 'potting-soil',
  });

  const isMaterialInstance = (v: unknown): boolean =>
    Boolean(v && typeof v === 'object' && ((v as {isMaterial?: boolean}).isMaterial || typeof (v as {dispose?: unknown}).dispose === 'function'));

  // tslint:disable-next-line:no-any
  const _procTexCache = new Map<string, any>();

  // tslint:disable-next-line:no-any
  function createMaterial(spec?: unknown, overrides?: Record<string, unknown>): any {
    if (isMaterialInstance(spec)) return spec;
    const def: FinishDef | undefined =
      typeof spec === 'string' && Object.prototype.hasOwnProperty.call(FINISH_PRESETS, spec)
        ? FINISH_PRESETS[spec]
        : undefined;
    // Fall back to THREE.Interior for interior-only presets (e.g. tile/porcelain)
    // not defined in Furniture's own 128px cached FINISH_PRESETS.
    if (!def && typeof spec === 'string' && !overrides) {
      // tslint:disable-next-line:no-any
      let interiorNs: any = reg?.authorNamespace?.Interior;
      if (!interiorNs) {
        try {
          if ('Interior' in threeNs) interiorNs = threeNs.Interior;
        } catch {
          interiorNs = undefined;
        }
      }
      if (
        interiorNs &&
        typeof interiorNs.createMaterial === 'function' &&
        interiorNs.FINISH_PRESETS &&
        Object.prototype.hasOwnProperty.call(interiorNs.FINISH_PRESETS, spec)
      ) {
        return interiorNs.createMaterial(spec);
      }
    }
    const baseParams: Record<string, unknown> = def
      ? {color: def.color, metalness: def.metalness, roughness: def.roughness}
      : typeof spec === 'number'
        ? {color: spec, roughness: 0.7, metalness: 0}
        : typeof spec === 'string' && spec.startsWith('#')
          ? {color: spec, roughness: 0.7, metalness: 0}
          : spec && typeof spec === 'object'
            ? {...(spec as Record<string, unknown>)}
            : {color: 0xd8d1c4, roughness: 0.7, metalness: 0};

    if (def) {
      if (def.clearcoat !== undefined) baseParams.clearcoat = def.clearcoat;
      if (def.clearcoatRoughness !== undefined) baseParams.clearcoatRoughness = def.clearcoatRoughness;
      if (def.transparent !== undefined) baseParams.transparent = def.transparent;
      if (def.opacity !== undefined) baseParams.opacity = def.opacity;
      if (def.emissive !== undefined) baseParams.emissive = def.emissive;
      if (def.emissiveIntensity !== undefined) baseParams.emissiveIntensity = def.emissiveIntensity;
    }
    if (overrides && typeof overrides === 'object') {
      Object.assign(baseParams, overrides);
    }

    const wantTextured = baseParams.textured !== false;
    const reqTexSize =
      typeof baseParams.textureSize === 'number' ? baseParams.textureSize : undefined;
    delete baseParams.textured;
    delete baseParams.textureSize;

    // tslint:disable-next-line:no-any
    let pt: any;
    if (wantTextured && def && def.proc && !baseParams.map) {
      try {
        if ('ProceduralTexture' in threeNs) pt = threeNs.ProceduralTexture;
      } catch {
        pt = undefined;
      }
    }
    if (wantTextured && def && def.proc && !baseParams.map && pt && typeof pt.create === 'function') {
      const p = def.proc;
      const pOpts: Record<string, unknown> = {
        color:
          overrides && typeof overrides.color === 'number'
            ? overrides.color
            : (p.color ?? def.color),
        roughness:
          overrides && typeof overrides.roughness === 'number'
            ? overrides.roughness
            : def.roughness,
        scale: p.scale,
        size: reqTexSize ?? p.size ?? 128,
        normalStrength: p.normalStrength ?? 0,
        seed: p.seed ?? 1,
      };
      if (p.color2 !== undefined) pOpts.color2 = p.color2;
      if (p.repeat !== undefined) pOpts.repeat = [p.repeat[0], p.repeat[1]];
      try {
        const cacheKey = `${p.preset}|${pOpts.color}|${pOpts.color2 ?? ''}|${pOpts.roughness}|${pOpts.scale}|${pOpts.size}|${pOpts.normalStrength}|${pOpts.seed}|${p.repeat ? p.repeat.join(',') : ''}|${p.rotation ?? 0}`;
        let maps = _procTexCache.get(cacheKey);
        if (!maps) {
          maps = pt.create(p.preset, pOpts);
          if (maps && typeof maps === 'object') {
            if (p.rotation) {
              for (const mk of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
                const t = maps[mk];
                if (!t) continue;
                const c = typeof t.clone === 'function' ? t.clone() : t;
                c.rotation = p.rotation;
                maps[mk] = c;
              }
            }
            if (_procTexCache.size >= 64) {
              const firstKey = _procTexCache.keys().next().value;
              if (firstKey !== undefined) _procTexCache.delete(firstKey);
            }
            _procTexCache.set(cacheKey, maps);
          }
        }
        if (maps && typeof maps === 'object') {
          if (maps.map) {
            baseParams.map = maps.map;
            baseParams.color = 0xffffff;
          }
          if (maps.normalMap) baseParams.normalMap = maps.normalMap;
          // Skip redundant ORM textures on non-metallic finishes (woods, textiles, matte ceramic)
          // so multi-room furnished scenes stay comfortably within SECURITY_3D_MAX_TEXTURES (16).
          const isMetallic = (def.metalness ?? 0) > 0.25;
          if (isMetallic && maps.roughnessMap) {
            baseParams.roughnessMap = maps.roughnessMap;
            baseParams.roughness = 1;
          }
          if (isMetallic && maps.metalnessMap) {
            baseParams.metalnessMap = maps.metalnessMap;
            baseParams.metalness = def.metalness ?? 0;
          }
        }
      } catch {
        // Fall back to flat PBR parameters if preset unavailable.
      }
    }

    const usePhysical = Boolean(
      (def && def.physical) ||
        baseParams.clearcoat !== undefined ||
        baseParams.transmission !== undefined,
    );
    const MatCtor =
      usePhysical && typeof threeNs.MeshPhysicalMaterial === 'function'
        ? threeNs.MeshPhysicalMaterial
        : typeof threeNs.MeshStandardMaterial === 'function'
          ? threeNs.MeshStandardMaterial
          : null;
    if (!MatCtor) return baseParams;
    if (MatCtor !== threeNs.MeshPhysicalMaterial) {
      delete baseParams.clearcoat;
      delete baseParams.clearcoatRoughness;
      delete baseParams.transmission;
    }
    return new MatCtor(baseParams);
  }

  /**
   * Resolves a semantic slot map (`{ upholstery: 'linen-oat', wood: 'walnut', ... }`)
   * into an ordered `THREE.Material[]` matching `geom.userData.materialSlots`.
   */
  function materials(
    // tslint:disable-next-line:no-any
    geom: any,
    slotMap?: FurnitureMaterialSlotMap | string | unknown,
    fallback?: unknown,
    // tslint:disable-next-line:no-any
  ): any[] {
    const slots: string[] = Array.isArray(geom?.userData?.materialSlots)
      ? geom.userData.materialSlots
      : [];
    const singleSpec =
      typeof slotMap === 'string' || isMaterialInstance(slotMap) ? slotMap : undefined;
    const mapObj =
      !singleSpec && slotMap && typeof slotMap === 'object' && !Array.isArray(slotMap)
        ? (slotMap as Record<string, unknown>)
        : undefined;
    // tslint:disable-next-line:no-any
    const cache = new Map<string, any>();
    const toMat = (spec: unknown, slotName: string) => {
      if (isMaterialInstance(spec)) return spec;
      if (typeof spec === 'string') {
        const key = `${slotName}:${spec}`;
        let m = cache.get(key);
        if (!m) {
          m = createMaterial(spec);
          if (m && typeof m === 'object' && !m.name) m.name = slotName;
          cache.set(key, m);
        }
        return m;
      }
      const m = createMaterial(spec);
      if (m && typeof m === 'object' && !m.name) m.name = slotName;
      return m;
    };
    return slots.map((slot) => {
      if (singleSpec !== undefined) return toMat(singleSpec, slot);
      if (mapObj) {
        if (mapObj[slot] !== undefined) return toMat(mapObj[slot], slot);
        const parents = SLOT_FALLBACKS[slot];
        if (parents) {
          for (const p of parents) {
            if (mapObj[p] !== undefined) return toMat(mapObj[p], slot);
          }
        }
      }
      if (fallback !== undefined) return toMat(fallback, slot);
      return toMat(SLOT_DEFAULT_PRESETS[slot] ?? 'linen-oat', slot);
    });
  }

  // Helper to resolve materialSpec for group builders (accepts undefined, preset string, Material, slot map, or Material[])
  // tslint:disable-next-line:no-any
  const resolveGroupMat = (geom: any, matSpec?: unknown): any => {
    if (matSpec === undefined || matSpec === null) return materials(geom);
    if (Array.isArray(matSpec)) return matSpec;
    if (typeof matSpec === 'string' || isMaterialInstance(matSpec)) {
      return materials(geom, matSpec);
    }
    if (typeof matSpec === 'object') {
      return materials(geom, matSpec as FurnitureMaterialSlotMap);
    }
    return materials(geom);
  };

  // =========================================================================
  // 1. SofaGeometry
  // =========================================================================
  class SofaGeometry extends BufferGeometryBase {
    constructor(options: SofaOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.SofaGeometry', opts, 'seats width depth height seatHeight shape chaiseLength arms back legs throwPillows detail maxTriangles assetId', {shape: 'straight l-left l-right daybed', arms: 'track rolled sloped none', back: 'cushioned tight tufted low', legs: 'tapered straight sled plinth', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const shape = pick(opts.shape, ['straight', 'l-left', 'l-right', 'daybed'], 'straight');
      const arms = pick(opts.arms, ['track', 'rolled', 'sloped', 'none'], shape === 'daybed' ? 'none' : 'track');
      const back = pick(opts.back, ['cushioned', 'tight', 'tufted', 'low'], shape === 'daybed' ? 'low' : 'cushioned');
      const legs = pick(opts.legs, ['tapered', 'straight', 'sled', 'plinth'], 'tapered');
      const seats = intNum(opts.seats, shape === 'daybed' ? 3 : 3, 1, 4);
      const armW = arms === 'none' ? 0 : arms === 'rolled' ? 0.16 : 0.13;
      const defaultW = seats * 0.64 + armW * 2;
      const w = num(opts.width, defaultW, 0.72, 4.2);
      const d = num(opts.depth, 0.92, 0.65, 1.35);
      const seatH = num(opts.seatHeight, 0.44, 0.34, 0.56);
      const h = num(opts.height, back === 'low' ? Math.max(seatH + 0.24, 0.68) : 0.82, seatH + 0.18, 1.15);
      const chaiseLen =
        shape === 'l-left' || shape === 'l-right'
          ? num(opts.chaiseLength, 1.68, d + 0.35, 2.4)
          : d;
      const throwPillows = intNum(opts.throwPillows, shape === 'daybed' ? 2 : seats >= 2 ? 2 : 0, 0, 4);
      const sc = segScale(detail, opts.maxTriangles, 900);
      const legSegs = Math.max(6, Math.round(10 * sc));
      const bev = detail === 'low' ? 0.014 : 0.032;

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const hd = d * 0.5;
      const legH = legs === 'plinth' ? 0.08 : 0.14;
      const plinthH = 0.05;
      const deckY0 = legH;
      const deckY1 = legH + plinthH;
      const baseUphY1 = Math.max(deckY1 + 0.06, seatH - 0.13);
      const backThick = 0.16;
      const seatZ0 = -hd + backThick;
      const seatZ1 = hd;
      const innerX0 = -hw + armW;
      const innerX1 = hw - armW;
      const innerW = Math.max(0.4, innerX1 - innerX0);

      // Legs / Plinth
      const emitSofaLegs = (lx0: number, lx1: number, lz0: number, lz1: number) => {
        if (legs === 'plinth') {
          addBox(parts, 'wood', lx0 + 0.06, lx1 - 0.06, 0, legH, lz0 + 0.06, lz1 - 0.06);
          return;
        }
        if (legs === 'sled') {
          const r = 0.012;
          for (const lx of [lx0 + 0.08, lx1 - 0.08]) {
            addBox(parts, 'metal', lx - r, lx + r, 0, r * 2, lz0 + 0.06, lz1 - 0.06);
            addBox(parts, 'metal', lx - r, lx + r, r * 2, legH, lz0 + 0.06, lz0 + 0.06 + r * 2);
            addBox(parts, 'metal', lx - r, lx + r, r * 2, legH, lz1 - 0.06 - r * 2, lz1 - 0.06);
          }
          return;
        }
        const isTap = legs === 'tapered';
        const lSlot = isTap ? 'wood' : 'metal';
        const splay = isTap ? 0.022 : 0;
        const xs = lx1 - lx0 > 1.85 ? [lx0 + 0.09, (lx0 + lx1) * 0.5, lx1 - 0.09] : [lx0 + 0.09, lx1 - 0.09];
        for (const lx of xs) {
          const sx = lx < (lx0 + lx1) * 0.5 - 0.05 ? -1 : lx > (lx0 + lx1) * 0.5 + 0.05 ? 1 : 0;
          emitLeg(parts, lSlot, lx, lz0 + 0.09, 0, legH, 0.025, isTap ? 0.014 : 0.022, sx * splay, -splay, legSegs, isTap);
          emitLeg(parts, lSlot, lx, lz1 - 0.09, 0, legH, 0.025, isTap ? 0.014 : 0.022, sx * splay, splay, legSegs, isTap);
        }
      };

      emitSofaLegs(-hw, hw, -hd, hd);
      // Wood plinth rail & upholstered lower deck
      addBox(parts, 'wood', -hw + 0.02, hw - 0.02, deckY0, deckY1, -hd + 0.02, hd - 0.02);
      addBox(parts, 'upholstery', innerX0, innerX1, deckY1, baseUphY1, -hd, hd);

      // Backrest shell
      const backFrameTop = back === 'cushioned' ? h - 0.08 : h;
      addBevel(parts, 'upholstery', -hw + (arms === 'none' ? 0 : 0.01), hw - (arms === 'none' ? 0 : 0.01), deckY1, backFrameTop, -hd, seatZ0, bev * 0.6);

      // Arms
      const armTopY = Math.min(h - 0.06, seatH + 0.21);
      if (arms !== 'none') {
        for (const sgn of [-1, 1]) {
          const ax0 = sgn < 0 ? -hw : hw - armW;
          const ax1 = sgn < 0 ? -hw + armW : hw;
          if (arms === 'rolled') {
            addBox(parts, 'upholstery', ax0, ax1, deckY1, armTopY - armW * 0.45, -hd, hd - 0.02);
            const roll = rawCyl(0, -hd, 0, 0, hd - 0.01, 0, armW * 0.52, armW * 0.52, Math.max(8, legSegs), true, true);
            xformBuf(roll, (ax0 + ax1) * 0.5, armTopY - armW * 0.42, 0, PI * 0.5, 0, 0);
            addPart(parts, 'upholstery', roll);
          } else if (arms === 'sloped') {
            // Sloped arm: higher at back, lower at front
            addBevel(parts, 'upholstery', ax0, ax1, deckY1, armTopY - 0.06, -hd, hd, bev * 0.55);
            const wedge = rawBox(ax0, ax1, 0, 0.08, -(d * 0.42), d * 0.42);
            xformBuf(wedge, 0, armTopY - 0.04, -0.06, 0.14, 0, 0);
            addPart(parts, 'upholstery', wedge);
          } else {
            addBevel(parts, 'upholstery', ax0, ax1, deckY1, armTopY, -hd, hd, bev * 0.55);
          }
        }
      }

      // Seat cushions
      const nCush = shape === 'daybed' ? 1 : seats;
      const gap = 0.014;
      const cushW = (innerW - gap * (nCush - 1)) / nCush;
      const chaiseIdx = shape === 'l-left' ? 0 : shape === 'l-right' ? nCush - 1 : -1;
      for (let i = 0; i < nCush; i++) {
        const cx0 = innerX0 + i * (cushW + gap);
        const cx1 = cx0 + cushW;
        if (i === chaiseIdx) {
          const cz1 = -hd + chaiseLen;
          // Extended chaise sub-frame + legs
          emitSofaLegs(cx0, cx1, hd - 0.1, cz1);
          addBox(parts, 'wood', cx0 + 0.02, cx1 - 0.02, deckY0, deckY1, hd - 0.04, cz1 - 0.02);
          addBox(parts, 'upholstery', cx0, cx1, deckY1, baseUphY1, hd - 0.02, cz1);
          addBevel(parts, 'upholstery', cx0, cx1, baseUphY1, seatH, seatZ0, cz1 + 0.01, bev);
        } else {
          addBevel(parts, 'upholstery', cx0, cx1, baseUphY1, seatH, seatZ0, seatZ1 + 0.01, bev);
        }
      }

      // Back cushions or tufted buttons
      if (back === 'cushioned') {
        const bcD = 0.16;
        const backCount = shape === 'daybed' ? Math.max(1, seats) : seats;
        const backCushW = (innerW - gap * (backCount - 1)) / backCount;
        for (let i = 0; i < backCount; i++) {
          const cx0 = innerX0 + i * (backCushW + gap) + 0.008;
          const cx1 = cx0 + backCushW - 0.016;
          const bc = rawBeveledBox(cx0, cx1, 0, h - seatH, -bcD * 0.5, bcD * 0.5, bev);
          xformBuf(bc, 0, seatH - 0.01, seatZ0 + bcD * 0.45, -0.11, 0, 0);
          addPart(parts, 'upholstery', bc);
        }
      } else if (back === 'tufted') {
        const cols = Math.min(8, seats * 2 + 1);
        for (let ci = 0; ci < cols; ci++) {
          const bx = innerX0 + ((ci + 0.5) / cols) * innerW;
          for (const rowFrac of [0.35, 0.70]) {
            const by = seatH + (h - seatH) * rowFrac;
            const btn = rawCyl(0, 0, 0, 0, 0.016, 0, 0.015, 0.012, 6, true, true);
            xformBuf(btn, bx, by, seatZ0 - 0.003, PI * 0.5, 0, 0);
            addPart(parts, 'accent_fabric', btn);
          }
        }
      }

      // Daybed bolsters or corner accent throw pillows
      if (shape === 'daybed' && throwPillows > 0) {
        const bolR = 0.095;
        for (let i = 0; i < Math.min(2, throwPillows); i++) {
          const bx = i === 0 ? innerX0 + bolR + 0.04 : innerX1 - bolR - 0.04;
          const bol = rawCyl(0, -(d - backThick - 0.18) * 0.5, 0, 0, (d - backThick - 0.18) * 0.5, 0, bolR, bolR, Math.max(8, legSegs), true, true);
          xformBuf(bol, bx, seatH + bolR * 0.88, (seatZ0 + seatZ1) * 0.5, PI * 0.5, 0, 0);
          addPart(parts, 'accent_fabric', bol);
        }
      } else if (throwPillows > 0) {
        const pw = 0.36;
        const ph = 0.34;
        const pd = 0.11;
        const placements: Array<[number, number]> = [
          [innerX0 + 0.18, 0.36],
          [innerX1 - 0.18, -0.36],
          [innerX0 + 0.44, 0.18],
          [innerX1 - 0.44, -0.18],
        ];
        for (let i = 0; i < Math.min(throwPillows, placements.length); i++) {
          const [px, yaw] = placements[i];
          const pil = rawBeveledBox(-pw * 0.5, pw * 0.5, 0, ph, -pd * 0.5, pd * 0.5, 0.032);
          xformBuf(pil, px, seatH - 0.01, seatZ0 + 0.18, -0.18, yaw, 0);
          addPart(parts, 'accent_fabric', pil);
        }
      }

      finishFurnitureGeom(this, parts, {
        piece: 'sofa',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/sofa',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          seat: {position: [0, seatH, (seatZ0 + seatZ1) * 0.5], normal: [0, 1, 0], up: [0, 0, 1]},
          back: {position: [0, h * 0.5, -hd], normal: [0, 0, -1], up: [0, 1, 0]},
          leftArm: {position: [-hw + armW * 0.5, armTopY, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          rightArm: {position: [hw - armW * 0.5, armTopY, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        },
        clearanceMargins: {front: 0.90, back: 0.05, left: 0.15, right: 0.15, top: 0.90},
        extra: {seats, shape, arms, back, legs},
      });
    }
  }

  // =========================================================================
  // 2. LoungeChairGeometry (armchair / accent / outdoor chaise lounger)
  // =========================================================================
  class LoungeChairGeometry extends BufferGeometryBase {
    constructor(options: LoungeChairOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.LoungeChairGeometry', opts, 'type width depth height seatHeight arms legs reclineDeg ottoman throwPillow detail maxTriangles assetId', {type: 'armchair accent chaise', arms: 'track wood-open sloped none', legs: 'tapered straight sled swivel', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const type = pick(opts.type, ['armchair', 'accent', 'chaise'], 'armchair');
      const sc = segScale(detail, opts.maxTriangles, 650);
      const legSegs = Math.max(6, Math.round(10 * sc));
      const bev = detail === 'low' ? 0.014 : 0.028;
      const parts: TaggedPart[] = [];

      if (type === 'chaise') {
        const w = num(opts.width, 0.74, 0.58, 1.15);
        const d = num(opts.depth, 1.98, 1.55, 2.35);
        const seatH = num(opts.seatHeight, 0.34, 0.24, 0.48);
        const reclineDeg = num(opts.reclineDeg, 35, 10, 65);
        const hw = w * 0.5;
        const hd = d * 0.5;
        const legH = seatH - 0.09;
        const railH = 0.06;
        const flatLen = d * 0.62;
        const backLen = d - flatLen;
        const hingeZ = hd - flatLen;
        const legZ = [-hd + 0.10, hingeZ, hd - 0.12];

        // 6 teak/wood legs + side rails + slatted deck
        for (const lz of legZ) {
          emitLeg(parts, 'wood', -hw + 0.04, lz, 0, legH + railH, 0.022, 0.018, 0, 0, legSegs, false);
          emitLeg(parts, 'wood', hw - 0.04, lz, 0, legH + railH, 0.022, 0.018, 0, 0, legSegs, false);
        }
        addBox(parts, 'wood', -hw, -hw + 0.05, legH, legH + railH, -hd + 0.04, hd - 0.04);
        addBox(parts, 'wood', hw - 0.05, hw, legH, legH + railH, -hd + 0.04, hd - 0.04);
        addBox(parts, 'wood', -hw + 0.05, hw - 0.05, legH + 0.01, legH + railH, hingeZ, hd - 0.04);

        // Flat seat cushion
        addBevel(parts, 'upholstery', -hw + 0.03, hw - 0.03, legH + railH, seatH + 0.06, hingeZ, hd - 0.02, bev * 0.85);

        // Reclined backrest frame + cushion + bolster + rear prop struts
        // Rotate by +pitchRad around +X so -Z (toward head of chaise) rises +Y!
        const pitchRad = (reclineDeg * PI) / 180;
        const backFrame = rawBox(-hw + 0.04, hw - 0.04, -0.022, 0.022, -backLen, 0);
        xformBuf(backFrame, 0, legH + railH, hingeZ, pitchRad, 0, 0);
        addPart(parts, 'wood', backFrame);

        const backCush = rawBeveledBox(-hw + 0.04, hw - 0.04, 0.02, 0.11, -backLen + 0.02, -0.01, bev * 0.85);
        xformBuf(backCush, 0, legH + railH, hingeZ, pitchRad, 0, 0);
        addPart(parts, 'upholstery', backCush);

        // Cylindrical headrest bolster resting on top of the reclined backrest cushion
        const bolR = 0.062;
        const bol = rawCyl(0, -(w - 0.18) * 0.5, 0, 0, (w - 0.18) * 0.5, 0, bolR, bolR, Math.max(8, legSegs), true, true);
        xformBuf(bol, 0, 0, 0, 0, 0, PI * 0.5);
        const bolDist = backLen * 0.78;
        const bolOffN = 0.11 + bolR * 0.75;
        xformBuf(
          bol,
          0,
          legH + railH + Math.sin(pitchRad) * bolDist + bolOffN * Math.cos(pitchRad),
          hingeZ - Math.cos(pitchRad) * bolDist + bolOffN * Math.sin(pitchRad),
          0,
          0,
          0,
        );
        addPart(parts, 'accent_fabric', bol);

        // Dual rear prop struts
        const propAttachDist = backLen * 0.60;
        const topY = legH + railH + Math.sin(pitchRad) * propAttachDist;
        const topZ = hingeZ - Math.cos(pitchRad) * propAttachDist;
        for (const sgn of [-1, 1]) {
          addPart(
            parts,
            'wood',
            rawTube(
              [
                [sgn * (hw - 0.08), legH + railH * 0.5, -hd + 0.14],
                [sgn * (hw - 0.08), topY, topZ],
              ],
              0.014,
              6,
              true,
            ),
          );
        }

        const topH = legH + railH + Math.sin(pitchRad) * backLen + 0.10;
        finishFurnitureGeom(this, parts, {
          piece: 'lounge-chair',
          assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/chaise',
          frames: {
            base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
            seat: {position: [0, seatH + 0.06, (hingeZ + hd) * 0.5], normal: [0, 1, 0], up: [0, 0, 1]},
            back: {position: [0, topH * 0.5, -hd], normal: [0, 0, -1], up: [0, 1, 0]},
          },
          clearanceMargins: {front: 0.45, back: 0.25, left: 0.45, right: 0.45, top: 0.85},
          extra: {type, reclineDeg},
        });
        return;
      }

      // Standard Armchair / Accent Lounge Chair
      const arms = pick(opts.arms, ['track', 'wood-open', 'sloped', 'none'], type === 'accent' ? 'wood-open' : 'track');
      const legs = pick(opts.legs, ['tapered', 'straight', 'sled', 'swivel'], 'tapered');
      const w = num(opts.width, type === 'accent' ? 0.74 : 0.84, 0.58, 1.25);
      const d = num(opts.depth, 0.86, 0.65, 1.15);
      const seatH = num(opts.seatHeight, 0.42, 0.32, 0.52);
      const h = num(opts.height, 0.82, seatH + 0.24, 1.12);
      const reclineDeg = num(opts.reclineDeg, 14, 6, 30);
      const hw = w * 0.5;
      const hd = d * 0.5;
      const armW = arms === 'none' ? 0 : arms === 'wood-open' ? 0.055 : 0.11;
      const legH = legs === 'swivel' ? 0.20 : 0.18;

      // Base / Legs
      if (legs === 'swivel') {
        addPart(parts, 'metal', rawCyl(0, 0, 0, 0, 0.022, 0, 0.26, 0.24, Math.max(12, legSegs * 2), true, true));
        addPart(parts, 'metal', rawCyl(0, 0.02, 0, 0, legH + 0.06, 0, 0.032, 0.030, Math.max(8, legSegs), false, true));
      } else if (legs === 'sled') {
        const r = 0.012;
        for (const sgn of [-1, 1]) {
          const lx = sgn * (hw - 0.04);
          addBox(parts, 'metal', lx - r, lx + r, 0, r * 2, -hd + 0.06, hd - 0.06);
          addBox(parts, 'metal', lx - r, lx + r, r * 2, legH + 0.05, -hd + 0.06, -hd + 0.06 + r * 2);
          addBox(parts, 'metal', lx - r, lx + r, r * 2, legH + 0.05, hd - 0.06 - r * 2, hd - 0.06);
        }
      } else {
        const isTap = legs === 'tapered';
        const lSlot = isTap ? 'wood' : 'metal';
        const splay = isTap ? 0.028 : 0;
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            emitLeg(parts, lSlot, sx * (hw - 0.07), sz * (hd - 0.08), 0, legH + 0.06, 0.024, isTap ? 0.013 : 0.020, sx * splay, sz * splay, legSegs, isTap);
          }
        }
      }

      // Seat frame + pitched seat cushion
      const innerX0 = -hw + armW;
      const innerX1 = hw - armW;
      addBox(parts, 'wood', innerX0 - 0.01, innerX1 + 0.01, legH, legH + 0.055, -hd + 0.04, hd - 0.02);
      const seatCush = rawBeveledBox(innerX0, innerX1, 0, seatH - legH - 0.04, -hd + 0.14, hd, bev);
      xformBuf(seatCush, 0, legH + 0.05, 0, -0.06, 0, 0);
      addPart(parts, 'upholstery', seatCush);

      // Reclined backrest
      const backH = h - seatH + 0.06;
      const backCush = rawBeveledBox(innerX0 + 0.01, innerX1 - 0.01, 0, backH, -0.07, 0.07, bev);
      xformBuf(backCush, 0, seatH - 0.04, -hd + 0.16, -(reclineDeg * PI) / 180, 0, 0);
      addPart(parts, 'upholstery', backCush);

      // Arms
      const armTopY = seatH + 0.18;
      if (arms === 'wood-open') {
        for (const sgn of [-1, 1]) {
          const ax = sgn * (hw - armW * 0.5);
          // Front upright, rear upright, and contoured top rail
          addBox(parts, 'wood', ax - 0.022, ax + 0.022, legH + 0.03, armTopY - 0.03, hd - 0.12, hd - 0.07);
          addBox(parts, 'wood', ax - 0.022, ax + 0.022, legH + 0.03, armTopY - 0.01, -hd + 0.10, -hd + 0.15);
          addBevel(parts, 'wood', ax - 0.028, ax + 0.028, armTopY - 0.036, armTopY, -hd + 0.08, hd - 0.04, 0.008);
        }
      } else if (arms === 'track' || arms === 'sloped') {
        for (const sgn of [-1, 1]) {
          const ax0 = sgn < 0 ? -hw : hw - armW;
          const ax1 = sgn < 0 ? -hw + armW : hw;
          addBevel(parts, 'upholstery', ax0, ax1, legH + 0.03, armTopY, -hd + 0.04, hd - 0.02, bev * 0.55);
        }
      }

      if (opts.throwPillow) {
        const pil = rawBeveledBox(-0.17, 0.17, 0, 0.28, -0.05, 0.05, 0.028);
        xformBuf(pil, 0, seatH, -hd + 0.26, -0.22, 0.08, 0);
        addPart(parts, 'accent_fabric', pil);
      }

      // Optional matching ottoman in front (+Z)
      if (opts.ottoman) {
        const ow = Math.min(w * 0.78, 0.62);
        const od = 0.44;
        const oh = seatH - 0.03;
        const ozCenter = hd + 0.22 + od * 0.5;
        const ohw = ow * 0.5;
        const ohd = od * 0.5;
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            emitLeg(parts, 'wood', sx * (ohw - 0.05), ozCenter + sz * (ohd - 0.05), 0, oh - 0.14, 0.020, 0.012, sx * 0.014, sz * 0.014, legSegs, true);
          }
        }
        addBox(parts, 'wood', -ohw + 0.01, ohw - 0.01, oh - 0.16, oh - 0.12, ozCenter - ohd + 0.01, ozCenter + ohd - 0.01);
        addBevel(parts, 'upholstery', -ohw, ohw, oh - 0.12, oh, ozCenter - ohd, ozCenter + ohd, bev * 0.85);
      }

      finishFurnitureGeom(this, parts, {
        piece: 'lounge-chair',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/lounge-chair',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          seat: {position: [0, seatH, 0.04], normal: [0, 1, 0], up: [0, 0, 1]},
          back: {position: [0, h * 0.5, -hd], normal: [0, 0, -1], up: [0, 1, 0]},
        },
        clearanceMargins: {front: opts.ottoman ? 0.45 : 0.75, back: 0.10, left: 0.20, right: 0.20, top: 0.90},
        extra: {type, arms, legs, reclineDeg, ottoman: Boolean(opts.ottoman)},
      });
    }
  }

  // =========================================================================
  // 3. BedGeometry
  // =========================================================================
  class BedGeometry extends BufferGeometryBase {
    constructor(options: BedOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.BedGeometry', opts, 'size width length headboardHeight frame headboard legs footboard bedding pillows bolster throwBlanket detail maxTriangles assetId', {size: 'twin full queen king cal-king', frame: 'platform panel upholstered canopy', headboard: 'panel upholstered slatted tufted wingback none', legs: 'recessed tapered straight plinth', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const size = pick(opts.size, ['twin', 'full', 'queen', 'king', 'cal-king'], 'queen');
      const frame = pick(opts.frame, ['platform', 'panel', 'upholstered', 'canopy'], 'platform');
      const headboard = pick(
        opts.headboard,
        ['panel', 'upholstered', 'slatted', 'tufted', 'wingback', 'none'],
        frame === 'upholstered' ? 'upholstered' : 'panel',
      );
      const legs = pick(opts.legs, ['recessed', 'tapered', 'straight', 'plinth'], 'recessed');
      const sizeDims: Record<BedSize, [number, number]> = {
        twin: [0.99, 1.91],
        full: [1.37, 1.91],
        queen: [1.52, 2.03],
        king: [1.93, 2.03],
        'cal-king': [1.83, 2.13],
      };
      const [mDefW, mDefL] = sizeDims[size];
      const pad = frame === 'platform' ? 0.10 : 0.08;
      const w = num(opts.width, mDefW + pad, 0.90, 2.45);
      const len = num(opts.length, mDefL + 0.12, 1.80, 2.45);
      const hbH = num(opts.headboardHeight, frame === 'canopy' ? 2.10 : 1.12, 0.65, 2.40);
      const footboard = opts.footboard === true;
      const bedding = opts.bedding !== false;
      const pillows = intNum(opts.pillows, size === 'twin' ? 1 : 2, 0, 4);
      const bolster = opts.bolster !== false && bedding;
      const throwBlanket = opts.throwBlanket !== false && bedding;
      const sc = segScale(detail, opts.maxTriangles, 950);
      const legSegs = Math.max(6, Math.round(10 * sc));
      const bev = detail === 'low' ? 0.015 : 0.032;

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const hl = len * 0.5;
      const frameSlot = frame === 'upholstered' ? 'upholstery' : 'wood';
      const legH = legs === 'plinth' ? 0.10 : 0.16;
      const deckH = 0.14;
      const deckY0 = legH;
      const deckY1 = legH + deckH;
      const mattH = 0.25;
      const mattY1 = deckY1 + mattH;
      const hbThick = 0.075;
      const mattZ0 = -hl + hbThick + 0.02;
      const mattZ1 = hl - (frame === 'platform' ? 0.05 : 0.03);
      const mattW = w - pad;

      // Legs / Plinth
      if (legs === 'plinth') {
        addBox(parts, 'wood', -hw + 0.10, hw - 0.10, 0, legH, -hl + 0.10, hl - 0.10);
      } else {
        const inset = legs === 'recessed' ? 0.16 : 0.06;
        const isTap = legs === 'tapered';
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            emitLeg(
              parts,
              'wood',
              sx * (hw - inset),
              sz * (hl - inset),
              0,
              deckY0 + 0.02,
              0.030,
              isTap ? 0.018 : 0.026,
              isTap ? sx * 0.018 : 0,
              isTap ? sz * 0.018 : 0,
              legSegs,
              isTap,
            );
          }
        }
      }

      // Bed frame / platform deck
      if (frame === 'upholstered') {
        addBevel(parts, 'upholstery', -hw, hw, deckY0, deckY1 + 0.04, -hl, hl, 0.022);
      } else {
        addBox(parts, frameSlot, -hw, hw, deckY0, deckY1, -hl, hl);
      }

      // Canopy posts & top rails
      if (frame === 'canopy') {
        const pR = 0.032;
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            addBox(parts, 'wood', sx * (hw - pR) - pR, sx * (hw - pR) + pR, 0, hbH, sz * (hl - pR) - pR, sz * (hl - pR) + pR);
          }
        }
        // Top perimeter canopy rails
        addBox(parts, 'wood', -hw, hw, hbH - 0.05, hbH, -hl, -hl + 0.05);
        addBox(parts, 'wood', -hw, hw, hbH - 0.05, hbH, hl - 0.05, hl);
        addBox(parts, 'wood', -hw, -hw + 0.05, hbH - 0.05, hbH, -hl, hl);
        addBox(parts, 'wood', hw - 0.05, hw, hbH - 0.05, hbH, -hl, hl);
      }

      // Headboard (at -Z)
      const hbActualH = frame === 'canopy' ? Math.min(hbH * 0.58, 1.20) : hbH;
      if (headboard !== 'none') {
        const hbZ0 = -hl;
        const hbZ1 = -hl + hbThick;
        if (headboard === 'slatted') {
          addBox(parts, 'wood', -hw, -hw + 0.06, deckY0, hbActualH, hbZ0, hbZ1);
          addBox(parts, 'wood', hw - 0.06, hw, deckY0, hbActualH, hbZ0, hbZ1);
          addBox(parts, 'wood', -hw, hw, hbActualH - 0.06, hbActualH, hbZ0, hbZ1);
          const nSlats = clamp(Math.round((w - 0.14) / 0.085), 5, 18);
          const step = (w - 0.14) / nSlats;
          for (let i = 0; i < nSlats; i++) {
            const sx = -hw + 0.07 + (i + 0.5) * step;
            addBox(parts, 'wood', sx - 0.022, sx + 0.022, deckY1, hbActualH - 0.06, hbZ0 + 0.015, hbZ1 - 0.015);
          }
        } else if (headboard === 'upholstered' || headboard === 'tufted' || headboard === 'wingback') {
          addBevel(parts, 'upholstery', -hw, hw, deckY0, hbActualH, hbZ0, hbZ1 + 0.02, 0.028);
          if (headboard === 'wingback') {
            for (const sgn of [-1, 1]) {
              const wx0 = sgn < 0 ? -hw : hw - 0.07;
              const wx1 = sgn < 0 ? -hw + 0.07 : hw;
              addBevel(parts, 'upholstery', wx0, wx1, deckY0, hbActualH, hbZ0, hbZ1 + 0.22, 0.020);
            }
          }
          if (headboard === 'tufted') {
            const cols = clamp(Math.round(w * 3), 3, 7);
            for (let c = 0; c < cols; c++) {
              const bx = -hw + 0.16 + ((c + 0.5) / cols) * (w - 0.32);
              for (const frac of [0.35, 0.70]) {
                const by = mattY1 + (hbActualH - mattY1) * frac;
                const btn = rawCyl(0, 0, 0, 0, 0.014, 0, 0.014, 0.011, 6, true, true);
                xformBuf(btn, bx, by, hbZ1 + 0.015, PI * 0.5, 0, 0);
                addPart(parts, 'accent_fabric', btn);
              }
            }
          }
        } else {
          addBevel(parts, 'wood', -hw, hw, deckY0, hbActualH, hbZ0, hbZ1, 0.012);
        }
      }

      if (footboard) {
        addBevel(parts, frameSlot, -hw, hw, deckY0, mattY1 + 0.12, hl - 0.055, hl, 0.012);
      }

      // Mattress
      addBevel(parts, 'bedding', -mattW * 0.5, mattW * 0.5, deckY1, mattY1, mattZ0, mattZ1, bev);

      if (bedding) {
        // Duvet cover over lower 72% of mattress + folded top cuff
        const duvetZ0 = mattZ0 + (mattZ1 - mattZ0) * 0.28;
        addBevel(parts, 'bedding', -mattW * 0.5 - 0.025, mattW * 0.5 + 0.025, deckY1 + 0.06, mattY1 + 0.032, duvetZ0, mattZ1 + 0.02, bev * 0.9);
        // Folded end throw blanket
        if (throwBlanket) {
          const thrZ0 = mattZ1 - 0.54;
          const thrZ1 = mattZ1 - 0.04;
          addBevel(parts, 'accent_fabric', -mattW * 0.5 - 0.035, mattW * 0.5 + 0.035, deckY1 + 0.04, mattY1 + 0.052, thrZ0, thrZ1, 0.020);
        }
        // Sleeping pillows
        if (pillows > 0) {
          const rowCount = Math.min(2, pillows);
          const pW = Math.min(0.66, (mattW - 0.16) / rowCount - 0.04);
          const pD = 0.40;
          const pH = 0.13;
          for (let i = 0; i < pillows; i++) {
            const col = i % rowCount;
            const row = Math.floor(i / rowCount);
            const px =
              rowCount === 1
                ? 0
                : -((rowCount - 1) * (pW + 0.06)) * 0.5 + col * (pW + 0.06);
            const pil = rawBeveledBox(-pW * 0.5, pW * 0.5, 0, pH, -pD * 0.5, pD * 0.5, 0.038);
            xformBuf(pil, px, mattY1 + 0.01, mattZ0 + 0.24 + row * 0.14, 0.24 - row * 0.08, 0, 0);
            addPart(parts, 'bedding', pil);
          }
        }
        // Lumbar bolster
        if (bolster) {
          const bolW = Math.min(mattW * 0.52, 0.85);
          const bolR = 0.075;
          const bol = rawCyl(0, -bolW * 0.5, 0, 0, bolW * 0.5, 0, bolR, bolR, Math.max(8, legSegs), true, true);
          xformBuf(bol, 0, mattY1 + bolR * 0.95, mattZ0 + 0.52, 0, 0, PI * 0.5);
          addPart(parts, 'accent_fabric', bol);
        }
      }

      finishFurnitureGeom(this, parts, {
        piece: 'bed',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/bed',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          mattressTop: {position: [0, mattY1, (mattZ0 + mattZ1) * 0.5], normal: [0, 1, 0], up: [0, 0, 1]},
          headboardBack: {position: [0, hbActualH * 0.5, -hl], normal: [0, 0, -1], up: [0, 1, 0]},
          leftSide: {position: [-hw, 0, -hl + 0.30], normal: [-1, 0, 0], up: [0, 1, 0]},
          rightSide: {position: [hw, 0, -hl + 0.30], normal: [1, 0, 0], up: [0, 1, 0]},
        },
        clearanceMargins: {front: 0.76, back: 0.02, left: 0.76, right: 0.76, top: 0.90},
        extra: {size, frame, headboard, legs, bedding},
      });
    }
  }

  // =========================================================================
  // 4. NightstandGeometry
  // =========================================================================
  class NightstandGeometry extends BufferGeometryBase {
    constructor(options: NightstandOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.NightstandGeometry', opts, 'width depth height storage base frontStyle hardware topEdge detail maxTriangles assetId', {storage: 'drawer two-drawer drawer-shelf open-shelf door', base: _eCBase, frontStyle: _eCFront, hardware: _eCHw, topEdge: _eEdge, detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const storage = pick(
        opts.storage,
        ['drawer', 'two-drawer', 'drawer-shelf', 'open-shelf', 'door'],
        'two-drawer',
      );
      const base = pick(opts.base, ['legs', 'tapered-legs', 'sled', 'plinth', 'floating'], 'tapered-legs');
      const frontStyle = pick(
        opts.frontStyle,
        ['slab', 'shaker', 'fluted', 'slatted', 'glass', 'recessed-pull'],
        'slab',
      );
      const hardware = pick(opts.hardware, ['none', 'knob', 'bar', 'edge', 'recessed'], 'bar');
      const topEdge = pick(opts.topEdge, ['square', 'beveled', 'bullnose', 'chamfered'], 'beveled');
      const w = num(opts.width, 0.56, 0.32, 0.95);
      const d = num(opts.depth, 0.44, 0.28, 0.70);
      const h = num(opts.height, 0.56, 0.35, 0.85);
      const sc = segScale(detail, opts.maxTriangles, 320);
      const segs = Math.max(6, Math.round(10 * sc));

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const hd = d * 0.5;
      const baseH = base === 'floating' ? 0.22 : base === 'plinth' ? 0.06 : 0.16;
      const topT = 0.024;
      const bodyY0 = baseH;
      const bodyY1 = h - topT;
      const bodyH = Math.max(0.16, bodyY1 - bodyY0);
      const sideT = 0.018;
      const frontRecessZ = hd - 0.018;

      emitCaseBase(parts, w, d, baseH, base, segs);

      // Carcass box (open front for open-shelf / drawer-shelf so shelves show cleanly)
      addBox(parts, 'wood', -hw, -hw + sideT, bodyY0, bodyY1, -hd, frontRecessZ);
      addBox(parts, 'wood', hw - sideT, hw, bodyY0, bodyY1, -hd, frontRecessZ);
      addBox(parts, 'wood', -hw + sideT, hw - sideT, bodyY0, bodyY0 + sideT, -hd, frontRecessZ);
      addBox(parts, 'wood', -hw + sideT, hw - sideT, bodyY0 + sideT, bodyY1, -hd, -hd + sideT);

      // Top slab
      const topPoly = shapeOutline2D('rectangle', w + 0.012, d + 0.012, 8, 0.008);
      addPart(parts, 'top', rawExtrudedPoly(topPoly, bodyY1, h, topEdge));

      // Storage fronts / shelves
      const ix0 = -hw + sideT + 0.003;
      const ix1 = hw - sideT - 0.003;
      const iy0 = bodyY0 + sideT + 0.003;
      const iy1 = bodyY1 - 0.004;
      const ih = iy1 - iy0;
      if (storage === 'two-drawer') {
        const midY = iy0 + ih * 0.5;
        emitCaseFront(parts, ix0, ix1, midY + 0.003, iy1, frontRecessZ, frontStyle, hardware, false, 'left', segs);
        emitCaseFront(parts, ix0, ix1, iy0, midY - 0.003, frontRecessZ, frontStyle, hardware, false, 'left', segs);
      } else if (storage === 'drawer' || storage === 'drawer-shelf') {
        const divY = iy1 - Math.min(0.16, ih * 0.48);
        emitCaseFront(parts, ix0, ix1, divY + 0.003, iy1, frontRecessZ, frontStyle, hardware, false, 'left', segs);
        // Divider shelf under drawer
        addBox(parts, 'wood', -hw + sideT, hw - sideT, divY - sideT, divY, -hd + sideT, frontRecessZ);
        if (storage === 'drawer-shelf' && divY - bodyY0 > 0.14) {
          const midShelf = bodyY0 + (divY - bodyY0) * 0.5;
          addBox(parts, 'wood', -hw + sideT, hw - sideT, midShelf - 0.008, midShelf + 0.008, -hd + sideT, frontRecessZ - 0.01);
        }
      } else if (storage === 'open-shelf') {
        const midShelf = bodyY0 + bodyH * 0.5;
        addBox(parts, 'wood', -hw + sideT, hw - sideT, midShelf - 0.009, midShelf + 0.009, -hd + sideT, frontRecessZ - 0.01);
      } else {
        // 'door'
        emitCaseFront(parts, ix0, ix1, iy0, iy1, frontRecessZ, frontStyle, hardware, true, 'left', segs);
      }

      finishFurnitureGeom(this, parts, {
        piece: 'nightstand',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/nightstand',
        keepFloating: base === 'floating',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [0, h, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          back: {position: [0, h * 0.5, -hd], normal: [0, 0, -1], up: [0, 1, 0]},
          front: {position: [0, h * 0.5, hd], normal: [0, 0, 1], up: [0, 1, 0]},
        },
        clearanceMargins: {front: 0.60, back: 0.02, left: 0.05, right: 0.05, top: 0.80},
        extra: {storage, base, frontStyle, hardware},
      });
    }
  }

  // =========================================================================
  // 5. TableGeometry (dining, coffee, side, console via dimensions + base)
  // =========================================================================
  class TableGeometry extends BufferGeometryBase {
    constructor(options: TableOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.TableGeometry', opts, 'width depth height topShape topThickness topEdge base apron lowerShelf detail maxTriangles assetId', {topShape: 'rectangle round oval racetrack', topEdge: _eEdge, base: 'four-leg tapered-leg pedestal double-pedestal trestle sled drum', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const topShape = pick(opts.topShape, ['rectangle', 'round', 'oval', 'racetrack'], 'rectangle');
      const topEdge = pick(opts.topEdge, ['square', 'beveled', 'bullnose', 'chamfered'], 'beveled');
      const base = pick(
        opts.base,
        ['four-leg', 'tapered-leg', 'pedestal', 'double-pedestal', 'trestle', 'sled', 'drum'],
        topShape === 'round' ? 'pedestal' : 'four-leg',
      );
      const w = num(opts.width, topShape === 'round' ? 1.20 : 1.80, 0.30, 4.20);
      const d = num(opts.depth, topShape === 'round' ? w : 0.95, 0.25, 2.20);
      const h = num(opts.height, 0.75, 0.26, 1.15);
      const topT = num(opts.topThickness, 0.036, 0.014, 0.09);
      const apron = opts.apron !== undefined ? Boolean(opts.apron) : base === 'four-leg' || base === 'tapered-leg';
      const lowerShelf = opts.lowerShelf === true;
      const sc = segScale(detail, opts.maxTriangles, 520);
      const curveSegs = Math.max(12, Math.round(28 * sc));
      const legSegs = Math.max(6, Math.round(12 * sc));

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const hd = d * 0.5;
      const underY = h - topT;

      // Tabletop
      const topPoly = shapeOutline2D(topShape, w, d, curveSegs, topShape === 'rectangle' ? 0.014 : 0);
      addPart(parts, 'top', rawExtrudedPoly(topPoly, underY, h, topEdge));

      // Apron under top
      const apronH = apron ? Math.min(0.068, underY * 0.24) : 0;
      if (apronH > 0.01) {
        const aw = w * 0.86;
        const ad = d * 0.82;
        const aPoly = shapeOutline2D(topShape, aw, ad, Math.max(12, Math.round(curveSegs * 0.75)), 0.008);
        addPart(parts, 'wood', rawExtrudedPoly(aPoly, underY - apronH, underY, 'square'));
      }

      // Base variants
      const effMin = Math.min(w, d);
      if (base === 'drum') {
        const r = clamp(effMin * 0.30, 0.12, 0.42);
        addPart(parts, 'wood', rawCyl(0, 0, 0, 0, underY, 0, r, r * 0.96, curveSegs, true, true));
      } else if (base === 'pedestal' || base === 'double-pedestal') {
        const xs = base === 'double-pedestal' && w > 1.1 ? [-w * 0.27, w * 0.27] : [0];
        const colR = clamp(effMin * 0.11, 0.045, 0.14);
        const footR = clamp(effMin * 0.30, 0.16, 0.36);
        for (const px of xs) {
          addPart(
            parts,
            'wood',
            rawLathe(
              px,
              0,
              0,
              [
                [footR, 0],
                [footR, 0.022],
                [footR * 0.55, 0.055],
                [colR * 1.15, 0.10],
                [colR * 0.88, underY * 0.55],
                [colR * 1.15, underY - 0.04],
                [colR * 1.7, underY],
              ],
              Math.max(12, Math.round(curveSegs * 0.8)),
              true,
              true,
            ),
          );
        }
        if (xs.length === 2) {
          addBox(parts, 'wood', xs[0], xs[1], 0.16, 0.21, -0.025, 0.025);
        }
      } else if (base === 'trestle') {
        const tx = Math.max(0.14, hw - Math.min(0.28, w * 0.18));
        const footZ = Math.max(0.16, hd * 0.82);
        for (const sgn of [-1, 1]) {
          const x = sgn * tx;
          // Floor shoe
          addBox(parts, 'wood', x - 0.045, x + 0.045, 0, 0.055, -footZ, footZ);
          // Central vertical post + top cleat
          addBox(parts, 'wood', x - 0.04, x + 0.04, 0.055, underY - 0.04, -0.05, 0.05);
          addBox(parts, 'wood', x - 0.045, x + 0.045, underY - 0.045, underY, -footZ * 0.9, footZ * 0.9);
        }
        // Central longitudinal stretcher beam
        addBox(parts, 'wood', -tx - 0.06, tx + 0.06, underY * 0.30, underY * 0.30 + 0.055, -0.028, 0.028);
      } else if (base === 'sled') {
        const r = 0.018;
        const sx = Math.max(0.12, hw - Math.min(0.18, w * 0.12));
        const sz = Math.max(0.10, hd - Math.min(0.12, d * 0.12));
        for (const sgn of [-1, 1]) {
          const lx = sgn * sx;
          addBox(parts, 'metal', lx - r, lx + r, 0, r * 2, -sz, sz);
          addBox(parts, 'metal', lx - r, lx + r, r * 2, underY - r * 2, -sz, -sz + r * 2);
          addBox(parts, 'metal', lx - r, lx + r, r * 2, underY - r * 2, sz - r * 2, sz);
          addBox(parts, 'metal', lx - r, lx + r, underY - r * 2, underY, -sz, sz);
        }
      } else {
        // four-leg or tapered-leg
        const isTap = base === 'tapered-leg';
        const insX = topShape === 'round' || topShape === 'oval' ? w * 0.24 : Math.min(0.11, w * 0.14);
        const insZ = topShape === 'round' || topShape === 'oval' ? d * 0.24 : Math.min(0.10, d * 0.14);
        const lx = Math.max(0.06, hw - insX);
        const lz = Math.max(0.06, hd - insZ);
        const rTop = clamp(effMin * 0.032, 0.016, 0.034);
        const rBot = isTap ? rTop * 0.56 : rTop * 0.92;
        const splay = isTap ? 0.035 : 0;
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            emitLeg(parts, 'wood', sx * lx, sz * lz, 0, underY, rTop, rBot, sx * splay, sz * splay, legSegs, isTap);
          }
        }
      }

      if (lowerShelf && base !== 'drum') {
        const sy = clamp(underY * 0.28, 0.08, 0.30);
        const shPoly = shapeOutline2D(topShape, w * 0.80, d * 0.76, Math.max(12, Math.round(curveSegs * 0.7)), 0.01);
        addPart(parts, 'wood', rawExtrudedPoly(shPoly, sy, sy + 0.022, 'square'));
      }

      const isLowTable = h <= 0.58;
      const defaultAsset = isLowTable
        ? Math.max(w, d) <= 0.72
          ? 'furniture/side-table'
          : 'furniture/coffee-table'
        : 'furniture/table';
      const cMargin = isLowTable ? 0.45 : 0.91;

      finishFurnitureGeom(this, parts, {
        piece: 'table',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : defaultAsset,
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [0, h, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          underTop: {position: [0, underY - apronH, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          northEdge: {position: [0, h, -hd], normal: [0, 0, -1], up: [0, 1, 0]},
          southEdge: {position: [0, h, hd], normal: [0, 0, 1], up: [0, 1, 0]},
          eastEdge: {position: [hw, h, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          westEdge: {position: [-hw, h, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
        },
        clearanceMargins: {front: cMargin, back: cMargin, left: cMargin, right: cMargin, top: 0.85},
        extra: {topShape, base, apron, lowerShelf},
      });
    }
  }

  // =========================================================================
  // 6. ChairGeometry (dining chairs + swivel/caster desk chairs)
  // =========================================================================
  class ChairGeometry extends BufferGeometryBase {
    constructor(options: ChairOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.ChairGeometry', opts, 'width depth height seatHeight base back arms seat detail maxTriangles assetId', {base: 'four-leg tapered-leg cantilever sled swivel caster-5star', back: 'crest spindle slat solid wishbone mesh', arms: 'none open closed t-arm', seat: 'upholstered wood molded', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const base = pick(
        opts.base,
        ['four-leg', 'tapered-leg', 'cantilever', 'sled', 'swivel', 'caster-5star'],
        'four-leg',
      );
      const isOffice = base === 'swivel' || base === 'caster-5star';
      const back = pick(
        opts.back,
        ['crest', 'spindle', 'slat', 'solid', 'wishbone', 'mesh'],
        isOffice ? 'mesh' : 'crest',
      );
      const arms = pick(opts.arms, ['none', 'open', 'closed', 't-arm'], isOffice ? 't-arm' : 'none');
      const seat = pick(opts.seat, ['upholstered', 'wood', 'molded'], 'upholstered');
      const w = num(opts.width, isOffice ? 0.54 : 0.48, 0.36, 0.72);
      const d = num(opts.depth, isOffice ? 0.54 : 0.52, 0.38, 0.72);
      const seatH = num(opts.seatHeight, 0.46, 0.38, 0.56);
      const h = num(opts.height, isOffice ? 0.90 : 0.82, seatH + 0.24, 1.18);
      const sc = segScale(detail, opts.maxTriangles, 540);
      const segs = Math.max(6, Math.round(10 * sc));

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const hd = d * 0.5;
      const seatT = seat === 'wood' ? 0.028 : 0.048;
      const seatY0 = seatH - seatT;
      const seatSlot = seat === 'wood' ? 'wood' : 'upholstery';
      const frameSlot = isOffice || base === 'cantilever' || base === 'sled' ? 'metal' : 'wood';

      // Base variants
      if (base === 'swivel') {
        addPart(parts, 'metal', rawCyl(0, 0, 0, 0, 0.020, 0, 0.24, 0.22, Math.max(12, segs * 2), true, true));
        addPart(parts, 'metal', rawCyl(0, 0.02, 0, 0, seatY0, 0, 0.024, 0.022, segs, false, true));
      } else if (base === 'caster-5star') {
        const hubY = 0.075;
        addPart(parts, 'metal', rawCyl(0, hubY, 0, 0, seatY0, 0, 0.026, 0.022, segs, true, true));
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * TAU;
          const tipX = Math.cos(a) * 0.29;
          const tipZ = Math.sin(a) * 0.29;
          addPart(parts, 'metal', rawTube([[0, hubY + 0.02, 0], [tipX, 0.055, tipZ]], 0.015, 6, true));
          // Dual caster wheel
          const wheel = rawCyl(0, -0.018, 0, 0, 0.018, 0, 0.025, 0.025, 8, true, true);
          xformBuf(wheel, tipX, 0.025, tipZ, 0, a, PI * 0.5);
          addPart(parts, 'metal', wheel);
        }
      } else if (base === 'cantilever') {
        const r = 0.012;
        for (const sgn of [-1, 1]) {
          const lx = sgn * (hw - 0.035);
          addPart(
            parts,
            'metal',
            rawTube(
              [
                [lx, r, -hd + 0.05],
                [lx, r, hd - 0.04],
                [lx, seatY0 - r, hd - 0.04],
                [lx, seatY0 - r, -hd + 0.05],
              ],
              r,
              segs,
              true,
            ),
          );
        }
        addPart(parts, 'metal', rawTube([[-hw + 0.035, r, -hd + 0.05], [hw - 0.035, r, -hd + 0.05]], r, segs, true));
      } else if (base === 'sled') {
        const r = 0.011;
        for (const sgn of [-1, 1]) {
          const lx = sgn * (hw - 0.035);
          addPart(
            parts,
            'metal',
            rawTube(
              [
                [lx, r, -hd + 0.04],
                [lx, r, hd - 0.04],
                [lx, seatY0, hd - 0.06],
                [lx, seatY0, -hd + 0.06],
                [lx, r, -hd + 0.04],
              ],
              r,
              segs,
              false,
            ),
          );
        }
      } else {
        // four-leg or tapered-leg with under-seat apron & side stretchers
        const isTap = base === 'tapered-leg';
        const lx = hw - 0.035;
        const lz = hd - 0.04;
        const splay = isTap ? 0.022 : 0.008;
        const rTop = 0.018;
        const rBot = isTap ? 0.011 : 0.015;
        for (const sx of [-1, 1]) {
          emitLeg(parts, 'wood', sx * lx, lz, 0, seatY0, rTop, rBot, sx * splay, splay, segs, isTap);
          emitLeg(parts, 'wood', sx * lx, -lz, 0, seatY0, rTop, rBot, sx * splay, -splay, segs, isTap);
          // Side stretcher rail
          addBox(parts, 'wood', sx * lx - 0.011, sx * lx + 0.011, seatY0 * 0.34, seatY0 * 0.34 + 0.022, -lz, lz);
        }
        // Under-seat apron frame
        addBox(parts, 'wood', -lx, lx, seatY0 - 0.04, seatY0, -lz, -lz + 0.022);
        addBox(parts, 'wood', -lx, lx, seatY0 - 0.04, seatY0, lz - 0.022, lz);
        addBox(parts, 'wood', -lx, -lx + 0.022, seatY0 - 0.04, seatY0, -lz, lz);
        addBox(parts, 'wood', lx - 0.022, lx, seatY0 - 0.04, seatY0, -lz, lz);
      }

      // Seat
      const seatPoly = shapeOutline2D('rectangle', w, d, 12, 0.035);
      addPart(parts, seatSlot, rawExtrudedPoly(seatPoly, seatY0, seatH, seat === 'wood' ? 'beveled' : 'bullnose'));

      // Backrest
      const backZ = -hd + 0.032;
      const stileX = hw - 0.032;
      const tiltZ = -0.045;
      if (back === 'solid') {
        const panel = rawBeveledBox(-hw + 0.02, hw - 0.02, 0, h - seatH, -0.022, 0.022, 0.016);
        xformBuf(panel, 0, seatH - 0.01, backZ, -0.10, 0, 0);
        addPart(parts, seatSlot, panel);
      } else if (back === 'mesh') {
        // Ergonomic perimeter frame + slightly inset breathable back panel + spine post
        addPart(parts, 'metal', rawTube([[0, seatY0, 0], [0, seatY0, backZ - 0.02], [0, seatH + (h - seatH) * 0.45, backZ - 0.03]], 0.016, segs, true));
        const bTop = h;
        const bBot = seatH + 0.08;
        addBox(parts, 'metal', -hw + 0.02, -hw + 0.055, bBot, bTop, backZ - 0.02, backZ + 0.015);
        addBox(parts, 'metal', hw - 0.055, hw - 0.02, bBot, bTop, backZ - 0.02, backZ + 0.015);
        addBox(parts, 'metal', -hw + 0.02, hw - 0.02, bTop - 0.035, bTop, backZ - 0.02, backZ + 0.015);
        addBox(parts, 'metal', -hw + 0.02, hw - 0.02, bBot, bBot + 0.035, backZ - 0.02, backZ + 0.015);
        addBox(parts, 'upholstery', -hw + 0.055, hw - 0.055, bBot + 0.035, bTop - 0.035, backZ - 0.010, backZ + 0.008);
      } else if (back === 'wishbone') {
        // Curved steam-bent horseshoe top rail connecting rear posts cleanly + central Y-splat
        const arcPts: Array<[number, number, number]> = [];
        const arcSegs = Math.max(12, Math.round(18 * sc));
        const ry = h - 0.04;
        const rx = stileX;
        const zCenter = 0.05;
        const rz = zCenter - backZ;
        for (let i = 0; i <= arcSegs; i++) {
          const a = (PI * i) / arcSegs;
          // At a=0 (+X front), a=PI/2 (0, backZ), a=PI (-X front)
          const px = Math.cos(a) * rx;
          const pz = zCenter - Math.sin(a) * rz;
          const py = ry - Math.pow(Math.cos(a), 2) * 0.055;
          arcPts.push([px, py, pz]);
        }
        addPart(parts, 'wood', rawTube(arcPts, 0.016, segs, true));
        // Rear posts rising straight into the horseshoe arc at a = PI/5 and 4*PI/5
        for (const aPost of [PI * 0.22, PI * 0.78]) {
          const px = Math.cos(aPost) * rx;
          const pz = zCenter - Math.sin(aPost) * rz;
          const py = ry - Math.pow(Math.cos(aPost), 2) * 0.055;
          addPart(parts, 'wood', rawTube([[px, seatY0, pz], [px, py, pz]], 0.014, segs, true));
        }
        // Central Y-back splat meeting the rear apex of the horseshoe rail
        const yForkY = seatH + (ry - seatH) * 0.48;
        addPart(parts, 'wood', rawTube([[0, seatH, backZ], [0, yForkY, backZ]], 0.016, segs, true));
        addPart(parts, 'wood', rawTube([[0, yForkY, backZ], [-0.085, ry - 0.005, zCenter - Math.sqrt(Math.max(0, 1 - (0.085 / rx) ** 2)) * rz]], 0.013, segs, true));
        addPart(parts, 'wood', rawTube([[0, yForkY, backZ], [0.085, ry - 0.005, zCenter - Math.sqrt(Math.max(0, 1 - (0.085 / rx) ** 2)) * rz]], 0.013, segs, true));
      } else {
        // 'crest', 'spindle', 'slat': dual rear stiles + upper crest rail
        // Pass top Z = backZ + tiltZ with splayZ = -tiltZ so bottom sits at backZ and top meets crest rail flush.
        for (const sgn of [-1, 1]) {
          emitLeg(parts, frameSlot, sgn * stileX, backZ + tiltZ, seatY0, h, 0.017, 0.017, 0, -tiltZ, segs, true);
        }
        // Sculpted curved crest rail
        const crestH = back === 'crest' ? 0.11 : 0.065;
        const crestPts: Array<[number, number, number]> = [];
        const cSegs = Math.max(6, Math.round(10 * sc));
        for (let i = 0; i <= cSegs; i++) {
          const t = i / cSegs;
          const x = -stileX + t * (stileX * 2);
          const bow = Math.sin(t * PI) * 0.045;
          crestPts.push([x, h - crestH * 0.5, backZ + tiltZ - bow]);
        }
        addPart(parts, frameSlot, rawTube(crestPts, crestH * 0.34, Math.max(6, Math.round(8 * sc)), true));

        if (back === 'spindle') {
          const nSpindles = clamp(Math.round(w / 0.068), 4, 9);
          for (let i = 0; i < nSpindles; i++) {
            const sx = -stileX + 0.05 + ((i + 0.5) / nSpindles) * (stileX * 2 - 0.10);
            addPart(parts, frameSlot, rawCyl(sx, seatH, backZ, sx, h - crestH * 0.5, backZ + tiltZ - 0.02, 0.008, 0.007, 6, false, false));
          }
        } else if (back === 'slat') {
          for (const frac of [0.35, 0.65]) {
            const sy = seatH + (h - seatH) * frac;
            const sz = backZ + tiltZ * frac;
            addBox(parts, frameSlot, -stileX, stileX, sy - 0.022, sy + 0.022, sz - 0.010, sz + 0.010);
          }
        }
      }

      // Arms
      const armH = seatH + 0.20;
      if (arms === 't-arm') {
        for (const sgn of [-1, 1]) {
          const ax = sgn * (hw + 0.02);
          addPart(parts, 'metal', rawTube([[sgn * (hw - 0.04), seatY0, 0], [ax, seatY0 + 0.02, 0], [ax, armH - 0.02, 0]], 0.013, 6, true));
          addBevel(parts, 'upholstery', ax - 0.032, ax + 0.032, armH - 0.024, armH, -0.14, 0.12, 0.008);
        }
      } else if (arms === 'open' || arms === 'closed') {
        for (const sgn of [-1, 1]) {
          const ax = sgn * (hw - 0.02);
          addBox(parts, frameSlot, ax - 0.018, ax + 0.018, armH - 0.028, armH, backZ, hd - 0.06);
          if (arms === 'closed') {
            addBox(parts, seatSlot, ax - 0.018, ax + 0.018, seatH, armH - 0.028, backZ + 0.02, hd - 0.08);
          } else {
            addBox(parts, frameSlot, ax - 0.014, ax + 0.014, seatH, armH - 0.028, hd - 0.10, hd - 0.07);
          }
        }
      }

      finishFurnitureGeom(this, parts, {
        piece: 'chair',
        assetId:
          typeof opts.assetId === 'string' && opts.assetId
            ? opts.assetId
            : isOffice
              ? 'furniture/desk-chair'
              : 'furniture/chair',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          seat: {position: [0, seatH, 0.02], normal: [0, 1, 0], up: [0, 0, 1]},
          back: {position: [0, h * 0.55, backZ], normal: [0, 0, -1], up: [0, 1, 0]},
        },
        clearanceMargins: {front: 0.45, back: 0.30, left: 0.10, right: 0.10, top: 0.90},
        extra: {base, back, arms, seat},
      });
    }
  }

  // =========================================================================
  // 7. DeskGeometry
  // =========================================================================
  class DeskGeometry extends BufferGeometryBase {
    constructor(options: DeskOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.DeskGeometry', opts, 'width depth height base topEdge drawers modestyPanel grommet returnSide returnLength detail maxTriangles assetId', {base: 'four-leg panel trestle sled pedestal-left pedestal-right pedestal-both standing', topEdge: _eEdge, returnSide: 'none left right', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const base = pick(
        opts.base,
        ['four-leg', 'panel', 'trestle', 'sled', 'pedestal-left', 'pedestal-right', 'pedestal-both', 'standing'],
        'panel',
      );
      const topEdge = pick(opts.topEdge, ['square', 'beveled', 'bullnose', 'chamfered'], 'beveled');
      const returnSide = pick(opts.returnSide, ['none', 'left', 'right'], 'none');
      const w = num(opts.width, 1.50, 0.80, 2.60);
      const d = num(opts.depth, 0.74, 0.48, 1.15);
      const h = num(opts.height, base === 'standing' ? 1.04 : 0.75, 0.64, 1.25);
      const drawers = intNum(opts.drawers, base.startsWith('pedestal') ? 3 : 0, 0, 3);
      const modestyPanel = opts.modestyPanel === true;
      const grommet = opts.grommet !== false;
      const sc = segScale(detail, opts.maxTriangles, 460);
      const segs = Math.max(6, Math.round(10 * sc));

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const hd = d * 0.5;
      const topT = 0.032;
      const underY = h - topT;

      // Desktop slab
      const topPoly = shapeOutline2D('rectangle', w, d, 10, 0.012);
      addPart(parts, 'top', rawExtrudedPoly(topPoly, underY, h, topEdge));

      // Cable grommet
      if (grommet) {
        addPart(parts, 'metal', rawCyl(hw - 0.18, h - 0.004, -hd + 0.12, hw - 0.18, h + 0.003, -hd + 0.12, 0.032, 0.032, segs, false, true));
      }

      // Base variants
      const emitPedestal = (px0: number, px1: number) => {
        addBox(parts, 'wood', px0, px1, 0.04, underY, -hd + 0.04, hd - 0.04);
        addBox(parts, 'wood', px0 + 0.02, px1 - 0.02, 0, 0.04, -hd + 0.06, hd - 0.06);
        const nD = Math.max(2, drawers || 3);
        const dh = (underY - 0.06) / nD;
        for (let i = 0; i < nD; i++) {
          const y0 = 0.05 + i * dh + 0.004;
          const y1 = 0.05 + (i + 1) * dh - 0.004;
          emitCaseFront(parts, px0 + 0.01, px1 - 0.01, y0, y1, hd - 0.04, 'slab', 'bar', false, 'left', segs);
        }
      };

      const pedW = clamp(w * 0.25, 0.34, 0.44);
      if (base === 'pedestal-left' || base === 'pedestal-both') {
        emitPedestal(-hw + 0.03, -hw + 0.03 + pedW);
      }
      if (base === 'pedestal-right' || base === 'pedestal-both') {
        emitPedestal(hw - 0.03 - pedW, hw - 0.03);
      }
      if (base === 'pedestal-left') {
        addBox(parts, 'wood', hw - 0.065, hw - 0.025, 0, underY, -hd + 0.04, hd - 0.04);
      } else if (base === 'pedestal-right') {
        addBox(parts, 'wood', -hw + 0.025, -hw + 0.065, 0, underY, -hd + 0.04, hd - 0.04);
      } else if (base === 'panel') {
        const pt = 0.042;
        addBox(parts, 'wood', -hw + 0.03, -hw + 0.03 + pt, 0, underY, -hd + 0.04, hd - 0.04);
        addBox(parts, 'wood', hw - 0.03 - pt, hw - 0.03, 0, underY, -hd + 0.04, hd - 0.04);
        // Rear upper stretcher rail
        addBox(parts, 'wood', -hw + 0.03 + pt, hw - 0.03 - pt, underY - 0.14, underY, -hd + 0.06, -hd + 0.09);
      } else if (base === 'standing') {
        for (const sgn of [-1, 1]) {
          const lx = sgn * (hw - 0.14);
          // T-foot blade + 2-stage telescoping column + top mounting bracket
          addBox(parts, 'metal', lx - 0.035, lx + 0.035, 0, 0.024, -hd + 0.05, hd - 0.05);
          addBox(parts, 'metal', lx - 0.038, lx + 0.038, 0.024, underY * 0.56, -0.045, 0.045);
          addBox(parts, 'metal', lx - 0.030, lx + 0.030, underY * 0.56, underY - 0.025, -0.035, 0.035);
          addBox(parts, 'metal', lx - 0.035, lx + 0.035, underY - 0.025, underY, -hd + 0.10, hd - 0.10);
        }
        addBox(parts, 'metal', -hw + 0.14, hw - 0.14, underY - 0.055, underY - 0.02, -0.03, 0.03);
      } else if (base === 'trestle') {
        for (const sgn of [-1, 1]) {
          const lx = sgn * (hw - 0.14);
          addBox(parts, 'wood', lx - 0.025, lx + 0.025, 0, 0.045, -hd + 0.05, hd - 0.05);
          addPart(parts, 'wood', rawTube([[lx, 0.03, -hd + 0.12], [lx, underY, -0.05]], 0.024, 6, true));
          addPart(parts, 'wood', rawTube([[lx, 0.03, hd - 0.12], [lx, underY, 0.05]], 0.024, 6, true));
          addBox(parts, 'wood', lx - 0.025, lx + 0.025, underY * 0.32, underY * 0.32 + 0.035, -hd + 0.16, hd - 0.16);
        }
      } else if (base === 'sled') {
        const r = 0.016;
        for (const sgn of [-1, 1]) {
          const lx = sgn * (hw - 0.06);
          addBox(parts, 'metal', lx - r, lx + r, 0, r * 2, -hd + 0.05, hd - 0.05);
          addBox(parts, 'metal', lx - r, lx + r, r * 2, underY, -hd + 0.05, -hd + 0.05 + r * 2);
          addBox(parts, 'metal', lx - r, lx + r, r * 2, underY, hd - 0.05 - r * 2, hd - 0.05);
        }
      } else if (base === 'four-leg') {
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            emitLeg(parts, 'metal', sx * (hw - 0.07), sz * (hd - 0.07), 0, underY, 0.020, 0.018, 0, 0, segs, true);
          }
        }
        addBox(parts, 'metal', -hw + 0.07, hw - 0.07, underY - 0.04, underY, -hd + 0.06, -hd + 0.08);
      }

      // Under-top pencil drawers (when not already using pedestal drawers)
      if (!base.startsWith('pedestal') && drawers > 0) {
        const dBoxH = 0.085;
        const spanW = w - 0.24;
        const dw = spanW / drawers;
        addBox(parts, 'wood', -spanW * 0.5, spanW * 0.5, underY - dBoxH, underY, -hd + 0.12, hd - 0.05);
        for (let i = 0; i < drawers; i++) {
          const dx0 = -spanW * 0.5 + i * dw + 0.005;
          const dx1 = dx0 + dw - 0.010;
          emitCaseFront(parts, dx0, dx1, underY - dBoxH + 0.005, underY - 0.005, hd - 0.05, 'recessed-pull', 'none', false, 'left', segs);
        }
      }

      if (modestyPanel) {
        const mx0 = base === 'pedestal-left' || base === 'pedestal-both' ? -hw + 0.03 + pedW : -hw + 0.07;
        const mx1 = base === 'pedestal-right' || base === 'pedestal-both' ? hw - 0.03 - pedW : hw - 0.07;
        addBox(parts, 'wood', mx0, mx1, underY - Math.min(0.42, underY * 0.58), underY, -hd + 0.06, -hd + 0.082);
      }

      // Optional L-return wing extending forward (+Z)
      if (returnSide !== 'none') {
        const retW = Math.min(0.60, d * 0.85);
        const retLen = num(opts.returnLength, 0.90, 0.55, 1.50);
        const rx0 = returnSide === 'left' ? -hw : hw - retW;
        const rx1 = rx0 + retW;
        addBox(parts, 'top', rx0, rx1, underY, h, hd, hd + retLen);
        addBox(parts, 'wood', rx0 + 0.03, rx1 - 0.03, 0, underY, hd + retLen - 0.06, hd + retLen - 0.02);
      }

      finishFurnitureGeom(this, parts, {
        piece: 'desk',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/desk',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [0, h, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          kneeCenter: {position: [0, underY - 0.02, 0.08], normal: [0, -1, 0], up: [0, 0, 1]},
          back: {position: [0, h * 0.5, -hd], normal: [0, 0, -1], up: [0, 1, 0]},
        },
        clearanceMargins: {front: 0.90, back: 0.05, left: 0.10, right: 0.10, top: 0.90},
        extra: {base, drawers, modestyPanel, returnSide},
      });
    }
  }

  // =========================================================================
  // 8. StoolGeometry (counter, bar, or low stool via height + base)
  // =========================================================================
  class StoolGeometry extends BufferGeometryBase {
    constructor(options: StoolOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.StoolGeometry', opts, 'height seatWidth seatDepth base seatShape back footrest cushion detail maxTriangles assetId', {base: 'pedestal four-leg tapered-leg sled', seatShape: 'round saddle square', back: 'none low mid', footrest: 'ring rail none', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const base = pick(opts.base, ['pedestal', 'four-leg', 'tapered-leg', 'sled'], 'pedestal');
      const seatShape = pick(opts.seatShape, ['round', 'saddle', 'square'], 'round');
      const back = pick(opts.back, ['none', 'low', 'mid'], 'low');
      const footrest = pick(opts.footrest, ['ring', 'rail', 'none'], 'ring');
      const seatH = num(opts.height, 0.66, 0.36, 0.90);
      const seatW = num(opts.seatWidth, seatShape === 'saddle' ? 0.44 : 0.38, 0.28, 0.54);
      const seatD = num(opts.seatDepth, seatShape === 'saddle' ? 0.34 : seatW, 0.26, 0.50);
      const cushion = opts.cushion !== false;
      const sc = segScale(detail, opts.maxTriangles, 420);
      const segs = Math.max(8, Math.round(16 * sc));

      const parts: TaggedPart[] = [];
      const hw = seatW * 0.5;
      const hd = seatD * 0.5;
      const seatT = cushion ? 0.058 : 0.034;
      const seatY0 = seatH - seatT;
      const footY = clamp(seatH - 0.42, 0.14, seatY0 - 0.12);

      // Base
      if (base === 'pedestal') {
        const baseR = clamp(Math.max(hw, hd) * 1.05, 0.18, 0.25);
        addPart(parts, 'metal', rawCyl(0, 0, 0, 0, 0.022, 0, baseR, baseR * 0.90, segs, true, true));
        addPart(parts, 'metal', rawCyl(0, 0.02, 0, 0, seatY0, 0, 0.028, 0.025, Math.max(8, Math.round(segs * 0.7)), false, true));
        if (footrest !== 'none' && seatH >= 0.52) {
          const ringR = Math.min(hw, hd) * 0.92;
          addPart(parts, 'metal', rawTorusRing(0, footY, 0, ringR, 0.011, segs, 6));
          for (const a of [0, PI * 0.5, PI, PI * 1.5]) {
            addPart(parts, 'metal', rawTube([[0, footY, 0], [Math.cos(a) * ringR, footY, Math.sin(a) * ringR]], 0.009, 6, false));
          }
        }
      } else if (base === 'sled') {
        const r = 0.010;
        for (const sgn of [-1, 1]) {
          const lx = sgn * (hw - 0.02);
          addPart(
            parts,
            'metal',
            rawTube(
              [
                [lx, r, -hd + 0.02],
                [lx, r, hd - 0.02],
                [lx, seatY0, hd - 0.04],
                [lx, seatY0, -hd + 0.04],
                [lx, r, -hd + 0.02],
              ],
              r,
              8,
              false,
            ),
          );
        }
        if (footrest !== 'none' && seatH >= 0.52) {
          addPart(parts, 'metal', rawTube([[-hw + 0.02, footY, hd - 0.025], [hw - 0.02, footY, hd - 0.025]], 0.010, 8, false));
        }
      } else {
        const isTap = base === 'tapered-leg';
        const splay = isTap ? 0.045 : 0.025;
        const ix = hw * 0.72;
        const iz = hd * 0.72;
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            emitLeg(parts, 'wood', sx * ix, sz * iz, 0, seatY0, 0.018, isTap ? 0.011 : 0.015, sx * splay, sz * splay, Math.max(6, Math.round(segs * 0.6)), isTap);
          }
        }
        if (footrest === 'ring' && seatH >= 0.52) {
          const frac = 1 - footY / seatY0;
          const ringR = Math.hypot(ix + splay * frac, iz + splay * frac) * 0.92;
          addPart(parts, 'metal', rawTorusRing(0, footY, 0, ringR, 0.010, segs, 6));
        } else if (footrest === 'rail' && seatH >= 0.52) {
          const frac = 1 - footY / seatY0;
          const fx = ix + splay * frac;
          const fz = iz + splay * frac;
          addBox(parts, 'wood', -fx, fx, footY - 0.012, footY + 0.012, fz - 0.012, fz + 0.012);
          addBox(parts, 'wood', -fx, fx, footY - 0.012, footY + 0.012, -fz - 0.012, -fz + 0.012);
          addBox(parts, 'wood', -fx - 0.012, -fx + 0.012, footY - 0.012, footY + 0.012, -fz, fz);
          addBox(parts, 'wood', fx - 0.012, fx + 0.012, footY - 0.012, footY + 0.012, -fz, fz);
        }
      }

      // Seat
      const seatSlot = cushion ? 'upholstery' : 'wood';
      if (seatShape === 'round') {
        const poly = shapeOutline2D('round', seatW, seatD, segs);
        addPart(parts, seatSlot, rawExtrudedPoly(poly, seatY0, seatH, 'bullnose'));
      } else if (seatShape === 'saddle') {
        // Ergonomic sculpted dip saddle: raised outer wings + recessed center
        addBevel(parts, seatSlot, -hw, hw, seatY0, seatH - 0.008, -hd, hd, 0.014);
        addBevel(parts, seatSlot, -hw, -hw + 0.08, seatH - 0.012, seatH + 0.014, -hd + 0.01, hd - 0.01, 0.012);
        addBevel(parts, seatSlot, hw - 0.08, hw, seatH - 0.012, seatH + 0.014, -hd + 0.01, hd - 0.01, 0.012);
      } else {
        const poly = shapeOutline2D('rectangle', seatW, seatD, 12, 0.025);
        addPart(parts, seatSlot, rawExtrudedPoly(poly, seatY0, seatH, 'bullnose'));
      }

      // Backrest lip
      if (back !== 'none') {
        const backH = back === 'mid' ? 0.24 : 0.12;
        const bArc: Array<[number, number, number]> = [];
        const bSegs = Math.max(6, Math.round(10 * sc));
        for (let i = 0; i <= bSegs; i++) {
          const a = PI * 0.22 + (PI * 0.56 * i) / bSegs;
          bArc.push([Math.cos(a) * hw * 0.92, seatH + backH * 0.65, -Math.sin(a) * hd * 0.96]);
        }
        addPart(parts, seatSlot, rawTube(bArc, backH * 0.34, 8, true));
        // Support post(s)
        for (const sgn of [-1, 1]) {
          addPart(parts, base === 'pedestal' || base === 'sled' ? 'metal' : 'wood', rawCyl(sgn * hw * 0.45, seatY0, -hd * 0.72, sgn * hw * 0.50, seatH + backH * 0.5, -hd * 0.86, 0.011, 0.010, 6, false, false));
        }
      }

      finishFurnitureGeom(this, parts, {
        piece: 'stool',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/stool',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          seat: {position: [0, seatH, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          footrest: {position: [0, footY, hd * 0.85], normal: [0, 1, 0], up: [0, 0, 1]},
        },
        clearanceMargins: {front: 0.40, back: 0.35, left: 0.12, right: 0.12, top: 0.90},
        extra: {height: seatH, base, seatShape, back, footrest},
      });
    }
  }

  // =========================================================================
  // 9. CredenzaGeometry
  // =========================================================================
  class CredenzaGeometry extends BufferGeometryBase {
    constructor(options: CredenzaOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.CredenzaGeometry', opts, 'width depth height bays layout base frontStyle hardware topEdge detail maxTriangles assetId', {layout: 'doors drawers doors-center-drawers doors-open-shelf', base: _eCBase, frontStyle: _eCFront, hardware: _eCHw, topEdge: _eEdge, detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const bays = intNum(opts.bays, 3, 2, MAX_BAYS);
      const layout = pick(
        opts.layout,
        ['doors', 'drawers', 'doors-center-drawers', 'doors-open-shelf'],
        'doors',
      );
      const base = pick(opts.base, ['legs', 'tapered-legs', 'sled', 'plinth', 'floating'], 'tapered-legs');
      const frontStyle = pick(
        opts.frontStyle,
        ['slab', 'shaker', 'fluted', 'slatted', 'glass', 'recessed-pull'],
        'fluted',
      );
      const hardware = pick(opts.hardware, ['none', 'knob', 'bar', 'edge', 'recessed'], 'bar');
      const topEdge = pick(opts.topEdge, ['square', 'beveled', 'bullnose', 'chamfered'], 'beveled');
      const w = num(opts.width, 1.80, 0.90, 3.20);
      const d = num(opts.depth, 0.46, 0.30, 0.68);
      const h = num(opts.height, 0.76, 0.45, 1.05);
      const sc = segScale(detail, opts.maxTriangles, 680);
      const segs = Math.max(6, Math.round(10 * sc));

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const hd = d * 0.5;
      const baseH = base === 'floating' ? 0.20 : base === 'plinth' ? 0.08 : 0.18;
      const topT = 0.026;
      const bodyY0 = baseH;
      const bodyY1 = h - topT;
      const sideT = 0.020;
      const frontRecessZ = hd - 0.018;

      emitCaseBase(parts, w, d, baseH, base, segs);

      // Carcass shell + interior vertical bay dividers + interior shelf
      addBox(parts, 'wood', -hw, -hw + sideT, bodyY0, bodyY1, -hd, frontRecessZ);
      addBox(parts, 'wood', hw - sideT, hw, bodyY0, bodyY1, -hd, frontRecessZ);
      addBox(parts, 'wood', -hw + sideT, hw - sideT, bodyY0, bodyY0 + sideT, -hd, frontRecessZ);
      addBox(parts, 'wood', -hw + sideT, hw - sideT, bodyY0 + sideT, bodyY1, -hd, -hd + sideT);

      const innerW = w - sideT * 2;
      const bayW = innerW / bays;
      const midY = (bodyY0 + bodyY1) * 0.5;
      for (let bi = 1; bi < bays; bi++) {
        const bx = -hw + sideT + bi * bayW;
        addBox(parts, 'wood', bx - 0.009, bx + 0.009, bodyY0 + sideT, bodyY1, -hd + sideT, frontRecessZ - 0.004);
      }
      addBox(parts, 'wood', -hw + sideT, hw - sideT, midY - 0.009, midY + 0.009, -hd + sideT, frontRecessZ - 0.018);

      // Top slab
      const topPoly = shapeOutline2D('rectangle', w + 0.014, d + 0.014, 10, 0.008);
      addPart(parts, 'top', rawExtrudedPoly(topPoly, bodyY1, h, topEdge));

      // Per-bay fronts
      const iy0 = bodyY0 + sideT + 0.003;
      const iy1 = bodyY1 - 0.004;
      const ih = iy1 - iy0;
      for (let bi = 0; bi < bays; bi++) {
        const bx0 = -hw + sideT + bi * bayW + 0.004;
        const bx1 = -hw + sideT + (bi + 1) * bayW - 0.004;
        const isCenter = bi > 0 && bi < bays - 1;
        if (layout === 'doors-open-shelf' && isCenter) {
          continue;
        }
        if (layout === 'drawers' || (layout === 'doors-center-drawers' && isCenter)) {
          const nD = 3;
          const dh = ih / nD;
          for (let di = 0; di < nD; di++) {
            emitCaseFront(
              parts,
              bx0,
              bx1,
              iy0 + di * dh + 0.003,
              iy0 + (di + 1) * dh - 0.003,
              frontRecessZ,
              frontStyle === 'glass' ? 'slab' : frontStyle,
              hardware,
              false,
              'left',
              segs,
            );
          }
        } else {
          const hinge: 'left' | 'right' = bi < bays * 0.5 ? 'left' : 'right';
          emitCaseFront(parts, bx0, bx1, iy0, iy1, frontRecessZ, frontStyle, hardware, true, hinge, segs);
        }
      }

      finishFurnitureGeom(this, parts, {
        piece: 'credenza',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/credenza',
        keepFloating: base === 'floating',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [0, h, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          back: {position: [0, h * 0.5, -hd], normal: [0, 0, -1], up: [0, 1, 0]},
          front: {position: [0, h * 0.5, hd], normal: [0, 0, 1], up: [0, 1, 0]},
        },
        clearanceMargins: {front: 0.65, back: 0.02, left: 0.05, right: 0.05, top: 0.90},
        extra: {bays, layout, base, frontStyle, hardware},
      });
    }
  }

  // =========================================================================
  // 10. RugGeometry
  // =========================================================================
  class RugGeometry extends BufferGeometryBase {
    constructor(options: RugOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.RugGeometry', opts, 'width depth thickness shape cornerRadius border borderWidth fringe detail maxTriangles assetId', {shape: 'rectangle round oval runner', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const shape = pick(opts.shape, ['rectangle', 'round', 'oval', 'runner'], 'rectangle');
      const w = num(opts.width, shape === 'runner' ? 2.60 : shape === 'round' ? 2.00 : 2.40, 0.50, 8.00);
      const d = num(opts.depth, shape === 'runner' ? 0.80 : shape === 'round' ? w : 1.70, 0.40, 8.00);
      const thickness = num(opts.thickness, 0.016, 0.005, 0.045);
      const cornerRadius = num(opts.cornerRadius, shape === 'rectangle' || shape === 'runner' ? 0.025 : 0, 0, Math.min(w, d) * 0.45);
      const border = opts.border !== false;
      const borderWidth = num(opts.borderWidth, Math.min(0.14, Math.min(w, d) * 0.12), 0.03, 0.45);
      const fringe = opts.fringe === true && (shape === 'rectangle' || shape === 'runner');
      const sc = segScale(detail, opts.maxTriangles, 180);
      const segs = Math.max(12, Math.round(28 * sc));

      const parts: TaggedPart[] = [];
      const outerPoly = shapeOutline2D(shape, w, d, segs, cornerRadius);
      if (border && w > borderWidth * 2.5 && d > borderWidth * 2.5) {
        addPart(parts, 'rug_border', rawExtrudedPoly(outerPoly, 0, thickness * 0.92, 'beveled'));
        const innerPoly = shapeOutline2D(
          shape,
          w - borderWidth * 2,
          d - borderWidth * 2,
          segs,
          Math.max(0, cornerRadius - borderWidth * 0.5),
        );
        addPart(parts, 'rug', rawExtrudedPoly(innerPoly, thickness * 0.45, thickness, 'beveled'));
      } else {
        addPart(parts, 'rug', rawExtrudedPoly(outerPoly, 0, thickness, 'beveled'));
      }

      if (fringe) {
        const hw = w * 0.5;
        const nTufts = clamp(Math.round((d / 0.055) * sc), 6, 32);
        const step = (d - 0.06) / nTufts;
        for (const sgn of [-1, 1]) {
          for (let i = 0; i < nTufts; i++) {
            const fz = -(d - 0.06) * 0.5 + (i + 0.5) * step;
            const fx0 = sgn < 0 ? -hw - 0.055 : hw;
            const fx1 = sgn < 0 ? -hw : hw + 0.055;
            addBox(parts, 'rug_border', fx0, fx1, 0, thickness * 0.35, fz - 0.006, fz + 0.006);
          }
        }
      }

      finishFurnitureGeom(this, parts, {
        piece: 'rug',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/rug',
        walkable: true,
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [0, thickness, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        },
        clearanceMargins: {front: 0, back: 0, left: 0, right: 0, top: 0},
        extra: {shape, border, fringe},
      });
    }
  }

  // =========================================================================
  // 11. LampGeometry (freestanding table, floor, arc, desk lamps)
  // =========================================================================
  function buildLampParts(
    opts: LampOptions,
    includeBulb: boolean,
  ): {
    parts: TaggedPart[];
    bulbPos: [number, number, number];
    shadePos: [number, number, number];
    mount: LampMount;
    shade: LampShadeStyle;
    base: LampBaseStyle;
    lit: boolean;
  } {
    const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
    const mount = pick(opts.mount, ['table', 'floor', 'arc', 'desk'], 'table');
    const shade = pick(
      opts.shade,
      ['drum', 'empire', 'dome', 'globe', 'lantern', 'cone', 'cylinder'],
      mount === 'arc' || mount === 'desk' ? 'dome' : mount === 'table' ? 'drum' : 'empire',
    );
    const base = pick(
      opts.base,
      ['ceramic-vase', 'column', 'tripod', 'weighted-disc', 'block'],
      mount === 'table' ? 'ceramic-vase' : 'weighted-disc',
    );
    const defH = mount === 'table' ? 0.56 : mount === 'desk' ? 0.48 : mount === 'arc' ? 2.05 : 1.62;
    const h = num(opts.height, defH, 0.24, 2.60);
    const defSR = mount === 'table' ? 0.16 : mount === 'desk' ? 0.095 : mount === 'arc' ? 0.18 : 0.22;
    const shadeR = Math.min(num(opts.shadeRadius, defSR, 0.055, 0.42), h * 0.45);
    const armReach = num(opts.armReach, mount === 'arc' ? 1.15 : mount === 'desk' ? 0.24 : 0, 0, 1.80);
    const lit = opts.lit !== false;
    const sc = segScale(detail, opts.maxTriangles, 480);
    const segs = Math.max(10, Math.round(20 * sc));

    const parts: TaggedPart[] = [];
    let sx = 0;
    let sy = h - shadeR * 0.9;
    let sz = 0;

    // Base & stem
    if (mount === 'arc') {
      const baseR = clamp(shadeR * 1.05, 0.14, 0.24);
      addPart(parts, 'ceramic', rawCyl(0, 0, 0, 0, 0.22, 0, baseR, baseR * 0.96, segs, true, true));
      // Parabolic cantilever arc curving toward +Z
      const arcPts: Array<[number, number, number]> = [];
      const nArc = Math.max(10, Math.round(16 * sc));
      for (let i = 0; i <= nArc; i++) {
        const t = i / nArc;
        const z = t * armReach;
        const y = 0.20 + Math.sin(t * PI * 0.72) * (h - 0.20) + (1 - Math.sin(t * PI * 0.72)) * t * (h * 0.72);
        arcPts.push([0, y, z]);
      }
      addPart(parts, 'metal', rawTube(arcPts, 0.013, 8, true));
      const tip = arcPts[arcPts.length - 1];
      sx = tip[0];
      sy = tip[1] - shadeR * 0.65;
      sz = tip[2];
    } else if (mount === 'desk') {
      const baseR = clamp(shadeR * 1.05, 0.08, 0.14);
      addPart(parts, 'metal', rawCyl(0, 0, 0, 0, 0.022, 0, baseR, baseR * 0.92, segs, true, true));
      const midY = h * 0.56;
      addPart(
        parts,
        'metal',
        rawTube(
          [
            [0, 0.02, -0.02],
            [0, midY, -0.08],
            [0, h - 0.02, armReach * 0.75],
            [0, h - 0.06, armReach],
          ],
          0.009,
          8,
          true,
        ),
      );
      sx = 0;
      sy = h - 0.11;
      sz = armReach;
    } else {
      const stemTopY = Math.max(0.10, h - shadeR * 1.15);
      if (base === 'ceramic-vase') {
        const vr = clamp(shadeR * 0.58, 0.055, 0.13);
        const vh = clamp(stemTopY * 0.85, 0.08, Math.min(0.42, stemTopY + 0.04));
        addPart(
          parts,
          'ceramic',
          rawLathe(
            0,
            0,
            0,
            [
              [vr * 0.68, 0],
              [vr * 0.98, vh * 0.26],
              [vr * 1.05, vh * 0.52],
              [vr * 0.72, vh * 0.80],
              [vr * 0.36, vh],
            ],
            segs,
            true,
            true,
          ),
        );
        addPart(parts, 'metal', rawCyl(0, vh, 0, 0, stemTopY + 0.06, 0, 0.010, 0.009, 8, true, true));
      } else if (base === 'tripod') {
        const legSpread = mount === 'floor' ? 0.28 : 0.12;
        const apexY = stemTopY * 0.94;
        for (let k = 0; k < 3; k++) {
          const a = (k / 3) * TAU + PI * 0.16;
          addPart(parts, 'wood', rawCyl(Math.cos(a) * legSpread, 0, Math.sin(a) * legSpread, Math.cos(a) * 0.02, apexY, Math.sin(a) * 0.02, 0.012, 0.016, 8, true, true));
        }
        addPart(parts, 'metal', rawCyl(0, apexY - 0.03, 0, 0, stemTopY + 0.06, 0, 0.022, 0.012, 8, true, true));
      } else if (base === 'block') {
        const bw = clamp(shadeR * 0.72, 0.06, 0.15);
        addBox(parts, 'wood', -bw, bw, 0, Math.min(stemTopY * 0.75, 0.30), -bw, bw);
        addPart(parts, 'metal', rawCyl(0, Math.min(stemTopY * 0.75, 0.30), 0, 0, stemTopY + 0.06, 0, 0.010, 0.009, 8, true, true));
      } else if (base === 'column') {
        const cr = clamp(shadeR * 0.42, 0.04, 0.10);
        addPart(parts, 'wood', rawCyl(0, 0, 0, 0, 0.03, 0, cr * 1.5, cr * 1.4, segs, true, true));
        addPart(parts, 'wood', rawCyl(0, 0.03, 0, 0, stemTopY, 0, cr * 0.85, cr * 0.75, segs, true, true));
        addPart(parts, 'metal', rawCyl(0, stemTopY, 0, 0, stemTopY + 0.06, 0, 0.010, 0.009, 8, true, true));
      } else {
        // weighted-disc
        const br = clamp(shadeR * 0.82, 0.09, 0.22);
        addPart(parts, 'metal', rawCyl(0, 0, 0, 0, 0.022, 0, br, br * 0.92, segs, true, true));
        addPart(parts, 'metal', rawCyl(0, 0.02, 0, 0, stemTopY + 0.06, 0, 0.013, 0.011, 8, true, true));
      }
      sy = stemTopY + shadeR * 0.35;
    }

    // Shade geometry (double-walled concentric shells with crisp rim creases so outer & inner faces render under FrontSide)
    const shadeH = shade === 'cylinder' ? shadeR * 2.1 : shade === 'lantern' ? shadeR * 1.85 : shadeR * 1.35;
    const shadeY0 = sy - shadeH * 0.45;
    const shadeSlot = shade === 'dome' || shade === 'cone' ? 'metal' : 'shade';
    const shadeT = clamp(shadeR * 0.03, 0.0025, 0.006);
    const addHollowLathe = (
      slot: FurnitureMaterialSlot,
      cx: number,
      cy: number,
      cz: number,
      outer: ReadonlyArray<readonly [number, number]>,
      innerUp: ReadonlyArray<readonly [number, number]>,
      closedTop: boolean,
    ) => {
      const innerDown = [...innerUp].reverse();
      addPart(parts, slot, rawLathe(cx, cy, cz, outer, segs, false, closedTop));
      addPart(parts, slot, rawLathe(cx, cy, cz, innerDown, segs, closedTop, false));
      // Bottom rim annulus (inner -> outer: dr > 0 -> -Y normal)
      addPart(parts, slot, rawLathe(cx, cy, cz, [innerUp[0], outer[0]], segs, false, false));
      // Top rim annulus when open-topped (outer -> inner: dr < 0 -> +Y normal)
      if (!closedTop) {
        addPart(
          parts,
          slot,
          rawLathe(cx, cy, cz, [outer[outer.length - 1], innerUp[innerUp.length - 1]], segs, false, false),
        );
      }
    };
    if (shade === 'globe') {
      const vSegs = Math.max(8, Math.round(12 * sc));
      const innerR = Math.max(0.004, shadeR - shadeT);
      const outer: Array<[number, number]> = [];
      const inner: Array<[number, number]> = [];
      for (let i = 0; i <= vSegs; i++) {
        const a = -PI * 0.42 + (PI * 0.90 * i) / vSegs;
        outer.push([Math.max(0.004, Math.cos(a) * shadeR), Math.sin(a) * shadeR]);
        inner.push([Math.max(0.002, Math.cos(a) * innerR), Math.sin(a) * innerR]);
      }
      addHollowLathe('shade', sx, sy, sz, outer, inner, true);
    } else if (shade === 'lantern') {
      // Ribbed Akari washi lantern silhouette
      const outer: Array<[number, number]> = [];
      const inner: Array<[number, number]> = [];
      const vSegs = Math.max(10, Math.round(14 * sc));
      for (let i = 0; i <= vSegs; i++) {
        const t = i / vSegs;
        const env = Math.sin(t * PI);
        const rib = 1 + 0.04 * Math.sin(t * PI * 8);
        const r = Math.max(shadeR * 0.28, shadeR * (0.35 + 0.65 * env) * rib);
        const y = (t - 0.5) * shadeH;
        outer.push([r, y]);
        inner.push([Math.max(0.002, r - shadeT), y]);
      }
      addHollowLathe('shade', sx, sy, sz, outer, inner, false);
    } else if (shade === 'dome') {
      const vSegs = Math.max(6, Math.round(10 * sc));
      const domeH = shadeR * 0.82;
      const innerR = Math.max(0.004, shadeR - shadeT);
      const innerH = Math.max(0.004, domeH - shadeT);
      const outer: Array<[number, number]> = [];
      const inner: Array<[number, number]> = [];
      for (let i = 0; i <= vSegs; i++) {
        const a = (PI * 0.5 * i) / vSegs;
        outer.push([Math.max(0.008, Math.cos(a) * shadeR), Math.sin(a) * domeH]);
        inner.push([Math.max(0.002, Math.cos(a) * innerR), Math.sin(a) * innerH]);
      }
      addHollowLathe(shadeSlot, sx, sy - shadeR * 0.2, sz, outer, inner, true);
    } else if (shade === 'cone') {
      const coneH = shadeH * 0.85;
      const rTop = shadeR * 0.22;
      addHollowLathe(
        shadeSlot,
        sx,
        shadeY0,
        sz,
        [[shadeR, 0], [rTop, coneH]],
        [[Math.max(0.002, shadeR - shadeT), 0], [Math.max(0.002, rTop - shadeT), Math.max(0.002, coneH - shadeT)]],
        true,
      );
    } else if (shade === 'empire') {
      addHollowLathe(
        'shade',
        sx,
        shadeY0,
        sz,
        [[shadeR, 0], [shadeR * 0.62, shadeH]],
        [[Math.max(0.002, shadeR - shadeT), 0], [Math.max(0.002, shadeR * 0.62 - shadeT), shadeH]],
        false,
      );
    } else {
      // drum or cylinder
      addHollowLathe(
        'shade',
        sx,
        shadeY0,
        sz,
        [[shadeR, 0], [shadeR * 0.98, shadeH]],
        [[Math.max(0.002, shadeR - shadeT), 0], [Math.max(0.002, shadeR * 0.98 - shadeT), shadeH]],
        false,
      );
    }

    const bulbPos: [number, number, number] = [sx, sy - 0.01, sz];
    if (includeBulb && lit) {
      const bR = Math.min(0.032, shadeR * 0.28);
      const bProf: Array<[number, number]> = [
        [bR * 0.35, -bR],
        [bR, -bR * 0.2],
        [bR * 0.95, bR * 0.45],
        [bR * 0.15, bR],
      ];
      addPart(parts, 'emissive', rawLathe(bulbPos[0], bulbPos[1], bulbPos[2], bProf, 10, true, true));
    }

    return {parts, bulbPos, shadePos: [sx, sy, sz], mount, shade, base, lit};
  }

  class LampGeometry extends BufferGeometryBase {
    constructor(options: LampOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.LampGeometry', opts, 'mount height shadeRadius shade base armReach lit detail maxTriangles assetId', {mount: 'table floor arc desk', shade: 'drum empire dome globe lantern cone cylinder', base: 'ceramic-vase column tripod weighted-disc block', detail: _eDet}, this);
      const built = buildLampParts(opts, true);
      finishFurnitureGeom(this, built.parts, {
        piece: 'lamp',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/lamp',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          bulb: {position: built.bulbPos, normal: [0, -1, 0], up: [0, 0, 1]},
          shadeCenter: {position: built.shadePos, normal: [0, 1, 0], up: [0, 0, 1]},
        },
        clearanceMargins: {front: 0.10, back: 0.10, left: 0.10, right: 0.10, top: 0.20},
        extra: {mount: built.mount, shade: built.shade, base: built.base, lit: built.lit},
      });
    }
  }

  // =========================================================================
  // 12. PlanterGeometry (CONTAINER ONLY — zero foliage code!)
  // =========================================================================
  class PlanterGeometry extends BufferGeometryBase {
    constructor(options: PlanterOptions = {}) {
      super();
      const opts = options && typeof options === 'object' ? options : {};
      vOpt('THREE.Furniture.PlanterGeometry', opts, 'diameter width depth height shape stand saucer soil wallThickness detail maxTriangles assetId', {shape: 'cylinder tapered bowl cube trough fluted', stand: 'none wood-cross metal-ring legs', detail: _eDet}, this);
      const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
      const shape = pick(opts.shape, ['cylinder', 'tapered', 'bowl', 'cube', 'trough', 'fluted'], 'cylinder');
      const stand = pick(opts.stand, ['none', 'wood-cross', 'metal-ring', 'legs'], 'none');
      const isRect = shape === 'cube' || shape === 'trough';
      const diam = num(opts.diameter, 0.38, 0.14, 1.40);
      const w = num(opts.width, shape === 'trough' ? Math.max(0.80, diam * 2.2) : diam, 0.14, 2.40);
      const d = num(opts.depth, diam, 0.14, 1.40);
      const h = num(opts.height, shape === 'bowl' ? diam * 0.58 : shape === 'trough' ? 0.42 : 0.42, 0.14, 1.20);
      const saucer = opts.saucer === true && stand === 'none';
      const soil = opts.soil !== false;
      const wallT = num(opts.wallThickness, Math.min(0.024, Math.min(w, d) * 0.08), 0.008, 0.05);
      const sc = segScale(detail, opts.maxTriangles, 440);
      const segs = Math.max(12, Math.round(24 * sc));

      const parts: TaggedPart[] = [];
      const standLift = stand === 'none' ? (saucer ? 0.018 : 0) : clamp(h * 0.32, 0.10, 0.28);
      const potY0 = standLift;
      const potY1 = standLift + h;
      const soilY = potY1 - Math.min(0.045, h * 0.14);

      // Optional saucer
      if (saucer) {
        if (isRect) {
          addBox(parts, 'ceramic', -w * 0.5 - 0.025, w * 0.5 + 0.025, 0, 0.026, -d * 0.5 - 0.025, d * 0.5 + 0.025);
        } else {
          const sr = diam * 0.5 + 0.028;
          addPart(parts, 'ceramic', rawLathe(0, 0, 0, [[sr * 0.88, 0], [sr, 0.028], [sr - 0.012, 0.028], [sr * 0.84, 0.012]], segs, true, true));
        }
      }

      // Optional stand
      if (stand !== 'none') {
        const rxOut = w * 0.5 + 0.018;
        const rzOut = d * 0.5 + 0.018;
        const rOut = Math.max(rxOut, rzOut);
        if (stand === 'wood-cross') {
          const postH = potY0 + h * 0.52;
          if (isRect) {
            for (const sx of [-1, 1]) {
              for (const sz of [-1, 1]) {
                addPart(parts, 'wood', rawCyl(sx * rxOut, 0, sz * rzOut, sx * rxOut, postH, sz * rzOut, 0.014, 0.014, 8, true, true));
              }
            }
            addBox(parts, 'wood', -rxOut, rxOut, potY0 - 0.022, potY0 + 0.006, -rzOut, -rzOut + 0.028);
            addBox(parts, 'wood', -rxOut, rxOut, potY0 - 0.022, potY0 + 0.006, rzOut - 0.028, rzOut);
            addBox(parts, 'wood', -rxOut, -rxOut + 0.028, potY0 - 0.022, potY0 + 0.006, -rzOut, rzOut);
            addBox(parts, 'wood', rxOut - 0.028, rxOut, potY0 - 0.022, potY0 + 0.006, -rzOut, rzOut);
          } else {
            for (const a of [0, PI * 0.5, PI, PI * 1.5]) {
              const px = Math.cos(a) * rOut;
              const pz = Math.sin(a) * rOut;
              addPart(parts, 'wood', rawCyl(px, 0, pz, px, postH, pz, 0.014, 0.014, 8, true, true));
            }
            addBox(parts, 'wood', -rOut, rOut, potY0 - 0.022, potY0 + 0.006, -0.016, 0.016);
            addBox(parts, 'wood', -0.016, 0.016, potY0 - 0.022, potY0 + 0.006, -rOut, rOut);
          }
        } else if (stand === 'metal-ring') {
          const ringY = potY0 + h * 0.36;
          if (isRect) {
            const tr = 0.010;
            addBox(parts, 'metal', -rxOut, rxOut, ringY - tr, ringY + tr, -rzOut - tr, -rzOut + tr);
            addBox(parts, 'metal', -rxOut, rxOut, ringY - tr, ringY + tr, rzOut - tr, rzOut + tr);
            addBox(parts, 'metal', -rxOut - tr, -rxOut + tr, ringY - tr, ringY + tr, -rzOut, rzOut);
            addBox(parts, 'metal', rxOut - tr, rxOut + tr, ringY - tr, ringY + tr, -rzOut, rzOut);
            for (const sx of [-1, 1]) {
              for (const sz of [-1, 1]) {
                addPart(parts, 'metal', rawCyl(sx * rxOut * 1.04, 0, sz * rzOut * 1.04, sx * rxOut, ringY, sz * rzOut, 0.009, 0.009, 6, true, true));
              }
            }
          } else {
            addPart(parts, 'metal', rawTorusRing(0, ringY, 0, rOut, 0.010, segs, 6));
            for (let k = 0; k < 3; k++) {
              const a = (k / 3) * TAU;
              const px = Math.cos(a) * rOut;
              const pz = Math.sin(a) * rOut;
              addPart(parts, 'metal', rawCyl(px * 1.08, 0, pz * 1.08, px, ringY, pz, 0.009, 0.009, 6, true, true));
            }
          }
        } else {
          // 'legs'
          const ix = isRect ? w * 0.36 : diam * 0.32;
          const iz = isRect ? d * 0.36 : diam * 0.32;
          for (const sx of [-1, 1]) {
            for (const sz of [-1, 1]) {
              emitLeg(parts, 'wood', sx * ix, sz * iz, 0, potY0 + 0.02, 0.018, 0.012, sx * 0.018, sz * 0.018, 8, true);
            }
          }
        }
      }

      // Pot container (hollow rim down to soil level)
      if (isRect) {
        const hw = w * 0.5;
        const hd = d * 0.5;
        // Solid lower floor up to soilY
        addBox(parts, 'ceramic', -hw, hw, potY0, soilY, -hd, hd);
        // 4 hollow upper rim walls
        addBox(parts, 'ceramic', -hw, hw, soilY, potY1, -hd, -hd + wallT);
        addBox(parts, 'ceramic', -hw, hw, soilY, potY1, hd - wallT, hd);
        addBox(parts, 'ceramic', -hw, -hw + wallT, soilY, potY1, -hd + wallT, hd - wallT);
        addBox(parts, 'ceramic', hw - wallT, hw, soilY, potY1, -hd + wallT, hd - wallT);
        if (soil) {
          addBox(parts, 'soil', -hw + wallT, hw - wallT, soilY - 0.01, soilY + 0.004, -hd + wallT, hd - wallT);
        }
      } else {
        const rTop = diam * 0.5;
        const rBot = shape === 'tapered' ? rTop * 0.68 : shape === 'bowl' ? rTop * 0.52 : rTop * 0.94;
        const rIn = Math.max(0.03, rTop - wallT);
        const prof: Array<[number, number]> =
          shape === 'bowl'
            ? [
                [rBot, 0],
                [rTop * 0.92, h * 0.35],
                [rTop * 1.04, h * 0.72],
                [rTop, h],
                [rIn, h],
                [rIn * 0.96, soilY - potY0],
              ]
            : [
                [rBot, 0],
                [rTop, h - 0.018],
                [rTop + 0.008, h - 0.012],
                [rTop + 0.006, h],
                [rIn, h],
                [rIn, soilY - potY0],
              ];
        addPart(parts, 'ceramic', rawLathe(0, potY0, 0, prof, segs, true, true));
        if (shape === 'fluted') {
          const nFlutes = clamp(Math.round(segs * 0.8), 10, 24);
          for (let i = 0; i < nFlutes; i++) {
            const a = (i / nFlutes) * TAU;
            const fx = Math.cos(a) * (rTop - 0.002);
            const fz = Math.sin(a) * (rTop - 0.002);
            addPart(parts, 'ceramic', rawCyl(fx * (rBot / rTop), potY0 + 0.01, fz * (rBot / rTop), fx, potY1 - 0.016, fz, 0.010, 0.011, 6, true, true));
          }
        }
        if (soil) {
          addPart(parts, 'soil', rawCyl(0, soilY - 0.015, 0, 0, soilY + 0.004, 0, rIn * 0.99, rIn * 0.99, segs, true, true));
        }
      }

      finishFurnitureGeom(this, parts, {
        piece: 'planter',
        assetId: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/planter',
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          plantMount: {position: [0, soilY, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          rim: {position: [0, potY1, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        },
        clearanceMargins: {front: 0.12, back: 0.12, left: 0.12, right: 0.12, top: 0.80},
        extra: {shape, stand, saucer, soil, openingRadius: r6(Math.min(w, d) * 0.5 - wallT)},
      });
    }
  }

  // =========================================================================
  // Composed, Instanced & Interactive Helpers
  // =========================================================================
  let groupSeq = 0;

  /**
   * Creates a complete dining set: 1 `TableGeometry` mesh + `chairCount` chairs
   * rendered via a single `THREE.InstancedMesh` (keeping draw calls & mesh count
   * minimal), grounded at `y = 0` with combined `userData.clearance`.
   */
  function createDiningSet(
    options: DiningSetOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    const InstancedMesh = threeNs.InstancedMesh;
    const Matrix4 = threeNs.Matrix4;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Furniture.createDiningSet needs THREE.Group and THREE.Mesh');
    }
    const opts = options && typeof options === 'object' ? options : {};
    return vGrp('THREE.Furniture.createDiningSet', opts, 'name table chair chairCount tuck detail', {detail: _eDet}, () => {
    const name =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `DiningSet${++groupSeq}`;
    const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
    const tableOpts: TableOptions = {detail, ...(opts.table || {})};
    const chairOpts: ChairOptions = {detail, ...(opts.chair || {})};
    const tuck = num(opts.tuck, 0.45, 0, 1);

    const root = new Group();
    root.name = name;

    const tableGeo = new TableGeometry(tableOpts);
    const tableMat = resolveGroupMat(tableGeo, materialSpec);
    const tableMesh = new Mesh(tableGeo, tableMat);
    tableMesh.name = `${name}_table`;
    tableMesh.castShadow = true;
    tableMesh.receiveShadow = true;
    root.add(tableMesh);

    const tMeta = tableGeo.userData.furniture;
    const tw = tMeta.width as number;
    const td = tMeta.depth as number;
    const th = tMeta.height as number;
    const topShape = (tableOpts.topShape ?? 'rectangle') as TableTopShape;
    const defChairs = topShape === 'round' ? 4 : tw >= 2.2 ? 8 : tw >= 1.5 ? 6 : 4;
    const chairCount = intNum(opts.chairCount, defChairs, 0, MAX_CHAIRS);

    const chairGeo = new ChairGeometry(chairOpts);
    const cMeta = chairGeo.userData.furniture;
    const cWidth = cMeta.width as number;
    const cDepth = cMeta.depth as number;
    // Compute full under-table tuck (`tuck = 1.0`) from the chair's front-most
    // geometry intersecting the tabletop/apron collision band (scanning triangle
    // edges so tall single-segment backrest/armrest boxes & cylinders are never
    // missed), plus 4 cm clearance and table-base / neighbor non-overlap guards.
    const underTopY =
      (tableGeo.userData?.frames?.underTop?.position?.[1] as number | undefined) ??
      (th - 0.04);
    const posArr = chairGeo.attributes?.position?.array as ArrayLike<number> | undefined;
    const idxArr = chairGeo.index?.array as ArrayLike<number> | undefined;
    let blockingZ = -Infinity;
    if (posArr && posArr.length >= 3) {
      const bandMinY = underTopY - 0.015;
      const bandMaxY = th + 0.025;
      const testEdge = (ia: number, ib: number) => {
        const a3 = ia * 3;
        const b3 = ib * 3;
        const ya = posArr[a3 + 1];
        const yb = posArr[b3 + 1];
        const za = posArr[a3 + 2];
        const zb = posArr[b3 + 2];
        if (ya >= bandMinY && ya <= bandMaxY && za > blockingZ) blockingZ = za;
        if (yb >= bandMinY && yb <= bandMaxY && zb > blockingZ) blockingZ = zb;
        const dy = yb - ya;
        if (Math.abs(dy) > 1e-6) {
          if ((ya < bandMinY && yb > bandMinY) || (yb < bandMinY && ya > bandMinY)) {
            const zc = za + ((bandMinY - ya) / dy) * (zb - za);
            if (zc > blockingZ) blockingZ = zc;
          }
          if ((ya < bandMaxY && yb > bandMaxY) || (yb < bandMaxY && ya > bandMaxY)) {
            const zc = za + ((bandMaxY - ya) / dy) * (zb - za);
            if (zc > blockingZ) blockingZ = zc;
          }
        }
      };
      if (idxArr && idxArr.length >= 3) {
        for (let i = 0; i + 2 < idxArr.length; i += 3) {
          const i0 = idxArr[i];
          const i1 = idxArr[i + 1];
          const i2 = idxArr[i + 2];
          testEdge(i0, i1);
          testEdge(i1, i2);
          testEdge(i2, i0);
        }
      } else {
        const vCount = Math.floor(posArr.length / 3);
        for (let i = 0; i + 2 < vCount; i += 3) {
          testEdge(i, i + 1);
          testEdge(i + 1, i + 2);
          testEdge(i + 2, i);
        }
      }
    } else {
      blockingZ = -cDepth * 0.5 + 0.06;
    }
    if (!Number.isFinite(blockingZ)) {
      // Chair fits completely below the apron (e.g. low backrest/stool).
      blockingZ = -cDepth * 0.5;
    }
    const maxOffset = cDepth * 0.5 + 0.24;
    const chairBlockOffset = blockingZ + 0.04;
    const effMin = Math.min(tw, td);
    const tBase = tMeta.base as string | undefined;
    const hasLowerShelf = Boolean(tMeta.lowerShelf) && tBase !== 'drum';
    const footR =
      tBase === 'drum'
        ? clamp(effMin * 0.30, 0.12, 0.42)
        : tBase === 'pedestal' || tBase === 'double-pedestal'
          ? clamp(effMin * 0.30, 0.16, 0.36)
          : 0.0;

    // Compute per-chair world placements [x, z, yaw] (chair faces +Z toward table center)
    const placements: Array<[number, number, number]> = [];
    if (chairCount > 0) {
      if (topShape === 'round' || topShape === 'oval') {
        // Guard against central drum / pedestal foot plinth / lowerShelf and opposite chairs.
        let minRadialOffset = Math.max(chairBlockOffset, (cDepth - effMin) * 0.5 + 0.02);
        if (footR > 0) {
          minRadialOffset = Math.max(minRadialOffset, footR + cDepth * 0.5 + 0.03 - effMin * 0.5);
        }
        if (hasLowerShelf) {
          // Lower shelf spans w*0.80 x d*0.76 -> keep chair front legs cleanly outside shelf.
          minRadialOffset = Math.max(
            minRadialOffset,
            Math.max(tw * 0.40 - tw * 0.5, td * 0.38 - td * 0.5) + cDepth * 0.5 + 0.03,
          );
        }
        // Exact ellipse adjacent-chair non-overlap check (works for both circles & elongated ovals).
        if (chairCount >= 3) {
          const minPairDist = cWidth + 0.04;
          const pairMinDistAt = (off: number): number => {
            const rx = tw * 0.5 + off;
            const rz = td * 0.5 + off;
            let best = Infinity;
            for (let i = 0; i < chairCount; i++) {
              const a0 = (i / chairCount) * TAU;
              const a1 = (((i + 1) % chairCount) / chairCount) * TAU;
              const d = Math.hypot(
                (Math.cos(a1) - Math.cos(a0)) * rx,
                (Math.sin(a1) - Math.sin(a0)) * rz,
              );
              if (d < best) best = d;
            }
            return best;
          };
          if (pairMinDistAt(minRadialOffset) < minPairDist) {
            let lo = minRadialOffset;
            let hi = Math.max(maxOffset, minRadialOffset + cWidth * chairCount * 0.25);
            for (let it = 0; it < 14; it++) {
              const mid = (lo + hi) * 0.5;
              if (pairMinDistAt(mid) < minPairDist) lo = mid;
              else hi = mid;
            }
            minRadialOffset = hi;
          }
        }
        const minOffset = Math.min(maxOffset, minRadialOffset);
        const offset = maxOffset + (minOffset - maxOffset) * tuck;
        const rx = tw * 0.5 + offset;
        const rz = td * 0.5 + offset;
        for (let i = 0; i < chairCount; i++) {
          const a = (i / chairCount) * TAU;
          const x = Math.cos(a) * rx;
          const z = Math.sin(a) * rz;
          const yaw = Math.atan2(-x, -z);
          placements.push([x, z, yaw]);
        }
      } else {
        // Rectangular / racetrack: place end chairs when count >= 6 or count === 2, rest along ±Z sides
        const useEnds = chairCount === 2 || chairCount >= 6;
        const endCount = useEnds ? 2 : 0;
        const sideTotal = chairCount - endCount;
        const northN = Math.ceil(sideTotal / 2);
        const southN = Math.floor(sideTotal / 2);
        const maxSideN = Math.max(northN, southN);

        let sideMinOff = Math.max(chairBlockOffset, (cDepth - td) * 0.5 + 0.02);
        let endMinOff = Math.max(chairBlockOffset, (cDepth - tw) * 0.5 + 0.02);
        if (hasLowerShelf) {
          sideMinOff = Math.max(sideMinOff, td * 0.38 + cDepth * 0.5 + 0.03 - td * 0.5);
          endMinOff = Math.max(endMinOff, tw * 0.40 + cDepth * 0.5 + 0.03 - tw * 0.5);
        }
        if (tBase === 'drum' || tBase === 'pedestal') {
          sideMinOff = Math.max(sideMinOff, footR + cDepth * 0.5 + 0.03 - td * 0.5);
          endMinOff = Math.max(endMinOff, footR + cDepth * 0.5 + 0.03 - tw * 0.5);
        } else if (tBase === 'double-pedestal') {
          const pedX = tw > 1.1 ? tw * 0.27 : 0;
          sideMinOff = Math.max(sideMinOff, footR + cDepth * 0.5 + 0.03 - td * 0.5);
          endMinOff = Math.max(endMinOff, pedX + footR + cDepth * 0.5 + 0.03 - tw * 0.5);
        } else if (tBase === 'trestle') {
          const legX = tw * 0.5 - Math.min(0.28, tw * 0.18);
          sideMinOff = Math.max(sideMinOff, 0.05 + cDepth * 0.5 + 0.03 - td * 0.5);
          endMinOff = Math.max(endMinOff, legX + 0.04 + cDepth * 0.5 + 0.03 - tw * 0.5);
        } else if (tBase === 'sled') {
          const legX = tw * 0.5 - Math.min(0.18, tw * 0.12);
          endMinOff = Math.max(endMinOff, legX + 0.03 + cDepth * 0.5 + 0.03 - tw * 0.5);
        }

        const sideOffset = maxOffset + (Math.min(maxOffset, sideMinOff) - maxOffset) * tuck;
        let endOffset = maxOffset + (Math.min(maxOffset, endMinOff) - maxOffset) * tuck;
        let sideSpan = Math.max(0.4, tw - 0.28);

        // Guard corner side chairs vs end chairs against interpenetration when both are tucked.
        if (useEnds && maxSideN > 0) {
          const sideFrontZ = td * 0.5 + sideOffset - cDepth * 0.5;
          if (sideFrontZ < cWidth * 0.5 + 0.03) {
            const outerFrac = maxSideN === 1 ? 0 : (maxSideN - 1) / (2 * maxSideN);
            const endFrontX = tw * 0.5 + endOffset - cDepth * 0.5;
            const availOuterX = endFrontX - cWidth * 0.5 - 0.03;
            const curOuterX = outerFrac * sideSpan;
            if (curOuterX > availOuterX) {
              const minSpanForNeighbors = maxSideN > 1 ? maxSideN * (cWidth + 0.04) : 0;
              const targetSpan = outerFrac > 0 ? availOuterX / outerFrac : 0;
              if (targetSpan >= minSpanForNeighbors) {
                sideSpan = Math.max(0.2, targetSpan);
              } else {
                sideSpan = Math.max(0.2, Math.min(sideSpan, minSpanForNeighbors));
                const finalOuterX = outerFrac * sideSpan;
                const reqEndFrontX = finalOuterX + cWidth * 0.5 + 0.03;
                endOffset = Math.max(endOffset, reqEndFrontX + cDepth * 0.5 - tw * 0.5);
              }
            }
          }
        }

        for (let i = 0; i < northN; i++) {
          const x = northN === 1 ? 0 : -sideSpan * 0.5 + ((i + 0.5) / northN) * sideSpan;
          placements.push([x, -(td * 0.5 + sideOffset), 0]); // faces +Z
        }
        for (let i = 0; i < southN; i++) {
          const x = southN === 1 ? 0 : -sideSpan * 0.5 + ((i + 0.5) / southN) * sideSpan;
          placements.push([x, td * 0.5 + sideOffset, PI]); // faces -Z
        }
        if (useEnds) {
          placements.push([-(tw * 0.5 + endOffset), 0, PI * 0.5]); // faces +X
          placements.push([tw * 0.5 + endOffset, 0, -PI * 0.5]); // faces -X
        }
      }
    }

    if (placements.length > 0) {
      const chairMat = resolveGroupMat(chairGeo, materialSpec);
      if (typeof InstancedMesh === 'function' && typeof Matrix4 === 'function') {
        const inst = new InstancedMesh(chairGeo, chairMat, placements.length);
        inst.name = `${name}_chairs`;
        inst.castShadow = true;
        inst.receiveShadow = true;
        const m = new Matrix4();
        for (let i = 0; i < placements.length; i++) {
          const [px, pz, yaw] = placements[i];
          const cy = Math.cos(yaw);
          const sy = Math.sin(yaw);
          m.set(
            cy, 0, sy, px,
            0, 1, 0, 0,
            -sy, 0, cy, pz,
            0, 0, 0, 1,
          );
          inst.setMatrixAt(i, m);
        }
        if (inst.instanceMatrix) inst.instanceMatrix.needsUpdate = true;
        root.add(inst);
      } else {
        for (let i = 0; i < placements.length; i++) {
          const [px, pz, yaw] = placements[i];
          const cm = new Mesh(chairGeo, chairMat);
          cm.name = `${name}_chair${i}`;
          cm.position.set(px, 0, pz);
          cm.rotation.y = yaw;
          root.add(cm);
        }
      }
    }

    root.userData.frames = {
      base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
      top: {position: [0, r6(th), 0], normal: [0, 1, 0], up: [0, 0, 1]},
    };
    // Combined clearance AABB enclosing table + placed chair footprint + walk-around margin
    const cHalf = Math.max(cMeta.width as number, cDepth) * 0.5;
    let setMinX = -tw * 0.5;
    let setMaxX = tw * 0.5;
    let setMinZ = -td * 0.5;
    let setMaxZ = td * 0.5;
    for (const [px, pz] of placements) {
      if (px - cHalf < setMinX) setMinX = px - cHalf;
      if (px + cHalf > setMaxX) setMaxX = px + cHalf;
      if (pz - cHalf < setMinZ) setMinZ = pz - cHalf;
      if (pz + cHalf > setMaxZ) setMaxZ = pz + cHalf;
    }
    const walkMargin = 0.60;
    const setH = Math.max(th, cMeta.height as number);
    root.userData.clearance = {
      min: [r6(setMinX - walkMargin), 0, r6(setMinZ - walkMargin)],
      max: [r6(setMaxX + walkMargin), r6(setH + 0.85), r6(setMaxZ + walkMargin)],
      margins: {front: walkMargin, back: walkMargin, left: walkMargin, right: walkMargin, top: 0.85},
    };
    root.userData.asset = {id: 'furniture/dining-set', fit: 'contain', anchor: 'bottom'};
    // Avoid duplicating child asset hooks on the internal table/chair meshes of a composed set
    if (tableGeo.userData) delete tableGeo.userData.asset;
    if (chairGeo.userData) delete chairGeo.userData.asset;
    root.userData.furniture = {
      piece: 'dining-set',
      chairCount: placements.length,
      instanced: typeof InstancedMesh === 'function',
    };
    return root;
    });
  }

  /**
   * Creates a grounded planter group. When `options.plant` is requested:
   * - If `THREE.Landscape` is loaded, delegates foliage directly to
   *   `THREE.Landscape.PlantGeometry` (or `TreeGeometry` when `habit` is set).
   * - Otherwise emits a lightweight anchor node at `frames.plantMount` with
   *   `userData.asset` so `AssetResolver` can populate a real plant GLB.
   */
  function createPlanter(
    options: PlanterGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Furniture.createPlanter needs THREE.Group and THREE.Mesh');
    }
    const opts = options && typeof options === 'object' ? options : {};
    return vGrp('THREE.Furniture.createPlanter', opts, 'name diameter width depth height shape stand saucer soil wallThickness plant plantAssetId detail maxTriangles assetId', {shape: 'cylinder tapered bowl cube trough fluted', stand: 'none wood-cross metal-ring legs', detail: _eDet}, () => {
    const name =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Planter${++groupSeq}`;

    const root = new Group();
    root.name = name;

    const potGeo = new PlanterGeometry(opts);
    const potMesh = new Mesh(potGeo, resolveGroupMat(potGeo, materialSpec));
    potMesh.name = `${name}_pot`;
    potMesh.castShadow = true;
    potMesh.receiveShadow = true;
    root.add(potMesh);

    const mountPos = potGeo.userData.frames.plantMount.position as [number, number, number];
    const openR = (potGeo.userData.furniture.openingRadius as number) || 0.16;

    let delegatedToLandscape = false;
    if (opts.plant) {
      const pSpec: PlanterGroupPlantSpec =
        typeof opts.plant === 'object'
          ? opts.plant
          : typeof opts.plant === 'string' && opts.plant !== 'asset'
            ? {kind: opts.plant}
            : {};
      const forceAsset = opts.plant === 'asset';
      // tslint:disable-next-line:no-any
      let ls: any;
      if (!forceAsset) {
        ls = reg?.authorNamespace?.Landscape;
        if (!ls) {
          try {
            if ('Landscape' in threeNs) ls = threeNs.Landscape;
          } catch {
            ls = undefined;
          }
        }
      }

      if (ls && (typeof ls.PlantGeometry === 'function' || typeof ls.TreeGeometry === 'function')) {
        const useTree = Boolean(pSpec.habit && typeof ls.TreeGeometry === 'function');
        const pHeight = num(pSpec.height, useTree ? Math.max(0.95, openR * 6.0) : Math.max(0.45, openR * 3.0), 0.15, 2.8);
        const pSpread = num(pSpec.spread, Math.max(openR * 2.2, pHeight * 0.65), 0.15, 1.8);
        const pSeed = intNum(pSpec.seed, 1, 1, 9999);
        const pDetail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');

        const plantGeo = useTree
          ? new ls.TreeGeometry({
              habit: pSpec.habit,
              height: pHeight,
              spread: pSpread,
              trunkDiameter: Math.min(openR * 0.28, 0.06),
              seed: pSeed,
              detail: pDetail,
            })
          : new ls.PlantGeometry({
              kind: pSpec.kind ?? 'shrub',
              height: pHeight,
              spread: pSpread,
              seed: pSeed,
              detail: pDetail,
            });

        const MatCtor = threeNs.MeshStandardMaterial;
        const specObj =
          materialSpec &&
          typeof materialSpec === 'object' &&
          !Array.isArray(materialSpec) &&
          !(materialSpec as {isMaterial?: boolean}).isMaterial
            ? (materialSpec as Record<string, unknown>)
            : null;
        const resolvePlantMat = (val: unknown, defaults?: Record<string, unknown>) => {
          if (val === undefined || val === null) return undefined;
          if (isMaterialInstance(val)) return val;
          if (typeof val === 'string' || typeof val === 'number') {
            return createMaterial(val as FurnitureFinishPreset | number, defaults);
          }
          if (typeof val === 'object') {
            return createMaterial(
              defaults ? {...defaults, ...(val as Record<string, unknown>)} : val,
            );
          }
          return undefined;
        };
        const userBark = specObj ? resolvePlantMat(specObj.bark ?? specObj.stem) : undefined;
        const userLeaf = specObj
          ? resolvePlantMat(specObj.foliage ?? specObj.leaves, {side: threeNs.DoubleSide ?? 2})
          : undefined;
        const barkMat =
          userBark ??
          (typeof MatCtor === 'function'
            ? new MatCtor({color: 0x625447, roughness: 0.92})
            : undefined);
        const leafColor =
          typeof pSpec.foliageColor === 'number' ? pSpec.foliageColor : 0x526e44;
        const leafMat =
          userLeaf ??
          (typeof MatCtor === 'function'
            ? new MatCtor({color: leafColor, roughness: 0.82, side: threeNs.DoubleSide ?? 2})
            : undefined);

        const plantSlots: string[] = Array.isArray(plantGeo.userData?.materialSlots)
          ? plantGeo.userData.materialSlots
          : [];
        const plantMats =
          plantSlots.length > 1
            ? plantSlots.map((s) => (s === 'bark' || s === 'stem' ? barkMat : leafMat))
            : plantSlots.length === 1
              ? (plantSlots[0] === 'bark' || plantSlots[0] === 'stem' ? barkMat : leafMat)
              : leafMat;

        const plantMesh = new Mesh(plantGeo, plantMats);
        plantMesh.name = `${name}_plant`;
        plantMesh.position.set(mountPos[0], mountPos[1], mountPos[2]);
        plantMesh.castShadow = true;
        plantMesh.receiveShadow = true;
        root.add(plantMesh);
        delegatedToLandscape = true;
      } else {
        const plantAnchor = new Group();
        plantAnchor.name = `${name}_plantSlot`;
        plantAnchor.position.set(mountPos[0], mountPos[1], mountPos[2]);
        plantAnchor.userData.asset = {
          id:
            typeof opts.plantAssetId === 'string' && opts.plantAssetId
              ? opts.plantAssetId
              : typeof opts.plant === 'string' && opts.plant !== 'asset'
                ? `landscape/plant-${opts.plant}`
                : 'landscape/plant-indoor',
          fit: 'contain',
          anchor: 'bottom',
        };
        root.add(plantAnchor);
      }
    }

    root.userData.frames = potGeo.userData.frames;
    root.userData.clearance = potGeo.userData.clearance;
    // Keep pot asset swap hook only on potMesh (when paired with a plant) so pot & plant swap
    // independently without double-swapping parent + child; when standalone, put it on root only.
    if (!opts.plant) {
      root.userData.asset = potGeo.userData.asset;
      if (potGeo.userData) delete potGeo.userData.asset;
    }
    root.userData.furniture = {
      piece: 'planter',
      delegatedToLandscape,
      hasPlant: Boolean(opts.plant),
    };
    return root;
    });
  }

  /**
   * Creates an interactive lamp group: grounded lamp mesh + named `${name}_glow`
   * child group containing the emissive bulb and optional `THREE.PointLight`,
   * wired with `KHR_interactivity` `toggleVisibility` on tap/click.
   */
  function createLampGroup(
    options: LampGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Furniture.createLampGroup needs THREE.Group and THREE.Mesh');
    }
    const opts = options && typeof options === 'object' ? options : {};
    return vGrp('THREE.Furniture.createLampGroup', opts, 'name mount height shadeRadius shade base armReach lit light lightIntensity lightDistance lightColor interactive detail maxTriangles assetId', {mount: 'table floor arc desk', shade: 'drum empire dome globe lantern cone cylinder', base: 'ceramic-vase column tripod weighted-disc block', detail: _eDet}, () => {
    const name =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Lamp${++groupSeq}`;
    const interactive = opts.interactive !== false;
    const withLight = opts.light !== false;
    const lit = opts.lit !== false;

    const root = new Group();
    root.name = name;

    // Build body + shade without embedded bulb when interactive so bulb + light toggle cleanly
    const built = buildLampParts(opts, !interactive);
    const lampAssetId =
      typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/lamp';
    const bodyGeo = new BufferGeometryBase();
    finishFurnitureGeom(bodyGeo, built.parts, {
      piece: 'lamp',
      assetId: null,
      omitClearance: true,
      frames: {
        base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
        bulb: {position: built.bulbPos, normal: [0, -1, 0], up: [0, 0, 1]},
        shadeCenter: {position: built.shadePos, normal: [0, 1, 0], up: [0, 0, 1]},
      },
      clearanceMargins: {front: 0.10, back: 0.10, left: 0.10, right: 0.10, top: 0.20},
      extra: {mount: built.mount, shade: built.shade, base: built.base, lit},
    });
    const bodyMesh = new Mesh(bodyGeo, resolveGroupMat(bodyGeo, materialSpec));
    bodyMesh.name = `${name}_body`;
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    root.add(bodyMesh);

    const bulbPos = bodyGeo.userData.frames.bulb.position as [number, number, number];
    const glowName = `${name}_glow`;
    const glowGroup = new Group();
    glowGroup.name = glowName;
    glowGroup.visible = lit;

    if (interactive) {
      const defSR =
        built.mount === 'table' ? 0.16 : built.mount === 'desk' ? 0.095 : built.mount === 'arc' ? 0.18 : 0.22;
      const bR = Math.min(0.032, num(opts.shadeRadius, defSR, 0.055, 0.42) * 0.28);
      const bGeo = new BufferGeometryBase();
      const bProf: Array<[number, number]> = [
        [bR * 0.35, -bR],
        [bR, -bR * 0.2],
        [bR * 0.95, bR * 0.45],
        [bR * 0.15, bR],
      ];
      finishFurnitureGeom(
        bGeo,
        [{slot: 'emissive', buf: rawLathe(bulbPos[0], bulbPos[1], bulbPos[2], bProf, 10, true, true)}],
        {
          piece: 'lamp-bulb',
          assetId: null,
          omitClearance: true,
          keepFloating: true,
          frames: {base: {position: bulbPos, normal: [0, -1, 0], up: [0, 0, 1]}},
          clearanceMargins: {front: 0, back: 0, left: 0, right: 0, top: 0},
        },
      );
      const bMesh = new Mesh(bGeo, resolveGroupMat(bGeo, materialSpec));
      bMesh.name = `${name}_bulb`;
      glowGroup.add(bMesh);
    }

    if (withLight && typeof threeNs.PointLight === 'function') {
      const lColor = typeof opts.lightColor === 'number' ? opts.lightColor : 0xffd9a0;
      const lIntensity = num(opts.lightIntensity, built.mount === 'floor' || built.mount === 'arc' ? 2.4 : 1.4, 0, 20);
      const lDist = num(opts.lightDistance, built.mount === 'floor' || built.mount === 'arc' ? 7.0 : 4.5, 0.5, 30);
      const ptLight = new threeNs.PointLight(lColor, lIntensity, lDist);
      ptLight.name = `${name}_light`;
      ptLight.position.set(bulbPos[0], bulbPos[1], bulbPos[2]);
      glowGroup.add(ptLight);
    }

    if (glowGroup.children.length > 0) {
      root.add(glowGroup);
      if (interactive) {
        bodyMesh.userData.interactivity = {
          onSelect: [{action: 'toggleVisibility', target: glowName}],
        };
      }
    }

    const bBox = bodyGeo.boundingBox;
    const minX = bBox ? bBox.min.x : -0.18;
    const maxX = bBox ? bBox.max.x : 0.18;
    const maxY = bBox ? bBox.max.y : 0.56;
    const minZ = bBox ? bBox.min.z : -0.18;
    const maxZ = bBox ? bBox.max.z : 0.18;
    root.userData.frames = bodyGeo.userData.frames;
    root.userData.clearance = {
      min: [r6(minX - 0.10), 0, r6(minZ - 0.10)],
      max: [r6(maxX + 0.10), r6(maxY + 0.20), r6(maxZ + 0.10)],
      margins: {front: 0.10, back: 0.10, left: 0.10, right: 0.10, top: 0.20},
    };
    root.userData.asset = {id: lampAssetId, fit: 'contain', anchor: 'bottom'};
    root.userData.furniture = {
      piece: 'lamp',
      interactive,
      hasLight: withLight && typeof threeNs.PointLight === 'function',
      lit,
    };
    return root;
    });
  }

  /** Shared shift helper for pivoting door/drawer meshes cleanly at hinge/origin. */
  const shiftTaggedParts = (parts: readonly TaggedPart[], dx: number, dy: number, dz: number): void => {
    for (const p of parts) {
      const pos = p.buf.pos;
      for (let i = 0; i < pos.length; i += 3) {
        pos[i] += dx;
        pos[i + 1] += dy;
        pos[i + 2] += dz;
      }
    }
  };

  /**
   * Builds a `THREE.Mesh` from raw tagged parts without re-grounding (used for
   * sub-meshes inside interactive Credenza & Nightstand rigs).
   */
  // tslint:disable-next-line:no-any
  const buildSubMesh = (parts: readonly TaggedPart[], nm: string, matSpec?: unknown): any => {
    const Mesh = threeNs.Mesh;
    const g = new BufferGeometryBase();
    finishFurnitureGeom(g, parts, {
      piece: 'part',
      assetId: null,
      omitClearance: true,
      keepFloating: true,
      frames: {base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]}},
      clearanceMargins: {front: 0, back: 0, left: 0, right: 0, top: 0},
    });
    const m = new Mesh(g, resolveGroupMat(g, matSpec));
    m.name = nm;
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  };

  /**
   * Creates an interactive Credenza rig with open carcass, hinged swinging doors
   * (`toggleTransform` rotation), and sliding drawers (`toggleTransform` translation).
   */
  function createCredenzaGroup(
    options: CredenzaGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Furniture.createCredenzaGroup needs THREE.Group and THREE.Mesh');
    }
    const opts = options && typeof options === 'object' ? options : {};
    return vGrp('THREE.Furniture.createCredenzaGroup', opts, 'name width depth height bays layout base frontStyle hardware topEdge duration doorOpenAngleDeg drawerExtension detail maxTriangles assetId', {layout: 'doors drawers doors-center-drawers doors-open-shelf', base: _eCBase, frontStyle: _eCFront, hardware: _eCHw, topEdge: _eEdge, detail: _eDet}, () => {
    const name =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Credenza${++groupSeq}`;
    const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
    const bays = intNum(opts.bays, 3, 2, MAX_BAYS);
    const layout = pick(
      opts.layout,
      ['doors', 'drawers', 'doors-center-drawers', 'doors-open-shelf'],
      'doors',
    );
    const base = pick(opts.base, ['legs', 'tapered-legs', 'sled', 'plinth', 'floating'], 'tapered-legs');
    const frontStyle = pick(
      opts.frontStyle,
      ['slab', 'shaker', 'fluted', 'slatted', 'glass', 'recessed-pull'],
      'fluted',
    );
    const hardware = pick(opts.hardware, ['none', 'knob', 'bar', 'edge', 'recessed'], 'bar');
    const topEdge = pick(opts.topEdge, ['square', 'beveled', 'bullnose', 'chamfered'], 'beveled');
    const w = num(opts.width, 1.80, 0.90, 3.20);
    const d = num(opts.depth, 0.46, 0.30, 0.68);
    const h = num(opts.height, 0.76, 0.45, 1.05);
    const duration = num(opts.duration, 0.45, 0.05, 5);
    const openDeg = num(opts.doorOpenAngleDeg, 95, 30, 130);
    const drawerExt = num(opts.drawerExtension, 0.68, 0.25, 0.90);
    const sc = segScale(detail, opts.maxTriangles, 680);
    const segs = Math.max(6, Math.round(10 * sc));

    const root = new Group();
    root.name = name;

    const hw = w * 0.5;
    const hd = d * 0.5;
    const baseH = base === 'floating' ? 0.20 : base === 'plinth' ? 0.08 : 0.18;
    const topT = 0.026;
    const bodyY0 = baseH;
    const bodyY1 = h - topT;
    const sideT = 0.020;
    const frontRecessZ = hd - 0.018;

    const carcassParts: TaggedPart[] = [];
    emitCaseBase(carcassParts, w, d, baseH, base, segs);
    addBox(carcassParts, 'wood', -hw, -hw + sideT, bodyY0, bodyY1, -hd, frontRecessZ);
    addBox(carcassParts, 'wood', hw - sideT, hw, bodyY0, bodyY1, -hd, frontRecessZ);
    addBox(carcassParts, 'wood', -hw + sideT, hw - sideT, bodyY0, bodyY0 + sideT, -hd, frontRecessZ);
    addBox(carcassParts, 'wood', -hw + sideT, hw - sideT, bodyY0 + sideT, bodyY1, -hd, -hd + sideT);

    const innerW = w - sideT * 2;
    const bayW = innerW / bays;
    const midY = (bodyY0 + bodyY1) * 0.5;
    for (let bi = 1; bi < bays; bi++) {
      const bx = -hw + sideT + bi * bayW;
      addBox(carcassParts, 'wood', bx - 0.009, bx + 0.009, bodyY0 + sideT, bodyY1, -hd + sideT, frontRecessZ - 0.004);
    }
    // Emit interior shelves only in non-drawer bays so sliding drawers never clip through a shelf.
    for (let bi = 0; bi < bays; bi++) {
      const isCenter = bi > 0 && bi < bays - 1;
      const isDrawerBay = layout === 'drawers' || (layout === 'doors-center-drawers' && isCenter);
      if (!isDrawerBay) {
        const sx0 = -hw + sideT + bi * bayW + (bi === 0 ? 0 : 0.009);
        const sx1 = -hw + sideT + (bi + 1) * bayW - (bi === bays - 1 ? 0 : 0.009);
        addBox(carcassParts, 'wood', sx0, sx1, midY - 0.009, midY + 0.009, -hd + sideT, frontRecessZ - 0.018);
      }
    }

    const topPoly = shapeOutline2D('rectangle', w + 0.014, d + 0.014, 10, 0.008);
    addPart(carcassParts, 'top', rawExtrudedPoly(topPoly, bodyY1, h, topEdge));
    root.add(buildSubMesh(carcassParts, `${name}_carcass`, materialSpec));

    const iy0 = bodyY0 + sideT + 0.003;
    const iy1 = bodyY1 - 0.004;
    const ih = iy1 - iy0;
    const pullDist = r6(Math.max(0.10, (d - sideT - 0.04) * drawerExt));
    const rigParts: Array<{name: string; kind: 'door' | 'drawer'}> = [];
    let doorIdx = 0;
    let drawerIdx = 0;

    for (let bi = 0; bi < bays; bi++) {
      const bx0 = -hw + sideT + bi * bayW + 0.004;
      const bx1 = -hw + sideT + (bi + 1) * bayW - 0.004;
      const isCenter = bi > 0 && bi < bays - 1;
      if (layout === 'doors-open-shelf' && isCenter) continue;

      if (layout === 'drawers' || (layout === 'doors-center-drawers' && isCenter)) {
        const nD = 3;
        const dh = ih / nD;
        for (let di = 0; di < nD; di++) {
          const dy0 = iy0 + di * dh + 0.003;
          const dy1 = iy0 + (di + 1) * dh - 0.003;
          const dParts: TaggedPart[] = [];
          emitCaseFront(dParts, bx0, bx1, dy0, dy1, frontRecessZ, frontStyle === 'glass' ? 'slab' : frontStyle, hardware, false, 'left', segs);
          // Shallow drawer box behind front so opening reveals interior sides
          const boxD = Math.min(d - sideT - 0.04, 0.34);
          addBox(dParts, 'wood', bx0 + 0.012, bx1 - 0.012, dy0 + 0.006, dy0 + 0.018, frontRecessZ - boxD, frontRecessZ);
          addBox(dParts, 'wood', bx0 + 0.012, bx0 + 0.024, dy0 + 0.018, dy1 - 0.018, frontRecessZ - boxD, frontRecessZ);
          addBox(dParts, 'wood', bx1 - 0.024, bx1 - 0.012, dy0 + 0.018, dy1 - 0.018, frontRecessZ - boxD, frontRecessZ);
          addBox(dParts, 'wood', bx0 + 0.024, bx1 - 0.024, dy0 + 0.018, dy1 - 0.018, frontRecessZ - boxD, frontRecessZ - boxD + 0.012);

          const dName = `${name}_drawer${drawerIdx++}`;
          const dGroup = new Group();
          dGroup.name = dName;
          dGroup.userData.xr = {interact: 'drawer'};
          dGroup.userData.interactivity = {
            onSelect: [{action: 'toggleTransform', property: 'translation', to: [0, 0, pullDist], duration}],
          };
          dGroup.add(buildSubMesh(dParts, `${dName}_mesh`, materialSpec));
          root.add(dGroup);
          rigParts.push({name: dName, kind: 'drawer'});
        }
      } else {
        const hinge: 'left' | 'right' = bi < bays * 0.5 ? 'left' : 'right';
        const hingeX = hinge === 'left' ? bx0 : bx1;
        const hingeZ = frontRecessZ + 0.009;
        const dParts: TaggedPart[] = [];
        emitCaseFront(dParts, bx0, bx1, iy0, iy1, frontRecessZ, frontStyle, hardware, true, hinge, segs);
        shiftTaggedParts(dParts, -hingeX, 0, -hingeZ);

        const dName = `${name}_door${doorIdx++}`;
        const dGroup = new Group();
        dGroup.name = dName;
        dGroup.position.set(hingeX, 0, hingeZ);
        dGroup.userData.xr = {interact: 'door'};
        dGroup.userData.interactivity = {
          onSelect: [
            {
              action: 'toggleTransform',
              property: 'rotation',
              to: quatY(hinge === 'left' ? -openDeg : openDeg),
              duration,
            },
          ],
        };
        dGroup.add(buildSubMesh(dParts, `${dName}_mesh`, materialSpec));
        root.add(dGroup);
        rigParts.push({name: dName, kind: 'door'});
      }
    }

    root.userData.frames = {
      base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
      top: {position: [0, r6(h), 0], normal: [0, 1, 0], up: [0, 0, 1]},
      back: {position: [0, r6(h * 0.5), r6(-hd)], normal: [0, 0, -1], up: [0, 1, 0]},
      front: {position: [0, r6(h * 0.5), r6(hd)], normal: [0, 0, 1], up: [0, 1, 0]},
    };
    root.userData.clearance = {
      min: [r6(-hw - 0.05), 0, r6(-hd - 0.02)],
      max: [r6(hw + 0.05), r6(h + 0.90), r6(hd + 0.65)],
      margins: {front: 0.65, back: 0.02, left: 0.05, right: 0.05, top: 0.90},
    };
    root.userData.asset = {
      id: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/credenza',
      fit: 'contain',
      anchor: 'bottom',
    };
    root.userData.furniture = {piece: 'credenza', interactive: true, rigParts};
    return root;
    });
  }

  /**
   * Creates an interactive Nightstand rig with open carcass and sliding drawers
   * or hinged door wired with `KHR_interactivity` `toggleTransform`.
   */
  function createNightstandGroup(
    options: NightstandGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Furniture.createNightstandGroup needs THREE.Group and THREE.Mesh');
    }
    const opts = options && typeof options === 'object' ? options : {};
    return vGrp('THREE.Furniture.createNightstandGroup', opts, 'name width depth height storage base frontStyle hardware topEdge duration doorOpenAngleDeg drawerExtension detail maxTriangles assetId', {storage: 'drawer two-drawer drawer-shelf open-shelf door', base: _eCBase, frontStyle: _eCFront, hardware: _eCHw, topEdge: _eEdge, detail: _eDet}, () => {
    const name =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Nightstand${++groupSeq}`;
    const detail = pick(opts.detail, ['low', 'medium', 'high'], 'medium');
    const storage = pick(
      opts.storage,
      ['drawer', 'two-drawer', 'drawer-shelf', 'open-shelf', 'door'],
      'two-drawer',
    );
    const base = pick(opts.base, ['legs', 'tapered-legs', 'sled', 'plinth', 'floating'], 'tapered-legs');
    const frontStyle = pick(
      opts.frontStyle,
      ['slab', 'shaker', 'fluted', 'slatted', 'glass', 'recessed-pull'],
      'slab',
    );
    const hardware = pick(opts.hardware, ['none', 'knob', 'bar', 'edge', 'recessed'], 'bar');
    const topEdge = pick(opts.topEdge, ['square', 'beveled', 'bullnose', 'chamfered'], 'beveled');
    const w = num(opts.width, 0.56, 0.32, 0.95);
    const d = num(opts.depth, 0.44, 0.28, 0.70);
    const h = num(opts.height, 0.56, 0.35, 0.85);
    const duration = num(opts.duration, 0.40, 0.05, 5);
    const openDeg = num(opts.doorOpenAngleDeg, 95, 30, 130);
    const drawerExt = num(opts.drawerExtension, 0.65, 0.25, 0.90);
    const sc = segScale(detail, opts.maxTriangles, 320);
    const segs = Math.max(6, Math.round(10 * sc));

    const root = new Group();
    root.name = name;

    const hw = w * 0.5;
    const hd = d * 0.5;
    const baseH = base === 'floating' ? 0.22 : base === 'plinth' ? 0.06 : 0.16;
    const topT = 0.024;
    const bodyY0 = baseH;
    const bodyY1 = h - topT;
    const sideT = 0.018;
    const frontRecessZ = hd - 0.018;

    const carcassParts: TaggedPart[] = [];
    emitCaseBase(carcassParts, w, d, baseH, base, segs);
    addBox(carcassParts, 'wood', -hw, -hw + sideT, bodyY0, bodyY1, -hd, frontRecessZ);
    addBox(carcassParts, 'wood', hw - sideT, hw, bodyY0, bodyY1, -hd, frontRecessZ);
    addBox(carcassParts, 'wood', -hw + sideT, hw - sideT, bodyY0, bodyY0 + sideT, -hd, frontRecessZ);
    addBox(carcassParts, 'wood', -hw + sideT, hw - sideT, bodyY0 + sideT, bodyY1, -hd, -hd + sideT);

    const topPoly = shapeOutline2D('rectangle', w + 0.012, d + 0.012, 8, 0.008);
    addPart(carcassParts, 'top', rawExtrudedPoly(topPoly, bodyY1, h, topEdge));

    const ix0 = -hw + sideT + 0.003;
    const ix1 = hw - sideT - 0.003;
    const iy0 = bodyY0 + sideT + 0.003;
    const iy1 = bodyY1 - 0.004;
    const ih = iy1 - iy0;
    const pullDist = r6(Math.max(0.08, (d - sideT - 0.04) * drawerExt));
    const rigParts: Array<{name: string; kind: 'door' | 'drawer'}> = [];

    const addDrawer = (dy0: number, dy1: number, idx: number) => {
      const dParts: TaggedPart[] = [];
      emitCaseFront(dParts, ix0, ix1, dy0, dy1, frontRecessZ, frontStyle, hardware, false, 'left', segs);
      const boxD = Math.min(d - sideT - 0.04, 0.30);
      addBox(dParts, 'wood', ix0 + 0.010, ix1 - 0.010, dy0 + 0.005, dy0 + 0.016, frontRecessZ - boxD, frontRecessZ);
      addBox(dParts, 'wood', ix0 + 0.010, ix0 + 0.020, dy0 + 0.016, dy1 - 0.014, frontRecessZ - boxD, frontRecessZ);
      addBox(dParts, 'wood', ix1 - 0.020, ix1 - 0.010, dy0 + 0.016, dy1 - 0.014, frontRecessZ - boxD, frontRecessZ);
      addBox(dParts, 'wood', ix0 + 0.020, ix1 - 0.020, dy0 + 0.016, dy1 - 0.014, frontRecessZ - boxD, frontRecessZ - boxD + 0.010);

      const dName = `${name}_drawer${idx}`;
      const dGroup = new Group();
      dGroup.name = dName;
      dGroup.userData.xr = {interact: 'drawer'};
      dGroup.userData.interactivity = {
        onSelect: [{action: 'toggleTransform', property: 'translation', to: [0, 0, pullDist], duration}],
      };
      dGroup.add(buildSubMesh(dParts, `${dName}_mesh`, materialSpec));
      root.add(dGroup);
      rigParts.push({name: dName, kind: 'drawer'});
    };

    if (storage === 'two-drawer') {
      const midY = iy0 + ih * 0.5;
      addDrawer(midY + 0.003, iy1, 0);
      addDrawer(iy0, midY - 0.003, 1);
    } else if (storage === 'drawer' || storage === 'drawer-shelf') {
      const divY = iy1 - Math.min(0.16, ih * 0.48);
      addBox(carcassParts, 'wood', -hw + sideT, hw - sideT, divY - sideT, divY, -hd + sideT, frontRecessZ);
      if (storage === 'drawer-shelf' && divY - bodyY0 > 0.14) {
        const ms = bodyY0 + (divY - bodyY0) * 0.5;
        addBox(carcassParts, 'wood', -hw + sideT, hw - sideT, ms - 0.008, ms + 0.008, -hd + sideT, frontRecessZ - 0.01);
      }
      addDrawer(divY + 0.003, iy1, 0);
    } else if (storage === 'open-shelf') {
      const ms = (bodyY0 + bodyY1) * 0.5;
      addBox(carcassParts, 'wood', -hw + sideT, hw - sideT, ms - 0.009, ms + 0.009, -hd + sideT, frontRecessZ - 0.01);
    } else {
      // 'door'
      const hingeX = ix0;
      const hingeZ = frontRecessZ + 0.009;
      const dParts: TaggedPart[] = [];
      emitCaseFront(dParts, ix0, ix1, iy0, iy1, frontRecessZ, frontStyle, hardware, true, 'left', segs);
      shiftTaggedParts(dParts, -hingeX, 0, -hingeZ);
      const dName = `${name}_door0`;
      const dGroup = new Group();
      dGroup.name = dName;
      dGroup.position.set(hingeX, 0, hingeZ);
      dGroup.userData.xr = {interact: 'door'};
      dGroup.userData.interactivity = {
        onSelect: [{action: 'toggleTransform', property: 'rotation', to: quatY(-openDeg), duration}],
      };
      dGroup.add(buildSubMesh(dParts, `${dName}_mesh`, materialSpec));
      root.add(dGroup);
      rigParts.push({name: dName, kind: 'door'});
    }

    root.add(buildSubMesh(carcassParts, `${name}_carcass`, materialSpec));

    root.userData.frames = {
      base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
      top: {position: [0, r6(h), 0], normal: [0, 1, 0], up: [0, 0, 1]},
      back: {position: [0, r6(h * 0.5), r6(-hd)], normal: [0, 0, -1], up: [0, 1, 0]},
      front: {position: [0, r6(h * 0.5), r6(hd)], normal: [0, 0, 1], up: [0, 1, 0]},
    };
    root.userData.clearance = {
      min: [r6(-hw - 0.05), 0, r6(-hd - 0.02)],
      max: [r6(hw + 0.05), r6(h + 0.80), r6(hd + 0.60)],
      margins: {front: 0.60, back: 0.02, left: 0.05, right: 0.05, top: 0.80},
    };
    root.userData.asset = {
      id: typeof opts.assetId === 'string' && opts.assetId ? opts.assetId : 'furniture/nightstand',
      fit: 'contain',
      anchor: 'bottom',
    };
    root.userData.furniture = {piece: 'nightstand', interactive: true, rigParts};
    return root;
    });
  }

  const Furniture = {
    MAX_FURN_TRIANGLES: MAX_TRIS,
    MAX_FURN_CHAIRS: MAX_CHAIRS,
    MAX_FURN_BAYS: MAX_BAYS,
    FINISH_PRESETS,
    SLOT_DEFAULT_PRESETS,
    createMaterial,
    materials,
    SofaGeometry,
    LoungeChairGeometry,
    BedGeometry,
    NightstandGeometry,
    TableGeometry,
    ChairGeometry,
    DeskGeometry,
    StoolGeometry,
    CredenzaGeometry,
    RugGeometry,
    LampGeometry,
    PlanterGeometry,
    createDiningSet,
    createPlanter,
    createLampGroup,
    createCredenzaGroup,
    createNightstandGroup,
  };

  for (const Ctor of [
    SofaGeometry,
    LoungeChairGeometry,
    BedGeometry,
    NightstandGeometry,
    TableGeometry,
    ChairGeometry,
    DeskGeometry,
    StoolGeometry,
    CredenzaGeometry,
    RugGeometry,
    LampGeometry,
    PlanterGeometry,
  ]) {
    try {
      Object.freeze(Ctor.prototype);
      Object.freeze(Ctor);
    } catch {
      // Ignore if host environment disallows freezing.
    }
  }
  try {
    Object.freeze(Furniture);
  } catch {
    // Ignore if host environment disallows freezing.
  }

  if (reg?.authorNamespace?.Furniture?.SofaGeometry) {
    return {Furniture: reg.authorNamespace.Furniture};
  }
  const exportsMap = {Furniture};
  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    Object.assign(reg.authorNamespace, exportsMap);
  } else {
    try {
      threeNs.Furniture = Furniture;
    } catch {
      // Frozen THREE proxy resolves via reg.authorNamespace.
    }
  }
  return exportsMap;
}

/**
 * `<three-live>` and `<xr-live>` domain kit plugin registering parametric
 * residential & commercial furniture geometries and interactive rigs
 * (`THREE.Furniture.*`).
 */
export const furnitureKitPlugin: ThreeLivePlugin = {
  name: 'kit-furniture',
  onRegister(): void {
    registerWorkerExtensionInstaller(installFurnitureKit);
    const reg = getSharedRegistry();
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installFurnitureKit(threeNs, reg);
    }
  },
};
