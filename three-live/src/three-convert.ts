// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * @fileoverview Universal 3D format conversion module for Three-Live.
 * Provides decoupled transcoding between Three.js Scene graphs, binary glTF 2.0 (GLB),
 * and Apple Universal Scene Description (USDZ with 64-byte alignment).
 */

import {
  applyTextureTransform,
  materialTextureTransform,
  textureTransformOf,
} from './accessor';
import {
  bumpSimClockEpoch,
  getCapturedAnimateSource,
  getMixerActions,
  getRafCallback,
  getRafIsMs,
  getSimTimeMs,
  isInStep,
  resolveOrbitControlsForScene,
  type SceneCameraOptionsExtra,
  setInStep,
  setProbedAtZero,
  setSimTimeMs,
  syncEffectComposersForScene,
  wasProbedAtZero,
} from './compiler-state';
import {
  parseLightMoodOverridesFromXR,
  parseLightRoleFromXR,
  parseMoodCatalog,
} from './daylight';
import {compileInteractivityGraph} from './interactivity-compiler';
import {
  mat4DecomposeTRS as decomposeMat4ToTRS,
  mat4FromRotationTranslationScale,
  mat4Invert,
  mat4Multiply,
  resolveNodeWorldMatrices,
} from './math';
import {getSharedRegistry} from './plugin';
import {embedGltfDataUriImages} from './glb-image-embed';
import {encodeRgbaToPngDataUri} from './png-encode';
import type {
  InstancedMesh,
  Material,
  Mesh,
  Object3D,
  Scene,
} from './three-author';
import {
  extractKhrLights,
  type GLBData,
  type LightGpu,
  type LightShadowGpu,
  toGLBData,
} from './glb-utils';
import {
  lightmapMoodEntries,
  resolveLightmapIntensity,
  resolveLightmapTexCoord,
  tryParseLightMapRole,
} from './lightmap-shadows';
import {
  MAX_BONES_PER_SKIN,
  MAX_MORPH_TARGETS_PER_MESH,
  MAX_SKINS_PER_SCENE,
  securityLimits,
} from './security-limits';
import {
  collectDynamicUvNodes,
  type MaterialUvSpace,
  projectWorldMetricPrimitive,
  resolveWorldMetricUvSpec,
  validateNodeMaterialUvs,
  type WorldMetricUvSpec,
} from './world-metric-uv';

declare const ENABLE_NATIVE_HOOKS: boolean;

// =========================================================================
// 1. Data Types & Interfaces
// =========================================================================

export interface XRMeshTraits {
  grab?: boolean | '1-hand' | '2-hand';
  scale?: boolean | {min?: number; max?: number};
  billboard?: boolean | 'capsule' | 'cylindrical' | 'spherical';
  follow?:
    | 'head'
    | 'hand-left'
    | 'hand-right'
    | string
    | {
        mode?: 'head' | 'hand-left' | 'hand-right';
        distance?: number;
        deadzoneDeg?: number;
        stiffness?: number;
        height?: number;
        faceUser?: boolean;
        snapOnStart?: boolean;
      };
  anchor?:
    | 'horizontal'
    | 'vertical'
    | 'floor'
    | 'wall'
    | 'ceiling'
    | 'table'
    | {
        target?:
          | 'horizontal'
          | 'vertical'
          | 'floor'
          | 'wall'
          | 'ceiling'
          | 'table'
          | 'none';
        id?: string;
        persist?: boolean;
      };
  physics?: 'dynamic' | 'static' | 'none';
  stereo?: 'sbs' | 'ou' | 'mono';
  audio?: string | {src: string; refDistance?: number; loop?: boolean};
  pointerEvents?: 'auto' | 'none';
  /** Spatial `Orbit`: circles a point, the head, or a named mesh. */
  orbit?: {
    target?: [number, number, number] | 'head' | string;
    radius?: number;
    speed?: number;
    height?: number;
    phase?: number;
    faceCenter?: boolean;
  };
  /** Spatial manipulation handles (corner scale + pedestal yaw bar). */
  handles?:
    | boolean
    | {rotateAxis?: 'y' | 'none'; minScale?: number; maxScale?: number};
  /** Depth-colliding particle emitter. */
  particles?: {
    preset?: 'rain' | 'snow' | 'sparks' | 'confetti';
    count?: number;
    area?: number | [number, number, number];
    speed?: number;
  };
  /** Press-and-hold "ask Gemini about this object". */
  holdToAsk?: boolean | {prompt?: string; holdMs?: number};
  /** World understanding (planes, meshes, reticle, detection). */
  worldUnderstanding?: {
    planes?: boolean;
    meshes?: boolean;
    reticle?: boolean;
    objects?: boolean;
  };
  /** URL of a `.splat` / `.spz` Gaussian splat rendered at this node. */
  splatUrl?: string;
  /** Id of a `<div slot="spatial">` card anchored to this node. */
  spatialSlot?: string;
  /** Live 3D bounding dimension callouts (`spatial-measure`). */
  dimensions?:
    | boolean
    | {
        enabled?: boolean;
        unit?: 'm' | 'cm' | 'mm' | 'in' | 'ft-in' | 'auto';
        axes?: Array<'x' | 'y' | 'z'>;
        color?: string;
        showOnSelect?: boolean;
      };
  /** Magnetic socket, grid, surface, and angle snapping (`magnetic-snap`). */
  snapTo?:
    | boolean
    | {
        grid?: [number, number, number] | number | null;
        angleDeg?: number;
        surface?: 'none' | 'floor' | 'wall' | 'ceiling' | 'any';
        socketTag?: string;
        radius?: number;
      };
  /** Target magnetic socket descriptor (`magnetic-snap`). */
  snapSocket?:
    | string
    | {
        tag: string;
        radius?: number;
        alignRotation?: boolean;
        highlightColor?: string;
      };
  /** Hands-free gaze reticle & dwell selection (`gaze-dwell`). */
  gaze?:
    | boolean
    | {
        enabled?: boolean;
        dwellMs?: number;
        repeat?: boolean;
        action?: 'select' | 'ask';
      };
  /** Multi-part exploded-view displacement & leader line (`exploded-view`). */
  explode?:
    | boolean
    | {
        enabled?: boolean;
        direction?: [number, number, number] | null;
        distance?: number;
        layer?: number;
        leaderLine?: boolean;
      };
  /** Excludes this node from auto-framing, shadow frustum, AR scale, & explode radius. */
  boundsIgnore?: boolean;
  /** Opt-in real-time off-axis planar reflection mirror (`{ resolution, roughness, maxDistance }`). */
  planarMirror?:
    | boolean
    | {
        enabled?: boolean;
        resolution?: number;
        roughness?: number;
        maxDistance?: number;
        normal?: [number, number, number];
        tint?: string;
        samples?: number;
        clipBias?: number;
        maxBounces?: 1 | 2;
        dirtyThreshold?: number;
        anisotropy?: number;
        fallbackColor?: string;
      };
  /**
   * Collision proxy mode for walkthrough, ray queries, and mobile physics:
   * `true` (default triangle mesh), `false` (decorative, ignored), `'box'` /
   * `'capsule'` (simplified proxy), or `'only'` (invisible collision proxy).
   */
  collider?: boolean | 'box' | 'capsule' | 'only';
  /** Marks a mesh as walkable or blocked for parabolic teleportation (`spatial-locomotion`). */
  navigable?: boolean | 'walkable' | 'blocked';
  /** Declarative lighting mood role for lights (`interior`, `exterior-night`, `task`, `accent`, `sun`). */
  lightRole?:
    | 'interior'
    | 'exterior-night'
    | 'task'
    | 'accent'
    | 'interior-lamp'
    | 'exterior-lamp'
    | 'sun';
  /** Declarative emissive mood role for self-lit meshes (`interior`, `exterior-night`, `task`, `accent`). */
  emissiveRole?:
    | 'interior'
    | 'exterior-night'
    | 'task'
    | 'accent'
    | 'interior-lamp'
    | 'exterior-lamp';
  /** Optional physical time-of-day / dusk lamp configuration. */
  lighting?: {
    role?: string;
    duskThreshold?: number;
    fadeWidth?: number;
    emissivePeak?: number;
    targetMesh?: string;
  };
  /** Walkthrough rig kind (set by kit door/window/cabinet/elevator rigs). */
  interact?: 'door' | 'window' | 'drawer' | 'elevator';
  /** Syncs node transform & ownership lease across `shared-room` peers (default `true` for grabbable nodes). */
  sync?: boolean;
  /** In-scene 3D vector text label (`THREE.TextGeometry` / `userData.xr.text`). */
  text?:
    | string
    | {
        text: string;
        size?: number;
        depth?: number;
        color?: string;
      };
  /** Camera-distance level of detail (`THREE.LOD` / `userData.xr.lod`). */
  lod?:
    | boolean
    | number[]
    | {
        enabled?: boolean;
        distances?: number[];
        ratios?: number[];
        hysteresis?: number;
        cullDistance?: number;
        levels?: Array<{
          distance: number;
          ratio?: number;
          hysteresis?: number;
          childIndex?: number;
          node?: string;
        }>;
      };
  /** Mechanical joint constraint (`hinge`, `slider`, `spring`, `ball`; `xr-live-sim`). */
  joint?:
    | 'hinge'
    | 'slider'
    | 'spring'
    | 'ball'
    | boolean
    | {
        type?: 'hinge' | 'slider' | 'spring' | 'ball' | string;
        target?: string;
        anchor?: [number, number, number];
        axis?: [number, number, number] | string;
        limits?: [number, number];
        stiffness?: number;
        damping?: number;
        restLength?: number;
        motorSpeed?: number;
        motorMaxForce?: number;
      };
  /** Declarative procedural/AI PBR material preset and compile-time UV projection. */
  material?:
    | string
    | {
        preset?: string;
        type?: string;
        prompt?: string;
        size?: 256 | 512 | 1024;
        seed?: number;
        uvSpace?: MaterialUvSpace;
        tileSizeMeters?: number | [number, number];
        [key: string]: any;
      };
  [key: string]: any;
}

export interface USDAMeshTimeSamples {
  times: number[];
  translations?: Array<[number, number, number]>;
  rotations?: Array<[number, number, number, number]>;
  scales?: Array<[number, number, number]>;
  visTimes?: number[];
  visibilities?: boolean[];
  weightTimes?: number[];
  weights?: number[][];
}

export interface USDAMorphTarget {
  name: string;
  offsets: Float32Array;
  normalOffsets?: Float32Array;
}

export interface USDASkinAnim {
  times: number[];
  translations: Array<Array<[number, number, number]>>;
  rotations: Array<Array<[number, number, number, number]>>;
  scales: Array<Array<[number, number, number]>>;
}

export interface USDASkinData {
  name: string;
  joints: string[];
  bindTransforms: Float32Array[];
  restTransforms: Float32Array[];
  anim?: USDASkinAnim;
}

export interface USDAMaterialTimeSamples {
  baseColor?: {times: number[]; values: Array<[number, number, number]>};
  opacity?: {times: number[]; values: number[]};
  emissive?: {times: number[]; values: Array<[number, number, number]>};
  roughness?: {times: number[]; values: number[]};
  metallic?: {times: number[]; values: number[]};
}

export interface USDAMeshTexture {
  file: string;
  data?: Uint8Array;
  wrapS?: 'repeat' | 'clamp' | 'mirror';
  wrapT?: 'repeat' | 'clamp' | 'mirror';
  scale?: [number, number, number, number];
  bias?: [number, number, number, number];
  texCoord?: number;
}

export interface USDALightMapMeta {
  file: string;
  intensity: number;
  texCoord: number;
  moods?: Record<string, {file: string; intensity: number; texCoord: number}>;
}

export interface USDAMeshData {
  name: string;
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  uvs1?: Float32Array;
  colors?: Float32Array;
  materialName?: string;
  color?: [number, number, number];
  roughness?: number;
  metallic?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  ior?: number;
  opacity?: number;
  emissiveColor?: [number, number, number];
  textures?: Array<USDAMeshTexture | undefined>;
  lightMapMeta?: USDALightMapMeta;
  xrTraits?: XRMeshTraits;
  timeSamples?: USDAMeshTimeSamples;
  morphTargets?: USDAMorphTarget[];
  morphWeights?: number[];
  skinIndex?: number;
  jointIndices?: Uint16Array;
  jointWeights?: Float32Array;
  skins?: USDASkinData[];
  materialAnim?: USDAMaterialTimeSamples;
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  children?: USDAMeshData[];
  isXform?: boolean;
  invisible?: boolean;
  castShadow?: boolean;
  tslGraph?: unknown;
}

/** Light descriptor serialized into USDA `UsdLux` prims (`ShadowAPI` + `ShapingAPI`). */
export interface USDALightData {
  name?: string;
  type: 'directional' | 'spot' | 'point';
  color: [number, number, number];
  intensity: number;
  position: [number, number, number];
  direction?: [number, number, number];
  range?: number;
  innerConeAngle?: number;
  outerConeAngle?: number;
  shadow?: LightShadowGpu;
  rectAreaLight?: {width: number; height: number; luminance?: number};
  orientation?: [number, number, number, number];
}

export interface ZipEntry {
  filename: string;
  data: Uint8Array;
}

export type SceneOrGLBSource = Scene | GLBData | ArrayBuffer | ArrayBufferView;

// =========================================================================
// 2. GLB Serialization (Three.js Scene -> glTF 2.0 / GLB)
// =========================================================================

/**
 * Maps a three.js wrap constant (`RepeatWrapping` 1000, `ClampToEdgeWrapping`
 * 1001, `MirroredRepeatWrapping` 1002) or a raw GL enum to the glTF sampler
 * enum; anything else falls back to `REPEAT` (10497).
 */
function glWrap(w: unknown): number {
  return w === 1001 || w === 33071
    ? 33071
    : w === 1002 || w === 33648
      ? 33648
      : 10497;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

const finUsd = (v: unknown, fb: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fb;

function uniqName(used: Set<string>, base: string): string {
  let name = base;
  let s = 1;
  while (used.has(name)) name = `${base}_${s++}`;
  used.add(name);
  return name;
}

function quatFromMinusZ(
  dx: number,
  dy: number,
  dz: number,
): [number, number, number, number] {
  const len = Math.hypot(dx, dy, dz) || 1;
  const vx = dx / len;
  const vy = dy / len;
  const vz = dz / len;
  const dot = -vz;
  if (dot < -0.999999) return [0, 1, 0, 0];
  const s = Math.sqrt((1 + dot) * 2);
  return [vy / s, -vx / s, 0, s * 0.5];
}

function buildSceneCoreExtension(xr: XRMeshTraits): Record<string, any> {
  const comp: Record<string, any> = {};
  if (xr.grab) {
    comp.interactable = {
      mode: typeof xr.grab === 'string' ? xr.grab : '2-hand',
    };
    comp.movable = {
      scaleInZ: Boolean(xr.scale),
      minScale: typeof xr.scale === 'object' ? (xr.scale.min ?? 0.1) : 0.1,
      maxScale: typeof xr.scale === 'object' ? (xr.scale.max ?? 10.0) : 10.0,
    };
  }
  if (xr.billboard) {
    comp.billboard = {
      mode: typeof xr.billboard === 'string' ? xr.billboard : 'capsule',
    };
  }
  if (xr.follow) {
    comp.follow = {
      target:
        typeof xr.follow === 'object' ? (xr.follow.mode ?? 'head') : xr.follow,
    };
  }
  if (xr.anchor) {
    comp.anchor = {plane: xr.anchor};
  }
  if (xr.physics && xr.physics !== 'none') {
    comp.rigidbody = {type: xr.physics};
  }
  return comp;
}

export {compileInteractivityGraph};

/** Maximum baked animation samples per `animate(t)` pass (protects Boa deadlines). */
export const MAX_BAKE_STEPS = 300;

/**
 * Decimates a densely sampled keyframe track using iterative Ramer–Douglas–Peucker
 * (for `LINEAR`) or duplicate-run collapsing (for `STEP`), always preserving the
 * first and last keyframes.
 */
export function decimateTrack(
  times: Float32Array,
  values: Float32Array,
  comps: number,
  isQuat: boolean,
  eps: number,
  isStep = false,
): {times: Float32Array; values: Float32Array} {
  const n = times.length;
  if (n <= 2 || comps <= 0 || values.length < n * comps) {
    return {times, values};
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  if (isStep) {
    let lastKept = 0;
    for (let i = 1; i < n - 1; i++) {
      let diff = false;
      const a = lastKept * comps;
      const b = i * comps;
      for (let c = 0; c < comps; c++) {
        if (Math.abs(values[b + c]! - values[a + c]!) > 1e-6) {
          diff = true;
          break;
        }
      }
      if (diff) {
        keep[i] = 1;
        lastKept = i;
      }
    }
  } else {
    const stack: number[] = [0, n - 1];
    while (stack.length >= 2) {
      const end = stack.pop()!;
      const start = stack.pop()!;
      if (end - start <= 1) continue;
      const t0 = times[start]!;
      const t1 = times[end]!;
      const dt = t1 - t0;
      const b0 = start * comps;
      const b1 = end * comps;
      let maxErr = 0;
      let split = -1;
      for (let i = start + 1; i < end; i++) {
        const u = dt > 1e-9 ? (times[i]! - t0) / dt : 0;
        const bi = i * comps;
        let err = 0;
        if (isQuat && comps === 4) {
          let q1x = values[b1]!,
            q1y = values[b1 + 1]!,
            q1z = values[b1 + 2]!,
            q1w = values[b1 + 3]!;
          const q0x = values[b0]!,
            q0y = values[b0 + 1]!,
            q0z = values[b0 + 2]!,
            q0w = values[b0 + 3]!;
          let endDot = q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w;
          if (endDot < 0) {
            endDot = -endDot;
            q1x = -q1x;
            q1y = -q1y;
            q1z = -q1z;
            q1w = -q1w;
          }
          if (endDot < 0.1 && end - start > 1) {
            // Force split across near-180deg rotations to avoid ambiguous SLERP path
            err = Math.PI;
          } else {
            // glTF LINEAR rotation samplers use slerp, so measure against slerp.
            const theta = Math.acos(Math.min(1, endDot));
            const sinT = Math.sin(theta);
            let w0 = 1 - u;
            let w1 = u;
            if (sinT > 1e-6) {
              w0 = Math.sin((1 - u) * theta) / sinT;
              w1 = Math.sin(u * theta) / sinT;
            }
            let ix = q0x * w0 + q1x * w1;
            let iy = q0y * w0 + q1y * w1;
            let iz = q0z * w0 + q1z * w1;
            let iw = q0w * w0 + q1w * w1;
            const il = Math.hypot(ix, iy, iz, iw) || 1;
            ix /= il;
            iy /= il;
            iz /= il;
            iw /= il;
            const dot = Math.min(
              1,
              Math.abs(
                values[bi]! * ix +
                  values[bi + 1]! * iy +
                  values[bi + 2]! * iz +
                  values[bi + 3]! * iw,
              ),
            );
            err = 2 * Math.acos(dot);
          }
        } else {
          for (let c = 0; c < comps; c++) {
            const pred = values[b0 + c]! + (values[b1 + c]! - values[b0 + c]!) * u;
            const d = Math.abs(values[bi + c]! - pred);
            if (d > err) err = d;
          }
        }
        if (err > maxErr) {
          maxErr = err;
          split = i;
        }
      }
      if (split > start && maxErr > eps) {
        keep[split] = 1;
        stack.push(start, split, split, end);
      }
    }
  }

  let outCount = 0;
  for (let i = 0; i < n; i++) {
    if (keep[i]) outCount++;
  }
  if (outCount === n) return {times, values};
  const outTimes = new Float32Array(outCount);
  const outValues = new Float32Array(outCount * comps);
  let dst = 0;
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    outTimes[dst] = times[i]!;
    const srcOff = i * comps;
    const dstOff = dst * comps;
    for (let c = 0; c < comps; c++) {
      outValues[dstOff + c] = values[srcOff + c]!;
    }
    dst++;
  }
  return {times: outTimes, values: outValues};
}

/** Smallest key-time step that stays strictly increasing after float32 rounding. */
function keyTimeEps(t: number): number {
  return Math.max(1e-4, Math.abs(t) * 2e-6);
}

/**
 * Makes `KeyframeTrack` times valid glTF sampler input (strictly increasing,
 * non-negative, float32-distinct) while preserving Three.js playback:
 * keys before t=0 are replaced by a key interpolated at t=0, duplicate
 * (discontinuity) keys are nudged by a tiny epsilon, and out-of-order or
 * non-finite keys are dropped (counted in `dropped`).
 */
export function sanitizeKeyframeTimes(
  times: ArrayLike<number>,
  values: ArrayLike<number | boolean>,
  discrete: boolean,
): {times: Float32Array; values: Array<number | boolean>; dropped: number} {
  const n = Math.floor(times.length);
  const stride = n > 0 ? Math.max(1, Math.floor(values.length / n)) : 1;
  let dropped = 0;
  const keyT: number[] = [];
  const keyI: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = Number(times[k]);
    if (!Number.isFinite(t)) {
      dropped++;
      continue;
    }
    keyT.push(t);
    keyI.push(k);
  }
  const outT: number[] = [];
  const outV: Array<number | boolean> = [];
  const pushKey = (t: number, src: number, src2 = -1, u = 0): void => {
    outT.push(t);
    for (let c = 0; c < stride; c++) {
      const a = values[src * stride + c]!;
      if (src2 < 0 || discrete || typeof a !== 'number') {
        outV.push(a);
      } else {
        const b = Number(values[src2 * stride + c]);
        outV.push(a + (b - a) * u);
      }
    }
  };
  let first = 0;
  while (first < keyT.length && keyT[first]! < 0) first++;
  if (first > 0) {
    if (first === keyT.length) {
      pushKey(0, keyI[keyT.length - 1]!);
    } else if (keyT[first]! > 0) {
      const t0 = keyT[first - 1]!;
      const t1 = keyT[first]!;
      pushKey(0, keyI[first - 1]!, keyI[first]!, (0 - t0) / (t1 - t0));
    }
  }
  for (let k = first; k < keyT.length; k++) {
    let t = keyT[k]!;
    const last = outT.length > 0 ? outT[outT.length - 1]! : -Infinity;
    if (Math.fround(t) <= Math.fround(last)) {
      if (t < last) {
        dropped++;
        continue;
      }
      // Equal times encode a discontinuity: keep it as a near-instant jump.
      const next = k + 1 < keyT.length ? keyT[k + 1]! : Infinity;
      t = last + keyTimeEps(last);
      if (Math.fround(t) >= Math.fround(next)) {
        const prev2 = outT.length > 1 ? outT[outT.length - 2]! : -Infinity;
        const back = last - keyTimeEps(last);
        if (outT.length > 1 && back >= 0 && Math.fround(back) > Math.fround(prev2)) {
          outT[outT.length - 1] = back;
          t = last;
        } else {
          dropped++;
          continue;
        }
      }
    }
    pushKey(t, keyI[k]!);
  }
  return {times: new Float32Array(outT), values: outV, dropped};
}

/** Sorted key times with float32-equal duplicates removed (glTF input). */
function sortedUniqueF32Times(set: Iterable<number>): Float32Array {
  const sorted = Array.from(set).sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of sorted) {
    if (out.length === 0 || Math.fround(t) > Math.fround(out[out.length - 1]!)) out.push(t);
  }
  return new Float32Array(out);
}

/**
 * Per-segment Three.js `CubicInterpolant` neighbors and weights for the
 * segment starting at key `k` (endings: 2400 ZeroCurvature, 2401 ZeroSlope,
 * 2402 WrapAround), mirroring `CubicInterpolant.intervalChanged_`.
 */
function threeCubicSegment(
  times: ArrayLike<number>,
  k: number,
  endStart: number,
  endEnd: number,
): {iPrev: number; iNext: number; wP: number; wN: number} {
  const n = times.length;
  const i1 = k + 1;
  const t0 = times[k]!;
  const t1 = times[i1]!;
  let iPrev = k - 1;
  let tPrev = k >= 1 ? times[k - 1]! : NaN;
  if (k < 1) {
    if (endStart === 2401) {
      iPrev = i1;
      tPrev = 2 * t0 - t1;
    } else if (endStart === 2402) {
      iPrev = n - 2;
      tPrev = t0 + times[n - 2]! - times[n - 1]!;
    } else {
      iPrev = i1;
      tPrev = t1;
    }
  }
  let iNext = k + 2;
  let tNext = k + 2 < n ? times[k + 2]! : NaN;
  if (k + 2 >= n) {
    if (endEnd === 2401) {
      iNext = i1;
      tNext = 2 * t1 - t0;
    } else if (endEnd === 2402) {
      iNext = 1;
      tNext = t1 + times[1]! - times[0]!;
    } else {
      iNext = i1 - 1;
      tNext = t0;
    }
  }
  const halfDt = (t1 - t0) * 0.5;
  const wP = halfDt / (t0 - tPrev);
  const wN = halfDt / (tNext - t1);
  return {
    iPrev,
    iNext,
    wP: Number.isFinite(wP) ? wP : 0,
    wN: Number.isFinite(wN) ? wN : 0,
  };
}

/**
 * Value and one-sided time derivative of a Three.js keyframe track at `t`
 * (`side` -1 = left limit, 1 = right limit) for STEP / LINEAR / SMOOTH
 * (`CubicInterpolant`) interpolation; holds the end keys outside the range.
 */
export function evalThreeTrackVD(
  times: Float32Array,
  vals: ArrayLike<number>,
  comps: number,
  mode: 'STEP' | 'LINEAR' | 'SMOOTH',
  endStart: number,
  endEnd: number,
  t: number,
  side: 1 | -1,
): {v: number[]; d: number[]} {
  const n = times.length;
  const hold = (k: number) => ({
    v: Array.from({length: comps}, (_, c) => Number(vals[k * comps + c] ?? 0)),
    d: new Array<number>(comps).fill(0),
  });
  if (n === 0) return {v: new Array(comps).fill(0), d: new Array(comps).fill(0)};
  if (n === 1 || t < times[0]! || (t === times[0]! && side < 0)) return hold(0);
  if (t > times[n - 1]! || (t === times[n - 1]! && side > 0)) return hold(n - 1);
  let k = 0;
  while (k < n - 2 && (side > 0 ? times[k + 1]! <= t : times[k + 1]! < t)) k++;
  const t0 = times[k]!;
  const t1 = times[k + 1]!;
  const dt = t1 - t0;
  if (mode === 'STEP' || !(dt > 0)) return hold(t >= t1 && side > 0 ? k + 1 : k);
  const p = (t - t0) / dt;
  const v: number[] = new Array(comps);
  const d: number[] = new Array(comps);
  if (mode === 'LINEAR') {
    for (let c = 0; c < comps; c++) {
      const a = vals[k * comps + c]!;
      const b = vals[(k + 1) * comps + c]!;
      v[c] = a + (b - a) * p;
      d[c] = (b - a) / dt;
    }
    return {v, d};
  }
  const {iPrev, iNext, wP, wN} = threeCubicSegment(times, k, endStart, endEnd);
  const pp = p * p;
  const ppp = pp * p;
  const sP = -wP * ppp + 2 * wP * pp - wP * p;
  const s0 = (1 + wP) * ppp + (-1.5 - 2 * wP) * pp + (-0.5 + wP) * p + 1;
  const s1 = (-1 - wN) * ppp + (1.5 + wN) * pp + 0.5 * p;
  const sN = wN * ppp - wN * pp;
  const dP = -3 * wP * pp + 4 * wP * p - wP;
  const d0 = 3 * (1 + wP) * pp + 2 * (-1.5 - 2 * wP) * p + (-0.5 + wP);
  const d1 = 3 * (-1 - wN) * pp + 2 * (1.5 + wN) * p + 0.5;
  const dN = 3 * wN * pp - 2 * wN * p;
  for (let c = 0; c < comps; c++) {
    const xP = vals[iPrev * comps + c]!;
    const x0 = vals[k * comps + c]!;
    const x1 = vals[(k + 1) * comps + c]!;
    const xN = vals[iNext * comps + c]!;
    v[c] = sP * xP + s0 * x0 + s1 * x1 + sN * xN;
    d[c] = (dP * xP + d0 * x0 + d1 * x1 + dN * xN) / dt;
  }
  return {v, d};
}

/** Options controlling animation baking during GLB / USDZ serialization. */
export interface LoweringDiagnostic {
  readonly code:
    | 'TL112'
    | 'TL113'
    | 'TL114'
    | 'TL115'
    | 'TL116'
    | 'TL117'
    | 'TL201'
    | 'TL202'
    | 'TL210'
    | 'TL211';
  readonly severity: 'warning';
  readonly message: string;
  readonly hint?: string;
  readonly symbol?: string;
  readonly nodeName?: string;
}

export interface ConvertAnimOptions {
  animateFn?: (time: number) => void;
  animateCallback?: (time: number) => void;
  /** Explicit override when `animate` expects frame delta (`dt`) instead of elapsed seconds (`t`). */
  animateTakesDt?: boolean;
  duration?: number;
  fps?: number;
  bakeAnimations?: boolean;
  /** Optional declarative `THREE.AnimationClip[]` to export alongside `scene.animations`. */
  animations?: ReadonlyArray<unknown>;
  /** Optional sink populated with `TL112`–`TL117` lowering diagnostics from the scene audit. */
  diagnosticsOut?: LoweringDiagnostic[];
  /** Optional GLB attribute quantization mode (`'none'` default, or `'quantize'` for `KHR_mesh_quantization`). */
  compress?: 'none' | 'quantize';
  /** When `true`, also emits an unlit emissive quad panel for each `THREE.RectAreaLight`. */
  rectAreaEmitPanel?: boolean;
  /**
   * When `true` (default), traces deterministic `userData.interactivity`
   * function callbacks into ratified `KHR_interactivity` actions before
   * compiling the interactivity graph (`callback-tracer.ts`).
   */
  traceCallbacks?: boolean;
  /**
   * When `true` (default), compiles simple continuous procedural `animate(t)` /
   * `animate(dt)` functions into ratified `KHR_interactivity` `event/onTick`
   * behavior graphs (`animate-to-interactivity.ts`). Under `portability: 'portable'`
   * (default), a fallback baked `ProceduralLoop` clip marked with
   * `extras.supersededByInteractivity: true` is also emitted for external glTF
   * viewers; under `portability: 'three-live'`, the redundant clip is omitted.
   */
  compileAnimateToGraph?: boolean;
  /**
   * Output portability preset (default `'portable'`). Under `'portable'`,
   * external glTF 2.0 viewers receive standard fallbacks (such as scale-0
   * visibility animation tracks and static UV shader textures) alongside
   * `three-live` / Khronos extensions.
   */
  portability?: 'portable' | 'three-live';
  /**
   * When true (default under `portability: 'portable'`), animated node
   * visibility also zeroes out the baked `scale` track on invisible frames so
   * viewers without `KHR_animation_pointer` / `KHR_node_visibility` hide the node.
   */
  visibilityScaleFallback?: boolean;
  /**
   * When true (default under `portability: 'portable'`), transpiled GLSL
   * `ShaderMaterial` graphs bake a portable static PNG `baseColorTexture`
   * (or representative 16x16 mean-color `baseColorFactor` probe) alongside `extras.tsl`.
   */
  bakeStaticShadersToTexture?: boolean;
  /**
   * When true (default `false`), also bake static fallback PBR PNG textures for
   * directly-authored `THREE.TSL` node materials alongside `extras.tsl`.
   */
  bakeTslFallbackTextures?: boolean;
  /** Resolution in pixels (default 256, max 512) for baked shader PBR textures. */
  shaderTextureBakeSize?: number;
  /**
   * When true, emit raw RGBA8 pixel buffers in `GLBData.rawImages` for
   * procedural `DataTexture` / virtual `CanvasTexture` images instead of
   * round-tripping through stored PNG + Base64 data URIs (`transferMode: 'structured'`).
   */
  rawImages?: boolean;
  /**
   * Controls how `THREE.ProceduralTexture.*` / `userData.xr.material` preset
   * maps are serialized to GLB: `'embed'` (default) bakes PNG textures;
   * `'defer'` omits preset PNGs, emits canonical `material.extras.xr.material`
   * with `deferred: true`, and stores average linear PBR fallback factors so
   * external glTF viewers render accurate base shading while three-live
   * runtimes hydrate bit-identical textures on demand.
   */
  proceduralTextures?: 'embed' | 'defer';
}

let lastConversionDiagnostics: LoweringDiagnostic[] = [];

/** Returns `TL112`–`TL114` lowering diagnostics emitted by the most recent scene conversion. */
export function getLastConversionDiagnostics(): LoweringDiagnostic[] {
  return lastConversionDiagnostics.slice();
}

const NON_PBR_MATERIAL_TYPES = new Set([
  'MeshMatcapMaterial',
  'MeshDepthMaterial',
  'MeshDistanceMaterial',
]);

const KTX2_MAGIC = [
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
];

function extractKtx2Info(
  // tslint:disable-next-line:no-any
  tex: any,
): {bytes: Uint8Array; width: number; height: number} | null {
  if (!tex || typeof tex !== 'object') return null;
  const rawSrc = tex.userData?.ktx2Bytes ?? tex.image?.data;
  let bytes: Uint8Array | null = null;
  if (rawSrc instanceof Uint8Array) {
    bytes = rawSrc;
  } else if (ArrayBuffer.isView(rawSrc)) {
    bytes = new Uint8Array(rawSrc.buffer, rawSrc.byteOffset, rawSrc.byteLength);
  } else if (rawSrc instanceof ArrayBuffer) {
    bytes = new Uint8Array(rawSrc);
  }
  if (!bytes || bytes.byteLength < 80) return null;
  for (let i = 0; i < 12; i++) {
    if (bytes[i] !== KTX2_MAGIC[i]) return null;
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint32(20, true);
  const height = dv.getUint32(24, true);
  return {bytes, width, height};
}

/**
 * SHADE-13 / SHADE-24: validates a KTX2 container against the
 * `KHR_texture_basisu` requirements and the security limits. Returns a reason
 * string when the payload must not be exported as `KHR_texture_basisu`.
 */
function ktx2BasisuIssue(info: {bytes: Uint8Array; width: number; height: number}): string | null {
  const b = info.bytes;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (o: number) => dv.getUint32(o, true);
  if (b.byteLength > securityLimits.maxKtx2TextureBytes) {
    return `payload of ${b.byteLength} bytes exceeds maxKtx2TextureBytes (${securityLimits.maxKtx2TextureBytes})`;
  }
  const maxDim = securityLimits.maxTextureDimension;
  const {width, height} = info;
  if (width <= 0 || height <= 0) return `invalid dimensions ${width}x${height}`;
  if (width > maxDim || height > maxDim) {
    return `dimensions ${width}x${height} exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxDim})`;
  }
  if (u32(12) !== 0) return `vkFormat ${u32(12)} is not VK_FORMAT_UNDEFINED (not a Basis Universal payload)`;
  if (u32(28) !== 0) return 'pixelDepth must be 0 (3D textures are unsupported)';
  if (u32(32) !== 0) return 'layerCount must be 0 (array textures are unsupported)';
  if (u32(36) !== 1) return `faceCount ${u32(36)} must be 1 (cube maps are unsupported)`;
  if (width % 4 !== 0 || height % 4 !== 0) {
    return `dimensions ${width}x${height} must be multiples of 4 for KHR_texture_basisu`;
  }
  const levelCount = u32(40);
  const fullChain = Math.floor(Math.log2(Math.max(width, height))) + 1;
  if (levelCount !== 1 && levelCount !== fullChain) {
    return `levelCount ${levelCount} must be 1 or a full mip chain (${fullChain})`;
  }
  if (80 + levelCount * 24 > b.byteLength) return 'truncated level index';
  const scheme = u32(44);
  const dfdOff = u32(48);
  const dfdLen = u32(52);
  if (dfdLen < 28 || dfdOff + dfdLen > b.byteLength) return 'missing or truncated data format descriptor';
  const colorModel = b[dfdOff + 12];
  if (colorModel === 163) {
    if (scheme !== 1) return `ETC1S payloads must use BasisLZ supercompression (scheme ${scheme})`;
  } else if (colorModel === 166) {
    if (scheme !== 0 && scheme !== 2) return `UASTC payloads must use no or Zstandard supercompression (scheme ${scheme})`;
  } else {
    return `DFD color model ${colorModel} is neither ETC1S/BasisLZ (163) nor UASTC (166)`;
  }
  for (let i = 0; i < levelCount; i++) {
    const u64 = (o: number) => u32(o) + u32(o + 4) * 4294967296;
    const off = u64(80 + i * 24);
    const len = u64(88 + i * 24);
    if (off + len > b.byteLength) return `mip level ${i} lies outside the file`;
  }
  return null;
}

/** Whether a KTX2 `CompressedTexture` carries a PNG/JPEG/WebP fallback. */
// tslint:disable-next-line:no-any
function ktx2HasFallback(tex: any): boolean {
  const uri = typeof tex?.userData?.fallbackDataUri === 'string' ? tex.userData.fallbackDataUri.trim() : '';
  if (uri && /^data:image\/(png|jpeg|jpg|webp)(;|,)/i.test(uri)) return true;
  const rgba = tex?.userData?.fallbackRgba;
  return Boolean(rgba && typeof rgba === 'object' && rgba.data && rgba.width > 0 && rgba.height > 0);
}

const UNSUPPORTED_TEXTURE_FLAGS: ReadonlyArray<[string, string]> = [
  ['isData3DTexture', 'Data3DTexture'],
  ['isDataArrayTexture', 'DataArrayTexture'],
  ['isCompressedTexture', 'CompressedTexture'],
  ['isCubeTexture', 'CubeTexture'],
  ['isDepthTexture', 'DepthTexture'],
  ['isVideoTexture', 'VideoTexture'],
];

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'lightMap',
  'bumpMap',
];

/**
 * Detects whether a procedural `animate` callback expects frame delta (`dt`)
 * instead of elapsed seconds (`t`), by inspecting its first parameter name.
 */
// tslint:disable-next-line:ban-types
const origFnToStringConvert = Function.prototype.toString;

export function detectAnimateTakesDt(
  fn: Function,
  fallbackSource?: string | null,
): boolean {
  try {
    let raw = origFnToStringConvert.call(fn);
    if ((!raw || raw.includes('[native code]')) && typeof fallbackSource === 'string') {
      raw = fallbackSource;
    }
    const src = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .trim();
    const m = src.match(
      /^(?:async\s+)?(?:function(?:\s*\*?)?(?:\s+[\w$]*)?|[\w$]+)\s*\(\s*([^,)=]*)|^(?:async\s+)?\(\s*([^,)=]*)|^(?:async\s+)?([a-zA-Z_$][\w$]*)\s*=>/,
    );
    const p0 = ((m?.[1] || m?.[2] || m?.[3]) ?? '').trim().toLowerCase();
    return p0 === 'dt' || p0 === 'delta' || p0 === 'deltatime' || p0 === 'step';
  } catch {
    return false;
  }
}

/** glslToTsl input for a ShaderMaterial / RawShaderMaterial in sceneToGLB. */
function glslToTslInputFor(
  // tslint:disable-next-line:no-any THREE ShaderMaterial
  m: any,
  sceneHasProceduralAnimate: boolean,
  measuredTimeUniformNames?: readonly string[],
) {
  return {
    vertexShader: m.vertexShader,
    fragmentShader: m.fragmentShader,
    uniforms: m.uniforms,
    transparent: Boolean(m.transparent),
    additive: m.blending === 2,
    materialLabel: m.name || m.type || 'ShaderMaterial',
    maxSourceChars: securityLimits.maxGlslSourceChars,
    maxUnroll: securityLimits.maxGlslUnroll,
    defines: m.defines,
    rawShader: Boolean(m.isRawShaderMaterial || m.type === 'RawShaderMaterial'),
    glslVersion: m.glslVersion ?? null,
    ...(sceneHasProceduralAnimate ? {} : {timeUniformNames: []}),
    ...(measuredTimeUniformNames && measuredTimeUniformNames.length > 0
      ? {measuredTimeUniformNames}
      : {}),
  };
}

/**
 * SHADE-R-2: GLSL uniforms that animate() rewrites every frame. extras.tsl was
 * built from their static values, so either (a) the sampled float equals the
 * elapsed seconds at every baked step -> re-transpile with the uniform mapped
 * to the TSL `time` builtin (exact), or (b) emit a TL115 warning naming the
 * uniform that is exported frozen.
 */
function reportAnimatedShaderUniforms(
  probes: ReadonlyArray<{
    readonly mi: number;
    readonly name: string;
    readonly initialFlat: readonly number[];
    readonly samples: ReadonlyArray<readonly number[] | null>;
  }>,
  times: Float32Array,
  animateRanAt: readonly boolean[],
  // tslint:disable-next-line:no-any THREE materials
  materialObjects: readonly any[],
  // tslint:disable-next-line:no-any glTF material defs
  materials: readonly any[],
  timeUniformsByMat: ReadonlyMap<number, readonly string[]>,
  push: (d: LoweringDiagnostic) => void,
): void {
  const timeByMat = new Map<number, string[]>();
  const frozenByMat = new Map<number, string[]>();
  for (const p of probes) {
    let changed = false;
    let tracksTime = p.initialFlat.length === 1;
    let ranAny = false;
    for (let s = 0; s < p.samples.length; s++) {
      const v = p.samples[s];
      if (!v) continue;
      if (v.length !== p.initialFlat.length) {
        changed = true;
        tracksTime = false;
        continue;
      }
      for (let k = 0; k < v.length; k++) {
        if (Math.abs(v[k]! - p.initialFlat[k]!) > 1e-6) changed = true;
      }
      if (animateRanAt[s]) {
        ranAny = true;
        if (v.length !== 1 || Math.abs(v[0]! - times[s]!) > 1e-3 * Math.max(1, times[s]!)) {
          tracksTime = false;
        }
      }
    }
    if (!changed) continue;
    const alreadyTime = (timeUniformsByMat.get(p.mi) ?? []).includes(p.name);
    if (alreadyTime) {
      if (!(tracksTime && ranAny)) {
        const m = materialObjects[p.mi];
        const label = m?.name || m?.type || 'ShaderMaterial';
        push({
          code: 'TL115',
          severity: 'warning',
          symbol: `${m?.type || 'ShaderMaterial'}.timeScale.${p.name}`,
          nodeName: label,
          message: `GLSL uniform '${p.name}' on '${label}' is mapped to the TSL time builtin (elapsed seconds), but animate() writes a different value (scaled/offset clock), so it animates at a different rate.`,
          hint: 'Set the uniform to the elapsed seconds, or author a THREE.TSL node material.',
        });
      }
      continue;
    }
    const bucket = tracksTime && ranAny ? timeByMat : frozenByMat;
    const list = bucket.get(p.mi) ?? [];
    list.push(p.name);
    bucket.set(p.mi, list);
  }
  const glslFn = getSharedRegistry().glslToTsl;
  for (const [mi, names] of timeByMat) {
    const m = materialObjects[mi];
    const extras = materials[mi]?.extras;
    const pending = names;
    const res = glslFn ? glslFn(glslToTslInputFor(m, true, pending)) : null;
    const label = m?.name || m?.type || 'ShaderMaterial';
    if (res?.ok && res.graph && extras) {
      const timeSet = new Set(Array.isArray(res.timeUniforms) ? res.timeUniforms : []);
      const mapped = pending.filter((n) => timeSet.has(n));
      const unmapped = pending.filter((n) => !timeSet.has(n));
      if (mapped.length > 0) {
        extras.tsl = res.graph;
        push({
          code: 'TL115',
          severity: 'warning',
          symbol: `${m?.type || 'ShaderMaterial'}.measuredTime`,
          nodeName: label,
          message: `GLSL uniform(s) ${mapped.map((n) => `'${n}'`).join(', ')} on '${label}' are set to the elapsed seconds by animate() every frame and are mapped to the TSL time builtin; the portable glTF fallback texture/factor stays frozen.`,
          hint: 'Name per-frame clock uniforms uTime (or author THREE.TSL) to make the intent explicit.',
        });
      }
      if (unmapped.length > 0) {
        const list = frozenByMat.get(mi) ?? [];
        list.push(...unmapped);
        frozenByMat.set(mi, list);
      }
    } else {
      const list = frozenByMat.get(mi) ?? [];
      list.push(...pending);
      frozenByMat.set(mi, list);
    }
  }
  for (const [mi, names] of frozenByMat) {
    const m = materialObjects[mi];
    const label = m?.name || m?.type || 'ShaderMaterial';
    push({
      code: 'TL115',
      severity: 'warning',
      symbol: `${m?.type || 'ShaderMaterial'}.frozenUniforms`,
      nodeName: label,
      message: `GLSL uniform(s) ${names.map((n) => `'${n}'`).join(', ')} on '${label}' change every frame in animate() but extras.tsl exports their static values, so the shader renders frozen.`,
      hint: 'Drive the value from a uniform set to elapsed seconds (mapped to TSL time) or author a THREE.TSL node material.',
    });
  }
}

interface ResolvedAnimateFn {
  // tslint:disable-next-line:no-any
  readonly fn: (arg: number) => any;
  readonly isMs: boolean;
  readonly isGlobalAnimate: boolean;
  readonly isRaf: boolean;
}

// tslint:disable-next-line:no-any
function resolveProceduralAnimate(
  scene: any,
  options?: ConvertAnimOptions,
): ResolvedAnimateFn | null {
  if (options?.bakeAnimations === false) return null;
  if (typeof options?.animateCallback === 'function') {
    return {
      fn: options.animateCallback,
      isMs: false,
      isGlobalAnimate: false,
      isRaf: false,
    };
  }
  if (typeof options?.animateFn === 'function') {
    return {
      fn: options.animateFn,
      isMs: false,
      isGlobalAnimate: false,
      isRaf: false,
    };
  }
  if (typeof scene?.userData?.animate === 'function') {
    return {
      fn: scene.userData.animate,
      isMs: false,
      isGlobalAnimate: false,
      isRaf: false,
    };
  }
  if (typeof scene?.__animateFn === 'function') {
    return {
      fn: scene.__animateFn,
      isMs: false,
      isGlobalAnimate: false,
      isRaf: false,
    };
  }
  // Prefer an explicit `requestAnimationFrame` / `setAnimationLoop` registration
  // over implicitly hoisted `globalThis.animate` so `function animate(ts) { ... }
  // requestAnimationFrame(animate);` receives DOMHighResTimeStamp milliseconds.
  const rafCb = getRafCallback();
  if (typeof rafCb === 'function') {
    return {
      fn: rafCb,
      isMs: getRafIsMs(),
      isGlobalAnimate: false,
      isRaf: true,
    };
  }
  const gObj = globalThis as Record<string, unknown>;
  if (typeof gObj['animate'] === 'function') {
    return {
      fn: gObj['animate'] as (arg: number) => void,
      isMs: false,
      isGlobalAnimate: true,
      isRaf: false,
    };
  }
  return null;
}

/**
 * Walks a Three.js `Scene` and emits structured `TL112`–`TL114` diagnostics for
 * real Three.js classes/properties that cannot be lowered 1:1 to glTF/USDZ/
 * Filament/RealityKit (custom GLSL shaders, non-PBR materials, `RectAreaLight`,
 * 3D/cube/video textures, empty `CanvasTexture`, `SkinnedMesh` weights).
 */
// tslint:disable-next-line:no-any Dynamic Three.js scene graph across realms.
export function auditSceneForLowering(
  scene: any,
  options?: ConvertAnimOptions,
): LoweringDiagnostic[] {
  const out: LoweringDiagnostic[] = [];
  if (!scene || typeof scene !== 'object') return out;
  const seenKeys = new Set<string>();
  const push = (d: LoweringDiagnostic) => {
    const k = `${d.code}|${d.symbol ?? d.message}|${d.nodeName ?? ''}`;
    if (seenKeys.has(k) || out.length >= 64) return;
    seenKeys.add(k);
    out.push(d);
  };

  const visited = new Set<object>();
  const seenAuditSkins = new Set<unknown>();
  // SHADE-10: when nothing animates the scene, no uniform can advance, so
  // conventional time-uniform names keep their static values.
  const sceneHasProceduralAnimate =
    resolveProceduralAnimate(scene, {...options, bakeAnimations: true}) !== null;
  // Pre-count directional/punctual lights so MeshToonMaterial can emit a multi-light TL113 note.
  let sceneLightCount = 0;
  {
    const lVisited = new Set<object>();
    const lStack: any[] = [scene];
    while (lStack.length > 0) {
      const o = lStack.pop();
      if (!o || typeof o !== 'object' || lVisited.has(o)) continue;
      lVisited.add(o);
      if (
        o.isDirectionalLight ||
        o.isPointLight ||
        o.isSpotLight ||
        o.isRectAreaLight ||
        o.type === 'DirectionalLight' ||
        o.type === 'PointLight' ||
        o.type === 'SpotLight' ||
        o.type === 'RectAreaLight'
      ) {
        sceneLightCount++;
      }
      if (Array.isArray(o.children)) {
        for (let i = 0; i < o.children.length; i++) lStack.push(o.children[i]);
      }
    }
  }
  const stack: any[] = [scene];
  while (stack.length > 0) {
    const obj = stack.pop();
    if (!obj || typeof obj !== 'object' || visited.has(obj)) continue;
    visited.add(obj);
    const nodeName = typeof obj.name === 'string' && obj.name ? obj.name : undefined;

    if (obj.isRectAreaLight || obj.type === 'RectAreaLight') {
      push({
        code: 'TL114',
        severity: 'warning',
        symbol: 'RectAreaLight',
        nodeName,
        message: `RectAreaLight${nodeName ? ` '${nodeName}'` : ''} is approximated as a flux-matched KHR_lights_punctual spot light in glTF and exported as a native RectLight in USDZ.`,
        hint: 'Set light.userData.emitPanel = true (or options.rectAreaEmitPanel) to also emit a visible emissive panel.',
      });
    }
    if (obj.isSkinnedMesh || obj.type === 'SkinnedMesh') {
      const skel = obj.skeleton;
      const bones = Array.isArray(skel?.bones) ? skel.bones : [];
      const geo = obj.geometry;
      const vCnt = Math.floor(geo?.attributes?.position?.count ?? 0);
      const siAttr = geo?.attributes?.skinIndex;
      const swAttr = geo?.attributes?.skinWeight;
      const hasSkinAttrs = Boolean(
        siAttr?.array &&
          swAttr?.array &&
          (siAttr.count ?? 0) >= vCnt &&
          (swAttr.count ?? 0) >= vCnt &&
          siAttr.array.length >= vCnt * 4 &&
          swAttr.array.length >= vCnt * 4,
      );
      let detachedBone = false;
      for (let bi = 0; bi < Math.min(bones.length, MAX_BONES_PER_SKIN); bi++) {
        let cur: any = bones[bi];
        let inScene = false;
        let depth = 0;
        while (cur && depth < 128) {
          if (cur === scene) {
            inScene = true;
            break;
          }
          cur = cur.parent;
          depth++;
        }
        if (!inScene) {
          detachedBone = true;
          break;
        }
      }
      if (bones.length === 0 || !hasSkinAttrs) {
        push({
          code: 'TL114',
          severity: 'warning',
          symbol: 'SkinnedMesh',
          nodeName,
          message: `SkinnedMesh${nodeName ? ` '${nodeName}'` : ''} is missing skeleton bones or complete skinIndex/skinWeight attributes and will export as rigid geometry.`,
          hint: 'Bind a THREE.Skeleton via mesh.bind(skeleton) and provide full-length skinIndex + skinWeight BufferAttributes.',
        });
      } else {
        {
          // Three.js applies skinWeight as authored (no renormalization) and
          // collapses zero-weight vertices to the bind-space origin; glTF
          // requires normalized weights, so the export cannot match those.
          const swArr = swAttr.array as ArrayLike<number>;
          const siArr = siAttr.array as ArrayLike<number>;
          let zeroW = 0;
          let unnormW = 0;
          for (let vi = 0; vi < vCnt; vi++) {
            let sum = 0;
            for (let k = 0; k < 4; k++) {
              const w = Number(swArr[vi * 4 + k]);
              const j = Math.floor(Number(siArr[vi * 4 + k]));
              if (Number.isFinite(w) && w > 0 && j >= 0 && j < bones.length) sum += w;
            }
            if (sum <= 1e-8) zeroW++;
            else if (Math.abs(sum - 1) > 1e-3) unnormW++;
          }
          if (zeroW > 0 || unnormW > 0) {
            push({
              code: 'TL114',
              severity: 'warning',
              symbol: 'SkinnedMesh.skinWeight',
              nodeName,
              message: `SkinnedMesh '${nodeName ?? ''}': ${zeroW} zero-weight and ${unnormW} unnormalized skin vertices are normalized on export (Three.js uses raw weights).`,
              hint: 'geometry.normalizeSkinWeights()',
            });
          }
          const si1 = geo?.attributes?.skinIndex1;
          const sw1 = geo?.attributes?.skinWeight1;
          if (si1?.array || sw1?.array) {
            push({
              code: 'TL114',
              severity: 'warning',
              symbol: 'SkinnedMesh.skinIndex1',
              nodeName,
              message: `SkinnedMesh '${nodeName ?? ''}': skinIndex1/skinWeight1 are ignored by Three.js and not exported.`,
            });
          }
        }
        if (bones.length > MAX_BONES_PER_SKIN) {
          push({
            code: 'TL114',
            severity: 'warning',
            symbol: 'SkinnedMesh',
            nodeName,
            message: `SkinnedMesh${nodeName ? ` '${nodeName}'` : ''} has ${bones.length} bones, exceeding MAX_BONES_PER_SKIN (${MAX_BONES_PER_SKIN}); extra bones are clamped.`,
            hint: `Keep skeletons within ${MAX_BONES_PER_SKIN} joints for cross-platform mobile GPU UBO portability.`,
          });
        }
        if (detachedBone) {
          push({
            code: 'TL114',
            severity: 'warning',
            symbol: 'SkinnedMesh',
            nodeName,
            message: `SkinnedMesh${nodeName ? ` '${nodeName}'` : ''} references bones not attached to the scene graph and will export as rigid geometry.`,
            hint: 'Add the root Bone to the SkinnedMesh or Scene (e.g., mesh.add(rootBone) or scene.add(rootBone)).',
          });
        } else {
          seenAuditSkins.add(skel);
          if (seenAuditSkins.size > MAX_SKINS_PER_SCENE) {
            push({
              code: 'TL114',
              severity: 'warning',
              symbol: 'SkinnedMesh',
              nodeName,
              message: `Scene exceeds MAX_SKINS_PER_SCENE (${MAX_SKINS_PER_SCENE}); extra SkinnedMesh${nodeName ? ` '${nodeName}'` : ''} will export as rigid geometry.`,
              hint: `Share skeletons or keep total unique skins <= ${MAX_SKINS_PER_SCENE}.`,
            });
          }
        }
        if (
          obj.bindMode === 'detached' &&
          obj.bindMatrix?.elements?.length === 16 &&
          obj.matrixWorld?.elements?.length === 16
        ) {
          let differs = false;
          for (let k = 0; k < 16; k++) {
            if (Math.abs(obj.bindMatrix.elements[k] - obj.matrixWorld.elements[k]) > 1e-4) {
              differs = true;
              break;
            }
          }
          if (differs) {
            push({
              code: 'TL114',
              severity: 'warning',
              symbol: 'SkinnedMesh',
              nodeName,
              message: `SkinnedMesh${nodeName ? ` '${nodeName}'` : ''} uses bindMode='detached' with a bindMatrix differing from matrixWorld; glTF 2.0 ignores skinned node transforms.`,
              hint: 'Use default bindMode="attached" or move the root Bone instead of transforming the SkinnedMesh node.',
            });
          }
        }
      }
    }

    {
      const mPos = obj.geometry?.morphAttributes?.position;
      if (Array.isArray(mPos) && mPos.length > MAX_MORPH_TARGETS_PER_MESH) {
        const inf = Array.isArray(obj.morphTargetInfluences)
          ? obj.morphTargetInfluences
          : [];
        let droppedActive = 0;
        for (let k = MAX_MORPH_TARGETS_PER_MESH; k < inf.length; k++) {
          if (Math.abs(Number(inf[k]) || 0) > 1e-6) droppedActive++;
        }
        push({
          code: 'TL114',
          severity: 'warning',
          symbol: 'BufferGeometry.morphAttributes',
          nodeName,
          message: `Mesh '${nodeName ?? ''}': ${mPos.length} morph targets, only the first ${MAX_MORPH_TARGETS_PER_MESH} export${droppedActive > 0 ? ` (${droppedActive} dropped targets are active)` : ''}.`,
        });
      }
    }

    const mats: any[] = Array.isArray(obj.material)
      ? obj.material
      : obj.material
        ? [obj.material]
        : [];
    for (const m of mats) {
      if (!m || typeof m !== 'object') continue;
      const mType = String(m.type ?? '');
      if (
        m.isShaderMaterial ||
        m.isRawShaderMaterial ||
        mType === 'ShaderMaterial' ||
        mType === 'RawShaderMaterial'
      ) {
        const sym = m.isRawShaderMaterial || mType === 'RawShaderMaterial'
          ? 'RawShaderMaterial'
          : 'ShaderMaterial';
        const glslFn = getSharedRegistry().glslToTsl;
        const cleanFs = String(m.fragmentShader ?? '')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '')
          .trim();
        const cleanVs = String(m.vertexShader ?? '')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '')
          .trim();
        const hasCustomBody =
          (cleanFs.length > 0 &&
            (/\bgl_FragColor\b/.test(cleanFs) ||
              /\bout\s+(?:(?:highp|mediump|lowp)\s+)?vec4\b/.test(cleanFs) ||
              /\bdiscard\b|\btexture2D\b|\btexture\b|\bdFdx\b|\bdFdy\b|\bwhile\b/.test(
                cleanFs,
              ))) ||
          (cleanVs.length > 0 && /\bgl_Position\b/.test(cleanVs));
        if (glslFn && hasCustomBody) {
          const res = glslFn({
            vertexShader: m.vertexShader,
            fragmentShader: m.fragmentShader,
            uniforms: m.uniforms,
            transparent: Boolean(m.transparent),
            additive: m.blending === 2,
            materialLabel: m.name || nodeName || sym,
            maxSourceChars: securityLimits.maxGlslSourceChars,
            maxUnroll: securityLimits.maxGlslUnroll,
            defines: m.defines,
            rawShader: sym === 'RawShaderMaterial',
            glslVersion: m.glslVersion ?? null,
            ...(sceneHasProceduralAnimate ? {} : {timeUniformNames: []}),
          });
          if (res?.ok) {
            push({
              code: 'TL115',
              severity: 'warning',
              symbol: sym,
              nodeName,
              message: `Transpiled GLSL ${sym}${nodeName ? ` on '${nodeName}'` : ''} to cross-platform THREE.TSL.`,
              hint: 'Author THREE.TSL node materials directly for full live uniform control.',
            });
            const glslNotes: string[] = Array.isArray(res.notes) ? res.notes : [];
            for (let ni = 0; ni < glslNotes.length; ni++) {
              const note = glslNotes[ni];
              push({
                code: 'TL115',
                severity: 'warning',
                symbol: `${sym}.note${ni}`,
                nodeName,
                message: `GLSL ${sym}${nodeName ? ` on '${nodeName}'` : ''}: ${note}`,
                hint: 'Author THREE.TSL node materials directly for exact control.',
              });
            }
            // SHADE-16: name the lossy portable fallbacks that accompany extras.tsl.
            const portableFallbacks =
              (options?.portability ?? 'portable') === 'portable' &&
              options?.bakeStaticShadersToTexture !== false;
            // SHADE-R-8: normalize(mat3(modelMatrix) * normal) is mapped to
            // normalWorld (inverse-transpose); they agree only without
            // non-uniform scale on the mesh or its ancestors.
            if (
              Array.isArray(res.graph?.nodes) &&
              res.graph.nodes.some(
                (n: any) => n?.op === 'builtin' && n?.name === 'normalWorld',
              )
            ) {
              let nonUniform = false;
              for (let a = obj, d = 0; a && d < 256 && !nonUniform; a = a.parent, d++) {
                const s = a.scale;
                if (!s) continue;
                const sx = Math.abs(Number(s.x ?? 1));
                const sy = Math.abs(Number(s.y ?? 1));
                const sz = Math.abs(Number(s.z ?? 1));
                const mx = Math.max(sx, sy, sz);
                if (mx > 0 && Math.min(sx, sy, sz) / mx < 1 - 1e-4) nonUniform = true;
              }
              if (nonUniform) {
                push({
                  code: 'TL115',
                  severity: 'warning',
                  symbol: `${sym}.nonUniformNormal`,
                  nodeName,
                  message: `GLSL ${sym}${nodeName ? ` on '${nodeName}'` : ''} transforms normals with mat3(modelMatrix), which is exported as the world normal (inverse-transpose); with this mesh's non-uniform scale the shading normals differ from Three.js.`,
                  hint: 'Use a uniform scale, bake the scale into the geometry, or author a THREE.TSL node material.',
                });
              }
            }
            if (res.hasPosition) {
              push({
                code: 'TL115',
                severity: 'warning',
                symbol: `${sym}.displacement`,
                nodeName,
                message: `GLSL ${sym}${nodeName ? ` on '${nodeName}'` : ''} vertex displacement is carried only by extras.tsl outputs.position (three-live / Filament runtimes); plain glTF viewers render the undisplaced mesh, and the USDZ UsdPreviewSurface displacement keeps only the component along the normal (RealityKit ignores it).`,
                hint: 'Bake the deformation into geometry (or morph targets) when external viewers must show it.',
              });
            }
            if (portableFallbacks && res.usesTime) {
              push({
                code: 'TL115',
                severity: 'warning',
                symbol: `${sym}.timeFallback`,
                nodeName,
                message: `GLSL ${sym}${nodeName ? ` on '${nodeName}'` : ''} is time-varying; the portable glTF fallback texture/factor is frozen at t = 0.`,
                hint: 'Viewers that evaluate extras.tsl animate it; others show the first frame.',
              });
            }
            const reach = res.validated?.fragmentReachable;
            const viewDependent =
              Array.isArray(res.graph?.nodes) &&
              res.graph.nodes.some(
                (n: {op?: string; name?: string}, i: number) =>
                  (!reach || reach[i] === 1) &&
                  ((n.op === 'builtin' && n.name !== 'uv' && n.name !== 'time') ||
                    n.op === 'fresnel' ||
                    n.op === 'triplanar' ||
                    n.op === 'bumpFromHeight'),
              );
            if (portableFallbacks && viewDependent) {
              push({
                code: 'TL115',
                severity: 'warning',
                symbol: `${sym}.probeFallback`,
                nodeName,
                message: `GLSL ${sym}${nodeName ? ` on '${nodeName}'` : ''} depends on view direction / normals / position; the portable glTF fallback averages it into a single baseColorFactor.`,
                hint: 'Viewers that evaluate extras.tsl render it exactly; others show the hemisphere-averaged color.',
              });
            }
          } else {
            push({
              code: 'TL117',
              severity: 'warning',
              symbol: sym,
              nodeName,
              message: `${sym}${nodeName ? ` on '${nodeName}'` : ''} GLSL could not be transpiled (${res?.stage || 'fragment'} line ${res?.line || 1}, '${res?.construct || 'unknown'}'): ${res?.reason || 'unsupported construct'}. Retained PBR fallback.`,
              hint: 'Use loop-free GLSL (no samplers/dFdx/discard/dynamic loops) or author THREE.TSL directly.',
            });
          }
        } else {
          push({
            code: 'TL112',
            severity: 'warning',
            symbol: sym,
            nodeName,
            message: `${sym}${nodeName ? ` on '${nodeName}'` : ''} cannot compile custom GLSL to Filament or RealityKit (degraded to PBR).`,
            hint: 'Use THREE.TSL loop-free node materials for cross-platform procedural shaders.',
          });
        }
      } else if (
        Object.prototype.hasOwnProperty.call(m, 'onBeforeCompile') &&
        typeof m.onBeforeCompile === 'function'
      ) {
        push({
          code: 'TL112',
          severity: 'warning',
          symbol: 'Material.onBeforeCompile',
          nodeName,
          message: `Custom material.onBeforeCompile hook${nodeName ? ` on '${nodeName}'` : ''} is WebGL-only and ignored during glTF/USDZ export.`,
          hint: 'Use THREE.TSL node materials instead of patching WebGL shader chunks.',
        });
      } else if (m.isMeshToonMaterial || mType === 'MeshToonMaterial') {
        const gmData = m.gradientMap?.image?.data;
        const gmW = Math.floor(Number(m.gradientMap?.image?.width ?? 0));
        const gmH = Math.floor(Number(m.gradientMap?.image?.height ?? 1));
        const gmPx = gmW > 0 && gmH > 0 ? gmW * gmH : 0;
        const gmFmt = Number(m.gradientMap?.format ?? 0);
        const gmCh =
          gmFmt === 1028 || gmFmt === 1021 || gmFmt === 1024 || (gmPx > 0 && gmData?.length === gmPx)
            ? 1
            : gmFmt === 1030 || gmFmt === 1025 || (gmPx > 0 && gmData?.length === gmPx * 2)
              ? 2
              : gmFmt === 1022 || (gmPx > 0 && gmData?.length === gmPx * 3)
                ? 3
                : 4;
        let hasMultiColorGrad = false;
        if (gmData && gmCh >= 3 && gmData.length >= gmCh) {
          const isFloat =
            gmData instanceof Float32Array || gmData instanceof Float64Array;
          const eps = isFloat ? 0.03 : 8;
          for (let gi = 0; gi + 2 < gmData.length; gi += gmCh) {
            const dr = Math.abs(gmData[gi] - gmData[gi + 1]);
            const dg = Math.abs(gmData[gi + 1] - gmData[gi + 2]);
            if (dr > eps || dg > eps) {
              hasMultiColorGrad = true;
              break;
            }
          }
        }
        // SHADE-14: the toon ramp modulates the albedo of a lit material, so
        // the renderer's own Lambert term still applies: always approximate.
        const gmLinear = Number(m.gradientMap?.magFilter ?? 1003) !== 1003;
        // SHADE-R-9: mirror readToonGradientTexels -- without CPU pixel data
        // the default two-tone ramp is exported instead of the gradientMap.
        const gmReadable = Boolean(
          m.gradientMap &&
            gmData &&
            typeof gmData.length === 'number' &&
            gmW > 0 &&
            gmData.length >= gmW * gmCh,
        );
        const toonRamp = gmReadable
          ? 'gradientMap .r texels, nearest-sampled'
          : m.gradientMap
            ? 'two tones 0.7 / 1.0 with the edge at N.L = 0.4, because the gradientMap has no CPU-readable pixel data and is not exported'
            : 'two tones 0.7 / 1.0 with the edge at N.L = 0.4';
        push({
          code: 'TL113',
          severity: 'warning',
          symbol: 'MeshToonMaterial',
          nodeName,
          message: `MeshToonMaterial${nodeName ? ` on '${nodeName}'` : ''} is approximated: the Three.js gradient ramp (${toonRamp}) of a single key light modulates the albedo of a lit PBR material${gmReadable && hasMultiColorGrad ? '; multi-color gradientMap channels other than red are ignored' : ''}${sceneLightCount > 1 ? '; additional lights do not use the ramp' : ''}${gmReadable && gmLinear ? '; linear gradientMap filtering is sampled as nearest' : ''}.`,
          hint: 'Use THREE.TSL for exact cel shading.',
        });
      } else if (m.isMeshNormalMaterial || mType === 'MeshNormalMaterial') {
        push({
          code: 'TL113',
          severity: 'warning',
          symbol: 'MeshNormalMaterial',
          nodeName,
          message: `MeshNormalMaterial${nodeName ? ` on '${nodeName}'` : ''} is approximated with world-space normals (Three.js shows view-space normals, which glTF/USDZ cannot express); the portable COLOR_0 fallback bakes the static world-space normal color.`,
          hint: 'Use a THREE.TSL node material for camera-dependent normal visualisation.',
        });
      } else if (NON_PBR_MATERIAL_TYPES.has(mType)) {
        push({
          code: 'TL113',
          severity: 'warning',
          symbol: mType,
          nodeName,
          message: `${mType}${nodeName ? ` on '${nodeName}'` : ''} has no glTF/USDZ PBR equivalent; lowered to MeshStandardMaterial.`,
          hint: 'Use MeshStandardMaterial, MeshPhysicalMaterial, or MeshBasicMaterial for consistent cross-platform shading.',
        });
      }

      for (const slot of TEXTURE_SLOTS) {
        const tex = m[slot];
        if (!tex || typeof tex !== 'object') continue;
        for (const [flag, sym] of UNSUPPORTED_TEXTURE_FLAGS) {
          if (tex[flag] || tex.type === sym) {
            const ktxAudit = flag === 'isCompressedTexture' ? extractKtx2Info(tex) : null;
            if (ktxAudit) {
              const issue = ktx2BasisuIssue(ktxAudit);
              if (issue) {
                push({
                  code: 'TL114',
                  severity: 'warning',
                  symbol: 'KTX2',
                  nodeName,
                  message: `KTX2 texture on '${slot}'${nodeName ? ` of '${nodeName}'` : ''} is not a valid KHR_texture_basisu payload (${issue}); it is skipped${ktx2HasFallback(tex) ? ' and only its fallback image is exported' : ''}.`,
                  hint: 'Encode with Basis Universal (ETC1S/BasisLZ or UASTC), 2D, dimensions multiples of 4, 1 or full mip levels.',
                });
              } else if (!ktx2HasFallback(tex)) {
                push({
                  code: 'TL114',
                  severity: 'warning',
                  symbol: 'KHR_texture_basisu.required',
                  nodeName,
                  message: `KTX2 texture on '${slot}'${nodeName ? ` of '${nodeName}'` : ''} has no PNG/JPEG fallback, so KHR_texture_basisu is listed in extensionsRequired; viewers without Basis Universal support will refuse the asset.`,
                  hint: 'Provide userData.fallbackDataUri or userData.fallbackRgba for universal viewers.',
                });
              }
              continue;
            }
            push({
              code: 'TL114',
              severity: 'warning',
              symbol: sym,
              nodeName,
              message: `${sym} on '${slot}'${nodeName ? ` of '${nodeName}'` : ''} cannot be embedded in standard glTF/USDZ.`,
              hint: 'Use 2D THREE.DataTexture, THREE.CanvasTexture, THREE.ProceduralTextures, or KTX2 bytes in CompressedTexture.',
            });
          }
        }
        if (
          tex.isCanvasTexture &&
          !tex.userData?.__tlProceduralRecipe &&
          typeof tex.userData?.sourceUri !== 'string' &&
          !(tex.image && typeof tex.image === 'object' && (tex.image.data || tex.image._data)) &&
          typeof tex.image?.toDataURL !== 'function' &&
          typeof tex.source !== 'string'
        ) {
          push({
            code: 'TL114',
            severity: 'warning',
            symbol: 'CanvasTexture',
            nodeName,
            message: `CanvasTexture on '${slot}'${nodeName ? ` of '${nodeName}'` : ''} has no rasterized pixel buffer or data URI in headless mode.`,
            hint: 'Use THREE.DataTexture or THREE.ProceduralTextures for deterministic headless textures.',
          });
        }
      }
    }

    // Surface per-node / per-geometry kit option diagnostics (`TL210`/`TL211`)
    // attached at construction time without leaking across separate scenes.
    const kitDiagsSources = [obj.__tlKitDiags, obj.geometry?.__tlKitDiags];
    for (const src of kitDiagsSources) {
      if (!Array.isArray(src)) continue;
      for (const kd of src) {
        if (kd && (kd.code === 'TL210' || kd.code === 'TL211')) {
          push({
            code: kd.code,
            severity: 'warning',
            symbol: kd.symbol,
            nodeName,
            message: kd.message,
            hint: kd.hint,
          });
        }
      }
    }

    // Surface malformed `userData.xr` diagnostics (`TL202` array/tap shapes and,
    // when the full schema validator is registered, warning-level `TL201` keys).
    const rawXr = obj.userData?.xr;
    const xrLabel = nodeName || 'node';
    const validateXr = getSharedRegistry().validateXRTraits;
    const hasFullXrValidator = typeof validateXr === 'function';
    if (rawXr && typeof rawXr === 'object') {
      if (hasFullXrValidator) {
        for (const xd of validateXr(rawXr, xrLabel)) {
          if (
            xd.severity !== 'info' &&
            (xd.code === 'TL201' || xd.code === 'TL202')
          ) {
            push({
              code: xd.code,
              severity: 'warning',
              nodeName: xd.node ?? nodeName,
              message: xd.message,
              hint: xd.hint,
            });
          }
        }
      } else {
        if (rawXr.tap !== undefined) {
          push({
            code: 'TL202',
            severity: 'warning',
            symbol: 'xr.tap',
            nodeName,
            message: `userData.xr.tap on node '${xrLabel}' is not a supported trait.`,
            hint: "Use node.userData.interactivity = { onSelect: [{ action: 'toggleTransform', ... }] } instead of userData.xr.tap.",
          });
        }
        if (Array.isArray(rawXr.explode)) {
          push({
            code: 'TL202',
            severity: 'warning',
            symbol: 'xr.explode',
            nodeName,
            message: `userData.xr.explode on node '${xrLabel}' must be an object, not an array.`,
            hint: 'Use explode: { offset: [x, y, z] } or explode: { direction: [x, y, z], distance } instead of an array.',
          });
        }
        if (Array.isArray(rawXr.dimensions)) {
          push({
            code: 'TL202',
            severity: 'warning',
            symbol: 'xr.dimensions',
            nodeName,
            message: `userData.xr.dimensions on node '${xrLabel}' must be an object, not an array.`,
            hint: "Use dimensions: { unit: 'mm', points: [{ from: [x, y, z], to: [x, y, z], label }] } instead of an array.",
          });
        }
      }
    }
    validateNodeMaterialUvs(
      obj,
      xrLabel,
      (code, message, hint) =>
        push({code, severity: 'warning', nodeName, message, hint}),
      !hasFullXrValidator,
    );

    if (Array.isArray(obj.children)) {
      for (let i = obj.children.length - 1; i >= 0; i--) {
        stack.push(obj.children[i]);
      }
    }
  }

  // Flag oversized animate(t) / rAF bake budgets (`duration * fps + 1 > MAX_BAKE_STEPS`)
  // unless animation baking is explicitly disabled.
  if (options?.bakeAnimations !== false) {
    const hasAnimFn = resolveProceduralAnimate(scene, options) !== null;
    if (hasAnimFn) {
      const ud = scene.userData ?? {};
      const dur = Math.max(
        0.01,
        Math.min(60.0, finUsd(options?.duration ?? ud.animationDuration, 4.0)),
      );
      const fps = Math.max(
        1,
        Math.min(120, finUsd(options?.fps ?? ud.animationFps, 15)),
      );
      const rawSteps = Math.max(2, Math.round(dur * fps) + 1);
      if (rawSteps > MAX_BAKE_STEPS) {
        push({
          code: 'TL114',
          severity: 'warning',
          symbol: 'animate.bakeSteps',
          message: `Animation baking clamped from ${rawSteps} to ${MAX_BAKE_STEPS} steps (duration=${dur}s, fps=${fps}).`,
          hint: `Keep duration * fps + 1 <= ${MAX_BAKE_STEPS} (e.g., 9s @ 30fps or 19s @ 15fps) or pass { bakeAnimations: false } for static snapshots.`,
        });
      }
    }
  }
  return out;
}

/**
 * SHADE-12 / ANIM-9: Three.js defines `RectAreaLight.power = L * w * h * PI`
 * and `SpotLight.power = PI * I`, so the flux-matched KHR_lights_punctual spot
 * intensity (candela) is `I = L * w * h` -- also the on-axis luminous
 * intensity of a Lambertian rectangular emitter. Returns the factor applied to
 * `light.intensity` (1 for every other light type).
 */
// tslint:disable-next-line:no-any Dynamic Three.js light objects.
function rectAreaSpotFactor(light: any): number {
  if (!light || !(light.isRectAreaLight || light.type === 'RectAreaLight')) return 1;
  const w = Math.max(1e-3, finUsd(light.width, 10));
  const h = Math.max(1e-3, finUsd(light.height, 10));
  return w * h;
}

function srgbCh(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function parsePlainRgb(
  v: unknown,
  fb: [number, number, number],
): [number, number, number] {
  if (v && typeof v === 'object' && 'r' in v) {
    const c = v as {r?: unknown; g?: unknown; b?: unknown};
    return [finUsd(c.r, fb[0]), finUsd(c.g, fb[1]), finUsd(c.b, fb[2])];
  }
  let n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : NaN;
  if (typeof v === 'string' && v.trim()[0] === '#') {
    let h = v.trim().slice(1);
    if (h.length === 3 || h.length === 4) {
      h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    } else if (h.length === 8) {
      h = h.slice(0, 6);
    }
    if (h.length === 6 && /^[0-9a-fA-F]{6}$/.test(h)) n = Number(`0x${h}`);
  }
  return Number.isFinite(n)
    ? [
        srgbCh(((n >> 16) & 255) / 255),
        srgbCh(((n >> 8) & 255) / 255),
        srgbCh((n & 255) / 255),
      ]
    : fb;
}

function toSafeExtrasJson(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  let budget = 20000;
  let autoId = 0;
  const seen = new Set<object>();
  const copy = (v: unknown, d: number): unknown => {
    if (--budget < 0 || d > 32) return undefined;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
    if (typeof v !== 'object') return undefined;
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.children) && o.position && o.quaternion) {
      return (
        (typeof o.name === 'string' && o.name) ||
        (o.name = `Node_ref_${++autoId}`)
      );
    }
    if (typeof o.applyMatrix4 === 'function' && typeof o.x === 'number') {
      return [finUsd(o.x, 0), finUsd(o.y, 0), finUsd(o.z, 0)];
    }
    if (typeof o.getHex === 'function') {
      return `#${Number((o.getHex as () => unknown)())
        .toString(16)
        .padStart(6, '0')}`;
    }
    if (seen.has(o)) return undefined;
    seen.add(o);
    if (Array.isArray(o)) {
      const arrOut: unknown[] = [];
      for (const x of o) arrOut.push(copy(x, d + 1) ?? null);
      seen.delete(o);
      return arrOut;
    }
    const objOut: Record<string, unknown> = {};
    for (const k of Object.keys(o)) {
      if (k !== '__proto__' && k !== 'prototype' && k !== 'constructor') {
        const c = copy(o[k], d + 1);
        if (c !== undefined) objOut[k] = c;
      }
    }
    seen.delete(o);
    return objOut;
  };
  const res = copy(value, 0) as Record<string, unknown> | undefined;
  return res && Object.keys(res).length > 0 ? res : undefined;
}

function assertFloatAttr(raw: unknown): ArrayLike<number> {
  if (
    raw instanceof Float32Array ||
    raw instanceof Float64Array ||
    Array.isArray(raw)
  ) {
    return raw;
  }
  throw new Error('Geometry attribute must be a Float32Array or Float64Array');
}

// Native Rust TypedArray fast paths (tree-shaken out of Web viewer bundles).
type NativeSanitizeF32Fn = (
  arr: Float32Array,
  count: number,
  comps: number,
  mode: number,
) => Float32Array;
type NativeValidateIndicesFn = (
  arr: Uint16Array | Uint32Array,
  count: number,
  vertexCount: number,
) => number;
type NativeDecomposeMat4BatchFn = (
  arr: Float32Array,
  count: number,
) => Float32Array;

function callNativeSanitizeF32(
  src: Float32Array,
  count: number,
  comps: number,
  mode: number,
): Float32Array | null {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    // tslint:disable-next-line:no-any Native hook injected on globalThis by host compiler.
    const fn = (globalThis as Record<string, any>)[
      '__three_live_native_sanitize_f32__'
    ] as NativeSanitizeF32Fn | undefined;
    if (typeof fn === 'function') {
      const res = fn(src, count, comps, mode);
      if (res && res.length >= 8) return res;
    }
  }
  return null;
}

function callNativeValidateIndices(
  src: Uint16Array | Uint32Array,
  count: number,
  vertexCount: number,
): number {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    // tslint:disable-next-line:no-any Native hook injected on globalThis by host compiler.
    const fn = (globalThis as Record<string, any>)[
      '__three_live_native_validate_indices__'
    ] as NativeValidateIndicesFn | undefined;
    if (typeof fn === 'function') {
      const res = fn(src, count, vertexCount);
      if (typeof res === 'number' && res >= 0 && res < 0xffffffff) return res;
    }
  }
  return 0xffffffff;
}

function callNativeDecomposeMat4Batch(
  src: Float32Array,
  count: number,
): Float32Array | null {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    // tslint:disable-next-line:no-any Native hook injected on globalThis by host compiler.
    const fn = (globalThis as Record<string, any>)[
      '__three_live_native_decompose_mat4_batch__'
    ] as NativeDecomposeMat4BatchFn | undefined;
    if (typeof fn === 'function') {
      const res = fn(src, count);
      if (res && res.length >= count * 10) return res;
    }
  }
  return null;
}

function sanitizeF32(raw: unknown, count: number, comps: number): Float32Array {
  const src = assertFloatAttr(raw);
  const n = count * comps;
  if (src instanceof Float32Array && src.length >= n) {
    const nat = callNativeSanitizeF32(src, count, comps, 0);
    if (nat) {
      return nat[0] === 0
        ? src.length === n
          ? src
          : src.subarray(0, n)
        : nat.subarray(8, 8 + n);
    }
    let ok = true;
    for (let i = 0; i < n; i++) {
      const v = src[i]!;
      if (v - v !== 0) {
        ok = false;
        break;
      }
    }
    if (ok) return src.length === n ? src : src.subarray(0, n);
  }
  const out = new Float32Array(n);
  for (let i = 0, lim = Math.min(n, src.length); i < lim; i++) {
    const v = Number(src[i]);
    out[i] = v - v === 0 ? v : 0;
  }
  return out;
}

const clampUsd = (v: unknown, lo: number, hi: number, fb: number): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.max(lo, Math.min(hi, v))
    : fb;

// tslint:disable-next-line:no-any
function readAudioEmitter(xr: any): {
  ae: Record<string, any>;
  src?: string;
  preset?: string;
  volume: number;
  loop: boolean;
  isGlobal: boolean;
} | null {
  const raw =
    xr?.audioEmitter ??
    xr?.spatialAudio ??
    (typeof xr?.audio === 'object' &&
    xr.audio &&
    ('preset' in xr.audio ||
      'distanceModel' in xr.audio ||
      'coneInnerAngle' in xr.audio ||
      'maxDistance' in xr.audio ||
      'volume' in xr.audio)
      ? xr.audio
      : typeof xr?.audio === 'string' &&
          /^(hum|reactor|wind|beacon|geiger|chimeLoop|machinery|water)$/.test(
            xr.audio,
          )
        ? {preset: xr.audio}
        : undefined);
  if (!raw || (typeof raw === 'object' && raw.enabled === false)) return null;
  const ae = typeof raw === 'string' ? {preset: raw} : raw;
  const rawSrc = typeof ae.src === 'string' ? ae.src.trim() : '';
  const src =
    rawSrc &&
    !/[\x00-\x20\\%@]/.test(rawSrc) &&
    (/^https:\/\/[^/]/i.test(rawSrc) ||
      (!rawSrc.startsWith('//') &&
        !rawSrc.includes('..') &&
        !rawSrc.includes(':')))
      ? rawSrc
      : undefined;
  const preset = typeof ae.preset === 'string' ? ae.preset : undefined;
  if (!src && !preset) return null;
  return {
    ae,
    src,
    preset,
    volume: clampUsd(ae.volume, 0, 2, 0.6),
    loop: typeof ae.loop === 'boolean' ? ae.loop : true,
    isGlobal: ae.type === 'global' || ae.positional === false,
  };
}

/**
 * Pack key of the AI texture (B5) currently applied to `obj`'s material, or
 * null when it shows a preset, a plain color, or an author-set map. Exporters
 * record it as `extras.xr.material.textureKey`, so tools can tell an AI albedo
 * from its preset fallback.
 */
// tslint:disable-next-line:no-any Dynamic Object3D.
export function aiTextureKeyOf(obj: any): string | null {
  const mat = Array.isArray(obj?.material) ? obj.material[0] : obj?.material;
  const map = mat?._presetMaps?.map;
  if (!map || map !== mat.map) return null;
  const m = /^ai_([0-9a-f]{16})_albedo$/.exec(String(map.name ?? ''));
  return m ? m[1] : null;
}

/** Copy of `xr` with `material.textureKey` set when an AI texture is applied. */
export function withAITextureKey<T>(xr: T, obj: unknown): T {
  const key = aiTextureKeyOf(obj);
  // tslint:disable-next-line:no-any Untyped trait bag.
  const mat = (xr as any)?.material;
  if (!key || !mat || typeof mat !== 'object' || Array.isArray(mat)) return xr;
  return {...xr, material: {...mat, textureKey: key}};
}

/**
 * Serializes a Three.js Scene into in-memory GLBData ({ gltf, bin }) for WebGL2 rendering.
 * Automatically preserves `userData.xr` traits in `node.extras.xr` and bakes `animate(time)`
 * callbacks into standard glTF 2.0 animation tracks when present.
 */
export function sceneToCanvas3D(
  scene: Scene,
  options?: ConvertAnimOptions,
): GLBData {
  return serializeScene(scene, options)[0];
}

function serializeScene(
  scene: Scene,
  options?: ConvertAnimOptions,
): [GLBData, Object3D[]] {
  const loweringDiags = auditSceneForLowering(scene, options);
  lastConversionDiagnostics = loweringDiags;
  const sceneHasProceduralAnimate =
    resolveProceduralAnimate(scene, {...options, bakeAnimations: true}) !== null;
  if (options?.diagnosticsOut) {
    options.diagnosticsOut.push(...loweringDiags);
  }
  // Pre-scan node hierarchy iteratively so oversized hierarchies fail fast
  // before `updateMatrixWorld`, and skip matrix math when no lights/helpers exist.
  let needsMatrixWorld = false;
  {
    const counted = new Set<object>([scene]);
    const pending: unknown[] = Array.isArray(scene.children)
      ? [...scene.children]
      : [];
    let count = 0;
    while (pending.length > 0) {
      const n = pending.pop();
      if (!n || typeof n !== 'object' || counted.has(n)) continue;
      counted.add(n);
      const maxSceneNodes = securityLimits.maxMeshes * 4;
      if (++count > maxSceneNodes) {
        throw new Error(
          `Scene exceeds maximum allowed nodes (${count}/${maxSceneNodes})`,
        );
      }
      const anyN = n as Record<string, unknown>;
      if (
        anyN.isLight ||
        (anyN.color && anyN.intensity !== undefined) ||
        typeof anyN._bakeAuthorGeometry === 'function'
      ) {
        needsMatrixWorld = true;
      }
      if (Array.isArray(anyN.children)) {
        for (let i = 0; i < anyN.children.length; i++) {
          pending.push(anyN.children[i]);
        }
      }
    }
  }
  if (needsMatrixWorld) {
    scene.updateMatrixWorld?.(true);
  }
  let binBuf = new Uint8Array(65536);
  let byteOffset = 0;
  let totalMeshes = 0;
  let totalVertices = 0;
  let totalIndices = 0;
  const bufferViews: any[] = [];
  const accessors: any[] = [];
  const meshes: any[] = [];
  const nodes: any[] = [];
  const quantizeGlb = options?.compress === 'quantize';
  const emitRawImages = Boolean(options?.rawImages);
  const deferProcedural = options?.proceduralTextures === 'defer';
  const deferredRecipeKeys = new Set<string>();
  let warnedDeferredCap = false;
  const nodeExtensionsUsed = new Set<string>();
  const nodeExtensionsRequired = new Set<string>();
  const nodeObjects: Object3D[] = [];
  const nodeMorphCounts: number[] = [];
  const materials: any[] = [];
  const materialObjects: Array<Material | null> = [];
  const matMap = new Map<Material, number>();
  // SHADE-R-2: GLSL uniforms already mapped to the TSL time builtin per material.
  const glslTimeUniformsByMat = new Map<number, readonly string[]>();
  let defaultMatIdx: number | null = null;
  const images: Array<Record<string, unknown>> = [];
  const rawImagesOut: Array<{width: number; height: number; data: Uint8Array} | undefined> = [];
  const rawImageCache = new Map<unknown, Map<string, number>>();
  let rawImageBytes = 0;
  const samplers: Array<Record<string, number>> = [];
  const textures: Array<Record<string, unknown>> = [];
  const ktx2ImageLookup = new Map<string, Array<{bytes: Uint8Array; imgIdx: number}>>();
  // Pre-scan first DirectionalLight world direction for MeshToonMaterial TSL preset lowering.
  let primaryLightDir: [number, number, number] = [0.5, 0.8, 0.4];
  {
    const dirSeen = new Set<object>();
    const dirStack: any[] = [scene];
    while (dirStack.length > 0) {
      const o = dirStack.pop();
      if (!o || typeof o !== 'object' || dirSeen.has(o)) continue;
      dirSeen.add(o);
      if (o.isDirectionalLight || o.type === 'DirectionalLight') {
        const me = o.matrixWorld?.elements;
        const px = finUsd(me ? me[12] : o.position?.x, 0.5);
        const py = finUsd(me ? me[13] : o.position?.y, 0.8);
        const pz = finUsd(me ? me[14] : o.position?.z, 0.4);
        const te = o.target?.parent ? o.target?.matrixWorld?.elements : undefined;
        const tx = finUsd(te ? te[12] : o.target?.position?.x, 0);
        const ty = finUsd(te ? te[13] : o.target?.position?.y, 0);
        const tz = finUsd(te ? te[14] : o.target?.position?.z, 0);
        const dx = px - tx;
        const dy = py - ty;
        const dz = pz - tz;
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-6) {
          primaryLightDir = [dx / len, dy / len, dz / len];
        }
        break;
      }
      if (Array.isArray(o.children)) {
        for (let i = o.children.length - 1; i >= 0; i--) dirStack.push(o.children[i]);
      }
    }
  }
  const imageLookup = new Map<string, number>();
  const samplerLookup = new Map<string, number>();
  const textureLookup = new Map<string, number>();
  let bakedShaderTextureCount = 0;
  const maxBakedShaderTextures =
    securityLimits.maxBakedShaderTextures > 0
      ? securityLimits.maxBakedShaderTextures
      : 8;
  const portabilityMode = options?.portability ?? 'portable';
  const bakeStaticShaders =
    options?.bakeStaticShadersToTexture ?? (portabilityMode === 'portable');
  const bakeAuthoredTsl = options?.bakeTslFallbackTextures === true;
  const shaderBakeSize = options?.shaderTextureBakeSize;
  const variantNames: string[] = [];
  const lights: LightGpu[] = [];
  const khrLights: Array<Record<string, unknown>> = [];
  const khrLightObjects: any[] = [];

  function ensureDefaultMaterial(): number {
    if (defaultMatIdx !== null) return defaultMatIdx;
    defaultMatIdx = materials.length;
    materials.push({
      name: 'DefaultMaterial',
      pbrMetallicRoughness: {
        baseColorFactor: [0.8, 0.8, 0.8, 1.0],
        metallicFactor: 0.1,
        roughnessFactor: 0.5,
      },
      doubleSided: true,
    });
    materialObjects.push(null);
    return defaultMatIdx;
  }

  const autoLmTexCoords: Array<{matIdx: number; info: Record<string, unknown>}> = [];

  function serializeMaterial(rawMat: Material): number {
    let matIdx = matMap.get(rawMat);
    if (matIdx !== undefined) return matIdx;
    matIdx = materials.length;
    matMap.set(rawMat, matIdx);
    const m = rawMat as Material & {
      emissive?: {r: number; g: number; b: number} | number | string;
      emissiveIntensity?: number;
      clearcoat?: number;
      clearcoatRoughness?: number;
      sheen?: number;
      sheenColor?: {r: number; g: number; b: number} | number | string;
      sheenRoughness?: number;
      transmission?: number;
      thickness?: number;
      attenuationDistance?: number;
      attenuationColor?: {r: number; g: number; b: number} | number | string;
      ior?: number;
      dispersion?: number;
      iridescence?: number;
      iridescenceIOR?: number;
      doubleSided?: boolean;
    };
    const [r, g, b] = parsePlainRgb(m.color, [1.0, 1.0, 1.0]);
    const opacity = finUsd(m.opacity, 1.0);
    const pbr: Record<string, unknown> = {
      baseColorFactor: [r, g, b, opacity],
      metallicFactor: finUsd(m.metalness, 0.0),
      roughnessFactor: finUsd(m.roughness, 0.5),
    };
    const matExtras: Record<string, unknown> = {};
    const rawMatXr = (rawMat as {userData?: {xr?: unknown}}).userData?.xr;
    const safeMatXr = rawMatXr && typeof rawMatXr === 'object' && !Array.isArray(rawMatXr) ? toSafeExtrasJson(rawMatXr) : undefined;
    if (safeMatXr) matExtras.xr = safeMatXr;
    // `xf` supplies the sampler and UV transform when `t` is a derived URI
    // (packed metallic-roughness or bump-to-normal maps from `_packPbr`).
    const addTex = (
      // tslint:disable-next-line:no-any Texture, URI string, or plain object.
      t: any,
      xf: unknown = t,
    ): Record<string, unknown> | undefined => {
      if (!t) return undefined;
      // KTX2 CompressedTexture pass-through (`KHR_texture_basisu` + optional PNG fallback)
      const ktxInfo = typeof t === 'object' ? extractKtx2Info(t) : null;
      if (ktxInfo) {
        const maxDim = securityLimits.maxTextureDimension;
        // SHADE-13/24: payloads that are not valid KHR_texture_basisu (or
        // exceed the security limits) are skipped (TL114 from the audit) and
        // only the optional PNG/JPEG fallback is exported; never abort.
        const ktxUsable = ktx2BasisuIssue(ktxInfo) === null;
        let ktxImgIdx: number | undefined;
        if (ktxUsable) {
          // Content-addressed deduplication by (byteLength, FNV-1a hash) + byte equality
          let kh = 0x811c9dc5;
          const kb = ktxInfo.bytes;
          const step = Math.max(1, Math.floor(kb.byteLength / 1024));
          for (let i = 0; i < kb.byteLength; i += step) {
            kh = Math.imul(kh ^ kb[i]!, 0x01000193) >>> 0;
          }
          const ktxHashKey = `${kb.byteLength}:${kh}`;
          const ktxBucket = ktx2ImageLookup.get(ktxHashKey);
          if (ktxBucket) {
            for (const entry of ktxBucket) {
              if (entry.bytes.byteLength === kb.byteLength) {
                let eq = true;
                for (let i = 0; i < kb.byteLength; i++) {
                  if (entry.bytes[i] !== kb[i]) {
                    eq = false;
                    break;
                  }
                }
                if (eq) {
                  ktxImgIdx = entry.imgIdx;
                  break;
                }
              }
            }
          }
          if (ktxImgIdx === undefined) {
            if (images.length >= securityLimits.maxTextures) {
              throw new Error(
                `Scene exceeds SECURITY_3D_MAX_TEXTURES (${securityLimits.maxTextures})`,
              );
            }
            if (rawImageBytes + kb.byteLength > securityLimits.maxHeapBytes) {
              throw new Error(
                `KTX2 payload (${rawImageBytes + kb.byteLength} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES (${securityLimits.maxHeapBytes})`,
              );
            }
            rawImageBytes += kb.byteLength;
            const bvIdx = addBufferData(kb, 0);
            ktxImgIdx = images.length;
            images.push({bufferView: bvIdx, mimeType: 'image/ktx2'});
            const nextBucket = ktxBucket ?? [];
            nextBucket.push({bytes: kb, imgIdx: ktxImgIdx});
            if (!ktxBucket) ktx2ImageLookup.set(ktxHashKey, nextBucket);
          }
        }
        // Optional PNG fallback for universal viewers & USDZ (`fallbackDataUri` or `fallbackRgba`)
        let fallbackImgIdx: number | undefined;
        const rawFbUri =
          typeof t.userData?.fallbackDataUri === 'string'
            ? t.userData.fallbackDataUri
            : '';
        const fbUri = rawFbUri.trim();
        const fbRgba = t.userData?.fallbackRgba;
        if (fbUri && /^data:image\/(png|jpeg|jpg|webp)(;|,)/i.test(fbUri)) {
          const maxUriBytes = Math.max(
            6 * 1024 * 1024,
            Math.floor((securityLimits.maxHeapBytes * 3) / 8),
          );
          if (rawFbUri.length > maxUriBytes) {
            throw new Error(
              `Fallback texture URI length (${rawFbUri.length} bytes) exceeds maximum allowed (${maxUriBytes} bytes)`,
            );
          }
          if (rawFbUri.includes('\0')) {
            throw new Error('Fallback texture URI contains null byte');
          }
          if (/^data:image\/png;base64,/i.test(fbUri)) {
            const b64Head = fbUri
              .slice(fbUri.indexOf(',') + 1, fbUri.indexOf(',') + 64)
              .replace(/\s+/g, '');
            if (b64Head.length >= 32) {
              const b64Val = (c: number) =>
                c >= 65 && c <= 90
                  ? c - 65
                  : c >= 97 && c <= 122
                    ? c - 71
                    : c >= 48 && c <= 57
                      ? c + 4
                      : c === 43
                        ? 62
                        : c === 47
                          ? 63
                          : 0;
              const hdr = new Uint8Array(24);
              let hp = 0;
              for (let bi = 0; bi + 3 < 32 && hp < 24; bi += 4) {
                const v =
                  (b64Val(b64Head.charCodeAt(bi)) << 18) |
                  (b64Val(b64Head.charCodeAt(bi + 1)) << 12) |
                  (b64Val(b64Head.charCodeAt(bi + 2)) << 6) |
                  b64Val(b64Head.charCodeAt(bi + 3));
                if (hp < 24) hdr[hp++] = (v >>> 16) & 255;
                if (hp < 24) hdr[hp++] = (v >>> 8) & 255;
                if (hp < 24) hdr[hp++] = v & 255;
              }
              if (
                hdr[12] === 0x49 &&
                hdr[13] === 0x48 &&
                hdr[14] === 0x44 &&
                hdr[15] === 0x52
              ) {
                const pw =
                  ((hdr[16] << 24) | (hdr[17] << 16) | (hdr[18] << 8) | hdr[19]) >>> 0;
                const ph =
                  ((hdr[20] << 24) | (hdr[21] << 16) | (hdr[22] << 8) | hdr[23]) >>> 0;
                if (pw > maxDim || ph > maxDim) {
                  throw new Error(
                    `PNG fallback texture dimensions (${pw}x${ph}) exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxDim})`,
                  );
                }
              }
            }
          }
          let found = imageLookup.get(fbUri);
          if (found === undefined) {
            if (images.length >= securityLimits.maxTextures) {
              throw new Error(
                `Scene exceeds SECURITY_3D_MAX_TEXTURES (${securityLimits.maxTextures})`,
              );
            }
            const estDecoded = Math.ceil((fbUri.length * 3) / 4);
            if (rawImageBytes + estDecoded > securityLimits.maxHeapBytes) {
              throw new Error(
                `Fallback texture URI payload exceeds SECURITY_3D_MAX_HEAP_BYTES (${securityLimits.maxHeapBytes})`,
              );
            }
            rawImageBytes += estDecoded;
            found = images.length;
            images.push({uri: fbUri});
            imageLookup.set(fbUri, found);
          }
          fallbackImgIdx = found;
        } else if (fbRgba && typeof fbRgba === 'object' && fbRgba.data) {
          const fw = Math.floor(Number(fbRgba.width ?? 0));
          const fh = Math.floor(Number(fbRgba.height ?? 0));
          if (fw > maxDim || fh > maxDim) {
            throw new Error(
              `Fallback RGBA texture dimensions (${fw}x${fh}) exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxDim})`,
            );
          }
          const needBytes = fw * fh * 4;
          if (fw > 0 && fh > 0 && fbRgba.data.length >= needBytes) {
            if (rawImageBytes + needBytes > securityLimits.maxHeapBytes) {
              throw new Error(
                `Fallback RGBA payload (${rawImageBytes + needBytes} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES (${securityLimits.maxHeapBytes})`,
              );
            }
            const clampedRgba =
              fbRgba.data instanceof Uint8Array
                ? fbRgba.data.subarray(0, needBytes)
                : Uint8Array.from(
                    {length: needBytes},
                    (_, k) => Number(fbRgba.data[k]) & 0xff,
                  );
            const pngUri = encodeRgbaToPngDataUri(
              clampedRgba,
              fw,
              fh,
              false,
              false,
              maxDim,
            ).uri;
            let found = imageLookup.get(pngUri);
            if (found === undefined) {
              if (images.length >= securityLimits.maxTextures) {
                throw new Error(
                  `Scene exceeds SECURITY_3D_MAX_TEXTURES (${securityLimits.maxTextures})`,
                );
              }
              rawImageBytes += needBytes;
              found = images.length;
              images.push({uri: pngUri});
              imageLookup.set(pngUri, found);
            }
            fallbackImgIdx = found;
          }
        }
        const wraps = xf as {wrapS?: unknown; wrapT?: unknown} | null;
        const wrapS = glWrap(wraps?.wrapS);
        const wrapT = glWrap(wraps?.wrapT);
        const sampKey = `${wrapS},${wrapT}`;
        let sampIdx = samplerLookup.get(sampKey);
        if (sampIdx === undefined) {
          sampIdx = samplers.length;
          samplers.push({magFilter: 9729, minFilter: 9987, wrapS, wrapT});
          samplerLookup.set(sampKey, sampIdx);
        }
        if (!ktxUsable && fallbackImgIdx === undefined) return undefined;
        const texKey = `ktx2|${ktxImgIdx ?? -1}|${fallbackImgIdx ?? -1}|${sampIdx}`;
        let texIdx = textureLookup.get(texKey);
        if (texIdx === undefined) {
          const maxGltfTex = securityLimits.maxTextures * 4;
          if (textures.length >= maxGltfTex) {
            throw new Error(
              `Scene exceeds ${maxGltfTex} glTF textures (image + wrap pairs)`,
            );
          }
          texIdx = textures.length;
          textures.push({
            sampler: sampIdx,
            ...(fallbackImgIdx !== undefined ? {source: fallbackImgIdx} : {}),
            ...(ktxUsable ? {extensions: {KHR_texture_basisu: {source: ktxImgIdx}}} : {}),
          });
          textureLookup.set(texKey, texIdx);
        }
        if (ktxUsable) {
          nodeExtensionsUsed.add('KHR_texture_basisu');
          // PARITY-10 / SHADE-13: without a fallback `source` the extension
          // MUST be listed in extensionsRequired (KHR_texture_basisu spec).
          if (fallbackImgIdx === undefined) nodeExtensionsRequired.add('KHR_texture_basisu');
        }
        const info: Record<string, unknown> = {index: texIdx};
        const uvXform = textureTransformOf(xf);
        if (uvXform) {
          info.extensions = {KHR_texture_transform: uvXform};
          nodeExtensionsUsed.add('KHR_texture_transform');
        }
        return info;
      }
      let rawImgIdx: number | undefined;
      const userSourceUri =
        typeof t === 'object' &&
        typeof t.userData?.sourceUri === 'string' &&
        t.userData.sourceUri.length > 0
          ? t.userData.sourceUri
          : '';
      const isAutoDataUri = Boolean(
        userSourceUri && typeof t === 'object' && t._autoEncodedUri === userSourceUri,
      );
      const hasExplicitUri =
        typeof t === 'string' ||
        (typeof t === 'object' &&
          (Boolean(t._ms) ||
            (Boolean(userSourceUri) && !isAutoDataUri) ||
            typeof t.image === 'string'));
      if (
        emitRawImages &&
        !hasExplicitUri &&
        typeof t === 'object' &&
        t.image &&
        typeof t.image === 'object'
      ) {
        const img = t.image;
        const maxTexDim = securityLimits.maxTextureDimension;
        const getCachedRaw = (key: string): number | undefined =>
          rawImageCache.get(img)?.get(key);
        const setCachedRaw = (key: string, idx: number): void => {
          let sub = rawImageCache.get(img);
          if (!sub) {
            sub = new Map<string, number>();
            rawImageCache.set(img, sub);
          }
          sub.set(key, idx);
        };
        if (
          (img._data instanceof Uint8Array || img._data instanceof Uint8ClampedArray) &&
          Number.isInteger(img._bw) &&
          Number.isInteger(img._bh) &&
          img._bw > 0 &&
          img._bh > 0 &&
          img._bw <= maxTexDim &&
          img._bh <= maxTexDim &&
          img._data.byteLength >= img._bw * img._bh * 4
        ) {
          const w = Number(img.width ?? img._bw);
          const h = Number(img.height ?? img._bh);
          if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
            return undefined;
          }
          if (w > maxTexDim || h > maxTexDim) {
            throw new Error(
              `Texture dimensions exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxTexDim})`,
            );
          }
          // VirtualCanvas._data is already top-down (matching HTMLCanvasElement and
          // VirtualCanvas.toDataURL -> glTF top-left origin), so default flipY=true
          // copies rows in order and only explicit flipY=false vertically inverts.
          const invertCanvasY = t.flipY === false;
          const curVer = Number(img._ver ?? 0);
          const cacheKey = `vc|${invertCanvasY ? 1 : 0}|${curVer}`;
          let cached = getCachedRaw(cacheKey);
          if (cached === undefined) {
            const maxTextures = securityLimits.maxTextures;
            if (images.length >= maxTextures) {
              throw new Error(
                `Scene exceeds SECURITY_3D_MAX_TEXTURES (${maxTextures})`,
              );
            }
            const bw = img._bw as number;
            const bh = img._bh as number;
            const rowBytes = bw * 4;
            const byteLen = bh * rowBytes;
            if (rawImageBytes + byteLen > securityLimits.maxHeapBytes) {
              throw new Error(
                `Raw texture payload (${rawImageBytes + byteLen} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES (${securityLimits.maxHeapBytes})`,
              );
            }
            rawImageBytes += byteLen;
            const copy = new Uint8Array(byteLen);
            if (invertCanvasY) {
              for (let y = 0; y < bh; y++) {
                const srcOff = (bh - 1 - y) * rowBytes;
                copy.set(img._data.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
              }
            } else {
              copy.set(img._data.subarray(0, byteLen));
            }
            cached = images.length;
            images.push({
              mimeType: 'image/png',
              extras: {threeLiveRawImage: true},
            });
            rawImagesOut[cached] = {width: bw, height: bh, data: copy};
            setCachedRaw(cacheKey, cached);
          }
          rawImgIdx = cached;
        } else if (
          img.data &&
          typeof img.data.length === 'number' &&
          img.data.length > 0 &&
          !t.isData3DTexture &&
          !t.isDataArrayTexture &&
          !t.isCompressedTexture
        ) {
          const w = Math.floor(Number(img.width ?? 0));
          const h = Math.floor(Number(img.height ?? 0));
          if (w > maxTexDim || h > maxTexDim) {
            throw new Error(
              `Texture dimensions exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxTexDim})`,
            );
          }
          if (w > 0 && h > 0) {
            const buf = img.data as ArrayLike<number>;
            const nPx = w * h;
            const f = Number(t.format) || 1023;
            const ch =
              f === 1021 || f === 1024 || f === 1028 || buf.length === nPx
                ? 1
                : f === 1025 || f === 1030 || buf.length === nPx * 2
                  ? 2
                  : f === 1022 || buf.length === nPx * 3
                    ? 3
                    : 4;
            if (buf.length < nPx * ch) {
              return undefined;
            }
            const flipY = Boolean(t.flipY);
            const curVer = Number(t._sig ?? 0);
            const typeKey = Number(t.type ?? 0);
            const cacheKey = `dt|${flipY ? 1 : 0}|${f}|${typeKey}|${w}x${h}|${curVer}`;
            // Only cache SafeDataTexture instances that track mutations via `_sig` > 0.
            const canCache = curVer > 0;
            const cachedRaw = canCache ? getCachedRaw(cacheKey) : undefined;
            if (cachedRaw !== undefined) {
              rawImgIdx = cachedRaw;
            } else {
              const maxTextures = securityLimits.maxTextures;
              if (images.length >= maxTextures) {
                throw new Error(
                  `Scene exceeds SECURITY_3D_MAX_TEXTURES (${maxTextures})`,
                );
              }
              const byteLen = nPx * 4;
              if (rawImageBytes + byteLen > securityLimits.maxHeapBytes) {
                throw new Error(
                  `Raw texture payload (${rawImageBytes + byteLen} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES (${securityLimits.maxHeapBytes})`,
                );
              }
              rawImageBytes += byteLen;
              const isFloat =
                t.type === 1015 ||
                t.type === 1016 ||
                buf instanceof Float32Array ||
                buf instanceof Float64Array;
              const toByte = (v: number): number => {
                if (!Number.isFinite(v)) return 0;
                const x = isFloat ? v * 255 : v;
                return x > 0 ? (x < 255 ? (x + 0.5) | 0 : 255) : 0;
              };
              const rgba = new Uint8Array(byteLen);
              if (
                !isFloat &&
                ch === 4 &&
                f !== 1021 &&
                f !== 1025 &&
                f !== 1030 &&
                (buf instanceof Uint8Array || buf instanceof Uint8ClampedArray) &&
                buf.length >= byteLen &&
                !flipY
              ) {
                rgba.set(buf.subarray(0, byteLen));
              } else {
                for (let py = 0; py < h; py++) {
                  const dstY = flipY ? h - 1 - py : py;
                  for (let px = 0; px < w; px++) {
                    const srcPx = py * w + px;
                    const o = (dstY * w + px) * 4;
                    const i = srcPx * ch;
                    const r = f === 1021 ? 255 : toByte(buf[i] ?? 0);
                    rgba[o] = r;
                    rgba[o + 1] = ch >= 3 || f === 1030 ? toByte(buf[i + 1] ?? 0) : r;
                    rgba[o + 2] = ch >= 3 ? toByte(buf[i + 2] ?? 0) : f === 1030 ? 0 : r;
                    rgba[o + 3] =
                      ch === 4
                        ? toByte(buf[i + 3] ?? 255)
                        : f === 1021
                          ? toByte(buf[i] ?? 255)
                          : f === 1025
                            ? toByte(buf[i + 1] ?? 255)
                            : 255;
                  }
                }
              }
              rawImgIdx = images.length;
              images.push({
                mimeType: 'image/png',
                extras: {threeLiveRawImage: true},
              });
              rawImagesOut[rawImgIdx] = {width: w, height: h, data: rgba};
              if (canCache) setCachedRaw(cacheKey, rawImgIdx);
            }
          }
        }
      }
      let raw =
        rawImgIdx !== undefined
          ? ''
          : typeof t === 'string'
            ? t
            : typeof t.source === 'string'
              ? t.source
              : typeof t.userData?.sourceUri === 'string'
                ? t.userData.sourceUri
                : typeof t.image === 'string'
                  ? t.image
                  : '';
      if (rawImgIdx === undefined && !raw && typeof t === 'object' && t.image && typeof t.image === 'object') {
        const img = t.image;
        const maxTexDim = securityLimits.maxTextureDimension;
        if (typeof img.toDataURL === 'function') {
          const w = Number(img.width ?? 0);
          const h = Number(img.height ?? 0);
          if (w > maxTexDim || h > maxTexDim) {
            throw new Error(
              `Texture dimensions exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxTexDim})`,
            );
          }
          try {
            raw = String(img.toDataURL('image/png') || '');
          } catch {
            raw = '';
          }
        } else if (
          img.data &&
          typeof img.data.length === 'number' &&
          img.data.length > 0 &&
          !t.isData3DTexture &&
          !t.isDataArrayTexture &&
          !t.isCompressedTexture
        ) {
          const w = Math.floor(Number(img.width ?? 0));
          const h = Math.floor(Number(img.height ?? 0));
          if (w > maxTexDim || h > maxTexDim) {
            throw new Error(
              `Texture dimensions exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxTexDim})`,
            );
          }
          if (w > 0 && h > 0) {
            const buf = img.data as ArrayLike<number>;
            const nPx = w * h;
            const f = Number(t.format) || 1023;
            const ch =
              f === 1021 || f === 1024 || f === 1028 || buf.length === nPx
                ? 1
                : f === 1025 || f === 1030 || buf.length === nPx * 2
                  ? 2
                  : f === 1022 || buf.length === nPx * 3
                    ? 3
                    : 4;
            if (buf.length >= nPx * ch) {
              const isFloat =
                t.type === 1015 ||
                t.type === 1016 ||
                buf instanceof Float32Array ||
                buf instanceof Float64Array;
              const toByte = (v: number): number => {
                if (!Number.isFinite(v)) return 0;
                const x = isFloat ? v * 255 : v;
                return x > 0 ? (x < 255 ? (x + 0.5) | 0 : 255) : 0;
              };
              const rgba = new Uint8Array(nPx * 4);
              for (let px = 0, o = 0; px < nPx; px++, o += 4) {
                const i = px * ch;
                const r = f === 1021 ? 255 : toByte(buf[i] ?? 0);
                rgba[o] = r;
                rgba[o + 1] = ch >= 3 || f === 1030 ? toByte(buf[i + 1] ?? 0) : r;
                rgba[o + 2] = ch >= 3 ? toByte(buf[i + 2] ?? 0) : f === 1030 ? 0 : r;
                rgba[o + 3] =
                  ch === 4
                    ? toByte(buf[i + 3] ?? 255)
                    : f === 1021
                      ? toByte(buf[i] ?? 255)
                      : f === 1025
                        ? toByte(buf[i + 1] ?? 255)
                        : 255;
              }
              raw = encodeRgbaToPngDataUri(
                rgba,
                w,
                h,
                Boolean(t.flipY),
                t.colorSpace === 'srgb-linear',
                maxTexDim,
              ).uri;
            }
          }
        }
      }
      let imgIdx: number;
      if (rawImgIdx !== undefined) {
        imgIdx = rawImgIdx;
      } else {
      if (!raw) return undefined;
      const maxUriBytes = Math.max(
        6 * 1024 * 1024,
        Math.floor((securityLimits.maxHeapBytes * 3) / 8),
      );
      if (raw.length > maxUriBytes) {
        throw new Error(
          `Texture URI length (${raw.length} bytes) exceeds maximum allowed (${maxUriBytes} bytes)`,
        );
      }
      if (raw.includes('\0')) {
        throw new Error('Texture URI contains null byte');
      }
      const maxDim = securityLimits.maxTextureDimension;
      if (
        typeof t === 'object' &&
        t.image &&
        typeof t.image === 'object' &&
        ((typeof t.image.width === 'number' && t.image.width > maxDim) ||
          (typeof t.image.height === 'number' && t.image.height > maxDim))
      ) {
        throw new Error(
          `Texture dimensions exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxDim})`,
        );
      }
      const s = raw.trim();
      if (!s) return undefined;
      if (/^data:/i.test(s)) {
        if (!/^data:image\/(png|jpeg|jpg|webp|ktx2|avif)(;|,)/i.test(s)) {
          throw new Error('Data URI must be an image (data:image/*)');
        }
        if (/^data:image\/png;base64,/i.test(s)) {
          const b64Head = s
            .slice(s.indexOf(',') + 1, s.indexOf(',') + 64)
            .replace(/\s+/g, '');
          if (b64Head.length >= 32) {
            const b64Val = (c: number) =>
              c >= 65 && c <= 90
                ? c - 65
                : c >= 97 && c <= 122
                  ? c - 71
                  : c >= 48 && c <= 57
                    ? c + 4
                    : c === 43
                      ? 62
                      : c === 47
                        ? 63
                        : 0;
            const hdr = new Uint8Array(24);
            let hp = 0;
            for (let bi = 0; bi + 3 < 32 && hp < 24; bi += 4) {
              const v =
                (b64Val(b64Head.charCodeAt(bi)) << 18) |
                (b64Val(b64Head.charCodeAt(bi + 1)) << 12) |
                (b64Val(b64Head.charCodeAt(bi + 2)) << 6) |
                b64Val(b64Head.charCodeAt(bi + 3));
              if (hp < 24) hdr[hp++] = (v >>> 16) & 255;
              if (hp < 24) hdr[hp++] = (v >>> 8) & 255;
              if (hp < 24) hdr[hp++] = v & 255;
            }
            if (
              hdr[12] === 0x49 &&
              hdr[13] === 0x48 &&
              hdr[14] === 0x44 &&
              hdr[15] === 0x52
            ) {
              const pw =
                ((hdr[16] << 24) |
                  (hdr[17] << 16) |
                  (hdr[18] << 8) |
                  hdr[19]) >>>
                0;
              const ph =
                ((hdr[20] << 24) |
                  (hdr[21] << 16) |
                  (hdr[22] << 8) |
                  hdr[23]) >>>
                0;
              if (pw > maxDim || ph > maxDim) {
                throw new Error(
                  `PNG texture dimensions (${pw}x${ph}) exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${maxDim})`,
                );
              }
            }
          }
        }
      } else if (
        /[\x01-\x1f\x7f\\%]|\.\./.test(raw) ||
        s.startsWith('//') ||
        s.includes(':') ||
        s.includes('@')
      ) {
        const preview = Array.from(raw).slice(0, 64).join('');
        throw new Error(
          `Disallowed texture URI scheme or path traversal: ${JSON.stringify(preview)}`,
        );
      }
      let foundImgIdx = imageLookup.get(s);
      if (foundImgIdx === undefined) {
        const maxTextures = securityLimits.maxTextures;
        if (images.length >= maxTextures) {
          throw new Error(
            `Scene exceeds SECURITY_3D_MAX_TEXTURES (${maxTextures})`,
          );
        }
        let packed = s;
        if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
          const compressFn = (globalThis as Record<string, unknown>)[
            '__three_live_native_compress_png_uri__'
          ];
          if (typeof compressFn === 'function') {
            packed = (compressFn as (u: string) => string)(s) || s;
          }
        }
        foundImgIdx = images.length;
        images.push({uri: packed});
        imageLookup.set(s, foundImgIdx);
      }
      imgIdx = foundImgIdx;
      }
      // One sampler per distinct wrap pair; one texture per (image, sampler).
      const wraps = xf as {wrapS?: unknown; wrapT?: unknown} | null;
      const wrapS = glWrap(wraps?.wrapS);
      const wrapT = glWrap(wraps?.wrapT);
      const sampKey = `${wrapS},${wrapT}`;
      let sampIdx = samplerLookup.get(sampKey);
      if (sampIdx === undefined) {
        sampIdx = samplers.length;
        samplers.push({magFilter: 9729, minFilter: 9987, wrapS, wrapT});
        samplerLookup.set(sampKey, sampIdx);
      }
      const texKey = `${imgIdx}|${sampIdx}`;
      let texIdx = textureLookup.get(texKey);
      if (texIdx === undefined) {
        // Matches the viewer's sandbox ceiling (`SANDBOX_HOST_SCENE_LIMITS`).
        const maxGltfTex = securityLimits.maxTextures * 4;
        if (textures.length >= maxGltfTex) {
          throw new Error(
            `Scene exceeds ${maxGltfTex} glTF textures (image + wrap pairs)`,
          );
        }
        texIdx = textures.length;
        textures.push({sampler: sampIdx, source: imgIdx});
        textureLookup.set(texKey, texIdx);
      }
      const info: Record<string, unknown> = {index: texIdx};
      const uvXform = textureTransformOf(xf);
      if (uvXform) {
        info.extensions = {KHR_texture_transform: uvXform};
        nodeExtensionsUsed.add('KHR_texture_transform');
      }
      return info;
    };
    const pk = (m as any)._packPbr?.() as
      | {mrUri?: string; normUri?: string; normScale?: number}
      | undefined;
    const mMaps = m as unknown as Record<string, unknown>;
    const rawNs = (m as any).normalScale;
    const ns = pk?.normUri
      ? finUsd(pk.normScale, 1)
      : typeof rawNs === 'number'
        ? Math.max(0, finUsd(rawNs, 1))
        : rawNs
          ? Math.max(0, (finUsd(rawNs.x, 1) + finUsd(rawNs.y, 1)) * 0.5)
          : 1;
    const os = Math.max(0, Math.min(1, finUsd((m as any).aoMapIntensity, 1)));

    // Resolve TSL / ShaderMaterial / non-PBR lowering BEFORE procedural deferral
    // so roughness/metalness adjustments and TSL fallback baking never collide
    // with deferred slot stripping (P0-5).
    const tslGraph = (
      m as {_serializeTslGraph?: () => Record<string, unknown> | null}
    )._serializeTslGraph?.();
    const isShaderMat = Boolean(
      (m as any).isShaderMaterial ||
        (m as any).isRawShaderMaterial ||
        m.type === 'ShaderMaterial' ||
        m.type === 'RawShaderMaterial',
    );
    const isBasicMat = Boolean(
      (m as any).isMeshBasicMaterial || m.type === 'MeshBasicMaterial',
    );
    let nonPbrUnlit = false;
    let shaderHasOpacity = false;
    let shouldBakeTslFallback = false;
    let hasLoweredNonPbr = false;
    let validatedTslForBake: unknown = null;
    if (tslGraph) {
      matExtras.tsl = tslGraph;
      shouldBakeTslFallback = bakeAuthoredTsl;
    } else if (isShaderMat) {
      const glslFn = getSharedRegistry().glslToTsl;
      const cleanFs = String((m as any).fragmentShader ?? '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
        .trim();
      const cleanVs = String((m as any).vertexShader ?? '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
        .trim();
      const hasCustomBody =
        (cleanFs.length > 0 &&
          (/\bgl_FragColor\b/.test(cleanFs) ||
            /\bout\s+(?:(?:highp|mediump|lowp)\s+)?vec4\b/.test(cleanFs) ||
            /\bdiscard\b|\btexture2D\b|\btexture\b|\bdFdx\b|\bdFdy\b|\bwhile\b/.test(
              cleanFs,
            ))) ||
        (cleanVs.length > 0 && /\bgl_Position\b/.test(cleanVs));
      if (glslFn && hasCustomBody) {
        const res = glslFn(
          glslToTslInputFor(m, sceneHasProceduralAnimate),
        );
        if (res?.ok && res.graph) {
          matExtras.tsl = res.graph;
          if (Array.isArray(res.timeUniforms)) {
            glslTimeUniformsByMat.set(matIdx, res.timeUniforms);
          }
          if (res.unlit) nonPbrUnlit = true;
          if (res.hasOpacity) shaderHasOpacity = true;
          validatedTslForBake = res.validated ?? null;
          shouldBakeTslFallback = bakeStaticShaders;
        }
      }
    } else {
      const loweredNonPbr = getSharedRegistry().tslNonPbrLowerer?.(
        m,
        [r, g, b],
        primaryLightDir,
      );
      if (loweredNonPbr) {
        hasLoweredNonPbr = true;
        matExtras.tsl = loweredNonPbr.tslGraph;
        if (loweredNonPbr.unlit) nonPbrUnlit = true;
        if (typeof loweredNonPbr.roughness === 'number') {
          pbr.roughnessFactor = loweredNonPbr.roughness;
        }
        if (typeof loweredNonPbr.metalness === 'number') {
          pbr.metallicFactor = loweredNonPbr.metalness;
        }
      }
    }
    const origRoughBeforeDefer =
      typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 0.5;
    const origMetalBeforeDefer =
      typeof pbr.metallicFactor === 'number' ? pbr.metallicFactor : 0;
    const deferAllowed =
      deferProcedural && !isShaderMat && !shouldBakeTslFallback && !hasLoweredNonPbr;

    // P1a: Inspect canonical procedural preset tags attached by `makePreset()` /
    // `withRepeat()`. Only pristine slots with repeat wrap, flipY=false, channel 0,
    // auto UV matrix, valid positive repeat, and matching recipe/transform are owned;
    // mutated or non-standard textures remain embedded (P0-6).
    const procSlots = [
      ['map', 'albedo'],
      ['normalMap', 'normal'],
      ['roughnessMap', 'orm'],
      ['metalnessMap', 'orm'],
      ['aoMap', 'orm'],
    ] as const;
    // tslint:disable-next-line:no-any
    let pProc: {sig: string; rec: any; hasAo: boolean; avg: any; xf: any} | null = null;
    const ownedProc = new Set<string>();
    for (const [sn, role] of procSlots) {
      if (isBasicMat && sn !== 'map') continue;
      // tslint:disable-next-line:no-any
      const tx = mMaps[sn] as any;
      const ud = tx && typeof tx === 'object' && !tx._ms ? tx.userData : null;
      const rec = ud?.__tlProceduralRecipe;
      if (
        !rec ||
        typeof rec.preset !== 'string' ||
        ud.__tlProceduralRole !== role ||
        glWrap(tx.wrapS) !== 10497 ||
        glWrap(tx.wrapT) !== 10497 ||
        tx.flipY !== false ||
        (tx.channel ?? 0) !== 0 ||
        tx.matrixAutoUpdate === false ||
        typeof tx.image !== 'object' ||
        !tx.image ||
        (tx._procImg !== undefined && tx.image !== tx._procImg) ||
        (typeof ud.__tlProceduralVer === 'number' &&
          tx.image._ver !== ud.__tlProceduralVer) ||
        (typeof ud.__tlProceduralFs === 'number' && tx._fs !== ud.__tlProceduralFs) ||
        Boolean(ud.sourceUri && tx._autoEncodedUri !== ud.sourceUri)
      ) {
        continue;
      }
      const rxRaw = tx.repeat?.x;
      const ryRaw = tx.repeat?.y;
      if (
        (typeof rxRaw === 'number' && (!Number.isFinite(rxRaw) || rxRaw < 1e-3 || rxRaw > 1e4)) ||
        (typeof ryRaw === 'number' && (!Number.isFinite(ryRaw) || ryRaw < 1e-3 || ryRaw > 1e4))
      ) {
        continue;
      }
      const xf = textureTransformOf(tx);
      if (xf?.scale && xf.scale.some((v) => !Number.isFinite(v) || v < 1e-3 || v > 1e4)) {
        continue;
      }
      const sig = JSON.stringify([
        rec.preset, rec.size, rec.scale, rec.color, rec.color2,
        rec.roughness, rec.normalStrength, rec.seed, rec.buttJoints ?? 2, rec.boardAspect ?? 1, xf,
      ]);
      if (!pProc) {
        pProc = {
          sig,
          rec,
          hasAo: Boolean(ud.__tlProceduralHasAo),
          avg: deferAllowed && '__tlProceduralAvg' in ud ? ud : null,
          xf,
        };
        ownedProc.add(sn);
      } else if (pProc.sig === sig) {
        ownedProc.add(sn);
        if (deferAllowed && !pProc.avg && '__tlProceduralAvg' in ud) pProc.avg = ud;
      }
    }
    if (deferAllowed && (r < 0 || g < 0 || b < 0)) {
      ownedProc.delete('map');
    }
    if (
      pk?.mrUri ||
      (mMaps['roughnessMap'] && !ownedProc.has('roughnessMap')) ||
      (mMaps['metalnessMap'] && !ownedProc.has('metalnessMap'))
    ) {
      ownedProc.delete('roughnessMap');
      ownedProc.delete('metalnessMap');
    }
    if (pk?.normUri) ownedProc.delete('normalMap');
    const deferMap = deferAllowed && ownedProc.has('map');
    const deferMr = deferAllowed && (ownedProc.has('roughnessMap') || ownedProc.has('metalnessMap'));
    const deferNorm = deferAllowed && ownedProc.has('normalMap');
    const deferAo = deferAllowed && ownedProc.has('aoMap');
    if (pProc && ownedProc.size) {
      const {rec: pr, xf} = pProc;
      const outRec: Record<string, unknown> = {
        preset: pr.preset,
        size: pr.size,
        scale: pr.scale,
        color: pr.color,
        color2: pr.color2,
        roughness: pr.roughness,
        normalStrength: pr.normalStrength,
        seed: pr.seed,
        ...(pr.buttJoints != null && pr.buttJoints !== 2 ? {buttJoints: pr.buttJoints} : {}),
        ...(pr.boardAspect != null && pr.boardAspect !== 1 ? {boardAspect: pr.boardAspect} : {}),
        ...(xf?.scale ? {repeat: xf.scale.slice(0, 2)} : {}),
        ...(xf?.rotation ? {rotation: xf.rotation} : {}),
        ...(xf?.offset ? {offset: xf.offset.slice(0, 2)} : {}),
        ...(pProc.hasAo && !mMaps['aoMap'] ? {includeAo: false} : {}),
        ...(ownedProc.has('aoMap') && os !== 1 ? {aoStrength: os} : {}),
        slots: procSlots.map(([s]) => s).filter((s) => ownedProc.has(s)),
      };
      if (deferAllowed) {
        outRec.deferred = true;
        const pa = pProc.avg?.__tlProceduralAvg;
        if (deferMap && pa?.albedo) {
          const tr = clampUsd(r, 0, 1, 1);
          const tg = clampUsd(g, 0, 1, 1);
          const tb = clampUsd(b, 0, 1, 1);
          if (tr !== 1 || tg !== 1 || tb !== 1) outRec.baseTint = [tr, tg, tb];
          pbr.baseColorFactor = [
            clampUsd(tr * pa.albedo[0], 0, 1, tr),
            clampUsd(tg * pa.albedo[1], 0, 1, tg),
            clampUsd(tb * pa.albedo[2], 0, 1, tb),
            clampUsd(opacity, 0, 1, 1),
          ];
          matExtras.avgColor = pa.albedo.map((v: number) => clampUsd(v, 0, 1, 1));
        }
        if (ownedProc.has('roughnessMap') && pa?.roughness !== undefined) {
          const or = clampUsd(pbr.roughnessFactor, 0, 1, 1);
          if (or !== 1) outRec.baseRoughness = or;
          pbr.roughnessFactor = clampUsd(or * pa.roughness, 0, 1, or);
        }
        if (ownedProc.has('metalnessMap') && pa?.metalness !== undefined) {
          const om = clampUsd(pbr.metallicFactor, 0, 1, 0);
          if (om !== 1) outRec.baseMetalness = om;
          pbr.metallicFactor = clampUsd(om * pa.metalness, 0, 1, om);
        }
        if (deferNorm && ns !== 1) outRec.normalScale = ns;
        if (deferAo && os !== 1) outRec.aoMapIntensity = os;
        const mk = [
          pr.preset, pr.size, pr.scale, pr.color, pr.color2,
          pr.roughness, pr.normalStrength, pr.seed, pr.buttJoints ?? 2, pr.boardAspect ?? 1,
        ].join('|');
        deferredRecipeKeys.add(mk);
        if (deferredRecipeKeys.size > 128 && !warnedDeferredCap) {
          warnedDeferredCap = true;
          const diag: LoweringDiagnostic = {
            code: 'TL114',
            severity: 'warning',
            symbol: 'ProceduralTexture',
            message: 'Scene exports more than 128 unique deferred procedural preset recipes; runtimes cap hydration at 128 unique recipes per GLB.',
            hint: 'Share preset parameters/seeds across materials or compile with --procedural-textures=embed.',
          };
          loweringDiags.push(diag);
          options?.diagnosticsOut?.push(diag);
        }
      }
      // tslint:disable-next-line:no-any
      const ux = (rawMat as any)?.userData?.xr;
      const exXr = ux && typeof ux === 'object' && !Array.isArray(ux) ? ux : {};
      const exMat = exXr.material && typeof exXr.material === 'object' && !Array.isArray(exXr.material) ? exXr.material : {};
      const mergedMat: Record<string, unknown> = {...exMat, ...outRec};
      if (!deferAllowed && 'deferred' in mergedMat) delete mergedMat.deferred;
      matExtras.xr = {...exXr, material: mergedMat};
    }

    const baseTex = deferMap ? undefined : addTex(m.map);
    if (baseTex) pbr.baseColorTexture = baseTex;
    const mrSrc = mMaps['roughnessMap'] || mMaps['metalnessMap'];
    const mrTex = deferMr ? undefined : addTex(pk?.mrUri || mrSrc, mrSrc);
    if (mrTex) pbr.metallicRoughnessTexture = mrTex;
    const mapObj = m.map as any;
    const avg =
      deferMap ||
      (emitRawImages && mapObj?.isCanvasTexture && !mapObj._ms && !mapObj._cs)
        ? undefined
        : mapObj?.avgColor;
    if (Array.isArray(avg) && avg.length >= 3) {
      matExtras.avgColor = [
        finUsd(avg[0], 1),
        finUsd(avg[1], 1),
        finUsd(avg[2], 1),
      ];
    }
    const normSrc = mMaps['normalMap'] || mMaps['bumpMap'];
    const normTex: Record<string, unknown> | undefined = deferNorm
      ? undefined
      : addTex(pk?.normUri || (m as any).normalMap, normSrc);
    if (normTex && ns !== 1) normTex.scale = ns;
    const emTex = addTex((m as any).emissiveMap);
    const aoTex: Record<string, unknown> | undefined = deferAo
      ? undefined
      : addTex((m as any).aoMap);
    if (aoTex && os !== 1) aoTex.strength = os;
    const posInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;
    if (aoTex && posInt((m as any).aoMap?.channel)) aoTex.texCoord = (m as any).aoMap.channel;
    const lmSrc = (m as any).lightMap;
    const lmTex = addTex(lmSrc);
    const lmInt = Math.max(0, finUsd((m as any).lightMapIntensity, 1));
    // tslint:disable-next-line:no-any
    const bindLmTc = (info: Record<string, unknown>, tex: any, explicit?: unknown) => {
      if (typeof explicit === 'number' && Number.isInteger(explicit) && explicit >= 0) {
        info.texCoord = explicit;
      } else if (posInt(tex?.channel)) {
        info.texCoord = tex.channel;
      } else {
        info.texCoord = 1;
      }
      if (info.texCoord === 1) autoLmTexCoords.push({matIdx, info});
    };
    if (lmTex) {
      bindLmTc(lmTex, lmSrc);
      lmTex.intensity = lmInt;
    }
    const exportedMoods: Record<string, Record<string, unknown>> = Object.create(null);
    for (const [mName, entry] of lightmapMoodEntries((m as any).userData?.xr?.lightMapMoods)) {
      const moodMap = entry && typeof entry === 'object' && 'map' in entry ? entry.map : entry;
      const mt = addTex(moodMap);
      if (!mt) continue;
      bindLmTc(mt, moodMap, entry?.texCoord);
      mt.intensity = Math.max(0, finUsd(entry?.intensity, lmInt));
      exportedMoods[mName] = mt;
    }
    if (Object.keys(exportedMoods).length) {
      matExtras.xr = {...(matExtras.xr as Record<string, unknown>), lightMapMoods: exportedMoods};
    }
    const rawLmRole =
      (m as any).userData?.xr?.lightMapRole ?? (m as any).userData?.xr?.light_map_role;
    const normLmRole = tryParseLightMapRole(rawLmRole);
    if (normLmRole) {
      matExtras.xr = {...(matExtras.xr as Record<string, unknown>), lightMapRole: normLmRole};
    }
    let bakedEmTex: Record<string, unknown> | undefined;
    let bakedEmFactor: [number, number, number] | undefined;
    if (shouldBakeTslFallback && matExtras.tsl) {
      const baker = getSharedRegistry().tslPbrBaker;
      if (baker) {
        const baked = baker(matExtras.tsl, validatedTslForBake, {
          size: shaderBakeSize,
          baseColor: [r, g, b, opacity],
          baseRoughness: origRoughBeforeDefer,
          baseMetallic: origMetalBeforeDefer,
          allowTextures: bakedShaderTextureCount < maxBakedShaderTextures,
        });
        if (baked) {
          if (
            baked.baseColorUri &&
            !pbr.baseColorTexture &&
            !deferMap &&
            bakedShaderTextureCount < maxBakedShaderTextures
          ) {
            const bt = addTex(baked.baseColorUri);
            if (bt) {
              pbr.baseColorTexture = bt;
              pbr.baseColorFactor = [1, 1, 1, 1];
              bakedShaderTextureCount++;
            }
          } else if (
            Array.isArray(baked.baseColorFactor) &&
            !pbr.baseColorTexture &&
            !deferMap
          ) {
            pbr.baseColorFactor = baked.baseColorFactor;
          }
          if (
            baked.metallicRoughnessUri &&
            !pbr.metallicRoughnessTexture &&
            !deferMr &&
            bakedShaderTextureCount < maxBakedShaderTextures
          ) {
            const mt = addTex(baked.metallicRoughnessUri);
            if (mt) {
              pbr.metallicRoughnessTexture = mt;
              pbr.roughnessFactor = 1;
              pbr.metallicFactor = 1;
              bakedShaderTextureCount++;
            }
          } else {
            if (
              typeof baked.roughnessFactor === 'number' &&
              !pbr.metallicRoughnessTexture &&
              !deferMr
            ) {
              pbr.roughnessFactor = baked.roughnessFactor;
            }
            if (
              typeof baked.metalnessFactor === 'number' &&
              !pbr.metallicRoughnessTexture &&
              !deferMr
            ) {
              pbr.metallicFactor = baked.metalnessFactor;
            }
          }
          if (
            baked.emissiveUri &&
            !emTex &&
            bakedShaderTextureCount < maxBakedShaderTextures
          ) {
            const et = addTex(baked.emissiveUri);
            if (et) {
              bakedEmTex = et;
              bakedEmFactor = [1, 1, 1];
              bakedShaderTextureCount++;
            }
          } else if (Array.isArray(baked.emissiveFactor)) {
            bakedEmFactor = baked.emissiveFactor;
          }
        }
      }
    }
    const rawEnvInt = (m as {envMapIntensity?: unknown}).envMapIntensity;
    if (
      typeof rawEnvInt === 'number' &&
      Number.isFinite(rawEnvInt) &&
      Math.abs(rawEnvInt - 1) > 1e-4
    ) {
      matExtras.envMapIntensity = Math.max(0, rawEnvInt);
    }
    const finalEmTex = emTex ?? bakedEmTex;
    const matDef: Record<string, unknown> = {
      name: m.name || '',
      pbrMetallicRoughness: pbr,
      doubleSided:
        m.side !== undefined ? m.side === 2 : Boolean(m.doubleSided ?? true),
      ...(opacity < 1 ||
      m.transparent ||
      shaderHasOpacity ||
      Boolean((m as any).opacityNode)
        ? {alphaMode: 'BLEND'}
        : {}),
      ...(normTex ? {normalTexture: normTex} : {}),
      ...(finalEmTex ? {emissiveTexture: finalEmTex} : {}),
      ...(aoTex ? {occlusionTexture: aoTex} : {}),
      ...(Object.keys(matExtras).length > 0 ? {extras: matExtras} : {}),
    };
    const ei = Math.max(0, finUsd(m.emissiveIntensity, 1));
    const emRgb =
      m.emissive !== undefined ? parsePlainRgb(m.emissive, [0, 0, 0]) : null;
    const hasEm =
      emRgb !== null && (emRgb[0] > 0 || emRgb[1] > 0 || emRgb[2] > 0);
    if (hasEm || (emTex && !(m as any)._em && ei > 0)) {
      matDef.emissiveFactor = hasEm
        ? [emRgb[0] * ei, emRgb[1] * ei, emRgb[2] * ei]
        : [ei, ei, ei];
    } else if (bakedEmFactor) {
      matDef.emissiveFactor = bakedEmFactor;
    }
    const ext: Record<string, unknown> = {};
    if (nonPbrUnlit) {
      nodeExtensionsUsed.add('KHR_materials_unlit');
      ext.KHR_materials_unlit = {};
    }
    const cc = finUsd(m.clearcoat, 0);
    if (cc > 0) {
      nodeExtensionsUsed.add('KHR_materials_clearcoat');
      ext.KHR_materials_clearcoat = {
        clearcoatFactor: cc,
        clearcoatRoughnessFactor: finUsd(m.clearcoatRoughness, 0),
      };
    }
    const sheen = finUsd(m.sheen, 0);
    if (sheen > 0) {
      nodeExtensionsUsed.add('KHR_materials_sheen');
      ext.KHR_materials_sheen = {
        sheenColorFactor: m.sheenColor
          ? parsePlainRgb(m.sheenColor, [1, 1, 1])
          : [1, 1, 1],
        sheenRoughnessFactor: finUsd(m.sheenRoughness, 0),
      };
    }
    const trans = finUsd(m.transmission, 0);
    if (trans > 0) {
      nodeExtensionsUsed.add('KHR_materials_transmission');
      ext.KHR_materials_transmission = {
        transmissionFactor: trans,
      };
    }
    const thick = finUsd(m.thickness, 0);
    if (thick > 0) {
      nodeExtensionsUsed.add('KHR_materials_volume');
      const attDist = m.attenuationDistance;
      ext.KHR_materials_volume = {
        thicknessFactor: thick,
        ...(typeof attDist === 'number' &&
        Number.isFinite(attDist) &&
        attDist > 0
          ? {attenuationDistance: attDist}
          : {}),
        attenuationColor: m.attenuationColor
          ? parsePlainRgb(m.attenuationColor, [1, 1, 1])
          : [1, 1, 1],
      };
    }
    const ior = finUsd(m.ior, 1.5);
    if (Math.abs(ior - 1.5) > 1e-4) {
      nodeExtensionsUsed.add('KHR_materials_ior');
      ext.KHR_materials_ior = {ior};
    }
    const disp = finUsd(m.dispersion, 0);
    if (disp > 0) {
      nodeExtensionsUsed.add('KHR_materials_dispersion');
      ext.KHR_materials_dispersion = {dispersion: disp};
    }
    const irid = finUsd(m.iridescence, 0);
    if (irid > 0) {
      nodeExtensionsUsed.add('KHR_materials_iridescence');
      ext.KHR_materials_iridescence = {
        iridescenceFactor: irid,
        iridescenceIor: finUsd(m.iridescenceIOR, 1.3),
      };
    }
    const mExt = m as unknown as Record<string, unknown>;
    const aniso = finUsd(mExt.anisotropy, 0);
    if (aniso > 0) {
      nodeExtensionsUsed.add('KHR_materials_anisotropy');
      const anisoRot = finUsd(mExt.anisotropyRotation, 0);
      ext.KHR_materials_anisotropy = {
        anisotropyStrength: Math.min(1, aniso),
        ...(anisoRot !== 0 ? {anisotropyRotation: anisoRot} : {}),
      };
    }
    if (
      mExt.specularIntensity !== undefined ||
      mExt.specularColor !== undefined
    ) {
      const specFactor = clampUsd(mExt.specularIntensity, 0, 1, 1);
      const specColor = mExt.specularColor
        ? parsePlainRgb(mExt.specularColor, [1, 1, 1])
        : [1, 1, 1];
      if (
        Math.abs(specFactor - 1) > 1e-4 ||
        specColor[0] !== 1 ||
        specColor[1] !== 1 ||
        specColor[2] !== 1
      ) {
        nodeExtensionsUsed.add('KHR_materials_specular');
        ext.KHR_materials_specular = {
          specularFactor: specFactor,
          specularColorFactor: specColor,
        };
      }
    }
    if (typeof mExt.emissiveStrength === 'number') {
      const emStr = Math.max(0, finUsd(mExt.emissiveStrength, 1));
      if (Math.abs(emStr - 1) > 1e-4) {
        nodeExtensionsUsed.add('KHR_materials_emissive_strength');
        ext.KHR_materials_emissive_strength = {emissiveStrength: emStr};
      }
    }
    if (mExt.unlit === true) {
      nodeExtensionsUsed.add('KHR_materials_unlit');
      ext.KHR_materials_unlit = {};
    }
    if (lmTex) {
      // Optional extension: add to extensionsUsed ONLY (never extensionsRequired).
      nodeExtensionsUsed.add('MOZ_lightmap');
      ext.MOZ_lightmap = lmTex;
    }
    if (Object.keys(ext).length > 0) {
      matDef.extensions = ext;
    }
    materials.push(matDef);
    materialObjects.push(rawMat);
    return matIdx;
  }

  function addBufferData(typedArray: ArrayBufferView, target: number): number {
    const bytes = new Uint8Array(
      typedArray.buffer,
      typedArray.byteOffset,
      typedArray.byteLength,
    );
    const paddedLength = align4(bytes.byteLength);
    const nextOffset = byteOffset + paddedLength;
    if (nextOffset > binBuf.byteLength) {
      let nextCap = binBuf.byteLength;
      while (nextCap < nextOffset) nextCap *= 2;
      const grown = new Uint8Array(nextCap);
      grown.set(binBuf.subarray(0, byteOffset));
      binBuf = grown;
    }
    // Snapshot immediately into `binBuf` (zero per-accessor `paddedBytes` allocations
    // AND immune to TOCTOU/animateFn post-validation buffer mutations).
    binBuf.set(bytes, byteOffset);

    const bvIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: bytes.byteLength,
      ...(target ? {target} : {}),
    });
    byteOffset = nextOffset;
    return bvIndex;
  }

  function addAccessor(
    typedArray: ArrayBufferView,
    type: string,
    target: number,
    componentType: number,
    count: number,
    min?: number[],
    max?: number[],
    normalized?: boolean,
    byteStride?: number,
  ): number {
    const bvIdx = addBufferData(typedArray, target);
    if (byteStride !== undefined) {
      bufferViews[bvIdx].byteStride = byteStride;
    }
    const accIdx = accessors.length;
    const acc: any = {
      bufferView: bvIdx,
      byteOffset: 0,
      componentType,
      count,
      type,
    };
    if (normalized) acc.normalized = true;
    if (min) acc.min = min;
    if (max) acc.max = max;
    accessors.push(acc);
    return accIdx;
  }

  const pendingKhrLights: Array<{
    // tslint:disable-next-line:no-any
    node: Record<string, any>;
    obj: Object3D;
    lightType: string;
    px: number;
    py: number;
    pz: number;
    tx: number;
    ty: number;
    tz: number;
    dx: number;
    dy: number;
    dz: number;
    dLen: number;
    outerAngle: number;
    innerAngle: number;
    range: number;
    shadowSpec?: LightShadowGpu;
    isRectArea?: boolean;
    rectWidth?: number;
    rectHeight?: number;
    rectIntensity?: number;
    rectLuminance?: number;
  }> = [];

  // Normalize both real Three.js r161 PascalCase light types ('DirectionalLight')
  // and legacy three-live lowercase light types ('directional').
  // tslint:disable-next-line:no-any
  const normalizeLightType = (lightObj: any): string => {
    if (lightObj.isDirectionalLight) return 'directional';
    if (lightObj.isSpotLight || lightObj.isRectAreaLight) return 'spot';
    if (lightObj.isPointLight) return 'point';
    if (lightObj.isHemisphereLight) return 'hemisphere';
    if (lightObj.isAmbientLight) return 'ambient';
    const raw = typeof lightObj.type === 'string' ? lightObj.type : '';
    switch (raw) {
      case 'DirectionalLight':
      case 'directional':
        return 'directional';
      case 'SpotLight':
      case 'spot':
      case 'RectAreaLight':
        return 'spot';
      case 'PointLight':
      case 'point':
        return 'point';
      case 'HemisphereLight':
      case 'hemisphere':
        return 'hemisphere';
      case 'AmbientLight':
      case 'ambient':
        return 'ambient';
      default:
        return raw || 'ambient';
    }
  };

  const activeOrbitControls = resolveOrbitControlsForScene(scene);
  if (activeOrbitControls) {
    activeOrbitControls.applyLookAt();
  }
  syncEffectComposersForScene(scene);

  const rootNodeIndices: number[] = [];
  const cameras: Array<Record<string, unknown>> = [];
  // tslint:disable-next-line:no-any
  const pushGltfCamera = (camObj: any): number => {
    if (!camObj || typeof camObj !== 'object') return -1;
    const isPersp =
      Boolean(camObj.isPerspectiveCamera) || camObj.type === 'PerspectiveCamera';
    const isOrtho =
      Boolean(camObj.isOrthographicCamera) ||
      camObj.type === 'OrthographicCamera';
    if (!isPersp && !isOrtho) return -1;
    const camName =
      typeof camObj.name === 'string' && camObj.name.trim()
        ? camObj.name
        : undefined;
    if (isPersp) {
      const rawFov = Number(camObj.fov);
      const fovDeg =
        Number.isFinite(rawFov) && rawFov > 0 && rawFov < 180 ? rawFov : 50;
      const yfov = Math.max(1e-4, +((fovDeg * Math.PI) / 180).toFixed(6));
      const rawNear = Number(camObj.near);
      const znear =
        Number.isFinite(rawNear) && rawNear > 0 ? Math.max(1e-4, rawNear) : 0.1;
      const rawFar = Number(camObj.far);
      const zfar =
        Number.isFinite(rawFar) && rawFar > znear ? rawFar : undefined;
      const rawAspect = Number(camObj.aspect);
      const aspectRatio =
        Number.isFinite(rawAspect) && rawAspect > 0 ? rawAspect : undefined;
      return (
        cameras.push({
          ...(camName ? {name: camName} : {}),
          type: 'perspective',
          perspective: {
            yfov,
            znear,
            ...(zfar !== undefined ? {zfar} : {}),
            ...(aspectRatio !== undefined ? {aspectRatio} : {}),
          },
        }) - 1
      );
    }
    const left = finUsd(camObj.left, -1);
    const right = finUsd(camObj.right, 1);
    const top = finUsd(camObj.top, 1);
    const bottom = finUsd(camObj.bottom, -1);
    const xmag = Math.max(1e-4, Math.abs((right - left) / 2));
    const ymag = Math.max(1e-4, Math.abs((top - bottom) / 2));
    const rawNear = Number(camObj.near);
    const znear = Number.isFinite(rawNear) && rawNear >= 0 ? rawNear : 0.1;
    const rawFar = Number(camObj.far);
    const zfar =
      Number.isFinite(rawFar) && rawFar > znear ? rawFar : znear + 1000;
    return (
      cameras.push({
        ...(camName ? {name: camName} : {}),
        type: 'orthographic',
        orthographic: {xmag, ymag, znear, zfar},
      }) - 1
    );
  };
  const skins: Array<{
    name?: string;
    joints: number[];
    inverseBindMatrices?: number;
    skeleton?: number;
  }> = [];
  const pendingSkins: Array<{
    nodeIdx: number;
    obj: any;
    skeleton: any;
  }> = [];
  const pendingWm: Array<[number, number, any, WorldMetricUvSpec]> = [];
  const seenObjs = new Set<Object3D>([scene]);
  const nodeStack: Array<{obj: Object3D; parentKids: number[]}> = [];
  if (Array.isArray(scene.children)) {
    for (let i = scene.children.length - 1; i >= 0; i--) {
      nodeStack.push({obj: scene.children[i], parentKids: rootNodeIndices});
    }
  }

  while (nodeStack.length > 0) {
    const {obj, parentKids} = nodeStack.pop()!;
    if (!obj || typeof obj !== 'object' || seenObjs.has(obj)) continue;
    seenObjs.add(obj);
    (obj as any)._bakeAuthorGeometry?.();
    getSharedRegistry().materializeDeclarativeGeometry?.(obj);

    const hasInteractiveTraits = Boolean(
      obj.userData &&
        ((obj.userData.xr &&
          typeof obj.userData.xr === 'object' &&
          Object.keys(obj.userData.xr).length > 0) ||
          (obj.userData.interactivity &&
            typeof obj.userData.interactivity === 'object' &&
            Object.keys(obj.userData.interactivity).length > 0)),
    );
    const node: any = {
      name: obj.name || (hasInteractiveTraits ? `Node_${nodes.length}` : ''),
    };
    const px = finUsd(obj.position?.x, 0);
    const py = finUsd(obj.position?.y, 0);
    const pz = finUsd(obj.position?.z, 0);
    let rx = Number(obj.quaternion?.x ?? 0);
    let ry = Number(obj.quaternion?.y ?? 0);
    let rz = Number(obj.quaternion?.z ?? 0);
    let rw = Number(obj.quaternion?.w ?? 1);
    if (
      !Number.isFinite(rx) ||
      !Number.isFinite(ry) ||
      !Number.isFinite(rz) ||
      !Number.isFinite(rw)
    ) {
      rx = 0;
      ry = 0;
      rz = 0;
      rw = 1;
    } else {
      const qLen = Math.hypot(rx, ry, rz, rw);
      if (qLen > 1e-8 && Number.isFinite(qLen)) {
        if (Math.abs(qLen - 1) > 1e-5) {
          rx /= qLen;
          ry /= qLen;
          rz /= qLen;
          rw /= qLen;
        }
      } else {
        rx = 0;
        ry = 0;
        rz = 0;
        rw = 1;
      }
    }
    const sx = finUsd(obj.scale?.x, 1),
      sy = finUsd(obj.scale?.y, 1),
      sz = finUsd(obj.scale?.z, 1);
    if (px || py || pz) node.translation = [px, py, pz];
    if (rx || ry || rz || rw !== 1) node.rotation = [rx, ry, rz, rw];
    if (sx !== 1 || sy !== 1 || sz !== 1) node.scale = [sx, sy, sz];
    if (obj.visible === false) {
      node.extensions = {
        ...(node.extensions || {}),
        KHR_node_visibility: {visible: false},
      };
      nodeExtensionsUsed.add('KHR_node_visibility');
    }

    // Inherit geometry-level `userData.xr` / `userData.asset` / `userData.clearance`
    // defaults (e.g. walkable terrain/paths, asset swap hooks, or furniture clearance
    // boxes on kit geometries) unless explicitly overridden on the mesh itself.
    // tslint:disable-next-line:no-any
    const geomUd = (obj as any).geometry?.userData;
    const hasGeomMeta = Boolean(geomUd && (geomUd.xr || geomUd.asset || geomUd.clearance));
    const hasObjUd = Boolean(obj.userData && Object.keys(obj.userData).length > 0);
    if (hasObjUd || hasGeomMeta) {
      const mergedUd = hasGeomMeta
        ? {
            ...(geomUd.asset ? {asset: geomUd.asset} : {}),
            ...(geomUd.clearance ? {clearance: geomUd.clearance} : {}),
            ...(geomUd.xr ? {xr: geomUd.xr} : {}),
            ...(obj.userData || {}),
            ...(geomUd.xr && obj.userData?.xr && typeof obj.userData.xr === 'object'
              ? {xr: {...geomUd.xr, ...obj.userData.xr}}
              : {}),
          }
        : obj.userData;
      const safeExtras = toSafeExtrasJson(mergedUd);
      if (safeExtras) node.extras = safeExtras;
      if (mergedUd.xr) {
        const sceneCoreExt = buildSceneCoreExtension(mergedUd.xr);
        node.extensions = {
          ...(node.extensions || {}),
          MOZ_hubs_components: sceneCoreExt,
          ANDROID_xr_scenecore: sceneCoreExt,
        };
        // The canonical serializer (spatial plugins bundle / compiler engine) upgrades
        // `extras.xr` and `ANDROID_xr_scenecore` to the normalized trait set.
        getSharedRegistry().xrTraitSerializer?.gltfNode(node, mergedUd.xr);
        const texKey = aiTextureKeyOf(obj);
        const xrMat = node.extras?.xr?.material;
        if (
          texKey &&
          xrMat &&
          typeof xrMat === 'object' &&
          !Array.isArray(xrMat)
        ) {
          xrMat.textureKey = texKey;
        }
        nodeExtensionsUsed
          .add('MOZ_hubs_components')
          .add('ANDROID_xr_scenecore');
      }
    }

    // tslint:disable-next-line:no-any
    const anyObj = obj as any;
    const isLightObj =
      anyObj.isLight || (anyObj.color && anyObj.intensity !== undefined);
    if (
      !isLightObj &&
      (anyObj._castShdSet ||
        anyObj._recvShdSet ||
        obj.castShadow ||
        obj.receiveShadow)
    ) {
      node.extras = {
        ...(node.extras || {}),
        shadow: {
          cast: Boolean(obj.castShadow),
          receive: anyObj._recvShdSet
            ? Boolean(obj.receiveShadow)
            : Boolean(obj.receiveShadow || obj.castShadow),
        },
      };
    }

    if (isLightObj) {
      const isRectArea = Boolean(
        anyObj.isRectAreaLight || anyObj.type === 'RectAreaLight',
      );
      const rectWidth = isRectArea ? Math.max(1e-3, finUsd(anyObj.width, 10)) : 0;
      const rectHeight = isRectArea ? Math.max(1e-3, finUsd(anyObj.height, 10)) : 0;
      const me = anyObj.matrixWorld?.elements;
      const wpx = finUsd(me ? me[12] : obj.position?.x, 0);
      const wpy = finUsd(me ? me[13] : obj.position?.y, 0);
      const wpz = finUsd(me ? me[14] : obj.position?.z, 0);
      const tgt = anyObj.target;
      const te = tgt?.parent ? tgt?.matrixWorld?.elements : undefined;
      const tx = finUsd(te ? te[12] : tgt?.position?.x, 0);
      const ty = finUsd(te ? te[13] : tgt?.position?.y, 0);
      const tz = finUsd(te ? te[14] : tgt?.position?.z, 0);
      const dx = tx - wpx;
      const dy = ty - wpy;
      const dz = tz - wpz;
      const dLen = Math.hypot(dx, dy, dz);
      const outerAngle = isRectArea
        ? 0.48 * Math.PI
        : Math.max(
            0.01,
            Math.min(Math.PI / 2, finUsd(anyObj.angle, Math.PI / 3)),
          );
      const pen = Math.max(0, Math.min(1, finUsd(anyObj.penumbra, 0)));
      const innerAngle = isRectArea
        ? 0.25 * Math.PI
        : Math.min(
            Math.max(0, outerAngle * (1 - pen)),
            Math.max(0, outerAngle - 1e-4),
          );
      const range = Math.max(0, finUsd(anyObj.distance, 0));
      const lightType = normalizeLightType(anyObj);
      const isPunctual =
        lightType === 'directional' ||
        lightType === 'spot' ||
        lightType === 'point';
      let shadowSpec: LightShadowGpu | undefined;
      if (Boolean(obj.castShadow) && isPunctual) {
        const sh = anyObj.shadow;
        const ms = Math.max(
          256,
          Math.min(
            2048,
            Math.round(finUsd(sh?.mapSize?.x ?? sh?.mapSize?.width, 1024)),
          ),
        );
        // Only serialize `normalBias` when > 0 so untouched Three.js `LightShadow`
        // defaults (`normalBias = 0`) let viewers apply texel-scaled auto biasing.
        const authoredNormalBias =
          typeof sh?.normalBias === 'number' &&
          Number.isFinite(sh.normalBias) &&
          sh.normalBias > 0
            ? clampUsd(sh.normalBias, 0, 0.2, 0.015)
            : undefined;
        shadowSpec = {
          cast: true,
          mapSize: ms <= 384 ? 256 : ms <= 768 ? 512 : ms <= 1536 ? 1024 : 2048,
          bias: clampUsd(sh?.bias, -0.05, 0.05, -0.0005),
          ...(authoredNormalBias !== undefined
            ? {normalBias: authoredNormalBias}
            : {}),
          radius: clampUsd(sh?.radius, 0, 8, 1.5),
          lightSize: clampUsd(sh?.lightSize, 0.01, 5, 0.15),
        };
      }
      const dirDx = wpx - tx;
      const dirDy = wpy - ty;
      const dirDz = wpz - tz;
      const dirLen = Math.hypot(dirDx, dirDy, dirDz);
      const lightColor: [number, number, number] = [
        Math.max(0, Math.min(1, finUsd(anyObj.color?.r, 1))),
        Math.max(0, Math.min(1, finUsd(anyObj.color?.g, 1))),
        Math.max(0, Math.min(1, finUsd(anyObj.color?.b, 1))),
      ];
      const rawIntensity = Math.max(0, finUsd(anyObj.intensity, 1));
      // SHADE-12: flux-matched spot intensity I = L * w * h (see rectAreaSpotFactor).
      const lightIntensity = isRectArea
        ? Math.min(1e12, rawIntensity * rectWidth * rectHeight)
        : rawIntensity;
      // For RectAreaLight, local -Z in world space is -(column 2 of matrixWorld)
      const raDirX = me ? -me[8] : 0;
      const raDirY = me ? -me[9] : 0;
      const raDirZ = me ? -me[10] : -1;
      const raDirLen = Math.hypot(raDirX, raDirY, raDirZ) || 1;
      const lightRawXr = (obj as {userData?: {xr?: unknown}}).userData?.xr;
      const lightRole = parseLightRoleFromXR(lightRawXr);
      const lightMoods = parseLightMoodOverridesFromXR(lightRawXr);
      const hasLightMoods = Object.keys(lightMoods).length > 0;
      const rawLightDecay = anyObj.decay;
      const lightDecay =
        typeof rawLightDecay === 'number' &&
        Number.isFinite(rawLightDecay) &&
        rawLightDecay >= 0 &&
        Math.abs(rawLightDecay - 2) > 1e-6
          ? Math.min(4, rawLightDecay)
          : undefined;
      lights.push({
        ...(obj.name ? {name: obj.name} : {}),
        type: lightType,
        color: lightColor,
        intensity: lightIntensity,
        position:
          lightType === 'directional' ? [dirDx, dirDy, dirDz] : [wpx, wpy, wpz],
        ...(lightType === 'directional'
          ? {
              direction:
                dirLen > 1e-6
                  ? [dirDx / dirLen, dirDy / dirLen, dirDz / dirLen]
                  : [0, 1, 0],
            }
          : lightType === 'spot'
            ? {
                direction: isRectArea
                  ? [raDirX / raDirLen, raDirY / raDirLen, raDirZ / raDirLen]
                  : dLen > 1e-6
                    ? [dx / dLen, dy / dLen, dz / dLen]
                    : [0, -1, 0],
                outerConeAngle: outerAngle,
                innerConeAngle: innerAngle,
                range,
              }
            : lightType === 'point'
              ? {range}
              : lightType === 'hemisphere' && anyObj.groundColor
                ? {
                    groundColor: [
                      finUsd(anyObj.groundColor.r, 0),
                      finUsd(anyObj.groundColor.g, 0),
                      finUsd(anyObj.groundColor.b, 0),
                    ],
                  }
                : {}),
        ...(isPunctual ? {nodeIndex: nodes.length} : {}),
        ...(shadowSpec ? {shadow: shadowSpec} : {}),
        ...(lightDecay !== undefined ? {decay: lightDecay} : {}),
        ...(lightRole ? {role: lightRole} : {}),
        ...(hasLightMoods ? {moodOverrides: lightMoods} : {}),
        ...(isRectArea
          ? {rectAreaLight: {width: rectWidth, height: rectHeight, luminance: rawIntensity}}
          : {}),
      });
      if (isPunctual) {
        pendingKhrLights.push({
          node,
          obj,
          lightType,
          px: wpx,
          py: wpy,
          pz: wpz,
          tx,
          ty,
          tz,
          dx,
          dy,
          dz,
          dLen,
          outerAngle,
          innerAngle,
          range,
          shadowSpec,
          ...(isRectArea
            ? {
                isRectArea: true,
                rectWidth,
                rectHeight,
                rectIntensity: lightIntensity,
                rectLuminance: rawIntensity,
              }
            : {}),
        });
      }
      // Optional emissive unlit quad panel for RectAreaLight (`options.rectAreaEmitPanel` or `light.userData.emitPanel`)
      if (
        isRectArea &&
        (options?.rectAreaEmitPanel === true || obj.userData?.emitPanel === true)
      ) {
        if (++totalMeshes > securityLimits.maxMeshes) {
          throw new Error(
            `Scene exceeds maximum allowed meshes (${totalMeshes}/${securityLimits.maxMeshes})`,
          );
        }
        if ((totalVertices += 4) > securityLimits.maxVertices) {
          throw new Error(
            `Scene exceeds maximum allowed vertices (${totalVertices}/${securityLimits.maxVertices})`,
          );
        }
        if ((totalIndices += 6) > securityLimits.maxIndices) {
          throw new Error(
            `Scene exceeds maximum allowed indices (${totalIndices}/${securityLimits.maxIndices})`,
          );
        }
        const hw = rectWidth * 0.5;
        const hh = rectHeight * 0.5;
        const pPos = new Float32Array([
          -hw, -hh, 0,
           hw, -hh, 0,
           hw,  hh, 0,
          -hw,  hh, 0,
        ]);
        const pNorm = new Float32Array([
          0, 0, -1,
          0, 0, -1,
          0, 0, -1,
          0, 0, -1,
        ]);
        const pIdx = new Uint16Array([0, 2, 1, 0, 3, 2]);
        const pMatIdx = materials.length;
        materials.push({
          name: `${obj.name || 'RectAreaLight'}_PanelMat`,
          pbrMetallicRoughness: {
            baseColorFactor: [lightColor[0], lightColor[1], lightColor[2], 1],
            metallicFactor: 0,
            roughnessFactor: 1,
          },
          emissiveFactor: [lightColor[0], lightColor[1], lightColor[2]],
          doubleSided: true,
          extensions: {KHR_materials_unlit: {}},
        });
        materialObjects.push(null);
        nodeExtensionsUsed.add('KHR_materials_unlit');
        const pMeshIdx = meshes.length;
        meshes.push({
          name: `${obj.name || 'RectAreaLight'}_Panel`,
          primitives: [
            {
              attributes: {
                POSITION: addAccessor(pPos, 'VEC3', 34962, 5126, 4, [-hw, -hh, 0], [hw, hh, 0]),
                NORMAL: addAccessor(pNorm, 'VEC3', 34962, 5126, 4),
              },
              indices: addAccessor(pIdx, 'SCALAR', 34963, 5123, 6),
              material: pMatIdx,
            },
          ],
        });
        node.mesh = pMeshIdx;
      }
    }

    if ((obj as any).geometry) {
      const geo = (obj as any).geometry;
      const posAttr = geo.attributes?.position;
      if (posAttr?.array !== undefined) assertFloatAttr(posAttr.array);
      const vertexCount =
        posAttr && typeof posAttr.count === 'number' && posAttr.count > 0
          ? Math.floor(posAttr.count)
          : 0;
      if (vertexCount <= 0) {
        if (geo.index?.count > 0) {
          throw new Error('Non-empty index buffer on mesh with 0 vertices');
        }
      } else {
        if (++totalMeshes > securityLimits.maxMeshes) {
          throw new Error(
            `Scene exceeds maximum allowed meshes (${totalMeshes}/${securityLimits.maxMeshes})`,
          );
        }
        if ((totalVertices += vertexCount) > securityLimits.maxVertices) {
          throw new Error(
            `Scene exceeds maximum allowed vertices (${totalVertices}/${securityLimits.maxVertices})`,
          );
        }

        let posArr: Float32Array;
        let min: number[];
        let max: number[];
        const rawPosArr = posAttr.array;
        const posNat =
          rawPosArr instanceof Float32Array && rawPosArr.length >= vertexCount * 3
            ? callNativeSanitizeF32(rawPosArr, vertexCount, 3, 1)
            : null;
        if (posNat) {
          const nPos = vertexCount * 3;
          posArr =
            posNat[0] === 0
              ? rawPosArr.length === nPos
                ? (rawPosArr as Float32Array)
                : (rawPosArr as Float32Array).subarray(0, nPos)
              : posNat.subarray(8, 8 + nPos);
          min = [posNat[1]!, posNat[2]!, posNat[3]!];
          max = [posNat[4]!, posNat[5]!, posNat[6]!];
        } else {
          posArr = sanitizeF32(rawPosArr, vertexCount, 3);
          let minX = Infinity;
          let minY = Infinity;
          let minZ = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          let maxZ = -Infinity;
          for (let i = 0, len = vertexCount * 3; i < len; i += 3) {
            const x = posArr[i]!;
            const y = posArr[i + 1]!;
            const z = posArr[i + 2]!;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
          min = [
            minX - minX === 0 ? minX : 0,
            minY - minY === 0 ? minY : 0,
            minZ - minZ === 0 ? minZ : 0,
          ];
          max = [
            maxX - maxX === 0 ? maxX : 0,
            maxY - maxY === 0 ? maxY : 0,
            maxZ - maxZ === 0 ? maxZ : 0,
          ];
        }

        type GltfPrimitive = {
          attributes: Record<string, number>;
          indices?: number;
          material?: number;
          mode?: number;
          targets?: Array<Record<string, number>>;
          extensions?: Record<string, unknown>;
        };
        const primMode: number | undefined = (geo as any).__baked
          ? undefined
          : (obj as any).isPoints
            ? 0
            : (obj as any).isLineSegments
              ? 1
              : (obj as any).isLineLoop
                ? 2
                : (obj as any).isLine
                  ? 3
                  : undefined;
        if (geo.attributes.normal?.array !== undefined) {
          assertFloatAttr(geo.attributes.normal.array);
        }
        if (geo.attributes.uv?.array !== undefined) {
          assertFloatAttr(geo.attributes.uv.array);
        }
        let baseAttributes: Record<string, number> | null = null;
        const ensureBaseAttributes = (): Record<string, number> => {
          if (baseAttributes) return baseAttributes;
          baseAttributes = {
            POSITION: addAccessor(
              posArr,
              'VEC3',
              34962,
              5126,
              vertexCount,
              min,
              max,
            ),
          };
          const addFloatAttr = (
            attr: {array?: unknown; count?: number; itemSize?: number} | undefined,
            name: string,
            comps: number,
          ) => {
            if (attr?.array !== undefined && (attr.itemSize === undefined || attr.itemSize === comps)) {
              const cnt = Math.min(
                (attr.count ?? 0) | 0,
                ((attr.array as ArrayLike<number>).length / comps) | 0,
              );
              if (cnt >= vertexCount) {
                const f32 = sanitizeF32(attr.array, vertexCount, comps);
                if (quantizeGlb && name === 'NORMAL' && comps === 3) {
                  const q = new Int8Array(vertexCount * 4);
                  for (let i = 0; i < vertexCount; i++) {
                    const nx = f32[i * 3]!;
                    const ny = f32[i * 3 + 1]!;
                    const nz = f32[i * 3 + 2]!;
                    const len = Math.hypot(nx, ny, nz);
                    const s = len > 1e-8 ? 127 / len : 0;
                    q[i * 4] = len > 1e-8 ? Math.max(-127, Math.min(127, Math.round(nx * s))) : 0;
                    q[i * 4 + 1] = len > 1e-8 ? Math.max(-127, Math.min(127, Math.round(ny * s))) : 0;
                    q[i * 4 + 2] = len > 1e-8 ? Math.max(-127, Math.min(127, Math.round(nz * s))) : 127;
                    q[i * 4 + 3] = 0;
                  }
                  baseAttributes![name] = addAccessor(
                    q,
                    'VEC3',
                    34962,
                    5120,
                    vertexCount,
                    undefined,
                    undefined,
                    true,
                    4,
                  );
                  nodeExtensionsUsed.add('KHR_mesh_quantization');
                  nodeExtensionsRequired.add('KHR_mesh_quantization');
                  return;
                }
                if (
                  quantizeGlb &&
                  (name === 'TEXCOORD_0' || name === 'TEXCOORD_1') &&
                  comps === 2
                ) {
                  let inUnit = true;
                  for (let i = 0; i < f32.length; i++) {
                    const v = f32[i]!;
                    if (v < 0 || v > 1) {
                      inUnit = false;
                      break;
                    }
                  }
                  if (inUnit) {
                    const q = new Uint16Array(vertexCount * 2);
                    for (let i = 0; i < f32.length; i++) {
                      q[i] = Math.max(0, Math.min(65535, Math.round(f32[i]! * 65535)));
                    }
                    baseAttributes![name] = addAccessor(
                      q,
                      'VEC2',
                      34962,
                      5123,
                      vertexCount,
                      undefined,
                      undefined,
                      true,
                      4,
                    );
                    return;
                  }
                }
                baseAttributes![name] = addAccessor(
                  f32,
                  comps === 2 ? 'VEC2' : comps === 4 ? 'VEC4' : 'VEC3',
                  34962,
                  5126,
                  vertexCount,
                );
              }
            }
          };
          const allowWmBase =
            primMode === undefined &&
            !(obj as any).isPoints &&
            !(obj as any).isLine &&
            !(obj as any).isLineSegments &&
            !(obj as any).isLineLoop;
          const baseOm = (obj as {material?: Material | Material[]}).material;
          const baseOmList = Array.isArray(baseOm) ? baseOm : [baseOm];
          const allPrimsWm =
            allowWmBase &&
            baseOmList.length > 0 &&
            baseOmList.every(
              (mm) =>
                mm?.visible === false ||
                resolveWorldMetricUvSpec(obj, geo, mm) !== null,
            );
          addFloatAttr(geo.attributes.normal, 'NORMAL', 3);
          if (!allPrimsWm) {
            addFloatAttr(geo.attributes.uv, 'TEXCOORD_0', 2);
          }
          const uv1Attr = geo.attributes.uv1 ?? geo.attributes.uv2;
          if (
            uv1Attr &&
            (uv1Attr.itemSize === undefined || uv1Attr.itemSize === 2)
          ) {
            addFloatAttr(uv1Attr, 'TEXCOORD_1', 2);
          }
          const tanAttr = geo.attributes.tangent;
          if (!allPrimsWm && tanAttr?.itemSize === 4 && tanAttr.array !== undefined) {
            const tCnt = Math.min(
              (tanAttr.count ?? 0) | 0,
              ((tanAttr.array as ArrayLike<number>).length / 4) | 0,
            );
            if (tCnt >= vertexCount) {
              const rawTan = sanitizeF32(tanAttr.array, vertexCount, 4);
              const normTan = new Float32Array(vertexCount * 4);
              // glTF 2.0 §3.7.2.1: unit xyz tangent vector and handedness w ∈ {-1, +1}.
              for (let i = 0; i < vertexCount * 4; i += 4) {
                const tx = rawTan[i]!, ty = rawTan[i + 1]!, tz = rawTan[i + 2]!;
                const len = Math.hypot(tx, ty, tz);
                const ok = Number.isFinite(len) && len > 1e-8;
                normTan[i] = ok ? tx / len : 1;
                normTan[i + 1] = ok ? ty / len : 0;
                normTan[i + 2] = ok ? tz / len : 0;
                normTan[i + 3] = rawTan[i + 3]! < 0 ? -1 : 1;
              }
              baseAttributes!.TANGENT = addAccessor(
                normTan,
                'VEC4',
                34962,
                5126,
                vertexCount,
              );
            }
          }

          // Core glTF 2.0 skinning attributes (`JOINTS_0`/`WEIGHTS_0`)
          const skinObj = obj as any;
          if (
            (skinObj.isSkinnedMesh || skinObj.type === 'SkinnedMesh') &&
            Array.isArray(skinObj.skeleton?.bones) &&
            skinObj.skeleton.bones.length > 0 &&
            geo.attributes.skinIndex?.array !== undefined &&
            geo.attributes.skinWeight?.array !== undefined
          ) {
            const rawSkelBones: any[] = skinObj.skeleton.bones.slice(0, MAX_BONES_PER_SKIN);
            // Deduplicate repeated bones in Skeleton.bones so glTF skins[].joints satisfies uniqueItems
            const boneToUnique = new Map<unknown, number>();
            const origBoneToUnique: number[] = new Array(rawSkelBones.length);
            let uniqueCount = 0;
            for (let bi = 0; bi < rawSkelBones.length; bi++) {
              const b = rawSkelBones[bi];
              let u = boneToUnique.get(b);
              if (u === undefined) {
                u = uniqueCount++;
                boneToUnique.set(b, u);
              }
              origBoneToUnique[bi] = u;
            }
            const boneCount = rawSkelBones.length;
            const si0 = geo.attributes.skinIndex;
            const sw0 = geo.attributes.skinWeight;
            // skinIndex1/skinWeight1 are ignored by Three.js rendering, so only
            // the 4-influence set is exported (see the TL114 audit note).
            if (
              (si0.count ?? 0) >= vertexCount &&
              (sw0.count ?? 0) >= vertexCount &&
              (si0.array as ArrayLike<number>).length >= vertexCount * 4 &&
              (sw0.array as ArrayLike<number>).length >= vertexCount * 4
            ) {
              const j0 = new Uint8Array(vertexCount * 4);
              const w0 = new Float32Array(vertexCount * 4);
              const srcJ0 = si0.array as ArrayLike<number>;
              const srcW0 = sw0.array as ArrayLike<number>;
              for (let vi = 0; vi < vertexCount; vi++) {
                const base = vi * 4;
                let sum = 0;
                for (let k = 0; k < 4; k++) {
                  const rawJ = Math.floor(Number(srcJ0[base + k]));
                  const rawW = Number(srcW0[base + k]);
                  const validJ =
                    Number.isFinite(rawJ) && rawJ >= 0 && rawJ < boneCount;
                  const cleanW =
                    validJ && Number.isFinite(rawW) && rawW > 0 ? rawW : 0;
                  j0[base + k] = validJ ? origBoneToUnique[rawJ]! : 0;
                  w0[base + k] = cleanW;
                  sum += cleanW;
                }
                if (sum > 1e-8) {
                  const inv = 1 / sum;
                  for (let k = 0; k < 4; k++) w0[base + k] *= inv;
                } else {
                  j0[base] = 0;
                  w0[base] = 1;
                }
              }
              baseAttributes!.JOINTS_0 = addAccessor(
                j0,
                'VEC4',
                34962,
                5121,
                vertexCount,
              );
              baseAttributes!.WEIGHTS_0 = addAccessor(
                w0,
                'VEC4',
                34962,
                5126,
                vertexCount,
              );
            }
          }
          return baseAttributes;
        };

        const hasIndices = Boolean(
          geo.index && geo.index.array && Math.floor(geo.index.count) > 0,
        );
        let idxCount = 0;
        let idxTyped: Uint16Array | Uint32Array | null = null;
        let idxCompType: 5123 | 5125 = vertexCount > 65535 ? 5125 : 5123;
        if (hasIndices) {
          idxCount = Math.floor(geo.index!.count);
          const rawIdx = geo.index!.array as ArrayLike<number>;
          const natMax =
            (rawIdx instanceof Uint16Array || rawIdx instanceof Uint32Array) &&
            rawIdx.length >= idxCount
              ? callNativeValidateIndices(rawIdx, idxCount, vertexCount)
              : 0xffffffff;
          let maxIdx = 0;
          if (natMax !== 0xffffffff) {
            maxIdx = natMax;
          } else {
            for (let i = 0; i < idxCount; i++) {
              const idx = rawIdx[i];
              if (
                typeof idx !== 'number' ||
                idx - idx !== 0 ||
                idx < 0 ||
                idx >= vertexCount
              ) {
                throw new Error(
                  `Vertex index out of bounds: index ${idx} >= vertex_count ${vertexCount}`,
                );
              }
              if (idx > maxIdx) maxIdx = idx;
            }
          }
          if (quantizeGlb && maxIdx <= 65534) {
            if (rawIdx instanceof Uint16Array) {
              idxTyped =
                rawIdx.length === idxCount ? rawIdx : rawIdx.subarray(0, idxCount);
            } else if (rawIdx instanceof Uint32Array && rawIdx.length >= idxCount) {
              idxTyped = new Uint16Array(idxCount);
              idxTyped.set(
                rawIdx.length === idxCount ? rawIdx : rawIdx.subarray(0, idxCount),
              );
            } else {
              idxTyped = new Uint16Array(idxCount);
              for (let i = 0; i < idxCount; i++) idxTyped[i] = rawIdx[i];
            }
            idxCompType = 5123;
          } else if (rawIdx instanceof Uint32Array && rawIdx.length >= idxCount) {
            idxTyped =
              rawIdx.length === idxCount ? rawIdx : rawIdx.subarray(0, idxCount);
            idxCompType = 5125;
          } else if (
            rawIdx instanceof Uint16Array &&
            rawIdx.length >= idxCount
          ) {
            idxTyped =
              rawIdx.length === idxCount ? rawIdx : rawIdx.subarray(0, idxCount);
            idxCompType = 5123;
          } else if (vertexCount > 65535 || rawIdx instanceof Uint32Array) {
            idxTyped = new Uint32Array(idxCount);
            for (let i = 0; i < idxCount; i++) idxTyped[i] = rawIdx[i];
            idxCompType = 5125;
          } else {
            idxTyped = new Uint16Array(idxCount);
            for (let i = 0; i < idxCount; i++) idxTyped[i] = rawIdx[i];
            idxCompType = 5123;
          }
        }

        const rawVariants = obj.userData?.variants;
        let variantWantsVertexColors = false;
        let variantExtension: {
          mappings: Array<{material: number; variants: number[]}>;
        } | null = null;
        if (rawVariants && typeof rawVariants === 'object') {
          const matToVarIndices = new Map<number, number[]>();
          for (const k of Object.keys(rawVariants)) {
            if (
              !k ||
              k === '__proto__' ||
              k === 'constructor' ||
              k === 'prototype'
            ) {
              continue;
            }
            const vMat = rawVariants[k];
            if (!vMat || typeof vMat !== 'object') continue;
            if ((vMat as {vertexColors?: boolean}).vertexColors === true) {
              variantWantsVertexColors = true;
            }
            let vIdx = variantNames.indexOf(k);
            if (vIdx === -1 && variantNames.length < 256) {
              vIdx = variantNames.length;
              variantNames.push(k);
            }
            if (vIdx === -1) continue;
            const mIdx = serializeMaterial(vMat);
            let list = matToVarIndices.get(mIdx);
            if (!list) {
              list = [];
              matToVarIndices.set(mIdx, list);
            }
            list.push(vIdx);
          }
          if (matToVarIndices.size > 0) {
            const mappings: Array<{material: number; variants: number[]}> = [];
            for (const [mIdx, vIndices] of matToVarIndices.entries()) {
              mappings.push({material: mIdx, variants: vIndices});
            }
            variantExtension = {mappings};
            nodeExtensionsUsed.add('KHR_materials_variants');
          }
        }

        const colAttr = geo.attributes.color;
        const cStep = colAttr?.itemSize === 4 ? 4 : 3;
        const canExportColors = Boolean(
          colAttr?.array &&
            colAttr.count >= vertexCount &&
            colAttr.array.length >= vertexCount * cStep,
        );
        let sharedColorAcc: number | null = null;
        const ensureColorAcc = (): number => {
          if (sharedColorAcc !== null) return sharedColorAcc;
          const cSrc = colAttr!.array as ArrayLike<number>;
          const nCols = vertexCount * 3;
          let colorArr: Float32Array;
          let knownInUnit: boolean | null = null;
          if (
            cSrc instanceof Float32Array &&
            cStep === 3 &&
            cSrc.length >= nCols
          ) {
            const cNat = callNativeSanitizeF32(cSrc, vertexCount, 3, 2);
            if (cNat) {
              colorArr =
                cNat[0] === 0
                  ? cSrc.length === nCols
                    ? cSrc
                    : cSrc.subarray(0, nCols)
                  : cNat.subarray(8, 8 + nCols);
              knownInUnit = cNat[7] === 1;
            } else {
              let clean = true;
              for (let i = 0; i < nCols; i++) {
                const v = cSrc[i]!;
                if (v - v !== 0 || v < 0) {
                  clean = false;
                  break;
                }
              }
              if (clean) {
                colorArr =
                  cSrc.length === nCols ? cSrc : cSrc.subarray(0, nCols);
              } else {
                colorArr = new Float32Array(nCols);
                for (let i = 0; i < nCols; i++) {
                  const v = cSrc[i]!;
                  colorArr[i] = v - v === 0 ? (v > 0 ? v : 0) : 1;
                }
              }
            }
          } else {
            const cNorm =
              cSrc instanceof Uint8Array
                ? 1 / 255
                : cSrc instanceof Uint16Array
                  ? 1 / 65535
                  : 1;
            colorArr = new Float32Array(nCols);
            for (let i = 0; i < vertexCount; i++) {
              for (let k = 0; k < 3; k++) {
                const v = cSrc[i * cStep + k]! * cNorm;
                colorArr[i * 3 + k] = v - v === 0 ? (v > 0 ? v : 0) : 1;
              }
            }
          }
          if (quantizeGlb) {
            let inUnit = knownInUnit ?? true;
            if (knownInUnit === null) {
              for (let i = 0; i < colorArr.length; i++) {
                if (colorArr[i]! > 1) {
                  inUnit = false;
                  break;
                }
              }
            }
            if (inUnit) {
              const q = new Uint8Array(vertexCount * 4);
              for (let i = 0; i < vertexCount; i++) {
                q[i * 4] = Math.round(colorArr[i * 3]! * 255);
                q[i * 4 + 1] = Math.round(colorArr[i * 3 + 1]! * 255);
                q[i * 4 + 2] = Math.round(colorArr[i * 3 + 2]! * 255);
                q[i * 4 + 3] = 0;
              }
              sharedColorAcc = addAccessor(
                q,
                'VEC3',
                34962,
                5121,
                vertexCount,
                undefined,
                undefined,
                true,
                4,
              );
              return sharedColorAcc;
            }
          }
          sharedColorAcc = addAccessor(
            colorArr,
            'VEC3',
            34962,
            5126,
            vertexCount,
          );
          return sharedColorAcc;
        };
        let normalFallbackColorAcc: number | null = null;
        const buildPrimAttributes = (
          matRef: Material | null | undefined,
        ): Record<string, number> => {
          const attrs = {...ensureBaseAttributes()};
          if (canExportColors) {
            const m = matRef as
              | (Material & {vertexColors?: boolean; map?: unknown})
              | null
              | undefined;
            const mc = m?.color;
            if (
              variantWantsVertexColors ||
              !m ||
              m.vertexColors === true ||
              (!(m as any)._vcExplicitFalse &&
                !m.map &&
                (!mc ||
                  ((mc.r ?? 1) >= 0.999 &&
                    (mc.g ?? 1) >= 0.999 &&
                    (mc.b ?? 1) >= 0.999)))
            ) {
              attrs.COLOR_0 = ensureColorAcc();
            }
          } else if (
            options?.portability !== 'three-live' &&
            matRef &&
            ((matRef as any).isMeshNormalMaterial ||
              (matRef as any).type === 'MeshNormalMaterial') &&
            attrs.NORMAL !== undefined &&
            geo.attributes.normal?.array !== undefined
          ) {
            if (normalFallbackColorAcc === null) {
              const nArr = sanitizeF32(geo.attributes.normal.array, vertexCount, 3);
              const nc = new Float32Array(vertexCount * 3);
              // SHADE-15: match the extras.tsl graph: world-space normals (via
              // the cofactor of the node's world 3x3) and an sRGB decode, since
              // Three.js writes n * 0.5 + 0.5 to the framebuffer unconverted.
              const we = (obj as any).matrixWorld?.elements;
              const m3 =
                Array.isArray(we) || ArrayBuffer.isView(we)
                  ? [we[0], we[1], we[2], we[4], we[5], we[6], we[8], we[9], we[10]].map((v) =>
                      Number.isFinite(v) ? Number(v) : 0,
                    )
                  : [1, 0, 0, 0, 1, 0, 0, 0, 1];
              // Columns a=(m0,m1,m2), b=(m3,m4,m5), c=(m6,m7,m8); cofactor
              // columns are b x c, c x a, a x b (normal matrix up to scale).
              const cx = (p: number, q: number) => [
                m3[p + 1]! * m3[q + 2]! - m3[p + 2]! * m3[q + 1]!,
                m3[p + 2]! * m3[q]! - m3[p]! * m3[q + 2]!,
                m3[p]! * m3[q + 1]! - m3[p + 1]! * m3[q]!,
              ];
              const c0 = cx(3, 6);
              const c1 = cx(6, 0);
              const c2 = cx(0, 3);
              // det = a . (b x c); the normal matrix is cofactor / det.
              const detSign = m3[0]! * c0[0]! + m3[1]! * c0[1]! + m3[2]! * c0[2]! < 0 ? -1 : 1;
              const dec = (v: number) =>
                v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
              for (let vi = 0; vi < vertexCount; vi++) {
                const b = vi * 3;
                const ox = nArr[b]!, oy = nArr[b + 1]!, oz = nArr[b + 2]!;
                const nx = c0[0]! * ox + c1[0]! * oy + c2[0]! * oz;
                const ny = c0[1]! * ox + c1[1]! * oy + c2[1]! * oz;
                const nz = c0[2]! * ox + c1[2]! * oy + c2[2]! * oz;
                const len = (Math.hypot(nx, ny, nz) || 1) * detSign;
                nc[b] = dec(Math.min(1, Math.max(0, (nx / len) * 0.5 + 0.5)));
                nc[b + 1] = dec(Math.min(1, Math.max(0, (ny / len) * 0.5 + 0.5)));
                nc[b + 2] = dec(Math.min(1, Math.max(0, (nz / len) * 0.5 + 0.5)));
              }
              normalFallbackColorAcc = addAccessor(nc, 'VEC3', 34962, 5126, vertexCount);
            }
            attrs.COLOR_0 = normalFallbackColorAcc;
          }
          return attrs;
        };

        const objMat = (obj as {material?: Material | Material[]}).material;
        const isMatArray = Array.isArray(objMat);
        const useGroups =
          isMatArray && Array.isArray(geo.groups) && geo.groups.length > 0;
        const primitives: GltfPrimitive[] = [];
        const addIdxAcc = (arr: Uint16Array | Uint32Array) =>
          addAccessor(arr, 'SCALAR', 34963, idxCompType, arr.length);
        const checkIdxQuota = (n: number) => {
          totalIndices += n;
          if (totalIndices > securityLimits.maxIndices) {
            throw new Error(
              `Scene exceeds maximum allowed indices (${totalIndices}/${securityLimits.maxIndices})`,
            );
          }
        };
        let meshMorphTargets: Array<Record<string, number>> | undefined;
        let meshMorphWeights: number[] | undefined;
        const rawMorphPos = Array.isArray(geo.morphAttributes?.position)
          ? (geo.morphAttributes.position as Array<{array?: unknown; count?: number}>)
          : null;
        if (rawMorphPos && rawMorphPos.length > 0) {
          const numMorphs = Math.min(
            MAX_MORPH_TARGETS_PER_MESH,
            rawMorphPos.length,
          );
          if (
            (totalVertices += vertexCount * numMorphs) >
            securityLimits.maxVertices
          ) {
            throw new Error(
              `Scene exceeds maximum allowed vertices including morph targets (${totalVertices}/${securityLimits.maxVertices})`,
            );
          }
          const isRelative = Boolean(geo.morphTargetsRelative);
          const rawMorphNorm = Array.isArray(geo.morphAttributes?.normal)
            ? (geo.morphAttributes.normal as Array<{array?: unknown; count?: number}>)
            : null;
          const baseNormArr =
            !isRelative &&
            rawMorphNorm &&
            geo.attributes.normal?.array !== undefined
              ? sanitizeF32(geo.attributes.normal.array, vertexCount, 3)
              : null;
          const builtTargets: Array<Record<string, number>> = [];
          let zeroDeltaAcc = -1;
          const zeroDelta = (): number =>
            zeroDeltaAcc >= 0
              ? zeroDeltaAcc
              : (zeroDeltaAcc = addAccessor(
                  new Float32Array(vertexCount * 3),
                  'VEC3',
                  34962,
                  5126,
                  vertexCount,
                  [0, 0, 0],
                  [0, 0, 0],
                ));
          for (let ti = 0; ti < numMorphs; ti++) {
            const mp = rawMorphPos[ti];
            if (!mp || mp.array === undefined) {
              // Keep a zero-delta placeholder so `weights[k]` and
              // `morphTargetInfluences[k]` tracks stay index-aligned.
              builtTargets.push({POSITION: zeroDelta()});
              continue;
            }
            assertFloatAttr(mp.array);
            const rawArr = sanitizeF32(mp.array, vertexCount, 3);
            const deltaPos = new Float32Array(vertexCount * 3);
            let tMinX = Infinity,
              tMinY = Infinity,
              tMinZ = Infinity;
            let tMaxX = -Infinity,
              tMaxY = -Infinity,
              tMaxZ = -Infinity;
            for (let vi = 0, len = vertexCount * 3; vi < len; vi += 3) {
              const dx = isRelative ? rawArr[vi]! : rawArr[vi]! - posArr[vi]!;
              const dy = isRelative
                ? rawArr[vi + 1]!
                : rawArr[vi + 1]! - posArr[vi + 1]!;
              const dz = isRelative
                ? rawArr[vi + 2]!
                : rawArr[vi + 2]! - posArr[vi + 2]!;
              deltaPos[vi] = dx;
              deltaPos[vi + 1] = dy;
              deltaPos[vi + 2] = dz;
              if (dx < tMinX) tMinX = dx;
              if (dx > tMaxX) tMaxX = dx;
              if (dy < tMinY) tMinY = dy;
              if (dy > tMaxY) tMaxY = dy;
              if (dz < tMinZ) tMinZ = dz;
              if (dz > tMaxZ) tMaxZ = dz;
            }
            const tRec: Record<string, number> = {
              POSITION: addAccessor(
                deltaPos,
                'VEC3',
                34962,
                5126,
                vertexCount,
                [
                  Number.isFinite(tMinX) ? tMinX : 0,
                  Number.isFinite(tMinY) ? tMinY : 0,
                  Number.isFinite(tMinZ) ? tMinZ : 0,
                ],
                [
                  Number.isFinite(tMaxX) ? tMaxX : 0,
                  Number.isFinite(tMaxY) ? tMaxY : 0,
                  Number.isFinite(tMaxZ) ? tMaxZ : 0,
                ],
              ),
            };
            const mn = rawMorphNorm?.[ti];
            if (mn && mn.array !== undefined && (isRelative || baseNormArr)) {
              assertFloatAttr(mn.array);
              const rawNArr = sanitizeF32(mn.array, vertexCount, 3);
              const deltaNorm = new Float32Array(vertexCount * 3);
              for (let vi = 0, len = vertexCount * 3; vi < len; vi++) {
                deltaNorm[vi] = isRelative
                  ? rawNArr[vi]!
                  : rawNArr[vi]! - baseNormArr![vi]!;
              }
              tRec.NORMAL = addAccessor(
                deltaNorm,
                'VEC3',
                34962,
                5126,
                vertexCount,
              );
            }
            builtTargets.push(tRec);
          }
          if (builtTargets.some((tg) => tg.NORMAL !== undefined)) {
            for (const tg of builtTargets) {
              if (tg.NORMAL === undefined) tg.NORMAL = zeroDelta();
            }
          }
          if (builtTargets.length > 0) {
            meshMorphTargets = builtTargets;
            const rawInf = (obj as any).morphTargetInfluences;
            meshMorphWeights = builtTargets.map((_, idx) =>
              Array.isArray(rawInf) ? finUsd(rawInf[idx], 0) : 0,
            );
          }
        }

        const pushPrim = (
          m: Material | undefined,
          indices?: number,
        ): void => {
          const prim: GltfPrimitive = {
            attributes: buildPrimAttributes(m),
            material: m ? serializeMaterial(m) : ensureDefaultMaterial(),
            ...(indices !== undefined ? {indices} : {}),
            ...(primMode !== undefined ? {mode: primMode} : {}),
            ...(meshMorphTargets ? {targets: meshMorphTargets} : {}),
            ...(variantExtension
              ? {extensions: {KHR_materials_variants: variantExtension}}
              : {}),
          };
          primitives.push(prim);
          if (
            primMode === undefined &&
            !(obj as any).isPoints &&
            !(obj as any).isLine &&
            !(obj as any).isLineSegments &&
            !(obj as any).isLineLoop
          ) {
            const wmSpec = resolveWorldMetricUvSpec(obj, geo, m);
            if (wmSpec) pendingWm.push([nodes.length, meshes.length, prim, wmSpec]);
          }
        };

        if (useGroups) {
          const matArr = objMat as Material[];
          const drawLimit = hasIndices ? idxCount : vertexCount;
          for (const g of geo.groups) {
            if (!g || typeof g !== 'object') continue;
            const start = Math.max(0, Math.floor(Number(g.start) || 0));
            if (start >= drawLimit) continue;
            const rawCount =
              g.count === undefined || g.count === Infinity
                ? drawLimit - start
                : Math.floor(Number(g.count) || 0);
            const count = Math.min(drawLimit - start, rawCount);
            if (count <= 0) continue;

            const mIdx =
              g.materialIndex === undefined
                ? 0
                : Math.floor(Number(g.materialIndex));
            if (!Number.isFinite(mIdx) || mIdx < 0 || mIdx >= matArr.length) {
              continue;
            }
            const gMat = matArr[mIdx];
            if (!gMat || gMat.visible === false) continue;

            checkIdxQuota(count);
            let primIndicesAcc: number;
            if (hasIndices && idxTyped) {
              primIndicesAcc = addIdxAcc(
                start === 0 && count === idxCount
                  ? idxTyped
                  : idxTyped.subarray(start, start + count),
              );
            } else {
              const seq =
                vertexCount > 65535
                  ? new Uint32Array(count)
                  : new Uint16Array(count);
              for (let i = 0; i < count; i++) seq[i] = start + i;
              primIndicesAcc = addIdxAcc(seq);
            }
            pushPrim(gMat, primIndicesAcc);
          }
        } else {
          if (hasIndices && idxTyped) checkIdxQuota(idxCount);
          const rawMat = isMatArray
            ? (objMat as Material[])[0]
            : (objMat as Material | undefined);
          if (!(isMatArray && !rawMat) && rawMat?.visible !== false) {
            pushPrim(
              rawMat,
              hasIndices && idxTyped ? addIdxAcc(idxTyped) : undefined,
            );
          }
        }

        const maybeInst = obj as Partial<InstancedMesh>;
        if (
          primitives.length > 0 &&
          maybeInst.isInstancedMesh &&
          typeof maybeInst.count === 'number' &&
          maybeInst.count > 0 &&
          maybeInst.instanceMatrix?.array
        ) {
          if (maybeInst.count > 10000) {
            throw new Error(
              `InstancedMesh count (${maybeInst.count}) exceeds SECURITY_3D_MAX_INSTANCES_PER_MESH (10000)`,
            );
          }
          const instCount = Math.floor(maybeInst.count);
          const matArray = maybeInst.instanceMatrix.array as Float32Array;
          const packedTrs =
            matArray instanceof Float32Array && matArray.length >= instCount * 16
              ? callNativeDecomposeMat4Batch(matArray, instCount)
              : null;
          let tArr: Float32Array;
          let rArr: Float32Array;
          let sArr: Float32Array;
          if (packedTrs) {
            tArr = packedTrs.subarray(0, instCount * 3);
            rArr = packedTrs.subarray(instCount * 3, instCount * 7);
            sArr = packedTrs.subarray(instCount * 7, instCount * 10);
          } else {
            tArr = new Float32Array(instCount * 3);
            rArr = new Float32Array(instCount * 4);
            sArr = new Float32Array(instCount * 3);
            for (let inst = 0; inst < instCount; inst++) {
              const trs = decomposeMat4ToTRS(matArray, inst * 16);
              tArr[inst * 3] = trs.t[0];
              tArr[inst * 3 + 1] = trs.t[1];
              tArr[inst * 3 + 2] = trs.t[2];
              rArr[inst * 4] = trs.r[0];
              rArr[inst * 4 + 1] = trs.r[1];
              rArr[inst * 4 + 2] = trs.r[2];
              rArr[inst * 4 + 3] = trs.r[3];
              sArr[inst * 3] = trs.s[0];
              sArr[inst * 3 + 1] = trs.s[1];
              sArr[inst * 3 + 2] = trs.s[2];
            }
          }
          const instAttrs: Record<string, number> = {
            TRANSLATION: addAccessor(tArr, 'VEC3', 0, 5126, instCount),
            ROTATION: addAccessor(rArr, 'VEC4', 0, 5126, instCount),
            SCALE: addAccessor(sArr, 'VEC3', 0, 5126, instCount),
          };
          if (
            maybeInst.instanceColor?.array &&
            maybeInst.instanceColor.array.length >= instCount * 3
          ) {
            const cSrc = maybeInst.instanceColor.array as ArrayLike<number>;
            const nIc = instCount * 3;
            const icNat =
              cSrc instanceof Float32Array
                ? callNativeSanitizeF32(cSrc, instCount, 3, 3)
                : null;
            let cArr: Float32Array;
            if (icNat) {
              cArr =
                icNat[0] === 0
                  ? (cSrc as Float32Array).length === nIc
                    ? (cSrc as Float32Array)
                    : (cSrc as Float32Array).subarray(0, nIc)
                  : icNat.subarray(8, 8 + nIc);
            } else {
              cArr = new Float32Array(nIc);
              for (let i = 0; i < nIc; i++) {
                const v = Number(cSrc[i]);
                cArr[i] = v - v === 0 ? v : 1;
              }
            }
            instAttrs._COLOR_0 = addAccessor(cArr, 'VEC3', 0, 5126, instCount);
          }
          node.extensions = {
            ...(node.extensions || {}),
            EXT_mesh_gpu_instancing: {attributes: instAttrs},
          };
          nodeExtensionsUsed.add('EXT_mesh_gpu_instancing');
        }

        if (
          obj.userData?.sectionCap === false ||
          Boolean(geo?.parameters?.cutaway)
        ) {
          node.extras = {...(node.extras || {}), sectionCap: false};
        }
        if (primitives.length > 0) {
          const meshIdx = meshes.length;
          meshes.push({
            primitives,
            name: obj.name,
            ...(meshMorphWeights ? {weights: meshMorphWeights} : {}),
            ...(node.extras ? {extras: node.extras} : {}),
          });
          node.mesh = meshIdx;
        }
      }
    }

    if (
      (obj as any).isCamera ||
      obj.type === 'PerspectiveCamera' ||
      obj.type === 'OrthographicCamera'
    ) {
      const camIdx = pushGltfCamera(obj);
      if (camIdx >= 0) node.camera = camIdx;
    }

    const nodeIdx = nodes.length;
    nodes.push(node);
    nodeObjects.push(obj);
    if (
      typeof node.mesh === 'number' &&
      ((obj as any).isSkinnedMesh || (obj as any).type === 'SkinnedMesh') &&
      Array.isArray((obj as any).skeleton?.bones) &&
      (obj as any).skeleton.bones.length > 0 &&
      meshes[node.mesh]?.primitives?.[0]?.attributes?.JOINTS_0 !== undefined
    ) {
      pendingSkins.push({
        nodeIdx,
        obj,
        skeleton: (obj as any).skeleton,
      });
    }
    nodeMorphCounts.push(
      typeof node.mesh === 'number' && Array.isArray(meshes[node.mesh]?.weights)
        ? meshes[node.mesh].weights.length
        : 0,
    );
    parentKids.push(nodeIdx);

    const kids = obj.children;
    if (Array.isArray(kids) && kids.length > 0) {
      const childIndices: number[] = [];
      node.children = childIndices;
      for (let i = kids.length - 1; i >= 0; i--) {
        nodeStack.push({obj: kids[i], parentKids: childIndices});
      }
    }
  }
  if (pendingKhrLights.length > 0) {
    const quatFromMat4 = (e: ArrayLike<number>): [number, number, number, number] => {
      const sx = Math.hypot(e[0], e[1], e[2]) || 1;
      const sy = Math.hypot(e[4], e[5], e[6]) || 1;
      const sz = Math.hypot(e[8], e[9], e[10]) || 1;
      const m00 = e[0] / sx, m10 = e[1] / sx, m20 = e[2] / sx;
      const m01 = e[4] / sy, m11 = e[5] / sy, m21 = e[6] / sy;
      const m02 = e[8] / sz, m12 = e[9] / sz, m22 = e[10] / sz;
      const tr = m00 + m11 + m22;
      let qx = 0, qy = 0, qz = 0, qw = 1;
      if (tr > 0) {
        const s = 0.5 / Math.sqrt(tr + 1);
        qw = 0.25 / s;
        qx = (m21 - m12) * s;
        qy = (m02 - m20) * s;
        qz = (m10 - m01) * s;
      } else if (m00 > m11 && m00 > m22) {
        const s = 2 * Math.sqrt(Math.max(1e-12, 1 + m00 - m11 - m22));
        qw = (m21 - m12) / s;
        qx = 0.25 * s;
        qy = (m01 + m10) / s;
        qz = (m02 + m20) / s;
      } else if (m11 > m22) {
        const s = 2 * Math.sqrt(Math.max(1e-12, 1 + m11 - m00 - m22));
        qw = (m02 - m20) / s;
        qx = (m01 + m10) / s;
        qy = 0.25 * s;
        qz = (m12 + m21) / s;
      } else {
        const s = 2 * Math.sqrt(Math.max(1e-12, 1 + m22 - m00 - m11));
        qw = (m10 - m01) / s;
        qx = (m02 + m20) / s;
        qy = (m12 + m21) / s;
        qz = 0.25 * s;
      }
      const n = Math.hypot(qx, qy, qz, qw) || 1;
      return [qx / n, qy / n, qz / n, qw / n];
    };
    const mulQuat = (
      a: [number, number, number, number],
      b: [number, number, number, number],
    ): [number, number, number, number] => [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
    for (const p of pendingKhrLights) {
      const khrIdx = khrLights.length;
      const pAny = p.obj as any;
      const khrExtras: Record<string, unknown> = {};
      if (p.shadowSpec) khrExtras.shadow = p.shadowSpec;
      if (p.isRectArea && p.rectWidth && p.rectHeight) {
        khrExtras.rectAreaLight = {
          width: p.rectWidth,
          height: p.rectHeight,
          ...(p.rectLuminance !== undefined ? {luminance: p.rectLuminance} : {}),
        };
      }
      const pDecay = pAny.decay;
      if (
        (p.lightType === 'point' || p.lightType === 'spot') &&
        typeof pDecay === 'number' &&
        Number.isFinite(pDecay) &&
        pDecay >= 0 &&
        Math.abs(pDecay - 2) > 1e-6
      ) {
        khrExtras.decay = Math.min(4, pDecay);
      }
      const pRawXr = pAny.userData?.xr;
      const pRole = parseLightRoleFromXR(pRawXr);
      const pMoods = parseLightMoodOverridesFromXR(pRawXr);
      const hasPMoods = Object.keys(pMoods).length > 0;
      if (pRole || hasPMoods) {
        khrExtras.xr = {
          ...(pRole ? {role: pRole} : {}),
          ...(hasPMoods ? {moods: pMoods} : {}),
        };
      }
      khrLights.push({
        name: p.obj.name || `Light_${khrIdx}`,
        type: p.lightType,
        color: [
          Math.max(0, Math.min(1, finUsd(pAny.color?.r, 1))),
          Math.max(0, Math.min(1, finUsd(pAny.color?.g, 1))),
          Math.max(0, Math.min(1, finUsd(pAny.color?.b, 1))),
        ],
        intensity:
          p.rectIntensity !== undefined
            ? p.rectIntensity
            : Math.max(0, finUsd(pAny.intensity, 1)),
        ...(p.range > 0 && (p.lightType === 'point' || p.lightType === 'spot')
          ? {range: p.range}
          : {}),
        ...(p.lightType === 'spot'
          ? {
              spot: {
                innerConeAngle: p.innerAngle,
                outerConeAngle: p.outerAngle,
              },
            }
          : {}),
        ...(Object.keys(khrExtras).length > 0 ? {extras: khrExtras} : {}),
      });
      khrLightObjects.push(p.obj);
      p.node.extensions = {
        ...(p.node.extensions || {}),
        KHR_lights_punctual: {light: khrIdx},
      };
      nodeExtensionsUsed.add('KHR_lights_punctual');
      // RectAreaLight already aims along its own local -Z (matching KHR_lights_punctual spot);
      // do not overwrite its quaternion with a target-derived orientation.
      if (!p.isRectArea && (p.lightType === 'directional' || p.lightType === 'spot')) {
        const rvx = p.dLen > 1e-6 ? p.dx / p.dLen : 0;
        const rvy = p.dLen > 1e-6 ? p.dy / p.dLen : -1;
        const rvz = p.dLen > 1e-6 ? p.dz / p.dLen : 0;
        const worldQ = quatFromMinusZ(rvx, rvy, rvz);
        const par = (p.obj as any).parent;
        const pe: ArrayLike<number> | undefined =
          par && par !== scene ? par.matrixWorld?.elements : undefined;
        if (pe && pe.length === 16) {
          const pq = quatFromMat4(pe);
          const invPq: [number, number, number, number] = [-pq[0], -pq[1], -pq[2], pq[3]];
          p.node.rotation = mulQuat(invPq, worldQ);
        } else {
          p.node.rotation = worldQ;
          if (p.lightType === 'directional' && (p.tx || p.ty || p.tz)) {
            p.node.translation = [p.px - p.tx, p.py - p.ty, p.pz - p.tz];
          }
        }
      }
    }
  }

  for (let ni = 0; ni < nodes.length; ni++) {
    const n = nodes[ni];
    if (n.children && n.children.length === 0) {
      delete n.children;
    } else if (
      n.children &&
      n.children.length > 0 &&
      (n.extras?.xr?.lod ||
        n.extensions?.ANDROID_xr_scenecore?.lod ||
        (nodeObjects[ni] as {isLOD?: boolean})?.isLOD)
    ) {
      n.extensions = {
        ...(n.extensions || {}),
        MSFT_lod: {ids: [...n.children]},
      };
      nodeExtensionsUsed.add('MSFT_lod');
    }
  }

  if (pendingSkins.length > 0) {
    const objToNodeIdx = new Map<unknown, number>();
    for (let ni = 0; ni < nodeObjects.length; ni++) {
      objToNodeIdx.set(nodeObjects[ni], ni);
    }
    const parentOfNode = new Int32Array(nodes.length).fill(-1);
    for (let ni = 0; ni < nodes.length; ni++) {
      const ch = nodes[ni]?.children;
      if (Array.isArray(ch)) {
        for (const ci of ch) {
          if (typeof ci === 'number' && ci >= 0 && ci < nodes.length) {
            parentOfNode[ci] = ni;
          }
        }
      }
    }
    const stripSkinAttrs = (nIdx: number) => {
      const mIdx = nodes[nIdx]?.mesh;
      if (typeof mIdx !== 'number' || !meshes[mIdx]?.primitives) return;
      for (const p of meshes[mIdx].primitives) {
        if (p?.attributes) {
          delete p.attributes.JOINTS_0;
          delete p.attributes.WEIGHTS_0;
          delete p.attributes.JOINTS_1;
          delete p.attributes.WEIGHTS_1;
        }
      }
    };
    const skinDedup = new Map<unknown, Map<string, number>>();
    let matricesUpdatedForSkins = false;
    for (const ps of pendingSkins) {
      const skel = ps.skeleton;
      const rawBones: any[] = Array.isArray(skel?.bones)
        ? skel.bones.slice(0, MAX_BONES_PER_SKIN)
        : [];
      if (rawBones.length === 0) {
        stripSkinAttrs(ps.nodeIdx);
        continue;
      }
      const jointIndices: number[] = [];
      const uniqueOrigIndices: number[] = [];
      const seenJointNode = new Set<number>();
      let allAttached = true;
      for (let bi = 0; bi < rawBones.length; bi++) {
        const jIdx = objToNodeIdx.get(rawBones[bi]);
        if (jIdx === undefined) {
          allAttached = false;
          break;
        }
        if (!seenJointNode.has(jIdx)) {
          seenJointNode.add(jIdx);
          jointIndices.push(jIdx);
          uniqueOrigIndices.push(bi);
        }
      }
      if (!allAttached || jointIndices.length === 0) {
        stripSkinAttrs(ps.nodeIdx);
        continue;
      }

      // Per Three.js GLTFExporter, always compose IBM = boneInverse * bindMatrix when bindMatrix is present.
      const bmElems: ArrayLike<number> | undefined =
        ps.obj.bindMatrix?.elements?.length === 16
          ? ps.obj.bindMatrix.elements
          : undefined;
      let isBindIdentity = true;
      const bindMat = new Float32Array(16);
      if (bmElems) {
        for (let k = 0; k < 16; k++) {
          const v = finUsd(bmElems[k], k % 5 === 0 ? 1 : 0);
          bindMat[k] = v;
          if (Math.abs(v - (k % 5 === 0 ? 1 : 0)) > 1e-6) isBindIdentity = false;
        }
      }
      const bindKey = isBindIdentity
        ? 'I'
        : Array.from(bindMat, (v) => v.toFixed(5)).join(',');
      let byBind = skinDedup.get(skel);
      if (byBind && byBind.has(bindKey)) {
        nodes[ps.nodeIdx].skin = byBind.get(bindKey)!;
        continue;
      }
      if (skins.length >= MAX_SKINS_PER_SCENE) {
        stripSkinAttrs(ps.nodeIdx);
        continue;
      }

      if (
        (!Array.isArray(skel.boneInverses) ||
          skel.boneInverses.length < rawBones.length) &&
        typeof skel.calculateInverses === 'function'
      ) {
        scene.updateMatrixWorld(true);
        matricesUpdatedForSkins = true;
        skel.calculateInverses();
      }
      const ibmData = new Float32Array(jointIndices.length * 16);
      const tmpInv = new Float32Array(16);
      const tmpOut = new Float32Array(16);
      for (let uj = 0; uj < jointIndices.length; uj++) {
        const bi = uniqueOrigIndices[uj]!;
        const invMat = skel.boneInverses?.[bi]?.elements as
          | ArrayLike<number>
          | undefined;
        let validInv = false;
        if (invMat && invMat.length === 16) {
          for (let k = 0; k < 16; k++) {
            tmpInv[k] = finUsd(invMat[k], k % 5 === 0 ? 1 : 0);
          }
          // Reject zeroed/singular Matrix4.invert() results (e.g. zero-scale bone)
          if (Math.abs(tmpInv[15]!) > 1e-6) validInv = true;
        }
        if (!validInv) {
          if (!matricesUpdatedForSkins) {
            scene.updateMatrixWorld(true);
            matricesUpdatedForSkins = true;
          }
          const bWorld = rawBones[bi]?.matrixWorld?.elements as
            | ArrayLike<number>
            | undefined;
          if (bWorld && bWorld.length === 16) {
            const bw = new Float32Array(16);
            for (let k = 0; k < 16; k++) {
              bw[k] = finUsd(bWorld[k], k % 5 === 0 ? 1 : 0);
            }
            if (!mat4Invert(tmpInv, bw) || Math.abs(tmpInv[15]!) <= 1e-6) {
              tmpInv.fill(0);
              tmpInv[0] = tmpInv[5] = tmpInv[10] = tmpInv[15] = 1;
            }
          } else {
            tmpInv.fill(0);
            tmpInv[0] = tmpInv[5] = tmpInv[10] = tmpInv[15] = 1;
          }
        }
        if (!isBindIdentity) {
          mat4Multiply(tmpOut, tmpInv, bindMat);
          ibmData.set(tmpOut, uj * 16);
        } else {
          ibmData.set(tmpInv, uj * 16);
        }
      }

      const jointSet = new Set<number>(jointIndices);
      const rootJoints = jointIndices.filter(
        (ji) => !jointSet.has(parentOfNode[ji]!),
      );
      const ibmAcc = addAccessor(
        ibmData,
        'MAT4',
        0,
        5126,
        jointIndices.length,
      );
      const skinIdx = skins.length;
      skins.push({
        ...(ps.obj.name ? {name: `${ps.obj.name}_Skin`} : {}),
        joints: jointIndices,
        inverseBindMatrices: ibmAcc,
        ...(rootJoints.length === 1 ? {skeleton: rootJoints[0]} : {}),
      });
      if (!byBind) {
        byBind = new Map<string, number>();
        skinDedup.set(skel, byBind);
      }
      byBind.set(bindKey, skinIdx);
      nodes[ps.nodeIdx].skin = skinIdx;
    }
  }

  // Auto-bake procedural animate(time), requestAnimationFrame, or setAnimationLoop callback
  const resolvedAnim = resolveProceduralAnimate(scene, options);
  const visibilityScaleFallback =
    options?.visibilityScaleFallback ?? options?.portability !== 'three-live';
  const trackedMixerActions = getMixerActions();
  const mixerTimesBeforeBake = trackedMixerActions.map((e) =>
    Number.isFinite(Number(e.mixer?.time)) ? Number(e.mixer.time) : 0,
  );
  const bakedChannelKeys = new Set<string>();

  const gltfAnimations: any[] = [];
  // Phase C8b: Attempt lossless AST lowering of simple continuous `animate()`
  // functions into `KHR_interactivity` `event/onTick` BEFORE sampling mutates scene state.
  // tslint:disable-next-line:no-any
  let onTickCompiled: any = null;
  let onTickDiag: LoweringDiagnostic | null = null;
  let skipProceduralBake = false;
  if (
    resolvedAnim &&
    nodeObjects.length > 0 &&
    options?.compileAnimateToGraph !== false
  ) {
    const onTickCompiler = getSharedRegistry().compileAnimateToOnTick;
    if (typeof onTickCompiler === 'function') {
      const sceneUdPre = (scene as any).userData ?? {};
      const gObjPre = globalThis as Record<string, unknown>;
      const explicitTakesDtPre =
        options?.animateTakesDt ??
        (typeof sceneUdPre.animateTakesDt === 'boolean'
          ? sceneUdPre.animateTakesDt
          : undefined);
      const fallbackSrcPre =
        resolvedAnim.isGlobalAnimate ||
        (resolvedAnim.isRaf && resolvedAnim.fn?.name === 'animate')
          ? getCapturedAnimateSource()
          : null;
      const takesDtPre = resolvedAnim.isMs
        ? false
        : explicitTakesDtPre !== undefined
          ? Boolean(explicitTakesDtPre)
          : (resolvedAnim.isGlobalAnimate &&
              Boolean(gObjPre['__three_live_animate_takes_dt__'])) ||
            detectAnimateTakesDt(resolvedAnim.fn, fallbackSrcPre);
      onTickCompiled = onTickCompiler({
        animateFn: resolvedAnim.fn,
        fallbackSource: fallbackSrcPre,
        takesDt: takesDtPre,
        isMs: Boolean(resolvedAnim.isMs),
        scene,
        nodeObjects,
        gltfNodes: nodes,
        materialObjects,
        gltfMaterials: materials,
      });
      if (onTickCompiled) {
        const isThreeLiveOnly = options?.portability === 'three-live';
        // INTERACT-8: the onTick graph is merged with the callback-traced /
        // declarative interactivity graph only after tracing (much later). That
        // merge can overflow the runtime caps, in which case the onTick graph is
        // dropped, so the baked fallback clip may only be skipped when no other
        // interactivity source exists (the onTick graph alone is always within caps).
        const sceneUdI = (scene as any).userData ?? {};
        const hasOtherInteractivity =
          Boolean(sceneUdI.interactivity) ||
          Boolean(sceneUdI.gltfExtensions?.KHR_interactivity) ||
          nodes.some((n: any) => n?.extras?.interactivity != null) ||
          nodeObjects.some((o: any) => o?.userData?.interactivity != null);
        const omitFallbackClip = isThreeLiveOnly && !hasOtherInteractivity;
        if (omitFallbackClip) {
          skipProceduralBake = true;
        }
        const diag: LoweringDiagnostic = {
          code: 'TL115',
          severity: 'warning',
          message: `Procedural animate() losslessly lowered to KHR_interactivity event/onTick (${onTickCompiled.nodeCount} graph nodes)${omitFallbackClip ? '' : ' with portable baked fallback clip'}.`,
          hint: isThreeLiveOnly && !omitFallbackClip
            ? 'Fallback clip kept: other userData.interactivity is merged into the same graph later.'
            : 'Author declarative node.userData.interactivity or set portability: "three-live" to omit the baked fallback clip.',
        };
        onTickDiag = diag;
        lastConversionDiagnostics.push(diag);
        options?.diagnosticsOut?.push(diag);
      }
    }
  }

  if (resolvedAnim && nodeObjects.length > 0 && !skipProceduralBake) {
    const animateFn = resolvedAnim.fn;
    // Explicit options win; otherwise honor per-scene `scene.userData.animationDuration`
    // (seconds) and `scene.userData.animationFps` authored next to `animate(t)`.
    const sceneUd = (scene as any).userData ?? {};
    const duration = Math.max(
      0.01,
      Math.min(60.0, finUsd(options?.duration ?? sceneUd.animationDuration, 4.0)),
    );
    const fps = Math.max(1, Math.min(120, finUsd(options?.fps ?? sceneUd.animationFps, 15)));
    const rawSteps = Math.max(2, Math.round(duration * fps) + 1);
    const numSteps = Math.min(MAX_BAKE_STEPS, rawSteps);
    const times = new Float32Array(numSteps);

    const saved = nodeObjects.map((o) => {
      let qx = finUsd(o.quaternion?.x, 0),
        qy = finUsd(o.quaternion?.y, 0),
        qz = finUsd(o.quaternion?.z, 0),
        qw = finUsd(o.quaternion?.w, 1);
      const ql = Math.hypot(qx, qy, qz, qw) || 1;
      qx /= ql;
      qy /= ql;
      qz /= ql;
      qw /= ql;
      return [
        finUsd(o.position?.x, 0),
        finUsd(o.position?.y, 0),
        finUsd(o.position?.z, 0),
        qx,
        qy,
        qz,
        qw,
        finUsd(o.scale?.x, 1),
        finUsd(o.scale?.y, 1),
        finUsd(o.scale?.z, 1),
      ];
    });
    const savedVis = nodeObjects.map((o) => o.visible !== false);
    const savedWeights: Array<number[] | null> = nodeObjects.map((o, i) => {
      const nc = nodeMorphCounts[i] ?? 0;
      if (nc <= 0) return null;
      const inf = (o as any).morphTargetInfluences;
      return Array.from({length: nc}, (_, k) =>
        Array.isArray(inf) ? finUsd(inf[k], 0) : 0,
      );
    });
    const readMatSnap = (m: any): number[] | null => {
      if (!m || typeof m !== 'object') return null;
      const c = m.color;
      const em = m.emissive;
      const mapOff = m.map?.offset;
      const isBasic = m.type === 'MeshBasicMaterial';
      return [
        finUsd(c?.r, 1),
        finUsd(c?.g, 1),
        finUsd(c?.b, 1),
        clampUsd(m.opacity, 0, 1, 1),
        isBasic ? 1 : clampUsd(m.roughness, 0, 1, 0.5),
        isBasic ? 0 : clampUsd(m.metalness, 0, 1, 0),
        finUsd(em?.r, 0),
        finUsd(em?.g, 0),
        finUsd(em?.b, 0),
        Math.max(0, finUsd(m.emissiveIntensity, 1)),
        finUsd(mapOff?.x, 0),
        finUsd(mapOff?.y, 0),
        m.map && mapOff ? 1 : 0,
      ];
    };
    const savedMats = materialObjects.map(readMatSnap);
    // Static map repeat/rotation/center: animated UV offsets are folded with
    // them; animating them is not baked (reported as TL114).
    const savedUvXf = materialObjects.map((mm: any) => {
      const f = mm?.map ? textureTransformOf(mm.map) : null;
      return [f?.offset?.[0] ?? 0, f?.offset?.[1] ?? 0, f?.rotation ?? 0, f?.scale?.[0] ?? 1, f?.scale?.[1] ?? 1];
    });
    const uvXfAnimated = new Set<number>();
    const savedLights = khrLightObjects.map((l) => [
      Math.max(0, finUsd(l?.intensity, 1)),
      clampUsd(l?.color?.r, 0, 1, 1),
      clampUsd(l?.color?.g, 0, 1, 1),
      clampUsd(l?.color?.b, 0, 1, 1),
      // ANIM-9: exported-intensity factor at rest (RectAreaLight: w * h).
      rectAreaSpotFactor(l),
    ]);

    // Phase C8a: Track fixed-topology meshes for procedural vertex deformation baking
    const MAX_DELTAS_PER_MESH = 65_536;
    const maxSceneDeltas =
      securityLimits.maxBakedMorphDeltasPerScene > 0
        ? securityLimits.maxBakedMorphDeltasPerScene
        : 131_072;
    const MAX_VERTEX_CAPTURE_SLOTS = 32;
    const maxTotalCaptureFloats = Math.min(maxSceneDeltas * 6, 1_500_000);
    let totalCaptureFloatsUsed = 0;
    const captureStepSet = new Set<number>();
    const captureStepList: number[] = [];
    if (numSteps <= MAX_VERTEX_CAPTURE_SLOTS) {
      for (let s = 0; s < numSteps; s++) {
        captureStepSet.add(s);
        captureStepList.push(s);
      }
    } else {
      for (let slot = 0; slot < MAX_VERTEX_CAPTURE_SLOTS; slot++) {
        const s =
          slot === MAX_VERTEX_CAPTURE_SLOTS - 1
            ? numSteps - 1
            : Math.round((slot / (MAX_VERTEX_CAPTURE_SLOTS - 1)) * (numSteps - 1));
        if (!captureStepSet.has(s)) {
          captureStepSet.add(s);
          captureStepList.push(s);
        }
      }
    }
    const captureSlotOf = new Map<number, number>();
    for (let k = 0; k < captureStepList.length; k++) captureSlotOf.set(captureStepList[k]!, k);
    // Streaming capture decimation: when the capture budget runs out, every
    // deforming mesh drops every other captured slot (stride doubling) so the
    // remaining poses still cover the full timeline instead of truncating it.
    let captureStride = 1;
    const MAX_PROBE_TRACK_FLOATS = 2_000_000;
    let probeTrackFloatsUsed = 0;
    interface DeformTrackEntry {
      // tslint:disable-next-line:no-any Dynamic BufferGeometry / attributes
      readonly geo: any;
      readonly name: string;
      readonly nodeIndices: number[];
      readonly meshIndices: number[];
      readonly vertexCount: number;
      // tslint:disable-next-line:no-any Original BufferAttribute refs for lossless restoration
      readonly initPosAttr: any;
      // tslint:disable-next-line:no-any Original normal BufferAttribute ref
      readonly initNormAttr: any;
      // tslint:disable-next-line:no-any Original index BufferAttribute ref
      readonly initIndexAttr: any;
      readonly initDrawStart: number;
      readonly initDrawCount: number;
      // tslint:disable-next-line:no-any Native TypedArray.slice() snapshot (zero JS loop iterations)
      readonly rawPos0: any;
      pos0: Float32Array | null;
      // tslint:disable-next-line:no-any Native TypedArray.slice() snapshot
      readonly rawNorm0: any;
      norm0: Float32Array | null;
      readonly initPosVersion: number;
      readonly initNormVersion: number;
      readonly initIndexCount: number;
      readonly initIndexVersion: number;
      readonly hasBaseNormals: boolean;
      readonly probeIndices: number[];
      readonly probeVals0: number[];
      readonly normProbeVals0: number[] | null;
      deformed: boolean;
      normalsChanged: boolean;
      topologyChanged: boolean;
      budgetExhausted: boolean;
      /** Bake time (s) at which capture stopped for lack of budget, or -1. */
      truncatedAt: number;
      /** Per-step probe samples (numSteps x probeIndices) for accuracy checks. */
      probeTrack: Float32Array | null;
      readonly capturedPos: Map<number, Float32Array>;
      readonly capturedNorm: Map<number, Float32Array>;
    }
    const deformByGeo = new Map<unknown, DeformTrackEntry>();
    const deformEntries: DeformTrackEntry[] = [];
    const pushBakeDiag = (d: LoweringDiagnostic): void => {
      loweringDiags.push(d);
      lastConversionDiagnostics = loweringDiags;
      if (options?.diagnosticsOut) options.diagnosticsOut.push(d);
    };
    const copyBufNative = (arr: any, len: number): any => {
      if (typeof arr.slice === 'function') return arr.slice(0, len);
      const out = new Float32Array(len);
      for (let k = 0; k < len; k++) out[k] = Number(arr[k] ?? 0);
      return out;
    };
    const sanitizeCopyF32 = (arr: any, len: number): Float32Array => {
      const out =
        arr instanceof Float32Array && arr.length === len
          ? arr.slice()
          : arr instanceof Float32Array
            ? arr.slice(0, len)
            : new Float32Array(len);
      if (!(arr instanceof Float32Array)) {
        for (let k = 0; k < len; k++) {
          const v = Number(arr[k] ?? 0);
          out[k] = Number.isFinite(v) ? v : 0;
        }
      } else {
        for (let k = 0; k < len; k++) {
          if (!Number.isFinite(out[k]!)) out[k] = 0;
        }
      }
      return out;
    };
    const maxSingleMeshVerts = Math.min(
      MAX_DELTAS_PER_MESH,
      maxSceneDeltas,
      Math.max(0, securityLimits.maxVertices - totalVertices),
    );
    for (let i = 0; i < nodeObjects.length; i++) {
      const o = nodeObjects[i] as any;
      const meshIdx = nodes[i]?.mesh;
      const oType = String(o?.type ?? '');
      if (
        typeof meshIdx !== 'number' ||
        o?.isInstancedMesh ||
        o?.isPoints ||
        o?.isLine ||
        o?.isLineSegments ||
        o?.isLineLoop ||
        o?.isSprite ||
        oType === 'InstancedMesh' ||
        oType === 'Points' ||
        oType === 'Line' ||
        oType === 'LineSegments' ||
        oType === 'LineLoop' ||
        (nodeMorphCounts[i] ?? 0) > 0
      ) {
        continue;
      }
      const gltfMesh = meshes[meshIdx];
      if (!gltfMesh || !Array.isArray(gltfMesh.primitives) || gltfMesh.primitives.length === 0) {
        continue;
      }
      if (gltfMesh.primitives.some((p: any) => Array.isArray(p?.targets) && p.targets.length > 0)) {
        continue;
      }
      const geo = o.geometry;
      const posAttr = geo?.attributes?.position;
      if (
        !geo ||
        !posAttr ||
        posAttr.isInterleavedBufferAttribute ||
        (posAttr.itemSize !== undefined && posAttr.itemSize !== 3) ||
        !posAttr.array ||
        typeof posAttr.count !== 'number'
      ) {
        continue;
      }
      const vCount = Math.floor(posAttr.count);
      if (
        vCount <= 0 ||
        vCount > maxSingleMeshVerts ||
        posAttr.array.length < vCount * 3
      ) {
        continue;
      }
      if (
        !gltfMesh.primitives.every(
          (p: any) =>
            typeof p?.attributes?.POSITION === 'number' &&
            accessors[p.attributes.POSITION]?.count === vCount,
        )
      ) {
        continue;
      }
      const existing = deformByGeo.get(geo);
      if (existing) {
        existing.nodeIndices.push(i);
        if (!existing.meshIndices.includes(meshIdx)) existing.meshIndices.push(meshIdx);
        continue;
      }
      const len3 = vCount * 3;
      const rawPos0 = copyBufNative(posAttr.array, len3);
      const normAttr = geo.attributes?.normal;
      const validNormAttr =
        normAttr &&
        !normAttr.isInterleavedBufferAttribute &&
        (normAttr.itemSize === undefined || normAttr.itemSize === 3) &&
        normAttr.array &&
        normAttr.array.length >= len3;
      const rawNorm0 = validNormAttr ? copyBufNative(normAttr.array, len3) : null;
      const probeCount = Math.min(64, len3);
      const probeIndices: number[] = [];
      const probeVals0: number[] = [];
      const normProbeVals0: number[] | null = validNormAttr ? [] : null;
      for (let p = 0; p < probeCount; p++) {
        const idx =
          probeCount === 1 ? 0 : Math.floor((p / (probeCount - 1)) * (len3 - 1));
        probeIndices.push(idx);
        const pv = Number(posAttr.array[idx] ?? 0);
        probeVals0.push(Number.isFinite(pv) ? pv : 0);
        if (normProbeVals0) {
          const nv = Number(normAttr.array[idx] ?? 0);
          normProbeVals0.push(Number.isFinite(nv) ? nv : 0);
        }
      }
      const hasBaseNormals =
        Boolean(validNormAttr) &&
        gltfMesh.primitives.every(
          (p: any) =>
            typeof p?.attributes?.NORMAL === 'number' &&
            accessors[p.attributes.NORMAL]?.count === vCount,
        );
      const entry: DeformTrackEntry = {
        geo,
        name: o.name || gltfMesh.name || `Mesh_${meshIdx}`,
        nodeIndices: [i],
        meshIndices: [meshIdx],
        vertexCount: vCount,
        initPosAttr: posAttr,
        initNormAttr: normAttr ?? null,
        initIndexAttr: geo.index ?? null,
        initDrawStart: Number(geo.drawRange?.start ?? 0),
        initDrawCount: Number(geo.drawRange?.count ?? Infinity),
        rawPos0,
        pos0: null,
        rawNorm0,
        norm0: null,
        initPosVersion: Number(posAttr.version ?? 0),
        initNormVersion: Number(normAttr?.version ?? 0),
        initIndexCount: geo.index ? Number(geo.index.count ?? geo.index.array?.length ?? -1) : -1,
        initIndexVersion: Number(geo.index?.version ?? 0),
        hasBaseNormals,
        probeIndices,
        probeVals0,
        normProbeVals0,
        deformed: false,
        normalsChanged: false,
        topologyChanged: false,
        budgetExhausted: false,
        truncatedAt: -1,
        probeTrack: null,
        capturedPos: new Map(),
        capturedNorm: new Map(),
      };
      deformByGeo.set(geo, entry);
      deformEntries.push(entry);
    }

    // Lazily allocate per-node/material/light tracks only when values diverge from rest pose.
    const posTracks: Array<Float32Array | null> = new Array(nodeObjects.length).fill(null);
    const rotTracks: Array<Float32Array | null> = new Array(nodeObjects.length).fill(null);
    const sclTracks: Array<Float32Array | null> = new Array(nodeObjects.length).fill(null);
    const visTracks: Array<Float32Array | null> = new Array(nodeObjects.length).fill(null);
    const weightTracks: Array<Float32Array | null> = new Array(nodeObjects.length).fill(null);
    const matColorTracks: Array<Float32Array | null> = new Array(materialObjects.length).fill(null);
    const matRoughTracks: Array<Float32Array | null> = new Array(materialObjects.length).fill(null);
    const matMetalTracks: Array<Float32Array | null> = new Array(materialObjects.length).fill(null);
    const matEmissiveTracks: Array<Float32Array | null> = new Array(materialObjects.length).fill(null);
    const matEmissiveStrTracks: Array<Float32Array | null> = new Array(materialObjects.length).fill(null);
    const matUvOffTracks: Array<Float32Array | null> = new Array(materialObjects.length).fill(null);
    const lightIntTracks: Array<Float32Array | null> = new Array(khrLightObjects.length).fill(null);
    const lightColTracks: Array<Float32Array | null> = new Array(khrLightObjects.length).fill(null);
    const gObj = globalThis as Record<string, unknown>;
    const explicitTakesDt =
      options?.animateTakesDt ??
      (typeof sceneUd.animateTakesDt === 'boolean'
        ? sceneUd.animateTakesDt
        : undefined);
    const takesDt = resolvedAnim.isMs
      ? false
      : explicitTakesDt !== undefined
        ? Boolean(explicitTakesDt)
        : (resolvedAnim.isGlobalAnimate &&
            Boolean(gObj['__three_live_animate_takes_dt__'])) ||
          detectAnimateTakesDt(
            animateFn,
            resolvedAnim.isGlobalAnimate ? getCapturedAnimateSource() : null,
          );
    // SHADE-R-2: GLSL uniforms written by animate() each frame. extras.tsl
    // captured their static values, so sample them alongside the bake.
    interface ShaderUniformProbe {
      readonly mi: number;
      readonly name: string;
      // tslint:disable-next-line:no-any THREE uniform holder
      readonly holder: any;
      readonly initial: unknown;
      readonly initialFlat: number[];
      readonly samples: Array<number[] | null>;
    }
    const flattenUniform = (v: unknown): number[] | null => {
      if (typeof v === 'number') return [v];
      if (typeof v === 'boolean') return [v ? 1 : 0];
      if (Array.isArray(v) && v.length <= 16) {
        return v.every((x) => typeof x === 'number') ? (v as number[]).slice() : null;
      }
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (Array.isArray(o.elements) && o.elements.length <= 16) {
          return (o.elements as unknown[]).map((x) => Number(x));
        }
        const keys = typeof o.r === 'number' ? ['r', 'g', 'b'] : ['x', 'y', 'z', 'w'];
        const out: number[] = [];
        for (const k of keys) if (typeof o[k] === 'number') out.push(o[k] as number);
        return out.length > 0 ? out : null;
      }
      return null;
    };
    const cloneUniform = (v: unknown): unknown =>
      v && typeof v === 'object' && typeof (v as {clone?: unknown}).clone === 'function'
        ? (v as {clone: () => unknown}).clone()
        : Array.isArray(v)
          ? v.slice()
          : v;
    const uniformProbes: ShaderUniformProbe[] = [];
    for (let mi = 0; mi < materialObjects.length && uniformProbes.length < 256; mi++) {
      const mo = materialObjects[mi] as any;
      const mdef = materials[mi] as any;
      if (!mo || !mdef?.extras?.tsl) continue;
      if (!(mo.isShaderMaterial || mo.isRawShaderMaterial)) continue;
      const us = mo.uniforms;
      if (!us || typeof us !== 'object') continue;
      const liveUniforms = new Set<string>([
        ...Object.keys(mdef.extras.tsl.uniforms ?? {}),
        ...(glslTimeUniformsByMat.get(mi) ?? []),
      ]);
      for (const name of Object.keys(us)) {
        if (!liveUniforms.has(name)) continue;
        const holder = us[name];
        if (!holder || typeof holder !== 'object' || !('value' in holder)) continue;
        const flat = flattenUniform(holder.value);
        if (!flat) continue;
        uniformProbes.push({
          mi,
          name,
          holder,
          initial: cloneUniform(holder.value),
          initialFlat: flat,
          samples: new Array(numSteps).fill(null),
        });
      }
    }
    const animateRanAt: boolean[] = new Array(numSteps).fill(false);
    const savedSimTime = getSimTimeMs();
    const savedInStep = isInStep();
    const skipStepZero = resolvedAnim.isRaf && wasProbedAtZero();
    bumpSimClockEpoch();
    setInStep(true);

    let animateFirstError: {message: string; t: number} | null = null;
    let animateErrorCount = 0;
    let animateFrozenAt = -1;
    try {
      let prevT = 0;
      let consecutiveErrors = 0;
      for (let step = 0; step < numSteps; step++) {
        const t = step === numSteps - 1 ? duration : (step / (numSteps - 1)) * duration;
        times[step] = t;
        const dt = step === 0 ? 0 : t - prevT;
        prevT = t;
        setSimTimeMs(t * 1000);
        if (consecutiveErrors < 3 && !(step === 0 && skipStepZero)) {
          try {
            const arg0 = resolvedAnim.isMs ? t * 1000 : takesDt ? dt : t;
            // rAF / setAnimationLoop pass only a timestamp (2nd arg is
            // undefined or an XRFrame), never a numeric delta (INTERACT-16).
            const arg1 = resolvedAnim.isMs ? undefined : takesDt ? t : dt;
            (animateFn as (a: number, b: number | undefined) => unknown)(arg0, arg1);
            consecutiveErrors = 0;
            animateRanAt[step] = true;
          } catch (e) {
            consecutiveErrors++;
            animateErrorCount++;
            if (animateFirstError === null) {
              animateFirstError = {
                message: e instanceof Error ? e.message : String(e),
                t,
              };
            }
            if (consecutiveErrors >= 3 && animateFrozenAt < 0) animateFrozenAt = t;
          }
        }
        for (const up of uniformProbes) {
          up.samples[step] = flattenUniform(up.holder.value);
        }
        for (let i = 0; i < nodeObjects.length; i++) {
          const o = nodeObjects[i];
          const s = saved[i];

          const px = finUsd(o.position?.x, 0);
          const py = finUsd(o.position?.y, 0);
          const pz = finUsd(o.position?.z, 0);
          let pt = posTracks[i];
          if (
            !pt &&
            (Math.abs(px - s[0]) > 1e-4 ||
              Math.abs(py - s[1]) > 1e-4 ||
              Math.abs(pz - s[2]) > 1e-4)
          ) {
            pt = new Float32Array(numSteps * 3);
            for (let k = 0; k < step; k++) {
              pt[k * 3] = s[0];
              pt[k * 3 + 1] = s[1];
              pt[k * 3 + 2] = s[2];
            }
            posTracks[i] = pt;
          }
          if (pt) {
            pt[step * 3] = px;
            pt[step * 3 + 1] = py;
            pt[step * 3 + 2] = pz;
          }

          let qx = finUsd(o.quaternion?.x, 0),
            qy = finUsd(o.quaternion?.y, 0),
            qz = finUsd(o.quaternion?.z, 0),
            qw = finUsd(o.quaternion?.w, 1);
          let rt = rotTracks[i];
          if (
            rt ||
            Math.abs(qx - s[3]) > 1e-4 ||
            Math.abs(qy - s[4]) > 1e-4 ||
            Math.abs(qz - s[5]) > 1e-4 ||
            Math.abs(qw - s[6]) > 1e-4
          ) {
            const qLen = Math.hypot(qx, qy, qz, qw) || 1;
            qx /= qLen;
            qy /= qLen;
            qz /= qLen;
            qw /= qLen;
            if (
              !rt &&
              (Math.abs(qx - s[3]) > 1e-4 ||
                Math.abs(qy - s[4]) > 1e-4 ||
                Math.abs(qz - s[5]) > 1e-4 ||
                Math.abs(qw - s[6]) > 1e-4)
            ) {
              rt = new Float32Array(numSteps * 4);
              for (let k = 0; k < step; k++) {
                rt[k * 4] = s[3];
                rt[k * 4 + 1] = s[4];
                rt[k * 4 + 2] = s[5];
                rt[k * 4 + 3] = s[6];
              }
              rotTracks[i] = rt;
            }
            if (rt) {
              if (step > 0) {
                const b = (step - 1) * 4;
                if (rt[b] * qx + rt[b + 1] * qy + rt[b + 2] * qz + rt[b + 3] * qw < 0) {
                  qx = -qx;
                  qy = -qy;
                  qz = -qz;
                  qw = -qw;
                }
              }
              rt[step * 4] = qx;
              rt[step * 4 + 1] = qy;
              rt[step * 4 + 2] = qz;
              rt[step * 4 + 3] = qw;
            }
          }

          const sx = finUsd(o.scale?.x, 1);
          const sy = finUsd(o.scale?.y, 1);
          const sz = finUsd(o.scale?.z, 1);
          let st = sclTracks[i];
          if (
            !st &&
            (Math.abs(sx - s[7]) > 1e-4 ||
              Math.abs(sy - s[8]) > 1e-4 ||
              Math.abs(sz - s[9]) > 1e-4)
          ) {
            st = new Float32Array(numSteps * 3);
            for (let k = 0; k < step; k++) {
              st[k * 3] = s[7];
              st[k * 3 + 1] = s[8];
              st[k * 3 + 2] = s[9];
            }
            sclTracks[i] = st;
          }
          if (st) {
            st[step * 3] = sx;
            st[step * 3 + 1] = sy;
            st[step * 3 + 2] = sz;
          }

          const vis = o.visible !== false;
          let vt = visTracks[i];
          if (!vt && vis !== savedVis[i]) {
            vt = new Float32Array(numSteps);
            const restV = savedVis[i] ? 1 : 0;
            for (let k = 0; k < step; k++) vt[k] = restV;
            visTracks[i] = vt;
          }
          if (vt) vt[step] = vis ? 1 : 0;

          const sw = savedWeights[i];
          if (sw) {
            const inf = (o as any).morphTargetInfluences;
            const nc = sw.length;
            let wt = weightTracks[i];
            if (!wt && Array.isArray(inf)) {
              for (let w = 0; w < nc; w++) {
                if (Math.abs(finUsd(inf[w], 0) - sw[w]!) > 1e-4) {
                  wt = new Float32Array(numSteps * nc);
                  for (let k = 0; k < step; k++) {
                    for (let j = 0; j < nc; j++) wt[k * nc + j] = sw[j]!;
                  }
                  weightTracks[i] = wt;
                  break;
                }
              }
            }
            if (wt) {
              for (let w = 0; w < nc; w++) {
                wt[step * nc + w] = Array.isArray(inf) ? finUsd(inf[w], 0) : 0;
              }
            }
          }
        }

        for (let m = 0; m < materialObjects.length; m++) {
          const ms = savedMats[m];
          const mo = materialObjects[m] as any;
          if (!ms || !mo) continue;
          const r = finUsd(mo.color?.r, 1),
            g = finUsd(mo.color?.g, 1),
            b = finUsd(mo.color?.b, 1),
            // Opacity has no visible effect unless `transparent` (INTERACT-6 /
            // PARITY-6): hold the rest alpha so no alpha track / BLEND is baked.
            op = mo.transparent === true ? clampUsd(mo.opacity, 0, 1, 1) : ms[3]!;
          let ct = matColorTracks[m];
          if (
            !ct &&
            (Math.abs(r - ms[0]!) > 1e-3 ||
              Math.abs(g - ms[1]!) > 1e-3 ||
              Math.abs(b - ms[2]!) > 1e-3 ||
              Math.abs(op - ms[3]!) > 1e-3)
          ) {
            ct = new Float32Array(numSteps * 4);
            for (let k = 0; k < step; k++) {
              ct[k * 4] = ms[0]!;
              ct[k * 4 + 1] = ms[1]!;
              ct[k * 4 + 2] = ms[2]!;
              ct[k * 4 + 3] = ms[3]!;
            }
            matColorTracks[m] = ct;
          }
          if (ct) {
            ct[step * 4] = r;
            ct[step * 4 + 1] = g;
            ct[step * 4 + 2] = b;
            ct[step * 4 + 3] = op;
          }

          if (mo.type !== 'MeshBasicMaterial') {
            const rgh = clampUsd(mo.roughness, 0, 1, 0.5);
            let rgt = matRoughTracks[m];
            if (!rgt && Math.abs(rgh - ms[4]!) > 1e-3) {
              rgt = new Float32Array(numSteps);
              for (let k = 0; k < step; k++) rgt[k] = ms[4]!;
              matRoughTracks[m] = rgt;
            }
            if (rgt) rgt[step] = rgh;

            const met = clampUsd(mo.metalness, 0, 1, 0);
            let mt = matMetalTracks[m];
            if (!mt && Math.abs(met - ms[5]!) > 1e-3) {
              mt = new Float32Array(numSteps);
              for (let k = 0; k < step; k++) mt[k] = ms[5]!;
              matMetalTracks[m] = mt;
            }
            if (mt) mt[step] = met;
          }

          const er = finUsd(mo.emissive?.r, 0),
            eg = finUsd(mo.emissive?.g, 0),
            eb = finUsd(mo.emissive?.b, 0);
          let et = matEmissiveTracks[m];
          if (
            !et &&
            (Math.abs(er - ms[6]!) > 1e-3 ||
              Math.abs(eg - ms[7]!) > 1e-3 ||
              Math.abs(eb - ms[8]!) > 1e-3)
          ) {
            et = new Float32Array(numSteps * 3);
            for (let k = 0; k < step; k++) {
              et[k * 3] = ms[6]!;
              et[k * 3 + 1] = ms[7]!;
              et[k * 3 + 2] = ms[8]!;
            }
            matEmissiveTracks[m] = et;
          }
          if (et) {
            et[step * 3] = er;
            et[step * 3 + 1] = eg;
            et[step * 3 + 2] = eb;
          }

          const emStr = Math.max(0, finUsd(mo.emissiveIntensity, 1));
          let est = matEmissiveStrTracks[m];
          if (!est && Math.abs(emStr - ms[9]!) > 1e-3) {
            est = new Float32Array(numSteps);
            for (let k = 0; k < step; k++) est[k] = ms[9]!;
            matEmissiveStrTracks[m] = est;
          }
          if (est) est[step] = emStr;

          if (ms[12] === 1 && mo.map?.offset) {
            // glTF KHR_texture_transform offset folds Three.js `center`,
            // `repeat`, and `rotation` (same lowering as the static path).
            const f = textureTransformOf(mo.map);
            const xf0 = savedUvXf[m]!;
            const fx = f?.offset?.[0] ?? 0;
            const fy = f?.offset?.[1] ?? 0;
            if (
              Math.abs((f?.rotation ?? 0) - xf0[2]!) > 1e-6 ||
              Math.abs((f?.scale?.[0] ?? 1) - xf0[3]!) > 1e-6 ||
              Math.abs((f?.scale?.[1] ?? 1) - xf0[4]!) > 1e-6
            ) {
              uvXfAnimated.add(m);
            }
            let uvt = matUvOffTracks[m];
            if (!uvt && (Math.abs(fx - xf0[0]!) > 1e-4 || Math.abs(fy - xf0[1]!) > 1e-4)) {
              uvt = new Float32Array(numSteps * 2);
              for (let k = 0; k < step; k++) {
                uvt[k * 2] = xf0[0]!;
                uvt[k * 2 + 1] = xf0[1]!;
              }
              matUvOffTracks[m] = uvt;
            }
            if (uvt) {
              uvt[step * 2] = fx;
              uvt[step * 2 + 1] = fy;
            }
          }
        }

        for (let l = 0; l < khrLightObjects.length; l++) {
          const lo = khrLightObjects[l];
          const ls = savedLights[l];
          if (!lo || !ls) continue;
          const li = Math.max(0, finUsd(lo.intensity, 1));
          const liFactor = rectAreaSpotFactor(lo);
          let lit = lightIntTracks[l];
          if (
            !lit &&
            (Math.abs(li - ls[0]!) > 1e-3 || Math.abs(liFactor - ls[4]!) > 1e-6 * ls[4]!)
          ) {
            lit = new Float32Array(numSteps);
            for (let k = 0; k < step; k++) lit[k] = ls[0]! * ls[4]!;
            lightIntTracks[l] = lit;
          }
          // ANIM-9: same conversion as the static KHR_lights_punctual intensity.
          if (lit) lit[step] = li * liFactor;

          const lr = clampUsd(lo.color?.r, 0, 1, 1),
            lg = clampUsd(lo.color?.g, 0, 1, 1),
            lb = clampUsd(lo.color?.b, 0, 1, 1);
          let lct = lightColTracks[l];
          if (
            !lct &&
            (Math.abs(lr - ls[1]!) > 1e-3 ||
              Math.abs(lg - ls[2]!) > 1e-3 ||
              Math.abs(lb - ls[3]!) > 1e-3)
          ) {
            lct = new Float32Array(numSteps * 3);
            for (let k = 0; k < step; k++) {
              lct[k * 3] = ls[1]!;
              lct[k * 3 + 1] = ls[2]!;
              lct[k * 3 + 2] = ls[3]!;
            }
            lightColTracks[l] = lct;
          }
          if (lct) {
            lct[step * 3] = lr;
            lct[step * 3 + 1] = lg;
            lct[step * 3 + 2] = lb;
          }
        }

        // Phase C8a: Detect and capture deforming fixed-topology vertex buffers
        if (deformEntries.length > 0) {
          const isCaptureStep = captureStepSet.has(step);
          for (let di = 0; di < deformEntries.length; di++) {
            const de = deformEntries[di]!;
            if (de.topologyChanged) continue;
            const freeCaptures = (): void => {
              for (const snap of de.capturedPos.values()) {
                if (snap !== de.pos0) totalCaptureFloatsUsed -= snap.length;
              }
              for (const snap of de.capturedNorm.values()) {
                if (snap !== de.norm0) totalCaptureFloatsUsed -= snap.length;
              }
              de.capturedPos.clear();
              de.capturedNorm.clear();
            };
            if (de.nodeIndices.some((ni) => (nodeObjects[ni] as any)?.geometry !== de.geo)) {
              // `mesh.geometry = otherGeometry` per frame cannot be observed by
              // buffer probing; flag it instead of exporting a static mesh.
              de.topologyChanged = true;
              freeCaptures();
              pushBakeDiag({
                code: 'TL114',
                severity: 'warning',
                symbol: 'Mesh.geometry',
                nodeName: de.name,
                message: `Mesh '${de.name}': mesh.geometry replaced during animate() is not baked.`,
              });
              continue;
            }
            const curPos = de.geo.attributes?.position;
            const curIdxCount = de.geo.index
              ? Number(de.geo.index.count ?? de.geo.index.array?.length ?? -1)
              : -1;
            const curIdxVer = Number(de.geo.index?.version ?? 0);
            const curDrawStart = Number(de.geo.drawRange?.start ?? 0);
            const curDrawCount = Number(de.geo.drawRange?.count ?? Infinity);
            if (
              !curPos ||
              curPos.isInterleavedBufferAttribute ||
              !curPos.array ||
              Math.floor(Number(curPos.count ?? 0)) !== de.vertexCount ||
              curPos.array.length < de.vertexCount * 3 ||
              curIdxCount !== de.initIndexCount ||
              curIdxVer !== de.initIndexVersion ||
              de.geo.index !== de.initIndexAttr ||
              curDrawStart !== de.initDrawStart ||
              curDrawCount !== de.initDrawCount
            ) {
              de.topologyChanged = true;
              freeCaptures();
              pushBakeDiag({
                code: 'TL114',
                severity: 'warning',
                symbol: 'BufferGeometry.position',
                nodeName: de.name,
                message: `Mesh '${de.name}' changed vertex/index topology during animation; vertex-animation morph baking skipped.`,
                hint: 'Keep vertex count, index buffer, and drawRange constant during animate(t) to bake vertex deformations as glTF morph targets.',
              });
              continue;
            }
            const arr = curPos.array as ArrayLike<number>;
            if (!de.deformed) {
              let changed =
                curPos !== de.initPosAttr ||
                Number(curPos.version ?? 0) !== de.initPosVersion;
              if (!changed && isCaptureStep) {
                for (let pi = 0; pi < de.probeIndices.length; pi++) {
                  const idx = de.probeIndices[pi]!;
                  const v = Number(arr[idx] ?? 0);
                  if (Math.abs((Number.isFinite(v) ? v : 0) - de.probeVals0[pi]!) > 1e-5) {
                    changed = true;
                    break;
                  }
                }
              }
              if (changed) {
                de.deformed = true;
                const len3 = de.vertexCount * 3;
                de.pos0 = sanitizeCopyF32(de.rawPos0, len3);
                if (de.rawNorm0) de.norm0 = sanitizeCopyF32(de.rawNorm0, len3);
                for (const prevStep of captureStepList) {
                  if (prevStep >= step) break;
                  if ((captureSlotOf.get(prevStep)! % captureStride) !== 0) continue;
                  de.capturedPos.set(prevStep, de.pos0);
                  if (de.norm0) de.capturedNorm.set(prevStep, de.norm0);
                }
              }
            }
            if (de.deformed) {
              // Dense per-step probe samples let the exporter measure the
              // reconstruction error between captured poses (temporal aliasing).
              const nP = de.probeIndices.length;
              if (
                !de.probeTrack &&
                probeTrackFloatsUsed + numSteps * nP <= MAX_PROBE_TRACK_FLOATS
              ) {
                de.probeTrack = new Float32Array(numSteps * nP);
                probeTrackFloatsUsed += numSteps * nP;
                for (let k = 0; k < step; k++) {
                  for (let pi = 0; pi < nP; pi++) de.probeTrack[k * nP + pi] = de.probeVals0[pi]!;
                }
              }
              if (de.probeTrack) {
                for (let pi = 0; pi < nP; pi++) {
                  const v = Number(arr[de.probeIndices[pi]!] ?? 0);
                  de.probeTrack[step * nP + pi] = Number.isFinite(v) ? v : 0;
                }
              }
            }
            const slot = isCaptureStep ? captureSlotOf.get(step)! : -1;
            const isLastSlot = slot === captureStepList.length - 1;
            if (
              de.deformed &&
              isCaptureStep &&
              !de.budgetExhausted &&
              (slot % captureStride === 0 || isLastSlot)
            ) {
              const len3 = de.vertexCount * 3;
              const curNorm = de.geo.attributes?.normal;
              const normOk = Boolean(
                de.norm0 &&
                  curNorm &&
                  !curNorm.isInterleavedBufferAttribute &&
                  curNorm.array &&
                  curNorm.array.length >= len3,
              );
              if (normOk && !de.normalsChanged) {
                const nArr = curNorm.array as ArrayLike<number>;
                if (
                  curNorm !== de.initNormAttr ||
                  Number(curNorm.version ?? 0) !== de.initNormVersion
                ) {
                  de.normalsChanged = true;
                } else if (de.normProbeVals0) {
                  for (let pi = 0; pi < de.probeIndices.length; pi++) {
                    const idx = de.probeIndices[pi]!;
                    const v = Number(nArr[idx] ?? 0);
                    if (Math.abs((Number.isFinite(v) ? v : 0) - de.normProbeVals0[pi]!) > 1e-4) {
                      de.normalsChanged = true;
                      break;
                    }
                  }
                }
              }
              const captureNorm = normOk && de.normalsChanged;
              const need = captureNorm ? len3 * 2 : len3;
              // Thin every deforming mesh's captures (stride doubling) until
              // this pose fits, so poses keep covering the whole timeline.
              let guard = 0;
              while (
                totalCaptureFloatsUsed + need > maxTotalCaptureFloats &&
                captureStride < captureStepList.length &&
                guard++ < 16
              ) {
                captureStride *= 2;
                for (const other of deformEntries) {
                  for (const [cs, snap] of [...other.capturedPos]) {
                    const csSlot = captureSlotOf.get(cs)!;
                    if (csSlot % captureStride === 0 || csSlot === captureStepList.length - 1) continue;
                    other.capturedPos.delete(cs);
                    if (snap !== other.pos0) totalCaptureFloatsUsed -= snap.length;
                    const nSnap = other.capturedNorm.get(cs);
                    if (nSnap) {
                      other.capturedNorm.delete(cs);
                      if (nSnap !== other.norm0) totalCaptureFloatsUsed -= nSnap.length;
                    }
                  }
                }
              }
              if (totalCaptureFloatsUsed + need > maxTotalCaptureFloats) {
                de.budgetExhausted = true;
                de.truncatedAt = times[step]!;
                continue;
              }
              if (slot % captureStride !== 0 && !isLastSlot) continue;
              de.capturedPos.set(step, sanitizeCopyF32(arr, len3));
              totalCaptureFloatsUsed += len3;
              if (captureNorm) {
                de.capturedNorm.set(step, sanitizeCopyF32(curNorm.array, len3));
                totalCaptureFloatsUsed += len3;
              }
            }
          }
        }
      }
    } finally {
      setSimTimeMs(savedSimTime);
      setInStep(savedInStep);
      setProbedAtZero(false);
      // SHADE-R-2: restore sampled uniforms and report the animated ones.
      for (const up of uniformProbes) {
        const cur = up.holder.value;
        if (
          cur &&
          typeof cur === 'object' &&
          typeof cur.copy === 'function' &&
          up.initial &&
          typeof up.initial === 'object'
        ) {
          cur.copy(up.initial);
        } else if (Array.isArray(cur) && Array.isArray(up.initial)) {
          cur.length = 0;
          cur.push(...up.initial);
        } else {
          up.holder.value = up.initial;
        }
      }
      reportAnimatedShaderUniforms(
        uniformProbes,
        times,
        animateRanAt,
        materialObjects,
        materials,
        glslTimeUniformsByMat,
        pushBakeDiag,
      );
      // Restore all snapshotted node, morph, material, light, and vertex-buffer state
      for (let di = 0; di < deformEntries.length; di++) {
        const de = deformEntries[di]!;
        for (const ni of de.nodeIndices) {
          const no = nodeObjects[ni] as any;
          if (no && no.geometry !== de.geo) no.geometry = de.geo;
        }
      }
      for (let di = 0; di < deformEntries.length; di++) {
        const de = deformEntries[di]!;
        let restoredAny = false;
        if (de.geo.attributes?.position !== de.initPosAttr) {
          de.geo.setAttribute?.('position', de.initPosAttr);
          restoredAny = true;
        }
        if (de.geo.index !== de.initIndexAttr) {
          de.geo.setIndex?.(de.initIndexAttr);
          restoredAny = true;
        }
        if (
          de.geo.drawRange &&
          (de.geo.drawRange.start !== de.initDrawStart ||
            de.geo.drawRange.count !== de.initDrawCount)
        ) {
          de.geo.setDrawRange?.(de.initDrawStart, de.initDrawCount);
          restoredAny = true;
        }
        const posArr = de.initPosAttr?.array;
        if (
          posArr &&
          posArr.length >= de.rawPos0.length &&
          (de.deformed ||
            de.topologyChanged ||
            Number(de.initPosAttr.version ?? 0) !== de.initPosVersion)
        ) {
          if (typeof posArr.set === 'function') {
            posArr.set(de.rawPos0);
          } else {
            for (let k = 0; k < de.rawPos0.length; k++) posArr[k] = de.rawPos0[k];
          }
          if (typeof de.initPosAttr.version === 'number') {
            de.initPosAttr.version = de.initPosVersion;
          }
          restoredAny = true;
        }
        if (de.initNormAttr) {
          if (de.geo.attributes?.normal !== de.initNormAttr) {
            de.geo.setAttribute?.('normal', de.initNormAttr);
            restoredAny = true;
          }
          const nArr = de.initNormAttr.array;
          if (
            de.rawNorm0 &&
            nArr &&
            nArr.length >= de.rawNorm0.length &&
            (de.normalsChanged ||
              de.deformed ||
              de.topologyChanged ||
              Number(de.initNormAttr.version ?? 0) !== de.initNormVersion)
          ) {
            if (typeof nArr.set === 'function') {
              nArr.set(de.rawNorm0);
            } else {
              for (let k = 0; k < de.rawNorm0.length; k++) nArr[k] = de.rawNorm0[k];
            }
            if (typeof de.initNormAttr.version === 'number') {
              de.initNormAttr.version = de.initNormVersion;
            }
            restoredAny = true;
          }
        }
        if (restoredAny) {
          if (de.geo.boundingBox) de.geo.computeBoundingBox?.();
          if (de.geo.boundingSphere) de.geo.computeBoundingSphere?.();
        }
      }
      for (let i = 0; i < nodeObjects.length; i++) {
        const o = nodeObjects[i];
        const s = saved[i];
        o.position?.set(s[0], s[1], s[2]);
        o.quaternion?.set(s[3], s[4], s[5], s[6]);
        o.scale?.set(s[7], s[8], s[9]);
        o.visible = savedVis[i]!;
        const sw = savedWeights[i];
        const inf = (o as any).morphTargetInfluences;
        if (sw && Array.isArray(inf)) {
          for (let w = 0; w < sw.length; w++) inf[w] = sw[w]!;
        }
      }
      for (let m = 0; m < materialObjects.length; m++) {
        const ms = savedMats[m];
        const mo = materialObjects[m] as any;
        if (!ms || !mo) continue;
        mo.color?.setRGB?.(ms[0]!, ms[1]!, ms[2]!);
        if (typeof mo.opacity === 'number') mo.opacity = ms[3]!;
        if (mo.type !== 'MeshBasicMaterial') {
          if (typeof mo.roughness === 'number') mo.roughness = ms[4]!;
          if (typeof mo.metalness === 'number') mo.metalness = ms[5]!;
        }
        mo.emissive?.setRGB?.(ms[6]!, ms[7]!, ms[8]!);
        if (typeof mo.emissiveIntensity === 'number') mo.emissiveIntensity = ms[9]!;
        if (ms[12] === 1 && mo.map?.offset?.set) {
          mo.map.offset.set(ms[10]!, ms[11]!);
        }
      }
      for (let l = 0; l < khrLightObjects.length; l++) {
        const lo = khrLightObjects[l];
        const ls = savedLights[l];
        if (!lo || !ls) continue;
        if (typeof lo.intensity === 'number') lo.intensity = ls[0]!;
        lo.color?.setRGB?.(ls[1]!, ls[2]!, ls[3]!);
      }
      scene.updateMatrixWorld(true);
    }
    for (const m of uvXfAnimated) {
      pushBakeDiag({
        code: 'TL114',
        severity: 'warning',
        symbol: 'Texture.repeat',
        nodeName: String((materialObjects[m] as any)?.name || '') || undefined,
        message: `Material ${m}: animated map repeat/rotation is not baked (offset only).`,
      });
    }
    if (animateFirstError) {
      const fe = animateFirstError as {message: string; t: number};
      pushBakeDiag({
        code: 'TL114',
        severity: 'warning',
        symbol: 'animate',
        message: `animate() threw ${animateErrorCount}x (first at t=${fe.t.toFixed(2)}s: ${fe.message.slice(0, 120)})${animateFrozenAt >= 0 ? `; not called after t=${animateFrozenAt.toFixed(2)}s` : ''}; those frames hold the previous pose.`,
      });
    }

    const timeAccCache = new Map<string, number>();
    const addDecimatedTimeAccessor = (tArr: Float32Array): number => {
      if (tArr === times) {
        const fullKey = `__full_${tArr.length}`;
        let idx = timeAccCache.get(fullKey);
        if (idx === undefined) {
          idx = addAccessor(
            tArr,
            'SCALAR',
            0,
            5126,
            tArr.length,
            [tArr[0]!],
            [tArr[tArr.length - 1]!],
          );
          timeAccCache.set(fullKey, idx);
        }
        return idx;
      }
      if (tArr.length <= 4) {
        const key = Array.from(tArr, (v) => v.toFixed(5)).join(',');
        let idx = timeAccCache.get(key);
        if (idx === undefined) {
          idx = addAccessor(
            tArr,
            'SCALAR',
            0,
            5126,
            tArr.length,
            [tArr[0]!],
            [tArr[tArr.length - 1]!],
          );
          timeAccCache.set(key, idx);
        }
        return idx;
      }
      return addAccessor(
        tArr,
        'SCALAR',
        0,
        5126,
        tArr.length,
        [tArr[0]!],
        [tArr[tArr.length - 1]!],
      );
    };

    const samplers: any[] = [];
    const channels: any[] = [];

    const pushPointerTrack = (
      arr: Float32Array | null,
      comps: number,
      type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4',
      pointer: string,
      eps: number,
      isStep = false,
    ) => {
      if (!arr) return;
      const dec = decimateTrack(times, arr, comps, false, eps, isStep);
      const outCount = dec.times.length;
      const sampIdx =
        samplers.push({
          input: addDecimatedTimeAccessor(dec.times),
          interpolation: isStep ? 'STEP' : 'LINEAR',
          output: addAccessor(dec.values, type, 0, 5126, outCount),
        }) - 1;
      channels.push({
        sampler: sampIdx,
        target: {
          path: 'pointer',
          extensions: {KHR_animation_pointer: {pointer}},
        },
      });
      nodeExtensionsUsed.add('KHR_animation_pointer');
    };

    for (let i = 0; i < nodeObjects.length; i++) {
      // Portable visibility fallback: zero out baked scale on invisible frames
      let sclStepOnly = false;
      // LINEAR scale track with visibility edges densified into instant jumps.
      let sclEdgeTrack: {times: Float32Array; values: Float32Array} | null = null;
      const vt = visTracks[i];
      if (vt) {
        nodeExtensionsUsed.add('KHR_node_visibility');
        if (nodes[i]) {
          nodes[i].extensions = {
            ...(nodes[i].extensions || {}),
            KHR_node_visibility: {visible: Boolean(savedVis[i])},
          };
        }
        pushPointerTrack(
          vt,
          1,
          'SCALAR',
          `/nodes/${i}/extensions/KHR_node_visibility/visible`,
          1e-4,
          true,
        );
        if (visibilityScaleFallback) {
          let st = sclTracks[i];
          if (!st) {
            st = new Float32Array(numSteps * 3);
            const s = saved[i];
            for (let k = 0; k < numSteps; k++) {
              st[k * 3] = s[7];
              st[k * 3 + 1] = s[8];
              st[k * 3 + 2] = s[9];
            }
            sclTracks[i] = st;
            sclStepOnly = true;
          }
          if (!sclStepOnly) {
            // The node's scale is also animated (LINEAR): insert a key just
            // before each visibility edge so the scale pops to/from 0 at the
            // same instant the STEP visibility track toggles, instead of
            // shrinking/growing over a whole bake step.
            const tOut: number[] = [];
            const vOut: number[] = [];
            const val = (k: number, visible: boolean, c: number): number =>
              visible ? st![k * 3 + c]! : 0;
            for (let k = 0; k < numSteps; k++) {
              const vis = vt[k]! >= 0.5;
              if (k > 0) {
                const prevVis = vt[k - 1]! >= 0.5;
                if (prevVis !== vis) {
                  const eps = Math.min(1e-4, (times[k]! - times[k - 1]!) * 0.01);
                  tOut.push(times[k]! - eps);
                  for (let c = 0; c < 3; c++) vOut.push(val(k, prevVis, c));
                }
              }
              tOut.push(times[k]!);
              for (let c = 0; c < 3; c++) vOut.push(val(k, vis, c));
            }
            sclEdgeTrack = {times: new Float32Array(tOut), values: new Float32Array(vOut)};
          }
          for (let k = 0; k < numSteps; k++) {
            if (vt[k]! < 0.5) {
              st[k * 3] = 0;
              st[k * 3 + 1] = 0;
              st[k * 3 + 2] = 0;
            }
          }
        }
      }

      const pushNodeTrack = (
        arr: Float32Array | null,
        comps: number,
        type: 'VEC3' | 'VEC4',
        path: string,
        isQuat: boolean,
        isStep = false,
        customTimes?: Float32Array,
      ) => {
        if (!arr) return;
        const dec = decimateTrack(customTimes ?? times, arr, comps, isQuat, 1e-4, isStep);
        bakedChannelKeys.add(`${i}:${path}`);
        channels.push({
          sampler:
            samplers.push({
              input: addDecimatedTimeAccessor(dec.times),
              interpolation: isStep ? 'STEP' : 'LINEAR',
              output: addAccessor(dec.values, type, 0, 5126, dec.times.length),
            }) - 1,
          target: {node: i, path},
        });
      };
      pushNodeTrack(posTracks[i], 3, 'VEC3', 'translation', false);
      pushNodeTrack(rotTracks[i], 4, 'VEC4', 'rotation', true);
      if (sclEdgeTrack) {
        pushNodeTrack(sclEdgeTrack.values, 3, 'VEC3', 'scale', false, false, sclEdgeTrack.times);
      } else {
        pushNodeTrack(sclTracks[i], 3, 'VEC3', 'scale', false, sclStepOnly);
      }

      const wt = weightTracks[i];
      const nc = nodeMorphCounts[i] ?? 0;
      if (wt && nc > 0) {
        const dec = decimateTrack(times, wt, nc, false, 1e-4, false);
        bakedChannelKeys.add(`${i}:weights`);
        channels.push({
          sampler:
            samplers.push({
              input: addDecimatedTimeAccessor(dec.times),
              interpolation: 'LINEAR',
              output: addAccessor(
                dec.values,
                'SCALAR',
                0,
                5126,
                dec.times.length * nc,
              ),
            }) - 1,
          target: {node: i, path: 'weights'},
        });
      }
    }

    // Phase C8a: Emit standard core glTF 2.0 morph targets + hat-weighted `weights` animation for deforming meshes
    if (deformEntries.length > 0) {
      let sceneBakedDeltas = 0;
      const rmsDiff = (a: Float32Array, b: Float32Array): number => {
        let sumSq = 0;
        const n = Math.min(a.length, b.length);
        for (let k = 0; k < n; k++) {
          const d = a[k]! - b[k]!;
          sumSq += d * d;
        }
        return n > 0 ? Math.sqrt(sumSq / n) : 0;
      };
      interface PoseAnchor {
        readonly t: number;
        readonly snap: Float32Array;
      }
      // Piecewise-linear reconstruction of the hat-weighted morph track:
      // holds the first/last anchor outside their range.
      const bracket = (
        anchors: readonly PoseAnchor[],
        t: number,
      ): [PoseAnchor, PoseAnchor, number] => {
        const n = anchors.length;
        if (t <= anchors[0]!.t) return [anchors[0]!, anchors[0]!, 0];
        if (t >= anchors[n - 1]!.t) return [anchors[n - 1]!, anchors[n - 1]!, 0];
        let lo = 0;
        let hi = n - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (anchors[mid]!.t <= t) lo = mid;
          else hi = mid;
        }
        const a = anchors[lo]!;
        const b = anchors[hi]!;
        const span = b.t - a.t;
        return [a, b, span > 1e-9 ? (t - a.t) / span : 0];
      };
      const reconErr = (
        anchors: readonly PoseAnchor[],
        t: number,
        truth: Float32Array,
      ): number => {
        const [a, b, al] = bracket(anchors, t);
        let e = 0;
        const sa = a.snap;
        const sb = b.snap;
        const n = Math.min(truth.length, sa.length, sb.length);
        for (let k = 0; k < n; k++) {
          const d = Math.abs(sa[k]! + (sb[k]! - sa[k]!) * al - truth[k]!);
          if (d > e) e = d;
        }
        return e;
      };

      for (let di = 0; di < deformEntries.length; di++) {
        const de = deformEntries[di]!;
        if (!de.deformed || de.topologyChanged || !de.pos0 || de.capturedPos.size === 0) continue;
        const basePos0 = de.pos0;
        // Verify genuine non-zero vertex deformation
        let maxRms = 0;
        for (const snap of de.capturedPos.values()) {
          const r = rmsDiff(snap, basePos0);
          if (r > maxRms) maxRms = r;
        }
        if (maxRms < 1e-4) continue;

        const stepsSorted = captureStepList.filter((s) => de.capturedPos.has(s));
        if (stepsSorted.length < 2) continue;
        const firstStep = stepsSorted[0]!;
        const lastStep = stepsSorted[stepsSorted.length - 1]!;
        const pFirst = de.capturedPos.get(firstStep)!;
        const pLast = de.capturedPos.get(lastStep)!;
        const startsAtRest = rmsDiff(pFirst, basePos0) < 1e-4;
        const endsAtRest = rmsDiff(pLast, basePos0) < 1e-4;
        const cyclicFromStart = !startsAtRest && rmsDiff(pLast, pFirst) < 1e-4;

        let candidateSteps: number[];
        let includeFirst = false;
        let includeLast = false;
        if (startsAtRest && endsAtRest) {
          candidateSteps = stepsSorted.slice(1, -1);
          if (candidateSteps.length === 0) continue;
        } else if (startsAtRest && !endsAtRest) {
          candidateSteps = stepsSorted.slice(1);
          includeLast = true;
        } else if (cyclicFromStart) {
          candidateSteps = stepsSorted.slice(0, -1);
          includeFirst = true;
        } else {
          candidateSteps = stepsSorted.slice();
          includeFirst = true;
          includeLast = true;
        }

        const desiredK = Math.min(MAX_MORPH_TARGETS_PER_MESH, candidateSteps.length);
        const maxKMesh = Math.min(
          MAX_MORPH_TARGETS_PER_MESH,
          Math.floor(MAX_DELTAS_PER_MESH / de.vertexCount),
        );
        const maxKScene = Math.min(
          Math.floor(Math.max(0, maxSceneDeltas - sceneBakedDeltas) / de.vertexCount),
          Math.floor(
            Math.max(0, securityLimits.maxVertices - totalVertices) / de.vertexCount,
          ),
        );
        const allowedK = Math.min(desiredK, maxKMesh, maxKScene);
        if (allowedK <= 0) {
          pushBakeDiag({
            code: 'TL114',
            severity: 'warning',
            symbol: 'BufferGeometry.position',
            nodeName: de.name,
            message: `Deforming mesh '${de.name}' (${de.vertexCount} vertices) exceeds baked morph target delta budget (${MAX_DELTAS_PER_MESH}/mesh, ${maxSceneDeltas}/scene, ${securityLimits.maxVertices} maxVertices); vertex animation baking skipped.`,
            hint: 'Reduce mesh subdivision count or use skeletal/transform animation.',
          });
          continue;
        }
        if (allowedK < desiredK) {
          pushBakeDiag({
            code: 'TL114',
            severity: 'warning',
            symbol: 'BufferGeometry.position',
            nodeName: de.name,
            message: `Deforming mesh '${de.name}' (${de.vertexCount} vertices) reduced from ${desiredK} to ${allowedK} baked morph poses to stay within vertex delta budget.`,
            hint: 'Reduce mesh vertex count for smoother baked morph pose density.',
          });
        }

        // Error-driven pose selection (greedy RDP in pose space): repeatedly
        // add the captured frame the current hat-weighted reconstruction
        // represents worst, instead of picking evenly spaced frames.
        const restAnchors: PoseAnchor[] = [];
        if (startsAtRest) restAnchors.push({t: 0, snap: basePos0});
        if (startsAtRest && endsAtRest) restAnchors.push({t: duration, snap: basePos0});
        if (cyclicFromStart) restAnchors.push({t: duration, snap: pFirst});
        let forced: number[] = [];
        if (includeFirst) forced.push(candidateSteps[0]!);
        if (includeLast && !forced.includes(candidateSteps[candidateSteps.length - 1]!)) {
          forced.push(candidateSteps[candidateSteps.length - 1]!);
        }
        if (forced.length > allowedK) {
          forced = [includeLast ? candidateSteps[candidateSteps.length - 1]! : candidateSteps[0]!];
        }
        const chosenSet = new Set<number>(forced);
        const buildAnchors = (): PoseAnchor[] => {
          const out: PoseAnchor[] = restAnchors.slice();
          for (const st of chosenSet) out.push({t: times[st]!, snap: de.capturedPos.get(st)!});
          out.sort((x, y) => x.t - y.t);
          return out;
        };
        let anchors = buildAnchors();
        while (chosenSet.size < allowedK) {
          let best = -1;
          let bestScore = -1;
          for (const st of candidateSteps) {
            if (chosenSet.has(st)) continue;
            let gap = Infinity;
            for (const an of anchors) gap = Math.min(gap, Math.abs(an.t - times[st]!));
            // Max reconstruction error first; temporal gap breaks ties.
            const e = anchors.length > 0 ? reconErr(anchors, times[st]!, de.capturedPos.get(st)!) : 0;
            const score = Math.round(e * 1e6) * 1e3 + Math.min(gap, 999);
            if (score > bestScore) {
              best = st;
              bestScore = score;
            }
          }
          if (best < 0) break;
          chosenSet.add(best);
          anchors = buildAnchors();
        }
        const chosenSteps = [...chosenSet].sort((x, y) => x - y);
        const K = chosenSteps.length;
        if (K === 0) continue;

        // Accuracy check against every bake step (dense probe samples) and
        // every captured frame (all vertices): never drop motion silently.
        {
          anchors = buildAnchors();
          let maxErr = 0;
          let maxErrT = 0;
          let amp = 0;
          for (const st of stepsSorted) {
            const snap = de.capturedPos.get(st)!;
            const e = reconErr(anchors, times[st]!, snap);
            if (e > maxErr) {
              maxErr = e;
              maxErrT = times[st]!;
            }
            for (let k = 0; k < snap.length; k++) {
              const d = Math.abs(snap[k]! - basePos0[k]!);
              if (d > amp) amp = d;
            }
          }
          const pt = de.probeTrack;
          const nP = de.probeIndices.length;
          if (pt && nP > 0) {
            const lastCapT = times[stepsSorted[stepsSorted.length - 1]!]!;
            for (let k = 0; k < numSteps; k++) {
              const tk = times[k]!;
              // Steps after a budget truncation are reported separately.
              if (de.truncatedAt >= 0 && tk > lastCapT) break;
              const [a, b, al] = bracket(anchors, tk);
              for (let pi = 0; pi < nP; pi++) {
                const idx = de.probeIndices[pi]!;
                const truth = pt[k * nP + pi]!;
                const d = Math.abs(a.snap[idx]! + (b.snap[idx]! - a.snap[idx]!) * al - truth);
                if (d > maxErr) {
                  maxErr = d;
                  maxErrT = tk;
                }
                const dr = Math.abs(truth - basePos0[idx]!);
                if (dr > amp) amp = dr;
              }
            }
          }
          const tol = Math.max(1e-4, 0.05 * amp);
          if (maxErr > tol) {
            pushBakeDiag({
              code: 'TL114',
              severity: 'warning',
              symbol: 'BufferGeometry.position',
              nodeName: de.name,
              message: `Mesh '${de.name}': baked vertex animation deviates by up to ${maxErr.toFixed(4)} (${Math.round((maxErr / Math.max(amp, 1e-12)) * 100)}% of motion) near t=${maxErrT.toFixed(2)}s with ${K} poses.`,
            });
          }
        }
        if (de.truncatedAt >= 0) {
          pushBakeDiag({
            code: 'TL114',
            severity: 'warning',
            symbol: 'BufferGeometry.position',
            nodeName: de.name,
            message: `Mesh '${de.name}': vertex capture budget exhausted; timeline truncated at t=${de.truncatedAt.toFixed(2)}s.`,
          });
        }
        sceneBakedDeltas += de.vertexCount * K;
        totalVertices += de.vertexCount * K;

        const len3 = de.vertexCount * 3;
        const builtTargets: Array<Record<string, number>> = [];
        for (let k = 0; k < K; k++) {
          const s = chosenSteps[k]!;
          const pSnap = de.capturedPos.get(s)!;
          const deltaPos = new Float32Array(len3);
          let tMinX = Infinity, tMinY = Infinity, tMinZ = Infinity;
          let tMaxX = -Infinity, tMaxY = -Infinity, tMaxZ = -Infinity;
          for (let vi = 0; vi < len3; vi += 3) {
            const dx = pSnap[vi]! - basePos0[vi]!;
            const dy = pSnap[vi + 1]! - basePos0[vi + 1]!;
            const dz = pSnap[vi + 2]! - basePos0[vi + 2]!;
            deltaPos[vi] = dx;
            deltaPos[vi + 1] = dy;
            deltaPos[vi + 2] = dz;
            if (dx < tMinX) tMinX = dx;
            if (dx > tMaxX) tMaxX = dx;
            if (dy < tMinY) tMinY = dy;
            if (dy > tMaxY) tMaxY = dy;
            if (dz < tMinZ) tMinZ = dz;
            if (dz > tMaxZ) tMaxZ = dz;
          }
          const tRec: Record<string, number> = {
            POSITION: addAccessor(
              deltaPos,
              'VEC3',
              34962,
              5126,
              de.vertexCount,
              [
                Number.isFinite(tMinX) ? tMinX : 0,
                Number.isFinite(tMinY) ? tMinY : 0,
                Number.isFinite(tMinZ) ? tMinZ : 0,
              ],
              [
                Number.isFinite(tMaxX) ? tMaxX : 0,
                Number.isFinite(tMaxY) ? tMaxY : 0,
                Number.isFinite(tMaxZ) ? tMaxZ : 0,
              ],
            ),
          };
          if (de.hasBaseNormals && de.normalsChanged && de.norm0) {
            const nSnap = de.capturedNorm.get(s) ?? de.norm0;
            const deltaNorm = new Float32Array(len3);
            for (let vi = 0; vi < len3; vi++) {
              deltaNorm[vi] = nSnap[vi]! - de.norm0[vi]!;
            }
            tRec.NORMAL = addAccessor(deltaNorm, 'VEC3', 34962, 5126, de.vertexCount);
          }
          builtTargets.push(tRec);
        }

        // Attach morph targets to every mesh referencing this BufferGeometry
        const targetNames = chosenSteps.map((_, k) => `pose_${k}`);
        for (const mIdx of de.meshIndices) {
          const gm = meshes[mIdx];
          if (!gm) continue;
          for (const prim of gm.primitives) {
            prim.targets = builtTargets;
          }
          gm.weights = new Array(K).fill(0);
          gm.extras = {...(gm.extras || {}), targetNames};
        }

        // Build piecewise-linear hat keyframes for smooth pose cross-fading (strictly increasing times)
        const kfTimes: number[] = [];
        const kfWeights: number[] = [];
        const pushFrame = (tSec: number, activeIdx: number): void => {
          if (kfTimes.length > 0 && tSec <= kfTimes[kfTimes.length - 1]! + 1e-6) {
            return;
          }
          kfTimes.push(tSec);
          for (let k = 0; k < K; k++) {
            kfWeights.push(k === activeIdx ? 1 : 0);
          }
        };
        if (startsAtRest && endsAtRest) {
          pushFrame(0, -1);
          for (let k = 0; k < K; k++) pushFrame(times[chosenSteps[k]!]!, k);
          pushFrame(duration, -1);
        } else if (startsAtRest && !endsAtRest) {
          pushFrame(0, -1);
          for (let k = 0; k < K; k++) pushFrame(times[chosenSteps[k]!]!, k);
          if (kfTimes[kfTimes.length - 1]! < duration - 1e-5) {
            pushFrame(duration, K - 1);
          }
        } else if (cyclicFromStart) {
          for (let k = 0; k < K; k++) pushFrame(times[chosenSteps[k]!]!, k);
          pushFrame(duration, 0);
        } else {
          for (let k = 0; k < K; k++) pushFrame(times[chosenSteps[k]!]!, k);
          if (kfTimes[0]! > 1e-5) {
            kfTimes.unshift(0);
            const firstW = new Array(K).fill(0);
            firstW[0] = 1;
            kfWeights.unshift(...firstW);
          }
          if (kfTimes[kfTimes.length - 1]! < duration - 1e-5) {
            pushFrame(duration, K - 1);
          }
        }

        const tArr = new Float32Array(kfTimes);
        const wArr = new Float32Array(kfWeights);
        const timeAcc = addDecimatedTimeAccessor(tArr);
        const weightAcc = addAccessor(wArr, 'SCALAR', 0, 5126, wArr.length);
        const sampIdx =
          samplers.push({
            input: timeAcc,
            interpolation: 'LINEAR',
            output: weightAcc,
          }) - 1;
        for (const nIdx of de.nodeIndices) {
          nodeMorphCounts[nIdx] = K;
          bakedChannelKeys.add(`${nIdx}:weights`);
          channels.push({
            sampler: sampIdx,
            target: {node: nIdx, path: 'weights'},
          });
        }
      }
    }

    for (let m = 0; m < materialObjects.length; m++) {
      const ct = matColorTracks[m];
      if (ct) {
        let minAlpha = 1;
        for (let k = 0; k < numSteps; k++) {
          if (ct[k * 4 + 3]! < minAlpha) minAlpha = ct[k * 4 + 3]!;
        }
        if (minAlpha < 0.999 && materials[m] && (materialObjects[m] as any)?.transparent === true) {
          materials[m].alphaMode = 'BLEND';
        }
        pushPointerTrack(
          ct,
          4,
          'VEC4',
          `/materials/${m}/pbrMetallicRoughness/baseColorFactor`,
          1e-3,
        );
      }
      pushPointerTrack(
        matRoughTracks[m],
        1,
        'SCALAR',
        `/materials/${m}/pbrMetallicRoughness/roughnessFactor`,
        1e-3,
      );
      pushPointerTrack(
        matMetalTracks[m],
        1,
        'SCALAR',
        `/materials/${m}/pbrMetallicRoughness/metallicFactor`,
        1e-3,
      );
      pushPointerTrack(
        matEmissiveTracks[m],
        3,
        'VEC3',
        `/materials/${m}/emissiveFactor`,
        1e-3,
      );
      const est = matEmissiveStrTracks[m];
      if (est) {
        if (materials[m]) {
          const ms = savedMats[m];
          if (ms && (ms[6]! > 0 || ms[7]! > 0 || ms[8]! > 0)) {
            materials[m].emissiveFactor = [
              Math.min(1, Math.max(0, ms[6]!)),
              Math.min(1, Math.max(0, ms[7]!)),
              Math.min(1, Math.max(0, ms[8]!)),
            ];
          } else if (materials[m].emissiveTexture && !(materialObjects[m] as any)?._em) {
            // Explicit black emissive x map renders black in Three.js (INTERACT-7).
            materials[m].emissiveFactor = [1, 1, 1];
          }
          materials[m].extensions = {
            ...(materials[m].extensions || {}),
            KHR_materials_emissive_strength: {
              emissiveStrength: est[0] ?? 1,
            },
          };
          nodeExtensionsUsed.add('KHR_materials_emissive_strength');
        }
        pushPointerTrack(
          est,
          1,
          'SCALAR',
          `/materials/${m}/extensions/KHR_materials_emissive_strength/emissiveStrength`,
          1e-3,
        );
      }
      const uvt = matUvOffTracks[m];
      const baseTex = materials[m]?.pbrMetallicRoughness?.baseColorTexture;
      if (uvt && baseTex) {
        baseTex.extensions = {
          ...(baseTex.extensions || {}),
          KHR_texture_transform: {
            ...(baseTex.extensions?.KHR_texture_transform || {}),
            offset: [uvt[0] ?? 0, uvt[1] ?? 0],
          },
        };
        nodeExtensionsUsed.add('KHR_texture_transform');
        pushPointerTrack(
          uvt,
          2,
          'VEC2',
          `/materials/${m}/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset`,
          1e-4,
        );
      }
    }

    for (let l = 0; l < khrLightObjects.length; l++) {
      pushPointerTrack(
        lightIntTracks[l],
        1,
        'SCALAR',
        `/extensions/KHR_lights_punctual/lights/${l}/intensity`,
        1e-3,
      );
      pushPointerTrack(
        lightColTracks[l],
        3,
        'VEC3',
        `/extensions/KHR_lights_punctual/lights/${l}/color`,
        1e-3,
      );
    }

    if (channels.length > 0) {
      gltfAnimations.push({
        name: 'ProceduralLoop',
        samplers,
        channels,
        ...(onTickCompiled
          ? {extras: {supersededByInteractivity: true}}
          : {}),
      });
    }
  }

  // Lower declarative THREE.AnimationClip / KeyframeTrack clips (scene.animations + options.animations + AnimationMixer).
  {
    const nodeObjectToIndex = new Map<unknown, number>();
    for (let i = 0; i < nodeObjects.length; i++) {
      nodeObjectToIndex.set(nodeObjects[i], i);
    }
    // One entry per clip object; each clip carries the bindings (mixer root +
    // action) it plays on. A clip played by N mixers (cloned rigs sharing one
    // clip) gets N bindings merged into one glTF animation, and a mixer
    // binding replaces the plain scene/options.animations binding so its
    // action state (timeScale, loop mode, blend mode) is honored.
    type ClipBinding = {defaultRoot: unknown; fromMixer: boolean; action: any; mixer: any};
    const rawClips: Array<{clip: any; bindings: ClipBinding[]}> = [];
    const clipEntryByObj = new Map<unknown, {clip: any; bindings: ClipBinding[]}>();
    const collectClips = (
      list: unknown,
      defaultRoot: unknown = null,
      fromMixer = false,
      action: any = null,
      mixer: any = null,
    ) => {
      if (!Array.isArray(list)) return;
      for (const c of list) {
        if (!c || typeof c !== 'object') continue;
        const binding: ClipBinding = {defaultRoot, fromMixer, action, mixer};
        const existing = clipEntryByObj.get(c);
        if (!existing) {
          const entry = {clip: c, bindings: [binding]};
          clipEntryByObj.set(c, entry);
          rawClips.push(entry);
        } else if (fromMixer) {
          if (!existing.bindings.some((b) => b.fromMixer)) {
            existing.bindings = [binding];
          } else if (!existing.bindings.some((b) => b.defaultRoot === defaultRoot)) {
            existing.bindings.push(binding);
          }
        }
      }
    };
    collectClips((scene as any).animations);
    collectClips(options?.animations);
    const hasAnyCallbackInteractivity =
      options?.traceCallbacks !== false &&
      nodeObjects.some((o) => {
        const inter = (o as any)?.userData?.interactivity;
        return (
          inter &&
          typeof inter === 'object' &&
          !Array.isArray(inter) &&
          (typeof inter.onSelect === 'function' ||
            typeof inter.onClick === 'function' ||
            typeof inter.toggle === 'function' ||
            typeof inter.onActivate === 'function' ||
            typeof inter.onHoverIn === 'function' ||
            typeof inter.onHoverOut === 'function')
        );
      });
    // Export clips played on THREE.AnimationMixer whose root belongs to `scene`
    // and whose mixer was not already advanced during procedural baking.
    // Also export stopped scene-rooted mixer clips when callback interactivity
    // exists so `action.play()`/`stop()` handlers resolve to real glTF clips.
    for (let mi = 0; mi < trackedMixerActions.length; mi++) {
      const entry = trackedMixerActions[mi];
      const isRunning =
        typeof entry.action?.isRunning === 'function' && entry.action.isRunning();
      if (!entry.clip || (!isRunning && !hasAnyCallbackInteractivity)) {
        continue;
      }
      const afterTime = Number.isFinite(Number(entry.mixer?.time))
        ? Number(entry.mixer.time)
        : 0;
      if (Math.abs(afterTime - (mixerTimesBeforeBake[mi] ?? 0)) > 1e-6) {
        continue;
      }
      const rootInScene =
        entry.root === scene || nodeObjectToIndex.has(entry.root);
      if (!rootInScene) continue;
      collectClips([entry.clip], entry.root, true, entry.action, entry.mixer);
    }
    for (const obj of nodeObjects) {
      collectClips((obj as any)?.animations, obj);
      collectClips((obj as any)?.userData?.animations, obj);
    }

    if (rawClips.length > 0 && nodeObjects.length > 0) {
      const nodeByName = new Map<string, number>();
      for (let i = 0; i < nodes.length; i++) {
        const nm = nodes[i]?.name;
        if (nm && !nodeByName.has(nm)) nodeByName.set(nm, i);
      }
      const lightIndexByNodeObj = new Map<unknown, number>();
      for (let li = 0; li < khrLightObjects.length; li++) {
        lightIndexByNodeObj.set(khrLightObjects[li], li);
      }
      // Three.js `PropertyBinding.findNode(root, name)`: the root itself, the
      // root's skeleton bones (by name), then a pre-order DFS of its children.
      const findNodeCache = new Map<unknown, Map<string, number | null>>();
      const findNodeIn = (root: any, name: string): number | undefined => {
        if (!root || typeof root !== 'object') return undefined;
        let cache = findNodeCache.get(root);
        if (!cache) {
          cache = new Map();
          findNodeCache.set(root, cache);
        }
        if (cache.has(name)) return cache.get(name) ?? undefined;
        let found: any = null;
        if (root.name === name || root.uuid === name) found = root;
        if (!found && Array.isArray(root.skeleton?.bones)) {
          found = root.skeleton.bones.find((b: any) => b && b.name === name) ?? null;
        }
        if (!found) {
          const stack: any[] = [];
          const kids0 = Array.isArray(root.children) ? root.children : [];
          for (let k = kids0.length - 1; k >= 0; k--) stack.push(kids0[k]);
          const seen = new Set<unknown>();
          while (stack.length > 0) {
            const o = stack.pop();
            if (!o || typeof o !== 'object' || seen.has(o)) continue;
            seen.add(o);
            if (o.name === name || o.uuid === name) {
              found = o;
              break;
            }
            const kids = Array.isArray(o.children) ? o.children : [];
            for (let k = kids.length - 1; k >= 0; k--) stack.push(kids[k]);
          }
        }
        const idx = found ? nodeObjectToIndex.get(found) : undefined;
        cache.set(name, idx ?? null);
        return idx;
      };
      const clipDiagSeen = new Set<string>();
      const pushClipDiag = (message: string): void => {
        if (clipDiagSeen.has(message)) return;
        clipDiagSeen.add(message);
        const d: LoweringDiagnostic = {
          code: 'TL114',
          severity: 'warning',
          symbol: 'AnimationClip',
          message,
        };
        lastConversionDiagnostics.push(d);
        options?.diagnosticsOut?.push(d);
      };
      for (let ci = 0; ci < rawClips.length; ci++) {
        const {clip, bindings} = rawClips[ci];
        if (!Array.isArray(clip.tracks) || clip.tracks.length === 0) continue;
        const clipLabel = typeof clip.name === 'string' && clip.name ? clip.name : `Clip_${ci}`;
        const unsupportedTracks: string[] = [];
        let droppedKeys = 0;
        const noteUnsupported = (trName: string, why: string): void => {
          if (unsupportedTracks.length < 8) unsupportedTracks.push(`${trName} (${why})`);
          else if (unsupportedTracks.length === 8) unsupportedTracks.push('...');
        };
        const samplers: any[] = [];
        const channels: any[] = [];
        const emittedTargets = new Set<string>();
        for (const {defaultRoot, fromMixer, action, mixer} of bindings) {
          // Three.js CubicInterpolant endings (ZeroCurvature=2400,
          // ZeroSlope=2401, WrapAround=2402). A repeating loop (also the
          // assumption for clips without an action) is exported at its
          // steady state: AnimationAction uses WrapAround at both ends from
          // the second iteration on; the first iteration's start ending
          // depends on playback history and is reported if it differs.
          let endStart = 2402;
          let endEnd = 2402;
          let clipTimeScale = 1;
          if (action && typeof action === 'object') {
            const zsS = action.zeroSlopeAtStart !== false;
            const zsE = action.zeroSlopeAtEnd !== false;
            const loop = Number(action.loop ?? 2201);
            if (loop === 2202) {
              endStart = 2401;
              endEnd = 2401;
            } else if (loop === 2200 || action.repetitions === 0) {
              endStart = zsS ? 2401 : 2400;
              endEnd = zsE ? 2401 : 2400;
            }
            const ts = finUsd(action.timeScale, 1) * finUsd(mixer?.timeScale, 1);
            const notes: string[] = [];
            if (Number(action.blendMode) === 2501) {
              pushClipDiag(`Clip '${clipLabel}': AdditiveAnimationBlendMode action skipped (not exportable as absolute animation).`);
              continue;
            }
            if (ts > 0 && Math.abs(ts - 1) > 1e-6) {
              clipTimeScale = ts;
            } else if (ts <= 0) {
              notes.push(`timeScale ${ts}`);
            }
            if (loop === 2200) notes.push('LoopOnce');
            if (loop === 2202) notes.push('LoopPingPong');
            if (loop === 2201 && Number.isFinite(action.repetitions)) {
              notes.push(`repetitions=${action.repetitions}`);
            }
            if (action.clampWhenFinished) notes.push('clampWhenFinished');
            if (Math.abs(finUsd(action.weight, 1) - 1) > 1e-6 || action._weightInterpolant) {
              notes.push('weight/fade');
            }
            if (action._startTime !== null && action._startTime !== undefined) {
              notes.push('startAt');
            }
            if (notes.length > 0) {
              pushClipDiag(`Clip '${clipLabel}': action state not exported (${notes.join(', ')}).`);
            }
          }
          const pushClipChannel = (
            key: string,
            samplerDef: {input: number; interpolation: string; output: number},
            target: any,
          ) => {
            if (emittedTargets.has(key)) return;
            if (fromMixer && bakedChannelKeys.has(key)) return;
            emittedTargets.add(key);
            channels.push({sampler: samplers.push(samplerDef) - 1, target});
          };

          // Helper to evaluate a 1D or multi-component track linearly/step at time `tm`
          const evalLinearTrack = (
            tArr: Float32Array,
            vArr: Float32Array,
            comps: number,
            tm: number,
            isStep: boolean,
          ): number[] => {
            const n = tArr.length;
            if (n <= 1 || tm <= tArr[0]!) return Array.from(vArr.subarray(0, comps));
            if (tm >= tArr[n - 1]!) return Array.from(vArr.subarray((n - 1) * comps, n * comps));
            let hi = 1;
            while (hi < n - 1 && tArr[hi]! <= tm) hi++;
            const lo = hi - 1;
            if (isStep || tm === tArr[lo]!) {
              const idx = tm >= tArr[hi]! ? hi : lo;
              return Array.from(vArr.subarray(idx * comps, (idx + 1) * comps));
            }
            const dt = Math.max(1e-6, tArr[hi]! - tArr[lo]!);
            const u = Math.max(0, Math.min(1, (tm - tArr[lo]!) / dt));
            const out = new Array<number>(comps);
            for (let c = 0; c < comps; c++) {
              out[c] = vArr[lo * comps + c]! + (vArr[hi * comps + c]! - vArr[lo * comps + c]!) * u;
            }
            return out;
          };

          // Pre-pass: inspect parsed tracks to prevent glTF ANIMATION_DUPLICATE_TARGETS
          // (visible+scale, multiple morphTargetInfluences[k], and material.color+opacity).
          const scaleNodesInClip = new Set<number>();
          const pendingMorphTracks = new Map<
            number,
            Array<{
              singleIdx: number;
              timesArr: Float32Array;
              valsRaw: ArrayLike<number | boolean>;
              isSmooth: boolean;
              isStep: boolean;
            }>
          >();
          const pendingBaseColorTracks = new Map<
            number,
            {
              color?: {timesArr: Float32Array; vals: Float32Array; isSmooth: boolean; isStep: boolean};
              opacity?: {timesArr: Float32Array; vals: Float32Array; isSmooth: boolean; isStep: boolean};
            }
          >();
          const parsedTracks: Array<{
            trName: string;
            nodeIdx: number;
            propPath: string;
            timesArr: Float32Array;
            tMin: number;
            tMax: number;
            valsRaw: ArrayLike<number | boolean>;
            isSmooth: boolean;
            baseInterp: 'STEP' | 'LINEAR';
          }> = [];

          for (const tr of clip.tracks) {
            if (!tr || typeof tr.name !== 'string') continue;
            let targetStr = '';
            let propPath = '';
            const matSubIdx = tr.name.indexOf('.material.');
            if (matSubIdx >= 0) {
              targetStr = tr.name.slice(0, matSubIdx);
              propPath = tr.name.slice(matSubIdx + 1);
            } else {
              const dotIdx = tr.name.lastIndexOf('.');
              if (dotIdx < 0) continue;
              targetStr = tr.name.slice(0, dotIdx);
              propPath = tr.name.slice(dotIdx + 1);
            }
            let nodeIdx: number | undefined;
            if (!targetStr) {
              nodeIdx = nodeObjectToIndex.get(defaultRoot);
            } else {
              const boneMatch = targetStr.match(/\.bones\[([^\]]+)\]$/);
              const targetName = boneMatch
                ? boneMatch[1]!
                : targetStr.includes('/')
                  ? targetStr.slice(targetStr.lastIndexOf('/') + 1)
                  : targetStr.startsWith('.')
                    ? targetStr.slice(1)
                    : targetStr;
              // Resolve like Three.js PropertyBinding: inside the mixer root /
              // owning object's subtree first (cloned rigs share node names).
              nodeIdx = findNodeIn(defaultRoot ?? scene, targetName);
              if (nodeIdx === undefined && !fromMixer) nodeIdx = nodeByName.get(targetName);
            }
            if (nodeIdx === undefined) {
              noteUnsupported(tr.name, 'no target node');
              continue;
            }
            const timesRaw = tr.times as ArrayLike<number> | undefined;
            const valsIn = tr.values as ArrayLike<number | boolean> | undefined;
            const nKeysIn = timesRaw ? Math.floor(timesRaw.length) : 0;
            if (nKeysIn < 1 || !valsIn) {
              noteUnsupported(tr.name, 'no keys');
              continue;
            }
            const interpMode =
              typeof tr.getInterpolation === 'function'
                ? tr.getInterpolation()
                : tr.interpolation;
            // Quaternion tracks have no smooth interpolant in Three.js (they slerp).
            const isSmooth = interpMode === 2302 && propPath !== 'quaternion';
            const isDiscrete =
              interpMode === 2300 || typeof valsIn[0] === 'boolean' || typeof valsIn[0] === 'string';
            const baseInterp: 'STEP' | 'LINEAR' = isDiscrete ? 'STEP' : 'LINEAR';
            // glTF requires strictly increasing sampler input times: trim
            // negative times (interpolating a key at t=0), nudge duplicate
            // (discontinuity) keys by a tiny epsilon, and drop out-of-order keys.
            const san = sanitizeKeyframeTimes(timesRaw!, valsIn, isDiscrete);
            droppedKeys += san.dropped;
            let valsRaw = san.values;
            let timesArr = san.times;
            if (timesArr.length === 1) {
              // A single key (or all keys before t=0) holds a constant value in
              // Three.js; glTF holds end values too, so a 2-key constant track
              // is lossless. The second key sits at the clip end when possible.
              const t0 = timesArr[0]!;
              const dur = Number(clip.duration);
              const t1 =
                Number.isFinite(dur) && Math.fround(dur) > Math.fround(t0) ? dur : t0 + keyTimeEps(t0);
              timesArr = new Float32Array([t0, t1]);
              valsRaw = valsRaw.concat(valsRaw);
            }
            const nKeys = timesArr.length;
            if (nKeys < 2) {
              noteUnsupported(tr.name, 'no keys');
              continue;
            }
            if (clipTimeScale !== 1) {
              for (let k = 0; k < nKeys; k++) timesArr[k] = timesArr[k]! / clipTimeScale;
            }
            const tMin = timesArr[0]!;
            const tMax = timesArr[nKeys - 1]!;
            if (propPath === 'scale') scaleNodesInClip.add(nodeIdx);
            parsedTracks.push({
              trName: tr.name,
              nodeIdx,
              propPath,
              timesArr,
              tMin,
              tMax,
              valsRaw,
              isSmooth,
              baseInterp,
            });
          }

          if (endStart === 2402) {
            // First-iteration start endings Three.js may use (ZeroSlope after a
            // positive first update, ZeroCurvature after an initial update(0)).
            let firstLoopErr = 0;
            let range = 0;
            for (const pt of parsedTracks) {
              const n = pt.timesArr.length;
              if (!pt.isSmooth || n < 2) continue;
              const comps = Math.max(1, Math.floor(pt.valsRaw.length / n));
              const vals = Array.from(pt.valsRaw, (x) => finUsd(x, 0));
              let lo = Infinity;
              let hi = -Infinity;
              for (const x of vals) {
                lo = Math.min(lo, x);
                hi = Math.max(hi, x);
              }
              range = Math.max(range, hi - lo);
              const t0 = pt.timesArr[0]!;
              const t1 = pt.timesArr[1]!;
              for (let j = 1; j < 8; j++) {
                const t = t0 + ((t1 - t0) * j) / 8;
                const ref = evalThreeTrackVD(pt.timesArr, vals, comps, 'SMOOTH', 2402, endEnd, t, 1).v;
                for (const alt of [2401, 2400]) {
                  const v = evalThreeTrackVD(pt.timesArr, vals, comps, 'SMOOTH', alt, endEnd, t, 1).v;
                  for (let c = 0; c < comps; c++) {
                    firstLoopErr = Math.max(firstLoopErr, Math.abs(v[c]! - ref[c]!));
                  }
                }
              }
            }
            if (firstLoopErr > 1e-4 * Math.max(1, range)) {
              pushClipDiag(
                `Clip '${clipLabel}': smooth tracks exported at the looping steady state; Three.js's first iteration (history-dependent start ending) differs by up to ${firstLoopErr.toPrecision(3)}.`,
              );
            }
          }

          // glTF CUBICSPLINE [inTangent, value, outTangent] reproducing Three.js
          // CubicInterpolant exactly: each Three.js segment is a cubic with exact
          // endpoint values, so its Hermite tangents are derived per segment
          // (including the AnimationAction interpolant endings).
          // CUBICSPLINE over a key set: values and one-sided derivatives come
          // from the source curve(s), so the result is exact for LINEAR and
          // Three.js-smooth sources (a Three.js cubic segment restricted to any
          // sub-interval is still a cubic).
          const packMergedCubic = (
            mergedTimes: Float32Array,
            comps: number,
            evalVD: (t: number, side: 1 | -1) => {v: number[]; d: number[]},
          ): Float32Array => {
            const n = mergedTimes.length;
            const out = new Float32Array(n * 3 * comps);
            for (let k = 0; k < n; k++) {
              const right = evalVD(mergedTimes[k]!, 1);
              const left = evalVD(mergedTimes[k]!, -1);
              for (let c = 0; c < comps; c++) {
                out[k * 3 * comps + c] = k > 0 ? left.d[c]! : 0;
                out[k * 3 * comps + comps + c] = right.v[c]!;
                out[k * 3 * comps + 2 * comps + c] = k < n - 1 ? right.d[c]! : 0;
              }
            }
            return out;
          };
          const packMaybeCubic = (
            timesArr: Float32Array,
            linearVals: Float32Array,
            comps: number,
            isQuat: boolean,
            isSmooth: boolean,
            baseInterp: 'STEP' | 'LINEAR',
          ): {arr: Float32Array; interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE'; count: number} => {
            const nKeys = timesArr.length;
            if (!isSmooth || isQuat || nKeys < 2) {
              return {arr: linearVals, interpolation: baseInterp, count: nKeys};
            }
            const arr = packMergedCubic(timesArr, comps, (t, side) =>
              trackVD(timesArr, linearVals, comps, 'SMOOTH', t, side),
            );
            return {arr, interpolation: 'CUBICSPLINE', count: nKeys * 3};
          };
          const trackVD = (
            tArr: Float32Array,
            vArr: Float32Array,
            comps: number,
            mode: 'STEP' | 'LINEAR' | 'SMOOTH',
            t: number,
            side: 1 | -1,
          ) => evalThreeTrackVD(tArr, vArr, comps, mode, endStart, endEnd, t, side);

          for (const pt of parsedTracks) {
            const {nodeIdx, propPath, timesArr, tMin, tMax, valsRaw, isSmooth, baseInterp} = pt;
            const nKeys = timesArr.length;
            const buildTimesAcc = () =>
              addAccessor(timesArr, 'SCALAR', 0, 5126, nKeys, [tMin], [tMax]);
            const maybeCubic = (linearVals: Float32Array, comps: number, isQuat: boolean) =>
              packMaybeCubic(timesArr, linearVals, comps, isQuat, isSmooth, baseInterp);

            // 1. Core TRS tracks
            if (propPath === 'position' || propPath === 'quaternion' || propPath === 'scale') {
              const path =
                propPath === 'position'
                  ? 'translation'
                  : propPath === 'quaternion'
                    ? 'rotation'
                    : 'scale';
              const comps = path === 'rotation' ? 4 : 3;
              if (valsRaw.length < nKeys * comps) continue;
              const valsArr = new Float32Array(nKeys * comps);
              for (let k = 0; k < nKeys; k++) {
                if (comps === 4) {
                  const qx = finUsd(valsRaw[k * 4], 0);
                  const qy = finUsd(valsRaw[k * 4 + 1], 0);
                  const qz = finUsd(valsRaw[k * 4 + 2], 0);
                  const qw = finUsd(valsRaw[k * 4 + 3], 1);
                  const qLen = Math.hypot(qx, qy, qz, qw) || 1;
                  valsArr[k * 4] = qx / qLen;
                  valsArr[k * 4 + 1] = qy / qLen;
                  valsArr[k * 4 + 2] = qz / qLen;
                  valsArr[k * 4 + 3] = qw / qLen;
                } else {
                  valsArr[k * 3] = finUsd(valsRaw[k * 3], path === 'scale' ? 1 : 0);
                  valsArr[k * 3 + 1] = finUsd(valsRaw[k * 3 + 1], path === 'scale' ? 1 : 0);
                  valsArr[k * 3 + 2] = finUsd(valsRaw[k * 3 + 2], path === 'scale' ? 1 : 0);
                }
              }
              const packed = maybeCubic(valsArr, comps, comps === 4);
              const input = buildTimesAcc();
              const output = addAccessor(
                packed.arr,
                comps === 4 ? 'VEC4' : 'VEC3',
                0,
                5126,
                packed.count,
              );
              pushClipChannel(
                `${nodeIdx}:${path}`,
                {input, interpolation: packed.interpolation, output},
                {node: nodeIdx, path},
              );
              continue;
            }

            // 2. Morph target weights (`morphTargetInfluences` or `morphTargetInfluences[k]`) — merged per node below
            const morphMatch = propPath.match(/^morphTargetInfluences(?:\[([^\]]+)\])?$/);
            if (morphMatch) {
              const nc = nodeMorphCounts[nodeIdx] ?? 0;
              if (nc <= 0) {
                noteUnsupported(pt.trName, 'no morph targets');
                continue;
              }
              let singleIdx = -1;
              if (morphMatch[1] !== undefined) {
                const key = morphMatch[1];
                if (/^\d+$/.test(key)) {
                  singleIdx = Number(key);
                } else {
                  // `CreateFromMorphTargetSequence` style: resolve by name.
                  const dict = (nodeObjects[nodeIdx] as any)?.morphTargetDictionary;
                  const di = dict && typeof dict === 'object' ? dict[key] : undefined;
                  singleIdx = typeof di === 'number' ? di : nc;
                }
              }
              if (singleIdx >= nc) {
                noteUnsupported(pt.trName, 'morph index out of range');
                continue;
              }
              if (singleIdx >= 0 && valsRaw.length < nKeys) continue;
              if (singleIdx < 0 && valsRaw.length < nKeys * nc) {
                // Whole-array track over more targets than exported (e.g. > 16).
                noteUnsupported(pt.trName, 'morph count mismatch');
                continue;
              }
              let list = pendingMorphTracks.get(nodeIdx);
              if (!list) {
                list = [];
                pendingMorphTracks.set(nodeIdx, list);
              }
              list.push({
                singleIdx,
                timesArr,
                valsRaw,
                isSmooth,
                isStep: baseInterp === 'STEP',
              });
              continue;
            }

            // 3. Visibility (`BooleanKeyframeTrack` -> `KHR_node_visibility/visible` + portable scale-0 fallback)
            if (propPath === 'visible') {
              if (valsRaw.length < nKeys) continue;
              const visArr = new Float32Array(nKeys);
              for (let k = 0; k < nKeys; k++) {
                visArr[k] = valsRaw[k] ? 1 : 0;
              }
              const input = buildTimesAcc();
              const output = addAccessor(visArr, 'SCALAR', 0, 5126, nKeys);
              nodeExtensionsUsed.add('KHR_node_visibility');
              nodeExtensionsUsed.add('KHR_animation_pointer');
              if (nodes[nodeIdx]) {
                nodes[nodeIdx].extensions = {
                  ...(nodes[nodeIdx].extensions || {}),
                  KHR_node_visibility: {visible: nodeObjects[nodeIdx]?.visible !== false},
                };
              }
              const visPtr = `/nodes/${nodeIdx}/extensions/KHR_node_visibility/visible`;
              pushClipChannel(
                `ptr:${visPtr}`,
                {input, interpolation: 'STEP', output},
                {path: 'pointer', extensions: {KHR_animation_pointer: {pointer: visPtr}}},
              );
              if (visibilityScaleFallback && !scaleNodesInClip.has(nodeIdx)) {
                const o = nodeObjects[nodeIdx];
                const sx = finUsd(o?.scale?.x, 1),
                  sy = finUsd(o?.scale?.y, 1),
                  sz = finUsd(o?.scale?.z, 1);
                const sArr = new Float32Array(nKeys * 3);
                for (let k = 0; k < nKeys; k++) {
                  const v = visArr[k]! >= 0.5 ? 1 : 0;
                  sArr[k * 3] = sx * v;
                  sArr[k * 3 + 1] = sy * v;
                  sArr[k * 3 + 2] = sz * v;
                }
                const sOut = addAccessor(sArr, 'VEC3', 0, 5126, nKeys);
                pushClipChannel(
                  `${nodeIdx}:scale`,
                  {input, interpolation: 'STEP', output: sOut},
                  {node: nodeIdx, path: 'scale'},
                );
              }
              continue;
            }

            // 4. Material pointer tracks (`material.color|opacity|emissive|emissiveIntensity|roughness|metalness`)
            if (propPath.startsWith('material.')) {
              const mProp = propPath.slice('material.'.length);
              const nodeMeshIdx = nodes[nodeIdx]?.mesh;
              const mIdx =
                typeof nodeMeshIdx === 'number'
                  ? meshes[nodeMeshIdx]?.primitives?.[0]?.material
                  : undefined;
              if (typeof mIdx !== 'number' || !materials[mIdx]) {
                noteUnsupported(pt.trName, 'no material');
                continue;
              }
              if (mProp === 'color' && valsRaw.length >= nKeys * 3) {
                const cVals = new Float32Array(nKeys * 3);
                for (let k = 0; k < nKeys * 3; k++) cVals[k] = finUsd(valsRaw[k], 1);
                const rec = pendingBaseColorTracks.get(mIdx) ?? {};
                rec.color = {timesArr, vals: cVals, isSmooth, isStep: baseInterp === 'STEP'};
                pendingBaseColorTracks.set(mIdx, rec);
                continue;
              }
              if (mProp === 'opacity' && valsRaw.length >= nKeys) {
                const oVals = new Float32Array(nKeys);
                for (let k = 0; k < nKeys; k++) oVals[k] = clampUsd(valsRaw[k], 0, 1, 1);
                const rec = pendingBaseColorTracks.get(mIdx) ?? {};
                rec.opacity = {timesArr, vals: oVals, isSmooth, isStep: baseInterp === 'STEP'};
                pendingBaseColorTracks.set(mIdx, rec);
                continue;
              }
              let pointer = '';
              let outType: 'SCALAR' | 'VEC3' | 'VEC4' = 'SCALAR';
              let valsArr: Float32Array | null = null;
              if (mProp === 'emissive' && valsRaw.length >= nKeys * 3) {
                pointer = `/materials/${mIdx}/emissiveFactor`;
                outType = 'VEC3';
                valsArr = new Float32Array(nKeys * 3);
                for (let k = 0; k < nKeys * 3; k++) valsArr[k] = finUsd(valsRaw[k], 0);
              } else if (mProp === 'emissiveIntensity' && valsRaw.length >= nKeys) {
                pointer = `/materials/${mIdx}/extensions/KHR_materials_emissive_strength/emissiveStrength`;
                outType = 'SCALAR';
                valsArr = new Float32Array(nKeys);
                for (let k = 0; k < nKeys; k++) valsArr[k] = Math.max(0, finUsd(valsRaw[k], 1));
                const matObj = materialObjects[mIdx] as any;
                if (matObj?.emissive) {
                  const er = Math.min(1, Math.max(0, finUsd(matObj.emissive.r, 0)));
                  const eg = Math.min(1, Math.max(0, finUsd(matObj.emissive.g, 0)));
                  const eb = Math.min(1, Math.max(0, finUsd(matObj.emissive.b, 0)));
                  if (er > 0 || eg > 0 || eb > 0) {
                    materials[mIdx].emissiveFactor = [er, eg, eb];
                  } else if (materials[mIdx].emissiveTexture) {
                    materials[mIdx].emissiveFactor = [1, 1, 1];
                  }
                } else if (materials[mIdx].emissiveTexture) {
                  materials[mIdx].emissiveFactor = [1, 1, 1];
                }
                materials[mIdx].extensions = {
                  ...(materials[mIdx].extensions || {}),
                  KHR_materials_emissive_strength: {emissiveStrength: valsArr[0] ?? 1},
                };
                nodeExtensionsUsed.add('KHR_materials_emissive_strength');
              } else if (mProp === 'roughness' && valsRaw.length >= nKeys) {
                pointer = `/materials/${mIdx}/pbrMetallicRoughness/roughnessFactor`;
                outType = 'SCALAR';
                valsArr = new Float32Array(nKeys);
                for (let k = 0; k < nKeys; k++) valsArr[k] = clampUsd(valsRaw[k], 0, 1, 0.5);
              } else if (mProp === 'metalness' && valsRaw.length >= nKeys) {
                pointer = `/materials/${mIdx}/pbrMetallicRoughness/metallicFactor`;
                outType = 'SCALAR';
                valsArr = new Float32Array(nKeys);
                for (let k = 0; k < nKeys; k++) valsArr[k] = clampUsd(valsRaw[k], 0, 1, 0);
              }
              if (!pointer || !valsArr) {
                noteUnsupported(pt.trName, 'unsupported');
              }
              if (pointer && valsArr) {
                const comps = outType === 'VEC4' ? 4 : outType === 'VEC3' ? 3 : 1;
                const packed = maybeCubic(valsArr, comps, false);
                const input = buildTimesAcc();
                const output = addAccessor(packed.arr, outType, 0, 5126, packed.count);
                nodeExtensionsUsed.add('KHR_animation_pointer');
                pushClipChannel(
                  `ptr:${pointer}`,
                  {input, interpolation: packed.interpolation, output},
                  {path: 'pointer', extensions: {KHR_animation_pointer: {pointer}}},
                );
              }
              continue;
            }

            // 5. Punctual light tracks (`intensity`, `color`)
            if (propPath === 'intensity' || propPath === 'color') {
              const lIdx = lightIndexByNodeObj.get(nodeObjects[nodeIdx]);
              if (lIdx === undefined) {
                noteUnsupported(pt.trName, 'not a light');
                continue;
              }
              if (propPath === 'intensity' && valsRaw.length >= nKeys) {
                const valsArr = new Float32Array(nKeys);
                // ANIM-9: same conversion as the static KHR_lights_punctual intensity.
                const intFactor = rectAreaSpotFactor(nodeObjects[nodeIdx]);
                for (let k = 0; k < nKeys; k++) {
                  valsArr[k] = Math.max(0, finUsd(valsRaw[k], 1)) * intFactor;
                }
                const packed = maybeCubic(valsArr, 1, false);
                const input = buildTimesAcc();
                const output = addAccessor(packed.arr, 'SCALAR', 0, 5126, packed.count);
                const ptr = `/extensions/KHR_lights_punctual/lights/${lIdx}/intensity`;
                nodeExtensionsUsed.add('KHR_animation_pointer');
                pushClipChannel(
                  `ptr:${ptr}`,
                  {input, interpolation: packed.interpolation, output},
                  {path: 'pointer', extensions: {KHR_animation_pointer: {pointer: ptr}}},
                );
              } else if (propPath === 'color' && valsRaw.length >= nKeys * 3) {
                const valsArr = new Float32Array(nKeys * 3);
                for (let k = 0; k < nKeys * 3; k++) valsArr[k] = clampUsd(valsRaw[k], 0, 1, 1);
                const packed = maybeCubic(valsArr, 3, false);
                const input = buildTimesAcc();
                const output = addAccessor(packed.arr, 'VEC3', 0, 5126, packed.count);
                const ptr = `/extensions/KHR_lights_punctual/lights/${lIdx}/color`;
                nodeExtensionsUsed.add('KHR_animation_pointer');
                pushClipChannel(
                  `ptr:${ptr}`,
                  {input, interpolation: packed.interpolation, output},
                  {path: 'pointer', extensions: {KHR_animation_pointer: {pointer: ptr}}},
                );
              }
              continue;
            }
            noteUnsupported(pt.trName, 'unsupported');
          }

          // Flush merged per-node morphTargetInfluences tracks (avoids ANIMATION_DUPLICATE_TARGETS)
          for (const [nodeIdx, tracks] of pendingMorphTracks.entries()) {
            const nc = nodeMorphCounts[nodeIdx] ?? 0;
            if (nc <= 0) continue;
            const restW = (meshes[nodes[nodeIdx]?.mesh]?.weights as number[] | undefined) || [];
            const timeSet = new Set<number>();
            let anySmooth = false;
            let allStep = true;
            for (const mt of tracks) {
              for (let k = 0; k < mt.timesArr.length; k++) timeSet.add(mt.timesArr[k]!);
              if (mt.isSmooth) anySmooth = true;
              if (!mt.isStep) allStep = false;
            }
            const mergedTimes = sortedUniqueF32Times(timeSet);
            if (mergedTimes.length < 2) continue;
            const mergedVals = new Float32Array(mergedTimes.length * nc);
            for (let k = 0; k < mergedTimes.length; k++) {
              for (let w = 0; w < nc; w++) mergedVals[k * nc + w] = finUsd(restW[w], 0);
            }
            for (const mt of tracks) {
              if (mt.singleIdx >= 0) {
                const src1 = new Float32Array(mt.timesArr.length);
                for (let k = 0; k < mt.timesArr.length; k++) src1[k] = finUsd(mt.valsRaw[k], 0);
                for (let k = 0; k < mergedTimes.length; k++) {
                  const ev = evalLinearTrack(mt.timesArr, src1, 1, mergedTimes[k]!, mt.isStep);
                  mergedVals[k * nc + mt.singleIdx] = ev[0]!;
                }
              } else {
                const srcN = new Float32Array(mt.timesArr.length * nc);
                for (let k = 0; k < srcN.length; k++) srcN[k] = finUsd(mt.valsRaw[k], 0);
                for (let k = 0; k < mergedTimes.length; k++) {
                  const ev = evalLinearTrack(mt.timesArr, srcN, nc, mergedTimes[k]!, mt.isStep);
                  for (let w = 0; w < nc; w++) mergedVals[k * nc + w] = ev[w]!;
                }
              }
            }
            let packed: {arr: Float32Array; interpolation: string; count: number};
            if (anySmooth) {
              const srcs = tracks.map((mt) => {
                const width = mt.singleIdx >= 0 ? 1 : nc;
                const vals = new Float32Array(mt.timesArr.length * width);
                for (let k = 0; k < vals.length; k++) vals[k] = finUsd(mt.valsRaw[k], 0);
                const mode: 'STEP' | 'LINEAR' | 'SMOOTH' = mt.isSmooth ? 'SMOOTH' : mt.isStep ? 'STEP' : 'LINEAR';
                return {mt, width, vals, mode};
              });
              const arr = packMergedCubic(mergedTimes, nc, (t, side) => {
                const v = new Array<number>(nc);
                const d = new Array<number>(nc).fill(0);
                for (let w = 0; w < nc; w++) v[w] = finUsd(restW[w], 0);
                for (const src of srcs) {
                  const r = trackVD(src.mt.timesArr, src.vals, src.width, src.mode, t, side);
                  if (src.mt.singleIdx >= 0) {
                    v[src.mt.singleIdx] = r.v[0]!;
                    d[src.mt.singleIdx] = r.d[0]!;
                  } else {
                    for (let w = 0; w < nc; w++) {
                      v[w] = r.v[w]!;
                      d[w] = r.d[w]!;
                    }
                  }
                }
                return {v, d};
              });
              packed = {arr, interpolation: 'CUBICSPLINE', count: mergedTimes.length * 3};
            } else {
              packed = packMaybeCubic(mergedTimes, mergedVals, nc, false, false, allStep ? 'STEP' : 'LINEAR');
            }
            const input = addAccessor(
              mergedTimes,
              'SCALAR',
              0,
              5126,
              mergedTimes.length,
              [mergedTimes[0]!],
              [mergedTimes[mergedTimes.length - 1]!],
            );
            const output = addAccessor(packed.arr, 'SCALAR', 0, 5126, packed.count * nc);
            pushClipChannel(
              `${nodeIdx}:weights`,
              {input, interpolation: packed.interpolation, output},
              {node: nodeIdx, path: 'weights'},
            );
          }

          // Flush merged per-material color + opacity tracks into a single baseColorFactor channel
          for (const [mIdx, rec] of pendingBaseColorTracks.entries()) {
            const pbr = materials[mIdx]?.pbrMetallicRoughness || {};
            const baseBcf: number[] = Array.isArray(pbr.baseColorFactor)
              ? pbr.baseColorFactor
              : [1, 1, 1, 1];
            const timeSet = new Set<number>();
            if (rec.color) for (let k = 0; k < rec.color.timesArr.length; k++) timeSet.add(rec.color.timesArr[k]!);
            if (rec.opacity) for (let k = 0; k < rec.opacity.timesArr.length; k++) timeSet.add(rec.opacity.timesArr[k]!);
            const mergedTimes = sortedUniqueF32Times(timeSet);
            if (mergedTimes.length < 2) continue;
            const valsArr = new Float32Array(mergedTimes.length * 4);
            let minA = 1;
            for (let k = 0; k < mergedTimes.length; k++) {
              const tm = mergedTimes[k]!;
              const rgb = rec.color
                ? evalLinearTrack(rec.color.timesArr, rec.color.vals, 3, tm, rec.color.isStep)
                : [finUsd(baseBcf[0], 1), finUsd(baseBcf[1], 1), finUsd(baseBcf[2], 1)];
              const a = rec.opacity
                ? evalLinearTrack(rec.opacity.timesArr, rec.opacity.vals, 1, tm, rec.opacity.isStep)[0]!
                : finUsd(baseBcf[3], 1);
              if (a < minA) minA = a;
              valsArr[k * 4] = rgb[0]!;
              valsArr[k * 4 + 1] = rgb[1]!;
              valsArr[k * 4 + 2] = rgb[2]!;
              valsArr[k * 4 + 3] = a;
            }
            if (minA < 0.999 && materials[mIdx]) materials[mIdx].alphaMode = 'BLEND';
            const anySmooth = Boolean(rec.color?.isSmooth || rec.opacity?.isSmooth);
            const allStep =
              (!rec.color || rec.color.isStep) && (!rec.opacity || rec.opacity.isStep);
            const modeOf = (r: {isSmooth: boolean; isStep: boolean}): 'STEP' | 'LINEAR' | 'SMOOTH' =>
              r.isSmooth ? 'SMOOTH' : r.isStep ? 'STEP' : 'LINEAR';
            const packed: {arr: Float32Array; interpolation: string; count: number} = anySmooth
              ? {
                  arr: packMergedCubic(mergedTimes, 4, (t, side) => {
                    const c = rec.color
                      ? trackVD(rec.color.timesArr, rec.color.vals, 3, modeOf(rec.color), t, side)
                      : {
                          v: [finUsd(baseBcf[0], 1), finUsd(baseBcf[1], 1), finUsd(baseBcf[2], 1)],
                          d: [0, 0, 0],
                        };
                    const o = rec.opacity
                      ? trackVD(rec.opacity.timesArr, rec.opacity.vals, 1, modeOf(rec.opacity), t, side)
                      : {v: [finUsd(baseBcf[3], 1)], d: [0]};
                    return {v: [c.v[0]!, c.v[1]!, c.v[2]!, o.v[0]!], d: [c.d[0]!, c.d[1]!, c.d[2]!, o.d[0]!]};
                  }),
                  interpolation: 'CUBICSPLINE',
                  count: mergedTimes.length * 3,
                }
              : packMaybeCubic(mergedTimes, valsArr, 4, false, false, allStep ? 'STEP' : 'LINEAR');
            const input = addAccessor(
              mergedTimes,
              'SCALAR',
              0,
              5126,
              mergedTimes.length,
              [mergedTimes[0]!],
              [mergedTimes[mergedTimes.length - 1]!],
            );
            const output = addAccessor(packed.arr, 'VEC4', 0, 5126, packed.count);
            const pointer = `/materials/${mIdx}/pbrMetallicRoughness/baseColorFactor`;
            nodeExtensionsUsed.add('KHR_animation_pointer');
            pushClipChannel(
              `ptr:${pointer}`,
              {input, interpolation: packed.interpolation, output},
              {path: 'pointer', extensions: {KHR_animation_pointer: {pointer}}},
            );
          }
        }
        if (unsupportedTracks.length > 0) {
          pushClipDiag(`Clip '${clipLabel}': dropped tracks: ${unsupportedTracks.join('; ')}.`);
        }
        if (droppedKeys > 0) {
          pushClipDiag(`Clip '${clipLabel}': ${droppedKeys} out-of-order/non-finite keyframes dropped.`);
        }
        if (channels.length > 0) {
          gltfAnimations.push({
            name: clipLabel,
            samplers,
            channels,
          });
        }
      }
    }
  }

  if (options?.traceCallbacks !== false) {
    const tracer = getSharedRegistry().traceInteractivityCallbacks;
    if (typeof tracer === 'function') {
      tracer({
        scene,
        nodeObjects,
        gltfNodes: nodes,
        materialObjects,
        gltfMaterials: materials,
        gltfAnimations,
        budgetMs: Math.min(500, Math.max(50, Math.floor(securityLimits.maxExecTimeMs / 4))),
        recordDiagnostic: (d: LoweringDiagnostic) => {
          lastConversionDiagnostics.push(d);
          options?.diagnosticsOut?.push(d);
        },
      });
    }
  }

  let interactivityExt = compileInteractivityGraph(
    nodes,
    meshes,
    scene.userData,
  );
  if (onTickCompiled?.interactivityExt) {
    const mergeGraphs = getSharedRegistry().mergeInteractivityGraphs;
    const mergedExt =
      typeof mergeGraphs === 'function'
        ? mergeGraphs(interactivityExt, onTickCompiled.interactivityExt)
        : (interactivityExt ?? onTickCompiled.interactivityExt);
    if (!mergedExt) {
      // Combined graph would exceed runtime MAX_GRAPH_NODES / MAX_VARIABLES cap:
      // keep existing interactivity intact and un-suppress the baked fallback clip.
      for (const a of gltfAnimations) {
        if (a?.extras?.supersededByInteractivity === true) {
          delete a.extras.supersededByInteractivity;
          if (Object.keys(a.extras).length === 0) delete a.extras;
        }
      }
      // The "losslessly lowered" TL115 no longer applies: swap it for an honest one.
      if (onTickDiag) {
        const dropDiag = (arr: LoweringDiagnostic[] | undefined) => {
          if (!arr) return;
          const i = arr.indexOf(onTickDiag!);
          if (i >= 0) arr.splice(i, 1);
        };
        dropDiag(lastConversionDiagnostics);
        dropDiag(options?.diagnosticsOut);
        const fallbackDiag: LoweringDiagnostic = {
          code: 'TL115',
          severity: 'warning',
          message:
            'Procedural animate() onTick graph exceeded the merged interactivity graph caps; exported as a baked ProceduralLoop clip instead.',
        };
        lastConversionDiagnostics.push(fallbackDiag);
        options?.diagnosticsOut?.push(fallbackDiag);
      }
    } else {
      interactivityExt = mergedExt;
      if (Array.isArray(onTickCompiled.extensionsUsed)) {
        for (const extName of onTickCompiled.extensionsUsed) {
          if (typeof extName === 'string') nodeExtensionsUsed.add(extName);
        }
      }
      if (Array.isArray(onTickCompiled.visibilityNodeIndices)) {
        for (const ni of onTickCompiled.visibilityNodeIndices) {
          if (nodes[ni]) {
            nodes[ni].extensions = {
              ...(nodes[ni].extensions || {}),
              KHR_node_visibility: {
                visible: nodeObjects[ni]?.visible !== false,
              },
            };
          }
        }
      }
      if (Array.isArray(onTickCompiled.emissiveStrengthMaterialIndices)) {
        for (const mi of onTickCompiled.emissiveStrengthMaterialIndices) {
          if (materials[mi]) {
            const matObj = materialObjects[mi];
            const em = matObj?.emissive;
            const er = finUsd(em?.r, 0);
            const eg = finUsd(em?.g, 0);
            const eb = finUsd(em?.b, 0);
            if (er > 0 || eg > 0 || eb > 0) {
              materials[mi].emissiveFactor = [
                Math.min(1, Math.max(0, er)),
                Math.min(1, Math.max(0, eg)),
                Math.min(1, Math.max(0, eb)),
              ];
            } else if (materials[mi].emissiveTexture && !matObj?._em) {
              // Mirrors the static material lowering: an emissiveMap without an
              // explicitly authored emissive colour is exported with a white
              // base. An explicit black emissive multiplies the map to zero in
              // Three.js, so never synthesize [1,1,1] there (INTERACT-7).
              materials[mi].emissiveFactor = [1, 1, 1];
            }
            materials[mi].extensions = {
              ...(materials[mi].extensions || {}),
              KHR_materials_emissive_strength: {
                emissiveStrength: Math.max(
                  0,
                  finUsd(matObj?.emissiveIntensity, 1),
                ),
              },
            };
          }
        }
      }
      if (Array.isArray(onTickCompiled.opacityMaterialIndices)) {
        for (const mi of onTickCompiled.opacityMaterialIndices) {
          // Opacity only renders on `transparent` Three.js materials (INTERACT-6).
          if (materials[mi] && materialObjects[mi]?.transparent === true) {
            materials[mi].alphaMode = 'BLEND';
            if (!materials[mi].pbrMetallicRoughness) {
              materials[mi].pbrMetallicRoughness = {};
            }
            if (!Array.isArray(materials[mi].pbrMetallicRoughness.baseColorFactor)) {
              materials[mi].pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 1];
            }
          }
        }
      }
    }
  }
  if (
    interactivityExt &&
    JSON.stringify(interactivityExt).includes('KHR_node_visibility')
  ) {
    nodeExtensionsUsed.add('KHR_node_visibility');
  }

  if (pendingWm.length) {
    const wmWorlds = resolveNodeWorldMatrices({nodes, scenes: [{nodes: rootNodeIndices}], scene: 0});
    const wmDyn = collectDynamicUvNodes(nodes, nodeObjects, gltfAnimations, interactivityExt, meshes, skins);
    const wmSet = new Set<unknown>(pendingWm.map((x) => x[2]));
    const meshRefs = new Map<number, number>();
    for (const nd of nodes) if (nd?.mesh >= 0) meshRefs.set(nd.mesh, (meshRefs.get(nd.mesh) || 0) + 1);
    const clonedMesh = new Map<number, number>();
    const credits = new Map<number, number>();
    const view = <T>(ai: number, C: new (b: ArrayBuffer, o: number, l: number) => T, k: number) => {
      const a = accessors[ai];
      return new C(binBuf.buffer, binBuf.byteOffset + bufferViews[a.bufferView].byteOffset + (a.byteOffset || 0), a.count * k);
    };
    const remapAcc = (ai: number, r: Uint32Array): number => {
      const a = accessors[ai], bv = bufferViews[a.bufferView];
      const bpc = a.componentType < 5122 ? 1 : a.componentType < 5124 ? 2 : 4;
      const st = bv.byteStride || (+a.type[3] || 1) * bpc;
      const base = bv.byteOffset + (a.byteOffset || 0), dst = new Uint8Array(r.length * st);
      for (let i = 0; i < r.length; i++) {
        const sb = base + r[i]! * st;
        dst.set(binBuf.subarray(sb, sb + st), i * st);
      }
      let mn: number[] | undefined, mx: number[] | undefined;
      if (a.min && a.componentType === 5126 && a.type === 'VEC3' && r.length) {
        const dv = new DataView(dst.buffer, dst.byteOffset, dst.byteLength);
        mn = [Infinity, Infinity, Infinity]; mx = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < r.length; i++) {
          const ro = i * st;
          for (let k = 0; k < 3; k++) {
            const v = dv.getFloat32(ro + k * 4, true) || 0;
            if (v < mn[k]!) mn[k] = v;
            if (v > mx[k]!) mx[k] = v;
          }
        }
      }
      return addAccessor(dst, a.type, bv.target || 34962, a.componentType, r.length, mn, mx, a.normalized, bv.byteStride);
    };
    const remapMap = (src: Record<string, number>, r: Uint32Array, dropUvTan: boolean) => {
      const o: Record<string, number> = {};
      for (const k in src) {
        if (dropUvTan && (k === 'TEXCOORD_0' || k === 'TANGENT')) continue;
        o[k] = remapAcc(src[k]!, r);
      }
      return o;
    };
    let replacedAny = false;
    for (const [nIdx, mIdx0, prim0, sp] of pendingWm) {
      let mIdx = mIdx0, prim = prim0;
      let nm = clonedMesh.get(nIdx);
      if (nm !== undefined || (meshRefs.get(mIdx0) || 0) > 1) {
        const srcM = meshes[mIdx0], pi0 = srcM.primitives.indexOf(prim0);
        if (nm === undefined) {
          nm = meshes.length;
          meshes.push({
            ...srcM,
            primitives: srcM.primitives.map((pr: any) => {
              const cp = {...pr, attributes: {...pr.attributes}};
              if (wmSet.has(pr)) wmSet.add(cp);
              return cp;
            }),
          });
          nodes[nIdx].mesh = nm;
          clonedMesh.set(nIdx, nm);
          meshRefs.set(mIdx0, meshRefs.get(mIdx0)! - 1);
          credits.set(nm, 0);
        }
        mIdx = nm;
        if (pi0 >= 0) prim = meshes[nm].primitives[pi0];
      }
      const pi = prim.attributes.POSITION, ni = prim.attributes.NORMAL, ii = prim.indices;
      const origV = accessors[pi].count;
      const cr = credits.get(mIdx) ?? (meshes[mIdx].primitives.every((pr: unknown) => wmSet.has(pr)) ? origV : 0);
      const mult = 1 + (prim.targets?.length || 0);
      const maxAllowed = Math.floor(Math.max(0, securityLimits.maxVertices - totalVertices) / mult) + cr;
      const nSt = ni !== undefined && accessors[ni].componentType === 5120 ? 4 : 3;
      const iCt = ii !== undefined ? accessors[ii].componentType : 0;
      const res = projectWorldMetricPrimitive(
        view(pi, Float32Array, 3),
        ni !== undefined ? (nSt === 4 ? view(ni, Int8Array, 4) : view(ni, Float32Array, 3)) : null,
        ii !== undefined ? (iCt === 5125 ? view(ii, Uint32Array, 1) : iCt === 5121 ? view(ii, Uint8Array, 1) : view(ii, Uint16Array, 1)) : null,
        0, origV, wmWorlds[nIdx]!, wmDyn[nIdx] === 1, sp, nSt, maxAllowed,
      );
      if (res.remap) {
        const used = Math.min(cr, res.vertexCount);
        credits.set(mIdx, cr - used);
        const extra = (res.vertexCount - used) * mult;
        if (extra > 0 && (totalVertices += extra) > securityLimits.maxVertices) {
          throw new Error(`Scene exceeds maximum allowed vertices (${totalVertices}/${securityLimits.maxVertices})`);
        }
        // Drop stale TANGENT on re-projected TEXCOORD_0 (glTF 2.0 clients derive MikkTSpace tangents).
        prim.attributes = remapMap(prim.attributes, res.remap, true);
        prim.indices = addAccessor(res.indices!, 'SCALAR', 34963, res.vertexCount > 65535 ? 5125 : 5123, res.indices!.length);
        if (prim.targets) prim.targets = prim.targets.map((tg: Record<string, number>) => remapMap(tg, res.remap!, false));
        replacedAny = true;
      } else {
        credits.set(mIdx, 0);
        if (prim.attributes.TEXCOORD_0 !== undefined || prim.attributes.TANGENT !== undefined) {
          delete prim.attributes.TANGENT;
          replacedAny = true;
        }
      }
      prim.attributes.TEXCOORD_0 = addAccessor(res.uvs, 'VEC2', 34962, 5126, res.vertexCount);
    }
    // Compact superseded accessors/bufferViews so seam splitting leaves 0 dead bytes.
    if (replacedAny) {
      const visitAcc = (fn: (ai: number) => number) => {
        for (const gm of meshes) for (const pr of gm.primitives || []) {
          for (const k in pr.attributes) pr.attributes[k] = fn(pr.attributes[k]);
          if (pr.indices !== undefined) pr.indices = fn(pr.indices);
          for (const tg of pr.targets || []) for (const k in tg) tg[k] = fn(tg[k]);
        }
        for (const nd of nodes) {
          const ia = nd.extensions?.EXT_mesh_gpu_instancing?.attributes;
          if (ia) for (const k in ia) ia[k] = fn(ia[k]);
        }
        for (const sk of skins) if (sk.inverseBindMatrices !== undefined) sk.inverseBindMatrices = fn(sk.inverseBindMatrices);
        for (const an of gltfAnimations) for (const sm of an.samplers || []) { sm.input = fn(sm.input); sm.output = fn(sm.output); }
      };
      const usedA = new Uint8Array(accessors.length);
      visitAcc((ai) => { usedA[ai] = 1; return ai; });
      const aMap = new Int32Array(accessors.length).fill(-1);
      const keptA: any[] = [];
      for (let i = 0; i < accessors.length; i++) if (usedA[i]) { aMap[i] = keptA.length; keptA.push(accessors[i]); }
      if (keptA.length < accessors.length) {
        visitAcc((ai) => aMap[ai]!);
        accessors.length = 0; accessors.push(...keptA);
        const usedBv = new Uint8Array(bufferViews.length);
        for (const a of accessors) usedBv[a.bufferView] = 1;
        for (const im of images) if (typeof im.bufferView === 'number') usedBv[im.bufferView] = 1;
        const bvMap = new Int32Array(bufferViews.length).fill(-1);
        const keptBv: any[] = [];
        let newOff = 0;
        for (let i = 0; i < bufferViews.length; i++) if (usedBv[i]) {
          bvMap[i] = keptBv.length;
          keptBv.push({...bufferViews[i], byteOffset: newOff});
          newOff += align4(bufferViews[i].byteLength);
        }
        const packed = new Uint8Array(newOff);
        for (let i = 0; i < bufferViews.length; i++) if (bvMap[i]! >= 0) {
          const ob = bufferViews[i];
          packed.set(binBuf.subarray(ob.byteOffset, ob.byteOffset + ob.byteLength), keptBv[bvMap[i]!]!.byteOffset);
        }
        for (const a of accessors) a.bufferView = bvMap[a.bufferView]!;
        for (const im of images) if (typeof im.bufferView === 'number') im.bufferView = bvMap[im.bufferView]!;
        bufferViews.length = 0; bufferViews.push(...keptBv);
        binBuf = packed; byteOffset = newOff;
      }
    }
  }

  const audioClips: Array<{uri: string}> = [];
  const audioSources: Array<Record<string, unknown>> = [];
  const audioEmitters: Array<Record<string, unknown>> = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const parsedAe = readAudioEmitter(node.extras?.xr);
    if (!parsedAe) continue;
    const {ae, src, preset, volume, loop, isGlobal} = parsedAe;
    const nodeName = node.name || `Node_${i}`;
    const sourceIdx = audioSources.length;
    audioSources.push({
      name: `${nodeName}_source`,
      gain: volume,
      loop,
      autoPlay: typeof ae.autoplay === 'boolean' ? ae.autoplay : true,
      ...(src !== undefined ? {audio: audioClips.push({uri: src}) - 1} : {}),
      ...(preset
        ? {extras: {preset, pitch: clampUsd(ae.pitch, 0.25, 4, 1)}}
        : {}),
    });
    const emitterIdx = audioEmitters.length;
    const refDistance = clampUsd(ae.refDistance, 0.05, 100, 1);
    const coneInnerDeg = clampUsd(ae.coneInnerAngle, 0, 360, 360);
    const coneOuterDeg = clampUsd(ae.coneOuterAngle, coneInnerDeg, 360, 360);
    audioEmitters.push({
      name: `${nodeName}_emitter`,
      type: isGlobal ? 'global' : 'positional',
      gain: volume,
      sources: [sourceIdx],
      ...(isGlobal
        ? {}
        : {
            positional: {
              distanceModel:
                ae.distanceModel === 'linear' ||
                ae.distanceModel === 'exponential'
                  ? ae.distanceModel
                  : 'inverse',
              refDistance,
              maxDistance: clampUsd(
                ae.maxDistance,
                refDistance,
                500,
                Math.max(refDistance, 25),
              ),
              rolloffFactor: clampUsd(ae.rolloffFactor, 0, 10, 1),
              coneInnerAngle: +((coneInnerDeg * Math.PI) / 180).toFixed(6),
              coneOuterAngle: +((coneOuterDeg * Math.PI) / 180).toFixed(6),
              coneOuterGain: clampUsd(ae.coneOuterGain, 0, 1, 0),
            },
          }),
    });
    node.extensions = {
      ...(node.extensions || {}),
      KHR_audio_emitter: {emitter: emitterIdx},
    };
    nodeExtensionsUsed.add('KHR_audio_emitter');
  }

  // If OrbitControls referenced a camera not attached as a child of `scene`,
  // emit an oriented glTF camera node so external glTF viewers honor its framing.
  if (
    activeOrbitControls?.camera &&
    typeof activeOrbitControls.camera === 'object' &&
    !seenObjs.has(activeOrbitControls.camera)
  ) {
    const camObj = activeOrbitControls.camera;
    const camIdx = pushGltfCamera(camObj);
    if (camIdx >= 0) {
      const camNode: Record<string, unknown> = {
        name:
          typeof camObj.name === 'string' && camObj.name.trim()
            ? camObj.name
            : 'Camera',
        camera: camIdx,
      };
      const cpx = finUsd(camObj.position?.x, 0);
      const cpy = finUsd(camObj.position?.y, 0);
      const cpz = finUsd(camObj.position?.z, 0);
      if (cpx !== 0 || cpy !== 0 || cpz !== 0) {
        camNode.translation = [cpx, cpy, cpz];
      }
      let qx = Number(camObj.quaternion?.x ?? 0);
      let qy = Number(camObj.quaternion?.y ?? 0);
      let qz = Number(camObj.quaternion?.z ?? 0);
      let qw = Number(camObj.quaternion?.w ?? 1);
      const qLen = Math.hypot(qx, qy, qz, qw);
      if (Number.isFinite(qLen) && qLen > 1e-8) {
        qx /= qLen;
        qy /= qLen;
        qz /= qLen;
        qw /= qLen;
      } else {
        qx = 0;
        qy = 0;
        qz = 0;
        qw = 1;
      }
      if (
        Math.abs(qx) > 1e-6 ||
        Math.abs(qy) > 1e-6 ||
        Math.abs(qz) > 1e-6 ||
        Math.abs(qw - 1) > 1e-6
      ) {
        camNode.rotation = [qx, qy, qz, qw];
      }
      const camNodeIdx = nodes.length;
      nodes.push(camNode);
      rootNodeIndices.push(camNodeIdx);
    }
  }

  const envIntensity = finUsd(scene.environmentIntensity, 1);
  const aoBaked = Boolean(
    (scene as {userData?: {__tlAOBaked?: boolean}}).userData?.__tlAOBaked,
  );
  const rawSceneMoods = (scene as {userData?: {xr?: {moods?: unknown}}}).userData?.xr?.moods;
  const parsedMoods = parseMoodCatalog(rawSceneMoods);
  const hasSceneMoods = Object.keys(parsedMoods).length > 0;

  // Harvest lossless scene-level cameraOptions (OrbitControls + explicit userData)
  // and scene-level bloom (EffectComposer/UnrealBloomPass + explicit userData.xr.bloom).
  const sceneExtras: Record<string, unknown> = {};
  if (Array.isArray((scene as {userData?: {bookmarks?: unknown[]}}).userData?.bookmarks)) {
    sceneExtras.bookmarks = (scene as {userData?: {bookmarks?: unknown[]}}).userData!.bookmarks;
  }
  const explicitCamOpts = (
    scene as {userData?: {threeLive?: {cameraOptions?: Record<string, unknown>}}}
  ).userData?.threeLive?.cameraOptions;
  const harvestedCamOpts = activeOrbitControls
    ? activeOrbitControls.toCameraOptionsExtra()
    : undefined;
  const mergedCamOpts: SceneCameraOptionsExtra = {};
  const applyCamOptObj = (src: Record<string, unknown> | undefined) => {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return;
    if (typeof src.cameraTarget === 'string' && src.cameraTarget.trim()) {
      mergedCamOpts.cameraTarget = src.cameraTarget.trim();
    }
    if (typeof src.minCameraOrbit === 'string' && src.minCameraOrbit.trim()) {
      mergedCamOpts.minCameraOrbit = src.minCameraOrbit.trim();
    }
    if (typeof src.maxCameraOrbit === 'string' && src.maxCameraOrbit.trim()) {
      mergedCamOpts.maxCameraOrbit = src.maxCameraOrbit.trim();
    }
    if (typeof src.autoRotate === 'boolean') {
      mergedCamOpts.autoRotate = src.autoRotate;
    }
    if (typeof src.rotationPerSecond === 'string' && src.rotationPerSecond.trim()) {
      mergedCamOpts.rotationPerSecond = src.rotationPerSecond.trim();
    }
    if (typeof src.cameraControls === 'boolean') {
      mergedCamOpts.cameraControls = src.cameraControls;
    }
    if (typeof src.disablePan === 'boolean') {
      mergedCamOpts.disablePan = src.disablePan;
    }
    if (typeof src.disableZoom === 'boolean') {
      mergedCamOpts.disableZoom = src.disableZoom;
    }
  };
  applyCamOptObj(harvestedCamOpts as Record<string, unknown> | undefined);
  applyCamOptObj(explicitCamOpts);
  if (Object.keys(mergedCamOpts).length > 0) {
    sceneExtras.threeLive = {cameraOptions: mergedCamOpts};
  }

  const rawSceneBloom = (
    scene as {userData?: {xr?: {bloom?: unknown}}}
  ).userData?.xr?.bloom;
  let normalizedSceneBloom: {
    enabled: true;
    strength: number;
    threshold: number;
    radius: number;
  } | null = null;
  if (rawSceneBloom === true) {
    normalizedSceneBloom = {enabled: true, strength: 0.35, threshold: 0.85, radius: 0.4};
  } else if (typeof rawSceneBloom === 'number' && Number.isFinite(rawSceneBloom) && rawSceneBloom > 0) {
    normalizedSceneBloom = {
      enabled: true,
      strength: Math.min(5, rawSceneBloom),
      threshold: 0.85,
      radius: 0.4,
    };
  } else if (
    rawSceneBloom &&
    typeof rawSceneBloom === 'object' &&
    !Array.isArray(rawSceneBloom)
  ) {
    const br = rawSceneBloom as Record<string, unknown>;
    if (br.enabled !== false) {
      const s = Number(br.strength ?? br.intensity ?? 0.35);
      if (Number.isFinite(s) && s > 0) {
        const th = Number(br.threshold ?? 0.85);
        const rad = Number(br.radius ?? 0.4);
        normalizedSceneBloom = {
          enabled: true,
          strength: Math.max(0, Math.min(5, s)),
          threshold: Number.isFinite(th) ? Math.max(0, Math.min(4, th)) : 0.85,
          radius: Number.isFinite(rad) ? Math.max(0, Math.min(2, rad)) : 0.4,
        };
      }
    }
  }
  // tslint:disable-next-line:no-any
  const sxrIn = (scene as any).userData?.xr;
  // tslint:disable-next-line:no-any
  const tf = (scene as any).fog;
  const rf = sxrIn?.fog;
  let fogOut: Record<string, unknown> | undefined;
  const ah = rf?.autoMatchHorizon ? {autoMatchHorizon: true} : {};
  const clampN = (v: unknown, lo: number, hi: number, fb: number): number =>
    Math.max(lo, Math.min(hi, finUsd(v, fb)));
  const isPlain = (v: unknown): v is Record<string, unknown> =>
    Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  if (tf?.isFog || tf?.isFogExp2) {
    const color = tf.color?.getHexString ? '#' + String(tf.color.getHexString()).toLowerCase() : '#dbe8f2';
    if (tf.isFogExp2) {
      fogOut = {type: 'exp2', color, density: clampN(tf.density, 0, 10, 0.01), ...ah};
    } else {
      const near = clampN(tf.near, 0, 1e6, 10);
      fogOut = {
        type: 'linear',
        color,
        near,
        far: Math.max(near + 0.01, clampN(tf.far, 0, 1e6, Math.max(near + 1, 100))),
        ...ah,
      };
    }
  } else if (isPlain(rf) && (rf.type === 'linear' || rf.type === 'exp2')) {
    fogOut = {...rf};
    if (rf.type === 'exp2') {
      if (rf.density !== undefined) fogOut.density = clampN(rf.density, 0, 10, 0.01);
    } else {
      const near = rf.near !== undefined ? clampN(rf.near, 0, 1e6, 10) : undefined;
      if (near !== undefined) fogOut.near = near;
      if (rf.far !== undefined) {
        fogOut.far = Math.max((near ?? 0) + 0.01, clampN(rf.far, 0, 1e6, 100));
      }
    }
  }
  const rs = sxrIn?.sky;
  const skyOut = typeof rs === 'string' ? {mode: rs} : isPlain(rs) ? {...rs} : undefined;
  const rsol = sxrIn?.solar;
  const solarOut =
    isPlain(rsol) && typeof rsol.latitude === 'number' && Number.isFinite(rsol.latitude)
      ? {...rsol}
      : undefined;
  const sxrOut: Record<string, unknown> = {
    ...(normalizedSceneBloom ? {bloom: normalizedSceneBloom} : {}),
    ...(fogOut ? {fog: fogOut} : {}),
    ...(skyOut ? {sky: skyOut} : {}),
    ...(solarOut ? {solar: solarOut} : {}),
  };
  if (Object.keys(sxrOut).length > 0) sceneExtras.xr = sxrOut;

  if (autoLmTexCoords.length > 0) {
    const matsWithUv1 = new Set<number>();
    for (const gm of meshes) {
      for (const pr of gm?.primitives || []) {
        if (pr?.attributes?.TEXCOORD_1 === undefined) continue;
        if (typeof pr.material === 'number') matsWithUv1.add(pr.material);
        const mappings = pr.extensions?.KHR_materials_variants?.mappings;
        if (Array.isArray(mappings)) {
          for (const mp of mappings) {
            if (typeof mp?.material === 'number') matsWithUv1.add(mp.material);
          }
        }
      }
    }
    for (const item of autoLmTexCoords) {
      item.info.texCoord = matsWithUv1.has(item.matIdx) ? 1 : 0;
    }
  }

  const gltf: any = {
    asset: {
      version: '2.0',
      generator: 'ThreeLiveConvert',
      extras: {
        environmentIntensity: envIntensity,
        ...(lights.length > 0 ? {lights} : {}),
        ...(aoBaked ? {threeLiveAOBaked: true} : {}),
        ...(hasSceneMoods ? {xr: {moods: parsedMoods}} : {}),
      },
    },
    scenes: [
      {
        name: 'Scene',
        ...(rootNodeIndices.length > 0 ? {nodes: rootNodeIndices} : {}),
        ...(Object.keys(sceneExtras).length > 0 ? {extras: sceneExtras} : {}),
      },
    ],
    scene: 0,
    ...(nodes.length > 0 ? {nodes} : {}),
    ...(cameras.length > 0 ? {cameras} : {}),
    ...(skins.length > 0 ? {skins} : {}),
    ...(meshes.length > 0 ? {meshes} : {}),
    ...(materials.length > 0 ? {materials} : {}),
    ...(images.length > 0 ? {images} : {}),
    ...(samplers.length > 0 ? {samplers} : {}),
    ...(textures.length > 0 ? {textures} : {}),
    ...(accessors.length > 0 ? {accessors} : {}),
    ...(bufferViews.length > 0 ? {bufferViews} : {}),
    ...(byteOffset > 0 ? {buffers: [{byteLength: byteOffset}]} : {}),
    ...(gltfAnimations.length > 0 ? {animations: gltfAnimations} : {}),
    ...(interactivityExt || nodeExtensionsUsed.size > 0
      ? {
          extensionsUsed: [
            ...(interactivityExt ? ['KHR_interactivity'] : []),
            ...nodeExtensionsUsed,
          ],
        }
      : {}),
    ...(nodeExtensionsRequired.size > 0
      ? {extensionsRequired: [...nodeExtensionsRequired]}
      : {}),
    ...(interactivityExt ||
    variantNames.length > 0 ||
    audioEmitters.length > 0 ||
    khrLights.length > 0
      ? {
          extensions: {
            ...(interactivityExt ? {KHR_interactivity: interactivityExt} : {}),
            ...(variantNames.length > 0
              ? {
                  KHR_materials_variants: {
                    variants: variantNames.map((name) => ({name})),
                  },
                }
              : {}),
            ...(audioEmitters.length > 0
              ? {
                  KHR_audio_emitter: {
                    ...(audioClips.length > 0 ? {audio: audioClips} : {}),
                    sources: audioSources,
                    emitters: audioEmitters,
                  },
                }
              : {}),
            ...(khrLights.length > 0
              ? {KHR_lights_punctual: {lights: khrLights}}
              : {}),
          },
        }
      : {}),
  };

  const bin =
    byteOffset === binBuf.byteLength
      ? binBuf.buffer
      : binBuf.buffer.slice(0, byteOffset);

  return [
    {
      gltf,
      bin,
      lights,
      environmentIntensity: envIntensity,
      ...(rawImagesOut.length > 0 ? {rawImages: rawImagesOut} : {}),
    },
    nodeObjects,
  ];
}

export function encodeUtf8(str: string): Uint8Array {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    // tslint:disable-next-line:no-any
    const fn = (globalThis as any).__three_live_native_utf8_encode__;
    if (typeof fn === 'function') return fn(str);
  }
  return new TextEncoder().encode(str);
}

/**
 * Serializes a Three.js Scene into a binary glTF 2.0 (.glb) byte array.
 */
export function sceneToGLB(
  scene: Scene,
  options?: ConvertAnimOptions,
): Uint8Array {
  const canvas3d = sceneToCanvas3D(scene, options);
  // Base64 `data:image/*` URIs -> BIN-chunk bufferView images (~25% smaller).
  const embedded = embedGltfDataUriImages(canvas3d.gltf, new Uint8Array(canvas3d.bin));
  const gltf = embedded.gltf;
  const bin = embedded.bin;
  const jsonStr = JSON.stringify(gltf);
  const jsonBytes = encodeUtf8(jsonStr);
  const jsonPadding = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonPaddedLength = jsonBytes.byteLength + jsonPadding;
  const hasBin = bin.byteLength > 0;

  const totalLength =
    12 + 8 + jsonPaddedLength + (hasBin ? 8 + bin.byteLength : 0);
  if (totalLength > securityLimits.maxHeapBytes) {
    throw new Error(
      `GLB output size (${totalLength} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES (${securityLimits.maxHeapBytes})`,
    );
  }
  const glb = new Uint8Array(totalLength);
  const dv = new DataView(glb.buffer);

  // 12-byte GLB Header
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true); // version 2
  dv.setUint32(8, totalLength, true);

  // Chunk 0: JSON
  dv.setUint32(12, jsonPaddedLength, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  glb.set(jsonBytes, 20);
  for (let i = 0; i < jsonPadding; i++)
    glb[20 + jsonBytes.byteLength + i] = 0x20;

  // Chunk 1: BIN (omitted when empty per glTF 2.0 buffer.byteLength >= 1)
  if (hasBin) {
    const binHeaderOffset = 20 + jsonPaddedLength;
    dv.setUint32(binHeaderOffset, bin.byteLength, true);
    dv.setUint32(binHeaderOffset + 4, 0x004e4942, true); // "BIN\0"
    glb.set(new Uint8Array(bin), binHeaderOffset + 8);
  }

  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const stashFn = (globalThis as Record<string, unknown>)[
      '__three_live_native_stash_glb__'
    ];
    if (typeof stashFn === 'function') {
      (stashFn as (buf: Uint8Array) => void)(glb);
    }
  }

  return glb;
}

// =========================================================================
// 3. Direct Scene Graph Mesh Extraction for USDZ
// =========================================================================

export function extractMeshesFromScene(
  scene: Scene,
  options?: ConvertAnimOptions,
): USDAMeshData[] {
  // USDZ emits native `token visibility.timeSamples`; suppress portable scale-0 fallback so
  // linear `xformOp:scale.timeSamples` does not shrink invisible nodes before vanishing.
  const [glb, rawNodes] = serializeScene(scene, {
    visibilityScaleFallback: false,
    ...options,
    compileAnimateToGraph: false,
    // USDZ / QuickLook has no JS procedural runtime — always embed preset PNGs.
    proceduralTextures: 'embed',
  });
  return extractMeshesFromGLB(glb, rawNodes);
}

// =========================================================================
// 4. GLB Mesh Extraction for USDZ
// =========================================================================

/**
 * Extracts hierarchical node and mesh data from GLBData for USDA serialization.
 */
export function extractMeshesFromGLB(
  glb: GLBData,
  rawNodes?: Object3D[],
): USDAMeshData[] {
  const result: USDAMeshData[] = [];
  const gltf = glb.gltf;
  const meshoptDec = getSharedRegistry().decoders.get('meshopt');
  if (meshoptDec && typeof meshoptDec.decodeBufferViews === 'function') {
    meshoptDec.decodeBufferViews(gltf, glb);
  }
  const rawBin = glb.bin;
  const binBuffer: ArrayBuffer =
    rawBin instanceof ArrayBuffer
      ? rawBin
      : (rawBin as any).buffer.slice(
          (rawBin as any).byteOffset,
          (rawBin as any).byteOffset + (rawBin as any).byteLength,
        );

  const accessors = gltf.accessors || [];
  const bufferViews = gltf.bufferViews || [];
  const materials = gltf.materials || [];
  const meshes = gltf.meshes || [];
  const nodes = gltf.nodes || [];
  const gltfTextures = gltf.textures || [];
  const gltfImages = gltf.images || [];
  const gltfSamplers = gltf.samplers || [];
  const maxSceneNodes = securityLimits.maxMeshes * 4;
  if (nodes.length > maxSceneNodes) {
    throw new Error(
      `GLB node count (${nodes.length}) exceeds MAX_SCENE_NODES (${maxSceneNodes})`,
    );
  }
  if (meshes.length > securityLimits.maxMeshes) {
    throw new Error(
      `GLB mesh count (${meshes.length}) exceeds MAX_MESHES (${securityLimits.maxMeshes})`,
    );
  }
  if (gltfImages.length > securityLimits.maxTextures) {
    throw new Error(
      `GLB image count (${gltfImages.length}) exceeds MAX_TEXTURES (${securityLimits.maxTextures})`,
    );
  }
  let extractedMeshes = 0;
  let extractedVertices = 0;
  let extractedIndices = 0;
  const usedMatNames = new Set<string>();
  const matIdNames: string[] = materials.map((m: any, idx: number) =>
    uniqName(usedMatNames, sanitizeUsdIdentifier(m?.name, `Material_${idx}`)),
  );
  const imgCache = new Map<number, {file: string; data: Uint8Array} | null>();

  function decodeB64DataUri(uri: string): Uint8Array | null {
    if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
      const nativeDecode = (globalThis as any)
        .__three_live_native_decode_b64_image__;
      if (typeof nativeDecode === 'function') {
        return nativeDecode(uri) ?? null;
      }
    }
    const m =
      /^data:image\/(png|jpe?g)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(
        uri,
      );
    if (!m) return null;
    const clean = m[2].replace(/\s+/g, '');
    const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    const out = new Uint8Array(((clean.length * 3) >> 2) - pad);
    const b64v = (i: number) => {
      const c = clean.charCodeAt(i);
      return c > 96
        ? c - 71
        : c > 64
          ? c - 65
          : c > 47
            ? c + 4
            : c === 43
              ? 62
              : c === 47
                ? 63
                : 0;
    };
    let p = 0;
    for (let i = 0; i < clean.length; i += 4) {
      const n =
        (b64v(i) << 18) |
        (b64v(i + 1) << 12) |
        (b64v(i + 2) << 6) |
        b64v(i + 3);
      out[p++] = (n >> 16) & 255;
      if (p < out.length) out[p++] = (n >> 8) & 255;
      if (p < out.length) out[p++] = n & 255;
    }
    return out;
  }

  const warnedKtx2Fallback = new Set<number>();
  function resolveTex(
    info: any,
    scale?: [number, number, number, number],
    bias?: [number, number, number, number],
  ): USDAMeshTexture | undefined {
    const tIdx = info?.index;
    if (typeof tIdx !== 'number') return undefined;
    const tDef = gltfTextures[tIdx];
    const imgIdx = tDef?.source;
    if (typeof imgIdx !== 'number' || !gltfImages[imgIdx]) {
      const extSym =
        tDef?.extensions?.KHR_texture_basisu !== undefined
          ? 'KHR_texture_basisu'
          : tDef?.extensions?.EXT_texture_webp !== undefined
            ? 'EXT_texture_webp'
            : null;
      if (extSym !== null && !warnedKtx2Fallback.has(tIdx)) {
        warnedKtx2Fallback.add(tIdx);
        const fmtLabel = extSym === 'KHR_texture_basisu' ? 'KTX2' : 'WebP';
        lastConversionDiagnostics.push({
          code: 'TL114',
          severity: 'warning',
          symbol: extSym,
          message: `Texture ${tIdx} uses ${extSym} (${fmtLabel}) without a PNG/JPEG fallback source; USDZ / RealityKit will omit this texture.`,
          hint:
            extSym === 'KHR_texture_basisu'
              ? 'Attach tex.userData.fallbackRgba or tex.userData.fallbackDataUri to embed a portable PNG fallback alongside KTX2.'
              : 'Use --texture-format=png or --texture-format=jpeg when targeting USDZ / RealityKit.',
        });
      }
      return undefined;
    }
    let cached = imgCache.get(imgIdx);
    if (cached === undefined) {
      cached = null;
      const imgDef = gltfImages[imgIdx];
      let bytes: Uint8Array | null = null;
      if (typeof imgDef.bufferView === 'number') {
        const bv = bufferViews[imgDef.bufferView];
        const off = bv?.byteOffset || 0;
        const len = bv?.byteLength || 0;
        if (bv && len > 0 && off >= 0 && off + len <= binBuffer.byteLength) {
          bytes = new Uint8Array(binBuffer, off, len);
        }
      } else if (typeof imgDef.uri === 'string') {
        bytes = decodeB64DataUri(imgDef.uri);
      }
      if (bytes && bytes.byteLength > 0) {
        const isJpg =
          (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
          (!(bytes[0] === 0x89 && bytes[1] === 0x50) &&
            /jpe?g/i.test(imgDef.mimeType || imgDef.uri || ''));
        cached = {
          file: `texture_${imgIdx}.${isJpg ? 'jpg' : 'png'}`,
          data: bytes,
        };
      }
      imgCache.set(imgIdx, cached);
    }
    if (!cached) return undefined;
    const samp =
      typeof tDef.sampler === 'number' ? gltfSamplers[tDef.sampler] : undefined;
    const wrap = (w?: number): 'repeat' | 'clamp' | 'mirror' =>
      w === 33071 ? 'clamp' : w === 33648 ? 'mirror' : 'repeat';
    return {
      file: cached.file,
      data: cached.data,
      wrapS: wrap(samp?.wrapS),
      wrapT: wrap(samp?.wrapT),
      ...(scale ? {scale} : {}),
      ...(bias ? {bias} : {}),
    };
  }

  function compByteSize(componentType: number): number {
    switch (componentType) {
      case 5120:
      case 5121:
        return 1;
      case 5122:
      case 5123:
        return 2;
      case 5125:
      case 5126:
        return 4;
      default:
        throw new Error(
          `Unsupported glTF accessor componentType ${componentType}`,
        );
    }
  }

  function typeComps(typeName: string | undefined): number {
    switch (typeName) {
      case 'SCALAR':
        return 1;
      case 'VEC2':
        return 2;
      case 'VEC3':
        return 3;
      case 'VEC4':
      case 'MAT2':
        return 4;
      case 'MAT3':
        return 9;
      case 'MAT4':
        return 16;
      default:
        return 1;
    }
  }

  function getBufferSlice(accessorIndex: number): {
    acc: any;
    buffer: ArrayBuffer;
    byteOffset: number;
    byteLength: number;
  } {
    const acc = accessors[accessorIndex];
    if (!acc) throw new Error(`Accessor ${accessorIndex} not found`);
    const count = Math.floor(Number(acc.count ?? 0));
    if (!Number.isFinite(count) || count < 0 || count > securityLimits.maxIndices) {
      throw new Error(`Invalid accessor count ${acc.count}`);
    }
    const ct = Number(acc.componentType ?? 5126);
    const compBytes = compByteSize(ct);
    const elemSize = compBytes * typeComps(acc.type);
    const bv = bufferViews[acc.bufferView ?? 0];
    if (!bv) {
      throw new Error(
        `BufferView ${acc.bufferView ?? 0} for accessor ${accessorIndex} not found`,
      );
    }
    const bvOff = Number(bv.byteOffset ?? 0);
    const bvLen = Number(bv.byteLength ?? 0);
    const accOff = Number(acc.byteOffset ?? 0);
    const stride = bv.byteStride !== undefined ? Number(bv.byteStride) : elemSize;
    if (
      !Number.isFinite(stride) ||
      !Number.isFinite(bvOff) ||
      !Number.isFinite(accOff) ||
      !Number.isFinite(bvLen) ||
      stride < elemSize ||
      bvOff < 0 ||
      accOff < 0 ||
      bvLen < 0
    ) {
      throw new Error(`Invalid bufferView bounds on accessor ${accessorIndex}`);
    }
    const needed = count === 0 ? 0 : (count - 1) * stride + elemSize;
    if (
      accOff + needed > bvLen ||
      bvOff + accOff + needed > binBuffer.byteLength
    ) {
      throw new Error(
        `Accessor ${accessorIndex} exceeds GLB BIN buffer bounds`,
      );
    }
    if (count === 0) {
      return {acc, buffer: new ArrayBuffer(0), byteOffset: 0, byteLength: 0};
    }
    const byteLength = count * elemSize;
    if (stride !== elemSize) {
      const packed = new Uint8Array(byteLength);
      const src = new Uint8Array(binBuffer, bvOff + accOff, needed);
      for (let i = 0; i < count; i++) {
        packed.set(
          src.subarray(i * stride, i * stride + elemSize),
          i * elemSize,
        );
      }
      return {acc, buffer: packed.buffer, byteOffset: 0, byteLength};
    }
    const rawOff = bvOff + accOff;
    if (rawOff % compBytes === 0) {
      return {acc, buffer: binBuffer, byteOffset: rawOff, byteLength};
    }
    return {
      acc,
      buffer: binBuffer.slice(rawOff, rawOff + byteLength),
      byteOffset: 0,
      byteLength,
    };
  }

  function decodeFloatAccessor(
    accessorIndex: number,
    comps: number,
  ): {acc: any; values: Float32Array} {
    const {acc, buffer, byteOffset} = getBufferSlice(accessorIndex);
    if (typeComps(acc.type) !== comps) {
      throw new Error(
        `Accessor ${accessorIndex} has type ${acc.type} (expected ${comps} components)`,
      );
    }
    const count = Math.floor(Number(acc.count ?? 0));
    const total = count * comps;
    const ct = Number(acc.componentType ?? 5126);
    if (ct === 5126) {
      return {acc, values: new Float32Array(buffer, byteOffset, total)};
    }
    const norm = acc.normalized === true;
    const out = new Float32Array(total);
    if (ct === 5120) {
      const src = new Int8Array(buffer, byteOffset, total);
      for (let i = 0; i < total; i++) {
        out[i] = norm ? Math.max(-1, src[i]! / 127) : src[i]!;
      }
    } else if (ct === 5121) {
      const src = new Uint8Array(buffer, byteOffset, total);
      for (let i = 0; i < total; i++) {
        out[i] = norm ? src[i]! / 255 : src[i]!;
      }
    } else if (ct === 5122) {
      const src = new Int16Array(buffer, byteOffset, total);
      for (let i = 0; i < total; i++) {
        out[i] = norm ? Math.max(-1, src[i]! / 32767) : src[i]!;
      }
    } else if (ct === 5123) {
      const src = new Uint16Array(buffer, byteOffset, total);
      for (let i = 0; i < total; i++) {
        out[i] = norm ? src[i]! / 65535 : src[i]!;
      }
    } else if (ct === 5125) {
      const src = new Uint32Array(buffer, byteOffset, total);
      for (let i = 0; i < total; i++) out[i] = src[i]!;
    }
    return {acc, values: out};
  }

  interface CachedExtractedPrim {
    suffix: string;
    vCount: number;
    iCount: number;
    base: Omit<USDAMeshData, 'name' | 'xrTraits' | 'invisible'>;
  }
  const extractedPrimCache = new Map<number, CachedExtractedPrim[]>();

  function extractPrimitives(
    meshIdx: number,
    instanceName: string,
    nodeXr?: XRMeshTraits,
    invisible?: boolean,
  ): USDAMeshData[] {
    const out: USDAMeshData[] = [];
    const mesh = meshes[meshIdx];
    if (!mesh) return out;
    const xrTraits = nodeXr || mesh.extras?.xr;
    const cached = extractedPrimCache.get(meshIdx);
    if (cached) {
      for (let ci = 0; ci < cached.length; ci++) {
        const entry = cached[ci]!;
        if (++extractedMeshes > securityLimits.maxMeshes) {
          throw new Error(
            `GLB exceeds maximum allowed primitives (${extractedMeshes}/${securityLimits.maxMeshes})`,
          );
        }
        extractedVertices += entry.vCount;
        if (extractedVertices > securityLimits.maxVertices) {
          throw new Error(
            `GLB exceeds maximum allowed vertices (${extractedVertices}/${securityLimits.maxVertices})`,
          );
        }
        if (entry.iCount > 0) {
          extractedIndices += entry.iCount;
          if (extractedIndices > securityLimits.maxIndices) {
            throw new Error(
              `GLB exceeds maximum allowed indices (${extractedIndices}/${securityLimits.maxIndices})`,
            );
          }
        }
        out.push({
          ...entry.base,
          name: entry.suffix ? `${instanceName}${entry.suffix}` : instanceName,
          xrTraits,
          ...(invisible ? {invisible: true} : {}),
        });
      }
      return out;
    }
    const toCache: CachedExtractedPrim[] = [];
    const prims = mesh.primitives || [];
    for (let pIdx = 0; pIdx < prims.length; pIdx++) {
      const prim = prims[pIdx];
      const posAccIdx = prim.attributes?.POSITION;
      if (posAccIdx === undefined) continue;

      if (++extractedMeshes > securityLimits.maxMeshes) {
        throw new Error(
          `GLB exceeds maximum allowed primitives (${extractedMeshes}/${securityLimits.maxMeshes})`,
        );
      }
      const {acc: posAcc, values: positions} = decodeFloatAccessor(posAccIdx, 3);
      extractedVertices += posAcc.count;
      if (extractedVertices > securityLimits.maxVertices) {
        throw new Error(
          `GLB exceeds maximum allowed vertices (${extractedVertices}/${securityLimits.maxVertices})`,
        );
      }

      let normals: Float32Array | undefined;
      const normAccIdx = prim.attributes?.NORMAL;
      if (normAccIdx !== undefined) {
        const {acc: normAcc, values: rawNormals} = decodeFloatAccessor(
          normAccIdx,
          3,
        );
        const nCount = normAcc.count;
        const natNorm = callNativeSanitizeF32(rawNormals, nCount, 3, 4);
        if (natNorm) {
          normals =
            natNorm[0] === 0
              ? rawNormals
              : natNorm.subarray(8, 8 + nCount * 3);
        } else {
          normals = new Float32Array(rawNormals.length);
          for (let i = 0; i < nCount; i++) {
            const b = i * 3;
            const nx = rawNormals[b]!;
            const ny = rawNormals[b + 1]!;
            const nz = rawNormals[b + 2]!;
            const len = Math.hypot(nx, ny, nz) || 1;
            normals[b] = nx / len;
            normals[b + 1] = ny / len;
            normals[b + 2] = nz / len;
          }
        }
      }

      let uvs: Float32Array | undefined;
      const uvAccIdx = prim.attributes?.TEXCOORD_0;
      if (uvAccIdx !== undefined) {
        const {values: decodedUvs} = decodeFloatAccessor(uvAccIdx, 2);
        uvs = decodedUvs;
        // USD has one `st` primvar per mesh, so bake the material's
        // `KHR_texture_transform` into it (same rule as `ThreeView`).
        const uvXform = materialTextureTransform(materials[prim.material]);
        if (uvXform) {
          uvs = uvs.slice();
          applyTextureTransform(uvs, uvXform);
        }
      }

      let uvs1: Float32Array | undefined;
      const uv1AccIdx = prim.attributes?.TEXCOORD_1;
      if (uv1AccIdx !== undefined) {
        const {values: decodedUvs1} = decodeFloatAccessor(uv1AccIdx, 2);
        uvs1 = decodedUvs1;
        const lmXform = materialTextureTransform(
          materials[prim.material]?.extensions?.MOZ_lightmap,
        );
        if (lmXform) {
          uvs1 = uvs1.slice();
          applyTextureTransform(uvs1, lmXform);
        }
      }

      let colors: Float32Array | undefined;
      const colAccIdx = prim.attributes?.COLOR_0;
      if (colAccIdx !== undefined) {
        const {acc: colAcc, buffer: colBuf, byteOffset: colOff} =
          getBufferSlice(colAccIdx);
        const comps = colAcc.type === 'VEC4' ? 4 : 3;
        const vCount = Math.min(posAcc.count, Number(colAcc.count ?? 0));
        if (vCount > 0) {
          const ct = colAcc.componentType ?? 5126;
          if (ct === 5121 || ct === 5123) {
            const raw =
              ct === 5121
                ? new Uint8Array(colBuf, colOff, vCount * comps)
                : new Uint16Array(colBuf, colOff, vCount * comps);
            const s =
              colAcc.normalized === false
                ? 1
                : ct === 5121
                  ? 1 / 255
                  : 1 / 65535;
            colors = new Float32Array(vCount * 3);
            for (let i = 0, o = 0, r = 0; i < vCount; i++, o += 3, r += comps) {
              colors[o] = raw[r]! * s;
              colors[o + 1] = raw[r + 1]! * s;
              colors[o + 2] = raw[r + 2]! * s;
            }
          } else {
            const raw = new Float32Array(colBuf, colOff, vCount * comps);
            const natCol =
              comps === 3 ? callNativeSanitizeF32(raw, vCount, 3, 3) : null;
            if (natCol) {
              colors =
                natCol[0] === 0 ? raw : natCol.subarray(8, 8 + vCount * 3);
            } else {
              colors = new Float32Array(vCount * 3);
              for (
                let i = 0, o = 0, r = 0;
                i < vCount;
                i++, o += 3, r += comps
              ) {
                const c0 = raw[r]!;
                const c1 = raw[r + 1]!;
                const c2 = raw[r + 2]!;
                colors[o] = c0 - c0 === 0 ? c0 : 1;
                colors[o + 1] = c1 - c1 === 0 ? c1 : 1;
                colors[o + 2] = c2 - c2 === 0 ? c2 : 1;
              }
            }
          }
        }
      }

      let indices: Uint16Array | Uint32Array;
      let countedIdx = 0;
      if (prim.indices !== undefined) {
        const {acc: idxAcc, buffer: idxBuf, byteOffset: idxOff} =
          getBufferSlice(prim.indices);
        countedIdx = idxAcc.count;
        extractedIndices += countedIdx;
        if (extractedIndices > securityLimits.maxIndices) {
          throw new Error(
            `GLB exceeds maximum allowed indices (${extractedIndices}/${securityLimits.maxIndices})`,
          );
        }
        indices =
          idxAcc.componentType === 5125
            ? new Uint32Array(idxBuf, idxOff, countedIdx)
            : idxAcc.componentType === 5121
              ? Uint16Array.from(new Uint8Array(idxBuf, idxOff, countedIdx))
              : new Uint16Array(idxBuf, idxOff, countedIdx);
        // Validate on the host: the sandbox worker's own index checks are not
        // a trust boundary, and out-of-range indices are invalid glTF that
        // would otherwise be written verbatim into USDA faceVertexIndices.
        const vertexCount = posAcc.count;
        if (
          callNativeValidateIndices(indices, indices.length, vertexCount) ===
          0xffffffff
        ) {
          for (let i = 0; i < indices.length; i++) {
            const idx = indices[i]!;
            if (idx >= vertexCount) {
              throw new Error(
                `SecurityError: Index buffer value (${idx}) out of vertex ` +
                  `bounds [0, ${vertexCount}).`,
              );
            }
          }
        }
      } else {
        const vCount = posAcc.count;
        indices =
          vCount > 65535 ? new Uint32Array(vCount) : new Uint16Array(vCount);
        for (let i = 0; i < vCount; i++) indices[i] = i;
      }

      let materialName = 'DefaultMaterial';
      let color: [number, number, number] = [1, 1, 1];
      let roughness = 0.5;
      let metallic = 0.0;
      let clearcoat = 0.0;
      let clearcoatRoughness = 0.0;
      let ior = 1.5;
      let opacity = 1.0;
      let emissiveColor: [number, number, number] = [0, 0, 0];
      let textures: Array<USDAMeshTexture | undefined> | undefined;
      let lightMapMeta: USDALightMapMeta | undefined;
      // tslint:disable-next-line:no-any glTF material extensions object.
      let ext: Record<string, any> = {};
      let tslGraph: unknown;

      if (prim.material !== undefined && materials[prim.material]) {
        const mat = materials[prim.material];
        tslGraph = mat.extras?.tsl;
        materialName = matIdNames[prim.material] || `Material_${prim.material}`;
        const pbr = mat.pbrMetallicRoughness || {};
        const rgb3 = (
          a: unknown,
          fb: [number, number, number],
        ): [number, number, number] =>
          Array.isArray(a) && a.length >= 3 ? [a[0], a[1], a[2]] : fb;
        color = rgb3(pbr.baseColorFactor, [1, 1, 1]);
        const baseOp =
          Array.isArray(pbr.baseColorFactor) &&
          typeof pbr.baseColorFactor[3] === 'number'
            ? pbr.baseColorFactor[3]
            : 1;
        const hasColorScale =
          color[0] !== 1 || color[1] !== 1 || color[2] !== 1 || baseOp !== 1;
        const dt = resolveTex(
          pbr.baseColorTexture,
          hasColorScale ? [color[0], color[1], color[2], baseOp] : undefined,
        );
        const avgColor = mat.extras?.avgColor;
        if (!dt && Array.isArray(avgColor) && avgColor.length >= 3) {
          color = [
            color[0] * avgColor[0],
            color[1] * avgColor[1],
            color[2] * avgColor[2],
          ];
        }
        if (typeof pbr.roughnessFactor === 'number')
          roughness = pbr.roughnessFactor;
        if (typeof pbr.metallicFactor === 'number')
          metallic = pbr.metallicFactor;
        const rf =
          typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 1;
        const mf =
          typeof pbr.metallicFactor === 'number' ? pbr.metallicFactor : 1;
        const mrt = resolveTex(
          pbr.metallicRoughnessTexture,
          rf !== 1 || mf !== 1 ? [1, rf, mf, 1] : undefined,
        );
        const rawEmissive = rgb3(mat.emissiveFactor, [0, 0, 0]);
        const staticEmStr =
          typeof mat.extensions?.KHR_materials_emissive_strength?.emissiveStrength === 'number'
            ? Math.max(0, mat.extensions.KHR_materials_emissive_strength.emissiveStrength)
            : 1;
        emissiveColor = [
          rawEmissive[0] * staticEmStr,
          rawEmissive[1] * staticEmStr,
          rawEmissive[2] * staticEmStr,
        ];
        const hasEmissive =
          emissiveColor[0] > 0 || emissiveColor[1] > 0 || emissiveColor[2] > 0;
        const emScale: [number, number, number, number] | undefined =
          hasEmissive &&
          (emissiveColor[0] !== 1 ||
            emissiveColor[1] !== 1 ||
            emissiveColor[2] !== 1)
            ? [emissiveColor[0], emissiveColor[1], emissiveColor[2], 1]
            : undefined;
        const et = resolveTex(mat.emissiveTexture, emScale);
        const ns =
          typeof mat.normalTexture?.scale === 'number'
            ? mat.normalTexture.scale
            : 1;
        const nt = resolveTex(
          mat.normalTexture,
          [2 * ns, 2 * ns, 2, 1],
          [-ns, -ns, -1, 0],
        );
        const os =
          typeof mat.occlusionTexture?.strength === 'number'
            ? mat.occlusionTexture.strength
            : 1;
        const ot =
          os !== 1
            ? resolveTex(
                mat.occlusionTexture,
                [os, os, os, 1],
                [1 - os, 1 - os, 1 - os, 0],
              )
            : resolveTex(mat.occlusionTexture);
        const lmDef = mat.extensions?.MOZ_lightmap;
        const hasUv1Usd = Boolean(uvs1);
        let lt: USDAMeshTexture | undefined;
        if (typeof lmDef?.index === 'number') {
          const lmInt = resolveLightmapIntensity(lmDef);
          const lmTc = resolveLightmapTexCoord(lmDef, hasUv1Usd);
          const k = lmInt * Math.max(0, 1 - metallic);
          const sc: [number, number, number, number] = [k * color[0], k * color[1], k * color[2], 1];
          lt = resolveTex(lmDef, sc[0] !== 1 || sc[1] !== 1 || sc[2] !== 1 ? sc : undefined);
          if (lt) {
            lt.texCoord = lmTc;
            lightMapMeta = {file: lt.file, intensity: lmInt, texCoord: lmTc};
          }
        }
        const extraMoodTex: USDAMeshTexture[] = [];
        const moodsMeta: Record<string, {file: string; intensity: number; texCoord: number}> = Object.create(null);
        for (const [mName, mDef] of lightmapMoodEntries(mat.extras?.xr?.lightMapMoods)) {
          const mt = resolveTex(mDef);
          if (!mt) continue;
          moodsMeta[mName] = {
            file: mt.file,
            intensity: resolveLightmapIntensity(mDef, lightMapMeta?.intensity ?? 1),
            texCoord: resolveLightmapTexCoord(mDef, hasUv1Usd),
          };
          extraMoodTex.push(mt);
        }
        if (extraMoodTex.length) {
          if (lightMapMeta) {
            lightMapMeta.moods = moodsMeta;
          } else {
            lightMapMeta = {
              file: '',
              intensity: 1,
              texCoord: hasUv1Usd ? 1 : 0,
              moods: moodsMeta,
            };
          }
        }
        if (dt || mrt || nt || et || ot || lt || extraMoodTex.length) {
          textures = [dt, mrt, nt, et, ot, lt, ...extraMoodTex];
        }
        ext = mat.extensions || {};
        if (ext.KHR_materials_clearcoat) {
          clearcoat = ext.KHR_materials_clearcoat.clearcoatFactor ?? 0;
          clearcoatRoughness =
            ext.KHR_materials_clearcoat.clearcoatRoughnessFactor ?? 0;
        }
        if (typeof ext.KHR_materials_ior?.ior === 'number') {
          ior = ext.KHR_materials_ior.ior;
        }
        opacity =
          baseOp *
          (1 - (ext.KHR_materials_transmission?.transmissionFactor ?? 0));
      }

      if (colors) {
        const cr = color[0];
        const cg = color[1];
        const cb = color[2];
        if (cr !== 1 || cg !== 1 || cb !== 1) {
          const dst =
            colors.buffer === binBuffer
              ? new Float32Array(colors.length)
              : colors;
          for (let i = 0; i < colors.length; i += 3) {
            dst[i] = colors[i]! * cr;
            dst[i + 1] = colors[i + 1]! * cg;
            dst[i + 2] = colors[i + 2]! * cb;
          }
          colors = dst;
        }
        if (!textures?.[0]) {
          materialName = `${materialName}_vc`;
        }
      }

      let morphTargets: USDAMorphTarget[] | undefined;
      let morphWeights: number[] | undefined;
      if (Array.isArray(prim.targets) && prim.targets.length > 0) {
        const cap = Math.min(MAX_MORPH_TARGETS_PER_MESH, prim.targets.length);
        const built: USDAMorphTarget[] = [];
        for (let ti = 0; ti < cap; ti++) {
          const tgt = prim.targets[ti];
          if (!tgt || tgt.POSITION === undefined) continue;
          const {acc: mpAcc, buffer: mpBuf, byteOffset: mpOff} =
            getBufferSlice(tgt.POSITION);
          if (mpAcc.count !== posAcc.count) continue;
          const offsets = new Float32Array(mpBuf, mpOff, mpAcc.count * 3);
          let normalOffsets: Float32Array | undefined;
          if (tgt.NORMAL !== undefined) {
            const {acc: mnAcc, buffer: mnBuf, byteOffset: mnOff} =
              getBufferSlice(tgt.NORMAL);
            if (mnAcc.count === posAcc.count) {
              normalOffsets = new Float32Array(mnBuf, mnOff, mnAcc.count * 3);
            }
          }
          built.push({
            name: `Morph_${ti}`,
            offsets,
            ...(normalOffsets ? {normalOffsets} : {}),
          });
        }
        if (built.length > 0) {
          morphTargets = built;
          const rawW = mesh.weights;
          morphWeights = built.map((_, idx) =>
            Array.isArray(rawW) ? finUsd(rawW[idx], 0) : 0,
          );
        }
      }

      let jointIndices: Uint16Array | undefined;
      let jointWeights: Float32Array | undefined;
      if (
        prim.attributes?.JOINTS_0 !== undefined &&
        prim.attributes?.WEIGHTS_0 !== undefined
      ) {
        const readJointWeightSet = (jIdxAttr: number, wIdxAttr: number) => {
          const jAcc = accessors[jIdxAttr];
          const wAcc = accessors[wIdxAttr];
          if (
            !jAcc ||
            !wAcc ||
            jAcc.type !== 'VEC4' ||
            wAcc.type !== 'VEC4' ||
            (jAcc.componentType !== 5121 && jAcc.componentType !== 5123) ||
            (wAcc.componentType !== 5121 &&
              wAcc.componentType !== 5123 &&
              wAcc.componentType !== 5126)
          ) {
            return null;
          }
          const {buffer: jBuf, byteOffset: jOff, byteLength: jLen} =
            getBufferSlice(jIdxAttr);
          const {buffer: wBuf, byteOffset: wOff, byteLength: wLen} =
            getBufferSlice(wIdxAttr);
          const vCnt = Math.min(posAcc.count, Number(jAcc.count ?? 0), Number(wAcc.count ?? 0));
          const jElemBytes = jAcc.componentType === 5123 ? 8 : 4;
          const wElemBytes =
            wAcc.componentType === 5121 ? 4 : wAcc.componentType === 5123 ? 8 : 16;
          if (vCnt <= 0 || jLen < vCnt * jElemBytes || wLen < vCnt * wElemBytes) {
            return null;
          }
          const jRaw =
            jAcc.componentType === 5123
              ? new Uint16Array(jBuf, jOff, vCnt * 4)
              : new Uint8Array(jBuf, jOff, vCnt * 4);
          const wRaw =
            wAcc.componentType === 5121
              ? new Uint8Array(wBuf, wOff, vCnt * 4)
              : wAcc.componentType === 5123
                ? new Uint16Array(wBuf, wOff, vCnt * 4)
                : new Float32Array(wBuf, wOff, vCnt * 4);
          const wScale =
            wAcc.componentType === 5121
              ? 1 / 255
              : wAcc.componentType === 5123
                ? 1 / 65535
                : 1;
          return {vCnt, jRaw, wRaw, wScale};
        };
        const set0 = readJointWeightSet(prim.attributes.JOINTS_0, prim.attributes.WEIGHTS_0);
        if (set0) {
          const set1 =
            prim.attributes.JOINTS_1 !== undefined && prim.attributes.WEIGHTS_1 !== undefined
              ? readJointWeightSet(prim.attributes.JOINTS_1, prim.attributes.WEIGHTS_1)
              : null;
          const vCount = set0.vCnt;
          const jOut = new Uint16Array(vCount * 4);
          const wOut = new Float32Array(vCount * 4);
          const candJ = new Uint16Array(8);
          const candW = new Float32Array(8);
          for (let vi = 0; vi < vCount; vi++) {
            const base = vi * 4;
            if (set1 && vi < set1.vCnt) {
              // Pick top-4 influences across JOINTS_0/WEIGHTS_0 + JOINTS_1/WEIGHTS_1 and renormalize
              for (let k = 0; k < 4; k++) {
                candJ[k] = set0.jRaw[base + k]!;
                candW[k] = Math.max(0, finUsd(set0.wRaw[base + k]! * set0.wScale, 0));
                candJ[4 + k] = set1.jRaw[base + k]!;
                candW[4 + k] = Math.max(0, finUsd(set1.wRaw[base + k]! * set1.wScale, 0));
              }
              for (let k = 0; k < 4; k++) {
                let best = k;
                for (let m = k + 1; m < 8; m++) {
                  if (candW[m]! > candW[best]!) best = m;
                }
                if (best !== k) {
                  const tj = candJ[k]!; candJ[k] = candJ[best]!; candJ[best] = tj;
                  const tw = candW[k]!; candW[k] = candW[best]!; candW[best] = tw;
                }
                jOut[base + k] = candJ[k]!;
                wOut[base + k] = candW[k]!;
              }
            } else {
              for (let k = 0; k < 4; k++) {
                jOut[base + k] = set0.jRaw[base + k]!;
                wOut[base + k] = Math.max(0, finUsd(set0.wRaw[base + k]! * set0.wScale, 0));
              }
            }
            const sum = wOut[base]! + wOut[base + 1]! + wOut[base + 2]! + wOut[base + 3]!;
            if (sum > 1e-8) {
              const inv = 1 / sum;
              for (let k = 0; k < 4; k++) wOut[base + k] *= inv;
            } else {
              jOut[base] = 0;
              wOut[base] = 1;
            }
          }
          jointIndices = jOut;
          jointWeights = wOut;
        }
      }

      const matAnimForPrim =
        prim.material !== undefined ? matAnimByIndex.get(prim.material) : undefined;

      const suffix = prims.length > 1 ? `_p${pIdx}` : '';
      const base: Omit<USDAMeshData, 'name' | 'xrTraits' | 'invisible'> = {
        positions,
        indices,
        normals,
        uvs,
        ...(uvs1 ? {uvs1} : {}),
        ...(colors ? {colors} : {}),
        materialName,
        color,
        roughness,
        metallic,
        clearcoat,
        clearcoatRoughness,
        ior,
        opacity,
        emissiveColor,
        ...(textures ? {textures} : {}),
        ...(lightMapMeta ? {lightMapMeta} : {}),
        ...(tslGraph ? {tslGraph} : {}),
        ...(morphTargets ? {morphTargets, morphWeights} : {}),
        ...(jointIndices && jointWeights ? {jointIndices, jointWeights} : {}),
        ...(matAnimForPrim ? {materialAnim: matAnimForPrim} : {}),
      };
      toCache.push({suffix, vCount: posAcc.count, iCount: countedIdx, base});
      out.push({
        ...base,
        name: suffix ? `${instanceName}${suffix}` : instanceName,
        xrTraits,
        ...(invisible ? {invisible: true} : {}),
      });
    }
    extractedPrimCache.set(meshIdx, toCache);
    return out;
  }

  const matAnimByIndex = new Map<number, USDAMaterialTimeSamples>();
  const readVecTop = (aIdx: number | undefined, stride: number) => {
    if (aIdx === undefined) return null;
    const {acc, buffer, byteOffset} = getBufferSlice(aIdx);
    return new Float32Array(buffer, byteOffset, acc.count * stride);
  };
  const readSampledMatValues = (
    samp: any,
    stride: number,
  ): {times: number[]; vals: Float32Array} | null => {
    if (!samp || samp.input === undefined || samp.output === undefined) return null;
    const tBuf = readVecTop(samp.input, 1);
    const vBuf = readVecTop(samp.output, stride);
    if (!tBuf || !vBuf || tBuf.length === 0) return null;
    const isCubic = samp.interpolation === 'CUBICSPLINE';
    const n = tBuf.length;
    if (vBuf.length < n * stride * (isCubic ? 3 : 1)) return null;
    const out = isCubic ? new Float32Array(n * stride) : vBuf;
    if (isCubic) {
      for (let k = 0; k < n; k++) {
        const src = (k * 3 + 1) * stride;
        for (let c = 0; c < stride; c++) out[k * stride + c] = vBuf[src + c]!;
      }
    }
    return {times: Array.from(tBuf), vals: out};
  };
  const anim0Top = gltf.animations?.[0];
  const matEmissiveStrByIdx = new Map<number, {times: number[]; values: number[]}>();
  if (
    anim0Top &&
    Array.isArray(anim0Top.channels) &&
    Array.isArray(anim0Top.samplers)
  ) {
    for (const ch of anim0Top.channels) {
      const ptr = ch?.target?.extensions?.KHR_animation_pointer?.pointer;
      if (ch?.target?.path !== 'pointer' || typeof ptr !== 'string') continue;
      const samp = anim0Top.samplers[ch?.sampler];
      const matMatch = ptr.match(/^\/materials\/(\d+)\/(.+)$/);
      if (!matMatch) continue;
      const mIdx = Number(matMatch[1]);
      const rest = matMatch[2];
      let rec = matAnimByIndex.get(mIdx);
      if (!rec) {
        rec = {};
        matAnimByIndex.set(mIdx, rec);
      }
      if (rest === 'pbrMetallicRoughness/baseColorFactor') {
        const s = readSampledMatValues(samp, 4);
        if (s) {
          const cols: Array<[number, number, number]> = [];
          const ops: number[] = [];
          let opVaries = false;
          for (let k = 0; k < s.times.length; k++) {
            cols.push([s.vals[k * 4]!, s.vals[k * 4 + 1]!, s.vals[k * 4 + 2]!]);
            const op = s.vals[k * 4 + 3]!;
            ops.push(op);
            if (op < 0.999) opVaries = true;
          }
          rec.baseColor = {times: s.times, values: cols};
          if (opVaries) rec.opacity = {times: s.times, values: ops};
        }
      } else if (rest === 'emissiveFactor') {
        const s = readSampledMatValues(samp, 3);
        if (s) {
          const cols: Array<[number, number, number]> = [];
          for (let k = 0; k < s.times.length; k++) {
            cols.push([s.vals[k * 3]!, s.vals[k * 3 + 1]!, s.vals[k * 3 + 2]!]);
          }
          rec.emissive = {times: s.times, values: cols};
        }
      } else if (rest === 'extensions/KHR_materials_emissive_strength/emissiveStrength') {
        const s = readSampledMatValues(samp, 1);
        if (s) {
          matEmissiveStrByIdx.set(mIdx, {
            times: s.times,
            values: Array.from(s.vals.subarray(0, s.times.length)),
          });
        }
      } else if (rest === 'pbrMetallicRoughness/roughnessFactor') {
        const s = readSampledMatValues(samp, 1);
        if (s) rec.roughness = {times: s.times, values: Array.from(s.vals.subarray(0, s.times.length))};
      } else if (rest === 'pbrMetallicRoughness/metallicFactor') {
        const s = readSampledMatValues(samp, 1);
        if (s) rec.metallic = {times: s.times, values: Array.from(s.vals.subarray(0, s.times.length))};
      }
    }
    // Fold KHR_materials_emissive_strength into HDR USD inputs:emissiveColor.timeSamples
    const sampleScalar = (tr: {times: number[]; values: number[]}, t: number): number => {
      const n = tr.times.length;
      if (n <= 1 || t <= tr.times[0]!) return tr.values[0]!;
      if (t >= tr.times[n - 1]!) return tr.values[n - 1]!;
      let hi = 1;
      while (hi < n - 1 && tr.times[hi]! < t) hi++;
      const lo = hi - 1;
      const dt = Math.max(1e-6, tr.times[hi]! - tr.times[lo]!);
      const u = Math.max(0, Math.min(1, (t - tr.times[lo]!) / dt));
      return tr.values[lo]! + (tr.values[hi]! - tr.values[lo]!) * u;
    };
    const sampleColor = (
      tr: {times: number[]; values: Array<[number, number, number]>},
      t: number,
    ): [number, number, number] => {
      const n = tr.times.length;
      if (n <= 1 || t <= tr.times[0]!) return tr.values[0]!;
      if (t >= tr.times[n - 1]!) return tr.values[n - 1]!;
      let hi = 1;
      while (hi < n - 1 && tr.times[hi]! < t) hi++;
      const lo = hi - 1;
      const dt = Math.max(1e-6, tr.times[hi]! - tr.times[lo]!);
      const u = Math.max(0, Math.min(1, (t - tr.times[lo]!) / dt));
      const a = tr.values[lo]!;
      const b = tr.values[hi]!;
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
    };
    for (const [mIdx, strTr] of matEmissiveStrByIdx.entries()) {
      const rec = matAnimByIndex.get(mIdx) ?? {};
      matAnimByIndex.set(mIdx, rec);
      const staticEm: [number, number, number] = Array.isArray(materials[mIdx]?.emissiveFactor)
        ? [
            finUsd(materials[mIdx].emissiveFactor[0], 0),
            finUsd(materials[mIdx].emissiveFactor[1], 0),
            finUsd(materials[mIdx].emissiveFactor[2], 0),
          ]
        : [0, 0, 0];
      const baseTr = rec.emissive;
      const tSet = new Set<number>(strTr.times);
      if (baseTr) for (const t of baseTr.times) tSet.add(t);
      const mergedT = Array.from(tSet).sort((a, b) => a - b);
      const cols: Array<[number, number, number]> = mergedT.map((tm) => {
        const s = Math.max(0, sampleScalar(strTr, tm));
        const rgb = baseTr ? sampleColor(baseTr, tm) : staticEm;
        return [rgb[0] * s, rgb[1] * s, rgb[2] * s];
      });
      rec.emissive = {times: mergedT, values: cols};
    }
  }

  if (nodes.length > 0) {
    const emptyF32 = new Float32Array(0);
    const emptyU16 = new Uint16Array(0);
    const readVec = readVecTop;
    const v3 = (a: unknown, fb: number): [number, number, number] =>
      Array.isArray(a) && a.length >= 3
        ? [finUsd(a[0], fb), finUsd(a[1], fb), finUsd(a[2], fb)]
        : [fb, fb, fb];

    const evalVecTrack = (
      tBuf: Float32Array | null,
      vBuf: Float32Array | null,
      comps: number,
      time: number,
      fb: number[],
      isQuat: boolean,
      isStep: boolean,
      isCubic = false,
    ): number[] => {
      if (!tBuf || !vBuf || tBuf.length === 0) return fb;
      const n = tBuf.length;
      const strideMul = isCubic ? 3 : 1;
      if (vBuf.length < n * comps * strideMul) return fb;
      const valAt = (k: number, c: number) => vBuf[(isCubic ? k * 3 + 1 : k) * comps + c]!;
      const readAt = (k: number) => {
        const out = new Array<number>(comps);
        for (let c = 0; c < comps; c++) out[c] = valAt(k, c);
        return out;
      };
      if (time <= tBuf[0]! || n === 1) return readAt(0);
      if (time >= tBuf[n - 1]!) return readAt(n - 1);
      let hi = 1;
      while (hi < n - 1 && tBuf[hi]! <= time) hi++;
      const lo = hi - 1;
      if (isStep) {
        return readAt(time >= tBuf[hi]! ? hi : lo);
      }
      const dt = Math.max(1e-6, tBuf[hi]! - tBuf[lo]!);
      const u = Math.max(0, Math.min(1, (time - tBuf[lo]!) / dt));
      if (isCubic) {
        const s2 = u * u;
        const s3 = s2 * u;
        const h00 = 2 * s3 - 3 * s2 + 1;
        const h10 = s3 - 2 * s2 + u;
        const h01 = -2 * s3 + 3 * s2;
        const h11 = s3 - s2;
        const out = new Array<number>(comps);
        for (let c = 0; c < comps; c++) {
          const v0 = vBuf[(lo * 3 + 1) * comps + c]!;
          const outT = vBuf[(lo * 3 + 2) * comps + c]!;
          const inT = vBuf[hi * 3 * comps + c]!;
          const v1 = vBuf[(hi * 3 + 1) * comps + c]!;
          out[c] = h00 * v0 + h10 * dt * outT + h01 * v1 + h11 * dt * inT;
        }
        if (isQuat && comps === 4) {
          const l = Math.hypot(out[0]!, out[1]!, out[2]!, out[3]!) || 1;
          return [out[0]! / l, out[1]! / l, out[2]! / l, out[3]! / l];
        }
        return out;
      }
      if (isQuat && comps === 4) {
        let q1x = valAt(hi, 0), q1y = valAt(hi, 1), q1z = valAt(hi, 2), q1w = valAt(hi, 3);
        const q0x = valAt(lo, 0), q0y = valAt(lo, 1), q0z = valAt(lo, 2), q0w = valAt(lo, 3);
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) {
          q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w;
        }
        const rx = q0x + (q1x - q0x) * u;
        const ry = q0y + (q1y - q0y) * u;
        const rz = q0z + (q1z - q0z) * u;
        const rw = q0w + (q1w - q0w) * u;
        const l = Math.hypot(rx, ry, rz, rw) || 1;
        return [rx / l, ry / l, rz / l, rw / l];
      }
      const out = new Array<number>(comps);
      for (let c = 0; c < comps; c++) {
        out[c] = valAt(lo, c) + (valAt(hi, c) - valAt(lo, c)) * u;
      }
      return out;
    };

    const animByNode = new Map<
      number,
      {
        tIn?: number; t?: number; tStep?: boolean; tCubic?: boolean;
        rIn?: number; r?: number; rStep?: boolean; rCubic?: boolean;
        sIn?: number; s?: number; sStep?: boolean; sCubic?: boolean;
        wIn?: number; w?: number; wCubic?: boolean;
        visIn?: number; vis?: number; visCubic?: boolean;
      }
    >();
    const anim0 = gltf.animations?.[0];
    if (
      anim0 &&
      Array.isArray(anim0.channels) &&
      Array.isArray(anim0.samplers)
    ) {
      for (const ch of anim0.channels) {
        const samp = anim0.samplers[ch?.sampler];
        if (!samp || samp.input === undefined || samp.output === undefined) continue;
        const p = ch?.target?.path;
        const isStep = samp.interpolation === 'STEP';
        const isCubic = samp.interpolation === 'CUBICSPLINE';
        if (p === 'pointer') {
          const ptr = ch?.target?.extensions?.KHR_animation_pointer?.pointer;
          if (typeof ptr === 'string') {
            const vm = ptr.match(/^\/nodes\/(\d+)\/extensions\/KHR_node_visibility\/visible$/);
            if (vm) {
              const nIdx = Number(vm[1]);
              let rec = animByNode.get(nIdx);
              if (!rec) { rec = {}; animByNode.set(nIdx, rec); }
              rec.visIn = samp.input;
              rec.vis = samp.output;
              rec.visCubic = isCubic;
            }
          }
          continue;
        }
        const nIdx = ch?.target?.node;
        if (typeof nIdx !== 'number') continue;
        let rec = animByNode.get(nIdx);
        if (!rec) { rec = {}; animByNode.set(nIdx, rec); }
        if (p === 'translation') { rec.tIn = samp.input; rec.t = samp.output; rec.tStep = isStep; rec.tCubic = isCubic; }
        else if (p === 'rotation') { rec.rIn = samp.input; rec.r = samp.output; rec.rStep = isStep; rec.rCubic = isCubic; }
        else if (p === 'scale') { rec.sIn = samp.input; rec.s = samp.output; rec.sStep = isStep; rec.sCubic = isCubic; }
        else if (p === 'weights') { rec.wIn = samp.input; rec.w = samp.output; rec.wCubic = isCubic; }
      }
    }

    // Parse glTF skins[] into topologically ordered OpenUSD UsdSkel Skeleton + SkelAnimation data
    const usdaSkins: USDASkinData[] = [];
    const skinOrigToTopo: Int32Array[] = [];
    const rawSkins = Array.isArray(gltf.skins) ? gltf.skins : [];
    const skinCap = Math.min(rawSkins.length, MAX_SKINS_PER_SCENE);
    const gltfSkinToUsdaSkin = new Int32Array(skinCap).fill(-1);
    const parentOfGltfNode = new Int32Array(nodes.length).fill(-1);
    for (let ni = 0; ni < nodes.length; ni++) {
      const ch = nodes[ni]?.children;
      if (Array.isArray(ch)) {
        for (const ci of ch) {
          if (typeof ci === 'number' && ci >= 0 && ci < nodes.length) {
            parentOfGltfNode[ci] = ni;
          }
        }
      }
    }
    const computeNodeLocalMat = (nIdx: number): Float32Array => {
      const nd = nodes[nIdx] || {};
      const m = new Float32Array(16);
      if (Array.isArray(nd.matrix) && nd.matrix.length === 16) {
        for (let k = 0; k < 16; k++) m[k] = finUsd(nd.matrix[k], k % 5 === 0 ? 1 : 0);
        return m;
      }
      const lt = v3(nd.translation, 0);
      const lr: [number, number, number, number] =
        Array.isArray(nd.rotation) && nd.rotation.length >= 4
          ? [
              finUsd(nd.rotation[0], 0),
              finUsd(nd.rotation[1], 0),
              finUsd(nd.rotation[2], 0),
              finUsd(nd.rotation[3], 1),
            ]
          : [0, 0, 0, 1];
      const ls = v3(nd.scale, 1);
      mat4FromRotationTranslationScale(m, lr, lt, ls);
      return m;
    };
    const isIdentityMat4 = (m: Float32Array): boolean => {
      for (let k = 0; k < 16; k++) {
        if (Math.abs(m[k]! - (k % 5 === 0 ? 1 : 0)) > 1e-6) return false;
      }
      return true;
    };
    for (let si = 0; si < skinCap; si++) {
      const sk = rawSkins[si];
      const origJointList: number[] = Array.isArray(sk?.joints)
        ? sk.joints
            .slice(0, MAX_BONES_PER_SKIN)
            .map((j: unknown) =>
              typeof j === 'number' && Number.isInteger(j) && j >= 0 && j < nodes.length
                ? j
                : -1,
            )
        : [];
      const validOrigIndices: number[] = [];
      const jointNodeToOrig = new Map<number, number>();
      for (let ji = 0; ji < origJointList.length; ji++) {
        const nIdx = origJointList[ji]!;
        if (nIdx >= 0) {
          validOrigIndices.push(ji);
          if (!jointNodeToOrig.has(nIdx)) jointNodeToOrig.set(nIdx, ji);
        }
      }
      if (validOrigIndices.length === 0) {
        continue;
      }
      // Walk up parentOfGltfNode past non-joint helper nodes to locate nearest joint ancestor
      const findNearestJointParent = (nIdx: number): {pOrig: number; interNodes: number[]} => {
        const interNodes: number[] = [];
        const seenW = new Set<number>([nIdx]);
        let cur = parentOfGltfNode[nIdx]!;
        while (cur >= 0 && cur < nodes.length && !seenW.has(cur) && interNodes.length < 128) {
          seenW.add(cur);
          const po = jointNodeToOrig.get(cur);
          if (po !== undefined) return {pOrig: po, interNodes};
          interNodes.push(cur);
          cur = parentOfGltfNode[cur]!;
        }
        return {pOrig: -1, interNodes};
      };
      // Compute parent-before-child topological ordering of skin joints while preserving original indices
      const visitedJ = new Uint8Array(origJointList.length);
      const topoOrig: number[] = [];
      const visitJoint = (origIdx: number, depth: number) => {
        if (visitedJ[origIdx] || depth > MAX_BONES_PER_SKIN) return;
        const nIdx = origJointList[origIdx]!;
        if (nIdx < 0) return;
        visitedJ[origIdx] = 1;
        const {pOrig} = findNearestJointParent(nIdx);
        if (pOrig >= 0 && !visitedJ[pOrig]) {
          visitJoint(pOrig, depth + 1);
        }
        topoOrig.push(origIdx);
      };
      for (const ji of validOrigIndices) visitJoint(ji, 0);
      const origToTopo = new Int32Array(origJointList.length).fill(-1);
      for (let ti = 0; ti < topoOrig.length; ti++) origToTopo[topoOrig[ti]!] = ti;
      const usdaSkinIdx = usdaSkins.length;
      gltfSkinToUsdaSkin[si] = usdaSkinIdx;
      skinOrigToTopo.push(origToTopo);

      // Build unique slash-delimited UsdSkel joint paths matching topological order
      const jointPaths: string[] = new Array(topoOrig.length);
      const rootAncestorWorld: Array<Float32Array | null> = new Array(topoOrig.length).fill(null);
      // Non-joint nodes folded into each joint (ancestors of root joints and
      // helpers between joints); animated ones are re-sampled per frame.
      const interNodesOf: number[][] = new Array(topoOrig.length);
      const usedSiblingsByParent = new Map<number, Set<string>>();
      for (let ti = 0; ti < topoOrig.length; ti++) {
        const origIdx = topoOrig[ti]!;
        const nIdx = origJointList[origIdx]!;
        const {pOrig, interNodes} = findNearestJointParent(nIdx);
        interNodesOf[ti] = interNodes;
        const rawPTopo = pOrig >= 0 ? origToTopo[pOrig]! : -1;
        // Guard against cycles in malformed glTF hierarchies so parent path always precedes child
        const pTopo = rawPTopo >= 0 && rawPTopo < ti ? rawPTopo : -1;
        if (interNodes.length > 0) {
          let aw = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
          for (let ii = interNodes.length - 1; ii >= 0; ii--) {
            const next = new Float32Array(16);
            mat4Multiply(next, aw, computeNodeLocalMat(interNodes[ii]!));
            aw = next;
          }
          if (!isIdentityMat4(aw)) rootAncestorWorld[ti] = aw;
        }
        let sibs = usedSiblingsByParent.get(pTopo);
        if (!sibs) {
          sibs = new Set<string>();
          usedSiblingsByParent.set(pTopo, sibs);
        }
        const baseTok = sanitizeUsdIdentifier(nodes[nIdx]?.name, `Joint_${ti}`);
        let tok = baseTok;
        let suffix = 1;
        while (sibs.has(tok)) tok = `${baseTok}_${suffix++}`;
        sibs.add(tok);
        jointPaths[ti] = pTopo >= 0 ? `${jointPaths[pTopo]}/${tok}` : tok;
      }

      const ibmAccObj =
        typeof sk.inverseBindMatrices === 'number'
          ? accessors[sk.inverseBindMatrices]
          : undefined;
      const rawIbms =
        ibmAccObj && ibmAccObj.type === 'MAT4' && ibmAccObj.componentType === 5126
          ? readVec(sk.inverseBindMatrices, 16)
          : null;
      const bindTransforms: Float32Array[] = [];
      const restTransforms: Float32Array[] = [];
      const jointRestTrs: Array<{
        t: [number, number, number];
        r: [number, number, number, number];
        s: [number, number, number];
      }> = [];
      const jointLocalRestTrs: Array<{
        t: [number, number, number];
        r: [number, number, number, number];
        s: [number, number, number];
      }> = [];
      for (let ti = 0; ti < topoOrig.length; ti++) {
        const origIdx = topoOrig[ti]!;
        const nIdx = origJointList[origIdx]!;
        const jNode = nodes[nIdx] || {};
        // Bind transform = inverse(IBM)
        const bt = new Float32Array(16);
        bt[0] = bt[5] = bt[10] = bt[15] = 1;
        if (rawIbms && rawIbms.length >= (origIdx + 1) * 16) {
          const ibm = rawIbms.subarray(origIdx * 16, (origIdx + 1) * 16);
          if (!mat4Invert(bt, ibm)) {
            bt.fill(0);
            bt[0] = bt[5] = bt[10] = bt[15] = 1;
          }
        }
        bindTransforms.push(bt);

        // Local rest transform from node TRS/matrix; fold non-joint ancestor world transform for root joints
        let jt: [number, number, number] = [0, 0, 0];
        let jr: [number, number, number, number] = [0, 0, 0, 1];
        let js: [number, number, number] = [1, 1, 1];
        if (Array.isArray(jNode.matrix) && jNode.matrix.length === 16) {
          const dec = decomposeMat4ToTRS(jNode.matrix, 0);
          jt = dec.t;
          jr = dec.r;
          js = dec.s;
        } else {
          jt = v3(jNode.translation, 0);
          if (Array.isArray(jNode.rotation) && jNode.rotation.length >= 4) {
            jr = [
              finUsd(jNode.rotation[0], 0),
              finUsd(jNode.rotation[1], 0),
              finUsd(jNode.rotation[2], 0),
              finUsd(jNode.rotation[3], 1),
            ];
          }
          js = v3(jNode.scale, 1);
        }
        jointLocalRestTrs.push({t: jt, r: jr, s: js});
        const rtLocal = new Float32Array(16);
        mat4FromRotationTranslationScale(rtLocal, jr, jt, js);
        const aw = rootAncestorWorld[ti];
        let rt = rtLocal;
        if (aw) {
          rt = new Float32Array(16);
          mat4Multiply(rt, aw, rtLocal);
          const decW = decomposeMat4ToTRS(rt, 0);
          jt = decW.t;
          jr = decW.r;
          js = decW.s;
        }
        jointRestTrs.push({t: jt, r: jr, s: js});
        restTransforms.push(rt);
      }

      // Collect joint TRS animation channels onto a merged timeline for UsdSkel SkelAnimation
      const skelTimeSet = new Set<number>();
      let hasJointAnim = false;
      const jointTracks = topoOrig.map((origIdx) => {
        const nIdx = origJointList[origIdx]!;
        const a = animByNode.get(nIdx);
        if (!a) return null;
        const tTimes = readVec(a.tIn, 1);
        const rTimes = readVec(a.rIn, 1);
        const sTimes = readVec(a.sIn, 1);
        const tBuf = readVec(a.t, 3);
        const rBuf = readVec(a.r, 4);
        const sBuf = readVec(a.s, 3);
        if (tTimes) { for (let k = 0; k < tTimes.length; k++) skelTimeSet.add(tTimes[k]!); hasJointAnim = true; }
        if (rTimes) { for (let k = 0; k < rTimes.length; k++) skelTimeSet.add(rTimes[k]!); hasJointAnim = true; }
        if (sTimes) { for (let k = 0; k < sTimes.length; k++) skelTimeSet.add(sTimes[k]!); hasJointAnim = true; }
        return {a, tTimes, rTimes, sTimes, tBuf, rBuf, sBuf};
      });
      // glTF skinning follows animated non-joint ancestors (e.g. a moving
      // character Group); the USD Skeleton sits at /Root, so sample their
      // transforms into the joint animation instead of folding the rest pose.
      const animatedInter = interNodesOf.map((list) =>
        (list ?? []).some((n) => {
          const a = animByNode.get(n);
          return Boolean(a && (a.tIn !== undefined || a.rIn !== undefined || a.sIn !== undefined));
        }),
      );
      for (let ti = 0; ti < topoOrig.length; ti++) {
        if (!animatedInter[ti]) continue;
        for (const n of interNodesOf[ti]!) {
          const a = animByNode.get(n);
          if (!a) continue;
          for (const inAcc of [a.tIn, a.rIn, a.sIn]) {
            const tt = readVec(inAcc, 1);
            if (tt) {
              for (let k = 0; k < tt.length; k++) skelTimeSet.add(tt[k]!);
              hasJointAnim = true;
            }
          }
        }
      }
      const interLocalAt = (n: number, tm: number): Float32Array => {
        const a = animByNode.get(n);
        if (!a) return computeNodeLocalMat(n);
        const rest = decomposeMat4ToTRS(computeNodeLocalMat(n), 0);
        const et = evalVecTrack(readVec(a.tIn, 1), readVec(a.t, 3), 3, tm, rest.t, false, Boolean(a.tStep), Boolean(a.tCubic)) as [number, number, number];
        const er = evalVecTrack(readVec(a.rIn, 1), readVec(a.r, 4), 4, tm, rest.r, true, Boolean(a.rStep), Boolean(a.rCubic)) as [number, number, number, number];
        const es = evalVecTrack(readVec(a.sIn, 1), readVec(a.s, 3), 3, tm, rest.s, false, Boolean(a.sStep), Boolean(a.sCubic)) as [number, number, number];
        const m = new Float32Array(16);
        mat4FromRotationTranslationScale(m, er, et, es);
        return m;
      };
      const interWorldAt = (ti: number, tm: number): Float32Array => {
        let aw = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
        const list = interNodesOf[ti]!;
        for (let ii = list.length - 1; ii >= 0; ii--) {
          const next = new Float32Array(16);
          mat4Multiply(next, aw, interLocalAt(list[ii]!, tm));
          aw = next;
        }
        return aw;
      };
      let skelAnim: USDASkinAnim | undefined;
      if (hasJointAnim && skelTimeSet.size > 0) {
        const skTimes = Array.from(skelTimeSet).sort((a, b) => a - b);
        const translations: Array<Array<[number, number, number]>> = [];
        const rotations: Array<Array<[number, number, number, number]>> = [];
        const scales: Array<Array<[number, number, number]>> = [];
        const tmpLocal = new Float32Array(16);
        const tmpWorld = new Float32Array(16);
        for (let k = 0; k < skTimes.length; k++) {
          const tm = skTimes[k]!;
          const frameT: Array<[number, number, number]> = [];
          const frameR: Array<[number, number, number, number]> = [];
          const frameS: Array<[number, number, number]> = [];
          for (let ti = 0; ti < topoOrig.length; ti++) {
            const rest = jointRestTrs[ti]!;
            const localRest = jointLocalRestTrs[ti]!;
            const jt = jointTracks[ti];
            const aw = animatedInter[ti] ? interWorldAt(ti, tm) : rootAncestorWorld[ti];
            if (jt || animatedInter[ti]) {
              if (!jt) {
                mat4FromRotationTranslationScale(tmpLocal, localRest.r, localRest.t, localRest.s);
                mat4Multiply(tmpWorld, aw!, tmpLocal);
                const decA = decomposeMat4ToTRS(tmpWorld, 0);
                frameT.push(decA.t);
                frameR.push(decA.r);
                frameS.push(decA.s);
                continue;
              }
              const et = evalVecTrack(jt.tTimes, jt.tBuf, 3, tm, localRest.t, false, Boolean(jt.a.tStep), Boolean(jt.a.tCubic)) as [number, number, number];
              const er = evalVecTrack(jt.rTimes, jt.rBuf, 4, tm, localRest.r, true, Boolean(jt.a.rStep), Boolean(jt.a.rCubic)) as [number, number, number, number];
              const es = evalVecTrack(jt.sTimes, jt.sBuf, 3, tm, localRest.s, false, Boolean(jt.a.sStep), Boolean(jt.a.sCubic)) as [number, number, number];
              if (aw) {
                mat4FromRotationTranslationScale(tmpLocal, er, et, es);
                mat4Multiply(tmpWorld, aw, tmpLocal);
                const decW = decomposeMat4ToTRS(tmpWorld, 0);
                frameT.push(decW.t);
                frameR.push(decW.r);
                frameS.push(decW.s);
              } else {
                frameT.push(et);
                frameR.push(er);
                frameS.push(es);
              }
            } else {
              frameT.push(rest.t);
              frameR.push(rest.r);
              frameS.push(rest.s);
            }
          }
          translations.push(frameT);
          rotations.push(frameR);
          scales.push(frameS);
        }
        skelAnim = {times: skTimes, translations, rotations, scales};
      }
      usdaSkins.push({
        name: sanitizeUsdIdentifier(sk.name, `Skin_${si}`),
        joints: jointPaths,
        bindTransforms,
        restTransforms,
        ...(skelAnim ? {anim: skelAnim} : {}),
      });
    }

    let rootIndices: number[] = gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? [];
    if (!Array.isArray(rootIndices) || rootIndices.length === 0) {
      const childSet = new Set<number>();
      for (const n of nodes) {
        if (Array.isArray(n?.children)) {
          for (const c of n.children) childSet.add(c);
        }
      }
      rootIndices = [];
      for (let i = 0; i < nodes.length; i++) {
        if (!childSet.has(i)) rootIndices.push(i);
      }
      if (rootIndices.length === 0) rootIndices = [0];
    }

    const seenNodes = new Set<number>();
    const stack: Array<{
      idx: number;
      out: USDAMeshData[];
      parentIgnored: boolean;
    }> = [];
    const pushNodeIndices = (
      indices: unknown,
      out: USDAMeshData[],
      parentIgnored: boolean,
    ) => {
      if (!Array.isArray(indices)) return;
      for (let i = indices.length - 1; i >= 0; i--) {
        stack.push({idx: indices[i], out, parentIgnored});
      }
    };
    pushNodeIndices(rootIndices, result, false);

    while (stack.length > 0) {
      const {idx: nIdx, out, parentIgnored} = stack.pop()!;
      if (
        typeof nIdx !== 'number' ||
        nIdx < 0 ||
        nIdx >= nodes.length ||
        seenNodes.has(nIdx)
      ) {
        continue;
      }
      seenNodes.add(nIdx);
      const node = nodes[nIdx];
      if (!node) continue;

      let translation: [number, number, number] = [0, 0, 0];
      let rotation: [number, number, number, number] = [0, 0, 0, 1];
      let scale: [number, number, number] = [1, 1, 1];
      if (Array.isArray(node.matrix) && node.matrix.length === 16) {
        const trs = decomposeMat4ToTRS(node.matrix);
        translation = trs.t;
        rotation = trs.r;
        scale = trs.s;
      } else {
        translation = v3(node.translation, 0);
        if (Array.isArray(node.rotation) && node.rotation.length >= 4) {
          rotation = [
            finUsd(node.rotation[0], 0),
            finUsd(node.rotation[1], 0),
            finUsd(node.rotation[2], 0),
            finUsd(node.rotation[3], 1),
          ];
        }
        scale = v3(node.scale, 1);
      }

      let timeSamples: USDAMeshTimeSamples | undefined;
      const anim = animByNode.get(nIdx);
      if (anim) {
        const tTimes = readVec(anim.tIn, 1);
        const rTimes = readVec(anim.rIn, 1);
        // When native visibility pointer + STEP scale-0 fallback coexist (e.g. from external GLB),
        // ignore the STEP scale fallback in USDZ so linear xformOp:scale doesn't shrink before hide.
        const ignoreStepScaleFallback = Boolean(anim.visIn !== undefined && anim.sStep);
        const sTimes = ignoreStepScaleFallback ? null : readVec(anim.sIn, 1);
        const tBuf = readVec(anim.t, 3);
        const rBuf = readVec(anim.r, 4);
        const sBuf = ignoreStepScaleFallback ? null : readVec(anim.s, 3);
        const trsTimeSet = new Set<number>();
        if (tTimes) for (let k = 0; k < tTimes.length; k++) trsTimeSet.add(tTimes[k]!);
        if (rTimes) for (let k = 0; k < rTimes.length; k++) trsTimeSet.add(rTimes[k]!);
        if (sTimes) for (let k = 0; k < sTimes.length; k++) trsTimeSet.add(sTimes[k]!);
        const trsTimes = Array.from(trsTimeSet).sort((a, b) => a - b);
        const translations: Array<[number, number, number]> = [];
        const rotations: Array<[number, number, number, number]> = [];
        const scales: Array<[number, number, number]> = [];
        for (let k = 0; k < trsTimes.length; k++) {
          const tm = trsTimes[k]!;
          translations.push(
            evalVecTrack(tTimes, tBuf, 3, tm, translation, false, Boolean(anim.tStep), Boolean(anim.tCubic)) as [
              number,
              number,
              number,
            ],
          );
          rotations.push(
            evalVecTrack(rTimes, rBuf, 4, tm, rotation, true, Boolean(anim.rStep), Boolean(anim.rCubic)) as [
              number,
              number,
              number,
              number,
            ],
          );
          scales.push(
            evalVecTrack(sTimes, sBuf, 3, tm, scale, false, Boolean(anim.sStep), Boolean(anim.sCubic)) as [
              number,
              number,
              number,
            ],
          );
        }
        let visTimes: number[] | undefined;
        let visibilities: boolean[] | undefined;
        if (anim.visIn !== undefined && anim.vis !== undefined) {
          const vt = readVec(anim.visIn, 1);
          const vv = readVec(anim.vis, 1);
          const vMul = anim.visCubic ? 3 : 1;
          if (vt && vv && vt.length > 0 && vv.length >= vt.length * vMul) {
            visTimes = Array.from(vt);
            visibilities = Array.from({length: vt.length}, (_, k) =>
              vv[anim.visCubic ? k * 3 + 1 : k]! >= 0.5,
            );
          }
        }
        let weightTimes: number[] | undefined;
        let weights: number[][] | undefined;
        if (anim.wIn !== undefined && anim.w !== undefined) {
          const wt = readVec(anim.wIn, 1);
          const wv = readVec(anim.w, 1);
          const wMul = anim.wCubic ? 3 : 1;
          if (wt && wv && wt.length > 0) {
            const nc = Math.floor(wv.length / (wt.length * wMul));
            if (nc > 0) {
              weightTimes = Array.from(wt);
              weights = Array.from({length: wt.length}, (_, k) =>
                Array.from({length: nc}, (_, j) =>
                  finUsd(wv[(anim.wCubic ? k * 3 + 1 : k) * nc + j], 0),
                ),
              );
            }
          }
        }
        if (trsTimes.length > 0 || visTimes || weightTimes) {
          timeSamples = {
            times: trsTimes,
            ...(trsTimes.length > 0 ? {translations, rotations, scales} : {}),
            ...(visTimes ? {visTimes, visibilities} : {}),
            ...(weightTimes ? {weightTimes, weights} : {}),
          };
        }
      }

      const rawKids = Array.isArray(node.children) ? node.children : [];
      const hasMesh =
        typeof node.mesh === 'number' &&
        node.mesh >= 0 &&
        node.mesh < meshes.length;
      const rawIgnore =
        parentIgnored ||
        rawNodes?.[nIdx]?.userData?.boundsIgnore === true ||
        node.extras?.boundsIgnore === true;
      const baseXr: XRMeshTraits | undefined =
        rawNodes?.[nIdx]?.userData?.xr ?? node.extras?.xr;
      const nodeXr: XRMeshTraits | undefined =
        rawIgnore && !baseXr?.boundsIgnore
          ? {...(baseXr || {}), boundsIgnore: true}
          : baseXr;
      const nextIgnored = Boolean(rawIgnore || nodeXr?.boundsIgnore === true);
      if (
        !hasMesh &&
        rawKids.length === 0 &&
        (node.camera !== undefined ||
          node.extensions?.KHR_lights_punctual ||
          (!node.name && !node.extras && !nodeXr && !timeSamples))
      ) {
        continue;
      }

      const mkXform = (
        name: string,
        children: USDAMeshData[],
        invisible?: boolean,
      ): USDAMeshData => ({
        name,
        positions: emptyF32,
        indices: emptyU16,
        isXform: true,
        xrTraits: nodeXr,
        timeSamples,
        translation,
        rotation,
        scale,
        children,
        ...(invisible ? {invisible: true} : {}),
      });
      const isInvisible =
        node.visible === false ||
        node.extensions?.KHR_node_visibility?.visible === false ||
        rawNodes?.[nIdx]?.visible === false;

      if (hasMesh) {
        const instanceName =
          node.name || meshes[node.mesh]?.name || `Mesh_${nIdx}`;
        const primMeshes = extractPrimitives(
          node.mesh,
          instanceName,
          nodeXr,
          isInvisible,
        );
        const rawNodeObj = rawNodes?.[nIdx] as
          | {_castShdSet?: boolean; _recvShdSet?: boolean; castShadow?: boolean}
          | undefined;
        const rawShadowExplicit = Boolean(
          rawNodeObj?._castShdSet || rawNodeObj?._recvShdSet,
        );
        const nodeShadowCast: boolean | undefined =
          typeof node.extras?.shadow?.cast === 'boolean'
            ? node.extras.shadow.cast
            : rawShadowExplicit
              ? Boolean(rawNodeObj?.castShadow)
              : undefined;
        if (nodeShadowCast !== undefined) {
          for (const pm of primMeshes) pm.castShadow = nodeShadowCast;
        }
        const mappedSkinIdx =
          typeof node.skin === 'number' &&
          Number.isInteger(node.skin) &&
          node.skin >= 0 &&
          node.skin < gltfSkinToUsdaSkin.length
            ? gltfSkinToUsdaSkin[node.skin]!
            : -1;
        if (mappedSkinIdx >= 0 && mappedSkinIdx < usdaSkins.length) {
          const remap = skinOrigToTopo[mappedSkinIdx];
          for (const pm of primMeshes) {
            if (pm.jointIndices && pm.jointWeights) {
              pm.skinIndex = mappedSkinIdx;
              if (remap && remap.length > 0) {
                const remappedJ = new Uint16Array(pm.jointIndices.length);
                const remappedW = new Float32Array(pm.jointWeights.length);
                const vCnt = Math.floor(pm.jointIndices.length / 4);
                for (let vi = 0; vi < vCnt; vi++) {
                  const base = vi * 4;
                  let sum = 0;
                  for (let k = 0; k < 4; k++) {
                    const orig = pm.jointIndices[base + k]!;
                    const mapped = orig < remap.length ? remap[orig]! : -1;
                    if (mapped >= 0) {
                      remappedJ[base + k] = mapped;
                      remappedW[base + k] = pm.jointWeights[base + k]!;
                      sum += remappedW[base + k]!;
                    } else {
                      remappedJ[base + k] = 0;
                      remappedW[base + k] = 0;
                    }
                  }
                  if (sum > 1e-8) {
                    const inv = 1 / sum;
                    for (let k = 0; k < 4; k++) remappedW[base + k] *= inv;
                  } else {
                    remappedJ[base] = 0;
                    remappedW[base] = 1;
                  }
                }
                pm.jointIndices = remappedJ;
                pm.jointWeights = remappedW;
              }
            }
          }
        }
        const instExt = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
        if (instExt && typeof instExt === 'object' && primMeshes.length > 0) {
          const tData = readVec(instExt.TRANSLATION, 3);
          const rData = readVec(instExt.ROTATION, 4);
          const sData = readVec(instExt.SCALE, 3);
          const cData = readVec(instExt._COLOR_0, 3);
          const instCount = Math.min(
            1000,
            tData
              ? tData.length / 3
              : rData
                ? rData.length / 4
                : sData
                  ? sData.length / 3
                  : 0,
          );
          if (instCount > 0) {
            const slice3 = (
              arr: Float32Array | null,
              i: number,
              def: [number, number, number],
            ): [number, number, number] =>
              arr && i * 3 + 2 < arr.length
                ? [arr[i * 3]!, arr[i * 3 + 1]!, arr[i * 3 + 2]!]
                : def;
            const slice4 = (
              arr: Float32Array | null,
              i: number,
              def: [number, number, number, number],
            ): [number, number, number, number] =>
              arr && i * 4 + 3 < arr.length
                ? [arr[i * 4]!, arr[i * 4 + 1]!, arr[i * 4 + 2]!, arr[i * 4 + 3]!]
                : def;
            const children: USDAMeshData[] = [];
            for (let inst = 0; inst < instCount; inst++) {
              const t = slice3(tData, inst, [0, 0, 0]);
              const r = slice4(rData, inst, [0, 0, 0, 1]);
              const s = slice3(sData, inst, [1, 1, 1]);
              for (const pm of primMeshes) {
                const baseCol = pm.color || [0.8, 0.8, 0.8];
                const hasCol = cData && cData.length >= (inst + 1) * 3;
                const cr = hasCol ? cData![inst * 3]! : 1;
                const cg = hasCol ? cData![inst * 3 + 1]! : 1;
                const cb = hasCol ? cData![inst * 3 + 2]! : 1;
                let instColors = pm.colors;
                if (hasCol && pm.colors) {
                  instColors = new Float32Array(pm.colors.length);
                  for (let ci = 0; ci < pm.colors.length; ci += 3) {
                    instColors[ci] = pm.colors[ci]! * cr;
                    instColors[ci + 1] = pm.colors[ci + 1]! * cg;
                    instColors[ci + 2] = pm.colors[ci + 2]! * cb;
                  }
                }
                children.push({
                  ...pm,
                  name: `${pm.name}_${inst}`,
                  materialName: hasCol
                    ? `${pm.materialName}_inst_${inst}`
                    : pm.materialName,
                  color: hasCol
                    ? [baseCol[0] * cr, baseCol[1] * cg, baseCol[2] * cb]
                    : pm.color,
                  colors: instColors,
                  translation: t,
                  rotation: r,
                  scale: s,
                });
              }
            }
            pushNodeIndices(rawKids, children, nextIgnored);
            out.push(mkXform(instanceName, children, isInvisible));
            continue;
          }
        }

        if (primMeshes.length === 1) {
          primMeshes[0].translation = translation;
          primMeshes[0].rotation = rotation;
          primMeshes[0].scale = scale;
          primMeshes[0].timeSamples = timeSamples;
          if (rawKids.length > 0) {
            primMeshes[0].children = [];
            pushNodeIndices(rawKids, primMeshes[0].children, nextIgnored);
          }
          out.push(primMeshes[0]);
        } else {
          const children = [...primMeshes];
          pushNodeIndices(rawKids, children, nextIgnored);
          out.push(mkXform(instanceName, children, isInvisible));
        }
      } else {
        const children: USDAMeshData[] = [];
        pushNodeIndices(rawKids, children, nextIgnored);
        out.push(mkXform(node.name || `Group_${nIdx}`, children, isInvisible));
      }
    }
    if (usdaSkins.length > 0 && result.length > 0) {
      result[0]!.skins = usdaSkins;
    }
  } else {
    for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
      const meshName = meshes[mIdx].name || `Mesh_${mIdx}`;
      result.push(
        ...extractPrimitives(mIdx, meshName, meshes[mIdx].extras?.xr),
      );
    }
  }

  const rawGltfLights: LightGpu[] =
    (Array.isArray(glb.lights) && glb.lights.length > 0
      ? glb.lights
      : undefined) ??
    extractKhrLights(gltf) ??
    (Array.isArray(gltf?.asset?.extras?.lights)
      ? gltf.asset.extras.lights
      : []);
  const shadowLights: USDALightData[] = [];
  let cachedLightWorldMats: Float32Array[] | null = null;
  for (let li = 0; li < rawGltfLights.length; li++) {
    const l = rawGltfLights[li];
    if (
      (l?.shadow?.cast || l?.rectAreaLight) &&
      (l.type === 'directional' || l.type === 'spot' || l.type === 'point')
    ) {
      let orientation: [number, number, number, number] | undefined;
      if (l.rectAreaLight && Array.isArray(nodes)) {
        // Recover full world quaternion of the KHR_lights_punctual node so non-square RectLight keeps roll
        const lNodeIdx =
          typeof l.nodeIndex === 'number'
            ? l.nodeIndex
            : nodes.findIndex((nd: any) => nd?.extensions?.KHR_lights_punctual?.light === li);
        if (lNodeIdx >= 0 && lNodeIdx < nodes.length) {
          if (!cachedLightWorldMats) cachedLightWorldMats = resolveNodeWorldMatrices(gltf);
          const wm = cachedLightWorldMats[lNodeIdx];
          if (wm) orientation = decomposeMat4ToTRS(wm, 0).r;
        }
      }
      shadowLights.push({
        name: l.name || `Light_${li}`,
        type: l.type,
        color: l.color,
        intensity: l.intensity,
        position: l.position || [0, 5, 5],
        direction: l.direction,
        range: l.range,
        innerConeAngle: l.innerConeAngle,
        outerConeAngle: l.outerConeAngle,
        ...(l.shadow ? {shadow: l.shadow} : {}),
        ...(l.rectAreaLight ? {rectAreaLight: l.rectAreaLight} : {}),
        ...(orientation ? {orientation} : {}),
      });
    }
  }
  if (shadowLights.length > 0) {
    (result as {__usdaShadowLights?: USDALightData[]}).__usdaShadowLights =
      shadowLights;
  }
  const activeSceneIdx =
    typeof gltf?.scene === 'number' &&
    Array.isArray(gltf?.scenes) &&
    gltf.scene >= 0 &&
    gltf.scene < gltf.scenes.length
      ? gltf.scene
      : 0;
  const activeSceneExtras = gltf?.scenes?.[activeSceneIdx]?.extras;
  const rawUsdCamOpts = activeSceneExtras?.threeLive?.cameraOptions;
  if (
    rawUsdCamOpts &&
    typeof rawUsdCamOpts === 'object' &&
    !Array.isArray(rawUsdCamOpts) &&
    Object.keys(rawUsdCamOpts).length > 0
  ) {
    (result as {__usdaCameraOptions?: SceneCameraOptionsExtra}).__usdaCameraOptions =
      rawUsdCamOpts as SceneCameraOptionsExtra;
  }
  const rawUsdBloom = activeSceneExtras?.xr?.bloom;
  if (
    rawUsdBloom &&
    typeof rawUsdBloom === 'object' &&
    !Array.isArray(rawUsdBloom) &&
    rawUsdBloom.enabled !== false &&
    Number(rawUsdBloom.strength) > 0
  ) {
    (
      result as {
        __usdaSceneBloom?: {
          enabled: boolean;
          strength: number;
          threshold: number;
          radius: number;
        };
      }
    ).__usdaSceneBloom = {
      enabled: true,
      strength: finUsd(rawUsdBloom.strength, 0.35),
      threshold: finUsd(rawUsdBloom.threshold, 0.85),
      radius: finUsd(rawUsdBloom.radius, 0.4),
    };
  }
  const axr = gltf?.asset?.extras?.xr;
  const sxr = activeSceneExtras?.xr;
  const isXrObj = (v: unknown): v is Record<string, unknown> =>
    Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  if (isXrObj(axr) || isXrObj(sxr)) {
    const ux: Record<string, unknown> = {...(isXrObj(axr) ? axr : {}), ...(isXrObj(sxr) ? sxr : {})};
    if (isXrObj(axr) && isXrObj(sxr) && isXrObj(axr['moods']) && isXrObj(sxr['moods'])) {
      ux['moods'] = {...axr['moods'], ...sxr['moods']};
    }
    // tslint:disable-next-line:no-any
    (result as any).__usdaXr = ux;
  }

  return result;
}

// =========================================================================
// 5. USDA Text Formatting
// =========================================================================

/**
 * Sanitizes an untrusted string into a valid USD identifier (`^[A-Za-z_][A-Za-z0-9_]*$`),
 * preventing USDA scene graph and asset reference injection.
 */
export function sanitizeUsdIdentifier(
  name: string | undefined,
  fallback: string,
): string {
  if (!name || typeof name !== 'string') return fallback;
  let clean = name.replace(/[^A-Za-z0-9_]/g, '_');
  if (/^[0-9]/.test(clean)) {
    clean = '_' + clean;
  }
  return clean || fallback;
}

/**
 * Escapes backslashes and double quotes and strips ASCII control characters
 * (`\x00`–`\x1F`, `\x7F`) before interpolating an untrusted string into a USDA
 * double-quoted literal (P1-5 / WEB-11).
 */
export function sanitizeUsdStringLiteral(val: unknown): string {
  return String(val ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

function formatNum(n: number): string {
  if (n === 0 || n - n !== 0) return '0';
  const a = n < 0 ? -n : n;
  if (a < 1e-7) return '0';
  if (a < 1e9 && (n | 0) === n) return `${n}.0`;
  const str = Number(n.toFixed(5)).toString();
  return str.indexOf('.') === -1 ? `${str}.0` : str;
}

const f3 = (a: number, b: number, c: number): string =>
  `(${formatNum(a)}, ${formatNum(b)}, ${formatNum(c)})`;
const f4 = (a: number, b: number, c: number, d: number): string =>
  `(${formatNum(a)}, ${formatNum(b)}, ${formatNum(c)}, ${formatNum(d)})`;

function formatPointsArray(positions: Float32Array): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any)
      .__three_live_native_format_usda_points__;
    if (typeof nativeFn === 'function') {
      return nativeFn(positions);
    }
  }
  const posCount = positions.length / 3;
  const parts: string[] = new Array(posCount);
  for (let i = 0; i < posCount; i++) {
    parts[i] = f3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  }
  return parts.join(', ');
}

function formatUVsArray(uvs: Float32Array, posCount: number): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any).__three_live_native_format_usda_uvs__;
    if (typeof nativeFn === 'function') {
      return nativeFn(uvs);
    }
  }
  const parts: string[] = new Array(posCount);
  for (let i = 0; i < posCount; i++) {
    parts[i] = `(${formatNum(uvs[i * 2])}, ${formatNum(1.0 - uvs[i * 2 + 1])})`;
  }
  return parts.join(', ');
}

function formatIndicesArray(
  indices: Uint16Array | Uint32Array | number[],
): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any).__three_live_native_format_usda_ints__;
    if (typeof nativeFn === 'function') {
      return nativeFn(indices);
    }
  }
  return Array.from(indices).join(', ');
}

function formatFloatsArray(values: Float32Array): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any)
      .__three_live_native_format_usda_floats__;
    if (typeof nativeFn === 'function') {
      return nativeFn(values);
    }
  }
  const parts = new Array<string>(values.length);
  for (let i = 0; i < values.length; i++) parts[i] = formatNum(values[i]!);
  return parts.join(', ');
}

/**
 * Generates valid Universal Scene Description ASCII (.usda) text from mesh/node data.
 */
export function generateUSDAFromMeshes(
  meshes: USDAMeshData[],
  lights?: USDALightData[],
  options?: {includeAnchoringProperties?: boolean},
): string {
  return generateUSDAChunksFromMeshes(meshes, lights, options).join('');
}

function generateUSDAChunksFromMeshes(
  meshes: USDAMeshData[],
  lights?: USDALightData[],
  options?: {includeAnchoringProperties?: boolean},
): string[] {
  const rawShadowLights: USDALightData[] =
    lights ??
    (meshes as {__usdaShadowLights?: USDALightData[]}).__usdaShadowLights ??
    [];
  const activeShadowLights = rawShadowLights.filter(
    (l) => Boolean(l?.shadow?.cast || l?.rectAreaLight),
  );
  const materialsMap = new Map<
    string,
    {
      color: [number, number, number];
      roughness: number;
      metallic: number;
      clearcoat: number;
      clearcoatRoughness: number;
      ior: number;
      opacity: number;
      emissiveColor: [number, number, number];
      textures?: Array<USDAMeshTexture | undefined>;
      lightMapMeta?: USDALightMapMeta;
      hasUvs1?: boolean;
      tslGraph?: unknown;
      useDisplayColor?: boolean;
      useVertexOcclusion?: boolean;
      materialAnim?: USDAMaterialTimeSamples;
    }
  >();
  // Neutral (grayscale) COLOR_0 on textured meshes is baked vertex AO (e.g.
  // `createTree` bark). UsdPreviewSurface cannot multiply a diffuse texture by
  // a primvar, so it is exported as `primvars:displayOcclusion` → `occlusion`.
  const vertexAOCache = new Map<Float32Array, Float32Array | null>();
  const neutralVertexAO = (colors: Float32Array): Float32Array | null => {
    let ao = vertexAOCache.get(colors);
    if (ao !== undefined) return ao;
    const count = (colors.length / 3) | 0;
    const nat = callNativeSanitizeF32(colors, count, 3, 5);
    if (nat) {
      ao = nat[0] === 0 ? null : nat.subarray(8, 8 + count);
      vertexAOCache.set(colors, ao);
      return ao;
    }
    ao = new Float32Array(count);
    let occluded = false;
    for (let i = 0; i < count; i++) {
      const r = colors[i * 3]!;
      const g = colors[i * 3 + 1]!;
      const b = colors[i * 3 + 2]!;
      if (Math.abs(r - g) > 0.02 || Math.abs(g - b) > 0.02 || Math.abs(r - b) > 0.02) {
        ao = null;
        break;
      }
      const v = Math.min(1, Math.max(0, (r + g + b) / 3));
      if (v < 0.999) occluded = true;
      ao[i] = v;
    }
    if (ao && !occluded) ao = null;
    vertexAOCache.set(colors, ao);
    return ao;
  };
  const meshVertexAO = (m: USDAMeshData): Float32Array | null =>
    m.colors &&
    m.positions &&
    m.colors.length === m.positions.length &&
    m.textures?.[0] &&
    !m.textures?.[4]
      ? neutralVertexAO(m.colors)
      : null;

  let maxTimeCode = 0;
  const bumpTime = (arr?: number[]) => {
    if (arr && arr.length > 0) {
      const last = arr[arr.length - 1]!;
      if (last > maxTimeCode) maxTimeCode = last;
    }
  };
  let rootAnchorPlane: string | null = null;
  let hasAnyMorphTargets = false;
  let allSkins: USDASkinData[] = [];
  const skinBlendAnimByIdx = new Map<
    number,
    {
      shapeNames: string[];
      weightTimes?: number[];
      weights?: number[][];
      staticWeights?: number[];
    }
  >();
  const scanStack: USDAMeshData[] = [...meshes];
  while (scanStack.length > 0) {
    const m = scanStack.pop()!;
    if (m.morphTargets && m.morphTargets.length > 0) {
      hasAnyMorphTargets = true;
      if (m.skinIndex !== undefined && !skinBlendAnimByIdx.has(m.skinIndex)) {
        const shapeNames = m.morphTargets.map((mt, idx) =>
          sanitizeUsdIdentifier(mt.name, `Morph_${idx}`),
        );
        const hasAnimW = Boolean(
          m.timeSamples?.weightTimes &&
            m.timeSamples.weights &&
            m.timeSamples.weightTimes.length > 0,
        );
        const hasStaticW = Boolean(
          !hasAnimW && m.morphWeights && m.morphWeights.some((w) => Math.abs(w) > 1e-6),
        );
        if (hasAnimW || hasStaticW) {
          skinBlendAnimByIdx.set(m.skinIndex, {
            shapeNames,
            ...(hasAnimW
              ? {weightTimes: m.timeSamples!.weightTimes, weights: m.timeSamples!.weights}
              : {staticWeights: m.morphWeights}),
          });
        }
      }
    }
    if (m.skins && m.skins.length > 0 && allSkins.length === 0) {
      allSkins = m.skins;
      for (const sk of allSkins) bumpTime(sk.anim?.times);
    }
    const hasMeshGeo = !m.isXform && m.positions && m.positions.length > 0;
    if (hasMeshGeo) {
      const matName = sanitizeUsdIdentifier(m.materialName, 'DefaultMaterial');
      const hasVCol = Boolean(
        m.colors && m.colors.length === m.positions.length && !m.textures?.[0],
      );
      const hasVAO = meshVertexAO(m) !== null;
      const existingMat = materialsMap.get(matName);
      if (!existingMat) {
        materialsMap.set(matName, {
          useVertexOcclusion: hasVAO,
          color: m.color || [1, 1, 1],
          roughness: m.roughness ?? 0.5,
          metallic: m.metallic ?? 0.0,
          clearcoat: m.clearcoat ?? 0.0,
          clearcoatRoughness: m.clearcoatRoughness ?? 0.0,
          ior: m.ior ?? 1.5,
          opacity: m.opacity ?? 1.0,
          emissiveColor: m.emissiveColor || [0, 0, 0],
          textures: m.textures,
          lightMapMeta: m.lightMapMeta,
          hasUvs1: Boolean(m.uvs1 && m.uvs1.length > 0),
          tslGraph: m.tslGraph,
          useDisplayColor: hasVCol,
          materialAnim: m.materialAnim,
        });
      } else {
        if (hasVCol) existingMat.useDisplayColor = true;
        if (hasVAO) existingMat.useVertexOcclusion = true;
        if (m.uvs1 && m.uvs1.length > 0) existingMat.hasUvs1 = true;
        if (m.lightMapMeta && !existingMat.lightMapMeta) {
          existingMat.lightMapMeta = m.lightMapMeta;
        }
        if (m.materialAnim && !existingMat.materialAnim) {
          existingMat.materialAnim = m.materialAnim;
        }
      }
      if (m.materialAnim) {
        bumpTime(m.materialAnim.baseColor?.times);
        bumpTime(m.materialAnim.opacity?.times);
        bumpTime(m.materialAnim.emissive?.times);
        bumpTime(m.materialAnim.roughness?.times);
        bumpTime(m.materialAnim.metallic?.times);
      }
    }
    if (m.timeSamples) {
      bumpTime(m.timeSamples.times);
      bumpTime(m.timeSamples.visTimes);
      bumpTime(m.timeSamples.weightTimes);
    } else if (
      m.tslGraph &&
      maxTimeCode <= 0 &&
      JSON.stringify(m.tslGraph).includes('"time"')
    ) {
      maxTimeCode = 60;
    }
    if (m.xrTraits?.anchor && !rootAnchorPlane) {
      rootAnchorPlane =
        m.xrTraits.anchor === 'vertical' || m.xrTraits.anchor === 'wall'
          ? 'vertical'
          : 'horizontal';
    }
    if (m.children) {
      for (let i = m.children.length - 1; i >= 0; i--) {
        scanStack.push(m.children[i]);
      }
    }
  }

  let stageTiming = '';
  if (maxTimeCode > 0) {
    stageTiming = `startTimeCode = 0\nendTimeCode = ${formatNum(maxTimeCode)}\ntimeCodesPerSecond = 1.0\n`;
  }

  let rootAnchorAttrs = '';
  const anchorPlane =
    options?.includeAnchoringProperties === false
      ? null
      : rootAnchorPlane ??
        (options?.includeAnchoringProperties === true ? 'horizontal' : null);
  if (anchorPlane) {
    rootAnchorAttrs = `uniform token preliminary:anchoring:type = "plane"\nuniform token preliminary:planeAnchoring:alignment = "${anchorPlane}"\n`;
  }

  const formatMat4Usd = (m: Float32Array): string => {
    const r = (i: number) =>
      `(${formatNum(m[i]!)}, ${formatNum(m[i + 1]!)}, ${formatNum(m[i + 2]!)}, ${formatNum(m[i + 3]!)})`;
    return `( ${r(0)}, ${r(4)}, ${r(8)}, ${r(12)} )`;
  };
  const hasAnySkel = hasAnyMorphTargets || allSkins.length > 0;
  const rootPrimType = hasAnySkel ? 'SkelRoot' : 'Xform';
  const usedSkinNames = new Set<string>(['MorphSkeleton', 'Materials', 'Meshes', 'Lights', '_Prototypes']);
  const skinPrimNames = allSkins.map((sk, idx) => {
    const base = sanitizeUsdIdentifier(sk.name, `Skin_${idx}`);
    let nm = base;
    let s = 1;
    while (usedSkinNames.has(nm)) nm = `${base}_${s++}`;
    usedSkinNames.add(nm);
    return nm;
  });
  let skeletonDefs = '';
  // UsdSkelBindingAPI `skel:animationSource` only binds to Skeleton prims at
  // or beneath where it is authored, so each animated unskinned morph mesh
  // gets its own Skeleton carrying `skel:animationSource` + its SkelAnimation
  // (spliced into the header at MORPH_SKEL_PLACEHOLDER once meshes are emitted).
  const MORPH_SKEL_PLACEHOLDER = '\u0000TL_MORPH_SKELETONS\u0000';
  const morphSkelDefs: string[] = [];
  const morphSkelNameByMesh = new Map<unknown, string>();
  const identSkel = `uniform token[] joints = ["root"]
uniform matrix4d[] bindTransforms = [ ( (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1) ) ]
uniform matrix4d[] restTransforms = [ ( (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1) ) ]
`;
  // Shared identity skeleton for unanimated, zero-weight morph meshes; only
  // emitted (at MORPH_SKEL_PLACEHOLDER) if some mesh actually binds it.
  let sharedMorphSkelUsed = false;
  const formatSkinAnimChannels = (sk: USDASkinData): string => {
    if (!sk.anim || sk.anim.times.length === 0) return '';
    const jointsList = sk.joints.map((j) => `"${j}"`).join(', ');
    const tSamples = sk.anim.times
      .map(
        (t, k) =>
          `${formatNum(t)}: [${sk.anim!.translations[k]!.map((v) => `(${formatNum(v[0])}, ${formatNum(v[1])}, ${formatNum(v[2])})`).join(', ')}]`,
      )
      .join(', ');
    // OpenUSD quatf is (w, x, y, z) whereas glTF quaternion is (x, y, z, w)
    const rSamples = sk.anim.times
      .map(
        (t, k) =>
          `${formatNum(t)}: [${sk.anim!.rotations[k]!.map((q) => `(${formatNum(q[3])}, ${formatNum(q[0])}, ${formatNum(q[1])}, ${formatNum(q[2])})`).join(', ')}]`,
      )
      .join(', ');
    const sSamples = sk.anim.times
      .map(
        (t, k) =>
          `${formatNum(t)}: [${sk.anim!.scales[k]!.map((v) => `(${formatNum(v[0])}, ${formatNum(v[1])}, ${formatNum(v[2])})`).join(', ')}]`,
      )
      .join(', ');
    return `uniform token[] joints = [${jointsList}]\nfloat3[] translations.timeSamples = { ${tSamples} }\nquatf[] rotations.timeSamples = { ${rSamples} }\nhalf3[] scales.timeSamples = { ${sSamples} }\n`;
  };
  for (let si = 0; si < allSkins.length; si++) {
    const sk = allSkins[si]!;
    const skName = skinPrimNames[si]!;
    const jointsList = sk.joints.map((j) => `"${j}"`).join(', ');
    const bindList = sk.bindTransforms.map(formatMat4Usd).join(', ');
    const restList = sk.restTransforms.map(formatMat4Usd).join(', ');
    let skAnimDef = '';
    let skAnimRel = '';
    let animChannels = formatSkinAnimChannels(sk);
    const blendAnim = skinBlendAnimByIdx.get(si);
    if (blendAnim) {
      animChannels += `uniform token[] blendShapes = [${blendAnim.shapeNames.map((s) => `"${s}"`).join(', ')}]\n`;
      if (blendAnim.weightTimes && blendAnim.weights) {
        const wPairs = blendAnim.weightTimes
          .map(
            (t, k) =>
              `${formatNum(t)}: [${(blendAnim.weights![k] || []).map((v) => formatNum(v)).join(', ')}]`,
          )
          .join(', ');
        animChannels += `float[] blendShapeWeights.timeSamples = { ${wPairs} }\n`;
      } else if (blendAnim.staticWeights) {
        animChannels += `float[] blendShapeWeights = [${blendAnim.staticWeights.map((v) => formatNum(v)).join(', ')}]\n`;
      }
    }
    if (animChannels) {
      const animName = `${skName}_Anim`;
      skAnimRel = `rel skel:animationSource = <${animName}>\n`;
      skAnimDef = `def SkelAnimation "${animName}"\n{\n${animChannels}}\n`;
    }
    skeletonDefs += `def Skeleton "${skName}" (\nprepend apiSchemas = ["SkelBindingAPI"]\n)\n{\nuniform token[] joints = [${jointsList}]\nuniform matrix4d[] bindTransforms = [${bindList}]\nuniform matrix4d[] restTransforms = [${restList}]\n${skAnimRel}${skAnimDef}}\n`;
  }

  const rootCustomDataBlocks: string[] = [];
  const usdCamOpts = (meshes as {__usdaCameraOptions?: SceneCameraOptionsExtra})
    .__usdaCameraOptions;
  if (usdCamOpts && typeof usdCamOpts === 'object') {
    const camLines: string[] = [];
    if (typeof usdCamOpts.cameraTarget === 'string' && usdCamOpts.cameraTarget.trim()) {
      camLines.push(
        `string cameraTarget = "${sanitizeUsdStringLiteral(usdCamOpts.cameraTarget)}"`,
      );
    }
    if (typeof usdCamOpts.minCameraOrbit === 'string' && usdCamOpts.minCameraOrbit.trim()) {
      camLines.push(
        `string minCameraOrbit = "${sanitizeUsdStringLiteral(usdCamOpts.minCameraOrbit)}"`,
      );
    }
    if (typeof usdCamOpts.maxCameraOrbit === 'string' && usdCamOpts.maxCameraOrbit.trim()) {
      camLines.push(
        `string maxCameraOrbit = "${sanitizeUsdStringLiteral(usdCamOpts.maxCameraOrbit)}"`,
      );
    }
    if (typeof usdCamOpts.autoRotate === 'boolean') {
      camLines.push(`bool autoRotate = ${usdCamOpts.autoRotate ? 1 : 0}`);
    }
    if (typeof usdCamOpts.rotationPerSecond === 'string' && usdCamOpts.rotationPerSecond.trim()) {
      camLines.push(
        `string rotationPerSecond = "${sanitizeUsdStringLiteral(usdCamOpts.rotationPerSecond)}"`,
      );
    }
    if (typeof usdCamOpts.cameraControls === 'boolean') {
      camLines.push(`bool cameraControls = ${usdCamOpts.cameraControls ? 1 : 0}`);
    }
    if (typeof usdCamOpts.disablePan === 'boolean') {
      camLines.push(`bool disablePan = ${usdCamOpts.disablePan ? 1 : 0}`);
    }
    if (typeof usdCamOpts.disableZoom === 'boolean') {
      camLines.push(`bool disableZoom = ${usdCamOpts.disableZoom ? 1 : 0}`);
    }
    if (camLines.length > 0) {
      rootCustomDataBlocks.push(
        `  dictionary threeLive = {\n    dictionary cameraOptions = {\n      ${camLines.join('\n      ')}\n    }\n  }`,
      );
    }
  }
  const usdSceneBloom = (
    meshes as {
      __usdaSceneBloom?: {
        enabled: boolean;
        strength: number;
        threshold: number;
        radius: number;
      };
    }
  ).__usdaSceneBloom;
  // tslint:disable-next-line:no-any
  const ux = (meshes as any).__usdaXr || {};
  // USD lacks native universal distance fog; preserve canonical fog/sky/solar in customData.xr.
  const xrDicts: string[] = [];
  const rawUsdSky = typeof ux.sky === 'string' ? {mode: ux.sky} : ux.sky;
  const usdKeyRe = /^[A-Za-z_][A-Za-z0-9_]*$/;
  for (const [name, obj] of [
    ['bloom', usdSceneBloom?.enabled && usdSceneBloom.strength > 0 ? usdSceneBloom : null],
    ['fog', ux.fog],
    ['sky', rawUsdSky],
    ['solar', ux.solar],
  ] as const) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    const ls: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      if (!usdKeyRe.test(k) || v === null || v === undefined || typeof v === 'object') continue;
      if (typeof v === 'boolean') ls.push(`bool ${k} = ${v ? 1 : 0}`);
      else if (typeof v === 'number') {
        if (Number.isFinite(v)) ls.push(`double ${k} = ${formatNum(v)}`);
      } else if (typeof v === 'string') {
        ls.push(`string ${k} = "${sanitizeUsdStringLiteral(v)}"`);
      }
    }
    if (ls.length) xrDicts.push(`    dictionary ${name} = {\n      ${ls.join('\n      ')}\n    }`);
  }
  if (ux.moods && typeof ux.moods === 'object' && !Array.isArray(ux.moods) && Object.keys(ux.moods).length > 0) {
    xrDicts.push(`    string moodsJson = "${sanitizeUsdStringLiteral(JSON.stringify(ux.moods))}"`);
  }
  if (xrDicts.length) rootCustomDataBlocks.push(`  dictionary xr = {\n${xrDicts.join('\n')}\n  }`);
  const rootCustomDataMeta =
    rootCustomDataBlocks.length > 0
      ? `customData = {\n${rootCustomDataBlocks.join('\n')}\n}\n`
      : '';

  let usda = `#usda 1.0
(
defaultPrim = "Root"
metersPerUnit = 1.0
upAxis = "Y"
${stageTiming})

def ${rootPrimType} "Root" (
kind = "component"
${rootCustomDataMeta})
{
${rootAnchorAttrs}${skeletonDefs}${MORPH_SKEL_PLACEHOLDER}def Scope "Materials"
{
`;

  for (const [matName, matProps] of materialsMap.entries()) {
    const [r, g, b] = matProps.color;
    const [er, eg, eb] = matProps.emissiveColor;
    const matPath = `/Root/Materials/${matName}`;
    const [dt, mrt, nt, et, ot, lt] = matProps.textures || [];
    const conn = (n: string, o: string) =>
      `.connect = <${matPath}/${n}.outputs:${o}>`;
    const useVCol = Boolean(matProps.useDisplayColor && !dt);
    const ma = matProps.materialAnim;
    const fmtScalarTs = (tr: {times: number[]; values: number[]}) =>
      tr.times
        .map((t, k) => `${formatNum(t)}: ${formatNum(tr.values[k]!)}`)
        .join(', ');
    const fmtColorTs = (tr: {times: number[]; values: Array<[number, number, number]>}) =>
      tr.times
        .map((t, k) => `${formatNum(t)}: ${f3(tr.values[k]![0], tr.values[k]![1], tr.values[k]![2])}`)
        .join(', ');
    const diffuseLine = dt
      ? `color3f inputs:diffuseColor${conn('DiffuseTexture', 'rgb')}`
      : useVCol
        ? `color3f inputs:diffuseColor${conn('DisplayColorReader', 'result')}`
        : ma?.baseColor
          ? `color3f inputs:diffuseColor.timeSamples = { ${fmtColorTs(ma.baseColor)} }`
          : `color3f inputs:diffuseColor = ${f3(r, g, b)}`;
    const mrLines = mrt
      ? `float inputs:metallic${conn('MetallicRoughnessTexture', 'b')}\nfloat inputs:roughness${conn('MetallicRoughnessTexture', 'g')}`
      : `${ma?.metallic ? `float inputs:metallic.timeSamples = { ${fmtScalarTs(ma.metallic)} }` : `float inputs:metallic = ${formatNum(matProps.metallic)}`}\n${ma?.roughness ? `float inputs:roughness.timeSamples = { ${fmtScalarTs(ma.roughness)} }` : `float inputs:roughness = ${formatNum(matProps.roughness)}`}`;
    let extraInputs = '';
    if (matProps.clearcoat > 0) {
      extraInputs += `float inputs:clearcoat = ${formatNum(matProps.clearcoat)}\n`;
      extraInputs += `float inputs:clearcoatRoughness = ${formatNum(matProps.clearcoatRoughness)}\n`;
    }
    if (matProps.ior !== 1.5) {
      extraInputs += `float inputs:ior = ${formatNum(matProps.ior)}\n`;
    }
    if (ma?.opacity) {
      extraInputs += `float inputs:opacity.timeSamples = { ${fmtScalarTs(ma.opacity)} }\n`;
    } else if (matProps.opacity < 1.0) {
      extraInputs += `float inputs:opacity = ${formatNum(matProps.opacity)}\n`;
    }
    const bindLightmapAsEmissive = Boolean(
      lt && !et && !ma?.emissive && er <= 0 && eg <= 0 && eb <= 0,
    );
    if (et) {
      extraInputs += `color3f inputs:emissiveColor${conn('EmissiveTexture', 'rgb')}\n`;
    } else if (ma?.emissive) {
      extraInputs += `color3f inputs:emissiveColor.timeSamples = { ${fmtColorTs(ma.emissive)} }\n`;
    } else if (er > 0 || eg > 0 || eb > 0) {
      extraInputs += `color3f inputs:emissiveColor = ${f3(er, eg, eb)}\n`;
    } else if (bindLightmapAsEmissive) {
      extraInputs += `color3f inputs:emissiveColor${conn('LightmapTexture', 'rgb')}\n`;
    }
    if (nt) {
      extraInputs += `normal3f inputs:normal${conn('NormalTexture', 'rgb')}\n`;
    }
    const useVAO = Boolean(matProps.useVertexOcclusion && dt && !ot);
    if (ot) {
      extraInputs += `float inputs:occlusion${conn('OcclusionTexture', 'r')}\n`;
    } else if (useVAO) {
      extraInputs += `float inputs:occlusion${conn('VertexOcclusionReader', 'result')}\n`;
    }
    let texShaders = '';
    const lmUsesSt1 = Boolean(bindLightmapAsEmissive && lt?.texCoord === 1 && matProps.hasUvs1);
    const needsSt0 = Boolean(dt || mrt || nt || et || ot || (bindLightmapAsEmissive && !lmUsesSt1));
    if (needsSt0 || lmUsesSt1) {
      if (needsSt0) {
        texShaders += `def Shader "PrimvarReader"\n{\nuniform token info:id = "UsdPrimvarReader_float2"\nstring inputs:varname = "st"\nfloat2 outputs:result\n}\n`;
      }
      if (lmUsesSt1) {
        texShaders += `def Shader "PrimvarReader1"\n{\nuniform token info:id = "UsdPrimvarReader_float2"\nstring inputs:varname = "st1"\nfloat2 outputs:result\n}\n`;
      }
      const emitTex = (
        nodeName: string,
        tex: USDAMeshTexture | undefined,
        cs: 'sRGB' | 'raw',
        outs: string,
        readerName = 'PrimvarReader',
      ) => {
        if (!tex) return;
        const sc = tex.scale
          ? `float4 inputs:scale = ${f4(tex.scale[0], tex.scale[1], tex.scale[2], tex.scale[3])}\n`
          : '';
        const bi = tex.bias
          ? `float4 inputs:bias = ${f4(tex.bias[0], tex.bias[1], tex.bias[2], tex.bias[3])}\n`
          : '';
        texShaders += `def Shader "${nodeName}"\n{\nuniform token info:id = "UsdUVTexture"\nasset inputs:file = @${sanitizeUsdStringLiteral(tex.file).replace(/@/g, '')}@\nfloat2 inputs:st${conn(readerName, 'result')}\ntoken inputs:sourceColorSpace = "${cs}"\ntoken inputs:wrapS = "${tex.wrapS || 'repeat'}"\ntoken inputs:wrapT = "${tex.wrapT || 'repeat'}"\n${sc}${bi}${outs}}\n`;
      };
      emitTex('DiffuseTexture', dt, 'sRGB', 'float3 outputs:rgb\n');
      emitTex(
        'MetallicRoughnessTexture',
        mrt,
        'raw',
        'float outputs:g\nfloat outputs:b\n',
      );
      emitTex('NormalTexture', nt, 'raw', 'float3 outputs:rgb\n');
      emitTex('EmissiveTexture', et, 'sRGB', 'float3 outputs:rgb\n');
      emitTex('OcclusionTexture', ot, 'raw', 'float outputs:r\n');
      if (bindLightmapAsEmissive) {
        emitTex(
          'LightmapTexture',
          lt,
          'sRGB',
          'float3 outputs:rgb\n',
          lmUsesSt1 ? 'PrimvarReader1' : 'PrimvarReader',
        );
      }
    }
    if (useVCol) {
      texShaders += `def Shader "DisplayColorReader"\n{\nuniform token info:id = "UsdPrimvarReader_float3"\nstring inputs:varname = "displayColor"\nfloat3 inputs:fallback = ${f3(r, g, b)}\nfloat3 outputs:result\n}\n`;
    }
    if (useVAO) {
      texShaders += `def Shader "VertexOcclusionReader"\n{\nuniform token info:id = "UsdPrimvarReader_float"\nstring inputs:varname = "displayOcclusion"\nfloat inputs:fallback = 1\nfloat outputs:result\n}\n`;
    }
    let pbrInputs = `${diffuseLine}\n${mrLines}\n${extraInputs}`;
    const tslUsd =
      matProps.tslGraph &&
      getSharedRegistry().tslUsdzSerializer?.(
        matProps.tslGraph,
        matName,
        pbrInputs,
      );
    if (tslUsd) {
      pbrInputs = tslUsd.surfaceInputsUsda || pbrInputs;
      texShaders += tslUsd.nodeGraphUsda;
    }
    let matCustomMeta = '';
    if (matProps.lightMapMeta && (!bindLightmapAsEmissive || matProps.lightMapMeta.moods)) {
      const lm = matProps.lightMapMeta;
      const safeTc = Number.isFinite(lm.texCoord) ? Math.max(0, Math.floor(lm.texCoord)) : 0;
      const fileLine = lm.file ? `string lightMap = "${sanitizeUsdStringLiteral(lm.file)}"\n` : '';
      const moodsLine = lm.moods
        ? `\nstring lightMapMoods = "${sanitizeUsdStringLiteral(JSON.stringify(lm.moods))}"`
        : '';
      matCustomMeta = ` (\ncustomData = {\ndictionary xr = {\n${fileLine}double lightMapIntensity = ${formatNum(lm.intensity)}\nint lightMapTexCoord = ${safeTc}${moodsLine}\n}\n}\n)`;
    }
    usda += `def Material "${matName}"${matCustomMeta}
{
def Shader "PBRShader"
{
uniform token info:id = "UsdPreviewSurface"
${pbrInputs}token outputs:surface
}
token outputs:surface${conn('PBRShader', 'surface')}
${texShaders}}
`;
  }

  usda += `}
def Scope "Meshes"
{
`;

  const xrSer = getSharedRegistry().xrTraitSerializer;
  const PLAIN_MESH_META = {
    header: ' (\nprepend apiSchemas = ["MaterialBindingAPI"]\n)',
    body: '',
    tail: '',
  };
  const PLAIN_XFORM_META = {header: '', body: '', tail: ''};
  const FALLBACK_XR_KEYS = [
    'grab',
    'billboard',
    'follow',
    'anchor',
    'physics',
    'collider',
    'boundsIgnore',
  ];
  const xrUsdWeakCache = new WeakMap<
    object,
    {lines: string[]; prims: string}
  >();
  const xrUsdKeyCache = new Map<string, {lines: string[]; prims: string}>();
  const resolveXrUsd = (
    xr: XRMeshTraits,
  ): {lines: string[]; prims: string} => {
    const byRef = xrUsdWeakCache.get(xr);
    if (byRef) return byRef;
    let primKey: string | null = null;
    const rec = xr as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length <= 6) {
      let acc = '';
      let ok = true;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i]!;
        const v = rec[k];
        const t = typeof v;
        if (
          v !== null &&
          t !== 'string' &&
          t !== 'number' &&
          t !== 'boolean' &&
          t !== 'undefined'
        ) {
          ok = false;
          break;
        }
        acc += `${k}\u0001${t}\u0001${String(v)}\u0000`;
      }
      if (ok) {
        primKey = acc;
        const byKey = xrUsdKeyCache.get(primKey);
        if (byKey) {
          xrUsdWeakCache.set(xr, byKey);
          return byKey;
        }
      }
    }
    const lines: string[] =
      xrSer?.usdLines(xr, sanitizeUsdStringLiteral) ?? [];
    if (!lines.length) {
      for (let i = 0; i < FALLBACK_XR_KEYS.length; i++) {
        const k = FALLBACK_XR_KEYS[i]!;
        const v: unknown =
          k === 'follow' && typeof xr.follow === 'object'
            ? (xr.follow.mode ?? 'head')
            : rec[k];
        if (v !== undefined && (k !== 'boundsIgnore' || v === true)) {
          lines.push(
            typeof v === 'boolean'
              ? `bool ${k} = ${v ? 1 : 0}`
              : `string ${k} = "${sanitizeUsdStringLiteral(v)}"`,
          );
        }
      }
    }
    const entry = {lines, prims: xrSer?.usdPrims?.(xr) ?? ''};
    xrUsdWeakCache.set(xr, entry);
    if (primKey !== null && xrUsdKeyCache.size < 512) {
      xrUsdKeyCache.set(primKey, entry);
    }
    return entry;
  };

  const formatPrimMeta = (
    xr: XRMeshTraits | undefined,
    isMesh: boolean,
    invisible?: boolean,
    hasMorphs?: boolean,
    visTimeSamples?: {visTimes?: number[]; visibilities?: boolean[]},
  ): {header: string; body: string; tail: string} => {
    if (!xr && !invisible && !hasMorphs && !visTimeSamples?.visTimes?.length) {
      return isMesh ? PLAIN_MESH_META : PLAIN_XFORM_META;
    }
    const schemas: string[] = [];
    if (isMesh) schemas.push('"MaterialBindingAPI"');
    if (isMesh && hasMorphs) schemas.push('"SkelBindingAPI"');
    const hasRigidBody = Boolean(
      xr?.rigidBody &&
        xr.rigidBody !== 'none' &&
        (typeof xr.rigidBody !== 'object' || xr.rigidBody.enabled !== false),
    );
    const hasPhysics = Boolean(
      (xr?.physics && xr.physics !== 'none') || hasRigidBody,
    );
    const isColliderOnly =
      typeof xr?.collider === 'string' &&
      /^(only|proxy|invisible)$/i.test(xr.collider.trim());
    if (hasPhysics) {
      schemas.push(
        ...(hasRigidBody
          ? [
              '"PhysicsBodyAPI"',
              '"PhysicsRigidBodyAPI"',
              '"PhysicsCollisionAPI"',
              '"PhysicsMassAPI"',
            ]
          : ['"PhysicsBodyAPI"', '"PhysicsCollisionAPI"']),
      );
    } else if (isColliderOnly) {
      schemas.push('"PhysicsCollisionAPI"');
    }
    const metaLines: string[] = [];
    if (schemas.length > 0) {
      metaLines.push(`prepend apiSchemas = [${schemas.join(', ')}]`);
    }
    const cachedXr = xr ? resolveXrUsd(xr) : null;
    if (cachedXr && cachedXr.lines.length > 0) {
      metaLines.push(
        `customData = {\n  dictionary xr = {\n    ${cachedXr.lines.join('\n    ')}\n  }\n}`,
      );
    }
    const header = metaLines.length > 0 ? ` (\n${metaLines.join('\n')}\n)` : '';
    let body = '';
    if (
      visTimeSamples?.visTimes &&
      visTimeSamples.visibilities &&
      visTimeSamples.visTimes.length > 0
    ) {
      const vPairs = visTimeSamples.visTimes
        .map(
          (t, idx) =>
            `${formatNum(t)}: "${visTimeSamples.visibilities![idx] ? 'inherited' : 'invisible'}"`,
        )
        .join(', ');
      body = `token visibility.timeSamples = { ${vPairs} }\n`;
    } else if (invisible || isColliderOnly) {
      body = 'uniform token visibility = "invisible"\n';
    }
    if (hasPhysics) {
      // tslint:disable-next-line:no-any Compact physics trait inspection.
      const rb: any = xr?.rigidBody ?? xr?.physics;
      const mode = rb?.body ?? rb?.mode ?? rb;
      body += `bool physics:rigidBodyEnabled = true\nbool physics:kinematicEnabled = ${mode === 'static' || mode === 'kinematic'}\n`;
      if (rb?.mass > 0 && Number.isFinite(rb.mass)) {
        body += `float physics:mass = ${formatNum(rb.mass)}\n`;
      }
    }
    if (hasPhysics || isColliderOnly) {
      body += 'bool physics:collisionEnabled = true\n';
    }
    const parsedAe = readAudioEmitter(xr);
    const tail =
      (parsedAe
        ? `def SpatialAudio "AudioEmitter"\n{\n${parsedAe.src ? `asset inputs:file = @${sanitizeUsdStringLiteral(parsedAe.src).replace(/@/g, '')}@\n` : ''}uniform token inputs:auralMode = "${parsedAe.isGlobal ? 'nonSpatial' : 'spatial'}"\nuniform token inputs:playbackMode = "${parsedAe.loop ? 'loopFromStart' : 'onceFromStart'}"\ndouble gain = ${formatNum(parsedAe.volume)}\n}\n`
        : '') + (cachedXr ? cachedXr.prims : '');
    return {header, body, tail};
  };

  const formatXformOps = (node: USDAMeshData): string => {
    if (node.timeSamples && node.timeSamples.times.length > 0) {
      const ts = node.timeSamples;
      const fmtTs = <T>(arr: T[] | undefined, fb: T, fn: (v: T) => string) =>
        ts.times
          .map((t, idx) => `${formatNum(t)}: ${fn(arr?.[idx] || fb)}`)
          .join(', ');
      const tSamples = fmtTs(ts.translations, [0, 0, 0], (p) =>
        f3(p[0], p[1], p[2]),
      );
      const rSamples = fmtTs(ts.rotations, [0, 0, 0, 1], (q) => {
        const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
        return f4(q[3] / len, q[0] / len, q[1] / len, q[2] / len);
      });
      const sSamples = fmtTs(ts.scales, [1, 1, 1], (s) => f3(s[0], s[1], s[2]));
      return `double3 xformOp:translate.timeSamples = { ${tSamples} }\nquatf xformOp:orient.timeSamples = { ${rSamples} }\ndouble3 xformOp:scale.timeSamples = { ${sSamples} }\nuniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]\n`;
    }
    const ops: string[] = [];
    let out = '';
    const t = node.translation;
    if (
      t &&
      (Math.abs(t[0]) > 1e-7 || Math.abs(t[1]) > 1e-7 || Math.abs(t[2]) > 1e-7)
    ) {
      out += `double3 xformOp:translate = ${f3(t[0], t[1], t[2])}\n`;
      ops.push('"xformOp:translate"');
    }
    const q = node.rotation;
    if (q) {
      const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
      const qx = q[0] / len,
        qy = q[1] / len,
        qz = q[2] / len,
        qw = q[3] / len;
      if (1 - Math.abs(qw) > 1e-7 || Math.hypot(qx, qy, qz) > 1e-7) {
        out += `quatf xformOp:orient = ${f4(qw, qx, qy, qz)}\n`;
        ops.push('"xformOp:orient"');
      }
    }
    const s = node.scale;
    if (
      s &&
      (Math.abs(s[0] - 1) > 1e-7 ||
        Math.abs(s[1] - 1) > 1e-7 ||
        Math.abs(s[2] - 1) > 1e-7)
    ) {
      out += `float3 xformOp:scale = ${f3(s[0], s[1], s[2])}\n`;
      ops.push('"xformOp:scale"');
    }
    if (ops.length > 0) {
      out += `uniform token[] xformOpOrder = [${ops.join(', ')}]\n`;
    }
    return out;
  };

  interface CachedMeshGeomStr {
    indices: USDAMeshData['indices'];
    normals: USDAMeshData['normals'];
    uvs: USDAMeshData['uvs'];
    uvs1: USDAMeshData['uvs1'];
    colors: USDAMeshData['colors'];
    geomBody: string;
  }
  const meshGeomStrCache = new Map<USDAMeshData['positions'], CachedMeshGeomStr>();
  const vertexAOStrCache = new Map<Float32Array, string>();

  const formatMeshBody = (mesh: USDAMeshData): string => {
    const cached = meshGeomStrCache.get(mesh.positions);
    let body: string;
    if (
      cached &&
      cached.indices === mesh.indices &&
      cached.normals === mesh.normals &&
      cached.uvs === mesh.uvs &&
      cached.uvs1 === mesh.uvs1 &&
      cached.colors === mesh.colors
    ) {
      body = cached.geomBody;
    } else {
      const posCount = (mesh.positions.length / 3) | 0;
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity;
      let maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      const natBounds =
        posCount > 0 ? callNativeSanitizeF32(mesh.positions, posCount, 3, 1) : null;
      if (natBounds && natBounds[0] === 0) {
        minX = natBounds[1]!;
        minY = natBounds[2]!;
        minZ = natBounds[3]!;
        maxX = natBounds[4]!;
        maxY = natBounds[5]!;
        maxZ = natBounds[6]!;
      } else {
        for (let i = 0; i < posCount; i++) {
          const x = mesh.positions[i * 3];
          const y = mesh.positions[i * 3 + 1];
          const z = mesh.positions[i * 3 + 2];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        if (!isFinite(minX)) {
          minX = minY = minZ = -1;
          maxX = maxY = maxZ = 1;
        }
      }
      const triCount = Math.floor(mesh.indices.length / 3);
      const faceVertexCountsStr =
        triCount > 0
          ? triCount === 1
            ? '3'
            : '3, '.repeat(triCount - 1) + '3'
          : '';
      body = `float3[] extent = [${f3(minX, minY, minZ)}, ${f3(maxX, maxY, maxZ)}]
int[] faceVertexCounts = [${faceVertexCountsStr}]
int[] faceVertexIndices = [${formatIndicesArray(mesh.indices)}]
point3f[] points = [${formatPointsArray(mesh.positions)}]
`;
      if (mesh.normals && mesh.normals.length === mesh.positions.length) {
        body += `normal3f[] normals = [${formatPointsArray(mesh.normals)}] (
interpolation = "vertex"
)
`;
      }
      if (mesh.uvs && mesh.uvs.length === posCount * 2) {
        body += `texCoord2f[] primvars:st = [${formatUVsArray(mesh.uvs, posCount)}] (
interpolation = "vertex"
)
`;
      }
      if (mesh.uvs1 && mesh.uvs1.length === posCount * 2) {
        body += `texCoord2f[] primvars:st1 = [${formatUVsArray(mesh.uvs1, posCount)}] (
interpolation = "vertex"
)
`;
      }
      if (mesh.colors && mesh.colors.length === mesh.positions.length) {
        body += `color3f[] primvars:displayColor = [${formatPointsArray(mesh.colors)}] (
interpolation = "vertex"
)
`;
      }
      meshGeomStrCache.set(mesh.positions, {
        indices: mesh.indices,
        normals: mesh.normals,
        uvs: mesh.uvs,
        uvs1: mesh.uvs1,
        colors: mesh.colors,
        geomBody: body,
      });
    }
    const vao = meshVertexAO(mesh);
    if (vao) {
      let aoStr = vertexAOStrCache.get(vao);
      if (aoStr === undefined) {
        aoStr = `float[] primvars:displayOcclusion = [${formatFloatsArray(vao)}] (\ninterpolation = "vertex"\n)\n`;
        vertexAOStrCache.set(vao, aoStr);
      }
      body += aoStr;
    }
    const matBinding = sanitizeUsdIdentifier(
      mesh.materialName,
      'DefaultMaterial',
    );
    body += `rel material:binding = </Root/Materials/${matBinding}>\n`;
    if (mesh.castShadow === false && activeShadowLights.length > 0) {
      body += `bool primvars:doNotCastShadows = 1\n`;
    }
    const hasSkin =
      typeof mesh.skinIndex === 'number' &&
      mesh.skinIndex >= 0 &&
      mesh.skinIndex < skinPrimNames.length &&
      Boolean(mesh.jointIndices && mesh.jointWeights);
    if (hasSkin) {
      const skName = skinPrimNames[mesh.skinIndex!]!;
      body += `rel skel:skeleton = </Root/${skName}>\n`;
      body += `matrix4d primvars:skel:geomBindTransform = ( (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1) )\n`;
      body += `int[] primvars:skel:jointIndices = [${formatIndicesArray(mesh.jointIndices!)}] (\nelementSize = 4\ninterpolation = "vertex"\n)\n`;
      body += `float[] primvars:skel:jointWeights = [${formatFloatsArray(mesh.jointWeights!)}] (\nelementSize = 4\ninterpolation = "vertex"\n)\n`;
    }
    if (mesh.morphTargets && mesh.morphTargets.length > 0) {
      const shapeNames = mesh.morphTargets.map((mt, idx) =>
        sanitizeUsdIdentifier(mt.name, `Morph_${idx}`),
      );
      const hasAnimWeights = Boolean(
        mesh.timeSamples?.weightTimes &&
          mesh.timeSamples.weights &&
          mesh.timeSamples.weightTimes.length > 0,
      );
      const hasStaticWeights = Boolean(
        !hasAnimWeights &&
          mesh.morphWeights &&
          mesh.morphWeights.some((w) => Math.abs(w) > 1e-6),
      );
      const shapeTokens = shapeNames.map((s) => `"${s}"`).join(', ');
      if (!hasSkin) {
        let skelName = 'MorphSkeleton';
        if (hasAnimWeights || hasStaticWeights) {
          skelName = morphSkelNameByMesh.get(mesh) ?? '';
          if (!skelName) {
            const base = `${sanitizeUsdIdentifier(mesh.name, 'Mesh')}_MorphSkel`;
            skelName = base;
            for (let n = 1; usedSkinNames.has(skelName); n++) skelName = `${base}_${n}`;
            usedSkinNames.add(skelName);
            morphSkelNameByMesh.set(mesh, skelName);
            const ts = mesh.timeSamples;
            const weightsLine = hasAnimWeights
              ? `float[] blendShapeWeights.timeSamples = { ${ts!.weightTimes!.map((t, k) => `${formatNum(t)}: [${(ts!.weights![k] || []).map(formatNum).join(', ')}]`).join(', ')} }`
              : `float[] blendShapeWeights = [${mesh.morphWeights!.map(formatNum).join(', ')}]`;
            morphSkelDefs.push(
              `def Skeleton "${skelName}" (\nprepend apiSchemas = ["SkelBindingAPI"]\n)\n{\n${identSkel}rel skel:animationSource = <MorphAnim>\ndef SkelAnimation "MorphAnim"\n{\nuniform token[] blendShapes = [${shapeTokens}]\n${weightsLine}\n}\n}\n`,
            );
          }
        }
        if (skelName === 'MorphSkeleton') sharedMorphSkelUsed = true;
        body += `rel skel:skeleton = </Root/${skelName}>\n`;
      }
      body += `uniform token[] skel:blendShapes = [${shapeTokens}]\n`;
      body += `rel skel:blendShapeTargets = [${shapeNames.map((s) => `<${s}>`).join(', ')}]\n`;
      for (let ti = 0; ti < mesh.morphTargets.length; ti++) {
        const mt = mesh.morphTargets[ti]!;
        body += `def BlendShape "${shapeNames[ti]}"\n{\nuniform vector3f[] offsets = [${formatPointsArray(mt.offsets)}]\n`;
        if (mt.normalOffsets && mt.normalOffsets.length === mt.offsets.length) {
          body += `uniform vector3f[] normalOffsets = [${formatPointsArray(mt.normalOffsets)}]\n`;
        }
        body += `}\n`;
      }
    }
    return body;
  };

  interface ProtoBucket {
    indices: USDAMeshData['indices'];
    normals: USDAMeshData['normals'];
    uvs: USDAMeshData['uvs'];
    colors: USDAMeshData['colors'];
    materialName: string | undefined;
    castShadow: boolean | undefined;
    count: number;
    sample: USDAMeshData;
    protoName?: string;
  }
  const protoByPos = new Map<USDAMeshData['positions'], ProtoBucket[]>();
  const isInstEligible = (n: USDAMeshData): boolean =>
    !n.isXform &&
    n.positions.length > 0 &&
    !(n.children && n.children.length > 0) &&
    !(n.morphTargets && n.morphTargets.length > 0) &&
    n.skinIndex === undefined &&
    !n.xrTraits &&
    !n.timeSamples;
  const findOrInsertProto = (n: USDAMeshData, create: boolean): ProtoBucket | undefined => {
    let list = protoByPos.get(n.positions);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (
          b.indices === n.indices &&
          b.normals === n.normals &&
          b.uvs === n.uvs &&
          b.colors === n.colors &&
          b.materialName === n.materialName &&
          b.castShadow === n.castShadow
        ) {
          return b;
        }
      }
    }
    if (!create) return undefined;
    const entry: ProtoBucket = {
      indices: n.indices,
      normals: n.normals,
      uvs: n.uvs,
      colors: n.colors,
      materialName: n.materialName,
      castShadow: n.castShadow,
      count: 0,
      sample: n,
    };
    if (!list) {
      list = [entry];
      protoByPos.set(n.positions, list);
    } else {
      list.push(entry);
    }
    return entry;
  };
  {
    const countStack: USDAMeshData[] = [];
    for (let i = meshes.length - 1; i >= 0; i--) countStack.push(meshes[i]);
    while (countStack.length > 0) {
      const n = countStack.pop()!;
      if (isInstEligible(n)) {
        findOrInsertProto(n, true)!.count++;
      } else if (n.children && n.children.length > 0) {
        for (let i = n.children.length - 1; i >= 0; i--) countStack.push(n.children[i]);
      }
    }
  }
  const sharedProtos: ProtoBucket[] = [];
  protoByPos.forEach((list) => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].count >= 2) {
        list[i].protoName = `Proto_${sharedProtos.length}`;
        sharedProtos.push(list[i]);
      }
    }
  });

  type EmitTask =
    | {close: true}
    | {close?: false; node: USDAMeshData; siblings: Set<string>};
  const rootSiblings = new Set<string>(sharedProtos.length > 0 ? ['_Prototypes'] : []);
  const emitStack: EmitTask[] = [];
  for (let i = meshes.length - 1; i >= 0; i--) {
    emitStack.push({node: meshes[i], siblings: rootSiblings});
  }

  const usdaChunks: string[] = [usda];
  if (sharedProtos.length > 0) {
    usdaChunks.push(`class "_Prototypes"\n{\n`);
    for (let i = 0; i < sharedProtos.length; i++) {
      const pb = sharedProtos[i];
      usdaChunks.push(
        `def Xform "${pb.protoName}"\n{\ndef Mesh "Mesh" (\nprepend apiSchemas = ["MaterialBindingAPI"]\n)\n{\n${formatMeshBody(pb.sample)}}\n}\n`,
      );
    }
    usdaChunks.push(`}\n`);
  }
  let primIdx = 0;
  while (emitStack.length > 0) {
    const item = emitStack.pop()!;
    if (item.close) {
      usdaChunks.push(`}\n`);
      continue;
    }
    const {node, siblings} = item;
    const isXformOnly = Boolean(node.isXform || node.positions.length === 0);
    const safeName = uniqName(
      siblings,
      sanitizeUsdIdentifier(
        node.name,
        isXformOnly ? `Group_${primIdx}` : `Mesh_${primIdx}`,
      ),
    );
    primIdx++;

    const kids = node.children || [];
    if (isXformOnly) {
      const meta = formatPrimMeta(
        node.xrTraits,
        false,
        node.invisible,
        false,
        node.timeSamples,
      );
      usdaChunks.push(
        `def Xform "${safeName}"${meta.header}\n{\n${meta.body}${formatXformOps(node)}${meta.tail}`,
      );
      emitStack.push({close: true});
      const childSiblings = new Set<string>();
      for (let i = kids.length - 1; i >= 0; i--) {
        emitStack.push({node: kids[i], siblings: childSiblings});
      }
    } else if (kids.length > 0) {
      // Avoid nested Gprims: wrap mesh + children inside a parent Xform.
      const xformMeta = formatPrimMeta(
        node.xrTraits,
        false,
        node.invisible,
        false,
        node.timeSamples,
      );
      const meshChildName = `${safeName}_mesh`;
      const hasSkelBind = Boolean(
        (node.morphTargets && node.morphTargets.length > 0) ||
          node.skinIndex !== undefined,
      );
      const meshSchemas = hasSkelBind
        ? '["MaterialBindingAPI", "SkelBindingAPI"]'
        : '["MaterialBindingAPI"]';
      const xformOpsStr = formatXformOps(node);
      usdaChunks.push(
        `def Xform "${safeName}"${xformMeta.header}\n{\n${xformMeta.body}${xformOpsStr}${xformMeta.tail}`,
        `def Mesh "${meshChildName}" (\nprepend apiSchemas = ${meshSchemas}\n)\n{\n${formatMeshBody(node)}}\n`,
      );
      emitStack.push({close: true});
      const childSiblings = new Set<string>([meshChildName]);
      for (let i = kids.length - 1; i >= 0; i--) {
        emitStack.push({node: kids[i], siblings: childSiblings});
      }
    } else {
      const pb = isInstEligible(node) ? findOrInsertProto(node, false) : undefined;
      if (pb?.protoName) {
        const visLine = node.invisible ? 'uniform token visibility = "invisible"\n' : '';
        usdaChunks.push(
          `def Xform "${safeName}" (\ninstanceable = true\nprepend references = </Root/_Prototypes/${pb.protoName}>\n)\n{\n${visLine}${formatXformOps(node)}}\n`,
        );
      } else {
        const hasSkelBind = Boolean(
          (node.morphTargets && node.morphTargets.length > 0) ||
            node.skinIndex !== undefined,
        );
        const meta = formatPrimMeta(
          node.xrTraits,
          true,
          node.invisible,
          hasSkelBind,
          node.timeSamples,
        );
        const xformOpsStr = node.skinIndex !== undefined ? '' : formatXformOps(node);
        usdaChunks.push(
          `def Mesh "${safeName}"${meta.header}\n{\n${meta.body}${xformOpsStr}${formatMeshBody(node)}${meta.tail}}\n`,
        );
      }
    }
  }
  usdaChunks[0] = usdaChunks[0]!.replace(
    MORPH_SKEL_PLACEHOLDER,
    () =>
      (sharedMorphSkelUsed ? `def Skeleton "MorphSkeleton"\n{\n${identSkel}}\n` : '') +
      morphSkelDefs.join(''),
  );

  let usdaTail = `}\n`;

  if (activeShadowLights.length > 0) {
    usdaTail += `def Scope "Lights"\n{\n`;
    const usedLightNames = new Set<string>();
    for (let li = 0; li < activeShadowLights.length; li++) {
      const l = activeShadowLights[li];
      const lName = uniqName(
        usedLightNames,
        sanitizeUsdIdentifier(l.name, `Light_${li}`),
      );
      const isRect = Boolean(l.rectAreaLight);
      const primType = isRect
        ? 'RectLight'
        : l.type === 'directional'
          ? 'DistantLight'
          : l.type === 'spot'
            ? 'DiskLight'
            : 'SphereLight';
      const hasShd = Boolean(l.shadow?.cast);
      const schemas = isRect
        ? hasShd
          ? '["ShadowAPI"]'
          : ''
        : l.type === 'spot'
          ? '["ShapingAPI", "ShadowAPI"]'
          : '["ShadowAPI"]';
      const [cr, cg, cb] = l.color || [1, 1, 1];
      const [px, py, pz] = l.position || [0, 5, 5];
      let dirX = -px;
      let dirY = -py;
      let dirZ = -pz;
      if (l.direction && l.direction.length >= 3) {
        if (l.type === 'directional') {
          dirX = -l.direction[0];
          dirY = -l.direction[1];
          dirZ = -l.direction[2];
        } else {
          dirX = l.direction[0];
          dirY = l.direction[1];
          dirZ = l.direction[2];
        }
      }
      const [qx, qy, qz, qw] = l.orientation ?? quatFromMinusZ(dirX, dirY, dirZ);
      let xformLines = '';
      const xformOps: string[] = [];
      if (
        l.type !== 'directional' &&
        (Math.abs(px) > 1e-7 || Math.abs(py) > 1e-7 || Math.abs(pz) > 1e-7)
      ) {
        xformLines += `double3 xformOp:translate = ${f3(px, py, pz)}\n`;
        xformOps.push('"xformOp:translate"');
      }
      if (
        l.type !== 'point' &&
        (1 - Math.abs(qw) > 1e-7 || Math.hypot(qx, qy, qz) > 1e-7)
      ) {
        xformLines += `quatf xformOp:orient = ${f4(qw, qx, qy, qz)}\n`;
        xformOps.push('"xformOp:orient"');
      }
      if (xformOps.length > 0) {
        xformLines += `uniform token[] xformOpOrder = [${xformOps.join(', ')}]\n`;
      }
      let shapingLines = '';
      if (isRect && l.rectAreaLight) {
        const rw = Math.max(1e-3, finUsd(l.rectAreaLight.width, 1));
        const rh = Math.max(1e-3, finUsd(l.rectAreaLight.height, 1));
        shapingLines += `float inputs:width = ${formatNum(rw)}\nfloat inputs:height = ${formatNum(rh)}\n`;
      } else if (l.type === 'spot') {
        const outerDeg = ((l.outerConeAngle ?? Math.PI / 3) * 180) / Math.PI;
        const innerDeg = ((l.innerConeAngle ?? outerDeg * 0.8) * 180) / Math.PI;
        const softness =
          outerDeg > 1e-4
            ? Math.max(0, Math.min(1, 1 - innerDeg / outerDeg))
            : 0;
        shapingLines = `float inputs:shaping:cone:angle = ${formatNum(outerDeg)}\nfloat inputs:shaping:cone:softness = ${formatNum(softness)}\n`;
      }
      const rawLs = l.shadow?.lightSize;
      if (!isRect && typeof rawLs === 'number' && Number.isFinite(rawLs) && rawLs > 0) {
        if (l.type === 'directional') {
          const angleDeg = Math.max(0.5, Math.min(25, rawLs * 10));
          shapingLines += `float inputs:angle = ${formatNum(angleDeg)}\n`;
        } else {
          const rad = Math.max(0.005, Math.min(2.5, rawLs * 0.5));
          shapingLines += `float inputs:radius = ${formatNum(rad)}\n`;
        }
      }
      const lightHeader = schemas ? ` (\nprepend apiSchemas = ${schemas}\n)` : '';
      const shadowEnableLine = hasShd ? `bool inputs:shadow:enable = 1\n` : '';
      // USD RectLight intensity is the emitter luminance (Three.js
      // RectAreaLight.intensity). Prefer the stored original; otherwise undo the
      // glTF flux-matched spot conversion I = L * w * h (SHADE-12).
      const usdIntensity =
        isRect && l.rectAreaLight
          ? typeof l.rectAreaLight.luminance === 'number' &&
            Number.isFinite(l.rectAreaLight.luminance)
            ? Math.max(0, l.rectAreaLight.luminance)
            : (l.intensity ?? 1) /
              Math.max(1e-6, l.rectAreaLight.width * l.rectAreaLight.height)
          : (l.intensity ?? 1);
      usdaTail += `def ${primType} "${lName}"${lightHeader}\n{\ncolor3f inputs:color = ${f3(cr, cg, cb)}\nfloat inputs:intensity = ${formatNum(usdIntensity)}\n${shadowEnableLine}${shapingLines}${xformLines}}\n`;
    }
    usdaTail += `}\n`;
  }

  usdaTail += `}\n`;
  usdaChunks.push(usdaTail);

  return usdaChunks;
}

/**
 * Universal USDA generation entry point.
 * Accepts either a Three.js Scene, GLBData, ArrayBuffer, or ArrayBufferView.
 */
export function generateUSDA(
  source: SceneOrGLBSource,
  options?: {
    animateFn?: (time: number) => void;
    animateCallback?: (time: number) => void;
    duration?: number;
    fps?: number;
  },
): string {
  if (source && typeof (source as any).traverse === 'function') {
    const meshes = extractMeshesFromScene(source as Scene, options);
    return generateUSDAFromMeshes(meshes);
  }
  // USDA conversion never decodes KTX2 (it omits KHR_texture_basisu textures
  // with TL114), so a required-but-undecodable extension must not block it.
  const glb = toGLBData(source as GLBData | ArrayBuffer | ArrayBufferView, {
    skipRequiredDecoderCheck: true,
  });
  const meshes = extractMeshesFromGLB(glb);
  return generateUSDAFromMeshes(meshes);
}

// =========================================================================
// 6. 64-Byte Aligned USDZ ZIP Packager
// =========================================================================

let CRC_TABLE: Uint32Array | null = null;

export function calculateCRC32(bytes: Uint8Array): number {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any).__three_live_native_crc32__;
    if (typeof nativeFn === 'function') {
      return nativeFn(bytes);
    }
  }
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      CRC_TABLE[n] = c;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds an uncompressed (Store, Method 0) ZIP archive with 64-byte file alignment
 * strictly complying with Apple's USDZ package specification.
 */
export function buildUSDZZip(entries: ZipEntry[]): Uint8Array {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any).__three_live_native_build_usdz_zip__;
    if (typeof nativeFn === 'function') {
      return nativeFn(entries);
    }
  }

  const fileHeaders: {
    offset: number;
    size: number;
    crc: number;
    filenameBytes: Uint8Array;
    entry: ZipEntry;
  }[] = [];

  let currentOffset = 0;
  const chunks: Uint8Array[] = [];

  for (const entry of entries) {
    const filenameBytes = encodeUtf8(entry.filename);
    const crc = calculateCRC32(entry.data);
    const uncompressedSize = entry.data.length;

    const localHeaderBase = 30 + filenameBytes.length;
    const rem = (currentOffset + localHeaderBase) % 64;
    let extraPadding = rem !== 0 ? 64 - rem : 0;
    if (extraPadding > 0 && extraPadding < 4) extraPadding += 64;

    const localHeader = new Uint8Array(localHeaderBase + extraPadding);
    const view = new DataView(localHeader.buffer);

    view.setUint32(0, 0x04034b50, true); // PK\x03\x04
    view.setUint16(4, 20, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, uncompressedSize, true);
    view.setUint32(22, uncompressedSize, true);
    view.setUint16(26, filenameBytes.length, true);
    view.setUint16(28, extraPadding, true);
    localHeader.set(filenameBytes, 30);
    if (extraPadding >= 4) {
      view.setUint16(localHeaderBase, 0x1986, true);
      view.setUint16(localHeaderBase + 2, extraPadding - 4, true);
    }

    fileHeaders.push({
      offset: currentOffset,
      size: uncompressedSize,
      crc,
      filenameBytes,
      entry,
    });

    chunks.push(localHeader, entry.data);
    currentOffset += localHeader.length + entry.data.length;
  }

  const centralDirStart = currentOffset;

  for (const h of fileHeaders) {
    const cdRecord = new Uint8Array(46 + h.filenameBytes.length);
    const view = new DataView(cdRecord.buffer);

    view.setUint32(0, 0x02014b50, true); // PK\x01\x02
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint32(16, h.crc, true);
    view.setUint32(20, h.size, true);
    view.setUint32(24, h.size, true);
    view.setUint16(28, h.filenameBytes.length, true);
    view.setUint32(42, h.offset, true);

    cdRecord.set(h.filenameBytes, 46);
    chunks.push(cdRecord);
    currentOffset += cdRecord.length;
  }

  const centralDirSize = currentOffset - centralDirStart;

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);

  eocdView.setUint32(0, 0x06054b50, true); // PK\x05\x06
  eocdView.setUint16(8, fileHeaders.length, true);
  eocdView.setUint16(10, fileHeaders.length, true);
  eocdView.setUint32(12, centralDirSize, true);
  eocdView.setUint32(16, centralDirStart, true);

  chunks.push(eocd);
  currentOffset += 22;

  const finalZip = new Uint8Array(currentOffset);
  let pos = 0;
  for (const chunk of chunks) {
    finalZip.set(chunk, pos);
    pos += chunk.length;
  }

  return finalZip;
}

// =========================================================================
// 7. High-Level Conversion APIs
// =========================================================================

function packMeshesToUSDZ(
  meshes: USDAMeshData[],
  options?: USDZOptions,
): Uint8Array {
  const nativeChunkZip =
    typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS
      ? (globalThis as any).__three_live_native_build_usdz_zip_chunks__
      : undefined;
  const useChunkZip = typeof nativeChunkZip === 'function';
  const entries: Array<ZipEntry & {dataChunks?: string[]}> = [
    useChunkZip
      ? {
          filename: 'model.usda',
          data: new Uint8Array(0),
          dataChunks: generateUSDAChunksFromMeshes(meshes, undefined, options),
        }
      : {
          filename: 'model.usda',
          data: encodeUtf8(generateUSDAFromMeshes(meshes, undefined, options)),
        },
  ];
  const seenFiles = new Set<string>(['model.usda']);
  const stack: USDAMeshData[] = [...meshes];
  while (stack.length > 0) {
    const m = stack.pop()!;
    for (const tex of m.textures || []) {
      if (tex?.file && tex.data?.byteLength && !seenFiles.has(tex.file)) {
        seenFiles.add(tex.file);
        entries.push({filename: tex.file, data: tex.data});
      }
    }
    if (m.children) {
      for (let i = m.children.length - 1; i >= 0; i--) {
        stack.push(m.children[i]);
      }
    }
  }
  return useChunkZip ? nativeChunkZip(entries) : buildUSDZZip(entries);
}

/** Options for USDZ export (`sceneToUSDZ`, `glbToUSDZ`, `generateUSDZ`). */
export interface USDZOptions extends ConvertAnimOptions {
  /**
   * Optional ambient occlusion mode (`'off' | 'auto' | 'bake' | 'gtao'`).
   * Because RealityKit / AR Quick Look has no real-time GTAO pass, `'auto'`,
   * `'bake'`, and `'gtao'` automatically bake static vertex AO into
   * `primvars:displayColor` via `AOBaker` when the scene/GLB was not already
   * baked.
   */
  ambientOcclusion?: 'off' | 'auto' | 'bake' | 'gtao';
  /** Strength multiplier for baked AO (`0..2`, default `1.0`). */
  ambientOcclusionIntensity?: number;
  /** World-space AO radius in meters (`0.05..10`), or `'auto'` for `0.08 * sceneRadius`. */
  ambientOcclusionRadius?: number | 'auto';
  /**
   * When `true` (floor placement), emits `preliminary:anchoring:type = "plane"`
   * and `preliminary:planeAnchoring:alignment = "horizontal"` on `/Root`.
   * When `false` (wall placement), omits anchoring properties.
   */
  includeAnchoringProperties?: boolean;
  /** Maximum texture width/height in pixels (`ar-usdz-max-texture-size`). */
  maxTextureSize?: number;
}

function shouldAutoBakeUSDZ(options?: USDZOptions): boolean {
  const m =
    typeof options?.ambientOcclusion === 'string'
      ? options.ambientOcclusion.trim().toLowerCase()
      : '';
  return m === 'auto' || m === 'bake' || m === 'gtao';
}

/**
 * Directly compiles a Three.js Scene into Apple USDZ format with 64-byte alignment.
 */
export function sceneToUSDZ(scene: Scene, options?: USDZOptions): Uint8Array {
  const meshes = extractMeshesFromScene(scene, options);
  const alreadyBaked = Boolean(
    (scene as {userData?: {__tlAOBaked?: boolean}}).userData?.__tlAOBaked,
  );
  if (shouldAutoBakeUSDZ(options) && !alreadyBaked) {
    getSharedRegistry().bakeUsdzMeshesAO?.(meshes, {
      intensity: options?.ambientOcclusionIntensity,
      radius: options?.ambientOcclusionRadius,
    });
  }
  return packMeshesToUSDZ(meshes, options);
}

/**
 * Converts a pre-existing binary GLB buffer or GLBData into Apple USDZ format.
 */
export function glbToUSDZ(
  glbOrBuffer: GLBData | ArrayBuffer | ArrayBufferView,
  options?: USDZOptions,
): Uint8Array {
  const glbData = toGLBData(glbOrBuffer, {skipRequiredDecoderCheck: true});
  const meshes = extractMeshesFromGLB(glbData);
  const alreadyBaked = Boolean(glbData.gltf?.asset?.extras?.threeLiveAOBaked);
  if (shouldAutoBakeUSDZ(options) && !alreadyBaked) {
    getSharedRegistry().bakeUsdzMeshesAO?.(meshes, {
      intensity: options?.ambientOcclusionIntensity,
      radius: options?.ambientOcclusionRadius,
    });
  }
  return packMeshesToUSDZ(meshes, options);
}

/**
 * Universal USDZ generator accepting either Scene, GLBData, or binary buffer.
 */
export function generateUSDZ(
  source: SceneOrGLBSource,
  options?: USDZOptions,
): Uint8Array {
  if (source && typeof (source as any).toUSDZ === 'function') {
    return (source as any).toUSDZ(options);
  }
  return glbToUSDZ(source as GLBData | ArrayBuffer | ArrayBufferView, options);
}

/**
 * Creates an in-memory browser Blob with MIME type `model/vnd.usdz+zip`.
 */
export function createUSDZBlob(
  source: SceneOrGLBSource,
  options?: USDZOptions,
): Blob {
  const usdzBytes = generateUSDZ(source, options);
  return new Blob([usdzBytes], {type: 'model/vnd.usdz+zip'});
}
