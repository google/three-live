/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Science / Chemistry / Math Domain Kit
 * (`scienceKitPlugin` / `THREE.Science`).
 *
 * Self-contained watertight 2-manifold `BufferGeometry` generators for molecular
 * chemistry, crystallography, multivariable calculus, differential geometry,
 * physics vector fields, and structural biology:
 * - `elementSpec` (41 IUPAC elements: atomic number, covalent/vdW radii in Å, CPK hex color)
 * - `MoleculeGeometry` (ball-and-stick, space-filling, and licorice molecules incl. `caffeine` & `cyclohexane` chair)
 * - `CrystalLatticeGeometry` (`'sc' | 'bcc' | 'fcc' | 'hcp' | 'diamond' | 'nacl' | 'graphene' | 'perovskite'`)
 * - `AtomicOrbitalGeometry` (`'1s' | '2px' | '2py' | '2pz' | '3dz2' | '3dx2-y2' | '3dxz'` dual-phase lobes)
 * - `OpticalElementGeometry` (`'biconvex' | 'planoconvex' | 'biconcave' | 'planoconcave' | 'meniscus' | 'prism-equilateral' | 'prism-right-angle'`)
 * - `SurfacePlotGeometry` (watertight 3D surface plinth/shell `y = f(x, z)` with math presets)
 * - `ParametricSurfaceGeometry` (`'torus-knot' | 'dupin-cyclide' | 'spherical-harmonic' | 'twisted-torus'`)
 * - `VectorFieldGeometry` (3D arrow-glyph fields for `'dipole' | 'vortex' | 'saddle' | 'radial' | 'helical'` or custom `fn`)
 * - `Axes3DGeometry` (solid X/Y/Z arrow triad with tick collars & origin sphere)
 * - `DoubleHelixGeometry` (Watson-Crick B-DNA major/minor groove double helix + base-pair rungs)
 * - `RibbonGeometry` & `ribbonColorMap` (continuous Richardson protein/biopolymer cartoon ribbon morphing smoothly across `'coil' | 'helix' | 'sheet'` with arrow-tipped $\beta$-strands)
 *
 * NOTE: `installScienceKit` is serialized via `Function.prototype.toString()`
 * into sandboxed Web Workers and embedded in `three-author-engine.js`. Keep its
 * body 100% self-contained (no module-scoped runtime closures or ES2022 class fields).
 */

import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from '../plugin';

/** Maximum atoms in a single `MoleculeGeometry` or `CrystalLatticeGeometry`. */
export const MAX_SCI_ATOMS = 512;
/** Maximum grid divisions per axis on `SurfacePlotGeometry` / `ParametricSurfaceGeometry`. */
export const MAX_SCI_GRID = 128;
/** Maximum arrow glyphs in `VectorFieldGeometry`. */
export const MAX_SCI_GLYPHS = 1000;
/** Maximum base pairs in `DoubleHelixGeometry`. */
export const MAX_SCI_BASE_PAIRS = 256;
/** Maximum backbone guide points in `RibbonGeometry`. */
export const MAX_SCI_RIBBON_POINTS = 512;
/** Maximum 3D grid resolution per axis in `IsoSurfaceGeometry`. */
export const MAX_SCI_ISOSURFACE_RES = 48;
/** Maximum integration steps per streamline in `StreamlineGeometry`. */
export const MAX_SCI_STREAMLINE_STEPS = 240;

/** Supported quantitative and structural colormaps in `THREE.Science`. */
export type ScienceColormapName =
  | 'viridis'
  | 'plasma'
  | 'turbo'
  | 'coolwarm'
  | 'plddt'
  | 'spectrum';

/** Options for `THREE.Science.colormapTexture`. */
export interface ColormapTextureOptions {
  colormap?: ScienceColormapName;
  scalars?: readonly number[];
  domain?: readonly [number, number];
  range?: readonly [number, number];
  unit?: string;
  /** Optional geometry/object whose `userData` (`colormap`, `range`, `unit`) supplies defaults. */
  source?: {
    userData?: Record<string, unknown>;
    geometry?: {userData?: Record<string, unknown>};
  };
  width?: number;
}

/** Options for `THREE.Science.applyVertexColormap`. */
export interface ApplyVertexColormapOptions {
  colormap?: ScienceColormapName;
  domain?: readonly [number, number];
  range?: readonly [number, number];
  unit?: string;
  /** Optional geometry/object whose `userData` (`colormap`, `range`, `unit`) supplies defaults. */
  source?: {
    userData?: Record<string, unknown>;
    geometry?: {userData?: Record<string, unknown>};
  };
}

/** IUPAC & CPK atomic metadata returned by `THREE.Science.elementSpec`. */
export interface ElementSpec {
  readonly symbol: string;
  readonly atomicNumber: number;
  readonly covalentRadius: number;
  readonly vdwRadius: number;
  readonly cpkColor: number;
  valueOf(): number;
}

/** Input atom descriptor for `MoleculeGeometry` and `createMoleculeGroup`. */
export interface MoleculeAtomSpec {
  element?: string | number;
  position: readonly [number, number, number];
  radius?: number;
  /** Stable caller-supplied atom identifier surfaced via `userData.instanceIds` / `HitDetail.instanceTag`. */
  id?: string;
  /** Chain identifier (e.g. `'A'`). */
  chain?: string;
  /** Residue sequence number (e.g. `201`). */
  resSeq?: number;
  /** Residue name (e.g. `'ALA'`, `'LIG'`). */
  resName?: string;
  /** Atom name within residue (e.g. `'CA'`, `'C1'`, `'O1'`). */
  atomName?: string;
  /** Optional per-atom scalar (B-factor, pLDDT, partial charge). */
  scalar?: number;
  /** PDB/mmCIF record type (`'ATOM'` or `'HETATM'`). */
  recordType?: 'ATOM' | 'HETATM';
}

/** Options for `THREE.Science.MoleculeGeometry`. */
export interface MoleculeOptions {
  preset?:
    | 'water'
    | 'methane'
    | 'ammonia'
    | 'co2'
    | 'ethene'
    | 'benzene'
    | 'ethanol'
    | 'cyclohexane'
    | 'caffeine';
  atoms?: readonly MoleculeAtomSpec[];
  bonds?: ReadonlyArray<
    readonly [number, number] | readonly [number, number, number]
  >;
  style?: 'ball-and-stick' | 'space-filling' | 'licorice';
  scale?: number;
  atomScale?: number;
  bondRadius?: number;
  sphereSegments?: number;
  vertexColors?: boolean;
}

/** Material slots for `THREE.Science.createMoleculeGroup`. */
export interface MoleculeGroupMaterials {
  // tslint:disable-next-line:no-any THREE.Material instances.
  atom?: any;
  // tslint:disable-next-line:no-any
  bond?: any;
}

/** Options for `THREE.Science.createMoleculeGroup`. */
export interface CreateMoleculeGroupOptions extends MoleculeOptions {
  /** Root `THREE.Group` name (default `'MoleculeGroup'`). */
  name?: string;
  /** Optional `userData.layer` tag propagated to the group and instanced child meshes. */
  layer?: string;
  /** One or more molecular representations to build as named child sub-groups (first is visible). */
  representations?: ReadonlyArray<'ball-and-stick' | 'space-filling' | 'licorice'>;
  /** Optional colormap used to color atom instances by per-atom `scalar` values. */
  colormap?: ScienceColormapName;
  /** Optional `[min, max]` domain for per-atom `scalar` coloring. */
  domain?: readonly [number, number];
  /** Circumferential segments on instanced bond cylinders (default `10`). */
  cylinderSegments?: number;
}

/** Bounded 3D scalar field grid descriptor for `IsoSurfaceGeometry`. */
export interface ScalarGrid3DSpec {
  /** Grid dimensions `[nx, ny, nz]` (capped to `MAX_SCI_ISOSURFACE_RES = 48` per axis). */
  dims: readonly [number, number, number];
  /** Flat scalar samples of length `nx * ny * nz` indexed `ix + nx * (iy + ny * iz)`. */
  values: ArrayLike<number>;
  /** World-space bounding box (scalar half-extent, `[lo, hi]`, or `[[x0,x1],[y0,y1],[z0,z1]]`). */
  bounds?:
    | number
    | readonly [number, number]
    | readonly [
        readonly [number, number],
        readonly [number, number],
        readonly [number, number],
      ];
  /** Optional physical unit label carried onto `geometry.userData.unit`. */
  unit?: string;
  /** Optional `[min, max]` display range carried onto `geometry.userData.range`. */
  range?: readonly [number, number];
}

/** Bounded 3D vector field grid descriptor for `VectorFieldGeometry`. */
export interface VectorGrid3DSpec {
  /** Grid dimensions `[nx, ny, nz]` (each axis capped to `MAX_SCI_GRID`, total glyphs capped to `MAX_SCI_GLYPHS`). */
  dims: readonly [number, number, number];
  /** Flat interleaved `[vx, vy, vz, ...]` samples of length `nx * ny * nz * 3`. */
  values: ArrayLike<number>;
  /** World-space bounding box (scalar half-extent, `[lo, hi]`, or `[[x0,x1],[y0,y1],[z0,z1]]`). */
  bounds?:
    | number
    | readonly [number, number]
    | readonly [
        readonly [number, number],
        readonly [number, number],
        readonly [number, number],
      ];
  /** Optional physical unit label carried onto `geometry.userData.unit`. */
  unit?: string;
  /** Optional `[min, max]` magnitude range carried onto `geometry.userData.range`. */
  range?: readonly [number, number];
}

/** Custom fractional basis site descriptor for `CrystalLatticeGeometry`. */
export interface CrystalBasisAtomSpec {
  element?: string | number;
  fractional?: readonly [number, number, number];
  position?: readonly [number, number, number];
  radius?: number;
  color?: number;
}

/** Crystallographic Miller `(hkl)` plane descriptor for `CrystalLatticeGeometry`. */
export interface CrystalMillerPlaneSpec {
  hkl: readonly [number, number, number];
  intercept?: number;
  d?: number;
  thickness?: number;
  color?: number;
}

/** Options for `THREE.Science.CrystalLatticeGeometry`. */
export interface CrystalLatticeOptions {
  lattice?:
    | 'sc'
    | 'bcc'
    | 'fcc'
    | 'hcp'
    | 'diamond'
    | 'nacl'
    | 'graphene'
    | 'perovskite';
  cells?: readonly [number, number, number] | number;
  latticeConstant?: number;
  vectors?: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  basis?: readonly CrystalBasisAtomSpec[];
  vacancies?: ReadonlyArray<
    | readonly [number, number, number]
    | readonly [number, number, number, number]
  >;
  millerPlanes?: readonly CrystalMillerPlaneSpec[];
  atomRadius?: number;
  bondRadius?: number;
  includeBonds?: boolean;
  showUnitCell?: boolean;
  sphereSegments?: number;
  origin?: 'center' | 'corner';
}

/** Supported hydrogenic atomic orbital wavefunctions. */
export type AtomicOrbitalKind =
  | '1s'
  | '2px'
  | '2py'
  | '2pz'
  | '3dz2'
  | '3dx2-y2'
  | '3dxz';

/** Options for `THREE.Science.AtomicOrbitalGeometry`. */
export interface AtomicOrbitalOptions {
  orbital?: AtomicOrbitalKind;
  scale?: number;
  segments?: number;
  vertexColors?: boolean;
}

/** Supported optical lenses and prisms. */
export type OpticalElementKind =
  | 'biconvex'
  | 'planoconvex'
  | 'biconcave'
  | 'planoconcave'
  | 'meniscus'
  | 'prism-equilateral'
  | 'prism-right-angle';

/** Options for `THREE.Science.OpticalElementGeometry`. */
export interface OpticalElementOptions {
  kind?: OpticalElementKind;
  diameter?: number;
  thickness?: number;
  curvatureRadius1?: number;
  curvatureRadius2?: number;
  length?: number;
  radialSegments?: number;
}

/** Options for `THREE.Science.SurfacePlotGeometry`. */
export interface SurfacePlotOptions {
  preset?: 'sinc' | 'saddle' | 'gaussian' | 'ripple' | 'monkey-saddle';
  fn?: (x: number, z: number) => number;
  xRange?: readonly [number, number];
  zRange?: readonly [number, number];
  width?: number;
  depth?: number;
  heightScale?: number;
  segmentsX?: number;
  segmentsZ?: number;
  solid?: boolean;
  thickness?: number;
  colormap?: ScienceColormapName;
  colorFn?: (x: number, y: number, z: number) => number;
  vertexColors?: boolean;
}

/** Options for `THREE.Science.ParametricSurfaceGeometry`. */
export interface ParametricSurfaceOptions {
  kind?:
    | 'torus-knot'
    | 'dupin-cyclide'
    | 'spherical-harmonic'
    | 'twisted-torus';
  radius?: number;
  tubeRadius?: number;
  p?: number;
  q?: number;
  l?: number;
  m?: number;
  amplitude?: number;
  twists?: number;
  uSegments?: number;
  vSegments?: number;
}

/** Options for `THREE.Science.VectorFieldGeometry`. */
export interface VectorFieldOptions {
  preset?: 'dipole' | 'vortex' | 'saddle' | 'radial' | 'helical';
  fn?: (x: number, y: number, z: number) => readonly [number, number, number];
  grid?: readonly [number, number, number] | number | VectorGrid3DSpec;
  span?: readonly [number, number, number] | number;
  arrowScale?: number;
  shaftRadius?: number;
  unit?: string;
  range?: readonly [number, number];
  colormap?: ScienceColormapName;
  vertexColors?: boolean;
}

/** Options for `THREE.Science.Axes3DGeometry`. */
export interface Axes3DOptions {
  length?: number;
  shaftRadius?: number;
  headRadius?: number;
  headLength?: number;
  symmetric?: boolean;
  ticks?: number;
}

/** Options for `THREE.Science.DoubleHelixGeometry`. */
export interface DoubleHelixOptions {
  turns?: number;
  basePairsPerTurn?: number;
  radius?: number;
  pitch?: number;
  backboneRadius?: number;
  rungRadius?: number;
  radialSegments?: number;
  origin?: 'center' | 'floor';
}

/** Secondary-structure regime along a `RibbonGeometry` polypeptide chain. */
export type RibbonSecondaryKind = 'coil' | 'helix' | 'sheet';

/** Inclusive `[from, to]` guide-point secondary-structure span for `RibbonGeometry`. */
export interface RibbonSpanSpec {
  from: number;
  to: number;
  kind: RibbonSecondaryKind;
}

/** Options for `THREE.Science.ribbonColorMap`. */
export interface RibbonColorMapOptions {
  scheme?: 'spectrum' | 'secondary' | 'plddt' | ScienceColormapName;
  colormap?: ScienceColormapName;
  scalars?: readonly number[];
  domain?: readonly [number, number];
  kinds?: readonly RibbonSecondaryKind[];
  spans?: readonly RibbonSpanSpec[];
  pointCount?: number;
  width?: number;
}

/** Options for `THREE.Science.RibbonGeometry`. */
export interface RibbonOptions {
  points?: ReadonlyArray<
    readonly [number, number, number] | {x: number; y: number; z: number}
  >;
  kinds?: readonly RibbonSecondaryKind[];
  spans?: readonly RibbonSpanSpec[];
  normals?: ReadonlyArray<
    readonly [number, number, number] | {x: number; y: number; z: number}
  >;
  faceCenter?: readonly [number, number, number];
  closed?: boolean;
  coilRadius?: number;
  helixWidth?: number;
  helixThickness?: number;
  sheetWidth?: number;
  sheetThickness?: number;
  arrowHeadWidth?: number;
  arrowHeadFraction?: number;
  subdivisions?: number;
  profileSegments?: number;
  colorScheme?: 'spectrum' | 'secondary' | 'plddt' | ScienceColormapName;
  colormap?: ScienceColormapName;
  scalars?: readonly number[];
  domain?: readonly [number, number];
  scale?: number;
}

/** Built-in implicit surface presets for `THREE.Science.IsoSurfaceGeometry`. */
export type IsoSurfacePreset =
  | 'gyroid'
  | 'schwarz-p'
  | 'schwarz-d'
  | 'pi-orbital'
  | 'sp3-hybrid'
  | 'dipole-potential';

/** Options for `THREE.Science.IsoSurfaceGeometry`. */
export interface IsoSurfaceOptions {
  preset?: IsoSurfacePreset;
  field?: (x: number, y: number, z: number) => number;
  /** Bounded 3D scalar grid alternative to callback `field` / `preset`. */
  grid?: ScalarGrid3DSpec;
  isoLevel?: number;
  bounds?:
    | number
    | readonly [number, number]
    | readonly [
        readonly [number, number],
        readonly [number, number],
        readonly [number, number],
      ];
  resolution?: number;
  shellThickness?: number;
  colorField?: (x: number, y: number, z: number) => number;
  colormap?: ScienceColormapName;
  unit?: string;
  range?: readonly [number, number];
  vertexColors?: boolean;
  scale?: number;
}

/** Built-in vector-field & dynamical-system presets for `THREE.Science.StreamlineGeometry`. */
export type StreamlinePreset =
  | 'dipole'
  | 'helmholtz'
  | 'vortex'
  | 'lorenz'
  | 'rossler';

/** Options for `THREE.Science.StreamlineGeometry`. */
export interface StreamlineOptions {
  preset?: StreamlinePreset;
  field?: (
    x: number,
    y: number,
    z: number,
  ) => readonly [number, number, number];
  seeds?: ReadonlyArray<
    readonly [number, number, number] | {x: number; y: number; z: number}
  >;
  seedCount?: number;
  steps?: number;
  maxSteps?: number;
  stepSize?: number;
  bounds?: number;
  radius?: number;
  radialSegments?: number;
  arrowsPerLine?: number;
  arrowScale?: number;
  colormap?: ScienceColormapName;
  vertexColors?: boolean;
  scale?: number;
}

/** Options for `THREE.Science.DashedLineGeometry`. */
export interface DashedLineOptions {
  points?: ReadonlyArray<
    readonly [number, number, number] | {x: number; y: number; z: number}
  >;
  segments?: ReadonlyArray<
    readonly [
      readonly [number, number, number] | {x: number; y: number; z: number},
      readonly [number, number, number] | {x: number; y: number; z: number},
    ]
  >;
  dashLength?: number;
  dashSize?: number;
  gapLength?: number;
  gapSize?: number;
  radius?: number;
  radialSegments?: number;
  capStyle?: 'flat' | 'capsule';
  color?: number;
  vertexColors?: boolean;
}

/** Options for `THREE.Science.AngleArcGeometry`. */
export interface AngleArcOptions {
  vertex?:
    | readonly [number, number, number]
    | {x: number; y: number; z: number};
  center?:
    | readonly [number, number, number]
    | {x: number; y: number; z: number};
  armA?: readonly [number, number, number] | {x: number; y: number; z: number};
  armB?: readonly [number, number, number] | {x: number; y: number; z: number};
  from?: readonly [number, number, number] | {x: number; y: number; z: number};
  to?: readonly [number, number, number] | {x: number; y: number; z: number};
  vectorsAsPositions?: boolean;
  radius?: number;
  tubeRadius?: number;
  segments?: number;
  radialSegments?: number;
  arrowEnds?: boolean;
  rightAngleSquare?: boolean;
  color?: number;
  vertexColors?: boolean;
}

/**
 * Self-contained installer attaching `THREE.Science` onto a `THREE` namespace
 * and plugin registry.
 */
// tslint:disable-next-line:no-any Heterogeneous host/worker THREE and registry objects.
export function installScienceKit(threeNs: any, reg?: any): any {
  const _e0 = '~viridis plasma turbo coolwarm plddt spectrum';
  // tslint:disable-next-line:no-any
  const vOpt = (ctor: string, o: unknown, keys: string, enums?: Record<string, string>, target?: any) => {
    reg?.validateKitOptions?.(ctor, o, keys, enums, target);
  };
  // tslint:disable-next-line:no-any
  const pushDiag = (target: any, code: 'TL210' | 'TL211', symbol: string, message: string, hint?: string) => {
    if (!target || typeof target !== 'object') return;
    if (!Array.isArray(target.__tlKitDiags)) {
      Object.defineProperty(target, '__tlKitDiags', {
        value: [],
        enumerable: false,
        configurable: true,
        writable: true,
      });
    }
    if (target.__tlKitDiags.length < 32) {
      target.__tlKitDiags.push({code, severity: 'warning', symbol, message, hint});
    }
  };
  if (!threeNs || !threeNs.BufferGeometry || !threeNs.BufferAttribute) {
    return null;
  }
  if (reg?.authorNamespace?.Science?.MoleculeGeometry) {
    return {Science: reg.authorNamespace.Science};
  }

  const BufferGeometry = threeNs.BufferGeometry;
  const BufferAttribute = threeNs.BufferAttribute;
  const Vector3 = threeNs.Vector3;
  const DataTexture = threeNs.DataTexture;
  const Group = threeNs.Group;
  const InstancedMesh = threeNs.InstancedMesh;
  const Matrix4 = threeNs.Matrix4;
  const Quaternion = threeNs.Quaternion;
  const Color = threeNs.Color;
  const MeshStandardMaterial = threeNs.MeshStandardMaterial;

  const MAX_ATOMS = 512;
  const MAX_GRID = 128;
  const MAX_GLYPHS = 1000;
  const MAX_BP = 256;
  const MAX_RIBBON_PTS = 512;
  const MAX_ISOSURFACE_RES = 48;
  const MAX_STREAMLINE_STEPS = 240;
  const TAU = Math.PI * 2;

  type Vec3 = [number, number, number];
  type Pt2 = [number, number];
  interface RawBufs {
    pos: number[];
    nrm: number[];
    uv: number[];
    idx: number[];
    col?: number[];
  }

  function num(v: unknown, fb: number): number {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  }
  function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
  }
  function clampInt(v: unknown, lo: number, hi: number, fb: number): number {
    const n = Number(v);
    if (!Number.isFinite(n)) return fb;
    return clamp(Math.round(n), lo, hi);
  }
  function parseBounds3D(
    rawB: unknown,
    defHalf: number,
  ): {x0: number; x1: number; y0: number; y1: number; z0: number; z1: number} {
    let x0 = -defHalf,
      x1 = defHalf,
      y0 = -defHalf,
      y1 = defHalf,
      z0 = -defHalf,
      z1 = defHalf;
    if (
      typeof rawB === 'number' &&
      Number.isFinite(rawB) &&
      Math.abs(rawB) > 1e-4
    ) {
      const b = clamp(Math.abs(rawB), 0.1, 40);
      x0 = -b;
      x1 = b;
      y0 = -b;
      y1 = b;
      z0 = -b;
      z1 = b;
    } else if (Array.isArray(rawB)) {
      if (rawB.length >= 3 && Array.isArray(rawB[0])) {
        const bx = rawB[0];
        const by = rawB[1];
        const bz = rawB[2];
        x0 = num(bx?.[0], -defHalf);
        x1 = num(bx?.[1], defHalf);
        y0 = num(by?.[0], -defHalf);
        y1 = num(by?.[1], defHalf);
        z0 = num(bz?.[0], -defHalf);
        z1 = num(bz?.[1], defHalf);
      } else if (rawB.length >= 2) {
        const b0 = num(rawB[0], -defHalf);
        const b1 = num(rawB[1], defHalf);
        x0 = b0;
        x1 = b1;
        y0 = b0;
        y1 = b1;
        z0 = b0;
        z1 = b1;
      }
    }
    if (x1 < x0) {
      const t = x0;
      x0 = x1;
      x1 = t;
    }
    if (y1 < y0) {
      const t = y0;
      y0 = y1;
      y1 = t;
    }
    if (z1 < z0) {
      const t = z0;
      z0 = z1;
      z1 = t;
    }
    if (Math.abs(x1 - x0) < 1e-4) {
      x0 = -defHalf;
      x1 = defHalf;
    }
    if (Math.abs(y1 - y0) < 1e-4) {
      y0 = -defHalf;
      y1 = defHalf;
    }
    if (Math.abs(z1 - z0) < 1e-4) {
      z0 = -defHalf;
      z1 = defHalf;
    }
    return {x0, x1, y0, y1, z0, z1};
  }
  function parseRange2(rawR: unknown): [number, number] | undefined {
    if (
      Array.isArray(rawR) &&
      rawR.length >= 2 &&
      Number.isFinite(Number(rawR[0])) &&
      Number.isFinite(Number(rawR[1]))
    ) {
      return [Number(rawR[0]), Number(rawR[1])];
    }
    return undefined;
  }

  // IUPAC covalent & van der Waals radii (Å) + Jmol/CPK hex color (41 elements):
  // [Z, symbol, covAngstrom, vdwAngstrom, cpkHex]
  const ELEMENTS: Array<[number, string, number, number, number]> = [
    [1, 'H', 0.31, 1.2, 0xffffff],
    [2, 'He', 0.28, 1.4, 0xd9ffff],
    [3, 'Li', 1.28, 1.82, 0xcc80ff],
    [4, 'Be', 0.96, 1.53, 0xc2ff00],
    [5, 'B', 0.84, 1.92, 0xffb5b5],
    [6, 'C', 0.76, 1.7, 0x334155],
    [7, 'N', 0.71, 1.55, 0x2563eb],
    [8, 'O', 0.66, 1.52, 0xdc2626],
    [9, 'F', 0.57, 1.47, 0x22c55e],
    [10, 'Ne', 0.58, 1.54, 0xb3e3f5],
    [11, 'Na', 1.66, 2.27, 0x8b5cf6],
    [12, 'Mg', 1.41, 1.73, 0x4ade80],
    [13, 'Al', 1.21, 1.84, 0xbfa6a6],
    [14, 'Si', 1.11, 2.1, 0x94a3b8],
    [15, 'P', 1.07, 1.8, 0xf97316],
    [16, 'S', 1.05, 1.8, 0xeab308],
    [17, 'Cl', 1.02, 1.75, 0x16a34a],
    [18, 'Ar', 1.06, 1.88, 0x80d1e3],
    [19, 'K', 2.03, 2.75, 0x8f40d4],
    [20, 'Ca', 1.76, 2.31, 0x10b981],
    [22, 'Ti', 1.6, 2.11, 0xbfc2c7],
    [24, 'Cr', 1.39, 2.06, 0x8a99c7],
    [25, 'Mn', 1.39, 2.05, 0x9c7ac7],
    [26, 'Fe', 1.32, 2.04, 0xb45309],
    [27, 'Co', 1.26, 2.0, 0xf090a0],
    [28, 'Ni', 1.24, 1.97, 0x50d050],
    [29, 'Cu', 1.32, 1.96, 0xd97706],
    [30, 'Zn', 1.22, 2.01, 0x7d80b0],
    [31, 'Ga', 1.22, 1.87, 0xc28f8f],
    [32, 'Ge', 1.2, 2.11, 0x668f8f],
    [33, 'As', 1.19, 1.85, 0xbd80e3],
    [34, 'Se', 1.2, 1.9, 0xffa100],
    [35, 'Br', 1.2, 1.85, 0x991b1b],
    [36, 'Kr', 1.16, 2.02, 0x5cb8d1],
    [46, 'Pd', 1.39, 2.1, 0x006985],
    [47, 'Ag', 1.45, 2.11, 0xe2e8f0],
    [53, 'I', 1.39, 1.98, 0x7e22ce],
    [78, 'Pt', 1.36, 2.13, 0xd0d0e0],
    [79, 'Au', 1.36, 2.14, 0xfbbf24],
    [82, 'Pb', 1.46, 2.02, 0x575961],
    [92, 'U', 1.96, 2.41, 0x008fff],
  ];

  function elementSpec(symbolOrZ: string | number = 'C'): ElementSpec {
    let row = ELEMENTS[5]; // Carbon default (Z = 6)
    if (typeof symbolOrZ === 'number' && Number.isFinite(symbolOrZ)) {
      const zTarget = Math.round(symbolOrZ);
      for (const r of ELEMENTS) {
        if (r[0] === zTarget) {
          row = r;
          break;
        }
      }
    } else {
      const sym = String(symbolOrZ ?? 'C')
        .trim()
        .toUpperCase();
      for (const r of ELEMENTS) {
        if (r[1].toUpperCase() === sym) {
          row = r;
          break;
        }
      }
    }
    const res: ElementSpec = {
      symbol: row[1],
      atomicNumber: row[0],
      covalentRadius: row[2],
      vdwRadius: row[3],
      cpkColor: row[4],
      valueOf: () => row[2],
    };
    Object.defineProperty(res, 'valueOf', {
      value: () => row[2],
      enumerable: false,
    });
    return res;
  }

  function hexToRgb(hex: number): Vec3 {
    return [
      ((hex >> 16) & 255) / 255,
      ((hex >> 8) & 255) / 255,
      (hex & 255) / 255,
    ];
  }

  function applyBuffers(
    // tslint:disable-next-line:no-any BufferGeometry instance target.
    geom: any,
    b: RawBufs,
    typeName: string,
    meta: Record<string, unknown>,
  ): void {
    const g = globalThis as Record<string, unknown>;
    const nativeF32 = g['__three_live_native_f32_array__'] as
      | ((src: number[]) => Float32Array)
      | undefined;
    const nativeIdx = g['__three_live_native_index_array__'] as
      | ((src: number[], useU32: boolean) => Uint16Array | Uint32Array)
      | undefined;

    const posArr = nativeF32 ? nativeF32(b.pos) : new Float32Array(b.pos);
    const nrmArr = nativeF32 ? nativeF32(b.nrm) : new Float32Array(b.nrm);
    const uvArr = nativeF32 ? nativeF32(b.uv) : new Float32Array(b.uv);
    const vCount = b.pos.length / 3;
    const useU32 = vCount > 65535;
    const idxArr = nativeIdx
      ? nativeIdx(b.idx, useU32)
      : useU32
        ? new Uint32Array(b.idx)
        : new Uint16Array(b.idx);

    geom.setAttribute('position', new BufferAttribute(posArr, 3));
    geom.setAttribute('normal', new BufferAttribute(nrmArr, 3));
    geom.setAttribute('uv', new BufferAttribute(uvArr, 2));
    if (b.col && b.col.length === b.pos.length) {
      const colArr = nativeF32 ? nativeF32(b.col) : new Float32Array(b.col);
      geom.setAttribute('color', new BufferAttribute(colArr, 3));
    }
    geom.setIndex(new BufferAttribute(idxArr, 1));
    geom.type = typeName;
    geom.userData = {...(geom.userData || {}), kitPart: typeName, ...meta};

    if (Vector3) {
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity;
      let maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      const rawP = b.pos;
      for (let i = 0; i < rawP.length; i += 3) {
        const x = rawP[i];
        const y = rawP[i + 1];
        const z = rawP[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      if (!Number.isFinite(minX)) {
        minX = minY = minZ = maxX = maxY = maxZ = 0;
      }
      const lo = new Vector3(minX, minY, minZ);
      const hi = new Vector3(maxX, maxY, maxZ);
      const B3 = threeNs.Box3;
      geom.boundingBox = B3 ? new B3(lo, hi) : {min: lo, max: hi};
    } else if (typeof geom.computeBoundingBox === 'function') {
      geom.computeBoundingBox();
    }
  }

  function paintRaw(b: RawBufs, rgb: Vec3): RawBufs {
    const vCount = b.pos.length / 3;
    const col = new Array<number>(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      col[i * 3] = rgb[0];
      col[i * 3 + 1] = rgb[1];
      col[i * 3 + 2] = rgb[2];
    }
    b.col = col;
    return b;
  }

  function mergeRaw(parts: readonly RawBufs[], withColor = false): RawBufs {
    let pLen = 0,
      uLen = 0,
      iLen = 0;
    for (const p of parts) {
      pLen += p.pos.length;
      uLen += p.uv.length;
      iLen += p.idx.length;
    }
    const pos = new Array<number>(pLen);
    const nrm = new Array<number>(pLen);
    const uv = new Array<number>(uLen);
    const idx = new Array<number>(iLen);
    const col = withColor ? new Array<number>(pLen) : undefined;
    let po = 0,
      uo = 0,
      io = 0,
      vBase = 0;
    for (const p of parts) {
      const pp = p.pos,
        pn = p.nrm,
        pu = p.uv,
        pi = p.idx,
        pc = p.col;
      for (let i = 0; i < pp.length; i++) {
        pos[po + i] = pp[i];
        nrm[po + i] = pn[i];
        if (col) col[po + i] = pc ? pc[i] : 0.75;
      }
      po += pp.length;
      for (let i = 0; i < pu.length; i++) uv[uo + i] = pu[i];
      uo += pu.length;
      for (let i = 0; i < pi.length; i++) idx[io + i] = pi[i] + vBase;
      io += pi.length;
      vBase += pp.length / 3;
    }
    return col ? {pos, nrm, uv, idx, col} : {pos, nrm, uv, idx};
  }

  function basisFromY(
    dx: number,
    dy: number,
    dz: number,
  ): [number, number, number, number, number, number, number, number, number] {
    const l = Math.hypot(dx, dy, dz) || 1;
    const yx = dx / l,
      yy = dy / l,
      yz = dz / l;
    const rx0 = Math.abs(yy) < 0.9 ? 0 : 1;
    const ry0 = Math.abs(yy) < 0.9 ? 1 : 0;
    let xx = ry0 * yz;
    let xy = -rx0 * yz;
    let xz = rx0 * yy - ry0 * yx;
    const xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl;
    xy /= xl;
    xz /= xl;
    const zx = xy * yz - xz * yy;
    const zy = xz * yx - xx * yz;
    const zz = xx * yy - xy * yx;
    return [xx, yx, zx, xy, yy, zy, xz, yz, zz];
  }

  function xformRaw(
    b: RawBufs,
    tx: number,
    ty: number,
    tz: number,
    m?: readonly [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ],
  ): RawBufs {
    const p = b.pos;
    const n = b.nrm;
    if (!m) {
      for (let i = 0; i < p.length; i += 3) {
        p[i] += tx;
        p[i + 1] += ty;
        p[i + 2] += tz;
      }
      return b;
    }
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i],
        y = p[i + 1],
        z = p[i + 2];
      p[i] = m[0] * x + m[1] * y + m[2] * z + tx;
      p[i + 1] = m[3] * x + m[4] * y + m[5] * z + ty;
      p[i + 2] = m[6] * x + m[7] * y + m[8] * z + tz;
      const nx = n[i],
        ny = n[i + 1],
        nz = n[i + 2];
      n[i] = m[0] * nx + m[1] * ny + m[2] * nz;
      n[i + 1] = m[3] * nx + m[4] * ny + m[5] * nz;
      n[i + 2] = m[6] * nx + m[7] * ny + m[8] * nz;
    }
    return b;
  }

  // Welded watertight UV sphere (`openHE === 0, dupHE === 0, flipNrm === 0`)
  function buildSphere(
    cx: number,
    cy: number,
    cz: number,
    r: number,
    lonSegs: number,
    latSegs = Math.max(6, Math.round(lonSegs * 0.65)),
  ): RawBufs {
    const lon = clamp(Math.round(lonSegs), 8, 64);
    const lat = clamp(Math.round(latSegs), 6, 48);
    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    // North pole (index 0)
    pos.push(cx, cy + r, cz);
    nrm.push(0, 1, 0);
    uv.push(0.5, 1);

    // Interior latitude rings `1 .. lat - 1`
    for (let i = 1; i < lat; i++) {
      const v = 1 - i / lat;
      const phi = (Math.PI * i) / lat;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let j = 0; j < lon; j++) {
        const u = j / lon;
        const th = u * TAU;
        const nx = sp * Math.cos(th);
        const ny = cp;
        const nz = -sp * Math.sin(th);
        pos.push(cx + r * nx, cy + r * ny, cz + r * nz);
        nrm.push(nx, ny, nz);
        uv.push(u, v);
      }
    }

    // South pole (index 1 + (lat - 1) * lon)
    const southIdx = 1 + (lat - 1) * lon;
    pos.push(cx, cy - r, cz);
    nrm.push(0, -1, 0);
    uv.push(0.5, 0);

    // North polar fan
    for (let j = 0; j < lon; j++) {
      const j1 = (j + 1) % lon;
      idx.push(0, 1 + j, 1 + j1);
    }
    // Interior quad strips
    for (let i = 0; i < lat - 2; i++) {
      const r0 = 1 + i * lon;
      const r1 = r0 + lon;
      for (let j = 0; j < lon; j++) {
        const j1 = (j + 1) % lon;
        idx.push(r0 + j, r1 + j, r1 + j1, r0 + j, r1 + j1, r0 + j1);
      }
    }
    // South polar fan
    const lastRing = 1 + (lat - 2) * lon;
    for (let j = 0; j < lon; j++) {
      const j1 = (j + 1) % lon;
      idx.push(southIdx, lastRing + j1, lastRing + j);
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
    if (clean.length < 2) return {pos: [], nrm: [], uv: [], idx: []};
    const isLoop = clean[0][0] > 1e-8 || clean[clean.length - 1][0] > 1e-8;
    const segCount = isLoop ? clean.length : clean.length - 1;
    const segs = clamp(Math.round(radialSegs), 6, 96);

    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let vCur = 0;

    for (let s = 0; s < segCount; s++) {
      const pA = clean[s];
      const pB = clean[(s + 1) % clean.length];
      const rA = pA[0],
        yA = pA[1];
      const rB = pB[0],
        yB = pB[1];
      const dr = rB - rA;
      const dy = yB - yA;
      const len = Math.hypot(dr, dy);
      if (len <= 1e-9 || (rA <= 1e-8 && rB <= 1e-8)) continue;
      const nr = dy / len;
      const ny = -dr / len;
      const base = vCur;
      for (let j = 0; j <= segs; j++) {
        const u = j / segs;
        const th = j === segs ? 0 : u * TAU;
        const ct = Math.cos(th);
        const st = Math.sin(th);
        pos.push(rA * ct, yA, -rA * st, rB * ct, yB, -rB * st);
        nrm.push(nr * ct, ny, -nr * st, nr * ct, ny, -nr * st);
        uv.push(u, 0, u, len);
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

  function buildCylBetween(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    radius: number,
    segs: number,
  ): RawBufs {
    const dx = bx - ax,
      dy = by - ay,
      dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len <= 1e-6 || radius <= 1e-6)
      return {pos: [], nrm: [], uv: [], idx: []};
    const hL = len * 0.5;
    const raw = revolveClosedProfile(
      [
        [0, -hL],
        [radius, -hL],
        [radius, hL],
        [0, hL],
      ],
      segs,
    );
    return xformRaw(
      raw,
      (ax + bx) * 0.5,
      (ay + by) * 0.5,
      (az + bz) * 0.5,
      basisFromY(dx, dy, dz),
    );
  }

  function buildArrowBetween(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    shaftR: number,
    headR: number,
    headLen: number,
    segs: number,
  ): RawBufs {
    const dx = bx - ax,
      dy = by - ay,
      dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len <= 1e-6) return {pos: [], nrm: [], uv: [], idx: []};
    const hL = len * 0.5;
    const hHead = Math.min(headLen, len * 0.55);
    const neckY = hL - hHead;
    const raw = revolveClosedProfile(
      [
        [0, -hL],
        [shaftR, -hL],
        [shaftR, neckY],
        [headR, neckY],
        [0, hL],
      ],
      segs,
    );
    return xformRaw(
      raw,
      (ax + bx) * 0.5,
      (ay + by) * 0.5,
      (az + bz) * 0.5,
      basisFromY(dx, dy, dz),
    );
  }

  function sweepTube(
    spine: readonly Vec3[],
    radius: number,
    radialSegs: number,
    closedLoop = false,
  ): RawBufs {
    const pts: Vec3[] = [];
    for (const p of spine) {
      const prev = pts[pts.length - 1];
      if (
        !prev ||
        Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) > 1e-6
      ) {
        pts.push([p[0], p[1], p[2]]);
      }
    }
    if (
      closedLoop &&
      pts.length > 2 &&
      Math.hypot(
        pts[0][0] - pts[pts.length - 1][0],
        pts[0][1] - pts[pts.length - 1][1],
        pts[0][2] - pts[pts.length - 1][2],
      ) < 1e-4
    ) {
      pts.pop();
    }
    const m = pts.length;
    if (m < (closedLoop ? 3 : 2) || radius <= 1e-6) {
      return {pos: [], nrm: [], uv: [], idx: []};
    }

    const segs = clamp(Math.round(radialSegs), 6, 64);
    const tangents: Vec3[] = new Array(m);
    for (let i = 0; i < m; i++) {
      let tx: number, ty: number, tz: number;
      if (!closedLoop && i === 0) {
        tx = pts[1][0] - pts[0][0];
        ty = pts[1][1] - pts[0][1];
        tz = pts[1][2] - pts[0][2];
      } else if (!closedLoop && i === m - 1) {
        tx = pts[m - 1][0] - pts[m - 2][0];
        ty = pts[m - 1][1] - pts[m - 2][1];
        tz = pts[m - 1][2] - pts[m - 2][2];
      } else {
        const ip = (i + m - 1) % m;
        const inx = (i + 1) % m;
        tx = pts[inx][0] - pts[ip][0];
        ty = pts[inx][1] - pts[ip][1];
        tz = pts[inx][2] - pts[ip][2];
      }
      const tl = Math.hypot(tx, ty, tz) || 1;
      tangents[i] = [tx / tl, ty / tl, tz / tl];
    }

    const t0 = tangents[0];
    const ref: Vec3 = Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let nx = ref[1] * t0[2] - ref[2] * t0[1];
    let ny = ref[2] * t0[0] - ref[0] * t0[2];
    let nz = ref[0] * t0[1] - ref[1] * t0[0];
    const nl0 = Math.hypot(nx, ny, nz) || 1;
    nx /= nl0;
    ny /= nl0;
    nz /= nl0;

    const normals: Vec3[] = new Array(m);
    const binormals: Vec3[] = new Array(m);
    normals[0] = [nx, ny, nz];
    binormals[0] = [
      t0[1] * nz - t0[2] * ny,
      t0[2] * nx - t0[0] * nz,
      t0[0] * ny - t0[1] * nx,
    ];

    const transport = (nPrev: Vec3, tp: Vec3, tc: Vec3): Vec3 => {
      let ax = tp[1] * tc[2] - tp[2] * tc[1];
      let ay = tp[2] * tc[0] - tp[0] * tc[2];
      let az = tp[0] * tc[1] - tp[1] * tc[0];
      const sinA = Math.hypot(ax, ay, az);
      const cosA = clamp(tp[0] * tc[0] + tp[1] * tc[1] + tp[2] * tc[2], -1, 1);
      let cnx = nPrev[0],
        cny = nPrev[1],
        cnz = nPrev[2];
      if (sinA > 1e-7) {
        ax /= sinA;
        ay /= sinA;
        az /= sinA;
        const ang = Math.atan2(sinA, cosA);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const dot = ax * cnx + ay * cny + az * cnz;
        const crx = ay * cnz - az * cny;
        const cry = az * cnx - ax * cnz;
        const crz = ax * cny - ay * cnx;
        cnx = cnx * ca + crx * sa + ax * dot * (1 - ca);
        cny = cny * ca + cry * sa + ay * dot * (1 - ca);
        cnz = cnz * ca + crz * sa + az * dot * (1 - ca);
      }
      const d = cnx * tc[0] + cny * tc[1] + cnz * tc[2];
      cnx -= d * tc[0];
      cny -= d * tc[1];
      cnz -= d * tc[2];
      const cl = Math.hypot(cnx, cny, cnz) || 1;
      return [cnx / cl, cny / cl, cnz / cl];
    };

    for (let i = 1; i < m; i++) {
      const cN = transport(normals[i - 1], tangents[i - 1], tangents[i]);
      const tc = tangents[i];
      normals[i] = cN;
      binormals[i] = [
        tc[1] * cN[2] - tc[2] * cN[1],
        tc[2] * cN[0] - tc[0] * cN[2],
        tc[0] * cN[1] - tc[1] * cN[0],
      ];
    }

    // For periodic closed loops, distribute any holonomy twist evenly around [0..m] so ring(m) === ring(0)!
    if (closedLoop) {
      const nEnd = transport(normals[m - 1], tangents[m - 1], tangents[0]);
      const cosH = clamp(
        nEnd[0] * normals[0][0] +
          nEnd[1] * normals[0][1] +
          nEnd[2] * normals[0][2],
        -1,
        1,
      );
      const sinH =
        nEnd[0] * binormals[0][0] +
        nEnd[1] * binormals[0][1] +
        nEnd[2] * binormals[0][2];
      const holonomy = Math.atan2(sinH, cosH);
      for (let i = 1; i < m; i++) {
        const corr = -(holonomy * i) / m;
        const cc = Math.cos(corr);
        const sc = Math.sin(corr);
        const N = normals[i];
        const B = binormals[i];
        const nn: Vec3 = [
          cc * N[0] + sc * B[0],
          cc * N[1] + sc * B[1],
          cc * N[2] + sc * B[2],
        ];
        const nb: Vec3 = [
          -sc * N[0] + cc * B[0],
          -sc * N[1] + cc * B[1],
          -sc * N[2] + cc * B[2],
        ];
        normals[i] = nn;
        binormals[i] = nb;
      }
    }

    const cosTab = new Float64Array(segs);
    const sinTab = new Float64Array(segs);
    for (let j = 0; j < segs; j++) {
      const a = (j * TAU) / segs;
      cosTab[j] = Math.cos(a);
      sinTab[j] = Math.sin(a);
    }

    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let arcLen = 0;

    for (let i = 0; i < m; i++) {
      if (i > 0) {
        arcLen += Math.hypot(
          pts[i][0] - pts[i - 1][0],
          pts[i][1] - pts[i - 1][1],
          pts[i][2] - pts[i - 1][2],
        );
      }
      const c = pts[i];
      const N = normals[i];
      const B = binormals[i];
      for (let j = 0; j < segs; j++) {
        const ct = cosTab[j];
        const st = sinTab[j];
        const rx = ct * N[0] + st * B[0];
        const ry = ct * N[1] + st * B[1];
        const rz = ct * N[2] + st * B[2];
        pos.push(c[0] + radius * rx, c[1] + radius * ry, c[2] + radius * rz);
        nrm.push(rx, ry, rz);
        uv.push(j / segs, arcLen);
      }
    }

    const ringLinks = closedLoop ? m : m - 1;
    for (let i = 0; i < ringLinks; i++) {
      const r0 = i * segs;
      const r1 = ((i + 1) % m) * segs;
      for (let j = 0; j < segs; j++) {
        const j1 = (j + 1) % segs;
        idx.push(r0 + j, r0 + j1, r1 + j1, r0 + j, r1 + j1, r1 + j);
      }
    }

    if (!closedLoop) {
      let vOff = m * segs;
      const ts = tangents[0];
      pos.push(pts[0][0], pts[0][1], pts[0][2]);
      nrm.push(-ts[0], -ts[1], -ts[2]);
      uv.push(0.5, 0.5);
      const cStart = vOff++;
      const sRing = vOff;
      for (let j = 0; j < segs; j++) {
        pos.push(pos[j * 3], pos[j * 3 + 1], pos[j * 3 + 2]);
        nrm.push(-ts[0], -ts[1], -ts[2]);
        uv.push(0.5 + 0.5 * cosTab[j], 0.5 + 0.5 * sinTab[j]);
      }
      vOff += segs;
      for (let j = 0; j < segs; j++) {
        idx.push(cStart, sRing + ((j + 1) % segs), sRing + j);
      }

      const te = tangents[m - 1];
      pos.push(pts[m - 1][0], pts[m - 1][1], pts[m - 1][2]);
      nrm.push(te[0], te[1], te[2]);
      uv.push(0.5, 0.5);
      const cEnd = vOff++;
      const eRing = vOff;
      const lastBase = (m - 1) * segs;
      for (let j = 0; j < segs; j++) {
        const k = (lastBase + j) * 3;
        pos.push(pos[k], pos[k + 1], pos[k + 2]);
        nrm.push(te[0], te[1], te[2]);
        uv.push(0.5 + 0.5 * cosTab[j], 0.5 + 0.5 * sinTab[j]);
      }
      for (let j = 0; j < segs; j++) {
        idx.push(cEnd, eRing + j, eRing + ((j + 1) % segs));
      }
    }

    return {pos, nrm, uv, idx};
  }

  // Built-in 3D molecular coordinate presets in Angstroms
  function presetMolecule(name: string): {
    atoms: Array<[string, Vec3]>;
    bonds: Array<[number, number, number]>;
  } {
    switch (name) {
      case 'water': {
        const d = 0.958;
        const ha = (104.45 * Math.PI) / 360;
        return {
          atoms: [
            ['O', [0, 0.065, 0]],
            ['H', [-d * Math.sin(ha), -d * Math.cos(ha) + 0.065, 0]],
            ['H', [d * Math.sin(ha), -d * Math.cos(ha) + 0.065, 0]],
          ],
          bonds: [
            [0, 1, 1],
            [0, 2, 1],
          ],
        };
      }
      case 'ammonia': {
        const r = 0.94;
        const yH = -0.26;
        return {
          atoms: [
            ['N', [0, 0.12, 0]],
            ['H', [r, yH, 0]],
            ['H', [-r * 0.5, yH, r * 0.866]],
            ['H', [-r * 0.5, yH, -r * 0.866]],
          ],
          bonds: [
            [0, 1, 1],
            [0, 2, 1],
            [0, 3, 1],
          ],
        };
      }
      case 'co2':
        return {
          atoms: [
            ['C', [0, 0, 0]],
            ['O', [-1.16, 0, 0]],
            ['O', [1.16, 0, 0]],
          ],
          bonds: [
            [0, 1, 2],
            [0, 2, 2],
          ],
        };
      case 'ethene': {
        const cc = 0.669;
        const ch = 1.086;
        const a = (121.3 * Math.PI) / 180;
        const hx = cc - ch * Math.cos(a);
        const hy = ch * Math.sin(a);
        return {
          atoms: [
            ['C', [-cc, 0, 0]],
            ['C', [cc, 0, 0]],
            ['H', [-hx, hy, 0]],
            ['H', [-hx, -hy, 0]],
            ['H', [hx, hy, 0]],
            ['H', [hx, -hy, 0]],
          ],
          bonds: [
            [0, 1, 2],
            [0, 2, 1],
            [0, 3, 1],
            [1, 4, 1],
            [1, 5, 1],
          ],
        };
      }
      case 'benzene': {
        const rC = 1.397;
        const rH = 2.481;
        const atoms: Array<[string, Vec3]> = [];
        const bonds: Array<[number, number, number]> = [];
        for (let i = 0; i < 6; i++) {
          const a = (i * TAU) / 6;
          atoms.push(['C', [rC * Math.cos(a), 0, rC * Math.sin(a)]]);
        }
        for (let i = 0; i < 6; i++) {
          const a = (i * TAU) / 6;
          atoms.push(['H', [rH * Math.cos(a), 0, rH * Math.sin(a)]]);
          bonds.push([i, (i + 1) % 6, i % 2 === 0 ? 2 : 1], [i, 6 + i, 1]);
        }
        return {atoms, bonds};
      }
      case 'ethanol':
        return {
          atoms: [
            ['C', [-1.18, -0.22, 0]],
            ['C', [0.18, 0.45, 0]],
            ['O', [1.21, -0.52, 0]],
            ['H', [2.06, -0.07, 0]],
            ['H', [-1.96, 0.54, 0]],
            ['H', [-1.3, -0.84, 0.89]],
            ['H', [-1.3, -0.84, -0.89]],
            ['H', [0.31, 1.08, 0.89]],
            ['H', [0.31, 1.08, -0.89]],
          ],
          bonds: [
            [0, 1, 1],
            [1, 2, 1],
            [2, 3, 1],
            [0, 4, 1],
            [0, 5, 1],
            [0, 6, 1],
            [1, 7, 1],
            [1, 8, 1],
          ],
        };
      case 'cyclohexane': {
        // 3D chair conformation C6H12 (6 puckered ring carbons + 6 axial H + 6 equatorial H)
        const rC = 1.454;
        const yPuck = 0.254;
        const atoms: Array<[string, Vec3]> = [];
        const bonds: Array<[number, number, number]> = [];
        for (let i = 0; i < 6; i++) {
          const a = (i * TAU) / 6;
          const sgn = i % 2 === 0 ? 1 : -1;
          atoms.push(['C', [rC * Math.cos(a), sgn * yPuck, rC * Math.sin(a)]]);
        }
        for (let i = 0; i < 6; i++) {
          const a = (i * TAU) / 6;
          const sgn = i % 2 === 0 ? 1 : -1;
          // Axial H + Equatorial H
          atoms.push(
            ['H', [rC * Math.cos(a), sgn * (yPuck + 1.09), rC * Math.sin(a)]],
            [
              'H',
              [
                (rC + 1.02) * Math.cos(a),
                -sgn * 0.11,
                (rC + 1.02) * Math.sin(a),
              ],
            ],
          );
          bonds.push(
            [i, (i + 1) % 6, 1],
            [i, 6 + i * 2, 1],
            [i, 6 + i * 2 + 1, 1],
          );
        }
        return {atoms, bonds};
      }
      case 'caffeine': {
        // 1,3,7-Trimethylxanthine (C8H10N4O2): fused purinedione + 2 carbonyls + 3 methyls + C8-H
        const atoms: Array<[string, Vec3]> = [
          ['N', [-1.36, 0, 0.72]], // 0: N1
          ['C', [-1.39, 0, -0.66]], // 1: C2
          ['N', [-0.21, 0, -1.36]], // 2: N3
          ['C', [0.96, 0, -0.68]], // 3: C4
          ['C', [0.99, 0, 0.71]], // 4: C5
          ['C', [-0.18, 0, 1.47]], // 5: C6
          ['N', [2.29, 0, 1.16]], // 6: N7
          ['C', [3.02, 0, 0.04]], // 7: C8
          ['N', [2.25, 0, -1.08]], // 8: N9
          ['O', [-2.44, 0, -1.28]], // 9: O2 (=O)
          ['O', [-0.21, 0, 2.69]], // 10: O6 (=O)
          ['C', [-2.61, 0, 1.48]], // 11: C(N1-Me)
          ['C', [-0.24, 0, -2.82]], // 12: C(N3-Me)
          ['C', [2.78, 0, 2.53]], // 13: C(N7-Me)
          ['H', [4.1, 0, 0.02]], // 14: H(C8)
        ];
        const bonds: Array<[number, number, number]> = [
          [0, 1, 1],
          [1, 2, 1],
          [2, 3, 1],
          [3, 4, 2],
          [4, 5, 1],
          [5, 0, 1],
          [4, 6, 1],
          [6, 7, 1],
          [7, 8, 2],
          [8, 3, 1],
          [1, 9, 2],
          [5, 10, 2],
          [0, 11, 1],
          [2, 12, 1],
          [6, 13, 1],
          [7, 14, 1],
        ];
        // Add 3 tetrahedral hydrogens per methyl group (atoms 11, 12, 13)
        const methylSpecs: ReadonlyArray<[number, number]> = [
          [11, 0],
          [12, 2],
          [13, 6],
        ];
        for (const [cIdx, nIdx] of methylSpecs) {
          const cP = atoms[cIdx][1];
          const nP = atoms[nIdx][1];
          const dx = cP[0] - nP[0];
          const dz = cP[2] - nP[2];
          const dl = Math.hypot(dx, dz) || 1;
          const ux = dx / dl;
          const uz = dz / dl;
          const px = -uz;
          const pz = ux;
          const hBase = atoms.length;
          atoms.push(
            ['H', [cP[0] + ux * 0.36, 1.02, cP[2] + uz * 0.36]],
            [
              'H',
              [
                cP[0] + ux * 0.36 + px * 0.88,
                -0.51,
                cP[2] + uz * 0.36 + pz * 0.88,
              ],
            ],
            [
              'H',
              [
                cP[0] + ux * 0.36 - px * 0.88,
                -0.51,
                cP[2] + uz * 0.36 - pz * 0.88,
              ],
            ],
          );
          bonds.push(
            [cIdx, hBase, 1],
            [cIdx, hBase + 1, 1],
            [cIdx, hBase + 2, 1],
          );
        }
        return {atoms, bonds};
      }
      default: {
        // 'methane': regular tetrahedron (C-H = 1.09 Å)
        const k = 1.09 / Math.sqrt(3);
        return {
          atoms: [
            ['C', [0, 0, 0]],
            ['H', [k, k, k]],
            ['H', [k, -k, -k]],
            ['H', [-k, k, -k]],
            ['H', [-k, -k, k]],
          ],
          bonds: [
            [0, 1, 1],
            [0, 2, 1],
            [0, 3, 1],
            [0, 4, 1],
          ],
        };
      }
    }
  }

  interface ResolvedAtom {
    el: ElementSpec;
    p: Vec3;
    r: number;
    id: string;
    chain?: string;
    resSeq?: number;
    resName?: string;
    atomName?: string;
    scalar?: number;
    recordType?: 'ATOM' | 'HETATM';
  }

  function formatAtomId(
    a: MoleculeAtomSpec | undefined,
    el: ElementSpec,
    index: number,
  ): string {
    if (typeof a?.id === 'string' && a.id.trim().length > 0) {
      return a.id.trim();
    }
    const hasStruct =
      typeof a?.chain === 'string' ||
      typeof a?.resName === 'string' ||
      (typeof a?.resSeq === 'number' && Number.isFinite(a.resSeq)) ||
      typeof a?.atomName === 'string';
    if (hasStruct) {
      const ch = typeof a?.chain === 'string' && a.chain.length > 0 ? a.chain : 'A';
      const rn = typeof a?.resName === 'string' && a.resName.length > 0 ? a.resName : 'RES';
      const rs =
        typeof a?.resSeq === 'number' && Number.isFinite(a.resSeq)
          ? String(Math.round(a.resSeq))
          : '';
      const an =
        typeof a?.atomName === 'string' && a.atomName.length > 0
          ? a.atomName
          : `${el.symbol}${index + 1}`;
      return `${ch}:${rn}${rs}:${an}`;
    }
    return `${el.symbol}${index + 1}`;
  }

  function resolveMoleculeData(
    options: MoleculeOptions,
    styleOverride?: 'ball-and-stick' | 'space-filling' | 'licorice',
  ): {
    style: 'ball-and-stick' | 'space-filling' | 'licorice';
    scale: number;
    bondR: number;
    atomList: ResolvedAtom[];
    bondList: Array<[number, number, number]>;
    bondsInferred: boolean;
    atomIds: string[];
    atomMeta: Array<Record<string, unknown>>;
  } {
    const style = styleOverride ?? options.style ?? 'ball-and-stick';
    const scale = clamp(num(options.scale, 0.22), 0.02, 5.0);
    const atomScale = clamp(
      num(
        options.atomScale,
        style === 'space-filling' ? 1.0 : style === 'licorice' ? 0.24 : 0.42,
      ),
      0.08,
      2.5,
    );
    const bondR = clamp(
      num(
        options.bondRadius,
        style === 'licorice' ? 0.16 * scale : 0.095 * scale,
      ),
      0.004,
      1.0,
    );

    let atomList: ResolvedAtom[] = [];
    let bondList: Array<[number, number, number]> = [];
    let bondsInferred = false;

    if (Array.isArray(options.atoms) && options.atoms.length > 0) {
      const capped = options.atoms.slice(0, MAX_ATOMS);
      atomList = capped.map((a, idx) => {
        const el = elementSpec(a?.element ?? 'C');
        const baseR =
          style === 'space-filling'
            ? el.vdwRadius
            : Math.max(0.38, el.covalentRadius);
        const rad = clamp(
          num(a?.radius, baseR * atomScale * scale),
          0.008,
          3.0,
        );
        const rec: ResolvedAtom = {
          el,
          p: [
            num(a?.position?.[0], 0) * scale,
            num(a?.position?.[1], 0) * scale,
            num(a?.position?.[2], 0) * scale,
          ],
          r: style === 'licorice' ? Math.max(bondR * 1.04, rad * 0.4) : rad,
          id: formatAtomId(a, el, idx),
        };
        if (typeof a?.chain === 'string') rec.chain = a.chain;
        if (typeof a?.resSeq === 'number' && Number.isFinite(a.resSeq)) {
          rec.resSeq = Math.round(a.resSeq);
        }
        if (typeof a?.resName === 'string') rec.resName = a.resName;
        if (typeof a?.atomName === 'string') rec.atomName = a.atomName;
        if (typeof a?.scalar === 'number' && Number.isFinite(a.scalar)) {
          rec.scalar = a.scalar;
        }
        if (a?.recordType === 'ATOM' || a?.recordType === 'HETATM') {
          rec.recordType = a.recordType;
        }
        return rec;
      });
      if (Array.isArray(options.bonds)) {
        for (const b of options.bonds) {
          const i = clampInt(b?.[0], 0, atomList.length - 1, -1);
          const j = clampInt(b?.[1], 0, atomList.length - 1, -1);
          if (i >= 0 && j >= 0 && i !== j) {
            bondList.push([i, j, clampInt(b?.[2], 1, 3, 1)]);
          }
        }
      } else if (style !== 'space-filling') {
        bondsInferred = true;
        for (let i = 0; i < atomList.length; i++) {
          for (let j = i + 1; j < atomList.length; j++) {
            const ai = atomList[i];
            const aj = atomList[j];
            const dist = Math.hypot(
              ai.p[0] - aj.p[0],
              ai.p[1] - aj.p[1],
              ai.p[2] - aj.p[2],
            );
            const maxCov =
              (ai.el.covalentRadius + aj.el.covalentRadius) * 1.28 * scale;
            if (dist > 0.04 * scale && dist <= maxCov) {
              bondList.push([i, j, 1]);
            }
          }
        }
      }
    } else {
      const pre = presetMolecule(options.preset ?? 'benzene');
      atomList = pre.atoms.map(([sym, posAng], idx) => {
        const el = elementSpec(sym);
        const baseR =
          style === 'space-filling'
            ? el.vdwRadius
            : Math.max(0.4, el.covalentRadius);
        const rad = baseR * atomScale * scale;
        return {
          el,
          p: [posAng[0] * scale, posAng[1] * scale, posAng[2] * scale],
          r: style === 'licorice' ? Math.max(bondR * 1.05, rad * 0.45) : rad,
          id: `${el.symbol}${idx + 1}`,
        };
      });
      bondList = style === 'space-filling' ? [] : pre.bonds;
    }

    const atomIds = atomList.map((a) => a.id);
    const atomMeta = atomList.map((a, idx) => {
      const m: Record<string, unknown> = {
        index: idx,
        id: a.id,
        element: a.el.symbol,
      };
      if (a.chain !== undefined) m.chain = a.chain;
      if (a.resSeq !== undefined) m.resSeq = a.resSeq;
      if (a.resName !== undefined) m.resName = a.resName;
      if (a.atomName !== undefined) m.atomName = a.atomName;
      if (a.scalar !== undefined) m.scalar = a.scalar;
      if (a.recordType !== undefined) m.recordType = a.recordType;
      return m;
    });

    return {
      style,
      scale,
      bondR,
      atomList,
      bondList,
      bondsInferred,
      atomIds,
      atomMeta,
    };
  }

  // --- 1. MoleculeGeometry ---
  class MoleculeGeometry extends BufferGeometry {
    constructor(options: MoleculeOptions = {}) {
      super();
      vOpt('MoleculeGeometry', options, 'preset atoms bonds style scale atomScale bondRadius sphereSegments vertexColors', {preset: 'water methane ammonia co2 ethene benzene ethanol cyclohexane caffeine', style: 'ball-and-stick space-filling licorice'}, this);
      const segs = clampInt(options.sphereSegments, 8, 48, 18);
      const useVCol = options.vertexColors !== false;
      const {
        style,
        bondR,
        atomList,
        bondList,
        bondsInferred,
        atomIds,
        atomMeta,
      } = resolveMoleculeData(options);

      const parts: RawBufs[] = [];
      for (const a of atomList) {
        const sph = buildSphere(a.p[0], a.p[1], a.p[2], a.r, segs);
        if (useVCol) paintRaw(sph, hexToRgb(a.el.cpkColor));
        parts.push(sph);
      }

      for (let bIdx = 0; bIdx < bondList.length; bIdx++) {
        const [ia, ib, order] = bondList[bIdx];
        const aa = atomList[ia];
        const ab = atomList[ib];
        const dx = ab.p[0] - aa.p[0];
        const dy = ab.p[1] - aa.p[1];
        const dz = ab.p[2] - aa.p[2];
        const dist = Math.hypot(dx, dy, dz);
        if (dist <= 1e-5) continue;
        const ux = dx / dist,
          uy = dy / dist,
          uz = dz / dist;
        let px = -uz,
          py = 0,
          pz = ux;
        if (Math.hypot(px, py, pz) < 1e-3) {
          px = 1;
          py = 0;
          pz = 0;
        } else {
          const pl = Math.hypot(px, py, pz);
          px /= pl;
          py /= pl;
          pz /= pl;
        }
        const subR = order === 1 ? bondR : bondR * (order === 2 ? 0.62 : 0.48);
        const sep = order === 2 ? subR * 1.55 : subR * 2.2;
        const offsets =
          order === 1 ? [0] : order === 2 ? [-sep, sep] : [-sep, 0, sep];
        const trimA = Math.min(dist * 0.35, aa.r * 0.55) + (bIdx % 7) * 3e-5;
        const trimB =
          Math.min(dist * 0.35, ab.r * 0.55) + ((bIdx + 3) % 7) * 3e-5;
        if (dist - trimA - trimB <= 1e-4) continue;

        const colMid: Vec3 = [
          (hexToRgb(aa.el.cpkColor)[0] + hexToRgb(ab.el.cpkColor)[0]) * 0.5,
          (hexToRgb(aa.el.cpkColor)[1] + hexToRgb(ab.el.cpkColor)[1]) * 0.5,
          (hexToRgb(aa.el.cpkColor)[2] + hexToRgb(ab.el.cpkColor)[2]) * 0.5,
        ];
        for (const off of offsets) {
          const cyl = buildCylBetween(
            aa.p[0] + ux * trimA + px * off,
            aa.p[1] + uy * trimA + py * off,
            aa.p[2] + uz * trimA + pz * off,
            ab.p[0] - ux * trimB + px * off,
            ab.p[1] - uy * trimB + py * off,
            ab.p[2] - uz * trimB + pz * off,
            subR,
            12,
          );
          if (useVCol) paintRaw(cyl, colMid);
          parts.push(cyl);
        }
      }

      applyBuffers(this, mergeRaw(parts, useVCol), 'MoleculeGeometry', {
        style,
        atomCount: atomList.length,
        bondCount: bondList.length,
        bondsInferred,
        atomIds,
        atoms: atomMeta,
      });
    }
  }

  // --- 1b. createMoleculeGroup (InstancedMesh atoms + bonds with stable per-atom IDs) ---
  function createMoleculeGroup(
    options: CreateMoleculeGroupOptions = {},
    materials: MoleculeGroupMaterials = {},
    // tslint:disable-next-line:no-any Returns THREE.Group containing InstancedMesh children.
  ): any {
    const opts = options && typeof options === 'object' ? options : {};
    const group = new Group();
    const baseName =
      typeof opts.name === 'string' && opts.name.trim().length > 0
        ? opts.name.trim()
        : 'MoleculeGroup';
    group.name = baseName;

    vOpt(
      'createMoleculeGroup',
      opts,
      'name layer preset atoms bonds style representations scale atomScale bondRadius sphereSegments cylinderSegments vertexColors colormap domain',
      {
        preset:
          'water methane ammonia co2 ethene benzene ethanol cyclohexane caffeine',
        style: 'ball-and-stick space-filling licorice',
        colormap: _e0,
      },
      group,
    );

    type MolRep = 'ball-and-stick' | 'space-filling' | 'licorice';
    const reps: MolRep[] = [];
    if (opts.representations !== undefined) {
      if (!Array.isArray(opts.representations)) {
        pushDiag(
          group,
          'TL211',
          'createMoleculeGroup.representations',
          'createMoleculeGroup representations must be an array of "ball-and-stick" | "space-filling" | "licorice".',
        );
      } else {
        for (const r of opts.representations) {
          if (r === 'ball-and-stick' || r === 'space-filling' || r === 'licorice') {
            if (!reps.includes(r)) reps.push(r);
          } else {
            pushDiag(
              group,
              'TL211',
              'createMoleculeGroup.representations',
              `Invalid molecule representation "${String(r)}"; expected ball-and-stick, space-filling, or licorice.`,
            );
          }
        }
      }
    }
    if (reps.length === 0) {
      const s = opts.style;
      reps.push(
        s === 'space-filling' || s === 'licorice' ? s : 'ball-and-stick',
      );
    }
    const useInstanceColors = opts.vertexColors !== false;

    const segs = clampInt(opts.sphereSegments, 8, 36, 14);
    const cylSegs = clampInt(opts.cylinderSegments, 6, 24, 10);
    const atomMat =
      materials?.atom ??
      new MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.35,
        metalness: 0.1,
      });
    const bondMat = materials?.bond ?? atomMat;

    const unitSphereGeom = new BufferGeometry();
    applyBuffers(unitSphereGeom, buildSphere(0, 0, 0, 1, segs), 'MoleculeAtomUnitSphere', {});
    const unitCylGeom = new BufferGeometry();
    applyBuffers(
      unitCylGeom,
      buildCylBetween(0, -0.5, 0, 0, 0.5, 0, 1, cylSegs),
      'MoleculeBondUnitCylinder',
      {},
    );

    const primaryData = resolveMoleculeData(opts, reps[0]);
    const useScalarColor =
      opts.colormap !== undefined &&
      primaryData.atomList.some((a) => a.scalar !== undefined);
    let scalarLo = Infinity;
    let scalarHi = -Infinity;
    if (useScalarColor) {
      for (const a of primaryData.atomList) {
        if (a.scalar !== undefined) {
          if (a.scalar < scalarLo) scalarLo = a.scalar;
          if (a.scalar > scalarHi) scalarHi = a.scalar;
        }
      }
      const dom = parseRange2(opts.domain);
      if (dom) {
        scalarLo = dom[0];
        scalarHi = dom[1];
      } else if (!Number.isFinite(scalarLo) || !Number.isFinite(scalarHi)) {
        scalarLo = 0;
        scalarHi = 1;
      }
    }
    const scalarRange: [number, number] | undefined = useScalarColor
      ? [scalarLo, scalarHi]
      : undefined;

    const atomRgbFor = (a: ResolvedAtom): Vec3 => {
      if (useScalarColor && a.scalar !== undefined && opts.colormap) {
        const span = scalarHi - scalarLo;
        const t =
          Math.abs(span) > 1e-12 ? clamp((a.scalar - scalarLo) / span, 0, 1) : 0.5;
        return sampleColormap(opts.colormap, t);
      }
      return hexToRgb(a.el.cpkColor);
    };

    const m4 = new Matrix4();
    const posV = new Vector3();
    const sclV = new Vector3();
    const qIdent = new Quaternion();
    const qBond = new Quaternion();
    const yUp = new Vector3(0, 1, 0);
    const dirV = new Vector3();
    const tmpCol = new Color();

    let anyBondsInferred = primaryData.bondsInferred;
    let maxBondCount = primaryData.bondList.length;

    for (let rIdx = 0; rIdx < reps.length; rIdx++) {
      const rep = reps[rIdx];
      const data = rIdx === 0 ? primaryData : resolveMoleculeData(opts, rep);
      if (data.bondsInferred) anyBondsInferred = true;
      if (data.bondList.length > maxBondCount) maxBondCount = data.bondList.length;
      const repGroup = new Group();
      repGroup.name = `${baseName}_${rep}`;
      repGroup.visible = rIdx === 0;
      repGroup.userData = {
        representation: rep,
        ...(opts.layer ? {layer: opts.layer} : {}),
      };

      if (data.atomList.length > 0 && typeof InstancedMesh === 'function') {
        const atomsInst = new InstancedMesh(
          unitSphereGeom,
          atomMat,
          data.atomList.length,
        );
        atomsInst.name = `${baseName}_${rep}_Atoms`;
        for (let i = 0; i < data.atomList.length; i++) {
          const a = data.atomList[i];
          posV.set(a.p[0], a.p[1], a.p[2]);
          sclV.set(a.r, a.r, a.r);
          m4.compose(posV, qIdent, sclV);
          atomsInst.setMatrixAt(i, m4);
          if (useInstanceColors && typeof atomsInst.setColorAt === 'function') {
            const [cr, cg, cb] = atomRgbFor(a);
            tmpCol.setRGB(cr, cg, cb);
            atomsInst.setColorAt(i, tmpCol);
          }
        }
        if (atomsInst.instanceMatrix) atomsInst.instanceMatrix.needsUpdate = true;
        if (atomsInst.instanceColor) atomsInst.instanceColor.needsUpdate = true;
        // Keep `atomsInst.userData` lean so bounded selection extras preserve `instanceIds`
        // and layer/colormap metadata across Web, iOS, and Android.
        atomsInst.userData = {
          role: 'atoms',
          representation: rep,
          instanceIds: data.atomIds.slice(),
          ...(opts.layer ? {layer: opts.layer} : {}),
          ...(opts.colormap && scalarRange
            ? {colormap: opts.colormap, range: scalarRange}
            : {}),
        };
        repGroup.add(atomsInst);
      }

      if (rep !== 'space-filling' && data.bondList.length > 0 && typeof InstancedMesh === 'function') {
        const segsOut: Array<{
          mid: Vec3;
          dir: Vec3;
          len: number;
          r: number;
          col: Vec3;
          id: string;
        }> = [];
        for (let bIdx = 0; bIdx < data.bondList.length; bIdx++) {
          const [ia, ib, order] = data.bondList[bIdx];
          const aa = data.atomList[ia];
          const ab = data.atomList[ib];
          const dx = ab.p[0] - aa.p[0];
          const dy = ab.p[1] - aa.p[1];
          const dz = ab.p[2] - aa.p[2];
          const dist = Math.hypot(dx, dy, dz);
          if (dist <= 1e-5) continue;
          const ux = dx / dist,
            uy = dy / dist,
            uz = dz / dist;
          let px = -uz,
            py = 0,
            pz = ux;
          if (Math.hypot(px, py, pz) < 1e-3) {
            px = 1;
            py = 0;
            pz = 0;
          } else {
            const pl = Math.hypot(px, py, pz);
            px /= pl;
            py /= pl;
            pz /= pl;
          }
          const subR =
            order === 1
              ? data.bondR
              : data.bondR * (order === 2 ? 0.62 : 0.48);
          const sep = order === 2 ? subR * 1.55 : subR * 2.2;
          const offsets =
            order === 1 ? [0] : order === 2 ? [-sep, sep] : [-sep, 0, sep];
          const trimA = Math.min(dist * 0.35, aa.r * 0.55);
          const trimB = Math.min(dist * 0.35, ab.r * 0.55);
          const segLen = dist - trimA - trimB;
          if (segLen <= 1e-4) continue;
          const cA = atomRgbFor(aa);
          const cB = atomRgbFor(ab);
          const colMid: Vec3 = [
            (cA[0] + cB[0]) * 0.5,
            (cA[1] + cB[1]) * 0.5,
            (cA[2] + cB[2]) * 0.5,
          ];
          const ax0 = aa.p[0] + ux * trimA;
          const ay0 = aa.p[1] + uy * trimA;
          const az0 = aa.p[2] + uz * trimA;
          const bx0 = ab.p[0] - ux * trimB;
          const by0 = ab.p[1] - uy * trimB;
          const bz0 = ab.p[2] - uz * trimB;
          for (let oi = 0; oi < offsets.length; oi++) {
            const off = offsets[oi];
            segsOut.push({
              mid: [
                (ax0 + bx0) * 0.5 + px * off,
                (ay0 + by0) * 0.5 + py * off,
                (az0 + bz0) * 0.5 + pz * off,
              ],
              dir: [ux, uy, uz],
              len: segLen,
              r: subR,
              col: colMid,
              id:
                offsets.length === 1
                  ? `${aa.id}-${ab.id}`
                  : `${aa.id}-${ab.id}#${oi + 1}`,
            });
          }
        }
        if (segsOut.length > 0) {
          const bondsInst = new InstancedMesh(
            unitCylGeom,
            bondMat,
            segsOut.length,
          );
          bondsInst.name = `${baseName}_${rep}_Bonds`;
          const bondIds: string[] = [];
          for (let k = 0; k < segsOut.length; k++) {
            const seg = segsOut[k];
            posV.set(seg.mid[0], seg.mid[1], seg.mid[2]);
            dirV.set(seg.dir[0], seg.dir[1], seg.dir[2]);
            if (seg.dir[1] < -0.9999) {
              qBond.set(1, 0, 0, 0);
            } else {
              qBond.setFromUnitVectors(yUp, dirV);
            }
            sclV.set(seg.r, seg.len, seg.r);
            m4.compose(posV, qBond, sclV);
            bondsInst.setMatrixAt(k, m4);
            if (useInstanceColors && typeof bondsInst.setColorAt === 'function') {
              tmpCol.setRGB(seg.col[0], seg.col[1], seg.col[2]);
              bondsInst.setColorAt(k, tmpCol);
            }
            bondIds.push(seg.id);
          }
          if (bondsInst.instanceMatrix) bondsInst.instanceMatrix.needsUpdate = true;
          if (bondsInst.instanceColor) bondsInst.instanceColor.needsUpdate = true;
          bondsInst.userData = {
            role: 'bonds',
            representation: rep,
            instanceIds: bondIds,
            bondsInferred: data.bondsInferred,
            ...(opts.layer ? {layer: opts.layer} : {}),
          };
          repGroup.add(bondsInst);
        }
      }

      group.add(repGroup);
    }

    group.userData = {
      kitPart: 'MoleculeGroup',
      style: reps[0],
      representations: reps,
      atomCount: primaryData.atomList.length,
      bondCount: maxBondCount,
      bondsInferred: anyBondsInferred,
      atomIds: primaryData.atomIds,
      ...(opts.layer ? {layer: opts.layer} : {}),
      ...(opts.colormap && scalarRange
        ? {colormap: opts.colormap, range: scalarRange}
        : {}),
    };
    return group;
  }

  // --- 2. CrystalLatticeGeometry ---
  class CrystalLatticeGeometry extends BufferGeometry {
    constructor(options: CrystalLatticeOptions = {}) {
      super();
      vOpt('CrystalLatticeGeometry', options, 'lattice cells latticeConstant vectors basis vacancies millerPlanes atomRadius bondRadius includeBonds showUnitCell sphereSegments origin', {lattice: 'sc bcc fcc hcp diamond nacl graphene perovskite', origin: 'center corner'}, this);
      const lattice = options.lattice ?? 'fcc';
      const rawCells = options.cells;
      const nx = clampInt(
        Array.isArray(rawCells) ? rawCells[0] : rawCells,
        1,
        6,
        lattice === 'graphene' ? 3 : 2,
      );
      const ny = clampInt(
        Array.isArray(rawCells) ? rawCells[1] : rawCells,
        1,
        6,
        lattice === 'graphene' && rawCells == null ? 1 : 2,
      );
      const nz = clampInt(
        Array.isArray(rawCells) ? rawCells[2] : rawCells,
        1,
        6,
        lattice === 'graphene' ? 3 : 2,
      );
      const a0 = clamp(num(options.latticeConstant, 0.45), 0.08, 4.0);
      const atomR = clamp(
        num(options.atomRadius, a0 * (lattice === 'graphene' ? 0.13 : 0.16)),
        a0 * 0.04,
        a0 * 0.38,
      );
      const bondR = clamp(
        num(options.bondRadius, atomR * 0.28),
        0.003,
        atomR * 0.7,
      );
      const includeBonds = options.includeBonds !== false;
      const showBox = options.showUnitCell === true;
      const segs = clampInt(options.sphereSegments, 8, 32, 14);
      const origin = options.origin ?? 'center';

      const siteMap = new Map<string, {p: Vec3; uvw: Vec3; sp: number}>();
      let vecA1: Vec3 = [a0, 0, 0];
      let vecA2: Vec3 = [0, a0, 0];
      let vecA3: Vec3 = [0, 0, a0];
      let hasCustomVectors = false;
      if (Array.isArray(options.vectors) && options.vectors.length >= 3) {
        const v1 = options.vectors[0];
        const v2 = options.vectors[1];
        const v3 = options.vectors[2];
        const c1: Vec3 = [
          clamp(num(v1?.[0], a0), -10, 10),
          clamp(num(v1?.[1], 0), -10, 10),
          clamp(num(v1?.[2], 0), -10, 10),
        ];
        const c2: Vec3 = [
          clamp(num(v2?.[0], 0), -10, 10),
          clamp(num(v2?.[1], a0), -10, 10),
          clamp(num(v2?.[2], 0), -10, 10),
        ];
        const c3: Vec3 = [
          clamp(num(v3?.[0], 0), -10, 10),
          clamp(num(v3?.[1], 0), -10, 10),
          clamp(num(v3?.[2], a0), -10, 10),
        ];
        const det =
          c1[0] * (c2[1] * c3[2] - c2[2] * c3[1]) -
          c1[1] * (c2[0] * c3[2] - c2[2] * c3[0]) +
          c1[2] * (c2[0] * c3[1] - c2[1] * c3[0]);
        if (Math.abs(det) > 1e-4) {
          vecA1 = c1;
          vecA2 = c2;
          vecA3 = c3;
          hasCustomVectors = true;
        }
      }

      const addSite = (
        px: number,
        py: number,
        pz: number,
        sp: number,
        u = px / a0,
        v = py / a0,
        w = pz / a0,
      ) => {
        const key = `${Math.round((px / a0) * 100)},${Math.round((py / a0) * 100)},${Math.round((pz / a0) * 100)}`;
        if (!siteMap.has(key) && siteMap.size < MAX_ATOMS) {
          siteMap.set(key, {p: [px, py, pz], uvw: [u, v, w], sp});
        }
      };

      const addFractionalSite = (
        u: number,
        v: number,
        w: number,
        sp: number,
      ) => {
        const px = u * vecA1[0] + v * vecA2[0] + w * vecA3[0];
        const py = u * vecA1[1] + v * vecA2[1] + w * vecA3[1];
        const pz = u * vecA1[2] + v * vecA2[2] + w * vecA3[2];
        addSite(px, py, pz, sp, u, v, w);
      };

      let nnFactor = 1.05;
      let spanBox: Vec3 = [nx * a0, ny * a0, nz * a0];
      const hasCustomBasis =
        Array.isArray(options.basis) && options.basis.length > 0;
      const customSpeciesMeta: Array<{rad: number; col: Vec3}> = [];

      if (hasCustomBasis) {
        const cappedBasis = options.basis!.slice(0, 32);
        const expandedBasis: Array<[number, number, number, number]> = [];
        for (let bIdx = 0; bIdx < cappedBasis.length; bIdx++) {
          const item = cappedBasis[bIdx];
          const el = elementSpec(item?.element ?? 'C');
          const rad = clamp(
            num(
              item?.radius,
              atomR * clamp(el.covalentRadius / 0.77, 0.65, 1.35),
            ),
            a0 * 0.04,
            a0 * 0.42,
          );
          const colHex =
            typeof item?.color === 'number' && Number.isFinite(item.color)
              ? item.color
              : el.cpkColor;
          customSpeciesMeta.push({rad, col: hexToRgb(colHex)});
          const rawF = item?.fractional ?? item?.position ?? [0, 0, 0];
          const fx = clamp(num(rawF?.[0], 0), 0, 1);
          const fy = clamp(num(rawF?.[1], 0), 0, 1);
          const fz = clamp(num(rawF?.[2], 0), 0, 1);
          const xs = fx < 1e-4 ? [0, 1] : [fx];
          const ys = fy < 1e-4 ? [0, 1] : [fy];
          const zs = fz < 1e-4 ? [0, 1] : [fz];
          for (const xVal of xs) {
            for (const yVal of ys) {
              for (const zVal of zs) {
                expandedBasis.push([xVal, yVal, zVal, bIdx]);
              }
            }
          }
        }
        nnFactor = 0.95;
        for (let cx = 0; cx < nx; cx++) {
          for (let cy = 0; cy < ny; cy++) {
            for (let cz = 0; cz < nz; cz++) {
              for (const [fx, fy, fz, sp] of expandedBasis) {
                addFractionalSite(cx + fx, cy + fy, cz + fz, sp);
              }
            }
          }
        }
        spanBox = [
          nx * (vecA1[0] + vecA2[0] + vecA3[0]),
          ny * (vecA1[1] + vecA2[1] + vecA3[1]),
          nz * (vecA1[2] + vecA2[2] + vecA3[2]),
        ];
      } else if (lattice === 'hcp' && !hasCustomVectors) {
        const s3 = Math.sqrt(3) * 0.5;
        const c0 = Math.sqrt(8 / 3) * a0;
        nnFactor = 1.05;
        for (let cx = 0; cx < nx; cx++) {
          for (let cy = 0; cy < ny; cy++) {
            for (let cz = 0; cz < nz; cz++) {
              for (let ix = 0; ix <= 1; ix++) {
                for (let iy = 0; iy <= 1; iy++) {
                  for (let iz = 0; iz <= 1; iz++) {
                    const u = cx + ix;
                    const w = cz + iz;
                    addSite(
                      (u + 0.5 * w) * a0,
                      (cy + iy) * c0,
                      w * s3 * a0,
                      0,
                      u,
                      cy + iy,
                      w,
                    );
                  }
                }
              }
              const uB = cx + 1 / 3;
              const wB = cz + 1 / 3;
              addSite(
                (uB + 0.5 * wB) * a0,
                (cy + 0.5) * c0,
                wB * s3 * a0,
                1,
                uB,
                cy + 0.5,
                wB,
              );
            }
          }
        }
        spanBox = [(nx + 0.5 * nz) * a0, ny * c0, nz * s3 * a0];
      } else if (lattice === 'graphene' && !hasCustomVectors) {
        // 2D honeycomb sp2 sheet in XZ (with AB Bernal stacking along Y when ny > 1)
        const s3 = Math.sqrt(3) * 0.5;
        const layerGap = a0 * 1.36;
        nnFactor = 0.62; // 1 / sqrt(3) = 0.577
        for (let cy = 0; cy < ny; cy++) {
          const shift = cy % 2 === 1 ? 1 / 3 : 0;
          const py = cy * layerGap;
          for (let cx = 0; cx <= nx; cx++) {
            for (let cz = 0; cz <= nz; cz++) {
              const u0 = cx + shift;
              const w0 = cz + shift;
              addSite((u0 + 0.5 * w0) * a0, py, w0 * s3 * a0, 0, u0, cy, w0);
              if (cx < nx && cz < nz) {
                const u1 = cx + 1 / 3 + shift;
                const w1 = cz + 1 / 3 + shift;
                addSite((u1 + 0.5 * w1) * a0, py, w1 * s3 * a0, 0, u1, cy, w1);
              }
            }
          }
        }
        spanBox = [
          (nx + 0.5 * nz) * a0,
          Math.max(0, ny - 1) * layerGap,
          nz * s3 * a0,
        ];
      } else {
        // Cubic Bravais / compound lattices (supports custom Bravais vectors!)
        const cornerAndFaces = (
          includeFace: boolean,
        ): Array<[number, number, number, number]> => {
          const list: Array<[number, number, number, number]> = [];
          for (let ix = 0; ix <= 1; ix++) {
            for (let iy = 0; iy <= 1; iy++) {
              for (let iz = 0; iz <= 1; iz++) {
                list.push([ix, iy, iz, 0]);
              }
            }
          }
          if (includeFace) {
            list.push(
              [0.5, 0.5, 0, 0],
              [0.5, 0.5, 1, 0],
              [0.5, 0, 0.5, 0],
              [0.5, 1, 0.5, 0],
              [0, 0.5, 0.5, 0],
              [1, 0.5, 0.5, 0],
            );
          }
          return list;
        };

        let basis: Array<[number, number, number, number]>;
        if (lattice === 'sc') {
          basis = cornerAndFaces(false);
          nnFactor = 1.05;
        } else if (lattice === 'bcc') {
          basis = [...cornerAndFaces(false), [0.5, 0.5, 0.5, 0]];
          nnFactor = 0.88;
        } else if (lattice === 'diamond') {
          basis = [
            ...cornerAndFaces(true),
            [0.25, 0.25, 0.25, 0],
            [0.75, 0.75, 0.25, 0],
            [0.75, 0.25, 0.75, 0],
            [0.25, 0.75, 0.75, 0],
          ];
          nnFactor = 0.45;
        } else if (lattice === 'nacl') {
          basis = [];
          for (let ix = 0; ix <= 2; ix++) {
            for (let iy = 0; iy <= 2; iy++) {
              for (let iz = 0; iz <= 2; iz++) {
                basis.push([ix * 0.5, iy * 0.5, iz * 0.5, (ix + iy + iz) % 2]);
              }
            }
          }
          nnFactor = 0.53;
        } else if (lattice === 'perovskite') {
          // ABX3 cubic perovskite: corner A (sp=0), body-center B (sp=1), 6 face-center X oxygens (sp=2)
          basis = [
            ...cornerAndFaces(false),
            [0.5, 0.5, 0.5, 1],
            [0.5, 0.5, 0, 2],
            [0.5, 0.5, 1, 2],
            [0.5, 0, 0.5, 2],
            [0.5, 1, 0.5, 2],
            [0, 0.5, 0.5, 2],
            [1, 0.5, 0.5, 2],
          ];
          nnFactor = 0.53; // B-X octahedral bonds of length 0.5 * a0!
        } else {
          basis = cornerAndFaces(true);
          nnFactor = 0.73;
        }

        for (let cx = 0; cx < nx; cx++) {
          for (let cy = 0; cy < ny; cy++) {
            for (let cz = 0; cz < nz; cz++) {
              for (const [fx, fy, fz, sp] of basis) {
                addFractionalSite(cx + fx, cy + fy, cz + fz, sp);
              }
            }
          }
        }
        spanBox = [
          nx * (vecA1[0] + vecA2[0] + vecA3[0]),
          ny * (vecA1[1] + vecA2[1] + vecA3[1]),
          nz * (vecA1[2] + vecA2[2] + vecA3[2]),
        ];
      }

      // Apply crystallographic point-defect vacancies (Schottky / Frenkel defects)
      let sites = Array.from(siteMap.values());
      if (
        Array.isArray(options.vacancies) &&
        options.vacancies.length > 0 &&
        sites.length > 1
      ) {
        const filtered = sites.filter((s) => {
          for (const vac of options.vacancies!) {
            if (!Array.isArray(vac) || vac.length < 3) continue;
            const vu = num(vac[0], NaN);
            const vv = num(vac[1], NaN);
            const vw = num(vac[2], NaN);
            if (
              !Number.isFinite(vu) ||
              !Number.isFinite(vv) ||
              !Number.isFinite(vw)
            ) {
              continue;
            }
            if (vac.length >= 4 && Number.isFinite(Number(vac[3]))) {
              if (
                s.sp === Math.round(Number(vac[3])) &&
                Math.hypot(s.uvw[0] - vu, s.uvw[1] - vv, s.uvw[2] - vw) < 0.12
              ) {
                return false;
              }
            } else if (
              Math.hypot(s.uvw[0] - vu, s.uvw[1] - vv, s.uvw[2] - vw) < 0.09 ||
              Math.hypot(
                s.uvw[0] / nx - vu,
                s.uvw[1] / ny - vv,
                s.uvw[2] / nz - vw,
              ) < 0.06
            ) {
              return false;
            }
          }
          return true;
        });
        if (filtered.length > 0) sites = filtered;
      }

      // Adaptively cap sphere segments when a dense supercell has many sites so
      // total triangles stay well within SECURITY_3D_MAX_INDICES (300,000).
      let atomSegs = segs;
      while (
        atomSegs > 8 &&
        sites.length * (atomSegs * Math.max(4, Math.floor(atomSegs / 2)) * 6) >
          220000
      ) {
        atomSegs = Math.max(8, atomSegs - 2);
      }

      const parts: RawBufs[] = [];
      for (const s of sites) {
        let rad = atomR;
        let col = hexToRgb(0xd97706);
        if (hasCustomBasis && customSpeciesMeta[s.sp]) {
          rad = customSpeciesMeta[s.sp].rad;
          col = customSpeciesMeta[s.sp].col;
        } else if (lattice === 'nacl') {
          rad = s.sp === 1 ? atomR * 1.22 : atomR * 0.85;
          col = hexToRgb(s.sp === 0 ? 0x8b5cf6 : 0x22c55e);
        } else if (lattice === 'perovskite') {
          rad =
            s.sp === 0
              ? atomR * 1.22
              : s.sp === 1
                ? atomR * 0.92
                : atomR * 0.78;
          col = hexToRgb(
            s.sp === 0 ? 0x8b5cf6 : s.sp === 1 ? 0x38bdf8 : 0xef4444,
          );
        } else if (lattice === 'diamond') {
          col = hexToRgb(0x38bdf8);
        } else if (lattice === 'graphene') {
          col = hexToRgb(0x334155);
        } else if (lattice === 'hcp') {
          col = hexToRgb(s.sp === 0 ? 0x38bdf8 : 0x818cf8);
        }
        parts.push(
          paintRaw(buildSphere(s.p[0], s.p[1], s.p[2], rad, atomSegs), col),
        );
      }

      const cellLenMax = Math.max(
        a0,
        Math.hypot(vecA1[0], vecA1[1], vecA1[2]),
        Math.hypot(vecA2[0], vecA2[1], vecA2[2]),
        Math.hypot(vecA3[0], vecA3[1], vecA3[2]),
      );
      if (includeBonds) {
        const maxBond = cellLenMax * nnFactor;
        const bondCol = hexToRgb(0x94a3b8);
        let bCount = 0;
        for (let i = 0; i < sites.length; i++) {
          for (let j = i + 1; j < sites.length; j++) {
            if (
              !hasCustomBasis &&
              lattice === 'perovskite' &&
              !(
                (sites[i].sp === 1 && sites[j].sp === 2) ||
                (sites[i].sp === 2 && sites[j].sp === 1)
              )
            ) {
              continue;
            }
            const a = sites[i].p;
            const b = sites[j].p;
            const dist = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
            if (dist > 1e-4 && dist <= maxBond) {
              const ux = (b[0] - a[0]) / dist;
              const uy = (b[1] - a[1]) / dist;
              const uz = (b[2] - a[2]) / dist;
              const trim = atomR * 0.55 + (bCount % 7) * 3e-5;
              if (dist - 2 * trim > 1e-4) {
                parts.push(
                  paintRaw(
                    buildCylBetween(
                      a[0] + ux * trim,
                      a[1] + uy * trim,
                      a[2] + uz * trim,
                      b[0] - ux * trim,
                      b[1] - uy * trim,
                      b[2] - uz * trim,
                      bondR,
                      10,
                    ),
                    bondCol,
                  ),
                );
                bCount++;
              }
            }
          }
        }
      }

      // Supercell span basis vectors A1, A2, A3 for unit-cell box and (hkl) Miller planes
      const supA1: Vec3 = hasCustomVectors
        ? [nx * vecA1[0], nx * vecA1[1], nx * vecA1[2]]
        : [spanBox[0], 0, 0];
      const supA2: Vec3 = hasCustomVectors
        ? [ny * vecA2[0], ny * vecA2[1], ny * vecA2[2]]
        : [0, Math.max(a0 * 0.5, spanBox[1]), 0];
      const supA3: Vec3 = hasCustomVectors
        ? [nz * vecA3[0], nz * vecA3[1], nz * vecA3[2]]
        : [0, 0, spanBox[2]];
      const mapSupercellFrac = (u: number, v: number, w: number): Vec3 => [
        u * supA1[0] + v * supA2[0] + w * supA3[0],
        u * supA1[1] + v * supA2[1] + w * supA3[1],
        u * supA1[2] + v * supA2[2] + w * supA3[2],
      ];

      // Watertight extruded (hkl) Miller plane slabs via Sutherland-Hodgman unit-cube clipping
      let millerPlaneCount = 0;
      if (
        Array.isArray(options.millerPlanes) &&
        options.millerPlanes.length > 0
      ) {
        const planeColors = [0x38bdf8, 0xf43f5e, 0xa855f7, 0x22c55e];
        const cappedPlanes = options.millerPlanes.slice(0, 8);
        for (let pIdx = 0; pIdx < cappedPlanes.length; pIdx++) {
          const spec = cappedPlanes[pIdx];
          let h = num(spec?.hkl?.[0], 0);
          let k = num(spec?.hkl?.[1], 0);
          let l = num(spec?.hkl?.[2], 0);
          if (Math.hypot(h, k, l) < 1e-6) {
            h = 1;
            k = 1;
            l = 1;
          }
          let fMin = Infinity;
          let fMax = -Infinity;
          for (let cu = 0; cu <= 1; cu++) {
            for (let cv = 0; cv <= 1; cv++) {
              for (let cw = 0; cw <= 1; cw++) {
                const f = h * cu + k * cv + l * cw;
                if (f < fMin) fMin = f;
                if (f > fMax) fMax = f;
              }
            }
          }
          const fSpan = Math.max(1e-6, fMax - fMin);
          const rawD = spec?.intercept ?? spec?.d;
          let dVal =
            rawD !== undefined && Number.isFinite(Number(rawD))
              ? Number(rawD)
              : fMin + fSpan * 0.5;
          const loLim = fMin + fSpan * 0.12;
          const hiLim = fMax - fSpan * 0.12;
          if (dVal < loLim || dVal > hiLim) {
            // Preserve exact d=1 when it lies well inside (fMin, fMax), e.g. (111) where fMin=0, fMax=3
            dVal = clamp(dVal, loLim, hiLim);
          }

          // Build large initial quad on h*u + k*v + l*w = dVal in fractional (u, v, w) space
          const nLen2 = h * h + k * k + l * l;
          const nLen = Math.sqrt(nLen2);
          const nxF = h / nLen,
            nyF = k / nLen,
            nzF = l / nLen;
          const distFromMid = (dVal - (h * 0.5 + k * 0.5 + l * 0.5)) / nLen2;
          const p0: Vec3 = [
            0.5 + h * distFromMid,
            0.5 + k * distFromMid,
            0.5 + l * distFromMid,
          ];
          const ref: Vec3 = Math.abs(nyF) < 0.9 ? [0, 1, 0] : [1, 0, 0];
          let t1x = ref[1] * nzF - ref[2] * nyF;
          let t1y = ref[2] * nxF - ref[0] * nzF;
          let t1z = ref[0] * nyF - ref[1] * nxF;
          const t1l = Math.hypot(t1x, t1y, t1z) || 1;
          t1x /= t1l;
          t1y /= t1l;
          t1z /= t1l;
          const t2x = nyF * t1z - nzF * t1y;
          const t2y = nzF * t1x - nxF * t1z;
          const t2z = nxF * t1y - nyF * t1x;
          const R = 4.0;
          let poly: Vec3[] = [
            [
              p0[0] + R * (-t1x - t2x),
              p0[1] + R * (-t1y - t2y),
              p0[2] + R * (-t1z - t2z),
            ],
            [
              p0[0] + R * (t1x - t2x),
              p0[1] + R * (t1y - t2y),
              p0[2] + R * (t1z - t2z),
            ],
            [
              p0[0] + R * (t1x + t2x),
              p0[1] + R * (t1y + t2y),
              p0[2] + R * (t1z + t2z),
            ],
            [
              p0[0] + R * (-t1x + t2x),
              p0[1] + R * (-t1y + t2y),
              p0[2] + R * (-t1z + t2z),
            ],
          ];

          // Clip against the 6 half-spaces of [0, 1]^3: coord[axis] >= 0 and coord[axis] <= 1
          const clipHalfSpace = (
            pts: Vec3[],
            axis: 0 | 1 | 2,
            sign: 1 | -1,
            bound: number,
          ): Vec3[] => {
            const out: Vec3[] = [];
            const m = pts.length;
            if (m === 0) return out;
            for (let i = 0; i < m; i++) {
              const cur = pts[i];
              const nxt = pts[(i + 1) % m];
              const dCur = (cur[axis] - bound) * sign;
              const dNxt = (nxt[axis] - bound) * sign;
              const inCur = dCur >= -1e-7;
              const inNxt = dNxt >= -1e-7;
              if (inCur && inNxt) {
                out.push(nxt);
              } else if (inCur && !inNxt) {
                const t = dCur / (dCur - dNxt);
                out.push([
                  cur[0] + (nxt[0] - cur[0]) * t,
                  cur[1] + (nxt[1] - cur[1]) * t,
                  cur[2] + (nxt[2] - cur[2]) * t,
                ]);
              } else if (!inCur && inNxt) {
                const t = dCur / (dCur - dNxt);
                out.push(
                  [
                    cur[0] + (nxt[0] - cur[0]) * t,
                    cur[1] + (nxt[1] - cur[1]) * t,
                    cur[2] + (nxt[2] - cur[2]) * t,
                  ],
                  nxt,
                );
              }
            }
            return out;
          };

          for (const axis of [0, 1, 2] as const) {
            poly = clipHalfSpace(poly, axis, 1, 0);
            poly = clipHalfSpace(poly, axis, -1, 1);
          }

          // Deduplicate consecutive clipped vertices
          const cleanPoly: Vec3[] = [];
          for (const pt of poly) {
            const prev = cleanPoly[cleanPoly.length - 1];
            if (
              !prev ||
              Math.hypot(pt[0] - prev[0], pt[1] - prev[1], pt[2] - prev[2]) >
                1e-4
            ) {
              cleanPoly.push(pt);
            }
          }
          if (
            cleanPoly.length > 2 &&
            Math.hypot(
              cleanPoly[0][0] - cleanPoly[cleanPoly.length - 1][0],
              cleanPoly[0][1] - cleanPoly[cleanPoly.length - 1][1],
              cleanPoly[0][2] - cleanPoly[cleanPoly.length - 1][2],
            ) < 1e-4
          ) {
            cleanPoly.pop();
          }
          if (cleanPoly.length < 3) continue;

          const worldPoly = cleanPoly.map((p) =>
            mapSupercellFrac(p[0], p[1], p[2]),
          );
          const e1x = worldPoly[1][0] - worldPoly[0][0];
          const e1y = worldPoly[1][1] - worldPoly[0][1];
          const e1z = worldPoly[1][2] - worldPoly[0][2];
          const e2x = worldPoly[2][0] - worldPoly[0][0];
          const e2y = worldPoly[2][1] - worldPoly[0][1];
          const e2z = worldPoly[2][2] - worldPoly[0][2];
          let pnx = e1y * e2z - e1z * e2y;
          let pny = e1z * e2x - e1x * e2z;
          let pnz = e1x * e2y - e1y * e2x;
          const pnl = Math.hypot(pnx, pny, pnz);
          if (pnl < 1e-6) continue;
          pnx /= pnl;
          pny /= pnl;
          pnz /= pnl;

          const halfT =
            clamp(num(spec?.thickness, a0 * 0.045), a0 * 0.008, a0 * 0.3) * 0.5;
          const m = worldPoly.length;
          const sPos: number[] = [];
          const sNrm: number[] = [];
          const sUv: number[] = [];
          const sIdx: number[] = [];

          // Front cap (+pn)
          for (let i = 0; i < m; i++) {
            const wp = worldPoly[i];
            sPos.push(
              wp[0] + pnx * halfT,
              wp[1] + pny * halfT,
              wp[2] + pnz * halfT,
            );
            sNrm.push(pnx, pny, pnz);
            sUv.push(cleanPoly[i][0], cleanPoly[i][2]);
          }
          for (let i = 1; i < m - 1; i++) {
            sIdx.push(0, i, i + 1);
          }

          // Back cap (-pn)
          for (let i = 0; i < m; i++) {
            const wp = worldPoly[i];
            sPos.push(
              wp[0] - pnx * halfT,
              wp[1] - pny * halfT,
              wp[2] - pnz * halfT,
            );
            sNrm.push(-pnx, -pny, -pnz);
            sUv.push(cleanPoly[i][0], cleanPoly[i][2]);
          }
          for (let i = 1; i < m - 1; i++) {
            sIdx.push(m, m + i + 1, m + i);
          }

          // Perimeter side walls
          let vOff = m * 2;
          for (let i = 0; i < m; i++) {
            const pA = worldPoly[i];
            const pB = worldPoly[(i + 1) % m];
            const edx = pB[0] - pA[0];
            const edy = pB[1] - pA[1];
            const edz = pB[2] - pA[2];
            let snx = edy * pnz - edz * pny;
            let sny = edz * pnx - edx * pnz;
            let snz = edx * pny - edy * pnx;
            const snl = Math.hypot(snx, sny, snz) || 1;
            snx /= snl;
            sny /= snl;
            snz /= snl;
            sPos.push(
              pA[0] - pnx * halfT,
              pA[1] - pny * halfT,
              pA[2] - pnz * halfT,
              pB[0] - pnx * halfT,
              pB[1] - pny * halfT,
              pB[2] - pnz * halfT,
              pB[0] + pnx * halfT,
              pB[1] + pny * halfT,
              pB[2] + pnz * halfT,
              pA[0] + pnx * halfT,
              pA[1] + pny * halfT,
              pA[2] + pnz * halfT,
            );
            sNrm.push(
              snx,
              sny,
              snz,
              snx,
              sny,
              snz,
              snx,
              sny,
              snz,
              snx,
              sny,
              snz,
            );
            sUv.push(0, 0, 1, 0, 1, 1, 0, 1);
            sIdx.push(vOff, vOff + 1, vOff + 2, vOff, vOff + 2, vOff + 3);
            vOff += 4;
          }

          const pColHex =
            typeof spec?.color === 'number' && Number.isFinite(spec.color)
              ? spec.color
              : planeColors[pIdx % planeColors.length];
          parts.push(
            paintRaw(
              {pos: sPos, nrm: sNrm, uv: sUv, idx: sIdx},
              hexToRgb(pColHex),
            ),
          );
          millerPlaneCount++;
        }
      }

      if (showBox) {
        const corners: Vec3[] = [
          mapSupercellFrac(0, 0, 0),
          mapSupercellFrac(1, 0, 0),
          mapSupercellFrac(1, 1, 0),
          mapSupercellFrac(0, 1, 0),
          mapSupercellFrac(0, 0, 1),
          mapSupercellFrac(1, 0, 1),
          mapSupercellFrac(1, 1, 1),
          mapSupercellFrac(0, 1, 1),
        ];
        const edges: Array<[number, number]> = [
          [0, 1],
          [1, 2],
          [2, 3],
          [3, 0],
          [4, 5],
          [5, 6],
          [6, 7],
          [7, 4],
          [0, 4],
          [1, 5],
          [2, 6],
          [3, 7],
        ];
        const frameCol = hexToRgb(0x64748b);
        for (let e = 0; e < edges.length; e++) {
          const [i0, i1] = edges[e];
          const c0 = corners[i0];
          const c1 = corners[i1];
          const dx = c1[0] - c0[0],
            dy = c1[1] - c0[1],
            dz = c1[2] - c0[2];
          const l = Math.hypot(dx, dy, dz) || 1;
          const trim = atomR * 0.65 + e * 2e-5;
          if (l - 2 * trim > 1e-4) {
            parts.push(
              paintRaw(
                buildCylBetween(
                  c0[0] + (dx / l) * trim,
                  c0[1] + (dy / l) * trim,
                  c0[2] + (dz / l) * trim,
                  c1[0] - (dx / l) * trim,
                  c1[1] - (dy / l) * trim,
                  c1[2] - (dz / l) * trim,
                  bondR * 0.65,
                  8,
                ),
                frameCol,
              ),
            );
          }
        }
      }

      const merged = mergeRaw(parts, true);
      if (origin === 'center') {
        const mid = mapSupercellFrac(0.5, 0.5, 0.5);
        xformRaw(
          merged,
          -mid[0],
          hasCustomVectors ? -mid[1] : -spanBox[1] * 0.5,
          -mid[2],
        );
      }

      applyBuffers(this, merged, 'CrystalLatticeGeometry', {
        lattice,
        cells: [nx, ny, nz],
        atomCount: sites.length,
        millerPlaneCount,
      });
    }
  }

  // --- 3. SurfacePlotGeometry ---
  class SurfacePlotGeometry extends BufferGeometry {
    constructor(options: SurfacePlotOptions = {}) {
      super();
      vOpt('SurfacePlotGeometry', options, 'preset fn xRange zRange width depth heightScale segmentsX segmentsZ solid thickness colormap colorFn vertexColors', {preset: 'sinc saddle gaussian ripple monkey-saddle', colormap: _e0}, this);
      const preset = options.preset ?? 'sinc';
      const segX = clampInt(options.segmentsX, 4, MAX_GRID, 40);
      const segZ = clampInt(options.segmentsZ, 4, MAX_GRID, 40);
      const width = clamp(num(options.width, 2.4), 0.2, 40);
      const depth = clamp(num(options.depth, 2.4), 0.2, 40);
      const hScale = clamp(num(options.heightScale, 0.55), 0.02, 20);
      const solid = options.solid !== false;
      const thick = clamp(num(options.thickness, 0.16), 0.02, 5);

      const xr = Array.isArray(options.xRange) ? options.xRange : [-3, 3];
      const zr = Array.isArray(options.zRange) ? options.zRange : [-3, 3];
      const ux0 = num(xr[0], -3);
      let ux1 = num(xr[1], 3);
      if (Math.abs(ux1 - ux0) < 1e-6) ux1 = ux0 + 6;
      const uz0 = num(zr[0], -3);
      let uz1 = num(zr[1], 3);
      if (Math.abs(uz1 - uz0) < 1e-6) uz1 = uz0 + 6;

      const evalFn =
        typeof options.fn === 'function'
          ? options.fn
          : (u: number, v: number): number => {
              if (preset === 'saddle') return (u * u - v * v) * 0.18;
              if (preset === 'gaussian')
                return Math.exp(-(u * u + v * v) * 0.45);
              if (preset === 'ripple') {
                const r = Math.hypot(u, v);
                return Math.cos(r * 2.6) * Math.exp(-r * 0.35);
              }
              if (preset === 'monkey-saddle') {
                return (u * u * u - 3 * u * v * v) * 0.045;
              }
              const r = Math.hypot(u, v) * 2.2;
              return r < 1e-6 ? 1 : Math.sin(r) / r;
            };

      const nx = segX + 1;
      const nz = segZ + 1;
      const heights = new Float64Array(nx * nz);
      let minH = Infinity;
      for (let iz = 0; iz < nz; iz++) {
        const vz = uz0 + ((uz1 - uz0) * iz) / segZ;
        for (let ix = 0; ix < nx; ix++) {
          const ux = ux0 + ((ux1 - ux0) * ix) / segX;
          let val = 0;
          try {
            val = evalFn(ux, vz);
          } catch {
            val = 0;
          }
          const h = clamp(num(val, 0) * hScale, -20, 20);
          heights[iz * nx + ix] = h;
          if (h < minH) minH = h;
        }
      }
      if (!Number.isFinite(minH)) minH = 0;

      const dx = width / segX;
      const dz = depth / segZ;
      const x0 = -width * 0.5;
      const z0 = -depth * 0.5;
      const yBase = minH - thick;

      // Build watertight closed 2-manifold block using per-triangle outward normals on steep/creased grids
      // or smooth area-weighted normals when well-aligned with every adjacent triangle (`dot > 0.2`).
      const topPos = new Float64Array(nx * nz * 3);
      const botPos = new Float64Array(nx * nz * 3);
      for (let iz = 0; iz < nz; iz++) {
        const z = z0 + iz * dz;
        for (let ix = 0; ix < nx; ix++) {
          const k = iz * nx + ix;
          const x = x0 + ix * dx;
          const yt = heights[k];
          const yb = solid ? yBase : yt - thick;
          topPos[k * 3] = x;
          topPos[k * 3 + 1] = yt;
          topPos[k * 3 + 2] = z;
          botPos[k * 3] = x;
          botPos[k * 3 + 1] = yb;
          botPos[k * 3 + 2] = z;
        }
      }

      const smoothTopN = new Float64Array(nx * nz * 3);
      for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
          const k = iz * nx + ix;
          const hL = heights[iz * nx + Math.max(0, ix - 1)];
          const hR = heights[iz * nx + Math.min(segX, ix + 1)];
          const hD = heights[Math.max(0, iz - 1) * nx + ix];
          const hU = heights[Math.min(segZ, iz + 1) * nx + ix];
          const sx = (ix > 0 && ix < segX ? 2 : 1) * dx;
          const sz = (iz > 0 && iz < segZ ? 2 : 1) * dz;
          const dhdx = (hR - hL) / sx;
          const dhdz = (hU - hD) / sz;
          const nl = Math.hypot(-dhdx, 1, -dhdz) || 1;
          smoothTopN[k * 3] = -dhdx / nl;
          smoothTopN[k * 3 + 1] = 1 / nl;
          smoothTopN[k * 3 + 2] = -dhdz / nl;
        }
      }

      const pos: number[] = [];
      const nrm: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      let vOff = 0;

      // Helper emitting a triangle with smooth vertex normals when `dot(fn, vn) > 0.25`, else exact face normal!
      // Because vertex coordinates match bit-for-bit across adjacent triangles, spatial half-edges remain 100% paired!
      const emitSurfaceTri = (
        srcP: Float64Array,
        srcN: Float64Array | null,
        nSign: number,
        ia: number,
        ib: number,
        ic: number,
        uA: number,
        vA: number,
        uB: number,
        vB: number,
        uC: number,
        vC: number,
      ) => {
        const ax = srcP[ia * 3],
          ay = srcP[ia * 3 + 1],
          az = srcP[ia * 3 + 2];
        const bx = srcP[ib * 3],
          by = srcP[ib * 3 + 1],
          bz = srcP[ib * 3 + 2];
        const cx = srcP[ic * 3],
          cy = srcP[ic * 3 + 1],
          cz = srcP[ic * 3 + 2];
        const ux = bx - ax,
          uy = by - ay,
          uz = bz - az;
        const vx = cx - ax,
          vy = cy - ay,
          vz = cz - az;
        let fnx = uy * vz - uz * vy;
        let fny = uz * vx - ux * vz;
        let fnz = ux * vy - uy * vx;
        const fl = Math.hypot(fnx, fny, fnz) || 1;
        fnx /= fl;
        fny /= fl;
        fnz /= fl;

        let useSmooth = srcN !== null;
        if (srcN) {
          const mnx =
            (nSign * (srcN[ia * 3] + srcN[ib * 3] + srcN[ic * 3])) / 3;
          const mny =
            (nSign * (srcN[ia * 3 + 1] + srcN[ib * 3 + 1] + srcN[ic * 3 + 1])) /
            3;
          const mnz =
            (nSign * (srcN[ia * 3 + 2] + srcN[ib * 3 + 2] + srcN[ic * 3 + 2])) /
            3;
          if (fnx * mnx + fny * mny + fnz * mnz < 0.25) {
            useSmooth = false;
          }
        }
        pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        if (useSmooth && srcN) {
          nrm.push(
            nSign * srcN[ia * 3],
            nSign * srcN[ia * 3 + 1],
            nSign * srcN[ia * 3 + 2],
            nSign * srcN[ib * 3],
            nSign * srcN[ib * 3 + 1],
            nSign * srcN[ib * 3 + 2],
            nSign * srcN[ic * 3],
            nSign * srcN[ic * 3 + 1],
            nSign * srcN[ic * 3 + 2],
          );
        } else {
          nrm.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
        }
        uv.push(uA, vA, uB, vB, uC, vC);
        idx.push(vOff, vOff + 1, vOff + 2);
        vOff += 3;
      };

      // Top & bottom grids: note for +X right and +Z forward, `a=(ix,iz), b=(ix,iz+1), c=(ix+1,iz+1), d=(ix+1,iz)`
      // gives `(b - a) = +Z`, `(d - a) = +X`, and `(+Z) x (+X) = +Y` (outward UP)!
      for (let iz = 0; iz < segZ; iz++) {
        const v0 = iz / segZ;
        const v1 = (iz + 1) / segZ;
        for (let ix = 0; ix < segX; ix++) {
          const u0 = ix / segX;
          const u1 = (ix + 1) / segX;
          const a = iz * nx + ix;
          const b = (iz + 1) * nx + ix;
          const c = (iz + 1) * nx + (ix + 1);
          const d = iz * nx + (ix + 1);
          // Top (+Y)
          emitSurfaceTri(
            topPos,
            smoothTopN,
            1,
            a,
            b,
            c,
            u0,
            v0,
            u0,
            v1,
            u1,
            v1,
          );
          emitSurfaceTri(
            topPos,
            smoothTopN,
            1,
            a,
            c,
            d,
            u0,
            v0,
            u1,
            v1,
            u1,
            v0,
          );
          // Bottom (-Y, reversed winding)
          emitSurfaceTri(
            botPos,
            solid ? null : smoothTopN,
            -1,
            a,
            c,
            b,
            u0,
            v0,
            u1,
            v1,
            u0,
            v1,
          );
          emitSurfaceTri(
            botPos,
            solid ? null : smoothTopN,
            -1,
            a,
            d,
            c,
            u0,
            v0,
            u1,
            v0,
            u1,
            v1,
          );
        }
      }

      // 4 perimeter side walls pairing boundary half-edges 1-to-1!
      // Along a CCW boundary step `k0 -> k1` (viewed from +Y: front `iz=segZ, ix:0->segX`;
      // right `ix=segX, iz:segZ->0`; back `iz=0, ix:segX->0`; left `ix=0, iz:0->segZ`):
      // Wait: check top face boundary edges!
      // - At `iz = segZ`: top tri `(a, b, c)` has `b = (segZ, ix), c = (segZ, ix+1)` -> top emits `b -> c` (`ix -> ix+1`)!
      // - At `ix = segX`: top tri `(a, c, d)` has `c = (iz+1, segX), d = (iz, segX)` -> top emits `c -> d` (`iz+1 -> iz`)!
      // - At `iz = 0`: top tri `(a, c, d)` has `d = (0, ix+1), a = (0, ix)` -> top emits `d -> a` (`ix+1 -> ix`)!
      // - At `ix = 0`: top tri `(a, b, c)` has `a = (iz, 0), b = (iz+1, 0)` -> top emits `a -> b` (`iz -> iz+1`)!
      // So along `k0 -> k1` where top emits `top(k0) -> top(k1)` and bottom emits `bot(k1) -> bot(k0)`:
      // Side quad MUST emit `top(k1) -> top(k0)` and `bot(k0) -> bot(k1)`:
      // Triangles `(bot(k0), bot(k1), top(k1))` and `(bot(k0), top(k1), top(k0))`!
      const emitSideQuad = (k0: number, k1: number) => {
        const b0x = botPos[k0 * 3],
          b0y = botPos[k0 * 3 + 1],
          b0z = botPos[k0 * 3 + 2];
        const b1x = botPos[k1 * 3],
          b1y = botPos[k1 * 3 + 1],
          b1z = botPos[k1 * 3 + 2];
        const t0x = topPos[k0 * 3],
          t0y = topPos[k0 * 3 + 1],
          t0z = topPos[k0 * 3 + 2];
        const t1x = topPos[k1 * 3],
          t1y = topPos[k1 * 3 + 1],
          t1z = topPos[k1 * 3 + 2];
        const emitTri3 = (
          p0x: number,
          p0y: number,
          p0z: number,
          p1x: number,
          p1y: number,
          p1z: number,
          p2x: number,
          p2y: number,
          p2z: number,
        ) => {
          const ux = p1x - p0x,
            uy = p1y - p0y,
            uz = p1z - p0z;
          const vx = p2x - p0x,
            vy = p2y - p0y,
            vz = p2z - p0z;
          let fnx = uy * vz - uz * vy;
          let fny = uz * vx - ux * vz;
          let fnz = ux * vy - uy * vx;
          const fl = Math.hypot(fnx, fny, fnz) || 1;
          fnx /= fl;
          fny /= fl;
          fnz /= fl;
          pos.push(p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z);
          nrm.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
          uv.push(0, 0, 1, 0, 1, 1);
          idx.push(vOff, vOff + 1, vOff + 2);
          vOff += 3;
        };
        emitTri3(b0x, b0y, b0z, b1x, b1y, b1z, t1x, t1y, t1z);
        emitTri3(b0x, b0y, b0z, t1x, t1y, t1z, t0x, t0y, t0z);
      };

      for (let ix = 0; ix < segX; ix++) {
        emitSideQuad(segZ * nx + ix, segZ * nx + (ix + 1)); // +Z front
        emitSideQuad(ix + 1, ix); // -Z back
      }
      for (let iz = 0; iz < segZ; iz++) {
        emitSideQuad((iz + 1) * nx + segX, iz * nx + segX); // +X right
        emitSideQuad(iz * nx, (iz + 1) * nx); // -X left
      }

      let col: number[] | undefined;
      if (
        options.colormap !== undefined ||
        typeof options.colorFn === 'function' ||
        options.vertexColors === true
      ) {
        const cFn =
          typeof options.colorFn === 'function'
            ? options.colorFn
            : (_x: number, y: number, _z: number) => y;
        col = buildPosColorArray(pos, cFn, options.colormap ?? 'viridis');
      }

      applyBuffers(this, {pos, nrm, uv, idx, col}, 'SurfacePlotGeometry', {
        preset,
        width,
        depth,
        segmentsX: segX,
        segmentsZ: segZ,
      });
    }
  }

  // --- 4. ParametricSurfaceGeometry ---
  class ParametricSurfaceGeometry extends BufferGeometry {
    constructor(options: ParametricSurfaceOptions = {}) {
      super();
      vOpt('ParametricSurfaceGeometry', options, 'kind radius tubeRadius p q l m amplitude twists uSegments vSegments', {kind: 'torus-knot dupin-cyclide spherical-harmonic twisted-torus'}, this);
      const kind = options.kind ?? 'torus-knot';
      const R = clamp(num(options.radius, 0.7), 0.1, 15);
      const rTube = clamp(
        num(options.tubeRadius, R * 0.24),
        R * 0.05,
        R * 0.75,
      );
      const uSegs = clampInt(
        options.uSegments,
        16,
        MAX_GRID,
        kind === 'torus-knot' ? 96 : 48,
      );
      const vSegs = clampInt(options.vSegments, 8, 64, 20);

      let raw: RawBufs;
      if (kind === 'torus-knot') {
        const p = clampInt(options.p, 1, 9, 2);
        const q = clampInt(options.q, 1, 9, 3);
        const spine: Vec3[] = [];
        for (let i = 0; i < uSegs; i++) {
          const t = (i * TAU) / uSegs;
          const rCur = R * (1 + 0.38 * Math.cos(q * t));
          spine.push([
            rCur * Math.cos(p * t),
            R * 0.38 * Math.sin(q * t),
            rCur * Math.sin(p * t),
          ]);
        }
        raw = sweepTube(spine, rTube * 0.65, vSegs, true);
      } else if (kind === 'spherical-harmonic') {
        const l = clampInt(options.l, 1, 6, 3);
        const m = clampInt(options.m, 0, l, 2);
        const amp = clamp(num(options.amplitude, 0.28), 0.02, 0.55);
        // Smooth radial modulation `r(phi, th) = R * (1 + amp * sin^m(phi) * P(cos(phi)) * cos(m * th))`
        // Note: vanishes at poles when m > 0, and is constant along th at poles when m === 0 -> welded poles!
        const radAt = (phi: number, th: number): number => {
          const sp = Math.sin(phi);
          const cp = Math.cos(phi);
          const leg =
            l - m === 0
              ? 1
              : l - m === 1
                ? cp
                : l - m === 2
                  ? 0.5 * (3 * cp * cp - 1)
                  : 0.5 * (5 * cp * cp * cp - 3 * cp);
          const harm = Math.pow(sp, m) * leg * Math.cos(m * th);
          return R * Math.max(0.25, 1 + amp * clamp(harm, -1, 1));
        };

        const lon = uSegs;
        const lat = vSegs;
        const gridP: Vec3[] = [];
        gridP.push([0, radAt(0, 0), 0]);
        for (let i = 1; i < lat; i++) {
          const phi = (Math.PI * i) / lat;
          const sp = Math.sin(phi);
          const cp = Math.cos(phi);
          for (let j = 0; j < lon; j++) {
            const th = (j * TAU) / lon;
            const rr = radAt(phi, th);
            gridP.push([
              rr * sp * Math.cos(th),
              rr * cp,
              -rr * sp * Math.sin(th),
            ]);
          }
        }
        const southIdx = gridP.length;
        gridP.push([0, -radAt(Math.PI, 0), 0]);

        const triPairs: Array<[number, number, number]> = [];
        for (let j = 0; j < lon; j++) {
          triPairs.push([0, 1 + j, 1 + ((j + 1) % lon)]);
        }
        for (let i = 0; i < lat - 2; i++) {
          const r0 = 1 + i * lon;
          const r1 = r0 + lon;
          for (let j = 0; j < lon; j++) {
            const j1 = (j + 1) % lon;
            triPairs.push(
              [r0 + j, r1 + j, r1 + j1],
              [r0 + j, r1 + j1, r0 + j1],
            );
          }
        }
        const lastR = 1 + (lat - 2) * lon;
        for (let j = 0; j < lon; j++) {
          triPairs.push([southIdx, lastR + ((j + 1) % lon), lastR + j]);
        }

        // Accumulate area-weighted smooth vertex normals and verify alignment
        const vN = new Float64Array(gridP.length * 3);
        for (const [ia, ib, ic] of triPairs) {
          const a = gridP[ia],
            b = gridP[ib],
            c = gridP[ic];
          const fnx =
            (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
          const fny =
            (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
          const fnz =
            (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
          for (const vi of [ia, ib, ic]) {
            vN[vi * 3] += fnx;
            vN[vi * 3 + 1] += fny;
            vN[vi * 3 + 2] += fnz;
          }
        }
        for (let i = 0; i < gridP.length; i++) {
          const l0 = Math.hypot(vN[i * 3], vN[i * 3 + 1], vN[i * 3 + 2]) || 1;
          vN[i * 3] /= l0;
          vN[i * 3 + 1] /= l0;
          vN[i * 3 + 2] /= l0;
        }
        const pos: number[] = [];
        const nrm: number[] = [];
        const uv: number[] = [];
        for (let i = 0; i < gridP.length; i++) {
          pos.push(gridP[i][0], gridP[i][1], gridP[i][2]);
          nrm.push(vN[i * 3], vN[i * 3 + 1], vN[i * 3 + 2]);
          uv.push(0.5, 0.5);
        }
        const idx: number[] = [];
        for (const [ia, ib, ic] of triPairs) idx.push(ia, ib, ic);
        raw = {pos, nrm, uv, idx};
      } else {
        // Doubly-periodic closed 2-torus manifold ('dupin-cyclide' or 'twisted-torus')
        const twists = clampInt(options.twists, 1, 8, 3);
        const gridP: Vec3[] = [];
        for (let iu = 0; iu < uSegs; iu++) {
          const u = (iu * TAU) / uSegs;
          const cu = Math.cos(u);
          const su = Math.sin(u);
          for (let iv = 0; iv < vSegs; iv++) {
            const v = (iv * TAU) / vSegs;
            if (kind === 'dupin-cyclide') {
              // Ring Dupin cyclide with `a > c > 0` and `b = sqrt(a^2 - c^2)`, `d` inside `(c, a)`
              const a = R;
              const c = R * 0.28;
              const b = Math.sqrt(a * a - c * c);
              const d = R * 0.52;
              const denom = a - c * cu * Math.cos(v);
              const px = (d * (c - a * cu * Math.cos(v)) + b * b * cu) / denom;
              const py = (b * (a - d * cu) * Math.sin(v)) / denom;
              const pz = (b * su * (c * Math.cos(v) - d)) / denom;
              gridP.push([px, py, pz]);
            } else {
              // 'twisted-torus': 3-lobed hypocycloid/epicycloid section twisted `twists` times around u
              const lobe = 1 + 0.24 * Math.cos(3 * (v + (twists * u) / 3));
              const rr = rTube * lobe;
              const rad = R + rr * Math.cos(v);
              gridP.push([rad * cu, rr * Math.sin(v), -rad * su]);
            }
          }
        }

        // Determine winding orientation via signed volume on doubly-periodic grid and flip if negative!
        const tris: Array<[number, number, number]> = [];
        let vol6 = 0;
        for (let iu = 0; iu < uSegs; iu++) {
          const iu1 = (iu + 1) % uSegs;
          for (let iv = 0; iv < vSegs; iv++) {
            const iv1 = (iv + 1) % vSegs;
            const a = iu * vSegs + iv;
            const b = iu1 * vSegs + iv;
            const c = iu1 * vSegs + iv1;
            const d = iu * vSegs + iv1;
            tris.push([a, b, c], [a, c, d]);
          }
        }
        for (const [ia, ib, ic] of tris) {
          const pa = gridP[ia],
            pb = gridP[ib],
            pc = gridP[ic];
          vol6 +=
            pa[0] * (pb[1] * pc[2] - pb[2] * pc[1]) +
            pa[1] * (pb[2] * pc[0] - pb[0] * pc[2]) +
            pa[2] * (pb[0] * pc[1] - pb[1] * pc[0]);
        }
        if (vol6 < 0) {
          for (const t of tris) {
            const tmp = t[1];
            t[1] = t[2];
            t[2] = tmp;
          }
        }

        const vN = new Float64Array(gridP.length * 3);
        for (const [ia, ib, ic] of tris) {
          const pa = gridP[ia],
            pb = gridP[ib],
            pc = gridP[ic];
          const fnx =
            (pb[1] - pa[1]) * (pc[2] - pa[2]) -
            (pb[2] - pa[2]) * (pc[1] - pa[1]);
          const fny =
            (pb[2] - pa[2]) * (pc[0] - pa[0]) -
            (pb[0] - pa[0]) * (pc[2] - pa[2]);
          const fnz =
            (pb[0] - pa[0]) * (pc[1] - pa[1]) -
            (pb[1] - pa[1]) * (pc[0] - pa[0]);
          for (const vi of [ia, ib, ic]) {
            vN[vi * 3] += fnx;
            vN[vi * 3 + 1] += fny;
            vN[vi * 3 + 2] += fnz;
          }
        }
        const pos: number[] = [];
        const nrm: number[] = [];
        const uv: number[] = [];
        const idx: number[] = [];
        for (let i = 0; i < gridP.length; i++) {
          const nl = Math.hypot(vN[i * 3], vN[i * 3 + 1], vN[i * 3 + 2]) || 1;
          pos.push(gridP[i][0], gridP[i][1], gridP[i][2]);
          nrm.push(vN[i * 3] / nl, vN[i * 3 + 1] / nl, vN[i * 3 + 2] / nl);
          uv.push(Math.floor(i / vSegs) / uSegs, (i % vSegs) / vSegs);
        }
        for (const [ia, ib, ic] of tris) idx.push(ia, ib, ic);
        raw = {pos, nrm, uv, idx};
      }

      applyBuffers(this, raw, 'ParametricSurfaceGeometry', {
        kind,
        radius: R,
      });
    }
  }

  // --- 5. VectorFieldGeometry ---
  class VectorFieldGeometry extends BufferGeometry {
    constructor(options: VectorFieldOptions = {}) {
      super();
      vOpt(
        'VectorFieldGeometry',
        options,
        'preset fn grid span arrowScale shaftRadius unit range colormap vertexColors',
        {preset: 'dipole vortex saddle radial helical', colormap: _e0},
        this,
      );
      const preset = options.preset ?? 'dipole';
      const rawG = options.grid;
      const isGridSpec =
        rawG !== null && typeof rawG === 'object' && !Array.isArray(rawG);
      const gridSpec = isGridSpec ? (rawG as VectorGrid3DSpec) : null;

      let gridRejected = false;
      let nonFiniteCount = 0;
      let gx = 5,
        gy = 5,
        gz = 5;
      let x0 = -1,
        x1 = 1,
        y0 = -1,
        y1 = 1,
        z0 = -1,
        z1 = 1;
      let gridDimsMeta: [number, number, number] | undefined;

      const rawS = options.span;
      const sxDef = clamp(num(Array.isArray(rawS) ? rawS[0] : rawS, 2.0), 0.2, 30);
      const syDef = clamp(num(Array.isArray(rawS) ? rawS[1] : rawS, 2.0), 0.2, 30);
      const szDef = clamp(num(Array.isArray(rawS) ? rawS[2] : rawS, 2.0), 0.2, 30);

      const samples: Array<{p: Vec3; v: Vec3; mag: number}> = [];
      let minMag = Infinity;
      let maxMag = 0;

      if (gridSpec) {
        vOpt(
          'VectorFieldGeometry.grid',
          gridSpec,
          'dims values bounds unit range',
          undefined,
          this,
        );
        const rawDims = gridSpec.dims;
        const d0 = rawDims?.[0];
        const d1 = rawDims?.[1];
        const d2 = rawDims?.[2];
        if (
          !Array.isArray(rawDims) ||
          rawDims.length < 3 ||
          typeof d0 !== 'number' ||
          typeof d1 !== 'number' ||
          typeof d2 !== 'number' ||
          !Number.isInteger(d0) ||
          !Number.isInteger(d1) ||
          !Number.isInteger(d2) ||
          d0 < 1 ||
          d1 < 1 ||
          d2 < 1
        ) {
          gridRejected = true;
          pushDiag(
            this,
            'TL211',
            'VectorFieldGeometry.grid.dims',
            'VectorFieldGeometry grid.dims must be [nx, ny, nz] positive integers.',
          );
        } else {
          const origNx = d0;
          const origNy = d1;
          const origNz = d2;
          const maxTotalCells = MAX_GRID * MAX_GRID * MAX_GRID;
          if (origNx * origNy * origNz > maxTotalCells) {
            gridRejected = true;
            pushDiag(
              this,
              'TL211',
              'VectorFieldGeometry.grid.dims',
              `VectorFieldGeometry grid.dims [${origNx}, ${origNy}, ${origNz}] exceeds MAX_SCI_GRID^3 (${maxTotalCells}); rejecting oversized grid.`,
            );
          } else {
            let nx = origNx;
            let ny = origNy;
            let nz = origNz;
            if (nx > MAX_GRID || ny > MAX_GRID || nz > MAX_GRID) {
              pushDiag(
                this,
                'TL211',
                'VectorFieldGeometry.grid.dims',
                `VectorFieldGeometry grid.dims [${nx}, ${ny}, ${nz}] exceeds MAX_SCI_GRID (${MAX_GRID}); clamping resolution.`,
              );
              nx = Math.min(nx, MAX_GRID);
              ny = Math.min(ny, MAX_GRID);
              nz = Math.min(nz, MAX_GRID);
            }
            const expectedLen = origNx * origNy * origNz * 3;
            const vals = gridSpec.values;
            if (!vals || typeof vals.length !== 'number' || vals.length < expectedLen) {
              gridRejected = true;
              pushDiag(
                this,
                'TL211',
                'VectorFieldGeometry.grid.values',
                `VectorFieldGeometry grid.values length (${vals?.length ?? 0}) is shorter than nx*ny*nz*3 (${expectedLen}).`,
              );
            } else {
              let firstBad = -1;
              for (let i = 0; i < expectedLen; i++) {
                if (!Number.isFinite(Number(vals[i]))) {
                  if (firstBad < 0) firstBad = i;
                  nonFiniteCount++;
                }
              }
              if (nonFiniteCount > 0) {
                gridRejected = true;
                pushDiag(
                  this,
                  'TL211',
                  'VectorFieldGeometry.grid.values',
                  `VectorFieldGeometry grid.values contains ${nonFiniteCount} non-finite sample(s) (first at index ${firstBad}); rejecting corrupted grid.`,
                  'Replace NaN/Infinity samples with finite numbers before passing grid.values.',
                );
              } else {
                if (gridSpec.bounds !== undefined) {
                  const b = parseBounds3D(gridSpec.bounds, 1.0);
                  x0 = b.x0;
                  x1 = b.x1;
                  y0 = b.y0;
                  y1 = b.y1;
                  z0 = b.z0;
                  z1 = b.z1;
                } else {
                  x0 = -sxDef * 0.5;
                  x1 = sxDef * 0.5;
                  y0 = -syDef * 0.5;
                  y1 = syDef * 0.5;
                  z0 = -szDef * 0.5;
                  z1 = szDef * 0.5;
                }
                let cx = nx;
                let cy = ny;
                let cz = nz;
                while (cx * cy * cz > MAX_GLYPHS) {
                  if (cx >= cy && cx >= cz) cx--;
                  else if (cy >= cz) cy--;
                  else cz--;
                }
                gx = cx;
                gy = cy;
                gz = cz;
                gridDimsMeta = [gx, gy, gz];
                for (let iz = 0; iz < gz; iz++) {
                  const szIdx =
                    gz > 1
                      ? Math.min(origNz - 1, Math.round((iz * (origNz - 1)) / (gz - 1)))
                      : 0;
                  const z = gz > 1 ? z0 + ((z1 - z0) * iz) / (gz - 1) : (z0 + z1) * 0.5;
                  for (let iy = 0; iy < gy; iy++) {
                    const syIdx =
                      gy > 1
                        ? Math.min(origNy - 1, Math.round((iy * (origNy - 1)) / (gy - 1)))
                        : 0;
                    const y = gy > 1 ? y0 + ((y1 - y0) * iy) / (gy - 1) : (y0 + y1) * 0.5;
                    for (let ix = 0; ix < gx; ix++) {
                      const sxIdx =
                        gx > 1
                          ? Math.min(origNx - 1, Math.round((ix * (origNx - 1)) / (gx - 1)))
                          : 0;
                      const x = gx > 1 ? x0 + ((x1 - x0) * ix) / (gx - 1) : (x0 + x1) * 0.5;
                      const off = (sxIdx + origNx * (syIdx + origNy * szIdx)) * 3;
                      const vx = Number(vals[off]);
                      const vy = Number(vals[off + 1]);
                      const vz = Number(vals[off + 2]);
                      const mag = Math.hypot(vx, vy, vz);
                      if (mag > 1e-6) {
                        samples.push({
                          p: [x, y, z],
                          v: [vx / mag, vy / mag, vz / mag],
                          mag,
                        });
                        if (mag < minMag) minMag = mag;
                        if (mag > maxMag) maxMag = mag;
                      }
                    }
                  }
                }
              }
            }
          }
        }
      } else {
        gx = clampInt(Array.isArray(rawG) ? rawG[0] : rawG, 1, 12, 5);
        gy = clampInt(Array.isArray(rawG) ? rawG[1] : rawG, 1, 12, 5);
        gz = clampInt(Array.isArray(rawG) ? rawG[2] : rawG, 1, 12, 5);
        while (gx * gy * gz > MAX_GLYPHS) {
          if (gx >= gy && gx >= gz) gx--;
          else if (gy >= gz) gy--;
          else gz--;
        }
        x0 = -sxDef * 0.5;
        x1 = sxDef * 0.5;
        y0 = -syDef * 0.5;
        y1 = syDef * 0.5;
        z0 = -szDef * 0.5;
        z1 = szDef * 0.5;
        gridDimsMeta = [gx, gy, gz];

        const evalField =
          typeof options.fn === 'function'
            ? options.fn
            : (x: number, y: number, z: number): Vec3 => {
                if (preset === 'vortex') return [-z, 0.25, x];
                if (preset === 'saddle') return [x, -0.5 * y, -z];
                if (preset === 'radial') return [x, y, z];
                if (preset === 'helical') return [-z, 0.6, x];
                const r2 = x * x + y * y + z * z + 0.12;
                const r5 = Math.pow(r2, 2.5);
                const r3 = Math.pow(r2, 1.5);
                return [
                  (3 * y * x) / r5,
                  (3 * y * y) / r5 - 1 / r3,
                  (3 * y * z) / r5,
                ];
              };

        for (let ix = 0; ix < gx; ix++) {
          const x = gx > 1 ? x0 + ((x1 - x0) * ix) / (gx - 1) : 0;
          for (let iy = 0; iy < gy; iy++) {
            const y = gy > 1 ? y0 + ((y1 - y0) * iy) / (gy - 1) : 0;
            for (let iz = 0; iz < gz; iz++) {
              const z = gz > 1 ? z0 + ((z1 - z0) * iz) / (gz - 1) : 0;
              let fv: readonly [number, number, number] = [0, 1, 0];
              try {
                fv = evalField(x, y, z);
              } catch {
                fv = [0, 0, 0];
              }
              const vx = num(fv?.[0], 0);
              const vy = num(fv?.[1], 0);
              const vz = num(fv?.[2], 0);
              const mag = Math.hypot(vx, vy, vz);
              if (mag > 1e-6) {
                samples.push({
                  p: [x, y, z],
                  v: [vx / mag, vy / mag, vz / mag],
                  mag,
                });
                if (mag < minMag) minMag = mag;
                if (mag > maxMag) maxMag = mag;
              }
            }
          }
        }
      }

      if (samples.length === 0) {
        samples.push({p: [0, 0, 0], v: [0, 1, 0], mag: 1});
        minMag = 1;
        maxMag = 1;
      }

      const sx = Math.max(0.2, x1 - x0);
      const sy = Math.max(0.2, y1 - y0);
      const sz = Math.max(0.2, z1 - z0);
      const cellMin = Math.min(
        gx > 1 ? sx / (gx - 1) : sx,
        gy > 1 ? sy / (gy - 1) : sy,
        gz > 1 ? sz / (gz - 1) : sz,
      );
      const maxArrow = clamp(
        num(options.arrowScale, cellMin * 0.78),
        0.04,
        4.0,
      );
      const shaftR = clamp(
        num(options.shaftRadius, maxArrow * 0.075),
        0.002,
        maxArrow * 0.25,
      );

      const explicitRange = parseRange2(options.range ?? gridSpec?.range);
      const rangeMeta: [number, number] = explicitRange ?? [
        Number.isFinite(minMag) ? minMag : 0,
        maxMag > 0 ? maxMag : 1,
      ];
      const useVCol =
        options.vertexColors !== false &&
        (options.colormap !== undefined || options.vertexColors === true);
      const cmap = options.colormap ?? 'viridis';

      const parts: RawBufs[] = [];
      for (const s of samples) {
        const normM = clamp(Math.pow(s.mag / (maxMag || 1), 0.35), 0.35, 1.0);
        const len = maxArrow * normM;
        const hLen = len * 0.5;
        const arrow = buildArrowBetween(
          s.p[0] - s.v[0] * hLen,
          s.p[1] - s.v[1] * hLen,
          s.p[2] - s.v[2] * hLen,
          s.p[0] + s.v[0] * hLen,
          s.p[1] + s.v[1] * hLen,
          s.p[2] + s.v[2] * hLen,
          shaftR,
          shaftR * 2.35,
          len * 0.36,
          10,
        );
        if (useVCol) {
          const spanR = rangeMeta[1] - rangeMeta[0];
          const tC =
            Math.abs(spanR) > 1e-12
              ? clamp((s.mag - rangeMeta[0]) / spanR, 0, 1)
              : 0.5;
          paintRaw(arrow, sampleColormap(cmap, tC));
        }
        parts.push(arrow);
      }

      const unitMeta = options.unit ?? gridSpec?.unit;
      applyBuffers(this, mergeRaw(parts, useVCol), 'VectorFieldGeometry', {
        preset: gridSpec ? 'grid' : preset,
        glyphCount: samples.length,
        range: rangeMeta,
        bounds: [
          [x0, x1],
          [y0, y1],
          [z0, z1],
        ],
        ...(gridDimsMeta ? {gridDims: gridDimsMeta} : {}),
        ...(unitMeta ? {unit: unitMeta} : {}),
        ...(useVCol || options.colormap ? {colormap: cmap} : {}),
        ...(gridRejected ? {gridRejected: true, nonFiniteCount} : {}),
      });
    }
  }

  // --- 6. Axes3DGeometry ---
  class Axes3DGeometry extends BufferGeometry {
    constructor(options: Axes3DOptions = {}) {
      super();
      vOpt('Axes3DGeometry', options, 'length shaftRadius headRadius headLength symmetric ticks', undefined, this);
      const len = clamp(num(options.length, 1.2), 0.15, 20);
      const shaftR = clamp(
        num(options.shaftRadius, len * 0.022),
        0.002,
        len * 0.12,
      );
      const headR = clamp(
        num(options.headRadius, shaftR * 2.5),
        shaftR * 1.3,
        len * 0.25,
      );
      const headLen = clamp(
        num(options.headLength, len * 0.14),
        headR * 0.8,
        len * 0.4,
      );
      const sym = options.symmetric === true;
      const ticks = clampInt(options.ticks, 0, 20, 4);

      const parts: RawBufs[] = [];
      // Origin hub sphere (`shaftR * 1.85`)
      const hubR = shaftR * 1.85;
      parts.push(paintRaw(buildSphere(0, 0, 0, hubR, 16), hexToRgb(0xf8fafc)));

      const axes: Array<[Vec3, number]> = [
        [[1, 0, 0], 0xef4444], // +X red
        [[0, 1, 0], 0x22c55e], // +Y green
        [[0, 0, 1], 0x3b82f6], // +Z blue
      ];
      for (let a = 0; a < axes.length; a++) {
        const [d, hex] = axes[a];
        const rgb = hexToRgb(hex);
        const startPos = hubR * 0.55 + a * 3e-5;
        parts.push(
          paintRaw(
            buildArrowBetween(
              d[0] * startPos,
              d[1] * startPos,
              d[2] * startPos,
              d[0] * len,
              d[1] * len,
              d[2] * len,
              shaftR,
              headR,
              headLen,
              16,
            ),
            rgb,
          ),
        );
        if (sym) {
          const startNeg = hubR * 0.52 + a * 3e-5;
          parts.push(
            paintRaw(
              buildArrowBetween(
                -d[0] * startNeg,
                -d[1] * startNeg,
                -d[2] * startNeg,
                -d[0] * len,
                -d[1] * len,
                -d[2] * len,
                shaftR,
                headR,
                headLen,
                16,
              ),
              rgb,
            ),
          );
        }
        if (ticks > 0) {
          const usable = len - headLen * 1.25;
          for (let k = 1; k <= ticks; k++) {
            const dist = (usable * k) / ticks;
            const halfT = shaftR * 0.45;
            parts.push(
              paintRaw(
                buildCylBetween(
                  d[0] * (dist - halfT),
                  d[1] * (dist - halfT),
                  d[2] * (dist - halfT),
                  d[0] * (dist + halfT),
                  d[1] * (dist + halfT),
                  d[2] * (dist + halfT),
                  shaftR * 1.55,
                  14,
                ),
                rgb,
              ),
            );
          }
        }
      }

      applyBuffers(this, mergeRaw(parts, true), 'Axes3DGeometry', {
        length: len,
        symmetric: sym,
        ticks,
      });
    }
  }

  // --- 7. DoubleHelixGeometry ---
  class DoubleHelixGeometry extends BufferGeometry {
    constructor(options: DoubleHelixOptions = {}) {
      super();
      vOpt('DoubleHelixGeometry', options, 'turns basePairsPerTurn radius pitch backboneRadius rungRadius radialSegments origin', {origin: 'center floor'}, this);
      const turns = clamp(num(options.turns, 2.0), 0.25, 16);
      const bpPerTurn = clamp(num(options.basePairsPerTurn, 10.5), 4, 24);
      const radius = clamp(num(options.radius, 0.35), 0.05, 5);
      const pitch = clamp(num(options.pitch, radius * 3.4), radius * 1.2, 20);
      const bbR = clamp(
        num(options.backboneRadius, radius * 0.14),
        0.005,
        radius * 0.42,
      );
      const rungR = clamp(
        num(options.rungRadius, bbR * 0.58),
        0.003,
        bbR * 0.92,
      );
      const segs = clampInt(options.radialSegments, 8, 32, 12);
      const origin = options.origin ?? 'center';

      const totalH = turns * pitch;
      const y0 = origin === 'floor' ? bbR : -totalH * 0.5;
      const bpCount = clamp(Math.round(turns * bpPerTurn), 2, MAX_BP);
      // Real Watson-Crick B-DNA minor-groove offset (~140° = 2.44 rad instead of 180° symmetric)
      const groovePhase = (140 * Math.PI) / 180;

      const spineSteps = clamp(Math.round(turns * 28), 16, 360);
      const strandA: Vec3[] = [];
      const strandB: Vec3[] = [];
      for (let i = 0; i <= spineSteps; i++) {
        const f = i / spineSteps;
        const ang = f * turns * TAU;
        const y = y0 + f * totalH;
        strandA.push([radius * Math.cos(ang), y, -radius * Math.sin(ang)]);
        strandB.push([
          radius * Math.cos(ang + groovePhase),
          y,
          -radius * Math.sin(ang + groovePhase),
        ]);
      }

      const parts: RawBufs[] = [
        paintRaw(sweepTube(strandA, bbR, segs, false), hexToRgb(0x38bdf8)),
        paintRaw(sweepTube(strandB, bbR, segs, false), hexToRgb(0x818cf8)),
      ];

      const pairColors: Array<[Vec3, Vec3]> = [
        [hexToRgb(0xef4444), hexToRgb(0xfacc15)], // A-T
        [hexToRgb(0x22c55e), hexToRgb(0xf97316)], // G-C
      ];
      for (let b = 0; b < bpCount; b++) {
        const f = (b + 0.5) / bpCount;
        const ang = f * turns * TAU;
        const y = y0 + f * totalH;
        const ax = radius * Math.cos(ang);
        const az = -radius * Math.sin(ang);
        const bx = radius * Math.cos(ang + groovePhase);
        const bz = -radius * Math.sin(ang + groovePhase);
        const dx = bx - ax,
          dz = bz - az;
        const dLen = Math.hypot(dx, dz) || 1;
        const ux = dx / dLen,
          uz = dz / dLen;
        const trim = bbR * 0.55;
        const gap = rungR * 0.35;
        const mx = (ax + bx) * 0.5,
          mz = (az + bz) * 0.5;
        if (dLen * 0.5 - trim - gap > 1e-4) {
          const [c1, c2] = pairColors[b % 2];
          parts.push(
            paintRaw(
              buildCylBetween(
                ax + ux * trim,
                y,
                az + uz * trim,
                mx - ux * gap,
                y,
                mz - uz * gap,
                rungR,
                10,
              ),
              c1,
            ),
            paintRaw(
              buildCylBetween(
                mx + ux * gap,
                y,
                mz + uz * gap,
                bx - ux * trim,
                y,
                bz - uz * trim,
                rungR,
                10,
              ),
              c2,
            ),
          );
        }
      }

      applyBuffers(this, mergeRaw(parts, true), 'DoubleHelixGeometry', {
        turns,
        basePairs: bpCount,
        radius,
        totalHeight: totalH,
      });
    }
  }

  // --- 8. AtomicOrbitalGeometry ---
  class AtomicOrbitalGeometry extends BufferGeometry {
    constructor(options: AtomicOrbitalOptions = {}) {
      super();
      vOpt('AtomicOrbitalGeometry', options, 'orbital scale segments vertexColors', {orbital: '1s 2px 2py 2pz 3dz2 3dx2-y2 3dxz'}, this);
      const orbital: AtomicOrbitalKind = options.orbital ?? '2pz';
      const scale = clamp(num(options.scale, 0.8), 0.08, 12);
      const segs = clampInt(options.segments, 12, 64, 28);
      const useVCol = options.vertexColors !== false;
      const posRgb = hexToRgb(0x38bdf8);
      const negRgb = hexToRgb(0xf43f5e);

      const buildLobe = (
        dx: number,
        dy: number,
        dz: number,
        startFrac: number,
        widthFrac: number,
        rgb: Vec3,
      ): RawBufs => {
        const y0 = scale * startFrac;
        const y1 = scale;
        const prof: Pt2[] = [[0, y0]];
        const steps = 16;
        for (let i = 1; i < steps; i++) {
          const t = i / steps;
          const y = y0 + (y1 - y0) * t;
          const r =
            scale * widthFrac * Math.sin(Math.PI * t) * Math.pow(t, 0.38);
          prof.push([r, y]);
        }
        prof.push([0, y1]);
        const raw = xformRaw(
          revolveClosedProfile(prof, segs),
          0,
          0,
          0,
          basisFromY(dx, dy, dz),
        );
        return useVCol ? paintRaw(raw, rgb) : raw;
      };

      const parts: RawBufs[] = [];
      if (orbital === '1s') {
        const sph = buildSphere(0, 0, 0, scale * 0.75, segs);
        parts.push(useVCol ? paintRaw(sph, posRgb) : sph);
      } else if (orbital === '2px' || orbital === '2py' || orbital === '2pz') {
        const dir: Vec3 =
          orbital === '2px'
            ? [1, 0, 0]
            : orbital === '2py'
              ? [0, 1, 0]
              : [0, 0, 1];
        parts.push(
          buildLobe(dir[0], dir[1], dir[2], 0.045, 0.44, posRgb),
          buildLobe(-dir[0], -dir[1], -dir[2], 0.045, 0.44, negRgb),
        );
      } else if (orbital === '3dz2') {
        // Two axial ±Y lobes (+ phase) + equatorial nodal torus belt (- phase)
        parts.push(
          buildLobe(0, 1, 0, 0.16, 0.36, posRgb),
          buildLobe(0, -1, 0, 0.16, 0.36, posRgb),
        );
        const rMajor = scale * 0.42;
        const rMinor = scale * 0.12;
        const ringPts: Pt2[] = [];
        for (let i = 0; i < 14; i++) {
          const a = (i * TAU) / 14;
          ringPts.push([rMajor + rMinor * Math.cos(a), rMinor * Math.sin(a)]);
        }
        const belt = revolveClosedProfile(ringPts, segs);
        parts.push(useVCol ? paintRaw(belt, negRgb) : belt);
      } else {
        // 4-lobe d-orbital cloverleaf: '3dx2-y2' (along ±X / ±Z) or '3dxz' (45° diagonals in XZ)
        const rot = orbital === '3dxz' ? Math.PI * 0.25 : 0;
        for (let k = 0; k < 4; k++) {
          const a = rot + (k * Math.PI) / 2;
          parts.push(
            buildLobe(
              Math.cos(a),
              0,
              Math.sin(a),
              0.08,
              0.35,
              k % 2 === 0 ? posRgb : negRgb,
            ),
          );
        }
      }

      applyBuffers(this, mergeRaw(parts, useVCol), 'AtomicOrbitalGeometry', {
        orbital,
        scale,
      });
    }
  }

  // --- 9. OpticalElementGeometry ---
  class OpticalElementGeometry extends BufferGeometry {
    constructor(options: OpticalElementOptions = {}) {
      super();
      vOpt('OpticalElementGeometry', options, 'kind diameter thickness curvatureRadius1 curvatureRadius2 length radialSegments', {kind: 'biconvex planoconvex biconcave planoconcave meniscus prism-equilateral prism-right-angle'}, this);
      const kind: OpticalElementKind = options.kind ?? 'biconvex';
      const dia = clamp(num(options.diameter, 0.5), 0.02, 10);
      const rAp = dia * 0.5;
      const segs = clampInt(options.radialSegments, 12, 96, 36);

      if (kind === 'prism-equilateral' || kind === 'prism-right-angle') {
        const len = clamp(
          num(options.length ?? options.thickness, dia * 1.2),
          0.02,
          15,
        );
        const hL = len * 0.5;
        const hTri = dia * Math.sqrt(3) * 0.5;
        const tri: [Pt2, Pt2, Pt2] =
          kind === 'prism-equilateral'
            ? [
                [-rAp, -hTri / 3],
                [rAp, -hTri / 3],
                [0, (2 * hTri) / 3],
              ]
            : [
                [-rAp, -rAp],
                [rAp, -rAp],
                [-rAp, rAp],
              ];
        const pos: number[] = [];
        const nrm: number[] = [];
        const uv: number[] = [];
        const idx: number[] = [];
        // +Z front cap & -Z back cap
        for (const p of tri) {
          pos.push(p[0], p[1], hL);
          nrm.push(0, 0, 1);
          uv.push(0.5 + p[0] / dia, 0.5 + p[1] / dia);
        }
        idx.push(0, 1, 2);
        for (const p of tri) {
          pos.push(p[0], p[1], -hL);
          nrm.push(0, 0, -1);
          uv.push(0.5 + p[0] / dia, 0.5 + p[1] / dia);
        }
        idx.push(3, 5, 4);
        let vOff = 6;
        for (let i = 0; i < 3; i++) {
          const a = tri[i];
          const b = tri[(i + 1) % 3];
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const el = Math.hypot(dx, dy) || 1;
          const nx = dy / el;
          const ny = -dx / el;
          pos.push(
            a[0],
            a[1],
            -hL,
            b[0],
            b[1],
            -hL,
            a[0],
            a[1],
            hL,
            b[0],
            b[1],
            hL,
          );
          nrm.push(nx, ny, 0, nx, ny, 0, nx, ny, 0, nx, ny, 0);
          uv.push(0, 0, 1, 0, 0, 1, 1, 1);
          idx.push(vOff, vOff + 1, vOff + 3, vOff, vOff + 3, vOff + 2);
          vOff += 4;
        }
        applyBuffers(this, {pos, nrm, uv, idx}, 'OpticalElementGeometry', {
          kind,
          diameter: dia,
          length: len,
        });
        return;
      }

      // Spherical optical lens revolved around Z optical axis
      const R1 = Math.max(
        rAp * 1.15,
        Math.abs(num(options.curvatureRadius1, dia * 0.95)),
      );
      const R2 = Math.max(
        rAp * 1.15,
        Math.abs(
          num(options.curvatureRadius2, kind === 'meniscus' ? R1 * 1.85 : R1),
        ),
      );
      const sag = (r: number, R: number) =>
        R - Math.sqrt(Math.max(0, R * R - r * r));
      const s1Max = sag(rAp, R1);
      const s2Max = sag(rAp, R2);
      const minRim = Math.max(0.004, dia * 0.06);
      const rawThick = clamp(
        num(options.thickness, dia * 0.22),
        minRim,
        dia * 1.5,
      );

      const nCurve = 12;
      const prof: Pt2[] = [];
      if (kind === 'biconvex' || kind === 'planoconvex') {
        const isBi = kind === 'biconvex';
        const tCenter = Math.max(rawThick, minRim + s1Max + (isBi ? s2Max : 0));
        for (let i = 0; i <= nCurve; i++) {
          const r = (rAp * i) / nCurve;
          prof.push([r, -tCenter * 0.5 + (isBi ? sag(r, R2) : 0)]);
        }
        for (let i = nCurve; i >= 0; i--) {
          const r = (rAp * i) / nCurve;
          prof.push([r, tCenter * 0.5 - sag(r, R1)]);
        }
      } else if (kind === 'biconcave' || kind === 'planoconcave') {
        const isBi = kind === 'biconcave';
        const tCenter = Math.max(minRim, rawThick * 0.45);
        for (let i = 0; i <= nCurve; i++) {
          const r = (rAp * i) / nCurve;
          prof.push([r, -tCenter * 0.5 - (isBi ? sag(r, R2) : 0)]);
        }
        for (let i = nCurve; i >= 0; i--) {
          const r = (rAp * i) / nCurve;
          prof.push([r, tCenter * 0.5 + sag(r, R1)]);
        }
      } else {
        // 'meniscus': concave rear (-Z) + steeper convex front (+Z)
        const tCenter = Math.max(rawThick, minRim + Math.max(0, s1Max - s2Max));
        for (let i = 0; i <= nCurve; i++) {
          const r = (rAp * i) / nCurve;
          prof.push([r, -tCenter * 0.5 - sag(r, R2)]);
        }
        for (let i = nCurve; i >= 0; i--) {
          const r = (rAp * i) / nCurve;
          prof.push([r, tCenter * 0.5 - sag(r, R1)]);
        }
      }

      const lens = xformRaw(
        revolveClosedProfile(prof, segs),
        0,
        0,
        0,
        basisFromY(0, 0, 1),
      );
      applyBuffers(this, lens, 'OpticalElementGeometry', {
        kind,
        diameter: dia,
        curvatureRadius1: R1,
        curvatureRadius2: R2,
      });
    }
  }

  const COLORMAP_STOPS: Record<string, Vec3[]> = {
    viridis: [
      [0.267, 0.005, 0.329],
      [0.23, 0.322, 0.546],
      [0.128, 0.567, 0.551],
      [0.369, 0.788, 0.383],
      [0.993, 0.906, 0.144],
    ],
    plasma: [
      [0.05, 0.03, 0.528],
      [0.494, 0.012, 0.658],
      [0.798, 0.28, 0.47],
      [0.973, 0.58, 0.254],
      [0.94, 0.975, 0.131],
    ],
    turbo: [
      [0.19, 0.072, 0.232],
      [0.158, 0.635, 0.899],
      [0.493, 0.965, 0.34],
      [0.985, 0.533, 0.134],
      [0.479, 0.016, 0.011],
    ],
    coolwarm: [
      [0.23, 0.299, 0.754],
      [0.553, 0.69, 0.996],
      [0.865, 0.865, 0.865],
      [0.957, 0.608, 0.486],
      [0.706, 0.016, 0.15],
    ],
  };

  function sampleColormap(
    name: ScienceColormapName | string,
    tRaw: number,
  ): Vec3 {
    const t = clamp(num(tRaw, 0.5), 0, 1);
    const key = String(name || 'viridis').toLowerCase();
    if (key === 'spectrum') {
      return hslToRgb01(0.63 - t * 0.6, 0.86, 0.54);
    }
    if (key === 'plddt') {
      if (t >= 0.9) return [0.11, 0.31, 0.85];
      if (t >= 0.7) return [0.22, 0.74, 0.97];
      if (t >= 0.5) return [0.98, 0.8, 0.08];
      return [0.98, 0.45, 0.09];
    }
    const stops = COLORMAP_STOPS[key] ?? COLORMAP_STOPS['viridis'];
    const nSeg = stops.length - 1;
    const f = t * nSeg;
    const i0 = clamp(Math.floor(f), 0, nSeg - 1);
    const u = f - i0;
    const c0 = stops[i0];
    const c1 = stops[i0 + 1];
    return [
      c0[0] + (c1[0] - c0[0]) * u,
      c0[1] + (c1[1] - c0[1]) * u,
      c0[2] + (c1[2] - c0[2]) * u,
    ];
  }

  function resolveScalarSampler(
    scalars: readonly number[] | undefined,
    domain: readonly [number, number] | undefined,
    cmap: string,
  ): ((u: number) => Vec3) | null {
    if (!Array.isArray(scalars) || scalars.length === 0) return null;
    const clean = new Float64Array(scalars.length);
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < scalars.length; i++) {
      const v = num(scalars[i], NaN);
      if (Number.isFinite(v)) {
        clean[i] = v;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      } else {
        clean[i] = i > 0 ? clean[i - 1] : 0;
      }
    }
    if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
      minV = 0;
      maxV = 1;
    }
    let lo = minV;
    let hi = maxV;
    if (
      Array.isArray(domain) &&
      domain.length >= 2 &&
      Number.isFinite(Number(domain[0])) &&
      Number.isFinite(Number(domain[1]))
    ) {
      lo = Number(domain[0]);
      hi = Number(domain[1]);
    } else if (cmap === 'plddt' && maxV > 1.5 && minV >= 0 && maxV <= 100) {
      lo = 0;
      hi = 100;
    }
    const span = hi - lo;
    return (u: number): Vec3 => {
      const uu = clamp(u, 0, 1);
      const fIdx = uu * (clean.length - 1);
      const i0 = clamp(Math.floor(fIdx), 0, clean.length - 1);
      const i1 = clamp(i0 + 1, 0, clean.length - 1);
      const frac = fIdx - i0;
      const val = clean[i0] + (clean[i1] - clean[i0]) * frac;
      const tNorm =
        Math.abs(span) > 1e-12 ? clamp((val - lo) / span, 0, 1) : 0.5;
      return sampleColormap(cmap, tNorm);
    };
  }

  // tslint:disable-next-line:no-any Returns host THREE.DataTexture or raw pixel descriptor.
  function colormapTexture(options: ColormapTextureOptions = {}): any {
    const srcUd =
      options.source?.userData && Object.keys(options.source.userData).length > 0
        ? options.source.userData
        : options.source?.geometry?.userData ?? options.source?.userData;
    const cmap = (options.colormap ??
      (typeof srcUd?.colormap === 'string'
        ? srcUd.colormap
        : 'viridis')) as ScienceColormapName;
    const dom = parseRange2(
      options.domain ?? options.range ?? srcUd?.range ?? srcUd?.domain,
    );
    const unitMeta =
      options.unit ?? (typeof srcUd?.unit === 'string' ? srcUd.unit : undefined);
    const w = clampInt(options.width, 16, 512, 256);
    const h = 4;
    const scalarFn = resolveScalarSampler(options.scalars, dom, cmap);
    const data = new Uint8Array(w * h * 4);
    for (let x = 0; x < w; x++) {
      const u = w > 1 ? x / (w - 1) : 0;
      const [r, g, b] = scalarFn ? scalarFn(u) : sampleColormap(cmap, u);
      const R = clamp(Math.round(r * 255), 0, 255);
      const G = clamp(Math.round(g * 255), 0, 255);
      const B = clamp(Math.round(b * 255), 0, 255);
      for (let y = 0; y < h; y++) {
        const off = (y * w + x) * 4;
        data[off] = R;
        data[off + 1] = G;
        data[off + 2] = B;
        data[off + 3] = 255;
      }
    }
    if (typeof DataTexture === 'function') {
      const tex = new DataTexture(
        data,
        w,
        h,
        1023,
        1009,
        undefined,
        1001,
        1001,
        1006,
        1006,
        1,
        'srgb',
      );
      tex.userData = {
        ...(tex.userData || {}),
        colormap: cmap,
        ...(dom ? {domain: dom, range: dom} : {}),
        ...(unitMeta ? {unit: unitMeta} : {}),
      };
      tex.needsUpdate = true;
      return tex;
    }
    return {
      data,
      width: w,
      height: h,
      colormap: cmap,
      ...(dom ? {domain: dom, range: dom} : {}),
      ...(unitMeta ? {unit: unitMeta} : {}),
    };
  }

  function buildPosColorArray(
    pos: readonly number[],
    cFn: (x: number, y: number, z: number, idx: number) => number,
    cmap: ScienceColormapName | string,
    domain?: readonly [number, number],
  ): number[] {
    const vCount = Math.floor(pos.length / 3);
    const vals = new Array<number>(vCount);
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const b = i * 3;
      let raw = 0;
      try {
        raw = cFn(pos[b], pos[b + 1], pos[b + 2], i);
      } catch {
        raw = 0;
      }
      const v = Number.isFinite(raw) ? raw : 0;
      vals[i] = v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    let lo = Number.isFinite(minV) ? minV : 0;
    let hi = Number.isFinite(maxV) ? maxV : 1;
    if (
      Array.isArray(domain) &&
      domain.length >= 2 &&
      Number.isFinite(Number(domain[0])) &&
      Number.isFinite(Number(domain[1]))
    ) {
      lo = Number(domain[0]);
      hi = Number(domain[1]);
    } else if (cmap === 'plddt' && hi > 1.5 && lo >= 0 && hi <= 100) {
      lo = 0;
      hi = 100;
    }
    const span = hi - lo;
    const key = String(cmap || 'viridis').toLowerCase();
    const stops =
      key === 'spectrum' || key === 'plddt'
        ? null
        : (COLORMAP_STOPS[key] ?? COLORMAP_STOPS['viridis']);
    const nSeg = stops ? stops.length - 1 : 0;
    const col = new Array<number>(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      let t = Math.abs(span) > 1e-12 ? (vals[i] - lo) / span : 0.5;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const o = i * 3;
      if (stops) {
        const f = t * nSeg;
        let i0 = Math.floor(f);
        if (i0 < 0) i0 = 0;
        else if (i0 >= nSeg) i0 = nSeg - 1;
        const u = f - i0;
        const c0 = stops[i0];
        const c1 = stops[i0 + 1];
        col[o] = c0[0] + (c1[0] - c0[0]) * u;
        col[o + 1] = c0[1] + (c1[1] - c0[1]) * u;
        col[o + 2] = c0[2] + (c1[2] - c0[2]) * u;
      } else {
        const rgb = sampleColormap(key, t);
        col[o] = rgb[0];
        col[o + 1] = rgb[1];
        col[o + 2] = rgb[2];
      }
    }
    return col;
  }

  // tslint:disable-next-line:no-any Mutates and returns BufferGeometry-compatible object.
  function applyVertexColormap(
    // tslint:disable-next-line:no-any
    geometry: any,
    scalars:
      | readonly number[]
      | Float32Array
      | Float64Array
      | ((x: number, y: number, z: number, vertexIndex: number) => number),
    options: ApplyVertexColormapOptions = {},
    // tslint:disable-next-line:no-any
  ): any {
    if (!geometry || typeof geometry !== 'object') return geometry;
    const posAttr =
      typeof geometry.getAttribute === 'function'
        ? geometry.getAttribute('position')
        : geometry.attributes?.position;
    const posArr = posAttr?.array;
    if (!posArr || typeof posArr.length !== 'number' || posArr.length < 3) {
      return geometry;
    }
    const itemSize = clampInt(posAttr.itemSize, 1, 4, 3);
    const vCount = Math.floor(posArr.length / itemSize);
    if (vCount <= 0) return geometry;

    const srcUd =
      options.source?.userData && Object.keys(options.source.userData).length > 0
        ? options.source.userData
        : options.source?.geometry?.userData ?? options.source?.userData;
    const cmap = (options.colormap ??
      (typeof srcUd?.colormap === 'string'
        ? srcUd.colormap
        : 'viridis')) as ScienceColormapName;
    const optDom = parseRange2(
      options.domain ?? options.range ?? srcUd?.range ?? srcUd?.domain,
    );
    const unitMeta =
      options.unit ?? (typeof srcUd?.unit === 'string' ? srcUd.unit : undefined);
    const vals = new Float64Array(vCount);
    let minV = Infinity;
    let maxV = -Infinity;
    const isFn = typeof scalars === 'function';
    // tslint:disable-next-line:no-any
    const arrLike =
      !isFn && scalars && typeof (scalars as any).length === 'number'
        ? (scalars as ArrayLike<number>)
        : null;

    for (let i = 0; i < vCount; i++) {
      let raw = 0;
      if (isFn) {
        const base = i * itemSize;
        const x = Number(posArr[base]) || 0;
        const y = Number(posArr[base + 1]) || 0;
        const z = Number(posArr[base + 2]) || 0;
        try {
          raw = (
            scalars as (x: number, y: number, z: number, idx: number) => number
          )(x, y, z, i);
        } catch {
          raw = 0;
        }
      } else if (arrLike && arrLike.length > 0) {
        raw = Number(arrLike[Math.min(i, arrLike.length - 1)]);
      }
      const v = Number.isFinite(raw) ? raw : 0;
      vals[i] = v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    let lo = Number.isFinite(minV) ? minV : 0;
    let hi = Number.isFinite(maxV) ? maxV : 1;
    if (optDom) {
      lo = optDom[0];
      hi = optDom[1];
    } else if (cmap === 'plddt' && hi > 1.5 && lo >= 0 && hi <= 100) {
      lo = 0;
      hi = 100;
    }
    const span = hi - lo;
    const colList = new Array<number>(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      const t =
        Math.abs(span) > 1e-12 ? clamp((vals[i] - lo) / span, 0, 1) : 0.5;
      const [r, g, b] = sampleColormap(cmap, t);
      const o = i * 3;
      colList[o] = r;
      colList[o + 1] = g;
      colList[o + 2] = b;
    }
    const g = globalThis as Record<string, unknown>;
    const nativeF32 = g['__three_live_native_f32_array__'] as
      | ((src: number[]) => Float32Array)
      | undefined;
    const colArr = nativeF32 ? nativeF32(colList) : new Float32Array(colList);
    if (typeof geometry.setAttribute === 'function') {
      geometry.setAttribute('color', new BufferAttribute(colArr, 3));
    } else if (geometry.attributes) {
      geometry.attributes.color = new BufferAttribute(colArr, 3);
    }
    geometry.userData = {
      ...(geometry.userData || {}),
      colormap: cmap,
      domain: [lo, hi],
      range: [lo, hi],
      ...(unitMeta ? {unit: unitMeta} : {}),
    };
    return geometry;
  }

  function hslToRgb01(h: number, s: number, l: number): Vec3 {
    const hh = ((h % 1) + 1) % 1;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hh * 6) % 2) - 1));
    const m = l - c * 0.5;
    let r = 0,
      g = 0,
      b = 0;
    const sec = Math.floor(hh * 6);
    if (sec === 0) {
      r = c;
      g = x;
    } else if (sec === 1) {
      r = x;
      g = c;
    } else if (sec === 2) {
      g = c;
      b = x;
    } else if (sec === 3) {
      g = x;
      b = c;
    } else if (sec === 4) {
      r = x;
      b = c;
    } else {
      r = c;
      b = x;
    }
    return [r + m, g + m, b + m];
  }

  function resolvePointKinds(
    count: number,
    kinds?: readonly RibbonSecondaryKind[],
    spans?: readonly RibbonSpanSpec[],
  ): RibbonSecondaryKind[] {
    const out = new Array<RibbonSecondaryKind>(count);
    for (let i = 0; i < count; i++) {
      const k = kinds?.[i];
      out[i] = k === 'helix' || k === 'sheet' ? k : 'coil';
    }
    if (Array.isArray(spans)) {
      for (const sp of spans) {
        if (
          !sp ||
          (sp.kind !== 'coil' && sp.kind !== 'helix' && sp.kind !== 'sheet')
        ) {
          continue;
        }
        const a = clampInt(sp.from, 0, count - 1, 0);
        const b = clampInt(sp.to, 0, count - 1, 0);
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        for (let i = lo; i <= hi; i++) out[i] = sp.kind;
      }
    }
    return out;
  }

  function evalColorScheme(
    u: number,
    scheme: 'spectrum' | 'secondary' | 'plddt' | ScienceColormapName,
    ptKinds?: readonly RibbonSecondaryKind[],
    scalarSampler?: ((u: number) => Vec3) | null,
  ): Vec3 {
    const t = clamp(u, 0, 1);
    if (scalarSampler) {
      return scalarSampler(t);
    }
    if (scheme === 'secondary' && ptKinds && ptKinds.length > 0) {
      const fIdx = t * (ptKinds.length - 1);
      const i0 = clamp(Math.floor(fIdx), 0, ptKinds.length - 1);
      const i1 = clamp(i0 + 1, 0, ptKinds.length - 1);
      const frac = fIdx - i0;
      const colOf = (k: RibbonSecondaryKind): Vec3 =>
        k === 'helix'
          ? [0.957, 0.247, 0.369]
          : k === 'sheet'
            ? [0.98, 0.8, 0.082]
            : [0.82, 0.86, 0.91];
      const c0 = colOf(ptKinds[i0]);
      const c1 = colOf(ptKinds[i1]);
      return [
        c0[0] + (c1[0] - c0[0]) * frac,
        c0[1] + (c1[1] - c0[1]) * frac,
        c0[2] + (c1[2] - c0[2]) * frac,
      ];
    }
    if (scheme === 'plddt') {
      const wave = 0.5 + 0.5 * Math.cos(t * Math.PI * 5);
      if (wave > 0.65) return [0.11, 0.31, 0.85];
      if (wave > 0.35) return [0.22, 0.74, 0.97];
      if (wave > 0.15) return [0.98, 0.8, 0.08];
      return [0.98, 0.45, 0.09];
    }
    if (
      scheme === 'viridis' ||
      scheme === 'plasma' ||
      scheme === 'turbo' ||
      scheme === 'coolwarm'
    ) {
      return sampleColormap(scheme, t);
    }
    // Richardson N->C rainbow spectrum (royal blue -> cyan -> emerald -> gold -> coral)
    return hslToRgb01(0.63 - t * 0.6, 0.86, 0.54);
  }

  // tslint:disable-next-line:no-any Returns host THREE.DataTexture or raw pixel descriptor.
  function ribbonColorMap(options: RibbonColorMapOptions = {}): any {
    const scheme = options.colormap ?? options.scheme ?? 'spectrum';
    const w = clampInt(options.width, 16, 512, 256);
    const h = 4;
    const pCount = clampInt(
      options.pointCount,
      2,
      MAX_RIBBON_PTS,
      options.kinds?.length ?? 64,
    );
    const ptKinds =
      scheme === 'secondary'
        ? resolvePointKinds(pCount, options.kinds, options.spans)
        : undefined;
    const scalarSampler = resolveScalarSampler(
      options.scalars,
      options.domain,
      scheme === 'secondary' ? 'viridis' : scheme,
    );
    const data = new Uint8Array(w * h * 4);
    for (let x = 0; x < w; x++) {
      const u = w > 1 ? x / (w - 1) : 0;
      const [r, g, b] = evalColorScheme(u, scheme, ptKinds, scalarSampler);
      const R = clamp(Math.round(r * 255), 0, 255);
      const G = clamp(Math.round(g * 255), 0, 255);
      const B = clamp(Math.round(b * 255), 0, 255);
      for (let y = 0; y < h; y++) {
        const off = (y * w + x) * 4;
        data[off] = R;
        data[off + 1] = G;
        data[off + 2] = B;
        data[off + 3] = 255;
      }
    }
    if (typeof DataTexture === 'function') {
      const tex = new DataTexture(
        data,
        w,
        h,
        1023,
        1009,
        undefined,
        1001,
        1001,
        1006,
        1006,
        1,
        'srgb',
      );
      tex.needsUpdate = true;
      return tex;
    }
    return {data, width: w, height: h};
  }

  // --- 10. RibbonGeometry (Continuous Richardson Polypeptide / Biopolymer Cartoon) ---
  class RibbonGeometry extends BufferGeometry {
    constructor(options: RibbonOptions = {}) {
      super();
      vOpt('RibbonGeometry', options, 'points kinds spans normals faceCenter closed coilRadius helixWidth helixThickness sheetWidth sheetThickness arrowHeadWidth arrowHeadFraction subdivisions profileSegments colorScheme colormap scalars domain scale', {colorScheme: 'spectrum secondary plddt viridis plasma turbo coolwarm', colormap: _e0}, this);
      const s = clamp(num(options.scale, 1), 0.05, 50);
      const closedReq = options.closed === true;

      const pts: Vec3[] = [];
      const rawNormals: Array<Vec3 | null> = [];
      const keptKinds: Array<RibbonSecondaryKind | undefined> = [];
      if (Array.isArray(options.points)) {
        const lim = Math.min(options.points.length, MAX_RIBBON_PTS);
        for (let i = 0; i < lim; i++) {
          const p = options.points[i];
          if (!p) continue;
          const px = Array.isArray(p)
            ? num(p[0], NaN)
            : num((p as {x: number}).x, NaN);
          const py = Array.isArray(p)
            ? num(p[1], NaN)
            : num((p as {y: number}).y, NaN);
          const pz = Array.isArray(p)
            ? num(p[2], NaN)
            : num((p as {z: number}).z, NaN);
          if (
            !Number.isFinite(px) ||
            !Number.isFinite(py) ||
            !Number.isFinite(pz)
          ) {
            continue;
          }
          const sp: Vec3 = [px * s, py * s, pz * s];
          const prev = pts[pts.length - 1];
          if (
            prev &&
            Math.hypot(sp[0] - prev[0], sp[1] - prev[1], sp[2] - prev[2]) <=
              1e-5 * s
          ) {
            continue;
          }
          pts.push(sp);
          keptKinds.push(options.kinds?.[i]);
          const rn = options.normals?.[i];
          if (rn) {
            const nx = Array.isArray(rn)
              ? num(rn[0], NaN)
              : num((rn as {x: number}).x, NaN);
            const ny = Array.isArray(rn)
              ? num(rn[1], NaN)
              : num((rn as {y: number}).y, NaN);
            const nz = Array.isArray(rn)
              ? num(rn[2], NaN)
              : num((rn as {z: number}).z, NaN);
            const nl = Math.hypot(nx, ny, nz);
            rawNormals.push(
              Number.isFinite(nl) && nl > 1e-6
                ? [nx / nl, ny / nl, nz / nl]
                : null,
            );
          } else {
            rawNormals.push(null);
          }
        }
      }

      if (
        closedReq &&
        pts.length >= 3 &&
        Math.hypot(
          pts[0][0] - pts[pts.length - 1][0],
          pts[0][1] - pts[pts.length - 1][1],
          pts[0][2] - pts[pts.length - 1][2],
        ) <=
          1e-5 * s
      ) {
        pts.pop();
        rawNormals.pop();
        keptKinds.pop();
      }

      let ptKinds: RibbonSecondaryKind[];
      let closed = closedReq && pts.length >= 3;
      let ssInferred = false;
      if (pts.length < (closed ? 3 : 2)) {
        ssInferred = true;
        // Default showcase fold: 2-strand antiparallel beta-hairpin + right-handed alpha-helix
        pts.length = 0;
        rawNormals.length = 0;
        closed = false;
        const defKinds: RibbonSecondaryKind[] = [];
        for (let i = 0; i < 10; i++) {
          const t = i / 9;
          pts.push([
            -0.55 * s,
            (-0.7 + 1.4 * t) * s,
            0.025 * Math.sin(t * TAU * 2) * s,
          ]);
          rawNormals.push([0, 0, 1]);
          defKinds.push(i >= 1 && i <= 8 ? 'sheet' : 'coil');
        }
        for (let i = 1; i <= 4; i++) {
          const a = Math.PI * (1 - i / 5);
          pts.push([
            (-0.275 + 0.275 * Math.cos(a)) * s,
            (0.7 + 0.24 * Math.sin(a)) * s,
            0,
          ]);
          rawNormals.push([0, 0, 1]);
          defKinds.push('coil');
        }
        for (let i = 0; i < 10; i++) {
          const t = i / 9;
          pts.push([
            0,
            (0.7 - 1.4 * t) * s,
            -0.025 * Math.sin(t * TAU * 2) * s,
          ]);
          rawNormals.push([0, 0, 1]);
          defKinds.push(i >= 1 && i <= 8 ? 'sheet' : 'coil');
        }
        for (let i = 1; i <= 3; i++) {
          const t = i / 4;
          pts.push([
            0.62 * t * s,
            (-0.7 - 0.16 * Math.sin(t * Math.PI)) * s,
            0,
          ]);
          rawNormals.push(null);
          defKinds.push('coil');
        }
        for (let i = 0; i <= 12; i++) {
          const t = i / 12;
          const a = t * TAU * 2.6;
          pts.push([
            (0.68 + 0.2 * Math.cos(a)) * s,
            (-0.68 + 1.42 * t) * s,
            0.2 * Math.sin(a) * s,
          ]);
          rawNormals.push(null);
          defKinds.push(i >= 1 && i <= 11 ? 'helix' : 'coil');
        }
        ptKinds = defKinds;
      } else {
        const hasExplicitSS =
          (Array.isArray(options.kinds) && options.kinds.length > 0) ||
          (Array.isArray(options.spans) && options.spans.length > 0);
        ssInferred = !hasExplicitSS;
        ptKinds = resolvePointKinds(
          pts.length,
          options.kinds ? (keptKinds as RibbonSecondaryKind[]) : undefined,
          options.spans,
        );
      }

      const N = pts.length;
      const segCount = closed ? N : N - 1;
      const maxSub = Math.max(2, Math.floor(1600 / segCount));
      const subdiv = clampInt(
        options.subdivisions,
        2,
        Math.min(16, maxSub),
        Math.min(6, maxSub),
      );
      const P = clampInt(options.profileSegments, 8, 28, 16);
      const M = segCount * subdiv;

      const coilR = clamp(
        num(options.coilRadius, 0.036) * s,
        0.003 * s,
        0.6 * s,
      );
      const helixHW = clamp(
        num(options.helixWidth, 0.17) * s * 0.5,
        coilR * 1.05,
        1.0 * s,
      );
      const helixHT = clamp(
        num(options.helixThickness, 0.038) * s * 0.5,
        0.002 * s,
        helixHW * 0.9,
      );
      const sheetHW = clamp(
        num(options.sheetWidth, 0.22) * s * 0.5,
        coilR * 1.1,
        1.2 * s,
      );
      const sheetHT = clamp(
        num(options.sheetThickness, 0.032) * s * 0.5,
        0.002 * s,
        sheetHW * 0.85,
      );
      const arrowMax = Math.min(1.8 * s, sheetHW * 2.5);
      const arrowHW =
        options.arrowHeadWidth !== undefined
          ? clamp(
              num(options.arrowHeadWidth, 0.37) * s * 0.5,
              sheetHW * 1.15,
              arrowMax,
            )
          : clamp(sheetHW * 1.7, sheetHW * 1.15, arrowMax);
      const arrowFrac = clamp(num(options.arrowHeadFraction, 0.24), 0.12, 0.45);
      const colorScheme = options.colormap ?? options.colorScheme ?? 'spectrum';
      const scalarSampler = resolveScalarSampler(
        options.scalars,
        options.domain,
        colorScheme === 'secondary' ? 'viridis' : colorScheme,
      );

      const fc = options.faceCenter;
      const hasFaceCenter =
        Array.isArray(fc) &&
        fc.length >= 3 &&
        Number.isFinite(Number(fc[0])) &&
        Number.isFinite(Number(fc[1])) &&
        Number.isFinite(Number(fc[2]));
      const faceCenterPt: Vec3 = hasFaceCenter
        ? [Number(fc![0]) * s, Number(fc![1]) * s, Number(fc![2]) * s]
        : [0, 0, 0];

      // Centripetal Catmull-Rom spline evaluation
      const getPt = (idx: number): Vec3 => {
        if (closed) return pts[((idx % N) + N) % N];
        if (idx < 0) {
          return [
            2 * pts[0][0] - pts[1][0],
            2 * pts[0][1] - pts[1][1],
            2 * pts[0][2] - pts[1][2],
          ];
        }
        if (idx >= N) {
          return [
            2 * pts[N - 1][0] - pts[N - 2][0],
            2 * pts[N - 1][1] - pts[N - 2][1],
            2 * pts[N - 1][2] - pts[N - 2][2],
          ];
        }
        return pts[idx];
      };

      const evalCentripetalCR = (
        p0: Vec3,
        p1: Vec3,
        p2: Vec3,
        p3: Vec3,
        u: number,
      ): Vec3 => {
        const d01 = Math.max(
          1e-4,
          Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])),
        );
        const d12 = Math.max(
          1e-4,
          Math.sqrt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2])),
        );
        const d23 = Math.max(
          1e-4,
          Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1], p3[2] - p2[2])),
        );
        const t1 = d01;
        const t2 = t1 + d12;
        const t3 = t2 + d23;
        const t = t1 + u * d12;
        const out: Vec3 = [0, 0, 0];
        for (let c = 0; c < 3; c++) {
          const a1 = ((t1 - t) / t1) * p0[c] + (t / t1) * p1[c];
          const a2 = ((t2 - t) / d12) * p1[c] + ((t - t1) / d12) * p2[c];
          const a3 = ((t3 - t) / d23) * p2[c] + ((t - t2) / d23) * p3[c];
          const b1 = ((t2 - t) / t2) * a1 + (t / t2) * a2;
          const b2 = ((t3 - t) / (t3 - t1)) * a2 + ((t - t1) / (t3 - t1)) * a3;
          out[c] = ((t2 - t) / d12) * b1 + ((t - t1) / d12) * b2;
        }
        return out;
      };

      const centers = new Array<Vec3>(M + 1);
      for (let k = 0; k <= M; k++) {
        if (closed && k === M) {
          centers[k] = [centers[0][0], centers[0][1], centers[0][2]];
          continue;
        }
        const seg = Math.min(segCount - 1, Math.floor(k / subdiv));
        const u = (k - seg * subdiv) / subdiv;
        centers[k] = evalCentripetalCR(
          getPt(seg - 1),
          getPt(seg),
          getPt(seg + 1),
          getPt(seg + 2),
          u,
        );
      }

      // Tangents T_k and twist-free Bishop frame (T_k, U_k, V_k)
      const tangs = new Array<Vec3>(M + 1);
      for (let k = 0; k <= M; k++) {
        let dx: number, dy: number, dz: number;
        if (closed) {
          const prev = centers[(k - 1 + M) % M];
          const next = centers[(k + 1) % M];
          dx = next[0] - prev[0];
          dy = next[1] - prev[1];
          dz = next[2] - prev[2];
        } else if (k === 0) {
          dx = centers[1][0] - centers[0][0];
          dy = centers[1][1] - centers[0][1];
          dz = centers[1][2] - centers[0][2];
        } else if (k === M) {
          dx = centers[M][0] - centers[M - 1][0];
          dy = centers[M][1] - centers[M - 1][1];
          dz = centers[M][2] - centers[M - 1][2];
        } else {
          dx = centers[k + 1][0] - centers[k - 1][0];
          dy = centers[k + 1][1] - centers[k - 1][1];
          dz = centers[k + 1][2] - centers[k - 1][2];
        }
        const l = Math.hypot(dx, dy, dz) || 1;
        tangs[k] = [dx / l, dy / l, dz / l];
      }

      const bishopU = new Array<Vec3>(M + 1);
      const bishopV = new Array<Vec3>(M + 1);
      {
        const t0 = tangs[0];
        let ux = 0,
          uy = 0,
          uz = 0;
        // Prefer normal to initial bend plane when non-collinear
        for (let k = 1; k <= Math.min(M, subdiv * 3); k++) {
          const tk = tangs[k];
          const cx = t0[1] * tk[2] - t0[2] * tk[1];
          const cy = t0[2] * tk[0] - t0[0] * tk[2];
          const cz = t0[0] * tk[1] - t0[1] * tk[0];
          if (Math.hypot(cx, cy, cz) > 1e-3) {
            ux = cx;
            uy = cy;
            uz = cz;
            break;
          }
        }
        if (Math.hypot(ux, uy, uz) <= 1e-5) {
          const ref: Vec3 = Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
          ux = t0[1] * ref[2] - t0[2] * ref[1];
          uy = t0[2] * ref[0] - t0[0] * ref[2];
          uz = t0[0] * ref[1] - t0[1] * ref[0];
        }
        const ul = Math.hypot(ux, uy, uz) || 1;
        bishopU[0] = [ux / ul, uy / ul, uz / ul];
        bishopV[0] = [
          t0[1] * bishopU[0][2] - t0[2] * bishopU[0][1],
          t0[2] * bishopU[0][0] - t0[0] * bishopU[0][2],
          t0[0] * bishopU[0][1] - t0[1] * bishopU[0][0],
        ];

        for (let k = 1; k <= M; k++) {
          const tp = tangs[k - 1];
          const tc = tangs[k];
          const up = bishopU[k - 1];
          // Parallel transport up along tp -> tc
          const ax = tp[1] * tc[2] - tp[2] * tc[1];
          const ay = tp[2] * tc[0] - tp[0] * tc[2];
          const az = tp[0] * tc[1] - tp[1] * tc[0];
          const sinA = Math.hypot(ax, ay, az);
          const cosA = clamp(
            tp[0] * tc[0] + tp[1] * tc[1] + tp[2] * tc[2],
            -1,
            1,
          );
          let nx = up[0],
            ny = up[1],
            nz = up[2];
          if (sinA > 1e-7) {
            const kx = ax / sinA,
              ky = ay / sinA,
              kz = az / sinA;
            const kDotU = kx * nx + ky * ny + kz * nz;
            const kCrossUx = ky * nz - kz * ny;
            const kCrossUy = kz * nx - kx * nz;
            const kCrossUz = kx * ny - ky * nx;
            nx = nx * cosA + kCrossUx * sinA + kx * kDotU * (1 - cosA);
            ny = ny * cosA + kCrossUy * sinA + ky * kDotU * (1 - cosA);
            nz = nz * cosA + kCrossUz * sinA + kz * kDotU * (1 - cosA);
          }
          // Re-orthogonalize against tc
          const d = nx * tc[0] + ny * tc[1] + nz * tc[2];
          nx -= d * tc[0];
          ny -= d * tc[1];
          nz -= d * tc[2];
          const nl = Math.hypot(nx, ny, nz) || 1;
          bishopU[k] = [nx / nl, ny / nl, nz / nl];
          bishopV[k] = [
            tc[1] * bishopU[k][2] - tc[2] * bishopU[k][1],
            tc[2] * bishopU[k][0] - tc[0] * bishopU[k][2],
            tc[0] * bishopU[k][1] - tc[1] * bishopU[k][0],
          ];
        }
      }

      // Guide face normals (for barrel sheets & cylindrical alpha-helices) -> smooth unwrapped roll phi_k
      const anchors: Array<[number, number]> = [];
      for (let i = 0; i < N; i++) {
        let gx = 0,
          gy = 0,
          gz = 0,
          hasG = false;
        const rn = rawNormals[i];
        if (rn) {
          gx = rn[0];
          gy = rn[1];
          gz = rn[2];
          hasG = true;
        } else if (ptKinds[i] === 'sheet' && hasFaceCenter) {
          gx = pts[i][0] - faceCenterPt[0];
          gy = pts[i][1] - faceCenterPt[1];
          gz = pts[i][2] - faceCenterPt[2];
          hasG = true;
        } else if (ptKinds[i] === 'helix') {
          const pPrev = getPt(i - 1);
          const pNext = getPt(i + 1);
          gx = pts[i][0] - 0.5 * (pPrev[0] + pNext[0]);
          gy = pts[i][1] - 0.5 * (pPrev[1] + pNext[1]);
          gz = pts[i][2] - 0.5 * (pPrev[2] + pNext[2]);
          hasG = true;
        }
        if (hasG) {
          const ki = Math.min(M, i * subdiv);
          const uComp =
            gx * bishopU[ki][0] + gy * bishopU[ki][1] + gz * bishopU[ki][2];
          const vComp =
            gx * bishopV[ki][0] + gy * bishopV[ki][1] + gz * bishopV[ki][2];
          if (Math.hypot(uComp, vComp) > 1e-4) {
            anchors.push([ki, Math.atan2(vComp, uComp)]);
          }
        }
      }

      const roll = new Float64Array(M + 1);
      if (anchors.length > 0) {
        // Unwrap anchor angles continuously
        for (let a = 1; a < anchors.length; a++) {
          const prev = anchors[a - 1][1];
          const diff = Math.atan2(
            Math.sin(anchors[a][1] - prev),
            Math.cos(anchors[a][1] - prev),
          );
          anchors[a][1] = prev + diff;
        }
        for (let k = 0; k <= anchors[0][0]; k++) roll[k] = anchors[0][1];
        for (let a = 0; a < anchors.length - 1; a++) {
          const [k0, r0] = anchors[a];
          const [k1, r1] = anchors[a + 1];
          const span = Math.max(1, k1 - k0);
          for (let k = k0; k <= k1; k++) {
            const u = (k - k0) / span;
            const sm = u * u * (3 - 2 * u);
            roll[k] = r0 + (r1 - r0) * sm;
          }
        }
        const lastA = anchors[anchors.length - 1];
        for (let k = lastA[0]; k <= M; k++) roll[k] = lastA[1];
      }

      if (closed) {
        // Close Bishop seam holonomy so frame(M) === frame(0)
        const uDot =
          bishopU[M][0] * bishopU[0][0] +
          bishopU[M][1] * bishopU[0][1] +
          bishopU[M][2] * bishopU[0][2];
        const vDot =
          bishopV[M][0] * bishopU[0][0] +
          bishopV[M][1] * bishopU[0][1] +
          bishopV[M][2] * bishopU[0][2];
        // bishop0 = cos(hol)*bishopU[M] + sin(hol)*bishopV[M] -> roll[M] needs hol + roll[0] mod TAU
        const hol = Math.atan2(vDot, uDot);
        const targetEnd =
          hol + roll[0] + TAU * Math.round((roll[M] - (hol + roll[0])) / TAU);
        const corr = targetEnd - roll[M];
        for (let k = 0; k <= M; k++) roll[k] += (corr * k) / M;
      }

      // Smooth roll slightly to eliminate kinks
      const tmpRoll = new Float64Array(M + 1);
      for (let pass = 0; pass < 3; pass++) {
        tmpRoll[0] = roll[0];
        tmpRoll[M] = roll[M];
        for (let k = 1; k < M; k++) {
          tmpRoll[k] = 0.25 * roll[k - 1] + 0.5 * roll[k] + 0.25 * roll[k + 1];
        }
        roll.set(tmpRoll);
      }

      // Secondary-structure contiguous runs -> width w_k, thickness t_k, squareness q_k
      const halfW = new Float64Array(M + 1).fill(coilR);
      const halfT = new Float64Array(M + 1).fill(coilR);
      const sqness = new Float64Array(M + 1).fill(0);
      const isCreaseRing = new Uint8Array(M + 1);

      let runStart = 0;
      while (runStart < N) {
        const rk = ptKinds[runStart];
        let runEnd = runStart;
        while (runEnd + 1 < N && ptKinds[runEnd + 1] === rk) runEnd++;
        if ((rk === 'sheet' || rk === 'helix') && runEnd > runStart) {
          const k0 = runStart * subdiv;
          const k1 = Math.min(M, runEnd * subdiv);
          const span = Math.max(1, k1 - k0);
          if (rk === 'helix') {
            for (let k = k0; k <= k1; k++) {
              const tau = (k - k0) / span;
              const rampIn = clamp(tau / 0.12, 0, 1);
              const rampOut = clamp((1 - tau) / 0.12, 0, 1);
              const blend = Math.min(rampIn, rampOut);
              const sm = blend * blend * (3 - 2 * blend);
              halfW[k] = coilR + (helixHW - coilR) * sm;
              halfT[k] = coilR + (helixHT - coilR) * sm;
              sqness[k] = 0.38 * sm;
            }
          } else {
            // 'sheet': ramp in -> flat strap -> crisp arrowhead barb shoulder -> linear triangular taper to coilR!
            const kNeck = clamp(
              Math.round(k0 + span * (1 - arrowFrac)),
              k0 + 1,
              Math.max(k0 + 1, k1 - 2),
            );
            const kShoulder = clamp(
              Math.max(
                kNeck + 1,
                Math.round(k0 + span * (1 - arrowFrac + 0.03)),
              ),
              kNeck + 1,
              Math.max(kNeck + 1, k1 - 1),
            );
            if (kNeck > 0 && kNeck < M) isCreaseRing[kNeck] = 1;
            if (kShoulder > 0 && kShoulder < M) isCreaseRing[kShoulder] = 1;
            for (let k = k0; k <= k1; k++) {
              const tau = (k - k0) / span;
              const rampIn = clamp(tau / 0.09, 0, 1);
              const smIn = rampIn * rampIn * (3 - 2 * rampIn);
              if (k <= kNeck) {
                halfW[k] = coilR + (sheetHW - coilR) * smIn;
                halfT[k] = coilR + (sheetHT - coilR) * smIn;
                sqness[k] = 0.82 * smIn;
              } else if (k <= kShoulder) {
                const uFlare = (k - kNeck) / Math.max(1, kShoulder - kNeck);
                halfW[k] = sheetHW + (arrowHW - sheetHW) * uFlare;
                halfT[k] = sheetHT;
                sqness[k] = 0.84;
              } else {
                const uTip = (k - kShoulder) / Math.max(1, k1 - kShoulder);
                halfW[k] = arrowHW + (coilR - arrowHW) * uTip;
                halfT[k] = sheetHT + (coilR - sheetHT) * (uTip * uTip);
                sqness[k] = 0.84 * (1 - uTip * uTip);
              }
            }
          }
        }
        runStart = runEnd + 1;
      }

      // Compute oriented local cross-section triad (B_k, N_k) and guard against inner-bend self-folding
      const frameB = new Array<Vec3>(M + 1);
      const frameN = new Array<Vec3>(M + 1);
      for (let k = 0; k <= M; k++) {
        if (closed && k === M) {
          frameB[M] = frameB[0];
          frameN[M] = frameN[0];
          continue;
        }
        const tc = tangs[k];
        const bu = bishopU[k];
        const bv = bishopV[k];
        const cr = Math.cos(roll[k]);
        const sr = Math.sin(roll[k]);
        const nx = cr * bu[0] + sr * bv[0];
        const ny = cr * bu[1] + sr * bv[1];
        const nz = cr * bu[2] + sr * bv[2];
        // B = T x N (right-handed triad N x B = T)
        frameN[k] = [nx, ny, nz];
        frameB[k] = [
          tc[1] * nz - tc[2] * ny,
          tc[2] * nx - tc[0] * nz,
          tc[0] * ny - tc[1] * nx,
        ];
      }

      const shrink = new Float64Array(M + 1).fill(1);
      const checkStepFold = (kRing: number, kStep: number) => {
        const cA = centers[kStep];
        const cB = centers[kStep + 1];
        const dx = cB[0] - cA[0];
        const dy = cB[1] - cA[1];
        const dz = cB[2] - cA[2];
        const ds = Math.hypot(dx, dy, dz);
        if (ds <= 1e-8) return;
        const tx = dx / ds;
        const ty = dy / ds;
        const tz = dz / ds;
        const dBx = frameB[kStep + 1][0] - frameB[kStep][0];
        const dBy = frameB[kStep + 1][1] - frameB[kStep][1];
        const dBz = frameB[kStep + 1][2] - frameB[kStep][2];
        const dNx = frameN[kStep + 1][0] - frameN[kStep][0];
        const dNy = frameN[kStep + 1][1] - frameN[kStep][1];
        const dNz = frameN[kStep + 1][2] - frameN[kStep][2];
        const kb = Math.abs(dBx * tx + dBy * ty + dBz * tz);
        const kn = Math.abs(dNx * tx + dNy * ty + dNz * tz);
        const foldMotion = halfW[kRing] * kb + halfT[kRing] * kn;
        const limit = 0.62 * ds;
        if (foldMotion > limit && foldMotion > 1e-9) {
          const f = Math.max(0.08, limit / foldMotion);
          if (f < shrink[kRing]) shrink[kRing] = f;
        }
      };
      for (let k = 0; k <= M; k++) {
        if (k < M) checkStepFold(k, k);
        else if (closed) checkStepFold(k, 0);
        if (k > 0) checkStepFold(k, k - 1);
        else if (closed) checkStepFold(k, M - 1);
      }
      if (closed) {
        const s0 = Math.min(shrink[0], shrink[M]);
        shrink[0] = s0;
        shrink[M] = s0;
      }
      for (let k = 0; k <= M; k++) {
        halfW[k] *= shrink[k];
        halfT[k] *= shrink[k];
      }
      if (closed) {
        halfW[M] = halfW[0];
        halfT[M] = halfT[0];
        sqness[M] = sqness[0];
      }

      // Build unique spatial ring positions `(M + 1) x P`
      const ringXYZ = new Float64Array((M + 1) * P * 3);
      const sgnPow = (x: number, e: number): number =>
        x === 0 ? 0 : (x < 0 ? -1 : 1) * Math.pow(Math.abs(x), e);

      for (let k = 0; k <= M; k++) {
        if (closed && k === M) {
          for (let j = 0; j < P * 3; j++) ringXYZ[M * P * 3 + j] = ringXYZ[j];
          continue;
        }
        const c = centers[k];
        const [bx, by, bz] = frameB[k];
        const [nx, ny, nz] = frameN[k];
        const wk = halfW[k];
        const tk = halfT[k];
        const ek = 1 - 0.65 * sqness[k];
        for (let j = 0; j < P; j++) {
          const ang = (j * TAU) / P;
          const uOff = wk * sgnPow(Math.cos(ang), ek);
          const vOff = tk * sgnPow(Math.sin(ang), ek);
          const base = (k * P + j) * 3;
          ringXYZ[base] = c[0] + uOff * bx + vOff * nx;
          ringXYZ[base + 1] = c[1] + uOff * by + vOff * ny;
          ringXYZ[base + 2] = c[2] + uOff * bz + vOff * nz;
        }
      }

      // Map each longitudinal strip `k = 0..M-1` to vertex rows (splitting normals at sharp arrowhead creases)
      const stripRow0 = new Int32Array(M);
      const stripRow1 = new Int32Array(M);
      const rowSpatialK: number[] = [0];
      let curRow = 0;
      for (let k = 0; k < M; k++) {
        stripRow0[k] = curRow;
        curRow++;
        rowSpatialK.push(k + 1);
        stripRow1[k] = curRow;
        if (k + 1 < M && isCreaseRing[k + 1]) {
          curRow++;
          rowSpatialK.push(k + 1);
        }
      }
      const sideRows = rowSpatialK.length;
      const normRowOf = (r: number): number =>
        closed && r === sideRows - 1 ? 0 : r;
      const uniqNormRows = closed ? sideRows - 1 : sideRows;
      const sideNrm = new Float64Array(uniqNormRows * P * 3);

      const addStripFaceNrm = (
        kA: number,
        nRowA: number,
        jA: number,
        kB: number,
        nRowB: number,
        jB: number,
        kC: number,
        nRowC: number,
        jC: number,
      ) => {
        const pA = (kA * P + jA) * 3;
        const pB = (kB * P + jB) * 3;
        const pC = (kC * P + jC) * 3;
        const abx = ringXYZ[pB] - ringXYZ[pA];
        const aby = ringXYZ[pB + 1] - ringXYZ[pA + 1];
        const abz = ringXYZ[pB + 2] - ringXYZ[pA + 2];
        const acx = ringXYZ[pC] - ringXYZ[pA];
        const acy = ringXYZ[pC + 1] - ringXYZ[pA + 1];
        const acz = ringXYZ[pC + 2] - ringXYZ[pA + 2];
        const fnx = aby * acz - abz * acy;
        const fny = abz * acx - abx * acz;
        const fnz = abx * acy - aby * acx;
        for (const dst of [
          (nRowA * P + jA) * 3,
          (nRowB * P + jB) * 3,
          (nRowC * P + jC) * 3,
        ]) {
          sideNrm[dst] += fnx;
          sideNrm[dst + 1] += fny;
          sideNrm[dst + 2] += fnz;
        }
      };

      for (let k = 0; k < M; k++) {
        const nr0 = normRowOf(stripRow0[k]);
        const nr1 = normRowOf(stripRow1[k]);
        for (let j = 0; j < P; j++) {
          const j1 = (j + 1) % P;
          addStripFaceNrm(k, nr0, j, k + 1, nr1, j, k + 1, nr1, j1);
          addStripFaceNrm(k, nr0, j, k + 1, nr1, j1, k, nr0, j1);
        }
      }
      for (let i = 0; i < sideNrm.length; i += 3) {
        const nl = Math.hypot(sideNrm[i], sideNrm[i + 1], sideNrm[i + 2]) || 1;
        sideNrm[i] /= nl;
        sideNrm[i + 1] /= nl;
        sideNrm[i + 2] /= nl;
      }

      const sideVCount = sideRows * (P + 1);
      const capVCount = closed ? 0 : 2 * (P + 1);
      const totalV = sideVCount + capVCount;
      const pos = new Array<number>(totalV * 3);
      const nrm = new Array<number>(totalV * 3);
      const uv = new Array<number>(totalV * 2);
      const col = new Array<number>(totalV * 3);
      const idx: number[] = [];

      for (let r = 0; r < sideRows; r++) {
        const k = rowSpatialK[r];
        const uChain = k / M;
        const [cr, cg, cb] = evalColorScheme(
          uChain,
          colorScheme,
          ptKinds,
          scalarSampler,
        );
        const nr = normRowOf(r);
        for (let j = 0; j <= P; j++) {
          const jMod = j === P ? 0 : j;
          const src = (k * P + jMod) * 3;
          const nSrc = (nr * P + jMod) * 3;
          const vIdx = r * (P + 1) + j;
          const pOff = vIdx * 3;
          pos[pOff] = ringXYZ[src];
          pos[pOff + 1] = ringXYZ[src + 1];
          pos[pOff + 2] = ringXYZ[src + 2];
          nrm[pOff] = sideNrm[nSrc];
          nrm[pOff + 1] = sideNrm[nSrc + 1];
          nrm[pOff + 2] = sideNrm[nSrc + 2];
          uv[vIdx * 2] = uChain;
          uv[vIdx * 2 + 1] = j / P;
          col[pOff] = cr;
          col[pOff + 1] = cg;
          col[pOff + 2] = cb;
        }
      }

      for (let k = 0; k < M; k++) {
        const row0 = stripRow0[k] * (P + 1);
        const row1 = stripRow1[k] * (P + 1);
        for (let j = 0; j < P; j++) {
          const a0 = row0 + j;
          const b0 = row1 + j;
          const b1 = row1 + j + 1;
          const a1 = row0 + j + 1;
          idx.push(a0, b0, b1, a0, b1, a1);
        }
      }

      if (!closed) {
        let vCap = sideVCount;
        // Start cap at k = 0 (normal = -T_0, winding: center, v0, v1)
        const c0 = centers[0];
        const t0 = tangs[0];
        const [c0r, c0g, c0b] = evalColorScheme(
          0,
          colorScheme,
          ptKinds,
          scalarSampler,
        );
        const startCenter = vCap++;
        pos[startCenter * 3] = c0[0];
        pos[startCenter * 3 + 1] = c0[1];
        pos[startCenter * 3 + 2] = c0[2];
        nrm[startCenter * 3] = -t0[0];
        nrm[startCenter * 3 + 1] = -t0[1];
        nrm[startCenter * 3 + 2] = -t0[2];
        uv[startCenter * 2] = 0;
        uv[startCenter * 2 + 1] = 0.5;
        col[startCenter * 3] = c0r;
        col[startCenter * 3 + 1] = c0g;
        col[startCenter * 3 + 2] = c0b;

        const startRingBase = vCap;
        for (let j = 0; j < P; j++) {
          const src = j * 3;
          const vi = vCap++;
          pos[vi * 3] = ringXYZ[src];
          pos[vi * 3 + 1] = ringXYZ[src + 1];
          pos[vi * 3 + 2] = ringXYZ[src + 2];
          nrm[vi * 3] = -t0[0];
          nrm[vi * 3 + 1] = -t0[1];
          nrm[vi * 3 + 2] = -t0[2];
          uv[vi * 2] = 0;
          uv[vi * 2 + 1] = j / P;
          col[vi * 3] = c0r;
          col[vi * 3 + 1] = c0g;
          col[vi * 3 + 2] = c0b;
        }
        for (let j = 0; j < P; j++) {
          idx.push(
            startCenter,
            startRingBase + j,
            startRingBase + ((j + 1) % P),
          );
        }

        // End cap at k = M (normal = +T_M, winding: center, b1, b0)
        const cM = centers[M];
        const tM = tangs[M];
        const [cMr, cMg, cMb] = evalColorScheme(
          1,
          colorScheme,
          ptKinds,
          scalarSampler,
        );
        const endCenter = vCap++;
        pos[endCenter * 3] = cM[0];
        pos[endCenter * 3 + 1] = cM[1];
        pos[endCenter * 3 + 2] = cM[2];
        nrm[endCenter * 3] = tM[0];
        nrm[endCenter * 3 + 1] = tM[1];
        nrm[endCenter * 3 + 2] = tM[2];
        uv[endCenter * 2] = 1;
        uv[endCenter * 2 + 1] = 0.5;
        col[endCenter * 3] = cMr;
        col[endCenter * 3 + 1] = cMg;
        col[endCenter * 3 + 2] = cMb;

        const endRingBase = vCap;
        for (let j = 0; j < P; j++) {
          const src = (M * P + j) * 3;
          const vi = vCap++;
          pos[vi * 3] = ringXYZ[src];
          pos[vi * 3 + 1] = ringXYZ[src + 1];
          pos[vi * 3 + 2] = ringXYZ[src + 2];
          nrm[vi * 3] = tM[0];
          nrm[vi * 3 + 1] = tM[1];
          nrm[vi * 3 + 2] = tM[2];
          uv[vi * 2] = 1;
          uv[vi * 2 + 1] = j / P;
          col[vi * 3] = cMr;
          col[vi * 3 + 1] = cMg;
          col[vi * 3 + 2] = cMb;
        }
        for (let j = 0; j < P; j++) {
          idx.push(endCenter, endRingBase + ((j + 1) % P), endRingBase + j);
        }
      }

      applyBuffers(this, {pos, nrm, uv, idx, col}, 'RibbonGeometry', {
        pointCount: N,
        sampleRings: M,
        closed,
        colorScheme,
        secondaryStructureInferred: ssInferred,
      });
    }
  }

  // Precompute 16 Marching-Tetrahedra edge-pair triangle cases once (zero per-tet array allocations!)
  // Each entry is a flat list of pairs `[a0, b0, a1, b1, a2, b2, ...]` (0, 6, or 12 ints).
  const TET_TRI_TABLE: number[][] = new Array(16);
  for (let mask = 0; mask < 16; mask++) {
    const posV: number[] = [];
    const negV: number[] = [];
    const perm: number[] = [];
    for (let i = 0; i < 4; i++) {
      if ((mask >> i) & 1) {
        posV.push(i);
        perm.push(i);
      }
    }
    if (posV.length === 0 || posV.length === 4) {
      TET_TRI_TABLE[mask] = [];
      continue;
    }
    for (let i = 0; i < 4; i++) {
      if (!((mask >> i) & 1)) {
        negV.push(i);
        perm.push(i);
      }
    }
    let inv = 0;
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        if (perm[i] > perm[j]) inv++;
      }
    }
    if (inv % 2 === 1) {
      if (negV.length >= 2) {
        const tmp = negV[0];
        negV[0] = negV[1];
        negV[1] = tmp;
      } else {
        const tmp = posV[1];
        posV[1] = posV[2];
        posV[2] = tmp;
      }
    }
    if (posV.length === 1) {
      TET_TRI_TABLE[mask] = [
        posV[0],
        negV[0],
        posV[0],
        negV[1],
        posV[0],
        negV[2],
      ];
    } else if (posV.length === 3) {
      TET_TRI_TABLE[mask] = [
        negV[0],
        posV[0],
        negV[0],
        posV[1],
        negV[0],
        posV[2],
      ];
    } else {
      TET_TRI_TABLE[mask] = [
        posV[0],
        negV[0],
        posV[0],
        negV[1],
        posV[1],
        negV[1],
        posV[0],
        negV[0],
        posV[1],
        negV[1],
        posV[1],
        negV[0],
      ];
    }
  }

  // --- 11. IsoSurfaceGeometry (Watertight Kuhn 6-Tetrahedra Marching Tetrahedra) ---
  class IsoSurfaceGeometry extends BufferGeometry {
    constructor(options: IsoSurfaceOptions = {}) {
      super();
      vOpt(
        'IsoSurfaceGeometry',
        options,
        'preset field grid isoLevel bounds resolution shellThickness colorField colormap unit range vertexColors scale',
        {
          preset:
            'gyroid schwarz-p schwarz-d pi-orbital sp3-hybrid dipole-potential',
          colormap: _e0,
        },
        this,
      );
      const preset: IsoSurfacePreset = options.preset ?? 'gyroid';
      const res = clampInt(options.resolution, 8, MAX_ISOSURFACE_RES, 15);
      const scale = clamp(num(options.scale, 1), 0.05, 50);

      const gridSpec =
        options.grid && typeof options.grid === 'object' ? options.grid : null;
      const bParsed = parseBounds3D(
        options.bounds ?? gridSpec?.bounds,
        1.2,
      );
      const x0 = bParsed.x0,
        x1 = bParsed.x1,
        y0 = bParsed.y0,
        y1 = bParsed.y1,
        z0 = bParsed.z0,
        z1 = bParsed.z1;

      const defaultIso =
        gridSpec || typeof options.field === 'function'
          ? 0
          : preset === 'pi-orbital'
            ? 0.14
            : preset === 'sp3-hybrid'
              ? 0.22
              : preset === 'dipole-potential'
                ? 0.45
                : 0;
      const iso = gridSpec
        ? clamp(num(options.isoLevel, defaultIso), -1e12, 1e12)
        : clamp(num(options.isoLevel, defaultIso), -100, 100);
      const rawShell = num(options.shellThickness, 0);
      const shell = rawShell > 1e-4 ? clamp(rawShell, 0.02, 10) : 0;

      const wxScale = (Math.PI * 2) / Math.max(0.2, Math.abs(x1 - x0));
      const wyScale = (Math.PI * 2) / Math.max(0.2, Math.abs(y1 - y0));
      const wzScale = (Math.PI * 2) / Math.max(0.2, Math.abs(z1 - z0));

      const evalField =
        typeof options.field === 'function'
          ? options.field
          : (x: number, y: number, z: number): number => {
              if (preset === 'pi-orbital') {
                const rA2 = (x - 0.52) * (x - 0.52) + y * y + z * z;
                const rB2 = (x + 0.52) * (x + 0.52) + y * y + z * z;
                const psi = z * (Math.exp(-1.85 * rA2) + Math.exp(-1.85 * rB2));
                return Math.abs(psi);
              }
              if (preset === 'sp3-hybrid') {
                const r2 = x * x + y * y + z * z;
                const r = Math.sqrt(r2);
                const u = (x + y + z) * 0.5773502691896258;
                const psi = (1 - 0.55 * r + 1.85 * u) * Math.exp(-1.45 * r2);
                return Math.abs(psi);
              }
              if (preset === 'dipole-potential') {
                const dPos = Math.sqrt(
                  x * x + (y - 0.52) * (y - 0.52) + z * z + 0.05,
                );
                const dNeg = Math.sqrt(
                  x * x + (y + 0.52) * (y + 0.52) + z * z + 0.05,
                );
                return Math.abs(1 / dPos - 1 / dNeg);
              }
              const wx = x * wxScale;
              const wy = y * wyScale;
              const wz = z * wzScale;
              if (preset === 'schwarz-p') {
                return -(Math.cos(wx) + Math.cos(wy) + Math.cos(wz));
              }
              if (preset === 'schwarz-d') {
                return (
                  Math.sin(wx) * Math.sin(wy) * Math.sin(wz) +
                  Math.sin(wx) * Math.cos(wy) * Math.cos(wz) +
                  Math.cos(wx) * Math.sin(wy) * Math.cos(wz) +
                  Math.cos(wx) * Math.cos(wy) * Math.sin(wz)
                );
              }
              return (
                Math.sin(wx) * Math.cos(wy) +
                Math.sin(wy) * Math.cos(wz) +
                Math.sin(wz) * Math.cos(wx)
              );
            };

      const KUHN_TETS = [
        0, 1, 3, 7, 0, 3, 2, 7, 0, 2, 6, 7, 0, 6, 4, 7, 0, 4, 5, 7, 0, 5, 1, 7,
      ];

      const marchRectGrid = (
        nxNodes: number,
        nyNodes: number,
        nzNodes: number,
        gx: number[],
        gy: number[],
        gz: number[],
        rawDiff: number[],
        signFlip: number,
      ): {uPos: number[]; tris: number[]} | null => {
        const strideZ = nxNodes * nyNodes;
        const G = strideZ * nzNodes;
        const gv = new Array<number>(G);
        let posCount = 0;
        for (let g = 0; g < G; g++) {
          const d = rawDiff[g];
          if (d !== d) {
            gv[g] = -1;
            continue;
          }
          let fVal = shell > 0 ? 0.5 * shell - Math.abs(d) : d * signFlip;
          if (Math.abs(fVal) < 1e-6) {
            fVal = fVal >= 0 ? 1e-6 : -1e-6;
          }
          gv[g] = fVal;
          if (fVal > 0) posCount++;
        }
        if (posCount === 0) return null;

        const d1 = nxNodes;
        const d2 = nxNodes + 1;
        const d3 = strideZ;
        const d4 = strideZ + 1;
        const d5 = strideZ + nxNodes;

        const edgeCache = new Array<number>(G * 7);
        const uPos: number[] = [];
        const tris: number[] = [];
        const cellV = [0, 0, 0, 0, 0, 0, 0, 0];

        for (let iz = 0; iz < nzNodes - 1; iz++) {
          for (let iy = 0; iy < nyNodes - 1; iy++) {
            const rowBase = iz * strideZ + iy * nxNodes;
            for (let ix = 0; ix < nxNodes - 1; ix++) {
              const v0 = rowBase + ix;
              const v1 = v0 + 1;
              const v2 = v0 + nxNodes;
              const v3 = v2 + 1;
              const v4 = v0 + strideZ;
              const v5 = v4 + 1;
              const v6 = v4 + nxNodes;
              const v7 = v6 + 1;
              const p0 = gv[v0] > 0;
              if (
                gv[v1] > 0 === p0 &&
                gv[v2] > 0 === p0 &&
                gv[v3] > 0 === p0 &&
                gv[v4] > 0 === p0 &&
                gv[v5] > 0 === p0 &&
                gv[v6] > 0 === p0 &&
                gv[v7] > 0 === p0
              ) {
                continue;
              }
              cellV[0] = v0;
              cellV[1] = v1;
              cellV[2] = v2;
              cellV[3] = v3;
              cellV[4] = v4;
              cellV[5] = v5;
              cellV[6] = v6;
              cellV[7] = v7;

              for (let tet = 0; tet < 24; tet += 4) {
                const g0 = cellV[KUHN_TETS[tet]];
                const g1 = cellV[KUHN_TETS[tet + 1]];
                const g2 = cellV[KUHN_TETS[tet + 2]];
                const g3 = cellV[KUHN_TETS[tet + 3]];
                const mask =
                  (gv[g0] > 0 ? 1 : 0) |
                  (gv[g1] > 0 ? 2 : 0) |
                  (gv[g2] > 0 ? 4 : 0) |
                  (gv[g3] > 0 ? 8 : 0);
                if (mask === 0 || mask === 15) continue;
                const tab = TET_TRI_TABLE[mask];
                for (let k = 0; k < tab.length; k += 2) {
                  const cA = tab[k];
                  const cB = tab[k + 1];
                  const a =
                    cA === 0 ? g0 : cA === 1 ? g1 : cA === 2 ? g2 : g3;
                  const b =
                    cB === 0 ? g0 : cB === 1 ? g1 : cB === 2 ? g2 : g3;
                  const lo = a < b ? a : b;
                  const hi = a < b ? b : a;
                  const diff = hi - lo;
                  const slot =
                    diff === 1
                      ? 0
                      : diff === d1
                        ? 1
                        : diff === d2
                          ? 2
                          : diff === d3
                            ? 3
                            : diff === d4
                              ? 4
                              : diff === d5
                                ? 5
                                : 6;
                  const key = lo * 7 + slot;
                  let idxV = edgeCache[key];
                  if (idxV === undefined) {
                    const fa = gv[lo];
                    const fb = gv[hi];
                    const denom = fa - fb;
                    let t = Math.abs(denom) > 1e-12 ? fa / denom : 0.5;
                    if (t < 0.05) t = 0.05;
                    else if (t > 0.95) t = 0.95;
                    idxV = uPos.length / 3;
                    uPos.push(
                      gx[lo] + (gx[hi] - gx[lo]) * t,
                      gy[lo] + (gy[hi] - gy[lo]) * t,
                      gz[lo] + (gz[hi] - gz[lo]) * t,
                    );
                    edgeCache[key] = idxV;
                  }
                  tris.push(idxV);
                }
              }
            }
          }
        }
        return tris.length > 0 ? {uPos, tris} : null;
      };

      const buildGridAndExtract = (gridRes: number) => {
        const N = gridRes + 1;
        const strideZ = N * N;
        const G = strideZ * N;
        const gx = new Array<number>(G);
        const gy = new Array<number>(G);
        const gz = new Array<number>(G);
        const rawDiff = new Array<number>(G);
        const hasCustomField = typeof options.field === 'function';

        for (let iz = 0; iz <= gridRes; iz++) {
          const uz = iz / gridRes;
          const z = z0 + (z1 - z0) * uz;
          const zScaled = z * scale;
          const wz = z * wzScale;
          const sinZ = Math.sin(wz);
          const cosZ = Math.cos(wz);
          for (let iy = 0; iy <= gridRes; iy++) {
            const uy = iy / gridRes;
            const y = y0 + (y1 - y0) * uy;
            const yScaled = y * scale;
            const wy = y * wyScale;
            const sinY = Math.sin(wy);
            const cosY = Math.cos(wy);
            const baseYZ = (iz * N + iy) * N;
            for (let ix = 0; ix <= gridRes; ix++) {
              const ux = ix / gridRes;
              const x = x0 + (x1 - x0) * ux;
              const g = baseYZ + ix;
              gx[g] = x * scale;
              gy[g] = yScaled;
              gz[g] = zScaled;
              if (
                ix === 0 ||
                ix === gridRes ||
                iy === 0 ||
                iy === gridRes ||
                iz === 0 ||
                iz === gridRes
              ) {
                rawDiff[g] = NaN;
              } else if (hasCustomField) {
                let val = -1;
                try {
                  val = evalField(x, y, z);
                } catch {
                  val = -1;
                }
                const d = Number(val) - iso;
                rawDiff[g] = Number.isFinite(d) ? d : NaN;
              } else if (preset === 'gyroid') {
                const wx = x * wxScale;
                rawDiff[g] =
                  Math.sin(wx) * cosY + sinY * cosZ + sinZ * Math.cos(wx) - iso;
              } else if (preset === 'schwarz-p') {
                rawDiff[g] = -(Math.cos(x * wxScale) + cosY + cosZ) - iso;
              } else if (preset === 'schwarz-d') {
                const wx = x * wxScale;
                const sinX = Math.sin(wx);
                const cosX = Math.cos(wx);
                rawDiff[g] =
                  sinX * sinY * sinZ +
                  sinX * cosY * cosZ +
                  cosX * sinY * cosZ +
                  cosX * cosY * sinZ -
                  iso;
              } else {
                const d = evalField(x, y, z) - iso;
                rawDiff[g] = Number.isFinite(d) ? d : NaN;
              }
            }
          }
        }

        return (
          marchRectGrid(N, N, N, gx, gy, gz, rawDiff, 1) ??
          (shell === 0 ? marchRectGrid(N, N, N, gx, gy, gz, rawDiff, -1) : null)
        );
      };

      let gridRejected = false;
      let nonFiniteCount = 0;
      let gridMin = Infinity;
      let gridMax = -Infinity;
      let gridDimsMeta: [number, number, number] | undefined;
      let extracted: {uPos: number[]; tris: number[]} | null = null;
      let gridSampleFn: ((x: number, y: number, z: number) => number) | null =
        null;

      if (gridSpec) {
        vOpt(
          'IsoSurfaceGeometry.grid',
          gridSpec,
          'dims values bounds unit range',
          undefined,
          this,
        );
        const rawDims = gridSpec.dims;
        const d0 = rawDims?.[0];
        const d1 = rawDims?.[1];
        const d2 = rawDims?.[2];
        if (
          !Array.isArray(rawDims) ||
          rawDims.length < 3 ||
          typeof d0 !== 'number' ||
          typeof d1 !== 'number' ||
          typeof d2 !== 'number' ||
          !Number.isInteger(d0) ||
          !Number.isInteger(d1) ||
          !Number.isInteger(d2) ||
          d0 < 2 ||
          d1 < 2 ||
          d2 < 2
        ) {
          gridRejected = true;
          pushDiag(
            this,
            'TL211',
            'IsoSurfaceGeometry.grid.dims',
            'IsoSurfaceGeometry grid.dims must be [nx, ny, nz] integers >= 2.',
          );
        } else {
          const origNx = d0;
          const origNy = d1;
          const origNz = d2;
          const maxTotalCells = MAX_GRID * MAX_GRID * MAX_GRID;
          if (origNx * origNy * origNz > maxTotalCells) {
            gridRejected = true;
            pushDiag(
              this,
              'TL211',
              'IsoSurfaceGeometry.grid.dims',
              `IsoSurfaceGeometry grid.dims [${origNx}, ${origNy}, ${origNz}] exceeds MAX_SCI_GRID^3 (${maxTotalCells}); rejecting oversized grid.`,
            );
          } else {
            let cx = origNx;
            let cy = origNy;
            let cz = origNz;
            if (
              cx > MAX_ISOSURFACE_RES ||
              cy > MAX_ISOSURFACE_RES ||
              cz > MAX_ISOSURFACE_RES
            ) {
              pushDiag(
                this,
                'TL211',
                'IsoSurfaceGeometry.grid.dims',
                `IsoSurfaceGeometry grid.dims [${cx}, ${cy}, ${cz}] exceeds MAX_SCI_ISOSURFACE_RES (${MAX_ISOSURFACE_RES}); downsampling to capped resolution.`,
              );
              cx = Math.min(cx, MAX_ISOSURFACE_RES);
              cy = Math.min(cy, MAX_ISOSURFACE_RES);
              cz = Math.min(cz, MAX_ISOSURFACE_RES);
            }
            const expectedLen = origNx * origNy * origNz;
            const vals = gridSpec.values;
            if (
              !vals ||
              typeof vals.length !== 'number' ||
              vals.length < expectedLen
            ) {
              gridRejected = true;
              pushDiag(
                this,
                'TL211',
                'IsoSurfaceGeometry.grid.values',
                `IsoSurfaceGeometry grid.values length (${vals?.length ?? 0}) is shorter than nx*ny*nz (${expectedLen}).`,
              );
            } else {
              let firstBad = -1;
              for (let i = 0; i < expectedLen; i++) {
                const v = Number(vals[i]);
                if (!Number.isFinite(v)) {
                  if (firstBad < 0) firstBad = i;
                  nonFiniteCount++;
                } else {
                  if (v < gridMin) gridMin = v;
                  if (v > gridMax) gridMax = v;
                }
              }
              if (nonFiniteCount > 0) {
                gridRejected = true;
                pushDiag(
                  this,
                  'TL211',
                  'IsoSurfaceGeometry.grid.values',
                  `IsoSurfaceGeometry grid.values contains ${nonFiniteCount} non-finite sample(s) (first at index ${firstBad}); rejecting corrupted grid to prevent NaN triangles.`,
                  'Replace NaN/Infinity samples with finite numbers before passing grid.values.',
                );
              } else {
                const sampleOrig = (u: number, v: number, w: number): number => {
                  const fx = clamp(u, 0, 1) * (origNx - 1);
                  const fy = clamp(v, 0, 1) * (origNy - 1);
                  const fz = clamp(w, 0, 1) * (origNz - 1);
                  const ix0 = Math.floor(fx);
                  const iy0 = Math.floor(fy);
                  const iz0 = Math.floor(fz);
                  const ix1 = Math.min(origNx - 1, ix0 + 1);
                  const iy1 = Math.min(origNy - 1, iy0 + 1);
                  const iz1 = Math.min(origNz - 1, iz0 + 1);
                  const tx = fx - ix0;
                  const ty = fy - iy0;
                  const tz = fz - iz0;
                  const at = (ix: number, iy: number, iz: number) =>
                    Number(vals[ix + origNx * (iy + origNy * iz)]);
                  const c00 = at(ix0, iy0, iz0) * (1 - tx) + at(ix1, iy0, iz0) * tx;
                  const c10 = at(ix0, iy1, iz0) * (1 - tx) + at(ix1, iy1, iz0) * tx;
                  const c01 = at(ix0, iy0, iz1) * (1 - tx) + at(ix1, iy0, iz1) * tx;
                  const c11 = at(ix0, iy1, iz1) * (1 - tx) + at(ix1, iy1, iz1) * tx;
                  const c0 = c00 * (1 - ty) + c10 * ty;
                  const c1 = c01 * (1 - ty) + c11 * ty;
                  return c0 * (1 - tz) + c1 * tz;
                };

                gridSampleFn = (x: number, y: number, z: number) =>
                  sampleOrig(
                    (x - x0) / Math.max(1e-6, x1 - x0),
                    (y - y0) / Math.max(1e-6, y1 - y0),
                    (z - z0) / Math.max(1e-6, z1 - z0),
                  );

                const extractAtDims = (rx: number, ry: number, rz: number) => {
                  const cappedVals = new Float64Array(rx * ry * rz);
                  let boundaryPos = false;
                  let boundaryNeg = false;
                  for (let iz = 0; iz < rz; iz++) {
                    const wz = iz / (rz - 1);
                    for (let iy = 0; iy < ry; iy++) {
                      const wy = iy / (ry - 1);
                      for (let ix = 0; ix < rx; ix++) {
                        const wx = ix / (rx - 1);
                        const v =
                          rx === origNx && ry === origNy && rz === origNz
                            ? Number(vals[ix + origNx * (iy + origNy * iz)])
                            : sampleOrig(wx, wy, wz);
                        cappedVals[ix + rx * (iy + ry * iz)] = v;
                        if (
                          ix === 0 ||
                          ix === rx - 1 ||
                          iy === 0 ||
                          iy === ry - 1 ||
                          iz === 0 ||
                          iz === rz - 1
                        ) {
                          const d = v - iso;
                          const fv = shell > 0 ? 0.5 * shell - Math.abs(d) : d;
                          if (fv > -1e-6) boundaryPos = true;
                          if (fv < 1e-6) boundaryNeg = true;
                        }
                      }
                    }
                  }
                  const buildFromCapped = (pad: boolean, signFlip: number) => {
                    const nx = pad ? rx + 2 : rx;
                    const ny = pad ? ry + 2 : ry;
                    const nz = pad ? rz + 2 : rz;
                    const G = nx * ny * nz;
                    const gx = new Array<number>(G);
                    const gy = new Array<number>(G);
                    const gz = new Array<number>(G);
                    const rawDiff = new Array<number>(G);
                    const dxPad = ((x1 - x0) / (rx - 1)) * 0.02;
                    const dyPad = ((y1 - y0) / (ry - 1)) * 0.02;
                    const dzPad = ((z1 - z0) / (rz - 1)) * 0.02;
                    for (let iz = 0; iz < nz; iz++) {
                      const z = pad
                        ? iz === 0
                          ? z0 - dzPad
                          : iz === nz - 1
                            ? z1 + dzPad
                            : z0 + ((z1 - z0) * (iz - 1)) / (rz - 1)
                        : z0 + ((z1 - z0) * iz) / (rz - 1);
                      const zS = z * scale;
                      for (let iy = 0; iy < ny; iy++) {
                        const y = pad
                          ? iy === 0
                            ? y0 - dyPad
                            : iy === ny - 1
                              ? y1 + dyPad
                              : y0 + ((y1 - y0) * (iy - 1)) / (ry - 1)
                          : y0 + ((y1 - y0) * iy) / (ry - 1);
                        const yS = y * scale;
                        const rowBase = (iz * ny + iy) * nx;
                        for (let ix = 0; ix < nx; ix++) {
                          const x = pad
                            ? ix === 0
                              ? x0 - dxPad
                              : ix === nx - 1
                                ? x1 + dxPad
                                : x0 + ((x1 - x0) * (ix - 1)) / (rx - 1)
                            : x0 + ((x1 - x0) * ix) / (rx - 1);
                          const g = rowBase + ix;
                          gx[g] = x * scale;
                          gy[g] = yS;
                          gz[g] = zS;
                          if (
                            pad &&
                            (ix === 0 ||
                              ix === nx - 1 ||
                              iy === 0 ||
                              iy === ny - 1 ||
                              iz === 0 ||
                              iz === nz - 1)
                          ) {
                            rawDiff[g] = NaN;
                          } else {
                            const sx = pad ? ix - 1 : ix;
                            const sy = pad ? iy - 1 : iy;
                            const sz = pad ? iz - 1 : iz;
                            rawDiff[g] =
                              cappedVals[sx + rx * (sy + ry * sz)] - iso;
                          }
                        }
                      }
                    }
                    return marchRectGrid(nx, ny, nz, gx, gy, gz, rawDiff, signFlip);
                  };
                  return (
                    buildFromCapped(boundaryPos, 1) ??
                    (shell === 0 ? buildFromCapped(boundaryNeg, -1) : null)
                  );
                };

                gridDimsMeta = [cx, cy, cz];
                extracted = extractAtDims(cx, cy, cz);
                if (
                  extracted &&
                  extracted.tris.length > 120000 &&
                  Math.max(cx, cy, cz) > 14
                ) {
                  const hx = Math.max(8, Math.ceil(cx / 2));
                  const hy = Math.max(8, Math.ceil(cy / 2));
                  const hz = Math.max(8, Math.ceil(cz / 2));
                  const down = extractAtDims(hx, hy, hz);
                  if (down) {
                    extracted = down;
                    gridDimsMeta = [hx, hy, hz];
                  }
                }
              }
            }
          }
        }
      } else {
        extracted = buildGridAndExtract(res);
        if (extracted && extracted.tris.length > 78000 && res > 14) {
          extracted = buildGridAndExtract(14);
        }
      }

      let raw: RawBufs;
      if (!extracted) {
        raw = buildSphere(0, 0, 0, 0.45 * scale, 16);
      } else {
        const {uPos, tris} = extracted;
        const uCount = uPos.length / 3;
        const nTris = tris.length / 3;
        const vN = new Array<number>(uCount * 3).fill(0);
        const triNrm = new Array<number>(tris.length);
        for (let t = 0; t < tris.length; t += 3) {
          const ia = tris[t],
            ib = tris[t + 1],
            ic = tris[t + 2];
          const ax = uPos[ia * 3],
            ay = uPos[ia * 3 + 1],
            az = uPos[ia * 3 + 2];
          const bx = uPos[ib * 3],
            by = uPos[ib * 3 + 1],
            bz = uPos[ib * 3 + 2];
          const cx = uPos[ic * 3],
            cy = uPos[ic * 3 + 1],
            cz = uPos[ic * 3 + 2];
          const fnx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
          const fny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
          const fnz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
          vN[ia * 3] += fnx;
          vN[ia * 3 + 1] += fny;
          vN[ia * 3 + 2] += fnz;
          vN[ib * 3] += fnx;
          vN[ib * 3 + 1] += fny;
          vN[ib * 3 + 2] += fnz;
          vN[ic * 3] += fnx;
          vN[ic * 3 + 1] += fny;
          vN[ic * 3 + 2] += fnz;
          const fl = Math.hypot(fnx, fny, fnz) || 1;
          triNrm[t] = fnx / fl;
          triNrm[t + 1] = fny / fl;
          triNrm[t + 2] = fnz / fl;
        }
        const invSpanX = 1 / Math.max(1e-4, (x1 - x0) * scale);
        const invSpanZ = 1 / Math.max(1e-4, (z1 - z0) * scale);
        const x0Scaled = x0 * scale;
        const z0Scaled = z0 * scale;
        const uv = new Array<number>(uCount * 2);
        for (let i = 0; i < uCount; i++) {
          const b = i * 3;
          const nl = Math.hypot(vN[b], vN[b + 1], vN[b + 2]) || 1;
          vN[b] /= nl;
          vN[b + 1] /= nl;
          vN[b + 2] /= nl;
          const uBase = i * 2;
          uv[uBase] = (uPos[b] - x0Scaled) * invSpanX;
          uv[uBase + 1] = (uPos[b + 2] - z0Scaled) * invSpanZ;
        }

        const pos = uPos;
        const nrm = vN;
        const idx = tris;
        let vOff = uCount;

        for (let t = 0; t < nTris * 3; t += 3) {
          const ia = idx[t],
            ib = idx[t + 1],
            ic = idx[t + 2];
          const fnx = triNrm[t],
            fny = triNrm[t + 1],
            fnz = triNrm[t + 2];
          const da =
            fnx * nrm[ia * 3] + fny * nrm[ia * 3 + 1] + fnz * nrm[ia * 3 + 2];
          const db =
            fnx * nrm[ib * 3] + fny * nrm[ib * 3 + 1] + fnz * nrm[ib * 3 + 2];
          const dc =
            fnx * nrm[ic * 3] + fny * nrm[ic * 3 + 1] + fnz * nrm[ic * 3 + 2];
          if (!(da > 0.25 && db > 0.25 && dc > 0.25)) {
            const ax = pos[ia * 3],
              ay = pos[ia * 3 + 1],
              az = pos[ia * 3 + 2];
            const bx = pos[ib * 3],
              by = pos[ib * 3 + 1],
              bz = pos[ib * 3 + 2];
            const cx = pos[ic * 3],
              cy = pos[ic * 3 + 1],
              cz = pos[ic * 3 + 2];
            pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
            nrm.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
            uv.push(
              (ax - x0Scaled) * invSpanX,
              (az - z0Scaled) * invSpanZ,
              (bx - x0Scaled) * invSpanX,
              (bz - z0Scaled) * invSpanZ,
              (cx - x0Scaled) * invSpanX,
              (cz - z0Scaled) * invSpanZ,
            );
            idx[t] = vOff;
            idx[t + 1] = vOff + 1;
            idx[t + 2] = vOff + 2;
            vOff += 3;
          }
        }
        raw = {pos, nrm, uv, idx};
      }

      const isPhasePreset =
        !gridSpec &&
        typeof options.field !== 'function' &&
        (preset === 'pi-orbital' ||
          preset === 'sp3-hybrid' ||
          preset === 'dipole-potential');
      const wantColors =
        options.vertexColors !== false &&
        (isPhasePreset ||
          options.vertexColors === true ||
          options.colormap !== undefined ||
          typeof options.colorField === 'function');
      const resolvedCmap =
        options.colormap ?? (isPhasePreset ? 'coolwarm' : 'viridis');
      const explicitRange = parseRange2(options.range ?? gridSpec?.range);
      const rangeMeta: [number, number] | undefined =
        explicitRange ??
        (Number.isFinite(gridMin) && Number.isFinite(gridMax)
          ? [gridMin, gridMax]
          : undefined);
      if (wantColors) {
        const invS = 1 / scale;
        const cField =
          typeof options.colorField === 'function'
            ? (px: number, py: number, pz: number) =>
                options.colorField!(px * invS, py * invS, pz * invS)
            : isPhasePreset
              ? preset === 'pi-orbital'
                ? (_px: number, _py: number, pz: number) => (pz >= 0 ? 1 : -1)
                : preset === 'sp3-hybrid'
                  ? (px: number, py: number, pz: number) => {
                      const x = px * invS,
                        y = py * invS,
                        z = pz * invS;
                      const r = Math.hypot(x, y, z);
                      const u = (x + y + z) * 0.5773502691896258;
                      return 1 - 0.55 * r + 1.85 * u >= 0 ? 1 : -1;
                    }
                  : (_px: number, py: number, _pz: number) => (py >= 0 ? 1 : -1)
              : gridSampleFn
                ? (px: number, py: number, pz: number) =>
                    gridSampleFn!(px * invS, py * invS, pz * invS)
                : (_px: number, py: number, _pz: number) => py;
        raw.col = buildPosColorArray(
          raw.pos,
          cField,
          resolvedCmap,
          explicitRange ??
            (isPhasePreset && !options.colorField
              ? [-1, 1]
              : typeof options.colorField === 'function'
                ? undefined
                : rangeMeta),
        );
      }

      const unitMeta = options.unit ?? gridSpec?.unit;
      applyBuffers(this, raw, 'IsoSurfaceGeometry', {
        preset: gridSpec ? 'grid' : preset,
        resolution: gridDimsMeta
          ? Math.max(gridDimsMeta[0], gridDimsMeta[1], gridDimsMeta[2])
          : res,
        isoLevel: iso,
        shellThickness: shell,
        bounds: [
          [x0, x1],
          [y0, y1],
          [z0, z1],
        ],
        ...(gridDimsMeta ? {gridDims: gridDimsMeta} : {}),
        ...(unitMeta ? {unit: unitMeta} : {}),
        ...(rangeMeta ? {range: rangeMeta} : {}),
        ...(wantColors || options.colormap ? {colormap: resolvedCmap} : {}),
        ...(gridRejected ? {gridRejected: true, nonFiniteCount} : {}),
      });
    }
  }

  // --- 12. StreamlineGeometry (RK4 Field Lines & Strange Attractors) ---
  class StreamlineGeometry extends BufferGeometry {
    constructor(options: StreamlineOptions = {}) {
      super();
      vOpt('StreamlineGeometry', options, 'preset field seeds seedCount steps maxSteps stepSize bounds radius radialSegments arrowsPerLine arrowScale colormap vertexColors scale', {preset: 'dipole helmholtz vortex lorenz rossler', colormap: _e0}, this);
      const preset: StreamlinePreset = options.preset ?? 'dipole';
      const s = clamp(num(options.scale, 1), 0.05, 50);
      const isAttractor =
        typeof options.field !== 'function' &&
        (preset === 'lorenz' || preset === 'rossler');
      const seedCount = clampInt(options.seedCount, 1, 64, isAttractor ? 4 : 8);
      const maxSteps = clampInt(
        options.steps ?? options.maxSteps,
        8,
        MAX_STREAMLINE_STEPS,
        isAttractor ? 96 : 56,
      );
      const stepSize = clamp(
        num(options.stepSize, isAttractor ? 0.032 : 0.042),
        0.004,
        0.5,
      );
      const bounds = clamp(num(options.bounds, 2.4), 0.25, 40);
      const rTube = clamp(num(options.radius, 0.022) * s, 0.002 * s, 0.35 * s);
      const P = clampInt(options.radialSegments, 6, 24, 8);
      const arrowsPerLine = clampInt(options.arrowsPerLine, 0, 8, 2);
      const arrowScale = clamp(num(options.arrowScale, 2.05), 1.25, 3.0);
      const cmap = options.colormap ?? 'viridis';
      const useVCol = options.vertexColors !== false;

      const evalField =
        typeof options.field === 'function'
          ? options.field
          : (x: number, y: number, z: number): Vec3 => {
              if (preset === 'lorenz') {
                const X = x * 22;
                const Y = z * 22;
                const Z = y * 22 + 25;
                const dX = 10 * (Y - X);
                const dY = X * (28 - Z) - Y;
                const dZ = X * Y - (8 / 3) * Z;
                return [dX / 22, dZ / 22, dY / 22];
              }
              if (preset === 'rossler') {
                const X = x * 10;
                const Y = z * 10;
                const Z = (y + 0.5) * 10;
                const dX = -Y - Z;
                const dY = X + 0.2 * Y;
                const dZ = 0.2 + Z * (X - 5.7);
                return [dX / 10, dZ / 10, dY / 10];
              }
              if (preset === 'vortex') {
                return [-z - 0.14 * x, 0.45, x - 0.14 * z];
              }
              if (preset === 'helmholtz') {
                // Two coaxial current rings at y = ±0.42 with radius R = 0.65
                const loopB = (ly: number): Vec3 => {
                  const dy = y - ly;
                  const rho = Math.hypot(x, z);
                  const R = 0.65;
                  const r2 = rho * rho + dy * dy + R * R + 0.08;
                  const r5 = Math.pow(r2, 2.5);
                  const br = 3 * R * R * dy * rho;
                  const rx = rho > 1e-6 ? x / rho : 0;
                  const rz = rho > 1e-6 ? z / rho : 0;
                  const by = R * R * (2 * R * R - rho * rho + 2 * dy * dy);
                  return [(br * rx) / r5, by / r5, (br * rz) / r5];
                };
                const b1 = loopB(-0.42);
                const b2 = loopB(0.42);
                return [b1[0] + b2[0], b1[1] + b2[1], b1[2] + b2[2]];
              }
              // 'dipole': magnetic dipole along +Y
              const r2 = x * x + y * y + z * z + 0.14;
              const r5 = Math.pow(r2, 2.5);
              return [
                (3 * x * y) / r5,
                (2 * y * y - x * x - z * z) / r5,
                (3 * z * y) / r5,
              ];
            };

      const seedList: Vec3[] = [];
      if (Array.isArray(options.seeds) && options.seeds.length > 0) {
        const lim = Math.min(options.seeds.length, 64);
        for (let i = 0; i < lim; i++) {
          const sd = options.seeds[i];
          if (!sd) continue;
          const sx = Array.isArray(sd)
            ? num(sd[0], NaN)
            : num((sd as {x: number}).x, NaN);
          const sy = Array.isArray(sd)
            ? num(sd[1], NaN)
            : num((sd as {y: number}).y, NaN);
          const sz = Array.isArray(sd)
            ? num(sd[2], NaN)
            : num((sd as {z: number}).z, NaN);
          if (
            Number.isFinite(sx) &&
            Number.isFinite(sy) &&
            Number.isFinite(sz)
          ) {
            seedList.push([sx, sy, sz]);
          }
        }
      }
      if (seedList.length === 0) {
        for (let i = 0; i < seedCount; i++) {
          const ang = (i * TAU) / seedCount;
          if (preset === 'lorenz') {
            seedList.push([
              0.12 + 0.09 * Math.cos(ang),
              -0.25 + 0.08 * i,
              0.15 + 0.09 * Math.sin(ang),
            ]);
          } else if (preset === 'rossler') {
            seedList.push([
              0.32 + 0.12 * Math.cos(ang),
              -0.42 + 0.05 * i,
              0.25 + 0.12 * Math.sin(ang),
            ]);
          } else if (preset === 'helmholtz') {
            const rad = 0.16 + 0.34 * ((i % 3) / 2);
            seedList.push([rad * Math.cos(ang), -0.82, rad * Math.sin(ang)]);
          } else if (preset === 'vortex') {
            seedList.push([0.75 * Math.cos(ang), -0.78, 0.75 * Math.sin(ang)]);
          } else {
            // 'dipole': start around the north polar cone and trace to south pole
            seedList.push([0.28 * Math.cos(ang), 0.36, 0.28 * Math.sin(ang)]);
          }
        }
      }

      const sampleDir = (
        px: number,
        py: number,
        pz: number,
      ): {dir: Vec3; mag: number} | null => {
        let fv: readonly [number, number, number] = [0, 0, 0];
        try {
          fv = evalField(px, py, pz);
        } catch {
          return null;
        }
        const vx = num(fv?.[0], NaN);
        const vy = num(fv?.[1], NaN);
        const vz = num(fv?.[2], NaN);
        const mag = Math.hypot(vx, vy, vz);
        if (!Number.isFinite(mag) || mag < 1e-6) return null;
        return {dir: [vx / mag, vy / mag, vz / mag], mag};
      };

      const lines: Array<{pts: Vec3[]; speeds: number[]}> = [];
      let minSpd = Infinity;
      let maxSpd = -Infinity;

      for (const seed of seedList) {
        const pts: Vec3[] = [];
        const speeds: number[] = [];
        let cur: Vec3 = [seed[0], seed[1], seed[2]];
        const s0 = sampleDir(cur[0], cur[1], cur[2]);
        if (!s0) continue;
        pts.push([cur[0] * s, cur[1] * s, cur[2] * s]);
        speeds.push(s0.mag);
        if (s0.mag < minSpd) minSpd = s0.mag;
        if (s0.mag > maxSpd) maxSpd = s0.mag;

        let prevDir = s0.dir;
        for (let step = 0; step < maxSteps; step++) {
          const k1 = sampleDir(cur[0], cur[1], cur[2]);
          if (!k1) break;
          const k2 = sampleDir(
            cur[0] + 0.5 * stepSize * k1.dir[0],
            cur[1] + 0.5 * stepSize * k1.dir[1],
            cur[2] + 0.5 * stepSize * k1.dir[2],
          );
          if (!k2) break;
          const k3 = sampleDir(
            cur[0] + 0.5 * stepSize * k2.dir[0],
            cur[1] + 0.5 * stepSize * k2.dir[1],
            cur[2] + 0.5 * stepSize * k2.dir[2],
          );
          if (!k3) break;
          const k4 = sampleDir(
            cur[0] + stepSize * k3.dir[0],
            cur[1] + stepSize * k3.dir[1],
            cur[2] + stepSize * k3.dir[2],
          );
          if (!k4) break;

          let dx = (k1.dir[0] + 2 * k2.dir[0] + 2 * k3.dir[0] + k4.dir[0]) / 6;
          let dy = (k1.dir[1] + 2 * k2.dir[1] + 2 * k3.dir[1] + k4.dir[1]) / 6;
          let dz = (k1.dir[2] + 2 * k2.dir[2] + 2 * k3.dir[2] + k4.dir[2]) / 6;
          const dl = Math.hypot(dx, dy, dz);
          if (dl < 1e-4) break;
          dx /= dl;
          dy /= dl;
          dz /= dl;
          // Stop before sharp hairpin reversals that would fold the swept tube
          if (dx * prevDir[0] + dy * prevDir[1] + dz * prevDir[2] < 0.15) {
            break;
          }
          const nx = cur[0] + stepSize * dx;
          const ny = cur[1] + stepSize * dy;
          const nz = cur[2] + stepSize * dz;
          if (
            Math.abs(nx) > bounds ||
            Math.abs(ny) > bounds ||
            Math.abs(nz) > bounds
          ) {
            break;
          }
          cur = [nx, ny, nz];
          prevDir = [dx, dy, dz];
          const sNext = sampleDir(nx, ny, nz);
          const spd = sNext ? sNext.mag : k4.mag;
          pts.push([nx * s, ny * s, nz * s]);
          speeds.push(spd);
          if (spd < minSpd) minSpd = spd;
          if (spd > maxSpd) maxSpd = spd;
        }
        if (pts.length >= 2) {
          lines.push({pts, speeds});
        }
      }

      if (lines.length === 0) {
        lines.push({
          pts: [
            [0, -0.4 * s, 0],
            [0, 0, 0],
            [0, 0.4 * s, 0],
          ],
          speeds: [1, 1, 1],
        });
        minSpd = 0;
        maxSpd = 1;
      }

      const spdSpan = maxSpd - minSpd;
      const colorForSpeed = (spd: number): Vec3 => {
        const t =
          Math.abs(spdSpan) > 1e-12
            ? clamp((spd - minSpd) / spdSpan, 0, 1)
            : 0.5;
        return sampleColormap(cmap, t);
      };

      const cosTab: number[] = new Array(P);
      const sinTab: number[] = new Array(P);
      for (let j = 0; j < P; j++) {
        const a = (j * TAU) / P;
        cosTab[j] = Math.cos(a);
        sinTab[j] = Math.sin(a);
      }

      const parts: RawBufs[] = [];
      for (const line of lines) {
        const pts = line.pts;
        const speeds = line.speeds;
        const m = pts.length;
        const tangs: Vec3[] = new Array(m);
        for (let i = 0; i < m; i++) {
          let tx: number, ty: number, tz: number;
          if (i === 0) {
            tx = pts[1][0] - pts[0][0];
            ty = pts[1][1] - pts[0][1];
            tz = pts[1][2] - pts[0][2];
          } else if (i === m - 1) {
            tx = pts[m - 1][0] - pts[m - 2][0];
            ty = pts[m - 1][1] - pts[m - 2][1];
            tz = pts[m - 1][2] - pts[m - 2][2];
          } else {
            tx = pts[i + 1][0] - pts[i - 1][0];
            ty = pts[i + 1][1] - pts[i - 1][1];
            tz = pts[i + 1][2] - pts[i - 1][2];
          }
          const tl = Math.hypot(tx, ty, tz) || 1;
          tangs[i] = [tx / tl, ty / tl, tz / tl];
        }

        const frameN: Vec3[] = new Array(m);
        const frameB: Vec3[] = new Array(m);
        const t0 = tangs[0];
        const ref: Vec3 = Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        let nx0 = ref[1] * t0[2] - ref[2] * t0[1];
        let ny0 = ref[2] * t0[0] - ref[0] * t0[2];
        let nz0 = ref[0] * t0[1] - ref[1] * t0[0];
        const nl0 = Math.hypot(nx0, ny0, nz0) || 1;
        nx0 /= nl0;
        ny0 /= nl0;
        nz0 /= nl0;
        frameN[0] = [nx0, ny0, nz0];
        frameB[0] = [
          t0[1] * nz0 - t0[2] * ny0,
          t0[2] * nx0 - t0[0] * nz0,
          t0[0] * ny0 - t0[1] * nx0,
        ];

        for (let i = 1; i < m; i++) {
          const tp = tangs[i - 1];
          const tc = tangs[i];
          const np = frameN[i - 1];
          let ax = tp[1] * tc[2] - tp[2] * tc[1];
          let ay = tp[2] * tc[0] - tp[0] * tc[2];
          let az = tp[0] * tc[1] - tp[1] * tc[0];
          const sinA = Math.hypot(ax, ay, az);
          const cosA = clamp(
            tp[0] * tc[0] + tp[1] * tc[1] + tp[2] * tc[2],
            -1,
            1,
          );
          let cnx = np[0],
            cny = np[1],
            cnz = np[2];
          if (sinA > 1e-7) {
            ax /= sinA;
            ay /= sinA;
            az /= sinA;
            const dot = ax * cnx + ay * cny + az * cnz;
            const crx = ay * cnz - az * cny;
            const cry = az * cnx - ax * cnz;
            const crz = ax * cny - ay * cnx;
            cnx = cnx * cosA + crx * sinA + ax * dot * (1 - cosA);
            cny = cny * cosA + cry * sinA + ay * dot * (1 - cosA);
            cnz = cnz * cosA + crz * sinA + az * dot * (1 - cosA);
          }
          const d = cnx * tc[0] + cny * tc[1] + cnz * tc[2];
          cnx -= d * tc[0];
          cny -= d * tc[1];
          cnz -= d * tc[2];
          const cl = Math.hypot(cnx, cny, cnz) || 1;
          cnx /= cl;
          cny /= cl;
          cnz /= cl;
          frameN[i] = [cnx, cny, cnz];
          frameB[i] = [
            tc[1] * cnz - tc[2] * cny,
            tc[2] * cnx - tc[0] * cnz,
            tc[0] * cny - tc[1] * cnx,
          ];
        }

        const rad: number[] = new Array(m).fill(rTube);
        const isCrease: number[] = new Array(m).fill(0);
        if (arrowsPerLine > 0 && m >= 8) {
          let lastK = -10;
          for (let a = 0; a < arrowsPerLine; a++) {
            const kBase = clamp(
              Math.round(((a + 0.5) / arrowsPerLine) * (m - 3)),
              2,
              m - 4,
            );
            if (kBase - lastK >= 4) {
              rad[kBase] = rTube * arrowScale;
              rad[kBase + 1] = rTube * (1 + 0.45 * (arrowScale - 1));
              isCrease[kBase - 1] = 1;
              isCrease[kBase] = 1;
              isCrease[kBase + 2] = 1;
              lastK = kBase;
            }
          }
        }

        // Prevent inner-bend ring folding on tight curvature
        for (let i = 0; i < m - 1; i++) {
          const dx = pts[i + 1][0] - pts[i][0];
          const dy = pts[i + 1][1] - pts[i][1];
          const dz = pts[i + 1][2] - pts[i][2];
          const ds = Math.hypot(dx, dy, dz);
          if (ds <= 1e-8) continue;
          const tx = dx / ds,
            ty = dy / ds,
            tz = dz / ds;
          const dNx = frameN[i + 1][0] - frameN[i][0];
          const dNy = frameN[i + 1][1] - frameN[i][1];
          const dNz = frameN[i + 1][2] - frameN[i][2];
          const dBx = frameB[i + 1][0] - frameB[i][0];
          const dBy = frameB[i + 1][1] - frameB[i][1];
          const dBz = frameB[i + 1][2] - frameB[i][2];
          const kTurn = Math.hypot(
            dNx * tx + dNy * ty + dNz * tz,
            dBx * tx + dBy * ty + dBz * tz,
          );
          if (kTurn > 1e-6) {
            const maxR = (0.58 * ds) / kTurn;
            if (rad[i] > maxR) rad[i] = Math.max(rTube * 0.25, maxR);
            if (rad[i + 1] > maxR) rad[i + 1] = Math.max(rTube * 0.25, maxR);
          }
        }

        const ringXYZ: number[] = new Array(m * P * 3);
        const ringCol: Vec3[] = new Array(m);
        for (let i = 0; i < m; i++) {
          ringCol[i] = colorForSpeed(speeds[i]);
          const c = pts[i];
          const N = frameN[i];
          const B = frameB[i];
          const rCur = rad[i];
          for (let j = 0; j < P; j++) {
            const ct = cosTab[j];
            const st = sinTab[j];
            const rx = ct * N[0] + st * B[0];
            const ry = ct * N[1] + st * B[1];
            const rz = ct * N[2] + st * B[2];
            const base = (i * P + j) * 3;
            ringXYZ[base] = c[0] + rCur * rx;
            ringXYZ[base + 1] = c[1] + rCur * ry;
            ringXYZ[base + 2] = c[2] + rCur * rz;
          }
        }

        const stripRow0: number[] = new Array(m - 1);
        const stripRow1: number[] = new Array(m - 1);
        const rowSpatialI: number[] = [0];
        let curRow = 0;
        for (let i = 0; i < m - 1; i++) {
          stripRow0[i] = curRow;
          curRow++;
          rowSpatialI.push(i + 1);
          stripRow1[i] = curRow;
          if (i + 1 < m - 1 && isCrease[i + 1]) {
            curRow++;
            rowSpatialI.push(i + 1);
          }
        }
        const sideRows = rowSpatialI.length;
        const sideNrm: number[] = new Array(sideRows * P * 3).fill(0);

        const addStripTriNrm = (
          iA: number,
          rA: number,
          jA: number,
          iB: number,
          rB: number,
          jB: number,
          iC: number,
          rC: number,
          jC: number,
        ) => {
          const pA = (iA * P + jA) * 3;
          const pB = (iB * P + jB) * 3;
          const pC = (iC * P + jC) * 3;
          const abx = ringXYZ[pB] - ringXYZ[pA];
          const aby = ringXYZ[pB + 1] - ringXYZ[pA + 1];
          const abz = ringXYZ[pB + 2] - ringXYZ[pA + 2];
          const acx = ringXYZ[pC] - ringXYZ[pA];
          const acy = ringXYZ[pC + 1] - ringXYZ[pA + 1];
          const acz = ringXYZ[pC + 2] - ringXYZ[pA + 2];
          const fnx = aby * acz - abz * acy;
          const fny = abz * acx - abx * acz;
          const fnz = abx * acy - aby * acx;
          const dA = (rA * P + jA) * 3;
          const dB = (rB * P + jB) * 3;
          const dC = (rC * P + jC) * 3;
          sideNrm[dA] += fnx;
          sideNrm[dA + 1] += fny;
          sideNrm[dA + 2] += fnz;
          sideNrm[dB] += fnx;
          sideNrm[dB + 1] += fny;
          sideNrm[dB + 2] += fnz;
          sideNrm[dC] += fnx;
          sideNrm[dC + 1] += fny;
          sideNrm[dC + 2] += fnz;
        };

        for (let i = 0; i < m - 1; i++) {
          const r0 = stripRow0[i];
          const r1 = stripRow1[i];
          for (let j = 0; j < P; j++) {
            const j1 = (j + 1) % P;
            addStripTriNrm(i, r0, j, i, r0, j1, i + 1, r1, j1);
            addStripTriNrm(i, r0, j, i + 1, r1, j1, i + 1, r1, j);
          }
        }
        for (let k = 0; k < sideNrm.length; k += 3) {
          const nl =
            Math.hypot(sideNrm[k], sideNrm[k + 1], sideNrm[k + 2]) || 1;
          sideNrm[k] /= nl;
          sideNrm[k + 1] /= nl;
          sideNrm[k + 2] /= nl;
        }

        const pos: number[] = [];
        const nrm: number[] = [];
        const uv: number[] = [];
        const col: number[] = [];
        const idx: number[] = [];

        for (let r = 0; r < sideRows; r++) {
          const i = rowSpatialI[r];
          const u = i / (m - 1);
          const [cr, cg, cb] = ringCol[i];
          for (let j = 0; j < P; j++) {
            const base = (i * P + j) * 3;
            const nBase = (r * P + j) * 3;
            pos.push(ringXYZ[base], ringXYZ[base + 1], ringXYZ[base + 2]);
            nrm.push(sideNrm[nBase], sideNrm[nBase + 1], sideNrm[nBase + 2]);
            uv.push(j / P, u);
            col.push(cr, cg, cb);
          }
        }

        for (let i = 0; i < m - 1; i++) {
          const r0 = stripRow0[i] * P;
          const r1 = stripRow1[i] * P;
          for (let j = 0; j < P; j++) {
            const j1 = (j + 1) % P;
            idx.push(r0 + j, r0 + j1, r1 + j1, r0 + j, r1 + j1, r1 + j);
          }
        }

        // Start cap at i = 0 (normal = -T_0)
        let vOff = sideRows * P;
        const ts = tangs[0];
        const [c0r, c0g, c0b] = colorForSpeed(speeds[0]);
        pos.push(pts[0][0], pts[0][1], pts[0][2]);
        nrm.push(-ts[0], -ts[1], -ts[2]);
        uv.push(0.5, 0.5);
        col.push(c0r, c0g, c0b);
        const cStart = vOff++;
        const sRing = vOff;
        for (let j = 0; j < P; j++) {
          pos.push(ringXYZ[j * 3], ringXYZ[j * 3 + 1], ringXYZ[j * 3 + 2]);
          nrm.push(-ts[0], -ts[1], -ts[2]);
          uv.push(0.5 + 0.5 * cosTab[j], 0.5 + 0.5 * sinTab[j]);
          col.push(c0r, c0g, c0b);
        }
        vOff += P;
        for (let j = 0; j < P; j++) {
          idx.push(cStart, sRing + ((j + 1) % P), sRing + j);
        }

        // End cap at i = m - 1 (normal = +T_{m-1})
        const te = tangs[m - 1];
        const [cMr, cMg, cMb] = colorForSpeed(speeds[m - 1]);
        pos.push(pts[m - 1][0], pts[m - 1][1], pts[m - 1][2]);
        nrm.push(te[0], te[1], te[2]);
        uv.push(0.5, 0.5);
        col.push(cMr, cMg, cMb);
        const cEnd = vOff++;
        const eRing = vOff;
        const lastBase = (m - 1) * P;
        for (let j = 0; j < P; j++) {
          const k = (lastBase + j) * 3;
          pos.push(ringXYZ[k], ringXYZ[k + 1], ringXYZ[k + 2]);
          nrm.push(te[0], te[1], te[2]);
          uv.push(0.5 + 0.5 * cosTab[j], 0.5 + 0.5 * sinTab[j]);
          col.push(cMr, cMg, cMb);
        }
        for (let j = 0; j < P; j++) {
          idx.push(cEnd, eRing + j, eRing + ((j + 1) % P));
        }

        parts.push({pos, nrm, uv, idx, col});
      }

      applyBuffers(this, mergeRaw(parts, useVCol), 'StreamlineGeometry', {
        preset,
        lineCount: lines.length,
        arrowsPerLine,
      });
    }
  }

  function toVec3Safe(
    v:
      | readonly [number, number, number]
      | {x: number; y: number; z: number}
      | undefined,
    fallback: Vec3,
  ): Vec3 {
    if (!v) return [fallback[0], fallback[1], fallback[2]];
    if (Array.isArray(v)) {
      return [
        clamp(num(v[0], fallback[0]), -500, 500),
        clamp(num(v[1], fallback[1]), -500, 500),
        clamp(num(v[2], fallback[2]), -500, 500),
      ];
    }
    const obj = v as {x?: number; y?: number; z?: number};
    return [
      clamp(num(obj.x, fallback[0]), -500, 500),
      clamp(num(obj.y, fallback[1]), -500, 500),
      clamp(num(obj.z, fallback[2]), -500, 500),
    ];
  }

  function buildCapsuleBetween(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    radius: number,
    segs: number,
  ): RawBufs {
    const dx = bx - ax,
      dy = by - ay,
      dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len <= 1e-6 || radius <= 1e-6)
      return {pos: [], nrm: [], uv: [], idx: []};
    const hL = len * 0.5;
    const rCap = Math.min(radius, hL * 0.85);
    const yStraight = hL - rCap;
    const capSteps = 4;
    const prof: Pt2[] = [[0, -hL]];
    for (let i = 1; i <= capSteps; i++) {
      const a = (i * Math.PI * 0.5) / capSteps;
      prof.push([radius * Math.sin(a), -yStraight - rCap * Math.cos(a)]);
    }
    if (yStraight > 1e-5) {
      prof.push([radius, yStraight]);
    }
    for (let i = 1; i < capSteps; i++) {
      const a = (i * Math.PI * 0.5) / capSteps;
      prof.push([radius * Math.cos(a), yStraight + rCap * Math.sin(a)]);
    }
    prof.push([0, hL]);
    return xformRaw(
      revolveClosedProfile(prof, segs),
      (ax + bx) * 0.5,
      (ay + by) * 0.5,
      (az + bz) * 0.5,
      basisFromY(dx, dy, dz),
    );
  }

  // --- 13. DashedLineGeometry (AR-Safe 3D Dashed Rods / Capsules for H-Bonds & Optical Rays) ---
  class DashedLineGeometry extends BufferGeometry {
    constructor(options: DashedLineOptions = {}) {
      super();
      vOpt('DashedLineGeometry', options, 'points segments dashLength dashSize gapLength gapSize radius radialSegments capStyle color vertexColors', {capStyle: 'flat capsule'}, this);
      const dashLen = clamp(
        num(options.dashLength ?? options.dashSize, 0.08),
        0.004,
        10,
      );
      const gapLen = clamp(
        num(options.gapLength ?? options.gapSize, 0.05),
        0.002,
        10,
      );
      const radius = clamp(num(options.radius, 0.014), 0.001, 1.0);
      const segs = clampInt(options.radialSegments, 6, 32, 10);
      const capStyle = options.capStyle === 'flat' ? 'flat' : 'capsule';
      const useVCol =
        options.vertexColors === true || options.color !== undefined;
      const colRgb = hexToRgb(
        typeof options.color === 'number' && Number.isFinite(options.color)
          ? options.color
          : 0x94a3b8,
      );

      const segList: Array<[Vec3, Vec3]> = [];
      if (Array.isArray(options.segments) && options.segments.length > 0) {
        const capped = options.segments.slice(0, MAX_GLYPHS);
        for (const pair of capped) {
          if (!Array.isArray(pair) || pair.length < 2) continue;
          const a = toVec3Safe(pair[0], [0, 0, 0]);
          const b = toVec3Safe(pair[1], [0, 0, 0]);
          if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 1e-4) {
            segList.push([a, b]);
          }
        }
      }
      if (Array.isArray(options.points) && options.points.length >= 2) {
        const cappedPts = options.points.slice(0, MAX_GLYPHS);
        for (let i = 0; i < cappedPts.length - 1; i++) {
          const a = toVec3Safe(cappedPts[i], [0, 0, 0]);
          const b = toVec3Safe(cappedPts[i + 1], [0, 0, 0]);
          if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 1e-4) {
            segList.push([a, b]);
          }
        }
      }
      if (segList.length === 0) {
        segList.push([
          [-0.5, 0, 0],
          [0.5, 0, 0],
        ]);
      }

      const parts: RawBufs[] = [];
      let dashCount = 0;
      const buildDash =
        capStyle === 'flat' ? buildCylBetween : buildCapsuleBetween;

      for (const [a, b] of segList) {
        if (dashCount >= MAX_GLYPHS) break;
        const dx = b[0] - a[0],
          dy = b[1] - a[1],
          dz = b[2] - a[2];
        const totalLen = Math.hypot(dx, dy, dz);
        if (totalLen <= 1e-4) continue;
        const ux = dx / totalLen,
          uy = dy / totalLen,
          uz = dz / totalLen;

        let s = 0;
        let segDashes = 0;
        while (s < totalLen - 1e-4 && dashCount < MAX_GLYPHS) {
          const sEnd = Math.min(totalLen, s + dashLen);
          const dSpan = sEnd - s;
          if (
            dSpan > Math.min(1e-3, totalLen * 0.2) &&
            (segDashes === 0 || dSpan >= dashLen * 0.25)
          ) {
            const raw = buildDash(
              a[0] + ux * s,
              a[1] + uy * s,
              a[2] + uz * s,
              a[0] + ux * sEnd,
              a[1] + uy * sEnd,
              a[2] + uz * sEnd,
              radius,
              segs,
            );
            if (useVCol) paintRaw(raw, colRgb);
            parts.push(raw);
            dashCount++;
            segDashes++;
          }
          s += dashLen + gapLen;
        }
      }

      if (parts.length === 0) {
        const fb = buildDash(-0.2, 0, 0, 0.2, 0, 0, radius, segs);
        if (useVCol) paintRaw(fb, colRgb);
        parts.push(fb);
        dashCount = 1;
      }

      applyBuffers(this, mergeRaw(parts, useVCol), 'DashedLineGeometry', {
        dashCount,
        dashLength: dashLen,
        gapLength: gapLen,
        capStyle,
      });
    }
  }

  // --- 14. AngleArcGeometry (Watertight 3D Bond-Angle & Optical-Incidence Arc / Right-Angle Elbow) ---
  class AngleArcGeometry extends BufferGeometry {
    constructor(options: AngleArcOptions = {}) {
      super();
      vOpt('AngleArcGeometry', options, 'vertex center armA armB from to vectorsAsPositions radius tubeRadius segments radialSegments arrowEnds rightAngleSquare color vertexColors', undefined, this);
      const vertex = toVec3Safe(options.vertex ?? options.center, [0, 0, 0]);
      const rawA = options.armA ?? options.from;
      const rawB = options.armB ?? options.to;
      const treatAsPos =
        options.vectorsAsPositions === true ||
        (options.armA === undefined && options.from !== undefined) ||
        (options.armB === undefined && options.to !== undefined);

      let aVec = toVec3Safe(rawA, [1, 0, 0]);
      let bVec = toVec3Safe(rawB, [-0.25, 0.968, 0]);
      if (treatAsPos) {
        aVec = [aVec[0] - vertex[0], aVec[1] - vertex[1], aVec[2] - vertex[2]];
        bVec = [bVec[0] - vertex[0], bVec[1] - vertex[1], bVec[2] - vertex[2]];
      }

      let aLen = Math.hypot(aVec[0], aVec[1], aVec[2]);
      if (aLen < 1e-5) {
        aVec = [1, 0, 0];
        aLen = 1;
      }
      const uAx = aVec[0] / aLen,
        uAy = aVec[1] / aLen,
        uAz = aVec[2] / aLen;

      let bLen = Math.hypot(bVec[0], bVec[1], bVec[2]);
      if (bLen < 1e-5) {
        bVec = [-0.25, 0.968, 0];
        bLen = Math.hypot(bVec[0], bVec[1], bVec[2]);
      }
      let uBx = bVec[0] / bLen,
        uBy = bVec[1] / bLen,
        uBz = bVec[2] / bLen;

      let dotAB = clamp(uAx * uBx + uAy * uBy + uAz * uBz, -1, 1);
      let theta = Math.acos(dotAB);

      // Construct orthogonal in-plane unit vector v perpendicular to uA
      let vx = uBx - dotAB * uAx;
      let vy = uBy - dotAB * uAy;
      let vz = uBz - dotAB * uAz;
      let vLen = Math.hypot(vx, vy, vz);
      if (vLen < 1e-5) {
        // Collinear arms (0° or 180°): choose a deterministic perpendicular axis
        const ref: Vec3 = Math.abs(uAy) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        vx = ref[1] * uAz - ref[2] * uAy;
        vy = ref[2] * uAx - ref[0] * uAz;
        vz = ref[0] * uAy - ref[1] * uAx;
        vLen = Math.hypot(vx, vy, vz) || 1;
        if (theta < 0.08) theta = 0.25;
      }
      vx /= vLen;
      vy /= vLen;
      vz /= vLen;
      uBx = Math.cos(theta) * uAx + Math.sin(theta) * vx;
      uBy = Math.cos(theta) * uAy + Math.sin(theta) * vy;
      uBz = Math.cos(theta) * uAz + Math.sin(theta) * vz;
      dotAB = Math.cos(theta);

      const R = clamp(num(options.radius, 0.35), 0.03, 25);
      const rTube = clamp(num(options.tubeRadius, R * 0.048), 0.001, R * 0.28);
      const arcSegs = clampInt(options.segments, 8, 96, 28);
      const P = clampInt(options.radialSegments, 6, 32, 12);
      const arrowEnds = options.arrowEnds === true;
      const isRightAngle =
        options.rightAngleSquare === true ||
        (options.rightAngleSquare !== false &&
          Math.abs(theta - Math.PI * 0.5) <= 0.035);

      const spine: Vec3[] = [];
      if (isRightAngle && theta > 0.35 && theta < 2.8) {
        // Classic perpendicular square elbow from V + R*uA -> V + R*(uA + uB) -> V + R*uB with smooth corner fillet
        const legSteps = 8;
        const cornerSteps = 6;
        const fFrac = clamp((rTube * 1.5) / R, 0.25, 0.45);
        for (let i = 0; i <= legSteps; i++) {
          const u = (i / legSteps) * (1 - fFrac);
          spine.push([
            vertex[0] + R * (uAx + u * uBx),
            vertex[1] + R * (uAy + u * uBy),
            vertex[2] + R * (uAz + u * uBz),
          ]);
        }
        for (let i = 1; i < cornerSteps; i++) {
          const a = (i * Math.PI * 0.5) / cornerSteps;
          const cA = 1 - fFrac + fFrac * Math.cos(a);
          const cB = 1 - fFrac + fFrac * Math.sin(a);
          spine.push([
            vertex[0] + R * (cA * uAx + cB * uBx),
            vertex[1] + R * (cA * uAy + cB * uBy),
            vertex[2] + R * (cA * uAz + cB * uBz),
          ]);
        }
        for (let i = 0; i <= legSteps; i++) {
          const u = (1 - fFrac) * (1 - i / legSteps);
          spine.push([
            vertex[0] + R * (u * uAx + uBx),
            vertex[1] + R * (u * uAy + uBy),
            vertex[2] + R * (u * uAz + uBz),
          ]);
        }
      } else {
        for (let i = 0; i <= arcSegs; i++) {
          const a = (i / arcSegs) * theta;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          spine.push([
            vertex[0] + R * (ca * uAx + sa * vx),
            vertex[1] + R * (ca * uAy + sa * vy),
            vertex[2] + R * (ca * uAz + sa * vz),
          ]);
        }
      }

      let raw: RawBufs;
      if (!arrowEnds || spine.length < 10) {
        raw = sweepTube(spine, rTube, P, false);
      } else {
        // Sweep arc with conical flared arrowheads at both ends as a single watertight 2-manifold
        const m = spine.length;
        const tangs: Vec3[] = new Array(m);
        for (let i = 0; i < m; i++) {
          const i0 = Math.max(0, i - 1);
          const i1 = Math.min(m - 1, i + 1);
          const tx = spine[i1][0] - spine[i0][0];
          const ty = spine[i1][1] - spine[i0][1];
          const tz = spine[i1][2] - spine[i0][2];
          const tl = Math.hypot(tx, ty, tz) || 1;
          tangs[i] = [tx / tl, ty / tl, tz / tl];
        }
        const frameN: Vec3[] = new Array(m);
        const frameB: Vec3[] = new Array(m);
        const t0 = tangs[0];
        const ref: Vec3 = Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        let nx0 = ref[1] * t0[2] - ref[2] * t0[1];
        let ny0 = ref[2] * t0[0] - ref[0] * t0[2];
        let nz0 = ref[0] * t0[1] - ref[1] * t0[0];
        const nl0 = Math.hypot(nx0, ny0, nz0) || 1;
        nx0 /= nl0;
        ny0 /= nl0;
        nz0 /= nl0;
        frameN[0] = [nx0, ny0, nz0];
        frameB[0] = [
          t0[1] * nz0 - t0[2] * ny0,
          t0[2] * nx0 - t0[0] * nz0,
          t0[0] * ny0 - t0[1] * nx0,
        ];
        for (let i = 1; i < m; i++) {
          const tp = tangs[i - 1];
          const tc = tangs[i];
          const np = frameN[i - 1];
          let ax = tp[1] * tc[2] - tp[2] * tc[1];
          let ay = tp[2] * tc[0] - tp[0] * tc[2];
          let az = tp[0] * tc[1] - tp[1] * tc[0];
          const sinA = Math.hypot(ax, ay, az);
          const cosA = clamp(
            tp[0] * tc[0] + tp[1] * tc[1] + tp[2] * tc[2],
            -1,
            1,
          );
          let cnx = np[0],
            cny = np[1],
            cnz = np[2];
          if (sinA > 1e-7) {
            ax /= sinA;
            ay /= sinA;
            az /= sinA;
            const dot = ax * cnx + ay * cny + az * cnz;
            const crx = ay * cnz - az * cny;
            const cry = az * cnx - ax * cnz;
            const crz = ax * cny - ay * cnx;
            cnx = cnx * cosA + crx * sinA + ax * dot * (1 - cosA);
            cny = cny * cosA + cry * sinA + ay * dot * (1 - cosA);
            cnz = cnz * cosA + crz * sinA + az * dot * (1 - cosA);
          }
          const d = cnx * tc[0] + cny * tc[1] + cnz * tc[2];
          cnx -= d * tc[0];
          cny -= d * tc[1];
          cnz -= d * tc[2];
          const cl = Math.hypot(cnx, cny, cnz) || 1;
          cnx /= cl;
          cny /= cl;
          cnz /= cl;
          frameN[i] = [cnx, cny, cnz];
          frameB[i] = [
            tc[1] * cnz - tc[2] * cny,
            tc[2] * cnx - tc[0] * cnz,
            tc[0] * cny - tc[1] * cnx,
          ];
        }

        const rad: number[] = new Array(m).fill(rTube);
        rad[0] = rTube * 0.22;
        rad[1] = rTube * 1.15;
        rad[2] = rTube * 2.05;
        rad[m - 3] = rTube * 2.05;
        rad[m - 2] = rTube * 1.15;
        rad[m - 1] = rTube * 0.22;

        const cosTab: number[] = new Array(P);
        const sinTab: number[] = new Array(P);
        for (let j = 0; j < P; j++) {
          const a = (j * TAU) / P;
          cosTab[j] = Math.cos(a);
          sinTab[j] = Math.sin(a);
        }

        const pos: number[] = [];
        const nrm: number[] = new Array(m * P * 3).fill(0);
        const uv: number[] = [];
        const idx: number[] = [];
        for (let i = 0; i < m; i++) {
          const c = spine[i];
          const N = frameN[i];
          const B = frameB[i];
          const rCur = rad[i];
          for (let j = 0; j < P; j++) {
            const rx = cosTab[j] * N[0] + sinTab[j] * B[0];
            const ry = cosTab[j] * N[1] + sinTab[j] * B[1];
            const rz = cosTab[j] * N[2] + sinTab[j] * B[2];
            pos.push(c[0] + rCur * rx, c[1] + rCur * ry, c[2] + rCur * rz);
            uv.push(j / P, i / (m - 1));
          }
        }
        for (let i = 0; i < m - 1; i++) {
          const r0 = i * P;
          const r1 = (i + 1) * P;
          for (let j = 0; j < P; j++) {
            const j1 = (j + 1) % P;
            idx.push(r0 + j, r0 + j1, r1 + j1, r0 + j, r1 + j1, r1 + j);
          }
        }
        for (let t = 0; t < idx.length; t += 3) {
          const ia = idx[t] * 3;
          const ib = idx[t + 1] * 3;
          const ic = idx[t + 2] * 3;
          const abx = pos[ib] - pos[ia];
          const aby = pos[ib + 1] - pos[ia + 1];
          const abz = pos[ib + 2] - pos[ia + 2];
          const acx = pos[ic] - pos[ia];
          const acy = pos[ic + 1] - pos[ia + 1];
          const acz = pos[ic + 2] - pos[ia + 2];
          const fnx = aby * acz - abz * acy;
          const fny = abz * acx - abx * acz;
          const fnz = abx * acy - aby * acx;
          nrm[ia] += fnx;
          nrm[ia + 1] += fny;
          nrm[ia + 2] += fnz;
          nrm[ib] += fnx;
          nrm[ib + 1] += fny;
          nrm[ib + 2] += fnz;
          nrm[ic] += fnx;
          nrm[ic + 1] += fny;
          nrm[ic + 2] += fnz;
        }
        for (let k = 0; k < nrm.length; k += 3) {
          const nl = Math.hypot(nrm[k], nrm[k + 1], nrm[k + 2]) || 1;
          nrm[k] /= nl;
          nrm[k + 1] /= nl;
          nrm[k + 2] /= nl;
        }
        // Start & end caps
        let vOff = m * P;
        const ts = tangs[0];
        pos.push(spine[0][0], spine[0][1], spine[0][2]);
        nrm.push(-ts[0], -ts[1], -ts[2]);
        uv.push(0.5, 0.5);
        const cStart = vOff++;
        const sRing = vOff;
        for (let j = 0; j < P; j++) {
          pos.push(pos[j * 3], pos[j * 3 + 1], pos[j * 3 + 2]);
          nrm.push(-ts[0], -ts[1], -ts[2]);
          uv.push(0.5 + 0.5 * cosTab[j], 0.5 + 0.5 * sinTab[j]);
        }
        vOff += P;
        for (let j = 0; j < P; j++) {
          idx.push(cStart, sRing + ((j + 1) % P), sRing + j);
        }
        const te = tangs[m - 1];
        pos.push(spine[m - 1][0], spine[m - 1][1], spine[m - 1][2]);
        nrm.push(te[0], te[1], te[2]);
        uv.push(0.5, 0.5);
        const cEnd = vOff++;
        const eRing = vOff;
        const lastBase = (m - 1) * P;
        for (let j = 0; j < P; j++) {
          const k = (lastBase + j) * 3;
          pos.push(pos[k], pos[k + 1], pos[k + 2]);
          nrm.push(te[0], te[1], te[2]);
          uv.push(0.5 + 0.5 * cosTab[j], 0.5 + 0.5 * sinTab[j]);
        }
        for (let j = 0; j < P; j++) {
          idx.push(cEnd, eRing + j, eRing + ((j + 1) % P));
        }
        raw = {pos, nrm, uv, idx};
      }

      if (options.vertexColors === true || options.color !== undefined) {
        const colHex =
          typeof options.color === 'number' && Number.isFinite(options.color)
            ? options.color
            : 0xfacc15;
        paintRaw(raw, hexToRgb(colHex));
      }

      applyBuffers(this, raw, 'AngleArcGeometry', {
        angleRadians: theta,
        angleDegrees: (theta * 180) / Math.PI,
        radius: R,
        rightAngleSquare: isRightAngle,
        arrowEnds,
      });
    }
  }

  const Science = {
    MAX_SCI_ATOMS: MAX_ATOMS,
    MAX_SCI_GRID: MAX_GRID,
    MAX_SCI_GLYPHS: MAX_GLYPHS,
    MAX_SCI_BASE_PAIRS: MAX_BP,
    MAX_SCI_RIBBON_POINTS: MAX_RIBBON_PTS,
    MAX_SCI_ISOSURFACE_RES: MAX_ISOSURFACE_RES,
    MAX_SCI_STREAMLINE_STEPS: MAX_STREAMLINE_STEPS,
    elementSpec,
    sampleColormap,
    colormapTexture,
    applyVertexColormap,
    ribbonColorMap,
    createMoleculeGroup,
    MoleculeGeometry,
    CrystalLatticeGeometry,
    AtomicOrbitalGeometry,
    OpticalElementGeometry,
    SurfacePlotGeometry,
    ParametricSurfaceGeometry,
    VectorFieldGeometry,
    Axes3DGeometry,
    DoubleHelixGeometry,
    RibbonGeometry,
    IsoSurfaceGeometry,
    StreamlineGeometry,
    DashedLineGeometry,
    AngleArcGeometry,
  };

  for (const Ctor of [
    MoleculeGeometry,
    CrystalLatticeGeometry,
    AtomicOrbitalGeometry,
    OpticalElementGeometry,
    SurfacePlotGeometry,
    ParametricSurfaceGeometry,
    VectorFieldGeometry,
    Axes3DGeometry,
    DoubleHelixGeometry,
    RibbonGeometry,
    IsoSurfaceGeometry,
    StreamlineGeometry,
    DashedLineGeometry,
    AngleArcGeometry,
  ]) {
    try {
      Object.freeze(Ctor.prototype);
      Object.freeze(Ctor);
    } catch {
      // Ignore if host environment disallows freezing.
    }
  }
  try {
    Object.freeze(Science);
  } catch {
    // Ignore if host environment disallows freezing.
  }

  if (reg?.authorNamespace?.Science?.MoleculeGeometry) {
    return {Science: reg.authorNamespace.Science};
  }
  const exportsMap = {
    Science,
  };

  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    Object.assign(reg.authorNamespace, exportsMap);
  } else {
    try {
      threeNs.Science = Science;
    } catch {
      // Frozen THREE proxy resolves via reg.authorNamespace.
    }
  }

  return exportsMap;
}

/**
 * `<three-live>` and `<xr-live>` domain kit plugin registering parametric
 * science / chemistry / math geometries (`THREE.Science.*`).
 */
export const scienceKitPlugin: ThreeLivePlugin = {
  name: 'kit-science',
  onRegister(): void {
    registerWorkerExtensionInstaller(installScienceKit);
    const reg = getSharedRegistry();
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installScienceKit(threeNs, reg);
    }
  },
};
