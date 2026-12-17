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
  | 'reveal'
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
  | 'shadow-reveal'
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
  | 'hex-mosaic-tile'
  | 'herringbone-tile'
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
  | (CabinetOptions & {kind?: 'cabinet' | 'corner-l' | 'corner-blind'})
  | {kind: 'gap'; width: number; height?: number; splitCountertop?: boolean}
  | {kind: 'filler'; width?: number; height?: number}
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
  /** Default filler strip width in meters for `{kind: 'filler'}` modules that omit `width` (default `0.075`). */
  fillerWidth?: number;
  /** Automatic left wall-scribe filler strip width in meters (`0` disables, clamped `0..0.4`). */
  scribeLeft?: number;
  /** Automatic right wall-scribe filler strip width in meters (`0` disables, clamped `0..0.4`). */
  scribeRight?: number;
  align?: 'center' | 'left';
  /** Single seamless run-length toe-kick plinth across contiguous base cabinets (no per-cabinet seams). */
  continuousToeKick?: boolean;
  duration?: number;
  linkedDoors?: boolean;
}

/** Mirror silhouette shape on a vanity. */
export type VanityMirrorShape = 'rect' | 'rounded-rect' | 'pill' | 'round' | 'arch';

/** Mirror / medicine cabinet options on a `VanityGeometry` or `createVanityGroup`. */
export interface VanityMirrorOptions {
  shape?: VanityMirrorShape;
  /** Single full-width mirror (`1`) or twin mirrors centered over double basins (`2`). */
  count?: 1 | 2;
  frame?: 'none' | 'thin-metal' | 'wood' | 'beveled';
  /** Rear perimeter LED glow strip on `'emissive'` slot. */
  backlit?: boolean;
  /** Forward-facing perimeter frosted LED strip on `'emissive'` slot inset from mirror edge. */
  frontLit?: boolean;
  /** Recess the mirror / medicine cabinet body into the wall plane so only slim trim/glass protrudes. */
  recessed?: boolean;
  /** Deeper box cabinet with shelves (and hinged interactive mirror door in `createVanityGroup`). */
  medicineCabinet?: boolean;
  width?: number;
  height?: number;
  depth?: number;
  gap?: number;
  /** Opt-in real-time planar reflection mirror (`true` or `PlanarMirrorOptions`) in `createVanityGroup`. */
  planarMirror?: boolean | Record<string, unknown>;
  /** Daylight-controller lighting trait for LED strips (`false` disables, object overrides). */
  lighting?: boolean | Record<string, unknown>;
}

/** Options for standalone `THREE.Interior.MirrorGeometry`. */
export interface MirrorOptions {
  shape?: VanityMirrorShape;
  frame?: 'none' | 'thin-metal' | 'wood' | 'beveled';
  /** Rear perimeter LED glow strip on `'emissive'` slot. */
  backlit?: boolean;
  /** Forward-facing perimeter frosted LED strip on `'emissive'` slot inset from mirror edge. */
  frontLit?: boolean;
  /** Recess the mirror / medicine cabinet body into the wall plane so only slim trim/glass protrudes. */
  recessed?: boolean;
  /** Deeper box cabinet with interior shelves (and hinged door in `createMirrorGroup`). */
  medicineCabinet?: boolean;
  width?: number;
  height?: number;
  depth?: number;
  segments?: number;
  /** Opt-in real-time planar reflection mirror (`true` or `PlanarMirrorOptions`) in `createMirrorGroup`. */
  planarMirror?: boolean | Record<string, unknown>;
  /** Daylight-controller lighting trait for LED strips (`false` disables, object overrides). */
  lighting?: boolean | Record<string, unknown>;
}

/** Options for `THREE.Interior.createMirrorGroup`. */
export interface MirrorGroupOptions extends MirrorOptions {
  name?: string;
  duration?: number;
  doorOpenAngleDeg?: number;
}

/** Options for `THREE.Interior.VanityGeometry`. */
export interface VanityOptions {
  width?: number;
  height?: number;
  depth?: number;
  mounting?: 'floor' | 'floating' | 'legs' | 'console';
  mountClearance?: number;
  toeKickHeight?: number;
  legHeight?: number;
  basins?: 1 | 2;
  basinStyle?: 'undermount' | 'vessel' | 'drop-in' | 'integrated-trough';
  basinShape?: 'rect' | 'oval' | 'round' | 'trough';
  basinWidth?: number;
  basinDepth?: number;
  basinHeight?: number;
  doorStyle?: CabinetDoorStyle;
  stilesWidth?: number;
  hardware?: CabinetHardwareStyle;
  doorHardware?: CabinetHardwareStyle;
  drawerHardware?: CabinetHardwareStyle;
  knobShape?: 'round' | 'square' | 't-knob';
  barProfile?: 'round' | 'square';
  hardwareLength?: number;
  construction?: CabinetConstruction;
  overlay?: CabinetOverlay;
  endPanels?: 'none' | 'left' | 'right' | 'both';
  fronts?: readonly CabinetFrontSpec[];
  countertop?: CountertopOptions;
  backsplashHeight?: number;
  faucet?: boolean | FaucetOptions;
  mirror?: boolean | VanityMirrorOptions;
}

/** Options for `THREE.Interior.createVanityGroup`. */
export interface VanityGroupOptions extends VanityOptions {
  name?: string;
  duration?: number;
  drawerExtension?: number;
  doorOpenAngleDeg?: number;
  linkedDoors?: boolean;
}

/** Recessed shower wall niche specification. */
export interface ShowerNicheSpec {
  wall?: 'back' | 'left' | 'right';
  offsetX?: number;
  bottomY?: number;
  width?: number;
  height?: number;
  depth?: number;
  /** Optional horizontal shelf dividers inside the niche (`0..3`). */
  shelves?: number;
  /** Optional recessed LED strip under the top of the niche (`'emissive'` slot). */
  ledStrip?: boolean;
}

/** Built-in or cantilevered shower bench specification. */
export interface ShowerBenchSpec {
  wall?: 'back' | 'left' | 'right';
  width?: number;
  depth?: number;
  height?: number;
  /** Cantilevered floating stone/tile bench when `true`; floor-supported built-in block when `false`. */
  floating?: boolean;
}

/** Showerhead mounting & profile type. */
export type ShowerheadType =
  | 'wall-round'
  | 'wall-square'
  | 'ceiling-rain-round'
  | 'ceiling-rain-square'
  | 'none';

/** Shower plumbing fixture options. */
export interface ShowerFixtureOptions {
  /** Single showerhead or array of distinct showerheads (e.g. `['ceiling-rain-square', 'wall-round']`). */
  showerhead?: ShowerheadType | readonly ShowerheadType[];
  /** Vertical slide bar + handheld shower wand + flexible hose. */
  handheld?: boolean;
  valveStyle?: 'single-lever' | 'thermostatic-dual' | 'digital-pad';
  /** Vertical column of flush spa body spray jets (`0..4`). */
  bodyJets?: number;
}

/** Options for `THREE.Interior.ShowerEnclosureGeometry`. */
export interface ShowerEnclosureOptions {
  width?: number;
  depth?: number;
  height?: number;
  curbHeight?: number;
  curbWidth?: number;
  glassThickness?: number;
  /** Partial-glass fixed panel width in meters (strictly `< width`; defaults to `0.55 * width` for `'wet-room'`). */
  glassWidth?: number;
  layout?: 'alcove' | 'corner' | 'walkin' | 'neo-angle' | 'tub-shower' | 'wet-room';
  doorType?: 'hinged' | 'pivot' | 'sliding' | 'bypass-double' | 'bifold' | 'none';
  frameStyle?: 'frameless' | 'semi-frameless' | 'framed' | 'grid-mullion';
  gridCols?: number;
  gridRows?: number;
  drainStyle?: 'linear-center' | 'linear-wall' | 'point-center';
  doorOpenAngle?: number;
  niche?: ShowerNicheSpec;
  niches?: readonly ShowerNicheSpec[];
  bench?: boolean | ShowerBenchSpec;
  fixtureWall?: 'left' | 'right' | 'back';
  includeFixtures?: boolean;
  fixtures?: boolean | ShowerFixtureOptions;
  /** Tub height when `layout === 'tub-shower'` (default `0.52`m). */
  tubHeight?: number;
}

/** Options for `THREE.Interior.createShowerGroup`. */
export interface ShowerGroupOptions extends ShowerEnclosureOptions {
  name?: string;
  duration?: number;
  doorOpenAngleDeg?: number;
}

/** Bathtub architectural style (`'freestanding'` aliases `'freestanding-oval'`). */
export type TubStyle =
  | 'freestanding'
  | 'freestanding-oval'
  | 'freestanding-rect'
  | 'freestanding-slipper'
  | 'alcove'
  | 'drop-in'
  | 'undermount'
  | 'corner'
  | 'clawfoot'
  | 'japanese-soaking';

/** Options for `THREE.Interior.TubGeometry`. */
export interface TubOptions {
  style?: TubStyle;
  length?: number;
  width?: number;
  height?: number;
  rimWidth?: number;
  wallThickness?: number;
  drainEnd?: 'left' | 'right' | 'center';
  overflow?: boolean;
  apronStyle?: 'flat' | 'fluted';
  filler?: false | 'floor-mount' | 'deck-mount' | 'wall-mount';
  segments?: number;
}

/** Toilet mounting type. */
export type ToiletMount = 'floor' | 'wall-hung';

/** Toilet tank / cistern architecture. */
export type ToiletTank = 'two-piece' | 'one-piece' | 'tankless' | 'concealed' | 'flushometer';

/** Toilet exterior silhouette style. */
export type ToiletStyle = 'skirted' | 'standard' | 'square-modern';

/** Toilet bowl plan shape. */
export type ToiletBowlShape = 'elongated' | 'round' | 'd-shape';

/** Toilet flush actuator style. */
export type ToiletFlush =
  | 'lever-left'
  | 'lever-right'
  | 'top-dual-button'
  | 'wall-plate-rect'
  | 'wall-plate-round'
  | 'sensor'
  | 'none';

/** Options for `THREE.Interior.ToiletGeometry`. */
export interface ToiletOptions {
  mount?: ToiletMount;
  tank?: ToiletTank;
  style?: ToiletStyle;
  bowlShape?: ToiletBowlShape;
  flush?: ToiletFlush;
  comfortHeight?: boolean;
  roughIn?: number;
  width?: number;
  depth?: number;
  seatHeight?: number;
  floorClearance?: number;
  tankHeight?: number;
  tankDepth?: number;
  lidAngleDeg?: number;
  plateHeight?: number;
  plateWidth?: number;
  plateHeightDim?: number;
  segments?: number;
}

/** Options for `THREE.Interior.createToiletGroup`. */
export interface ToiletGroupOptions extends ToiletOptions {
  name?: string;
  duration?: number;
  lidOpenAngleDeg?: number;
}

/** Wall-mounted bathroom accessory type. */
export type BathAccessoryType =
  | 'towel-bar'
  | 'heated-towel-rail'
  | 'towel-ring'
  | 'tp-holder'
  | 'robe-hook'
  | 'grab-bar'
  | 'floating-shelf';

/** Options for `THREE.Interior.BathAccessoryGeometry`. */
export interface BathAccessoryOptions {
  type?: BathAccessoryType;
  profile?: 'round' | 'square';
  width?: number;
  height?: number;
  projection?: number;
  /** Number of horizontal rungs on `'heated-towel-rail'` (default `7`, clamped `3..14`). */
  bars?: number;
  shelfSlot?: 'glass' | 'wood' | 'metal';
  /** Recessed linear LED diffuser channel(s) on `'floating-shelf'` (`'none'` default). */
  ledStrip?: 'none' | 'down' | 'up' | 'up-down';
  /** Daylight-controller lighting trait for LED channel(s) in `createBathAccessoryGroup` (`false` disables, object overrides). */
  lighting?: boolean | Record<string, unknown>;
  segments?: number;
}

/** Options for `THREE.Interior.createBathAccessoryGroup`. */
export interface BathAccessoryGroupOptions extends BathAccessoryOptions {
  name?: string;
}

/** Sink room category setting ergonomic defaults. */
export type SinkCategory = 'kitchen' | 'bathroom' | 'utility';

/** Sink mounting & installation style. */
export type SinkStyle =
  | 'undermount'
  | 'drop-in'
  | 'apron-front'
  | 'vessel'
  | 'pedestal'
  | 'wall-hung';

/** Sink basin plan shape. */
export type SinkShape = 'rect' | 'oval' | 'round' | 'd-shape' | 'trough';

/** Options for `THREE.Interior.SinkGeometry`. */
export interface SinkOptions {
  category?: SinkCategory;
  style?: SinkStyle;
  shape?: SinkShape;
  width?: number;
  depth?: number;
  height?: number;
  /** Basin corner radius in meters (`0.006` crisp modern stainless vs `0.035` porcelain). */
  cornerRadius?: number;
  rimWidth?: number;
  wallThickness?: number;
  bowls?: 1 | 2;
  /** Left-bowl fraction for double-bowl sinks (`0.5` = 50/50, `0.6` = 60/40, `0.7` = 70/30). */
  bowlSplit?: number;
  /** Center divider height on double-bowl sinks (`'low'` drops divider 40% for large cookware). */
  dividerHeight?: 'full' | 'low';
  /** Apron panel detail on `'apron-front'` (farmhouse) sinks. */
  apronStyle?: 'flat' | 'curved' | 'fluted';
  /** Optional integrated drainboard wing (`'left' | 'right'`). */
  drainboard?: 'left' | 'right';
  /** Enable inner workstation accessory ledge (auto-enabled when `cuttingBoard` or `dryingRack` is true). */
  workstation?: boolean;
  /** Sliding cutting board (`'wood'` slot) on workstation ledge. */
  cuttingBoard?: boolean;
  /** Roll-up drying rack (`'metal'` slot) on workstation ledge. */
  dryingRack?: boolean;
  /** Add tubular metal console stand legs underneath a `'wall-hung'` sink. */
  consoleLegs?: boolean;
  /** Integrated rear faucet deck ledge (auto-enabled on `pedestal` and `wall-hung`). */
  faucetDeck?: boolean;
  /** Faucet deck mounting hole count (`0 | 1 | 3 | 4`). */
  faucetHoles?: 0 | 1 | 3 | 4;
  /** Drain placement inside basin(s). */
  drainPosition?: 'center' | 'rear' | 'rear-left' | 'rear-right';
  /** Include metallic overflow escutcheon ring on inner basin wall. */
  overflow?: boolean;
  /** Include exposed minimalist bottle P-trap underneath `'wall-hung'` sinks. */
  exposedTrap?: boolean;
  /** Total rim height from floor for `'pedestal'` and console-leg `'wall-hung'` sinks (default `0.84`m). */
  pedestalHeight?: number;
  segments?: number;
}

/** Faucet room category setting ergonomic defaults (style, height, reach, handles, spread). */
export type FaucetCategory = 'kitchen' | 'bathroom' | 'tub';

/** Faucet architectural silhouette. */
export type FaucetStyle =
  | 'gooseneck'
  | 'low-arc'
  | 'wall-mount'
  | 'floor-tub-filler'
  | 'vessel-tall'
  | 'commercial-spring';

/** Faucet spout cross-section profile. */
export type FaucetSpoutProfile = 'round' | 'square' | 'flat-waterfall';

/** Faucet handle geometry style. */
export type FaucetHandleStyle = 'lever' | 'pin-lever' | 'cross' | 'knob';

/** Options for `THREE.Interior.FaucetGeometry`. */
export interface FaucetOptions {
  category?: FaucetCategory;
  style?: FaucetStyle;
  spoutProfile?: FaucetSpoutProfile;
  /** Optional flared pull-down spray nozzle on `'gooseneck'` spouts. */
  sprayHead?: 'none' | 'pull-down';
  height?: number;
  reach?: number;
  handles?: 1 | 2;
  handleStyle?: FaucetHandleStyle;
  handlePosition?: 'right' | 'left' | 'top' | 'front';
  escutcheon?: 'none' | 'single-plate' | 'rosettes';
  /** Handle center-to-center spacing for 2-handle faucets (e.g. `0.102` centerset, `0.203` widespread, `0.24` Roman tub). */
  spread?: number;
  baseRadius?: number;
  spoutRadius?: number;
  /** Optional co-located deck soap dispenser (kitchen). */
  soapDispenser?: boolean;
  /** Optional deck side sprayer (kitchen). */
  sideSprayer?: boolean;
  /** Optional dishwasher air gap cylinder (kitchen). */
  airGap?: boolean;
  /** Optional handheld wand (tub fillers; default `true` on `'floor-tub-filler'`). */
  handShower?: boolean;
  segments?: number;
}

/** Rectangular cutout descriptor on a `FinishZoneGeometry`. */
export interface FinishZoneCutoutSpec {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Architectural relief pattern for `FinishZoneGeometry`. */
export type FinishZonePattern =
  | 'flat'
  | 'slat-wall'
  | 'board-and-batten'
  | 'wainscoting'
  | 'picture-frame'
  | 'beadboard';

/** Options for `THREE.Interior.FinishZoneGeometry`. */
export interface FinishZoneOptions {
  width?: number;
  height?: number;
  /** Depth along Z when `plane === 'floor'` (defaults to `height`). */
  depth?: number;
  thickness?: number;
  wallOffset?: number;
  /** Wall elevation (`'wall'`, XY) or floor/hearth zone (`'floor'`, XZ). */
  plane?: 'wall' | 'floor';
  /** Architectural relief pattern (`'slat-wall'` emits true 3D acoustic wood slats). */
  pattern?: FinishZonePattern;
  slatWidth?: number;
  slatGap?: number;
  slatDepth?: number;
  /** Number of recessed bays/frames for `'wainscoting'`, `'board-and-batten'`, `'picture-frame'`. */
  panels?: number;
  tileWidth?: number;
  tileHeight?: number;
  cutouts?: readonly FinishZoneCutoutSpec[];
  capTrim?: boolean;
  /** Schluter metal edge trim on any combination of sides. */
  trimSides?: ReadonlyArray<'top' | 'left' | 'right' | 'bottom'>;
}

/** Kitchen & laundry appliance type. */
export type ApplianceType =
  | 'refrigerator'
  | 'wine-cooler'
  | 'range'
  | 'cooktop'
  | 'wall-oven'
  | 'microwave'
  | 'range-hood'
  | 'dishwasher'
  | 'washer'
  | 'dryer';

/** Options for `THREE.Interior.ApplianceGeometry`. */
export interface ApplianceOptions {
  type?: ApplianceType;
  /** Style variant per appliance type (e.g. `'french-door'`, `'panel-ready'`, `'pro-style'`, `'chimney-wall'`, `'plaster-angled'`, `'front-load'`). */
  style?: string;
  width?: number;
  height?: number;
  depth?: number;
  /** Counter-depth refrigerator (`0.64m`) vs full-depth (`0.84m`). */
  counterDepth?: boolean;
  waterDispenser?: boolean;
  /** Cooking fuel for `'range'` / `'cooktop'`. */
  fuel?: 'induction' | 'gas' | 'radiant';
  /** Number of ovens on `'range'` (`1 | 2`). */
  ovens?: 1 | 2;
  /** Number of burners on `'cooktop'` / `'range'` (`4 | 5 | 6`). */
  burners?: 4 | 5 | 6;
  backguard?: boolean;
  /** Vertical flue chimney height on chimney range hoods. */
  chimneyHeight?: number;
  /** Dishwasher control bar location (`'top-hidden' | 'front'`). */
  controls?: 'top-hidden' | 'front';
  /** Stack dryer atop washer (laundry tower) when `true`. */
  stacked?: boolean;
  /** Raise front-load washer/dryer on a storage pedestal drawer. */
  pedestal?: boolean;
  /** Number of interior wooden wine racks on `'wine-cooler'`. */
  shelves?: number;
  /** Cabinet door style for `'panel-ready'` refrigerators & dishwashers. */
  doorStyle?: CabinetDoorStyle;
  /** Cabinet hardware style for `'panel-ready'` appliances. */
  hardware?: CabinetHardwareStyle;
}

/** Architectural interior & exterior lighting fixture type. */
export type LightFixtureType =
  | 'recessed'
  | 'linear-pendant'
  | 'pendant'
  | 'vanity-bar'
  | 'sconce'
  | 'under-cabinet-strip'
  | 'track'
  | 'flush-mount'
  | 'path-bollard'
  | 'uplight';

/** Options for `THREE.Interior.LightFixtureGeometry`. */
export interface LightFixtureOptions {
  type?: LightFixtureType;
  /** Shape / shade / sconce / flush-mount style variant. */
  style?: string;
  shade?: 'globe' | 'dome' | 'cylinder' | 'cone' | 'ring' | 'saucer' | 'drum' | 'lantern';
  shape?: 'round' | 'square';
  trimless?: boolean;
  orientation?: 'horizontal' | 'vertical';
  width?: number;
  height?: number;
  depth?: number;
  diameter?: number;
  dropLength?: number;
  /** Number of directional heads on `'track'` lighting (`1..8`). */
  heads?: number;
  segments?: number;
}

/** Options for `THREE.Interior.createLightFixtureGroup`. */
export interface LightFixtureGroupOptions extends LightFixtureOptions {
  name?: string;
  /** Attach a real `THREE.PointLight` emitting from the fixture. */
  light?:
    | boolean
    | {
        intensity?: number;
        color?: number;
        colorTempK?: number;
        distance?: number;
        decay?: number;
        castShadow?: boolean;
      };
  /** Optional room-scoped `THREE.PointLight` tagged with `userData.xr.lighting` (alias/extension of `light`). */
  pointLight?:
    | boolean
    | {
        intensity?: number;
        distance?: number;
        color?: number;
        colorTempK?: number;
        decay?: number;
        castShadow?: boolean;
      };
  /** Daylight-controller lighting trait (`false` disables auto-tagging, object overrides role/emissivePeak/duskThreshold). */
  lighting?: boolean | Record<string, unknown>;
}

/** Architectural fireplace style. */
export type FireplaceStyle =
  | 'linear-recessed'
  | 'corner-2sided'
  | 'peninsula-3sided'
  | 'traditional-mantel';

/** Options for `THREE.Interior.FireplaceGeometry`. */
export interface FireplaceOptions {
  style?: FireplaceStyle;
  width?: number;
  height?: number;
  depth?: number;
  openingWidth?: number;
  openingHeight?: number;
  hearthDepth?: number;
  hearthHeight?: number;
  mantel?: boolean;
  embers?: boolean;
}

/** Section inside a `ClosetSystemGeometry` column. */
export interface ClosetSectionSpec {
  type: 'hanging-single' | 'hanging-double' | 'shelves' | 'drawers' | 'shoe-rack';
  /** Height fraction or absolute height in meters (optional). */
  height?: number;
  /** Number of shelves, drawers, or shoe tiers. */
  count?: number;
  doorStyle?: CabinetDoorStyle;
  hardware?: CabinetHardwareStyle;
}

/** Column inside a `ClosetSystemGeometry`. */
export interface ClosetColumnSpec {
  width?: number;
  /** Stacked **top-to-bottom** inside the column (index `0` sits under the top cap; last sits above the toe-kick). */
  sections?: readonly ClosetSectionSpec[];
}

/** Options for `THREE.Interior.ClosetSystemGeometry`. */
export interface ClosetSystemOptions {
  width?: number;
  height?: number;
  depth?: number;
  columns?: readonly ClosetColumnSpec[];
  doorStyle?: CabinetDoorStyle;
  hardware?: CabinetHardwareStyle;
  backing?: boolean;
  /** Semantic material slot for interior shelves, back, and internal dividers (default `'cabinet_interior'`). */
  carcassInterior?: InteriorMaterialSlot | (string & {});
  /** Semantic material slot for exterior side panels (default `'cabinet_box'`). */
  carcassExterior?: InteriorMaterialSlot | (string & {});
}

/**
 * Self-contained installer attaching `THREE.Interior` onto a `THREE`
 * namespace and/or `SharedRegistry.authorNamespace`.
 */
// tslint:disable-next-line:no-any
export function installInteriorKit(threeNs: any, reg?: any): any {
  // tslint:disable-next-line:no-any
  const _procTexCache = new Map<string, any>();
  let __tlVDepth = 0;
  const _e0 = 'none push-to-open integrated-j gola-channel knob bar edge cup recessed ring';
  const _e1 = 'slab shaker slim-shaker recessed raised-panel beveled beadboard fluted louvered glass j-pull gola';
  const _e2 = 'none left right both';
  const _e3 = 'frameless face-frame';
  const _e4 = 'full partial inset beaded-inset';
  const _e5 = 'round square t-knob';
  const _e6 = 'base upper tall island bridge sink-base appliance-tall corner-blind corner-diagonal corner-l floating open-shelf';
  const _e7 = 'toe-kick none plinth legs tapered-legs';
  const _e8 = 'auto top middle bottom';
  const _e9 = 'plain shaker fluted beadboard';
  const _e10 = 'floor floating legs console';
  const _e11 = 'undermount vessel drop-in integrated-trough';
  const _e12 = 'rect oval round trough';
  const _e13 = 'alcove corner walkin neo-angle tub-shower wet-room';
  const _e14 = 'hinged pivot sliding bypass-double bifold none';
  const _e15 = 'frameless semi-frameless framed grid-mullion';
  const _e16 = 'linear-center linear-wall point-center';
  const _e17 = 'two-piece one-piece tankless concealed flushometer';
  const _e18 = 'skirted standard square-modern';
  const _e19 = 'elongated round d-shape';
  const _e20 = 'lever-left lever-right top-dual-button wall-plate-rect wall-plate-round sensor none';
  const _e21 = 'recessed linear-pendant pendant vanity-bar sconce under-cabinet-strip track flush-mount path-bollard uplight';
  const _e22 = 'globe dome cylinder cone ring saucer drum lantern';
  const _e23 = 'horizontal vertical';
  const _e24 = 'rect rounded-rect pill round arch';
  const _e25 = 'none thin-metal wood beveled';
  const _e26 = 'none down up up-down';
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
        try { Object.defineProperty(out, '__tlKitDiags', { value: d, enumerable: false, configurable: true, writable: true }); } catch {}
      }
      return out;
    } finally {
      __tlVDepth--;
    }
  };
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
    worldUv = false,
    swapUv = false,
  ): RawBuf {
    const a0 = x0 < x1 ? x0 : x1,
      a1 = x0 < x1 ? x1 : x0;
    const b0 = y0 < y1 ? y0 : y1,
      b1 = y0 < y1 ? y1 : y0;
    const c0 = z0 < z1 ? z0 : z1,
      c1 = z0 < z1 ? z1 : z0;
    if (a1 - a0 < 1e-5 || b1 - b0 < 1e-5 || c1 - c0 < 1e-5) return newBuf();
    const u0 = worldUv ? a0 * uvScaleX : 0;
    const u1 = worldUv ? a1 * uvScaleX : (a1 - a0) * uvScaleX;
    const v0 = worldUv ? b0 * uvScaleY : 0;
    const v1 = worldUv ? b1 * uvScaleY : (b1 - b0) * uvScaleY;
    const d0 = worldUv ? c0 * uvScaleX : 0;
    const d1 = worldUv ? c1 * uvScaleX : (c1 - c0) * uvScaleX;
    const td0 = worldUv ? c0 * uvScaleY : 0;
    const td1 = worldUv ? c1 * uvScaleY : (c1 - c0) * uvScaleY;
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
      uv: swapUv
        ? [
            v0, u0, v0, u1, v1, u1, v1, u0,
            v0, u0, v0, u1, v1, u1, v1, u0,
            v0, d0, v0, d1, v1, d1, v1, d0,
            v0, d0, v0, d1, v1, d1, v1, d0,
            td0, u0, td0, u1, td1, u1, td1, u0,
            td0, u0, td0, u1, td1, u1, td1, u0,
          ]
        : [
            u0, v0, u1, v0, u1, v1, u0, v1,
            u0, v0, u1, v0, u1, v1, u0, v1,
            d0, v0, d1, v0, d1, v1, d0, v1,
            d0, v0, d1, v0, d1, v1, d0, v1,
            u0, td0, u1, td0, u1, td1, u0, td1,
            u0, td0, u1, td0, u1, td1, u0, td1,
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

  /** Watertight extrusion of a simple 2D polygon in the XY plane along Z `[z0, z1]`. */
  function rawExtrudedPolyXY(
    xyPts: readonly [number, number][],
    z0: number,
    z1: number,
  ): RawBuf {
    if (xyPts.length < 3 || z1 - z0 < 1e-5) return newBuf();
    // Deduplicate near-coincident consecutive vertices to guarantee clean ear-clipping
    const clean: [number, number][] = [];
    for (let i = 0; i < xyPts.length; i++) {
      const nx = xyPts[i][0];
      const nz = -xyPts[i][1];
      const prev = clean.length > 0 ? clean[clean.length - 1] : null;
      if (!prev || Math.hypot(nx - prev[0], nz - prev[1]) > 0.0008) {
        clean.push([nx, nz]);
      }
    }
    if (
      clean.length > 2 &&
      Math.hypot(
        clean[0][0] - clean[clean.length - 1][0],
        clean[0][1] - clean[clean.length - 1][1],
      ) <= 0.0008
    ) {
      clean.pop();
    }
    if (clean.length < 3) return newBuf();
    return rotateBufX(rawExtrudedPolyXZ(clean, z0, z1), PI * 0.5, 0, 0);
  }

  /** Generates a 2D CCW silhouette loop in the XY plane for mirrors & architectural frames. */
  function makeMirrorLoopXY(
    cx: number,
    cy: number,
    w: number,
    h: number,
    shape: VanityMirrorShape,
    segs: number,
  ): [number, number][] {
    const hw = Math.max(0.02, w * 0.5);
    const hh = Math.max(0.02, h * 0.5);
    if (shape === 'rect') {
      return [
        [cx - hw, cy - hh],
        [cx + hw, cy - hh],
        [cx + hw, cy + hh],
        [cx - hw, cy + hh],
      ];
    }
    if (shape === 'round') {
      const r = Math.min(hw, hh);
      const n = clamp(Math.round(segs), 16, MAX_SEGS);
      const pts: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const th = (i / n) * TAU;
        pts.push([cx + Math.cos(th) * r, cy + Math.sin(th) * r]);
      }
      return pts;
    }
    if (shape === 'arch') {
      const r = Math.min(hw, hh * 0.92);
      const yArch = cy + hh - r;
      const nArc = clamp(Math.round(segs * 0.5), 10, 32);
      const pts: [number, number][] = [
        [cx - hw, cy - hh],
        [cx + hw, cy - hh],
      ];
      if (yArch > cy - hh + 0.004) pts.push([cx + hw, yArch]);
      for (let i = 0; i <= nArc; i++) {
        const th = (i / nArc) * PI;
        pts.push([cx + Math.cos(th) * r, yArch + Math.sin(th) * r]);
      }
      if (yArch > cy - hh + 0.004) pts.push([cx - hw, yArch]);
      return pts;
    }
    const r =
      shape === 'pill'
        ? Math.min(hw, hh) * 0.96
        : Math.min(hw, hh) * 0.24;
    const perCorner = clamp(Math.round(segs / 4), 4, 14);
    const corners: [number, number, number][] = [
      [cx + hw - r, cy - hh + r, -PI * 0.5],
      [cx + hw - r, cy + hh - r, 0],
      [cx - hw + r, cy + hh - r, PI * 0.5],
      [cx - hw + r, cy - hh + r, PI],
    ];
    const pts: [number, number][] = [];
    for (const [qx, qy, a0] of corners) {
      for (let j = 0; j <= perCorner; j++) {
        const a = a0 + (j / perCorner) * (PI * 0.5);
        pts.push([qx + Math.cos(a) * r, qy + Math.sin(a) * r]);
      }
    }
    return pts;
  }

  /** Single-sided +Z planar polygon in XY (ear-clipped) for real-time `planarMirror` reflective glass surfaces. */
  function rawPlanarPolyXY(xyPts: readonly [number, number][], z: number): RawBuf {
    const b = newBuf();
    const dedup: [number, number][] = [];
    for (let i = 0; i < xyPts.length; i++) {
      const p = xyPts[i];
      const prev = dedup.length > 0 ? dedup[dedup.length - 1] : null;
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 0.0008) {
        dedup.push([p[0], p[1]]);
      }
    }
    if (
      dedup.length > 2 &&
      Math.hypot(dedup[0][0] - dedup[dedup.length - 1][0], dedup[0][1] - dedup[dedup.length - 1][1]) <= 0.0008
    ) {
      dedup.pop();
    }
    if (dedup.length < 3) return b;
    let area2 = 0;
    for (let i = 0; i < dedup.length; i++) {
      const a = dedup[i],
        c = dedup[(i + 1) % dedup.length];
      area2 += a[0] * c[1] - c[0] * a[1];
    }
    if (Math.abs(area2) < 1e-10) return b;
    if (area2 < 0) dedup.reverse();

    // Strip strictly collinear intermediate vertices so ear-clipping never stalls on flat shoulders
    const crossXY = (a: [number, number], bPt: [number, number], c: [number, number]) =>
      (bPt[0] - a[0]) * (c[1] - a[1]) - (bPt[1] - a[1]) * (c[0] - a[0]);
    const clean: [number, number][] = [];
    for (let i = 0; i < dedup.length; i++) {
      const pa = dedup[(i + dedup.length - 1) % dedup.length];
      const pb = dedup[i];
      const pc = dedup[(i + 1) % dedup.length];
      if (Math.abs(crossXY(pa, pb, pc)) > 1e-10) {
        clean.push(pb);
      }
    }
    if (clean.length < 3) return b;

    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const [x, y] of clean) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const invW = 1 / Math.max(1e-5, maxX - minX);
    const invH = 1 / Math.max(1e-5, maxY - minY);

    // Ear-clipping triangulation in XY (guarantees 100% +Z CCW triangles on concave silhouettes like wide arches)
    const polyIdx = clean.map((_, i) => i);
    const tris: [number, number, number][] = [];
    const ptInTri = (p: [number, number], a: [number, number], bPt: [number, number], c: [number, number]) => {
      const c1 = crossXY(a, bPt, p);
      const c2 = crossXY(bPt, c, p);
      const c3 = crossXY(c, a, p);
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
        const pa = clean[ia],
          pb = clean[ib],
          pc = clean[ic];
        if (crossXY(pa, pb, pc) <= 1e-10) continue;
        let hasInside = false;
        for (let k = 0; k < m; k++) {
          const ik = polyIdx[k];
          if (ik === ia || ik === ib || ik === ic) continue;
          if (ptInTri(clean[ik], pa, pb, pc)) {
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
    if (polyIdx.length === 3 && crossXY(clean[polyIdx[0]], clean[polyIdx[1]], clean[polyIdx[2]]) > 1e-10) {
      tris.push([polyIdx[0], polyIdx[1], polyIdx[2]]);
    }

    for (const [ia, ib, ic] of tris) {
      const p0 = clean[ia],
        p1 = clean[ib],
        p2 = clean[ic];
      pushTri(
        b,
        p0[0], p0[1], z,
        p1[0], p1[1], z,
        p2[0], p2[1], z,
        (p0[0] - minX) * invW, (p0[1] - minY) * invH,
        (p1[0] - minX) * invW, (p1[1] - minY) * invH,
        (p2[0] - minX) * invW, (p2[1] - minY) * invH,
        0, 0, 1,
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
    const ring0: [number, number, number][] = [];
    const ring1: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
      const th = (i / n) * TAU;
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

  /** Watertight swept rectangular/flat-blade tube along a 3D polyline (for square & waterfall faucet spouts). */
  function rawRectTube(
    pts: readonly [number, number, number][],
    halfW: number,
    halfH: number,
  ): RawBuf {
    const b = newBuf();
    if (pts.length < 2) return b;
    const hw = Math.max(0.002, halfW);
    const hh = Math.max(0.002, halfH);
    const rings: [number, number, number][][] = [];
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
      // Keep width axis locked horizontally to +X whenever spout lies in YZ plane
      let rx = 1,
        ry = 0,
        rz = 0;
      if (Math.abs(tx) > 0.9) {
        rx = 0;
        ry = 0;
        rz = 1;
      }
      // Orthonormalize right vector against tangent T
      const dotR = rx * tx + ry * ty + rz * tz;
      rx -= dotR * tx;
      ry -= dotR * ty;
      rz -= dotR * tz;
      const rl = Math.hypot(rx, ry, rz) || 1;
      rx /= rl;
      ry /= rl;
      rz /= rl;
      // Up vector U = T x R (so R, U, T is right-handed; ring CCW around +T is R->U->-R->-U)
      const ux = ty * rz - tz * ry;
      const uy = tz * rx - tx * rz;
      const uz = tx * ry - ty * rx;
      const p = pts[i];
      const corners: [number, number][] = [
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
        [-hw, -hh],
      ];
      rings.push(
        corners.map(([cr, cu]) => [
          p[0] + rx * cr + ux * cu,
          p[1] + ry * cr + uy * cu,
          p[2] + rz * cr + uz * cu,
        ]),
      );
    }
    for (let i = 0; i < rings.length - 1; i++) {
      const rA = rings[i],
        rB = rings[i + 1];
      for (let j = 0; j < 4; j++) {
        const k = (j + 1) % 4;
        const p0 = rA[j],
          p1 = rA[k],
          q1 = rB[k],
          q0 = rB[j];
        pushQuad(b, p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], q1[0], q1[1], q1[2], q0[0], q0[1], q0[2], j / 4, i / rings.length, (j + 1) / 4, i / rings.length, (j + 1) / 4, (i + 1) / rings.length, j / 4, (i + 1) / rings.length);
      }
    }
    const r0 = rings[0];
    pushQuad(b, r0[3][0], r0[3][1], r0[3][2], r0[2][0], r0[2][1], r0[2][2], r0[1][0], r0[1][1], r0[1][2], r0[0][0], r0[0][1], r0[0][2], 0, 0, 1, 0, 1, 1, 0, 1);
    const rE = rings[rings.length - 1];
    pushQuad(b, rE[0][0], rE[0][1], rE[0][2], rE[1][0], rE[1][1], rE[1][2], rE[2][0], rE[2][1], rE[2][2], rE[3][0], rE[3][1], rE[3][2], 0, 0, 1, 0, 1, 1, 0, 1);
    return b;
  }

  /** Generates a CCW D-shape loop (flat back at `cz - rz`, curved semi-ellipse front toward `+Z`). */
  function makeDShapeLoop(
    cx: number,
    cz: number,
    rx: number,
    rz: number,
    segs: number,
  ): [number, number][] {
    const pts: [number, number][] = [];
    const q = Math.max(4, Math.floor(clamp(Math.round(segs), 16, MAX_SEGS) / 4));
    const backZ = cz - rz;
    const midZ = cz - rz * 0.15;
    const frontRz = rz * 1.15;
    // Straight right side from midZ to backZ, then flat back edge, then left side, then front semi-ellipse (CCW from +Y)
    for (let i = 0; i < q; i++) {
      const t = i / q;
      pts.push([cx + rx, midZ + (backZ - midZ) * t]);
    }
    for (let i = 0; i < q; i++) {
      const t = i / q;
      pts.push([cx + rx - 2 * rx * t, backZ]);
    }
    for (let i = 0; i < q; i++) {
      const t = i / q;
      pts.push([cx - rx, backZ + (midZ - backZ) * t]);
    }
    for (let i = 0; i < q; i++) {
      const th = PI + (i / q) * PI; // PI (-X) -> 2*PI (+X) curving toward +Z (`-sin(th) >= 0`)
      pts.push([cx + Math.cos(th) * rx, midZ - Math.sin(th) * frontRz]);
    }
    return pts;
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

  /** Watertight open-center hollow ring/shroud along Y `[y0, y1]` between outer & inner CCW XZ loops. */
  function rawHollowRingY(
    outerBot: readonly [number, number][],
    outerTop: readonly [number, number][],
    innerBot: readonly [number, number][],
    innerTop: readonly [number, number][],
    y0: number,
    y1: number,
  ): RawBuf {
    const b = newBuf();
    const n = outerTop.length;
    if (n < 3 || y1 - y0 < 1e-5) return b;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const u0 = i / n,
        u1 = (i + 1) / n;
      // Outer wall (outward normal)
      pushQuad(
        b,
        outerBot[i][0], y0, outerBot[i][1],
        outerBot[j][0], y0, outerBot[j][1],
        outerTop[j][0], y1, outerTop[j][1],
        outerTop[i][0], y1, outerTop[i][1],
        u0, 0, u1, 0, u1, 1, u0, 1,
      );
      // Inner cavity wall (inward normal)
      pushQuad(
        b,
        innerTop[i][0], y1, innerTop[i][1],
        innerTop[j][0], y1, innerTop[j][1],
        innerBot[j][0], y0, innerBot[j][1],
        innerBot[i][0], y0, innerBot[i][1],
        u0, 1, u1, 1, u1, 0, u0, 0,
      );
      // Top annulus rim (+Y normal)
      pushQuad(
        b,
        outerTop[i][0], y1, outerTop[i][1],
        outerTop[j][0], y1, outerTop[j][1],
        innerTop[j][0], y1, innerTop[j][1],
        innerTop[i][0], y1, innerTop[i][1],
        u0, 0, u1, 0, u1, 1, u0, 1,
        0, 1, 0,
      );
      // Bottom annulus rim (-Y normal)
      pushQuad(
        b,
        innerBot[i][0], y0, innerBot[i][1],
        innerBot[j][0], y0, innerBot[j][1],
        outerBot[j][0], y0, outerBot[j][1],
        outerBot[i][0], y0, outerBot[i][1],
        u0, 0, u1, 0, u1, 1, u0, 1,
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
    const useU32 = vCount > 65535;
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
    const nativeF32 = gObj['__three_live_native_f32_array__'] as
      | ((src: number[]) => Float32Array)
      | undefined;
    const nativeIdx = gObj['__three_live_native_index_array__'] as
      | ((src: number[], useU32: boolean) => Uint16Array | Uint32Array)
      | undefined;
    const groups: Array<{start: number; count: number; mat: number}> = [];
    let pos: Float32Array;
    let nrm: Float32Array;
    let uv: Float32Array;
    let idxArr: Uint16Array | Uint32Array;
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    if (nativeMerge) {
      const ps: number[][] = [];
      const ns: number[][] = [];
      const us: number[][] = [];
      const is: number[][] = [];
      let iOff = 0;
      for (let si = 0; si < slotOrder.length; si++) {
        const list = bySlot.get(slotOrder[si])!;
        const start = iOff;
        for (let li = 0; li < list.length; li++) {
          const b = list[li];
          ps.push(b.pos);
          ns.push(b.nrm);
          us.push(b.uv);
          is.push(b.idx);
          iOff += b.idx.length;
        }
        const count = iOff - start;
        if (count > 0) groups.push({start, count, mat: si});
      }
      const mRes = nativeMerge(ps, ns, us, is, null, false, useU32);
      pos = mRes[0];
      nrm = mRes[1];
      uv = mRes[2];
      idxArr = mRes[3];
      const bd = mRes[5];
      minX = bd[0];
      minY = bd[1];
      minZ = bd[2];
      maxX = bd[3];
      maxY = bd[4];
      maxZ = bd[5];
    } else if (nativeF32 && nativeIdx) {
      const flatPos = new Array<number>(totalPos);
      const flatNrm = new Array<number>(totalPos);
      const flatUv = new Array<number>(totalUv);
      const flatIdx = new Array<number>(totalIdx);
      let pOff = 0,
        uOff = 0,
        iOff = 0;
      for (let si = 0; si < slotOrder.length; si++) {
        const list = bySlot.get(slotOrder[si])!;
        const start = iOff;
        for (let li = 0; li < list.length; li++) {
          const b = list[li];
          const base = pOff / 3;
          const bp = b.pos;
          const bn = b.nrm;
          const bu = b.uv;
          const bi = b.idx;
          for (let k = 0; k < bp.length; k += 3) {
            const x = bp[k],
              y = bp[k + 1],
              z = bp[k + 2];
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (z < minZ) minZ = z;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (z > maxZ) maxZ = z;
            flatPos[pOff] = x;
            flatPos[pOff + 1] = y;
            flatPos[pOff + 2] = z;
            flatNrm[pOff] = bn[k];
            flatNrm[pOff + 1] = bn[k + 1];
            flatNrm[pOff + 2] = bn[k + 2];
            pOff += 3;
          }
          for (let k = 0; k < bu.length; k++) flatUv[uOff++] = bu[k];
          for (let k = 0; k < bi.length; k++) flatIdx[iOff++] = bi[k] + base;
        }
        const count = iOff - start;
        if (count > 0) groups.push({start, count, mat: si});
      }
      pos = nativeF32(flatPos);
      nrm = nativeF32(flatNrm);
      uv = nativeF32(flatUv);
      idxArr = nativeIdx(flatIdx, useU32);
    } else {
      pos = new Float32Array(totalPos);
      nrm = new Float32Array(totalPos);
      uv = new Float32Array(totalUv);
      idxArr = useU32 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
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
          const bp = b.pos;
          for (let k = 0; k < bp.length; k += 3) {
            const x = bp[k],
              y = bp[k + 1],
              z = bp[k + 2];
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (z < minZ) minZ = z;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (z > maxZ) maxZ = z;
          }
          pOff += bp.length;
          uOff += b.uv.length;
          const bi = b.idx;
          for (let k = 0; k < bi.length; k++) idxArr[iOff++] = bi[k] + base;
        }
        const count = iOff - start;
        if (count > 0) groups.push({start, count, mat: si});
      }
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
    if (Number.isFinite(minX) && threeNs.Vector3 && threeNs.Box3) {
      inst.boundingBox = new threeNs.Box3(
        new threeNs.Vector3(minX, minY, minZ),
        new threeNs.Vector3(maxX, maxY, maxZ),
      );
      if (threeNs.Sphere) {
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        inst.boundingSphere = new threeNs.Sphere(
          new threeNs.Vector3(cx, cy, cz),
          Math.hypot(maxX - cx, maxY - cy, maxZ - cz),
        );
      }
    } else {
      inst.computeBoundingBox?.();
      inst.computeBoundingSphere?.();
    }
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
        parts.push({buf: rawBox(fx0, fx1, fy0, fy0 + chH - sep, z0 - 0.016, z0 - sep), slot: 'reveal'});
        fy0 += chH;
      } else {
        parts.push({buf: rawBox(fx0, fx1, fy1 - chH + sep, fy1, z0 - 0.016, z0 - sep), slot: 'reveal'});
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
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
    } else if (style === 'j-pull') {
      const grooveH = Math.min(0.028, fh * 0.32);
      if (fh <= grooveH + 0.025) {
        parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
      } else if (pullAtBottom) {
        parts.push({buf: rawBox(fx0, fx1, fy0 + grooveH, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
        parts.push({buf: rawBox(fx0, fx1, fy0, fy0 + grooveH - sep, z0, z0 + thick * 0.45, 1, 1, true), slot: 'cabinet_front'});
        parts.push({
          buf: rawBeveledPanelXY(fx0, fx1, fy0 + grooveH - 0.006, fy0 + grooveH - sep, z0 + thick * 0.45 + sep, z1, 0, 0.002),
          slot: 'cabinet_front',
        });
      } else {
        parts.push({buf: rawBox(fx0, fx1, fy0, fy1 - grooveH, z0, z1, 1, 1, true), slot: 'cabinet_front'});
        parts.push({buf: rawBox(fx0, fx1, fy1 - grooveH + sep, fy1, z0, z0 + thick * 0.45, 1, 1, true), slot: 'cabinet_front'});
        parts.push({
          buf: rawBeveledPanelXY(fx0, fx1, fy1 - grooveH + sep, fy1 - grooveH + 0.006, z0 + thick * 0.45 + sep, z1, 0, 0.002),
          slot: 'cabinet_front',
        });
      }
    } else if (style === 'fluted') {
      const fDepth = num(extra.fluteDepth, 0.007, 0.003, 0.014);
      const fWidth = num(extra.fluteWidth, 0.022, 0.01, 0.06);
      const zBack1 = z1 - fDepth;
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, zBack1, 1, 1, true), slot: 'cabinet_front'});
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
      // 4 perimeter stiles (vertical grain) & rails (horizontal grain) with true open glass aperture
      parts.push({buf: rawBox(fx0, fx0 + sw, fy0, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
      parts.push({buf: rawBox(fx1 - sw, fx1, fy0, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
      const rx0 = fx0 + sw + sep;
      const rx1 = fx1 - sw - sep;
      if (rx1 - rx0 > 0.01) {
        parts.push({buf: rawBox(rx0, rx1, fy1 - sw, fy1, z0, z1, 1, 1, true, true), slot: 'cabinet_front'});
        parts.push({buf: rawBox(rx0, rx1, fy0, fy0 + sw, z0, z1, 1, 1, true, true), slot: 'cabinet_front'});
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
            parts.push({buf: rawBox(mx - mw * 0.5, mx + mw * 0.5, gy0, gy1, gz1 + sep, z1, 1, 1, true), slot: 'cabinet_front'});
          }
          for (let ri = 1; ri < rows; ri++) {
            const my = gy0 + ((gy1 - gy0) * ri) / rows;
            const segW = (rx1 - rx0) / cols;
            for (let ci = 0; ci < cols; ci++) {
              const sx0 = rx0 + ci * segW + (ci > 0 ? mw * 0.5 + sep : 0);
              const sx1 = rx0 + (ci + 1) * segW - (ci < cols - 1 ? mw * 0.5 + sep : 0);
              if (sx1 - sx0 > 0.006) {
                parts.push({buf: rawBox(sx0, sx1, my - mw * 0.5, my + mw * 0.5, gz1 + sep, z1, 1, 1, true, true), slot: 'cabinet_front'});
              }
            }
          }
        }
      }
    } else if (style === 'louvered' && canFrame) {
      const sw = effStileW;
      parts.push({buf: rawBox(fx0, fx0 + sw, fy0, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
      parts.push({buf: rawBox(fx1 - sw, fx1, fy0, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
      const rx0 = fx0 + sw + sep;
      const rx1 = fx1 - sw - sep;
      const gy0 = fy0 + sw + sep;
      const gy1 = fy1 - sw - sep;
      if (rx1 - rx0 > 0.01) {
        parts.push({buf: rawBox(rx0, rx1, fy1 - sw, fy1, z0, z1, 1, 1, true, true), slot: 'cabinet_front'});
        parts.push({buf: rawBox(rx0, rx1, fy0, fy0 + sw, z0, z1, 1, 1, true, true), slot: 'cabinet_front'});
        if (gy1 - gy0 > 0.04) {
          const nSlats = clamp(Math.floor((gy1 - gy0) / 0.032), 2, 20);
          const pitch = (gy1 - gy0) / nSlats;
          const slatD = Math.min(thick * 0.72, pitch * 0.75);
          const slatT = 0.005;
          const cz = (z0 + z1) * 0.5;
          for (let si = 0; si < nSlats; si++) {
            const sy = gy0 + (si + 0.5) * pitch;
            const slat = rotateBufX(
              rawBox(rx0 + 0.001, rx1 - 0.001, sy - slatT * 0.5, sy + slatT * 0.5, cz - slatD * 0.5, cz + slatD * 0.5, 1, 1, true, true),
              0.45,
              sy,
              cz,
            );
            parts.push({buf: slat, slot: 'cabinet_front'});
          }
        }
      }
    } else if (!canFrame) {
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, z1, 1, 1, true), slot: 'cabinet_front'});
    } else {
      // Framed panel styles: shaker, slim-shaker, recessed, raised-panel, beveled, beadboard
      const sw = effStileW;
      const defRecess = style === 'recessed' ? 0.008 : style === 'slim-shaker' ? 0.005 : 0.006;
      const recess = num(extra.recessDepth, defRecess, 0.003, 0.012);
      const zMid = z1 - recess;
      // Full solid backing panel (vertical world-anchored grain)
      parts.push({buf: rawBox(fx0, fx1, fy0, fy1, z0, zMid, 1, 1, true), slot: 'cabinet_front'});
      const zFrame0 = zMid + sep;
      // Left & right full-height stiles (vertical grain)
      parts.push({buf: rawBox(fx0, fx0 + sw, fy0, fy1, zFrame0, z1, 1, 1, true), slot: 'cabinet_front'});
      parts.push({buf: rawBox(fx1 - sw, fx1, fy0, fy1, zFrame0, z1, 1, 1, true), slot: 'cabinet_front'});
      // Top & bottom rails (horizontal grain, matching real cabinet joinery)
      const rx0 = fx0 + sw + sep;
      const rx1 = fx1 - sw - sep;
      if (rx1 - rx0 > 0.004) {
        parts.push({buf: rawBox(rx0, rx1, fy1 - sw, fy1, zFrame0, z1, 1, 1, true, true), slot: 'cabinet_front'});
        parts.push({buf: rawBox(rx0, rx1, fy0, fy0 + sw, zFrame0, z1, 1, 1, true, true), slot: 'cabinet_front'});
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
          parts.push({buf: rawBox(rx0, rx0 + stepW, py0, py1, zFrame0, zStep, 1, 1, true), slot: 'cabinet_front'});
          parts.push({buf: rawBox(rx1 - stepW, rx1, py0, py1, zFrame0, zStep, 1, 1, true), slot: 'cabinet_front'});
          const ix0 = rx0 + stepW + sep,
            ix1 = rx1 - stepW - sep;
          if (ix1 - ix0 > 0.006) {
            parts.push({buf: rawBox(ix0, ix1, py1 - stepW, py1, zFrame0, zStep, 1, 1, true, true), slot: 'cabinet_front'});
            parts.push({buf: rawBox(ix0, ix1, py0, py0 + stepW, zFrame0, zStep, 1, 1, true, true), slot: 'cabinet_front'});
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
              parts.push({buf: rawBox(px0, px1, py0, py1, zFrame0, zPlank1, 1, 1, true), slot: 'cabinet_front'});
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
    interiorSlot: InteriorMaterialSlot = 'cabinet_box',
  ): void {
    const w = x1 - x0;
    const h = y1 - y0;
    const d = z1 - z0;
    const pt = clamp(Math.min(w * 0.08, h * 0.08, 0.018), 0.01, 0.024);
    const sep = 0.0005;
    if (w <= pt * 2 + 0.02 || h <= pt * 2 + 0.02 || d <= pt + 0.02) {
      parts.push({buf: rawBox(x0, x1, y0, y1, z0, z1, 1, 1, true), slot: 'cabinet_box'});
      return;
    }
    const lined = interiorSlot !== 'cabinet_box' && pt >= 0.012;
    const wt = lined ? pt * 0.6 : pt;
    const ox0 = x0 + wt + sep;
    const ox1 = x1 - wt - sep;
    parts.push({buf: rawBox(x0, x0 + wt, y0, y1, z0, z1, 1, 1, true), slot: 'cabinet_box'});
    parts.push({buf: rawBox(x1 - wt, x1, y0, y1, z0, z1, 1, 1, true), slot: 'cabinet_box'});
    parts.push({buf: rawBox(ox0, ox1, y0, y0 + wt, z0, z1, 1, 1, true, true), slot: 'cabinet_box'});
    parts.push({buf: rawBox(ox0, ox1, y1 - wt, y1, z0, z1, 1, 1, true, true), slot: 'cabinet_box'});
    const ix0 = x0 + pt + sep;
    const ix1 = x1 - pt - sep;
    if (lined) {
      const bz = z0 + pt + sep;
      const ly0 = y0 + wt + sep;
      const ly1 = y1 - wt - sep;
      parts.push({buf: rawBox(ox0, x0 + pt, ly0, ly1, bz, z1, 1, 1, true), slot: interiorSlot});
      parts.push({buf: rawBox(x1 - pt, ox1, ly0, ly1, bz, z1, 1, 1, true), slot: interiorSlot});
      parts.push({buf: rawBox(ix0, ix1, ly0, y0 + pt, bz, z1, 1, 1, true, true), slot: interiorSlot});
      parts.push({buf: rawBox(ix0, ix1, y1 - pt, ly1, bz, z1, 1, 1, true, true), slot: interiorSlot});
      parts.push({buf: rawBox(ox0, ox1, ly0, ly1, z0, z0 + wt, 1, 1, true), slot: 'cabinet_box'});
      parts.push({buf: rawBox(ox0, ox1, ly0, ly1, z0 + wt + sep, z0 + pt, 1, 1, true), slot: interiorSlot});
    } else {
      parts.push({
        buf: rawBox(ix0, ix1, y0 + pt + sep, y1 - pt - sep, z0, z0 + pt, 1, 1, true),
        slot: interiorSlot,
      });
    }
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
            buf: rawBox(ix0, ix1, sy - shT * 0.5, sy + shT * 0.5, z0 + pt + sep, z1 - 0.008, 1, 1, true, true),
            slot: interiorSlot,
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
              buf: rawBox(dx - shT * 0.5, dx + shT * 0.5, sy0, sy1, z0 + pt + sep, z1 - 0.008, 1, 1, true),
              slot: interiorSlot,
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
              parts.push({buf: rawBox(lx - 0.018, lx + 0.018, yBase, yBody0 - sep, lz - 0.018, lz + 0.018, 1, 1, true), slot: 'cabinet_box'});
            }
          }
        }
      } else {
        const kZ1 = baseStyle === 'plinth' ? z1 - 0.01 : z1 - kickD;
        const kZ0 = type === 'island' ? z0 + (baseStyle === 'plinth' ? 0.01 : kickD) : z0;
        if (kZ1 - kZ0 > 0.02) {
          parts.push({
            buf: rawBox(x0 + 0.001, x1 - 0.001, yBase, yBody0 - sep, kZ0, kZ1, 1, 1, true, true),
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
        parts.push({buf: rawBox(x0 - epT - sep, x0 - sep, yBody0, yBody1, z0, z1 + 0.02, 1, 1, true), slot: 'cabinet_front'});
      }
      if (ep === 'right' || ep === 'both') {
        parts.push({buf: rawBox(x1 + sep, x1 + epT + sep, yBody0, yBody1, z0, z1 + 0.02, 1, 1, true), slot: 'cabinet_front'});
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
        parts.push({buf: rawBox(x0 - 0.01, x1 + 0.01, y0, y0 + cmH * 0.45, z0, z1 + cmP * 0.5, 1, 1, true, true), slot: 'cabinet_front'});
        parts.push({buf: rawBox(x0 - cmP * 0.5, x1 + cmP * 0.5, y0 + cmH * 0.45 + sep, y0 + cmH, z0, z1 + cmP, 1, 1, true, true), slot: 'cabinet_front'});
      } else if (prof === 'cove') {
        parts.push({buf: rawBeveledPanelXY(x0 - cmP * 0.4, x1 + cmP * 0.4, y0, y0 + cmH, z0, z1 + cmP, cmP * 0.35, 0.005), slot: 'cabinet_front'});
      } else {
        parts.push({buf: rawBox(x0, x1, y0, y0 + cmH, z0, z1 + 0.021, 1, 1, true, true), slot: 'cabinet_front'});
      }
    }

    // Under-cabinet light rail / LED valence
    if (opts.lightRail) {
      const lr = typeof opts.lightRail === 'object' ? opts.lightRail : {};
      const lrH = num(lr.height, 0.032, 0.015, 0.08);
      parts.push({buf: rawBox(x0, x1, yBody0 - lrH - sep, yBody0 - sep, z1 - 0.022, z1 + 0.019, 1, 1, true, true), slot: 'cabinet_front'});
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
    recessTopDepth = 0,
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
      const slotW = x1 - x0;
      const armX = skipCountertop
        ? num(slotW, 0.91, 0.45, 2.4)
        : num(opts.armWidthX, Math.max(slotW, 0.91), 0.6, 1.5);
      const armZ = num(opts.armWidthZ, armX, 0.6, 1.5);
      const cx = (x0 + x1) * 0.5;
      const lx0 = cx - armX * 0.5;
      const lx1 = cx + armX * 0.5;
      const zBack = skipCountertop ? -d * 0.5 : -armZ * 0.5;
      const zFront = zBack + armZ;
      const sideD = Math.min(d, armX * 0.68, armZ * 0.68);
      // 5-vertex CCW pentagon (back-left, back-right, right-front, front-left, left-back)
      const poly: [number, number][] = [
        [lx0, zBack],
        [lx1, zBack],
        [lx1, zBack + sideD],
        [lx0 + sideD, zFront],
        [lx0, zFront],
      ];
      if (kickH > 0.005 && opts.baseStyle !== 'none') {
        const kPoly: [number, number][] = [
          [lx0 + 0.002, zBack + 0.002],
          [lx1 - 0.002, zBack + 0.002],
          [lx1 - 0.002, zBack + sideD - 0.05],
          [lx0 + sideD - 0.05, zFront - 0.002],
          [lx0 + 0.002, zFront - 0.002],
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
          [lx0, zBack],
          [lx1, zBack],
          [lx1, zBack + sideD + oh],
          [lx0 + sideD + oh, zFront],
          [lx0, zFront],
        ];
        parts.push({buf: rawExtrudedPolyXZ(ctPoly, yBody1 + sep, yBody1 + sep + ctT), slot: 'countertop'});
        yTop = yBody1 + sep + ctT;
      }
      return {yTop, depth: skipCountertop ? d : armZ};
    }

    if (type === 'corner-l') {
      const slotW = x1 - x0;
      const armX = skipCountertop
        ? num(slotW, 0.91, 0.45, 2.4)
        : num(opts.armWidthX, Math.max(slotW, 0.91), 0.65, 1.5);
      const armZ = num(opts.armWidthZ, armX, 0.65, 1.5);
      const cx = (x0 + x1) * 0.5;
      const lx0 = cx - armX * 0.5;
      const lx1 = cx + armX * 0.5;
      const zBack = skipCountertop ? -d * 0.5 : -armZ * 0.5;
      const zFront = zBack + armZ;
      const wingD = Math.min(d, armX * 0.65, armZ * 0.65);
      const lPoly: [number, number][] = [
        [lx0, zBack],
        [lx1, zBack],
        [lx1, zBack + wingD],
        [lx0 + wingD, zBack + wingD],
        [lx0 + wingD, zFront],
        [lx0, zFront],
      ];
      if (kickH > 0.005 && opts.baseStyle !== 'none') {
        const kOff = 0.06;
        const kPoly: [number, number][] = [
          [lx0 + 0.002, zBack + 0.002],
          [lx1 - 0.002, zBack + 0.002],
          [lx1 - 0.002, zBack + wingD - kOff],
          [lx0 + wingD - kOff, zBack + wingD - kOff],
          [lx0 + wingD - kOff, zFront - 0.002],
          [lx0 + 0.002, zFront - 0.002],
        ];
        parts.push({buf: rawExtrudedPolyXZ(kPoly, yFloor, yBody0 - sep), slot: 'cabinet_box'});
      }
      parts.push({buf: rawExtrudedPolyXZ(lPoly, yBody0, yBody1), slot: 'cabinet_box'});
      const hwPos = resolveDoorHwPos(type, opts.hardwarePosition, yBody0, yFloor);
      // Inside wing A (+Z facing)
      emitFrontPanel(parts, lx0 + wingD + 0.002, lx1, yBody0, yBody1, zBack + wingD, doorStyle, stilesW, doorHw, 'left', false, hwPos, frontExtra);
      // Inside wing B (+X facing, rotated +90deg around Y)
      const wingBParts: TaggedPart[] = [];
      const wingBW = zFront - (zBack + wingD) - 0.002;
      emitFrontPanel(wingBParts, -wingBW * 0.5, wingBW * 0.5, yBody0, yBody1, 0, doorStyle, stilesW, doorHw, 'right', false, hwPos, frontExtra);
      const bCz = (zBack + wingD + 0.002 + zFront) * 0.5;
      for (const wp of wingBParts) {
        rotateBufY(wp.buf, PI * 0.5, 0, 0);
        translateBuf(wp.buf, lx0 + wingD, 0, bCz);
        parts.push(wp);
      }
      let yTop = yBody1;
      if (!skipCountertop && opts.countertop) {
        const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
        const ctT = num(ct.thickness, 0.038, 0.012, 0.12);
        const oh = num(ct.frontOverhang, 0.025, 0, 0.12);
        const ctPoly: [number, number][] = [
          [lx0, zBack],
          [lx1, zBack],
          [lx1, zBack + wingD + oh],
          [lx0 + wingD + oh, zBack + wingD + oh],
          [lx0 + wingD + oh, zFront],
          [lx0, zFront],
        ];
        parts.push({buf: rawExtrudedPolyXZ(ctPoly, yBody1 + sep, yBody1 + sep + ctT), slot: 'countertop'});
        yTop = yBody1 + sep + ctT;
      }
      return {yTop, depth: skipCountertop ? d : armZ};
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

    const isGlassRow = (f: CabinetFrontSpec): boolean =>
      (f.type === 'doors' && (f.doorStyle ?? doorStyle) === 'glass') ||
      (f.type === 'split' &&
        Boolean(f.columns?.some((c) => c.type === 'doors' && (c.doorStyle ?? doorStyle) === 'glass')));
    const hasRecessedRow = rawFronts.some(
      (f) => f.type === 'open' || f.type === 'appliance-cutout' || isGlassRow(f),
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

    // Carcass box: solid when all rows are closed; hollow open/appliance bays when present.
    // Sink-base cabinets and undermount/trough vanities recess the top core so recessed basins never intersect a solid box lid.
    const cx0 = x0 + sep;
    const cx1 = x1 - sep;
    const carcassZ1 = isInset ? z1 - 0.022 : z1;
    const topRecess = Math.max(
      recessTopDepth,
      type === 'sink-base' ? Math.min(0.24, (effBodyTop - yBody0) * 0.45) : 0,
    );
    if (!hasRecessedRow) {
      if (topRecess > 0.02 && cx1 - cx0 > 0.08 && carcassZ1 - z0 > 0.08) {
        const wallT = 0.018;
        const yRec = Math.max(yBody0 + wallT, effBodyTop - topRecess);
        parts.push({buf: rawBox(cx0, cx1, yBody0, yRec, z0, carcassZ1, 1, 1, true), slot: 'cabinet_box'});
        if (effBodyTop - yRec > sep * 2 + 0.004) {
          const uy0 = yRec + sep;
          parts.push({buf: rawBox(cx0, cx0 + wallT, uy0, effBodyTop, z0, carcassZ1, 1, 1, true), slot: 'cabinet_box'});
          parts.push({buf: rawBox(cx1 - wallT, cx1, uy0, effBodyTop, z0, carcassZ1, 1, 1, true), slot: 'cabinet_box'});
          parts.push({buf: rawBox(cx0 + wallT + sep, cx1 - wallT - sep, uy0, effBodyTop, z0, z0 + wallT, 1, 1, true), slot: 'cabinet_box'});
          parts.push({buf: rawBox(cx0 + wallT + sep, cx1 - wallT - sep, uy0, effBodyTop, carcassZ1 - wallT, carcassZ1, 1, 1, true), slot: 'cabinet_box'});
        }
      } else {
        parts.push({
          buf: rawBox(cx0, cx1, yBody0, effBodyTop, z0, carcassZ1, 1, 1, true),
          slot: 'cabinet_box',
        });
      }
    } else {
      for (let ri = 0; ri < rowBounds.length; ri++) {
        const rb = rowBounds[ri];
        const segY0 = ri === rowBounds.length - 1 ? yBody0 : rb.y0 + sep;
        const segY1 = rb.y1 - (ri === 0 ? 0 : sep);
        if (segY1 - segY0 < 0.01) continue;
        const glassBay = isGlassRow(rb.f);
        if (rb.f.type === 'open' || rb.f.type === 'appliance-cutout' || glassBay) {
          const segH = segY1 - segY0;
          const defShelves =
            rb.f.type === 'appliance-cutout'
              ? 0
              : glassBay
                ? segH >= 0.9 ? 3 : segH >= 0.45 ? 2 : 1
                : segH >= 0.9 ? 2 : segH >= 0.45 ? 1 : 0;
          const nShelves =
            rb.f.shelves !== undefined ? intNum(rb.f.shelves, defShelves, 0, 6) : defShelves;
          const nDivs = rb.f.dividers !== undefined ? intNum(rb.f.dividers, 0, 0, 4) : 0;
          emitOpenBayBox(
            parts, cx0, cx1, segY0, segY1, z0, carcassZ1, nShelves, nDivs,
            glassBay ? 'cabinet_interior' : 'cabinet_box',
          );
        } else {
          parts.push({buf: rawBox(cx0, cx1, segY0, segY1, z0, carcassZ1, 1, 1, true), slot: 'cabinet_box'});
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
    const profile = ct.edgeProfile ?? 'square';
    const isBevel = profile === 'beveled' || (profile as string) === 'bevel';
    const wf = ct.waterfall ?? 'none';
    const miterDrop = profile === 'mitered-apron' ? Math.max(0.035, thick * 1.05) : 0;
    // Mitered-apron build-up sits cleanly on top of `yBase` so it never drops
    // down over the top drawer front or edge pull.
    const cy0 = miterDrop > 0 ? yBase + sep + miterDrop + sep : yBase + sep;
    const cy1 = cy0 + thick;
    const cutouts = Array.isArray(ct.cutouts) ? ct.cutouts : [];
    parts.push({
      buf: rawCountertopSlab(cx0, cx1, cy0, cy1, cz0, cz1, cutouts),
      slot: 'countertop',
    });

    // Edge profiles along front edge (`cz1`)
    if (profile === 'bullnose' || profile === 'half-bullnose') {
      const r = thick * (profile === 'bullnose' ? 0.48 : 0.42);
      const cy = profile === 'bullnose' ? (cy0 + cy1) * 0.5 : cy1 - r;
      parts.push({buf: rawCylinder(cx0, cy, cz1 + sep, r, r, cx1 - cx0, 12, 'x'), slot: 'countertop'});
    } else if (isBevel || profile === 'eased') {
      const bev = isBevel ? Math.min(0.016, thick * 0.44) : Math.min(0.005, thick * 0.16);
      const bz0 = cz1 + sep;
      const bz1 = bz0 + bev;
      const yMid = cy1 - bev;
      const wSpan = cx1 - cx0;
      const b = newBuf();
      // 4-sided 45° top-chamfered prism extruded along X (watertight 2-manifold)
      pushQuad(b, cx0, cy0, bz0, cx1, cy0, bz0, cx1, cy0, bz1, cx0, cy0, bz1, 0, 0, wSpan, 0, wSpan, bev, 0, bev, 0, -1, 0);
      pushQuad(b, cx0, cy0, bz1, cx1, cy0, bz1, cx1, yMid, bz1, cx0, yMid, bz1, 0, 0, wSpan, 0, wSpan, yMid - cy0, 0, yMid - cy0, 0, 0, 1);
      const bLen = Math.hypot(bev, bev);
      pushQuad(b, cx0, yMid, bz1, cx1, yMid, bz1, cx1, cy1, bz0, cx0, cy1, bz0, 0, 0, wSpan, 0, wSpan, bLen, 0, bLen);
      pushQuad(b, cx1, cy0, bz0, cx0, cy0, bz0, cx0, cy1, bz0, cx1, cy1, bz0, 0, 0, wSpan, 0, wSpan, thick, 0, thick, 0, 0, -1);
      pushQuad(b, cx1, cy0, bz1, cx1, cy0, bz0, cx1, cy1, bz0, cx1, yMid, bz1, 0, 0, bev, 0, bev, thick, 0, yMid - cy0, 1, 0, 0);
      pushQuad(b, cx0, cy0, bz0, cx0, cy0, bz1, cx0, yMid, bz1, cx0, cy1, bz0, 0, 0, bev, 0, bev, yMid - cy0, 0, thick, -1, 0, 0);
      parts.push({buf: b, slot: 'countertop'});
    } else if (profile === 'ogee') {
      const h2 = thick * 0.5;
      parts.push({buf: rawBox(cx0, cx1, cy0, cy0 + h2, cz1 + sep, cz1 + sep + 0.014), slot: 'countertop'});
      parts.push({buf: rawBeveledPanelXY(cx0, cx1, cy0 + h2 + sep, cy1, cz1 + sep, cz1 + sep + 0.009, 0.001, 0.004), slot: 'countertop'});
    } else if (profile === 'mitered-apron') {
      const apT = 0.022;
      const apY0 = yBase + sep;
      const apY1 = cy0 - sep;
      const fX0 = wf === 'left' || wf === 'both' ? cx0 + thick + sep : cx0;
      const fX1 = wf === 'right' || wf === 'both' ? cx1 - thick - sep : cx1;
      if (fX1 - fX0 > 0.02) {
        parts.push({buf: rawBox(fX0, fX1, apY0, apY1, cz1 - apT, cz1, 1, 1, true), slot: 'countertop'});
      }
      if (wf !== 'left' && wf !== 'both') {
        parts.push({buf: rawBox(cx0, cx0 + apT, apY0, apY1, cz0, cz1 - apT - sep, 1, 1, true), slot: 'countertop'});
      }
      if (wf !== 'right' && wf !== 'both') {
        parts.push({buf: rawBox(cx1 - apT, cx1, apY0, apY1, cz0, cz1 - apT - sep, 1, 1, true), slot: 'countertop'});
      }
    }

    // Mitered floor-reaching waterfall side slabs
    if (wf !== 'none') {
      const wfH = num(ct.waterfallHeight, yBase, 0.1, 1.4);
      const wfY0 = Math.max(0, yBase - wfH);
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

  /** Emits a watertight faucet handle at `(hx, hy, hz)` along `'y'` (deck) or `'z'` (wall). */
  function emitFaucetHandle(
    parts: TaggedPart[],
    hx: number,
    hy: number,
    hz: number,
    handleStyle: FaucetHandleStyle,
    sideSign: number,
    axis: 'y' | 'z',
    segs: number,
  ): void {
    const sep = 0.0008;
    if (axis === 'z') {
      parts.push({buf: rawCylinder(hx, hy, hz, 0.015, 0.014, 0.036, segs, 'z'), slot: 'metal'});
      const zTip = hz + 0.036 + sep;
      if (handleStyle === 'cross') {
        parts.push({buf: rawCylinder(hx - 0.032, hy, zTip + 0.008, 0.006, 0.006, 0.064, 8, 'x'), slot: 'metal'});
        parts.push({buf: rawCylinder(hx, hy - 0.032, zTip + 0.022, 0.006, 0.006, 0.064, 8, 'y'), slot: 'metal'});
      } else if (handleStyle === 'knob') {
        parts.push({buf: rawCylinder(hx, hy, zTip, 0.018, 0.017, 0.022, segs, 'z'), slot: 'metal'});
      } else if (handleStyle === 'pin-lever') {
        parts.push({buf: rawCylinder(hx, hy, zTip, 0.012, 0.011, 0.014, segs, 'z'), slot: 'metal'});
        parts.push({buf: rawCylinder(hx, hy + 0.011, zTip + 0.007, 0.0045, 0.0035, 0.055, 8, 'y'), slot: 'metal'});
      } else {
        parts.push({buf: rawBox(hx - 0.007, hx + 0.007, hy - 0.006, hy + 0.052, zTip, zTip + 0.013), slot: 'metal'});
      }
      return;
    }
    // Deck-mounted handle stem (+Y)
    parts.push({buf: rawCylinder(hx, hy, hz, 0.020, 0.015, 0.044, segs, 'y'), slot: 'metal'});
    const yTip = hy + 0.044 + sep;
    if (handleStyle === 'cross') {
      parts.push({buf: rawCylinder(hx, yTip, hz, 0.012, 0.010, 0.016, segs, 'y'), slot: 'metal'});
      parts.push({buf: rawCylinder(hx - 0.034, yTip + 0.008, hz, 0.0055, 0.0055, 0.068, 8, 'x'), slot: 'metal'});
      parts.push({buf: rawCylinder(hx, yTip + 0.008, hz - 0.034, 0.0055, 0.0055, 0.068, 8, 'z'), slot: 'metal'});
    } else if (handleStyle === 'knob') {
      parts.push({buf: rawCylinder(hx, yTip, hz, 0.020, 0.019, 0.026, segs, 'y'), slot: 'metal'});
    } else if (handleStyle === 'pin-lever') {
      parts.push({buf: rawCylinder(hx, yTip, hz, 0.014, 0.012, 0.016, segs, 'y'), slot: 'metal'});
      const px0 = sideSign < 0 ? hx - 0.058 : hx + 0.014;
      parts.push({buf: rawCylinder(px0, yTip + 0.008, hz, 0.0045, 0.004, 0.044, 8, 'x'), slot: 'metal'});
    } else {
      const lx0 = sideSign < 0 ? hx - 0.052 : hx - 0.008;
      const lx1 = sideSign < 0 ? hx + 0.008 : hx + 0.052;
      parts.push({buf: rawBox(lx0, lx1, yTip, yTip + 0.012, hz - 0.008, hz + 0.008), slot: 'metal'});
    }
  }

  /** Emits a watertight faucet across kitchen, bath & tub styles at `(fx, fy, fz)` facing `+Z`. */
  function emitFaucetParts(
    parts: TaggedPart[],
    fx: number,
    fy: number,
    fz: number,
    opts: FaucetOptions,
  ): void {
    const inferredCat: FaucetCategory =
      opts.style === 'floor-tub-filler'
        ? 'tub'
        : opts.style === 'low-arc' || opts.style === 'vessel-tall'
          ? 'bathroom'
          : 'kitchen';
    const category: FaucetCategory = opts.category ?? inferredCat;
    const style: FaucetStyle =
      opts.style ?? (category === 'bathroom' ? 'low-arc' : 'gooseneck');
    const spoutProfile = (opts.spoutProfile ?? 'round') as FaucetSpoutProfile;
    const handleStyle = (opts.handleStyle ?? 'lever') as FaucetHandleStyle;
    const handlePos = opts.handlePosition ?? 'right';
    const sprayHead = opts.sprayHead ?? 'none';
    const handles = intNum(opts.handles, category === 'tub' && style !== 'floor-tub-filler' ? 2 : 1, 1, 2);
    const defH =
      style === 'floor-tub-filler'
        ? 0.96
        : style === 'commercial-spring'
          ? 0.48
          : style === 'gooseneck'
            ? category === 'tub'
              ? 0.22
              : category === 'bathroom'
                ? 0.24
                : 0.36
            : style === 'vessel-tall'
              ? 0.30
              : style === 'wall-mount'
                ? 0.14
                : 0.16;
    const defReach =
      style === 'floor-tub-filler'
        ? 0.26
        : style === 'commercial-spring' || (style === 'gooseneck' && category !== 'bathroom')
          ? category === 'tub'
            ? 0.21
            : 0.22
          : 0.16;
    const h = num(opts.height, defH, 0.06, 1.35);
    const reach = num(opts.reach, defReach, 0.08, 0.65);
    const baseR = num(opts.baseRadius, style === 'floor-tub-filler' ? 0.055 : 0.024, 0.012, 0.09);
    const segs = intNum(opts.segments, 16, 8, 32);
    const defSpoutR = clamp(baseR * (category === 'tub' && style !== 'floor-tub-filler' ? 0.62 : 0.46), 0.007, 0.022);
    const tubeR = num(opts.spoutRadius, defSpoutR, 0.005, 0.024);

    const emitSpout = (pts: [number, number, number][], r = tubeR) => {
      if (spoutProfile === 'square') {
        parts.push({buf: rawRectTube(pts, r, r), slot: 'metal'});
      } else if (spoutProfile === 'flat-waterfall') {
        parts.push({buf: rawRectTube(pts, r * 2.1, r * 0.38), slot: 'metal'});
      } else {
        parts.push({buf: rawTube(pts, r, segs), slot: 'metal'});
      }
    };

    // --- 1. Wall-mount faucet (single-plate, rosettes, or concealed) ---
    if (style === 'wall-mount') {
      const spread = num(opts.spread, 0.16, 0.09, 0.30);
      const esc = opts.escutcheon ?? (handles === 2 ? 'rosettes' : 'single-plate');
      if (esc === 'single-plate') {
        const plateW = handles === 2 ? spread + 0.09 : 0.085;
        parts.push({
          buf: rawBox(fx - plateW * 0.5, fx + plateW * 0.5, fy - 0.032, fy + 0.032, fz, fz + 0.012),
          slot: 'metal',
        });
      } else if (esc === 'rosettes') {
        parts.push({buf: rawCylinder(fx, fy, fz, 0.028, 0.026, 0.010, segs, 'z'), slot: 'metal'});
        if (handles === 2) {
          for (const sx of [-spread * 0.5, spread * 0.5]) {
            parts.push({buf: rawCylinder(fx + sx, fy, fz, 0.026, 0.024, 0.010, segs, 'z'), slot: 'metal'});
          }
        }
      }
      const zSpout0 = fz + (esc === 'none' ? 0.001 : 0.013);
      const spoutPts: [number, number, number][] =
        spoutProfile === 'flat-waterfall'
          ? [[fx, fy, zSpout0], [fx, fy - 0.008, zSpout0 + reach]]
          : [
              [fx, fy, zSpout0],
              [fx, fy, zSpout0 + reach * 0.72],
              [fx, fy - 0.012, zSpout0 + reach * 0.92],
              [fx, fy - 0.045, zSpout0 + reach],
            ];
      emitSpout(spoutPts);
      if (handles === 2) {
        for (const sx of [-spread * 0.5, spread * 0.5]) {
          emitFaucetHandle(parts, fx + sx, fy, zSpout0, handleStyle, sx < 0 ? -1 : 1, 'z', segs);
        }
      } else {
        const hx = handlePos === 'left' ? fx - 0.075 : handlePos === 'top' ? fx : fx + 0.075;
        const hy = handlePos === 'top' ? fy + 0.055 : fy;
        if (esc === 'rosettes') {
          parts.push({buf: rawCylinder(hx, hy, fz, 0.024, 0.022, 0.010, segs, 'z'), slot: 'metal'});
        }
        emitFaucetHandle(parts, hx, hy, zSpout0, handleStyle, handlePos === 'left' ? -1 : 1, 'z', segs);
      }
      return;
    }

    // --- 2. Freestanding floor-mounted tub filler ---
    if (style === 'floor-tub-filler') {
      const colR = clamp(baseR * 0.42, 0.018, 0.032);
      parts.push({buf: rawCylinder(fx, fy, fz, baseR * 1.45, baseR * 1.1, 0.022, segs, 'y'), slot: 'metal'});
      parts.push({buf: rawCylinder(fx, fy + 0.023, fz, colR, colR * 0.92, h - 0.14, segs, 'y'), slot: 'metal'});
      const topY = fy + h - 0.115;
      const rArc = reach * 0.46;
      const pts: [number, number, number][] = [[fx, topY, fz]];
      for (let i = 1; i <= 10; i++) {
        const a = PI - (i / 10) * PI;
        pts.push([fx, topY + Math.sin(a) * rArc, fz + rArc + Math.cos(a) * rArc]);
      }
      pts.push([fx, topY - 0.04, fz + reach]);
      emitSpout(pts, clamp(colR * 0.65, 0.011, 0.02));
      emitFaucetHandle(parts, fx + colR + 0.008, topY - 0.09, fz, handleStyle, 1, 'z', 10);
      if (opts.handShower !== false) {
        const wx = fx - colR - 0.042;
        parts.push({buf: rawCylinder(fx - colR - 0.035, topY - 0.07, fz, 0.008, 0.008, 0.036, 10, 'x'), slot: 'metal'});
        parts.push({buf: rawCylinder(wx, topY - 0.18, fz, 0.011, 0.014, 0.21, 12, 'y'), slot: 'metal'});
        const midX = (wx + (fx - colR - 0.008)) * 0.5;
        parts.push({
          buf: rawTube(
            [
              [wx, topY - 0.185, fz],
              [wx - 0.015, topY - 0.36, fz - 0.01],
              [midX - 0.015, topY - 0.44, fz - 0.015],
              [midX + 0.015, topY - 0.44, fz - 0.015],
              [fx - colR - 0.008, topY - 0.36, fz - 0.01],
            ],
            0.006,
            8,
          ),
          slot: 'metal',
        });
      }
      return;
    }

    // --- 3. Deck-mounted kitchen, bath & Roman tub faucets ---
    const spread = num(opts.spread, category === 'tub' ? 0.24 : 0.203, 0.08, 0.36);
    const esc = opts.escutcheon ?? 'none';
    if (esc === 'single-plate') {
      const plateW = handles === 2 ? spread + 0.06 : 0.18;
      parts.push({
        buf: rawBox(fx - plateW * 0.5, fx + plateW * 0.5, fy, fy + 0.010, fz - 0.028, fz + 0.028),
        slot: 'metal',
      });
    }
    const yDeck = esc === 'single-plate' ? fy + 0.011 : fy;
    parts.push({buf: rawCylinder(fx, yDeck, fz, baseR, baseR * 0.86, 0.018, segs, 'y'), slot: 'metal'});

    if (style === 'commercial-spring') {
      const stemH = Math.max(0.14, h - reach * 0.52);
      const rArc = reach * 0.5;
      const pts: [number, number, number][] = [[fx, yDeck + 0.019, fz], [fx, yDeck + stemH, fz]];
      for (let i = 1; i <= 10; i++) {
        const a = PI - (i / 10) * PI;
        pts.push([fx, yDeck + stemH + Math.sin(a) * rArc, fz + rArc + Math.cos(a) * rArc]);
      }
      pts.push([fx, yDeck + stemH - 0.075, fz + reach]);
      emitSpout(pts, tubeR * 0.85);
      for (let ci = 0; ci < 9; ci++) {
        const cy = yDeck + 0.06 + ci * ((stemH - 0.06) / 9);
        parts.push({buf: rawCylinder(fx, cy, fz, tubeR * 1.55, tubeR * 1.55, 0.0045, 14, 'y'), slot: 'metal'});
      }
      parts.push({buf: rawCylinder(fx, yDeck + stemH * 0.58, fz + 0.015, 0.006, 0.006, reach - 0.02, 8, 'z'), slot: 'metal'});
      parts.push({buf: rawCylinder(fx, yDeck + stemH - 0.115, fz + reach, tubeR * 1.65, tubeR * 1.25, 0.042, segs, 'y'), slot: 'metal'});
    } else if (style === 'gooseneck') {
      const stemH = Math.max(0.06, h - reach * 0.5);
      const rArc = reach * 0.5;
      const pts: [number, number, number][] = [[fx, yDeck + 0.019, fz], [fx, yDeck + stemH, fz]];
      for (let i = 1; i <= 10; i++) {
        const a = PI - (i / 10) * PI;
        pts.push([fx, yDeck + stemH + Math.sin(a) * rArc, fz + rArc + Math.cos(a) * rArc]);
      }
      const isPullDown = sprayHead === 'pull-down';
      const dropLen = isPullDown ? 0.065 : 0.035;
      pts.push([fx, yDeck + stemH - dropLen, fz + reach]);
      emitSpout(pts, tubeR);
      if (isPullDown) {
        parts.push({
          buf: rawCylinder(fx, yDeck + stemH - dropLen - 0.042, fz + reach, tubeR * 1.55, tubeR * 1.15, 0.040, segs, 'y'),
          slot: 'metal',
        });
      }
    } else if (style === 'vessel-tall') {
      const colH = Math.max(0.16, h - 0.04);
      parts.push({buf: rawCylinder(fx, yDeck + 0.019, fz, baseR * 0.78, baseR * 0.72, colH, segs, 'y'), slot: 'metal'});
      emitSpout(
        [
          [fx, yDeck + colH - 0.01, fz + baseR * 0.6],
          [fx, yDeck + colH - 0.015, fz + reach * 0.65],
          [fx, yDeck + colH - 0.032, fz + reach],
        ],
        tubeR * 0.95,
      );
    } else {
      // Low-arc bathroom / deck spout
      const pts: [number, number, number][] =
        spoutProfile === 'flat-waterfall'
          ? [
              [fx, yDeck + 0.019, fz],
              [fx, yDeck + h * 0.85, fz + reach * 0.15],
              [fx, yDeck + h * 0.78, fz + reach],
            ]
          : [
              [fx, yDeck + 0.019, fz],
              [fx, yDeck + h * 0.65, fz + reach * 0.15],
              [fx, yDeck + h, fz + reach * 0.65],
              [fx, yDeck + h * 0.82, fz + reach],
            ];
      emitSpout(pts);
    }

    // Handle(s) — honor handleStyle for both 1-handle and 2-handle configurations
    if (handles === 1) {
      if (handlePos === 'top' || style === 'vessel-tall') {
        const topY = style === 'vessel-tall' ? yDeck + Math.max(0.16, h - 0.04) + 0.022 : yDeck + 0.045;
        if (handleStyle === 'knob') {
          parts.push({buf: rawCylinder(fx, topY, fz, 0.020, 0.018, 0.024, segs, 'y'), slot: 'metal'});
        } else if (handleStyle === 'cross') {
          parts.push({buf: rawCylinder(fx, topY, fz, 0.012, 0.010, 0.016, segs, 'y'), slot: 'metal'});
          parts.push({buf: rawCylinder(fx - 0.032, topY + 0.008, fz, 0.0055, 0.0055, 0.064, 8, 'x'), slot: 'metal'});
          parts.push({buf: rawCylinder(fx, topY + 0.008, fz - 0.032, 0.0055, 0.0055, 0.064, 8, 'z'), slot: 'metal'});
        } else if (handleStyle === 'pin-lever') {
          parts.push({buf: rawCylinder(fx, topY, fz, 0.014, 0.012, 0.014, segs, 'y'), slot: 'metal'});
          parts.push({buf: rawCylinder(fx, topY + 0.007, fz + 0.010, 0.0045, 0.004, 0.052, 8, 'z'), slot: 'metal'});
        } else {
          parts.push({buf: rawBox(fx - 0.010, fx + 0.010, topY, topY + 0.012, fz - 0.012, fz + 0.065), slot: 'metal'});
        }
      } else {
        const sign = handlePos === 'left' ? -1 : 1;
        const startX = sign > 0 ? fx + baseR * 0.7 : fx - baseR * 0.7 - 0.028;
        parts.push({buf: rawCylinder(startX, yDeck + 0.055, fz, 0.008, 0.008, 0.028, 10, 'x'), slot: 'metal'});
        const tipX = fx + sign * (baseR + 0.026);
        if (handleStyle === 'knob') {
          parts.push({buf: rawCylinder(tipX - sign * 0.008, yDeck + 0.055, fz, 0.018, 0.017, 0.022, segs, 'x'), slot: 'metal'});
        } else if (handleStyle === 'cross') {
          parts.push({buf: rawCylinder(tipX, yDeck + 0.023, fz, 0.0055, 0.0055, 0.064, 8, 'y'), slot: 'metal'});
          parts.push({buf: rawCylinder(tipX, yDeck + 0.055, fz - 0.032, 0.0055, 0.0055, 0.064, 8, 'z'), slot: 'metal'});
        } else if (handleStyle === 'pin-lever') {
          parts.push({buf: rawCylinder(tipX, yDeck + 0.048, fz, 0.0045, 0.0038, 0.068, 8, 'y'), slot: 'metal'});
        } else {
          parts.push({buf: rawCylinder(tipX, yDeck + 0.042, fz, 0.007, 0.006, 0.075, 10, 'y'), slot: 'metal'});
        }
      }
    } else {
      for (const sx of [-spread * 0.5, spread * 0.5]) {
        emitFaucetHandle(parts, fx + sx, yDeck, fz, handleStyle, sx < 0 ? -1 : 1, 'y', segs);
      }
    }

    // Optional deck accessories (soap dispenser, side sprayer, air gap, Roman tub hand shower)
    let accX = fx + (handles === 2 ? spread * 0.5 + 0.095 : 0.115);
    if (opts.soapDispenser) {
      parts.push({buf: rawCylinder(accX, fy, fz, 0.018, 0.015, 0.068, 12, 'y'), slot: 'metal'});
      parts.push({buf: rawTube([[accX, fy + 0.068, fz], [accX, fy + 0.072, fz + 0.075], [accX, fy + 0.058, fz + 0.082]], 0.005, 8), slot: 'metal'});
      accX += 0.085;
    }
    if (opts.sideSprayer) {
      parts.push({buf: rawCylinder(accX, fy, fz, 0.020, 0.016, 0.028, 12, 'y'), slot: 'metal'});
      parts.push({buf: rawCylinder(accX, fy + 0.029, fz, 0.014, 0.020, 0.095, 12, 'y'), slot: 'metal'});
      accX += 0.085;
    }
    if (opts.airGap) {
      parts.push({buf: rawCylinder(fx - (handles === 2 ? spread * 0.5 + 0.095 : 0.115), fy, fz, 0.020, 0.019, 0.055, 12, 'y'), slot: 'metal'});
    }
    if (opts.handShower) {
      const hsX = fx + (handles === 2 ? spread * 0.5 + 0.11 : 0.13);
      parts.push({buf: rawCylinder(hsX, fy, fz, 0.024, 0.020, 0.032, 12, 'y'), slot: 'metal'});
      parts.push({buf: rawCylinder(hsX, fy + 0.033, fz, 0.014, 0.018, 0.18, 12, 'y'), slot: 'metal'});
    }
  }

  /** Emits a watertight exposed bottle P-trap & wall tailpipe beneath wall-hung / console sinks. */
  function emitExposedTrap(
    parts: TaggedPart[],
    tx: number,
    yDrainBottom: number,
    tz: number,
    zWall: number,
    segs: number,
  ): void {
    const drop = 0.14;
    const trapY = yDrainBottom - drop;
    parts.push({buf: rawCylinder(tx, trapY + 0.02, tz, 0.016, 0.016, drop - 0.022, segs, 'y'), slot: 'metal'});
    // Cylindrical modern bottle trap body
    parts.push({buf: rawCylinder(tx, trapY - 0.045, tz, 0.028, 0.028, 0.072, segs, 'y'), slot: 'metal'});
    // Horizontal waste pipe back to wall flange
    const pipeLen = Math.max(0.06, tz - zWall - 0.012);
    parts.push({buf: rawCylinder(tx, trapY, zWall + 0.012, 0.015, 0.015, pipeLen - 0.026, segs, 'z'), slot: 'metal'});
    parts.push({buf: rawCylinder(tx, trapY, zWall, 0.030, 0.028, 0.011, segs, 'z'), slot: 'metal'});
  }

  /** Emits a watertight sink basin across 6 orthogonal mounts + drainboard/workstation/console features. */
  function emitSinkParts(
    parts: TaggedPart[],
    sx: number,
    yRef: number,
    sz: number,
    opts: SinkOptions,
  ): {yTop: number; yBot: number; faucetCenter: [number, number, number]; drainCenter: [number, number, number]} {
    const style: SinkStyle = opts.style ?? 'undermount';
    const hasConsoleLegs = style === 'wall-hung' && Boolean(opts.consoleLegs);
    const hasDrainboard = opts.drainboard === 'left' || opts.drainboard === 'right';
    const isWorkstation = Boolean(opts.workstation || opts.cuttingBoard || opts.dryingRack);
    const isBathStyle = style === 'pedestal' || style === 'wall-hung' || style === 'vessel';
    const category: SinkCategory =
      opts.category ?? (isBathStyle ? 'bathroom' : 'kitchen');
    const shape = (opts.shape ?? (style === 'vessel' ? 'oval' : 'rect')) as SinkShape;
    const bowls = intNum(opts.bowls, 1, 1, 2);
    const bowlSplit = num(opts.bowlSplit, 0.5, 0.25, 0.75);
    const dividerLow = opts.dividerHeight === 'low';
    const defW =
      shape === 'trough'
        ? 1.10
        : style === 'vessel'
          ? 0.42
          : hasConsoleLegs
            ? 0.76
            : style === 'pedestal' || style === 'wall-hung'
              ? 0.56
              : hasDrainboard
                ? 0.96
                : category === 'bathroom'
                  ? 0.52
                  : category === 'utility'
                    ? 0.61
                    : bowls === 2
                      ? 0.84
                      : 0.74;
    const defD =
      shape === 'round'
        ? defW
        : style === 'vessel'
          ? 0.42
          : category === 'bathroom'
            ? 0.42
            : category === 'utility'
              ? 0.54
              : 0.46;
    const defH =
      style === 'vessel'
        ? 0.14
        : category === 'bathroom'
          ? 0.16
          : category === 'utility'
            ? 0.30
            : 0.22;
    let w = num(opts.width, defW, 0.22, 1.8);
    let d = num(opts.depth, defD, 0.22, 0.85);
    if (shape === 'round') {
      const dia = Math.min(w, d);
      w = dia;
      d = dia;
    }
    const h = num(opts.height, defH, 0.08, 0.45);
    const rimW = num(opts.rimWidth, style === 'drop-in' ? 0.032 : 0.022, 0.01, 0.065);
    const wallT = num(opts.wallThickness, 0.016, 0.008, 0.04);
    const segs = intNum(opts.segments, 24, 12, MAX_SEGS);
    const pedH = num(opts.pedestalHeight, 0.84, 0.65, 1.0);
    const sep = 0.0005;

    const isStanding = style === 'pedestal' || hasConsoleLegs;
    const yTop = isStanding ? pedH : style === 'vessel' ? yRef + h : yRef;
    const yBot = yTop - h;
    const yFloor = yBot + Math.max(0.015, wallT);

    // Reserve drainboard area when `drainboard: 'left' | 'right'` is set
    const dbSide = opts.drainboard === 'left' ? -1 : 1;
    const dbW = hasDrainboard ? clamp(w * 0.36, 0.24, 0.48) : 0;
    const basinTotalW = Math.max(0.24, w - dbW);
    const basinCenterX = hasDrainboard ? sx - dbSide * (dbW * 0.5) : sx;

    // Optional rear faucet deck ledge (auto-enabled on pedestal & wall-hung)
    const wantDeck = opts.faucetDeck ?? (style === 'pedestal' || style === 'wall-hung');
    const deckD = wantDeck ? 0.085 : 0;
    const basinD = Math.max(0.20, d - deckD);
    const basinCz = sz + deckD * 0.5;
    const rx = basinTotalW * 0.5;
    const rz = basinD * 0.5;
    const defCr =
      shape === 'oval' || shape === 'round'
        ? 0
        : category === 'kitchen'
          ? Math.min(0.016, rx * 0.2, rz * 0.2)
          : Math.min(0.032, rx * 0.25, rz * 0.25);
    const crOuter = opts.cornerRadius !== undefined ? num(opts.cornerRadius, defCr, 0.004, Math.min(rx, rz) * 0.9) : defCr;
    const crInner = Math.max(0.004, crOuter - wallT * 0.8);

    const makeLoopForShape = (
      cx: number,
      cz: number,
      lrx: number,
      lrz: number,
      cr: number,
    ): [number, number][] => {
      if (shape === 'd-shape') return makeDShapeLoop(cx, cz, lrx, lrz, segs);
      if (shape === 'oval' || shape === 'round') return makePlanLoop(cx, cz, lrx, lrz, 0, segs);
      return makePlanLoop(cx, cz, lrx, lrz, cr, segs);
    };

    const drainOffset = (bx: number, brx: number): [number, number] => {
      const dp = opts.drainPosition ?? 'center';
      if (dp === 'rear') return [bx, basinCz - rz * 0.35];
      if (dp === 'rear-left') return [bx - brx * 0.32, basinCz - rz * 0.32];
      if (dp === 'rear-right') return [bx + brx * 0.32, basinCz - rz * 0.32];
      return [bx, basinCz];
    };

    let primaryDrain: [number, number, number] = [basinCenterX, yFloor, basinCz];

    if (bowls === 1 || shape === 'trough') {
      const taper = style === 'vessel' ? 0.72 : shape === 'oval' || shape === 'round' ? 0.90 : 0.97;
      const oBot = makeLoopForShape(basinCenterX, basinCz, rx * taper, rz * taper, crOuter * taper);
      const oTop = makeLoopForShape(basinCenterX, basinCz, rx, rz, crOuter);
      const irx = Math.max(0.05, rx - rimW);
      const irz = Math.max(0.05, rz - rimW);
      const iTop = makeLoopForShape(basinCenterX, basinCz, irx, irz, crInner);
      const iBot = makeLoopForShape(basinCenterX, basinCz, irx * (shape === 'oval' || shape === 'round' ? 0.78 : 0.94), irz * (shape === 'oval' || shape === 'round' ? 0.78 : 0.94), crInner * 0.85);
      parts.push({buf: rawHollowBasin(oBot, oTop, iTop, iBot, yBot, yFloor, yTop, basinCenterX, basinCz), slot: 'ceramic'});

      if (shape === 'trough') {
        // Sleek linear trough drain slot bar
        parts.push({buf: rawBox(basinCenterX - irx * 0.6, basinCenterX + irx * 0.6, yFloor + sep, yFloor + 0.005, basinCz - 0.015, basinCz + 0.015), slot: 'metal'});
      } else {
        const [dx, dz] = drainOffset(basinCenterX, irx);
        primaryDrain = [dx, yFloor, dz];
        parts.push({buf: rawCylinder(dx, yFloor + sep, dz, category === 'kitchen' ? 0.042 : 0.028, category === 'kitchen' ? 0.042 : 0.028, 0.005, 16, 'y'), slot: 'metal'});
      }
      // Workstation inner accessory step ledge + optional sliding cutting board & drying rack
      if (isWorkstation && irx > 0.14 && irz > 0.12) {
        const ledgeY = yTop - 0.026;
        parts.push({buf: rawBox(basinCenterX - irx + 0.002, basinCenterX + irx - 0.002, ledgeY, ledgeY + 0.010, basinCz - irz + 0.001, basinCz - irz + 0.014), slot: 'ceramic'});
        parts.push({buf: rawBox(basinCenterX - irx + 0.002, basinCenterX + irx - 0.002, ledgeY, ledgeY + 0.010, basinCz + irz - 0.014, basinCz + irz - 0.001), slot: 'ceramic'});
        if (opts.cuttingBoard !== false) {
          const cbW = Math.min(0.28, irx * 0.72);
          parts.push({buf: rawBox(basinCenterX - irx + 0.01, basinCenterX - irx + 0.01 + cbW, ledgeY + 0.011, ledgeY + 0.029, basinCz - irz + 0.005, basinCz + irz - 0.005), slot: 'wood'});
        }
        if (opts.dryingRack) {
          const rackX0 = basinCenterX + irx - Math.min(0.22, irx * 0.58) - 0.01;
          const rackX1 = basinCenterX + irx - 0.01;
          const nBars = 6;
          for (let bi = 0; bi < nBars; bi++) {
            const bx = rackX0 + ((rackX1 - rackX0) * (bi + 0.5)) / nBars;
            parts.push({buf: rawCylinder(bx, ledgeY + 0.016, basinCz - irz + 0.008, 0.004, 0.004, (irz - 0.008) * 2, 8, 'z'), slot: 'metal'});
          }
        }
      }
    } else {
      // Double bowl sink (supports 50/50, 60/40, 70/30 split + full or low center divider)
      const gapMid = 0.012;
      const availW = basinTotalW - gapMid;
      const wL = availW * bowlSplit;
      const wR = availW * (1 - bowlSplit);
      const xL = basinCenterX - basinTotalW * 0.5 + wL * 0.5;
      const xR = basinCenterX + basinTotalW * 0.5 - wR * 0.5;
      const yDivTop = dividerLow ? yTop - h * 0.36 : yTop;
      for (const [bx, bw] of [
        [xL, wL],
        [xR, wR],
      ] as [number, number][]) {
        const brx = bw * 0.5;
        const irx = Math.max(0.04, brx - rimW);
        const irz = Math.max(0.04, rz - rimW);
        const crB = shape === 'oval' || shape === 'round' ? 0 : Math.min(crOuter, brx * 0.25);
        const crBI = Math.max(0.004, crB - wallT * 0.7);
        const oBot = makeLoopForShape(bx, basinCz, brx * (shape === 'oval' ? 0.9 : 0.97), rz * (shape === 'oval' ? 0.9 : 0.97), crB);
        const oTop = makeLoopForShape(bx, basinCz, brx, rz, crB);
        const iTop = makeLoopForShape(bx, basinCz, irx, irz, crBI);
        const iBot = makeLoopForShape(bx, basinCz, irx * (shape === 'oval' ? 0.8 : 0.94), irz * (shape === 'oval' ? 0.8 : 0.94), crBI * 0.85);
        parts.push({buf: rawHollowBasin(oBot, oTop, iTop, iBot, yBot, yFloor, yTop, bx, basinCz), slot: 'ceramic'});
        const [dx, dz] = drainOffset(bx, irx);
        parts.push({buf: rawCylinder(dx, yFloor + sep, dz, category === 'kitchen' ? 0.040 : 0.026, category === 'kitchen' ? 0.040 : 0.026, 0.005, 16, 'y'), slot: 'metal'});
      }
      // Subtle center saddle bridge cap at divider height
      const divX = basinCenterX - basinTotalW * 0.5 + wL + gapMid * 0.5;
      parts.push({
        buf: rawBox(divX - gapMid * 0.42, divX + gapMid * 0.42, yBot, yDivTop, basinCz - rz + 0.015, basinCz + rz - 0.015),
        slot: 'ceramic',
      });
      primaryDrain = [xL, yFloor, basinCz];
    }

    // Optional overflow escutcheon ring on inner rear wall
    if (opts.overflow) {
      parts.push({buf: rawCylinder(basinCenterX, yTop - 0.045, basinCz - rz + rimW + 0.002, 0.011, 0.011, 0.004, 12, 'z'), slot: 'metal'});
    }

    // Rear faucet deck + punched mounting hole rings
    const zBackEdge = sz - d * 0.5;
    if (wantDeck) {
      parts.push({
        buf: rawBox(sx - w * 0.5, sx + w * 0.5, yTop - 0.036, yTop, zBackEdge, basinCz - rz - sep),
        slot: 'ceramic',
      });
      const nHoles = opts.faucetHoles ?? (category === 'bathroom' ? 1 : 3);
      const holeZ = zBackEdge + deckD * 0.5;
      const holeXs =
        nHoles === 1
          ? [sx]
          : nHoles === 3
            ? [sx - 0.10, sx, sx + 0.10]
            : nHoles === 4
              ? [sx - 0.15, sx - 0.05, sx + 0.05, sx + 0.15]
              : [];
      for (const hx of holeXs) {
        if (Math.abs(hx - sx) < w * 0.44) {
          parts.push({buf: rawCylinder(hx, yTop + sep, holeZ, 0.014, 0.014, 0.003, 12, 'y'), slot: 'metal'});
        }
      }
    }

    // Style-specific architectural details
    if (style === 'drop-in') {
      const lipW = rx + 0.018;
      const lipD = rz + 0.018;
      const oL = makeLoopForShape(basinCenterX, basinCz, lipW, lipD, crOuter);
      const iL = makeLoopForShape(basinCenterX, basinCz, Math.max(0.05, rx - rimW), Math.max(0.05, rz - rimW), crInner);
      parts.push({buf: rawHollowBasin(oL, oL, iL, iL, yTop + sep, yTop + 0.003, yTop + 0.012, basinCenterX, basinCz), slot: 'ceramic'});
    } else if (style === 'apron-front') {
      const apronStyle = opts.apronStyle ?? 'flat';
      const ax0 = basinCenterX - rx - 0.005;
      const ax1 = basinCenterX + rx + 0.005;
      const az0 = basinCz + rz + 0.002;
      const az1 = az0 + 0.036;
      if (apronStyle === 'fluted') {
        parts.push({buf: rawBox(ax0, ax1, yBot - 0.02, yTop + 0.004, az0, az0 + 0.024), slot: 'ceramic'});
        const nFl = clamp(Math.floor((ax1 - ax0) / 0.026), 6, 32);
        const fStep = (ax1 - ax0) / nFl;
        for (let fi = 0; fi < nFl; fi++) {
          const fx0 = ax0 + fi * fStep + 0.002;
          const fx1 = ax0 + (fi + 1) * fStep - 0.002;
          parts.push({buf: rawBeveledPanelXY(fx0, fx1, yBot - 0.018, yTop + 0.002, az0 + 0.025, az1, (fx1 - fx0) * 0.25, 0.002), slot: 'ceramic'});
        }
      } else if (apronStyle === 'curved') {
        parts.push({buf: rawBeveledPanelXY(ax0, ax1, yBot - 0.02, yTop + 0.004, az0, az1 + 0.012, (ax1 - ax0) * 0.08, 0.004), slot: 'ceramic'});
      } else {
        parts.push({buf: rawBox(ax0, ax1, yBot - 0.02, yTop + 0.004, az0, az1), slot: 'ceramic'});
      }
    } else if (style === 'pedestal') {
      // Sculpted floor-standing ceramic pedestal column + flared base plinth
      const colH = Math.max(0.25, yBot - 0.055);
      parts.push({buf: rawCylinder(sx, 0, sz - 0.02, 0.135, 0.115, 0.054, segs, 'y'), slot: 'ceramic'});
      parts.push({buf: rawCylinder(sx, 0.055, sz - 0.02, 0.085, 0.105, colH, segs, 'y'), slot: 'ceramic'});
    } else if (style === 'wall-hung') {
      if (hasConsoleLegs) {
        // Minimalist tubular metal console leg stand + lower towel/shelf crossbars
        const legR = 0.013;
        const legY1 = yBot - sep;
        const lx0 = sx - w * 0.44,
          lx1 = sx + w * 0.44;
        const lzF = basinCz + rz - 0.045;
        const lzB = zBackEdge + 0.02;
        const barY = Math.max(0.20, legY1 * 0.34);
        parts.push({buf: rawCylinder(lx0, 0, lzF, legR, legR, legY1, 12, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(lx1, 0, lzF, legR, legR, legY1, 12, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(lx0 + legR + sep, barY, lzF, 0.009, 0.009, lx1 - lx0 - legR * 2 - sep * 2, 10, 'x'), slot: 'metal'});
        parts.push({buf: rawCylinder(lx0 + legR + sep, legY1 - 0.025, lzF, 0.009, 0.009, lx1 - lx0 - legR * 2 - sep * 2, 10, 'x'), slot: 'metal'});
        for (const lx of [lx0, lx1]) {
          parts.push({buf: rawCylinder(lx, barY, lzB, 0.009, 0.009, Math.max(0.05, lzF - lzB - legR - sep), 10, 'z'), slot: 'metal'});
          parts.push({buf: rawCylinder(lx, legY1 - 0.025, lzB, 0.009, 0.009, Math.max(0.05, lzF - lzB - legR - sep), 10, 'z'), slot: 'metal'});
        }
      } else {
        // Rear wall mounting apron
        parts.push({buf: rawBox(sx - w * 0.44, sx + w * 0.44, yBot - 0.02, yTop, zBackEdge, zBackEdge + 0.028), slot: 'ceramic'});
      }
      if (opts.exposedTrap !== false) {
        emitExposedTrap(parts, basinCenterX, yBot, basinCz, zBackEdge, Math.min(segs, 16));
      }
    }

    // Orthogonal drainboard wing (works with any mount)
    if (hasDrainboard && dbW > 0.1) {
      const dx0 = dbSide > 0 ? basinCenterX + rx + sep : basinCenterX - rx - dbW;
      const dx1 = dx0 + dbW;
      parts.push({buf: rawBox(dx0, dx1, yTop - 0.024, yTop, basinCz - rz, basinCz + rz), slot: 'ceramic'});
      const nRibs = 5;
      for (let ri = 0; ri < nRibs; ri++) {
        const rzPos = basinCz - rz + 0.05 + ((basinD - 0.10) * ri) / (nRibs - 1);
        parts.push({buf: rawBox(dx0 + 0.02, dx1 - 0.02, yTop + sep, yTop + 0.005, rzPos - 0.004, rzPos + 0.004), slot: 'ceramic'});
      }
    }

    const faucetZ = wantDeck ? zBackEdge + deckD * 0.5 : zBackEdge - 0.045;
    return {
      yTop,
      yBot: isStanding ? 0 : yBot,
      faucetCenter: [sx, yTop, faucetZ],
      drainCenter: primaryDrain,
    };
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
      vOpt('CabinetGeometry', opts, 'type width height depth toeKickHeight toeKickDepth mountClearance construction overlay reveal baseStyle legHeight legInset doorStyle stilesWidth recessDepth fluteWidth fluteDepth mullions fronts drawers doors hardware doorHardware drawerHardware knobShape barProfile hardwareLength hardwarePosition apronCutoutHeight blindSide blindWidth armWidthX armWidthZ endPanels crownMolding lightRail backFronts backPanelStyle interiorShelves countertop', {type: _e6, construction: _e3, overlay: _e4, baseStyle: _e7, doorStyle: _e1, hardware: _e0, doorHardware: _e0, drawerHardware: _e0, knobShape: _e5, barProfile: 'round square', hardwarePosition: _e8, blindSide: 'left right', endPanels: _e2, backPanelStyle: _e9}, this);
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
    const defaultFillerW = num(opts.fillerWidth, 0.075, 0.015, 0.4);
    const scribeL = opts.scribeLeft !== undefined ? num(opts.scribeLeft, 0, 0, 0.4) : 0;
    const scribeR = opts.scribeRight !== undefined ? num(opts.scribeRight, 0, 0, 0.4) : 0;
    const modsList: CabinetRunModuleSpec[] = [];
    if (scribeL > 1e-4) modsList.push({kind: 'filler', width: scribeL});
    for (const m of rawMods) modsList.push(m);
    if (scribeR > 1e-4) modsList.push({kind: 'filler', width: scribeR});

    const widths = modsList.map((m) => {
      const k = (m as {kind?: string})?.kind;
      if (k === 'end-panel') return num(m?.width, 0.02, 0.01, 0.12);
      if (k === 'filler') return num(m?.width, defaultFillerW, 0.015, 0.4);
      if (k === 'gap') return num(m?.width, 0.61, 0.15, 2.4);
      if (k === 'corner-l') return num(m?.width ?? (m as CabinetOptions)?.armWidthX, 0.91, 0.45, 2.4);
      if (k === 'corner-blind') return num(m?.width, 1.05, 0.60, 2.4);
      return num(m?.width, 0.60, 0.15, 2.4);
    });
    const totalW = widths.reduce((a, b) => a + b, 0);
    const startX = align === 'left' ? 0 : -totalW * 0.5;
    let curX = startX;
    let maxTop = num(opts.height, defH, 0.2, 3.0);
    let maxDepth = num(opts.depth, defD, 0.18, 1.8);
    const ctSpans: Array<{x0: number; x1: number}> = [];
    const tkSpans: Array<{x0: number; x1: number}> = [];
    const cornerWings: Array<{x0: number; x1: number; zFront: number}> = [];
    let spanStart = startX;
    let spanHasAny = false;
    let tkStart = startX;
    let tkHasAny = false;
    const useContTk =
      opts.continuousToeKick === true &&
      runType !== 'upper' &&
      runType !== 'bridge' &&
      runType !== 'floating' &&
      opts.baseStyle !== 'none' &&
      opts.baseStyle !== 'legs' &&
      opts.baseStyle !== 'tapered-legs';
    const contTkH = num(opts.toeKickHeight, 0.102, 0.02, 0.35);
    const contTkD = num(opts.toeKickDepth, 0.076, 0, maxDepth * 0.45);

    for (let i = 0; i < modsList.length; i++) {
      const m = (modsList[i] || {}) as CabinetRunModuleSpec;
      const mw = widths[i];
      const kind = (m as {kind?: string}).kind ?? 'cabinet';
      if (kind === 'gap') {
        if (tkHasAny && curX - tkStart > 0.02) tkSpans.push({x0: tkStart, x1: curX});
        tkStart = curX + mw;
        tkHasAny = false;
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
        tkHasAny = true;
        curX += mw;
        continue;
      }
      if (kind === 'end-panel') {
        if (tkHasAny && curX - tkStart > 0.02) tkSpans.push({x0: tkStart, x1: curX});
        tkStart = curX + mw;
        tkHasAny = false;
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
      const modType: CabinetType =
        kind === 'corner-l' || kind === 'corner-blind'
          ? kind
          : (cm.type ?? runType);
      const merged: CabinetOptions = {
        ...cm,
        type: modType,
        width: mw,
        height: cm.height ?? opts.height,
        depth: cm.depth ?? opts.depth,
        toeKickHeight: useContTk ? contTkH : (cm.toeKickHeight ?? opts.toeKickHeight),
        toeKickDepth: cm.toeKickDepth ?? opts.toeKickDepth,
        construction: cm.construction ?? opts.construction,
        overlay: cm.overlay ?? opts.overlay,
        baseStyle: useContTk ? 'none' : (cm.baseStyle ?? opts.baseStyle),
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
      if (modType === 'corner-l') {
        const armZ = num(merged.armWidthZ, mw, 0.65, 1.5);
        const wingD = Math.min(res.depth, mw * 0.65, armZ * 0.65);
        cornerWings.push({x0: curX, x1: curX + wingD, zFront: -res.depth * 0.5 + armZ});
      }
      spanHasAny = true;
      tkHasAny = true;
      curX += mw;
    }
    if (spanHasAny && curX - spanStart > 0.02) ctSpans.push({x0: spanStart, x1: curX});
    if (tkHasAny && curX - tkStart > 0.02) tkSpans.push({x0: tkStart, x1: curX});
    if (useContTk && contTkH > 0.005) {
      const kZ1 = opts.baseStyle === 'plinth' ? maxDepth * 0.5 - 0.01 : maxDepth * 0.5 - contTkD;
      const kZ0 = runType === 'island' ? -maxDepth * 0.5 + (opts.baseStyle === 'plinth' ? 0.01 : contTkD) : -maxDepth * 0.5;
      if (kZ1 - kZ0 > 0.02) {
        for (const sp of tkSpans) {
          parts.push({
            buf: rawBox(sp.x0 + 0.001, sp.x1 - 0.001, 0, contTkH - 0.0005, kZ0, kZ1, 1, 1, true, true),
            slot: 'cabinet_box',
          });
        }
      }
    }

    const wantCt =
      opts.countertop !== false &&
      (runType === 'base' || runType === 'island' || runType === 'sink-base' || Boolean(opts.countertop));
    if (wantCt) {
      const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
      const ctT = num(ct.thickness, 0.038, 0.012, 0.14);
      const frontOh = num(ct.frontOverhang, 0.025, 0, 0.15);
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
      // Forward L-corner countertop wings extending flush past the straight countertop front edge
      const ctFrontZ = maxDepth * 0.5 + frontOh;
      for (const wing of cornerWings) {
        if (wing.zFront > ctFrontZ + 0.01) {
          parts.push({
            buf: rawBox(wing.x0, wing.x1 + frontOh, maxTop + 0.0005, maxTop + 0.0005 + ctT, ctFrontZ + 0.0005, wing.zFront),
            slot: 'countertop',
          });
        }
      }
    }
    return {totalW, maxTop, maxDepth, startX};
  }

  // --- 2. CabinetRunGeometry ---
  class CabinetRunGeometry extends BufferGeometryBase {
    constructor(opts: CabinetRunOptions = {}) {
      super();
      vOpt('CabinetRunGeometry', opts, 'name modules legs type height depth toeKickHeight toeKickDepth construction overlay baseStyle doorStyle stilesWidth hardware doorHardware drawerHardware knobShape barProfile hardwareLength hardwarePosition endPanels crownMolding lightRail countertop fillerWidth scribeLeft scribeRight align continuousToeKick duration linkedDoors', {type: _e6, construction: _e3, overlay: _e4, baseStyle: _e7, doorStyle: _e1, hardware: _e0, doorHardware: _e0, drawerHardware: _e0, knobShape: _e5, barProfile: 'round square', hardwarePosition: _e8, endPanels: _e2, align: 'center left'}, this);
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
          const legRes = emitRunLeg(legParts, leg.modules.slice(0, MAX_MODS), {...opts, legs: undefined, scribeLeft: 0, scribeRight: 0}, 'left');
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
        const xMid = (bb.min.x + bb.max.x) * 0.5;
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [xMid, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          back: {position: [xMid, yMid, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          base: {position: [xMid, bb.min.y, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [xMid, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 2b. Standalone CountertopGeometry (islands, peninsulas, waterfall stone slabs) ---
  class CountertopGeometry extends BufferGeometryBase {
    constructor(opts: CountertopGeometryOptions = {}) {
      super();
      vOpt('CountertopGeometry', opts, 'thickness frontOverhang sideOverhang backOverhang backsplashHeight backsplashThickness sideSplash separateBacksplash edgeProfile waterfall waterfallHeight cutouts width depth baseHeight', {sideSplash: _e2, edgeProfile: 'square eased beveled bullnose half-bullnose ogee mitered-apron', waterfall: _e2}, this);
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

  /** Emits a single vanity mirror (or static medicine cabinet) centered at `(cx, cy)` on wall plane `zWall`. */
  function emitMirrorParts(
    parts: TaggedPart[],
    cx: number,
    y0: number,
    zWall: number,
    mW: number,
    mH: number,
    mD: number,
    shape: VanityMirrorShape,
    frame: 'none' | 'thin-metal' | 'wood' | 'beveled',
    backlit: boolean,
    medicineCabinet: boolean,
    segs = 24,
    frontLit = false,
    recessed = false,
    glassSlot = 'glass',
    split?: {glassParts?: TaggedPart[]; ledParts?: TaggedPart[]; planarGlass?: boolean},
  ): {zGlassFront: number} {
    const cy = y0 + mH * 0.5;
    const usePlanar = Boolean(split?.planarGlass);
    const glassTarget = split?.glassParts ?? parts;
    const ledTarget = split?.ledParts ?? parts;
    // Seat frontLit diffuser bar flush (0.5 mm) against mirror glass with 5.5 mm depth when split,
    // so there is zero visible air gap AND the +Z front face clears zGlassFront by 6.0 mm (TL308-safe).
    const frontLedGap = 0.0005;
    const frontLedDepth = split?.ledParts ? 0.0055 : 0.002;
    const totalMirrorThick = medicineCabinet
      ? Math.max(0.08, mD)
      : frame === 'none'
        ? Math.max(usePlanar ? 0.010 : 0.008, Math.min(0.016, mD))
        : frame === 'beveled'
          ? 0.0145
          : Math.max(0.016, mD) + 0.0065;
    const recessShift = recessed ? Math.max(0, totalMirrorThick - 0.014) : 0;
    const zBack = zWall + 0.002 - recessShift;
    const emitFrontLedBand = (zFace: number, inset: number, bandW: number, bandShape: VanityMirrorShape = shape) => {
      const ow = Math.max(0.06, mW - inset * 2);
      const oh = Math.max(0.06, mH - inset * 2);
      const iw = Math.max(0.02, ow - bandW * 2);
      const ih = Math.max(0.02, oh - bandW * 2);
      if (bandShape === 'rect') {
        const ox0 = cx - ow * 0.5,
          ox1 = cx + ow * 0.5;
        const oy0 = cy - oh * 0.5,
          oy1 = cy + oh * 0.5;
        ledTarget.push({buf: rawBox(ox0, ox1, oy1 - bandW, oy1, zFace, zFace + frontLedDepth), slot: 'emissive'});
        ledTarget.push({buf: rawBox(ox0, ox1, oy0, oy0 + bandW, zFace, zFace + frontLedDepth), slot: 'emissive'});
        ledTarget.push({buf: rawBox(ox0, ox0 + bandW, oy0 + bandW, oy1 - bandW, zFace, zFace + frontLedDepth), slot: 'emissive'});
        ledTarget.push({buf: rawBox(ox1 - bandW, ox1, oy0 + bandW, oy1 - bandW, zFace, zFace + frontLedDepth), slot: 'emissive'});
      } else {
        // Build perimeter frosted LED ring strip along the mirror silhouette
        const outerL = makeMirrorLoopXY(cx, cy, ow, oh, bandShape, segs);
        const innerL = makeMirrorLoopXY(cx, cy, iw, ih, bandShape, segs);
        const n = Math.min(outerL.length, innerL.length);
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const [ox0, oy0] = outerL[i];
          const [ox1, oy1] = outerL[j];
          const [ix0, iy0] = innerL[i];
          const [ix1, iy1] = innerL[j];
          ledTarget.push({
            buf: rawExtrudedPolyXY(
              [
                [ox0, oy0],
                [ox1, oy1],
                [ix1, iy1],
                [ix0, iy0],
              ],
              zFace,
              zFace + frontLedDepth,
            ),
            slot: 'emissive',
          });
        }
      }
    };
    if (backlit && !recessed) {
      const haloLoop = makeMirrorLoopXY(cx, cy, Math.max(0.08, mW - 0.03), Math.max(0.08, mH - 0.03), shape, segs);
      ledTarget.push({buf: rawExtrudedPolyXY(haloLoop, zBack, zBack + 0.01), slot: 'emissive'});
    }
    const zBody0 = backlit && !recessed ? zBack + 0.011 : zBack;
    if (medicineCabinet) {
      // Deeper cabinet surround box behind reflective mirror front
      const cabD = Math.max(0.08, mD);
      parts.push({buf: rawBox(cx - mW * 0.5, cx + mW * 0.5, y0, y0 + mH, zBody0, zBody0 + cabD - 0.018), slot: 'cabinet_box'});
      const zFront0 = zBody0 + cabD - 0.017;
      let zGlassFront = zFront0 + 0.016;
      if (frame !== 'none') {
        const fw = frame === 'wood' ? 0.028 : 0.012;
        parts.push({
          buf: rawBox(cx - mW * 0.5, cx + mW * 0.5, y0, y0 + mH, zFront0, zFront0 + 0.012),
          slot: frame === 'wood' ? 'cabinet_front' : 'mirror_frame',
        });
        zGlassFront = zFront0 + (usePlanar ? 0.0185 : 0.018);
        if (usePlanar) {
          const gLoop = makeMirrorLoopXY(cx, cy, Math.max(0.04, mW - fw * 2), Math.max(0.04, mH - fw * 2), 'rect', segs);
          glassTarget.push({buf: rawPlanarPolyXY(gLoop, zGlassFront), slot: glassSlot});
        } else {
          glassTarget.push({
            buf: rawBox(cx - mW * 0.5 + fw, cx + mW * 0.5 - fw, y0 + fw, y0 + mH - fw, zFront0 + 0.013, zGlassFront),
            slot: glassSlot,
          });
        }
      } else {
        if (usePlanar) {
          parts.push({buf: rawBox(cx - mW * 0.5, cx + mW * 0.5, y0, y0 + mH, zFront0, zFront0 + 0.008), slot: 'mirror_frame'});
          zGlassFront = zFront0 + 0.016;
          glassTarget.push({buf: rawPlanarPolyXY(makeMirrorLoopXY(cx, cy, mW, mH, 'rect', segs), zGlassFront), slot: glassSlot});
        } else {
          glassTarget.push({
            buf: rawBox(cx - mW * 0.5, cx + mW * 0.5, y0, y0 + mH, zFront0, zGlassFront),
            slot: glassSlot,
          });
        }
      }
      if (frontLit) {
        const inset = frame === 'wood' ? 0.044 : frame === 'thin-metal' ? 0.028 : 0.024;
        emitFrontLedBand(zGlassFront + frontLedGap, inset, 0.014, 'rect');
      }
      // Subtle finger pull tab at bottom center
      parts.push({
        buf: rawBox(cx - 0.03, cx + 0.03, y0 - 0.006, y0 - 0.0005, zFront0 + 0.004, zFront0 + 0.016),
        slot: 'metal',
      });
      return {zGlassFront};
    }
    const zFront0 = zBody0;
    let zGlassFront = zFront0 + Math.max(usePlanar ? 0.010 : 0.008, Math.min(0.016, mD));
    if (frame === 'none') {
      const gLoop = makeMirrorLoopXY(cx, cy, mW, mH, shape, segs);
      if (usePlanar) {
        // Keep substrate +Z >= 6 mm ahead of backlit halo front (zBack + 0.010) AND >= 6.5 mm behind planar mirror glass (TL308-safe)
        const minSub1 = backlit && !recessed ? zBack + 0.016 : zFront0 + 0.002;
        const zSub1 = Math.max(minSub1, zGlassFront - 0.0065);
        zGlassFront = Math.max(zGlassFront, zSub1 + 0.0065);
        parts.push({buf: rawExtrudedPolyXY(gLoop, zFront0, zSub1), slot: 'mirror_frame'});
        glassTarget.push({buf: rawPlanarPolyXY(gLoop, zGlassFront), slot: glassSlot});
      } else {
        glassTarget.push({buf: rawExtrudedPolyXY(gLoop, zFront0, zGlassFront), slot: glassSlot});
      }
    } else if (frame === 'beveled') {
      const backLoop = makeMirrorLoopXY(cx, cy, mW, mH, shape, segs);
      const innerLoop = makeMirrorLoopXY(cx, cy, Math.max(0.06, mW - 0.036), Math.max(0.06, mH - 0.036), shape, segs);
      parts.push({buf: rawExtrudedPolyXY(backLoop, zFront0, zFront0 + 0.008), slot: glassSlot});
      if (usePlanar) {
        zGlassFront = zFront0 + 0.0145;
        glassTarget.push({buf: rawPlanarPolyXY(innerLoop, zGlassFront), slot: glassSlot});
      } else {
        zGlassFront = zFront0 + 0.014;
        glassTarget.push({buf: rawExtrudedPolyXY(innerLoop, zFront0 + 0.009, zGlassFront), slot: glassSlot});
      }
    } else {
      const fw = frame === 'wood' ? 0.032 : 0.012;
      const frameSlot = frame === 'wood' ? 'cabinet_box' : 'mirror_frame';
      const outerLoop = makeMirrorLoopXY(cx, cy, mW, mH, shape, segs);
      const innerLoop = makeMirrorLoopXY(cx, cy, Math.max(0.06, mW - fw * 2), Math.max(0.06, mH - fw * 2), shape, segs);
      const fDepth = Math.max(0.016, mD);
      parts.push({buf: rawExtrudedPolyXY(outerLoop, zFront0, zFront0 + fDepth), slot: frameSlot});
      if (usePlanar) {
        zGlassFront = zFront0 + fDepth + 0.0065;
        glassTarget.push({buf: rawPlanarPolyXY(innerLoop, zGlassFront), slot: glassSlot});
      } else {
        zGlassFront = zFront0 + fDepth + 0.006;
        glassTarget.push({buf: rawExtrudedPolyXY(innerLoop, zFront0 + fDepth + 0.001, zGlassFront), slot: glassSlot});
      }
    }
    if (frontLit) {
      const inset = frame === 'wood' ? 0.048 : frame === 'thin-metal' ? 0.028 : 0.024;
      emitFrontLedBand(zGlassFront + frontLedGap, inset, 0.014);
    }
    return {zGlassFront};
  }

  // --- 2b. Standalone MirrorGeometry ---
  class MirrorGeometry extends BufferGeometryBase {
    constructor(opts: MirrorOptions = {}) {
      super();
      vOpt(
        'MirrorGeometry',
        opts,
        'shape frame backlit frontLit recessed medicineCabinet width height depth segments planarMirror lighting',
        {shape: _e24, frame: _e25},
        this,
      );
      const shape: VanityMirrorShape = opts.shape ?? 'rect';
      const frame = (opts.frame ?? (opts.backlit ? 'none' : 'thin-metal')) as
        | 'none'
        | 'thin-metal'
        | 'wood'
        | 'beveled';
      const medCab = opts.medicineCabinet === true;
      const backlit = opts.backlit === true;
      const frontLit = opts.frontLit === true;
      const recessed = opts.recessed === true;
      const mH = num(opts.height, 0.92, 0.25, 2.6);
      const mW = num(opts.width, shape === 'round' ? mH : 0.76, 0.25, 3.0);
      const mD = num(opts.depth, medCab ? 0.12 : 0.032, 0.008, 0.30);
      const segs = intNum(opts.segments, 24, 12, MAX_SEGS);
      const parts: TaggedPart[] = [];
      const {zGlassFront} = emitMirrorParts(
        parts,
        0,
        0,
        0,
        mW,
        mH,
        mD,
        shape,
        frame,
        backlit,
        medCab,
        segs,
        frontLit,
        recessed,
        'mirror_glass',
      );
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.mirror = {width: mW, height: mH, depth: mD, shape, frame, zGlassFront};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, 0], normal: [0, 0, -1], up: [0, 1, 0]},
          base: {position: [0, bb.min.y, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          front: {position: [0, yMid, bb.max.z], normal: [0, 0, 1], up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  /** Emits vanity countertop, basins, faucets & optional mirrors (shared by `VanityGeometry` & `createVanityGroup`). */
  function emitVanityUpperParts(
    parts: TaggedPart[],
    opts: VanityOptions,
    w: number,
    d: number,
    yCabTop: number,
    basins: 1 | 2,
    skipMirrors = false,
  ): {yCtTop: number; bsH: number; basinXs: number[]} {
    const basinStyle = opts.basinStyle ?? 'undermount';
    const basinShape = opts.basinShape ?? (basinStyle === 'integrated-trough' ? 'trough' : 'oval');
    const ctOpts: CountertopOptions = opts.countertop ? {...opts.countertop} : {};
    const ctThick = num(ctOpts.thickness, 0.032, 0.015, 0.14);
    const bsH = num(ctOpts.backsplashHeight ?? opts.backsplashHeight, 0.10, 0, 0.45);
    const basinXs = basins === 2 ? [-w * 0.26, w * 0.26] : [0];
    const basinW = num(opts.basinWidth, Math.min(0.48, (w / basins) * 0.62), 0.28, Math.max(0.32, w * 0.85));
    const basinD = num(opts.basinDepth, Math.min(0.36, d * 0.62), 0.24, Math.max(0.28, d * 0.82));
    const basinH = num(opts.basinHeight, basinStyle === 'vessel' ? 0.13 : 0.16, 0.08, 0.28);

    const cutouts: CountertopCutoutSpec[] = [];
    if (basinStyle === 'integrated-trough') {
      const troughW = Math.min(w - 0.12, Math.max(basinW, w * 0.76));
      cutouts.push({x: 0, z: 0.02, width: troughW - 0.02, depth: basinD - 0.02, shape: 'rect'});
    } else if (basinStyle === 'undermount' || basinStyle === 'drop-in') {
      const cutShape: 'rect' | 'oval' | 'rounded-rect' =
        basinShape === 'rect' || basinShape === 'trough' ? 'rect' : 'oval';
      for (const bx of basinXs) {
        cutouts.push({
          x: bx,
          z: 0.02,
          width: Math.max(0.18, basinW - 0.04),
          depth: Math.max(0.16, basinD - 0.04),
          shape: cutShape,
        });
      }
    }

    const yCtTop = emitCountertop(
      parts,
      -w * 0.5,
      w * 0.5,
      yCabTop,
      -d * 0.5,
      d * 0.5,
      {
        ...ctOpts,
        thickness: ctThick,
        frontOverhang: ctOpts.frontOverhang ?? 0.025,
        sideOverhang: ctOpts.sideOverhang ?? 0.015,
        backsplashHeight: bsH,
        cutouts: ctOpts.cutouts ?? cutouts,
      },
      false,
    );

    if (basinStyle === 'integrated-trough') {
      const troughW = Math.min(w - 0.10, Math.max(basinW, w * 0.78));
      emitSinkParts(parts, 0, yCtTop - ctThick - 0.001, 0.02, {
        category: 'bathroom',
        style: 'undermount',
        shape: 'trough',
        width: troughW,
        depth: basinD,
        height: basinH,
        overflow: true,
      });
    } else {
      for (const bx of basinXs) {
        if (basinStyle === 'vessel') {
          emitSinkParts(parts, bx, yCtTop + 0.001, 0.02, {
            category: 'bathroom',
            style: 'vessel',
            shape: basinShape,
            width: Math.min(0.46, basinW),
            depth: Math.min(0.42, basinD),
            height: basinH,
          });
        } else {
          emitSinkParts(parts, bx, yCtTop - ctThick - 0.001, 0.02, {
            category: 'bathroom',
            style: basinStyle,
            shape: basinShape,
            width: basinW,
            depth: basinD,
            height: basinH,
            faucetDeck: false,
            overflow: true,
          });
        }
      }
    }

    if (opts.faucet !== false) {
      const customFaucet: FaucetOptions =
        opts.faucet && typeof opts.faucet === 'object' ? opts.faucet : {};
      const fStyle: FaucetStyle =
        customFaucet.style ?? (basinStyle === 'vessel' ? 'vessel-tall' : 'low-arc');
      const isWallMount = fStyle === 'wall-mount';
      for (const bx of basinXs) {
        const fy = isWallMount ? yCtTop + Math.max(bsH, 0.12) + 0.08 : yCtTop + 0.001;
        const fz = isWallMount ? -d * 0.5 + 0.003 : -d * 0.5 + 0.085;
        emitFaucetParts(parts, bx, fy, fz, {
          style: fStyle,
          height: customFaucet.height ?? (basinStyle === 'vessel' ? 0.28 : 0.15),
          reach: customFaucet.reach ?? (isWallMount ? 0.20 : 0.14),
          handles: customFaucet.handles ?? 1,
          ...customFaucet,
        });
      }
    }

    if (opts.mirror && !skipMirrors) {
      const mo: VanityMirrorOptions = typeof opts.mirror === 'object' ? opts.mirror : {};
      const mGap = num(mo.gap, 0.14, 0.04, 0.5);
      const mH = num(mo.height, 0.86, 0.35, 1.6);
      const mD = num(mo.depth, mo.medicineCabinet ? 0.12 : 0.032, 0.012, 0.22);
      const mY0 = yCtTop + bsH + mGap;
      const mShape: VanityMirrorShape = mo.shape ?? 'rect';
      const mFrame = mo.frame ?? (mo.backlit ? 'none' : 'thin-metal');
      const mCount = intNum(mo.count, 1, 1, 2);
      const mBacklit = mo.backlit === true;
      const mFrontLit = mo.frontLit === true;
      const mRecessed = mo.recessed === true;
      const mMedCab = mo.medicineCabinet === true;
      if (mCount === 2) {
        const pairXs = basins === 2 ? basinXs : [-w * 0.25, w * 0.25];
        const singleW = num(mo.width, Math.min(w * 0.43, mShape === 'round' ? mH : w * 0.43), 0.28, w * 0.48);
        for (const mx of pairXs) {
          emitMirrorParts(parts, mx, mY0, -d * 0.5, singleW, mH, mD, mShape, mFrame, mBacklit, mMedCab, 24, mFrontLit, mRecessed);
        }
      } else {
        const singleW = num(mo.width, mShape === 'round' ? Math.min(w * 0.92, mH) : w * 0.94, 0.30, w * 1.05);
        emitMirrorParts(parts, 0, mY0, -d * 0.5, singleW, mH, mD, mShape, mFrame, mBacklit, mMedCab, 24, mFrontLit, mRecessed);
      }
    }
    return {yCtTop, bsH, basinXs};
  }

  /** Emits open metal console frame base for `mounting === 'console'` vanities. */
  function emitVanityConsoleBase(
    parts: TaggedPart[],
    w: number,
    d: number,
    cabH: number,
    opts: VanityOptions,
  ): void {
    const hw = w * 0.5,
      hd = d * 0.5;
    const legT = 0.026;
    const sep = 0.0005;
    // 4 vertical metal legs
    const xs: [number, number][] = [[-hw, -hw + legT], [hw - legT, hw]];
    const zs: [number, number][] = [[-hd, -hd + legT], [hd - legT, hd]];
    for (const [lx0, lx1] of xs) {
      for (const [lz0, lz1] of zs) {
        parts.push({buf: rawBox(lx0, lx1, 0, cabH, lz0, lz1), slot: 'metal'});
      }
    }
    // Upper perimeter frame apron rails
    const apronH = Math.min(0.14, cabH * 0.22);
    const yApron0 = cabH - apronH;
    parts.push({buf: rawBox(-hw + legT + sep, hw - legT - sep, yApron0, cabH, hd - legT, hd), slot: 'metal'});
    parts.push({buf: rawBox(-hw + legT + sep, hw - legT - sep, yApron0, cabH, -hd, -hd + legT), slot: 'metal'});
    parts.push({buf: rawBox(-hw, -hw + legT, yApron0, cabH, -hd + legT + sep, hd - legT - sep), slot: 'metal'});
    parts.push({buf: rawBox(hw - legT, hw, yApron0, cabH, -hd + legT + sep, hd - legT - sep), slot: 'metal'});
    // Lower towel shelf frame + wooden/stone shelf panel at y = 0.20m
    const ySh = clamp(cabH * 0.26, 0.14, 0.30);
    parts.push({buf: rawBox(-hw + legT + sep, hw - legT - sep, ySh, ySh + legT, hd - legT, hd), slot: 'metal'});
    parts.push({buf: rawBox(-hw + legT + sep, hw - legT - sep, ySh, ySh + legT, -hd, -hd + legT), slot: 'metal'});
    parts.push({buf: rawBox(-hw, -hw + legT, ySh, ySh + legT, -hd + legT + sep, hd - legT - sep), slot: 'metal'});
    parts.push({buf: rawBox(hw - legT, hw, ySh, ySh + legT, -hd + legT + sep, hd - legT - sep), slot: 'metal'});
    parts.push({
      buf: rawBox(-hw + legT + sep, hw - legT - sep, ySh + legT + sep, ySh + legT + 0.018, -hd + legT + sep, hd - legT - sep),
      slot: 'wood',
    });
    // Optional sleek front wood apron drawer panel
    if (opts.doorStyle) {
      parts.push({
        buf: rawBox(-hw + legT + 0.004, hw - legT - 0.004, yApron0 + 0.006, cabH - 0.006, hd + 0.001, hd + 0.018),
        slot: 'cabinet_front',
      });
    }
  }

  /** Resolves default vanity cabinet fronts based on mounting & basin count. */
  function resolveVanityFronts(
    opts: VanityOptions,
    basins: 1 | 2,
    w: number,
    cabH: number,
    mounting: 'floor' | 'floating' | 'legs' | 'console',
  ): CabinetFrontSpec[] {
    if (Array.isArray(opts.fronts) && opts.fronts.length > 0) return opts.fronts.slice();
    if (mounting === 'floating') {
      if (basins === 2) {
        return [
          {type: 'split', height: cabH * 0.5, columns: [{type: 'drawer'}, {type: 'drawer'}]},
          {type: 'split', columns: [{type: 'drawer'}, {type: 'drawer'}]},
        ];
      }
      return [{type: 'drawer', height: cabH * 0.48}, {type: 'drawer'}];
    }
    return basins === 2
      ? [{type: 'drawer', height: Math.min(0.14, cabH * 0.24)}, {type: 'doors', count: 4}]
      : [{type: 'drawer', height: Math.min(0.14, cabH * 0.24)}, {type: 'doors', count: w >= 0.6 ? 2 : 1}];
  }

  // --- 3. VanityGeometry ---
  class VanityGeometry extends BufferGeometryBase {
    constructor(opts: VanityOptions = {}) {
      super();
      vOpt('VanityGeometry', opts, 'width height depth mounting mountClearance toeKickHeight legHeight basins basinStyle basinShape basinWidth basinDepth basinHeight doorStyle stilesWidth hardware doorHardware drawerHardware knobShape barProfile hardwareLength construction overlay endPanels fronts countertop backsplashHeight faucet mirror', {mounting: _e10, basinStyle: _e11, basinShape: _e12, doorStyle: _e1, hardware: _e0, doorHardware: _e0, drawerHardware: _e0, knobShape: _e5, barProfile: 'round square', construction: _e3, overlay: _e4, endPanels: _e2}, this);
      const basins = intNum(opts.basins, (opts.width ?? 1.22) >= 1.45 ? 2 : 1, 1, 2) as 1 | 2;
      const w = num(opts.width, basins === 2 ? 1.52 : 0.91, 0.45, 2.6);
      const h = num(opts.height, 0.86, 0.65, 1.05);
      const d = num(opts.depth, 0.56, 0.36, 0.72);
      const mounting = (opts.mounting ?? 'floor') as 'floor' | 'floating' | 'legs' | 'console';
      const clearance = mounting === 'floating' ? num(opts.mountClearance, 0.22, 0.08, 0.45) : 0;
      const ctThick = num(opts.countertop?.thickness, 0.032, 0.015, 0.14);
      const cabH = Math.max(0.28, h - clearance - ctThick);

      const parts: TaggedPart[] = [];
      if (mounting === 'console') {
        emitVanityConsoleBase(parts, w, d, cabH, opts);
      } else {
        const fronts = resolveVanityFronts(opts, basins, w, cabH, mounting);
        const baseStyle: CabinetBaseStyle =
          mounting === 'floating' ? 'none' : mounting === 'legs' ? 'tapered-legs' : 'toe-kick';
        const basinStyle = opts.basinStyle ?? 'undermount';
        const basinRecess =
          basinStyle === 'vessel'
            ? 0
            : Math.min(num(opts.basinHeight, 0.16, 0.08, 0.28) + 0.03, cabH * 0.65);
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
            baseStyle,
            toeKickHeight: mounting === 'floating' ? 0 : num(opts.toeKickHeight, 0.102, 0, cabH * 0.35),
            legHeight: mounting === 'legs' ? num(opts.legHeight, 0.15, 0.06, 0.30) : undefined,
            doorStyle: opts.doorStyle ?? (mounting === 'floating' ? 'slab' : 'shaker'),
            stilesWidth: opts.stilesWidth,
            hardware: opts.hardware ?? 'bar',
            doorHardware: opts.doorHardware,
            drawerHardware: opts.drawerHardware,
            knobShape: opts.knobShape,
            barProfile: opts.barProfile,
            hardwareLength: opts.hardwareLength,
            construction: opts.construction,
            overlay: opts.overlay,
            endPanels: opts.endPanels,
            fronts,
          },
          true,
          basinRecess,
        );
      }

      const upperMeta = emitVanityUpperParts(parts, opts, w, d, clearance + cabH, basins, false);
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        const vanityFrames: Record<string, {position: number[]; normal: number[]; up: number[]}> = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          back: {position: [0, yMid, -d * 0.5], normal: [0, 0, -1], up: [0, 1, 0]},
          base: {position: [0, bb.min.y, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          countertop: {position: [0, upperMeta.yCtTop, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          mirrorAnchor: {
            position: [0, upperMeta.yCtTop + upperMeta.bsH + 0.14, -d * 0.5],
            normal: [0, 0, 1],
            up: [0, 1, 0],
          },
        };
        for (let bi = 0; bi < upperMeta.basinXs.length; bi++) {
          vanityFrames[`basin${bi}`] = {
            position: [upperMeta.basinXs[bi], upperMeta.yCtTop, 0.02],
            normal: [0, 1, 0],
            up: [0, 0, 1],
          };
        }
        this.userData.frames = vanityFrames;
      }
    }
  }

  /** Emits a framed, semi-framed, frameless, or Crittall grid-mullion glass shower panel in XY along Z. */
  function emitShowerGlassPanel(
    parts: TaggedPart[],
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    zc: number,
    glassT: number,
    frameStyle: 'frameless' | 'semi-frameless' | 'framed' | 'grid-mullion',
    gridCols: number,
    gridRows: number,
    rotY = 0,
    rotPx = 0,
    rotPz = 0,
    isDoor = false,
  ): void {
    const gHalf = glassT * 0.5;
    const sep = 0.0005;
    const local: TaggedPart[] = [];
    const frameW = frameStyle === 'grid-mullion' ? 0.022 : 0.018;
    const fHalf = gHalf + 0.006;
    const fullFrame = frameStyle === 'framed' || frameStyle === 'grid-mullion';
    const gx0 = fullFrame ? x0 + frameW + sep : x0;
    const gx1 = fullFrame ? x1 - frameW - sep : x1;
    const gy0 = fullFrame ? y0 + frameW + sep : y0;
    const gy1 = fullFrame ? y1 - frameW - sep : y1;
    if (gx1 > gx0 + 0.01 && gy1 > gy0 + 0.01) {
      local.push({buf: rawBox(gx0, gx1, gy0, gy1, zc - gHalf, zc + gHalf), slot: 'glass'});
    }
    if (fullFrame && x1 - x0 > frameW * 2 + 0.01 && y1 - y0 > frameW * 2 + 0.01) {
      local.push({buf: rawBox(x0, x0 + frameW, y0, y1, zc - fHalf, zc + fHalf), slot: 'metal'});
      local.push({buf: rawBox(x1 - frameW, x1, y0, y1, zc - fHalf, zc + fHalf), slot: 'metal'});
      local.push({buf: rawBox(x0 + frameW + sep, x1 - frameW - sep, y0, y0 + frameW, zc - fHalf, zc + fHalf), slot: 'metal'});
      local.push({buf: rawBox(x0 + frameW + sep, x1 - frameW - sep, y1 - frameW, y1, zc - fHalf, zc + fHalf), slot: 'metal'});
    } else if (frameStyle === 'semi-frameless' && !isDoor) {
      local.push({buf: rawBox(x0, x1, y1 + 0.001, y1 + 0.022, zc - fHalf, zc + fHalf), slot: 'metal'});
    }
    if (frameStyle === 'grid-mullion' && gx1 > gx0 + 0.06 && gy1 > gy0 + 0.06) {
      const cols = clamp(Math.round(gridCols), 1, 6);
      const rows = clamp(Math.round(gridRows), 1, 8);
      const barW = 0.014;
      const barD = 0.006;
      // Front & back proud architectural muntin bars (zero overlap with continuous glass sheet)
      for (const sgn of [-1, 1]) {
        const bz0 = sgn > 0 ? zc + gHalf + sep : zc - gHalf - sep - barD;
        const bz1 = sgn > 0 ? zc + gHalf + sep + barD : zc - gHalf - sep;
        for (let ci = 1; ci < cols; ci++) {
          const mx = gx0 + ((gx1 - gx0) * ci) / cols;
          local.push({buf: rawBox(mx - barW * 0.5, mx + barW * 0.5, gy0 + 0.002, gy1 - 0.002, bz0, bz1), slot: 'metal'});
        }
        for (let ri = 1; ri < rows; ri++) {
          const my = gy0 + ((gy1 - gy0) * ri) / rows;
          for (let ci = 0; ci < cols; ci++) {
            const sx0 = gx0 + ((gx1 - gx0) * ci) / cols + (ci > 0 ? barW * 0.5 + sep : 0.002);
            const sx1 = gx0 + ((gx1 - gx0) * (ci + 1)) / cols - (ci < cols - 1 ? barW * 0.5 + sep : 0.002);
            if (sx1 > sx0 + 0.005) {
              local.push({buf: rawBox(sx0, sx1, my - barW * 0.5, my + barW * 0.5, bz0, bz1), slot: 'metal'});
            }
          }
        }
      }
    }
    for (const lp of local) {
      if (Math.abs(rotY) > 1e-5) rotateBufY(lp.buf, rotY, rotPx, rotPz);
      parts.push(lp);
    }
  }

  /** Emits static shower enclosure base (pan, curb, drain, fixed panels, niches, bench, fixtures) + door metadata. */
  function emitShowerStaticAndDoor(
    staticParts: TaggedPart[],
    doorParts: TaggedPart[] | null,
    opts: ShowerEnclosureOptions,
  ): {
    doorKind: 'hinged' | 'pivot' | 'sliding' | 'bypass-double' | 'bifold' | 'none';
    pivot: [number, number, number];
    slideDist: number;
    doorWidth: number;
    drainPos: [number, number, number];
    fixtureWallPos: [number, number, number];
    fixtureWallNormal: [number, number, number];
  } {
    const w = num(opts.width, 1.52, 0.76, 3.0);
    const d = num(opts.depth, 0.91, 0.76, 2.4);
    const h = num(opts.height, 2.10, 1.85, 2.8);
    const layout = opts.layout ?? 'alcove';
    const tubH = layout === 'tub-shower' ? num(opts.tubHeight, 0.52, 0.36, 0.70) : 0;
    const curbH =
      layout === 'tub-shower'
        ? 0
        : num(opts.curbHeight, layout === 'wet-room' ? 0 : 0.10, 0, 0.25);
    const curbW = num(opts.curbWidth, 0.10, 0.05, 0.18);
    const glassT = num(opts.glassThickness, 0.01, 0.006, 0.02);
    const defaultDoor =
      layout === 'walkin' || layout === 'wet-room'
        ? 'none'
        : layout === 'tub-shower'
          ? 'bypass-double'
          : 'hinged';
    const doorType = opts.doorType ?? defaultDoor;
    const frameStyle = opts.frameStyle ?? 'frameless';
    const gridCols = intNum(opts.gridCols, 2, 1, 6);
    const gridRows = intNum(opts.gridRows, 4, 1, 8);
    const openAngle = doorParts ? 0 : num(opts.doorOpenAngle, 0, -1.5, 1.5);
    const fixtureWall = opts.fixtureWall ?? 'left';
    const drainStyle = opts.drainStyle ?? 'linear-center';

    const hw = w * 0.5,
      hd = d * 0.5;
    const panH = 0.035;
    const sep = 0.0005;
    const gHalf = glassT * 0.5;
    const clip = layout === 'neo-angle' ? Math.min(w, d) * 0.45 : 0;

    // 1. Pan / Tub base & Drain
    if (layout === 'tub-shower') {
      const rimW = 0.075;
      const oRect = makePlanLoop(0, 0, hw, hd, 0.008, 28);
      const irx = Math.max(0.24, hw - rimW);
      const irz = Math.max(0.18, hd - rimW);
      const iCr = Math.min(irx * 0.42, irz * 0.85);
      const iTop = makePlanLoop(0, 0, irx, irz, iCr, 28);
      const iBot = makePlanLoop(0, 0, irx * 0.88, irz * 0.88, iCr * 0.82, 28);
      const nMin = Math.min(oRect.length, iTop.length);
      staticParts.push({
        buf: rawHollowBasin(
          oRect.slice(0, nMin),
          oRect.slice(0, nMin),
          iTop.slice(0, nMin),
          iBot.slice(0, nMin),
          0,
          0.065,
          tubH,
          0,
          0,
        ),
        slot: 'ceramic',
      });
      const drainX = (fixtureWall === 'right' ? 1 : -1) * (hw - rimW - 0.16);
      staticParts.push({buf: rawCylinder(drainX, 0.0655, 0, 0.03, 0.03, 0.006, 14, 'y'), slot: 'metal'});
    } else if (layout === 'neo-angle') {
      const poly: [number, number][] = [
        [-hw, -hd],
        [-hw, hd],
        [hw - clip, hd],
        [hw, hd - clip],
        [hw, -hd],
      ];
      staticParts.push({buf: rawExtrudedPolyXZ(poly, 0, panH), slot: 'shower_pan'});
    } else {
      staticParts.push({buf: rawBox(-hw, hw, 0, panH, -hd, hd), slot: 'shower_pan'});
    }

    if (layout !== 'tub-shower') {
      if (drainStyle === 'linear-wall') {
        const dw = Math.max(0.30, w - 0.24);
        staticParts.push({
          buf: rawBox(-dw * 0.5, dw * 0.5, panH + sep, panH + 0.004, -hd + 0.05, -hd + 0.11),
          slot: 'metal',
        });
      } else if (drainStyle === 'point-center') {
        staticParts.push({
          buf: rawBox(-0.055, 0.055, panH + sep, panH + 0.004, -0.055, 0.055),
          slot: 'metal',
        });
      } else {
        const dw = Math.min(0.48, w * 0.45);
        staticParts.push({
          buf: rawBox(-dw * 0.5, dw * 0.5, panH + sep, panH + 0.004, -0.036, 0.036),
          slot: 'metal',
        });
      }
    }

    // 2. Curb
    const glassY0 = layout === 'tub-shower' ? tubH + 0.003 : Math.max(panH, curbH) + 0.002;
    const glassY1 = h;
    if (curbH > 0.005 && layout !== 'tub-shower') {
      if (layout === 'neo-angle') {
        staticParts.push({buf: rawBox(-hw, hw - clip, panH + sep, curbH, hd - curbW, hd), slot: 'shower_pan'});
        staticParts.push({buf: rawBox(hw - curbW, hw, panH + sep, curbH, -hd, hd - clip), slot: 'shower_pan'});
        // Diagonal front-right curb beam
        const diagLen = Math.hypot(clip, clip);
        const mx = hw - clip * 0.5,
          mz = hd - clip * 0.5;
        const diagCurb = rotateBufY(
          rawBox(-diagLen * 0.5 + 0.02, diagLen * 0.5 - 0.02, panH + sep, curbH, -curbW * 0.45, curbW * 0.45),
          PI * 0.25,
          0,
          0,
        );
        translateBuf(diagCurb, mx - curbW * 0.28, 0, mz - curbW * 0.28);
        staticParts.push({buf: diagCurb, slot: 'shower_pan'});
      } else {
        staticParts.push({buf: rawBox(-hw, hw, panH + sep, curbH, hd - curbW, hd), slot: 'shower_pan'});
        if (layout === 'corner') {
          staticParts.push({buf: rawBox(hw - curbW, hw, panH + sep, curbH, -hd, hd - curbW - 0.001), slot: 'shower_pan'});
        }
      }
    }

    // 3. Glass panels & doors
    const gz =
      layout === 'tub-shower'
        ? hd - 0.038
        : layout === 'wet-room' && curbH <= 0.005
          ? hd - 0.025
          : hd - curbW * 0.5;
    let pivot: [number, number, number] = [0, 0, gz];
    let slideDist = 0;
    let outDoorW = 0;
    const targetDoorParts = doorParts ?? staticParts;

    if (layout === 'neo-angle') {
      const fx1 = hw - clip - 0.01;
      if (fx1 > -hw + 0.08) {
        emitShowerGlassPanel(staticParts, -hw + 0.016, fx1, glassY0, glassY1, gz, glassT, frameStyle, 1, gridRows);
        staticParts.push({buf: rawBox(-hw, -hw + 0.014, glassY0, glassY1, gz - 0.014, gz + 0.014), slot: 'metal'});
      }
      const gx = hw - curbW * 0.5;
      const rz1 = hd - clip - 0.01;
      if (rz1 > -hd + 0.08) {
        const rightLocal: TaggedPart[] = [];
        emitShowerGlassPanel(rightLocal, 0, rz1 - (-hd + 0.016), glassY0, glassY1, 0, glassT, frameStyle, 1, gridRows);
        for (const rp of rightLocal) {
          rotateBufY(rp.buf, -PI * 0.5, 0, 0);
          translateBuf(rp.buf, gx, 0, -hd + 0.016);
          staticParts.push(rp);
        }
        staticParts.push({buf: rawBox(gx - 0.014, gx + 0.014, glassY0, glassY1, -hd, -hd + 0.014), slot: 'metal'});
      }
      // 45° diagonal door spanning (hw - clip, gz) -> (gx, hd - clip)
      const p0x = hw - clip,
        p0z = gz;
      const p1x = gx,
        p1z = hd - clip;
      const diagW = Math.hypot(p1x - p0x, p1z - p0z);
      outDoorW = diagW;
      const baseAngle = Math.atan2(-(p1z - p0z), p1x - p0x);
      pivot = [p0x, 0, p0z];
      if (doorType !== 'none' && diagW > 0.25) {
        const dLocal: TaggedPart[] = [];
        emitShowerGlassPanel(dLocal, 0.006, diagW - 0.008, glassY0 + 0.004, glassY1 - 0.004, 0, glassT, frameStyle, 1, gridRows, 0, 0, 0, true);
        dLocal.push({
          buf: rawBox(diagW - 0.06, diagW - 0.046, glassY0 + 0.85, glassY0 + 1.07, gHalf + 0.002, gHalf + 0.036),
          slot: 'metal',
        });
        for (const dp of dLocal) {
          rotateBufY(dp.buf, baseAngle + openAngle, 0, 0);
          if (!doorParts) translateBuf(dp.buf, p0x, 0, p0z);
          targetDoorParts.push(dp);
        }
        for (const hy of [glassY0 + 0.22, glassY1 - 0.22]) {
          staticParts.push({
            buf: rawBox(p0x - 0.018, p0x + 0.018, hy - 0.032, hy + 0.032, p0z - 0.018, p0z + 0.018),
            slot: 'metal',
          });
        }
      }
    } else {
      // Alcove / Corner / Walk-in / Tub-shower front glass
      if (doorType === 'bypass-double') {
        // Top & bottom double rails + 2 overlapping sliding panels
        staticParts.push({buf: rawBox(-hw, hw, glassY1 + 0.002, glassY1 + 0.04, gz - 0.032, gz + 0.032), slot: 'metal'});
        staticParts.push({buf: rawBox(-hw, hw, glassY0 - 0.001, glassY0 + 0.016, gz - 0.03, gz + 0.03), slot: 'metal'});
        const panelW = w * 0.53;
        outDoorW = panelW;
        slideDist = w - panelW - 0.04;
        // Back fixed/inner sliding leaf
        emitShowerGlassPanel(
          staticParts,
          -hw + 0.012,
          -hw + panelW,
          glassY0 + 0.018,
          glassY1 - 0.004,
          gz - 0.014,
          glassT,
          frameStyle,
          Math.max(1, Math.round(gridCols * 0.5)),
          gridRows,
        );
        staticParts.push({
          buf: rawBox(-hw + 0.10, -hw + 0.42, glassY0 + 0.92, glassY0 + 0.936, gz - 0.014 - gHalf - 0.035, gz - 0.014 - gHalf - 0.004),
          slot: 'metal',
        });
        // Front sliding door leaf
        const dx0 = hw - panelW,
          dx1 = hw - 0.012;
        pivot = [0, 0, 0];
        emitShowerGlassPanel(
          targetDoorParts,
          dx0,
          dx1,
          glassY0 + 0.018,
          glassY1 - 0.004,
          gz + 0.014,
          glassT,
          frameStyle,
          Math.max(1, Math.round(gridCols * 0.5)),
          gridRows,
          0,
          0,
          0,
          true,
        );
        targetDoorParts.push({
          buf: rawBox(dx1 - 0.38, dx1 - 0.08, glassY0 + 0.92, glassY0 + 0.936, gz + 0.014 + gHalf + 0.004, gz + 0.014 + gHalf + 0.035),
          slot: 'metal',
        });
      } else {
        const fixedFrac = layout === 'wet-room' ? 0.55 : layout === 'walkin' ? 0.58 : 0.48;
        const maxFixedW = Math.max(0.32, w - (layout === 'wet-room' || layout === 'walkin' ? 0.18 : 0.32));
        const fixedW =
          opts.glassWidth !== undefined
            ? num(opts.glassWidth, w * fixedFrac, 0.28, maxFixedW)
            : w * fixedFrac;
        const doorW = Math.max(0, w - fixedW);
        outDoorW = doorW;
        const panelY0 = layout === 'wet-room' ? glassY0 + 0.0145 : glassY0;
        emitShowerGlassPanel(
          staticParts,
          -hw + 0.016,
          -hw + fixedW - 0.004,
          panelY0,
          glassY1,
          gz,
          glassT,
          frameStyle,
          Math.max(1, Math.round(gridCols * 0.5)),
          gridRows,
        );
        // Slim wall U-channel along left wall
        staticParts.push({buf: rawBox(-hw, -hw + 0.014, glassY0, glassY1, gz - 0.014, gz + 0.014), slot: 'metal'});
        if (layout === 'wet-room') {
          // Slim curbless floor U-channel hardware beneath partial splash-screen panel
          staticParts.push({
            buf: rawBox(-hw + 0.015, -hw + fixedW - 0.004, glassY0, glassY0 + 0.014, gz - 0.013, gz + 0.013),
            slot: 'metal',
          });
        }
        if (layout === 'walkin' || layout === 'wet-room') {
          // Architectural overhead stabilizer bar from fixed glass top back to rear wall
          const barX = -hw + fixedW - 0.025;
          staticParts.push({
            buf: rawBox(barX - 0.008, barX + 0.008, glassY1 - 0.016, glassY1 + 0.002, -hd + 0.002, gz - gHalf - 0.002),
            slot: 'metal',
          });
        }

        if ((doorType === 'hinged' || doorType === 'pivot') && doorW > 0.25) {
          const dx0 = -hw + fixedW + 0.004;
          const dx1 = hw - 0.012;
          const pivX = doorType === 'pivot' ? dx0 + Math.min(0.10, doorW * 0.16) : dx0;
          pivot = [pivX, 0, gz];
          const dLocal: TaggedPart[] = [];
          emitShowerGlassPanel(
            dLocal,
            dx0,
            dx1,
            glassY0 + 0.004,
            glassY1 - 0.004,
            gz,
            glassT,
            frameStyle,
            Math.max(1, Math.round(gridCols * 0.5)),
            gridRows,
            0,
            0,
            0,
            true,
          );
          // Exterior + interior pull handle (C-bar)
          const hx0 = dx1 - 0.056,
            hx1 = dx1 - 0.044;
          dLocal.push({
            buf: rawBox(hx0, hx1, glassY0 + 0.85, glassY0 + 1.07, gz + gHalf + 0.002, gz + gHalf + 0.036),
            slot: 'metal',
          });
          dLocal.push({
            buf: rawBox(hx0, hx1, glassY0 + 0.85, glassY0 + 1.07, gz - gHalf - 0.036, gz - gHalf - 0.002),
            slot: 'metal',
          });
          for (const dp of dLocal) {
            if (doorParts) {
              translateBuf(dp.buf, -pivX, 0, -gz);
            } else if (Math.abs(openAngle) > 1e-5) {
              rotateBufY(dp.buf, openAngle, pivX, gz);
            }
            targetDoorParts.push(dp);
          }
          if (doorType === 'pivot') {
            staticParts.push({buf: rawCylinder(pivX, glassY0 - 0.001, gz, 0.012, 0.012, 0.022, 10, 'y'), slot: 'metal'});
            staticParts.push({buf: rawCylinder(pivX, glassY1 - 0.018, gz, 0.012, 0.012, 0.022, 10, 'y'), slot: 'metal'});
          } else {
            for (const hy of [glassY0 + 0.22, glassY1 - 0.22]) {
              staticParts.push({
                buf: rawBox(dx0 - 0.02, dx0 + 0.02, hy - 0.035, hy + 0.035, gz - 0.016, gz + 0.016),
                slot: 'metal',
              });
            }
          }
        } else if (doorType === 'bifold' && doorW > 0.30) {
          const dx0 = -hw + fixedW + 0.004;
          const dx1 = hw - 0.012;
          const leafW = (dx1 - dx0 - 0.006) * 0.5;
          pivot = [dx0, 0, gz];
          // First leaf hinged at dx0
          const l1: TaggedPart[] = [];
          emitShowerGlassPanel(l1, dx0, dx0 + leafW, glassY0 + 0.004, glassY1 - 0.004, gz, glassT, frameStyle, 1, gridRows, 0, 0, 0, true);
          for (const lp of l1) {
            if (doorParts) translateBuf(lp.buf, -dx0, 0, -gz);
            else if (Math.abs(openAngle) > 1e-5) rotateBufY(lp.buf, openAngle, dx0, gz);
            targetDoorParts.push(lp);
          }
          // Second leaf hinged at meeting edge (folds back cleanly at -openAngle)
          const l2: TaggedPart[] = [];
          emitShowerGlassPanel(l2, 0.004, leafW, glassY0 + 0.004, glassY1 - 0.004, 0, glassT, frameStyle, 1, gridRows, 0, 0, 0, true);
          l2.push({buf: rawBox(leafW - 0.045, leafW - 0.033, glassY0 + 0.85, glassY0 + 1.03, gHalf + 0.002, gHalf + 0.03), slot: 'metal'});
          const jx = dx0 + Math.cos(openAngle) * (leafW + 0.002);
          const jz = gz - Math.sin(openAngle) * (leafW + 0.002);
          for (const lp of l2) {
            if (doorParts) {
              translateBuf(lp.buf, leafW + 0.002, 0, 0);
            } else {
              rotateBufY(lp.buf, -openAngle, 0, 0);
              translateBuf(lp.buf, jx, 0, jz);
            }
            targetDoorParts.push(lp);
          }
          for (const hy of [glassY0 + 0.22, glassY1 - 0.22]) {
            staticParts.push({buf: rawBox(dx0 - 0.018, dx0 + 0.018, hy - 0.032, hy + 0.032, gz - 0.016, gz + 0.016), slot: 'metal'});
          }
        } else if (doorType === 'sliding' && doorW > 0.25) {
          staticParts.push({buf: rawBox(-hw, hw, glassY1 + 0.002, glassY1 + 0.038, gz - 0.022, gz + 0.022), slot: 'metal'});
          const sgZ = gz - glassT - 0.016;
          const sx0 = -hw + fixedW - 0.04;
          const sx1 = hw - 0.01;
          slideDist = -(fixedW - 0.08);
          pivot = [0, 0, 0];
          emitShowerGlassPanel(
            targetDoorParts,
            sx0,
            sx1,
            glassY0 + 0.004,
            glassY1 - 0.006,
            sgZ,
            glassT,
            frameStyle,
            Math.max(1, Math.round(gridCols * 0.5)),
            gridRows,
            0,
            0,
            0,
            true,
          );
          // Exposed barn-door rollers on header track
          for (const rx of [sx0 + 0.09, sx1 - 0.09]) {
            targetDoorParts.push({buf: rawCylinder(rx, glassY1 + 0.018, sgZ - gHalf - 0.012, 0.022, 0.022, 0.012, 12, 'z'), slot: 'metal'});
          }
          targetDoorParts.push({
            buf: rawBox(sx1 - 0.06, sx1 - 0.046, glassY0 + 0.85, glassY0 + 1.07, sgZ + gHalf + 0.002, sgZ + gHalf + 0.03),
            slot: 'metal',
          });
        }
      }

      if (layout === 'corner') {
        const gx = hw - curbW * 0.5;
        const sideLen = gz - 0.016 - (-hd + 0.016);
        const sideLocal: TaggedPart[] = [];
        emitShowerGlassPanel(sideLocal, 0, sideLen, glassY0, glassY1, 0, glassT, frameStyle, Math.max(1, Math.round(gridCols * 0.5)), gridRows);
        for (const sp of sideLocal) {
          rotateBufY(sp.buf, -PI * 0.5, 0, 0);
          translateBuf(sp.buf, gx, 0, -hd + 0.016);
          staticParts.push(sp);
        }
        staticParts.push({buf: rawBox(gx - 0.014, gx + 0.014, glassY0, glassY1, -hd, -hd + 0.014), slot: 'metal'});
      }
    }

    // 4. Multi-Niche (niche + niches[])
    const allNiches: ShowerNicheSpec[] = [];
    if (opts.niche) allNiches.push(opts.niche);
    if (Array.isArray(opts.niches)) {
      for (const ni of opts.niches.slice(0, 6)) if (ni) allNiches.push(ni);
    }
    for (const ni of allNiches) {
      const nWall = ni.wall ?? 'back';
      const nw = num(ni.width, 0.45, 0.2, 1.4);
      const nh = num(ni.height, 0.35, 0.2, 1.0);
      const nd = num(ni.depth, 0.09, 0.05, 0.16);
      const ny0 = num(ni.bottomY, 1.15, 0.4, h - nh - 0.1);
      const noff = num(ni.offsetX, 0, -hw + nw * 0.5, hw - nw * 0.5);
      const t = 0.018;
      const nLocal: TaggedPart[] = [
        {buf: rawBox(-nw * 0.5, nw * 0.5, ny0, ny0 + nh, -nd, -nd + t), slot: 'shower_niche'},
        {buf: rawBox(-nw * 0.5, nw * 0.5, ny0 + nh - t, ny0 + nh, -nd + t + 0.001, 0), slot: 'shower_niche'},
        {buf: rawBox(-nw * 0.5, nw * 0.5, ny0, ny0 + t, -nd + t + 0.001, 0), slot: 'shower_niche'},
        {buf: rawBox(-nw * 0.5, -nw * 0.5 + t, ny0 + t + 0.001, ny0 + nh - t - 0.001, -nd + t + 0.001, 0), slot: 'shower_niche'},
        {buf: rawBox(nw * 0.5 - t, nw * 0.5, ny0 + t + 0.001, ny0 + nh - t - 0.001, -nd + t + 0.001, 0), slot: 'shower_niche'},
      ];
      const nShelves = intNum(ni.shelves, 0, 0, 3);
      for (let si = 1; si <= nShelves; si++) {
        const sy = ny0 + t + ((nh - t * 2) * si) / (nShelves + 1);
        nLocal.push({
          buf: rawBox(-nw * 0.5 + t + 0.001, nw * 0.5 - t - 0.001, sy - 0.007, sy + 0.007, -nd + t + 0.001, -0.004),
          slot: 'shower_niche',
        });
      }
      if (ni.ledStrip) {
        nLocal.push({
          buf: rawBox(-nw * 0.5 + t + 0.005, nw * 0.5 - t - 0.005, ny0 + nh - t - 0.009, ny0 + nh - t - 0.001, -nd + t + 0.008, -nd + t + 0.022),
          slot: 'emissive',
        });
      }
      for (const np of nLocal) {
        if (nWall === 'back') translateBuf(np.buf, noff, 0, -hd - 0.001);
        else if (nWall === 'left') translateBuf(rotateBufY(np.buf, PI * 0.5, 0, 0), -hw - 0.001, 0, noff);
        else translateBuf(rotateBufY(np.buf, -PI * 0.5, 0, 0), hw + 0.001, 0, noff);
        staticParts.push(np);
      }
    }

    // 5. Built-in or Floating Bench
    if (opts.bench && layout !== 'tub-shower') {
      const bo: ShowerBenchSpec = typeof opts.bench === 'object' ? opts.bench : {};
      const bWall = bo.wall ?? (fixtureWall === 'left' ? 'right' : fixtureWall === 'right' ? 'left' : 'back');
      const bH = num(bo.height, 0.45, 0.35, 0.56);
      const bD = num(bo.depth, 0.36, 0.25, 0.55);
      const maxSpan = bWall === 'back' ? w - 0.06 : d - curbW - 0.06;
      const bW = num(bo.width, Math.min(maxSpan, bWall === 'back' ? 0.90 : maxSpan), 0.32, Math.max(0.35, maxSpan));
      const floating = bo.floating === true;
      const by0 = floating ? bH - 0.065 : panH + sep;
      const bBuf = rawBox(-bW * 0.5, bW * 0.5, by0, bH, 0.002, bD);
      if (bWall === 'back') translateBuf(bBuf, 0, 0, -hd);
      else if (bWall === 'left') translateBuf(rotateBufY(bBuf, PI * 0.5, 0, 0), -hw, 0, -curbW * 0.5);
      else translateBuf(rotateBufY(bBuf, -PI * 0.5, 0, 0), hw, 0, -curbW * 0.5);
      staticParts.push({buf: bBuf, slot: 'tile'});
    }

    // 6. Plumbing Fixtures (wall/ceiling rainhead, valve styles, handheld slide bar, body jets)
    const wantFixtures = opts.fixtures !== undefined ? opts.fixtures !== false : opts.includeFixtures !== false;
    if (wantFixtures) {
      const fo: ShowerFixtureOptions =
        opts.fixtures && typeof opts.fixtures === 'object' ? opts.fixtures : {};
      const rawHeads = Array.isArray(fo.showerhead)
        ? fo.showerhead
        : [fo.showerhead ?? 'wall-round'];
      const wallHeads: ShowerheadType[] = [];
      const ceilingHeads: ShowerheadType[] = [];
      const seenHeads = new Set<string>();
      for (const ht of rawHeads) {
        if (typeof ht !== 'string' || ht === 'none' || seenHeads.has(ht)) continue;
        seenHeads.add(ht);
        if (ht === 'wall-round' || ht === 'wall-square') wallHeads.push(ht);
        else if (ht === 'ceiling-rain-round' || ht === 'ceiling-rain-square') ceilingHeads.push(ht);
      }
      const valveStyle = fo.valveStyle ?? 'single-lever';
      const bodyJets = intNum(fo.bodyJets, 0, 0, 4);
      const fxLocal: TaggedPart[] = [];

      // Valve trim
      if (valveStyle === 'thermostatic-dual') {
        fxLocal.push({buf: rawBox(-0.06, 0.06, 1.00, 1.24, 0.002, 0.012), slot: 'metal'});
        fxLocal.push({buf: rawCylinder(0, 1.18, 0.013, 0.022, 0.022, 0.036, 12, 'z'), slot: 'metal'});
        fxLocal.push({buf: rawCylinder(0, 1.06, 0.013, 0.022, 0.022, 0.036, 12, 'z'), slot: 'metal'});
      } else if (valveStyle === 'digital-pad') {
        fxLocal.push({buf: rawBox(-0.075, 0.075, 1.06, 1.18, 0.002, 0.014), slot: 'metal'});
        fxLocal.push({buf: rawBox(-0.062, 0.062, 1.074, 1.166, 0.015, 0.018), slot: 'emissive'});
      } else {
        fxLocal.push({buf: rawCylinder(0, 1.12, 0.002, 0.08, 0.075, 0.014, 12, 'z'), slot: 'metal'});
        fxLocal.push({buf: rawCylinder(0, 1.12, 0.017, 0.018, 0.016, 0.042, 10, 'z'), slot: 'metal'});
        fxLocal.push({buf: rawBox(-0.008, 0.008, 1.05, 1.12, 0.046, 0.06), slot: 'metal'});
      }

      // Wall-mounted showerhead(s) (spaced cleanly along wet wall when multiple are requested)
      const wallSpan = fixtureWall === 'back' ? w : d;
      const wallOff = Math.min(0.22, Math.max(0.14, wallSpan * 0.22));
      for (let wi = 0; wi < wallHeads.length; wi++) {
        const wh = wallHeads[wi];
        const wx = wallHeads.length === 1 ? 0 : (wi === 0 ? -wallOff : wallOff);
        fxLocal.push({buf: rawTube([[wx, 2.02, 0.002], [wx, 2.02, 0.24], [wx, 1.97, 0.28]], 0.011, 10), slot: 'metal'});
        if (wh === 'wall-square') {
          fxLocal.push({buf: rawBox(wx - 0.10, wx + 0.10, 1.945, 1.965, 0.18, 0.38), slot: 'metal'});
        } else {
          fxLocal.push({buf: rawCylinder(wx, 1.94, 0.28, 0.075, 0.022, 0.032, 12, 'y'), slot: 'metal'});
        }
      }

      // Handheld slide bar + wand + hose
      if (fo.handheld) {
        const bx = 0.22;
        fxLocal.push({buf: rawCylinder(bx, 1.15, 0.055, 0.01, 0.01, 0.72, 10, 'y'), slot: 'metal'});
        for (const my of [1.18, 1.84]) {
          fxLocal.push({buf: rawCylinder(bx, my, 0.002, 0.018, 0.018, 0.052, 10, 'z'), slot: 'metal'});
        }
        // Handheld wand mounted at y = 1.56
        fxLocal.push({buf: rawCylinder(bx, 1.52, 0.078, 0.014, 0.016, 0.20, 10, 'y'), slot: 'metal'});
        fxLocal.push({buf: rawCylinder(bx, 1.725, 0.09, 0.036, 0.032, 0.018, 12, 'y'), slot: 'metal'});
        // Flexible drop hose from wand base to wall supply elbow
        fxLocal.push({
          buf: rawTube(
            [
              [bx, 1.515, 0.078],
              [bx, 1.32, 0.095],
              [bx - 0.04, 1.05, 0.09],
              [bx - 0.09, 1.02, 0.06],
              [bx - 0.12, 1.10, 0.012],
            ],
            0.007,
            8,
          ),
          slot: 'metal',
        });
      }

      // Spa body spray jets
      for (let ji = 0; ji < bodyJets; ji++) {
        const jy = 0.90 + ji * 0.24;
        const jx = -0.18;
        fxLocal.push({buf: rawCylinder(jx, jy, 0.002, 0.032, 0.028, 0.020, 12, 'z'), slot: 'metal'});
      }

      for (const fb of fxLocal) {
        if (fixtureWall === 'back') translateBuf(fb.buf, 0, 0, -hd + 0.001);
        else if (fixtureWall === 'left') translateBuf(rotateBufY(fb.buf, PI * 0.5, 0, 0), -hw + 0.001, 0, 0);
        else translateBuf(rotateBufY(fb.buf, -PI * 0.5, 0, 0), hw - 0.001, 0, 0);
        staticParts.push(fb);
      }

      // Ceiling rain showerhead(s) (positioned over pan, offset cleanly from wall heads when both are present)
      if (ceilingHeads.length > 0) {
        const dropLen = wallHeads.length > 0 && h >= 2.12 ? Math.min(0.16, Math.max(0.08, h - 2.04)) : 0.16;
        const ry = h - dropLen;
        let baseRx = 0;
        let baseRz = 0;
        if (wallHeads.length > 0) {
          // Ensure >= 0.58 m clearance from wet wall when dual-head includes a projecting wall arm
          if (fixtureWall === 'back' && hd < 0.58) {
            baseRz = Math.min(hd - 0.20, 0.58 - hd);
          } else if (fixtureWall === 'left' && hw < 0.58) {
            baseRx = Math.min(hw - 0.20, 0.58 - hw);
          } else if (fixtureWall === 'right' && hw < 0.58) {
            baseRx = -Math.min(hw - 0.20, 0.58 - hw);
          }
        }
        const pairSpreadX = Math.min(0.28, Math.max(0.18, hw - 0.22));
        const pairSpreadZ = Math.min(0.28, Math.max(0.18, hd - 0.22));
        for (let ci = 0; ci < ceilingHeads.length; ci++) {
          const ch = ceilingHeads[ci];
          // Spread dual ceiling heads parallel to fixtureWall so baseRx/baseRz wall-arm clearance is preserved
          const rx =
            ceilingHeads.length === 1 || fixtureWall !== 'back'
              ? baseRx
              : clamp(baseRx + (ci === 0 ? -pairSpreadX : pairSpreadX), -hw + 0.16, hw - 0.16);
          const rz =
            ceilingHeads.length === 1 || fixtureWall === 'back'
              ? baseRz
              : clamp(baseRz + (ci === 0 ? -pairSpreadZ : pairSpreadZ), -hd + 0.16, hd - 0.16);
          staticParts.push({buf: rawCylinder(rx, ry + 0.015, rz, 0.012, 0.012, dropLen, 10, 'y'), slot: 'metal'});
          if (ch === 'ceiling-rain-square') {
            staticParts.push({buf: rawBox(rx - 0.14, rx + 0.14, ry, ry + 0.014, rz - 0.14, rz + 0.14), slot: 'metal'});
          } else {
            staticParts.push({buf: rawCylinder(rx, ry, rz, 0.14, 0.14, 0.014, 20, 'y'), slot: 'metal'});
          }
        }
      }
    }

    const drainPos: [number, number, number] =
      layout === 'tub-shower'
        ? [(fixtureWall === 'right' ? 1 : -1) * (hw - 0.075 - 0.16), 0.065, 0]
        : drainStyle === 'linear-wall'
          ? [0, panH, -hd + 0.08]
          : [0, panH, 0];
    const fixtureWallPos: [number, number, number] =
      fixtureWall === 'back'
        ? [0, 1.12, -hd]
        : fixtureWall === 'right'
          ? [hw, 1.12, 0]
          : [-hw, 1.12, 0];
    const fixtureWallNormal: [number, number, number] =
      fixtureWall === 'back'
        ? [0, 0, 1]
        : fixtureWall === 'right'
          ? [-1, 0, 0]
          : [1, 0, 0];

    return {
      doorKind: doorType,
      pivot,
      slideDist,
      doorWidth: outDoorW,
      drainPos,
      fixtureWallPos,
      fixtureWallNormal,
    };
  }

  // --- 4. ShowerEnclosureGeometry ---
  class ShowerEnclosureGeometry extends BufferGeometryBase {
    constructor(opts: ShowerEnclosureOptions = {}) {
      super();
      vOpt('ShowerEnclosureGeometry', opts, 'width depth height curbHeight curbWidth glassThickness glassWidth layout doorType frameStyle gridCols gridRows drainStyle doorOpenAngle niche niches bench fixtureWall includeFixtures fixtures tubHeight', {layout: _e13, doorType: _e14, frameStyle: _e15, drainStyle: _e16, fixtureWall: 'left right back'}, this);
      const parts: TaggedPart[] = [];
      const meta = emitShowerStaticAndDoor(parts, null, opts);
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          drain: {position: meta.drainPos, normal: [0, -1, 0], up: [0, 0, 1]},
          fixtureWall: {position: meta.fixtureWallPos, normal: meta.fixtureWallNormal, up: [0, 1, 0]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  /** Ray-intersects radial angle loop against a convex CCW polygon in XZ (for corner tub outer loop). */
  function sampleConvexPolyByAngles(
    poly: readonly [number, number][],
    count: number,
  ): [number, number][] {
    const pts: [number, number][] = [];
    const m = poly.length;
    for (let i = 0; i < count; i++) {
      const th = (i / count) * TAU;
      const dx = Math.cos(th),
        dz = -Math.sin(th);
      let tBest = Infinity;
      for (let e = 0; e < m; e++) {
        const p0 = poly[e],
          p1 = poly[(e + 1) % m];
        const nx = -(p1[1] - p0[1]);
        const nz = p1[0] - p0[0];
        const denom = nx * dx + nz * dz;
        if (denom > 1e-9) {
          const t = (nx * p0[0] + nz * p0[1]) / denom;
          if (t > 0 && t < tBest) tBest = t;
        }
      }
      if (!Number.isFinite(tBest)) tBest = 0.5;
      pts.push([dx * tBest, dz * tBest]);
    }
    return pts;
  }

  // --- 5. TubGeometry ---
  class TubGeometry extends BufferGeometryBase {
    constructor(opts: TubOptions = {}) {
      super();
      vOpt('TubGeometry', opts, 'style length width height rimWidth wallThickness drainEnd overflow apronStyle filler segments', {style: 'freestanding freestanding-oval freestanding-rect freestanding-slipper alcove drop-in undermount corner clawfoot japanese-soaking', drainEnd: 'left right center', apronStyle: 'flat fluted', filler: 'floor-mount deck-mount wall-mount'}, this);
      const rawStyle = opts.style ?? 'alcove';
      const style: Exclude<TubStyle, 'freestanding'> =
        rawStyle === 'freestanding' ? 'freestanding-oval' : rawStyle;
      const isFreestanding =
        style === 'freestanding-oval' ||
        style === 'freestanding-rect' ||
        style === 'freestanding-slipper' ||
        style === 'clawfoot' ||
        style === 'japanese-soaking';
      const defLen =
        style === 'japanese-soaking'
          ? 1.15
          : style === 'corner'
            ? 1.50
            : isFreestanding
              ? 1.68
              : 1.52;
      const defW =
        style === 'japanese-soaking'
          ? 0.85
          : style === 'corner'
            ? 1.50
            : style === 'drop-in'
              ? 0.92
              : isFreestanding
                ? 0.80
                : 0.76;
      const defH =
        style === 'japanese-soaking'
          ? 0.72
          : style === 'clawfoot'
            ? 0.64
            : isFreestanding
              ? 0.58
              : 0.52;
      const len = num(opts.length, defLen, 0.95, 2.3);
      const w = num(opts.width, defW, 0.6, 1.9);
      const h = num(opts.height, defH, 0.35, 0.92);
      const defRim =
        style === 'drop-in'
          ? 0.12
          : style === 'undermount'
            ? 0.045
            : isFreestanding
              ? 0.045
              : 0.08;
      const rimW = num(opts.rimWidth, defRim, 0.02, 0.22);
      const wallT = num(opts.wallThickness, 0.065, 0.025, 0.14);
      const segs = intNum(opts.segments, 32, 16, MAX_SEGS);
      const drainEnd = opts.drainEnd ?? (isFreestanding ? 'center' : 'left');
      const drainX =
        drainEnd === 'center'
          ? 0
          : (drainEnd === 'right' ? 1 : -1) * (len * 0.5 - rimW - 0.18);

      const parts: TaggedPart[] = [];
      const rx = len * 0.5,
        rz = w * 0.5;
      const irx = Math.max(0.24, rx - rimW);
      const irz = Math.max(0.18, rz - rimW);
      const yLift = style === 'clawfoot' ? 0.12 : 0;
      const yFloor = yLift + Math.max(0.06, wallT);

      if (
        style === 'freestanding-oval' ||
        style === 'freestanding-slipper' ||
        style === 'clawfoot'
      ) {
        const cr = Math.min(rx * 0.48, rz * 0.92);
        const oBot = makePlanLoop(0, 0, rx * 0.82, rz * 0.82, cr * 0.82, segs);
        const oTop = makePlanLoop(0, 0, rx, rz, cr, segs);
        const iTop = makePlanLoop(0, 0, irx, irz, Math.min(irx * 0.48, irz * 0.92), segs);
        const iBot = makePlanLoop(0, 0, irx * 0.80, irz * 0.80, Math.min(irx * 0.4, irz * 0.75), segs);
        const tubBuf = rawHollowBasin(oBot, oTop, iTop, iBot, yLift, yFloor, h, 0, 0);
        if (style === 'freestanding-slipper') {
          // Gently elevate the reclined backrest end (opposite drain)
          const backSign = drainEnd === 'right' ? -1 : 1;
          const liftMax = 0.14;
          for (let i = 0; i < tubBuf.pos.length; i += 3) {
            const py = tubBuf.pos[i + 1];
            if (py > h - 0.05) {
              const px = tubBuf.pos[i] * backSign;
              const u = clamp((px + rx * 0.15) / (rx * 1.15), 0, 1);
              tubBuf.pos[i + 1] = py + liftMax * u * u * (3 - 2 * u);
            }
          }
        }
        parts.push({buf: tubBuf, slot: 'ceramic'});
        if (style === 'clawfoot') {
          // 4 sculpted metallic claw feet supporting the tub off the floor
          for (const sx of [-1, 1]) {
            for (const sz of [-1, 1]) {
              const fx = sx * rx * 0.56;
              const fz = sz * rz * 0.52;
              parts.push({buf: rawCylinder(fx, 0, fz, 0.036, 0.022, yLift + 0.04, 10, 'y'), slot: 'metal'});
              parts.push({buf: rawCylinder(fx + sx * 0.014, 0, fz + sz * 0.014, 0.026, 0.018, 0.032, 10, 'y'), slot: 'metal'});
            }
          }
        }
      } else if (style === 'freestanding-rect') {
        const cr = Math.min(0.06, Math.min(rx, rz) * 0.2);
        const oBot = makePlanLoop(0, 0, rx * 0.96, rz * 0.96, cr, segs);
        const oTop = makePlanLoop(0, 0, rx, rz, cr, segs);
        const iTop = makePlanLoop(0, 0, irx, irz, Math.min(0.05, cr), segs);
        const iBot = makePlanLoop(0, 0, irx * 0.92, irz * 0.92, Math.min(0.04, cr), segs);
        parts.push({buf: rawHollowBasin(oBot, oTop, iTop, iBot, 0, yFloor, h, 0, 0), slot: 'ceramic'});
      } else if (style === 'japanese-soaking') {
        const cr = Math.min(rx * 0.45, rz * 0.85);
        const oBot = makePlanLoop(0, 0, rx * 0.88, rz * 0.88, cr * 0.88, segs);
        const oTop = makePlanLoop(0, 0, rx, rz, cr, segs);
        const iTop = makePlanLoop(0, 0, irx, irz, Math.min(irx * 0.42, irz * 0.82), segs);
        const iBot = makePlanLoop(0, 0, irx * 0.86, irz * 0.86, Math.min(irx * 0.36, irz * 0.72), segs);
        parts.push({buf: rawHollowBasin(oBot, oTop, iTop, iBot, 0, yFloor, h, 0, 0), slot: 'ceramic'});
        // Built-in underwater soaking seat bench on opposite end from drain
        const seatSign = drainEnd === 'right' ? -1 : 1;
        const sx0 = seatSign > 0 ? irx * 0.16 : -irx * 0.74;
        const sx1 = seatSign > 0 ? irx * 0.74 : -irx * 0.16;
        const seatH = Math.min(h * 0.44, yFloor + 0.28);
        parts.push({
          buf: rawBox(sx0, sx1, yFloor + 0.001, seatH, -irz * 0.62, irz * 0.62),
          slot: 'ceramic',
        });
      } else if (style === 'corner') {
        const clip = Math.min(rx, rz) * 0.75;
        const iCr = Math.min(irx * 0.42, irz * 0.72);
        const iTop = makePlanLoop(-rx * 0.08, -rz * 0.08, irx * 0.74, irz * 0.74, iCr * 0.7, segs);
        const iBot = makePlanLoop(-rx * 0.08, -rz * 0.08, irx * 0.62, irz * 0.62, iCr * 0.58, segs);
        const cornerPoly: [number, number][] = [
          [rx, -rz],
          [-rx, -rz],
          [-rx, rz],
          [rx - clip, rz],
          [rx, rz - clip],
        ];
        const oLoop = sampleConvexPolyByAngles(cornerPoly, iTop.length);
        parts.push({buf: rawHollowBasin(oLoop, oLoop, iTop, iBot, 0, yFloor, h, 0, 0), slot: 'ceramic'});
      } else if (style === 'drop-in' || style === 'undermount') {
        const oRect = makePlanLoop(0, 0, rx, rz, 0.008, segs);
        const iCr = Math.min(irx * 0.45, irz * 0.88);
        const iTop = makePlanLoop(0, 0, irx, irz, iCr, segs);
        const iBot = makePlanLoop(0, 0, irx * 0.88, irz * 0.88, iCr * 0.85, segs);
        const nMin = Math.min(oRect.length, iTop.length);
        const yOuterBot = style === 'undermount' ? 0 : 0;
        parts.push({
          buf: rawHollowBasin(
            oRect.slice(0, nMin),
            oRect.slice(0, nMin),
            iTop.slice(0, nMin),
            iBot.slice(0, nMin),
            yOuterBot,
            yFloor,
            h,
            0,
            0,
          ),
          slot: 'ceramic',
        });
        if (style === 'drop-in') {
          // Proud upper deck surround lip (4 disjoint perimeter strips around outer rim)
          const lip = 0.022;
          const lipH = 0.018;
          parts.push({buf: rawBox(-rx - lip, rx + lip, h + 0.0005, h + lipH, -rz - lip, -rz + rimW * 0.6), slot: 'countertop'});
          parts.push({buf: rawBox(-rx - lip, rx + lip, h + 0.0005, h + lipH, rz - rimW * 0.6, rz + lip), slot: 'countertop'});
          parts.push({buf: rawBox(-rx - lip, -rx + rimW * 0.6, h + 0.0005, h + lipH, -rz + rimW * 0.6 + 0.0005, rz - rimW * 0.6 - 0.0005), slot: 'countertop'});
          parts.push({buf: rawBox(rx - rimW * 0.6, rx + lip, h + 0.0005, h + lipH, -rz + rimW * 0.6 + 0.0005, rz - rimW * 0.6 - 0.0005), slot: 'countertop'});
        }
      } else {
        // Alcove skirted tub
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

      // Optional fluted front apron relief (alcove / freestanding-rect)
      if (opts.apronStyle === 'fluted' && (style === 'alcove' || style === 'freestanding-rect')) {
        const fluteW = 0.026;
        const count = clamp(Math.floor((len - 0.14) / (fluteW * 1.65)), 6, 42);
        const span = len - 0.14;
        const step = span / count;
        for (let fi = 0; fi < count; fi++) {
          const fx = -span * 0.5 + (fi + 0.5) * step;
          parts.push({
            buf: rawBox(fx - fluteW * 0.42, fx + fluteW * 0.42, 0.02, h - 0.03, rz + 0.001, rz + 0.011),
            slot: 'ceramic',
          });
        }
      }

      // Drain strainer
      parts.push({buf: rawCylinder(drainX, yFloor + 0.0005, 0, 0.032, 0.032, 0.006, 16, 'y'), slot: 'metal'});

      // Linear slotted overflow trim on inner tub wall
      if (opts.overflow !== false) {
        if (drainEnd === 'center') {
          parts.push({
            buf: rawBox(-0.042, 0.042, h - 0.11, h - 0.094, -irz + 0.008, -irz + 0.016),
            slot: 'metal',
          });
        } else {
          const ovX = (drainEnd === 'right' ? 1 : -1) * (irx - 0.018);
          parts.push({
            buf: rawBox(ovX - 0.005, ovX + 0.005, h - 0.11, h - 0.094, -0.042, 0.042),
            slot: 'metal',
          });
        }
      }

      // Optional integrated tub filler faucet
      if (opts.filler === 'floor-mount') {
        const fx = drainEnd === 'center' ? 0 : drainX;
        const fz = -rz - 0.14;
        emitFaucetParts(parts, fx, 0, fz, {
          style: 'floor-tub-filler',
          height: Math.max(0.82, h + 0.28),
          reach: 0.24,
          handShower: true,
        });
      } else if (opts.filler === 'deck-mount') {
        const fx = drainEnd === 'center' ? 0 : drainX;
        const fz = -rz + rimW * 0.45;
        emitFaucetParts(parts, fx, h + 0.002, fz, {
          category: 'tub',
          style: 'gooseneck',
          handles: 2,
          height: 0.18,
          reach: 0.20,
          handShower: true,
        });
      } else if (opts.filler === 'wall-mount') {
        const fx = drainEnd === 'center' ? 0 : drainX;
        emitFaucetParts(parts, fx, h + 0.18, -rz - 0.01, {
          style: 'wall-mount',
          reach: 0.22,
          handles: 2,
        });
      }

      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        const fillerX = drainEnd === 'center' ? 0 : drainX;
        const fillerPos: [number, number, number] =
          opts.filler === 'floor-mount'
            ? [fillerX, 0, -rz - 0.14]
            : opts.filler === 'wall-mount'
              ? [fillerX, h + 0.18, -rz - 0.01]
              : [fillerX, h, -rz + rimW * 0.45];
        const fillerNormal: [number, number, number] =
          opts.filler === 'wall-mount' ? [0, 0, 1] : [0, 1, 0];
        const fillerUp: [number, number, number] =
          opts.filler === 'wall-mount' ? [0, 1, 0] : [0, 0, 1];
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          drain: {position: [drainX, yFloor, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          filler: {position: fillerPos, normal: fillerNormal, up: fillerUp},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  /** Emits toilet body + optional separate hinged lid parts (shared by `ToiletGeometry` & `createToiletGroup`). */
  function emitToiletParts(
    bodyParts: TaggedPart[],
    lidParts: TaggedPart[] | null,
    opts: ToiletOptions,
  ): {
    zWall: number;
    roughIn: number;
    hingeY: number;
    hingeZ: number;
    seatH: number;
  } {
    const mount: ToiletMount = opts.mount ?? 'floor';
    const tank: ToiletTank = opts.tank ?? (mount === 'wall-hung' ? 'concealed' : 'two-piece');
    const style: ToiletStyle = opts.style ?? (mount === 'wall-hung' || tank === 'tankless' ? 'skirted' : 'standard');
    const bowlShape: ToiletBowlShape =
      opts.bowlShape ?? (style === 'square-modern' || mount === 'wall-hung' ? 'd-shape' : 'elongated');
    const flush: ToiletFlush =
      opts.flush ??
      (mount === 'wall-hung' || tank === 'concealed'
        ? 'wall-plate-rect'
        : tank === 'one-piece'
          ? 'top-dual-button'
          : tank === 'tankless'
            ? 'sensor'
            : tank === 'flushometer'
              ? 'lever-right'
              : 'lever-left');
    const roughIn = num(opts.roughIn, 0.305, 0.22, 0.42);
    const w = num(opts.width, 0.38, 0.32, 0.50);
    const noExposedTank =
      mount === 'wall-hung' || tank === 'concealed' || tank === 'tankless' || tank === 'flushometer';
    const defDepth =
      tank === 'tankless'
        ? bowlShape === 'round'
          ? 0.60
          : 0.66
        : noExposedTank
          ? bowlShape === 'round'
            ? 0.50
            : 0.55
          : bowlShape === 'round'
            ? 0.65
            : 0.71;
    const d = num(opts.depth, defDepth, 0.46, 0.82);
    const defSeatH = opts.comfortHeight ? 0.45 : 0.42;
    const seatH = num(opts.seatHeight, defSeatH, 0.35, 0.52);
    const floorClear = mount === 'wall-hung' ? num(opts.floorClearance, 0.11, 0.04, 0.22) : 0;
    const defTankH = tank === 'one-piece' ? seatH + 0.24 : 0.78;
    const tankH = num(opts.tankHeight, defTankH, seatH + 0.16, 0.98);
    const maxTankForRoughIn = Math.max(0.14, roughIn - 0.095);
    const defTankD = noExposedTank ? 0 : Math.min(0.20, maxTankForRoughIn);
    const tankD = num(opts.tankDepth, defTankD, 0, 0.26);
    const lidAngleDeg = lidParts ? 0 : num(opts.lidAngleDeg, 0, 0, 95);
    const segs = intNum(opts.segments, 36, 12, MAX_SEGS);

    const zWall = -d * 0.5 - (mount === 'wall-hung' || tank === 'concealed' ? 0.002 : 0.02);
    const wallGap =
      mount === 'wall-hung' || tank === 'concealed'
        ? 0.002
        : tank === 'tankless'
          ? 0.02
          : Math.max(0.01, roughIn - (tankD + 0.085));
    const zBack = zWall + wallGap;
    const zTankFront = noExposedTank ? zBack : zBack + tankD;
    const bowlLen = noExposedTank ? d : Math.max(0.36, d - (zTankFront - zBack));
    const bowlCz = noExposedTank ? zBack + d * 0.5 : zTankFront + bowlLen * 0.48;
    const bowlRx = w * 0.49;
    const bowlRz = noExposedTank ? d * 0.5 : bowlLen * 0.52;

    const makeBowlPlan = (cx: number, cz: number, rx: number, rz: number) => {
      if (style === 'square-modern') {
        return makePlanLoop(cx, cz, rx, rz, Math.min(rx, rz) * 0.22, segs);
      }
      if (bowlShape === 'd-shape') {
        return makeDShapeLoop(cx, cz, rx, rz, segs);
      }
      return makePlanLoop(cx, cz, rx, rz, 0, segs);
    };

    const isSeamlessMonobody =
      mount === 'wall-hung' ||
      tank === 'tankless' ||
      (mount === 'floor' && tank === 'concealed') ||
      style === 'skirted' ||
      style === 'square-modern';

    // 1. Lower shroud / body
    if (mount === 'wall-hung') {
      // Cantilevered wall-hung shroud floating cleanly above `floorClear`
      const sZ0 = zBack;
      const sZ1 = bowlCz + bowlRz * 0.96;
      const sCz = (sZ0 + sZ1) * 0.5;
      const sRz = (sZ1 - sZ0) * 0.5;
      const sBot = makeBowlPlan(0, sCz - sRz * 0.14, bowlRx * 0.72, sRz * 0.74);
      const sTop = makeBowlPlan(0, sCz, bowlRx, sRz);
      const sInTop = makeBowlPlan(0, bowlCz + bowlRz * 0.06, bowlRx * 0.74, bowlRz * 0.72);
      const sInBot = makeBowlPlan(0, bowlCz + bowlRz * 0.06, bowlRx * 0.34, bowlRz * 0.34);
      bodyParts.push({
        buf: rawHollowBasin(sBot, sTop, sInTop, sInBot, floorClear, seatH - 0.14, seatH - 0.022, 0, bowlCz),
        slot: 'ceramic',
      });
      // Clean wall mounting backplate flush to zWall
      bodyParts.push({
        buf: rawBox(-bowlRx * 0.85, bowlRx * 0.85, floorClear + 0.02, seatH - 0.026, zWall, zBack + 0.012),
        slot: 'ceramic',
      });
    } else if (isSeamlessMonobody) {
      // Single continuous floor-to-rim monobody oval / D-shape / square-modern cylinder
      // (used for tankless smart toilets, back-to-wall concealed toilets & skirted one-piece bodies).
      const sBot = makeBowlPlan(0, bowlCz - bowlRz * 0.02, bowlRx * 0.91, bowlRz * 0.93);
      const sTop = makeBowlPlan(0, bowlCz, bowlRx, bowlRz);
      const innerCz = bowlCz + (noExposedTank ? bowlRz * 0.08 : 0);
      const innerRz = bowlRz * (noExposedTank ? 0.68 : 0.76);
      const sInTop = makeBowlPlan(0, innerCz, bowlRx * 0.74, innerRz);
      const sInBot = makeBowlPlan(0, innerCz, bowlRx * 0.34, innerRz * 0.48);
      bodyParts.push({
        buf: rawHollowBasin(sBot, sTop, sInTop, sInBot, 0, seatH - 0.15, seatH - 0.022, 0, bowlCz),
        slot: 'ceramic',
      });
    } else {
      // Classic two-piece recessed pedestal + flared bowl
      const baseZ0 = zTankFront - 0.04;
      const baseZ1 = bowlCz + bowlRz * 0.45;
      const baseRx = bowlRx * 0.66;
      const baseCz = (baseZ0 + baseZ1) * 0.5;
      const baseRz = (baseZ1 - baseZ0) * 0.5;
      const baseCr = Math.min(baseRx, baseRz) * 0.65;
      const baseBot = makePlanLoop(0, baseCz, baseRx, baseRz, baseCr, segs);
      const baseTop = makePlanLoop(0, baseCz, baseRx * 0.94, baseRz * 0.94, baseCr * 0.9, segs);
      const baseIn = makePlanLoop(0, baseCz, baseRx * 0.4, baseRz * 0.4, baseCr * 0.4, segs);
      bodyParts.push({
        buf: rawHollowBasin(baseBot, baseTop, baseIn, baseIn, 0, seatH * 0.45, seatH - 0.12, 0, baseCz),
        slot: 'ceramic',
      });

      const bBot = makeBowlPlan(0, bowlCz, bowlRx * 0.72, bowlRz * 0.72);
      const bTop = makeBowlPlan(0, bowlCz, bowlRx, bowlRz);
      const biTop = makeBowlPlan(0, bowlCz, bowlRx * 0.76, bowlRz * 0.78);
      const biBot = makeBowlPlan(0, bowlCz, bowlRx * 0.35, bowlRz * 0.38);
      bodyParts.push({
        buf: rawHollowBasin(bBot, bTop, biTop, biBot, seatH - 0.119, seatH - 0.095, seatH - 0.022, 0, bowlCz),
        slot: 'ceramic',
      });
    }

    // 2. Separate toilet seat ring + hinged lid (`'toilet_seat'` slot)
    const seatScale = noExposedTank ? 0.99 : 0.98;
    const seatInCz = bowlCz + (noExposedTank ? bowlRz * 0.08 : 0);
    const seatInRz = bowlRz * (noExposedTank ? 0.64 : 0.70);
    const seatO = makeBowlPlan(0, bowlCz, bowlRx * seatScale, bowlRz * seatScale);
    const seatI = makeBowlPlan(0, seatInCz, bowlRx * 0.68, seatInRz);
    bodyParts.push({
      buf: rawHollowBasin(seatO, seatO, seatI, seatI, seatH - 0.020, seatH - 0.012, seatH - 0.008, 0, bowlCz),
      slot: 'toilet_seat',
    });

    const hingeY = seatH - 0.006;
    const hingeZ = bowlCz - bowlRz * 0.84;
    const lidO = makeBowlPlan(0, bowlCz, bowlRx * seatScale, bowlRz * seatScale);
    const lidBuf = rawExtrudedPolyXZ(lidO, seatH - 0.007, seatH + 0.005);
    if (lidParts) {
      translateBuf(lidBuf, 0, -hingeY, -hingeZ);
      lidParts.push({buf: lidBuf, slot: 'toilet_seat'});
    } else {
      if (lidAngleDeg > 0.5) {
        rotateBufX(lidBuf, -(lidAngleDeg * PI) / 180, hingeY, hingeZ);
      }
      bodyParts.push({buf: lidBuf, slot: 'toilet_seat'});
    }

    // 3. Tank / Flushometer (tankless & concealed monobodies have no exposed rear box)
    const tankW = w * (style === 'square-modern' ? 0.96 : 1.02);
    if (mount === 'floor' && (tank === 'two-piece' || tank === 'one-piece')) {
      const yTank0 = tank === 'one-piece' ? 0.005 : seatH - 0.03;
      bodyParts.push({
        buf: rawBox(-tankW * 0.5, tankW * 0.5, yTank0, tankH - 0.025, zBack, zTankFront),
        slot: 'ceramic',
      });
      const lidOver = tank === 'one-piece' ? 0.003 : 0.01;
      bodyParts.push({
        buf: rawBox(-tankW * 0.5 - lidOver, tankW * 0.5 + lidOver, tankH - 0.024, tankH, zBack - lidOver * 0.8, zTankFront + lidOver * 0.8),
        slot: 'ceramic',
      });
    } else if (mount === 'floor' && tank === 'flushometer') {
      // Commercial chrome exposed flushometer valve & vacuum breaker
      const pz = zBack + 0.05;
      bodyParts.push({buf: rawCylinder(0, seatH - 0.02, pz, 0.022, 0.022, 0.05, 12, 'y'), slot: 'metal'});
      bodyParts.push({buf: rawCylinder(0, seatH + 0.031, pz, 0.016, 0.016, 0.30, 12, 'y'), slot: 'metal'});
      bodyParts.push({buf: rawCylinder(0, seatH + 0.332, pz, 0.036, 0.034, 0.08, 14, 'y'), slot: 'metal'});
      // Wall supply arm + flange
      bodyParts.push({buf: rawCylinder(0, seatH + 0.37, zWall + 0.002, 0.024, 0.024, 0.012, 12, 'z'), slot: 'metal'});
      bodyParts.push({buf: rawCylinder(0, seatH + 0.37, zWall + 0.015, 0.014, 0.014, Math.max(0.03, pz - zWall - 0.02), 10, 'z'), slot: 'metal'});
    }

    // 4. Flush actuator
    const plateH = num(opts.plateHeight, 1.05, 0.70, 1.45);
    const plateW = num(opts.plateWidth, 0.24, 0.14, 0.36);
    const plateHD = num(opts.plateHeightDim, 0.15, 0.09, 0.24);
    if (flush === 'lever-left' || flush === 'lever-right') {
      if (tank === 'flushometer') {
        const sgn = flush === 'lever-left' ? -1 : 1;
        const pz = zBack + 0.05;
        bodyParts.push({
          buf: rawCylinder(sgn > 0 ? 0.036 : -0.116, seatH + 0.365, pz, 0.009, 0.009, 0.08, 10, 'x'),
          slot: 'metal',
        });
      } else if (!noExposedTank) {
        const sgn = flush === 'lever-left' ? -1 : 1;
        const lx = sgn * (tankW * 0.5 - 0.05);
        const ly = tankH - 0.075;
        bodyParts.push({buf: rawCylinder(lx, ly, zTankFront + 0.001, 0.01, 0.01, 0.018, 10, 'z'), slot: 'metal'});
        const armX0 = sgn < 0 ? lx - 0.042 : lx - 0.006;
        const armX1 = sgn < 0 ? lx + 0.006 : lx + 0.042;
        bodyParts.push({buf: rawBox(armX0, armX1, ly - 0.006, ly + 0.006, zTankFront + 0.019, zTankFront + 0.027), slot: 'metal'});
      }
    } else if (flush === 'top-dual-button' && !noExposedTank) {
      const bz = (zBack + zTankFront) * 0.5;
      bodyParts.push({buf: rawCylinder(0, tankH + 0.0005, bz, 0.026, 0.026, 0.006, 16, 'y'), slot: 'metal'});
      bodyParts.push({buf: rawBox(-0.018, -0.002, tankH + 0.007, tankH + 0.012, bz - 0.012, bz + 0.012), slot: 'metal'});
      bodyParts.push({buf: rawBox(0.002, 0.018, tankH + 0.007, tankH + 0.012, bz - 0.012, bz + 0.012), slot: 'metal'});
    } else if (flush === 'wall-plate-rect' || flush === 'wall-plate-round') {
      const py0 = plateH - plateHD * 0.5;
      const py1 = plateH + plateHD * 0.5;
      bodyParts.push({buf: rawBox(-plateW * 0.5, plateW * 0.5, py0, py1, zWall + 0.001, zWall + 0.011), slot: 'metal'});
      if (flush === 'wall-plate-round') {
        const bigR = Math.min(plateW * 0.16, plateHD * 0.30);
        const smR = bigR * 0.68;
        bodyParts.push({buf: rawCylinder(-plateW * 0.16, plateH, zWall + 0.012, bigR, bigR, 0.007, 18, 'z'), slot: 'metal'});
        bodyParts.push({buf: rawCylinder(plateW * 0.18, plateH, zWall + 0.012, smR, smR, 0.007, 16, 'z'), slot: 'metal'});
      } else {
        const bwBig = plateW * 0.36;
        const bwSm = plateW * 0.22;
        const bh = plateHD * 0.56;
        bodyParts.push({buf: rawBox(-plateW * 0.38, -plateW * 0.38 + bwBig, plateH - bh * 0.5, plateH + bh * 0.5, zWall + 0.012, zWall + 0.018), slot: 'metal'});
        bodyParts.push({buf: rawBox(plateW * 0.38 - bwSm, plateW * 0.38, plateH - bh * 0.5, plateH + bh * 0.5, zWall + 0.012, zWall + 0.018), slot: 'metal'});
      }
    } else if (flush === 'sensor') {
      if (mount === 'wall-hung' || tank === 'concealed') {
        bodyParts.push({buf: rawBox(-0.07, 0.07, plateH - 0.05, plateH + 0.05, zWall + 0.001, zWall + 0.010), slot: 'metal'});
        bodyParts.push({buf: rawBox(-0.03, 0.03, plateH - 0.015, plateH + 0.015, zWall + 0.011, zWall + 0.014), slot: 'emissive'});
      } else if (tank === 'tankless') {
        // Subtle recessed flush micro-button integrated on the upper-right rim side
        bodyParts.push({
          buf: rawCylinder(bowlRx * 0.96, seatH - 0.045, bowlCz - bowlRz * 0.25, 0.011, 0.011, 0.008, 12, 'x'),
          slot: 'metal',
        });
      }
    }

    return {zWall, roughIn, hingeY, hingeZ, seatH};
  }

  // --- 6. ToiletGeometry ---
  class ToiletGeometry extends BufferGeometryBase {
    constructor(opts: ToiletOptions = {}) {
      super();
      vOpt('ToiletGeometry', opts, 'mount tank style bowlShape flush comfortHeight roughIn width depth seatHeight floorClearance tankHeight tankDepth lidAngleDeg plateHeight plateWidth plateHeightDim segments', {mount: 'floor wall-hung', tank: _e17, style: _e18, bowlShape: _e19, flush: _e20}, this);
      const parts: TaggedPart[] = [];
      const meta = emitToiletParts(parts, null, opts);
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.roughIn = meta.roughIn;
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, meta.zWall], normal: [0, 0, -1], up: [0, 1, 0]},
          back: {position: [0, yMid, meta.zWall], normal: [0, 0, -1], up: [0, 1, 0]},
          base: {position: [0, bb.min.y, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          drain: {position: [0, 0, meta.zWall + meta.roughIn], normal: [0, -1, 0], up: [0, 0, 1]},
          roughIn: {position: [0, 0, meta.zWall + meta.roughIn], normal: [0, -1, 0], up: [0, 0, 1]},
          left: {position: [bb.min.x, yMid, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
          right: {position: [bb.max.x, yMid, 0], normal: [1, 0, 0], up: [0, 1, 0]},
          top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  function emitBathAccessoryParts(
    parts: TaggedPart[],
    opts: BathAccessoryOptions,
    ledParts?: TaggedPart[],
  ): void {
    const type: BathAccessoryType = opts.type ?? 'towel-bar';
    const profile = opts.profile ?? 'round';
    const segs = intNum(opts.segments, 14, 8, MAX_SEGS);
    const defW =
      type === 'towel-bar'
        ? 0.60
        : type === 'heated-towel-rail'
          ? 0.55
          : type === 'towel-ring'
            ? 0.18
            : type === 'tp-holder'
              ? 0.16
              : type === 'robe-hook'
                ? 0.05
                : type === 'grab-bar'
                  ? 0.61
                  : 0.50;
    const defH = type === 'heated-towel-rail' ? 0.90 : type === 'towel-ring' ? 0.20 : 0.06;
    const defProj =
      type === 'floating-shelf'
        ? 0.13
        : type === 'heated-towel-rail'
          ? 0.095
          : type === 'grab-bar'
            ? 0.076
            : type === 'robe-hook'
              ? 0.06
              : 0.075;
    const w = num(opts.width, defW, 0.04, 1.5);
    const h = num(opts.height, defH, 0.04, 1.8);
    const proj = num(opts.projection, defProj, 0.04, 0.30);

    const emitFlange = (cx: number, cy: number, r = 0.024) => {
      if (profile === 'square') {
        parts.push({buf: rawBox(cx - r, cx + r, cy - r, cy + r, 0, 0.009), slot: 'metal'});
      } else {
        parts.push({buf: rawCylinder(cx, cy, 0, r, r, 0.009, segs, 'z'), slot: 'metal'});
      }
    };
    const emitStandoff = (cx: number, cy: number, r = 0.009, len = proj - 0.01) => {
      if (profile === 'square') {
        parts.push({buf: rawBox(cx - r, cx + r, cy - r, cy + r, 0.01, 0.01 + len), slot: 'metal'});
      } else {
        parts.push({buf: rawCylinder(cx, cy, 0.01, r, r, len, segs, 'z'), slot: 'metal'});
      }
    };

    if (type === 'towel-bar' || type === 'grab-bar') {
      const barR = type === 'grab-bar' ? 0.016 : 0.009;
      const flR = type === 'grab-bar' ? 0.038 : 0.024;
      const postX = Math.max(0.05, w * 0.5 - 0.025);
      for (const sx of [-1, 1]) {
        emitFlange(sx * postX, 0, flR);
        emitStandoff(sx * postX, 0, barR * 0.95, proj - barR - 0.01);
      }
      if (profile === 'square') {
        parts.push({buf: rawBox(-w * 0.5, w * 0.5, -barR, barR, proj - barR, proj + barR), slot: 'metal'});
      } else {
        parts.push({buf: rawCylinder(-w * 0.5, 0, proj, barR, barR, w, segs, 'x'), slot: 'metal'});
      }
    } else if (type === 'heated-towel-rail') {
      const railR = 0.014;
      const rungR = 0.009;
      const postX = w * 0.5 - railR;
      const bars = intNum(opts.bars, 7, 3, 14);
      // 4 wall mounts (top/bottom left/right)
      for (const sx of [-1, 1]) {
        for (const sy of [0.08, h - 0.08]) {
          emitFlange(sx * postX, sy, 0.022);
          emitStandoff(sx * postX, sy, 0.009, proj - railR - 0.01);
        }
        // Vertical heated manifolds
        if (profile === 'square') {
          parts.push({buf: rawBox(sx * postX - railR, sx * postX + railR, 0, h, proj - railR, proj + railR), slot: 'metal'});
        } else {
          parts.push({buf: rawCylinder(sx * postX, 0, proj, railR, railR, h, segs, 'y'), slot: 'metal'});
        }
      }
      // Horizontal rungs
      const innerSpan = Math.max(0.08, postX * 2 - railR * 2 - 0.002);
      for (let bi = 0; bi < bars; bi++) {
        const ry = 0.06 + ((h - 0.12) * bi) / Math.max(1, bars - 1);
        if (profile === 'square') {
          parts.push({buf: rawBox(-innerSpan * 0.5, innerSpan * 0.5, ry - rungR, ry + rungR, proj - rungR, proj + rungR), slot: 'metal'});
        } else {
          parts.push({buf: rawCylinder(-innerSpan * 0.5, ry, proj, rungR, rungR, innerSpan, segs, 'x'), slot: 'metal'});
        }
      }
    } else if (type === 'towel-ring') {
      const ringR = Math.min(w, h) * 0.5;
      emitFlange(0, ringR, 0.024);
      emitStandoff(0, ringR, 0.009, proj - 0.018);
      if (profile === 'square') {
        const t = 0.008;
        const x0 = -w * 0.5,
          x1 = w * 0.5;
        const y0 = -ringR,
          y1 = ringR - 0.012;
        parts.push({buf: rawBox(x0, x1, y0, y0 + t * 2, proj - t, proj + t), slot: 'metal'});
        parts.push({buf: rawBox(x0, x0 + t * 2, y0 + t * 2 + 0.0005, y1, proj - t, proj + t), slot: 'metal'});
        parts.push({buf: rawBox(x1 - t * 2, x1, y0 + t * 2 + 0.0005, y1, proj - t, proj + t), slot: 'metal'});
        parts.push({buf: rawBox(x0, x1, y1 + 0.0005, y1 + t * 2, proj - t, proj + t), slot: 'metal'});
      } else {
        // Open C-loop tucked cleanly behind top standoff to stay strictly manifold
        const pts: [number, number, number][] = [];
        const nPts = 20;
        const a0 = PI * 0.5 + 0.18;
        const span = TAU - 0.36;
        for (let i = 0; i <= nPts; i++) {
          const a = a0 + (i / nPts) * span;
          pts.push([Math.cos(a) * ringR, Math.sin(a) * ringR, proj]);
        }
        parts.push({buf: rawTube(pts, 0.007, 10), slot: 'metal'});
      }
    } else if (type === 'tp-holder') {
      const barR = 0.008;
      const postX = -w * 0.5 + 0.018;
      emitFlange(postX, 0, 0.024);
      emitStandoff(postX, 0, barR, Math.max(0.01, proj - barR - 0.011));
      if (profile === 'square') {
        parts.push({buf: rawBox(postX - barR, w * 0.5, -barR, barR, proj - barR, proj + barR), slot: 'metal'});
        parts.push({buf: rawBox(w * 0.5 - barR * 2, w * 0.5, barR + 0.0005, barR + 0.018, proj - barR, proj + barR), slot: 'metal'});
      } else {
        parts.push({buf: rawCylinder(postX - barR, 0, proj, barR, barR, w - 0.01, segs, 'x'), slot: 'metal'});
        parts.push({buf: rawCylinder(w * 0.5 - 0.008, barR, proj, barR * 0.9, barR * 0.9, 0.018, 10, 'y'), slot: 'metal'});
      }
    } else if (type === 'robe-hook') {
      emitFlange(0, 0, 0.022);
      emitStandoff(0, 0, 0.009, Math.max(0.01, proj - 0.019));
      if (profile === 'square') {
        parts.push({buf: rawBox(-0.009, 0.009, -0.009, 0.026, proj - 0.008, proj + 0.006), slot: 'metal'});
      } else {
        parts.push({buf: rawCylinder(0, -0.004, proj, 0.01, 0.01, 0.028, segs, 'y'), slot: 'metal'});
      }
    } else {
      // 'floating-shelf'
      const shelfSlot = opts.shelfSlot ?? 'glass';
      const shT = shelfSlot === 'glass' ? 0.010 : 0.024;
      const brkX = Math.max(0.06, w * 0.38);
      for (const sx of [-1, 1]) {
        emitFlange(sx * brkX, -0.018, 0.018);
        parts.push({buf: rawBox(sx * brkX - 0.012, sx * brkX + 0.012, -shT - 0.014, -0.0005, 0.01, proj * 0.72), slot: 'metal'});
      }
      parts.push({buf: rawBox(-w * 0.5, w * 0.5, 0, shT, 0.006, proj), slot: shelfSlot});
      // Slender metal front guard rail
      const railY = shT + 0.032;
      for (const sx of [-1, 1]) {
        parts.push({buf: rawCylinder(sx * (w * 0.5 - 0.02), shT + 0.0005, proj - 0.012, 0.004, 0.004, 0.032, 8, 'y'), slot: 'metal'});
      }
      parts.push({buf: rawCylinder(-w * 0.5 + 0.016, railY, proj - 0.012, 0.004, 0.004, w - 0.032, 8, 'x'), slot: 'metal'});
      // Optional recessed linear LED diffuser channel(s)
      const ledStrip = opts.ledStrip ?? 'none';
      if (ledStrip === 'down' || ledStrip === 'up' || ledStrip === 'up-down') {
        const ledTarget = ledParts ?? parts;
        const insetX = Math.min(0.025, w * 0.12);
        const lx0 = -w * 0.5 + insetX;
        const lx1 = w * 0.5 - insetX;
        if (lx1 - lx0 > 0.02) {
          if (ledStrip === 'down' || ledStrip === 'up-down') {
            // Aluminum extrusion channel + frosted LED diffuser forward of wall brackets
            const zd0 = Math.min(proj - 0.022, Math.max(proj * 0.74, 0.018));
            const zd1 = Math.max(zd0 + 0.012, proj - 0.006);
            parts.push({buf: rawBox(lx0 - 0.002, lx1 + 0.002, -0.0055, -0.0006, zd0 - 0.002, zd1 + 0.002), slot: 'metal'});
            ledTarget.push({buf: rawBox(lx0, lx1, -0.0115, -0.006, zd0, zd1), slot: 'emissive'});
          }
          if (ledStrip === 'up' || ledStrip === 'up-down') {
            // Top-rear linear uplight channel + frosted diffuser cleanly behind front guard rail
            const zu0 = 0.010;
            const zu1 = Math.min(proj - 0.024, 0.026);
            if (zu1 > zu0 + 0.004) {
              parts.push({buf: rawBox(lx0 - 0.002, lx1 + 0.002, shT + 0.0006, shT + 0.0055, zu0 - 0.002, zu1 + 0.002), slot: 'metal'});
              ledTarget.push({buf: rawBox(lx0, lx1, shT + 0.006, shT + 0.0115, zu0, zu1), slot: 'emissive'});
            }
          }
        }
      }
    }
  }

  // --- 6b. BathAccessoryGeometry ---
  class BathAccessoryGeometry extends BufferGeometryBase {
    constructor(opts: BathAccessoryOptions = {}) {
      super();
      vOpt(
        'BathAccessoryGeometry',
        opts,
        'type profile width height projection bars shelfSlot ledStrip lighting segments',
        {
          type: 'towel-bar heated-towel-rail towel-ring tp-holder robe-hook grab-bar floating-shelf',
          profile: 'round square',
          shelfSlot: 'glass wood metal',
          ledStrip: _e26,
        },
        this,
      );
      const parts: TaggedPart[] = [];
      emitBathAccessoryParts(parts, opts);
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, 0], normal: [0, 0, -1], up: [0, 1, 0]},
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
      vOpt('SinkGeometry', opts, 'category style shape width depth height cornerRadius rimWidth wallThickness bowls bowlSplit dividerHeight apronStyle drainboard workstation cuttingBoard dryingRack consoleLegs faucetDeck faucetHoles drainPosition overflow exposedTrap pedestalHeight segments', {category: 'kitchen bathroom utility', style: 'undermount drop-in apron-front vessel pedestal wall-hung', shape: 'rect oval round d-shape trough', dividerHeight: 'full low', apronStyle: 'flat curved fluted', drainboard: 'left right', drainPosition: 'center rear rear-left rear-right'}, this);
      const parts: TaggedPart[] = [];
      const style = opts.style ?? 'undermount';
      const h = num(opts.height, style === 'vessel' ? 0.14 : 0.22, 0.08, 0.45);
      const meta = emitSinkParts(parts, 0, style === 'vessel' ? 0 : h, 0, opts);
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
          top_rim: {position: [0, meta.yTop, 0], normal: [0, 1, 0], up: [0, 0, 1]},
          faucet_center: {position: meta.faucetCenter, normal: [0, 1, 0], up: [0, 0, 1]},
          drain: {position: meta.drainCenter, normal: [0, -1, 0], up: [0, 0, 1]},
        };
      }
    }
  }

  // --- 8. FaucetGeometry ---
  class FaucetGeometry extends BufferGeometryBase {
    constructor(opts: FaucetOptions = {}) {
      super();
      vOpt('FaucetGeometry', opts, 'category style spoutProfile sprayHead height reach handles handleStyle handlePosition escutcheon spread baseRadius spoutRadius soapDispenser sideSprayer airGap handShower segments', {category: 'kitchen bathroom tub', style: 'gooseneck low-arc wall-mount floor-tub-filler vessel-tall commercial-spring', spoutProfile: 'round square flat-waterfall', sprayHead: 'none pull-down', handleStyle: 'lever pin-lever cross knob', handlePosition: 'right left top front', escutcheon: 'none single-plate rosettes'}, this);
      const parts: TaggedPart[] = [];
      emitFaucetParts(parts, 0, 0, 0, opts);
      finishGeom(this, parts);
      this.userData = this.userData || {};
      this.userData.frames = {
        base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
      };
    }
  }

  /** Watertight UV sphere with outward normals (for lighting globes & sconces). */
  function rawSphere(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    segs = 16,
    radiusY?: number,
    ribAmp = 0,
    ribFreq = 7,
  ): RawBuf {
    const b = newBuf();
    const r = Math.max(0.002, radius);
    const ry = Math.max(0.002, radiusY ?? r);
    const nLon = clamp(Math.round(segs), 8, MAX_SEGS);
    const nLat = clamp(Math.round(Math.max(nLon * 0.6, ribAmp > 0 ? ribFreq * 3 : 6)), 6, 36);
    const rings: [number, number, number][][] = [];
    for (let i = 1; i < nLat; i++) {
      const phi = (i / nLat) * PI;
      const sp = Math.sin(phi),
        cp = Math.cos(phi);
      const ribScale = ribAmp > 0 ? 1 + ribAmp * Math.abs(Math.sin(phi * ribFreq)) : 1;
      const rRing = r * sp * ribScale;
      const ring: [number, number, number][] = [];
      for (let j = 0; j < nLon; j++) {
        const th = (j / nLon) * TAU;
        ring.push([
          cx + rRing * Math.cos(th),
          cy + ry * cp,
          cz - rRing * Math.sin(th),
        ]);
      }
      rings.push(ring);
    }
    const north: [number, number, number] = [cx, cy + ry, cz];
    const south: [number, number, number] = [cx, cy - ry, cz];
    for (let j = 0; j < nLon; j++) {
      const k = (j + 1) % nLon;
      pushTri(b, north[0], north[1], north[2], rings[0][j][0], rings[0][j][1], rings[0][j][2], rings[0][k][0], rings[0][k][1], rings[0][k][2], 0.5, 1, j / nLon, 1 - 1 / nLat, (j + 1) / nLon, 1 - 1 / nLat);
    }
    for (let i = 0; i < rings.length - 1; i++) {
      const rA = rings[i],
        rB = rings[i + 1];
      for (let j = 0; j < nLon; j++) {
        const k = (j + 1) % nLon;
        pushQuad(
          b,
          rA[j][0], rA[j][1], rA[j][2],
          rB[j][0], rB[j][1], rB[j][2],
          rB[k][0], rB[k][1], rB[k][2],
          rA[k][0], rA[k][1], rA[k][2],
          j / nLon, 1 - (i + 1) / nLat,
          j / nLon, 1 - (i + 2) / nLat,
          (j + 1) / nLon, 1 - (i + 2) / nLat,
          (j + 1) / nLon, 1 - (i + 1) / nLat,
        );
      }
    }
    const last = rings[rings.length - 1];
    for (let j = 0; j < nLon; j++) {
      const k = (j + 1) % nLon;
      pushTri(b, south[0], south[1], south[2], last[k][0], last[k][1], last[k][2], last[j][0], last[j][1], last[j][2], 0.5, 0, (j + 1) / nLon, 1 / nLat, j / nLon, 1 / nLat);
    }
    return b;
  }

  // --- 9. FinishZoneGeometry ---
  class FinishZoneGeometry extends BufferGeometryBase {
    constructor(opts: FinishZoneOptions = {}) {
      super();
      vOpt('FinishZoneGeometry', opts, 'width height depth thickness wallOffset plane pattern slatWidth slatGap slatDepth panels tileWidth tileHeight cutouts capTrim trimSides', {plane: 'wall floor', pattern: 'flat slat-wall board-and-batten wainscoting picture-frame beadboard'}, this);
      const plane = opts.plane ?? 'wall';
      const pattern: FinishZonePattern = opts.pattern ?? 'flat';
      const w = num(opts.width, 2.4, 0.1, 20);
      const h = num(opts.height, plane === 'floor' ? 1.8 : pattern === 'flat' ? 0.46 : 2.6, 0.05, 12);
      const dFloor = num(opts.depth, h, 0.1, 20);
      const thick = num(opts.thickness, pattern === 'flat' ? 0.004 : 0.008, 0.001, 0.08);
      const offset = num(opts.wallOffset, 0.002, 0, 0.05);
      const tileW = num(opts.tileWidth, 0.30, 0.02, 2);
      const tileH = num(opts.tileHeight, 0.10, 0.02, 2);
      const cutouts = Array.isArray(opts.cutouts) ? opts.cutouts : [];
      const trimSides = new Set<string>(Array.isArray(opts.trimSides) ? opts.trimSides : []);
      if (opts.capTrim) trimSides.add('top');

      const parts: TaggedPart[] = [];
      const hw = w * 0.5;
      const sep = 0.0005;

      if (plane === 'floor') {
        const hd = dFloor * 0.5;
        parts.push({
          buf: rawBox(-hw, hw, offset, offset + thick, -hd, hd, 0.30 / tileW, 0.10 / tileH, true),
          slot: 'tile',
        });
        if (trimSides.has('top')) {
          parts.push({buf: rawBox(-hw, hw, offset, offset + thick + 0.002, -hd - 0.011, -hd - sep), slot: 'metal'});
        }
        if (trimSides.has('bottom')) {
          parts.push({buf: rawBox(-hw, hw, offset, offset + thick + 0.002, hd + sep, hd + 0.011), slot: 'metal'});
        }
        if (trimSides.has('left')) {
          parts.push({buf: rawBox(-hw - 0.011, -hw - sep, offset, offset + thick + 0.002, -hd, hd), slot: 'metal'});
        }
        if (trimSides.has('right')) {
          parts.push({buf: rawBox(hw + sep, hw + 0.011, offset, offset + thick + 0.002, -hd, hd), slot: 'metal'});
        }
      } else {
        const z0 = offset;
        const z1 = offset + thick;
        if (pattern === 'flat') {
          // Normalize default 0.30×0.10 tile dims to 1 UV unit/m so ProceduralTexture tile repeats stay life-size.
          parts.push({
            buf: rawVerticalCutoutPanel(-hw, hw, 0, h, z0, z1, cutouts, tileW / 0.30, tileH / 0.10),
            slot: 'tile',
          });
        } else if (pattern === 'slat-wall') {
          // Acoustic dark felt backing + true 3D vertical architectural wood slats
          parts.push({buf: rawBox(-hw, hw, 0, h, z0, z1, 1, 1, true), slot: 'cabinet_box'});
          const sw = num(opts.slatWidth, 0.028, 0.012, 0.08);
          const sg = num(opts.slatGap, 0.014, 0.005, 0.06);
          const sd = num(opts.slatDepth, 0.020, 0.008, 0.06);
          const pitch = sw + sg;
          const count = clamp(Math.floor((w + sg) / pitch), 2, 120);
          const usedW = count * sw + (count - 1) * sg;
          let sx = -usedW * 0.5;
          for (let i = 0; i < count; i++) {
            parts.push({buf: rawBox(sx, sx + sw, 0, h, z1 + sep, z1 + sep + sd, 1, 1, true), slot: 'wood'});
            sx += pitch;
          }
        } else if (pattern === 'board-and-batten') {
          parts.push({buf: rawBox(-hw, hw, 0, h, z0, z1), slot: 'cabinet_front'});
          const railH = Math.min(0.10, h * 0.12);
          const bd = 0.016;
          parts.push({buf: rawBox(-hw, hw, 0, railH, z1 + sep, z1 + sep + bd), slot: 'wood'});
          parts.push({buf: rawBox(-hw, hw, h - railH * 0.7, h, z1 + sep, z1 + sep + bd + 0.006), slot: 'wood'});
          const bays = intNum(opts.panels, Math.max(2, Math.round(w / 0.45)), 1, 24);
          const bw = 0.045;
          for (let i = 0; i <= bays; i++) {
            const bx = -hw + (w * i) / bays;
            const x0 = Math.max(-hw, bx - bw * 0.5);
            const x1 = Math.min(hw, bx + bw * 0.5);
            parts.push({buf: rawBox(x0, x1, railH + sep, h - railH * 0.7 - sep, z1 + sep, z1 + sep + bd), slot: 'wood'});
          }
        } else if (pattern === 'wainscoting') {
          parts.push({buf: rawBox(-hw, hw, 0, h, z0, z1), slot: 'cabinet_front'});
          const baseH = Math.min(0.12, h * 0.14);
          const capH = Math.min(0.065, h * 0.08);
          const md = 0.018;
          parts.push({buf: rawBox(-hw, hw, 0, baseH, z1 + sep, z1 + sep + md), slot: 'wood'});
          parts.push({buf: rawBox(-hw, hw, h - capH, h, z1 + sep, z1 + sep + md + 0.016), slot: 'wood'});
          const bays = intNum(opts.panels, Math.max(2, Math.round(w / 0.65)), 1, 16);
          const bayW = w / bays;
          const mT = 0.028;
          const py0 = baseH + 0.06;
          const py1 = h - capH - 0.06;
          if (py1 > py0 + mT * 2 + 0.05) {
            for (let i = 0; i < bays; i++) {
              const bx0 = -hw + i * bayW + 0.05;
              const bx1 = -hw + (i + 1) * bayW - 0.05;
              if (bx1 <= bx0 + mT * 2 + 0.04) continue;
              parts.push({buf: rawBox(bx0, bx1, py0, py0 + mT, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
              parts.push({buf: rawBox(bx0, bx1, py1 - mT, py1, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
              parts.push({buf: rawBox(bx0, bx0 + mT, py0 + mT + sep, py1 - mT - sep, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
              parts.push({buf: rawBox(bx1 - mT, bx1, py0 + mT + sep, py1 - mT - sep, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
            }
          }
        } else if (pattern === 'picture-frame') {
          parts.push({buf: rawBox(-hw, hw, 0, h, z0, z1), slot: 'cabinet_front'});
          const cols = intNum(opts.panels, Math.max(2, Math.round(w / 0.85)), 1, 12);
          const colW = w / cols;
          const mT = 0.026;
          const rows = h >= 1.8 ? 2 : 1;
          for (let ci = 0; ci < cols; ci++) {
            const cx0 = -hw + ci * colW + 0.08;
            const cx1 = -hw + (ci + 1) * colW - 0.08;
            if (cx1 <= cx0 + mT * 2 + 0.05) continue;
            for (let ri = 0; ri < rows; ri++) {
              const ry0 = rows === 2 ? (ri === 0 ? 0.14 : h * 0.40) : 0.12;
              const ry1 = rows === 2 ? (ri === 0 ? h * 0.34 : h - 0.16) : h - 0.12;
              if (ry1 <= ry0 + mT * 2 + 0.05) continue;
              parts.push({buf: rawBox(cx0, cx1, ry0, ry0 + mT, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
              parts.push({buf: rawBox(cx0, cx1, ry1 - mT, ry1, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
              parts.push({buf: rawBox(cx0, cx0 + mT, ry0 + mT + sep, ry1 - mT - sep, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
              parts.push({buf: rawBox(cx1 - mT, cx1, ry0 + mT + sep, ry1 - mT - sep, z1 + sep, z1 + sep + 0.014), slot: 'wood'});
            }
          }
        } else {
          // 'beadboard'
          parts.push({buf: rawBox(-hw, hw, 0, h, z0, z1), slot: 'cabinet_front'});
          const bw = num(opts.slatWidth, 0.055, 0.025, 0.12);
          const count = clamp(Math.floor(w / bw), 3, 96);
          const step = w / count;
          for (let i = 0; i < count; i++) {
            const x0 = -hw + i * step + 0.002;
            const x1 = -hw + (i + 1) * step - 0.002;
            if (x1 > x0 + 0.005) {
              parts.push({buf: rawBox(x0, x1, 0, h, z1 + sep, z1 + sep + 0.007), slot: 'wood'});
            }
          }
        }

        const trimZ1 = z1 + (pattern === 'flat' ? 0.003 : 0.022);
        if (trimSides.has('top')) {
          parts.push({buf: rawBox(-hw, hw, h + sep, h + 0.0105, z0, trimZ1), slot: 'metal'});
        }
        if (trimSides.has('bottom')) {
          parts.push({buf: rawBox(-hw, hw, -0.0105, -sep, z0, trimZ1), slot: 'metal'});
        }
        if (trimSides.has('left')) {
          parts.push({buf: rawBox(-hw - 0.0105, -hw - sep, 0, h, z0, trimZ1), slot: 'metal'});
        }
        if (trimSides.has('right')) {
          parts.push({buf: rawBox(hw + sep, hw + 0.0105, 0, h, z0, trimZ1), slot: 'metal'});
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

  // --- 9b. ApplianceGeometry (Kitchen & Laundry) ---
  class ApplianceGeometry extends BufferGeometryBase {
    constructor(opts: ApplianceOptions = {}) {
      super();
      vOpt('ApplianceGeometry', opts, 'type style width height depth counterDepth waterDispenser fuel ovens burners backguard chimneyHeight controls stacked pedestal shelves doorStyle hardware', {type: 'refrigerator wine-cooler range cooktop wall-oven microwave range-hood dishwasher washer dryer', fuel: 'induction gas radiant', controls: 'top-hidden front', doorStyle: _e1, hardware: _e0}, this);
      const type: ApplianceType = opts.type ?? 'refrigerator';
      const sep = 0.0005;
      const parts: TaggedPart[] = [];
      let w = 0.91,
        h = 1.80,
        d = 0.72;

      if (type === 'refrigerator') {
        const style = opts.style ?? 'french-door';
        const isCol = style === 'column-single' || style === 'panel-ready';
        w = num(opts.width, isCol ? 0.76 : 0.91, 0.45, 1.35);
        h = num(opts.height, isCol ? 2.13 : 1.78, 0.85, 2.40);
        d = num(opts.depth, opts.counterDepth || isCol ? 0.61 : 0.82, 0.45, 1.0);
        const hw = w * 0.5,
          hd = d * 0.5;
        const doorT = 0.055;
        const bodyZ1 = hd - doorT;
        const kickH = 0.06;
        parts.push({buf: rawBox(-hw + 0.01, hw - 0.01, 0, kickH, -hd, bodyZ1 - 0.02), slot: 'appliance_trim'});
        parts.push({buf: rawBox(-hw, hw, kickH + sep, h, -hd, bodyZ1), slot: 'appliance_body'});
        if (style === 'panel-ready') {
          const dStyle: CabinetDoorStyle = opts.doorStyle ?? 'slab';
          const hwStyle: CabinetHardwareStyle = opts.hardware ?? 'bar';
          const splitY = kickH + (h - kickH) * 0.30;
          emitFrontPanel(parts, -hw, hw, splitY + 0.002, h, bodyZ1 + 0.001, dStyle, 0.055, hwStyle, 'left', false, 'middle');
          emitFrontPanel(parts, -hw, hw, kickH + 0.002, splitY - 0.002, bodyZ1 + 0.001, dStyle, 0.055, hwStyle, 'center', true, 'middle');
        } else if (style === 'french-door') {
          const splitY = kickH + (h - kickH) * 0.34;
          const gap = 0.006;
          // Bottom freezer drawer
          parts.push({buf: rawBox(-hw + 0.003, hw - 0.003, kickH + 0.004, splitY - gap, bodyZ1 + sep, hd), slot: 'appliance_body'});
          parts.push({buf: rawCylinder(-w * 0.32, splitY - 0.045, hd + 0.032, 0.011, 0.011, w * 0.64, 10, 'x'), slot: 'hardware'});
          for (const sx of [-w * 0.28, w * 0.28]) {
            parts.push({buf: rawBox(sx - 0.01, sx + 0.01, splitY - 0.055, splitY - 0.035, hd + sep, hd + 0.031), slot: 'hardware'});
          }
          // Twin upper doors
          for (const side of [-1, 1]) {
            const dx0 = side < 0 ? -hw + 0.003 : gap * 0.5;
            const dx1 = side < 0 ? -gap * 0.5 : hw - 0.003;
            parts.push({buf: rawBox(dx0, dx1, splitY + gap, h - 0.003, bodyZ1 + sep, hd), slot: 'appliance_body'});
            const hx = side < 0 ? -0.045 : 0.045;
            const hy0 = splitY + 0.14;
            const hy1 = Math.min(h - 0.14, splitY + 0.72);
            parts.push({buf: rawCylinder(hx, hy0, hd + 0.034, 0.011, 0.011, hy1 - hy0, 10, 'y'), slot: 'hardware'});
            for (const py of [hy0 + 0.03, hy1 - 0.03]) {
              parts.push({buf: rawBox(hx - 0.01, hx + 0.01, py - 0.01, py + 0.01, hd + sep, hd + 0.033), slot: 'hardware'});
            }
          }
          if (opts.waterDispenser) {
            parts.push({buf: rawBox(-hw * 0.72, -hw * 0.26, splitY + 0.26, splitY + 0.58, hd + sep, hd + 0.008), slot: 'appliance_trim'});
          }
        } else if (style === 'side-by-side') {
          const splitX = -w * 0.12;
          const gap = 0.006;
          parts.push({buf: rawBox(-hw + 0.003, splitX - gap * 0.5, kickH + 0.004, h - 0.003, bodyZ1 + sep, hd), slot: 'appliance_body'});
          parts.push({buf: rawBox(splitX + gap * 0.5, hw - 0.003, kickH + 0.004, h - 0.003, bodyZ1 + sep, hd), slot: 'appliance_body'});
          for (const hx of [splitX - 0.045, splitX + 0.045]) {
            parts.push({buf: rawCylinder(hx, h * 0.34, hd + 0.034, 0.011, 0.011, h * 0.40, 10, 'y'), slot: 'hardware'});
            for (const py of [h * 0.37, h * 0.71]) {
              parts.push({buf: rawBox(hx - 0.01, hx + 0.01, py - 0.01, py + 0.01, hd + sep, hd + 0.033), slot: 'hardware'});
            }
          }
        } else {
          // 'column-single' or 'freestanding'
          parts.push({buf: rawBox(-hw + 0.003, hw - 0.003, kickH + 0.004, h - 0.003, bodyZ1 + sep, hd), slot: 'appliance_body'});
          const hx = -hw + 0.055;
          parts.push({buf: rawCylinder(hx, h * 0.35, hd + 0.034, 0.011, 0.011, h * 0.42, 10, 'y'), slot: 'hardware'});
          for (const py of [h * 0.38, h * 0.74]) {
            parts.push({buf: rawBox(hx - 0.01, hx + 0.01, py - 0.01, py + 0.01, hd + sep, hd + 0.033), slot: 'hardware'});
          }
        }
      } else if (type === 'wine-cooler') {
        const isTall = opts.style === 'column' || (opts.height ?? 0) > 1.2;
        w = num(opts.width, 0.60, 0.30, 0.95);
        h = num(opts.height, isTall ? 1.85 : 0.85, 0.65, 2.30);
        d = num(opts.depth, 0.58, 0.40, 0.72);
        const hw = w * 0.5,
          hd = d * 0.5;
        const bt = 0.024;
        const kickH = 0.08;
        parts.push({buf: rawBox(-hw, hw, 0, kickH, -hd, hd - 0.04), slot: 'appliance_trim'});
        // Open-front dark cavity with slatted wooden wine racks
        parts.push({buf: rawBox(-hw, -hw + bt, kickH + sep, h, -hd, hd - 0.03), slot: 'appliance_body'});
        parts.push({buf: rawBox(hw - bt, hw, kickH + sep, h, -hd, hd - 0.03), slot: 'appliance_body'});
        parts.push({buf: rawBox(-hw + bt + sep, hw - bt - sep, h - bt, h, -hd, hd - 0.03), slot: 'appliance_body'});
        parts.push({buf: rawBox(-hw + bt + sep, hw - bt - sep, kickH + sep, kickH + bt, -hd, hd - 0.03), slot: 'appliance_body'});
        parts.push({buf: rawBox(-hw + bt + sep, hw - bt - sep, kickH + bt + sep, h - bt - sep, -hd, -hd + bt), slot: 'appliance_trim'});
        const nSh = intNum(opts.shelves, isTall ? 10 : 5, 2, 16);
        for (let si = 1; si <= nSh; si++) {
          const sy = kickH + bt + ((h - kickH - bt * 2) * si) / (nSh + 1);
          parts.push({buf: rawBox(-hw + bt + 0.008, hw - bt - 0.008, sy - 0.008, sy + 0.008, -hd + bt + 0.02, hd - 0.06), slot: 'wood'});
        }
        // Framed glass front door + vertical handle
        const fw = 0.036;
        const dz0 = hd - 0.028,
          dz1 = hd;
        parts.push({buf: rawBox(-hw, -hw + fw, kickH + sep, h, dz0, dz1), slot: 'appliance_trim'});
        parts.push({buf: rawBox(hw - fw, hw, kickH + sep, h, dz0, dz1), slot: 'appliance_trim'});
        parts.push({buf: rawBox(-hw + fw + sep, hw - fw - sep, kickH + sep, kickH + fw, dz0, dz1), slot: 'appliance_trim'});
        parts.push({buf: rawBox(-hw + fw + sep, hw - fw - sep, h - fw, h, dz0, dz1), slot: 'appliance_trim'});
        parts.push({buf: rawBox(-hw + fw + sep, hw - fw - sep, kickH + fw + sep, h - fw - sep, dz0 + 0.008, dz1 - 0.008), slot: 'glass'});
        parts.push({buf: rawCylinder(-hw + 0.022, kickH + 0.14, hd + 0.028, 0.009, 0.009, Math.max(0.22, h - kickH - 0.28), 10, 'y'), slot: 'hardware'});
      } else if (type === 'range') {
        const style = opts.style ?? 'pro-style';
        const fuel = opts.fuel ?? 'gas';
        const ovens = intNum(opts.ovens, style === 'pro-style' && (opts.width ?? 0.91) >= 1.05 ? 2 : 1, 1, 2);
        w = num(opts.width, style === 'pro-style' ? 0.91 : 0.76, 0.60, 1.52);
        h = num(opts.height, 0.914, 0.82, 0.98);
        d = num(opts.depth, 0.68, 0.56, 0.80);
        const hw = w * 0.5,
          hd = d * 0.5;
        const panelH = 0.11;
        const bodyZ1 = hd - 0.04;
        parts.push({buf: rawBox(-hw, hw, 0, h - 0.015, -hd, bodyZ1), slot: 'appliance_body'});
        // Front bullnose control panel + pro knobs
        parts.push({buf: rawBox(-hw, hw, h - panelH - 0.015, h - 0.015, bodyZ1 + sep, hd), slot: 'appliance_body'});
        const nKnobs = clamp(Math.round(w / 0.14), 4, 9);
        for (let ki = 0; ki < nKnobs; ki++) {
          const kx = -hw + 0.075 + ((w - 0.15) * ki) / Math.max(1, nKnobs - 1);
          parts.push({buf: rawCylinder(kx, h - panelH * 0.5 - 0.015, hd + sep, 0.022, 0.020, 0.026, 12, 'z'), slot: 'hardware'});
        }
        // Oven door(s) + viewing window + horizontal bar handles
        const doorY0 = 0.08,
          doorY1 = h - panelH - 0.024;
        const doorW = (w - 0.016 - (ovens - 1) * 0.012) / ovens;
        for (let oi = 0; oi < ovens; oi++) {
          const dx0 = -hw + 0.008 + oi * (doorW + 0.012);
          const dx1 = dx0 + doorW;
          parts.push({buf: rawBox(dx0, dx1, doorY0, doorY1, bodyZ1 + sep, hd), slot: 'appliance_body'});
          const winPadX = Math.min(0.08, doorW * 0.18);
          parts.push({buf: rawBox(dx0 + winPadX, dx1 - winPadX, doorY0 + 0.14, doorY1 - 0.12, hd + sep, hd + 0.006), slot: 'glass'});
          parts.push({buf: rawCylinder(dx0 + 0.05, doorY1 - 0.045, hd + 0.036, 0.011, 0.011, doorW - 0.10, 10, 'x'), slot: 'hardware'});
          for (const px of [dx0 + 0.07, dx1 - 0.07]) {
            parts.push({buf: rawBox(px - 0.01, px + 0.01, doorY1 - 0.055, doorY1 - 0.035, hd + sep, hd + 0.035), slot: 'hardware'});
          }
        }
        // Cooktop surface (gas grates or flush induction glass)
        if (fuel === 'gas') {
          parts.push({buf: rawBox(-hw + 0.015, hw - 0.015, h - 0.014, h, -hd + 0.02, bodyZ1 - 0.01), slot: 'appliance_trim'});
          const cols = w >= 1.05 ? 3 : 2;
          const gW = (w - 0.06) / cols;
          for (let ci = 0; ci < cols; ci++) {
            const gx0 = -hw + 0.03 + ci * gW + 0.008;
            const gx1 = -hw + 0.03 + (ci + 1) * gW - 0.008;
            // Cast iron grate perimeter bars + burner caps
            parts.push({buf: rawBox(gx0, gx1, h + sep, h + 0.018, -hd + 0.04, -hd + 0.06), slot: 'appliance_trim'});
            parts.push({buf: rawBox(gx0, gx1, h + sep, h + 0.018, bodyZ1 - 0.06, bodyZ1 - 0.04), slot: 'appliance_trim'});
            for (const bz of [-hd * 0.45, bodyZ1 * 0.38]) {
              parts.push({buf: rawCylinder((gx0 + gx1) * 0.5, h + sep, bz, 0.048, 0.044, 0.016, 14, 'y'), slot: 'appliance_trim'});
            }
          }
        } else {
          parts.push({buf: rawBox(-hw + 0.01, hw - 0.01, h - 0.014, h, -hd + 0.015, bodyZ1), slot: 'glass'});
        }
        if (opts.backguard ?? style === 'freestanding') {
          parts.push({buf: rawBox(-hw, hw, h + sep, h + 0.14, -hd, -hd + 0.055), slot: 'appliance_body'});
        }
      } else if (type === 'cooktop') {
        const fuel = opts.fuel ?? 'induction';
        w = num(opts.width, 0.91, 0.30, 1.22);
        d = num(opts.depth, 0.53, 0.38, 0.65);
        h = num(opts.height, fuel === 'gas' ? 0.05 : 0.014, 0.008, 0.10);
        const hw = w * 0.5,
          hd = d * 0.5;
        parts.push({buf: rawBox(-hw, hw, 0, 0.012, -hd, hd), slot: fuel === 'gas' ? 'appliance_body' : 'glass'});
        if (fuel === 'gas') {
          const cols = w >= 0.85 ? 3 : 2;
          const gW = (w - 0.06) / cols;
          for (let ci = 0; ci < cols; ci++) {
            const gx0 = -hw + 0.03 + ci * gW + 0.008;
            const gx1 = -hw + 0.03 + (ci + 1) * gW - 0.008;
            parts.push({buf: rawBox(gx0, gx1, 0.0125, h, -hd + 0.03, -hd + 0.048), slot: 'appliance_trim'});
            parts.push({buf: rawBox(gx0, gx1, 0.0125, h, hd - 0.048, hd - 0.03), slot: 'appliance_trim'});
            for (const bz of [-hd * 0.42, hd * 0.42]) {
              parts.push({buf: rawCylinder((gx0 + gx1) * 0.5, 0.0125, bz, 0.046, 0.042, 0.018, 12, 'y'), slot: 'appliance_trim'});
            }
          }
        } else {
          // Subtle metallic perimeter bezel + burner zone indicator rings
          const zones = w >= 0.85 ? [-w * 0.30, 0, w * 0.30] : [-w * 0.24, w * 0.24];
          for (const zx of zones) {
            parts.push({buf: rawCylinder(zx, 0.0125, -d * 0.16, 0.085, 0.085, 0.0015, 18, 'y'), slot: 'appliance_trim'});
            parts.push({buf: rawCylinder(zx, 0.0125, d * 0.18, 0.068, 0.068, 0.0015, 18, 'y'), slot: 'appliance_trim'});
          }
        }
      } else if (type === 'wall-oven') {
        const style = opts.style ?? 'double';
        const cavities = style === 'single' ? 1 : 2;
        w = num(opts.width, 0.76, 0.56, 0.92);
        h = num(opts.height, cavities === 2 ? 1.32 : 0.72, 0.45, 1.60);
        d = num(opts.depth, 0.60, 0.45, 0.72);
        const hw = w * 0.5,
          hd = d * 0.5;
        const bodyZ1 = hd - 0.032;
        parts.push({buf: rawBox(-hw, hw, 0, h, -hd, bodyZ1), slot: 'appliance_body'});
        // Top slim digital control header
        const ctrlH = 0.095;
        parts.push({buf: rawBox(-hw, hw, h - ctrlH, h, bodyZ1 + sep, hd), slot: 'appliance_trim'});
        parts.push({buf: rawBox(-0.11, 0.11, h - ctrlH * 0.70, h - ctrlH * 0.30, hd + sep, hd + 0.004), slot: 'emissive'});
        const cavAreaH = h - ctrlH - 0.014;
        const cavH = cavAreaH / cavities;
        for (let ci = 0; ci < cavities; ci++) {
          const cy0 = ci * cavH + 0.008;
          const cy1 = (ci + 1) * cavH - 0.008;
          parts.push({buf: rawBox(-hw + 0.006, hw - 0.006, cy0, cy1, bodyZ1 + sep, hd), slot: 'appliance_body'});
          parts.push({buf: rawBox(-hw + 0.075, hw - 0.075, cy0 + 0.08, cy1 - 0.09, hd + sep, hd + 0.006), slot: 'glass'});
          parts.push({buf: rawCylinder(-hw + 0.06, cy1 - 0.04, hd + 0.034, 0.010, 0.010, w - 0.12, 10, 'x'), slot: 'hardware'});
          for (const px of [-hw + 0.08, hw - 0.08]) {
            parts.push({buf: rawBox(px - 0.009, px + 0.009, cy1 - 0.05, cy1 - 0.03, hd + sep, hd + 0.033), slot: 'hardware'});
          }
        }
      } else if (type === 'microwave') {
        const style = opts.style ?? 'built-in';
        w = num(opts.width, style === 'over-range' ? 0.76 : 0.61, 0.45, 0.92);
        h = num(opts.height, style === 'drawer' ? 0.38 : 0.42, 0.28, 0.55);
        d = num(opts.depth, style === 'over-range' ? 0.40 : 0.56, 0.32, 0.65);
        const hw = w * 0.5,
          hd = d * 0.5;
        parts.push({buf: rawBox(-hw, hw, 0, h, -hd, hd - 0.025), slot: 'appliance_body'});
        parts.push({buf: rawBox(-hw, hw, 0, h, hd - 0.024, hd), slot: 'appliance_trim'});
        if (style === 'drawer') {
          parts.push({buf: rawBox(-hw + 0.04, hw - 0.04, 0.04, h - 0.09, hd + sep, hd + 0.006), slot: 'glass'});
          parts.push({buf: rawCylinder(-hw + 0.06, h - 0.045, hd + 0.030, 0.009, 0.009, w - 0.12, 10, 'x'), slot: 'hardware'});
        } else {
          parts.push({buf: rawBox(-hw + 0.04, hw - 0.16, 0.05, h - 0.05, hd + sep, hd + 0.006), slot: 'glass'});
          parts.push({buf: rawBox(hw - 0.13, hw - 0.03, h * 0.48, h * 0.72, hd + sep, hd + 0.005), slot: 'emissive'});
        }
      } else if (type === 'range-hood') {
        const style = opts.style ?? 'chimney-wall';
        w = num(opts.width, 0.91, 0.56, 1.52);
        d = num(opts.depth, style === 'island-chimney' ? 0.64 : 0.50, 0.30, 0.80);
        const chimH = num(opts.chimneyHeight, 0.72, 0.25, 1.60);
        const canopyH = style === 'under-cabinet' || style === 'concealed-insert' ? 0.18 : style === 'plaster-angled' ? 0.95 : 0.12;
        h = num(opts.height, style === 'under-cabinet' || style === 'concealed-insert' ? canopyH : style === 'plaster-angled' ? canopyH : canopyH + chimH, 0.12, 2.0);
        const hw = w * 0.5,
          hd = d * 0.5;
        if (style === 'plaster-angled') {
          // Architectural tapered plaster/wood minimalist range hood box
          const botLoop = makePlanLoop(0, 0, hw, hd, 0.004, 16);
          const topLoop = makePlanLoop(0, -hd * 0.22, hw * 0.56, hd * 0.58, 0.004, 16);
          const inLoop = makePlanLoop(0, -hd * 0.22, hw * 0.36, hd * 0.34, 0.004, 16);
          parts.push({buf: rawHollowBasin(botLoop, topLoop, inLoop, inLoop, 0, h - 0.04, h, 0, -hd * 0.22), slot: 'cabinet_front'});
        } else {
          parts.push({buf: rawBox(-hw, hw, 0, canopyH, -hd, hd), slot: 'appliance_body'});
          if (style === 'chimney-wall' || style === 'island-chimney') {
            const cw = Math.min(w * 0.38, 0.34);
            const cd = Math.min(d * 0.56, 0.30);
            const cz0 = style === 'island-chimney' ? -cd * 0.5 : -hd;
            parts.push({buf: rawBox(-cw * 0.5, cw * 0.5, canopyH + sep, h, cz0, cz0 + cd), slot: 'appliance_body'});
          }
        }
        // Under-hood recessed LED task lights
        for (const lx of [-w * 0.28, w * 0.28]) {
          parts.push({buf: rawCylinder(lx, -0.004, -hd * 0.15, 0.026, 0.026, 0.0035, 12, 'y'), slot: 'emissive'});
        }
      } else if (type === 'dishwasher') {
        const style = opts.style ?? 'stainless';
        const controls = opts.controls ?? 'top-hidden';
        w = num(opts.width, 0.60, 0.45, 0.65);
        h = num(opts.height, 0.85, 0.76, 0.90);
        d = num(opts.depth, 0.60, 0.52, 0.68);
        const hw = w * 0.5,
          hd = d * 0.5;
        const kickH = 0.102;
        const bodyZ1 = hd - 0.025;
        parts.push({buf: rawBox(-hw, hw, 0, kickH, -hd, bodyZ1 - 0.05), slot: 'toe_kick'});
        parts.push({buf: rawBox(-hw, hw, kickH + sep, h, -hd, bodyZ1), slot: 'appliance_body'});
        if (style === 'panel-ready') {
          emitFrontPanel(parts, -hw, hw, kickH + 0.002, h, bodyZ1 + 0.001, opts.doorStyle ?? 'slab', 0.055, opts.hardware ?? 'bar', 'center', true, 'top');
        } else {
          parts.push({buf: rawBox(-hw + 0.002, hw - 0.002, kickH + 0.003, h - 0.003, bodyZ1 + sep, hd), slot: 'appliance_body'});
          if (controls === 'front') {
            parts.push({buf: rawBox(-hw + 0.004, hw - 0.004, h - 0.095, h - 0.004, hd + sep, hd + 0.008), slot: 'appliance_trim'});
          } else {
            // Sleek horizontal stainless towel-bar handle
            parts.push({buf: rawCylinder(-hw + 0.06, h - 0.055, hd + 0.032, 0.009, 0.009, w - 0.12, 10, 'x'), slot: 'hardware'});
            for (const px of [-hw + 0.08, hw - 0.08]) {
              parts.push({buf: rawBox(px - 0.009, px + 0.009, h - 0.064, h - 0.046, hd + sep, hd + 0.031), slot: 'hardware'});
            }
          }
        }
      } else {
        // 'washer' | 'dryer'
        const style = opts.style ?? 'front-load';
        const stacked = opts.stacked === true;
        const pedH = opts.pedestal && !stacked ? 0.32 : 0;
        w = num(opts.width, 0.686, 0.58, 0.78);
        const unitH = num(opts.height, 0.98, 0.82, 1.12);
        d = num(opts.depth, 0.76, 0.56, 0.90);
        h = stacked ? unitH * 2 + 0.01 : unitH + pedH;
        const hw = w * 0.5,
          hd = d * 0.5;
        if (pedH > 0) {
          parts.push({buf: rawBox(-hw, hw, 0, pedH - 0.004, -hd, hd), slot: 'appliance_body'});
          parts.push({buf: rawBox(-hw + 0.06, hw - 0.06, pedH - 0.06, pedH - 0.035, hd + sep, hd + 0.022), slot: 'hardware'});
        }
        const emitLaundryUnit = (y0: number, isTopLoad: boolean) => {
          const y1 = y0 + unitH;
          parts.push({buf: rawBox(-hw, hw, y0, y1, -hd, hd), slot: 'appliance_body'});
          if (isTopLoad) {
            parts.push({buf: rawBox(-hw, hw, y1 + sep, y1 + 0.14, -hd, -hd + 0.10), slot: 'appliance_body'});
            parts.push({buf: rawBox(-hw + 0.05, hw - 0.05, y1 + sep, y1 + 0.012, -hd + 0.12, hd - 0.04), slot: 'glass'});
          } else {
            // Control console strip + circular porthole glass door
            parts.push({buf: rawBox(-hw + 0.01, hw - 0.01, y1 - 0.14, y1 - 0.01, hd + sep, hd + 0.012), slot: 'appliance_trim'});
            parts.push({buf: rawCylinder(0, y1 - 0.075, hd + 0.013, 0.028, 0.026, 0.020, 14, 'z'), slot: 'hardware'});
            const doorR = Math.min(w, unitH) * 0.34;
            const doorY = y0 + (unitH - 0.14) * 0.52;
            parts.push({buf: rawCylinder(0, doorY, hd + sep, doorR, doorR, 0.026, 22, 'z'), slot: 'appliance_trim'});
            parts.push({buf: rawCylinder(0, doorY, hd + 0.027, doorR * 0.74, doorR * 0.74, 0.012, 20, 'z'), slot: 'glass'});
          }
        };
        emitLaundryUnit(pedH, style === 'top-load' && !stacked);
        if (stacked) {
          emitLaundryUnit(unitH + 0.008, false);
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

  /** Emits architectural lighting fixture geometry and returns the light emitter center & exterior flag. */
  function emitLightFixtureParts(
    parts: TaggedPart[],
    opts: LightFixtureOptions,
    emissiveParts?: TaggedPart[],
  ): {emitterPos: [number, number, number]; isExterior: boolean} {
    const type: LightFixtureType = opts.type ?? 'linear-pendant';
    const segs = intNum(opts.segments, 18, 8, MAX_SEGS);
    const sep = 0.0005;
    const emTarget = emissiveParts ?? parts;
    let emitterPos: [number, number, number] = [0, -0.5, 0];
    let isExterior = false;

    if (type === 'recessed') {
      const shape = opts.shape ?? 'round';
      const trimless = opts.trimless === true;
      const dia = num(opts.diameter, 0.11, 0.04, 0.30);
      const r = dia * 0.5;
      if (shape === 'square') {
        if (!trimless) parts.push({buf: rawBox(-r - 0.012, r + 0.012, -0.004, 0.002, -r - 0.012, r + 0.012), slot: 'metal'});
        parts.push({buf: rawBox(-r, r, 0.0025, 0.045, -r, r), slot: 'metal'});
        emTarget.push({buf: rawBox(-r * 0.82, r * 0.82, -0.010, -0.0045, -r * 0.82, r * 0.82), slot: 'emissive'});
      } else {
        if (!trimless) parts.push({buf: rawCylinder(0, -0.004, 0, r + 0.012, r + 0.012, 0.006, segs, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, 0.0025, 0, r, r, 0.045, segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, -0.010, 0, r * 0.82, r * 0.82, 0.0055, segs, 'y'), slot: 'emissive'});
      }
      emitterPos = [0, -0.03, 0];
    } else if (type === 'linear-pendant') {
      const w = num(opts.width, 1.40, 0.45, 3.2);
      const drop = num(opts.dropLength, 0.85, 0.20, 2.5);
      const barH = num(opts.height, 0.036, 0.016, 0.10);
      const barD = num(opts.depth, 0.032, 0.016, 0.10);
      // Ceiling canopy + twin suspension cables
      const canW = Math.min(w * 0.5, 0.52);
      parts.push({buf: rawBox(-canW * 0.5, canW * 0.5, -0.022, 0, -0.04, 0.04), slot: 'metal'});
      const cableX = w * 0.36;
      for (const sx of [-1, 1]) {
        parts.push({buf: rawCylinder(sx * cableX, -drop + barH, 0, 0.0025, 0.0025, drop - barH - 0.0225, 8, 'y'), slot: 'metal'});
      }
      // Slim extruded aluminum housing + bottom frosted LED diffuser (>= 6 mm separation)
      parts.push({buf: rawBox(-w * 0.5, w * 0.5, -drop + 0.007, -drop + barH, -barD * 0.5, barD * 0.5), slot: 'metal'});
      emTarget.push({buf: rawBox(-w * 0.5 + 0.006, w * 0.5 - 0.006, -drop, -drop + 0.0065, -barD * 0.42, barD * 0.42), slot: 'emissive'});
      emitterPos = [0, -drop - 0.04, 0];
    } else if (type === 'pendant') {
      const shade = opts.shade ?? 'globe';
      const defDia =
        shade === 'ring'
          ? 0.60
          : shade === 'saucer'
            ? 0.56
            : shade === 'drum'
              ? 0.46
              : shade === 'lantern'
                ? 0.44
                : 0.24;
      const dia = num(opts.diameter, defDia, 0.08, 1.4);
      const drop = num(opts.dropLength, 0.90, 0.20, 2.8);
      const r = dia * 0.5;
      // Canopy + vertical suspension rod/cord
      parts.push({buf: rawCylinder(0, -0.024, 0, 0.06, 0.06, 0.024, segs, 'y'), slot: 'metal'});
      if (shade === 'ring') {
        const ringY = -drop;
        const oLoop = makePlanLoop(0, 0, r, r, 0, Math.max(24, segs));
        const iLoop = makePlanLoop(0, 0, Math.max(0.05, r - 0.026), Math.max(0.05, r - 0.026), 0, Math.max(24, segs));
        parts.push({buf: rawHollowBasin(oLoop, oLoop, iLoop, iLoop, ringY + 0.007, ringY + 0.013, ringY + 0.034, 0, 0), slot: 'metal'});
        emTarget.push({buf: rawHollowBasin(oLoop, oLoop, iLoop, iLoop, ringY, ringY + 0.002, ringY + 0.0065, 0, 0), slot: 'emissive'});
        // 3 suspension wires from canopy to ring
        for (let wi = 0; wi < 3; wi++) {
          const th = (wi / 3) * TAU;
          parts.push({
            buf: rawTube([[Math.cos(th) * 0.04, -0.025, Math.sin(th) * 0.04], [Math.cos(th) * (r - 0.012), ringY + 0.035, Math.sin(th) * (r - 0.012)]], 0.002, 6),
            slot: 'metal',
          });
        }
        emitterPos = [0, ringY - 0.04, 0];
      } else if (shade === 'globe') {
        parts.push({buf: rawCylinder(0, -drop + r + 0.02, 0, 0.004, 0.004, Math.max(0.05, drop - r - 0.045), 8, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop + r - 0.01, 0, 0.024, 0.016, 0.032, segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawSphere(0, -drop, 0, r, segs), slot: 'emissive'});
        emitterPos = [0, -drop, 0];
      } else if (shade === 'saucer') {
        // Wide low-profile spun saucer profile (upper crown + tapered lower skirt + bottom frosted diffuser)
        const shH = num(opts.height, 0.14, 0.06, 0.40);
        const midY = -drop + shH * 0.48;
        parts.push({buf: rawCylinder(0, -drop + shH, 0, 0.004, 0.004, Math.max(0.05, drop - shH - 0.025), 8, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, midY, 0, r, r * 0.22, shH * 0.52, segs, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop + 0.010, 0, r * 0.64, r, Math.max(0.015, midY - (-drop + 0.010)), segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, -drop, 0, r * 0.60, r * 0.60, 0.009, segs, 'y'), slot: 'emissive'});
        emitterPos = [0, -drop - 0.03, 0];
      } else if (shade === 'drum') {
        // Wide architectural drum shade with top/bottom trim rings + frosted lower diffuser
        const shH = num(opts.height, 0.22, 0.08, 0.55);
        parts.push({buf: rawCylinder(0, -drop + shH, 0, 0.004, 0.004, Math.max(0.05, drop - shH - 0.025), 8, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop + shH - 0.008, 0, r + 0.003, r + 0.003, 0.008, segs, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop + 0.010, 0, r, r, Math.max(0.02, shH - 0.018), segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, -drop, 0, r * 0.90, r * 0.90, 0.009, segs, 'y'), slot: 'emissive'});
        emitterPos = [0, -drop - 0.03, 0];
      } else if (shade === 'lantern') {
        // Ribbed paper/linen spheroid lantern with slim horizontal bamboo/wire ribs & metal collars
        const shH = num(opts.height, dia * 0.78, 0.14, 1.1);
        const ry = shH * 0.5;
        parts.push({buf: rawCylinder(0, -drop + ry + 0.012, 0, 0.004, 0.004, Math.max(0.05, drop - ry - 0.037), 8, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop + ry - 0.004, 0, r * 0.26, r * 0.22, 0.016, segs, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop - ry - 0.012, 0, r * 0.20, r * 0.24, 0.014, segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawSphere(0, -drop, 0, r, segs, ry, 0.035, 6), slot: 'emissive'});
        // 5 horizontal structural wireframe ribs around lantern latitudes
        const ribCount = 5;
        const ribSegs = Math.max(16, segs);
        for (let ri = 1; ri <= ribCount; ri++) {
          const phi = (ri / (ribCount + 1)) * PI;
          const rLat = r * Math.sin(phi) * 1.038 + 0.002;
          const yLat = -drop + ry * Math.cos(phi);
          const pts: [number, number, number][] = [];
          for (let j = 0; j <= ribSegs; j++) {
            const th = (j / ribSegs) * TAU;
            pts.push([Math.cos(th) * rLat, yLat, -Math.sin(th) * rLat]);
          }
          parts.push({buf: rawTube(pts, 0.0022, 6), slot: 'metal'});
        }
        emitterPos = [0, -drop, 0];
      } else if (shade === 'cylinder') {
        const shH = num(opts.height, 0.30, 0.10, 0.80);
        parts.push({buf: rawCylinder(0, -drop + shH, 0, 0.004, 0.004, Math.max(0.05, drop - shH - 0.025), 8, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop + 0.007, 0, r, r, shH - 0.007, segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, -drop, 0, r * 0.86, r * 0.86, 0.0065, segs, 'y'), slot: 'emissive'});
        emitterPos = [0, -drop - 0.03, 0];
      } else {
        // 'dome' | 'cone'
        const shH = num(opts.height, shade === 'cone' ? 0.26 : 0.18, 0.08, 0.60);
        parts.push({buf: rawCylinder(0, -drop + shH, 0, 0.004, 0.004, Math.max(0.05, drop - shH - 0.025), 8, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -drop + 0.008, 0, r, r * (shade === 'cone' ? 0.18 : 0.42), shH - 0.008, segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawSphere(0, -drop + 0.035, 0, Math.min(0.042, r * 0.45), 12), slot: 'emissive'});
        emitterPos = [0, -drop - 0.02, 0];
      }
    } else if (type === 'vanity-bar') {
      const orient = opts.orientation ?? 'horizontal';
      const len = num(opts.width, 0.76, 0.25, 2.0);
      const barR = 0.016;
      const proj = num(opts.depth, 0.075, 0.04, 0.16);
      if (orient === 'vertical') {
        parts.push({buf: rawBox(-0.024, 0.024, -0.06, 0.06, 0, 0.012), slot: 'metal'});
        parts.push({buf: rawBox(-0.012, 0.012, -0.012, 0.012, 0.0125, proj - barR - sep), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, -len * 0.5, proj, barR, barR, len, segs, 'y'), slot: 'emissive'});
        parts.push({buf: rawCylinder(0, -len * 0.5 - 0.016, proj, barR + 0.002, barR + 0.002, 0.0155, segs, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, len * 0.5 + sep, proj, barR + 0.002, barR + 0.002, 0.0155, segs, 'y'), slot: 'metal'});
      } else {
        parts.push({buf: rawBox(-0.06, 0.06, -0.024, 0.024, 0, 0.012), slot: 'metal'});
        parts.push({buf: rawBox(-0.012, 0.012, -0.012, 0.012, 0.0125, proj - barR - sep), slot: 'metal'});
        emTarget.push({buf: rawCylinder(-len * 0.5, 0, proj, barR, barR, len, segs, 'x'), slot: 'emissive'});
        parts.push({buf: rawCylinder(-len * 0.5 - 0.016, 0, proj, barR + 0.002, barR + 0.002, 0.0155, segs, 'x'), slot: 'metal'});
        parts.push({buf: rawCylinder(len * 0.5 + sep, 0, proj, barR + 0.002, barR + 0.002, 0.0155, segs, 'x'), slot: 'metal'});
      }
      emitterPos = [0, 0, proj + 0.04];
    } else if (type === 'sconce') {
      const style = opts.style ?? 'cylinder-updown';
      const h = num(opts.height, style === 'linear-vertical' ? 0.52 : 0.24, 0.10, 1.2);
      const proj = num(opts.depth, 0.10, 0.04, 0.24);
      parts.push({buf: rawCylinder(0, 0, 0, 0.045, 0.045, 0.012, segs, 'z'), slot: 'metal'});
      if (style === 'globe') {
        parts.push({buf: rawCylinder(0, 0, 0.0125, 0.009, 0.009, proj - 0.045, 10, 'z'), slot: 'metal'});
        emTarget.push({buf: rawSphere(0, 0.04, proj, 0.065, segs), slot: 'emissive'});
        emitterPos = [0, 0.04, proj];
      } else if (style === 'disc') {
        const r = num(opts.diameter, 0.24, 0.12, 0.50) * 0.5;
        emTarget.push({buf: rawCylinder(0, 0, 0.0125, r * 0.85, r * 0.85, 0.016, segs, 'z'), slot: 'emissive'});
        parts.push({buf: rawCylinder(0, 0, 0.029, r, r, 0.014, segs, 'z'), slot: 'metal'});
        emitterPos = [0, 0, 0.05];
      } else if (style === 'linear-vertical') {
        parts.push({buf: rawBox(-0.016, 0.016, -h * 0.5, h * 0.5, 0.0125, 0.036), slot: 'metal'});
        emTarget.push({buf: rawBox(-0.011, 0.011, -h * 0.5 + 0.012, h * 0.5 - 0.012, 0.0365, 0.050), slot: 'emissive'});
        emitterPos = [0, 0, 0.07];
      } else {
        // 'cylinder-updown'
        parts.push({buf: rawBox(-0.012, 0.012, -0.012, 0.012, 0.0125, proj - 0.034), slot: 'metal'});
        parts.push({buf: rawCylinder(0, -h * 0.5 + 0.006, proj, 0.034, 0.034, h - 0.012, segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, h * 0.5 - 0.0055, proj, 0.028, 0.028, 0.0055, segs, 'y'), slot: 'emissive'});
        emTarget.push({buf: rawCylinder(0, -h * 0.5, proj, 0.028, 0.028, 0.0055, segs, 'y'), slot: 'emissive'});
        emitterPos = [0, 0, proj];
      }
    } else if (type === 'under-cabinet-strip') {
      const w = num(opts.width, 0.60, 0.15, 2.4);
      parts.push({buf: rawBox(-w * 0.5, w * 0.5, -0.009, 0, -0.010, 0.010), slot: 'metal'});
      emTarget.push({buf: rawBox(-w * 0.5 + 0.005, w * 0.5 - 0.005, -0.0155, -0.0095, -0.007, 0.007), slot: 'emissive'});
      emitterPos = [0, -0.025, 0];
    } else if (type === 'track') {
      const w = num(opts.width, 1.50, 0.45, 3.6);
      const heads = intNum(opts.heads, 4, 1, 8);
      parts.push({buf: rawBox(-w * 0.5, w * 0.5, -0.024, 0, -0.018, 0.018), slot: 'metal'});
      for (let hi = 0; hi < heads; hi++) {
        const hx = heads === 1 ? 0 : -w * 0.42 + ((w * 0.84) * hi) / (heads - 1);
        parts.push({buf: rawBox(hx - 0.012, hx + 0.012, -0.056, -0.0245, -0.010, 0.010), slot: 'metal'});
        const headBody = rotateBufX(rawCylinder(0, 0, 0, 0.028, 0.028, 0.095, 12, 'y'), 0.45, 0, 0);
        translateBuf(headBody, hx, -0.13, -0.02);
        parts.push({buf: headBody, slot: 'metal'});
        const headLens = rotateBufX(rawCylinder(0, -0.006, 0, 0.023, 0.023, 0.0055, 12, 'y'), 0.45, 0, 0);
        translateBuf(headLens, hx, -0.13, -0.02);
        emTarget.push({buf: headLens, slot: 'emissive'});
      }
      emitterPos = [0, -0.16, 0.03];
    } else if (type === 'path-bollard') {
      // Exterior landscape path bollard grounded at y = 0 with louvered frosted light head
      isExterior = true;
      const shape = opts.shape ?? 'round';
      const h = num(opts.height, 0.72, 0.25, 1.4);
      const dia = num(opts.diameter, 0.13, 0.06, 0.30);
      const r = dia * 0.5;
      const baseH = 0.018;
      const headH = clamp(h * 0.22, 0.08, 0.22);
      const capH = 0.026;
      const bodyTop = h - headH - capH;
      const emitY0 = bodyTop + 0.0055;
      const emitY1 = h - capH - 0.0055;
      if (shape === 'square') {
        parts.push({buf: rawBox(-r - 0.016, r + 0.016, 0, baseH, -r - 0.016, r + 0.016), slot: 'metal'});
        parts.push({buf: rawBox(-r, r, baseH + sep, bodyTop, -r, r), slot: 'metal'});
        emTarget.push({buf: rawBox(-r * 0.84, r * 0.84, emitY0, emitY1, -r * 0.84, r * 0.84), slot: 'emissive'});
        // 3 open-center hollow square louver fins outside r * 0.86 so center cavity & PointLight stay unoccluded
        const oS = r * 0.99;
        const iS = r * 0.86;
        const oSq: [number, number][] = [[oS, oS], [oS, -oS], [-oS, -oS], [-oS, oS]];
        const iSq: [number, number][] = [[iS, iS], [iS, -iS], [-iS, -iS], [-iS, iS]];
        for (let li = 1; li <= 3; li++) {
          const ly = emitY0 + ((emitY1 - emitY0) * li) / 4;
          parts.push({buf: rawHollowRingY(oSq, oSq, iSq, iSq, ly - 0.004, ly + 0.004), slot: 'metal'});
        }
        parts.push({buf: rawBox(-r - 0.004, r + 0.004, h - capH, h, -r - 0.004, r + 0.004), slot: 'metal'});
      } else {
        parts.push({buf: rawCylinder(0, 0, 0, r + 0.016, r + 0.016, baseH, segs, 'y'), slot: 'metal'});
        parts.push({buf: rawCylinder(0, baseH + sep, 0, r, r, Math.max(0.05, bodyTop - baseH - sep), segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, emitY0, 0, r * 0.84, r * 0.84, Math.max(0.03, emitY1 - emitY0), segs, 'y'), slot: 'emissive'});
        // 3 open-center hollow annular louver rings outside r * 0.86 so center cavity & PointLight stay unoccluded
        const oLoop = makePlanLoop(0, 0, r * 0.99, r * 0.99, 0, segs);
        const iLoop = makePlanLoop(0, 0, r * 0.86, r * 0.86, 0, segs);
        for (let li = 1; li <= 3; li++) {
          const ly = emitY0 + ((emitY1 - emitY0) * li) / 4;
          parts.push({buf: rawHollowRingY(oLoop, oLoop, iLoop, iLoop, ly - 0.004, ly + 0.004), slot: 'metal'});
        }
        parts.push({buf: rawCylinder(0, h - capH, 0, r + 0.004, r + 0.004, capH, segs, 'y'), slot: 'metal'});
      }
      emitterPos = [0, (emitY0 + emitY1) * 0.5, 0];
    } else if (type === 'uplight') {
      // Exterior ground/tree landscape spotlight housing grounded at y = 0 with stake/base, swivel yoke & open-top angled cowl
      isExterior = true;
      const h = num(opts.height, 0.22, 0.10, 0.50);
      const dia = num(opts.diameter, 0.085, 0.04, 0.20);
      const r = dia * 0.5;
      // Ground base flange + riser + swivel U-yoke
      parts.push({buf: rawCylinder(0, 0, 0, r * 0.95, r * 0.95, 0.014, segs, 'y'), slot: 'metal'});
      parts.push({buf: rawCylinder(0, 0.0145, 0, 0.011, 0.011, 0.045, 10, 'y'), slot: 'metal'});
      const yokeY = 0.062;
      parts.push({buf: rawBox(-r - 0.010, r + 0.010, yokeY, yokeY + 0.010, -0.010, 0.010), slot: 'metal'});
      for (const sx of [-1, 1]) {
        parts.push({buf: rawBox(sx * (r + 0.003) - 0.005, sx * (r + 0.003) + 0.005, yokeY + 0.0105, yokeY + 0.052, -0.010, 0.010), slot: 'metal'});
      }
      // Tilted lamp barrel + open-top hollow glare-shield cowl + unobstructed recessed circular LED lens
      const barrelLen = Math.max(0.08, h * 0.56);
      const tilt = 0.42; // ~24 deg off vertical (+Y toward +Z)
      const pivY = yokeY + 0.046;
      const bodyBuf = rotateBufX(rawCylinder(0, -barrelLen * 0.35, 0, r, r, barrelLen, segs, 'y'), tilt, 0, 0);
      translateBuf(bodyBuf, 0, pivY, 0);
      parts.push({buf: bodyBuf, slot: 'metal'});
      // Open-top hollow cylindrical glare-shield shroud (inner radius > r * 0.82 leaves lens & beam completely unobstructed)
      const cowlY0 = barrelLen * 0.65 + 0.0005;
      const cowlY1 = cowlY0 + barrelLen * 0.28;
      const cowlOutBot = makePlanLoop(0, 0, r + 0.003, r + 0.003, 0, segs);
      const cowlOutTop = makePlanLoop(0, 0, r + 0.001, r + 0.001, 0, segs);
      const cowlInBot = makePlanLoop(0, 0, r * 0.86, r * 0.86, 0, segs);
      const cowlInTop = makePlanLoop(0, 0, r * 0.84, r * 0.84, 0, segs);
      const cowlBuf = rotateBufX(
        rawHollowRingY(cowlOutBot, cowlOutTop, cowlInBot, cowlInTop, cowlY0, cowlY1),
        tilt,
        0,
        0,
      );
      translateBuf(cowlBuf, 0, pivY, 0);
      parts.push({buf: cowlBuf, slot: 'metal'});
      // Circular recessed LED emitter lens seated inside the open hollow shroud (>= 6 mm above barrel top cap)
      const lensBuf = rotateBufX(
        rawCylinder(0, barrelLen * 0.65 + 0.006, 0, r * 0.78, r * 0.78, 0.006, segs, 'y'),
        tilt,
        0,
        0,
      );
      translateBuf(lensBuf, 0, pivY, 0);
      emTarget.push({buf: lensBuf, slot: 'emissive'});
      // Position PointLight cleanly past the shroud mouth (>= 0.98 * barrelLen along tilted barrel axis)
      emitterPos = [0, pivY + Math.cos(tilt) * barrelLen * 1.02, Math.sin(tilt) * barrelLen * 1.02];
    } else {
      // 'flush-mount'
      const style = opts.style ?? 'disc';
      const dia = num(opts.diameter, 0.36, 0.14, 0.90);
      const r = dia * 0.5;
      const fh = num(opts.height, style === 'drum' ? 0.13 : 0.045, 0.025, 0.25);
      if (style === 'ring') {
        const oLoop = makePlanLoop(0, 0, r, r, 0, Math.max(24, segs));
        const iLoop = makePlanLoop(0, 0, Math.max(0.05, r - 0.04), Math.max(0.05, r - 0.04), 0, Math.max(24, segs));
        parts.push({buf: rawHollowBasin(oLoop, oLoop, iLoop, iLoop, -fh + 0.008, -fh + 0.014, 0, 0, 0), slot: 'metal'});
        emTarget.push({buf: rawHollowBasin(oLoop, oLoop, iLoop, iLoop, -fh, -fh + 0.003, -fh + 0.0075, 0, 0), slot: 'emissive'});
      } else {
        parts.push({buf: rawCylinder(0, -fh + 0.010, 0, r, r, fh - 0.010, segs, 'y'), slot: 'metal'});
        emTarget.push({buf: rawCylinder(0, -fh, 0, r * 0.92, r * 0.92, 0.0095, segs, 'y'), slot: 'emissive'});
      }
      emitterPos = [0, -fh - 0.03, 0];
    }
    return {emitterPos, isExterior};
  }

  // --- 9c. LightFixtureGeometry ---
  class LightFixtureGeometry extends BufferGeometryBase {
    constructor(opts: LightFixtureOptions = {}) {
      super();
      vOpt('LightFixtureGeometry', opts, 'type style shade shape trimless orientation width height depth diameter dropLength heads segments', {type: _e21, shade: _e22, shape: 'round square', orientation: _e23}, this);
      const parts: TaggedPart[] = [];
      const meta = emitLightFixtureParts(parts, opts);
      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        this.userData = this.userData || {};
        this.userData.emitterPos = meta.emitterPos;
        this.userData.isExterior = meta.isExterior;
        this.userData.frames = meta.isExterior
          ? {
              base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
              top: {position: [0, bb.max.y, 0], normal: [0, 1, 0], up: [0, 0, 1]},
            }
          : {
              mount: {position: [0, 0, 0], normal: [0, 1, 0], up: [0, 0, 1]},
              bottom: {position: [0, bb.min.y, 0], normal: [0, -1, 0], up: [0, 0, 1]},
            };
      }
    }
  }

  // --- 9d. FireplaceGeometry ---
  class FireplaceGeometry extends BufferGeometryBase {
    constructor(opts: FireplaceOptions = {}) {
      super();
      vOpt('FireplaceGeometry', opts, 'style width height depth openingWidth openingHeight hearthDepth hearthHeight mantel embers', {style: 'linear-recessed corner-2sided peninsula-3sided traditional-mantel'}, this);
      const style: FireplaceStyle = opts.style ?? 'linear-recessed';
      const w = num(opts.width, style === 'traditional-mantel' ? 1.55 : 1.90, 0.80, 4.0);
      const h = num(opts.height, style === 'traditional-mantel' ? 1.32 : 1.20, 0.60, 3.2);
      const d = num(opts.depth, style === 'peninsula-3sided' ? 0.56 : 0.44, 0.24, 0.90);
      const openW = num(opts.openingWidth, style === 'traditional-mantel' ? w * 0.58 : w * 0.72, 0.40, w - 0.18);
      const openH = num(opts.openingHeight, style === 'traditional-mantel' ? 0.68 : 0.42, 0.24, h - 0.28);
      const hearthH = num(opts.hearthHeight, style === 'traditional-mantel' ? 0.08 : 0.36, 0.04, 0.65);
      const hearthD = num(opts.hearthDepth, style === 'linear-recessed' ? d + 0.14 : d + 0.22, d, d + 0.60);
      const sep = 0.0005;
      const hw = w * 0.5,
        hd = d * 0.5;
      const parts: TaggedPart[] = [];

      // Lower hearth / bench slab
      parts.push({buf: rawBox(-hw, hw, 0, hearthH, -hd, -hd + hearthD), slot: 'countertop'});

      const openY0 = hearthH + sep;
      const openY1 = Math.min(h - 0.12, openY0 + openH);
      const fireZ0 = -hd + 0.08;
      const fireZ1 = hd - 0.03;

      if (style === 'peninsula-3sided') {
        // Rear support pier + cantilevered top hood + 3-sided glass firebox
        const pierW = Math.max(0.24, w - openW);
        parts.push({buf: rawBox(-hw, -hw + pierW, openY0, h, -hd, hd), slot: 'tile'});
        parts.push({buf: rawBox(-hw + pierW + sep, hw, openY1 + sep, h, -hd, hd), slot: 'tile'});
        // Firebox floor + glowing embers + 3 glass faces
        const fx0 = -hw + pierW + 0.02,
          fx1 = hw - 0.03;
        parts.push({buf: rawBox(fx0, fx1, openY0 + 0.004, openY0 + 0.04, -hd + 0.04, hd - 0.04), slot: 'metal'});
        if (opts.embers !== false) {
          parts.push({buf: rawBox(fx0 + 0.04, fx1 - 0.04, openY0 + 0.041, openY0 + 0.08, -0.07, 0.07), slot: 'emissive'});
        }
        parts.push({buf: rawBox(fx0, fx1, openY0 + 0.042, openY1 - 0.004, hd - 0.018, hd - 0.008), slot: 'glass'});
        parts.push({buf: rawBox(fx0, fx1, openY0 + 0.042, openY1 - 0.004, -hd + 0.008, -hd + 0.018), slot: 'glass'});
        parts.push({buf: rawBox(hw - 0.018, hw - 0.008, openY0 + 0.042, openY1 - 0.004, -hd + 0.020, hd - 0.020), slot: 'glass'});
      } else if (style === 'corner-2sided') {
        const leftW = Math.max(0.22, w - openW);
        parts.push({buf: rawBox(-hw, -hw + leftW, openY0, h, -hd, hd), slot: 'tile'});
        parts.push({buf: rawBox(-hw + leftW + sep, hw, openY0, openY1, -hd, fireZ0), slot: 'metal'});
        parts.push({buf: rawBox(-hw + leftW + sep, hw, openY1 + sep, h, -hd, hd), slot: 'tile'});
        const fx0 = -hw + leftW + 0.02,
          fx1 = hw - 0.03;
        parts.push({buf: rawBox(fx0, fx1, openY0 + 0.004, openY0 + 0.04, fireZ0 + sep, hd - 0.04), slot: 'metal'});
        if (opts.embers !== false) {
          parts.push({buf: rawBox(fx0 + 0.05, fx1 - 0.05, openY0 + 0.041, openY0 + 0.08, fireZ0 + 0.06, hd - 0.10), slot: 'emissive'});
        }
        parts.push({buf: rawBox(fx0, fx1, openY0 + 0.042, openY1 - 0.004, hd - 0.016, hd - 0.006), slot: 'glass'});
        parts.push({buf: rawBox(hw - 0.016, hw - 0.006, openY0 + 0.042, openY1 - 0.004, fireZ0 + 0.012, hd - 0.018), slot: 'glass'});
      } else {
        // 'linear-recessed' or 'traditional-mantel'
        const sideW = Math.max(0.10, (w - openW) * 0.5);
        parts.push({buf: rawBox(-hw, -hw + sideW, openY0, openY1, -hd, hd), slot: 'tile'});
        parts.push({buf: rawBox(hw - sideW, hw, openY0, openY1, -hd, hd), slot: 'tile'});
        parts.push({buf: rawBox(-hw, hw, openY1 + sep, h, -hd, hd), slot: 'tile'});
        // Dark steel firebox back + bottom liner
        parts.push({buf: rawBox(-openW * 0.5 + sep, openW * 0.5 - sep, openY0, openY1, -hd, fireZ0), slot: 'metal'});
        parts.push({buf: rawBox(-openW * 0.5 + sep, openW * 0.5 - sep, openY0 + 0.004, openY0 + 0.042, fireZ0 + sep, fireZ1), slot: 'metal'});
        // Slim black steel firebox trim bezel
        const fT = 0.016;
        parts.push({buf: rawBox(-openW * 0.5 + sep, openW * 0.5 - sep, openY1 - fT, openY1, hd - 0.018, hd + 0.004), slot: 'metal'});
        if (opts.embers !== false) {
          parts.push({buf: rawBox(-openW * 0.42, openW * 0.42, openY0 + 0.043, openY0 + 0.085, fireZ0 + 0.05, fireZ1 - 0.06), slot: 'emissive'});
        }
        parts.push({buf: rawBox(-openW * 0.48, openW * 0.48, openY0 + 0.044, openY1 - fT - sep, hd - 0.012, hd - 0.004), slot: 'glass'});
        if (opts.mantel ?? style === 'traditional-mantel') {
          const mY = style === 'traditional-mantel' ? h - 0.12 : openY1 + 0.16;
          parts.push({buf: rawBox(-hw - 0.06, hw + 0.06, mY, mY + 0.085, hd + sep, hd + 0.22), slot: 'wood'});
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

  // --- 9e. ClosetSystemGeometry ---
  class ClosetSystemGeometry extends BufferGeometryBase {
    constructor(opts: ClosetSystemOptions = {}) {
      super();
      vOpt('ClosetSystemGeometry', opts, 'width height depth columns doorStyle hardware backing carcassInterior carcassExterior', {doorStyle: _e1, hardware: _e0}, this);
      const h = num(opts.height, 2.20, 1.20, 3.0);
      const d = num(opts.depth, 0.58, 0.32, 0.85);
      const pt = 0.019;
      const sep = 0.0005;
      const defDoorStyle: CabinetDoorStyle = opts.doorStyle ?? 'slab';
      const defHw: CabinetHardwareStyle = opts.hardware ?? 'edge';
      const extSlot =
        typeof opts.carcassExterior === 'string' && opts.carcassExterior.trim()
          ? opts.carcassExterior.trim()
          : 'cabinet_box';
      const intSlot =
        typeof opts.carcassInterior === 'string' && opts.carcassInterior.trim()
          ? opts.carcassInterior.trim()
          : 'cabinet_interior';
      const cols: readonly ClosetColumnSpec[] =
        Array.isArray(opts.columns) && opts.columns.length > 0
          ? opts.columns.slice(0, 10)
          : [
              {width: 0.90, sections: [{type: 'hanging-double'}]},
              {width: 0.70, sections: [{type: 'shelves', count: 4, height: 1.30}, {type: 'drawers', count: 4}]},
              {width: 0.80, sections: [{type: 'hanging-single', height: 1.50}, {type: 'shoe-rack', count: 3}]},
            ];
      const colWidths = cols.map((c) => num(c.width, 0.75, 0.32, 1.50));
      const totalW = colWidths.reduce((a, b) => a + b, 0) + pt * (cols.length + 1);
      const z0 = -d * 0.5,
        z1 = d * 0.5;
      const parts: TaggedPart[] = [];

      // Optional full back panel (interior finish slot)
      if (opts.backing !== false) {
        parts.push({buf: rawBox(-totalW * 0.5, totalW * 0.5, 0, h, z0, z0 + 0.012), slot: intSlot});
      }
      const bz0 = opts.backing !== false ? z0 + 0.013 : z0;
      let curX = -totalW * 0.5;
      // Leftmost exterior end panel
      parts.push({buf: rawBox(curX, curX + pt, 0, h, bz0, z1), slot: extSlot});
      curX += pt;

      for (let ci = 0; ci < cols.length; ci++) {
        const cw = colWidths[ci];
        const cx0 = curX + sep,
          cx1 = curX + cw - sep;
        // Top exterior cap & bottom interior deck
        parts.push({buf: rawBox(cx0, cx1, h - pt, h, bz0, z1), slot: extSlot});
        parts.push({buf: rawBox(cx0, cx1, 0.08, 0.08 + pt, bz0, z1), slot: intSlot});
        // Toe-kick under column
        parts.push({buf: rawBox(cx0, cx1, 0, 0.08 - sep, z1 - 0.08, z1 - 0.055), slot: 'toe_kick'});

        const secs = Array.isArray(cols[ci].sections) && cols[ci].sections!.length > 0
          ? cols[ci].sections!.slice(0, 6)
          : [{type: 'hanging-double' as const}];
        const usableY0 = 0.08 + pt + sep;
        const usableY1 = h - pt - sep;
        const usableH = usableY1 - usableY0;
        let fixedSum = 0;
        let flexCnt = 0;
        for (const s of secs) {
          if (s.height !== undefined && Number(s.height) > 0) fixedSum += Number(s.height);
          else flexCnt++;
        }
        const scale = fixedSum > usableH * 0.95 && fixedSum > 0 ? (usableH * 0.95) / fixedSum : 1;
        const flexH = flexCnt > 0 ? Math.max(0.15, (usableH - fixedSum * scale) / flexCnt) : 0;

        let curY = usableY1;
        for (let si = 0; si < secs.length; si++) {
          const sec = secs[si];
          const sh = sec.height !== undefined && Number(sec.height) > 0 ? Number(sec.height) * scale : flexH;
          const sy0 = Math.max(usableY0, curY - sh);
          const sy1 = curY;
          curY = sy0;
          if (si < secs.length - 1 && sy0 > usableY0 + 0.04) {
            parts.push({buf: rawBox(cx0, cx1, sy0 - pt * 0.5, sy0 + pt * 0.5, bz0, z1 - 0.004), slot: intSlot});
          }
          const bayY0 = sy0 + (si < secs.length - 1 ? pt * 0.5 + sep : 0);
          const bayY1 = sy1 - (si > 0 ? pt * 0.5 + sep : 0);
          const bayH = bayY1 - bayY0;
          if (bayH < 0.08) continue;

          if (sec.type === 'hanging-single') {
            const rodY = bayY1 - 0.075;
            parts.push({buf: rawCylinder(cx0 + 0.008, rodY, 0.02, 0.014, 0.014, cw - 0.018, 12, 'x'), slot: 'metal'});
            for (const fx of [cx0 + 0.002, cx1 - 0.010]) {
              parts.push({buf: rawBox(fx, fx + 0.008, rodY - 0.024, rodY + 0.024, -0.004, 0.044), slot: 'metal'});
            }
          } else if (sec.type === 'hanging-double') {
            const midY = (bayY0 + bayY1) * 0.5;
            parts.push({buf: rawBox(cx0, cx1, midY - pt * 0.5, midY + pt * 0.5, bz0, z1 - 0.004), slot: intSlot});
            for (const ry of [bayY1 - 0.07, midY - pt * 0.5 - 0.07]) {
              if (ry > bayY0 + 0.05) {
                parts.push({buf: rawCylinder(cx0 + 0.008, ry, 0.02, 0.014, 0.014, cw - 0.018, 12, 'x'), slot: 'metal'});
              }
            }
          } else if (sec.type === 'shelves') {
            const n = intNum(sec.count, Math.max(2, Math.round(bayH / 0.34)), 1, 8);
            for (let k = 1; k <= n; k++) {
              const y = bayY0 + (bayH * k) / (n + 1);
              parts.push({buf: rawBox(cx0, cx1, y - 0.009, y + 0.009, bz0, z1 - 0.006), slot: intSlot});
            }
          } else if (sec.type === 'shoe-rack') {
            const n = intNum(sec.count, Math.max(2, Math.round(bayH / 0.22)), 1, 8);
            for (let k = 0; k < n; k++) {
              const y = bayY0 + ((bayH - 0.08) * (k + 0.5)) / n + 0.04;
              // Angled shoe shelf + metallic heel fence lip
              const shBuf = rotateBufX(
                rawBox(cx0 + 0.004, cx1 - 0.004, -0.007, 0.007, -(d * 0.38), d * 0.38),
                0.22,
                0,
                0,
              );
              translateBuf(shBuf, 0, y, 0);
              parts.push({buf: shBuf, slot: intSlot});
              parts.push({buf: rawBox(cx0 + 0.004, cx1 - 0.004, y - 0.072, y - 0.046, z1 - 0.052, z1 - 0.040), slot: 'metal'});
            }
          } else if (sec.type === 'drawers') {
            const n = intNum(sec.count, Math.max(2, Math.round(bayH / 0.20)), 1, 6);
            const dh = bayH / n;
            const ds = sec.doorStyle ?? defDoorStyle;
            const hwStyle = sec.hardware ?? defHw;
            for (let k = 0; k < n; k++) {
              const dy0 = bayY0 + k * dh;
              const dy1 = dy0 + dh;
              emitFrontPanel(parts, cx0, cx1, dy0, dy1, z1 - 0.004, ds, 0.045, hwStyle, 'center', true, 'middle');
            }
          }
        }

        curX += cw;
        const isRightOuter = ci === cols.length - 1;
        parts.push({buf: rawBox(curX, curX + pt, 0, h, bz0, z1), slot: isRightOuter ? extSlot : intSlot});
        curX += pt;
      }

      finishGeom(this, parts);
      const bb = this.boundingBox;
      if (bb) {
        const yMid = (bb.min.y + bb.max.y) * 0.5;
        this.userData = this.userData || {};
        this.userData.frames = {
          back_bottom: {position: [0, bb.min.y, bb.min.z], normal: [0, 0, -1], up: [0, 1, 0]},
          back: {position: [0, yMid, -d * 0.5], normal: [0, 0, -1], up: [0, 1, 0]},
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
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
  // automatically enriched with THREE.ProceduralTexture wood grain, stone veining,
  // terrazzo, tile, and brushed-metal maps when three-live-procedural is loaded).
  interface FinishProcSpec {
    readonly preset: string;
    readonly color?: number;
    readonly color2?: number;
    readonly scale: number;
    readonly size?: number;
    readonly normalStrength?: number;
    readonly seed?: number;
    readonly repeat?: readonly [number, number];
    readonly rotation?: number;
    readonly buttJoints?: number;
  }
  interface FinishDef {
    readonly color: number;
    readonly roughness: number;
    readonly metalness?: number;
    readonly clearcoat?: number;
    readonly clearcoatRoughness?: number;
    readonly transparent?: boolean;
    readonly opacity?: number;
    readonly doubleSided?: boolean;
    readonly emissive?: number;
    readonly emissiveIntensity?: number;
    readonly physical?: boolean;
    readonly proc?: FinishProcSpec;
  }
  const FINISH_PRESETS: Readonly<Record<string, FinishDef>> = Object.freeze({
    // Metals (plumbing & cabinet hardware)
    'polished-chrome': Object.freeze({color: 0xe6eaef, metalness: 0.96, roughness: 0.08}),
    'brushed-nickel': Object.freeze({
      color: 0xc8c3ba, metalness: 0.88, roughness: 0.28,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 2}),
    }),
    'matte-black': Object.freeze({color: 0x1d1f23, metalness: 0.35, roughness: 0.52}),
    'brushed-brass': Object.freeze({
      color: 0xc9a85c, metalness: 0.90, roughness: 0.26,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 4}),
    }),
    'satin-brass': Object.freeze({
      color: 0xd4b66a, metalness: 0.92, roughness: 0.20,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 6}),
    }),
    'champagne-bronze': Object.freeze({
      color: 0xcbb68e, metalness: 0.86, roughness: 0.28,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 8}),
    }),
    'oil-rubbed-bronze': Object.freeze({color: 0x3b2e28, metalness: 0.72, roughness: 0.38}),
    'brushed-stainless': Object.freeze({
      color: 0xcfd5dc, metalness: 0.90, roughness: 0.24,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 10}),
    }),
    'gunmetal': Object.freeze({color: 0x474d56, metalness: 0.85, roughness: 0.30}),
    // Sanitary, sinks & tubs
    'porcelain-white': Object.freeze({color: 0xecedf0, metalness: 0.0, roughness: 0.12, clearcoat: 0.7, clearcoatRoughness: 0.08, physical: true}),
    'porcelain-matte-white': Object.freeze({color: 0xe3e5e9, metalness: 0.0, roughness: 0.42}),
    'porcelain-matte-black': Object.freeze({color: 0x202226, metalness: 0.05, roughness: 0.45}),
    'stainless-steel': Object.freeze({
      color: 0xd0d6dc, metalness: 0.92, roughness: 0.22,
      proc: Object.freeze({preset: 'brushedMetal', scale: 2, normalStrength: 0, seed: 12}),
    }),
    'fireclay-white': Object.freeze({color: 0xe9e6df, metalness: 0.0, roughness: 0.14, clearcoat: 0.65, clearcoatRoughness: 0.1, physical: true}),
    'cast-iron-enameled': Object.freeze({color: 0xecedf0, metalness: 0.0, roughness: 0.10, clearcoat: 0.8, clearcoatRoughness: 0.06, physical: true}),
    'composite-matte-black': Object.freeze({
      color: 0x26282c, metalness: 0.04, roughness: 0.62,
      proc: Object.freeze({preset: 'concrete', color: 0x303338, scale: 6, normalStrength: 0, seed: 59, repeat: Object.freeze([2.0, 2.0]) as readonly [number, number]}),
    }),
    'composite-stone': Object.freeze({
      color: 0xbcb8b0, metalness: 0.0, roughness: 0.55,
      proc: Object.freeze({preset: 'concrete', color: 0xc4c0b8, scale: 6, normalStrength: 0, seed: 53, repeat: Object.freeze([2.0, 2.0]) as readonly [number, number]}),
    }),
    'hammered-copper': Object.freeze({color: 0xb86b43, metalness: 0.88, roughness: 0.30}),
    'acrylic-white': Object.freeze({color: 0xe9ebef, metalness: 0.0, roughness: 0.16}),
    'solid-surface-matte': Object.freeze({color: 0xe2e1dc, metalness: 0.0, roughness: 0.36}),
    // Cabinetry & millwork
    'white-oak': Object.freeze({
      color: 0xc8ae88, metalness: 0.0, roughness: 0.54,
      proc: Object.freeze({preset: 'wood', color: 0xcab08a, scale: 11, size: 256, normalStrength: 0, seed: 11, repeat: Object.freeze([0.78, 0.48]) as readonly [number, number], rotation: PI * 0.5}),
    }),
    'walnut': Object.freeze({
      color: 0x7a573e, metalness: 0.0, roughness: 0.48,
      proc: Object.freeze({preset: 'wood', color: 0x825d42, scale: 10, size: 256, normalStrength: 0, seed: 23, repeat: Object.freeze([0.72, 0.48]) as readonly [number, number], rotation: PI * 0.5}),
    }),
    'maple-interior': Object.freeze({
      color: 0xdac29c, metalness: 0.0, roughness: 0.52,
      proc: Object.freeze({preset: 'wood', color: 0xdcc49e, scale: 12, size: 256, normalStrength: 0, seed: 37, repeat: Object.freeze([0.78, 0.52]) as readonly [number, number], rotation: PI * 0.5}),
    }),
    'matte-white': Object.freeze({color: 0xe4e6ea, metalness: 0.0, roughness: 0.55}),
    'satin-white': Object.freeze({color: 0xe8eaee, metalness: 0.0, roughness: 0.34}),
    'warm-gray': Object.freeze({color: 0x9c968e, metalness: 0.0, roughness: 0.52}),
    'shadow-reveal': Object.freeze({color: 0x7a756e, metalness: 0.0, roughness: 0.78}),
    'charcoal': Object.freeze({color: 0x30343b, metalness: 0.0, roughness: 0.52}),
    'sage-green': Object.freeze({color: 0x7d9282, metalness: 0.0, roughness: 0.50}),
    'navy': Object.freeze({color: 0x24344d, metalness: 0.0, roughness: 0.48}),
    // Stone & countertops
    'honed-marble': Object.freeze({
      color: 0xeeece7, metalness: 0.0, roughness: 0.34,
      proc: Object.freeze({preset: 'marble', color: 0xf1eee8, color2: 0x6f6c68, scale: 2, normalStrength: 0, seed: 5, repeat: Object.freeze([1.1, 1.1]) as readonly [number, number]}),
    }),
    'polished-marble': Object.freeze({
      color: 0xf3f1ec, metalness: 0.0, roughness: 0.14, clearcoat: 0.6, physical: true,
      proc: Object.freeze({preset: 'marble', color: 0xf5f3ee, color2: 0x64625e, scale: 2, normalStrength: 0, seed: 13, repeat: Object.freeze([1.1, 1.1]) as readonly [number, number]}),
    }),
    'white-quartz': Object.freeze({
      color: 0xf4f5f6, metalness: 0.0, roughness: 0.18,
      proc: Object.freeze({preset: 'marble', color: 0xf5f5f2, color2: 0xa2a4a6, scale: 3, normalStrength: 0, seed: 19, repeat: Object.freeze([1.4, 1.4]) as readonly [number, number]}),
    }),
    'soapstone': Object.freeze({
      color: 0x3b4045, metalness: 0.0, roughness: 0.44,
      proc: Object.freeze({preset: 'marble', color: 0x454a50, color2: 0xb2b8c0, scale: 2, normalStrength: 0, seed: 29, repeat: Object.freeze([1.2, 1.2]) as readonly [number, number]}),
    }),
    'concrete': Object.freeze({
      color: 0xa2a5a8, metalness: 0.0, roughness: 0.72,
      proc: Object.freeze({preset: 'concrete', color: 0xa6a9ac, scale: 4, normalStrength: 0.55, seed: 7, repeat: Object.freeze([1.5, 1.5]) as readonly [number, number]}),
    }),
    'butcher-block': Object.freeze({
      color: 0xb68652, metalness: 0.0, roughness: 0.44,
      proc: Object.freeze({preset: 'shiplap', color: 0xc8925a, color2: 0x865934, scale: 12, normalStrength: 0.18, buttJoints: 3, seed: 41, repeat: Object.freeze([1.4, 1.4]) as readonly [number, number]}),
    }),
    'terrazzo': Object.freeze({
      color: 0xe3dfd7, metalness: 0.0, roughness: 0.26,
      proc: Object.freeze({preset: 'terrazzo', color: 0xeae5dc, color2: 0x6f6a63, scale: 6, normalStrength: 0, seed: 3, repeat: Object.freeze([1.8, 1.8]) as readonly [number, number]}),
    }),
    // Glass, mirror, tile & emissive
    'clear-glass': Object.freeze({color: 0x9bd0e8, metalness: 0.05, roughness: 0.05, transparent: true, opacity: 0.16, doubleSided: false, physical: true}),
    'frosted-glass': Object.freeze({color: 0xe6eff4, metalness: 0.0, roughness: 0.45, transparent: true, opacity: 0.52, doubleSided: false, physical: true}),
    'reeded-glass': Object.freeze({color: 0xdcebf2, metalness: 0.04, roughness: 0.24, transparent: true, opacity: 0.44, doubleSided: false, physical: true}),
    'smoked-glass': Object.freeze({color: 0x3a424c, metalness: 0.06, roughness: 0.08, transparent: true, opacity: 0.38, doubleSided: false, physical: true}),
    'mirror': Object.freeze({color: 0xeaf2f8, metalness: 0.96, roughness: 0.04, physical: true}),
    'white-ceramic-tile': Object.freeze({
      color: 0xebedf0, metalness: 0.0, roughness: 0.22,
      proc: Object.freeze({preset: 'subwayTile', color: 0xebedf0, color2: 0x8d95a0, scale: 6, size: 256, normalStrength: 0.65, seed: 1, repeat: Object.freeze([1.5, 1.5]) as readonly [number, number]}),
    }),
    'matte-porcelain-tile': Object.freeze({
      color: 0xd6d2cb, metalness: 0.0, roughness: 0.56,
      proc: Object.freeze({preset: 'stackedTile', color: 0xd6d2cb, color2: 0x85817a, scale: 4, size: 256, normalStrength: 0.55, seed: 2, repeat: Object.freeze([1.5, 1.5]) as readonly [number, number]}),
    }),
    'hex-mosaic-tile': Object.freeze({
      color: 0xe8eaed, metalness: 0.0, roughness: 0.28,
      proc: Object.freeze({preset: 'hexTile', color: 0xe8eaed, color2: 0x8b929c, scale: 8, size: 256, normalStrength: 0.50, seed: 3, repeat: Object.freeze([1.6, 1.6]) as readonly [number, number]}),
    }),
    'herringbone-tile': Object.freeze({
      color: 0xe4e0d8, metalness: 0.0, roughness: 0.30,
      proc: Object.freeze({preset: 'herringbone', color: 0xe4e0d8, color2: 0x8e8980, scale: 8, size: 256, normalStrength: 0.50, seed: 4, repeat: Object.freeze([1.5, 1.5]) as readonly [number, number]}),
    }),
    'plaster-white': Object.freeze({
      color: 0xe6e2da, metalness: 0.0, roughness: 0.85,
      proc: Object.freeze({preset: 'stucco', color: 0xe6e2da, scale: 5, normalStrength: 0.35, seed: 9, repeat: Object.freeze([2.0, 2.0]) as readonly [number, number]}),
    }),
    'warm-led': Object.freeze({color: 0xfff3dc, metalness: 0.0, roughness: 0.2, emissive: 0xffe4b5, emissiveIntensity: 1.8}),
  });

  const SLOT_FALLBACKS: Record<string, readonly string[]> = {
    cabinet_box: ['cabinet_front'],
    cabinet_interior: ['cabinet_box', 'cabinet_front'],
    toe_kick: ['cabinet_box', 'cabinet_front'],
    reveal: ['channel'],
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
    reveal: 'shadow-reveal',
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
      if (def.doubleSided !== undefined) baseParams.doubleSided = def.doubleSided;
      if (def.emissive !== undefined) baseParams.emissive = def.emissive;
      if (def.emissiveIntensity !== undefined) baseParams.emissiveIntensity = def.emissiveIntensity;
    }
    if (overrides && typeof overrides === 'object') {
      Object.assign(baseParams, overrides);
    }
    // Automatically enrich textured presets (woods, marble/quartz/soapstone,
    // butcher block, terrazzo, concrete, tile, brushed metals) via
    // THREE.ProceduralTexture when three-live-procedural is loaded.
    const wantTextured = baseParams.textured !== false;
    const reqTexSize =
      typeof baseParams.textureSize === 'number' ? baseParams.textureSize : undefined;
    delete baseParams.textured;
    delete baseParams.textureSize;
    // tslint:disable-next-line:no-any
    let pt: any;
    if (wantTextured && def && def.proc && !baseParams.map) {
      try {
        if ('ProceduralTexture' in threeNs) {
          // tslint:disable-next-line:no-any
          pt = (threeNs as any).ProceduralTexture;
        }
      } catch {
        pt = undefined;
      }
    }
    if (
      wantTextured &&
      def &&
      def.proc &&
      !baseParams.map &&
      pt &&
      typeof pt.create === 'function'
    ) {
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
      if (p.buttJoints !== undefined) pOpts.buttJoints = p.buttJoints;
      try {
        const cacheKey = `${p.preset}|${pOpts.color}|${pOpts.color2 ?? ''}|${pOpts.roughness}|${pOpts.scale}|${pOpts.size}|${pOpts.normalStrength}|${pOpts.seed}|${p.repeat ? p.repeat.join(',') : ''}|${p.buttJoints ? 1 : 0}|${p.rotation ?? 0}`;
        // tslint:disable-next-line:no-any
        let maps: any = _procTexCache.get(cacheKey);
        if (!maps) {
          maps = pt.create(p.preset, pOpts);
          if (maps && typeof maps === 'object') {
            if (p.rotation) {
              const clones = new Map<unknown, unknown>();
              for (const mk of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
                const t = maps[mk];
                if (!t) continue;
                let c = clones.get(t);
                if (!c) {
                  c = typeof t.clone === 'function' ? t.clone() : t;
                  // tslint:disable-next-line:no-any
                  (c as any).rotation = p.rotation;
                  clones.set(t, c);
                }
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
          if (maps.roughnessMap) {
            baseParams.roughnessMap = maps.roughnessMap;
            baseParams.roughness = 1;
          }
          if (maps.metalnessMap) {
            // Keep metalnessMap paired with roughnessMap so _packPbr hits its zero-copy fast path.
            baseParams.metalnessMap = maps.metalnessMap;
            baseParams.metalness = def.metalness ?? 0;
          }
        }
      } catch {
        // Fall back gracefully to flat PBR color if a preset isn't registered.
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
    return vGrp('createCabinetGroup', options, 'type width height depth toeKickHeight toeKickDepth mountClearance construction overlay reveal baseStyle legHeight legInset doorStyle stilesWidth recessDepth fluteWidth fluteDepth mullions fronts drawers doors hardware doorHardware drawerHardware knobShape barProfile hardwareLength hardwarePosition apronCutoutHeight blindSide blindWidth armWidthX armWidthZ endPanels crownMolding lightRail backFronts backPanelStyle interiorShelves countertop name duration drawerExtension doorOpenAngleDeg hinge linkedDoors carcassMaterial frontMaterial', {type: _e6, construction: _e3, overlay: _e4, baseStyle: _e7, doorStyle: _e1, hardware: _e0, doorHardware: _e0, drawerHardware: _e0, knobShape: _e5, barProfile: 'round square', hardwarePosition: _e8, blindSide: 'left right', endPanels: _e2, backPanelStyle: _e9, hinge: 'left right'}, () => {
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

    // 0. Dedicated interactive 90° L-corner cabinet rig (`type === 'corner-l'`)
    if (type === 'corner-l') {
      const armX = num(opts.armWidthX, Math.max(w, 0.91), 0.65, 1.5);
      const armZ = num(opts.armWidthZ, armX, 0.65, 1.5);
      const lx0 = -armX * 0.5;
      const lx1 = armX * 0.5;
      const zBack = -d * 0.5;
      const zFront = zBack + armZ;
      const wingD = Math.min(d, armX * 0.65, armZ * 0.65);
      const lCarcass: TaggedPart[] = [];
      const lPoly: [number, number][] = [
        [lx0, zBack],
        [lx1, zBack],
        [lx1, zBack + wingD],
        [lx0 + wingD, zBack + wingD],
        [lx0 + wingD, zFront],
        [lx0, zFront],
      ];
      if (kickH > 0.005 && opts.baseStyle !== 'none') {
        const kOff = 0.06;
        const kPoly: [number, number][] = [
          [lx0 + 0.002, zBack + 0.002],
          [lx1 - 0.002, zBack + 0.002],
          [lx1 - 0.002, zBack + wingD - kOff],
          [lx0 + wingD - kOff, zBack + wingD - kOff],
          [lx0 + wingD - kOff, zFront - 0.002],
          [lx0 + 0.002, zFront - 0.002],
        ];
        lCarcass.push({buf: rawExtrudedPolyXZ(kPoly, mountClear, yBody0 - sep), slot: 'cabinet_box'});
      }
      lCarcass.push({buf: rawExtrudedPolyXZ(lPoly, yBody0, yBody1), slot: 'cabinet_box'});
      if (opts.countertop) {
        const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
        const ctT = num(ct.thickness, 0.038, 0.012, 0.12);
        const oh = num(ct.frontOverhang, 0.025, 0, 0.12);
        const ctPoly: [number, number][] = [
          [lx0, zBack],
          [lx1, zBack],
          [lx1, zBack + wingD + oh],
          [lx0 + wingD + oh, zBack + wingD + oh],
          [lx0 + wingD + oh, zFront],
          [lx0, zFront],
        ];
        lCarcass.push({buf: rawExtrudedPolyXZ(ctPoly, yBody1 + sep, yBody1 + sep + ctT), slot: 'countertop'});
      }

      const lRoot = new Group();
      lRoot.name = name;
      const lFrontMeta: CabinetInteractiveFrontInfo[] = [];
      const hwPos = resolveDoorHwPos(type, opts.hardwarePosition, yBody0, mountClear);

      // Inside wing A interactive door (+Z facing, hinged on right edge lx1)
      const doorALx0 = lx0 + wingD + 0.002;
      const doorALx1 = lx1;
      const hingeAX = r6(doorALx1 - 0.002);
      const hingeAZ = r6(zBack + wingD + 0.002);
      const aParts: TaggedPart[] = [];
      emitFrontPanel(aParts, doorALx0, doorALx1, yBody0, yBody1, zBack + wingD, doorStyle, stilesW, doorHw, 'left', false, hwPos, frontExtra);
      shiftParts(aParts, -hingeAX, 0, -hingeAZ);
      const doorAName = `${name}_door0`;
      const doorAGroup = new Group();
      doorAGroup.name = doorAName;
      doorAGroup.position.set(hingeAX, 0, hingeAZ);
      doorAGroup.add(partsToMesh(aParts, `${doorAName}_mesh`, doorMat));
      doorAGroup.userData.xr = {interact: 'door'};
      doorAGroup.userData.interactivity = {
        onSelect: [{action: 'toggleTransform', property: 'rotation', to: quatY(doorOpenDeg), duration}],
      };
      lRoot.add(doorAGroup);
      lFrontMeta.push({name: doorAName, kind: 'door', pivot: [hingeAX, 0, hingeAZ], openAngleDeg: doorOpenDeg});

      // Inside wing B interactive door (+X facing, hinged on front edge zFront)
      const wingBW = zFront - (zBack + wingD) - 0.002;
      if (wingBW > 0.05) {
        const bParts: TaggedPart[] = [];
        emitFrontPanel(bParts, -wingBW * 0.5, wingBW * 0.5, yBody0, yBody1, 0, doorStyle, stilesW, doorHw, 'right', false, hwPos, frontExtra);
        const bCz = (zBack + wingD + 0.002 + zFront) * 0.5;
        for (const bp of bParts) {
          rotateBufY(bp.buf, PI * 0.5, 0, 0);
          translateBuf(bp.buf, lx0 + wingD, 0, bCz);
        }
        const hingeBX = r6(lx0 + wingD + 0.002);
        const hingeBZ = r6(zFront - 0.002);
        shiftParts(bParts, -hingeBX, 0, -hingeBZ);
        const doorBName = `${name}_door1`;
        const doorBGroup = new Group();
        doorBGroup.name = doorBName;
        doorBGroup.position.set(hingeBX, 0, hingeBZ);
        doorBGroup.add(partsToMesh(bParts, `${doorBName}_mesh`, doorMat));
        doorBGroup.userData.xr = {interact: 'door'};
        doorBGroup.userData.interactivity = {
          onSelect: [{action: 'toggleTransform', property: 'rotation', to: quatY(-doorOpenDeg), duration}],
        };
        lRoot.add(doorBGroup);
        lFrontMeta.push({name: doorBName, kind: 'door', pivot: [hingeBX, 0, hingeBZ], openAngleDeg: -doorOpenDeg});
      }

      lRoot.add(partsToMesh(lCarcass, `${name}_carcass`, carcassMat));
      lRoot.userData.cabinet = {
        fronts: lFrontMeta,
        type: 'corner-l',
        width: armX,
        height: h,
        depth: d,
        armWidthX: armX,
        armWidthZ: armZ,
      };
      return lRoot;
    }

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

    // Blind corner panel split (`type === 'corner-blind'`)
    let frontX0 = x0;
    let frontX1 = x1;
    if (type === 'corner-blind' && frontX1 - frontX0 > 0.4) {
      const bw = num(opts.blindWidth, (frontX1 - frontX0) * 0.46, 0.2, (frontX1 - frontX0) - 0.25);
      if (opts.blindSide === 'right') {
        carcassParts.push({
          buf: rawBox(frontX1 - bw + 0.002, frontX1 - 0.002, yBody0 + 0.002, yBody1 - 0.002, z1 + 0.002, z1 + 0.018),
          slot: 'cabinet_front',
        });
        frontX1 -= bw;
      } else {
        carcassParts.push({
          buf: rawBox(frontX0 + 0.002, frontX0 + bw - 0.002, yBody0 + 0.002, yBody1 - 0.002, z1 + 0.002, z1 + 0.018),
          slot: 'cabinet_front',
        });
        frontX0 += bw;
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
      emitInteractiveFront(f, frontX0, frontX1, rowY0, rowY1);
    }

    if (opts.countertop) {
      const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
      emitCountertop(carcassParts, x0, x1, yBody1, z0, z1, ct, type === 'island');
    }

    root.add(partsToMesh(carcassParts, `${name}_carcass`, carcassMat));
    root.userData.cabinet = {fronts: frontMeta, width: w, height: h, depth: d};
    return root;
  });
  }

  // --- 11. Interactive Cabinet Run Rig (`createCabinetRunGroup`) ---
  let cabinetRunSeq = 0;
  function createCabinetRunGroup(
    options: CabinetRunOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    return vGrp('createCabinetRunGroup', options, 'name modules legs type height depth toeKickHeight toeKickDepth construction overlay baseStyle doorStyle stilesWidth hardware doorHardware drawerHardware knobShape barProfile hardwareLength hardwarePosition endPanels crownMolding lightRail countertop fillerWidth scribeLeft scribeRight align continuousToeKick duration linkedDoors', {type: _e6, construction: _e3, overlay: _e4, baseStyle: _e7, doorStyle: _e1, hardware: _e0, doorHardware: _e0, drawerHardware: _e0, knobShape: _e5, barProfile: 'round square', hardwarePosition: _e8, endPanels: _e2, align: 'center left'}, () => {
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
    const defaultFillerW = num(opts.fillerWidth, 0.075, 0.015, 0.4);
    const scribeL = opts.scribeLeft !== undefined ? num(opts.scribeLeft, 0, 0, 0.4) : 0;
    const scribeR = opts.scribeRight !== undefined ? num(opts.scribeRight, 0, 0, 0.4) : 0;
    const modsList: CabinetRunModuleSpec[] = [];
    if (scribeL > 1e-4) modsList.push({kind: 'filler', width: scribeL});
    for (const m of rawMods) modsList.push(m);
    if (scribeR > 1e-4) modsList.push({kind: 'filler', width: scribeR});

    const widths = modsList.map((m) => {
      const k = (m as {kind?: string})?.kind;
      if (k === 'end-panel') return num(m?.width, 0.02, 0.01, 0.12);
      if (k === 'filler') return num(m?.width, defaultFillerW, 0.015, 0.4);
      if (k === 'gap') return num(m?.width, 0.61, 0.15, 2.4);
      if (k === 'corner-l') return num(m?.width ?? (m as CabinetOptions)?.armWidthX, 0.91, 0.45, 2.4);
      if (k === 'corner-blind') return num(m?.width, 1.05, 0.60, 2.4);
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
    const tkSpans: Array<{x0: number; x1: number}> = [];
    const cornerWings: Array<{x0: number; x1: number; zFront: number}> = [];
    let spanStart = startX;
    let spanHasAny = false;
    let tkStart = startX;
    let tkHasAny = false;
    const useContTk =
      opts.continuousToeKick === true &&
      runType !== 'upper' &&
      runType !== 'bridge' &&
      runType !== 'floating' &&
      opts.baseStyle !== 'none' &&
      opts.baseStyle !== 'legs' &&
      opts.baseStyle !== 'tapered-legs';
    const contTkH = num(opts.toeKickHeight, 0.102, 0.02, 0.35);
    const contTkD = num(opts.toeKickDepth, 0.076, 0, maxDepth * 0.45);

    for (let i = 0; i < modsList.length; i++) {
      const m = (modsList[i] || {}) as CabinetRunModuleSpec;
      const mw = widths[i];
      const kind = (m as {kind?: string}).kind ?? 'cabinet';
      if (kind === 'gap') {
        if (tkHasAny && curX - tkStart > 0.02) tkSpans.push({x0: tkStart, x1: curX});
        tkStart = curX + mw;
        tkHasAny = false;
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
        tkHasAny = true;
        curX += mw;
        continue;
      }
      if (kind === 'end-panel') {
        if (tkHasAny && curX - tkStart > 0.02) tkSpans.push({x0: tkStart, x1: curX});
        tkStart = curX + mw;
        tkHasAny = false;
        const eh = num(m.height, maxTop, 0.15, 3.0);
        staticParts.push({
          buf: rawBox(curX + 0.0005, curX + mw - 0.0005, 0, eh, -maxDepth * 0.5, maxDepth * 0.5 + 0.02),
          slot: 'cabinet_front',
        });
        spanHasAny = true;
        curX += mw;
        continue;
      }
      const {kind: _dropKind, ...cm} = m as CabinetOptions & {kind?: string};
      const modType: CabinetType =
        kind === 'corner-l' || kind === 'corner-blind'
          ? kind
          : (cm.type ?? runType);
      const cab = createCabinetGroup(
        {
          ...cm,
          name: `${runName}_mod${i}`,
          type: modType,
          width: mw - 0.001,
          height: cm.height ?? opts.height,
          depth: cm.depth ?? opts.depth,
          toeKickHeight: useContTk ? contTkH : (cm.toeKickHeight ?? opts.toeKickHeight),
          toeKickDepth: cm.toeKickDepth ?? opts.toeKickDepth,
          construction: cm.construction ?? opts.construction,
          overlay: cm.overlay ?? opts.overlay,
          baseStyle: useContTk ? 'none' : (cm.baseStyle ?? opts.baseStyle),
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
      if (modType === 'corner-l') {
        const armZ = num(cm.armWidthZ, mw, 0.65, 1.5);
        const wingD = Math.min(md, mw * 0.65, armZ * 0.65);
        cornerWings.push({x0: curX, x1: curX + wingD, zFront: -md * 0.5 + armZ});
      }
      spanHasAny = true;
      tkHasAny = true;
      curX += mw;
    }
    if (spanHasAny && curX - spanStart > 0.02) ctSpans.push({x0: spanStart, x1: curX});
    if (tkHasAny && curX - tkStart > 0.02) tkSpans.push({x0: tkStart, x1: curX});
    if (useContTk && contTkH > 0.005) {
      const kZ1 = opts.baseStyle === 'plinth' ? maxDepth * 0.5 - 0.01 : maxDepth * 0.5 - contTkD;
      const kZ0 = runType === 'island' ? -maxDepth * 0.5 + (opts.baseStyle === 'plinth' ? 0.01 : contTkD) : -maxDepth * 0.5;
      if (kZ1 - kZ0 > 0.02) {
        for (const sp of tkSpans) {
          staticParts.push({
            buf: rawBox(sp.x0 + 0.001, sp.x1 - 0.001, 0, contTkH - 0.0005, kZ0, kZ1, 1, 1, true, true),
            slot: 'cabinet_box',
          });
        }
      }
    }

    const wantCt =
      opts.countertop !== false &&
      (runType === 'base' || runType === 'island' || runType === 'sink-base' || Boolean(opts.countertop));
    let ctTopY = maxTop;
    if (wantCt) {
      const ct: CountertopOptions = typeof opts.countertop === 'object' ? opts.countertop : {};
      const ctT = num(ct.thickness, 0.038, 0.012, 0.14);
      const frontOh = num(ct.frontOverhang, 0.025, 0, 0.15);
      for (const sp of ctSpans) {
        const topY = emitCountertop(staticParts, sp.x0, sp.x1, maxTop, -maxDepth * 0.5, maxDepth * 0.5, ct, runType === 'island');
        if (topY > ctTopY) ctTopY = topY;
      }
      const ctFrontZ = maxDepth * 0.5 + frontOh;
      for (const wing of cornerWings) {
        if (wing.zFront > ctFrontZ + 0.01) {
          staticParts.push({
            buf: rawBox(wing.x0, wing.x1 + frontOh, maxTop + 0.0005, maxTop + 0.0005 + ctT, ctFrontZ + 0.0005, wing.zFront),
            slot: 'countertop',
          });
        }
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
    root.userData.frames = {
      back_bottom: {position: [startX + totalW * 0.5, 0, -maxDepth * 0.5], normal: [0, 0, -1], up: [0, 1, 0]},
      back: {position: [startX + totalW * 0.5, ctTopY * 0.5, -maxDepth * 0.5], normal: [0, 0, -1], up: [0, 1, 0]},
      base: {position: [startX + totalW * 0.5, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
      left: {position: [startX, ctTopY * 0.5, 0], normal: [-1, 0, 0], up: [0, 1, 0]},
      right: {position: [startX + totalW, ctTopY * 0.5, 0], normal: [1, 0, 0], up: [0, 1, 0]},
      top: {position: [startX + totalW * 0.5, ctTopY, 0], normal: [0, 1, 0], up: [0, 0, 1]},
    };
    return root;
  });
  }

  // --- 12. Interactive Toilet Rig (`createToiletGroup`) ---
  let toiletSeq = 0;
  function createToiletGroup(
    options: ToiletGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    return vGrp('createToiletGroup', options, 'mount tank style bowlShape flush comfortHeight roughIn width depth seatHeight floorClearance tankHeight tankDepth lidAngleDeg plateHeight plateWidth plateHeightDim segments name duration lidOpenAngleDeg', {mount: 'floor wall-hung', tank: _e17, style: _e18, bowlShape: _e19, flush: _e20}, () => {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Interior.createToiletGroup needs THREE.Group and THREE.Mesh');
    }
    const opts: ToiletGroupOptions = options && typeof options === 'object' ? options : {};
    const tName =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Toilet${++toiletSeq}`;
    const duration = num(opts.duration, 0.45, 0.05, 5);
    const openDeg = num(opts.lidOpenAngleDeg, 88, 30, 100);

    const resolveGroupMat = (g: any): unknown => {
      if (materialSpec === undefined || materialSpec === null) return materials(g);
      if (typeof materialSpec === 'string') return createMaterial(materialSpec);
      if (isMaterialInstance(materialSpec) || Array.isArray(materialSpec)) return materialSpec;
      if (typeof materialSpec === 'object') return materials(g, materialSpec as InteriorMaterialSlotMap);
      return materialSpec;
    };

    const bodyParts: TaggedPart[] = [];
    const lidParts: TaggedPart[] = [];
    const meta = emitToiletParts(bodyParts, lidParts, opts);

    const root = new Group();
    root.name = tName;

    const bodyG = new BufferGeometryBase();
    finishGeom(bodyG, bodyParts);
    const bodyMesh = new Mesh(bodyG, resolveGroupMat(bodyG));
    bodyMesh.name = `${tName}_body`;
    root.add(bodyMesh);

    const lidGroup = new Group();
    lidGroup.name = `${tName}_lid`;
    const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
    lidGroup.position.set(0, r6(meta.hingeY), r6(meta.hingeZ));
    const half = (-openDeg * PI) / 360;
    lidGroup.userData.xr = {interact: 'door'};
    lidGroup.userData.interactivity = {
      onSelect: [
        {
          action: 'toggleTransform',
          property: 'rotation',
          to: [r6(Math.sin(half)), 0, 0, r6(Math.cos(half))],
          duration,
        },
      ],
    };
    const lidG = new BufferGeometryBase();
    finishGeom(lidG, lidParts);
    const lidMesh = new Mesh(lidG, resolveGroupMat(lidG));
    lidMesh.name = `${tName}_lid_mesh`;
    lidGroup.add(lidMesh);
    root.add(lidGroup);
    root.userData.toilet = {
      roughIn: meta.roughIn,
      seatHeight: meta.seatH,
      lidName: lidGroup.name,
      lidOpenAngleDeg: openDeg,
    };
    return root;
  });
  }

  // --- 13. Interactive Vanity Rig (`createVanityGroup`) ---
  let vanitySeq = 0;
  function createVanityGroup(
    options: VanityGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    return vGrp('createVanityGroup', options, 'width height depth mounting mountClearance toeKickHeight legHeight basins basinStyle basinShape basinWidth basinDepth basinHeight doorStyle stilesWidth hardware doorHardware drawerHardware knobShape barProfile hardwareLength construction overlay endPanels fronts countertop backsplashHeight faucet mirror name duration drawerExtension doorOpenAngleDeg linkedDoors', {mounting: _e10, basinStyle: _e11, basinShape: _e12, doorStyle: _e1, hardware: _e0, doorHardware: _e0, drawerHardware: _e0, knobShape: _e5, barProfile: 'round square', construction: _e3, overlay: _e4, endPanels: _e2}, () => {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Interior.createVanityGroup needs THREE.Group and THREE.Mesh');
    }
    const opts: VanityGroupOptions = options && typeof options === 'object' ? options : {};
    const vName =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Vanity${++vanitySeq}`;
    const basins = intNum(opts.basins, (opts.width ?? 1.22) >= 1.45 ? 2 : 1, 1, 2) as 1 | 2;
    const w = num(opts.width, basins === 2 ? 1.52 : 0.91, 0.45, 2.6);
    const h = num(opts.height, 0.86, 0.65, 1.05);
    const d = num(opts.depth, 0.56, 0.36, 0.72);
    const mounting = (opts.mounting ?? 'floor') as 'floor' | 'floating' | 'legs' | 'console';
    const clearance = mounting === 'floating' ? num(opts.mountClearance, 0.22, 0.08, 0.45) : 0;
    const ctThick = num(opts.countertop?.thickness, 0.032, 0.015, 0.14);
    const cabH = Math.max(0.28, h - clearance - ctThick);
    const duration = num(opts.duration, 0.45, 0.05, 5);
    const openDeg = num(opts.doorOpenAngleDeg, 95, 30, 135);
    const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

    const resolveGroupMat = (g: any): unknown => {
      if (materialSpec === undefined || materialSpec === null) return materials(g);
      if (typeof materialSpec === 'string') return createMaterial(materialSpec);
      if (isMaterialInstance(materialSpec) || Array.isArray(materialSpec)) return materialSpec;
      if (typeof materialSpec === 'object') return materials(g, materialSpec as InteriorMaterialSlotMap);
      return materialSpec;
    };

    const root = new Group();
    root.name = vName;
    const staticParts: TaggedPart[] = [];

    if (mounting === 'console') {
      emitVanityConsoleBase(staticParts, w, d, cabH, opts);
    } else {
      const fronts = resolveVanityFronts(opts, basins, w, cabH, mounting);
      const baseStyle: CabinetBaseStyle =
        mounting === 'floating' ? 'none' : mounting === 'legs' ? 'tapered-legs' : 'toe-kick';
      const cab = createCabinetGroup(
        {
          name: `${vName}_base`,
          type: mounting === 'floating' ? 'floating' : 'base',
          width: w,
          height: cabH,
          depth: d,
          mountClearance: clearance,
          baseStyle,
          toeKickHeight: mounting === 'floating' ? 0 : num(opts.toeKickHeight, 0.102, 0, cabH * 0.35),
          legHeight: mounting === 'legs' ? num(opts.legHeight, 0.15, 0.06, 0.30) : undefined,
          doorStyle: opts.doorStyle ?? (mounting === 'floating' ? 'slab' : 'shaker'),
          stilesWidth: opts.stilesWidth,
          hardware: opts.hardware ?? 'bar',
          doorHardware: opts.doorHardware,
          drawerHardware: opts.drawerHardware,
          knobShape: opts.knobShape,
          barProfile: opts.barProfile,
          hardwareLength: opts.hardwareLength,
          construction: opts.construction,
          overlay: opts.overlay,
          endPanels: opts.endPanels,
          fronts,
          countertop: false,
          duration,
          drawerExtension: opts.drawerExtension,
          doorOpenAngleDeg: openDeg,
          linkedDoors: opts.linkedDoors,
        },
        materialSpec,
      );
      root.add(cab);
    }

    const mo: VanityMirrorOptions | null =
      opts.mirror ? (typeof opts.mirror === 'object' ? opts.mirror : {}) : null;
    const isInteractiveMedCab = Boolean(mo && mo.medicineCabinet);
    const wantVanityPlanar = Boolean(
      mo &&
        mo.planarMirror &&
        !(typeof mo.planarMirror === 'object' && (mo.planarMirror as Record<string, unknown>)['enabled'] === false),
    );
    const wantVanityMirrorLighting = Boolean(mo && (mo.backlit || mo.frontLit) && mo.lighting !== false);
    const mirrorLightingSpec = wantVanityMirrorLighting
      ? {
          role: 'interior-lamp',
          emissivePeak: 1.8,
          duskThreshold: 10,
          ...(typeof mo?.lighting === 'object' && mo.lighting ? mo.lighting : {}),
        }
      : null;
    const delegateMirrorGroup = Boolean(mo && !isInteractiveMedCab && (wantVanityPlanar || wantVanityMirrorLighting));
    const upperMeta = emitVanityUpperParts(
      staticParts,
      opts,
      w,
      d,
      clearance + cabH,
      basins,
      isInteractiveMedCab || delegateMirrorGroup,
    );
    if (delegateMirrorGroup && mo) {
      const mGap = num(mo.gap, 0.14, 0.04, 0.5);
      const mH = num(mo.height, 0.86, 0.35, 1.6);
      const mD = num(mo.depth, 0.032, 0.012, 0.22);
      const mY0 = upperMeta.yCtTop + upperMeta.bsH + mGap;
      const mShape: VanityMirrorShape = mo.shape ?? 'rect';
      const mCount = intNum(mo.count, 1, 1, 2);
      const pairXs = mCount === 2 ? (basins === 2 ? upperMeta.basinXs : [-w * 0.25, w * 0.25]) : [0];
      const singleW =
        mCount === 2
          ? num(mo.width, Math.min(w * 0.43, mShape === 'round' ? mH : w * 0.43), 0.28, w * 0.48)
          : num(mo.width, mShape === 'round' ? Math.min(w * 0.92, mH) : w * 0.94, 0.30, w * 1.05);
      for (let mi = 0; mi < pairXs.length; mi++) {
        const mg = createMirrorGroup(
          {
            name: mCount === 2 ? `${vName}_mirror${mi}` : `${vName}_mirror`,
            shape: mShape,
            frame: mo.frame,
            backlit: mo.backlit,
            frontLit: mo.frontLit,
            recessed: mo.recessed,
            width: singleW,
            height: mH,
            depth: mD,
            planarMirror: mo.planarMirror,
            lighting: mo.lighting,
          },
          materialSpec,
        );
        mg.position.set(r6(pairXs[mi]), r6(mY0), r6(-d * 0.5));
        root.add(mg);
      }
    }

    const medCabDoors: string[] = [];
    if (isInteractiveMedCab && mo) {
      // Build real open-front medicine cabinet carcass + interior shelves + hinged interactive mirror door(s)
      const mGap = num(mo.gap, 0.14, 0.04, 0.5);
      const mH = num(mo.height, 0.86, 0.35, 1.6);
      const mD = num(mo.depth, 0.12, 0.08, 0.22);
      const mY0 = upperMeta.yCtTop + upperMeta.bsH + mGap;
      const mFrame = mo.frame ?? 'thin-metal';
      const mCount = intNum(mo.count, 1, 1, 2);
      const zWall = -d * 0.5 + 0.002 - (mo.recessed ? Math.max(0.01, mD - 0.018) : 0);
      const pairXs = mCount === 2 ? (basins === 2 ? upperMeta.basinXs : [-w * 0.25, w * 0.25]) : [0];
      const singleW =
        mCount === 2
          ? num(mo.width, w * 0.43, 0.28, w * 0.48)
          : num(mo.width, w * 0.94, 0.30, w * 1.05);
      const bt = 0.014;
      const sep = 0.0005;
      for (let mi = 0; mi < pairXs.length; mi++) {
        const mx = pairXs[mi];
        const x0 = mx - singleW * 0.5,
          x1 = mx + singleW * 0.5;
        const cabZ1 = zWall + mD - 0.018;
        if (mo.backlit && !mo.recessed) {
          const backLedG = new BufferGeometryBase();
          finishGeom(backLedG, [
            {buf: rawBox(x0 + 0.015, x1 - 0.015, mY0 + 0.015, mY0 + mH - 0.015, zWall, zWall + 0.008), slot: 'emissive'},
          ]);
          const backLedMesh = new Mesh(backLedG, resolveGroupMat(backLedG));
          backLedMesh.name = mCount === 2 ? `${vName}_mirror${mi}_backlit_led` : `${vName}_mirror_backlit_led`;
          if (mirrorLightingSpec) backLedMesh.userData.xr = {lighting: {...mirrorLightingSpec}};
          root.add(backLedMesh);
        }
        // Hollow medicine cabinet box (sides, top, bottom, back, 2 interior glass shelves)
        const cz0 = mo.backlit && !mo.recessed ? zWall + 0.009 : zWall;
        staticParts.push({buf: rawBox(x0, x0 + bt, mY0, mY0 + mH, cz0, cabZ1), slot: 'cabinet_box'});
        staticParts.push({buf: rawBox(x1 - bt, x1, mY0, mY0 + mH, cz0, cabZ1), slot: 'cabinet_box'});
        staticParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, mY0, mY0 + bt, cz0, cabZ1), slot: 'cabinet_box'});
        staticParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, mY0 + mH - bt, mY0 + mH, cz0, cabZ1), slot: 'cabinet_box'});
        staticParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, mY0 + bt + sep, mY0 + mH - bt - sep, cz0, cz0 + bt), slot: 'cabinet_box'});
        for (const frac of [0.33, 0.67]) {
          const sy = mY0 + bt + (mH - bt * 2) * frac;
          staticParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, sy - 0.004, sy + 0.004, cz0 + bt + sep, cabZ1 - 0.006), slot: 'glass'});
        }
        // Hinged mirror door leaf
        const rightHinged = mi % 2 === 1;
        const hingeX = r6(rightHinged ? x1 - 0.002 : x0 + 0.002);
        const hingeZ = r6(cabZ1 + 0.002);
        const dParts: TaggedPart[] = [];
        const dPlanarParts: TaggedPart[] = [];
        const dLedParts: TaggedPart[] = [];
        let zDoorFace = 0.015;
        const dcx = (x0 + x1) * 0.5 - hingeX;
        if (mFrame !== 'none') {
          const fw = mFrame === 'wood' ? 0.026 : 0.012;
          dParts.push({
            buf: rawBox(x0 - hingeX, x1 - hingeX, mY0, mY0 + mH, 0, 0.012),
            slot: mFrame === 'wood' ? 'cabinet_front' : 'mirror_frame',
          });
          zDoorFace = wantVanityPlanar ? 0.0185 : 0.018;
          if (wantVanityPlanar) {
            dPlanarParts.push({
              buf: rawPlanarPolyXY(makeMirrorLoopXY(dcx, mY0 + mH * 0.5, Math.max(0.04, singleW - fw * 2), Math.max(0.04, mH - fw * 2), 'rect', 24), zDoorFace),
              slot: 'mirror_glass',
            });
          } else {
            dParts.push({
              buf: rawBox(x0 - hingeX + fw, x1 - hingeX - fw, mY0 + fw, mY0 + mH - fw, 0.013, zDoorFace),
              slot: 'glass',
            });
          }
        } else if (wantVanityPlanar) {
          dParts.push({buf: rawBox(x0 - hingeX, x1 - hingeX, mY0, mY0 + mH, 0, 0.008), slot: 'mirror_frame'});
          zDoorFace = 0.016;
          dPlanarParts.push({
            buf: rawPlanarPolyXY(makeMirrorLoopXY(dcx, mY0 + mH * 0.5, singleW, mH, 'rect', 24), zDoorFace),
            slot: 'mirror_glass',
          });
        } else {
          dParts.push({buf: rawBox(x0 - hingeX, x1 - hingeX, mY0, mY0 + mH, 0, 0.015), slot: 'glass'});
        }
        if (mo.frontLit) {
          const ins = mFrame === 'wood' ? 0.042 : mFrame === 'thin-metal' ? 0.026 : 0.022;
          const bw = 0.014;
          const fx0 = x0 - hingeX + ins,
            fx1 = x1 - hingeX - ins;
          const fy0 = mY0 + ins,
            fy1 = mY0 + mH - ins;
          // Seated flush (0.5 mm) on mirror face with 5.5 mm depth => +Z clears zDoorFace by 6.0 mm (TL308-safe)
          const zLed0 = zDoorFace + 0.0005;
          const zLed1 = zDoorFace + 0.0060;
          const frontLedTarget = wantVanityPlanar ? dLedParts : dParts;
          if (fx1 - fx0 > bw * 2.5 && fy1 - fy0 > bw * 2.5) {
            frontLedTarget.push({buf: rawBox(fx0, fx1, fy1 - bw, fy1, zLed0, zLed1), slot: 'emissive'});
            frontLedTarget.push({buf: rawBox(fx0, fx1, fy0, fy0 + bw, zLed0, zLed1), slot: 'emissive'});
            frontLedTarget.push({buf: rawBox(fx0, fx0 + bw, fy0 + bw, fy1 - bw, zLed0, zLed1), slot: 'emissive'});
            frontLedTarget.push({buf: rawBox(fx1 - bw, fx1, fy0 + bw, fy1 - bw, zLed0, zLed1), slot: 'emissive'});
          }
        }
        const doorName = `${vName}_mirrorDoor${mi}`;
        const doorG = new BufferGeometryBase();
        finishGeom(doorG, dParts);
        const doorGroup = new Group();
        doorGroup.name = doorName;
        doorGroup.position.set(hingeX, 0, hingeZ);
        const swingDeg = rightHinged ? openDeg : -openDeg;
        const half = (swingDeg * PI) / 360;
        doorGroup.userData.xr = {interact: 'door'};
        doorGroup.userData.interactivity = {
          onSelect: [
            {
              action: 'toggleTransform',
              property: 'rotation',
              to: [0, r6(Math.sin(half)), 0, r6(Math.cos(half))],
              duration,
            },
          ],
        };
        const dMesh = new Mesh(doorG, resolveGroupMat(doorG));
        dMesh.name = `${doorName}_mesh`;
        if (mo.frontLit && !wantVanityPlanar && mirrorLightingSpec) {
          dMesh.userData.xr = {lighting: {...mirrorLightingSpec}};
        }
        doorGroup.add(dMesh);
        if (dPlanarParts.length > 0) {
          const dpG = new BufferGeometryBase();
          finishGeom(dpG, dPlanarParts);
          const dpMesh = new Mesh(dpG, resolveGroupMat(dpG));
          dpMesh.name = `${doorName}_mirror_glass`;
          dpMesh.userData.xr = {
            planarMirror: {
              maxDistance: 4.0,
              maxBounces: 2,
              occlusionCheck: true,
              resolution: 512,
              ...(typeof mo.planarMirror === 'object' && mo.planarMirror ? mo.planarMirror : {}),
            },
          };
          doorGroup.add(dpMesh);
        }
        if (dLedParts.length > 0) {
          const dlG = new BufferGeometryBase();
          finishGeom(dlG, dLedParts);
          const dlMesh = new Mesh(dlG, resolveGroupMat(dlG));
          dlMesh.name = `${doorName}_led`;
          if (mirrorLightingSpec) dlMesh.userData.xr = {lighting: {...mirrorLightingSpec}};
          doorGroup.add(dlMesh);
        }
        root.add(doorGroup);
        medCabDoors.push(doorName);
      }
    }

    if (staticParts.length > 0) {
      const g = new BufferGeometryBase();
      finishGeom(g, staticParts);
      const topMesh = new Mesh(g, resolveGroupMat(g));
      topMesh.name = `${vName}_top`;
      root.add(topMesh);
    }
    root.userData.vanity = {width: w, height: h, depth: d, basins, medicineCabinetDoors: medCabDoors};
    return root;
  });
  }

  // --- 14. Interactive Shower Enclosure Rig (`createShowerGroup`) ---
  let showerSeq = 0;
  function createShowerGroup(
    options: ShowerGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    return vGrp('createShowerGroup', options, 'width depth height curbHeight curbWidth glassThickness glassWidth layout doorType frameStyle gridCols gridRows drainStyle doorOpenAngle niche niches bench fixtureWall includeFixtures fixtures tubHeight name duration doorOpenAngleDeg', {layout: _e13, doorType: _e14, frameStyle: _e15, drainStyle: _e16, fixtureWall: 'left right back'}, () => {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Interior.createShowerGroup needs THREE.Group and THREE.Mesh');
    }
    const opts: ShowerGroupOptions = options && typeof options === 'object' ? options : {};
    const sName =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `Shower${++showerSeq}`;
    const duration = num(opts.duration, 0.55, 0.05, 5);
    const openDeg = num(opts.doorOpenAngleDeg, 88, 30, 125);
    const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

    const resolveGroupMat = (g: any): unknown => {
      if (materialSpec === undefined || materialSpec === null) return materials(g);
      if (typeof materialSpec === 'string') return createMaterial(materialSpec);
      if (isMaterialInstance(materialSpec) || Array.isArray(materialSpec)) return materialSpec;
      if (typeof materialSpec === 'object') return materials(g, materialSpec as InteriorMaterialSlotMap);
      return materialSpec;
    };

    const staticParts: TaggedPart[] = [];
    const doorParts: TaggedPart[] = [];
    const meta = emitShowerStaticAndDoor(staticParts, doorParts, opts);

    const root = new Group();
    root.name = sName;

    const staticG = new BufferGeometryBase();
    finishGeom(staticG, staticParts);
    const staticMesh = new Mesh(staticG, resolveGroupMat(staticG));
    staticMesh.name = `${sName}_enclosure`;
    root.add(staticMesh);

    if (doorParts.length > 0 && meta.doorKind !== 'none') {
      const doorG = new BufferGeometryBase();
      finishGeom(doorG, doorParts);
      const doorGroup = new Group();
      doorGroup.name = `${sName}_door`;
      doorGroup.position.set(r6(meta.pivot[0]), r6(meta.pivot[1]), r6(meta.pivot[2]));
      doorGroup.userData.xr = {interact: 'door'};
      if (meta.doorKind === 'sliding' || meta.doorKind === 'bypass-double') {
        const dx = r6(meta.doorKind === 'bypass-double' ? -Math.abs(meta.slideDist) : meta.slideDist);
        doorGroup.userData.interactivity = {
          onSelect: [
            {
              action: 'toggleTransform',
              property: 'translation',
              to: [dx, 0, 0],
              duration,
            },
          ],
        };
      } else {
        const half = (-openDeg * PI) / 360;
        doorGroup.userData.interactivity = {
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
      const doorMesh = new Mesh(doorG, resolveGroupMat(doorG));
      doorMesh.name = `${sName}_door_mesh`;
      doorGroup.add(doorMesh);
      root.add(doorGroup);
    }

    root.userData.shower = {
      doorType: meta.doorKind,
      doorName: doorParts.length > 0 && meta.doorKind !== 'none' ? `${sName}_door` : null,
    };
    return root;
  });
  }

  // --- 15. Architectural Light Fixture Rig (`createLightFixtureGroup`) ---
  let lightFixtureSeq = 0;
  function createLightFixtureGroup(
    options: LightFixtureGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    return vGrp('createLightFixtureGroup', options, 'type style shade shape trimless orientation width height depth diameter dropLength heads segments name light pointLight lighting', {type: _e21, shade: _e22, shape: 'round square', orientation: _e23}, () => {
    const Group = threeNs.Group;
    const Mesh = threeNs.Mesh;
    if (typeof Group !== 'function' || typeof Mesh !== 'function') {
      throw new TypeError('THREE.Interior.createLightFixtureGroup needs THREE.Group and THREE.Mesh');
    }
    const opts: LightFixtureGroupOptions = options && typeof options === 'object' ? options : {};
    const lName =
      typeof opts.name === 'string' && opts.name.trim()
        ? opts.name.trim().slice(0, 64)
        : `LightFixture${++lightFixtureSeq}`;
    const kelvinToHex = (k: number): number => {
      const t = clamp(k, 1800, 10000) / 100;
      const r = t <= 66 ? 255 : clamp(329.698727446 * Math.pow(t - 60, -0.1332047592), 0, 255);
      const g =
        t <= 66
          ? clamp(99.4708025861 * Math.log(t) - 161.1195681661, 0, 255)
          : clamp(288.1221695283 * Math.pow(t - 60, -0.0755148492), 0, 255);
      const b =
        t >= 66
          ? 255
          : t <= 19
            ? 0
            : clamp(138.5177312231 * Math.log(t - 10) - 305.0447927307, 0, 255);
      return ((Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)) >>> 0;
    };
    const resolveFixtureMat = (g: any, arrayFallbackIdx = 0): unknown => {
      if (materialSpec === undefined || materialSpec === null) return materials(g);
      if (typeof materialSpec === 'string') return createMaterial(materialSpec);
      if (Array.isArray(materialSpec)) {
        return materialSpec[arrayFallbackIdx] ?? materialSpec[materialSpec.length - 1] ?? materials(g);
      }
      if (isMaterialInstance(materialSpec)) return materialSpec;
      if (typeof materialSpec === 'object') return materials(g, materialSpec as InteriorMaterialSlotMap);
      return materialSpec;
    };

    const bodyParts: TaggedPart[] = [];
    const emissiveParts: TaggedPart[] = [];
    const meta = emitLightFixtureParts(bodyParts, opts, emissiveParts);
    const bodyG = new BufferGeometryBase();
    finishGeom(bodyG, bodyParts);

    const root = new Group();
    root.name = lName;
    const mesh = new Mesh(bodyG, resolveFixtureMat(bodyG, 0));
    mesh.name = `${lName}_body`;
    root.add(mesh);

    const isExterior = meta.isExterior;
    const wantLighting = opts.lighting !== false;
    const lightingTrait = wantLighting
      ? {
          role: isExterior ? 'exterior-lamp' : 'interior-lamp',
          emissivePeak: isExterior ? 3.0 : 2.5,
          duskThreshold: isExterior ? 2 : 10,
          ...(opts.lighting && typeof opts.lighting === 'object' ? opts.lighting : {}),
        }
      : null;

    if (emissiveParts.length > 0) {
      const emG = new BufferGeometryBase();
      finishGeom(emG, emissiveParts);
      const emMesh = new Mesh(emG, resolveFixtureMat(emG, 1));
      emMesh.name = `${lName}_emissive`;
      if (lightingTrait) {
        emMesh.userData.xr = {lighting: {...lightingTrait}};
      }
      // Attach under body so root.children remains [body] or [body, light]
      mesh.add(emMesh);
    }

    const emitterPos: [number, number, number] = meta.emitterPos;
    let attachedLight = false;
    const lightCfg = opts.pointLight !== undefined ? opts.pointLight : opts.light;
    if (lightCfg) {
      const lo = typeof lightCfg === 'object' ? lightCfg : {};
      const colorHex =
        typeof lo.color === 'number' && Number.isFinite(lo.color)
          ? lo.color >>> 0
          : kelvinToHex(num(lo.colorTempK, 2700, 1800, 10000));
      const intensity = num(lo.intensity, 1.5, 0.05, 50);
      const distance = num(lo.distance, 6.0, 0.5, 30);
      const decay = num(lo.decay, 2, 0, 4);
      const PointLightCtor = threeNs.PointLight;
      if (typeof PointLightCtor === 'function') {
        const pt = new PointLightCtor(colorHex, intensity, distance, decay);
        pt.name = `${lName}_light`;
        pt.position.set(emitterPos[0], emitterPos[1], emitterPos[2]);
        if (lo.castShadow === true) pt.castShadow = true;
        if (lightingTrait) {
          pt.userData = pt.userData || {};
          pt.userData.xr = {lighting: {...lightingTrait}};
        }
        root.add(pt);
        attachedLight = true;
      }
    }
    root.userData.lightFixture = {
      type: opts.type ?? 'linear-pendant',
      isExterior,
      emitterPos,
      hasLight: attachedLight,
    };
    return root;
  });
  }

  // --- 16. Standalone Mirror Rig (`createMirrorGroup`) ---
  let mirrorSeq = 0;
  function createMirrorGroup(
    options: MirrorGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    return vGrp(
      'createMirrorGroup',
      options,
      'shape frame backlit frontLit recessed medicineCabinet width height depth segments planarMirror lighting name duration doorOpenAngleDeg',
      {shape: _e24, frame: _e25},
      () => {
        const Group = threeNs.Group;
        const Mesh = threeNs.Mesh;
        if (typeof Group !== 'function' || typeof Mesh !== 'function') {
          throw new TypeError('THREE.Interior.createMirrorGroup needs THREE.Group and THREE.Mesh');
        }
        const opts: MirrorGroupOptions = options && typeof options === 'object' ? options : {};
        const mName =
          typeof opts.name === 'string' && opts.name.trim()
            ? opts.name.trim().slice(0, 64)
            : `Mirror${++mirrorSeq}`;
        const shape: VanityMirrorShape = opts.shape ?? 'rect';
        const frame = (opts.frame ?? (opts.backlit ? 'none' : 'thin-metal')) as
          | 'none'
          | 'thin-metal'
          | 'wood'
          | 'beveled';
        const medCab = opts.medicineCabinet === true;
        const backlit = opts.backlit === true;
        const frontLit = opts.frontLit === true;
        const recessed = opts.recessed === true;
        const mH = num(opts.height, 0.92, 0.25, 2.6);
        const mW = num(opts.width, shape === 'round' ? mH : 0.76, 0.25, 3.0);
        const mD = num(opts.depth, medCab ? 0.12 : 0.032, 0.008, 0.30);
        const segs = intNum(opts.segments, 24, 12, MAX_SEGS);
        const duration = num(opts.duration, 0.45, 0.05, 5);
        const openDeg = num(opts.doorOpenAngleDeg, 95, 30, 135);
        const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

        const wantPlanar = Boolean(
          opts.planarMirror &&
            !(typeof opts.planarMirror === 'object' && (opts.planarMirror as Record<string, unknown>)['enabled'] === false),
        );
        const planarSpec = wantPlanar
          ? {
              maxDistance: 4.0,
              maxBounces: 2,
              occlusionCheck: true,
              resolution: 512,
              ...(typeof opts.planarMirror === 'object' && opts.planarMirror ? opts.planarMirror : {}),
            }
          : null;
        const wantLighting = opts.lighting !== false;
        const lightingSpec = wantLighting
          ? {
              role: 'interior-lamp',
              emissivePeak: 1.8,
              duskThreshold: 10,
              ...(typeof opts.lighting === 'object' && opts.lighting ? opts.lighting : {}),
            }
          : null;

        const resolveGroupMat = (g: any, combinedSlots?: readonly string[]): unknown => {
          if (materialSpec === undefined || materialSpec === null) return materials(g);
          if (typeof materialSpec === 'string') return createMaterial(materialSpec);
          if (isMaterialInstance(materialSpec)) return materialSpec;
          if (Array.isArray(materialSpec)) {
            const subSlots: string[] = Array.isArray(g?.userData?.materialSlots) ? g.userData.materialSlots : [];
            const defaults = materials(g);
            const order = combinedSlots && combinedSlots.length > 0 ? combinedSlots : subSlots;
            const resolved = subSlots.map((slot, si) => {
              const ci = order.indexOf(slot);
              const raw =
                ci >= 0 && materialSpec[ci] !== undefined
                  ? materialSpec[ci]
                  : materialSpec[materialSpec.length - 1];
              if (raw === undefined || raw === null) return defaults[si];
              return isMaterialInstance(raw) ? raw : createMaterial(raw);
            });
            return resolved.length <= 1 ? (resolved[0] ?? defaults[0]) : resolved;
          }
          if (typeof materialSpec === 'object') return materials(g, materialSpec as InteriorMaterialSlotMap);
          return materialSpec;
        };

        const root = new Group();
        root.name = mName;
        let zGlassFront = mD;

        if (medCab) {
          // Hollow medicine cabinet box + interior glass shelves + hinged interactive mirror door
          const cabD = Math.max(0.08, mD);
          const zWall = 0.002 - (recessed ? Math.max(0.01, cabD - 0.018) : 0);
          const x0 = -mW * 0.5,
            x1 = mW * 0.5;
          const bt = 0.014;
          const sep = 0.0005;
          const cabZ1 = zWall + cabD - 0.018;
          const bodyParts: TaggedPart[] = [];
          const backLedParts: TaggedPart[] = [];
          if (backlit && !recessed) {
            backLedParts.push({
              buf: rawBox(x0 + 0.015, x1 - 0.015, 0.015, mH - 0.015, zWall, zWall + 0.008),
              slot: 'emissive',
            });
          }
          const cz0 = backlit && !recessed ? zWall + 0.009 : zWall;
          bodyParts.push({buf: rawBox(x0, x0 + bt, 0, mH, cz0, cabZ1), slot: 'cabinet_box'});
          bodyParts.push({buf: rawBox(x1 - bt, x1, 0, mH, cz0, cabZ1), slot: 'cabinet_box'});
          bodyParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, 0, bt, cz0, cabZ1), slot: 'cabinet_box'});
          bodyParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, mH - bt, mH, cz0, cabZ1), slot: 'cabinet_box'});
          bodyParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, bt + sep, mH - bt - sep, cz0, cz0 + bt), slot: 'cabinet_box'});
          for (const frac of [0.33, 0.67]) {
            const sy = bt + (mH - bt * 2) * frac;
            bodyParts.push({buf: rawBox(x0 + bt + sep, x1 - bt - sep, sy - 0.004, sy + 0.004, cz0 + bt + sep, cabZ1 - 0.006), slot: 'glass'});
          }
          const bodyG = new BufferGeometryBase();
          finishGeom(bodyG, bodyParts);

          // Hinged interactive door at left edge
          const hingeX = r6(x0 + 0.002);
          const hingeZ = r6(cabZ1 + 0.002);
          const doorGroup = new Group();
          doorGroup.name = `${mName}_door`;
          doorGroup.position.set(hingeX, 0, hingeZ);
          const half = (-openDeg * PI) / 360;
          doorGroup.userData.xr = {interact: 'door'};
          doorGroup.userData.interactivity = {
            onSelect: [
              {
                action: 'toggleTransform',
                property: 'rotation',
                to: [0, r6(Math.sin(half)), 0, r6(Math.cos(half))],
                duration,
              },
            ],
          };
          const dFrameParts: TaggedPart[] = [];
          const dGlassParts: TaggedPart[] = [];
          const dLedParts: TaggedPart[] = [];
          let zDoorFace = 0.016;
          const dx0 = x0 - hingeX,
            dx1 = x1 - hingeX;
          const dcx = (dx0 + dx1) * 0.5;
          if (frame !== 'none') {
            const fw = frame === 'wood' ? 0.026 : 0.012;
            dFrameParts.push({
              buf: rawBox(dx0, dx1, 0, mH, 0, 0.012),
              slot: frame === 'wood' ? 'cabinet_front' : 'mirror_frame',
            });
            zDoorFace = wantPlanar ? 0.0185 : 0.018;
            if (wantPlanar) {
              dGlassParts.push({
                buf: rawPlanarPolyXY(makeMirrorLoopXY(dcx, mH * 0.5, Math.max(0.04, mW - fw * 2), Math.max(0.04, mH - fw * 2), 'rect', segs), zDoorFace),
                slot: 'mirror_glass',
              });
            } else {
              dFrameParts.push({buf: rawBox(dx0 + fw, dx1 - fw, fw, mH - fw, 0.013, zDoorFace), slot: 'mirror_glass'});
            }
          } else {
            if (wantPlanar) {
              dFrameParts.push({buf: rawBox(dx0, dx1, 0, mH, 0, 0.008), slot: 'mirror_frame'});
              zDoorFace = 0.016;
              dGlassParts.push({
                buf: rawPlanarPolyXY(makeMirrorLoopXY(dcx, mH * 0.5, mW, mH, 'rect', segs), zDoorFace),
                slot: 'mirror_glass',
              });
            } else {
              dFrameParts.push({buf: rawBox(dx0, dx1, 0, mH, 0, zDoorFace), slot: 'mirror_glass'});
            }
          }
          dFrameParts.push({buf: rawBox(dcx - 0.03, dcx + 0.03, -0.006, -0.0005, 0.004, 0.016), slot: 'metal'});
          if (frontLit) {
            const ins = frame === 'wood' ? 0.042 : frame === 'thin-metal' ? 0.026 : 0.022;
            const bw = 0.014;
            const fx0 = dx0 + ins,
              fx1 = dx1 - ins;
            const fy0 = ins,
              fy1 = mH - ins;
            // Seated flush (0.5 mm) against mirror face with 5.5 mm depth => +Z clears zDoorFace by 6.0 mm (TL308-safe)
            const zLed0 = zDoorFace + 0.0005;
            const zLed1 = zDoorFace + 0.0060;
            if (fx1 - fx0 > bw * 2.5 && fy1 - fy0 > bw * 2.5) {
              dLedParts.push({buf: rawBox(fx0, fx1, fy1 - bw, fy1, zLed0, zLed1), slot: 'emissive'});
              dLedParts.push({buf: rawBox(fx0, fx1, fy0, fy0 + bw, zLed0, zLed1), slot: 'emissive'});
              dLedParts.push({buf: rawBox(fx0, fx0 + bw, fy0 + bw, fy1 - bw, zLed0, zLed1), slot: 'emissive'});
              dLedParts.push({buf: rawBox(fx1 - bw, fx1, fy0 + bw, fy1 - bw, zLed0, zLed1), slot: 'emissive'});
            }
          }
          const dFrameG = new BufferGeometryBase();
          finishGeom(dFrameG, dFrameParts);
          const dGlassG = dGlassParts.length > 0 ? new BufferGeometryBase() : null;
          if (dGlassG) finishGeom(dGlassG, dGlassParts);
          const dLedG = dLedParts.length > 0 ? new BufferGeometryBase() : null;
          if (dLedG) finishGeom(dLedG, dLedParts);
          const backLedG = backLedParts.length > 0 ? new BufferGeometryBase() : null;
          if (backLedG) finishGeom(backLedG, backLedParts);

          const combinedSlots: string[] = [];
          for (const g of [bodyG, dFrameG, dGlassG, dLedG, backLedG]) {
            const sl: string[] = Array.isArray(g?.userData?.materialSlots) ? g.userData.materialSlots : [];
            for (const s of sl) {
              if (!combinedSlots.includes(s)) combinedSlots.push(s);
            }
          }
          if (backLedG) {
            const backLedMesh = new Mesh(backLedG, resolveGroupMat(backLedG, combinedSlots));
            backLedMesh.name = `${mName}_backlit_led`;
            if (lightingSpec) backLedMesh.userData.xr = {lighting: {...lightingSpec}};
            root.add(backLedMesh);
          }
          const bodyMesh = new Mesh(bodyG, resolveGroupMat(bodyG, combinedSlots));
          bodyMesh.name = `${mName}_body`;
          root.add(bodyMesh);
          const dFrameMesh = new Mesh(dFrameG, resolveGroupMat(dFrameG, combinedSlots));
          dFrameMesh.name = `${mName}_door_frame`;
          doorGroup.add(dFrameMesh);
          if (dGlassG) {
            const dGlassMesh = new Mesh(dGlassG, resolveGroupMat(dGlassG, combinedSlots));
            dGlassMesh.name = `${mName}_mirror_glass`;
            if (planarSpec) dGlassMesh.userData.xr = {planarMirror: {...planarSpec}};
            doorGroup.add(dGlassMesh);
          }
          if (dLedG) {
            const dLedMesh = new Mesh(dLedG, resolveGroupMat(dLedG, combinedSlots));
            dLedMesh.name = `${mName}_led`;
            if (lightingSpec) dLedMesh.userData.xr = {lighting: {...lightingSpec}};
            doorGroup.add(dLedMesh);
          }
          root.add(doorGroup);
          zGlassFront = hingeZ + zDoorFace;
        } else {
          const bodyParts: TaggedPart[] = [];
          const glassParts: TaggedPart[] = [];
          const ledParts: TaggedPart[] = [];
          const splitLed = backlit || frontLit;
          const info = emitMirrorParts(
            bodyParts,
            0,
            0,
            0,
            mW,
            mH,
            mD,
            shape,
            frame,
            backlit,
            false,
            segs,
            frontLit,
            recessed,
            'mirror_glass',
            {
              glassParts: wantPlanar ? glassParts : undefined,
              ledParts: splitLed ? ledParts : undefined,
              planarGlass: wantPlanar,
            },
          );
          zGlassFront = info.zGlassFront;
          const bodyG = bodyParts.length > 0 ? new BufferGeometryBase() : null;
          if (bodyG) finishGeom(bodyG, bodyParts);
          const glassG = glassParts.length > 0 ? new BufferGeometryBase() : null;
          if (glassG) finishGeom(glassG, glassParts);
          const ledG = ledParts.length > 0 ? new BufferGeometryBase() : null;
          if (ledG) finishGeom(ledG, ledParts);
          const combinedSlots: string[] = [];
          for (const g of [bodyG, glassG, ledG]) {
            const sl: string[] = Array.isArray(g?.userData?.materialSlots) ? g.userData.materialSlots : [];
            for (const s of sl) {
              if (!combinedSlots.includes(s)) combinedSlots.push(s);
            }
          }
          if (bodyG) {
            const bodyMesh = new Mesh(bodyG, resolveGroupMat(bodyG, combinedSlots));
            bodyMesh.name = `${mName}_body`;
            root.add(bodyMesh);
          }
          if (glassG) {
            const glassMesh = new Mesh(glassG, resolveGroupMat(glassG, combinedSlots));
            glassMesh.name = `${mName}_mirror_glass`;
            if (planarSpec) glassMesh.userData.xr = {planarMirror: {...planarSpec}};
            root.add(glassMesh);
          }
          if (ledG) {
            const ledMesh = new Mesh(ledG, resolveGroupMat(ledG, combinedSlots));
            ledMesh.name = `${mName}_led`;
            if (lightingSpec) ledMesh.userData.xr = {lighting: {...lightingSpec}};
            root.add(ledMesh);
          }
        }

        root.userData.mirror = {
          width: mW,
          height: mH,
          depth: mD,
          shape,
          frame,
          planarMirror: wantPlanar,
          medicineCabinet: medCab,
          zGlassFront,
        };
        return root;
      },
    );
  }

  // --- 17. Bath Accessory Rig (`createBathAccessoryGroup`) ---
  let bathAccessorySeq = 0;
  function createBathAccessoryGroup(
    options: BathAccessoryGroupOptions = {},
    materialSpec?: unknown,
    // tslint:disable-next-line:no-any
  ): any {
    return vGrp(
      'createBathAccessoryGroup',
      options,
      'type profile width height projection bars shelfSlot ledStrip lighting segments name',
      {
        type: 'towel-bar heated-towel-rail towel-ring tp-holder robe-hook grab-bar floating-shelf',
        profile: 'round square',
        shelfSlot: 'glass wood metal',
        ledStrip: _e26,
      },
      () => {
        const Group = threeNs.Group;
        const Mesh = threeNs.Mesh;
        if (typeof Group !== 'function' || typeof Mesh !== 'function') {
          throw new TypeError('THREE.Interior.createBathAccessoryGroup needs THREE.Group and THREE.Mesh');
        }
        const opts: BathAccessoryGroupOptions = options && typeof options === 'object' ? options : {};
        const aName =
          typeof opts.name === 'string' && opts.name.trim()
            ? opts.name.trim().slice(0, 64)
            : `BathAccessory${++bathAccessorySeq}`;
        const resolveGroupMat = (g: any, combinedSlots?: readonly string[]): unknown => {
          if (materialSpec === undefined || materialSpec === null) return materials(g);
          if (typeof materialSpec === 'string') return createMaterial(materialSpec);
          if (isMaterialInstance(materialSpec)) return materialSpec;
          if (Array.isArray(materialSpec)) {
            const subSlots: string[] = Array.isArray(g?.userData?.materialSlots) ? g.userData.materialSlots : [];
            const defaults = materials(g);
            const order = combinedSlots && combinedSlots.length > 0 ? combinedSlots : subSlots;
            const resolved = subSlots.map((slot, si) => {
              const ci = order.indexOf(slot);
              const raw =
                ci >= 0 && materialSpec[ci] !== undefined
                  ? materialSpec[ci]
                  : materialSpec[materialSpec.length - 1];
              if (raw === undefined || raw === null) return defaults[si];
              return isMaterialInstance(raw) ? raw : createMaterial(raw);
            });
            return resolved.length <= 1 ? (resolved[0] ?? defaults[0]) : resolved;
          }
          if (typeof materialSpec === 'object') return materials(g, materialSpec as InteriorMaterialSlotMap);
          return materialSpec;
        };

        const bodyParts: TaggedPart[] = [];
        const ledParts: TaggedPart[] = [];
        emitBathAccessoryParts(bodyParts, opts, ledParts);

        const bodyG = bodyParts.length > 0 ? new BufferGeometryBase() : null;
        if (bodyG) finishGeom(bodyG, bodyParts);
        const ledG = ledParts.length > 0 ? new BufferGeometryBase() : null;
        if (ledG) finishGeom(ledG, ledParts);
        const combinedSlots: string[] = [];
        for (const g of [bodyG, ledG]) {
          const sl: string[] = Array.isArray(g?.userData?.materialSlots) ? g.userData.materialSlots : [];
          for (const s of sl) {
            if (!combinedSlots.includes(s)) combinedSlots.push(s);
          }
        }

        const root = new Group();
        root.name = aName;
        if (bodyG) {
          const bodyMesh = new Mesh(bodyG, resolveGroupMat(bodyG, combinedSlots));
          bodyMesh.name = `${aName}_body`;
          root.add(bodyMesh);
        }
        if (ledG) {
          const ledMesh = new Mesh(ledG, resolveGroupMat(ledG, combinedSlots));
          ledMesh.name = `${aName}_led`;
          if (opts.lighting !== false) {
            ledMesh.userData.xr = {
              lighting: {
                role: 'interior-lamp',
                emissivePeak: 1.8,
                duskThreshold: 10,
                ...(opts.lighting && typeof opts.lighting === 'object' ? opts.lighting : {}),
              },
            };
          }
          root.add(ledMesh);
        }
        root.userData.bathAccessory = {
          type: opts.type ?? 'towel-bar',
          ledStrip: opts.ledStrip ?? 'none',
          hasLed: ledParts.length > 0,
        };
        return root;
      },
    );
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
    createToiletGroup,
    createVanityGroup,
    createMirrorGroup,
    createBathAccessoryGroup,
    createShowerGroup,
    createLightFixtureGroup,
    CabinetGeometry,
    CabinetRunGeometry,
    CountertopGeometry,
    MirrorGeometry,
    VanityGeometry,
    ShowerEnclosureGeometry,
    TubGeometry,
    ToiletGeometry,
    BathAccessoryGeometry,
    SinkGeometry,
    FaucetGeometry,
    FinishZoneGeometry,
    ApplianceGeometry,
    LightFixtureGeometry,
    FireplaceGeometry,
    ClosetSystemGeometry,
  };

  for (const Ctor of [
    CabinetGeometry,
    CabinetRunGeometry,
    CountertopGeometry,
    MirrorGeometry,
    VanityGeometry,
    ShowerEnclosureGeometry,
    TubGeometry,
    ToiletGeometry,
    BathAccessoryGeometry,
    SinkGeometry,
    FaucetGeometry,
    FinishZoneGeometry,
    ApplianceGeometry,
    LightFixtureGeometry,
    FireplaceGeometry,
    ClosetSystemGeometry,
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
