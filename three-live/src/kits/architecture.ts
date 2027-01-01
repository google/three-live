/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Architecture / AEC Domain Kit (`architectureKitPlugin` /
 * `THREE.Architecture`).
 *
 * Self-contained watertight 2-manifold `BufferGeometry` generators for building,
 * interior, BIM, RoomPlan, and simulation-greybox elements:
 * - `WallGeometry` (walls with rectangular, semicircular, segmental & pointed Gothic openings, segmented baseboards & cornices)
 * - `SlabGeometry` (rectangular & polygonal horizontal floor, ceiling & balcony slabs with stairwell/atrium/polygonal shaft, ceiling cove & tray cutouts)
 * - `createCeilingGroup` (ceiling slab + validated upward-recessed ceiling coves & stepped/beveled 1- or 2-tier tray ceilings with concealed knife-edge LED shelves & `userData.xr.lighting` strips)
 * - `StaircaseGeometry` (IBC code-compliant straight, L-landing, U-switchback, multi-flight, winder, and spiral stairs with solid/sloped/stepped undersides, left/right turn handing & selectable per-side guardrails/wall-handrails)
 * - `RoofGeometry` (gable, hip, shed, mansard, gambrel, and flat-parapet roofs with overhangs & vaulted shells)
 * - `DoorGeometry` (swing, patio multi-slide OX/XO/OXO/OXXO, exposed-rail barn, split-jamb pocket, bifold, closet bypass & sectional garage doors across 11 panel/lite styles incl. full-lite, trimless flush jamb returns, return grilles, two-finish frames + hardware)
 * - `resolveDoorOrientation` (world-axis helper mapping wall start/end & direction intent to local `hinge`/`swingDirection`/`slideSide`)
 * - `checkPocketCavity` (validates solid host-wall length, thickness, and clearance from adjacent openings for a pocket door)
 * - `WindowGeometry` (fixed, picture, single-hung, double-hung, OX/XO/XOX/OXXO slider, casement, awning, hopper, mullion-grid, arched, round & butt-glazed corner-90 windows)
 * - `RailingGeometry` (IBC code-spaced baluster, turned/round spindle, horizontal-bar, panel, frameless/clamped glass, cable, and mitered pony-wall guardrails along level or sloped polyline paths)
 * - `WallHandrailGeometry` / `createWallHandrailGroup` (wall-mounted round/square stair & corridor handrails with brackets, ADA 90° returns & optional `userData.xr.lighting` underside LED strip)
 * - `createRecessedCove` / `createRecessedLinearChannel` (recessed ceiling lighting housings + cutout rects)
 * - `ColumnGeometry` (Tuscan/Doric classical entasis, fluted, square-pilaster, and H-columns)
 * - `ArchwayGeometry` (semicircular Roman, segmental, and pointed Gothic masonry portals)
 * - `codeStairSpec` (IBC 7-11 riser/tread calculator)
 *
 * NOTE: `installArchitectureKit` is serialized via `Function.prototype.toString()`
 * into sandboxed Web Workers and embedded in `three-author-engine.js`. Keep its
 * body 100% self-contained (no module-scoped runtime closures or ES2022 class fields).
 */

import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from '../plugin';

/** Maximum stair risers per staircase geometry. */
export const MAX_ARCH_STEPS = 128;
/** Maximum window/door openings per wall segment. */
export const MAX_ARCH_OPENINGS = 64;
/** Maximum balusters or mullions per architectural assembly. */
export const MAX_ARCH_PICKETS = 256;
/** Maximum radial/arc segments on columns and arches. */
export const MAX_ARCH_SEGMENTS = 128;
/** Maximum wall segments per `WallNetworkGeometry` / `buildWallNetwork`. */
export const MAX_ARCH_WALLS = 256;

/** Computed IBC stair layout returned by `THREE.Architecture.codeStairSpec`. */
export interface StairCodeSpec {
  readonly steps: number;
  readonly riserHeight: number;
  readonly treadDepth: number;
  readonly totalRise: number;
  readonly totalRun: number;
  readonly slopeDeg: number;
  readonly ibcCompliant: boolean;
  valueOf(): number;
}

/** One door or window cutout inside `WallGeometry` or `WallNetworkGeometry`. */
export interface WallOpeningSpec {
  /** Optional unique ID used to key `userData.frames` and `userData.openings`. */
  id?: string;
  /**
   * Horizontal offset along the wall in meters, interpreted by `anchor`:
   * - `'center'` (default): offset from full segment midpoint to opening center.
   * - `'start'` / `'end'`: distance from segment start / end to opening near edge.
   * - `'clear-start'` / `'clear-end'`: distance from trimmed interior clear start / end to opening near edge.
   * - `'fill-clear'`: optional symmetric inset from both interior clear ends (default `0`).
   */
  x?: number;
  /** Horizontal anchor mode along the wall segment (default `'center'`). */
  anchor?: 'center' | 'start' | 'end' | 'clear-start' | 'clear-end' | 'fill-clear';
  /**
   * Allow openings to sit flush against floor (`y = 0`), ceiling (`y + height = wall.height`),
   * and clear/segment edges without the legacy 40 mm margin clamp/drop.
   * Defaults to `true` for `'clear-start'`, `'clear-end'`, and `'fill-clear'`, else `false`.
   */
  allowFlushEdges?: boolean;
  /** Sill height above floor `y = 0` (`0` for doors, e.g. `0.9` for windows). */
  y?: number;
  sillHeight?: number;
  /** Opening clear width in meters (defaults to `0.9`; ignored by `'fill-clear'`). */
  width?: number;
  /** Opening clear height in meters, including arch rise when arched. */
  height?: number;
  /** Opening silhouette: `'rect'` (default), `'circle'` (smooth radial reveal), or `'arch'`. */
  shape?: 'rect' | 'circle' | 'arch';
  /** Circle radius in meters when `shape: 'circle'` (defaults to `min(width, height) * 0.5`). */
  radius?: number;
  /** Radial segment count for `shape: 'circle'` (default `64`, clamped `[8, 128]`). */
  segments?: number;
  /** Optional arched top (`true` / `'semicircular'`, `'segmental'`, `'pointed'`, or `'none'`). */
  arch?: boolean | 'semicircular' | 'segmental' | 'pointed' | 'none';
  /**
   * Wrap a rectangular opening cleanly through a shared degree-2 non-collinear L-junction hub
   * (`'start'` = start hub, `'end'` = end hub; `WallNetworkGeometry` only). Both incident legs
   * must declare a matching `wrapCorner` targeting that hub. Implies `allowFlushEdges: true`
   * and defaults `anchor` to `'clear-start'` / `'clear-end'` with `x = 0`.
   */
  wrapCorner?: 'start' | 'end';
}

/** Resolved opening metadata exposed on `userData.openings[id]`. */
export interface WallOpeningMeta {
  id: string;
  wallId: string;
  position: [number, number, number];
  center: [number, number, number];
  rotationY: number;
  frontNormal: [number, number, number];
  width: number;
  height: number;
  sill: number;
  thickness: number;
  shape: 'rect' | 'circle' | 'arch';
  radius?: number;
  /** Set when this opening wraps through an opened degree-2 corner hub. */
  wrapCorner?: 'start' | 'end';
  /** World plan `[x, z]` of the opened degree-2 corner hub when `wrapCorner` is active. */
  cornerHub?: [number, number];
}

/** One stairwell, elevator, or skylight shaft opening inside `SlabGeometry`. */
export interface SlabOpeningSpec {
  shape?: 'rect' | 'circle';
  x?: number;
  z?: number;
  width?: number;
  depth?: number;
  radius?: number;
}

/** Options for `THREE.Architecture.SlabGeometry`. */
export interface SlabOptions {
  width?: number;
  depth?: number;
  length?: number;
  thickness?: number;
  /** 2D XZ outer footprint polygon `[[x, z], ...]` (CW or CCW; mutually exclusive with `width`/`depth`/`length`). */
  polygon?: ReadonlyArray<readonly [number, number]>;
  /** Irregular 2D XZ interior cutout polygons `[[[x, z], ...], ...]` (combinable with `openings` and `coves`). */
  holePolygons?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  openings?: readonly SlabOpeningSpec[];
  /** Optional upward-recessed ceiling cove cutouts punched through the slab. */
  coves?: readonly CeilingCoveCutoutSpec[];
  /** Optional recessed tray ceiling perimeter cutout (`true` for defaults or `CeilingTraySpec`). */
  tray?: boolean | CeilingTraySpec;
  origin?: 'top' | 'bottom' | 'center';
}

/** Options for `THREE.Architecture.WallGeometry`. */
export interface WallOptions {
  length?: number;
  width?: number;
  height?: number;
  thickness?: number;
  depth?: number;
  openings?: readonly WallOpeningSpec[];
  baseboardHeight?: number;
  baseboardProjection?: number;
  /** Which face(s) receive baseboards: `'both'` (default), `'front'` (`+Z`), or `'back'` (`-Z`). */
  baseboardSide?: 'both' | 'front' | 'back';
  corniceHeight?: number;
  corniceProjection?: number;
  /** Which face(s) receive cornices: `'both'` (default), `'front'` (`+Z`), or `'back'` (`-Z`). */
  corniceSide?: 'both' | 'front' | 'back';
  /**
   * Optional one-way interior cutaway side (`'front'` cuts the `+Z` exterior
   * face above `curbHeight` leaving inward `-Z` normals; `'back'` cuts `-Z`
   * leaving inward `+Z` normals) for `THREE.FrontSide` room inspection.
   */
  cutaway?: 'front' | 'back';
  /** Closed floor-plan curb height in meters when `cutaway` is set (default `0.22`). */
  curbHeight?: number;
  origin?: 'floor' | 'center';
}

/** One centerline wall segment inside `WallNetworkGeometry` / `buildWallNetwork`. */
export interface WallSegmentSpec {
  id?: string;
  /** Plan start point `[x, z]` in meters. */
  start: readonly [number, number];
  /** Plan end point `[x, z]` in meters. */
  end: readonly [number, number];
  /** Wall thickness in meters (defaults to `WallNetworkOptions.defaultThickness ?? 0.2`). */
  thickness?: number;
  /** Wall height in meters (defaults to `WallNetworkOptions.defaultHeight ?? 2.8`). */
  height?: number;
  /** Bottom elevation in meters (default `0`; absolute world Y when `levelY` is `0`, and reference datum for `opening.y`). */
  baseY?: number;
  /**
   * Piecewise-linear bottom elevation profile `[[t, y], ...]` where `t ∈ [0, 1]` is normalized
   * progress along authored `start → end` and `y` is elevation in meters (absolute world Y when
   * `levelY` is `0`). Supports slopes and vertical steps (repeated `t`).
   */
  baseYProfile?: readonly (readonly [number, number])[];
  /**
   * Piecewise-linear top elevation profile `[[t, y], ...]` where `t ∈ [0, 1]` is normalized
   * progress along authored `start → end` and `y` is elevation in meters (absolute world Y when
   * `levelY` is `0`). Defaults to flat `baseY + height` when omitted.
   */
  topYProfile?: readonly (readonly [number, number])[];
  openings?: readonly WallOpeningSpec[];
  /**
   * Plan alignment of the wall relative to the directed line `start → end` with unit
   * XZ vector `(dx, dz)` (viewed from `+Y` looking down; front/right normal is `(-dz, dx)`,
   * back/left normal is `(dz, -dx)`):
   * - `'center'` (default): centerline lies on `start → end`.
   * - `'left'`: left (back) face lies on `start → end`; centerline shifts by `(-dz, dx) * thickness / 2`
   *   (e.g. `z = +t/2` for a wall along `+X`, so a CW room's outer face tracks the boundary).
   * - `'right'`: right (front) face lies on `start → end`; centerline shifts by `(dz, -dx) * thickness / 2`
   *   (e.g. `z = -t/2` for a wall along `+X`, so a CCW room's outer face tracks the boundary).
   * Shared raw endpoints whose incident walls form 2 distinct shifted lines (L/T/X junctions)
   * auto-intersect their aligned centerlines within `miterLimit`; clusters with 3+ distinct
   * non-collinear shifted lines are left un-intersected.
   */
  align?: 'center' | 'left' | 'right';
  baseboardHeight?: number;
  baseboardProjection?: number;
  baseboardSide?: 'both' | 'front' | 'back';
  corniceHeight?: number;
  corniceProjection?: number;
  corniceSide?: 'both' | 'front' | 'back';
  /** Named material slot shorthand applied to both `frontMaterial` and `backMaterial`. */
  materialKey?: string;
  /** Named material slot for the front (`+Z` local / right-of-direction) face. */
  frontMaterial?: string;
  /** Named material slot for the back (`-Z` local / left-of-direction) face. */
  backMaterial?: string;
  /** Named material slot for opening returns (jambs, sills, heads, circular barrels); ignored when `returnSplit` is set. */
  returnMaterial?: string;
  /**
   * Optional depth split in `[0, 1]` measured from the front face: assigns the front
   * fraction of each opening reveal to `frontMaterial` (or slot 0) and the remainder
   * to `backMaterial` (or slot 1). Takes precedence over `returnMaterial` when both are set.
   */
  returnSplit?: number;
}

/** Options for `THREE.Architecture.WallNetworkGeometry` and `buildWallNetwork`. */
export interface WallNetworkOptions {
  walls: readonly WallSegmentSpec[];
  defaultHeight?: number;
  defaultThickness?: number;
  baseboardHeight?: number;
  baseboardProjection?: number;
  baseboardSide?: 'both' | 'front' | 'back';
  corniceHeight?: number;
  corniceProjection?: number;
  corniceSide?: 'both' | 'front' | 'back';
  /** Endpoint and T-junction snapping tolerance in meters (default `0.002`). */
  snapTolerance?: number;
  /** Maximum miter projection ratio before bevel fallback on acute corners (default `4`). */
  miterLimit?: number;
  /** Floor elevation Y in meters (default `0`). */
  levelY?: number;
}

/** One flight segment in a multi-flight staircase (`THREE.Architecture.StaircaseGeometry`). */
export interface StairFlightSpec {
  /** Number of steps (risers) in this flight. */
  steps: number;
  /** Turn direction at the top of this flight (omitted on the final flight). */
  turn?: 'left' | 'right' | 'straight';
  /**
   * Corner geometry at the top of this flight (ignored on the final flight):
   * - `'landing'` (default): rectangular flat landing slab.
   * - `'winder'`: 90° diagonal kite-tread winder corner.
   * - `'winder-180'`: 180° double-corner diagonal kite-tread winder turn.
   */
  corner?: 'landing' | 'winder' | 'winder-180';
  /** Landing depth along the incoming flight direction in meters (default `width`). */
  landingDepth?: number;
  /** Number of diagonal kite treads inside a winder corner (default `3` for 90°, `6` for 180°). */
  winderSteps?: number;
}

/** Author-time attachment frame exposed on `StaircaseGeometry.userData.frames`. */
export interface StairFrame {
  position: [number, number, number];
  normal: [number, number, number];
  up: [number, number, number];
}

/** Staircase underside profile style (`THREE.Architecture.StaircaseGeometry`). */
export type StairUndersideStyle = 'solid' | 'sloped' | 'stepped';

/** Guardrail / balustrade infill style (`THREE.Architecture.RailingGeometry` & `StaircaseGeometry`). */
export type RailingStyle =
  | 'baluster'
  | 'spindle'
  | 'horizontal-bar'
  | 'panel'
  | 'glass'
  | 'cable'
  | 'pony-wall';

/** Cross-section silhouette for `'baluster'` / `'spindle'` vertical pickets. */
export type RailingBalusterProfile = 'square' | 'round' | 'turned';

/** Top cap rail treatment for `'pony-wall'` guardrails. */
export type RailingPonyCapStyle = 'flush' | 'overhang' | 'none';

/** Glass balustrade mounting hardware style for `style: 'glass'`. */
export type RailingGlassMountStyle = 'channel' | 'spigot' | 'standoff';

/** Per-side staircase railing style (`'none'`, `'wall-handrail'`, or any `RailingStyle`). */
export type StairSideRailingStyle =
  | 'none'
  | 'wall-handrail'
  | 'baluster'
  | 'spindle'
  | 'horizontal-bar'
  | 'panel'
  | 'glass'
  | 'cable'
  | 'pony-wall';

/** Detailed per-side railing configuration for `StaircaseOptions.leftRailing` / `rightRailing`. */
export interface StairSideRailingConfig {
  /** Side railing type (`'none'`, `'wall-handrail'`, or any `RailingStyle`). */
  style: StairSideRailingStyle;
  /** Optional 0-based flight indices receiving this railing (omitted = all flights). */
  flights?: readonly number[];
  /** Guardrail / handrail height above walking surface in meters (default `railingHeight` or `0.95` / `0.90`). */
  height?: number;
  /** `'pony-wall'` wall thickness in meters (default `0.12`). */
  wallThickness?: number;
  /** `'pony-wall'` cap treatment (`'flush' | 'overhang' | 'none'`, default `'overhang'`). */
  capStyle?: RailingPonyCapStyle;
  /** `'pony-wall'` cap thickness in meters (default `0.025`). */
  capThickness?: number;
  /** `'pony-wall'` cap overhang per side in meters (default `0.02`). */
  capOverhang?: number;
  /** `'glass'` glass panel thickness in meters (default `0.012`). */
  glassThickness?: number;
  /** `'glass'` mount hardware (`'channel' | 'spigot' | 'standoff'`, default `'spigot'`). */
  mountStyle?: RailingGlassMountStyle;
  /** `'glass'` optional slim top cap rail (default `false`). */
  topRail?: boolean;
  /** `'baluster'` / `'spindle'` picket silhouette (`'square' | 'round' | 'turned'`). */
  balusterProfile?: RailingBalusterProfile;
  /** Post / panel bay spacing in meters (default `1.5`). */
  postSpacing?: number;
  /** Baluster center-to-center spacing in meters (default `0.1`). */
  balusterSpacing?: number;
  /** Horizontal infill bars/cables count for `'horizontal-bar'` / `'cable'`. */
  horizontalBars?: number;
  /** `'wall-handrail'` cross-section profile (`'round' | 'square'`, default `'round'`). */
  profile?: 'round' | 'square';
  /** `'wall-handrail'` rail diameter/width in meters (default `0.038`). */
  diameter?: number;
  /** Alias for `diameter` (`'wall-handrail'` rail width in meters, default `0.038`). */
  width?: number;
  /** `'wall-handrail'` clear gap from host wall face in meters (default `0.05`). */
  wallClearance?: number;
  /** `'wall-handrail'` mounting bracket spacing in meters (default `1.2`). */
  bracketSpacing?: number;
  /** `'wall-handrail'` ADA 90° mitered wall returns (default `true`). */
  returns?: boolean;
  /** `'wall-handrail'` recessed underside emissive LED channel (default `false`). */
  ledStrip?: boolean;
}

/** Per-side staircase railing specification (style shorthand or detailed config object). */
export type StairSideRailingSpec = StairSideRailingStyle | StairSideRailingConfig;

/** Options for `THREE.Architecture.StaircaseGeometry`. */
export interface StaircaseOptions {
  mode?:
    | 'straight'
    | 'l-shape'
    | 'u-shape'
    | 'spiral'
    | 'multi-flight'
    | 'winder-l'
    | 'winder-u';
  turn?: 'left' | 'right';
  rise?: number;
  height?: number;
  width?: number;
  treadDepth?: number;
  maxRiserHeight?: number;
  treadThickness?: number;
  nosing?: number;
  /** Backwards-compatible shorthand when `underside` is omitted: `true` -> `'solid'`, `false` -> `'stepped'`. */
  solid?: boolean;
  /**
   * Underside profile (takes precedence over `solid` when specified):
   * - `'solid'` (default when `solid !== false`): closed solid carriage.
   * - `'sloped'`: smooth continuous sloped drywall/plaster soffit at perpendicular `waistThickness` connecting seamlessly into landing undersides (and smooth helical/sloped undersides on spiral & winder stairs), emitted on a dedicated `'soffit'` material slot.
   * - `'stepped'` (default when `solid === false`): open-riser floating treads with twin side stringer beams.
   */
  underside?: StairUndersideStyle;
  /** Perpendicular slab/soffit waist thickness below step inner corners for `underside: 'sloped'` in meters (default `0.18`, clamped `[0.08, 0.45]`). */
  waistThickness?: number;
  landingDepth?: number;
  flightGap?: number;
  turns?: number;
  innerRadius?: number;
  /** Arbitrary N-flight layout (used when `mode === 'multi-flight'` or provided directly). */
  flights?: readonly StairFlightSpec[];
  /** Default number of diagonal kite treads per winder corner (default `3` for 90°, `6` for 180°). */
  winderSteps?: number;
  /** Add a top landing slab (meters, or `true` for default `width`). Supported on `spiral` and linear/multi-flight modes. */
  topLanding?: boolean | number;
  /** Add watertight guard/handrails along flights, landings, winders, and spiral treads (default `false`). */
  railings?: boolean;
  /** Guardrail height above tread nosing / landing in meters (default `0.95`). */
  railingHeight?: number;
  /** Default guardrail style when `railings: true` or `leftRailing`/`rightRailing` is `true` (default `'baluster'`). */
  railingStyle?: RailingStyle;
  /** Per-side railing on the local `-X` side (matching `turn: 'left'`): `boolean`, style name, or config object. */
  leftRailing?: boolean | StairSideRailingSpec;
  /** Per-side railing on the local `+X` side (matching `turn: 'right'`): `boolean`, style name, or config object. */
  rightRailing?: boolean | StairSideRailingSpec;
  origin?: 'floor' | 'center';
}

/** Roof silhouette style for `THREE.Architecture.RoofGeometry`. */
export type RoofStyle =
  | 'gable'
  | 'hip'
  | 'shed'
  | 'mansard'
  | 'gambrel'
  | 'flat-parapet';

/** Options for `THREE.Architecture.RoofGeometry`. */
export interface RoofOptions {
  style?: RoofStyle;
  width?: number;
  depth?: number;
  length?: number;
  pitchDeg?: number;
  height?: number;
  overhang?: number;
  thickness?: number;
  fasciaHeight?: number;
  parapetThickness?: number;
  /**
   * Perimeter sides whose parapet wall is omitted when `style: 'flat-parapet'`
   * (for abutting co-level flat roof wings): `'n'`/`'north'` (`-Z`),
   * `'s'`/`'south'` (`+Z`), `'e'`/`'east'` (`+X`), `'w'`/`'west'` (`-X`).
   */
  openSides?: ReadonlyArray<
    'n' | 's' | 'e' | 'w' | 'north' | 'south' | 'east' | 'west'
  >;
  solid?: boolean;
  origin?: 'eave' | 'center';
}

/** Architectural door leaf style. */
export type DoorStyle =
  | 'flush'
  | 'panel-1'
  | 'panel-2'
  | 'panel-4'
  | 'panel-6'
  | 'vision-lite'
  | 'half-lite'
  | 'full-lite'
  | 'french'
  | 'louvered'
  | 'arched';

/** Preset multi-panel sliding door track pattern (`O` = fixed panel, `X` = operable sliding panel). */
export type DoorTrackPattern = 'OX' | 'XO' | 'OXO' | 'OXXO';

/** Architectural door operation mechanism. */
export type DoorOperation =
  | 'swing'
  | 'slider'
  | 'barn'
  | 'pocket'
  | 'bifold'
  | 'bypass'
  | 'sectional';

/**
 * Door hardware trim style. Defaults by operation: `swing` -> `lever`,
 * `pocket` -> `edge-pull`, `bypass` -> `recessed-pull`, `slider` / `barn` ->
 * `pull`, `bifold` -> `knob`. An explicit `handle` always wins.
 */
export type DoorHandleStyle =
  | 'lever'
  | 'knob'
  | 'push-bar'
  | 'pull'
  | 'edge-pull'
  | 'recessed-pull'
  | 'none';

/** Options for `THREE.Architecture.DoorGeometry`. */
export interface DoorOptions {
  style?: DoorStyle;
  operation?: DoorOperation;
  /** Leaf count: swing `1 | 2`, bifold `2 | 4`, slider `2 | 3 | 4` (`'OX'` / `'OXO'` / `'OXXO'`), bypass `2 | 3` panels (default `2`). */
  leaves?: 1 | 2 | 3 | 4;
  hinge?: 'left' | 'right';
  swingDirection?: 'in' | 'out';
  /** Slider panel layout (`O` = fixed, `X` = operable): presets `'OX'` / `'XO'` / `'OXO'` / `'OXXO'` or custom `X`/`O` pattern. */
  trackPattern?: DoorTrackPattern | (string & {});
  slideSide?: 'left' | 'right' | 'bi-parting';
  handle?: DoorHandleStyle;
  width?: number;
  height?: number;
  thickness?: number;
  /** `'full-lite'` only: vertical left/right perimeter stile width in meters (default `0.09`). */
  stileWidth?: number;
  /** `'full-lite'` only: top horizontal rail height in meters (default `0.09`). */
  railWidth?: number;
  /** `'full-lite'` only: bottom kick rail height in meters (default `0.15`). */
  bottomRailHeight?: number;
  includeFrame?: boolean;
  frameWidth?: number;
  frameDepth?: number;
  openFraction?: number;
  openAngleDeg?: number;
  /** Whether lite styles (`vision-lite`, `half-lite`, `full-lite`, `french`) include group-1 glazing panes (default `true`). */
  glazing?: boolean;
  /**
   * Trimless opening: no casing; the jambs and head become a flush 12.5 mm
   * return spanning the full `frameDepth` (set it to the wall thickness).
   * `pocket` doors keep the split-jamb center slot on the pocket side.
   * `frameWidth` is ignored when `true`. Default `false`.
   */
  trimless?: boolean;
  /** Add a louvered return-air (HVAC transfer) grille low on each leaf face (default `false`). */
  returnGrille?: boolean;
  /**
   * Split the frame and leaf finish in two: faces pointing to the exterior
   * (`+Z`) stay in group `0`, every other frame / leaf face moves to group
   * `3`. Material group slots are `0: frame/extFrame`, `1: glass`,
   * `2: hardware`, `3: intFrame` (when `splitFrame: true`), `4: track`
   * (`bypass` / `sectional` overhead tracks & floor guides), and `5: reveal`
   * (`recessed-pull` cup backing & trimless `pocket` split-jamb slot / header
   * groove). Use `THREE.Architecture.materials(geo, spec)` or `createDoorGroup`
   * with a named material map `{frame, leaf, extFrame, intFrame, glass,
   * hardware, track, reveal}` so all emitted slots receive sensible defaults.
   * Default `false`.
   */
  splitFrame?: boolean;
  origin?: 'floor' | 'center';
  /**
   * Parts to emit (default `'all'`, the full door): `'frame'` is everything
   * that stays put (frame / casing, barn track + standoffs, pocket header and
   * jambs); `'leaves'` is the moving leaves with their glazing and handles, in
   * door-local coordinates at the current pose.
   */
  part?: 'all' | 'frame' | 'leaves';
  /** With `part: 'leaves'`, emit only leaf `geometry.userData.leaves[leafIndex]`. */
  leafIndex?: number;
  /** `'sectional'` only: number of stacked horizontal roll-up panels (`3..8`, default `4`). */
  sections?: number;
  /** `'sectional'` only: overhead 90° track elbow radius in meters (`0.15..0.5`, default `0.30`). */
  trackRadius?: number;
  /** `'sectional'` only: headroom above the door header for tracks & torsion bar (`0.25..1.2`, default `0.35`). */
  headroom?: number;
  /**
   * `'pocket'` only: `'proud'` leaves 12% of the leaf exposed when open
   * (default, `0.88` travel); `'flush'` retracts 100% into the pocket (`1.0`
   * travel) for flush pop-out edge-pull installations.
   */
  pocketRecess?: 'proud' | 'flush';
  /**
   * `'pocket'` only: fraction of leaf width traveled into the pocket when open
   * (`0.5..1.0`, default `1.0` when `pocketRecess === 'flush'`, else `0.88`).
   */
  pocketTravelFraction?: number;
  /** `'bypass'` only: recesses overhead track flush into header so slab tops align with `pocket` doors. */
  recessedTrack?: boolean;
  /** Wood-grain UV orientation on door leaves (`'horizontal'` default, `'vertical'` swaps U/V). */
  grainDirection?: 'horizontal' | 'vertical';
}

/** Hinge / slide metadata of one door leaf (`DoorGeometry.userData.leaves`). */
export interface DoorLeafInfo {
  index: number;
  operation: DoorOperation;
  /** `rotate` about `axis` through `pivot`, `slide` along `axis`, or `fixed` (stationary slider panel). */
  motion: 'rotate' | 'slide' | 'fixed';
  /** Hinge point (`rotate`) or closed leaf center (`slide` / `fixed`), door-local meters. */
  pivot: [number, number, number];
  /** Rotation axis (`rotate`) or unit slide direction (`slide`). */
  axis: [number, number, number];
  /** Signed full-open angle about `axis` (relative to `parent` for bifold followers). */
  openAngleDeg?: number;
  /** Signed angle of the emitted pose (relative to `parent` for bifold followers). */
  angleDeg?: number;
  /** Full-open travel along `axis` (m). */
  travel?: number;
  /** Slide offset of the emitted pose (m). */
  offset?: number;
  /** Bifold follower: index of the leaf whose motion carries this leaf's pivot. */
  parent?: number;
}

/** Options for `THREE.Architecture.createDoorGroup`. */
export interface DoorGroupOptions extends DoorOptions {
  /** Unique node-name prefix (default `Door1`, `Door2`, ...); leaf pivots are `<name>_leaf<i>`. */
  name?: string;
  /** Toggle animation length in seconds (default `0.6`). */
  duration?: number;
  /** Optional material (or `[frame, glass, hardware]` array) applied only to `<name>_frame`. */
  frameMaterial?: unknown;
  /**
   * When `true` on multi-leaf doors (double swing, `OXXO` slider, bi-parting
   * barn/pocket, 4-panel bifold), clicking any operable leaf toggles all
   * operable leaves together in sync.
   */
  linkedLeaves?: boolean;
}

/** Horizontal XZ point or direction vector (`[x, z]` or 3D `[x, y, z]`, ignoring Y). */
export type WorldXZPointOrVec =
  | readonly [number, number]
  | readonly [number, number, number];

/** Horizontal XZ direction vector (`[dx, dz]` or 3D `[dx, dy, dz]`, ignoring Y). */
export type WorldXZDirection = WorldXZPointOrVec;

/** World-space orientation intent for `THREE.Architecture.resolveDoorOrientation`. */
export interface DoorOrientationIntent {
  /** World-space horizontal direction vector toward the desired hinge jamb (relative direction, not a world point; use `hingePoint` for a world position). */
  hingeToward?: WorldXZDirection;
  /** World-space horizontal direction vector toward the desired swing side (relative direction, not a world point; use `swingPoint` for a world position). */
  swingToward?: WorldXZDirection;
  /** World-space horizontal direction vector toward the desired slide direction (relative direction, not a world point; use `slidePoint` for a world position). */
  slideToward?: WorldXZDirection;
  /** World-space XZ point (`[x, z]` or `[x, y, z]`) on the desired hinge side, resolved relative to the wall midpoint `(wallStart + wallEnd) * 0.5`. */
  hingePoint?: WorldXZPointOrVec;
  /** World-space XZ point (`[x, z]` or `[x, y, z]`) on the desired swing side, resolved relative to the wall midpoint `(wallStart + wallEnd) * 0.5`. */
  swingPoint?: WorldXZPointOrVec;
  /** World-space XZ point (`[x, z]` or `[x, y, z]`) on the desired slide side, resolved relative to the wall midpoint `(wallStart + wallEnd) * 0.5`. */
  slidePoint?: WorldXZPointOrVec;
}

/** Door-local orientation options matching `DoorOptions` / `createDoorGroup`. */
export interface DoorOrientationResult {
  hinge: 'left' | 'right';
  swingDirection: 'in' | 'out';
  slideSide: 'left' | 'right';
}

/** Architectural window style and sash operation. */
export type WindowStyle =
  | 'fixed'
  | 'picture'
  | 'single-hung'
  | 'double-hung'
  | 'slider'
  | 'casement'
  | 'awning'
  | 'hopper'
  | 'mullion-grid'
  | 'arched'
  | 'round'
  | 'corner-90';

/** Options for `THREE.Architecture.WindowGeometry`. */
export interface WindowOptions {
  style?: WindowStyle;
  width?: number;
  height?: number;
  frameWidth?: number;
  frameDepth?: number;
  openFraction?: number;
  topOpenFraction?: number;
  trackPattern?: string;
  hinge?: 'left' | 'right';
  leaves?: 1 | 2;
  casing?: boolean;
  mullionsX?: number;
  cols?: number;
  mullionsY?: number;
  rows?: number;
  sill?: boolean;
  sillDepth?: number;
  sillThickness?: number;
  /** Whether window lites include group-1 glazing panes (default `true`). */
  glazing?: boolean;
  /**
   * `'corner-90'` only: length of the return leg that runs back along `-Z`
   * from the `+X` end (default `width`). The two butt-glazed panes meet
   * without a corner post.
   */
  returnWidth?: number;
  /**
   * Split the frame / sash finish for clad windows: `+Z` (exterior) faces
   * stay in group `0`, the rest move to group `3`. Pass 4 materials
   * `[extFrame, glass, extFrame, intFrame]` (groups without a material are not
   * drawn) or use the `{extFrame, intFrame}` material map of
   * `createWindowGroup`, which pads short arrays. Default `false`.
   */
  splitFrame?: boolean;
  /**
   * Optional full wall depth (`> frameDepth`): emits flush exterior (`+Z`, group 0)
   * and interior (`-Z`, group 3) jamb return liners spanning `[-wallDepth/2, +wallDepth/2]`.
   */
  wallDepth?: number;
  /** Optional exterior finish (`THREE.Material`, hex number, or CSS color) — auto-enables `splitFrame`. */
  exteriorFinish?: unknown;
  /** Optional interior finish (`THREE.Material`, hex number, or CSS color) — auto-enables `splitFrame`. */
  interiorFinish?: unknown;
  /** Circular/arched curve smoothness (`16..128`, default `64` for `style: 'round'`). */
  segments?: number;
  /** `'corner-90'` only: optional square corner mullion post width in meters (`0` = butt-glazed). */
  cornerPostWidth?: number;
  /** `'full'` (default) emits interior return liner & casing; `'flush-return'` omits interior frame past the glazing unit. */
  interiorFrame?: 'full' | 'flush-return';
  /** Inward offset (meters, toward `-Z`) of the frame/glazing plane inside `wallDepth` (`[-(wallDepth-frameDepth)/2, +(wallDepth-frameDepth)/2]`). */
  recess?: number;
  origin?: 'center' | 'sill';
}

/** Per-sash metadata emitted on `createWindowGroup(...).userData.window.sashes`. */
export interface WindowSashInfo {
  index: number;
  motion: 'rotate' | 'slide' | 'fixed';
  pivot: [number, number, number];
  axis: [number, number, number];
  openAngleDeg?: number;
  travel?: number;
}

/** Options for `THREE.Architecture.createWindowGroup`. */
export interface WindowGroupOptions extends WindowOptions {
  /** Unique node-name prefix (default `Window1`, `Window2`, ...); sashes are `<name>_sash<i>`. */
  name?: string;
  /** Toggle animation length in seconds (default `0.5`). */
  duration?: number;
  /** Override swing/tilt angle in degrees (defaults: casement `72`, awning `45`, hopper `35`). */
  openAngleDeg?: number;
  /** Optional material (or `[frame, glass]` array) applied only to `<name>_frame`. */
  frameMaterial?: unknown;
  /** When `true` on multi-sash windows, clicking any operable sash toggles all operable sashes in sync. */
  linkedSashes?: boolean;
}

/** Options for `THREE.Architecture.createElevatorGroup`. */
export interface ElevatorGroupOptions {
  /** Unique node-name prefix (default `Elevator1`, `Elevator2`, ...); cab node is `<name>_cab`. */
  name?: string;
  /** Clear interior cab width in meters (default `1.5`, clamped `0.9..4.0`). */
  width?: number;
  /** Clear interior cab depth in meters (default `1.6`, clamped `0.9..4.0`). */
  depth?: number;
  /** Clear interior cab height in meters (default `2.35`, clamped `1.9..3.5`). */
  height?: number;
  /** Floor stop elevations in meters (default `[0, 3.0]`, 2..16 stops). */
  floors?: readonly number[];
  /** 0-based initial floor index (default `0`). */
  initialFloor?: number;
  /** Cab travel speed in m/s used to size floor-button interpolation duration (default `1.5`). */
  speed?: number;
  /** Explicit cab travel duration in seconds (overrides `speed` calculation). */
  duration?: number;
  /** Clear front doorway width in meters (default `min(0.95, width * 0.65)`). */
  doorWidth?: number;
  /** Clear front doorway height in meters (default `min(2.1, height - 0.15)`). */
  doorHeight?: number;
  /** Sliding cab door style (default `'bi-parting'`). */
  doorType?: 'bi-parting' | 'single-slide' | 'none';
  /** Door slide animation duration in seconds (default `0.7`). */
  doorDuration?: number;
  /** Include rear steel guide rails & exterior hall call buttons on each floor (default `true`). */
  shaft?: boolean;
  /** Include interior rear safety handrail (default `true`). */
  handrail?: boolean;
}

/** Options for `THREE.Architecture.RailingGeometry`. */
export interface RailingOptions {
  style?: RailingStyle;
  length?: number;
  height?: number;
  postSpacing?: number;
  balusterSpacing?: number;
  /** Vertical picket silhouette for `'baluster'` / `'spindle'` (default `'square'` for `'baluster'`, `'round'` for `'spindle'`). */
  balusterProfile?: RailingBalusterProfile;
  postSize?: number;
  railWidth?: number;
  railHeight?: number;
  /** Horizontal infill members for `'horizontal-bar'` and `'cable'` (cable default: 76 mm max spacing). */
  horizontalBars?: number;
  /** `'pony-wall'` only: framed half-height wall thickness in meters (default `0.12`, clamped `[0.04, 0.45]`). */
  wallThickness?: number;
  /** `'pony-wall'` only: top cap rail treatment (default `'overhang'`). */
  capStyle?: RailingPonyCapStyle;
  /** `'pony-wall'` only: top cap rail thickness in meters (default `0.025`). */
  capThickness?: number;
  /** `'pony-wall'` only: per-side overhang beyond `wallThickness` when `capStyle === 'overhang'` (default `0.02`). */
  capOverhang?: number;
  /** `'glass'` only: tempered glass panel thickness in meters (default `0.012`, clamped `[0.006, 0.03]`). */
  glassThickness?: number;
  /** `'glass'` only: mounting hardware style (`'channel'` base shoe, `'spigot'` deck clamps, or `'standoff'` circular side buttons; default `'spigot'`). */
  mountStyle?: RailingGlassMountStyle;
  /** `'glass'` only: add slim top cap rail above glass panels (default `false` for frameless glass). */
  topRail?: boolean;
  /**
   * Polyline guard path `[[x, y, z], ...]` (2..128 points, meters). `y` is the
   * walking surface under each point (stair nosing line, landing, balcony), so
   * rails, infill, glass, pony walls, and cables follow sloped stairs; dense
   * points trace curved walls (a post at every vertex). Replaces `length` when
   * given; points closer than `postSize` in plan merge (keeping the higher `y`),
   * and the plan length is capped at 100 m. Detail is thinned uniformly to stay
   * within ~40k vertices (with a TL211 warning).
   */
  path?: ReadonlyArray<readonly [number, number, number]>;
  origin?: 'floor' | 'center';
}

/** Options for `THREE.Architecture.WallHandrailGeometry`. */
export interface WallHandrailOptions {
  /** 2..64 3D wall-surface anchor points `[[x, y, z], ...]` at handrail height along a sloped stair or level wall. */
  path: ReadonlyArray<readonly [number, number, number]>;
  /** Horizontal unit normal `[nx, ny, nz]` pointing away from the host wall (validated non-zero and normalized). */
  wallNormal: readonly [number, number, number];
  /** Handrail cross-section profile (`'round'` or `'square'`, default `'round'`). */
  profile?: 'round' | 'square';
  /** Handrail outer diameter (or square side width) in meters (default `0.038`). */
  diameter?: number;
  /** Alias for `diameter` (square rail width in meters, default `0.038`). */
  width?: number;
  /** Clear gap from host wall face (`wallNormal` offset `0`) to rail inner edge in meters (default `0.05`). */
  wallClearance?: number;
  /** Center-to-center mounting bracket spacing along the run in meters (default `1.2`). */
  bracketSpacing?: number;
  /** Emit ADA 90° mitered wall returns terminating cleanly into the wall plane at start & end (default `true`). */
  returns?: boolean;
  /** Emit a recessed underside linear emissive LED strip on its own `'emissive'` material group (default `false`). */
  ledStrip?: boolean;
}

/** Options for `THREE.Architecture.createWallHandrailGroup`. */
export interface WallHandrailGroupOptions extends WallHandrailOptions {
  /** Unique node-name prefix (default `WallHandrail1`, `WallHandrail2`, ...). */
  name?: string;
  /** Optional `userData.xr.lighting` overrides attached to the underside LED mesh when `ledStrip: true`, or `false` to omit `userData.xr.lighting`. */
  lighting?: Record<string, unknown> | false;
}

/** Cutout rectangle in the ceiling plane (`SlabGeometry` opening-compatible). */
export interface CeilingCutout {
  shape: 'rect';
  x: number;
  z: number;
  width: number;
  depth: number;
}

/** Recessed ceiling cove profile style. */
export type CeilingCoveStyle = 'slot' | 'shelf' | 'recessed-led';

/** One upward-recessed ceiling cove cutout and housing specification. */
export interface CeilingCoveCutoutSpec {
  /** Center X in slab plan coordinates (m, default `0`). */
  x?: number;
  /** Center Z in slab plan coordinates (m, default `0`). */
  z?: number;
  /** Cove opening width along local X in meters (must be `> 0`). */
  width: number;
  /** Cove opening depth along local Z in meters (must be `> 0`). */
  depth: number;
  /** Upward recess depth above the ceiling finish plane `yClg` (m, strictly `> 0`; default `0.12` slot / `0.15` shelf / `0.035` recessed-led). */
  recessDepth?: number;
  /** Alias for `recessDepth`. */
  recess?: number;
  /** Plan rotation around Y in radians (default `0`). */
  rotationY?: number;
  /** Cove housing profile (`'slot'`, `'shelf'` with concealed knife-edge LED ledge, or `'recessed-led'`). */
  style?: CeilingCoveStyle;
  /** Alias for `style` (harmonized with `RecessedCoveOptions.profile`). */
  profile?: CeilingCoveStyle;
  /** `'shelf'` only: concealed inward knife-edge shelf width in meters (default `0.08`). */
  shelfWidth?: number;
  /** `'shelf'` only: upward lift of shelf bottom above ceiling finish plane `yClg` (m, must be `>= 0`; default `0.015`). */
  shelfLift?: number;
  /** Whether to emit the concealed emissive LED strip mesh tagged with `userData.xr.lighting` (default `true`). */
  ledStrip?: boolean;
  /** Optional `userData.xr.lighting` overrides attached to the LED strip mesh, or `false` to omit `userData.xr.lighting` (default `{ role: 'interior-lamp', duskThreshold: 10, fadeWidth: 12, emissivePeak: 2.5 }`). */
  lighting?: Record<string, unknown> | false;
}

/** Tray ceiling side transition profile. */
export type CeilingTrayProfile = 'stepped' | 'beveled';

/** Recessed tray ceiling specification for `createCeilingGroup` and `SlabGeometry`. */
export interface CeilingTraySpec {
  /** Perimeter soffit border inset from the outer ceiling boundary (m, default `0.55`). Rectangular ceilings also accept `[insetX, insetZ]`. */
  inset?: number | readonly [number, number];
  /** Total upward recess depth above the ceiling finish plane `yClg` (m, strictly `> 0`, default `0.25`). */
  recessDepth?: number;
  /** Alias for `recessDepth`. */
  recess?: number;
  /** Tray side transition profile: `'stepped'` (crisp 90° modern step, default) or `'beveled'` (angled sloped sides). */
  profile?: CeilingTrayProfile;
  /** Alias for `profile`. */
  style?: CeilingTrayProfile;
  /** `'beveled'` only: horizontal inward run of the angled tray side slope (m; default `min(recessDepth, ...)` for a 45° tray bevel, clamped safely so the raised flat ceiling field stays positive). */
  bevelWidth?: number;
  /** Number of upward tray tiers (`1 | 2`, default `1`). */
  tiers?: 1 | 2;
  /** `tiers: 2` only: additional inward step width for the upper tier (m, default `0.35`). */
  tierInset?: number;
  /** Emit a concealed perimeter uplighting LED strip tucked along the inner tray ledge (default `true`). */
  ledStrip?: boolean;
  /** Concealed inward LED shelf width in meters (default `0.08`). */
  shelfWidth?: number;
  /** Upward lift of the LED shelf bottom above `yClg` (m, `>= 0`, default `0.015`). */
  shelfLift?: number;
  /** Optional `userData.xr.lighting` overrides attached to the LED strip mesh, or `false` to omit `userData.xr.lighting` (default `{ role: 'interior-lamp', duskThreshold: 10, fadeWidth: 12, emissivePeak: 2.5 }`). */
  lighting?: Record<string, unknown> | false;
}

/** Options for `THREE.Architecture.createCeilingGroup`. */
export interface CeilingGroupOptions extends SlabOptions {
  /** Unique node-name prefix (default `Ceiling1`, `Ceiling2`, ...). */
  name?: string;
  /** Reference elevation Y of the ceiling slab in meters (default `0`; with default `origin: 'bottom'`, finished ceiling plane `yClg = ceilingY`). */
  ceilingY?: number;
  /** Optional upper plenum Y limit in meters: throws if any cove or tray's `yClg + recessDepth > plenumTopY`. */
  plenumTopY?: number;
  /** Optional maximum upward recess depth in meters: throws if any cove or tray's `recessDepth > maxRecessDepth`. */
  maxRecessDepth?: number;
}

/** Options for `THREE.Architecture.createRecessedCove`. */
export interface RecessedCoveOptions {
  /** `'slot'` drywall reveal, `'shelf'` indirect cove with a hiding lip, or `'recessed-led'` aluminum LED channel. */
  profile?: 'slot' | 'shelf' | 'recessed-led';
  /** Run length along X (m, default `2.4`). */
  length?: number;
  /** Clear opening width in the ceiling (m; defaults `0.1` / `0.12` / `0.05`). */
  width?: number;
  /** Recess depth above the ceiling plane (m; defaults `0.1` / `0.15` / `0.035`). */
  depth?: number;
  /** `'shelf'` only: hidden ledge width beyond the opening on `+Z` (m, default `0.1`). */
  shelfWidth?: number;
}

/** Options for `THREE.Architecture.createRecessedLinearChannel`. */
export interface RecessedLinearChannelOptions {
  /** Run length along X (m, default `1.2`). */
  length?: number;
  /** Inner channel width (m, default `0.06`). */
  width?: number;
  /** Channel depth above the ceiling plane (m, default `0.07`). */
  depth?: number;
  /** Plaster-in mud flange width on each side (m, default `0.03`; `0` for none). */
  flange?: number;
  /** Diffuser lens inset above the ceiling plane (m, default `0.008`). */
  lensInset?: number;
}

/** Options for `THREE.Architecture.ColumnGeometry`. */
export interface ColumnOptions {
  style?: 'tuscan' | 'doric' | 'fluted' | 'square-pilaster' | 'h-column';
  height?: number;
  radius?: number;
  diameter?: number;
  entasis?: number;
  flutes?: number;
  baseHeight?: number;
  capitalHeight?: number;
  radialSegments?: number;
  origin?: 'floor' | 'center';
}

/** Options for `THREE.Architecture.ArchwayGeometry`. */
export interface ArchwayOptions {
  profile?: 'semicircular' | 'segmental' | 'pointed';
  span?: number;
  innerWidth?: number;
  height?: number;
  innerHeight?: number;
  pierWidth?: number;
  crownHeight?: number;
  depth?: number;
  thickness?: number;
  keystone?: boolean;
  impost?: boolean;
  origin?: 'floor' | 'center';
}

/**
 * Resolves world-axis door orientation intent into `DoorGeometry` / `createDoorGroup`
 * local options (`{ hinge, swingDirection, slideSide }`).
 *
 * Coordinate convention (matching `WallNetworkGeometry` / `WallGeometry` / `DoorGeometry`
 * when oriented at `rotationY = Math.atan2(-(endZ - startZ), endX - startX)`):
 * - Local `+X` runs along unit wall tangent `T = normalize(wallEnd - wallStart)` (`'right'`; `-X` = `'left'`).
 * - Local `+Y` is world up `(0, 1, 0)`.
 * - Local `+Z` is the right-hand front normal `N = T × +Y = (-T.z, 0, T.x)` (`swingDirection: 'out'`; `-Z` = `'in'`).
 *
 * All vector inputs accept 2D `[x, z]` or 3D `[x, y, z]` (using X and Z).
 */
export function resolveDoorOrientation(
  wallStart: WorldXZPointOrVec,
  wallEnd: WorldXZPointOrVec,
  intent: DoorOrientationIntent = {},
): DoorOrientationResult {
  const xz = (v: WorldXZPointOrVec): [number, number] => {
    const x = Number(v?.[0]);
    const z = Number(v?.length === 3 ? v[2] : v?.[1]);
    if (!v || (v.length !== 2 && v.length !== 3) || !Number.isFinite(x) || !Number.isFinite(z)) {
      throw new RangeError('resolveDoorOrientation: invalid XZ vector');
    }
    return [x, z];
  };
  const [sx, sz] = xz(wallStart);
  const [ex, ez] = xz(wallEnd);
  const dx = ex - sx;
  const dz = ez - sz;
  const len = Math.hypot(dx, dz);
  if (len < 1e-9) throw new RangeError('resolveDoorOrientation: degenerate wall');
  const tx = dx / len;
  const tz = dz / len;
  const mx = (sx + ex) * 0.5;
  const mz = (sz + ez) * 0.5;
  const pick = (
    dir: WorldXZPointOrVec | undefined,
    pt: WorldXZPointOrVec | undefined,
    ax: number,
    az: number,
    fb: boolean,
  ): boolean => {
    const raw = dir ?? pt;
    if (raw == null) return fb;
    const [x, z] = xz(raw);
    const dp = (dir != null ? x : x - mx) * ax + (dir != null ? z : z - mz) * az;
    return Math.abs(dp) <= 1e-12 ? fb : dp > 0;
  };
  const o = intent && typeof intent === 'object' ? intent : {};
  return {
    hinge: pick(o.hingeToward, o.hingePoint, tx, tz, false) ? 'right' : 'left',
    swingDirection: pick(o.swingToward, o.swingPoint, -tz, tx, true) ? 'out' : 'in',
    slideSide: pick(o.slideToward, o.slidePoint, tx, tz, true) ? 'right' : 'left',
  };
}

/** Adjacent opening descriptor for {@link checkPocketCavity}. */
export interface PocketCavityOtherOpening {
  /** Clear opening start distance from `wallStart` along `wallStart → wallEnd` (meters). */
  start: number;
  /** Clear opening width in meters. */
  width: number;
  /** Optional label used in diagnostic messages. */
  name?: string;
}

/** Options for {@link checkPocketCavity}. */
export interface PocketCavityOptions {
  /** Optional door label used in diagnostic messages. */
  name?: string;
  /** Wall segment start `[x, z]` or `[x, y, z]` in meters. */
  wallStart: WorldXZPointOrVec;
  /** Wall segment end `[x, z]` or `[x, y, z]` in meters. */
  wallEnd: WorldXZPointOrVec;
  /** World-space direction into which the pocket door retracts (`'+X'`, `'-X'`, `'+Z'`, `'-Z'`, `'east'`/`'west'`/`'north'`/`'south'`, or XZ vector). */
  slideToward: string | WorldXZDirection;
  /** Clear opening near-edge distance from `wallStart` along `wallStart → wallEnd` (meters). */
  openingDistFromStart: number;
  /** Clear opening width in meters. */
  openingWidth: number;
  /** Required solid pocket length divided by `openingWidth` (default `0.98`). */
  pocketFraction?: number;
  /** Optional sibling openings on the same host wall to check against pocket overlap. */
  otherOpenings?: readonly PocketCavityOtherOpening[];
  /** Optional host-wall thickness in meters (checked against `minWallThickness`). */
  wallThickness?: number;
  /** Minimum host-wall thickness in meters for a pocket cavity (default `0.105`). */
  minWallThickness?: number;
  /** Throw a `RangeError` when cavity checks fail (default `true`). */
  strict?: boolean;
}

/** Result returned by {@link checkPocketCavity}. */
export interface PocketCavityResult {
  ok: boolean;
  slideSide: 'left' | 'right';
  availM: number;
  needM: number;
  issues: string[];
}

/**
 * Validates that a pocket door has sufficient solid host-wall length, thickness,
 * and clearance from adjacent openings on the chosen world-space `slideToward` side.
 */
export function checkPocketCavity(opts: PocketCavityOptions): PocketCavityResult {
  if (!opts || typeof opts !== 'object') throw new RangeError('checkPocketCavity: requires an options object');
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const tag = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : 'pocket_door';
  const fail = (m: string): never => { throw new RangeError(`checkPocketCavity (${tag}): ${m}`); };
  const xz = (v: unknown, f: string): [number, number] => {
    if (!Array.isArray(v) || (v.length !== 2 && v.length !== 3)) fail(`invalid ${f}`);
    const x = v[0];
    const z = v.length === 3 ? v[2] : v[1];
    if (!num(x) || !num(z)) fail(`Non-finite ${f}`);
    return [x, z];
  };
  const [sx, sz] = xz(opts.wallStart, 'wallStart');
  const [ex, ez] = xz(opts.wallEnd, 'wallEnd');
  const dx = ex - sx;
  const dz = ez - sz;
  const wl = Math.hypot(dx, dz);
  if (!num(wl) || wl < 1e-6) fail('degenerate wall');
  const dirs: Record<string, [number, number]> = {
    '+x': [1, 0], e: [1, 0], east: [1, 0], '-x': [-1, 0], w: [-1, 0], west: [-1, 0],
    '+z': [0, 1], s: [0, 1], south: [0, 1], '-z': [0, -1], n: [0, -1], north: [0, -1],
  };
  const dk = typeof opts.slideToward === 'string' ? opts.slideToward.trim().toLowerCase() : '';
  const [wx, wz] = typeof opts.slideToward === 'string'
    ? (Object.prototype.hasOwnProperty.call(dirs, dk) ? dirs[dk] : fail(`unknown slideToward '${opts.slideToward}'`))
    : xz(opts.slideToward, 'slideToward');
  const dl = Math.hypot(wx, wz);
  if (!num(dl) || dl < 1e-6) fail('zero slideToward');
  const dot = (wx / dl) * (dx / wl) + (wz / dl) * (dz / wl);
  if (!num(dot) || Math.abs(dot) < 0.9) fail(`slideToward not aligned (dot=${dot.toFixed(2)})`);
  const o0 = opts.openingDistFromStart;
  const ow = opts.openingWidth;
  if (!num(o0) || !num(ow) || ow <= 0 || o0 < -1e-6 || o0 + ow > wl + 1e-6) {
    fail(`opening outside wall [0, ${wl.toFixed(3)}]`);
  }
  const frac = opts.pocketFraction === undefined ? 0.98 : opts.pocketFraction;
  if (!num(frac) || frac <= 0) fail('invalid pocketFraction');
  const need = ow * frac;
  const o1 = o0 + ow;
  const p0 = dot > 0 ? o1 : o0 - need;
  const p1 = dot > 0 ? o1 + need : o0;
  const avail = Math.max(0, dot > 0 ? wl - o1 : o0) || 0;
  const issues: string[] = [];
  if (avail + 0.01 < need) {
    issues.push(`needs ${(need * 1000).toFixed(0)}mm solid wall, only ${(avail * 1000).toFixed(0)}mm available`);
  }
  if (opts.otherOpenings !== undefined) {
    if (!Array.isArray(opts.otherOpenings)) fail('otherOpenings must be an array');
    for (let i = 0; i < opts.otherOpenings.length; i++) {
      const ot = opts.otherOpenings[i];
      const a0 = ot && typeof ot === 'object' ? ot.start : NaN;
      const aw = ot && typeof ot === 'object' ? ot.width : NaN;
      if (!num(a0) || !num(aw) || aw <= 0) fail(`invalid otherOpenings[${i}]`);
      if (Math.min(p1, a0 + aw) - Math.max(p0, a0) > 0.005) {
        issues.push(`pocket [${p0.toFixed(2)}..${p1.toFixed(2)}] overlaps '${ot.name || i}' [${a0.toFixed(2)}..${(a0 + aw).toFixed(2)}]`);
      }
    }
  }
  const minT = opts.minWallThickness === undefined ? 0.105 : opts.minWallThickness;
  if (!num(minT) || minT < 0) fail('invalid minWallThickness');
  if (opts.wallThickness !== undefined) {
    if (!num(opts.wallThickness) || opts.wallThickness <= 0) fail('invalid wallThickness');
    if (opts.wallThickness < minT) {
      issues.push(`wallThickness ${(opts.wallThickness * 1000).toFixed(0)}mm < ${(minT * 1000).toFixed(0)}mm minimum`);
    }
  }
  if (issues.length && opts.strict !== false) fail(`cavity error: ${issues.join('; ')}`);
  return {ok: !issues.length, slideSide: dot > 0 ? 'right' : 'left', availM: avail, needM: need, issues};
}

/**
 * Self-contained installer attaching `THREE.Architecture` onto a `THREE`
 * namespace and plugin registry.
 */
// tslint:disable-next-line:no-any Heterogeneous host/worker THREE and registry objects.
export function installArchitectureKit(threeNs: any, reg?: any): any {
  let __tlVDepth = 0;
  const _e0 = 'flush panel-1 panel-2 panel-4 panel-6 vision-lite half-lite full-lite french louvered arched';
  const _e1 = 'swing slider barn pocket bifold bypass sectional';
  const _e2 = 'left right bi-parting';
  const _e3 = 'lever knob push-bar pull edge-pull recessed-pull none';
  const _e4 = 'all frame leaves';
  const _e5 = 'fixed picture single-hung double-hung slider casement awning hopper mullion-grid arched round corner-90';
  const _k0 = 'style operation leaves hinge swingDirection trackPattern slideSide handle width height thickness stileWidth railWidth bottomRailHeight includeFrame frameWidth frameDepth openFraction openAngleDeg glazing trimless returnGrille splitFrame origin part leafIndex sections trackRadius headroom pocketRecess pocketTravelFraction recessedTrack grainDirection';
  const _k1 = 'style width height frameWidth frameDepth openFraction topOpenFraction trackPattern hinge leaves casing mullionsX cols mullionsY rows sill sillDepth sillThickness glazing returnWidth splitFrame wallDepth exteriorFinish interiorFinish segments cornerPostWidth interiorFrame recess origin';
  const _d0 = {style: _e0, operation: _e1, hinge: 'left right', swingDirection: 'in out', slideSide: _e2, handle: _e3, origin: 'floor center', part: _e4, pocketRecess: 'proud flush', grainDirection: 'horizontal vertical'};
  const _d1 = {style: _e5, hinge: 'left right', interiorFrame: 'full flush-return', origin: 'center sill'};
  const _kCove = 'x z width depth recessDepth recess rotationY style profile shelfWidth shelfLift ledStrip lighting';
  const _dCove = {style: 'slot shelf recessed-led', profile: 'slot shelf recessed-led'};
  const _kTray = 'inset recessDepth recess profile style bevelWidth tiers tierInset ledStrip shelfWidth shelfLift lighting';
  const _dTray = {profile: 'stepped beveled', style: 'stepped beveled'};
  const _kOp = 'id x anchor allowFlushEdges y sillHeight width height shape radius segments arch wrapCorner';
  const _dOp = {anchor: 'center start end clear-start clear-end fill-clear', shape: 'rect circle arch', arch: 'semicircular segmental pointed none', wrapCorner: 'start end'};
  const _kWs = 'id start end thickness height baseY baseYProfile topYProfile openings align baseboardHeight baseboardProjection baseboardSide corniceHeight corniceProjection corniceSide materialKey frontMaterial backMaterial returnMaterial returnSplit';
  const _dWs = {align: 'center left right', baseboardSide: 'both front back', corniceSide: 'both front back'};
  const _eRail = 'baluster spindle horizontal-bar panel glass cable pony-wall';
  const _eBalP = 'square round turned';
  const _eCap = 'flush overhang none';
  const _eGlassM = 'channel spigot standoff';
  const _kRail = 'style length height postSpacing balusterSpacing balusterProfile postSize railWidth railHeight horizontalBars wallThickness capStyle capThickness capOverhang glassThickness mountStyle topRail path origin';
  const _dRail = {style: _eRail, balusterProfile: _eBalP, capStyle: _eCap, mountStyle: _eGlassM, origin: 'floor center'};
  const _kSideRail = 'style flights height wallThickness capStyle capThickness capOverhang glassThickness mountStyle topRail balusterProfile postSpacing balusterSpacing horizontalBars profile diameter width wallClearance bracketSpacing returns ledStrip';
  const _dSideRail = {style: `none wall-handrail ${_eRail}`, capStyle: _eCap, mountStyle: _eGlassM, balusterProfile: _eBalP, profile: 'round square'};
  const _kWh = 'path wallNormal profile diameter width wallClearance bracketSpacing returns ledStrip';
  const _dWh = {profile: 'round square'};
  // tslint:disable-next-line:no-any
  const vOpt = (ctor: string, o: unknown, keys: string, enums?: Record<string, string>, target?: any) => {
    if (__tlVDepth === 0) return reg?.validateKitOptions?.(ctor, o, keys, enums, target);
    return undefined;
  };
  // tslint:disable-next-line:no-any
  const setDiags = (target: any, vals: unknown[]) => {
    try { Object.defineProperty(target, '__tlKitDiags', {value: vals.slice(0, 32), enumerable: false, configurable: true, writable: true}); } catch {}
  };
  // tslint:disable-next-line:no-any
  const needGM = (fn: string): [any, any] => {
    const Group = threeNs.Group, Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError(`THREE.Architecture.${fn} needs THREE.Group and THREE.Mesh`);
    }
    return [Group, Mesh];
  };
  /** Self-contained worker-safe `checkPocketCavity` (kept near module export for gzip sharing). */
  function checkPocketCavity(opts: PocketCavityOptions): PocketCavityResult {
    if (!opts || typeof opts !== 'object') throw new RangeError('checkPocketCavity: requires an options object');
    const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const tag = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : 'pocket_door';
    const fail = (m: string): never => { throw new RangeError(`checkPocketCavity (${tag}): ${m}`); };
    const xz = (v: unknown, f: string): [number, number] => {
      if (!Array.isArray(v) || (v.length !== 2 && v.length !== 3)) fail(`invalid ${f}`);
      const x = v[0];
      const z = v.length === 3 ? v[2] : v[1];
      if (!num(x) || !num(z)) fail(`Non-finite ${f}`);
      return [x, z];
    };
    const [sx, sz] = xz(opts.wallStart, 'wallStart');
    const [ex, ez] = xz(opts.wallEnd, 'wallEnd');
    const dx = ex - sx;
    const dz = ez - sz;
    const wl = Math.hypot(dx, dz);
    if (!num(wl) || wl < 1e-6) fail('degenerate wall');
    const dirs: Record<string, [number, number]> = {
      '+x': [1, 0], e: [1, 0], east: [1, 0], '-x': [-1, 0], w: [-1, 0], west: [-1, 0],
      '+z': [0, 1], s: [0, 1], south: [0, 1], '-z': [0, -1], n: [0, -1], north: [0, -1],
    };
    const dk = typeof opts.slideToward === 'string' ? opts.slideToward.trim().toLowerCase() : '';
    const [wx, wz] = typeof opts.slideToward === 'string'
      ? (Object.prototype.hasOwnProperty.call(dirs, dk) ? dirs[dk] : fail(`unknown slideToward '${opts.slideToward}'`))
      : xz(opts.slideToward, 'slideToward');
    const dl = Math.hypot(wx, wz);
    if (!num(dl) || dl < 1e-6) fail('zero slideToward');
    const dot = (wx / dl) * (dx / wl) + (wz / dl) * (dz / wl);
    if (!num(dot) || Math.abs(dot) < 0.9) fail(`slideToward not aligned (dot=${dot.toFixed(2)})`);
    const o0 = opts.openingDistFromStart;
    const ow = opts.openingWidth;
    if (!num(o0) || !num(ow) || ow <= 0 || o0 < -1e-6 || o0 + ow > wl + 1e-6) {
      fail(`opening outside wall [0, ${wl.toFixed(3)}]`);
    }
    const frac = opts.pocketFraction === undefined ? 0.98 : opts.pocketFraction;
    if (!num(frac) || frac <= 0) fail('invalid pocketFraction');
    const need = ow * frac;
    const o1 = o0 + ow;
    const p0 = dot > 0 ? o1 : o0 - need;
    const p1 = dot > 0 ? o1 + need : o0;
    const avail = Math.max(0, dot > 0 ? wl - o1 : o0) || 0;
    const issues: string[] = [];
    if (avail + 0.01 < need) {
      issues.push(`needs ${(need * 1000).toFixed(0)}mm solid wall, only ${(avail * 1000).toFixed(0)}mm available`);
    }
    if (opts.otherOpenings !== undefined) {
      if (!Array.isArray(opts.otherOpenings)) fail('otherOpenings must be an array');
      for (let i = 0; i < opts.otherOpenings.length; i++) {
        const ot = opts.otherOpenings[i];
        const a0 = ot && typeof ot === 'object' ? ot.start : NaN;
        const aw = ot && typeof ot === 'object' ? ot.width : NaN;
        if (!num(a0) || !num(aw) || aw <= 0) fail(`invalid otherOpenings[${i}]`);
        if (Math.min(p1, a0 + aw) - Math.max(p0, a0) > 0.005) {
          issues.push(`pocket [${p0.toFixed(2)}..${p1.toFixed(2)}] overlaps '${ot.name || i}' [${a0.toFixed(2)}..${(a0 + aw).toFixed(2)}]`);
        }
      }
    }
    const minT = opts.minWallThickness === undefined ? 0.105 : opts.minWallThickness;
    if (!num(minT) || minT < 0) fail('invalid minWallThickness');
    if (opts.wallThickness !== undefined) {
      if (!num(opts.wallThickness) || opts.wallThickness <= 0) fail('invalid wallThickness');
      if (opts.wallThickness < minT) {
        issues.push(`wallThickness ${(opts.wallThickness * 1000).toFixed(0)}mm < ${(minT * 1000).toFixed(0)}mm minimum`);
      }
    }
    if (issues.length && opts.strict !== false) fail(`cavity error: ${issues.join('; ')}`);
    return {ok: !issues.length, slideSide: dot > 0 ? 'right' : 'left', availM: avail, needM: need, issues};
  }
  // tslint:disable-next-line:no-any
  const isGlassMat = (mt: any): boolean =>
    Boolean(
      mt && typeof mt === 'object' && (
        mt.transparent === true ||
        (typeof mt.opacity === 'number' && mt.opacity < 0.99) ||
        (typeof mt.transmission === 'number' && mt.transmission > 0.01)
      ),
    );
  // tslint:disable-next-line:no-any
  const noShd = (o: any): void => {
    // Assign twice for sandbox setters and mark explicit flags for plain `THREE.Mesh` exports.
    o.castShadow = o.receiveShadow = false;
    o.castShadow = o.receiveShadow = false;
    o._castShdSet = o._recvShdSet = true;
  };
  // tslint:disable-next-line:no-any
  const mkMesh = (Mesh: any, geo: any, nm: string, x: number, y: number, z: number, mat: any, splitGlass = false): any => {
    const m = new Mesh(geo, mat);
    m.name = nm;
    m.position.set(x, y, z);
    if (!splitGlass || !mat || !geo) return m;
    if (!Array.isArray(mat)) {
      if (isGlassMat(mat)) noShd(m);
      return m;
    }
    const groups = Array.isArray(geo.groups) ? geo.groups : [];
    if (!groups.length) {
      if (isGlassMat(mat[0])) noShd(m);
      return m;
    }
    const opaque: Array<{start: number; count: number; materialIndex: number}> = [];
    const glass: Array<{start: number; count: number; materialIndex: number}> = [];
    for (const grp of groups) {
      if (!grp || grp.count <= 0) continue;
      const mi = grp.materialIndex ?? 0;
      (isGlassMat(mat[mi]) ? glass : opaque).push({start: grp.start, count: grp.count, materialIndex: mi});
    }
    if (!glass.length) return m;
    if (!opaque.length) {
      noShd(m);
      return m;
    }
    if (typeof m.add === 'function' && typeof geo.clearGroups === 'function') {
      let gGeo = new BufferGeometry();
      // tslint:disable-next-line:no-any
      const gMats: any[] = [];
      const gRemapped = glass.map((grp) => {
        const gm = mat[grp.materialIndex];
        let idx = gMats.indexOf(gm);
        if (idx < 0) idx = gMats.push(gm) - 1;
        return {start: grp.start, count: grp.count, materialIndex: idx};
      });
      const attrs = geo.attributes && typeof geo.attributes === 'object' ? geo.attributes : null;
      const aKeys = attrs ? Object.keys(attrs) : [];
      // tslint:disable-next-line:no-any
      const srcAttrs = aKeys.map((k) => attrs[k]);
      const vCount = (attrs && attrs.position && attrs.position.count | 0) || 0;
      const srcIdx = geo.index && geo.index.array ? geo.index.array : null;
      const canCompact =
        vCount > 0 &&
        typeof BufferAttribute === 'function' &&
        typeof geo.setAttribute === 'function' &&
        typeof gGeo.setAttribute === 'function' &&
        (!srcIdx || typeof gGeo.setIndex === 'function') &&
        srcAttrs.every((a) => a && a.array && !a.isInterleavedBufferAttribute && a.itemSize > 0);
      let compacted = false;
      if (canCompact) {
        const lim = srcIdx ? srcIdx.length : vCount;
        // tslint:disable-next-line:no-any
        const pack = (dst: any, list: Array<{start: number; count: number; materialIndex: number}>): boolean => {
          let total = 0;
          for (const g of list) {
            const s = Math.max(0, g.start | 0);
            total += Math.max(0, Math.min(lim - s, g.count | 0));
          }
          if (total <= 0) return false;
          if (srcIdx) {
            const map = new Int32Array(vCount).fill(-1);
            const order: number[] = [];
            const rawIdx = new Uint32Array(total);
            let off = 0;
            const outGrps: Array<[number, number, number]> = [];
            for (const g of list) {
              const s = Math.max(0, g.start | 0);
              const c = Math.max(0, Math.min(lim - s, g.count | 0));
              if (c <= 0) continue;
              outGrps.push([off, c, g.materialIndex]);
              for (let j = 0; j < c; j++) {
                const vi = srcIdx[s + j];
                if (vi < 0 || vi >= vCount) return false;
                let ni = map[vi];
                if (ni < 0) {
                  ni = order.length;
                  map[vi] = ni;
                  order.push(vi);
                }
                rawIdx[off++] = ni;
              }
            }
            const nv = order.length;
            for (let ai = 0; ai < aKeys.length; ai++) {
              const a = srcAttrs[ai];
              const isz = a.itemSize | 0;
              const Ctor = a.array.constructor || Float32Array;
              const out = new Ctor(nv * isz);
              for (let ni = 0; ni < nv; ni++) {
                const srcOff = order[ni] * isz;
                const dstOff = ni * isz;
                for (let t = 0; t < isz; t++) out[dstOff + t] = a.array[srcOff + t];
              }
              dst.setAttribute(aKeys[ai], new BufferAttribute(out, isz, Boolean(a.normalized)));
            }
            const idxArr = nv > 65535 ? rawIdx : new Uint16Array(rawIdx);
            dst.setIndex(new BufferAttribute(idxArr, 1));
            dst.clearGroups();
            for (const [o, c, mi] of outGrps) dst.addGroup(o, c, mi);
          } else {
            for (let ai = 0; ai < aKeys.length; ai++) {
              const a = srcAttrs[ai];
              const isz = a.itemSize | 0;
              const Ctor = a.array.constructor || Float32Array;
              const out = new Ctor(total * isz);
              let off = 0;
              for (const g of list) {
                const s = Math.max(0, g.start | 0);
                const c = Math.max(0, Math.min(lim - s, g.count | 0));
                if (c > 0) {
                  out.set(a.array.subarray(s * isz, (s + c) * isz), off * isz);
                  off += c;
                }
              }
              dst.setAttribute(aKeys[ai], new BufferAttribute(out, isz, Boolean(a.normalized)));
            }
            dst.clearGroups();
            let off = 0;
            for (const g of list) {
              const s = Math.max(0, g.start | 0);
              const c = Math.max(0, Math.min(lim - s, g.count | 0));
              if (c > 0) {
                dst.addGroup(off, c, g.materialIndex);
                off += c;
              }
            }
          }
          dst.boundingBox = dst.boundingSphere = null;
          if (typeof dst.computeBoundingBox === 'function') dst.computeBoundingBox();
          return true;
        };
        const oGeo = new BufferGeometry();
        if (pack(gGeo, gRemapped) && pack(oGeo, opaque)) {
          for (const k of aKeys) geo.setAttribute(k, oGeo.attributes[k]);
          if (srcIdx && typeof geo.setIndex === 'function') geo.setIndex(oGeo.index);
          geo.clearGroups();
          for (const grp of oGeo.groups || []) geo.addGroup(grp.start, grp.count, grp.materialIndex);
          geo.boundingBox = oGeo.boundingBox ?? null;
          geo.boundingSphere = oGeo.boundingSphere ?? null;
          compacted = true;
        }
      }
      if (!compacted) {
        gGeo = new BufferGeometry();
        if (attrs && typeof gGeo.setAttribute === 'function') {
          for (const k of aKeys) gGeo.setAttribute(k, attrs[k]);
        }
        if (geo.index && typeof gGeo.setIndex === 'function') gGeo.setIndex(geo.index);
        for (const grp of gRemapped) gGeo.addGroup(grp.start, grp.count, grp.materialIndex);
        geo.clearGroups();
        for (const grp of opaque) geo.addGroup(grp.start, grp.count, grp.materialIndex);
      }
      // Unwrap 1-slot glass material once compacted; keep array in uncompacted fallback so groups apply.
      const gMesh = new Mesh(gGeo, compacted && gMats.length === 1 ? gMats[0] : gMats);
      gMesh.name = `${nm}_glass`;
      noShd(gMesh);
      m.add(gMesh);
    }
    return m;
  };
  const toGroupedGeo = (parts: RawBufs[], label: string, meta: Record<string, unknown>) => {
    const g = new BufferGeometry(), {buf, groups} = mergeGrouped(parts);
    applyBuffers(g, buf, label, meta, groups);
    return g;
  };
  const pickName = (v: unknown, fb: string): string =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : fb;
  // tslint:disable-next-line:no-any
  const vGrp = <T>(ctor: string, o: unknown, keys: string, enums: Record<string, string> | undefined, build: () => T): T => {
    const d = vOpt(ctor, o, keys, enums);
    __tlVDepth++;
    try {
      const out = build();
      if (Array.isArray(d) && d.length > 0 && out && typeof out === 'object') setDiags(out, d);
      return out;
    } finally {
      __tlVDepth--;
    }
  };
  /** Value-level kit diagnostic on `target` (skipped inside rig helpers unless `force`). */
  // tslint:disable-next-line:no-any
  const kd = (target: any, symbol: string, message: string, force = false) => {
    if ((__tlVDepth > 0 && !force) || !target || typeof target !== 'object') return;
    const prev = Array.isArray(target.__tlKitDiags) ? target.__tlKitDiags : [];
    if (prev.length < 32) setDiags(target, [...prev, {code: 'TL211', severity: 'warning', symbol, message}]);
  };
  /** `splitFrame` meshes need slot 3: pad short material arrays with slot 0. */
  const pad4 = (m: unknown, on: boolean): unknown => {
    if (!on || !Array.isArray(m) || m.length >= 4 || m.length === 0) return m;
    return [m[0], m[1] ?? m[0], m[2] ?? m[0], m[0]];
  };
  const isArchMatInstance = (v: unknown): boolean =>
    Boolean(v) &&
    typeof v === 'object' &&
    ((v as {isMaterial?: boolean}).isMaterial === true ||
      typeof (v as {type?: unknown}).type === 'string');
  const parseArchHex = (v: unknown, fallback: number): number => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (v && typeof v === 'object' && typeof (v as {getHex?: unknown}).getHex === 'function') {
      const hx = (v as {getHex: () => number}).getHex();
      if (typeof hx === 'number' && Number.isFinite(hx)) return hx;
    }
    if (typeof v === 'string') {
      const s = v.trim();
      const m6 = /^#?([0-9a-f]{6})$/i.exec(s);
      if (m6) return parseInt(m6[1], 16);
      const m3 = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
      if (m3) return parseInt(`${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`, 16);
    }
    return fallback;
  };
  const isPlainSpec = (v: unknown): v is Record<string, unknown> =>
    Boolean(v && typeof v === 'object' && !Array.isArray(v) && !isArchMatInstance(v) && typeof (v as {getHex?: unknown}).getHex !== 'function');
  // tslint:disable-next-line:no-any
  const makeArchMat = (spec: unknown, defColor: number, defRough = 0.65, defMetal = 0.0, defExtra?: Record<string, unknown>): any => {
    if (isArchMatInstance(spec)) return spec;
    const StdCtor = threeNs.MeshStandardMaterial;
    const PhysCtor = threeNs.MeshPhysicalMaterial;
    if (typeof StdCtor !== 'function' && typeof PhysCtor !== 'function') return spec;
    let params: Record<string, unknown>;
    if (typeof spec === 'number' || typeof spec === 'string' || (spec && typeof spec === 'object' && typeof (spec as {getHex?: unknown}).getHex === 'function')) {
      params = {color: parseArchHex(spec, defColor), roughness: defRough, metalness: defMetal, ...defExtra};
    } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
      const s = spec as Record<string, unknown>;
      params = {roughness: defRough, metalness: defMetal, ...defExtra, ...s};
      params.color = s.color != null ? parseArchHex(s.color, defColor) : defColor;
    } else {
      params = {color: defColor, roughness: defRough, metalness: defMetal, ...defExtra};
    }
    const usePhysical = params.clearcoat !== undefined || params.transmission !== undefined;
    const MatCtor = usePhysical && typeof PhysCtor === 'function' ? PhysCtor : StdCtor;
    if (typeof MatCtor !== 'function') return spec;
    if (MatCtor !== PhysCtor) {
      delete params.clearcoat;
      delete params.clearcoatRoughness;
      delete params.transmission;
    }
    return new MatCtor(params);
  };
  // Slot-aware material builder preserving PBR defaults (transparent glass,
  // metallic hardware, satin clear-aluminum track, soft bounce-lit reveal,
  // warm plaster wall/soffit, wood/stone cap, metallic rail, warm LED emissive).
  // tslint:disable-next-line:no-any
  const makeArchSlotMat = (slot: string, spec?: unknown): any => {
    const tbl: Record<string, [number, number, number]> = {
      track: [0xc8ccd0, 0.42, 0.25], reveal: [0x76726c, 0.82, 0],
      hardware: [0x383c42, 0.35, 0.65], wall: [0xece9e3, 0.85, 0],
      soffit: [0xf2f0ec, 0.85, 0], cap: [0xc8b294, 0.55, 0], rail: [0x383c42, 0.38, 0.45],
    };
    if (tbl[slot]) return makeArchMat(spec, ...tbl[slot]);
    if (slot === 'glass') {
      return makeArchMat(spec, 0x9bd0e8, 0.08, 0.05, {
        transparent: true,
        opacity: 0.22,
        clearcoat: 0.35,
        clearcoatRoughness: 0.08,
      });
    }
    if (slot === 'emissive' || slot === 'led') {
      if (isArchMatInstance(spec)) return spec;
      if (isPlainSpec(spec)) return makeArchMat(spec, 0xfff4df, 0.35, 0, {emissive: 0xffebd0, emissiveIntensity: 2.5});
      const col = parseArchHex(spec, 0xfff4df);
      return makeArchMat({color: col, emissive: col, emissiveIntensity: 2.5}, 0xfff4df, 0.35, 0);
    }
    return makeArchMat(spec, 0xe7e5e4, 0.6, 0);
  };
  // tslint:disable-next-line:no-any
  const attachInteriorLamp = (m: any, lighting: Record<string, unknown> | false | undefined) => {
    if (lighting !== false) {
      m.userData = m.userData || {};
      m.userData.xr = {lighting: {role: 'interior-lamp', duskThreshold: 10, fadeWidth: 12, emissivePeak: 2.5, ...(lighting && typeof lighting === 'object' ? lighting : {})}};
    }
  };
  const defaultTrackMat = () => makeArchSlotMat('track');
  const defaultRevealMat = () => makeArchSlotMat('reveal');
  const defaultArchSlotMat = (slot: string) => makeArchSlotMat(slot);
  /**
   * Resolves a material spec (named slot map `{frame, glass, hardware, intFrame,
   * track, reveal, wall, cap, soffit, stair, rail, emissive}`, positional array,
   * hex/CSS color, or `THREE.Material`) into an ordered `THREE.Material[]`
   * matching `geom.userData.materialSlots` (or inferred from `geom.groups` when
   * `materialSlots` is absent, e.g. split-frame `WindowGeometry`).
   */
  // tslint:disable-next-line:no-any
  const archMaterials = (geom: any, spec?: unknown): any[] => {
    let slots: string[];
    if (Array.isArray(geom?.userData?.materialSlots) && geom.userData.materialSlots.length > 0) {
      slots = geom.userData.materialSlots;
    } else {
      let mx = 2;
      if (Array.isArray(geom?.groups)) for (const gr of geom.groups) if ((gr?.materialIndex ?? 0) > mx) mx = gr.materialIndex;
      slots = [geom?.parameters?.splitFrame ? 'extFrame' : 'frame', 'glass', 'hardware', 'intFrame', 'track', 'reveal'].slice(0, Math.max(3, mx + 1));
    }
    if (spec == null) return slots.map(defaultArchSlotMat);
    const scalarSlots = (v: unknown) => {
      const m = makeArchMat(v, 0xe7e5e4, 0.6, 0);
      return slots.map((s) =>
        s === 'glass' && !(m as {transparent?: boolean})?.transparent
          ? defaultArchSlotMat('glass')
          : s === 'emissive'
            ? defaultArchSlotMat('emissive')
            : m,
      );
    };
    if (
      isArchMatInstance(spec) ||
      typeof spec === 'number' ||
      typeof spec === 'string' ||
      (typeof spec === 'object' && typeof (spec as {getHex?: unknown}).getHex === 'function')
    ) {
      return scalarSlots(spec);
    }
    if (typeof spec !== 'object') return slots.map(defaultArchSlotMat);
    if (Array.isArray(spec)) {
      const base = spec[0] != null ? makeArchSlotMat(slots[0], spec[0]) : undefined;
      return slots.map((s, i) =>
        spec[i] != null
          ? makeArchSlotMat(s, spec[i])
          : s === 'glass' || s === 'emissive' || s === 'track' || s === 'reveal'
            ? defaultArchSlotMat(s)
            : base ?? defaultArchSlotMat(s),
      );
    }
    const rec = spec as Record<string, unknown>;
    const hasOwn = (k: string) => Object.prototype.hasOwnProperty.call(rec, k) && rec[k] != null;
    const hasAnyKey = (k: string) => Object.prototype.hasOwnProperty.call(rec, k);
    const mapKeys = 'frame leaf extFrame intFrame glass panel hardware track reveal wall cap soffit stair treads tread riser stringer rail emissive led'.split(' ');
    if (!mapKeys.some(hasAnyKey) && !slots.some(hasAnyKey)) return scalarSlots(rec);
    const fb: Record<string, string> = {
      extFrame: 'frame leaf intFrame', frame: 'extFrame leaf rail', intFrame: 'frame extFrame leaf',
      glass: 'panel', wall: 'frame', rail: 'frame', stair: 'treads tread riser stringer frame', emissive: 'led',
    };
    const cache = new Map<string, unknown>();
    return slots.map((s) => {
      if (cache.has(s)) return cache.get(s);
      let raw = hasOwn(s) ? rec[s] : undefined;
      if (raw === undefined && fb[s]) {
        for (const fk of fb[s].split(' ')) if (hasOwn(fk)) { raw = rec[fk]; break; }
      }
      const m = raw != null ? makeArchSlotMat(s, raw) : defaultArchSlotMat(s);
      cache.set(s, m);
      return m;
    });
  };
  if (!threeNs || !threeNs.BufferGeometry || !threeNs.BufferAttribute) {
    return null;
  }
  if (reg?.authorNamespace?.Architecture?.WallGeometry) {
    return {
      Architecture: reg.authorNamespace.Architecture,
    };
  }

  const BufferGeometry = threeNs.BufferGeometry;
  const BufferAttribute = threeNs.BufferAttribute;

  const TAU = Math.PI * 2;
  const MAX_STEPS = 128;
  const MAX_OPENINGS = 64;
  const MAX_PICKETS = 256;
  const MAX_SEGS = 128;
  const MAX_WALLS = 256;

  const num = (v: unknown, fb: number): number => {
    const n = v == null ? NaN : Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  const clamp = (v: number, lo: number, hi: number): number => {
    const h = hi < lo ? lo : hi;
    return v < lo ? lo : v > h ? h : v;
  };
  const clampInt = (v: unknown, lo: number, hi: number, fb: number): number =>
    clamp(Math.round(num(v, fb)), lo, hi);
  /** Rounds to micrometers (stable, JSON-friendly rig metadata). */
  const r6 = (v: number): number => Math.round(v * 1e6) / 1e6 || 0;

  type Pt2 = [number, number];
  interface RawBufs {
    pos: number[];
    nrm: number[];
    uv: number[];
    idx: number[];
    mat?: number;
  }
  interface RawGroup {
    start: number;
    count: number;
    mat: number;
  }

  function tagRaw(b: RawBufs, mat: number): RawBufs {
    b.mat = mat;
    return b;
  }

  function applyBuffers(
    // tslint:disable-next-line:no-any
    geom: any,
    b: RawBufs,
    typeName: string,
    params: Record<string, unknown>,
    groups?: readonly RawGroup[],
  ): void {
    const vCount = (b.pos.length / 3) | 0;
    geom.type = typeName;
    geom.parameters = params;
    geom.userData = geom.userData || {};
    geom.userData.arch = {type: typeName, ...params};
    // tslint:disable-next-line:no-any
    const g = typeof globalThis !== 'undefined' ? (globalThis as any) : null;
    const nF32 = g?.__three_live_native_f32_array__;
    const nIdx = g?.__three_live_native_index_array__;
    const mkF32 = (arr: number[], sz: number) =>
      new BufferAttribute(
        typeof nF32 === 'function' ? nF32(arr) : new Float32Array(arr),
        sz,
      );
    geom.setAttribute('position', mkF32(b.pos, 3));
    geom.setAttribute('normal', mkF32(b.nrm, 3));
    geom.setAttribute('uv', mkF32(b.uv, 2));
    geom.setIndex(
      new BufferAttribute(
        typeof nIdx === 'function'
          ? nIdx(b.idx)
          : new (vCount > 65535 ? Uint32Array : Uint16Array)(b.idx),
        1,
      ),
    );
    if (groups) {
      for (const gr of groups) geom.addGroup?.(gr.start, gr.count, gr.mat);
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const pp = b.pos;
    for (let i = 0; i < pp.length; i += 3) {
      const x = pp[i];
      const y = pp[i + 1];
      const z = pp[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (!pp.length) minX = minY = minZ = maxX = maxY = maxZ = 0;
    const V3 = threeNs.Vector3;
    const lo = V3 ? new V3(minX, minY, minZ) : {x: minX, y: minY, z: minZ};
    const hi = V3 ? new V3(maxX, maxY, maxZ) : {x: maxX, y: maxY, z: maxZ};
    const B3 = threeNs.Box3;
    geom.boundingBox = B3 ? new B3(lo, hi) : {min: lo, max: hi};
  }

  function mergeRaw(parts: readonly RawBufs[]): RawBufs {
    if (parts.length === 0) return {pos: [], nrm: [], uv: [], idx: []};
    if (parts.length === 1) return parts[0];
    let tP = 0;
    let tU = 0;
    let tI = 0;
    for (let k = 0; k < parts.length; k++) {
      tP += parts[k].pos.length;
      tU += parts[k].uv.length;
      tI += parts[k].idx.length;
    }
    const pos = new Array<number>(tP);
    const nrm = new Array<number>(tP);
    const uv = new Array<number>(tU);
    const idx = new Array<number>(tI);
    let pC = 0;
    let uC = 0;
    let iC = 0;
    let vOff = 0;
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k];
      for (let i = 0; i < p.pos.length; i++) {
        pos[pC] = p.pos[i];
        nrm[pC] = p.nrm[i];
        pC++;
      }
      for (let i = 0; i < p.uv.length; i++) uv[uC++] = p.uv[i];
      for (let i = 0; i < p.idx.length; i++) idx[iC++] = p.idx[i] + vOff;
      vOff += (p.pos.length / 3) | 0;
    }
    return {pos, nrm, uv, idx};
  }

  function mergeGrouped(parts: readonly RawBufs[]): {
    buf: RawBufs;
    groups: RawGroup[];
  } {
    const sorted = parts
      .filter((p) => p.idx.length > 0)
      .sort((a, b) => (a.mat ?? 0) - (b.mat ?? 0));
    const groups: RawGroup[] = [];
    let start = 0;
    for (const p of sorted) {
      const m = p.mat ?? 0;
      const n = p.idx.length;
      const last = groups[groups.length - 1];
      if (last && last.mat === m) last.count += n;
      else groups.push({start, count: n, mat: m});
      start += n;
    }
    return {buf: mergeRaw(sorted), groups};
  }

  /**
   * Reorders `b.idx` into contiguous material groups picked per triangle by
   * `classify(nx, ny, nz, cz)` (unit geometric normal + centroid z). Vertices
   * and triangles are unchanged, so single-material meshes render the same.
   */
  function groupTris(
    b: RawBufs,
    classify: (nx: number, ny: number, nz: number, cz: number) => number,
  ): RawGroup[] {
    const buckets: number[][] = [[], [], []];
    const p = b.pos;
    const ix = b.idx;
    for (let i = 0; i + 2 < ix.length; i += 3) {
      const a = ix[i] * 3;
      const c = ix[i + 1] * 3;
      const e = ix[i + 2] * 3;
      const ux = p[c] - p[a];
      const uy = p[c + 1] - p[a + 1];
      const uz = p[c + 2] - p[a + 2];
      const vx = p[e] - p[a];
      const vy = p[e + 1] - p[a + 1];
      const vz = p[e + 2] - p[a + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l > 1e-12) {
        nx /= l;
        ny /= l;
        nz /= l;
      } else {
        nx = b.nrm[a];
        ny = b.nrm[a + 1];
        nz = b.nrm[a + 2];
      }
      const m = classify(nx, ny, nz, (p[a + 2] + p[c + 2] + p[e + 2]) / 3);
      buckets[m === 0 || m === 1 ? m : 2].push(ix[i], ix[i + 1], ix[i + 2]);
    }
    const idx: number[] = [];
    const groups: RawGroup[] = [];
    buckets.forEach((tri, mat) => {
      if (!tri.length) return;
      groups.push({start: idx.length, count: tri.length, mat});
      for (const v of tri) idx.push(v);
    });
    b.idx = idx;
    return groups;
  }

  /**
   * Slab and roof groups: `0` up-facing, `1` down-facing, `2` vertical. Faces
   * steeper than ~88.9 deg (|ny| <= 0.02, only reachable with extreme
   * `height` on very narrow roofs) count as vertical.
   */
  const upDownSides = (_nx: number, ny: number): number =>
    ny > 0.02 ? 0 : ny < -0.02 ? 1 : 2;

  function xformRaw(
    b: RawBufs,
    dx: number,
    dy: number,
    dz: number,
    rotY = 0,
    pivotX = 0,
    pivotZ = 0,
  ): RawBufs {
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    for (let i = 0; i < b.pos.length; i += 3) {
      let x = b.pos[i] - pivotX;
      const y = b.pos[i + 1];
      let z = b.pos[i + 2] - pivotZ;
      if (rotY !== 0) {
        const rx = x * c + z * s;
        const rz = -x * s + z * c;
        x = rx;
        z = rz;
        const nx = b.nrm[i];
        const nz = b.nrm[i + 2];
        b.nrm[i] = nx * c + nz * s;
        b.nrm[i + 2] = -nx * s + nz * c;
      }
      b.pos[i] = x + pivotX + dx;
      b.pos[i + 1] = y + dy;
      b.pos[i + 2] = z + pivotZ + dz;
    }
    return b;
  }

  function xformRawX(
    b: RawBufs,
    dx: number,
    dy: number,
    dz: number,
    rotX = 0,
    pivotY = 0,
    pivotZ = 0,
  ): RawBufs {
    const c = Math.cos(rotX);
    const s = Math.sin(rotX);
    for (let i = 0; i < b.pos.length; i += 3) {
      let y = b.pos[i + 1] - pivotY;
      let z = b.pos[i + 2] - pivotZ;
      if (rotX !== 0) {
        const ry = y * c - z * s;
        const rz = y * s + z * c;
        y = ry;
        z = rz;
        const ny = b.nrm[i + 1];
        const nz = b.nrm[i + 2];
        b.nrm[i + 1] = ny * c - nz * s;
        b.nrm[i + 2] = ny * s + nz * c;
      }
      b.pos[i] += dx;
      b.pos[i + 1] = y + pivotY + dy;
      b.pos[i + 2] = z + pivotZ + dz;
    }
    return b;
  }

  function cloneRaw(b: RawBufs): RawBufs {
    return {
      pos: b.pos.slice(),
      nrm: b.nrm.slice(),
      uv: b.uv.slice(),
      idx: b.idx.slice(),
    };
  }

  function splitRawByPred(
    b: RawBufs,
    pred: (nx: number, ny: number, nz: number) => boolean,
    matA: number,
    matB: number,
  ): RawBufs[] {
    const out: RawBufs[] = [
      {pos: [], nrm: [], uv: [], idx: [], mat: matA},
      {pos: [], nrm: [], uv: [], idx: [], mat: matB},
    ];
    const maps = [new Map<number, number>(), new Map<number, number>()];
    const p = b.pos;
    for (let t = 0; t + 2 < b.idx.length; t += 3) {
      const a = b.idx[t], c = b.idx[t + 1], e = b.idx[t + 2];
      const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
      const ux = p[c * 3] - ax, uy = p[c * 3 + 1] - ay, uz = p[c * 3 + 2] - az;
      const vx = p[e * 3] - ax, vy = p[e * 3 + 1] - ay, vz = p[e * 3 + 2] - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l > 1e-12) { nx /= l; ny /= l; nz /= l; }
      else { nx = b.nrm[a * 3]; ny = b.nrm[a * 3 + 1]; nz = b.nrm[a * 3 + 2]; }
      const k = pred(nx, ny, nz) ? 1 : 0;
      const o = out[k];
      for (const v of [a, c, e]) {
        let ni = maps[k].get(v);
        if (ni === undefined) {
          ni = (o.pos.length / 3) | 0;
          maps[k].set(v, ni);
          o.pos.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
          o.nrm.push(b.nrm[v * 3], b.nrm[v * 3 + 1], b.nrm[v * 3 + 2]);
          o.uv.push(b.uv[v * 2], b.uv[v * 2 + 1]);
        }
        o.idx.push(ni);
      }
    }
    return out.filter((o) => o.idx.length > 0);
  }

  /**
   * Two-finish split (`splitFrame`): keeps exterior faces (geometric normal
   * within 60 deg of `+Z`, or of `+X` too when `ax` is `'zx'`, or only `+X`
   * for `'x'`) in group 0 and moves every other triangle of a group-0 part
   * into a new group-3 buffer. Call it on parts in their closed, unrotated
   * pose. Returns `[b]` when `on` is false.
   */
  function splitNz(b: RawBufs, on: boolean, ax: 'z' | 'x' | 'zx' = 'z'): RawBufs[] {
    if (!on || (b.mat ?? 0) !== 0) return [b];
    return splitRawByPred(
      b,
      (nx, _ny, nz) => !((ax !== 'x' && nz > 0.5) || (ax !== 'z' && nx > 0.5)),
      0,
      3,
    );
  }

  function buildBox(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
  ): RawBufs {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const x0 = cx - hx;
    const x1 = cx + hx;
    const y0 = cy - hy;
    const y1 = cy + hy;
    const z0 = cz - hz;
    const z1 = cz + hz;
    // 6 outward CCW faces (24 verts, 36 indices)
    const faces: ReadonlyArray<
      [number[], [number, number, number], [number, number]]
    > = [
      [
        [x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1],
        [0, 0, 1],
        [sx, sy],
      ], // +Z
      [
        [x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0],
        [0, 0, -1],
        [sx, sy],
      ], // -Z
      [
        [x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1],
        [1, 0, 0],
        [sz, sy],
      ], // +X
      [
        [x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0],
        [-1, 0, 0],
        [sz, sy],
      ], // -X
      [
        [x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0],
        [0, 1, 0],
        [sx, sz],
      ], // +Y
      [
        [x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1],
        [0, -1, 0],
        [sx, sz],
      ], // -Y
    ];
    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let v = 0;
    for (const [pts, n, [uS, vS]] of faces) {
      pos.push(...pts);
      for (let k = 0; k < 4; k++) nrm.push(n[0], n[1], n[2]);
      uv.push(0, 0, uS, 0, uS, vS, 0, vS);
      idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      v += 4;
    }
    return {pos, nrm, uv, idx};
  }

  // --- Polygon-with-Holes Ear-Clipper & Extruders (along Z or X or Y) ---
  function signedArea2D(loop: readonly Pt2[]): number {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
      const p = loop[i];
      const q = loop[(i + 1) % loop.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a * 0.5;
  }

  function sanitizeLoop(raw: readonly Pt2[], wantCCW: boolean): Pt2[] {
    const out: Pt2[] = [];
    for (const p of raw) {
      const prev = out[out.length - 1];
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-8) {
        out.push([p[0], p[1]]);
      }
    }
    if (
      out.length > 1 &&
      Math.hypot(
        out[0][0] - out[out.length - 1][0],
        out[0][1] - out[out.length - 1][1],
      ) <= 1e-8
    ) {
      out.pop();
    }
    if (out.length < 3) return [];
    if (signedArea2D(out) > 0 !== wantCCW) out.reverse();
    return out;
  }

  function cross2(a: Pt2, b: Pt2, c: Pt2): number {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  }

  function ptInTri2D(p: Pt2, a: Pt2, b: Pt2, c: Pt2): boolean {
    return (
      cross2(a, b, p) >= -1e-10 &&
      cross2(b, c, p) >= -1e-10 &&
      cross2(c, a, p) >= -1e-10
    );
  }

  function samePt2(p: Pt2, q: Pt2): boolean {
    return Math.abs(p[0] - q[0]) < 1e-8 && Math.abs(p[1] - q[1]) < 1e-8;
  }

  function onSeg2(p: Pt2, q: Pt2, r: Pt2): boolean {
    return (
      Math.abs(cross2(p, q, r)) <= 1e-10 &&
      r[0] >= (p[0] < q[0] ? p[0] : q[0]) - 1e-9 &&
      r[0] <= (p[0] > q[0] ? p[0] : q[0]) + 1e-9 &&
      r[1] >= (p[1] < q[1] ? p[1] : q[1]) - 1e-9 &&
      r[1] <= (p[1] > q[1] ? p[1] : q[1]) + 1e-9
    );
  }

  function segsProperlyCross(a: Pt2, b: Pt2, c: Pt2, d: Pt2): boolean {
    const abMinX = a[0] < b[0] ? a[0] : b[0];
    const abMaxX = a[0] > b[0] ? a[0] : b[0];
    const cdMinX = c[0] < d[0] ? c[0] : d[0];
    const cdMaxX = c[0] > d[0] ? c[0] : d[0];
    if (abMaxX < cdMinX - 1e-9 || cdMaxX < abMinX - 1e-9) return false;
    const abMinY = a[1] < b[1] ? a[1] : b[1];
    const abMaxY = a[1] > b[1] ? a[1] : b[1];
    const cdMinY = c[1] < d[1] ? c[1] : d[1];
    const cdMaxY = c[1] > d[1] ? c[1] : d[1];
    if (abMaxY < cdMinY - 1e-9 || cdMaxY < abMinY - 1e-9) return false;
    if (samePt2(a, c) || samePt2(a, d) || samePt2(b, c) || samePt2(b, d)) {
      return false;
    }
    const d1 = cross2(a, b, c);
    const d2 = cross2(a, b, d);
    const d3 = cross2(c, d, a);
    const d4 = cross2(c, d, b);
    if (
      ((d1 > 1e-10 && d2 < -1e-10) || (d1 < -1e-10 && d2 > 1e-10)) &&
      ((d3 > 1e-10 && d4 < -1e-10) || (d3 < -1e-10 && d4 > 1e-10))
    ) {
      return true;
    }
    return (
      onSeg2(a, b, c) || onSeg2(a, b, d) || onSeg2(c, d, a) || onSeg2(c, d, b)
    );
  }

  function isBridgeVisible(
    outer: readonly Pt2[],
    M: Pt2,
    hole: readonly Pt2[],
    mIdx: number,
    candIdx: number,
  ): boolean {
    const V = outer[candIdx];
    const on = outer.length;
    for (let i = 0; i < on; i++) {
      if (segsProperlyCross(M, V, outer[i], outer[(i + 1) % on])) return false;
    }
    const hn = hole.length;
    for (let i = 0; i < hn; i++) {
      if (i === mIdx || (i + 1) % hn === mIdx) continue;
      if (segsProperlyCross(M, V, hole[i], hole[(i + 1) % hn])) return false;
    }
    const prev = outer[(candIdx + on - 1) % on];
    const next = outer[(candIdx + 1) % on];
    if (cross2(prev, V, next) >= -1e-10) {
      return cross2(prev, V, M) > -1e-10 && cross2(V, next, M) > -1e-10;
    }
    return !(cross2(V, prev, M) >= 1e-10 && cross2(next, V, M) >= 1e-10);
  }

  function bridgeHoleIntoOuter(outer: Pt2[], hole: readonly Pt2[]): Pt2[] {
    let mIdx = 0;
    for (let i = 1; i < hole.length; i++) {
      if (
        hole[i][0] > hole[mIdx][0] ||
        (hole[i][0] === hole[mIdx][0] && hole[i][1] < hole[mIdx][1])
      ) {
        mIdx = i;
      }
    }
    const M = hole[mIdx];
    const mx = M[0];
    const my = M[1];
    const on = outer.length;

    let bestIx = Infinity;
    let edgeV = -1;
    for (let i = 0; i < on; i++) {
      const a = outer[i];
      const b = outer[(i + 1) % on];
      if (a[1] > my === b[1] > my) continue;
      const ix = a[0] + ((my - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
      if (ix >= mx - 1e-9 && ix < bestIx) {
        bestIx = ix;
        edgeV = a[0] >= b[0] ? i : (i + 1) % on;
      }
    }

    let visIdx = -1;
    if (edgeV >= 0) {
      const P = outer[edgeV];
      let cand = edgeV;
      if (Math.hypot(P[0] - bestIx, P[1] - my) > 1e-8) {
        const I: Pt2 = [bestIx, my];
        const triA = M;
        const triB = P[1] > my ? I : P;
        const triC = P[1] > my ? P : I;
        let bestTan = Infinity;
        let bestDist = Infinity;
        for (let i = 0; i < on; i++) {
          const prev = outer[(i + on - 1) % on];
          const cur = outer[i];
          const next = outer[(i + 1) % on];
          if (cross2(prev, cur, next) >= 1e-10 || cur[0] < mx - 1e-9) continue;
          if (ptInTri2D(cur, triA, triB, triC)) {
            const dx = cur[0] - mx;
            const dy = Math.abs(cur[1] - my);
            const tan = dx > 1e-9 ? dy / dx : Infinity;
            const dist = Math.hypot(dx, dy);
            if (
              tan < bestTan - 1e-9 ||
              (Math.abs(tan - bestTan) <= 1e-9 && dist < bestDist)
            ) {
              bestTan = tan;
              bestDist = dist;
              cand = i;
            }
          }
        }
      }
      if (isBridgeVisible(outer, M, hole, mIdx, cand)) visIdx = cand;
    }

    if (visIdx < 0) {
      const order = new Array<number>(on);
      const dSq = new Array<number>(on);
      for (let i = 0; i < on; i++) {
        order[i] = i;
        const dx = outer[i][0] - mx;
        const dy = outer[i][1] - my;
        dSq[i] = dx * dx + dy * dy;
      }
      order.sort((a, b) => dSq[a] - dSq[b]);
      for (let k = 0; k < on; k++) {
        if (isBridgeVisible(outer, M, hole, mIdx, order[k])) {
          visIdx = order[k];
          break;
        }
      }
      if (visIdx < 0) visIdx = Math.max(0, edgeV);
    }

    const merged: Pt2[] = [];
    for (let i = 0; i <= visIdx; i++) merged.push(outer[i]);
    for (let k = 0; k <= hole.length; k++) {
      merged.push(hole[(mIdx + k) % hole.length]);
    }
    for (let i = visIdx; i < on; i++) merged.push(outer[i]);
    return merged;
  }

  function triangulatePolygonWithHoles(
    outerCCW: readonly Pt2[],
    holesCW: readonly Pt2[][],
  ): {verts: Pt2[]; tris: number[]} {
    let poly = outerCCW.map((p): Pt2 => [p[0], p[1]]);
    if (holesCW.length > 0) {
      const sorted = holesCW
        .filter((h) => h.length >= 3)
        .slice()
        .sort((a, b) => {
          const maxX = (l: readonly Pt2[]) =>
            l.reduce((m, p) => (p[0] > m ? p[0] : m), -Infinity);
          return maxX(b) - maxX(a);
        });
      for (const h of sorted) poly = bridgeHoleIntoOuter(poly, h);
    }

    const n = poly.length;
    if (n < 3) return {verts: poly, tris: []};
    const px = new Float64Array(n);
    const py = new Float64Array(n);
    const prev = new Int32Array(n);
    const next = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      px[i] = poly[i][0];
      py[i] = poly[i][1];
      prev[i] = i === 0 ? n - 1 : i - 1;
      next[i] = i === n - 1 ? 0 : i + 1;
    }

    const reflexIds = new Int32Array(n);
    const reflexPos = new Int32Array(n);
    reflexPos.fill(-1);
    let reflexCount = 0;
    const syncReflex = (v: number) => {
      const p = prev[v];
      const q = next[v];
      const c =
        (px[v] - px[p]) * (py[q] - py[p]) - (py[v] - py[p]) * (px[q] - px[p]);
      const isRef = c <= 1e-10;
      const curSlot = reflexPos[v];
      if (isRef && curSlot < 0) {
        reflexPos[v] = reflexCount;
        reflexIds[reflexCount++] = v;
      } else if (!isRef && curSlot >= 0) {
        const lastV = reflexIds[--reflexCount];
        reflexIds[curSlot] = lastV;
        reflexPos[lastV] = curSlot;
        reflexPos[v] = -1;
      }
    };
    for (let i = 0; i < n; i++) syncReflex(i);

    const tris: number[] = [];
    let rem = n;
    let eps = 1e-11;
    let guard = 0;
    const maxGuard = n * n * 3 + 32;
    let cur = 0;
    let failsInPass = 0;

    while (rem > 3 && guard++ < maxGuard) {
      const i0 = prev[cur];
      const i1 = cur;
      const i2 = next[cur];
      const ax = px[i0];
      const ay = py[i0];
      const bx = px[i1];
      const by = py[i1];
      const cx = px[i2];
      const cy = py[i2];

      const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      let isEar = area2 > eps;
      if (isEar && reflexCount > 0) {
        const minX = (ax < bx ? (ax < cx ? ax : cx) : bx < cx ? bx : cx) - 1e-9;
        const maxX = (ax > bx ? (ax > cx ? ax : cx) : bx > cx ? bx : cx) + 1e-9;
        const minY = (ay < by ? (ay < cy ? ay : cy) : by < cy ? by : cy) - 1e-9;
        const maxY = (ay > by ? (ay > cy ? ay : cy) : by > cy ? by : cy) + 1e-9;
        for (let r = 0; r < reflexCount; r++) {
          const vk = reflexIds[r];
          if (vk === i0 || vk === i1 || vk === i2) continue;
          const vx = px[vk];
          if (vx < minX || vx > maxX) continue;
          const vy = py[vk];
          if (vy < minY || vy > maxY) continue;
          if (
            (Math.abs(vx - ax) < 1e-9 && Math.abs(vy - ay) < 1e-9) ||
            (Math.abs(vx - bx) < 1e-9 && Math.abs(vy - by) < 1e-9) ||
            (Math.abs(vx - cx) < 1e-9 && Math.abs(vy - cy) < 1e-9)
          ) {
            continue;
          }
          if (
            (bx - ax) * (vy - ay) - (by - ay) * (vx - ax) >= -1e-10 &&
            (cx - bx) * (vy - by) - (cy - by) * (vx - bx) >= -1e-10 &&
            (ax - cx) * (vy - cy) - (ay - cy) * (vx - cx) >= -1e-10
          ) {
            isEar = false;
            break;
          }
        }
      }

      if (isEar) {
        tris.push(i0, i1, i2);
        const slot = reflexPos[i1];
        if (slot >= 0) {
          const lastV = reflexIds[--reflexCount];
          reflexIds[slot] = lastV;
          reflexPos[lastV] = slot;
          reflexPos[i1] = -1;
        }
        next[i0] = i2;
        prev[i2] = i0;
        rem--;
        if (rem >= 3) {
          syncReflex(i0);
          syncReflex(i2);
        }
        cur = i2;
        failsInPass = 0;
      } else {
        cur = i2;
        failsInPass++;
        if (failsInPass >= rem) {
          if (eps > -1e-6) {
            eps = eps > 0 ? 0 : -1e-6;
            failsInPass = 0;
          } else {
            let bestV = -1;
            let bestArea = 0;
            let scan = cur;
            for (let k = 0; k < rem; k++) {
              const p0 = prev[scan];
              const p2 = next[scan];
              const a2 =
                (px[scan] - px[p0]) * (py[p2] - py[p0]) -
                (py[scan] - py[p0]) * (px[p2] - px[p0]);
              if (a2 > bestArea) {
                bestArea = a2;
                bestV = scan;
              }
              scan = p2;
            }
            const drop = bestV >= 0 ? bestV : cur;
            const d0 = prev[drop];
            const d2 = next[drop];
            if (bestV >= 0) tris.push(d0, drop, d2);
            const slot = reflexPos[drop];
            if (slot >= 0) {
              const lastV = reflexIds[--reflexCount];
              reflexIds[slot] = lastV;
              reflexPos[lastV] = slot;
              reflexPos[drop] = -1;
            }
            next[d0] = d2;
            prev[d2] = d0;
            rem--;
            if (rem >= 3) {
              syncReflex(d0);
              syncReflex(d2);
            }
            cur = d2;
            failsInPass = 0;
          }
        }
      }
    }
    if (rem === 3) tris.push(prev[cur], cur, next[cur]);
    return {verts: poly, tris};
  }

  /**
   * Extrudes a 2D elevation `(u, v)` along `axis`:
   * - `'z'`: `(x = u, y = v, z ∈ [z0, z1])` (walls, doors, windows, archways, gable roofs)
   * - `'x'`: `(x ∈ [z0, z1], y = v, z = -u)` (staircase flights along -Z/+Z with width X)
   * - `'y'`: `(x = u, y ∈ [z0, z1], z = -v)` (horizontal slabs, spiral treads, capitals)
   * All three mappings have determinant +1 so CCW `(u, v)` yields outward right-handed faces!
   */
  function extrudeProfile(
    rawOuter: readonly Pt2[],
    rawHoles: readonly Pt2[][],
    z0: number,
    z1: number,
    axis: 'x' | 'y' | 'z' = 'z',
    holeSmoothCenters?: ReadonlyArray<Pt2 | null>,
    zSplit?: number,
  ): RawBufs {
    const outer = sanitizeLoop(rawOuter, true);
    if (outer.length < 3 || z1 <= z0 + 1e-9) {
      return {pos: [], nrm: [], uv: [], idx: []};
    }
    const holes: Pt2[][] = [];
    const smooth: Array<Pt2 | null> = [null];
    for (let hi = 0; hi < rawHoles.length; hi++) {
      const sh = sanitizeLoop(rawHoles[hi], false);
      if (sh.length >= 3) {
        holes.push(sh);
        smooth.push(holeSmoothCenters?.[hi] ?? null);
      }
    }
    const {verts, tris} = triangulatePolygonWithHoles(outer, holes);
    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    const mapPt = (
      u: number,
      v: number,
      w: number,
    ): [number, number, number] =>
      axis === 'z' ? [u, v, w] : axis === 'y' ? [u, w, -v] : [w, v, -u];
    const mapNrm = (
      nu: number,
      nv: number,
      nw: number,
    ): [number, number, number] =>
      axis === 'z'
        ? [nu, nv, nw]
        : axis === 'y'
          ? [nu, nw, -nv]
          : [nw, nv, -nu];

    // +W front cap (at w = z1, outward normal +W)
    let vOff = 0;
    const fN = mapNrm(0, 0, 1);
    for (const p of verts) {
      pos.push(...mapPt(p[0], p[1], z1));
      nrm.push(fN[0], fN[1], fN[2]);
      uv.push(p[0], p[1]);
    }
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i];
      const b = tris[i + 1];
      const c = tris[i + 2];
      if (Math.abs(cross2(verts[a], verts[b], verts[c])) > 1e-14) {
        idx.push(vOff + a, vOff + b, vOff + c);
      }
    }
    vOff += verts.length;

    // -W back cap (at w = z0, outward normal -W, reversed winding)
    const bN = mapNrm(0, 0, -1);
    for (const p of verts) {
      pos.push(...mapPt(p[0], p[1], z0));
      nrm.push(bN[0], bN[1], bN[2]);
      uv.push(p[0], p[1]);
    }
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i];
      const b = tris[i + 1];
      const c = tris[i + 2];
      if (Math.abs(cross2(verts[a], verts[b], verts[c])) > 1e-14) {
        idx.push(vOff + a, vOff + c, vOff + b);
      }
    }
    vOff += verts.length;

    // Side walls along outer (CCW) and holes (CW), with optional smooth radial normals and depth split.
    const loops = [outer, ...holes];
    const zBands: Array<[number, number]> =
      zSplit !== undefined && zSplit > z0 + 1e-6 && zSplit < z1 - 1e-6
        ? [
            [z0, zSplit],
            [zSplit, z1],
          ]
        : [[z0, z1]];
    for (let li = 0; li < loops.length; li++) {
      const loop = loops[li];
      const sc = smooth[li];
      const ln = loop.length;
      let perim = 0;
      for (let i = 0; i < ln; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % ln];
        const du = b[0] - a[0];
        const dv = b[1] - a[1];
        const el = Math.hypot(du, dv);
        if (el <= 1e-9) continue;
        // Outward normal in (u, v) for CCW outer / CW hole is (dv/el, -du/el)
        const en = mapNrm(dv / el, -du / el, 0);
        let nA = en;
        let nB = en;
        if (sc) {
          const rax = sc[0] - a[0];
          const ray = sc[1] - a[1];
          const ral = Math.hypot(rax, ray);
          const rbx = sc[0] - b[0];
          const rby = sc[1] - b[1];
          const rbl = Math.hypot(rbx, rby);
          if (ral > 1e-9) nA = mapNrm(rax / ral, ray / ral, 0);
          if (rbl > 1e-9) nB = mapNrm(rbx / rbl, rby / rbl, 0);
        }
        const u0 = perim;
        const u1 = perim + el;
        perim = u1;
        for (const [zb0, zb1] of zBands) {
          const base = vOff;
          pos.push(
            ...mapPt(a[0], a[1], zb0),
            ...mapPt(b[0], b[1], zb0),
            ...mapPt(a[0], a[1], zb1),
            ...mapPt(b[0], b[1], zb1),
          );
          nrm.push(
            nA[0], nA[1], nA[2],
            nB[0], nB[1], nB[2],
            nA[0], nA[1], nA[2],
            nB[0], nB[1], nB[2],
          );
          uv.push(u0, zb0 - z0, u1, zb0 - z0, u0, zb1 - z0, u1, zb1 - z0);
          idx.push(base, base + 1, base + 3, base, base + 3, base + 2);
          vOff += 4;
        }
      }
    }

    return {pos, nrm, uv, idx};
  }

  function revolveClosedProfile(
    pts: readonly Pt2[],
    radialSegs: number,
  ): RawBufs {
    const clean: Pt2[] = [];
    for (const p of pts) {
      const r = Math.max(0, p[0]);
      const y = p[1];
      const prev = clean[clean.length - 1];
      if (!prev || Math.hypot(r - prev[0], y - prev[1]) > 1e-8) {
        clean.push([r, y]);
      }
    }
    if (
      clean.length > 1 &&
      Math.hypot(
        clean[0][0] - clean[clean.length - 1][0],
        clean[0][1] - clean[clean.length - 1][1],
      ) <= 1e-8
    ) {
      clean.pop();
    }
    if (clean.length < 3) return {pos: [], nrm: [], uv: [], idx: []};
    if (signedArea2D(clean) < 0) clean.reverse();

    const segs = clamp(Math.round(radialSegs), 8, MAX_SEGS);
    const m = clean.length;
    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let vCur = 0;
    let arcAcc = 0;

    for (let i = 0; i < m; i++) {
      const [rA, yA] = clean[i];
      const [rB, yB] = clean[(i + 1) % m];
      if (rA <= 1e-8 && rB <= 1e-8) continue;
      const dr = rB - rA;
      const dy = yB - yA;
      const len = Math.hypot(dr, dy) || 1;
      const nr = dy / len;
      const ny = -dr / len;
      const v0 = arcAcc;
      const v1 = arcAcc + len;
      arcAcc = v1;
      const base = vCur;
      for (let j = 0; j <= segs; j++) {
        const u = j / segs;
        const phi = u * TAU;
        const cp = j === segs ? 1 : Math.cos(phi);
        const sp = j === segs ? 0 : Math.sin(phi);
        pos.push(rA * cp, yA, -rA * sp, rB * cp, yB, -rB * sp);
        nrm.push(nr * cp, ny, -nr * sp, nr * cp, ny, -nr * sp);
        uv.push(u, v0, u, v1);
      }
      vCur += (segs + 1) * 2;
      for (let j = 0; j < segs; j++) {
        const a0 = base + j * 2;
        const b0 = a0 + 1;
        const a1 = a0 + 2;
        const b1 = a0 + 3;
        if (rA > 1e-8) idx.push(a0, a1, b1);
        if (rB > 1e-8) idx.push(a0, b1, b0);
      }
    }
    return {pos, nrm, uv, idx};
  }

  // --- IBC Stair Calculator ---
  function codeStairSpec(
    totalRise:
      | number
      | {rise?: number; maxRiserHeight?: number; treadDepth?: number} = 2.8,
    optsOrMaxRiser?: number | {maxRiserHeight?: number; treadDepth?: number},
    treadDepthArg?: number,
  ): StairCodeSpec {
    const objOpts =
      typeof totalRise === 'object' && totalRise !== null
        ? totalRise
        : typeof optsOrMaxRiser === 'object' && optsOrMaxRiser !== null
          ? optsOrMaxRiser
          : undefined;
    const rawRise =
      typeof totalRise === 'object' && totalRise !== null
        ? totalRise.rise
        : totalRise;
    const rawMaxR =
      typeof optsOrMaxRiser === 'number'
        ? optsOrMaxRiser
        : objOpts?.maxRiserHeight;
    const rawTread =
      typeof treadDepthArg === 'number' ? treadDepthArg : objOpts?.treadDepth;
    const rise = clamp(num(rawRise, 2.8), 0.15, 30);
    const maxR = clamp(num(rawMaxR, 0.178), 0.1, 0.25);
    const steps = clamp(Math.ceil(rise / maxR), 1, MAX_STEPS);
    const riserHeight = rise / steps;
    const treadDepth = clamp(
      num(rawTread, Math.max(0.279, 0.635 - 2 * riserHeight)),
      0.18,
      0.6,
    );
    const totalRun = Math.max(1, steps - 1) * treadDepth;
    const slopeDeg = (Math.atan2(riserHeight, treadDepth) * 180) / Math.PI;
    const ibcCompliant =
      riserHeight >= 0.102 && riserHeight <= 0.1785 && treadDepth >= 0.279;
    const res = {
      steps,
      riserHeight,
      treadDepth,
      totalRise: rise,
      totalRun,
      slopeDeg,
      ibcCompliant,
    } as StairCodeSpec;
    Object.defineProperty(res, 'valueOf', {
      value: () => steps,
      enumerable: false,
    });
    Object.defineProperty(res, '__tlSpec', {value: true, enumerable: false});
    return res;
  }

  // Shared wall opening, 2D rectilinear elevation, trim & metadata helpers.
  const abs = Math.abs;
  const hyp = Math.hypot;
  const sideOf = (v: unknown): 'both' | 'front' | 'back' =>
    v === 'front' || v === 'back' ? v : 'both';
  const hasArchSpec = (a: WallOpeningSpec['arch']): boolean =>
    a === true || a === 'semicircular' || a === 'segmental' || a === 'pointed';
  const lineX = (
    p0u: number, p0v: number, d0u: number, d0v: number,
    p1u: number, p1v: number, d1u: number, d1v: number,
  ): [number, number, number] => {
    const det = d0u * d1v - d0v * d1u;
    const rx = p1u - p0u;
    const ry = p1v - p0v;
    return [det, (rx * d1v - ry * d1u) / det, (rx * d0v - ry * d0u) / det];
  };

  function makeArchArcPts(
    cx: number, y0: number, w: number, h: number, arch: WallOpeningSpec['arch'],
  ): {sY: number; pts: Pt2[]} {
    const hw = w * 0.5;
    const isSeg = arch === 'segmental';
    const isPt = arch === 'pointed';
    const rise = isPt ? Math.min(h * 0.56, hw * 1.35) : Math.min(h * 0.48, isSeg ? hw * 0.45 : hw);
    const sY = y0 + h - rise;
    const pts: Pt2[] = [];
    const n = 12;
    if (isPt) {
      const R = (hw * hw + rise * rise) / (2 * hw);
      const dC = R - hw;
      const top = Math.asin(clamp(rise / R, 0, 1));
      const hn = n / 2;
      for (let i = 1; i <= hn; i++) {
        const a = Math.PI - (top * i) / hn;
        pts.push([cx + dC + R * Math.cos(a), sY + R * Math.sin(a)]);
      }
      for (let i = 1; i < hn; i++) {
        const a = top * (1 - i / hn);
        pts.push([cx - dC + R * Math.cos(a), sY + R * Math.sin(a)]);
      }
    } else if (isSeg) {
      const R = (hw * hw + rise * rise) / (2 * rise);
      const yc = sY + rise - R;
      const ha = Math.asin(clamp(hw / R, 0, 1));
      for (let i = 1; i < n; i++) {
        const a = Math.PI * 0.5 + ha - (2 * ha * i) / n;
        pts.push([cx + R * Math.cos(a), yc + R * Math.sin(a)]);
      }
    } else {
      for (let i = 1; i < n; i++) {
        const a = Math.PI - (Math.PI * i) / n;
        pts.push([cx + hw * Math.cos(a), sY + rise * Math.sin(a)]);
      }
    }
    return {sY, pts};
  }

  function makeOpeningHoleCW(
    cx: number, y0: number, w: number, h: number, arch: WallOpeningSpec['arch'],
  ): Pt2[] {
    const xL = cx - w * 0.5;
    const xR = cx + w * 0.5;
    if (!hasArchSpec(arch)) return [[xL, y0], [xL, y0 + h], [xR, y0 + h], [xR, y0]];
    const {sY, pts} = makeArchArcPts(cx, y0, w, h, arch);
    return [[xL, y0], [xL, sY], ...pts, [xR, sY], [xR, y0]];
  }

  type TagOp = [WallOpeningSpec, string, number];
  type YSpan = [number, number, number, number, number, number];
  interface POp {
    id?: string; wid: string; oi: number;
    cx: number; cy: number; x0: number; x1: number; y0: number; y1: number; w: number; h: number;
    sh: 'rect' | 'circle' | 'arch'; ar?: WallOpeningSpec['arch']; r?: number; sg?: number; fl: boolean;
    wc?: 'start' | 'end'; cHub?: Pt2;
  }
  type Splice = [number, number, number, Pt2[]];
  type HoleRec = [Pt2[], Pt2 | null];
  type WDecomp = {rc: Array<[number, number, number, number]>; sp: Splice[]; hl: HoleRec[]};
  const mn = Math.min, mx = Math.max;
  const lr = (a: number, b: number, t: number) => a + (b - a) * t;
  const wcOf = (v: unknown): 'start' | 'end' | undefined => (v === 'start' || v === 'end' ? v : undefined);
  const spY = (q: YSpan, x: number, top: boolean) => lr(q[top ? 4 : 2], q[top ? 5 : 3], clamp((x - q[0]) / (q[1] - q[0]), 0, 1));
  const uqS = (raw: number[], eps: number, lo?: number, hi?: number) => {
    const r: number[] = [];
    for (const v of raw.sort((a, b) => a - b)) if (!r.length || v - r[r.length - 1] > eps) r.push(v);
    if (lo !== undefined && r.length >= 2) { r[0] = lo; r[r.length - 1] = hi!; }
    return r;
  };
  const snY = (a: readonly number[], v: number) => a.reduce((b, e, k) => (abs(e - v) < abs(a[b] - v) ? k : b), 0);
  const subIv = (iv: Pt2[], y0: number, y1: number): Pt2[] =>
    iv.flatMap(([a, b]): Pt2[] =>
      y1 <= a + 1e-6 || y0 >= b - 1e-6 ? [[a, b]] : [...(y0 - a > 1e-6 ? [[a, y0] as Pt2] : []), ...(b - y1 > 1e-6 ? [[y1, b] as Pt2] : [])],
    );
  type YB4 = [number, number, number, number];

  function wallSpans(w: WallSegmentSpec, wid: string, bY: number, h: number, warns: string[]): YSpan[] {
    if (w.baseYProfile == null && w.topYProfile == null) return [[0, 1, bY, bY, bY + h, bY + h]];
    const pp = (raw: unknown, lbl: string, def: number): Pt2[] => {
      if (raw == null) return [[0, def], [1, def]];
      const rows: Array<[number, number, number]> = [];
      let bad = 0;
      if (Array.isArray(raw)) raw.forEach((e, i) => (Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) ? rows.push([clamp(e[0], 0, 1), clamp(e[1], -100, 100), i]) : bad++));
      if (!rows.length || bad) warns.push(`Wall "${wid}" ${lbl} ${bad ? 'non-finite' : 'invalid'}`);
      if (!rows.length) return [[0, def], [1, def]];
      rows.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
      const pts: Pt2[] = [];
      for (let i = 0, j = 0; i < rows.length; i = j + 1) {
        for (j = i; j + 1 < rows.length && rows[j + 1][0] - rows[i][0] <= 1e-6;) j++;
        const tv = rows[i][0], yF = rows[i][1], yL = rows[j][1];
        if (tv <= 1e-6) pts.push([0, yL]);
        else if (tv >= 1 - 1e-6) pts.push([1, yF]);
        else { pts.push([tv, yF]); if (abs(yL - yF) > 1e-5) pts.push([tv, yL]); }
      }
      return [...(pts[0][0] > 1e-6 ? [[0, pts[0][1]] as Pt2] : []), ...pts, ...(pts[pts.length - 1][0] < 1 - 1e-6 ? [[1, pts[pts.length - 1][1]] as Pt2] : [])];
    };
    const bP = pp(w.baseYProfile, 'baseYProfile', bY), tP = pp(w.topYProfile, 'topYProfile', bY + h);
    const ev = (p: Pt2[], t: number, rt: boolean): number => {
      for (let i = rt ? p.length - 1 : 0; rt ? i >= 0 : i < p.length; i += rt ? -1 : 1) if (abs(p[i][0] - t) <= 1e-6) return p[i][1];
      const i = p.findIndex((q, k) => k + 1 < p.length && t > q[0] && t < p[k + 1][0]);
      return i < 0 ? p[p.length - 1][1] : lr(p[i][1], p[i + 1][1], (t - p[i][0]) / (p[i + 1][0] - p[i][0]));
    };
    const ts = uqS([...bP, ...tP].map((q) => q[0]), 1e-6, 0, 1), sp: YSpan[] = [];
    let inv = 0;
    for (let k = 0; k < ts.length - 1; k++) {
      const ta = ts[k], tb = ts[k + 1], ba = ev(bP, ta, true), bb = ev(bP, tb, false), ua = ev(tP, ta, true), ub = ev(tP, tb, false);
      const da = ua - ba - 0.01, db = ub - bb - 0.01;
      if (da < -1e-6 || db < -1e-6) inv = 1;
      if ((da > 0) !== (db > 0)) {
        const f = da / (da - db), tx = lr(ta, tb, f), bx = lr(ba, bb, f);
        sp.push([ta, tx, ba, bx, mx(ua, ba + 0.01), bx + 0.01], [tx, tb, bx, bb, bx + 0.01, mx(ub, bb + 0.01)]);
      } else sp.push([ta, tb, ba, bb, mx(ua, ba + 0.01), mx(ub, bb + 0.01)]);
    }
    if (inv) warns.push(`Wall "${wid}" topYProfile < baseYProfile; clamped`);
    return sp.filter((q) => q[1] - q[0] > 1e-6);
  }

  function clipSpans(spT: readonly YSpan[], s0: number, s1: number, x0: number, x1: number): YSpan[] {
    const rL = s1 - s0, f0 = spT[0], l0 = spT[spT.length - 1], out: YSpan[] = [];
    for (const q of [[x0, s0, f0[2], f0[2], f0[4], f0[4]], ...spT.map((p) => [s0 + p[0] * rL, s0 + p[1] * rL, p[2], p[3], p[4], p[5]]), [s1, x1, l0[3], l0[3], l0[5], l0[5]]] as YSpan[]) {
      const c0 = mx(x0, q[0]), c1 = mn(x1, q[1]);
      if (c1 - c0 > 2e-5 && q[1] - q[0] > 1e-6) out.push([c0, c1, spY(q, c0, false), spY(q, c1, false), spY(q, c0, true), spY(q, c1, true)]);
    }
    if (!out.length) {
      const tm = rL > 1e-6 ? clamp(((x0 + x1) * 0.5 - s0) / rL, 0, 1) : 0;
      const q = spT.find((p) => tm >= p[0] - 1e-6 && tm <= p[1] + 1e-6) ?? f0;
      const b = spY(q, tm, false), t = spY(q, tm, true);
      out.push([x0, x1, b, b, t, t]);
    }
    out[0][0] = x0; out[out.length - 1][1] = x1;
    for (let k = 0; k < out.length - 1; k++) out[k + 1][0] = out[k][1];
    return out;
  }

  function spanBounds(sp: readonly YSpan[], xa: number, xb: number): YB4 {
    let l0 = 1e9, l1 = -1e9, h0 = 1e9, h1 = -1e9, hit = false;
    for (const q of sp) {
      const c0 = mx(xa, q[0]), c1 = mn(xb, q[1]);
      if (c1 > c0 + 1e-6) {
        hit = true;
        const ba = spY(q, c0, false), bb = spY(q, c1, false), ta = spY(q, c0, true), tb = spY(q, c1, true);
        l0 = mn(l0, ba, bb); l1 = mx(l1, ba, bb); h0 = mn(h0, ta, tb); h1 = mx(h1, ta, tb);
      }
    }
    return hit && l1 <= h0 ? [l0, l1, h0, h1] : [0, 0, 0, 0];
  }

  function resolveWallOps(
    items: readonly TagOp[], s0: number, s1: number, c0: number, c1: number,
    h: number, mg: number, strict: boolean, warns?: string[], widW?: string,
    bY = 0, yBnd?: (a: number, b: number) => YB4, isSl = false,
  ): POp[] {
    const sp = c1 - c0, out: POp[] = [];
    for (const [op, wid, oi] of items) {
      if (!op) continue;
      let wc = wcOf(op.wrapCorner);
      const a = op.anchor ?? (wc ? `clear-${wc}` : 'center'), isFC = a === 'fill-clear';
      const fl = !!wc || (op.allowFlushEdges ?? (isFC || a === 'clear-start' || a === 'clear-end'));
      const hasA = hasArchSpec(op.arch);
      const sh: POp['sh'] = op.shape === 'circle' ? 'circle' : op.shape === 'arch' || hasA ? 'arch' : 'rect';
      const ar = sh === 'arch' ? (hasA ? op.arch : 'semicircular') : undefined;
      const xv = num(op.x, 0), yr = num(op.y ?? op.sillHeight, 0), sillR = bY + (yBnd ? yr : mx(0, yr));
      const aCx = (w: number) =>
        a === 'start' ? s0 + xv + w * 0.5 : a === 'end' ? s1 - xv - w * 0.5
          : a === 'clear-start' ? c0 + xv + w * 0.5 : a === 'clear-end' ? c1 - xv - w * 0.5
            : isFC ? (c0 + c1) * 0.5 : (s0 + s1) * 0.5 + xv;
      const minD = fl ? 0.02 : 0.08;
      const epsOf = (lh: number) => (fl ? mn(1e-3, sp * 0.01, mx(0.01, lh) * 0.01) : mn(mg, mx(0.002, lh * 0.05)));
      const wrn = (msg: string) => warns?.push(`Wall "${widW}" opening at x=${r6(xv)} ${msg}`);
      let x0: number, x1: number, y0: number, y1: number, eps = 0, r: number | undefined, sg: number | undefined;
      if (sh === 'circle') {
        if (op.radius != null && num(op.radius, -1) <= 0) { wrn('invalid radius'); continue; }
        const wIn = isFC ? mx(0.04, sp - 2 * mx(0, xv)) : num(op.width ?? op.height, 0.9), hIn = num(op.height, wIn);
        const rReq = op.radius != null ? num(op.radius, 0.45) : mn(wIn, hIn) * 0.5;
        const rE = clamp(rReq, 0.02, mx(0.02, sp * 0.5)), cxE = aCx(rE * 2);
        const fitC = (a0: number, b0: number) => {
          const [l0, lo, hi, h1] = yBnd ? yBnd(a0, b0) : [bY, bY, bY + h, bY + h];
          eps = epsOf(hi - lo);
          const cg = lo - l0 > 1e-5 || h1 - hi > 1e-5 ? mx(5e-4, eps) : eps;
          return [lo, hi, cg, hi - lo <= 0 ? -1 : mn(sp - 2 * eps, hi - lo - 2 * cg) * 0.5];
        };
        let [loY, hiY, cGap, maxR] = fitC(clamp(cxE - rE, c0, c1), clamp(cxE + rE, c0, c1));
        if (maxR < 0.02) { wrn('exceeds elevation profile'); continue; }
        r = clamp(rReq, 0.02, maxR);
        const cxR = aCx(r * 2);
        if (cxR + r < c0 + 0.02 || cxR - r > c1 - 0.02 || (strict && !fl && (cxR - r < c0 + mg || cxR + r > c1 - mg))) {
          wrn('overlaps junction trim'); continue;
        }
        const cx = clamp(cxR, c0 + eps + r, c1 - eps - r);
        if (yBnd && isSl) { [loY, hiY, cGap, maxR] = fitC(cx - r, cx + r); if (maxR < 0.02) { wrn('exceeds elevation profile'); continue; } r = mn(r, maxR); }
        const cyReq = op.radius == null && op.height != null ? sillR + hIn * 0.5 : sillR + r, cy = clamp(cyReq, loY + cGap + r, hiY - cGap - r);
        if (isSl && (r < rReq - 1e-4 || abs(cy - cyReq) > 1e-4)) wrn('exceeds elevation profile; clipped');
        y0 = cy - r; y1 = cy + r; x0 = cx - r; x1 = cx + r; sg = clampInt(op.segments, 8, MAX_SEGS, 64);
      } else {
        const w = isFC ? (fl ? sp - 2 * mx(0, xv) : clamp(sp - 2 * mx(mg, xv), 0.08, sp - 2 * mg))
          : (fl ? mx(0.02, num(op.width, 0.9)) : clamp(num(op.width, 0.9), 0.08, mx(0.08, s1 - s0 - (strict ? 0 : 2 * mg))));
        const cxR = aCx(w); x0 = cxR - w * 0.5; x1 = cxR + w * 0.5;
        if (strict && !fl && (x0 < c0 + mg || x1 > c1 - mg)) { wrn('overlaps junction trim'); continue; }
        if (fl) {
          x0 = clamp(x0, c0, c1); x1 = clamp(x1, c0, c1);
          if (x0 - c0 <= (wc === 'start' ? 1e-3 : 1e-4)) x0 = c0;
          if (c1 - x1 <= (wc === 'end' ? 1e-3 : 1e-4)) x1 = c1;
          if (x1 - x0 < 0.02) { wrn('overlaps junction trim'); continue; }
        } else if (!strict) { const cx = clamp(cxR, c0 + mg + w * 0.5, c1 - mg - w * 0.5); x0 = cx - w * 0.5; x1 = cx + w * 0.5; }
        const [loMin, loY, hiY, hiMax] = yBnd ? yBnd(x0, x1) : [bY, bY, bY + h, bY + h];
        if (hiY - loY < minD) { wrn('exceeds elevation profile'); continue; }
        eps = epsOf(hiY - loY);
        const pad = fl ? 0 : eps;
        const bGap = loY - loMin > 1e-5 ? mx(5e-4, mn(eps, 1e-3)) : 0;
        const tGap = hiMax - hiY > 1e-5 ? mx(5e-4, mn(eps, 1e-3)) : 0;
        const bPad = mx(pad, bGap), tg = sh === 'arch' ? mx(eps, tGap) : mx(pad, tGap);
        const reqH = num(op.height, sillR <= loY + 0.02 ? 2.1 : 1.2);
        y0 = sillR <= loY + (fl ? bGap + 1e-4 : 0.02) ? loY + bGap : clamp(sillR, loY + bPad, mx(loY + bGap, hiY - bPad - tg - minD));
        const av = hiY - tg - y0;
        if (hiY - loY - bPad - tg < minD || av < minD) { wrn('exceeds elevation profile'); continue; }
        if (isSl && (sillR < loY - 1e-4 || sillR > hiY - bPad - tg - minD + 1e-4 || y0 + reqH > hiY - tg + 1e-4)) wrn('exceeds elevation profile; clipped');
        y1 = y0 + clamp(reqH, minD, av);
        if (fl && !tg && hiY - y1 <= 1e-4) y1 = hiY;
      }
      if (wc && (sh !== 'rect' || (wc === 'start' ? x0 > c0 + 1e-3 : x1 < c1 - 1e-3))) {
        wrn(`wrapCorner="${wc}" ${sh !== 'rect' ? 'requires rect' : 'does not reach hub'}`); wc = undefined;
      }
      if (out.some((p) => {
        const gX = sh === 'circle' || p.sh === 'circle' ? mx(eps, 1e-3) : !fl && !p.fl ? mg * 0.5 : -1e-4;
        return x0 < p.x1 + gX && x1 > p.x0 - gX && y0 < p.y1 + (p.sh === 'arch' ? mx(gX, eps) : gX) && y1 > p.y0 - (sh === 'arch' ? mx(gX, eps) : gX);
      })) { wrn('overlaps another opening; skipped'); continue; }
      out.push({id: op.id || undefined, wid, oi, cx: (x0 + x1) * 0.5, cy: (y0 + y1) * 0.5, x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, sh, ar, r, sg, fl, wc});
    }
    return out.sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);
  }

  function decompOps(placed: readonly POp[], xMin: number, xMax: number, yLo: number, yHi: number): WDecomp {
    const rc: WDecomp['rc'] = [], sp: Splice[] = [], hl: HoleRec[] = [];
    const clipLo = (chain: Pt2[]) => {
      const cl: Pt2[] = [];
      for (let i = 0; i < chain.length - 1; i++) {
        const a = chain[i], b = chain[i + 1], iA = a[1] >= yLo - 1e-7, iB = b[1] >= yLo - 1e-7;
        if (iA && !cl.length) cl.push([a[0], yLo]);
        if (iA !== iB) cl.push([lr(a[0], b[0], abs(b[1] - a[1]) > 1e-12 ? clamp((yLo - a[1]) / (b[1] - a[1]), 0, 1) : 0), yLo]);
        if (iB) cl.push(b);
      }
      if (cl.length >= 3) sp.push([cl[0][0], cl[cl.length - 1][0], yLo, cl.slice(1, -1)]);
    };
    for (const o of placed) {
      const rx0 = mx(xMin, o.x0), rx1 = mn(xMax, o.x1), ry0 = mx(yLo, o.y0), ry1 = mn(yHi, o.y1);
      if (rx1 - rx0 <= 1e-5 || ry1 - ry0 <= 1e-5) continue;
      if (o.sh === 'rect') { rc.push([rx0, rx1, ry0, ry1]); continue; }
      if (o.sh === 'circle') {
        const sg = o.sg ?? 64;
        const pts: Pt2[] = Array.from({length: sg}, (_, i) => [o.cx + o.r! * Math.cos((-i * TAU) / sg), o.cy + o.r! * Math.sin((-i * TAU) / sg)]);
        if (o.x0 > xMin + 1e-4 && o.x1 < xMax - 1e-4 && o.y0 > yLo + 1e-4 && o.y1 < yHi - 1e-4) hl.push([pts, [o.cx, o.cy]]);
        else if (o.y1 < yHi - 1e-5) { const q = Math.round(sg * 0.25) % sg; clipLo([...pts.slice(q), ...pts.slice(0, q + 1)]); }
        else rc.push([rx0, rx1, ry0, ry1]);
      } else {
        const {sY, pts} = makeArchArcPts(o.cx, o.y0, o.w, o.h, o.ar);
        if (sY > yLo + 1e-5) rc.push([rx0, rx1, ry0, mn(sY, yHi)]);
        if (sY < yHi - 1e-5) {
          if (yHi < o.y1 - 1e-5) rc.push([rx0, rx1, mx(yLo, sY), yHi]);
          else if (yLo <= sY + 1e-5) sp.push([o.x0, o.x1, sY, pts]);
          else clipLo([[o.x0, sY], ...pts, [o.x1, sY]]);
        }
      }
    }
    return {rc, sp, hl};
  }

  const solidIv = (rc: WDecomp['rc'], ex: number, isA: boolean, yLo: number, yHi: number): Pt2[] =>
    rc.reduce<Pt2[]>((iv, [x0, x1, y0, y1]) => ((isA ? x0 > ex + 1e-5 : x1 < ex - 1e-5) ? iv : subIv(iv, y0, y1)), [[yLo, yHi]]);

  function buildWallElev(
    xMin: number, xMax: number, yLo: number, yHi: number, z0: number, z1: number,
    dc: WDecomp, kL?: readonly number[], kR?: readonly number[], zSplit?: number,
    spansIn?: readonly YSpan[],
  ): RawBufs {
    const spL: readonly YSpan[] = spansIn?.length ? spansIn : [[xMin, xMax, yLo, yLo, yHi, yHi]];
    const xRaw = [xMin, xMax, ...spL.flatMap((q) => [q[0], q[1]]), ...dc.rc.flatMap((r) => [r[0], r[1]]), ...dc.sp.flatMap((s) => [s[0], s[1]])];
    for (const q of spL) {
      for (const y of [...dc.rc.flatMap((r) => [r[2], r[3]]), ...dc.sp.map((s) => s[2])]) {
        for (const [ya, yb] of [[q[2], q[3]], [q[4], q[5]]]) {
          if (abs(yb - ya) > 1e-6) { const f = (y - ya) / (yb - ya); if (f > 1e-6 && f < 1 - 1e-6) xRaw.push(lr(q[0], q[1], f)); }
        }
      }
    }
    const xs = uqS(xRaw, 1e-5, xMin, xMax), nx = xs.length - 1;
    if (nx < 1) return {pos: [], nrm: [], uv: [], idx: []};
    type Q4 = [number, number, number, number];
    const cols: Q4[][] = Array.from({length: nx}, (_, i) => {
      const xa = xs[i], xb = xs[i + 1], xm = (xa + xb) * 0.5;
      const q = spL.find((p) => xm >= p[0] - 1e-6 && xm <= p[1] + 1e-6) ?? spL[0];
      let tr: Q4[] = [[spY(q, xa, false), spY(q, xb, false), spY(q, xa, true), spY(q, xb, true)]];
      for (const [rx0, rx1, ry0, ry1] of dc.rc) {
        if (xm <= rx0 || xm >= rx1) continue;
        tr = tr.flatMap(([l0, l1, h0, h1]): Q4[] =>
          ry1 <= (l0 + l1) * 0.5 + 1e-6 || ry0 >= (h0 + h1) * 0.5 - 1e-6
            ? [[l0, l1, h0, h1]]
            : [...(ry0 > (l0 + l1) * 0.5 + 1e-6 ? [[mn(l0, ry0), mn(l1, ry0), ry0, ry0] as Q4] : []),
               ...(ry1 < (h0 + h1) * 0.5 - 1e-6 ? [[ry1, ry1, mx(h0, ry1), mx(h1, ry1)] as Q4] : [])],
        );
      }
      return tr;
    });
    const yL: number[][] = [], vB: number[] = [], vP: Pt2[] = [];
    const addY = (a: number[], v: number) => { if (!a.some((e) => abs(e - v) < 1e-5)) a.push(v); };
    for (let i = 0; i <= nx; i++) {
      const a: number[] = [];
      if (i === 0 && kL?.length) a.push(...kL);
      else if (i === nx && kR?.length) a.push(...kR);
      else {
        for (const s of dc.sp) if (abs(xs[i] - s[0]) < 1e-4 || abs(xs[i] - s[1]) < 1e-4) addY(a, s[2]);
        if (i > 0) for (const t of cols[i - 1]) { addY(a, t[1]); addY(a, t[3]); }
        if (i < nx) for (const t of cols[i]) { addY(a, t[0]); addY(a, t[2]); }
        a.sort((p, q) => p - q);
      }
      vB.push(vP.length); yL.push(a);
      for (const y of a) vP.push([xs[i], y]);
    }
    const sC: Q4[][] = cols.map((tr, i) => tr.map(([l0, l1, h0, h1]): Q4 => {
      const a0 = snY(yL[i], l0), a1 = snY(yL[i + 1], l1);
      return [a0, a1, mx(a0, snY(yL[i], h0)), mx(a1, snY(yL[i + 1], h1))];
    }).filter((t) => t[2] > t[0] || t[3] > t[1]));
    const ed: Pt2[] = [], oE: number[][] = vP.map(() => []);
    const addE = (u: number, v: number) => { oE[u].push(ed.length); ed.push([u, v]); };
    sC.forEach((tr, i) => { for (const [a0, a1, b0, b1] of tr) { addE(vB[i] + a0, vB[i + 1] + a1); addE(vB[i + 1] + b1, vB[i] + b0); } });
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j < yL[i].length - 1; j++) {
        const iL = i > 0 && sC[i - 1].some((t) => t[1] <= j && j < t[3]), iR = i < nx && sC[i].some((t) => t[0] <= j && j < t[2]);
        if (iL !== iR) addE(vB[i] + j + (iL ? 0 : 1), vB[i] + j + (iL ? 1 : 0));
      }
    }
    const pin = (p: Pt2) => (kL && abs(p[0] - xMin) < 1e-5) || (kR && abs(p[0] - xMax) < 1e-5) || dc.sp.some((q) => abs(p[1] - q[2]) < 1e-4 && (abs(p[0] - q[0]) < 1e-4 || abs(p[0] - q[1]) < 1e-4));
    const used = new Uint8Array(ed.length), outers: Array<[Pt2[], number, Pt2[][], Array<Pt2 | null>]> = [], holes: HoleRec[] = [...dc.hl];
    for (let e0 = 0; e0 < ed.length; e0++) {
      if (used[e0]) continue;
      used[e0] = 1;
      const raw: Pt2[] = [];
      for (let ce = e0, g = 0; g <= ed.length; g++) {
        const pu = vP[ed[ce][0]], v = ed[ce][1], pv = vP[v], bA = Math.atan2(pu[1] - pv[1], pu[0] - pv[0]);
        raw.push(pv);
        let best = -1, bT = 99;
        for (const c of oE[v]) {
          if (c !== e0 && used[c]) continue;
          const pw = vP[ed[c][1]];
          let tr = (bA - Math.atan2(pw[1] - pv[1], pw[0] - pv[0])) % TAU;
          if (tr <= 1e-9) tr += TAU;
          if (tr < bT) { bT = tr; best = c; }
        }
        if (best < 0 || best === e0) break;
        used[best] = 1; ce = best;
      }
      const n = raw.length, simp = raw.filter((b, k) => {
        if (pin(b)) return true;
        const a = raw[(k + n - 1) % n], c = raw[(k + 1) % n], ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
        return abs(ux * vy - uy * vx) > 1e-7 * hyp(ux, uy) * hyp(vx, vy) || ux * vx + uy * vy <= 0;
      });
      const loop: Pt2[] = [];
      simp.forEach((a, k) => {
        const b = simp[(k + 1) % simp.length]; loop.push(a);
        const s = dc.sp.find((q) => abs(a[0] - q[0]) < 1e-4 && abs(b[0] - q[1]) < 1e-4 && abs(a[1] - q[2]) < 1e-4 && abs(b[1] - q[2]) < 1e-4);
        if (s) loop.push(...s[3]);
      });
      const ar = signedArea2D(loop);
      if (ar > 1e-10) outers.push([loop, ar, [], []]);
      else if (ar < -1e-10) holes.push([loop, null]);
    }
    for (const [hp, hs] of holes) {
      const p = hp[0], hA = abs(signedArea2D(hp));
      let best: (typeof outers)[number] | undefined;
      for (const o of outers) {
        if (o[1] <= hA + 1e-10 || (best && o[1] >= best[1])) continue;
        let ok = false;
        for (let q = o[0], i = 0, j = q.length - 1; i < q.length; j = i++) {
          if (q[i][1] > p[1] !== q[j][1] > p[1] && p[0] < ((q[j][0] - q[i][0]) * (p[1] - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) ok = !ok;
        }
        if (ok) best = o;
      }
      if (best) { best[2].push(hp); best[3].push(hs); }
    }
    return mergeRaw(outers.map((o) => extrudeProfile(o[0], o[2], z0, z1, 'z', o[3], zSplit)));
  }

  function addOpMeta(
    frames: Record<string, StairFrame>, meta: Record<string, WallOpeningMeta>, used: Set<string>,
    o: POp, wx: number, wy0: number, wz: number, nx: number, nz: number, rotY: number, t: number,
    baseKey: string, legIdx?: number,
  ) {
    let key = baseKey;
    for (let n = 1; used.has(key); n++) key = `${baseKey}_${n}`;
    used.add(key);
    const pS: [number, number, number] = [r6(wx), r6(wy0), r6(wz)];
    const pC: [number, number, number] = [r6(wx), r6(wy0 + o.h * 0.5), r6(wz)];
    const fn: [number, number, number] = [r6(nx), 0, r6(nz)];
    const fS: StairFrame = {position: pS, normal: fn, up: [0, 1, 0]}, fC: StairFrame = {position: pC, normal: fn, up: [0, 1, 0]};
    frames[`${key}_sill`] = fS; frames[`${key}_center`] = fC;
    if (legIdx !== undefined && !frames[`opening_${legIdx}_sill`]) { frames[`opening_${legIdx}_sill`] = fS; frames[`opening_${legIdx}_center`] = fC; }
    meta[key] = {
      id: key, wallId: o.wid, position: pS, center: pC, rotationY: r6(rotY), frontNormal: fn,
      width: r6(o.w), height: r6(o.h), sill: r6(o.y0), thickness: r6(t), shape: o.sh,
      ...(o.sh === 'circle' ? {radius: r6(o.r!)} : {}),
      ...(o.wc && o.cHub ? {wrapCorner: o.wc, cornerHub: o.cHub} : {}),
    };
  }

  function emitWallTrim(
    dst: RawBufs[], placed: readonly POp[], x0: number, x1: number, m0: number, m1: number,
    proj: number, pref: 'both' | 'front' | 'back', hT: number, cuts: (o: POp) => boolean,
    onlyZ = 0, inset = 0, zEps = 1e-4, xf?: (b: RawBufs) => void, mat?: number, m0b = m0,
  ) {
    const th = m1 - m0, dx = x1 - x0;
    if (th <= 1e-3 || dx <= 1e-4) return;
    const sides = (pref === 'front' ? [1] : pref === 'back' ? [-1] : [-1, 1]).filter((s) => !onlyZ || s === onlyZ);
    const sl = abs(m0b - m0) > 1e-5;
    const add = (a: number, b: number) => {
      const a0 = a + inset, b0 = b - inset, rl = b0 - a0;
      if (rl <= 0.04) return;
      const ya = lr(m0, m0b, (a0 - x0) / dx), yb = lr(m0, m0b, (b0 - x0) / dx);
      for (const s of sides) {
        const zc = s * (hT + proj * 0.5 + zEps);
        const bx = sl ? extrudeProfile([[a0, ya], [b0, yb], [b0, yb + th], [a0, ya + th]], [], zc - proj * 0.5, zc + proj * 0.5, 'z')
          : buildBox((a0 + b0) * 0.5, m0 + th * 0.5, zc, rl, th, proj);
        xf?.(bx); dst.push(mat !== undefined ? tagRaw(bx, mat) : bx);
      }
    };
    let rx = x0;
    for (const o of placed) if (cuts(o)) { add(rx, mn(x1, o.x0 - 0.006)); rx = mx(rx, o.x1 + 0.006); }
    add(rx, x1);
  }

  // --- 1. WallGeometry ---
  class WallGeometry extends BufferGeometry {
    constructor(options: WallOptions = {}) {
      super();
      vOpt('WallGeometry', options, 'length width height thickness depth openings baseboardHeight baseboardProjection baseboardSide corniceHeight corniceProjection corniceSide cutaway curbHeight origin', {baseboardSide: 'both front back', corniceSide: 'both front back', cutaway: 'front back', origin: 'floor center'}, this);
      const len = clamp(num(options.length ?? options.width, 4.0), 0.2, 100);
      const h = clamp(num(options.height, 2.8), 0.2, 30);
      const t = clamp(num(options.thickness ?? options.depth, 0.2), 0.02, 4);
      const origin = options.origin ?? 'floor';
      const hL = len * 0.5;
      const hT = t * 0.5;
      const margin = Math.min(0.04, len * 0.05, h * 0.05);
      const tagged: TagOp[] = [];
      if (Array.isArray(options.openings)) {
        options.openings.slice(0, MAX_OPENINGS).forEach((op, i) => {
          if (!op) return;
          vOpt('WallOpening', op, _kOp, _dOp, this);
          if (wcOf(op.wrapCorner)) kd(this, 'WallOpening.wrapCorner', 'wrapCorner requires WallNetworkGeometry; ignored');
          tagged.push([op.wrapCorner != null ? {...op, wrapCorner: undefined} : op, 'wall', i]);
        });
      }
      const placed = resolveWallOps(tagged, -hL, hL, -hL, hL, h, margin, false);
      const bbH = clamp(num(options.baseboardHeight, 0), 0, h * 0.25);
      const bbP = clamp(num(options.baseboardProjection, 0.015), 0.002, 0.2);
      const bbSide = sideOf(options.baseboardSide);
      const crH = clamp(num(options.corniceHeight, 0), 0, h * 0.25);
      const crP = clamp(num(options.corniceProjection, 0.03), 0.002, 0.3);
      const crSide = sideOf(options.corniceSide);
      const cutSide = options.cutaway === 'front' || options.cutaway === 'back' ? options.cutaway : undefined;

      const buildBand = (yLo: number, yHi: number, onlyZ = 0): RawBufs => {
        if (yHi - yLo <= 1e-3) return {pos: [], nrm: [], uv: [], idx: []};
        const out = [buildWallElev(-hL, hL, yLo, yHi, -hT, hT, decompOps(placed, -hL, hL, yLo, yHi))];
        emitWallTrim(out, placed, -hL, hL, Math.max(yLo, 0), Math.min(yHi, bbH), bbP, bbSide, hT, (o) => o.y0 <= Math.max(0.02, bbH - 1e-4), onlyZ);
        if (crH > 1e-4) {
          const c0 = Math.max(yLo, h - crH);
          emitWallTrim(out, placed, -hL, hL, c0, Math.min(yHi, h), crP, crSide, hT, (o) => o.y1 >= c0 - 0.006, onlyZ);
        }
        return mergeRaw(out);
      };

      const keepFaceZ = (b: RawBufs, sgn: number): RawBufs => {
        const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
        const map = new Int32Array((b.pos.length / 3) | 0).fill(-1);
        for (let i = 0, nV = 0; i < b.idx.length; i += 3) {
          if (b.nrm[b.idx[i] * 3 + 2] * sgn < 0.99) continue;
          for (let k = 0; k < 3; k++) {
            const vi = b.idx[i + k];
            let ni = map[vi];
            if (ni < 0) {
              ni = map[vi] = nV++;
              pos.push(b.pos[vi * 3], b.pos[vi * 3 + 1], b.pos[vi * 3 + 2]);
              nrm.push(b.nrm[vi * 3], b.nrm[vi * 3 + 1], b.nrm[vi * 3 + 2]);
              uv.push(b.uv[vi * 2], b.uv[vi * 2 + 1]);
            }
            idx.push(ni);
          }
        }
        return {pos, nrm, uv, idx};
      };

      const curbH = clamp(num(options.curbHeight, 0.22), 0, h);
      const inZ = cutSide === 'front' ? -1 : 1;
      const merged = !cutSide ? buildBand(0, h) : mergeRaw([buildBand(0, curbH), keepFaceZ(buildBand(curbH, h, inZ), inZ)]);
      if (origin === 'center') xformRaw(merged, 0, -h * 0.5, 0);
      const groups = groupTris(merged, (_nx, _ny, nz, cz) =>
        nz > 0.99 && abs(cz - hT) < 1e-5 ? 0 : nz < -0.99 && abs(cz + hT) < 1e-5 ? 1 : 2,
      );
      applyBuffers(
        this, merged, 'WallGeometry',
        {length: len, height: h, thickness: t, openingCount: placed.length, ...(bbSide !== 'both' ? {baseboardSide: bbSide} : {}), ...(crSide !== 'both' ? {corniceSide: crSide} : {}), ...(cutSide ? {cutaway: cutSide, curbHeight: curbH} : {}), origin},
        groups,
      );
      const yB = origin === 'center' ? -h * 0.5 : 0;
      const wf: Record<string, StairFrame> = {
        front: {position: [0, yB + h * 0.5, hT], normal: [0, 0, 1], up: [0, 1, 0]},
        back: {position: [0, yB + h * 0.5, -hT], normal: [0, 0, -1], up: [0, 1, 0]},
        base: {position: [0, yB, 0], normal: [0, -1, 0], up: [0, 0, 1]},
        top: {position: [0, yB + h, 0], normal: [0, 1, 0], up: [0, 0, 1]},
      };
      const wo: Record<string, WallOpeningMeta> = {};
      const uk = new Set<string>();
      placed.forEach((o, i) => addOpMeta(wf, wo, uk, o, o.cx, yB + o.y0, 0, 0, 1, 0, t, o.id ?? `opening_${i}`, i));
      this.userData.frames = wf;
      this.userData.openings = wo;
    }
  }

  // --- 1a2. WallNetworkGeometry & buildWallNetwork ---
  // tslint:disable-next-line:no-any
  function buildWallNetworkData(o: WallNetworkOptions, diagT?: any) {
    const rawW = Array.isArray(o?.walls) ? o.walls.slice(0, MAX_WALLS) : [];
    const dH = clamp(num(o?.defaultHeight, 2.8), 0.2, 30);
    const dT = clamp(num(o?.defaultThickness, 0.2), 0.02, 4);
    const dBH = clamp(num(o?.baseboardHeight, 0), 0, dH * 0.25);
    const dBP = clamp(num(o?.baseboardProjection, 0.015), 0.002, 0.2);
    const dCH = clamp(num(o?.corniceHeight, 0), 0, dH * 0.25);
    const dCP = clamp(num(o?.corniceProjection, 0.03), 0.002, 0.3);
    const tol = clamp(num(o?.snapTolerance, 0.002), 1e-5, 0.05);
    const mLim = clamp(num(o?.miterLimit, 4), 1, 20);
    const ly = num(o?.levelY, 0);
    const warns: string[] = [];
    const nk = (k: unknown) => (typeof k === 'string' && k ? k : undefined);
    const d2 = (a: Pt2, b: Pt2) => hyp(a[0] - b[0], a[1] - b[1]);
    const perpD = (pu: number, pv: number, au: number, av: number, du: number, dv: number) =>
      abs((pu - au) * -dv + (pv - av) * du);

    // 2D CCW plan coords `(u, v) = (x, -z)` (+Y up).
    interface CW {
      id: string; r: [Pt2, Pt2]; p: [Pt2, Pt2]; du: number; dv: number; l: number; t: number; h: number;
      bY: number; spT: YSpan[]; maxH: number;
      al: boolean; ops: TagOp[]; bH: number; bP: number; bS: 'both' | 'front' | 'back';
      cH: number; cP: number; cS: 'both' | 'front' | 'back';
      fk?: string; bk?: string; rk?: string; rs?: number;
    }
    const cw: CW[] = [];
    let hasAl = false, hasNM = false, hasRS = false;
    rawW.forEach((w, i) => {
      if (!w) return;
      vOpt('WallSegment', w, _kWs, _dWs, diagT);
      if (!w.start || !w.end) return;
      const rA: Pt2 = [num(w.start[0], 0), -num(w.start[1], 0)];
      const rB: Pt2 = [num(w.end[0], 0), -num(w.end[1], 0)];
      const l = d2(rA, rB);
      if (l < 0.02) return;
      const du = (rB[0] - rA[0]) / l, dv = (rB[1] - rA[1]) / l;
      const h = clamp(num(w.height, dH), 0.2, 30), t = clamp(num(w.thickness, dT), 0.02, 4);
      const bY = clamp(num(w.baseY, 0), -100, 100);
      const sh = w.align === 'left' ? t * 0.5 : w.align === 'right' ? -t * 0.5 : 0;
      if (sh) hasAl = true;
      const mk = nk(w.materialKey), fk = nk(w.frontMaterial) ?? mk, bk = nk(w.backMaterial) ?? mk;
      const rs = w.returnSplit != null ? clamp(num(w.returnSplit, 0.5), 0, 1) : undefined;
      const rk = rs !== undefined ? undefined : nk(w.returnMaterial);
      if (fk || bk || rk) hasNM = true;
      if (rs !== undefined) hasRS = true;
      const id = w.id || `wall_${i}`;
      const spT = wallSpans(w, id, bY, h, warns);
      const dhs = spT.flatMap((q) => [q[4] - q[2], q[5] - q[3]]), minH = mn(...dhs), maxH = mx(...dhs);
      const ops: TagOp[] = [];
      if (Array.isArray(w.openings)) {
        w.openings.slice(0, MAX_OPENINGS).forEach((op, oi) => {
          if (op) { vOpt('WallOpening', op, _kOp, _dOp, diagT); ops.push([op, id, oi]); }
        });
      }
      cw.push({
        id, r: [rA, rB], p: [[rA[0] + sh * dv, rA[1] - sh * du], [rB[0] + sh * dv, rB[1] - sh * du]],
        du, dv, l, t, h, bY, spT, maxH, al: sh !== 0, ops,
        bH: clamp(num(w.baseboardHeight, dBH), 0, minH * 0.25), bP: clamp(num(w.baseboardProjection, dBP), 0.002, 0.2), bS: sideOf(w.baseboardSide ?? o?.baseboardSide),
        cH: clamp(num(w.corniceHeight, dCH), 0, minH * 0.25), cP: clamp(num(w.corniceProjection, dCP), 0.002, 0.3), cS: sideOf(w.corniceSide ?? o?.corniceSide),
        fk, bk, rk, rs,
      });
    });

    const frames: Record<string, StairFrame> = {};
    const openings: Record<string, WallOpeningMeta> = {};
    if (!cw.length) return {merged: {pos: [], nrm: [], uv: [], idx: []}, groups: [], warns, wc: 0, jc: 0, oc: 0, frames, openings};

    const setEnd = (w: CW, ei: 0 | 1, pt: Pt2) => {
      w.p[ei] = pt;
      const l = d2(w.p[0], w.p[1]);
      if (l > 1e-6) { w.l = l; w.du = (w.p[1][0] - w.p[0][0]) / l; w.dv = (w.p[1][1] - w.p[0][1]) / l; }
    };
    const okEnd = (w: CW, ei: 0 | 1, pt: Pt2) => {
      const oP = w.p[1 - ei];
      const s = ei ? -1 : 1;
      return ((oP[0] - pt[0]) * w.du + (oP[1] - pt[1]) * w.dv) * s >= 0.02;
    };

    // 0a. Intersect shifted centerlines at shared raw nodes when any incident wall is face-aligned.
    if (hasAl) {
      const cl: Array<{q: Pt2; rs: Array<[number, 0 | 1]>}> = [];
      cw.forEach((w, i) => {
        for (const ei of [0, 1] as const) {
          const hit = cl.find((c) => d2(c.q, w.r[ei]) <= tol);
          if (hit) hit.rs.push([i, ei]); else cl.push({q: w.r[ei], rs: [[i, ei]]});
        }
      });
      for (const c of cl) {
        if (c.rs.length < 2 || !c.rs.some(([i]) => cw[i].al)) continue;
        const lns: CW[] = [];
        let mHT = 0;
        for (const [i] of c.rs) {
          const w = cw[i];
          if (w.t * 0.5 > mHT) mHT = w.t * 0.5;
          if (!lns.some((q) => abs(q.du * w.dv - q.dv * w.du) <= 1e-4 && perpD(w.p[0][0], w.p[0][1], q.p[0][0], q.p[0][1], q.du, q.dv) <= tol)) lns.push(w);
        }
        if (lns.length !== 2) continue;
        const [a, b] = lns;
        const [det, s] = lineX(a.p[0][0], a.p[0][1], a.du, a.dv, b.p[0][0], b.p[0][1], b.du, b.dv);
        if (abs(det) <= 1e-4) continue;
        const ip: Pt2 = [a.p[0][0] + s * a.du, a.p[0][1] + s * a.dv];
        if (d2(ip, c.q) <= mLim * mHT + tol && c.rs.every(([i, ei]) => okEnd(cw[i], ei, ip))) {
          for (const [i, ei] of c.rs) setEnd(cw[i], ei, ip);
        }
      }
    }

    // 0b. T-junction face snapping: extend open endpoints on/near another wall's face to its centerline.
    const sn = cw.map((w) => ({p: [w.p[0], w.p[1]] as [Pt2, Pt2], du: w.du, dv: w.dv, l: w.l, t: w.t}));
    const open = sn.map((si, i) =>
      ([0, 1] as const).map((ei) => {
        const q = si.p[ei];
        return !sn.some((sj, j) => {
          if (j === i) return false;
          if (d2(q, sj.p[0]) <= tol || d2(q, sj.p[1]) <= tol) return true;
          const sb = (q[0] - sj.p[0][0]) * sj.du + (q[1] - sj.p[0][1]) * sj.dv;
          return sb > 0 && sb < sj.l && perpD(q[0], q[1], sj.p[0][0], sj.p[0][1], sj.du, sj.dv) <= tol;
        });
      }),
    );
    const trims: Array<[number, 0 | 1, Pt2]> = [];
    sn.forEach((si, i) => {
      for (const ei of [0, 1] as const) {
        if (!open[i][ei]) continue;
        const q = si.p[ei], sg = ei ? 1 : -1, eu = sg * si.du, ev = sg * si.dv;
        let best: {j: number; s: number; sb: number; det: number; h: Pt2} | undefined;
        sn.forEach((sj, j) => {
          if (j === i) return;
          const pp = perpD(q[0], q[1], sj.p[0][0], sj.p[0][1], sj.du, sj.dv);
          if (pp <= tol || pp > sj.t * 0.5 + tol) return;
          const [det, s, sb] = lineX(q[0], q[1], eu, ev, sj.p[0][0], sj.p[0][1], sj.du, sj.dv);
          const as = abs(s), ad = abs(det);
          if (ad <= 0.05 || as > mLim * sj.t * 0.5 + tol || (s <= 0 && si.l + s < 0.05) || sb < -tol || sb > sj.l + tol) return;
          if (!best || as < best.s) {
            const sc = clamp(sb, 0, sj.l);
            best = {j, s: as, sb: sc, det: ad, h: [sj.p[0][0] + sc * sj.du, sj.p[0][1] + sc * sj.dv]};
          }
        });
        if (!best || !okEnd(cw[i], ei, best.h)) continue;
        setEnd(cw[i], ei, best.h);
        const sj = sn[best.j];
        if (best.det > 0.99) {
          if (best.sb > tol && abs(best.sb - si.t * 0.5) <= tol && open[best.j][0]) trims.push([best.j, 0, best.h]);
          else if (sj.l - best.sb > tol && abs(sj.l - best.sb - si.t * 0.5) <= tol && open[best.j][1]) trims.push([best.j, 1, best.h]);
        }
      }
    });
    for (const [j, ei, pt] of trims) if (okEnd(cw[j], ei, pt)) setEnd(cw[j], ei, pt);

    // Deterministic material slot registry (legacy 0=front, 1=back, 2=trim when no named keys).
    const slots: string[] = [];
    const slotOf = (nm: string) => { let k = slots.indexOf(nm); if (k < 0) { k = slots.length; slots.push(nm); } return k; };

    // 1. Detect T-junctions and X-intersections.
    const splits = cw.map(() => [0, 1]);
    for (let i = 0; i < cw.length; i++) {
      const a = cw[i], ax = a.p[1][0] - a.p[0][0], ay = a.p[1][1] - a.p[0][1], eA = Math.max(tol / a.l, 1e-4);
      for (let j = 0; j < cw.length; j++) {
        if (i === j) continue;
        const b = cw[j];
        for (const q of b.p) {
          const t = ((q[0] - a.p[0][0]) * a.du + (q[1] - a.p[0][1]) * a.dv) / a.l;
          if (t > eA && t < 1 - eA && perpD(q[0], q[1], a.p[0][0], a.p[0][1], a.du, a.dv) <= tol) splits[i].push(t);
        }
        if (j > i) {
          const [det, ti, tj] = lineX(a.p[0][0], a.p[0][1], ax, ay, b.p[0][0], b.p[0][1], b.p[1][0] - b.p[0][0], b.p[1][1] - b.p[0][1]);
          const eB = Math.max(tol / b.l, 1e-4);
          if (abs(det) > 1e-8 && ti > eA && ti < 1 - eA && tj > eB && tj < 1 - eB) { splits[i].push(ti); splits[j].push(tj); }
        }
      }
    }

    // 2. Build snapped graph nodes and sub-segments.
    const nodes: Pt2[] = [];
    const nodeOf = (q: Pt2) => {
      const k = nodes.findIndex((n) => d2(n, q) <= tol);
      return k >= 0 ? k : (nodes.push(q), nodes.length - 1);
    };
    interface Seg {
      id: string; nA: number; nB: number; du: number; dv: number; l: number; s0: number; s1: number; t: number;
      bY: number; spT: YSpan[]; ys: YSpan[]; yMin: number; yMax: number;
      ops: TagOp[]; bH: number; bP: number; bS: 'both' | 'front' | 'back';
      cH: number; cP: number; cS: 'both' | 'front' | 'back';
      cA: number; cB: number; fm: number; bm: number; rm: number; rs?: number; hs: boolean;
      pl: POp[]; dc: WDecomp; sA: Pt2[]; sB: Pt2[];
    }
    const segs: Seg[] = [];
    const wSegs: Array<Array<{seg: Seg; d0: number; d1: number}>> = [];
    const seen = new Set<string>();
    const proj = (pt: Pt2, orig: Pt2, du: number, dv: number) => (pt[0] - orig[0]) * du + (pt[1] - orig[1]) * dv;
    cw.forEach((w, i) => {
      const fm = hasNM ? slotOf(w.fk ?? 'front') : 0;
      const bm = hasNM ? slotOf(w.bk ?? 'back') : 1;
      const rm = w.rs !== undefined && w.rs * w.t <= 2e-5 ? bm : w.rs !== undefined && (1 - w.rs) * w.t <= 2e-5 ? fm : w.rk ? slotOf(w.rk) : -1;
      const uq = uqS(splits[i], tol / w.l, 0, 1);
      const sp = uq.length > 2;
      const emitted: Array<{seg: Seg; d0: number; d1: number}> = [];
      for (let k = 0; k < uq.length - 1; k++) {
        const t0 = uq[k], t1 = uq[k + 1];
        const nA = nodeOf([w.p[0][0] + t0 * (w.p[1][0] - w.p[0][0]), w.p[0][1] + t0 * (w.p[1][1] - w.p[0][1])]);
        const nB = nodeOf([w.p[0][0] + t1 * (w.p[1][0] - w.p[0][0]), w.p[0][1] + t1 * (w.p[1][1] - w.p[0][1])]);
        const ek = nA < nB ? `${nA}:${nB}` : `${nB}:${nA}`;
        if (nA === nB || seen.has(ek)) continue;
        seen.add(ek);
        const pA = nodes[nA], pB = nodes[nB], sL = d2(pA, pB);
        if (sL < 0.01) continue;
        const du = (pB[0] - pA[0]) / sL, dv = (pB[1] - pA[1]) / sL;
        const seg: Seg = {
          id: sp ? `${w.id}_${k}` : w.id, nA, nB, du, dv, l: sL,
          s0: proj(w.r[0], pA, du, dv), s1: proj(w.r[1], pA, du, dv),
          t: w.t, bY: w.bY, spT: w.spT, ys: [], yMin: 0, yMax: 0,
          ops: [], bH: w.bH, bP: w.bP, bS: w.bS, cH: w.cH, cP: w.cP, cS: w.cS,
          cA: 0, cB: 0, fm, bm, rm, rs: w.rs, hs: false, pl: [], dc: {rc: [], sp: [], hl: []}, sA: [], sB: [],
        };
        segs.push(seg);
        emitted.push({seg, d0: proj(pA, w.p[0], w.du, w.dv), d1: proj(pB, w.p[0], w.du, w.dv)});
      }
      wSegs.push(emitted);
    });
    const tMat = hasNM ? slotOf('trim') : 2;
    for (const s of segs) if (s.rm < 0) s.rm = tMat;

    // 3. Per-node CCW adjacency & corner miter/bevel solves.
    interface HE { si: number; st: boolean; du: number; dv: number; ang: number; hT: number; bY: number; tY: number; l: number; cut: number; }
    const adj: HE[][] = nodes.map(() => []);
    segs.forEach((s, si) => {
      adj[s.nA].push({si, st: true, du: s.du, dv: s.dv, ang: Math.atan2(s.dv, s.du), hT: s.t * 0.5, bY: 0, tY: 0, l: s.l, cut: 0});
      adj[s.nB].push({si, st: false, du: -s.du, dv: -s.dv, ang: Math.atan2(-s.dv, -s.du), hT: s.t * 0.5, bY: 0, tY: 0, l: s.l, cut: 0});
    });
    const nJoins: Array<Array<[Pt2[], number, number]> | null> = nodes.map(() => null);
    const nH: number[][] = nodes.map(() => []);
    let jc = 0;
    nodes.forEach((J, ni) => {
      const inc = adj[ni];
      if (inc.length < 2) return;
      jc++;
      inc.sort((a, b) => a.ang - b.ang);
      const deg = inc.length;
      const js: Array<[Pt2[], number, number]> = [];
      for (let k = 0; k < deg; k++) {
        const a = inc[k], b = inc[(k + 1) % deg];
        const pax = J[0] - a.hT * a.dv, pay = J[1] + a.hT * a.du;
        const pbx = J[0] + b.hT * b.dv, pby = J[1] - b.hT * b.du;
        const [det, s, t] = lineX(pax, pay, a.du, a.dv, pbx, pby, b.du, b.dv);
        if (abs(det) <= 1e-5) { js.push([[], 0, 0]); continue; }
        const cx = pax + s * a.du, cy = pay + s * a.dv, dist = hyp(cx - J[0], cy - J[1]), mD = mLim * Math.max(a.hT, b.hT);
        if (dist <= mD || det > 0) {
          const sS = det > 0 ? Math.min(s, a.l * 0.46) : s, tS = det > 0 ? Math.min(t, b.l * 0.46) : t;
          js.push([det > 0 && (sS < s - 1e-6 || tS < t - 1e-6) ? [[pax + sS * a.du, pay + sS * a.dv], [pbx + tS * b.du, pby + tS * b.dv]] : [[cx, cy]], sS, tS]);
        } else {
          const ux = (cx - J[0]) / dist, uy = (cy - J[1]) / dist, dA = a.du * ux + a.dv * uy, dB = b.du * ux + b.dv * uy;
          const sB = abs(dA) > 1e-5 ? (mD - ((pax - J[0]) * ux + (pay - J[1]) * uy)) / dA : -mD;
          const tB = abs(dB) > 1e-5 ? (mD - ((pbx - J[0]) * ux + (pby - J[1]) * uy)) / dB : -mD;
          js.push([[[pax + sB * a.du, pay + sB * a.dv], [pbx + tB * b.du, pby + tB * b.dv]], sB, tB]);
        }
      }
      for (let k = 0; k < deg; k++) inc[k].cut = clamp(Math.max(0, js[(k + deg - 1) % deg][2], js[k][1]), 0, inc[k].l * 0.44);
      if (deg === 2 && inc[0].cut < 1e-4 && inc[1].cut < 1e-4) inc[0].cut = inc[1].cut = Math.min(0.01, inc[0].l * 0.25, inc[1].l * 0.25);
      for (const he of inc) if (he.st) segs[he.si].cA = he.cut; else segs[he.si].cB = he.cut;
      nJoins[ni] = js;
    });

    // 3b. Route authored openings across emitted sub-segments, clip elevation profiles, resolve openings & portals.
    cw.forEach((w, i) => {
      const list = wSegs[i];
      if (!w.ops.length || !list.length) return;
      if (list.length === 1) { list[0].seg.ops.push(...w.ops); return; }
      const r0 = proj(w.r[0], w.p[0], w.du, w.dv), r1 = proj(w.r[1], w.p[0], w.du, w.dv);
      const rawL = Math.max(0.02, r1 - r0), first = list[0], last = list[list.length - 1];
      const fCS = first.d0 + first.seg.cA, lCE = last.d1 - last.seg.cB;
      for (const it of w.ops) {
        const [op, wid, oi] = it, wc = wcOf(op.wrapCorner), a = op.anchor ?? (wc ? `clear-${wc}` : 'center'), xv = num(op.x, 0);
        if (a === 'fill-clear') {
          for (const ws of list) ws.seg.ops.push(wc && !((wc === 'start' && ws === first) || (wc === 'end' && ws === last)) ? [{...op, wrapCorner: undefined}, wid, oi] : it);
          continue;
        }
        if (op.shape === 'circle' && op.radius != null && num(op.radius, -1) <= 0) {
          warns.push(`Wall "${w.id}" opening at x=${r6(xv)} has invalid radius; skipped`); continue;
        }
        const fl = !!wc || (op.allowFlushEdges ?? (a === 'clear-start' || a === 'clear-end'));
        const wIn = num(op.width ?? op.height, 0.9);
        const ow = op.shape === 'circle'
          ? 2 * clamp(op.radius != null ? num(op.radius, 0.45) : mn(wIn, num(op.height, wIn)) * 0.5, 0.02, mn(rawL, w.maxH) * 0.5)
          : fl ? mx(0.02, num(op.width, 0.9)) : clamp(num(op.width, 0.9), 0.08, rawL);
        const oc = a === 'clear-start' ? fCS + xv + ow * 0.5 : a === 'clear-end' ? lCE - xv - ow * 0.5
          : a === 'start' ? r0 + xv + ow * 0.5 : a === 'end' ? r1 - xv - ow * 0.5 : (r0 + r1) * 0.5 + xv;
        let tgt = wc && a === `clear-${wc}` && xv <= 1e-3
          ? (wc === 'start' ? first : last)
          : list.find((e, idx) => (idx ? oc >= e.d0 : oc >= e.d0 - 1e-4) && (idx === list.length - 1 ? oc <= e.d1 + 1e-4 : oc < e.d1));
        if (!tgt && fl && op.shape !== 'circle') {
          let bOv = 0.02;
          for (const e of list) { const ov = mn(oc + ow * 0.5, e.d1 - e.seg.cB) - mx(oc - ow * 0.5, e.d0 + e.seg.cA); if (ov > bOv) { bOv = ov; tgt = e; } }
        }
        if (!tgt) { warns.push(`Wall "${w.id}" opening at x=${r6(xv)} overlaps junction trim; skipped`); continue; }
        const dropW = (wc === 'start' && tgt !== first) || (wc === 'end' && tgt !== last);
        if (dropW) warns.push(`Wall "${w.id}" wrapCorner="${wc}" does not reach hub`);
        const keep = (a !== 'clear-start' || tgt === first) && (a !== 'clear-end' || tgt === last) && !dropW;
        tgt.seg.ops.push(keep ? it : [{...op, ...(dropW ? {wrapCorner: undefined} : {}), ...(a === 'clear-start' && tgt !== first ? {anchor: 'start' as const, x: fCS + xv - r0} : a === 'clear-end' && tgt !== last ? {anchor: 'end' as const, x: r1 - lCE + xv} : {}), allowFlushEdges: fl}, wid, oi]);
      }
    });
    for (let si = 0; si < segs.length; si++) {
      const s = segs[si], x0 = s.cA, x1 = s.l - s.cB, sp = x1 - x0;
      const ys = s.ys = clipSpans(s.spT, s.s0, s.s1, sp > 1e-4 ? x0 : 0, sp > 1e-4 ? x1 : s.l);
      const bA = ys[0][2], tA = ys[0][4], bB = ys[ys.length - 1][3], tB = ys[ys.length - 1][5];
      s.yMin = mn(...ys.flatMap((q) => [q[2], q[3]])); s.yMax = mx(...ys.flatMap((q) => [q[4], q[5]]));
      for (const he of adj[s.nA]) if (he.si === si && he.st) { he.bY = bA; he.tY = tA; }
      for (const he of adj[s.nB]) if (he.si === si && !he.st) { he.bY = bB; he.tY = tB; }
      if (sp <= 1e-4) { warns.push(`Wall "${s.id}" collapsed after junction trim`); continue; }
      const dY = s.yMax - s.yMin, sl = ys.length > 1 || abs(bB - bA) > 1e-5 || abs(tB - tA) > 1e-5;
      s.pl = resolveWallOps(s.ops, s.s0, s.s1, x0, x1, dY, mn(0.04, sp * 0.08, dY * 0.05), true, warns, s.id, s.bY, (a, b) => spanBounds(ys, a, b), sl);
      s.hs = s.rs !== undefined && s.rs * s.t > 2e-5 && (1 - s.rs) * s.t > 2e-5 && s.pl.length > 0;
      s.dc = decompOps(s.pl, x0, x1, s.yMin, s.yMax);
      s.sA = solidIv(s.dc.rc, x0, true, bA, tA);
      s.sB = solidIv(s.dc.rc, x1, false, bB, tB);
      for (const op of s.pl) if ((op.wc === 'start' && adj[s.nA].length < 2) || (op.wc === 'end' && adj[s.nB].length < 2)) {
        warns.push(`Wall "${s.id}" wrapCorner="${op.wc}" on degree-1 free end`); op.wc = undefined;
      }
    }

    // 3c. Validate & intersect wrapCorner bands at degree-2 non-collinear L-hubs, then emit metadata.
    const hubOpen: Pt2[][] = nodes.map(() => []);
    const usedK = new Set<string>();
    nodes.forEach((J, ni) => {
      const inc = adj[ni], deg = inc.length;
      if (deg < 2) return;
      const wr = inc.map((he) => segs[he.si].pl.filter((p) => p.wc === (he.st ? 'start' : 'end')));
      if (!wr.some((a) => a.length)) return;
      const cPt: Pt2 = [r6(J[0]), r6(-J[1])];
      const hw = (m: string) => warns.push(`Hub (${cPt[0]},${cPt[1]}) wrapCorner ${m}`);
      const fail = (m: string) => { hw(m); for (const a of wr) for (const p of a) p.wc = undefined; };
      if (deg !== 2) return fail(`degree ${deg} != 2`);
      if (abs(inc[0].du * inc[1].dv - inc[0].dv * inc[1].du) <= 1e-2) return fail('collinear junction');
      if (!wr[0].length || !wr[1].length) return fail(`only one leg ("${segs[(wr[0].length ? inc[0] : inc[1]).si].id}")`);
      const mSet = new Set<POp>(), rawB: Pt2[] = [];
      for (const a of wr[0]) for (const b of wr[1]) {
        const lo = mx(a.y0, b.y0), hi = mn(a.y1, b.y1);
        if (hi - lo < 0.02 - 1e-5) continue;
        if (abs(a.y0 - b.y0) > 1e-3 || abs(a.y1 - b.y1) > 1e-3) hw(`mismatch [${r6(a.y0)},${r6(a.y1)}] vs [${r6(b.y0)},${r6(b.y1)}] -> [${r6(lo)},${r6(hi)}]`);
        rawB.push([lo, hi]); mSet.add(a); mSet.add(b); a.cHub = b.cHub = cPt;
      }
      for (const p of [...wr[0], ...wr[1]]) if (!mSet.has(p)) { hw(`no overlap >= 0.02m for [${r6(p.y0)},${r6(p.y1)}]`); p.wc = undefined; }
      const mgB: Pt2[] = [];
      for (const [lo, hi] of rawB.sort((a, b) => a[0] - b[0])) {
        const lt = mgB[mgB.length - 1]; if (lt && lo <= lt[1] + 1e-5) lt[1] = mx(lt[1], hi); else mgB.push([lo, hi]);
      }
      hubOpen[ni] = mgB;
      const bu = -(inc[0].du + inc[1].du), bv = -(inc[0].dv + inc[1].dv), bl = hyp(bu, bv) || 1;
      const bn: [number, number, number] = [r6(bu / bl), 0, r6(-bv / bl)];
      mgB.forEach(([lo, hi], bi) => {
        const hk = bi ? `corner_${ni}_${bi}` : `corner_${ni}`;
        usedK.add(hk);
        frames[`${hk}_sill`] = {position: [cPt[0], r6(ly + lo), cPt[1]], normal: bn, up: [0, 1, 0]};
        frames[`${hk}_center`] = {position: [cPt[0], r6(ly + (lo + hi) * 0.5), cPt[1]], normal: bn, up: [0, 1, 0]};
      });
    });
    let oc = 0;
    for (const s of segs) {
      const pA = nodes[s.nA], rY = Math.atan2(s.dv, s.du);
      for (const op of s.pl) {
        addOpMeta(frames, openings, usedK, op, pA[0] + op.cx * s.du, ly + op.y0, -(pA[1] + op.cx * s.dv), s.dv, s.du, rY, s.t, op.id ?? `${op.wid}_opening_${op.oi}`);
        oc++;
      }
    }

    const body: RawBufs[] = [], trim: RawBufs[] = [];
    const lMat = (he: HE) => (he.st ? segs[he.si].bm : segs[he.si].fm);
    const rMat = (he: HE) => (he.st ? segs[he.si].fm : segs[he.si].bm);
    const hubQ = (a: Pt2, b: Pt2, y0: number, y1: number, m: number, u0 = 0): RawBufs => {
      const du = b[0] - a[0], dv = b[1] - a[1], el = hyp(du, dv);
      if (el <= 1e-7 || y1 <= y0 + 1e-7) return {pos: [], nrm: [], uv: [], idx: []};
      const nx = dv / el, nz = du / el;
      return tagRaw({pos: [a[0], y0, -a[1], b[0], y0, -b[1], b[0], y1, -b[1], a[0], y1, -a[1]], nrm: [nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz], uv: [u0, y0, u0 + el, y0, u0 + el, y1, u0, y1], idx: [0, 1, 2, 0, 2, 3]}, m);
    };

    // 4a. Assemble junction hubs & wire oriented face chains for continuous world-meter UVs.
    interface HE2 { a: Pt2; b: Pt2; el: number; pk?: number; m: number; u0: number; tm?: [number, number, number, number, number, number]; }
    interface HRec { ni: number; poly: Pt2[]; hE: HE2[]; hs: number[]; solBi: Uint8Array; solIvs: Pt2[]; pSol: Uint8Array[]; pSpan: Pt2[]; cMat: number; }
    const hubs: HRec[] = [], nF = segs.length * 2;
    const nextF = new Int32Array(nF).fill(-1), prevF = new Int32Array(nF).fill(-1), linkE: Array<HE2[] | undefined> = new Array(nF);
    const onS = (sd: string, h: number, w: string) => h > 1e-4 && (sd === 'both' || sd === w);
    nodes.forEach((J, ni) => {
      const inc = adj[ni], js = nJoins[ni];
      if (!js || inc.length < 2) return;
      const deg = inc.length, poly: Pt2[] = [], hE: HE2[] = [], secE: HE2[][] = [];
      const pv = (p: Pt2): Pt2 => (!poly.length || d2(p, poly[poly.length - 1]) > 1e-6 ? (poly.push([p[0], p[1]]), poly[poly.length - 1]) : poly[poly.length - 1]);
      const pR: Pt2[] = inc.map((he) => [J[0] + he.cut * he.du + he.hT * he.dv, J[1] + he.cut * he.dv - he.hT * he.du]);
      const pL: Pt2[] = inc.map((he) => [J[0] + he.cut * he.du - he.hT * he.dv, J[1] + he.cut * he.dv + he.hT * he.du]);
      for (let k = 0; k < deg; k++) {
        const he = inc[k], nHe = inc[(k + 1) % deg], sg = segs[he.si], nSg = segs[nHe.si];
        const Rk = pv(pR[k]), fr = sg.hs ? (he.st ? sg.rs! : 1 - sg.rs!) : 0;
        const Mk = sg.hs ? pv([lr(pR[k][0], pL[k][0], fr), lr(pR[k][1], pL[k][1], fr)]) : null, Lk = pv(pL[k]);
        if (Mk) hE.push({a: Rk, b: Mk, el: 0, pk: k, m: rMat(he), u0: 0}, {a: Mk, b: Lk, el: 0, pk: k, m: lMat(he), u0: sg.t * fr});
        else hE.push({a: Rk, b: Lk, el: 0, pk: k, m: sg.rm, u0: 0});
        const ch: Pt2[] = [Lk];
        for (const jp of js[k][0]) if (d2(jp, ch[ch.length - 1]) > 1e-5) ch.push(pv(jp));
        const Rn = pR[(k + 1) % deg];
        if (d2(Rn, ch[ch.length - 1]) > 1e-5) ch.push(Rn);
        const wA = he.st ? 'back' : 'front', wB = nHe.st ? 'front' : 'back', mA = lMat(he), mB = rMat(nHe);
        const bA = onS(sg.bS, sg.bH, wA), bB = onS(nSg.bS, nSg.bH, wB), cA = onS(sg.cS, sg.cH, wA), cB = onS(nSg.cS, nSg.cH, wB);
        const sList: HE2[] = [];
        for (let ci = 0; ci < ch.length - 1; ci++) {
          const ca = ch[ci], cb = ch[ci + 1], el = d2(ca, cb);
          if (el <= 1e-6) continue;
          const eu = (cb[0] - ca[0]) / el, ev = (cb[1] - ca[1]) / el, dA = abs(eu * he.du + ev * he.dv), dB = abs(eu * nHe.du + ev * nHe.dv);
          const em = !hasNM ? 0 : mA === mB ? mA : dA > 0.99 && dA >= dB ? mA : dB > 0.99 ? mB : tMat;
          const mkT = (onA: boolean, hA: number, pA0: number, yA: number, onB: boolean, hB: number, pB0: number, yB: number): [number, number, number] => {
            const u = onA && (!onB || dA >= dB);
            return [abs(yA - yB) <= 1e-4 ? mx(onA ? hA : 0, onB ? hB : 0) : u ? hA : onB ? hB : 0, u ? pA0 : pB0, u ? yA : yB];
          };
          const ed: HE2 = {a: ca, b: cb, el, m: em, u0: 0, tm: [...mkT(bA, sg.bH, sg.bP, he.bY, bB, nSg.bH, nSg.bP, nHe.bY), ...mkT(cA, sg.cH, sg.cP, he.tY, cB, nSg.cH, nSg.cP, nHe.tY)]};
          hE.push(ed); sList.push(ed);
        }
        secE.push(sList);
      }
      if (poly.length > 1 && d2(poly[0], poly[poly.length - 1]) <= 1e-6) poly.pop();
      if (poly.length < 3 || signedArea2D(poly) <= 1e-8) return;
      const minY = mn(...inc.map((e) => e.bY)), maxY = mx(...inc.map((e) => e.tY));
      const hs = nH[ni] = uqS([minY, maxY, ...inc.flatMap((e) => [e.bY, e.tY, ...(e.st ? segs[e.si].sA : segs[e.si].sB).flat()]), ...hubOpen[ni].flat()], 1e-5, minY, maxY);
      const nb = hs.length - 1;
      const pSol = inc.map((he) => {
        const b = new Uint8Array(nb);
        for (const [y0, y1] of he.st ? segs[he.si].sA : segs[he.si].sB) {
          for (let j = snY(hs, y0), j1 = snY(hs, y1); j < j1; j++) b[j] = 1;
        }
        return b;
      });
      const pSpan: Pt2[] = inc.map((he) => [snY(hs, he.bY), snY(hs, he.tY)]);
      const solBi = new Uint8Array(nb).fill(1);
      for (const [lo, hi] of hubOpen[ni]) {
        for (let j = snY(hs, lo), j1 = snY(hs, hi); j < j1; j++) if (pSol.every((b) => !b[j])) solBi[j] = 0;
      }
      const solIvs: Pt2[] = [];
      for (let j = 0; j < nb;) {
        if (!solBi[j]) { j++; continue; }
        let j1 = j + 1; while (j1 < nb && solBi[j1]) j1++;
        solIvs.push([j, j1]); j = j1;
      }
      hubs.push({ni, poly, hE, hs, solBi, solIvs, pSol, pSpan, cMat: deg === 2 && segs[inc[0].si].rm === segs[inc[1].si].rm ? segs[inc[0].si].rm : tMat});
      for (let k = 0; k < deg; k++) {
        const he = inc[k], nHe = inc[(k + 1) % deg], fi = he.si * 2 + (he.st ? 1 : 0), fo = nHe.si * 2 + (nHe.st ? 0 : 1);
        nextF[fi] = fo; prevF[fo] = fi; linkE[fi] = secE[k];
      }
    });

    // 4b. Walk oriented face chains for deterministic continuous world-meter UVs.
    const faceU0 = new Float64Array(nF), fVis = new Uint8Array(nF);
    const fLen = (fi: number) => { const s = segs[fi >> 1]; return mx(0, s.l - s.cA - s.cB); };
    const fOrd = Array.from({length: nF}, (_, i) => i).sort((a, b) => (a & 1 ? segs[a >> 1].nB : segs[a >> 1].nA) - (b & 1 ? segs[b >> 1].nB : segs[b >> 1].nA) || a - b);
    const walkU = (st: number) => {
      for (let cur = st, u = 0; cur >= 0 && !fVis[cur]; cur = nextF[cur]) {
        fVis[cur] = 1; faceU0[cur] = u; u += fLen(cur);
        for (const e of linkE[cur] ?? []) { e.u0 = u; u += e.el; }
      }
    };
    for (const pass of [0, 1]) for (const fi of fOrd) if (!fVis[fi] && (pass || prevF[fi] < 0)) walkU(fi);

    // 4c. Emit hub solid-band caps (snapped to hs), vertical quads (continuous step UVs), and solid-backed trim.
    for (const hb of hubs) {
      if (!hb.solIvs.length) continue;
      const inc = adj[hb.ni], deg = inc.length, nb = hb.hs.length - 1;
      const {verts: cV, tris: cT} = triangulatePolygonWithHoles(hb.poly, []);
      for (const [i0, i1] of hb.solIvs) {
        for (const up of [true, false]) {
          const yi = up ? i1 : i0, yL = hb.hs[yi], capM = (up ? yi < nb : yi > 0) ? hb.cMat : tMat;
          const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
          for (const [u, v] of cV) { pos.push(u, ly + yL, -v); nrm.push(0, up ? 1 : -1, 0); uv.push(u, v); }
          for (let i = 0; i + 2 < cT.length; i += 3) idx.push(cT[i], cT[i + (up ? 1 : 2)], cT[i + (up ? 2 : 1)]);
          body.push(tagRaw({pos, nrm, uv, idx}, capM));
        }
      }
      for (const e of hb.hE) {
        for (let bi = 0; bi < nb; bi++) {
          if (!hb.solBi[bi]) continue;
          let qm = e.m, qu0 = e.u0;
          if (e.pk !== undefined) {
            if (hb.pSol[e.pk][bi]) continue;
            const [sLo, sHi] = hb.pSpan[e.pk];
            if (bi >= sHi || bi < sLo) {
              const pK = (e.pk + deg - 1) % deg, nK = (e.pk + 1) % deg, he = inc[e.pk], pH = inc[pK], nHe = inc[nK];
              const pO = hb.pSpan[pK][1] > bi && hb.pSpan[pK][0] <= bi, nO = hb.pSpan[nK][1] > bi && hb.pSpan[nK][0] <= bi;
              qm = !hasNM ? 0 : pO && nO ? (lMat(pH) === rMat(nHe) ? lMat(pH) : tMat) : pO ? lMat(pH) : nO ? rMat(nHe) : tMat;
              const fiP = pH.si * 2 + (pH.st ? 1 : 0), fiK = he.si * 2 + (he.st ? 1 : 0);
              const lP = linkE[fiP], lN = linkE[fiK], pu = -he.dv, pv = he.du;
              const eP = lP?.length ? lP[lP.length - 1] : undefined, eN = lN?.length ? lN[0] : undefined;
              const pDot = eP ? (pu * (eP.b[0] - eP.a[0]) + pv * (eP.b[1] - eP.a[1])) / eP.el : -(pu * pH.du + pv * pH.dv);
              const nDot = eN ? (pu * (eN.b[0] - eN.a[0]) + pv * (eN.b[1] - eN.a[1])) / eN.el : pu * nHe.du + pv * nHe.dv;
              const uAtR = eP ? eP.u0 + eP.el : faceU0[fiP] + fLen(fiP);
              const uAtL = eN ? eN.u0 : nextF[fiK] >= 0 ? faceU0[nextF[fiK]] : 0;
              qu0 = (pO && (!nO || pDot >= nDot) ? uAtR : nO ? uAtL - segs[he.si].t : 0) + e.u0;
            }
          }
          body.push(hubQ(e.a, e.b, ly + hb.hs[bi], ly + hb.hs[bi + 1], qm, qu0));
        }
        if (e.tm && e.el > 0.01) {
          const [bH, bP, bB, cH, cP, cT0] = e.tm, mx0 = (e.a[0] + e.b[0]) * 0.5, mz = -(e.a[1] + e.b[1]) * 0.5;
          const aY = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]), nx = (e.b[1] - e.a[1]) / e.el, nz = (e.b[0] - e.a[0]) / e.el;
          for (const [th, tp, y0] of [[bH, bP, bB], [cH, cP, cT0 - cH]]) {
            if (th > 1e-4 && hb.solIvs.some(([i0, i1]) => y0 >= hb.hs[i0] - 1e-4 && y0 + th <= hb.hs[i1] + 1e-4)) {
              trim.push(tagRaw(xformRaw(buildBox(0, 0, 0, mx(0.004, e.el - 4e-4), th, tp), mx0 + nx * (tp * 0.5 + 2e-4), ly + y0 + th * 0.5, mz + nz * (tp * 0.5 + 2e-4), aY), tMat));
            }
          }
        }
      }
    }

    // 5. Emit trimmed wall segments (sloped profiles + continuous world-meter UVs) & flat/sloped trim.
    const eq3 = (a: number, b: number, c: number, v: number) => abs(a - v) < 1e-5 && abs(b - v) < 1e-5 && abs(c - v) < 1e-5;
    for (let si = 0; si < segs.length; si++) {
      const s = segs[si], oA = nH[s.nA].length > 0, oB = nH[s.nB].length > 0, x0 = s.cA, x1 = s.l - s.cB;
      if (x1 - x0 <= 1e-4) continue;
      const hT = s.t * 0.5, zS = s.hs ? hT * (1 - 2 * s.rs!) : undefined;
      const rw = buildWallElev(x0, x1, s.yMin, s.yMax, -hT, hT, s.dc, oA ? nH[s.nA] : undefined, oB ? nH[s.nB] : undefined, zS, s.ys);
      const pA = nodes[s.nA], rp = rw.pos, byM = new Map<number, RawBufs>(), uF = faceU0[si * 2], uB = faceU0[si * 2 + 1];
      const onY = (lx: number, ly0: number, top: boolean) => s.ys.some((p) => lx >= p[0] - 1e-4 && lx <= p[1] + 1e-4 && abs(ly0 - spY(p, lx, top)) < 1e-4);
      const toW = (b: RawBufs) => {
        for (let i = 0; i < b.pos.length; i += 3) {
          const lx = b.pos[i], lz = b.pos[i + 2], nx = b.nrm[i], nz = b.nrm[i + 2];
          b.pos[i] = pA[0] + lx * s.du + lz * s.dv; b.pos[i + 1] += ly; b.pos[i + 2] = -(pA[1] + lx * s.dv - lz * s.du);
          b.nrm[i] = nx * s.du + nz * s.dv; b.nrm[i + 2] = -(nx * s.dv - nz * s.du);
        }
      };
      for (let ti = 0; ti + 2 < rw.idx.length; ti += 3) {
        const vs = [rw.idx[ti], rw.idx[ti + 1], rw.idx[ti + 2]], [i0, i1, i2] = vs;
        const aS = eq3(rp[i0 * 3], rp[i1 * 3], rp[i2 * 3], x0), aE = eq3(rp[i0 * 3], rp[i1 * 3], rp[i2 * 3], x1);
        if ((oA && aS) || (oB && aE)) continue;
        const z0 = rp[i0 * 3 + 2], z1 = rp[i1 * 3 + 2], z2 = rp[i2 * 3 + 2], ny0 = rw.nrm[i0 * 3 + 1], nz0 = rw.nrm[i0 * 3 + 2];
        const ym = (rp[i0 * 3 + 1] + rp[i1 * 3 + 1] + rp[i2 * 3 + 1]) / 3;
        const isF = nz0 > 0.99 && eq3(z0, z1, z2, hT), isB = nz0 < -0.99 && eq3(z0, z1, z2, -hT);
        const isStep = s.ys.length > 1 && abs(ny0) < 1e-4 && s.ys.some((p, k) => k + 1 < s.ys.length && eq3(rp[i0 * 3], rp[i1 * 3], rp[i2 * 3], p[1]) && ((ym > mn(p[5], s.ys[k + 1][4]) && ym < mx(p[5], s.ys[k + 1][4])) || (ym > mn(p[3], s.ys[k + 1][2]) && ym < mx(p[3], s.ys[k + 1][2]))));
        const isCap = aS || aE || isStep || (abs(ny0) > 1e-4 && vs.every((v) => onY(rp[v * 3], rp[v * 3 + 1], ny0 > 0)));
        const m = isF ? s.fm : isB ? s.bm : isCap ? tMat : zS !== undefined ? ((z0 + z1 + z2) / 3 > zS ? s.fm : s.bm) : s.rm;
        let d = byM.get(m); if (!d) { d = tagRaw({pos: [], nrm: [], uv: [], idx: []}, m); byM.set(m, d); }
        const bs = (d.pos.length / 3) | 0;
        for (const v of vs) {
          d.pos.push(rp[v * 3], rp[v * 3 + 1], rp[v * 3 + 2]);
          d.nrm.push(rw.nrm[v * 3], rw.nrm[v * 3 + 1], rw.nrm[v * 3 + 2]);
          d.uv.push(isF ? uF + (rp[v * 3] - x0) : isB ? uB + (x1 - rp[v * 3]) : rw.uv[v * 2], isF || isB ? ly + rp[v * 3 + 1] : rw.uv[v * 2 + 1]);
        }
        d.idx.push(bs, bs + 1, bs + 2);
      }
      for (const b of byM.values()) { toW(b); body.push(b); }
      for (const p of s.ys) {
        if (s.bH > 1e-4) emitWallTrim(trim, s.pl, p[0], p[1], p[2], p[2] + s.bH, s.bP, s.bS, hT, (q) => q.x1 > p[0] + 1e-6 && q.x0 < p[1] - 1e-6 && q.y0 <= spanBounds([p], q.x0, q.x1)[1] + mx(0.02, s.bH - 1e-4), 0, mx(0.001, s.bP * 0.05), 2e-4, toW, tMat, p[3]);
        if (s.cH > 1e-4) emitWallTrim(trim, s.pl, p[0], p[1], p[4] - s.cH, p[4], s.cP, s.cS, hT, (q) => q.x1 > p[0] + 1e-6 && q.x0 < p[1] - 1e-6 && q.y1 >= spanBounds([p], q.x0, q.x1)[2] - s.cH - 0.006, 0, mx(0.001, s.cP * 0.05), 2e-4, toW, tMat, p[5] - s.cH);
      }
    }

    const {buf, groups} = mergeGrouped([...body, ...trim]);
    return {merged: buf, groups, warns, wc: segs.length, jc, oc, frames, openings, slots: hasNM ? slots : hasRS ? ['front', 'back', 'trim'] : undefined};
  }

  class WallNetworkGeometry extends BufferGeometry {
    constructor(options: WallNetworkOptions = {walls: []}) {
      super();
      vOpt('WallNetworkGeometry', options, 'walls defaultHeight defaultThickness baseboardHeight baseboardProjection baseboardSide corniceHeight corniceProjection corniceSide snapTolerance miterLimit levelY', {baseboardSide: 'both front back', corniceSide: 'both front back'}, this);
      const r = buildWallNetworkData(options, this);
      applyBuffers(this, r.merged, 'WallNetworkGeometry', {wallCount: r.wc, junctionCount: r.jc, openingCount: r.oc, levelY: num(options?.levelY, 0)}, r.groups);
      this.userData.frames = r.frames;
      this.userData.openings = r.openings;
      if (r.slots) this.userData.materialSlots = r.slots;
      if (r.warns.length) this.userData.warnings = r.warns;
    }
  }

  /**
   * Builds a `THREE.Group` containing a mitered, T/X-resolved `WallNetworkGeometry`.
   * Accepts a single `THREE.Material`, a positional `THREE.Material[]`, or a named
   * `Record<string, THREE.Material>` mapped via `userData.materialSlots`.
   */
  // tslint:disable-next-line:no-any
  function buildWallNetwork(options: WallNetworkOptions, materials?: any): any {
    const geom = new WallNetworkGeometry(options);
    let mat = materials;
    const sl: string[] = geom.userData.materialSlots ?? ['front', 'back', 'trim'];
    if (Array.isArray(mat)) {
      if (mat.length > 0 && mat.length < sl.length) mat = sl.map((_, i) => mat[i] ?? mat[0]);
    } else if (mat && typeof mat === 'object' && mat.isMaterial !== true && (typeof mat.type !== 'string' || sl.includes('type'))) {
      const toM = (v: unknown) => makeArchMat(v, 0xe7e5e4, 0.75, 0);
      const has = (k: string) => Object.prototype.hasOwnProperty.call(mat, k);
      const isMap = typeof mat.getHex !== 'function' && (sl.some(has) || has('default') || !Object.keys(mat).length);
      if (isMap) {
        const fb = toM(mat.default ?? mat.front ?? Object.values(mat).find((v) => v != null));
        mat = sl.map((s) => (has(s) && mat[s] != null ? toM(mat[s]) : fb));
      } else {
        mat = toM(mat);
      }
    }
    const mesh = threeNs.Mesh ? new threeNs.Mesh(geom, mat) : {geometry: geom};
    mesh.name = 'WallNetwork';
    if (!threeNs.Group) return mesh;
    const g = new threeNs.Group();
    g.name = 'WallNetworkGroup';
    g.add(mesh);
    g.userData = g.userData || {};
    for (const k of ['frames', 'openings', 'materialSlots', 'warnings']) {
      if (geom.userData[k]) g.userData[k] = geom.userData[k];
    }
    return g;
  }

  interface ResolvedCeilingCove {
    x: number;
    z: number;
    w: number;
    d: number;
    h: number;
    rotY: number;
    style: CeilingCoveStyle;
    sw: number;
    lift: number;
    liftSet: boolean;
    led: boolean;
    lighting?: Record<string, unknown> | false;
  }

  const rectUV = (rw: number, rd: number, ccw: boolean, cx = 0, cv = 0): Pt2[] => {
    const hw = rw * 0.5;
    const hd = rd * 0.5;
    return ccw
      ? [[cx - hw, cv - hd], [cx + hw, cv - hd], [cx + hw, cv + hd], [cx - hw, cv + hd]]
      : [[cx - hw, cv - hd], [cx - hw, cv + hd], [cx + hw, cv + hd], [cx + hw, cv - hd]];
  };

  const reqNum = (v: unknown, fb: number | undefined, fail: (m: string) => never, k: string, z = false): number => {
    if (v === undefined && fb !== undefined) return fb;
    if (typeof v !== 'number' || !Number.isFinite(v) || (z ? v < 0 : v <= 0)) {
      fail(`${k} must be ${z ? '>= 0' : '> 0'}`);
    }
    return v;
  };
  const normLight = (v: unknown): Record<string, unknown> | false | undefined =>
    v === false ? false : v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;

  function resolveCoveSpec(raw: CeilingCoveCutoutSpec, idx: number, caller: string): ResolvedCeilingCove {
    const fail = (m: string): never => {
      throw new RangeError(`${caller}: cove[${idx}] ${m}`);
    };
    if (!raw || typeof raw !== 'object') fail('invalid spec');
    const w = reqNum(raw.width, undefined, fail, 'width/depth');
    const d = reqNum(raw.depth, undefined, fail, 'width/depth');
    const rs = raw.style ?? raw.profile;
    const style: CeilingCoveStyle =
      rs === 'shelf' || rs === 'recessed-led' || rs === 'slot'
        ? rs
        : raw.shelfWidth != null || raw.shelfLift != null
          ? 'shelf'
          : 'slot';
    const defH = style === 'shelf' ? 0.15 : style === 'recessed-led' ? 0.035 : 0.12;
    const rawH = raw.recessDepth !== undefined ? raw.recessDepth : raw.recess;
    const h = reqNum(rawH, defH, fail, 'recessDepth');
    const liftSet = raw.shelfLift !== undefined;
    const lift = reqNum(raw.shelfLift, style === 'shelf' ? 0.015 : 0, fail, 'shelfLift', true);
    const sw = reqNum(raw.shelfWidth, style === 'shelf' ? 0.08 : 0, fail, 'shelfWidth', true);
    return {
      x: num(raw.x, 0),
      z: num(raw.z, 0),
      w: clamp(w, 0.02, 50),
      d: clamp(d, 0.02, 50),
      h,
      rotY: num(raw.rotationY, 0),
      style,
      sw,
      lift,
      liftSet,
      led: raw.ledStrip !== false,
      lighting: normLight(raw.lighting),
    };
  }

  function coveRectToUV(c: ResolvedCeilingCove): Pt2[] {
    const cs = Math.cos(c.rotY);
    const sn = Math.sin(c.rotY);
    return sanitizeLoop(
      rectUV(c.w, c.d, true).map(([lx, lz]): Pt2 => [
        c.x + lx * cs + lz * sn,
        -(c.z - lx * sn + lz * cs),
      ]),
      false,
    );
  }

  const ptSegDistSq2D = (p: Pt2, u: Pt2, v: Pt2): number => {
    const dx = v[0] - u[0];
    const dy = v[1] - u[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-12 ? clamp(((p[0] - u[0]) * dx + (p[1] - u[1]) * dy) / l2, 0, 1) : 0;
    return (u[0] + t * dx - p[0]) ** 2 + (u[1] + t * dy - p[1]) ** 2;
  };

  function loopSelfIntersects(pts: readonly Pt2[]): string | null {
    const m = pts.length;
    for (let i = 0; i < m; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % m];
      for (let j = i + 2; j < m; j++) {
        if (i === 0 && j === m - 1) continue;
        if (segsProperlyCross(a, b, pts[j], pts[(j + 1) % m])) return 'self-intersecting polygon';
      }
      for (let k = 0; k < m; k++) {
        if (k !== i && k !== (i + 1) % m && ptSegDistSq2D(pts[k], a, b) <= 1e-10) {
          return 'self-intersecting pinched edge';
        }
      }
    }
    return null;
  }

  function cleanPolyXZToUV(
    raw: ReadonlyArray<readonly [number, number]>,
    wantCCW: boolean,
    label: string,
  ): Pt2[] {
    if (!Array.isArray(raw) || raw.length < 3) throw new RangeError(`${label}: need >= 3 points`);
    const rawUV: Pt2[] = raw.map((p, i) => {
      const x = Number(p?.[0]);
      const z = Number(p?.[1]);
      if (!p || p.length < 2 || !Number.isFinite(x) || !Number.isFinite(z)) {
        throw new RangeError(`${label}: invalid vertex ${i}`);
      }
      return [x, -z];
    });
    const dedup = sanitizeLoop(rawUV, wantCCW);
    const dn = dedup.length;
    for (let i = 0; i < dn; i++) {
      for (let j = i + 1; j < dn; j++) {
        if (samePt2(dedup[i], dedup[j])) throw new RangeError(`${label}: self-intersecting pinched vertex`);
      }
    }
    const pts: Pt2[] = [];
    for (let i = 0; i < dn; i++) {
      const a = dedup[(i + dn - 1) % dn];
      const b = dedup[i];
      const c = dedup[(i + 1) % dn];
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const bcx = c[0] - b[0];
      const bcy = c[1] - b[1];
      if (Math.abs(abx * bcy - aby * bcx) <= 1e-9 * Math.hypot(abx, aby) * Math.hypot(bcx, bcy)) {
        if (abx * bcx + aby * bcy < 0) throw new RangeError(`${label}: self-intersecting backtrack`);
        continue;
      }
      pts.push(b);
    }
    if (pts.length < 3) throw new RangeError(`${label}: degenerate polygon`);
    const bad = loopSelfIntersects(pts);
    if (bad) throw new RangeError(`${label}: ${bad}`);
    if (Math.abs(signedArea2D(pts)) < 1e-6) throw new RangeError(`${label}: degenerate polygon`);
    return sanitizeLoop(pts, wantCCW);
  }

  function ptInLoop2D(p: Pt2, loop: readonly Pt2[]): boolean {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const [xi, yi] = loop[i];
      const [xj, yj] = loop[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function loopsTouchOrCross(a: readonly Pt2[], b: readonly Pt2[]): boolean {
    const na = a.length;
    const nb = b.length;
    for (let i = 0; i < na; i++) {
      const p = a[i];
      const q = a[(i + 1) % na];
      for (let j = 0; j < nb; j++) {
        const r = b[j];
        const s = b[(j + 1) % nb];
        if (ptSegDistSq2D(p, r, s) <= 1e-10 || ptSegDistSq2D(r, p, q) <= 1e-10 || segsProperlyCross(p, q, r, s)) return true;
      }
    }
    return false;
  }

  const loopStrictlyInside = (inner: readonly Pt2[], outer: readonly Pt2[]) =>
    !loopsTouchOrCross(inner, outer) &&
    inner.every((p) => ptInLoop2D(p, outer)) &&
    !outer.some((p) => ptInLoop2D(p, inner));

  const loopsOverlap2D = (a: readonly Pt2[], b: readonly Pt2[]) =>
    loopsTouchOrCross(a, b) || ptInLoop2D(a[0], b) || ptInLoop2D(b[0], a);

  // [insetX, insetZ, h, isBev, bevelWidth, tiers, tierInset, led, sw, swSet, lift, liftSet, lighting]
  type ResolvedCeilingTray = [
    number, number, number, boolean, number | undefined, 1 | 2, number,
    boolean, number, boolean, number, boolean, Record<string, unknown> | false | undefined,
  ];

  function resolveTraySpec(raw: boolean | CeilingTraySpec, caller: string): ResolvedCeilingTray {
    const fail = (m: string): never => {
      throw new RangeError(`${caller}: tray ${m}`);
    };
    const s: CeilingTraySpec =
      raw === true ? {} : raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : fail('invalid spec');
    let ix: number;
    let iz: number;
    if (Array.isArray(s.inset)) {
      if (
        s.inset.length !== 2 ||
        typeof s.inset[0] !== 'number' ||
        typeof s.inset[1] !== 'number' ||
        !Number.isFinite(s.inset[0]) ||
        !Number.isFinite(s.inset[1]) ||
        s.inset[0] <= 0 ||
        s.inset[1] <= 0
      ) {
        fail('inset [insetX, insetZ] must be positive finite numbers');
      }
      ix = s.inset[0];
      iz = s.inset[1];
    } else {
      ix = iz = reqNum(s.inset, 0.55, fail, 'inset');
    }
    const rawH = s.recessDepth !== undefined ? s.recessDepth : s.recess;
    const h = reqNum(rawH, 0.25, fail, 'recessDepth');
    const bev = (s.profile ?? s.style) === 'beveled';
    const bw = s.bevelWidth !== undefined ? reqNum(s.bevelWidth, undefined, fail, 'bevelWidth') : undefined;
    if (s.tiers !== undefined && s.tiers !== 1 && s.tiers !== 2) fail('tiers must be 1 or 2');
    const tiers: 1 | 2 = s.tiers === 2 ? 2 : 1;
    const ti = reqNum(s.tierInset, 0.35, fail, 'tierInset');
    const swSet = s.shelfWidth !== undefined;
    const sw = reqNum(s.shelfWidth, 0.08, fail, 'shelfWidth', true);
    const liftSet = s.shelfLift !== undefined;
    const lift = reqNum(s.shelfLift, 0.015, fail, 'shelfLift', true);
    return [ix, iz, h, bev, bw, tiers, ti, s.ledStrip !== false, sw, swSet, lift, liftSet, normLight(s.lighting)];
  }

  const slabOuterUV = (o: SlabOptions, label: string): Pt2[] =>
    o.polygon != null
      ? cleanPolyXZToUV(o.polygon, true, label)
      : rectUV(clamp(num(o.width, 6), 0.2, 200), clamp(num(o.depth ?? o.length, 6), 0.2, 200), true);

  function tryOffsetLoopInward(outer: readonly Pt2[], dx: number, dz = dx, minEdge = 0.02): Pt2[] | null {
    const n = outer.length;
    if (n < 3 || dx <= 0 || dz <= 0) return null;
    const ed: Array<[number, number, number, number, number, number]> = [];
    for (let i = 0; i < n; i++) {
      const a = outer[i], b = outer[(i + 1) % n], ux = b[0] - a[0], uy = b[1] - a[1], l = hyp(ux, uy);
      if (l <= 1e-9) return null;
      const inX = -uy / l, inY = ux / l;
      ed.push([inX, inY, dx === dz ? dx : hyp(inX * dx, inY * dz), ux, uy, l]);
    }
    const res: Pt2[] = [];
    for (let i = 0; i < n; i++) {
      const [n1x, n1y, d1] = ed[(i + n - 1) % n], [n2x, n2y, d2] = ed[i], det = n1x * n2y - n1y * n2x;
      let ox: number, oy: number;
      if (abs(det) < 1e-8) {
        const dm = (d1 + d2) * 0.5; ox = n1x * dm; oy = n1y * dm;
      } else {
        ox = (d1 * n2y - n1y * d2) / det; oy = (n1x * d2 - d1 * n2x) / det;
        const ml = hyp(ox, oy), maxL = 8 * mx(d1, d2);
        if (ml > maxL) { ox *= maxL / ml; oy *= maxL / ml; }
      }
      if (!Number.isFinite(ox) || !Number.isFinite(oy)) return null;
      res.push([outer[i][0] + ox, outer[i][1] + oy]);
    }
    for (let i = 0; i < n; i++) {
      const a = res[i], b = res[(i + 1) % n], ix = b[0] - a[0], iy = b[1] - a[1], il = hyp(ix, iy);
      if (il < minEdge || ix * ed[i][3] + iy * ed[i][4] <= 1e-4 * il * ed[i][5]) return null;
    }
    return signedArea2D(res) >= 1e-4 && !loopSelfIntersects(res) && loopStrictlyInside(res, outer) ? res : null;
  }

  function requireTrayOuterLoop(outer: readonly Pt2[], tr: ResolvedCeilingTray, caller: string): Pt2[] {
    const tLoop = tryOffsetLoopInward(outer, tr[0], tr[1], 0.04);
    if (!tLoop || !tryOffsetLoopInward(tLoop, 0.008)) throw new RangeError(`${caller}: tray inset too large`);
    return tLoop;
  }

  function polyBevelShell(
    bO: readonly Pt2[], tO: readonly Pt2[], bI: readonly Pt2[], tI: readonly Pt2[],
    y0: number, y1: number, bw: number, wt: number,
  ): RawBufs {
    const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
    const p3 = (p: Pt2, y: number): Vec3 => [p[0], y, -p[1]];
    const q = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, u0: number, u1: number, v0: number, v1: number) =>
      emitFlatQuad(pos, nrm, uv, idx, a, b, c, d, u0, u1, v0, v1);
    const n = bO.length;
    const sL = hyp(bw, y1 - y0);
    for (let i = 0, u0 = 0; i < n; i++) {
      const j = (i + 1) % n;
      const bo0 = p3(bO[i], y0), bo1 = p3(bO[j], y0), to0 = p3(tO[i], y1), to1 = p3(tO[j], y1);
      const bi0 = p3(bI[i], y0), bi1 = p3(bI[j], y0), ti0 = p3(tI[i], y1), ti1 = p3(tI[j], y1);
      const u1 = u0 + hyp(bO[j][0] - bO[i][0], bO[j][1] - bO[i][1]);
      q(bo0, bo1, to1, to0, u0, u1, 0, sL);
      q(bi1, bi0, ti0, ti1, u0, u1, 0, sL);
      q(bo1, bo0, bi0, bi1, u0, u1, 0, wt);
      q(to0, to1, ti1, ti0, u0, u1, 0, wt);
      u0 = u1;
    }
    return {pos, nrm, uv, idx};
  }

  // --- 1b. SlabGeometry ---
  class SlabGeometry extends BufferGeometry {
    constructor(options: SlabOptions = {}) {
      super();
      vOpt(
        'SlabGeometry',
        options,
        'width depth length thickness polygon holePolygons openings coves tray origin',
        {origin: 'top bottom center'},
        this,
      );
      const hasPoly = options.polygon != null;
      if (hasPoly && (options.width != null || options.depth != null || options.length != null)) {
        throw new Error('SlabGeometry: polygon is mutually exclusive with width/depth/length');
      }
      const t = clamp(num(options.thickness, 0.2), 0.02, 4);
      const origin = options.origin ?? 'top';

      // Extruded along 'y': (u = x, w = y, -v = z) => v = -z!
      const outer = slabOuterUV(options, 'SlabGeometry.polygon');
      let w: number, d: number, frameCx = 0, frameCz = 0;
      if (hasPoly) {
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const [u, v] of outer) {
          if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
        w = u1 - u0; d = v1 - v0; frameCx = (u0 + u1) * 0.5; frameCz = -(v0 + v1) * 0.5;
      } else {
        w = clamp(num(options.width, 6), 0.2, 200);
        d = clamp(num(options.depth ?? options.length, 6), 0.2, 200);
      }

      const hW = w * 0.5;
      const hD = d * 0.5;
      const margin = Math.min(0.06, w * 0.05, d * 0.05);
      const rawOps = Array.isArray(options.openings)
        ? options.openings.slice(0, MAX_OPENINGS)
        : [];
      const holes: Pt2[][] = [];
      const placed: Array<[number, number, number, number]> = [];
      const mkCircle = (cx: number, cv: number, r: number): Pt2[] =>
        Array.from({length: 24}, (_, i): Pt2 => {
          const a = -(i * TAU) / 24;
          return [cx + r * Math.cos(a), cv + r * Math.sin(a)];
        });

      for (const op of rawOps) {
        if (!op || holes.length >= MAX_OPENINGS) continue;
        const isCircle = op.shape === 'circle' || (op.shape !== 'rect' && op.radius != null);
        let hLoop: Pt2[];
        if (isCircle) {
          const r = clamp(
            num(op.radius, Math.min(w, d) * 0.15),
            0.05,
            Math.min(hW, hD) - (hasPoly ? 0 : margin),
          );
          const cx = hasPoly ? num(op.x, frameCx) : clamp(num(op.x, 0), -hW + margin + r, hW - margin - r);
          const cv = -(hasPoly ? num(op.z, frameCz) : clamp(num(op.z, 0), -hD + margin + r, hD - margin - r));
          if (!hasPoly) {
            if (placed.some(([p0, q0, p1, q1]) => cx - r < p1 + margin * 0.5 && cx + r > p0 - margin * 0.5 && cv - r < q1 + margin * 0.5 && cv + r > q0 - margin * 0.5)) continue;
            placed.push([cx - r, cv - r, cx + r, cv + r]);
          }
          hLoop = mkCircle(cx, cv, r);
        } else {
          const ow = clamp(num(op.width, 1.2), 0.08, w - (hasPoly ? 0 : 2 * margin));
          const od = clamp(num(op.depth, 2.4), 0.08, d - (hasPoly ? 0 : 2 * margin));
          const cx = hasPoly ? num(op.x, frameCx) : clamp(num(op.x, 0), -hW + margin + ow * 0.5, hW - margin - ow * 0.5);
          const cv = -(hasPoly ? num(op.z, frameCz) : clamp(num(op.z, 0), -hD + margin + od * 0.5, hD - margin - od * 0.5));
          if (!hasPoly) {
            const x0 = cx - ow * 0.5, x1 = cx + ow * 0.5, v0 = cv - od * 0.5, v1 = cv + od * 0.5;
            if (placed.some(([p0, q0, p1, q1]) => x0 < p1 + margin * 0.5 && x1 > p0 - margin * 0.5 && v0 < q1 + margin * 0.5 && v1 > q0 - margin * 0.5)) continue;
            placed.push([x0, v0, x1, v1]);
          }
          hLoop = rectUV(ow, od, false, cx, cv);
        }
        if (hasPoly && (!loopStrictlyInside(hLoop, outer) || holes.some((h) => loopsOverlap2D(hLoop, h)))) {
          continue;
        }
        holes.push(hLoop);
      }

      const pushCheckedHole = (hLoop: Pt2[], label: string) => {
        if (holes.length >= MAX_OPENINGS) throw new RangeError(`${label} exceeds MAX_ARCH_OPENINGS (${MAX_OPENINGS})`);
        if (!loopStrictlyInside(hLoop, outer)) throw new RangeError(`${label} outside slab footprint`);
        if (holes.some((prev) => loopsOverlap2D(hLoop, prev))) throw new RangeError(`${label} overlaps existing opening`);
        holes.push(hLoop);
      };

      if (Array.isArray(options.holePolygons)) {
        for (let hi = 0; hi < options.holePolygons.length; hi++) {
          const lbl = `SlabGeometry.holePolygons[${hi}]`;
          pushCheckedHole(cleanPolyXZToUV(options.holePolygons[hi], false, lbl), lbl);
        }
      }

      let coveCount = 0;
      if (Array.isArray(options.coves)) {
        for (let ci = 0; ci < options.coves.length; ci++) {
          const rawCove = options.coves[ci];
          vOpt('CeilingCove', rawCove, _kCove, _dCove, this);
          pushCheckedHole(coveRectToUV(resolveCoveSpec(rawCove, ci, 'SlabGeometry')), `SlabGeometry.coves[${ci}]`);
          coveCount++;
        }
      }

      let hasTray = false;
      if (options.tray !== undefined && options.tray !== false && options.tray !== null) {
        if (typeof options.tray === 'object' && !Array.isArray(options.tray)) {
          vOpt('CeilingTray', options.tray, _kTray, _dTray, this);
        }
        const tr = resolveTraySpec(options.tray, 'SlabGeometry');
        pushCheckedHole(requireTrayOuterLoop(outer, tr, 'SlabGeometry').slice().reverse(), 'SlabGeometry.tray');
        hasTray = true;
      }

      const y0 = origin === 'bottom' ? 0 : origin === 'center' ? -t * 0.5 : -t;
      const y1 = y0 + t;
      const slab = extrudeProfile(outer, holes, y0, y1, 'y');
      // 0: top, 1: soffit / underside, 2: rim edges + opening shaft walls.
      const groups = groupTris(slab, upDownSides);
      applyBuffers(
        this,
        slab,
        'SlabGeometry',
        {
          width: r6(w),
          depth: r6(d),
          thickness: t,
          openingCount: holes.length,
          ...(hasPoly ? {polygonal: true, vertexCount: outer.length} : {}),
          ...(coveCount > 0 ? {coveCount} : {}),
          ...(hasTray ? {tray: true} : {}),
          origin,
        },
        groups,
      );
      this.userData.frames = {
        top: {position: [r6(frameCx), y1, r6(frameCz)], normal: [0, 1, 0], up: [0, 0, 1]},
        bottom: {position: [r6(frameCx), y0, r6(frameCz)], normal: [0, -1, 0], up: [0, 0, 1]},
      };
    }
  }

  // Shared helpers for mitered polyline walls/caps, swept mitered handrail tubes,
  // turned/round balusters, and unified railing/wall-handrail builders.
  type Vec3 = [number, number, number];

  function emitFlatQuad(
    pos: number[],
    nrm: number[],
    uv: number[],
    idx: number[],
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    u0: number,
    u1: number,
    v0: number,
    v1: number,
  ): void {
    const triN = (p: Vec3, q: Vec3, r: Vec3): [number, number, number, number] => {
      const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
      const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      return l > 1e-12 ? [nx / l, ny / l, nz / l, l] : [0, 0, 0, 0];
    };
    const [n1x, n1y, n1z, l1] = triN(a, b, c);
    const [n2x, n2y, n2z, l2] = triN(a, c, d);
    if (l1 <= 1e-12 && l2 <= 1e-12) return;
    const pushV = (p: Vec3, nx: number, ny: number, nz: number, u: number, v: number) => {
      pos.push(p[0], p[1], p[2]); nrm.push(nx, ny, nz); uv.push(u, v);
    };
    if (l1 > 1e-12 && l2 > 1e-12 && n1x * n2x + n1y * n2y + n1z * n2z > 0.998) {
      const base = (pos.length / 3) | 0;
      pushV(a, n1x, n1y, n1z, u0, v0);
      pushV(b, n1x, n1y, n1z, u1, v0);
      pushV(c, n1x, n1y, n1z, u1, v1);
      pushV(d, n1x, n1y, n1z, u0, v1);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    } else {
      if (l1 > 1e-12) {
        const base = (pos.length / 3) | 0;
        pushV(a, n1x, n1y, n1z, u0, v0);
        pushV(b, n1x, n1y, n1z, u1, v0);
        pushV(c, n1x, n1y, n1z, u1, v1);
        idx.push(base, base + 1, base + 2);
      }
      if (l2 > 1e-12) {
        const base = (pos.length / 3) | 0;
        pushV(a, n2x, n2y, n2z, u0, v0);
        pushV(c, n2x, n2y, n2z, u1, v1);
        pushV(d, n2x, n2y, n2z, u0, v1);
        idx.push(base, base + 1, base + 2);
      }
    }
  }

  /**
   * Builds a closed, watertight, mitered-corner 3D polyline ribbon/wall along
   * level or sloped `path` vertices with horizontal half-width `halfW`, bottom
   * elevation `yBotFn(y, i)`, top elevation `yTopFn(y, i)`, and optional end
   * extension `extendEnds` along start/end tangents. Automatically miters
   * closed loops seamlessly (without buried interior caps) and splits cleanly
   * at acute hairpin reversals (`dot < -0.7`) so cap normals never invert.
   */
  function buildMiteredPolylineWall(
    path: ReadonlyArray<Vec3>,
    halfW: number,
    yBotFn: (y: number, idx: number) => number,
    yTopFn: (y: number, idx: number) => number,
    mat: number,
    extendEnds = 0,
  ): RawBufs {
    const n = path.length;
    if (n < 2 || halfW <= 1e-6) return {pos: [], nrm: [], uv: [], idx: [], mat};
    const isClosed =
      n >= 4 &&
      Math.hypot(path[n - 1][0] - path[0][0], path[n - 1][2] - path[0][2]) < 1e-4 &&
      Math.abs(path[n - 1][1] - path[0][1]) < 1e-4;

    // Split open polylines at hairpin reversals (dot(T_prev, T_next) < -0.7) so
    // left/right rails never twist across a 180° fold.
    if (!isClosed && n >= 3) {
      const runs: Array<{pts: Vec3[]; i0: number}> = [];
      let curStart = 0;
      for (let i = 1; i + 1 < n; i++) {
        const dx0 = path[i][0] - path[i - 1][0], dz0 = path[i][2] - path[i - 1][2];
        const dx1 = path[i + 1][0] - path[i][0], dz1 = path[i + 1][2] - path[i][2];
        const l0 = Math.max(1e-6, Math.hypot(dx0, dz0));
        const l1 = Math.max(1e-6, Math.hypot(dx1, dz1));
        if ((dx0 * dx1 + dz0 * dz1) / (l0 * l1) < -0.7) {
          runs.push({pts: path.slice(curStart, i + 1) as Vec3[], i0: curStart});
          curStart = i;
        }
      }
      if (runs.length > 0) {
        runs.push({pts: path.slice(curStart) as Vec3[], i0: curStart});
        const splitBufs: RawBufs[] = [];
        for (let ri = 0; ri < runs.length; ri++) {
          const rPts = runs[ri].pts.map((p): Vec3 => [p[0], p[1], p[2]]);
          // Pull outgoing hairpin start slightly forward so two capped ends never overlap coplanarly
          if (ri > 0 && rPts.length >= 2) {
            const dx = rPts[1][0] - rPts[0][0], dy = rPts[1][1] - rPts[0][1], dz = rPts[1][2] - rPts[0][2];
            const lh = Math.max(1e-6, Math.hypot(dx, dz));
            const f = Math.min(0.25, 0.002 / lh);
            rPts[0] = [rPts[0][0] + dx * f, rPts[0][1] + dy * f, rPts[0][2] + dz * f];
          }
          const off = runs[ri].i0;
          splitBufs.push(
            buildMiteredPolylineWall(
              rPts,
              halfW,
              (y, idx) => yBotFn(y, off + idx),
              (y, idx) => yTopFn(y, off + idx),
              mat,
              0,
            ),
          );
        }
        return tagRaw(mergeRaw(splitBufs), mat);
      }
    }

    const segT: Pt2[] = [];
    const segR: Pt2[] = [];
    const segL: number[] = [];
    const segSlope: number[] = [];
    for (let k = 0; k + 1 < n; k++) {
      const dx = path[k + 1][0] - path[k][0];
      const dy = path[k + 1][1] - path[k][1];
      const dz = path[k + 1][2] - path[k][2];
      const lh = Math.max(1e-6, Math.hypot(dx, dz));
      const tx = dx / lh;
      const tz = dz / lh;
      segT.push([tx, tz]);
      segR.push([-tz, tx]);
      segL.push(lh);
      segSlope.push(dy / lh);
    }

    const miterLR = (kPrev: number, kNext: number): [Pt2, Pt2] => {
      const r0 = segR[kPrev];
      const r1 = segR[kNext];
      let bx = r0[0] + r1[0];
      let bz = r0[1] + r1[1];
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) {
        const v: Pt2 = [r0[0] * halfW, r0[1] * halfW];
        return [v, v];
      }
      bx /= bl;
      bz /= bl;
      const denom = Math.max(0.4, bx * r0[0] + bz * r0[1]);
      const scale = Math.min(2.5, 1 / denom);
      const mx = bx * halfW * scale;
      const mz = bz * halfW * scale;
      const dotPrev = mx * segT[kPrev][0] + mz * segT[kPrev][1];
      const p0 = Math.abs(dotPrev);
      const p1 = Math.abs(mx * segT[kNext][0] + mz * segT[kNext][1]);
      const maxP = 0.45 * Math.min(segL[kPrev], segL[kNext]);
      const mp = Math.max(p0, p1);
      const full: Pt2 = [mx, mz];
      if (mp <= maxP || mp <= 1e-9) return [full, full];
      const kCl = maxP / mp;
      const clamped: Pt2 = [mx * kCl, mz * kCl];
      // Clamp only the inner side (which shortens the adjacent segments) while keeping
      // the outer corner full-width; guarantees strictly positive top/bottom quad areas.
      return dotPrev >= 0 ? [clamped, full] : [full, clamped];
    };

    const effExt = isClosed ? 0 : extendEnds;
    const leftXZ: Pt2[] = new Array(n);
    const rightXZ: Pt2[] = new Array(n);
    const yBots = new Array<number>(n);
    const yTops = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let cx = path[i][0];
      let cy = path[i][1];
      let cz = path[i][2];
      if (i === 0 && effExt > 0) {
        cx -= segT[0][0] * effExt;
        cz -= segT[0][1] * effExt;
        cy -= segSlope[0] * effExt;
      } else if (i === n - 1 && effExt > 0) {
        cx += segT[n - 2][0] * effExt;
        cz += segT[n - 2][1] * effExt;
        cy += segSlope[n - 2] * effExt;
      }
      yBots[i] = yBotFn(cy, i);
      yTops[i] = Math.max(yBots[i] + 1e-4, yTopFn(cy, i));
      let mL: Pt2;
      let mR: Pt2;
      if (isClosed && (i === 0 || i === n - 1)) {
        [mL, mR] = miterLR(n - 2, 0);
      } else if (i === 0) {
        mL = mR = [segR[0][0] * halfW, segR[0][1] * halfW];
      } else if (i === n - 1) {
        mL = mR = [segR[n - 2][0] * halfW, segR[n - 2][1] * halfW];
      } else {
        [mL, mR] = miterLR(i - 1, i);
      }
      leftXZ[i] = [cx - mL[0], cz - mL[1]];
      rightXZ[i] = [cx + mR[0], cz + mR[1]];
    }
    if (isClosed) {
      leftXZ[n - 1] = leftXZ[0];
      rightXZ[n - 1] = rightXZ[0];
      yBots[n - 1] = yBots[0];
      yTops[n - 1] = yTops[0];
    }

    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let uAcc = 0;
    const wFull = halfW * 2;
    for (let k = 0; k + 1 < n; k++) {
      const lb0: Vec3 = [leftXZ[k][0], yBots[k], leftXZ[k][1]];
      const lt0: Vec3 = [leftXZ[k][0], yTops[k], leftXZ[k][1]];
      const rb0: Vec3 = [rightXZ[k][0], yBots[k], rightXZ[k][1]];
      const rt0: Vec3 = [rightXZ[k][0], yTops[k], rightXZ[k][1]];
      const lb1: Vec3 = [leftXZ[k + 1][0], yBots[k + 1], leftXZ[k + 1][1]];
      const lt1: Vec3 = [leftXZ[k + 1][0], yTops[k + 1], leftXZ[k + 1][1]];
      const rb1: Vec3 = [rightXZ[k + 1][0], yBots[k + 1], rightXZ[k + 1][1]];
      const rt1: Vec3 = [rightXZ[k + 1][0], yTops[k + 1], rightXZ[k + 1][1]];
      const uNext = uAcc + Math.hypot(segL[k], yTops[k + 1] - yTops[k]);
      const hAvg = ((yTops[k] - yBots[k]) + (yTops[k + 1] - yBots[k + 1])) * 0.5;
      // Right side (+R), Left side (-R), Top (+Y/slope), Bottom (-Y/slope)
      emitFlatQuad(pos, nrm, uv, idx, rb0, rb1, rt1, rt0, uAcc, uNext, 0, hAvg);
      emitFlatQuad(pos, nrm, uv, idx, lb1, lb0, lt0, lt1, uAcc, uNext, 0, hAvg);
      const triNy = (a: Vec3, b: Vec3, c: Vec3) => (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
      if (triNy(lt0, rt0, rt1) <= 0 || triNy(lt0, rt1, lt1) <= 0) {
        emitFlatQuad(pos, nrm, uv, idx, rt0, rt1, lt1, lt0, wFull, 0, uAcc, uNext);
      } else {
        emitFlatQuad(pos, nrm, uv, idx, lt0, rt0, rt1, lt1, 0, wFull, uAcc, uNext);
      }
      if (triNy(rb0, lb0, lb1) >= 0 || triNy(rb0, lb1, rb1) >= 0) {
        emitFlatQuad(pos, nrm, uv, idx, lb0, lb1, rb1, rb0, 0, wFull, uAcc, uNext);
      } else {
        emitFlatQuad(pos, nrm, uv, idx, rb0, lb0, lb1, rb1, 0, wFull, uAcc, uNext);
      }
      uAcc = uNext;
    }
    if (!isClosed) {
      // Start cap (-T0) and End cap (+T_last)
      emitFlatQuad(
        pos, nrm, uv, idx,
        [leftXZ[0][0], yBots[0], leftXZ[0][1]],
        [rightXZ[0][0], yBots[0], rightXZ[0][1]],
        [rightXZ[0][0], yTops[0], rightXZ[0][1]],
        [leftXZ[0][0], yTops[0], leftXZ[0][1]],
        0, wFull, 0, yTops[0] - yBots[0],
      );
      const e = n - 1;
      emitFlatQuad(
        pos, nrm, uv, idx,
        [rightXZ[e][0], yBots[e], rightXZ[e][1]],
        [leftXZ[e][0], yBots[e], leftXZ[e][1]],
        [leftXZ[e][0], yTops[e], leftXZ[e][1]],
        [rightXZ[e][0], yTops[e], rightXZ[e][1]],
        0, wFull, 0, yTops[e] - yBots[e],
      );
    }
    return {pos, nrm, uv, idx, mat};
  }

  /**
   * Sweeps a CCW 2D cross-section `ring2D` (`[u, v]`) along a 3D polyline `pts`
   * with exact mitered joints and closed outward end caps.
   */
  function buildSweptMiteredTube(
    pts: ReadonlyArray<Vec3>,
    ring2D: ReadonlyArray<Pt2>,
    smooth: boolean,
    mat: number,
  ): RawBufs {
    const clean: Vec3[] = [];
    for (const p of pts) {
      const prev = clean[clean.length - 1];
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) > 1e-5) {
        clean.push([p[0], p[1], p[2]]);
      }
    }
    const m = clean.length;
    const s = ring2D.length;
    if (m < 2 || s < 3) return {pos: [], nrm: [], uv: [], idx: [], mat};

    const T: Vec3[] = [];
    const U: Vec3[] = [];
    const V: Vec3[] = [];
    const segL: number[] = [];
    for (let k = 0; k + 1 < m; k++) {
      const dx = clean[k + 1][0] - clean[k][0];
      const dy = clean[k + 1][1] - clean[k][1];
      const dz = clean[k + 1][2] - clean[k][2];
      const l = Math.max(1e-8, Math.hypot(dx, dy, dz));
      const tx = dx / l, ty = dy / l, tz = dz / l;
      T.push([tx, ty, tz]);
      segL.push(l);
      // Horizontal right U = normalize(T x Y); fallback W = X for near-vertical segments.
      let ux: number, uy: number, uz: number;
      if (Math.abs(ty) > 0.99) {
        ux = 0; uy = tz; uz = -ty;
      } else {
        ux = -tz; uy = 0; uz = tx;
      }
      const ul = Math.max(1e-8, Math.hypot(ux, uy, uz));
      ux /= ul; uy /= ul; uz /= ul;
      U.push([ux, uy, uz]);
      // V = U x T (points upward for horizontal/sloped segments)
      V.push([uy * tz - uz * ty, uz * tx - ux * tz, ux * ty - uy * tx]);
    }

    let maxR = 0;
    for (const [ru, rv] of ring2D) maxR = Math.max(maxR, Math.hypot(ru, rv));
    const maxMiter = Math.max(0.01, maxR * 2.4);

    const rings: Vec3[][] = new Array(m);
    for (let i = 0; i < m; i++) {
      const ring: Vec3[] = new Array(s);
      const c = clean[i];
      if (i === 0 || i === m - 1) {
        const k = i === 0 ? 0 : m - 2;
        const uk = U[k], vk = V[k];
        for (let j = 0; j < s; j++) {
          const [ru, rv] = ring2D[j];
          ring[j] = [
            c[0] + ru * uk[0] + rv * vk[0],
            c[1] + ru * uk[1] + rv * vk[1],
            c[2] + ru * uk[2] + rv * vk[2],
          ];
        }
      } else {
        const t0 = T[i - 1], t1 = T[i];
        const u0 = U[i - 1], v0 = V[i - 1];
        const u1 = U[i], v1 = V[i];
        let mnx = t0[0] + t1[0], mny = t0[1] + t1[1], mnz = t0[2] + t1[2];
        const mnl = Math.hypot(mnx, mny, mnz);
        if (mnl < 1e-4) {
          mnx = t0[0]; mny = t0[1]; mnz = t0[2];
        } else {
          mnx /= mnl; mny /= mnl; mnz /= mnl;
        }
        const d0 = t0[0] * mnx + t0[1] * mny + t0[2] * mnz;
        const d1 = t1[0] * mnx + t1[1] * mny + t1[2] * mnz;
        const cap0 = Math.min(maxMiter, segL[i - 1] * 0.45);
        const cap1 = Math.min(maxMiter, segL[i] * 0.45);
        for (let j = 0; j < s; j++) {
          const [ru, rv] = ring2D[j];
          const o0x = ru * u0[0] + rv * v0[0];
          const o0y = ru * u0[1] + rv * v0[1];
          const o0z = ru * u0[2] + rv * v0[2];
          const o1x = ru * u1[0] + rv * v1[0];
          const o1y = ru * u1[1] + rv * v1[1];
          const o1z = ru * u1[2] + rv * v1[2];
          const p0 = Math.abs(d0) > 0.25 ? clamp(-(o0x * mnx + o0y * mny + o0z * mnz) / d0, -cap0, cap0) : 0;
          const p1 = Math.abs(d1) > 0.25 ? clamp(-(o1x * mnx + o1y * mny + o1z * mnz) / d1, -cap1, cap1) : 0;
          ring[j] = [
            c[0] + 0.5 * (o0x + p0 * t0[0] + o1x + p1 * t1[0]),
            c[1] + 0.5 * (o0y + p0 * t0[1] + o1y + p1 * t1[1]),
            c[2] + 0.5 * (o0z + p0 * t0[2] + o1z + p1 * t1[2]),
          ];
        }
      }
      rings[i] = ring;
    }

    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let perim = 0;
    const ringU: number[] = [0];
    for (let j = 0; j < s; j++) {
      const a = ring2D[j];
      const b = ring2D[(j + 1) % s];
      perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
      ringU.push(perim);
    }

    let vAcc = 0;
    for (let k = 0; k + 1 < m; k++) {
      const r0 = rings[k];
      const r1 = rings[k + 1];
      const vNext = vAcc + segL[k];
      const uk = U[k], vk = V[k];
      if (smooth) {
        const base = (pos.length / 3) | 0;
        for (let j = 0; j <= s; j++) {
          const jj = j % s;
          const [ru, rv] = ring2D[jj];
          let nx = ru * uk[0] + rv * vk[0];
          let ny = ru * uk[1] + rv * vk[1];
          let nz = ru * uk[2] + rv * vk[2];
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          pos.push(r0[jj][0], r0[jj][1], r0[jj][2], r1[jj][0], r1[jj][1], r1[jj][2]);
          nrm.push(nx, ny, nz, nx, ny, nz);
          uv.push(ringU[j], vAcc, ringU[j], vNext);
        }
        for (let j = 0; j < s; j++) {
          const a0 = base + j * 2;
          const b0 = a0 + 1;
          const a1 = a0 + 2;
          const b1 = a0 + 3;
          idx.push(a0, b0, b1, a0, b1, a1);
        }
      } else {
        for (let j = 0; j < s; j++) {
          const jn = (j + 1) % s;
          emitFlatQuad(pos, nrm, uv, idx, r0[j], r1[j], r1[jn], r0[jn], vAcc, vNext, ringU[j], ringU[j + 1]);
        }
      }
      vAcc = vNext;
    }

    // Start cap (-T[0]) & End cap (+T[m-2])
    const addCap = (ring: Vec3[], nVec: Vec3, flip: boolean) => {
      let cx = 0, cy = 0, cz = 0;
      for (const p of ring) { cx += p[0]; cy += p[1]; cz += p[2]; }
      cx /= s; cy /= s; cz /= s;
      const cIdx = (pos.length / 3) | 0;
      pos.push(cx, cy, cz);
      nrm.push(nVec[0], nVec[1], nVec[2]);
      uv.push(0.5, 0.5);
      for (let j = 0; j < s; j++) {
        pos.push(ring[j][0], ring[j][1], ring[j][2]);
        nrm.push(nVec[0], nVec[1], nVec[2]);
        uv.push(0.5 + ring2D[j][0], 0.5 + ring2D[j][1]);
      }
      for (let j = 0; j < s; j++) {
        const jn = (j + 1) % s;
        if (flip) idx.push(cIdx, cIdx + 1 + jn, cIdx + 1 + j);
        else idx.push(cIdx, cIdx + 1 + j, cIdx + 1 + jn);
      }
    };
    addCap(rings[0], [-T[0][0], -T[0][1], -T[0][2]], false);
    addCap(rings[m - 1], [T[m - 2][0], T[m - 2][1], T[m - 2][2]], true);
    return {pos, nrm, uv, idx, mat};
  }

  function makeCircleRing2D(r: number, segs = 12): Pt2[] {
    const out: Pt2[] = [];
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * TAU;
      out.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    return out;
  }

  function makeSquareRing2D(halfW: number, halfH = halfW): Pt2[] {
    return [
      [halfW, -halfH],
      [halfW, halfH],
      [-halfW, halfH],
      [-halfW, -halfH],
    ];
  }

  function buildBalusterMember(
    x: number,
    yCenter: number,
    bh: number,
    pSz: number,
    profile: RailingBalusterProfile,
  ): RawBufs {
    if (profile === 'square') {
      return buildBox(x, yCenter, 0, pSz, bh, pSz);
    }
    const r = pSz * 0.5;
    const h2 = bh * 0.5;
    if (profile === 'round') {
      return xformRaw(
        revolveClosedProfile(
          [[0, -h2], [r, -h2], [r, h2], [0, h2]],
          8,
        ),
        x,
        yCenter,
        0,
      );
    }
    // 'turned': classic tapered/beaded lathe-turned spindle silhouette
    const prof: Pt2[] = [
      [0, -h2],
      [r * 1.05, -h2],
      [r * 1.05, -h2 * 0.78],
      [r * 0.72, -h2 * 0.62],
      [r * 1.25, -h2 * 0.25],
      [r * 1.02, h2 * 0.1],
      [r * 0.68, h2 * 0.42],
      [r * 1.12, h2 * 0.58],
      [r * 0.76, h2 * 0.72],
      [r * 0.98, h2 * 0.84],
      [r * 0.98, h2],
      [0, h2],
    ];
    return xformRaw(revolveClosedProfile(prof, 8), x, yCenter, 0);
  }

  interface RailingBuildResult {
    parts: RawBufs[];
    slotNames: string[];
    style: RailingStyle;
    length: number;
    height: number;
    bays: number;
    points: number;
    cornerPosts: number;
    transitionPosts: number;
    p0: Vec3;
    p1: Vec3;
    pa: Vec3;
    pb: Vec3;
    hasPath: boolean;
    collapsed: boolean;
    usePath: boolean;
  }

  // tslint:disable-next-line:no-any
  function buildRailingParts(
    options: RailingOptions,
    diagTarget?: any,
    standoffSide: 1 | -1 = -1,
  ): RailingBuildResult {
    const style: RailingStyle = options.style ?? 'baluster';
    const isCable = style === 'cable';
    const isPony = style === 'pony-wall';
    const isGlass = style === 'glass';
    const isBalusterLike = style === 'baluster' || style === 'spindle';
    const balProf: RailingBalusterProfile =
      options.balusterProfile === 'square' ||
      options.balusterProfile === 'round' ||
      options.balusterProfile === 'turned'
        ? options.balusterProfile
        : style === 'spindle'
          ? 'round'
          : 'square';
    const len = clamp(num(options.length, 3.0), 0.3, 100);
    const h = clamp(num(options.height, 1.07), 0.4, 4);
    const postSp = clamp(num(options.postSpacing, 1.5), 0.3, 6);
    const balSp = clamp(num(options.balusterSpacing, 0.1), 0.05, 0.5);
    const raw = options.path as unknown;
    const pts: Vec3[] = [];
    if (raw !== undefined) {
      if (!Array.isArray(raw)) {
        kd(diagTarget, 'RailingGeometry.path', 'path must be an array of [x, y, z]');
      } else {
        if (raw.length < 2 || raw.length > MAX_SEGS) {
          kd(diagTarget, 'RailingGeometry.path', `path needs 2..${MAX_SEGS} points`);
        }
        let bad = false;
        for (const q of raw.slice(0, MAX_SEGS)) {
          if (Array.isArray(q) && q.length >= 3 && [0, 1, 2].every((i) => typeof q[i] === 'number' && Number.isFinite(q[i]))) {
            pts.push([q[0], q[1], q[2]]);
          } else {
            bad = true;
          }
        }
        if (bad) kd(diagTarget, 'RailingGeometry.path', 'non-finite path points skipped');
      }
    }
    const hasPath = pts.length >= 2;
    const postSz = clamp(
      num(options.postSize, 0.05),
      0.02,
      hasPath ? 0.3 : Math.min(0.3, len * 0.28),
    );
    const railW = clamp(num(options.railWidth, 0.06), postSz, 0.35);
    const railH = clamp(
      num(options.railHeight, 0.04),
      0.015,
      Math.min(0.2, h * 0.22),
    );
    const hL = len * 0.5;
    const parts: RawBufs[] = [];
    const minStep = isPony ? 0.01 : isGlass ? 0.02 : postSz;
    const path: Vec3[] = [];
    let total = 0;
    for (const pt of pts) {
      const last = path[path.length - 1];
      if (!last) {
        path.push([pt[0], pt[1], pt[2]]);
        continue;
      }
      const d = Math.hypot(pt[0] - last[0], pt[2] - last[2]);
      if (d <= minStep) {
        last[1] = Math.max(last[1], pt[1]);
        continue;
      }
      if (total + d > 100) {
        const f = (100 - total) / d;
        if (f * d > minStep) {
          path.push([last[0] + (pt[0] - last[0]) * f, last[1] + (pt[1] - last[1]) * f, last[2] + (pt[2] - last[2]) * f]);
        }
        kd(diagTarget, 'RailingGeometry.path', 'path truncated at 100 m');
        break;
      }
      total += d;
      path.push([pt[0], pt[1], pt[2]]);
    }
    const collapsed = hasPath && path.length < 2;
    if (collapsed) kd(diagTarget, 'RailingGeometry.path', 'path collapsed to < 2 points; using length');
    const usePath = path.length >= 2 || isCable || isPony || isGlass;
    const isStraightLegacy = !usePath;
    if (path.length < 2) {
      path.length = 0;
      const xSpan = isStraightLegacy ? Math.max(0.05, hL - postSz * 0.5) : hL;
      path.push([-xSpan, 0, 0], [xSpan, 0, 0]);
    }
    let bays = 0;
    let cornerPosts = 0;
    let transitionPosts = 0;
    let slotNames: string[] = ['frame'];

    const sBar = (
      x0: number, x1: number, y0: number, y1: number, th: number, dep: number,
    ) =>
      extrudeProfile(
        [
          [x0, y0 - th * 0.5],
          [x1, y1 - th * 0.5],
          [x1, y1 + th * 0.5],
          [x0, y0 + th * 0.5],
        ],
        [],
        -dep * 0.5,
        dep * 0.5,
        'z',
      );

    if (isPony) {
      const wallT = clamp(num(options.wallThickness, 0.12), 0.04, 0.45);
      const capStyle: RailingPonyCapStyle =
        options.capStyle === 'flush' || options.capStyle === 'none' ? options.capStyle : 'overhang';
      const capT = clamp(num(options.capThickness, 0.025), 0.008, Math.min(0.15, h * 0.25));
      const capOv = capStyle === 'overhang' ? clamp(num(options.capOverhang, 0.02), 0, 0.15) : 0;
      const wallH = capStyle === 'none' ? h : Math.max(0.05, h - capT);
      bays = path.length - 1;
      parts.push(
        buildMiteredPolylineWall(path, wallT * 0.5, (y) => y, (y) => y + wallH, 0, 0),
      );
      if (capStyle !== 'none') {
        const capHalfW = wallT * 0.5 + capOv;
        parts.push(
          buildMiteredPolylineWall(
            path,
            capHalfW,
            (y) => y + wallH + 4e-4,
            (y) => y + h,
            1,
            capOv,
          ),
        );
        slotNames = ['wall', 'cap'];
      } else {
        slotNames = ['wall'];
      }
    } else if (isGlass) {
      const glassT = clamp(num(options.glassThickness, 0.012), 0.006, 0.03);
      const mountStyle: RailingGlassMountStyle =
        options.mountStyle === 'channel' || options.mountStyle === 'standoff'
          ? options.mountStyle
          : 'spigot';
      const hasTopRail = options.topRail === true;
      const topRailH = Math.min(railH, 0.035);
      const topRailW = Math.max(glassT + 0.016, Math.min(railW, 0.045));
      const shoeH = Math.min(0.11, h * 0.14);
      const shoeW = Math.max(0.055, glassT + 0.04);
      const yTopOff = hasTopRail ? h - topRailH - 5e-4 : h;
      const yBotOff =
        mountStyle === 'channel'
          ? shoeH + 5e-4
          : mountStyle === 'spigot'
            ? Math.min(0.045, h * 0.06)
            : Math.min(0.025, h * 0.04);
      const panelH = Math.max(0.06, yTopOff - yBotOff);
      slotNames = ['frame', 'glass', 'hardware'];

      const segDirH: Pt2[] = [];
      const segL: number[] = [];
      for (let k = 0; k + 1 < path.length; k++) {
        const dx = path[k + 1][0] - path[k][0];
        const dz = path[k + 1][2] - path[k][2];
        const lh = Math.max(1e-6, Math.hypot(dx, dz));
        segDirH.push([dx / lh, dz / lh]);
        segL.push(lh);
      }
      const isClosedG =
        path.length >= 4 &&
        Math.hypot(path[path.length - 1][0] - path[0][0], path[path.length - 1][2] - path[0][2]) < 1e-4 &&
        Math.abs(path[path.length - 1][1] - path[0][1]) < 1e-4;
      const isCornerV: boolean[] = new Array(path.length).fill(false);
      for (let vi = 1; vi + 1 < path.length; vi++) {
        if (segDirH[vi - 1][0] * segDirH[vi][0] + segDirH[vi - 1][1] * segDirH[vi][1] < 0.94) {
          isCornerV[vi] = true;
          cornerPosts++;
        }
      }
      if (isClosedG && segDirH[segDirH.length - 1][0] * segDirH[0][0] + segDirH[segDirH.length - 1][1] * segDirH[0][1] < 0.94) {
        isCornerV[0] = true;
        isCornerV[path.length - 1] = true;
        cornerPosts++;
      }

      if (mountStyle === 'channel') {
        parts.push(buildMiteredPolylineWall(path, shoeW * 0.5, (y) => y, (y) => y + shoeH, 2, 0));
      }
      if (hasTopRail) {
        parts.push(buildMiteredPolylineWall(path, topRailW * 0.5, (y) => y + h - topRailH, (y) => y + h, 0, 0));
      }
      const btnRing = mountStyle === 'standoff' ? makeCircleRing2D(0.022, 10) : null;
      for (let k = 0; k + 1 < path.length; k++) {
        const [ax, ay, az] = path[k];
        const [bx, by, bz] = path[k + 1];
        const L = segL[k];
        const m = (by - ay) / L;
        const gy = (x: number) => ay + m * x;
        const nb = clamp(Math.ceil(L / postSp), 1, Math.max(1, Math.floor(L / 0.2)));
        const seg: RawBufs[] = [];
        const startClr = isCornerV[k] ? glassT * 0.65 + 0.008 : 0.002;
        const endClr = isCornerV[k + 1] ? glassT * 0.65 + 0.008 : 0.002;
        const panelGap = 0.012;
        for (let j = 0; j < nb; j++) {
          const xa = (L * j) / nb + (j === 0 ? startClr : panelGap * 0.5);
          const xb = (L * (j + 1)) / nb - (j === nb - 1 ? endClr : panelGap * 0.5);
          const pw = xb - xa;
          if (pw <= 0.04) continue;
          bays++;
          const ym = (yBotOff + yTopOff) * 0.5;
          seg.push(tagRaw(sBar(xa, xb, gy(xa) + ym, gy(xb) + ym, panelH, glassT), 1));

          const mXs =
            pw < 0.36
              ? [(xa + xb) * 0.5]
              : [
                  xa + clamp(pw * 0.2, 0.055, 0.2),
                  xb - clamp(pw * 0.2, 0.055, 0.2),
                ];
          if (mountStyle === 'spigot') {
            const jawH = Math.min(0.085, panelH * 0.35);
            const neckH = Math.max(0.008, yBotOff - 0.0125 - 5e-4);
            const neckMid = 0.0125 + neckH * 0.5;
            const jawMid = yBotOff + jawH * 0.5;
            const jawZ = glassT * 0.5 + 0.007 + 5e-4;
            for (const mx of mXs) {
              // Sloped-parallel spigot base, neck & jaws via sBar -> zero glass penetration on any stair slope
              seg.push(
                tagRaw(sBar(mx - 0.032, mx + 0.032, gy(mx - 0.032) + 0.006, gy(mx + 0.032) + 0.006, 0.012, 0.064), 2),
                tagRaw(sBar(mx - 0.018, mx + 0.018, gy(mx - 0.018) + neckMid, gy(mx + 0.018) + neckMid, neckH, 0.036), 2),
                tagRaw(xformRaw(sBar(mx - 0.021, mx + 0.021, gy(mx - 0.021) + jawMid, gy(mx + 0.021) + jawMid, jawH, 0.014), 0, 0, jawZ), 2),
                tagRaw(xformRaw(sBar(mx - 0.021, mx + 0.021, gy(mx - 0.021) + jawMid, gy(mx + 0.021) + jawMid, jawH, 0.014), 0, 0, -jawZ), 2),
              );
            }
          } else if (mountStyle === 'standoff' && btnRing) {
            const rows = panelH >= 0.45 ? [yBotOff + 0.075, yBotOff + 0.195] : [yBotOff + Math.min(0.075, panelH * 0.45)];
            const s = standoffSide;
            const zBar0 = s * (glassT * 0.5 + 5e-4);
            const zBar1 = s * (glassT * 0.5 + 0.0405);
            const zCap0 = -s * (glassT * 0.5 + 5e-4);
            const zCap1 = -s * (glassT * 0.5 + 0.0105);
            for (const mx of mXs) {
              const yBase = gy(mx);
              for (const ry of rows) {
                // Exterior cap button (-s*Z) & mounting barrel (+s*Z, oriented inward toward stair cheek)
                seg.push(
                  buildSweptMiteredTube([[mx, yBase + ry, zCap0], [mx, yBase + ry, zCap1]], btnRing, true, 2),
                  buildSweptMiteredTube([[mx, yBase + ry, zBar0], [mx, yBase + ry, zBar1]], btnRing, true, 2),
                );
              }
            }
          }
        }
        const th = Math.atan2(-(bz - az), bx - ax);
        for (const b of seg) xformRaw(b, ax, 0, az, th, 0, 0);
        parts.push(...seg);
      }
    } else {
      if (style === 'panel') slotNames = ['frame', 'glass'];
      const segDirH: Pt2[] = [];
      const segSlope: number[] = [];
      for (let k = 0; k + 1 < path.length; k++) {
        const dx = path[k + 1][0] - path[k][0];
        const dy = path[k + 1][1] - path[k][1];
        const dz = path[k + 1][2] - path[k][2];
        const lenH = Math.max(1e-6, Math.hypot(dx, dz));
        segDirH.push([dx / lenH, dz / lenH]);
        segSlope.push(dy / lenH);
      }
      const isCornerVert: boolean[] = new Array(path.length).fill(false);
      const isTransitionVert: boolean[] = new Array(path.length).fill(false);
      for (let vi = 1; vi + 1 < path.length; vi++) {
        const d0 = segDirH[vi - 1];
        const d1 = segDirH[vi];
        if (d0[0] * d1[0] + d0[1] * d1[1] < 0.94) {
          isCornerVert[vi] = true;
          cornerPosts++;
        }
        if (Math.abs(segSlope[vi] - segSlope[vi - 1]) > 0.03) {
          isTransitionVert[vi] = true;
          transitionPosts++;
        }
      }
      const botClear = Math.min(0.09, h * 0.12);
      const botRailH = railH * 0.75;
      const y1o = h - railH - 2e-4;
      const cab0 = 0.07;
      const y0o = isCable ? cab0 : botClear + botRailH + 2e-4;
      const zone = Math.max(0.04, y1o - y0o);
      const cabNeed = Math.max(2, Math.ceil(zone / 0.076));
      let nBars = isCable
        ? clampInt(options.horizontalBars, 2, 64, cabNeed)
        : clampInt(options.horizontalBars, 2, 16, 5);
      if (isCable && nBars < cabNeed) {
        kd(diagTarget, 'RailingGeometry.horizontalBars', `cable gaps > 76 mm (need ${cabNeed})`);
      }
      const postH = Math.max(0.05, y1o);
      const segL: number[] = [];
      for (let k = 0; k + 1 < path.length; k++) {
        segL.push(Math.hypot(path[k + 1][0] - path[k][0], path[k + 1][2] - path[k][2]));
      }
      let ps = postSp;
      const maxSegBays = isStraightLegacy ? 64 : MAX_PICKETS;
      const planBays = () =>
        segL.map((L) =>
          clamp(
            Math.ceil((isStraightLegacy ? len : L) / ps),
            1,
            Math.min(maxSegBays, Math.max(1, Math.floor(L / (postSz * 1.4)))),
          ),
        );
      let nbs = planBays();
      const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
      while (sum(nbs) + 1 > MAX_PICKETS && ps < 1e3) {
        ps *= 1.25;
        nbs = planBays();
      }
      if (ps > postSp) kd(diagTarget, 'RailingGeometry.postSpacing', `post spacing widened to ${r6(ps)} m`);
      const capCount = isCornerVert.filter((c, idx) => c || isTransitionVert[idx]).length;
      const B = sum(nbs);
      const fixedVerts = (B + 1 + capCount + segL.length + (isCable ? 0 : B)) * 24;
      const vPerInfill = isBalusterLike
        ? balProf === 'turned'
          ? 198
          : balProf === 'round'
            ? 54
            : 24
        : 24;
      const per = (bay: number) =>
        style === 'panel' ? 1 : isBalusterLike ? Math.max(1, Math.floor(bay / balSp)) : nBars;
      let wantMembers = 0;
      segL.forEach((L, k) => (wantMembers += nbs[k] * per(L / nbs[k])));
      let thin = 1;
      if (fixedVerts + wantMembers * vPerInfill > 40000 && wantMembers > 0) {
        thin = Math.max(0, 40000 - fixedVerts) / (wantMembers * vPerInfill);
        if (style !== 'panel') nBars = Math.max(1, Math.floor(nBars * thin));
        kd(diagTarget, 'RailingGeometry.path', `infill thinned to ${Math.round(thin * 100)}% (40k vertex budget); openings may exceed 4 in (102 mm): shorten the path or split the railing`);
      }
      const balSpEff = balSp / Math.max(thin, 1e-3);
      const cabGap = zone / nBars;
      for (let k = 0; k + 1 < path.length; k++) {
        const [ax, ay, az] = path[k];
        const [bx, by, bz] = path[k + 1];
        const L = segL[k];
        const m = (by - ay) / L;
        const gy = (x: number) => ay + m * x;
        const seg: RawBufs[] = [];
        const nb = nbs[k];
        const xs: number[] = [];
        for (let j = 0; j <= nb; j++) xs.push((L * j) / nb);
        for (let j = 0; j < xs.length; j++) {
          if (j === nb && k + 2 < path.length) continue;
          const vertIdx = j === 0 ? k : j === nb ? k + 1 : -1;
          const isCorner = vertIdx > 0 && isCornerVert[vertIdx];
          const isTrans = vertIdx > 0 && isTransitionVert[vertIdx];
          const pW = isCorner ? postSz * 1.15 : postSz;
          seg.push(buildBox(xs[j], gy(xs[j]) + postH * 0.5, 0, pW, postH, pW));
          if (isCorner || isTrans) {
            const capW = Math.max(0.01, Math.max(pW, railW) - 6e-4);
            const capH = Math.max(0.008, railH - 6e-4);
            seg.push(buildBox(xs[j], gy(xs[j]) + h - railH * 0.5, 0, capW, capH, capW));
          }
        }
        const e = postSz * 0.5;
        const railExt = isStraightLegacy ? postSz * 0.7 : e;
        const eStart = isCornerVert[k] ? postSz * 0.575 : e;
        const eEnd = isCornerVert[k + 1] ? postSz * 0.575 : e;
        seg.push(sBar(-railExt, L + railExt, gy(-railExt) + h - railH * 0.5, gy(L + railExt) + h - railH * 0.5, railH, railW));
        for (let j = 0; j < nb; j++) {
          const xa = xs[j] + (j === 0 ? eStart : e) + 2e-4;
          const xb = xs[j + 1] - (j === nb - 1 ? eEnd : e) - 2e-4;
          if (xb - xa <= 0.02) continue;
          bays++;
          if (!isCable) {
            seg.push(sBar(xa, xb, gy(xa) + botClear + botRailH * 0.5, gy(xb) + botClear + botRailH * 0.5, botRailH, postSz * 0.7));
          }
          if (style === 'panel') {
            seg.push(tagRaw(sBar(xa + 0.015, xb - 0.015, gy(xa + 0.015) + (y0o + y1o) * 0.5, gy(xb - 0.015) + (y0o + y1o) * 0.5, Math.max(0.02, zone - 0.03), 0.014), 1));
          } else if (isBalusterLike) {
            const nBal = clamp(Math.floor((xb - xa) / balSpEff), 1, MAX_PICKETS);
            const pSz = Math.min(0.018, postSz * 0.4);
            const bh = Math.max(0.02, zone - Math.abs(m) * pSz - 4e-4);
            for (let q = 1; q <= nBal; q++) {
              const x = xa + ((xb - xa) * q) / (nBal + 1);
              seg.push(buildBalusterMember(x, gy(x) + (y0o + y1o) * 0.5, bh, pSz, balProf));
            }
          } else {
            const d = isCable ? 0.005 : Math.min(0.016, zone / (nBars * 2.5));
            for (let q = 0; q < nBars; q++) {
              const yo = isCable ? cab0 + q * cabGap : y0o + (zone * (q + 1)) / (nBars + 1);
              seg.push(sBar(xa, xb, gy(xa) + yo, gy(xb) + yo, d, d));
            }
          }
        }
        const th = Math.atan2(-(bz - az), bx - ax);
        for (const b of seg) xformRaw(b, ax, 0, az, th, 0, 0);
        parts.push(...seg);
      }
    }

    let pathLen = len;
    if (usePath) {
      pathLen = 0;
      for (let k = 0; k + 1 < path.length; k++) {
        pathLen += Math.hypot(path[k + 1][0] - path[k][0], path[k + 1][2] - path[k][2]);
      }
    }
    const p0: Vec3 = usePath ? path[0] : [-hL, 0, 0];
    const p1: Vec3 = usePath ? path[path.length - 1] : [hL, 0, 0];
    const pa: Vec3 = usePath ? path[1] : p1;
    const pb: Vec3 = usePath ? path[path.length - 2] : p0;
    return {
      parts,
      slotNames,
      style,
      length: r6(pathLen),
      height: h,
      bays,
      points: path.length,
      cornerPosts,
      transitionPosts,
      p0,
      p1,
      pa,
      pb,
      hasPath,
      collapsed,
      usePath,
    };
  }

  interface WallHandrailBuildResult {
    railParts: RawBufs[];
    ledParts: RawBufs[];
    length: number;
    brackets: number;
    points: number;
    profile: 'round' | 'square';
    diameter: number;
    wallClearance: number;
    returns: boolean;
    ledStrip: boolean;
    p0: Vec3;
    p1: Vec3;
    d0: Vec3;
    d1: Vec3;
  }

  // tslint:disable-next-line:no-any
  function buildWallHandrailParts(options: WallHandrailOptions, diagTarget?: any): WallHandrailBuildResult {
    const rawNormal = options?.wallNormal;
    if (
      !Array.isArray(rawNormal) ||
      rawNormal.length < 3 ||
      !Number.isFinite(rawNormal[0]) ||
      !Number.isFinite(rawNormal[1]) ||
      !Number.isFinite(rawNormal[2])
    ) {
      throw new RangeError('WallHandrailGeometry: wallNormal must be a finite [nx, ny, nz] vector');
    }
    const nhLen = Math.hypot(rawNormal[0], rawNormal[2]);
    if (nhLen <= 1e-6) {
      throw new RangeError('WallHandrailGeometry: wallNormal must have non-zero horizontal length');
    }
    const inNx = rawNormal[0] / nhLen;
    const inNz = rawNormal[2] / nhLen;

    const rawPath = options?.path;
    if (!Array.isArray(rawPath) || rawPath.length < 2) {
      throw new RangeError('WallHandrailGeometry: path requires 2..64 finite [x, y, z] points');
    }
    if (rawPath.length > 64) {
      kd(diagTarget, 'WallHandrailGeometry.path', 'path truncated to 64 points');
    }
    const pts: Vec3[] = [];
    let badPts = 0;
    for (const q of rawPath.slice(0, 64)) {
      if (Array.isArray(q) && q.length >= 3 && [0, 1, 2].every((i) => typeof q[i] === 'number' && Number.isFinite(q[i]))) {
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot(q[0] - prev[0], q[2] - prev[2]) > 0.01) {
          pts.push([q[0], q[1], q[2]]);
        }
      } else {
        badPts++;
      }
    }
    if (badPts > 0) kd(diagTarget, 'WallHandrailGeometry.path', 'non-finite path points skipped');
    if (pts.length < 2) {
      throw new RangeError('WallHandrailGeometry: path collapsed to fewer than 2 distinct points');
    }

    const profile: 'round' | 'square' = options.profile === 'square' ? 'square' : 'round';
    const isRound = profile === 'round';
    const diameter = clamp(num(options.diameter ?? options.width, 0.038), 0.02, 0.12);
    const r = diameter * 0.5;
    const wallClearance = clamp(num(options.wallClearance, 0.05), 0.02, 0.3);
    const bracketSpacing = clamp(num(options.bracketSpacing, 1.2), 0.3, 4.0);
    const hasReturns = options.returns !== false;
    const hasLed = options.ledStrip === true;
    const railOff = wallClearance + r;

    // Resolve horizontal wall normal per segment so straight runs honor wallNormal
    // exactly and multi-segment L/U hallway walls rotate cleanly around corners.
    const n = pts.length;
    const segT: Pt2[] = [];
    const segR: Pt2[] = [];
    const segLH: number[] = [];
    const segL3: number[] = [];
    const segSlope: number[] = [];
    for (let k = 0; k + 1 < n; k++) {
      const dx = pts[k + 1][0] - pts[k][0];
      const dy = pts[k + 1][1] - pts[k][1];
      const dz = pts[k + 1][2] - pts[k][2];
      const lh = Math.max(1e-6, Math.hypot(dx, dz));
      const tx = dx / lh, tz = dz / lh;
      segT.push([tx, tz]);
      segR.push([-tz, tx]);
      segLH.push(lh);
      segL3.push(Math.hypot(lh, dy));
      segSlope.push(dy / lh);
    }
    let sideSign = 0;
    for (let k = 0; k < segR.length; k++) {
      const dp = inNx * segR[k][0] + inNz * segR[k][1];
      if (Math.abs(dp) > 1e-4) {
        sideSign = dp >= 0 ? 1 : -1;
        break;
      }
    }
    if (sideSign === 0) {
      sideSign = 1;
      kd(diagTarget, 'WallHandrailGeometry.wallNormal', 'wallNormal is parallel to path; using perpendicular normal');
    }
    const segN: Pt2[] = segR.map(([rx, rz]) => [rx * sideSign, rz * sideSign]);

    // Offset rail centerline Q[0..n-1] with exact horizontal miters at wall corners
    const Q: Vec3[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (i === 0) {
        Q[i] = [p[0] + segN[0][0] * railOff, p[1], p[2] + segN[0][1] * railOff];
      } else if (i === n - 1) {
        Q[i] = [p[0] + segN[n - 2][0] * railOff, p[1], p[2] + segN[n - 2][1] * railOff];
      } else {
        const n0 = segN[i - 1], n1 = segN[i];
        let bx = n0[0] + n1[0], bz = n0[1] + n1[1];
        const bl = Math.hypot(bx, bz);
        if (bl < 1e-4) {
          Q[i] = [p[0] + n0[0] * railOff, p[1], p[2] + n0[1] * railOff];
        } else {
          bx /= bl; bz /= bl;
          const s = Math.min(2.4, 1 / Math.max(0.4, bx * n0[0] + bz * n0[1]));
          Q[i] = [p[0] + bx * railOff * s, p[1], p[2] + bz * railOff * s];
        }
      }
    }

    const railParts: RawBufs[] = [];
    const ledParts: RawBufs[] = [];
    const railRing = isRound ? makeCircleRing2D(r, 12) : makeSquareRing2D(r);
    const rosT = Math.min(0.006, wallClearance * 0.25);
    const rosR = Math.max(r + 0.008, 0.025);
    const rosRing = isRound ? makeCircleRing2D(rosR, 12) : makeSquareRing2D(rosR);
    const offPt = (p: Vec3, nx: number, nz: number, d: number, y = p[1]): Vec3 => [
      p[0] + nx * d,
      y,
      p[2] + nz * d,
    ];
    const hwTube = (a: Vec3, b: Vec3, ring: Pt2[]) =>
      railParts.push(buildSweptMiteredTube([a, b], ring, isRound, 1));

    // Swept handrail body (with optional ADA 90° mitered returns + flush wall rosettes)
    const sweepPts: Vec3[] = [];
    if (hasReturns) {
      const n0 = segN[0], nE = segN[n - 2];
      const retOff = rosT + 5e-4;
      hwTube(pts[0], offPt(pts[0], n0[0], n0[1], rosT), rosRing);
      hwTube(pts[n - 1], offPt(pts[n - 1], nE[0], nE[1], rosT), rosRing);
      sweepPts.push(offPt(pts[0], n0[0], n0[1], retOff), ...Q, offPt(pts[n - 1], nE[0], nE[1], retOff));
    } else {
      sweepPts.push(...Q);
    }
    railParts.push(buildSweptMiteredTube(sweepPts, railRing, isRound, 0));

    // Recessed underside LED emissive strip along Q[0..n-1] (inset cleanly from return elbows)
    const ledW = clamp(diameter * 0.3, 0.006, 0.014);
    const ledH = 0.004;
    if (hasLed) {
      const ledPts: Vec3[] = Q.map((q) => [q[0], q[1], q[2]]);
      const trimEnd = (a: Vec3, b: Vec3, dist: number): Vec3 => {
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        const l = Math.hypot(dx, dy, dz);
        const f = l > 1e-6 ? Math.min(0.25, dist / l) : 0;
        return [a[0] + dx * f, a[1] + dy * f, a[2] + dz * f];
      };
      const insetEnd = Math.max(0.015, r * 1.1);
      ledPts[0] = trimEnd(Q[0], Q[1], insetEnd);
      ledPts[n - 1] = trimEnd(Q[n - 1], Q[n - 2], insetEnd);
      const yL1 = -r - 5e-4;
      ledParts.push(
        buildSweptMiteredTube(
          ledPts,
          [[ledW * 0.5, yL1 - ledH], [ledW * 0.5, yL1], [-ledW * 0.5, yL1], [-ledW * 0.5, yL1 - ledH]],
          false,
          2,
        ),
      );
    }

    // Mounting brackets: wall rosette + horizontal standoff arm + vertical rise saddle.
    // Slim stem when ledStrip is enabled and clamp stemShift <= r - stemR - 1mm so stem
    // stays strictly inside the rail wall and never pierces a round cylinder.
    const stemD = hasLed ? Math.min(0.008, diameter * 0.24) : Math.min(0.012, diameter * 0.34);
    const stemR = stemD * 0.5;
    const brkRing = isRound ? makeCircleRing2D(stemR, 8) : makeSquareRing2D(stemR);
    const dropY = r * 1.5 + 0.048;
    const maxShift = Math.max(0, r - stemR - 0.001);
    const stemShift = hasLed ? Math.min(maxShift, ledW * 0.5 + stemR + 0.0015) : 0;
    const uClosest = Math.max(0, stemShift - stemR);
    const armTargetOff = railOff - stemShift;
    let brackets = 0;
    let totalLen = 0;
    for (let k = 0; k + 1 < n; k++) {
      const L3 = segL3[k];
      totalLen += L3;
      const inset = Math.min(L3 * 0.25, 0.18);
      const ts: number[] = [];
      if (L3 <= 2 * inset + 0.05) {
        ts.push(0.5);
      } else {
        const count = Math.max(2, Math.ceil((L3 - 2 * inset) / bracketSpacing) + 1);
        for (let bi = 0; bi < count; bi++) {
          ts.push((inset + ((L3 - 2 * inset) * bi) / (count - 1)) / L3);
        }
      }
      const [nx, nz] = segN[k];
      const slopeAbs = Math.abs(segSlope[k]);
      const invCos = Math.hypot(1, slopeAbs);
      const underChord = isRound ? Math.sqrt(Math.max(0, r * r - uClosest * uClosest)) : r;
      const rVert = underChord * invCos + slopeAbs * stemR;
      for (const t of ts) {
        brackets++;
        const anchor: Vec3 = [
          pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t,
          pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t,
          pts[k][2] + (pts[k + 1][2] - pts[k][2]) * t,
        ];
        const yArm = anchor[1] - dropY;
        const yStemBot = yArm + stemR + 4e-4;
        const yStemTop = anchor[1] - rVert - 5e-4;
        hwTube(offPt(anchor, nx, nz, 0, yArm), offPt(anchor, nx, nz, 0.008, yArm), rosRing);
        hwTube(offPt(anchor, nx, nz, 0.0085, yArm), offPt(anchor, nx, nz, armTargetOff + stemR, yArm), brkRing);
        if (yStemTop > yStemBot + 0.002) {
          const stP = offPt(anchor, nx, nz, armTargetOff, 0);
          railParts.push(
            tagRaw(
              isRound
                ? xformRaw(revolveClosedProfile([[0, yStemBot], [stemR, yStemBot], [stemR, yStemTop], [0, yStemTop]], 8), stP[0], 0, stP[2])
                : buildBox(stP[0], (yStemBot + yStemTop) * 0.5, stP[2], stemD, yStemTop - yStemBot, stemD),
              1,
            ),
          );
        }
      }
    }

    const dirH = (a: Vec3, b: Vec3): Vec3 => {
      const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      return [r6((b[0] - a[0]) / l), 0, r6((b[2] - a[2]) / l)];
    };
    return {
      railParts,
      ledParts,
      length: r6(totalLen),
      brackets,
      points: n,
      profile,
      diameter,
      wallClearance,
      returns: hasReturns,
      ledStrip: hasLed,
      p0: pts[0],
      p1: pts[n - 1],
      d0: dirH(pts[1], pts[0]),
      d1: dirH(pts[n - 2], pts[n - 1]),
    };
  }

  // Helper: build one straight flight along +Z (`z ∈ [0, steps * treadDepth]`, `y ∈ [0, steps * riserH]`)
  function buildFlight(
    steps: number,
    riserH: number,
    treadD: number,
    width: number,
    treadT: number,
    nosing: number,
    underside: StairUndersideStyle,
    waistThickness = 0.18,
    startDrop = 0,
    soffitMat = 0,
  ): RawBufs[] {
    const hW = width * 0.5;
    if (underside === 'solid' || underside === 'sloped') {
      // Build profile in (u = -z_along_run, v = y_up); extrude along X in [-hW, +hW].
      // With `axis = 'x'`, `mapPt(u, v, w) = [w, v, -u]`, so `u ∈ [-run, 0]` maps to `z ∈ [0, +run]`.
      const pts: Pt2[] = startDrop > 1e-4 ? [[0, -startDrop], [0, 0]] : [[0, 0]];
      for (let i = 0; i < steps; i++) {
        const zFront = -i * treadD;
        const zBack = -(i + 1) * treadD;
        const yTop = (i + 1) * riserH;
        if (nosing > 1e-4 && treadT < riserH * 0.85) {
          pts.push(
            [zFront, yTop - treadT],
            [zFront + nosing, yTop - treadT],
            [zFront + nosing, yTop],
            [zBack, yTop],
          );
        } else {
          pts.push([zFront, yTop], [zBack, yTop]);
        }
      }
      const totalRun = steps * treadD;
      const totalRise = steps * riserH;
      if (underside === 'sloped') {
        const invCos = Math.hypot(riserH, treadD) / Math.max(1e-6, treadD);
        const vWaist = waistThickness * invCos;
        const baseY = -startDrop;
        const endY = Math.max(baseY, totalRise - vWaist);
        pts.push([-totalRun, endY]);
        if (endY > baseY + 1e-4 && startDrop < vWaist - 1e-4) {
          const zJoin = ((vWaist - startDrop) * treadD) / Math.max(1e-6, riserH);
          if (zJoin > 1e-4 && zJoin < totalRun - 1e-4) {
            pts.push([-zJoin, baseY]);
          }
        }
        const solidBuf = extrudeProfile(pts, [], -hW, hW, 'x');
        if (soffitMat > 0) {
          // Local sloped soffit normal is (0, -cos θ, +sin θ) with ny < -0.1 and nz > 0.05;
          // nosing undersides and flat floor bases have nz ≈ 0 and stay on stair slot 0.
          return splitRawByPred(solidBuf, (_nx, ny, nz) => ny < -0.1 && nz > 0.05, 0, soffitMat);
        }
        return [solidBuf];
      }
      const waist = Math.max(riserH * 0.9, treadT * 2.2);
      pts.push([-totalRun, Math.max(0, totalRise - waist)]);
      if (totalRise - waist > 0.01) {
        pts.push([-Math.min(totalRun, treadD * 0.8), 0]);
      }
      return [extrudeProfile(pts, [], -hW, hW, 'x')];
    }

    // Open-riser floating treads + twin side stringer beams (`underside === 'stepped'`)
    const parts: RawBufs[] = [];
    const sThick = Math.min(0.05, width * 0.08);
    const innerW = Math.max(0.05, width - 2 * sThick - 0.002);
    for (let i = 0; i < steps; i++) {
      const yTop = (i + 1) * riserH;
      const zMid = (i + 0.5) * treadD;
      parts.push(
        buildBox(0, yTop - treadT * 0.5, zMid, innerW, treadT, treadD + nosing),
      );
    }
    const run = steps * treadD;
    const rise = steps * riserH;
    const beamH = Math.max(riserH * 1.15, 0.18);
    const stringerProfile: Pt2[] = [
      [0, 0],
      [0, Math.min(rise, beamH)],
      [-run, rise],
      [-run, Math.max(0, rise - beamH)],
    ];
    for (const side of [-1, 1]) {
      const x0 = side < 0 ? -hW : hW - sThick;
      parts.push(extrudeProfile(stringerProfile, [], x0, x0 + sThick, 'x'));
    }
    return [mergeRaw(parts)];
  }

  // Helper: build a watertight 90° diagonal kite-tread winder corner in local space
  // Entry edge at z = 0, x ∈ [-w/2, +w/2]; turns toward `turnDir * (+X)` exiting at x = turnDir * w/2, z ∈ [0, w].
  function buildWinder90(
    steps: number,
    y0: number,
    riserH: number,
    width: number,
    treadT: number,
    underside: StairUndersideStyle,
    turnDir: number,
    vWaist = 0.22,
    soffitMat = 0,
  ): RawBufs[] {
    const hW = width * 0.5;
    const px = turnDir * hW;
    const ox = -turnDir * hW;
    const oz = width;
    const angEps = 0.002;
    const rIn = Math.min(0.02, width * 0.03);
    const isSloped = underside === 'sloped';
    const waist =
      isSloped
        ? vWaist
        : underside === 'solid'
          ? Math.max(riserH * 1.35, treadT * 2.5)
          : treadT;
    const parts: RawBufs[] = [];
    const totalWRise = steps * riserH;
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * (Math.PI * 0.5) + angEps;
      const a1 = ((i + 1) / steps) * (Math.PI * 0.5) - angEps;
      const d0 = width / Math.max(Math.cos(a0), Math.sin(a0));
      const d1 = width / Math.max(Math.cos(a1), Math.sin(a1));
      const pIn0: Pt2 = [px - turnDir * rIn * Math.cos(a0), -(rIn * Math.sin(a0))];
      const pOut0: Pt2 = [px - turnDir * d0 * Math.cos(a0), -(d0 * Math.sin(a0))];
      const pOut1: Pt2 = [px - turnDir * d1 * Math.cos(a1), -(d1 * Math.sin(a1))];
      const pIn1: Pt2 = [px - turnDir * rIn * Math.cos(a1), -(rIn * Math.sin(a1))];
      const poly: Pt2[] = [pIn0, pOut0];
      if (a0 < Math.PI * 0.25 - 1e-4 && a1 > Math.PI * 0.25 + 1e-4) {
        poly.push([ox, -oz]);
      }
      poly.push(pOut1, pIn1);
      const yTop = y0 + (i + 1) * riserH;
      if (isSloped) {
        // Canonical mirror-symmetric convex kite fan from poly[0] so turn:left & turn:right
        // pick identical diagonals across the sloped bottom soffit (abs(volL - volR) < 1e-9).
        const m = poly.length;
        const flip = turnDir < 0;
        const botYAt = (pt: Pt2): number => {
          const ang = clamp(Math.atan2(-pt[1], (px - pt[0]) * turnDir), 0, Math.PI * 0.5);
          return Math.min(yTop - 0.02, Math.max(0, y0 + (ang / (Math.PI * 0.5)) * totalWRise - waist));
        };
        const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
        const sofPos: number[] = [], sofNrm: number[] = [], sofUv: number[] = [], sofIdx: number[] = [];
        for (const pt of poly) {
          pos.push(pt[0], yTop, -pt[1]);
          nrm.push(0, 1, 0);
          uv.push(pt[0], pt[1]);
        }
        for (let ti = 1; ti + 1 < m; ti++) {
          const i1 = flip ? ti + 1 : ti;
          const i2 = flip ? ti : ti + 1;
          idx.push(0, i1, i2);
          // Reversed winding for downward outward soffit normal
          const pa = poly[0], pb = poly[i2], pc = poly[i1];
          const A: Vec3 = [pa[0], botYAt(pa), -pa[1]];
          const B: Vec3 = [pb[0], botYAt(pb), -pb[1]];
          const C: Vec3 = [pc[0], botYAt(pc), -pc[1]];
          const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
          const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
          let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          const nl = Math.hypot(nx, ny, nz);
          if (nl > 1e-12) {
            nx /= nl; ny /= nl; nz /= nl;
            const sBase = (sofPos.length / 3) | 0;
            sofPos.push(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2]);
            for (let k = 0; k < 3; k++) sofNrm.push(nx, ny, nz);
            sofUv.push(pa[0], pa[1], pb[0], pb[1], pc[0], pc[1]);
            sofIdx.push(sBase, sBase + 1, sBase + 2);
          }
        }
        let perim = 0;
        for (let ei = 0; ei < m; ei++) {
          const ea = poly[ei];
          const eb = poly[(ei + 1) % m];
          const el = Math.hypot(eb[0] - ea[0], eb[1] - ea[1]);
          if (el <= 1e-8) continue;
          const aB: Vec3 = [ea[0], botYAt(ea), -ea[1]];
          const bB: Vec3 = [eb[0], botYAt(eb), -eb[1]];
          const bT: Vec3 = [eb[0], yTop, -eb[1]];
          const aT: Vec3 = [ea[0], yTop, -ea[1]];
          const vh = yTop - Math.min(aB[1], bB[1]);
          if (flip) emitFlatQuad(pos, nrm, uv, idx, bB, aB, aT, bT, perim, perim + el, 0, vh);
          else emitFlatQuad(pos, nrm, uv, idx, aB, bB, bT, aT, perim, perim + el, 0, vh);
          perim += el;
        }
        parts.push({pos, nrm, uv, idx, mat: 0});
        if (sofIdx.length > 0) {
          parts.push({pos: sofPos, nrm: sofNrm, uv: sofUv, idx: sofIdx, mat: soffitMat});
        }
      } else {
        const yBot = Math.min(yTop - 0.01, Math.max(0, yTop - waist));
        parts.push(extrudeProfile(poly, [], yBot, yTop, 'y'));
      }
    }
    return parts;
  }

  // Helper: continuous smooth watertight helical soffit spine beneath spiral stair treads
  function buildSpiralSlopedSoffit(
    steps: number,
    rise: number,
    totalAng: number,
    r0: number,
    r1: number,
    treadT: number,
    vWaist: number,
    turnDir: number,
    soffitMat: number,
  ): RawBufs[] {
    if (r1 <= r0 + 0.02) return [];
    const sub = 3;
    const N = Math.max(12, steps * sub);
    const riserH = rise / steps;
    const minFloorTop = Math.min(0.025, Math.max(0.006, riserH - treadT - 0.002));
    const minThick = Math.min(0.015, minFloorTop * 0.6);
    const ib: Vec3[] = new Array(N + 1);
    const ob: Vec3[] = new Array(N + 1);
    const ot: Vec3[] = new Array(N + 1);
    const it: Vec3[] = new Array(N + 1);
    for (let k = 0; k <= N; k++) {
      const t = k / N;
      const a = turnDir * t * totalAng;
      const ca = Math.cos(a), sa = Math.sin(a);
      const yTop = Math.max(minFloorTop, (t - 0.08 / steps) * rise - treadT - 0.001);
      const yBot = Math.min(yTop - minThick, Math.max(0, t * rise - vWaist));
      ib[k] = [r0 * ca, yBot, -r0 * sa];
      ob[k] = [r1 * ca, yBot, -r1 * sa];
      ot[k] = [r1 * ca, yTop, -r1 * sa];
      it[k] = [r0 * ca, yTop, -r0 * sa];
    }
    const body: RawBufs = {pos: [], nrm: [], uv: [], idx: [], mat: 0};
    const sof: RawBufs = {pos: [], nrm: [], uv: [], idx: [], mat: soffitMat};
    const flip = turnDir < 0;
    const emitQ = (t: RawBufs, a: Vec3, b: Vec3, c: Vec3, d: Vec3, u0: number, u1: number, v0: number, v1: number) =>
      emitFlatQuad(t.pos, t.nrm, t.uv, t.idx, a, flip ? d : b, c, flip ? b : d, u0, u1, v0, v1);
    const wRad = r1 - r0;
    let sAcc = 0;
    const rMid = (r0 + r1) * 0.5;
    for (let k = 0; k < N; k++) {
      const sNext = sAcc + Math.hypot((totalAng / N) * rMid, riserH / sub);
      const hAvg = ((ot[k][1] - ob[k][1]) + (ot[k + 1][1] - ob[k + 1][1])) * 0.5;
      emitQ(body, ob[k], ob[k + 1], ot[k + 1], ot[k], sAcc, sNext, 0, hAvg);
      emitQ(body, ib[k + 1], ib[k], it[k], it[k + 1], sAcc, sNext, 0, hAvg);
      emitQ(body, it[k], ot[k], ot[k + 1], it[k + 1], 0, wRad, sAcc, sNext);
      emitQ(sof, ob[k], ib[k], ib[k + 1], ob[k + 1], 0, wRad, sAcc, sNext);
      sAcc = sNext;
    }
    emitQ(body, ib[0], ob[0], ot[0], it[0], 0, wRad, 0, ot[0][1] - ob[0][1]);
    emitQ(body, ob[N], ib[N], it[N], ot[N], 0, wRad, 0, ot[N][1] - ob[N][1]);
    return [body, sof].filter((b) => b.idx.length > 0);
  }

  // Helper: build watertight guardrail posts + sloped/level top handrail between two 3D points
  function buildRailingRun(
    p0: [number, number, number],
    p1: [number, number, number],
    railH: number,
    parts: RawBufs[],
  ): void {
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const dz = p1[2] - p0[2];
    const L = Math.hypot(dx, dz);
    if (L < 0.04) return;
    const barW = 0.04;
    const barH = 0.04;
    const postW = 0.032;
    const postInset = Math.min(0.18, 0.028 / L);
    const nSegs = Math.max(1, Math.min(32, Math.ceil(L / 1.0)));
    const ph = Math.max(0.1, railH - barH * 0.5 - 0.002);
    for (let k = 0; k <= nSegs; k++) {
      const t = postInset + (k / nSegs) * (1 - 2 * postInset);
      parts.push(
        buildBox(
          p0[0] + dx * t,
          p0[1] + dy * t + 0.001 + ph * 0.5,
          p0[2] + dz * t,
          postW,
          ph,
          postW,
        ),
      );
    }
    const barInset = Math.min(0.12, 0.006 / L);
    const ax = p0[0] + dx * barInset;
    const ay = p0[1] + dy * barInset;
    const az = p0[2] + dz * barInset;
    const bx = p0[0] + dx * (1 - barInset);
    const by = p0[1] + dy * (1 - barInset);
    const bz = p0[2] + dz * (1 - barInset);
    const bL = Math.hypot(bx - ax, bz - az);
    if (bL < 0.01) return;
    const rotY = Math.atan2(bx - ax, bz - az);
    const barPts: Pt2[] = [
      [0, ay + railH - barH * 0.5],
      [0, ay + railH + barH * 0.5],
      [-bL, by + railH + barH * 0.5],
      [-bL, by + railH - barH * 0.5],
    ];
    parts.push(
      xformRaw(
        extrudeProfile(barPts, [], -barW * 0.5, barW * 0.5, 'x'),
        ax,
        0,
        az,
        rotY,
      ),
    );
  }

  // --- 2. StaircaseGeometry ---
  class StaircaseGeometry extends BufferGeometry {
    constructor(options: StaircaseOptions = {}) {
      super();
      vOpt(
        'StaircaseGeometry',
        options,
        'mode turn rise height width treadDepth maxRiserHeight treadThickness nosing solid underside waistThickness landingDepth flightGap turns innerRadius flights winderSteps topLanding railings railingHeight railingStyle leftRailing rightRailing origin',
        {
          mode: 'straight l-shape u-shape spiral multi-flight winder-l winder-u',
          turn: 'left right',
          underside: 'solid sloped stepped',
          railingStyle: _eRail,
          origin: 'floor center',
        },
        this,
      );
      const validSideStyles = new Set(_dSideRail.style.split(' '));
      const defaultRailStyle: RailingStyle =
        options.railingStyle && validSideStyles.has(options.railingStyle) && options.railingStyle !== 'none' && options.railingStyle !== 'wall-handrail'
          ? options.railingStyle
          : 'baluster';
      const resolveSideSpec = (
        rawSide: boolean | StairSideRailingSpec | undefined,
        sideLabel: string,
      ): StairSideRailingConfig | null => {
        if (rawSide === false || rawSide === 'none') return null;
        if (rawSide === undefined) {
          return options.railings === true ? {style: defaultRailStyle} : null;
        }
        if (rawSide === true) return {style: defaultRailStyle};
        if (typeof rawSide === 'string') {
          if (!validSideStyles.has(rawSide)) {
            kd(this, `StaircaseGeometry.${sideLabel}`, `invalid railing style "${rawSide}"`);
            return {style: defaultRailStyle};
          }
          return rawSide === 'none' ? null : {style: rawSide as StairSideRailingStyle};
        }
        if (typeof rawSide === 'object' && rawSide !== null) {
          vOpt(`StaircaseGeometry.${sideLabel}`, rawSide, _kSideRail, _dSideRail, this);
          const st = rawSide.style ?? defaultRailStyle;
          if (st === 'none') return null;
          return {...rawSide, style: validSideStyles.has(st) ? st : defaultRailStyle};
        }
        return null;
      };

      const hasFlights =
        Array.isArray(options.flights) && options.flights.length > 0;
      const mode = options.mode ?? (hasFlights ? 'multi-flight' : 'straight');
      const turnDir = options.turn === 'left' ? -1 : 1;
      const rise = clamp(num(options.rise ?? options.height, 2.8), 0.2, 30);
      const width = clamp(num(options.width, 1.0), 0.3, 8);
      const spec = codeStairSpec(rise, {
        maxRiserHeight: options.maxRiserHeight,
        treadDepth: options.treadDepth,
      });
      const treadT = clamp(
        num(options.treadThickness, 0.04),
        0.015,
        spec.riserHeight * 0.8,
      );
      const nosing = clamp(
        num(options.nosing, 0.02),
        0,
        spec.treadDepth * 0.25,
      );
      const underside: StairUndersideStyle =
        options.underside === 'solid' ||
        options.underside === 'sloped' ||
        options.underside === 'stepped'
          ? options.underside
          : options.solid === false
            ? 'stepped'
            : 'solid';
      const isSloped = underside === 'sloped';
      const waistThickness = clamp(num(options.waistThickness, 0.18), 0.08, 0.45);
      const origin = options.origin ?? 'floor';
      const addRailings = options.railings === true;
      const hasCustomRail =
        options.railingStyle !== undefined ||
        options.leftRailing !== undefined ||
        options.rightRailing !== undefined;
      const useLegacyRail = addRailings && !hasCustomRail;
      const leftSpec = useLegacyRail ? {style: 'baluster' as StairSideRailingStyle} : resolveSideSpec(options.leftRailing, 'leftRailing');
      const rightSpec = useLegacyRail ? {style: 'baluster' as StairSideRailingStyle} : resolveSideSpec(options.rightRailing, 'rightRailing');
      const railH = clamp(num(options.railingHeight, 0.95), 0.4, 1.5);
      const topLandD =
        options.topLanding === true
          ? width
          : typeof options.topLanding === 'number' && options.topLanding > 0
            ? clamp(options.topLanding, 0.4, 6)
            : 0;
      const railOff = Math.max(0.05, width * 0.5 - 0.04);

      const slotNames: string[] = ['stair'];
      const getSlotIdx = (name: string): number => {
        let i = slotNames.indexOf(name);
        if (i < 0) {
          i = slotNames.length;
          slotNames.push(name);
        }
        return i;
      };
      const soffitMat = isSloped ? getSlotIdx('soffit') : 0;
      const needGroups = isSloped || hasCustomRail;

      const lThick = (y: number, vW: number, tT = treadT): number =>
        isSloped ? Math.min(y, vW) : Math.min(y, Math.max(tT * 3, 0.16));

      const addLandingBox = (
        cx: number,
        cy: number,
        cz: number,
        sx: number,
        sy: number,
        sz: number,
        out: RawBufs[],
        tx = 0,
        tz = 0,
        rotY = 0,
      ): void => {
        const box = buildBox(cx, cy, cz, sx, sy, sz);
        const list = isSloped && soffitMat > 0 ? splitRawByPred(box, (_nx, ny) => ny < -0.9, 0, soffitMat) : [box];
        for (const sp of list) out.push(rotY !== 0 || tx !== 0 || tz !== 0 ? xformRaw(sp, tx, 0, tz, rotY) : sp);
      };

      const appliesToFlight = (sp: StairSideRailingConfig | null, fi: number): boolean =>
        Boolean(sp) && (!Array.isArray(sp!.flights) || sp!.flights.includes(fi));

      const isGlassBase = (sp: StairSideRailingConfig): boolean =>
        sp.style === 'glass' && sp.mountStyle !== 'standoff';

      const glassCurbW = (sp: StairSideRailingConfig): number => {
        const gt = clamp(num(sp.glassThickness, 0.012), 0.006, 0.03);
        return sp.mountStyle === 'channel' ? Math.max(0.055, gt + 0.04) + 0.008 : 0.072;
      };

      const sideOffsetFor = (sp: StairSideRailingConfig, maxOut?: number): number => {
        if (sp.style === 'wall-handrail') return width * 0.5;
        if (sp.style === 'pony-wall') {
          const wt = clamp(num(sp.wallThickness, 0.12), 0.04, Math.min(0.45, width * 0.28));
          return Math.max(0.05, width * 0.5 - wt * 0.5 - 0.008);
        }
        if (sp.style === 'glass') {
          if (sp.mountStyle === 'standoff') {
            const gt = clamp(num(sp.glassThickness, 0.012), 0.006, 0.03);
            const out = 0.041 + gt * 0.5;
            return width * 0.5 + (maxOut !== undefined ? Math.min(out, maxOut) : out);
          }
          return Math.max(0.05, width * 0.5 - glassCurbW(sp) * 0.5 - 0.008);
        }
        return railOff;
      };

      const edgeInsetFor = (sp: StairSideRailingConfig): number => width * 0.5 - sideOffsetFor(sp);

      const flightRailPts = (
        sp: StairSideRailingConfig,
        fSteps: number,
        fRiserH: number,
        fTreadD: number,
        fRun: number,
        side: number,
        xOff: number,
        poseFn: (lx: number, ly: number, lz: number) => Vec3,
        out: RawBufs[],
        continuesToWinder: boolean,
        startExposed: boolean,
      ): Vec3[] => {
        const fRise = fSteps * fRiserH;
        if (isGlassBase(sp)) {
          const z0 = 0.008;
          const yOff = 0.001;
          if (fSteps <= 1) {
            return [poseFn(side * xOff, fRise + yOff, z0), poseFn(side * xOff, fRise + yOff, fRun)];
          }
          const slope = fRiserH / Math.max(1e-4, fTreadD);
          const zN = continuesToWinder ? fRun : (fSteps - 1) * fTreadD;
          const y0 = fRiserH + slope * z0;
          const yN = continuesToWinder ? fRise + fRiserH : fRise;
          // Closed stringer curb filling step notches beneath sloped channel/spigot mounts
          out.push(
            buildMiteredPolylineWall(
              [poseFn(side * xOff, y0, z0), poseFn(side * xOff, yN, zN)],
              glassCurbW(sp) * 0.5,
              (y) => y - fRiserH,
              (y) => y,
              0,
              0,
            ),
          );
          const pts: Vec3[] = [
            poseFn(side * xOff, y0 + yOff, z0),
            poseFn(side * xOff, yN + yOff, zN),
          ];
          if (!continuesToWinder && fRun - zN > 0.005) {
            pts.push(poseFn(side * xOff, yN + yOff, fRun));
          }
          return pts;
        }
        if ((sp.style === 'pony-wall' || sp.style === 'glass') && startExposed) {
          const z0 = 0.008;
          const y0 = (fRiserH / Math.max(1e-4, fTreadD)) * z0;
          return [poseFn(side * xOff, y0, z0), poseFn(side * xOff, fRise, fRun)];
        }
        return [poseFn(side * xOff, 0, 0), poseFn(side * xOff, fRise, fRun)];
      };

      const emitSideRailing = (
        sp: StairSideRailingConfig,
        pathPts: Vec3[],
        wallNormalHint: Vec3,
        out: RawBufs[],
        maxCapOverhang?: number,
      ): void => {
        if (pathPts.length < 2) return;
        if (useLegacyRail) {
          for (let i = 0; i + 1 < pathPts.length; i++) buildRailingRun(pathPts[i], pathPts[i + 1], railH, out);
          return;
        }
        if (sp.style === 'wall-handrail') {
          const whH = clamp(num(sp.height ?? options.railingHeight, 0.9), 0.4, 1.5);
          const res = buildWallHandrailParts(
            {
              ...sp,
              path: pathPts.map((p) => [p[0], p[1] + whH, p[2]] as Vec3),
              wallNormal: wallNormalHint,
              diameter: sp.diameter ?? sp.width,
            },
            this,
          );
          const mRail = getSlotIdx('rail');
          const mHw = getSlotIdx('hardware');
          for (const rp of res.railParts) {
            rp.mat = (rp.mat ?? 0) === 0 ? mRail : mHw;
            out.push(rp);
          }
          if (res.ledParts.length > 0) {
            const mLed = getSlotIdx('emissive');
            for (const lp of res.ledParts) { lp.mat = mLed; out.push(lp); }
          }
          return;
        }
        const wt = sp.style === 'pony-wall'
          ? clamp(num(sp.wallThickness, 0.12), 0.04, Math.min(0.45, width * 0.28))
          : sp.wallThickness;
        const capOv = sp.style === 'pony-wall' && maxCapOverhang !== undefined
          ? Math.min(num(sp.capOverhang, 0.02), maxCapOverhang)
          : sp.capOverhang;
        let sSide: 1 | -1 = -1;
        if (sp.style === 'glass' && sp.mountStyle === 'standoff') {
          for (let k = 0; k + 1 < pathPts.length; k++) {
            const dx = pathPts[k + 1][0] - pathPts[k][0], dz = pathPts[k + 1][2] - pathPts[k][2];
            const lh = Math.hypot(dx, dz);
            if (lh > 1e-4) {
              const dp = wallNormalHint[0] * (-dz / lh) + wallNormalHint[2] * (dx / lh);
              if (Math.abs(dp) > 1e-4) { sSide = dp >= 0 ? 1 : -1; break; }
            }
          }
        }
        const res = buildRailingParts(
          {
            ...sp,
            style: sp.style as RailingStyle,
            path: pathPts,
            height: sp.height ?? railH,
            wallThickness: wt,
            capOverhang: capOv,
          },
          this,
          sSide,
        );
        for (const rp of res.parts) {
          rp.mat = getSlotIdx(res.slotNames[rp.mat ?? 0] ?? 'frame');
          out.push(rp);
        }
      };

      const frames: Record<string, StairFrame> = {};
      const mkFrame = (
        px: number,
        py: number,
        pz: number,
        nx: number,
        nz: number,
      ): StairFrame => {
        const nl = Math.hypot(nx, nz) || 1;
        return {
          position: [px, py, pz],
          normal: [nx / nl, 0, nz / nl],
          up: [0, 1, 0],
        };
      };
      const posePt = (
        cx: number,
        y: number,
        cz: number,
        h: number,
        lx: number,
        ly: number,
        lz: number,
      ): Vec3 => {
        const c = Math.cos(h);
        const s = Math.sin(h);
        return [cx + lx * c + lz * s, y + ly, cz - lx * s + lz * c];
      };
      const poseDir = (h: number, lx: number, lz: number): Vec3 => {
        const c = Math.cos(h);
        const s = Math.sin(h);
        return [lx * c + lz * s, 0, -lx * s + lz * c];
      };

      let totalSteps = spec.steps;
      let riserHeight = spec.riserHeight;
      let ibcCompliant = spec.ibcCompliant;
      const parts: RawBufs[] = [];

      if (mode === 'spiral') {
        const rIn = clamp(num(options.innerRadius, 0.1), 0.04, 4);
        const rOut = rIn + width;
        const turns = clamp(num(options.turns, 0.75), 0.25, 4);
        const totalAng = turns * TAU;
        const stepAng = totalAng / spec.steps;
        const outerSpec = turnDir > 0
          ? (rightSpec ?? (options.rightRailing === undefined ? leftSpec : null))
          : (leftSpec ?? (options.leftRailing === undefined ? rightSpec : null));
        parts.push(
          revolveClosedProfile(
            [
              [0, 0],
              [rIn, 0],
              [rIn, rise + 0.95],
              [0, rise + 0.95],
            ],
            24,
          ),
        );
        const rStepIn = rIn + 0.002;
        const sweep = stepAng * 1.08;
        const arcSegs = 6;
        const railPts: Vec3[] = [];
        const rRail = outerSpec
          ? outerSpec.style === 'wall-handrail'
            ? rOut - 0.012
            : rOut - edgeInsetFor(outerSpec)
          : rOut - 0.04;
        for (let i = 0; i < spec.steps; i++) {
          const a0 = turnDir > 0 ? i * stepAng : -(i * stepAng + sweep);
          const a1 = a0 + sweep;
          const sector: Pt2[] = [];
          for (let k = 0; k <= arcSegs; k++) {
            const a = a0 + ((a1 - a0) * k) / arcSegs;
            sector.push([rOut * Math.cos(a), rOut * Math.sin(a)]);
          }
          for (let k = arcSegs; k >= 0; k--) {
            const a = a0 + ((a1 - a0) * k) / arcSegs;
            sector.push([rStepIn * Math.cos(a), rStepIn * Math.sin(a)]);
          }
          const yTop = (i + 1) * spec.riserHeight;
          parts.push(extrudeProfile(sector, [], yTop - treadT, yTop, 'y'));
        }
        const aEnd = turnDir > 0 ? spec.steps * stepAng : -spec.steps * stepAng;
        const urX = Math.cos(aEnd);
        const urV = Math.sin(aEnd);
        const utX = -turnDir * urV;
        const utV = turnDir * urX;
        const hasOuter = Boolean(outerSpec && appliesToFlight(outerSpec, 0));
        if (hasOuter && outerSpec) {
          const yOff = isGlassBase(outerSpec) ? 0.001 : 0;
          const nArc = clamp(
            Math.max(spec.steps, Math.ceil(totalAng / (Math.PI / 9))),
            2,
            topLandD > 0 ? 54 : 58,
          );
          const aStart = turnDir * (stepAng * 0.25);
          const aStop = topLandD > 0 ? aEnd : turnDir * (totalAng - stepAng * 0.25);
          for (let k = 0; k <= nArc; k++) {
            const t = k / nArc;
            const a = aStart + (aStop - aStart) * t;
            const y = spec.riserHeight + (rise - spec.riserHeight) * t + yOff;
            railPts.push([rRail * Math.cos(a), y, -rRail * Math.sin(a)]);
          }
        }
        const rMid = rIn + width * 0.5;
        if (isSloped) {
          const runStep = Math.max(0.15, stepAng * rMid);
          const vWaistSp = waistThickness * (Math.hypot(spec.riserHeight, runStep) / runStep);
          parts.push(
            ...buildSpiralSlopedSoffit(
              spec.steps,
              rise,
              totalAng,
              rStepIn + 0.004,
              rOut - 0.006,
              treadT,
              vWaistSp,
              turnDir,
              soffitMat,
            ),
          );
        }
        frames.bottom = mkFrame(rMid, 0, 0, 0, -turnDir);
        if (topLandD > 0) {
          const landT = isSloped
            ? Math.min(rise, Math.max(waistThickness, treadT * 2))
            : Math.min(rise, Math.max(treadT * 2, 0.12));
          const off = 0.002;
          const poly: Pt2[] = [
            [rStepIn * urX + off * utX, rStepIn * urV + off * utV],
            [rOut * urX + off * utX, rOut * urV + off * utV],
            [rOut * urX + (off + topLandD) * utX, rOut * urV + (off + topLandD) * utV],
            [rStepIn * urX + (off + topLandD) * utX, rStepIn * urV + (off + topLandD) * utV],
          ];
          const landBuf = extrudeProfile(poly, [], rise - landT, rise, 'y');
          parts.push(...(isSloped && soffitMat > 0 ? splitRawByPred(landBuf, (_nx, ny) => ny < -0.9, 0, soffitMat) : [landBuf]));
          const topU = rMid * urX + (off + topLandD * 0.5) * utX;
          const topV = rMid * urV + (off + topLandD * 0.5) * utV;
          frames.top = mkFrame(topU, rise, -topV, utX, -utV);
          if (hasOuter && outerSpec) {
            const yOff = isGlassBase(outerSpec) ? 0.001 : 0;
            railPts.push([rRail * urX + (off + topLandD) * utX, rise + yOff, -(rRail * urV + (off + topLandD) * utV)]);
          }
        } else {
          frames.top = mkFrame(rMid * urX, rise, -rMid * urV, utX, -utV);
        }
        if (hasOuter && outerSpec && railPts.length >= 2) {
          const rn0 = Math.hypot(railPts[0][0], railPts[0][2]) || 1;
          emitSideRailing(outerSpec, railPts, [-railPts[0][0] / rn0, 0, -railPts[0][2] / rn0], parts);
        }
      } else if (
        mode === 'multi-flight' ||
        mode === 'winder-l' ||
        mode === 'winder-u'
      ) {
        let plan: StairFlightSpec[];
        if (hasFlights) {
          plan = options.flights!.slice(0, 16).map((f) => ({
            steps: clamp(Math.round(num(f.steps, 4)), 1, MAX_ARCH_STEPS),
            turn: f.turn,
            corner: f.corner,
            landingDepth: f.landingDepth,
            winderSteps: f.winderSteps,
          }));
        } else if (mode === 'winder-l') {
          const k = clamp(Math.round(num(options.winderSteps, 3)), 2, 8);
          const rem = Math.max(2, spec.steps - k);
          const s1 = Math.max(1, Math.floor(rem / 2));
          const s2 = Math.max(1, rem - s1);
          plan = [
            {
              steps: s1,
              turn: turnDir < 0 ? 'left' : 'right',
              corner: 'winder',
              winderSteps: k,
            },
            {steps: s2},
          ];
        } else if (mode === 'winder-u') {
          const k = clamp(Math.round(num(options.winderSteps, 6)), 4, 12);
          const rem = Math.max(2, spec.steps - k);
          const s1 = Math.max(1, Math.floor(rem / 2));
          const s2 = Math.max(1, rem - s1);
          plan = [
            {
              steps: s1,
              turn: turnDir < 0 ? 'left' : 'right',
              corner: 'winder-180',
              winderSteps: k,
            },
            {steps: s2},
          ];
        } else {
          const s1 = Math.max(1, Math.floor(spec.steps / 3));
          const s2 = Math.max(1, Math.floor((spec.steps - s1) / 2));
          const s3 = Math.max(1, spec.steps - s1 - s2);
          const tName = turnDir < 0 ? 'left' : 'right';
          plan = [
            {steps: s1, turn: tName, corner: 'landing'},
            {steps: s2, turn: tName, corner: 'landing'},
            {steps: s3},
          ];
        }

        totalSteps = 0;
        for (let fi = 0; fi < plan.length; fi++) {
          totalSteps += plan[fi].steps;
          if (fi + 1 < plan.length) {
            const c = plan[fi].corner ?? 'landing';
            if (c === 'winder') {
              totalSteps += clamp(
                Math.round(num(plan[fi].winderSteps ?? options.winderSteps, 3)),
                2,
                8,
              );
            } else if (c === 'winder-180') {
              totalSteps += clamp(
                Math.round(num(plan[fi].winderSteps ?? options.winderSteps, 6)),
                4,
                12,
              );
            }
          }
        }
        totalSteps = Math.max(1, totalSteps);
        riserHeight = rise / totalSteps;
        const maxRiser = clamp(num(options.maxRiserHeight, 0.197), 0.1, 0.25);
        ibcCompliant = riserHeight <= maxRiser + 1e-6 && spec.treadDepth >= 0.254 - 1e-6;
        const effTreadT = clamp(treadT, 0.015, riserHeight * 0.8);
        const vWaistMF = waistThickness * (Math.hypot(riserHeight, spec.treadDepth) / spec.treadDepth);

        let cx = 0;
        let cy = 0;
        let cz = 0;
        let h = 0;
        let landingIdx = 0;
        let prevDrop = 0;
        frames.bottom = mkFrame(0, 0, 0, 0, 1);

        type SideRun = {pts: Vec3[]; nHint: Vec3};
        const sideRuns: [SideRun[], SideRun[]] = [[], []];
        const contSide: [boolean, boolean] = [false, false];
        const pushSideRun = (side: number, segPts: Vec3[], nHint: Vec3, forceBreak = false): void => {
          const list = sideRuns[side < 0 ? 0 : 1];
          const last = !forceBreak && list.length > 0 ? list[list.length - 1] : null;
          if (last) {
            const tail = last.pts[last.pts.length - 1];
            const head = segPts[0];
            if (Math.hypot(tail[0] - head[0], tail[2] - head[2]) <= 0.08 && Math.abs(tail[1] - head[1]) <= 0.05) {
              for (let i = 1; i < segPts.length; i++) {
                const prev = last.pts[last.pts.length - 1];
                const cur = segPts[i];
                if (Math.hypot(cur[0] - prev[0], cur[2] - prev[2]) > 0.004 || Math.abs(cur[1] - prev[1]) > 0.004) {
                  last.pts.push(cur);
                }
              }
              return;
            }
          }
          list.push({pts: segPts.slice(), nHint});
        };

        const emitWinderOuter = (
          fi: number,
          wtd: number,
          wRise: number,
          wx: number,
          wy: number,
          wz: number,
          wh: number,
        ): void => {
          const oSide = -wtd;
          const oSpec = oSide < 0 ? leftSpec : rightSpec;
          if (oSpec && appliesToFlight(oSpec, fi) && appliesToFlight(oSpec, fi + 1)) {
            const xOff = sideOffsetFor(oSpec);
            const eIn = edgeInsetFor(oSpec);
            const yBase = isGlassBase(oSpec) ? riserHeight + 0.001 : 0;
            pushSideRun(
              oSide,
              [
                posePt(wx, wy, wz, wh, oSide * xOff, yBase, 0),
                posePt(wx, wy, wz, wh, oSide * xOff, yBase + wRise * 0.5, width - eIn),
                posePt(wx, wy, wz, wh, wtd * (width * 0.5 + 0.002), yBase + wRise, width - eIn),
              ],
              poseDir(wh, -oSide, 0),
              false,
            );
            contSide[oSide < 0 ? 0 : 1] = true;
          }
        };

        for (let fi = 0; fi < plan.length; fi++) {
          const fl = plan[fi];
          const fSteps = fl.steps;
          const run = fSteps * spec.treadDepth;
          const fRise = fSteps * riserHeight;
          const nextCorner = fi + 1 < plan.length ? (fl.corner ?? 'landing') : null;
          const nextTurn = fl.turn ?? (turnDir < 0 ? 'left' : 'right');
          const nextTd = nextTurn === 'left' ? -1 : nextTurn === 'straight' ? 0 : 1;
          const nextWinderTd =
            nextCorner === 'winder' && nextTd !== 0
              ? nextTd
              : nextCorner === 'winder-180'
                ? nextTd === 0
                  ? turnDir
                  : nextTd
                : 0;

          const flightBufs = buildFlight(fSteps, riserHeight, spec.treadDepth, width, effTreadT, nosing, underside, waistThickness, isSloped ? prevDrop : 0, soffitMat);
          for (const fb of flightBufs) parts.push(xformRaw(fb, cx, cy, cz, h));
          const pf = (lx: number, ly: number, lz: number) => posePt(cx, cy, cz, h, lx, ly, lz);
          for (const side of [-1, 1]) {
            const sIdx = side < 0 ? 0 : 1;
            const isCont = contSide[sIdx];
            contSide[sIdx] = false;
            const sp = side < 0 ? leftSpec : rightSpec;
            if (sp && appliesToFlight(sp, fi)) {
              const xOff = sideOffsetFor(sp);
              const wCont = nextWinderTd !== 0 && side === -nextWinderTd;
              pushSideRun(
                side,
                flightRailPts(sp, fSteps, riserHeight, spec.treadDepth, run, side, xOff, pf, parts, wCont, !isCont),
                poseDir(h, -side, 0),
                !isCont,
              );
            }
          }
          const endPt = pf(0, fRise, run);
          cx = endPt[0];
          cy = endPt[1];
          cz = endPt[2];

          if (fi + 1 < plan.length) {
            const corner = fl.corner ?? 'landing';
            const td = nextTd;

            if (corner === 'winder' && td !== 0) {
              const k = clamp(
                Math.round(num(fl.winderSteps ?? options.winderSteps, 3)),
                2,
                8,
              );
              const wParts = buildWinder90(
                k,
                cy,
                riserHeight,
                width,
                effTreadT,
                underside,
                td,
                vWaistMF,
                soffitMat,
              );
              for (const wp of wParts) parts.push(xformRaw(wp, cx, 0, cz, h));
              const wRise = k * riserHeight;
              emitWinderOuter(fi, td, wRise, cx, cy, cz, h);
              const midPt = posePt(cx, cy, cz, h, 0, wRise * 0.5, width * 0.5);
              h += td * Math.PI * 0.5;
              frames[`landing_${landingIdx++}`] = mkFrame(
                midPt[0],
                midPt[1],
                midPt[2],
                Math.sin(h),
                Math.cos(h),
              );
              const exitPt = posePt(
                cx,
                cy,
                cz,
                h - td * Math.PI * 0.5,
                td * (width * 0.5 + 0.002),
                wRise,
                width * 0.5,
              );
              cx = exitPt[0];
              cy = exitPt[1];
              cz = exitPt[2];
              prevDrop = isSloped ? Math.min(cy, vWaistMF) : 0;
            } else if (corner === 'winder-180') {
              const td180 = td === 0 ? turnDir : td;
              const kTot = clamp(
                Math.round(num(fl.winderSteps ?? options.winderSteps, 6)),
                4,
                12,
              );
              const k1 = Math.floor(kTot / 2);
              const k2 = kTot - k1;
              for (const kSub of [k1, k2]) {
                const wParts = buildWinder90(
                  kSub,
                  cy,
                  riserHeight,
                  width,
                  effTreadT,
                  underside,
                  td180,
                  vWaistMF,
                  soffitMat,
                );
                for (const wp of wParts) parts.push(xformRaw(wp, cx, 0, cz, h));
                const wRise = kSub * riserHeight;
                emitWinderOuter(fi, td180, wRise, cx, cy, cz, h);
                const exitPt = posePt(
                  cx,
                  cy,
                  cz,
                  h,
                  td180 * (width * 0.5 + 0.002),
                  wRise,
                  width * 0.5,
                );
                cx = exitPt[0];
                cy = exitPt[1];
                cz = exitPt[2];
                h += td180 * Math.PI * 0.5;
              }
              frames[`landing_${landingIdx++}`] = mkFrame(
                cx,
                cy - k2 * riserHeight * 0.5,
                cz,
                Math.sin(h),
                Math.cos(h),
              );
              prevDrop = isSloped ? Math.min(cy, vWaistMF) : 0;
            } else {
              // Flat rectangular landing
              const landD = Math.max(width, num(fl.landingDepth ?? options.landingDepth, width));
              const landT = lThick(cy, vWaistMF, effTreadT);
              addLandingBox(0, cy - landT * 0.5, 0.001 + landD * 0.5, width, landT, landD, parts, cx, cz, h);
              const lMid = posePt(cx, cy, cz, h, 0, 0, 0.001 + landD * 0.5);
              if (td === 0) {
                for (const side of [-1, 1]) {
                  const sp = side < 0 ? leftSpec : rightSpec;
                  if (sp && appliesToFlight(sp, fi) && appliesToFlight(sp, fi + 1)) {
                    const xOff = sideOffsetFor(sp);
                    const gBase = isGlassBase(sp);
                    const yOff = gBase ? 0.001 : 0;
                    const zEnd = gBase ? 0.001 + landD - 0.006 : 0.002 + landD;
                    pushSideRun(side, [posePt(cx, cy, cz, h, side * xOff, yOff, 0), posePt(cx, cy, cz, h, side * xOff, yOff, zEnd)], poseDir(h, -side, 0), false);
                    contSide[side < 0 ? 0 : 1] = !gBase;
                  }
                }
              } else {
                const oSide = -td;
                const oSpec = oSide < 0 ? leftSpec : rightSpec;
                if (oSpec && appliesToFlight(oSpec, fi) && appliesToFlight(oSpec, fi + 1)) {
                  const xOff = sideOffsetFor(oSpec);
                  const eIn = edgeInsetFor(oSpec);
                  const gBase = isGlassBase(oSpec);
                  const yOff = gBase ? 0.001 : 0;
                  const zBack = 0.001 + landD - eIn;
                  const zF2 = 0.001 + landD * 0.5 + xOff;
                  const nonSq = Math.abs(zBack - zF2) > 0.02;
                  const xTurn = td * (width * 0.5 - eIn);
                  const lPts: Vec3[] = [posePt(cx, cy, cz, h, oSide * xOff, yOff, 0), posePt(cx, cy, cz, h, oSide * xOff, yOff, zBack)];
                  if (nonSq) lPts.push(posePt(cx, cy, cz, h, xTurn, yOff, zBack), posePt(cx, cy, cz, h, xTurn, yOff, zF2));
                  if (!nonSq || eIn >= 0) lPts.push(posePt(cx, cy, cz, h, gBase ? td * (width * 0.5 - 0.006) : td * (width * 0.5 + 0.002), yOff, zF2));
                  pushSideRun(oSide, lPts, poseDir(h, -oSide, 0), false);
                  contSide[oSide < 0 ? 0 : 1] = !gBase;
                }
              }
              if (td === 0) {
                frames[`landing_${landingIdx++}`] = mkFrame(
                  lMid[0],
                  lMid[1],
                  lMid[2],
                  Math.sin(h),
                  Math.cos(h),
                );
                const exitPt = posePt(cx, cy, cz, h, 0, 0, 0.002 + landD);
                cx = exitPt[0];
                cy = exitPt[1];
                cz = exitPt[2];
              } else {
                const nextH = h + td * Math.PI * 0.5;
                frames[`landing_${landingIdx++}`] = mkFrame(
                  lMid[0],
                  lMid[1],
                  lMid[2],
                  Math.sin(nextH),
                  Math.cos(nextH),
                );
                const exitPt = posePt(
                  cx,
                  cy,
                  cz,
                  h,
                  td * (width * 0.5 + 0.002),
                  0,
                  0.001 + landD * 0.5,
                );
                cx = exitPt[0];
                cy = exitPt[1];
                cz = exitPt[2];
                h = nextH;
              }
              prevDrop = isSloped ? landT : 0;
            }
          }
        }

        if (topLandD > 0) {
          const landT = lThick(cy, vWaistMF, effTreadT);
          addLandingBox(0, cy - landT * 0.5, 0.001 + topLandD * 0.5, width, landT, topLandD, parts, cx, cz, h);
          const lastFi = plan.length - 1;
          for (const side of [-1, 1]) {
            const sp = side < 0 ? leftSpec : rightSpec;
            if (sp && appliesToFlight(sp, lastFi)) {
              const xOff = sideOffsetFor(sp);
              const yOff = isGlassBase(sp) ? 0.001 : 0;
              pushSideRun(side, [posePt(cx, cy, cz, h, side * xOff, yOff, 0), posePt(cx, cy, cz, h, side * xOff, yOff, 0.001 + topLandD - edgeInsetFor(sp))], poseDir(h, -side, 0), false);
            }
          }
          const tMid = posePt(cx, cy, cz, h, 0, 0, 0.001 + topLandD * 0.5);
          frames.top = mkFrame(tMid[0], tMid[1], tMid[2], Math.sin(h), Math.cos(h));
        } else {
          frames.top = mkFrame(cx, cy, cz, Math.sin(h), Math.cos(h));
        }
        if (leftSpec) for (const r of sideRuns[0]) emitSideRailing(leftSpec, r.pts, r.nHint, parts);
        if (rightSpec) for (const r of sideRuns[1]) emitSideRailing(rightSpec, r.pts, r.nHint, parts);
      } else if (mode === 'l-shape' || mode === 'u-shape') {
        const s1 = Math.max(1, Math.floor(spec.steps / 2));
        const s2 = Math.max(1, spec.steps - s1);
        const landD = Math.max(width, num(options.landingDepth, width));
        const landY = s1 * spec.riserHeight;
        const vWaist = waistThickness * (Math.hypot(spec.riserHeight, spec.treadDepth) / spec.treadDepth);
        const landT = lThick(landY, vWaist);
        const topLandT = lThick(rise, vWaist);
        const run1 = s1 * spec.treadDepth;
        const run2 = s2 * spec.treadDepth;
        const f1Parts = buildFlight(s1, spec.riserHeight, spec.treadDepth, width, treadT, nosing, underside, waistThickness, 0, soffitMat);
        const f2Parts = buildFlight(s2, spec.riserHeight, spec.treadDepth, width, treadT, nosing, underside, waistThickness, isSloped ? landT : 0, soffitMat);
        const oSide = -turnDir;
        const iSide = turnDir;
        const oSpec = oSide < 0 ? leftSpec : rightSpec;
        const iSpec = iSide < 0 ? leftSpec : rightSpec;
        const emitTwoFlight = (
          sp: StairSideRailingConfig | null,
          side: number,
          r1: number,
          r2: number,
          p1: (lx: number, ly: number, lz: number) => Vec3,
          p2: (lx: number, ly: number, lz: number) => Vec3,
          topEndFn: (xOff: number, eIn: number, yOff: number) => Vec3,
          n0: Vec3,
          n1: Vec3,
          connectOuter?: (xOff: number, eIn: number, yOff: number, gBase: boolean) => {land: Vec3[]; resume?: Vec3},
          maxOut?: number,
          maxOv?: number,
        ): void => {
          if (!sp) return;
          const xOff = sideOffsetFor(sp, maxOut);
          const eIn = width * 0.5 - xOff;
          const gBase = isGlassBase(sp);
          const yOff = gBase ? 0.001 : 0;
          const has0 = appliesToFlight(sp, 0);
          const has1 = appliesToFlight(sp, 1);
          const mkF1 = () => flightRailPts(sp, s1, spec.riserHeight, spec.treadDepth, r1, side, xOff, p1, parts, false, true);
          const mkF2 = () => {
            const pts = flightRailPts(sp, s2, spec.riserHeight, spec.treadDepth, r2, side, xOff, p2, parts, false, true);
            if (topLandD > 0) pts.push(topEndFn(xOff, eIn, yOff));
            return pts;
          };
          if (connectOuter && has0 && has1) {
            const poly = mkF1();
            const conn = connectOuter(xOff, eIn, yOff, gBase);
            poly.push(...conn.land);
            if (gBase) {
              emitSideRailing(sp, poly, n0, parts, maxOv);
              emitSideRailing(sp, mkF2(), n1, parts, maxOv);
            } else {
              if (conn.resume) poly.push(conn.resume);
              poly.push(p2(side * xOff, rise - landY, r2));
              if (topLandD > 0) poly.push(topEndFn(xOff, eIn, 0));
              emitSideRailing(sp, poly, n0, parts, maxOv);
            }
          } else {
            if (has0) emitSideRailing(sp, mkF1(), n0, parts, maxOv);
            if (has1) emitSideRailing(sp, mkF2(), n1, parts, maxOv);
          }
        };
        if (mode === 'l-shape') {
          const f2X = turnDir * (width * 0.5 + 0.002);
          const f2Z = run1 + 0.001 + landD * 0.5;
          const h2 = turnDir * Math.PI * 0.5;
          for (const p of f1Parts) parts.push(p);
          addLandingBox(0, landY - landT * 0.5, run1 + 0.001 + landD * 0.5, width, landT, landD, parts);
          for (const p of f2Parts) parts.push(xformRaw(p, f2X, landY, f2Z, h2));
          frames.bottom = mkFrame(0, 0, 0, 0, 1);
          frames.landing_0 = mkFrame(0, landY, f2Z, turnDir, 0);
          const topX = f2X + turnDir * run2;
          if (topLandD > 0) {
            addLandingBox(0, rise - topLandT * 0.5, 0.001 + topLandD * 0.5, width, topLandT, topLandD, parts, topX, f2Z, h2);
            frames.top = mkFrame(topX + turnDir * (0.001 + topLandD * 0.5), rise, f2Z, turnDir, 0);
          } else {
            frames.top = mkFrame(topX, rise, f2Z, turnDir, 0);
          }
          const f1Pose = (lx: number, ly: number, lz: number): Vec3 => [lx, ly, lz];
          const f2Pose = (lx: number, ly: number, lz: number): Vec3 => posePt(f2X, landY, f2Z, h2, lx, ly, lz);
          emitTwoFlight(
            oSpec, oSide, run1, run2, f1Pose, f2Pose,
            (xOff, eIn, yOff) => posePt(topX, rise, f2Z, h2, oSide * xOff, yOff, 0.001 + topLandD - eIn),
            [-oSide, 0, 0], poseDir(h2, -oSide, 0),
            (xOff, eIn, yOff, gBase) => {
              const zBack = run1 + 0.001 + landD - eIn;
              const f2Start = f2Pose(oSide * xOff, yOff, 0);
              const nonSq = Math.abs(zBack - f2Start[2]) > 0.02;
              const xTurn = turnDir * (width * 0.5 - eIn);
              const land: Vec3[] = [[oSide * xOff, landY + yOff, zBack]];
              if (nonSq) land.push([xTurn, landY + yOff, zBack], [xTurn, landY + yOff, f2Start[2]]);
              if (gBase && (!nonSq || eIn >= 0)) land.push([turnDir * (width * 0.5 - 0.006), landY + yOff, f2Start[2]]);
              const resume = !gBase && (!nonSq || (eIn >= 0 && Math.abs(xTurn - f2Start[0]) > 0.005)) ? f2Start : undefined;
              return {land, resume};
            },
          );
          emitTwoFlight(
            iSpec, iSide, run1 - 0.002, run2 - 0.002, f1Pose,
            (lx, ly, lz) => posePt(f2X, landY, f2Z, h2, lx, ly, lz + 0.002),
            (xOff, eIn, yOff) => posePt(topX, rise, f2Z, h2, iSide * xOff, yOff, 0.001 + topLandD - eIn),
            [-iSide, 0, 0], poseDir(h2, -iSide, 0),
          );
        } else {
          const gap = clamp(num(options.flightGap, 0.12), 0.02, 2);
          const spanX = width * 2 + gap;
          const x1 = -turnDir * (width + gap) * 0.5;
          const x2 = turnDir * (width + gap) * 0.5;
          for (const p of f1Parts) parts.push(xformRaw(p, x1, 0, 0));
          addLandingBox(0, landY - landT * 0.5, run1 + 0.001 + landD * 0.5, spanX, landT, landD, parts);
          for (const p of f2Parts) parts.push(xformRaw(p, x2, landY, run1, Math.PI));
          frames.bottom = mkFrame(x1, 0, 0, 0, 1);
          frames.landing_0 = mkFrame(0, landY, run1 + 0.001 + landD * 0.5, 0, -1);
          const topZ = run1 - run2;
          if (topLandD > 0) {
            addLandingBox(x2, rise - topLandT * 0.5, topZ - 0.001 - topLandD * 0.5, width, topLandT, topLandD, parts);
            frames.top = mkFrame(x2, rise, topZ - 0.001 - topLandD * 0.5, 0, -1);
          } else {
            frames.top = mkFrame(x2, rise, topZ, 0, -1);
          }
          const f1Pose = (lx: number, ly: number, lz: number): Vec3 => [x1 + lx, ly, lz];
          const f2Pose = (lx: number, ly: number, lz: number): Vec3 => posePt(x2, landY, run1, Math.PI, lx, ly, lz);
          emitTwoFlight(
            oSpec, oSide, run1, run2, f1Pose, f2Pose,
            (xOff, eIn, yOff) => [x2 - oSide * xOff, rise + yOff, topZ - 0.001 - topLandD + eIn],
            [-oSide, 0, 0], [oSide, 0, 0],
            (xOff, eIn, yOff, gBase) => {
              const xOut1 = x1 + oSide * xOff, xOut2 = x2 - oSide * xOff;
              const lZ = run1 + 0.001 + landD - eIn;
              const land: Vec3[] = [[xOut1, landY + yOff, lZ], [xOut2, landY + yOff, lZ]];
              if (gBase) land.push([xOut2, landY + yOff, run1 + 0.006]);
              return {land, resume: gBase ? undefined : [xOut2, landY, run1]};
            },
          );
          const gtI = iSpec ? clamp(num(iSpec.glassThickness, 0.012), 0.006, 0.03) : 0.012;
          emitTwoFlight(
            iSpec, iSide, run1 - 0.002, run2 - 0.002, f1Pose,
            (lx, ly, lz) => posePt(x2, landY, run1 - 0.002, Math.PI, lx, ly, lz),
            (xOff, eIn, yOff) => [x2 - iSide * xOff, rise + yOff, topZ - 0.001 - topLandD + eIn],
            [-iSide, 0, 0], [iSide, 0, 0], undefined, gap * 0.5 - gtI * 0.5 - 0.012, 0.008 + gap * 0.4,
          );
        }
      } else {
        const vWaist = waistThickness * (Math.hypot(spec.riserHeight, spec.treadDepth) / spec.treadDepth);
        parts.push(...buildFlight(spec.steps, spec.riserHeight, spec.treadDepth, width, treadT, nosing, underside, waistThickness, 0, soffitMat));
        const totalRun = spec.steps * spec.treadDepth;
        frames.bottom = mkFrame(0, 0, 0, 0, 1);
        if (topLandD > 0) {
          const landT = lThick(rise, vWaist);
          addLandingBox(0, rise - landT * 0.5, totalRun + 0.001 + topLandD * 0.5, width, landT, topLandD, parts);
          frames.top = mkFrame(0, rise, totalRun + 0.001 + topLandD * 0.5, 0, 1);
        } else {
          frames.top = mkFrame(0, rise, totalRun, 0, 1);
        }
        const fPose = (lx: number, ly: number, lz: number): Vec3 => [lx, ly, lz];
        for (const side of [-1, 1]) {
          const sp = side < 0 ? leftSpec : rightSpec;
          if (sp && appliesToFlight(sp, 0)) {
            const xOff = sideOffsetFor(sp);
            const eIn = edgeInsetFor(sp);
            const yOff = isGlassBase(sp) ? 0.001 : 0;
            const poly = flightRailPts(sp, spec.steps, spec.riserHeight, spec.treadDepth, totalRun, side, xOff, fPose, parts, false, true);
            if (topLandD > 0) poly.push([side * xOff, rise + yOff, totalRun + 0.001 + topLandD - eIn]);
            emitSideRailing(sp, poly, [-side, 0, 0], parts);
          }
        }
      }

      let raw: RawBufs;
      let groups: RawGroup[] | undefined;
      if (needGroups && slotNames.length > 1) {
        const mg = mergeGrouped(parts);
        raw = mg.buf;
        groups = mg.groups;
      } else {
        raw = mergeRaw(parts);
      }

      if (origin === 'center' && raw.pos.length >= 3) {
        let minX = Infinity,
          minY = Infinity,
          minZ = Infinity;
        let maxX = -Infinity,
          maxY = -Infinity,
          maxZ = -Infinity;
        for (let i = 0; i < raw.pos.length; i += 3) {
          const x = raw.pos[i];
          const y = raw.pos[i + 1];
          const z = raw.pos[i + 2];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        const offX = -(minX + maxX) * 0.5;
        const offY = -(minY + maxY) * 0.5;
        const offZ = -(minZ + maxZ) * 0.5;
        xformRaw(raw, offX, offY, offZ);
        for (const k of Object.keys(frames)) {
          frames[k].position[0] += offX;
          frames[k].position[1] += offY;
          frames[k].position[2] += offZ;
        }
      }

      applyBuffers(
        this,
        raw,
        'StaircaseGeometry',
        {
          mode,
          turn: turnDir < 0 ? 'left' : 'right',
          underside,
          ...(isSloped ? {waistThickness} : {}),
          steps: totalSteps,
          riserHeight,
          treadDepth: spec.treadDepth,
          rise,
          width,
          ibcCompliant,
        },
        groups,
      );
      if (groups && slotNames.length > 1) {
        this.userData.materialSlots = slotNames;
      }
      this.userData.frames = frames;
    }
  }

  // --- 3. RoofGeometry ---
  class RoofGeometry extends BufferGeometry {
    constructor(options: RoofOptions = {}) {
      super();
      vOpt('RoofGeometry', options, 'style width depth length pitchDeg height overhang thickness fasciaHeight parapetThickness openSides solid origin', {style: 'gable hip shed mansard gambrel flat-parapet', origin: 'eave center'}, this);
      const style: RoofStyle = options.style ?? 'gable';
      const w = clamp(num(options.width, 6.0), 0.4, 100);
      const d = clamp(num(options.depth ?? options.length, 8.0), 0.4, 100);
      const ov = clamp(
        num(options.overhang, style === 'flat-parapet' ? 0 : 0.3),
        0,
        4,
      );
      const pitchDeg = clamp(num(options.pitchDeg, 30), 5, 75);
      const spanW = w + 2 * ov;
      const spanD = d + 2 * ov;
      const hW = spanW * 0.5;
      const hD = spanD * 0.5;
      const defaultH =
        style === 'flat-parapet'
          ? 0.9
          : hW * Math.tan((pitchDeg * Math.PI) / 180);
      const roofH = clamp(num(options.height, defaultH), 0.1, 40);
      const thick = clamp(
        num(options.thickness, 0.18),
        0.03,
        Math.min(roofH * 0.8, 1.5),
      );
      const fasciaH = clamp(num(options.fasciaHeight, thick), 0.03, 1.5);
      const solid = options.solid !== false;
      const origin = options.origin ?? 'eave';

      let raw: RawBufs;
      const openSideSet = new Set<'n' | 's' | 'e' | 'w'>();
      if (style === 'flat-parapet' && Array.isArray(options.openSides)) {
        for (const s of options.openSides) {
          const tok = String(s ?? '')
            .trim()
            .toLowerCase();
          if (tok === 'n' || tok === 'north' || tok === '-z') {
            openSideSet.add('n');
          } else if (tok === 's' || tok === 'south' || tok === '+z') {
            openSideSet.add('s');
          } else if (tok === 'e' || tok === 'east' || tok === '+x') {
            openSideSet.add('e');
          } else if (tok === 'w' || tok === 'west' || tok === '-x') {
            openSideSet.add('w');
          }
        }
      }
      if (style === 'flat-parapet') {
        const pT = clamp(
          num(
            options.parapetThickness,
            Math.min(0.24, Math.min(hW, hD) * 0.18),
          ),
          0.06,
          Math.min(hW, hD) * 0.45,
        );
        const deckSlab = buildBox(0, fasciaH * 0.5, 0, spanW, fasciaH, spanD);
        // Extrusion along 'y' maps (u = x, v = -z): S = -hD, E = +hW, N = +hD, W = -hW.
        const closed: [boolean, boolean, boolean, boolean] = [
          !openSideSet.has('s'),
          !openSideSet.has('e'),
          !openSideSet.has('n'),
          !openSideSet.has('w'),
        ];
        const closedCount = closed.filter(Boolean).length;
        const pY0 = fasciaH + 2e-4;
        const pY1 = fasciaH + roofH;
        const parts: RawBufs[] = [deckSlab];
        if (closedCount === 4) {
          const pOuter: Pt2[] = [
            [-hW, -hD],
            [hW, -hD],
            [hW, hD],
            [-hW, hD],
          ];
          const pHole: Pt2[] = [
            [-hW + pT, -hD + pT],
            [-hW + pT, hD - pT],
            [hW - pT, hD - pT],
            [hW - pT, -hD + pT],
          ];
          parts.push(extrudeProfile(pOuter, [pHole], pY0, pY1, 'y'));
        } else if (closedCount > 0) {
          const outerC: Pt2[] = [
            [-hW, -hD],
            [hW, -hD],
            [hW, hD],
            [-hW, hD],
          ];
          const innerC: Pt2[] = [
            [-hW + pT, -hD + pT],
            [hW - pT, -hD + pT],
            [hW - pT, hD - pT],
            [-hW + pT, hD - pT],
          ];
          // Inward unit normal for each CCW perimeter edge [S, E, N, W].
          const inN: Pt2[] = [
            [0, 1],
            [-1, 0],
            [0, -1],
            [1, 0],
          ];
          for (let e = 0; e < 4; e++) {
            if (!closed[e] || closed[(e + 3) & 3]) continue;
            let k = 0;
            while (k < 4 && closed[(e + k) & 3]) k++;
            const poly: Pt2[] = [];
            for (let j = 0; j <= k; j++) poly.push(outerC[(e + j) & 3]);
            const lastEdge = (e + k - 1) & 3;
            const endCorner = outerC[(e + k) & 3];
            poly.push([
              endCorner[0] + inN[lastEdge][0] * pT,
              endCorner[1] + inN[lastEdge][1] * pT,
            ]);
            for (let j = k - 1; j >= 1; j--) poly.push(innerC[(e + j) & 3]);
            const startCorner = outerC[e];
            poly.push([
              startCorner[0] + inN[e][0] * pT,
              startCorner[1] + inN[e][1] * pT,
            ]);
            parts.push(extrudeProfile(poly, [], pY0, pY1, 'y'));
          }
        }
        raw = mergeRaw(parts);
      } else if (style === 'gambrel') {
        const knX = hW * 0.58;
        const knY = fasciaH + roofH * 0.66;
        const topY = fasciaH + roofH;
        const eaveW = Math.min(thick, hW * 0.25);
        const xFoot = hW - eaveW;
        const xInKnee = Math.max(hW * 0.14, knX - eaveW * 0.6);
        const yOuterAtInKnee = topY - (topY - knY) * (xInKnee / knX);
        const yInKnee = clamp(
          knY - thick,
          0.02,
          Math.max(0.025, yOuterAtInKnee - 0.02),
        );
        const yInTop = clamp(
          topY - thick,
          yInKnee + 0.01,
          Math.max(yInKnee + 0.015, topY - 0.02),
        );
        const profile: Pt2[] = solid
          ? [
              [-hW, 0],
              [hW, 0],
              [hW, fasciaH],
              [knX, knY],
              [0, topY],
              [-knX, knY],
              [-hW, fasciaH],
            ]
          : [
              [-hW, 0],
              [-xFoot, 0],
              [-xInKnee, yInKnee],
              [0, yInTop],
              [xInKnee, yInKnee],
              [xFoot, 0],
              [hW, 0],
              [hW, fasciaH],
              [knX, knY],
              [0, topY],
              [-knX, knY],
              [-hW, fasciaH],
            ];
        raw = extrudeProfile(profile, [], -hD, hD, 'z');
      } else if (style === 'gable') {
        const topY = fasciaH + roofH;
        const eaveW = Math.min(thick, hW * 0.35);
        const yInTop = clamp(
          topY - Math.max(thick, fasciaH),
          0.02,
          Math.max(0.025, topY - 0.02),
        );
        const profile: Pt2[] = solid
          ? [
              [-hW, 0],
              [hW, 0],
              [hW, fasciaH],
              [0, topY],
              [-hW, fasciaH],
            ]
          : [
              [-hW, 0],
              [-hW + eaveW, 0],
              [0, yInTop],
              [hW - eaveW, 0],
              [hW, 0],
              [hW, fasciaH],
              [0, topY],
              [-hW, fasciaH],
            ];
        raw = extrudeProfile(profile, [], -hD, hD, 'z');
      } else if (style === 'shed') {
        const profile: Pt2[] = solid
          ? [
              [-hW, 0],
              [hW, 0],
              [hW, fasciaH + roofH],
              [-hW, fasciaH],
            ]
          : [
              [-hW, 0],
              [hW, roofH],
              [hW, fasciaH + roofH],
              [-hW, fasciaH],
            ];
        raw = extrudeProfile(profile, [], -hD, hD, 'z');
      } else {
        // 'hip' or 'mansard': exact closed 2-manifold layered prismoid
        const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
        const pushQuad = (a: Vec3, b: Vec3, c: Vec3, d4: Vec3) => emitFlatQuad(pos, nrm, uv, idx, a, b, c, d4, 0, 1, 0, 1);
        const pushTri = (a: Vec3, b: Vec3, c: Vec3) => {
          const prev = uv.length;
          emitFlatQuad(pos, nrm, uv, idx, a, b, c, c, 0, 1, 0, 1);
          if (uv.length > prev) uv[uv.length - 2] = 0.5;
        };
        const ring4 = (rx: number, rz: number, y: number): Vec3[] => [[-rx, y, rz], [rx, y, rz], [rx, y, -rz], [-rx, y, -rz]];
        const band = (lo: Vec3[], hi: Vec3[]) => { for (let i = 0; i < 4; i++) pushQuad(lo[i], lo[(i + 1) & 3], hi[(i + 1) & 3], hi[i]); };

        // Bottom soffit (y = 0, outward -Y) + vertical fascia ring (y ∈ [0, fasciaH])
        const b = ring4(hW, hD, 0), e = ring4(hW, hD, fasciaH);
        pushQuad(b[3], b[2], b[1], b[0]);
        band(b, e);

        if (style === 'mansard') {
          const ins = mn(hW, hD) * 0.38, ins2 = mn(hW, hD) * 0.72;
          const m = ring4(hW - ins, hD - ins, fasciaH + roofH * 0.72);
          const tp = ring4(hW - ins2, hD - ins2, fasciaH + roofH);
          band(e, m);
          band(m, tp);
          pushQuad(tp[0], tp[1], tp[2], tp[3]);
        } else {
          // Hip roof: ridge along the longer axis (or single apex when square)
          const topY = fasciaH + roofH;
          if (Math.abs(hD - hW) < 1e-4) {
            const apex: Vec3 = [0, topY, 0];
            for (let i = 0; i < 4; i++) pushTri(e[i], e[(i + 1) & 3], apex);
          } else if (hD > hW) {
            const rF: Vec3 = [0, topY, hD - hW], rB: Vec3 = [0, topY, -(hD - hW)];
            pushTri(e[0], e[1], rF); pushQuad(e[1], e[2], rB, rF);
            pushTri(e[2], e[3], rB); pushQuad(e[3], e[0], rF, rB);
          } else {
            const rR: Vec3 = [hW - hD, topY, 0], rL: Vec3 = [-(hW - hD), topY, 0];
            pushQuad(e[0], e[1], rR, rL); pushTri(e[1], e[2], rR);
            pushQuad(e[2], e[3], rL, rR); pushTri(e[3], e[0], rL);
          }
        }
        raw = {pos, nrm, uv, idx};
      }

      if (origin === 'center') {
        const totalH =
          style === 'flat-parapet' && openSideSet.size === 4
            ? fasciaH
            : fasciaH + roofH;
        xformRaw(raw, 0, -totalH * 0.5, 0);
      }
      // 0: weather surface (slopes, ridge, flat deck, parapet coping),
      // 1: soffit / underside, 2: fascia, rake edges, gable ends, parapet sides.
      const groups = groupTris(raw, upDownSides);

      applyBuffers(
        this,
        raw,
        'RoofGeometry',
        {
          style,
          width: w,
          depth: d,
          overhang: ov,
          pitchDeg,
          height: roofH,
          ...(openSideSet.size > 0 ? {openSides: [...openSideSet]} : {}),
        },
        groups,
      );
    }
  }

  // Shared multi-track OX / XO / XOX / OXO / OXXO / XXX sliding panel solver
  function resolveSliderPanels(
    rawPat: unknown,
    clearW: number,
    clr: number,
    overlapW: number,
    openFrac: number,
    preferRight = false,
    fallbackPat = 'XO',
  ): {
    pattern: string;
    trackCount: number;
    panels: Array<{
      cx: number;
      w: number;
      track: number;
      operable: boolean;
      x0: number;
      travel: number;
    }>;
  } {
    const maxPanels = clamp(Math.floor((clearW - 2 * clr) / 0.075), 2, 6);
    const normPat = (s: unknown) =>
      String(s ?? '')
        .toUpperCase()
        .replace(/[^XO]/g, '')
        .slice(0, maxPanels);
    const cleaned = normPat(rawPat);
    const fb = normPat(fallbackPat);
    const pat = cleaned.length >= 2 ? cleaned : fb.length >= 2 ? fb : 'XO';
    const n = pat.length;
    const allX = !pat.includes('O');
    const effOverlap = Math.min(
      overlapW,
      Math.max(0, (clearW - 2 * clr) / (n * 3)),
    );
    const baseW = (clearW - 2 * clr + (n - 1) * effOverlap) / n;
    const xBase: number[] = [];
    for (let i = 0; i < n; i++) {
      xBase.push(-clearW * 0.5 + clr + baseW * 0.5 + i * (baseW - effOverlap));
    }
    const tracks: number[] = new Array<number>(n);
    const targets: number[] = new Array<number>(n);
    let maxTrack = 0;
    for (let i = 0; i < n; i++) {
      if (allX) {
        tracks[i] = i;
        targets[i] = 0;
      } else if (pat[i] === 'O') {
        tracks[i] = 0;
        targets[i] = i;
      } else {
        let tgt = i;
        if (preferRight && i + 1 < n && pat[i + 1] === 'O') tgt = i + 1;
        else if (i > 0 && pat[i - 1] === 'O') tgt = i - 1;
        else if (i + 1 < n && pat[i + 1] === 'O') tgt = i + 1;
        else {
          let bestD = 99;
          for (let j = 0; j < n; j++) {
            if (pat[j] === 'O' && Math.abs(j - i) < bestD) {
              bestD = Math.abs(j - i);
              tgt = j;
            }
          }
        }
        targets[i] = tgt;
        let trk = 1;
        for (let j = 0; j < i; j++) {
          if (pat[j] === 'X' && targets[j] === tgt) trk++;
        }
        tracks[i] = trk;
      }
      if (tracks[i] > maxTrack) maxTrack = tracks[i];
    }

    const panels: Array<{
      cx: number;
      w: number;
      track: number;
      operable: boolean;
      x0: number;
      travel: number;
    }> = [];
    for (let i = 0; i < n; i++) {
      let leftTrim = 0;
      let rightTrim = 0;
      if (i > 0 && tracks[i - 1] === tracks[i]) {
        leftTrim = effOverlap * 0.5 + clr * 0.6;
      }
      if (i + 1 < n && tracks[i + 1] === tracks[i]) {
        rightTrim = effOverlap * 0.5 + clr * 0.6;
      }
      const pw = Math.max(0.025, baseW - leftTrim - rightTrim);
      const xClosed = xBase[i] + (leftTrim - rightTrim) * 0.5;
      const operable = pat[i] === 'X';
      const travel = operable ? (xBase[targets[i]] - xClosed) * 0.92 : 0;
      panels.push({
        cx: xClosed + openFrac * travel,
        w: pw,
        track: tracks[i],
        operable,
        x0: xClosed,
        travel,
      });
    }
    return {pattern: pat, trackCount: maxTrack + 1, panels};
  }

  function buildFramedLitePanel(
    pw: number,
    ph: number,
    yBase: number,
    stileW: number,
    z0: number,
    z1: number,
    cols: number,
    rows: number,
    includeGlass = true,
  ): RawBufs[] {
    const hpw = pw * 0.5;
    const outer: Pt2[] = [
      [-hpw, yBase],
      [hpw, yBase],
      [hpw, yBase + ph],
      [-hpw, yBase + ph],
    ];
    const sw = Math.min(stileW, pw * 0.24, ph * 0.24);
    const mul = Math.min(sw * 0.5, pw * 0.08, ph * 0.08);
    const availW = pw - 2 * sw;
    const availH = ph - 2 * sw;
    const effCols = clamp(
      Math.min(cols, Math.floor((availW + mul) / (0.02 + mul))),
      1,
      16,
    );
    const effRows = clamp(
      Math.min(rows, Math.floor((availH + mul) / (0.02 + mul))),
      1,
      16,
    );
    const clearW = availW - (effCols - 1) * mul;
    const clearH = availH - (effRows - 1) * mul;
    const holes: Pt2[][] = [];
    const glass: RawBufs[] = [];
    if (clearW > 0.015 && clearH > 0.015) {
      const cw = clearW / effCols;
      const ch = clearH / effRows;
      const gt = Math.min(0.006, Math.max(0.002, (z1 - z0) * 0.35));
      const zMid = (z0 + z1) * 0.5;
      for (let r = 0; r < effRows; r++) {
        for (let c = 0; c < effCols; c++) {
          const lx = -hpw + sw + c * (cw + mul) + cw * 0.5;
          const ly = yBase + sw + r * (ch + mul);
          holes.push(makeOpeningHoleCW(lx, ly, cw, ch, false));
          if (includeGlass && cw > 0.004 && ch > 0.004) {
            glass.push(buildBox(lx, ly + ch * 0.5, zMid, cw - 1e-3, ch - 1e-3, gt));
          }
        }
      }
    }
    const out: RawBufs[] = [extrudeProfile(outer, holes, z0, z1, 'z')];
    if (glass.length > 0) out.push(tagRaw(mergeRaw(glass), 1));
    return out;
  }

  function xformList(
    list: readonly RawBufs[],
    dx: number,
    dy: number,
    dz: number,
    rotY = 0,
    pivotX = 0,
    pivotZ = 0,
  ): void {
    for (const b of list) xformRaw(b, dx, dy, dz, rotY, pivotX, pivotZ);
  }

  function xformListX(
    list: readonly RawBufs[],
    dx: number,
    dy: number,
    dz: number,
    rotX = 0,
    pivotY = 0,
    pivotZ = 0,
  ): void {
    for (const b of list) xformRawX(b, dx, dy, dz, rotX, pivotY, pivotZ);
  }

  // --- 4. DoorGeometry ---
  class DoorGeometry extends BufferGeometry {
    constructor(options: DoorOptions = {}) {
      super();
      vOpt('DoorGeometry', options, _k0, _d0, this);
      const style: DoorStyle = options.style ?? 'panel-4';
      const operation: DoorOperation = options.operation ?? 'swing';
      const isBypass = operation === 'bypass';
      const isSectional = operation === 'sectional';
      const isSlider = operation === 'slider';
      const patHintLen =
        typeof options.trackPattern === 'string'
          ? options.trackPattern.toUpperCase().replace(/[^XO]/g, '').length
          : 0;
      const sliderHintN =
        patHintLen >= 2 ? patHintLen : options.leaves === 4 ? 4 : options.leaves === 3 ? 3 : 2;
      const w = clamp(
        num(
          options.width,
          isSectional
            ? 2.7
            : isSlider
              ? sliderHintN >= 4
                ? 3.2
                : sliderHintN === 3
                  ? 2.7
                  : 1.8
              : isBypass
                ? 1.8
                : 0.9,
        ),
        0.4,
        8,
      );
      const flStileOpt = clamp(num(options.stileWidth, 0.09), 0.02, 0.5);
      const flRailOpt = clamp(num(options.railWidth, 0.09), 0.02, 0.5);
      const flBotRailOpt = clamp(num(options.bottomRailHeight, 0.15), 0.02, 0.8);
      let sliderPanelCount = sliderHintN;
      let sliderPatternStr = '';
      const h = clamp(num(options.height, isSectional ? 2.2 : 2.1), 1.0, 5);
      const leafT = clamp(
        num(options.thickness, isBypass ? 0.035 : 0.045),
        0.02,
        0.2,
      );
      const includeFrame = options.includeFrame !== false;
      const trimless = options.trimless === true;
      const returnGrille = options.returnGrille === true;
      const split = options.splitFrame === true;
      // Trimless openings swap the casing for a flush 12.5 mm jamb return.
      const fw = trimless
        ? 0.0125
        : clamp(num(options.frameWidth, 0.075), 0.02, 0.3);
      // Bypass panels: 2-3 staggered tracks must fit inside the frame depth.
      const nBy = options.leaves === 3 ? 3 : 2;
      const nSections = clampInt(options.sections, 3, 8, 4);
      const secTrackR = clamp(num(options.trackRadius, 0.30), 0.15, 0.50);
      const secHeadroom = clamp(num(options.headroom, 0.35), 0.25, 1.2);
      const fdMin = isBypass ? nBy * leafT + (nBy - 1) * 0.012 + 0.02 : leafT + 0.04;
      const fd = clamp(num(options.frameDepth, 0.2), fdMin, Math.max(1.0, fdMin));
      if (isBypass && options.leaves != null && options.leaves !== 2 && options.leaves !== 3) {
        kd(this, 'DoorGeometry.leaves', `bypass uses 2 or 3 leaves (got ${options.leaves})`);
      }
      const hingeSide = options.hinge === 'right' ? 'right' : 'left';
      const swingDir = options.swingDirection === 'in' ? -1 : 1;
      const slideSide = options.slideSide ?? 'right';
      const recessedTrack = isBypass && options.recessedTrack === true;
      const verticalGrain = options.grainDirection === 'vertical';
      const swapUv = (b: RawBufs): RawBufs => {
        if (!verticalGrain) return b;
        const u = b.uv;
        for (let i = 0; i + 1 < u.length; i += 2) {
          const t = u[i];
          u[i] = u[i + 1];
          u[i + 1] = t;
        }
        return b;
      };
      const pocketRecessVal: 'proud' | 'flush' =
        options.pocketRecess === 'flush' ? 'flush' : 'proud';
      const pocketTravelVal = clamp(
        num(options.pocketTravelFraction, pocketRecessVal === 'flush' ? 1.0 : 0.88),
        0.5,
        1.0,
      );
      const openFrac = clamp(num(options.openFraction, 0), 0, 1);
      const hasExplicitAngle = options.openAngleDeg != null;
      const openDeg = clamp(
        hasExplicitAngle ? num(options.openAngleDeg, 0) : openFrac * 85,
        -170,
        170,
      );
      const handleStyle: DoorHandleStyle =
        options.handle ??
        (isSectional
          ? 'none'
          : operation === 'pocket'
            ? 'edge-pull'
            : isBypass
              ? 'recessed-pull'
              : operation === 'slider' || operation === 'barn'
                ? 'pull'
                : operation === 'bifold'
                  ? 'knob'
                  : 'lever');
      const origin = options.origin ?? 'floor';

      const hW = w * 0.5;
      const hasGlazing = options.glazing !== false;
      const parts: RawBufs[] = [];
      // Owner of each part: -1 = stationary frame, k >= 0 = leaf k.
      const owners: number[] = [];
      const add = (owner: number, ...bufs: RawBufs[]) => {
        for (const raw of bufs) {
          // Leaves arrive pre-split (closed pose) from buildDoorLeaf.
          for (const b of owner < 0 ? splitNz(raw, split) : [raw]) {
            parts.push(b);
            owners.push(owner);
          }
        }
      };
      const yPivot = origin === 'center' ? -h * 0.5 : 0;
      const leafInfo: DoorLeafInfo[] = [];
      const addLeaf = (
        motion: DoorLeafInfo['motion'],
        px: number,
        pz: number,
        axis: [number, number, number],
        extra: Partial<DoorLeafInfo>,
      ) => {
        leafInfo.push({
          index: leafInfo.length,
          operation,
          motion,
          pivot: [r6(px), r6(yPivot), r6(pz)],
          axis,
          ...extra,
        });
      };
      const deg = (rad: number) => r6((rad * 180) / Math.PI);
      const isArched = style === 'arched' && operation === 'swing';

      // Build one door leaf centered at x = 0, y ∈ [yLeaf0, yLeaf0 + lh], z ∈ [-lt/2, +lt/2]
      const buildDoorLeaf = (
        lw: number,
        lh: number,
        yLeaf0: number,
        lt: number,
        latchSign: number,
        archMode: 'none' | 'full' | 'left-half' | 'right-half',
        flushFaceMask = 0,
      ): RawBufs[] => {
        const lhw = lw * 0.5;
        const leafOuter: Pt2[] = [
          [-lhw, yLeaf0],
          [lhw, yLeaf0],
        ];
        if (archMode === 'full') {
          const archR = Math.min(lhw, lh * 0.48);
          const spY = yLeaf0 + lh - archR;
          for (let i = 0; i <= 14; i++) {
            const a = (Math.PI * i) / 14;
            leafOuter.push([lhw * Math.cos(a), spY + archR * Math.sin(a)]);
          }
        } else if (archMode === 'left-half' || archMode === 'right-half') {
          const portalArchRise = Math.min(h * 0.48, hW);
          const spY = Math.max(yLeaf0 + 0.08, h - portalArchRise);
          const archRy = Math.max(0.04, yLeaf0 + lh - spY);
          const isLeft = archMode === 'left-half';
          const segs = 10;
          for (let i = 0; i <= segs; i++) {
            // Walk CCW along top from x = +lhw to x = -lhw
            const xl = lhw - (lw * i) / segs;
            const uFrac = isLeft
              ? clamp((lhw - xl) / lw, 0, 1)
              : clamp((xl + lhw) / lw, 0, 1);
            const yArc =
              spY + archRy * Math.sqrt(Math.max(0, 1 - uFrac * uFrac));
            leafOuter.push([xl, yArc]);
          }
        } else {
          leafOuter.push([lhw, yLeaf0 + lh], [-lhw, yLeaf0 + lh]);
        }

        const stileW = Math.min(0.13, lw * 0.16);
        const leafParts: RawBufs[] = [];
        const glassParts: RawBufs[] = [];
        const hwParts: RawBufs[] = [];
        const revealParts: RawBufs[] = [];

        if (
          style === 'panel-1' ||
          style === 'panel-2' ||
          style === 'panel-4' ||
          style === 'panel-6'
        ) {
          const webT = lt * 0.4;
          const stileT = (lt - webT) * 0.5;
          leafParts.push(
            extrudeProfile(leafOuter, [], -webT * 0.5, webT * 0.5, 'z'),
          );
          const cols = style === 'panel-4' || style === 'panel-6' ? 2 : 1;
          const rows = style === 'panel-1' ? 1 : style === 'panel-6' ? 3 : 2;
          const pHoles: Pt2[][] = [];
          const usableW = lw - stileW * (cols + 1);
          const usableH = lh - stileW * (rows + 1.3);
          if (usableW > 0.04 && usableH > 0.06) {
            const pw = usableW / cols;
            const ph = usableH / rows;
            for (let r = 0; r < rows; r++) {
              for (let c = 0; c < cols; c++) {
                const cx = -lhw + stileW * (c + 1) + pw * (c + 0.5);
                const y0 = yLeaf0 + stileW * (1.15 + r) + ph * r;
                pHoles.push(makeOpeningHoleCW(cx, y0, pw, ph, false));
              }
            }
          }
          leafParts.push(
            extrudeProfile(
              leafOuter,
              pHoles,
              webT * 0.5 + 1e-4,
              webT * 0.5 + stileT,
              'z',
            ),
            extrudeProfile(
              leafOuter,
              pHoles,
              -webT * 0.5 - stileT,
              -webT * 0.5 - 1e-4,
              'z',
            ),
          );
        } else if (style === 'half-lite') {
          // Upper glass lite hole + lower recessed shaker panel
          const liteW = lw - 2 * stileW;
          const liteY0 = yLeaf0 + lh * 0.48;
          const liteH = lh * 0.52 - stileW * 1.1;
          const lowerH = lh * 0.48 - stileW * 2.2;
          const hasUpper = liteW > 0.025 && liteH > 0.03;
          const upperHoles = hasUpper
            ? [makeOpeningHoleCW(0, liteY0, liteW, liteH, false)]
            : [];
          const webT = lt * 0.4;
          const stileT = (lt - webT) * 0.5;
          leafParts.push(
            extrudeProfile(leafOuter, upperHoles, -webT * 0.5, webT * 0.5, 'z'),
          );
          if (hasGlazing && hasUpper) {
            glassParts.push(
              buildBox(
                0,
                liteY0 + liteH * 0.5,
                0,
                liteW - 1e-3,
                liteH - 1e-3,
                Math.min(0.006, Math.max(0.002, webT * 0.5)),
              ),
            );
          }
          const faceHoles =
            liteW > 0.025 && lowerH > 0.03
              ? [
                  ...upperHoles,
                  makeOpeningHoleCW(
                    0,
                    yLeaf0 + stileW * 1.2,
                    liteW,
                    lowerH,
                    false,
                  ),
                ]
              : upperHoles;
          leafParts.push(
            extrudeProfile(
              leafOuter,
              faceHoles,
              webT * 0.5 + 1e-4,
              webT * 0.5 + stileT,
              'z',
            ),
            extrudeProfile(
              leafOuter,
              faceHoles,
              -webT * 0.5 - stileT,
              -webT * 0.5 - 1e-4,
              'z',
            ),
          );
        } else if (style === 'full-lite') {
          // Continuous perimeter frame (stiles + top rail + bottom rail) with single recessed glazing pane
          const maxStile = Math.max(0.02, (lw - 0.03) * 0.5);
          const effStile = Math.min(flStileOpt, maxStile);
          const maxRailSum = Math.max(0.04, lh - 0.04);
          const railScale =
            flRailOpt + flBotRailOpt > maxRailSum
              ? maxRailSum / (flRailOpt + flBotRailOpt)
              : 1;
          const effTopRail = flRailOpt * railScale;
          const effBotRail = flBotRailOpt * railScale;
          const liteW = lw - 2 * effStile;
          const liteY0 = yLeaf0 + effBotRail;
          const liteH = lh - effTopRail - effBotRail;
          const flHoles: Pt2[][] = [];
          if (liteW > 0.02 && liteH > 0.03) {
            flHoles.push(makeOpeningHoleCW(0, liteY0, liteW, liteH, false));
            if (hasGlazing) {
              const gt = Math.min(0.008, Math.max(0.002, lt * 0.35));
              glassParts.push(
                buildBox(0, liteY0 + liteH * 0.5, 0, liteW - 1e-3, liteH - 1e-3, gt),
              );
            }
          }
          leafParts.push(
            extrudeProfile(leafOuter, flHoles, -lt * 0.5, lt * 0.5, 'z'),
          );
        } else if (style === 'french') {
          const cols = lw > 0.7 ? 2 : 1;
          const rows = 4;
          const mul = stileW * 0.36;
          const clearW = lw - 2 * stileW - (cols - 1) * mul;
          const clearH = lh - stileW * 2.4 - (rows - 1) * mul;
          const fHoles: Pt2[][] = [];
          const gt = Math.min(0.006, Math.max(0.002, lt * 0.35));
          if (clearW > 0.04 && clearH > 0.08) {
            const cw = clearW / cols;
            const ch = clearH / rows;
            for (let r = 0; r < rows; r++) {
              for (let c = 0; c < cols; c++) {
                const cx = -lhw + stileW + c * (cw + mul) + cw * 0.5;
                const y0 = yLeaf0 + stileW * 1.4 + r * (ch + mul);
                fHoles.push(makeOpeningHoleCW(cx, y0, cw, ch, false));
                if (hasGlazing && cw > 0.004 && ch > 0.004) {
                  glassParts.push(
                    buildBox(cx, y0 + ch * 0.5, 0, cw - 1e-3, ch - 1e-3, gt),
                  );
                }
              }
            }
          }
          leafParts.push(
            extrudeProfile(leafOuter, fHoles, -lt * 0.5, lt * 0.5, 'z'),
          );
        } else if (style === 'louvered') {
          const openW = lw - 2 * stileW;
          const openY0 = yLeaf0 + stileW * 1.3;
          const openH = lh - stileW * 2.4;
          if (openW > 0.025 && openH > 0.06) {
            leafParts.push(
              extrudeProfile(
                leafOuter,
                [makeOpeningHoleCW(0, openY0, openW, openH, false)],
                -lt * 0.5,
                lt * 0.5,
                'z',
              ),
            );
            const nSlats = clamp(Math.floor(openH / 0.055), 2, 32);
            const slatW = openW - 0.002;
            const slatStep = openH / (nSlats + 1);
            for (let s = 1; s <= nSlats; s++) {
              const sy = openY0 + s * slatStep;
              const slat = buildBox(0, 0, 0, slatW, 0.008, lt * 0.72);
              xformRawX(slat, 0, sy, 0, 0.48, 0, 0);
              leafParts.push(slat);
            }
          } else {
            leafParts.push(
              extrudeProfile(leafOuter, [], -lt * 0.5, lt * 0.5, 'z'),
            );
          }
        } else {
          const leafHoles: Pt2[][] = [];
          const vw = lw * 0.3;
          const vh = lh * 0.36;
          if (style === 'vision-lite' && vw > 0.02 && vh > 0.04) {
            const vy0 = yLeaf0 + lh * 0.52;
            leafHoles.push(makeOpeningHoleCW(0, vy0, vw, vh, false));
            if (hasGlazing) {
              glassParts.push(
                buildBox(
                  0,
                  vy0 + vh * 0.5,
                  0,
                  vw - 1e-3,
                  vh - 1e-3,
                  Math.min(0.006, Math.max(0.002, lt * 0.35)),
                ),
              );
            }
          }
          leafParts.push(
            extrudeProfile(leafOuter, leafHoles, -lt * 0.5, lt * 0.5, 'z'),
          );
        }

        // Hardware trim on both faces of active leaf (2e-4 m proud of leaf surfaces)
        if (handleStyle !== 'none' && latchSign !== 0 && lw > 0.24) {
          const isFL = style === 'full-lite';
          const flEffStile = Math.min(flStileOpt, Math.max(0.02, (lw - 0.03) * 0.5));
          const hy = yLeaf0 + Math.min(lh * 0.47, 0.98);
          const hx = isFL
            ? latchSign * Math.max(0, lhw - flEffStile * 0.5)
            : latchSign * Math.max(0, lhw - Math.max(0.055, stileW * 0.5));
          for (const zSgn of [-1, 1]) {
            const zSurf = zSgn * (lt * 0.5 + 3e-4);
            // On slider faces that pass another track (flushFaceMask bit 1 = +Z, bit 2 = -Z),
            // emit a flush mortise pull (1.6mm proud, hardware slot 2) so handles never collide with adjacent panels.
            const isFlushFace = (flushFaceMask & (zSgn > 0 ? 1 : 2)) !== 0;
            if (isFlushFace && (handleStyle === 'pull' || handleStyle === 'lever' || handleStyle === 'knob')) {
              const fpW = isFL ? Math.min(0.024, flEffStile * 0.72) : 0.024;
              hwParts.push(buildBox(hx, hy, zSurf + zSgn * 0.0008, fpW, 0.16, 0.0016));
            } else if (handleStyle === 'push-bar') {
              const brkW = isFL ? Math.min(0.04, flEffStile * 0.8) : 0.04;
              const brkX = isFL ? Math.max(0.02, lhw - flEffStile * 0.5) : lw * 0.74 * 0.38;
              const barW = isFL ? brkX * 2 + brkW : lw * 0.74;
              hwParts.push(
                buildBox(-brkX, hy, zSurf + zSgn * 0.018, brkW, 0.05, 0.036),
                buildBox(brkX, hy, zSurf + zSgn * 0.018, brkW, 0.05, 0.036),
                buildBox(0, hy, zSurf + zSgn * 0.045, barW, 0.034, 0.016),
              );
            } else if (handleStyle === 'pull') {
              const postW = isFL ? Math.min(0.016, flEffStile * 0.65) : 0.016;
              const gripW = isFL ? Math.min(0.018, flEffStile * 0.72) : 0.018;
              hwParts.push(
                buildBox(hx, hy + 0.08, zSurf + zSgn * 0.014, postW, 0.016, 0.028),
                buildBox(hx, hy - 0.08, zSurf + zSgn * 0.014, postW, 0.016, 0.028),
                buildBox(hx, hy, zSurf + zSgn * 0.036, gripW, 0.22, 0.016),
              );
            } else if (handleStyle === 'edge-pull') {
              // Flush edge pull: a thin plate on each face at the latch edge
              // (the edge wrap is added once, below).
              const epW = isFL ? Math.min(0.028, flEffStile * 0.85) : 0.028;
              const ex = latchSign * (lhw - epW * 0.5 - 0.002);
              hwParts.push(
                buildBox(ex, hy, zSurf + zSgn * 0.001, epW, 0.11, 0.002),
              );
            } else if (handleStyle === 'recessed-pull') {
              // Recessed finger cup: slim bezel ring (hardware group 2) +
              // recessed cup interior plate (reveal group 5).
              const rx = isFL
                ? latchSign * Math.max(0, lhw - flEffStile * 0.5)
                : latchSign * Math.max(0, lhw - 0.08);
              const bHalf = isFL ? Math.min(0.024, flEffStile * 0.44) : 0.024;
              const cW = bHalf;
              hwParts.push(
                extrudeProfile(
                  [
                    [rx - bHalf, hy - 0.075],
                    [rx + bHalf, hy - 0.075],
                    [rx + bHalf, hy + 0.075],
                    [rx - bHalf, hy + 0.075],
                  ],
                  [makeOpeningHoleCW(rx, hy - 0.063, cW, 0.126, false)],
                  zSgn > 0 ? zSurf : zSurf - 0.0015,
                  zSgn > 0 ? zSurf + 0.0015 : zSurf,
                  'z',
                ),
              );
              revealParts.push(
                buildBox(rx, hy, zSurf + zSgn * 0.0005, Math.max(0.004, cW - 4e-4), 0.1256, 0.0006),
              );
            } else if (handleStyle === 'knob') {
              const ks = isFL ? Math.min(1, (flEffStile * 0.44) / 0.026) : 1;
              const knob = revolveClosedProfile(
                [
                  [0, 0],
                  [0.026 * ks, 0],
                  [0.026 * ks, 0.008],
                  [0.011 * ks, 0.01],
                  [0.011 * ks, 0.032],
                  [0.027 * ks, 0.042],
                  [0.027 * ks, 0.058],
                  [0, 0.062],
                ],
                16,
              );
              xformRawX(
                knob,
                hx,
                hy,
                zSurf,
                zSgn > 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
                0,
                0,
              );
              hwParts.push(knob);
            } else {
              // 'lever'
              const leverLen = Math.min(0.115, lw * 0.28);
              const rosW = isFL ? Math.min(0.046, flEffStile * 0.88) : 0.046;
              const spW = Math.min(0.018, rosW * 0.6);
              hwParts.push(
                buildBox(hx, hy, zSurf + zSgn * 0.004, rosW, rosW, 0.008),
                buildBox(hx, hy, zSurf + zSgn * 0.024, spW, spW, 0.03),
                buildBox(
                  hx - latchSign * (leverLen * 0.5 - spW * 0.5),
                  hy,
                  zSurf + zSgn * 0.046,
                  leverLen,
                  0.018,
                  0.012,
                ),
              );
            }
          }
          if (handleStyle === 'edge-pull') {
            hwParts.push(
              buildBox(
                latchSign * (lhw + 0.0005),
                hy,
                0,
                0.0008,
                0.11,
                lt + 0.006,
              ),
            );
          }
        }
        // Return-air transfer grille: bezel + louvers on both faces.
        if (returnGrille && lw > 0.3 && lh > 0.6) {
          const gw = Math.min(0.45, lw * 0.6);
          const gh = Math.min(0.2, lh * 0.15);
          const gy = yLeaf0 + Math.max(0.12, stileW * 1.2);
          const nL = Math.max(2, Math.floor((gh - 0.03) / 0.022));
          for (const zSgn of [-1, 1]) {
            const z0 = zSgn > 0 ? lt * 0.5 + 3e-4 : -lt * 0.5 - 0.0033;
            hwParts.push(
              extrudeProfile(
                [
                  [-gw * 0.5, gy],
                  [gw * 0.5, gy],
                  [gw * 0.5, gy + gh],
                  [-gw * 0.5, gy + gh],
                ],
                [makeOpeningHoleCW(0, gy + 0.015, gw - 0.03, gh - 0.03, false)],
                z0,
                z0 + 0.003,
                'z',
              ),
            );
            for (let k = 1; k <= nL; k++) {
              hwParts.push(
                buildBox(
                  0,
                  gy + 0.015 + ((gh - 0.03) * k) / (nL + 1),
                  z0 + 0.0015,
                  gw - 0.032,
                  0.006,
                  0.0024,
                ),
              );
            }
          }
        }
        const out: RawBufs[] = splitNz(swapUv(mergeRaw(leafParts)), split);
        if (glassParts.length > 0) out.push(tagRaw(mergeRaw(glassParts), 1));
        if (hwParts.length > 0) out.push(tagRaw(mergeRaw(hwParts), 2));
        if (revealParts.length > 0) out.push(tagRaw(mergeRaw(revealParts), 5));
        return out;
      };

      // Helper for standard 3-sided doorway portal frame
      const emitPortalFrame = () => {
        const frameOuter: Pt2[] = [
          [-hW - fw, 0],
          [hW + fw, 0],
        ];
        if (isArched) {
          const innerArchRise = Math.min(h * 0.48, hW);
          const springOuterY = h - innerArchRise;
          const outerRx = hW + fw;
          const outerRy = innerArchRise + fw;
          for (let i = 0; i <= 14; i++) {
            const a = (Math.PI * i) / 14;
            frameOuter.push([
              outerRx * Math.cos(a),
              springOuterY + outerRy * Math.sin(a),
            ]);
          }
        } else {
          frameOuter.push([hW + fw, h + fw], [-hW - fw, h + fw]);
        }
        const innerCutCW = makeOpeningHoleCW(
          0,
          0,
          w,
          h,
          isArched ? 'semicircular' : false,
        );
        const portal: Pt2[] = [[-hW - fw, 0]];
        for (const p of innerCutCW) portal.push(p);
        portal.push([hW + fw, 0]);
        for (let i = 2; i < frameOuter.length; i++) portal.push(frameOuter[i]);
        add(-1, extrudeProfile(portal, [], -fd * 0.5, fd * 0.5, 'z'));
      };

      if (isSectional) {
        if (includeFrame) {
          const fOuter: Pt2[] = [
            [-hW - fw, 0],
            [hW + fw, 0],
            [hW + fw, h + fw],
            [-hW - fw, h + fw],
          ];
          const fHole = makeOpeningHoleCW(0, 0, w, h, false);
          add(-1, extrudeProfile(fOuter, [fHole], -fd * 0.5, fd * 0.5, 'z'));
        }
        const zClosed = -fd * 0.5 + leafT * 0.5 + 0.01;
        // Start the 90-deg curve at y = h (inside headroom) so every closed panel sits strictly vertical
        // with zero tilt/double-rotation even for high section counts or large trackRadius.
        const R = Math.min(secTrackR, Math.max(0.15, secHeadroom));
        const yArc = h;
        const zCenter = zClosed - R;
        const arcLen = Math.PI * 0.5 * R;
        const horizLen = h + 0.25;
        // Stationary interior steel vertical + 90-deg curved + horizontal overhead tracks & torsion bar
        // All 3 track segments share centerline (trZ, yArc, yArc + R) with 0 mm step/gap.
        const trackParts: RawBufs[] = [];
        const trW = 0.036;
        const trD = 0.048;
        const trZ = zClosed - leafT * 0.5 - trD * 0.5 - 0.004;
        const trZCenter = trZ - R;
        for (const side of [-1, 1]) {
          const tx = side * (hW + trW * 0.5 + 0.005);
          // Vertical rail up to y = yArc
          trackParts.push(buildBox(tx, yArc * 0.5, trZ, trW, yArc, trD));
          // Curved 90-deg elbow rail seamlessly joining vertical rail (am=0) to horizontal rail (am=PI/2)
          const elbowSegs = 8;
          for (let ei = 0; ei < elbowSegs; ei++) {
            const a0 = (Math.PI * 0.5 * ei) / elbowSegs;
            const a1 = (Math.PI * 0.5 * (ei + 1)) / elbowSegs;
            const am = (a0 + a1) * 0.5;
            const segH = R * (a1 - a0) + 0.004;
            const sb = buildBox(0, 0, 0, trW, segH, trD);
            xformRawX(sb, tx, yArc + R * Math.sin(am), trZCenter + R * Math.cos(am), -am, 0, 0);
            trackParts.push(sb);
          }
          // Overhead horizontal rail aligned exactly at y = yArc + R, starting at z = trZCenter
          trackParts.push(
            buildBox(tx, yArc + R, trZCenter - horizLen * 0.5, trW, trD, horizLen),
          );
          // Ceiling hanger strap near back of overhead track
          trackParts.push(
            buildBox(
              tx,
              yArc + R + 0.14,
              trZCenter - horizLen * 0.85,
              0.025,
              0.24,
              0.025,
            ),
          );
        }
        // Torsion spring bar above header
        trackParts.push(
          buildBox(0, h + Math.min(0.14, R * 0.45), trZ, w + 0.16, 0.032, 0.032),
        );
        add(-1, tagRaw(mergeRaw(trackParts), 4));

        // N stacked sectional panels (index 0 = bottom, N-1 = top)
        const panelH = h / nSections;
        const revealGap = 0.004;
        const clearW = Math.max(0.2, w - 0.008);
        const effPanelH = Math.max(0.08, panelH - revealGap);
        const topGlazed =
          hasGlazing &&
          (style === 'vision-lite' ||
            style === 'half-lite' ||
            style === 'full-lite' ||
            style === 'french');
        const evalTrack = (s: number): {y: number; z: number; rx: number} => {
          if (s <= yArc) {
            return {y: s, z: zClosed, rx: 0};
          }
          if (s <= yArc + arcLen) {
            const th = (s - yArc) / R;
            return {
              y: yArc + R * Math.sin(th),
              z: zCenter + R * Math.cos(th),
              rx: -th,
            };
          }
          return {
            y: yArc + R,
            z: zCenter - (s - yArc - arcLen),
            rx: -Math.PI * 0.5,
          };
        };
        const totalTravel = h + arcLen * 0.5 + 0.05;
        for (let k = 0; k < nSections; k++) {
          const pParts: RawBufs[] = [];
          const gParts: RawBufs[] = [];
          const isTop = k === nSections - 1;
          if (topGlazed && (isTop || style === 'full-lite') && clearW > 0.6 && effPanelH > 0.25) {
            const nLites = clampInt(Math.round(clearW / 0.65), 2, 6, 4);
            const isFL = style === 'full-lite';
            const stile = isFL
              ? Math.min(flStileOpt, Math.max(0.02, (clearW - nLites * 0.06) / (nLites + 1)))
              : Math.min(0.08, clearW / (nLites * 4));
            const topR = isFL ? flRailOpt : Math.min(0.075, effPanelH * 0.22);
            const botR = isFL ? (k === 0 ? flBotRailOpt : flRailOpt) : topR;
            const maxRSum = Math.max(0.04, effPanelH - 0.06);
            const rScale = topR + botR > maxRSum ? maxRSum / (topR + botR) : 1;
            const effTopR = topR * rScale;
            const effBotR = botR * rScale;
            const liteW = (clearW - stile * (nLites + 1)) / nLites;
            const liteH = Math.max(0.06, effPanelH - effTopR - effBotR);
            const liteY0 = -effPanelH * 0.5 + effBotR;
            const outerP: Pt2[] = [
              [-clearW * 0.5, -effPanelH * 0.5],
              [clearW * 0.5, -effPanelH * 0.5],
              [clearW * 0.5, effPanelH * 0.5],
              [-clearW * 0.5, effPanelH * 0.5],
            ];
            const holesP: Pt2[][] = [];
            for (let li = 0; li < nLites; li++) {
              const lx = -clearW * 0.5 + stile + li * (liteW + stile) + liteW * 0.5;
              holesP.push(makeOpeningHoleCW(lx, liteY0, liteW, liteH, false));
              gParts.push(buildBox(lx, liteY0 + liteH * 0.5, 0, liteW - 0.002, liteH - 0.002, 0.006));
            }
            pParts.push(extrudeProfile(outerP, holesP, -leafT * 0.5, leafT * 0.5, 'z'));
          } else {
            pParts.push(buildBox(0, 0, 0, clearW, effPanelH, leafT));
            // Subtle architectural raised/recessed stile rib on exterior face
            if (style !== 'flush' && effPanelH > 0.22) {
              const nBays = clampInt(Math.round(clearW / 0.85), 2, 6, 3);
              const bw = (clearW - 0.14 * (nBays + 1)) / nBays;
              if (bw > 0.16) {
                for (let bi = 0; bi < nBays; bi++) {
                  const bx = -clearW * 0.5 + 0.14 + bi * (bw + 0.14) + bw * 0.5;
                  pParts.push(
                    buildBox(bx, 0, leafT * 0.5 + 0.004, bw, effPanelH - 0.10, 0.008),
                  );
                }
              }
            }
          }
          const leafOut: RawBufs[] = splitNz(swapUv(mergeRaw(pParts)), split);
          if (gParts.length > 0) leafOut.push(tagRaw(mergeRaw(gParts), 1));
          const sClosed = (k + 0.5) * panelH;
          const pose = evalTrack(sClosed + openFrac * totalTravel);
          for (const b of leafOut) {
            xformRawX(b, 0, pose.y, pose.z, pose.rx, 0, 0);
          }
          add(k, ...leafOut);
          leafInfo.push({
            index: leafInfo.length,
            operation,
            motion: 'slide',
            pivot: [0, r6(yPivot + sClosed), r6(zClosed)],
            axis: [0, 1, 0],
            travel: r6(totalTravel),
            offset: r6(openFrac * totalTravel),
          });
        }
      } else if (operation === 'slider') {
        const sillH = 0.025;
        const defaultPat =
          options.leaves === 4
            ? 'OXXO'
            : options.leaves === 3
              ? 'OXO'
              : options.slideSide === 'right'
                ? 'XO'
                : 'OX';
        const clr = 0.003;
        const overlapW = Math.min(0.06, w * 0.04);
        const solved = resolveSliderPanels(
          options.trackPattern ?? defaultPat,
          w,
          clr,
          overlapW,
          openFrac,
          options.slideSide === 'right',
          defaultPat,
        );
        sliderPanelCount = solved.panels.length;
        sliderPatternStr = solved.pattern;
        const trkN = Math.max(2, solved.trackCount);
        const trackGap = Math.min(0.006, Math.max(0.0025, (fd * 0.14) / Math.max(1, trkN - 1)));
        const maxTrackEnv = Math.max(0.01, fd - 0.012);
        const pThick = Math.min(
          leafT,
          Math.max(0.012, (maxTrackEnv - (trkN - 1) * trackGap) / trkN),
        );
        const zSpan = (solved.trackCount - 1) * (pThick + trackGap);
        const effFd = Math.max(fd, zSpan + pThick + 0.012);
        if (includeFrame) {
          const fOuter: Pt2[] = [
            [-hW - fw, 0],
            [hW + fw, 0],
            [hW + fw, h + fw],
            [-hW - fw, h + fw],
          ];
          const fHole = makeOpeningHoleCW(0, sillH, w, h - sillH, false);
          add(-1, extrudeProfile(fOuter, [fHole], -effFd * 0.5, effFd * 0.5, 'z'));
        }
        for (let i = 0; i < solved.panels.length; i++) {
          const pan = solved.panels[i];
          const zMid = zSpan * 0.5 - pan.track * (pThick + trackGap);
          // Uniform leading/pull edge opposite slide travel: center meeting stiles on OXXO,
          // jamb edges on OX/XO/XOX, and clear pull side on OXO/OXX/XXO.
          const latchSign = pan.operable ? (pan.travel < 0 ? 1 : -1) : 0;
          // Faces facing another track use flush mortise pulls to guarantee 0 handle/panel collision.
          const flushMask =
            (pan.track > 0 ? 1 : 0) | (pan.track < solved.trackCount - 1 ? 2 : 0);
          const leaf = buildDoorLeaf(
            pan.w,
            h - sillH - 2 * clr,
            sillH + clr,
            pThick,
            latchSign,
            'none',
            flushMask,
          );
          xformList(leaf, pan.cx, 0, zMid);
          add(i, ...leaf);
          const dir = pan.travel < 0 ? -1 : 1;
          // All-X patterns pin panel 0 (zero travel): report it as fixed.
          const slides = pan.operable && Math.abs(pan.travel) > 1e-6;
          addLeaf(slides ? 'slide' : 'fixed', pan.x0, zMid, [dir, 0, 0], {
            travel: r6(Math.abs(pan.travel)),
            offset: r6(Math.abs(pan.cx - pan.x0)),
          });
        }
      } else if (operation === 'barn') {
        if (includeFrame) emitPortalFrame();
        const zLeafMid = (includeFrame ? fd * 0.5 : 0) + leafT * 0.5 + 0.02;
        const topFrameY = includeFrame ? h + fw : h;
        const railY = topFrameY + 0.055;
        const zRail = zLeafMid + leafT * 0.5 + 0.016;
        const biPart = slideSide === 'bi-parting' || options.leaves === 2;
        const railLen = biPart ? w * 2.15 : w * 2.08;
        const railShiftX = biPart
          ? 0
          : (slideSide === 'left' ? -1 : 1) * w * 0.48;
        // Exposed flat-bar steel track rail + wall standoffs (hardware group 2)
        add(
          -1,
          tagRaw(buildBox(railShiftX, railY, zRail, railLen, 0.042, 0.009), 2),
        );
        const standoffLen = Math.max(
          0.012,
          zRail - 0.005 - (includeFrame ? fd * 0.5 : 0) - 4e-4,
        );
        const zStandoff = zRail - 0.005 - standoffLen * 0.5 - 2e-4;
        for (let k = 0; k < 4; k++) {
          const sx = railShiftX - railLen * 0.44 + (railLen * 0.88 * k) / 3;
          add(
            -1,
            tagRaw(buildBox(sx, railY, zStandoff, 0.022, 0.022, standoffLen), 2),
          );
        }

        const nLeaves = biPart ? 2 : 1;
        const overW = w + 0.08;
        const singleW = nLeaves === 2 ? overW * 0.5 - 0.002 : overW;
        for (let k = 0; k < nLeaves; k++) {
          const dir =
            nLeaves === 2 ? (k === 0 ? -1 : 1) : slideSide === 'left' ? -1 : 1;
          const xClosed = nLeaves === 2 ? dir * (singleW * 0.5 + 0.001) : 0;
          const xCur = xClosed + dir * openFrac * singleW * 0.92;
          const leaf = buildDoorLeaf(
            singleW,
            h + 0.02,
            0.008,
            leafT,
            -dir,
            'none',
          );
          xformList(leaf, xCur, 0, zLeafMid);
          add(k, ...leaf);
          addLeaf('slide', xClosed, zLeafMid, [dir, 0, 0], {
            travel: r6(singleW * 0.92),
            offset: r6(openFrac * singleW * 0.92),
          });
          // Twin vertical roller strap hangers + track wheels (hardware group 2)
          for (const sgn of [-1, 1]) {
            const hx = xCur + sgn * singleW * 0.34;
            const strapBot = h - 0.14;
            const strapTop = railY + 0.055;
            add(
              k,
              tagRaw(
                buildBox(
                  hx,
                  (strapBot + strapTop) * 0.5,
                  zLeafMid + leafT * 0.5 + 0.005,
                  0.036,
                  strapTop - strapBot,
                  0.008,
                ),
                2,
              ),
            );
            const wheel = revolveClosedProfile(
              [
                [0, -0.006],
                [0.036, -0.006],
                [0.036, -0.002],
                [0.028, 0],
                [0.036, 0.002],
                [0.036, 0.006],
                [0, 0.006],
              ],
              18,
            );
            xformRawX(wheel, hx, railY + 0.032, zRail, Math.PI * 0.5, 0, 0);
            add(k, tagRaw(wheel, 2));
          }
        }
      } else if (isBypass) {
        // Closet bypass: 2-3 overlapping panels, one top-track channel each
        // (the staggered-rail layout of kit-interior's 'bypass-double'
        // shower door), a floor guide, and per-panel slide metadata. A static
        // `openFraction` slides only panel 0, so the opening really opens.
        if (includeFrame) emitPortalFrame();
        const n = nBy;
        const trackH = 0.045;
        const pitch = leafT + 0.012;
        const zSpan = (n - 1) * pitch;
        const overlap = Math.min(0.05, w * 0.04);
        const pw = (w - 0.006 + (n - 1) * overlap) / n;
        const step = pw - overlap;
        const trackD = zSpan + leafT + 0.016;
        const tH = recessedTrack ? 0.0036 : trackH;
        const gH = recessedTrack ? 0.0036 : 0.02;
        add(
          -1,
          tagRaw(buildBox(0, h - tH * 0.5 - 2e-4, 0, w - 4e-4, tH, trackD), 4),
          tagRaw(buildBox(0, gH * 0.5, 0, 0.05, gH, trackD - 0.006), 4),
        );
        const y0 = recessedTrack ? 0.004 : 0.025;
        const lh = recessedTrack ? h - 0.008 : h - trackH - 0.029;
        for (let i = 0; i < n; i++) {
          const x0 = -hW + 0.003 + pw * 0.5 + i * step;
          const dir = x0 > 1e-9 ? -1 : 1;
          const zMid = zSpan * 0.5 - i * pitch;
          const off = i === 0 ? openFrac * step : 0;
          const leaf = buildDoorLeaf(pw, lh, y0, leafT, -dir, 'none');
          xformList(leaf, x0 + dir * off, 0, zMid);
          add(i, ...leaf);
          addLeaf('slide', x0, zMid, [dir, 0, 0], {
            travel: r6(step),
            offset: r6(off),
          });
        }
      } else if (operation === 'pocket') {
        const biPart = slideSide === 'bi-parting' || options.leaves === 2;
        const pDir = slideSide === 'left' ? -1 : 1;
        if (includeFrame) {
          // Header across full doorway + solid strike jamb (or split jambs on pocket side(s))
          add(-1, buildBox(0, h + fw * 0.5, 0, w + 2 * fw, fw, fd));
          const cheekT = Math.max(0.015, (fd - leafT - 0.012) * 0.5);
          const zCheek = fd * 0.5 - cheekT * 0.5;
          const zInner = zCheek - cheekT * 0.5;
          const linerT = 0.002;
          const emitSplitLiner = trimless && zInner - linerT - 4e-4 > leafT * 0.5 + 0.001;
          const zLiner = zInner - linerT * 0.5 - 2e-4;
          for (const side of [-1, 1]) {
            const jx = side * (hW + fw * 0.5);
            const isSplit = biPart || side === pDir;
            if (isSplit) {
              add(
                -1,
                buildBox(jx, h * 0.5 - 2e-4, zCheek, fw, h - 4e-4, cheekT),
                buildBox(jx, h * 0.5 - 2e-4, -zCheek, fw, h - 4e-4, cheekT),
              );
              if (emitSplitLiner) {
                add(
                  -1,
                  tagRaw(
                    buildBox(jx, h * 0.5 - 0.002, zLiner, fw - 4e-4, h - 0.006, linerT),
                    5,
                  ),
                  tagRaw(
                    buildBox(jx, h * 0.5 - 0.002, -zLiner, fw - 4e-4, h - 0.006, linerT),
                    5,
                  ),
                );
              }
            } else {
              add(-1, buildBox(jx, h * 0.5 - 2e-4, 0, fw, h - 4e-4, fd));
            }
          }
          // Trimless pocket overhead header track groove reveal strip
          if (trimless) {
            const grooveD = Math.min(leafT + 0.008, Math.max(leafT, zInner * 1.9));
            add(
              -1,
              tagRaw(buildBox(0, h - 0.002, 0, Math.max(0.05, w - 8e-4), 0.0036, grooveD), 5),
            );
          }
        }
        const nLeaves = biPart ? 2 : 1;
        const lw = nLeaves === 2 ? hW - 0.002 : w - 0.004;
        const pocketTravel = lw * pocketTravelVal;
        for (let k = 0; k < nLeaves; k++) {
          const dir = nLeaves === 2 ? (k === 0 ? -1 : 1) : pDir;
          const xClosed = nLeaves === 2 ? dir * (lw * 0.5 + 0.001) : 0;
          const xSlide = xClosed + dir * openFrac * pocketTravel;
          const leaf = buildDoorLeaf(lw, h - 0.008, 0.004, leafT, -dir, 'none');
          xformList(leaf, xSlide, 0, 0);
          add(k, ...leaf);
          addLeaf('slide', xClosed, 0, [dir, 0, 0], {
            travel: r6(pocketTravel),
            offset: r6(openFrac * pocketTravel),
          });
        }
      } else if (operation === 'bifold') {
        if (includeFrame) emitPortalFrame();
        const gap = includeFrame ? 0.003 : 0;
        const nPairs = options.leaves === 4 ? 2 : 1;
        const pairW = (w - 2 * gap - (nPairs === 2 ? 0.004 : 0)) / nPairs;
        const panelW = (pairW - 0.004) * 0.5;
        const theta = openFrac * ((76 * Math.PI) / 180);
        for (let p = 0; p < nPairs; p++) {
          const anchorLeft = nPairs === 2 ? p === 0 : hingeSide === 'left';
          const sgn = anchorLeft ? 1 : -1;
          const xPin = anchorLeft ? -hW + gap : hW - gap;
          // Panel A hinged at outer jamb xPin
          const panA = buildDoorLeaf(
            panelW,
            h - gap - 0.008,
            0.004,
            leafT,
            0,
            'none',
          );
          xformList(panA, xPin + sgn * panelW * 0.5, 0, 0);
          const rotA = -sgn * swingDir * theta;
          xformList(panA, 0, 0, 0, rotA, xPin, swingDir * leafT * 0.5);
          add(2 * p, ...panA);
          const rotAFull = -sgn * swingDir * ((76 * Math.PI) / 180);
          addLeaf('rotate', xPin, swingDir * leafT * 0.5, [0, 1, 0], {
            openAngleDeg: deg(rotAFull),
            angleDeg: deg(rotA),
          });

          // Hinge knuckle connecting Panel A to Panel B: the closed knuckle
          // (xPin + sgn * L, 0) carried by Panel A's rotation about its pivot.
          const kdx = sgn * (panelW + 0.004);
          const kdz = -swingDir * leafT * 0.5;
          const xKnuckle = xPin + kdx * Math.cos(rotA) + kdz * Math.sin(rotA);
          const zKnuckle =
            swingDir * leafT * 0.5 -
            kdx * Math.sin(rotA) +
            kdz * Math.cos(rotA);
          const panB = buildDoorLeaf(
            panelW,
            h - gap - 0.008,
            0.004,
            leafT,
            -sgn,
            'none',
          );
          xformList(panB, xKnuckle + sgn * panelW * 0.5, 0, zKnuckle);
          xformList(panB, 0, 0, 0, -rotA, xKnuckle, zKnuckle);
          add(2 * p + 1, ...panB);
          // Folds against panel A about the knuckle, which rides on panel A.
          addLeaf('rotate', xPin + sgn * (panelW + 0.004), 0, [0, 1, 0], {
            openAngleDeg: deg(-2 * rotAFull),
            angleDeg: deg(-2 * rotA),
            parent: 2 * p,
          });
        }
      } else {
        // 'swing': single or double (French/corridor/arched) hinged doors
        if (includeFrame) emitPortalFrame();
        const gap = includeFrame ? 0.003 : 0;
        const nLeaves = options.leaves === 2 ? 2 : 1;
        const lw = nLeaves === 2 ? (w - 2 * gap - 0.004) * 0.5 : w - 2 * gap;
        const lh = h - gap - 0.004;
        const effDeg = hasExplicitAngle ? openDeg : swingDir * openDeg;
        const angRad = (effDeg * Math.PI) / 180;
        // Full-open target: an explicit non-zero `openAngleDeg`, else 85 deg.
        const fullDeg =
          hasExplicitAngle && Math.abs(openDeg) > 1e-6
            ? openDeg
            : swingDir * 85;

        for (let k = 0; k < nLeaves; k++) {
          const isRightHinge = nLeaves === 2 ? k === 1 : hingeSide === 'right';
          const latchSign = isRightHinge ? -1 : 1;
          const archMode = !isArched
            ? 'none'
            : nLeaves === 1
              ? 'full'
              : k === 0
                ? 'left-half'
                : 'right-half';
          const leaf = buildDoorLeaf(lw, lh, 0.004, leafT, latchSign, archMode);
          const cx =
            nLeaves === 2 ? (k === 0 ? -1 : 1) * (lw * 0.5 + 0.002) : 0;
          xformList(leaf, cx, 0, 0);
          if (Math.abs(angRad) > 1e-6) {
            const pivotX = cx + (isRightHinge ? lw * 0.5 : -lw * 0.5);
            const pivotZ = (angRad >= 0 ? 1 : -1) * leafT * 0.5;
            const rotY = (isRightHinge ? 1 : -1) * angRad;
            xformList(leaf, 0, 0, 0, rotY, pivotX, pivotZ);
          }
          add(k, ...leaf);
          const hingeSign = isRightHinge ? 1 : -1;
          addLeaf(
            'rotate',
            cx + (isRightHinge ? lw * 0.5 : -lw * 0.5),
            (fullDeg >= 0 ? 1 : -1) * leafT * 0.5,
            [0, 1, 0],
            {
              openAngleDeg: r6(hingeSign * fullDeg),
              angleDeg: r6(hingeSign * effDeg),
            },
          );
        }
      }

      const part =
        options.part === 'frame' || options.part === 'leaves'
          ? options.part
          : 'all';
      const li = options.leafIndex;
      // Any explicit leafIndex selects one leaf; invalid values match none.
      const oneLeaf = part === 'leaves' && li != null;
      const wantLeaf = oneLeaf ? Math.floor(num(li, -2)) : -1;
      const kept =
        part === 'all'
          ? parts
          : parts.filter((_, i) =>
              part === 'frame'
                ? owners[i] < 0
                : owners[i] >= 0 && (!oneLeaf || owners[i] === wantLeaf),
            );
      const {buf: merged, groups} = mergeGrouped(kept);
      if (origin === 'center') xformRaw(merged, 0, -h * 0.5, 0);

      const maxDoorMat = groups.reduce((mx, gr) => Math.max(mx, gr.mat), 0);
      applyBuffers(
        this,
        merged,
        'DoorGeometry',
        {
          style,
          operation,
          leaves: isSectional
            ? nSections
            : isBypass
              ? nBy
              : isSlider
                ? sliderPanelCount
                : (options.leaves ?? 1),
          ...(isSlider ? {trackPattern: sliderPatternStr} : {}),
          ...(style === 'full-lite'
            ? {
                stileWidth: flStileOpt,
                railWidth: flRailOpt,
                bottomRailHeight: flBotRailOpt,
              }
            : {}),
          ...(isSectional ? {sections: nSections, trackRadius: Math.min(secTrackR, Math.max(0.15, secHeadroom))} : {}),
          ...(operation === 'pocket' ? {pocketRecess: pocketRecessVal, pocketTravelFraction: pocketTravelVal} : {}),
          ...(recessedTrack ? {recessedTrack: true} : {}),
          ...(verticalGrain ? {grainDirection: 'vertical'} : {}),
          hinge: hingeSide,
          handle: handleStyle,
          width: w,
          height: h,
          thickness: leafT,
          includeFrame,
          openFraction: openFrac,
          openAngleDeg: openDeg,
          glazing: hasGlazing,
          trimless,
          returnGrille,
          splitFrame: split,
          ...(part === 'all'
            ? {}
            : {part, ...(oneLeaf ? {leafIndex: wantLeaf} : {})}),
        },
        groups,
      );
      this.userData.materialSlots = [
        split ? 'extFrame' : 'frame',
        'glass',
        'hardware',
        'intFrame',
        'track',
        'reveal',
      ].slice(0, Math.max(1, maxDoorMat + 1));
      const yDoorBase = origin === 'center' ? -h * 0.5 : 0;
      this.userData.frames = {
        base: {position: [0, yDoorBase, 0], normal: [0, -1, 0], up: [0, 0, 1]},
        threshold: {position: [0, yDoorBase, 0], normal: [0, 0, 1], up: [0, 1, 0]},
        front: {position: [0, yDoorBase, leafT * 0.5], normal: [0, 0, 1], up: [0, 1, 0]},
        back: {position: [0, yDoorBase, -leafT * 0.5], normal: [0, 0, -1], up: [0, 1, 0]},
      };
      this.userData.leaves = leafInfo;
    }
  }

  // --- 5. WindowGeometry ---
  class WindowGeometry extends BufferGeometry {
    constructor(options: WindowOptions = {}) {
      super();
      vOpt('WindowGeometry', options, _k1, _d1, this);
      const style: WindowStyle = options.style ?? 'mullion-grid';
      const isRound = style === 'round';
      const isCorner = style === 'corner-90';
      const w0 = clamp(num(options.width, 1.2), 0.3, 12);
      const h0 = clamp(num(options.height, 1.4), 0.3, 12);
      // Round (oculus) windows use the smaller of width / height as diameter.
      const w = isRound ? Math.min(w0, h0) : w0;
      const h = isRound ? w : h0;
      const fw = clamp(
        num(options.frameWidth, 0.065),
        0.02,
        Math.min(w, h) * 0.25,
      );
      const fd = clamp(num(options.frameDepth, 0.14), 0.03, 1.0);
      const openFrac = clamp(num(options.openFraction, 0), 0, 1);
      const topOpenFrac = clamp(num(options.topOpenFraction, 0), 0, 1);
      const hingeSide = options.hinge === 'right' ? 'right' : 'left';
      const hasSill = options.sill !== false && !isRound;
      const hasCasing = Boolean(options.casing) && !isRound && !isCorner;
      const hasGlazing = options.glazing !== false;
      const wallD =
        options.wallDepth !== undefined
          ? clamp(num(options.wallDepth, fd), fd, 1.5)
          : fd;
      const flushInt = options.interiorFrame === 'flush-return';
      const maxRec = !isCorner && wallD > fd + 1e-4 ? (wallD - fd) * 0.5 : 0;
      const zRec = maxRec > 0 ? -clamp(num(options.recess, 0), -maxRec, maxRec) : 0;
      const split =
        options.splitFrame === true ||
        options.exteriorFinish !== undefined ||
        options.interiorFinish !== undefined ||
        (!isCorner && !flushInt && wallD > fd + 1e-4);
      const roundSegs = clampInt(options.segments, 16, 128, 64);
      const origin = options.origin ?? 'sill';

      const hW = w * 0.5;
      const isArched = style === 'arched';
      const retW = clamp(num(options.returnWidth, w), 0.3, 12);
      const cornerPostW = isCorner
        ? clamp(num(options.cornerPostWidth, 0), 0, Math.min(fd, Math.max(0, Math.min(w - fw, retW - fw) * 0.4)))
        : 0;
      const gt = Math.min(0.006, Math.max(0.002, fd * 0.35));
      const isOperableSash =
        style === 'single-hung' ||
        style === 'double-hung' ||
        style === 'slider' ||
        style === 'casement' ||
        style === 'awning' ||
        style === 'hopper';

      const defaultCols =
        style === 'mullion-grid' || style === 'arched' ? 2 : 1;
      const defaultRows =
        style === 'mullion-grid' || style === 'arched' ? 2 : 1;
      const cols = clampInt(
        options.mullionsX ?? options.cols,
        1,
        16,
        defaultCols,
      );
      const rows = clampInt(
        options.mullionsY ?? options.rows,
        1,
        16,
        defaultRows,
      );

      const parts: RawBufs[] = [];
      // Parts split in their closed, unrotated pose (sashes before opening,
      // corner legs with their own exterior axis); the rest split at the end.
      const pre = new Set<RawBufs>();
      const sp = (list: RawBufs[], ax: 'z' | 'x' | 'zx' = 'z'): RawBufs[] => {
        const out = list.flatMap((b) => splitNz(b, split, ax));
        for (const b of out) pre.add(b);
        return out;
      };
      const ring = (r: number, cy: number): Pt2[] => {
        const pts: Pt2[] = [];
        for (let i = 0; i < roundSegs; i++) {
          const a = (TAU * i) / roundSegs;
          pts.push([r * Math.cos(a), cy + r * Math.sin(a)]);
        }
        return pts;
      };

      if (isRound) {
        // Oculus: circular frame ring + one round glazing disc.
        const R = hW;
        const rIn = Math.max(R * 0.3, R - fw);
        parts.push(
          extrudeProfile(ring(R, R), [ring(rIn, R)], -fd * 0.5, fd * 0.5, 'z'),
        );
        if (hasGlazing) {
          parts.push(
            tagRaw(
              extrudeProfile(ring(rIn - 1e-3, R), [], -gt * 0.5, gt * 0.5, 'z'),
              1,
            ),
          );
        }
      } else if (isCorner) {
        // Butt-glazed 90 deg corner: X leg along +X (exterior +Z), return leg
        // back along -Z from the +X end (exterior +X), no corner post.
        const e = fd * 0.5;
        // Plan L in (x, z), extruded along Y (profile v = -z).
        const plan = (pts: ReadonlyArray<[number, number]>): Pt2[] =>
          pts.map(([x, z]) => [x, -z] as Pt2);
        const frameL = plan([
          [-hW, e],
          [hW + e, e],
          [hW + e, -retW],
          [hW - e, -retW],
          [hW - e, -e],
          [-hW, -e],
        ]);
        parts.push(
          ...sp([extrudeProfile(frameL, [], h - fw, h, 'y'), extrudeProfile(frameL, [], 0, fw, 'y')], 'zx'),
        );
        const gy0 = fw + 2e-4;
        const gy1 = h - fw - 2e-4;
        parts.push(
          buildBox(-hW + fw * 0.5, (gy0 + gy1) * 0.5, 0, fw, gy1 - gy0, fd),
          ...sp([buildBox(hW, (gy0 + gy1) * 0.5, -retW + fw * 0.5, fd, gy1 - gy0, fw)], 'x'),
        );
        if (cornerPostW > 1e-4) {
          parts.push(
            ...sp([buildBox(hW, (gy0 + gy1) * 0.5, 0, cornerPostW, gy1 - gy0, cornerPostW)], 'zx'),
          );
        }
        if (hasGlazing) {
          const halfGap = Math.max(cornerPostW, gt) * 0.5 + 2e-4;
          const x0 = -hW + fw + 2e-4;
          const x1 = cornerPostW > 1e-4 ? hW - halfGap : hW + gt * 0.5;
          const z0 = -retW + fw + 2e-4;
          const z1 = cornerPostW > 1e-4 ? -halfGap : -gt * 0.5 - 2e-4;
          const gPanes: RawBufs[] = [];
          if (x1 - x0 > 1e-4) gPanes.push(buildBox((x0 + x1) * 0.5, (gy0 + gy1) * 0.5, 0, x1 - x0, gy1 - gy0 - 2e-4, gt));
          if (z1 - z0 > 1e-4) gPanes.push(buildBox(hW, (gy0 + gy1) * 0.5, (z0 + z1) * 0.5, gt, gy1 - gy0 - 2e-4, z1 - z0));
          if (gPanes.length > 0) parts.push(tagRaw(mergeRaw(gPanes), 1));
        }
        if (hasSill) {
          const sD = clamp(num(options.sillDepth, fd + 0.07), fd + 0.02, 0.8);
          const sT = clamp(num(options.sillThickness, 0.04), 0.015, 0.2);
          const b0 = (sD - fd) * (flushInt ? 0.5 : 0.35) - sD * 0.5;
          const b1 = b0 + sD;
          const xs = -hW - fw * 0.8;
          const zEnd = -retW - fw * 0.8;
          parts.push(
            ...sp([extrudeProfile(
              plan([
                [xs, b1],
                [hW + b1, b1],
                [hW + b1, zEnd],
                [hW + b0, zEnd],
                [hW + b0, b0],
                [xs, b0],
              ]),
              [],
              -sT - 1e-4,
              -1e-4,
              'y',
            )], 'zx'),
          );
        }
      } else if (isOperableSash) {
        // Outer perimeter window frame with single clear opening, plus inset operable sash sub-solids!
        const outer: Pt2[] = [
          [-hW, 0],
          [hW, 0],
          [hW, h],
          [-hW, h],
        ];
        const clearW = Math.max(0.08, w - 2 * fw);
        const clearH = Math.max(0.08, h - 2 * fw);
        parts.push(
          extrudeProfile(
            outer,
            [makeOpeningHoleCW(0, fw, clearW, clearH, false)],
            -fd * 0.5,
            fd * 0.5,
            'z',
          ),
        );

        const sw = Math.max(0.018, fw * 0.62);
        const sd = fd * 0.32;
        const clr = 0.0025;

        if (style === 'single-hung' || style === 'double-hung') {
          const sashW = clearW - 2 * clr;
          const sashH = clearH * 0.5 + sw * 0.45;
          const maxTravel = Math.max(0, clearH - sashH - 2 * clr);
          const yUpper =
            fw +
            clearH -
            clr -
            sashH -
            (style === 'double-hung' ? topOpenFrac * maxTravel : 0);
          const yLower = fw + clr + openFrac * maxTravel;
          // Upper sash on exterior (+Z) track, lower sash on interior (-Z) track
          parts.push(
            ...buildFramedLitePanel(
              sashW,
              sashH,
              yUpper,
              sw,
              0.003,
              0.003 + sd,
              cols,
              rows,
              hasGlazing,
            ),
            ...buildFramedLitePanel(
              sashW,
              sashH,
              yLower,
              sw,
              -0.003 - sd,
              -0.003,
              cols,
              rows,
              hasGlazing,
            ),
          );
        } else if (style === 'slider') {
          const solved = resolveSliderPanels(
            options.trackPattern ?? 'XO',
            clearW,
            clr,
            sw * 0.85,
            openFrac,
          );
          const pThick = Math.min(
            sd,
            (fd * 0.8) / Math.max(2, solved.trackCount),
          );
          const zSpan = (solved.trackCount - 1) * (pThick + 0.005);
          for (const pan of solved.panels) {
            const zMid = zSpan * 0.5 - pan.track * (pThick + 0.005);
            const sash = sp(buildFramedLitePanel(
              pan.w,
              clearH - 2 * clr,
              fw + clr,
              sw,
              zMid - pThick * 0.5,
              zMid + pThick * 0.5,
              cols,
              rows,
              hasGlazing,
            ));
            xformList(sash, pan.cx, 0, 0);
            parts.push(...sash);
          }
        } else if (style === 'casement') {
          const nLeaves = options.leaves === 2 ? 2 : 1;
          const sashW =
            nLeaves === 2 ? (clearW - 3 * clr) * 0.5 : clearW - 2 * clr;
          const sashH = clearH - 2 * clr;
          const ang = openFrac * ((72 * Math.PI) / 180);
          for (let k = 0; k < nLeaves; k++) {
            const rightHinged = nLeaves === 2 ? k === 1 : hingeSide === 'right';
            const sash = sp(buildFramedLitePanel(
              sashW,
              sashH,
              fw + clr,
              sw,
              -sd * 0.5,
              sd * 0.5,
              cols,
              rows,
              hasGlazing,
            ));
            const cx =
              nLeaves === 2
                ? (k === 0 ? -1 : 1) * (sashW * 0.5 + clr * 0.5)
                : 0;
            xformList(sash, cx, 0, 0);
            if (ang > 1e-6) {
              const pivotX = cx + (rightHinged ? sashW * 0.5 : -sashW * 0.5);
              xformList(
                sash,
                0,
                0,
                0,
                (rightHinged ? 1 : -1) * ang,
                pivotX,
                sd * 0.5,
              );
            }
            parts.push(...sash);
          }
        } else {
          // 'awning' (top-hinged outward +Z) or 'hopper' (bottom-hinged inward -Z)
          const sashW = clearW - 2 * clr;
          const sashH = clearH - 2 * clr;
          const sash = sp(buildFramedLitePanel(
            sashW,
            sashH,
            fw + clr,
            sw,
            -sd * 0.5,
            sd * 0.5,
            cols,
            rows,
            hasGlazing,
          ));
          const isAwning = style === 'awning';
          const tiltRad = -openFrac * (((isAwning ? 45 : 35) * Math.PI) / 180);
          if (Math.abs(tiltRad) > 1e-6) {
            xformListX(
              sash,
              0,
              0,
              0,
              tiltRad,
              isAwning ? fw + clr + sashH : fw + clr,
              isAwning ? sd * 0.5 : -sd * 0.5,
            );
          }
          parts.push(...sash);
        }
      } else {
        // 'fixed', 'picture', 'mullion-grid', or 'arched'
        const outer: Pt2[] = [
          [-hW, 0],
          [hW, 0],
        ];
        if (isArched) {
          const archR = Math.min(hW, h * 0.45);
          const spY = h - archR;
          const archSegs = Math.max(12, Math.round(roundSegs * 0.5));
          outer.push([hW, spY]);
          for (let i = 1; i < archSegs; i++) {
            const a = (Math.PI * i) / archSegs;
            outer.push([hW * Math.cos(a), spY + archR * Math.sin(a)]);
          }
          outer.push([-hW, spY]);
        } else {
          outer.push([hW, h], [-hW, h]);
        }

        const mulW = Math.min(fw * 0.48, w * 0.06, h * 0.06);
        const availW = Math.max(0.04, w - 2 * fw);
        const availH = Math.max(
          0.04,
          (isArched ? h - Math.min(hW, h * 0.45) : h) - 2 * fw,
        );
        const effCols = clamp(
          Math.min(cols, Math.floor((availW + mulW) / (0.025 + mulW))),
          1,
          16,
        );
        const effRows = clamp(
          Math.min(rows, Math.floor((availH + mulW) / (0.025 + mulW))),
          1,
          16,
        );
        const innerW = availW - (effCols - 1) * mulW;
        const innerH = availH - (effRows - 1) * mulW;
        const paneW = innerW / effCols;
        const paneH = innerH / effRows;
        const holes: Pt2[][] = [];

        if (paneW > 0.015 && paneH > 0.015) {
          for (let r = 0; r < effRows; r++) {
            for (let c = 0; c < effCols; c++) {
              const cx = -hW + fw + c * (paneW + mulW) + paneW * 0.5;
              const y0 = fw + r * (paneH + mulW);
              holes.push(makeOpeningHoleCW(cx, y0, paneW, paneH, false));
              if (hasGlazing && paneW > 0.004 && paneH > 0.004) {
                parts.push(
                  tagRaw(
                    buildBox(
                      cx,
                      y0 + paneH * 0.5,
                      0,
                      paneW - 1e-3,
                      paneH - 1e-3,
                      gt,
                    ),
                    1,
                  ),
                );
              }
            }
          }
        }
        if (isArched) {
          const archR = Math.min(hW, h * 0.45);
          const yCenter = h - archR;
          const fanRx = hW - fw;
          const fanRy = archR - fw;
          const yBase = yCenter + mulW * 0.5;
          if (fanRx > 0.03 && fanRy > mulW * 0.5 + 0.02) {
            const s0 = clamp((yBase - yCenter) / fanRy, 0, 0.85);
            const a0 = Math.asin(s0);
            const fanPts: Pt2[] = [];
            const arcSegs = Math.max(12, Math.round(roundSegs * 0.5));
            for (let i = 0; i <= arcSegs; i++) {
              const a = Math.PI - a0 - ((Math.PI - 2 * a0) * i) / arcSegs;
              fanPts.push([fanRx * Math.cos(a), yCenter + fanRy * Math.sin(a)]);
            }
            holes.push(fanPts);
            const gRx = fanRx - 1e-3;
            const gRy = fanRy - 1e-3;
            const gYBase = yBase + 1e-3;
            if (hasGlazing && gRx > 0.02 && gRy > gYBase - yCenter + 0.01) {
              const gs0 = clamp((gYBase - yCenter) / gRy, 0, 0.88);
              const ga0 = Math.asin(gs0);
              const fanGlassCCW: Pt2[] = [];
              for (let i = 0; i <= arcSegs; i++) {
                const a = ga0 + ((Math.PI - 2 * ga0) * i) / arcSegs;
                fanGlassCCW.push([
                  gRx * Math.cos(a),
                  yCenter + gRy * Math.sin(a),
                ]);
              }
              parts.push(
                tagRaw(extrudeProfile(fanGlassCCW, [], -gt * 0.5, gt * 0.5, 'z'), 1),
              );
            }
          }
        }
        parts.push(extrudeProfile(outer, holes, -fd * 0.5, fd * 0.5, 'z'));
      }

      if (Math.abs(zRec) > 1e-6) xformList(parts, 0, 0, zRec);

      if (hasCasing && !isArched) {
        const cw = fw * 0.85;
        const ct = 0.016;
        const cBot = 2e-4;
        const cSpan = Math.max(fd, wallD);
        const casingFace = hasSill
          ? extrudeProfile(
              [
                [-hW - cw, cBot],
                [-hW, cBot],
                [-hW, h],
                [hW, h],
                [hW, cBot],
                [hW + cw, cBot],
                [hW + cw, h + cw],
                [-hW - cw, h + cw],
              ],
              [],
              cSpan * 0.5 + 2e-4,
              cSpan * 0.5 + 2e-4 + ct,
              'z',
            )
          : extrudeProfile(
              [
                [-hW - cw, -cw],
                [hW + cw, -cw],
                [hW + cw, h + cw],
                [-hW - cw, h + cw],
              ],
              [makeOpeningHoleCW(0, 0, w, h, false)],
              cSpan * 0.5 + 2e-4,
              cSpan * 0.5 + 2e-4 + ct,
              'z',
            );
        parts.push(casingFace);
        if (!flushInt) {
          const casingBack = cloneRaw(casingFace);
          xformRaw(casingBack, 0, 0, -(cSpan + 4e-4 + ct));
          parts.push(casingBack);
        }
      }

      if (hasSill && !isCorner) {
        const sD = clamp(num(options.sillDepth, fd + 0.07), fd + 0.02, 0.8);
        const sT = clamp(num(options.sillThickness, 0.04), 0.015, 0.2);
        parts.push(
          buildBox(0, -sT * 0.5 - 1e-4, zRec + (sD - fd) * (flushInt ? 0.5 : 0.35), w + fw * 1.6, sT, sD),
        );
      }

      // Dual exterior (+Z, group 0) / interior (-Z, group 3) wall-depth jamb return liners
      if (wallD > fd + 1e-4 && !isCorner) {
        const retT = 0.014;
        const zExt0 = zRec + fd * 0.5 + 2e-4;
        const zExt1 = wallD * 0.5;
        const zInt0 = -wallD * 0.5;
        const zInt1 = zRec - fd * 0.5 - 2e-4;
        const pushRet = (outerP: Pt2[], holesP: Pt2[][]) => {
          if (zExt1 - zExt0 > 1e-4) {
            const e = extrudeProfile(outerP, holesP, zExt0, zExt1, 'z');
            pre.add(e);
            parts.push(e);
          }
          if (!flushInt && zInt1 - zInt0 > 1e-4) {
            const inn = tagRaw(extrudeProfile(outerP, holesP, zInt0, zInt1, 'z'), 3);
            pre.add(inn);
            parts.push(inn);
          }
        };
        if (isRound) {
          const R = hW;
          pushRet(ring(R, R), [ring(Math.max(R * 0.3, R - retT), R)]);
        } else if (isArched) {
          const archR = Math.min(hW, h * 0.45);
          const spY = h - archR;
          const archSegs = Math.max(12, Math.round(roundSegs * 0.5));
          const outerRet: Pt2[] = [[-hW, 0], [hW, 0], [hW, spY]];
          for (let i = 1; i < archSegs; i++) {
            const a = (Math.PI * i) / archSegs;
            outerRet.push([hW * Math.cos(a), spY + archR * Math.sin(a)]);
          }
          outerRet.push([-hW, spY]);
          const inHW = Math.max(0.02, hW - retT);
          const inArchR = Math.max(0.02, archR - retT);
          const holeRet: Pt2[] = [[-inHW, retT], [-inHW, spY]];
          for (let i = archSegs - 1; i >= 1; i--) {
            const a = (Math.PI * i) / archSegs;
            holeRet.push([inHW * Math.cos(a), spY + inArchR * Math.sin(a)]);
          }
          holeRet.push([inHW, spY], [inHW, retT]);
          pushRet(outerRet, [holeRet]);
        } else {
          pushRet(
            [[-hW, 0], [hW, 0], [hW, h], [-hW, h]],
            [makeOpeningHoleCW(0, retT, Math.max(0.04, w - 2 * retT), Math.max(0.04, h - 2 * retT), false)],
          );
        }
      }

      const {buf: merged, groups} = mergeGrouped(
        parts.flatMap((b) => (pre.has(b) ? [b] : splitNz(b, split))),
      );
      if (origin === 'center') xformRaw(merged, 0, -h * 0.5, 0);

      applyBuffers(
        this,
        merged,
        'WindowGeometry',
        {
          style,
          width: w,
          height: h,
          cols,
          rows,
          openFraction: openFrac,
          sill: hasSill,
          casing: hasCasing,
          glazing: hasGlazing,
          splitFrame: split,
          wallDepth: wallD,
          ...(isRound ? {segments: roundSegs} : {}),
          ...(isCorner ? {returnWidth: retW, ...(cornerPostW > 1e-4 ? {cornerPostWidth: cornerPostW} : {})} : {}),
          ...(flushInt ? {interiorFrame: 'flush-return'} : {}),
          ...(Math.abs(zRec) > 1e-6 ? {recess: r6(-zRec)} : {}),
        },
        groups,
      );
      const yWinBase = origin === 'center' ? -h * 0.5 : 0;
      this.userData.frames = {
        base: {position: [0, yWinBase, 0], normal: [0, -1, 0], up: [0, 0, 1]},
        sill: {position: [0, yWinBase, 0], normal: [0, 0, 1], up: [0, 1, 0]},
        center: {position: [0, yWinBase + h * 0.5, 0], normal: [0, 0, 1], up: [0, 1, 0]},
        ...(isCorner
          ? {
              corner: {position: [hW, yWinBase, 0], normal: [0.7071, 0, 0.7071], up: [0, 1, 0]},
              return: {position: [hW, yWinBase + h * 0.5, -retW * 0.5], normal: [1, 0, 0], up: [0, 1, 0]},
            }
          : {}),
      };
    }
  }

  // --- 6. RailingGeometry ---
  class RailingGeometry extends BufferGeometry {
    constructor(options: RailingOptions = {}) {
      super();
      vOpt('RailingGeometry', options, _kRail, _dRail, this);
      const origin = options.origin ?? 'floor';
      const built = buildRailingParts(options, this);
      const {buf: merged, groups} = mergeGrouped(built.parts);
      const yOff = origin === 'center' ? -built.height * 0.5 : 0;
      if (yOff) xformRaw(merged, 0, yOff, 0);

      applyBuffers(
        this,
        merged,
        'RailingGeometry',
        {
          style: built.style,
          length: built.length,
          height: built.height,
          bays: built.bays,
          ...(built.usePath
            ? {
                points: built.points,
                cornerPosts: built.cornerPosts,
                transitionPosts: built.transitionPosts,
              }
            : {}),
        },
        groups,
      );
      this.userData.materialSlots = built.slotNames;
      const dir = (a: readonly number[], b: readonly number[]): [number, number, number] => {
        const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
        return [r6((b[0] - a[0]) / l), 0, r6((b[2] - a[2]) / l)];
      };
      const {p0, p1, pa, pb} = built;
      const bp = built.hasPath && !built.collapsed ? [p0[0], p0[1] + yOff, p0[2]] : [0, yOff, 0];
      this.userData.frames = {
        base: {position: bp, normal: [0, -1, 0], up: [0, 0, 1]},
        start: {position: [p0[0], p0[1] + yOff, p0[2]], normal: dir(pa, p0), up: [0, 1, 0]},
        end: {position: [p1[0], p1[1] + yOff, p1[2]], normal: dir(pb, p1), up: [0, 1, 0]},
      };
    }
  }

  // --- 6b. WallHandrailGeometry & createWallHandrailGroup ---
  // tslint:disable-next-line:no-any
  function finishWallHandrailGeo(geo: any, built: WallHandrailBuildResult, includeLed: boolean): void {
    const allParts = includeLed && built.ledParts.length > 0 ? [...built.railParts, ...built.ledParts] : built.railParts;
    const {buf, groups} = mergeGrouped(allParts);
    applyBuffers(
      geo,
      buf,
      'WallHandrailGeometry',
      {
        profile: built.profile,
        diameter: built.diameter,
        wallClearance: built.wallClearance,
        returns: built.returns,
        ledStrip: built.ledStrip,
        length: built.length,
        brackets: built.brackets,
        points: built.points,
      },
      groups,
    );
    geo.userData.materialSlots = includeLed && built.ledStrip ? ['rail', 'hardware', 'emissive'] : ['rail', 'hardware'];
    geo.userData.frames = {
      start: {position: [r6(built.p0[0]), r6(built.p0[1]), r6(built.p0[2])], normal: built.d0, up: [0, 1, 0]},
      end: {position: [r6(built.p1[0]), r6(built.p1[1]), r6(built.p1[2])], normal: built.d1, up: [0, 1, 0]},
    };
  }

  class WallHandrailGeometry extends BufferGeometry {
    constructor(options: WallHandrailOptions) {
      super();
      vOpt('WallHandrailGeometry', options, _kWh, _dWh, this);
      finishWallHandrailGeo(this, buildWallHandrailParts(options, this), true);
    }
  }

  let wallHandrailSeq = 0;

  /**
   * Builds a wall-mounted handrail `THREE.Group` with swept round/square rail,
   * mounting brackets, ADA 90° returns, and (when `ledStrip: true`) a dedicated
   * underside emissive LED strip mesh tagged with `userData.xr.lighting`.
   */
  function createWallHandrailGroup(
    options: WallHandrailGroupOptions,
    materials?: unknown,
    // tslint:disable-next-line:no-any THREE.Group from the host namespace.
  ): any {
    const rawOpts: WallHandrailGroupOptions =
      options && typeof options === 'object' ? options : ({} as WallHandrailGroupOptions);
    return vGrp(
      'createWallHandrailGroup',
      options,
      `${_kWh} name lighting`,
      _dWh,
      () => {
        const [Group, Mesh] = needGM('createWallHandrailGroup');
        const name = pickName(rawOpts.name, `WallHandrail${++wallHandrailSeq}`);
        const built = buildWallHandrailParts(rawOpts);
        const railGeo = new BufferGeometry();
        finishWallHandrailGeo(railGeo, built, false);

        const root = new Group();
        root.name = name;
        const railMesh = new Mesh(railGeo, archMaterials(railGeo, materials));
        railMesh.name = `${name}_rail`;
        root.add(railMesh);

        if (built.ledParts.length > 0) {
          const ledGeo = new BufferGeometry();
          applyBuffers(
            ledGeo,
            mergeRaw(built.ledParts.map((p) => ({...p, mat: 0}))),
            'WallHandrailLedGeometry',
            {length: built.length, points: built.points},
          );
          ledGeo.userData.materialSlots = ['emissive'];
          const ledSpec = Array.isArray(materials)
            ? materials[2]
            : isPlainSpec(materials)
              ? (materials.led ?? materials.emissive)
              : undefined;
          const ledMesh = new Mesh(ledGeo, makeArchSlotMat('emissive', ledSpec));
          ledMesh.name = `${name}_led`;
          attachInteriorLamp(ledMesh, rawOpts.lighting);
          root.add(ledMesh);
        }

        root.userData.wallHandrail = railGeo.parameters;
        return root;
      },
    );
  }

  // --- 7. ColumnGeometry ---
  class ColumnGeometry extends BufferGeometry {
    constructor(options: ColumnOptions = {}) {
      super();
      vOpt('ColumnGeometry', options, 'style height radius diameter entasis flutes baseHeight capitalHeight radialSegments origin', {style: 'tuscan doric fluted square-pilaster h-column', origin: 'floor center'}, this);
      const style = options.style ?? 'doric';
      const h = clamp(num(options.height, 3.0), 0.4, 40);
      const r = clamp(
        options.diameter != null
          ? num(options.diameter, 0.44) * 0.5
          : num(options.radius, 0.22),
        0.04,
        5,
      );
      const entasis = clamp(num(options.entasis, 0.86), 0.6, 1.0);
      const baseH = clamp(
        num(options.baseHeight, Math.min(h * 0.1, r * 1.1)),
        0.02,
        h * 0.3,
      );
      const capH = clamp(
        num(options.capitalHeight, Math.min(h * 0.1, r * 1.05)),
        0.02,
        h * 0.3,
      );
      const radialSegs = clampInt(options.radialSegments, 12, MAX_SEGS, 32);
      const origin = options.origin ?? 'floor';

      let raw: RawBufs;
      if (style === 'h-column') {
        const w = r * 2;
        const tf = w * 0.09;
        const tw = w * 0.065;
        const hw = w * 0.5;
        const profile: Pt2[] = [
          [-hw, -hw],
          [hw, -hw],
          [hw, -hw + tf],
          [tw * 0.5, -hw + tf],
          [tw * 0.5, hw - tf],
          [hw, hw - tf],
          [hw, hw],
          [-hw, hw],
          [-hw, hw - tf],
          [-tw * 0.5, hw - tf],
          [-tw * 0.5, -hw + tf],
          [-hw, -hw + tf],
        ];
        const parts: RawBufs[] = [
          buildBox(0, baseH * 0.25, 0, w * 1.45, baseH * 0.5, w * 1.45),
          extrudeProfile(
            profile,
            [],
            baseH * 0.5 + 2e-4,
            h - baseH * 0.3 - 2e-4,
            'y',
          ),
          buildBox(0, h - baseH * 0.15, 0, w * 1.35, baseH * 0.3, w * 1.35),
        ];
        raw = mergeRaw(parts);
      } else if (style === 'square-pilaster') {
        const w = r * 2;
        const wt = w * entasis;
        raw = mergeRaw([
          buildBox(0, baseH * 0.35, 0, w * 1.35, baseH * 0.7, w * 1.35),
          buildBox(0, baseH * 0.85 + 2e-4, 0, w * 1.15, baseH * 0.3, w * 1.15),
          buildBox(
            0,
            (baseH + h - capH) * 0.5,
            0,
            (w + wt) * 0.5,
            Math.max(0.05, h - baseH - capH - 8e-4),
            (w + wt) * 0.5,
          ),
          buildBox(
            0,
            h - capH * 0.75,
            0,
            wt * 1.2,
            capH * 0.5 - 2e-4,
            wt * 1.2,
          ),
          buildBox(
            0,
            h - capH * 0.25,
            0,
            w * 1.35,
            capH * 0.5 - 2e-4,
            w * 1.35,
          ),
        ]);
      } else {
        // Classical Tuscan / Doric / Fluted order with square plinth + square abacus + revolved echinus/torus!
        const plinthH = baseH * 0.42;
        const abacusH = capH * 0.42;
        const yShaft0 = baseH;
        const yShaft1 = h - capH;
        const rTop = r * entasis;
        const parts: RawBufs[] = [
          buildBox(0, plinthH * 0.5, 0, r * 2.65, plinthH, r * 2.65),
          buildBox(0, h - abacusH * 0.5, 0, r * 2.5, abacusH, r * 2.5),
        ];

        if (style === 'fluted') {
          const flutes = clampInt(options.flutes, 8, 32, 16);
          const ptsPerFlute = 4;
          const totalN = flutes * ptsPerFlute;
          const fluteContour: Pt2[] = [];
          const rMid = (r + rTop) * 0.5;
          const groove = rMid * 0.075;
          for (let i = 0; i < totalN; i++) {
            const a = (i * TAU) / totalN;
            const sub = (i % ptsPerFlute) / ptsPerFlute;
            const dR = -groove * Math.sin(sub * Math.PI);
            fluteContour.push([
              (rMid + dR) * Math.cos(a),
              (rMid + dR) * Math.sin(a),
            ]);
          }
          parts.push(
            revolveClosedProfile(
              [
                [0, plinthH + 2e-4],
                [r * 1.22, plinthH + 2e-4],
                [r * 1.24, plinthH + (baseH - plinthH) * 0.5],
                [r * 1.06, baseH - 2e-4],
                [0, baseH - 2e-4],
              ],
              radialSegs,
            ),
            extrudeProfile(fluteContour, [], yShaft0, yShaft1, 'y'),
            revolveClosedProfile(
              [
                [0, yShaft1 + 2e-4],
                [rMid * 1.04, yShaft1 + 2e-4],
                [r * 1.22, h - abacusH - 2e-4],
                [0, h - abacusH - 2e-4],
              ],
              radialSegs,
            ),
          );
        } else if (style === 'tuscan') {
          // Roman Tuscan order: single bold torus base + unfluted entasis shaft + astragal necking ring + smooth echinus
          const shaftSpan = Math.max(0.04, yShaft1 - yShaft0);
          const revPts: Pt2[] = [
            [0, plinthH + 2e-4],
            [r * 1.24, plinthH + 2e-4],
            [r * 1.26, plinthH + (baseH - plinthH) * 0.5],
            [r * 1.06, plinthH + (baseH - plinthH) * 0.85],
            [r, yShaft0],
            [r * (0.68 + 0.32 * entasis), yShaft0 + shaftSpan * 0.38],
            [r * (0.32 + 0.68 * entasis), yShaft0 + shaftSpan * 0.72],
            [rTop, yShaft0 + shaftSpan * 0.92],
            [rTop * 1.09, yShaft0 + shaftSpan * 0.95],
            [rTop, yShaft1],
            [rTop * 1.05, yShaft1 + (capH - abacusH) * 0.25],
            [r * 1.2, h - abacusH - 2e-4],
            [0, h - abacusH - 2e-4],
          ];
          parts.push(revolveClosedProfile(revPts, radialSegs));
        } else {
          // Classical Doric order: Attic double-torus + scotia base + entasis shaft + crisp necking groove & steeper echinus
          const bSpan = Math.max(0.01, baseH - plinthH);
          const shaftSpan = Math.max(0.04, yShaft1 - yShaft0);
          const revPts: Pt2[] = [
            [0, plinthH + 2e-4],
            [r * 1.26, plinthH + 2e-4],
            [r * 1.28, plinthH + bSpan * 0.28],
            [r * 1.12, plinthH + bSpan * 0.52],
            [r * 1.18, plinthH + bSpan * 0.76],
            [r, yShaft0],
            [r * (0.65 + 0.35 * entasis), yShaft0 + shaftSpan * 0.35],
            [r * (0.3 + 0.7 * entasis), yShaft0 + shaftSpan * 0.7],
            [rTop * 0.96, yShaft0 + shaftSpan * 0.96],
            [rTop, yShaft1],
            [rTop * 1.08, yShaft1 + (capH - abacusH) * 0.22],
            [r * 1.24, h - abacusH - 2e-4],
            [0, h - abacusH - 2e-4],
          ];
          parts.push(revolveClosedProfile(revPts, radialSegs));
        }
        raw = mergeRaw(parts);
      }

      if (origin === 'center') xformRaw(raw, 0, -h * 0.5, 0);

      applyBuffers(this, raw, 'ColumnGeometry', {
        style,
        height: h,
        radius: r,
        entasis,
      });
    }
  }

  // --- 8. ArchwayGeometry ---
  class ArchwayGeometry extends BufferGeometry {
    constructor(options: ArchwayOptions = {}) {
      super();
      vOpt('ArchwayGeometry', options, 'profile span innerWidth height innerHeight pierWidth crownHeight depth thickness keystone impost origin', {profile: 'semicircular segmental pointed', origin: 'floor center'}, this);
      const profile = options.profile ?? 'semicircular';
      const span = clamp(num(options.span ?? options.innerWidth, 1.8), 0.4, 20);
      const innerH = clamp(
        num(options.height ?? options.innerHeight, 2.6),
        0.6,
        25,
      );
      const pierW = clamp(num(options.pierWidth, 0.45), 0.1, 5);
      const crownH = clamp(num(options.crownHeight, 0.45), 0.1, 5);
      const depth = clamp(
        num(options.depth ?? options.thickness, 0.4),
        0.08,
        10,
      );
      const hasKeystone = options.keystone !== false;
      const hasImpost = options.impost !== false;
      const origin = options.origin ?? 'floor';

      const hs = span * 0.5;
      const totalW = span + 2 * pierW;
      const totalH = innerH + crownH;
      const hW = totalW * 0.5;
      const hD = depth * 0.5;

      let archRise = Math.min(hs, innerH * 0.48);
      if (profile === 'segmental')
        archRise = Math.min(hs * 0.45, innerH * 0.35);
      if (profile === 'pointed') archRise = Math.min(hs * 1.35, innerH * 0.58);
      const springY = innerH - archRise;

      // Build CCW portal elevation contour in `(x, y)`:
      // left pier base -> inner left jamb -> arch intrados -> inner right jamb -> right pier base -> outer top!
      const outer: Pt2[] = [
        [-hW, 0],
        [-hs, 0],
        [-hs, springY],
      ];
      const segs = 16;
      if (profile === 'pointed') {
        // Two-centered pointed Gothic arch meeting cleanly at `(0, innerH)`
        const R = (hs * hs + archRise * archRise) / (2 * hs);
        const cxR = R - hs; // center on +X for left intrados
        const topAng = Math.asin(clamp(archRise / R, 0, 1));
        for (let i = 1; i <= segs / 2; i++) {
          const a = Math.PI - (topAng * i) / (segs / 2);
          outer.push([cxR + R * Math.cos(a), springY + R * Math.sin(a)]);
        }
        const cxL = -cxR; // center on -X for right intrados
        for (let i = 1; i < segs / 2; i++) {
          const a = topAng * (1 - i / (segs / 2));
          outer.push([cxL + R * Math.cos(a), springY + R * Math.sin(a)]);
        }
      } else if (profile === 'segmental') {
        const R = (hs * hs + archRise * archRise) / (2 * archRise);
        const yc = springY + archRise - R;
        const ha = Math.asin(clamp(hs / R, 0, 1));
        for (let i = 1; i < segs; i++) {
          const a = Math.PI * 0.5 + ha - (2 * ha * i) / segs;
          outer.push([R * Math.cos(a), yc + R * Math.sin(a)]);
        }
      } else {
        for (let i = 1; i < segs; i++) {
          const a = Math.PI - (Math.PI * i) / segs;
          outer.push([hs * Math.cos(a), springY + archRise * Math.sin(a)]);
        }
      }
      outer.push([hs, springY], [hs, 0], [hW, 0], [hW, totalH], [-hW, totalH]);

      const parts: RawBufs[] = [extrudeProfile(outer, [], -hD, hD, 'z')];

      if (hasImpost && springY > 0.25) {
        const impH = Math.min(0.1, springY * 0.12);
        const impProj = 0.035;
        parts.push(
          buildBox(
            -hs - pierW * 0.5,
            springY - impH * 0.5,
            0,
            pierW + impProj * 2,
            impH,
            depth + impProj * 2,
          ),
          buildBox(
            hs + pierW * 0.5,
            springY - impH * 0.5,
            0,
            pierW + impProj * 2,
            impH,
            depth + impProj * 2,
          ),
        );
      }
      if (hasKeystone) {
        const kwBot = span * 0.08;
        const kwTop = span * 0.13;
        const kh = Math.min(
          crownH * 0.85,
          Math.max(0.08, archRise * 0.75),
          span * 0.4,
        );
        const drop = Math.min(kh * 0.12, archRise * 0.18);
        const keyPts: Pt2[] = [
          [-kwBot * 0.5, innerH - drop],
          [kwBot * 0.5, innerH - drop],
          [kwTop * 0.5, innerH + kh - drop],
          [-kwTop * 0.5, innerH + kh - drop],
        ];
        parts.push(extrudeProfile(keyPts, [], -hD - 0.035, hD + 0.035, 'z'));
      }

      const merged = mergeRaw(parts);
      if (origin === 'center') xformRaw(merged, 0, -totalH * 0.5, 0);

      applyBuffers(this, merged, 'ArchwayGeometry', {
        profile,
        span,
        height: innerH,
        totalWidth: totalW,
        totalHeight: totalH,
        depth,
      });
    }
  }

  // --- 10. Door rigs (frame + pivoting / sliding leaf groups) ---
  let doorSeq = 0;
  /**
   * Builds a `THREE.Group` door rig: a stationary `<name>_frame` mesh plus one
   * `<name>_leaf<i>` pivot group per leaf, placed at the leaf's hinge (or
   * closed center for sliding leaves) with a `KHR_interactivity` `onSelect`
   * `toggleTransform` that swings or slides the leaf open. Leaves start closed
   * by default, or ajar/open at `openFraction` when provided (`0..1`); swing
   * leaves open to `openAngleDeg` (default 85 deg in `swingDirection`), bifold
   * panels fold 76 deg (each follower panel is a child pivot toggled from its
   * lead panel), sliding leaves travel fully. Set `linkedLeaves: true` so
   * clicking any operable leaf on a multi-leaf door toggles every leaf in sync.
   * `materials` may be a `Material`, a `[panel, glass, hardware]` array,
   * `{frame?, leaf?}`, or two-finish `{extFrame, intFrame, glass?, hardware?,
   * leaf?}` (frame and leaves become `splitFrame` geometry with 4-slot
   * `[extFrame, glass, hardware, intFrame]` materials); `options.frameMaterial`
   * overrides `<name>_frame`. Bypass panels each get their own slide toggle.
   */
  function createDoorGroup(
    options: DoorGroupOptions = {},
    materials?: unknown,
    // tslint:disable-next-line:no-any THREE.Group from the host namespace.
  ): any {
    return vGrp('createDoorGroup', options, _k0 + ' name duration frameMaterial linkedLeaves', _d0, () => {
    const [Group, Mesh] = needGM('createDoorGroup');
    const opts: DoorGroupOptions =
      options && typeof options === 'object' ? options : {};
    const name = pickName(opts.name, `Door${++doorSeq}`);
    const duration = clamp(num(opts.duration, 0.6), 0, 10);
    const initFrac =
      opts.openFraction != null ? clamp(num(opts.openFraction, 0), 0, 1) : 0;
    const isBy = opts.operation === 'bypass';
    const isSec = opts.operation === 'sectional';
    // Bypass panels share an opening; linking them would swap or collide them.
    const linked = opts.linkedLeaves === true && !isBy;
    const isPartMap =
      isPlainSpec(materials) &&
      'frame leaf extFrame intFrame glass hardware track reveal'.split(' ').some(
        (k) => Object.prototype.hasOwnProperty.call(materials, k) && materials[k] != null,
      );
    const pm = (isPartMap ? materials : {}) as Record<string, unknown>;
    const hasPm = (k: string) => isPartMap && Object.prototype.hasOwnProperty.call(pm, k) && pm[k] != null;
    const ownPm = (k: string) => (hasPm(k) ? pm[k] : undefined);
    // Two-finish frames: `{extFrame, intFrame, glass?, hardware?, track?, reveal?}`.
    const two = hasPm('extFrame') || hasPm('intFrame');
    const normSlot = (slot: string, v: unknown) =>
      v == null || Array.isArray(v) || isArchMatInstance(v)
        ? v
        : makeArchSlotMat(slot, v);
    const ext = normSlot('frame', ownPm('extFrame') ?? ownPm('intFrame'));
    const pmGlass = normSlot('glass', ownPm('glass'));
    const pmHw = normSlot('hardware', ownPm('hardware'));
    const pmInt = normSlot('frame', ownPm('intFrame'));
    const pmTrack = hasPm('track') ? makeArchSlotMat('track', ownPm('track')) : undefined;
    const pmReveal = hasPm('reveal') ? makeArchSlotMat('reveal', ownPm('reveal')) : undefined;
    let lazyGlass: unknown;
    let lazyHw: unknown;
    let lazyTrack: unknown;
    let lazyReveal: unknown;
    const getGlassMat = () => pmGlass ?? (lazyGlass ?? (lazyGlass = defaultArchSlotMat('glass')));
    const getHwMat = () => pmHw ?? (lazyHw ?? (lazyHw = defaultArchSlotMat('hardware')));
    const getTrackMat = () => pmTrack ?? (lazyTrack ?? (lazyTrack = defaultTrackMat()));
    const getRevealMat = () => pmReveal ?? (lazyReveal ?? (lazyReveal = defaultRevealMat()));
    const four = [ext, pmGlass, pmHw ?? ext, pmInt ?? ext];
    const leafMaterials = isPartMap
      ? two
        ? (normSlot('frame', ownPm('leaf')) ?? four)
        : normSlot('frame', ownPm('leaf') ?? ownPm('frame'))
      : materials;
    const frameMaterials =
      opts.frameMaterial !== undefined
        ? opts.frameMaterial
        : isPartMap
          ? two
            ? four
            : normSlot('frame', ownPm('frame') ?? ownPm('leaf'))
          : materials;
    const splitF = opts.splitFrame === true || (two && opts.frameMaterial === undefined);
    const splitL = opts.splitFrame === true || (two && !hasPm('leaf'));
    // tslint:disable-next-line:no-any
    const resolveDoorMats = (geo: any, rawMat: unknown, splitOn: boolean): unknown => {
      let mx = 0;
      let hasGlassGrp = false;
      let hasHwGrp = false;
      if (Array.isArray(geo?.groups)) {
        for (const gr of geo.groups) {
          const mi = gr?.materialIndex ?? 0;
          if (mi > mx) mx = mi;
          if (mi === 1) hasGlassGrp = true;
          if (mi === 2) hasHwGrp = true;
        }
      }
      if (rawMat == null) {
        if (isPartMap && (pmGlass != null || pmHw != null || pmTrack != null || pmReveal != null)) {
          return archMaterials(geo, pm);
        }
        if (hasGlassGrp) return archMaterials(geo);
        return rawMat;
      }
      if (Array.isArray(rawMat)) {
        if (rawMat.length === 0) return rawMat;
        const needLen = Math.max(rawMat.length, splitOn ? 4 : 0, mx + 1);
        const hasSparseHole = rawMat.some((m) => m == null);
        const hasScalar = rawMat.some((m) => m != null && !isArchMatInstance(m));
        if (needLen <= rawMat.length && !hasSparseHole && !hasScalar && pmTrack === undefined && pmReveal === undefined) {
          return rawMat;
        }
        const out = rawMat.map((m, i) =>
          m == null ? m : normSlot(i === 1 ? 'glass' : i === 2 ? 'hardware' : i === 4 ? 'track' : i === 5 ? 'reveal' : 'frame', m),
        );
        const b0 = out[0] ?? defaultArchSlotMat('frame');
        for (let i = 0; i < out.length; i++) {
          if (out[i] == null) {
            if (i === 1 && hasGlassGrp) out[i] = getGlassMat();
            else if (i === 4) out[i] = getTrackMat();
            else if (i === 5) out[i] = getRevealMat();
            else out[i] = b0;
          }
        }
        while (out.length < needLen) {
          const idx = out.length;
          if (idx === 1 && hasGlassGrp) out.push(getGlassMat());
          else if (idx === 2 && hasGlassGrp && hasHwGrp) out.push(getHwMat());
          else if (idx === 4) out.push(getTrackMat());
          else if (idx === 5) out.push(getRevealMat());
          else out.push(b0);
        }
        if (pmTrack !== undefined && out.length > 4) out[4] = pmTrack;
        if (pmReveal !== undefined && out.length > 5) out[5] = pmReveal;
        return out;
      }
      const normRaw = normSlot('frame', rawMat);
      if (!splitOn && !hasGlassGrp && mx < 4 && (!isPartMap || (pmGlass == null && pmHw == null && pmTrack === undefined && pmReveal === undefined))) {
        return normRaw;
      }
      const needLen = Math.max(splitOn ? 4 : 3, mx + 1);
      const out = [
        normRaw,
        hasGlassGrp ? getGlassMat() : (isPartMap ? pmGlass ?? normRaw : normRaw),
        isPartMap ? pmHw ?? normRaw : hasHwGrp ? getHwMat() : normRaw,
      ];
      if (needLen > 3) out.push(isPartMap ? pmInt ?? normRaw : normRaw);
      if (needLen > 4) out.push(getTrackMat());
      if (needLen > 5) out.push(getRevealMat());
      return out;
    };
    const base: DoorOptions = {...opts, part: 'all', leafIndex: undefined};
    const mk = (geo: unknown, nm: string, x: number, y: number, z: number, mat: unknown) => mkMesh(Mesh, geo, nm, x, y, z, mat, true);
    const frameGeo = new DoorGeometry({...base, part: 'frame', splitFrame: splitF});
    const frameMats = resolveDoorMats(frameGeo, frameMaterials, splitF);
    // Per-leaf initial fraction (bypass doors pose only panel 0).
    const leafFrac = (lf: DoorLeafInfo): number =>
      lf.motion === 'slide' && (lf.travel ?? 0) > 1e-9 && lf.offset != null
        ? clamp(lf.offset / (lf.travel ?? 1), 0, 1)
        : initFrac;
    const leaves = (frameGeo.userData.leaves || []) as DoorLeafInfo[];
    const root = new Group();
    root.name = name;
    root.userData.door = {leaves};
    if (isBy && opts.linkedLeaves === true) {
      kd(root, 'createDoorGroup.linkedLeaves', 'ignored for bypass', true);
    }
    if (isBy && opts.leaves != null && opts.leaves !== 2 && opts.leaves !== 3) {
      kd(root, 'createDoorGroup.leaves', `bypass uses 2 or 3 leaves (got ${opts.leaves})`, true);
    }
    if (frameGeo.index && frameGeo.index.count > 0) {
      root.add(mk(frameGeo, `${name}_frame`, 0, 0, 0, frameMats));
    }
    if (isSec) {
      const secDur = clamp(num(opts.duration, 2.2), 0.1, 20);
      const secW = clamp(num(opts.width, 2.7), 0.4, 8);
      const secH = clamp(num(opts.height, 2.2), 1.0, 5);
      const secLeafT = clamp(num(opts.thickness, 0.045), 0.02, 0.2);
      const secFd = clamp(num(opts.frameDepth, 0.2), secLeafT + 0.04, 1.0);
      const nSec = clampInt(opts.sections, 3, 8, 4);
      const secHead = clamp(num(opts.headroom, 0.35), 0.25, 1.2);
      const secR = Math.min(clamp(num(opts.trackRadius, 0.30), 0.15, 0.50), Math.max(0.15, secHead));
      const zClosed = -secFd * 0.5 + secLeafT * 0.5 + 0.01;
      const yArc = secH;
      const zCenter = zClosed - secR;
      const arcLen = Math.PI * 0.5 * secR;
      const panelH = secH / nSec;
      const totalTravel = secH + arcLen * 0.5 + 0.05;
      const yOff = opts.origin === 'center' ? -secH * 0.5 : 0;
      const evalTrack = (s: number): {y: number; z: number; rx: number} => {
        if (s <= yArc) return {y: s, z: zClosed, rx: 0};
        if (s <= yArc + arcLen) {
          const th = (s - yArc) / secR;
          return {
            y: yArc + secR * Math.sin(th),
            z: zCenter + secR * Math.cos(th),
            rx: -th,
          };
        }
        return {y: yArc + secR, z: zCenter - (s - yArc - arcLen), rx: -Math.PI * 0.5};
      };
      const clipName = `${name}_sectionalToggle`;
      const closedBase: DoorOptions = {...base, openFraction: 0, openAngleDeg: 0};
      const samples = 17;
      const times: number[] = [];
      for (let si = 0; si < samples; si++) {
        times.push((si / (samples - 1)) * secDur);
      }
      // tslint:disable-next-line:no-any
      const tracks: any[] = [];
      const VecTrack = threeNs.VectorKeyframeTrack;
      const QuatTrack = threeNs.QuaternionKeyframeTrack;
      const AnimClip = threeNs.AnimationClip;
      const panelNames: string[] = [];
      for (let k = 0; k < nSec; k++) {
        const sClosed = (k + 0.5) * panelH;
        const initPose = evalTrack(sClosed + initFrac * totalTravel);
        const panelGroup = new Group();
        const pName = `${name}_panel${k}`;
        panelGroup.name = pName;
        panelNames.push(pName);
        panelGroup.position.set(0, r6(yOff + initPose.y), r6(initPose.z));
        if (Math.abs(initPose.rx) > 1e-6) {
          const sh = Math.sin(initPose.rx * 0.5);
          const ch = Math.cos(initPose.rx * 0.5);
          if (typeof panelGroup.quaternion?.set === 'function') {
            panelGroup.quaternion.set(sh, 0, 0, ch);
          } else if (panelGroup.rotation) {
            panelGroup.rotation.x = initPose.rx;
          }
        }
        const pGeo = new DoorGeometry({
          ...closedBase,
          part: 'leaves',
          leafIndex: k,
          splitFrame: splitL,
        });
        panelGroup.add(
          mk(
            pGeo,
            `${pName}_mesh`,
            0,
            r6(-(yOff + sClosed)),
            r6(-zClosed),
            resolveDoorMats(pGeo, leafMaterials, splitL),
          ),
        );
        panelGroup.userData.xr = {interact: 'door'};
        panelGroup.userData.interactivity = {
          onSelect: [
            {
              action: 'toggleAnimation',
              clip: clipName,
              duration: secDur,
              easing: 'easeInOut',
            },
          ],
        };
        root.add(panelGroup);

        if (typeof VecTrack === 'function' && typeof QuatTrack === 'function') {
          const posVals: number[] = [];
          const quatVals: number[] = [];
          for (let si = 0; si < samples; si++) {
            const u = si / (samples - 1);
            const p = evalTrack(sClosed + u * totalTravel);
            posVals.push(0, r6(yOff + p.y), r6(p.z));
            quatVals.push(r6(Math.sin(p.rx * 0.5)), 0, 0, r6(Math.cos(p.rx * 0.5)));
          }
          tracks.push(
            new VecTrack(`${pName}.position`, times, posVals),
            new QuatTrack(`${pName}.quaternion`, times, quatVals),
          );
        }
      }
      if (typeof AnimClip === 'function' && tracks.length > 0) {
        const clip = new AnimClip(clipName, secDur, tracks);
        root.animations = [clip];
      }
      root.userData.sectional = {
        sections: nSec,
        panelHeight: r6(panelH),
        width: secW,
        height: secH,
        trackRadius: secR,
        clipName,
        panels: panelNames,
      };
      return root;
    }
    const closed: DoorOptions = {...base, openFraction: 0, openAngleDeg: 0};
    const quatY = (degs: number): number[] => {
      const half = (degs * Math.PI) / 360;
      return [0, Math.sin(half), 0, Math.cos(half)];
    };
    // tslint:disable-next-line:no-any Pivot groups by leaf index.
    const pivots: any[] = [];
    for (const lf of leaves) {
      const pivot = new Group();
      pivot.name = `${name}_leaf${lf.index}`;
      const parent = lf.parent == null ? null : leaves[lf.parent];
      const [px, py, pz] = lf.pivot;
      if (parent && pivots[parent.index]) {
        const [qx, qy, qz] = parent.pivot;
        pivot.position.set(px - qx, py - qy, pz - qz);
        pivots[parent.index].add(pivot);
      } else {
        const slideOff =
          lf.motion === 'slide' ? (lf.travel ?? 0) * leafFrac(lf) : 0;
        pivot.position.set(
          r6(px + lf.axis[0] * slideOff),
          r6(py + lf.axis[1] * slideOff),
          r6(pz + lf.axis[2] * slideOff),
        );
        root.add(pivot);
      }
      if (lf.motion === 'rotate' && initFrac > 0) {
        const initDeg = (lf.openAngleDeg ?? 0) * initFrac;
        const q = quatY(initDeg);
        if (typeof pivot.quaternion?.set === 'function') {
          pivot.quaternion.set(q[0], q[1], q[2], q[3]);
        } else if (pivot.rotation) {
          pivot.rotation.y = (initDeg * Math.PI) / 180;
        }
      }
      const leafGeo = new DoorGeometry({
        ...closed,
        part: 'leaves',
        leafIndex: lf.index,
        splitFrame: splitL,
      });
      pivot.add(
        mk(
          leafGeo,
          `${name}_leaf${lf.index}_mesh`,
          -px,
          -py,
          -pz,
          resolveDoorMats(leafGeo, leafMaterials, splitL),
        ),
      );
      pivots[lf.index] = pivot;
    }
    const leafAction = (
      lf: DoorLeafInfo,
      targetName?: string,
    ): Record<string, unknown> => {
      const f0 = leafFrac(lf);
      const startsMostlyOpen = f0 >= 0.5;
      const baseAct: Record<string, unknown> = {
        action: 'toggleTransform',
        duration,
        ...(targetName ? {target: targetName} : {}),
      };
      if (lf.motion === 'rotate') {
        const closedQ = [0, 0, 0, 1];
        const openQ = quatY(lf.openAngleDeg ?? 0);
        return {
          ...baseAct,
          property: 'rotation',
          to: startsMostlyOpen ? closedQ : openQ,
          ...(f0 > 0 ? {from: startsMostlyOpen ? openQ : closedQ} : {}),
        };
      }
      const t = lf.travel ?? 0;
      const closedP = lf.pivot.slice();
      const openP = lf.pivot.map((v, k) => r6(v + lf.axis[k] * t));
      return {
        ...baseAct,
        property: 'translation',
        to: startsMostlyOpen ? closedP : openP,
        ...(f0 > 0 ? {from: startsMostlyOpen ? openP : closedP} : {}),
      };
    };
    const leads = leaves.filter(
      (lf) => lf.parent == null && lf.motion !== 'fixed',
    );
    const buildLeadActs = (
      owner: DoorLeafInfo,
      targets: readonly DoorLeafInfo[],
    ): Array<Record<string, unknown>> => {
      const acts: Array<Record<string, unknown>> = [];
      for (const lf of targets) {
        acts.push(
          leafAction(
            lf,
            lf.index === owner.index ? undefined : `${name}_leaf${lf.index}`,
          ),
        );
        if (lf.motion === 'rotate') {
          for (const f of leaves) {
            if (f.parent !== lf.index) continue;
            acts.push(leafAction(f, `${name}_leaf${f.index}`));
          }
        }
      }
      return acts;
    };
    for (const lf of leads) {
      const groupTargets = linked && leads.length > 1 ? leads : [lf];
      pivots[lf.index].userData.xr = {interact: 'door'};
      pivots[lf.index].userData.interactivity = {
        onSelect: buildLeadActs(lf, groupTargets),
      };
    }
    return root;
  });
  }

  // --- 10b. Recessed ceiling lighting geometry (housing only, no lights) ---
  // Origin is the ceiling finish plane (`y = 0`); the recess rises into the
  // plenum (`+Y`) and runs along X. Group 0 is the housing, group 1 the LED
  // strip / diffuser. `geometry.userData.cutout` is the ceiling hole as a
  // `SlabGeometry`-compatible `{shape: 'rect', x, z, width, depth}`.
  function finishRecess(
    // tslint:disable-next-line:no-any
    g: any,
    parts: RawBufs[],
    typeName: string,
    params: Record<string, unknown>,
    L: number,
    cutDepth: number,
  ) {
    const {buf, groups} = mergeGrouped(parts);
    applyBuffers(g, buf, typeName, params, groups);
    g.userData.cutout = {shape: 'rect', x: 0, z: 0, width: r6(L), depth: r6(cutDepth)};
    g.userData.frames = {
      base: {position: [0, 0, 0], normal: [0, -1, 0], up: [1, 0, 0]},
      start: {position: [r6(-L * 0.5), 0, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
      end: {position: [r6(L * 0.5), 0, 0], normal: [1, 0, 0], up: [0, 1, 0]},
    };
    return g;
  }
  /** (z, y) cross-section extruded along X over `[-L/2, L/2]`. */
  const xSection = (zy: ReadonlyArray<[number, number]>, L: number) =>
    extrudeProfile(
      zy.map(([z, y]) => [-z, y] as Pt2),
      [],
      -L * 0.5,
      L * 0.5,
      'x',
    );
  /** Thin-walled U channel (open at `y = 0`), optional flanges at the mouth. */
  const uChannel = (W: number, D: number, t: number, F: number, ft: number) => {
    const a = W * 0.5;
    const b = a + t;
    return F > 1e-4
      ? [
          [-b - F, 0], [-a, 0], [-a, D], [a, D], [a, 0], [b + F, 0],
          [b + F, ft], [b, ft], [b, D + t], [-b, D + t], [-b, ft], [-b - F, ft],
        ] as Array<[number, number]>
      : [[-b, 0], [-a, 0], [-a, D], [a, D], [a, 0], [b, 0], [b, D + t], [-b, D + t]] as Array<[number, number]>;
  };

  function createRecessedCove(
    options: RecessedCoveOptions = {},
    // tslint:disable-next-line:no-any
  ): any {
    const g = new BufferGeometry();
    vOpt('createRecessedCove', options, 'profile length width depth shelfWidth', {profile: 'slot shelf recessed-led'}, g);
    const o = options && typeof options === 'object' ? options : {};
    const profile = o.profile === 'shelf' || o.profile === 'recessed-led' ? o.profile : 'slot';
    const L = clamp(num(o.length, 2.4), 0.1, 30);
    const isLed = profile === 'recessed-led';
    const W = clamp(num(o.width, profile === 'shelf' ? 0.12 : isLed ? 0.05 : 0.1), 0.01, 1);
    // The shelf profile needs room for its ledge, 35 mm lip and cove ceiling.
    const D = clamp(num(o.depth, profile === 'shelf' ? 0.15 : isLed ? 0.035 : 0.1), profile === 'shelf' ? 0.08 : 0.01, 1);
    const t = isLed ? 0.0015 : 0.0125;
    const a = W * 0.5;
    const Lc = L - 0.02;
    const parts: RawBufs[] = [];
    let S = 0;
    if (profile === 'shelf') {
      S = clamp(num(o.shelfWidth, 0.1), 0.03, 0.6);
      const yL = Math.max(t + 0.01, D * 0.45);
      const box = (z0: number, z1: number, y0: number, y1: number) =>
        buildBox(0, (y0 + y1) * 0.5, (z0 + z1) * 0.5, L, y1 - y0, z1 - z0);
      parts.push(
        box(-a - t, -a, 0, D),
        box(-a - t, a + S + t, D + 2e-4, D + t + 2e-4),
        box(a + S, a + S + t, yL, D),
        box(a, a + S - 2e-4, yL - t, yL),
        box(a, a + t, 0, yL - t - 2e-4),
        box(a, a + t, yL + 2e-4, yL + 0.035),
        tagRaw(buildBox(0, yL + 0.0022, a + t + 0.02, Lc, 0.004, 0.012), 1),
      );
    } else {
      parts.push(xSection(uChannel(W, D, t, 0, 0), L));
      parts.push(
        tagRaw(
          isLed
            ? buildBox(0, 0.0055, 0, Lc, 0.0015, W - 4e-4)
            : buildBox(0, D - 0.0022, 0, Lc, 0.004, Math.min(0.012, W * 0.5)),
          1,
        ),
      );
    }
    return finishRecess(
      g,
      parts,
      'RecessedCoveGeometry',
      {profile, length: L, width: W, depth: D, ...(S ? {shelfWidth: S} : {})},
      L,
      W + 2 * t,
    );
  }

  function createRecessedLinearChannel(
    options: RecessedLinearChannelOptions = {},
    // tslint:disable-next-line:no-any
  ): any {
    const g = new BufferGeometry();
    vOpt('createRecessedLinearChannel', options, 'length width depth flange lensInset', undefined, g);
    const o = options && typeof options === 'object' ? options : {};
    const L = clamp(num(o.length, 1.2), 0.1, 30);
    const W = clamp(num(o.width, 0.06), 0.01, 0.5);
    const D = clamp(num(o.depth, 0.07), 0.015, 0.5);
    const F = clamp(num(o.flange, 0.03), 0, 0.15);
    const inset = clamp(num(o.lensInset, 0.008), 0.001, D - 0.008);
    const t = 0.0015;
    const Lc = L - 0.004;
    return finishRecess(
      g,
      [
        xSection(uChannel(W, D, t, F, 0.0015), L),
        tagRaw(
          mergeRaw([
            buildBox(0, inset + 0.001, 0, Lc, 0.002, W - 4e-4),
            buildBox(0, D - 0.0022, 0, Lc, 0.004, W * 0.4),
          ]),
          1,
        ),
      ],
      'RecessedLinearChannelGeometry',
      {length: L, width: W, depth: D, flange: F, lensInset: inset},
      L,
      W + 2 * t,
    );
  }

  /** Self-contained worker-safe `resolveDoorOrientation` (mirrors module export). */
  function resolveDoorOrientation(
    wallStart: WorldXZPointOrVec,
    wallEnd: WorldXZPointOrVec,
    intent: DoorOrientationIntent = {},
  ): DoorOrientationResult {
    const xz = (v: WorldXZPointOrVec): [number, number] => {
      const x = Number(v?.[0]);
      const z = Number(v?.length === 3 ? v[2] : v?.[1]);
      if (!v || (v.length !== 2 && v.length !== 3) || !Number.isFinite(x) || !Number.isFinite(z)) {
        throw new RangeError('resolveDoorOrientation: invalid XZ vector');
      }
      return [x, z];
    };
    const [sx, sz] = xz(wallStart);
    const [ex, ez] = xz(wallEnd);
    const dx = ex - sx;
    const dz = ez - sz;
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) throw new RangeError('resolveDoorOrientation: degenerate wall');
    const tx = dx / len;
    const tz = dz / len;
    const mx = (sx + ex) * 0.5;
    const mz = (sz + ez) * 0.5;
    const pick = (
      dir: WorldXZPointOrVec | undefined,
      pt: WorldXZPointOrVec | undefined,
      ax: number,
      az: number,
      fb: boolean,
    ): boolean => {
      const raw = dir ?? pt;
      if (raw == null) return fb;
      const [x, z] = xz(raw);
      const dp = (dir != null ? x : x - mx) * ax + (dir != null ? z : z - mz) * az;
      return Math.abs(dp) <= 1e-12 ? fb : dp > 0;
    };
    const o = intent && typeof intent === 'object' ? intent : {};
    return {
      hinge: pick(o.hingeToward, o.hingePoint, tx, tz, false) ? 'right' : 'left',
      swingDirection: pick(o.swingToward, o.swingPoint, -tz, tx, true) ? 'out' : 'in',
      slideSide: pick(o.slideToward, o.slidePoint, tx, tz, true) ? 'right' : 'left',
    };
  }

  let ceilingSeq = 0;

  /**
   * Builds a ceiling `THREE.Group` with a rectangular or polygonal `SlabGeometry`,
   * integrated upward-recessed ceiling coves and/or stepped/beveled 1- or 2-tier
   * tray ceilings (`y ∈ [yClg, yClg + recessDepth]`), optional concealed knife-edge
   * LED shelves (`shelfLift >= 0`), plenum-limit validation (`plenumTopY` /
   * `maxRecessDepth`), and emissive LED strips tagged with `userData.xr.lighting`.
   */
  function createCeilingGroup(
    options: CeilingGroupOptions = {},
    materials?: unknown,
    // tslint:disable-next-line:no-any THREE.Group from the host namespace.
  ): any {
    const rawOpts: CeilingGroupOptions = options && typeof options === 'object' ? options : {};
    const rawCoves = Array.isArray(rawOpts.coves) ? rawOpts.coves : [];
    const subDiags: unknown[] = [];
    for (const cv of rawCoves) {
      if (cv && typeof cv === 'object') {
        const cd = vOpt('CeilingCove', cv, _kCove, _dCove);
        if (Array.isArray(cd)) subDiags.push(...cd);
      }
    }
    if (rawOpts.tray && typeof rawOpts.tray === 'object' && !Array.isArray(rawOpts.tray)) {
      const td = vOpt('CeilingTray', rawOpts.tray, _kTray, _dTray);
      if (Array.isArray(td)) subDiags.push(...td);
    }
    const rootOut = vGrp(
      'createCeilingGroup',
      options,
      'width depth length thickness polygon holePolygons openings coves tray origin name ceilingY plenumTopY maxRecessDepth',
      {origin: 'top bottom center'},
      () => {
        const [Group, Mesh] = needGM('createCeilingGroup');
        const name = pickName(rawOpts.name, `Ceiling${++ceilingSeq}`);
        const fail = (m: string): never => {
          throw new RangeError(`createCeilingGroup: ${m}`);
        };
        const t = clamp(num(rawOpts.thickness, 0.2), 0.02, 4);
        const origin = rawOpts.origin ?? 'bottom';
        const ceilingY = num(rawOpts.ceilingY, 0);
        const yClg = ceilingY + (origin === 'bottom' ? 0 : origin === 'center' ? -t * 0.5 : -t);
        const hasPlenum = rawOpts.plenumTopY !== undefined;
        if (hasPlenum && (typeof rawOpts.plenumTopY !== 'number' || !Number.isFinite(rawOpts.plenumTopY))) {
          fail('plenumTopY must be finite');
        }
        const plenumTopY = hasPlenum ? rawOpts.plenumTopY! : Infinity;
        const hasMaxRec = rawOpts.maxRecessDepth !== undefined;
        if (
          hasMaxRec &&
          (typeof rawOpts.maxRecessDepth !== 'number' || !Number.isFinite(rawOpts.maxRecessDepth) || rawOpts.maxRecessDepth <= 0)
        ) {
          fail('maxRecessDepth must be > 0');
        }
        const maxRec = hasMaxRec ? rawOpts.maxRecessDepth! : Infinity;

        const checkDepth = (h: number, lbl: string) => {
          if (hasPlenum && yClg + h > plenumTopY + 1e-6) fail(`${lbl} breaches plenumTopY`);
          if (hasMaxRec && h > maxRec + 1e-6) fail(`${lbl} exceeds maxRecessDepth`);
        };
        const checkShelf = (topY: number, lift: number, liftSet: boolean, minClr: number, lbl: string): number => {
          const lf = liftSet ? lift : mn(0.015, mx(0.006, topY - minClr - 0.001));
          if (topY - lf < minClr - 1e-6) fail(`${lbl} too shallow`);
          return lf;
        };

        const resolvedCoves = rawCoves.map((c, idx) => {
          const s = resolveCoveSpec(c, idx, 'createCeilingGroup');
          checkDepth(s.h, `cove[${idx}]`);
          if (s.style === 'shelf') {
            const wt = mn(0.0125, s.w * 0.15, s.d * 0.15);
            s.lift = checkShelf(s.h - mn(wt, s.h * 0.25) - mn(2e-4, s.h * 0.04), s.lift, s.liftSet, s.led ? 0.022 : 0.012, `cove[${idx}] recessDepth`);
          }
          return s;
        });

        const tr = rawOpts.tray !== undefined && rawOpts.tray !== false && rawOpts.tray !== null
          ? resolveTraySpec(rawOpts.tray, 'createCeilingGroup')
          : null;
        if (tr) checkDepth(tr[2], 'tray');

        const {name: _n, ceilingY: _cy, plenumTopY: _py, maxRecessDepth: _mr, ...restSlab} = rawOpts;
        const slabGeo = new SlabGeometry({...restSlab, thickness: t, origin});

        const mkClg = (v: unknown) => makeArchMat(v, 0xf4f3ef, 0.85, 0);
        const mOf = (v: unknown, fb: unknown) => (v != null ? mkClg(v) : fb);
        const mkLed = (v: unknown) => makeArchSlotMat('emissive', v);
        const mm = isPlainSpec(materials) ? materials : null;
        const isMap = Boolean(mm && 'ceiling soffit top edge slab cove tray housing led emissive'.split(' ').some((k) => k in mm));
        let slabMat: unknown, coveMat: unknown, trayMat: unknown, ledMat: unknown;
        if (Array.isArray(materials)) {
          const m0 = mkClg(materials[0]), m1 = mOf(materials[1], m0);
          slabMat = [m0, m1, mOf(materials[2], m1)];
          trayMat = coveMat = mOf(materials[3], m1);
          ledMat = mkLed(materials[4]);
        } else if (isMap && mm) {
          const baseC = mkClg(mm.ceiling ?? mm.soffit ?? mm.slab ?? mm.top);
          const sofM = mOf(mm.soffit, baseC);
          slabMat = [mOf(mm.top ?? mm.slab, baseC), sofM, mOf(mm.edge, sofM)];
          coveMat = mOf(mm.cove ?? mm.housing, sofM);
          trayMat = mOf(mm.tray, coveMat);
          ledMat = mkLed(mm.led ?? mm.emissive);
        } else {
          const m = mkClg(materials);
          slabMat = [m, m, m];
          trayMat = coveMat = m;
          ledMat = mkLed(undefined);
        }

        const root = new Group();
        root.name = name;
        root.add(mkMesh(Mesh, slabGeo, `${name}_slab`, 0, r6(ceilingY), 0, slabMat));

        const ring = (oW: number, oD: number, iW: number, iD: number, y0: number, y1: number) =>
          extrudeProfile(rectUV(oW, oD, true), [rectUV(iW, iD, false)], y0, y1, 'y');
        const polyRing = (oCCW: readonly Pt2[], iCCW: readonly Pt2[], y0: number, y1: number) =>
          extrudeProfile(oCCW, [iCCW.slice().reverse()], y0, y1, 'y');

        const placeAt = (
          parts: RawBufs[],
          typeName: string,
          meshName: string,
          mat: unknown,
          params: Record<string, unknown>,
          px = 0,
          pz = 0,
          rotY = 0,
        ) => {
          const g = new BufferGeometry();
          applyBuffers(g, mergeRaw(parts), typeName, params);
          const m = mkMesh(Mesh, g, meshName, r6(px), r6(yClg), r6(pz), mat);
          if (abs(rotY) > 1e-9 && m.rotation) m.rotation.y = rotY;
          root.add(m);
          return m;
        };

        const shelfVerts = (topY: number, lift: number, led: boolean, gap: number, maxLip: number): [number, number, number, number, number, number] => {
          const availH = mx(0.01, topY - lift - gap);
          const sY1 = lift + mn(0.0125, mx(0.004, led ? mn(availH * 0.22, availH - 0.017) : availH * 0.25));
          const lipY0 = sY1 + gap;
          const lipTop = mn(topY - gap, lipY0 + mn(maxLip, mx(0.0155, (topY - gap - lipY0) * 0.92)));
          const ledY0 = lipY0 + mn(0.0062, mx(gap, (lipTop - lipY0) * 0.4));
          return [lift, sY1, lipY0, lipTop, ledY0, mn(topY - gap, ledY0 + mn(0.0062, mx(0.0025, lipTop - ledY0 - 0.0062)))];
        };
        const off = (l: readonly Pt2[], d: number, me = 0.02) => tryOffsetLoopInward(l, d, d, me);
        const maxOff = (ok: (d: number) => boolean, req: number, lo0: number): number => {
          if (ok(req)) return req;
          if (req <= lo0 || !ok(lo0)) return 0;
          let lo = lo0, hi = req;
          for (let k = 0; k < 14; k++) { const m = (lo + hi) * 0.5; if (ok(m)) lo = m; else hi = m; }
          return lo;
        };
        const emitShelfGeo = (
          shelfOut: readonly Pt2[],
          lipOut: readonly Pt2[],
          shelfIn: readonly Pt2[],
          effSw: number,
          lipT: number,
          led: boolean,
          [sY0, sY1, lipY0, lipTop, ledY0, ledY1]: [number, number, number, number, number, number],
          hParts: RawBufs[],
          lParts: RawBufs[],
        ) => {
          hParts.push(polyRing(shelfOut, shelfIn, sY0, sY1));
          if (lipTop > lipY0 + 0.002) hParts.push(polyRing(lipOut, shelfIn, lipY0, lipTop));
          if (led && ledY1 > ledY0 + 5e-4) {
            const tw = effSw - lipT, hs = mn(0.006, mx(0.002, tw * 0.22));
            const ledOut = tw * 0.5 - hs > 1e-4 ? off(shelfOut, tw * 0.5 - hs) : null;
            const ledIn = ledOut ? off(ledOut, hs * 2) : null;
            if (ledOut && ledIn) lParts.push(polyRing(ledOut, ledIn, ledY0, ledY1));
          }
        };
        const resolveShelfLoops = (loopIn: readonly Pt2[], reqSw: number, minSw: number, gap: number) => {
          const shelfOut = off(loopIn, gap);
          const effSw = shelfOut ? maxOff((d) => Boolean(off(shelfOut, d)), clamp(reqSw, minSw, 0.6), minSw) : 0;
          if (!shelfOut || effSw < minSw) return null;
          const lipT = mn(0.01, effSw * 0.3);
          const lipOut = off(shelfOut, effSw - lipT);
          const shelfIn = lipOut ? off(lipOut, lipT) : null;
          return lipOut && shelfIn ? {shelfOut, lipOut, shelfIn, effSw, lipT} : null;
        };
        const addPolyShelf = (
          loopIn: readonly Pt2[],
          reqSw: number,
          minSw: number,
          led: boolean,
          sv: [number, number, number, number, number, number],
          gap: number,
          hParts: RawBufs[],
          lParts: RawBufs[],
        ) => {
          const sh = resolveShelfLoops(loopIn, reqSw, minSw, gap);
          if (sh) emitShelfGeo(sh.shelfOut, sh.lipOut, sh.shelfIn, sh.effSw, sh.lipT, led, sv, hParts, lParts);
        };

        const coveMeta: Array<Record<string, unknown>> = [];
        for (let ci = 0; ci < resolvedCoves.length; ci++) {
          const c = resolvedCoves[ci];
          const {w: W, d: D, h: H} = c;
          const wt = mn(c.style === 'recessed-led' ? 0.006 : 0.0125, W * 0.15, D * 0.15);
          const lidT = mn(wt, H * 0.25);
          const gap = mn(2e-4, H * 0.04);
          const wallTop = mx(gap * 2, H - lidT - gap);
          const defWallY0 = mn(0.006, wallTop * 0.2);
          const wallY0 = c.style === 'shelf' && c.lift < defWallY0 ? c.lift : defWallY0;
          const wIn = mx(0.008, W - 2 * wt);
          const dIn = mx(0.008, D - 2 * wt);

          const houseParts: RawBufs[] = [ring(W, D, wIn, dIn, wallY0, wallTop), buildBox(0, H - lidT * 0.5, 0, W, lidT, D)];
          const ledParts: RawBufs[] = [];

          if (c.style === 'shelf') {
            const sv = shelfVerts(wallTop, c.lift, c.led, gap, 0.032);
            const reqSw = clamp(c.sw, 0.015, 0.6);
            if (wIn > 2 * reqSw + 0.06 && dIn > 2 * reqSw + 0.06) {
              addPolyShelf(rectUV(wIn, dIn, true), reqSw, 0.015, c.led, sv, 2e-4, houseParts, ledParts);
            } else {
              const longX = wIn >= dIn;
              const spanL = (longX ? wIn : dIn) - 4e-4;
              const spanT = longX ? dIn : wIn;
              const sW = mn(reqSw, spanT * 0.45);
              const lT = mn(0.01, sW * 0.32);
              const mkLin = (y0: number, y1: number, ox: number, tw: number, trim = 0) =>
                longX
                  ? buildBox(0, (y0 + y1) * 0.5, ox, mx(0.01, spanL - trim), y1 - y0, tw)
                  : buildBox(ox, (y0 + y1) * 0.5, 0, tw, y1 - y0, mx(0.01, spanL - trim));
              houseParts.push(mkLin(sv[0], sv[1], spanT * 0.5 - sW * 0.5 - 2e-4, sW));
              if (sv[3] > sv[2] + 0.001) houseParts.push(mkLin(sv[2], sv[3], spanT * 0.5 - sW + lT * 0.5 - 2e-4, lT));
              if (c.led && sv[5] > sv[4] + 5e-4) {
                ledParts.push(mkLin(sv[4], sv[5], spanT * 0.5 - (sW - lT) * 0.5 - 2e-4, mn(0.012, mx(0.003, (sW - lT) * 0.6)), 0.004));
              }
            }
          } else if (c.style === 'recessed-led' && c.led) {
            const lY = wallY0 + mn(0.006, (wallTop - wallY0) * 0.3);
            const lH = mn(0.006, mx(0.0015, (wallTop - lY) * 0.35));
            ledParts.push(buildBox(0, lY + lH * 0.5, 0, mx(0.006, wIn - 8e-4), lH, mx(0.006, dIn - 8e-4)));
          } else if (c.led) {
            const ledClr = mn(0.006, (wallTop - wallY0) * 0.2);
            const ledY1 = wallTop - ledClr;
            const ledY0 = mx(wallY0 + gap, ledY1 - mn(0.006, mx(0.0015, (wallTop - wallY0) * 0.18)));
            if (mn(wIn, dIn) > 0.25) {
              ledParts.push(ring(wIn - 0.02, dIn - 0.02, wIn - 0.044, dIn - 0.044, ledY0, ledY1));
            } else {
              const longX = wIn >= dIn;
              ledParts.push(buildBox(0, (ledY0 + ledY1) * 0.5, 0, longX ? mx(0.008, wIn - 0.01) : mn(0.014, wIn * 0.5), ledY1 - ledY0, longX ? mn(0.014, dIn * 0.5) : mx(0.008, dIn - 0.01)));
            }
          }

          placeAt(houseParts, 'RecessedCoveGeometry', `${name}_cove${ci}`, coveMat, {profile: c.style, width: W, depth: D, recessDepth: H, shelfWidth: c.sw, shelfLift: c.lift}, c.x, c.z, c.rotY);
          if (ledParts.length > 0) {
            attachInteriorLamp(placeAt(ledParts, 'RecessedCoveLedGeometry', `${name}_cove${ci}_led`, ledMat, {profile: c.style, width: W, depth: D, recessDepth: H}, c.x, c.z, c.rotY), c.lighting);
          }
          coveMeta.push({
            index: ci,
            style: c.style,
            x: r6(c.x),
            z: r6(c.z),
            width: r6(W),
            depth: r6(D),
            recessDepth: r6(H),
            rotationY: r6(c.rotY),
            minY: r6(yClg),
            maxY: r6(yClg + H),
            ledStrip: ledParts.length > 0,
          });
        }

        let trayMeta: Record<string, unknown> | undefined;
        if (tr) {
          const [ix, iz, H, isBev, reqBw, tiers, ti, led, sw, swSet, lift0, liftSet, lighting] = tr;
          const outerTray = requireTrayOuterLoop(slabOuterUV(rawOpts, 'createCeilingGroup.polygon'), tr, 'createCeilingGroup');
          let wt = 0.0125, loop1In = off(outerTray, wt);
          if (!loop1In) { wt = 0.008; loop1In = off(outerTray, wt); if (!loop1In) fail('tray inset too large'); }
          const isTwo = tiers === 2, yMid = isTwo ? H * 0.5 : H;
          const soffitT = mn(wt, yMid * 0.25), lidT = mn(wt, (isTwo ? H - yMid : H) * 0.25), gap = mn(2e-4, yMid * 0.04);
          const tier1Top = mx(gap * 2, yMid - (isTwo ? soffitT : lidT) - gap);
          const wantShelf = led || (swSet && sw > 0);
          const shelfLoops = wantShelf ? resolveShelfLoops(loop1In, sw, 0.02, gap) : null;
          const hasShelf = Boolean(shelfLoops);
          const bevelRes = isBev && hasShelf ? 0.0145 : 0;
          const lift = hasShelf ? checkShelf(tier1Top, lift0, liftSet, (led ? 0.022 : 0.012) + bevelRes, 'tray recessDepth') : 0;
          if ((!hasShelf && tier1Top < mn(0.006, tier1Top * 0.2) + 0.004) || (isTwo && H - lidT - gap - (yMid + gap) < 0.004)) {
            fail('tray recessDepth too shallow');
          }

          const defWallY0 = mn(0.006, tier1Top * 0.2);
          const wallY0 = hasShelf && lift < defWallY0 ? lift : defWallY0;
          const trayParts: RawBufs[] = [], trayLedParts: RawBufs[] = [];
          let slopeY0 = wallY0;

          if (hasShelf && shelfLoops) {
            const sv = shelfVerts(tier1Top - bevelRes, lift, led, gap, isBev ? 0.024 : 0.032);
            slopeY0 = (led ? mx(sv[3], sv[5]) : sv[3]) + 0.0065;
            emitShelfGeo(shelfLoops.shelfOut, shelfLoops.lipOut, shelfLoops.shelfIn, shelfLoops.effSw, shelfLoops.lipT, led, sv, trayParts, trayLedParts);
          }

          if (isTwo && ti <= wt + 0.005) fail('tray tierInset too small');
          const t2Bot = yMid + gap, t2Top = H - lidT - gap;
          let usedBw: number | undefined;
          let capLoop: Pt2[];

          if (!isBev) {
            trayParts.push(polyRing(outerTray, loop1In, wallY0, tier1Top));
            capLoop = outerTray;
            if (isTwo) {
              const loop2Out = off(outerTray, ti, 0.04), loop2In = loop2Out ? off(loop2Out, wt) : null;
              if (!loop2Out || !loop2In) fail('tray tierInset collapses tier 2');
              trayParts.push(polyRing(outerTray, loop2Out, yMid - soffitT, yMid));
              trayParts.push(polyRing(loop2Out, loop2In, t2Bot, t2Top));
              capLoop = loop2Out;
            }
          } else {
            if (hasShelf) trayParts.push(polyRing(outerTray, loop1In, wallY0, slopeY0 - gap));
            const t1Rise = tier1Top - slopeY0;
            if (isTwo) {
              const step2Check = off(outerTray, ti, 0.04);
              if (!step2Check || !off(step2Check, wt)) fail('tray tierInset collapses tier 2');
              const okJoint = (d: number): boolean => {
                const t1Top = off(outerTray, d, 0.04);
                if (!t1Top || !off(t1Top, wt)) return false;
                const l2Out = off(t1Top, ti, 0.04);
                if (!l2Out || !off(l2Out, wt)) return false;
                const t2T = off(l2Out, d, 0.04);
                return Boolean(t2T && off(t2T, wt));
              };
              const bw = maxOff(okJoint, reqBw ?? mn(t1Rise, t2Top - t2Bot), 0.005);
              if (bw <= 0) fail('tray tierInset leaves no space for beveled tier 2');
              const t1TopOut = off(outerTray, bw, 0.04)!;
              trayParts.push(polyBevelShell(outerTray, t1TopOut, loop1In, off(t1TopOut, wt)!, slopeY0, tier1Top, bw, wt));
              const loop2Out = off(t1TopOut, ti, 0.04)!;
              const loop2In = off(loop2Out, wt)!;
              trayParts.push(polyRing(t1TopOut, loop2Out, yMid - soffitT, yMid));
              const t2TopOut = off(loop2Out, bw, 0.04)!;
              trayParts.push(polyBevelShell(loop2Out, t2TopOut, loop2In, off(t2TopOut, wt)!, t2Bot, t2Top, bw, wt));
              usedBw = bw;
              capLoop = t2TopOut;
            } else {
              const bw = maxOff((d) => { const a = off(outerTray, d, 0.04); return Boolean(a && off(a, wt)); }, reqBw ?? t1Rise, 0.005);
              if (bw <= 0) fail('tray bevelWidth leaves no space for raised ceiling field');
              const t1TopOut = off(outerTray, bw, 0.04)!;
              trayParts.push(polyBevelShell(outerTray, t1TopOut, loop1In, off(t1TopOut, wt)!, slopeY0, tier1Top, bw, wt));
              usedBw = bw;
              capLoop = t1TopOut;
            }
          }

          trayParts.push(extrudeProfile(capLoop, [], H - lidT, H, 'y'));
          const baseP = {profile: (isBev ? 'beveled' : 'stepped') as CeilingTrayProfile, tiers, recessDepth: r6(H)};
          const trayParams: Record<string, unknown> = {
            ...baseP,
            inset: ix === iz ? r6(ix) : [r6(ix), r6(iz)],
            ...(isTwo ? {tierInset: r6(ti)} : {}),
            ...(usedBw !== undefined ? {bevelWidth: r6(usedBw)} : {}),
            shelfWidth: hasShelf && shelfLoops ? r6(shelfLoops.effSw) : 0,
            shelfLift: hasShelf ? r6(lift) : 0,
          };
          placeAt(trayParts, 'CeilingTrayGeometry', `${name}_tray`, trayMat, trayParams);
          if (trayLedParts.length > 0) attachInteriorLamp(placeAt(trayLedParts, 'CeilingTrayLedGeometry', `${name}_tray_led`, ledMat, baseP), lighting);
          trayMeta = {...trayParams, minY: r6(yClg), maxY: r6(yClg + H), ledStrip: trayLedParts.length > 0};
        }

        root.userData = root.userData || {};
        root.userData.ceiling = {
          yClg: r6(yClg),
          thickness: r6(t),
          ...(hasPlenum ? {plenumTopY: r6(plenumTopY)} : {}),
          coves: coveMeta,
          ...(trayMeta ? {tray: trayMeta} : {}),
        };
        return root;
      },
    );
    if (subDiags.length > 0 && rootOut && typeof rootOut === 'object') {
      const prev = Array.isArray(rootOut.__tlKitDiags) ? rootOut.__tlKitDiags : [];
      setDiags(rootOut, [...prev, ...subDiags]);
    }
    return rootOut;
  }

  // --- 11. Window rigs (frame + pivoting / sliding operable sash groups) ---
  // `materials`: a `Material`, `[frame, glass]`, `{frame?, sash?}`, or clad
  // `{extFrame, intFrame, glass?, sash?}` (splits frame / sash finishes).
  let windowSeq = 0;
  function createWindowGroup(
    options: WindowGroupOptions = {},
    materials?: unknown,
    // tslint:disable-next-line:no-any THREE.Group from the host namespace.
  ): any {
    return vGrp('createWindowGroup', options, _k1 + ' name duration openAngleDeg frameMaterial linkedSashes', _d1, () => {
    const [Group, Mesh] = needGM('createWindowGroup');
    const opts: WindowGroupOptions =
      options && typeof options === 'object' ? options : {};
    const name = pickName(opts.name, `Window${++windowSeq}`);
    const style: WindowStyle = opts.style ?? 'casement';
    const w = clamp(num(opts.width, 1.2), 0.3, 12);
    const h = clamp(num(opts.height, 1.4), 0.3, 12);
    const fw = clamp(num(opts.frameWidth, 0.065), 0.02, Math.min(w, h) * 0.25);
    const fd = clamp(num(opts.frameDepth, 0.14), 0.03, 1.0);
    const initFrac = clamp(num(opts.openFraction, 0), 0, 1);
    const topInitFrac = clamp(num(opts.topOpenFraction, 0), 0, 1);
    const duration = clamp(num(opts.duration, 0.5), 0, 10);
    const linked = opts.linkedSashes === true;
    const hingeSide = opts.hinge === 'right' ? 'right' : 'left';
    const hasSill = opts.sill !== false;
    const hasCasing = Boolean(opts.casing);
    const hasGlazing = opts.glazing !== false;
    const origin = opts.origin ?? 'sill';
    const yOff = origin === 'center' ? -h * 0.5 : 0;
    const cols = clampInt(opts.mullionsX ?? opts.cols, 1, 16, 1);
    const rows = clampInt(opts.mullionsY ?? opts.rows, 1, 16, 1);

    const isPartMap =
      isPlainSpec(materials) &&
      'frame sash extFrame intFrame glass'.split(' ').some((k) => k in materials);
    const pm = (isPartMap ? materials : {}) as Record<string, unknown>;
    const resolveFinish = (v: unknown): unknown => {
      if (v == null) return undefined;
      if (isArchMatInstance(v)) return v;
      if ((typeof v === 'number' || typeof v === 'string') && typeof threeNs.MeshStandardMaterial === 'function') {
        return new threeNs.MeshStandardMaterial({color: v, roughness: 0.45});
      }
      return v;
    };
    const optExt = resolveFinish(opts.exteriorFinish);
    const optInt = resolveFinish(opts.interiorFinish);
    // Clad two-finish frames: `{extFrame, intFrame, glass?}` or `opts.exteriorFinish` / `opts.interiorFinish`.
    const two =
      (isPartMap && ('extFrame' in pm || 'intFrame' in pm)) ||
      optExt !== undefined ||
      optInt !== undefined;
    const ext = optExt ?? pm.extFrame ?? optInt ?? pm.intFrame;
    const intF = optInt ?? pm.intFrame ?? ext;
    const defaultGlass =
      typeof threeNs.MeshStandardMaterial === 'function'
        ? new threeNs.MeshStandardMaterial({
            color: 0xb8d8e8,
            transparent: true,
            opacity: 0.35,
            roughness: 0.08,
            metalness: 0.05,
          })
        : ext;
    const glassMat =
      pm.glass ??
      (Array.isArray(materials) ? materials[1] : undefined) ??
      defaultGlass;
    const four = [ext, glassMat, ext, intF];
    const sashMaterials = two
      ? (pm.sash ?? four)
      : isPartMap
        ? (pm.sash ?? pm.frame)
        : materials;
    const frameMaterials =
      opts.frameMaterial !== undefined
        ? opts.frameMaterial
        : two
          ? four
          : isPartMap
            ? (pm.frame ?? pm.sash)
            : materials;
    const flushInt = opts.interiorFrame === 'flush-return';
    const splitF = opts.splitFrame === true || (two && opts.frameMaterial === undefined) || (!flushInt && opts.wallDepth !== undefined && num(opts.wallDepth, fd) > fd + 1e-4);
    const splitS = opts.splitFrame === true || (two && pm.sash === undefined);
    const frameMats = pad4(frameMaterials, splitF);
    const sashMats = pad4(sashMaterials, splitS);

    const toGeo = toGroupedGeo;
    const mk = (geo: unknown, nm: string, x: number, y: number, z: number, mat: unknown) => mkMesh(Mesh, geo, nm, x, y, z, mat, true);
    const quatAxis = (
      axis: readonly [number, number, number],
      degs: number,
    ): number[] => {
      const half = (degs * Math.PI) / 360;
      const s = Math.sin(half);
      return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
    };

    const isOperable =
      style === 'single-hung' ||
      style === 'double-hung' ||
      style === 'slider' ||
      style === 'casement' ||
      style === 'awning' ||
      style === 'hopper';

    const root = new Group();
    root.name = name;
    root.userData.xr = {interact: 'window'};

    if (!isOperable) {
      const geo = new WindowGeometry({...opts, splitFrame: splitF});
      root.userData.window = {style, sashes: []};
      root.add(mk(geo, `${name}_frame`, 0, 0, 0, frameMats));
      return root;
    }

    const hW = w * 0.5;
    const clearW = Math.max(0.08, w - 2 * fw);
    const clearH = Math.max(0.08, h - 2 * fw);
    const wallD =
      opts.wallDepth !== undefined ? clamp(num(opts.wallDepth, fd), fd, 1.5) : fd;
    const maxRec = wallD > fd + 1e-4 ? (wallD - fd) * 0.5 : 0;
    const zRec = maxRec > 0 ? -clamp(num(opts.recess, 0), -maxRec, maxRec) : 0;
    const frameParts: RawBufs[] = [
      extrudeProfile(
        [
          [-hW, 0],
          [hW, 0],
          [hW, h],
          [-hW, h],
        ],
        [makeOpeningHoleCW(0, fw, clearW, clearH, false)],
        zRec - fd * 0.5,
        zRec + fd * 0.5,
        'z',
      ),
    ];
    const preFrame = new Set<RawBufs>();
    if (wallD > fd + 1e-4) {
      const retT = 0.014;
      const outerRet: Pt2[] = [
        [-hW, 0],
        [hW, 0],
        [hW, h],
        [-hW, h],
      ];
      const holeRet = makeOpeningHoleCW(
        0,
        retT,
        Math.max(0.04, w - 2 * retT),
        Math.max(0.04, h - 2 * retT),
        false,
      );
      if (wallD * 0.5 - (zRec + fd * 0.5 + 2e-4) > 1e-4) {
        const extRet = extrudeProfile(outerRet, [holeRet], zRec + fd * 0.5 + 2e-4, wallD * 0.5, 'z');
        preFrame.add(extRet);
        frameParts.push(extRet);
      }
      if (!flushInt && zRec - fd * 0.5 - 2e-4 - -wallD * 0.5 > 1e-4) {
        const intRet = tagRaw(
          extrudeProfile(outerRet, [holeRet], -wallD * 0.5, zRec - fd * 0.5 - 2e-4, 'z'),
          3,
        );
        preFrame.add(intRet);
        frameParts.push(intRet);
      }
    }
    if (hasCasing) {
      const cw = fw * 0.85;
      const ct = 0.016;
      const cBot = 2e-4;
      const cSpan = Math.max(fd, wallD);
      const cf = hasSill
        ? extrudeProfile(
            [
              [-hW - cw, cBot],
              [-hW, cBot],
              [-hW, h],
              [hW, h],
              [hW, cBot],
              [hW + cw, cBot],
              [hW + cw, h + cw],
              [-hW - cw, h + cw],
            ],
            [],
            cSpan * 0.5 + 2e-4,
            cSpan * 0.5 + 2e-4 + ct,
            'z',
          )
        : extrudeProfile(
            [
              [-hW - cw, -cw],
              [hW + cw, -cw],
              [hW + cw, h + cw],
              [-hW - cw, h + cw],
            ],
            [makeOpeningHoleCW(0, 0, w, h, false)],
            cSpan * 0.5 + 2e-4,
            cSpan * 0.5 + 2e-4 + ct,
            'z',
          );
      frameParts.push(cf);
      if (!flushInt) {
        const cb = cloneRaw(cf);
        xformRaw(cb, 0, 0, -(cSpan + 4e-4 + ct));
        frameParts.push(cb);
      }
    }
    if (hasSill) {
      const sD = clamp(num(opts.sillDepth, fd + 0.07), fd + 0.02, 0.8);
      const sT = clamp(num(opts.sillThickness, 0.04), 0.015, 0.2);
      frameParts.push(
        buildBox(0, -sT * 0.5 - 1e-4, zRec + (sD - fd) * (flushInt ? 0.5 : 0.35), w + fw * 1.6, sT, sD),
      );
    }
    if (yOff !== 0) xformList(frameParts, 0, yOff, 0);
    root.add(
      mk(
        toGeo(
          frameParts.flatMap((b) => (preFrame.has(b) ? [b] : splitNz(b, splitF))),
          'WindowFrameGeometry',
          {style, width: w, height: h, wallDepth: wallD},
        ),
        `${name}_frame`,
        0,
        0,
        0,
        frameMats,
      ),
    );

    const sw = Math.max(0.018, fw * 0.62);
    const sd = fd * 0.32;
    const clr = 0.0025;
    const sashes: WindowSashInfo[] = [];
    // tslint:disable-next-line:no-any Sash pivot groups.
    const sashPivots: any[] = [];
    const sashInitFracs: number[] = [];

    const addSash = (
      sashParts: RawBufs[],
      info: Omit<WindowSashInfo, 'index'>,
      sInitFrac: number,
    ) => {
      const idx = sashes.length;
      const [px, py, pz0] = info.pivot;
      const pz = r6(pz0 + zRec);
      const fullInfo: WindowSashInfo = {index: idx, ...info, pivot: [px, py, pz]};
      sashes.push(fullInfo);
      sashInitFracs.push(sInitFrac);
      sashParts = sashParts.flatMap((b) => splitNz(b, splitS));
      xformList(sashParts, -px, -py + yOff, -pz0);
      const pivot = new Group();
      pivot.name = `${name}_sash${idx}`;
      const slideOff =
        info.motion === 'slide' && sInitFrac > 0
          ? (info.travel ?? 0) * sInitFrac
          : 0;
      pivot.position.set(
        r6(px + info.axis[0] * slideOff),
        r6(py + info.axis[1] * slideOff),
        r6(pz + info.axis[2] * slideOff),
      );
      if (info.motion === 'rotate' && sInitFrac > 0) {
        const q = quatAxis(info.axis, (info.openAngleDeg ?? 0) * sInitFrac);
        if (typeof pivot.quaternion?.set === 'function') {
          pivot.quaternion.set(q[0], q[1], q[2], q[3]);
        }
      }
      pivot.add(
        mk(
          toGeo(sashParts, 'WindowSashGeometry', {style, sashIndex: idx}),
          `${name}_sash${idx}_mesh`,
          0,
          0,
          0,
          sashMats,
        ),
      );
      root.add(pivot);
      sashPivots.push(pivot);
    };

    if (style === 'single-hung' || style === 'double-hung') {
      const sashW = clearW - 2 * clr;
      const sashH = clearH * 0.5 + sw * 0.45;
      const maxTravel = Math.max(0, clearH - sashH - 2 * clr);
      const yUpper = fw + clearH - clr - sashH;
      const yLower = fw + clr;
      // Lower sash (interior -Z track, slides +Y)
      addSash(
        buildFramedLitePanel(
          sashW,
          sashH,
          yLower,
          sw,
          -0.003 - sd,
          -0.003,
          cols,
          rows,
          hasGlazing,
        ),
        {
          motion: 'slide',
          pivot: [0, r6(yLower + yOff), 0],
          axis: [0, 1, 0],
          travel: r6(maxTravel),
        },
        initFrac,
      );
      // Upper sash (exterior +Z track, fixed on single-hung or slides -Y on double-hung)
      addSash(
        buildFramedLitePanel(
          sashW,
          sashH,
          yUpper,
          sw,
          0.003,
          0.003 + sd,
          cols,
          rows,
          hasGlazing,
        ),
        {
          motion: style === 'double-hung' ? 'slide' : 'fixed',
          pivot: [0, r6(yUpper + yOff), 0],
          axis: [0, -1, 0],
          travel: style === 'double-hung' ? r6(maxTravel) : 0,
        },
        style === 'double-hung' ? topInitFrac : 0,
      );
    } else if (style === 'slider') {
      const closedSol = resolveSliderPanels(
        opts.trackPattern ?? 'XO',
        clearW,
        clr,
        sw * 0.85,
        0,
      );
      const openSol = resolveSliderPanels(
        opts.trackPattern ?? 'XO',
        clearW,
        clr,
        sw * 0.85,
        1,
      );
      const pThick = Math.min(
        sd,
        (fd * 0.8) / Math.max(2, closedSol.trackCount),
      );
      const zSpan = (closedSol.trackCount - 1) * (pThick + 0.005);
      for (let i = 0; i < closedSol.panels.length; i++) {
        const pan = closedSol.panels[i];
        const oPan = openSol.panels[i];
        const zMid = zSpan * 0.5 - pan.track * (pThick + 0.005);
        const sash = buildFramedLitePanel(
          pan.w,
          clearH - 2 * clr,
          fw + clr,
          sw,
          zMid - pThick * 0.5,
          zMid + pThick * 0.5,
          cols,
          rows,
          hasGlazing,
        );
        xformList(sash, pan.cx, 0, 0);
        const travel = (oPan ? oPan.cx : pan.cx) - pan.cx;
        addSash(
          sash,
          {
            motion: Math.abs(travel) > 1e-4 ? 'slide' : 'fixed',
            pivot: [r6(pan.cx), r6(yOff), 0],
            axis: [1, 0, 0],
            travel: r6(travel),
          },
          Math.abs(travel) > 1e-4 ? initFrac : 0,
        );
      }
    } else if (style === 'casement') {
      const nLeaves = opts.leaves === 2 ? 2 : 1;
      const sashW =
        nLeaves === 2 ? (clearW - 3 * clr) * 0.5 : clearW - 2 * clr;
      const sashH = clearH - 2 * clr;
      const deg = clamp(num(opts.openAngleDeg, 72), 10, 140);
      for (let k = 0; k < nLeaves; k++) {
        const rightHinged = nLeaves === 2 ? k === 1 : hingeSide === 'right';
        const sash = buildFramedLitePanel(
          sashW,
          sashH,
          fw + clr,
          sw,
          -sd * 0.5,
          sd * 0.5,
          cols,
          rows,
          hasGlazing,
        );
        const cx =
          nLeaves === 2
            ? (k === 0 ? -1 : 1) * (sashW * 0.5 + clr * 0.5)
            : 0;
        xformList(sash, cx, 0, 0);
        const pivotX = cx + (rightHinged ? sashW * 0.5 : -sashW * 0.5);
        addSash(
          sash,
          {
            motion: 'rotate',
            pivot: [r6(pivotX), r6(yOff), r6(sd * 0.5)],
            axis: [0, 1, 0],
            openAngleDeg: rightHinged ? deg : -deg,
          },
          initFrac,
        );
      }
    } else {
      // 'awning' (top-hinged outward +Z) or 'hopper' (bottom-hinged inward -Z)
      const isAwning = style === 'awning';
      const sashW = clearW - 2 * clr;
      const sashH = clearH - 2 * clr;
      const deg = clamp(num(opts.openAngleDeg, isAwning ? 45 : 35), 10, 85);
      const sash = buildFramedLitePanel(
        sashW,
        sashH,
        fw + clr,
        sw,
        -sd * 0.5,
        sd * 0.5,
        cols,
        rows,
        hasGlazing,
      );
      const pivotY = (isAwning ? fw + clr + sashH : fw + clr) + yOff;
      const pivotZ = isAwning ? sd * 0.5 : -sd * 0.5;
      addSash(
        sash,
        {
          motion: 'rotate',
          pivot: [0, r6(pivotY), r6(pivotZ)],
          axis: [1, 0, 0],
          openAngleDeg: -deg,
        },
        initFrac,
      );
    }

    const sashAction = (
      s: WindowSashInfo,
      sInit: number,
      targetName?: string,
    ): Record<string, unknown> => {
      const startsOpen = sInit >= 0.5;
      const baseAct: Record<string, unknown> = {
        action: 'toggleTransform',
        duration,
        ...(targetName ? {target: targetName} : {}),
      };
      if (s.motion === 'rotate') {
        const closedQ = [0, 0, 0, 1];
        const openQ = quatAxis(s.axis, s.openAngleDeg ?? 0);
        return {
          ...baseAct,
          property: 'rotation',
          to: startsOpen ? closedQ : openQ,
          ...(sInit > 0 ? {from: startsOpen ? openQ : closedQ} : {}),
        };
      }
      const tr = s.travel ?? 0;
      const closedP = s.pivot.slice();
      const openP = s.pivot.map((v, k) => r6(v + s.axis[k] * tr));
      return {
        ...baseAct,
        property: 'translation',
        to: startsOpen ? closedP : openP,
        ...(sInit > 0 ? {from: startsOpen ? openP : closedP} : {}),
      };
    };

    const operables = sashes.filter((s) => s.motion !== 'fixed');
    for (const s of operables) {
      const groupTargets = linked && operables.length > 1 ? operables : [s];
      sashPivots[s.index].userData.xr = {interact: 'window'};
      sashPivots[s.index].userData.interactivity = {
        onSelect: groupTargets.map((t) =>
          sashAction(
            t,
            sashInitFracs[t.index],
            t.index === s.index ? undefined : `${name}_sash${t.index}`,
          ),
        ),
      };
    }
    root.userData.window = {style, sashes};
    return root;
  });
  }

  // --- 12. Elevator rigs (shaft rails + walkable moving cab + floor buttons + sliding doors) ---
  let elevatorSeq = 0;
  function createElevatorGroup(
    options: ElevatorGroupOptions = {},
    materials?: unknown,
    // tslint:disable-next-line:no-any THREE.Group from the host namespace.
  ): any {
    return vGrp('createElevatorGroup', options, 'name width depth height floors initialFloor speed duration doorWidth doorHeight doorType doorDuration shaft handrail', {doorType: 'bi-parting single-slide none'}, () => {
    const [Group, Mesh] = needGM('createElevatorGroup');
    const opts: ElevatorGroupOptions =
      options && typeof options === 'object' ? options : {};
    const name = pickName(opts.name, `Elevator${++elevatorSeq}`);
    const w = clamp(num(opts.width, 1.5), 0.9, 4.0);
    const d = clamp(num(opts.depth, 1.6), 0.9, 4.0);
    const h = clamp(num(opts.height, 2.35), 1.9, 3.5);
    const rawFloors =
      Array.isArray(opts.floors) && opts.floors.length >= 2
        ? opts.floors
            .slice(0, 16)
            .map((f) => Number(f))
            .filter((f) => Number.isFinite(f))
        : [0, 3.0];
    const floors = rawFloors.length >= 2 ? rawFloors : [0, 3.0];
    const initFloor = clampInt(opts.initialFloor, 0, floors.length - 1, 0);
    const speed = clamp(num(opts.speed, 1.5), 0.3, 10);
    const span = Math.max(
      1.0,
      Math.max(...floors) - Math.min(...floors),
    );
    const travelDur = clamp(
      num(opts.duration, Math.max(0.8, Math.min(8, (span / (floors.length - 1)) / speed))),
      0.2,
      20,
    );
    const doorType = opts.doorType ?? 'bi-parting';
    const doorW = clamp(num(opts.doorWidth, Math.min(0.95, w * 0.65)), 0.6, w - 0.16);
    const doorH = clamp(num(opts.doorHeight, Math.min(2.1, h - 0.15)), 1.7, h - 0.08);
    const doorDur = clamp(num(opts.doorDuration, 0.7), 0.1, 10);
    const hasShaft = opts.shaft !== false;
    const hasRail = opts.handrail !== false;

    const isPartMap = isPlainSpec(materials) && 'cab doors shaft button'.split(' ').some((k) => k in materials);
    const matMap = (isPartMap ? materials : {}) as Record<string, unknown>;
    const cabMat = isPartMap ? (matMap.cab ?? materials) : materials;
    const doorMat = isPartMap ? (matMap.doors ?? matMap.cab) : materials;
    const shaftMat = isPartMap ? (matMap.shaft ?? matMap.cab) : materials;
    const btnMat = isPartMap ? (matMap.button ?? matMap.doors ?? matMap.cab) : materials;

    const toGeo = (parts: RawBufs[], label: string) => toGroupedGeo(parts, label, {width: w, depth: d, height: h});
    const mk = (geo: unknown, nm: string, x: number, y: number, z: number, mat: unknown) => mkMesh(Mesh, geo, nm, x, y, z, mat);

    const root = new Group();
    root.name = name;
    root.userData.elevator = {
      floors: floors.slice(),
      width: w,
      depth: d,
      height: h,
      initialFloor: initFloor,
    };

    const wallT = 0.06;
    const slabT = 0.08;
    const hw = w * 0.5;
    const hd = d * 0.5;
    const sep = 0.0008;

    // Optional shaft rear guide rails + hall call buttons on each floor
    if (hasShaft) {
      const minY = Math.min(...floors) - slabT - 0.1;
      const maxY = Math.max(...floors) + h + slabT + 0.2;
      const railH = Math.max(0.5, maxY - minY);
      const railCy = (minY + maxY) * 0.5;
      const railZ = -hd - wallT - 0.04;
      const railParts: RawBufs[] = [
        tagRaw(buildBox(-hw + 0.08, railCy, railZ, 0.05, railH, 0.05), 2),
        tagRaw(buildBox(hw - 0.08, railCy, railZ, 0.05, railH, 0.05), 2),
      ];
      root.add(
        mk(toGeo(railParts, 'ElevatorShaftGeometry'), `${name}_shaft`, 0, 0, 0, shaftMat),
      );
      const callX = hw + wallT + 0.1;
      const callZ = hd + wallT + 0.02;
      for (let fi = 0; fi < floors.length; fi++) {
        const fy = floors[fi];
        const callBtn = mk(
          toGeo(
            [tagRaw(buildBox(0, 0, 0, 0.08, 0.12, 0.03), 2)],
            'ElevatorCallButtonGeometry',
          ),
          `${name}_call_${fi}`,
          callX,
          fy + 1.1,
          callZ,
          btnMat,
        );
        callBtn.userData.xr = {interact: 'elevator'};
        callBtn.userData.interactivity = {
          onSelect: [
            {
              action: 'interpolate',
              target: `${name}_cab`,
              property: 'translation',
              to: [0, r6(fy), 0],
              duration: travelDur,
            },
          ],
        };
        root.add(callBtn);
      }
    }

    // Moving cab group
    const cab = new Group();
    cab.name = `${name}_cab`;
    cab.position.set(0, r6(floors[initFloor]), 0);
    root.add(cab);

    // 1. Walkable cab floor slab (y in [-slabT, 0], top surface at y=0)
    const floorMesh = mk(
      toGeo(
        [buildBox(0, -slabT * 0.5, 0, w + wallT * 2, slabT, d + wallT * 2)],
        'ElevatorFloorGeometry',
      ),
      `${name}_cab_floor`,
      0,
      0,
      0,
      cabMat,
    );
    floorMesh.userData.xr = {navigable: true};
    cab.add(floorMesh);

    // 2. Cab walls, ceiling, front jamb returns, transom header & optional handrail
    const shellParts: RawBufs[] = [
      // Ceiling slab (above y=h)
      buildBox(0, h + slabT * 0.5 + sep, 0, w + wallT * 2, slabT, d + wallT * 2),
      // Back wall
      buildBox(0, h * 0.5, -hd - wallT * 0.5, w + wallT * 2, h - sep * 2, wallT),
      // Left & right side walls (inset from back/front)
      buildBox(-hw - wallT * 0.5, h * 0.5, 0, wallT, h - sep * 2, d - sep * 2),
      buildBox(hw + wallT * 0.5, h * 0.5, 0, wallT, h - sep * 2, d - sep * 2),
    ];
    const sideRetW = Math.max(0.04, (w - doorW) * 0.5);
    const frontZ = hd + wallT * 0.5;
    shellParts.push(
      // Front left & right jamb returns
      buildBox(-hw + sideRetW * 0.5 - wallT * 0.5, h * 0.5, frontZ, sideRetW + wallT, h - sep * 2, wallT),
      buildBox(hw - sideRetW * 0.5 + wallT * 0.5, h * 0.5, frontZ, sideRetW + wallT, h - sep * 2, wallT),
    );
    const transomH = h - doorH;
    if (transomH > 0.02) {
      shellParts.push(
        buildBox(0, doorH + transomH * 0.5, frontZ, doorW - sep * 2, transomH - sep * 2, wallT),
      );
    }
    if (hasRail) {
      const railY = 0.92;
      const railLen = Math.max(0.4, w - 0.16);
      shellParts.push(
        tagRaw(buildBox(0, railY, -hd + 0.055, railLen, 0.032, 0.032), 2),
        tagRaw(buildBox(-railLen * 0.35, railY, -hd + 0.02, 0.022, 0.022, 0.036), 2),
        tagRaw(buildBox(railLen * 0.35, railY, -hd + 0.02, 0.022, 0.022, 0.036), 2),
      );
    }
    cab.add(
      mk(toGeo(shellParts, 'ElevatorShellGeometry'), `${name}_cab_shell`, 0, 0, 0, cabMat),
    );

    // 3. Sliding cab doors (linked bi-parting or single-slide)
    if (doorType !== 'none') {
      const dThick = 0.035;
      const doorZ = hd + wallT * 0.5;
      if (doorType === 'bi-parting') {
        const leafW = doorW * 0.5 - 0.002;
        const travel = doorW * 0.48;
        const doors: Array<{nm: string; x0: number; x1: number}> = [
          {nm: `${name}_door0`, x0: -leafW * 0.5 - 0.001, x1: -leafW * 0.5 - 0.001 - travel},
          {nm: `${name}_door1`, x0: leafW * 0.5 + 0.001, x1: leafW * 0.5 + 0.001 + travel},
        ];
        const doorNodes = doors.map((dd) => {
          const g = new Group();
          g.name = dd.nm;
          g.position.set(r6(dd.x0), 0, r6(doorZ));
          g.add(
            mk(
              toGeo(
                [tagRaw(buildBox(0, doorH * 0.5, 0, leafW, doorH - 0.006, dThick), 1)],
                'ElevatorDoorLeafGeometry',
              ),
              `${dd.nm}_mesh`,
              0,
              0,
              0,
              doorMat,
            ),
          );
          cab.add(g);
          return g;
        });
        for (let i = 0; i < doors.length; i++) {
          doorNodes[i].userData.xr = {interact: 'door'};
          doorNodes[i].userData.interactivity = {
            onSelect: doors.map((dd, j) => ({
              action: 'toggleTransform',
              property: 'translation',
              to: [r6(dd.x1), 0, r6(doorZ)],
              duration: doorDur,
              ...(j === i ? {} : {target: dd.nm}),
            })),
          };
        }
      } else {
        const leafW = doorW - 0.004;
        const travel = doorW * 0.92;
        const dg = new Group();
        dg.name = `${name}_door0`;
        dg.position.set(0, 0, r6(doorZ));
        dg.add(
          mk(
            toGeo(
              [tagRaw(buildBox(0, doorH * 0.5, 0, leafW, doorH - 0.006, dThick), 1)],
              'ElevatorDoorLeafGeometry',
            ),
            `${name}_door0_mesh`,
            0,
            0,
            0,
            doorMat,
          ),
        );
        dg.userData.xr = {interact: 'door'};
        dg.userData.interactivity = {
          onSelect: [
            {
              action: 'toggleTransform',
              property: 'translation',
              to: [r6(-travel), 0, r6(doorZ)],
              duration: doorDur,
            },
          ],
        };
        cab.add(dg);
      }
    }

    // 4. Interior floor selector buttons on right interior wall (near front entry; 2-col for >8 floors)
    const btnX = hw - 0.025;
    const btnZ0 = hd - 0.16;
    const perCol = floors.length > 8 ? Math.ceil(floors.length / 2) : floors.length;
    const maxBtnH = Math.max(0.2, Math.min(0.75, h - 1.2));
    const stepY = perCol > 1 ? Math.min(0.085, maxBtnH / (perCol - 1)) : 0.085;
    for (let fi = 0; fi < floors.length; fi++) {
      const fy = floors[fi];
      const col = Math.floor(fi / perCol);
      const row = fi % perCol;
      const by = 0.98 + row * stepY;
      const bz = btnZ0 - col * 0.085;
      const btn = mk(
        toGeo(
          [tagRaw(buildBox(0, 0, 0, 0.03, 0.055, 0.055), 2)],
          'ElevatorFloorButtonGeometry',
        ),
        `${name}_btn_${fi}`,
        btnX,
        r6(by),
        r6(bz),
        btnMat,
      );
      btn.userData.xr = {interact: 'elevator'};
      btn.userData.interactivity = {
        onSelect: [
          {
            action: 'interpolate',
            target: `${name}_cab`,
            property: 'translation',
            to: [0, r6(fy), 0],
            duration: travelDur,
          },
        ],
      };
      cab.add(btn);
    }

    return root;
  });
  }

  const Architecture = {
    MAX_ARCH_STEPS: MAX_STEPS,
    MAX_ARCH_OPENINGS: MAX_OPENINGS,
    MAX_ARCH_PICKETS: MAX_PICKETS,
    MAX_ARCH_SEGMENTS: MAX_SEGS,
    MAX_ARCH_WALLS: MAX_WALLS,
    codeStairSpec,
    resolveDoorOrientation,
    checkPocketCavity,
    materials: archMaterials,
    createDoorGroup,
    createWindowGroup,
    createElevatorGroup,
    createCeilingGroup,
    createWallHandrailGroup,
    createRecessedCove,
    createRecessedLinearChannel,
    buildWallNetwork,
    WallGeometry,
    WallNetworkGeometry,
    SlabGeometry,
    StaircaseGeometry,
    RoofGeometry,
    DoorGeometry,
    WindowGeometry,
    RailingGeometry,
    WallHandrailGeometry,
    ColumnGeometry,
    ArchwayGeometry,
  };

  for (const Ctor of [
    WallGeometry,
    WallNetworkGeometry,
    SlabGeometry,
    StaircaseGeometry,
    RoofGeometry,
    DoorGeometry,
    WindowGeometry,
    RailingGeometry,
    WallHandrailGeometry,
    ColumnGeometry,
    ArchwayGeometry,
  ]) {
    try {
      Object.freeze(Ctor.prototype);
      Object.freeze(Ctor);
    } catch {
      // Ignore if host environment disallows freezing.
    }
  }
  try {
    Object.freeze(Architecture);
  } catch {
    // Ignore if host environment disallows freezing.
  }

  if (reg?.authorNamespace?.Architecture?.WallGeometry) {
    return {Architecture: reg.authorNamespace.Architecture};
  }
  const exportsMap = {
    Architecture,
  };

  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    Object.assign(reg.authorNamespace, exportsMap);
  } else {
    try {
      threeNs.Architecture = Architecture;
    } catch {
      // Frozen THREE proxy resolves via reg.authorNamespace.
    }
  }

  return exportsMap;
}

/**
 * `<three-live>` and `<xr-live>` domain kit plugin registering parametric
 * architectural / AEC geometries (`THREE.Architecture.*`).
 */
export const architectureKitPlugin: ThreeLivePlugin = {
  name: 'kit-architecture',
  onRegister(): void {
    registerWorkerExtensionInstaller(installArchitectureKit);
    const reg = getSharedRegistry();
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installArchitectureKit(threeNs, reg);
    }
  },
};
