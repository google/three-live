/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Interior, Millwork & Wet-Room Fixtures Domain Kit
 * (`interiorKitPlugin` / `THREE.Interior`).
 *
 * Self-contained watertight 2-manifold `BufferGeometry` generators built for
 * dimensionally accurate kitchen elevations, bathroom vanities, shower
 * enclosures, fixtures, and tile/backsplash finish zones:
 * - `standardClearances` (NKBA residential cabinet, vanity, bath & aisle specs)
 * - `CabinetGeometry` (`base | upper | tall | island`, `slab | shaker | recessed`, explicit drawer/door `fronts`, hardware, optional countertop with rect/oval cutouts & backsplash)
 * - `CabinetRunGeometry` (continuous multi-module elevation run with seamless shared countertop & backsplash)
 * - `VanityGeometry` (`floor | floating`, single/double undermount or vessel basin + faucet + optional aligned mirror/medicine cabinet)
 * - `ShowerEnclosureGeometry` (`alcove | corner | walkin`, curb/curbless, hinged/sliding/open glass, optional wall niche, valve + showerhead + drain)
 * - `TubGeometry` (`alcove | freestanding` with real hollow interior basin cavity)
 * - `ToiletGeometry` (`skirted | standard`, elongated/round bowl, rough-in, tank & lever)
 * - `SinkGeometry` (`undermount | drop-in | apron-front | vessel`, single/double bowl)
 * - `FaucetGeometry` (`gooseneck | low-arc | wall-mount`, 1 or 2 handles)
 * - `FinishZoneGeometry` (wall-offset tile/wainscoting/backsplash panel with rectangular cutouts, world-space tile UVs & optional edge trim)
 *
 * All constructors emit watertight 2-manifold geometry with named semantic
 * material groups (`cabinet_box`, `cabinet_front`, `countertop`, `hardware`,
 * `glass`, `ceramic`, `tile`, `metal`) recorded in `geometry.userData.materialSlots`.
 *
 * NOTE: `installInteriorKit` is serialized via `Function.prototype.toString()`
 * into sandboxed Web Workers and embedded in `three-author-engine.js`. Keep its
 * body 100% self-contained (no module-scoped runtime closures or ES2022 class fields).
 */

import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from '../plugin';

/** Maximum cabinet modules in a single `CabinetRunGeometry`. */
export const MAX_INT_MODULES = 24;
/** Maximum front rows (drawers/doors) per cabinet module. */
export const MAX_INT_FRONTS = 16;
/** Maximum cutouts per countertop or finish zone panel. */
export const MAX_INT_CUTOUTS = 32;
/** Maximum radial/curve segments on fixtures and ovals. */
export const MAX_INT_SEGMENTS = 64;

/** Canonical semantic material slot names emitted by `THREE.Interior`. */
export type InteriorMaterialSlot =
  | 'cabinet_box'
  | 'cabinet_interior'
  | 'toe_kick'
  | 'cabinet_front'
  | 'countertop'
  | 'backsplash'
  | 'hardware'
  | 'glass'
  | 'mirror_frame'
  | 'mirror_glass'
  | 'ceramic'
  | 'basin'
  | 'toilet_seat'
  | 'tile'
  | 'shower_pan'
  | 'shower_niche'
  | 'metal'
  | 'wood'
  | 'appliance_body'
  | 'appliance_trim'
  | 'emissive';

/** Built-in vendor-agnostic interior finish preset names for `createMaterial` / `materials`. */
export type InteriorFinishPreset =
  | 'polished-chrome'
  | 'brushed-nickel'
  | 'matte-black'
  | 'brushed-brass'
  | 'satin-brass'
  | 'champagne-bronze'
  | 'oil-rubbed-bronze'
  | 'brushed-stainless'
  | 'gunmetal'
  | 'porcelain-white'
  | 'porcelain-matte-white'
  | 'porcelain-matte-black'
  | 'stainless-steel'
  | 'fireclay-white'
  | 'cast-iron-enameled'
  | 'composite-matte-black'
  | 'composite-stone'
  | 'hammered-copper'
  | 'acrylic-white'
  | 'solid-surface-matte'
  | 'white-oak'
  | 'walnut'
  | 'maple-interior'
  | 'matte-white'
  | 'satin-white'
  | 'warm-gray'
  | 'charcoal'
  | 'sage-green'
  | 'navy'
  | 'honed-marble'
  | 'polished-marble'
  | 'white-quartz'
  | 'soapstone'
  | 'concrete'
  | 'butcher-block'
  | 'terrazzo'
  | 'clear-glass'
  | 'frosted-glass'
  | 'reeded-glass'
  | 'smoked-glass'
  | 'mirror'
  | 'white-ceramic-tile'
  | 'matte-porcelain-tile'
  | 'plaster-white'
  | 'warm-led';

/** Semantic slot-to-material map accepted by `THREE.Interior.materials()` and `create*Group()`. */
export type InteriorMaterialSlotMap = Partial<
  Record<InteriorMaterialSlot | (string & {}), unknown>
>;

/** Supported architectural clearance standards for `standardClearances()`. */
export type InteriorClearanceStandard = 'nkba' | 'ada' | 'metric-eu';

/** Residential/accessible interior elevation reference dimensions (meters). */
export interface InteriorClearanceSpec {
  readonly standard?: InteriorClearanceStandard;
  readonly kitchenBaseHeight: number;
  readonly kitchenBaseDepth: number;
  readonly countertopThickness: number;
  readonly toeKickHeight: number;
  readonly toeKickDepth: number;
  readonly upperBottomY: number;
  readonly upperDepth: number;
  readonly vanityHeight: number;
  readonly vanityDepth: number;
  readonly toiletRoughIn: number;
  readonly toiletSideClearance: number;
  readonly showerMinWidth: number;
  readonly aisleMinWidth: number;
  readonly kneeClearanceHeight?: number;
  readonly toiletSeatHeight?: number;
  readonly turningDiameter?: number;
  readonly grabBarHeight?: number;
  readonly moduleGrid?: number;
}

/** Cabinet format / category. */
export type CabinetType =
  | 'base'
  | 'upper'
  | 'tall'
  | 'island'
  | 'bridge'
  | 'sink-base'
  | 'appliance-tall'
  | 'corner-blind'
  | 'corner-diagonal'
  | 'corner-l'
  | 'floating'
  | 'open-shelf';

/** Cabinet door and drawer front architectural style. */
export type CabinetDoorStyle =
  | 'slab'
  | 'shaker'
  | 'slim-shaker'
  | 'recessed'
  | 'raised-panel'
  | 'beveled'
  | 'beadboard'
  | 'fluted'
  | 'louvered'
  | 'glass'
  | 'j-pull'
  | 'gola';

/** Cabinet hardware / pull style. */
export type CabinetHardwareStyle =
  | 'none'
  | 'push-to-open'
  | 'integrated-j'
  | 'gola-channel'
  | 'knob'
  | 'bar'
  | 'edge'
  | 'cup'
  | 'recessed'
  | 'ring';

/** Cabinet box construction method. */
export type CabinetConstruction = 'frameless' | 'face-frame';

/** Cabinet front overlay style. */
export type CabinetOverlay = 'full' | 'partial' | 'inset' | 'beaded-inset';

/** Cabinet base/footing style. */
export type CabinetBaseStyle = 'toe-kick' | 'none' | 'plinth' | 'legs' | 'tapered-legs';

/** Countertop front/side edge profile. */
export type CountertopEdgeProfile =
  | 'square'
  | 'eased'
  | 'beveled'
  | 'bullnose'
  | 'half-bullnose'
  | 'ogee'
  | 'mitered-apron';

/** Cutout descriptor for countertops (`CabinetGeometry` / `CabinetRunGeometry` / `CountertopGeometry`). */
export interface CountertopCutoutSpec {
  x?: number;
  z?: number;
  width: number;
  depth: number;
  shape?: 'rect' | 'oval' | 'rounded-rect';
  cornerRadius?: number;
}

/** Countertop configuration on a cabinet, cabinet run, or standalone `CountertopGeometry`. */
export interface CountertopOptions {
  thickness?: number;
  frontOverhang?: number;
  sideOverhang?: number;
  backOverhang?: number;
  backsplashHeight?: number;
  backsplashThickness?: number;
  sideSplash?: 'none' | 'left' | 'right' | 'both';
  /** When `true`, backsplash/side-splash emit on `'backsplash'` slot instead of `'countertop'`. */
  separateBacksplash?: boolean;
  edgeProfile?: CountertopEdgeProfile;
  waterfall?: 'none' | 'left' | 'right' | 'both';
  waterfallHeight?: number;
  cutouts?: readonly CountertopCutoutSpec[];
}

/** Options for standalone `THREE.Interior.CountertopGeometry`. */
export interface CountertopGeometryOptions extends CountertopOptions {
  width?: number;
  depth?: number;
  /** Floor-to-countertop-bottom base height for waterfall drops (default `0.876`). */
  baseHeight?: number;
}

/** Front row specification on a cabinet (`drawer`, `doors`, `open`, `split`, etc.). */
export interface CabinetFrontSpec {
  type:
    | 'drawer'
    | 'doors'
    | 'false-drawer'
    | 'open'
    | 'appliance-cutout'
    | 'pull-out'
    | 'split';
  height?: number;
  count?: number;
  /** Number of horizontal interior shelves inside an `'open'` bay (default auto by height). */
  shelves?: number;
  /** Vertical dividers inside an `'open'` bay (0–4). */
  dividers?: number;
  hinge?: 'left' | 'right';
  /** Horizontal top-hinged flip-up door (modern upper cabinet). */
  liftUp?: boolean;
  doorStyle?: CabinetDoorStyle;
  hardware?: CabinetHardwareStyle;
  mullions?: {cols?: number; rows?: number};
  insetDepth?: number;
  /** Horizontal side-by-side sub-columns when `type === 'split'`. */
  columns?: readonly (CabinetFrontSpec & {widthFraction?: number})[];
}

/** Options for `THREE.Interior.CabinetGeometry`. */
export interface CabinetOptions {
  type?: CabinetType;
  width?: number;
  height?: number;
  depth?: number;
  toeKickHeight?: number;
  toeKickDepth?: number;
  mountClearance?: number;
  construction?: CabinetConstruction;
  overlay?: CabinetOverlay;
  reveal?: number;
  baseStyle?: CabinetBaseStyle;
  legHeight?: number;
  legInset?: number;
  doorStyle?: CabinetDoorStyle;
  stilesWidth?: number;
  recessDepth?: number;
  fluteWidth?: number;
  fluteDepth?: number;
  mullions?: {cols?: number; rows?: number};
  fronts?: readonly CabinetFrontSpec[];
  /** Shorthand drawer count when `fronts` is omitted. */
  drawers?: number;
  /** Shorthand door count when `fronts` is omitted. */
  doors?: number;
  hardware?: CabinetHardwareStyle;
  doorHardware?: CabinetHardwareStyle;
  drawerHardware?: CabinetHardwareStyle;
  knobShape?: 'round' | 'square' | 't-knob';
  barProfile?: 'round' | 'square';
  hardwareLength?: number;
  /** Vertical placement of door handles (`'auto'` places bottom on uppers, top on bases). */
  hardwarePosition?: 'auto' | 'top' | 'middle' | 'bottom';
  /** Front top notch height for apron-front/farmhouse sinks on `sink-base`. */
  apronCutoutHeight?: number;
  /** Blind corner side & width (`corner-blind`). */
  blindSide?: 'left' | 'right';
  blindWidth?: number;
  /** L-corner / diagonal arm widths (`corner-l` / `corner-diagonal`). */
  armWidthX?: number;
  armWidthZ?: number;
  /** Applied decorative exterior side panels matching `doorStyle`. */
  endPanels?: 'none' | 'left' | 'right' | 'both';
  /** Top crown / architectural header molding. */
  crownMolding?:
    | boolean
    | {height?: number; projection?: number; profile?: 'flat-modern' | 'stepped' | 'cove'};
  /** Under-cabinet LED valence / light rail trim. */
  lightRail?: boolean | {height?: number};
  /** Rear-facing fronts on double-sided islands (`type: 'island'`). */
  backFronts?: readonly CabinetFrontSpec[];
  /** Decorative rear panel style on islands (`type: 'island'`). */
  backPanelStyle?: 'plain' | 'shaker' | 'fluted' | 'beadboard';
  /** Interior adjustable shelves inside closed door bays (`createCabinetGroup`). */
  interiorShelves?: number;
  countertop?: boolean | CountertopOptions;
}

/** Per-front metadata emitted on `createCabinetGroup(...).userData.cabinet.fronts`. */
export interface CabinetInteractiveFrontInfo {
  name: string;
  kind: 'drawer' | 'door' | 'lift-door';
  pivot: [number, number, number];
  openAngleDeg?: number;
  pullDistance?: number;
}

/** Options for `THREE.Interior.createCabinetGroup`. */
export interface CabinetGroupOptions extends CabinetOptions {
  /** Unique node-name prefix (default `Cabinet1`, `Cabinet2`, ...). */
  name?: string;
  /** Toggle animation duration in seconds (default `0.45`). */
  duration?: number;
  /** Fraction of cabinet depth drawers slide outward along `+Z` (default `0.72`, clamped `0.2..0.95`). */
  drawerExtension?: number;
  /** Opening swing angle in degrees for hinged cabinet doors (default `95`, clamped `30..135`). */
  doorOpenAngleDeg?: number;
  /** Hinge side for single-door rows (default `'left'`). */
  hinge?: 'left' | 'right';
  /** When `true`, clicking any door in a multi-door row toggles all doors in that row together. */
  linkedDoors?: boolean;
  /** Optional material overrides per sub-part. */
  carcassMaterial?: unknown;
  frontMaterial?: unknown;
}

/** Non-cabinet or cabinet module entry inside `CabinetRunGeometry` / `createCabinetRunGroup`. */
export type CabinetRunModuleSpec =
  | (CabinetOptions & {kind?: 'cabinet'})
  | {kind: 'gap'; width: number; height?: number; splitCountertop?: boolean}
  | {kind: 'filler'; width: number; height?: number}
  | {kind: 'end-panel'; width?: number; height?: number};

/** Additional angled leg for L-shape or U-shape `CabinetRunGeometry`. */
export interface CabinetRunLegSpec {
  turn?: 'left' | 'right';
  modules: readonly CabinetRunModuleSpec[];
}

/** Options for `THREE.Interior.CabinetRunGeometry` and `createCabinetRunGroup`. */
export interface CabinetRunOptions {
  name?: string;
  modules?: readonly CabinetRunModuleSpec[];
  /** Optional 90° L-shape or U-shape continuation legs. */
  legs?: readonly CabinetRunLegSpec[];
  type?: CabinetType;
  height?: number;
  depth?: number;
  toeKickHeight?: number;
  toeKickDepth?: number;
  construction?: CabinetConstruction;
  overlay?: CabinetOverlay;
  baseStyle?: CabinetBaseStyle;
  doorStyle?: CabinetDoorStyle;
  stilesWidth?: number;
  hardware?: CabinetHardwareStyle;
  doorHardware?: CabinetHardwareStyle;
  drawerHardware?: CabinetHardwareStyle;
  knobShape?: 'round' | 'square' | 't-knob';
  barProfile?: 'round' | 'square';
  hardwareLength?: number;
  hardwarePosition?: 'auto' | 'top' | 'middle' | 'bottom';
  endPanels?: 'none' | 'left' | 'right' | 'both';
  crownMolding?:
    | boolean
    | {height?: number; projection?: number; profile?: 'flat-modern' | 'stepped' | 'cove'};
  lightRail?: boolean | {height?: number};
  countertop?: boolean | CountertopOptions;
  align?: 'center' | 'left';
  duration?: number;
  linkedDoors?: boolean;
}

/** Options for `THREE.Interior.VanityGeometry`. */
export interface VanityOptions {
  width?: number;
  height?: number;
  depth?: number;
  mounting?: 'floor' | 'floating';
  mountClearance?: number;
  basins?: 1 | 2;
  basinStyle?: 'undermount' | 'vessel';
  doorStyle?: CabinetDoorStyle;
  hardware?: CabinetHardwareStyle;
  backsplashHeight?: number;
  faucet?: boolean;
  mirror?: boolean | {height?: number; depth?: number; gap?: number};
}

/** Recessed shower wall niche specification. */
export interface ShowerNicheSpec {
  wall?: 'back' | 'left' | 'right';
  offsetX?: number;
  bottomY?: number;
  width?: number;
  height?: number;
  depth?: number;
}

/** Options for `THREE.Interior.ShowerEnclosureGeometry`. */
export interface ShowerEnclosureOptions {
  width?: number;
  depth?: number;
  height?: number;
  curbHeight?: number;
  curbWidth?: number;
  glassThickness?: number;
  layout?: 'alcove' | 'corner' | 'walkin';
  doorType?: 'hinged' | 'sliding' | 'none';
  doorOpenAngle?: number;
  niche?: ShowerNicheSpec;
  fixtureWall?: 'left' | 'right' | 'back';
  includeFixtures?: boolean;
}

/** Options for `THREE.Interior.TubGeometry`. */
export interface TubOptions {
  style?: 'alcove' | 'freestanding';
  length?: number;
  width?: number;
  height?: number;
  rimWidth?: number;
  wallThickness?: number;
  drainEnd?: 'left' | 'right';
  segments?: number;
}

/** Options for `THREE.Interior.ToiletGeometry`. */
export interface ToiletOptions {
  style?: 'skirted' | 'standard';
  roughIn?: number;
  width?: number;
  depth?: number;
  seatHeight?: number;
  tankHeight?: number;
  tankDepth?: number;
  bowlShape?: 'elongated' | 'round';
  segments?: number;
}

/** Options for `THREE.Interior.SinkGeometry`. */
export interface SinkOptions {
  style?: 'undermount' | 'drop-in' | 'apron-front' | 'vessel';
  shape?: 'rect' | 'oval';
  width?: number;
  depth?: number;
  height?: number;
  rimWidth?: number;
  wallThickness?: number;
  bowls?: 1 | 2;
  segments?: number;
}

/** Options for `THREE.Interior.FaucetGeometry`. */
export interface FaucetOptions {
  style?: 'gooseneck' | 'low-arc' | 'wall-mount';
  height?: number;
  reach?: number;
  handles?: 1 | 2;
  baseRadius?: number;
  segments?: number;
}

/** Rectangular cutout descriptor on a `FinishZoneGeometry`. */
export interface FinishZoneCutoutSpec {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Options for `THREE.Interior.FinishZoneGeometry`. */
export interface FinishZoneOptions {
  width?: number;
  height?: number;
  thickness?: number;
  wallOffset?: number;
  tileWidth?: number;
  tileHeight?: number;
  cutouts?: readonly FinishZoneCutoutSpec[];
  capTrim?: boolean;
}

/**
 * Self-contained installer attaching `THREE.Interior` onto a `THREE`
 * namespace and/or `SharedRegistry.authorNamespace`.
 */
// tslint:disable-next-line:no-any
export function installInteriorKit(threeNs: any, reg?: any): any {
  const MAX_MODS = 24;
  const MAX_FRONTS = 16;
  const MAX_CUTS = 32;
  const MAX_SEGS = 64;
  const PI = Math.PI;
  const TAU = PI * 2;

  const BufferGeometryBase = threeNs.BufferGeometry;
  const BufferAttributeCtor = threeNs.BufferAttribute;

  const clamp = (v: number, lo: number, hi: number): number =>
    v < lo ? lo : v > hi ? hi : v;
  const num = (v: unknown, def: number, lo: number, hi: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, lo, hi) : def;
  };
  const intNum = (v: unknown, def: number, lo: number, hi: number): number =>
    Math.round(num(v, def, lo, hi));

  interface RawBuf {
    pos: number[];
    nrm: number[];
    uv: number[];
    idx: number[];
  }
  interface TaggedPart {
    buf: RawBuf;
    slot: string;
  }

  function newBuf(): RawBuf {
    return {pos: [], nrm: [], uv: [], idx: []};
  }

  function pushTri(
    b: RawBuf,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    au: number,
    av: number,
    bu: number,
    bv: number,
    cu: number,
    cv: number,
    nx?: number,
    ny?: number,
    nz?: number,
  ): void {
    let fnx: number, fny: number, fnz: number;
    if (nx !== undefined) {
      fnx = nx;
      fny = ny!;
      fnz = nz!;
    } else {
      const ux = bx - ax,
        uy = by - ay,
        uz = bz - az;
      const vx = cx - ax,
        vy = cy - ay,
        vz = cz - az;
      const fx = uy * vz - uz * vy;
      const fy = uz * vx - ux * vz;
      const fz = ux * vy - uy * vx;
      const fl = Math.hypot(fx, fy, fz);
      if (fl < 1e-12) return;
      fnx = fx / fl;
      fny = fy / fl;
      fnz = fz / fl;
    }
    const i0 = b.pos.length / 3;
    b.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    b.nrm.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
    b.uv.push(au, av, bu, bv, cu, cv);
    b.idx.push(i0, i0 + 1, i0 + 2);
  }

  function pushQuad(
    b: RawBuf,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    dx: number,
    dy: number,
    dz: number,
    au: number,
    av: number,
    bu: number,
    bv: number,
    cu: number,
    cv: number,
    du: number,
    dv: number,
    nx?: number,
    ny?: number,
    nz?: number,
  ): void {
    let fnx: number, fny: number, fnz: number;
    if (nx !== undefined) {
      fnx = nx;
      fny = ny!;
      fnz = nz!;
    } else {
      const ux = bx - ax,
        uy = by - ay,
        uz = bz - az;
      const vx = dx - ax,
        vy = dy - ay,
        vz = dz - az;
      const fx = uy * vz - uz * vy;
      const fy = uz * vx - ux * vz;
      const fz = ux * vy - uy * vx;
      const fl = Math.hypot(fx, fy, fz);
      if (fl < 1e-12) return;
      fnx = fx / fl;
      fny = fy / fl;
      fnz = fz / fl;
    }
    const i0 = b.pos.length / 3;
    b.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    b.nrm.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
    b.uv.push(au, av, bu, bv, cu, cv, du, dv);
    b.idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
  }

  /** Watertight axis-aligned box with outward normals and world-meter UVs. */
  function rawBox(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    uvScaleX = 1,
    uvScaleY = 1,
  ): RawBuf {
    const a0 = x0 < x1 ? x0 : x1,
      a1 = x0 < x1 ? x1 : x0;
    const b0 = y0 < y1 ? y0 : y1,
      b1 = y0 < y1 ? y1 : y0;
    const c0 = z0 < z1 ? z0 : z1,
      c1 = z0 < z1 ? z1 : z0;
    if (a1 - a0 < 1e-5 || b1 - b0 < 1e-5 || c1 - c0 < 1e-5) return newBuf();
    const w = (a1 - a0) * uvScaleX;
    const h = (b1 - b0) * uvScaleY;
    const d = (c1 - c0) * uvScaleX;
    return {
      pos: [
        a0, b0, c1, a1, b0, c1, a1, b1, c1, a0, b1, c1,
        a1, b0, c0, a0, b0, c0, a0, b1, c0, a1, b1, c0,
        a1, b0, c1, a1, b0, c0, a1, b1, c0, a1, b1, c1,
        a0, b0, c0, a0, b0, c1, a0, b1, c1, a0, b1, c0,
        a0, b1, c1, a1, b1, c1, a1, b1, c0, a0, b1, c0,
        a0, b0, c0, a1, b0, c0, a1, b0, c1, a0, b0, c1,
      ],
      nrm: [
        0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
        0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
        1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
        -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
        0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
        0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
      ],
      uv: [
        0, 0, w, 0, w, h, 0, h,
        0, 0, w, 0, w, h, 0, h,
        0, 0, d, 0, d, h, 0, h,
        0, 0, d, 0, d, h, 0, h,
        0, 0, w, 0, w, d, 0, d,
        0, 0, w, 0, w, d, 0, d,
      ],
      idx: [
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
        8, 9, 10, 8, 10, 11,
        12, 13, 14, 12, 14, 15,
        16, 17, 18, 16, 18, 19,
        20, 21, 22, 20, 22, 23,
      ],
    };
  }

  /** Rotates a RawBuf around the Y axis about pivot `(px, pz)`. */
  function rotateBufY(b: RawBuf, angle: number, px: number, pz: number): RawBuf {
    if (Math.abs(angle) < 1e-6) return b;
    const ca = Math.cos(angle),
      sa = Math.sin(angle);
    for (let i = 0; i < b.pos.length; i += 3) {
      const dx = b.pos[i] - px;
      const dz = b.pos[i + 2] - pz;
      b.pos[i] = px + dx * ca + dz * sa;
      b.pos[i + 2] = pz - dx * sa + dz * ca;
      const nx = b.nrm[i],
        nz = b.nrm[i + 2];
      b.nrm[i] = nx * ca + nz * sa;
      b.nrm[i + 2] = -nx * sa + nz * ca;
    }
    return b;
  }

  /** Rotates a RawBuf around the X axis about pivot `(py, pz)`. */
  function rotateBufX(b: RawBuf, angle: number, py: number, pz: number): RawBuf {
    if (Math.abs(angle) < 1e-6) return b;
    const ca = Math.cos(angle),
      sa = Math.sin(angle);
    for (let i = 0; i < b.pos.length; i += 3) {
      const dy = b.pos[i + 1] - py;
      const dz = b.pos[i + 2] - pz;
      b.pos[i + 1] = py + dy * ca - dz * sa;
      b.pos[i + 2] = pz + dy * sa + dz * ca;
      const ny = b.nrm[i + 1],
        nz = b.nrm[i + 2];
      b.nrm[i + 1] = ny * ca - nz * sa;
      b.nrm[i + 2] = ny * sa + nz * ca;
    }
    return b;
  }

  /** Watertight frustum box tapering by `(bx, by)` from `z0` (base) to `z1` (front crown). */
  function rawBeveledPanelXY(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    bevelX: number,
    bevelY = bevelX,
  ): RawBuf {
    const b = newBuf();
    const w = x1 - x0,
      h = y1 - y0,
      d = z1 - z0;
    if (w < 1e-4 || h < 1e-4 || d < 1e-4) return b;
    const bx = clamp(bevelX, 0, w * 0.42);
    const by = clamp(bevelY, 0, h * 0.42);
    const fx0 = x0 + bx,
      fx1 = x1 - bx,
      fy0 = y0 + by,
      fy1 = y1 - by;
    // +Z front face
    pushQuad(b, fx0, fy0, z1, fx1, fy0, z1, fx1, fy1, z1, fx0, fy1, z1, 0, 0, fx1 - fx0, 0, fx1 - fx0, fy1 - fy0, 0, fy1 - fy0, 0, 0, 1);
    // -Z back face
    pushQuad(b, x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, w, 0, w, h, 0, h, 0, 0, -1);
    // +X right bevel
    pushQuad(b, fx1, fy0, z1, x1, y0, z0, x1, y1, z0, fx1, fy1, z1, 0, 0, d, 0, d, h, 0, h);
    // -X left bevel
    pushQuad(b, x0, y0, z0, fx0, fy0, z1, fx0, fy1, z1, x0, y1, z0, 0, 0, d, 0, d, h, 0, h);
    // +Y top bevel
    pushQuad(b, fx0, fy1, z1, fx1, fy1, z1, x1, y1, z0, x0, y1, z0, 0, 0, w, 0, w, d, 0, d);
    // -Y bottom bevel
    pushQuad(b, x0, y0, z0, x1, y0, z0, fx1, fy0, z1, fx0, fy0, z1, 0, 0, w, 0, w, d, 0, d);
    return b;
  }

  /**
   * Watertight vertical extrusion of a simple 2D polygon on XZ (`pts` ordered CCW
   * looking down from +Y, i.e. positive `sum((x1-x0)*(-(z1+z0)))` -> signed area > 0
   * in `(x, -z)` plane) using ear-clipping triangulation.
   */
  function rawExtrudedPolyXZ(
    rawPts: readonly [number, number][],
    y0: number,
    y1: number,
  ): RawBuf {
    const b = newBuf();
    if (rawPts.length < 3 || y1 - y0 < 1e-5) return b;
    // Normalize winding so polygon is CCW looking from +Y (in (x, -z) coordinates area > 0)
    const pts = rawPts.slice();
    let area2 = 0;
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i],
        p1 = pts[(i + 1) % pts.length];
      area2 += p0[0] * -p1[1] - p1[0] * -p0[1];
    }
    if (Math.abs(area2) < 1e-10) return b;
    if (area2 < 0) pts.reverse();

    // Ear-clipping triangulation in (x, -z)
    const polyIdx = pts.map((_, i) => i);
    const tris: [number, number, number][] = [];
    const cross2 = (a: [number, number], bPt: [number, number], c: [number, number]) =>
      (bPt[0] - a[0]) * -(c[1] - a[1]) - -(bPt[1] - a[1]) * (c[0] - a[0]);
    const ptInTri = (p: [number, number], a: [number, number], bPt: [number, number], c: [number, number]) => {
      const c1 = cross2(a, bPt, p);
      const c2 = cross2(bPt, c, p);
      const c3 = cross2(c, a, p);
      return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
    };
    let guard = polyIdx.length * polyIdx.length + 10;
    while (polyIdx.length > 3 && guard-- > 0) {
      let clipped = false;
      const m = polyIdx.length;
      for (let i = 0; i < m; i++) {
        const ia = polyIdx[(i + m - 1) % m];
        const ib = polyIdx[i];
        const ic = polyIdx[(i + 1) % m];
        const pa = pts[ia],
          pb = pts[ib],
          pc = pts[ic];
        if (cross2(pa, pb, pc) <= 1e-10) continue;
        let hasInside = false;
        for (let k = 0; k < m; k++) {
          const ik = polyIdx[k];
          if (ik === ia || ik === ib || ik === ic) continue;
          if (ptInTri(pts[ik], pa, pb, pc)) {
            hasInside = true;
            break;
          }
        }
        if (!hasInside) {
          tris.push([ia, ib, ic]);
          polyIdx.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }
    if (polyIdx.length === 3) tris.push([polyIdx[0], polyIdx[1], polyIdx[2]]);

    // Top (+Y) & bottom (-Y) caps
    for (const [ia, ib, ic] of tris) {
      const pa = pts[ia],
        pb = pts[ib],
        pc = pts[ic];
      pushTri(b, pa[0], y1, pa[1], pb[0], y1, pb[1], pc[0], y1, pc[1], pa[0], pa[1], pb[0], pb[1], pc[0], pc[1], 0, 1, 0);
      pushTri(b, pa[0], y0, pa[1], pc[0], y0, pc[1], pb[0], y0, pb[1], pa[0], pa[1], pc[0], pc[1], pb[0], pb[1], 0, -1, 0);
    }
    // Side walls (outward normals)
    const h = y1 - y0;
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i],
        p1 = pts[(i + 1) % pts.length];
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (len < 1e-6) continue;
      pushQuad(
        b,
        p0[0], y0, p0[1],
        p1[0], y0, p1[1],
        p1[0], y1, p1[1],
        p0[0], y1, p0[1],
        0, 0, len, 0, len, h, 0, h,
      );
    }
    return b;
  }

  /** Translates a RawBuf in place. */
  function translateBuf(b: RawBuf, tx: number, ty: number, tz: number): RawBuf {
    for (let i = 0; i < b.pos.length; i += 3) {
      b.pos[i] += tx;
      b.pos[i + 1] += ty;
      b.pos[i + 2] += tz;
    }
    return b;
  }

  /** Watertight cylinder along arbitrary axis ('x' | 'y' | 'z'). */
  function rawCylinder(
    cx: number,
    cy: number,
    cz: number,
    r0: number,
    r1: number,
    len: number,
    segs: number,
    axis: 'x' | 'y' | 'z' = 'y',
  ): RawBuf {
    const b = newBuf();
    const n = clamp(Math.round(segs), 8, MAX_SEGS);
    const rr0 = Math.max(1e-4, r0);
    const rr1 = Math.max(1e-4, r1);
    const h = Math.max(1e-4, len);
    const mapPt = (a: number, u: number, v: number): [number, number, number] =>
      axis === 'y'
        ? [cx + u, cy + a, cz + v]
        : axis === 'x'
          ? [cx + a, cy + v, cz + u]
          : [cx + u, cy + v, cz + a];
    // For axis='x': cross(d_u, d_v) = (0,0,1)x(0,1,0)=(-1,0,0) -> flip angle sign so winding stays outward
    const flip = axis === 'x' ? -1 : 1;
    const ring0: [number, number, number][] = [];
    const ring1: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
      const th = (i / n) * TAU * flip;
      const cs = Math.cos(th),
        sn = Math.sin(th);
      ring0.push(mapPt(0, cs * rr0, sn * rr0));
      ring1.push(mapPt(h, cs * rr1, sn * rr1));
    }
    const c0 = mapPt(0, 0, 0);
    const c1 = mapPt(h, 0, 0);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const p0 = ring0[i],
        p1 = ring0[j],
        q1 = ring1[j],
        q0 = ring1[i];
      // Outward side quad
      if (axis === 'z') {
        pushQuad(
          b,
          p0[0], p0[1], p0[2],
          p1[0], p1[1], p1[2],
          q1[0], q1[1], q1[2],
          q0[0], q0[1], q0[2],
          i / n, 0, (i + 1) / n, 0, (i + 1) / n, h, i / n, h,
        );
        pushTri(b, c0[0], c0[1], c0[2], p1[0], p1[1], p1[2], p0[0], p0[1], p0[2], 0.5, 0.5, 1, 0, 0, 0);
        pushTri(b, c1[0], c1[1], c1[2], q0[0], q0[1], q0[2], q1[0], q1[1], q1[2], 0.5, 0.5, 0, 0, 1, 0);
      } else {
        pushQuad(
          b,
          p1[0], p1[1], p1[2],
          p0[0], p0[1], p0[2],
          q0[0], q0[1], q0[2],
          q1[0], q1[1], q1[2],
          (i + 1) / n, 0, i / n, 0, i / n, h, (i + 1) / n, h,
        );
        pushTri(b, c0[0], c0[1], c0[2], p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], 0.5, 0.5, 0, 0, 1, 0);
        pushTri(b, c1[0], c1[1], c1[2], q1[0], q1[1], q1[2], q0[0], q0[1], q0[2], 0.5, 0.5, 1, 0, 0, 0);
      }
    }
    return b;
  }

  /** Watertight swept circular tube with flat endcaps along a 3D polyline. */
  function rawTube(
    pts: readonly [number, number, number][],
    radius: number,
    segs: number,
  ): RawBuf {
    const b = newBuf();
    if (pts.length < 2) return b;
    const n = clamp(Math.round(segs), 8, MAX_SEGS);
    const r = Math.max(1e-4, radius);
    const rings: [number, number, number][][] = [];
    // Compute Bishop frames along polyline
    let prevT: [number, number, number] = [0, 1, 0];
    let normal: [number, number, number] = [1, 0, 0];
    for (let i = 0; i < pts.length; i++) {
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(pts.length - 1, i + 1)];
      let tx = pNext[0] - pPrev[0],
        ty = pNext[1] - pPrev[1],
        tz = pNext[2] - pPrev[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      const T: [number, number, number] = [tx, ty, tz];
      if (i === 0) {
        const up: [number, number, number] =
          Math.abs(ty) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        let nx = ty * up[2] - tz * up[1];
        let ny = tz * up[0] - tx * up[2];
        let nz = tx * up[1] - ty * up[0];
        const nl = Math.hypot(nx, ny, nz) || 1;
        normal = [nx / nl, ny / nl, nz / nl];
      } else {
        // Parallel transport normal
        const dot = prevT[0] * tx + prevT[1] * ty + prevT[2] * tz;
        if (dot < 0.999999) {
          let ax = prevT[1] * tz - prevT[2] * ty;
          let ay = prevT[2] * tx - prevT[0] * tz;
          let az = prevT[0] * ty - prevT[1] * tx;
          const al = Math.hypot(ax, ay, az);
          if (al > 1e-6) {
            ax /= al;
            ay /= al;
            az /= al;
            const ang = Math.acos(clamp(dot, -1, 1));
            const ca = Math.cos(ang),
              sa = Math.sin(ang);
            const kDotN = ax * normal[0] + ay * normal[1] + az * normal[2];
            const cx = ay * normal[2] - az * normal[1];
            const cy = az * normal[0] - ax * normal[2];
            const cz = ax * normal[1] - ay * normal[0];
            normal = [
              normal[0] * ca + cx * sa + ax * kDotN * (1 - ca),
              normal[1] * ca + cy * sa + ay * kDotN * (1 - ca),
              normal[2] * ca + cz * sa + az * kDotN * (1 - ca),
            ];
          }
        }
        // Re-orthogonalize
        const nd = normal[0] * tx + normal[1] * ty + normal[2] * tz;
        let rx = normal[0] - nd * tx,
          ry = normal[1] - nd * ty,
          rz = normal[2] - nd * tz;
        const rl = Math.hypot(rx, ry, rz) || 1;
        normal = [rx / rl, ry / rl, rz / rl];
      }
      prevT = T;
      const B: [number, number, number] = [
        ty * normal[2] - tz * normal[1],
        tz * normal[0] - tx * normal[2],
        tx * normal[1] - ty * normal[0],
      ];
      const ring: [number, number, number][] = [];
      const p = pts[i];
      for (let j = 0; j < n; j++) {
        const th = (j / n) * TAU;
        const cs = Math.cos(th) * r,
          sn = Math.sin(th) * r;
        ring.push([
          p[0] + normal[0] * cs + B[0] * sn,
          p[1] + normal[1] * cs + B[1] * sn,
          p[2] + normal[2] * cs + B[2] * sn,
        ]);
      }
      rings.push(ring);
    }
    for (let i = 0; i < rings.length - 1; i++) {
      const rA = rings[i],
        rB = rings[i + 1];
      for (let j = 0; j < n; j++) {
        const k = (j + 1) % n;
        const p0 = rA[j],
          p1 = rA[k],
          q1 = rB[k],
          q0 = rB[j];
        pushQuad(
          b,
          p0[0], p0[1], p0[2],
          p1[0], p1[1], p1[2],
          q1[0], q1[1], q1[2],
          q0[0], q0[1], q0[2],
          j / n, i / rings.length, (j + 1) / n, i / rings.length,
          (j + 1) / n, (i + 1) / rings.length, j / n, (i + 1) / rings.length,
        );
      }
    }
    // Start cap (faces -T)
    const pStart = pts[0],
      rStart = rings[0];
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      pushTri(
        b,
        pStart[0], pStart[1], pStart[2],
        rStart[k][0], rStart[k][1], rStart[k][2],
        rStart[j][0], rStart[j][1], rStart[j][2],
        0.5, 0.5, 1, 0, 0, 0,
      );
    }
    // End cap (faces +T)
    const pEnd = pts[pts.length - 1],
      rEnd = rings[rings.length - 1];
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      pushTri(
        b,
        pEnd[0], pEnd[1], pEnd[2],
        rEnd[j][0], rEnd[j][1], rEnd[j][2],
        rEnd[k][0], rEnd[k][1], rEnd[k][2],
        0.5, 0.5, 0, 0, 1, 0,
      );
    }
    return b;
  }

  /**
   * Watertight 2D-partitioned horizontal slab (XZ plane, y in [y0, y1])
   * supporting both rectangular AND polygonal oval cutouts with zero T-vertices.
   */
  function rawCountertopSlab(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    cutouts: readonly CountertopCutoutSpec[],
  ): RawBuf {
    const b = newBuf();
    const minM = 0.015;
    interface NormCut {
      x0: number;
      x1: number;
      z0: number;
      z1: number;
      curved: boolean;
      roundedRect: boolean;
      cornerRadius: number;
    }
    const cuts: NormCut[] = [];
    for (let i = 0; i < Math.min(cutouts.length, MAX_CUTS); i++) {
      const c = cutouts[i];
      if (!c) continue;
      const cw = num(c.width, 0.4, 0.05, x1 - x0 - minM * 2);
      const cd = num(c.depth, 0.35, 0.05, z1 - z0 - minM * 2);
      const cx = num(c.x, (x0 + x1) * 0.5, x0 + minM + cw * 0.5, x1 - minM - cw * 0.5);
      const cz = num(c.z, (z0 + z1) * 0.5, z0 + minM + cd * 0.5, z1 - minM - cd * 0.5);
      const isCurved = c.shape === 'oval' || c.shape === 'rounded-rect';
      const pad = isCurved ? 0.008 : 0;
      const nx0 = clamp(cx - cw * 0.5 - pad, x0 + 0.005, x1 - 0.02);
      const nx1 = clamp(cx + cw * 0.5 + pad, nx0 + 0.02, x1 - 0.005);
      const nz0 = clamp(cz - cd * 0.5 - pad, z0 + 0.005, z1 - 0.02);
      const nz1 = clamp(cz + cd * 0.5 + pad, nz0 + 0.02, z1 - 0.005);
      // Skip overlapping cutouts so grid cells stay strictly disjoint
      let overlaps = false;
      for (const prev of cuts) {
        if (nx0 < prev.x1 + 0.004 && nx1 > prev.x0 - 0.004 && nz0 < prev.z1 + 0.004 && nz1 > prev.z0 - 0.004) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        cuts.push({
          x0: nx0,
          x1: nx1,
          z0: nz0,
          z1: nz1,
          curved: isCurved,
          roundedRect: c.shape === 'rounded-rect',
          cornerRadius: num(c.cornerRadius, 0.03, 0.006, Math.min(cw, cd) * 0.45),
        });
      }
    }
    if (cuts.length === 0) return rawBox(x0, x1, y0, y1, z0, z1);

    const uniqueSorted = (vals: number[]): number[] => {
      vals.sort((a, bb) => a - bb);
      const out: number[] = [];
      for (const v of vals) {
        if (out.length === 0 || v - out[out.length - 1] > 1e-4) out.push(v);
      }
      return out;
    };
    const xsArr = [x0, x1];
    const zsArr = [z0, z1];
    for (const c of cuts) {
      xsArr.push(c.x0, c.x1);
      zsArr.push(c.z0, c.z1);
    }
    const xs = uniqueSorted(xsArr);
    const zs = uniqueSorted(zsArr);
    const nx = xs.length - 1;
    const nz = zs.length - 1;
    // cellKind: 0 = solid, -1 = rect hole, >0 = oval index+1
    const grid = new Int32Array(nx * nz);
    for (let ix = 0; ix < nx; ix++) {
      const mx = (xs[ix] + xs[ix + 1]) * 0.5;
      for (let iz = 0; iz < nz; iz++) {
        const mz = (zs[iz] + zs[iz + 1]) * 0.5;
        for (let ci = 0; ci < cuts.length; ci++) {
          const c = cuts[ci];
          if (mx > c.x0 && mx < c.x1 && mz > c.z0 && mz < c.z1) {
            grid[ix * nz + iz] = c.curved ? ci + 1 : -1;
            break;
          }
        }
      }
    }
    const isSolidOrOval = (ix: number, iz: number): boolean => {
      if (ix < 0 || ix >= nx || iz < 0 || iz >= nz) return false;
      return grid[ix * nz + iz] >= 0;
    };
    // Emit solid cells + boundary walls
    for (let ix = 0; ix < nx; ix++) {
      const xa = xs[ix],
        xb = xs[ix + 1];
      for (let iz = 0; iz < nz; iz++) {
        const za = zs[iz],
          zb = zs[iz + 1];
        const kind = grid[ix * nz + iz];
        if (kind < 0) continue;
        if (kind === 0) {
          // +Y top
          pushQuad(b, xa, y1, zb, xb, y1, zb, xb, y1, za, xa, y1, za, xa, zb, xb, zb, xb, za, xa, za, 0, 1, 0);
          // -Y bottom
          pushQuad(b, xa, y0, za, xb, y0, za, xb, y0, zb, xa, y0, zb, xa, za, xb, za, xb, zb, xa, zb, 0, -1, 0);
        } else {
          // Curved cell (oval or rounded-rect): exact watertight bridge from 4 cell corners to inscribed 24-gon
          const cutSpec = cuts[kind - 1];
          const q = 6;
          const nPts = q * 4;
          const ecx = (xa + xb) * 0.5;
          const ecz = (za + zb) * 0.5;
          const rx = Math.max(0.01, (xb - xa) * 0.5 - 0.008);
          const rz = Math.max(0.01, (zb - za) * 0.5 - 0.008);
          const ep: [number, number][] = [];
          if (cutSpec && cutSpec.roundedRect) {
            const cr = clamp(cutSpec.cornerRadius, 0.004, Math.min(rx, rz) * 0.85);
            const ixR = Math.max(0.001, rx - cr);
            const izR = Math.max(0.001, rz - cr);
            // 4 corner arcs starting at +X midpoint -> (+X,+Z) -> (-X,+Z) -> (-X,-Z) -> (+X,-Z)
            const quadCenters: Array<[number, number, number]> = [
              [ecx + ixR, ecz + izR, 0],
              [ecx - ixR, ecz + izR, PI * 0.5],
              [ecx - ixR, ecz - izR, PI],
              [ecx + ixR, ecz - izR, PI * 1.5],
            ];
            for (const [qx, qz, a0] of quadCenters) {
              for (let k = 0; k < q; k++) {
                const th = a0 + ((k + 0.5) / q) * (PI * 0.5);
                ep.push([qx + Math.cos(th) * cr, qz + Math.sin(th) * cr]);
              }
            }
          } else {
            for (let k = 0; k < nPts; k++) {
              const th = (k / nPts) * TAU;
              ep.push([ecx + Math.cos(th) * rx, ecz + Math.sin(th) * rz]);
            }
          }
          // 4 corners in CCW order on XZ (looking from +Y: +X is right, +Z is down so CCW in +Y means +X -> -Z -> -X -> +Z)
          // Wait: let's keep explicit coordinates and verify normal = +Y for top, -Y for bottom!
          // Corners: C0=(xb,zb) [BR], C1=(xb,za) [TR], C2=(xa,za) [TL], C3=(xa,zb) [BL]
          // Angles: 0=(+rx,0) faces C0-C1; q=(0,+rz) faces C3-C0; 2q=(-rx,0) faces C2-C3; 3q=(0,-rz) faces C1-C2
          const emitCap = (y: number, isTop: boolean) => {
            const tri = (xA: number, zA: number, xB: number, zB: number, xC: number, zC: number) => {
              if (isTop) {
                pushTri(b, xA, y, zA, xB, y, zB, xC, y, zC, xA, zA, xB, zB, xC, zC, 0, 1, 0);
              } else {
                pushTri(b, xA, y, zA, xC, y, zC, xB, y, zB, xA, zA, xC, zC, xB, zB, 0, -1, 0);
              }
            };
            // Top face (+Y): cross((B-A), (C-A)).y = (zB-zA)*(xC-xA) - (xB-xA)*(zC-zA) > 0
            // Bridge triangles on 4 outer rectangle edges (exact 2-vertex edges -> zero T-verts!):
            tri(xb, zb, xb, za, ep[0][0], ep[0][1]); // +X edge
            tri(xb, za, xa, za, ep[3 * q][0], ep[3 * q][1]); // -Z edge
            tri(xa, za, xa, zb, ep[2 * q][0], ep[2 * q][1]); // -X edge
            tri(xa, zb, xb, zb, ep[q][0], ep[q][1]); // +Z edge
            // 4 corner fans matching the remaining ellipse arcs:
            // Corner (xb, zb) fans from E[0]..E[q]
            for (let k = 0; k < q; k++) {
              tri(xb, zb, ep[k][0], ep[k][1], ep[k + 1][0], ep[k + 1][1]);
            }
            // Corner (xa, zb) fans from E[q]..E[2q]
            for (let k = q; k < 2 * q; k++) {
              tri(xa, zb, ep[k][0], ep[k][1], ep[k + 1][0], ep[k + 1][1]);
            }
            // Corner (xa, za) fans from E[2q]..E[3q]
            for (let k = 2 * q; k < 3 * q; k++) {
              tri(xa, za, ep[k][0], ep[k][1], ep[k + 1][0], ep[k + 1][1]);
            }
            // Corner (xb, za) fans from E[3q]..E[4q=0]
            for (let k = 3 * q; k < 4 * q; k++) {
              const nk = (k + 1) % nPts;
              tri(xb, za, ep[k][0], ep[k][1], ep[nk][0], ep[nk][1]);
            }
          };
          emitCap(y1, true);
          emitCap(y0, false);
          // Inner vertical ellipse wall (normals pointing INWARD toward hole center;
          // top edge runs p1->p0 matching opposite of top cap's p0->p1)
          for (let k = 0; k < nPts; k++) {
            const nk = (k + 1) % nPts;
            const p0 = ep[k],
              p1 = ep[nk];
            pushQuad(
              b,
              p0[0], y0, p0[1],
              p1[0], y0, p1[1],
              p1[0], y1, p1[1],
              p0[0], y1, p0[1],
              k / nPts, y0, (k + 1) / nPts, y0, (k + 1) / nPts, y1, k / nPts, y1,
            );
          }
        }
        // Vertical walls wherever a solid/oval cell borders outside or a rect hole
        if (!isSolidOrOval(ix + 1, iz)) {
          pushQuad(b, xb, y0, zb, xb, y0, za, xb, y1, za, xb, y1, zb, zb, y0, za, y0, za, y1, zb, y1, 1, 0, 0);
        }
        if (!isSolidOrOval(ix - 1, iz)) {
          pushQuad(b, xa, y0, za, xa, y0, zb, xa, y1, zb, xa, y1, za, za, y0, zb, y0, zb, y1, za, y1, -1, 0, 0);
        }
        if (!isSolidOrOval(ix, iz + 1)) {
          pushQuad(b, xa, y0, zb, xb, y0, zb, xb, y1, zb, xa, y1, zb, xa, y0, xb, y0, xb, y1, xa, y1, 0, 0, 1);
        }
        if (!isSolidOrOval(ix, iz - 1)) {
          pushQuad(b, xb, y0, za, xa, y0, za, xa, y1, za, xb, y1, za, xb, y0, xa, y0, xa, y1, xb, y1, 0, 0, -1);
        }
      }
    }
    return b;
  }

  /**
   * Watertight 2D-partitioned vertical panel (XY plane, z in [z0, z1])
   * supporting rectangular cutouts and scaled world-space tile UVs.
   */
  function rawVerticalCutoutPanel(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    cutouts: readonly FinishZoneCutoutSpec[],
    tileW: number,
    tileH: number,
  ): RawBuf {
    const b = newBuf();
    const uS = 1 / Math.max(1e-3, tileW);
    const vS = 1 / Math.max(1e-3, tileH);
    const cuts: Array<{x0: number; x1: number; y0: number; y1: number}> = [];
    for (let i = 0; i < Math.min(cutouts.length, MAX_CUTS); i++) {
      const c = cutouts[i];
      if (!c) continue;
      const cw = num(c.width, 0.2, 0.02, x1 - x0);
      const ch = num(c.height, 0.2, 0.02, y1 - y0);
      const cx0 = clamp(num(c.x, 0, x0, x1) - cw * 0.5, x0 + 0.005, x1 - 0.015);
      const cx1 = clamp(cx0 + cw, cx0 + 0.01, x1 - 0.005);
      const cy0 = clamp(num(c.y, (y0 + y1) * 0.5, y0, y1) - ch * 0.5, y0 + 0.005, y1 - 0.015);
      const cy1 = clamp(cy0 + ch, cy0 + 0.01, y1 - 0.005);
      cuts.push({x0: cx0, x1: cx1, y0: cy0, y1: cy1});
    }
    if (cuts.length === 0) return rawBox(x0, x1, y0, y1, z0, z1, uS, vS);

    const uniqueSorted = (vals: number[]): number[] => {
      vals.sort((a, bb) => a - bb);
      const out: number[] = [];
      for (const v of vals) {
        if (out.length === 0 || v - out[out.length - 1] > 1e-4) out.push(v);
      }
      return out;
    };
    const xsArr = [x0, x1];
    const ysArr = [y0, y1];
    for (const c of cuts) {
      xsArr.push(c.x0, c.x1);
      ysArr.push(c.y0, c.y1);
    }
    const xs = uniqueSorted(xsArr);
    const ys = uniqueSorted(ysArr);
    const nx = xs.length - 1;
    const ny = ys.length - 1;
    const solid = new Uint8Array(nx * ny);
    for (let ix = 0; ix < nx; ix++) {
      const mx = (xs[ix] + xs[ix + 1]) * 0.5;
      for (let iy = 0; iy < ny; iy++) {
        const my = (ys[iy] + ys[iy + 1]) * 0.5;
        let inHole = false;
        for (const c of cuts) {
          if (mx > c.x0 && mx < c.x1 && my > c.y0 && my < c.y1) {
            inHole = true;
            break;
          }
        }
        solid[ix * ny + iy] = inHole ? 0 : 1;
      }
    }
    const isSolid = (ix: number, iy: number): boolean =>
      ix >= 0 && ix < nx && iy >= 0 && iy < ny && solid[ix * ny + iy] === 1;
    for (let ix = 0; ix < nx; ix++) {
      const xa = xs[ix],
        xb = xs[ix + 1];
      for (let iy = 0; iy < ny; iy++) {
        if (!isSolid(ix, iy)) continue;
        const ya = ys[iy],
          yb = ys[iy + 1];
        // +Z front face with world-space tile UVs
        pushQuad(
          b,
          xa, ya, z1, xb, ya, z1, xb, yb, z1, xa, yb, z1,
          (xa - x0) * uS, (ya - y0) * vS,
          (xb - x0) * uS, (ya - y0) * vS,
          (xb - x0) * uS, (yb - y0) * vS,
          (xa - x0) * uS, (yb - y0) * vS,
          0, 0, 1,
        );
        // -Z back face
        pushQuad(
          b,
          xb, ya, z0, xa, ya, z0, xa, yb, z0, xb, yb, z0,
          (xb - x0) * uS, (ya - y0) * vS,
          (xa - x0) * uS, (ya - y0) * vS,
          (xa - x0) * uS, (yb - y0) * vS,
          (xb - x0) * uS, (yb - y0) * vS,
          0, 0, -1,
        );
        if (!isSolid(ix + 1, iy)) {
          pushQuad(b, xb, ya, z1, xb, ya, z0, xb, yb, z0, xb, yb, z1, 0, ya * vS, (z1 - z0) * uS, ya * vS, (z1 - z0) * uS, yb * vS, 0, yb * vS, 1, 0, 0);
        }
        if (!isSolid(ix - 1, iy)) {
          pushQuad(b, xa, ya, z0, xa, ya, z1, xa, yb, z1, xa, yb, z0, 0, ya * vS, (z1 - z0) * uS, ya * vS, (z1 - z0) * uS, yb * vS, 0, yb * vS, -1, 0, 0);
        }
        if (!isSolid(ix, iy + 1)) {
          pushQuad(b, xa, yb, z1, xb, yb, z1, xb, yb, z0, xa, yb, z0, xa * uS, 0, xb * uS, 0, xb * uS, (z1 - z0) * vS, xa * uS, (z1 - z0) * vS, 0, 1, 0);
        }
        if (!isSolid(ix, iy - 1)) {
          pushQuad(b, xa, ya, z0, xb, ya, z0, xb, ya, z1, xa, ya, z1, xa * uS, 0, xb * uS, 0, xb * uS, (z1 - z0) * vS, xa * uS, (z1 - z0) * vS, 0, -1, 0);
        }
      }
    }
    return b;
  }

  /**
   * Watertight hollow open-top basin (tub or sink) connecting an outer loop
   * (at yBottom..yTop) and an inner cavity loop (at yInnerFloor..yTop), where
   * both loops have the same vertex count `n` ordered CCW around +Y (standard
   * `(cos(th), -sin(th))` so `(x,z)` goes +X -> -Z -> -X -> +Z).
   */
  function rawHollowBasin(
    outerBot: readonly [number, number][],
    outerTop: readonly [number, number][],
    innerTop: readonly [number, number][],
    innerBot: readonly [number, number][],
    yBot: number,
    yInnerFloor: number,
    yTop: number,
    cx = 0,
    cz = 0,
  ): RawBuf {
    const b = newBuf();
    const n = outerTop.length;
    if (n < 3) return b;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const u0 = i / n,
        u1 = (i + 1) / n;
      // Outer side wall (outward normal)
      pushQuad(
        b,
        outerBot[i][0], yBot, outerBot[i][1],
        outerBot[j][0], yBot, outerBot[j][1],
        outerTop[j][0], yTop, outerTop[j][1],
        outerTop[i][0], yTop, outerTop[i][1],
        u0, 0, u1, 0, u1, 1, u0, 1,
      );
      // Top rim (+Y normal)
      pushQuad(
        b,
        outerTop[i][0], yTop, outerTop[i][1],
        outerTop[j][0], yTop, outerTop[j][1],
        innerTop[j][0], yTop, innerTop[j][1],
        innerTop[i][0], yTop, innerTop[i][1],
        u0, 0, u1, 0, u1, 1, u0, 1,
        0, 1, 0,
      );
      // Inner cavity wall (inward normal facing basin center)
      pushQuad(
        b,
        innerTop[i][0], yTop, innerTop[i][1],
        innerTop[j][0], yTop, innerTop[j][1],
        innerBot[j][0], yInnerFloor, innerBot[j][1],
        innerBot[i][0], yInnerFloor, innerBot[i][1],
        u0, 1, u1, 1, u1, 0, u0, 0,
      );
      // Inner floor (+Y normal)
      pushTri(
        b,
        cx, yInnerFloor, cz,
        innerBot[i][0], yInnerFloor, innerBot[i][1],
        innerBot[j][0], yInnerFloor, innerBot[j][1],
        0.5, 0.5, u0, 0, u1, 0,
        0, 1, 0,
      );
      // Outer bottom (-Y normal)
      pushTri(
        b,
        cx, yBot, cz,
        outerBot[j][0], yBot, outerBot[j][1],
        outerBot[i][0], yBot, outerBot[i][1],
        0.5, 0.5, u1, 0, u0, 0,
        0, -1, 0,
      );
    }
    return b;
  }

  /** Generates a CCW (looking from +Y) rounded-rectangle or oval loop of `n` points. */
  function makePlanLoop(
    cx: number,
    cz: number,
    rx: number,
    rz: number,
    cornerR: number,
    segs: number,
  ): [number, number][] {
    const pts: [number, number][] = [];
    const n = clamp(Math.round(segs), 12, MAX_SEGS);
    const cr = clamp(cornerR, 0, Math.min(rx, rz));
    if (cr >= Math.min(rx, rz) * 0.99 && Math.abs(rx - rz) < 1e-4) {
      for (let i = 0; i < n; i++) {
        const th = (i / n) * TAU;
        pts.push([cx + Math.cos(th) * rx, cz - Math.sin(th) * rz]);
      }
      return pts;
    }
    if (cr < 1e-4) {
      // Oval / superellipse or sharp rectangle subdivided uniformly
      const q = Math.max(3, Math.floor(n / 4));
      for (let i = 0; i < q * 4; i++) {
        const th = (i / (q * 4)) * TAU;
        pts.push([cx + Math.cos(th) * rx, cz - Math.sin(th) * rz]);
      }
      return pts;
    }
    // Rounded rectangle with `q` points per corner arc (4*q total points, CCW from +Y)
    const q = Math.max(3, Math.floor(n / 4));
    const ix = Math.max(0, rx - cr);
    const iz = Math.max(0, rz - cr);
    const corners: Array<[number, number, number]> = [
      [cx + ix, cz - iz, 0], // +X, -Z quadrant: 0 -> PI/2
      [cx - ix, cz - iz, PI * 0.5], // -X, -Z quadrant: PI/2 -> PI
      [cx - ix, cz + iz, PI], // -X, +Z quadrant: PI -> 3PI/2
      [cx + ix, cz + iz, PI * 1.5], // +X, +Z quadrant: 3PI/2 -> 2PI
    ];
    for (const [qx, qz, a0] of corners) {
      for (let k = 0; k < q; k++) {
        const th = a0 + (k / (q - 1)) * (PI * 0.5);
        pts.push([qx + Math.cos(th) * cr, qz - Math.sin(th) * cr]);
      }
    }
    return pts;
  }

  /**
   * Builds a `BufferGeometry` from semantic-slot tagged `RawBuf` parts,
   * coalescing parts by slot name into contiguous `geometry.groups` and
   * recording `geometry.userData.materialSlots`.
   */
  // tslint:disable-next-line:no-any
  function finishGeom(inst: any, parts: readonly TaggedPart[]): any {
    const slotOrder: string[] = [];
    const bySlot = new Map<string, RawBuf[]>();
    let totalPos = 0,
      totalUv = 0,
      totalIdx = 0;
    for (const p of parts) {
      if (!p.buf.idx.length) continue;
      let list = bySlot.get(p.slot);
      if (!list) {
        list = [];
        bySlot.set(p.slot, list);
        slotOrder.push(p.slot);
      }
      list.push(p.buf);
      totalPos += p.buf.pos.length;
      totalUv += p.buf.uv.length;
      totalIdx += p.buf.idx.length;
    }
    const vCount = totalPos / 3;
    const pos = new Float32Array(totalPos);
    const nrm = new Float32Array(totalPos);
    const uv = new Float32Array(totalUv);
    const idxArr = vCount > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
    const groups: Array<{start: number; count: number; mat: number}> = [];
    let pOff = 0,
      uOff = 0,
      iOff = 0;
    for (let si = 0; si < slotOrder.length; si++) {
      const list = bySlot.get(slotOrder[si])!;
      const start = iOff;
      for (const b of list) {
        const base = pOff / 3;
        pos.set(b.pos, pOff);
        nrm.set(b.nrm, pOff);
        uv.set(b.uv, uOff);
        pOff += b.pos.length;
        uOff += b.uv.length;
        const bi = b.idx;
        for (let k = 0; k < bi.length; k++) idxArr[iOff++] = bi[k] + base;
      }
      const count = iOff - start;
      if (count > 0) groups.push({start, count, mat: si});
    }
    inst.setAttribute('position', new BufferAttributeCtor(pos, 3));
    inst.setAttribute('normal', new BufferAttributeCtor(nrm, 3));
    inst.setAttribute('uv', new BufferAttributeCtor(uv, 2));
    inst.setIndex(new BufferAttributeCtor(idxArr, 1));
    for (const g of groups) inst.addGroup?.(g.start, g.count, g.mat);
    const slotIndices: Record<string, number> = {};
    for (let i = 0; i < slotOrder.length; i++) slotIndices[slotOrder[i]] = i;
    inst.userData = Object.assign({}, inst.userData || {}, {
      materialSlots: slotOrder,
      materialSlotIndices: slotIndices,
    });
    inst.computeBoundingBox?.();
    inst.computeBoundingSphere?.();
    return inst;
  }

  interface FrontExtraOpts {
    reveal?: number;
    recessDepth?: number;
    fluteWidth?: number;
    fluteDepth?: number;
    mullions?: {cols?: number; rows?: number};
    knobShape?: 'round' | 'square' | 't-knob';
    barProfile?: 'round' | 'square';
    hardwareLength?: number;
    isLiftUp?: boolean;
    insetZ?: number;
  }

  /**
   * Emits a watertight cabinet door or drawer front across all 11 door styles
   * and 10 hardware types centered in `[x0, x1] × [y0, y1]` with back face at `zFace`.
   */
  function emitFrontPanel(
    parts: TaggedPart[],
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    zFace: number,
    style: CabinetDoorStyle,
    stilesW: number,
    hardware: CabinetHardwareStyle,
    hwSide: 'center' | 'left' | 'right',
    isDrawer: boolean,
    hwPos: 'top' | 'middle' | 'bottom' = 'top',
    extra: FrontExtraOpts = {},
  ): void {
    const gap = num(extra.reveal, 0.002, 0.001, 0.015);
    const thick = 0.019;
    const fx0 = x0 + gap,
      fx1 = x1 - gap;
    let fy0 = y0 + gap,
      fy1 = y1 - gap;
    if (fx1 - fx0 < 0.02 || fy1 - fy0 < 0.02) return;
    const z0 = extra.insetZ !== undefined ? extra.insetZ : zFace + 0.002;
    const z1 = z0 + thick;
    const sep = 0.0005;

    // Gola handleless style leaves an 18mm recessed shadow channel at the pull edge
    const pullAtBottom = !isDrawer && hwPos === 'bottom';
    if (style === 'gola' && fy1 - fy0 > 0.08) {
      const chH = 0.018;
      if (pullAtBottom) {
        parts.push({buf: rawBox(fx0, fx1, fy0, fy0 + chH - sep, z0 - 0.016, z0 - sep), slot: 'hardware'});
        fy0 += chH;
      } else {
        parts.push({buf: rawBox(fx0, fx1, fy1 - chH + sep, fy1, z0 - 0.016, z0 - sep), slot: 'hardware'});
        fy1 -= chH;
      }
    }

    const fw = fx1 - fx0,
      fh = fy1 - fy0;
    const effStileW =
      style === 'slim-shaker'
        ? clamp(stilesW < 0.04 ? stilesW : 0.022, 0.014, Math.min(fw, fh) * 0.25)
        : clamp(stilesW, 0.024, Math.min(fw, fh) * 0.32);
    const canFrame = fw >= effStileW * 2.35 && fh >= effStileW * 2.35;

    if (style === 'slab' || style === 'gola') {
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, z1), slot: 'cabinet_front'});
    } else if (style === 'j-pull') {
      const grooveH = Math.min(0.028, fh * 0.32);
      if (fh <= grooveH + 0.025) {
        parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, z1), slot: 'cabinet_front'});
      } else if (pullAtBottom) {
        parts.push({buf: rawBox(fx0, fx1, fy0 + grooveH, fy1, z0, z1), slot: 'cabinet_front'});
        parts.push({buf: rawBox(fx0, fx1, fy0, fy0 + grooveH - sep, z0, z0 + thick * 0.45), slot: 'cabinet_front'});
        parts.push({
          buf: rawBeveledPanelXY(fx0, fx1, fy0 + grooveH - 0.006, fy0 + grooveH - sep, z0 + thick * 0.45 + sep, z1, 0, 0.002),
          slot: 'cabinet_front',
        });
      } else {
        parts.push({buf: rawBox(fx0, fx1, fy0, fy1 - grooveH, z0, z1), slot: 'cabinet_front'});
        parts.push({buf: rawBox(fx0, fx1, fy1 - grooveH + sep, fy1, z0, z0 + thick * 0.45), slot: 'cabinet_front'});
        parts.push({
          buf: rawBeveledPanelXY(fx0, fx1, fy1 - grooveH + sep, fy1 - grooveH + 0.006, z0 + thick * 0.45 + sep, z1, 0, 0.002),
          slot: 'cabinet_front',
        });
      }
    } else if (style === 'fluted') {
      const fDepth = num(extra.fluteDepth, 0.007, 0.003, 0.014);
      const fWidth = num(extra.fluteWidth, 0.022, 0.01, 0.06);
      const zBack1 = z1 - fDepth;
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, zBack1), slot: 'cabinet_front'});
      const nFlutes = clamp(Math.floor(fw / fWidth), 2, 28);
      const step = fw / nFlutes;
      const ribGap = Math.min(0.0018, step * 0.12);
      for (let i = 0; i < nFlutes; i++) {
        const rx0 = fx0 + i * step + ribGap * 0.5;
        const rx1 = fx0 + (i + 1) * step - ribGap * 0.5;
        parts.push({
          buf: rawBeveledPanelXY(rx0, rx1, fy0, fy1, zBack1 + sep, z1, (rx1 - rx0) * 0.22, 0.001),
          slot: 'cabinet_front',
        });
      }
    } else if (style === 'glass' && canFrame) {
      const sw = effStileW;
      // 4 perimeter stiles & rails with true open glass aperture
      parts.push({buf: rawBox(fx0, fx0 + sw, fy0, fy1, z0, z1), slot: 'cabinet_front'});
      parts.push({buf: rawBox(fx1 - sw, fx1, fy0, fy1, z0, z1), slot: 'cabinet_front'});
      const rx0 = fx0 + sw + sep;
      const rx1 = fx1 - sw - sep;
      if (rx1 - rx0 > 0.01) {
        parts.push({buf: rawBox(rx0, rx1, fy1 - sw, fy1, z0, z1), slot: 'cabinet_front'});
        parts.push({buf: rawBox(rx0, rx1, fy0, fy0 + sw, z0, z1), slot: 'cabinet_front'});
        const gy0 = fy0 + sw + sep;
        const gy1 = fy1 - sw - sep;
        if (gy1 - gy0 > 0.01) {
          const gz0 = z0 + thick * 0.35;
          const gz1 = gz0 + 0.005;
          parts.push({buf: rawBox(rx0, rx1, gy0, gy1, gz0, gz1), slot: 'glass'});
          // Optional mullion grid bars proud of glass pane
          const cols = intNum(extra.mullions?.cols, 1, 1, 4);
          const rows = intNum(extra.mullions?.rows, 1, 1, 6);
          const mw = 0.014;
          for (let ci = 1; ci < cols; ci++) {
            const mx = rx0 + ((rx1 - rx0) * ci) / cols;
            parts.push({buf: rawBox(mx - mw * 0.5, mx + mw * 0.5, gy0, gy1, gz1 + sep, z1), slot: 'cabinet_front'});
          }
          for (let ri = 1; ri < rows; ri++) {
            const my = gy0 + ((gy1 - gy0) * ri) / rows;
            const segW = (rx1 - rx0) / cols;
            for (let ci = 0; ci < cols; ci++) {
              const sx0 = rx0 + ci * segW + (ci > 0 ? mw * 0.5 + sep : 0);
              const sx1 = rx0 + (ci + 1) * segW - (ci < cols - 1 ? mw * 0.5 + sep : 0);
              if (sx1 - sx0 > 0.006) {
                parts.push({buf: rawBox(sx0, sx1, my - mw * 0.5, my + mw * 0.5, gz1 + sep, z1), slot: 'cabinet_front'});
              }
            }
          }
        }
      }
    } else if (style === 'louvered' && canFrame) {
      const sw = effStileW;
      parts.push({buf: rawBox(fx0, fx0 + sw, fy0, fy1, z0, z1), slot: 'cabinet_front'});
      parts.push({buf: rawBox(fx1 - sw, fx1, fy0, fy1, z0, z1), slot: 'cabinet_front'});
      const rx0 = fx0 + sw + sep;
      const rx1 = fx1 - sw - sep;
      const gy0 = fy0 + sw + sep;
      const gy1 = fy1 - sw - sep;
      if (rx1 - rx0 > 0.01) {
        parts.push({buf: rawBox(rx0, rx1, fy1 - sw, fy1, z0, z1), slot: 'cabinet_front'});
        parts.push({buf: rawBox(rx0, rx1, fy0, fy0 + sw, z0, z1), slot: 'cabinet_front'});
        if (gy1 - gy0 > 0.04) {
          const nSlats = clamp(Math.floor((gy1 - gy0) / 0.032), 2, 20);
          const pitch = (gy1 - gy0) / nSlats;
          const slatD = Math.min(thick * 0.72, pitch * 0.75);
          const slatT = 0.005;
          const cz = (z0 + z1) * 0.5;
          for (let si = 0; si < nSlats; si++) {
            const sy = gy0 + (si + 0.5) * pitch;
            const slat = rotateBufX(
              rawBox(rx0 + 0.001, rx1 - 0.001, sy - slatT * 0.5, sy + slatT * 0.5, cz - slatD * 0.5, cz + slatD * 0.5),
              0.45,
              sy,
              cz,
            );
            parts.push({buf: slat, slot: 'cabinet_front'});
          }
        }
      }
    } else if (!canFrame) {
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, z1), slot: 'cabinet_front'});
    } else {
      // Framed panel styles: shaker, slim-shaker, recessed, raised-panel, beveled, beadboard
      const sw = effStileW;
      const defRecess = style === 'recessed' ? 0.008 : style === 'slim-shaker' ? 0.005 : 0.006;
      const recess = num(extra.recessDepth, defRecess, 0.003, 0.012);
      const zMid = z1 - recess;
      // Full solid backing panel
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, zMid), slot: 'cabinet_front'});
      const zFrame0 = zMid + sep;
      // Left & right full-height stiles
      parts.push({buf: rawBox(fx0, fx0 + sw, fy0, fy1, zFrame0, z1), slot: 'cabinet_front'});
      parts.push({buf: rawBox(fx1 - sw, fx1, fy0, fy1, zFrame0, z1), slot: 'cabinet_front'});
      // Top & bottom rails
      const rx0 = fx0 + sw + sep;
      const rx1 = fx1 - sw - sep;
      if (rx1 - rx0 > 0.004) {
        parts.push({buf: rawBox(rx0, rx1, fy1 - sw, fy1, zFrame0, z1), slot: 'cabinet_front'});
        parts.push({buf: rawBox(rx0, rx1, fy0, fy0 + sw, zFrame0, z1), slot: 'cabinet_front'});
      }
      const py0 = fy0 + sw + sep;
      const py1 = fy1 - sw - sep;
      if (rx1 - rx0 > 0.025 && py1 - py0 > 0.025) {
        if (style === 'raised-panel') {
          const inset = 0.004;
          const bevel = Math.min((rx1 - rx0) * 0.22, (py1 - py0) * 0.22, 0.024);
          parts.push({
            buf: rawBeveledPanelXY(rx0 + inset, rx1 - inset, py0 + inset, py1 - inset, zFrame0, z1 + 0.001, bevel),
            slot: 'cabinet_front',
          });
        } else if (style === 'beveled') {
          const stepW = Math.min(0.012, (rx1 - rx0) * 0.14, (py1 - py0) * 0.14);
          const zStep = zFrame0 + (z1 - zFrame0) * 0.55;
          parts.push({buf: rawBox(rx0, rx0 + stepW, py0, py1, zFrame0, zStep), slot: 'cabinet_front'});
          parts.push({buf: rawBox(rx1 - stepW, rx1, py0, py1, zFrame0, zStep), slot: 'cabinet_front'});
          const ix0 = rx0 + stepW + sep,
            ix1 = rx1 - stepW - sep;
          if (ix1 - ix0 > 0.006) {
            parts.push({buf: rawBox(ix0, ix1, py1 - stepW, py1, zFrame0, zStep), slot: 'cabinet_front'});
            parts.push({buf: rawBox(ix0, ix1, py0, py0 + stepW, zFrame0, zStep), slot: 'cabinet_front'});
          }
        } else if (style === 'beadboard') {
          const innerW = rx1 - rx0;
          const nPlanks = clamp(Math.floor(innerW / 0.048), 2, 18);
          const pStep = innerW / nPlanks;
          const groove = 0.002;
          const zPlank1 = zFrame0 + Math.max(0.002, (z1 - zFrame0) * 0.45);
          for (let pi = 0; pi < nPlanks; pi++) {
            const px0 = rx0 + pi * pStep + groove * 0.5;
            const px1 = rx0 + (pi + 1) * pStep - groove * 0.5;
            if (px1 - px0 > 0.004) {
              parts.push({buf: rawBox(px0, px1, py0, py1, zFrame0, zPlank1), slot: 'cabinet_front'});
            }
          }
        }
      }
    }

    // Hardware emission
    if (hardware === 'none' || hardware === 'push-to-open') return;
    const hwZ = z1 + 0.0008;
    const cx = (fx0 + fx1) * 0.5;
    const cy = (fy0 + fy1) * 0.5;
    const isHoriz = isDrawer || extra.isLiftUp === true;

    if (hardware === 'integrated-j' || hardware === 'gola-channel') {
      const stripH = 0.008;
      const sy = pullAtBottom ? fy0 + stripH * 0.5 : fy1 - stripH * 0.5;
      parts.push({
        buf: rawBox(fx0 + 0.002, fx1 - 0.002, sy - stripH * 0.5, sy + stripH * 0.5, hwZ, hwZ + 0.006),
        slot: 'hardware',
      });
    } else if (hardware === 'edge') {
      const ew = num(extra.hardwareLength, Math.min(fw * 0.45, 0.16), 0.04, Math.max(0.05, fw * 0.9));
      const ex = isHoriz
        ? cx
        : hwSide === 'left'
          ? fx0 + ew * 0.5 + 0.016
          : hwSide === 'right'
            ? fx1 - ew * 0.5 - 0.016
            : cx;
      const ey = isDrawer
        ? fy1 - 0.004
        : extra.isLiftUp || hwPos === 'bottom'
          ? fy0 + 0.004
          : hwPos === 'middle'
            ? cy
            : fy1 - 0.025;
      parts.push({buf: rawBox(ex - ew * 0.5, ex + ew * 0.5, ey - 0.003, ey + 0.003, hwZ, hwZ + 0.024), slot: 'hardware'});
    } else if (hardware === 'knob') {
      const kx = isHoriz ? cx : hwSide === 'left' ? fx0 + 0.032 : hwSide === 'right' ? fx1 - 0.032 : cx;
      const ky = isDrawer
        ? cy
        : extra.isLiftUp || hwPos === 'bottom'
          ? clamp(fy0 + 0.055, fy0 + 0.022, fy1 - 0.022)
          : hwPos === 'middle'
            ? cy
            : clamp(fy1 - 0.055, fy0 + 0.022, fy1 - 0.022);
      const ks = extra.knobShape ?? 'round';
      if (ks === 'square') {
        parts.push({buf: rawBox(kx - 0.006, kx + 0.006, ky - 0.006, ky + 0.006, hwZ, hwZ + 0.016), slot: 'hardware'});
        parts.push({buf: rawBox(kx - 0.014, kx + 0.014, ky - 0.014, ky + 0.014, hwZ + 0.017, hwZ + 0.026), slot: 'hardware'});
      } else if (ks === 't-knob') {
        parts.push({buf: rawCylinder(kx, ky, hwZ, 0.0055, 0.0055, 0.020, 8, 'z'), slot: 'hardware'});
        parts.push({buf: rawCylinder(kx - 0.026, ky, hwZ + 0.024, 0.006, 0.006, 0.052, 10, 'x'), slot: 'hardware'});
      } else {
        parts.push({buf: rawCylinder(kx, ky, hwZ, 0.006, 0.006, 0.016, 8, 'z'), slot: 'hardware'});
        parts.push({buf: rawCylinder(kx, ky, hwZ + 0.017, 0.014, 0.013, 0.009, 10, 'z'), slot: 'hardware'});
      }
    } else if (hardware === 'cup') {
      const cw = num(extra.hardwareLength, Math.min(fw * 0.32, 0.095), 0.045, Math.max(0.05, fw * 0.6));
      const ch = 0.032;
      const hx = isHoriz ? cx : hwSide === 'left' ? fx0 + cw * 0.5 + 0.02 : hwSide === 'right' ? fx1 - cw * 0.5 - 0.02 : cx;
      const hy = isDrawer ? cy : hwPos === 'bottom' ? fy0 + 0.06 : fy1 - 0.06;
      parts.push({buf: rawBox(hx - cw * 0.5, hx + cw * 0.5, hy + ch * 0.15, hy + ch * 0.5, hwZ, hwZ + 0.004), slot: 'hardware'});
      parts.push({buf: rawBeveledPanelXY(hx - cw * 0.44, hx + cw * 0.44, hy - ch * 0.45, hy + ch * 0.14, hwZ, hwZ + 0.024, cw * 0.12, ch * 0.15), slot: 'hardware'});
    } else if (hardware === 'recessed') {
      const rw = isHoriz ? Math.min(fw * 0.32, 0.11) : 0.032;
      const rh = isHoriz ? 0.032 : Math.min(fh * 0.25, 0.11);
      const hx = isHoriz ? cx : hwSide === 'left' ? fx0 + 0.032 : hwSide === 'right' ? fx1 - 0.032 : cx;
      const hy = isDrawer ? cy : hwPos === 'bottom' ? fy0 + rh * 0.5 + 0.04 : fy1 - rh * 0.5 - 0.04;
      const bt = 0.006;
      parts.push({buf: rawBox(hx - rw * 0.5, hx - rw * 0.5 + bt, hy - rh * 0.5, hy + rh * 0.5, hwZ, hwZ + 0.004), slot: 'hardware'});
      parts.push({buf: rawBox(hx + rw * 0.5 - bt, hx + rw * 0.5, hy - rh * 0.5, hy + rh * 0.5, hwZ, hwZ + 0.004), slot: 'hardware'});
      parts.push({buf: rawBox(hx - rw * 0.5 + bt + sep, hx + rw * 0.5 - bt - sep, hy + rh * 0.5 - bt, hy + rh * 0.5, hwZ, hwZ + 0.004), slot: 'hardware'});
      parts.push({buf: rawBox(hx - rw * 0.5 + bt + sep, hx + rw * 0.5 - bt - sep, hy - rh * 0.5, hy - rh * 0.5 + bt, hwZ, hwZ + 0.004), slot: 'hardware'});
    } else if (hardware === 'ring') {
      const kx = isHoriz ? cx : hwSide === 'left' ? fx0 + 0.035 : hwSide === 'right' ? fx1 - 0.035 : cx;
      const ky = isDrawer ? cy : hwPos === 'bottom' ? fy0 + 0.075 : fy1 - 0.075;
      parts.push({buf: rawCylinder(kx, ky, hwZ, 0.014, 0.012, 0.008, 12, 'z'), slot: 'hardware'});
      const ringR = 0.018;
      const ringPts: [number, number, number][] = [];
      // Open C-loop tucked into top rosette so start/end caps never coincide
      const aStart = PI * 0.5 + 0.22;
      const aSpan = TAU - 0.44;
      for (let i = 0; i <= 10; i++) {
        const a = aStart + (i / 10) * aSpan;
        ringPts.push([kx + Math.cos(a) * ringR, ky - ringR + Math.sin(a) * ringR, hwZ + 0.012]);
      }
      parts.push({buf: rawTube(ringPts, 0.0035, 8), slot: 'hardware'});
    } else {
      // Bar pull (`bar`): round or square architectural posts & handle
      const isRound = extra.barProfile === 'round';
      if (isHoriz) {
        const bl = num(extra.hardwareLength, Math.min(fw * 0.42, 0.18), 0.05, Math.max(0.06, fw * 0.85));
        const hy = extra.isLiftUp ? fy0 + 0.045 : cy;
        const px0 = cx - bl * 0.5 + 0.014,
          px1 = cx + bl * 0.5 - 0.014;
        if (isRound) {
          parts.push({buf: rawCylinder(px0, hy, hwZ, 0.005, 0.005, 0.022, 8, 'z'), slot: 'hardware'});
          parts.push({buf: rawCylinder(px1, hy, hwZ, 0.005, 0.005, 0.022, 8, 'z'), slot: 'hardware'});
          parts.push({buf: rawCylinder(cx - bl * 0.5, hy, hwZ + 0.028, 0.006, 0.006, bl, 10, 'x'), slot: 'hardware'});
        } else {
          parts.push({buf: rawBox(px0 - 0.005, px0 + 0.005, hy - 0.005, hy + 0.005, hwZ, hwZ + 0.022), slot: 'hardware'});
          parts.push({buf: rawBox(px1 - 0.005, px1 + 0.005, hy - 0.005, hy + 0.005, hwZ, hwZ + 0.022), slot: 'hardware'});
          parts.push({buf: rawBox(cx - bl * 0.5, cx + bl * 0.5, hy - 0.006, hy + 0.006, hwZ + 0.023, hwZ + 0.034), slot: 'hardware'});
        }
      } else {
        const bl = num(extra.hardwareLength, Math.min(fh * 0.3, 0.16), 0.05, Math.max(0.06, fh * 0.82));
        const hx = hwSide === 'left' ? fx0 + 0.032 : hwSide === 'right' ? fx1 - 0.032 : cx;
        const targetHy =
          hwPos === 'bottom'
            ? fy0 + bl * 0.5 + 0.045
            : hwPos === 'middle'
              ? cy
              : fy1 - bl * 0.5 - 0.045;
        const hy = clamp(targetHy, fy0 + bl * 0.5 + 0.02, fy1 - bl * 0.5 - 0.02);
        const py0 = hy - bl * 0.5 + 0.014,
          py1 = hy + bl * 0.5 - 0.014;
        if (isRound) {
          parts.push({buf: rawCylinder(hx, py0, hwZ, 0.005, 0.005, 0.022, 8, 'z'), slot: 'hardware'});
          parts.push({buf: rawCylinder(hx, py1, hwZ, 0.005, 0.005, 0.022, 8, 'z'), slot: 'hardware'});
          parts.push({buf: rawCylinder(hx, hy - bl * 0.5, hwZ + 0.028, 0.006, 0.006, bl, 10, 'y'), slot: 'hardware'});
        } else {
          parts.push({buf: rawBox(hx - 0.005, hx + 0.005, py0 - 0.005, py0 + 0.005, hwZ, hwZ + 0.022), slot: 'hardware'});
          parts.push({buf: rawBox(hx - 0.005, hx + 0.005, py1 - 0.005, py1 + 0.005, hwZ, hwZ + 0.022), slot: 'hardware'});
          parts.push({buf: rawBox(hx - 0.006, hx + 0.006, hy - bl * 0.5, hy + bl * 0.5, hwZ + 0.023, hwZ + 0.034), slot: 'hardware'});
        }
      }
    }
  }

  /** Resolves ergonomic vertical door handle position (`'bottom'` for uppers/bridge and upper tall doors). */
  function resolveDoorHwPos(
    type: string,
    hwPosOpt: 'auto' | 'top' | 'middle' | 'bottom' | undefined,
    rowY0: number,
    yBase: number,
  ): 'top' | 'middle' | 'bottom' {
    if (hwPosOpt === 'top' || hwPosOpt === 'middle' || hwPosOpt === 'bottom') {
      return hwPosOpt;
    }
    if (type === 'upper' || type === 'bridge') return 'bottom';
    if ((type === 'tall' || type === 'appliance-tall') && rowY0 > yBase + 1.05) return 'bottom';
    return 'top';
  }

  /** Emits a watertight hollow recessed open-shelf or appliance bay with optional shelves & vertical dividers. */
  function emitOpenBayBox(
    parts: TaggedPart[],
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    shelvesCount: number,
    dividersCount = 0,
  ): void {
    const w = x1 - x0;
    const h = y1 - y0;
    const d = z1 - z0;
    const pt = clamp(Math.min(w * 0.08, h * 0.08, 0.018), 0.01, 0.024);
    const sep = 0.0005;
    if (w <= pt * 2 + 0.02 || h <= pt * 2 + 0.02 || d <= pt + 0.02) {
      parts.push({buf: rawBox(x0, x1, y0, y1, z0, z1), slot: 'cabinet_box'});
      return;
    }
    parts.push({buf: rawBox(x0, x0 + pt, y0, y1, z0, z1), slot: 'cabinet_box'});
    parts.push({buf: rawBox(x1 - pt, x1, y0, y1, z0, z1), slot: 'cabinet_box'});
    const ix0 = x0 + pt + sep;
    const ix1 = x1 - pt - sep;
    parts.push({buf: rawBox(ix0, ix1, y0, y0 + pt, z0, z1), slot: 'cabinet_box'});
    parts.push({buf: rawBox(ix0, ix1, y1 - pt, y1, z0, z1), slot: 'cabinet_box'});
    parts.push({
      buf: rawBox(ix0, ix1, y0 + pt + sep, y1 - pt - sep, z0, z0 + pt),
      slot: 'cabinet_box',
    });
    const innerH = y1 - y0 - pt * 2;
    const innerW = ix1 - ix0;
    const nShelves = clamp(Math.round(shelvesCount), 0, 6);
    const nDiv = clamp(Math.round(dividersCount), 0, 4);
    const shT = Math.min(pt, 0.016);
    const shelfYs: number[] = [y0 + pt];
    if (nShelves > 0 && innerH > 0.14) {
      for (let si = 1; si <= nShelves; si++) {
        const sy = y0 + pt + (innerH * si) / (nShelves + 1);
        if (sy - shT * 0.5 > y0 + pt + 0.01 && sy + shT * 0.5 < y1 - pt - 0.01) {
          parts.push({
            buf: rawBox(ix0, ix1, sy - shT * 0.5, sy + shT * 0.5, z0 + pt + sep, z1 - 0.008),
            slot: 'cabinet_box',
          });
          shelfYs.push(sy);
        }
      }
    }
    shelfYs.push(y1 - pt);
    if (nDiv > 0 && innerW > 0.16) {
      for (let di = 1; di <= nDiv; di++) {
        const dx = ix0 + (innerW * di) / (nDiv + 1);
        for (let si = 0; si < shelfYs.length - 1; si++) {
          const sy0 = shelfYs[si] + (si === 0 ? sep : shT * 0.5 + sep);
          const sy1 = shelfYs[si + 1] - (si === shelfYs.length - 2 ? sep : shT * 0.5 + sep);
          if (sy1 - sy0 > 0.03) {
            parts.push({
              buf: rawBox(dx - shT * 0.5, dx + shT * 0.5, sy0, sy1, z0 + pt + sep, z1 - 0.008),
              slot: 'cabinet_box',
            });
          }
        }
      }
    }
  }

  /** Resolves a cabinet's front stack from `opts.fronts`, shorthand `drawers`/`doors`, or type defaults. */
  function resolveCabinetFronts(opts: CabinetOptions, type: CabinetType, w: number, bodyH: number): readonly CabinetFrontSpec[] {
    if (Array.isArray(opts.fronts) && opts.fronts.length > 0) {
      return opts.fronts.slice(0, MAX_FRONTS);
    }
    if (opts.drawers !== undefined || opts.doors !== undefined) {
      const nDr = intNum(opts.drawers, 0, 0, 8);
      const nDo = intNum(opts.doors, 0, 0, 4);
      const out: CabinetFrontSpec[] = [];
      if (nDr > 0 && nDo > 0) {
        const drH = Math.min(0.16, (bodyH * 0.55) / nDr);
        for (let i = 0; i < nDr; i++) out.push({type: 'drawer', height: drH});
        out.push({type: 'doors', count: nDo});
      } else if (nDr > 0) {
        for (let i = 0; i < nDr; i++) out.push({type: 'drawer'});
      } else if (nDo > 0) {
        out.push({type: 'doors', count: nDo});
      }
      if (out.length > 0) return out;
    }
    if (type === 'open-shelf') return [{type: 'open', shelves: bodyH >= 1.2 ? 4 : bodyH >= 0.65 ? 2 : 1}];
    if (type === 'upper' || type === 'bridge') return [{type: 'doors', count: w >= 0.55 ? 2 : 1}];
    if (type === 'sink-base') return [{type: 'false-drawer', height: Math.min(0.16, bodyH * 0.22)}, {type: 'doors', count: w >= 0.55 ? 2 : 1}];
    if (type === 'appliance-tall') {
      return [
        {type: 'doors', height: bodyH * 0.24, count: w >= 0.55 ? 2 : 1},
        {type: 'appliance-cutout', height: Math.min(0.72, bodyH * 0.36)},
        {type: 'drawer', height: bodyH * 0.20},
        {type: 'drawer'},
      ];
    }
    if (type === 'tall') {
      return [
        {type: 'doors', height: bodyH * 0.55, count: w >= 0.55 ? 2 : 1},
        {type: 'doors', count: w >= 0.55 ? 2 : 1},
      ];
    }
    if (type === 'floating') {
      return [{type: 'drawer', height: bodyH * 0.5}, {type: 'drawer'}];
    }
    return [
      {type: 'drawer', height: Math.min(0.16, bodyH * 0.24)},
      {type: 'doors', count: w >= 0.55 ? 2 : 1},
    ];
  }

  /** Emits optional cabinet base/legs, crown molding, light rail, end panels, and island rear finish. */
  function emitCabinetTrimAndBase(
    parts: TaggedPart[],
    x0: number,
    x1: number,
    yBase: number,
    yBody0: number,
    yBody1: number,
    z0: number,
    z1: number,
    type: CabinetType,
    opts: CabinetOptions,
  ): void {
    const sep = 0.0005;
    const kickH = yBody0 - yBase;
    const kickD = num(opts.toeKickDepth, 0.076, 0, (z1 - z0) * 0.45);
    const baseStyle: CabinetBaseStyle =
      opts.baseStyle ??
      (type === 'upper' || type === 'bridge' || type === 'floating' ? 'none' : 'toe-kick');

    if (kickH > 0.005 && baseStyle !== 'none') {
      if (baseStyle === 'legs' || baseStyle === 'tapered-legs') {
        const inset = num(opts.legInset, 0.045, 0.02, Math.min((x1 - x0) * 0.3, (z1 - z0) * 0.3));
        const lxs = [x0 + inset, x1 - inset];
        const lzs = [z0 + inset, z1 - inset];
        for (const lx of lxs) {
          for (const lz of lzs) {
            if (baseStyle === 'tapered-legs') {
              parts.push({buf: rawCylinder(lx, yBase, lz, 0.012, 0.020, kickH - sep, 12, 'y'), slot: 'cabinet_box'});
            } else {
              parts.push({buf: rawBox(lx - 0.018, lx + 0.018, yBase, yBody0 - sep, lz - 0.018, lz + 0.018), slot: 'cabinet_box'});
            }
          }
        }
      } else {
        const kZ1 = baseStyle === 'plinth' ? z1 - 0.01 : z1 - kickD;
        const kZ0 = type === 'island' ? z0 + (baseStyle === 'plinth' ? 0.01 : kickD) : z0;
        if (kZ1 - kZ0 > 0.02) {
          parts.push({
            buf: rawBox(x0 + 0.001, x1 - 0.001, yBase, yBody0 - sep, kZ0, kZ1),
            slot: 'cabinet_box',
          });
        }
      }
    }

    // Applied decorative end panels
    const ep = opts.endPanels ?? 'none';
    if (ep !== 'none') {
      const epT = 0.018;
      if (ep === 'left' || ep === 'both') {
        parts.push({buf: rawBox(x0 - epT - sep, x0 - sep, yBody0, yBody1, z0, z1 + 0.02), slot: 'cabinet_front'});
      }
      if (ep === 'right' || ep === 'both') {
        parts.push({buf: rawBox(x1 + sep, x1 + epT + sep, yBody0, yBody1, z0, z1 + 0.02), slot: 'cabinet_front'});
      }
    }

    // Crown / architectural top molding
    if (opts.crownMolding) {
      const cm = typeof opts.crownMolding === 'object' ? opts.crownMolding : {};
      const cmH = num(cm.height, 0.075, 0.025, 0.22);
      const cmP = num(cm.projection, 0.045, 0.01, 0.14);
      const prof = cm.profile ?? 'flat-modern';
      const y0 = yBody1 + sep;
      if (prof === 'stepped') {
        parts.push({buf: rawBox(x0 - 0.01, x1 + 0.01, y0, y0 + cmH * 0.45, z0, z1 + cmP * 0.5), slot: 'cabinet_front'});
        parts.push({buf: rawBox(x0 - cmP * 0.5, x1 + cmP * 0.5, y0 + cmH * 0.45 + sep, y0 + cmH, z0, z1 + cmP), slot: 'cabinet_front'});
      } else if (prof === 'cove') {
        parts.push({buf: rawBeveledPanelXY(x0 - cmP * 0.4, x1 + cmP * 0.4, y0, y0 + cmH, z0, z1 + cmP, cmP * 0.35, 0.005), slot: 'cabinet_front'});
      } else {
        parts.push({buf: rawBox(x0, x1, y0, y0 + cmH, z0, z1 + 0.021), slot: 'cabinet_front'});
      }
    }

    // Under-cabinet light rail / LED valence
    if (opts.lightRail) {
      const lr = typeof opts.lightRail === 'object' ? opts.lightRail : {};
      const lrH = num(lr.height, 0.032, 0.015, 0.08);
      parts.push({buf: rawBox(x0, x1, yBody0 - lrH - sep, yBody0 - sep, z1 - 0.022, z1 + 0.019), slot: 'cabinet_front'});
    }
  }

  /** Emits a single cabinet module carcass + fronts in `[x0, x1]`, `y ∈ [yBase, yTop]`, `z ∈ [-d/2, +d/2]`. */
  function emitCabinetModule(
    parts: TaggedPart[],
    x0: number,
    x1: number,
    yBase: number,
    opts: CabinetOptions,
    skipCountertop: boolean,
  ): {yTop: number; depth: number} {
    const type = (opts.type ?? 'base') as CabinetType;
    const isWall = type === 'upper' || type === 'bridge' || type === 'floating';
    const defH =
      type === 'upper'
        ? 0.76
        : type === 'bridge'
          ? 0.38
          : type === 'floating'
            ? 0.48
            : type === 'tall' || type === 'appliance-tall'
              ? 2.13
              : 0.876;
    const defD =
      type === 'upper'
        ? 0.33
        : type === 'bridge'
          ? 0.61
          : type === 'floating'
            ? 0.45
            : type === 'island'
              ? 0.91
              : 0.61;
    const h = num(opts.height, defH, 0.2, 3.0);
    const d = num(opts.depth, defD, 0.18, 1.8);
    const mountClear = type === 'floating' ? num(opts.mountClearance, 0.22, 0, 1.4) : 0;
    const baseStyle: CabinetBaseStyle = opts.baseStyle ?? (isWall ? 'none' : 'toe-kick');
    const defKickH =
      baseStyle === 'none'
        ? 0
        : baseStyle === 'legs' || baseStyle === 'tapered-legs'
          ? num(opts.legHeight, 0.14, 0.05, 0.35)
          : 0.102;
    const kickH = num(opts.toeKickHeight, defKickH, 0, h * 0.45);
    const doorStyle = (opts.doorStyle ?? 'shaker') as CabinetDoorStyle;
    const stilesW = num(opts.stilesWidth, 0.055, 0.014, 0.12);
    const hardware = (opts.hardware ?? 'bar') as CabinetHardwareStyle;
    const doorHw = opts.doorHardware ?? hardware;
    const drawerHw = opts.drawerHardware ?? hardware;
    const construction = (opts.construction ?? 'frameless') as CabinetConstruction;
    const overlay = (opts.overlay ?? (construction === 'face-frame' ? 'partial' : 'full')) as CabinetOverlay;
    const isInset = overlay === 'inset' || overlay === 'beaded-inset';
    const reveal = num(opts.reveal, overlay === 'partial' ? 0.012 : 0.002, 0.001, 0.02);

    const z0 = -d * 0.5;
    const z1 = d * 0.5;
    const yFloor = yBase + mountClear;
    const yBody0 = yFloor + kickH;
    const yBody1 = yFloor + h;
    const sep = 0.0005;

    const frontExtra: FrontExtraOpts = {
      reveal,
      recessDepth: opts.recessDepth,
      fluteWidth: opts.fluteWidth,
      fluteDepth: opts.fluteDepth,
      mullions: opts.mullions,
      knobShape: opts.knobShape,
      barProfile: opts.barProfile,
      hardwareLength: opts.hardwareLength,
    };

    // --- Corner cabinet geometries (45° diagonal & 90° L-corner) ---
    if (type === 'corner-diagonal') {
      const armX = num(opts.armWidthX, Math.max(x1 - x0, 0.91), 0.6, 1.5);
      const armZ = num(opts.armWidthZ, armX, 0.6, 1.5);
      const halfX = armX * 0.5;
      const halfZ = armZ * 0.5;
      const sideD = Math.min(d, armX * 0.68, armZ * 0.68);
      // 5-vertex CCW pentagon (back-left, back-right, right-front, front-left, left-back)
      const poly: [number, number][] = [
        [-halfX, -halfZ],
        [halfX, -halfZ],
        [halfX, -halfZ + sideD],
        [-halfX + sideD, halfZ],
        [-halfX, halfZ],
      ];
      if (kickH > 0.005) {
        const kPoly: [number, number][] = [
          [-halfX + 0.002, -halfZ + 0.002],
          [halfX - 0.002, -halfZ + 0.002],
          [halfX - 0.002, -halfZ + sideD - 0.05],
          [-halfX + sideD - 0.05, halfZ - 0.002],
          [-halfX + 0.002, halfZ - 0.002],
        ];
        parts.push({buf: rawExtrudedPolyXZ(kPoly, yFloor, yBody0 - sep), slot: 'cabinet_box'});
      }
      parts.push({buf: rawExtrudedPolyXZ(poly, yBody0, yBody1), slot: 'cabinet_box'});
      // Diagonal door centered along the 45° front chord
      const pA = poly[2],
        pB = poly[3];
      const diagLen = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
      const midX = (pA[0] + pB[0]) * 0.5;
      const midZ = (pA[1] + pB[1]) * 0.5;
      const ang = Math.atan2(pB[0] - pA[0], pB[1] - pA[1]) + PI * 0.5;
      const dParts: TaggedPart[] = [];
      emitFrontPanel(
        dParts,
        -diagLen * 0.5,
        diagLen * 0.5,
        yBody0,
        yBody1,
        0,
        doorStyle,
        stilesW,
        doorHw,
        'right',
        false,
        resolveDoorHwPos(type, opts.hardwarePosition, yBody0, yFloor),
        frontExtra,
      );
      for (const dp of dParts) {
        rotateBufY(dp.buf, ang, 0, 0);
        translateBuf(dp.buf, midX, 0, midZ);
        parts.push(dp);
      }
      let yTop = yBody1;
      if (!skipCountertop && opts.countertop) {
        const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
        const ctT = num(ct.thickness, 0.038, 0.012, 0.12);
        const oh = num(ct.frontOverhang, 0.025, 0, 0.15);
        const ctPoly: [number, number][] = [
          [-halfX, -halfZ],
          [halfX, -halfZ],
          [halfX, -halfZ + sideD + oh],
          [-halfX + sideD + oh, halfZ],
          [-halfX, halfZ],
        ];
        parts.push({buf: rawExtrudedPolyXZ(ctPoly, yBody1 + sep, yBody1 + sep + ctT), slot: 'countertop'});
        yTop = yBody1 + sep + ctT;
      }
      return {yTop, depth: armZ};
    }

    if (type === 'corner-l') {
      const armX = num(opts.armWidthX, Math.max(x1 - x0, 0.91), 0.65, 1.5);
      const armZ = num(opts.armWidthZ, armX, 0.65, 1.5);
      const halfX = armX * 0.5;
      const halfZ = armZ * 0.5;
      const wingD = Math.min(d, armX * 0.65, armZ * 0.65);
      const lPoly: [number, number][] = [
        [-halfX, -halfZ],
        [halfX, -halfZ],
        [halfX, -halfZ + wingD],
        [-halfX + wingD, -halfZ + wingD],
        [-halfX + wingD, halfZ],
        [-halfX, halfZ],
      ];
      if (kickH > 0.005) {
        const kOff = 0.06;
        const kPoly: [number, number][] = [
          [-halfX + 0.002, -halfZ + 0.002],
          [halfX - 0.002, -halfZ + 0.002],
          [halfX - 0.002, -halfZ + wingD - kOff],
          [-halfX + wingD - kOff, -halfZ + wingD - kOff],
          [-halfX + wingD - kOff, halfZ - 0.002],
          [-halfX + 0.002, halfZ - 0.002],
        ];
        parts.push({buf: rawExtrudedPolyXZ(kPoly, yFloor, yBody0 - sep), slot: 'cabinet_box'});
      }
      parts.push({buf: rawExtrudedPolyXZ(lPoly, yBody0, yBody1), slot: 'cabinet_box'});
      const hwPos = resolveDoorHwPos(type, opts.hardwarePosition, yBody0, yFloor);
      // Inside wing A (+Z facing)
      emitFrontPanel(parts, -halfX + wingD + 0.002, halfX, yBody0, yBody1, -halfZ + wingD, doorStyle, stilesW, doorHw, 'left', false, hwPos, frontExtra);
      // Inside wing B (+X facing, rotated +90deg around Y)
      const wingBParts: TaggedPart[] = [];
      const wingBW = halfZ - (-halfZ + wingD) - 0.002;
      emitFrontPanel(wingBParts, -wingBW * 0.5, wingBW * 0.5, yBody0, yBody1, 0, doorStyle, stilesW, doorHw, 'right', false, hwPos, frontExtra);
      const bCz = (-halfZ + wingD + 0.002 + halfZ) * 0.5;
      for (const wp of wingBParts) {
        rotateBufY(wp.buf, PI * 0.5, 0, 0);
        translateBuf(wp.buf, -halfX + wingD, 0, bCz);
        parts.push(wp);
      }
      let yTop = yBody1;
      if (!skipCountertop && opts.countertop) {
        const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
        const ctT = num(ct.thickness, 0.038, 0.012, 0.12);
        const oh = num(ct.frontOverhang, 0.025, 0, 0.12);
        const ctPoly: [number, number][] = [
          [-halfX, -halfZ],
          [halfX, -halfZ],
          [halfX, -halfZ + wingD + oh],
          [-halfX + wingD + oh, -halfZ + wingD + oh],
          [-halfX + wingD + oh, halfZ],
          [-halfX, halfZ],
        ];
        parts.push({buf: rawExtrudedPolyXZ(ctPoly, yBody1 + sep, yBody1 + sep + ctT), slot: 'countertop'});
        yTop = yBody1 + sep + ctT;
      }
      return {yTop, depth: armZ};
    }

    // Standard rectangular module base & trim
    emitCabinetTrimAndBase(parts, x0, x1, yFloor, yBody0, yBody1, z0, z1, type, opts);

    // Optional apron-front farmhouse sink notch at top of `sink-base`
    const apronCutH =
      type === 'sink-base' ? num(opts.apronCutoutHeight, 0, 0, (yBody1 - yBody0) * 0.45) : 0;
    const effBodyTop = yBody1 - apronCutH;
    const bodyH = Math.max(0.1, effBodyTop - yBody0);

    // Resolve front stack
    const rawFronts = resolveCabinetFronts(opts, type, x1 - x0, bodyH);

    // Allocate heights top-to-bottom
    let fixedSum = 0;
    let flexCount = 0;
    for (const f of rawFronts) {
      if (f.height !== undefined && Number(f.height) > 0) fixedSum += Number(f.height);
      else flexCount++;
    }
    const scale = fixedSum > bodyH * 0.98 && fixedSum > 0 ? (bodyH * 0.98) / fixedSum : 1;
    const remH = Math.max(0.02, bodyH - fixedSum * scale);
    const flexH = flexCount > 0 ? remH / flexCount : 0;

    const hasRecessedRow = rawFronts.some(
      (f) => f.type === 'open' || f.type === 'appliance-cutout',
    );
    const rowBounds: Array<{f: CabinetFrontSpec; y0: number; y1: number}> = [];
    let curY = effBodyTop;
    for (const f of rawFronts) {
      const fh =
        f.height !== undefined && Number(f.height) > 0
          ? Number(f.height) * scale
          : flexH;
      const rowY0 = Math.max(yBody0, curY - fh);
      const rowY1 = curY;
      curY = rowY0;
      rowBounds.push({f, y0: rowY0, y1: rowY1});
    }

    // Carcass box: solid when all rows are closed; hollow open/appliance bays when present
    const cx0 = x0 + sep;
    const cx1 = x1 - sep;
    const carcassZ1 = isInset ? z1 - 0.022 : z1;
    if (!hasRecessedRow) {
      parts.push({
        buf: rawBox(cx0, cx1, yBody0, effBodyTop, z0, carcassZ1),
        slot: 'cabinet_box',
      });
    } else {
      for (let ri = 0; ri < rowBounds.length; ri++) {
        const rb = rowBounds[ri];
        const segY0 = ri === rowBounds.length - 1 ? yBody0 : rb.y0 + sep;
        const segY1 = rb.y1 - (ri === 0 ? 0 : sep);
        if (segY1 - segY0 < 0.01) continue;
        if (rb.f.type === 'open' || rb.f.type === 'appliance-cutout') {
          const defShelves =
            rb.f.type === 'appliance-cutout'
              ? 0
              : segY1 - segY0 >= 0.9
                ? 2
                : segY1 - segY0 >= 0.45
                  ? 1
                  : 0;
          const nShelves =
            rb.f.shelves !== undefined ? intNum(rb.f.shelves, defShelves, 0, 6) : defShelves;
          const nDivs = rb.f.dividers !== undefined ? intNum(rb.f.dividers, 0, 0, 4) : 0;
          emitOpenBayBox(parts, cx0, cx1, segY0, segY1, z0, z1, nShelves, nDivs);
        } else {
          parts.push({buf: rawBox(cx0, cx1, segY0, segY1, z0, carcassZ1), slot: 'cabinet_box'});
        }
      }
    }
    // If apron-front sink cutout is active, emit side support wings & rear box behind the sink apron
    if (apronCutH > 0.01) {
      const sideT = 0.022;
      parts.push({buf: rawBox(cx0, cx0 + sideT, effBodyTop + sep, yBody1, z0, z1), slot: 'cabinet_box'});
      parts.push({buf: rawBox(cx1 - sideT, cx1, effBodyTop + sep, yBody1, z0, z1), slot: 'cabinet_box'});
      parts.push({buf: rawBox(cx0 + sideT + sep, cx1 - sideT - sep, effBodyTop + sep, yBody1, z0, z0 + 0.04), slot: 'cabinet_box'});
    }

    // Face-frame / inset outer frame stiles & rails
    const ffW = construction === 'face-frame' || isInset ? 0.036 : 0;
    if (ffW > 0) {
      const fz0 = isInset ? carcassZ1 + sep : z1 + sep;
      const fz1 = fz0 + 0.020;
      parts.push({buf: rawBox(x0, x0 + ffW, yBody0, effBodyTop, fz0, fz1), slot: 'cabinet_front'});
      parts.push({buf: rawBox(x1 - ffW, x1, yBody0, effBodyTop, fz0, fz1), slot: 'cabinet_front'});
      const fxA = x0 + ffW + sep,
        fxB = x1 - ffW - sep;
      if (fxB - fxA > 0.01) {
        parts.push({buf: rawBox(fxA, fxB, effBodyTop - ffW, effBodyTop, fz0, fz1), slot: 'cabinet_front'});
        parts.push({buf: rawBox(fxA, fxB, yBody0, yBody0 + ffW, fz0, fz1), slot: 'cabinet_front'});
      }
    }

    // Blind corner split
    let frontX0 = isInset ? x0 + ffW + 0.002 : x0;
    let frontX1 = isInset ? x1 - ffW - 0.002 : x1;
    if (type === 'corner-blind' && frontX1 - frontX0 > 0.4) {
      const bw = num(opts.blindWidth, (frontX1 - frontX0) * 0.46, 0.2, (frontX1 - frontX0) - 0.25);
      if (opts.blindSide === 'right') {
        parts.push({buf: rawBox(frontX1 - bw + 0.002, frontX1 - 0.002, yBody0 + 0.002, effBodyTop - 0.002, z1 + 0.002, z1 + 0.018), slot: 'cabinet_front'});
        frontX1 -= bw;
      } else {
        parts.push({buf: rawBox(frontX0 + 0.002, frontX0 + bw - 0.002, yBody0 + 0.002, effBodyTop - 0.002, z1 + 0.002, z1 + 0.018), slot: 'cabinet_front'});
        frontX0 += bw;
      }
    }

    const emitSpecInRect = (
      spec: CabinetFrontSpec,
      rx0: number,
      rx1: number,
      ry0: number,
      ry1: number,
      zFrontFace: number,
    ) => {
      if (spec.type === 'open' || spec.type === 'appliance-cutout' || ry1 - ry0 < 0.02 || rx1 - rx0 < 0.02) {
        return;
      }
      const fStyle = spec.doorStyle ?? doorStyle;
      const cellExtra: FrontExtraOpts = {
        ...frontExtra,
        mullions: spec.mullions ?? opts.mullions,
        isLiftUp: spec.liftUp === true,
        insetZ: isInset ? carcassZ1 + sep : undefined,
      };
      if (spec.type === 'split' && Array.isArray(spec.columns) && spec.columns.length > 0) {
        const cols = spec.columns.slice(0, 6);
        const totalFrac = cols.reduce((s, c) => s + (c.widthFraction && c.widthFraction > 0 ? c.widthFraction : 1), 0);
        let cx = rx0;
        for (const col of cols) {
          const frac = (col.widthFraction && col.widthFraction > 0 ? col.widthFraction : 1) / totalFrac;
          const cw = (rx1 - rx0) * frac;
          emitSpecInRect(col, cx, cx + cw, ry0, ry1, zFrontFace);
          cx += cw;
        }
        return;
      }
      if (spec.type === 'drawer' || spec.type === 'false-drawer') {
        const hw = spec.hardware ?? (spec.type === 'false-drawer' ? (drawerHw === 'none' ? 'none' : drawerHw) : drawerHw);
        emitFrontPanel(parts, rx0, rx1, ry0, ry1, zFrontFace, fStyle, stilesW, hw, 'center', true, 'middle', cellExtra);
      } else if (spec.type === 'pull-out') {
        const hw = spec.hardware ?? doorHw;
        emitFrontPanel(parts, rx0, rx1, ry0, ry1, zFrontFace, fStyle, stilesW, hw, 'center', false, 'top', cellExtra);
      } else {
        const count = spec.liftUp ? 1 : intNum(spec.count, rx1 - rx0 >= 0.55 ? 2 : 1, 1, 4);
        const leafW = (rx1 - rx0) / count;
        const hwPos = resolveDoorHwPos(type, opts.hardwarePosition, ry0, yFloor);
        const hw = spec.hardware ?? doorHw;
        for (let li = 0; li < count; li++) {
          const lx0 = rx0 + li * leafW;
          const lx1 = lx0 + leafW;
          const hwSide: 'left' | 'right' | 'center' = spec.liftUp
            ? 'center'
            : count === 1
              ? spec.hinge === 'right'
                ? 'left'
                : 'right'
              : li < count / 2
                ? 'right'
                : 'left';
          emitFrontPanel(parts, lx0, lx1, ry0, ry1, zFrontFace, fStyle, stilesW, hw, hwSide, false, hwPos, cellExtra);
        }
      }
    };

    const frontZFace = construction === 'face-frame' && !isInset ? z1 + 0.020 : z1;
    for (const {f, y0: rowY0, y1: rowY1} of rowBounds) {
      const fyA = isInset ? Math.max(yBody0 + ffW + 0.002, rowY0) : rowY0;
      const fyB = isInset ? Math.min(effBodyTop - ffW - 0.002, rowY1) : rowY1;
      emitSpecInRect(f, frontX0, frontX1, fyA, fyB, frontZFace);
    }

    // Island rear fronts or decorative back paneling
    if (type === 'island') {
      if (Array.isArray(opts.backFronts) && opts.backFronts.length > 0) {
        const bParts: TaggedPart[] = [];
        const bFronts = opts.backFronts.slice(0, MAX_FRONTS);
        const bRowH = bodyH / bFronts.length;
        let by = yBody1;
        for (const bf of bFronts) {
          const by0 = Math.max(yBody0, by - (bf.height ?? bRowH));
          if (bf.type === 'drawer') {
            emitFrontPanel(bParts, x0, x1, by0, by, 0, bf.doorStyle ?? doorStyle, stilesW, bf.hardware ?? drawerHw, 'center', true, 'middle', frontExtra);
          } else if (bf.type === 'doors') {
            const cnt = intNum(bf.count, x1 - x0 >= 0.55 ? 2 : 1, 1, 4);
            const lw = (x1 - x0) / cnt;
            for (let li = 0; li < cnt; li++) {
              emitFrontPanel(bParts, x0 + li * lw, x0 + (li + 1) * lw, by0, by, 0, bf.doorStyle ?? doorStyle, stilesW, bf.hardware ?? doorHw, li < cnt / 2 ? 'right' : 'left', false, 'top', frontExtra);
            }
          }
          by = by0;
        }
        const midX = (x0 + x1) * 0.5;
        for (const bp of bParts) {
          rotateBufY(bp.buf, PI, midX, 0);
          translateBuf(bp.buf, 0, 0, z0);
          parts.push(bp);
        }
      } else if (opts.backPanelStyle && opts.backPanelStyle !== 'plain') {
        const bParts: TaggedPart[] = [];
        const panels = Math.max(1, Math.round((x1 - x0) / 0.55));
        const pw = (x1 - x0) / panels;
        for (let pi = 0; pi < panels; pi++) {
          emitFrontPanel(bParts, x0 + pi * pw, x0 + (pi + 1) * pw, yBody0, yBody1, 0, opts.backPanelStyle, stilesW, 'none', 'center', false, 'top', frontExtra);
        }
        const midX = (x0 + x1) * 0.5;
        for (const bp of bParts) {
          rotateBufY(bp.buf, PI, midX, 0);
          translateBuf(bp.buf, 0, 0, z0);
          parts.push(bp);
        }
      }
    }

    // Optional countertop on single cabinet
    let yTop = yBody1;
    if (!skipCountertop && opts.countertop) {
      const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
      yTop = emitCountertop(parts, x0, x1, yBody1, z0, z1, ct, type === 'island');
    }
    return {yTop, depth: d};
  }

  /** Emits a watertight countertop slab with edge profile, waterfall sides, backsplash & side-splashes. */
  function emitCountertop(
    parts: TaggedPart[],
    x0: number,
    x1: number,
    yBase: number,
    z0: number,
    z1: number,
    ct: CountertopOptions,
    isIsland: boolean,
  ): number {
    const sep = 0.0005;
    const thick = num(ct.thickness, 0.038, 0.012, 0.15);
    const frontOh = num(ct.frontOverhang, 0.035, 0, 0.35);
    const sideOh = num(ct.sideOverhang, 0.015, 0, 0.35);
    const backOh = num(ct.backOverhang, isIsland ? 0.25 : 0, 0, 0.45);
    const cx0 = x0 - sideOh;
    const cx1 = x1 + sideOh;
    const cz0 = z0 - backOh;
    const cz1 = z1 + frontOh;
    const cy0 = yBase + sep;
    const cy1 = cy0 + thick;
    const cutouts = Array.isArray(ct.cutouts) ? ct.cutouts : [];
    parts.push({
      buf: rawCountertopSlab(cx0, cx1, cy0, cy1, cz0, cz1, cutouts),
      slot: 'countertop',
    });

    // Edge profiles along front edge (`cz1`)
    const profile = ct.edgeProfile ?? 'square';
    if (profile === 'bullnose' || profile === 'half-bullnose') {
      const r = thick * (profile === 'bullnose' ? 0.48 : 0.42);
      const cy = profile === 'bullnose' ? (cy0 + cy1) * 0.5 : cy1 - r;
      parts.push({buf: rawCylinder(cx0, cy, cz1 + sep, r, r, cx1 - cx0, 12, 'x'), slot: 'countertop'});
    } else if (profile === 'beveled' || profile === 'eased') {
      const bev = profile === 'beveled' ? Math.min(0.012, thick * 0.35) : 0.004;
      parts.push({buf: rawBeveledPanelXY(cx0, cx1, cy0, cy1, cz1 + sep, cz1 + sep + bev, 0.001, bev * 0.75), slot: 'countertop'});
    } else if (profile === 'ogee') {
      const h2 = thick * 0.5;
      parts.push({buf: rawBox(cx0, cx1, cy0, cy0 + h2, cz1 + sep, cz1 + sep + 0.014), slot: 'countertop'});
      parts.push({buf: rawBeveledPanelXY(cx0, cx1, cy0 + h2 + sep, cy1, cz1 + sep, cz1 + sep + 0.009, 0.001, 0.004), slot: 'countertop'});
    } else if (profile === 'mitered-apron') {
      const drop = Math.max(0.035, thick * 1.1);
      const apT = 0.022;
      parts.push({buf: rawBox(cx0, cx1, cy0 - drop - sep, cy0 - sep, cz1 - apT, cz1), slot: 'countertop'});
      parts.push({buf: rawBox(cx0, cx0 + apT, cy0 - drop - sep, cy0 - sep, cz0, cz1 - apT - sep), slot: 'countertop'});
      parts.push({buf: rawBox(cx1 - apT, cx1, cy0 - drop - sep, cy0 - sep, cz0, cz1 - apT - sep), slot: 'countertop'});
    }

    // Mitered floor-reaching waterfall side slabs
    const wf = ct.waterfall ?? 'none';
    if (wf !== 'none') {
      const wfH = num(ct.waterfallHeight, yBase, 0.1, 1.4);
      const wfY0 = Math.max(0, cy0 - wfH);
      const wfY1 = cy0 - sep;
      if (wfY1 - wfY0 > 0.02) {
        if (wf === 'left' || wf === 'both') {
          parts.push({buf: rawBox(cx0, cx0 + thick, wfY0, wfY1, cz0, cz1), slot: 'countertop'});
        }
        if (wf === 'right' || wf === 'both') {
          parts.push({buf: rawBox(cx1 - thick, cx1, wfY0, wfY1, cz0, cz1), slot: 'countertop'});
        }
      }
    }

    // Backsplash & optional side-splash returns
    const bsSlot = ct.separateBacksplash ? 'backsplash' : 'countertop';
    const bsH = num(ct.backsplashHeight, 0, 0, 0.8);
    if (bsH > 0.005) {
      const bsT = num(ct.backsplashThickness, 0.018, 0.006, 0.05);
      parts.push({
        buf: rawBox(cx0, cx1, cy1 + sep, cy1 + sep + bsH, cz0, cz0 + bsT),
        slot: bsSlot,
      });
      const ss = ct.sideSplash ?? 'none';
      if (ss === 'left' || ss === 'both') {
        parts.push({
          buf: rawBox(cx0, cx0 + bsT, cy1 + sep, cy1 + sep + bsH, cz0 + bsT + sep, cz1),
          slot: bsSlot,
        });
      }
      if (ss === 'right' || ss === 'both') {
        parts.push({
          buf: rawBox(cx1 - bsT, cx1, cy1 + sep, cy1 + sep + bsH, cz0 + bsT + sep, cz1),
          slot: bsSlot,
        });
      }
    }
    return cy1;
  }

  /** Emits a watertight faucet at `(fx, fy, fz)` facing `+Z`. */
  function emitFaucetParts(
    parts: TaggedPart[],
    fx: number,
    fy: number,
    fz: number,
    opts: FaucetOptions,
  ): void {
    const style = (opts.style ?? 'gooseneck') as 'gooseneck' | 'low-arc' | 'wall-mount';
    const defH = style === 'gooseneck' ? 0.34 : style === 'low-arc' ? 0.16 : 0.12;
    const h = num(opts.height, defH, 0.06, 0.65);
    const reach = num(opts.reach, style === 'gooseneck' ? 0.21 : 0.16, 0.08, 0.42);
    const handles = intNum(opts.handles, 1, 1, 2);
    const baseR = num(opts.baseRadius, 0.024, 0.012, 0.05);
    const segs = intNum(opts.segments, 16, 8, 32);
    const tubeR = clamp(baseR * 0.46, 0.007, 0.018);

    if (style === 'wall-mount') {
      // Back escutcheon plate
      const plateW = handles === 2 ? 0.22 : 0.08;
      parts.push({
        buf: rawBox(fx - plateW * 0.5, fx + plateW * 0.5, fy - 0.032, fy + 0.032, fz, fz + 0.012),
        slot: 'metal',
      });
      const spoutPts: [number, number, number][] = [
        [fx, fy, fz + 0.013],
        [fx, fy, fz + reach * 0.72],
        [fx, fy - 0.01, fz + reach * 0.92],
        [fx, fy - 0.045, fz + reach],
      ];
      parts.push({buf: rawTube(spoutPts, tubeR, segs), slot: 'metal'});
      if (handles === 2) {
        for (const sx of [-0.075, 0.075]) {
          parts.push({buf: rawCylinder(fx + sx, fy, fz + 0.013, 0.014, 0.014, 0.045, segs, 'z'), slot: 'metal'});
          parts.push({buf: rawBox(fx + sx - 0.008, fx + sx + 0.008, fy - 0.006, fy + 0.048, fz + 0.045, fz + 0.059), slot: 'metal'});
        }
      } else {
        parts.push({buf: rawCylinder(fx, fy + 0.033, fz + 0.013, 0.012, 0.012, 0.035, segs, 'z'), slot: 'metal'});
      }
      return;
    }

    // Deck base flange
    parts.push({buf: rawCylinder(fx, fy, fz, baseR, baseR * 0.85, 0.018, segs, 'y'), slot: 'metal'});
    if (style === 'gooseneck') {
      const stemH = Math.max(0.06, h - reach * 0.5);
      const rArc = reach * 0.5;
      const pts: [number, number, number][] = [[fx, fy + 0.019, fz], [fx, fy + stemH, fz]];
      const arcSteps = 10;
      for (let i = 1; i <= arcSteps; i++) {
        const a = PI - (i / arcSteps) * PI;
        pts.push([fx, fy + stemH + Math.sin(a) * rArc, fz + rArc + Math.cos(a) * rArc]);
      }
      pts.push([fx, fy + stemH - 0.035, fz + reach]);
      parts.push({buf: rawTube(pts, tubeR, segs), slot: 'metal'});
    } else {
      // Low-arc angled spout
      const pts: [number, number, number][] = [
        [fx, fy + 0.019, fz],
        [fx, fy + h * 0.65, fz + reach * 0.15],
        [fx, fy + h, fz + reach * 0.65],
        [fx, fy + h * 0.82, fz + reach],
      ];
      parts.push({buf: rawTube(pts, tubeR, segs), slot: 'metal'});
    }

    // Handle(s)
    if (handles === 1) {
      const hx = fx + baseR + 0.012;
      parts.push({buf: rawCylinder(fx + baseR * 0.7, fy + 0.055, fz, 0.008, 0.008, 0.028, 10, 'x'), slot: 'metal'});
      parts.push({buf: rawCylinder(hx + 0.014, fy + 0.042, fz, 0.007, 0.006, 0.075, 10, 'y'), slot: 'metal'});
    } else {
      for (const sx of [-0.10, 0.10]) {
        parts.push({buf: rawCylinder(fx + sx, fy, fz, 0.018, 0.015, 0.045, segs, 'y'), slot: 'metal'});
        const lx0 = sx < 0 ? fx + sx - 0.045 : fx + sx - 0.008;
        const lx1 = sx < 0 ? fx + sx + 0.008 : fx + sx + 0.045;
        parts.push({buf: rawBox(lx0, lx1, fy + 0.046, fy + 0.058, fz - 0.008, fz + 0.008), slot: 'metal'});
      }
    }
  }

  /** Emits a watertight sink basin at `(sx, yTop, sz)` (extending downward from `yTop` by `h`, or upward for vessel). */
  function emitSinkParts(
    parts: TaggedPart[],
    sx: number,
    yRef: number,
    sz: number,
    opts: SinkOptions,
  ): void {
    const style = (opts.style ?? 'undermount') as 'undermount' | 'drop-in' | 'apron-front' | 'vessel';
    const shape = (opts.shape ?? 'rect') as 'rect' | 'oval';
    const w = num(opts.width, style === 'vessel' ? 0.42 : 0.56, 0.22, 1.3);
    const d = num(opts.depth, style === 'vessel' ? 0.42 : 0.42, 0.22, 0.75);
    const h = num(opts.height, style === 'vessel' ? 0.14 : 0.20, 0.08, 0.35);
    const rimW = num(opts.rimWidth, style === 'drop-in' ? 0.032 : 0.022, 0.01, 0.06);
    const wallT = num(opts.wallThickness, 0.016, 0.008, 0.04);
    const bowls = intNum(opts.bowls, 1, 1, 2);
    const segs = intNum(opts.segments, 24, 12, MAX_SEGS);

    const yBot = style === 'vessel' ? yRef : yRef - h;
    const yTop = style === 'vessel' ? yRef + h : yRef;
    const yFloor = yBot + Math.max(0.015, wallT);
    const rx = w * 0.5,
      rz = d * 0.5;
    const crOuter = shape === 'oval' ? Math.min(rx, rz) : Math.min(0.03, rx * 0.25, rz * 0.25);
    const crInner = Math.max(0.01, crOuter - wallT);

    if (bowls === 1) {
      const oBot =
        shape === 'oval'
          ? makePlanLoop(sx, sz, rx * (style === 'vessel' ? 0.72 : 0.92), rz * (style === 'vessel' ? 0.72 : 0.92), 0, segs)
          : makePlanLoop(sx, sz, rx, rz, crOuter, segs);
      const oTop =
        shape === 'oval'
          ? makePlanLoop(sx, sz, rx, rz, 0, segs)
          : makePlanLoop(sx, sz, rx, rz, crOuter, segs);
      const irx = Math.max(0.05, rx - rimW);
      const irz = Math.max(0.05, rz - rimW);
      const iTop =
        shape === 'oval'
          ? makePlanLoop(sx, sz, irx, irz, 0, segs)
          : makePlanLoop(sx, sz, irx, irz, crInner, segs);
      const iBot =
        shape === 'oval'
          ? makePlanLoop(sx, sz, irx * 0.78, irz * 0.78, 0, segs)
          : makePlanLoop(sx, sz, irx * 0.92, irz * 0.92, crInner * 0.8, segs);
      parts.push({buf: rawHollowBasin(oBot, oTop, iTop, iBot, yBot, yFloor, yTop, sx, sz), slot: 'ceramic'});
      // Chrome drain flange
      parts.push({buf: rawCylinder(sx, yFloor + 0.0005, sz, 0.028, 0.028, 0.005, 16, 'y'), slot: 'metal'});
    } else {
      // Double bowl sink (rectangular or oval: 2 side-by-side basins with thin divider gap)
      const bw = (w - 0.02) * 0.5;
      for (const side of [-1, 1]) {
        const bx = sx + side * (bw * 0.5 + 0.005);
        const brx = bw * 0.5;
        const irx = Math.max(0.04, brx - rimW);
        const irz = Math.max(0.04, rz - rimW);
        const oBot =
          shape === 'oval'
            ? makePlanLoop(bx, sz, brx * 0.9, rz * 0.9, 0, segs)
            : makePlanLoop(bx, sz, brx, rz, 0.02, segs);
        const oTop =
          shape === 'oval'
            ? makePlanLoop(bx, sz, brx, rz, 0, segs)
            : makePlanLoop(bx, sz, brx, rz, 0.02, segs);
        const iTop =
          shape === 'oval'
            ? makePlanLoop(bx, sz, irx, irz, 0, segs)
            : makePlanLoop(bx, sz, irx, irz, 0.012, segs);
        const iBot =
          shape === 'oval'
            ? makePlanLoop(bx, sz, irx * 0.8, irz * 0.8, 0, segs)
            : makePlanLoop(bx, sz, irx, irz, 0.012, segs);
        parts.push({buf: rawHollowBasin(oBot, oTop, iTop, iBot, yBot, yFloor, yTop, bx, sz), slot: 'ceramic'});
        parts.push({buf: rawCylinder(bx, yFloor + 0.0005, sz, 0.028, 0.028, 0.005, 16, 'y'), slot: 'metal'});
      }
    }

    if (style === 'drop-in') {
      // Proud rolled perimeter rim lip (separated 0.5mm vertically)
      const lipW = rx + 0.018;
      const lipD = rz + 0.018;
      const oL = makePlanLoop(sx, sz, lipW, lipD, shape === 'oval' ? 0 : 0.03, segs);
      const iL = makePlanLoop(sx, sz, Math.max(0.05, rx - rimW), Math.max(0.05, rz - rimW), shape === 'oval' ? 0 : 0.015, segs);
      parts.push({buf: rawHollowBasin(oL, oL, iL, iL, yTop + 0.0005, yTop + 0.003, yTop + 0.012, sx, sz), slot: 'ceramic'});
    } else if (style === 'apron-front') {
      // Proud farmhouse apron front panel
      parts.push({
        buf: rawBox(sx - rx - 0.005, sx + rx + 0.005, yBot - 0.02, yTop + 0.004, sz + rz + 0.002, sz + rz + 0.038),
        slot: 'ceramic',
      });
    }
  }

  // --- Helper: Architectural interior clearance standards (NKBA / ADA / Metric EU) ---
  function standardClearances(
    standard: InteriorClearanceStandard = 'nkba',
  ): InteriorClearanceSpec {
    if (standard === 'ada') {
      return Object.freeze({
        standard: 'ada',
        kitchenBaseHeight: 0.864,
        kitchenBaseDepth: 0.610,
        countertopThickness: 0.038,
        toeKickHeight: 0.229,
        toeKickDepth: 0.152,
        upperBottomY: 1.219,
        upperDepth: 0.330,
        vanityHeight: 0.864,
        vanityDepth: 0.559,
        toiletRoughIn: 0.305,
        toiletSideClearance: 0.457,
        showerMinWidth: 0.914,
        aisleMinWidth: 1.067,
        kneeClearanceHeight: 0.686,
        toiletSeatHeight: 0.457,
        turningDiameter: 1.524,
        grabBarHeight: 0.864,
      });
    }
    if (standard === 'metric-eu') {
      return Object.freeze({
        standard: 'metric-eu',
        kitchenBaseHeight: 0.900,
        kitchenBaseDepth: 0.600,
        countertopThickness: 0.030,
        toeKickHeight: 0.100,
        toeKickDepth: 0.070,
        upperBottomY: 1.400,
        upperDepth: 0.350,
        vanityHeight: 0.850,
        vanityDepth: 0.500,
        toiletRoughIn: 0.180,
        toiletSideClearance: 0.400,
        showerMinWidth: 0.900,
        aisleMinWidth: 1.200,
        moduleGrid: 0.600,
      });
    }
    return Object.freeze({
      standard: 'nkba',
      kitchenBaseHeight: 0.914,
      kitchenBaseDepth: 0.610,
      countertopThickness: 0.038,
      toeKickHeight: 0.102,
      toeKickDepth: 0.076,
      upperBottomY: 1.372,
      upperDepth: 0.330,
      vanityHeight: 0.864,
      vanityDepth: 0.559,
      toiletRoughIn: 0.305,
      toiletSideClearance: 0.381,
      showerMinWidth: 0.914,
      aisleMinWidth: 1.067,
    });
  }

  // --- 1. CabinetGeometry ---
  class CabinetGeometry extends BufferGeometryBase {
    constructor(opts: CabinetOptions = {}) {
      super();
      const w = num(opts.width, 0.60, 0.15, 2.4);
      const parts: TaggedPart[] = [];
      emitCabinetModule(parts, -w * 0.5, w * 0.5, 0, opts, false);
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  /** Emits one linear run leg (cabinets, gaps, fillers, end-panels & segmented countertops). */
  function emitRunLeg(
    parts: TaggedPart[],
    rawMods: readonly CabinetRunModuleSpec[],
    opts: CabinetRunOptions,
    align: 'center' | 'left',
  ): {totalW: number; maxTop: number; maxDepth: number; startX: number} {
    const runType = (opts.type ?? 'base') as CabinetType;
    const defH =
      runType === 'upper'
        ? 0.76
        : runType === 'bridge'
          ? 0.38
          : runType === 'floating'
            ? 0.48
            : runType === 'tall' || runType === 'appliance-tall'
              ? 2.13
              : 0.876;
    const defD = runType === 'upper' ? 0.33 : runType === 'island' ? 0.91 : 0.61;
    const widths = rawMods.map((m) => {
      const k = (m as {kind?: string})?.kind;
      if (k === 'end-panel') return num(m?.width, 0.02, 0.01, 0.12);
      if (k === 'filler') return num(m?.width, 0.075, 0.015, 0.4);
      if (k === 'gap') return num(m?.width, 0.61, 0.15, 2.4);
      return num(m?.width, 0.60, 0.15, 2.4);
    });
    const totalW = widths.reduce((a, b) => a + b, 0);
    const startX = align === 'left' ? 0 : -totalW * 0.5;
    let curX = startX;
    let maxTop = num(opts.height, defH, 0.2, 3.0);
    let maxDepth = num(opts.depth, defD, 0.18, 1.8);
    const ctSpans: Array<{x0: number; x1: number}> = [];
    let spanStart = startX;
    let spanHasAny = false;

    for (let i = 0; i < rawMods.length; i++) {
      const m = (rawMods[i] || {}) as CabinetRunModuleSpec;
      const mw = widths[i];
      const kind = (m as {kind?: string}).kind ?? 'cabinet';
      if (kind === 'gap') {
        const g = m as {kind: 'gap'; width: number; splitCountertop?: boolean};
        if (g.splitCountertop) {
          if (spanHasAny && curX - spanStart > 0.02) ctSpans.push({x0: spanStart, x1: curX});
          spanStart = curX + mw;
          spanHasAny = false;
        } else {
          spanHasAny = true;
        }
        curX += mw;
        continue;
      }
      if (kind === 'filler') {
        const fh = num(m.height, maxTop, 0.15, 3.0);
        const kickH = runType === 'upper' || runType === 'bridge' ? 0 : num(opts.toeKickHeight, 0.102, 0, fh * 0.4);
        parts.push({
          buf: rawBox(curX + 0.0005, curX + mw - 0.0005, kickH, fh, maxDepth * 0.5 - 0.02, maxDepth * 0.5 + 0.02),
          slot: 'cabinet_front',
        });
        spanHasAny = true;
        curX += mw;
        continue;
      }
      if (kind === 'end-panel') {
        const eh = num(m.height, maxTop, 0.15, 3.0);
        parts.push({
          buf: rawBox(curX + 0.0005, curX + mw - 0.0005, 0, eh, -maxDepth * 0.5, maxDepth * 0.5 + 0.02),
          slot: 'cabinet_front',
        });
        spanHasAny = true;
        curX += mw;
        continue;
      }
      const cm = m as CabinetOptions;
      const merged: CabinetOptions = {
        ...cm,
        type: cm.type ?? runType,
        width: mw,
        height: cm.height ?? opts.height,
        depth: cm.depth ?? opts.depth,
        toeKickHeight: cm.toeKickHeight ?? opts.toeKickHeight,
        toeKickDepth: cm.toeKickDepth ?? opts.toeKickDepth,
        construction: cm.construction ?? opts.construction,
        overlay: cm.overlay ?? opts.overlay,
        baseStyle: cm.baseStyle ?? opts.baseStyle,
        doorStyle: cm.doorStyle ?? opts.doorStyle,
        stilesWidth: cm.stilesWidth ?? opts.stilesWidth,
        hardware: cm.hardware ?? opts.hardware,
        doorHardware: cm.doorHardware ?? opts.doorHardware,
        drawerHardware: cm.drawerHardware ?? opts.drawerHardware,
        knobShape: cm.knobShape ?? opts.knobShape,
        barProfile: cm.barProfile ?? opts.barProfile,
        hardwareLength: cm.hardwareLength ?? opts.hardwareLength,
        hardwarePosition: cm.hardwarePosition ?? opts.hardwarePosition,
        crownMolding: cm.crownMolding ?? opts.crownMolding,
        lightRail: cm.lightRail ?? opts.lightRail,
      };
      const res = emitCabinetModule(parts, curX, curX + mw, 0, merged, true);
      if (res.yTop > maxTop) maxTop = res.yTop;
      if (res.depth > maxDepth) maxDepth = res.depth;
      spanHasAny = true;
      curX += mw;
    }
    if (spanHasAny && curX - spanStart > 0.02) ctSpans.push({x0: spanStart, x1: curX});

    const wantCt =
      opts.countertop !== false &&
      (runType === 'base' || runType === 'island' || runType === 'sink-base' || Boolean(opts.countertop));
    if (wantCt) {
      const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
      for (let si = 0; si < ctSpans.length; si++) {
        const sp = ctSpans[si];
        const segCt: CountertopOptions =
          ctSpans.length === 1
            ? ct
            : {
                ...ct,
                waterfall:
                  ct.waterfall === 'both'
                    ? si === 0
                      ? 'left'
                      : si === ctSpans.length - 1
                        ? 'right'
                        : 'none'
                    : ct.waterfall === 'left' && si === 0
                      ? 'left'
                      : ct.waterfall === 'right' && si === ctSpans.length - 1
                        ? 'right'
                        : 'none',
                cutouts: Array.isArray(ct.cutouts)
                  ? ct.cutouts.filter((c) => {
                      const cx = c.x ?? 0;
                      return cx >= sp.x0 && cx <= sp.x1;
                    })
                  : undefined,
              };
        emitCountertop(parts, sp.x0, sp.x1, maxTop, -maxDepth * 0.5, maxDepth * 0.5, segCt, runType === 'island');
      }
    }
    return {totalW, maxTop, maxDepth, startX};
  }

  // --- 2. CabinetRunGeometry ---
  class CabinetRunGeometry extends BufferGeometryBase {
    constructor(opts: CabinetRunOptions = {}) {
      super();
      const rawMods: readonly CabinetRunModuleSpec[] =
        Array.isArray(opts.modules) && opts.modules.length > 0
          ? opts.modules.slice(0, MAX_MODS)
          : [
              {width: 0.60, fronts: [{type: 'drawer', height: 0.16}, {type: 'doors', count: 2}]},
              {width: 0.90, fronts: [{type: 'drawer', height: 0.16}, {type: 'doors', count: 2}]},
              {width: 0.60, fronts: [{type: 'drawer', height: 0.16}, {type: 'drawer', height: 0.28}, {type: 'drawer'}]},
            ];
      const parts: TaggedPart[] = [];
      const baseRes = emitRunLeg(parts, rawMods, opts, opts.align === 'left' ? 'left' : 'center');

      // Optional 90° L-shape or U-shape continuation legs
      if (Array.isArray(opts.legs) && opts.legs.length > 0) {
        let curAngle = 0;
        let anchorX = baseRes.startX + baseRes.totalW;
        let anchorZ = -baseRes.maxDepth * 0.5;
        const legs = opts.legs.slice(0, 4);
        for (const leg of legs) {
          if (!leg || !Array.isArray(leg.modules) || leg.modules.length === 0) continue;
          const turnSign = leg.turn === 'left' ? 1 : -1;
          curAngle += turnSign * PI * 0.5;
          const legParts: TaggedPart[] = [];
          const legRes = emitRunLeg(legParts, leg.modules.slice(0, MAX_MODS), {...opts, legs: undefined}, 'left');
          // Offset outward past corner depth so leg doesn't collide with previous leg
          const dx = baseRes.maxDepth * 0.5;
          const dz = legRes.maxDepth * 0.5;
          for (const lp of legParts) {
            translateBuf(lp.buf, dx, 0, dz);
            rotateBufY(lp.buf, curAngle, 0, 0);
            translateBuf(lp.buf, anchorX, 0, anchorZ);
            parts.push(lp);
          }
          anchorX += Math.cos(curAngle) * (legRes.totalW + dx);
          anchorZ -= Math.sin(curAngle) * (legRes.totalW + dx);
        }
      }

      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 2b. Standalone CountertopGeometry (islands, peninsulas, waterfall stone slabs) ---
  class CountertopGeometry extends BufferGeometryBase {
    constructor(opts: CountertopGeometryOptions = {}) {
      super();
      const w = num(opts.width, 2.4, 0.2, 8.0);
      const d = num(opts.depth, 0.65, 0.2, 2.4);
      const baseH = opts.waterfall && opts.waterfall !== 'none' ? num(opts.baseHeight, 0.876, 0.2, 1.4) : 0;
      const parts: TaggedPart[] = [];
      emitCountertop(
        parts,
        -w * 0.5,
        w * 0.5,
        baseH,
        -d * 0.5,
        d * 0.5,
        {
          ...opts,
          frontOverhang: opts.frontOverhang ?? 0,
          sideOverhang: opts.sideOverhang ?? 0,
          backOverhang: opts.backOverhang ?? 0,
          waterfallHeight: opts.waterfallHeight ?? baseH,
        },
        false,
      );
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 3. VanityGeometry ---
  class VanityGeometry extends BufferGeometryBase {
    constructor(opts: VanityOptions = {}) {
      super();
      const basins = intNum(opts.basins, (opts.width ?? 1.22) >= 1.45 ? 2 : 1, 1, 2) as 1 | 2;
      const w = num(opts.width, basins === 2 ? 1.52 : 0.91, 0.45, 2.6);
      const h = num(opts.height, 0.86, 0.65, 1.05);
      const d = num(opts.depth, 0.56, 0.38, 0.72);
      const mounting = (opts.mounting ?? 'floor') as 'floor' | 'floating';
      const clearance = mounting === 'floating' ? num(opts.mountClearance, 0.22, 0.08, 0.45) : 0;
      const basinStyle = (opts.basinStyle ?? 'undermount') as 'undermount' | 'vessel';
      const ctThick = 0.032;
      const cabH = Math.max(0.28, h - clearance - ctThick);
      const bsH = num(opts.backsplashHeight, 0.10, 0, 0.45);

      const parts: TaggedPart[] = [];
      const fronts: CabinetFrontSpec[] =
        basins === 2
          ? [{type: 'drawer', height: Math.min(0.14, cabH * 0.24)}, {type: 'doors', count: 4}]
          : [{type: 'drawer', height: Math.min(0.14, cabH * 0.24)}, {type: 'doors', count: w >= 0.6 ? 2 : 1}];
      emitCabinetModule(
        parts,
        -w * 0.5,
        w * 0.5,
        clearance,
        {
          type: 'base',
          width: w,
          height: cabH,
          depth: d,
          toeKickHeight: mounting === 'floating' ? 0 : 0.102,
          doorStyle: opts.doorStyle ?? 'shaker',
          hardware: opts.hardware ?? 'bar',
          fronts,
        },
        true,
      );

      const basinXs = basins === 2 ? [-w * 0.26, w * 0.26] : [0];
      const basinW = Math.min(0.48, (w / basins) * 0.62);
      const basinD = Math.min(0.36, d * 0.62);
      const cutouts: CountertopCutoutSpec[] =
        basinStyle === 'undermount'
          ? basinXs.map((bx) => ({x: bx, z: 0.02, width: basinW - 0.04, depth: basinD - 0.04, shape: 'oval'}))
          : [];
      const yCtTop = emitCountertop(
        parts,
        -w * 0.5,
        w * 0.5,
        clearance + cabH,
        -d * 0.5,
        d * 0.5,
        {thickness: ctThick, frontOverhang: 0.025, sideOverhang: 0.015, backsplashHeight: bsH, cutouts},
        false,
      );

      for (const bx of basinXs) {
        if (basinStyle === 'vessel') {
          emitSinkParts(parts, bx, yCtTop + 0.001, 0.02, {
            style: 'vessel',
            shape: 'oval',
            width: Math.min(0.42, basinW),
            depth: Math.min(0.38, basinD),
            height: 0.13,
          });
        } else {
          emitSinkParts(parts, bx, yCtTop - ctThick - 0.001, 0.02, {
            style: 'undermount',
            shape: 'oval',
            width: basinW,
            depth: basinD,
            height: 0.16,
          });
        }
        if (opts.faucet !== false) {
          emitFaucetParts(parts, bx, yCtTop + 0.001, -d * 0.5 + 0.085, {
            style: basinStyle === 'vessel' ? 'gooseneck' : 'low-arc',
            height: basinStyle === 'vessel' ? 0.28 : 0.15,
            reach: 0.14,
            handles: 1,
          });
        }
      }

      if (opts.mirror) {
        const mo = typeof opts.mirror === 'object' ? opts.mirror : {};
        const mGap = num(mo.gap, 0.14, 0.04, 0.5);
        const mH = num(mo.height, 0.86, 0.4, 1.5);
        const mD = num(mo.depth, 0.035, 0.015, 0.18);
        const mY0 = yCtTop + bsH + mGap;
        const mW = w * 0.94;
        const frameT = 0.025;
        parts.push({buf: rawBox(-mW * 0.5, mW * 0.5, mY0, mY0 + mH, -d * 0.5, -d * 0.5 + mD), slot: 'cabinet_box'});
        parts.push({
          buf: rawBox(-mW * 0.5 + frameT, mW * 0.5 - frameT, mY0 + frameT, mY0 + mH - frameT, -d * 0.5 + mD + 0.001, -d * 0.5 + mD + 0.006),
          slot: 'glass',
        });
      }
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 4. ShowerEnclosureGeometry ---
  class ShowerEnclosureGeometry extends BufferGeometryBase {
    constructor(opts: ShowerEnclosureOptions = {}) {
      super();
      const w = num(opts.width, 1.52, 0.76, 3.0);
      const d = num(opts.depth, 0.91, 0.76, 2.4);
      const h = num(opts.height, 2.10, 1.85, 2.8);
      const curbH = num(opts.curbHeight, 0.10, 0, 0.25);
      const curbW = num(opts.curbWidth, 0.10, 0.05, 0.18);
      const glassT = num(opts.glassThickness, 0.01, 0.006, 0.02);
      const layout = (opts.layout ?? 'alcove') as 'alcove' | 'corner' | 'walkin';
      const doorType = (opts.doorType ?? (layout === 'walkin' ? 'none' : 'hinged')) as 'hinged' | 'sliding' | 'none';
      const openAngle = num(opts.doorOpenAngle, 0, -1.5, 1.5);
      const fixtureWall = (opts.fixtureWall ?? 'left') as 'left' | 'right' | 'back';

      const parts: TaggedPart[] = [];
      const hw = w * 0.5,
        hd = d * 0.5;
      const panH = 0.035;
      parts.push({buf: rawBox(-hw, hw, 0, panH, -hd, hd), slot: 'tile'});
      parts.push({buf: rawBox(-0.24, 0.24, panH + 0.0005, panH + 0.004, -0.04, 0.04), slot: 'metal'});

      const glassY0 = Math.max(panH, curbH) + 0.002;
      const glassY1 = h;
      if (curbH > 0.005) {
        parts.push({buf: rawBox(-hw, hw, panH + 0.0005, curbH, hd - curbW, hd), slot: 'tile'});
        if (layout === 'corner') {
          parts.push({buf: rawBox(hw - curbW, hw, panH + 0.0005, curbH, -hd, hd - curbW - 0.001), slot: 'tile'});
        }
      }

      const gz = hd - curbW * 0.5;
      const gHalf = glassT * 0.5;
      const fixedFrac = layout === 'walkin' ? 0.58 : 0.48;
      const fixedW = w * fixedFrac;
      const doorW = w - fixedW;
      parts.push({buf: rawBox(-hw + 0.016, -hw + fixedW - 0.004, glassY0, glassY1, gz - gHalf, gz + gHalf), slot: 'glass'});
      parts.push({buf: rawBox(-hw, -hw + 0.014, glassY0, glassY1, gz - 0.014, gz + 0.014), slot: 'metal'});

      if (doorType === 'hinged' && doorW > 0.25) {
        const dx0 = -hw + fixedW + 0.004;
        const dx1 = hw - 0.012;
        const doorPanel = rotateBufY(
          rawBox(dx0, dx1, glassY0 + 0.004, glassY1 - 0.004, gz - gHalf, gz + gHalf),
          openAngle,
          dx0,
          gz,
        );
        parts.push({buf: doorPanel, slot: 'glass'});
        for (const hy of [glassY0 + 0.22, glassY1 - 0.22]) {
          parts.push({
            buf: rawBox(dx0 - 0.02, dx0 + 0.02, hy - 0.035, hy + 0.035, gz - 0.016, gz + 0.016),
            slot: 'metal',
          });
        }
        const handleBuf = rotateBufY(
          rawBox(dx1 - 0.055, dx1 - 0.043, glassY0 + 0.85, glassY0 + 1.07, gz + gHalf + 0.002, gz + gHalf + 0.038),
          openAngle,
          dx0,
          gz,
        );
        parts.push({buf: handleBuf, slot: 'metal'});
      } else if (doorType === 'sliding' && doorW > 0.25) {
        parts.push({buf: rawBox(-hw, hw, glassY1 + 0.002, glassY1 + 0.038, gz - 0.022, gz + 0.022), slot: 'metal'});
        const sgZ = gz - glassT - 0.016;
        const sx0 = -hw + fixedW - 0.04;
        const sx1 = hw - 0.01;
        parts.push({buf: rawBox(sx0, sx1, glassY0 + 0.004, glassY1 - 0.006, sgZ - gHalf, sgZ + gHalf), slot: 'glass'});
        parts.push({buf: rawBox(sx1 - 0.06, sx1 - 0.046, glassY0 + 0.85, glassY0 + 1.07, sgZ + gHalf + 0.002, sgZ + gHalf + 0.03), slot: 'metal'});
      }

      if (layout === 'corner') {
        const gx = hw - curbW * 0.5;
        parts.push({buf: rawBox(gx - gHalf, gx + gHalf, glassY0, glassY1, -hd + 0.016, gz - 0.016), slot: 'glass'});
        parts.push({buf: rawBox(gx - 0.014, gx + 0.014, glassY0, glassY1, -hd, -hd + 0.014), slot: 'metal'});
      }

      if (opts.niche) {
        const ni = opts.niche;
        const nWall = ni.wall ?? 'back';
        const nw = num(ni.width, 0.45, 0.2, 1.2);
        const nh = num(ni.height, 0.35, 0.2, 0.9);
        const nd = num(ni.depth, 0.09, 0.05, 0.16);
        const ny0 = num(ni.bottomY, 1.15, 0.4, h - nh - 0.1);
        const noff = num(ni.offsetX, 0, -hw + nw * 0.5, hw - nw * 0.5);
        const t = 0.018;
        const nicheParts = [
          rawBox(-nw * 0.5, nw * 0.5, ny0, ny0 + nh, -nd, -nd + t),
          rawBox(-nw * 0.5, nw * 0.5, ny0 + nh - t, ny0 + nh, -nd + t + 0.001, 0),
          rawBox(-nw * 0.5, nw * 0.5, ny0, ny0 + t, -nd + t + 0.001, 0),
          rawBox(-nw * 0.5, -nw * 0.5 + t, ny0 + t + 0.001, ny0 + nh - t - 0.001, -nd + t + 0.001, 0),
          rawBox(nw * 0.5 - t, nw * 0.5, ny0 + t + 0.001, ny0 + nh - t - 0.001, -nd + t + 0.001, 0),
        ];
        for (const np of nicheParts) {
          if (nWall === 'back') translateBuf(np, noff, 0, -hd - 0.001);
          else if (nWall === 'left') translateBuf(rotateBufY(np, PI * 0.5, 0, 0), -hw - 0.001, 0, noff);
          else translateBuf(rotateBufY(np, -PI * 0.5, 0, 0), hw + 0.001, 0, noff);
          parts.push({buf: np, slot: 'tile'});
        }
      }

      if (opts.includeFixtures !== false) {
        const fxLocal: RawBuf[] = [
          rawCylinder(0, 1.12, 0.002, 0.08, 0.075, 0.014, 12, 'z'),
          rawCylinder(0, 1.12, 0.017, 0.018, 0.016, 0.042, 10, 'z'),
          rawBox(-0.008, 0.008, 1.05, 1.12, 0.046, 0.06),
          rawTube([[0, 2.02, 0.002], [0, 2.02, 0.24], [0, 1.97, 0.28]], 0.011, 10),
          rawCylinder(0, 1.94, 0.28, 0.075, 0.022, 0.032, 12, 'y'),
        ];
        for (const fb of fxLocal) {
          if (fixtureWall === 'back') translateBuf(fb, 0, 0, -hd + 0.001);
          else if (fixtureWall === 'left') translateBuf(rotateBufY(fb, PI * 0.5, 0, 0), -hw + 0.001, 0, 0);
          else translateBuf(rotateBufY(fb, -PI * 0.5, 0, 0), hw - 0.001, 0, 0);
          parts.push({buf: fb, slot: 'metal'});
        }
      }
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 5. TubGeometry ---
  class TubGeometry extends BufferGeometryBase {
    constructor(opts: TubOptions = {}) {
      super();
      const style = (opts.style ?? 'alcove') as 'alcove' | 'freestanding';
      const len = num(opts.length, style === 'freestanding' ? 1.68 : 1.52, 1.1, 2.2);
      const w = num(opts.width, style === 'freestanding' ? 0.80 : 0.76, 0.6, 1.25);
      const h = num(opts.height, style === 'freestanding' ? 0.58 : 0.52, 0.35, 0.8);
      const rimW = num(opts.rimWidth, style === 'freestanding' ? 0.05 : 0.08, 0.025, 0.16);
      const wallT = num(opts.wallThickness, 0.065, 0.025, 0.14);
      const segs = intNum(opts.segments, 32, 16, MAX_SEGS);
      const drainX = (opts.drainEnd === 'right' ? 1 : -1) * (len * 0.5 - rimW - 0.18);

      const parts: TaggedPart[] = [];
      const rx = len * 0.5,
        rz = w * 0.5;
      const irx = Math.max(0.25, rx - rimW);
      const irz = Math.max(0.18, rz - rimW);
      const yFloor = Math.max(0.06, wallT);

      if (style === 'freestanding') {
        const cr = Math.min(rx * 0.48, rz * 0.92);
        const oBot = makePlanLoop(0, 0, rx * 0.84, rz * 0.84, cr * 0.84, segs);
        const oTop = makePlanLoop(0, 0, rx, rz, cr, segs);
        const iTop = makePlanLoop(0, 0, irx, irz, Math.min(irx * 0.48, irz * 0.92), segs);
        const iBot = makePlanLoop(0, 0, irx * 0.82, irz * 0.82, Math.min(irx * 0.4, irz * 0.75), segs);
        parts.push({buf: rawHollowBasin(oBot, oTop, iTop, iBot, 0, yFloor, h, 0, 0), slot: 'ceramic'});
      } else {
        const oRect = makePlanLoop(0, 0, rx, rz, 0.008, segs);
        const iCr = Math.min(irx * 0.45, irz * 0.88);
        const iTop = makePlanLoop(0, 0, irx, irz, iCr, segs);
        const iBot = makePlanLoop(0, 0, irx * 0.88, irz * 0.88, iCr * 0.85, segs);
        const nMin = Math.min(oRect.length, iTop.length);
        parts.push({
          buf: rawHollowBasin(
            oRect.slice(0, nMin),
            oRect.slice(0, nMin),
            iTop.slice(0, nMin),
            iBot.slice(0, nMin),
            0,
            yFloor,
            h,
            0,
            0,
          ),
          slot: 'ceramic',
        });
      }
      parts.push({buf: rawCylinder(drainX, yFloor + 0.0005, 0, 0.032, 0.032, 0.006, 16, 'y'), slot: 'metal'});
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 6. ToiletGeometry ---
  class ToiletGeometry extends BufferGeometryBase {
    constructor(opts: ToiletOptions = {}) {
      super();
      const style = (opts.style ?? 'standard') as 'skirted' | 'standard';
      const bowlShape = (opts.bowlShape ?? 'elongated') as 'elongated' | 'round';
      const roughIn = num(opts.roughIn, 0.305, 0.22, 0.42);
      const w = num(opts.width, 0.38, 0.32, 0.5);
      const d = num(opts.depth, bowlShape === 'round' ? 0.65 : 0.71, 0.56, 0.82);
      const seatH = num(opts.seatHeight, 0.42, 0.35, 0.5);
      const tankH = num(opts.tankHeight, 0.78, seatH + 0.2, 0.98);
      // Compact tank depth if user requests a 10" (0.254m) rough-in and didn't override tankDepth
      const maxTankForRoughIn = Math.max(0.14, roughIn - 0.095);
      const defTankD = Math.min(0.20, maxTankForRoughIn);
      const tankD = num(opts.tankDepth, defTankD, 0.14, 0.26);
      const segs = intNum(opts.segments, 24, 12, MAX_SEGS);

      // Finished wall sits 20mm behind tank at standard 12" (0.305m) rough-in; larger rough-in offsets fixture forward
      const zWall = -d * 0.5 - 0.02;
      const wallGap = Math.max(0.01, roughIn - (tankD + 0.085));
      const zBack = zWall + wallGap;
      const zTankFront = zBack + tankD;
      const bowlLen = d - tankD;
      const bowlCz = zTankFront + bowlLen * 0.48;
      const bowlRx = w * 0.48;
      const bowlRz = bowlLen * 0.52;

      const parts: TaggedPart[] = [];

      const baseZ0 = style === 'skirted' ? zBack + 0.02 : zTankFront - 0.04;
      const baseZ1 = style === 'skirted' ? bowlCz + bowlRz * 0.72 : bowlCz + bowlRz * 0.45;
      const baseRx = style === 'skirted' ? bowlRx * 0.94 : bowlRx * 0.66;
      const baseCz = (baseZ0 + baseZ1) * 0.5;
      const baseRz = (baseZ1 - baseZ0) * 0.5;
      const baseBot = makePlanLoop(0, baseCz, baseRx, baseRz, Math.min(baseRx, baseRz) * 0.65, segs);
      const baseTop = makePlanLoop(0, baseCz, baseRx * 0.92, baseRz * 0.92, Math.min(baseRx, baseRz) * 0.6, segs);
      const baseIn = makePlanLoop(0, baseCz, baseRx * 0.4, baseRz * 0.4, Math.min(baseRx, baseRz) * 0.25, segs);
      parts.push({
        buf: rawHollowBasin(baseBot, baseTop, baseIn, baseIn, 0, seatH * 0.45, seatH - 0.12, 0, baseCz),
        slot: 'ceramic',
      });

      const bBot = makePlanLoop(0, bowlCz, bowlRx * 0.68, bowlRz * 0.68, 0, segs);
      const bTop = makePlanLoop(0, bowlCz, bowlRx, bowlRz, 0, segs);
      const biTop = makePlanLoop(0, bowlCz, bowlRx * 0.76, bowlRz * 0.78, 0, segs);
      const biBot = makePlanLoop(0, bowlCz, bowlRx * 0.35, bowlRz * 0.38, 0, segs);
      parts.push({
        buf: rawHollowBasin(bBot, bTop, biTop, biBot, seatH - 0.119, seatH - 0.095, seatH - 0.022, 0, bowlCz),
        slot: 'ceramic',
      });

      const lidO = makePlanLoop(0, bowlCz, bowlRx * 0.98, bowlRz * 0.98, 0, segs);
      const lidI = makePlanLoop(0, bowlCz, 0.02, 0.02, 0, segs);
      parts.push({
        buf: rawHollowBasin(lidO, lidO, lidI, lidI, seatH - 0.020, seatH - 0.002, seatH, 0, bowlCz),
        slot: 'ceramic',
      });

      const tankW = w * 1.02;
      parts.push({
        buf: rawBox(-tankW * 0.5, tankW * 0.5, seatH - 0.03, tankH - 0.025, zBack, zTankFront),
        slot: 'ceramic',
      });
      parts.push({
        buf: rawBox(-tankW * 0.5 - 0.01, tankW * 0.5 + 0.01, tankH - 0.024, tankH, zBack - 0.008, zTankFront + 0.008),
        slot: 'ceramic',
      });

      const lx = -tankW * 0.5 + 0.05;
      const ly = tankH - 0.075;
      parts.push({buf: rawCylinder(lx, ly, zTankFront + 0.001, 0.01, 0.01, 0.018, 10, 'z'), slot: 'metal'});
      parts.push({buf: rawBox(lx - 0.042, lx + 0.006, ly - 0.006, ly + 0.006, zTankFront + 0.019, zTankFront + 0.027), slot: 'metal'});
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.roughIn = roughIn;
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, zWall], normal: [0, 0, -1], up: [0, 1, 0]},
          drain: {position: [0, 0, zWall + roughIn], normal: [0, -1, 0], up: [0, 0, 1]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 7. SinkGeometry ---
  class SinkGeometry extends BufferGeometryBase {
    constructor(opts: SinkOptions = {}) {
      super();
      const parts: TaggedPart[] = [];
      const style = opts.style ?? 'undermount';
      const h = num(opts.height, style === 'vessel' ? 0.14 : 0.20, 0.08, 0.35);
      emitSinkParts(parts, 0, style === 'vessel' ? 0 : h, 0, opts);
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 8. FaucetGeometry ---
  class FaucetGeometry extends BufferGeometryBase {
    constructor(opts: FaucetOptions = {}) {
      super();
      const parts: TaggedPart[] = [];
      emitFaucetParts(parts, 0, 0, 0, opts);
      finishGeom(this, parts);
      this.userData = this.userData || {};
      this.userData.frames = {
        base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
      };
    }
  }

  // --- 9. FinishZoneGeometry ---
  class FinishZoneGeometry extends BufferGeometryBase {
    constructor(opts: FinishZoneOptions = {}) {
      super();
      const w = num(opts.width, 2.4, 0.1, 20);
      const h = num(opts.height, 0.46, 0.05, 6);
      const thick = num(opts.thickness, 0.004, 0.001, 0.05);
      const offset = num(opts.wallOffset, 0.002, 0, 0.05);
      const tileW = num(opts.tileWidth, 0.30, 0.02, 2);
      const tileH = num(opts.tileHeight, 0.10, 0.02, 2);
      const cutouts = Array.isArray(opts.cutouts) ? opts.cutouts : [];

      const parts: TaggedPart[] = [];
      parts.push({
        buf: rawVerticalCutoutPanel(-w * 0.5, w * 0.5, 0, h, offset, offset + thick, cutouts, tileW, tileH),
        slot: 'tile',
      });
      if (opts.capTrim) {
        parts.push({
          buf: rawBox(-w * 0.5, w * 0.5, h + 0.0005, h + 0.0105, offset, offset + thick + 0.003),
          slot: 'metal',
        });
      }
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  const MATERIAL_SLOTS = Object.freeze([
    'cabinet_box',
    'cabinet_interior',
    'toe_kick',
    'cabinet_front',
    'countertop',
    'backsplash',
    'hardware',
    'glass',
    'mirror_frame',
    'mirror_glass',
    'ceramic',
    'basin',
    'toilet_seat',
    'tile',
    'shower_pan',
    'shower_niche',
    'metal',
    'wood',
    'appliance_body',
    'appliance_trim',
    'emissive',
  ]);

  // Built-in vendor-agnostic interior PBR finish presets (convenience defaults;
  // users can always pass any custom THREE.Material or ProceduralTexture).
  interface FinishDef {
    readonly color: number;
    readonly roughness: number;
    readonly metalness?: number;
    readonly clearcoat?: number;
    readonly clearcoatRoughness?: number;
    readonly transparent?: boolean;
    readonly opacity?: number;
    readonly emissive?: number;
    readonly emissiveIntensity?: number;
    readonly physical?: boolean;
  }
  const FINISH_PRESETS: Readonly<Record<string, FinishDef>> = Object.freeze({
    // Metals (plumbing & cabinet hardware)
    'polished-chrome': Object.freeze({color: 0xe6eaef, metalness: 0.96, roughness: 0.08}),
    'brushed-nickel': Object.freeze({color: 0xc8c3ba, metalness: 0.88, roughness: 0.28}),
    'matte-black': Object.freeze({color: 0x1d1f23, metalness: 0.35, roughness: 0.52}),
    'brushed-brass': Object.freeze({color: 0xc9a85c, metalness: 0.90, roughness: 0.26}),
    'satin-brass': Object.freeze({color: 0xd4b66a, metalness: 0.92, roughness: 0.20}),
    'champagne-bronze': Object.freeze({color: 0xcbb68e, metalness: 0.86, roughness: 0.28}),
    'oil-rubbed-bronze': Object.freeze({color: 0x3b2e28, metalness: 0.72, roughness: 0.38}),
    'brushed-stainless': Object.freeze({color: 0xcfd5dc, metalness: 0.90, roughness: 0.24}),
    'gunmetal': Object.freeze({color: 0x474d56, metalness: 0.85, roughness: 0.30}),
    // Sanitary, sinks & tubs
    'porcelain-white': Object.freeze({color: 0xf7f8fa, metalness: 0.0, roughness: 0.12, clearcoat: 0.7, clearcoatRoughness: 0.08, physical: true}),
    'porcelain-matte-white': Object.freeze({color: 0xf2f3f5, metalness: 0.0, roughness: 0.42}),
    'porcelain-matte-black': Object.freeze({color: 0x202226, metalness: 0.05, roughness: 0.45}),
    'stainless-steel': Object.freeze({color: 0xd0d6dc, metalness: 0.92, roughness: 0.22}),
    'fireclay-white': Object.freeze({color: 0xf6f4ee, metalness: 0.0, roughness: 0.14, clearcoat: 0.65, clearcoatRoughness: 0.1, physical: true}),
    'cast-iron-enameled': Object.freeze({color: 0xf8f9fb, metalness: 0.0, roughness: 0.10, clearcoat: 0.8, clearcoatRoughness: 0.06, physical: true}),
    'composite-matte-black': Object.freeze({color: 0x26282c, metalness: 0.04, roughness: 0.62}),
    'composite-stone': Object.freeze({color: 0xbcb8b0, metalness: 0.0, roughness: 0.55}),
    'hammered-copper': Object.freeze({color: 0xb86b43, metalness: 0.88, roughness: 0.30}),
    'acrylic-white': Object.freeze({color: 0xf6f8fa, metalness: 0.0, roughness: 0.16}),
    'solid-surface-matte': Object.freeze({color: 0xf0efeb, metalness: 0.0, roughness: 0.36}),
    // Cabinetry & millwork
    'white-oak': Object.freeze({color: 0xc2a378, metalness: 0.0, roughness: 0.58}),
    'walnut': Object.freeze({color: 0x5c3e2b, metalness: 0.0, roughness: 0.54}),
    'maple-interior': Object.freeze({color: 0xdbc29b, metalness: 0.0, roughness: 0.56}),
    'matte-white': Object.freeze({color: 0xf3f4f6, metalness: 0.0, roughness: 0.55}),
    'satin-white': Object.freeze({color: 0xf7f8fa, metalness: 0.0, roughness: 0.34}),
    'warm-gray': Object.freeze({color: 0x9c968e, metalness: 0.0, roughness: 0.52}),
    'charcoal': Object.freeze({color: 0x30343b, metalness: 0.0, roughness: 0.52}),
    'sage-green': Object.freeze({color: 0x7d9282, metalness: 0.0, roughness: 0.50}),
    'navy': Object.freeze({color: 0x24344d, metalness: 0.0, roughness: 0.48}),
    // Stone & countertops
    'honed-marble': Object.freeze({color: 0xeeece7, metalness: 0.0, roughness: 0.34}),
    'polished-marble': Object.freeze({color: 0xf3f1ec, metalness: 0.0, roughness: 0.12, clearcoat: 0.6, physical: true}),
    'white-quartz': Object.freeze({color: 0xf4f5f6, metalness: 0.0, roughness: 0.18}),
    'soapstone': Object.freeze({color: 0x3b4045, metalness: 0.0, roughness: 0.44}),
    'concrete': Object.freeze({color: 0xa2a5a8, metalness: 0.0, roughness: 0.72}),
    'butcher-block': Object.freeze({color: 0xb68652, metalness: 0.0, roughness: 0.50}),
    'terrazzo': Object.freeze({color: 0xe3dfd7, metalness: 0.0, roughness: 0.28}),
    // Glass, mirror, tile & emissive
    'clear-glass': Object.freeze({color: 0xd9f2f7, metalness: 0.05, roughness: 0.06, transparent: true, opacity: 0.30, physical: true}),
    'frosted-glass': Object.freeze({color: 0xe8eff2, metalness: 0.0, roughness: 0.45, transparent: true, opacity: 0.62, physical: true}),
    'reeded-glass': Object.freeze({color: 0xe2eef2, metalness: 0.05, roughness: 0.26, transparent: true, opacity: 0.52, physical: true}),
    'smoked-glass': Object.freeze({color: 0x3a4048, metalness: 0.10, roughness: 0.08, transparent: true, opacity: 0.45, physical: true}),
    'mirror': Object.freeze({color: 0xeaf2f8, metalness: 0.96, roughness: 0.04, physical: true}),
    'white-ceramic-tile': Object.freeze({color: 0xf2f4f7, metalness: 0.0, roughness: 0.22}),
    'matte-porcelain-tile': Object.freeze({color: 0xdbd8d2, metalness: 0.0, roughness: 0.56}),
    'plaster-white': Object.freeze({color: 0xf2efe9, metalness: 0.0, roughness: 0.85}),
    'warm-led': Object.freeze({color: 0xfff3dc, metalness: 0.0, roughness: 0.2, emissive: 0xffe4b5, emissiveIntensity: 1.8}),
  });

  const SLOT_FALLBACKS: Record<string, readonly string[]> = {
    cabinet_interior: ['cabinet_box'],
    toe_kick: ['cabinet_box'],
    backsplash: ['countertop', 'tile'],
    mirror_frame: ['hardware', 'metal', 'cabinet_box'],
    mirror_glass: ['glass'],
    toilet_seat: ['ceramic'],
    shower_pan: ['tile'],
    shower_niche: ['tile'],
    basin: ['ceramic'],
    ceramic: ['basin'],
    wood: ['cabinet_front', 'cabinet_box'],
    appliance_body: ['metal'],
    appliance_trim: ['hardware', 'metal'],
  };

  const SLOT_DEFAULT_PRESETS: Record<string, string> = {
    cabinet_box: 'matte-white',
    cabinet_interior: 'maple-interior',
    toe_kick: 'matte-white',
    cabinet_front: 'matte-white',
    countertop: 'white-quartz',
    backsplash: 'white-ceramic-tile',
    hardware: 'matte-black',
    glass: 'clear-glass',
    mirror_frame: 'matte-black',
    mirror_glass: 'mirror',
    ceramic: 'porcelain-white',
    basin: 'porcelain-white',
    toilet_seat: 'porcelain-white',
    tile: 'matte-porcelain-tile',
    shower_pan: 'solid-surface-matte',
    shower_niche: 'matte-porcelain-tile',
    metal: 'polished-chrome',
    wood: 'white-oak',
    appliance_body: 'brushed-stainless',
    appliance_trim: 'matte-black',
    emissive: 'warm-led',
  };

  function isMaterialInstance(v: unknown): boolean {
    return (
      Boolean(v) &&
      typeof v === 'object' &&
      ((v as {isMaterial?: boolean}).isMaterial === true ||
        typeof (v as {type?: unknown}).type === 'string')
    );
  }

  /**
   * Builds a `THREE.MeshStandardMaterial` or `THREE.MeshPhysicalMaterial` from
   * a built-in finish preset name (e.g. `'white-oak'`, `'stainless-steel'`,
   * `'brushed-brass'`), a plain material params object, or returns an existing
   * `THREE.Material` unchanged.
   */
  // tslint:disable-next-line:no-any
  function createMaterial(spec: unknown, overrides?: Record<string, unknown>): any {
    if (isMaterialInstance(spec)) {
      if (!overrides || Object.keys(overrides).length === 0) return spec;
      // tslint:disable-next-line:no-any
      const cloned = typeof (spec as any).clone === 'function' ? (spec as any).clone() : Object.assign({}, spec);
      Object.assign(cloned, overrides);
      return cloned;
    }
    const presetName = typeof spec === 'string' ? spec : undefined;
    const def = presetName ? FINISH_PRESETS[presetName] : undefined;
    const baseParams: Record<string, unknown> = def
      ? {
          name: presetName,
          color: def.color,
          roughness: def.roughness,
          metalness: def.metalness ?? 0,
        }
      : spec && typeof spec === 'object'
        ? Object.assign({}, spec as Record<string, unknown>)
        : {color: 0xe2e8f0, roughness: 0.5, metalness: 0};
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
    // Strip physical-only keys if falling back to MeshStandardMaterial
    if (MatCtor !== threeNs.MeshPhysicalMaterial) {
      delete baseParams.clearcoat;
      delete baseParams.clearcoatRoughness;
      delete baseParams.transmission;
    }
    return new MatCtor(baseParams);
  }

  /**
   * Resolves a semantic slot map (`{ cabinet_front: 'white-oak', countertop: marbleMat, ... }`)
   * into an ordered `THREE.Material[]` matching `geom.userData.materialSlots`.
   * Accepts any `THREE.Material`, finish preset string, or plain params object per slot,
   * with automatic parent-slot and sensible default fallbacks.
   */
  function materials(
    // tslint:disable-next-line:no-any
    geom: any,
    slotMap?: InteriorMaterialSlotMap | string | unknown,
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
    // Cache resolved preset instances per call so identical slots share one material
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
      return toMat(SLOT_DEFAULT_PRESETS[slot] ?? 'matte-white', slot);
    });
  }

  // --- 10. Interactive Cabinet Rig (open-front carcass + sliding drawers + hinged doors) ---
  let cabinetSeq = 0;
  function createCabinetGroup(
    options: CabinetGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any THREE.Group from the host namespace.
  ): any {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError(
        'THREE.Interior.createCabinetGroup needs THREE.Group and THREE.Mesh',
      );
    }
    const opts: CabinetGroupOptions =
      options && typeof options === 'object' ? options : {};
    const name =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Cabinet${++cabinetSeq}`;
    const type = (opts.type ?? 'base') as CabinetType;
    const isWall = type === 'upper' || type === 'bridge' || type === 'floating';
    const w = num(opts.width, 0.60, 0.15, 2.4);
    const defH =
      type === 'upper'
        ? 0.76
        : type === 'bridge'
          ? 0.38
          : type === 'floating'
            ? 0.48
            : type === 'tall' || type === 'appliance-tall'
              ? 2.13
              : 0.876;
    const defD =
      type === 'upper'
        ? 0.33
        : type === 'bridge'
          ? 0.61
          : type === 'floating'
            ? 0.45
            : type === 'island'
              ? 0.91
              : 0.61;
    const h = num(opts.height, defH, 0.2, 3.0);
    const d = num(opts.depth, defD, 0.18, 1.8);
    const mountClear = type === 'floating' ? num(opts.mountClearance, 0.22, 0, 1.4) : 0;
    const baseStyle: CabinetBaseStyle = opts.baseStyle ?? (isWall ? 'none' : 'toe-kick');
    const defKickH =
      baseStyle === 'none'
        ? 0
        : baseStyle === 'legs' || baseStyle === 'tapered-legs'
          ? num(opts.legHeight, 0.14, 0.05, 0.35)
          : 0.102;
    const kickH = num(opts.toeKickHeight, defKickH, 0, h * 0.45);
    const doorStyle = (opts.doorStyle ?? 'shaker') as CabinetDoorStyle;
    const stilesW = num(opts.stilesWidth, 0.055, 0.014, 0.12);
    const hardware = (opts.hardware ?? 'bar') as CabinetHardwareStyle;
    const doorHw = opts.doorHardware ?? hardware;
    const drawerHw = opts.drawerHardware ?? hardware;
    const duration = num(opts.duration, 0.45, 0.05, 10);
    const drawerExt = num(opts.drawerExtension, 0.72, 0.2, 0.95);
    const doorOpenDeg = num(opts.doorOpenAngleDeg, 95, 30, 135);
    const singleHinge = opts.hinge === 'right' ? 'right' : 'left';
    const linkedDoors = opts.linkedDoors === true;
    const frontExtra: FrontExtraOpts = {
      reveal: opts.reveal,
      recessDepth: opts.recessDepth,
      fluteWidth: opts.fluteWidth,
      fluteDepth: opts.fluteDepth,
      mullions: opts.mullions,
      knobShape: opts.knobShape,
      barProfile: opts.barProfile,
      hardwareLength: opts.hardwareLength,
    };

    const isPlainObj =
      Boolean(materialSpec) &&
      typeof materialSpec === 'object' &&
      !Array.isArray(materialSpec) &&
      !isMaterialInstance(materialSpec);
    const isPartMap =
      isPlainObj &&
      ('carcass' in (materialSpec as object) ||
        'front' in (materialSpec as object) ||
        'drawer' in (materialSpec as object) ||
        'door' in (materialSpec as object));
    const matMap = isPartMap
      ? (materialSpec as {
          carcass?: unknown;
          front?: unknown;
          drawer?: unknown;
          door?: unknown;
        })
      : {};
    const carcassMat =
      opts.carcassMaterial !== undefined
        ? opts.carcassMaterial
        : isPartMap
          ? (matMap.carcass ?? matMap.front)
          : materialSpec;
    const drawerMat =
      opts.frontMaterial !== undefined
        ? opts.frontMaterial
        : isPartMap
          ? (matMap.drawer ?? matMap.front ?? matMap.carcass)
          : materialSpec;
    const doorMat =
      opts.frontMaterial !== undefined
        ? opts.frontMaterial
        : isPartMap
          ? (matMap.door ?? matMap.front ?? matMap.carcass)
          : materialSpec;

    const r6 = (v: number): number => Math.round(v * 1e6) / 1e6;
    const quatY = (degs: number): number[] => {
      const half = (degs * PI) / 360;
      return [0, Math.sin(half), 0, Math.cos(half)];
    };
    const quatX = (degs: number): number[] => {
      const half = (degs * PI) / 360;
      return [Math.sin(half), 0, 0, Math.cos(half)];
    };
    const shiftParts = (parts: readonly TaggedPart[], dx: number, dy: number, dz: number): void => {
      for (const p of parts) {
        const pos = p.buf.pos;
        for (let i = 0; i < pos.length; i += 3) {
          pos[i] += dx;
          pos[i + 1] += dy;
          pos[i + 2] += dz;
        }
      }
    };
    const resolveMat = (g: any, rawMat: unknown): unknown => {
      if (rawMat === undefined || rawMat === null) return rawMat;
      if (typeof rawMat === 'string') return createMaterial(rawMat);
      if (isMaterialInstance(rawMat)) return rawMat;
      if (!Array.isArray(rawMat)) {
        // Semantic slot map (`{ cabinet_box, cabinet_front, countertop, hardware, ... }`)
        if (typeof rawMat === 'object') {
          return materials(g, rawMat as InteriorMaterialSlotMap);
        }
        return rawMat;
      }
      if (rawMat.length === 0) return rawMat;
      const slots: string[] = g.userData?.materialSlots ?? [];
      if (slots.length === 0) return rawMat;
      // Match CabinetGeometry's canonical emission order when array elements are unnamed:
      // 0: cabinet_box, 1: cabinet_front, 2: hardware, 3: countertop
      const stdIdx: Record<string, number> = {
        cabinet_box: 0,
        cabinet_front: 1,
        hardware: 2,
        countertop: 3,
      };
      return slots.map((slot, si) => {
        const byName = rawMat.find(
          (m: any) => m && typeof m.name === 'string' && m.name === slot,
        );
        if (byName) return byName;
        if (rawMat.length >= 4 && slot in stdIdx) return rawMat[stdIdx[slot]];
        return rawMat[Math.min(si, rawMat.length - 1)];
      });
    };
    const partsToMesh = (parts: readonly TaggedPart[], nm: string, mat: unknown) => {
      const g = new BufferGeometryBase();
      finishGeom(g, parts);
      const m = new Mesh(g, resolveMat(g, mat));
      m.name = nm;
      return m;
    };

    const x0 = -w * 0.5;
    const x1 = w * 0.5;
    const z0 = -d * 0.5;
    const z1 = d * 0.5;
    const yBody0 = mountClear + kickH;
    const yBody1 = mountClear + h;
    const pt = clamp(Math.min(w * 0.08, 0.018), 0.01, 0.025);
    const sep = 0.0005;

    // 1. Watertight open-front carcass box (sides, back, bottom, top, base/trim, dividers & optional countertop)
    const carcassParts: TaggedPart[] = [];
    emitCabinetTrimAndBase(carcassParts, x0, x1, mountClear, yBody0, yBody1, z0, z1, type, opts);
    carcassParts.push({buf: rawBox(x0, x0 + pt, yBody0, yBody1, z0, z1), slot: 'cabinet_box'});
    carcassParts.push({buf: rawBox(x1 - pt, x1, yBody0, yBody1, z0, z1), slot: 'cabinet_box'});
    const ix0 = x0 + pt + sep;
    const ix1 = x1 - pt - sep;
    if (ix1 - ix0 > 0.02) {
      carcassParts.push({buf: rawBox(ix0, ix1, yBody0, yBody0 + pt, z0, z1), slot: 'cabinet_box'});
      carcassParts.push({buf: rawBox(ix0, ix1, yBody1 - pt, yBody1, z0, z1), slot: 'cabinet_box'});
      if (yBody1 - yBody0 > pt * 2 + 0.01) {
        carcassParts.push({
          buf: rawBox(ix0, ix1, yBody0 + pt + sep, yBody1 - pt - sep, z0, z0 + pt),
          slot: 'cabinet_box',
        });
      }
    }

    const bodyH = yBody1 - yBody0;
    const rawFronts = resolveCabinetFronts(opts, type, w, bodyH);

    let fixedSum = 0;
    let flexCount = 0;
    for (const f of rawFronts) {
      if (f.height !== undefined && Number(f.height) > 0) fixedSum += Number(f.height);
      else flexCount++;
    }
    const scale = fixedSum > bodyH * 0.98 && fixedSum > 0 ? (bodyH * 0.98) / fixedSum : 1;
    const remH = Math.max(0.02, bodyH - fixedSum * scale);
    const flexH = flexCount > 0 ? remH / flexCount : 0;

    const root = new Group();
    root.name = name;
    const frontMeta: CabinetInteractiveFrontInfo[] = [];
    let drawerCount = 0;
    let doorCount = 0;
    let curY = yBody1;

    const emitInteractiveFront = (
      f: CabinetFrontSpec,
      rx0: number,
      rx1: number,
      rowY0: number,
      rowY1: number,
    ) => {
      if (f.type === 'open' || f.type === 'appliance-cutout') {
        const bayH = rowY1 - rowY0;
        const defShelves = f.type === 'appliance-cutout' ? 0 : bayH >= 0.9 ? 2 : bayH >= 0.45 ? 1 : 0;
        const nShelves = f.shelves !== undefined ? intNum(f.shelves, defShelves, 0, 6) : defShelves;
        const yMin = Math.max(rowY0 + 0.01, yBody0 + pt + 0.01);
        const yMax = Math.min(rowY1 - 0.01, yBody1 - pt - 0.01);
        const bx0 = Math.max(ix0, rx0 + sep);
        const bx1 = Math.min(ix1, rx1 - sep);
        if (nShelves > 0 && bx1 - bx0 > 0.02 && yMax - yMin > 0.12) {
          const shT = 0.014;
          for (let si = 1; si <= nShelves; si++) {
            const sy = yMin + ((yMax - yMin) * si) / (nShelves + 1);
            carcassParts.push({
              buf: rawBox(bx0, bx1, sy - shT * 0.5, sy + shT * 0.5, z0 + pt + sep, z1 - 0.008),
              slot: 'cabinet_box',
            });
          }
        }
        return;
      }
      if (rowY1 - rowY0 < 0.02 || rx1 - rx0 < 0.02) return;

      const fStyle = f.doorStyle ?? doorStyle;
      const cellExtra: FrontExtraOpts = {
        ...frontExtra,
        mullions: f.mullions ?? opts.mullions,
        isLiftUp: f.liftUp === true,
      };

      if (f.type === 'split' && Array.isArray(f.columns) && f.columns.length > 0) {
        const cols = f.columns.slice(0, 6);
        const totalFrac = cols.reduce((s, c) => s + (c.widthFraction && c.widthFraction > 0 ? c.widthFraction : 1), 0);
        let cx = rx0;
        for (const col of cols) {
          const frac = (col.widthFraction && col.widthFraction > 0 ? col.widthFraction : 1) / totalFrac;
          const cw = (rx1 - rx0) * frac;
          emitInteractiveFront(col, cx, cx + cw, rowY0, rowY1);
          cx += cw;
        }
        return;
      }

      if (f.type === 'false-drawer') {
        emitFrontPanel(carcassParts, rx0, rx1, rowY0, rowY1, z1, fStyle, stilesW, f.hardware ?? drawerHw, 'center', true, 'middle', cellExtra);
        return;
      }

      if (f.type === 'drawer' || f.type === 'pull-out') {
        const dName = `${name}_drawer${drawerCount++}`;
        const dParts: TaggedPart[] = [];
        const isPullOut = f.type === 'pull-out';
        emitFrontPanel(
          dParts,
          rx0,
          rx1,
          rowY0,
          rowY1,
          z1,
          fStyle,
          stilesW,
          f.hardware ?? (isPullOut ? doorHw : drawerHw),
          'center',
          !isPullOut,
          isPullOut ? 'top' : 'middle',
          cellExtra,
        );
        const bx0 = Math.max(rx0 + 0.012, x0 + pt + 0.01);
        const bx1 = Math.min(rx1 - 0.012, x1 - pt - 0.01);
        const by0 = rowY0 + 0.012;
        const by1 = Math.max(by0 + 0.028, rowY1 - 0.02);
        const bz0 = z0 + pt + 0.02;
        const bz1 = z1 - 0.002;
        const bt = 0.012;
        if (bx1 - bx0 > bt * 2 + 0.02 && bz1 - bz0 > bt * 2 + 0.02 && by1 - by0 > bt + 0.01) {
          dParts.push({buf: rawBox(bx0, bx0 + bt, by0, by1, bz0, bz1), slot: 'cabinet_box'});
          dParts.push({buf: rawBox(bx1 - bt, bx1, by0, by1, bz0, bz1), slot: 'cabinet_box'});
          dParts.push({buf: rawBox(bx0 + bt + sep, bx1 - bt - sep, by0, by0 + bt, bz0, bz1), slot: 'cabinet_box'});
          dParts.push({buf: rawBox(bx0 + bt + sep, bx1 - bt - sep, by0 + bt + sep, by1, bz0, bz0 + bt), slot: 'cabinet_box'});
        }
        const pullDist = r6(Math.max(0.08, (d - pt - 0.04) * drawerExt));
        const dGroup = new Group();
        dGroup.name = dName;
        dGroup.userData.xr = {interact: 'drawer'};
        dGroup.userData.interactivity = {
          onSelect: [
            {
              action: 'toggleTransform',
              property: 'translation',
              to: [0, 0, pullDist],
              duration,
            },
          ],
        };
        dGroup.add(partsToMesh(dParts, `${dName}_mesh`, drawerMat));
        root.add(dGroup);
        frontMeta.push({name: dName, kind: 'drawer', pivot: [0, 0, 0], pullDistance: pullDist});
      } else if (f.liftUp) {
        // Horizontal top-hinged flip-up door (rotates around -X at top edge `rowY1`)
        const leafName = `${name}_door${doorCount++}`;
        const hingeY = r6(rowY1 - 0.002);
        const hingeZ = r6(z1 + 0.002);
        const lParts: TaggedPart[] = [];
        emitFrontPanel(lParts, rx0, rx1, rowY0, rowY1, z1, fStyle, stilesW, f.hardware ?? doorHw, 'center', false, 'bottom', cellExtra);
        shiftParts(lParts, 0, -hingeY, -hingeZ);
        const openDeg = -Math.min(doorOpenDeg, 95);
        const pGroup = new Group();
        pGroup.name = leafName;
        pGroup.position.set(0, hingeY, hingeZ);
        pGroup.userData.xr = {interact: 'door'};
        pGroup.userData.interactivity = {
          onSelect: [{action: 'toggleTransform', property: 'rotation', to: quatX(openDeg), duration}],
        };
        pGroup.add(partsToMesh(lParts, `${leafName}_mesh`, doorMat));
        root.add(pGroup);
        frontMeta.push({name: leafName, kind: 'lift-door', pivot: [0, hingeY, hingeZ], openAngleDeg: openDeg});
      } else {
        // Interior adjustable shelves inside closed door bay if requested
        const intSh = intNum(opts.interiorShelves, 0, 0, 5);
        if (intSh > 0 && ix1 - ix0 > 0.02 && rowY1 - rowY0 > 0.25) {
          const yMin = Math.max(rowY0 + 0.015, yBody0 + pt + 0.015);
          const yMax = Math.min(rowY1 - 0.015, yBody1 - pt - 0.015);
          for (let si = 1; si <= intSh; si++) {
            const sy = yMin + ((yMax - yMin) * si) / (intSh + 1);
            carcassParts.push({
              buf: rawBox(ix0, ix1, sy - 0.007, sy + 0.007, z0 + pt + sep, z1 - 0.012),
              slot: 'cabinet_box',
            });
          }
        }
        const count = intNum(f.count, rx1 - rx0 >= 0.55 ? 2 : 1, 1, 4);
        const leafW = (rx1 - rx0) / count;
        // tslint:disable-next-line:no-any
        const rowDoorEntries: Array<{group: any; nm: string; openDeg: number}> = [];
        for (let li = 0; li < count; li++) {
          const lx0 = rx0 + li * leafW;
          const lx1 = lx0 + leafW;
          const rightHinged = count === 1 ? (f.hinge ?? singleHinge) === 'right' : li >= count / 2;
          const hwSide: 'left' | 'right' = rightHinged ? 'left' : 'right';
          const hingeX = r6(rightHinged ? lx1 - 0.002 : lx0 + 0.002);
          const hingeZ = r6(z1 + 0.002);
          const lParts: TaggedPart[] = [];
          const hwPos = resolveDoorHwPos(type, opts.hardwarePosition, rowY0, mountClear);
          emitFrontPanel(lParts, lx0, lx1, rowY0, rowY1, z1, fStyle, stilesW, f.hardware ?? doorHw, hwSide, false, hwPos, cellExtra);
          shiftParts(lParts, -hingeX, 0, -hingeZ);
          const leafName = `${name}_door${doorCount++}`;
          const openDeg = rightHinged ? doorOpenDeg : -doorOpenDeg;
          const pGroup = new Group();
          pGroup.name = leafName;
          pGroup.position.set(hingeX, 0, hingeZ);
          pGroup.add(partsToMesh(lParts, `${leafName}_mesh`, doorMat));
          root.add(pGroup);
          rowDoorEntries.push({group: pGroup, nm: leafName, openDeg});
          frontMeta.push({
            name: leafName,
            kind: 'door',
            pivot: [hingeX, 0, hingeZ],
            openAngleDeg: openDeg,
          });
        }
        for (const entry of rowDoorEntries) {
          const targets = linkedDoors && rowDoorEntries.length > 1 ? rowDoorEntries : [entry];
          entry.group.userData.xr = {interact: 'door'};
          entry.group.userData.interactivity = {
            onSelect: targets.map((t) => ({
              action: 'toggleTransform',
              property: 'rotation',
              to: quatY(t.openDeg),
              duration,
              ...(t.nm === entry.nm ? {} : {target: t.nm}),
            })),
          };
        }
      }
    };

    for (let fi = 0; fi < rawFronts.length; fi++) {
      const f = rawFronts[fi];
      const fh =
        f.height !== undefined && Number(f.height) > 0
          ? Number(f.height) * scale
          : flexH;
      const rowY0 = Math.max(yBody0, curY - fh);
      const rowY1 = curY;
      curY = rowY0;

      if (fi < rawFronts.length - 1 && ix1 - ix0 > 0.02 && rowY0 > yBody0 + pt + 0.02) {
        carcassParts.push({
          buf: rawBox(ix0, ix1, rowY0 - 0.007, rowY0 + 0.007, z0 + pt + sep, z1 - 0.004),
          slot: 'cabinet_box',
        });
      }
      emitInteractiveFront(f, x0, x1, rowY0, rowY1);
    }

    if (opts.countertop) {
      const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
      emitCountertop(carcassParts, x0, x1, yBody1, z0, z1, ct, type === 'island');
    }

    root.add(partsToMesh(carcassParts, `${name}_carcass`, carcassMat));
    root.userData.cabinet = {fronts: frontMeta, width: w, height: h, depth: d};
    return root;
  }

  // --- 11. Interactive Cabinet Run Rig (`createCabinetRunGroup`) ---
  let cabinetRunSeq = 0;
  function createCabinetRunGroup(
    options: CabinetRunOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Interior.createCabinetRunGroup needs THREE.Group and THREE.Mesh');
    }
    const opts: CabinetRunOptions = options && typeof options === 'object' ? options : {};
    const runName =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `CabinetRun${++cabinetRunSeq}`;
    const rawMods: readonly CabinetRunModuleSpec[] =
      Array.isArray(opts.modules) && opts.modules.length > 0
        ? opts.modules.slice(0, MAX_MODS)
        : [
            {width: 0.60, fronts: [{type: 'drawer', height: 0.16}, {type: 'doors', count: 2}]},
            {width: 0.90, fronts: [{type: 'drawer', height: 0.16}, {type: 'doors', count: 2}]},
            {width: 0.60, fronts: [{type: 'drawer', height: 0.16}, {type: 'drawer', height: 0.28}, {type: 'drawer'}]},
          ];
    const runType = (opts.type ?? 'base') as CabinetType;
    const defH = runType === 'upper' ? 0.76 : runType === 'tall' ? 2.13 : 0.876;
    const defD = runType === 'upper' ? 0.33 : runType === 'island' ? 0.91 : 0.61;
    const widths = rawMods.map((m) => {
      const k = (m as {kind?: string})?.kind;
      if (k === 'end-panel') return num(m?.width, 0.02, 0.01, 0.12);
      if (k === 'filler') return num(m?.width, 0.075, 0.015, 0.4);
      if (k === 'gap') return num(m?.width, 0.61, 0.15, 2.4);
      return num(m?.width, 0.60, 0.15, 2.4);
    });
    const totalW = widths.reduce((a, b) => a + b, 0);
    const startX = opts.align === 'left' ? 0 : -totalW * 0.5;
    const root = new Group();
    root.name = runName;
    let curX = startX;
    let maxTop = num(opts.height, defH, 0.2, 3.0);
    let maxDepth = num(opts.depth, defD, 0.18, 1.8);
    const staticParts: TaggedPart[] = [];
    const ctSpans: Array<{x0: number; x1: number}> = [];
    let spanStart = startX;
    let spanHasAny = false;

    for (let i = 0; i < rawMods.length; i++) {
      const m = (rawMods[i] || {}) as CabinetRunModuleSpec;
      const mw = widths[i];
      const kind = (m as {kind?: string}).kind ?? 'cabinet';
      if (kind === 'gap') {
        if ((m as {splitCountertop?: boolean}).splitCountertop) {
          if (spanHasAny && curX - spanStart > 0.02) ctSpans.push({x0: spanStart, x1: curX});
          spanStart = curX + mw;
          spanHasAny = false;
        } else {
          spanHasAny = true;
        }
        curX += mw;
        continue;
      }
      if (kind === 'filler') {
        const fh = num(m.height, maxTop, 0.15, 3.0);
        const kickH = runType === 'upper' ? 0 : num(opts.toeKickHeight, 0.102, 0, fh * 0.4);
        staticParts.push({
          buf: rawBox(curX + 0.0005, curX + mw - 0.0005, kickH, fh, maxDepth * 0.5 - 0.02, maxDepth * 0.5 + 0.02),
          slot: 'cabinet_front',
        });
        spanHasAny = true;
        curX += mw;
        continue;
      }
      if (kind === 'end-panel') {
        const eh = num(m.height, maxTop, 0.15, 3.0);
        staticParts.push({
          buf: rawBox(curX + 0.0005, curX + mw - 0.0005, 0, eh, -maxDepth * 0.5, maxDepth * 0.5 + 0.02),
          slot: 'cabinet_front',
        });
        spanHasAny = true;
        curX += mw;
        continue;
      }
      const cm = m as CabinetOptions;
      const cab = createCabinetGroup(
        {
          ...cm,
          name: `${runName}_mod${i}`,
          type: cm.type ?? runType,
          width: mw - 0.001,
          height: cm.height ?? opts.height,
          depth: cm.depth ?? opts.depth,
          toeKickHeight: cm.toeKickHeight ?? opts.toeKickHeight,
          toeKickDepth: cm.toeKickDepth ?? opts.toeKickDepth,
          construction: cm.construction ?? opts.construction,
          overlay: cm.overlay ?? opts.overlay,
          baseStyle: cm.baseStyle ?? opts.baseStyle,
          doorStyle: cm.doorStyle ?? opts.doorStyle,
          stilesWidth: cm.stilesWidth ?? opts.stilesWidth,
          hardware: cm.hardware ?? opts.hardware,
          doorHardware: cm.doorHardware ?? opts.doorHardware,
          drawerHardware: cm.drawerHardware ?? opts.drawerHardware,
          knobShape: cm.knobShape ?? opts.knobShape,
          barProfile: cm.barProfile ?? opts.barProfile,
          hardwareLength: cm.hardwareLength ?? opts.hardwareLength,
          hardwarePosition: cm.hardwarePosition ?? opts.hardwarePosition,
          crownMolding: cm.crownMolding ?? opts.crownMolding,
          lightRail: cm.lightRail ?? opts.lightRail,
          duration: opts.duration,
          linkedDoors: opts.linkedDoors,
          countertop: false,
        },
        materialSpec,
      );
      cab.position.set(curX + mw * 0.5, 0, 0);
      root.add(cab);
      const mh = cab.userData?.cabinet?.height ?? maxTop;
      const md = cab.userData?.cabinet?.depth ?? maxDepth;
      if (mh > maxTop) maxTop = mh;
      if (md > maxDepth) maxDepth = md;
      spanHasAny = true;
      curX += mw;
    }
    if (spanHasAny && curX - spanStart > 0.02) ctSpans.push({x0: spanStart, x1: curX});

    const wantCt =
      opts.countertop !== false &&
      (runType === 'base' || runType === 'island' || runType === 'sink-base' || Boolean(opts.countertop));
    if (wantCt) {
      const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
      for (const sp of ctSpans) {
        emitCountertop(staticParts, sp.x0, sp.x1, maxTop, -maxDepth * 0.5, maxDepth * 0.5, ct, runType === 'island');
      }
    }
    if (staticParts.length > 0) {
      const g = new BufferGeometryBase();
      finishGeom(g, staticParts);
      const resolvedMat =
        materialSpec && typeof materialSpec === 'object' && !Array.isArray(materialSpec) && !isMaterialInstance(materialSpec)
          ? materials(g, materialSpec as InteriorMaterialSlotMap)
          : materialSpec;
      const mesh = new Mesh(g, resolvedMat);
      mesh.name = `${runName}_top`;
      root.add(mesh);
    }
    root.userData.cabinetRun = {totalWidth: totalW, height: maxTop, depth: maxDepth};
    return root;
  }

  const Interior = {
    MAX_INT_MODULES: MAX_MODS,
    MAX_INT_FRONTS: MAX_FRONTS,
    MAX_INT_CUTOUTS: MAX_CUTS,
    MAX_INT_SEGMENTS: MAX_SEGS,
    MATERIAL_SLOTS,
    FINISH_PRESETS,
    createMaterial,
    materials,
    standardClearances,
    createCabinetGroup,
    createCabinetRunGroup,
    CabinetGeometry,
    CabinetRunGeometry,
    CountertopGeometry,
    VanityGeometry,
    ShowerEnclosureGeometry,
    TubGeometry,
    ToiletGeometry,
    SinkGeometry,
    FaucetGeometry,
    FinishZoneGeometry,
  };

  for (const Ctor of [
    CabinetGeometry,
    CabinetRunGeometry,
    CountertopGeometry,
    VanityGeometry,
    ShowerEnclosureGeometry,
    TubGeometry,
    ToiletGeometry,
    SinkGeometry,
    FaucetGeometry,
    FinishZoneGeometry,
  ]) {
    try {
      Object.freeze(Ctor.prototype);
      Object.freeze(Ctor);
    } catch {
      // Ignore if host environment disallows freezing.
    }
  }
  try {
    Object.freeze(Interior);
  } catch {
    // Ignore if host environment disallows freezing.
  }

  const exportsMap = {
    Interior,
  };

  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    Object.assign(reg.authorNamespace, exportsMap);
  } else {
    try {
      threeNs.Interior = Interior;
    } catch {
      // Frozen THREE proxy resolves via reg.authorNamespace.
    }
  }

  return exportsMap;
}

/**
 * `<three-live>` and `<xr-live>` domain kit plugin registering parametric
 * interior, millwork & wet-room fixture geometries (`THREE.Interior.*`).
 */
export const interiorKitPlugin: ThreeLivePlugin = {
  name: 'kit-interior',
  onRegister(): void {
    registerWorkerExtensionInstaller(installInteriorKit);
    const reg = getSharedRegistry();
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installInteriorKit(threeNs, reg);
    }
  },
};
